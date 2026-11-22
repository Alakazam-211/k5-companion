// Pictures by rev (`project-icons-rev-v1`) on the wire: `?icons=rev` on
// the two lists (exactly once), `If-None-Match` / 304 / ETag on the two
// picture routes, and the same requests as before without the feature.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (...args: unknown[]) => tauriFetch(...args),
}));

import { getCliProjectsList, getProjectIcon } from "./client";
import { fetchProjectGroupIcon, fetchProjectGroups } from "./projectGroups";
import { etagRev } from "./pictureRequest";
import { __resetScopesForTests, noteBootStatus, scopeFor } from "./scope";
import { useServersStore } from "../stores/servers";

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  const h = new Map(Object.entries({ "content-type": "application/json", ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k: string) => h.get(k.toLowerCase()) ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

const urlOf = (i = 0) => String(tauriFetch.mock.calls[i][0]);
const headersOf = (i = 0) => (tauriFetch.mock.calls[i][1] as { headers: Record<string, string> }).headers;
const count = (s: string, part: string) => s.split(part).length - 1;

beforeEach(() => {
  tauriFetch.mockReset();
  __resetScopesForTests();
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "t", url: "https://alice.k2.example", username: "u", rememberPassword: false }],
    activeServerId: "s1",
    tokens: { s1: "tok" },
  });
});

afterEach(() => {
  useServersStore.setState({ servers: [], activeServerId: null, tokens: {} });
});

describe("capability off: the requests as before", () => {
  it("lists without icons=rev", async () => {
    tauriFetch.mockResolvedValue(answer(200, [{ id: "p1", path: "/srv/a", iconUrl: "data:image/png;base64,AA" }]));
    const r = await getCliProjectsList(scopeFor("s1"));
    expect(urlOf()).toBe("https://alice.k2.example/cli/projects/list");
    expect((r.data as Array<{ iconUrl: string }>)[0].iconUrl).toBe("data:image/png;base64,AA");
    tauriFetch.mockResolvedValue(answer(200, { ok: true, groups: [] }));
    await fetchProjectGroups(scopeFor("s1"));
    expect(urlOf(1)).toBe("https://alice.k2.example/cli/project-group/list");
  });

  it("asks get-icon and the group icon with no If-None-Match", async () => {
    tauriFetch.mockResolvedValue(answer(200, { found: true, dataUrl: "data:image/png;base64,AA" }));
    const r = await getProjectIcon(scopeFor("s1"), "/srv/a b", "p1");
    expect(urlOf()).toBe("https://alice.k2.example/cli/projects/get-icon?path=%2Fsrv%2Fa%20b&project_id=p1");
    expect(headersOf()).not.toHaveProperty("If-None-Match");
    expect(r).toMatchObject({ ok: true, data: { found: true, dataUrl: "data:image/png;base64,AA" }, etag: null });
    tauriFetch.mockResolvedValue(answer(200, { ok: true, found: false, dataUrl: null }));
    const g = await fetchProjectGroupIcon(scopeFor("s1"), "g1");
    expect(urlOf(1)).toBe("https://alice.k2.example/cli/project-group/icon?group=g1");
    expect(headersOf(1)).not.toHaveProperty("If-None-Match");
    expect(g).toEqual({ ok: true, data: { found: false, dataUrl: null }, etag: null });
  });
});

describe("capability on (project-icons-rev-v1)", () => {
  beforeEach(() => {
    noteBootStatus("s1", { version: "0.46.17", features: ["project-icons-rev-v1"] });
  });

  it("lists with icons=rev exactly once; rows carry iconRev and no iconUrl", async () => {
    tauriFetch.mockResolvedValue(answer(200, [{ id: "p1", path: "/srv/a", iconRev: "v1" }]));
    const r = await getCliProjectsList(scopeFor("s1"));
    expect(urlOf()).toBe("https://alice.k2.example/cli/projects/list?icons=rev");
    expect(count(urlOf(), "icons=")).toBe(1);
    expect((r.data as Array<Record<string, unknown>>)[0]).not.toHaveProperty("iconUrl");
    tauriFetch.mockResolvedValue(answer(200, { ok: true, groups: [{ id: "g1", name: "Team", iconRev: "gv1" }] }));
    const g = await fetchProjectGroups(scopeFor("s1"));
    expect(urlOf(1)).toBe("https://alice.k2.example/cli/project-group/list?icons=rev");
    expect(count(urlOf(1), "icons=")).toBe(1);
    expect(g.data?.[0].iconRev).toBe("gv1");
  });

  it("sends If-None-Match; a 304 is 'keep yours'", async () => {
    tauriFetch.mockResolvedValue(answer(304, undefined, { etag: '"v1"' }));
    const r = await getProjectIcon(scopeFor("s1"), "/srv/a", "p1", "v1");
    expect(headersOf()["If-None-Match"]).toBe("v1");
    expect(r).toEqual({ ok: true, notModified: true, etag: "v1" });
    tauriFetch.mockResolvedValue(answer(304, undefined, { etag: "gv1" }));
    const g = await fetchProjectGroupIcon(scopeFor("s1"), "g1", "gv1");
    expect(headersOf(1)["If-None-Match"]).toBe("gv1");
    expect(g).toEqual({ ok: true, notModified: true, etag: "gv1" });
  });

  it("a 200 carries the new rev from its ETag", async () => {
    tauriFetch.mockResolvedValue(answer(200, { found: true, dataUrl: "data:image/png;base64,BB" }, { etag: 'W/"v2"' }));
    const r = await getProjectIcon(scopeFor("s1"), "/srv/a", "p1", "v1");
    expect(r).toMatchObject({ ok: true, data: { dataUrl: "data:image/png;base64,BB" }, etag: "v2" });
  });

  it("an error stays an error", async () => {
    tauriFetch.mockResolvedValue(answer(500, { error: "boom" }));
    const r = await getProjectIcon(scopeFor("s1"), "/srv/a", "p1", "v1");
    expect(r).toMatchObject({ ok: false, error: "boom", status: 500 });
  });
});

describe("etagRev", () => {
  it("strips quotes and the weak prefix", () => {
    expect(etagRev('"abc"')).toBe("abc");
    expect(etagRev('W/"abc"')).toBe("abc");
    expect(etagRev("abc")).toBe("abc");
    expect(etagRev("")).toBeNull();
    expect(etagRev(null)).toBeNull();
  });
});
