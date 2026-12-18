// Turns files into a Doc: clean sentences, paragraph starts and chapters.
import type { Doc, Chapter } from "./db";
import * as C from "./clean";

export interface Block { text: string; heading?: boolean }

/** Shared last step: blocks of text -> sentences, paragraphs and chapters. */
export function buildDoc(title: string, kind: Doc["kind"], blocks: Block[]): Omit<Doc, "id" | "addedAt"> {
  const sentences: string[] = [], paragraphs: number[] = [], chapters: Chapter[] = [];
  let lastWasHeading = false;
  for (const b of blocks) {
    const text = C.cleanForDisplay(b.text);
    if (!text) continue;
    if (b.heading) {
      // "Chapter 4" followed straight away by "The Long Road North" is one chapter
      const last = chapters[chapters.length - 1];
      if (lastWasHeading && last) last.title = `${last.title}: ${text}`.slice(0, 80);
      else chapters.push({ title: text.slice(0, 80), index: sentences.length });
    }
    lastWasHeading = !!b.heading;
    paragraphs.push(sentences.length);
    // a heading is read as its own sentence, with a full stop so the voice pauses
    const ss = b.heading ? [/[.!?]$/.test(text) ? text : text + "."] : C.sentences(text);
    sentences.push(...ss);
  }
  return { title, kind, sentences, paragraphs, chapters: dedupeChapters(chapters) };
}

function dedupeChapters(ch: Chapter[]): Chapter[] {
  return ch.filter((c, i) => i === 0 || c.index !== ch[i - 1].index);
}

// ---------------- plain text ----------------
export function extractText(title: string, text: string) {
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/).map(p => ({ text: C.joinLines(p.split("\n").map(s => s.trim())) }));
  return buildDoc(title, "text", blocks);
}

// ---------------- EPUB ----------------
type ParseHtml = (html: string, type: DOMParserSupportedType) => Document;
const defaultParse: ParseHtml = (h, t) => new DOMParser().parseFromString(h, t);

export async function extractEpub(data: ArrayBuffer, parse: ParseHtml = defaultParse) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const read = async (p: string) => {
    const f = zip.file(p) ?? zip.file(decodeURIComponent(p));
    if (!f) throw new Error(`Missing file in EPUB: ${p}`);
    return f.async("string");
  };
  const enc = zip.file("META-INF/encryption.xml");
  if (enc && !/(fonts?|obfuscation)/i.test(await enc.async("string")))
    throw new Error("This book is protected by DRM, so it can't be opened. DRM-free books work.");
  const container = await read("META-INF/container.xml");
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error("This EPUB has no package file.");
  const base = opfPath.replace(/[^/]*$/, "");
  const opf = parse(await read(opfPath), "application/xml");
  const title = opf.getElementsByTagName("dc:title")[0]?.textContent?.trim() || "Untitled book";
  const manifest = new Map<string, { href: string; props: string }>();
  for (const it of Array.from(opf.getElementsByTagName("item")))
    manifest.set(it.getAttribute("id")!, { href: it.getAttribute("href")!, props: it.getAttribute("properties") || "" });
  const spine = Array.from(opf.getElementsByTagName("itemref")).map(r => manifest.get(r.getAttribute("idref")!))
    .filter((m): m is { href: string; props: string } => !!m && !m.props.includes("nav"));

  const blocks: Block[] = [];
  for (const item of spine) {
    const html = await read(resolvePath(base, item.href));
    const doc = parse(html, "application/xhtml+xml");
    const body = doc.getElementsByTagName("body")[0] ?? doc.documentElement;
    blocks.push(...htmlBlocks(body));
  }
  return buildDoc(title, "epub", blocks);
}

function resolvePath(base: string, href: string): string {
  const parts = (base + href.split("#")[0]).split("/");
  const out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== "." && p !== "") out.push(p); }
  return out.join("/");
}

const SKIP = /^(script|style|nav|aside|figure|figcaption|img|svg|math|sup|rt|rp)$/i;
const BLOCK = /^(p|div|li|blockquote|h[1-6]|dd|dt|pre|section|article|td|th)$/i;

function isNote(el: Element): boolean {
  const t = `${el.getAttribute("epub:type") || ""} ${el.getAttribute("role") || ""}`;
  return /(noteref|footnote|endnote|rearnote|doc-noteref|doc-footnote|doc-endnote|pagebreak|doc-pagebreak)/.test(t);
}

/** Walks HTML and returns paragraphs and headings, skipping notes, figures and math. Tables become sentences. */
export function htmlBlocks(root: Element): Block[] {
  const blocks: Block[] = [];
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase().replace(/^.*:/, "");
      if (SKIP.test(tag) || isNote(child)) continue;
      if (tag === "table") {
        const rows = Array.from(child.getElementsByTagName("tr")).map(r =>
          Array.from(r.children).map(c => (c.textContent || "").replace(/\s+/g, " ").trim()));
        if (rows.length) blocks.push({ text: C.tableToSentences(rows) });
        continue;
      }
      const hasBlockChild = Array.from(child.children).some(c => BLOCK.test(c.tagName.replace(/^.*:/, "")) || c.tagName.toLowerCase() === "table");
      if (BLOCK.test(tag) && !hasBlockChild) {
        const text = textWithoutNotes(child).replace(/\s+/g, " ").trim();
        if (text) blocks.push({ text, heading: /^h[1-3]$/.test(tag) });
      } else walk(child);
    }
  };
  walk(root);
  return blocks;
}

