/// <reference lib="webworker" />
// Neural voices run here, off the main thread, so the page stays smooth while audio is made.
import { PiperVoice, type PiperConfig } from "./piper";
import { VOICES, type VoiceId } from "./catalog";

type In =
  | { type: "load"; voice: VoiceId; base: string }
  | { type: "synth"; id: number; text: string; speaker?: string; restMs?: number };
type Synth = (text: string, speaker?: string) => Promise<{ audio: Float32Array; sampleRate: number }>;

let synth: Synth | undefined;
let loading: Promise<void> | undefined;
// one sentence at a time: a voice model can't run two at once
let chain: Promise<unknown> = Promise.resolve();
const post = (m: unknown, t?: Transferable[]) => (self as unknown as Worker).postMessage(m, t || []);

/** Downloads a file once and keeps it in Cache Storage, reporting progress. */
async function cachedFetch(url: string, label: string, done: number, total: number): Promise<Uint8Array> {
  const cache = await caches.open("voices-v1");
  let res = await cache.match(url);
  if (!res) {
    const net = await fetch(url, { mode: "cors" });
    if (!net.ok || !net.body) throw new Error(`Couldn't download ${label} (${net.status}).`);
    const size = Number(net.headers.get("content-length")) || 0;
    const reader = net.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      chunks.push(value); got += value.length;
      post({ type: "progress", loaded: done + got, total: total || done + size });
    }
    const blob = new Blob(chunks as BlobPart[]);
    await cache.put(url, new Response(blob, { headers: { "content-type": "application/octet-stream" } }));
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function loadPiper(base: string, voice: VoiceId) {
  const v = VOICES[voice];
  const ort = await import("onnxruntime-web/wasm");
  // Use at most half the cores (and never more than 2), so the rest of the computer stays responsive.
  const cores = navigator.hardwareConcurrency || 2;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(2, Math.floor(cores / 2))) : 1;
  const { phonemize } = await import("phonemizer");
  const cfgBytes = await cachedFetch(v.files![1], "voice settings", 0, v.bytes);
  const cfg = JSON.parse(new TextDecoder().decode(cfgBytes)) as PiperConfig;
  const model = await cachedFetch(v.files![0], "voice", 0, v.bytes);
  const p = await PiperVoice.create(ort as never, model, cfg, phonemize);
  synth = async text => ({ audio: await p.synth(text), sampleRate: p.sampleRate });
}

async function loadKokoro(voice: VoiceId) {
  const { KokoroTTS } = await import("kokoro-js");
  const gpu = !!(navigator as Navigator & { gpu?: unknown }).gpu;
  let seen = 0;
  const tts = await KokoroTTS.from_pretrained(VOICES[voice].repo!, {
    dtype: gpu ? "fp32" : "q8",
    device: gpu ? "webgpu" : "wasm",
    progress_callback: (p: { status: string; loaded?: number; total?: number }) => {
      if (p.status === "progress" && p.loaded && p.total) { seen = Math.max(seen, p.loaded); post({ type: "progress", loaded: p.loaded, total: p.total }); }
    },
  });
  synth = async (text, speaker) => {
    const a = await tts.generate(text, { voice: (speaker || "af_heart") as never });
    return { audio: a.audio as Float32Array, sampleRate: a.sampling_rate as number };
  };
}

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data;
  if (m.type === "load") {
    try {
      loading = VOICES[m.voice].engine === "piper" ? loadPiper(m.base, m.voice) : loadKokoro(m.voice);
      await loading;
      // speed check: how long does one sentence take compared to its length?
      // The first run warms up (graphics chips compile their programs then), so time the second.
      await synth!("Warming up.");
      const t = performance.now();
      const { audio, sampleRate } = await synth!("This is a quick check of how fast this voice runs here.");
      const rtf = (performance.now() - t) / 1000 / (audio.length / sampleRate);
      post({ type: "ready", voice: m.voice, rtf, threads: self.crossOriginIsolated });
    } catch (err) {
      post({ type: "error", message: (err as Error).message || String(err) });
    }
  } else if (m.type === "synth") {
    chain = chain.then(async () => {
      try {
        await loading;
        // a rest before the next sentence keeps the computer usable. Timers in a worker
        // aren't slowed down when the tab is in the background, unlike the page's own.
        if (m.restMs) await new Promise(r => setTimeout(r, m.restMs));
        const { audio, sampleRate } = await synth!(m.text, m.speaker);
        post({ type: "audio", id: m.id, audio, sampleRate }, [audio.buffer]);
      } catch (err) {
        post({ type: "synth-error", id: m.id, message: (err as Error).message || String(err) });
      }
    });
  }
};
