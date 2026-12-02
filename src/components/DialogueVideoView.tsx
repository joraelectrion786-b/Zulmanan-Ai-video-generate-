import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  MessageSquare,
  Music,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Square,
  Users,
  Volume2,
  Wand2,
} from 'lucide-react';
import { apiFetch, assetUrl } from '../lib/api';
import type {
  AspectRatio,
  CharacterProfile,
  DialogueCharacterPlan,
  DialogueSceneItem,
  DialogueStoryPackage,
  LipSyncStatus,
  LoadedProjectData,
  SeriesWithItems,
  StudioAsset,
  StudioJob,
  StudioJobScene,
  StudioSettings,
  VideoQuality,
  VoiceProfile,
} from '../types';

interface DialogueVideoViewProps {
  styles: string[];
  languages: Array<{ code: string; name: string; nativeName: string }>;
  voices: Array<{ id: string; label: string }>;
  voiceProfiles: VoiceProfile[];
  musicCategories: string[];
  musicInstruments: string[];
  musicIntensities: string[];
  assets: StudioAsset[];
  characters: CharacterProfile[];
  loadedProject?: LoadedProjectData | null;
  newSessionSignal?: number;
  onAssetsChanged: () => void;
  onJobUpdated: () => void;
  onProjectSaved: () => void;
  onOpenProjectInEditor: (projectId: string) => void;
}

const DURATION_PRESETS = [1, 2, 3, 5, 10, 15, 20, 30] as const;

type DialogueVideoProviderId =
  | 'ffmpeg-motion-renderer'
  | 'hf-zerogpu-ltx-video-distilled'
  | 'hf-zerogpu-wan2-1-fast';

interface FreeVideoStatusSnapshot {
  available: boolean;
  message: string;
  providers?: Array<{
    providerId: string;
    providerName: string;
    available: boolean;
    reason?: string;
  }>;
}

const LAST_DIALOGUE_JOB_KEY = 'cinema_last_dialogue_job_id';
const LAST_DIALOGUE_PROJECT_KEY = 'cinema_last_dialogue_project_id';

function getClipSecondsForProvider(providerId: string): number {
  if (providerId === 'hf-zerogpu-wan2-1-fast') return 5;
  if (providerId === 'hf-zerogpu-ltx-video-distilled') return 8;
  return 10;
}

function formatClockTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function DialogueVideoView({
  styles,
  languages,
  voices,
  voiceProfiles,
  musicCategories,
  musicInstruments,
  musicIntensities,
  assets,
  characters,
  loadedProject,
  newSessionSignal,
  onAssetsChanged,
  onJobUpdated,
  onProjectSaved,
  onOpenProjectInEditor,
}: DialogueVideoViewProps) {
  // 6-Step Automatic Inputs
  const [projectId, setProjectId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [topic, setTopic] = useState<string>('');
  const [durationMode, setDurationMode] = useState<string>('1');
  const [customMinutes, setCustomMinutes] = useState<number>(2);
  const [customSeconds, setCustomSeconds] = useState<number>(30);
  const [providerId, setProviderId] = useState<DialogueVideoProviderId>('ffmpeg-motion-renderer');
  const [freeVideoStatus, setFreeVideoStatus] = useState<FreeVideoStatusSnapshot | null>(null);
  const [language, setLanguage] = useState<string>('English');
  const [style, setStyle] = useState<string>(styles[0] || 'Realistic Cinematic');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [quality, setQuality] = useState<VideoQuality>('720p');

  // Voice & Cast State
  const [defaultVoiceChoice, setDefaultVoiceChoice] = useState<string>('Kore');
  const [selectedRefCharIds, setSelectedRefCharIds] = useState<string[]>([]);
  const [castCharacters, setCastCharacters] = useState<DialogueCharacterPlan[]>([]);
  const [fullStory, setFullStory] = useState<string>('');
  const [fullScript, setFullScript] = useState<string>('');
  const [logline, setLogline] = useState<string>('');
  const [plannedScenes, setPlannedScenes] = useState<DialogueSceneItem[]>([]);

  // Music & Mixing State
  const [includeMusic, setIncludeMusic] = useState<boolean>(true);
  const [musicMood, setMusicMood] = useState<string>(musicCategories[0] || 'Cinematic');
  const [musicInstrument, setMusicInstrument] = useState<string>(
    musicInstruments[0] || 'Orchestral'
  );
  const [musicIntensity, setMusicIntensity] = useState<string>(
    musicIntensities[1] || 'Balanced'
  );
  const [existingMusicAssetId, setExistingMusicAssetId] = useState<string>('');
  const [narrationVolume, setNarrationVolume] = useState<number>(1.15);
  const [musicVolume, setMusicVolume] = useState<number>(0.34);
  const [autoSceneMusic, setAutoSceneMusic] = useState<boolean>(true);
  const [includeSubtitles, setIncludeSubtitles] = useState<boolean>(true);
  const [mergeMode, setMergeMode] = useState<'quick' | 'cinematic'>('cinematic');

  // Collection Mode A / Mode B Series Target
  const [seriesList, setSeriesList] = useState<SeriesWithItems[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>('');

  // Lip-sync honest probe
  const [enableLipSync, setEnableLipSync] = useState<boolean>(false);
  const [lipSyncStatus, setLipSyncStatus] = useState<LipSyncStatus | null>(null);
  const [lipSyncLoading, setLipSyncLoading] = useState<boolean>(false);

  // Save / Auto-save state
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveNotice, setSaveNotice] = useState<string>('');
  const [restoredNotice, setRestoredNotice] = useState<string>('');

  // Planning & Rendering job state
  const [isPlanning, setIsPlanning] = useState<boolean>(false);
  const [isLaunching, setIsLaunching] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [activeJob, setActiveJob] = useState<StudioJob | null>(null);
  const [jobScenes, setJobScenes] = useState<StudioJobScene[]>([]);

  const pollTimerRef = useRef<number | null>(null);
  const didAttemptAutoRestoreRef = useRef<boolean>(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiFetch<{ series: SeriesWithItems[] }>('/api/series'),
      apiFetch<StudioSettings>('/api/settings'),
    ])
      .then(([seriesRes, settingsRes]) => {
        if (!active) return;
        setSeriesList(seriesRes.series || []);
        if (!loadedProject?.project.series_id && settingsRes.auto_series_id) {
          setSelectedSeriesId(settingsRes.auto_series_id);
        }
      })
      .catch(() => {
        // optional metadata fetch
      });
    return () => {
      active = false;
    };
  }, [loadedProject?.project.series_id]);

  function applyLoadedProject(data: LoadedProjectData, noticeText: string) {
    const p = data.project;
    setProjectId(p.id);
    setTitle(p.title || '');
    setTopic(p.prompt || p.title || '');
    const targetSec = Math.max(10, Number(p.target_duration_sec || 60));
    const exactMins = targetSec / 60;
    if (
      targetSec % 60 === 0 &&
      (DURATION_PRESETS as readonly number[]).includes(exactMins)
    ) {
      setDurationMode(String(exactMins));
    } else {
      setDurationMode('custom');
      setCustomMinutes(Math.floor(targetSec / 60));
      setCustomSeconds(targetSec % 60);
    }
    setLanguage(p.language || 'English');
    setStyle(p.style || 'Realistic Cinematic');
    setAspectRatio(p.aspect_ratio || '16:9');
    setQuality(p.resolution || '720p');
    setMusicMood(p.music_mood || 'Cinematic');
    setExistingMusicAssetId(p.music_asset_id || '');
    setSelectedSeriesId(p.series_id || '');

    const parsedStory = safeParseJson<{
      title?: string;
      logline?: string;
      fullStory?: string;
    }>(p.story_json, {});
    const parsedScript = safeParseJson<{ fullScript?: string }>(p.script_json, {});
    const parsedChars = safeParseJson<DialogueCharacterPlan[]>(p.characters_json, []);
    const parsedScenes = safeParseJson<Array<Record<string, unknown>>>(p.scenes_json, []);
    const parsedEdit = safeParseJson<Record<string, unknown>>(p.editing_settings_json, {});

    setLogline(parsedStory.logline || '');
    setFullStory(parsedStory.fullStory || '');
    setFullScript(parsedScript.fullScript || '');
    setCastCharacters(Array.isArray(parsedChars) ? parsedChars : []);

    if (
      parsedEdit.providerId === 'ffmpeg-motion-renderer' ||
      parsedEdit.providerId === 'hf-zerogpu-ltx-video-distilled' ||
      parsedEdit.providerId === 'hf-zerogpu-wan2-1-fast'
    ) {
      setProviderId(parsedEdit.providerId);
    }
    if (typeof parsedEdit.narrationVolume === 'number') {
      setNarrationVolume(parsedEdit.narrationVolume);
    }
    if (typeof parsedEdit.musicVolume === 'number') {
      setMusicVolume(parsedEdit.musicVolume);
    }
    if (typeof parsedEdit.musicInstrument === 'string') {
      setMusicInstrument(parsedEdit.musicInstrument);
    }
    if (typeof parsedEdit.musicIntensity === 'string') {
      setMusicIntensity(parsedEdit.musicIntensity);
    }
    if (typeof parsedEdit.includeMusic === 'boolean') {
      setIncludeMusic(parsedEdit.includeMusic);
    }
    if (typeof parsedEdit.autoSceneMusic === 'boolean') {
      setAutoSceneMusic(parsedEdit.autoSceneMusic);
    }
    if (typeof parsedEdit.includeSubtitles === 'boolean') {
      setIncludeSubtitles(parsedEdit.includeSubtitles);
    }
    if (typeof parsedEdit.enableLipSync === 'boolean') {
      setEnableLipSync(parsedEdit.enableLipSync);
    }
    if (parsedEdit.mergeMode === 'quick' || parsedEdit.mergeMode === 'cinematic') {
      setMergeMode(parsedEdit.mergeMode);
    }

    if (Array.isArray(parsedScenes) && parsedScenes.length > 0) {
      setPlannedScenes(
        parsedScenes.map((s, idx) => ({
          sceneIndex: Number(s.sceneIndex ?? idx + 1),
          title: String(s.title ?? `Scene ${idx + 1}`),
          durationSec: Number(s.durationSec ?? 10),
          startTimestampSec: Number(s.startTimestampSec ?? idx * 10),
          endTimestampSec: Number(s.endTimestampSec ?? (idx + 1) * 10),
          sceneDescription: String(s.sceneDescription ?? s.prompt ?? ''),
          characterName: String(s.characterName ?? 'Narrator'),
          dialogueText: String(s.dialogueText ?? s.narrationText ?? ''),
          subtitleText: String(s.subtitleText ?? s.dialogueText ?? ''),
          voiceName: String(s.voiceName ?? 'Kore'),
          voiceProfileId: typeof s.voiceProfileId === 'string' ? s.voiceProfileId : '',
          imagePrompt: String(s.imagePrompt ?? s.visualPrompt ?? ''),
          videoPrompt: String(s.videoPrompt ?? s.prompt ?? ''),
          cameraMotion: String(s.cameraMotion ?? 'zoom_in'),
          facialExpression: String(s.facialExpression ?? ''),
          bodyMovement: String(s.bodyMovement ?? ''),
          sceneLocation: String(s.sceneLocation ?? ''),
          sceneMood: String(s.sceneMood ?? ''),
        }))
      );
    }

    if (data.jobs && data.jobs.length > 0) {
      setActiveJob(data.jobs[0]);
      setJobScenes(data.latestJobScenes || []);
      try {
        window.localStorage.setItem(LAST_DIALOGUE_JOB_KEY, data.jobs[0].id);
        window.localStorage.setItem(LAST_DIALOGUE_PROJECT_KEY, p.id);
      } catch {
        // ignore storage restrictions
      }
    } else {
      setActiveJob(null);
      setJobScenes([]);
    }
    setSaveNotice(noticeText);
  }

  // Hydrate when user reopens a saved project from MY PROJECTS
  useEffect(() => {
    if (!loadedProject) return;
    applyLoadedProject(loadedProject, `Loaded "${loadedProject.project.title}" from MY PROJECTS.`);
  }, [loadedProject]);

  function handleResetNewFilm() {
    setProjectId('');
    setTitle('');
    setTopic('');
    setDurationMode('1');
    setCustomMinutes(2);
    setCustomSeconds(30);
    setCastCharacters([]);
    setFullStory('');
    setFullScript('');
    setLogline('');
    setPlannedScenes([]);
    setActiveJob(null);
    setJobScenes([]);
    setSaveNotice('');
    setRestoredNotice('');
    setErrorMsg('');
    try {
      window.localStorage.removeItem(LAST_DIALOGUE_JOB_KEY);
      window.localStorage.removeItem(LAST_DIALOGUE_PROJECT_KEY);
    } catch {
      // ignore
    }
  }

  const prevResetSignalRef = useRef<number | undefined>(newSessionSignal);
  useEffect(() => {
    if (
      newSessionSignal !== undefined &&
      newSessionSignal !== prevResetSignalRef.current
    ) {
      prevResetSignalRef.current = newSessionSignal;
      handleResetNewFilm();
    }
  }, [newSessionSignal]);

  // Auto-restore latest active, interrupted, or saved Dialogue job after browser refresh
  useEffect(() => {
    if (loadedProject || didAttemptAutoRestoreRef.current) return;
    didAttemptAutoRestoreRef.current = true;

    async function restoreOnMount() {
      try {
        const jobsRes = await apiFetch<{ jobs: StudioJob[] }>('/api/jobs');
        const dialogueJobs = (jobsRes.jobs || []).filter(
          (j) => j.job_type === 'dialogue_video'
        );
        if (dialogueJobs.length === 0) return;

        let savedJobId = '';
        try {
          savedJobId = window.localStorage.getItem(LAST_DIALOGUE_JOB_KEY) || '';
        } catch {
          // ignore
        }

        const candidate =
          dialogueJobs.find((j) => j.status === 'processing' || j.status === 'queued') ||
          dialogueJobs.find((j) => j.id === savedJobId) ||
          dialogueJobs.find((j) => j.status === 'failed') ||
          dialogueJobs[0];

        if (!candidate) return;

        if (candidate.project_id) {
          const loaded = await apiFetch<LoadedProjectData>(
            `/api/projects/${candidate.project_id}`
          );
          applyLoadedProject(loaded, `Session restored: "${loaded.project.title}"`);
          if (candidate.status === 'failed' || candidate.status === 'processing' || candidate.status === 'queued') {
            setRestoredNotice(
              candidate.status === 'failed'
                ? `Restored interrupted Dialogue render (${candidate.completed_scenes}/${candidate.total_scenes} completed clips preserved). Click Resume to finish only the remaining scenes.`
                : `Live Dialogue render resumed monitoring (${candidate.completed_scenes}/${candidate.total_scenes} clips).`
            );
          }
        } else {
          const detail = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
            `/api/jobs/${candidate.id}`
          );
          setActiveJob(detail.job);
          setJobScenes(detail.scenes);
        }
      } catch {
        // Non-fatal restore attempt
      }
    }

    void restoreOnMount();
  }, [loadedProject]);

  async function refreshLipSyncStatus() {
    setLipSyncLoading(true);
    try {
      const [status, freeVid] = await Promise.all([
        apiFetch<LipSyncStatus>('/api/lip-sync/status'),
        apiFetch<FreeVideoStatusSnapshot>('/api/free-video/status').catch(() => null),
      ]);
      setLipSyncStatus(status);
      if (freeVid) setFreeVideoStatus(freeVid);
    } catch {
      // ignore probe errors
    } finally {
      setLipSyncLoading(false);
    }
  }

  useEffect(() => {
    void refreshLipSyncStatus();
  }, []);

  // Poll active background render job
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.status !== 'processing' && activeJob.status !== 'queued') {
      return;
    }
    const jobId = activeJob.id;
    const poll = async () => {
      try {
        const res = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
          `/api/jobs/${jobId}`
        );
        setActiveJob(res.job);
        setJobScenes(res.scenes);
        if (res.job.status === 'completed' || res.job.status === 'failed' || res.job.status === 'cancelled') {
          onAssetsChanged();
          onJobUpdated();
        }
      } catch {
        // transient poll error
      }
    };
    pollTimerRef.current = window.setInterval(() => void poll(), 2500);
    return () => {
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
  }, [activeJob?.id, activeJob?.status, onAssetsChanged, onJobUpdated]);

  function decodeVoiceChoice(val: string): { voiceName: string; voiceProfileId?: string } {
    if (val.startsWith('vp:')) {
      const vpId = val.slice(3);
      const vp = voiceProfiles.find((x) => x.id === vpId);
      return {
        voiceName: vp?.base_tts_voice || 'Kore',
        voiceProfileId: vpId,
      };
    }
    return { voiceName: val || 'Kore', voiceProfileId: undefined };
  }

  const targetDurationSec =
    durationMode === 'custom'
      ? Math.max(10, Math.min(3600, customMinutes * 60 + customSeconds))
      : Math.max(1, Number(durationMode) || 1) * 60;
  const clipDurationSec = getClipSecondsForProvider(providerId);
  const requiredClips = Math.max(1, Math.ceil(targetDurationSec / clipDurationSec));
  const selectedProviderLive = freeVideoStatus?.providers?.find(
    (p) => p.providerId === providerId
  );

  async function persistProjectState(silent = false) {
    if (!title.trim() && !topic.trim() && plannedScenes.length === 0) return;
    if (!silent) setIsSaving(true);
    setErrorMsg('');
    try {
      const payload = {
        title: (title || topic || 'AI Dialogue Cinema').slice(0, 120),
        mode: 'dialogue_video',
        style,
        aspectRatio,
        resolution: quality,
        targetDurationSec,
        language,
        prompt: topic,
        story: { title: title || topic, logline, fullStory },
        script: { fullScript },
        scenes: plannedScenes,
        characters: castCharacters,
        musicMood,
        musicAssetId: existingMusicAssetId,
        seriesId: selectedSeriesId,
        editingSettings: {
          narrationVolume,
          musicVolume,
          musicInstrument,
          musicIntensity,
          includeMusic,
          autoSceneMusic,
          includeSubtitles,
          enableLipSync,
          mergeMode,
          providerId,
          seriesId: selectedSeriesId,
        },
        status: activeJob?.status === 'completed' ? 'completed' : 'draft',
      };

      if (projectId) {
        await apiFetch(`/api/projects/${projectId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        const res = await apiFetch<{ project: { id: string } }>('/api/projects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setProjectId(res.project.id);
        try {
          window.localStorage.setItem(LAST_DIALOGUE_PROJECT_KEY, res.project.id);
        } catch {
          // ignore
        }
      }
      setSaveNotice(`Saved at ${new Date().toLocaleTimeString()}`);
      onProjectSaved();
    } catch (err) {
      if (!silent) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to save project.');
      }
    } finally {
      if (!silent) setIsSaving(false);
    }
  }

  // Debounced auto-save when project already exists
  useEffect(() => {
    if (!autoSaveEnabled || !projectId) return;
    const t = window.setTimeout(() => {
      void persistProjectState(true);
    }, 1800);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    autoSaveEnabled,
    projectId,
    title,
    topic,
    castCharacters,
    plannedScenes,
    narrationVolume,
    musicVolume,
    musicMood,
    musicInstrument,
    musicIntensity,
    providerId,
    targetDurationSec,
  ]);

  async function handlePlanStoryAndCast() {
    if (!topic.trim()) {
      setErrorMsg('Enter a story topic or dialogue scenario first.');
      return;
    }
    setErrorMsg('');
    setRestoredNotice('');
    setIsPlanning(true);
    try {
      const def = decodeVoiceChoice(defaultVoiceChoice);
      const pkg = await apiFetch<
        DialogueStoryPackage & {
          durationMinutes: number;
          targetDurationSec: number;
          clipDurationSec: number;
          requiredClips: number;
        }
      >('/api/dialogue/plan', {
        method: 'POST',
        body: JSON.stringify({
          topic,
          targetDurationSec,
          providerId,
          language,
          style,
          defaultVoiceName: def.voiceName,
          characterIds: selectedRefCharIds,
        }),
      });
      setTitle(pkg.title);
      setLogline(pkg.logline);
      setFullStory(pkg.fullStory);
      setFullScript(pkg.fullScript);
      // Apply MY VOICE default if selected
      const chars = pkg.characters.map((c, idx) =>
        def.voiceProfileId && idx === 0
          ? { ...c, voiceProfileId: def.voiceProfileId, voiceName: def.voiceName }
          : c
      );
      setCastCharacters(chars);
      setPlannedScenes(pkg.scenes);
      setSaveNotice(
        `Generated ${pkg.scenes.length} × ${pkg.clipDurationSec || clipDurationSec}s dialogue scenes. Review voices or click GENERATE.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate dialogue story plan.');
    } finally {
      setIsPlanning(false);
    }
  }

  function updateCharacterVoice(charName: string, encodedChoice: string) {
    const decoded = decodeVoiceChoice(encodedChoice);
    setCastCharacters((prev) =>
      prev.map((c) =>
        c.name === charName
          ? { ...c, voiceName: decoded.voiceName, voiceProfileId: decoded.voiceProfileId }
          : c
      )
    );
    setPlannedScenes((prev) =>
      prev.map((s) =>
        s.characterName === charName
          ? { ...s, voiceName: decoded.voiceName, voiceProfileId: decoded.voiceProfileId }
          : s
      )
    );
  }

  async function handleStartDialogueRender() {
    if (!topic.trim() && plannedScenes.length === 0) {
      setErrorMsg('Enter a story topic or generate a dialogue plan first.');
      return;
    }
    setErrorMsg('');
    setRestoredNotice('');
    setIsLaunching(true);
    try {
      const def = decodeVoiceChoice(defaultVoiceChoice);
      const res = await apiFetch<{
        job: StudioJob;
        scenes: StudioJobScene[];
        projectId: string;
        title: string;
        characters: DialogueCharacterPlan[];
      }>('/api/dialogue/render', {
        method: 'POST',
        body: JSON.stringify({
          projectId: projectId || undefined,
          title: title || undefined,
          topic,
          targetDurationSec,
          providerId,
          language,
          style,
          aspectRatio,
          quality,
          defaultVoiceName: def.voiceName,
          defaultVoiceProfileId: def.voiceProfileId,
          characterIds: selectedRefCharIds,
          characters: castCharacters,
          scenes: plannedScenes,
          fullStory,
          fullScript,
          logline,
          enableLipSync,
          includeMusic,
          autoSceneMusic,
          musicMood,
          musicInstrument,
          musicIntensity,
          existingMusicAssetId: existingMusicAssetId || undefined,
          includeSubtitles,
          narrationVolume,
          musicVolume,
          mergeMode,
          seriesId: selectedSeriesId,
        }),
      });
      setProjectId(res.projectId);
      setTitle(res.title);
      if (res.characters?.length) setCastCharacters(res.characters);
      setActiveJob(res.job);
      setJobScenes(res.scenes);
      try {
        window.localStorage.setItem(LAST_DIALOGUE_JOB_KEY, res.job.id);
        window.localStorage.setItem(LAST_DIALOGUE_PROJECT_KEY, res.projectId);
      } catch {
        // ignore
      }
      onJobUpdated();
      onProjectSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dialogue video render failed to start.');
    } finally {
      setIsLaunching(false);
    }
  }

  async function handleJobAction(action: 'cancel' | 'resume' | 'merge-completed') {
    if (!activeJob) return;
    setErrorMsg('');
    setRestoredNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; outputAssetId?: string }>(
        `/api/jobs/${activeJob.id}/${action}`,
        { method: 'POST' }
      );
      const refreshed = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
        `/api/jobs/${activeJob.id}`
      );
      setActiveJob(refreshed.job);
      setJobScenes(refreshed.scenes);
      if (res.outputAssetId) onAssetsChanged();
      onJobUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Action "${action}" failed.`);
    }
  }

  async function handleRetryScene(sceneId: string) {
    if (!activeJob) return;
    try {
      await apiFetch(`/api/jobs/${activeJob.id}/scenes/${sceneId}/retry`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const refreshed = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
        `/api/jobs/${activeJob.id}`
      );
      setActiveJob(refreshed.job);
      setJobScenes(refreshed.scenes);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Scene retry failed.');
    }
  }

  const musicAssets = assets.filter((a) => a.kind === 'music' || a.kind === 'audio');
  const pct =
    activeJob && activeJob.total_scenes > 0
      ? Math.round((activeJob.completed_scenes / activeJob.total_scenes) * 100)
      : 0;
  const outputAssetObj = activeJob?.output_asset_id
    ? assets.find((a) => a.id === activeJob.output_asset_id)
    : undefined;
  const finalProbedDurationSec =
    (activeJob?.output_duration_sec && activeJob.output_duration_sec > 0
      ? activeJob.output_duration_sec
      : outputAssetObj?.duration_sec) || 0;

  return (
    <div className="space-y-6">
      {/* Header & Save Bar */}
      <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-indigo-400" />
            <h2 className="font-display text-lg font-semibold text-white">
              AI Dialogue Cinema Generator
            </h2>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-300">
              Free Providers · Multi-Voice · Ducked Music
            </span>
          </div>
          <p className="text-xs text-slate-400">
            6-step automatic dialogue cinema: Story → Characters &amp; Voices → 10s Scenes → Synchronized Speech → Sidechain Music → Final MP4.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {saveNotice && (
            <span className="text-[11px] text-emerald-400 font-mono-tabular">
              {saveNotice}
            </span>
          )}
          <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.08] text-xs text-slate-300 cursor-pointer min-h-[40px]">
            <input
              type="checkbox"
              checked={autoSaveEnabled}
              onChange={(e) => setAutoSaveEnabled(e.target.checked)}
              className="accent-indigo-500"
            />
            <span>Auto Save</span>
          </label>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void persistProjectState(false)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-medium text-white min-h-[40px]"
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5 text-indigo-400" />
            )}
            <span>SAVE PROJECT</span>
          </button>
          <button
            type="button"
            onClick={handleResetNewFilm}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-medium text-slate-200 min-h-[40px]"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span>New Film</span>
          </button>
          {projectId && (
            <button
              type="button"
              onClick={() => onOpenProjectInEditor(projectId)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/35 text-xs font-medium text-indigo-200 min-h-[40px]"
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>Edit in Timeline</span>
            </button>
          )}
        </div>
      </div>

      {restoredNotice && (
        <div className="p-3.5 rounded-xl bg-indigo-500/15 border border-indigo-500/35 text-xs text-indigo-100 flex flex-wrap items-center justify-between gap-2">
          <span>{restoredNotice}</span>
          {activeJob && (activeJob.status === 'failed' || activeJob.status === 'cancelled') && (
            <button
              type="button"
              onClick={() => void handleJobAction('resume')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
            >
              <Play className="w-3.5 h-3.5" /> Resume Generation
            </button>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 6-Step Configuration Studio */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: 6-Step Controls */}
        <div className="xl:col-span-5 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Step 1 · Story Topic or Dialogue Scenario
            </label>
            <textarea
              rows={3}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g., A wise mountain tea seller and a stressed city traveler talk about patience and dreams during an evening rainstorm..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#090A0F] border border-white/[0.1] text-sm text-white placeholder:text-slate-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">
                Step 2 · Video Duration (1–30m / Custom)
              </label>
              <select
                value={durationMode}
                onChange={(e) => setDurationMode(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {DURATION_PRESETS.map((m) => (
                  <option key={m} value={String(m)}>
                    {m} {m === 1 ? 'Minute' : 'Minutes'} ({Math.ceil((m * 60) / clipDurationSec)} × {clipDurationSec}s clips)
                  </option>
                ))}
                <option value="custom">Custom Duration...</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Step 3 · Dialogue Language</label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {languages.map((l) => (
                  <option key={l.code} value={l.name}>
                    {l.name} ({l.nativeName})
                  </option>
                ))}
              </select>
            </div>

            {durationMode === 'custom' && (
              <div className="sm:col-span-2 grid grid-cols-2 gap-2.5 p-3 rounded-lg bg-[#0D0F16] border border-indigo-500/25">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Custom Minutes (0–60)</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={customMinutes}
                    onChange={(e) =>
                      setCustomMinutes(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Extra Seconds (0–59)</label>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={customSeconds}
                    onChange={(e) =>
                      setCustomSeconds(Math.max(0, Math.min(59, Number(e.target.value) || 0)))
                    }
                    className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                  />
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="block text-slate-400 mb-1">
                Free Video Provider Engine (Auto-calculates clips)
              </label>
              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value as DialogueVideoProviderId)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="ffmpeg-motion-renderer">
                  AI Keyframes + Exact 10s HD Motion (Free · 1–30m+ · Resumable)
                </option>
                <option value="hf-zerogpu-ltx-video-distilled">
                  Hugging Face ZeroGPU · LTX-Video (~8s/clip, max 8.5s · Free Quota)
                </option>
                <option value="hf-zerogpu-wan2-1-fast">
                  Hugging Face ZeroGPU · Wan 2.1 Fast (5s/clip max · Free Quota)
                </option>
              </select>
              <div className="mt-1.5 px-3 py-2 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-between text-[11px] text-indigo-200 font-mono-tabular">
                <span>
                  Plan: {formatClockTime(targetDurationSec)} ({targetDurationSec}s) ÷ {clipDurationSec}s/clip
                </span>
                <strong className="text-white">{requiredClips} Scenes &amp; Clips</strong>
              </div>
              {providerId !== 'ffmpeg-motion-renderer' && (
                <div className="mt-1.5 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 leading-relaxed">
                  {selectedProviderLive && !selectedProviderLive.available
                    ? `Free quota status: ${selectedProviderLive.reason || 'Unavailable right now'}. `
                    : ''}
                  Online ZeroGPU caps clips at {providerId === 'hf-zerogpu-wan2-1-fast' ? '5s' : '~8.5s'} and uses shared free daily GPU quota. If quota pauses mid-film, completed scenes stay saved and can be resumed or switched to 10s Keyframe Motion.
                </div>
              )}
            </div>

            <div>
              <label className="block text-slate-400 mb-1">
                Step 4 · Lead Voice / MY VOICE
              </label>
              <select
                value={defaultVoiceChoice}
                onChange={(e) => setDefaultVoiceChoice(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <optgroup label="Prebuilt Dialogue Voices">
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </optgroup>
                {voiceProfiles.length > 0 && (
                  <optgroup label="MY VOICE Profiles">
                    {voiceProfiles.map((vp) => (
                      <option key={vp.id} value={`vp:${vp.id}`}>
                        MY VOICE: {vp.name} ({vp.language})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Visual Style</label>
              <select
                value={style}
                onChange={(e) => setStyle(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {styles.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Aspect Ratio</label>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="16:9">16:9 Widescreen</option>
                <option value="9:16">9:16 Vertical (Reels/Shorts)</option>
                <option value="1:1">1:1 Square</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Export Quality</label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value as VideoQuality)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="480p">480p Fast</option>
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
              </select>
            </div>
          </div>

          {/* Step 5 · Music Category, Instrument, Intensity & Audio Mixing */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-white flex items-center gap-1.5">
                <Music className="w-3.5 h-3.5 text-indigo-400" />
                Step 5 · Background Music &amp; Auto-Ducking
              </span>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeMusic}
                  onChange={(e) => setIncludeMusic(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>Include Music</span>
              </label>
            </div>

            {includeMusic && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">Category</label>
                    <select
                      value={musicMood}
                      onChange={(e) => setMusicMood(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      {musicCategories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Instrument</label>
                    <select
                      value={musicInstrument}
                      onChange={(e) => setMusicInstrument(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      {musicInstruments.map((i) => (
                        <option key={i} value={i}>
                          {i}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Intensity</label>
                    <select
                      value={musicIntensity}
                      onChange={(e) => setMusicIntensity(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      {musicIntensities.map((x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {musicAssets.length > 0 && (
                  <div>
                    <label className="block text-slate-400 mb-1">
                      Or Use Saved / Uploaded Music Track
                    </label>
                    <select
                      value={existingMusicAssetId}
                      onChange={(e) => setExistingMusicAssetId(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      <option value="">Auto-generate free {musicMood} score</option>
                      {musicAssets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title} ({a.duration_sec.toFixed(1)}s)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>Dialogue Volume</span>
                  <span className="font-mono-tabular">{Math.round(narrationVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={narrationVolume}
                  onChange={(e) => setNarrationVolume(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>Music Volume (Ducked)</span>
                  <span className="font-mono-tabular">{Math.round(musicVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.0}
                  step={0.05}
                  value={musicVolume}
                  onChange={(e) => setMusicVolume(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={autoSceneMusic}
                    onChange={(e) => setAutoSceneMusic(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>Scene-Matched Music</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(e) => setIncludeSubtitles(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>Timed Subtitles</span>
                </label>
              </div>
              <select
                value={mergeMode}
                onChange={(e) => setMergeMode(e.target.value as 'quick' | 'cinematic')}
                className="px-2 py-1 rounded bg-[#090A0F] border border-white/[0.1] text-slate-200"
              >
                <option value="cinematic">Cinematic Merge (Crossfade)</option>
                <option value="quick">Quick Merge</option>
              </select>
            </div>

            <div className="pt-1">
              <label className="block text-[11px] text-slate-400 mb-1">
                Collection Saving Mode (Mode A Separate vs Mode B Series)
              </label>
              <select
                value={selectedSeriesId}
                onChange={(e) => setSelectedSeriesId(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="">Mode A · Save as Separate Standalone Project</option>
                {seriesList.map((entry) => (
                  <option key={entry.series.id} value={entry.series.id}>
                    Mode B · Append to Series: {entry.series.title} ({entry.items.length} clips ·{' '}
                    {Math.round(entry.series.total_duration_sec)}s)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Honest Lip-Sync Status */}
          <div className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 font-medium text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableLipSync}
                  onChange={(e) => setEnableLipSync(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>Attempt Free Lip-Sync (Where Supported)</span>
              </label>
              <button
                type="button"
                onClick={() => void refreshLipSyncStatus()}
                className="text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${lipSyncLoading ? 'animate-spin' : ''}`} />
                <span>Check</span>
              </button>
            </div>
            {lipSyncStatus && (
              <p
                className={`text-[11px] leading-relaxed ${
                  lipSyncStatus.available ? 'text-emerald-300' : 'text-amber-300/90'
                }`}
              >
                {lipSyncStatus.available
                  ? `Live: ${lipSyncStatus.providerName} (${lipSyncStatus.reason})`
                  : `${lipSyncStatus.reason} — ${lipSyncStatus.honestDisclosure}`}
              </p>
            )}
          </div>

          {/* Saved Visual Characters Reference (optional) */}
          {characters.length > 0 && (
            <div className="space-y-1.5 text-xs">
              <span className="text-slate-400">
                Optional Reference Characters ({selectedRefCharIds.length} selected)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {characters.map((ch) => {
                  const sel = selectedRefCharIds.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() =>
                        setSelectedRefCharIds((prev) =>
                          prev.includes(ch.id)
                            ? prev.filter((x) => x !== ch.id)
                            : [...prev, ch.id]
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg border text-[11px] ${
                        sel
                          ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                          : 'bg-[#090A0F] border-white/[0.08] text-slate-400'
                      }`}
                    >
                      {ch.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 6 Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={isPlanning || isLaunching}
              onClick={() => void handlePlanStoryAndCast()}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.13] border border-white/[0.12] text-sm font-medium text-white disabled:opacity-50"
            >
              {isPlanning ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4 text-indigo-400" />
              )}
              <span>{isPlanning ? 'Writing Story...' : '1. Plan Story & Cast'}</span>
            </button>

            <button
              type="button"
              disabled={isLaunching || isPlanning}
              onClick={() => void handleStartDialogueRender()}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs sm:text-sm font-semibold text-white disabled:opacity-50"
            >
              {isLaunching ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>
                {isLaunching
                  ? 'Starting Render...'
                  : `AUTO GENERATE COMPLETE VIDEO (${requiredClips} × ${clipDurationSec}s)`}
              </span>
            </button>
          </div>
        </div>

        {/* Right: Story, Cast Voices, Scene Inspector & Live Render Progress */}
        <div className="xl:col-span-7 space-y-5">
          {/* Active / Completed Render Progress */}
          {activeJob && (
            <div className="p-5 rounded-2xl bg-[#11131B] border border-indigo-500/30 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-display text-base font-semibold text-white">
                      {title || activeJob.project_title || 'Dialogue Film Render'}
                    </span>
                    <span
                      className={`text-xs font-mono-tabular px-2 py-0.5 rounded ${
                        activeJob.status === 'completed'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : activeJob.status === 'failed'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-indigo-500/20 text-indigo-300'
                      }`}
                    >
                      {activeJob.status.toUpperCase()} ({activeJob.completed_scenes}/
                      {activeJob.total_scenes})
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 mt-1">{activeJob.current_step}</div>
                  {activeJob.error_message && (
                    <div className="text-xs text-rose-300 mt-1">{activeJob.error_message}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(activeJob.status === 'processing' || activeJob.status === 'queued') && (
                    <button
                      type="button"
                      onClick={() => void handleJobAction('cancel')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs"
                    >
                      <Square className="w-3 h-3" /> Cancel
                    </button>
                  )}
                  {(activeJob.status === 'failed' || activeJob.status === 'cancelled') && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleJobAction('resume')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
                      >
                        <Play className="w-3 h-3" /> Resume Incomplete
                      </button>
                      {activeJob.completed_scenes > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleJobAction('merge-completed')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/[0.08] text-slate-200 text-xs"
                        >
                          Merge {activeJob.completed_scenes} Completed
                        </button>
                      )}
                    </>
                  )}
                  {activeJob.output_asset_id && (
                    <a
                      href={assetUrl(activeJob.output_asset_id, true)}
                      download
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      <Download className="w-3.5 h-3.5" /> Download Final MP4
                    </a>
                  )}
                </div>
              </div>

              <div className="w-full h-2 rounded-full bg-white/[0.07] overflow-hidden">
                <div
                  className="h-full bg-indigo-500 transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5 text-[10px] font-mono-tabular">
                {[
                  { label: '1. Story', done: true },
                  { label: '2. Cast', done: castCharacters.length > 0 || activeJob.completed_scenes > 0 },
                  { label: '3. Scenes', done: activeJob.total_scenes > 0 },
                  { label: '4. Voices', done: jobScenes.some((s) => Boolean(s.audio_asset_id)) || activeJob.completed_scenes > 0 },
                  { label: '5. Clips', done: activeJob.completed_scenes > 0 },
                  { label: '6. Subtitles', done: activeJob.status === 'completed' },
                  { label: '7. Music Mix', done: activeJob.status === 'completed' },
                  { label: '8. Master MP4', done: Boolean(activeJob.output_asset_id) },
                ].map((stage) => (
                  <div
                    key={stage.label}
                    className={`px-2 py-1 rounded border text-center truncate ${
                      stage.done
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : 'bg-black/25 border-white/[0.06] text-slate-500'
                    }`}
                  >
                    {stage.label}
                  </div>
                ))}
              </div>

              {activeJob.output_asset_id && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-200">
                    <span className="font-medium">
                      Final Export Verified MP4 · {activeJob.completed_scenes} Dialogue Scenes Combined
                    </span>
                    <span className="font-mono-tabular">
                      {finalProbedDurationSec > 0
                        ? `Duration: ${formatClockTime(finalProbedDurationSec)} (${finalProbedDurationSec.toFixed(1)}s)`
                        : 'Ready to play'}
                    </span>
                  </div>
                  <div className="rounded-xl overflow-hidden bg-black border border-white/[0.1] aspect-video">
                    <video
                      key={activeJob.output_asset_id}
                      src={assetUrl(activeJob.output_asset_id)}
                      controls
                      className="w-full h-full object-contain"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Story, Script & Cast Voice Map */}
          {castCharacters.length > 0 && (
            <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-indigo-400" />
                  <h3 className="font-display text-base font-semibold text-white">
                    Cast Characters &amp; Voice Assignment ({castCharacters.length})
                  </h3>
                </div>
                {logline && <span className="text-xs text-slate-400">{logline}</span>}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {castCharacters.map((c) => {
                  const selectedVal = c.voiceProfileId
                    ? `vp:${c.voiceProfileId}`
                    : c.voiceName || 'Kore';
                  return (
                    <div
                      key={c.id || c.name}
                      className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">{c.name}</span>
                        <span className="text-[11px] text-indigo-300">
                          {c.role} · {c.gender}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {c.appearanceDescription}
                      </p>
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">
                          Assigned Voice (Prebuilt or MY VOICE)
                        </label>
                        <select
                          value={selectedVal}
                          onChange={(e) => updateCharacterVoice(c.name, e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white text-xs"
                        >
                          <optgroup label="Prebuilt Dialogue Voices">
                            {voices.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.label}
                              </option>
                            ))}
                          </optgroup>
                          {voiceProfiles.length > 0 && (
                            <optgroup label="MY VOICE Profiles">
                              {voiceProfiles.map((vp) => (
                                <option key={vp.id} value={`vp:${vp.id}`}>
                                  MY VOICE: {vp.name} ({vp.language})
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>

              {fullStory && (
                <details className="rounded-xl bg-[#090A0F] border border-white/[0.06] p-3 text-xs">
                  <summary className="cursor-pointer font-medium text-indigo-300">
                    View Full Generated Story &amp; Screenplay Script
                  </summary>
                  <div className="mt-3 space-y-3 text-slate-300 whitespace-pre-wrap leading-relaxed">
                    <div>
                      <strong className="text-white block mb-1">Story</strong>
                      {fullStory}
                    </div>
                    {fullScript && (
                      <div>
                        <strong className="text-white block mb-1">Dialogue Script</strong>
                        {fullScript}
                      </div>
                    )}
                  </div>
                </details>
              )}
            </div>
          )}

          {/* Scene-by-Scene Dialogue & Video Breakdown */}
          {(jobScenes.length > 0 || plannedScenes.length > 0) && (
            <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-semibold text-white flex items-center gap-2">
                  <Film className="w-4 h-4 text-indigo-400" />
                  <span>
                    Dialogue Scenes &amp; Sync Timeline (
                    {jobScenes.length > 0 ? jobScenes.length : plannedScenes.length} × {clipDurationSec}s)
                  </span>
                </h3>
              </div>

              <div className="space-y-3 max-h-[680px] overflow-y-auto pe-1">
                {jobScenes.length > 0
                  ? jobScenes.map((js) => (
                      <div
                        key={js.id}
                        className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-semibold">
                              Scene {js.scene_index}
                            </span>
                            <span className="font-medium text-white">{js.title}</span>
                            <span className="font-mono-tabular text-slate-400">
                              {formatClockTime(js.start_timestamp_sec ?? (js.scene_index - 1) * clipDurationSec)} –{' '}
                              {formatClockTime(js.end_timestamp_sec ?? js.scene_index * clipDurationSec)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {js.lip_sync_status && (
                              <span className="text-[11px] text-slate-400">
                                {js.lip_sync_status}
                              </span>
                            )}
                            <span
                              className={
                                js.status === 'completed'
                                  ? 'text-emerald-400 font-medium inline-flex items-center gap-1'
                                  : js.status === 'failed'
                                    ? 'text-rose-400 font-medium'
                                    : 'text-indigo-300'
                              }
                            >
                              {js.status === 'completed' && (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              {js.status}
                            </span>
                            {js.status === 'failed' && (
                              <button
                                type="button"
                                onClick={() => void handleRetryScene(js.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.08] text-slate-200"
                              >
                                <RotateCcw className="w-3 h-3" /> Retry
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                          <div className="md:col-span-7 space-y-2">
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="px-2 py-0.5 rounded bg-white/[0.06] text-indigo-300 font-medium">
                                Speaker: {js.character_name || 'Character'}
                              </span>
                              <span className="text-slate-400">
                                Voice: {js.voice_name || 'Kore'}
                                {js.voice_profile_id ? ' (MY VOICE)' : ''}
                              </span>
                            </div>
                            <p className="text-slate-200 bg-[#090A0F] p-2.5 rounded-lg border border-white/[0.06]">
                              “{js.dialogue_text || js.narration_text}”
                            </p>
                            <div className="text-[11px] text-slate-400">
                              <strong className="text-slate-300">Subtitle:</strong>{' '}
                              {js.subtitle_text || js.dialogue_text}
                            </div>
                            {(js.facial_expression || js.body_movement || js.scene_location || js.scene_mood) && (
                              <div className="text-[11px] text-slate-400">
                                {[
                                  js.facial_expression ? `Expression: ${js.facial_expression}` : '',
                                  js.body_movement ? `Body: ${js.body_movement}` : '',
                                  js.scene_location ? `Location: ${js.scene_location}` : '',
                                  js.scene_mood ? `Mood: ${js.scene_mood}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-500">
                              <strong className="text-slate-400">Video Prompt:</strong> {js.prompt}
                            </div>
                            {js.audio_asset_id && (
                              <div className="flex items-center gap-2 pt-1">
                                <Volume2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                <audio
                                  controls
                                  src={assetUrl(js.audio_asset_id)}
                                  className="w-full h-8"
                                />
                              </div>
                            )}
                          </div>

                          <div className="md:col-span-5">
                            {js.asset_id ? (
                              <video
                                src={assetUrl(js.asset_id)}
                                controls
                                className="w-full aspect-video rounded-lg bg-black border border-white/[0.1] object-contain"
                              />
                            ) : (
                              <div className="w-full aspect-video rounded-lg bg-[#090A0F] border border-dashed border-white/[0.1] flex items-center justify-center text-[11px] text-slate-500">
                                {js.status === 'processing'
                                  ? 'Rendering clip & speech...'
                                  : js.error_message || 'Queued'}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  : plannedScenes.map((s, idx) => (
                      <div
                        key={s.sceneIndex}
                        className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-semibold">
                              Scene {s.sceneIndex}
                            </span>
                            <span className="font-medium text-white">{s.title}</span>
                            <span className="font-mono-tabular text-slate-400">
                              {formatClockTime(s.startTimestampSec)} – {formatClockTime(s.endTimestampSec)}
                            </span>
                          </div>
                          <span className="text-indigo-300 font-medium">
                            {s.characterName} · Voice: {s.voiceName}
                            {s.sceneMood ? ` · Mood: ${s.sceneMood}` : ''}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">
                              Dialogue Line ({s.characterName})
                            </label>
                            <textarea
                              rows={2}
                              value={s.dialogueText}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPlannedScenes((prev) =>
                                  prev.map((x, i) =>
                                    i === idx
                                      ? {
                                          ...x,
                                          dialogueText: val,
                                          subtitleText: `${x.characterName}: ${val}`,
                                        }
                                      : x
                                  )
                                );
                              }}
                              className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.08] text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">
                              Visual Video Prompt
                            </label>
                            <textarea
                              rows={2}
                              value={s.videoPrompt}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPlannedScenes((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, videoPrompt: val } : x
                                  )
                                );
                              }}
                              className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.08] text-white"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            type="text"
                            value={s.facialExpression || ''}
                            placeholder="Facial expression"
                            onChange={(e) => {
                              const val = e.target.value;
                              setPlannedScenes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, facialExpression: val } : x
                                )
                              );
                            }}
                            className="px-2.5 py-1 rounded bg-[#090A0F] border border-white/[0.08] text-[11px] text-slate-200 placeholder:text-slate-600"
                          />
                          <input
                            type="text"
                            value={s.bodyMovement || ''}
                            placeholder="Body movement / gesture"
                            onChange={(e) => {
                              const val = e.target.value;
                              setPlannedScenes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, bodyMovement: val } : x
                                )
                              );
                            }}
                            className="px-2.5 py-1 rounded bg-[#090A0F] border border-white/[0.08] text-[11px] text-slate-200 placeholder:text-slate-600"
                          />
                          <input
                            type="text"
                            value={s.sceneLocation || ''}
                            placeholder="Scene location"
                            onChange={(e) => {
                              const val = e.target.value;
                              setPlannedScenes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, sceneLocation: val } : x
                                )
                              );
                            }}
                            className="px-2.5 py-1 rounded bg-[#090A0F] border border-white/[0.08] text-[11px] text-slate-200 placeholder:text-slate-600"
                          />
                        </div>

                        <div className="text-[11px] text-slate-400">
                          <strong>Scene Description:</strong> {s.sceneDescription} ·{' '}
                          <strong>Subtitle:</strong> {s.subtitleText}
                        </div>
                      </div>
                    ))}
              </div>
            </div>
          )}

          {!activeJob && plannedScenes.length === 0 && (
            <div className="p-12 rounded-2xl bg-[#11131B] border border-dashed border-white/[0.1] text-center space-y-2">
              <MessageSquare className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm font-medium text-slate-300">
                Ready to build your AI Dialogue Film
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Enter your story topic on the left, choose 1–30 minutes or Custom duration ({requiredClips} clips × {clipDurationSec}s), and click <strong>1. Plan Story &amp; Cast</strong> to inspect/assign voices or click <strong>GENERATE</strong> immediately.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
