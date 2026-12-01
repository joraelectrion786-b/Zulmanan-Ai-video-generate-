import {
  ArrowRight,
  BookOpen,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Mic,
  Scissors,
  Sparkles,
  UserCheck,
  Video,
} from 'lucide-react';
import type {
  SectionId,
  StudioAsset,
  StudioJob,
  StudioProject,
  VideoGenerationMode,
} from '../types';

interface HomeViewProps {
  projects: StudioProject[];
  jobs: StudioJob[];
  assets: StudioAsset[];
  onNavigate: (section: SectionId) => void;
  onLaunchMode: (mode: VideoGenerationMode) => void;
  onOpenProjectInEditor: (project: StudioProject) => void;
}

const GENERATION_MODES: Array<{
  mode: VideoGenerationMode;
  title: string;
  desc: string;
  icon: typeof Film;
}> = [
  {
    mode: 'dialogue_video',
    title: 'Dialogue Cinema Studio (1–15m)',
    desc: 'Auto story, characters, multi-voice dialogue, timed subtitles, ducked music & MP4 export.',
    icon: MessageSquare,
  },
  {
    mode: 'auto_video',
    title: '1-Click Auto Video (1–15m)',
    desc: 'Enter one topic & duration (6–90 clips × 10s). Auto-writes story, visuals, voice, music & MP4.',
    icon: Sparkles,
  },
  {
    mode: 'music_video',
    title: 'Music Video Studio',
    desc: 'Upload MP3/WAV or generate free music · Real BPM/beat sync · Exports MP4 with verified audio.',
    icon: Clapperboard,
  },
  {
    mode: 'text_to_video',
    title: '10s Clip Studio',
    desc: 'Generate individual 10s free clips, preview, regenerate, and Quick or Cinematic merge to MP4.',
    icon: Film,
  },
  {
    mode: 'image_to_video',
    title: 'Image to Video',
    desc: 'Animate any realistic frame with smooth camera motion and intensity controls.',
    icon: ImageIcon,
  },
  {
    mode: 'story_to_video',
    title: 'Story to Video',
    desc: 'Turn an idea into a multi-scene story, review scene prompts, and build a combined MP4.',
    icon: BookOpen,
  },
  {
    mode: 'script_to_video',
    title: 'Script to Video',
    desc: 'Break down a screenplay into synchronized scenes, visuals, and voice narration.',
    icon: Layers,
  },
  {
    mode: 'audio_to_video',
    title: 'Audio to Video',
    desc: 'Transcribe speech, generate subtitles, and synchronize scenes to your audio track.',
    icon: Mic,
  },
  {
    mode: 'reference_to_video',
    title: 'Reference Video to Video',
    desc: 'Analyze pacing and structure of a reference video to craft an original production.',
    icon: Video,
  },
];

