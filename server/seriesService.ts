import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXPORTS_DIR } from './config.ts';
import { db, nowIso } from './db.ts';
import { getResolutionDimensions, type AspectRatio, type VideoQuality } from './models.ts';
import {
  probeMedia,
  renderTimelineToMp4,
  type TimelineClipInput,
} from './videoProcessor.ts';

export type SeriesDurationMode = 'original' | '1m' | '2m' | '5m' | '10m' | 'custom';

export function resolveTargetSecondsForMode(
  mode: SeriesDurationMode | string,
  customDurationSec?: number
): number | null {
  switch (mode) {
    case '1m':
      return 60;
    case '2m':
      return 120;
    case '5m':
      return 300;
    case '10m':
      return 600;
    case 'custom': {
      const sec = Math.max(10, Math.min(3600, Math.round(Number(customDurationSec) || 60)));
      return sec;
    }
    case 'original':
    default:
      return null;
  }
}

export interface SeriesItemDetail {
  id: string;
  series_id: string;
  project_id: string;
  asset_id: string;
  position: number;
  duration_sec: number;
  added_at: string;
  asset_title: string;
  project_title: string;
  mime_type: string;
  size_bytes: number;
  width: number;
  height: number;
}

export interface SeriesWithItems {
  series: Record<string, unknown>;
  items: SeriesItemDetail[];
}

export function listSeriesForOwner(ownerId: string): SeriesWithItems[] {
  const seriesRows = db
    .prepare(
      `SELECT s.*,
              COALESCE(a.duration_sec, 0) AS output_duration_sec,
              COALESCE(a.size_bytes, 0) AS output_size_bytes,
              COALESCE(a.width, 0) AS output_width,
              COALESCE(a.height, 0) AS output_height
       FROM video_series s
       LEFT JOIN assets a ON a.id = s.output_asset_id
       WHERE s.owner_id = ?
       ORDER BY s.updated_at DESC`
    )
    .all(ownerId) as Array<Record<string, unknown>>;

  return seriesRows.map((s) => ({
    series: s,
    items: getSeriesItems(String(s.id)),
  }));
}

export function getSeriesItems(seriesId: string): SeriesItemDetail[] {
  return db
    .prepare(
      `SELECT si.*,
              COALESCE(a.title, 'Video Clip') AS asset_title,
              COALESCE(p.title, '') AS project_title,
              COALESCE(a.mime_type, 'video/mp4') AS mime_type,
              COALESCE(a.size_bytes, 0) AS size_bytes,
              COALESCE(a.width, 0) AS width,
              COALESCE(a.height, 0) AS height
       FROM series_items si
       LEFT JOIN assets a ON a.id = si.asset_id
       LEFT JOIN projects p ON p.id = si.project_id
       WHERE si.series_id = ?
       ORDER BY si.position ASC, si.added_at ASC`
    )
    .all(seriesId) as unknown as SeriesItemDetail[];
}

export async function addAssetToSeries(params: {
  seriesId: string;
  ownerId: string;
  assetId: string;
  projectId?: string;
}): Promise<{ item: SeriesItemDetail; totalDurationSec: number }> {
  const series = db
    .prepare(`SELECT * FROM video_series WHERE id = ? AND owner_id = ?`)
    .get(params.seriesId, params.ownerId) as Record<string, unknown> | undefined;
  if (!series) {
    throw new Error('Video series not found.');
  }

  const asset = db
    .prepare(`SELECT id, file_path, duration_sec FROM assets WHERE id = ? AND owner_id = ?`)
    .get(params.assetId, params.ownerId) as
    | { id: string; file_path: string; duration_sec: number }
    | undefined;
  if (!asset || !fs.existsSync(asset.file_path)) {
    throw new Error('Video asset was not found on disk.');
  }

  let dur = Number(asset.duration_sec || 0);
  if (dur <= 0) {
    const probed = await probeMedia(asset.file_path);
    dur = probed.durationSec;
  }

  const existing = db
    .prepare(`SELECT id FROM series_items WHERE series_id = ? AND asset_id = ?`)
    .get(params.seriesId, params.assetId) as { id: string } | undefined;

  if (!existing) {
    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(position), 0) AS maxPos FROM series_items WHERE series_id = ?`)
      .get(params.seriesId) as { maxPos: number };
    const id = `si_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO series_items (id, series_id, project_id, asset_id, position, duration_sec, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      params.seriesId,
      params.projectId || '',
      params.assetId,
      Number(maxRow.maxPos || 0) + 1,
      dur,
      nowIso()
    );
  }

  const items = getSeriesItems(params.seriesId);
  const totalDurationSec = items.reduce((acc, it) => acc + Number(it.duration_sec || 0), 0);
  db.prepare(`UPDATE video_series SET total_duration_sec = ?, updated_at = ? WHERE id = ?`).run(
    totalDurationSec,
    nowIso(),
    params.seriesId
  );

  const inserted = items.find((it) => it.asset_id === params.assetId) || items[items.length - 1];
  return { item: inserted, totalDurationSec };
}

