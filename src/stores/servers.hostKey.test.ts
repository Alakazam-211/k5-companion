// S0 guard rails (MS2, MS3 as amended by MA1–MA3): host key on every saved
// server, duplicate-key refusal on save, token holder wins on read,
// forget-on-rekey, and sign-in without switching the active server.

import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));

import {
  duplicateServer,
  loginAndSaveServer,
  onServerForget,
  serverForHostKey,
  serverHostKey,
  useServersStore,
  type ServerEntry,
  commitPairedSession,
} from "./servers";
import { ZONE_SITE_ERROR } from "../lib/hostCopy";

function entry(over: Partial<ServerEntry>): ServerEntry {
  return {
    id: "a",
    nickname: "A",
    url: "https://a.k2.dev",
    username: "u",
    rememberPassword: false,
    ...over,
  };
}

/** The `/boot-status` read before a hosted login: no answer (an older
 *  server says no more than that here). */
function noBoot() {
  fetchMock.mockRejectedValueOnce(new Error("Load failed"));
}

function okLogin(token: string) {
  noBoot();
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ token }),
    text: async () => JSON.stringify({ token }),
  });
}

const logins = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/cli/auth/login"));

beforeEach(() => {
  fetchMock.mockReset();
  useServersStore.setState({
    hydrated: true,
    servers: [],
    activeServerId: null,
    tokens: {},
    recovery: {},
  });
});

describe("hostKey on ServerEntry (MS2)", () => {
  it("is derived on save and survives a mixed-case, slash-y spelling", () => {
    expect(useServersStore.getState().upsertServer(entry({ url: "https://A.K2.dev" }))).toBe(true);
    const saved = useServersStore.getState().servers[0];
    expect(saved.hostKey).toBe("a.k2.dev");
    expect(serverHostKey({ url: "https://a.k2.dev:443" })).toBe("a.k2.dev");
  });
});

