import { defineConfig } from "vite";

// base "./" keeps every path relative, so the same build works on
// Cloudflare Pages (served at /) and GitHub Pages (served at /read-aloud/).
import pkg from "./package.json" with { type: "json" };

const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
  optimizeDeps: { exclude: ["onnxruntime-web", "kokoro-js"] },
  // same headers as public/_headers, so local testing matches Cloudflare Pages
  server: { headers: isolation },
  preview: { headers: isolation },
});
