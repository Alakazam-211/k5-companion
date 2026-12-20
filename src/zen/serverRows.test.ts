// buildServerRows `addresses`: every agent address on a server, only when
// the read was complete (the share sheet deletes suggestions of addresses
// not in it, so a partial read must say nothing).
import { describe, expect, it } from "vitest";
import { buildServerRows, type ServerRowsInput } from "./serverRows";

const PROJECTS = [
  { id: "pk", name: "K5 Companion", handle: "k5-companion", path: "/srv/companion" },
  { id: "ph", name: "Helper", handle: "helper", path: "/srv/helper" },
  { id: "pn", name: "No Agent Yet", handle: "new-one", path: "/srv/new" },
];
const AGENTS = {
  ok: true,
  agents: [
    { name: "k5-companion", path: "/srv/companion", mode: "pod", enabled: true, live: true },
    { name: "helper", path: "/srv/helper", mode: "pod", enabled: true, live: true },
  ],
};

function input(over: Partial<ServerRowsInput> = {}): ServerRowsInput {
  return {
    rAgents: { ok: true, data: AGENTS },
    rProjects: { ok: true, data: PROJECTS },
    rGroups: { ok: true, data: [] },
    rSessions: { ok: true, data: [] },
    remembered: [],
    ...over,
  };
}

function addresses(over: Partial<ServerRowsInput> = {}): string[] | null | undefined {
  const r = buildServerRows(input(over));
  return r.ok ? r.addresses : undefined;
}

describe("the addresses a complete read lists", () => {
  it("every row's address, every workspace handle (one without an agent too) and every agent name", () => {
    expect(addresses()?.sort()).toEqual(["helper", "k5-companion", "new-one"]);
  });

  it("groups and session reads don't matter", () => {
    expect(addresses({ rGroups: { ok: false, error: "x" }, rSessions: { ok: false, error: "x" } })?.sort()).toEqual([
      "helper",
      "k5-companion",
      "new-one",
    ]);
  });

  it("a failed or unreadable agent list: none", () => {
    expect(addresses({ rAgents: { ok: false, error: "down" } })).toBeNull();
    expect(addresses({ rAgents: { ok: true, data: [] } })).toBeNull();
  });

  it("a failed or unreadable workspace list: none", () => {
    expect(addresses({ rProjects: { ok: false, error: "down" } })).toBeNull();
    expect(addresses({ rProjects: { ok: true, data: { ok: true, agents: [] } } })).toBeNull();
  });

  it("an agent that didn't join its workspace still keeps its name", () => {
    const agents = { ok: true, agents: [...AGENTS.agents, { name: "lost", path: "/srv/lost", mode: "pod", enabled: true, live: true }] };
    expect(addresses({ rAgents: { ok: true, data: agents } })?.sort()).toEqual(["helper", "k5-companion", "lost", "new-one"]);
  });

  it("a renamed agent (a new handle) lists only the new address", () => {
    const projects = PROJECTS.map((p) => (p.id === "pk" ? { ...p, handle: "k5-companion" } : p));
    expect(addresses({ rProjects: { ok: true, data: projects } })).not.toContain("k2-companion");
  });
});
