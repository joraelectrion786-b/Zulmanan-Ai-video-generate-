import { GoogleGenAI, Type } from '@google/genai';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { TEMP_DIR } from './config.ts';

const execFileAsync = promisify(execFile);

export function hasGeminiApiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 10 && key !== 'MY_GEMINI_API_KEY');
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getGeminiBetaClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isModelOrMethodNotFoundError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('unknown name') ||
    msg.includes('is not supported')
  );
}

function ensureWavBuffer(buf: Buffer, mimeType?: string): { wavBuffer: Buffer; mimeType: string } {
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    return { wavBuffer: buf, mimeType: 'audio/wav' };
  }
  const rateMatch = mimeType?.match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = buf.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return { wavBuffer: Buffer.concat([header, buf]), mimeType: 'audio/wav' };
}

export async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isTransient =
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('timeout') ||
        msg.includes('fetch failed') ||
        msg.includes('econnreset');
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 1500 * attempt + Math.floor(Math.random() * 600);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

let hydrogenCooldownUntilMs = 0;

export async function withGeminiTextModelFallback<T>(
  run: (modelId: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite' | 'gemini-2.5-flash') => Promise<T>
): Promise<T> {
  const candidates: Array<'gemini-4-hydrogen' | 'gemini-3.1-flash-lite' | 'gemini-2.5-flash'> =
    Date.now() < hydrogenCooldownUntilMs
      ? ['gemini-3.1-flash-lite', 'gemini-2.5-flash']
      : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      return await withGeminiRetry(() => run(candidate), candidate === 'gemini-4-hydrogen' ? 2 : 3);
    } catch (err) {
      lastErr = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isQuota =
        msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota');
      const isTransientOrNotFound =
        isQuota ||
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('404') ||
        msg.includes('not found');
      if (!isTransientOrNotFound || i === candidates.length - 1) {
        throw err;
      }
      if (isQuota && candidate === 'gemini-4-hydrogen') {
        hydrogenCooldownUntilMs = Date.now() + 10 * 60 * 1000;
      }
    }
  }
  throw lastErr;
}

export interface ClassifiedApiError {
  status: number;
  code: string;
  message: string;
  requiresPaidKey: boolean;
}

export function classifyGeminiError(err: unknown): ClassifiedApiError {
  const raw = err instanceof Error ? err.message : String(err);
  let readable = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: number; status?: string } };
    if (parsed?.error?.message) {
      readable = parsed.error.message;
    }
  } catch {
    // Not a JSON error string
  }

  const lower = raw.toLowerCase();

  if (lower.includes('no source image attached')) {
    return {
      status: 400,
      code: 'MISSING_SOURCE_IMAGE',
      message: readable,
      requiresPaidKey: false,
    };
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('not configured')
  ) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message:
        'Gemini API key is missing or invalid. Please verify GEMINI_API_KEY in Settings > Secrets.',
      requiresPaidKey: false,
    };
  }
  if (lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message:
        'Permission denied by Gemini API. Check your API key permissions in Settings > Secrets.',
      requiresPaidKey: true,
    };
  }
  if (
    lower.includes('resource_exhausted') ||
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('billing')
  ) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: `Quota or rate limit reached for this model (${readable}). Please retry shortly or switch to Free Mode.`,
      requiresPaidKey: true,
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: `Requested AI model or resource was not found: ${readable}`,
      requiresPaidKey: false,
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: `Gemini model temporarily busy (${readable}). Please retry in a few seconds.`,
      requiresPaidKey: false,
    };
  }
  return {
    status: 502,
    code: 'AI_PROVIDER_ERROR',
    message: readable || 'Upstream AI provider error.',
    requiresPaidKey: false,
  };
}

export interface StorySceneItem {
  sceneIndex: number;
  title: string;
  durationSec: number;
  sceneDescription: string;
  dialogue: string;
  narration: string;
  sceneMood?: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMotion: string;
}

export interface StoryGenerationResult {
  title: string;
  logline: string;
  fullStory: string;
  fullScript: string;
  scenes: StorySceneItem[];
}

