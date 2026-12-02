import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import { apiFetch, assetUrl, uploadStudioFile } from '../lib/api';
import type {
  AspectRatio,
  LoadedProjectData,
  StudioAsset,
  SubtitleCue,
  TimelineClip,
  VideoQuality,
} from '../types';

interface VideoEditorViewProps {
  assets: StudioAsset[];
  initialAssetId?: string | null;
  loadedProject?: LoadedProjectData | null;
  onAssetsChanged: () => void;
  onProjectSaved?: () => void;
}

interface EditorState {
  clips: TimelineClip[];
  subtitles: SubtitleCue[];
  narrationAssetId: string;
  narrationVolume: number;
  musicAssetId: string;
  musicVolume: number;
  musicFadeInSec: number;
  musicFadeOutSec: number;
  introTitle: string;
  outroTitle: string;
}

const INITIAL_EDITOR_STATE: EditorState = {
  clips: [],
  subtitles: [],
  narrationAssetId: '',
  narrationVolume: 1.0,
  musicAssetId: '',
  musicVolume: 0.28,
  musicFadeInSec: 1.5,
  musicFadeOutSec: 2.0,
  introTitle: '',
  outroTitle: '',
};

export function VideoEditorView({
  assets,
  initialAssetId,
  loadedProject,
  onAssetsChanged,
  onProjectSaved,
}: VideoEditorViewProps) {
  const [history, setHistory] = useState<{
    past: EditorState[];
    present: EditorState;
    future: EditorState[];
  }>({
    past: [],
    present: INITIAL_EDITOR_STATE,
    future: [],
  });

  const [projectId, setProjectId] = useState<string>('');
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(true);
  const [isSavingProject, setIsSavingProject] = useState<boolean>(false);
  const [saveNotice, setSaveNotice] = useState<string>('');

  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [exportTitle, setExportTitle] = useState('Edited Cinema Master');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [quality, setQuality] = useState<VideoQuality>('720p');
  const [isRendering, setIsRendering] = useState(false);
  const [renderError, setRenderError] = useState('');
  const [exportedAsset, setExportedAsset] = useState<StudioAsset | null>(null);
  const [verifiedInfo, setVerifiedInfo] = useState<{
    durationSec: number;
    sizeBytes: number;
    width: number;
    height: number;
  } | null>(null);

  // Sequential Full-Video Preview State
  const [previewMode, setPreviewMode] = useState<'clip' | 'sequence' | 'export'>('clip');
  const [seqIndex, setSeqIndex] = useState(0);
  const [seqPlaying, setSeqPlaying] = useState(false);
  const [seqElapsed, setSeqElapsed] = useState(0);
  const seqVideoRef = useRef<HTMLVideoElement | null>(null);
  const seqAudioRef = useRef<HTMLAudioElement | null>(null);
  const seqMusicRef = useRef<HTMLAudioElement | null>(null);

  // Regenerate Scene, Dialogue Voice Synthesis & Auto-Subtitle State
  const [regenPrompt, setRegenPrompt] = useState('');
  const [regenStyle, setRegenStyle] = useState('Cinematic');
  const [isRegeneratingClip, setIsRegeneratingClip] = useState(false);
  const [isAutoSubtitling, setIsAutoSubtitling] = useState(false);
  const [dialogueSynthText, setDialogueSynthText] = useState('');
  const [dialogueSynthVoice, setDialogueSynthVoice] = useState('Kore');
  const [isSynthesizingDialogue, setIsSynthesizingDialogue] = useState(false);

  const state = history.present;
  const selectedClip = state.clips.find((c) => c.id === selectedClipId) || state.clips[0];

  function commit(updater: (prev: EditorState) => EditorState) {
    setHistory((h) => {
      const next = updater(h.present);
      return {
        past: [...h.past.slice(-24), h.present],
        present: next,
        future: [],
      };
    });
  }

  function undo() {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future],
      };
    });
  }

  function redo() {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const [next, ...rest] = h.future;
      return {
        past: [...h.past, h.present],
        present: next,
        future: rest,
      };
    });
  }

  // Hydrate full project state (clips, narration, music, subtitles, volumes) when reopened from MY PROJECTS
  useEffect(() => {
    if (!loadedProject) return;
    const p = loadedProject.project;
    setProjectId(p.id);
    setExportTitle(p.title || 'Edited Cinema Master');
    setAspectRatio(p.aspect_ratio || '16:9');
    setQuality(p.resolution || '720p');

    let parsedTimeline: Partial<EditorState> = {};
    try {
      parsedTimeline = p.timeline_json ? (JSON.parse(p.timeline_json) as Partial<EditorState>) : {};
    } catch {
      parsedTimeline = {};
    }

    let clips: TimelineClip[] = Array.isArray(parsedTimeline.clips) ? parsedTimeline.clips : [];
    if (clips.length === 0 && loadedProject.latestJobScenes?.length > 0) {
      clips = loadedProject.latestJobScenes
        .filter((s) => Boolean(s.asset_id))
        .map((s) => {
          const dur = s.actual_duration_sec && s.actual_duration_sec > 0 ? s.actual_duration_sec : s.duration_sec || 10;
          return {
            id: `clip_${s.id}`,
            assetId: s.asset_id,
            title: s.title || `Scene ${s.scene_index}`,
            kind: 'video',
            durationSec: dur,
            trimStartSec: 0,
            trimEndSec: dur,
            speed: 1.0,
            zoom: 1.0,
            cropMode: 'cover',
            brightness: 0,
            contrast: 1,
            saturation: 1,
            volume: 1,
            transition: 'dissolve',
            overlayText: '',
          };
        });
    }

    const restored: EditorState = {
      clips,
      subtitles: Array.isArray(parsedTimeline.subtitles) ? parsedTimeline.subtitles : [],
      narrationAssetId: parsedTimeline.narrationAssetId || p.narration_asset_id || '',
      narrationVolume:
        typeof parsedTimeline.narrationVolume === 'number' ? parsedTimeline.narrationVolume : 1.0,
      musicAssetId: parsedTimeline.musicAssetId || p.music_asset_id || '',
      musicVolume: typeof parsedTimeline.musicVolume === 'number' ? parsedTimeline.musicVolume : 0.3,
      musicFadeInSec:
        typeof parsedTimeline.musicFadeInSec === 'number' ? parsedTimeline.musicFadeInSec : 1.5,
      musicFadeOutSec:
        typeof parsedTimeline.musicFadeOutSec === 'number' ? parsedTimeline.musicFadeOutSec : 2.0,
      introTitle: parsedTimeline.introTitle || '',
      outroTitle: parsedTimeline.outroTitle || '',
    };

    setHistory({ past: [], present: restored, future: [] });
    if (clips.length > 0) {
      setSelectedClipId(clips[0].id);
    }
    setSaveNotice(`Loaded "${p.title}"`);
  }, [loadedProject]);

  async function saveEditorProject(silent = false) {
    if (state.clips.length === 0 && !projectId) return;
    if (!silent) setIsSavingProject(true);
    try {
      const payload = {
        title: exportTitle || 'Edited Cinema Project',
        aspectRatio,
        resolution: quality,
        narrationAssetId: state.narrationAssetId,
        musicAssetId: state.musicAssetId,
        timeline: state,
        outputAssetId: exportedAsset?.id || undefined,
      };
      if (projectId) {
        await apiFetch(`/api/projects/${projectId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        const res = await apiFetch<{ project: { id: string } }>('/api/projects', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            mode: 'auto_video',
            status: 'draft',
          }),
        });
        setProjectId(res.project.id);
      }
      setSaveNotice(`Saved ${new Date().toLocaleTimeString()}`);
      onProjectSaved?.();
    } catch (err) {
      if (!silent) {
        setRenderError(err instanceof Error ? err.message : 'Failed to save project.');
      }
    } finally {
      if (!silent) setIsSavingProject(false);
    }
  }

  useEffect(() => {
    if (!autoSaveEnabled || !projectId) return;
    const t = window.setTimeout(() => {
      void saveEditorProject(true);
    }, 2000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSaveEnabled, projectId, history.present, exportTitle, aspectRatio, quality]);

  useEffect(() => {
    if (!initialAssetId) return;
    const found = assets.find((a) => a.id === initialAssetId);
    if (!found) return;
    setHistory((h) => {
      if (h.present.clips.some((c) => c.assetId === found.id)) return h;
      const clip: TimelineClip = {
        id: `clip_${Date.now()}`,
        assetId: found.id,
        title: found.title,
        kind: found.kind === 'image' ? 'image' : 'video',
        durationSec: found.duration_sec > 0 ? found.duration_sec : 6,
        trimStartSec: 0,
        trimEndSec: found.duration_sec > 0 ? found.duration_sec : 6,
        speed: 1.0,
        zoom: 1.0,
        cropMode: 'cover',
        brightness: 0,
        contrast: 1,
        saturation: 1,
        volume: 1,
        transition: 'fade',
        overlayText: '',
      };
      setSelectedClipId(clip.id);
      return {
        ...h,
        present: { ...h.present, clips: [...h.present.clips, clip] },
      };
    });
  }, [initialAssetId, assets]);

  function addAssetToTimeline(asset: StudioAsset) {
    if (asset.kind === 'audio' || asset.kind === 'music') {
      commit((s) =>
        asset.kind === 'music'
          ? { ...s, musicAssetId: asset.id }
          : { ...s, narrationAssetId: asset.id }
      );
      return;
    }
    const dur = asset.duration_sec > 0 ? asset.duration_sec : 6;
    const clip: TimelineClip = {
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      assetId: asset.id,
      title: asset.title,
      kind: asset.kind === 'image' ? 'image' : 'video',
      durationSec: dur,
      trimStartSec: 0,
      trimEndSec: dur,
      speed: 1.0,
      zoom: 1.0,
      cropMode: 'cover',
      brightness: 0,
      contrast: 1,
      saturation: 1,
      volume: 1,
      transition: 'fade',
      overlayText: '',
    };
    commit((s) => ({ ...s, clips: [...s.clips, clip] }));
    setSelectedClipId(clip.id);
  }

  async function handleUploadMedia(file: File) {
    setRenderError('');
    try {
      const { asset } = await uploadStudioFile(file, file.name);
      onAssetsChanged();
      addAssetToTimeline(asset);
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Media import failed.');
    }
  }

  function updateSelectedClip(patch: Partial<TimelineClip>) {
    if (!selectedClip) return;
    commit((s) => ({
      ...s,
      clips: s.clips.map((c) => (c.id === selectedClip.id ? { ...c, ...patch } : c)),
    }));
  }

  function splitSelectedClip() {
    if (!selectedClip) return;
    const start = selectedClip.trimStartSec;
    const end = selectedClip.trimEndSec;
    const mid = Number(((start + end) / 2).toFixed(2));
    if (mid - start < 1 || end - mid < 1) {
      setRenderError('Clip is too short to split (minimum 2 seconds).');
      return;
    }
    const partA: TimelineClip = {
      ...selectedClip,
      trimEndSec: mid,
      durationSec: Number((mid - start).toFixed(2)),
    };
    const partB: TimelineClip = {
      ...selectedClip,
      id: `clip_${Date.now()}_split`,
      title: `${selectedClip.title} (Part 2)`,
      trimStartSec: mid,
      trimEndSec: end,
      durationSec: Number((end - mid).toFixed(2)),
    };
    commit((s) => {
      const idx = s.clips.findIndex((c) => c.id === selectedClip.id);
      const next = [...s.clips];
      next.splice(idx, 1, partA, partB);
      return { ...s, clips: next };
    });
  }

  function moveClip(clipId: string, dir: -1 | 1) {
    commit((s) => {
      const idx = s.clips.findIndex((c) => c.id === clipId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= s.clips.length) return s;
      const next = [...s.clips];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return { ...s, clips: next };
    });
  }

  function removeClip(clipId: string) {
    commit((s) => ({
      ...s,
      clips: s.clips.filter((c) => c.id !== clipId),
    }));
  }

  function addSubtitleCue() {
    const lastEnd =
      state.subtitles.length > 0
        ? state.subtitles[state.subtitles.length - 1].endSec
        : 0;
    commit((s) => ({
      ...s,
      subtitles: [
        ...s.subtitles,
        {
          id: `sub_${Date.now()}`,
          startSec: Number(lastEnd.toFixed(1)),
          endSec: Number((lastEnd + 4).toFixed(1)),
          text: 'New subtitle line',
        },
      ],
    }));
  }

  const totalTimelineSec =
    state.clips.reduce(
      (sum, c) =>
        sum +
        Math.max(1, (c.trimEndSec - c.trimStartSec) / Math.max(0.5, c.speed)),
      0
    ) +
    (state.introTitle.trim() ? 3 : 0) +
    (state.outroTitle.trim() ? 3 : 0);

  const preflightChecks = {
    hasClips: state.clips.length > 0,
    mediaValid: state.clips.every((c) => assets.some((a) => a.id === c.assetId)),
    audioValid:
      (!state.narrationAssetId ||
        assets.some((a) => a.id === state.narrationAssetId)) &&
      (!state.musicAssetId || assets.some((a) => a.id === state.musicAssetId)),
  };

  async function handleExportMp4() {
    if (!preflightChecks.hasClips || !preflightChecks.mediaValid || !preflightChecks.audioValid) {
      setRenderError('Pre-flight export check failed. Ensure clips and audio tracks exist.');
      return;
    }
    setRenderError('');
    setIsRendering(true);
    setExportedAsset(null);
    setVerifiedInfo(null);
    try {
      const data = await apiFetch<{
        asset: StudioAsset;
        verified: {
          durationSec: number;
          sizeBytes: number;
          width: number;
          height: number;
        };
      }>('/api/editor/render', {
        method: 'POST',
        body: JSON.stringify({
          projectId: projectId || undefined,
          title: exportTitle,
          aspectRatio,
          quality,
          clips: state.clips,
          narrationAssetId: state.narrationAssetId || undefined,
          narrationVolume: state.narrationVolume,
          musicAssetId: state.musicAssetId || undefined,
          musicVolume: state.musicVolume,
          musicFadeInSec: state.musicFadeInSec,
          musicFadeOutSec: state.musicFadeOutSec,
          subtitles: state.subtitles.map((s) => ({
            startSec: s.startSec,
            endSec: s.endSec,
            text: s.text,
          })),
          introTitle: state.introTitle,
          outroTitle: state.outroTitle,
        }),
      });
      setExportedAsset(data.asset);
      setVerifiedInfo(data.verified);
      setPreviewMode('export');
      onAssetsChanged();
      onProjectSaved?.();
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'MP4 export failed.');
    } finally {
      setIsRendering(false);
    }
  }

  function replaceSelectedClipAsset(newAssetId: string) {
    if (!selectedClip) return;
    const found = visualAssets.find((a) => a.id === newAssetId);
    if (!found) return;
    const dur = found.duration_sec > 0 ? found.duration_sec : 6;
    updateSelectedClip({
      assetId: found.id,
      title: found.title,
      kind: found.kind === 'image' ? 'image' : 'video',
      durationSec: dur,
      trimStartSec: 0,
      trimEndSec: dur,
    });
  }

  async function handleRegenerateSelectedScene() {
    if (!selectedClip) return;
    const promptToUse = (regenPrompt || selectedClip.title).trim();
    if (!promptToUse) {
      setRenderError('Enter a prompt to regenerate this scene clip.');
      return;
    }
    setRenderError('');
    setIsRegeneratingClip(true);
    try {
      const data = await apiFetch<{ asset: StudioAsset }>('/api/editor/regenerate-clip', {
        method: 'POST',
        body: JSON.stringify({
          prompt: promptToUse,
          style: regenStyle,
          aspectRatio,
          quality,
          durationSec: Math.min(10, Math.max(2, Math.round(selectedClip.durationSec || 10))),
          title: selectedClip.title,
        }),
      });
      const dur = data.asset.duration_sec > 0 ? data.asset.duration_sec : 10;
      updateSelectedClip({
        assetId: data.asset.id,
        title: data.asset.title,
        kind: 'video',
        durationSec: dur,
        trimStartSec: 0,
        trimEndSec: dur,
      });
      onAssetsChanged();
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Scene regeneration failed.');
    } finally {
      setIsRegeneratingClip(false);
    }
  }

  async function handleAutoGenerateSubtitles() {
    const audioId = state.narrationAssetId || state.musicAssetId;
    if (!audioId) {
      setRenderError('Select a Voice Narration or Audio track first to auto-generate subtitles.');
      return;
    }
    setRenderError('');
    setIsAutoSubtitling(true);
    try {
      const data = await apiFetch<{ transcript: string }>('/api/ai/transcribe', {
        method: 'POST',
        body: JSON.stringify({ assetId: audioId }),
      });
      const rawText = (data.transcript || '').trim();
      if (!rawText) {
        throw new Error('Transcription returned empty text.');
      }
      const chunks = rawText
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const totalDur = Math.max(4, totalTimelineSec || chunks.length * 3.5);
      const step = totalDur / Math.max(1, chunks.length);
      const generatedCues: SubtitleCue[] = chunks.map((text, idx) => ({
        id: `sub_${Date.now()}_${idx}`,
        startSec: Number((idx * step).toFixed(1)),
        endSec: Number(((idx + 1) * step).toFixed(1)),
        text,
      }));
      commit((s) => ({ ...s, subtitles: generatedCues }));
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Auto-subtitle generation failed.');
    } finally {
      setIsAutoSubtitling(false);
    }
  }

  async function handleSynthesizeEditorDialogue() {
    const text = dialogueSynthText.trim();
    if (!text) {
      setRenderError('Enter a dialogue or voice-over line to synthesize.');
      return;
    }
    setRenderError('');
    setIsSynthesizingDialogue(true);
    try {
      const res = await apiFetch<{ asset: StudioAsset }>(
        '/api/editor/synthesize-scene-dialogue',
        {
          method: 'POST',
          body: JSON.stringify({
            text,
            voiceName: dialogueSynthVoice,
            title: `Dialogue (${dialogueSynthVoice})`,
          }),
        }
      );
      commit((s) => ({ ...s, narrationAssetId: res.asset.id }));
      setDialogueSynthText('');
      onAssetsChanged();
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Dialogue voice synthesis failed.');
    } finally {
      setIsSynthesizingDialogue(false);
    }
  }

  // Sequential Full-Video Playback Driver
  const seqClips = state.clips;
  const activeSeqClip = seqClips[seqIndex];
  const seqClipOffsets = seqClips.reduce<number[]>((acc, clip, idx) => {
    const prevEnd =
      idx === 0
        ? 0
        : acc[idx - 1] +
          Math.max(
            1,
            (seqClips[idx - 1].trimEndSec - seqClips[idx - 1].trimStartSec) /
              Math.max(0.5, seqClips[idx - 1].speed)
          );
    acc.push(prevEnd);
    return acc;
  }, []);
  const currentTimelineSec = (seqClipOffsets[seqIndex] || 0) + seqElapsed;
  const activeSubtitleCue = state.subtitles.find(
    (sub) => currentTimelineSec >= sub.startSec && currentTimelineSec <= sub.endSec
  );

  useEffect(() => {
    if (previewMode !== 'sequence' || !seqPlaying || !activeSeqClip) return;
    const clipDur = Math.max(
      1,
      (activeSeqClip.trimEndSec - activeSeqClip.trimStartSec) /
        Math.max(0.5, activeSeqClip.speed)
    );
    const timer = setInterval(() => {
      setSeqElapsed((prev) => {
        const next = prev + 0.25;
        if (next >= clipDur) {
          if (seqIndex + 1 < seqClips.length) {
            setSeqIndex((i) => i + 1);
            return 0;
          }
          setSeqPlaying(false);
          return clipDur;
        }
        return next;
      });
    }, 250);
    return () => clearInterval(timer);
  }, [previewMode, seqPlaying, seqIndex, activeSeqClip, seqClips.length]);

  useEffect(() => {
    if (previewMode !== 'sequence' || !activeSeqClip) return;
    if (seqVideoRef.current && activeSeqClip.kind === 'video') {
      seqVideoRef.current.currentTime = activeSeqClip.trimStartSec;
      seqVideoRef.current.playbackRate = Math.max(0.5, Math.min(2, activeSeqClip.speed));
      if (seqPlaying) {
        void seqVideoRef.current.play().catch(() => {});
      } else {
        seqVideoRef.current.pause();
      }
    }
  }, [previewMode, seqIndex, seqPlaying, activeSeqClip]);

  useEffect(() => {
    if (previewMode === 'sequence' && seqPlaying) {
      if (seqAudioRef.current) void seqAudioRef.current.play().catch(() => {});
      if (seqMusicRef.current) {
        seqMusicRef.current.volume = Math.min(1, Math.max(0, state.musicVolume));
        void seqMusicRef.current.play().catch(() => {});
      }
    } else {
      seqAudioRef.current?.pause();
      seqMusicRef.current?.pause();
    }
  }, [previewMode, seqPlaying, state.musicVolume]);

  const visualAssets = assets.filter(
    (a) => a.kind === 'video' || a.kind === 'image' || a.kind === 'export'
  );
  const audioTracks = assets.filter((a) => a.kind === 'audio' || a.kind === 'music');

  return (
    <div className="space-y-5">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-[#11131B] border border-white/[0.08]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={history.past.length === 0}
            onClick={undo}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 disabled:opacity-35"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo
          </button>
          <button
            type="button"
            disabled={history.future.length === 0}
            onClick={redo}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 disabled:opacity-35"
          >
            <Redo2 className="w-3.5 h-3.5" /> Redo
          </button>
          <button
            type="button"
            disabled={!selectedClip}
            onClick={splitSelectedClip}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 disabled:opacity-35"
          >
            <Scissors className="w-3.5 h-3.5" /> Split Clip
          </button>
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/20 border border-indigo-500/30 text-xs text-indigo-300 cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Import Media
            <input
              type="file"
              accept="video/*,image/*,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadMedia(f);
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono-tabular text-slate-400">
          {saveNotice && <span className="text-emerald-400">{saveNotice}</span>}
          <label className="inline-flex items-center gap-1.5 text-slate-300 font-sans cursor-pointer">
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
            disabled={isSavingProject}
            onClick={() => void saveEditorProject(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-white font-sans font-medium"
          >
            {isSavingProject ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5 text-indigo-400" />
            )}
            <span>SAVE PROJECT</span>
          </button>
          <span>{state.clips.length} clips</span>
          <span aria-hidden="true">·</span>
          <span>Total: {totalTimelineSec.toFixed(1)}s</span>
        </div>
      </div>

      {renderError && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{renderError}</span>
        </div>
      )}

      {/* Main 3-Pane Editor Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Media Bin */}
        <div className="xl:col-span-3 p-4 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-3">
          <h3 className="font-display text-sm font-semibold text-white">
            Media Bin ({visualAssets.length})
          </h3>
          <div className="space-y-2 max-h-[340px] overflow-y-auto pe-1">
            {visualAssets.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Import a video or image to start editing.
              </p>
            ) : (
              visualAssets.map((a) => (
                <div
                  key={a.id}
                  className="p-2.5 rounded-lg bg-[#0D0F16] border border-white/[0.06] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="text-slate-200 font-medium truncate">{a.title}</div>
                    <div className="text-slate-500 text-[11px] font-mono-tabular">
                      {a.kind} · {a.duration_sec > 0 ? `${a.duration_sec.toFixed(1)}s` : 'image'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => addAssetToTimeline(a)}
                    className="p-1.5 rounded bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-300 shrink-0"
                    title="Add to timeline"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Center Preview Monitor */}
        <div className="xl:col-span-5 p-4 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSeqPlaying(false);
                  setPreviewMode('clip');
                }}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  previewMode === 'clip'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white/[0.05] text-slate-300 hover:text-white'
                }`}
              >
                Clip
              </button>
              <button
                type="button"
                disabled={state.clips.length === 0}
                onClick={() => {
                  setSeqIndex(0);
                  setSeqElapsed(0);
                  setPreviewMode('sequence');
                  setSeqPlaying(true);
                }}
                className={`px-2.5 py-1 rounded-md font-medium disabled:opacity-40 ${
                  previewMode === 'sequence'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white/[0.05] text-slate-300 hover:text-white'
                }`}
              >
                Preview Full Sequence
              </button>
              {exportedAsset && (
                <button
                  type="button"
                  onClick={() => {
                    setSeqPlaying(false);
                    setPreviewMode('export');
                  }}
                  className={`px-2.5 py-1 rounded-md font-medium ${
                    previewMode === 'export'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white/[0.05] text-slate-300 hover:text-white'
                  }`}
                >
                  Export MP4
                </button>
              )}
            </div>
            <span className="font-mono-tabular text-slate-400">
              {aspectRatio} · {quality}
            </span>
          </div>

          <div className="relative aspect-video rounded-lg overflow-hidden bg-black border border-white/[0.08] flex items-center justify-center">
            {previewMode === 'export' && exportedAsset ? (
              <video
                key={exportedAsset.id}
                src={assetUrl(exportedAsset.id)}
                controls
                className="w-full h-full object-contain"
              />
            ) : previewMode === 'sequence' && activeSeqClip ? (
              <>
                {activeSeqClip.kind === 'image' ? (
                  <img
                    src={assetUrl(activeSeqClip.assetId)}
                    alt={activeSeqClip.title}
                    className="w-full h-full object-contain transition-transform"
                    style={{
                      transform: `scale(${activeSeqClip.zoom})`,
                      filter: `brightness(${1 + activeSeqClip.brightness}) contrast(${activeSeqClip.contrast}) saturate(${activeSeqClip.saturation})`,
                    }}
                  />
                ) : (
                  <video
                    ref={seqVideoRef}
                    key={`${activeSeqClip.id}_${seqIndex}`}
                    src={assetUrl(activeSeqClip.assetId)}
                    muted={activeSeqClip.volume === 0}
                    playsInline
                    className="w-full h-full object-contain"
                    style={{
                      transform: `scale(${activeSeqClip.zoom})`,
                      filter: `brightness(${1 + activeSeqClip.brightness}) contrast(${activeSeqClip.contrast}) saturate(${activeSeqClip.saturation})`,
                    }}
                  />
                )}
                {state.narrationAssetId && (
                  <audio ref={seqAudioRef} src={assetUrl(state.narrationAssetId)} className="hidden" />
                )}
                {state.musicAssetId && (
                  <audio ref={seqMusicRef} src={assetUrl(state.musicAssetId)} loop className="hidden" />
                )}
                <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded bg-black/70 text-[11px] font-mono-tabular text-slate-200">
                  Scene {seqIndex + 1}/{seqClips.length} · {currentTimelineSec.toFixed(1)}s /{' '}
                  {totalTimelineSec.toFixed(1)}s
                </div>
                {(activeSubtitleCue?.text || activeSeqClip.overlayText) && (
                  <div className="absolute bottom-5 inset-x-4 text-center pointer-events-none">
                    <span className="px-3 py-1 rounded bg-black/75 text-white text-xs">
                      {activeSubtitleCue?.text || activeSeqClip.overlayText}
                    </span>
                  </div>
                )}
              </>
            ) : selectedClip ? (
              selectedClip.kind === 'image' ? (
                <img
                  src={assetUrl(selectedClip.assetId)}
                  alt={selectedClip.title}
                  className="w-full h-full object-contain transition-transform"
                  style={{
                    transform: `scale(${selectedClip.zoom})`,
                    filter: `brightness(${1 + selectedClip.brightness}) contrast(${selectedClip.contrast}) saturate(${selectedClip.saturation})`,
                  }}
                />
              ) : (
                <video
                  key={selectedClip.assetId}
                  src={assetUrl(selectedClip.assetId)}
                  controls
                  className="w-full h-full object-contain"
                  style={{
                    transform: `scale(${selectedClip.zoom})`,
                    filter: `brightness(${1 + selectedClip.brightness}) contrast(${selectedClip.contrast}) saturate(${selectedClip.saturation})`,
                  }}
                />
              )
            ) : (
              <div className="text-center space-y-2 text-slate-500">
                <Film className="w-8 h-8 mx-auto" />
                <div className="text-xs">Add clips to the timeline to preview</div>
              </div>
            )}

            {previewMode === 'clip' && selectedClip?.overlayText && (
              <div className="absolute bottom-6 inset-x-4 text-center pointer-events-none">
                <span className="px-3 py-1 rounded bg-black/65 text-white text-xs">
                  {selectedClip.overlayText}
                </span>
              </div>
            )}
          </div>

          {previewMode === 'sequence' && seqClips.length > 0 && (
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#0D0F16] border border-white/[0.06] text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSeqPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                >
                  {seqPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {seqPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSeqIndex(0);
                    setSeqElapsed(0);
                    setSeqPlaying(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-200"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Restart
                </button>
              </div>
              <span className="font-mono-tabular text-slate-400 truncate">
                {activeSeqClip?.title}
              </span>
            </div>
          )}

          {exportedAsset && verifiedInfo && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="font-mono-tabular">
                  Verified MP4: {verifiedInfo.durationSec.toFixed(1)}s · {verifiedInfo.width}x
                  {verifiedInfo.height} · {(verifiedInfo.sizeBytes / 1048576).toFixed(2)} MB
                </span>
              </div>
              <a
                href={assetUrl(exportedAsset.id, true)}
                download
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
              >
                <Download className="w-3.5 h-3.5" /> Download MP4
              </a>
            </div>
          )}
        </div>

        {/* Right Clip Inspector */}
        <div className="xl:col-span-4 p-4 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-3">
          <h3 className="font-display text-sm font-semibold text-white">
            Clip Inspector
          </h3>
          {!selectedClip ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              Select a clip on the timeline to trim, speed-adjust, crop, or color-grade.
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="font-medium text-indigo-300 truncate">
                {selectedClip.title}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-400 mb-1">Trim Start (s)</label>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={selectedClip.trimStartSec}
                    onChange={(e) => {
                      const v = Math.max(0, Number(e.target.value));
                      updateSelectedClip({
                        trimStartSec: v,
                        durationSec: Math.max(1, selectedClip.trimEndSec - v),
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Trim End (s)</label>
                  <input
                    type="number"
                    min={1}
                    step={0.5}
                    value={selectedClip.trimEndSec}
                    onChange={(e) => {
                      const v = Math.max(selectedClip.trimStartSec + 1, Number(e.target.value));
                      updateSelectedClip({
                        trimEndSec: v,
                        durationSec: Math.max(1, v - selectedClip.trimStartSec),
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-400 mb-1">
                    Speed ({selectedClip.speed}x)
                  </label>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.1}
                    value={selectedClip.speed}
                    onChange={(e) =>
                      updateSelectedClip({ speed: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">
                    Zoom ({selectedClip.zoom.toFixed(1)}x)
                  </label>
                  <input
                    type="range"
                    min={1.0}
                    max={2.0}
                    step={0.1}
                    value={selectedClip.zoom}
                    onChange={(e) =>
                      updateSelectedClip({ zoom: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1">Brightness</label>
                  <input
                    type="range"
                    min={-0.3}
                    max={0.3}
                    step={0.05}
                    value={selectedClip.brightness}
                    onChange={(e) =>
                      updateSelectedClip({ brightness: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Contrast</label>
                  <input
                    type="range"
                    min={0.6}
                    max={1.6}
                    step={0.05}
                    value={selectedClip.contrast}
                    onChange={(e) =>
                      updateSelectedClip({ contrast: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Saturation</label>
                  <input
                    type="range"
                    min={0}
                    max={2.0}
                    step={0.1}
                    value={selectedClip.saturation}
                    onChange={(e) =>
                      updateSelectedClip({ saturation: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-400 mb-1">Crop / Fit</label>
                  <select
                    value={selectedClip.cropMode}
                    onChange={(e) =>
                      updateSelectedClip({
                        cropMode: e.target.value as 'cover' | 'contain',
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="cover">Fill / Crop</option>
                    <option value="contain">Letterbox Fit</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Transition</label>
                  <select
                    value={selectedClip.transition}
                    onChange={(e) =>
                      updateSelectedClip({
                        transition: e.target.value as TimelineClip['transition'],
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    <option value="none">Cut</option>
                    <option value="fade">Fade</option>
                    <option value="dissolve">Dissolve</option>
                    <option value="wipeleft">Wipe Left</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">
                  Clip Volume ({Math.round(selectedClip.volume * 100)}%)
                </label>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={selectedClip.volume}
                  onChange={(e) =>
                    updateSelectedClip({ volume: Number(e.target.value) })
                  }
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">On-Screen Title / Text</label>
                <input
                  type="text"
                  value={selectedClip.overlayText}
                  onChange={(e) => updateSelectedClip({ overlayText: e.target.value })}
                  placeholder="Optional text overlay for this clip"
                  className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                />
              </div>

              {/* Replace Clip Asset */}
              <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                <label className="block text-slate-400">Replace Clip From Media Bin</label>
                <select
                  value={selectedClip.assetId}
                  onChange={(e) => replaceSelectedClipAsset(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {visualAssets.map((va) => (
                    <option key={va.id} value={va.id}>
                      {va.title} ({va.kind} ·{' '}
                      {va.duration_sec > 0 ? `${va.duration_sec.toFixed(1)}s` : 'image'})
                    </option>
                  ))}
                </select>
              </div>

              {/* Regenerate Scene Clip */}
              <div className="pt-2 border-t border-white/[0.06] space-y-2">
                <div className="font-medium text-slate-300">Regenerate Scene Clip</div>
                <textarea
                  rows={2}
                  value={regenPrompt}
                  onChange={(e) => setRegenPrompt(e.target.value)}
                  placeholder={`New prompt for "${selectedClip.title}"...`}
                  className="w-full px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={regenStyle}
                    onChange={(e) => setRegenStyle(e.target.value)}
                    className="px-2 py-1.5 rounded bg-[#090A0F] border border-white/[0.1] text-white"
                  >
                    {['Cinematic', 'Realistic', '3D', 'Cartoon', 'Nature', 'Character', 'Story Scene'].map(
                      (st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      )
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={isRegeneratingClip}
                    onClick={() => void handleRegenerateSelectedScene()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-45"
                  >
                    {isRegeneratingClip ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>{isRegeneratingClip ? 'Regenerating...' : 'Regenerate Scene'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Multi-Track Visual Timeline */}
      <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-white">
            Multi-Track Timeline
          </h3>
          <span className="text-xs text-slate-400">
            Reorder, trim, split, or remove scene clips
          </span>
        </div>

        {/* Track 1: Video / Image Sequence */}
        <div className="p-3 rounded-xl bg-[#090A0F] border border-white/[0.06] space-y-2">
          <div className="text-[11px] font-medium text-slate-400">
            Track V1 · Video & Image Clips
          </div>
          <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
            {state.clips.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 px-3">
                No clips on V1 yet — click + in Media Bin to insert clips.
              </div>
            ) : (
              state.clips.map((c, idx) => {
                const isSel = selectedClip?.id === c.id;
                const effDur = Math.max(
                  1,
                  (c.trimEndSec - c.trimStartSec) / Math.max(0.5, c.speed)
                );
                return (
                  <div
                    key={c.id}
                    onClick={() => setSelectedClipId(c.id)}
                    className={`min-w-[170px] max-w-[240px] p-2.5 rounded-lg border cursor-pointer shrink-0 flex flex-col justify-between gap-2 transition-colors ${
                      isSel
                        ? 'bg-indigo-600/25 border-indigo-500'
                        : 'bg-[#131620] border-white/[0.08] hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-xs">
                      <span className="font-medium text-white truncate">
                        {idx + 1}. {c.title}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-indigo-300 shrink-0">
                        {effDur.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            moveClip(c.id, -1);
                          }}
                          className="p-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-300"
                          title="Move left"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            moveClip(c.id, 1);
                          }}
                          className="p-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-300"
                          title="Move right"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeClip(c.id);
                        }}
                        className="p-1 rounded text-slate-500 hover:text-rose-400"
                        title="Delete clip"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Track 2 & 3: Audio Mixing + Subtitles */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-3.5 rounded-xl bg-[#090A0F] border border-white/[0.06] space-y-2.5">
            <div className="font-medium text-slate-300">Track A1 · Voice Narration</div>
            <select
              value={state.narrationAssetId}
              onChange={(e) =>
                commit((s) => ({ ...s, narrationAssetId: e.target.value }))
              }
              className="w-full px-2.5 py-1.5 rounded bg-[#131620] border border-white/[0.08] text-white"
            >
              <option value="">None</option>
              {audioTracks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title} ({a.duration_sec.toFixed(1)}s)
                </option>
              ))}
            </select>
            <div>
              <span className="text-slate-400">
                Volume ({Math.round(state.narrationVolume * 100)}%)
              </span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={state.narrationVolume}
                onChange={(e) =>
                  commit((s) => ({ ...s, narrationVolume: Number(e.target.value) }))
                }
                className="w-full accent-indigo-500"
              />
            </div>
            <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
              <div className="text-[11px] text-slate-400">Synthesize Dialogue / Voice Line</div>
              <textarea
                rows={2}
                value={dialogueSynthText}
                onChange={(e) => setDialogueSynthText(e.target.value)}
                placeholder="Type dialogue line for Track A1..."
                className="w-full px-2 py-1.5 rounded bg-[#131620] border border-white/[0.08] text-white placeholder:text-slate-600"
              />
              <div className="flex items-center gap-1.5">
                <select
                  value={dialogueSynthVoice}
                  onChange={(e) => setDialogueSynthVoice(e.target.value)}
                  className="px-2 py-1.5 rounded bg-[#131620] border border-white/[0.08] text-white"
                >
                  {['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Zephyr'].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isSynthesizingDialogue}
                  onClick={() => void handleSynthesizeEditorDialogue()}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-45"
                >
                  {isSynthesizingDialogue ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Sparkles className="w-3 h-3" />
                  )}
                  <span>{isSynthesizingDialogue ? 'Synthesizing...' : 'Generate Voice'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#090A0F] border border-white/[0.06] space-y-2.5">
            <div className="font-medium text-slate-300">Track A2 · Background Music</div>
            <select
              value={state.musicAssetId}
              onChange={(e) =>
                commit((s) => ({ ...s, musicAssetId: e.target.value }))
              }
              className="w-full px-2.5 py-1.5 rounded bg-[#131620] border border-white/[0.08] text-white"
            >
              <option value="">None</option>
              {audioTracks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title} ({a.duration_sec.toFixed(1)}s)
                </option>
              ))}
            </select>
            <div>
              <span className="text-slate-400">
                Music Mix ({Math.round(state.musicVolume * 100)}%)
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={state.musicVolume}
                onChange={(e) =>
                  commit((s) => ({ ...s, musicVolume: Number(e.target.value) }))
                }
                className="w-full accent-indigo-500"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <span className="text-slate-400">
                  Fade In ({state.musicFadeInSec.toFixed(1)}s)
                </span>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={0.5}
                  value={state.musicFadeInSec}
                  onChange={(e) =>
                    commit((s) => ({ ...s, musicFadeInSec: Number(e.target.value) }))
                  }
                  className="w-full accent-indigo-500"
                />
              </div>
              <div>
                <span className="text-slate-400">
                  Fade Out ({state.musicFadeOutSec.toFixed(1)}s)
                </span>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={0.5}
                  value={state.musicFadeOutSec}
                  onChange={(e) =>
                    commit((s) => ({ ...s, musicFadeOutSec: Number(e.target.value) }))
                  }
                  className="w-full accent-indigo-500"
                />
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#090A0F] border border-white/[0.06] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-300">
                Track S1 · Subtitles ({state.subtitles.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isAutoSubtitling}
                  onClick={() => void handleAutoGenerateSubtitles()}
                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 disabled:opacity-45"
                  title="Transcribe selected audio into timed subtitles"
                >
                  {isAutoSubtitling ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Sparkles className="w-3 h-3" />
                  )}
                  Auto
                </button>
                <button
                  type="button"
                  onClick={addSubtitleCue}
                  className="text-indigo-400 hover:text-indigo-300"
                >
                  + Add Cue
                </button>
              </div>
            </div>
            <div className="space-y-1.5 max-h-28 overflow-y-auto">
              {state.subtitles.map((cue, idx) => (
                <div key={cue.id} className="flex items-center gap-1.5">
                  <input
                    type="number"
                    value={cue.startSec}
                    onChange={(e) =>
                      commit((s) => ({
                        ...s,
                        subtitles: s.subtitles.map((x, i) =>
                          i === idx ? { ...x, startSec: Number(e.target.value) } : x
                        ),
                      }))
                    }
                    className="w-12 px-1.5 py-1 rounded bg-[#131620] border border-white/[0.08] text-white font-mono-tabular"
                  />
                  <input
                    type="number"
                    value={cue.endSec}
                    onChange={(e) =>
                      commit((s) => ({
                        ...s,
                        subtitles: s.subtitles.map((x, i) =>
                          i === idx ? { ...x, endSec: Number(e.target.value) } : x
                        ),
                      }))
                    }
                    className="w-12 px-1.5 py-1 rounded bg-[#131620] border border-white/[0.08] text-white font-mono-tabular"
                  />
                  <input
                    type="text"
                    value={cue.text}
                    onChange={(e) =>
                      commit((s) => ({
                        ...s,
                        subtitles: s.subtitles.map((x, i) =>
                          i === idx ? { ...x, text: e.target.value } : x
                        ),
                      }))
                    }
                    className="flex-1 min-w-0 px-2 py-1 rounded bg-[#131620] border border-white/[0.08] text-white"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      commit((s) => ({
                        ...s,
                        subtitles: s.subtitles.filter((_, i) => i !== idx),
                      }))
                    }
                    className="p-1 text-slate-500 hover:text-rose-400"
                    title="Delete cue"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Export Pre-Flight & Render Bar */}
        <div className="pt-3 border-t border-white/[0.08] grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-3">
            <label className="block text-xs text-slate-400 mb-1">Export Title</label>
            <input
              type="text"
              value={exportTitle}
              onChange={(e) => setExportTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Intro Card</label>
            <input
              type="text"
              value={state.introTitle}
              onChange={(e) => commit((s) => ({ ...s, introTitle: e.target.value }))}
              placeholder="Optional intro"
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Outro Card</label>
            <input
              type="text"
              value={state.outroTitle}
              onChange={(e) => commit((s) => ({ ...s, outroTitle: e.target.value }))}
              placeholder="Optional outro"
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Format & Ratio</label>
            <select
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            >
              <option value="16:9">MP4 · 16:9</option>
              <option value="9:16">MP4 · 9:16</option>
              <option value="1:1">MP4 · 1:1</option>
            </select>
          </div>
          <div className="lg:col-span-1">
            <label className="block text-xs text-slate-400 mb-1">Quality</label>
            <select
              value={quality}
              onChange={(e) => setQuality(e.target.value as VideoQuality)}
              className="w-full px-2 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            >
              {(['480p', '720p', '1080p', '2K', '4K'] as VideoQuality[]).map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-2">
            <button
              type="button"
              disabled={isRendering || !preflightChecks.hasClips}
              onClick={() => void handleExportMp4()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-medium disabled:opacity-45"
            >
              {isRendering ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>{isRendering ? 'Rendering MP4...' : 'Export MP4'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
