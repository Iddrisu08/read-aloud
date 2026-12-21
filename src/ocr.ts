// Text recognition (OCR) for scanned PDFs and photos of pages. It runs on the device with
// Tesseract.js (Apache 2.0); the engine and its English data (about 7 MB) come from this
// app's own site the first time, then stay cached.
import type { Doc } from "./db";
import { buildDoc, loadPdfJs, type Block } from "./extract";
import * as C from "./clean";

export interface OcrLine { text: string; conf: number; x0: number; y0: number; x1: number; y1: number }
export interface OcrPage { width: number; height: number; paragraphs: { lines: OcrLine[] }[] }

export interface OcrProgress { page: number; pages: number; secondsLeft?: number }

type TWorker = import("tesseract.js").Worker;
let workerP: Promise<TWorker> | undefined;

function base() { return new URL("./ocr", document.baseURI).href; }

async function getWorker(): Promise<TWorker> {
  return (workerP ??= (async () => {
    const T = await import("tesseract.js");
    const w = await T.createWorker("eng", T.OEM.LSTM_ONLY, {
      workerPath: base() + "/worker.min.js", corePath: base(), langPath: base(), gzip: true, workerBlobURL: false,
    });
    // keep spaces between words as printed; treat the picture as a page of text
    await w.setParameters({ tessedit_pageseg_mode: T.PSM.AUTO, preserve_interword_spaces: "0" });
    return w;
  })().catch(e => { workerP = undefined; throw e; }));
}

/** Frees the engine's memory (about 100 MB) when nothing is being recognized. */
export async function releaseOcr() {
  const w = await workerP?.catch(() => undefined);
  workerP = undefined;
  await w?.terminate();
}

async function recognize(img: HTMLCanvasElement | ImageBitmap | Blob, width: number, height: number): Promise<OcrPage> {
  const w = await getWorker();
  const { data } = await w.recognize(img as HTMLCanvasElement, {}, { blocks: true, text: false });
  const paragraphs = (data.blocks || []).flatMap(b => b.paragraphs.map(p => ({
    lines: p.lines.map(l => ({ text: l.text.replace(/\s+/g, " ").trim(), conf: l.confidence, ...l.bbox })),
  })));
  return { width, height, paragraphs };
}

/** Scanned PDF: draws each page as a picture and reads it. */
export async function ocrPdf(data: ArrayBuffer, title: string, onProgress: (p: OcrProgress) => void, signal?: AbortSignal) {
  const pdfjs = await loadPdfJs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const pages: OcrPage[] = [];
  const started = performance.now();
  let stopped = false;
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      if (signal?.aborted) { stopped = true; break; }
      onProgress({ page: p, pages: pdf.numPages, secondsLeft: p > 1 ? Math.round(((performance.now() - started) / (p - 1)) * (pdf.numPages - p + 1) / 1000) : undefined });
      const page = await pdf.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      // about 300 dots per inch for a normal page, which is what the recognizer likes
      const vp = page.getViewport({ scale: Math.min(4, 1800 / vp1.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas } as never).promise;
      pages.push(await recognize(canvas, canvas.width, canvas.height));
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }
  return { doc: buildDoc(stopped ? `${title} (pages 1 to ${pages.length})` : title, "scan", ocrPagesToBlocks(pages)), pages: pages.length, stopped };
}

/** Photos of pages, in the order picked. Large photos are scaled down and turned upright first. */
export async function ocrImages(files: File[], title: string, onProgress: (p: OcrProgress) => void, signal?: AbortSignal) {
  const pages: OcrPage[] = [];
  const started = performance.now();
  for (let i = 0; i < files.length; i++) {
    if (signal?.aborted) break;
    onProgress({ page: i + 1, pages: files.length, secondsLeft: i ? Math.round(((performance.now() - started) / i) * (files.length - i) / 1000) : undefined });
    const canvas = await photoToCanvas(files[i]);
    pages.push(await recognize(canvas, canvas.width, canvas.height));
    canvas.width = canvas.height = 0;
  }
  return { doc: buildDoc(title, "photo", ocrPagesToBlocks(pages)), pages: pages.length };
}

async function photoToCanvas(file: File): Promise<HTMLCanvasElement> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new Error(`${file.name} couldn't be opened as a picture. Try a JPEG or PNG.`); }
  const scale = Math.min(1, 2600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  // grey, with stretched contrast: helps with shadows and yellowed paper
  ctx.filter = "grayscale(1) contrast(1.25)";
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas;
}

