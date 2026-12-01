import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GENERATED_DIR } from './config.ts';
import { generateFreeOnlineImage } from './freeImageProvider.ts';
import type { AspectRatio } from './models.ts';
import { probeMedia } from './videoProcessor.ts';

export const FREE_VIDEO_UNAVAILABLE_MESSAGE =
  'Free video generation is currently unavailable. Please try again later.';

export const MAX_FREE_CLIP_SECONDS = 10;

export interface FreeProviderQuotaCheck {
  providerId: string;
  providerName: string;
  endpoint: string;
  available: boolean;
  pricingConfirmedFree: boolean;
  freeQuotaAvailable: boolean;
  maxClipSeconds: number;
  hardware?: string;
  checkedAt: string;
  reason?: string;
}

export interface GenerateFreeClipInput {
  prompt: string;
  aspectRatio: AspectRatio;
  durationSec: number;
  negativePrompt?: string;
  sourceImagePath?: string;
  providerId?: 'auto' | 'hf-zerogpu-ltx-video-distilled' | 'hf-zerogpu-wan2-1-fast';
  style?: string;
}

export interface GenerateFreeClipResult {
  providerId: string;
  providerName: string;
  filePath: string;
  filename: string;
  mimeType: string;
  requestedDurationSec: number;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  generatedKeyframePath?: string;
}

export interface FreeVideoProviderAdapter {
  id: string;
  name: string;
  endpoint: string;
  maxClipSeconds: number;
  checkAvailabilityAndQuota(): Promise<FreeProviderQuotaCheck>;
  generateClip(input: GenerateFreeClipInput): Promise<GenerateFreeClipResult>;
}

// Track per-adapter temporary ZeroGPU quota cooldowns when upstream reports quota exhaustion
const cooldownMap = new Map<string, number>();
let zeroGpuLastError = '';

export function clearFreeProviderCooldownForTest(): void {
  cooldownMap.clear();
  zeroGpuLastError = '';
}

function getCooldownUntil(id: string): number {
  return cooldownMap.get(id) ?? 0;
}

function setCooldown(id: string, detail: string, minutes = 10): void {
  cooldownMap.set(id, Date.now() + minutes * 60 * 1000);
  zeroGpuLastError = detail;
}

function isSafeRemoteHttpsUrl(rawUrl: string, allowedHostname: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && parsed.hostname === allowedHostname;
  } catch {
    return false;
  }
}

function getDimensionsForRatio(
  aspectRatio: AspectRatio,
  align = 32
): { width: number; height: number } {
  const snap = (v: number) => Math.max(256, Math.round(v / align) * align);
  if (aspectRatio === '9:16') {
    return { width: snap(416), height: snap(736) };
  }
  if (aspectRatio === '1:1') {
    return { width: snap(512), height: snap(512) };
  }
  return { width: snap(704), height: snap(512) };
}

function parseGradioSseEvents(rawSse: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  const blocks = rawSse.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    const rawData = dataLines.join('\n');
    let parsed: unknown = rawData;
    try {
      parsed = rawData ? JSON.parse(rawData) : null;
    } catch {
      parsed = rawData;
    }
    events.push({ event: eventName, data: parsed });
  }
  return events;
}

function getHfHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = process.env.HF_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function verifyPublicZeroGpuSpace(
  spaceId: string,
  host: string,
  adapterId: string,
  adapterName: string,
  maxClipSeconds: number
): Promise<FreeProviderQuotaCheck> {
  const checkedAt = new Date().toISOString();

  if (Date.now() < getCooldownUntil(adapterId)) {
    return {
      providerId: adapterId,
      providerName: adapterName,
      endpoint: host,
      available: false,
      pricingConfirmedFree: true,
      freeQuotaAvailable: false,
      maxClipSeconds,
      checkedAt,
      reason: zeroGpuLastError || FREE_VIDEO_UNAVAILABLE_MESSAGE,
    };
  }

  try {
    const metaRes = await fetch(`https://huggingface.co/api/spaces/${spaceId}`, {
      headers: getHfHeaders(),
      signal: AbortSignal.timeout(8000),
    });

    if (!metaRes.ok) {
      return {
        providerId: adapterId,
        providerName: adapterName,
        endpoint: host,
        available: false,
        pricingConfirmedFree: false,
        freeQuotaAvailable: false,
        maxClipSeconds,
        checkedAt,
        reason: `Space metadata check returned HTTP ${metaRes.status}`,
      };
    }

    const meta = (await metaRes.json()) as {
      private?: boolean;
      sdk?: string;
      runtime?: {
        stage?: string;
        hardware?: { current?: string | null; requested?: string | null };
      };
    };

    const hw = meta.runtime?.hardware?.current || '';
    const isPublicZeroGpu =
      meta.private === false &&
      meta.sdk === 'gradio' &&
      meta.runtime?.stage === 'RUNNING' &&
      hw.startsWith('zero-');

    if (!isPublicZeroGpu) {
      return {
        providerId: adapterId,
        providerName: adapterName,
        endpoint: host,
        available: false,
        pricingConfirmedFree: false,
        freeQuotaAvailable: false,
        maxClipSeconds,
        hardware: hw || meta.runtime?.stage || 'unavailable',
        checkedAt,
        reason: `Space is ${meta.runtime?.stage || 'unavailable'} (${hw || 'no ZeroGPU'})`,
      };
    }

    const queueRes = await fetch(`${host}/gradio_api/queue/status`, {
      headers: getHfHeaders(),
      signal: AbortSignal.timeout(8000),
    });

    if (!queueRes.ok) {
      return {
        providerId: adapterId,
        providerName: adapterName,
        endpoint: host,
        available: false,
        pricingConfirmedFree: true,
        freeQuotaAvailable: false,
        maxClipSeconds,
        hardware: hw,
        checkedAt,
        reason: `Gradio queue unavailable (${queueRes.status})`,
      };
    }

    return {
      providerId: adapterId,
      providerName: adapterName,
      endpoint: host,
      available: true,
      pricingConfirmedFree: true,
      freeQuotaAvailable: true,
      maxClipSeconds,
      hardware: hw,
      checkedAt,
    };
  } catch (err) {
    return {
      providerId: adapterId,
      providerName: adapterName,
      endpoint: host,
      available: false,
      pricingConfirmedFree: false,
      freeQuotaAvailable: false,
      maxClipSeconds,
      checkedAt,
      reason: err instanceof Error ? err.message : FREE_VIDEO_UNAVAILABLE_MESSAGE,
    };
  }
}

