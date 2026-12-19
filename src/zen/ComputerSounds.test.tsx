// @vitest-environment jsdom
// The sound switches on both settings pages, over the real client, store
// and app-event hub: only the HTTP plugin and the socket are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import { __resetScopesForTests, noteBootStatus, scopeFor } from "../api/scope";
import { __resetServerRolesForTests, noteServerRole } from "../api/serverRole";
import { __resetLifecycleForTests, setLifecycleEnabled } from "../lib/appLifecycle";
import { useNotifyPrefsStore } from "../stores/notifyPrefs";
import { useServersStore } from "../stores/servers";
import { AgentSoundGroup, READ_AGAIN_MS, ServerSoundsGroup } from "./ComputerSounds";
import { TICKET_EVENT_DEBOUNCE_MS } from "./ticketEvents";

type Choice = boolean | null;
const AGENTS = ["alpha", "beta", "gamma"];

/** The server: what it keeps, and how it answers. */
const box = {
  features: ["thread-push-v1", "notify-sound-v1"] as string[],
  own: {} as Record<string, boolean>,
  all: null as Choice,
  when: null as string | null,
  /** An older server's answer: no sound fields. */
  old: false,
  /** Every answer until cleared. */
  refuse: null as null | { method?: string; status: number; body: unknown },
  posts: [] as Record<string, unknown>[],
  gets: 0,
  hold: null as null | Promise<void>,
};

function body() {
  return {
    ok: true,
    principal: "sam",
    server: { enabled: true, source: "fallback" },
    default: true,
    devices: 1,
    push: "ready",
    workspaces: AGENTS.map((id) => ({
      projectId: `p-${id}`,
      name: id,
      handle: id,
      threadPush: true,
      source: "fallback",
      ...(box.old
        ? {}
        : {
            sound: box.own[id] ?? box.all ?? true,
            soundSource: id in box.own ? "user" : box.all === null ? "default" : "all",
          }),
    })),
    ...(box.old
      ? {}
      : {
          sound: {
            all: box.all,
            when: box.when,
            tone: null,
            volume: 35,
            default: { on: true, when: "done", tone: "chime", volume: 50 },
          },
        }),
  };
}

const answer = (status: number, b: unknown) => ({
  status,
  ok: status < 300,
  text: async () => (typeof b === "string" ? b : JSON.stringify(b)),
  json: async () => b,
});

async function serve(url: string, init?: { method?: string; body?: string }) {
  const path = new URL(url).pathname;
  if (path === "/boot-status") return answer(200, { version: "0.47.7", instanceId: "i1", features: box.features });
  if (path === "/cli/auth/whoami") return answer(200, { username: "sam", owner: false, role: "member" });
  if (path !== "/cli/notify/prefs") throw new Error("offline");
  const method = init?.method ?? "GET";
  if (method === "GET") box.gets += 1;
  else box.posts.push(JSON.parse(init?.body ?? "{}"));
  if (box.hold) await box.hold;
  if (box.refuse && (!box.refuse.method || box.refuse.method === method)) return answer(box.refuse.status, box.refuse.body);
  if (method === "POST") {
    const b = JSON.parse(init?.body ?? "{}") as {
      sound?: { all?: Choice; when?: string | null };
      workspace?: { projectId: string; sound?: Choice };
    };
    if (b.sound && "all" in b.sound) {
      box.all = b.sound.all ?? null;
      box.own = {};
    }
    if (b.sound && "when" in b.sound) box.when = b.sound.when ?? null;
    if (b.workspace && "sound" in b.workspace) {
      const id = b.workspace.projectId.slice(2);
      if (b.workspace.sound == null) delete box.own[id];
      else box.own[id] = b.workspace.sound;
    }
  }
  return answer(200, body());
}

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
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}
const hub = () => FakeSocket.all.filter((s) => s.url.includes("/cli/sessions/events")).pop()!;

beforeEach(() => {
  Object.assign(box, {
    features: ["thread-push-v1", "notify-sound-v1"],
    own: {},
    all: null,
    when: null,
    old: false,
    refuse: null,
    posts: [],
    gets: 0,
    hold: null,
  });
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  localStorage.clear();
  __resetScopesForTests();
  __resetServerRolesForTests();
  tauriFetch.mockReset();
  tauriFetch.mockImplementation(serve as never);
  useNotifyPrefsStore.getState().forget("s1");
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Studio", url: "https://studio.k2.dev", username: "sam", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t1" },
    recovery: { s1: "connected" },
  });
  noteBootStatus("s1", { version: "0.47.7", instanceId: "i1", features: box.features });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  __resetLifecycleForTests();
});

