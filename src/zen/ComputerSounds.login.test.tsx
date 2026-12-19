// @vitest-environment jsdom
// One saved server, two people: what the notification prefs store does when
// the login on it changes while changes and reads are under way. The real
// client, sign-in, store and app-event hub; only the HTTP plugin and the
// socket are fakes. Every request is kept with the token it carried.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import { __resetScopesForTests, noteBootStatus, scopeFor } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import { __resetServerRolesForTests } from "../api/serverRole";
import { useNotifyPrefsStore } from "../stores/notifyPrefs";
import { commitPairedSession, commitPasswordSession, signOutServer, useServersStore } from "../stores/servers";
import { AgentSoundGroup, ServerSoundsGroup } from "./ComputerSounds";
import { useNotifyPrefsLive } from "./NotifyBell";

const URL_ = "https://studio.k2.dev";
const FEATURES = ["thread-push-v1", "notify-sound-v1"];
/** Tokens: sam has two (the second after signing in again), ana one. */
const WHO: Record<string, string> = { "sam-1": "sam", "sam-2": "sam", "ana-1": "ana" };

interface Person {
  bell: boolean;
  own: Record<string, boolean>;
  all: boolean | null;
}
type Answer = { status: number; body: unknown };
interface Sent {
  method: string;
  token: string;
  body: Record<string, unknown> | null;
}

let people: Record<string, Person>;
let sent: Sent[];
/** Requests matching wait here until let go. */
let held: { match: (s: Sent, path: string) => boolean; wait: Promise<void> }[];
let refuse: ((s: Sent) => Answer | null) | null;

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const prefsOf = (name: string) => {
  const p = people[name];
  return {
    ok: true,
    principal: name,
    server: { enabled: p.bell, source: "user" },
    default: true,
    devices: 1,
    push: "ready",
    workspaces: ["alpha", "beta"].map((id) => ({
      projectId: `p-${id}`,
      name: id,
      handle: id,
      threadPush: true,
      source: "fallback",
      sound: p.own[id] ?? p.all ?? true,
      soundSource: id in p.own ? "user" : p.all === null ? "default" : "all",
    })),
    sound: { all: p.all, when: null, tone: null, volume: 35, default: { on: true, when: "done", tone: "chime", volume: 50 } },
  };
};

