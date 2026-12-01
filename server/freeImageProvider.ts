import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GENERATED_DIR } from './config.ts';
import { getGeminiClient, hasGeminiApiKey } from './gemini.ts';
import { probeMedia } from './videoProcessor.ts';

export type FreeImageProviderId =
  | 'auto'
  | 'ai-horde-sd'
  | 'pollinations-free'
  | 'hf-zerogpu-flux-schnell';

export type ImageAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';

export interface FreeImageStatus {
  available: boolean;
  providers: Array<{
    id: Exclude<FreeImageProviderId, 'auto'>;
    name: string;
    available: boolean;
    pricingConfirmedFree: boolean;
    reason?: string;
  }>;
}

export interface GenerateFreeImageInput {
  prompt: string;
  style?: string;
  aspectRatio: ImageAspectRatio;
  providerId?: FreeImageProviderId;
  referenceImages?: Array<{ data: Buffer; mimeType: string }>;
  characterNotes?: string;
}

export interface GenerateFreeImageResult {
  providerId: Exclude<FreeImageProviderId, 'auto'>;
  providerName: string;
  modelName: string;
  filePath: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  enrichedPrompt: string;
}

// Track upstream cooldowns in memory so we fail fast or route around rate limits
let pollinationsCooldownUntilMs = 0;
let fluxCooldownUntilMs = 0;

function isSafeRemoteHttpsUrl(rawUrl: string, allowedHosts?: string[]): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    if (allowedHosts && allowedHosts.length > 0) {
      return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    }
    return true;
  } catch {
    return false;
  }
}

function getStyleDirective(style?: string): string {
  switch ((style || 'realistic cinematic').toLowerCase()) {
    case 'realistic cinematic':
      return 'photorealistic cinematic film still, shot on ARRI Alexa 35mm anamorphic lens, natural human skin texture, realistic fabric and environment details, natural directional light and soft shadows, filmic depth of field, raw cinema color grading, sharp focus';
    case 'realistic':
    case 'photorealistic':
      return 'ultra photorealistic, 35mm DSLR raw photograph, natural skin pores and eyes, authentic clothing and surface textures, natural daylight, sharp focus, realistic shadows';
    case 'cinematic':
      return 'cinematic movie scene, anamorphic lens flare, dramatic volumetric rim lighting, shallow depth of field, rich film color grading, ultra-detailed environment';
    case '3d animation':
    case '3d':
      return 'high-detail 3D CGI animated film frame, Pixar and Unreal Engine 5 physically based rendering, subsurface scattering, volumetric lighting, expressive textures';
    case 'documentary':
      return 'Leica editorial documentary photography, authentic candid framing, natural ambient lighting, crisp fine detail, realistic unposed atmosphere';
    case 'cartoon':
      return 'clean stylized 2D cartoon illustration, expressive character animation art, crisp linework, vibrant cel-shaded color palette';
    case 'anime':
      return 'high-budget Japanese anime feature film keyframe, Makoto Shinkai atmospheric lighting, clean expressive cel shading, rich scenic detail';
    case 'nature':
      return 'National Geographic wildlife and landscape photography, sweeping atmospheric depth, golden hour natural light, ultra-sharp natural detail';
    case 'educational':
      return 'clean high-clarity educational visualization, realistic lighting, crisp subject focus, informative well-lit composition';
    case 'islamic':
      return 'serene traditional Islamic architectural and cultural cinematic scene, warm golden lantern and sunlight through intricate geometric arches, respectful dignified attire, reverent atmosphere';
    case 'fantasy':
      return 'epic live-action fantasy cinema frame, intricate medieval wardrobe and glowing atmospheric mist, rich cinematic lighting, photorealistic textures';
    case 'science fiction':
      return 'hard-surface futuristic sci-fi movie still, sleek metallic spacecraft and holographic ambient glow, cool atmospheric lighting, photorealistic VFX detail';
    case 'historical':
      return 'authentic historical period cinema frame, accurate vintage wardrobe and stone architecture, natural torchlight and daylight, rich film grain';
    case 'music video':
      return 'stylish high-production music video frame, moody stage and neon rim lighting, dynamic camera perspective, glossy cinematic color grade';
    case 'character':
      return 'detailed realistic character portrait still, consistent facial structure and wardrobe, soft key and rim light, sharp eyes and textures';
    case 'story scene':
      return 'narrative cinema storyboard frame, clear environmental storytelling, natural lighting, expressive composition';
    default:
      return 'photorealistic cinematic 35mm film still, natural lighting and textures, crisp focus, balanced cinema composition';
  }
}

