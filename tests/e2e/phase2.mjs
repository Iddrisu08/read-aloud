// Phase 2, end to end: web links, scanned PDFs and photos. Same setup as run.mjs.
// The page fetcher is a Cloudflare function, so here its answers are served from fixtures.
// Run: MINARGS=1 node tests/e2e/phase2.mjs [url]
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import fs from "fs";

const URL_ = process.argv[2] || "http://localhost:4173/";
const OUT = "test-results/"; fs.mkdirSync(OUT, { recursive: true });
const ONLY = process.env.ONLY || "";
const log = [];
const ok = (name, cond, extra = "") => log.push(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);

const b = await pw.launch({ executablePath: await chromium.executablePath(), headless: true,
  args: (process.env.MINARGS ? ["--no-sandbox", "--no-zygote"] : chromium.args) });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.route(/workers\.dev\/api\/page\?url=/, r => {
  const target = new URL(r.request().url()).searchParams.get("url");
  const cors = { "access-control-allow-origin": "*", "access-control-expose-headers": "x-final-url" };
  if (target.includes("rivers")) return r.fulfill({ body: fs.readFileSync("tests/fixtures/article.html"), headers: { ...cors, "content-type": "text/html", "x-final-url": target } });
  return r.fulfill({ status: 502, body: JSON.stringify({ error: "The site answered with an error (404)." }), headers: { ...cors, "content-type": "application/json" } });
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error" && !/502|Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.goto(URL_);

if (!ONLY || ONLY === "web") {
  await page.click("#linkBtn");
  await page.fill("#linkUrl", "https://news.example.com/rivers");
  await page.click("#linkDlg button[value=ok]");
  await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
  const text = await page.textContent("#text");
  ok("web link opens the article", text.includes("water goes downhill"), `(title "${await page.textContent("#title")}")`);
  ok("web: menus, ads, comments left out", !/Subscribe now|buy shoes|cheap watches|All rights reserved/.test(text));
  await page.screenshot({ path: OUT + "p2-1-web.png" });
  await page.goBack();
  await page.waitForSelector(".doc");
  ok("library shows the site", (await page.textContent(".doc-meta")).startsWith("news.example.com"));
  // a pasted link on its own opens the page too
  await page.click("#linkBtn");
  await page.fill("#linkUrl", "https://broken.example.com/x");
  await page.click("#linkDlg button[value=ok]");
  await page.waitForFunction(() => document.querySelector("#libStatus").textContent.includes("404"), null, { timeout: 10000 });
  ok("web: a failing page explains itself", (await page.textContent("#libStatus")).includes("Paste text"), `("${await page.textContent("#libStatus")}")`);
  await page.click("#pasteBtn");
  await page.fill("#pasteText", "https://news.example.com/rivers");
  await page.click("#pasteDlg button[value=ok]");
  await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
  ok("pasting just a link opens the page", (await page.textContent("#text")).includes("meander"));
  await page.goBack(); await page.waitForSelector("#library:not([hidden])");
}

if (!ONLY || ONLY === "ocr") {
  for (const [file, expect, name] of [["tests/fixtures/scanned_book.pdf", /Every river begins|river|chapter/i, "scanned PDF"], ["tests/fixtures/page_photo.jpg", /river/i, "photo"]]) {
    if (!fs.existsSync(file)) { ok(`${name}: fixture`, false, file); continue; }
    const t0 = Date.now();
    await page.setInputFiles("#fileInput", file);
    try {
      await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 240000 });
      const text = await page.textContent("#text");
      ok(`${name} is read with text recognition`, expect.test(text), `(${((Date.now() - t0) / 1000).toFixed(0)} s, ${text.length} chars: "${text.slice(0, 120).replace(/\s+/g, " ")}…")`);
      fs.writeFileSync(OUT + `p2-${name.replace(/\s/g, "-")}.txt`, text);
      await page.screenshot({ path: OUT + `p2-${name.replace(/\s/g, "-")}.png` });
    } catch (e) { ok(`${name} is read with text recognition`, false, `${e.message.split("\n")[0]} status="${await page.textContent("#libStatus")}"`); }
    await page.goBack().catch(() => {}); await page.waitForSelector("#library:not([hidden])");
  }
}

ok("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(log.join("\n"));
await b.close();
process.exit(log.some(l => l.startsWith("FAIL")) ? 1 : 0);
