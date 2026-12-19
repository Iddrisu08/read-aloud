// Optional: measures processor use while playing. Same setup as run.mjs; set PIPER_DIR.
// Measures how busy the browser is while Read Aloud plays a long text with the Natural voice.
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import fs from "fs";
import { execSync } from "child_process";

const URL_ = process.argv[2] || "http://localhost:4173/";
const M = process.env.PIPER_DIR || "./piper-lessac/";
const b = await pw.launch({ executablePath: await chromium.executablePath(), headless: true,
  args: ["--no-sandbox", "--no-zygote", "--autoplay-policy=no-user-gesture-required"] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.route(/lessac-medium\.onnx$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx"), headers: { "access-control-allow-origin": "*" } }));
await ctx.route(/lessac-medium\.onnx\.json$/, r => r.fulfill({ body: fs.readFileSync(M + "en_US-lessac-medium.onnx.json"), headers: { "access-control-allow-origin": "*" } }));
const page = await ctx.newPage();
page.on("dialog", d => d.accept());
await page.addInitScript(() => {
  window.__long = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ type: "longtask", buffered: true });
});
await page.goto(URL_);
const para = "The bus was crowded and hot, and the road was worse than anyone had said. By noon the driver had stopped twice to let the engine cool, and a goat had climbed onto the roof. Nobody seemed surprised. ";
await page.click("#pasteBtn");
await page.fill("#pasteTitle", "Long");
await page.fill("#pasteText", Array.from({ length: 40 }, () => para).join("\n\n"));
await page.click('button[value="ok"]');
await page.waitForSelector(".s");
await page.selectOption("#voiceSel", "piper-lessac");
await page.waitForFunction(() => !/Downloading|Getting/.test(document.querySelector("#status").textContent), null, { timeout: 120000 });
await page.waitForTimeout(1500);

const cpu = () => Number(execSync("ps -eo comm,time | grep -i -E 'chrom|headless' | awk '{split($2,t,\":\"); s+=t[1]*3600+t[2]*60+t[3]} END {print s}'").toString().trim());
await page.click("#playBtn");
const c0 = cpu(), t0 = Date.now();
const samples = [];
for (let i = 0; i < 6; i++) {
  await page.waitForTimeout(5000);
  // how long does the page take to answer a click-sized task right now?
  const lag = await page.evaluate(() => new Promise(r => { const t = performance.now(); setTimeout(() => r(performance.now() - t), 0); }));
  samples.push(Math.round(lag));
}
const secs = (Date.now() - t0) / 1000, used = cpu() - c0;
const info = await page.evaluate(() => ({ cores: navigator.hardwareConcurrency, isolated: crossOriginIsolated, sentence: document.querySelector(".s.on")?.dataset.i, longTasks: window.__long.length, worstLongTaskMs: Math.round(Math.max(0, ...window.__long)) }));
console.log(JSON.stringify({ wall_s: secs.toFixed(0), cpu_s: used, avg_cores_busy: (used / secs).toFixed(2), page_lag_ms: samples, ...info }));
await b.close();
