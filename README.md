# Read Aloud

A free app that reads books, PDFs and text out loud in a natural voice. It runs entirely in your browser: no sign-up, no install, no server, and your files never leave your device.

- **Live:** [read-aloud.iddrisrazak2017.workers.dev](https://read-aloud.iddrisrazak2017.workers.dev/) (main, Cloudflare) · [iddrisu08.github.io/read-aloud](https://iddrisu08.github.io/read-aloud/) (backup)
- Works on iPhone, Android, Windows and Mac. Add it to your home screen to use it like an app, offline too.

## What works today (version 0.5)

- **Add:** EPUB books (DRM-free), PDFs (scanned ones too), **photos of pages** (pick several at once, or take them with the camera), `.txt` files, pasted text, or a **web link** (the app keeps the article and skips menus, ads and comments, using Mozilla Readability, the engine behind Firefox Reader View). On Android, once the app is installed, you can share a link straight into it.
- **Cleaned for listening:** running headers, footers and page numbers are dropped; two-column pages are read in order; words broken across lines are rejoined; citations like `[12]` and `(Smith et al., 2021)` are skipped; footnotes are moved to a "Notes" section at the end; tables are read as sentences; equations are announced instead of read as symbols; "Chapter IV" becomes "Chapter 4"; abbreviations like "Dr." and "$2.3M" are spoken properly.
- **Voices:**
  - *Device:* your phone's or computer's built-in voice. Instant, no download.
  - *Natural* and *Natural 2* (Piper Lessac and Amy): about 61 MB each, downloaded once, then offline. Keeps up on most phones.
  - *Best* (Kokoro): shown only on computers whose browser has WebGPU (not on phones or tablets, which run out of memory). About 330 MB once. It works the graphics chip hard; if a quick speed check shows the device can't keep up, the app switches to *Natural* by itself.
  - While a neural voice downloads, the device voice keeps reading, and the new voice takes over at the next sentence.
- **Playback:** play/pause, back/forward 30 seconds, previous/next sentence, tap any sentence to jump there, speed 0.75–3×, sleep timer (minutes or end of chapter), lock-screen and headphone controls.
- **Read along:** the current sentence is highlighted and kept on screen. Scroll away by hand and the page stops following; *Back to the reading spot* returns.
- **Where you are:** a slider moves through the whole text, with the chapter name, the percentage and the time left at your speed.
- **Text and colours (Aa):** four text sizes; Auto, Light, Sepia or Dark colours; Book, Clean or Easy read fonts; three line spacings. Kept between visits.
- **Library:** a *Continue listening* card plays the last book from where you stopped with one tap; search appears once there are six or more items; ⋯ renames or removes an item. New visitors get a short spoken sample that explains the app.
- **On a computer:** drag files or links onto the window; Space plays or pauses, ← and → move a sentence, Shift with ← or → moves 30 seconds, + and − change the speed, Escape goes back.
- **iPhone:** a one-time tip explains Add to Home Screen (full screen and offline).
- **Remembers:** your place in every book, your voice and speed. The library is stored on the device (IndexedDB).
- **Move between devices:** Settings > Export library saves one file; Import it on another device. Audio packs aren't in that file (they're large); move the pack file itself.
- **Chapters:** from the EPUB headings or the PDF's own outline.
- **Best voice on a phone (audio packs):** on a computer, open a book, pick a voice, and tap ⤓ (Save as audio). The app records the chapter or the whole book into one `.readaloud.zip` file (an MP3 plus the text and timings, about 0.5 MB a minute). Send it to the phone (AirDrop on a Mac), then add it with *Add a book, PDF or photo*. The phone plays the recording with the sentence highlighted, and because it's one ordinary audio file it keeps playing with an iPhone screen locked. Making a pack rests between sentences so the computer stays usable, even with the tab in the background.

- **Scans and photos:** text recognition (Tesseract.js) runs on the device; nothing is uploaded. The engine and English data (about 7 MB) come from the app's own site once, then work offline. Page numbers and running headers are dropped, broken words rejoined, paragraphs that run onto the next page joined, and footnotes moved to the end. A typical page takes a few seconds on a computer and longer on a phone; you can stop a long scan and keep the pages read so far.

## Known limits

- **Keeping the computer responsive:** neural voices use at most half the processor cores (2 at most), don't busy-wait between sentences, and slow down once about 20 seconds of audio is ready. In testing this cut processor use by about 70% with no change to playback.