async function uploadImageToGradioSpace(
  host: string,
  imagePath: string
): Promise<Record<string, unknown>> {
  const form = new FormData();
  const imgBuf = fs.readFileSync(imagePath);
  const ext = path.extname(imagePath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  form.append('files', new Blob([imgBuf], { type: mime }), path.basename(imagePath));

  const upRes = await fetch(`${host}/gradio_api/upload`, {
    method: 'POST',
    headers: getHfHeaders(),
    body: form,
    signal: AbortSignal.timeout(25000),
  });

  if (!upRes.ok) {
    throw new Error(`Failed uploading reference image to free Space (${upRes.status}).`);
  }
  const uploadedPaths = (await upRes.json()) as string[];
  const remotePath = uploadedPaths?.[0];
  if (!remotePath) {
    throw new Error('Free Space did not return an uploaded file path.');
  }
  return {
    path: remotePath,
    meta: { _type: 'gradio.FileData' },
  };
}

async function executeGradioVideoCall(params: {
  adapterId: string;
  adapterName: string;
  host: string;
  endpointPath: string;
  payloadData: unknown[];
  requestedDurationSec: number;
}): Promise<GenerateFreeClipResult> {
  const postRes = await fetch(`${params.host}${params.endpointPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getHfHeaders(),
    },
    body: JSON.stringify({ data: params.payloadData }),
    signal: AbortSignal.timeout(20000),
  });

  if (!postRes.ok) {
    if (postRes.status === 429 || postRes.status === 503) {
      setCooldown(params.adapterId, `Upstream Space HTTP ${postRes.status} (quota/busy)`);
    }
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const { event_id: eventId } = (await postRes.json()) as { event_id?: string };
  if (!eventId) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const sseRes = await fetch(
    `${params.host}${params.endpointPath}/${encodeURIComponent(eventId)}`,
    {
      headers: getHfHeaders(),
      signal: AbortSignal.timeout(150000),
    }
  );

  if (!sseRes.ok) {
    if (sseRes.status === 429 || sseRes.status === 503) {
      setCooldown(params.adapterId, `Upstream SSE HTTP ${sseRes.status}`);
    }
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const sseText = await sseRes.text();
  const events = parseGradioSseEvents(sseText);

  const errEvt = events.find((e) => e.event === 'error');
  if (errEvt) {
    const errDetail =
      errEvt.data && typeof errEvt.data === 'object' && 'error' in errEvt.data
        ? String((errEvt.data as { error?: string }).error || '')
        : String(errEvt.data || '');
    const cleanDetail = errDetail.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    setCooldown(
      params.adapterId,
      cleanDetail || 'ZeroGPU free IP quota exhausted (try adding free HF_TOKEN or retry later)'
    );
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const completeEvt = events.find((e) => e.event === 'complete');
  if (!completeEvt || !Array.isArray(completeEvt.data)) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const firstOut = completeEvt.data[0] as
    | { video?: { url?: string; path?: string }; url?: string }
    | undefined;
  const remoteUrl = firstOut?.video?.url || firstOut?.url;
  if (!remoteUrl || !isSafeRemoteHttpsUrl(remoteUrl, new URL(params.host).hostname)) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const fileRes = await fetch(remoteUrl, {
    headers: getHfHeaders(),
    signal: AbortSignal.timeout(60000),
  });
  if (!fileRes.ok) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const mp4Buffer = Buffer.from(await fileRes.arrayBuffer());
  if (mp4Buffer.length < 1024) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  const filename = `free_clip_${crypto.randomUUID()}.mp4`;
  const filePath = path.join(GENERATED_DIR, filename);
  fs.writeFileSync(filePath, mp4Buffer);

  // Real MP4 verification via ffprobe — never assume requested duration!
  const probed = await probeMedia(filePath);
  if (!probed.durationSec || probed.durationSec <= 0 || probed.width <= 0) {
    fs.unlinkSync(filePath);
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }

  return {
    providerId: params.adapterId,
    providerName: params.adapterName,
    filePath,
    filename,
    mimeType: 'video/mp4',
    requestedDurationSec: params.requestedDurationSec,
    durationSec: probed.durationSec,
    width: probed.width,
    height: probed.height,
    sizeBytes: probed.sizeBytes,
  };
}

const LTX_SPACE_ID = 'Lightricks/ltx-video-distilled';
const LTX_HOST = 'https://lightricks-ltx-video-distilled.hf.space';

export const ltxZeroGpuAdapter: FreeVideoProviderAdapter = {
  id: 'hf-zerogpu-ltx-video-distilled',
  name: 'LTX-Video Distilled (Hugging Face ZeroGPU Free)',
  endpoint: LTX_HOST,
  maxClipSeconds: MAX_FREE_CLIP_SECONDS,

  async checkAvailabilityAndQuota(): Promise<FreeProviderQuotaCheck> {
    return verifyPublicZeroGpuSpace(
      LTX_SPACE_ID,
      LTX_HOST,
      this.id,
      this.name,
      this.maxClipSeconds
    );
  },

  async generateClip(input: GenerateFreeClipInput): Promise<GenerateFreeClipResult> {
    const status = await this.checkAvailabilityAndQuota();
    if (!status.available || !status.pricingConfirmedFree || !status.freeQuotaAvailable) {
      throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
    }

    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error('Enter a prompt to generate a free video clip.');
    }

    const requested = Math.max(1, Math.min(MAX_FREE_CLIP_SECONDS, Number(input.durationSec) || 5));
    // LTX-Video-Distilled accepts [0.3 .. 8.5]s; actual probed MP4 duration will be returned honestly
    const providerDuration = Math.min(8.5, requested);
    const { width, height } = getDimensionsForRatio(input.aspectRatio, 32);
    const negPrompt =
      input.negativePrompt?.trim() ||
      'worst quality, inconsistent motion, blurry, jittery, distorted, watermark, text';

    let endpointPath = '/gradio_api/call/text_to_video';
    let payloadData: unknown[];

    if (input.sourceImagePath && fs.existsSync(input.sourceImagePath)) {
      const uploadedFileData = await uploadImageToGradioSpace(LTX_HOST, input.sourceImagePath);
      endpointPath = '/gradio_api/call/image_to_video';
      payloadData = [
        prompt,
        negPrompt,
        uploadedFileData,
        null,
        height,
        width,
        'image-to-video',
        providerDuration,
        9,
        42,
        true,
        1,
        true,
      ];
    } else {
      payloadData = [
        prompt,
        negPrompt,
        null,
        null,
        height,
        width,
        'text-to-video',
        providerDuration,
        9,
        42,
        true,
        1,
        true,
      ];
    }

    return executeGradioVideoCall({
      adapterId: this.id,
      adapterName: this.name,
      host: LTX_HOST,
      endpointPath,
      payloadData,
      requestedDurationSec: requested,
    });
  },
};

const WAN_SPACE_ID = 'multimodalart/wan2-1-fast';
const WAN_HOST = 'https://multimodalart-wan2-1-fast.hf.space';

export const wanFastZeroGpuAdapter: FreeVideoProviderAdapter = {
  id: 'hf-zerogpu-wan2-1-fast',
  name: 'Wan 2.1 Fast I2V (Hugging Face ZeroGPU Free)',
  endpoint: WAN_HOST,
  maxClipSeconds: 5,

  async checkAvailabilityAndQuota(): Promise<FreeProviderQuotaCheck> {
    return verifyPublicZeroGpuSpace(
      WAN_SPACE_ID,
      WAN_HOST,
      this.id,
      this.name,
      this.maxClipSeconds
    );
  },

  async generateClip(input: GenerateFreeClipInput): Promise<GenerateFreeClipResult> {
    const status = await this.checkAvailabilityAndQuota();
    if (!status.available || !status.pricingConfirmedFree || !status.freeQuotaAvailable) {
      throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
    }

    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error('Enter a prompt to generate a free video clip.');
    }

    const requested = Math.max(1, Math.min(MAX_FREE_CLIP_SECONDS, Number(input.durationSec) || 5));
    // Wan 2.1 Fast supports up to 5s image-to-video
    const wanDuration = Math.max(2, Math.min(5, requested));
    const { width, height } = getDimensionsForRatio(input.aspectRatio, 32);

    let keyframePath = input.sourceImagePath;
    let generatedKeyframePath: string | undefined;

    if (!keyframePath || !fs.existsSync(keyframePath)) {
      // Generate a real free online keyframe image first so Wan I2V can animate it
      const imgRes = await generateFreeOnlineImage({
        prompt,
        style: input.style || 'Cinematic',
        aspectRatio: input.aspectRatio,
        providerId: 'auto',
      });
      keyframePath = imgRes.filePath;
      generatedKeyframePath = imgRes.filePath;
    }

    const uploadedImage = await uploadImageToGradioSpace(WAN_HOST, keyframePath);
    const negPrompt =
      input.negativePrompt?.trim() ||
      'worst quality, low quality, blurry, jittery, distorted, watermark, text, static picture';

    const payloadData = [
      uploadedImage,
      prompt,
      Math.min(896, Math.max(128, height)),
      Math.min(896, Math.max(128, width)),
      negPrompt,
      wanDuration,
      1,
      4,
      42,
      true,
    ];

    const result = await executeGradioVideoCall({
      adapterId: this.id,
      adapterName: this.name,
      host: WAN_HOST,
      endpointPath: '/gradio_api/call/generate_video',
      payloadData,
      requestedDurationSec: requested,
    });

    return {
      ...result,
      generatedKeyframePath,
    };
  },
};

export const FREE_VIDEO_PROVIDERS: FreeVideoProviderAdapter[] = [
  ltxZeroGpuAdapter,
  wanFastZeroGpuAdapter,
];

export async function getFreeVideoProviderStatus(): Promise<{
  available: boolean;
  maxClipSeconds: number;
  message: string;
  providers: FreeProviderQuotaCheck[];
  lastError?: string;
}> {
  const checks = await Promise.all(
    FREE_VIDEO_PROVIDERS.map((p) => p.checkAvailabilityAndQuota())
  );
  const active = checks.find((c) => c.available && c.pricingConfirmedFree && c.freeQuotaAvailable);
  return {
    available: Boolean(active),
    maxClipSeconds: MAX_FREE_CLIP_SECONDS,
    message: active
      ? `Connected to ${active.providerName} (free community quota verified)`
      : zeroGpuLastError
        ? `${FREE_VIDEO_UNAVAILABLE_MESSAGE} (${zeroGpuLastError})`
        : FREE_VIDEO_UNAVAILABLE_MESSAGE,
    providers: checks,
    lastError: zeroGpuLastError || undefined,
  };
}

export async function generateOnlineFreeClip(
  input: GenerateFreeClipInput
): Promise<GenerateFreeClipResult> {
  const ordered =
    input.providerId && input.providerId !== 'auto'
      ? FREE_VIDEO_PROVIDERS.filter((p) => p.id === input.providerId)
      : FREE_VIDEO_PROVIDERS;

  let attempted = false;
  for (const provider of ordered) {
    const check = await provider.checkAvailabilityAndQuota();
    if (!check.available || !check.pricingConfirmedFree || !check.freeQuotaAvailable) {
      continue;
    }
    attempted = true;
    try {
      return await provider.generateClip(input);
    } catch (err) {
      // Only try next free adapter when auto-routing
      if (input.providerId && input.providerId !== 'auto') {
        throw err;
      }
    }
  }

  if (!attempted) {
    throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
  }
  throw new Error(FREE_VIDEO_UNAVAILABLE_MESSAGE);
}
