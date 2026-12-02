import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './config.ts';

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    mode TEXT NOT NULL,
    style TEXT NOT NULL,
    aspect_ratio TEXT NOT NULL,
    resolution TEXT NOT NULL,
    target_duration_sec INTEGER NOT NULL,
    language TEXT NOT NULL DEFAULT 'en',
    tier_mode TEXT NOT NULL DEFAULT 'free',
    prompt TEXT DEFAULT '',
    story_json TEXT DEFAULT '{}',
    script_json TEXT DEFAULT '{}',
    scenes_json TEXT DEFAULT '[]',
    timeline_json TEXT DEFAULT '{}',
    narration_asset_id TEXT DEFAULT '',
    music_asset_id TEXT DEFAULT '',
    output_asset_id TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL,
    total_scenes INTEGER NOT NULL DEFAULT 0,
    completed_scenes INTEGER NOT NULL DEFAULT 0,
    failed_scenes INTEGER NOT NULL DEFAULT 0,
    current_scene_index INTEGER NOT NULL DEFAULT 0,
    current_step TEXT NOT NULL DEFAULT 'Initializing',
    error_message TEXT DEFAULT '',
    provider_id TEXT NOT NULL,
    estimated_cost_usd REAL NOT NULL DEFAULT 0,
    config_json TEXT DEFAULT '{}',
    output_asset_id TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS job_scenes (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    scene_index INTEGER NOT NULL,
    title TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    prompt TEXT NOT NULL,
    visual_prompt TEXT DEFAULT '',
    narration_text TEXT DEFAULT '',
    camera_motion TEXT DEFAULT 'zoom_in',
    motion_intensity TEXT DEFAULT 'medium',
    status TEXT NOT NULL DEFAULT 'queued',
    asset_id TEXT DEFAULT '',
    audio_asset_id TEXT DEFAULT '',
    source_image_asset_id TEXT DEFAULT '',
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT DEFAULT '',
    interaction_id TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    project_id TEXT DEFAULT '',
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    duration_sec REAL NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    appearance_description TEXT NOT NULL,
    reference_asset_id TEXT DEFAULT '',
    tags TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    owner_id TEXT PRIMARY KEY,
    ui_language TEXT NOT NULL DEFAULT 'en',
    theme TEXT NOT NULL DEFAULT 'cinema',
    default_quality TEXT NOT NULL DEFAULT '720p',
    default_aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    default_narration_language TEXT NOT NULL DEFAULT 'en',
    tier_mode TEXT NOT NULL DEFAULT 'free',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS voice_profiles (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'English',
    base_tts_voice TEXT NOT NULL DEFAULT 'Kore',
    reference_asset_id TEXT DEFAULT '',
    consent_confirmed INTEGER NOT NULL DEFAULT 0,
    speed REAL NOT NULL DEFAULT 1.0,
    pitch_semitones INTEGER NOT NULL DEFAULT 0,
    style_instruction TEXT NOT NULL DEFAULT 'Natural conversational dialogue',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS video_series (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    target_duration_mode TEXT NOT NULL DEFAULT 'original',
    custom_duration_sec INTEGER NOT NULL DEFAULT 0,
    output_asset_id TEXT DEFAULT '',
    total_duration_sec REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS series_items (
    id TEXT PRIMARY KEY,
    series_id TEXT NOT NULL,
    project_id TEXT DEFAULT '',
    asset_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    duration_sec REAL NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    FOREIGN KEY (series_id) REFERENCES video_series(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS usage_logs (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    tier_mode TEXT NOT NULL,
    estimated_cost_usd REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error_detail TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!rows.some((r) => r.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Idempotent upgrades for existing SQLite databases
ensureColumn('projects', 'characters_json', `TEXT DEFAULT '[]'`);
ensureColumn('projects', 'voice_profiles_json', `TEXT DEFAULT '[]'`);
ensureColumn('projects', 'editing_settings_json', `TEXT DEFAULT '{}'`);
ensureColumn('projects', 'music_mood', `TEXT DEFAULT 'Cinematic'`);
ensureColumn('projects', 'series_id', `TEXT DEFAULT ''`);

ensureColumn('jobs', 'series_id', `TEXT DEFAULT ''`);
ensureColumn('settings', 'auto_series_id', `TEXT DEFAULT ''`);

ensureColumn('job_scenes', 'character_name', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'voice_profile_id', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'voice_name', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'dialogue_text', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'subtitle_text', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'start_timestamp_sec', `REAL DEFAULT 0`);
ensureColumn('job_scenes', 'end_timestamp_sec', `REAL DEFAULT 10`);
ensureColumn('job_scenes', 'lip_sync_status', `TEXT DEFAULT 'not_requested'`);
ensureColumn('job_scenes', 'facial_expression', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'body_movement', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'scene_location', `TEXT DEFAULT ''`);
ensureColumn('job_scenes', 'scene_mood', `TEXT DEFAULT 'Cinematic'`);

export function nowIso(): string {
  return new Date().toISOString();
}

export function logUsage(entry: {
  id: string;
  ownerId: string;
  providerId: string;
  modelId: string;
  operation: string;
  tierMode: string;
  estimatedCostUsd: number;
  status: 'success' | 'error';
  errorDetail?: string;
}): void {
  db.prepare(
    `INSERT INTO usage_logs (id, owner_id, provider_id, model_id, operation, tier_mode, estimated_cost_usd, status, error_detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.ownerId,
    entry.providerId,
    entry.modelId,
    entry.operation,
    entry.tierMode,
    entry.estimatedCostUsd,
    entry.status,
    entry.errorDetail || '',
    nowIso()
  );
}
