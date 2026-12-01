import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  XCircle,
} from 'lucide-react';
import { apiFetch, assetUrl, uploadStudioFile } from '../lib/api';
import type {
  AIModelInfo,
  AspectRatio,
  CharacterProfile,
  StorySceneItem,
  StudioAsset,
  StudioJob,
  StudioJobScene,
  TierMode,
  VideoGenerationMode,
  VideoQuality,
} from '../types';

interface FreeVideoStatusResponse {
  available: boolean;
  maxClipSeconds: number;
  message: string;
  lastError?: string;
  providers: Array<{
    providerId: string;
    providerName: string;
    available: boolean;
    pricingConfirmedFree: boolean;
    freeQuotaAvailable: boolean;
    hardware?: string;
    reason?: string;
  }>;
}

interface ClipSlot {
  slotId: string;
  sceneNumber: number;
  title: string;
  prompt: string;
  requestedDurationSec: number;
  status: 'idle' | 'generating' | 'completed' | 'failed';
  errorMessage?: string;
  asset?: StudioAsset;
  actualDurationSec?: number;
  providerName?: string;
}

interface CreateVideoViewProps {
  mode: VideoGenerationMode;
  onModeChange: (mode: VideoGenerationMode) => void;
  tierMode: TierMode;
  models: AIModelInfo[];
  styles: string[];
  languages: Array<{ code: string; name: string; nativeName: string }>;
  voices: Array<{ id: string; label: string }>;
  assets: StudioAsset[];
  characters: CharacterProfile[];
  initialImageAssetId?: string | null;
  initialScenes?: StorySceneItem[] | null;
  initialTitle?: string;
  onAssetsChanged: () => void;
  onJobUpdated: () => void;
  onOpenExportInEditor: (assetId: string) => void;
}

type StudioTab = 'auto' | 'clips' | 'advanced';

const MODES: Array<{ id: VideoGenerationMode; label: string }> = [
  { id: 'text_to_video', label: '1. Text to Video' },
  { id: 'image_to_video', label: '2. Image to Video' },
  { id: 'story_to_video', label: '3. Story to Video' },
  { id: 'script_to_video', label: '4. Script to Video' },
  { id: 'audio_to_video', label: '5. Audio to Video' },
  { id: 'reference_to_video', label: '6. Reference Video' },
  { id: 'auto_video', label: '7. AI Auto Video' },
];

const FREE_CLIP_SECONDS = [2, 4, 6, 8, 10];
const FREE_QUALITIES: VideoQuality[] = ['480p', '720p', '1080p'];
const LONG_VIDEO_PRESETS = [1, 2, 3, 5, 10, 15, 20, 30] as const;

