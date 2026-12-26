import "./style.css";
import { db, askPersistentStorage, exportLibrary, importLibrary, type Doc } from "./db";
import { extractEpub, extractPdf, extractText } from "./extract";
import { Player } from "./player";
import { availableVoices, VOICES, type VoiceId } from "./tts/catalog";
import { makePack, readPack, chapterRange, packTitle } from "./pack";
import { extractWebPage, findUrl } from "./web";
import { ocrPdf, ocrImages, releaseOcr, type OcrProgress } from "./ocr";
import { feedbackConfig, sendFeedback, showHumanCheck } from "./feedback";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const BASE = new URL("./", location.href).href;
const player = new Player(BASE);
let current: Doc | undefined;
const WINDOW = 150; // sentences rendered on each side of the current one
const SVG = (d: string, fill = false) => `<svg viewBox="0 0 24 24" width="24" height="24" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'} aria-hidden="true">${d}</svg>`;
const PLAY = SVG('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/>', true);
const PAUSE = SVG('<rect x="5.5" y="4" width="4.5" height="16" rx="1.2"/><rect x="14" y="4" width="4.5" height="16" rx="1.2"/>', true);

// ---------------- library ----------------
const KIND: Record<Doc["kind"], string> = { epub: "Book", pdf: "PDF", text: "Text", pack: "Audio", web: "Web", scan: "Scan", photo: "Photos" };

async function renderLibrary() {
  const [docs, progress] = await Promise.all([db.allDocs(), db.allProgress()]);
  const pos = new Map(progress.map(p => [p.id, p]));
  docs.sort((a, b) => (pos.get(b.id)?.updatedAt ?? b.addedAt) - (pos.get(a.id)?.updatedAt ?? a.addedAt));
  const list = $("docList");
  list.replaceChildren();
  $("emptyHint").hidden = docs.length > 0;
  const search = $<HTMLInputElement>("search");
  search.hidden = docs.length < 6;
  const q = search.hidden ? "" : search.value.trim().toLowerCase();

  // the book you were last listening to, one tap from playing again
  const last = docs.find(d => pos.has(d.id));
  const cont = $("continue");
  cont.hidden = !last || !!q;
  if (last) {
    const p = pos.get(last.id)!.sentence;
    const ch = [...last.chapters].reverse().find(c => c.index <= p);
    cont.innerHTML = `<span class="label">Continue listening</span><span class="ctitle"></span><span class="cmeta"></span>
      <button class="cplay" aria-label="Play">${PLAY}</button><span class="cbar"><span style="width:${pctOf(last, p)}%"></span></span>`;
    cont.querySelector(".ctitle")!.textContent = last.title;
    const chTitle = ch && ch.title.toLowerCase() !== last.title.toLowerCase() ? ch.title : "";
    cont.querySelector(".cmeta")!.textContent = [chTitle, `${minutesLeft(last, p)} min left`].filter(Boolean).join(" · ");
    cont.querySelector<HTMLButtonElement>(".cplay")!.onclick = async () => { player.unlock(); await openDoc(last.id); player.play(); };
    cont.onclick = e => { if (!(e.target as HTMLElement).closest(".cplay")) openDoc(last.id); };
  }

  for (const d of docs) {
    if (q && !d.title.toLowerCase().includes(q)) continue;
    const p = pos.get(d.id)?.sentence ?? 0;
    const pct = pctOf(d, p);
    const li = document.createElement("li");
    li.innerHTML = `<button class="doc"><span class="doc-title"></span><span class="doc-meta"></span><span class="bar"><span style="width:${pct}%"></span></span></button><button class="icon more-btn" aria-label="Details">⋯</button>`;
    li.querySelector(".doc-title")!.textContent = d.title;
    const kind = d.source ? new URL(d.source).hostname.replace(/^www\./, "") : KIND[d.kind] ?? d.kind;
    const state = !pos.has(d.id) ? "New" : pct >= 99 ? "Finished" : `${pct}% · ${minutesLeft(d, p)} min left`;
    li.querySelector(".doc-meta")!.textContent = `${kind} · ${state}`;
    (li.querySelector(".doc") as HTMLButtonElement).onclick = () => openDoc(d.id);
    (li.querySelector(".more-btn") as HTMLButtonElement).onclick = () => editDoc(d);
    list.appendChild(li);
  }
  if (q && !list.children.length) list.innerHTML = `<li class="hint" style="padding:.75rem;border:0;background:none">Nothing matches.</li>`;
}
$("search").addEventListener("input", () => renderLibrary());

