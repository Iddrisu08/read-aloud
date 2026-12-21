// The one piece of server code. It fetches a web page for the app, because browsers won't
// let a page read another site directly (CORS). It runs on Cloudflare's free Workers plan:
// no keys, no storage, no logs. Everything else is static files served before this runs.

interface Env { ASSETS?: { fetch(r: Request): Promise<Response> } }

/** Sites that may ask for pages: the app itself, and its GitHub Pages copy. */
const ALLOWED_ORIGINS = [/^https:\/\/read-aloud\.[a-z0-9-]+\.workers\.dev$/, /^https:\/\/iddrisu08\.github\.io$/, /^http:\/\/localhost(:\d+)?$/];
const TYPES = /^(text\/html|application\/xhtml\+xml|text\/plain|application\/pdf|application\/epub\+zip)\b/i;
const MAX_BYTES = 25 * 1024 * 1024;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/api/page")) return page(req, url);
    if (env.ASSETS) return env.ASSETS.fetch(req);
    return new Response("Not found", { status: 404 });
  },
};

export async function page(req: Request, url: URL): Promise<Response> {
  const origin = req.headers.get("origin");
  const sameSite = req.headers.get("sec-fetch-site") === "same-origin";
  const allowed = origin ? ALLOWED_ORIGINS.some(r => r.test(origin)) || origin === url.origin : sameSite;
  const cors: Record<string, string> = origin && allowed
    ? { "access-control-allow-origin": origin, "access-control-expose-headers": "x-final-url", vary: "origin" } : {};
  const fail = (status: number, message: string) =>
    new Response(JSON.stringify({ error: message }), { status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "GET" } });
  if (req.method !== "GET") return fail(405, "Only GET is supported.");
  if (!allowed) return fail(403, "This only serves the Read Aloud app.");

  let target: URL;
  try { target = new URL(url.searchParams.get("url") || ""); } catch { return fail(400, "That doesn't look like a web address."); }
  if (!/^https?:$/.test(target.protocol) || target.username || target.password) return fail(400, "Only http and https addresses work.");
  if (isPrivateHost(target.hostname)) return fail(400, "That address isn't a public website.");

  let res: Response;
  try {
    res = await fetch(target.toString(), {
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (compatible; ReadAloud/1.0)", accept: "text/html,application/xhtml+xml,application/pdf,application/epub+zip,text/plain;q=0.8,*/*;q=0.5" },
      cf: { cacheTtl: 300 },
    } as RequestInit);
  } catch { return fail(502, "The site couldn't be reached."); }
  if (!res.ok) return fail(502, `The site answered with an error (${res.status}).`);
  const type = res.headers.get("content-type") || "text/html";
  if (!TYPES.test(type)) return fail(415, "That link isn't a web page, PDF or EPUB.");
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BYTES) return fail(413, "That file is too large (over 25 MB).");
  const body = await res.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return fail(413, "That file is too large (over 25 MB).");
  return new Response(body, {
    headers: { ...cors, "content-type": type, "x-final-url": res.url || target.toString(), "cache-control": "private, max-age=300", "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff" },
  });
}

export function isPrivateHost(h: string): boolean {
  h = h.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".") && !h.includes(":")) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (h.includes(":")) return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  return false;
}
