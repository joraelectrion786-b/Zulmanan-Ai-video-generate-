import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  DATA_DIR,
  EXPORTS_DIR,
  GENERATED_DIR,
  TEMP_DIR,
  UPLOADS_DIR,
  resolveSafePath,
  signOwnerToken,
  verifyOwnerToken,
} from './server/config.ts';
import { db, logUsage, nowIso } from './server/db.ts';
import {
  analyzeAudioAndBuildScenes,
  analyzeReferenceVideoForScenes,
  classifyGeminiError,
  generateDialogueStoryPackage,
  generateMusicVideoScenes,
  generateScriptBreakdown,
  generateSpeechWithGemini,
  generateStoryAndScenes,
  getGeminiClient,
  hasGeminiApiKey,
  probeGeminiHealth,
  transcribeAudioWithGemini,
} from './server/gemini.ts';
import {
  cancelJob,
  createJobRecord,
  mergeCompletedJobScenes,
  recoverInterruptedJobs,
  resumeJob,
  retrySingleScene,
  startBackgroundJob,
  type CharacterVoiceAssignment,
  type JobSceneInput,
} from './server/jobManager.ts';
import {
  AI_MODELS,
  MUSIC_CATEGORIES,
  MUSIC_INSTRUMENTS,
  MUSIC_INTENSITIES,
  SUPPORTED_LANGUAGES,
  TTS_VOICES,
  VIDEO_STYLES,
  calculateRequiredClips,
  getProviderLimitationDisclosure,
  getResolutionDimensions,
  validateVideoModelRequest,
  type AspectRatio,
  type TierMode,
  type VideoGenerationMode,
  type VideoQuality,
} from './server/models.ts';
import {
  generateFreeOnlineImage,
  getFreeImageProvidersStatus,
  type FreeImageProviderId,
  type ImageAspectRatio,
} from './server/freeImageProvider.ts';
import {
  FREE_VIDEO_UNAVAILABLE_MESSAGE,
  MAX_FREE_CLIP_SECONDS,
  generateOnlineFreeClip,
  getFreeVideoProviderStatus,
} from './server/freeVideoProvider.ts';
import { getLipSyncStatus } from './server/lipSyncProvider.ts';
import {
  analyzeAudioBeats,
  checkFfmpegStatus,
  generateProceduralSoundbed,
  probeMedia,
  processAudioAdjustments,
  renderImageToMotionClip,
  renderTimelineToMp4,
  type SubtitleCue,
  type TimelineClipInput,
} from './server/videoProcessor.ts';
import {
  InsufficientFootageError,
  addAssetToSeries,
  combineSeriesVideo,
  getSeriesItems,
  listSeriesForOwner,
  type SeriesDurationMode,
} from './server/seriesService.ts';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

// Rate limiters
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many AI studio requests. Please wait a moment and try again.' },
});

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

interface AuthedRequest extends Request {
  ownerId?: string;
  studioToken?: string;
}

function attachSession(req: AuthedRequest, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req.headers.cookie);
  const headerToken =
    typeof req.headers['x-studio-token'] === 'string'
      ? req.headers['x-studio-token']
      : undefined;
  const queryToken =
    typeof req.query.st === 'string' ? req.query.st : undefined;

  const candidate = headerToken || cookies.studio_sid || queryToken;
  let ownerId = verifyOwnerToken(candidate);
  let token = candidate || '';

  if (!ownerId) {
    ownerId = `studio_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    token = signOwnerToken(ownerId);
    const isHttps =
      req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
    res.cookie('studio_sid', token, {
      httpOnly: true,
      sameSite: isHttps ? 'none' : 'lax',
      secure: isHttps,
      partitioned: isHttps,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
  }

  req.ownerId = ownerId;
  req.studioToken = token;
  next();
}

app.use('/api', attachSession);

// Multer secure upload configuration
const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/mp4',
  'audio/webm',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
      const safeExt = ext || '.bin';
      cb(null, `up_${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: {
    fileSize: 120 * 1024 * 1024, // 120MB max
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      cb(new Error(`Unsupported file MIME type: ${file.mimetype}`));
      return;
    }
    cb(null, true);
  },
});

function inferAssetKind(mime: string): 'image' | 'audio' | 'video' {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  return 'video';
}