function pctOf(d: Doc, p: number) { return Math.round((p / Math.max(1, d.sentences.length - 1)) * 100); }
function minutesLeft(d: Doc, p: number, speed = 1) {
  const secs = d.pack ? d.pack.duration - d.pack.times[Math.min(p, d.pack.times.length - 1)] : d.sentences.slice(p).reduce((n, s) => n + s.length, 0) / 14;
  return Math.max(1, Math.round(secs / speed / 60));
}

/** Rename or remove a book. */
function editDoc(d: Doc) {
  const dlg = $<HTMLDialogElement>("docDlg");
  $<HTMLInputElement>("docTitle").value = d.title;
  $("docInfo").textContent = `${KIND[d.kind] ?? d.kind}${d.source ? ` from ${new URL(d.source).hostname}` : ""}, added ${new Date(d.addedAt).toLocaleDateString()}, ${d.sentences.length} sentences.`;
  dlg.onclose = async () => {
    if (dlg.returnValue === "save") {
      const t = $<HTMLInputElement>("docTitle").value.trim();
      if (t && t !== d.title) { await db.putDoc({ ...d, title: t }); renderLibrary(); }
    } else if (dlg.returnValue === "remove" && confirm(`Remove “${d.title}” from this device?`)) {
      await db.deleteDoc(d.id); renderLibrary();
    }
  };
  dlg.showModal();
}

/** "two_column-paper (final)" -> "Two column paper (final)" */
function niceName(file: string) {
  const n = file.replace(/\.[^.]+$/, "").replace(/[_]+|(?<=\w)-(?=\w)/g, " ").replace(/\s+/g, " ").trim();
  return n.charAt(0).toUpperCase() + n.slice(1);
}

async function addFile(file: File) {
  const status = $("libStatus");
  status.textContent = `Reading ${file.name}…`;
  try {
    const name = niceName(file.name);
    const buf = await file.arrayBuffer();
    let parsed: Omit<Doc, "id" | "addedAt">;
    let recording: Blob | undefined;
    if (/\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed") {
      const pack = await readPack(buf);
      if (!pack) throw new Error("This zip file isn't an audio pack from this app.");
      parsed = pack.doc; recording = pack.audio;
    } else if (/\.epub$/i.test(file.name) || file.type === "application/epub+zip") parsed = await extractEpub(buf);
    else if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
      const r = await extractPdf(buf.slice(0), name, undefined, p => (status.textContent = `Reading ${file.name}… ${Math.round(p * 100)}%`));
      if (r.textPages < r.pages * 0.5) {
        // mostly scanned: read every page with text recognition
        const o = await withOcr(file.name, (progress, signal) => ocrPdf(buf, r.doc.title || name, progress, signal));
        parsed = o.doc;
        if (o.stopped) status.dataset.warn = `Stopped: only the first ${o.pages} pages were read.`;
      } else {
        parsed = r.doc;
        if (r.textPages < r.pages) status.dataset.warn = `${r.pages - r.textPages} pages look scanned and were skipped.`;
      }
    } else if (/\.(txt|md)$/i.test(file.name) || file.type.startsWith("text/")) parsed = extractText(name, await file.text());
    else throw new Error("That file type isn't supported yet. Try an EPUB, a PDF, a text file or an audio pack.");
    if (!parsed.sentences.length) throw new Error("No readable text was found in this file. If it's a photo or scan, try a sharper, brighter picture taken straight on.");
    const doc: Doc = { ...parsed, id: crypto.randomUUID(), addedAt: Date.now() };
    if (recording) await db.putAudio(doc.id, recording);
    await db.putDoc(doc);
    status.textContent = status.dataset.warn || "";
    delete status.dataset.warn;
    askPersistentStorage();
    await renderLibrary();
    openDoc(doc.id);
  } catch (e) {
    status.textContent = (e as Error).message;
  }
}

/** Runs text recognition with a progress line and a Stop button. */
let ocrAbort: AbortController | undefined;
async function withOcr<T>(label: string, run: (progress: (p: OcrProgress) => void, signal: AbortSignal) => Promise<T>): Promise<T> {
  const status = $("libStatus"), stop = $("stopOcr");
  ocrAbort = new AbortController();
  stop.hidden = false;
  status.textContent = `Getting text recognition ready (about 7 MB, once)…`;
  try {
    return await run(p => {
      const left = p.secondsLeft === undefined ? "" : p.secondsLeft < 90 ? `, about ${p.secondsLeft} s left` : `, about ${Math.round(p.secondsLeft / 60)} min left`;
      status.textContent = `Recognizing text in ${label}: page ${p.page} of ${p.pages}${left}…`;
    }, ocrAbort.signal);
  } finally {
    stop.hidden = true; ocrAbort = undefined;
    releaseOcr();
  }
}
$("stopOcr").onclick = () => ocrAbort?.abort();

