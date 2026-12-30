/**
 * Says words the dictionary doesn't have. A one-layer BART from Kitten TTS
 * (g2p_bart_en_us, Apache-2.0) that spells a word in sounds. It's so small
 * (0.75M numbers) that plain loops do, without another ONNX model.
 */
const D = 128;
/** Characters by number; the first four are padding, start, end, unknown. */
const LETTERS = "____AIOWYbdfhijklmnpstuvwz'-.BCDEFGHJKLMNPQRSTUVXZacegoqrxy";
const SOUNDS = "____AIOWYbdfhijklmnpstuvwzæðŋɑɔəɛɜɡɪɹɾʃʊʌʒʔʤʧˈˌθᵊᵻ";
const MAX = 62;

type Rows = Float32Array[];

function gelu(x: number): number {
  // Abramowitz & Stegun 7.1.26: off by at most 1.5e-7.
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x * 0.5 * (1 + (x < 0 ? -erf : erf));
}

export class WordGuesser {
  private readonly weights = new Map<string, Float32Array>();
  private readonly memo = new Map<string, string>();

  /** `file`: the model as .safetensors. */
  constructor(file: ArrayBuffer) {
    const size = Number(new DataView(file).getBigUint64(0, true));
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 8, size))) as Record<
      string,
      { data_offsets: [number, number] }
    >;
    for (const [name, at] of Object.entries(head)) {
      if (name === "__metadata__") continue;
      const [from, to] = at.data_offsets;
      this.weights.set(
        name.replace(/^model\./, ""),
        new Float32Array(file.slice(8 + size + from, 8 + size + to)),
      );
    }
  }

  private w(name: string): Float32Array {
    const found = this.weights.get(name);
    if (!found) throw new Error(`The word model has no ${name}`);
    return found;
  }

  private linear(rows: Rows, name: string): Rows {
    const weight = this.w(`${name}.weight`);
    const bias = this.w(`${name}.bias`);
    return rows.map((x) => {
      const y = new Float32Array(bias.length);
      for (let i = 0; i < y.length; i++) {
        let sum = bias[i];
        for (let j = 0, at = i * x.length; j < x.length; j++) sum += weight[at + j] * x[j];
        y[i] = sum;
      }
      return y;
    });
  }

  private norm(rows: Rows, name: string): Rows {
    const weight = this.w(`${name}.weight`);
    const bias = this.w(`${name}.bias`);
    return rows.map((x) => {
      const mean = x.reduce((a, b) => a + b, 0) / D;
      const spread = Math.sqrt(x.reduce((a, b) => a + (b - mean) ** 2, 0) / D + 1e-5);
      return x.map((v, i) => ((v - mean) / spread) * weight[i] + bias[i]);
    });
  }

  private attend(from: Rows, to: Rows, name: string, onlyBefore: boolean): Rows {
    const q = this.linear(from, `${name}.q_proj`);
    const k = this.linear(to, `${name}.k_proj`);
    const v = this.linear(to, `${name}.v_proj`);
    const mixed = q.map((query, i) => {
      const seen = onlyBefore ? i + 1 : k.length;
      const scores: number[] = [];
      for (let j = 0; j < seen; j++) {
        let dot = 0;
        for (let d = 0; d < D; d++) dot += query[d] * k[j][d];
        scores.push(dot / Math.sqrt(D));
      }
      const top = Math.max(...scores);
      const e = scores.map((s) => Math.exp(s - top));
      const total = e.reduce((a, b) => a + b, 0);
      const out = new Float32Array(D);
      for (let j = 0; j < seen; j++) for (let d = 0; d < D; d++) out[d] += (e[j] / total) * v[j][d];
      return out;
    });
    return this.linear(mixed, `${name}.out_proj`);
  }

  private embed(ids: number[], side: string): Rows {
    const table = this.w("shared.weight");
    const places = this.w(`${side}.embed_positions.weight`);
    const rows = ids.map((id, i) =>
      // BART keeps the first two places free.
      Float32Array.from({ length: D }, (_, d) => table[id * D + d] + places[(i + 2) * D + d]),
    );
    return this.norm(rows, `${side}.layernorm_embedding`);
  }

  private add = (a: Rows, b: Rows): Rows => a.map((x, i) => x.map((v, d) => v + b[i][d]));

  private feed(rows: Rows, layer: string): Rows {
    const wide = this.linear(rows, `${layer}.fc1`).map((x) => x.map(gelu));
    return this.norm(
      this.add(rows, this.linear(wide, `${layer}.fc2`)),
      `${layer}.final_layer_norm`,
    );
  }

  private run(word: string): string {
    const ids = [1, ...[...word].map((c) => LETTERS.indexOf(c, 4)).filter((i) => i > 3), 2];
    const enc = "encoder.layers.0";
    let x = this.embed(ids, "encoder");
    x = this.norm(
      this.add(x, this.attend(x, x, `${enc}.self_attn`, false)),
      `${enc}.self_attn_layer_norm`,
    );
    const heard = this.feed(x, enc);

    const dec = "decoder.layers.0";
    const table = this.w("shared.weight");
    const bias = this.w("final_logits_bias");
    const out = [1];
    while (out.length < MAX) {
      let y = this.embed(out, "decoder");
      y = this.norm(
        this.add(y, this.attend(y, y, `${dec}.self_attn`, true)),
        `${dec}.self_attn_layer_norm`,
      );
      y = this.norm(
        this.add(y, this.attend(y, heard, `${dec}.encoder_attn`, false)),
        `${dec}.encoder_attn_layer_norm`,
      );
      const last = this.feed(y, dec)[out.length - 1];
      let best = 0;
      let most = -Infinity;
      for (let id = 0; id < bias.length; id++) {
        let score = bias[id];
        for (let d = 0; d < D; d++) score += last[d] * table[id * D + d];
        if (score > most) [best, most] = [id, score];
      }
      if (best === 2) break;
      out.push(best);
    }
    return out
      .slice(1)
      .map((id) => (id > 3 ? (SOUNDS[id] ?? "") : ""))
      .join("")
      .replace(/ɾ/g, "T")
      .replace(/ʔ/g, "t");
  }

  /** The word in sounds; empty if there's nothing to say. */
  guess(word: string): string {
    let said = this.memo.get(word);
    if (said === undefined) this.memo.set(word, (said = this.run(word.slice(0, MAX - 2))));
    return said;
  }
}
