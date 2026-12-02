import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { findSystemFontPath, TEMP_DIR } from './config.ts';

const execFileAsync = promisify(execFile);

export interface MediaProbeResult {
  durationSec: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
  sizeBytes: number;
  formatName: string;
}

export async function checkFfmpegStatus(): Promise<{
  available: boolean;
  version: string;
  error?: string;
}> {
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], {
      timeout: 5000,
    });
    const firstLine = stdout.split('\n')[0] || 'ffmpeg available';
    return { available: true, version: firstLine.trim() };
  } catch (err) {
    return {
      available: false,
      version: '',
      error: err instanceof Error ? err.message : 'ffmpeg not found',
    };
  }
}

export async function probeMedia(filePath: string): Promise<MediaProbeResult> {
  const stat = fs.statSync(filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeout: 15000 }
  );

  const info = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
    }>;
  };

  const videoStream = info.streams?.find((s) => s.codec_type === 'video');
  const audioStream = info.streams?.find((s) => s.codec_type === 'audio');
  const durationSec = Number.parseFloat(
    info.format?.duration || videoStream?.duration || audioStream?.duration || '0'
  );

  return {
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    width: videoStream?.width || 0,
    height: videoStream?.height || 0,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    sizeBytes: stat.size,
    formatName: info.format?.format_name || '',
  };
}

export interface AudioBeatAnalysis {
  durationSec: number;
  bpm: number;
  beats: number[];
  peakMoments: number[];
  rmsMean: number;
  isSilent: boolean;
}

export async function analyzeAudioBeats(audioPath: string): Promise<AudioBeatAnalysis> {
  const probe = await probeMedia(audioPath);
  if (!probe.hasAudio || probe.durationSec <= 0) {
    throw new Error('Selected file has no valid audio stream.');
  }

  // Decode audio to 8000 Hz mono signed 16-bit PCM for real energy/onset analysis
  const { stdout } = await execFileAsync(
    'ffmpeg',
    ['-v', 'quiet', '-i', audioPath, '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
    {
      encoding: 'buffer',
      maxBuffer: 48 * 1024 * 1024,
      timeout: 60000,
    }
  );

  const sampleRate = 8000;
  const hopSamples = 400; // 50ms windows (20 windows/sec)
  const totalSamples = Math.floor(stdout.length / 2);
  const energies: number[] = [];
  let sumSqAll = 0;

  for (let offset = 0; offset + hopSamples <= totalSamples; offset += hopSamples) {
    let winSq = 0;
    for (let j = 0; j < hopSamples; j++) {
      const sample = stdout.readInt16LE((offset + j) * 2) / 32768;
      winSq += sample * sample;
      sumSqAll += sample * sample;
    }
    energies.push(Math.sqrt(winSq / hopSamples));
  }

  const rmsMean = totalSamples > 0 ? Math.sqrt(sumSqAll / totalSamples) : 0;
  const isSilent = rmsMean < 0.0015;

  // Spectral/energy onset flux peaks (50ms resolution)
  const beats: number[] = [];
  const peakMoments: number[] = [];
  const winSec = hopSamples / sampleRate;
  let lastBeatTime = -1;

  for (let i = 2; i < energies.length - 1; i++) {
    const localStart = Math.max(0, i - 10);
    const localEnd = Math.min(energies.length, i + 10);
    let localAvg = 0;
    for (let k = localStart; k < localEnd; k++) localAvg += energies[k];
    localAvg /= localEnd - localStart;

    const e = energies[i];
    const prev = energies[i - 1];
    const next = energies[i + 1];
    const t = Number((i * winSec).toFixed(2));

    if (e >= prev && e >= next && e > localAvg * 1.25 && e > 0.015) {
      if (t - lastBeatTime >= 0.35) {
        beats.push(t);
        lastBeatTime = t;
      }
      if (e > rmsMean * 1.65 && (peakMoments.length === 0 || t - peakMoments[peakMoments.length - 1] >= 4.0)) {
        peakMoments.push(t);
      }
    }
  }

  // Estimate BPM from median inter-beat interval clamped cleanly to realistic [65..170]
  let bpm = 110;
  if (beats.length >= 4) {
    const intervals: number[] = [];
    for (let i = 1; i < beats.length; i++) {
      const dt = beats[i] - beats[i - 1];
      if (dt >= 0.32 && dt <= 1.2) intervals.push(dt);
    }
    if (intervals.length > 0) {
      intervals.sort((a, b) => a - b);
      const medianDt = intervals[Math.floor(intervals.length / 2)];
      const est = Math.round(60 / medianDt);
      if (est >= 60 && est <= 185) bpm = est;
    }
  }

  return {
    durationSec: probe.durationSec,
    bpm,
    beats,
    peakMoments,
    rmsMean: Number(rmsMean.toFixed(4)),
    isSilent,
  };
}

export async function renderImageToMotionClip(params: {
  imagePath: string;
  outputPath: string;
  durationSec: number;
  width: number;
  height: number;
  cameraMotion?: string;
  motionIntensity?: 'low' | 'medium' | 'high';
}): Promise<MediaProbeResult> {
  const fps = 24;
  const frames = Math.max(24, Math.round(params.durationSec * fps));
  const step =
    params.motionIntensity === 'high'
      ? 0.0020
      : params.motionIntensity === 'low'
        ? 0.0005
        : 0.0010;

  const motion = (params.cameraMotion || 'zoom_in').toLowerCase();
  let zoomExpr = `min(zoom+${step},1.22)`;
  let xExpr = `iw/2-(iw/zoom/2)`;
  let yExpr = `ih/2-(ih/zoom/2)`;

  if (motion.includes('out')) {
    zoomExpr = `if(lte(zoom,1.0),1.20,max(1.0,zoom-${step}))`;
  } else if (motion.includes('pan_left')) {
    zoomExpr = '1.14';
    xExpr = `(iw-iw/zoom)*(1-on/${frames})`;
  } else if (motion.includes('pan_right') || motion.includes('pan')) {
    zoomExpr = '1.14';
    xExpr = `(iw-iw/zoom)*(on/${frames})`;
  } else if (motion.includes('tilt')) {
    zoomExpr = '1.14';
    yExpr = `(ih-ih/zoom)*(on/${frames})`;
  }

  // Lanczos upscale + subtle unsharp detail preservation before smooth zoompan
  const filter = [
    `scale=${params.width * 2}:${params.height * 2}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${params.width * 2}:${params.height * 2}`,
    `unsharp=5:5:0.35:5:5:0.0`,
    `zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${params.width}x${params.height}:fps=${fps}`,
    'format=yuv420p',
  ].join(',');

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-loop',
      '1',
      '-i',
      params.imagePath,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-vf',
      filter,
      '-t',
      params.durationSec.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      '-movflags',
      '+faststart',
      params.outputPath,
    ],
    { timeout: 180000 }
  );

  return probeMedia(params.outputPath);
}

