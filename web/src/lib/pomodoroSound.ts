let sharedAudioCtx: AudioContext | null = null;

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
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Plays a gentle synthesized bell chime using Web Audio API (zero external assets).
 */
export function playPomodoroChime(kind: 'work_done' | 'break_done'): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const notes =
      kind === 'work_done'
        ? [
            { freq: 523.25, start: 0, dur: 0.28, gain: 0.14 }, // C5
            { freq: 659.25, start: 0.16, dur: 0.32, gain: 0.14 }, // E5
            { freq: 783.99, start: 0.32, dur: 0.55, gain: 0.16 }, // G5
          ]
        : [
            { freq: 659.25, start: 0, dur: 0.25, gain: 0.12 }, // E5
            { freq: 880.0, start: 0.18, dur: 0.45, gain: 0.14 }, // A5
          ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(note.gain, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.04);
    }
  } catch {
    // Audio playback may be blocked in headless/restricted environments
  }
}
