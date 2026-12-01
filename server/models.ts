export type AspectRatio = '16:9' | '9:16' | '1:1';
export type VideoQuality = '480p' | '720p' | '1080p' | '2K' | '4K';
export type TierMode = 'free' | 'pro';
export type VideoGenerationMode =
  | 'text_to_video'
  | 'image_to_video'
  | 'story_to_video'
  | 'script_to_video'
  | 'audio_to_video'
  | 'reference_to_video'
  | 'auto_video'
  | 'dialogue_video'
  | 'music_video';

export interface AIModelDefinition {
  id: string;
  name: string;
  provider: 'Google Gemini' | 'Hugging Face ZeroGPU' | 'Local FFmpeg Engine';
  category: 'text' | 'image' | 'video' | 'voice' | 'music' | 'transcription';
  tier: TierMode;
  supportedModes: string[];
  supportedDurations: string[];
  maxClipSeconds: number;
  supportedResolutions: VideoQuality[];
  supportedAspectRatios: AspectRatio[];
  estimatedCostLabel: string;
  estimatedCostPerUnitUsd: number;
  limitations: string;
}

export const AI_MODELS: AIModelDefinition[] = [
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    provider: 'Google Gemini',
    category: 'text',
    tier: 'free',
    supportedModes: ['Story', 'Script', 'Scene Planning', 'Music Storyboard', 'Video Analysis'],
    supportedDurations: ['1–30+ min & Custom plans'],
    maxClipSeconds: 0,
    supportedResolutions: [],
    supportedAspectRatios: [],
    estimatedCostLabel: 'Free tier eligible (standard rate limits)',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Text & multimodal reasoning only; does not output video files directly.',
  },
  {
    id: 'hf-zerogpu-ltx-video-distilled',
    name: 'LTX-Video Distilled (Online Free)',
    provider: 'Hugging Face ZeroGPU',
    category: 'video',
    tier: 'free',
    supportedModes: [
      'text_to_video',
      'image_to_video',
      'story_to_video',
      'script_to_video',
      'audio_to_video',
      'reference_to_video',
      'auto_video',
      'dialogue_video',
      'music_video',
    ],
    supportedDurations: ['Up to ~8.5s native per clip (capped below 10s)'],
    maxClipSeconds: 8.5,
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free (ZeroGPU community quota · $0.00)',
    estimatedCostPerUnitUsd: 0,
    limitations:
      'Upstream provider caps single clips around 8.5s (not full 10s). Subject to Hugging Face ZeroGPU shared free daily quota.',
  },
  {
    id: 'hf-zerogpu-wan2-1-fast',
    name: 'Wan 2.1 Fast I2V (Online Free)',
    provider: 'Hugging Face ZeroGPU',
    category: 'video',
    tier: 'free',
    supportedModes: [
      'text_to_video',
      'image_to_video',
      'story_to_video',
      'script_to_video',
      'audio_to_video',
      'reference_to_video',
      'auto_video',
      'dialogue_video',
      'music_video',
    ],
    supportedDurations: ['2s–5s native per clip (auto keyframe + ZeroGPU)'],
    maxClipSeconds: 5,
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free (ZeroGPU community quota · $0.00)',
    estimatedCostPerUnitUsd: 0,
    limitations:
      'Upstream provider is capped at 5s maximum per clip (never 10s). Subject to Hugging Face ZeroGPU shared free daily quota.',
  },
  {
    id: 'ffmpeg-motion-renderer',
    name: 'Realistic AI Keyframes + 10s Cinema Motion',
    provider: 'Local FFmpeg Engine',
    category: 'video',
    tier: 'free',
    supportedModes: [
      'text_to_video',
      'image_to_video',
      'story_to_video',
      'script_to_video',
      'audio_to_video',
      'reference_to_video',
      'auto_video',
      'dialogue_video',
      'music_video',
    ],
    supportedDurations: ['Exact 10s per clip (1–30 min = 6–180 clips & Custom)'],
    maxClipSeconds: 10,
    supportedResolutions: ['480p', '720p', '1080p', '2K', '4K'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free ($0.00 · AI keyframe + smooth 10s motion)',
    estimatedCostPerUnitUsd: 0,
    limitations:
      'Generates high-detail AI keyframes and renders smooth exact 10-second camera motion clips, merging up to 180+ clips (30 min & custom) cleanly with resumable SQLite progress.',
  },
  {
    id: 'ai-horde-sd',
    name: 'AI Horde Realistic Diffusion (Online Free)',
    provider: 'Hugging Face ZeroGPU',
    category: 'image',
    tier: 'free',
    supportedModes: [
      'Realistic Cinematic',
      'Realistic',
      'Cinematic',
      '3D Animation',
      'Documentary',
      'Cartoon',
      'Anime',
      'Nature',
      'Educational',
      'Islamic',
      'Fantasy',
      'Science Fiction',
    ],
    supportedDurations: ['Still frame'],
    maxClipSeconds: 0,
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free (Community distributed GPU · $0.00)',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Anonymous community queue capped at 576x576; outputs real verified AI images.',
  },
  {
    id: 'pollinations-free',
    name: 'Pollinations FLUX Free Image API',
    provider: 'Hugging Face ZeroGPU',
    category: 'image',
    tier: 'free',
    supportedModes: [
      'Realistic Cinematic',
      'Realistic',
      'Cinematic',
      '3D Animation',
      'Documentary',
      'Cartoon',
      'Anime',
      'Nature',
      'Educational',
      'Islamic',
      'Fantasy',
      'Science Fiction',
    ],
    supportedDurations: ['Still frame'],
    maxClipSeconds: 0,
    supportedResolutions: ['720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free (1 image / 45s per IP · $0.00)',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Rate-limited to 1 free image every 45 seconds per IP; auto-routes to AI Horde during cooldown.',
  },
  {
    id: 'hf-zerogpu-flux-schnell',
    name: 'FLUX.1-schnell (HF ZeroGPU Free)',
    provider: 'Hugging Face ZeroGPU',
    category: 'image',
    tier: 'free',
    supportedModes: [
      'Realistic Cinematic',
      'Realistic',
      'Cinematic',
      '3D Animation',
      'Documentary',
      'Cartoon',
      'Anime',
      'Nature',
      'Educational',
      'Islamic',
      'Fantasy',
      'Science Fiction',
    ],
    supportedDurations: ['Still frame'],
    maxClipSeconds: 0,
    supportedResolutions: ['720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    estimatedCostLabel: 'Free (Hugging Face ZeroGPU quota · $0.00)',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Subject to Hugging Face ZeroGPU shared IP daily quota.',
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    name: 'Gemini 3.8 Flash Lite TTS',
    provider: 'Google Gemini',
    category: 'voice',
    tier: 'free',
    supportedModes: ['Single Speaker Narration', 'Multilingual Dubbing'],
    supportedDurations: ['WAV 24kHz'],
    maxClipSeconds: 0,
    supportedResolutions: [],
    supportedAspectRatios: [],
    estimatedCostLabel: 'Free tier eligible',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Voices: Kore, Puck, Charon, Fenrir, Zephyr. Speed & pitch adjusted via FFmpeg.',
  },
  {
    id: 'gemini-3.8-flash-tts',
    name: 'Gemini 3.8 Flash TTS',
    provider: 'Google Gemini',
    category: 'voice',
    tier: 'free',
    supportedModes: ['Voice Design', 'Dual-Speaker Dialogue', 'Storytelling Narration'],
    supportedDurations: ['WAV 24kHz'],
    maxClipSeconds: 0,
    supportedResolutions: [],
    supportedAspectRatios: [],
    estimatedCostLabel: 'Free tier eligible',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Dual speaker requires exactly 2 speakers.',
  },
  {
    id: 'gemini-3.5-transcribe',
    name: 'Gemini 3.5 Transcribe',
    provider: 'Google Gemini',
    category: 'transcription',
    tier: 'free',
    supportedModes: ['Speech Detection', 'Audio Transcription', 'Subtitle Timing'],
    supportedDurations: ['Up to 25MB audio'],
    maxClipSeconds: 0,
    supportedResolutions: [],
    supportedAspectRatios: [],
    estimatedCostLabel: 'Free tier eligible',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Audio-to-text transcription and timestamp extraction.',
  },
  {
    id: 'ffmpeg-ambient-synth',
    name: 'Studio Multi-Layer Music & Beat Synth (Free)',
    provider: 'Local FFmpeg Engine',
    category: 'music',
    tier: 'free',
    supportedModes: [
      'Cinematic Score',
      'Upbeat Pop Pulse',
      'Emotional Piano/Pad',
      'Peaceful Nature',
      'Documentary Rhythm',
      'Adventure Synth',
    ],
    supportedDurations: ['5s–3600s (1 hour)'],
    maxClipSeconds: 3600,
    supportedResolutions: [],
    supportedAspectRatios: [],
    estimatedCostLabel: 'Free ($0.00 · multi-harmonic music synthesis)',
    estimatedCostPerUnitUsd: 0,
    limitations: 'Procedural instrumental soundtracks & beat beds; upload custom MP3/WAV for vocals.',
  },
];

export const MUSIC_CATEGORIES = [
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
] as const;

export const MUSIC_INSTRUMENTS = [
  'Orchestral',
  'Piano',
  'Strings',
  'Acoustic Guitar',
  'Oud & Ney Flute',
  'Ambient Pad',
  'Synth & Percussion',
] as const;

export const MUSIC_INTENSITIES = ['Subtle', 'Balanced', 'Energetic'] as const;

export const VIDEO_STYLES = [
  'Realistic Cinematic',
  'Realistic',
  'Cinematic',
  '3D Animation',
  'Documentary',
  'Cartoon',
  'Anime',
  'Nature',
  'Educational',
  'Islamic',
  'Fantasy',
  'Science Fiction',
  'Historical',
  'Storytelling',
  'Music Video',
  'Product Commercial',
] as const;

export const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية' },
  { code: 'fa', name: 'Persian', nativeName: 'فارسی' },
  { code: 'zh', name: 'Chinese', nativeName: '中文' },
  { code: 'fr', name: 'French', nativeName: 'Français' },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe' },
] as const;

export const TTS_VOICES = [
  { id: 'Kore', label: 'Kore (Female · Balanced Narrator)', gender: 'Female', role: 'Documentary & Storytelling' },
  { id: 'Zephyr', label: 'Zephyr (Female · Warm Expressive)', gender: 'Female', role: 'Storytelling & Commercial' },
  { id: 'Puck', label: 'Puck (Male · Bright Conversational)', gender: 'Male', role: 'Educational & Host' },
  { id: 'Charon', label: 'Charon (Male · Deep Documentary)', gender: 'Male', role: 'Documentary & Cinema' },
  { id: 'Fenrir', label: 'Fenrir (Male · Dramatic Authoritative)', gender: 'Male', role: 'Trailer & Historical' },
] as const;

export function getResolutionDimensions(
  quality: VideoQuality,
  aspectRatio: AspectRatio
): { width: number; height: number } {
  const baseHeights: Record<VideoQuality, number> = {
    '480p': 480,
    '720p': 720,
    '1080p': 1080,
    '2K': 1440,
    '4K': 2160,
  };
  const base = baseHeights[quality] || 720;
  if (aspectRatio === '16:9') {
    const w = Math.round((base * 16) / 9);
    return { width: w % 2 === 0 ? w : w + 1, height: base };
  }
  if (aspectRatio === '9:16') {
    const h = Math.round((base * 16) / 9);
    return { width: base, height: h % 2 === 0 ? h : h + 1 };
  }
  return { width: base, height: base };
}

export function validateVideoModelRequest(
  modelId: string,
  params: {
    mode: VideoGenerationMode;
    quality: VideoQuality;
    aspectRatio: AspectRatio;
    tierMode: TierMode;
  }
): { valid: boolean; reason?: string; alternativeModelId?: string } {
  const model = AI_MODELS.find((m) => m.id === modelId);
  if (!model || model.category !== 'video') {
    return { valid: false, reason: `Unknown video model: ${modelId}` };
  }
  if (params.tierMode === 'free' && model.tier === 'pro') {
    return {
      valid: false,
      reason: `${model.name} requires Professional Mode with a billing-enabled Gemini API key.`,
      alternativeModelId: 'ffmpeg-motion-renderer',
    };
  }
  if (!model.supportedModes.includes(params.mode)) {
    return {
      valid: false,
      reason: `${model.name} does not support ${params.mode.replaceAll('_', ' ')}. ${model.limitations}`,
      alternativeModelId: model.id === 'ffmpeg-motion-renderer' ? 'hf-zerogpu-ltx-video-distilled' : undefined,
    };
  }
  if (!model.supportedResolutions.includes(params.quality)) {
    return {
      valid: false,
      reason: `${model.name} does not support ${params.quality} resolution. Supported: ${model.supportedResolutions.join(', ')}.`,
    };
  }
  return { valid: true };
}

export function getProviderPlanningClipSeconds(providerId: string): number {
  if (providerId === 'hf-zerogpu-wan2-1-fast') return 5;
  if (providerId === 'hf-zerogpu-ltx-video-distilled') return 8;
  return 10;
}

export function getProviderLimitationDisclosure(
  providerId: string,
  targetDurationSec: number
): string | null {
  const mins = targetDurationSec / 60;
  if (providerId === 'hf-zerogpu-ltx-video-distilled') {
    return `LTX-Video ZeroGPU caps single clips at ~8.5s (planned as 8s slots) and shares a public ZeroGPU daily quota. Long ${mins >= 10 ? `${Math.round(mins)}-minute ` : ''}runs may pause when community GPU quota fills; completed clips stay saved so you can resume or switch to AI Keyframes + 10s Motion.`;
  }
  if (providerId === 'hf-zerogpu-wan2-1-fast') {
    return `Wan 2.1 Fast ZeroGPU caps single clips at 5s max (requiring 2× as many clips as 10s engines) and relies on public ZeroGPU shared quota. Completed clips persist safely if interrupted so you can resume anytime.`;
  }
  if (targetDurationSec > 900) {
    return `Long-form ${Math.round(mins)}-minute production (${Math.ceil(targetDurationSec / 10)} × 10s clips) runs in resumable background batches saved to SQLite—safe across browser refreshes.`;
  }
  return null;
}

export function calculateRequiredClips(
  targetDurationSec: number,
  providerId: string = 'ffmpeg-motion-renderer'
): {
  targetDurationSec: number;
  clipDurationSec: number;
  sceneCount: number;
  clipDurations: number[];
} {
  const clampedTarget = Math.max(10, Math.min(3600, Math.round(targetDurationSec || 60)));
  const clipDurationSec = getProviderPlanningClipSeconds(providerId);
  const clipDurations: number[] = [];
  let remaining = clampedTarget;

  while (remaining > 0) {
    if (remaining >= clipDurationSec) {
      clipDurations.push(clipDurationSec);
      remaining -= clipDurationSec;
    } else if (remaining >= 4 || clipDurations.length === 0) {
      clipDurations.push(Math.max(4, remaining));
      remaining = 0;
    } else {
      // Absorb tiny 1-3s remainder cleanly rather than creating a micro-clip
      clipDurations.push(Math.min(clipDurationSec, Math.max(4, remaining)));
      remaining = 0;
    }
  }

  return {
    targetDurationSec: clampedTarget,
    clipDurationSec,
    sceneCount: clipDurations.length,
    clipDurations,
  };
}