function getDirSizeBytes(dirPath: string): number {
  let total = 0;
  if (!fs.existsSync(dirPath)) return 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirSizeBytes(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

// 1. Session & Settings
app.get('/api/session', (req: AuthedRequest, res: Response) => {
  res.json({
    ownerId: req.ownerId,
    token: req.studioToken,
    geminiConfigured: hasGeminiApiKey(),
  });
});

app.get('/api/settings', (req: AuthedRequest, res: Response) => {
  const row = db
    .prepare(`SELECT * FROM settings WHERE owner_id = ?`)
    .get(req.ownerId!) as Record<string, unknown> | undefined;

  if (!row) {
    const defaults = {
      owner_id: req.ownerId!,
      ui_language: 'en',
      theme: 'cinema',
      default_quality: '720p',
      default_aspect_ratio: '16:9',
      default_narration_language: 'en',
      tier_mode: 'free',
      auto_series_id: '',
      updated_at: nowIso(),
    };
    db.prepare(
      `INSERT INTO settings (owner_id, ui_language, theme, default_quality, default_aspect_ratio, default_narration_language, tier_mode, auto_series_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      defaults.owner_id,
      defaults.ui_language,
      defaults.theme,
      defaults.default_quality,
      defaults.default_aspect_ratio,
      defaults.default_narration_language,
      defaults.tier_mode,
      defaults.auto_series_id,
      defaults.updated_at
    );
    res.json(defaults);
    return;
  }
  res.json(row);
});

app.put('/api/settings', (req: AuthedRequest, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const uiLang = body.ui_language === 'ur' ? 'ur' : 'en';
  const theme = body.theme === 'midnight' ? 'midnight' : 'cinema';
  const quality = ['480p', '720p', '1080p', '2K', '4K'].includes(String(body.default_quality))
    ? String(body.default_quality)
    : '720p';
  const ratio = ['16:9', '9:16', '1:1'].includes(String(body.default_aspect_ratio))
    ? String(body.default_aspect_ratio)
    : '16:9';
  const narrLang = String(body.default_narration_language || 'en').slice(0, 10);
  const tierMode = 'free';
  let autoSeriesId =
    typeof body.auto_series_id === 'string' ? body.auto_series_id.trim().slice(0, 80) : '';
  if (autoSeriesId) {
    const validSeries = db
      .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
      .get(autoSeriesId, req.ownerId!);
    if (!validSeries) autoSeriesId = '';
  }

  db.prepare(
    `INSERT INTO settings (owner_id, ui_language, theme, default_quality, default_aspect_ratio, default_narration_language, tier_mode, auto_series_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       ui_language = excluded.ui_language,
       theme = excluded.theme,
       default_quality = excluded.default_quality,
       default_aspect_ratio = excluded.default_aspect_ratio,
       default_narration_language = excluded.default_narration_language,
       tier_mode = excluded.tier_mode,
       auto_series_id = excluded.auto_series_id,
       updated_at = excluded.updated_at`
  ).run(req.ownerId!, uiLang, theme, quality, ratio, narrLang, tierMode, autoSeriesId, nowIso());

  const updated = db
    .prepare(`SELECT * FROM settings WHERE owner_id = ?`)
    .get(req.ownerId!);
  res.json(updated);
});

// 2. Models & Capabilities
app.get('/api/models', async (_req: Request, res: Response) => {
  const keyConfigured = hasGeminiApiKey();
  const [freeVideoStatus, freeImageStatus] = await Promise.all([
    getFreeVideoProviderStatus(),
    getFreeImageProvidersStatus(),
  ]);
  const modelsWithStatus = AI_MODELS.map((m) => {
    let available = keyConfigured;
    if (m.provider === 'Local FFmpeg Engine') {
      available = true;
    } else if (m.category === 'image') {
      const match = freeImageStatus.providers.find((p) => p.id === m.id);
      available = match ? match.available : freeImageStatus.available;
    } else if (m.provider === 'Hugging Face ZeroGPU' && m.category === 'video') {
      const match = freeVideoStatus.providers.find((p) => p.providerId === m.id);
      available = match ? match.available : freeVideoStatus.available;
    }
    return { ...m, available };
  });
  res.json({
    models: modelsWithStatus,
    styles: VIDEO_STYLES,
    languages: SUPPORTED_LANGUAGES,
    voices: TTS_VOICES,
    musicCategories: MUSIC_CATEGORIES,
    musicInstruments: MUSIC_INSTRUMENTS,
    musicIntensities: MUSIC_INTENSITIES,
    geminiKeyConfigured: keyConfigured,
  });
});

// 3. System Health & Honest Free Capability Checks
app.get('/api/health', async (_req: Request, res: Response) => {
  const [gemini, ffmpeg, freeVideoProvider, freeImageProvider, lipSync] = await Promise.all([
    probeGeminiHealth(),
    checkFfmpegStatus(),
    getFreeVideoProviderStatus(),
    getFreeImageProvidersStatus(),
    getLipSyncStatus(),
  ]);

  let storageOk = false;
  let storageBytes = 0;
  try {
    const probeFile = path.join(TEMP_DIR, `.health_${Date.now()}`);
    fs.writeFileSync(probeFile, 'ok');
    fs.unlinkSync(probeFile);
    storageOk = true;
    storageBytes = getDirSizeBytes(DATA_DIR);
  } catch {
    storageOk = false;
  }

  const dbRow = db.prepare(`SELECT COUNT(*) AS count FROM projects`).get() as {
    count: number;
  };

  res.json({
    checkedAt: nowIso(),
    gemini,
    freeVideoProvider: {
      available: freeVideoProvider.available,
      maxClipSeconds: freeVideoProvider.maxClipSeconds,
      message: freeVideoProvider.message,
      providers: freeVideoProvider.providers,
      lastError: freeVideoProvider.lastError,
    },
    imageProvider: {
      models: freeImageProvider.providers.filter((p) => p.available).map((p) => p.name),
      configured: freeImageProvider.available,
      requiresPaidTier: false,
      providers: freeImageProvider.providers,
    },
    lipSync,
    videoProcessing: ffmpeg,
    storage: {
      ok: storageOk,
      dataDir: DATA_DIR,
      usedBytes: storageBytes,
      projectCount: dbRow.count,
    },
  });
});

app.get('/api/free-image/status', async (_req: Request, res: Response) => {
  const status = await getFreeImageProvidersStatus();
  res.json(status);
});

app.get('/api/lip-sync/status', async (_req: Request, res: Response) => {
  const status = await getLipSyncStatus();
  res.json(status);
});

app.get('/api/capabilities/free', async (_req: Request, res: Response) => {
  const [video, image, lipSync, gemini] = await Promise.all([
    getFreeVideoProviderStatus(),
    getFreeImageProvidersStatus(),
    getLipSyncStatus(),
    probeGeminiHealth(),
  ]);
  res.json({
    checkedAt: nowIso(),
    paidApisDisabled: true,
    storyAndDialoguePlanning: {
      available: gemini.connected,
      model: 'gemini-4-hydrogen',
      freeQuota: true,
    },
    voiceSynthesis: {
      available: gemini.connected,
      ttsModels: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'],
      biometricVoiceCloningAvailable: false,
      disclosure:
        'MY VOICE records & stores your own consent-confirmed voice reference alongside custom speed, pitch, and delivery profiles powered by Gemini TTS + FFmpeg. True neural zero-shot voice cloning from an audio sample is not enabled because no free biometric cloning endpoint is configured.',
    },
    lipSync,
    freeOnlineVideo: video,
    freeOnlineImage: image,
    musicStudio: {
      available: true,
      categories: MUSIC_CATEGORIES,
      instruments: MUSIC_INSTRUMENTS,
      intensities: MUSIC_INTENSITIES,
      vocalMusicDisclosure:
        'Generates multi-layer instrumental scores across 11 categories via free FFmpeg synthesis, or mixes user-uploaded MP3/WAV tracks. Paid AI vocal song APIs are not invoked.',
    },
  });
});

// 3b. Online Free Video Generation Only (<= 10s single clip + multi-clip MP4 merger)
app.get('/api/free-video/status', async (_req: Request, res: Response) => {
  const status = await getFreeVideoProviderStatus();
  res.json(status);
});

app.post('/api/free-video/generate', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      prompt?: string;
      aspectRatio?: AspectRatio;
      durationSec?: number;
      style?: string;
      sourceImageAssetId?: string;
      providerId?: 'auto' | 'hf-zerogpu-ltx-video-distilled' | 'hf-zerogpu-wan2-1-fast';
      engineMode?: 'online' | 'keyframe_motion';
      quality?: VideoQuality;
      cameraMotion?: string;
      title?: string;
    };

    const rawPrompt = (body.prompt || '').trim();
    if (!rawPrompt) {
      res.status(400).json({ error: 'Enter a prompt for the free video clip.' });
      return;
    }

    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const requestedDurationSec = Math.max(
      2,
      Math.min(MAX_FREE_CLIP_SECONDS, Number(body.durationSec) || MAX_FREE_CLIP_SECONDS)
    );
    const fullPrompt = body.style ? `${rawPrompt}, ${body.style} style` : rawPrompt;

    let sourceImagePath: string | undefined;
    if (body.sourceImageAssetId) {
      const imgRow = db
        .prepare(`SELECT file_path FROM assets WHERE id = ? AND owner_id = ?`)
        .get(body.sourceImageAssetId, req.ownerId!) as { file_path: string } | undefined;
      if (imgRow && fs.existsSync(imgRow.file_path)) {
        sourceImagePath = imgRow.file_path;
      }
    }

    let generatedAssetFile = '';
    let generatedFilename = '';
    let actualDurationSec = 0;
    let width = 0;
    let height = 0;
    let sizeBytes = 0;
    let usedProviderId = '';
    let usedProviderName = '';

    if (body.engineMode === 'keyframe_motion') {
      // Explicit Free AI Keyframe + exact 10s HD FFmpeg Motion mode
      let keyframePath = sourceImagePath;
      if (!keyframePath) {
        const img = await generateFreeOnlineImage({
          prompt: rawPrompt,
          style: body.style || 'Cinematic',
          aspectRatio: aspectRatio as ImageAspectRatio,
          providerId: 'auto',
        });
        keyframePath = img.filePath;
      }
      const dims = getResolutionDimensions(body.quality || '720p', aspectRatio);
      generatedFilename = `motion_clip_${crypto.randomUUID()}.mp4`;
      generatedAssetFile = path.join(GENERATED_DIR, generatedFilename);
      const probed = await renderImageToMotionClip({
        imagePath: keyframePath,
        outputPath: generatedAssetFile,
        durationSec: requestedDurationSec,
        width: dims.width,
        height: dims.height,
        cameraMotion: body.cameraMotion || 'zoom_in',
        motionIntensity: 'medium',
      });
      actualDurationSec = probed.durationSec;
      width = probed.width;
      height = probed.height;
      sizeBytes = probed.sizeBytes;
      usedProviderId = 'ffmpeg-motion-renderer';
      usedProviderName = 'Free AI Keyframe + FFmpeg Cinema Motion';
    } else {
      const generated = await generateOnlineFreeClip({
        prompt: fullPrompt,
        aspectRatio,
        durationSec: requestedDurationSec,
        sourceImagePath,
        providerId: body.providerId || 'auto',
        style: body.style,
      });
      generatedAssetFile = generated.filePath;
      generatedFilename = generated.filename;
      actualDurationSec = generated.durationSec;
      width = generated.width;
      height = generated.height;
      sizeBytes = generated.sizeBytes;
      usedProviderId = generated.providerId;
      usedProviderName = generated.providerName;
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    const clipTitle = (body.title || rawPrompt.slice(0, 64)).trim();
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'video', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      clipTitle,
      generatedFilename,
      generatedAssetFile,
      sizeBytes,
      actualDurationSec,
      width,
      height,
      JSON.stringify({
        providerId: usedProviderId,
        providerName: usedProviderName,
        requestedDurationSec,
        actualDurationSec,
        aspectRatio,
        prompt: rawPrompt,
        freeOnline: true,
      }),
      nowIso()
    );

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: usedProviderName,
      modelId: usedProviderId,
      operation: 'free_video_generate',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({
      asset,
      providerId: usedProviderId,
      providerName: usedProviderName,
      requestedDurationSec,
      actualDurationSec,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : FREE_VIDEO_UNAVAILABLE_MESSAGE;
    const isUnavailable = msg === FREE_VIDEO_UNAVAILABLE_MESSAGE;
    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Hugging Face ZeroGPU',
      modelId: 'hf-zerogpu-ltx-video-distilled',
      operation: 'free_video_generate',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'error',
      errorDetail: msg,
    });
    res.status(isUnavailable ? 503 : 400).json({
      error: isUnavailable ? FREE_VIDEO_UNAVAILABLE_MESSAGE : msg,
      available: false,
    });
  }
});

app.post('/api/free-video/merge', async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      clipAssetIds?: string[];
      title?: string;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
      mergeMode?: 'quick' | 'cinematic';
    };

    if (!Array.isArray(body.clipAssetIds) || body.clipAssetIds.length === 0) {
      res.status(400).json({ error: 'Select or generate at least one clip before merging.' });
      return;
    }

    const mergeMode: 'quick' | 'cinematic' =
      body.mergeMode === 'quick' ? 'quick' : 'cinematic';
    const resolvedClips: TimelineClipInput[] = [];
    for (const clipId of body.clipAssetIds) {
      const row = db
        .prepare(`SELECT id, file_path, duration_sec, kind FROM assets WHERE id = ? AND owner_id = ?`)
        .get(clipId, req.ownerId!) as
        | { id: string; file_path: string; duration_sec: number; kind: string }
        | undefined;
      if (!row || !fs.existsSync(row.file_path)) {
        res.status(400).json({ error: `Clip asset ${clipId} was not found on disk.` });
        return;
      }
      const probed = await probeMedia(row.file_path);
      resolvedClips.push({
        id: row.id,
        filePath: row.file_path,
        kind: row.kind === 'image' ? 'image' : 'video',
        durationSec: probed.durationSec > 0 ? probed.durationSec : row.duration_sec || 3,
        transition: mergeMode === 'quick' ? 'none' : 'dissolve',
      });
    }

    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const quality: VideoQuality = body.quality || '720p';
    const dims = getResolutionDimensions(quality, aspectRatio);
    const filename = `merged_free_${crypto.randomUUID()}.mp4`;
    const outputPath = path.join(EXPORTS_DIR, filename);

    const finalProbe = await renderTimelineToMp4({
      clips: resolvedClips,
      width: dims.width,
      height: dims.height,
      mergeMode,
      outputPath,
    });

    if (!fs.existsSync(outputPath) || finalProbe.sizeBytes <= 0 || finalProbe.durationSec <= 0) {
      res.status(500).json({ error: 'Merged MP4 verification failed.' });
      return;
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'export', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || `Merged Free Video (${resolvedClips.length} clips)`).slice(0, 120),
      filename,
      outputPath,
      finalProbe.sizeBytes,
      finalProbe.durationSec,
      finalProbe.width,
      finalProbe.height,
      JSON.stringify({
        mergedClipIds: body.clipAssetIds,
        clipCount: resolvedClips.length,
        aspectRatio,
        quality,
        mergeMode,
      }),
      nowIso()
    );

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset, verified: finalProbe });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to merge video clips.',
    });
  }
});

app.get('/api/usage', (req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(
      `SELECT * FROM usage_logs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 50`
    )
    .all(req.ownerId!);
  const summary = db
    .prepare(
      `SELECT
         COUNT(*) AS totalCalls,
         COALESCE(SUM(estimated_cost_usd), 0) AS totalEstimatedCostUsd,
         SUM(CASE WHEN tier_mode = 'free' THEN 1 ELSE 0 END) AS freeCalls,
         SUM(CASE WHEN tier_mode = 'pro' THEN 1 ELSE 0 END) AS proCalls
       FROM usage_logs WHERE owner_id = ?`
    )
    .get(req.ownerId!);
  res.json({ logs: rows, summary });
});

// 4. Assets & Uploads
app.post(
  '/api/assets/upload',
  upload.single('file'),
  async (req: AuthedRequest, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded.' });
        return;
      }
      const kind = inferAssetKind(req.file.mimetype);
      let durationSec = 0;
      let width = 0;
      let height = 0;

      if (kind === 'video' || kind === 'audio') {
        try {
          const probed = await probeMedia(req.file.path);
          durationSec = probed.durationSec;
          width = probed.width;
          height = probed.height;
        } catch {
          // Non-fatal if ffprobe cannot parse exotic container
        }
      }

      const id = `asset_${crypto.randomUUID()}`;
      const title =
        typeof req.body.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 120)
          : req.file.originalname.slice(0, 120);
      const projectId =
        typeof req.body.projectId === 'string' ? req.body.projectId.trim() : '';

      db.prepare(
        `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`
      ).run(
        id,
        req.ownerId!,
        projectId,
        kind,
        title,
        req.file.filename,
        req.file.mimetype,
        req.file.path,
        req.file.size,
        durationSec,
        width,
        height,
        nowIso()
      );

      const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id);
      res.status(201).json({ asset });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Upload failed.',
      });
    }
  }
);

app.get('/api/assets', (req: AuthedRequest, res: Response) => {
  const kind = typeof req.query.kind === 'string' ? req.query.kind : '';
  const rows = kind
    ? db
        .prepare(
          `SELECT id, owner_id, project_id, kind, title, filename, mime_type, size_bytes, duration_sec, width, height, metadata_json, created_at
           FROM assets WHERE owner_id = ? AND kind = ? ORDER BY created_at DESC`
        )
        .all(req.ownerId!, kind)
    : db
        .prepare(
          `SELECT id, owner_id, project_id, kind, title, filename, mime_type, size_bytes, duration_sec, width, height, metadata_json, created_at
           FROM assets WHERE owner_id = ? ORDER BY created_at DESC`
        )
        .all(req.ownerId!);
  res.json({ assets: rows });
});

app.get('/api/assets/:id/file', (req: AuthedRequest, res: Response) => {
  const row = db
    .prepare(`SELECT * FROM assets WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as
    | {
        file_path: string;
        mime_type: string;
        filename: string;
        title: string;
      }
    | undefined;

  if (!row || !fs.existsSync(row.file_path)) {
    res.status(404).json({ error: 'Asset not found.' });
    return;
  }

  let safePath: string;
  try {
    safePath = resolveSafePath(DATA_DIR, path.relative(DATA_DIR, row.file_path));
  } catch {
    res.status(403).json({ error: 'Forbidden asset path.' });
    return;
  }

  if (req.query.download === '1') {
    res.download(safePath, row.filename);
    return;
  }

  const stat = fs.statSync(safePath);
  const range = req.headers.range;
  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('Accept-Ranges', 'bytes');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = Number.parseInt(parts[0], 10);
    const end = parts[1] ? Number.parseInt(parts[1], 10) : stat.size - 1;
    if (start >= stat.size || end >= stat.size) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    fs.createReadStream(safePath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(stat.size));
  fs.createReadStream(safePath).pipe(res);
});

app.patch('/api/assets/:id', (req: AuthedRequest, res: Response) => {
  const title = String((req.body as { title?: string }).title || '').trim().slice(0, 120);
  if (!title) {
    res.status(400).json({ error: 'Title is required.' });
    return;
  }
  const info = db
    .prepare(`UPDATE assets SET title = ? WHERE id = ? AND owner_id = ?`)
    .run(title, req.params.id, req.ownerId!);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Asset not found.' });
    return;
  }
  res.json({ ok: true, title });
});

app.delete('/api/assets/:id', (req: AuthedRequest, res: Response) => {
  const row = db
    .prepare(`SELECT file_path FROM assets WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as { file_path: string } | undefined;
  if (!row) {
    res.status(404).json({ error: 'Asset not found.' });
    return;
  }
  db.prepare(`DELETE FROM assets WHERE id = ? AND owner_id = ?`).run(
    req.params.id,
    req.ownerId!
  );
  try {
    const safe = resolveSafePath(DATA_DIR, path.relative(DATA_DIR, row.file_path));
    if (fs.existsSync(safe)) fs.unlinkSync(safe);
  } catch {
    // Ignore file cleanup issue
  }
  res.json({ ok: true });
});

// 5. Character Consistency Profiles
app.get('/api/characters', (req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM characters WHERE owner_id = ? ORDER BY created_at DESC`)
    .all(req.ownerId!);
  res.json({ characters: rows });
});

app.post('/api/characters', (req: AuthedRequest, res: Response) => {
  const body = req.body as {
    name?: string;
    appearanceDescription?: string;
    referenceAssetId?: string;
    tags?: string;
  };
  const name = (body.name || '').trim().slice(0, 80);
  const appearance = (body.appearanceDescription || '').trim().slice(0, 1500);
  if (!name || !appearance) {
    res.status(400).json({ error: 'Character name and appearance description are required.' });
    return;
  }
  const id = `char_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO characters (id, owner_id, name, appearance_description, reference_asset_id, tags, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    req.ownerId!,
    name,
    appearance,
    body.referenceAssetId || '',
    (body.tags || '').slice(0, 200),
    nowIso()
  );
  const character = db.prepare(`SELECT * FROM characters WHERE id = ?`).get(id);
  res.status(201).json({ character });
});

app.delete('/api/characters/:id', (req: AuthedRequest, res: Response) => {
  db.prepare(`DELETE FROM characters WHERE id = ? AND owner_id = ?`).run(
    req.params.id,
    req.ownerId!
  );
  res.json({ ok: true });
});

// 6. AI Generation Routes (Story, Script, Audio Analysis, Reference Video Analysis, Image, Voice, Music)
app.post('/api/ai/story', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      topic?: string;
      language?: string;
      genre?: string;
      targetDurationSec?: number;
      style?: string;
      sceneCount?: number;
      narrationStyle?: string;
      characterIds?: string[];
      modelId?: string;
    };
    const topic = (body.topic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'Topic is required.' });
      return;
    }

    let characterNotes = '';
    if (Array.isArray(body.characterIds) && body.characterIds.length > 0) {
      const chars = body.characterIds
        .map((id) =>
          db
            .prepare(`SELECT name, appearance_description FROM characters WHERE id = ? AND owner_id = ?`)
            .get(id, req.ownerId!) as
            | { name: string; appearance_description: string }
            | undefined
        )
        .filter(Boolean);
      characterNotes = chars
        .map((c) => `- ${c!.name}: ${c!.appearance_description}`)
        .join('\n');
    }

    const result = await generateStoryAndScenes({
      topic,
      language: body.language || 'English',
      genre: body.genre || 'Drama',
      targetDurationSec: Number(body.targetDurationSec) || 60,
      style: body.style || 'Cinematic',
      sceneCount: Number(body.sceneCount) || 6,
      narrationStyle: body.narrationStyle || 'Cinematic Documentary',
      characterNotes,
      modelId: body.modelId,
    });

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Google Gemini',
      modelId: 'gemini-4-hydrogen',
      operation: 'story_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    res.json(result);
  } catch (err) {
    const classified = classifyGeminiError(err);
    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Google Gemini',
      modelId: 'gemini-4-hydrogen',
      operation: 'story_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'error',
      errorDetail: classified.message,
    });
    res.status(classified.status).json(classified);
  }
});

app.post('/api/ai/script', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      rawScript?: string;
      language?: string;
      style?: string;
      targetDurationSec?: number;
      sceneCount?: number;
      characterIds?: string[];
      modelId?: string;
    };
    const rawScript = (body.rawScript || '').trim();
    if (!rawScript) {
      res.status(400).json({ error: 'Script text is required.' });
      return;
    }

    let characterNotes = '';
    if (Array.isArray(body.characterIds) && body.characterIds.length > 0) {
      const chars = body.characterIds
        .map((id) =>
          db
            .prepare(`SELECT name, appearance_description FROM characters WHERE id = ? AND owner_id = ?`)
            .get(id, req.ownerId!) as
            | { name: string; appearance_description: string }
            | undefined
        )
        .filter(Boolean);
      characterNotes = chars
        .map((c) => `- ${c!.name}: ${c!.appearance_description}`)
        .join('\n');
    }

    const result = await generateScriptBreakdown({
      rawScript,
      language: body.language || 'English',
      style: body.style || 'Cinematic',
      targetDurationSec: Number(body.targetDurationSec) || 60,
      sceneCount: body.sceneCount,
      characterNotes,
      modelId: body.modelId,
    });

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Google Gemini',
      modelId: 'gemini-4-hydrogen',
      operation: 'script_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    res.json(result);
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/ai/analyze-audio', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      assetId?: string;
      style?: string;
      language?: string;
    };
    const asset = db
      .prepare(`SELECT * FROM assets WHERE id = ? AND owner_id = ?`)
      .get(body.assetId || '', req.ownerId!) as
      | { file_path: string; mime_type: string; duration_sec: number }
      | undefined;

    if (!asset || !fs.existsSync(asset.file_path)) {
      res.status(404).json({ error: 'Audio asset not found.' });
      return;
    }

    const buffer = fs.readFileSync(asset.file_path);
    const result = await analyzeAudioAndBuildScenes({
      audioBuffer: buffer,
      mimeType: asset.mime_type,
      durationSec: asset.duration_sec || 30,
      style: body.style || 'Cinematic',
      language: body.language || 'English',
    });

    res.json(result);
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/ai/transcribe', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as { assetId?: string };
    const asset = db
      .prepare(`SELECT * FROM assets WHERE id = ? AND owner_id = ?`)
      .get(body.assetId || '', req.ownerId!) as
      | { file_path: string; mime_type: string }
      | undefined;

    if (!asset || !fs.existsSync(asset.file_path)) {
      res.status(404).json({ error: 'Audio asset not found.' });
      return;
    }

    const audioBuffer = fs.readFileSync(asset.file_path);
    const transcript = await transcribeAudioWithGemini({
      audioBuffer,
      mimeType: asset.mime_type,
      prompt: 'Transcribe this audio accurately.',
    });
    res.json({ transcript });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post(
  '/api/ai/analyze-reference-video',
  aiLimiter,
  async (req: AuthedRequest, res: Response) => {
    try {
      const body = req.body as {
        assetId?: string;
        instructions?: string;
        style?: string;
        targetDurationSec?: number;
      };
      const asset = db
        .prepare(`SELECT * FROM assets WHERE id = ? AND owner_id = ?`)
        .get(body.assetId || '', req.ownerId!) as
        | { file_path: string; mime_type: string; duration_sec: number }
        | undefined;

      if (!asset || !fs.existsSync(asset.file_path)) {
        res.status(404).json({ error: 'Reference video asset not found.' });
        return;
      }

      const result = await analyzeReferenceVideoForScenes({
        videoPath: asset.file_path,
        mimeType: asset.mime_type,
        instructions:
          body.instructions || 'Create an original cinematic sequence with similar pacing.',
        style: body.style || 'Cinematic',
        targetDurationSec: Number(body.targetDurationSec) || Math.round(asset.duration_sec || 30),
      });

      res.json(result);
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json(classified);
    }
  }
);

app.post('/api/ai/image', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      prompt?: string;
      style?: string;
      aspectRatio?: ImageAspectRatio;
      providerId?: FreeImageProviderId;
      sourceAssetId?: string;
      characterIds?: string[];
      title?: string;
    };

    const prompt = (body.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Image prompt is required.' });
      return;
    }

    const referenceImages: Array<{ data: Buffer; mimeType: string }> = [];
    const charNoteParts: string[] = [];

    if (body.sourceAssetId) {
      const src = db
        .prepare(`SELECT file_path, mime_type FROM assets WHERE id = ? AND owner_id = ?`)
        .get(body.sourceAssetId, req.ownerId!) as
        | { file_path: string; mime_type: string }
        | undefined;
      if (src && fs.existsSync(src.file_path)) {
        referenceImages.push({
          data: fs.readFileSync(src.file_path),
          mimeType: src.mime_type,
        });
      }
    }

    if (Array.isArray(body.characterIds)) {
      for (const cid of body.characterIds) {
        const char = db
          .prepare(
            `SELECT name, appearance_description, reference_asset_id FROM characters WHERE id = ? AND owner_id = ?`
          )
          .get(cid, req.ownerId!) as
          | { name: string; appearance_description: string; reference_asset_id: string }
          | undefined;
        if (char) {
          charNoteParts.push(`${char.name}: ${char.appearance_description}`);
          if (char.reference_asset_id) {
            const refAsset = db
              .prepare(`SELECT file_path, mime_type FROM assets WHERE id = ? AND owner_id = ?`)
              .get(char.reference_asset_id, req.ownerId!) as
              | { file_path: string; mime_type: string }
              | undefined;
            if (refAsset && fs.existsSync(refAsset.file_path)) {
              referenceImages.push({
                data: fs.readFileSync(refAsset.file_path),
                mimeType: refAsset.mime_type,
              });
            }
          }
        }
      }
    }

    const aspectRatio: ImageAspectRatio =
      body.aspectRatio && ['16:9', '9:16', '1:1', '4:3', '3:4'].includes(body.aspectRatio)
        ? body.aspectRatio
        : '16:9';

    const generated = await generateFreeOnlineImage({
      prompt,
      style: body.style || 'Cinematic',
      aspectRatio,
      providerId: body.providerId || 'auto',
      referenceImages,
      characterNotes: charNoteParts.join('; '),
    });

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'image', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || prompt.slice(0, 60)).trim(),
      generated.filename,
      generated.mimeType,
      generated.filePath,
      generated.sizeBytes,
      generated.width,
      generated.height,
      JSON.stringify({
        providerId: generated.providerId,
        providerName: generated.providerName,
        modelName: generated.modelName,
        style: body.style || 'Cinematic',
        aspectRatio,
        freeOnline: true,
      }),
      nowIso()
    );

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: generated.providerName,
      modelId: generated.providerId,
      operation: 'free_image_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({
      asset,
      providerId: generated.providerId,
      providerName: generated.providerName,
      modelName: generated.modelName,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Free online image generation failed.';
    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Free Online Image',
      modelId: 'auto',
      operation: 'free_image_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'error',
      errorDetail: msg,
    });
    res.status(503).json({ error: msg });
  }
});

app.post('/api/ai/voice', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      text?: string;
      voiceName?: string;
      styleInstruction?: string;
      language?: string;
      speed?: number;
      pitchSemitones?: number;
      dualSpeaker?: {
        speaker1Name: string;
        speaker1Style: string;
        speaker2Name: string;
        speaker2Voice: string;
        speaker2Style: string;
        speaker2Text: string;
      };
      title?: string;
    };
    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Narration text is required.' });
      return;
    }

    const speech = await generateSpeechWithGemini({
      text,
      voiceName: body.voiceName || 'Kore',
      styleInstruction: body.styleInstruction,
      language: body.language,
      dualSpeaker: body.dualSpeaker,
    });

    const rawFilename = `voice_raw_${crypto.randomUUID()}.wav`;
    const rawPath = path.join(TEMP_DIR, rawFilename);
    fs.writeFileSync(rawPath, speech.wavBuffer);

    const finalFilename = `voice_${crypto.randomUUID()}.wav`;
    const finalPath = path.join(GENERATED_DIR, finalFilename);

    const speed = Number(body.speed ?? 1.0);
    const pitch = Number(body.pitchSemitones ?? 0);

    let probed;
    if (speed !== 1.0 || pitch !== 0) {
      probed = await processAudioAdjustments({
        inputPath: rawPath,
        outputPath: finalPath,
        speed,
        pitchSemitones: pitch,
      });
      fs.unlinkSync(rawPath);
    } else {
      fs.renameSync(rawPath, finalPath);
      probed = await probeMedia(finalPath);
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'audio', ?, ?, 'audio/wav', ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || `Voice (${body.voiceName || 'Kore'})`).slice(0, 80),
      finalFilename,
      finalPath,
      probed.sizeBytes,
      probed.durationSec,
      JSON.stringify({
        voiceName: body.voiceName || 'Kore',
        language: body.language || 'en',
        speed,
        pitch,
      }),
      nowIso()
    );

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Google Gemini',
      modelId: body.dualSpeaker ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
      operation: 'voice_generation',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/ai/music', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      prompt?: string;
      mood?: string;
      category?: string;
      instrument?: string;
      intensity?: string;
      modelId?: string;
      durationSec?: number;
      volume?: number;
      fadeInSec?: number;
      fadeOutSec?: number;
      trimStartSec?: number;
      trimEndSec?: number;
      title?: string;
    };

    const requestedModel = body.modelId || 'ffmpeg-ambient-synth';
    if (requestedModel !== 'ffmpeg-ambient-synth') {
      res.status(400).json({
        error: 'Only free local music synthesis or uploaded audio is enabled in Free Studio Mode.',
      });
      return;
    }

    const category = body.category || body.mood || 'Cinematic';
    const instrument = body.instrument || 'Orchestral';
    const intensity = body.intensity || 'Balanced';
    const mood = `${category} ${body.prompt || ''}`.trim();
    const rawPath = path.join(TEMP_DIR, `synth_${crypto.randomUUID()}.mp3`);
    await generateProceduralSoundbed({
      mood,
      category,
      instrument,
      intensity,
      durationSec: Math.max(5, Math.min(3600, Number(body.durationSec) || 30)),
      outputPath: rawPath,
    });

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Local FFmpeg Engine',
      modelId: 'ffmpeg-ambient-synth',
      operation: 'music_soundbed',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    const finalFilename = `music_${crypto.randomUUID()}.mp3`;
    const finalPath = path.join(GENERATED_DIR, finalFilename);

    const probed = await processAudioAdjustments({
      inputPath: rawPath,
      outputPath: finalPath,
      volume: body.volume ?? 1.0,
      fadeInSec: body.fadeInSec ?? 1.5,
      fadeOutSec: body.fadeOutSec ?? 2.0,
      trimStartSec: body.trimStartSec,
      trimEndSec: body.trimEndSec,
    });
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'music', ?, ?, 'audio/mpeg', ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || `${category} · ${instrument} (${intensity})`).slice(0, 80),
      finalFilename,
      finalPath,
      probed.sizeBytes,
      probed.durationSec,
      JSON.stringify({
        modelId: 'ffmpeg-ambient-synth',
        category,
        instrument,
        intensity,
        prompt: body.prompt || '',
      }),
      nowIso()
    );

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

// 6b. MY VOICE (Personal Voice Profiles with Mandatory Ownership Consent Confirmation)
app.get('/api/voice-profiles', (req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM voice_profiles WHERE owner_id = ? ORDER BY created_at DESC`)
    .all(req.ownerId!);
  res.json({
    profiles: rows,
    biometricCloningAvailable: false,
    disclosure:
      'Profiles store your consent-confirmed voice recording + speed, pitch, style & Gemini TTS pairing. Neural biometric voice cloning from an audio sample is not active without a dedicated free cloning provider.',
  });
});

app.post('/api/voice-profiles', (req: AuthedRequest, res: Response) => {
  const body = req.body as {
    name?: string;
    language?: string;
    baseTtsVoice?: string;
    referenceAssetId?: string;
    consentConfirmed?: boolean;
    speed?: number;
    pitchSemitones?: number;
    styleInstruction?: string;
    notes?: string;
  };

  if (body.consentConfirmed !== true) {
    res.status(400).json({
      error:
        'You must confirm voice ownership or explicit speaker permission before creating a Personal Voice profile.',
    });
    return;
  }

  const name = (body.name || '').trim().slice(0, 80);
  if (!name) {
    res.status(400).json({ error: 'Voice profile name is required.' });
    return;
  }

  const validVoiceIds = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
  const baseTtsVoice = validVoiceIds.has(String(body.baseTtsVoice || ''))
    ? String(body.baseTtsVoice)
    : 'Kore';

  let refAssetId = '';
  if (body.referenceAssetId) {
    const ownedAsset = db
      .prepare(`SELECT id FROM assets WHERE id = ? AND owner_id = ?`)
      .get(body.referenceAssetId, req.ownerId!) as { id: string } | undefined;
    if (!ownedAsset) {
      res.status(400).json({ error: 'Referenced voice recording asset was not found.' });
      return;
    }
    refAssetId = ownedAsset.id;
  }

  const id = `vp_${crypto.randomUUID()}`;
  const speed = Math.max(0.6, Math.min(1.6, Number(body.speed ?? 1.0)));
  const pitch = Math.max(-6, Math.min(6, Math.round(Number(body.pitchSemitones ?? 0))));

  db.prepare(
    `INSERT INTO voice_profiles (id, owner_id, name, language, base_tts_voice, reference_asset_id, consent_confirmed, speed, pitch_semitones, style_instruction, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
  ).run(
    id,
    req.ownerId!,
    name,
    String(body.language || 'English').slice(0, 40),
    baseTtsVoice,
    refAssetId,
    speed,
    pitch,
    String(body.styleInstruction || 'Natural conversational dialogue').slice(0, 200),
    String(body.notes || '').slice(0, 400),
    nowIso()
  );

  const profile = db.prepare(`SELECT * FROM voice_profiles WHERE id = ?`).get(id);
  res.status(201).json({ profile });
});

app.patch('/api/voice-profiles/:id', (req: AuthedRequest, res: Response) => {
  const existing = db
    .prepare(`SELECT * FROM voice_profiles WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Voice profile not found.' });
    return;
  }
  const body = req.body as Record<string, unknown>;
  const speed =
    body.speed !== undefined
      ? Math.max(0.6, Math.min(1.6, Number(body.speed)))
      : Number(existing.speed ?? 1.0);
  const pitch =
    body.pitchSemitones !== undefined
      ? Math.max(-6, Math.min(6, Math.round(Number(body.pitchSemitones))))
      : Number(existing.pitch_semitones ?? 0);

  db.prepare(
    `UPDATE voice_profiles
     SET name = ?, language = ?, base_tts_voice = ?, speed = ?, pitch_semitones = ?, style_instruction = ?, notes = ?
     WHERE id = ? AND owner_id = ?`
  ).run(
    body.name !== undefined ? String(body.name).trim().slice(0, 80) : String(existing.name),
    body.language !== undefined ? String(body.language).slice(0, 40) : String(existing.language),
    body.baseTtsVoice !== undefined ? String(body.baseTtsVoice) : String(existing.base_tts_voice),
    speed,
    pitch,
    body.styleInstruction !== undefined
      ? String(body.styleInstruction).slice(0, 200)
      : String(existing.style_instruction),
    body.notes !== undefined ? String(body.notes).slice(0, 400) : String(existing.notes),
    req.params.id,
    req.ownerId!
  );
  const profile = db.prepare(`SELECT * FROM voice_profiles WHERE id = ?`).get(req.params.id);
  res.json({ profile });
});

app.delete('/api/voice-profiles/:id', (req: AuthedRequest, res: Response) => {
  const info = db
    .prepare(`DELETE FROM voice_profiles WHERE id = ? AND owner_id = ?`)
    .run(req.params.id, req.ownerId!);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Voice profile not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/voice-profiles/:id/speak', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const profile = db
      .prepare(`SELECT * FROM voice_profiles WHERE id = ? AND owner_id = ?`)
      .get(req.params.id, req.ownerId!) as
      | {
          id: string;
          name: string;
          language: string;
          base_tts_voice: string;
          speed: number;
          pitch_semitones: number;
          style_instruction: string;
        }
      | undefined;
    if (!profile) {
      res.status(404).json({ error: 'Voice profile not found.' });
      return;
    }

    const body = req.body as {
      text?: string;
      language?: string;
      speed?: number;
      pitchSemitones?: number;
      styleInstruction?: string;
      title?: string;
    };
    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Enter dialogue text to generate speech.' });
      return;
    }

    const lang = body.language || profile.language || 'English';
    const speed = Math.max(0.6, Math.min(1.6, Number(body.speed ?? profile.speed ?? 1.0)));
    const pitch = Math.max(-6, Math.min(6, Math.round(Number(body.pitchSemitones ?? profile.pitch_semitones ?? 0))));
    const styleInstruction = body.styleInstruction || profile.style_instruction;

    const speech = await generateSpeechWithGemini({
      text,
      voiceName: profile.base_tts_voice || 'Kore',
      styleInstruction,
      language: lang,
    });

    const rawPath = path.join(TEMP_DIR, `myvoice_raw_${crypto.randomUUID()}.wav`);
    fs.writeFileSync(rawPath, speech.wavBuffer);
    const finalFilename = `myvoice_${crypto.randomUUID()}.wav`;
    const finalPath = path.join(GENERATED_DIR, finalFilename);

    let probed;
    if (speed !== 1.0 || pitch !== 0) {
      probed = await processAudioAdjustments({
        inputPath: rawPath,
        outputPath: finalPath,
        speed,
        pitchSemitones: pitch,
      });
      if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    } else {
      fs.renameSync(rawPath, finalPath);
      probed = await probeMedia(finalPath);
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'audio', ?, ?, 'audio/wav', ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || `${profile.name} (${lang})`).slice(0, 80),
      finalFilename,
      finalPath,
      probed.sizeBytes,
      probed.durationSec,
      JSON.stringify({
        voiceProfileId: profile.id,
        voiceProfileName: profile.name,
        baseTtsVoice: profile.base_tts_voice,
        language: lang,
        speed,
        pitch,
      }),
      nowIso()
    );

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

// 6c. Mode B: Automatic Long Video Series Collection
app.get('/api/series', (req: AuthedRequest, res: Response) => {
  res.json({ series: listSeriesForOwner(req.ownerId!) });
});

app.post('/api/series', (req: AuthedRequest, res: Response) => {
  const body = req.body as {
    title?: string;
    description?: string;
    targetDurationMode?: SeriesDurationMode;
    customDurationSec?: number;
  };
  const title = String(body.title || 'My Video Series').trim().slice(0, 120);
  if (!title) {
    res.status(400).json({ error: 'Series title is required.' });
    return;
  }
  const id = `series_${crypto.randomUUID()}`;
  const ts = nowIso();
  const mode = body.targetDurationMode || 'original';
  const customSec = Math.max(0, Math.min(3600, Math.round(Number(body.customDurationSec || 0))));

  db.prepare(
    `INSERT INTO video_series (id, owner_id, title, description, target_duration_mode, custom_duration_sec, output_asset_id, total_duration_sec, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '', 0, 'draft', ?, ?)`
  ).run(id, req.ownerId!, title, String(body.description || '').slice(0, 400), mode, customSec, ts, ts);

  const created = db.prepare(`SELECT * FROM video_series WHERE id = ?`).get(id);
  res.status(201).json({ series: created, items: [] });
});

app.delete('/api/series/:id', (req: AuthedRequest, res: Response) => {
  const info = db
    .prepare(`DELETE FROM video_series WHERE id = ? AND owner_id = ?`)
    .run(req.params.id, req.ownerId!);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Video series not found.' });
    return;
  }
  // Clear auto_series_id if it pointed here
  db.prepare(`UPDATE settings SET auto_series_id = '' WHERE owner_id = ? AND auto_series_id = ?`).run(
    req.ownerId!,
    req.params.id
  );
  res.json({ ok: true });
});

app.post('/api/series/:id/items', async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as { assetId?: string; projectId?: string };
    if (!body.assetId) {
      res.status(400).json({ error: 'assetId is required.' });
      return;
    }
    const result = await addAssetToSeries({
      seriesId: req.params.id,
      ownerId: req.ownerId!,
      assetId: body.assetId,
      projectId: body.projectId,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to add video to series.',
    });
  }
});

