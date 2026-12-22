// Audio packs, end to end: a "computer" makes a pack with the Natural voice, then a "phone"
// opens the file and plays it with highlighting. Same setup as run.mjs.
// Run: PIPER_DIR=... MINARGS=1 node tests/e2e/pack.mjs [url]
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import fs from "fs";

const URL_ = process.argv[2] || "http://localhost:4173/";
const OUT = "test-results/"; fs.mkdirSync(OUT, { recursive: true });
const M = process.env.PIPER_DIR || "./piper-lessac/";
const log = [];
const ok = (name, cond, extra = "") => log.push(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);

const b = await pw.launch({ executablePath: await chromium.executablePath(), headless: true,
  args: (process.env.MINARGS ? ["--no-sandbox", "--no-zygote"] : chromium.args).concat(["--autoplay-policy=no-user-gesture-required"]) });
const route = async ctx => {
  await ctx.route(/huggingface\.co\/rhasspy\/piper-voices\/.*lessac-medium\.onnx$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx"), headers: { "access-control-allow-origin": "*", "content-type": "application/octet-stream" } }));
  await ctx.route(/huggingface\.co\/rhasspy\/piper-voices\/.*lessac-medium\.onnx\.json$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx.json"), headers: { "access-control-allow-origin": "*", "content-type": "application/json" } }));
};
const errors = [];
const watch = p => { p.on("pageerror", e => errors.push(e.message)); p.on("console", m => { if (m.type() === "error") errors.push(m.text()); }); p.on("dialog", d => d.accept()); };

// ---- computer: make the pack ----
const mac = await b.newContext({ viewport: { width: 1200, height: 800 }, acceptDownloads: true });
await route(mac);
const pc = await mac.newPage(); watch(pc);
await pc.goto(URL_);
await pc.setInputFiles("#fileInput", "tests/fixtures/clean_book.epub");
await pc.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
ok("save-as-audio button shown in reader", await pc.isVisible("#packBtn"));
await pc.click("#packBtn");
ok("asks for a neural voice first", (await pc.textContent("#packEstimate")).includes("Pick the Natural or Best voice"));
ok("make button disabled without a voice", await pc.isDisabled("#packGo"));
await pc.click("#packCancel");
await pc.selectOption("#voiceSel", "piper-lessac");
await pc.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Getting"), null, { timeout: 20000 });
await pc.waitForFunction(() => document.querySelector("#status").textContent === "", null, { timeout: 120000 });
await pc.click("#packBtn");
const est = await pc.textContent("#packEstimate");
ok("estimate shown", /min of audio/.test(est), `("${est}")`);
const chLabel = await pc.textContent("#packChapterLabel");
const t0 = Date.now();
await pc.click("#packGo");
await pc.waitForSelector("#packDone:not([hidden])", { timeout: 300000 });
const doneText = await pc.textContent("#packDoneText");
ok("pack made", /Ready: .*\.readaloud\.zip/.test(doneText), `(${chLabel}; ${doneText}; ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
await pc.screenshot({ path: OUT + "pack-1-made.png" });
const [dl] = await Promise.all([pc.waitForEvent("download"), pc.click("#packDownload")]);
const file = OUT + dl.suggestedFilename();
await dl.saveAs(file);
ok("download saved", fs.statSync(file).size > 20000, `(${dl.suggestedFilename()}, ${(fs.statSync(file).size / 1e6).toFixed(2)} MB)`);
await mac.close();

// ---- phone: open and play it ----
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1" });
const pp = await phone.newPage(); watch(pp);
await pp.goto(URL_);
await pp.setInputFiles("#fileInput", file);
await pp.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
ok("phone opens the pack", true, `(title "${await pp.textContent("#title")}")`);
ok("voice picker hidden for a pack", await pp.isHidden("#voiceSel"));
ok("no save button for a pack", await pp.isHidden("#packBtn"));
ok("says which voice made it", (await pp.textContent("#status")).includes("Recorded with"));
await pp.click("#playBtn");
await pp.waitForFunction(() => { const a = document.querySelector("audio"); return a.dataset.kind === "pack" && !a.paused && a.currentTime > 0.2; }, null, { timeout: 20000 });
ok("plays one recording", true);
await pp.waitForFunction(() => document.querySelector(".s.on")?.dataset.i === "1", null, { timeout: 30000 });
ok("highlight follows the recording", true);
await pp.click('.s[data-i="4"]');
await pp.waitForTimeout(500);
const afterTap = await pp.evaluate(() => ({ i: document.querySelector(".s.on")?.dataset.i, t: document.querySelector("audio").currentTime }));
ok("tap a sentence seeks there", afterTap.i === "4" && afterTap.t > 1, JSON.stringify(afterTap));
await pp.click("#backBtn");
const afterBack = await pp.evaluate(() => document.querySelector("audio").currentTime);
ok("back 30 s seeks back", afterBack < afterTap.t, `(${afterBack.toFixed(1)} s)`);
await pp.selectOption("#speedSel", "1.5");
ok("speed applies", await pp.evaluate(() => document.querySelector("audio").playbackRate === 1.5));
await pp.click('.s[data-i="6"]');
await pp.waitForTimeout(300);
await pp.screenshot({ path: OUT + "pack-2-phone.png" });
await pp.click("#playBtn");
await pp.waitForTimeout(600);
const where = await pp.$eval(".s.on", e => e.dataset.i);
await pp.reload();
await pp.waitForSelector(".doc");
const meta = await pp.textContent(".doc-meta");
ok("library lists it as audio", meta.startsWith("Audio"), `("${meta}")`);
await pp.click(".doc");
await pp.waitForSelector(".s.on");
ok("resumes where you stopped", (await pp.$eval(".s.on", e => e.dataset.i)) === where);
await pp.click("#playBtn");
await pp.waitForFunction(() => !document.querySelector("audio").paused, null, { timeout: 10000 });
const resumeT = await pp.evaluate(() => document.querySelector("audio").currentTime);
ok("plays from that place after reopening", resumeT > 0.5, `(${resumeT.toFixed(1)} s)`);
// a zip that isn't a pack is refused politely
await pp.goBack();
await pp.waitForSelector("#library:not([hidden])");
await pp.setInputFiles("#fileInput", "tests/fixtures/clean_book.epub".replace("clean_book.epub", "not-a-pack.zip"));
await pp.waitForFunction(() => document.querySelector("#libStatus").textContent.includes("isn't an audio pack"), null, { timeout: 10000 });
ok("rejects a zip that isn't a pack", true);

ok("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(log.join("\n"));
await b.close();
process.exit(log.some(l => l.startsWith("FAIL")) ? 1 : 0);