export async function generateStoryAndScenes(params: {
  topic: string;
  language: string;
  genre: string;
  targetDurationSec: number;
  style: string;
  sceneCount: number;
  narrationStyle: string;
  characterNotes?: string;
  modelId?: string;
}): Promise<StoryGenerationResult> {
  const ai = getGeminiClient();
  const clampedScenes = Math.max(1, Math.min(360, Math.round(params.sceneCount)));
  const avgDuration = Math.max(
    4,
    Math.min(10, Math.round(params.targetDurationSec / clampedScenes) || 10)
  );

  const sceneItemSchema = {
    type: Type.OBJECT,
    properties: {
      sceneIndex: { type: Type.INTEGER },
      title: { type: Type.STRING },
      durationSec: { type: Type.NUMBER },
      sceneDescription: { type: Type.STRING },
      dialogue: { type: Type.STRING },
      narration: { type: Type.STRING },
      sceneMood: { type: Type.STRING },
      imagePrompt: { type: Type.STRING },
      videoPrompt: { type: Type.STRING },
      cameraMotion: { type: Type.STRING },
    },
    required: [
      'sceneIndex',
      'title',
      'durationSec',
      'sceneDescription',
      'dialogue',
      'narration',
      'imagePrompt',
      'videoPrompt',
      'cameraMotion',
    ],
  };

  if (clampedScenes <= 20) {
    const response = await withGeminiTextModelFallback((activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: `Create a complete production package for an AI cinema video.
Topic: ${params.topic}
Language for story, script, and narration: ${params.language}
Genre: ${params.genre}
Visual Style: ${params.style}
Narration Style: ${params.narrationStyle}
Target Total Duration: ${params.targetDurationSec} seconds across exactly ${clampedScenes} scenes (exact ${avgDuration}s per scene, max 10s per clip).
${params.characterNotes ? `Consistent Characters (keep exact appearance, wardrobe, hair, age, props, and visual continuity across every scene):\n${params.characterNotes}` : ''}

Requirements:
1. Write a compelling Story Title, Logline, Full Story, and Formatted Full Script.
2. Break the story into exactly ${clampedScenes} sequential scenes (each ${avgDuration}s, max 10s per clip).
3. For each scene, provide detailed English Image Prompts and Video Motion Prompts preserving consistent characters, clothing, lighting, natural realistic composition (unless stylized), and ${params.style} style, while keeping story/dialogue/narration in ${params.language}.
4. Keep cameraMotion one of: zoom_in, zoom_out, pan_left, pan_right, tilt_up.`,
        config: {
          systemInstruction:
            'You are an award-winning film director and screenwriter. Produce tightly structured, filmable scene breakdowns with strict visual and character continuity.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              logline: { type: Type.STRING },
              fullStory: { type: Type.STRING },
              fullScript: { type: Type.STRING },
              scenes: { type: Type.ARRAY, items: sceneItemSchema },
            },
            required: ['title', 'logline', 'fullStory', 'fullScript', 'scenes'],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? '{}').trim()) as StoryGenerationResult;
    parsed.scenes = (parsed.scenes || []).slice(0, clampedScenes).map((s, idx) => ({
      ...s,
      sceneIndex: idx + 1,
      durationSec: Math.min(10, Math.max(4, Math.round(Number(s.durationSec) || avgDuration))),
    }));
    return parsed;
  }

  // Batched generation for long-form 21-90 scene (3-15 minute) productions
  const outlineResp = await withGeminiTextModelFallback((activeModel) =>
    ai.models.generateContent({
      model: activeModel,
      contents: `Create the master story outline and visual continuity bible for a ${Math.round(params.targetDurationSec / 60)}-minute (${clampedScenes} × ${avgDuration}s scenes) film.
Topic: ${params.topic}
Language: ${params.language}
Genre: ${params.genre}
Visual Style: ${params.style}
Narration Style: ${params.narrationStyle}
${params.characterNotes ? `User Character Profiles:\n${params.characterNotes}` : ''}

Return a Title, Logline, Full Story, Formatted Full Script overview, and a strict Character & Environment Continuity Bible describing exact clothing, face, hair, colors, and primary settings.`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            logline: { type: Type.STRING },
            fullStory: { type: Type.STRING },
            fullScript: { type: Type.STRING },
            continuityBible: { type: Type.STRING },
          },
          required: ['title', 'logline', 'fullStory', 'fullScript', 'continuityBible'],
        },
      },
    })
  );

  const outline = JSON.parse((outlineResp.text ?? '{}').trim()) as StoryGenerationResult & {
    continuityBible: string;
  };

  const allScenes: StorySceneItem[] = [];
  const batchSize = 18;
  for (let start = 1; start <= clampedScenes; start += batchSize) {
    const end = Math.min(clampedScenes, start + batchSize - 1);
    const count = end - start + 1;
    const prevSummary =
      allScenes.length > 0
        ? `Previous scene (${allScenes[allScenes.length - 1].sceneIndex}): ${allScenes[allScenes.length - 1].sceneDescription}`
        : 'Opening sequence of the film.';

    const batchResp = await withGeminiTextModelFallback((activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: `Generate scenes ${start} through ${end} (exactly ${count} scenes) of "${outline.title}" (total ${clampedScenes} scenes, ${avgDuration}s per scene).
Story Summary: ${outline.fullStory.slice(0, 1400)}
Continuity Bible (MUST preserve character wardrobe, appearance, environment, and ${params.style} style in EVERY imagePrompt and videoPrompt):
${outline.continuityBible}
${params.characterNotes ? `Character Profiles:\n${params.characterNotes}` : ''}
${prevSummary}

Keep story/dialogue/narration in ${params.language} and visual prompts in English. Set durationSec = ${avgDuration} for every scene.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scenes: { type: Type.ARRAY, items: sceneItemSchema },
            },
            required: ['scenes'],
          },
        },
      })
    );

    const batchParsed = JSON.parse((batchResp.text ?? '{}').trim()) as {
      scenes?: StorySceneItem[];
    };
    const batchItems = (batchParsed.scenes || []).slice(0, count);
    for (let i = 0; i < count; i++) {
      const idx = start + i;
      const item = batchItems[i] || batchItems[batchItems.length - 1] || allScenes[allScenes.length - 1];
      allScenes.push({
        ...(item || {
          sceneIndex: idx,
          title: `Scene ${idx}`,
          durationSec: avgDuration,
          sceneDescription: outline.logline || params.topic,
          dialogue: '',
          narration: outline.logline || params.topic,
          imagePrompt: `${params.topic}, ${params.style} cinematic scene ${idx}`,
          videoPrompt: `${params.topic}, smooth camera motion`,
          cameraMotion: ['zoom_in', 'pan_right', 'zoom_out', 'pan_left', 'tilt_up'][idx % 5],
        }),
        sceneIndex: idx,
        durationSec: avgDuration,
      });
    }
  }

  return {
    title: outline.title || params.topic.slice(0, 60),
    logline: outline.logline || '',
    fullStory: outline.fullStory || '',
    fullScript: outline.fullScript || '',
    scenes: allScenes.slice(0, clampedScenes),
  };
}

export async function generateScriptBreakdown(params: {
  rawScript: string;
  language: string;
  style: string;
  targetDurationSec: number;
  sceneCount?: number;
  characterNotes?: string;
  modelId?: string;
}): Promise<StoryGenerationResult> {
  const ai = getGeminiClient();
  const model = 'gemini-4-hydrogen';
  const sceneHint = params.sceneCount
    ? `Divide into approximately ${params.sceneCount} scenes.`
    : `Divide into natural scenes fitting ${params.targetDurationSec} seconds total.`;

  const response = await withGeminiTextModelFallback((activeModel) =>
    ai.models.generateContent({
      model: activeModel,
      contents: `Analyze and convert this script/outline into a structured production storyboard.
Script Input:
${params.rawScript}

Target Language: ${params.language}
Visual Style: ${params.style}
Target Total Duration: ${params.targetDurationSec} seconds.
${sceneHint}
${params.characterNotes ? `Consistent Characters:\n${params.characterNotes}` : ''}`,
      config: {
        systemInstruction:
          'You are a script supervisor and storyboard director. Convert scripts into synchronized scenes with narration, dialogue, image prompts, and video prompts.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            logline: { type: Type.STRING },
            fullStory: { type: Type.STRING },
            fullScript: { type: Type.STRING },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sceneIndex: { type: Type.INTEGER },
                  title: { type: Type.STRING },
                  durationSec: { type: Type.NUMBER },
                  sceneDescription: { type: Type.STRING },
                  dialogue: { type: Type.STRING },
                  narration: { type: Type.STRING },
                  imagePrompt: { type: Type.STRING },
                  videoPrompt: { type: Type.STRING },
                  cameraMotion: { type: Type.STRING },
                },
                required: [
                  'sceneIndex',
                  'title',
                  'durationSec',
                  'sceneDescription',
                  'dialogue',
                  'narration',
                  'imagePrompt',
                  'videoPrompt',
                  'cameraMotion',
                ],
              },
            },
          },
          required: ['title', 'logline', 'fullStory', 'fullScript', 'scenes'],
        },
      },
    })
  );

  const text = (response.text ?? '{}').trim();
  return JSON.parse(text) as StoryGenerationResult;
}

export async function generateMusicVideoScenes(params: {
  musicDescription: string;
  style: string;
  durationSec: number;
  sceneCount: number;
  bpm: number;
  beatTimestamps: number[];
  characterNotes?: string;
}): Promise<{
  title: string;
  concept: string;
  scenes: StorySceneItem[];
}> {
  const ai = getGeminiClient();
  const clampedScenes = Math.max(1, Math.min(90, Math.round(params.sceneCount)));
  const clipDur = Math.max(
    4,
    Math.min(10, Math.round(params.durationSec / clampedScenes) || 10)
  );

  const sceneItemSchema = {
    type: Type.OBJECT,
    properties: {
      sceneIndex: { type: Type.INTEGER },
      title: { type: Type.STRING },
      durationSec: { type: Type.NUMBER },
      sceneDescription: { type: Type.STRING },
      dialogue: { type: Type.STRING },
      narration: { type: Type.STRING },
      imagePrompt: { type: Type.STRING },
      videoPrompt: { type: Type.STRING },
      cameraMotion: { type: Type.STRING },
    },
    required: [
      'sceneIndex',
      'title',
      'durationSec',
      'sceneDescription',
      'dialogue',
      'narration',
      'imagePrompt',
      'videoPrompt',
      'cameraMotion',
    ],
  };

  // Sample up to 32 representative beat timestamps for prompt pacing guidance
  const sampledBeats = params.beatTimestamps.slice(0, 32).map((b) => b.toFixed(1));
  const allScenes: StorySceneItem[] = [];
  let title = params.musicDescription.slice(0, 60) || 'Music Video Production';
  let concept = '';

  const batchSize = 18;
  for (let start = 1; start <= clampedScenes; start += batchSize) {
    const end = Math.min(clampedScenes, start + batchSize - 1);
    const count = end - start + 1;
    const windowStartSec = (start - 1) * clipDur;
    const windowEndSec = end * clipDur;

    const resp = await withGeminiTextModelFallback((activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: `Design scenes ${start} to ${end} (exactly ${count} scenes, ${clipDur}s each) for a visually cohesive ${params.style} MUSIC VIDEO.
Music Concept / Vibe: ${params.musicDescription || 'Emotional cinematic music video'}
Detected Tempo: ${params.bpm} BPM
Sample Beat Peaks (seconds): ${sampledBeats.join(', ') || 'steady rhythm'}
Time Segment: ${windowStartSec}s to ${windowEndSec}s out of ${params.durationSec}s total.
${params.characterNotes ? `Lead Performer / Character Continuity (keep exact face, outfit, hair, props):\n${params.characterNotes}` : ''}

Requirements:
1. Build a continuous visual narrative synchronized to musical energy (intro -> build -> chorus peak -> bridge -> finale).
2. Write rich, photorealistic/cinematic English imagePrompt and videoPrompt for every scene with smooth camera moves (zoom_in, zoom_out, pan_left, pan_right, tilt_up).
3. Leave narration and dialogue empty strings since this is a music video.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              concept: { type: Type.STRING },
              scenes: { type: Type.ARRAY, items: sceneItemSchema },
            },
            required: ['title', 'concept', 'scenes'],
          },
        },
      })
    );

    const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
      title?: string;
      concept?: string;
      scenes?: StorySceneItem[];
    };
    if (start === 1) {
      if (parsed.title) title = parsed.title;
      if (parsed.concept) concept = parsed.concept;
    }
    const items = (parsed.scenes || []).slice(0, count);
    for (let i = 0; i < items.length; i++) {
      allScenes.push({
        ...items[i],
        sceneIndex: start + i,
        durationSec: clipDur,
        dialogue: '',
        narration: '',
      });
    }
  }

  return {
    title,
    concept,
    scenes: allScenes.slice(0, clampedScenes),
  };
}