app.delete('/api/series/:id/items/:itemId', (req: AuthedRequest, res: Response) => {
  const series = db
    .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!);
  if (!series) {
    res.status(404).json({ error: 'Video series not found.' });
    return;
  }
  db.prepare(`DELETE FROM series_items WHERE id = ? AND series_id = ?`).run(
    req.params.itemId,
    req.params.id
  );
  const items = getSeriesItems(req.params.id);
  const totalDur = items.reduce((acc, it) => acc + Number(it.duration_sec || 0), 0);
  db.prepare(`UPDATE video_series SET total_duration_sec = ?, updated_at = ? WHERE id = ?`).run(
    totalDur,
    nowIso(),
    req.params.id
  );
  res.json({ ok: true, totalDurationSec: totalDur, items });
});

app.post('/api/series/:id/combine', async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      durationMode?: SeriesDurationMode;
      customDurationSec?: number;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
    };
    const result = await combineSeriesVideo({
      seriesId: req.params.id,
      ownerId: req.ownerId!,
      durationMode: body.durationMode,
      customDurationSec: body.customDurationSec,
      aspectRatio: body.aspectRatio,
      quality: body.quality,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof InsufficientFootageError) {
      res.status(400).json({
        error: err.message,
        insufficientFootage: true,
        availableDurationSec: err.availableDurationSec,
        requestedDurationSec: err.requestedDurationSec,
      });
      return;
    }
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to combine series video.',
    });
  }
});