async function addPhotos(files: File[]) {
  const status = $("libStatus");
  try {
    const title = files.length === 1 ? niceName(files[0].name.replace(/^(IMG|PXL|DSC)[_-]?/i, "Photo ")) : `Photos (${files.length} pages)`;
    const r = await withOcr(files.length === 1 ? "the photo" : `${files.length} photos`, (progress, signal) => ocrImages(files, title, progress, signal));
    if (!r.doc.sentences.length) throw new Error("No text was found in the photo. Try a sharper, brighter picture taken straight on.");
    const doc: Doc = { ...r.doc, id: crypto.randomUUID(), addedAt: Date.now() };
    await db.putDoc(doc);
    status.textContent = r.pages < files.length ? `Stopped: only the first ${r.pages} photos were read.` : "";
    askPersistentStorage();
    await renderLibrary();
    openDoc(doc.id);
  } catch (e) {
    status.textContent = (e as Error).message;
  }
}

// ---------------- reader ----------------
async function openDoc(id: string) {
  const d = await db.getDoc(id);
  if (!d) return;
  current = d;
  rendered = [-1, -1]; // a different book: draw its text afresh
  const p = await db.getProgress(id);
  showReader(true);
  $("title").textContent = d.title;
  $("tocBtn").hidden = d.chapters.length < 2;
  $("packBtn").hidden = !!d.pack;
  $("lookBtn").hidden = false;
  voiceSel.hidden = !!d.pack;
  const seek = $<HTMLInputElement>("seek");
  seek.max = String(Math.max(0, d.sentences.length - 1));
  following = true; $("followBtn").hidden = true;
  let recording: Blob | undefined;
  if (d.pack) {
    recording = await db.getAudio(d.id);
    if (!recording) { $("status").textContent = "This audio pack's recording is missing. Add the pack file again."; }
  }
  player.open(d, p?.sentence ?? 0, recording);
  if (d.pack && recording) $("status").textContent = `Recorded with ${d.pack.voice}.`;
  history.pushState({ doc: id }, "", "#read");
}

let rendered: [number, number] = [-1, -1];
function renderText(center: number) {
  if (!current) return;
  const lo = Math.max(0, center - WINDOW), hi = Math.min(current.sentences.length, center + WINDOW);
  const art = $("text");
  const paraStarts = new Set(current.paragraphs);
  const chapterStarts = new Set(current.chapters.map(c => c.index));
  art.replaceChildren();
  if (lo > 0) art.appendChild(moreBtn("Show earlier text", lo - 1));
  let para: HTMLElement | undefined;
  for (let i = lo; i < hi; i++) {
    if (!para || paraStarts.has(i)) { para = document.createElement(chapterStarts.has(i) ? "h2" : "p"); art.appendChild(para); }
    const s = document.createElement("span");
    s.className = "s"; s.dataset.i = String(i);
    // headings get a full stop so the voice pauses; it isn't shown
    s.textContent = (para.tagName === "H2" ? current.sentences[i].replace(/\.$/, "") : current.sentences[i]) + " ";
    para.appendChild(s);
  }
  if (hi < current.sentences.length) art.appendChild(moreBtn("Show more", hi));
  rendered = [lo, hi];
}

function moreBtn(label: string, at: number) {
  const b = document.createElement("button");
  b.className = "btn more"; b.textContent = label;
  b.onclick = () => { renderText(at); highlight(player.index, false); };
  return b;
}

function highlight(i: number, scroll = true) {
  if (i < rendered[0] || i >= rendered[1] || i > rendered[1] - 20 || (rendered[0] > 0 && i < rendered[0] + 20)) renderText(i);
  document.querySelector(".s.on")?.classList.remove("on");
  const el = document.querySelector<HTMLElement>(`.s[data-i="${i}"]`);
  el?.classList.add("on");
  if (scroll && el && following) {
    programmaticScroll = Date.now();
    el.scrollIntoView({ block: "center", behavior: document.hidden ? "auto" : "smooth" });
  }
  if (!following) $("followBtn").hidden = !player.playing;
}

// ---------------- follow along ----------------
// Scrolling by hand stops the page jumping to the voice; a button brings you back.
let following = true, programmaticScroll = 0;
const stopFollowing = () => { if (current && Date.now() - programmaticScroll > 900) { following = false; $("followBtn").hidden = !player.playing; } };
window.addEventListener("wheel", stopFollowing, { passive: true });
window.addEventListener("touchmove", e => { if (!(e.target as HTMLElement).closest(".player, dialog")) stopFollowing(); }, { passive: true });
$("followBtn").onclick = () => { following = true; $("followBtn").hidden = true; highlight(player.index); };

