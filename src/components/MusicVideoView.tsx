import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clapperboard,
  Download,
  Layers,
  Loader2,
  Music,
  RotateCcw,
  Scissors,
  Sparkles,
  Upload,
  Volume2,
  XCircle,
} from 'lucide-react';
import { apiFetch, assetUrl, uploadStudioFile } from '../lib/api';
import type {
  AspectRatio,
  CharacterProfile,
  StudioAsset,
  StudioJob,
  StudioJobScene,
  VideoQuality,
} from '../types';

interface MusicVideoViewProps {
  styles: string[];
  assets: StudioAsset[];
  characters: CharacterProfile[];
  onAssetsChanged: () => void;
  onJobUpdated: () => void;
  onOpenExportInEditor: (assetId: string) => void;
}

interface BeatAnalysisResult {
  assetId: string;
  title: string;
  durationSec: number;
  bpm: number;
  beats: number[];
  peakMoments: number[];
  rmsMean: number;
  isSilent: boolean;
  recommendedClipCount: number;
}

const LONG_MINUTES = [1, 2, 3, 5, 10, 15, 20, 30];
const MUSIC_MOODS = ['Upbeat', 'Cinematic', 'Emotional', 'Peaceful', 'Adventure', 'Nature'];

export function MusicVideoView({
  styles,
  assets,
  characters,
  onAssetsChanged,
  onJobUpdated,
  onOpenExportInEditor,
}: MusicVideoViewProps) {
  const audioAssets = assets.filter((a) => a.kind === 'music' || a.kind === 'audio');

  const [audioSourceMode, setAudioSourceMode] = useState<'upload_or_library' | 'generate_free'>(
    audioAssets.length > 0 ? 'upload_or_library' : 'generate_free'
  );
  const [selectedAudioAssetId, setSelectedAudioAssetId] = useState<string>(
    audioAssets[0]?.id || ''
  );
  const [musicMood, setMusicMood] = useState('Upbeat');
  const [musicDescription, setMusicDescription] = useState(
    'Energetic neon city night performance with rhythmic camera cuts and emotional storytelling'
  );
  const [title, setTitle] = useState('AI Music Video Production');
  const [durationMinutes, setDurationMinutes] = useState<number>(1);
  const [style, setStyle] = useState(styles[0] || 'Realistic Cinematic');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [quality, setQuality] = useState<VideoQuality>('720p');
  const [volumePct, setVolumePct] = useState<number>(95);
  const [fadeInSec, setFadeInSec] = useState<number>(1);
  const [fadeOutSec, setFadeOutSec] = useState<number>(2);
  const [mergeMode, setMergeMode] = useState<'cinematic' | 'quick'>('cinematic');
  const [transitionEffect, setTransitionEffect] = useState<'dissolve' | 'fade' | 'wipeleft'>(
    'dissolve'
  );
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);

  const [isUploading, setIsUploading] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [beatAnalysis, setBeatAnalysis] = useState<BeatAnalysisResult | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isCombining, setIsCombining] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [activeJob, setActiveJob] = useState<StudioJob | null>(null);
  const [jobScenes, setJobScenes] = useState<StudioJobScene[]>([]);

  useEffect(() => {
    if (!selectedAudioAssetId && audioAssets.length > 0) {
      setSelectedAudioAssetId(audioAssets[0].id);
    }
  }, [audioAssets, selectedAudioAssetId]);

  useEffect(() => {
    if (styles.length > 0 && !styles.includes(style)) {
      setStyle(styles[0]);
    }
  }, [styles, style]);

  const loadJobDetails = useCallback(async (jobId: string) => {
    const data = await apiFetch<{ job: StudioJob; scenes: StudioJobScene[] }>(
      `/api/jobs/${jobId}`
    );
    setActiveJob(data.job);
    setJobScenes(data.scenes);
    return data;
  }, []);

  useEffect(() => {
    async function restoreLastMusicVideoJob() {
      try {
        const res = await apiFetch<{ jobs: StudioJob[] }>('/api/jobs');
        const mvJob = (res.jobs || []).find((j) => j.job_type === 'music_video');
        if (mvJob && !activeJob) {
          await loadJobDetails(mvJob.id);
        }
      } catch {
        // Non-fatal
      }
    }
    void restoreLastMusicVideoJob();
  }, [activeJob, loadJobDetails]);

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

  async function handleUploadMusic(file: File) {
    setErrorMsg('');
    setIsUploading(true);
    setBeatAnalysis(null);
    try {
      const { asset } = await uploadStudioFile(file, file.name);
      onAssetsChanged();
      setSelectedAudioAssetId(asset.id);
      setAudioSourceMode('upload_or_library');
      await runBeatAnalysis(asset.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Music upload failed.');
    } finally {
      setIsUploading(false);
    }
  }

  async function runBeatAnalysis(assetIdToAnalyze?: string) {
    const targetId = assetIdToAnalyze || selectedAudioAssetId;
    if (!targetId) {
      setErrorMsg('Upload or select a music track first.');
      return;
    }
    setErrorMsg('');
    setIsAnalyzing(true);
    try {
      const analysis = await apiFetch<BeatAnalysisResult>('/api/music-video/analyze', {
        method: 'POST',
        body: JSON.stringify({ assetId: targetId }),
      });
      setBeatAnalysis(analysis);
    } catch (err) {
      setBeatAnalysis(null);
      setErrorMsg(err instanceof Error ? err.message : 'Beat analysis failed.');
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleCreateMusicVideo() {
    setErrorMsg('');
    if (audioSourceMode === 'upload_or_library' && !selectedAudioAssetId) {
      setErrorMsg('Upload an MP3/WAV track, pick one from your library, or switch to Generate Free AI Music.');
      return;
    }

    setIsStarting(true);
    try {
      const res = await apiFetch<{
        job: StudioJob;
        scenes: StudioJobScene[];
        projectId: string;
        musicAsset: StudioAsset;
        beatAnalysis: BeatAnalysisResult;
      }>('/api/music-video/generate', {
        method: 'POST',
        body: JSON.stringify({
          audioAssetId: audioSourceMode === 'upload_or_library' ? selectedAudioAssetId : undefined,
          generateFreeMusic: audioSourceMode === 'generate_free',
          musicDescription,
          musicMood,
          durationMinutes,
          style,
          aspectRatio,
          quality,
          volume: volumePct / 100,
          fadeInSec,
          fadeOutSec,
          mergeMode,
          transitionEffect,
          characterIds: selectedCharIds,
          title,
        }),
      });

      setActiveJob(res.job);
      setJobScenes(res.scenes);
      setBeatAnalysis({
        assetId: res.musicAsset.id,
        title: res.musicAsset.title,
        durationSec: res.beatAnalysis.durationSec,
        bpm: res.beatAnalysis.bpm,
        beats: res.beatAnalysis.beats,
        peakMoments: res.beatAnalysis.peakMoments,
        rmsMean: res.beatAnalysis.rmsMean,
        isSilent: res.beatAnalysis.isSilent,
        recommendedClipCount: res.scenes.length,
      });
      if (res.musicAsset?.id) {
        setSelectedAudioAssetId(res.musicAsset.id);
      }
      onAssetsChanged();
      onJobUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start music video generation.');
    } finally {
      setIsStarting(false);
    }
  }

  async function handleCancelJob() {
    if (!activeJob) return;
    await apiFetch(`/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });
    await loadJobDetails(activeJob.id);
  }

  async function handleResumeJob() {
    if (!activeJob) return;
    await apiFetch(`/api/jobs/${activeJob.id}/resume`, { method: 'POST' });
    await loadJobDetails(activeJob.id);
  }

  async function handleCombineCompleted() {
    if (!activeJob) return;
    setIsCombining(true);
    setErrorMsg('');
    try {
      await apiFetch(`/api/jobs/${activeJob.id}/merge-completed`, { method: 'POST' });
      await loadJobDetails(activeJob.id);
      onAssetsChanged();
      onJobUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to combine completed scenes.');
    } finally {
      setIsCombining(false);
    }
  }

  const requiredClips = durationMinutes * 6;
  const totalScenesCount = activeJob?.total_scenes || jobScenes.length || 0;
  const completedCount = jobScenes.filter((s) => s.status === 'completed').length;
  const failedCount = jobScenes.filter((s) => s.status === 'failed').length;
  const remainingCount = Math.max(0, totalScenesCount - completedCount - failedCount);
  const progressPct =
    totalScenesCount > 0 ? Math.round((completedCount / totalScenesCount) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Music Video Builder */}
        <section className="xl:col-span-6 p-5 sm:p-6 rounded-2xl bg-[#11131B] border border-indigo-500/25 space-y-5">
          <div className="space-y-1 border-b border-white/[0.08] pb-4">
            <div className="flex items-center gap-2.5">
              <Clapperboard className="w-5 h-5 text-indigo-400" />
              <h2 className="font-display text-xl font-semibold text-white">
                Music Video Generator
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Upload MP3/WAV, choose library audio, or generate free AI music · Real BPM &amp; beat analysis · Synchronizes scenes to rhythm and exports MP4 with verified audio.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Audio Source Toggle */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#090A0F] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setAudioSourceMode('upload_or_library')}
              className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                audioSourceMode === 'upload_or_library'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Upload / Library Track
            </button>
            <button
              type="button"
              onClick={() => setAudioSourceMode('generate_free')}
              className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                audioSourceMode === 'generate_free'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Generate Free AI Music
            </button>
          </div>

          {audioSourceMode === 'upload_or_library' ? (
            <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-200">
                  Select or Upload Song (MP3 / WAV)
                </span>
                <label className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 text-xs font-medium cursor-pointer">
                  <Upload className="w-4 h-4" />
                  <span>{isUploading ? 'Uploading...' : 'Upload Audio'}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadMusic(f);
                    }}
                  />
                </label>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={selectedAudioAssetId}
                  onChange={(e) => {
                    setSelectedAudioAssetId(e.target.value);
                    setBeatAnalysis(null);
                  }}
                  className="flex-1 min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  <option value="">Choose audio file...</option>
                  {audioAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title} ({Math.round(a.duration_sec)}s)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedAudioAssetId || isAnalyzing}
                  onClick={() => void runBeatAnalysis()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-slate-100 disabled:opacity-45 whitespace-nowrap"
                >
                  {isAnalyzing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Activity className="w-4 h-4 text-indigo-400" />
                  )}
                  <span>{isAnalyzing ? 'Analyzing Beats...' : 'Analyze Beats & BPM'}</span>
                </button>
              </div>

              {selectedAudioAssetId && (
                <audio
                  key={selectedAudioAssetId}
                  src={assetUrl(selectedAudioAssetId)}
                  controls
                  className="w-full h-9"
                />
              )}
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <Music className="w-4 h-4 text-indigo-400" />
                <span>Free AI Multi-Layer Beat &amp; Chord Synthesizer</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Music Mood</label>
                  <select
                    value={musicMood}
                    onChange={(e) => setMusicMood(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  >
                    {MUSIC_MOODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Project Title
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                  />
                </div>
              </div>
            </div>
          )}

          {beatAnalysis && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300 font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" /> Audio &amp; Rhythm Verified
                </span>
                <span className="font-mono-tabular">
                  {Math.round(beatAnalysis.bpm)} BPM · {beatAnalysis.durationSec.toFixed(1)}s
                </span>
              </div>
              <p className="text-[11px] text-slate-300">
                Detected <strong className="font-mono-tabular">{beatAnalysis.beats.length}</strong> beat markers and{' '}
                <strong className="font-mono-tabular">{beatAnalysis.peakMoments.length}</strong> energy peaks (non-silent waveform verified).
              </p>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Visual Theme / Music Video Story Concept
            </label>
            <textarea
              rows={3}
              value={musicDescription}
              onChange={(e) => setMusicDescription(e.target.value)}
              placeholder="Describe the music video mood, setting, protagonist performance, and visual energy..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Duration (Clips)</label>
              <select
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
              >
                {LONG_MINUTES.map((m) => (
                  <option key={m} value={m}>
                    {m}m ({m * 6} clips)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Visual Style</label>
              <select
                value={style}
                onChange={(e) => setStyle(e.target.value)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {styles.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Aspect Ratio</label>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="16:9">16:9 Landscape</option>
                <option value="9:16">9:16 Reels/Shorts</option>
                <option value="1:1">1:1 Square</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Quality</label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value as VideoQuality)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="480p">480p Fast</option>
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
              </select>
            </div>
          </div>

          {/* Audio Mixing & Merge Mode Controls */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <div className="flex items-center justify-between text-slate-300 mb-1">
                  <span className="inline-flex items-center gap-1">
                    <Volume2 className="w-3.5 h-3.5 text-indigo-400" /> Volume
                  </span>
                  <span className="font-mono-tabular">{volumePct}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={150}
                  value={volumePct}
                  onChange={(e) => setVolumePct(Number(e.target.value))}
                  className="w-full accent-indigo-500 h-6"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Fade In (sec)
                </label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={fadeInSec}
                  onChange={(e) => setFadeInSec(Number(e.target.value) || 0)}
                  className="w-full min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Fade Out (sec)
                </label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={fadeOutSec}
                  onChange={(e) => setFadeOutSec(Number(e.target.value) || 0)}
                  className="w-full min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Merge Engine Mode
                </label>
                <select
                  value={mergeMode}
                  onChange={(e) => setMergeMode(e.target.value as 'cinematic' | 'quick')}
                  className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  <option value="cinematic">Cinematic Merge (Smooth Transitions)</option>
                  <option value="quick">Quick Merge (Fast Clean Concat)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Scene Transition Style
                </label>
                <select
                  value={transitionEffect}
                  onChange={(e) =>
                    setTransitionEffect(e.target.value as 'dissolve' | 'fade' | 'wipeleft')
                  }
                  disabled={mergeMode === 'quick'}
                  className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white disabled:opacity-45"
                >
                  <option value="dissolve">Dissolve</option>
                  <option value="fade">Fade Black</option>
                  <option value="wipeleft">Slide Wipe</option>
                </select>
              </div>
            </div>
          </div>

          {characters.length > 0 && (
            <div>
              <div className="text-xs text-slate-400 mb-1.5">
                Optional Character Consistency Profiles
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
                      className={`min-h-[44px] px-3 py-1.5 rounded-lg text-xs border transition-colors ${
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
            disabled={isStarting}
            onClick={() => void handleCreateMusicVideo()}
            className="w-full min-h-[52px] inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {isStarting ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Sparkles className="w-5 h-5" />
            )}
            <span>
              {isStarting
                ? `Planning ${requiredClips} Beat-Matched Scenes...`
                : `Create Music Video (${durationMinutes}m · ${requiredClips} × 10s Clips)`}
            </span>
          </button>
        </section>

        {/* Right: Music Video Progress & Preview */}
        <section className="xl:col-span-6 p-5 sm:p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-5">
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-white">
                Music Video Render &amp; Audio Monitor
              </h3>
              <p className="text-xs text-slate-400">
                Real beat-synced 10s clips, audio waveform verification, and final MP4 download
              </p>
            </div>
            {activeJob && (
              <span className="font-mono-tabular text-xs font-semibold uppercase text-indigo-300">
                {activeJob.status}
              </span>
            )}
          </div>

          {!activeJob ? (
            <div className="py-16 text-center space-y-2 border border-dashed border-white/[0.1] rounded-xl px-4">
              <Clapperboard className="w-9 h-9 text-slate-600 mx-auto" />
              <div className="text-sm text-slate-300">No active music video production</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Upload your song or select Generate Free AI Music on the left, then click Create Music Video.
              </p>
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 font-mono-tabular">
                <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
                  <div className="text-[10px] text-slate-500">Clips</div>
                  <div className="text-sm font-semibold text-white">{totalScenesCount}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
                  <div className="text-[10px] text-slate-500">Done</div>
                  <div className="text-sm font-semibold text-emerald-400">{completedCount}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
                  <div className="text-[10px] text-slate-500">Remaining</div>
                  <div className="text-sm font-semibold text-slate-200">{remainingCount}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06]">
                  <div className="text-[10px] text-slate-500">Failed</div>
                  <div className="text-sm font-semibold text-rose-400">{failedCount}</div>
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
                  <span className="font-mono-tabular text-indigo-300 shrink-0">{progressPct}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {activeJob.error_message && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-200">
                  {activeJob.error_message}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {(activeJob.status === 'queued' || activeJob.status === 'processing') && (
                  <button
                    type="button"
                    onClick={() => void handleCancelJob()}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-medium"
                  >
                    <XCircle className="w-4 h-4" /> Cancel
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
                    disabled={isCombining}
                    onClick={() => void handleCombineCompleted()}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50"
                  >
                    {isCombining ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Layers className="w-4 h-4" />
                    )}
                    <span>Combine {completedCount} Completed Clips</span>
                  </button>
                )}
              </div>

              {activeJob.output_asset_id && (
                <div className="p-4 rounded-xl bg-[#090A0F] border border-emerald-500/30 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-emerald-300 font-semibold">
                      Final Music Video MP4 Ready (Audio Verified
                      {activeJob.output_duration_sec && activeJob.output_duration_sec > 0
                        ? ` · ${Math.round(activeJob.output_duration_sec)}s`
                        : ''}
                      )
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenExportInEditor(activeJob.output_asset_id)}
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium"
                      >
                        <Scissors className="w-4 h-4" /> Edit
                      </button>
                      <a
                        href={assetUrl(activeJob.output_asset_id, true)}
                        download
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                      >
                        <Download className="w-4 h-4" /> Download MP4
                      </a>
                    </div>
                  </div>
                  <video
                    key={activeJob.output_asset_id}
                    src={assetUrl(activeJob.output_asset_id)}
                    controls
                    className="w-full rounded-lg bg-black max-h-72"
                  />
                </div>
              )}

              <div className="space-y-2 max-h-72 overflow-y-auto pe-1">
                {jobScenes.map((s) => (
                  <div
                    key={s.id}
                    className="p-2.5 rounded-lg bg-[#090A0F] border border-white/[0.06] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">
                        Scene {s.scene_index}: {s.title}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{s.prompt}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono-tabular text-[11px]">
                      <span className="text-slate-400">
                        {s.actual_duration_sec && s.actual_duration_sec > 0
                          ? `${s.actual_duration_sec.toFixed(1)}s`
                          : `${s.duration_sec}s`}
                      </span>
                      {s.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : s.status === 'processing' ? (
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                      ) : s.status === 'failed' ? (
                        <AlertCircle className="w-4 h-4 text-rose-400" />
                      ) : (
                        <span className="text-slate-500">{s.status}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