// 7. Projects CRUD + Permanent Reopen / Save / Duplicate / Export
app.get('/api/projects', (req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at DESC`)
    .all(req.ownerId!);
  res.json({ projects: rows });
});

app.post('/api/projects', (req: AuthedRequest, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const id = `proj_${crypto.randomUUID()}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO projects (
       id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode,
       prompt, story_json, script_json, scenes_json, characters_json, voice_profiles_json, timeline_json,
       editing_settings_json, music_mood, series_id, narration_asset_id, music_asset_id, output_asset_id, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    req.ownerId!,
    String(body.title || 'Untitled Cinema Project').slice(0, 120),
    String(body.mode || 'dialogue_video'),
    String(body.style || 'Realistic Cinematic'),
    String(body.aspectRatio || '16:9'),
    String(body.resolution || '720p'),
    Number(body.targetDurationSec) || 60,
    String(body.language || 'English'),
    'free',
    String(body.prompt || ''),
    JSON.stringify(body.story || {}),
    JSON.stringify(body.script || {}),
    JSON.stringify(body.scenes || []),
    JSON.stringify(body.characters || []),
    JSON.stringify(body.voiceProfiles || []),
    JSON.stringify(body.timeline || {}),
    JSON.stringify(body.editingSettings || {}),
    String(body.musicMood || 'Cinematic'),
    String(body.seriesId || ''),
    String(body.narrationAssetId || ''),
    String(body.musicAssetId || ''),
    String(body.outputAssetId || ''),
    String(body.status || 'draft'),
    ts,
    ts
  );
  const project = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
  res.status(201).json({ project });
});

