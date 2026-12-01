import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Mic,
  Music,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
  Wand2,
} from 'lucide-react';
import { apiFetch, assetUrl, uploadStudioFile } from '../lib/api';
import type { StudioAsset, TierMode, VoiceProfile } from '../types';

interface VoiceMusicViewProps {
  activeTab: 'voice' | 'my-voice' | 'music';
  tierMode: TierMode;
  languages: Array<{ code: string; name: string; nativeName: string }>;
  voices: Array<{ id: string; label: string; gender?: string; role?: string }>;
  voiceProfiles: VoiceProfile[];
  musicCategories: string[];
  musicInstruments: string[];
  musicIntensities: string[];
  assets: StudioAsset[];
  initialVoiceText?: string;
  onAssetsChanged: () => void;
  onVoiceProfilesChanged: () => void;
}

export function VoiceMusicView({
  activeTab,
  languages,
  voices,
  voiceProfiles,
  musicCategories,
  musicInstruments,
  musicIntensities,
  assets,
  initialVoiceText,
  onAssetsChanged,
  onVoiceProfilesChanged,
}: VoiceMusicViewProps) {
  // Voice Studio state
  const [text, setText] = useState(initialVoiceText || '');
  const [language, setLanguage] = useState('English');
  const [voiceName, setVoiceName] = useState('Kore');
  const [styleInstruction, setStyleInstruction] = useState('Clear documentary narration');
  const [speed, setSpeed] = useState(1.0);
  const [pitch, setPitch] = useState(0);
  const [dualMode, setDualMode] = useState(false);
  const [speaker2Voice, setSpeaker2Voice] = useState('Puck');
  const [speaker2Text, setSpeaker2Text] = useState('');
  const [transcriptOutput, setTranscriptOutput] = useState('');

  // MY VOICE (Personal Voice Profile) state
  const [profileName, setProfileName] = useState('');
  const [profileLanguage, setProfileLanguage] = useState('English');
  const [profileBaseVoice, setProfileBaseVoice] = useState('Kore');
  const [profileSpeed, setProfileSpeed] = useState(1.0);
  const [profilePitch, setProfilePitch] = useState(0);
  const [profileStyle, setProfileStyle] = useState('Warm expressive natural dialogue');
  const [profileNotes, setProfileNotes] = useState('');
  const [refAudioAssetId, setRefAudioAssetId] = useState('');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [myVoiceSpeakText, setMyVoiceSpeakText] = useState('');
  const [myVoiceSpeakLang, setMyVoiceSpeakLang] = useState('Urdu');
  const [selectedProfileId, setSelectedProfileId] = useState('');

  // Browser microphone recording for MY VOICE
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);

  // Music Studio state (11 Categories + Instruments + Intensity + Upload)
  const [musicCategory, setMusicCategory] = useState<string>(
    musicCategories[0] || 'Cinematic'
  );
  const [musicInstrument, setMusicInstrument] = useState<string>(
    musicInstruments[0] || 'Orchestral'
  );
  const [musicIntensity, setMusicIntensity] = useState<string>(
    musicIntensities[1] || 'Balanced'
  );
  const [musicPrompt, setMusicPrompt] = useState('');
  const [musicDuration, setMusicDuration] = useState(30);
  const [musicVolume, setMusicVolume] = useState(1.0);
  const [fadeInSec, setFadeInSec] = useState(1.5);
  const [fadeOutSec, setFadeOutSec] = useState(2.0);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(30);

  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    if (initialVoiceText) setText(initialVoiceText);
  }, [initialVoiceText]);

  useEffect(() => {
    if (voiceProfiles.length > 0 && !selectedProfileId) {
      setSelectedProfileId(voiceProfiles[0].id);
    }
  }, [voiceProfiles, selectedProfileId]);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    };
  }, []);

  const audioAssets = assets.filter((a) =>
    activeTab === 'music' ? a.kind === 'music' || a.kind === 'audio' : a.kind === 'audio'
  );

  async function handleStartMicRecording() {
    setErrorMsg('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone recording is not supported in this browser. Please upload a WAV/MP3 recording instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recordChunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordChunksRef.current, { type: mimeType || 'audio/webm' });
        const file = new File([blob], `my_voice_sample_${Date.now()}.webm`, {
          type: blob.type || 'audio/webm',
        });
        setIsBusy(true);
        try {
          const uploaded = await uploadStudioFile(file, `Voice Sample (${profileName || 'Personal'})`);
          setRefAudioAssetId(uploaded.asset.id);
          setSuccessMsg('Voice sample recorded and attached.');
          onAssetsChanged();
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to upload voice sample.');
        } finally {
          setIsBusy(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingSec(0);
      setIsRecording(true);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSec((s) => s + 1);
      }, 1000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Microphone access denied.');
    }
  }

  function handleStopMicRecording() {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    setIsRecording(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  async function handleUploadAudio(file: File, attachToMyVoice = false) {
    setErrorMsg('');
    setIsBusy(true);
    try {
      const uploaded = await uploadStudioFile(file, file.name);
      if (attachToMyVoice) {
        setRefAudioAssetId(uploaded.asset.id);
        setSuccessMsg(`Attached "${file.name}" as your voice reference recording.`);
      }
      onAssetsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleSaveMyVoiceProfile() {
    setErrorMsg('');
    setSuccessMsg('');
    if (!profileName.trim()) {
      setErrorMsg('Enter a name for your MY VOICE profile.');
      return;
    }
    if (!consentConfirmed) {
      setErrorMsg(
        'Consent confirmation is required: confirm this is your own voice or you have explicit speaker permission.'
      );
      return;
    }
    setIsBusy(true);
    try {
      const res = await apiFetch<{ profile: VoiceProfile }>('/api/voice-profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: profileName.trim(),
          language: profileLanguage,
          baseTtsVoice: profileBaseVoice,
          referenceAssetId: refAudioAssetId || undefined,
          consentConfirmed: true,
          speed: profileSpeed,
          pitchSemitones: profilePitch,
          styleInstruction: profileStyle,
          notes: profileNotes,
        }),
      });
      setSelectedProfileId(res.profile.id);
      setProfileName('');
      setProfileNotes('');
      setConsentConfirmed(false);
      setSuccessMsg(`Saved MY VOICE profile "${res.profile.name}". You can assign it to characters in Dialogue Video Studio.`);
      onVoiceProfilesChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save voice profile.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDeleteVoiceProfile(id: string) {
    setErrorMsg('');
    try {
      await apiFetch(`/api/voice-profiles/${id}`, { method: 'DELETE' });
      onVoiceProfilesChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete voice profile.');
    }
  }

  async function handleSpeakWithMyVoice(profileId: string) {
    if (!myVoiceSpeakText.trim()) {
      setErrorMsg('Enter dialogue or narration text to generate with your voice profile.');
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');
    setIsBusy(true);
    try {
      await apiFetch(`/api/voice-profiles/${profileId}/speak`, {
        method: 'POST',
        body: JSON.stringify({
          text: myVoiceSpeakText,
          language: myVoiceSpeakLang,
        }),
      });
      setSuccessMsg('Generated speech audio using your MY VOICE profile. Listen in the Tracks panel.');
      onAssetsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Speech synthesis failed.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleGenerateVoice() {
    if (!text.trim()) {
      setErrorMsg('Enter narration or dialogue text first.');
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');
    setIsBusy(true);
    try {
      await apiFetch('/api/ai/voice', {
        method: 'POST',
        body: JSON.stringify({
          text,
          voiceName,
          styleInstruction,
          language,
          speed,
          pitchSemitones: pitch,
          dualSpeaker: dualMode
            ? {
                speaker1Name: 'Narrator',
                speaker1Style: styleInstruction,
                speaker2Name: 'CoHost',
                speaker2Voice,
                speaker2Style: 'Warm conversational response',
                speaker2Text: speaker2Text || 'Indeed, let us explore this further.',
              }
            : undefined,
          title: `${language} · ${voiceName}`,
        }),
      });
      onAssetsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Voice generation failed.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleGenerateMusic() {
    setErrorMsg('');
    setSuccessMsg('');
    setIsBusy(true);
    try {
      await apiFetch('/api/ai/music', {
        method: 'POST',
        body: JSON.stringify({
          prompt: musicPrompt || `${musicCategory} ${musicInstrument} soundtrack`,
          category: musicCategory,
          instrument: musicInstrument,
          intensity: musicIntensity,
          mood: musicCategory,
          modelId: 'ffmpeg-ambient-synth',
          durationSec: musicDuration,
          volume: musicVolume,
          fadeInSec,
          fadeOutSec,
          trimStartSec,
          trimEndSec,
          title: `${musicCategory} · ${musicInstrument} (${musicDuration}s)`,
        }),
      });
      setSuccessMsg(`Generated ${musicCategory} · ${musicInstrument} soundtrack.`);
      onAssetsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Music generation failed.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleTranscribe(assetId: string) {
    setErrorMsg('');
    setIsBusy(true);
    try {
      const res = await apiFetch<{ transcript: string }>('/api/ai/transcribe', {
        method: 'POST',
        body: JSON.stringify({ assetId }),
      });
      setTranscriptOutput(res.transcript);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transcription failed.');
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      <div className="xl:col-span-6 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {activeTab === 'my-voice' ? (
              <UserCheck className="w-4 h-4 text-indigo-400" />
            ) : activeTab === 'voice' ? (
              <Mic className="w-4 h-4 text-indigo-400" />
            ) : (
              <Music className="w-4 h-4 text-indigo-400" />
            )}
            <h2 className="font-display text-base font-semibold text-white">
              {activeTab === 'my-voice'
                ? 'MY VOICE · Personal Voice Studio'
                : activeTab === 'voice'
                  ? 'AI Voice & Narration Studio'
                  : 'Professional Music Studio (11 Categories)'}
            </h2>
          </div>

          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>{activeTab === 'my-voice' ? 'Upload Voice Sample' : 'Upload Audio'}</span>
            <input
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadAudio(f, activeTab === 'my-voice');
              }}
            />
          </label>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {activeTab === 'my-voice' ? (
          <>
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 leading-relaxed flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>
                <strong>Honest Capability Disclosure:</strong> Saved profiles store your consent-confirmed reference audio recording alongside speed, pitch, and Gemini TTS voice settings. True zero-shot biometric voice cloning from a sample is not active without a dedicated free cloning provider.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Profile Name</label>
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="e.g., My Narrator Voice"
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Primary Language</label>
                <select
                  value={profileLanguage}
                  onChange={(e) => setProfileLanguage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {languages.map((l) => (
                    <option key={l.code} value={l.name}>
                      {l.name} ({l.nativeName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Pairing TTS Engine Voice</label>
                <select
                  value={profileBaseVoice}
                  onChange={(e) => setProfileBaseVoice(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Style Instruction</label>
                <input
                  type="text"
                  value={profileStyle}
                  onChange={(e) => setProfileStyle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>Speech Speed</span>
                  <span className="font-mono-tabular">{profileSpeed.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  value={profileSpeed}
                  onChange={(e) => setProfileSpeed(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>Pitch Shift</span>
                  <span className="font-mono-tabular">
                    {profilePitch > 0 ? `+${profilePitch}` : profilePitch} st
                  </span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={1}
                  value={profilePitch}
                  onChange={(e) => setProfilePitch(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
            </div>

            {/* Record / Attach Reference Sample */}
            <div className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-200">
                  Voice Sample Recording (Optional)
                </span>
                {!isRecording ? (
                  <button
                    type="button"
                    onClick={() => void handleStartMicRecording()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/35 text-rose-200"
                  >
                    <Mic className="w-3.5 h-3.5" /> Record Mic Sample
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopMicRecording}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white"
                  >
                    <Square className="w-3.5 h-3.5" /> Stop ({recordingSec}s)
                  </button>
                )}
              </div>
              <select
                value={refAudioAssetId}
                onChange={(e) => setRefAudioAssetId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
              >
                <option value="">No uploaded recording attached</option>
                {audioAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} ({a.duration_sec.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0D0F16] border border-white/[0.08] text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={consentConfirmed}
                onChange={(e) => setConsentConfirmed(e.target.checked)}
                className="mt-0.5 accent-indigo-500"
              />
              <span>
                <strong>Mandatory Ownership Consent:</strong> I confirm this is my own voice or I have explicit permission from the speaker to store and synthesize dialogue with this profile.
              </span>
            </label>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleSaveMyVoiceProfile()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <UserCheck className="w-4 h-4" />
              )}
              <span>Save MY VOICE Profile</span>
            </button>

            {/* Saved MY VOICE Profiles + Direct Speech Test */}
            <div className="pt-3 border-t border-white/[0.08] space-y-3">
              <h3 className="font-display text-sm font-semibold text-white">
                Saved MY VOICE Profiles ({voiceProfiles.length})
              </h3>
              {voiceProfiles.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No personal voice profiles saved yet. Save one above to test Urdu/English dialogue or assign to characters.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {voiceProfiles.map((vp) => (
                    <div
                      key={vp.id}
                      className={`p-3 rounded-xl border text-xs space-y-2 ${
                        selectedProfileId === vp.id
                          ? 'bg-indigo-600/15 border-indigo-500/40'
                          : 'bg-[#0D0F16] border-white/[0.08]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedProfileId(vp.id)}
                          className="text-start font-medium text-white hover:text-indigo-300"
                        >
                          {vp.name} · <span className="text-indigo-300">{vp.language}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteVoiceProfile(vp.id)}
                          className="p-1 text-slate-400 hover:text-rose-400"
                          title="Delete voice profile"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Base: {vp.base_tts_voice} · Speed: {vp.speed}x · Pitch:{' '}
                        {vp.pitch_semitones > 0 ? `+${vp.pitch_semitones}` : vp.pitch_semitones} st
                      </div>
                      {vp.reference_asset_id && (
                        <audio
                          controls
                          src={assetUrl(vp.reference_asset_id)}
                          className="w-full h-8"
                        />
                      )}
                    </div>
                  ))}

                  {selectedProfileId && (
                    <div className="p-3.5 rounded-xl bg-[#090A0F] border border-white/[0.08] space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-indigo-300 flex items-center gap-1.5">
                          <Volume2 className="w-3.5 h-3.5" /> Speak with Selected MY VOICE
                        </span>
                        <select
                          value={myVoiceSpeakLang}
                          onChange={(e) => setMyVoiceSpeakLang(e.target.value)}
                          className="px-2 py-1 rounded bg-[#11131B] border border-white/[0.1] text-white"
                        >
                          {languages.map((l) => (
                            <option key={l.code} value={l.name}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <textarea
                        rows={2}
                        value={myVoiceSpeakText}
                        onChange={(e) => setMyVoiceSpeakText(e.target.value)}
                        placeholder="Enter Urdu, English, Arabic, or Hindi speech line..."
                        className="w-full px-3 py-2 rounded-lg bg-[#11131B] border border-white/[0.1] text-white"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSpeakWithMyVoice(selectedProfileId)}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wand2 className="w-3.5 h-3.5" />
                        )}
                        <span>Generate Speech Audio</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : activeTab === 'voice' ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Supported Provider Language
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  {languages.map((l) => (
                    <option key={l.code} value={l.name}>
                      {l.name} ({l.nativeName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Voice Preset (Gemini 3.8 TTS)
                </label>
                <select
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Narration Delivery Style
              </label>
              <select
                value={styleInstruction}
                onChange={(e) => setStyleInstruction(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
              >
                <option value="Clear documentary narration">Documentary Narration</option>
                <option value="Warm expressive storytelling">Storytelling Narration</option>
                <option value="Authoritative cinema trailer">Dramatic Trailer</option>
                <option value="Calm peaceful educational guide">Peaceful Educational</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">Narration Script</label>
              <textarea
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Enter text in Urdu, English, Arabic, Hindi, Persian, or any supported language..."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs text-slate-400 mb-1">
                  <span>Voice Speed</span>
                  <span className="font-mono-tabular">{speed.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-400 mb-1">
                  <span>Pitch Shift (FFmpeg)</span>
                  <span className="font-mono-tabular">
                    {pitch > 0 ? `+${pitch}` : pitch} st
                  </span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={1}
                  value={pitch}
                  onChange={(e) => setPitch(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={dualMode}
                onChange={(e) => setDualMode(e.target.checked)}
                className="accent-indigo-500"
              />
              <span>Dual-Speaker Screenplay Dialogue (Gemini 3.8 Flash TTS)</span>
            </label>

            {dualMode && (
              <div className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5">
                <select
                  value={speaker2Voice}
                  onChange={(e) => setSpeaker2Voice(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      Speaker 2: {v.label}
                    </option>
                  ))}
                </select>
                <textarea
                  rows={2}
                  value={speaker2Text}
                  onChange={(e) => setSpeaker2Text(e.target.value)}
                  placeholder="Speaker 2 dialogue line..."
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                />
              </div>
            )}

            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleGenerateVoice()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4" />
              )}
              <span>{isBusy ? 'Synthesizing Voice...' : 'Generate Voice Track'}</span>
            </button>

            {transcriptOutput && (
              <div className="p-3.5 rounded-xl bg-[#0D0F16] border border-white/[0.08] text-xs space-y-1">
                <div className="font-medium text-indigo-300">Transcription Output</div>
                <p className="text-slate-300 whitespace-pre-wrap">{transcriptOutput}</p>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="p-3 rounded-xl bg-[#0D0F16] border border-white/[0.08] text-[11px] text-slate-300">
              Free Multi-Layer Instrumental Synthesis across 11 cinema categories, or upload your own MP3/WAV track. Paid vocal song generators are disabled.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Music Category (11)</label>
                <select
                  value={musicCategory}
                  onChange={(e) => setMusicCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {musicCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Instrument Timbre</label>
                <select
                  value={musicInstrument}
                  onChange={(e) => setMusicInstrument(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {musicInstruments.map((i) => (
                    <option key={i} value={i}>
                      {i}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Intensity</label>
                <select
                  value={musicIntensity}
                  onChange={(e) => setMusicIntensity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white"
                >
                  {musicIntensities.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Music Direction Prompt
              </label>
              <textarea
                rows={3}
                value={musicPrompt}
                onChange={(e) => setMusicPrompt(e.target.value)}
                placeholder="e.g., Emotional piano and warm strings with gentle swell..."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Duration (sec)</label>
                <input
                  type="number"
                  min={5}
                  max={900}
                  value={musicDuration}
                  onChange={(e) => {
                    const d = Number(e.target.value) || 30;
                    setMusicDuration(d);
                    setTrimEndSec(d);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Fade In (sec)</label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={fadeInSec}
                  onChange={(e) => setFadeInSec(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Fade Out (sec)</label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={fadeOutSec}
                  onChange={(e) => setFadeOutSec(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Trim Start (s)</label>
                <input
                  type="number"
                  min={0}
                  value={trimStartSec}
                  onChange={(e) => setTrimStartSec(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Trim End (s)</label>
                <input
                  type="number"
                  min={1}
                  value={trimEndSec}
                  onChange={(e) => setTrimEndSec(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  Volume ({Math.round(musicVolume * 100)}%)
                </label>
                <input
                  type="range"
                  min={0.1}
                  max={1.5}
                  step={0.05}
                  value={musicVolume}
                  onChange={(e) => setMusicVolume(Number(e.target.value))}
                  className="w-full mt-2 accent-indigo-500"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleGenerateMusic()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4" />
              )}
              <span>{isBusy ? 'Generating Track...' : 'Generate Soundtrack'}</span>
            </button>
          </>
        )}
      </div>

      {/* Audio Library & Preview */}
      <div className="xl:col-span-6 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
        <h3 className="font-display text-base font-semibold text-white">
          Generated &amp; Uploaded Tracks ({audioAssets.length})
        </h3>
        {audioAssets.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-500 border border-dashed border-white/[0.1] rounded-xl">
            Generated voiceovers, MY VOICE tracks, music scores, and uploaded audio files appear here.
          </div>
        ) : (
          <div className="space-y-3 max-h-[560px] overflow-y-auto pe-1">
            {audioAssets.map((a) => (
              <div
                key={a.id}
                className="p-4 rounded-xl bg-[#0D0F16] border border-white/[0.08] space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-white truncate">{a.title}</span>
                  <span className="font-mono-tabular text-slate-400 shrink-0">
                    {a.duration_sec.toFixed(1)}s · {a.kind}
                  </span>
                </div>
                <audio controls src={assetUrl(a.id)} className="w-full h-9" />
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={assetUrl(a.id, true)}
                    download
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200"
                  >
                    <Download className="w-3.5 h-3.5" /> Download
                  </a>
                  {(activeTab === 'voice' || activeTab === 'my-voice') && (
                    <button
                      type="button"
                      onClick={() => void handleTranscribe(a.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-600/20 border border-indigo-500/30 text-xs text-indigo-300"
                    >
                      Transcribe Audio
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