function getNegativePromptForStyle(style?: string): string {
  const s = (style || 'realistic cinematic').toLowerCase();
  if (s === 'cartoon' || s === 'anime') {
    return 'blurry, lowres, ugly, deformed hands, extra limbs, watermark, signature, text, cropped, out of frame';
  }
  return 'cartoon, anime, 3d cgi render, plastic skin, wax face, deformed face, extra fingers, extra limbs, blurry, low quality, watermark, text, logo, overexposed';
}

function getDimensionsForProvider(
  aspectRatio: ImageAspectRatio,
  provider: 'ai-horde' | 'pollinations' | 'flux'
): { width: number; height: number } {
  if (provider === 'ai-horde') {
    // AI Horde zero-kudos anonymous limit requires dimensions <= 576x576 (multiples of 64)
    if (aspectRatio === '16:9' || aspectRatio === '4:3') return { width: 576, height: 384 };
    if (aspectRatio === '9:16' || aspectRatio === '3:4') return { width: 384, height: 576 };
    return { width: 512, height: 512 };
  }
  if (provider === 'pollinations') {
    if (aspectRatio === '16:9') return { width: 896, height: 512 };
    if (aspectRatio === '9:16') return { width: 512, height: 896 };
    if (aspectRatio === '4:3') return { width: 768, height: 576 };
    if (aspectRatio === '3:4') return { width: 576, height: 768 };
    return { width: 768, height: 768 };
  }
  // FLUX.1-schnell
  if (aspectRatio === '16:9') return { width: 1024, height: 576 };
  if (aspectRatio === '9:16') return { width: 576, height: 1024 };
  if (aspectRatio === '4:3') return { width: 896, height: 672 };
  if (aspectRatio === '3:4') return { width: 672, height: 896 };
  return { width: 768, height: 768 };
}

async function describeReferenceImagesWithGemini(
  referenceImages: Array<{ data: Buffer; mimeType: string }>,
  userPrompt: string
): Promise<string> {
  if (!hasGeminiApiKey() || referenceImages.length === 0) return '';
  try {
    const ai = getGeminiClient();
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
    for (const ref of referenceImages.slice(0, 2)) {
      parts.push({
        inlineData: {
          data: ref.data.toString('base64'),
          mimeType: ref.mimeType,
        },
      });
    }
    parts.push({
      text: `Extract a concise visual description (max 45 words) of the character(s), clothing, hairstyle, colors, and setting in the reference image(s) so an image generator can preserve visual continuity for this scene instruction: "${userPrompt}". Return only descriptive keywords/phrases.`,
    });
    const resp = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
    });
    return (resp.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 260);
  } catch {
    return '';
  }
}

async function validateAndSaveImageBuffer(
  buffer: Buffer,
  fallbackMime: string
): Promise<{
  filePath: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
}> {
  if (!buffer || buffer.length < 512) {
    throw new Error('Upstream provider returned an empty or invalid image payload.');
  }
  const head = buffer.subarray(0, 32).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('{') || head.startsWith('<!doctype') || head.startsWith('<html')) {
    throw new Error('Upstream provider returned text/JSON instead of binary image data.');
  }

  let ext = 'png';
  let mimeType = fallbackMime || 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    ext = 'jpg';
    mimeType = 'image/jpeg';
  } else if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    ext = 'webp';
    mimeType = 'image/webp';
  } else if (buffer[0] === 0x89 && buffer[1] === 0x50) {
    ext = 'png';
    mimeType = 'image/png';
  }

  const filename = `img_${crypto.randomUUID()}.${ext}`;
  const filePath = path.join(GENERATED_DIR, filename);
  fs.writeFileSync(filePath, buffer);

  try {
    const probed = await probeMedia(filePath);
    if (!probed.hasVideo || probed.width <= 0 || probed.height <= 0) {
      fs.unlinkSync(filePath);
      throw new Error('Generated file failed image stream verification.');
    }
    return {
      filePath,
      filename,
      mimeType,
      width: probed.width,
      height: probed.height,
      sizeBytes: probed.sizeBytes,
    };
  } catch (err) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    throw err instanceof Error ? err : new Error('Failed to verify generated image.');
  }
}