- **iPhone with the screen locked:** the *Device* voice stops when the screen locks (an iOS rule). The neural voices keep playing because the app makes about two minutes of audio ahead and plays it as normal audio. This still needs testing on real iPhones.
- **Storage on iPhone:** Safari may clear a website's data after 7 days without a visit. Adding the app to the home screen and exporting your library protect you.
- **Speed:** on Cloudflare the voices can use several processor cores. On GitHub Pages they use one (GitHub can't send the two headers this needs), which is slower but still keeps up on most devices for the *Natural* voices.
- **Text recognition** reads English only, and works best on straight, sharp, evenly lit pages. Handwriting and sideways pages aren't read well.
- **Web pages** that need a sign-in or build their text with scripts can't be read; copy their text into *Paste text*.
- **Equations and unusual layouts** (three columns, sidebars) are handled roughly.

## The page fetcher (the one bit of server code)

Browsers don't let one site read another site's pages, so web links go through a tiny function, `worker/index.ts`, that runs on the same free Cloudflare Worker as the app (see `wrangler.jsonc`). It only answers `/api/page?url=…`, only for the app's own sites (the Cloudflare address, the GitHub Pages copy and localhost), refuses private network addresses, passes on web pages, PDFs, EPUBs and plain text up to 25 MB, and keeps no logs or data. The GitHub Pages copy uses the Cloudflare one. It needs no keys or secrets. The free plan allows 100,000 requests a day; past that, links stop working until the next day (nothing is charged on the free plan).

## Feedback

*Send feedback* (in Settings, and at the bottom of the library) files a message as an issue in a private GitHub repo, through the same Cloudflare Worker (`/api/feedback`). It sends only the message, its kind, the app version and phone or computer. Spam guards: a hidden trap field, a minimum time on the form, a 2,000-character limit, five messages an hour per connection, and optionally Cloudflare Turnstile. A daily scheduled run turns feedback into draft pull requests for review; see [docs/feedback-loop.md](docs/feedback-loop.md). Nothing merges without the owner.

## Privacy and cost

- No tracking, no analytics, no accounts, no cookies.
- Files are read on your device. Nothing is uploaded.
- Voice models download from Hugging Face (free, no key needed) the first time you pick a voice, then stay on the device.
- Hosting is static files only, on free plans with no card on file. More users cost nothing, because all the work happens on their devices.

## Deploying

The same build works on both hosts (all paths are relative).

### Cloudflare (main)

The repository is connected to Cloudflare Workers Builds (project `read-aloud`). Every push to `main` builds with `npm run build` and serves `dist/` as static files. To set it up again: **Workers & Pages > Create > Connect to Git**, pick this repository, build command `npm run build`, output `dist`.

`public/_headers` sends `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy: credentialless`, which let voices use several cores.

### GitHub Pages (backup)

1. **Settings > Pages > Build and deployment > Source: GitHub Actions** (one time).
2. Every push to `main` runs the tests, builds, and publishes to `https://<user>.github.io/read-aloud/` (`.github/workflows/ci.yml`).

## Developing

```bash
npm install
npm run dev        # local server with the same headers as Cloudflare
npm test           # text-cleaning and extraction tests (Vitest)
npm run build      # type-check and build into dist/
npm run preview    # serve the build
```

Optional browser tests (real Chromium): see the top of `tests/e2e/run.mjs` (the main flow) and `tests/e2e/pack.mjs` (make an audio pack on a "computer", play it on a "phone") and `tests/e2e/phase2.mjs` (web links, scanned PDFs, photos) and `tests/e2e/ux.mjs` (sample, slider, text settings, follow-along, keyboard, drag and drop, rename).

## How it fits together

```
src/
  main.ts           library, reader and controls
  player.ts         makes audio ahead, plays it through one <audio> element, lock-screen controls
  extract.ts        EPUB (JSZip + DOM), PDF (pdf.js + layout pass), plain text -> sentences
  clean.ts          the "sounds right" rules: headers, columns, hyphens, notes, tables, abbreviations
  db.ts             IndexedDB library, positions, audio pack recordings, export/import
  web.ts            web links: fetch through worker/, keep the article (Readability)
  ocr.ts            scanned PDFs and photos: text recognition and clean-up
  pack.ts           audio packs: record a range of sentences to MP3 with timings, read a pack back
  tts/
    catalog.ts      the voices and where they download from
    voices.worker.ts  runs neural voices off the main thread, caches downloads
    piper.ts        Piper: espeak-ng phonemes (WebAssembly) -> ONNX model
    wav.ts          audio encoding
public/
  _headers          Cloudflare headers
  sw.js             offline support
tests/              unit tests and fixtures; e2e/ browser test
```

The voice engines: [onnxruntime-web](https://onnxruntime.ai/), [phonemizer](https://www.npmjs.com/package/phonemizer) (espeak-ng), [kokoro-js](https://www.npmjs.com/package/kokoro-js), and voices from [Piper](https://github.com/rhasspy/piper) and [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). Each Piper voice's training data has its own license, named in its model card; check those before any commercial use. The app doesn't bundle any voice: each user's browser downloads it from Hugging Face. Text: [pdf.js](https://mozilla.github.io/pdf.js/), [JSZip](https://stuk.github.io/jszip/). Text recognition: [Tesseract.js](https://github.com/naptha/tesseract.js) and its English data (Apache 2.0), copied into the build by `scripts/copy-ocr.mjs`. Web articles: [Readability](https://github.com/mozilla/readability) (Apache 2.0). Audio packs: [lamejs](https://www.npmjs.com/package/@breezystack/lamejs) (LGPL-3.0), loaded as its own unchanged file only when a pack is made.

## License

MIT
