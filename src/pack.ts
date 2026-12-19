// Audio packs: a computer voices a chapter (or a whole book) once, saves it as one file,
// and a phone plays that file. This is how the Best voice reaches phones that can't run it.
//
// A pack is a .zip with:
//   pack.json  - title, text (sentences, paragraphs, chapters) and when each sentence starts
//   audio.mp3  - the whole recording, 64 kbps mono (about 0.5 MB a minute)
import type { Doc } from "./db";
import { VOICES, type VoiceId } from "./tts/catalog";

export interface PackInfo { voice: string; times: number[]; duration: number }
export interface PackFile {
  app: "read-aloud-pack";
  version: 1;
  title: string;
  voice: string;
  sentences: string[];
  paragraphs: number[];
  chapters: Doc["chapters"];
  times: number[];
  duration: number;
}

export type Synth = (text: string, restMs: number) => Promise<{ audio: Float32Array; sampleRate: number }>;

export interface MakeOptions {
  doc: Doc;
  from: number;
  to: number; // exclusive
  voice: VoiceId;
  synth: Synth;
  spoken: (i: number) => string;
  onProgress: (done: number, total: number, secondsLeft: number) => void;
  signal: AbortSignal;
  /** Rest between sentences, as a share of the time each one took (keeps the computer usable). */
  restFactor: number;
}

export async function makePack(o: MakeOptions): Promise<Blob> {
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const total = o.to - o.from;
  let enc: InstanceType<typeof Mp3Encoder> | undefined;
  let sampleRate = 24000;
  const chunks: Uint8Array[] = [];
  const times: number[] = [];
  let seconds = 0, started = performance.now();
  const paraSet = new Set(o.doc.paragraphs);
  let lastTook = 0;

  for (let i = o.from; i < o.to; i++) {
    if (o.signal.aborted) throw new DOMException("Stopped", "AbortError");
    const rest = Math.round(lastTook * o.restFactor);
    const t = performance.now();
    const { audio, sampleRate: sr } = await o.synth(o.spoken(i), rest);
    lastTook = performance.now() - t - rest;
    if (!enc) { sampleRate = sr; enc = new Mp3Encoder(1, sr, 64); }
    times.push(seconds);
    const pause = Math.round(sr * (paraSet.has(i + 1) ? 0.55 : 0.25));
    const pcm = new Int16Array(audio.length + pause);
    for (let k = 0; k < audio.length; k++) { const s = Math.max(-1, Math.min(1, audio[k])); pcm[k] = s < 0 ? s * 0x8000 : s * 0x7fff; }
    // lame takes blocks of 1152 samples
    for (let k = 0; k < pcm.length; k += 1152) { const out = enc.encodeBuffer(pcm.subarray(k, k + 1152)); if (out.length) chunks.push(out); }
    seconds += pcm.length / sr;
    const done = i - o.from + 1;
    const perSentence = (performance.now() - started) / done;
    o.onProgress(done, total, Math.round((total - done) * perSentence / 1000));
  }
  const tail = enc?.flush();
  if (tail?.length) chunks.push(tail);

  // chapters and paragraphs re-numbered from the start of the pack
  const pack: PackFile = {
    app: "read-aloud-pack", version: 1,
    title: packTitle(o.doc, o.from, o.to),
    voice: VOICES[o.voice].label,
    sentences: o.doc.sentences.slice(o.from, o.to),
    paragraphs: o.doc.paragraphs.filter(p => p >= o.from && p < o.to).map(p => p - o.from),
    chapters: o.doc.chapters.filter(c => c.index >= o.from && c.index < o.to).map(c => ({ ...c, index: c.index - o.from })),
    times, duration: seconds,
  };
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("pack.json", JSON.stringify(pack));
  const mp3 = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0; for (const c of chunks) { mp3.set(c, at); at += c.length; }
  zip.file("audio.mp3", mp3);
  // stored, not compressed: MP3 doesn't shrink and this keeps it quick
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
  return new Blob([bytes as BlobPart], { type: "application/zip" });
}

export function packTitle(doc: Doc, from: number, to: number): string {
  if (from === 0 && to >= doc.sentences.length) return doc.title;
  const ch = [...doc.chapters].reverse().find(c => c.index <= from);
  return ch ? `${doc.title}: ${ch.title}` : `${doc.title} (part)`;
}

/** The sentence range of the chapter that contains sentence i. */
export function chapterRange(doc: Doc, i: number): [number, number] {
  const starts = doc.chapters.map(c => c.index).filter(x => x <= i);
  const from = starts.length ? Math.max(...starts) : 0;
  const next = doc.chapters.map(c => c.index).filter(x => x > from);
  return [from, next.length ? Math.min(...next) : doc.sentences.length];
}

/** Reads a pack file. Returns undefined if the zip isn't a pack. */
export async function readPack(data: ArrayBuffer): Promise<{ doc: Omit<Doc, "id" | "addedAt">; audio: Blob } | undefined> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const meta = zip.file("pack.json"), audio = zip.file("audio.mp3");
  if (!meta || !audio) return undefined;
  const p = JSON.parse(await meta.async("string")) as PackFile;
  if (p.app !== "read-aloud-pack" || !Array.isArray(p.sentences) || p.times?.length !== p.sentences.length)
    throw new Error("This audio pack is damaged or from a newer version of the app.");
  const blob = new Blob([await audio.async("arraybuffer")], { type: "audio/mpeg" });
  return {
    doc: { title: p.title, kind: "pack", sentences: p.sentences, paragraphs: p.paragraphs, chapters: p.chapters,
      pack: { voice: p.voice, times: p.times, duration: p.duration } },
    audio: blob,
  };
}

/** Which sentence is playing at time t (seconds). */
export function sentenceAt(times: number[], t: number): number {
  let lo = 0, hi = times.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (times[mid] <= t + 0.01) lo = mid; else hi = mid - 1; }
  return lo;
}
