import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { probeMedia } from './videoProcessor.ts';

export interface LipSyncStatus {
  available: boolean;
  providerId: string;
  providerName: string;
  pricingConfirmedFree: boolean;
  freeQuotaAvailable: boolean;
  reason: string;
  honestDisclosure: string;
  checkedAt: string;
}

export interface LipSyncAttemptResult {
  applied: boolean;
  outputPath: string;
  providerName: string;
  statusLabel: string;
  reason: string;
}

const LIP_SYNC_CANDIDATES = [
  {
    spaceId: 'vinthony/SadTalker',
    host: 'https://vinthony-sadtalker.hf.space',
    providerId: 'hf-zerogpu-sadtalker',
    providerName: 'SadTalker (Hugging Face Free Space)',
  },
  {
    spaceId: 'fffiloni/SadTalker',
    host: 'https://fffiloni-sadtalker.hf.space',
    providerId: 'hf-zerogpu-fffiloni-sadtalker',
    providerName: 'SadTalker Community Space (HF Free)',
  },
];

const HONEST_DISCLOSURE =
  'Neural lip-motion rendering requires an active free-quota ZeroGPU lip-sync Space (e.g., SadTalker/MuseTalk) or a configured external lip-sync service. When unavailable, AI Cinema Studio synchronizes exact timestamped dialogue speech, character visual framing, and dialogue subtitles honestly without claiming neural lip animation.';

function getHfHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = process.env.HF_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function getLipSyncStatus(): Promise<LipSyncStatus> {
  const checkedAt = new Date().toISOString();
  let lastReason = 'No active ZeroGPU lip-sync Space has free quota reachable right now.';

  for (const candidate of LIP_SYNC_CANDIDATES) {
    try {
      const metaRes = await fetch(`https://huggingface.co/api/spaces/${candidate.spaceId}`, {
        headers: getHfHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (!metaRes.ok) {
        lastReason = `${candidate.providerName}: metadata returned HTTP ${metaRes.status}`;
        continue;
      }
      const meta = (await metaRes.json()) as {
        private?: boolean;
        sdk?: string;
        runtime?: {
          stage?: string;
          hardware?: { current?: string | null };
        };
      };
      const hw = meta.runtime?.hardware?.current || '';
      const isPublicRunningZero =
        meta.private === false &&
        meta.sdk === 'gradio' &&
        meta.runtime?.stage === 'RUNNING' &&
        (hw.startsWith('zero-') || hw.includes('t4') || hw.includes('a10'));

      if (!isPublicRunningZero) {
        lastReason = `${candidate.providerName} is ${meta.runtime?.stage || 'stopped'} (${hw || 'no GPU'})`;
        continue;
      }

      const qRes = await fetch(`${candidate.host}/gradio_api/queue/status`, {
        headers: getHfHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (!qRes.ok) {
        lastReason = `${candidate.providerName} Gradio queue unavailable (HTTP ${qRes.status})`;
        continue;
      }

      // Public ZeroGPU SadTalker without a user token frequently enforces strict anonymous IP quota limits;
      // probe /gradio_api/info to confirm endpoint contract exists before claiming availability.
      const infoRes = await fetch(`${candidate.host}/gradio_api/info`, {
        headers: getHfHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (!infoRes.ok) {
        lastReason = `${candidate.providerName} API schema unavailable (HTTP ${infoRes.status})`;
        continue;
      }

      return {
        available: true,
        providerId: candidate.providerId,
        providerName: candidate.providerName,
        pricingConfirmedFree: true,
        freeQuotaAvailable: true,
        reason: `Free community space ${candidate.spaceId} is RUNNING (${hw}).`,
        honestDisclosure: HONEST_DISCLOSURE,
        checkedAt,
      };
    } catch (err) {
      lastReason = `${candidate.providerName}: ${err instanceof Error ? err.message : 'unreachable'}`;
    }
  }

  return {
    available: false,
    providerId: 'none',
    providerName: 'Unavailable (Requires Free-Quota Lip-Sync Service)',
    pricingConfirmedFree: false,
    freeQuotaAvailable: false,
    reason: lastReason,
    honestDisclosure: HONEST_DISCLOSURE,
    checkedAt,
  };
}

export async function attemptFreeLipSync(params: {
  sourceImagePath: string;
  audioPath: string;
  outputPath: string;
}): Promise<LipSyncAttemptResult> {
  const status = await getLipSyncStatus();
  if (!status.available || !status.freeQuotaAvailable) {
    return {
      applied: false,
      outputPath: '',
      providerName: status.providerName,
      statusLabel: 'unavailable',
      reason: status.reason,
    };
  }

  if (!fs.existsSync(params.sourceImagePath) || !fs.existsSync(params.audioPath)) {
    return {
      applied: false,
      outputPath: '',
      providerName: status.providerName,
      statusLabel: 'skipped_missing_input',
      reason: 'Source portrait or speech audio missing for lip-sync.',
    };
  }

  // Attempt SadTalker Gradio 4+ upload & inference; safely falls back to honest unavailable status on ZeroGPU IP quota error
  const candidate = LIP_SYNC_CANDIDATES.find((c) => c.providerId === status.providerId);
  if (!candidate) {
    return {
      applied: false,
      outputPath: '',
      providerName: status.providerName,
      statusLabel: 'unavailable',
      reason: status.reason,
    };
  }

  try {
    const form = new FormData();
    form.append(
      'files',
      new Blob([fs.readFileSync(params.sourceImagePath)], { type: 'image/png' }),
      path.basename(params.sourceImagePath)
    );
    form.append(
      'files',
      new Blob([fs.readFileSync(params.audioPath)], { type: 'audio/wav' }),
      path.basename(params.audioPath)
    );

    const upRes = await fetch(`${candidate.host}/gradio_api/upload`, {
      method: 'POST',
      headers: getHfHeaders(),
      body: form,
      signal: AbortSignal.timeout(20000),
    });
    if (!upRes.ok) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: `Lip-sync upload rejected (HTTP ${upRes.status}).`,
      };
    }

    const uploaded = (await upRes.json()) as string[];
    if (!Array.isArray(uploaded) || uploaded.length < 2) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: 'Lip-sync upload did not return both image and audio paths.',
      };
    }

    const callRes = await fetch(`${candidate.host}/gradio_api/call/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getHfHeaders() },
      body: JSON.stringify({
        data: [
          { path: uploaded[0], meta: { _type: 'gradio.FileData' } },
          { path: uploaded[1], meta: { _type: 'gradio.FileData' } },
          'crop',
          true,
          false,
          0,
          '256',
          'full',
        ],
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!callRes.ok) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: `Free lip-sync quota/endpoint unavailable (HTTP ${callRes.status}).`,
      };
    }

    const { event_id: eventId } = (await callRes.json()) as { event_id?: string };
    if (!eventId) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: 'No Gradio event ID returned.',
      };
    }

    const sseRes = await fetch(
      `${candidate.host}/gradio_api/call/test/${encodeURIComponent(eventId)}`,
      { headers: getHfHeaders(), signal: AbortSignal.timeout(90000) }
    );
    const sseText = await sseRes.text();
    const match = sseText.match(/https:\/\/[a-zA-Z0-9._/-]+\.mp4/);
    if (!sseRes.ok || sseText.includes('event: error') || !match) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: 'Free ZeroGPU lip-sync quota unavailable or requires dedicated GPU endpoint.',
      };
    }

    const parsedUrl = new URL(match[0]);
    if (parsedUrl.hostname !== new URL(candidate.host).hostname) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: 'Rejected mismatched lip-sync output host.',
      };
    }

    const videoRes = await fetch(parsedUrl.toString(), {
      headers: getHfHeaders(),
      signal: AbortSignal.timeout(45000),
    });
    if (!videoRes.ok) {
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: `Lip-sync video fetch returned HTTP ${videoRes.status}.`,
      };
    }

    const tmpOut = `${params.outputPath}.${crypto.randomUUID().slice(0, 6)}.mp4`;
    fs.writeFileSync(tmpOut, Buffer.from(await videoRes.arrayBuffer()));
    const probed = await probeMedia(tmpOut);
    if (!probed.hasVideo || probed.durationSec <= 0) {
      fs.unlinkSync(tmpOut);
      return {
        applied: false,
        outputPath: '',
        providerName: candidate.providerName,
        statusLabel: 'unavailable',
        reason: 'Lip-sync output failed MP4 verification.',
      };
    }
    fs.renameSync(tmpOut, params.outputPath);
    return {
      applied: true,
      outputPath: params.outputPath,
      providerName: candidate.providerName,
      statusLabel: 'applied',
      reason: `Lip-sync applied via ${candidate.providerName}.`,
    };
  } catch (err) {
    return {
      applied: false,
      outputPath: '',
      providerName: status.providerName,
      statusLabel: 'unavailable',
      reason: err instanceof Error ? err.message : 'Free lip-sync provider unavailable.',
    };
  }
}
