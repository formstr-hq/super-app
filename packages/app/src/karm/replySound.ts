/**
 * A very small, soft pop when an agent reply arrives. Synthesised with Web
 * Audio so there is no asset to load; if audio isn't available (or a browser
 * blocks it until a gesture), replies work exactly as before.
 */

let ctx: AudioContext | null = null;
let listeners = false;

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx) return ctx;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    return ctx;
  } catch {
    return null;
  }
}

/** Call on the first tap/key so browser autoplay rules don't silence the pop. */
export function unlockReplySound(): void {
  const audio = getContext();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume().catch(() => {});
}

function listenForGesture(): void {
  if (listeners || typeof window === "undefined") return;
  listeners = true;
  const unlock = () => unlockReplySound();
  window.addEventListener("pointerdown", unlock, { capture: true });
  window.addEventListener("keydown", unlock, { capture: true });
  window.addEventListener("touchstart", unlock, { capture: true, passive: true });
}

if (typeof window !== "undefined") listenForGesture();

export function playReplyPop(): void {
  try {
    const audio = getContext();
    if (!audio) return;
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    const t = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.055);
    osc.frequency.exponentialRampToValueAtTime(640, t + 0.11);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.055, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.14);
  } catch {
    /* sound is a nicety; never break a reply */
  }
}
