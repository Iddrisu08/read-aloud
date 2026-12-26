// Look-and-feel checks: first screen, sample, position slider, text settings, follow-along,
// keyboard, drag and drop, Continue listening, rename. Run: MINARGS=1 node tests/e2e/ux.mjs [url]
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import fs from "fs";

const URL_ = process.argv[2] || "http://localhost:4173/";
const log = [];
const ok = (name, cond, extra = "") => log.push(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
const b = await pw.launch({ executablePath: await chromium.executablePath(), headless: true,
  args: (process.env.MINARGS ? ["--no-sandbox", "--no-zygote"] : chromium.args).concat(["--autoplay-policy=no-user-gesture-required"]) });
const ctx = await b.newContext({ viewport: { width: 1200, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("dialog", d => d.accept());
await page.goto(URL_);

ok("first screen explains and offers a sample", await page.isVisible("#sampleBtn"));
await page.click("#sampleBtn");
await page.waitForSelector("#reader:not([hidden]) .s");
ok("sample opens and starts", (await page.getAttribute("#playBtn", "aria-label")) === "Pause");
ok("where line shows time left", /min left/.test(await page.textContent("#whereLeft")));
await page.keyboard.press("Space");
ok("Space pauses", (await page.getAttribute("#playBtn", "aria-label")) === "Play");
await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
ok("→ moves a sentence", (await page.$eval(".s.on", e => e.dataset.i)) === "2");
await page.keyboard.press("+");
ok("+ speeds up", (await page.inputValue("#speedSel")) === "1.25");
await page.keyboard.press("-");

// position slider
const max = Number(await page.getAttribute("#seek", "max"));
await page.$eval("#seek", (el, v) => { el.value = String(v); el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); }, max - 1);
ok("slider jumps through the text", (await page.$eval(".s.on", e => e.dataset.i)) === String(max - 1), `(to ${max - 1})`);

// text settings, kept after a reload
await page.click("#lookBtn");
await page.click('.seg[data-pref="theme"] button[data-v="dark"]');
await page.click('.seg[data-pref="size"] button[data-v="xl"]');
await page.click('.seg[data-pref="font"] button[data-v="sans"]');
await page.click("#lookDlg form button");
const fs1 = await page.$eval("#text", e => getComputedStyle(e).fontSize);
ok("text size and font apply", parseFloat(fs1) > 24 && /system-ui|sans/.test(await page.$eval("#text", e => getComputedStyle(e).fontFamily)), `(${fs1})`);

// follow-along: scrolling by hand while playing shows the way back
await page.click('.s[data-i="0"]');
await page.click("#playBtn");
await page.waitForTimeout(1200); await page.mouse.move(600, 300); await page.mouse.wheel(0, 400); await page.waitForTimeout(300);
ok("scrolling by hand offers a way back", await page.isVisible("#followBtn"));
await page.click("#followBtn");
ok("way back button hides again", await page.isHidden("#followBtn"));
await page.click("#playBtn");
await page.click('.s[data-i="5"]'); await page.waitForTimeout(700);

await page.reload();
await page.waitForSelector(".continue:not([hidden])");
ok("theme kept after reload", (await page.getAttribute("html", "data-theme")) === "dark");
ok("Continue listening card", (await page.textContent(".continue .ctitle")) === "Welcome to Read Aloud");
await page.click(".continue .cplay");
await page.waitForSelector("#reader:not([hidden]) .s");
ok("Continue card plays from the saved place", (await page.getAttribute("#playBtn", "aria-label")) === "Pause" && (await page.$eval(".s.on", e => e.dataset.i)) === "5");
await page.keyboard.press("Space");
await page.keyboard.press("Escape");
await page.waitForSelector("#library:not([hidden])");
ok("Escape goes back to the library", true);

// drag and drop a file
const buf = fs.readFileSync("tests/fixtures/clean_book.epub").toString("base64");
await page.evaluate(async b64 => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const dt = new DataTransfer(); dt.items.add(new File([bytes], "clean_book.epub", { type: "application/epub+zip" }));
  window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt }));
  window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, cancelable: true }));
}, buf);
await page.waitForSelector("#reader:not([hidden]) .s", { timeout: 20000 });
ok("drag and drop adds a book", (await page.textContent("#title")) === "The Long Road North");
await page.click("#tocBtn");
ok("chapters list marks the current chapter", (await page.textContent("#tocList .on")).startsWith("Chapter 4"));
await page.keyboard.press("Escape");
await page.click("#back");
await page.waitForSelector("#library:not([hidden])");

// rename
await page.click("#docList li:first-child .more-btn");
await page.fill("#docTitle", "Road North (renamed)");
await page.click("#docDlg button[value=save]");
await page.waitForFunction(() => [...document.querySelectorAll(".doc-title")].some(e => e.textContent === "Road North (renamed)"));
ok("rename a book", true);
// feedback form (the Cloudflare function is answered here)
let filed;
await ctx.route(/workers\.dev\/api\/feedback/, async r => {
  const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
  if (r.request().method() === "GET") return r.fulfill({ body: JSON.stringify({ ready: true, siteKey: null }), headers: cors });
  if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST" } });
  filed = JSON.parse(r.request().postData()); return r.fulfill({ body: JSON.stringify({ ok: true }), headers: cors });
});
await page.click("#feedbackLink");
await page.click('[data-kind] button[data-v="problem"]');
await page.fill("#feedbackText", "The chapters button is hard to find on my phone.");
await page.waitForTimeout(3100);
await page.click("#feedbackSend");
await page.waitForFunction(() => document.querySelector("#feedbackStatus").textContent.includes("Thank you"));
ok("feedback form sends", filed?.kind === "problem" && filed?.message.includes("chapters button") && filed?.version && !filed?.website, JSON.stringify(filed));
await page.screenshot({ path: "test-results/ux-feedback.png" });

ok("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(log.join("\n"));
await b.close();
process.exit(log.some(l => l.startsWith("FAIL")) ? 1 : 0);
