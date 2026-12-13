/**
 * Sounds for the focus timer, made on the fly (no audio files): a bell when a focus round
 * starts, a duck's quack when a break starts, and a short chime when the session ends.
 * Browsers (iOS Safari above all) only allow sound after a tap on the page, so `unlockChime`
 * runs on the first tap of the focus screen and the timer stays silent until then.
 */
let ctx: AudioContext | null = null;

/** Allow sound. Returns true the first time sound becomes available. */
export function unlockChime(): boolean {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return false;
  const wasUnlocked = ctx !== null;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return !wasUnlocked;
}

export type ChimeKind = 'focus' | 'break' | 'end';

export function playChime(kind: ChimeKind) {
  navigator.vibrate?.(kind === 'end' ? [180, 80, 180] : kind === 'break' ? [90, 60, 90] : 160);
  // Right after unlocking, the context may still be resuming: sounds scheduled now play then.
  if (!ctx || ctx.state === 'closed') return;
  if (kind === 'focus') bell(ctx);
  else if (kind === 'break') quack(ctx);
  else endChime(ctx);
}

/** A struck bell: a few out-of-tune partials that ring and fade. */
function bell(ac: AudioContext) {
  const at = ac.currentTime + 0.02;
  const base = 660;
  const partials: [ratio: number, level: number, decay: number][] = [
    [1, 0.2, 2.2],
    [2, 0.08, 1.4],
    [2.76, 0.07, 1],
    [5.4, 0.03, 0.5],
  ];
  for (const [ratio, level, decay] of partials) {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = base * ratio;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    osc.connect(gain).connect(ac.destination);
    osc.start(at);
    osc.stop(at + decay + 0.05);
  }
}

/** "Quack quack": a nasal, falling buzz shaped by two resonances, twice. */
function quack(ac: AudioContext) {
  for (const offset of [0, 0.26]) {
    const at = ac.currentTime + 0.02 + offset;
    const len = 0.19;
    const osc = ac.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(380, at);
    osc.frequency.exponentialRampToValueAtTime(240, at + len);

    const nose = ac.createBiquadFilter();
    nose.type = 'bandpass';
    nose.frequency.setValueAtTime(1300, at);
    nose.frequency.exponentialRampToValueAtTime(900, at + len);
    nose.Q.value = 4;
    const throat = ac.createBiquadFilter();
    throat.type = 'peaking';
    throat.frequency.value = 2600;
    throat.gain.value = 8;
    throat.Q.value = 3;

    const gain = ac.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.5, at + 0.015);
    gain.gain.setValueAtTime(0.5, at + len * 0.6);
    gain.gain.exponentialRampToValueAtTime(0.001, at + len);

    osc.connect(nose).connect(throat).connect(gain).connect(ac.destination);
    osc.start(at);
    osc.stop(at + len + 0.02);
  }
}

/** Three falling notes: the session is over. */
function endChime(ac: AudioContext) {
  [784, 659, 523].forEach((freq, i) => {
    const at = ac.currentTime + i * 0.22;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.18, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.5);
    osc.connect(gain).connect(ac.destination);
    osc.start(at);
    osc.stop(at + 0.55);
  });
}