app.get('/api/projects/:id', (req: AuthedRequest, res: Response) => {
  const project = db
    .prepare(`SELECT * FROM projects WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!);
  if (!project) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const jobs = db
    .prepare(
      `SELECT j.*, COALESCE(a.duration_sec, 0) AS output_duration_sec, COALESCE(a.size_bytes, 0) AS output_size_bytes, COALESCE(a.width, 0) AS output_width, COALESCE(a.height, 0) AS output_height, COALESCE(p.title, '') AS project_title
       FROM jobs j
       LEFT JOIN assets a ON a.id = j.output_asset_id
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.project_id = ? AND j.owner_id = ?
       ORDER BY j.created_at DESC`
    )
    .all(req.params.id, req.ownerId!) as Array<{ id: string }>;
  const latestJobScenes =
    jobs.length > 0
      ? db
          .prepare(
            `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
             FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
             WHERE js.job_id = ? ORDER BY js.scene_index ASC`
          )
          .all(jobs[0].id)
      : [];
  res.json({ project, jobs, latestJobScenes });
});

app.patch('/api/projects/:id', (req: AuthedRequest, res: Response) => {
  const existing = db
    .prepare(`SELECT * FROM projects WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const body = req.body as Record<string, unknown>;
  db.prepare(
    `UPDATE projects SET
       title = ?,
       mode = ?,
       style = ?,
       aspect_ratio = ?,
       resolution = ?,
       target_duration_sec = ?,
       language = ?,
       prompt = ?,
       story_json = ?,
       script_json = ?,
       scenes_json = ?,
       characters_json = ?,
       voice_profiles_json = ?,
       timeline_json = ?,
       editing_settings_json = ?,
       music_mood = ?,
       narration_asset_id = ?,
       music_asset_id = ?,
       output_asset_id = ?,
       series_id = ?,
       status = ?,
       updated_at = ?
     WHERE id = ? AND owner_id = ?`
  ).run(
    body.title !== undefined ? String(body.title).slice(0, 120) : String(existing.title ?? ''),
    body.mode !== undefined ? String(body.mode) : String(existing.mode ?? 'dialogue_video'),
    body.style !== undefined ? String(body.style) : String(existing.style ?? 'Realistic Cinematic'),
    body.aspectRatio !== undefined ? String(body.aspectRatio) : String(existing.aspect_ratio ?? '16:9'),
    body.resolution !== undefined ? String(body.resolution) : String(existing.resolution ?? '720p'),
    body.targetDurationSec !== undefined
      ? Number(body.targetDurationSec)
      : Number(existing.target_duration_sec ?? 60),
    body.language !== undefined ? String(body.language) : String(existing.language ?? 'English'),
    body.prompt !== undefined ? String(body.prompt) : String(existing.prompt ?? ''),
    body.story !== undefined ? JSON.stringify(body.story) : String(existing.story_json ?? '{}'),
    body.script !== undefined ? JSON.stringify(body.script) : String(existing.script_json ?? '{}'),
    body.scenes !== undefined ? JSON.stringify(body.scenes) : String(existing.scenes_json ?? '[]'),
    body.characters !== undefined
      ? JSON.stringify(body.characters)
      : String(existing.characters_json ?? '[]'),
    body.voiceProfiles !== undefined
      ? JSON.stringify(body.voiceProfiles)
      : String(existing.voice_profiles_json ?? '[]'),
    body.timeline !== undefined ? JSON.stringify(body.timeline) : String(existing.timeline_json ?? '{}'),
    body.editingSettings !== undefined
      ? JSON.stringify(body.editingSettings)
      : String(existing.editing_settings_json ?? '{}'),
    body.musicMood !== undefined ? String(body.musicMood) : String(existing.music_mood ?? 'Cinematic'),
    body.narrationAssetId !== undefined
      ? String(body.narrationAssetId)
      : String(existing.narration_asset_id ?? ''),
    body.musicAssetId !== undefined
      ? String(body.musicAssetId)
      : String(existing.music_asset_id ?? ''),
    body.outputAssetId !== undefined
      ? String(body.outputAssetId)
      : String(existing.output_asset_id ?? ''),
    body.seriesId !== undefined
      ? String(body.seriesId)
      : String(existing.series_id ?? ''),
    body.status !== undefined ? String(body.status) : String(existing.status ?? 'draft'),
    nowIso(),
    req.params.id,
    req.ownerId!
  );
  const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(req.params.id);
  res.json({ project: updated });
});

app.post('/api/projects/:id/duplicate', (req: AuthedRequest, res: Response) => {
  const existing = db
    .prepare(`SELECT * FROM projects WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const copyId = `proj_${crypto.randomUUID()}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO projects (
       id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode,
       prompt, story_json, script_json, scenes_json, characters_json, voice_profiles_json, timeline_json,
       editing_settings_json, music_mood, narration_asset_id, music_asset_id, output_asset_id, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    copyId,
    req.ownerId!,
    `${String(existing.title || 'Project')} (Copy)`.slice(0, 120),
    String(existing.mode || 'dialogue_video'),
    String(existing.style || 'Realistic Cinematic'),
    String(existing.aspect_ratio || '16:9'),
    String(existing.resolution || '720p'),
    Number(existing.target_duration_sec || 60),
    String(existing.language || 'English'),
    'free',
    String(existing.prompt || ''),
    String(existing.story_json || '{}'),
    String(existing.script_json || '{}'),
    String(existing.scenes_json || '[]'),
    String(existing.characters_json || '[]'),
    String(existing.voice_profiles_json || '[]'),
    String(existing.timeline_json || '{}'),
    String(existing.editing_settings_json || '{}'),
    String(existing.music_mood || 'Cinematic'),
    String(existing.narration_asset_id || ''),
    String(existing.music_asset_id || ''),
    String(existing.output_asset_id || ''),
    'draft',
    ts,
    ts
  );
  const copy = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(copyId);
  res.status(201).json({ project: copy });
});

app.get('/api/projects/:id/export', (req: AuthedRequest, res: Response) => {
  const project = db
    .prepare(`SELECT * FROM projects WHERE id = ? AND owner_id = ?`)
    .get(req.params.id, req.ownerId!) as Record<string, unknown> | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const safeName = String(project.title || 'cinema_project')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 50);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}_bundle.json"`);
  res.send(
    JSON.stringify(
      {
        exportedAt: nowIso(),
        project,
      },
      null,
      2
    )
  );
});

app.delete('/api/projects/:id', (req: AuthedRequest, res: Response) => {
  const info = db
    .prepare(`DELETE FROM projects WHERE id = ? AND owner_id = ?`)
    .run(req.params.id, req.ownerId!);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  res.json({ ok: true });
});

