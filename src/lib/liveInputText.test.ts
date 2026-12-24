import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTextCommitPipeline } from "./liveInputText";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function rig() {
  const sent: string[] = [];
  const onCtrlDisarm = vi.fn();
  const onAltDisarm = vi.fn();
  let field = "";
  const p = new LiveTextCommitPipeline({
    sendBytes: (b) => sent.push(b),
    setFieldValue: (v) => (field = v),
    onCtrlDisarm,
    onAltDisarm,
  });
  return { p, sent, onCtrlDisarm, onAltDisarm, field: () => field };
}

describe("LiveTextCommitPipeline sticky Alt", () => {
  it("the next character goes out once, after an ESC, in one send; then typing is plain", () => {
    const { p, sent, onAltDisarm, onCtrlDisarm, field } = rig();
    p.setAltArmed(true);
    p.fieldInput("B");
    expect(sent).toEqual(["\x1bB"]);
    expect(field()).toBe("");
    expect(p.isAltArmed).toBe(false);
    expect(onAltDisarm).toHaveBeenCalledTimes(1);
    expect(onCtrlDisarm).not.toHaveBeenCalled();
    p.fieldInput("B");
    expect(sent).toEqual(["\x1bB", "B"]);
  });

  it("with Ctrl too: ESC and the control byte, both disarmed", () => {
    const { p, sent, onAltDisarm, onCtrlDisarm } = rig();
    p.setCtrlArmed(true);
    p.setAltArmed(true);
    p.fieldInput("b");
    expect(sent).toEqual(["\x1b\x02"]);
    expect([p.isCtrlArmed, p.isAltArmed]).toEqual([false, false]);
    expect(onCtrlDisarm).toHaveBeenCalledTimes(1);
    expect(onAltDisarm).toHaveBeenCalledTimes(1);
  });

  it("a composition: only its end sends, and the letter never lands", () => {
    const { p, sent } = rig();
    p.setAltArmed(true);
    p.compositionStart();
    p.fieldInput("b");
    expect(sent).toEqual([]);
    p.compositionEnd("b");
    vi.runAllTimers();
    expect(sent).toEqual(["\x1bb"]);
  });

  it("an autocorrected word: the first letter takes Alt, the rest goes plainly", () => {
    const { p, sent } = rig();
    p.setAltArmed(true);
    p.fieldInput("the ");
    expect(sent).toEqual(["\x1bt", "he "]);
  });

  it("a smart dash is not one key: it goes as the two hyphens it stands for, and Alt disarms", () => {
    const { p, sent } = rig();
    p.setAltArmed(true);
    p.fieldInput("\u2014");
    expect(sent).toEqual(["--"]);
    expect(p.isAltArmed).toBe(false);
  });

  it("text deferred before arming goes first", () => {
    const { p, sent } = rig();
    p.fieldInput("é");
    p.setAltArmed(true);
    p.fieldInput("éb");
    vi.runAllTimers();
    expect(sent).toEqual(["é", "\x1bb"]);
  });

  it("a control byte and a paste disarm it", () => {
    for (const use of [
      (p: LiveTextCommitPipeline) => p.controlBytes("\x03"),
      (p: LiveTextCommitPipeline) => p.pasteChunks(["ls"]),
    ]) {
      const { p, onAltDisarm } = rig();
      p.setAltArmed(true);
      use(p);
      expect(p.isAltArmed).toBe(false);
      expect(onAltDisarm).toHaveBeenCalledTimes(1);
    }
  });
});

describe("LiveTextCommitPipeline.typeKey (the row's characters)", () => {
  it("sends the character plainly, after pending text", () => {
    const { p, sent } = rig();
    p.fieldInput("é");
    p.typeKey("/");
    vi.runAllTimers();
    expect(sent).toEqual(["é", "/"]);
  });

  it("takes an armed Ctrl or Alt like a typed character", () => {
    const { p, sent } = rig();
    p.setAltArmed(true);
    p.typeKey("/");
    p.setCtrlArmed(true);
    p.typeKey("\\");
    p.setCtrlArmed(true);
    p.typeKey("{");
    expect(sent).toEqual(["\x1b/", "\x1c", "{"]);
    expect(p.isCtrlArmed).toBe(false);
  });
});