function textWithoutNotes(el: Element): string {
  let s = "";
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) s += n.textContent;
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (SKIP.test(e.tagName.replace(/^.*:/, "")) || isNote(e)) continue;
      s += textWithoutNotes(e);
    }
  }
  return s;
}

// ---------------- PDF ----------------
type PdfJs = typeof import("pdfjs-dist");

export async function loadPdfJs(): Promise<PdfJs> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  return pdfjs;
}

export interface PdfResult { doc: Omit<Doc, "id" | "addedAt">; textPages: number; pages: number }

export async function extractPdf(data: ArrayBuffer, fallbackTitle: string, pdfjs?: PdfJs, onProgress?: (p: number) => void): Promise<PdfResult> {
  pdfjs ??= await loadPdfJs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const items: C.PdfItem[] = [];
  let W = 612, H = 792, textPages = 0;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 }); W = vp.width; H = vp.height;
    const tc = await page.getTextContent();
    let chars = 0;
    for (const raw of tc.items) {
      if (!("str" in raw)) continue;
      const i = raw as { str: string; transform: number[]; width: number; height: number };
      chars += i.str.trim().length;
      items.push({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: i.height || Math.abs(i.transform[3]), page: p });
    }
    if (chars > 40) textPages++;
    onProgress?.(p / pdf.numPages);
    page.cleanup();
  }
  const meta = await pdf.getMetadata().catch(() => null);
  const infoTitle = (meta?.info as { Title?: string } | undefined)?.Title?.trim();
  const title = infoTitle && infoTitle.length > 2 && !/^(untitled|microsoft word|document\d*)\b/i.test(infoTitle) ? infoTitle : fallbackTitle;

  const { tables, rest } = C.pullTables(items, W);
  let lines = C.groupLines(rest);
  lines = C.dropRunningHeaders(lines, H);
  const ordered = C.readingOrder(lines, W);
  const size = C.bodyTextSize(ordered);
  const { body, notes } = C.splitFootnotes(ordered, size);

  // Paragraphs: break on a big vertical gap, a new column/page, or a heading-sized line.
  const blocks: (Block & { page: number })[] = [];
  let cur: string[] = [], curPage = 0, prev: C.Line | undefined, tableAt = new Map<number, string[][][]>();
  for (const t of tables) { const pg = rowsPage(items, t); tableAt.set(pg, [...(tableAt.get(pg) || []), t]); }
  const flush = () => { if (cur.length) blocks.push({ text: C.joinLines(cur), page: curPage }); cur = []; };
  for (const l of body) {
    if (/^\(\d+\)$/.test(l.text)) continue;
    if (C.isMathLine(l.text)) { cur.push("(an equation)"); continue; }
    const heading = l.h > size * 1.25 && l.text.length < 120;
    const tableHere = tableAt.has(l.page) && /\btable\b/i.test(l.text);
    const gap = prev && prev.page === l.page && prev.y - l.y > Math.max(prev.h, l.h) * 1.7;
    const newCol = prev && (prev.page !== l.page || l.y > prev.y + 2);
    if (heading && !tableHere) { flush(); blocks.push({ text: l.text, heading: true, page: l.page }); prev = l; continue; }
    if (!prev || gap) flush();
    else if (newCol && /[.!?"”]$/.test(cur[cur.length - 1] || "")) flush();
    if (!cur.length) curPage = l.page;
    cur.push(l.text); prev = l;
    if (tableHere) {
      if (!/[.!?:]$/.test(cur[cur.length - 1] || "")) cur[cur.length - 1] += ".";
      flush();
      for (const t of tableAt.get(l.page)!) blocks.push({ text: C.tableToSentences(t), page: l.page });
      tableAt.delete(l.page);
    }
  }
  flush();
  for (const [pg, ts] of tableAt) for (const t of ts) blocks.push({ text: C.tableToSentences(t), page: pg });
  const noteTexts = [...new Set(notes.map(n => n.text))];
  if (noteTexts.length) blocks.push({ text: "Notes", heading: true, page: 9999 }, ...noteTexts.map(t => ({ text: t.replace(/^[\u00b9\u00b2\u00b3\u2070-\u2079\d*†‡.]+\s*/, ""), page: 9999 })));

  const doc = buildDoc(title, "pdf", blocks);
  // Prefer the PDF's own outline for chapters when it has one.
  const outline = await pdf.getOutline().catch(() => null);
  if (outline?.length) {
    const pageFirstSentence = await pageToSentence(blocks, doc);
    const chapters: Chapter[] = [];
    for (const o of outline) {
      try {
        const dest = typeof o.dest === "string" ? await pdf.getDestination(o.dest) : o.dest;
        if (!dest) continue;
        const pageIdx = await pdf.getPageIndex(dest[0] as never);
        const idx = pageFirstSentence.get(pageIdx + 1);
        if (idx !== undefined) chapters.push({ title: o.title, index: idx });
      } catch { /* skip broken outline entries */ }
    }
    if (chapters.length) doc.chapters = chapters.sort((a, b) => a.index - b.index);
  }
  await pdf.destroy();
  return { doc, textPages, pages: pdf.numPages };
}

function rowsPage(items: C.PdfItem[], rows: string[][]): number {
  return items.find(i => i.str.trim() === rows[0][0])?.page ?? 1;
}

async function pageToSentence(blocks: (Block & { page: number })[], doc: ReturnType<typeof buildDoc>): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  let bi = 0;
  for (const b of blocks) {
    if (!C.cleanForDisplay(b.text)) continue;
    const start = doc.paragraphs[bi++];
    if (start !== undefined && !map.has(b.page)) map.set(b.page, start);
  }
  return map;
}
