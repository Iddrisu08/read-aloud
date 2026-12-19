// Text cleaning: turn page text into something that sounds right read aloud.
// Pure functions with no DOM, so they run the same in the browser and in tests.

export interface PdfItem { str: string; x: number; y: number; w: number; h: number; page: number }
export interface Line { page: number; y: number; x: number; x2: number; h: number; parts: PdfItem[]; text: string }

// ---------- PDF layout: positioned text -> lines in reading order ----------

/** Groups text fragments that share a baseline and a column into lines. */
export function groupLines(items: PdfItem[]): Line[] {
  const lines: Line[] = [];
  for (const it of items.filter(i => i.str.trim())) {
    let L = lines.find(l => l.page === it.page && Math.abs(l.y - it.y) < it.h * 0.5 && it.x < l.x2 + 8 && it.x + it.w > l.x - 8);
    if (!L) { L = { page: it.page, y: it.y, x: it.x, x2: it.x + it.w, h: it.h, parts: [], text: "" }; lines.push(L); }
    L.parts.push(it);
    L.x = Math.min(L.x, it.x); L.x2 = Math.max(L.x2, it.x + it.w); L.h = Math.max(L.h, it.h);
  }
  for (const L of lines) L.text = L.parts.sort((a, b) => a.x - b.x).map(p => p.str).join(" ").replace(/\s+/g, " ").trim();
  return lines;
}

/** Table rows: three or more separate cells on one baseline, spread across the page. */
export function pullTables(items: PdfItem[], pageWidth: number): { tables: string[][][]; rest: PdfItem[] } {
  const rows = new Map<string, PdfItem[]>();
  for (const it of items.filter(i => i.str.trim())) {
    const k = it.page + ":" + Math.round(it.y);
    if (!rows.has(k)) rows.set(k, []);
    rows.get(k)!.push(it);
  }
  const found: { page: number; y: number; cells: string[] }[] = [];
  const used = new Set<PdfItem>();
  for (const r of rows.values()) {
    r.sort((a, b) => a.x - b.x);
    const gaps = r.slice(1).map((it, i) => it.x - (r[i].x + r[i].w));
    if (r.length >= 3 && gaps.every(g => g > 15) && r[r.length - 1].x - r[0].x > pageWidth * 0.4) {
      found.push({ page: r[0].page, y: r[0].y, cells: r.map(i => i.str.trim()) });
      r.forEach(i => used.add(i));
    }
  }
  found.sort((a, b) => a.page - b.page || b.y - a.y);
  // consecutive rows on a page with the same cell count form one table
  const tables: string[][][] = [];
  let prev: (typeof found)[number] | undefined;
  for (const f of found) {
    if (prev && prev.page === f.page && prev.cells.length === f.cells.length && prev.y - f.y < 40) tables[tables.length - 1].push(f.cells);
    else tables.push([f.cells]);
    prev = f;
  }
  return { tables, rest: items.filter(i => !used.has(i)) };
}

/** Orders a page's lines: full-width titles, then the left column, then the right column. */
export function readingOrder(lines: Line[], pageWidth: number): Line[] {
  const out: Line[] = [];
  const pages = [...new Set(lines.map(l => l.page))].sort((a, b) => a - b);
  const byY = (a: Line, b: Line) => b.y - a.y;
  for (const p of pages) {
    const pl = lines.filter(l => l.page === p);
    const mid = pageWidth / 2;
    const spans = (l: Line) => l.x < mid - 5 && l.x2 > mid + 5;
    const crossing = pl.filter(spans).length;
    const twoCol = crossing < pl.length * 0.25 && pl.some(l => l.x > mid);
    if (!twoCol) { out.push(...pl.sort(byY)); continue; }
    const full = pl.filter(spans).sort(byY);
    const left = pl.filter(l => !spans(l) && l.x2 <= mid + 5).sort(byY);
    const right = pl.filter(l => !spans(l) && l.x >= mid - 5).sort(byY);
    const colTop = Math.max(0, ...left.map(x => x.y), ...right.map(x => x.y));
    out.push(...full.filter(l => l.y > colTop), ...left, ...right, ...full.filter(l => l.y <= colTop));
  }
  return out;
}