async function serve(url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) {
  const path = new URL(url).pathname;
  const token = /Bearer (\S+)/.exec(JSON.stringify(init?.headers ?? {}).replace(/"/g, " "))?.[1] ?? "";
  const s: Sent = { method: init?.method ?? "GET", token, body: init?.body ? JSON.parse(init.body) : null };
  if (path === "/cli/notify/prefs") sent.push(s);
  for (const h of held) if (h.match(s, path)) await h.wait;
  if (path === "/cli/slow") return res(200, {});
  if (path === "/boot-status") return res(200, { version: "0.47.7", instanceId: "i1", features: FEATURES });
  const name = WHO[token];
  if (path === "/cli/auth/whoami") return name ? res(200, { username: name, owner: false, role: "member" }) : res(401, {});
  if (path !== "/cli/notify/prefs") throw new Error("offline");
  const no = refuse?.(s);
  if (no) return res(no.status, no.body);
  if (s.method === "POST") {
    const b = s.body as { server?: { enabled: boolean }; sound?: { all?: boolean | null }; workspace?: { projectId: string; sound?: boolean } };
    if (b.server) people[name].bell = b.server.enabled;
    if (b.sound && "all" in b.sound) Object.assign(people[name], { all: b.sound.all, own: {} });
    if (b.workspace?.sound !== undefined) people[name].own[b.workspace.projectId.slice(2)] = b.workspace.sound;
  }
  return res(200, prefsOf(name));
}

/** Hold matching requests; returns the release. */
function hold(match: (s: Sent, path: string) => boolean): () => void {
  let go!: () => void;
  held.push({ match, wait: new Promise((r) => (go = r)) });
  return go;
}
const isPost = (s: Sent) => s.method === "POST";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}
const hubs = () => FakeSocket.all.filter((s) => s.url.includes("/cli/sessions/events"));

beforeEach(() => {
  people = { sam: { bell: true, own: {}, all: null }, ana: { bell: true, own: {}, all: null } };
  sent = [];
  held = [];
  refuse = null;
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  localStorage.clear();
  __resetScopesForTests();
  __resetServerRolesForTests();
  tauriFetch.mockReset();
  tauriFetch.mockImplementation(serve as never);
  useNotifyPrefsStore.getState().forget("s1");
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Studio", url: URL_, username: "sam", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "sam-1" },
    recovery: { s1: "connected" },
  });
  noteBootStatus("s1", { version: "0.47.7", instanceId: "i1", features: FEATURES });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const store = () => useNotifyPrefsStore.getState();
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const anaByPassword = () => commitPasswordSession({ id: "s1", nickname: "Studio", url: URL_, username: "ana", token: "ana-1" });
const anaByPairing = () => commitPairedSession({ replaceId: "s1", url: URL_, nickname: "Studio", username: "ana", token: "ana-1" });
const samAgain = () => commitPasswordSession({ id: "s1", nickname: "Studio", url: URL_, username: "sam", token: "sam-2" });
const WAYS = [
  ["a sign-out and a password sign-in", async () => (signOutServer("s1"), anaByPassword())],
  ["a password sign-in over it", anaByPassword],
  ["a pairing over it", anaByPairing],
] as const;

describe("a change belongs to the login that made it", () => {
  describe.each(WAYS)("%s", (_way, becomeAna) => {
    it.each([
      ["sounds", () => store().setAgentSound("s1", "p-alpha", false), () => store().setAgentSound("s1", "p-beta", false)],
      ["bells", () => store().setServerEnabled("s1", false), () => store().setServerEnabled("s1", false)],
    ] as const)("queued %s never go out with the next login", async (_what, first, second) => {
      await store().load("s1");
      const go = hold(isPost);
      const a = first();
      const b = second();
      await becomeAna();
      // Answered before anything was read for ana.
      go();
      expect([await a, await b]).toEqual([false, false]);
      await settle();
      expect(sent.filter(isPost).map((s) => s.token)).toEqual(["sam-1"]);
      // Nor does the answer to the one already sent show up as ana's.
      expect(store().prefs.s1).toBeUndefined();
      await store().load("s1");
      expect(store().prefs.s1.principal).toBe("ana");
      expect(people.ana).toEqual({ bell: true, own: {}, all: null });
      expect(store().errors.s1 ?? null).toBeNull();
      expect(store().soundErrors.s1 ?? null).toBeNull();
    });
  });

  it("one waiting for a free request slot isn't sent with the next login either", async () => {
    await store().load("s1");
    const go = hold((_s, path) => path === "/cli/slow");
    const slow = [1, 2, 3, 4].map(() => scopedFetch(scopeFor("s1"), "/cli/slow"));
    const a = store().setAgentSound("s1", "p-alpha", false);
    const b = store().setServerEnabled("s1", false);
    useServersStore.getState().upsertServer({ ...useServersStore.getState().servers[0], username: "ana" });
    useServersStore.getState().setToken("s1", "ana-1");
    go();
    await Promise.all(slow);
    expect([await a, await b]).toEqual([false, false]);
    expect(sent.filter(isPost)).toEqual([]);
  });

  it("the same person with a new session: what isn't sent yet is dropped and said so, the rest stays", async () => {
    people.sam.own = { beta: false };
    render(<AgentSoundGroup scope={scopeFor("s1")} projectId="p-alpha" />);
    await screen.findByTestId("agent-sound-group");
    const go = hold(isPost);
    const a = store().setAgentSound("s1", "p-beta", true);
    const b = store().setAgentSound("s1", "p-alpha", false);
    const bell = store().setServerEnabled("s1", false);
    const reads = hold((s, path) => path === "/cli/notify/prefs" && s.token === "sam-2");
    await act(async () => void (await samAgain()));
    // Still there, as last known, while the new session reads.
    expect(store().prefs.s1.workspaces.map((w) => w.sound)).toEqual([true, false]);
    expect(store().prefs.s1.server.enabled).toBe(true);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("agent-sound-error").textContent).toBe("Could not save. Try again later.");
    expect(store().errors.s1).toBeTruthy();
    go();
    reads();
    expect([await a, await b, await bell]).toEqual([false, false, false]);
    await settle();
    expect(sent.filter(isPost).map((s) => s.token)).toEqual(["sam-1"]);
    // The new session read the truth again.
    expect(sent.some((s) => s.method === "GET" && s.token === "sam-2")).toBe(true);
    expect(store().prefs.s1.workspaces.map((w) => w.sound)).toEqual([true, true]);
  });
});