export interface AudioSceneAnalysis {
  transcript: string;
  detectedLanguage: string;
  subtitles: Array<{ startSec: number; endSec: number; text: string }>;
  scenes: StorySceneItem[];
}

export async function transcribeAudioWithGemini(params: {
  audioBuffer: Buffer;
  mimeType: string;
  prompt?: string;
}): Promise<string> {
  const base64Audio = params.audioBuffer.toString('base64');
  const textPrompt =
    params.prompt || 'Transcribe all speech accurately with speaker cues and rough segment pauses.';

  const ai = getGeminiClient();
  try {
    const resp = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            { inlineData: { mimeType: params.mimeType, data: base64Audio } },
            { text: textPrompt },
          ],
        },
      })
    );
    return (resp.text ?? '').trim();
  } catch (err) {
    if (!isModelOrMethodNotFoundError(err)) {
      throw err;
    }
  }

  try {
    const betaAi = getGeminiBetaClient();
    const interaction = await withGeminiRetry(() =>
      betaAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          { type: 'audio', data: base64Audio, mime_type: params.mimeType },
          { type: 'text', text: textPrompt },
        ],
      })
    );
    if (interaction.output_text) return interaction.output_text.trim();
  } catch (err) {
    if (!isModelOrMethodNotFoundError(err)) {
      throw err;
    }
  }

  const fallbackResp = await withGeminiTextModelFallback((activeModel) =>
    ai.models.generateContent({
      model: activeModel,
      contents: {
        parts: [
          { inlineData: { mimeType: params.mimeType, data: base64Audio } },
          { text: textPrompt },
        ],
      },
    })
  );
  return (fallbackResp.text ?? '').trim();
}

export async function analyzeAudioAndBuildScenes(params: {
  audioBuffer: Buffer;
  mimeType: string;
  durationSec: number;
  style: string;
  language: string;
}): Promise<AudioSceneAnalysis> {
  const ai = getGeminiClient();

  // Step 1: Real speech transcription via gemini-3.5-transcribe (with graceful model fallback)
  const transcript = await transcribeAudioWithGemini({
    audioBuffer: params.audioBuffer,
    mimeType: params.mimeType,
  });
  const totalDur = Math.max(5, Math.round(params.durationSec || 30));
  const targetScenes = Math.max(2, Math.min(30, Math.round(totalDur / 8)));

  // Step 2: Timestamped subtitles + synchronized visual scene plan via free text model
  const planResp = await withGeminiTextModelFallback((activeModel) =>
    ai.models.generateContent({
      model: activeModel,
    contents: `Given this audio transcript and total audio duration of ${totalDur} seconds, generate:
1. Timestamped subtitle segments spanning 0 to ${totalDur} seconds.
2. ${targetScenes} synchronized visual scenes whose durations sum to ${totalDur} seconds, matching the pacing and meaning of the transcript.
Visual Style: ${params.style}
Language: ${params.language}
Transcript:
${transcript || '(Instrumental / ambient audio without spoken lyrics — create atmospheric visual scenes matching the duration.)'}`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: { type: Type.STRING },
          subtitles: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                startSec: { type: Type.NUMBER },
                endSec: { type: Type.NUMBER },
                text: { type: Type.STRING },
              },
              required: ['startSec', 'endSec', 'text'],
            },
          },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sceneIndex: { type: Type.INTEGER },
                title: { type: Type.STRING },
                durationSec: { type: Type.NUMBER },
                sceneDescription: { type: Type.STRING },
                dialogue: { type: Type.STRING },
                narration: { type: Type.STRING },
                imagePrompt: { type: Type.STRING },
                videoPrompt: { type: Type.STRING },
                cameraMotion: { type: Type.STRING },
              },
              required: [
                'sceneIndex',
                'title',
                'durationSec',
                'sceneDescription',
                'dialogue',
                'narration',
                'imagePrompt',
                'videoPrompt',
                'cameraMotion',
              ],
            },
          },
        },
        required: ['detectedLanguage', 'subtitles', 'scenes'],
      },
    },
  })
  );

  const plan = JSON.parse((planResp.text ?? '{}').trim()) as Omit<
    AudioSceneAnalysis,
    'transcript'
  >;

  return {
    transcript,
    detectedLanguage: plan.detectedLanguage || params.language,
    subtitles: plan.subtitles || [],
    scenes: plan.scenes || [],
  };
}