// ---------------- where you are ----------------
function updateWhere(i: number) {
  if (!current) return;
  const seek = $<HTMLInputElement>("seek");
  if (document.activeElement !== seek) seek.value = String(i);
  seek.style.setProperty("--pct", `${pctOf(current, i)}%`);
  const ch = [...current.chapters].reverse().find(c => c.index <= i);
  $("whereChapter").textContent = ch?.title || current.title;
  $("whereLeft").textContent = `${pctOf(current, i)}% · ${minutesLeft(current, i, player.speed)} min left`;
}
const seekEl = $<HTMLInputElement>("seek");
seekEl.addEventListener("input", () => {
  if (!current) return;
  const i = Number(seekEl.value);
  const ch = [...current.chapters].reverse().find(c => c.index <= i);
  $("whereChapter").textContent = ch?.title || current.sentences[i].slice(0, 60);
  $("whereLeft").textContent = `${pctOf(current, i)}%`;
});
seekEl.addEventListener("change", () => { following = true; player.jumpTo(Number(seekEl.value)); seekEl.blur(); });

let saveTimer: number | undefined;
player.listen("sentence", i => {
  highlight(i);
  updateWhere(i);
  if (!current) return;
  const id = current.id;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => db.putProgress({ id, sentence: i, updatedAt: Date.now() }), 400);
});
player.listen("state", playing => {
  $("playBtn").innerHTML = playing ? PAUSE : PLAY;
  $("playBtn").setAttribute("aria-label", playing ? "Pause" : "Play");
  if (!playing) $("followBtn").hidden = true;
});
player.listen("status", t => ($("status").textContent = t));
player.listen("error", t => ($("status").textContent = t));
player.listen("progress", (loaded, total) => {
  const bar = $<HTMLProgressElement>("dl");
  bar.hidden = loaded >= total; bar.max = total; bar.value = loaded;
  $("status").textContent = `Downloading voice: ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB (once)…`;
});
player.listen("fallback", v => { voiceSel.value = v; $("speakerRow").hidden = true; db.setSetting("voice", v); });
let voiceRtf = 0.5;
player.listen("voiceReady", (v, rtf) => {
  voiceRtf = rtf || voiceRtf;
  if (packDlg.open && !$("packSetup").hidden) packEstimate();
  $("dl").hidden = true;
  db.setSetting("voiceOk:" + v, true);
  if (rtf > 0.9) $("status").textContent = `${VOICES[v].label} is slow on this device (it took ${rtf.toFixed(1)}× real time). If playback stutters, pick the other voice.`;
});

$("text").addEventListener("click", e => {
  const s = (e.target as HTMLElement).closest<HTMLElement>(".s");
  if (s) { following = true; $("followBtn").hidden = true; player.jumpTo(Number(s.dataset.i)); }
});

function showReader(on: boolean) {
  $("library").hidden = on; $("reader").hidden = !on; $("player").hidden = !on;
  $("back").hidden = !on; $("tocBtn").hidden = !on || (current?.chapters.length ?? 0) < 2;
  $("packBtn").hidden = !on || !!current?.pack;
  $("lookBtn").hidden = !on;
  if (!on) { player.pause(); $("title").textContent = "Read Aloud"; current = undefined; renderLibrary(); }
}

// ---------------- controls ----------------
$("playBtn").onclick = () => player.toggle();
$("prevBtn").onclick = () => player.prev();
$("nextBtn").onclick = () => player.next();
$("backBtn").onclick = () => player.skipSeconds(-30);
$("fwdBtn").onclick = () => player.skipSeconds(30);
$("back").onclick = () => history.back();
window.addEventListener("popstate", () => { if (!$("reader").hidden) showReader(false); });

