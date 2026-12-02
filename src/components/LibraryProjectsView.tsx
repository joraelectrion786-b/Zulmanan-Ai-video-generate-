import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Edit3,
  Film,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiFetch, assetUrl, getStudioToken } from '../lib/api';
import {
  deleteDriveFile,
  initDriveAuth,
  listDriveFiles,
  signInGoogleDrive,
  signOutGoogleDrive,
  uploadBlobToDrive,
  type DriveFileItem,
} from '../lib/googleDrive';
import type {
  AIModelInfo,
  AspectRatio,
  HealthReport,
  SeriesDurationMode,
  SeriesWithItems,
  StudioAsset,
  StudioJob,
  StudioProject,
  StudioSettings,
  VideoGenerationMode,
  VideoQuality,
} from '../types';

interface LibraryProjectsViewProps {
  activeTab: 'projects' | 'library' | 'models' | 'settings';
  projects: StudioProject[];
  assets: StudioAsset[];
  jobs: StudioJob[];
  models: AIModelInfo[];
  settings: StudioSettings;
  onRefreshAll: () => void;
  onUpdateSettings: (next: Partial<StudioSettings>) => Promise<void>;
  onOpenProject: (project: StudioProject) => void;
  onOpenProjectInEditor: (project: StudioProject) => void;
  onOpenAssetInEditor: (assetId: string) => void;
}

function formatSecClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function LibraryProjectsView({
  activeTab,
  projects,
  assets,
  jobs,
  models,
  settings,
  onRefreshAll,
  onUpdateSettings,
  onOpenProject,
  onOpenProjectInEditor,
  onOpenAssetInEditor,
}: LibraryProjectsViewProps) {
  const [libraryFilter, setLibraryFilter] = useState<'all' | StudioAsset['kind']>('all');
  const [collectionMode, setCollectionMode] = useState<'mode-a' | 'mode-b'>('mode-a');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [previewAsset, setPreviewAsset] = useState<StudioAsset | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  // Create Project Form & Delete Confirmation Modal
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjTitle, setNewProjTitle] = useState('');
  const [newProjMode, setNewProjMode] = useState<VideoGenerationMode>('dialogue_video');
  const [newProjStyle, setNewProjStyle] = useState('Realistic Cinematic');
  const [newProjDurationSec, setNewProjDurationSec] = useState(60);
  const [creatingProject, setCreatingProject] = useState(false);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState<StudioProject | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);

  // Mode B Series Collection State
  const [seriesList, setSeriesList] = useState<SeriesWithItems[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSeriesDesc, setNewSeriesDesc] = useState('');
  const [newSeriesDurMode, setNewSeriesDurMode] = useState<SeriesDurationMode>('original');
  const [newSeriesCustomSec, setNewSeriesCustomSec] = useState(90);
  const [creatingSeries, setCreatingSeries] = useState(false);
  const [confirmDeleteSeries, setConfirmDeleteSeries] = useState<SeriesWithItems | null>(null);
  const [addAssetChoiceBySeries, setAddAssetChoiceBySeries] = useState<Record<string, string>>({});
  const [combineModeBySeries, setCombineModeBySeries] = useState<Record<string, SeriesDurationMode>>({});
  const [combineCustomSecBySeries, setCombineCustomSecBySeries] = useState<Record<string, number>>({});
  const [combineQualityBySeries, setCombineQualityBySeries] = useState<Record<string, VideoQuality>>({});
  const [combineRatioBySeries, setCombineRatioBySeries] = useState<Record<string, AspectRatio>>({});
  const [combiningSeriesId, setCombiningSeriesId] = useState<string | null>(null);
  const [seriesCombinedNotices, setSeriesCombinedNotices] = useState<Record<string, string>>({});

  // Google Drive State
  const [driveAuthed, setDriveAuthed] = useState(false);
  const [driveUserEmail, setDriveUserEmail] = useState('');
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveConfirmUpload, setDriveConfirmUpload] = useState<StudioAsset | null>(null);
  const [driveConfirmDelete, setDriveConfirmDelete] = useState<DriveFileItem | null>(null);

  // Health & Usage State
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [usageSummary, setUsageSummary] = useState<{
    totalCalls: number;
    totalEstimatedCostUsd: number;
    freeCalls: number;
    proCalls: number;
  } | null>(null);

  const loadSeries = useCallback(async () => {
    setSeriesLoading(true);
    try {
      const res = await apiFetch<{ series: SeriesWithItems[] }>('/api/series');
      setSeriesList(res.series || []);
    } catch {
      // ignore initial failure
    } finally {
      setSeriesLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsub = initDriveAuth(
      (user) => {
        setDriveAuthed(true);
        setDriveUserEmail(user.email || '');
      },
      () => {
        setDriveAuthed(false);
        setDriveUserEmail('');
      }
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    if (activeTab === 'library' || activeTab === 'settings') {
      void loadSeries();
    }
  }, [activeTab, loadSeries]);

  async function loadHealthAndUsage() {
    setHealthLoading(true);
    try {
      const [h, u] = await Promise.all([
        apiFetch<HealthReport>('/api/health'),
        apiFetch<{
          summary: {
            totalCalls: number;
            totalEstimatedCostUsd: number;
            freeCalls: number;
            proCalls: number;
          };
        }>('/api/usage'),
      ]);
      setHealth(h);
      setUsageSummary(u.summary);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load diagnostics.');
    } finally {
      setHealthLoading(false);
    }
  }

  useEffect(() => {
    if (activeTab === 'settings') {
      void loadHealthAndUsage();
    }
  }, [activeTab]);

  async function handleCreateProject() {
    if (!newProjTitle.trim()) {
      setErrorMsg('Enter a project title.');
      return;
    }
    setErrorMsg('');
    setCreatingProject(true);
    try {
      await apiFetch<{ project: StudioProject }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          title: newProjTitle.trim(),
          mode: newProjMode,
          style: newProjStyle,
          aspectRatio: settings.default_aspect_ratio || '16:9',
          resolution: settings.default_quality || '720p',
          targetDurationSec: Math.max(10, Number(newProjDurationSec) || 60),
          language: settings.default_narration_language || 'English',
        }),
      });
      setNewProjTitle('');
      setShowCreateProject(false);
      setNoticeMsg('Project created and persisted.');
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create project.');
    } finally {
      setCreatingProject(false);
    }
  }

  async function handleRenameProject(id: string) {
    if (!renameText.trim()) return;
    await apiFetch(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: renameText.trim() }),
    });
    setRenamingId(null);
    onRefreshAll();
  }

  async function executeDeleteProject() {
    if (!confirmDeleteProject) return;
    const targetId = confirmDeleteProject.id;
    setDeletingProjectId(targetId);
    setErrorMsg('');
    try {
      await apiFetch(`/api/projects/${targetId}`, { method: 'DELETE' });
      setConfirmDeleteProject(null);
      setNoticeMsg(`Deleted "${confirmDeleteProject.title}".`);
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete project.');
    } finally {
      setDeletingProjectId(null);
    }
  }

  async function handleDuplicateProject(id: string) {
    setErrorMsg('');
    try {
      await apiFetch(`/api/projects/${id}/duplicate`, { method: 'POST' });
      setNoticeMsg('Project duplicated.');
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to duplicate project.');
    }
  }

  async function handleExportProjectBundle(project: StudioProject) {
    setErrorMsg('');
    try {
      const token = getStudioToken();
      const resp = await fetch(`/api/projects/${project.id}/export`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        throw new Error('Failed to export project JSON bundle.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50) || 'project'}_bundle.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export bundle failed.');
    }
  }

  async function handleContinueGeneration(project: StudioProject, job?: StudioJob) {
    setErrorMsg('');
    if (job && (job.status === 'failed' || job.status === 'cancelled')) {
      try {
        await apiFetch(`/api/jobs/${job.id}/resume`, { method: 'POST' });
        onRefreshAll();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Resume failed.');
      }
    }
    onOpenProject(project);
  }

  async function handleCreateSeries() {
    if (!newSeriesTitle.trim()) {
      setErrorMsg('Enter a name for the new Video Series.');
      return;
    }
    setErrorMsg('');
    setCreatingSeries(true);
    try {
      const res = await apiFetch<{ series: { id: string; title: string } }>('/api/series', {
        method: 'POST',
        body: JSON.stringify({
          title: newSeriesTitle.trim(),
          description: newSeriesDesc.trim(),
          targetDurationMode: newSeriesDurMode,
          customDurationSec: newSeriesCustomSec,
        }),
      });
      setNewSeriesTitle('');
      setNewSeriesDesc('');
      setNoticeMsg(`Created series "${res.series.title}".`);
      await loadSeries();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create video series.');
    } finally {
      setCreatingSeries(false);
    }
  }

  async function executeDeleteSeries() {
    if (!confirmDeleteSeries) return;
    const id = confirmDeleteSeries.series.id;
    setErrorMsg('');
    try {
      await apiFetch(`/api/series/${id}`, { method: 'DELETE' });
      setConfirmDeleteSeries(null);
      if (settings.auto_series_id === id) {
        await onUpdateSettings({ auto_series_id: '' });
      }
      await loadSeries();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete series.');
    }
  }

  async function handleAddVideoToSeries(seriesId: string) {
    const playableAssets = assets.filter((a) => a.kind === 'export' || a.kind === 'video');
    const chosenAssetId = addAssetChoiceBySeries[seriesId] || playableAssets[0]?.id || '';
    if (!chosenAssetId) {
      setErrorMsg('Select a video to add to this series.');
      return;
    }
    setErrorMsg('');
    try {
      const assetObj = playableAssets.find((a) => a.id === chosenAssetId);
      await apiFetch(`/api/series/${seriesId}/items`, {
        method: 'POST',
        body: JSON.stringify({
          assetId: chosenAssetId,
          projectId: assetObj?.project_id || undefined,
        }),
      });
      await loadSeries();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add video to series.');
    }
  }

  async function handleRemoveSeriesItem(seriesId: string, itemId: string) {
    setErrorMsg('');
    try {
      await apiFetch(`/api/series/${seriesId}/items/${itemId}`, { method: 'DELETE' });
      await loadSeries();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove video from series.');
    }
  }

  async function handleCombineSeries(entry: SeriesWithItems) {
    const sid = entry.series.id;
    const durationMode = combineModeBySeries[sid] || entry.series.target_duration_mode || 'original';
    const customDurationSec =
      combineCustomSecBySeries[sid] ?? (entry.series.custom_duration_sec || 60);
    const quality = combineQualityBySeries[sid] || settings.default_quality || '720p';
    const aspectRatio = combineRatioBySeries[sid] || settings.default_aspect_ratio || '16:9';

    setErrorMsg('');
    setCombiningSeriesId(sid);
    try {
      const res = await apiFetch<{
        finalDurationSec: number;
        selectedScenesCount: number;
        dialogueBoundaryWarning?: string;
      }>(`/api/series/${sid}/combine`, {
        method: 'POST',
        body: JSON.stringify({
          durationMode,
          customDurationSec,
          aspectRatio,
          quality,
        }),
      });
      setSeriesCombinedNotices((prev) => ({
        ...prev,
        [sid]: res.dialogueBoundaryWarning
          ? `Combined MP4 ready (${res.finalDurationSec.toFixed(1)}s). ${res.dialogueBoundaryWarning}`
          : `Combined MP4 ready (${res.finalDurationSec.toFixed(1)}s across ${res.selectedScenesCount} clip(s)). Original videos preserved.`,
      }));
      onRefreshAll();
      await loadSeries();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to combine series MP4.');
    } finally {
      setCombiningSeriesId(null);
    }
  }

  async function handleRenameAsset(id: string) {
    if (!renameText.trim()) return;
    await apiFetch(`/api/assets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: renameText.trim() }),
    });
    setRenamingId(null);
    onRefreshAll();
  }

  async function handleDeleteAsset(id: string) {
    await apiFetch(`/api/assets/${id}`, { method: 'DELETE' });
    if (previewAsset?.id === id) setPreviewAsset(null);
    onRefreshAll();
  }

  async function handleDriveConnect() {
    setErrorMsg('');
    setDriveBusy(true);
    try {
      const res = await signInGoogleDrive();
      setDriveAuthed(true);
      setDriveUserEmail(res.user.email || '');
      const files = await listDriveFiles();
      setDriveFiles(files);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google Drive sign-in failed.');
    } finally {
      setDriveBusy(false);
    }
  }

  async function executeDriveUpload() {
    if (!driveConfirmUpload) return;
    const target = driveConfirmUpload;
    setDriveConfirmUpload(null);
    setDriveBusy(true);
    setErrorMsg('');
    try {
      const resp = await fetch(assetUrl(target.id));
      const blob = await resp.blob();
      await uploadBlobToDrive({
        blob,
        filename: target.filename || `${target.title}.mp4`,
        mimeType: target.mime_type,
      });
      const files = await listDriveFiles();
      setDriveFiles(files);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Drive upload failed.');
    } finally {
      setDriveBusy(false);
    }
  }

  async function executeDriveDelete() {
    if (!driveConfirmDelete) return;
    const target = driveConfirmDelete;
    setDriveConfirmDelete(null);
    setDriveBusy(true);
    setErrorMsg('');
    try {
      await deleteDriveFile(target.id);
      const files = await listDriveFiles();
      setDriveFiles(files);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Drive delete failed.');
    } finally {
      setDriveBusy(false);
    }
  }

  if (activeTab === 'projects') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold text-white">
            My Projects ({projects.length})
          </h2>
          <button
            type="button"
            onClick={() => setShowCreateProject((s) => !s)}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Create Project</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {showCreateProject && (
          <div className="p-5 rounded-2xl bg-[#11131B] border border-indigo-500/30 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end text-xs">
            <div className="lg:col-span-2">
              <label className="block text-slate-400 mb-1">Project Title</label>
              <input
                type="text"
                value={newProjTitle}
                onChange={(e) => setNewProjTitle(e.target.value)}
                placeholder="e.g., Sunset Valley Episode 1"
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Studio Mode</label>
              <select
                value={newProjMode}
                onChange={(e) => setNewProjMode(e.target.value as VideoGenerationMode)}
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="dialogue_video">AI Dialogue Video</option>
                <option value="auto_video">Auto Long Video</option>
                <option value="story_to_video">Story to Video</option>
                <option value="script_to_video">Script to Video</option>
                <option value="music_video">Music Video</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Target Duration (sec)</label>
              <input
                type="number"
                min={10}
                max={3600}
                step={10}
                value={newProjDurationSec}
                onChange={(e) => setNewProjDurationSec(Number(e.target.value) || 60)}
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={creatingProject}
                onClick={() => void handleCreateProject()}
                className="flex-1 min-h-[38px] px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
              >
                {creatingProject ? 'Creating...' : 'Save New'}
              </button>
              <button
                type="button"
                onClick={() => setShowCreateProject(false)}
                className="min-h-[38px] px-3 py-2 rounded-lg bg-white/[0.06] text-slate-300"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {projects.length === 0 ? (
          <div className="p-14 rounded-2xl bg-[#11131B] border border-white/[0.08] text-center space-y-2">
            <FolderOpen className="w-8 h-8 text-slate-600 mx-auto" />
            <div className="text-sm text-slate-300">No saved projects yet</div>
            <p className="text-xs text-slate-500">
              Click Create Project above or generate a film in Dialogue / Auto Video Studio.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {projects.map((p) => {
              const latestJob = jobs.find((j) => j.project_id === p.id);
              return (
                <div
                  key={p.id}
                  className="p-5 rounded-xl bg-[#11131B] border border-white/[0.08] flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    {renamingId === p.id ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="flex-1 px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.12] text-xs text-white"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRenameProject(p.id)}
                          className="px-2.5 py-1.5 rounded bg-indigo-600 text-xs text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <div className="font-display text-base font-semibold text-white truncate">
                        {p.title}
                      </div>
                    )}
                    <div className="text-xs text-slate-400">
                      {p.mode.replaceAll('_', ' ')} · {p.style} · {p.aspect_ratio} ·{' '}
                      {p.resolution} · <span className="font-mono-tabular">{p.target_duration_sec}s</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono-tabular">
                      Status:{' '}
                      {latestJob
                        ? `${latestJob.status} (${latestJob.completed_scenes}/${latestJob.total_scenes})`
                        : p.status}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => onOpenProject(p)}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> OPEN PROJECT
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenProjectInEditor(p)}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-slate-200 text-xs font-medium"
                    >
                      <Scissors className="w-3.5 h-3.5" /> EDIT PROJECT
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicateProject(p.id)}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs"
                    >
                      <Copy className="w-3.5 h-3.5" /> DUPLICATE
                    </button>
                    {latestJob &&
                      (latestJob.status === 'failed' ||
                        latestJob.status === 'cancelled' ||
                        latestJob.status === 'queued' ||
                        latestJob.status === 'processing') && (
                        <button
                          type="button"
                          onClick={() => void handleContinueGeneration(p, latestJob)}
                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-200 text-xs font-medium"
                        >
                          <Play className="w-3.5 h-3.5" /> CONTINUE
                        </button>
                      )}
                    {p.output_asset_id ? (
                      <a
                        href={assetUrl(p.output_asset_id, true)}
                        download
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                      >
                        <Download className="w-3.5 h-3.5" /> MP4
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenProjectInEditor(p)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs"
                      >
                        <Download className="w-3.5 h-3.5" /> EXPORT
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleExportProjectBundle(p)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 text-xs"
                      title="Export Project JSON"
                    >
                      <Download className="w-3.5 h-3.5" /> JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(p.id);
                        setRenameText(p.title);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 text-xs"
                      title="Rename project"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> RENAME
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteProject(p)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/[0.06] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 text-xs"
                      title="Delete project"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> DELETE
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Delete Project Confirmation Modal */}
        {confirmDeleteProject && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="w-full max-w-md p-6 rounded-2xl bg-[#131620] border border-white/[0.12] space-y-4">
              <h4 className="font-display text-base font-semibold text-white">
                Confirm Project Deletion
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed">
                Are you sure you want to permanently delete project{' '}
                <strong>{confirmDeleteProject.title}</strong>? Rendered media files in My Video Collection remain intact unless deleted separately.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteProject(null)}
                  className="px-4 py-2 rounded-lg bg-white/[0.06] text-slate-300 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingProjectId === confirmDeleteProject.id}
                  onClick={() => void executeDeleteProject()}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
                >
                  {deletingProjectId === confirmDeleteProject.id
                    ? 'Deleting...'
                    : 'Confirm Delete'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (activeTab === 'library') {
    const filtered =
      libraryFilter === 'all'
        ? assets
        : assets.filter((a) => a.kind === libraryFilter);
    const playableVideos = assets.filter((a) => a.kind === 'export' || a.kind === 'video');

    return (
      <div className="space-y-6">
        {/* Collection Header & Mode A / Mode B Switcher */}
        <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-base font-semibold text-white">
              <Layers className="w-4 h-4 text-indigo-400" />
              <span>My Video Collection</span>
            </div>
            <p className="text-xs text-slate-400">
              Mode A stores independent videos &amp; media files. Mode B automatically combines multiple generated videos into continuous long series without deleting originals.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#090A0F] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setCollectionMode('mode-a')}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap ${
                collectionMode === 'mode-a'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Mode A · Separate Projects ({assets.length})
            </button>
            <button
              type="button"
              onClick={() => setCollectionMode('mode-b')}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap ${
                collectionMode === 'mode-b'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Mode B · Video Series ({seriesList.length})
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {collectionMode === 'mode-b' ? (
          <div className="space-y-6">
            {/* Automatic Series Setting & Create New Series */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-display text-sm font-semibold text-white">
                    Create Long Video Series
                  </div>
                  <span className="text-slate-400">Chronological Non-Destructive Combiner</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Series Title</label>
                    <input
                      type="text"
                      value={newSeriesTitle}
                      onChange={(e) => setNewSeriesTitle(e.target.value)}
                      placeholder="e.g., Mountain Wisdom Anthology"
                      className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Default Final Duration</label>
                    <select
                      value={newSeriesDurMode}
                      onChange={(e) => setNewSeriesDurMode(e.target.value as SeriesDurationMode)}
                      className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                    >
                      <option value="original">Original Full Combined Duration</option>
                      <option value="1m">1 Minute (60s)</option>
                      <option value="2m">2 Minutes (120s)</option>
                      <option value="5m">5 Minutes (300s)</option>
                      <option value="10m">10 Minutes (600s)</option>
                      <option value="custom">Custom Duration...</option>
                    </select>
                  </div>
                </div>
                {newSeriesDurMode === 'custom' && (
                  <div>
                    <label className="block text-slate-400 mb-1">Custom Target Seconds</label>
                    <input
                      type="number"
                      min={10}
                      max={3600}
                      value={newSeriesCustomSec}
                      onChange={(e) => setNewSeriesCustomSec(Number(e.target.value) || 60)}
                      className="w-40 px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-slate-400 mb-1">Description (Optional)</label>
                  <input
                    type="text"
                    value={newSeriesDesc}
                    onChange={(e) => setNewSeriesDesc(e.target.value)}
                    placeholder="Combined multi-part dialogue film chapters..."
                    className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={creatingSeries}
                  onClick={() => void handleCreateSeries()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
                >
                  {creatingSeries ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>Create Series</span>
                </button>
              </div>

              <div className="lg:col-span-5 p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-3 text-xs">
                <div className="font-display text-sm font-semibold text-white">
                  Automatic Series Mode Default
                </div>
                <p className="text-slate-400 leading-relaxed">
                  When set to a Video Series, every new completed video in Dialogue, Auto Video, Create Video, or Music Video automatically appends in sequence and updates the combined series MP4.
                </p>
                <select
                  value={settings.auto_series_id || ''}
                  onChange={(e) => void onUpdateSettings({ auto_series_id: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  <option value="">Off · Mode A (Keep All Projects Independent)</option>
                  {seriesList.map((entry) => (
                    <option key={entry.series.id} value={entry.series.id}>
                      Auto-Append to: {entry.series.title} ({entry.items.length} clips)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {seriesLoading && seriesList.length === 0 ? (
              <div className="p-10 rounded-2xl bg-[#11131B] border border-white/[0.08] flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading video series...
              </div>
            ) : seriesList.length === 0 ? (
              <div className="p-12 rounded-2xl bg-[#11131B] border border-white/[0.08] text-center space-y-2">
                <Film className="w-8 h-8 text-slate-600 mx-auto" />
                <div className="text-sm text-slate-300">No Video Series created yet</div>
                <p className="text-xs text-slate-500">
                  Create a series above to combine separate 1m, 5m, or 10m films into a seamless continuous series MP4.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {seriesList.map((entry) => {
                  const s = entry.series;
                  const isAutoTarget = settings.auto_series_id === s.id;
                  const durMode =
                    combineModeBySeries[s.id] || s.target_duration_mode || 'original';
                  const customSec =
                    combineCustomSecBySeries[s.id] ?? (s.custom_duration_sec || 60);
                  const qual = combineQualityBySeries[s.id] || settings.default_quality || '720p';
                  const ratio =
                    combineRatioBySeries[s.id] || settings.default_aspect_ratio || '16:9';
                  const addChoice =
                    addAssetChoiceBySeries[s.id] || playableVideos[0]?.id || '';

                  return (
                    <div
                      key={s.id}
                      className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display text-base font-semibold text-white">
                              {s.title}
                            </h3>
                            <span className="font-mono-tabular text-slate-400">
                              {entry.items.length} clips · Total {formatSecClock(s.total_duration_sec)} (
                              {s.total_duration_sec.toFixed(1)}s)
                            </span>
                            {isAutoTarget && (
                              <span className="text-emerald-400 font-medium">
                                Auto-Append Active
                              </span>
                            )}
                          </div>
                          {s.description && (
                            <p className="text-slate-400">{s.description}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateSettings({
                                auto_series_id: isAutoTarget ? '' : s.id,
                              })
                            }
                            className={`px-3 py-1.5 rounded-lg border font-medium ${
                              isAutoTarget
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                : 'bg-white/[0.06] border-white/[0.08] text-slate-200 hover:bg-white/[0.12]'
                            }`}
                          >
                            {isAutoTarget ? 'Auto-Append On' : 'Set Auto-Append Target'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSeries(entry)}
                            className="p-2 rounded-lg bg-white/[0.05] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                            title="Delete series"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Chronological Clips List */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                        <div className="lg:col-span-6 space-y-3">
                          <div className="font-medium text-slate-300">
                            Chronological Episodes / Clips ({entry.items.length})
                          </div>
                          {entry.items.length === 0 ? (
                            <div className="p-4 rounded-xl bg-[#090A0F] border border-dashed border-white/[0.1] text-slate-500 text-center">
                              No videos in this series yet. Add a completed video below.
                            </div>
                          ) : (
                            <div className="divide-y divide-white/[0.06] rounded-xl bg-[#090A0F] border border-white/[0.06]">
                              {entry.items.map((it, idx) => (
                                <div
                                  key={it.id}
                                  className="p-3 flex items-center justify-between gap-2"
                                >
                                  <div className="min-w-0">
                                    <div className="text-slate-200 font-medium truncate">
                                      {idx + 1}. {it.asset_title || it.project_title}
                                    </div>
                                    <div className="text-[11px] text-slate-500 font-mono-tabular">
                                      {formatSecClock(it.duration_sec)} ({it.duration_sec.toFixed(1)}s)
                                      {it.project_title ? ` · Project: ${it.project_title}` : ''}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleRemoveSeriesItem(s.id, it.id)}
                                    className="p-1.5 rounded bg-white/[0.04] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 shrink-0"
                                    title="Remove from series (keeps original video)"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {playableVideos.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <select
                                value={addChoice}
                                onChange={(e) =>
                                  setAddAssetChoiceBySeries((prev) => ({
                                    ...prev,
                                    [s.id]: e.target.value,
                                  }))
                                }
                                className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                              >
                                {playableVideos.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.title} ({v.duration_sec.toFixed(1)}s)
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => void handleAddVideoToSeries(s.id)}
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium whitespace-nowrap"
                              >
                                <Plus className="w-3.5 h-3.5" /> Add Video
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Automatic Final Duration & Combine Controls + Player */}
                        <div className="lg:col-span-6 space-y-3 p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08]">
                          <div className="font-medium text-white">
                            Automatic Final Duration &amp; Series Combine
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">
                                Target Duration
                              </label>
                              <select
                                value={durMode}
                                onChange={(e) =>
                                  setCombineModeBySeries((prev) => ({
                                    ...prev,
                                    [s.id]: e.target.value as SeriesDurationMode,
                                  }))
                                }
                                className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                              >
                                <option value="original">Original ({formatSecClock(s.total_duration_sec)})</option>
                                <option value="1m">1 Minute</option>
                                <option value="2m">2 Minutes</option>
                                <option value="5m">5 Minutes</option>
                                <option value="10m">10 Minutes</option>
                                <option value="custom">Custom...</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">
                                Resolution
                              </label>
                              <select
                                value={qual}
                                onChange={(e) =>
                                  setCombineQualityBySeries((prev) => ({
                                    ...prev,
                                    [s.id]: e.target.value as VideoQuality,
                                  }))
                                }
                                className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                              >
                                <option value="480p">480p</option>
                                <option value="720p">720p HD</option>
                                <option value="1080p">1080p FHD</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">
                                Ratio
                              </label>
                              <select
                                value={ratio}
                                onChange={(e) =>
                                  setCombineRatioBySeries((prev) => ({
                                    ...prev,
                                    [s.id]: e.target.value as AspectRatio,
                                  }))
                                }
                                className="w-full px-2.5 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                              >
                                <option value="16:9">16:9</option>
                                <option value="9:16">9:16</option>
                                <option value="1:1">1:1</option>
                              </select>
                            </div>
                          </div>

                          {durMode === 'custom' && (
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">
                                Custom Target Seconds (10–3600)
                              </label>
                              <input
                                type="number"
                                min={10}
                                max={3600}
                                value={customSec}
                                onChange={(e) =>
                                  setCombineCustomSecBySeries((prev) => ({
                                    ...prev,
                                    [s.id]: Number(e.target.value) || 60,
                                  }))
                                }
                                className="w-36 px-2.5 py-1.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={combiningSeriesId === s.id || entry.items.length === 0}
                              onClick={() => void handleCombineSeries(entry)}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-45"
                            >
                              {combiningSeriesId === s.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {combiningSeriesId === s.id
                                  ? 'Combining Series...'
                                  : 'Combine Series MP4'}
                              </span>
                            </button>

                            {s.output_asset_id && (
                              <a
                                href={assetUrl(s.output_asset_id, true)}
                                download
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                              >
                                <Download className="w-3.5 h-3.5" /> Download Series MP4
                              </a>
                            )}
                          </div>

                          {seriesCombinedNotices[s.id] && (
                            <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200">
                              {seriesCombinedNotices[s.id]}
                            </div>
                          )}

                          {s.output_asset_id && (
                            <div className="rounded-xl overflow-hidden bg-black border border-white/[0.1] aspect-video">
                              <video
                                key={s.output_asset_id}
                                src={assetUrl(s.output_asset_id)}
                                controls
                                className="w-full h-full object-contain"
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {confirmDeleteSeries && (
              <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
                <div className="w-full max-w-md p-6 rounded-2xl bg-[#131620] border border-white/[0.12] space-y-4">
                  <h4 className="font-display text-base font-semibold text-white">
                    Confirm Series Deletion
                  </h4>
                  <p className="text-xs text-slate-300">
                    Delete Video Series <strong>{confirmDeleteSeries.series.title}</strong>? Original project videos remain preserved.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteSeries(null)}
                      className="px-4 py-2 rounded-lg bg-white/[0.06] text-slate-300 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void executeDeleteSeries()}
                      className="px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold"
                    >
                      Delete Series
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Google Drive Sync Bar */}
            <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                  <Cloud className="w-4 h-4 text-indigo-400" />
                  <span>Google Drive Studio Backup (Optional)</span>
                </div>
                <p className="text-xs text-slate-400">
                  {driveAuthed
                    ? `Connected as ${driveUserEmail || 'Google User'} · ${driveFiles.length} Drive files loaded`
                    : 'Sign in with Google to save exported MP4 videos and studio assets to your Google Drive.'}
                </p>
              </div>

              {!driveAuthed ? (
                <button
                  type="button"
                  disabled={driveBusy}
                  onClick={() => void handleDriveConnect()}
                  className="inline-flex items-center gap-2.5 px-4 py-2 rounded-lg bg-white text-slate-900 hover:bg-slate-100 text-xs font-medium shadow-xs"
                >
                  <svg className="w-4 h-4" viewBox="0 0 48 48">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  <span>{driveBusy ? 'Connecting...' : 'Sign in with Google'}</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setDriveBusy(true);
                      try {
                        setDriveFiles(await listDriveFiles());
                      } finally {
                        setDriveBusy(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-xs text-slate-200"
                  >
                    Refresh Drive
                  </button>
                  <button
                    type="button"
                    onClick={() => void signOutGoogleDrive()}
                    className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-xs text-slate-400 hover:text-white"
                  >
                    Sign Out
                  </button>
                </div>
              )}
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#11131B] border border-white/[0.08] w-fit">
              {(['all', 'export', 'video', 'image', 'audio', 'music'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setLibraryFilter(k)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium capitalize ${
                    libraryFilter === k
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {k === 'all' ? 'All Media' : `${k}s`}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl overflow-hidden bg-[#11131B] border border-white/[0.08] flex flex-col justify-between"
                >
                  <div className="aspect-video bg-black flex items-center justify-center overflow-hidden">
                    {a.kind === 'image' ? (
                      <img
                        src={assetUrl(a.id)}
                        alt={a.title}
                        className="w-full h-full object-cover"
                      />
                    ) : a.kind === 'video' || a.kind === 'export' ? (
                      <video
                        src={assetUrl(a.id)}
                        controls
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="w-full px-4">
                        <audio controls src={assetUrl(a.id)} className="w-full" />
                      </div>
                    )}
                  </div>

                  <div className="p-4 space-y-3">
                    {renamingId === a.id ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="flex-1 px-2.5 py-1 rounded bg-[#090A0F] border border-white/[0.12] text-xs text-white"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRenameAsset(a.id)}
                          className="px-2.5 py-1 rounded bg-indigo-600 text-xs text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <div>
                        <div className="text-sm font-medium text-white truncate">{a.title}</div>
                        <div className="text-[11px] text-slate-400 font-mono-tabular mt-0.5">
                          {a.kind} · {(a.size_bytes / 1048576).toFixed(2)} MB
                          {a.duration_sec > 0 ? ` · ${a.duration_sec.toFixed(1)}s` : ''}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={assetUrl(a.id, true)}
                        download
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </a>
                      {(a.kind === 'video' || a.kind === 'image' || a.kind === 'export') && (
                        <button
                          type="button"
                          onClick={() => onOpenAssetInEditor(a.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs"
                        >
                          <Scissors className="w-3.5 h-3.5" /> Edit
                        </button>
                      )}
                      {driveAuthed && (
                        <button
                          type="button"
                          onClick={() => setDriveConfirmUpload(a)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-indigo-300 text-xs"
                        >
                          <Cloud className="w-3.5 h-3.5" /> Save to Drive
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(a.id);
                          setRenameText(a.title);
                        }}
                        className="p-1.5 rounded-lg bg-white/[0.05] text-slate-400 hover:text-white"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAsset(a.id)}
                        className="p-1.5 rounded-lg bg-white/[0.05] text-slate-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {driveAuthed && driveFiles.length > 0 && (
              <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-3">
                <h3 className="font-display text-sm font-semibold text-white">
                  Google Drive Studio Files
                </h3>
                <div className="divide-y divide-white/[0.06]">
                  {driveFiles.map((df) => (
                    <div
                      key={df.id}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-200 font-medium truncate">{df.name}</div>
                        <div className="text-slate-500">{df.mimeType}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDriveConfirmDelete(df)}
                        className="px-2.5 py-1 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 shrink-0"
                      >
                        Delete from Drive
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Confirmation Dialogs for Google Drive Mutations */}
            {driveConfirmUpload && (
              <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
                <div className="w-full max-w-md p-6 rounded-2xl bg-[#131620] border border-white/[0.12] space-y-4">
                  <h4 className="font-display text-base font-semibold text-white">
                    Confirm Upload to Google Drive
                  </h4>
                  <p className="text-xs text-slate-300">
                    Upload <strong>{driveConfirmUpload.title}</strong> ({driveConfirmUpload.mime_type})
                    to your Google Drive?
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDriveConfirmUpload(null)}
                      className="px-4 py-2 rounded-lg bg-white/[0.06] text-slate-300 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void executeDriveUpload()}
                      className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium"
                    >
                      Confirm Upload
                    </button>
                  </div>
                </div>
              </div>
            )}

            {driveConfirmDelete && (
              <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
                <div className="w-full max-w-md p-6 rounded-2xl bg-[#131620] border border-white/[0.12] space-y-4">
                  <h4 className="font-display text-base font-semibold text-white">
                    Delete File from Google Drive?
                  </h4>
                  <p className="text-xs text-slate-300">
                    Are you sure you want to permanently delete{' '}
                    <strong>{driveConfirmDelete.name}</strong> from your Google Drive?
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDriveConfirmDelete(null)}
                      className="px-4 py-2 rounded-lg bg-white/[0.06] text-slate-300 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void executeDriveDelete()}
                      className="px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-medium"
                    >
                      Delete File
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (activeTab === 'models') {
    return (
      <div className="space-y-5">
        <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-1">
          <h2 className="font-display text-lg font-semibold text-white">
            Configured AI Models &amp; Provider Adapters
          </h2>
          <p className="text-xs text-slate-400">
            Capabilities, supported durations, resolutions, aspect ratios, tier
            requirements, and estimated unit costs.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {models.map((m) => (
            <div
              key={m.id}
              className="p-5 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-3 text-xs"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-display text-sm font-semibold text-white">
                    {m.name}
                  </div>
                  <div className="text-slate-400 mt-0.5">
                    {m.provider} · {m.category} ·{' '}
                    <span className="font-mono-tabular">{m.id}</span>
                  </div>
                </div>
                <span
                  className={`font-medium shrink-0 ${
                    m.available ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {m.available ? 'Available' : 'Unavailable'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-slate-300 pt-1">
                <div>
                  <span className="text-slate-500">Tier:</span>{' '}
                  {m.tier === 'free' ? 'Free Tier' : 'API Key'}
                </div>
                <div>
                  <span className="text-slate-500">Status:</span> {m.estimatedCostLabel}
                </div>
                <div>
                  <span className="text-slate-500">Resolutions:</span>{' '}
                  {m.supportedResolutions.length > 0
                    ? m.supportedResolutions.join(', ')
                    : 'N/A'}
                </div>
                <div>
                  <span className="text-slate-500">Ratios:</span>{' '}
                  {m.supportedAspectRatios.length > 0
                    ? m.supportedAspectRatios.join(', ')
                    : 'N/A'}
                </div>
              </div>
              <p className="text-slate-400 border-t border-white/[0.06] pt-2">
                {m.limitations}
              </p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Settings & Real System Health
  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      <div className="xl:col-span-6 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <h2 className="font-display text-base font-semibold text-white">
          Studio Preferences
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Interface Language</label>
            <select
              value={settings.ui_language}
              onChange={(e) =>
                void onUpdateSettings({ ui_language: e.target.value as 'en' | 'ur' })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              <option value="en">English</option>
              <option value="ur">اردو (Urdu)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Studio Theme</label>
            <select
              value={settings.theme}
              onChange={(e) =>
                void onUpdateSettings({
                  theme: e.target.value as 'cinema' | 'midnight',
                })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              <option value="cinema">Deep Cinema Charcoal</option>
              <option value="midnight">Midnight Slate</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Default Quality</label>
            <select
              value={settings.default_quality}
              onChange={(e) =>
                void onUpdateSettings({
                  default_quality: e.target.value as VideoQuality,
                })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              {(['480p', '720p', '1080p', '2K', '4K'] as VideoQuality[]).map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Default Aspect Ratio</label>
            <select
              value={settings.default_aspect_ratio}
              onChange={(e) =>
                void onUpdateSettings({
                  default_aspect_ratio: e.target.value as AspectRatio,
                })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              <option value="16:9">16:9 Landscape</option>
              <option value="9:16">9:16 Portrait</option>
              <option value="1:1">1:1 Square</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Default Narration Language
            </label>
            <select
              value={settings.default_narration_language}
              onChange={(e) =>
                void onUpdateSettings({ default_narration_language: e.target.value })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              <option value="en">English</option>
              <option value="ur">Urdu (اردو)</option>
              <option value="ar">Arabic (العربية)</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="fa">Persian (فارسی)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Collection Auto-Series (Mode B)
            </label>
            <select
              value={settings.auto_series_id || ''}
              onChange={(e) =>
                void onUpdateSettings({ auto_series_id: e.target.value })
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
            >
              <option value="">Off · Keep Projects Separate (Mode A)</option>
              {seriesList.map((entry) => (
                <option key={entry.series.id} value={entry.series.id}>
                  Auto-Append: {entry.series.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        {usageSummary && (
          <div className="pt-4 border-t border-white/[0.06] grid grid-cols-2 gap-3 text-xs font-mono-tabular">
            <div className="p-3 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-slate-500">Total Studio Calls</div>
              <div className="text-base font-semibold text-white mt-1">
                {usageSummary.totalCalls}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#090A0F] border border-white/[0.06]">
              <div className="text-slate-500">Free Video Tier</div>
              <div className="text-base font-semibold text-emerald-400 mt-1">
                Active (Online Free Only)
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Real System Health Diagnostics */}
      <div className="xl:col-span-6 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-white">
            Live System Health Diagnostics
          </h2>
          <button
            type="button"
            onClick={() => void loadHealthAndUsage()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${healthLoading ? 'animate-spin' : ''}`} />
            Run Checks
          </button>
        </div>

        {healthLoading && !health ? (
          <div className="py-12 flex items-center justify-center text-xs text-slate-400 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Running real server checks...
          </div>
        ) : health ? (
          <div className="space-y-3 text-xs">
            {[
              {
                label: 'Gemini API Connection',
                ok: health.gemini.connected,
                detail: health.gemini.connected
                  ? `${health.gemini.model} · ${health.gemini.latencyMs}ms latency`
                  : health.gemini.error || 'Not configured in Settings > Secrets',
              },
              {
                label: 'Free Online Video Provider (ZeroGPU)',
                ok: health.freeVideoProvider.available,
                detail: health.freeVideoProvider.message,
              },
              {
                label: 'Free Online Image Providers',
                ok: health.imageProvider.configured,
                detail: health.imageProvider.configured
                  ? `Active: ${health.imageProvider.models.join(', ')}`
                  : 'No free image provider reachable right now',
              },
              {
                label: 'FFmpeg Video Processing Engine',
                ok: health.videoProcessing.available,
                detail: health.videoProcessing.available
                  ? health.videoProcessing.version
                  : health.videoProcessing.error || 'FFmpeg missing',
              },
              {
                label: 'Persistent SQLite & Media Storage',
                ok: health.storage.ok,
                detail: `${(health.storage.usedBytes / 1048576).toFixed(2)} MB used · ${health.storage.projectCount} projects`,
              },
            ].map((row) => (
              <div
                key={row.label}
                className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] flex items-start justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-white">{row.label}</div>
                  <div className="text-slate-400">{row.detail}</div>
                </div>
                {row.ok ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400 shrink-0">
                    <CheckCircle2 className="w-4 h-4" /> Healthy
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-400 shrink-0">
                    <AlertCircle className="w-4 h-4" /> Attention
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