export async function analyzeReferenceVideoForScenes(params: {
  videoPath: string;
  mimeType: string;
  instructions: string;
  style: string;
  targetDurationSec: number;
}): Promise<{
  visualSummary: string;
  pacingNotes: string;
  scenes: StorySceneItem[];
}> {
  const ai = getGeminiClient();

  let uploadedFile = await ai.files.upload({
    file: params.videoPath,
    config: { mimeType: params.mimeType || 'video/mp4' },
  });

  const startWait = Date.now();
  while (uploadedFile.state === 'PROCESSING') {
    if (Date.now() - startWait > 120000) {
      throw new Error('Timed out waiting for Gemini File API video processing.');
    }
    await new Promise((r) => setTimeout(r, 4000));
    uploadedFile = await ai.files.get({ name: uploadedFile.name || '' });
  }
  if (uploadedFile.state === 'FAILED') {
    throw new Error('Uploaded reference video failed processing on Gemini File API.');
  }

  const sceneCount = Math.max(2, Math.min(20, Math.round(params.targetDurationSec / 8)));

  const response = await withGeminiTextModelFallback((activeModel) =>
    ai.models.generateContent({
      model: activeModel,
    contents: [
      {
        fileData: {
          fileUri: uploadedFile.uri,
          mimeType: uploadedFile.mimeType || 'video/mp4',
        },
      },
      {
        text: `Analyze this reference video's visual structure, pacing, camera transitions, lighting mood, and shot rhythm.
IMPORTANT: Do NOT copy copyrighted characters, logos, or footage verbatim. Instead, design an ORIGINAL ${sceneCount}-scene plan inspired by its structural pacing and cinematography, adapted to the user's instructions:
User Instructions: ${params.instructions}
Target Style: ${params.style}
Target Total Duration: ${params.targetDurationSec} seconds.`,
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          visualSummary: { type: Type.STRING },
          pacingNotes: { type: Type.STRING },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sceneIndex: { type: Type.INTEGER },
                title: { type: Type.STRING },
                durationSec: { type: Type.NUMBER },
                sceneDescription: { type: Type.STRING },
                dialogue: { type: Type.STRING },
                narration: { type: Type.STRING },
                imagePrompt: { type: Type.STRING },
                videoPrompt: { type: Type.STRING },
                cameraMotion: { type: Type.STRING },
              },
              required: [
                'sceneIndex',
                'title',
                'durationSec',
                'sceneDescription',
                'dialogue',
                'narration',
                'imagePrompt',
                'videoPrompt',
                'cameraMotion',
              ],
            },
          },
        },
        required: ['visualSummary', 'pacingNotes', 'scenes'],
      },
    },
  })
  );

  try {
    if (uploadedFile.name) {
      await ai.files.delete({ name: uploadedFile.name });
    }
  } catch {
    // Non-fatal cleanup
  }

  return JSON.parse((response.text ?? '{}').trim());
}

export async function generateImageWithGemini(params: {
  prompt: string;
  aspectRatio: '1:1' | '3:4' | '4:3' | '9:16' | '16:9';
  imageSize?: '1K' | '2K' | '4K';
  modelId: 'gemini-3.1-flash-lite-image' | 'gemini-nano-banana-2.1';
  referenceImages?: Array<{ data: Buffer; mimeType: string }>;
}): Promise<{ buffer: Buffer; mimeType: string; caption?: string }> {
  const ai = getGeminiClient();
  const parts: Array<
    | { text: string }
    | { inlineData: { data: string; mimeType: string } }
  > = [];

  if (params.referenceImages && params.referenceImages.length > 0) {
    for (const ref of params.referenceImages) {
      parts.push({
        inlineData: {
          data: ref.data.toString('base64'),
          mimeType: ref.mimeType,
        },
      });
    }
  }
  parts.push({ text: params.prompt });

  const imageConfig: Record<string, string> = {
    aspectRatio: params.aspectRatio,
  };
  if (params.modelId === 'gemini-nano-banana-2.1' && params.imageSize) {
    imageConfig.imageSize = params.imageSize;
  }

  const response = await ai.models.generateContent({
    model: params.modelId,
    contents: { parts },
    config: {
      imageConfig,
    },
  });

  let buffer: Buffer | null = null;
  let mimeType = 'image/png';
  let caption = '';

  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    if (part.inlineData?.data && !buffer) {
      buffer = Buffer.from(part.inlineData.data, 'base64');
      mimeType = part.inlineData.mimeType ?? 'image/png';
    } else if (part.text) {
      caption += part.text;
    }
  }

  if (!buffer) {
    throw new Error('Model did not return an image payload.');
  }

  return { buffer, mimeType, caption: caption.trim() };
}

function mapLanguageToBcp47(language?: string): string | undefined {
  if (!language) return undefined;
  const lower = language.trim().toLowerCase();
  const map: Record<string, string> = {
    en: 'en-US',
    english: 'en-US',
    ur: 'ur-PK',
    urdu: 'ur-PK',
    ar: 'ar-XA',
    arabic: 'ar-XA',
    hi: 'hi-IN',
    hindi: 'hi-IN',
    es: 'es-ES',
    spanish: 'es-ES',
    fr: 'fr-FR',
    french: 'fr-FR',
    de: 'de-DE',
    german: 'de-DE',
    tr: 'tr-TR',
    turkish: 'tr-TR',
    zh: 'zh-CN',
    chinese: 'zh-CN',
    ja: 'ja-JP',
    japanese: 'ja-JP',
  };
  return map[lower];
}

function mapLanguageToShortCode(language?: string): string {
  const bcp = mapLanguageToBcp47(language) || 'en-US';
  return bcp.split('-')[0].toLowerCase();
}

function splitTtsChunks(text: string, maxLen = 175): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('. ', maxLen);
    if (splitAt < 40) splitAt = remaining.lastIndexOf(' ', maxLen);
    if (splitAt < 40) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks.filter(Boolean);
}

function getVoicePitchSemitones(voiceName: string): number {
  switch ((voiceName || 'Kore').toLowerCase()) {
    case 'charon':
      return -2.2;
    case 'fenrir':
      return -1.4;
    case 'puck':
      return 0.6;
    case 'kore':
      return 1.2;
    case 'zephyr':
      return 2.4;
    default:
      return 0;
  }
}

async function synthesizeFreeOnlineTtsFallback(params: {
  text: string;
  voiceName: string;
  language?: string;
}): Promise<{ wavBuffer: Buffer; mimeType: string }> {
  const langCode = mapLanguageToShortCode(params.language);
  const chunks = splitTtsChunks(params.text, 175);
  if (chunks.length === 0) {
    throw new Error('TTS input text is empty.');
  }

  const workDir = path.join(TEMP_DIR, `ftts_${crypto.randomUUID()}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    const mp3Files: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
        chunks[i]
      )}&tl=${encodeURIComponent(langCode)}&client=tw-ob`;
      const resp = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        throw new Error(`Free TTS endpoint returned HTTP ${resp.status}`);
      }
      const mp3Buf = Buffer.from(await resp.arrayBuffer());
      if (mp3Buf.length < 256) {
        throw new Error('Free TTS endpoint returned empty audio.');
      }
      const chunkFile = path.join(workDir, `chunk_${i}.mp3`);
      fs.writeFileSync(chunkFile, mp3Buf);
      mp3Files.push(chunkFile);
    }

    const combinedMp3 = path.join(workDir, 'combined.mp3');
    if (mp3Files.length === 1) {
      fs.copyFileSync(mp3Files[0], combinedMp3);
    } else {
      const listPath = path.join(workDir, 'list.txt');
      fs.writeFileSync(listPath, mp3Files.map((f) => `file '${f}'`).join('\n'));
      await execFileAsync(
        'ffmpeg',
        ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', combinedMp3],
        { timeout: 30000 }
      );
    }

    const outWav = path.join(workDir, 'out.wav');
    const semitones = getVoicePitchSemitones(params.voiceName);
    const ratio = Math.pow(2, semitones / 12);
    const invRatio = Math.max(0.5, Math.min(2.0, 1 / ratio));
    const af =
      Math.abs(semitones) > 0.1
        ? `aresample=44100,asetrate=${Math.round(44100 * ratio)},aresample=44100,atempo=${invRatio.toFixed(
            4
          )},aresample=24000`
        : 'aresample=24000';

    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', combinedMp3, '-af', af, '-ac', '1', '-c:a', 'pcm_s16le', outWav],
      { timeout: 30000 }
    );
    return {
      wavBuffer: fs.readFileSync(outWav),
      mimeType: 'audio/wav',
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

let tts38UnavailableUntilMs = 0;
let geminiTtsCooldownUntilMs = 0;

function isRateLimitOrQuotaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota');
}

