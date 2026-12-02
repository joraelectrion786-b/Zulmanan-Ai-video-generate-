import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { EXPORTS_DIR, GENERATED_DIR, TEMP_DIR } from './config.ts';
import { db, logUsage, nowIso } from './db.ts';
import {
  generateFreeOnlineImage,
  type ImageAspectRatio,
} from './freeImageProvider.ts';
import {
  FREE_VIDEO_UNAVAILABLE_MESSAGE,
  generateOnlineFreeClip,
} from './freeVideoProvider.ts';
import {
  classifyGeminiError,
  generateSpeechWithGemini,
} from './gemini.ts';
import { attemptFreeLipSync } from './lipSyncProvider.ts';
import {
  getResolutionDimensions,
  type AspectRatio,
  type TierMode,
  type VideoQuality,
} from './models.ts';
import {
  generateProceduralSoundbed,
  generateSceneMatchedSoundtrack,
  probeMedia,
  processAudioAdjustments,
  renderImageToMotionClip,
  renderTimelineToMp4,
  type SubtitleCue,
  type TimelineClipInput,
} from './videoProcessor.ts';
import { addAssetToSeries, combineSeriesVideo } from './seriesService.ts';

const execFileAsync = promisify(execFile);

export interface CharacterVoiceAssignment {
  voiceName: string;
  voiceProfileId?: string;
  speed?: number;
  pitchSemitones?: number;
  styleInstruction?: string;
}

export interface JobSceneInput {
  sceneIndex: number;
  title: string;
  durationSec: number;
  prompt: string;
  visualPrompt?: string;
  narrationText?: string;
  characterName?: string;
  dialogueText?: string;
  subtitleText?: string;
  voiceProfileId?: string;
  voiceName?: string;
  facialExpression?: string;
  bodyMovement?: string;
  sceneLocation?: string;
  sceneMood?: string;
  startTimestampSec?: number;
  endTimestampSec?: number;
  cameraMotion?: string;
  motionIntensity?: 'low' | 'medium' | 'high';
  sourceImageAssetId?: string;
}

export interface CreateJobOptions {
  ownerId: string;
  projectId: string;
  seriesId?: string;
  jobType: string;
  providerId: string;
  tierMode: TierMode;
  aspectRatio: AspectRatio;
  quality: VideoQuality;
  style?: string;
  language: string;
  voiceName?: string;
  characterVoices?: Record<string, CharacterVoiceAssignment>;
  enableLipSync?: boolean;
  musicMood?: string;
  musicInstrument?: string;
  musicIntensity?: string;
  autoSceneMusic?: boolean;
  includeNarration?: boolean;
  includeMusic?: boolean;
  includeSubtitles?: boolean;
  mergeMode?: 'quick' | 'cinematic';
  transitionEffect?: 'none' | 'fade' | 'dissolve' | 'wipeleft';
  narrationVolume?: number;
  musicVolume?: number;
  musicFadeInSec?: number;
  musicFadeOutSec?: number;
  introTitle?: string;
  outroTitle?: string;
  characterAssetIds?: string[];
  characterIds?: string[];
  referenceVideoAssetId?: string;
  existingMusicAssetId?: string;
  existingAudioAssetId?: string;
  targetDurationSec?: number;
  clipDurationSec?: number;
  scenes: JobSceneInput[];
}

const activeCancellations = new Set<string>();

