// Optional browser test. Needs: npm i -D playwright @sparticuz/chromium, a local copy of the Piper voice,
// and the app running with `npm run build && npm run preview`. Run: PIPER_DIR=... MINARGS=1 node tests/e2e/run.mjs
// End-to-end check of the built app in real Chromium (phone-sized screen).
// Hugging Face is blocked from this sandbox, so voice downloads are served from local copies of the same files.
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import fs from "fs";

const URL_ = process.argv[2] || "http://localhost:4173/";
const OUT = "test-results/"; fs.mkdirSync(OUT, { recursive: true });
const M = process.env.PIPER_DIR || "./piper-lessac/"; // folder with en_US-lessac-medium.onnx and .onnx.json
const log = [];
const ok = (name, cond, extra = "") => { log.push(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`); };

const b = await pw.launch({ executablePath: await chromium.executablePath(), headless: true,
  args: (process.env.MINARGS ? ["--no-sandbox", "--no-zygote", "--use-fake-ui-for-media-stream"] : chromium.args).concat(["--autoplay-policy=no-user-gesture-required"]) });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await ctx.route(/huggingface\.co\/rhasspy\/piper-voices\/.*lessac-medium\.onnx$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx"), headers: { "access-control-allow-origin": "*", "content-type": "application/octet-stream" } }));
await ctx.route(/huggingface\.co\/rhasspy\/piper-voices\/.*lessac-medium\.onnx\.json$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx.json"), headers: { "access-control-allow-origin": "*", "content-type": "application/json" } }));
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
page.on("dialog", d => d.accept());

await page.goto(URL_);
ok("page loads", await page.isVisible("text=Add a book, PDF or photo"));
ok("cross-origin isolated (multi-core voices)", await page.evaluate(() => self.crossOriginIsolated));
await page.screenshot({ path: OUT + "1-library-empty.png" });

// EPUB import opens the reader
await page.setInputFiles("#fileInput", "tests/fixtures/clean_book.epub");
await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
const sentences = await page.$$eval(".s", els => els.length);
ok("EPUB imports and shows sentences", sentences > 5, `(${sentences} sentences)`);
ok("EPUB title", (await page.textContent("#title")) === "The Long Road North");
ok("chapters button shown", await page.isVisible("#tocBtn"));
ok("footnote not in text", !(await page.textContent("#text")).includes("Colonial records"));

// choose the natural voice (download is served locally) and play
await page.selectOption("#voiceSel", "piper-lessac");
const t0 = Date.now();
await page.click("#playBtn");
await page.waitForFunction(() => document.querySelector("audio")?.src.startsWith("blob:") && !document.querySelector("audio").paused && document.querySelector("audio").currentTime > 0.2, null, { timeout: 120000 });
const firstAudio = (Date.now() - t0) / 1000;
ok("starts from the first sentence", (await page.$eval(".s.on", e => e.dataset.i)) === "0");
ok("natural voice plays", true, `(first audio after ${firstAudio.toFixed(1)} s incl. model load from local route)`);
await page.waitForFunction(() => document.querySelector(".s.on")?.dataset.i === "1", null, { timeout: 60000 });
ok("highlight moves to next sentence", true);
await page.screenshot({ path: OUT + "2-reader-playing.png" });
const status = await page.textContent("#status");
await page.click("#playBtn"); // pause
const at = await page.$eval(".s.on", e => Number(e.dataset.i));

// speed and jump by tapping a sentence
await page.selectOption("#speedSel", "1.5");
ok("speed applied", await page.evaluate(() => document.querySelector("audio").playbackRate === 1.5));
await page.click('.s[data-i="5"]');
ok("tap a sentence jumps there", (await page.$eval(".s.on", e => e.dataset.i)) === "5");
await page.waitForTimeout(800);

// resume: reload, open the book again, same place
await page.reload();
await page.waitForSelector(".doc");
const meta = await page.textContent(".doc-meta");
await page.click(".doc");
await page.waitForSelector(".s.on");
ok("resumes where you stopped", (await page.$eval(".s.on", e => e.dataset.i)) === "5", `(library shows "${meta}")`);
await page.goBack();

// PDF import
await page.waitForSelector("#library:not([hidden])");
await page.setInputFiles("#fileInput", "tests/fixtures/two_column_paper.pdf");
await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
const pdfText = await page.textContent("#text");
ok("PDF: running header removed", !pdfText.includes("Journal of Listening Studies"));
ok("PDF: hyphenated word rejoined", pdfText.includes("hyphenated across"));
ok("PDF: table read as sentences", pdfText.includes("Scanned book: errors per page 11.2"));
ok("PDF: footnote moved to Notes at end", pdfText.includes("Hyphenation is used by typesetters"));
await page.screenshot({ path: OUT + "3-pdf.png" });
await page.goBack();

// scanned PDF is read with text recognition (more in phase2.mjs)
await page.waitForSelector("#library:not([hidden])");
await page.setInputFiles("#fileInput", "tests/fixtures/scanned_book.pdf");
await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 120000 });
ok("scanned PDF read with text recognition", (await page.textContent("#text")).includes("Kumasi"));
await page.goBack();
await page.waitForSelector("#library:not([hidden])");
await page.screenshot({ path: OUT + "4-library.png" });

// offline: service worker caches the app
await page.waitForTimeout(1500);
await ctx.setOffline(true);
await page.reload();
ok("app opens offline after first visit", await page.isVisible("text=Add a book, PDF or photo"));
await ctx.setOffline(false);

console.log(log.join("\n"));
console.log("status while playing:", status, "| paused at sentence", at);
console.log("errors:", errors.length ? errors.slice(0, 5) : "none");
await b.close();