export async function generateSpeechWithGemini(params: {
  text: string;
  voiceName: string;
  styleInstruction?: string;
  language?: string;
  dualSpeaker?: {
    speaker1Name: string;
    speaker1Style: string;
    speaker2Name: string;
    speaker2Voice: string;
    speaker2Style: string;
    speaker2Text: string;
  };
}): Promise<{ wavBuffer: Buffer; mimeType: string }> {
  const betaAi = getGeminiBetaClient();
  const primaryVoice = params.voiceName || 'Kore';

  if (params.dualSpeaker) {
    if (Date.now() > geminiTtsCooldownUntilMs) {
      if (Date.now() > tts38UnavailableUntilMs) {
        try {
          const interaction = await withGeminiRetry(() =>
            betaAi.interactions.create({
              model: 'gemini-3.8-flash-tts',
              input: [
                {
                  type: 'text',
                  text: `${params.dualSpeaker!.speaker1Name}: ${params.text}`,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      speaker: params.dualSpeaker!.speaker1Name,
                      style: params.dualSpeaker!.speaker1Style || 'Clear, expressive narrator',
                    },
                  ],
                },
                {
                  type: 'text',
                  text: `${params.dualSpeaker!.speaker2Name}: ${params.dualSpeaker!.speaker2Text}`,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      speaker: params.dualSpeaker!.speaker2Name,
                      style: params.dualSpeaker!.speaker2Style || 'Engaged co-speaker',
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: {
                  speakers: [
                    {
                      speaker: params.dualSpeaker!.speaker1Name,
                      voice: primaryVoice,
                    },
                    {
                      speaker: params.dualSpeaker!.speaker2Name,
                      voice: params.dualSpeaker!.speaker2Voice || 'Puck',
                    },
                  ],
                },
              } as unknown as Record<string, unknown>,
            })
          );

          const outputAudio = (
            interaction as unknown as { output_audio?: { data?: string; mime_type?: string } }
          ).output_audio;
          if (outputAudio?.data) {
            return ensureWavBuffer(Buffer.from(outputAudio.data, 'base64'), outputAudio.mime_type);
          }
        } catch (err) {
          if (isModelOrMethodNotFoundError(err)) {
            tts38UnavailableUntilMs = Date.now() + 15 * 60 * 1000;
          } else if (isRateLimitOrQuotaError(err)) {
            geminiTtsCooldownUntilMs = Date.now() + 90 * 1000;
          } else {
            throw err;
          }
        }
      }

      if (Date.now() > geminiTtsCooldownUntilMs) {
        try {
          const dualPrompt = `TTS the following conversation cleanly:\n${params.dualSpeaker.speaker1Name}: ${params.text}\n${params.dualSpeaker.speaker2Name}: ${params.dualSpeaker.speaker2Text}`;
          const resp = await withGeminiRetry(() =>
            betaAi.models.generateContent({
              model: 'gemini-2.5-flash-preview-tts',
              contents: dualPrompt,
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  multiSpeakerVoiceConfig: {
                    speakerVoiceConfigs: [
                      {
                        speaker: params.dualSpeaker!.speaker1Name,
                        voiceConfig: { prebuiltVoiceConfig: { voiceName: primaryVoice } },
                      },
                      {
                        speaker: params.dualSpeaker!.speaker2Name,
                        voiceConfig: {
                          prebuiltVoiceConfig: {
                            voiceName: params.dualSpeaker!.speaker2Voice || 'Puck',
                          },
                        },
                      },
                    ],
                  },
                },
              },
            })
          );
          const part = resp.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (part?.data) {
            return ensureWavBuffer(Buffer.from(part.data, 'base64'), part.mimeType);
          }
        } catch (err) {
          if (!isRateLimitOrQuotaError(err) && !isModelOrMethodNotFoundError(err)) {
            throw err;
          }
          geminiTtsCooldownUntilMs = Date.now() + 90 * 1000;
        }
      }
    }

    // Sequential free-online fallback for dual speaker when Gemini TTS quota is in cooldown
    const p1 = await synthesizeFreeOnlineTtsFallback({
      text: params.text,
      voiceName: primaryVoice,
      language: params.language,
    });
    const p2 = await synthesizeFreeOnlineTtsFallback({
      text: params.dualSpeaker.speaker2Text,
      voiceName: params.dualSpeaker.speaker2Voice || 'Puck',
      language: params.language,
    });
    const wDir = path.join(TEMP_DIR, `dual_fb_${crypto.randomUUID()}`);
    fs.mkdirSync(wDir, { recursive: true });
    try {
      const w1 = path.join(wDir, 's1.wav');
      const w2 = path.join(wDir, 's2.wav');
      const out = path.join(wDir, 'merged.wav');
      fs.writeFileSync(w1, p1.wavBuffer);
      fs.writeFileSync(w2, p2.wavBuffer);
      const list = path.join(wDir, 'list.txt');
      fs.writeFileSync(list, `file '${w1}'\nfile '${w2}'\n`);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'pcm_s16le', out],
        { timeout: 30000 }
      );
      return { wavBuffer: fs.readFileSync(out), mimeType: 'audio/wav' };
    } finally {
      fs.rmSync(wDir, { recursive: true, force: true });
    }
  }

  const bcp47 = mapLanguageToBcp47(params.language);
  const speechEntry: Record<string, string> = {
    voice: primaryVoice,
  };
  if (bcp47) speechEntry.language = bcp47;

  if (Date.now() > geminiTtsCooldownUntilMs) {
    if (Date.now() > tts38UnavailableUntilMs) {
      try {
        const interaction = await withGeminiRetry(() =>
          betaAi.interactions.create({
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text: params.text,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style:
                      params.styleInstruction ||
                      `Clear studio narration${params.language ? ` in ${params.language}` : ''}`,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [speechEntry],
            } as unknown as Record<string, unknown>,
          })
        );

        const outputAudio = (
          interaction as unknown as { output_audio?: { data?: string; mime_type?: string } }
        ).output_audio;
        if (outputAudio?.data) {
          return ensureWavBuffer(Buffer.from(outputAudio.data, 'base64'), outputAudio.mime_type);
        }
      } catch (err) {
        if (isModelOrMethodNotFoundError(err)) {
          tts38UnavailableUntilMs = Date.now() + 15 * 60 * 1000;
        } else if (isRateLimitOrQuotaError(err)) {
          geminiTtsCooldownUntilMs = Date.now() + 90 * 1000;
        } else {
          throw err;
        }
      }
    }

    if (Date.now() > geminiTtsCooldownUntilMs) {
      try {
        const stylePrefix = params.styleInstruction
          ? `Speak in this style (${params.styleInstruction}):\n`
          : '';
        const ttsResp = await withGeminiRetry(() =>
          betaAi.models.generateContent({
            model: 'gemini-2.5-flash-preview-tts',
            contents: `${stylePrefix}${params.text}`,
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: primaryVoice,
                  },
                },
              },
            },
          })
        );
        const part = ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (part?.data) {
          return ensureWavBuffer(Buffer.from(part.data, 'base64'), part.mimeType);
        }
      } catch (err) {
        if (!isRateLimitOrQuotaError(err) && !isModelOrMethodNotFoundError(err)) {
          throw err;
        }
        geminiTtsCooldownUntilMs = Date.now() + 90 * 1000;
      }
    }
  }

  return await synthesizeFreeOnlineTtsFallback({
    text: params.text,
    voiceName: primaryVoice,
    language: params.language,
  });
}

