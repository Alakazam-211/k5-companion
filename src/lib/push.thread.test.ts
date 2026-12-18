import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listeners: Record<string, (tap: unknown) => void> = {};
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === "plugin:k2-push|is_available") return { available: true, platform: "apns" };
  if (cmd === "plugin:k2-push|get_launch_tap") return { tap: null };
  if (cmd === "plugin:k2-push|request_permission") return { granted: true };
  if (cmd === "plugin:k2-push|get_token") return { token: "apns-tok", platform: "apns" };
  throw new Error(`unexpected ${cmd}`);
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => invoke(cmd),
  addPluginListener: vi.fn(async (_p: string, event: string, cb: (tap: unknown) => void) => {
    listeners[event] = cb;
    return { unregister: vi.fn() };
  }),
}));
const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));
const pushStore: Record<string, unknown> = { enabled: true, deviceId: "dev-1" };
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: async (k: string) => pushStore[k],
    set: async (k: string, v: unknown) => {
      pushStore[k] = v;
    },
    save: async () => {},
    delete: async () => {},
  })),
}));
vi.mock("./revive", () => ({ connectServer: vi.fn() }));
const calls = vi.hoisted(() => ({ route: vi.fn(async () => {}) }));
vi.mock("../zen/calls/dmCall", () => ({ routeCallTap: calls.route }));
vi.mock("../zen/approvals", () => ({ openApproval: vi.fn(async () => ({ outcome: "closed" })) }));
vi.mock("../api/client", () => ({
  FEATURE_THREAD_PUSH: "thread-push-v1",
  getBootStatus: vi.fn(),
}));
// The list under a tapped Thread (zen/pushReturn has its own tests).
const tapBack = vi.hoisted(() => {
  const settle = vi.fn();
  return { settle, prepare: vi.fn((..._a: unknown[]) => settle) };
});
vi.mock("../zen/pushReturn", () => ({
  prepareThreadTap: tapBack.prepare,
  openHomeChatFromTap: vi.fn(),
}));

import { getBootStatus } from "../api/client";
import { noteBootStatus, __resetScopesForTests } from "../api/scope";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { connectServer } from "./revive";
import { openApproval } from "../zen/approvals";
import { useHomesStore } from "../zen/homes";
import { useHomeServerIds } from "../zen/homeServerIds";
import { signOutServer, useServersStore, type ServerEntry } from "../stores/servers";
import {
  attachPushNavigation,
  matchTapServer,
  registerAllSignedIn,
  registerOnForeground,
  resetPushRegisterState,
  PUSH_REREGISTER_MS,
  PUSH_RETRY_MS,
  routeTap,
  approvalTapRequest,
  agentInSelectedHome,
  tapPath,
  watchPushRegistrations,
} from "./push";

const srv = (id: string, url: string, username = "u"): ServerEntry => ({
  id,
  nickname: id,
  url,
  username,
  rememberPassword: false,
});
const HOME = srv("s1", "https://riley.k2.dev");
const WORK = srv("s2", "https://work.k2.dev");
const WORK2 = srv("s3", "https://work.k2.dev", "gina");
const LAN = srv("s4", "http://192.168.1.5:7777");
// Two accounts on one host and one daemon: the owner and a member.
const R_OWNER = srv("o1", "https://riley.k2.dev", "riley");
const R_MEMBER = srv("m1", "https://riley.k2.dev", "bob");

const THREAD = {
  kind: "thread",
  subdomain: "work",
  instanceId: "inst-w",
  addr: "k2/reviewer",
  conversationId: "c1",
  seq: "418",
  projectId: "p1",
  agentName: "k2",
  msgKind: "text",
  count: "1",
};

const posts = () =>
  tauriFetch.mock.calls.map(([url, o]) => ({
    url: String(url),
    body: JSON.parse((o as { body: string }).body),
    auth: JSON.stringify((o as { headers: unknown }).headers),
  }));

/** Boot-status per server id: a feature list, or null (unreadable). */
const boot = (byId: Record<string, string[] | null>) =>
  vi.mocked(getBootStatus).mockImplementation(async (scope) => {
    const f = byId[scope.id];
    return f ? ({ features: f } as never) : null;
  });

