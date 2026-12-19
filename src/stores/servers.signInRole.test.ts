// @vitest-environment jsdom
// `/cli/auth/login` carries no role: a sign-in (or a pairing) reads whoami
// ONCE with the new token before storing it, so a Voice & Chat only login
// (K2 0.46.10) is known before any list read and the lists K2 refuses it
// never go out, not even on the first sign-in.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));

import { commitPairedSession, loginAndSaveServer, readSignInRole, useServersStore } from "./servers";
import { __resetServerRolesForTests, isVoiceChat, serverRole, voiceChatRefuses } from "../api/serverRole";
import { __resetHttpCapForTests } from "../api/httpCap";
import { scopeFor } from "../api/scope";
import { getAgentList, getAllSessions, getCliProjectsList, getThread } from "../api/client";
import { fetchProjectGroups } from "../api/projectGroups";

const json = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => "" },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** Every request the phone sent, by path, in order. */
const paths = () => fetchMock.mock.calls.map((c) => new URL(String(c[0])).pathname);
/** A hosted sign-in: how it signs in, the login, then who it is. */
const SIGN_IN = ["/boot-status", "/cli/auth/login", "/cli/auth/whoami"];

/** A box: login mints `token`, whoami says `who`; anything else is
 *  recorded and answered 403 as K2 would for a Voice & Chat only login. */
function box(token: string, who: Record<string, unknown>) {
  fetchMock.mockImplementation(async (url: string) => {
    const p = new URL(String(url)).pathname;
    if (p === "/cli/auth/login") return json({ token, username: who.username, mustChangePassword: false });
    if (p === "/cli/auth/whoami") return json(who);
    if (p === "/boot-status") return json({ phase: "ready" });
    return json({ error: "role_required", required: "member", role: "voice_chat" }, 403);
  });
}

beforeEach(() => {
  localStorage.clear();
  __resetServerRolesForTests();
  __resetHttpCapForTests();
  fetchMock.mockReset();
  useServersStore.setState({ hydrated: true, servers: [], activeServerId: null, tokens: {}, recovery: {} });
});

describe("sign-in reads whoami before anything else", () => {
  it("whoami goes right after login, before the token is stored", async () => {
    box("t1", { username: "alice", role: "member", voiceChatOnly: false });
    const atToken: { paths: string[]; role: string | null }[] = [];
    const off = useServersStore.subscribe((s, prev) => {
      for (const id of Object.keys(s.tokens)) {
        if (s.tokens[id] !== prev.tokens[id]) atToken.push({ paths: paths(), role: serverRole(id) });
      }
    });
    const r = await loginAndSaveServer({ nickname: "", url: "https://box.k2.dev", username: "Alice", password: "pw", rememberPassword: false });
    off();
    expect(r.ok).toBe(true);
    expect(paths()).toEqual(SIGN_IN);
    // When the token landed (what the lists wait for), the role was known.
    expect(atToken).toEqual([{ paths: SIGN_IN, role: "member" }]);
    // The canonical, lowercase login is what's stored.
    const saved = useServersStore.getState().servers[0];
    expect(saved.username).toBe("alice");
    // whoami went with the new token, on the box itself.
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer t1");
  });

  it("a Voice & Chat only sign-in sends zero refused requests", async () => {
    box("t2", { username: "alice", role: "voice_chat", voiceChatOnly: true });
    const r = await loginAndSaveServer({ nickname: "", url: "https://box.k2.dev", username: "alice", password: "pw", rememberPassword: false });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.id : "";
    expect(isVoiceChat(id, "alice")).toBe(true);
    // What a list load and a Thread open would ask: all answered on the phone.
    const scope = scopeFor(id);
    await Promise.all([getAgentList(scope), getCliProjectsList(scope), fetchProjectGroups(scope), getAllSessions(scope)]);
    expect(paths()).toEqual(SIGN_IN);
    expect(paths().some((p) => voiceChatRefuses(p))).toBe(false);
    // A Thread read goes to the shared route, never /cli/thread.
    fetchMock.mockResolvedValueOnce(json({ items: [], conversation_id: "vc:p:alice" }));
    await getThread(scope, "demo");
    expect(paths().slice(3)).toEqual(["/cli/shared/thread"]);
  });

  it("voiceChatOnly alone is enough", async () => {
    box("t3", { username: "alice", voiceChatOnly: true });
    const r = await loginAndSaveServer({ nickname: "", url: "https://box.k2.dev", username: "alice", password: "pw", rememberPassword: false });
    expect(r.ok && serverRole(r.id)).toBe("voice_chat");
  });

  it("a pairing reads whoami before its token lands too", async () => {
    box("dev-1", { username: "alice", role: "voice_chat", voiceChatOnly: true });
    let roleAtToken: string | null = "unset";
    const off = useServersStore.subscribe((s, prev) => {
      for (const id of Object.keys(s.tokens)) if (s.tokens[id] !== prev.tokens[id]) roleAtToken = serverRole(id);
    });
    const r = await commitPairedSession({ url: "box.k2.example", nickname: "", username: "alice", token: "dev-1" });
    off();
    expect(r.ok).toBe(true);
    expect(paths()).toEqual(["/cli/auth/whoami"]);
    expect(roleAtToken).toBe("voice_chat");
  });

  it("a failed whoami never blocks the sign-in (the role stays unknown)", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(String(url)).pathname === "/cli/auth/login" ? json({ token: "t4" }) : json({ error: "x" }, 500)
    );
    const r = await loginAndSaveServer({ nickname: "", url: "https://box.k2.dev", username: "Bob", password: "pw", rememberPassword: false });
    expect(r.ok).toBe(true);
    expect(r.ok && serverRole(r.id)).toBeNull();
    expect(useServersStore.getState().servers[0].username).toBe("bob");
    expect(await readSignInRole("x", "", "t")).toEqual({ role: null, username: null });
  });
});