export async function renderColorTitleCard(params: {
  title: string;
  subtitle?: string;
  outputPath: string;
  durationSec: number;
  width: number;
  height: number;
}): Promise<MediaProbeResult> {
  const fontPath = findSystemFontPath();
  const safeTitle = params.title.replace(/[':\\]/g, ' ').slice(0, 60);
  const safeSub = (params.subtitle || '').replace(/[':\\]/g, ' ').slice(0, 80);

  const filters: string[] = [];
  if (fontPath && safeTitle) {
    filters.push(
      `drawtext=fontfile=${fontPath}:text='${safeTitle}':fontcolor=white:fontsize=${Math.round(params.height * 0.065)}:x=(w-text_w)/2:y=(h-text_h)/2${safeSub ? '-30' : ''}`
    );
    if (safeSub) {
      filters.push(
        `drawtext=fontfile=${fontPath}:text='${safeSub}':fontcolor=0x94A3B8:fontsize=${Math.round(params.height * 0.032)}:x=(w-text_w)/2:y=(h+text_h)/2+16`
      );
    }
  }
  filters.push('format=yuv420p');

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x090A0F:s=${params.width}x${params.height}:r=24:d=${params.durationSec}`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-vf',
      filters.join(','),
      '-t',
      params.durationSec.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-c:a',
      'aac',
      '-shortest',
      params.outputPath,
    ],
    { timeout: 60000 }
  );

  return probeMedia(params.outputPath);
}

export async function processAudioAdjustments(params: {
  inputPath: string;
  outputPath: string;
  speed?: number;
  pitchSemitones?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  volume?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}): Promise<MediaProbeResult> {
  const probe = await probeMedia(params.inputPath);
  const speed = Math.max(0.5, Math.min(2.0, params.speed ?? 1.0));
  const pitchSemi = Math.max(-6, Math.min(6, params.pitchSemitones ?? 0));
  const trimStart = Math.max(0, params.trimStartSec ?? 0);
  const trimEnd =
    params.trimEndSec && params.trimEndSec > trimStart
      ? Math.min(probe.durationSec || params.trimEndSec, params.trimEndSec)
      : probe.durationSec;

  const filters: string[] = [];

  if (pitchSemi !== 0) {
    const rateFactor = Math.pow(2, pitchSemi / 12);
    const sampleRate = 24000;
    const newRate = Math.round(sampleRate * rateFactor);
    const tempoCompensation = Math.max(0.5, Math.min(2.0, speed / rateFactor));
    filters.push(`asetrate=${newRate},aresample=${sampleRate},atempo=${tempoCompensation.toFixed(3)}`);
  } else if (speed !== 1.0) {
    filters.push(`atempo=${speed.toFixed(3)}`);
  }

  if (params.volume !== undefined && params.volume !== 1.0) {
    filters.push(`volume=${Math.max(0, Math.min(3, params.volume)).toFixed(2)}`);
  }

  const effectiveDur = Math.max(0.5, (trimEnd - trimStart) / speed);
  if (params.fadeInSec && params.fadeInSec > 0) {
    filters.push(`afade=t=in:st=0:d=${params.fadeInSec.toFixed(2)}`);
  }
  if (params.fadeOutSec && params.fadeOutSec > 0 && effectiveDur > params.fadeOutSec) {
    const fadeStart = Math.max(0, effectiveDur - params.fadeOutSec);
    filters.push(`afade=t=out:st=${fadeStart.toFixed(2)}:d=${params.fadeOutSec.toFixed(2)}`);
  }

  const args: string[] = ['-y'];
  if (trimStart > 0) {
    args.push('-ss', trimStart.toFixed(3));
  }
  if (trimEnd > trimStart && trimEnd < (probe.durationSec || 999999)) {
    args.push('-to', trimEnd.toFixed(3));
  }
  args.push('-i', params.inputPath);
  if (filters.length > 0) {
    args.push('-af', filters.join(','));
  }
  args.push(params.outputPath);

  await execFileAsync('ffmpeg', args, { timeout: 90000 });
  return probeMedia(params.outputPath);
}

export async function generateProceduralSoundbed(params: {
  mood: string;
  category?: string;
  instrument?: string;
  intensity?: 'Subtle' | 'Balanced' | 'Energetic' | string;
  durationSec: number;
  outputPath: string;
}): Promise<MediaProbeResult> {
  const dur = Math.max(5, Math.min(3600, Math.round(params.durationSec)));
  const synthDur = dur > 180 ? 120 : dur;
  const tag = `${params.category || ''} ${params.mood || ''} ${params.instrument || ''}`.toLowerCase();
  const intensity = (params.intensity || 'Balanced').toLowerCase();
  const levelScale = intensity.includes('subtle') ? 0.72 : intensity.includes('energetic') ? 1.25 : 1.0;

  let freqs: [number, number, number, number] = [65.41, 130.81, 196.0, 246.94];
  let pulseHz = 1.5;
  let noiseColor: 'pink' | 'brown' | 'white' = 'brown';
  let noiseAmp = 0.02;
  let lowpassHz = 2200;

  if (tag.includes('nature') || tag.includes('peaceful')) {
    freqs = [174.0, 261.63, 329.63, 392.0];
    pulseHz = 0.5;
    noiseColor = 'pink';
    noiseAmp = 0.045;
    lowpassHz = 1100;
  } else if (tag.includes('sad')) {
    // Minor melancholy progression (A minor / D minor hues)
    freqs = [55.0, 110.0, 130.81, 164.81];
    pulseHz = 0.65;
    noiseColor = 'brown';
    noiseAmp = 0.015;
    lowpassHz = 1400;
  } else if (tag.includes('emotional')) {
    freqs = [73.42, 146.83, 220.0, 261.63];
    pulseHz = 0.9;
    noiseColor = 'brown';
    noiseAmp = 0.018;
    lowpassHz = 1800;
  } else if (tag.includes('happy') || tag.includes('upbeat') || tag.includes('music video') || tag.includes('pop')) {
    // Bright major chord with energetic 2 Hz rhythm
    freqs = [65.41, 130.81, 261.63, 329.63];
    pulseHz = 2.0;
    noiseColor = 'white';
    noiseAmp = 0.025;
    lowpassHz = 4200;
  } else if (tag.includes('action') || tag.includes('adventure')) {
    freqs = [55.0, 110.0, 164.81, 220.0];
    pulseHz = 2.6;
    noiseColor = 'white';
    noiseAmp = 0.028;
    lowpassHz = 3600;
  } else if (tag.includes('horror')) {
    // Tense tritone dissonance & deep rumble
    freqs = [46.25, 65.41, 92.5, 185.0];
    pulseHz = 0.4;
    noiseColor = 'brown';
    noiseAmp = 0.045;
    lowpassHz = 950;
  } else if (tag.includes('islamic')) {
    // Warm Hijaz / Maqam modal drone (Oud & Ney Flute meditative resonance)
    freqs = [73.42, 146.83, 233.08, 293.66];
    pulseHz = 0.75;
    noiseColor = 'pink';
    noiseAmp = 0.016;
    lowpassHz = 1950;
  } else if (tag.includes('inspirational')) {
    freqs = [73.42, 146.83, 220.0, 293.66];
    pulseHz = 1.4;
    noiseColor = 'pink';
    noiseAmp = 0.018;
    lowpassHz = 2800;
  } else if (tag.includes('documentary')) {
    freqs = [98.0, 146.83, 220.0, 293.66];
    pulseHz = 1.3;
    noiseColor = 'brown';
    noiseAmp = 0.015;
    lowpassHz = 2000;
  }

  // Instrument timbre refinement
  const inst = (params.instrument || '').toLowerCase();
  if (inst.includes('piano')) {
    pulseHz = Math.max(pulseHz, 1.2);
    lowpassHz = Math.min(lowpassHz + 600, 3200);
  } else if (inst.includes('oud') || inst.includes('flute')) {
    lowpassHz = 1900;
  } else if (inst.includes('ambient')) {
    pulseHz = Math.min(pulseHz, 0.7);
  } else if (inst.includes('synth') || inst.includes('percussion')) {
    pulseHz = Math.max(pulseHz, 2.0);
  }

  const v1 = (0.15 * levelScale).toFixed(2);
  const v2 = (0.11 * levelScale).toFixed(2);
  const v3 = (0.09 * levelScale).toFixed(2);
  const v4 = (0.07 * levelScale).toFixed(2);

  const filterExpr =
    `sine=frequency=${freqs[0]}:sample_rate=44100:d=${synthDur},tremolo=f=${pulseHz.toFixed(2)}:d=0.68,volume=${v1}[f1];` +
    `sine=frequency=${freqs[1]}:sample_rate=44100:d=${synthDur},tremolo=f=${(pulseHz * 0.5).toFixed(2)}:d=0.45,volume=${v2}[f2];` +
    `sine=frequency=${freqs[2]}:sample_rate=44100:d=${synthDur},tremolo=f=${(pulseHz * 1.5).toFixed(2)}:d=0.55,volume=${v3}[f3];` +
    `sine=frequency=${freqs[3]}:sample_rate=44100:d=${synthDur},tremolo=f=${pulseHz.toFixed(2)}:d=0.50,volume=${v4}[f4];` +
    `anoisesrc=color=${noiseColor}:amplitude=${noiseAmp.toFixed(3)}:d=${synthDur},lowpass=f=${lowpassHz}[air];` +
    `[f1][f2][f3][f4][air]amix=inputs=5:duration=shortest:normalize=0,lowpass=f=${lowpassHz},alimiter=limit=0.92,afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(0, synthDur - 1.8)}:d=1.8[out]`;

  if (dur <= 180) {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-filter_complex',
        filterExpr,
        '-map',
        '[out]',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        params.outputPath,
      ],
      { timeout: 180000 }
    );
  } else {
    const motifPath = `${params.outputPath}.motif.wav`;
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-filter_complex',
          filterExpr,
          '-map',
          '[out]',
          '-c:a',
          'pcm_s16le',
          motifPath,
        ],
        { timeout: 180000 }
      );
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-stream_loop',
          '-1',
          '-i',
          motifPath,
          '-t',
          String(dur),
          '-af',
          `afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, dur - 2.5)}:d=2.5`,
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          params.outputPath,
        ],
        { timeout: Math.max(240000, dur * 300) }
      );
    } finally {
      if (fs.existsSync(motifPath)) {
        try {
          fs.unlinkSync(motifPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  return probeMedia(params.outputPath);
}

export async function generateSceneMatchedSoundtrack(params: {
  segments: Array<{ mood: string; durationSec: number }>;
  defaultMood?: string;
  instrument?: string;
  intensity?: string;
  outputPath: string;
}): Promise<MediaProbeResult> {
  const cleanSegs = params.segments
    .filter((s) => s.durationSec > 0)
    .map((s) => ({
      mood: (s.mood || params.defaultMood || 'Cinematic').trim(),
      durationSec: Math.max(2, s.durationSec),
    }));

  if (cleanSegs.length === 0) {
    return generateProceduralSoundbed({
      mood: params.defaultMood || 'Cinematic',
      category: params.defaultMood || 'Cinematic',
      instrument: params.instrument || 'Orchestral',
      intensity: params.intensity || 'Balanced',
      durationSec: 12,
      outputPath: params.outputPath,
    });
  }

  // Group contiguous same-mood scenes into musical chapters so transitions sound natural
  const chapters: Array<{ mood: string; durationSec: number }> = [];
  for (const seg of cleanSegs) {
    const prev = chapters[chapters.length - 1];
    if (prev && prev.mood.toLowerCase() === seg.mood.toLowerCase()) {
      prev.durationSec += seg.durationSec;
    } else {
      chapters.push({ ...seg });
    }
  }

  // Add slight tail padding so acrossfade overlaps never shorten total music before video end
  if (chapters.length === 1) {
    return generateProceduralSoundbed({
      mood: chapters[0].mood,
      category: chapters[0].mood,
      instrument: params.instrument || 'Orchestral',
      intensity: params.intensity || 'Balanced',
      durationSec: Math.round(chapters[0].durationSec) + 2,
      outputPath: params.outputPath,
    });
  }

  const workDir = path.join(TEMP_DIR, `score_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const chapterFiles: string[] = [];
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i];
      const chPath = path.join(workDir, `ch_${String(i + 1).padStart(3, '0')}.mp3`);
      // Add 1.5s pad for smooth 1.2s acrossfade overlap
      const dur = Math.max(5, Math.round(ch.durationSec + 1.5));
      await generateProceduralSoundbed({
        mood: ch.mood,
        category: ch.mood,
        instrument: params.instrument || 'Orchestral',
        intensity: params.intensity || 'Balanced',
        durationSec: dur,
        outputPath: chPath,
      });
      chapterFiles.push(chPath);
    }

    // Hierarchical acrossfade batches (up to 12 chapters per pass)
    async function crossfadeAudioBatch(inputs: string[], outPath: string): Promise<void> {
      if (inputs.length === 1) {
        fs.copyFileSync(inputs[0], outPath);
        return;
      }
      const args: string[] = ['-y'];
      for (const f of inputs) args.push('-i', f);
      const filters: string[] = [];
      let prev = '0:a';
      for (let i = 1; i < inputs.length; i++) {
        const outLabel = i === inputs.length - 1 ? 'aout' : `ax${i}`;
        filters.push(`[${prev}][${i}:a]acrossfade=d=1.20:c1=tri:c2=tri[${outLabel}]`);
        prev = outLabel;
      }
      args.push(
        '-filter_complex',
        filters.join(';'),
        '-map',
        `[${prev}]`,
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        outPath
      );
      await execFileAsync('ffmpeg', args, { timeout: 240000 });
    }

    let current = chapterFiles;
    let pass = 0;
    while (current.length > 10) {
      const next: string[] = [];
      for (let s = 0; s < current.length; s += 10) {
        const chunk = current.slice(s, s + 10);
        const chunkOut = path.join(workDir, `pass_${pass}_${next.length}.mp3`);
        await crossfadeAudioBatch(chunk, chunkOut);
        next.push(chunkOut);
      }
      current = next;
      pass++;
    }
    await crossfadeAudioBatch(current, params.outputPath);
    return probeMedia(params.outputPath);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export interface TimelineClipInput {
  id: string;
  filePath: string;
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
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

function formatSrtTime(sec: number): string {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const hrs = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSrtContent(cues: SubtitleCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.text.trim()}\n`
    )
    .join('\n');
}

export async function renderTimelineToMp4(params: {
  clips: TimelineClipInput[];
  width: number;
  height: number;
  mergeMode?: 'quick' | 'cinematic';
  narrationPath?: string;
  narrationVolume?: number;
  musicPath?: string;
  musicVolume?: number;
  musicFadeInSec?: number;
  musicFadeOutSec?: number;
  subtitles?: SubtitleCue[];
  introTitle?: string;
  outroTitle?: string;
  outputPath: string;
}): Promise<MediaProbeResult> {
  if (!params.clips || params.clips.length === 0) {
    throw new Error('Cannot render timeline: no video or image clips provided.');
  }

  const workId = `render_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const workDir = path.join(TEMP_DIR, workId);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    const normalizedPaths: string[] = [];
    const fontPath = findSystemFontPath();

    if (params.introTitle && params.introTitle.trim()) {
      const introPath = path.join(workDir, '000_intro.mp4');
      await renderColorTitleCard({
        title: params.introTitle.trim(),
        outputPath: introPath,
        durationSec: 3,
        width: params.width,
        height: params.height,
      });
      normalizedPaths.push(introPath);
    }

    for (let i = 0; i < params.clips.length; i++) {
      const clip = params.clips[i];
      if (!fs.existsSync(clip.filePath)) {
        throw new Error(`Missing media asset for clip ${i + 1}: ${clip.id}`);
      }
      const normPath = path.join(workDir, `seg_${String(i + 1).padStart(3, '0')}.mp4`);

      if (clip.kind === 'image') {
        await renderImageToMotionClip({
          imagePath: clip.filePath,
          outputPath: normPath,
          durationSec: Math.max(1, clip.durationSec),
          width: params.width,
          height: params.height,
          cameraMotion: 'zoom_in',
          motionIntensity: 'medium',
        });
      } else {
        const probe = await probeMedia(clip.filePath);
        const trimStart = Math.max(0, clip.trimStartSec ?? 0);
        const speed = Math.max(0.5, Math.min(2.0, clip.speed ?? 1.0));
        const rawEnd =
          clip.trimEndSec && clip.trimEndSec > trimStart
            ? Math.min(probe.durationSec || clip.trimEndSec, clip.trimEndSec)
            : probe.durationSec || clip.durationSec;
        const zoom = Math.max(1.0, Math.min(2.0, clip.zoom ?? 1.0));
        const brightness = Math.max(-0.5, Math.min(0.5, clip.brightness ?? 0));
        const contrast = Math.max(0.5, Math.min(2.0, clip.contrast ?? 1));
        const saturation = Math.max(0, Math.min(2.5, clip.saturation ?? 1));

        const vfParts: string[] = [];
        if (clip.cropMode === 'contain') {
          vfParts.push(
            `scale=${params.width}:${params.height}:force_original_aspect_ratio=decrease`,
            `pad=${params.width}:${params.height}:(ow-iw)/2:(oh-ih)/2:color=0x090A0F`
          );
        } else {
          const scaledW = Math.round(params.width * zoom);
          const scaledH = Math.round(params.height * zoom);
          vfParts.push(
            `scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase`,
            `crop=${params.width}:${params.height}`
          );
        }

        if (brightness !== 0 || contrast !== 1 || saturation !== 1) {
          vfParts.push(
            `eq=brightness=${brightness.toFixed(2)}:contrast=${contrast.toFixed(2)}:saturation=${saturation.toFixed(2)}`
          );
        }

        if (speed !== 1.0) {
          vfParts.push(`setpts=${(1 / speed).toFixed(4)}*PTS`);
        }

        if (clip.overlayText && clip.overlayText.trim() && fontPath) {
          const safeText = clip.overlayText.replace(/[':\\]/g, ' ').slice(0, 80);
          vfParts.push(
            `drawtext=fontfile=${fontPath}:text='${safeText}':fontcolor=white:fontsize=${Math.round(params.height * 0.042)}:box=1:boxcolor=black@0.55:boxborderw=10:x=(w-text_w)/2:y=h-th-40`
          );
        }

        vfParts.push('fps=24', 'format=yuv420p');

        const normArgs: string[] = ['-y'];
        if (trimStart > 0) {
          normArgs.push('-ss', trimStart.toFixed(3));
        }
        if (rawEnd > trimStart) {
          normArgs.push('-to', rawEnd.toFixed(3));
        }
        normArgs.push('-i', clip.filePath);

        if (!probe.hasAudio) {
          normArgs.push(
            '-f',
            'lavfi',
            '-i',
            'anullsrc=channel_layout=stereo:sample_rate=44100'
          );
        }

        // Add subtle fade in/out when transition === 'fade' (safe for up to 90 clips)
        const estDur = Math.max(0.5, (rawEnd - trimStart) / speed);
        if (clip.transition === 'fade' && estDur >= 1.2) {
          const fDur = Math.min(0.45, estDur / 4);
          if (i > 0 || Boolean(params.introTitle?.trim())) {
            vfParts.push(`fade=t=in:st=0:d=${fDur.toFixed(2)}`);
          }
          if (i < params.clips.length - 1 || Boolean(params.outroTitle?.trim())) {
            vfParts.push(`fade=t=out:st=${Math.max(0, estDur - fDur).toFixed(2)}:d=${fDur.toFixed(2)}`);
          }
        }

        normArgs.push('-vf', vfParts.join(','));
        const audioFilters: string[] = [];
        if (probe.hasAudio) {
          if (speed !== 1.0) audioFilters.push(`atempo=${speed.toFixed(3)}`);
          if (clip.volume !== undefined && clip.volume !== 1.0) {
            audioFilters.push(`volume=${Math.max(0, Math.min(2, clip.volume)).toFixed(2)}`);
          }
        }
        if (clip.transition === 'fade' && estDur >= 1.2) {
          const fDur = Math.min(0.45, estDur / 4);
          if (i > 0 || Boolean(params.introTitle?.trim())) {
            audioFilters.push(`afade=t=in:st=0:d=${fDur.toFixed(2)}`);
          }
          if (i < params.clips.length - 1 || Boolean(params.outroTitle?.trim())) {
            audioFilters.push(`afade=t=out:st=${Math.max(0, estDur - fDur).toFixed(2)}:d=${fDur.toFixed(2)}`);
          }
        }
        if (audioFilters.length > 0) {
          normArgs.push(probe.hasAudio ? '-af' : '-filter:a', audioFilters.join(','));
        }
        normArgs.push(
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '20',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-ac',
          '2',
          '-shortest',
          normPath
        );
        await execFileAsync('ffmpeg', normArgs, { timeout: 240000 });
      }

      normalizedPaths.push(normPath);
    }

    if (params.outroTitle && params.outroTitle.trim()) {
      const outroPath = path.join(workDir, '999_outro.mp4');
      await renderColorTitleCard({
        title: params.outroTitle.trim(),
        outputPath: outroPath,
        durationSec: 3,
        width: params.width,
        height: params.height,
      });
      normalizedPaths.push(outroPath);
    }

    const combinedVideoPath = path.join(workDir, 'combined.mp4');
    const mergeMode = params.mergeMode || 'cinematic';
    const hasXfadeClip =
      mergeMode === 'cinematic' ||
      params.clips.some((c) => c.transition === 'dissolve' || c.transition === 'wipeleft');

    async function xfadeBatch(segmentPaths: string[], outPath: string): Promise<void> {
      if (segmentPaths.length === 1) {
        fs.copyFileSync(segmentPaths[0], outPath);
        return;
      }
      const segProbes = await Promise.all(segmentPaths.map((p) => probeMedia(p)));
      const xfadeArgs: string[] = ['-y'];
      for (const p of segmentPaths) {
        xfadeArgs.push('-i', p);
      }

      const transDur = 0.45;
      const filterGraph: string[] = [];
      let prevV = '0:v';
      let prevA = '0:a';
      let timelineCursor = Math.max(0.5, segProbes[0].durationSec || 3);

      for (let i = 1; i < segmentPaths.length; i++) {
        const d = Math.min(transDur, (segProbes[i].durationSec || 2) / 3);
        const offset = Math.max(0.1, timelineCursor - d);
        const outV = i === segmentPaths.length - 1 ? 'vxf' : `vx${i}`;
        const outA = i === segmentPaths.length - 1 ? 'axf' : `ax${i}`;
        const tType = params.clips[i - 1]?.transition;
        const xType = tType === 'wipeleft' ? 'wipeleft' : 'dissolve';
        filterGraph.push(
          `[${prevV}][${i}:v]xfade=transition=${xType}:duration=${d.toFixed(2)}:offset=${offset.toFixed(2)}[${outV}]`
        );
        filterGraph.push(
          `[${prevA}][${i}:a]acrossfade=d=${d.toFixed(2)}[${outA}]`
        );
        prevV = outV;
        prevA = outA;
        timelineCursor = offset + Math.max(0.5, segProbes[i].durationSec || 3);
      }

      xfadeArgs.push(
        '-filter_complex',
        filterGraph.join(';'),
        '-map',
        `[${prevV}]`,
        '-map',
        `[${prevA}]`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-c:a',
        'aac',
        '-ar',
        '44100',
        '-ac',
        '2',
        outPath
      );
      await execFileAsync('ffmpeg', xfadeArgs, { timeout: 900000 });
    }

    if (mergeMode !== 'quick' && hasXfadeClip && normalizedPaths.length >= 2) {
      // Hierarchical batched xfade so even 90-clip (15-min) timelines merge with smooth transitions!
      let currentLevel = normalizedPaths;
      let pass = 0;
      while (currentLevel.length > 10) {
        const nextLevel: string[] = [];
        for (let start = 0; start < currentLevel.length; start += 10) {
          const chunk = currentLevel.slice(start, start + 10);
          const chunkOut = path.join(workDir, `xf_p${pass}_${nextLevel.length}.mp4`);
          await xfadeBatch(chunk, chunkOut);
          nextLevel.push(chunkOut);
        }
        currentLevel = nextLevel;
        pass++;
      }
      await xfadeBatch(currentLevel, combinedVideoPath);
    } else {
      // Quick Merge or single-clip: clean normalized concat without transition overhead
      const concatListPath = path.join(workDir, 'concat.txt');
      fs.writeFileSync(
        concatListPath,
        normalizedPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n')
      );

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatListPath,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '20',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-ac',
          '2',
          combinedVideoPath,
        ],
        { timeout: 900000 }
      );
    }

    const combinedProbe = await probeMedia(combinedVideoPath);
    const hasNarration = Boolean(
      params.narrationPath && fs.existsSync(params.narrationPath)
    );
    const hasMusic = Boolean(params.musicPath && fs.existsSync(params.musicPath));
    const hasSubtitles = Boolean(params.subtitles && params.subtitles.length > 0);

    if (!hasNarration && !hasMusic && !hasSubtitles) {
      fs.copyFileSync(combinedVideoPath, params.outputPath);
      return probeMedia(params.outputPath);
    }

    // Final audio mix (with sidechaincompress music ducking during speech + alimiter anti-clipping) + subtitle burn pass
    const finalArgs: string[] = ['-y', '-i', combinedVideoPath];
    let inputIdx = 1;
    const filterParts: string[] = ['[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=1.0[a0]'];
    const audioMixLabels: string[] = ['[a0]'];

    let narrIdx = -1;
    let musicIdx = -1;
    if (hasNarration && params.narrationPath) {
      finalArgs.push('-i', params.narrationPath);
      narrIdx = inputIdx++;
    }
    if (hasMusic && params.musicPath) {
      finalArgs.push('-stream_loop', '-1', '-i', params.musicPath);
      musicIdx = inputIdx++;
    }

    if (narrIdx !== -1 && musicIdx !== -1) {
      const nVol = Math.max(0, Math.min(2.2, params.narrationVolume ?? 1.15));
      const mVol = Math.max(0, Math.min(1.5, params.musicVolume ?? 0.34));
      const fadeIn = Math.max(0, params.musicFadeInSec ?? 1.5);
      const fadeOut = Math.max(0, params.musicFadeOutSec ?? 2.0);
      const dur = Math.max(2, combinedProbe.durationSec || 10);
      const fadeOutStart = Math.max(0, dur - fadeOut);

      filterParts.push(
        `[${narrIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${nVol.toFixed(2)},apad,asplit=2[anarr_mix][anarr_sc]`
      );
      filterParts.push(
        `[${musicIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${mVol.toFixed(2)},afade=t=in:st=0:d=${fadeIn.toFixed(2)},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}[amus_pre]`
      );
      filterParts.push(
        `[amus_pre][anarr_sc]sidechaincompress=threshold=0.025:ratio=6:level_sc=1:attack=80:release=450[amus_duck]`
      );
      audioMixLabels.push('[anarr_mix]', '[amus_duck]');
    } else if (narrIdx !== -1) {
      const nVol = Math.max(0, Math.min(2.2, params.narrationVolume ?? 1.15));
      filterParts.push(
        `[${narrIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${nVol.toFixed(2)},apad[anarr_mix]`
      );
      audioMixLabels.push('[anarr_mix]');
    } else if (musicIdx !== -1) {
      const mVol = Math.max(0, Math.min(1.5, params.musicVolume ?? 0.45));
      const fadeIn = Math.max(0, params.musicFadeInSec ?? 1.5);
      const fadeOut = Math.max(0, params.musicFadeOutSec ?? 2.0);
      const dur = Math.max(2, combinedProbe.durationSec || 10);
      const fadeOutStart = Math.max(0, dur - fadeOut);
      filterParts.push(
        `[${musicIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${mVol.toFixed(2)},afade=t=in:st=0:d=${fadeIn.toFixed(2)},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}[amus_only]`
      );
      audioMixLabels.push('[amus_only]');
    }

    filterParts.push(
      `${audioMixLabels.join('')}amix=inputs=${audioMixLabels.length}:duration=first:normalize=0,alimiter=limit=0.95[aout]`
    );

    let srtPath = '';
    if (hasSubtitles && params.subtitles) {
      srtPath = path.join(workDir, 'subs.srt');
      fs.writeFileSync(srtPath, buildSrtContent(params.subtitles), 'utf8');
      const escapedSrt = srtPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      filterParts.push(
        `[0:v]subtitles='${escapedSrt}':force_style='FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2'[vout]`
      );
    }

    finalArgs.push('-filter_complex', filterParts.join(';'));
    if (hasSubtitles) {
      finalArgs.push('-map', '[vout]');
    } else {
      finalArgs.push('-map', '0:v');
    }
    finalArgs.push(
      '-map',
      '[aout]',
      '-t',
      combinedProbe.durationSec.toFixed(3),
      '-c:v',
      hasSubtitles ? 'libx264' : 'copy',
      ...(hasSubtitles ? ['-preset', 'veryfast', '-crf', '20'] : []),
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      params.outputPath
    );

    await execFileAsync('ffmpeg', finalArgs, { timeout: 900000 });
    return probeMedia(params.outputPath);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