const speedSel = $<HTMLSelectElement>("speedSel");
for (const s of [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) speedSel.add(new Option(`${s}×`, String(s)));
speedSel.onchange = () => { player.setSpeed(Number(speedSel.value)); db.setSetting("speed", Number(speedSel.value)); updateWhere(player.index); };
$<HTMLSelectElement>("sleepSel").onchange = e => {
  const v = (e.target as HTMLSelectElement).value;
  player.setSleep(v === "chapter" ? "chapter" : Number(v));
};

const voiceSel = $<HTMLSelectElement>("voiceSel");
for (const v of availableVoices()) voiceSel.add(new Option(v.short, v.id));
voiceSel.onchange = async () => {
  const v = voiceSel.value as VoiceId;
  if (v !== "device" && !(await db.getSetting("voiceOk:" + v)) && !confirm(`${VOICES[v].label}: ${VOICES[v].note}\n\nDownload it now? It's saved on this device and works offline after that.`)) {
    voiceSel.value = player.wanted; return;
  }
  $("speakerRow").hidden = v !== "kokoro";
  player.setVoice(v);
  db.setSetting("voice", v);
};

$("tocBtn").onclick = () => {
  const ul = $("tocList"); ul.replaceChildren();
  const chs = current?.chapters ?? [];
  const here = [...chs].reverse().find(c => c.index <= player.index);
  let on: HTMLElement | undefined;
  for (const c of chs) {
    const li = document.createElement("li"); const b = document.createElement("button");
    b.className = "btn link"; b.textContent = c.title;
    if (c === here) { b.classList.add("on"); b.setAttribute("aria-current", "true"); on = b; }
    b.onclick = () => { following = true; player.jumpTo(c.index); $<HTMLDialogElement>("tocDlg").close(); };
    li.appendChild(b); ul.appendChild(li);
  }
  $<HTMLDialogElement>("tocDlg").showModal();
  on?.scrollIntoView({ block: "center" });
};

// ---------------- text size and colours ----------------
const LOOK_DEFAULTS: Record<string, string> = { size: "m", theme: "auto", font: "serif", spacing: "normal" };
function applyLook(prefs: Record<string, string>) {
  for (const [k, v] of Object.entries(prefs)) {
    document.documentElement.dataset[k] = v;
    for (const b of document.querySelectorAll<HTMLButtonElement>(`.seg[data-pref="${k}"] button`)) b.setAttribute("aria-pressed", String(b.dataset.v === v));
  }
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || "#1f2a44");
}
let look = { ...LOOK_DEFAULTS };
for (const seg of document.querySelectorAll<HTMLElement>(".seg[data-pref]")) {
  seg.onclick = e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b) return;
    look = { ...look, [seg.dataset.pref!]: b.dataset.v! };
    applyLook(look);
    db.setSetting("look", look);
    if (current) highlight(player.index);
  };
}
$("lookBtn").onclick = () => $<HTMLDialogElement>("lookDlg").showModal();

// ---------------- keyboard (computers) ----------------
document.addEventListener("keydown", e => {
  if (!current || $("reader").hidden || document.querySelector("dialog[open]")) return;
  const t = e.target as HTMLElement;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && t.id !== "seek") return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const speeds = [...speedSel.options].map(o => Number(o.value));
  const nudge = (d: number) => { const i = speeds.indexOf(player.speed); const n = speeds[Math.max(0, Math.min(speeds.length - 1, i + d))]; speedSel.value = String(n); speedSel.onchange?.(new Event("change")); $("status").textContent = `Speed ${n}×`; };
  if (e.key === " " || e.key === "k") { e.preventDefault(); player.toggle(); }
  else if (e.key === "ArrowRight") { e.preventDefault(); following = true; e.shiftKey ? player.skipSeconds(30) : player.next(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); following = true; e.shiftKey ? player.skipSeconds(-30) : player.prev(); }
  else if (e.key === "+" || e.key === "=") nudge(1);
  else if (e.key === "-" || e.key === "_") nudge(-1);
  else if (e.key === "Escape") history.back();
});