export async function generateMusicWithLyria(params: {
  prompt: string;
  modelId: 'lyria-3-clip-preview' | 'lyria-3-pro-preview';
  referenceImage?: { data: Buffer; mimeType: string };
}): Promise<{ buffer: Buffer; mimeType: string; lyrics: string }> {
  const ai = getGeminiClient();

  const contents = params.referenceImage
    ? {
        parts: [
          { text: params.prompt },
          {
            inlineData: {
              data: params.referenceImage.data.toString('base64'),
              mimeType: params.referenceImage.mimeType,
            },
          },
        ],
      }
    : params.prompt;

  const response = await ai.models.generateContentStream({
    model: params.modelId,
    contents,
  });

  const audioChunks: Buffer[] = [];
  let lyrics = '';
  let mimeType = 'audio/mpeg';

  for await (const chunk of response) {
    const parts = chunk.candidates?.[0]?.content?.parts;
    if (!parts) continue;
    for (const part of parts) {
      if (part.inlineData?.data) {
        if (audioChunks.length === 0 && part.inlineData.mimeType) {
          mimeType = part.inlineData.mimeType;
        }
        audioChunks.push(Buffer.from(part.inlineData.data, 'base64'));
      }
      if (part.text) {
        lyrics += part.text;
      }
    }
  }

  if (audioChunks.length === 0) {
    throw new Error('Lyria did not return any audio stream chunks.');
  }

  return {
    buffer: Buffer.concat(audioChunks),
    mimeType,
    lyrics: lyrics.trim(),
  };
}

export interface DialogueCharacterPlan {
  id: string;
  name: string;
  role: string;
  gender: 'Male' | 'Female' | 'Neutral';
  appearanceDescription: string;
  voiceName: string;
}

export interface DialogueSceneItem {
  sceneIndex: number;
  title: string;
  durationSec: number;
  startTimestampSec: number;
  endTimestampSec: number;
  sceneDescription: string;
  characterName: string;
  dialogueText: string;
  narrationText: string;
  subtitleText: string;
  voiceName: string;
  facialExpression: string;
  bodyMovement: string;
  sceneLocation: string;
  sceneMood: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMotion: string;
}

export interface DialogueStoryPackage {
  title: string;
  logline: string;
  fullStory: string;
  fullScript: string;
  characters: DialogueCharacterPlan[];
  scenes: DialogueSceneItem[];
}

const DISTINCT_VOICE_POOL: Array<{ voiceName: string; gender: 'Male' | 'Female' }> = [
  { voiceName: 'Charon', gender: 'Male' },
  { voiceName: 'Kore', gender: 'Female' },
  { voiceName: 'Puck', gender: 'Male' },
  { voiceName: 'Zephyr', gender: 'Female' },
  { voiceName: 'Fenrir', gender: 'Male' },
];