/** Drops running headers/footers (repeated near page edges) and bare page numbers. */
export function dropRunningHeaders<T extends { page: number; y: number; text: string }>(lines: T[], pageHeight: number): T[] {
  const pages = new Set(lines.map(l => l.page)).size;
  const key = (t: string) => t.replace(/\d+/g, "#").toLowerCase();
  const edge = (l: T) => l.y > pageHeight * 0.9 || l.y < pageHeight * 0.1;
  const counts: Record<string, number> = {};
  for (const l of lines) if (edge(l)) counts[key(l.text)] = (counts[key(l.text)] || 0) + 1;
  return lines.filter(l => {
    if (!edge(l)) return true;
    if (/^\s*(page\s*)?\d{1,4}\s*$/i.test(l.text)) return false;
    return !(pages > 1 && counts[key(l.text)] >= Math.ceil(pages * 0.6));
  });
}

/** Footnotes: noticeably smaller text that starts with a note marker. */
export function splitFootnotes(lines: Line[], bodySize: number): { body: Line[]; notes: Line[] } {
  const body: Line[] = [], notes: Line[] = [];
  for (const l of lines) (l.h < bodySize * 0.88 && /^[\u00b9\u00b2\u00b3\u2070-\u2079\d*†‡]/.test(l.text) ? notes : body).push(l);
  return { body, notes };
}

/** The most common text height on the pages, used as "body text" size. */
export function bodyTextSize(lines: Line[]): number {
  const c = new Map<number, number>();
  for (const l of lines) { const k = Math.round(l.h * 2) / 2; c.set(k, (c.get(k) || 0) + l.text.length); }
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

// ---------- text-level cleaning ----------

/** Joins lines into flowing text, re-joining words hyphenated across a line break. */
export function joinLines(lineTexts: string[]): string {
  let s = "";
  for (const t of lineTexts) {
    if (/[A-Za-z]-$/.test(s) && /^[a-z]/.test(t)) s = s.slice(0, -1) + t;
    else s += (s ? " " : "") + t;
  }
  return s.replace(/\s+/g, " ").trim();
}

const ABBR: [RegExp, string][] = [
  [/\bDr\.(?=\s+[A-Z])/g, "Doctor"], [/\bProf\.(?=\s+[A-Z])/g, "Professor"], [/\bMrs\.(?=\s)/g, "Missus"],
  [/\bMr\.(?=\s)/g, "Mister"], [/\bMs\.(?=\s)/g, "Mizz"], [/\bSt\.(?=\s+[A-Z])/g, "Saint"],
  [/\bFig\.\s*(\d+)/g, "Figure $1"], [/\bVol\.\s*(\d+)/g, "Volume $1"], [/\bNo\.\s*(\d+)/g, "Number $1"],
  [/\be\.g\.,?/g, "for example,"], [/\bi\.e\.,?/g, "that is,"], [/\betc\./g, "et cetera."], [/\bvs\.?(?=\s)/g, "versus"],
  [/\bAve\.(?=\s|$)/g, "Avenue"], [/\bOct\.(?=\s)/g, "October"],
];
const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function romanToInt(r: string): number {
  let n = 0;
  for (let i = 0; i < r.length; i++) { const a = ROMAN[r[i]], b = ROMAN[r[i + 1]] || 0; n += a < b ? -a : a; }
  return n;
}
function ordinal(n: number): string {
  return ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][n] || `${n}th`;
}

export interface NormalizeOptions { citations?: "skip" | "keep" }

