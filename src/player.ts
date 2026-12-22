// Playback: turns sentences into audio a little ahead of time and plays them through one
// <audio> element. Pre-made audio is what keeps playing with an iPhone screen locked;
// the device voice (Web Speech) is used for an instant start and as a fallback.
import type { Doc } from "./db";
import { VOICES, type VoiceId } from "./tts/catalog";
import { encodeWav, withPause } from "./tts/wav";
import { normalizeForSpeech } from "./clean";
import { sentenceAt } from "./pack";
import VoicesWorker from "./tts/voices.worker?worker";

export interface PlayerEvents {
  sentence: (i: number) => void;
  state: (playing: boolean) => void;
  status: (text: string) => void;
  voiceReady: (voice: VoiceId, rtf: number) => void;
  progress: (loaded: number, total: number) => void;
  error: (msg: string) => void;
  fallback: (voice: VoiceId) => void;
}

interface Clip { url: string; seconds: number }
const SILENT_WAV = encodeWav(new Float32Array(2400), 24000);
const AHEAD_SECONDS = 120; // keep about two minutes made in advance (helps when a phone slows the page)
const AHEAD_MAX = 30;
const PACE_AFTER_SECONDS = 20; // past this much ready audio, make the rest at a gentle pace

export class Player {
  doc?: Doc;
  index = 0;
  playing = false;
  speed = 1;
  speaker = "af_heart";
  deviceVoiceName = "";
  /** The voice the person picked. */
  wanted: VoiceId = "device";
  /** A neural voice that has finished loading. */
  private ready?: VoiceId;
  private worker?: Worker;
  private loadingVoice?: VoiceId;
  private audio: HTMLAudioElement;
  private clips = new Map<number, Clip>();
  private queue: number[] = [];
  private inFlight?: { id: number; index: number; gen: number };
  private gen = 0;
  private reqId = 0;
  private sentAt = 0;
  private lastGenMs = 0;
  private paceTimer?: number;
  private waitingFor?: number;
  private sleepAt?: number; // timestamp, or -1 for end of chapter
  private sleepChapterEnd?: number;
  private on: Partial<PlayerEvents> = {};
  /** Audio pack being played: one long recording with a start time per sentence. */
  private pack?: { url: string; times: number[] };
  /** One-off requests (making an audio pack), answered outside the read-ahead queue. */
  private waiters = new Map<number, { resolve: (r: { audio: Float32Array; sampleRate: number }) => void; reject: (e: Error) => void }>();
  /** True while an audio pack is being made: reading ahead pauses so the two don't compete. */
  making = false;

