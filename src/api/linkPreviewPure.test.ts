// Link previews (K2 0.46.19 `link-preview-v1`): the parser, the host rule,
// the tap target, the first URL, Send's intent and the post's notes.
import { describe, expect, it } from "vitest";
import {
  DESCRIPTION_MAX,
  SITE_NAME_MAX,
  TITLE_MAX,
  firstHttpUrl,
  linkPreviewNotes,
  parseFetchAnswer,
  parseImageAnswer,
  parseLinkPreview,
  previewForPost,
  previewHost,
  previewTarget,
  sendIntent,
} from "./linkPreviewPure";

const REF = `lp:sha256-${"ab".repeat(32)}`;
const B64 = "iVBORw0KGgo=";

const doc = (over: Record<string, unknown> = {}) => ({
  url: "https://example.com/post/1",
  canonicalUrl: "https://example.com/post/1?ref=canon",
  title: "A post",
  siteName: "Example",
  description: "What it says",
  image: { ref: REF, width: 600, height: 315, mime: "image/jpeg" },
  ...over,
});

describe("parseLinkPreview", () => {
  it("accepts the documented shape", () => {
    expect(parseLinkPreview(doc())).toEqual({
      url: "https://example.com/post/1",
      canonicalUrl: "https://example.com/post/1?ref=canon",
      title: "A post",
      siteName: "Example",
      description: "What it says",
      image: { ref: REF, width: 600, height: 315, mime: "image/jpeg" },
    });
  });

  it("ignores fields it doesn't know, on the preview and its image", () => {
    const p = parseLinkPreview(doc({ favicon: "https://x/f.ico", lang: "en", image: { ref: REF, width: 10, height: 10, mime: "image/png", alt: "x" } }));
    expect(p).not.toHaveProperty("favicon");
    expect(p).not.toHaveProperty("lang");
    expect(p?.image).toEqual({ ref: REF, width: 10, height: 10, mime: "image/png" });
  });

  it("no usable url: no preview", () => {
    expect(parseLinkPreview(doc({ url: undefined }))).toBeNull();
    expect(parseLinkPreview(doc({ url: 42 }))).toBeNull();
    expect(parseLinkPreview(doc({ url: "javascript:alert(1)" }))).toBeNull();
    expect(parseLinkPreview(doc({ url: "ftp://example.com/x" }))).toBeNull();
    expect(parseLinkPreview(doc({ url: `https://example.com/${"a".repeat(3000)}` }))).toBeNull();
    expect(parseLinkPreview(null)).toBeNull();
    expect(parseLinkPreview([doc()])).toBeNull();
    expect(parseLinkPreview("https://example.com")).toBeNull();
  });

  it("drops fields of the wrong type", () => {
    const p = parseLinkPreview(doc({ title: 7, siteName: { a: 1 }, description: ["x"], canonicalUrl: "data:text/html,hi" }));
    expect(p).toEqual({ url: "https://example.com/post/1", image: { ref: REF, width: 600, height: 315, mime: "image/jpeg" } });
  });

  it("clamps over-long words and squashes whitespace", () => {
    const p = parseLinkPreview(doc({ title: "t".repeat(500), siteName: "s".repeat(500), description: `a\n\n  b ${"d".repeat(900)}` }))!;
    expect(p.title).toHaveLength(TITLE_MAX);
    expect(p.siteName).toHaveLength(SITE_NAME_MAX);
    expect(p.description!.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(p.description!.startsWith("a b ")).toBe(true);
  });

  it("an unknown mime: a card without its image", () => {
    const p = parseLinkPreview(doc({ image: { ref: REF, width: 100, height: 100, mime: "image/svg+xml" } }));
    expect(p?.url).toBe("https://example.com/post/1");
    expect(p?.title).toBe("A post");
    expect(p).not.toHaveProperty("image");
  });

  it("a bad image ref or size drops the image; sizes out of range are clamped", () => {
    expect(parseLinkPreview(doc({ image: { ref: "lp:md5-x", width: 1, height: 1, mime: "image/png" } }))).not.toHaveProperty("image");
    expect(parseLinkPreview(doc({ image: { ref: REF, width: "600", height: 1, mime: "image/png" } }))).not.toHaveProperty("image");
    expect(parseLinkPreview(doc({ image: { ref: REF, width: 5000, height: 0, mime: "IMAGE/WEBP" } }))?.image).toEqual({
      ref: REF,
      width: 600,
      height: 1,
      mime: "image/webp",
    });
  });

  it("a doc never keeps image bytes; a fetch answer does", () => {
    const withBytes = doc({ image: { ref: REF, width: 10, height: 10, mime: "image/png", base64: B64 } });
    expect(parseLinkPreview(withBytes)?.image).not.toHaveProperty("base64");
    expect(parseFetchAnswer({ ok: true, ...withBytes })?.image?.base64).toBe(B64);
    expect(parseFetchAnswer({ ok: true, preview: withBytes })?.image?.base64).toBe(B64);
    expect(parseFetchAnswer({ ok: false, error: { code: "blocked" } })).toBeNull();
  });
});

describe("the host rule", () => {
  it("the card names url's own host, whatever siteName and title claim", () => {
    const p = parseLinkPreview(doc({ url: "https://WWW.Evil.Example/login", siteName: "PayPal", title: "paypal.com — Log in" }))!;
    expect(previewHost(p.url)).toBe("evil.example");
  });

  it("canonicalUrl opens only on exactly the same host", () => {
    expect(previewTarget({ url: "https://example.com/a", canonicalUrl: "https://example.com/b" })).toBe("https://example.com/b");
    expect(previewTarget({ url: "https://example.com/a", canonicalUrl: "https://paypal.com/a" })).toBe("https://example.com/a");
    expect(previewTarget({ url: "https://example.com/a", canonicalUrl: "https://www.example.com/a" })).toBe("https://example.com/a");
    expect(previewTarget({ url: "https://example.com/a", canonicalUrl: "https://example.com.evil.io/a" })).toBe("https://example.com/a");
    expect(previewTarget({ url: "https://example.com/a" })).toBe("https://example.com/a");
  });
});

describe("firstHttpUrl", () => {
  it("finds the first http(s) URL and leaves trailing punctuation out", () => {
    expect(firstHttpUrl("see https://a.example/x, then http://b.example")).toBe("https://a.example/x");
    expect(firstHttpUrl("(look at https://a.example/wiki/Foo_(bar)).")).toBe("https://a.example/wiki/Foo_(bar)");
    expect(firstHttpUrl("go to https://a.example/x!")).toBe("https://a.example/x");
    expect(firstHttpUrl("no links here, example.com")).toBeNull();
    expect(firstHttpUrl("")).toBeNull();
  });
});

describe("sendIntent", () => {
  const preview = { url: "https://a.example/x", title: "X" };
  it("the card shown for the first URL", () => {
    expect(sendIntent("hi https://a.example/x", { url: "https://a.example/x", status: "ready", preview }, null)).toEqual({ kind: "card", preview });
  });
  it("no card shown: a capped fetch on Send", () => {
    expect(sendIntent("hi https://a.example/x", null, null)).toEqual({ kind: "auto", url: "https://a.example/x" });
    expect(sendIntent("hi https://a.example/x", { url: "https://a.example/x", status: "loading" }, null)).toEqual({ kind: "auto", url: "https://a.example/x" });
  });
  it("dropped: nothing", () => {
    expect(sendIntent("hi https://a.example/x", null, "https://a.example/x")).toBeUndefined();
  });
  it("no URL: nothing", () => {
    expect(sendIntent("just words", null, null)).toBeUndefined();
  });
});

describe("previewForPost", () => {
  it("drops image.base64 and keeps the rest", () => {
    const p = parseFetchAnswer({ ok: true, ...doc({ image: { ref: REF, width: 10, height: 20, mime: "image/png", base64: B64 } }) })!;
    const post = previewForPost(p);
    expect(post.image).toEqual({ ref: REF, width: 10, height: 20, mime: "image/png" });
    expect(JSON.stringify(post)).not.toContain(B64);
    expect(post.title).toBe("A post");
  });
});

describe("parseImageAnswer", () => {
  it("a data URL for the ref asked for", () => {
    expect(parseImageAnswer({ ok: true, mime: "image/png", width: 10, height: 10, ref: REF, base64: B64 }, REF)?.dataUrl).toBe(
      `data:image/png;base64,${B64}`
    );
  });
  it("another ref, an unknown mime or no bytes: nothing", () => {
    expect(parseImageAnswer({ ok: true, mime: "image/png", ref: `lp:sha256-${"cd".repeat(32)}`, base64: B64 }, REF)).toBeNull();
    expect(parseImageAnswer({ ok: true, mime: "image/svg+xml", ref: REF, base64: B64 }, REF)).toBeNull();
    expect(parseImageAnswer({ ok: true, mime: "image/png", ref: REF, base64: "" }, REF)).toBeNull();
    expect(parseImageAnswer({ ok: false }, REF)).toBeNull();
  });
});

describe("linkPreviewNotes", () => {
  it("names a refusal and a dropped picture; nothing otherwise", () => {
    expect(linkPreviewNotes({ id: "m1", linkPreviewRefused: { code: "blocked_host" } })).toEqual(["linkPreviewRefused blocked_host"]);
    expect(linkPreviewNotes({ id: "m1", linkPreviewImageDropped: { code: "stale" } })).toEqual(["linkPreviewImageDropped stale"]);
    expect(linkPreviewNotes({ id: "m1" })).toEqual([]);
    expect(linkPreviewNotes(null)).toEqual([]);
  });
});

describe("K2's fetch answer, as the route sends it (0.46.19)", () => {
  it("reads the preview under 'preview', including a url-only image link", () => {
    const full = {
      ok: true,
      cached: false,
      preview: {
        url: "https://news.example/a",
        canonicalUrl: "https://news.example/a?ref=1",
        title: "A title",
        siteName: "News",
        description: "Words",
        image: { ref: `lp:sha256-${"a".repeat(64)}`, width: 600, height: 315, mime: "image/jpeg", base64: "AAAA" },
      },
    };
    const p = parseFetchAnswer(full);
    expect(p?.url).toBe("https://news.example/a");
    expect(p?.title).toBe("A title");
    expect(p?.image?.base64).toBe("AAAA");
    const bare = parseFetchAnswer({ ok: true, cached: true, preview: { url: "https://img.example/p.png" } });
    expect(bare).toEqual({ url: "https://img.example/p.png" });
  });

  it("a refusal body is no preview", () => {
    for (const code of ["no_preview", "rate_limited", "busy", "timeout", "previews_off", "bad_url"]) {
      expect(parseFetchAnswer({ ok: false, code, error: code, hint: "…", reason: "unreachable" }), code).toBeNull();
    }
  });
});
