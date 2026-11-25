// The DM call gate (K2 0.46.18, `dm-call-voice-session-v1`): before it, K2
// joined a DM call under another Sew session and Sew refused the phone's
// enrolment, so a DM call from here always failed. Read from the boot
// memory; never assumed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
// `/boot-status` reads: the memory as left, after `boot.onRead`.
const boot = vi.hoisted(() => ({ onRead: null as null | ((serverId: string) => void), reads: [] as string[] }));
vi.mock("../../api/scope", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../api/scope")>();
  return {
    ...orig,
    ensureBootStatus: async (scope: { id: string }, maxAgeMs?: number) => {
      const known = orig.bootInfoFor(scope.id);
      if (known && Date.now() - known.at < (maxAgeMs ?? orig.BOOT_STATUS_MAX_AGE_MS)) return known;
      boot.reads.push(scope.id);
      boot.onRead?.(scope.id);
      return orig.bootInfoFor(scope.id);
    },
  };
});

import { __resetScopesForTests, noteBootStatus } from "../../api/scope";
import {
  DM_CALL_GATE_RECHECK_MS,
  FEATURE_DM_CALL_VOICE_SESSION,
  dmCallSupportNow,
  dmCallsSupported,
  readDmCallSupport,
} from "./dmCallGate";

const KEY = "dm-call-voice-session-v1";

beforeEach(() => {
  __resetScopesForTests();
  boot.onRead = null;
  boot.reads.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the DM call gate", () => {
  it("is the key K2 0.46.18 lists", () => {
    expect(FEATURE_DM_CALL_VOICE_SESSION).toBe(KEY);
  });

  it("yes with the key, no without it, unknown before /boot-status is read", () => {
    expect(dmCallSupportNow("s1")).toBe("unknown");
    expect(dmCallsSupported("s1")).toBe(false);
    noteBootStatus("s1", { phase: "ready", features: ["home-chat-v1"] });
    expect(dmCallSupportNow("s1")).toBe("no");
    expect(dmCallsSupported("s1")).toBe(false);
    noteBootStatus("s1", { phase: "ready", features: ["home-chat-v1", KEY] });
    expect(dmCallSupportNow("s1")).toBe("yes");
    expect(dmCallsSupported("s1")).toBe(true);
    // Per server: another one's key isn't this one's.
    expect(dmCallSupportNow("s2")).toBe("unknown");
  });

  it("an older daemon with no features list: no; a stranger's view without one: unknown", () => {
    noteBootStatus("s1", { phase: "ready", version: "0.46.17" });
    expect(dmCallSupportNow("s1")).toBe("no");
    noteBootStatus("s2", { phase: "ready", view: "public" });
    expect(dmCallSupportNow("s2")).toBe("unknown");
  });

  it("no server: no", () => {
    expect(dmCallSupportNow("")).toBe("no");
    expect(dmCallSupportNow(null)).toBe("no");
  });

  it("a yes is used as is; a fresh no isn't read again", async () => {
    noteBootStatus("s1", { phase: "ready", features: [KEY] });
    expect(await readDmCallSupport("s1")).toBe("yes");
    noteBootStatus("s2", { phase: "ready", features: [] });
    expect(await readDmCallSupport("s2")).toBe("no");
    expect(boot.reads).toEqual([]);
  });

  it("a no older than the recheck window is read again (a server that just updated)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    noteBootStatus("s1", { phase: "ready", features: [] });
    vi.setSystemTime(Date.now() + DM_CALL_GATE_RECHECK_MS + 1);
    boot.onRead = (id) => noteBootStatus(id, { phase: "ready", features: [KEY] });
    expect(await readDmCallSupport("s1")).toBe("yes");
    expect(boot.reads).toEqual(["s1"]);
  });

  it("unknown is read; a read that fails stays unknown", async () => {
    expect(await readDmCallSupport("s1")).toBe("unknown");
    expect(boot.reads).toEqual(["s1"]);
    boot.onRead = (id) => noteBootStatus(id, { phase: "ready", features: [] });
    expect(await readDmCallSupport("s2")).toBe("no");
  });
});
