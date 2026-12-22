// The voices the app offers. Neural voices download once from Hugging Face (free, no key)
// and are then kept on the device, so they work offline.

export type VoiceId = "device" | "piper-lessac" | "piper-amy" | "kokoro";

export interface VoiceInfo {
  id: VoiceId;
  label: string;
  short: string;
  note: string;
  engine: "device" | "piper" | "kokoro";
  bytes: number;
  files?: [model: string, config: string];
  repo?: string;
  speakers?: { id: string; label: string }[];
}

const PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/";

export const VOICES: Record<VoiceId, VoiceInfo> = {
  device: { id: "device", label: "Device voice", short: "Device voice", note: "Instant, no download. Stops when an iPhone screen locks.", engine: "device", bytes: 0 },
  "piper-lessac": {
    id: "piper-lessac", label: "Natural voice (Lessac)", short: "Natural", note: "61 MB once. Keeps up on most phones.", engine: "piper", bytes: 63_150_000,
    files: [PIPER + "lessac/medium/en_US-lessac-medium.onnx", PIPER + "lessac/medium/en_US-lessac-medium.onnx.json"],
  },
  "piper-amy": {
    id: "piper-amy", label: "Natural voice (Amy)", short: "Natural 2", note: "61 MB once. A second, brighter voice.", engine: "piper", bytes: 63_150_000,
    files: [PIPER + "amy/medium/en_US-amy-medium.onnx", PIPER + "amy/medium/en_US-amy-medium.onnx.json"],
  },
  kokoro: {
    id: "kokoro", label: "Best voice (Kokoro)", short: "Best", note: "About 330 MB once. Works the graphics chip hard and can slow down some computers. If it does, it switches to the Natural voice.", engine: "kokoro", bytes: 326_000_000,
    repo: "onnx-community/Kokoro-82M-v1.0-ONNX",
    speakers: [
      { id: "af_heart", label: "Heart (US)" }, { id: "af_bella", label: "Bella (US)" }, { id: "am_michael", label: "Michael (US)" },
      { id: "bf_emma", label: "Emma (UK)" }, { id: "bm_george", label: "George (UK)" },
    ],
  },
};

/** Kokoro is only offered where the browser has WebGPU; without it, it can't keep up (Phase 0 test). */
export function availableVoices(): VoiceInfo[] {
  const gpu = typeof navigator !== "undefined" && "gpu" in navigator;
  return Object.values(VOICES).filter(v => v.engine !== "kokoro" || (gpu && !isPhoneOrTablet() && !lowMemory()));
}

/**
 * Kokoro needs about 330 MB plus working memory on the graphics chip. Phones and tablets
 * run out (the browser kills the page), so the Best voice is only offered on computers.
 */
export function isPhoneOrTablet(): boolean {
  if (typeof navigator === "undefined") return false;
  const n = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (n.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent)) return true;
  // iPadOS reports itself as a Mac; a touch screen gives it away
  return /Macintosh/.test(n.userAgent) && n.maxTouchPoints > 1;
}

function lowMemory(): boolean {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return mem !== undefined && mem < 8;
}