  constructor(private base: string) {
    this.audio = document.createElement("audio");
    this.audio.preload = "auto";
    (this.audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
    document.body.appendChild(this.audio);
    // only a real sentence ending moves on (not the silent clip that unlocks audio on iPhone)
    this.audio.addEventListener("ended", () => {
      if (this.audio.dataset.kind === "clip") this.advance();
      else if (this.audio.dataset.kind === "pack") { this.pause(); this.on.status?.("Finished."); }
    });
    this.audio.addEventListener("timeupdate", () => this.packTick());
    // the system can pause a pack (a phone call, headphones unplugged); keep the button honest
    this.audio.addEventListener("pause", () => { if (this.audio.dataset.kind === "pack" && this.playing && !this.audio.ended) this.setPlaying(false); });
    this.setupMediaSession();
  }

  listen<K extends keyof PlayerEvents>(k: K, fn: PlayerEvents[K]) { this.on[k] = fn; }

  // ---------------- documents ----------------
  open(doc: Doc, index: number, recording?: Blob) {
    this.stop();
    if (this.pack) { URL.revokeObjectURL(this.pack.url); this.pack = undefined; this.audio.removeAttribute("src"); }
    this.doc = doc;
    this.index = Math.min(Math.max(0, index), doc.sentences.length - 1);
    this.resetClips();
    if (doc.pack && recording) {
      this.pack = { url: URL.createObjectURL(recording), times: doc.pack.times };
      this.audio.dataset.kind = "pack";
      this.audio.src = this.pack.url;
    }
    this.updateMetadata();
    this.on.sentence?.(this.index);
  }

  // ---------------- voices ----------------
  get activeVoice(): VoiceId { return this.ready === this.wanted ? this.wanted : "device"; }
  get isPack() { return !!this.pack; }
  /** A neural voice is loaded and can make audio now. */
  get canMakeAudio() { return !!this.worker && this.ready !== undefined && this.ready === this.wanted; }
  get isNeural() { return this.activeVoice !== "device"; }

  setVoice(v: VoiceId) {
    this.wanted = v;
    if (v === "device") { this.restartCurrent(); return; }
    if (this.ready === v) { this.restartCurrent(); return; }
    this.loadVoice(v);
  }

  private loadVoice(v: VoiceId) {
    if (this.loadingVoice === v) return;
    this.worker?.terminate();
    this.ready = undefined;
    this.loadingVoice = v;
    this.worker = new VoicesWorker();
    this.worker.onmessage = e => this.onWorker(e.data);
    // a worker that runs out of memory dies without a message
    this.worker.onerror = e => { e.preventDefault?.(); this.voiceFailed(this.loadingVoice ?? this.ready, e.message || "it stopped unexpectedly"); };
    if (v === "kokoro") localStorage.setItem("kokoroLoading", String(Date.now()));
    this.worker.postMessage({ type: "load", voice: v, base: this.base });
    this.on.status?.(`Getting ${VOICES[v].label}… using the device voice meanwhile.`);
  }

  private onWorker(m: { type: string; [k: string]: unknown }) {
    if (m.type === "progress") this.on.progress?.(m.loaded as number, m.total as number);
    else if (m.type === "ready") {
      this.ready = m.voice as VoiceId; this.loadingVoice = undefined;
      localStorage.removeItem("kokoroLoading");
      this.on.voiceReady?.(this.ready, m.rtf as number);
      // A voice that can't keep up (it took longer to make a sentence than to say it) would
      // stutter and load the computer; fall back to a lighter voice and say so.
      if ((m.rtf as number) > 0.9 && this.ready === "kokoro") {
        this.on.error?.("The Best voice is too heavy for this device, so I switched to the Natural voice.");
        this.on.fallback?.("piper-lessac");
        this.setVoice("piper-lessac");
        return;
      }
      this.on.status?.("");
      if (this.wanted === this.ready) this.restartCurrent();
    } else if (m.type === "error") {
      this.voiceFailed(this.loadingVoice, String(m.message));
    } else if (m.type === "audio" && this.waiters.has(m.id as number)) {
      const w = this.waiters.get(m.id as number)!; this.waiters.delete(m.id as number);
      w.resolve({ audio: m.audio as Float32Array, sampleRate: m.sampleRate as number });
    } else if (m.type === "synth-error" && this.waiters.has(m.id as number)) {
      const w = this.waiters.get(m.id as number)!; this.waiters.delete(m.id as number);
      w.reject(new Error(String(m.message)));
    } else if (m.type === "audio") {
      if (!this.inFlight || m.id !== this.inFlight.id) return;
      const { index, gen } = this.inFlight;
      this.inFlight = undefined;
      this.lastGenMs = performance.now() - this.sentAt;
      if (gen === this.gen && this.doc) {
        const sr = m.sampleRate as number;
        const pauseMs = this.doc.paragraphs.includes(index + 1) ? 550 : 250;
        const samples = withPause(m.audio as Float32Array, sr, pauseMs);
        this.clips.set(index, { url: URL.createObjectURL(encodeWav(samples, sr)), seconds: samples.length / sr });
        if (this.waitingFor === index) { this.waitingFor = undefined; this.playClip(index); }
      }
      this.pump();
    } else if (m.type === "synth-error") {
      this.inFlight = undefined;
      this.on.error?.(`A sentence couldn't be voiced: ${m.message}`);
      this.pump();
    }
  }

  /** A neural voice failed to load or crashed: fall back to a lighter one, and say so. */
  private voiceFailed(v: VoiceId | undefined, why: string) {
    for (const w of this.waiters.values()) w.reject(new Error(why));
    this.waiters.clear();
    this.loadingVoice = undefined;
    this.ready = undefined;
    this.inFlight = undefined;
    localStorage.removeItem("kokoroLoading");
    if (v === "kokoro") {
      this.on.error?.(`The Best voice couldn't run on this device (${why}), so I switched to the Natural voice.`);
      this.on.fallback?.("piper-lessac");
      this.setVoice("piper-lessac");
    } else {
      this.on.error?.(`The voice couldn't load (${why}). Using the device voice.`);
      if (this.playing) this.restartCurrent();
    }
  }

  // ---------------- making audio ahead ----------------
  private resetClips() {
    this.gen++;
    for (const c of this.clips.values()) URL.revokeObjectURL(c.url);
    this.clips.clear();
    this.queue = [];
    this.waitingFor = undefined;
    clearTimeout(this.paceTimer); this.paceTimer = undefined;
  }

  private bufferedAhead(): number {
    let s = 0;
    for (let i = this.index; this.clips.has(i); i++) s += this.clips.get(i)!.seconds;
    return s;
  }

  private planAhead() {
    if (!this.doc || !this.isNeural || this.pack) return;
    this.queue = [];
    let secs = this.bufferedAhead();
    for (let i = this.index, n = 0; i < this.doc.sentences.length && n < AHEAD_MAX; i++, n++) {
      if (this.clips.has(i)) continue;
      if (secs > AHEAD_SECONDS) break;
      this.queue.push(i);
      secs += this.doc.sentences[i].length / 14;
    }
    this.pump();
  }

  /**
   * Makes the next sentence. Once enough audio is ready, it rests between sentences
   * (as long as the last one took to make, or longer for the heavy voice), so the voice
   * never runs the processor or graphics chip flat out and the computer stays usable.
   */
  private pump(): void {
    if (this.making || this.pack) return;
    if (this.inFlight || !this.worker || !this.doc || !this.isNeural || this.paceTimer) return;
    const ahead = this.bufferedAhead();
    if (ahead > PACE_AFTER_SECONDS && this.lastGenMs > 0) {
      const rest = this.lastGenMs * (this.activeVoice === "kokoro" ? 2 : 1);
      this.paceTimer = window.setTimeout(() => { this.paceTimer = undefined; this.pump(); }, rest);
      return;
    }
    this.pumpNow();
  }

  private pumpNow(): void {
    const next = this.queue.shift();
    if (next === undefined) return;
    if (this.clips.has(next)) return this.pumpNow();
    this.inFlight = { id: ++this.reqId, index: next, gen: this.gen };
    this.sentAt = performance.now();
    this.worker!.postMessage({ type: "synth", id: this.inFlight.id, text: this.spoken(next), speaker: this.speaker });
  }

  /** Voices one piece of text with the loaded neural voice (used to make audio packs). */
  synthOnce(text: string, restMs = 0): Promise<{ audio: Float32Array; sampleRate: number }> {
    if (!this.canMakeAudio) return Promise.reject(new Error("No voice is ready"));
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.worker!.postMessage({ type: "synth", id, text, speaker: this.speaker, restMs });
    });
  }

  /** Starts or ends pack making: playback pauses and reading ahead waits until it's done. */
  setMaking(on: boolean) {
    this.making = on;
    if (on) this.pause(); else this.pump();
  }

  /** The words the voice gets: the on-screen sentence with abbreviations, money and times spelled out. */
  spoken(i: number) { return normalizeForSpeech(this.doc!.sentences[i], { citations: "keep" }); }

  private trimOld() {
    for (const [i, c] of this.clips) if (i < this.index - 2) { URL.revokeObjectURL(c.url); this.clips.delete(i); }
  }

  // ---------------- playing ----------------
  /** Call straight from a tap, before any waiting: lets a later play() make sound on iPhone. */
  unlock() {
    if (this.audio.src) return;
    this.audio.dataset.kind = "silent";
    this.audio.src = URL.createObjectURL(SILENT_WAV);
    this.audio.play().catch(() => {});
  }

  /** Call from a tap: unlocks audio on iPhone, which only allows sound that starts from a tap. */
  async play() {
    if (!this.doc) return;
    if (this.pack) { this.playPack(); return; }
    if (!this.audio.src) { this.audio.dataset.kind = "silent"; this.audio.src = URL.createObjectURL(SILENT_WAV); this.audio.play().catch(() => {}); }
    this.setPlaying(true);
    this.playIndex(this.index);
  }

  pause() {
    this.setPlaying(false);
    this.audio.pause();
    speechSynthesis.cancel();
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  stop() { this.pause(); this.resetClips(); }

  private setPlaying(p: boolean) {
    this.playing = p;
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = p ? "playing" : "paused";
    this.on.state?.(p);
  }

  private restartCurrent() {
    this.resetClips();
    if (this.pack) return; // a pack plays its own recording, whatever voice loads
    this.audio.pause(); speechSynthesis.cancel();
    if (this.playing) this.playIndex(this.index);
  }

  jumpTo(i: number) {
    if (!this.doc) return;
    this.index = Math.min(Math.max(0, i), this.doc.sentences.length - 1);
    if (this.pack) {
      this.audio.currentTime = this.pack.times[this.index];
      this.on.sentence?.(this.index);
      this.updatePosition();
      return;
    }
    this.audio.pause(); speechSynthesis.cancel();
    this.gen++; this.queue = []; this.waitingFor = undefined;
    clearTimeout(this.paceTimer); this.paceTimer = undefined;
    this.on.sentence?.(this.index);
    if (this.playing) this.playIndex(this.index);
  }

  next() { this.jumpTo(this.index + 1); }
  prev() { this.jumpTo(this.index - 1); }

  /** Moves by about this many seconds, using real clip lengths where known. */
  skipSeconds(sec: number) {
    if (!this.doc) return;
    if (this.pack) {
      this.audio.currentTime = Math.max(0, Math.min(this.audio.duration || Infinity, this.audio.currentTime + sec));
      this.packTick();
      return;
    }
    let i = this.index, left = Math.abs(sec);
    const dir = Math.sign(sec);
    while (left > 0 && i + dir >= 0 && i + dir < this.doc.sentences.length) {
      left -= this.clips.get(i)?.seconds ?? this.doc.sentences[i].length / 14 / this.speed;
      i += dir;
    }
    this.jumpTo(i);
  }

  setSpeed(s: number) {
    this.speed = s;
    this.audio.playbackRate = s;
    if (this.pack) return;
    if (!this.isNeural && this.playing) { speechSynthesis.cancel(); this.speakDevice(this.index); }
  }

  setSleep(minutes: number | "chapter" | 0) {
    this.sleepAt = undefined; this.sleepChapterEnd = undefined;
    if (minutes === "chapter" && this.doc) {
      const next = this.doc.chapters.find(c => c.index > this.index);
      this.sleepChapterEnd = next ? next.index : this.doc.sentences.length;
    } else if (typeof minutes === "number" && minutes > 0) this.sleepAt = Date.now() + minutes * 60_000;
  }

  private sleepDue(i: number) {
    return (this.sleepAt !== undefined && Date.now() >= this.sleepAt) || (this.sleepChapterEnd !== undefined && i >= this.sleepChapterEnd);
  }

  // ---------------- audio packs ----------------
  /** Plays the pack's one recording from the current sentence. One long file keeps playing with an iPhone screen locked. */
  private playPack() {
    const p = this.pack!;
    this.audio.dataset.kind = "pack";
    if (this.audio.src !== p.url) this.audio.src = p.url;
    const start = p.times[this.index];
    if (Math.abs(this.audio.currentTime - start) > 0.3 && sentenceAt(p.times, this.audio.currentTime) !== this.index) this.audio.currentTime = start;
    this.audio.playbackRate = this.speed;
    this.setPlaying(true);
    this.on.status?.("");
    this.audio.play().catch(err => { this.setPlaying(false); this.on.error?.(`Playback was blocked: ${err.message}. Tap play again.`); });
  }

  /** Follows the recording: highlights the sentence being said and handles the sleep timer. */
  private packTick() {
    if (!this.pack || !this.doc) return;
    const i = sentenceAt(this.pack.times, this.audio.currentTime);
    if (i === this.index) return;
    this.index = i;
    this.on.sentence?.(i);
    this.updatePosition();
    if (this.playing && this.sleepDue(i)) { this.pause(); this.setSleep(0); this.on.status?.("Sleep timer: paused."); }
  }

  private playIndex(i: number) {
    if (!this.doc) return;
    this.index = i;
    this.on.sentence?.(i);
    this.updatePosition();
    if (this.isNeural) {
      this.planAhead();
      if (this.clips.has(i)) this.playClip(i);
      else { this.waitingFor = i; this.on.status?.("Preparing audio…"); }
    } else this.speakDevice(i);
  }

  private playClip(i: number) {
    if (!this.playing || i !== this.index) return;
    this.on.status?.("");
    const c = this.clips.get(i)!;
    this.audio.dataset.kind = "clip";
    this.audio.src = c.url;
    this.audio.playbackRate = this.speed;
    this.audio.play().catch(err => this.on.error?.(`Playback was blocked: ${err.message}. Tap play again.`));
    this.trimOld();
    this.planAhead();
  }

  private speakDevice(i: number) {
    if (!this.doc || !("speechSynthesis" in window)) { this.on.error?.("This browser has no built-in voice."); return; }
    const u = new SpeechSynthesisUtterance(this.spoken(i));
    u.rate = Math.min(this.speed, 3);
    const v = speechSynthesis.getVoices().find(v => v.name === this.deviceVoiceName);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = () => { if (this.playing && this.index === i && !this.isNeural) this.advance(); };
    u.onerror = e => { if (e.error !== "interrupted" && e.error !== "canceled") this.on.error?.(`The device voice stopped: ${e.error}`); };
    speechSynthesis.speak(u);
  }

  private advance() {
    if (!this.playing || !this.doc) return;
    const n = this.index + 1;
    if (n >= this.doc.sentences.length) { this.pause(); this.on.status?.("Finished."); return; }
    if (this.sleepDue(n)) { this.index = n; this.on.sentence?.(n); this.pause(); this.setSleep(0); this.on.status?.("Sleep timer: paused."); return; }
    // a neural voice that finished loading mid-way takes over at the next sentence
    this.playIndex(n);
  }

  // ---------------- lock screen / headphone controls ----------------
  private setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const h = (a: MediaSessionAction, f: () => void) => { try { ms.setActionHandler(a, f); } catch { /* unsupported */ } };
    h("play", () => this.play());
    h("pause", () => this.pause());
    h("previoustrack", () => this.prev());
    h("nexttrack", () => this.next());
    h("seekbackward", () => this.skipSeconds(-30));
    h("seekforward", () => this.skipSeconds(30));
  }

  private updateMetadata() {
    if (!("mediaSession" in navigator) || !this.doc) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: this.doc.title, artist: "Read Aloud", artwork: [{ src: this.base + "icons/icon-512.png", sizes: "512x512", type: "image/png" }] });
  }

  private updatePosition() {
    if (!this.doc || !("mediaSession" in navigator)) return;
    const ch = [...this.doc.chapters].reverse().find(c => c.index <= this.index);
    if (navigator.mediaSession.metadata) navigator.mediaSession.metadata.album = ch?.title || "";
  }
}