// ---------------- drag and drop (computers) ----------------
let dragDepth = 0;
window.addEventListener("dragenter", e => { if (e.dataTransfer?.types.includes("Files")) { dragDepth++; $("drop").hidden = false; } });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
window.addEventListener("dragover", e => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
window.addEventListener("drop", e => {
  e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
  const files = Array.from(e.dataTransfer?.files || []);
  if (!files.length) { const u = findUrl(e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text") || ""); if (u) { if (current) history.back(); addLink(u); } return; }
  if (current) history.back();
  handleFiles(files);
});

// ---------------- first visit ----------------
$("sampleBtn").onclick = async () => {
  const doc: Doc = { ...extractText("Welcome to Read Aloud", SAMPLE), id: crypto.randomUUID(), addedAt: Date.now() };
  await db.putDoc(doc);
  await renderLibrary();
  player.unlock();
  await openDoc(doc.id);
  player.play();
};
const SAMPLE = `Welcome to Read Aloud

This is a short sample, so you can hear how it works. The sentence being read is highlighted, and the page follows along. Tap any sentence to jump straight to it.

Use the slider below to move through a whole book, and the buttons to go back or forward thirty seconds. You can change the speed, and set a sleep timer for listening in bed.

Pick a voice at the bottom. The device voice starts at once. The Natural voices sound much better: they download once, about sixty megabytes, and then work without the internet. On a computer, the Best voice sounds better still.

Tap the letters at the top to change the text size, the colours and the font. Your place in every book is saved, so you can stop at any time and carry on later.

When you're ready, go back and add a book, a PDF, a photo of a page or a web link.`;

// iPhone and iPad: suggest adding to the Home Screen, once, outside the installed app
(async () => {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const installed = (navigator as Navigator & { standalone?: boolean }).standalone || matchMedia("(display-mode: standalone)").matches;
  if (!ios || installed || (await db.getSetting("installHintClosed"))) return;
  $("installHint").hidden = false;
  $("installClose").onclick = () => { $("installHint").hidden = true; db.setSetting("installHintClosed", true); };
})();

// ---------------- feedback ----------------
const fbDlg = $<HTMLDialogElement>("feedbackDlg");
let fbKind = "idea", fbOpened = 0;
async function openFeedback() {
  $<HTMLDialogElement>("menuDlg").close();
  $("feedbackStatus").textContent = "";
  $<HTMLButtonElement>("feedbackSend").disabled = false;
  fbOpened = Date.now();
  fbDlg.showModal();
  const cfg = await feedbackConfig();
  if (!cfg.ready) { $("feedbackStatus").textContent = "Feedback isn't switched on yet. Please check back soon."; $<HTMLButtonElement>("feedbackSend").disabled = true; return; }
  if (cfg.siteKey) showHumanCheck($("humanCheck"), cfg.siteKey).catch(e => ($("feedbackStatus").textContent = (e as Error).message));
}
$("feedbackLink").onclick = openFeedback;
$("feedbackBtn").onclick = openFeedback;
$("feedbackCancel").onclick = () => fbDlg.close();
document.querySelector<HTMLElement>("[data-kind]")!.onclick = e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button"); if (!b) return;
  fbKind = b.dataset.v!;
  for (const x of b.parentElement!.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
};
$("feedbackForm").addEventListener("submit", async e => {
  e.preventDefault();
  const text = $<HTMLTextAreaElement>("feedbackText");
  const send = $<HTMLButtonElement>("feedbackSend");
  send.disabled = true; $("feedbackStatus").textContent = "Sending…";
  try {
    await sendFeedback({ message: text.value, kind: fbKind, website: $<HTMLInputElement>("feedbackWebsite").value, openedMs: Date.now() - fbOpened, version: __APP_VERSION__ });
    text.value = "";
    $("feedbackStatus").textContent = "Thank you! Your message was sent.";
    setTimeout(() => fbDlg.close(), 1600);
  } catch (err) {
    $("feedbackStatus").textContent = (err as Error).message;
    send.disabled = false;
  }
});

// ---------------- save as audio (audio packs) ----------------
const packDlg = $<HTMLDialogElement>("packDlg");
let packAbort: AbortController | undefined;
let packResult: { blob: Blob; name: string } | undefined;

function packScope(): [number, number] {
  if (!current) return [0, 0];
  const v = (document.querySelector<HTMLInputElement>('input[name="packScope"]:checked')?.value) ?? "chapter";
  return v === "book" ? [0, current.sentences.length] : chapterRange(current, player.index);
}

function packStage(stage: "setup" | "work" | "done") {
  $("packSetup").hidden = stage !== "setup";
  $("packWork").hidden = stage !== "work";
  $("packDone").hidden = stage !== "done";
  $("packGo").hidden = stage !== "setup";
  $("packDownload").hidden = stage !== "done";
  $("packShare").hidden = stage !== "done" || !canShareFiles();
  $("packCancel").textContent = stage === "work" ? "Stop" : "Close";
}

function canShareFiles() {
  try { return !!navigator.canShare?.({ files: [new File([""], "a.zip", { type: "application/zip" })] }); } catch { return false; }
}

function packEstimate() {
  if (!current) return;
  const [from, to] = packScope();
  const audioSec = current.sentences.slice(from, to).reduce((n, s) => n + s.length, 0) / 14;
  const rest = player.activeVoice === "kokoro" ? 1 : 0.5;
  const makeMin = Math.max(1, Math.round((audioSec * voiceRtf * (1 + rest)) / 60));
  const mb = Math.max(1, Math.round((audioSec * 8000) / 1e6));
  $("packEstimate").textContent = player.canMakeAudio
    ? `About ${Math.max(1, Math.round(audioSec / 60))} min of audio (${mb} MB) with ${VOICES[player.activeVoice].label}. Making it takes about ${makeMin} min, and you can use other tabs meanwhile.`
    : "Pick the Natural or Best voice first and wait for it to load. The device voice can't be saved as audio.";
  $<HTMLButtonElement>("packGo").disabled = !player.canMakeAudio;
}

$("packBtn").onclick = () => {
  if (!current) return;
  const [from, to] = chapterRange(current, player.index);
  const whole = from === 0 && to >= current.sentences.length;
  $("packChapterLabel").textContent = whole ? "The whole text" : `This chapter: ${packTitle(current, from, to).slice(current.title.length + 2) || "current part"}`;
  (document.querySelector<HTMLInputElement>('input[name="packScope"][value="book"]')!.parentElement!).hidden = whole;
  packStage("setup");
  packEstimate();
  packDlg.showModal();
};
for (const r of document.querySelectorAll<HTMLInputElement>('input[name="packScope"]')) r.onchange = packEstimate;

$("packGo").onclick = async () => {
  if (!current || !player.canMakeAudio) return;
  const doc = current, [from, to] = packScope(), voice = player.activeVoice;
  packAbort = new AbortController();
  packStage("work");
  $("packStatus").textContent = "Starting…";
  player.setMaking(true);
  // keep the computer from going to sleep while it works, where the browser allows
  let lock: { release(): Promise<void> } | undefined;
  try { lock = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen"); } catch { /* not allowed */ }
  try {
    const blob = await makePack({
      doc, from, to, voice,
      synth: (text, restMs) => player.synthOnce(text, restMs),
      spoken: i => player.spoken(i),
      restFactor: voice === "kokoro" ? 1 : 0.5,
      signal: packAbort.signal,
      onProgress: (done, total, left) => {
        $<HTMLProgressElement>("packBar").value = done / total;
        $("packStatus").textContent = `${done} of ${total} sentences · about ${left < 90 ? `${left} s` : `${Math.round(left / 60)} min`} left`;
      },
    });
    const name = packTitle(doc, from, to).replace(/: /g, " - ").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) + ".readaloud.zip";
    packResult = { blob, name };
    $("packDoneText").textContent = `Ready: ${name} (${(blob.size / 1e6).toFixed(1)} MB).`;
    packStage("done");
  } catch (e) {
    packStage("setup"); packEstimate();
    $("packEstimate").textContent = (e as Error).name === "AbortError" ? "Stopped. Nothing was saved." : `It couldn't finish: ${(e as Error).message}`;
  } finally {
    packAbort = undefined;
    player.setMaking(false);
    lock?.release().catch(() => {});
  }
};

$("packCancel").onclick = () => { if (packAbort) packAbort.abort(); else packDlg.close(); };
packDlg.addEventListener("cancel", e => { if (packAbort) e.preventDefault(); });
$("packDownload").onclick = () => {
  if (!packResult) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(packResult.blob); a.download = packResult.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};
$("packShare").onclick = async () => {
  if (!packResult) return;
  try { await navigator.share({ files: [new File([packResult.blob], packResult.name, { type: "application/zip" })], title: packResult.name }); }
  catch (e) { if ((e as Error).name !== "AbortError") $("packDoneText").textContent = `Sharing didn't work (${(e as Error).message}). Use Download instead.`; }
};

// ---------------- web links ----------------
async function addLink(url: string) {
  const status = $("libStatus");
  status.textContent = `Opening ${new URL(url).hostname}…`;
  try {
    const parsed = await extractWebPage(url);
    const doc: Doc = { ...parsed, id: crypto.randomUUID(), addedAt: Date.now() };
    await db.putDoc(doc);
    status.textContent = "";
    askPersistentStorage();
    await renderLibrary();
    openDoc(doc.id);
  } catch (e) {
    status.textContent = (e as Error).message;
  }
}

// pressing Enter in the address box opens the page too
$<HTMLInputElement>("linkUrl").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $<HTMLDialogElement>("linkDlg").close("ok"); } });
$("linkBtn").onclick = () => { $<HTMLInputElement>("linkUrl").value = ""; $<HTMLDialogElement>("linkDlg").showModal(); };
$<HTMLDialogElement>("linkDlg").addEventListener("close", () => {
  const dlg = $<HTMLDialogElement>("linkDlg");
  const url = findUrl($<HTMLInputElement>("linkUrl").value);
  if (dlg.returnValue !== "ok") return;
  if (!url) { $("libStatus").textContent = "That doesn't look like a web address."; return; }
  addLink(url);
});

