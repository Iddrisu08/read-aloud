import { test, expect } from "vitest";
import fs from "fs";
import { DOMParser } from "linkedom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractEpub, extractPdf, extractText, buildDoc } from "../src/extract";

const fx = (f: string) => { const b = fs.readFileSync(new URL("./fixtures/" + f, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const parse = (h: string, t: string) => new DOMParser().parseFromString(h, t as never) as unknown as Document;

test("EPUB: title, chapters, footnotes skipped, Roman numerals spoken", async () => {
  const d = await extractEpub(fx("clean_book.epub"), parse);
  expect(d.title).toBe("The Long Road North");
  expect(d.chapters.map(c => c.title)).toEqual(["Chapter 4: The Long Road North", "Chapter 5: Tamale"]);
  const all = d.sentences.join(" ");
  expect(all).toContain("Chapter 4.");
  expect(all).not.toContain("Colonial records");
  expect(all).toContain("finished in 1923. It did not look finished.");
});

test("PDF: two columns, headers, hyphens, table, footnotes", async () => {
  const { doc, textPages, pages } = await extractPdf(fx("two_column_paper.pdf"), "paper", pdfjs as never);
  expect(textPages).toBe(pages);
  const all = doc.sentences.join(" ");
  expect(all).not.toContain("Journal of Listening Studies");
  expect(all).not.toMatch(/Chapter 3, 4\d/);
  expect(all).toContain("split words that were hyphenated across a line break.");
  expect(all).toContain("62% said they would rather hear a report than read it on a phone screen.");
  expect(all).not.toContain("[12]");
  expect(all).toMatch(/Table 2\. Error rates by document type\. Research paper: errors per page 7\.4, fixed by cleaning 81%\./);
  expect(all).toContain("(an equation)");
  expect(doc.sentences.slice(-1)[0]).toContain("Hyphenation is used by typesetters");
});

test("PDF: scanned pages are detected", async () => {
  const r = await extractPdf(fx("scanned_book.pdf"), "scan", pdfjs as never);
  expect(r.textPages).toBe(0);
});

test("plain text: paragraphs and wrapped lines", () => {
  const d = extractText("t", "First line wraps-\nhere and ends.\n\nSecond paragraph. Two sentences.");
  expect(d.sentences).toEqual(["First line wrapshere and ends.", "Second paragraph.", "Two sentences."]);
  expect(d.paragraphs).toEqual([0, 1]);
});

test("headings become chapters and are read with a pause", () => {
  const d = buildDoc("x", "text", [{ text: "CHAPTER IX", heading: true }, { text: "Body text here." }]);
  expect(d.chapters).toEqual([{ title: "Chapter 9", index: 0 }]);
  expect(d.sentences[0]).toBe("Chapter 9.");
});