const agentPage = (id = "alpha") => render(<AgentSoundGroup scope={scopeFor("s1")} projectId={`p-${id}`} />);
const serverPage = () => render(<ServerSoundsGroup serverId="s1" />);
const sw = () => screen.getByRole("switch", { name: "Sound on your computers" });
const isOn = () => sw().getAttribute("aria-checked") === "true";
const picked = (group: string) =>
  within(screen.getByRole("radiogroup", { name: group }))
    .getAllByRole("radio")
    .filter((r) => r.getAttribute("aria-checked") === "true")
    .map((r) => r.textContent);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe("one agent's switch", () => {
  it("shows the default, saves a choice, and goes back to not chosen", async () => {
    agentPage();
    await screen.findByTestId("agent-sound-group");
    expect(isOn()).toBe(true);
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Default (on)");
    expect(screen.getByTestId("agent-sound-note").textContent).toBe("Only for you. Notifications on your phone stay as they are.");
    expect(screen.queryByTestId("agent-sound-reset")).toBeNull();

    fireEvent.click(sw());
    expect(isOn()).toBe(false);
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Set by you");
    await waitFor(() => expect(box.own).toEqual({ alpha: false }));
    expect(box.posts).toEqual([{ workspace: { projectId: "p-alpha", sound: false } }]);

    fireEvent.click(screen.getByTestId("agent-sound-reset"));
    await waitFor(() => expect(box.posts[1]).toEqual({ workspace: { projectId: "p-alpha", sound: null } }));
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Default (on)");
    expect(isOn()).toBe(true);
  });

  it("follows the choice for every agent, also after Reset", async () => {
    box.all = false;
    box.own = { beta: true };
    agentPage("alpha");
    await waitFor(() => expect(screen.getByTestId("agent-sound-source").textContent).toBe("Your choice for every agent (off)"));
    expect(isOn()).toBe(false);
    cleanup();
    agentPage("beta");
    await waitFor(() => expect(screen.getByTestId("agent-sound-source").textContent).toBe("Set by you"));
    fireEvent.click(screen.getByTestId("agent-sound-reset"));
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Your choice for every agent (off)");
    expect(isOn()).toBe(false);
    await waitFor(() => expect(box.own).toEqual({}));
  });

  it("a server without the feature: nothing shown, nothing asked, `sound` never sent", async () => {
    noteBootStatus("s1", { version: "0.47.6", instanceId: "i1", features: ["thread-push-v1"] });
    box.features = ["thread-push-v1"];
    box.old = true;
    agentPage();
    serverPage();
    await settle();
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    expect(screen.queryByTestId("server-sounds")).toBeNull();
    expect(box.gets).toBe(0);
    const store = useNotifyPrefsStore.getState();
    await store.load("s1");
    expect(await store.setAgentSound("s1", "p-alpha", false)).toBe(false);
    expect(await store.setEveryAgentSound("s1", false)).toBe(false);
    expect(await store.setSoundWhen("s1", "both")).toBe(false);
    expect(await store.setWorkspacePush("s1", "p-alpha", false)).toBe(true);
    expect(box.posts).toEqual([{ workspace: { projectId: "p-alpha", threadPush: false } }]);
  });

  it("missing fields read as not supported, not as off", async () => {
    box.old = true;
    agentPage();
    serverPage();
    await waitFor(() => expect(useNotifyPrefsStore.getState().prefs.s1).toBeDefined());
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    expect(screen.queryByTestId("server-sounds")).toBeNull();
  });
});