// paste text
$("pasteBtn").onclick = () => $<HTMLDialogElement>("pasteDlg").showModal();
$<HTMLDialogElement>("pasteDlg").addEventListener("close", async () => {
  const dlg = $<HTMLDialogElement>("pasteDlg");
  const text = $<HTMLTextAreaElement>("pasteText").value.trim();
  if (dlg.returnValue !== "ok" || !text) return;
  // a pasted link on its own opens the page
  const link = findUrl(text);
  if (link && text.length < 400 && text.replace(/\s+/g, " ").length - link.length < 80) { $<HTMLTextAreaElement>("pasteText").value = ""; addLink(link); return; }
  const title = $<HTMLInputElement>("pasteTitle").value.trim() || text.slice(0, 40).replace(/\s+\S*$/, "") + "…";
  const parsed = extractText(title, text);
  const doc: Doc = { ...parsed, id: crypto.randomUUID(), addedAt: Date.now() };
  await db.putDoc(doc);
  $<HTMLTextAreaElement>("pasteText").value = ""; $<HTMLInputElement>("pasteTitle").value = "";
  await renderLibrary(); openDoc(doc.id);
});

$<HTMLInputElement>("fileInput").onchange = e => {
  handleFiles(Array.from((e.target as HTMLInputElement).files || []));
  (e.target as HTMLInputElement).value = "";
};
function handleFiles(files: File[]) {
  const images = files.filter(f => f.type.startsWith("image/") || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name));
  if (images.length && images.length === files.length) addPhotos(images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })));
  else if (files[0]) addFile(files.find(f => !images.includes(f))!);
}

