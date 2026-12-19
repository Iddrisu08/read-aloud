// Piper: a small, fast neural voice that keeps up on phones without a graphics chip.
// Text -> espeak-ng phonemes (WebAssembly) -> phoneme ids -> VITS model (onnxruntime-web) -> audio.
import type * as OrtType from "onnxruntime-web";

export interface PiperConfig {
  audio: { sample_rate: number };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  phoneme_id_map: Record<string, number[]>;
  espeak?: { voice: string };
}

// Clause punctuation Piper uses to pause. The phonemizer drops punctuation, so we split on it ourselves.
const PUNCT = /([,.;:!?…—–]+["”’)]*)/;

export async function textToIds(text: string, cfg: PiperConfig, phonemize: (t: string, lang: string) => Promise<string[]>): Promise<number[]> {
  const m = cfg.phoneme_id_map, lang = cfg.espeak?.voice || "en-us";
  const pad = m["_"] ?? [0];
  const ids: number[] = [...(m["^"] ?? [1]), ...pad];
  const push = (ch: string) => { const id = m[ch]; if (id) ids.push(...id, ...pad); };
  const pieces = text.split(PUNCT);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (!piece) continue;
    if (i % 2 === 1) { // punctuation
      const p = piece.replace(/["”’)]/g, "")[0];
      const ch = p === "…" ? "." : p === "—" || p === "–" ? "," : p;
      push(ch); push(" ");
      continue;
    }
    if (!piece.trim()) continue;
    const ph = (await phonemize(piece, lang)).join(" ");
    for (const ch of ph) push(ch);
    push(" ");
  }
  // drop a trailing space before the end marker
  ids.push(...(m["$"] ?? [2]));
  return ids;
}

export class PiperVoice {
  private constructor(private ort: typeof OrtType, private session: OrtType.InferenceSession, readonly cfg: PiperConfig,
    private phonemize: (t: string, lang: string) => Promise<string[]>) {}

  static async create(ort: typeof OrtType, model: Uint8Array, cfg: PiperConfig, phonemize: (t: string, lang: string) => Promise<string[]>) {
    // Spinning keeps idle threads busy-waiting between sentences, which pins the processor. Turn it off.
    const session = await ort.InferenceSession.create(model, {
      executionProviders: ["wasm"], graphOptimizationLevel: "all",
      extra: { session: { intra_op: { allow_spinning: "0" }, inter_op: { allow_spinning: "0" } } },
    } as OrtType.InferenceSession.SessionOptions);
    return new PiperVoice(ort, session, cfg, phonemize);
  }

  get sampleRate() { return this.cfg.audio.sample_rate; }

  async synth(text: string): Promise<Float32Array> {
    const ids = await textToIds(text, this.cfg, this.phonemize);
    const { noise_scale, length_scale, noise_w } = this.cfg.inference;
    const T = this.ort.Tensor;
    const out = await this.session.run({
      input: new T("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      input_lengths: new T("int64", BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new T("float32", Float32Array.from([noise_scale, length_scale, noise_w]), [3]),
    });
    return Object.values(out)[0].data as Float32Array;
  }
}
