import { describe, expect, it } from "vitest";
import {
  extrasFromRemembered,
  isOverlaySidecarSuffix,
  mergeSidecarTitles,
  nextSidecarAddr,
  parseCompanionSessions,
  sidecarLiveLabel,
  parseSidecarList,
  sidecarAddrFromSpawn,
  sidecarRenameTarget,
  sidecarSuffix,
  sidecarsFromSessions,
} from "./sidecarRows";

/** d9ba096 openSidecar always minted handle/1. */
function oldOpenSidecarAddr(addr: string): string {
  return `${addr.split("/")[0]}/1`;
}

describe("nextSidecarAddr", () => {
  it("the next unused sidecar is not always /1", () => {
    expect(oldOpenSidecarAddr("aspen")).toBe("aspen/1");
    expect(oldOpenSidecarAddr("ai-trading-platform")).toBe("ai-trading-platform/1");
    expect(nextSidecarAddr("aspen", [])).toBe("aspen/1");
    expect(nextSidecarAddr("aspen", ["aspen/1"])).toBe("aspen/2");
    expect(nextSidecarAddr("aspen", ["aspen/1"])).not.toBe(oldOpenSidecarAddr("aspen"));
    expect(nextSidecarAddr("aspen", ["aspen/1", "aspen/2"])).toBe("aspen/3");
    expect(nextSidecarAddr("aspen", ["aspen/reviewer"])).toBe("aspen/1");
    expect(nextSidecarAddr("ai-trading-platform", ["ai-trading-platform/1"])).toBe(
      "ai-trading-platform/2"
    );
  });
});

describe("sidecarsFromSessions", () => {
  const aspen = { path: "/Users/Bob/Aspen", name: "aspen", addr: "aspen" };
  const trading = {
    path: "/Users/Bob/AI Projects/Trading",
    name: "AI Trading Platform",
    addr: "ai-trading-platform",
  };

  it("lists real server sidecars with the workspace name and the session title", () => {
    const rows = sidecarsFromSessions(
      [
        {
          cwd: "/Users/Bob/Aspen",
          agentName: "1",
          label: "1",
          isMainChat: false,
        },
        {
          cwd: "/Users/Bob/AI Projects/Trading",
          agentName: "1",
          label: "1",
          isMainChat: false,
        },
        {
          cwd: "/Users/Bob/Aspen",
          agentName: "aspen",
          label: "main chat tab",
          isMainChat: true,
        },
      ],
      [aspen, trading]
    );
    expect(rows).toEqual([
      { addr: "aspen/1", path: aspen.path, name: "aspen", chatTitle: "1" },
      {
        addr: "ai-trading-platform/1",
        path: trading.path,
        name: "AI Trading Platform",
        chatTitle: "1",
      },
    ]);
    expect(rows[0].name).not.toBe("aspen / 1");
    expect(rows[0].chatTitle).not.toBe(rows[0].name);
  });

  it("does not invent a sidecar when the session list is empty", () => {
    expect(sidecarsFromSessions([], [aspen])).toEqual([]);
  });

  it("skips a session with no agentName rather than guessing /1", () => {
    expect(
      sidecarsFromSessions(
        [{ cwd: aspen.path, label: "mystery", isMainChat: false }],
        [aspen]
      )
    ).toEqual([]);
  });

  it("a desktop tab session is not listed as an overlay chat", () => {
    const rows = sidecarsFromSessions(
      [
        {
          cwd: aspen.path,
          agentName: "1",
          label: "1",
          isMainChat: false,
        },
        {
          cwd: aspen.path,
          agentName: "tab-dda4b7a4-08f4-4e85-8001-2b5bb9592cf7",
          label: "Get the grok code installed.",
          isMainChat: false,
        },
        {
          cwd: aspen.path,
          agentName: "20bb835b-2741-49b1-901d-2733f7c830:hb:project-drive",
          label: "20bb835b-2741-49b1-901d-2733f7c830:hb:project-drive",
          isMainChat: false,
        },
        {
          cwd: aspen.path,
          agentName: "tab-beeb4d79-43c3-48f3-aa4e-cc28801eec13",
          label: "tab-beeb4d79-43c3-48f3-aa4e-cc28801eec13",
          isMainChat: false,
        },
      ],
      [aspen]
    );
    expect(rows.map((r) => r.addr)).toEqual(["aspen/1"]);
    expect(rows.some((r) => (r.addr || "").includes("tab-"))).toBe(false);
    expect(rows.some((r) => (r.addr || "").includes(":hb:"))).toBe(false);
  });
});