const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

beforeEach(() => {
  // Flag-off parity: `zen.multiServer` now defaults on; pin it off.
  useMultiServerPrefs.setState({ multiServer: false });
  tauriFetch.mockReset();
  tauriFetch.mockResolvedValue({ ok: true, status: 200, text: async () => "{}" });
  vi.mocked(connectServer).mockReset();
  vi.mocked(getBootStatus).mockReset();
  resetPushRegisterState();
  pushStore.enabled = true;
  useServersStore.setState({
    servers: [HOME, WORK, LAN],
    activeServerId: "s1",
    tokens: { s1: "t1", s2: "t2", s4: "t4" },
    recovery: {},
  });
});

describe("a Voice & Chat only conversation's push (voice-chat-push-v1)", () => {
  const VC = { ...THREAD, addr: "vc:demo:alice", conversationId: "vc:p-1:alice", seq: "7" };

  it("in the app: opens that shared agent's Thread, its list keyed on it", async () => {
    noteBootStatus("s2", { phase: "ready", features: ["voice-chat-push-v1", "voice-chat-role-v1"] });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    tapBack.prepare.mockClear();
    const navigate = vi.fn();
    await routeTap(VC, navigate);
    expect(tapBack.prepare).toHaveBeenCalledWith("s2", "demo");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=demo&seq=7");
    __resetScopesForTests();
  });

  it("a cold start opens it too", async () => {
    noteBootStatus("s2", { phase: "ready", features: ["voice-chat-push-v1"] });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    tapBack.prepare.mockClear();
    const navigate = vi.fn();
    await routeTap(VC, navigate, { cold: true });
    expect(tapBack.prepare).toHaveBeenCalledWith("s2", "demo");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=demo&seq=7");
    __resetScopesForTests();
  });

  it("a server without the feature: the address as sent, nothing changes", async () => {
    noteBootStatus("s2", { phase: "ready", features: ["voice-chat-role-v1"] });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap(VC, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=vc%3Ademo%3Aalice&seq=7");
    __resetScopesForTests();
  });

  it("any other address is never touched", async () => {
    noteBootStatus("s2", { phase: "ready", features: ["voice-chat-push-v1"] });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
    __resetScopesForTests();
  });
});

describe("thread tap server match", () => {
  it("matches on the relay-stamped subdomain", () => {
    expect(matchTapServer(THREAD, [HOME, WORK])?.id).toBe("s2");
    expect(matchTapServer({ ...THREAD, subdomain: "RILEY" }, [HOME, WORK])?.id).toBe("s1");
  });

  it("instanceId only breaks a tie between servers on the same host", () => {
    const ids = { s2: "other", s3: "inst-w" };
    expect(matchTapServer(THREAD, [WORK, WORK2], { instanceIds: ids })?.id).toBe("s3");
    // No instanceId winner: the active server, then a signed-in one.
    expect(
      matchTapServer({ ...THREAD, instanceId: "zzz" }, [WORK, WORK2], { instanceIds: ids, activeServerId: "s3" })?.id
    ).toBe("s3");
  });

  it("principal picks the account when host and instance tie", () => {
    const ids = { o1: "inst-r", m1: "inst-r" };
    const tap = { ...THREAD, subdomain: "riley", instanceId: "inst-r" };
    const ctx = { instanceIds: ids, activeServerId: "o1" };
    expect(matchTapServer({ ...tap, principal: "bob" }, [R_OWNER, R_MEMBER], ctx)?.id).toBe("m1");
    expect(matchTapServer({ ...tap, principal: "BOB" }, [R_OWNER, R_MEMBER], ctx)?.id).toBe("m1");
    expect(
      matchTapServer({ ...tap, principal: "riley" }, [R_OWNER, R_MEMBER], { ...ctx, activeServerId: "m1" })?.id
    ).toBe("o1");
  });

  it("an `owner` principal maps to the account whose whoami says owner", () => {
    const tap = { ...THREAD, subdomain: "riley", instanceId: "", principal: "owner" };
    const identities = {
      o1: { username: "riley", owner: false, role: "owner" },
      m1: { username: "bob", owner: false, role: "member" },
    };
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER], { identities, activeServerId: "m1" })?.id).toBe("o1");
    // The `owner` bit counts too.
    expect(
      matchTapServer(tap, [R_OWNER, R_MEMBER], {
        identities: { o1: { username: "riley", owner: true }, m1: { username: "bob" } },
        activeServerId: "m1",
      })?.id
    ).toBe("o1");
    // A member whoami never claims `owner`.
    expect(
      matchTapServer(tap, [R_OWNER, R_MEMBER], {
        identities: { m1: { username: "bob", role: "member" } },
        activeServerId: "m1",
      })?.id
    ).toBe("m1"); // unresolved → active fallback, not a principal match
  });

  it("still ambiguous: the active one if it is a candidate, else ignored", () => {
    const tap = { ...THREAD, subdomain: "riley", instanceId: "", principal: "owner" };
    // whoami unknown for both: `owner` cannot pick.
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER], { activeServerId: "m1" })?.id).toBe("m1");
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER], { activeServerId: "s2" })).toBeNull();
    // No principal at all (older server) and nothing active among them.
    expect(matchTapServer({ ...tap, principal: "" }, [R_OWNER, R_MEMBER], { activeServerId: null })).toBeNull();
    // The principal narrows to two; the active one must be among those two.
    const dup = srv("m2", "https://riley.k2.dev", "bob");
    const p = { ...tap, principal: "bob" };
    expect(matchTapServer(p, [R_OWNER, R_MEMBER, dup], { activeServerId: "m2" })?.id).toBe("m2");
    expect(matchTapServer(p, [R_OWNER, R_MEMBER, dup], { activeServerId: "o1" })).toBeNull();
  });

  it("an instanceId-only match (no subdomain match) is ignored", () => {
    const ids = { s1: "inst-w", s4: "inst-w" };
    expect(matchTapServer({ ...THREAD, subdomain: "" }, [HOME, LAN], { instanceIds: ids })).toBeNull();
    expect(matchTapServer({ ...THREAD, subdomain: "nobody" }, [HOME, LAN], { instanceIds: ids })).toBeNull();
  });

  it("never matches on projectId", () => {
    const tap = { kind: "thread", addr: "k2", projectId: "s1" };
    expect(matchTapServer(tap, [HOME, WORK])).toBeNull();
  });

  it("the deep link is /zen?addr=&seq=", () => {
    expect(tapPath(THREAD)).toBe("/zen?addr=k2%2Freviewer&seq=418");
    expect(tapPath({ ...THREAD, seq: "" })).toBe("/zen?addr=k2%2Freviewer");
    expect(tapPath({ ...THREAD, addr: "" })).toBeNull();
  });
});

