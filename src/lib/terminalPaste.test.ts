import { describe, expect, it, vi } from "vitest";
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  MAX_PASTE_CHARS,
  PASTE_CHUNK_CHARS,
  chunkPasteBytes,
  encodeTerminalPaste,
  planTerminalPaste,
  readClipboardText,
} from "./terminalPaste";
import { LiveTextCommitPipeline } from "./liveInputText";

describe("encodeTerminalPaste — plain (desktop K2's rule)", () => {
  it("folds CRLF and lone CR into LF; LF stays", () => {
    expect(encodeTerminalPaste("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(encodeTerminalPaste("a\r\r\nb")).toBe("a\n\nb");
  });

  it("strips ESC, keeps tabs and other text", () => {
    expect(encodeTerminalPaste("a\x1b[201~b\tc")).toBe("a[201~b\tc");
    expect(encodeTerminalPaste("\x1b\x1b")).toBe("");
  });

  it("is not bracketed", () => {
    expect(encodeTerminalPaste("ls")).toBe("ls");
  });
});

describe("encodeTerminalPaste — bracketed (xterm.js + Alacritty)", () => {
  const b = (t: string) => encodeTerminalPaste(t, { bracketed: true });

  it("wraps in ESC[200~ … ESC[201~", () => {
    expect(BRACKETED_PASTE_START).toBe("\x1b[200~");
    expect(BRACKETED_PASTE_END).toBe("\x1b[201~");
    expect(b("ls")).toBe("\x1b[200~ls\x1b[201~");
  });

  it("turns line breaks into CR", () => {
    expect(b("a\r\nb\nc")).toBe("\x1b[200~a\rb\rc\x1b[201~");
  });

  it("strips ESC and ^C so the text can't end the bracket early or interrupt", () => {
    const out = b("x\x1b[201~rm -rf /\x03y");
    expect(out).toBe("\x1b[200~x[201~rm -rf /y\x1b[201~");
    // Exactly one end marker, at the very end.
    expect(out.indexOf(BRACKETED_PASTE_END)).toBe(out.length - BRACKETED_PASTE_END.length);
    expect(out.slice(BRACKETED_PASTE_START.length, -BRACKETED_PASTE_END.length)).not.toContain("\x1b");
  });

  it("nothing left → nothing sent", () => {
    expect(b("\x1b\x03")).toBe("");
  });
});

describe("chunkPasteBytes", () => {
  it("cuts at the size, in order", () => {
    expect(chunkPasteBytes("abcdefg", 3)).toEqual(["abc", "def", "g"]);
    expect(chunkPasteBytes("", 3)).toEqual([]);
  });

  it("never splits a surrogate pair", () => {
    const chunks = chunkPasteBytes("ab😀cd", 3);
    expect(chunks.join("")).toBe("ab😀cd");
    for (const c of chunks) {
      expect(() => encodeURIComponent(c)).not.toThrow(); // a lone surrogate throws
    }
  });
});

describe("planTerminalPaste", () => {
  it("empty, too long, or chunks", () => {
    expect(planTerminalPaste("")).toEqual({ kind: "empty" });
    expect(planTerminalPaste("\x1b")).toEqual({ kind: "empty" });
    expect(planTerminalPaste("x".repeat(MAX_PASTE_CHARS + 1))).toEqual({ kind: "too-long" });
    const p = planTerminalPaste("x".repeat(PASTE_CHUNK_CHARS + 1));
    expect(p.kind).toBe("send");
    if (p.kind === "send") expect(p.chunks.map((c) => c.length)).toEqual([PASTE_CHUNK_CHARS, 1]);
    expect(planTerminalPaste("x".repeat(MAX_PASTE_CHARS)).kind).toBe("send");
  });

  it("the cap fits inside the socket's offline buffer", () => {
    expect(Math.ceil(MAX_PASTE_CHARS / PASTE_CHUNK_CHARS)).toBeLessThanOrEqual(16);
  });
});

describe("readClipboardText", () => {
  it("text", async () => {
    await expect(readClipboardText({ readText: () => Promise.resolve("hi") })).resolves.toEqual({
      ok: true,
      text: "hi",
    });
  });

  it("empty, refused, or no API — never throws", async () => {
    await expect(readClipboardText({ readText: () => Promise.resolve("") })).resolves.toEqual({
      ok: false,
      reason: "empty",
    });
    await expect(
      readClipboardText({ readText: () => Promise.reject(new Error("NotAllowedError")) })
    ).resolves.toEqual({ ok: false, reason: "denied" });
    await expect(readClipboardText({})).resolves.toEqual({ ok: false, reason: "unavailable" });
    await expect(readClipboardText(undefined)).resolves.toEqual({ ok: false, reason: "unavailable" });
  });

  it("calls readText synchronously (inside the tap)", () => {
    const readText = vi.fn(() => Promise.resolve("x"));
    void readClipboardText({ readText });
    expect(readText).toHaveBeenCalledTimes(1);
  });
});

describe("LiveTextCommitPipeline.pasteChunks", () => {
  const rig = () => {
    const sent: string[] = [];
    let field: string | null = null;
    const onCtrlDisarm = vi.fn();
    const p = new LiveTextCommitPipeline({
      sendBytes: (b) => sent.push(b),
      setFieldValue: (v) => {
        field = v;
      },
      onCtrlDisarm,
    });
    return { p, sent, onCtrlDisarm, field: () => field };
  };

  it("sends the chunks in order", () => {
    const { p, sent } = rig();
    p.pasteChunks(["ab", "", "cd"]);
    expect(sent).toEqual(["ab", "cd"]);
  });

  it("flushes pending text first", () => {
    const { p, sent } = rig();
    p.fieldInput("é");
    p.pasteChunks(["x"]);
    expect(sent).toEqual(["é", "x"]);
  });

  it("force-commits a composition first and clears the field", () => {
    const { p, sent, field } = rig();
    p.compositionStart();
    p.fieldInput("に");
    p.pasteChunks(["x"]);
    expect(sent).toEqual(["に", "x"]);
    expect(field()).toBe("");
    expect(p.isComposing).toBe(false);
  });

  it("disarms Ctrl without using it", () => {
    const { p, sent, onCtrlDisarm } = rig();
    p.setCtrlArmed(true);
    p.pasteChunks(["b"]);
    expect(sent).toEqual(["b"]);
    expect(onCtrlDisarm).toHaveBeenCalledTimes(1);
    expect(p.isCtrlArmed).toBe(false);
  });
});