async function getActiveRealisticHordeModels(): Promise<string[] | undefined> {
  try {
    const r = await fetch('https://aihorde.net/api/v2/status/models?type=image', {
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return undefined;
    const list = (await r.json()) as Array<{ name?: string; count?: number }>;
    const preferred = [
      'Juggernaut XL',
      'EpicRealism',
      'Realistic Vision',
      'Deliberate',
      'cyberrealistic',
      'AlbedoBase XL',
      'ICBINP',
    ];
    const activeNames = new Set(
      list.filter((m) => (m.count ?? 0) > 0 && m.name).map((m) => m.name!)
    );
    const chosen = preferred.filter((p) =>
      Array.from(activeNames).some((a) => a.toLowerCase().includes(p.toLowerCase()))
    );
    if (chosen.length > 0) {
      const exactMatches = Array.from(activeNames).filter((a) =>
        preferred.some((p) => a.toLowerCase().includes(p.toLowerCase()))
      );
      return exactMatches.slice(0, 4);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function generateWithAiHorde(
  prompt: string,
  aspectRatio: ImageAspectRatio,
  negativePrompt?: string
): Promise<GenerateFreeImageResult> {
  const { width, height } = getDimensionsForProvider(aspectRatio, 'ai-horde');
  const apiKey = process.env.AI_HORDE_API_KEY?.trim() || '0000000000';
  const models = await getActiveRealisticHordeModels();
  const fullPrompt = negativePrompt ? `${prompt} ### ${negativePrompt}` : prompt;

  const submitRes = await fetch('https://aihorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: apiKey,
      'Client-Agent': 'AICinemaStudio:1.0:studio',
    },
    body: JSON.stringify({
      prompt: fullPrompt,
      ...(models && models.length > 0 ? { models } : {}),
      params: {
        width,
        height,
        steps: 24,
        cfg_scale: 7,
        n: 1,
        sampler_name: 'k_dpmpp_2m',
        karras: true,
      },
      nsfw: false,
      censor_nsfw: true,
      r2: true,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!submitRes.ok) {
    const errText = await submitRes.text();
    throw new Error(`AI Horde free image queue unavailable (${submitRes.status}): ${errText.slice(0, 160)}`);
  }

  const submitted = (await submitRes.json()) as { id?: string; message?: string };
  if (!submitted.id) {
    throw new Error(submitted.message || 'AI Horde did not return a job ID.');
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < 90000) {
    await new Promise((r) => setTimeout(r, 2500));
    const statusRes = await fetch(
      `https://aihorde.net/api/v2/generate/status/${encodeURIComponent(submitted.id)}`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (!statusRes.ok) continue;
    const status = (await statusRes.json()) as {
      done?: boolean;
      faulted?: boolean;
      generations?: Array<{ img?: string; model?: string }>;
    };
    if (status.faulted) {
      throw new Error('AI Horde worker faulted during image synthesis.');
    }
    if (status.done) {
      const gen = status.generations?.[0];
      if (!gen?.img) {
        throw new Error('AI Horde finished without returning an image.');
      }

      let imgBuffer: Buffer;
      let fallbackMime = 'image/webp';
      if (gen.img.startsWith('https://')) {
        if (!isSafeRemoteHttpsUrl(gen.img)) {
          throw new Error('Blocked unsafe image download URL from upstream provider.');
        }
        const imgRes = await fetch(gen.img, { signal: AbortSignal.timeout(25000) });
        if (!imgRes.ok) {
          throw new Error(`Failed to download AI Horde image (${imgRes.status}).`);
        }
        fallbackMime = imgRes.headers.get('content-type') || 'image/webp';
        imgBuffer = Buffer.from(await imgRes.arrayBuffer());
      } else {
        // Base64 payload fallback if r2 unavailable
        imgBuffer = Buffer.from(gen.img, 'base64');
      }

      const saved = await validateAndSaveImageBuffer(imgBuffer, fallbackMime);
      return {
        providerId: 'ai-horde-sd',
        providerName: 'AI Horde (Free Community Stable Diffusion)',
        modelName: gen.model || 'stable_diffusion',
        ...saved,
        enrichedPrompt: prompt,
      };
    }
  }

  throw new Error('AI Horde free image generation timed out waiting for a community worker.');
}

async function generateWithPollinations(
  prompt: string,
  aspectRatio: ImageAspectRatio
): Promise<GenerateFreeImageResult> {
  if (Date.now() < pollinationsCooldownUntilMs) {
    const secs = Math.ceil((pollinationsCooldownUntilMs - Date.now()) / 1000);
    throw new Error(`Pollinations free tier cooling down (${secs}s remaining).`);
  }

  const { width, height } = getDimensionsForProvider(aspectRatio, 'pollinations');
  const seed = Math.floor(Math.random() * 1000000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(
    prompt.slice(0, 420)
  )}?width=${width}&height=${height}&model=flux&nologo=true&seed=${seed}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(35000) });
  if (res.status === 402 || res.status === 429) {
    pollinationsCooldownUntilMs = Date.now() + 46000;
    const text = await res.text();
    throw new Error(`Pollinations free rate limit reached: ${text.slice(0, 140)}`);
  }
  if (!res.ok) {
    throw new Error(`Pollinations free endpoint error (${res.status}).`);
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.startsWith('image/')) {
    throw new Error(`Pollinations returned non-image response (${ct}).`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  const saved = await validateAndSaveImageBuffer(buf, ct);
  // Respect Pollinations 45s per-IP free window
  pollinationsCooldownUntilMs = Date.now() + 45000;

  return {
    providerId: 'pollinations-free',
    providerName: 'Pollinations Free Image API',
    modelName: 'pollinations-flux',
    ...saved,
    enrichedPrompt: prompt,
  };
}

async function generateWithHfFluxZeroGpu(
  prompt: string,
  aspectRatio: ImageAspectRatio
): Promise<GenerateFreeImageResult> {
  if (Date.now() < fluxCooldownUntilMs) {
    throw new Error('Hugging Face ZeroGPU FLUX quota is currently cooling down.');
  }

  const host = 'https://black-forest-labs-flux-1-schnell.hf.space';
  const metaRes = await fetch(
    'https://huggingface.co/api/spaces/black-forest-labs/FLUX.1-schnell',
    { signal: AbortSignal.timeout(6000) }
  );
  if (!metaRes.ok) {
    throw new Error('Hugging Face ZeroGPU FLUX Space metadata unreachable.');
  }
  const meta = (await metaRes.json()) as {
    private?: boolean;
    sdk?: string;
    runtime?: { stage?: string; hardware?: { current?: string | null } };
  };
  const hw = meta.runtime?.hardware?.current || '';
  if (meta.private !== false || meta.sdk !== 'gradio' || meta.runtime?.stage !== 'RUNNING' || !hw.startsWith('zero-')) {
    throw new Error('Hugging Face FLUX.1-schnell Space is not currently running on free ZeroGPU.');
  }

  const { width, height } = getDimensionsForProvider(aspectRatio, 'flux');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const hfToken = process.env.HF_TOKEN?.trim();
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;

  const postRes = await fetch(`${host}/gradio_api/call/infer`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data: [prompt, 0, true, width, height, 4] }),
    signal: AbortSignal.timeout(15000),
  });
  if (!postRes.ok) {
    fluxCooldownUntilMs = Date.now() + 10 * 60 * 1000;
    throw new Error(`ZeroGPU FLUX request failed (${postRes.status}).`);
  }
  const { event_id: eventId } = (await postRes.json()) as { event_id?: string };
  if (!eventId) {
    throw new Error('ZeroGPU FLUX returned no event ID.');
  }

  const sseRes = await fetch(`${host}/gradio_api/call/infer/${encodeURIComponent(eventId)}`, {
    headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const sseText = await sseRes.text();
  if (sseText.includes('event: error')) {
    fluxCooldownUntilMs = Date.now() + 10 * 60 * 1000;
    throw new Error('ZeroGPU FLUX quota exceeded for this IP.');
  }

  const match = sseText.match(/"url":\s*"([^"]+)"/);
  const remoteUrl = match?.[1];
  if (!remoteUrl || !isSafeRemoteHttpsUrl(remoteUrl, ['black-forest-labs-flux-1-schnell.hf.space'])) {
    throw new Error('ZeroGPU FLUX did not return a valid image URL.');
  }

  const imgRes = await fetch(remoteUrl, { signal: AbortSignal.timeout(25000) });
  if (!imgRes.ok) {
    throw new Error(`Failed to download FLUX image (${imgRes.status}).`);
  }
  const saved = await validateAndSaveImageBuffer(
    Buffer.from(await imgRes.arrayBuffer()),
    imgRes.headers.get('content-type') || 'image/webp'
  );

  return {
    providerId: 'hf-zerogpu-flux-schnell',
    providerName: 'FLUX.1-schnell (Hugging Face ZeroGPU Free)',
    modelName: 'FLUX.1-schnell',
    ...saved,
    enrichedPrompt: prompt,
  };
}

export async function getFreeImageProvidersStatus(): Promise<FreeImageStatus> {
  let hordeOk = false;
  let hordeReason = '';
  try {
    const r = await fetch('https://aihorde.net/api/v2/status/models?type=image', {
      signal: AbortSignal.timeout(5000),
    });
    hordeOk = r.ok;
    if (!r.ok) hordeReason = `HTTP ${r.status}`;
  } catch (err) {
    hordeReason = err instanceof Error ? err.message : 'Unreachable';
  }

  const pollReady = Date.now() >= pollinationsCooldownUntilMs;
  const fluxReady = Date.now() >= fluxCooldownUntilMs;

  const providers: FreeImageStatus['providers'] = [
    {
      id: 'ai-horde-sd',
      name: 'AI Horde (Free Community Stable Diffusion)',
      available: hordeOk,
      pricingConfirmedFree: true,
      reason: hordeOk ? undefined : hordeReason || 'AI Horde queue unreachable',
    },
    {
      id: 'pollinations-free',
      name: 'Pollinations Free Tier (1 img / 45s)',
      available: pollReady,
      pricingConfirmedFree: true,
      reason: pollReady
        ? undefined
        : `Cooling down (${Math.ceil((pollinationsCooldownUntilMs - Date.now()) / 1000)}s)`,
    },
    {
      id: 'hf-zerogpu-flux-schnell',
      name: 'FLUX.1-schnell (Hugging Face ZeroGPU Free)',
      available: fluxReady,
      pricingConfirmedFree: true,
      reason: fluxReady ? undefined : 'ZeroGPU free IP quota temporarily cooling down',
    },
  ];

  return {
    available: providers.some((p) => p.available),
    providers,
  };
}

export async function generateFreeOnlineImage(
  input: GenerateFreeImageInput
): Promise<GenerateFreeImageResult> {
  const basePrompt = input.prompt.trim();
  if (!basePrompt) {
    throw new Error('Image prompt is required.');
  }

  let refNotes = '';
  if (input.referenceImages && input.referenceImages.length > 0) {
    refNotes = await describeReferenceImagesWithGemini(input.referenceImages, basePrompt);
  }

  const styleDir = getStyleDirective(input.style);
  const negPrompt = getNegativePromptForStyle(input.style);
  const parts = [basePrompt];
  if (input.characterNotes?.trim()) {
    parts.push(`Character continuity: ${input.characterNotes.trim()}`);
  }
  if (refNotes) {
    parts.push(`Visual reference continuity: ${refNotes}`);
  }
  parts.push(styleDir);

  const enrichedPrompt = parts.join('. ').slice(0, 800);
  const requested = input.providerId || 'auto';

  if (requested === 'ai-horde-sd') {
    return generateWithAiHorde(enrichedPrompt, input.aspectRatio, negPrompt);
  }
  if (requested === 'pollinations-free') {
    return generateWithPollinations(enrichedPrompt, input.aspectRatio);
  }
  if (requested === 'hf-zerogpu-flux-schnell') {
    return generateWithHfFluxZeroGpu(enrichedPrompt, input.aspectRatio);
  }

  // Auto mode: try available free providers in order without ever calling paid APIs
  const errors: string[] = [];
  if (Date.now() >= fluxCooldownUntilMs) {
    try {
      return await generateWithHfFluxZeroGpu(enrichedPrompt, input.aspectRatio);
    } catch (e) {
      errors.push(`FLUX ZeroGPU: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (Date.now() >= pollinationsCooldownUntilMs) {
    try {
      return await generateWithPollinations(enrichedPrompt, input.aspectRatio);
    } catch (e) {
      errors.push(`Pollinations: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  try {
    return await generateWithAiHorde(enrichedPrompt, input.aspectRatio, negPrompt);
  } catch (e) {
    errors.push(`AI Horde: ${e instanceof Error ? e.message : String(e)}`);
  }

  throw new Error(
    `All free online image providers failed or are currently rate-limited. ${errors.join(' | ')}`
  );
}
