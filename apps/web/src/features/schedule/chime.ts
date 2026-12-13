/**
 * A short, soft chime for the focus timer when a round or break ends. Browsers (iOS Safari
 * above all) only allow sound after a tap on the page, so `unlockChime` runs on the first tap
 * of the focus screen and the chime stays silent until then.
 */
let ctx: AudioContext | null = null;

export function unlockChime() {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

/** Two rising notes for the start of a focus round, two falling ones for a break. */
export function playChime(kind: 'focus' | 'break' | 'end') {
  navigator.vibrate?.(kind === 'end' ? [180, 80, 180] : 160);
  if (!ctx || ctx.state !== 'running') return;
  const notes = kind === 'break' ? [784, 659] : kind === 'focus' ? [659, 784] : [784, 659, 523];
  notes.forEach((freq, i) => {
    const at = ctx!.currentTime + i * 0.22;
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.18, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.5);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(at);
    osc.stop(at + 0.55);
  });
}
