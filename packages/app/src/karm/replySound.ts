/**
 * A very small, soft pop when an agent reply arrives. Synthesised with Web
 * Audio so there is no asset to load; if audio isn't available (or a browser
 * blocks it until a gesture), replies work exactly as before.
 */

let ctx: AudioContext | null = null;
let listeners = false;
let unlocked = false;
let rest: ReturnType<typeof setTimeout> | undefined;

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

/** A running context counts as playing, silent or not: the system shows a speaker on Karm. */
function restSoon(audio: AudioContext): void {
  clearTimeout(rest);
  rest = setTimeout(() => void audio.suspend().catch(() => {}), 500);
}

/** Call on the first tap/key so browser autoplay rules don't silence the pop. */
export function unlockReplySound(): void {
  if (unlocked) return;
  const audio = getContext();
  if (!audio) return;
  void audio
    .resume()
    .then(() => {
      unlocked = true;
      restSoon(audio);
    })
    .catch(() => {});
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
    // Its clock stands still until it has resumed, so count from then.
    if (audio.state === "running") restSoon(audio);
    else {
      clearTimeout(rest);
      void audio
        .resume()
        .then(() => restSoon(audio))
        .catch(() => {});
    }
  } catch {
    /* sound is a nicety; never break a reply */
  }
}
