export type SectionId =
  | 'home'
  | 'dialogue'
  | 'create'
  | 'music-video'
  | 'images'
  | 'story'
  | 'script'
  | 'voice'
  | 'my-voice'
  | 'music'
  | 'editor'
  | 'projects'
  | 'library'
  | 'export-center'
  | 'models'
  | 'settings';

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

export interface StudioAsset {
  id: string;
  owner_id: string;
  project_id: string;
  kind: 'image' | 'video' | 'audio' | 'music' | 'export';
  title: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  duration_sec: number;
  width: number;
  height: number;
  metadata_json: string;
  created_at: string;
}

export interface StudioProject {
  id: string;
  owner_id: string;
  title: string;
  mode: VideoGenerationMode;
  style: string;
  aspect_ratio: AspectRatio;
  resolution: VideoQuality;
  target_duration_sec: number;
  language: string;
  tier_mode: TierMode;
  prompt: string;
  story_json: string;
  script_json: string;
  scenes_json: string;
  characters_json?: string;
  voice_profiles_json?: string;
  timeline_json: string;
  editing_settings_json?: string;
  music_mood?: string;
  series_id?: string;
  narration_asset_id: string;
  music_asset_id: string;
  output_asset_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface StudioJob {
  id: string;
  owner_id: string;
  project_id: string;
  job_type: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  total_scenes: number;
  completed_scenes: number;
  failed_scenes: number;
  current_scene_index: number;
  current_step: string;
  error_message: string;
  provider_id: string;
  estimated_cost_usd: number;
  output_asset_id: string;
  output_duration_sec?: number;
  output_size_bytes?: number;
  output_width?: number;
  output_height?: number;
  project_title?: string;
  created_at: string;
  updated_at: string;
}

export interface StudioJobScene {
  id: string;
  job_id: string;
  scene_index: number;
  title: string;
  duration_sec: number;
  actual_duration_sec?: number;
  asset_width?: number;
  asset_height?: number;
  prompt: string;
  visual_prompt: string;
  narration_text: string;
  character_name?: string;
  voice_profile_id?: string;
  voice_name?: string;
  dialogue_text?: string;
  subtitle_text?: string;
  start_timestamp_sec?: number;
  end_timestamp_sec?: number;
  lip_sync_status?: string;
  facial_expression?: string;
  body_movement?: string;
  scene_location?: string;
  scene_mood?: string;
  camera_motion: string;
  motion_intensity: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  asset_id: string;
  audio_asset_id: string;
  source_image_asset_id: string;
  retry_count: number;
  error_message: string;
}

export interface VoiceProfile {
  id: string;
  owner_id: string;
  name: string;
  language: string;
  base_tts_voice: string;
  reference_asset_id: string;
  consent_confirmed: number;
  speed: number;
  pitch_semitones: number;
  style_instruction: string;
  notes: string;
  created_at: string;
}

export interface DialogueCharacterPlan {
  id: string;
  name: string;
  role: string;
  gender: 'male' | 'female' | 'neutral';
  appearanceDescription: string;
  voiceName: string;
  voiceProfileId?: string;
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
  subtitleText: string;
  voiceName: string;
  voiceProfileId?: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMotion: string;
  facialExpression?: string;
  bodyMovement?: string;
  sceneLocation?: string;
  sceneMood?: string;
}

export interface DialogueStoryPackage {
  title: string;
  logline: string;
  fullStory: string;
  fullScript: string;
  characters: DialogueCharacterPlan[];
  scenes: DialogueSceneItem[];
}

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

export interface LoadedProjectData {
  project: StudioProject;
  jobs: StudioJob[];
  latestJobScenes: StudioJobScene[];
}

export interface StorySceneItem {
  sceneIndex: number;
  title: string;
  durationSec: number;
  sceneDescription: string;
  dialogue: string;
  narration: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMotion: string;
  sourceImageAssetId?: string;
  motionIntensity?: 'low' | 'medium' | 'high';
}

export interface StoryResult {
  title: string;
  logline: string;
  fullStory: string;
  fullScript: string;
  scenes: StorySceneItem[];
}

export interface CharacterProfile {
  id: string;
  owner_id: string;
  name: string;
  appearance_description: string;
  reference_asset_id: string;
  tags: string;
  created_at: string;
}

export interface AIModelInfo {
  id: string;
  name: string;
  provider: string;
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
  available: boolean;
}

export interface StudioSettings {
  owner_id: string;
  ui_language: 'en' | 'ur';
  theme: 'cinema' | 'midnight';
  default_quality: VideoQuality;
  default_aspect_ratio: AspectRatio;
  default_narration_language: string;
  tier_mode: TierMode;
  auto_series_id?: string;
  updated_at: string;
}

export type SeriesDurationMode = 'original' | '1m' | '2m' | '5m' | '10m' | 'custom';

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

export interface VideoSeries {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  target_duration_mode: SeriesDurationMode;
  custom_duration_sec: number;
  output_asset_id: string;
  output_duration_sec?: number;
  output_size_bytes?: number;
  output_width?: number;
  output_height?: number;
  total_duration_sec: number;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface SeriesWithItems {
  series: VideoSeries;
  items: SeriesItemDetail[];
}

export interface TimelineClip {
  id: string;
  assetId: string;
  title: string;
  kind: 'video' | 'image';
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  speed: number;
  zoom: number;
  cropMode: 'cover' | 'contain';
  brightness: number;
  contrast: number;
  saturation: number;
  volume: number;
  transition: 'none' | 'fade' | 'dissolve' | 'wipeleft';
  overlayText: string;
}

export interface SubtitleCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface HealthReport {
  checkedAt: string;
  gemini: {
    configured: boolean;
    connected: boolean;
    model: string;
    latencyMs: number;
    error?: string;
  };
  freeVideoProvider: {
    available: boolean;
    maxClipSeconds: number;
    message: string;
    lastError?: string;
    providers?: Array<{
      providerId: string;
      providerName: string;
      available: boolean;
      pricingConfirmedFree: boolean;
      freeQuotaAvailable: boolean;
      hardware?: string;
      reason?: string;
    }>;
  };
  imageProvider: {
    models: string[];
    configured: boolean;
    requiresPaidTier: boolean;
    providers?: Array<{
      id: string;
      name: string;
      available: boolean;
      pricingConfirmedFree: boolean;
      reason?: string;
    }>;
  };
  videoProcessing: {
    available: boolean;
    version: string;
    error?: string;
  };
  storage: {
    ok: boolean;
    dataDir: string;
    usedBytes: number;
    projectCount: number;
  };
}