/**
 * Recognized pages -> paragraphs and headings, with the same clean-up as PDFs:
 * page numbers and running headers dropped, words broken across lines rejoined,
 * footnotes moved to the end, and paragraphs that continue onto the next page joined.
 */
export function ocrPagesToBlocks(pages: OcrPage[]): Block[] {
  type L = { page: number; y: number; h: number; text: string; para: number; conf: number };
  const lines: L[] = [];
  let para = 0;
  pages.forEach((pg, pi) => {
    // the same scale for every page, so header positions line up
    const k = 1000 / pg.height;
    for (const p of pg.paragraphs) {
      para++;
      for (const l of p.lines) {
        if (!l.text || !looksLikeText(l)) continue;
        lines.push({ page: pi + 1, y: 1000 - l.y0 * k, h: (l.y1 - l.y0) * k, text: l.text, para, conf: l.conf });
      }
    }
  });
  const kept = C.dropRunningHeaders(dropHeaderLines(lines), 1000);
  const heights = kept.map(l => l.h).sort((a, b) => a - b);
  const body = heights[Math.floor(heights.length / 2)] || 10;

  const blocks: Block[] = [], notes: string[] = [];
  let cur: string[] = [], curPara = -1, curPage = 0;
  const flush = () => { if (cur.length) blocks.push({ text: C.joinLines(cur) }); cur = []; };
  const byPara = new Map<number, L[]>();
  for (const l of kept) byPara.set(l.para, [...(byPara.get(l.para) || []), l]);
  for (const [pid, ls] of byPara) {
    const avgH = ls.reduce((n, l) => n + l.h, 0) / ls.length;
    const text = ls.map(l => l.text);
    // a short paragraph in bigger letters is a heading
    if (ls.length <= 2 && avgH > body * 1.35 && text.join(" ").length < 100) {
      flush(); blocks.push({ text: C.joinLines(text), heading: true }); curPage = ls[0].page; continue;
    }
    // small text that starts with a note marker, near the bottom of the page
    if (avgH < body * 0.85 && ls[0].y < 250 && /^[\u00b9\u00b2\u00b3\u2070-\u2079\d*†‡]/.test(text[0])) { notes.push(C.joinLines(text)); continue; }
    // a paragraph cut by the page break carries on: no full stop before, small letter after
    const continues = cur.length && ls[0].page !== curPage && !/[.!?:"”)]$/.test(cur[cur.length - 1]) && /^[a-z(“"‘']/.test(text[0]);
    if (!continues) flush();
    cur.push(...text); curPara = pid; curPage = ls[ls.length - 1].page;
  }
  flush();
  void curPara;
  if (notes.length) blocks.push({ text: "Notes", heading: true }, ...notes.map(t => ({ text: t.replace(/^[\u00b9\u00b2\u00b3\u2070-\u2079\d*†‡.]+\s*/, "") })));
  return blocks;
}

/**
 * A running header on a single page: a short line at the very top or bottom that carries the
 * page number ("THE LONG ROAD NORTH 83"), or sits level with a line that is only a page number.
 */
function dropHeaderLines<T extends { page: number; y: number; text: string }>(lines: T[]): T[] {
  const edge = (l: T) => l.y > 930 || l.y < 70;
  const num = (l: T) => /^\d{1,4}$/.test(l.text);
  const numbers = lines.filter(l => edge(l) && num(l));
  return lines.filter(l => {
    if (!edge(l) || l.text.length > 70) return true;
    if (/^\d{1,4}\s+\S.*\D$|^\D.*\S\s+\d{1,4}$/.test(l.text) && l.text === l.text.toUpperCase()) return false;
    return !numbers.some(n => n !== l && n.page === l.page && Math.abs(n.y - l.y) < 15);
  });
}

/** Drops noise the recognizer reads off pictures, rules and page edges. */
function looksLikeText(l: OcrLine): boolean {
  const letters = (l.text.match(/[A-Za-z\u00c0-\u024f]/g) || []).length;
  if (l.conf < 45) return false;
  if (letters < 2 && !/^\d{1,4}$/.test(l.text)) return false;
  return letters / l.text.replace(/\s/g, "").length > 0.5 || /^\d{1,4}$/.test(l.text);
}

export type OcrDoc = Omit<Doc, "id" | "addedAt">;