function createAssetRow(params: {
  ownerId: string;
  projectId: string;
  kind: 'image' | 'video' | 'audio' | 'music' | 'export';
  title: string;
  filename: string;
  mimeType: string;
  filePath: string;
  sizeBytes: number;
  durationSec?: number;
  width?: number;
  height?: number;
  metadata?: Record<string, unknown>;
}): string {
  const id = `asset_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.ownerId,
    params.projectId,
    params.kind,
    params.title,
    params.filename,
    params.mimeType,
    params.filePath,
    params.sizeBytes,
    params.durationSec ?? 0,
    params.width ?? 0,
    params.height ?? 0,
    JSON.stringify(params.metadata ?? {}),
    nowIso()
  );
  return id;
}

function getAssetFile(
  assetId: string,
  ownerId: string
): { file_path: string; mime_type: string; duration_sec: number } | null {
  if (!assetId) return null;
  const row = db
    .prepare(`SELECT file_path, mime_type, duration_sec FROM assets WHERE id = ? AND owner_id = ?`)
    .get(assetId, ownerId) as
    | { file_path: string; mime_type: string; duration_sec: number }
    | undefined;
  if (!row || !fs.existsSync(row.file_path)) return null;
  return row;
}

function buildCharacterContext(
  ownerId: string,
  characterIds: string[] = [],
  characterAssetIds: string[] = []
): { notes: string; refImages: Array<{ data: Buffer; mimeType: string }> } {
  const noteLines: string[] = [];
  const refImages: Array<{ data: Buffer; mimeType: string }> = [];

  for (const cid of characterIds) {
    const c = db
      .prepare(
        `SELECT name, appearance_description, reference_asset_id FROM characters WHERE id = ? AND owner_id = ?`
      )
      .get(cid, ownerId) as
      | { name: string; appearance_description: string; reference_asset_id: string }
      | undefined;
    if (c) {
      noteLines.push(`${c.name}: ${c.appearance_description}`);
      if (c.reference_asset_id) {
        const ref = getAssetFile(c.reference_asset_id, ownerId);
        if (ref && refImages.length < 2) {
          refImages.push({ data: fs.readFileSync(ref.file_path), mimeType: ref.mime_type });
        }
      }
    }
  }

  for (const aid of characterAssetIds) {
    if (refImages.length >= 2) break;
    const ref = getAssetFile(aid, ownerId);
    if (ref) {
      refImages.push({ data: fs.readFileSync(ref.file_path), mimeType: ref.mime_type });
    }
  }

  return {
    notes: noteLines.join('; '),
    refImages,
  };
}

function resolveSceneVoiceConfig(
  ownerId: string,
  scene: Record<string, unknown>,
  config: Record<string, unknown>
): CharacterVoiceAssignment {
  const fallbackVoice = String(config.voiceName || 'Kore');
  const sceneVoiceProfileId = String(scene.voice_profile_id || '').trim();
  const sceneVoiceName = String(scene.voice_name || '').trim();
  const charName = String(scene.character_name || '').trim();
  const charMap = (config.characterVoices || {}) as Record<string, CharacterVoiceAssignment>;

  const mapped =
    (charName && charMap[charName]) ||
    (charName && charMap[charName.toLowerCase()]) ||
    undefined;

  const profileId = mapped?.voiceProfileId || sceneVoiceProfileId;
  if (profileId) {
    const vp = db
      .prepare(
        `SELECT base_tts_voice, speed, pitch_semitones, style_instruction FROM voice_profiles WHERE id = ? AND owner_id = ?`
      )
      .get(profileId, ownerId) as
      | {
          base_tts_voice: string;
          speed: number;
          pitch_semitones: number;
          style_instruction: string;
        }
      | undefined;
    if (vp) {
      return {
        voiceName: vp.base_tts_voice || sceneVoiceName || fallbackVoice,
        voiceProfileId: profileId,
        speed: vp.speed ?? 1.0,
        pitchSemitones: vp.pitch_semitones ?? 0,
        styleInstruction: vp.style_instruction || 'Natural expressive dialogue',
      };
    }
  }

  return {
    voiceName: mapped?.voiceName || sceneVoiceName || fallbackVoice,
    speed: mapped?.speed ?? 1.0,
    pitchSemitones: mapped?.pitchSemitones ?? 0,
    styleInstruction: mapped?.styleInstruction,
  };
}

export function createJobRecord(opts: CreateJobOptions): string {
  const jobId = `job_${crypto.randomUUID()}`;
  const ts = nowIso();
  const estCost = 0;

  db.prepare(
    `INSERT INTO jobs (id, owner_id, project_id, series_id, job_type, status, total_scenes, completed_scenes, failed_scenes, current_scene_index, current_step, error_message, provider_id, estimated_cost_usd, config_json, output_asset_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'queued', ?, 0, 0, 0, 'Queued for parallel generation', '', ?, ?, ?, '', ?, ?)`
  ).run(
    jobId,
    opts.ownerId,
    opts.projectId,
    opts.seriesId || '',
    opts.jobType,
    opts.scenes.length,
    opts.providerId,
    estCost,
    JSON.stringify({
      tierMode: 'free',
      seriesId: opts.seriesId || '',
      aspectRatio: opts.aspectRatio,
      quality: opts.quality,
      style: opts.style || 'Realistic Cinematic',
      language: opts.language,
      voiceName: opts.voiceName || 'Kore',
      characterVoices: opts.characterVoices || {},
      enableLipSync: Boolean(opts.enableLipSync),
      musicMood: opts.musicMood || 'Cinematic',
      musicInstrument: opts.musicInstrument || 'Orchestral',
      musicIntensity: opts.musicIntensity || 'Balanced',
      autoSceneMusic: opts.autoSceneMusic !== false,
      includeNarration: Boolean(opts.includeNarration),
      includeMusic: Boolean(opts.includeMusic),
      includeSubtitles: Boolean(opts.includeSubtitles),
      mergeMode: opts.mergeMode || 'cinematic',
      transitionEffect: opts.transitionEffect || 'dissolve',
      narrationVolume: opts.narrationVolume ?? 1.15,
      musicVolume: opts.musicVolume ?? 0.34,
      musicFadeInSec: opts.musicFadeInSec ?? 1.5,
      musicFadeOutSec: opts.musicFadeOutSec ?? 2.0,
      introTitle: opts.introTitle || '',
      outroTitle: opts.outroTitle || '',
      characterAssetIds: opts.characterAssetIds || [],
      characterIds: opts.characterIds || [],
      referenceVideoAssetId: opts.referenceVideoAssetId || '',
      existingMusicAssetId: opts.existingMusicAssetId || '',
      existingAudioAssetId: opts.existingAudioAssetId || '',
      targetDurationSec: opts.targetDurationSec || 0,
      clipDurationSec: opts.clipDurationSec || 10,
    }),
    ts,
    ts
  );

  const insertScene = db.prepare(
    `INSERT INTO job_scenes (
       id, job_id, scene_index, title, duration_sec, prompt, visual_prompt, narration_text,
       character_name, voice_profile_id, voice_name, dialogue_text, subtitle_text,
       facial_expression, body_movement, scene_location, scene_mood,
       start_timestamp_sec, end_timestamp_sec, lip_sync_status,
       camera_motion, motion_intensity, status, asset_id, audio_asset_id, source_image_asset_id,
       retry_count, error_message, interaction_id, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', '', '', ?, 0, '', '', ?)`
  );

  let cursor = 0;
  for (const s of opts.scenes) {
    const dur = Math.max(2, Math.min(10, Number(s.durationSec) || 10));
    const startSec =
      typeof s.startTimestampSec === 'number' ? s.startTimestampSec : cursor;
    const endSec =
      typeof s.endTimestampSec === 'number' ? s.endTimestampSec : startSec + dur;
    cursor = endSec;

    const spokenText = (s.dialogueText || s.narrationText || '').trim();
    const charName = (s.characterName || '').trim();
    const subtitle =
      (s.subtitleText || '').trim() ||
      (charName && spokenText ? `${charName}: ${spokenText}` : spokenText);

    insertScene.run(
      `scene_${crypto.randomUUID()}`,
      jobId,
      s.sceneIndex,
      s.title || `Scene ${s.sceneIndex}`,
      dur,
      s.prompt,
      s.visualPrompt || s.prompt,
      s.narrationText || spokenText,
      charName,
      s.voiceProfileId || '',
      s.voiceName || opts.voiceName || 'Kore',
      spokenText,
      subtitle,
      s.facialExpression || '',
      s.bodyMovement || '',
      s.sceneLocation || '',
      s.sceneMood || opts.musicMood || 'Cinematic',
      startSec,
      endSec,
      opts.enableLipSync ? 'pending' : 'not_requested',
      s.cameraMotion || 'zoom_in',
      s.motionIntensity || 'medium',
      s.sourceImageAssetId || '',
      ts
    );
  }

  return jobId;
}