function getClipSecForEngine(engineId: string): number {
  if (engineId === 'hf-zerogpu-wan2-1-fast') return 5;
  if (engineId === 'hf-zerogpu-ltx-video-distilled') return 8;
  return 10;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function getEffectiveDuration(asset?: StudioAsset, actualOverride?: number): number {
  if (actualOverride && actualOverride > 0) return actualOverride;
  return asset?.duration_sec || 0;
}

function getEngineDurationDisclosure(engineId: string): string | null {
  if (engineId === 'hf-zerogpu-ltx-video-distilled') {
    return 'Native adapter cap: LTX-Video ZeroGPU generates up to ~8.5s per clip (planned in 8s steps; probed duration reported honestly). Use "Free AI Keyframes + 10s HD Motion" for exact 10.0s clips.';
  }
  if (engineId === 'hf-zerogpu-wan2-1-fast') {
    return 'Native adapter cap: Wan 2.1 Fast ZeroGPU generates ~5s per clip (planned in 5s steps; probed duration reported honestly). Use "Free AI Keyframes + 10s HD Motion" for exact 10.0s clips.';
  }
  return null;
}

export function CreateVideoView({
  mode,
  onModeChange,
  styles,
  languages,
  voices,
  assets,
  characters,
  initialImageAssetId,
  initialScenes,
  initialTitle,
  onAssetsChanged,
  onJobUpdated,
  onOpenExportInEditor,
}: CreateVideoViewProps) {
  const defaultStyle = styles[0] || 'Realistic Cinematic';

  const [studioTab, setStudioTab] = useState<StudioTab>(() => {
    if (initialImageAssetId || (initialScenes && initialScenes.length > 0)) {
      return 'advanced';
    }
    if (mode !== 'auto_video' && mode !== 'text_to_video') {
      return 'advanced';
    }
    return 'auto';
  });

  // === 1. ONE-CLICK AUTOMATIC VIDEO STUDIO STATE ===
  const [autoTopic, setAutoTopic] = useState('');
  const [autoDurationMode, setAutoDurationMode] = useState<string>('1');
  const [autoCustomMinutes, setAutoCustomMinutes] = useState<number>(2);
  const [autoCustomSeconds, setAutoCustomSeconds] = useState<number>(30);
  const [autoStyle, setAutoStyle] = useState<string>(defaultStyle);
  const [autoAspectRatio, setAutoAspectRatio] = useState<AspectRatio>('16:9');
  const [autoQuality, setAutoQuality] = useState<VideoQuality>('720p');
  const [autoLanguage, setAutoLanguage] = useState('English');
  const [autoVoiceName, setAutoVoiceName] = useState('Kore');
  const [autoIncludeNarration, setAutoIncludeNarration] = useState(true);
  const [autoMusicMode, setAutoMusicMode] = useState<'auto' | 'existing' | 'none'>('auto');
  const [autoExistingMusicId, setAutoExistingMusicId] = useState('');
  const [autoMusicMood, setAutoMusicMood] = useState('Cinematic');
  const [autoIncludeSubtitles, setAutoIncludeSubtitles] = useState(true);
  const [autoMergeMode, setAutoMergeMode] = useState<'cinematic' | 'quick'>('cinematic');
  const [autoEngineId, setAutoEngineId] = useState<
    'ffmpeg-motion-renderer' | 'hf-zerogpu-ltx-video-distilled' | 'hf-zerogpu-wan2-1-fast'
  >('ffmpeg-motion-renderer');
  const [autoCharIds, setAutoCharIds] = useState<string[]>([]);
  const [isAutoProducing, setIsAutoProducing] = useState(false);
  const [autoError, setAutoError] = useState('');
  const [autoPlanSummary, setAutoPlanSummary] = useState<{
    storyTitle: string;
    logline: string;
    requiredClips: number;
  } | null>(null);

  // === 2. FREE 10-SECOND CLIP GENERATOR STATE ===
  const [freeStatus, setFreeStatus] = useState<FreeVideoStatusResponse | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [clipEngineMode, setClipEngineMode] = useState<'online' | 'keyframe_motion'>(
    'keyframe_motion'
  );
  const [clipProviderId, setClipProviderId] = useState<
    'auto' | 'hf-zerogpu-ltx-video-distilled' | 'hf-zerogpu-wan2-1-fast'
  >('auto');
  const [freePrompt, setFreePrompt] = useState('');
  const [freeTitle, setFreeTitle] = useState('');
  const [freeDurationSec, setFreeDurationSec] = useState<number>(10);
  const [freeAspectRatio, setFreeAspectRatio] = useState<AspectRatio>('16:9');
  const [freeStyle, setFreeStyle] = useState(defaultStyle);
  const [freeSourceImageId, setFreeSourceImageId] = useState<string>(initialImageAssetId || '');
  const [isGeneratingClip, setIsGeneratingClip] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [freeError, setFreeError] = useState('');

  const [clipSlots, setClipSlots] = useState<ClipSlot[]>([]);
  const [previewAsset, setPreviewAsset] = useState<StudioAsset | null>(null);
  const [mergedExportAsset, setMergedExportAsset] = useState<StudioAsset | null>(null);
  const [mergeQuality, setMergeQuality] = useState<VideoQuality>('720p');
  const [clipMergeMode, setClipMergeMode] = useState<'cinematic' | 'quick'>('cinematic');

  // === 3. 7-MODE PIPELINE STATE ===
  const [longDurationMode, setLongDurationMode] = useState<string>('1');
  const [longCustomMinutes, setLongCustomMinutes] = useState<number>(2);
  const [longCustomSeconds, setLongCustomSeconds] = useState<number>(30);
  const [longEngineId, setLongEngineId] = useState<
    'ffmpeg-motion-renderer' | 'hf-zerogpu-ltx-video-distilled' | 'hf-zerogpu-wan2-1-fast'
  >('ffmpeg-motion-renderer');
  const [longMergeMode, setLongMergeMode] = useState<'cinematic' | 'quick'>('cinematic');
  const [title, setTitle] = useState(initialTitle || 'Untitled Long Cinema Film');
  const [prompt, setPrompt] = useState('');
  const [scriptInput, setScriptInput] = useState('');
  const [style, setStyle] = useState(defaultStyle);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [quality, setQuality] = useState<VideoQuality>('720p');
  const [language, setLanguage] = useState('English');
  const [voiceName, setVoiceName] = useState('Kore');
  const [cameraMotion, setCameraMotion] = useState('zoom_in');
  const [motionIntensity, setMotionIntensity] = useState<'low' | 'medium' | 'high'>('medium');
  const [includeNarration, setIncludeNarration] = useState(true);
  const [includeMusic, setIncludeMusic] = useState(true);
  const [includeSubtitles, setIncludeSubtitles] = useState(true);
  const [musicMood, setMusicMood] = useState('Cinematic');
  const [introTitle, setIntroTitle] = useState('');
  const [outroTitle, setOutroTitle] = useState('');

  const [selectedImageAssetId, setSelectedImageAssetId] = useState<string>(
    initialImageAssetId || ''
  );
  const [selectedAudioAssetId, setSelectedAudioAssetId] = useState<string>('');
  const [selectedRefVideoAssetId, setSelectedRefVideoAssetId] = useState<string>('');
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);

  const [scenes, setScenes] = useState<StorySceneItem[]>(initialScenes || []);
  const [analysisNote, setAnalysisNote] = useState('');
  const [isPlanning, setIsPlanning] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [plannerError, setPlannerError] = useState('');

  // Persistent Long Video Progress Dashboard state
  const [recentJobs, setRecentJobs] = useState<StudioJob[]>([]);
  const [activeJob, setActiveJob] = useState<StudioJob | null>(null);
  const [jobScenes, setJobScenes] = useState<StudioJobScene[]>([]);
  const [editingScenePrompts, setEditingScenePrompts] = useState<Record<string, string>>({});
  const [isCombiningJob, setIsCombiningJob] = useState(false);

  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const imageAssets = assets.filter((a) => a.kind === 'image');
  const audioAssets = assets.filter((a) => a.kind === 'audio' || a.kind === 'music');
  const videoAssets = assets.filter((a) => a.kind === 'video');

  const autoTargetDurationSec =
    autoDurationMode === 'custom'
      ? Math.min(3600, Math.max(10, autoCustomMinutes * 60 + autoCustomSeconds))
      : Number(autoDurationMode) * 60;
  const autoClipSec = getClipSecForEngine(autoEngineId);
  const requiredAutoClips = Math.max(1, Math.ceil(autoTargetDurationSec / autoClipSec));

  const longTargetDurationSec =
    longDurationMode === 'custom'
      ? Math.min(3600, Math.max(10, longCustomMinutes * 60 + longCustomSeconds))
      : Number(longDurationMode) * 60;
  const longClipSec = getClipSecForEngine(longEngineId);
  const requiredClipsForMinutes = Math.max(1, Math.ceil(longTargetDurationSec / longClipSec));

  useEffect(() => {
    if (styles.length > 0) {
      if (!styles.includes(autoStyle)) setAutoStyle(styles[0]);
      if (!styles.includes(freeStyle)) setFreeStyle(styles[0]);
      if (!styles.includes(style)) setStyle(styles[0]);
    }
  }, [styles, autoStyle, freeStyle, style]);

  async function refreshFreeStatus() {
    setCheckingStatus(true);
    try {
      const status = await apiFetch<FreeVideoStatusResponse>('/api/free-video/status');
      setFreeStatus(status);
      if (clipEngineMode === 'online' && !status.available) {
        setFreeError(status.message);
      } else {
        setFreeError('');
      }
    } catch {
      if (clipEngineMode === 'online') {
        setFreeError('Free video generation is currently unavailable. Please try again later.');
      }
    } finally {
      setCheckingStatus(false);
    }
  }

  const loadJobDetails = useCallback(async (jobId: string) => {
    const data = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
      `/api/jobs/${jobId}`
    );
    setActiveJob(data.job);
    setJobScenes(data.scenes);
    return data;
  }, []);

  const restorePersistedJobs = useCallback(async () => {
    try {
      const res = await apiFetch<{ jobs: StudioJob[] }>('/api/jobs');
      setRecentJobs(res.jobs || []);
      if (res.jobs && res.jobs.length > 0 && !activeJob) {
        const ongoing =
          res.jobs.find((j) => j.status === 'processing' || j.status === 'queued') ||
          res.jobs[0];
        if (ongoing) {
          await loadJobDetails(ongoing.id);
        }
      }
    } catch {
      // Non-fatal
    }
  }, [activeJob, loadJobDetails]);

  useEffect(() => {
    void refreshFreeStatus();
    void restorePersistedJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initialImageAssetId) {
      setSelectedImageAssetId(initialImageAssetId);
      setFreeSourceImageId(initialImageAssetId);
      setStudioTab('advanced');
    }
  }, [initialImageAssetId]);

  useEffect(() => {
    if (initialScenes && initialScenes.length > 0) {
      setScenes(initialScenes);
      setStudioTab('advanced');
    }
  }, [initialScenes]);

  useEffect(() => {
    if (initialTitle) setTitle(initialTitle);
  }, [initialTitle]);

  useEffect(() => {
    if (mode !== 'auto_video' && mode !== 'text_to_video') {
      setStudioTab('advanced');
    }
  }, [mode]);

  // Persistent polling while a long-video job is queued or processing
  useEffect(() => {
    if (
      !activeJob ||
      (activeJob.status !== 'queued' && activeJob.status !== 'processing')
    ) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const data = await loadJobDetails(activeJob.id);
        if (
          data.job.status === 'completed' ||
          data.job.status === 'failed' ||
          data.job.status === 'cancelled'
        ) {
          onAssetsChanged();
          onJobUpdated();
        }
      } catch {
        // Keep polling
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [activeJob, loadJobDetails, onAssetsChanged, onJobUpdated]);

  // === 1-CLICK AUTOMATIC VIDEO ACTION ===
  async function handleAutoProduce() {
    setAutoError('');
    if (!autoTopic.trim()) {
      setAutoError('Enter a video topic or story idea before generating.');
      return;
    }
    if (autoMusicMode === 'existing' && !autoExistingMusicId) {
      setAutoError('Choose an existing music track or switch Music to Auto Free Music.');
      return;
    }

    setIsAutoProducing(true);
    try {
      const res = await apiFetch<{
        job: StudioJob;
        scenes: StudioJobScene[];
        projectId: string;
        storyTitle: string;
        logline: string;
        requiredClips: number;
      }>('/api/auto-produce', {
        method: 'POST',
        body: JSON.stringify({
          topic: autoTopic.trim(),
          durationMinutes: Number((autoTargetDurationSec / 60).toFixed(2)),
          targetDurationSec: autoTargetDurationSec,
          style: autoStyle,
          aspectRatio: autoAspectRatio,
          quality: autoQuality,
          language: autoLanguage,
          voiceName: autoVoiceName,
          includeNarration: autoIncludeNarration,
          includeMusic: autoMusicMode !== 'none',
          includeSubtitles: autoIncludeSubtitles,
          musicMood: autoMusicMood,
          existingMusicAssetId:
            autoMusicMode === 'existing' ? autoExistingMusicId : undefined,
          mergeMode: autoMergeMode,
          providerId: autoEngineId,
          characterIds: autoCharIds,
        }),
      });

      setActiveJob(res.job);
      setJobScenes(res.scenes);
      setAutoPlanSummary({
        storyTitle: res.storyTitle,
        logline: res.logline,
        requiredClips: res.requiredClips,
      });
      onJobUpdated();
      void restorePersistedJobs();
    } catch (err) {
      setAutoError(
        err instanceof Error ? err.message : 'Automatic video production could not start.'
      );
    } finally {
      setIsAutoProducing(false);
    }
  }

  // === 10-SECOND CLIP SLOT ACTIONS ===
  async function generateIntoSlot(slotIndex?: number) {
    const targetSlot = slotIndex !== undefined ? clipSlots[slotIndex] : undefined;
    const promptToUse = (targetSlot ? targetSlot.prompt : freePrompt).trim();
    const titleToUse =
      (targetSlot ? targetSlot.title : freeTitle).trim() ||
      `Clip ${targetSlot ? targetSlot.sceneNumber : clipSlots.length + 1}`;
    const durToUse = targetSlot ? targetSlot.requestedDurationSec : freeDurationSec;

    if (!promptToUse) {
      setFreeError('Enter a video prompt before generating.');
      return;
    }

    setFreeError('');
    setIsGeneratingClip(true);

    const newSlotId = targetSlot ? targetSlot.slotId : `slot_${Date.now()}`;
    const nextNum = targetSlot ? targetSlot.sceneNumber : clipSlots.length + 1;

    setClipSlots((prev) => {
      const placeholder: ClipSlot = {
        slotId: newSlotId,
        sceneNumber: nextNum,
        title: titleToUse,
        prompt: promptToUse,
        requestedDurationSec: durToUse,
        status: 'generating',
      };
      if (slotIndex !== undefined) {
        const copy = [...prev];
        copy[slotIndex] = placeholder;
        return copy;
      }
      return [...prev, placeholder];
    });

    try {
      const res = await apiFetch<{
        asset: StudioAsset;
        providerId: string;
        providerName: string;
        requestedDurationSec: number;
        actualDurationSec: number;
      }>('/api/free-video/generate', {
        method: 'POST',
        body: JSON.stringify({
          prompt: promptToUse,
          title: titleToUse,
          aspectRatio: freeAspectRatio,
          durationSec: Math.min(10, Math.max(2, durToUse)),
          style: freeStyle,
          sourceImageAssetId: freeSourceImageId || undefined,
          providerId: clipProviderId,
          engineMode: clipEngineMode,
          quality: mergeQuality,
        }),
      });

      setClipSlots((prev) =>
        prev.map((s) =>
          s.slotId === newSlotId
            ? {
                ...s,
                status: 'completed',
                asset: res.asset,
                actualDurationSec: res.actualDurationSec || res.asset.duration_sec,
                providerName: res.providerName,
                errorMessage: undefined,
              }
            : s
        )
      );
      setPreviewAsset(res.asset);
      setMergedExportAsset(null);
      onAssetsChanged();
      void refreshFreeStatus();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Free video generation is currently unavailable. Please try again later.';
      setFreeError(msg);
      setClipSlots((prev) =>
        prev.map((s) =>
          s.slotId === newSlotId ? { ...s, status: 'failed', errorMessage: msg } : s
        )
      );
      void refreshFreeStatus();
    } finally {
      setIsGeneratingClip(false);
    }
  }

  function handleGenerateAnotherClip() {
    setFreePrompt('');
    setFreeTitle(`Clip ${clipSlots.length + 1}`);
    setFreeError('');
    promptTextareaRef.current?.focus();
  }

  function moveSlot(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= clipSlots.length) return;
    const next = [...clipSlots];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    setClipSlots(next.map((s, i) => ({ ...s, sceneNumber: i + 1 })));
  }

  async function deleteSlot(slot: ClipSlot) {
    setClipSlots((prev) =>
      prev
        .filter((c) => c.slotId !== slot.slotId)
        .map((c, i) => ({ ...c, sceneNumber: i + 1 }))
    );
    if (slot.asset && previewAsset?.id === slot.asset.id) {
      setPreviewAsset(null);
    }
  }

  const completedSlotAssets = clipSlots
    .map((s) => s.asset)
    .filter((a): a is StudioAsset => Boolean(a));

  async function handleMergeClips() {
    if (completedSlotAssets.length === 0) {
      setFreeError('Generate or add at least one completed clip before merging.');
      return;
    }
    setFreeError('');
    setIsMerging(true);
    try {
      const res = await apiFetch<{
        asset: StudioAsset;
        verified: { durationSec: number; sizeBytes: number; width: number; height: number };
      }>('/api/free-video/merge', {
        method: 'POST',
        body: JSON.stringify({
          clipAssetIds: completedSlotAssets.map((c) => c.id),
          title: freeTitle.trim() || `Merged Cinema (${completedSlotAssets.length} clips)`,
          aspectRatio: freeAspectRatio,
          quality: mergeQuality,
          mergeMode: clipMergeMode,
        }),
      });
      setMergedExportAsset(res.asset);
      setPreviewAsset(res.asset);
      onAssetsChanged();
    } catch (err) {
      setFreeError(err instanceof Error ? err.message : 'Failed to merge clips into MP4.');
    } finally {
      setIsMerging(false);
    }
  }

  // === LONG VIDEO & 7-MODE PIPELINE ACTIONS ===
  async function handleFileUpload(file: File, target: 'image' | 'audio' | 'video') {
    setIsUploading(true);
    setPlannerError('');
    setFreeError('');
    try {
      const { asset } = await uploadStudioFile(file, file.name);
      onAssetsChanged();
      if (target === 'image') {
        setSelectedImageAssetId(asset.id);
        setFreeSourceImageId(asset.id);
      }
      if (target === 'audio') setSelectedAudioAssetId(asset.id);
      if (target === 'video') setSelectedRefVideoAssetId(asset.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'File upload failed.';
      setPlannerError(msg);
      setFreeError(msg);
    } finally {
      setIsUploading(false);
    }
  }

  async function handleBuildLongOrModePlan() {
    setPlannerError('');
    setIsPlanning(true);
    try {
      const targetDurationSec = longTargetDurationSec;
      const sceneCount = requiredClipsForMinutes;

      if (mode === 'script_to_video') {
        if (!scriptInput.trim()) throw new Error('Paste or enter a script first.');
        const res = await apiFetch<{
          title: string;
          logline: string;
          scenes: StorySceneItem[];
        }>('/api/ai/script', {
          method: 'POST',
          body: JSON.stringify({
            rawScript: scriptInput,
            language,
            style,
            targetDurationSec,
            sceneCount,
            characterIds: selectedCharIds,
          }),
        });
        if (res.title) setTitle(res.title);
        setAnalysisNote(res.logline || '');
        setScenes(
          res.scenes.map((s, i) => ({
            ...s,
            sceneIndex: i + 1,
            durationSec: longClipSec,
          }))
        );
      } else if (mode === 'audio_to_video') {
        if (!selectedAudioAssetId) throw new Error('Upload or select an audio file first.');
        const res = await apiFetch<{
          transcript: string;
          detectedLanguage: string;
          scenes: StorySceneItem[];
        }>('/api/ai/analyze-audio', {
          method: 'POST',
          body: JSON.stringify({
            assetId: selectedAudioAssetId,
            style,
            language,
          }),
        });
        setAnalysisNote(
          `Detected ${res.detectedLanguage}. Transcript: ${res.transcript.slice(0, 220)}`
        );
        setScenes(
          res.scenes.map((s, i) => ({
            ...s,
            sceneIndex: i + 1,
            durationSec: Math.min(10, Math.max(4, Math.round(s.durationSec || 10))),
          }))
        );
      } else if (mode === 'reference_to_video') {
        if (!selectedRefVideoAssetId) throw new Error('Upload or select a reference video first.');
        const res = await apiFetch<{
          visualSummary: string;
          pacingNotes: string;
          scenes: StorySceneItem[];
        }>('/api/ai/analyze-reference-video', {
          method: 'POST',
          body: JSON.stringify({
            assetId: selectedRefVideoAssetId,
            instructions: prompt || 'Create an original production matching this pacing.',
            style,
            targetDurationSec,
          }),
        });
        setAnalysisNote(`${res.visualSummary} (${res.pacingNotes})`);
        setScenes(
          res.scenes.map((s, i) => ({
            ...s,
            sceneIndex: i + 1,
            durationSec: Math.min(10, Math.max(4, Math.round(s.durationSec || 10))),
          }))
        );
      } else {
        if (!prompt.trim()) throw new Error('Enter a story idea or video topic first.');
        const res = await apiFetch<{
          title: string;
          logline: string;
          scenes: StorySceneItem[];
        }>('/api/ai/story', {
          method: 'POST',
          body: JSON.stringify({
            topic: prompt,
            language,
            genre: style,
            targetDurationSec,
            style,
            sceneCount,
            narrationStyle: style,
            characterIds: selectedCharIds,
          }),
        });
        if (res.title) setTitle(res.title);
        setAnalysisNote(res.logline || '');
        setScenes(
          res.scenes.map((s, i) => ({
            ...s,
            sceneIndex: i + 1,
            durationSec: longClipSec,
          }))
        );
      }
    } catch (err) {
      setPlannerError(err instanceof Error ? err.message : 'Storyboard planning failed.');
    } finally {
      setIsPlanning(false);
    }
  }

  async function handleStartLongVideoJob() {
    setPlannerError('');
    const effective =
      scenes.length > 0
        ? scenes
        : mode === 'image_to_video' && selectedImageAssetId
          ? [
              {
                sceneIndex: 1,
                title: title || 'Image Animation Clip',
                durationSec: 10,
                sceneDescription: prompt,
                dialogue: '',
                narration: '',
                imagePrompt: prompt,
                videoPrompt: prompt,
                cameraMotion,
                motionIntensity,
                sourceImageAssetId: selectedImageAssetId,
              },
            ]
          : [];

    if (effective.length === 0) {
      setPlannerError(
        'Generate the scene plan first (or attach an image in Image to Video mode).'
      );
      return;
    }

    try {
      const charAssetIds = characters
        .filter((c) => selectedCharIds.includes(c.id) && c.reference_asset_id)
        .map((c) => c.reference_asset_id);

      const data = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
        '/api/jobs',
        {
          method: 'POST',
          body: JSON.stringify({
            title,
            mode,
            providerId: longEngineId,
            tierMode: 'free',
            aspectRatio,
            quality,
            style,
            language,
            targetDurationSec: effective.reduce((sum, s) => sum + (s.durationSec || longClipSec), 0),
            voiceName,
            musicMood,
            includeNarration: includeNarration && mode !== 'audio_to_video',
            includeMusic: includeMusic && mode !== 'audio_to_video',
            includeSubtitles,
            mergeMode: longMergeMode,
            introTitle,
            outroTitle,
            characterAssetIds: charAssetIds,
            characterIds: selectedCharIds,
            referenceVideoAssetId:
              mode === 'reference_to_video' ? selectedRefVideoAssetId : '',
            existingAudioAssetId:
              mode === 'audio_to_video' ? selectedAudioAssetId : '',
            scenes: effective.map((s, idx) => ({
              sceneIndex: idx + 1,
              title: s.title,
              durationSec: Math.min(10, Math.max(2, s.durationSec || longClipSec)),
              prompt: s.videoPrompt || s.sceneDescription || prompt,
              visualPrompt: s.imagePrompt || s.videoPrompt || prompt,
              narrationText: s.narration || '',
              cameraMotion: s.cameraMotion || cameraMotion,
              motionIntensity: s.motionIntensity || motionIntensity,
              sourceImageAssetId: s.sourceImageAssetId || selectedImageAssetId || '',
            })),
          }),
        }
      );
      setActiveJob(data.job);
      setJobScenes(data.scenes);
      onJobUpdated();
      void restorePersistedJobs();
    } catch (err) {
      setPlannerError(err instanceof Error ? err.message : 'Failed to start long video pipeline.');
    }
  }

  async function handleRetryScene(sceneId: string) {
    if (!activeJob) return;
    const promptOverride = editingScenePrompts[sceneId];
    await apiFetch(`/api/jobs/${activeJob.id}/scenes/${sceneId}/retry`, {
      method: 'POST',
      body: JSON.stringify({ prompt: promptOverride }),
    });
    await loadJobDetails(activeJob.id);
  }

  async function handleResumeJob() {
    if (!activeJob) return;
    await apiFetch(`/api/jobs/${activeJob.id}/resume`, { method: 'POST' });
    await loadJobDetails(activeJob.id);
  }

  async function handleMergeCompletedScenes() {
    if (!activeJob) return;
    setIsCombiningJob(true);
    setPlannerError('');
    setAutoError('');
    try {
      await apiFetch(`/api/jobs/${activeJob.id}/merge-completed`, { method: 'POST' });
      await loadJobDetails(activeJob.id);
      onAssetsChanged();
      onJobUpdated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to combine completed scenes.';
      setPlannerError(msg);
      setAutoError(msg);
    } finally {
      setIsCombiningJob(false);
    }
  }

  async function handleCancelJob() {
    if (!activeJob) return;
    await apiFetch(`/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });
    await loadJobDetails(activeJob.id);
  }

  const downloadableAsset =
    mergedExportAsset || previewAsset || completedSlotAssets[completedSlotAssets.length - 1] || null;
  const activeProvider = freeStatus?.providers?.find((p) => p.available);

  // Dashboard metrics for activeJob
  const totalScenesCount = activeJob?.total_scenes || jobScenes.length || 0;
  const completedCount = jobScenes.filter((s) => s.status === 'completed').length;
  const processingCount = jobScenes.filter((s) => s.status === 'processing').length;
  const failedCount = jobScenes.filter((s) => s.status === 'failed').length;
  const remainingCount = Math.max(0, totalScenesCount - completedCount - failedCount);
  const progressPct =
    totalScenesCount > 0 ? Math.round((completedCount / totalScenesCount) * 100) : 0;

  const autoDisclosure = getEngineDurationDisclosure(autoEngineId);
  const longDisclosure = getEngineDurationDisclosure(longEngineId);

  const progressDashboard = (
    <div className="p-5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-display text-sm font-semibold text-white">
            Long Video Production Dashboard
          </div>
          <div className="text-[11px] text-slate-400">
            Persisted in SQLite across page refreshes · 100% Free Engine
          </div>
        </div>
        {recentJobs.length > 0 && (
          <select
            value={activeJob?.id || ''}
            onChange={(e) => {
              if (e.target.value) void loadJobDetails(e.target.value);
            }}
            className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-slate-300 max-w-[220px]"
          >
            {recentJobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.job_type.replaceAll('_', ' ')} ({j.completed_scenes}/{j.total_scenes})
              </option>
            ))}
          </select>
        )}
      </div>

      {!activeJob ? (
        <p className="text-xs text-slate-500 py-10 text-center">
          No active film production yet. Enter a topic and click Generate Video to start.
        </p>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono-tabular">
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Total Clips</div>
              <div className="text-sm font-semibold text-white">{totalScenesCount}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Completed</div>
              <div className="text-sm font-semibold text-emerald-400">{completedCount}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Processing</div>
              <div className="text-sm font-semibold text-indigo-400">{processingCount}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Failed</div>
              <div className="text-sm font-semibold text-rose-400">{failedCount}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Remaining</div>
              <div className="text-sm font-semibold text-slate-200">{remainingCount}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-[10px] text-slate-500">Progress</div>
              <div className="text-sm font-semibold text-indigo-300">{progressPct}%</div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300 truncate">
                Scene {activeJob.current_scene_index || 1}/{totalScenesCount}:{' '}
                {activeJob.current_step}
              </span>
              <span className="font-semibold text-indigo-300 uppercase shrink-0">
                {activeJob.status}
              </span>
            </div>
            <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {activeJob.error_message && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-200">
              {activeJob.error_message}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {(activeJob.status === 'queued' || activeJob.status === 'processing') && (
              <button
                type="button"
                onClick={() => void handleCancelJob()}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-medium"
              >
                <XCircle className="w-4 h-4" /> Cancel Job
              </button>
            )}
            {(activeJob.status === 'failed' || activeJob.status === 'cancelled') && (
              <button
                type="button"
                onClick={() => void handleResumeJob()}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                <RotateCcw className="w-4 h-4" /> Resume Incomplete
              </button>
            )}
            {completedCount > 0 && (
              <button
                type="button"
                disabled={isCombiningJob}
                onClick={() => void handleMergeCompletedScenes()}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50"
              >
                {isCombiningJob ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Layers className="w-4 h-4" />
                )}
                <span>Combine {completedCount} Completed Clips</span>
              </button>
            )}
          </div>

          {activeJob.output_asset_id && (
            <div className="p-3.5 rounded-xl bg-[#090A0F] border border-emerald-500/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300">
                <div className="space-y-0.5">
                  <span className="font-semibold">Final Combined MP4 Ready</span>
                  {activeJob.output_duration_sec && activeJob.output_duration_sec > 0 && (
                    <div className="text-[11px] font-mono-tabular text-emerald-200/80">
                      Probed Duration: {formatClock(activeJob.output_duration_sec)} (
                      {Math.round(activeJob.output_duration_sec)}s)
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenExportInEditor(activeJob.output_asset_id)}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white"
                  >
                    Open in Editor
                  </button>
                  <a
                    href={assetUrl(activeJob.output_asset_id, true)}
                    download
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                  >
                    <Download className="w-4 h-4" /> Download Final MP4
                  </a>
                </div>
              </div>
              <video
                key={activeJob.output_asset_id}
                src={assetUrl(activeJob.output_asset_id)}
                controls
                className="w-full rounded-lg bg-black max-h-64"
              />
            </div>
          )}

          {/* Per-Scene Clip Status & Regeneration */}
          <div className="space-y-2 max-h-80 overflow-y-auto pe-1">
            {jobScenes.map((s) => {
              const actualDur = s.actual_duration_sec || 0;
              return (
                <div
                  key={s.id}
                  className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200 truncate">
                      Scene {s.scene_index}: {s.title}
                    </span>
                    <div className="flex items-center gap-2 shrink-0 font-mono-tabular text-[11px]">
                      <span className="text-slate-400">
                        {s.status === 'completed' && actualDur > 0
                          ? `Actual: ${actualDur.toFixed(1)}s${
                              actualDur < s.duration_sec - 0.5
                                ? ` (Target ${s.duration_sec}s)`
                                : ''
                            }`
                          : `${s.duration_sec}s target`}
                      </span>
                      {s.status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : s.status === 'processing' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                      ) : s.status === 'failed' ? (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
                      ) : (
                        <span className="text-slate-500">{s.status}</span>
                      )}
                    </div>
                  </div>

                  {s.error_message && (
                    <div className="text-[11px] text-rose-300">{s.error_message}</div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={editingScenePrompts[s.id] ?? s.prompt}
                      onChange={(e) =>
                        setEditingScenePrompts((prev) => ({
                          ...prev,
                          [s.id]: e.target.value,
                        }))
                      }
                      className="flex-1 min-w-0 min-h-[38px] px-2.5 py-1 rounded bg-[#11131B] border border-white/[0.08] text-[11px] text-slate-300"
                    />
                    {s.asset_id && (
                      <a
                        href={assetUrl(s.asset_id, true)}
                        download
                        className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-[11px]"
                        title="Download clip"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRetryScene(s.id)}
                      className="min-h-[38px] px-2.5 py-1 rounded bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-300 text-[11px] whitespace-nowrap"
                    >
                      Regenerate
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Top Studio Mode Switcher */}
      <div className="grid grid-cols-3 gap-2 p-1.5 rounded-2xl bg-[#11131B] border border-white/[0.08]">
        <button
          type="button"
          onClick={() => setStudioTab('auto')}
          className={`min-h-[46px] px-3 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
            studioTab === 'auto'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:bg-white/[0.05]'
          }`}
        >
          <Sparkles className="w-4 h-4 shrink-0" />
          <span className="truncate">1-Click Auto Video</span>
        </button>
        <button
          type="button"
          onClick={() => setStudioTab('clips')}
          className={`min-h-[46px] px-3 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
            studioTab === 'clips'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:bg-white/[0.05]'
          }`}
        >
          <Film className="w-4 h-4 shrink-0" />
          <span className="truncate">10s Clip Studio</span>
        </button>
        <button
          type="button"
          onClick={() => setStudioTab('advanced')}
          className={`min-h-[46px] px-3 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
            studioTab === 'advanced'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:bg-white/[0.05]'
          }`}
        >
          <Layers className="w-4 h-4 shrink-0" />
          <span className="truncate">7 Advanced Modes</span>
        </button>
      </div>

      {/* TAB 1: SIMPLE 1-CLICK AUTOMATIC VIDEO STUDIO */}
      {studioTab === 'auto' && (
        <section className="p-5 sm:p-6 rounded-2xl bg-[#11131B] border border-indigo-500/25 space-y-6">
          <div className="space-y-1 border-b border-white/[0.08] pb-4">
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-5 h-5 text-indigo-400" />
              <h2 className="font-display text-xl font-semibold text-white">
                1-Click Automatic Cinema Video Generator
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Enter your topic, select duration (1–30 minutes or custom duration), choose provider &amp; style, and press Generate Video. AI automatically plans scenes, generates visuals &amp; clips, adds narration &amp; music, and exports one complete MP4.
            </p>
          </div>

          {autoError && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{autoError}</span>
            </div>
          )}

          {autoPlanSummary && (
            <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs space-y-1">
              <div className="font-semibold text-indigo-200">
                Production Started: {autoPlanSummary.storyTitle} ({autoPlanSummary.requiredClips} clips)
              </div>
              <p className="text-slate-300">{autoPlanSummary.logline}</p>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <div className="xl:col-span-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-200 mb-1.5">
                  1. Enter Video Topic or Story Idea
                </label>
                <textarea
                  rows={4}
                  value={autoTopic}
                  onChange={(e) => setAutoTopic(e.target.value)}
                  placeholder="e.g., An inspiring documentary journey across the Karakoram mountain villages at golden hour with a seasoned mountain guide..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#090A0F] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-200 mb-1.5">
                    2. Select Duration (1–30 min / Custom)
                  </label>
                  <select
                    value={autoDurationMode}
                    onChange={(e) => setAutoDurationMode(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white font-mono-tabular"
                  >
                    {LONG_VIDEO_PRESETS.map((m) => (
                      <option key={m} value={String(m)}>
                        {m} {m === 1 ? 'minute' : 'minutes'} ({Math.ceil((m * 60) / autoClipSec)} clips × {autoClipSec}s)
                      </option>
                    ))}
                    <option value="custom">Custom Duration</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-200 mb-1.5">
                    3. Select Visual Style
                  </label>
                  <select
                    value={autoStyle}
                    onChange={(e) => setAutoStyle(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    {styles.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {autoDurationMode === 'custom' && (
                <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-[#090A0F] border border-white/[0.08] text-xs">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Minutes (0–60)</label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={autoCustomMinutes}
                      onChange={(e) =>
                        setAutoCustomMinutes(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                      }
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#11131B] border border-white/[0.1] text-white font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Seconds (0–59)</label>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={autoCustomSeconds}
                      onChange={(e) =>
                        setAutoCustomSeconds(Math.max(0, Math.min(59, Number(e.target.value) || 0)))
                      }
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#11131B] border border-white/[0.1] text-white font-mono-tabular"
                    />
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-indigo-200">
                  <Clock className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span>
                    Auto Clip Plan: <strong className="font-mono-tabular">{formatClock(autoTargetDurationSec)}</strong> ÷{' '}
                    <strong className="font-mono-tabular">{autoClipSec}s/clip</strong> ={' '}
                    <strong className="font-mono-tabular">{requiredAutoClips}</strong> clips
                  </span>
                </div>
                <span className="font-mono-tabular text-indigo-300">{autoTargetDurationSec}s total</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Aspect Ratio</label>
                  <select
                    value={autoAspectRatio}
                    onChange={(e) => setAutoAspectRatio(e.target.value as AspectRatio)}
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="16:9">16:9 YouTube</option>
                    <option value="9:16">9:16 Reels/TikTok</option>
                    <option value="1:1">1:1 Square</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Quality</label>
                  <select
                    value={autoQuality}
                    onChange={(e) => setAutoQuality(e.target.value as VideoQuality)}
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    {FREE_QUALITIES.map((q) => (
                      <option key={q} value={q}>
                        {q}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Merge Mode</label>
                  <select
                    value={autoMergeMode}
                    onChange={(e) => setAutoMergeMode(e.target.value as 'cinematic' | 'quick')}
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="cinematic">Cinematic Merge</option>
                    <option value="quick">Quick Merge</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Clip Engine</label>
                  <select
                    value={autoEngineId}
                    onChange={(e) =>
                      setAutoEngineId(
                        e.target.value as
                          | 'ffmpeg-motion-renderer'
                          | 'hf-zerogpu-ltx-video-distilled'
                          | 'hf-zerogpu-wan2-1-fast'
                      )
                    }
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="ffmpeg-motion-renderer">AI Keyframes + 10s Motion</option>
                    <option value="hf-zerogpu-ltx-video-distilled">
                      ZeroGPU LTX (~8.5s cap)
                    </option>
                    <option value="hf-zerogpu-wan2-1-fast">ZeroGPU Wan 2.1 (5s cap)</option>
                  </select>
                </div>
              </div>

              {autoDisclosure && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs">
                  {autoDisclosure}
                </div>
              )}

              {/* Voice & Music controls */}
              <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-4 text-slate-300">
                  <label className="inline-flex items-center gap-2 min-h-[36px]">
                    <input
                      type="checkbox"
                      checked={autoIncludeNarration}
                      onChange={(e) => setAutoIncludeNarration(e.target.checked)}
                      className="accent-indigo-500 w-4 h-4"
                    />
                    <span>AI Voice Narration</span>
                  </label>
                  <label className="inline-flex items-center gap-2 min-h-[36px]">
                    <input
                      type="checkbox"
                      checked={autoIncludeSubtitles}
                      onChange={(e) => setAutoIncludeSubtitles(e.target.checked)}
                      className="accent-indigo-500 w-4 h-4"
                    />
                    <span>Subtitles</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Language</label>
                    <select
                      value={autoLanguage}
                      onChange={(e) => setAutoLanguage(e.target.value)}
                      className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      {languages.map((l) => (
                        <option key={l.code} value={l.name}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Voice</label>
                    <select
                      value={autoVoiceName}
                      onChange={(e) => setAutoVoiceName(e.target.value)}
                      className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.id}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      <span className="inline-flex items-center gap-1">
                        <Music className="w-3 h-3 text-indigo-400" /> Background Music
                      </span>
                    </label>
                    <select
                      value={autoMusicMode}
                      onChange={(e) =>
                        setAutoMusicMode(e.target.value as 'auto' | 'existing' | 'none')
                      }
                      className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      <option value="auto">Auto Free AI Score</option>
                      <option value="existing">Pick Uploaded Music</option>
                      <option value="none">No Music</option>
                    </select>
                  </div>
                </div>

                {autoMusicMode === 'auto' && (
                  <select
                    value={autoMusicMood}
                    onChange={(e) => setAutoMusicMood(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    {['Cinematic', 'Documentary', 'Peaceful', 'Nature', 'Upbeat', 'Adventure'].map(
                      (m) => (
                        <option key={m} value={m}>
                          Music Mood: {m}
                        </option>
                      )
                    )}
                  </select>
                )}

                {autoMusicMode === 'existing' && (
                  <select
                    value={autoExistingMusicId}
                    onChange={(e) => setAutoExistingMusicId(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="">Select saved audio/music track...</option>
                    {audioAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({Math.round(a.duration_sec)}s)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {characters.length > 0 && (
                <div>
                  <div className="text-xs text-slate-400 mb-1.5">
                    Lock Character Consistency Profiles
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {characters.map((c) => {
                      const active = autoCharIds.includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            setAutoCharIds((prev) =>
                              active ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                            )
                          }
                          className={`min-h-[44px] px-3 py-1.5 rounded-lg text-xs border ${
                            active
                              ? 'bg-indigo-600/25 border-indigo-500 text-white'
                              : 'bg-[#090A0F] border-white/[0.08] text-slate-400'
                          }`}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={isAutoProducing}
                onClick={() => void handleAutoProduce()}
                className="w-full min-h-[52px] inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {isAutoProducing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Sparkles className="w-5 h-5" />
                )}
                <span>
                  {isAutoProducing
                    ? `Writing Story & Launching ${requiredAutoClips} Clips...`
                    : `Generate Video (${formatClock(autoTargetDurationSec)} · ${requiredAutoClips} Clips)`}
                </span>
              </button>
            </div>

            <div className="xl:col-span-6">{progressDashboard}</div>
          </div>
        </section>
      )}

      {/* TAB 2: 10-SECOND VIDEO CLIP GENERATOR */}
      {studioTab === 'clips' && (
        <section className="p-5 sm:p-6 rounded-2xl bg-[#11131B] border border-indigo-500/25 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-5 h-5 text-indigo-400" />
                <h2 className="font-display text-xl font-semibold tracking-tight text-white">
                  FREE VIDEO GENERATOR · 10-Second Clip Studio
                </h2>
              </div>
              <p className="text-xs text-slate-400">
                Free-only video generation · Up to 10s per clip · Real ffprobe duration displayed · Quick Merge or Cinematic Merge into one MP4.
              </p>
            </div>

            <div className="flex items-center gap-3 text-xs">
              <span
                className={`font-medium ${
                  clipEngineMode === 'keyframe_motion'
                    ? 'text-emerald-400'
                    : freeStatus?.available
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                }`}
              >
                {checkingStatus
                  ? 'Checking free quota...'
                  : clipEngineMode === 'keyframe_motion'
                    ? 'Free AI Keyframe + Exact 10s Motion Ready'
                    : freeStatus?.available
                      ? `${activeProvider?.providerName || 'Online Free Video AI'} Ready`
                      : 'Online ZeroGPU Quota Unavailable'}
              </span>
              <button
                type="button"
                onClick={() => void refreshFreeStatus()}
                disabled={checkingStatus}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
                <span>Check Quota</span>
              </button>
            </div>
          </div>

          {freeError && (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-sm flex items-start gap-3">
              <AlertCircle className="w-5 h-5 shrink-0 text-rose-400 mt-0.5" />
              <div className="space-y-1">
                <div className="font-medium">Free Video Provider Status</div>
                <p className="text-xs text-rose-200/95">{freeError}</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <div className="xl:col-span-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Free Clip Engine
                  </label>
                  <select
                    value={clipEngineMode}
                    onChange={(e) => {
                      setClipEngineMode(e.target.value as 'online' | 'keyframe_motion');
                      setFreeError('');
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="keyframe_motion">
                      Free AI Keyframe + Exact 10s HD Motion MP4
                    </option>
                    <option value="online">
                      Online Free Video AI (ZeroGPU ~5s–8.5s Native Cap)
                    </option>
                  </select>
                </div>

                {clipEngineMode === 'online' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      ZeroGPU Video Adapter
                    </label>
                    <select
                      value={clipProviderId}
                      onChange={(e) =>
                        setClipProviderId(
                          e.target.value as
                            | 'auto'
                            | 'hf-zerogpu-ltx-video-distilled'
                            | 'hf-zerogpu-wan2-1-fast'
                        )
                      }
                      className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                    >
                      <option value="auto">Auto (Best Available Free ZeroGPU)</option>
                      <option value="hf-zerogpu-ltx-video-distilled">
                        LTX-Video Distilled (~8.5s max)
                      </option>
                      <option value="hf-zerogpu-wan2-1-fast">
                        Wan 2.1 Fast (5s max)
                      </option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Target Clip Duration (Max 10s)
                    </label>
                    <select
                      value={freeDurationSec}
                      onChange={(e) => setFreeDurationSec(Math.min(10, Number(e.target.value)))}
                      className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white font-mono-tabular"
                    >
                      {FREE_CLIP_SECONDS.map((s) => (
                        <option key={s} value={s}>
                          {s} seconds {s === 10 ? '(Exact 10s Free Clip)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {clipEngineMode === 'online' && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs">
                  Honest duration check: Free Hugging Face ZeroGPU video adapters cap native clips at ~5s (Wan 2.1) or ~8.5s (LTX-Video). Every saved clip shows its exact probed duration.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Scene Title
                  </label>
                  <input
                    type="text"
                    value={freeTitle}
                    onChange={(e) => setFreeTitle(e.target.value)}
                    placeholder={`Clip ${clipSlots.length + 1}`}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white"
                  />
                </div>
                {clipEngineMode === 'online' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Target Duration (Max 10s)
                    </label>
                    <select
                      value={freeDurationSec}
                      onChange={(e) => setFreeDurationSec(Math.min(10, Number(e.target.value)))}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white font-mono-tabular"
                    >
                      {FREE_CLIP_SECONDS.map((s) => (
                        <option key={s} value={s}>
                          {s}s Target (Probed duration verified)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Video Prompt (Clip {clipSlots.length + 1})
                </label>
                <textarea
                  ref={promptTextareaRef}
                  rows={3}
                  value={freePrompt}
                  onChange={(e) => setFreePrompt(e.target.value)}
                  placeholder="Describe this 10-second scene shot (subject, wardrobe, camera motion, lighting)..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Style</label>
                  <select
                    value={freeStyle}
                    onChange={(e) => setFreeStyle(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    {styles.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Aspect Ratio</label>
                  <select
                    value={freeAspectRatio}
                    onChange={(e) => setFreeAspectRatio(e.target.value as AspectRatio)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="16:9">16:9 Landscape</option>
                    <option value="9:16">9:16 Portrait</option>
                    <option value="1:1">1:1 Square</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Optional Image Frame
                  </label>
                  <select
                    value={freeSourceImageId}
                    onChange={(e) => setFreeSourceImageId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="">Auto / Text-to-Video</option>
                    {imageAssets.map((img) => (
                      <option key={img.id} value={img.id}>
                        {img.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isGeneratingClip}
                  onClick={() => void generateIntoSlot()}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {isGeneratingClip ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                  <span>
                    {isGeneratingClip
                      ? `Generating Clip ${clipSlots.length + 1}...`
                      : 'Generate 10-Second Video'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isGeneratingClip}
                  onClick={handleGenerateAnotherClip}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-slate-100 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Generate Another Clip</span>
                </button>

                <button
                  type="button"
                  disabled={completedSlotAssets.length === 0 || isMerging}
                  onClick={() => void handleMergeClips()}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-medium transition-colors disabled:opacity-45 whitespace-nowrap"
                >
                  {isMerging ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Layers className="w-4 h-4" />
                  )}
                  <span>{isMerging ? 'Merging...' : 'Merge Videos'}</span>
                </button>

                {downloadableAsset ? (
                  <a
                    href={assetUrl(downloadableAsset.id, true)}
                    download
                    className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-medium transition-colors whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download MP4</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-slate-500 text-xs sm:text-sm font-medium cursor-not-allowed whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download MP4</span>
                  </button>
                )}
              </div>

              <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white">
                    10-Second Clip Sequence ({clipSlots.length} clips ·{' '}
                    {completedSlotAssets.length} completed)
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={clipMergeMode}
                      onChange={(e) => setClipMergeMode(e.target.value as 'cinematic' | 'quick')}
                      className="min-h-[36px] px-2 py-1 rounded bg-[#090A0F] border border-white/[0.1] text-[11px] text-slate-300"
                    >
                      <option value="cinematic">Cinematic Merge</option>
                      <option value="quick">Quick Merge</option>
                    </select>
                    <select
                      value={mergeQuality}
                      onChange={(e) => setMergeQuality(e.target.value as VideoQuality)}
                      className="min-h-[36px] px-2 py-1 rounded bg-[#090A0F] border border-white/[0.1] text-[11px] text-slate-300"
                    >
                      {FREE_QUALITIES.map((q) => (
                        <option key={q} value={q}>
                          Export {q}
                        </option>
                      ))}
                    </select>
                    {videoAssets.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          const found = videoAssets.find((v) => v.id === e.target.value);
                          if (found) {
                            setClipSlots((prev) => [
                              ...prev,
                              {
                                slotId: `saved_${Date.now()}_${found.id}`,
                                sceneNumber: prev.length + 1,
                                title: found.title,
                                prompt: found.title,
                                requestedDurationSec: Math.round(found.duration_sec || 10),
                                actualDurationSec: found.duration_sec,
                                status: 'completed',
                                asset: found,
                              },
                            ]);
                          }
                        }}
                        className="min-h-[36px] px-2 py-1 rounded bg-[#090A0F] border border-white/[0.1] text-[11px] text-slate-300 max-w-[165px]"
                      >
                        <option value="">+ Add saved clip...</option>
                        {videoAssets.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.title} ({v.duration_sec.toFixed(1)}s)
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                {clipSlots.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    Generate Clip 1 above, then click Generate Another Clip for Clip 2, Clip 3, and beyond.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pe-1">
                    {clipSlots.map((slot, idx) => {
                      const actualDur = getEffectiveDuration(slot.asset, slot.actualDurationSec);
                      return (
                        <div
                          key={slot.slotId}
                          className={`p-3 rounded-lg border space-y-2 text-xs ${
                            slot.asset && previewAsset?.id === slot.asset.id
                              ? 'bg-indigo-600/15 border-indigo-500/40'
                              : 'bg-[#090A0F] border-white/[0.06]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-medium text-white truncate">
                              Scene {idx + 1}: {slot.title}
                            </div>
                            <span
                              className={`font-mono-tabular text-[11px] shrink-0 ${
                                slot.status === 'completed'
                                  ? 'text-emerald-400'
                                  : slot.status === 'failed'
                                    ? 'text-rose-400'
                                    : 'text-indigo-300'
                              }`}
                            >
                              {slot.status === 'completed'
                                ? `Actual: ${actualDur.toFixed(1)}s${
                                    actualDur < slot.requestedDurationSec - 0.5
                                      ? ` (Target ${slot.requestedDurationSec}s)`
                                      : ''
                                  }`
                                : slot.status.toUpperCase()}
                            </span>
                          </div>

                          <input
                            type="text"
                            value={slot.prompt}
                            onChange={(e) => {
                              const val = e.target.value;
                              setClipSlots((prev) =>
                                prev.map((s) =>
                                  s.slotId === slot.slotId ? { ...s, prompt: val } : s
                                )
                              );
                            }}
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded bg-[#11131B] border border-white/[0.08] text-slate-300 text-[11px]"
                          />

                          {slot.errorMessage && (
                            <div className="text-[11px] text-rose-300">{slot.errorMessage}</div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              {slot.asset && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setPreviewAsset(slot.asset!)}
                                    className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                                  >
                                    <Play className="w-3 h-3" /> Preview
                                  </button>
                                  <a
                                    href={assetUrl(slot.asset.id, true)}
                                    download
                                    className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 font-medium"
                                  >
                                    <Download className="w-3 h-3" /> Download
                                  </a>
                                </>
                              )}
                              <button
                                type="button"
                                disabled={isGeneratingClip}
                                onClick={() => void generateIntoSlot(idx)}
                                className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 disabled:opacity-40"
                              >
                                <RotateCcw className="w-3 h-3" /> Regenerate
                              </button>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => moveSlot(idx, -1)}
                                disabled={idx === 0}
                                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded bg-white/[0.05] text-slate-300 disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveSlot(idx, 1)}
                                disabled={idx === clipSlots.length - 1}
                                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded bg-white/[0.05] text-slate-300 disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void deleteSlot(slot)}
                                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded bg-white/[0.05] text-slate-400 hover:text-rose-400"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="xl:col-span-6 p-5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-display text-sm font-semibold text-white">
                  {mergedExportAsset && previewAsset?.id === mergedExportAsset.id
                    ? 'Merged Final MP4 Preview'
                    : previewAsset
                      ? `Clip Preview: ${previewAsset.title}`
                      : 'Clip & Final MP4 Preview'}
                </span>
                {previewAsset && (
                  <span className="font-mono-tabular text-slate-400">
                    Actual: {previewAsset.duration_sec.toFixed(1)}s · {previewAsset.width}x
                    {previewAsset.height}
                  </span>
                )}
              </div>

              <div className="aspect-video rounded-xl overflow-hidden bg-black border border-white/[0.08] flex items-center justify-center">
                {isGeneratingClip || isMerging ? (
                  <div className="text-center space-y-2.5 text-slate-300 px-4">
                    <Loader2 className="w-8 h-8 animate-spin text-indigo-400 mx-auto" />
                    <div className="text-sm font-medium">
                      {isMerging
                        ? 'Merging clips into final MP4 via FFmpeg...'
                        : clipEngineMode === 'keyframe_motion'
                          ? 'Generating AI keyframe + 10s HD cinema motion...'
                          : 'Requesting free online video clip...'}
                    </div>
                    <p className="text-xs text-slate-500">
                      Verifying real MP4 stream and duration via ffprobe.
                    </p>
                  </div>
                ) : previewAsset ? (
                  <video
                    key={previewAsset.id}
                    src={assetUrl(previewAsset.id)}
                    controls
                    autoPlay
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="text-center space-y-2 text-slate-500 px-6">
                    <Film className="w-9 h-9 mx-auto text-slate-600" />
                    <div className="text-sm text-slate-300">No clip selected</div>
                    <p className="text-xs text-slate-500">
                      Generate a clip (max 10s) or click Preview on any generated clip.
                    </p>
                  </div>
                )}
              </div>

              {previewAsset && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPreviewAsset(previewAsset)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 font-medium"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Preview</span>
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenExportInEditor(previewAsset.id)}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 font-medium"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      <span>Open in Editor</span>
                    </button>
                    <a
                      href={assetUrl(previewAsset.id, true)}
                      download
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs text-white font-medium"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download MP4</span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: 7-MODE PIPELINE */}
      {studioTab === 'advanced' && (
        <section className="p-5 sm:p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-5">
          <div>
            <h3 className="font-display text-lg font-semibold text-white">
              7-Mode Custom Cinema Pipeline (1–30 Minutes &amp; Custom)
            </h3>
            <p className="text-xs text-slate-400">
              Review/edit scene prompts before rendering · Supports Image-to-Video, Story, Script, Audio-to-Video, Reference Video, and Character Locks.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 p-1.5 rounded-xl bg-[#090A0F] border border-white/[0.08]">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  onModeChange(m.id);
                  setPlannerError('');
                }}
                className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === m.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {plannerError && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{plannerError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <div className="xl:col-span-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Target Film Length
                  </label>
                  <select
                    value={longDurationMode}
                    onChange={(e) => setLongDurationMode(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white font-mono-tabular"
                  >
                    {LONG_VIDEO_PRESETS.map((m) => (
                      <option key={m} value={String(m)}>
                        {m} {m === 1 ? 'minute' : 'minutes'} ({Math.ceil((m * 60) / longClipSec)} clips)
                      </option>
                    ))}
                    <option value="custom">Custom Duration</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Production Title
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Clip Generator Engine
                  </label>
                  <select
                    value={longEngineId}
                    onChange={(e) =>
                      setLongEngineId(
                        e.target.value as
                          | 'ffmpeg-motion-renderer'
                          | 'hf-zerogpu-ltx-video-distilled'
                          | 'hf-zerogpu-wan2-1-fast'
                      )
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="ffmpeg-motion-renderer">
                      Free AI Keyframes + 10s HD Motion
                    </option>
                    <option value="hf-zerogpu-ltx-video-distilled">
                      ZeroGPU LTX-Video Free (~8.5s cap)
                    </option>
                    <option value="hf-zerogpu-wan2-1-fast">
                      ZeroGPU Wan 2.1 Fast Free (5s cap)
                    </option>
                  </select>
                </div>
              </div>

              {longDisclosure && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs">
                  {longDisclosure}
                </div>
              )}

              {longDurationMode === 'custom' && (
                <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-[#090A0F] border border-white/[0.08] text-xs">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Minutes (0–60)</label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={longCustomMinutes}
                      onChange={(e) =>
                        setLongCustomMinutes(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                      }
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#11131B] border border-white/[0.1] text-white font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Seconds (0–59)</label>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={longCustomSeconds}
                      onChange={(e) =>
                        setLongCustomSeconds(Math.max(0, Math.min(59, Number(e.target.value) || 0)))
                      }
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#11131B] border border-white/[0.1] text-white font-mono-tabular"
                    />
                  </div>
                </div>
              )}

              <div className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-indigo-200">
                  <Clock className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span>
                    Long Video Calculation: <strong className="font-mono-tabular">{formatClock(longTargetDurationSec)}</strong> ÷{' '}
                    <strong className="font-mono-tabular">{longClipSec}s/clip</strong> ={' '}
                    <strong className="font-mono-tabular">{requiredClipsForMinutes}</strong> clips
                  </span>
                </div>
                <span className="font-mono-tabular text-indigo-300">
                  {longTargetDurationSec}s total
                </span>
              </div>

              {mode === 'image_to_video' && (
                <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-200">
                      Source Image Frame
                    </span>
                    <label className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-md bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 text-xs cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{isUploading ? 'Uploading...' : 'Upload Image'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleFileUpload(f, 'image');
                        }}
                      />
                    </label>
                  </div>
                  {imageAssets.length > 0 && (
                    <div className="grid grid-cols-5 sm:grid-cols-7 gap-2 max-h-24 overflow-y-auto">
                      {imageAssets.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => setSelectedImageAssetId(img.id)}
                          className={`aspect-square rounded-lg overflow-hidden border-2 ${
                            selectedImageAssetId === img.id
                              ? 'border-indigo-500'
                              : 'border-white/[0.08] opacity-75'
                          }`}
                        >
                          <img
                            src={assetUrl(img.id)}
                            alt={img.title}
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={cameraMotion}
                      onChange={(e) => setCameraMotion(e.target.value)}
                      className="min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                    >
                      <option value="zoom_in">Slow Push / Zoom In</option>
                      <option value="zoom_out">Pull Back / Zoom Out</option>
                      <option value="pan_left">Pan Left</option>
                      <option value="pan_right">Pan Right</option>
                      <option value="tilt_up">Tilt Up</option>
                    </select>
                    <select
                      value={motionIntensity}
                      onChange={(e) =>
                        setMotionIntensity(e.target.value as 'low' | 'medium' | 'high')
                      }
                      className="min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                    >
                      <option value="low">Subtle / Low</option>
                      <option value="medium">Balanced / Medium</option>
                      <option value="high">Dynamic / High</option>
                    </select>
                  </div>
                </div>
              )}

              {mode === 'audio_to_video' && (
                <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-200">Source Audio File</span>
                    <label className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-md bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 text-xs cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Audio</span>
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleFileUpload(f, 'audio');
                        }}
                      />
                    </label>
                  </div>
                  <select
                    value={selectedAudioAssetId}
                    onChange={(e) => setSelectedAudioAssetId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="">Select audio track...</option>
                    {audioAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({Math.round(a.duration_sec)}s)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {mode === 'reference_to_video' && (
                <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-200">Reference Video</span>
                    <label className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-md bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 text-xs cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload MP4</span>
                      <input
                        type="file"
                        accept="video/mp4,video/quicktime,video/webm"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleFileUpload(f, 'video');
                        }}
                      />
                    </label>
                  </div>
                  <select
                    value={selectedRefVideoAssetId}
                    onChange={(e) => setSelectedRefVideoAssetId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    <option value="">Select reference video...</option>
                    {videoAssets.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title} ({Math.round(v.duration_sec)}s)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {mode === 'script_to_video' ? (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-slate-300">Script Input</label>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs text-indigo-400 hover:text-indigo-300"
                    >
                      Import .txt
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".txt,.md,.srt"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setScriptInput(await f.text());
                      }}
                    />
                  </div>
                  <textarea
                    rows={4}
                    value={scriptInput}
                    onChange={(e) => setScriptInput(e.target.value)}
                    placeholder="Paste script to divide into 10-second scene prompts..."
                    className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Story Idea / Topic
                  </label>
                  <textarea
                    rows={3}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Describe the story, main character, world, and arc for the full video..."
                    className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  />
                </div>
              )}

              {characters.length > 0 && (
                <div>
                  <div className="text-xs text-slate-400 mb-1.5">
                    Lock Character Consistency Profiles
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {characters.map((c) => {
                      const active = selectedCharIds.includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            setSelectedCharIds((prev) =>
                              active ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                            )
                          }
                          className={`min-h-[44px] px-3 py-1.5 rounded-lg text-xs border ${
                            active
                              ? 'bg-indigo-600/25 border-indigo-500 text-white'
                              : 'bg-[#090A0F] border-white/[0.08] text-slate-400'
                          }`}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <select
                  value={style}
                  onChange={(e) => setStyle(e.target.value)}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {styles.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                  <option value="1:1">1:1</option>
                </select>
                <select
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as VideoQuality)}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {FREE_QUALITIES.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {languages.map((l) => (
                    <option key={l.code} value={l.name}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <select
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id}
                    </option>
                  ))}
                </select>
                <select
                  value={longMergeMode}
                  onChange={(e) => setLongMergeMode(e.target.value as 'cinematic' | 'quick')}
                  className="min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  <option value="cinematic">Cinematic Merge</option>
                  <option value="quick">Quick Merge</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                <label className="inline-flex items-center gap-1.5 min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={includeNarration}
                    onChange={(e) => setIncludeNarration(e.target.checked)}
                    className="accent-indigo-500 w-4 h-4"
                  />
                  <span>Voice Narration</span>
                </label>
                <label className="inline-flex items-center gap-1.5 min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={includeMusic}
                    onChange={(e) => setIncludeMusic(e.target.checked)}
                    className="accent-indigo-500 w-4 h-4"
                  />
                  <span>Background Music</span>
                </label>
                <label className="inline-flex items-center gap-1.5 min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(e) => setIncludeSubtitles(e.target.checked)}
                    className="accent-indigo-500 w-4 h-4"
                  />
                  <span>Burn Subtitles</span>
                </label>
                <select
                  value={musicMood}
                  onChange={(e) => setMusicMood(e.target.value)}
                  className="min-h-[36px] px-2.5 py-1 rounded bg-[#090A0F] border border-white/[0.1] text-xs"
                >
                  {['Cinematic', 'Documentary', 'Peaceful', 'Nature'].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={introTitle}
                  onChange={(e) => setIntroTitle(e.target.value)}
                  placeholder="Optional Intro Title Card"
                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                />
                <input
                  type="text"
                  value={outroTitle}
                  onChange={(e) => setOutroTitle(e.target.value)}
                  placeholder="Optional Outro Title Card"
                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap gap-2.5">
                {mode !== 'image_to_video' && (
                  <button
                    type="button"
                    disabled={isPlanning}
                    onClick={() => void handleBuildLongOrModePlan()}
                    className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-medium"
                  >
                    {isPlanning ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Wand2 className="w-4 h-4" />
                    )}
                    <span>
                      {isPlanning
                        ? `Writing ${requiredClipsForMinutes} scenes...`
                        : `1. Plan Story & ${requiredClipsForMinutes} Scenes`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={scenes.length === 0 && mode !== 'image_to_video'}
                  onClick={() => void handleStartLongVideoJob()}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-45"
                >
                  <Film className="w-4 h-4" />
                  <span>
                    2. Generate All {scenes.length || requiredClipsForMinutes} Clips &amp; Merge MP4
                  </span>
                </button>
              </div>

              {scenes.length > 0 && (
                <div className="space-y-2.5 max-h-96 overflow-y-auto pe-1 pt-2">
                  {analysisNote && (
                    <p className="text-xs text-slate-400">{analysisNote}</p>
                  )}
                  {scenes.map((scene, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-white">
                          Scene {idx + 1}: {scene.title} ({scene.durationSec}s)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setFreePrompt(
                              scene.videoPrompt || scene.imagePrompt || scene.sceneDescription
                            );
                            setFreeTitle(scene.title);
                            setFreeDurationSec(
                              Math.min(10, Math.max(2, Math.round(scene.durationSec || 10)))
                            );
                            setStudioTab('clips');
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="min-h-[36px] px-2.5 py-1 rounded bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-300 text-[11px]"
                        >
                          Send to Clip Studio
                        </button>
                      </div>
                      <p className="text-slate-400 text-[11px]">
                        {scene.videoPrompt || scene.imagePrompt}
                      </p>
                      <div className="flex items-center gap-2">
                        <ImageIcon className="w-3.5 h-3.5 text-slate-500" />
                        <select
                          value={scene.sourceImageAssetId || ''}
                          onChange={(e) => {
                            const next = [...scenes];
                            next[idx] = { ...scene, sourceImageAssetId: e.target.value };
                            setScenes(next);
                          }}
                          className="flex-1 min-h-[36px] px-2 py-1 rounded bg-[#090A0F] border border-white/[0.08] text-slate-300 text-[11px]"
                        >
                          <option value="">
                            Auto-generate free AI keyframe for Scene {idx + 1}
                          </option>
                          {imageAssets.map((img) => (
                            <option key={img.id} value={img.id}>
                              {img.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="xl:col-span-6">{progressDashboard}</div>
          </div>
        </section>
      )}
    </div>
  );
}