export async function generateDialogueStoryPackage(params: {
  topic: string;
  durationMinutes?: number;
  targetDurationSec?: number;
  clipDurationSec?: number;
  clipDurations?: number[];
  language: string;
  style: string;
  defaultVoiceName?: string;
  customCharacters?: Array<{
    name: string;
    appearanceDescription: string;
    voiceName?: string;
  }>;
}): Promise<DialogueStoryPackage> {
  const ai = getGeminiClient();
  const resolvedTargetSec = Math.max(
    10,
    Math.min(3600, Math.round(params.targetDurationSec ?? (params.durationMinutes || 1) * 60))
  );
  const clipDurationSec = Math.max(4, Math.min(10, Math.round(params.clipDurationSec || 10)));
  const clipDurations =
    Array.isArray(params.clipDurations) && params.clipDurations.length > 0
      ? params.clipDurations.slice(0, 360)
      : (() => {
          const durs: number[] = [];
          let rem = resolvedTargetSec;
          while (rem > 0 && durs.length < 360) {
            if (rem >= clipDurationSec) {
              durs.push(clipDurationSec);
              rem -= clipDurationSec;
            } else {
              durs.push(Math.max(4, rem));
              rem = 0;
            }
          }
          return durs;
        })();

  const sceneCount = clipDurations.length;
  const approxMinsLabel =
    resolvedTargetSec % 60 === 0
      ? `${resolvedTargetSec / 60} minute(s)`
      : `${(resolvedTargetSec / 60).toFixed(1)} minutes (${resolvedTargetSec}s)`;
  const dialogueWordRange =
    clipDurationSec <= 5 ? '10-14 words' : clipDurationSec <= 8 ? '16-20 words' : '20-26 words';

  const customCharText =
    params.customCharacters && params.customCharacters.length > 0
      ? `Include and honor these user-defined characters:\n${params.customCharacters
          .map((c) => `- ${c.name}: ${c.appearanceDescription} (voice: ${c.voiceName || 'auto'})`)
          .join('\n')}`
      : '';

  const charSchema = {
    type: Type.OBJECT,
    properties: {
      name: { type: Type.STRING },
      role: { type: Type.STRING },
      gender: { type: Type.STRING },
      appearanceDescription: { type: Type.STRING },
      suggestedVoiceName: { type: Type.STRING },
    },
    required: ['name', 'role', 'gender', 'appearanceDescription', 'suggestedVoiceName'],
  };

  const sceneSchema = {
    type: Type.OBJECT,
    properties: {
      sceneIndex: { type: Type.INTEGER },
      title: { type: Type.STRING },
      sceneDescription: { type: Type.STRING },
      characterName: { type: Type.STRING },
      dialogueText: { type: Type.STRING },
      facialExpression: { type: Type.STRING },
      bodyMovement: { type: Type.STRING },
      sceneLocation: { type: Type.STRING },
      sceneMood: { type: Type.STRING },
      imagePrompt: { type: Type.STRING },
      videoPrompt: { type: Type.STRING },
      cameraMotion: { type: Type.STRING },
    },
    required: [
      'sceneIndex',
      'title',
      'sceneDescription',
      'characterName',
      'dialogueText',
      'facialExpression',
      'bodyMovement',
      'sceneLocation',
      'sceneMood',
      'imagePrompt',
      'videoPrompt',
      'cameraMotion',
    ],
  };

  let rawTitle = params.topic.slice(0, 70);
  let rawLogline = '';
  let rawStory = '';
  let rawScript = '';
  let rawCharacters: Array<{
    name: string;
    role: string;
    gender: string;
    appearanceDescription: string;
    suggestedVoiceName: string;
  }> = [];
  const rawScenes: Array<{
    sceneIndex: number;
    title: string;
    sceneDescription: string;
    characterName: string;
    dialogueText: string;
    facialExpression?: string;
    bodyMovement?: string;
    sceneLocation?: string;
    sceneMood?: string;
    imagePrompt: string;
    videoPrompt: string;
    cameraMotion: string;
  }> = [];

  if (sceneCount <= 18) {
    const resp = await withGeminiTextModelFallback((activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: `Write a complete cinematic dialogue film package for:
Topic / Story Idea: ${params.topic}
Language for Story, Character Names/Dialogue, and Subtitles: ${params.language}
Visual Style: ${params.style}
Total Duration: ${approxMinsLabel} = exact ${sceneCount} scenes (~${clipDurationSec} seconds per scene).
${customCharText}

CRITICAL RULES:
1. Create at least 2 distinct main characters (plus optional Narrator if natural) with rich consistent physical descriptions (face, age, clothing, colors, hair) in "characters".
2. Suggested TTS voices must come from: Kore (Female), Zephyr (Female), Puck (Male), Charon (Male), Fenrir (Male). Assign DIFFERENT voices to different characters!
3. Write natural conversational dialogue spanning exactly ${sceneCount} sequential ~${clipDurationSec}-second scenes.
4. EVERY SINGLE SCENE MUST HAVE A NON-EMPTY SPOKEN "dialogueText" (${dialogueWordRange} in ${params.language}) paced so spoken speech naturally fills most of the ${clipDurationSec}-second clip without awkward silence. NEVER leave dialogueText empty!
5. Provide explicit "facialExpression" (e.g. warm earnest eyes, slight concerned brow), "bodyMovement" (e.g. leans forward cradling warm mug, turns toward window), "sceneLocation" (consistent location setting), and "sceneMood" (one of: Cinematic, Emotional, Sad, Happy, Action, Horror, Documentary, Peaceful, Inspirational, Islamic instrumental, Nature ambience).
6. Write detailed English "imagePrompt" and "videoPrompt" preserving each speaking character's consistent appearance, wardrobe, facialExpression, bodyMovement, sceneLocation continuity, and ${params.style} realism.
7. Set cameraMotion to one of: zoom_in, zoom_out, pan_left, pan_right, tilt_up.`,
        config: {
          systemInstruction:
            'You are an award-winning screenplay writer and dialogue film director. Every scene must feature clear speaking characters, natural conversation flow, and consistent character descriptions.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              logline: { type: Type.STRING },
              fullStory: { type: Type.STRING },
              fullScript: { type: Type.STRING },
              characters: { type: Type.ARRAY, items: charSchema },
              scenes: { type: Type.ARRAY, items: sceneSchema },
            },
            required: ['title', 'logline', 'fullStory', 'fullScript', 'characters', 'scenes'],
          },
        },
      })
    );

    const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
      title?: string;
      logline?: string;
      fullStory?: string;
      fullScript?: string;
      characters?: typeof rawCharacters;
      scenes?: typeof rawScenes;
    };
    rawTitle = parsed.title || rawTitle;
    rawLogline = parsed.logline || '';
    rawStory = parsed.fullStory || '';
    rawScript = parsed.fullScript || '';
    rawCharacters = parsed.characters || [];
    rawScenes.push(...(parsed.scenes || []));
  } else {
    // Long-form 19–360 scene (up to 30+ min & Custom) batched dialogue planner
    const bibleResp = await withGeminiTextModelFallback((activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: `Design the master story, cast of speaking characters (at least 2-3 distinct voices from Kore, Zephyr, Puck, Charon, Fenrir), consistent locations/wardrobe, and full narrative arc for a ${approxMinsLabel} (${sceneCount} × ~${clipDurationSec}s scenes) dialogue film.
Topic: ${params.topic}
Language: ${params.language}
Visual Style: ${params.style}
${customCharText}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              logline: { type: Type.STRING },
              fullStory: { type: Type.STRING },
              fullScript: { type: Type.STRING },
              characters: { type: Type.ARRAY, items: charSchema },
            },
            required: ['title', 'logline', 'fullStory', 'fullScript', 'characters'],
          },
        },
      })
    );
    const bible = JSON.parse((bibleResp.text ?? '{}').trim()) as {
      title?: string;
      logline?: string;
      fullStory?: string;
      fullScript?: string;
      characters?: typeof rawCharacters;
    };
    rawTitle = bible.title || rawTitle;
    rawLogline = bible.logline || '';
    rawStory = bible.fullStory || '';
    rawScript = bible.fullScript || '';
    rawCharacters = bible.characters || [];

    const castSummary = rawCharacters
      .map((c) => `- ${c.name} (${c.gender}, ${c.role}): ${c.appearanceDescription}`)
      .join('\n');

    const batchSize = 20;
    for (let start = 1; start <= sceneCount; start += batchSize) {
      const end = Math.min(sceneCount, start + batchSize - 1);
      const count = end - start + 1;
      const lastPrev = rawScenes[rawScenes.length - 1];
      const prevContext = lastPrev
        ? `Previous Scene ${lastPrev.sceneIndex} (${lastPrev.characterName}): "${lastPrev.dialogueText}"`
        : 'Opening of the story.';

      const bResp = await withGeminiTextModelFallback((activeModel) =>
        ai.models.generateContent({
          model: activeModel,
          contents: `Write scenes ${start} through ${end} (exact ${count} scenes, ~${clipDurationSec}s each) of "${rawTitle}" (total ${sceneCount} scenes, ${approxMinsLabel}) in ${params.language}.
Story Summary: ${rawStory.slice(0, 1400)}
Consistent Cast (MUST use these exact names, clothing & visual appearances):\n${castSummary}
Visual Style: ${params.style}
${prevContext}
CRITICAL: Every single scene MUST continue the plot seamlessly and have non-empty spoken "dialogueText" (${dialogueWordRange} in ${params.language} so spoken dialogue fills most of the ${clipDurationSec}s clip naturally), plus "facialExpression", "bodyMovement", "sceneLocation", "sceneMood" (Cinematic, Emotional, Sad, Happy, Action, Horror, Documentary, Peaceful, Inspirational), and detailed English "imagePrompt" and "videoPrompt" showing that character speaking in the consistent environment.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                scenes: { type: Type.ARRAY, items: sceneSchema },
              },
              required: ['scenes'],
            },
          },
        })
      );
      const bParsed = JSON.parse((bResp.text ?? '{}').trim()) as { scenes?: typeof rawScenes };
      const items = (bParsed.scenes || []).slice(0, count);
      rawScenes.push(...items);
    }
  }

  // Normalize character roster with guaranteed distinct voices
  const validVoiceIds = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
  const normalizedCharacters: DialogueCharacterPlan[] = [];
  const usedVoices = new Set<string>();

  if (rawCharacters.length === 0) {
    rawCharacters = [
      {
        name: 'Narrator',
        role: 'Storyteller',
        gender: 'Female',
        appearanceDescription: 'Warm cinematic presence in documentary lighting',
        suggestedVoiceName: params.defaultVoiceName || 'Kore',
      },
      {
        name: 'Aarav',
        role: 'Protagonist',
        gender: 'Male',
        appearanceDescription: 'Expressive lead character in contemporary realistic attire',
        suggestedVoiceName: 'Charon',
      },
    ];
  }

  for (let i = 0; i < rawCharacters.length; i++) {
    const c = rawCharacters[i];
    const gLower = (c.gender || '').toLowerCase();
    const gender: 'Male' | 'Female' | 'Neutral' =
      gLower.includes('female') || gLower.includes('woman')
        ? 'Female'
        : gLower.includes('male') || gLower.includes('man')
          ? 'Male'
          : 'Neutral';

    let pickedVoice = validVoiceIds.has(c.suggestedVoiceName) ? c.suggestedVoiceName : '';
    if (!pickedVoice || usedVoices.has(pickedVoice)) {
      const genderMatches = DISTINCT_VOICE_POOL.filter(
        (v) => (gender === 'Neutral' || v.gender === gender) && !usedVoices.has(v.voiceName)
      );
      const anyUnused = DISTINCT_VOICE_POOL.filter((v) => !usedVoices.has(v.voiceName));
      pickedVoice =
        genderMatches[0]?.voiceName ||
        anyUnused[0]?.voiceName ||
        DISTINCT_VOICE_POOL[i % DISTINCT_VOICE_POOL.length].voiceName;
    }
    usedVoices.add(pickedVoice);

    normalizedCharacters.push({
      id: `dchar_${i + 1}`,
      name: (c.name || `Character ${i + 1}`).trim(),
      role: (c.role || 'Speaker').trim(),
      gender,
      appearanceDescription: (c.appearanceDescription || 'Realistic cinematic portrait').trim(),
      voiceName: pickedVoice,
    });
  }

  // Guarantee at least 2 distinct speakers if model only generated 1
  if (normalizedCharacters.length === 1) {
    const secondVoice =
      normalizedCharacters[0].voiceName === 'Charon' ? 'Kore' : 'Charon';
    normalizedCharacters.push({
      id: 'dchar_2',
      name: 'Companion',
      role: 'Co-Lead',
      gender: secondVoice === 'Kore' ? 'Female' : 'Male',
      appearanceDescription: 'Thoughtful companion in realistic natural wardrobe matching the scene.',
      voiceName: secondVoice,
    });
  }

  const charVoiceLookup = new Map<string, string>();
  const charAppearanceLookup = new Map<string, string>();
  for (const c of normalizedCharacters) {
    charVoiceLookup.set(c.name.toLowerCase(), c.voiceName);
    charAppearanceLookup.set(c.name.toLowerCase(), c.appearanceDescription);
  }

  const normalizedScenes: DialogueSceneItem[] = [];
  let timelineCursor = 0;
  for (let i = 0; i < sceneCount; i++) {
    const src = rawScenes[i] || rawScenes[rawScenes.length - 1];
    const fallbackChar = normalizedCharacters[i % normalizedCharacters.length];
    const charName = (src?.characterName || fallbackChar.name).trim() || fallbackChar.name;
    const assignedVoice =
      charVoiceLookup.get(charName.toLowerCase()) ||
      fallbackChar.voiceName ||
      params.defaultVoiceName ||
      'Kore';
    const charAppearance = charAppearanceLookup.get(charName.toLowerCase()) || '';

    const spokenText =
      (src?.dialogueText || '').trim() ||
      (src?.sceneDescription || '').trim() ||
      `${charName} continues discussing ${params.topic}`;

    const sceneDur = clipDurations[i] ?? clipDurationSec;
    const startTimestampSec = timelineCursor;
    const endTimestampSec = timelineCursor + sceneDur;
    timelineCursor = endTimestampSec;

    const facialExpression = (src?.facialExpression || 'Attentive expressive gaze').trim();
    const bodyMovement = (src?.bodyMovement || 'Natural conversational posture with subtle hand gesture').trim();
    const sceneLocation = (src?.sceneLocation || 'Consistent story environment').trim();
    const sceneMood = (src?.sceneMood || 'Cinematic').trim();

    const baseImgPrompt = (src?.imagePrompt || src?.sceneDescription || params.topic).trim();
    const richPromptParts = [
      charAppearance ? `${charName} (${charAppearance})` : charName,
      facialExpression ? `Expression: ${facialExpression}` : '',
      bodyMovement ? `Action: ${bodyMovement}` : '',
      sceneLocation ? `Location: ${sceneLocation}` : '',
      baseImgPrompt,
    ].filter(Boolean);

    const continuityImgPrompt = !baseImgPrompt.toLowerCase().includes(charName.toLowerCase())
      ? richPromptParts.join(' · ')
      : `${baseImgPrompt} (${facialExpression}; ${bodyMovement}; ${sceneLocation})`;

    normalizedScenes.push({
      sceneIndex: i + 1,
      title: (src?.title || `Scene ${i + 1}`).trim(),
      durationSec: sceneDur,
      startTimestampSec,
      endTimestampSec,
      sceneDescription: (src?.sceneDescription || spokenText).trim(),
      characterName: charName,
      dialogueText: spokenText,
      narrationText: spokenText,
      subtitleText: `${charName}: ${spokenText}`,
      voiceName: assignedVoice,
      facialExpression,
      bodyMovement,
      sceneLocation,
      sceneMood,
      imagePrompt: continuityImgPrompt,
      videoPrompt: (src?.videoPrompt || continuityImgPrompt).trim(),
      cameraMotion: src?.cameraMotion || ['zoom_in', 'pan_right', 'zoom_out', 'pan_left', 'tilt_up'][i % 5],
    });
  }

  const formattedScript =
    rawScript.trim() ||
    normalizedScenes
      .map(
        (s) =>
          `[${s.startTimestampSec}s–${s.endTimestampSec}s] SCENE ${s.sceneIndex}: ${s.title}\n${s.characterName.toUpperCase()}: ${s.dialogueText}`
      )
      .join('\n\n');

  return {
    title: rawTitle,
    logline: rawLogline || params.topic.slice(0, 140),
    fullStory: rawStory || normalizedScenes.map((s) => s.sceneDescription).join(' '),
    fullScript: formattedScript,
    characters: normalizedCharacters,
    scenes: normalizedScenes,
  };
}

export async function probeGeminiHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  model: string;
  latencyMs: number;
  error?: string;
}> {
  if (!hasGeminiApiKey()) {
    return {
      configured: false,
      connected: false,
      model: 'gemini-4-hydrogen',
      latencyMs: 0,
      error: 'GEMINI_API_KEY is not set in environment.',
    };
  }
  const t0 = Date.now();
  try {
    const ai = getGeminiClient();
    let activeModel = 'gemini-4-hydrogen';
    const res = await withGeminiTextModelFallback((m) => {
      activeModel = m;
      return ai.models.generateContent({
        model: m,
        contents: 'Reply with OK.',
      });
    });
    return {
      configured: true,
      connected: Boolean(res.text),
      model: activeModel,
      latencyMs: Date.now() - t0,
    };
  } catch (err) {
    const classified = classifyGeminiError(err);
    return {
      configured: true,
      connected: false,
      model: 'gemini-4-hydrogen',
      latencyMs: Date.now() - t0,
      error: classified.message,
    };
  }
}