// 8. Background Video Generation Jobs + 1-Click Auto-Produce + Music Video Studio
app.post('/api/auto-produce', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      topic?: string;
      durationMinutes?: number;
      targetDurationSec?: number;
      style?: string;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
      language?: string;
      voiceName?: string;
      includeNarration?: boolean;
      includeMusic?: boolean;
      includeSubtitles?: boolean;
      musicMood?: string;
      existingMusicAssetId?: string;
      mergeMode?: 'quick' | 'cinematic';
      providerId?: string;
      characterIds?: string[];
    };

    const topic = (body.topic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'Enter a video topic or story idea first.' });
      return;
    }

    const providerId = body.providerId || 'ffmpeg-motion-renderer';
    const rawTargetSec =
      Number(body.targetDurationSec) > 0
        ? Number(body.targetDurationSec)
        : Math.max(1, Math.min(60, Number(body.durationMinutes) || 1)) * 60;
    const clipPlan = calculateRequiredClips(rawTargetSec, providerId);
    const targetDurationSec = clipPlan.targetDurationSec;
    const sceneCount = clipPlan.sceneCount;

    const style = (body.style || 'Realistic Cinematic').trim();
    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const quality: VideoQuality = body.quality || '720p';
    const language = body.language || 'English';
    const mergeMode: 'quick' | 'cinematic' =
      body.mergeMode === 'quick' ? 'quick' : 'cinematic';

    const validation = validateVideoModelRequest(providerId, {
      mode: 'auto_video',
      quality,
      aspectRatio,
      tierMode: 'free',
    });
    if (!validation.valid) {
      res.status(400).json({
        error: validation.reason,
        alternativeModelId: validation.alternativeModelId,
      });
      return;
    }

    const charIds = Array.isArray(body.characterIds) ? body.characterIds : [];
    const charNoteLines: string[] = [];
    const charAssetIds: string[] = [];
    for (const cid of charIds) {
      const ch = db
        .prepare(
          `SELECT name, appearance_description, reference_asset_id FROM characters WHERE id = ? AND owner_id = ?`
        )
        .get(cid, req.ownerId!) as
        | { name: string; appearance_description: string; reference_asset_id: string }
        | undefined;
      if (ch) {
        charNoteLines.push(`- ${ch.name}: ${ch.appearance_description}`);
        if (ch.reference_asset_id) charAssetIds.push(ch.reference_asset_id);
      }
    }

    const story = await generateStoryAndScenes({
      topic,
      language,
      genre: style,
      targetDurationSec,
      style,
      sceneCount,
      narrationStyle: style,
      characterNotes: charNoteLines.join('\n'),
    });

    const normalizedScenes: JobSceneInput[] = [];
    for (let i = 0; i < sceneCount; i++) {
      const s = story.scenes[i] || story.scenes[story.scenes.length - 1];
      normalizedScenes.push({
        sceneIndex: i + 1,
        title: s?.title || `Scene ${i + 1}`,
        durationSec: clipPlan.clipDurations[i] ?? clipPlan.clipDurationSec,
        prompt: s?.videoPrompt || s?.sceneDescription || topic,
        visualPrompt: s?.imagePrompt || s?.videoPrompt || topic,
        narrationText: s?.narration || '',
        sceneMood: s?.sceneMood || body.musicMood || 'Cinematic',
        cameraMotion:
          s?.cameraMotion ||
          ['zoom_in', 'pan_right', 'zoom_out', 'pan_left', 'tilt_up'][i % 5],
        motionIntensity: 'medium',
      });
    }

    const userSettings = db
      .prepare(`SELECT auto_series_id FROM settings WHERE owner_id = ?`)
      .get(req.ownerId!) as { auto_series_id?: string } | undefined;
    const requestedSeriesId =
      typeof (body as { seriesId?: string }).seriesId === 'string'
        ? String((body as { seriesId?: string }).seriesId).trim()
        : String(userSettings?.auto_series_id || '').trim();
    const resolvedSeriesId =
      requestedSeriesId &&
      db
        .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
        .get(requestedSeriesId, req.ownerId!)
        ? requestedSeriesId
        : '';

    const projectId = `proj_${crypto.randomUUID()}`;
    const ts = nowIso();
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode, prompt, story_json, script_json, scenes_json, series_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'auto_video', ?, ?, ?, ?, ?, 'free', ?, ?, ?, ?, ?, 'processing', ?, ?)`
    ).run(
      projectId,
      req.ownerId!,
      (story.title || topic.slice(0, 80)).slice(0, 120),
      style,
      aspectRatio,
      quality,
      targetDurationSec,
      language,
      topic,
      JSON.stringify({ title: story.title, logline: story.logline, fullStory: story.fullStory }),
      JSON.stringify({ fullScript: story.fullScript }),
      JSON.stringify(story.scenes),
      resolvedSeriesId,
      ts,
      ts
    );

    const jobId = createJobRecord({
      ownerId: req.ownerId!,
      projectId,
      seriesId: resolvedSeriesId,
      jobType: 'auto_video',
      providerId,
      tierMode: 'free',
      aspectRatio,
      quality,
      style,
      language,
      voiceName: body.voiceName || 'Kore',
      musicMood: body.musicMood || style,
      autoSceneMusic: true,
      includeNarration: body.includeNarration !== false,
      includeMusic: body.includeMusic !== false,
      includeSubtitles: body.includeSubtitles !== false,
      mergeMode,
      characterIds: charIds,
      characterAssetIds: charAssetIds,
      existingMusicAssetId: body.existingMusicAssetId || '',
      targetDurationSec,
      clipDurationSec: clipPlan.clipDurationSec,
      scenes: normalizedScenes,
    });

    startBackgroundJob(jobId);

    const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
    const jobScenes = db
      .prepare(
        `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
         FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
         WHERE js.job_id = ? ORDER BY js.scene_index ASC`
      )
      .all(jobId);

    res.status(202).json({
      job,
      scenes: jobScenes,
      projectId,
      storyTitle: story.title,
      logline: story.logline,
      requiredClips: sceneCount,
      clipDurationSec: clipPlan.clipDurationSec,
      targetDurationSec,
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

// 8b. Dialogue Video Generator (Story + Characters + Multi-Voice Speech + Sync + Ducked Music + Persistent Project)
app.post('/api/dialogue/plan', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      topic?: string;
      durationMinutes?: number;
      targetDurationSec?: number;
      providerId?: string;
      language?: string;
      style?: string;
      defaultVoiceName?: string;
      characterIds?: string[];
    };
    const topic = (body.topic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'Enter a story topic or dialogue scenario first.' });
      return;
    }

    const providerId = body.providerId || 'ffmpeg-motion-renderer';
    const rawTargetSec =
      Number(body.targetDurationSec) > 0
        ? Number(body.targetDurationSec)
        : Math.max(1, Math.min(60, Number(body.durationMinutes) || 1)) * 60;
    const clipPlan = calculateRequiredClips(rawTargetSec, providerId);
    const language = body.language || 'English';
    const style = body.style || 'Realistic Cinematic';

    const customCharacters: Array<{ name: string; appearanceDescription: string }> = [];
    if (Array.isArray(body.characterIds)) {
      for (const cid of body.characterIds) {
        const ch = db
          .prepare(`SELECT name, appearance_description FROM characters WHERE id = ? AND owner_id = ?`)
          .get(cid, req.ownerId!) as
          | { name: string; appearance_description: string }
          | undefined;
        if (ch) {
          customCharacters.push({
            name: ch.name,
            appearanceDescription: ch.appearance_description,
          });
        }
      }
    }

    const pkg = await generateDialogueStoryPackage({
      topic,
      targetDurationSec: clipPlan.targetDurationSec,
      clipDurationSec: clipPlan.clipDurationSec,
      clipDurations: clipPlan.clipDurations,
      language,
      style,
      defaultVoiceName: body.defaultVoiceName || 'Kore',
      customCharacters,
    });

    logUsage({
      id: `use_${crypto.randomUUID()}`,
      ownerId: req.ownerId!,
      providerId: 'Google Gemini',
      modelId: 'gemini-4-hydrogen',
      operation: 'dialogue_story_plan',
      tierMode: 'free',
      estimatedCostUsd: 0,
      status: 'success',
    });

    res.json({
      ...pkg,
      durationMinutes: Number((clipPlan.targetDurationSec / 60).toFixed(2)),
      targetDurationSec: clipPlan.targetDurationSec,
      clipDurationSec: clipPlan.clipDurationSec,
      requiredClips: clipPlan.sceneCount,
      providerId,
      providerDisclosure: getProviderLimitationDisclosure(providerId, clipPlan.targetDurationSec),
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/dialogue/render', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      projectId?: string;
      title?: string;
      topic?: string;
      durationMinutes?: number;
      targetDurationSec?: number;
      language?: string;
      style?: string;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
      defaultVoiceName?: string;
      defaultVoiceProfileId?: string;
      characterIds?: string[];
      characters?: Array<{
        id?: string;
        name: string;
        role?: string;
        gender?: string;
        appearanceDescription: string;
        voiceName: string;
        voiceProfileId?: string;
      }>;
      scenes?: Array<{
        sceneIndex: number;
        title?: string;
        durationSec?: number;
        startTimestampSec?: number;
        endTimestampSec?: number;
        sceneDescription?: string;
        characterName?: string;
        dialogueText?: string;
        narrationText?: string;
        subtitleText?: string;
        voiceName?: string;
        voiceProfileId?: string;
        facialExpression?: string;
        bodyMovement?: string;
        sceneLocation?: string;
        sceneMood?: string;
        imagePrompt?: string;
        videoPrompt?: string;
        cameraMotion?: string;
      }>;
      fullStory?: string;
      fullScript?: string;
      logline?: string;
      enableLipSync?: boolean;
      includeMusic?: boolean;
      autoSceneMusic?: boolean;
      musicMood?: string;
      musicInstrument?: string;
      musicIntensity?: string;
      existingMusicAssetId?: string;
      includeSubtitles?: boolean;
      narrationVolume?: number;
      musicVolume?: number;
      mergeMode?: 'quick' | 'cinematic';
      providerId?: string;
      seriesId?: string;
    };

    const providerId = body.providerId || 'ffmpeg-motion-renderer';
    const rawTargetSec =
      Number(body.targetDurationSec) > 0
        ? Number(body.targetDurationSec)
        : Math.max(1, Math.min(60, Number(body.durationMinutes) || 1)) * 60;
    const clipPlan = calculateRequiredClips(rawTargetSec, providerId);
    const targetDurationSec = clipPlan.targetDurationSec;

    const style = (body.style || 'Realistic Cinematic').trim();
    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const quality: VideoQuality = body.quality || '720p';
    const language = body.language || 'English';
    const mergeMode: 'quick' | 'cinematic' = body.mergeMode === 'quick' ? 'quick' : 'cinematic';

    const validation = validateVideoModelRequest(providerId, {
      mode: 'dialogue_video',
      quality,
      aspectRatio,
      tierMode: 'free',
    });
    if (!validation.valid) {
      res.status(400).json({
        error: validation.reason,
        alternativeModelId: validation.alternativeModelId,
      });
      return;
    }

    let planTitle = (body.title || '').trim();
    let planLogline = (body.logline || '').trim();
    let planStory = (body.fullStory || '').trim();
    let planScript = (body.fullScript || '').trim();
    let planCharacters = Array.isArray(body.characters) ? body.characters : [];
    let planScenes = Array.isArray(body.scenes) ? body.scenes : [];

    // 1-click auto-generate story + characters + dialogue scenes if caller only sent topic
    if (planScenes.length === 0) {
      const topic = (body.topic || body.title || '').trim();
      if (!topic) {
        res.status(400).json({ error: 'Enter a story topic or dialogue scenes first.' });
        return;
      }
      const pkg = await generateDialogueStoryPackage({
        topic,
        targetDurationSec: clipPlan.targetDurationSec,
        clipDurationSec: clipPlan.clipDurationSec,
        clipDurations: clipPlan.clipDurations,
        language,
        style,
        defaultVoiceName: body.defaultVoiceName || 'Kore',
      });
      planTitle = planTitle || pkg.title;
      planLogline = planLogline || pkg.logline;
      planStory = planStory || pkg.fullStory;
      planScript = planScript || pkg.fullScript;
      planCharacters = pkg.characters;
      planScenes = pkg.scenes;
    }

    // Build character voice map for consistent multi-speaker audio
    const characterVoices: Record<string, CharacterVoiceAssignment> = {};
    for (const ch of planCharacters) {
      const assignment: CharacterVoiceAssignment = {
        voiceName: ch.voiceName || body.defaultVoiceName || 'Kore',
        voiceProfileId: ch.voiceProfileId || body.defaultVoiceProfileId || undefined,
      };
      characterVoices[ch.name] = assignment;
      characterVoices[ch.name.toLowerCase()] = assignment;
    }

    const jobScenesInput: JobSceneInput[] = [];
    let tsCursor = 0;
    for (let i = 0; i < planScenes.length; i++) {
      const s = planScenes[i];
      const dur = Math.max(4, Math.min(10, Number(s.durationSec) || clipPlan.clipDurationSec));
      const startTs = typeof s.startTimestampSec === 'number' ? s.startTimestampSec : tsCursor;
      const endTs = typeof s.endTimestampSec === 'number' ? s.endTimestampSec : startTs + dur;
      tsCursor = endTs;
      const charName = (s.characterName || planCharacters[i % Math.max(1, planCharacters.length)]?.name || 'Narrator').trim();
      const assigned =
        characterVoices[charName] ||
        characterVoices[charName.toLowerCase()] || {
          voiceName: s.voiceName || body.defaultVoiceName || 'Kore',
          voiceProfileId: s.voiceProfileId || body.defaultVoiceProfileId,
        };
      const dialogueLine =
        (s.dialogueText || s.narrationText || '').trim() ||
        (s.sceneDescription || '').trim() ||
        `${charName} continues the story.`;

      jobScenesInput.push({
        sceneIndex: i + 1,
        title: (s.title || `Scene ${i + 1}`).trim(),
        durationSec: dur,
        prompt: (s.videoPrompt || s.sceneDescription || dialogueLine).trim(),
        visualPrompt: (s.imagePrompt || s.videoPrompt || s.sceneDescription || dialogueLine).trim(),
        narrationText: dialogueLine,
        characterName: charName,
        dialogueText: dialogueLine,
        subtitleText: (s.subtitleText || `${charName}: ${dialogueLine}`).trim(),
        voiceProfileId: s.voiceProfileId || assigned.voiceProfileId || '',
        voiceName: s.voiceName || assigned.voiceName || 'Kore',
        facialExpression: s.facialExpression || '',
        bodyMovement: s.bodyMovement || '',
        sceneLocation: s.sceneLocation || '',
        sceneMood: s.sceneMood || body.musicMood || 'Cinematic',
        startTimestampSec: startTs,
        endTimestampSec: endTs,
        cameraMotion:
          s.cameraMotion || ['zoom_in', 'pan_right', 'zoom_out', 'pan_left', 'tilt_up'][i % 5],
        motionIntensity: 'medium',
      });
    }

    const charIds = Array.isArray(body.characterIds) ? body.characterIds : [];
    const charAssetIds: string[] = [];
    for (const cid of charIds) {
      const ch = db
        .prepare(`SELECT reference_asset_id FROM characters WHERE id = ? AND owner_id = ?`)
        .get(cid, req.ownerId!) as { reference_asset_id: string } | undefined;
      if (ch?.reference_asset_id) charAssetIds.push(ch.reference_asset_id);
    }

    const userSettings = db
      .prepare(`SELECT auto_series_id FROM settings WHERE owner_id = ?`)
      .get(req.ownerId!) as { auto_series_id?: string } | undefined;
    const requestedSeriesId =
      typeof body.seriesId === 'string'
        ? body.seriesId.trim()
        : String(userSettings?.auto_series_id || '').trim();
    const resolvedSeriesId =
      requestedSeriesId &&
      db
        .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
        .get(requestedSeriesId, req.ownerId!)
        ? requestedSeriesId
        : '';

    const ts = nowIso();
    let projectId = body.projectId || '';
    const projectTitle = (planTitle || body.topic || 'AI Dialogue Cinema').slice(0, 120);
    const storyPayload = JSON.stringify({
      title: projectTitle,
      logline: planLogline,
      fullStory: planStory,
    });
    const scriptPayload = JSON.stringify({ fullScript: planScript });
    const scenesPayload = JSON.stringify(jobScenesInput);
    const charsPayload = JSON.stringify(planCharacters);
    const editSettingsPayload = JSON.stringify({
      narrationVolume: body.narrationVolume ?? 1.15,
      musicVolume: body.musicVolume ?? 0.34,
      musicInstrument: body.musicInstrument || 'Orchestral',
      musicIntensity: body.musicIntensity || 'Balanced',
      autoSceneMusic: body.autoSceneMusic !== false,
      enableLipSync: Boolean(body.enableLipSync),
      includeMusic: body.includeMusic !== false,
      includeSubtitles: body.includeSubtitles !== false,
      mergeMode,
      providerId,
      clipDurationSec: clipPlan.clipDurationSec,
      seriesId: resolvedSeriesId,
    });

    if (projectId) {
      const existingProj = db
        .prepare(`SELECT id FROM projects WHERE id = ? AND owner_id = ?`)
        .get(projectId, req.ownerId!);
      if (!existingProj) projectId = '';
    }

    if (!projectId) {
      projectId = `proj_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO projects (
           id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode,
           prompt, story_json, script_json, scenes_json, characters_json, editing_settings_json, music_mood, series_id,
           music_asset_id, status, created_at, updated_at
         ) VALUES (?, ?, ?, 'dialogue_video', ?, ?, ?, ?, ?, 'free', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)`
      ).run(
        projectId,
        req.ownerId!,
        projectTitle,
        style,
        aspectRatio,
        quality,
        targetDurationSec,
        language,
        body.topic || projectTitle,
        storyPayload,
        scriptPayload,
        scenesPayload,
        charsPayload,
        editSettingsPayload,
        body.musicMood || 'Cinematic',
        resolvedSeriesId,
        body.existingMusicAssetId || '',
        ts,
        ts
      );
    } else {
      db.prepare(
        `UPDATE projects
         SET title = ?, style = ?, aspect_ratio = ?, resolution = ?, target_duration_sec = ?, language = ?,
             story_json = ?, script_json = ?, scenes_json = ?, characters_json = ?, editing_settings_json = ?,
             music_mood = ?, series_id = ?, music_asset_id = ?, status = 'processing', updated_at = ?
         WHERE id = ? AND owner_id = ?`
      ).run(
        projectTitle,
        style,
        aspectRatio,
        quality,
        targetDurationSec,
        language,
        storyPayload,
        scriptPayload,
        scenesPayload,
        charsPayload,
        editSettingsPayload,
        body.musicMood || 'Cinematic',
        resolvedSeriesId,
        body.existingMusicAssetId || '',
        ts,
        projectId,
        req.ownerId!
      );
    }

    const jobId = createJobRecord({
      ownerId: req.ownerId!,
      projectId,
      seriesId: resolvedSeriesId,
      jobType: 'dialogue_video',
      providerId,
      tierMode: 'free',
      aspectRatio,
      quality,
      style,
      language,
      voiceName: body.defaultVoiceName || 'Kore',
      characterVoices,
      enableLipSync: Boolean(body.enableLipSync),
      musicMood: body.musicMood || 'Cinematic',
      musicInstrument: body.musicInstrument || 'Orchestral',
      musicIntensity: body.musicIntensity || 'Balanced',
      autoSceneMusic: body.autoSceneMusic !== false,
      includeNarration: true,
      includeMusic: body.includeMusic !== false,
      includeSubtitles: body.includeSubtitles !== false,
      mergeMode,
      narrationVolume: body.narrationVolume ?? 1.15,
      musicVolume: body.musicVolume ?? 0.34,
      characterIds: charIds,
      characterAssetIds: charAssetIds,
      existingMusicAssetId: body.existingMusicAssetId || '',
      targetDurationSec,
      clipDurationSec: clipPlan.clipDurationSec,
      scenes: jobScenesInput,
    });

    startBackgroundJob(jobId);

    const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
    const jobScenes = db
      .prepare(
        `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
         FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
         WHERE js.job_id = ? ORDER BY js.scene_index ASC`
      )
      .all(jobId);

    res.status(202).json({
      job,
      scenes: jobScenes,
      projectId,
      title: projectTitle,
      characters: planCharacters,
      requiredClips: jobScenesInput.length,
      clipDurationSec: clipPlan.clipDurationSec,
      targetDurationSec,
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/music-video/analyze', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as { assetId?: string };
    const row = db
      .prepare(`SELECT id, title, file_path FROM assets WHERE id = ? AND owner_id = ?`)
      .get(body.assetId || '', req.ownerId!) as
      | { id: string; title: string; file_path: string }
      | undefined;

    if (!row || !fs.existsSync(row.file_path)) {
      res.status(404).json({ error: 'Selected audio track was not found.' });
      return;
    }

    const analysis = await analyzeAudioBeats(row.file_path);
    if (analysis.isSilent) {
      res.status(400).json({
        error: 'Uploaded audio track appears silent or empty. Please choose a real audio/music track.',
      });
      return;
    }

    res.json({
      assetId: row.id,
      title: row.title,
      ...analysis,
      recommendedClipCount: Math.max(6, Math.ceil(analysis.durationSec / 10)),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Audio beat analysis failed.',
    });
  }
});

app.post('/api/music-video/generate', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      audioAssetId?: string;
      generateFreeMusic?: boolean;
      musicDescription?: string;
      musicMood?: string;
      durationMinutes?: number;
      style?: string;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
      volume?: number;
      fadeInSec?: number;
      fadeOutSec?: number;
      mergeMode?: 'quick' | 'cinematic';
      transitionEffect?: 'fade' | 'dissolve' | 'wipeleft';
      characterIds?: string[];
      title?: string;
      seriesId?: string;
    };

    const durationMinutes = Math.max(1, Math.min(30, Math.round(Number(body.durationMinutes) || 1)));
    const targetDurationSec = durationMinutes * 60;
    const sceneCount = durationMinutes * 6;
    const style = (body.style || 'Realistic Cinematic').trim();
    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const quality: VideoQuality = body.quality || '720p';
    const mergeMode: 'quick' | 'cinematic' = body.mergeMode === 'quick' ? 'quick' : 'cinematic';
    const transitionEffect = body.transitionEffect || 'dissolve';

    let musicAssetId = body.audioAssetId || '';
    let musicFilePath = '';

    if (musicAssetId && !body.generateFreeMusic) {
      const existing = db
        .prepare(`SELECT id, file_path FROM assets WHERE id = ? AND owner_id = ?`)
        .get(musicAssetId, req.ownerId!) as { id: string; file_path: string } | undefined;
      if (!existing || !fs.existsSync(existing.file_path)) {
        res.status(404).json({ error: 'Selected audio track was not found.' });
        return;
      }
      musicFilePath = existing.file_path;
    } else {
      const moodDesc = `${body.musicMood || 'Upbeat'} ${body.musicDescription || 'Music Video'}`;
      const fname = `mv_music_${crypto.randomUUID()}.mp3`;
      const fpath = path.join(GENERATED_DIR, fname);
      const probed = await generateProceduralSoundbed({
        mood: moodDesc,
        durationSec: targetDurationSec,
        outputPath: fpath,
      });
      musicAssetId = `asset_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
         VALUES (?, ?, '', 'music', ?, ?, 'audio/mpeg', ?, ?, ?, 0, 0, ?, ?)`
      ).run(
        musicAssetId,
        req.ownerId!,
        (body.title || `AI Music (${body.musicMood || 'Upbeat'} · ${durationMinutes}m)`).slice(0, 80),
        fname,
        fpath,
        probed.sizeBytes,
        probed.durationSec,
        JSON.stringify({ mood: body.musicMood || 'Upbeat', autoGenerated: true }),
        nowIso()
      );
      musicFilePath = fpath;
    }

    const beatAnalysis = await analyzeAudioBeats(musicFilePath);
    if (beatAnalysis.isSilent) {
      res.status(400).json({
        error: 'Selected audio track has no audible waveform. Please upload or generate a non-silent track.',
      });
      return;
    }

    const charIds = Array.isArray(body.characterIds) ? body.characterIds : [];
    const charNoteLines: string[] = [];
    const charAssetIds: string[] = [];
    for (const cid of charIds) {
      const ch = db
        .prepare(
          `SELECT name, appearance_description, reference_asset_id FROM characters WHERE id = ? AND owner_id = ?`
        )
        .get(cid, req.ownerId!) as
        | { name: string; appearance_description: string; reference_asset_id: string }
        | undefined;
      if (ch) {
        charNoteLines.push(`- ${ch.name}: ${ch.appearance_description}`);
        if (ch.reference_asset_id) charAssetIds.push(ch.reference_asset_id);
      }
    }

    const mvPlan = await generateMusicVideoScenes({
      musicDescription:
        body.musicDescription ||
        `${body.musicMood || 'Cinematic'} atmospheric music video performance and visual narrative`,
      style,
      durationSec: targetDurationSec,
      sceneCount,
      bpm: beatAnalysis.bpm,
      beatTimestamps: beatAnalysis.beats,
      characterNotes: charNoteLines.join('\n'),
    });

    const jobScenesInput: JobSceneInput[] = [];
    for (let i = 0; i < sceneCount; i++) {
      const s = mvPlan.scenes[i] || mvPlan.scenes[mvPlan.scenes.length - 1];
      jobScenesInput.push({
        sceneIndex: i + 1,
        title: s?.title || `Beat Scene ${i + 1}`,
        durationSec: 10,
        prompt: s?.videoPrompt || s?.sceneDescription || body.musicDescription || 'Music video visual',
        visualPrompt:
          s?.imagePrompt || s?.videoPrompt || body.musicDescription || 'Music video frame',
        narrationText: '',
        cameraMotion:
          s?.cameraMotion ||
          ['zoom_in', 'pan_right', 'zoom_out', 'pan_left', 'tilt_up'][i % 5],
        motionIntensity: beatAnalysis.bpm >= 115 ? 'high' : 'medium',
      });
    }

    const mvSettings = db
      .prepare(`SELECT auto_series_id FROM settings WHERE owner_id = ?`)
      .get(req.ownerId!) as { auto_series_id?: string } | undefined;
    const mvRequestedSeriesId =
      typeof body.seriesId === 'string'
        ? body.seriesId.trim()
        : String(mvSettings?.auto_series_id || '').trim();
    const mvSeriesId =
      mvRequestedSeriesId &&
      db
        .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
        .get(mvRequestedSeriesId, req.ownerId!)
        ? mvRequestedSeriesId
        : '';

    const projectId = `proj_${crypto.randomUUID()}`;
    const ts = nowIso();
    const projectTitle = (body.title || mvPlan.title || 'Music Video Production').slice(0, 120);
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode, prompt, scenes_json, series_id, music_asset_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'music_video', ?, ?, ?, ?, 'en', 'free', ?, ?, ?, ?, 'processing', ?, ?)`
    ).run(
      projectId,
      req.ownerId!,
      projectTitle,
      style,
      aspectRatio,
      quality,
      targetDurationSec,
      body.musicDescription || '',
      JSON.stringify(mvPlan.scenes),
      mvSeriesId,
      musicAssetId,
      ts,
      ts
    );

    const jobId = createJobRecord({
      ownerId: req.ownerId!,
      projectId,
      seriesId: mvSeriesId,
      jobType: 'music_video',
      providerId: 'ffmpeg-motion-renderer',
      tierMode: 'free',
      aspectRatio,
      quality,
      style,
      language: 'English',
      musicMood: body.musicMood || 'Upbeat',
      includeNarration: false,
      includeMusic: true,
      includeSubtitles: false,
      mergeMode,
      transitionEffect,
      musicVolume: Math.max(0.1, Math.min(1.5, Number(body.volume ?? 0.95))),
      musicFadeInSec: Math.max(0, Math.min(10, Number(body.fadeInSec ?? 1.0))),
      musicFadeOutSec: Math.max(0, Math.min(10, Number(body.fadeOutSec ?? 2.0))),
      characterIds: charIds,
      characterAssetIds: charAssetIds,
      existingMusicAssetId: musicAssetId,
      scenes: jobScenesInput,
    });

    startBackgroundJob(jobId);

    const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
    const jobScenes = db
      .prepare(
        `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
         FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
         WHERE js.job_id = ? ORDER BY js.scene_index ASC`
      )
      .all(jobId);
    const musicAsset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(musicAssetId);

    res.status(202).json({
      job,
      scenes: jobScenes,
      projectId,
      musicAsset,
      beatAnalysis,
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

app.post('/api/jobs', aiLimiter, (req: AuthedRequest, res: Response) => {
  const body = req.body as {
    projectId?: string;
    title?: string;
    mode: VideoGenerationMode;
    providerId: string;
    tierMode: TierMode;
    aspectRatio: AspectRatio;
    quality: VideoQuality;
    style: string;
    language?: string;
    targetDurationSec?: number;
    voiceName?: string;
    musicMood?: string;
    includeNarration?: boolean;
    includeMusic?: boolean;
    includeSubtitles?: boolean;
    mergeMode?: 'quick' | 'cinematic';
    transitionEffect?: 'none' | 'fade' | 'dissolve' | 'wipeleft';
    introTitle?: string;
    outroTitle?: string;
    characterAssetIds?: string[];
    characterIds?: string[];
    referenceVideoAssetId?: string;
    existingMusicAssetId?: string;
    existingAudioAssetId?: string;
    seriesId?: string;
    scenes: JobSceneInput[];
  };

  const validation = validateVideoModelRequest(body.providerId, {
    mode: body.mode,
    quality: body.quality,
    aspectRatio: body.aspectRatio,
    tierMode: 'free',
  });
  if (!validation.valid) {
    res.status(400).json({
      error: validation.reason,
      alternativeModelId: validation.alternativeModelId,
    });
    return;
  }

  if (!Array.isArray(body.scenes) || body.scenes.length === 0) {
    res.status(400).json({ error: 'At least one scene is required to start a generation job.' });
    return;
  }

  const jobSettings = db
    .prepare(`SELECT auto_series_id FROM settings WHERE owner_id = ?`)
    .get(req.ownerId!) as { auto_series_id?: string } | undefined;
  const requestedJobSeriesId =
    typeof body.seriesId === 'string'
      ? body.seriesId.trim()
      : String(jobSettings?.auto_series_id || '').trim();
  const resolvedJobSeriesId =
    requestedJobSeriesId &&
    db
      .prepare(`SELECT id FROM video_series WHERE id = ? AND owner_id = ?`)
      .get(requestedJobSeriesId, req.ownerId!)
      ? requestedJobSeriesId
      : '';

  let projectId = body.projectId || '';
  const ts = nowIso();
  if (!projectId) {
    projectId = `proj_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, mode, style, aspect_ratio, resolution, target_duration_sec, language, tier_mode, prompt, scenes_json, series_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)`
    ).run(
      projectId,
      req.ownerId!,
      (body.title || body.scenes[0]?.title || 'AI Cinema Production').slice(0, 120),
      body.mode,
      body.style || 'Realistic Cinematic',
      body.aspectRatio,
      body.quality,
      Number(body.targetDurationSec) ||
        body.scenes.reduce((acc, s) => acc + (Number(s.durationSec) || 10), 0),
      body.language || 'en',
      'free',
      body.scenes[0]?.prompt || '',
      JSON.stringify(body.scenes),
      resolvedJobSeriesId,
      ts,
      ts
    );
  }

  const jobId = createJobRecord({
    ownerId: req.ownerId!,
    projectId,
    seriesId: resolvedJobSeriesId,
    jobType: body.mode,
    providerId: body.providerId,
    tierMode: 'free',
    aspectRatio: body.aspectRatio,
    quality: body.quality,
    style: body.style || 'Realistic Cinematic',
    language: body.language || 'en',
    voiceName: body.voiceName,
    musicMood: body.musicMood,
    includeNarration: body.includeNarration,
    includeMusic: body.includeMusic,
    includeSubtitles: body.includeSubtitles,
    mergeMode: body.mergeMode || 'cinematic',
    transitionEffect: body.transitionEffect || 'dissolve',
    introTitle: body.introTitle,
    outroTitle: body.outroTitle,
    characterAssetIds: body.characterAssetIds,
    characterIds: body.characterIds,
    referenceVideoAssetId: body.referenceVideoAssetId,
    existingMusicAssetId: body.existingMusicAssetId,
    existingAudioAssetId: body.existingAudioAssetId,
    scenes: body.scenes,
  });

  startBackgroundJob(jobId);

  const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
  const scenes = db
    .prepare(
      `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
       FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
       WHERE js.job_id = ? ORDER BY js.scene_index ASC`
    )
    .all(jobId);

  res.status(202).json({ job, scenes, projectId });
});

app.get('/api/jobs', (req: AuthedRequest, res: Response) => {
  const jobs = db
    .prepare(
      `SELECT j.*, COALESCE(a.duration_sec, 0) AS output_duration_sec, COALESCE(a.size_bytes, 0) AS output_size_bytes, COALESCE(a.width, 0) AS output_width, COALESCE(a.height, 0) AS output_height, COALESCE(p.title, '') AS project_title
       FROM jobs j
       LEFT JOIN assets a ON a.id = j.output_asset_id
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.owner_id = ?
       ORDER BY j.created_at DESC LIMIT 30`
    )
    .all(req.ownerId!);
  res.json({ jobs });
});

app.get('/api/jobs/:id', (req: AuthedRequest, res: Response) => {
  const job = db
    .prepare(
      `SELECT j.*, COALESCE(a.duration_sec, 0) AS output_duration_sec, COALESCE(a.size_bytes, 0) AS output_size_bytes, COALESCE(a.width, 0) AS output_width, COALESCE(a.height, 0) AS output_height, COALESCE(p.title, '') AS project_title
       FROM jobs j
       LEFT JOIN assets a ON a.id = j.output_asset_id
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.id = ? AND j.owner_id = ?`
    )
    .get(req.params.id, req.ownerId!);
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  const scenes = db
    .prepare(
      `SELECT js.*, COALESCE(a.duration_sec, 0) AS actual_duration_sec, COALESCE(a.width, 0) AS asset_width, COALESCE(a.height, 0) AS asset_height
       FROM job_scenes js LEFT JOIN assets a ON a.id = js.asset_id
       WHERE js.job_id = ? ORDER BY js.scene_index ASC`
    )
    .all(req.params.id);
  res.json({ job, scenes });
});

app.post('/api/jobs/:id/cancel', (req: AuthedRequest, res: Response) => {
  const ok = cancelJob(req.params.id, req.ownerId!);
  if (!ok) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/jobs/:id/resume', (req: AuthedRequest, res: Response) => {
  try {
    resumeJob(req.params.id, req.ownerId!);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Resume failed.' });
  }
});

app.post('/api/jobs/:id/merge-completed', async (req: AuthedRequest, res: Response) => {
  try {
    const outputAssetId = await mergeCompletedJobScenes(req.params.id, req.ownerId!);
    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(outputAssetId);
    res.json({ ok: true, outputAssetId, asset });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Merge failed.' });
  }
});

app.post('/api/jobs/:id/scenes/:sceneId/retry', async (req: AuthedRequest, res: Response) => {
  try {
    const body = (req.body || {}) as { prompt?: string };
    await retrySingleScene(req.params.id, req.params.sceneId, req.ownerId!, body.prompt);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
  }
});

app.post('/api/editor/regenerate-clip', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      prompt?: string;
      style?: string;
      aspectRatio?: AspectRatio;
      quality?: VideoQuality;
      durationSec?: number;
      cameraMotion?: string;
      title?: string;
    };
    const prompt = (body.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Enter a prompt to regenerate this scene clip.' });
      return;
    }
    const aspectRatio: AspectRatio =
      body.aspectRatio === '9:16' || body.aspectRatio === '1:1' ? body.aspectRatio : '16:9';
    const quality: VideoQuality = body.quality || '720p';
    const durationSec = Math.max(2, Math.min(10, Number(body.durationSec) || 10));
    const dims = getResolutionDimensions(quality, aspectRatio);

    const img = await generateFreeOnlineImage({
      prompt,
      style: body.style || 'Cinematic',
      aspectRatio: aspectRatio as ImageAspectRatio,
      providerId: 'auto',
    });

    const filename = `regen_clip_${crypto.randomUUID()}.mp4`;
    const filePath = path.join(GENERATED_DIR, filename);
    const probed = await renderImageToMotionClip({
      imagePath: img.filePath,
      outputPath: filePath,
      durationSec,
      width: dims.width,
      height: dims.height,
      cameraMotion: body.cameraMotion || 'zoom_in',
      motionIntensity: 'medium',
    });

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'video', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || prompt.slice(0, 60)).trim(),
      filename,
      filePath,
      probed.sizeBytes,
      probed.durationSec,
      probed.width,
      probed.height,
      JSON.stringify({ regenerated: true, imageProvider: img.providerId }),
      nowIso()
    );

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Scene regeneration failed.',
    });
  }
});