export function startBackgroundJob(jobId: string): void {
  setImmediate(() => {
    void runJobPipeline(jobId);
  });
}

export function cancelJob(jobId: string, ownerId: string): boolean {
  const row = db
    .prepare(`SELECT id, status FROM jobs WHERE id = ? AND owner_id = ?`)
    .get(jobId, ownerId) as { id: string; status: string } | undefined;
  if (!row) return false;
  activeCancellations.add(jobId);
  db.prepare(
    `UPDATE jobs SET status = 'cancelled', current_step = 'Cancelled by user', updated_at = ? WHERE id = ?`
  ).run(nowIso(), jobId);
  db.prepare(
    `UPDATE job_scenes SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status IN ('queued', 'processing')`
  ).run(nowIso(), jobId);
  return true;
}

async function processSingleScene(params: {
  job: Record<string, unknown>;
  config: Record<string, unknown>;
  scene: Record<string, unknown>;
}): Promise<void> {
  const jobId = String(params.job.id);
  const ownerId = String(params.job.owner_id);
  const projectId = String(params.job.project_id);
  const jobType = String(params.job.job_type);
  const providerId = String(params.job.provider_id);
  const sceneId = String(params.scene.id);
  const sceneIndex = Number(params.scene.scene_index);
  const requestedDurationSec = Math.max(2, Math.min(10, Number(params.scene.duration_sec) || 10));
  const aspectRatio = String(params.config.aspectRatio || '16:9') as AspectRatio;
  const quality = String(params.config.quality || '720p') as VideoQuality;
  const style = String(params.config.style || 'Realistic Cinematic');
  const language = String(params.config.language || 'English');
  const dims = getResolutionDimensions(quality, aspectRatio);

  const charIds = Array.isArray(params.config.characterIds)
    ? (params.config.characterIds as string[])
    : [];
  const charAssetIds = Array.isArray(params.config.characterAssetIds)
    ? (params.config.characterAssetIds as string[])
    : [];
  const charCtx = buildCharacterContext(ownerId, charIds, charAssetIds);

  db.prepare(
    `UPDATE job_scenes SET status = 'processing', error_message = '', updated_at = ? WHERE id = ?`
  ).run(nowIso(), sceneId);
  db.prepare(
    `UPDATE jobs SET current_scene_index = ?, current_step = ?, updated_at = ? WHERE id = ?`
  ).run(
    sceneIndex,
    `Generating Clip ${sceneIndex}: ${String(params.scene.title)}`,
    nowIso(),
    jobId
  );

  const maxAttempts = 2;
  let lastError = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (activeCancellations.has(jobId)) {
      db.prepare(`UPDATE job_scenes SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(
        nowIso(),
        sceneId
      );
      return;
    }

    try {
      let generatedVideoPath = '';
      let interactionId = providerId;
      let resolvedSourceImgId = String(params.scene.source_image_asset_id || '');
      let sourceImgPath = '';
      if (resolvedSourceImgId) {
        const srcAsset = getAssetFile(resolvedSourceImgId, ownerId);
        if (srcAsset) sourceImgPath = srcAsset.file_path;
      }

      const baseVisualPrompt = String(params.scene.visual_prompt || params.scene.prompt);
      const actionTraits = [
        String(params.scene.facial_expression || '').trim()
          ? `Facial Expression: ${String(params.scene.facial_expression).trim()}`
          : '',
        String(params.scene.body_movement || '').trim()
          ? `Body Movement: ${String(params.scene.body_movement).trim()}`
          : '',
        String(params.scene.scene_location || '').trim()
          ? `Location: ${String(params.scene.scene_location).trim()}`
          : '',
      ]
        .filter(Boolean)
        .join('. ');
      const promptWithBehavior = actionTraits
        ? `${baseVisualPrompt}. ${actionTraits}`
        : baseVisualPrompt;
      const continuityPrompt = charCtx.notes
        ? `${promptWithBehavior}. Consistent Characters: ${charCtx.notes}`
        : promptWithBehavior;

      // Step A: Synthesize dialogue / narration speech audio first (or concurrently)
      // so Dialogue mode never produces silent scenes and lip-sync can inspect the real speech WAV.
      let audioAssetId = String(params.scene.audio_asset_id || '');
      let existingSpeechFile = audioAssetId ? getAssetFile(audioAssetId, ownerId) : null;
      const isDialogueMode = jobType === 'dialogue_video';
      const rawDialogue = String(
        params.scene.dialogue_text || params.scene.narration_text || ''
      ).trim();
      const spokenLine =
        rawDialogue ||
        (isDialogueMode ? String(params.scene.prompt || params.scene.title || 'Scene narration') : '');

      const speakerVoice = resolveSceneVoiceConfig(ownerId, params.scene, params.config);

      const shouldGenerateSpeech =
        !existingSpeechFile &&
        Boolean(spokenLine) &&
        (isDialogueMode || Boolean(params.config.includeNarration));

      const speechPromise = shouldGenerateSpeech
        ? (async () => {
            const tts = await generateSpeechWithGemini({
              text: spokenLine,
              voiceName: speakerVoice.voiceName,
              styleInstruction:
                speakerVoice.styleInstruction ||
                (isDialogueMode ? 'Natural expressive film character dialogue' : undefined),
              language,
            });
            const rawWavPath = path.join(TEMP_DIR, `narr_raw_${sceneId}.wav`);
            const wavName = `narr_${sceneId}.wav`;
            const wavPath = path.join(GENERATED_DIR, wavName);
            fs.writeFileSync(rawWavPath, tts.wavBuffer);

            const spd = Number(speakerVoice.speed ?? 1.0);
            const pch = Number(speakerVoice.pitchSemitones ?? 0);
            let audioProbe;
            if (spd !== 1.0 || pch !== 0) {
              audioProbe = await processAudioAdjustments({
                inputPath: rawWavPath,
                outputPath: wavPath,
                speed: spd,
                pitchSemitones: pch,
              });
              if (fs.existsSync(rawWavPath)) fs.unlinkSync(rawWavPath);
            } else {
              fs.renameSync(rawWavPath, wavPath);
              audioProbe = await probeMedia(wavPath);
            }

            const newAudioId = createAssetRow({
              ownerId,
              projectId,
              kind: 'audio',
              title: `Scene ${sceneIndex} · ${String(params.scene.character_name || speakerVoice.voiceName)}`,
              filename: wavName,
              mimeType: 'audio/wav',
              filePath: wavPath,
              sizeBytes: audioProbe.sizeBytes,
              durationSec: audioProbe.durationSec,
              metadata: {
                jobId,
                sceneIndex,
                characterName: String(params.scene.character_name || ''),
                voiceName: speakerVoice.voiceName,
                voiceProfileId: speakerVoice.voiceProfileId || '',
              },
            });
            return { assetId: newAudioId, filePath: wavPath };
          })()
        : Promise.resolve(
            existingSpeechFile
              ? { assetId: audioAssetId, filePath: existingSpeechFile.file_path }
              : null
          );

      // Step B: Keyframe image generation (skipped if user provided sourceImage or Online ZeroGPU handles T2V)
      const visualAssetPromise = (async () => {
        if (
          providerId === 'hf-zerogpu-ltx-video-distilled' ||
          providerId === 'hf-zerogpu-wan2-1-fast'
        ) {
          const clipResult = await generateOnlineFreeClip({
            prompt: continuityPrompt,
            aspectRatio,
            durationSec: requestedDurationSec,
            sourceImagePath: sourceImgPath || undefined,
            providerId,
            style,
          });
          logUsage({
            id: `use_${crypto.randomUUID()}`,
            ownerId,
            providerId: 'Hugging Face ZeroGPU',
            modelId: clipResult.providerId,
            operation: 'free_online_video_clip',
            tierMode: 'free',
            estimatedCostUsd: 0,
            status: 'success',
          });
          return {
            mode: 'online' as const,
            videoPath: clipResult.filePath,
            interactionId: clipResult.providerId,
            sourceImgPath: sourceImgPath || clipResult.generatedKeyframePath || '',
          };
        }

        if (!sourceImgPath) {
          const generatedKeyframe = await generateFreeOnlineImage({
            prompt: baseVisualPrompt,
            style,
            aspectRatio: aspectRatio as ImageAspectRatio,
            providerId: 'auto',
            referenceImages: charCtx.refImages,
            characterNotes: charCtx.notes,
          });

          sourceImgPath = generatedKeyframe.filePath;
          resolvedSourceImgId = createAssetRow({
            ownerId,
            projectId,
            kind: 'image',
            title: `Scene ${sceneIndex} Frame: ${String(params.scene.title)}`,
            filename: generatedKeyframe.filename,
            mimeType: generatedKeyframe.mimeType,
            filePath: generatedKeyframe.filePath,
            sizeBytes: generatedKeyframe.sizeBytes,
            width: generatedKeyframe.width,
            height: generatedKeyframe.height,
            metadata: {
              jobId,
              sceneIndex,
              providerId: generatedKeyframe.providerId,
              providerName: generatedKeyframe.providerName,
            },
          });

          db.prepare(
            `UPDATE job_scenes SET source_image_asset_id = ?, updated_at = ? WHERE id = ?`
          ).run(resolvedSourceImgId, nowIso(), sceneId);
        }

        return {
          mode: 'keyframe' as const,
          videoPath: '',
          interactionId: 'ffmpeg-motion-renderer',
          sourceImgPath,
        };
      })();

      const [speechResult, visualResult] = await Promise.all([
        speechPromise.catch((ttsErr) => {
          if (isDialogueMode) {
            throw new Error(
              `Dialogue speech synthesis failed on Scene ${sceneIndex}: ${
                ttsErr instanceof Error ? ttsErr.message : String(ttsErr)
              }`
            );
          }
          console.warn(`Scene ${sceneIndex} optional TTS skipped:`, ttsErr);
          return null;
        }),
        visualAssetPromise,
      ]);

      if (speechResult) {
        audioAssetId = speechResult.assetId;
      }

      if (isDialogueMode && !audioAssetId) {
        throw new Error(`Dialogue mode requires generated speech audio for Scene ${sceneIndex}.`);
      }

      let lipSyncStatus = String(params.scene.lip_sync_status || 'not_requested');

      if (visualResult.mode === 'online') {
        generatedVideoPath = visualResult.videoPath;
        interactionId = visualResult.interactionId;
      } else {
        const fname = `clip_${sceneId}_${Date.now()}.mp4`;
        generatedVideoPath = path.join(GENERATED_DIR, fname);

        let lipSyncApplied = false;
        if (params.config.enableLipSync && speechResult?.filePath && visualResult.sourceImgPath) {
          const lipRes = await attemptFreeLipSync({
            sourceImagePath: visualResult.sourceImgPath,
            audioPath: speechResult.filePath,
            outputPath: generatedVideoPath,
          });
          if (lipRes.applied) {
            lipSyncApplied = true;
            lipSyncStatus = `applied (${lipRes.providerName})`;
            interactionId = lipRes.providerName;
          } else {
            lipSyncStatus = `unavailable: ${lipRes.reason}`;
          }
        } else if (!params.config.enableLipSync) {
          lipSyncStatus = 'not_requested';
        }

        if (!lipSyncApplied) {
          await renderImageToMotionClip({
            imagePath: visualResult.sourceImgPath,
            outputPath: generatedVideoPath,
            durationSec: requestedDurationSec,
            width: dims.width,
            height: dims.height,
            cameraMotion: String(params.scene.camera_motion || 'zoom_in'),
            motionIntensity: String(params.scene.motion_intensity || 'medium') as
              | 'low'
              | 'medium'
              | 'high',
          });
          interactionId = 'ffmpeg-motion-renderer';
        }
      }

      const probe = await probeMedia(generatedVideoPath);
      if (!probe.hasVideo || probe.durationSec <= 0) {
        throw new Error('Generated video clip failed verification.');
      }

      const assetId = createAssetRow({
        ownerId,
        projectId,
        kind: 'video',
        title: `Scene ${sceneIndex}: ${String(params.scene.title)}`,
        filename: path.basename(generatedVideoPath),
        mimeType: 'video/mp4',
        filePath: generatedVideoPath,
        sizeBytes: probe.sizeBytes,
        durationSec: probe.durationSec,
        width: probe.width,
        height: probe.height,
        metadata: {
          jobId,
          sceneIndex,
          requestedDurationSec,
          actualDurationSec: probe.durationSec,
          providerId: interactionId,
          characterName: String(params.scene.character_name || ''),
          lipSyncStatus,
        },
      });

      db.prepare(
        `UPDATE job_scenes
         SET status = 'completed', asset_id = ?, audio_asset_id = ?, voice_name = ?, lip_sync_status = ?, interaction_id = ?, error_message = '', updated_at = ?
         WHERE id = ?`
      ).run(
        assetId,
        audioAssetId,
        speakerVoice.voiceName,
        lipSyncStatus,
        interactionId,
        nowIso(),
        sceneId
      );
      return;
    } catch (err) {
      const classified = classifyGeminiError(err);
      lastError = err instanceof Error ? err.message : classified.message;
      db.prepare(
        `UPDATE job_scenes SET retry_count = retry_count + 1, error_message = ?, updated_at = ? WHERE id = ?`
      ).run(lastError, nowIso(), sceneId);

      if (
        lastError === FREE_VIDEO_UNAVAILABLE_MESSAGE ||
        classified.requiresPaidKey ||
        classified.status === 400 ||
        classified.status === 403
      ) {
        break;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }

  db.prepare(
    `UPDATE job_scenes SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`
  ).run(lastError || 'Scene generation failed.', nowIso(), sceneId);
}

async function buildAlignedAudioTrack(params: {
  jobId: string;
  segments: Array<{ wavPath: string | null; slotDurSec: number }>;
}): Promise<string> {
  const anyAudio = params.segments.some((s) => Boolean(s.wavPath));
  if (!anyAudio) return '';

  const workDir = path.join(TEMP_DIR, `audio_align_${params.jobId}_${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    const alignedFiles: string[] = [];
    for (let i = 0; i < params.segments.length; i++) {
      const seg = params.segments[i];
      const slotDur = Math.max(1.0, seg.slotDurSec);
      const outWav = path.join(workDir, `seg_${String(i + 1).padStart(3, '0')}.wav`);

      if (!seg.wavPath || !fs.existsSync(seg.wavPath)) {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'anullsrc=channel_layout=stereo:sample_rate=44100',
            '-t',
            slotDur.toFixed(3),
            '-c:a',
            'pcm_s16le',
            outWav,
          ],
          { timeout: 30000 }
        );
      } else {
        const probe = await probeMedia(seg.wavPath);
        const rawDur = probe.durationSec || 0;
        let tempoFactor = 1.0;
        if (rawDur > slotDur - 0.15) {
          // Gently speed up long lines to fit cleanly without clipping
          tempoFactor = Math.min(1.65, rawDur / Math.max(0.5, slotDur - 0.15));
        } else if (rawDur > 1.2 && rawDur < slotDur * 0.72) {
          // Gently slow brisk lines (max 14% slower) so dialogue comfortably spans the scene
          tempoFactor = Math.max(0.86, rawDur / (slotDur * 0.78));
        }

        const filters = [
          'aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo',
          ...(Math.abs(tempoFactor - 1.0) > 0.02 ? [`atempo=${tempoFactor.toFixed(3)}`] : []),
          `apad=whole_dur=${slotDur.toFixed(3)}`,
        ];

        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            seg.wavPath,
            '-af',
            filters.join(','),
            '-t',
            slotDur.toFixed(3),
            '-c:a',
            'pcm_s16le',
            outWav,
          ],
          { timeout: 45000 }
        );
      }
      alignedFiles.push(outWav);
    }

    const listPath = path.join(workDir, 'concat_audio.txt');
    fs.writeFileSync(
      listPath,
      alignedFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n')
    );

    const mergedPath = path.join(TEMP_DIR, `dialogue_master_${params.jobId}_${Date.now()}.wav`);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c:a', 'pcm_s16le', mergedPath],
      { timeout: 300000 }
    );
    return mergedPath;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export async function finalizeJobRender(
  jobId: string,
  allowPartialCompleted = false
): Promise<void> {
  const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!job) return;

  const ownerId = String(job.owner_id);
  const projectId = String(job.project_id);
  const config = JSON.parse(String(job.config_json || '{}')) as Record<string, unknown>;
  const scenes = db
    .prepare(`SELECT * FROM job_scenes WHERE job_id = ? ORDER BY scene_index ASC`)
    .all(jobId) as Array<Record<string, unknown>>;

  const completedScenes = scenes.filter((s) => s.status === 'completed' && s.asset_id);
  const failedScenes = scenes.filter((s) => s.status === 'failed');

  db.prepare(
    `UPDATE jobs SET completed_scenes = ?, failed_scenes = ?, updated_at = ? WHERE id = ?`
  ).run(completedScenes.length, failedScenes.length, nowIso(), jobId);

  if (activeCancellations.has(jobId) || job.status === 'cancelled') {
    activeCancellations.delete(jobId);
    return;
  }

  if (
    completedScenes.length === 0 ||
    (!allowPartialCompleted && (failedScenes.length > 0 || completedScenes.length !== scenes.length))
  ) {
    const firstErr = String(failedScenes[0]?.error_message || 'One or more scenes failed.');
    db.prepare(
      `UPDATE jobs SET status = 'failed', current_step = 'Scene generation incomplete', error_message = ?, updated_at = ? WHERE id = ?`
    ).run(firstErr, nowIso(), jobId);
    return;
  }

  db.prepare(
    `UPDATE jobs SET current_step = ?, updated_at = ? WHERE id = ?`
  ).run(
    `Synchronizing ${completedScenes.length} dialogue clips, sidechain music & subtitles into final MP4`,
    nowIso(),
    jobId
  );

  const aspectRatio = String(config.aspectRatio || '16:9') as AspectRatio;
  const quality = String(config.quality || '720p') as VideoQuality;
  const dims = getResolutionDimensions(quality, aspectRatio);
  const mergeMode = String(config.mergeMode || 'cinematic') === 'quick' ? 'quick' : 'cinematic';
  const transType =
    (String(config.transitionEffect || 'dissolve') as 'none' | 'fade' | 'dissolve' | 'wipeleft');

  const clips: TimelineClipInput[] = [];
  const subtitles: SubtitleCue[] = [];
  const audioSegments: Array<{ wavPath: string | null; slotDurSec: number }> = [];
  const hasIntro = Boolean(String(config.introTitle || '').trim());
  if (hasIntro) {
    audioSegments.push({ wavPath: null, slotDurSec: 3 });
  }

  let cursorSec = hasIntro ? 3 : 0;

  for (let i = 0; i < completedScenes.length; i++) {
    const s = completedScenes[i];
    const asset = getAssetFile(String(s.asset_id), ownerId);
    if (!asset) {
      db.prepare(
        `UPDATE jobs SET status = 'failed', error_message = 'Missing scene video file on disk.', updated_at = ? WHERE id = ?`
      ).run(nowIso(), jobId);
      return;
    }
    const dur = asset.duration_sec || Number(s.duration_sec) || 10;
    const isLast = i === completedScenes.length - 1;
    // Account for hierarchical xfade overlap (0.45s between adjacent clips in cinematic mode)
    const nextOverlap =
      mergeMode === 'cinematic' && completedScenes.length >= 2 && !isLast
        ? Math.min(0.45, dur / 3)
        : 0;
    const effectiveSlotDur = Math.max(1.0, dur - nextOverlap);

    clips.push({
      id: String(s.id),
      filePath: asset.file_path,
      kind: 'video',
      durationSec: dur,
      transition: mergeMode === 'quick' ? 'none' : transType,
    });

    const subText = String(
      s.subtitle_text || s.dialogue_text || s.narration_text || ''
    ).trim();
    if (config.includeSubtitles && subText) {
      subtitles.push({
        startSec: Number((cursorSec + 0.15).toFixed(2)),
        endSec: Number((cursorSec + Math.max(1.5, effectiveSlotDur - 0.25)).toFixed(2)),
        text: subText,
      });
    }

    db.prepare(
      `UPDATE job_scenes SET start_timestamp_sec = ?, end_timestamp_sec = ?, updated_at = ? WHERE id = ?`
    ).run(
      Number(cursorSec.toFixed(2)),
      Number((cursorSec + effectiveSlotDur).toFixed(2)),
      nowIso(),
      String(s.id)
    );

    let wavPath: string | null = null;
    if (s.audio_asset_id) {
      const aFile = getAssetFile(String(s.audio_asset_id), ownerId);
      if (aFile) wavPath = aFile.file_path;
    }
    audioSegments.push({ wavPath, slotDurSec: effectiveSlotDur });
    cursorSec += effectiveSlotDur;
  }

  const isDialogueJob = String(job.job_type) === 'dialogue_video';
  let narrationPath = '';
  const existingAudioId = String(config.existingAudioAssetId || '');
  if (existingAudioId) {
    const existingAudio = getAssetFile(existingAudioId, ownerId);
    if (existingAudio) narrationPath = existingAudio.file_path;
  } else {
    narrationPath = await buildAlignedAudioTrack({
      jobId,
      segments: audioSegments,
    });
  }

  if (isDialogueJob && !narrationPath) {
    db.prepare(
      `UPDATE jobs SET status = 'failed', current_step = 'Dialogue audio verification failed', error_message = 'Dialogue mode requires audible character speech tracks; none were generated.', updated_at = ? WHERE id = ?`
    ).run(nowIso(), jobId);
    return;
  }

  let musicPath = '';
  const existingMusicId = String(config.existingMusicAssetId || '');
  if (existingMusicId) {
    const mAsset = getAssetFile(existingMusicId, ownerId);
    if (mAsset) musicPath = mAsset.file_path;
  } else if (config.includeMusic) {
    const mOut = path.join(GENERATED_DIR, `bgm_${jobId}.mp3`);
    const sceneSegments = completedScenes.map((s) => ({
      mood: String(s.scene_mood || config.musicMood || 'Cinematic'),
      durationSec: Number(s.duration_sec || 10),
    }));
    const useSceneMatched = config.autoSceneMusic !== false && sceneSegments.length > 0;
    if (useSceneMatched) {
      await generateSceneMatchedSoundtrack({
        segments: sceneSegments,
        defaultMood: String(config.musicMood || 'Cinematic'),
        instrument: String(config.musicInstrument || 'Orchestral'),
        intensity: String(config.musicIntensity || 'Balanced'),
        outputPath: mOut,
      });
    } else {
      await generateProceduralSoundbed({
        mood: String(config.musicMood || 'Cinematic'),
        category: String(config.musicMood || 'Cinematic'),
        instrument: String(config.musicInstrument || 'Orchestral'),
        intensity: String(config.musicIntensity || 'Balanced'),
        durationSec: Math.max(10, Math.round(cursorSec) + 2),
        outputPath: mOut,
      });
    }
    musicPath = mOut;
  }

  const finalFilename = `cinema_${jobId}.mp4`;
  const finalPath = path.join(EXPORTS_DIR, finalFilename);

  const isMusicVideoJob = String(job.job_type) === 'music_video';
  const resolvedNarrVol =
    typeof config.narrationVolume === 'number' ? config.narrationVolume : 1.15;
  const resolvedMusicVol =
    typeof config.musicVolume === 'number'
      ? config.musicVolume
      : isMusicVideoJob
        ? 0.95
        : 0.34;
  const resolvedFadeIn =
    typeof config.musicFadeInSec === 'number' ? config.musicFadeInSec : 1.5;
  const resolvedFadeOut =
    typeof config.musicFadeOutSec === 'number' ? config.musicFadeOutSec : 2.0;

  try {
    const finalProbe = await renderTimelineToMp4({
      clips,
      width: dims.width,
      height: dims.height,
      mergeMode,
      narrationPath: narrationPath || undefined,
      narrationVolume: resolvedNarrVol,
      musicPath: musicPath || undefined,
      musicVolume: resolvedMusicVol,
      musicFadeInSec: resolvedFadeIn,
      musicFadeOutSec: resolvedFadeOut,
      subtitles: subtitles.length > 0 ? subtitles : undefined,
      introTitle: String(config.introTitle || ''),
      outroTitle: String(config.outroTitle || ''),
      outputPath: finalPath,
    });

    if (!fs.existsSync(finalPath) || finalProbe.sizeBytes <= 0 || finalProbe.durationSec <= 0) {
      throw new Error('Rendered MP4 failed output verification.');
    }
    if ((isMusicVideoJob || isDialogueJob) && !finalProbe.hasAudio) {
      throw new Error('Export failed audio stream verification (dialogue/music track missing).');
    }

    const exportAssetId = createAssetRow({
      ownerId,
      projectId,
      kind: 'export',
      title: `Long Video Export (${completedScenes.length} clips · ${quality})`,
      filename: finalFilename,
      mimeType: 'video/mp4',
      filePath: finalPath,
      sizeBytes: finalProbe.sizeBytes,
      durationSec: finalProbe.durationSec,
      width: finalProbe.width,
      height: finalProbe.height,
      metadata: { jobId, sceneCount: completedScenes.length, jobType: String(job.job_type) },
    });

    db.prepare(
      `UPDATE jobs SET status = 'completed', current_step = 'Verified MP4 export ready', output_asset_id = ?, error_message = '', updated_at = ? WHERE id = ?`
    ).run(exportAssetId, nowIso(), jobId);

    const timelineObj = {
      clips: completedScenes.map((s) => ({
        id: String(s.id),
        assetId: String(s.asset_id),
        title: String(s.title),
        kind: 'video',
        durationSec: Number(s.duration_sec || 10),
        trimStartSec: 0,
        trimEndSec: Number(s.duration_sec || 10),
        speed: 1.0,
        zoom: 1.0,
        cropMode: 'cover',
        brightness: 0,
        contrast: 1,
        saturation: 1,
        volume: 1,
        transition: mergeMode === 'quick' ? 'none' : 'dissolve',
        overlayText: '',
      })),
      subtitles: subtitles.map((sub, idx) => ({
        id: `sub_${idx + 1}`,
        startSec: sub.startSec,
        endSec: sub.endSec,
        text: sub.text,
      })),
      narrationVolume: resolvedNarrVol,
      musicVolume: resolvedMusicVol,
      musicFadeInSec: resolvedFadeIn,
      musicFadeOutSec: resolvedFadeOut,
    };

    db.prepare(
      `UPDATE projects SET output_asset_id = ?, timeline_json = ?, status = 'rendered', updated_at = ? WHERE id = ?`
    ).run(exportAssetId, JSON.stringify(timelineObj), nowIso(), projectId);

    // Mode B: Automatic Long Video Series append & combined MP4 rebuild
    const seriesId = String(job.series_id || config.seriesId || '').trim();
    if (seriesId) {
      try {
        await addAssetToSeries({
          seriesId,
          ownerId,
          assetId: exportAssetId,
          projectId,
        });
        await combineSeriesVideo({
          seriesId,
          ownerId,
          aspectRatio,
          quality,
        });
      } catch (seriesErr) {
        console.warn('Automatic Mode B series update non-fatal error:', seriesErr);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Final MP4 rendering failed.';
    db.prepare(
      `UPDATE jobs SET status = 'failed', current_step = 'Final render failed', error_message = ?, updated_at = ? WHERE id = ?`
    ).run(msg, nowIso(), jobId);
  } finally {
    if (narrationPath && narrationPath.startsWith(TEMP_DIR) && fs.existsSync(narrationPath)) {
      try {
        fs.unlinkSync(narrationPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

async function runJobPipeline(jobId: string): Promise<void> {
  const job = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!job) return;
  const lockedJob: Record<string, unknown> = job;

  db.prepare(
    `UPDATE jobs SET status = 'processing', error_message = '', current_step = 'Running parallel scene pipeline', updated_at = ? WHERE id = ?`
  ).run(nowIso(), jobId);

  const config = JSON.parse(String(lockedJob.config_json || '{}')) as Record<string, unknown>;
  const scenes = db
    .prepare(`SELECT * FROM job_scenes WHERE job_id = ? ORDER BY scene_index ASC`)
    .all(jobId) as Array<Record<string, unknown>>;

  const pending = scenes.filter((s) => !(s.status === 'completed' && s.asset_id));
  const CONCURRENCY = pending.length > 1 ? 2 : 1;
  let nextIdx = 0;

  async function worker() {
    while (true) {
      if (activeCancellations.has(jobId)) break;
      const idx = nextIdx++;
      if (idx >= pending.length) break;
      const scene = pending[idx];

      await processSingleScene({ job: lockedJob, config, scene });

      const counts = db
        .prepare(
          `SELECT
             SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
             SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
           FROM job_scenes WHERE job_id = ?`
        )
        .get(jobId) as { done: number; failed: number };

      db.prepare(
        `UPDATE jobs SET completed_scenes = ?, failed_scenes = ?, updated_at = ? WHERE id = ?`
      ).run(counts.done || 0, counts.failed || 0, nowIso(), jobId);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  await finalizeJobRender(jobId, false);
}

export async function retrySingleScene(
  jobId: string,
  sceneId: string,
  ownerId: string,
  promptOverride?: string
): Promise<void> {
  const job = db
    .prepare(`SELECT * FROM jobs WHERE id = ? AND owner_id = ?`)
    .get(jobId, ownerId) as Record<string, unknown> | undefined;
  if (!job) throw new Error('Job not found.');

  if (promptOverride && promptOverride.trim()) {
    db.prepare(
      `UPDATE job_scenes SET prompt = ?, visual_prompt = ?, updated_at = ? WHERE id = ? AND job_id = ?`
    ).run(promptOverride.trim(), promptOverride.trim(), nowIso(), sceneId, jobId);
  }

  const scene = db
    .prepare(`SELECT * FROM job_scenes WHERE id = ? AND job_id = ?`)
    .get(sceneId, jobId) as Record<string, unknown> | undefined;
  if (!scene) throw new Error('Scene not found.');

  activeCancellations.delete(jobId);
  db.prepare(
    `UPDATE jobs SET status = 'processing', error_message = '', current_step = 'Regenerating scene', updated_at = ? WHERE id = ?`
  ).run(nowIso(), jobId);

  const config = JSON.parse(String(job.config_json || '{}')) as Record<string, unknown>;
  setImmediate(async () => {
    await processSingleScene({ job, config, scene });
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM job_scenes WHERE job_id = ?`
      )
      .get(jobId) as { done: number; failed: number };
    db.prepare(
      `UPDATE jobs SET completed_scenes = ?, failed_scenes = ?, updated_at = ? WHERE id = ?`
    ).run(counts.done || 0, counts.failed || 0, nowIso(), jobId);
    await finalizeJobRender(jobId, false);
  });
}

export function recoverInterruptedJobs(): number {
  const ts = nowIso();
  const stuckJobs = db
    .prepare(`SELECT id FROM jobs WHERE status IN ('processing', 'queued')`)
    .all() as Array<{ id: string }>;
  for (const j of stuckJobs) {
    db.prepare(
      `UPDATE job_scenes SET status = 'queued', error_message = '', updated_at = ? WHERE job_id = ? AND status = 'processing'`
    ).run(ts, j.id);
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM job_scenes WHERE job_id = ?`
      )
      .get(j.id) as { done: number; failed: number };
    db.prepare(
      `UPDATE jobs
       SET status = 'failed',
           completed_scenes = ?,
           failed_scenes = ?,
           current_step = 'Paused after server restart — completed clips saved',
           error_message = 'Generation paused when the server restarted. Click Resume to continue remaining scenes without losing completed clips.',
           updated_at = ?
       WHERE id = ?`
    ).run(counts.done || 0, counts.failed || 0, ts, j.id);
  }
  return stuckJobs.length;
}

export function resumeJob(jobId: string, ownerId: string): void {
  const job = db
    .prepare(`SELECT id FROM jobs WHERE id = ? AND owner_id = ?`)
    .get(jobId, ownerId) as { id: string } | undefined;
  if (!job) throw new Error('Job not found.');
  activeCancellations.delete(jobId);
  db.prepare(
    `UPDATE job_scenes
     SET status = 'queued', error_message = '', updated_at = ?
     WHERE job_id = ? AND (status IN ('failed', 'cancelled', 'processing') OR asset_id = '')`
  ).run(nowIso(), jobId);
  db.prepare(
    `UPDATE jobs SET status = 'queued', error_message = '', current_step = 'Resuming incomplete scenes (completed clips preserved)', updated_at = ? WHERE id = ?`
  ).run(nowIso(), jobId);
  startBackgroundJob(jobId);
}

export async function mergeCompletedJobScenes(jobId: string, ownerId: string): Promise<string> {
  const job = db
    .prepare(`SELECT * FROM jobs WHERE id = ? AND owner_id = ?`)
    .get(jobId, ownerId) as Record<string, unknown> | undefined;
  if (!job) throw new Error('Job not found.');
  activeCancellations.delete(jobId);
  await finalizeJobRender(jobId, true);
  const updated = db.prepare(`SELECT output_asset_id, error_message FROM jobs WHERE id = ?`).get(jobId) as {
    output_asset_id: string;
    error_message: string;
  };
  if (!updated.output_asset_id) {
    throw new Error(updated.error_message || 'No completed scenes available to merge.');
  }
  return updated.output_asset_id;
}
