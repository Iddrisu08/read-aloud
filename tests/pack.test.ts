import { describe, it, expect } from "vitest";
import { makePack, readPack, sentenceAt, chapterRange, packTitle } from "../src/pack";
import type { Doc } from "../src/db";

const doc: Doc = {
  id: "d", title: "Book", kind: "text", addedAt: 0,
  sentences: ["Chapter one.", "First line here.", "Second line.", "Chapter two.", "Last line."],
  paragraphs: [0, 1, 3, 4],
  chapters: [{ title: "One", index: 0 }, { title: "Two", index: 3 }],
};

// a fake voice: a tone whose length grows with the text
const synth = async (text: string) => {
  const sr = 22050, n = Math.round(sr * text.length * 0.05);
  const audio = new Float32Array(n);
  for (let i = 0; i < n; i++) audio[i] = 0.3 * Math.sin(i / 10);
  return { audio, sampleRate: sr };
};

describe("audio packs", () => {
  it("finds the chapter around a sentence", () => {
    expect(chapterRange(doc, 1)).toEqual([0, 3]);
    expect(chapterRange(doc, 4)).toEqual([3, 5]);
    expect(packTitle(doc, 3, 5)).toBe("Book: Two");
    expect(packTitle(doc, 0, 5)).toBe("Book");
  });

  it("makes a pack and reads it back with matching times", async () => {
    let calls = 0;
    const blob = await makePack({
      doc, from: 3, to: 5, voice: "piper-lessac", synth: async (t) => { calls++; return synth(t); },
      spoken: i => doc.sentences[i], onProgress: () => {}, signal: new AbortController().signal, restFactor: 0,
    });
    expect(calls).toBe(2);
    const back = await readPack(await blob.arrayBuffer());
    expect(back).toBeDefined();
    const d = back!.doc;
    expect(d.kind).toBe("pack");
    expect(d.title).toBe("Book: Two");
    expect(d.sentences).toEqual(["Chapter two.", "Last line."]);
    expect(d.chapters).toEqual([{ title: "Two", index: 0 }]);
    expect(d.paragraphs).toEqual([0, 1]);
    const t = d.pack!.times;
    expect(t[0]).toBe(0);
    // sentence 1 starts after sentence 0's audio plus a paragraph pause (0.55 s)
    expect(t[1]).toBeCloseTo("Chapter two.".length * 0.05 + 0.55, 2);
    expect(d.pack!.duration).toBeGreaterThan(t[1]);
    // the recording is a real MP3 (frame sync bytes) of about the right size for 64 kbps
    const mp3 = new Uint8Array(await back!.audio.arrayBuffer());
    expect(mp3[0]).toBe(0xff);
    expect(mp3.length).toBeGreaterThan(d.pack!.duration * 6000);
    expect(mp3.length).toBeLessThan(d.pack!.duration * 10000);
  });

  it("stops when asked", async () => {
    const ac = new AbortController(); ac.abort();
    await expect(makePack({ doc, from: 0, to: 5, voice: "piper-lessac", synth, spoken: i => doc.sentences[i], onProgress: () => {}, signal: ac.signal, restFactor: 0 }))
      .rejects.toThrow("Stopped");
  });

  it("maps a time to the sentence being said", () => {
    const times = [0, 2, 5, 9];
    expect(sentenceAt(times, 0)).toBe(0);
    expect(sentenceAt(times, 1.9)).toBe(0);
    expect(sentenceAt(times, 2)).toBe(1);
    expect(sentenceAt(times, 1.995)).toBe(1); // a seek can land a hair early
    expect(sentenceAt(times, 8)).toBe(2);
    expect(sentenceAt(times, 100)).toBe(3);
  });

  it("ignores a zip that isn't a pack", async () => {
    const { default: JSZip } = await import("jszip");
    const z = new JSZip(); z.file("x.txt", "hi");
    expect(await readPack(await z.generateAsync({ type: "arraybuffer" }))).toBeUndefined();
  });
});