describe("routeTap", () => {
  it("an approval push opens the Thread, then the native approval screen on the push's server", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    vi.mocked(openApproval).mockClear();
    const navigate = vi.fn();
    await routeTap({ ...THREAD, approval: "1", requestId: "ap_0123456789abcdef" }, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
    expect(openApproval).toHaveBeenCalledWith("s2", "https://work.k2.dev", "ap_0123456789abcdef");
  });

  it("a plain thread push, or a bad request id, opens no approval screen", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    vi.mocked(openApproval).mockClear();
    await routeTap(THREAD, vi.fn());
    await routeTap({ ...THREAD, approval: "1", requestId: "ap_../x" }, vi.fn());
    expect(openApproval).not.toHaveBeenCalled();
    expect(approvalTapRequest({ approval: "1", requestId: "ap_0123456789abcdef" })).toBe("ap_0123456789abcdef");
    expect(approvalTapRequest({ requestId: "ap_0123456789abcdef" })).toBeNull();
  });

  it("switches to the matched server, then opens the thread", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(connectServer).toHaveBeenCalledWith("s2");
    expect(useServersStore.getState().activeServerId).toBe("s2");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("the active server: no switch", async () => {
    const navigate = vi.fn();
    await routeTap({ ...THREAD, subdomain: "riley" }, navigate);
    expect(connectServer).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("a tie reads instanceId fresh from boot-status", async () => {
    useServersStore.setState({ servers: [HOME, WORK, WORK2], tokens: { s1: "t1", s2: "t2", s3: "t3" } });
    vi.mocked(getBootStatus).mockImplementation(async (scope) => ({
      instanceId: scope.id === "s3" ? "inst-w" : "old",
      features: [],
      version: null,
    }));
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    await routeTap(THREAD, vi.fn());
    expect(getBootStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s2" }),
      expect.objectContaining({ fresh: true })
    );
    expect(useServersStore.getState().activeServerId).toBe("s3");
  });

  it("an `owner` principal reads whoami for each tied account", async () => {
    useServersStore.setState({
      servers: [R_OWNER, R_MEMBER],
      activeServerId: "m1",
      tokens: { o1: "to", m1: "tm" },
    });
    tauriFetch.mockImplementation(async (_url: string, o: { headers: unknown }) => {
      const owner = JSON.stringify(o.headers).includes("Bearer to\"");
      const body = owner
        ? { username: "riley", owner: false, role: "owner" }
        : { username: "bob", role: "member" };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap({ ...THREAD, subdomain: "riley", instanceId: "", principal: "owner" }, navigate);
    expect(tauriFetch).toHaveBeenCalledWith("https://riley.k2.dev/cli/auth/whoami", expect.anything());
    expect(getBootStatus).not.toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("o1");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("no subdomain match: ignored, no switch, no navigation", async () => {
    const navigate = vi.fn();
    await routeTap({ ...THREAD, subdomain: "stranger" }, navigate);
    expect(navigate).not.toHaveBeenCalled();
    expect(getBootStatus).not.toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("s1");
  });

  it("a server that needs sign-in: stays put", async () => {
    vi.mocked(connectServer).mockResolvedValue("signin-required");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(navigate).not.toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("s1");
  });

  it("a warm thread tap through the plugin listener", async () => {
    vi.mocked(connectServer).mockResolvedValue("revived");
    const navigate = vi.fn();
    await attachPushNavigation(navigate);
    listeners.tap(THREAD);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418"));
  });

  it("the open chat is read before the server switch, and the list put under the Thread right before it opens", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    tapBack.prepare.mockClear();
    tapBack.settle.mockClear();
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(tapBack.prepare).toHaveBeenCalledWith("s2", "k2/reviewer");
    expect(tapBack.prepare.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(connectServer).mock.invocationCallOrder[0]);
    expect(tapBack.settle).toHaveBeenCalledTimes(1);
    expect(tapBack.settle.mock.invocationCallOrder[0]).toBeLessThan(navigate.mock.invocationCallOrder[0]);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("a server that can't be switched to: the list stays as it was", async () => {
    vi.mocked(connectServer).mockResolvedValue("signin-required");
    tapBack.settle.mockClear();
    await routeTap(THREAD, vi.fn());
    expect(tapBack.settle).not.toHaveBeenCalled();
  });

  it("a cold start puts its list under it too", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    tapBack.settle.mockClear();
    const navigate = vi.fn();
    await routeTap(THREAD, navigate, { cold: true });
    expect(tapBack.settle).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("a project tap from another server switches to it, then opens the project", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap({ kind: "project", groupId: "g1", subdomain: "work" }, navigate);
    expect(connectServer).toHaveBeenCalledWith("s2");
    expect(useServersStore.getState().activeServerId).toBe("s2");
    expect(navigate).toHaveBeenCalledWith("/zen?project=g1");
  });

  it("a project tap: same server or no match keeps the current server", async () => {
    const navigate = vi.fn();
    await routeTap({ kind: "project", groupId: "g1", subdomain: "riley" }, navigate);
    await routeTap({ kind: "project", groupId: "g2", subdomain: "nobody" }, navigate);
    expect(connectServer).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/zen?project=g1");
    expect(navigate).toHaveBeenCalledWith("/zen?project=g2");
  });

  it("a project tap whose server needs a sign-in is dropped", async () => {
    vi.mocked(connectServer).mockResolvedValue("needs-login" as never);
    const navigate = vi.fn();
    await routeTap({ kind: "project", groupId: "g1", subdomain: "work" }, navigate);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("ticket taps are unchanged", async () => {
    const navigate = vi.fn();
    await routeTap({ kind: "ticket", feedbackId: "f1", subdomain: "work" }, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?ticket=f1");
    expect(connectServer).not.toHaveBeenCalled();
  });
});

function homeWith(...addresses: string[]) {
  useHomesStore.setState({
    homes: [{ id: "h1", name: "Home", rows: addresses.map((address) => ({ address, workspaceId: null, label: address })) }],
    selectedId: "h1",
  });
}

describe("routeTap with rooms (flag on, MA23)", () => {
  beforeEach(() => {
    __resetScopesForTests();
    useMultiServerPrefs.setState({ multiServer: true });
  });
  afterEach(() => useMultiServerPrefs.setState({ multiServer: false }));

  it("a thread tap from another server opens a room there when the agent is on the Home: no switch, no connect", async () => {
    homeWith("k2::work.k2.dev");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418&server=work.k2.dev");
    expect(connectServer).not.toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("s1");
  });

  it("an agent not on the Home on screen switches to its server first", async () => {
    homeWith("other::work.k2.dev", "k2::riley.k2.dev");
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(connectServer).toHaveBeenCalledWith("s2");
    expect(useServersStore.getState().activeServerId).toBe("s2");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("a sidecar's workspace on the Home counts (k2/reviewer → k2)", () => {
    homeWith("k2::work.k2.dev");
    expect(agentInSelectedHome({ url: "https://work.k2.dev" }, "K2/reviewer")).toBe(true);
    expect(agentInSelectedHome({ url: "https://riley.k2.dev" }, "k2/reviewer")).toBe(false);
  });

  it("Homes sync (K2 0.46.1): a row spelt with the box serverId counts as that server, old hostKey rows still do", async () => {
    // work.k2.dev (s2) reported serverId 0123456789abcdef in /boot-status.
    noteBootStatus("s2", { version: "0.46.1", serverId: "0123456789ABCDEF" });
    expect(useHomeServerIds.getState().bySaved.s2).toBe("0123456789abcdef");
    homeWith("k2::0123456789abcdef");
    const s2 = useServersStore.getState().servers.find((s) => s.id === "s2")!;
    expect(agentInSelectedHome(s2, "k2/reviewer")).toBe(true);
    expect(agentInSelectedHome({ url: "https://work.k2.dev" }, "k2/reviewer")).toBe(false); // no id: no box
    const s1 = useServersStore.getState().servers.find((s) => s.id === "s1")!;
    expect(agentInSelectedHome(s1, "k2/reviewer")).toBe(false);
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418&server=work.k2.dev");
    expect(connectServer).not.toHaveBeenCalled();
    // The old form still resolves until it is migrated.
    homeWith("k2::work.k2.dev");
    expect(agentInSelectedHome(s2, "k2/reviewer")).toBe(true);
    useHomeServerIds.setState({ bySaved: {}, hostByBox: {} });
  });

  it("a server known to be below the floor (0.41.6) still switches, the old way", async () => {
    homeWith("k2::work.k2.dev");
    noteBootStatus("s2", { version: "0.41.5" });
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap(THREAD, navigate);
    expect(connectServer).toHaveBeenCalledWith("s2");
    expect(useServersStore.getState().activeServerId).toBe("s2");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=418");
  });

  it("a ticket tap from another server makes it the default first (Tickets stay on the default)", async () => {
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap({ kind: "ticket", feedbackId: "f1", subdomain: "work" }, navigate);
    expect(useServersStore.getState().activeServerId).toBe("s2");
    expect(navigate).toHaveBeenCalledWith("/zen?ticket=f1");
  });
});

describe("registration", () => {
  it("registers on the active server and every signed-in server with thread-push-v1", async () => {
    boot({ s2: ["thread-push-v1"], s4: [] });
    await registerAllSignedIn();
    const urls = posts().map((p) => p.url).sort();
    expect(urls).toEqual([
      "https://riley.k2.dev/cli/push/register-device",
      "https://work.k2.dev/cli/push/register-device",
    ]);
    expect(posts()[0].body).toEqual({ deviceId: "dev-1", platform: "apns", token: "apns-tok" });
    // A signed-out server is never asked.
    expect(getBootStatus).not.toHaveBeenCalledWith(expect.objectContaining({ id: "s3" }));
  });

  it("foreground: no re-register within the throttle once every server took it", async () => {
    boot({ s2: ["thread-push-v1"], s4: [] });
    await registerAllSignedIn();
    tauriFetch.mockClear();
    expect(registerOnForeground(Date.now() + 60_000)).toBeNull();
    await registerOnForeground(Date.now() + PUSH_REREGISTER_MS + 1);
    expect(posts()).toHaveLength(2);
  });

  it("a server that could not be reached: the foreground retries only it, on its backoff (2, 10, 30 min)", async () => {
    boot({ s2: null, s4: [] });
    await registerAllSignedIn();
    expect(posts().map((p) => p.url)).toEqual(["https://riley.k2.dev/cli/push/register-device"]);
    tauriFetch.mockClear();
    vi.mocked(getBootStatus).mockClear();
    const t0 = Date.now();
    // Not before its first pause.
    expect(registerOnForeground(t0 + 60_000)).toBeNull();
    // Still unreachable at 2 min: only it is asked (no POST anywhere).
    await registerOnForeground(t0 + PUSH_RETRY_MS[0] + 1_000);
    expect(posts()).toHaveLength(0);
    expect(vi.mocked(getBootStatus).mock.calls.map(([s]) => s.id)).toEqual(["s2"]);
    // Next pause is 10 min.
    const t1 = Date.now();
    expect(registerOnForeground(t1 + PUSH_RETRY_MS[0] + 1_000)).toBeNull();
    boot({ s2: ["thread-push-v1"], s4: [] });
    await registerOnForeground(t1 + PUSH_RETRY_MS[1] + 1_000);
    expect(posts().map((p) => p.url)).toEqual(["https://work.k2.dev/cli/push/register-device"]);
    // Every server took it now: the 30-min throttle holds for all.
    expect(registerOnForeground(Date.now() + 60_000)).toBeNull();
    expect(registerOnForeground(Date.now() + PUSH_RETRY_MS[1] + 1_000)).toBeNull();
  });

  it("a register POST that failed: only that server retries, after 2 min; the rest keep the 30-min throttle", async () => {
    boot({ s2: ["thread-push-v1"], s4: [] });
    tauriFetch.mockImplementation(async (url: string) =>
      String(url).startsWith("https://work.k2.dev")
        ? { ok: false, status: 502, text: async () => "" }
        : { ok: true, status: 200, text: async () => "{}" }
    );
    await registerAllSignedIn();
    tauriFetch.mockClear();
    tauriFetch.mockResolvedValue({ ok: true, status: 200, text: async () => "{}" });
    expect(registerOnForeground(Date.now() + 1_000)).toBeNull();
    await registerOnForeground(Date.now() + PUSH_RETRY_MS[0] + 1_000);
    expect(posts().map((p) => p.url)).toEqual(["https://work.k2.dev/cli/push/register-device"]);
    tauriFetch.mockClear();
    expect(registerOnForeground(Date.now() + PUSH_RETRY_MS[0] + 1_000)).toBeNull();
    // Once the throttle runs out everywhere: one run on every server.
    await registerOnForeground(Date.now() + PUSH_REREGISTER_MS + 1);
    expect(posts()).toHaveLength(2);
  });

  it("the backoff stays at 30 min after three misses in a row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Only the unreachable server is signed in (the rest would come due
      // on their own 30-min throttle meanwhile).
      useServersStore.setState({ tokens: { s2: "t2" } });
      boot({ s2: null });
      await registerAllSignedIn();
      for (const pause of PUSH_RETRY_MS) {
        const t = Date.now();
        expect(registerOnForeground(t + pause - 1_000)).toBeNull();
        vi.setSystemTime(t + pause + 1_000);
        await registerOnForeground();
      }
      const t = Date.now();
      expect(registerOnForeground(t + PUSH_RETRY_MS[2] - 1_000)).toBeNull();
      vi.setSystemTime(t + PUSH_RETRY_MS[2] + 1_000);
      const run = registerOnForeground();
      expect(run).not.toBeNull();
      await run;
    } finally {
      vi.useRealTimers();
    }
  });

  it("the homeChatArrived plugin event reaches the Home chat listeners", async () => {
    const { onHomeChatPushArrived } = await import("./homeChatPush");
    const heard: Array<[string, string]> = [];
    const off = onHomeChatPushArrived((s, c) => heard.push([s, c]));
    const detach = await attachPushNavigation(vi.fn());
    listeners.homeChatArrived?.({ server: "s2", conv: "55" });
    listeners.homeChatArrived?.({ server: "s2" });
    expect(heard).toEqual([["s2", "55"]]);
    off();
    detach();
  });

  it("concurrent calls share one run", async () => {
    boot({ s2: ["thread-push-v1"], s4: [] });
    await Promise.all([registerAllSignedIn(), registerAllSignedIn()]);
    expect(posts()).toHaveLength(2);
  });

  it("push off: nothing registers", async () => {
    pushStore.enabled = false;
    boot({ s2: ["thread-push-v1"], s4: ["thread-push-v1"] });
    await registerAllSignedIn();
    expect(tauriFetch).not.toHaveBeenCalled();
  });

  it("a login (new token) registers on that server", async () => {
    boot({ s2: ["thread-push-v1"], s3: ["thread-push-v1"], s4: ["thread-push-v1"] });
    const stop = watchPushRegistrations();
    await flush();
    tauriFetch.mockClear();
    useServersStore.setState({
      servers: [HOME, WORK, LAN, WORK2],
      tokens: { ...useServersStore.getState().tokens, s3: "fresh" },
    });
    await flush();
    stop();
    expect(posts().map((p) => p.url)).toEqual(["https://work.k2.dev/cli/push/register-device"]);
    expect(posts()[0].auth).toContain("fresh");
  });

  it("remove unregisters first, with the token it is about to drop", async () => {
    useServersStore.getState().removeServer("s2");
    await flush();
    // Unregister first (live token), then the session revoke.
    expect(posts()).toEqual([
      expect.objectContaining({
        url: "https://work.k2.dev/cli/push/unregister-device",
        body: { deviceId: "dev-1" },
      }),
      expect.objectContaining({ url: "https://work.k2.dev/cli/auth/logout" }),
    ]);
    expect(posts()[0].auth).toContain("t2");
    expect(useServersStore.getState().tokens.s2).toBeUndefined();
  });

  it("sign-out unregisters too; a server with no token is not called", async () => {
    signOutServer("s1");
    await flush();
    expect(posts().map((p) => p.url)).toEqual([
      "https://riley.k2.dev/cli/push/unregister-device",
      "https://riley.k2.dev/cli/auth/logout",
    ]);
    expect(posts()[0].auth).toContain("t1");
    tauriFetch.mockClear();
    signOutServer("s1");
    await flush();
    expect(tauriFetch).not.toHaveBeenCalled();
  });
});

describe("call taps (K2 0.46.13 push kind `call`)", () => {
  it("go to the DM calls, on the push's server, never through a server switch", async () => {
    calls.route.mockClear();
    const navigate = vi.fn();
    const tap = { kind: "call", subdomain: "work", callId: "4455", conversationId: "900", callState: "ringing", action: "accept" };
    await routeTap(tap, navigate);
    expect(calls.route).toHaveBeenCalledTimes(1);
    const [given, resolve, known] = calls.route.mock.calls[0] as unknown as [
      typeof tap,
      () => Promise<string | null>,
      (id: string) => boolean,
    ];
    expect(given).toBe(tap);
    expect(known("s2")).toBe(true);
    expect(known("nope")).toBe(false);
    // The fallback resolver is the thread taps' own server match.
    await expect(resolve()).resolves.toBe("s2");
    expect(navigate).not.toHaveBeenCalled();
    expect(connectServer).not.toHaveBeenCalled();
  });
});