// 8b. Inline Editor Dialogue / Voice-Over Synthesis
app.post('/api/editor/synthesize-scene-dialogue', aiLimiter, async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      text?: string;
      voiceName?: string;
      voiceProfileId?: string;
      language?: string;
      title?: string;
      speed?: number;
      pitchSemitones?: number;
    };
    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Enter dialogue or voice-over text to synthesize.' });
      return;
    }

    let resolvedVoice = body.voiceName || 'Kore';
    let speed = Math.max(0.6, Math.min(1.6, Number(body.speed ?? 1.0)));
    let pitchSemitones = Math.max(-6, Math.min(6, Math.round(Number(body.pitchSemitones ?? 0))));
    let styleInstruction: string | undefined;

    if (body.voiceProfileId) {
      const profile = db
        .prepare(`SELECT * FROM voice_profiles WHERE id = ? AND owner_id = ?`)
        .get(body.voiceProfileId, req.ownerId!) as
        | {
            base_tts_voice?: string;
            speed?: number;
            pitch_semitones?: number;
            style_instruction?: string;
          }
        | undefined;
      if (profile) {
        resolvedVoice = profile.base_tts_voice || resolvedVoice;
        if (body.speed === undefined && profile.speed) speed = profile.speed;
        if (body.pitchSemitones === undefined && profile.pitch_semitones !== undefined) {
          pitchSemitones = profile.pitch_semitones;
        }
        styleInstruction = profile.style_instruction;
      }
    }

    const speech = await generateSpeechWithGemini({
      text,
      voiceName: resolvedVoice,
      styleInstruction,
      language: body.language || 'English',
    });

    const rawPath = path.join(TEMP_DIR, `ed_voice_raw_${crypto.randomUUID()}.wav`);
    fs.writeFileSync(rawPath, speech.wavBuffer);
    const finalFilename = `editor_dialogue_${crypto.randomUUID()}.wav`;
    const finalPath = path.join(GENERATED_DIR, finalFilename);

    let probed;
    if (speed !== 1.0 || pitchSemitones !== 0) {
      probed = await processAudioAdjustments({
        inputPath: rawPath,
        outputPath: finalPath,
        speed,
        pitchSemitones,
      });
      if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    } else {
      fs.renameSync(rawPath, finalPath);
      probed = await probeMedia(finalPath);
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, '', 'audio', ?, ?, 'audio/wav', ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      (body.title || `Dialogue (${resolvedVoice})`).slice(0, 80),
      finalFilename,
      finalPath,
      probed.sizeBytes,
      probed.durationSec,
      JSON.stringify({ voiceName: resolvedVoice, language: body.language || 'English', editorSynthesized: true }),
      nowIso()
    );

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json(classified);
  }
});

