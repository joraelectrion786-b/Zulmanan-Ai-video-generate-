import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  Scissors,
  Sparkles,
} from 'lucide-react';
import { apiFetch, assetUrl } from '../lib/api';
import type {
  AspectRatio,
  LoadedProjectData,
  StudioAsset,
  StudioProject,
  StudioSettings,
  SubtitleCue,
  TimelineClip,
  VideoQuality,
} from '../types';

interface ExportCenterViewProps {
  projects: StudioProject[];
  assets: StudioAsset[];
  settings: StudioSettings;
  onAssetsChanged: () => void;
  onProjectSaved: () => void;
  onOpenProjectInEditor: (project: StudioProject) => void;
}

const QUALITY_OPTIONS: Array<{ value: VideoQuality; label: string }> = [
  { value: '480p', label: '480p (SD Fast)' },
  { value: '720p', label: '720p (HD)' },
  { value: '1080p', label: '1080p (Full HD)' },
  { value: '2K', label: '2K (1440p QHD)' },
  { value: '4K', label: '4K (2160p Ultra HD)' },
];

const RATIO_OPTIONS: Array<{ value: AspectRatio; label: string }> = [
  { value: '16:9', label: '16:9 Widescreen' },
  { value: '9:16', label: '9:16 Vertical (Shorts / Reels)' },
  { value: '1:1', label: '1:1 Square' },
];