// settings
$("menuBtn").onclick = () => { fillDeviceVoices(); $<HTMLDialogElement>("menuDlg").showModal(); };
$("exportBtn").onclick = async () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await exportLibrary());
  a.download = `read-aloud-library-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
$<HTMLInputElement>("importInput").onchange = async e => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try { const n = await importLibrary(f); alert(`Imported ${n} item(s).`); renderLibrary(); } catch (err) { alert((err as Error).message); }
};
const speakerSel = $<HTMLSelectElement>("speakerSel");
for (const s of VOICES.kokoro.speakers!) speakerSel.add(new Option(s.label, s.id));
speakerSel.onchange = () => { player.speaker = speakerSel.value; db.setSetting("speaker", speakerSel.value); player.setVoice("kokoro"); };

function fillDeviceVoices() {
  const sel = $<HTMLSelectElement>("deviceVoiceSel");
  const voices = ("speechSynthesis" in window ? speechSynthesis.getVoices() : []).filter(v => v.lang.startsWith("en"));
  sel.replaceChildren(new Option("Default", ""));
  // natural/neural/enhanced voices first: they sound far better
  const rank = (v: SpeechSynthesisVoice) => (/natural|neural|premium|enhanced|google/i.test(v.name) ? 0 : 1);
  for (const v of voices.sort((a, b) => rank(a) - rank(b))) sel.add(new Option(`${v.name} (${v.lang})`, v.name));
  sel.value = player.deviceVoiceName;
  sel.onchange = () => { player.deviceVoiceName = sel.value; db.setSetting("deviceVoice", sel.value); };
}

// ---------------- start ----------------
(async () => {
  if (location.hash === "#read") history.replaceState(null, "", location.pathname); // a reload starts at the library
  look = { ...LOOK_DEFAULTS, ...((await db.getSetting<Record<string, string>>("look")) ?? {}) };
  applyLook(look);
  $("playBtn").innerHTML = PLAY;
  player.speed = (await db.getSetting<number>("speed")) ?? 1;
  speedSel.value = String(player.speed);
  player.speaker = (await db.getSetting<string>("speaker")) ?? "af_heart";
  speakerSel.value = player.speaker;
  player.deviceVoiceName = (await db.getSetting<string>("deviceVoice")) ?? "";
  let v = (await db.getSetting<VoiceId>("voice")) ?? "device";
  // The Best voice started loading last time and never finished: the browser probably
  // closed the page for using too much memory. Don't try again on its own.
  if (v === "kokoro" && localStorage.getItem("kokoroLoading")) {
    localStorage.removeItem("kokoroLoading");
    v = "piper-lessac"; db.setSetting("voice", v);
    $("libStatus").textContent = "The Best voice didn't finish loading last time, so I switched to the Natural voice.";
  }
  if (!availableVoices().some(x => x.id === v) && v === "kokoro") { v = "piper-lessac"; db.setSetting("voice", v); }
  if (availableVoices().some(x => x.id === v)) {
    voiceSel.value = v;
    $("speakerRow").hidden = v !== "kokoro";
    if (v !== "device") player.setVoice(v); // already downloaded: loads from this device
  }
  $("aboutLine").textContent = `Version ${__APP_VERSION__}. ${self.crossOriginIsolated ? "Voices can use several processor cores here." : "Voices use one processor core on this host."} No tracking, no accounts.`;
  await renderLibrary();
  // shared into the app from another app (Android's share menu)
  const q = new URLSearchParams(location.search);
  const shared = findUrl([q.get("url"), q.get("text"), q.get("title")].filter(Boolean).join(" "));
  if (q.has("share")) history.replaceState(null, "", location.pathname);
  if (shared) addLink(shared);
  if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("./sw.js");
})();

declare const __APP_VERSION__: string;
