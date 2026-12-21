import { describe, it, expect } from "vitest";
import fs from "fs";
import { DOMParser } from "linkedom";
import { articleFromHtml, extractWebPage, findUrl, fetcherBase } from "../src/web";
import { page, isPrivateHost } from "../worker/index";

const parse = (h: string, t: string) => new DOMParser().parseFromString(h, t as never) as unknown as Document;
const html = fs.readFileSync(new URL("./fixtures/article.html", import.meta.url), "utf8");

describe("web pages", () => {
  it("keeps the article and drops menus, ads, comments and footer", async () => {
    const d = await articleFromHtml(html, "https://news.example.com/rivers", parse);
    const all = d.sentences.join(" ");
    expect(d.title).toMatch(/How Rivers Find the Sea/);
    expect(d.kind).toBe("web");
    expect(all).toContain("water goes downhill");
    expect(all).toContain("called a meander");
    expect(all).toContain("By Ama Owusu");
    for (const junk of ["[edit]", "Subscribe now", "buy shoes", "cheap watches", "All rights reserved", "Ten lakes", "Photo: Example Agency"]) expect(all).not.toContain(junk);
    expect(d.chapters.map(c => c.title)).toContain("Why rivers bend");
    // the footnote marker isn't read out
    expect(all).not.toMatch(/fertile\.\s*1/);
  });

  it("explains a page that has no readable text", async () => {
    await expect(articleFromHtml("<html><body><div id=app></div><script>render()</script></body></html>", "https://app.example.com/", parse))
      .rejects.toThrow(/didn't share its text/);
  });

  it("finds a link in pasted or shared text", () => {
    expect(findUrl("Look at this https://example.com/a/b?c=1. Thanks")).toBe("https://example.com/a/b?c=1");
    expect(findUrl("example.com/story")).toBe("https://example.com/story");
    expect(findUrl("just some words")).toBeUndefined();
  });

  it("uses the Cloudflare fetcher everywhere but on Cloudflare itself", () => {
    expect(fetcherBase({ hostname: "read-aloud.x.workers.dev", href: "https://read-aloud.x.workers.dev/" } as Location)).toBe("https://read-aloud.x.workers.dev/");
    expect(fetcherBase({ hostname: "iddrisu08.github.io", href: "https://iddrisu08.github.io/read-aloud/" } as Location)).toBe("https://read-aloud.iddrisrazak2017.workers.dev/");
  });

  it("goes through the fetcher and passes its error message on", async () => {
    let asked = "";
    const ok = async (u: string) => { asked = u; return new Response(html, { headers: { "content-type": "text/html", "x-final-url": "https://news.example.com/rivers" } }); };
    const d = await extractWebPage("https://news.example.com/rivers", { fetcher: "https://f.example/", fetch: ok as typeof fetch, parse });
    expect(asked).toBe("https://f.example/api/page?url=https%3A%2F%2Fnews.example.com%2Frivers");
    expect(d.source).toBe("https://news.example.com/rivers");
    const bad = async () => new Response(JSON.stringify({ error: "The site answered with an error (404)." }), { status: 502 });
    await expect(extractWebPage("https://x.example/", { fetcher: "https://f.example/", fetch: bad as typeof fetch, parse })).rejects.toThrow(/404\). You can copy the text/);
  });
});

describe("page fetcher (Cloudflare function)", () => {
  const call = (target: string, headers: Record<string, string>) =>
    page(new Request(`https://read-aloud.a.workers.dev/api/page?url=${encodeURIComponent(target)}`, { headers }), new URL(`https://read-aloud.a.workers.dev/api/page?url=${encodeURIComponent(target)}`));

  it("serves only the app", async () => {
    expect((await call("https://example.com/", { origin: "https://evil.example" })).status).toBe(403);
    expect((await call("https://example.com/", {})).status).toBe(403);
  });

  it("refuses private and odd addresses", async () => {
    for (const u of ["http://localhost:8080/", "http://192.168.1.1/", "http://10.0.0.5/x", "http://[::1]/", "file:///etc/passwd", "http://user:pw@example.com/"])
      expect((await call(u, { "sec-fetch-site": "same-origin" })).status, u).toBe(400);
    expect(isPrivateHost("169.254.169.254")).toBe(true);
    expect(isPrivateHost("example.com")).toBe(false);
  });

  it("fetches a page for the GitHub Pages copy with CORS headers", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("<html>hi</html>", { headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
    try {
      const r = await call("https://example.com/story", { origin: "https://iddrisu08.github.io" });
      expect(r.status).toBe(200);
      expect(r.headers.get("access-control-allow-origin")).toBe("https://iddrisu08.github.io");
      expect(r.headers.get("x-final-url")).toBe("https://example.com/story");
      expect(await r.text()).toBe("<html>hi</html>");
      globalThis.fetch = (async () => new Response("x", { headers: { "content-type": "image/png" } })) as typeof fetch;
      expect((await call("https://example.com/a.png", { "sec-fetch-site": "same-origin" })).status).toBe(415);
    } finally { globalThis.fetch = real; }
  });
});
