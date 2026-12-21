// Web page links: fetch the page through the app's own small Cloudflare function
// (browsers can't read other sites directly), keep only the article, and turn it into a Doc.
import type { Doc } from "./db";
import { buildDoc, htmlBlocks, extractPdf, extractEpub, extractText, type Block } from "./extract";

/** Where the page fetcher lives. The GitHub Pages copy (and local testing) use the Cloudflare one. */
export function fetcherBase(loc: Location = location): string {
  return /\.workers\.dev$/.test(loc.hostname) ? new URL("./", loc.href).href : "https://read-aloud.iddrisrazak2017.workers.dev/";
}

/** Picks a web address out of whatever was pasted or shared ("Look at this https://…"). */
export function findUrl(text: string): string | undefined {
  const m = text.match(/\bhttps?:\/\/[^\s<>"']+/i) ?? text.trim().match(/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s]*)?$/i);
  if (!m) return undefined;
  let u = m[0].replace(/[),.;!?]+$/, "");
  if (!/^https?:/i.test(u)) u = "https://" + u;
  try { return new URL(u).toString(); } catch { return undefined; }
}

const JUNK = /(^|[\s_-])(ad|ads|advert|advertisement|adslot|promo|sponsor(ed)?|newsletter|subscribe|paywall|cookie|consent|social-share|share-buttons)([\s_-]|$)/i;

export type Parse = (html: string, type: DOMParserSupportedType) => Document;
const defaultParse: Parse = (h, t) => new DOMParser().parseFromString(h, t);

export async function extractWebPage(url: string, opts: { fetcher?: string; fetch?: typeof fetch; parse?: Parse } = {}): Promise<Omit<Doc, "id" | "addedAt">> {
  const f = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(`${opts.fetcher ?? fetcherBase()}api/page?url=${encodeURIComponent(url)}`);
  } catch {
    throw new Error("The page couldn't be fetched. Check your connection and try again.");
  }
  if (!res.ok) {
    const msg = await res.json().then((j: { error?: string }) => j.error).catch(() => undefined);
    throw new Error(msg ? `${msg} You can copy the text and use Paste text instead.` : "The page couldn't be fetched.");
  }
  const type = res.headers.get("content-type") || "";
  const finalUrl = res.headers.get("x-final-url") || url;
  const name = decodeURIComponent(new URL(finalUrl).pathname.split("/").pop() || new URL(finalUrl).hostname).replace(/\.[^.]+$/, "");
  if (/pdf/i.test(type)) {
    const r = await extractPdf(await res.arrayBuffer(), name);
    if (r.textPages === 0) throw new Error("That PDF is scanned. Download it and add it as a file, and the app will read the scan.");
    return { ...r.doc, source: finalUrl };
  }
  if (/epub/i.test(type)) return { ...(await extractEpub(await res.arrayBuffer())), source: finalUrl };
  const text = await res.text();
  if (/text\/plain/i.test(type)) return { ...extractText(name, text), kind: "web", source: finalUrl };
  return { ...(await articleFromHtml(text, finalUrl, opts.parse ?? defaultParse)), source: finalUrl };
}

/** Keeps the article and drops menus, ads, comments and footers (Mozilla Readability, as in Firefox Reader View). */
export async function articleFromHtml(html: string, url: string, parse: Parse = defaultParse): Promise<Omit<Doc, "id" | "addedAt">> {
  // Readability is loaded only when a link is opened, so the app's first load stays small
  const { Readability } = await import("@mozilla/readability");
  const page = parse(html, "text/html");
  const base = page.createElement("base"); base.setAttribute("href", url);
  page.head?.prepend(base);
  // edit links and "skip to" links that sit inside articles (Wikipedia's "[edit]")
  for (const el of Array.from(page.querySelectorAll(".mw-editsection, .noprint, [role=navigation]"))) el.remove();
  // obvious ads and sign-up boxes, by their class or id (Readability misses some on short pages)
  for (const el of Array.from(page.querySelectorAll("[class],[id]")))
    if (JUNK.test(`${el.getAttribute("class") || ""} ${el.getAttribute("id") || ""}`)) el.remove();
  const site = new URL(url).hostname.replace(/^www\./, "");
  const fallbackTitle = page.querySelector("title")?.textContent?.trim() || site;
  const article = new Readability(page, { charThreshold: 300 }).parse();
  let blocks: Block[] = [];
  if (article?.content) {
    const content = parse(`<!doctype html><html><body>${article.content}</body></html>`, "text/html");
    blocks = htmlBlocks(content.body).filter(b => !/^\[?\s*(edit|edit source|citation needed)\s*\]?$/i.test(b.text.trim()));
  }
  if (blocks.reduce((n, b) => n + b.text.length, 0) < 200)
    throw new Error("This page didn't share its text. It may need a sign-in, or it builds its text with scripts. You can copy the text and use Paste text instead.");
  const title = (article?.title || fallbackTitle).trim();
  // drop a first heading that only repeats the title
  if (blocks[0]?.heading && blocks[0].text.trim().toLowerCase() === title.toLowerCase()) blocks.shift();
  const lead: Block[] = [{ text: title, heading: true }];
  if (article?.byline && !/wiki|contributors/i.test(article.byline)) lead.push({ text: article.byline.replace(/\s+/g, " ").trim().replace(/^(by\s+)?/i, "By ") });
  return buildDoc(title, "web", [...lead, ...blocks]);
}