export function ExportCenterView({
  projects,
  assets,
  settings,
  onAssetsChanged,
  onProjectSaved,
  onOpenProjectInEditor,
}: ExportCenterViewProps) {
  const [sourceType, setSourceType] = useState<'project' | 'asset'>('project');
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id || '');
  const [selectedAssetId, setSelectedAssetId] = useState<string>('');
  const [loadedDetail, setLoadedDetail] = useState<LoadedProjectData | null>(null);

  const [exportTitle, setExportTitle] = useState<string>('Studio Master Export');
  const [quality, setQuality] = useState<VideoQuality>(settings.default_quality || '1080p');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(settings.default_aspect_ratio || '16:9');
  const [includeSubtitles, setIncludeSubtitles] = useState<boolean>(true);
  const [transition, setTransition] = useState<'none' | 'fade' | 'dissolve' | 'wipeleft'>('dissolve');
  const [narrationVolume, setNarrationVolume] = useState<number>(1.0);
  const [musicVolume, setMusicVolume] = useState<number>(0.3);

  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportStep, setExportStep] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [exportedAsset, setExportedAsset] = useState<StudioAsset | null>(null);
  const [verified, setVerified] = useState<{
    durationSec: number;
    sizeBytes: number;
    width: number;
    height: number;
  } | null>(null);

  const videoAssets = assets.filter((a) => a.kind === 'export' || a.kind === 'video');
  const recentExports = assets.filter((a) => a.kind === 'export').slice(0, 8);

  useEffect(() => {
    if (!selectedProjectId && projects.length > 0) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  useEffect(() => {
    if (!selectedAssetId && videoAssets.length > 0) {
      setSelectedAssetId(videoAssets[0].id);
    }
  }, [videoAssets, selectedAssetId]);

  useEffect(() => {
    if (sourceType !== 'project' || !selectedProjectId) {
      setLoadedDetail(null);
      return;
    }
    let active = true;
    apiFetch<LoadedProjectData>(`/api/projects/${selectedProjectId}`)
      .then((data) => {
        if (!active) return;
        setLoadedDetail(data);
        setExportTitle(`${data.project.title || 'Project'} (${quality})`);
        setAspectRatio(data.project.aspect_ratio || settings.default_aspect_ratio || '16:9');
      })
      .catch(() => {
        if (active) setLoadedDetail(null);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceType, selectedProjectId]);

  function buildExportPayload() {
    if (sourceType === 'asset') {
      const a = videoAssets.find((x) => x.id === selectedAssetId);
      if (!a) return null;
      const dur = a.duration_sec > 0 ? a.duration_sec : 10;
      return {
        projectId: a.project_id || undefined,
        title: exportTitle || a.title,
        aspectRatio,
        quality,
        clips: [
          {
            id: `exp_${a.id}`,
            assetId: a.id,
            kind: 'video' as const,
            durationSec: dur,
            trimStartSec: 0,
            trimEndSec: dur,
            speed: 1.0,
            zoom: 1.0,
            cropMode: 'cover' as const,
            brightness: 0,
            contrast: 1,
            saturation: 1,
            volume: 1,
            transition,
            overlayText: '',
          },
        ],
        narrationVolume,
        musicVolume,
      };
    }

    if (!loadedDetail) return null;
    const p = loadedDetail.project;
    let parsedTimeline: {
      clips?: TimelineClip[];
      subtitles?: SubtitleCue[];
      narrationAssetId?: string;
      musicAssetId?: string;
    } = {};
    try {
      parsedTimeline = p.timeline_json ? JSON.parse(p.timeline_json) : {};
    } catch {
      parsedTimeline = {};
    }

    let clips: TimelineClip[] = Array.isArray(parsedTimeline.clips) ? parsedTimeline.clips : [];
    if (clips.length === 0 && loadedDetail.latestJobScenes?.length > 0) {
      clips = loadedDetail.latestJobScenes
        .filter((s) => Boolean(s.asset_id))
        .map((s) => {
          const dur =
            s.actual_duration_sec && s.actual_duration_sec > 0
              ? s.actual_duration_sec
              : s.duration_sec || 10;
          return {
            id: `exp_${s.id}`,
            assetId: s.asset_id,
            title: s.title || `Scene ${s.scene_index}`,
            kind: 'video' as const,
            durationSec: dur,
            trimStartSec: 0,
            trimEndSec: dur,
            speed: 1.0,
            zoom: 1.0,
            cropMode: 'cover' as const,
            brightness: 0,
            contrast: 1,
            saturation: 1,
            volume: 1,
            transition,
            overlayText: '',
          };
        });
    }

    if (clips.length === 0 && p.output_asset_id) {
      const out = assets.find((a) => a.id === p.output_asset_id);
      const dur = out && out.duration_sec > 0 ? out.duration_sec : p.target_duration_sec || 10;
      clips = [
        {
          id: `exp_out_${p.id}`,
          assetId: p.output_asset_id,
          title: p.title,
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
          transition,
          overlayText: '',
        },
      ];
    }

    if (clips.length === 0) return null;

    let subtitles: Array<{ startSec: number; endSec: number; text: string }> = [];
    if (includeSubtitles) {
      if (Array.isArray(parsedTimeline.subtitles) && parsedTimeline.subtitles.length > 0) {
        subtitles = parsedTimeline.subtitles.map((s) => ({
          startSec: s.startSec,
          endSec: s.endSec,
          text: s.text,
        }));
      } else if (loadedDetail.latestJobScenes?.length > 0) {
        let cursor = 0;
        subtitles = loadedDetail.latestJobScenes
          .filter((s) => Boolean(s.subtitle_text || s.dialogue_text || s.narration_text))
          .map((s) => {
            const dur = s.actual_duration_sec && s.actual_duration_sec > 0 ? s.actual_duration_sec : s.duration_sec || 10;
            const startSec = typeof s.start_timestamp_sec === 'number' ? s.start_timestamp_sec : cursor;
            const endSec = typeof s.end_timestamp_sec === 'number' ? s.end_timestamp_sec : startSec + dur;
            cursor = endSec;
            return {
              startSec,
              endSec,
              text: String(s.subtitle_text || s.dialogue_text || s.narration_text || ''),
            };
          });
      }
    }

    return {
      projectId: p.id,
      title: exportTitle || `${p.title} (${quality})`,
      aspectRatio,
      quality,
      clips: clips.map((c) => ({ ...c, transition })),
      narrationAssetId: parsedTimeline.narrationAssetId || p.narration_asset_id || undefined,
      narrationVolume,
      musicAssetId: parsedTimeline.musicAssetId || p.music_asset_id || undefined,
      musicVolume,
      subtitles,
    };
  }

  async function handleExportMp4() {
    const payload = buildExportPayload();
    if (!payload) {
      setErrorMsg(
        'Selected source has no rendered video clips yet. Generate or render scenes first.'
      );
      return;
    }

    setErrorMsg('');
    setIsExporting(true);
    setExportedAsset(null);
    setVerified(null);
    setExportStep(`Encoding MP4 master at ${quality} (${aspectRatio})...`);
    try {
      const res = await apiFetch<{
        asset: StudioAsset;
        verified: {
          durationSec: number;
          sizeBytes: number;
          width: number;
          height: number;
        };
      }>('/api/editor/render', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setExportedAsset(res.asset);
      setVerified(res.verified);
      setExportStep('Completed & verified with ffprobe');
      onAssetsChanged();
      onProjectSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export rendering failed.');
      setExportStep('');
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Download className="w-5 h-5 text-indigo-400" />
            <h2 className="font-display text-lg font-semibold text-white">
              Export Center (480p – 4K MP4 Mastering)
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            Re-master any completed project, dialogue film, series output, or video clip in 480p, 720p, 1080p, 2K, or 4K across 16:9, 9:16, or 1:1 with ffprobe validation.
          </p>
        </div>

        {loadedDetail?.project && (
          <button
            type="button"
            onClick={() => onOpenProjectInEditor(loadedDetail.project)}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5 text-indigo-400" />
            <span>Open in Timeline Editor</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Export Configuration */}
        <div className="xl:col-span-5 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#090A0F] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setSourceType('project')}
              className={`py-2 rounded-lg font-medium transition-colors ${
                sourceType === 'project'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              From Project
            </button>
            <button
              type="button"
              onClick={() => setSourceType('asset')}
              className={`py-2 rounded-lg font-medium transition-colors ${
                sourceType === 'asset'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              From Video Asset
            </button>
          </div>

          {sourceType === 'project' ? (
            <div>
              <label className="block text-slate-400 mb-1">Select Studio Project</label>
              <select
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {projects.length === 0 && <option value="">No saved projects</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.resolution} · {p.aspect_ratio} · {p.status})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label className="block text-slate-400 mb-1">Select Rendered Video / Clip</label>
              <select
                value={selectedAssetId}
                onChange={(e) => setSelectedAssetId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {videoAssets.length === 0 && <option value="">No video assets found</option>}
                {videoAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} ({a.duration_sec.toFixed(1)}s · {a.width}×{a.height})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-slate-400 mb-1">Export Title</label>
            <input
              type="text"
              value={exportTitle}
              onChange={(e) => setExportTitle(e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Resolution Quality</label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value as VideoQuality)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {QUALITY_OPTIONS.map((q) => (
                  <option key={q.value} value={q.value}>
                    {q.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Aspect Ratio (MP4)</label>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                {RATIO_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Scene Transitions</label>
              <select
                value={transition}
                onChange={(e) =>
                  setTransition(e.target.value as 'none' | 'fade' | 'dissolve' | 'wipeleft')
                }
                className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="dissolve">Smooth Dissolve</option>
                <option value="fade">Cinema Fade</option>
                <option value="wipeleft">Wipe Left</option>
                <option value="none">Direct Cut</option>
              </select>
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSubtitles}
                  onChange={(e) => setIncludeSubtitles(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>Burn-in Timed Subtitles</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <div className="flex justify-between text-slate-400 mb-1">
                <span>Voice Level</span>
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
                <span>Music Mix</span>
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

          <button
            type="button"
            disabled={isExporting}
            onClick={() => void handleExportMp4()}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white disabled:opacity-50"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>{isExporting ? exportStep || 'Rendering MP4...' : `Render ${quality} MP4 Master`}</span>
          </button>
        </div>

        {/* Preview & Recent Exports */}
        <div className="xl:col-span-7 space-y-5">
          {exportedAsset && verified ? (
            <div className="p-5 rounded-2xl bg-[#11131B] border border-emerald-500/30 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-emerald-300 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span className="font-mono-tabular">
                    Verified MP4: {verified.durationSec.toFixed(1)}s · {verified.width}×
                    {verified.height} · {(verified.sizeBytes / 1048576).toFixed(2)} MB
                  </span>
                </div>
                <a
                  href={assetUrl(exportedAsset.id, true)}
                  download
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" /> Download Final MP4
                </a>
              </div>
              <div className="rounded-xl overflow-hidden bg-black border border-white/[0.1] aspect-video">
                <video
                  key={exportedAsset.id}
                  src={assetUrl(exportedAsset.id)}
                  controls
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
          ) : (
            <div className="p-10 rounded-2xl bg-[#11131B] border border-dashed border-white/[0.1] text-center space-y-2">
              <Film className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm font-medium text-slate-300">
                Select resolution (480p – 4K) &amp; click Render MP4 Master
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Every exported file is verified via ffprobe for real video frames, synchronized dialogue/music audio, exact pixel dimensions, and non-zero file size.
              </p>
            </div>
          )}

          {/* Recent Verified Exports */}
          <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-3">
            <h3 className="font-display text-sm font-semibold text-white">
              Recent Mastered MP4 Exports ({recentExports.length})
            </h3>
            {recentExports.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No rendered MP4 exports yet.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06] text-xs">
                {recentExports.map((ex) => (
                  <div
                    key={ex.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{ex.title}</div>
                      <div className="text-slate-500 font-mono-tabular mt-0.5">
                        {ex.duration_sec.toFixed(1)}s · {ex.width}×{ex.height} ·{' '}
                        {(ex.size_bytes / 1048576).toFixed(2)} MB
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setExportedAsset(ex);
                          setVerified({
                            durationSec: ex.duration_sec,
                            sizeBytes: ex.size_bytes,
                            width: ex.width,
                            height: ex.height,
                          });
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200"
                      >
                        Preview
                      </button>
                      <a
                        href={assetUrl(ex.id, true)}
                        download
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
