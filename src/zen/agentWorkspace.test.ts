import { describe, expect, it } from "vitest";
import {
  parseApiKeyNames,
  parseAppHistory,
  parseApps,
  parseConnections,
  parseHeartbeats,
  parseInboxCount,
  parsePublished,
  parseReminders,
  parseWorktrees,
  sectionView,
} from "./agentWorkspace";

const titles = (items: { title: string }[]) => items.map((i) => i.title);
const subs = (items: { sub?: string }[]) => items.map((i) => i.sub);
const JUNK: unknown[] = [null, undefined, 3, "x", {}, { nope: [1] }, [null, 4, "s"]];

describe("Workspace tab parsers", () => {
  it("every parser takes an unknown shape as empty, never throws", () => {
    for (const j of JUNK) {
      expect(parseHeartbeats(j)).toEqual([]);
      expect(parseReminders(j)).toEqual([]);
      expect(parseConnections(j)).toEqual([]);
      expect(parseApps(j)).toEqual([]);
      expect(parseAppHistory(j)).toEqual([]);
      expect(parsePublished(j, j)).toEqual([]);
      expect(parseApiKeyNames(j, { name: "Alpha" })).toEqual([]);
      expect(parseWorktrees({ workspaces: j })).toEqual([]);
    }
    expect(parseInboxCount("x")).toBeNull();
  });

  it("heartbeats: name, frequency, off and archived", () => {
    const live = parseHeartbeats([{ name: "triage", frequency: "hourly", enabled: true }, { name: "nightly", enabled: 0 }, { frequency: "daily" }]);
    expect(titles(live)).toEqual(["triage", "nightly"]);
    expect(subs(live)).toEqual(["hourly", "Off"]);
    expect(subs(parseHeartbeats([{ name: "old" }], true))).toEqual(["Archived"]);
  });

  it("reminders: text, when it fires while pending, else how it ended", () => {
    const r = parseReminders([
      { name: "r1", text: "Check the build", state: "pending", fireAt: "2030-01-01T09:00:00Z" },
      { name: "r2", text: "", state: "fired" },
    ]);
    expect(titles(r)).toEqual(["Check the build", "r2"]);
    expect(subs(r)).toEqual(["Reminder · 2030-01-01T09:00:00Z", "Reminder · fired"]);
  });

  it("connections: local peers and another server's agents", () => {
    const c = parseConnections({
      connections: [
        { projectName: "Beta", reachable: true, remote: false },
        { projectName: "Gamma", reachable: false },
        { remote: true, agent: "delta", address: "delta@example.invalid", host: "example.invalid" },
      ],
    });
    expect(titles(c)).toEqual(["Beta", "Gamma", "delta"]);
    expect(subs(c)).toEqual(["Connected", "Unreachable", "Another server · example.invalid"]);
  });

  it("apps and their deploys", () => {
    const a = parseApps({ apps: [{ appId: "shop", state: "live" }, { state: "x" }] });
    expect(a.map((x) => [x.appId, x.title, x.sub])).toEqual([["shop", "shop", "live"]]);
    const h = parseAppHistory({ deployments: [{ toSeed: "abcdef0123456789", kind: "deploy", result: "ok", actor: "alpha" }] });
    expect(titles(h)).toEqual(["abcdef012345 deploy · ok"]);
    expect(subs(h)).toEqual(["by alpha"]);
  });

  it("published services, then leftovers", () => {
    const p = parsePublished(
      { services: [{ name: "web", status: "running", url: "https://web.example.invalid" }, { name: "shop", cmd: "(app)", status: "stopped" }] },
      { leftovers: [{ label: "old", target: "localhost:3000", url: "" }] }
    );
    expect(titles(p)).toEqual(["web", "shop", "old"]);
    expect(subs(p)).toEqual(["running · https://web.example.invalid", "App · stopped", "Left over → localhost:3000"]);
  });

  it("API keys: names only, for this workspace, not revoked", () => {
    const k = parseApiKeyNames(
      {
        keys: [
          { id: "1", label: "ci", allowedWorkspaces: '["alpha"]', keySet: true },
          { id: "2", label: "", allowedWorkspaces: "*" },
          { id: "3", label: "beta-only", allowedWorkspaces: '["Beta"]' },
          { id: "4", label: "revoked", allowedWorkspaces: "*", revokedAt: 10 },
          { id: "5", label: "none", allowedWorkspaces: null },
        ],
      },
      { name: "Alpha", path: "/w/alpha" }
    );
    expect(k.map((i) => i.title)).toEqual(["ci", "(no label)"]);
    expect(k.every((i) => Object.keys(i).sort().join() === "key,title")).toBe(true);
    // No name: the folder.
    expect(titles(parseApiKeyNames({ keys: [{ label: "x", allowedWorkspaces: '["alpha"]' }] }, { path: "/w/alpha/" }))).toEqual(["x"]);
  });

  it("worktrees: not the main checkout; the agent/<x>/ prefix dropped", () => {
    const w = parseWorktrees({
      workspaces: [
        { type: "main", name: "main", worktreePath: "/w/a" },
        { type: "worktree", name: "agent/alpha/fix", branch: "fix", worktreePath: "/w/a-fix" },
        { type: "worktree", name: "", branch: "spike", worktreePath: "/w/a-spike" },
        { type: "worktree", name: "no-path" },
      ],
    });
    expect(titles(w)).toEqual(["fix", "spike"]);
  });

  it("inbox: a count", () => {
    expect(parseInboxCount([{}, {}, {}])).toBe(3);
    expect(parseInboxCount({ items: [{}] })).toBe(1);
  });

  it("a section: hidden only when every read was a 403", () => {
    expect(sectionView([{ state: "forbidden" }, { state: "forbidden" }])).toBe("hidden");
    expect(sectionView([{ state: "forbidden" }, { state: "ok", data: [] }])).toBe("ok");
    expect(sectionView([{ state: "error" }])).toBe("error");
    expect(sectionView([{ state: "forbidden" }, { state: "error" }])).toBe("error");
    expect(sectionView([{ state: "loading" }, { state: "ok", data: [] }])).toBe("loading");
  });
});