describe("isOverlaySidecarSuffix", () => {
  it("keeps overlay suffixes and drops desktop tab ids", () => {
    expect(isOverlaySidecarSuffix("1")).toBe(true);
    expect(isOverlaySidecarSuffix("2")).toBe(true);
    expect(isOverlaySidecarSuffix("reviewer")).toBe(true);
    expect(isOverlaySidecarSuffix("tab-dda4b7a4-08f4-4e85-8001-2b5bb9592cf7")).toBe(
      false
    );
    expect(
      isOverlaySidecarSuffix("20bb835b-2741-49b1-901d-2733f7c830:hb:project-drive")
    ).toBe(false);
  });
});

describe("parseCompanionSessions", () => {
  it("accepts a bare array or {sessions:[]}", () => {
    expect(parseCompanionSessions([{ agentName: "1" }])).toEqual([{ agentName: "1" }]);
    expect(parseCompanionSessions({ sessions: [{ agentName: "2" }] })).toEqual([
      { agentName: "2" },
    ]);
    expect(parseCompanionSessions({ ok: true })).toBeNull();
    expect(parseCompanionSessions(null)).toBeNull();
  });
});

describe("sidecarAddrFromSpawn", () => {
  it("uses the server's agentName, not the suffix asked for", () => {
    expect(sidecarAddrFromSpawn("k2", "1", { agentName: "3" })).toBe("k2/3");
    expect(sidecarAddrFromSpawn("k2", "1", { agentName: "k2/3" })).toBe("k2/3");
  });

  it("an older server (no sidecarSpawnAddress) never reads address", () => {
    expect(sidecarAddrFromSpawn("k2", "1", { agentName: "3", address: "k2/4" })).toBe("k2/3");
  });

  it("with sidecarSpawnAddress the address is used as-is, never agentName", () => {
    expect(sidecarAddrFromSpawn("k2", "1", { agentName: "tab-pg", address: "k2/39" }, true)).toBe("k2/39");
  });

  it("with sidecarSpawnAddress a missing or malformed address is null", () => {
    for (const address of [undefined, "", "k2", "k2/", "/4", "k2/4/5", "k2/tab-x", 7]) {
      expect(sidecarAddrFromSpawn("k2", "1", { agentName: "tab-pg", address }, true)).toBeNull();
    }
  });

  it("falls back to the asked suffix only when the answer names nothing", () => {
    expect(sidecarAddrFromSpawn("k2", "1", { agentName: "" })).toBe("k2/1");
    expect(sidecarAddrFromSpawn("k2", "1", undefined)).toBe("k2/1");
  });
});

describe("parseSidecarList", () => {
  it("reads address, state, harness and sessionId, dropping rows without an address", () => {
    expect(
      parseSidecarList({
        ok: true,
        sidecars: [
          { address: "k2/1", handle: "1", harness: "codex", state: "asleep", sessionId: null },
          { address: "k2/2", harness: 5, state: "weird", sessionId: "pty-2" },
          { address: null, state: "asleep" },
          "junk",
        ],
      })
    ).toEqual([
      { address: "k2/1", state: "asleep", harness: "codex", sessionId: null },
      { address: "k2/2", state: null, harness: null, sessionId: "pty-2" },
    ]);
  });

  it("is null for an answer of another shape", () => {
    expect(parseSidecarList({ ok: true })).toBeNull();
    expect(parseSidecarList(null)).toBeNull();
  });
});

describe("sidecarSuffix", () => {
  it("takes the part after the workspace handle", () => {
    expect(sidecarSuffix("aspen/1")).toBe("1");
    expect(sidecarSuffix("sales/reviewer")).toBe("reviewer");
    expect(sidecarSuffix("aspen")).toBe("");
  });
});

