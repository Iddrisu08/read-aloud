// Send feedback: ideas, problems and requests go to the app's maker as a private GitHub issue,
// through the app's own Cloudflare function. Nothing is sent until the person taps Send.
import { fetcherBase } from "./web";

export interface FeedbackConfig { ready: boolean; siteKey: string | null }
type Turnstile = { render(el: HTMLElement, o: Record<string, unknown>): string; reset(id?: string): void; remove(id?: string): void };

let config: Promise<FeedbackConfig> | undefined;
export function feedbackConfig(f: typeof fetch = fetch): Promise<FeedbackConfig> {
  return (config ??= f(`${fetcherBase()}api/feedback`).then(r => r.json() as Promise<FeedbackConfig>)
    .catch(() => { config = undefined; return { ready: false, siteKey: null }; }));
}

let widget: string | undefined, token = "";
/** Cloudflare's human check, shown only when the maker has switched it on. */
export async function showHumanCheck(box: HTMLElement, siteKey: string): Promise<void> {
  token = "";
  const w = window as unknown as { turnstile?: Turnstile };
  if (!w.turnstile) {
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.onload = () => resolve(); s.onerror = () => reject(new Error("The human check couldn't load."));
      document.head.appendChild(s);
    });
  }
  if (widget) w.turnstile!.remove(widget);
  widget = w.turnstile!.render(box, { sitekey: siteKey, theme: "auto", callback: (t: string) => { token = t; }, "expired-callback": () => { token = ""; } });
}

export async function sendFeedback(input: { message: string; kind: string; website: string; openedMs: number; version: string }, f: typeof fetch = fetch): Promise<void> {
  const device = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent) ? "phone" : "computer";
  let res: Response;
  try {
    res = await f(`${fetcherBase()}api/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, device, turnstile: token }) });
  } catch { throw new Error("You seem to be offline. Your message is still here; try again when you're connected."); }
  const out = await res.json().catch(() => ({})) as { error?: string };
  if (!res.ok) {
    if (widget) { (window as unknown as { turnstile?: Turnstile }).turnstile?.reset(widget); token = ""; }
    throw new Error(out.error || "Your message couldn't be sent just now.");
  }
}