describe("the line about a dropped change", () => {
  it("stays on the server page through the new session, and is gone when the page opens again", async () => {
    render(<ServerSoundsGroup serverId="s1" />);
    await screen.findByTestId("server-sounds");
    const go = hold(isPost);
    fireEvent.click(screen.getByRole("radio", { name: "All off" }));
    await act(async () => void (await samAgain()));
    go();
    await settle();
    expect(screen.getByTestId("server-sounds-every-error").textContent).toBe("Could not save. Try again later.");
    cleanup();
    render(<ServerSoundsGroup serverId="s1" />);
    await screen.findByTestId("server-sounds");
    expect(screen.queryByTestId("server-sounds-every-error")).toBeNull();
  });
});

describe("what a login sees is its own", () => {
  it.each(WAYS)("after %s: nothing of the last login, also when the read fails", async (_way, becomeAna) => {
    people.sam.own = { alpha: false, beta: false };
    const seen: (string | undefined)[] = [];
    function Watch() {
      const token = useServersStore((s) => s.tokens.s1);
      const p = useNotifyPrefsStore((s) => s.prefs.s1);
      if (token === "ana-1") seen.push(p?.principal);
      return null;
    }
    render(
      <>
        <Watch />
        <AgentSoundGroup scope={scopeFor("s1")} projectId="p-alpha" />
        <ServerSoundsGroup serverId="s1" />
      </>
    );
    await screen.findByTestId("server-sounds");
    refuse = (s) => (s.token === "ana-1" ? { status: 503, body: { error: "role_unreadable" } } : null);
    await act(async () => void (await becomeAna()));
    await settle();
    expect(sent.some((s) => s.token === "ana-1")).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([undefined]));
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    expect(screen.queryByTestId("server-sounds")).toBeNull();
  });

  it.each(WAYS)("after %s: a late answer to the last login doesn't land", async (_way, becomeAna) => {
    people.sam.own = { alpha: false };
    const go = hold((s, path) => path === "/cli/notify/prefs" && s.token === "sam-1");
    await store().probe("s1");
    const late = store().refresh("s1");
    await becomeAna();
    go();
    await late;
    expect(store().prefs.s1).toBeUndefined();
  });

  it("a late refusal of the last login doesn't hide the next one's", async () => {
    refuse = (s) => (s.token === "sam-1" ? { status: 403, body: { error: { code: "reserved_login", hint: "sam is reserved" } } } : null);
    const go = hold((s, path) => path === "/cli/notify/prefs" && s.token === "sam-1");
    await store().probe("s1");
    const late = store().refresh("s1");
    await anaByPassword();
    go();
    await late;
    expect(store().soundClosed.s1).toBeUndefined();
    await store().load("s1");
    expect(store().prefs.s1.principal).toBe("ana");
  });

  it.each(WAYS)("after %s: the last login's refusal and its hint are gone, also when the read fails", async (_way, becomeAna) => {
    refuse = (s) =>
      s.token === "sam-1"
        ? { status: 403, body: { error: { code: "reserved_login", hint: "sam is reserved" } } }
        : { status: 503, body: {} };
    render(<ServerSoundsGroup serverId="s1" />);
    await screen.findByText("sam is reserved");
    await act(async () => void (await becomeAna()));
    await settle();
    expect(screen.queryByText("sam is reserved")).toBeNull();
    expect(store().soundClosed.s1).toBeUndefined();
    expect(sent.some((s) => s.token === "ana-1")).toBe(true);
  });

  it("a question the last login left open isn't put to the next one", async () => {
    people.sam.own = { alpha: false };
    people.ana.own = { alpha: false, beta: false };
    render(<ServerSoundsGroup serverId="s1" />);
    await screen.findByTestId("server-sounds");
    fireEvent.click(screen.getByRole("radio", { name: "All off" }));
    screen.getByTestId("server-sounds-confirm");
    await act(async () => void (await anaByPassword()));
    await screen.findByText(/You chose for 2 agents yourself/);
    expect(screen.queryByTestId("server-sounds-confirm")).toBeNull();
    expect(sent.filter(isPost)).toEqual([]);
  });

  it("an error line of the last login isn't shown to the next one", async () => {
    render(<AgentSoundGroup scope={scopeFor("s1")} projectId="p-alpha" />);
    await screen.findByTestId("agent-sound-group");
    refuse = (s) => (isPost(s) ? { status: 503, body: {} } : null);
    fireEvent.click(screen.getByRole("switch"));
    await screen.findByTestId("agent-sound-error");
    await act(async () => void (await store().setServerEnabled("s1", false)));
    expect(store().errors.s1).toBeTruthy();
    await act(async () => void (await anaByPassword()));
    await waitFor(() => expect(store().prefs.s1?.principal).toBe("ana"));
    expect(screen.queryByTestId("agent-sound-error")).toBeNull();
    expect(store().errors.s1 ?? null).toBeNull();
  });
});