describe("every agent's", () => {
  it("All off goes out at once when no agent has its own choice", async () => {
    serverPage();
    await screen.findByTestId("server-sounds");
    expect(picked("Sound for every agent")).toEqual(["Default"]);
    expect(picked("Make a sound when an agent")).toEqual(["Finishes"]);
    fireEvent.click(screen.getByRole("radio", { name: "Default" }));
    fireEvent.click(screen.getByRole("radio", { name: "Finishes" }));
    expect(box.posts).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: "All off" }));
    expect(picked("Sound for every agent")).toEqual(["All off"]);
    await waitFor(() => expect(box.posts).toEqual([{ sound: { all: false } }]));
    fireEvent.click(screen.getByRole("radio", { name: "Default" }));
    await waitFor(() => expect(box.posts[1]).toEqual({ sound: { all: null } }));
  });

  it("asks before replacing single choices, and drops them at once", async () => {
    box.own = { alpha: true, beta: false };
    serverPage();
    await screen.findByTestId("server-sounds");
    expect(screen.getByTestId("server-sounds-every-note").textContent).toContain("You chose for 2 agents yourself.");
    fireEvent.click(screen.getByRole("radio", { name: "All off" }));
    expect(screen.getByTestId("server-sounds-confirm").textContent).toContain("This replaces your own choice for 2 agents.");
    expect(box.posts).toEqual([]);
    fireEvent.click(screen.getByTestId("server-sounds-confirm-cancel"));
    expect(picked("Sound for every agent")).toEqual(["Default"]);
    expect(box.posts).toEqual([]);

    let go!: () => void;
    box.hold = new Promise((r) => (go = r));
    fireEvent.click(screen.getByRole("radio", { name: "All off" }));
    fireEvent.click(screen.getByTestId("server-sounds-confirm-replace"));
    const rows = useNotifyPrefsStore.getState().prefs.s1.workspaces;
    expect(rows.map((w) => [w.sound, w.soundSource])).toEqual([[false, "all"], [false, "all"], [false, "all"]]);
    expect(screen.getByTestId("server-sounds-every-note").textContent).not.toContain("You chose");
    go();
    await waitFor(() => expect(box.own).toEqual({}));
    expect(box.posts).toEqual([{ sound: { all: false } }]);
  });

  it("sets when, without touching the rest", async () => {
    box.own = { alpha: false };
    serverPage();
    await screen.findByTestId("server-sounds");
    fireEvent.click(screen.getByRole("radio", { name: "Needs me" }));
    expect(picked("Make a sound when an agent")).toEqual(["Needs me"]);
    await waitFor(() => expect(box.posts).toEqual([{ sound: { when: "needs_you" } }]));
    expect(box.own).toEqual({ alpha: false });
  });
});

describe("a change that isn't saved goes back", () => {
  it.each([
    ["the route's hint", 400, { ok: false, error: { code: "usage", hint: "no such agent" } }, "Could not save: no such agent"],
    ["not ready", 503, { ok: false, error: { code: "not_ready", hint: "starting" } }, "Could not save. Try again later."],
    ["a plain string", 503, { error: "role_unreadable" }, "Could not save. Try again later."],
    ["a password to change", 403, { error: "password_change_required" }, "Could not save. Change your password on this server first."],
    ["the relay's 404", 404, "<html>not here</html>", "Could not save. Try again later."],
  ])("%s", async (_name, status, refusal, text) => {
    agentPage();
    await screen.findByTestId("agent-sound-group");
    box.refuse = { method: "POST", status, body: refusal };
    fireEvent.click(sw());
    expect(isOn()).toBe(false);
    await waitFor(() => expect(screen.getByTestId("agent-sound-error").textContent).toBe(text));
    expect(isOn()).toBe(true);
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Default (on)");
    expect(box.posts).toHaveLength(1);
    // The bell's own line has nothing to say about it.
    expect(useNotifyPrefsStore.getState().errors.s1 ?? null).toBeNull();
  });

  it("quick taps go one after another; a refused one leaves the others", async () => {
    agentPage("alpha");
    await screen.findByTestId("agent-sound-group");
    const store = useNotifyPrefsStore.getState();
    let go!: () => void;
    box.hold = new Promise((r) => (go = r));
    const a = store.setAgentSound("s1", "p-alpha", false);
    const b = store.setAgentSound("s1", "p-beta", false);
    await settle();
    expect(box.posts).toHaveLength(1);
    box.hold = null;
    go();
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(box.own).toEqual({ alpha: false, beta: false });
    box.refuse = { method: "POST", status: 503, body: {} };
    expect(await store.setAgentSound("s1", "p-beta", true)).toBe(false);
    const rows = useNotifyPrefsStore.getState().prefs.s1.workspaces;
    expect(rows.map((w) => w.sound)).toEqual([false, false, true]);
  });

  it("a read sent before a change never lands over it", async () => {
    agentPage();
    await screen.findByTestId("agent-sound-group");
    const stale = answer(200, body());
    let go!: (r: unknown) => void;
    tauriFetch.mockImplementationOnce(() => new Promise((r) => (go = r)));
    const read = useNotifyPrefsStore.getState().refresh("s1");
    await act(async () => void (await useNotifyPrefsStore.getState().setAgentSound("s1", "p-alpha", false)));
    await act(async () => {
      go(stale);
      await read;
    });
    expect(isOn()).toBe(false);
  });
});

