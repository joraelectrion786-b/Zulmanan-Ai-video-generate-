import { useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Film,
  Loader2,
  Mic,
  Wand2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  CharacterProfile,
  StoryResult,
  StorySceneItem,
  TierMode,
} from '../types';

interface StoryScriptViewProps {
  activeTab: 'story' | 'script';
  tierMode: TierMode;
  styles: string[];
  languages: Array<{ code: string; name: string; nativeName: string }>;
  characters: CharacterProfile[];
  onSendToVideoStudio: (title: string, scenes: StorySceneItem[], mode: 'story_to_video' | 'script_to_video') => void;
  onSendNarrationToVoice: (text: string) => void;
}

export function StoryScriptView({
  activeTab,
  tierMode,
  styles,
  languages,
  characters,
  onSendToVideoStudio,
  onSendNarrationToVoice,
}: StoryScriptViewProps) {
  const [topic, setTopic] = useState('');
  const [rawScript, setRawScript] = useState('');
  const [language, setLanguage] = useState('English');
  const [genre, setGenre] = useState('Cinema Drama');
  const [targetMinutes, setTargetMinutes] = useState(1);
  const [storyStyle, setStoryStyle] = useState('Realistic Cinematic');
  const [sceneCount, setSceneCount] = useState(6);
  const [narrationStyle, setNarrationStyle] = useState('Documentary Storytelling');
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);

  const [result, setResult] = useState<StoryResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleGenerate() {
    setErrorMsg('');
    setIsLoading(true);
    try {
      const modelId = 'gemini-4-hydrogen';
      if (activeTab === 'story') {
        if (!topic.trim()) throw new Error('Enter a story topic first.');
        const data = await apiFetch<StoryResult>('/api/ai/story', {
          method: 'POST',
          body: JSON.stringify({
            topic,
            language,
            genre,
            targetDurationSec: targetMinutes * 60,
            style: storyStyle,
            sceneCount,
            narrationStyle,
            characterIds: selectedCharIds,
            modelId,
          }),
        });
        setResult(data);
      } else {
        if (!rawScript.trim()) throw new Error('Enter or paste a script draft first.');
        const data = await apiFetch<StoryResult>('/api/ai/script', {
          method: 'POST',
          body: JSON.stringify({
            rawScript,
            language,
            style: storyStyle,
            targetDurationSec: targetMinutes * 60,
            sceneCount,
            characterIds: selectedCharIds,
            modelId,
          }),
        });
        setResult(data);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      <div className="xl:col-span-5 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-indigo-400" />
          <h2 className="font-display text-base font-semibold text-white">
            {activeTab === 'story' ? 'AI Story Generator' : 'AI Script Breakdown Studio'}
          </h2>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {activeTab === 'story' ? (
          <div>
            <label className="block text-xs text-slate-400 mb-1">Story Topic / Idea</label>
            <textarea
              rows={4}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g., A young astronomer discovers an ancient observatory hidden in the Karakoram mountains..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white"
            />
          </div>
        ) : (
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Screenplay / Dialogue / Outline
            </label>
            <textarea
              rows={6}
              value={rawScript}
              onChange={(e) => setRawScript(e.target.value)}
              placeholder="Paste your screenplay or narration script to convert into scenes, visual prompts, and dialogue..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white"
            />
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Language</label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            >
              {languages.map((l) => (
                <option key={l.code} value={l.name}>
                  {l.name} ({l.nativeName})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Genre</label>
            <input
              type="text"
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Target Duration (1–15 min)
            </label>
            <select
              value={targetMinutes}
              onChange={(e) => {
                const mins = Number(e.target.value);
                setTargetMinutes(mins);
                setSceneCount(Math.min(90, mins * 6));
              }}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white font-mono-tabular"
            >
              {Array.from({ length: 15 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {m} {m === 1 ? 'minute' : 'minutes'} ({m * 6} clips × 10s)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Number of 10s Scenes (up to 90)
            </label>
            <input
              type="number"
              min={2}
              max={90}
              value={sceneCount}
              onChange={(e) =>
                setSceneCount(Math.max(2, Math.min(90, Number(e.target.value) || 6)))
              }
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white font-mono-tabular"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Story Style</label>
            <select
              value={storyStyle}
              onChange={(e) => setStoryStyle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            >
              {styles.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Narration Style</label>
            <input
              type="text"
              value={narrationStyle}
              onChange={(e) => setNarrationStyle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
            />
          </div>
        </div>

        {characters.length > 0 && (
          <div>
            <div className="text-xs text-slate-400 mb-1.5">Include Characters</div>
            <div className="flex flex-wrap gap-1.5">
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
                    className={`px-2.5 py-1 rounded-md text-xs border ${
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
          disabled={isLoading}
          onClick={() => void handleGenerate()}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50"
        >
          {isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Wand2 className="w-4 h-4" />
          )}
          <span>
            {isLoading
              ? 'Writing with Gemini...'
              : activeTab === 'story'
                ? 'Generate Story & Scenes'
                : 'Analyze & Build Script Scenes'}
          </span>
        </button>
      </div>

      {/* Editable Output */}
      <div className="xl:col-span-7 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-5">
        {!result ? (
          <div className="py-20 text-center space-y-2 border border-dashed border-white/[0.1] rounded-xl">
            <BookOpen className="w-8 h-8 text-slate-600 mx-auto" />
            <div className="text-sm text-slate-300">
              Your editable story, script, and scene prompts will appear here
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                type="text"
                value={result.title}
                onChange={(e) => setResult({ ...result, title: e.target.value })}
                className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] font-display text-base font-semibold text-white"
              />
              <button
                type="button"
                onClick={() =>
                  onSendToVideoStudio(
                    result.title,
                    result.scenes,
                    activeTab === 'story' ? 'story_to_video' : 'script_to_video'
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium shrink-0"
              >
                <Film className="w-4 h-4" /> Send to Video Studio
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Full Story</label>
                <textarea
                  rows={5}
                  value={result.fullStory}
                  onChange={(e) => setResult({ ...result, fullStory: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.08] text-xs text-slate-200 leading-relaxed"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Formatted Script
                </label>
                <textarea
                  rows={5}
                  value={result.fullScript}
                  onChange={(e) => setResult({ ...result, fullScript: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.08] text-xs text-slate-200 leading-relaxed"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Scene Breakdown ({result.scenes.length} Scenes)
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    onSendNarrationToVoice(
                      result.scenes.map((s) => s.narration).filter(Boolean).join('\n\n')
                    )
                  }
                  className="inline-flex items-center gap-1.5 text-xs text-indigo-400 hover:text-indigo-300"
                >
                  <Mic className="w-3.5 h-3.5" /> Send All Narration to Voice Studio
                </button>
              </div>

              <div className="space-y-3 max-h-[460px] overflow-y-auto pe-1">
                {result.scenes.map((s, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 font-medium text-white">
                      <span>
                        Scene {s.sceneIndex}: {s.title}
                      </span>
                      <span className="font-mono-tabular text-slate-400">
                        {s.durationSec}s · {s.cameraMotion}
                      </span>
                    </div>
                    <p className="text-slate-400">{s.sceneDescription}</p>
                    {s.dialogue && (
                      <div className="text-slate-300">
                        <strong className="text-slate-400">Dialogue:</strong> {s.dialogue}
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <span className="text-[11px] text-slate-500">Narration</span>
                        <textarea
                          rows={2}
                          value={s.narration}
                          onChange={(e) => {
                            const next = [...result.scenes];
                            next[idx] = { ...s, narration: e.target.value };
                            setResult({ ...result, scenes: next });
                          }}
                          className="w-full mt-1 px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.08] text-slate-200"
                        />
                      </div>
                      <div>
                        <span className="text-[11px] text-slate-500">
                          Image / Video Prompt
                        </span>
                        <textarea
                          rows={2}
                          value={s.videoPrompt}
                          onChange={(e) => {
                            const next = [...result.scenes];
                            next[idx] = { ...s, videoPrompt: e.target.value };
                            setResult({ ...result, scenes: next });
                          }}
                          className="w-full mt-1 px-2.5 py-1.5 rounded bg-[#090A0F] border border-white/[0.08] text-slate-200"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