// 9. Professional Video Editor Render & Export
app.post('/api/editor/render', async (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body as {
      projectId?: string;
      title?: string;
      aspectRatio: AspectRatio;
      quality: VideoQuality;
      clips: Array<{
        id: string;
        assetId: string;
        kind: 'video' | 'image';
        durationSec: number;
        trimStartSec?: number;
        trimEndSec?: number;
        speed?: number;
        zoom?: number;
        cropMode?: 'cover' | 'contain';
        brightness?: number;
        contrast?: number;
        saturation?: number;
        volume?: number;
        transition?: 'none' | 'fade' | 'dissolve' | 'wipeleft';
        overlayText?: string;
      }>;
      narrationAssetId?: string;
      narrationVolume?: number;
      musicAssetId?: string;
      musicVolume?: number;
      musicFadeInSec?: number;
      musicFadeOutSec?: number;
      subtitles?: SubtitleCue[];
      introTitle?: string;
      outroTitle?: string;
    };

    if (!Array.isArray(body.clips) || body.clips.length === 0) {
      res.status(400).json({ error: 'Pre-flight check failed: timeline has no clips.' });
      return;
    }

    const resolvedClips: TimelineClipInput[] = [];
    for (const c of body.clips) {
      const asset = db
        .prepare(`SELECT file_path FROM assets WHERE id = ? AND owner_id = ?`)
        .get(c.assetId, req.ownerId!) as { file_path: string } | undefined;
      if (!asset || !fs.existsSync(asset.file_path)) {
        res.status(400).json({
          error: `Pre-flight media check failed: asset ${c.assetId} is missing or unavailable.`,
        });
        return;
      }
      resolvedClips.push({
        id: c.id,
        filePath: asset.file_path,
        kind: c.kind,
        durationSec: Number(c.durationSec) || 5,
        trimStartSec: c.trimStartSec,
        trimEndSec: c.trimEndSec,
        speed: c.speed,
        zoom: c.zoom,
        cropMode: c.cropMode,
        brightness: c.brightness,
        contrast: c.contrast,
        saturation: c.saturation,
        volume: c.volume,
        transition: c.transition,
        overlayText: c.overlayText,
      });
    }

    let narrationPath: string | undefined;
    if (body.narrationAssetId) {
      const nRow = db
        .prepare(`SELECT file_path FROM assets WHERE id = ? AND owner_id = ?`)
        .get(body.narrationAssetId, req.ownerId!) as { file_path: string } | undefined;
      if (!nRow || !fs.existsSync(nRow.file_path)) {
        res.status(400).json({ error: 'Pre-flight audio check failed: narration track missing.' });
        return;
      }
      narrationPath = nRow.file_path;
    }

    let musicPath: string | undefined;
    if (body.musicAssetId) {
      const mRow = db
        .prepare(`SELECT file_path FROM assets WHERE id = ? AND owner_id = ?`)
        .get(body.musicAssetId, req.ownerId!) as { file_path: string } | undefined;
      if (!mRow || !fs.existsSync(mRow.file_path)) {
        res.status(400).json({ error: 'Pre-flight audio check failed: music track missing.' });
        return;
      }
      musicPath = mRow.file_path;
    }

    const aspectRatio = body.aspectRatio || '16:9';
    const quality = body.quality || '720p';
    const dims = getResolutionDimensions(quality, aspectRatio);
    const filename = `export_${crypto.randomUUID()}.mp4`;
    const outputPath = path.join(EXPORTS_DIR, filename);

    const probed = await renderTimelineToMp4({
      clips: resolvedClips,
      width: dims.width,
      height: dims.height,
      narrationPath,
      narrationVolume: body.narrationVolume,
      musicPath,
      musicVolume: body.musicVolume,
      musicFadeInSec: body.musicFadeInSec,
      musicFadeOutSec: body.musicFadeOutSec,
      subtitles: body.subtitles,
      introTitle: body.introTitle,
      outroTitle: body.outroTitle,
      outputPath,
    });

    if (!fs.existsSync(outputPath) || probed.sizeBytes <= 0 || probed.durationSec <= 0) {
      res.status(500).json({ error: 'Output verification failed: rendered MP4 is empty.' });
      return;
    }

    const assetId = `asset_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
       VALUES (?, ?, ?, 'export', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assetId,
      req.ownerId!,
      body.projectId || '',
      (body.title || `Studio Export (${quality} ${aspectRatio})`).slice(0, 120),
      filename,
      outputPath,
      probed.sizeBytes,
      probed.durationSec,
      probed.width,
      probed.height,
      JSON.stringify({ quality, aspectRatio, clipCount: resolvedClips.length }),
      nowIso()
    );

    if (body.projectId) {
      db.prepare(
        `UPDATE projects SET output_asset_id = ?, status = 'rendered', updated_at = ? WHERE id = ? AND owner_id = ?`
      ).run(assetId, nowIso(), body.projectId, req.ownerId!);
    }

    const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId);
    res.status(201).json({ asset, verified: probed });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Video export failed.',
    });
  }
});

// Error handler for Multer / JSON
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(400).json({ error: err.message || 'Bad request.' });
});

async function startServer(): Promise<void> {
  const PORT = 3000;
  const recovered = recoverInterruptedJobs();
  if (recovered > 0) {
    console.log(`Recovered ${recovered} interrupted background job(s) for user resume.`);
  }
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Cinema Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