describe("who never gets them", () => {
  it("a Voice & Chat only login: hidden, nothing sent", async () => {
    noteServerRole("s1", "voice_chat", "sam");
    agentPage();
    serverPage();
    await settle();
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    expect(screen.queryByTestId("server-sounds")).toBeNull();
    expect(box.gets).toBe(0);
  });

  it("role_required hides them, also after they were shown, and is no sign-out", async () => {
    serverPage();
    await screen.findByTestId("server-sounds");
    box.refuse = { status: 403, body: { error: "role_required", required: "member", role: "voice_chat", message: "no" } };
    await act(async () => void (await useNotifyPrefsStore.getState().refresh("s1")));
    expect(screen.queryByTestId("server-sounds")).toBeNull();
    expect(useServersStore.getState().tokens.s1).toBe("t1");
    expect(useServersStore.getState().recovery.s1).toBe("connected");
  });

  it("reserved_login: the hint, no switches, never asked again", async () => {
    box.refuse = { status: 403, body: { ok: false, error: { code: "reserved_login", hint: "This name is reserved." } } };
    serverPage();
    await waitFor(() => expect(screen.getByTestId("server-sounds-closed").textContent).toBe("This name is reserved."));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const asked = box.gets;
    cleanup();
    agentPage();
    serverPage();
    await settle();
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    expect(box.gets).toBe(asked);
  });

  it.each(["route not found", "route_unclassified"])("404 %s: an older server, not asked again", async (error) => {
    vi.useFakeTimers();
    box.refuse = { status: 404, body: { error } };
    serverPage();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(box.gets).toBe(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * READ_AGAIN_MS)));
    expect(box.gets).toBe(1);
    expect(screen.queryByTestId("server-sounds")).toBeNull();
  });
});

describe("reads", () => {
  it("a failed first read shows nothing, and is tried again, slower each time", async () => {
    vi.useFakeTimers();
    box.refuse = { status: 404, body: "relay: nobody home" };
    agentPage();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(box.gets).toBe(1);
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(READ_AGAIN_MS)));
    expect(box.gets).toBe(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(READ_AGAIN_MS)));
    expect(box.gets).toBe(2);
    box.refuse = null;
    box.own = { alpha: false };
    await act(async () => void (await vi.advanceTimersByTimeAsync(READ_AGAIN_MS)));
    expect(box.gets).toBe(3);
    expect(isOn()).toBe(false);
  });

  it("a later failed read keeps the last known choice", async () => {
    box.own = { alpha: false };
    agentPage();
    await screen.findByTestId("agent-sound-group");
    box.refuse = { status: 502, body: "" };
    await act(async () => void (await useNotifyPrefsStore.getState().refresh("s1")));
    expect(isOn()).toBe(false);
    expect(screen.getByTestId("agent-sound-source").textContent).toBe("Set by you");
  });

  it("another login on the same server starts without the last one's choices", async () => {
    box.own = { alpha: false };
    agentPage();
    await screen.findByTestId("agent-sound-group");
    cleanup();
    box.refuse = { status: 503, body: {} };
    useServersStore.setState((s) => ({ servers: s.servers.map((x) => ({ ...x, username: "ana" })), tokens: { s1: "t2" } }));
    agentPage();
    await settle();
    expect(screen.queryByTestId("agent-sound-group")).toBeNull();
  });
});

describe("live", () => {
  it("notify_prefs_changed reads again once per burst; so does coming back to the front", async () => {
    vi.useFakeTimers();
    setLifecycleEnabled(true);
    agentPage();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(isOn()).toBe(true);
    expect(box.gets).toBe(1);
    act(() => hub().open());
    box.own = { alpha: false };
    const frame = { data: JSON.stringify({ kind: "notify_prefs_changed" }) };
    act(() => {
      hub().onmessage?.(frame);
      hub().onmessage?.(frame);
      hub().onmessage?.({ data: JSON.stringify({ kind: "projects_changed" }) });
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(TICKET_EVENT_DEBOUNCE_MS)));
    expect(box.gets).toBe(2);
    expect(isOn()).toBe(false);

    // Away and back: another device changed it meanwhile.
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    box.own = {};
    visibility.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(isOn()).toBe(true);

    // The socket reopens: frames may have been missed.
    const before = box.gets;
    act(() => hub().open());
    box.own = { alpha: false };
    await act(async () => void (await vi.advanceTimersByTimeAsync(TICKET_EVENT_DEBOUNCE_MS)));
    expect(box.gets).toBe(before + 1);
    expect(isOn()).toBe(false);
    visibility.mockRestore();
  });

  it("both pages at once share one subscription; closed pages hear nothing", async () => {
    agentPage();
    serverPage();
    await screen.findByTestId("server-sounds");
    expect(FakeSocket.all.filter((s) => s.url.includes("/cli/sessions/events"))).toHaveLength(1);
    const ws = hub();
    cleanup();
    expect(ws.readyState).toBe(3);
  });
});
