import { test } from "vitest";
import assert from "node:assert/strict";
import * as C from "../src/clean";

test("rejoins words hyphenated across lines, keeps real hyphens", () => {
  assert.equal(C.joinLines(["split words that were hyphena-", "ted across a line"]), "split words that were hyphenated across a line");
  assert.equal(C.joinLines(["a well-", "Known name"]), "a well- Known name");
  assert.equal(C.joinLines(["text-to-speech", "readers"]), "text-to-speech readers");
});
test("drops running headers and bare page numbers, keeps body", () => {
  const L = (page: number, y: number, text: string) => ({ page, y, text });
  const lines = [L(1, 750, "Journal · Vol. 12"), L(1, 400, "Body one."), L(1, 40, "47"),
                 L(2, 750, "Journal · Vol. 12"), L(2, 400, "Body two."), L(2, 40, "48")];
  assert.deepEqual(C.dropRunningHeaders(lines, 792).map(l => l.text), ["Body one.", "Body two."]);
});
test("skips numeric and author-year citations and note markers", () => {
  assert.equal(C.normalizeForSpeech("on a phone screen [12]. Reports (Smith et al., 2021) differ.¹"), "on a phone screen. Reports differ.");
  assert.equal(C.normalizeForSpeech("see [3, 4] and [5–7]."), "see and.");
});
test("citations can be kept as a setting", () => {
  assert.match(C.normalizeForSpeech("screen [12].", { citations: "keep" }), /\[12\]/);
});
test("expands common abbreviations only in safe contexts", () => {
  assert.equal(C.normalizeForSpeech("Dr. Lee met Prof. Ade on Oct. 3."), "Doctor Lee met Professor Ade on October 3.");
  assert.equal(C.normalizeForSpeech("See Fig. 4, e.g., the tail."), "See Figure 4, for example, the tail.");
  assert.equal(C.normalizeForSpeech("He drove to the Dr. office"), "He drove to the Dr. office"); // no name follows
});
test("roman numerals in headings and regnal names", () => {
  assert.equal(C.normalizeForSpeech("CHAPTER IV"), "Chapter 4");
  assert.equal(C.normalizeForSpeech("Part XII begins"), "Part 12 begins");
  assert.equal(C.normalizeForSpeech("Henry VIII married"), "Henry the eighth married");
  assert.equal(C.normalizeForSpeech("I went in"), "I went in");
});
test("money shorthand and times", () => {
  assert.equal(C.normalizeForSpeech("grew to $2.3M"), "grew to 2.3 million dollars");
  assert.equal(C.normalizeForSpeech("at 4:45 p.m."), "at 4:45 P M");
});
test("tables become sentences", () => {
  assert.equal(C.tableToSentences([["Region", "Growth"], ["North", "9%"]]), "North: growth 9%.");
});
test("math lines are flagged, prose is not", () => {
  assert.ok(C.isMathLine("E = (1/n) ∑ eᵢ , i = 1 … n"));
  assert.ok(!C.isMathLine("The error rate is about 7 = seven."));
});
test("roman numeral parser", () => {
  for (const [r, n] of <[string, number][]>[["IV", 4], ["IX", 9], ["XL", 40], ["MCMXCIV", 1994]]) assert.equal(C.romanToInt(r), n);
});
test("sentence splitter handles quotes", () => {
  assert.deepEqual(C.sentences('He said "Go." Then left. Done!'), ['He said "Go."', "Then left.", "Done!"]);
});
test("decimals stay inside one sentence", () => {
  assert.deepEqual(C.sentences("Errors per page 7.4, fixed 81%. Next one."), ["Errors per page 7.4, fixed 81%.", "Next one."]);
});
test("abbreviations don't end a sentence", () => {
  assert.deepEqual(C.sentences("Dr. Lee arrived. Mr. Ade left."), ["Dr. Lee arrived.", "Mr. Ade left."]);
});
test("very long sentences are split at commas for faster audio", () => {
  const long = Array.from({ length: 30 }, (_, i) => `clause number ${i}`).join(", ") + ".";
  const parts = C.sentences(long, 120);
  assert.ok(parts.length > 2 && parts.every(p => p.length <= 120));
  assert.equal(parts.join(" "), long);
});
test("subscripts are spoken as letters", () => {
  assert.equal(C.normalizeForSpeech("where eᵢ is"), "where e i is");
});
test("dotted abbreviations stay whole", () => {
  assert.deepEqual(C.sentences("Dr. Lee read it at 9 a.m. on Monday. Then e.g. lunch."), ["Dr. Lee read it at 9 a.m. on Monday.", "Then e.g. lunch."]);
  assert.deepEqual(C.sentences("We met at 5 p.m. Then we left."), ["We met at 5 p.m.", "Then we left."]);
});
