import { useCallback, useEffect, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { CreateVideoView } from './components/CreateVideoView';
import { DialogueVideoView } from './components/DialogueVideoView';
import { ExportCenterView } from './components/ExportCenterView';
import { HomeView } from './components/HomeView';
import { ImageStudioView } from './components/ImageStudioView';
import { LibraryProjectsView } from './components/LibraryProjectsView';
import { MusicVideoView } from './components/MusicVideoView';
import { Sidebar } from './components/Sidebar';
import { StoryScriptView } from './components/StoryScriptView';
import { TopBar } from './components/TopBar';
import { VideoEditorView } from './components/VideoEditorView';
import { VoiceMusicView } from './components/VoiceMusicView';
import { apiFetch, setStudioToken } from './lib/api';
import type {
  AIModelInfo,
  CharacterProfile,
  LoadedProjectData,
  SectionId,
  StorySceneItem,
  StudioAsset,
  StudioJob,
  StudioProject,
  StudioSettings,
  VideoGenerationMode,
  VoiceProfile,
} from './types';

const DEFAULT_SETTINGS: StudioSettings = {
  owner_id: '',
  ui_language: 'en',
  theme: 'cinema',
  default_quality: '720p',
  default_aspect_ratio: '16:9',
  default_narration_language: 'en',
  tier_mode: 'free',
  updated_at: '',
};

const ACTIVE_SECTION_KEY = 'cinema_active_section';
const VALID_SECTIONS: SectionId[] = [
  'home',
  'dialogue',
  'create',
  'music-video',
  'images',
  'story',
  'script',
  'voice',
  'my-voice',
  'music',
  'editor',
  'projects',
  'library',
  'export-center',
  'models',
  'settings',
];

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeSection, setActiveSection] = useState<SectionId>(() => {
    try {
      const saved = window.localStorage.getItem(ACTIVE_SECTION_KEY) as SectionId | null;
      if (saved && VALID_SECTIONS.includes(saved)) return saved;
    } catch {
      // ignore
    }
    return 'home';
  });
  const [dialogueResetSignal, setDialogueResetSignal] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACTIVE_SECTION_KEY, activeSection);
    } catch {
      // ignore
    }
  }, [activeSection]);

  // Studio Global Data
  const [settings, setSettings] = useState<StudioSettings>(DEFAULT_SETTINGS);
  const [models, setModels] = useState<AIModelInfo[]>([]);
  const [styles, setStyles] = useState<string[]>([]);
  const [languages, setLanguages] = useState<
    Array<{ code: string; name: string; nativeName: string }>
  >([]);
  const [voices, setVoices] = useState<Array<{ id: string; label: string }>>([]);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);
  const [musicCategories, setMusicCategories] = useState<string[]>([
    'Cinematic',
    'Emotional',
    'Sad',
    'Happy',
    'Action',
    'Horror',
    'Documentary',
    'Peaceful',
    'Inspirational',
    'Islamic instrumental',
    'Nature ambience',
  ]);
  const [musicInstruments, setMusicInstruments] = useState<string[]>([
    'Orchestral',
    'Piano',
    'Strings',
    'Acoustic Guitar',
    'Oud & Ney Flute',
    'Ambient Pad',
    'Synth & Percussion',
  ]);
  const [musicIntensities, setMusicIntensities] = useState<string[]>([
    'Subtle',
    'Balanced',
    'Energetic',
  ]);
  const [assets, setAssets] = useState<StudioAsset[]>([]);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [jobs, setJobs] = useState<StudioJob[]>([]);
  const [characters, setCharacters] = useState<CharacterProfile[]>([]);

  // Cross-Studio Handoff & Loaded Project States
  const [videoMode, setVideoMode] = useState<VideoGenerationMode>('auto_video');
  const [handoffImageAssetId, setHandoffImageAssetId] = useState<string | null>(null);
  const [handoffScenes, setHandoffScenes] = useState<StorySceneItem[] | null>(null);
  const [handoffTitle, setHandoffTitle] = useState<string>('');
  const [handoffVoiceText, setHandoffVoiceText] = useState<string>('');
  const [handoffEditorAssetId, setHandoffEditorAssetId] = useState<string | null>(null);
  const [loadedDialogueProject, setLoadedDialogueProject] =
    useState<LoadedProjectData | null>(null);
  const [loadedEditorProject, setLoadedEditorProject] =
    useState<LoadedProjectData | null>(null);

  const refreshAssets = useCallback(async () => {
    const res = await apiFetch<{ assets: StudioAsset[] }>('/api/assets');
    setAssets(res.assets);
  }, []);

  const refreshProjects = useCallback(async () => {
    const res = await apiFetch<{ projects: StudioProject[] }>('/api/projects');
    setProjects(res.projects);
  }, []);

  const refreshJobs = useCallback(async () => {
    const res = await apiFetch<{ jobs: StudioJob[] }>('/api/jobs');
    setJobs(res.jobs);
  }, []);

  const refreshCharacters = useCallback(async () => {
    const res = await apiFetch<{ characters: CharacterProfile[] }>('/api/characters');
    setCharacters(res.characters);
  }, []);

  const refreshVoiceProfiles = useCallback(async () => {
    const res = await apiFetch<{ profiles: VoiceProfile[] }>('/api/voice-profiles');
    setVoiceProfiles(res.profiles);
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      refreshAssets(),
      refreshProjects(),
      refreshJobs(),
      refreshCharacters(),
      refreshVoiceProfiles(),
    ]);
  }, [
    refreshAssets,
    refreshProjects,
    refreshJobs,
    refreshCharacters,
    refreshVoiceProfiles,
  ]);

  useEffect(() => {
    async function bootstrap() {
      try {
        const session = await apiFetch<{ ownerId: string; token: string }>(
          '/api/session'
        );
        if (session.token) {
          setStudioToken(session.token);
        }
        const [modelsData, settingsData] = await Promise.all([
          apiFetch<{
            models: AIModelInfo[];
            styles: string[];
            languages: Array<{ code: string; name: string; nativeName: string }>;
            voices: Array<{ id: string; label: string }>;
            musicCategories?: string[];
            musicInstruments?: string[];
            musicIntensities?: string[];
          }>('/api/models'),
          apiFetch<StudioSettings>('/api/settings'),
        ]);
        setModels(modelsData.models);
        setStyles(modelsData.styles);
        setLanguages(modelsData.languages);
        setVoices(modelsData.voices);
        if (modelsData.musicCategories?.length) setMusicCategories(modelsData.musicCategories);
        if (modelsData.musicInstruments?.length) setMusicInstruments(modelsData.musicInstruments);
        if (modelsData.musicIntensities?.length) setMusicIntensities(modelsData.musicIntensities);
        setSettings(settingsData);
        await refreshAll();
      } catch (err) {
        console.error('Studio bootstrap error:', err);
      } finally {
        setReady(true);
      }
    }
    void bootstrap();
  }, [refreshAll]);

  async function handleUpdateSettings(patch: Partial<StudioSettings>) {
    const merged = { ...settings, ...patch };
    setSettings(merged);
    try {
      const updated = await apiFetch<StudioSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(merged),
      });
      setSettings(updated);
    } catch (err) {
      console.error('Failed to persist settings:', err);
    }
  }

  function handleAnimateImage(assetId: string) {
    setHandoffImageAssetId(assetId);
    setVideoMode('image_to_video');
    setActiveSection('create');
  }

  function handleSendStoryToVideo(
    title: string,
    scenes: StorySceneItem[],
    mode: 'story_to_video' | 'script_to_video'
  ) {
    setHandoffTitle(title);
    setHandoffScenes(scenes);
    setVideoMode(mode);
    setActiveSection('create');
  }

  async function handleOpenProject(project: StudioProject) {
    try {
      const data = await apiFetch<LoadedProjectData>(`/api/projects/${project.id}`);
      if (project.mode === 'dialogue_video') {
        setLoadedDialogueProject(data);
        setActiveSection('dialogue');
      } else {
        setLoadedEditorProject(data);
        if (project.output_asset_id) {
          setHandoffEditorAssetId(project.output_asset_id);
        }
        setActiveSection('editor');
      }
    } catch (err) {
      console.error('Failed to open project:', err);
    }
  }

  async function handleOpenProjectInEditor(projectOrId: StudioProject | string) {
    const id = typeof projectOrId === 'string' ? projectOrId : projectOrId.id;
    try {
      const data = await apiFetch<LoadedProjectData>(`/api/projects/${id}`);
      setLoadedEditorProject(data);
      if (data.project.output_asset_id) {
        setHandoffEditorAssetId(data.project.output_asset_id);
      }
      setActiveSection('editor');
    } catch (err) {
      console.error('Failed to open project in editor:', err);
    }
  }

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#090A0F] flex flex-col items-center justify-center gap-3 text-slate-300">
        <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
        <div className="text-sm font-medium">Loading AI Cinema Studio...</div>
      </div>
    );
  }

  const isRtl = settings.ui_language === 'ur';
  const bgClass =
    settings.theme === 'midnight' ? 'bg-[#070B14]' : 'bg-[#090A0F]';

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className={`min-h-screen ${bgClass} text-slate-100 flex`}
    >
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        language={settings.ui_language}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          activeSection={activeSection}
          language={settings.ui_language}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNewVideo={() => {
            setLoadedDialogueProject(null);
            setDialogueResetSignal((n) => n + 1);
            setActiveSection('dialogue');
          }}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-20 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {(() => {
            const resumableJob = jobs.find(
              (j) => j.status === 'processing' || j.status === 'queued' || j.status === 'failed'
            );
            if (!resumableJob) return null;
            const targetSec: SectionId =
              resumableJob.job_type === 'dialogue_video'
                ? 'dialogue'
                : resumableJob.job_type === 'music_video'
                  ? 'music-video'
                  : 'create';
            if (activeSection === targetSec) return null;
            return (
              <div className="mb-5 p-3.5 rounded-xl bg-indigo-500/12 border border-indigo-500/30 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-slate-200">
                  <span className="font-semibold text-white">
                    {resumableJob.status === 'failed'
                      ? 'Paused / Interrupted Production:'
                      : 'Active Production Running:'}
                  </span>{' '}
                  {resumableJob.project_title || resumableJob.job_type.replaceAll('_', ' ')} (
                  <span className="font-mono-tabular">
                    {resumableJob.completed_scenes}/{resumableJob.total_scenes} clips
                  </span>
                  )
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSection(targetSec)}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>
                    {resumableJob.status === 'failed' ? 'Open & Resume' : 'View Progress'}
                  </span>
                </button>
              </div>
            );
          })()}
          {activeSection === 'home' && (
            <HomeView
              projects={projects}
              jobs={jobs}
              assets={assets}
              onNavigate={setActiveSection}
              onLaunchMode={(m) => {
                if (m === 'dialogue_video') {
                  setActiveSection('dialogue');
                } else {
                  setVideoMode(m);
                  setActiveSection('create');
                }
              }}
              onOpenProjectInEditor={(p) => void handleOpenProject(p)}
            />
          )}

          {activeSection === 'dialogue' && (
            <DialogueVideoView
              styles={styles}
              languages={languages}
              voices={voices}
              voiceProfiles={voiceProfiles}
              musicCategories={musicCategories}
              musicInstruments={musicInstruments}
              musicIntensities={musicIntensities}
              assets={assets}
              characters={characters}
              loadedProject={loadedDialogueProject}
              newSessionSignal={dialogueResetSignal}
              onAssetsChanged={() => void refreshAssets()}
              onJobUpdated={() => {
                void refreshJobs();
                void refreshProjects();
              }}
              onProjectSaved={() => void refreshProjects()}
              onOpenProjectInEditor={(pid) => void handleOpenProjectInEditor(pid)}
            />
          )}

          {activeSection === 'create' && (
            <CreateVideoView
              mode={videoMode}
              onModeChange={setVideoMode}
              tierMode={settings.tier_mode}
              models={models}
              styles={styles}
              languages={languages}
              voices={voices}
              assets={assets}
              characters={characters}
              initialImageAssetId={handoffImageAssetId}
              initialScenes={handoffScenes}
              initialTitle={handoffTitle}
              onAssetsChanged={() => void refreshAssets()}
              onJobUpdated={() => {
                void refreshJobs();
                void refreshProjects();
              }}
              onOpenExportInEditor={(assetId) => {
                setHandoffEditorAssetId(assetId);
                setActiveSection('editor');
              }}
            />
          )}

          {activeSection === 'music-video' && (
            <MusicVideoView
              styles={styles}
              assets={assets}
              characters={characters}
              onAssetsChanged={() => void refreshAssets()}
              onJobUpdated={() => {
                void refreshJobs();
                void refreshProjects();
              }}
              onOpenExportInEditor={(assetId) => {
                setHandoffEditorAssetId(assetId);
                setActiveSection('editor');
              }}
            />
          )}

          {activeSection === 'images' && (
            <ImageStudioView
              tierMode={settings.tier_mode}
              assets={assets}
              characters={characters}
              onAssetsChanged={() => void refreshAssets()}
              onCharactersChanged={() => void refreshCharacters()}
              onAnimateImage={handleAnimateImage}
            />
          )}

          {(activeSection === 'story' || activeSection === 'script') && (
            <StoryScriptView
              activeTab={activeSection}
              tierMode={settings.tier_mode}
              styles={styles}
              languages={languages}
              characters={characters}
              onSendToVideoStudio={handleSendStoryToVideo}
              onSendNarrationToVoice={(txt) => {
                setHandoffVoiceText(txt);
                setActiveSection('voice');
              }}
            />
          )}

          {(activeSection === 'voice' ||
            activeSection === 'my-voice' ||
            activeSection === 'music') && (
            <VoiceMusicView
              activeTab={activeSection}
              tierMode={settings.tier_mode}
              languages={languages}
              voices={voices}
              voiceProfiles={voiceProfiles}
              musicCategories={musicCategories}
              musicInstruments={musicInstruments}
              musicIntensities={musicIntensities}
              assets={assets}
              initialVoiceText={handoffVoiceText}
              onAssetsChanged={() => void refreshAssets()}
              onVoiceProfilesChanged={() => void refreshVoiceProfiles()}
            />
          )}

          {activeSection === 'editor' && (
            <VideoEditorView
              assets={assets}
              initialAssetId={handoffEditorAssetId}
              loadedProject={loadedEditorProject}
              onAssetsChanged={() => void refreshAssets()}
              onProjectSaved={() => void refreshProjects()}
            />
          )}

          {activeSection === 'export-center' && (
            <ExportCenterView
              projects={projects}
              assets={assets}
              settings={settings}
              onAssetsChanged={() => void refreshAssets()}
              onProjectSaved={() => void refreshProjects()}
              onOpenProjectInEditor={(p) => void handleOpenProjectInEditor(p)}
            />
          )}

          {(activeSection === 'projects' ||
            activeSection === 'library' ||
            activeSection === 'models' ||
            activeSection === 'settings') && (
            <LibraryProjectsView
              activeTab={activeSection}
              projects={projects}
              assets={assets}
              jobs={jobs}
              models={models}
              settings={settings}
              onRefreshAll={() => void refreshAll()}
              onUpdateSettings={handleUpdateSettings}
              onOpenProject={(p) => void handleOpenProject(p)}
              onOpenProjectInEditor={(p) => void handleOpenProjectInEditor(p)}
              onOpenAssetInEditor={(assetId) => {
                setHandoffEditorAssetId(assetId);
                setActiveSection('editor');
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
