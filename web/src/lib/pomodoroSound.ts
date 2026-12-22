export type PomodoroSoundKind = 'work_done' | 'break_done';

const SOUND_URLS: Record<PomodoroSoundKind, string> = {
  work_done: '/sounds/work-done.wav',
  break_done: '/sounds/break-done.wav',
};

let sharedAudioCtx: AudioContext | null = null;
const cachedAudio = new Map<PomodoroSoundKind, HTMLAudioElement>();

function getOrCreateAudio(kind: PomodoroSoundKind): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') {
    return null;
  }
  let el = cachedAudio.get(kind);
  if (!el) {
    el = new Audio(SOUND_URLS[kind]);
    el.preload = 'auto';
    el.volume = 0.85;
    cachedAudio.set(kind, el);
  }
  return el;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

/**
 * Call inside a user click handler (e.g. starting a Pomodoro) so browsers allow
 * asynchronous playback later when the timer finishes.
 */
export function unlockPomodoroAudio(): void {
  try {
    getOrCreateAudio('work_done');
    getOrCreateAudio('break_done');
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // ignore unlock failures in restricted environments
  }
}

async function playFallbackSynth(kind: PomodoroSoundKind): Promise<void> {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const now = ctx.currentTime + 0.02;
  const notes =
    kind === 'work_done'
      ? [
          { freq: 523.25, start: 0.0, dur: 0.55, gain: 0.28 }, // C5
          { freq: 659.25, start: 0.14, dur: 0.55, gain: 0.3 }, // E5
          { freq: 783.99, start: 0.28, dur: 0.65, gain: 0.32 }, // G5
          { freq: 1046.5, start: 0.46, dur: 0.9, gain: 0.35 }, // C6
        ]
      : [
          { freq: 587.33, start: 0.0, dur: 0.35, gain: 0.28 }, // D5
          { freq: 783.99, start: 0.14, dur: 0.42, gain: 0.3 }, // G5
          { freq: 987.77, start: 0.38, dur: 0.42, gain: 0.3 }, // B5
          { freq: 1174.66, start: 0.52, dur: 0.72, gain: 0.34 }, // D6
        ];

  for (const note of notes) {
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const gain = ctx.createGain();
    const harmGain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(note.freq, now + note.start);
    harm.type = 'triangle';
    harm.frequency.setValueAtTime(note.freq * 2, now + note.start);

    gain.gain.setValueAtTime(0.0001, now + note.start);
    gain.gain.exponentialRampToValueAtTime(note.gain, now + note.start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

    harmGain.gain.setValueAtTime(0.0001, now + note.start);
    harmGain.gain.exponentialRampToValueAtTime(
      note.gain * 0.28,
      now + note.start + 0.012,
    );
    harmGain.gain.exponentialRampToValueAtTime(
      0.0001,
      now + note.start + note.dur * 0.55,
    );

    osc.connect(gain);
    harm.connect(harmGain);
    harmGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now + note.start);
    harm.start(now + note.start);
    osc.stop(now + note.start + note.dur + 0.05);
    harm.stop(now + note.start + note.dur + 0.05);
  }
}

/**
 * Plays custom bundled Pomodoro chime audio (never uses OS built-in ding).
 */
export function playPomodoroChime(kind: PomodoroSoundKind): void {
  const run = async () => {
    const audio = getOrCreateAudio(kind);
    if (audio) {
      try {
        audio.pause();
        audio.currentTime = 0;
        audio.volume = 0.85;
        await audio.play();
        return;
      } catch {
        // Fall through to synthesized chime
      }
    }
    try {
      await playFallbackSynth(kind);
    } catch {
      // Audio playback blocked in headless/restricted environments
    }
  };
  void run();
}