/** Cleaning that also suits the on-screen text: citations and note markers out, Roman numerals in headings. */
export function cleanForDisplay(text: string, opts: NormalizeOptions = {}): string {
  let s = text;
  if ((opts.citations ?? "skip") === "skip") {
    s = s.replace(/\s?\[\d+(?:[,–-]\s?\d+)*\]/g, "");
    s = s.replace(/\s?\((?:[A-Z][A-Za-z-]+(?: et al\.| and [A-Z][a-z]+)?,? \d{4}[a-z]?(?:; )?)+\)/g, "");
    s = s.replace(/([\w.,;:!?"”)])[\u00b9\u00b2\u00b3\u2070-\u2079]+/g, "$1");
  }
  s = s.replace(/\b(Chapter|Part|Book|Volume|Section|Act)\s+([IVXLCDM]{1,7})\b/gi,
    (_m, w: string, r: string) => `${w[0].toUpperCase()}${w.slice(1).toLowerCase()} ${romanToInt(r.toUpperCase())}`);
  return s.replace(/\s+([,.;:])/g, "$1").replace(/\s+/g, " ").trim();
}

/** Rewrites things a voice would read badly: citations, Roman numerals, abbreviations, money shorthand. */
export function normalizeForSpeech(text: string, opts: NormalizeOptions = {}): string {
  const { citations = "skip" } = opts;
  let s = text;
  if (citations === "skip") {
    s = s.replace(/\s?\[\d+(?:[,–-]\s?\d+)*\]/g, "");
    s = s.replace(/\s?\((?:[A-Z][A-Za-z-]+(?: et al\.| and [A-Z][a-z]+)?,? \d{4}[a-z]?(?:; )?)+\)/g, "");
    s = s.replace(/([\w.,;:!?"”)])[\u00b9\u00b2\u00b3\u2070-\u2079]+/g, "$1");
  }
  s = s.replace(/\b(Chapter|Part|Book|Volume|Section|Act)\s+([IVXLCDM]{1,7})\b/gi,
    (_m, w: string, r: string) => `${w[0].toUpperCase()}${w.slice(1).toLowerCase()} ${romanToInt(r.toUpperCase())}`);
  s = s.replace(/\b([A-Z][a-z]+ (?:the )?)([IVX]{2,4})\b/g, (_m, name: string, r: string) => `${name.replace(/the $/, "")}the ${ordinal(romanToInt(r))}`);
  for (const [re, rep] of ABBR) s = s.replace(re, rep);
  s = s.replace(/\$(\d+(?:\.\d+)?)\s?([MBK])\b/g, (_m, n: string, u: "M" | "B" | "K") => `${n} ${{ M: "million", B: "billion", K: "thousand" }[u]} dollars`);
  s = s.replace(/(\d)\s?(a\.m\.|p\.m\.)/gi, (_m, d: string, ap: string) => `${d} ${ap[0].toUpperCase()} M`);
  s = s.replace(/ \u00b7 /g, ", ");
  s = s.replace(/[\u1d62\u2c7c\u2080-\u2089]/g, c => " " + ({ "\u1d62": "i", "\u2c7c": "j" }[c] ?? String(c.charCodeAt(0) - 0x2080)));
  s = s.replace(/\s+([,.;:])/g, "$1").replace(/\s+/g, " ").trim();
  return s;
}

/** A table becomes one sentence per row, using the header row as labels. */
export function tableToSentences(rows: string[][]): string {
  if (rows.length < 2) return rows.map(r => r.join(", ")).join(". ");
  const [head, ...body] = rows;
  return body.map(r => `${r[0]}: ` + r.slice(1).map((c, i) => `${(head[i + 1] || "").toLowerCase()} ${c}`.trim()).join(", ") + ".").join(" ");
}

/** Lines that are mostly math symbols are not read raw. */
export function isMathLine(t: string): boolean {
  const sym = (t.match(/[=∑∫√±≤≥≈∞πσμλΔ∂∏^_{}\\]|[\u1d62-\u1d6a]/g) || []).length;
  return sym >= 2 && sym / t.replace(/\s/g, "").length > 0.08;
}

const NO_BREAK = /\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|Fig|Vol|No|e\.g|i\.e|U\.S|[A-Z])\.$/;

/** Splits text into sentences, the unit for speaking and highlighting. Long ones are split at commas. */
export function sentences(text: string, maxLen = 280): string[] {
  text = text.replace(/(\d)\.(\d)/g, "$1\u2024$2"); // keep decimals like 7.4 in one sentence
  // keep dotted abbreviations like a.m., p.m., e.g., i.e. and U.S. whole
  text = text.replace(/\b([A-Za-z])\.([A-Za-z])\.(?=\s+[a-z0-9]|[,;:)]|$)/g, "$1\u2024$2\u2024").replace(/\b([A-Za-z])\.([A-Za-z])\./g, "$1\u2024$2.");
  const rough = text.match(/[^.!?]+(?:[.!?]+["”’)\]]*|$)/g)?.map(s => s.trim()).filter(Boolean) ?? [];
  const merged: string[] = [];
  for (const s of rough) {
    const last = merged[merged.length - 1];
    if (last && (NO_BREAK.test(last) || /^[a-z0-9]/.test(s))) merged[merged.length - 1] = last + " " + s;
    else merged.push(s);
  }
  const out: string[] = [];
  const fix = (x: string) => x.replace(/\u2024/g, ".");
  for (const s0 of merged) {
    const s = fix(s0);
    if (s.length <= maxLen) { out.push(s); continue; }
    let cur = "";
    for (const part of s.split(/(?<=[,;:])\s+/)) {
      if (cur && (cur + " " + part).length > maxLen) { out.push(cur); cur = part; }
      else cur = cur ? cur + " " + part : part;
    }
    if (cur) out.push(cur);
  }
  return out;
}
