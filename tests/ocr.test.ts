import { describe, it, expect } from "vitest";
import { ocrPagesToBlocks, type OcrLine, type OcrPage } from "../src/ocr";

// a page 1000 units tall; lines are [text, top, height]
const line = (text: string, y0: number, h = 20, conf = 90): OcrLine => ({ text, conf, x0: 100, x1: 900, y0, y1: y0 + h });
const page = (...paras: OcrLine[][]): OcrPage => ({ width: 800, height: 1000, paragraphs: paras.map(lines => ({ lines })) });

describe("text recognition clean-up", () => {
  it("drops page numbers, running headers and noise, and keeps headings", () => {
    const pages = [
      page([line("THE LONG ROAD NORTH", 30)], [line("83", 30)], [line("Chapter 4", 120, 40)],
        [line("She took out her book and tried to find her", 200), line("place. The bus was crowded and hot, and the", 230), line("road was worse than any-", 260), line("one had said.", 290)],
        [line("~~ |||| ..", 500, 20, 30)]),
      page([line("84 THE LONG ROAD NORTH", 30)], [line("Nobody seemed surprised at all.", 200)]),
    ];
    const blocks = ocrPagesToBlocks(pages);
    const all = blocks.map(b => b.text).join(" | ");
    expect(all).not.toMatch(/LONG ROAD NORTH|83|84|\|\|\|\|/);
    expect(blocks[0]).toEqual({ text: "Chapter 4", heading: true });
    expect(all).toContain("road was worse than anyone had said.");
  });

  it("joins a paragraph that carries on to the next page", () => {
    const blocks = ocrPagesToBlocks([
      page([line("The river slowed and widened as it", 800), line("reached the plain, dropping the silt it", 830)]),
      page([line("carried for hundreds of miles.", 100)], [line("A new paragraph starts here.", 140)]),
    ]);
    expect(blocks[0].text).toBe("The river slowed and widened as it reached the plain, dropping the silt it carried for hundreds of miles.");
    expect(blocks[1].text).toBe("A new paragraph starts here.");
  });

  it("moves footnotes to the end", () => {
    const blocks = ocrPagesToBlocks([page(
      [line("The road was finished in 1923.1 It did not look it.", 200), line("Everyone on the bus agreed about that.", 230), line("They said so, loudly, to the driver.", 260)],
      [line("1 Colonial records disagree on this date.", 900, 14)],
    )]);
    expect(blocks.map(b => b.text)).toEqual([expect.stringContaining("finished in 1923"), "Notes", "Colonial records disagree on this date."]);
  });
});
