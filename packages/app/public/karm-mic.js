/* Passes on what the microphone hears, in pieces of about 40 ms (voice/engine.ts). */
class KarmMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(2048);
    this.filled = 0;
  }

  process([input]) {
    const sound = input?.[0];
    if (!sound) return true;
    for (let i = 0; i < sound.length; i++) {
      this.piece[this.filled++] = sound[i];
      if (this.filled === this.piece.length) {
        this.port.postMessage(this.piece, [this.piece.buffer]);
        this.piece = new Float32Array(2048);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("karm-mic", KarmMic);