describe("checked again at the moment of sending", () => {
  it("a server that stopped listing the feature gets no queued sound", async () => {
    await store().load("s1");
    const go = hold(isPost);
    const a = store().setAgentSound("s1", "p-alpha", false);
    const b = store().setAgentSound("s1", "p-beta", false);
    const bell = store().setServerEnabled("s1", false);
    noteBootStatus("s1", { version: "0.47.6", instanceId: "i2", features: ["thread-push-v1"] });
    go();
    expect([await a, await b, await bell]).toEqual([true, false, true]);
    expect(sent.filter(isPost).map((s) => s.body)).toEqual([
      { workspace: { projectId: "p-alpha", sound: false } },
      { server: { enabled: false } },
    ]);
    expect(store().prefs.s1.workspaces.map((w) => w.sound)).toEqual([false, true]);
  });

  it("nor does one that was waiting for a free request slot", async () => {
    await store().load("s1");
    const go = hold((_s, path) => path === "/cli/slow");
    const slow = [1, 2, 3, 4].map(() => scopedFetch(scopeFor("s1"), "/cli/slow"));
    const a = store().setAgentSound("s1", "p-alpha", false);
    noteBootStatus("s1", { version: "0.47.6", instanceId: "i2", features: ["thread-push-v1"] });
    go();
    await Promise.all(slow);
    expect(await a).toBe(false);
    expect(sent.filter(isPost)).toEqual([]);
    expect(store().prefs.s1.workspaces[0].sound).toBe(true);
  });

  it("after a refusal for good, the rest of the queue stays here", async () => {
    await store().load("s1");
    refuse = (s) => (isPost(s) && "workspace" in s.body! ? { status: 403, body: { error: { code: "reserved_login", hint: "no" } } } : null);
    const a = store().setAgentSound("s1", "p-alpha", false);
    const b = store().setEveryAgentSound("s1", false);
    const c = store().setSoundWhen("s1", "both");
    expect([await a, await b, await c]).toEqual([false, false, false]);
    expect(sent.filter(isPost)).toHaveLength(1);
    expect(store().soundClosed.s1.why).toBe("reserved");
    expect(store().prefs.s1.sound).toMatchObject({ all: null, when: null });
    expect(store().prefs.s1.workspaces.map((w) => [w.sound, w.soundSource])).toEqual([[true, "default"], [true, "default"]]);
  });
});

describe("the bells follow the login", () => {
  function Bells() {
    useNotifyPrefsLive(["s1"]);
    const p = useNotifyPrefsStore((s) => s.prefs.s1);
    return <p>{p ? `${p.principal} ${p.server.enabled ? "on" : "off"}` : "none"}</p>;
  }

  it.each(WAYS)("after %s: the next login's are read", async (_way, becomeAna) => {
    people.ana.bell = false;
    render(<Bells />);
    await screen.findByText("sam on");
    await act(async () => void (await becomeAna()));
    await screen.findByText("ana off");
  });

  it("a socket that ended with the sign-out is opened again for the next login", async () => {
    render(<Bells />);
    await screen.findByText("sam on");
    await waitFor(() => expect(hubs()).toHaveLength(1));
    act(() => signOutServer("s1"));
    // The server ends the session's socket.
    await act(async () => hubs()[0].onclose?.({ code: 4003 }));
    await settle();
    await act(async () => void (await anaByPassword()));
    await screen.findByText("ana on");
    expect(hubs().slice(-1)[0].url).toContain("token=ana-1");
    people.ana.bell = false;
    const last = hubs().slice(-1)[0];
    act(() => last.onmessage?.({ data: JSON.stringify({ kind: "notify_prefs_changed" }) }));
    await screen.findByText("ana off");
    expect(within(document.body).queryByText(/sam/)).toBeNull();
  });
});