export function HomeView({
  projects,
  jobs,
  assets,
  onNavigate,
  onLaunchMode,
  onOpenProjectInEditor,
}: HomeViewProps) {
  const activeJobs = jobs.filter(
    (j) => j.status === 'processing' || j.status === 'queued'
  );
  const exportsCount = assets.filter((a) => a.kind === 'export').length;

  return (
    <div className="space-y-8">
      {/* Hero Production Showcase */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-between p-5 sm:p-8 rounded-2xl bg-[#11131B] border border-white/[0.08]">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>100% Free Studio</span>
              <span aria-hidden="true">·</span>
              <span>Multi-Character Dialogue &amp; Voice Sync</span>
              <span aria-hidden="true">·</span>
              <span>1–15 Min Auto Films (6–90 × 10s Clips)</span>
            </div>
            <h2 className="font-display text-2xl sm:text-4xl font-semibold tracking-tight text-white leading-tight">
              Cinematic dialogue films, personal voices, beat-synced music, and full MP4 editing.
            </h2>
            <p className="text-sm sm:text-base text-slate-400 max-w-2xl leading-relaxed">
              Enter a story topic to generate characters, multi-voice conversations, timed subtitles, sidechain-ducked background scores, and permanent editable projects saved across sessions.
            </p>
          </div>

          <div className="pt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('dialogue')}
              className="inline-flex items-center gap-2 min-h-[48px] px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <MessageSquare className="w-4 h-4" />
              <span>Dialogue Video Studio</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('my-voice')}
              className="inline-flex items-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-slate-100 text-sm font-medium transition-colors whitespace-nowrap"
            >
              <UserCheck className="w-4 h-4 text-indigo-400" />
              <span>MY VOICE</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('music-video')}
              className="inline-flex items-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-slate-200 text-sm font-medium transition-colors whitespace-nowrap"
            >
              <Clapperboard className="w-4 h-4" />
              <span>Music Video</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('editor')}
              className="inline-flex items-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-slate-200 text-sm font-medium transition-colors whitespace-nowrap"
            >
              <Scissors className="w-4 h-4" />
              <span>Editor</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 relative rounded-2xl overflow-hidden border border-white/[0.08] bg-[#11131B] min-h-[240px]">
          <img
            src="/src/assets/images/cinema_studio_hero_1795875738703.jpg"
            alt="AI Cinema Studio grading and editing suite"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
          <div className="absolute bottom-4 inset-x-5 flex items-center justify-between text-xs text-slate-200">
            <span>Projects: <strong className="font-mono-tabular">{projects.length}</strong></span>
            <span>Rendered Exports: <strong className="font-mono-tabular">{exportsCount}</strong></span>
            <span>Active Jobs: <strong className="font-mono-tabular">{activeJobs.length}</strong></span>
          </div>
        </div>
      </section>

      {/* Studio Production Workflows */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-white">
            Studio Production Workflows
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('create')}
            className="min-h-[44px] px-3 text-xs font-medium text-indigo-400 hover:text-indigo-300"
          >
            Open Studio Workspace
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {GENERATION_MODES.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => {
                  if (item.mode === 'dialogue_video') {
                    onNavigate('dialogue');
                  } else if (item.mode === 'music_video') {
                    onNavigate('music-video');
                  } else {
                    onLaunchMode(item.mode);
                  }
                }}
                className="text-start p-5 rounded-xl bg-[#11131B] hover:bg-[#161924] border border-white/[0.08] hover:border-indigo-500/40 transition-colors flex flex-col justify-between gap-4 min-h-[140px]"
              >
                <div className="space-y-2.5">
                  <div className="w-9 h-9 rounded-lg bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center text-indigo-300">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="font-display text-sm font-semibold text-white">
                    {item.title}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{item.desc}</p>
                </div>
                <span className="text-xs font-medium text-indigo-400 inline-flex items-center gap-1">
                  Open Studio <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Studio Visual Style Showcase */}
      <section className="space-y-4">
        <h3 className="font-display text-lg font-semibold text-white">
          Featured Realistic &amp; Stylized Directions
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              title: 'Realistic Cinematic (Default)',
              sub: '35mm Natural Lighting · True Skin & Wardrobe',
              img: '/src/assets/images/style_cinematic_film_1795875738372.jpg',
            },
            {
              title: 'Science Fiction',
              sub: 'Hard-Surface Orbital · Cool Cobalt',
              img: '/src/assets/images/style_scifi_world_1795875738677.jpg',
            },
            {
              title: 'Nature Documentary',
              sub: 'Leica Editorial · Natural Daylight',
              img: '/src/assets/images/style_nature_doc_1795875739331.jpg',
            },
          ].map((card) => (
            <div
              key={card.title}
              className="relative rounded-xl overflow-hidden border border-white/[0.08] bg-[#11131B] aspect-video"
            >
              <img
                src={card.img}
                alt={card.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
              <div className="absolute bottom-3.5 inset-x-4">
                <div className="font-display text-sm font-semibold text-white">
                  {card.title}
                </div>
                <div className="text-xs text-slate-300">{card.sub}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Active Jobs & Recent Projects */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-white">
              Background Render Queue
            </h3>
            <span className="text-xs text-slate-400 font-mono-tabular">
              {jobs.length} total jobs
            </span>
          </div>
          {jobs.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No video generation jobs started yet. Launch 1-Click Auto Video or Music Video above.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {jobs.slice(0, 5).map((job) => (
                <div
                  key={job.id}
                  className="py-3 flex items-center justify-between gap-4 text-xs"
                >
                  <div className="min-w-0">
                    <div className="text-slate-200 font-medium truncate">
                      {job.job_type.replaceAll('_', ' ')} · {job.provider_id}
                    </div>
                    <div className="text-slate-500 truncate mt-0.5">{job.current_step}</div>
                  </div>
                  <div className="text-end shrink-0 font-mono-tabular">
                    <div className="text-slate-200">
                      {job.completed_scenes}/{job.total_scenes} scenes
                    </div>
                    <div
                      className={
                        job.status === 'completed'
                          ? 'text-emerald-400'
                          : job.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-indigo-400'
                      }
                    >
                      {job.status}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-5 rounded-xl bg-[#11131B] border border-white/[0.08] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-white">
              Recent Studio Projects
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="min-h-[44px] px-2 text-xs text-indigo-400 hover:text-indigo-300"
            >
              View All
            </button>
          </div>
          {projects.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Saved projects will appear here across sessions.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {projects.slice(0, 5).map((p) => (
                <div
                  key={p.id}
                  className="py-3 flex items-center justify-between gap-4 text-xs"
                >
                  <div className="min-w-0">
                    <div className="text-slate-200 font-medium truncate">{p.title}</div>
                    <div className="text-slate-500 mt-0.5">
                      {p.style} · {p.aspect_ratio} · {p.resolution} · {p.target_duration_sec}s
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenProjectInEditor(p)}
                    className="min-h-[44px] px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