describe("duplicate refusal on save (MS2 / MA1)", () => {
  it("refuses a second entry for one server, however it is spelled", () => {
    const store = useServersStore.getState();
    expect(store.upsertServer(entry({ id: "a", url: "https://a.k2.dev" }))).toBe(true);
    expect(store.upsertServer(entry({ id: "b", url: "https://A.k2.dev:443" }))).toBe(false);
    expect(store.upsertServer(entry({ id: "c", url: "http://a.k2.dev" }))).toBe(true); // :80 is another server
    expect(useServersStore.getState().servers.map((s) => s.id)).toEqual(["a", "c"]);
    expect(duplicateServer(useServersStore.getState().servers, "a.k2.dev", null)?.id).toBe("a");
    expect(duplicateServer(useServersStore.getState().servers, "a.k2.dev", "a")).toBeNull();
  });

  it("refuses an edit onto another saved server's address", () => {
    const store = useServersStore.getState();
    store.upsertServer(entry({ id: "a", url: "https://a.k2.dev" }));
    store.upsertServer(entry({ id: "b", url: "https://b.k2.dev" }));
    expect(store.upsertServer(entry({ id: "b", url: "https://a.k2.dev/" }))).toBe(false);
    expect(useServersStore.getState().servers.find((s) => s.id === "b")?.url).toBe("https://b.k2.dev");
  });

  it("keeps saving entries that already shared a key before the rule", () => {
    useServersStore.setState({
      servers: [entry({ id: "a" }), entry({ id: "b", nickname: "B" })],
    });
    expect(useServersStore.getState().upsertServer(entry({ id: "b", nickname: "B2" }))).toBe(true);
  });

  it("loginAndSaveServer refuses a duplicate before minting a token", async () => {
    useServersStore.getState().upsertServer(entry({ id: "a", username: "riley" }));
    const r = await loginAndSaveServer({
      nickname: "",
      url: "A.k2.dev",
      username: "bob",
      password: "pw",
      rememberPassword: false,
    });
    expect(r).toEqual({ ok: false, error: "Already saved as A." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loginAndSaveServer signs the same user in again instead of duplicating", async () => {
    useServersStore.getState().upsertServer(entry({ id: "a", username: "u" }));
    okLogin("fresh");
    const r = await loginAndSaveServer({
      nickname: "A",
      url: "https://a.k2.dev/",
      username: "u",
      password: "pw",
      rememberPassword: false,
    });
    expect(r).toEqual({ ok: true, id: "a" });
    expect(useServersStore.getState().servers).toHaveLength(1);
    expect(useServersStore.getState().tokens.a).toBe("fresh");
  });
});

describe("token holder wins on read (MS2)", () => {
  it("prefers the entry with a token among old duplicates", () => {
    const state = {
      servers: [entry({ id: "a" }), entry({ id: "b" })],
      tokens: { b: "tok-b" } as Record<string, string>,
    };
    expect(serverForHostKey(state, "a.k2.dev")?.id).toBe("b");
    expect(serverForHostKey({ ...state, tokens: {} }, "a.k2.dev")?.id).toBe("a");
    expect(serverForHostKey(state, "nope.k2.dev")).toBeNull();
  });
});

describe("address edits (MS3 / MA2)", () => {
  it("an edit that changes the host key fires forget for that id; a same-key edit does not", () => {
    const seen: Array<[string, string]> = [];
    const off = onServerForget((id, reason) => seen.push([id, reason]));
    const store = useServersStore.getState();
    store.upsertServer(entry({ id: "a", url: "https://a.k2.dev" }));
    store.upsertServer(entry({ id: "a", url: "https://A.k2.dev/", nickname: "renamed" }));
    expect(seen).toEqual([]);
    store.upsertServer(entry({ id: "a", url: "https://z.k2.dev" }));
    expect(seen).toEqual([["a", "rekeyed"]]);
    expect(useServersStore.getState().servers[0].hostKey).toBe("z.k2.dev");
    store.removeServer("a");
    expect(seen).toEqual([
      ["a", "rekeyed"],
      ["a", "removed"],
    ]);
    off();
  });
});

describe("sign in without switching (MA3)", () => {
  it("activate:false saves + signs in but keeps the active server", async () => {
    const store = useServersStore.getState();
    store.upsertServer(entry({ id: "a" }));
    store.setActive("a");
    okLogin("tok-b");
    const r = await loginAndSaveServer({
      nickname: "B",
      url: "b.k2.dev",
      username: "u",
      password: "pw",
      rememberPassword: false,
      activate: false,
    });
    expect(r.ok).toBe(true);
    const s = useServersStore.getState();
    expect(s.activeServerId).toBe("a");
    const b = s.servers.find((x) => x.hostKey === "b.k2.dev");
    expect(b && s.tokens[b.id]).toBe("tok-b");
  });

  it("defaults to switching (the classic Login page)", async () => {
    useServersStore.getState().upsertServer(entry({ id: "a" }));
    useServersStore.getState().setActive("a");
    okLogin("tok-b");
    const r = await loginAndSaveServer({
      nickname: "B",
      url: "b.k2.dev",
      username: "u",
      password: "pw",
      rememberPassword: false,
    });
    expect(r.ok && useServersStore.getState().activeServerId).toBe(r.ok ? r.id : null);
  });
});

describe("one box under k2.dev and k5.dev: two saved servers, two sign-ins", () => {
  it("a k5.dev name is a new entry beside the k2.dev one", () => {
    const store = useServersStore.getState();
    expect(store.upsertServer(entry({ id: "a", url: "https://alice.k2.dev" }))).toBe(true);
    expect(store.upsertServer(entry({ id: "b", url: "https://alice.k5.dev" }))).toBe(true);
    expect(duplicateServer(useServersStore.getState().servers, "alice.k5.dev", null)?.id).toBe("b");
    expect(duplicateServer(useServersStore.getState().servers, "alice.k2.dev", null)?.id).toBe("a");
    expect(serverForHostKey(useServersStore.getState(), "alice.k5.dev")?.id).toBe("b");
  });

  it("signing in at the k5.dev name goes through its own edge and never reuses the k2.dev token", async () => {
    const store = useServersStore.getState();
    store.upsertServer(entry({ id: "a", url: "https://alice.k2.dev", username: "u" }));
    store.setToken("a", "tok-k2");
    okLogin("tok-k5");
    const r = await loginAndSaveServer({
      nickname: "",
      url: "alice.k5.dev",
      username: "u",
      password: "pw",
      rememberPassword: false,
    });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.id : "";
    expect(id).not.toBe("a");
    expect(String(logins()[0][0])).toBe("https://alice.app.k5.dev/cli/auth/login");
    // Never follows a redirect (a 307/308 would resend the password).
    expect(logins()[0][1].maxRedirections).toBe(0);
    const st = useServersStore.getState();
    expect(st.servers.map((s) => s.url)).toEqual(["https://alice.k2.dev", "https://alice.k5.dev"]);
    expect(st.tokens.a).toBe("tok-k2");
    expect(st.tokens[id]).toBe("tok-k5");
    // No request to the k5.dev name carried the k2.dev token.
    for (const [url, init] of fetchMock.mock.calls) {
      if (String(url).includes("k5.dev")) expect(JSON.stringify(init ?? {})).not.toContain("tok-k2");
    }
  });
});

describe("a k5.dev name that can't be reached yet", () => {
  const words = "Can't reach this server at its k5.dev address. It may be offline or not on K5 yet. Try alice.k2.dev.";
  const input = { nickname: "", username: "u", password: "pw", rememberPassword: false };

  it("no answer (TLS) or a 503: the k5.dev words and the k2.dev address; nothing saved", async () => {
    noBoot();
    fetchMock.mockRejectedValueOnce(new Error("TLS handshake failed"));
    expect(await loginAndSaveServer({ ...input, url: "alice.k5.dev" })).toEqual({ ok: false, error: words, k2Host: "alice.k2.dev" });
    noBoot();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, text: async () => "Service Unavailable", headers: { get: () => null } });
    expect(await loginAndSaveServer({ ...input, url: "alice.k5.dev" })).toEqual({ ok: false, error: words, k2Host: "alice.k2.dev" });
    expect(useServersStore.getState().servers).toEqual([]);
  });

  it("a 401 there, or a 503 on k2.dev, keeps today's words", async () => {
    noBoot();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: async () => "{}", headers: { get: () => null } });
    const r401 = await loginAndSaveServer({ ...input, url: "alice.k5.dev" });
    expect(r401.ok).toBe(false);
    expect(r401).not.toHaveProperty("k2Host");
    expect(r401.ok ? "" : r401.error).toMatch(/^Wrong username or password/);
    noBoot();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, text: async () => "Service Unavailable", headers: { get: () => null } });
    expect(await loginAndSaveServer({ ...input, url: "alice.k2.dev" })).toEqual({ ok: false, error: "Login failed (HTTP 503)" });
  });
});

describe("a hosted zone's own site is never a server", () => {
  it("https://k5.dev (and app./www., either zone) is refused before any request", async () => {
    for (const url of ["https://k5.dev", "k5.dev", "https://k2.dev/", "app.k5.dev", "www.k2.dev"]) {
      const r = await loginAndSaveServer({ nickname: "", url, username: "u", password: "pw", rememberPassword: false });
      expect(r, url).toEqual({ ok: false, error: ZONE_SITE_ERROR });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useServersStore.getState().servers).toEqual([]);
  });

  it("a pairing commit refuses it too", async () => {
    const r = await commitPairedSession({ url: "https://k5.dev", nickname: "", username: "u", token: "t" });
    expect(r).toEqual({ ok: false, error: ZONE_SITE_ERROR });
    expect(useServersStore.getState().servers).toEqual([]);
  });
});