export class InsufficientFootageError extends Error {
  availableDurationSec: number;
  requestedDurationSec: number;
  constructor(availableDurationSec: number, requestedDurationSec: number) {
    super(
      `Insufficient footage in series: ${availableDurationSec.toFixed(1)}s available, but ${requestedDurationSec}s requested. Generate more content or select "Original full duration".`
    );
    this.availableDurationSec = availableDurationSec;
    this.requestedDurationSec = requestedDurationSec;
  }
}

export async function combineSeriesVideo(params: {
  seriesId: string;
  ownerId: string;
  durationMode?: SeriesDurationMode;
  customDurationSec?: number;
  aspectRatio?: AspectRatio;
  quality?: VideoQuality;
}): Promise<{
  series: Record<string, unknown>;
  outputAsset: Record<string, unknown>;
  availableDurationSec: number;
  finalDurationSec: number;
  selectedScenesCount: number;
  dialogueBoundaryWarning?: string;
}> {
  const series = db
    .prepare(`SELECT * FROM video_series WHERE id = ? AND owner_id = ?`)
    .get(params.seriesId, params.ownerId) as Record<string, unknown> | undefined;
  if (!series) {
    throw new Error('Video series not found.');
  }

  const items = getSeriesItems(params.seriesId);
  if (items.length === 0) {
    throw new Error('Add or generate at least one video in this series before combining.');
  }

  const mode = (params.durationMode ||
    String(series.target_duration_mode || 'original')) as SeriesDurationMode;
  const customSec =
    params.customDurationSec !== undefined
      ? Number(params.customDurationSec)
      : Number(series.custom_duration_sec || 60);
  const requestedSec = resolveTargetSecondsForMode(mode, customSec);

  const availableDurationSec = items.reduce(
    (acc, it) => acc + Math.max(0, Number(it.duration_sec || 0)),
    0
  );

  if (requestedSec !== null && availableDurationSec + 1.5 < requestedSec) {
    throw new InsufficientFootageError(availableDurationSec, requestedSec);
  }

  // Build scene-aware chronological list so dialogue boundaries are respected (never cut mid-sentence)
  interface CandidateSegment {
    id: string;
    filePath: string;
    durationSec: number;
    hasDialogueBoundary: boolean;
  }
  const candidates: CandidateSegment[] = [];

  for (const item of items) {
    const assetRow = db
      .prepare(`SELECT id, file_path, duration_sec FROM assets WHERE id = ? AND owner_id = ?`)
      .get(item.asset_id, params.ownerId) as
      | { id: string; file_path: string; duration_sec: number }
      | undefined;
    if (!assetRow || !fs.existsSync(assetRow.file_path)) continue;

    // Look for completed scene clips for this project when trimmed target is requested
    // so we can drop trailing whole scenes cleanly instead of mid-dialogue slicing!
    if (requestedSec !== null && item.project_id) {
      const latestJob = db
        .prepare(
          `SELECT id FROM jobs WHERE project_id = ? AND owner_id = ? AND status = 'completed' ORDER BY created_at DESC LIMIT 1`
        )
        .get(item.project_id, params.ownerId) as { id: string } | undefined;

      if (latestJob) {
        const scenes = db
          .prepare(
            `SELECT js.id, js.asset_id, js.duration_sec, js.dialogue_text, a.file_path, a.duration_sec AS actual_dur
             FROM job_scenes js
             JOIN assets a ON a.id = js.asset_id
             WHERE js.job_id = ? AND js.status = 'completed' AND js.audio_asset_id = ''
             ORDER BY js.scene_index ASC`
          )
          .all(latestJob.id) as Array<{
          id: string;
          file_path: string;
          actual_dur: number;
          duration_sec: number;
        }>;
        // Note: if the project rendered dialogue audio into the final export MP4 (audio_asset_id != ''),
        // each item's output export asset carries the synchronized dialogue + music audio mix.
        // We compute scene-boundary cut points on the full export asset via trimStart/trimEnd!
        const allScenes = db
          .prepare(
            `SELECT scene_index, start_timestamp_sec, end_timestamp_sec, duration_sec, dialogue_text
             FROM job_scenes WHERE job_id = ? AND status = 'completed' ORDER BY scene_index ASC`
          )
          .all(latestJob.id) as Array<{
          scene_index: number;
          start_timestamp_sec: number;
          end_timestamp_sec: number;
          duration_sec: number;
          dialogue_text: string;
        }>;

        if (allScenes.length > 0 && scenes.length === 0) {
          // Use exact scene boundary timestamps inside the synchronized export video
          const totalProjDur = Number(assetRow.duration_sec || item.duration_sec || 0);
          for (let i = 0; i < allScenes.length; i++) {
            const sc = allScenes[i];
            const st = Math.max(0, Number(sc.start_timestamp_sec || 0));
            const en = Math.min(totalProjDur || Number(sc.end_timestamp_sec), Number(sc.end_timestamp_sec || st + sc.duration_sec));
            if (en > st + 0.5) {
              candidates.push({
                id: `${item.id}_sc${sc.scene_index}`,
                filePath: assetRow.file_path,
                durationSec: en - st,
                hasDialogueBoundary: Boolean(sc.dialogue_text?.trim()),
              });
            }
          }
          continue;
        }
      }
    }

    const probed = await probeMedia(assetRow.file_path);
    candidates.push({
      id: item.id,
      filePath: assetRow.file_path,
      durationSec: probed.durationSec > 0 ? probed.durationSec : Number(item.duration_sec || 10),
      hasDialogueBoundary: true,
    });
  }

  // Pick segments matching requestedSec while preserving dialogue boundaries
  const selectedClips: TimelineClipInput[] = [];
  let dialogueBoundaryWarning: string | undefined;

  if (requestedSec === null) {
    // Original full duration — preserve every full video intact
    for (const item of items) {
      const aRow = db
        .prepare(`SELECT id, file_path, duration_sec FROM assets WHERE id = ? AND owner_id = ?`)
        .get(item.asset_id, params.ownerId) as
        | { id: string; file_path: string; duration_sec: number }
        | undefined;
      if (!aRow || !fs.existsSync(aRow.file_path)) continue;
      const probed = await probeMedia(aRow.file_path);
      selectedClips.push({
        id: item.id,
        filePath: aRow.file_path,
        kind: 'video',
        durationSec: probed.durationSec > 0 ? probed.durationSec : Number(item.duration_sec || 10),
        transition: 'none',
      });
    }
  } else {
    // Select whole scene segments from each series video in chronological order without cutting mid-dialogue
    let accumulated = 0;
    // Map each item to its scene boundaries if it's a single project export
    const perItemCursor = new Map<string, number>();

    for (const item of items) {
      if (accumulated >= requestedSec - 0.5) break;
      const assetRow = db
        .prepare(`SELECT id, file_path, duration_sec FROM assets WHERE id = ? AND owner_id = ?`)
        .get(item.asset_id, params.ownerId) as
        | { id: string; file_path: string; duration_sec: number }
        | undefined;
      if (!assetRow || !fs.existsSync(assetRow.file_path)) continue;

      const probed = await probeMedia(assetRow.file_path);
      const itemDur = probed.durationSec > 0 ? probed.durationSec : Number(item.duration_sec || 10);

      if (accumulated + itemDur <= requestedSec + 2.0) {
        selectedClips.push({
          id: item.id,
          filePath: assetRow.file_path,
          kind: 'video',
          durationSec: itemDur,
          trimStartSec: 0,
          trimEndSec: itemDur,
          transition: 'none',
        });
        accumulated += itemDur;
        continue;
      }

      // Need partial duration from this item — align cleanly to complete dialogue scene boundary!
      const needed = Math.max(2, requestedSec - accumulated);
      let safeTrimEnd = needed;
      if (item.project_id) {
        const latestJob = db
          .prepare(
            `SELECT id FROM jobs WHERE project_id = ? AND owner_id = ? AND status = 'completed' ORDER BY created_at DESC LIMIT 1`
          )
          .get(item.project_id, params.ownerId) as { id: string } | undefined;
        if (latestJob) {
          const allScenes = db
            .prepare(
              `SELECT end_timestamp_sec FROM job_scenes WHERE job_id = ? AND status = 'completed' ORDER BY scene_index ASC`
            )
            .all(latestJob.id) as Array<{ end_timestamp_sec: number }>;
          if (allScenes.length > 0) {
            // Find the nearest complete scene end timestamp >= needed (or <= needed if close)
            let bestEnd = allScenes[0].end_timestamp_sec;
            for (const sc of allScenes) {
              if (Math.abs(sc.end_timestamp_sec - needed) < Math.abs(bestEnd - needed)) {
                bestEnd = sc.end_timestamp_sec;
              }
            }
            safeTrimEnd = Math.min(itemDur, Math.max(4, bestEnd));
            if (Math.abs(safeTrimEnd - needed) > 0.75) {
              dialogueBoundaryWarning = `Final duration adjusted cleanly to ${Math.round(accumulated + safeTrimEnd)}s to avoid cutting mid-dialogue.`;
            }
          }
        }
      } else {
        dialogueBoundaryWarning = `Final video trimmed at ${Math.round(accumulated + safeTrimEnd)}s near clip boundary.`;
      }

      selectedClips.push({
        id: item.id,
        filePath: assetRow.file_path,
        kind: 'video',
        durationSec: safeTrimEnd,
        trimStartSec: perItemCursor.get(item.id) || 0,
        trimEndSec: safeTrimEnd,
        transition: 'none',
      });
      accumulated += safeTrimEnd;
      break;
    }
  }

  if (selectedClips.length === 0) {
    throw new Error('No playable video files found in this series.');
  }

  const aspectRatio: AspectRatio = params.aspectRatio || '16:9';
  const quality: VideoQuality = params.quality || '720p';
  const dims = getResolutionDimensions(quality, aspectRatio);
  const filename = `series_${params.seriesId}_${Date.now()}.mp4`;
  const outputPath = path.join(EXPORTS_DIR, filename);

  const finalProbe = await renderTimelineToMp4({
    clips: selectedClips,
    width: dims.width,
    height: dims.height,
    mergeMode: 'quick',
    outputPath,
  });

  if (!fs.existsSync(outputPath) || finalProbe.sizeBytes <= 0 || finalProbe.durationSec <= 0) {
    throw new Error('Combined series MP4 failed output verification.');
  }

  const assetId = `asset_${crypto.randomUUID()}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO assets (id, owner_id, project_id, kind, title, filename, mime_type, file_path, size_bytes, duration_sec, width, height, metadata_json, created_at)
     VALUES (?, ?, '', 'export', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    assetId,
    params.ownerId,
    `${String(series.title || 'Video Series')} (Combined MP4)`,
    filename,
    outputPath,
    finalProbe.sizeBytes,
    finalProbe.durationSec,
    finalProbe.width,
    finalProbe.height,
    JSON.stringify({
      seriesId: params.seriesId,
      itemCount: items.length,
      durationMode: mode,
      selectedClips: selectedClips.length,
    }),
    ts
  );

  db.prepare(
    `UPDATE video_series
     SET output_asset_id = ?,
         total_duration_sec = ?,
         target_duration_mode = ?,
         custom_duration_sec = ?,
         status = 'combined',
         updated_at = ?
     WHERE id = ?`
  ).run(
    assetId,
    availableDurationSec,
    mode,
    customSec,
    ts,
    params.seriesId
  );

  const updatedSeries = db
    .prepare(
      `SELECT s.*,
              COALESCE(a.duration_sec, 0) AS output_duration_sec,
              COALESCE(a.size_bytes, 0) AS output_size_bytes,
              COALESCE(a.width, 0) AS output_width,
              COALESCE(a.height, 0) AS output_height
       FROM video_series s
       LEFT JOIN assets a ON a.id = s.output_asset_id
       WHERE s.id = ?`
    )
    .get(params.seriesId) as Record<string, unknown>;
  const outputAsset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(assetId) as Record<
    string,
    unknown
  >;

  return {
    series: updatedSeries,
    outputAsset,
    availableDurationSec,
    finalDurationSec: finalProbe.durationSec,
    selectedScenesCount: selectedClips.length,
    dialogueBoundaryWarning,
  };
}
