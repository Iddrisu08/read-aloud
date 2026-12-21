// The library lives in the browser's IndexedDB. No accounts, no server.

export interface Chapter { title: string; index: number }
export interface Doc {
  id: string;
  title: string;
  kind: "epub" | "pdf" | "text" | "pack" | "web" | "scan" | "photo";
  addedAt: number;
  sentences: string[];
  chapters: Chapter[];
  /** Paragraph starts, so the reader can show paragraphs. */
  paragraphs: number[];
  /** Audio packs only: the recording's voice and when each sentence starts (seconds). */
  pack?: { voice: string; times: number[]; duration: number };
  /** Web pages: the address it came from. */
  source?: string;
}
export interface Progress { id: string; sentence: number; updatedAt: number }

const DB = "read-aloud";
let dbp: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = e => {
      const db = r.result;
      if (e.oldVersion < 1) {
        db.createObjectStore("docs", { keyPath: "id" });
        db.createObjectStore("progress", { keyPath: "id" });
        db.createObjectStore("settings");
      }
      // v2: recordings for audio packs, kept apart so the library list stays fast
      if (e.oldVersion < 2) db.createObjectStore("audio");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const db = {
  putDoc: (d: Doc) => run("docs", "readwrite", s => s.put(d)),
  getDoc: (id: string) => run<Doc | undefined>("docs", "readonly", s => s.get(id)),
  allDocs: () => run<Doc[]>("docs", "readonly", s => s.getAll()),
  deleteDoc: async (id: string) => {
    await run("docs", "readwrite", s => s.delete(id));
    await run("progress", "readwrite", s => s.delete(id));
    await run("audio", "readwrite", s => s.delete(id));
  },
  putAudio: (id: string, b: Blob) => run("audio", "readwrite", s => s.put(b, id)),
  getAudio: (id: string) => run<Blob | undefined>("audio", "readonly", s => s.get(id)),
  putProgress: (p: Progress) => run("progress", "readwrite", s => s.put(p)),
  getProgress: (id: string) => run<Progress | undefined>("progress", "readonly", s => s.get(id)),
  allProgress: () => run<Progress[]>("progress", "readonly", s => s.getAll()),
  getSetting: <T>(k: string) => run<T | undefined>("settings", "readonly", s => s.get(k)),
  setSetting: (k: string, v: unknown) => run("settings", "readwrite", s => s.put(v, k)),
};

/** Asks the browser not to clear the library when space runs low. Browsers decide on their own, with no prompt. */
export async function askPersistentStorage(): Promise<boolean> {
  try { return (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()) || false; } catch { return false; }
}

/**
 * Library export: positions plus documents, as one JSON file the user can move between devices.
 * Audio packs are left out (their recordings are large); move the pack file itself instead.
 */
export async function exportLibrary(): Promise<Blob> {
  const docs = (await db.allDocs()).filter(d => d.kind !== "pack");
  const ids = new Set(docs.map(d => d.id));
  const progress = (await db.allProgress()).filter(p => ids.has(p.id));
  const data = { app: "read-aloud", version: 1, exportedAt: new Date().toISOString(), docs, progress };
  return new Blob([JSON.stringify(data)], { type: "application/json" });
}

export async function importLibrary(file: File): Promise<number> {
  const data = JSON.parse(await file.text());
  if (data?.app !== "read-aloud" || !Array.isArray(data.docs)) throw new Error("This file isn't a read-aloud library export.");
  const docs = (data.docs as Doc[]).filter(d => d.kind !== "pack");
  for (const d of docs) await db.putDoc(d);
  for (const p of (data.progress || []) as Progress[]) {
    const mine = await db.getProgress(p.id);
    if (!mine || mine.updatedAt < p.updatedAt) await db.putProgress(p);
  }
  return docs.length;
}
