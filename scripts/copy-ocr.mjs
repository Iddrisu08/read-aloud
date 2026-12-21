// Copies the text-recognition engine (Tesseract.js, Apache 2.0) and its English data into
// public/ocr, so the app serves them itself: no outside CDN, and they work offline once cached.
import fs from "fs";
const out = new URL("../public/ocr/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
const nm = new URL("../node_modules/", import.meta.url);
const files = [
  ["tesseract.js/dist/worker.min.js", "worker.min.js"],
  ["tesseract.js-core/tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js"],
  ["@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
];
for (const [from, to] of files) fs.copyFileSync(new URL(from, nm), new URL(to, out));
