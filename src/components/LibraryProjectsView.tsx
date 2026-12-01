import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Edit3,
  FolderOpen,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
} from 'lucide-react';
import { apiFetch, assetUrl } from '../lib/api';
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
  StudioAsset,
  StudioJob,
  StudioProject,
  StudioSettings,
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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [previewAsset, setPreviewAsset] = useState<StudioAsset | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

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

  async function handleRenameProject(id: string) {
    if (!renameText.trim()) return;
    await apiFetch(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: renameText.trim() }),
    });
    setRenamingId(null);
    onRefreshAll();
  }

  async function handleDeleteProject(id: string) {
    await apiFetch(`/api/projects/${id}`, { method: 'DELETE' });
    onRefreshAll();
  }

  async function handleDuplicateProject(id: string) {
    setErrorMsg('');
    try {
      await apiFetch(`/api/projects/${id}/duplicate`, { method: 'POST' });
      onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to duplicate project.');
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
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-white">
            My Projects ({projects.length})
          </h2>
        </div>

        {projects.length === 0 ? (
          <div className="p-14 rounded-2xl bg-[#11131B] border border-white/[0.08] text-center space-y-2">
            <FolderOpen className="w-8 h-8 text-slate-600 mx-auto" />
            <div className="text-sm text-slate-300">No saved projects yet</div>
            <p className="text-xs text-slate-500">
              Projects created in Create Video or Video Editor are persisted here.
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
                      {p.resolution}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono-tabular">
                      Status: {latestJob ? `${latestJob.status} (${latestJob.completed_scenes}/${latestJob.total_scenes})` : p.status}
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
                      <Copy className="w-3.5 h-3.5" /> DUPLICATE PROJECT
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
                          <Play className="w-3.5 h-3.5" /> CONTINUE GENERATION
                        </button>
                      )}
                    {p.output_asset_id ? (
                      <a
                        href={assetUrl(p.output_asset_id, true)}
                        download
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                      >
                        <Download className="w-3.5 h-3.5" /> EXPORT VIDEO
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenProjectInEditor(p)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs"
                      >
                        <Download className="w-3.5 h-3.5" /> EXPORT VIDEO
                      </button>
                    )}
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
                      onClick={() => void handleDeleteProject(p.id)}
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
      </div>
    );
  }

  if (activeTab === 'library') {
    const filtered =
      libraryFilter === 'all'
        ? assets
        : assets.filter((a) => a.kind === libraryFilter);

    return (
      <div className="space-y-6">
        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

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
      </div>
    );
  }

  if (activeTab === 'models') {
    return (
      <div className="space-y-5">
        <div className="p-5 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-1">
          <h2 className="font-display text-lg font-semibold text-white">
            Configured AI Models & Provider Adapters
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