describe("mergeSidecarTitles", () => {
  it("live session labels win over join-derived suffix titles", () => {
    const rows = mergeSidecarTitles(
      [
        { addr: "skin-test-a/qa088", chatTitle: "qa088" },
        { addr: "skin-test-a", chatTitle: null },
      ],
      [
        {
          addr: "skin-test-a/qa088",
          path: "/ws",
          name: "Skin Test A",
          chatTitle: "Example Sidecar",
          tabId: "tab-1",
          projectId: "proj-1",
        },
      ]
    );
    expect(rows[0]).toMatchObject({
      addr: "skin-test-a/qa088",
      chatTitle: "Example Sidecar",
      tabId: "tab-1",
      projectId: "proj-1",
    });
    expect(rows[1].chatTitle).toBeNull();
  });
});

describe("sidecarRenameTarget", () => {
  it("uses the live PTY id and a real tab id", () => {
    expect(
      sidecarRenameTarget({
        addr: "skin-test-a/qa088",
        path: "/ws",
        sessions: [
          {
            cwd: "/ws",
            agentName: "qa088",
            isMainChat: false,
            tabId: "tab-qa088",
            projectId: "proj-skin",
            terminalId: "tid-qa088",
          },
        ],
        projects: [],
      })
    ).toEqual({
      terminalId: "tid-qa088",
      projectId: "proj-skin",
      tabId: "tab-qa088",
    });
  });

  it("does not use the overlay suffix as a tab id", () => {
    expect(
      sidecarRenameTarget({
        addr: "skin-test-a/qa088",
        path: "/ws",
        sessions: [
          {
            cwd: "/ws",
            agentName: "qa088",
            isMainChat: false,
            terminalId: "tid-qa088",
            label: "qa088",
          },
        ],
        projects: [{ id: "proj-skin", path: "/ws" }],
      })
    ).toEqual({ terminalId: "tid-qa088", projectId: "proj-skin" });
  });

  it("is null when there is no live PTY and no real tab id", () => {
    expect(
      sidecarRenameTarget({
        addr: "skin-test-a/qa088",
        path: "/ws",
        sessions: [],
        projects: [{ id: "proj-skin", path: "/ws" }],
      })
    ).toBeNull();
  });
});

describe("sidecarLiveLabel", () => {
  it("is the session label, not the agent name, when both exist", () => {
    expect(
      sidecarLiveLabel({
        agentName: "qa088",
        label: "qa118",
        isMainChat: false,
      })
    ).toBe("qa118");
  });
});

describe("extrasFromRemembered", () => {
  const aspen = { path: "/Users/Bob/Aspen", name: "aspen", addr: "aspen" };

  it("keeps an overlay sidecar after the Mac tab is gone", () => {
    const already = new Set<string>();
    const extra = extrasFromRemembered(
      [{ addr: "aspen/1", path: "/Users/Bob/Aspen", name: "aspen", chatTitle: "1" }],
      already,
      [aspen]
    );
    expect(extra).toEqual([
      { addr: "aspen/1", path: "/Users/Bob/Aspen", name: "aspen", chatTitle: "1" },
    ]);
  });

  it("does not duplicate a sidecar the session list already has", () => {
    const already = new Set(["aspen/1"]);
    expect(
      extrasFromRemembered(
        [{ addr: "aspen/1", path: "/Users/Bob/Aspen", name: "aspen", chatTitle: "1" }],
        already,
        [aspen]
      )
    ).toEqual([]);
  });

  it("does not restore a desktop PTY suffix or a workspace with no main chat", () => {
    expect(
      extrasFromRemembered(
        [{ addr: "aspen/tab-abc", path: "/Users/Bob/Aspen", name: "aspen", chatTitle: "tab" }],
        new Set(),
        [aspen]
      )
    ).toEqual([]);
    expect(
      extrasFromRemembered(
        [{ addr: "gone/1", path: "/tmp/gone", name: "gone", chatTitle: "1" }],
        new Set(),
        [aspen]
      )
    ).toEqual([]);
  });
});
