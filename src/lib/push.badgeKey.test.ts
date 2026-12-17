// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

// badgeKey (K2 0.46.1): learned from register-device and the device
// read-back; picks between two logins on one host when a tap carries it.

const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === "plugin:k2-push|is_available") return { available: true, platform: "ios" };
  if (cmd === "plugin:k2-push|request_permission") return { granted: true };
  if (cmd === "plugin:k2-push|get_token") return { token: "tok", platform: "apns" };
  if (cmd === "aps_environment") return "production";
  throw new Error(`unexpected ${cmd}`);
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => invoke(cmd),
  addPluginListener: vi.fn(async () => ({ unregister: vi.fn() })),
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
vi.mock("../api/client", () => ({
  FEATURE_THREAD_PUSH: "thread-push-v1",
  getBootStatus: vi.fn(),
  serverHasFeature: vi.fn(),
}));
vi.mock("../zen/pushReturn", () => ({
  currentRoute: () => ({ path: "/zen" }),
  prepareThreadTap: vi.fn(() => () => {}),
  openHomeChatFromTap: vi.fn(),
}));

import { getBootStatus, serverHasFeature } from "../api/client";
import { useServersStore, type ServerEntry } from "../stores/servers";
import { connectServer } from "./revive";
import { __resetBadgeKeysForTests, badgeKeyOf, learnBadgeKey, readBadgeKeys } from "./badgeKeys";
import {
  matchTapServer,
  readBackPreviews,
  registerAllSignedIn,
  resetPushRegisterState,
  resolveTapServer,
  routeTap,
} from "./push";

const srv = (id: string, url: string, username = "u"): ServerEntry => ({
  id,
  nickname: id,
  url,
  username,
  rememberPassword: false,
});
// Two logins on one host and one daemon: the owner and a member.
const R_OWNER = srv("o1", "https://riley.k2.dev", "riley");
const R_MEMBER = srv("m1", "https://riley.k2.dev", "bob");
const WORK = srv("s2", "https://work.k2.dev");

const THREAD = {
  kind: "thread",
  subdomain: "riley",
  instanceId: "inst-r",
  addr: "k2/reviewer",
  seq: "9",
};

const reply = (body: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 502,
  text: async () => JSON.stringify(body),
});

beforeEach(() => {
  localStorage.clear();
  __resetBadgeKeysForTests();
  tauriFetch.mockReset();
  tauriFetch.mockResolvedValue(reply({ ok: true }));
  vi.mocked(getBootStatus).mockReset();
  vi.mocked(getBootStatus).mockResolvedValue({ features: ["thread-push-v1"] } as never);
  vi.mocked(connectServer).mockReset();
  resetPushRegisterState();
  pushStore.enabled = true;
  useServersStore.setState({
    servers: [R_OWNER, R_MEMBER, WORK],
    activeServerId: "o1",
    tokens: { o1: "to", m1: "tm", s2: "tw" },
    recovery: {},
  });
});

describe("matchTapServer with badgeKey", () => {
  const badgeKeys = { o1: "bkO", m1: "bkM", s2: "bkW" };

  it("picks the login whose badgeKey matches, between two logins on one host", () => {
    const servers = [R_OWNER, R_MEMBER, WORK];
    expect(matchTapServer({ ...THREAD, badgeKey: "bkM" }, servers, { badgeKeys, activeServerId: "o1" })?.id).toBe(
      "m1"
    );
    expect(matchTapServer({ ...THREAD, badgeKey: "bkO" }, servers, { badgeKeys, activeServerId: "m1" })?.id).toBe(
      "o1"
    );
  });

  it("wins over a conflicting principal (badgeKey comes first)", () => {
    const tap = { ...THREAD, badgeKey: "bkM", principal: "riley" };
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER], { badgeKeys })?.id).toBe("m1");
  });

  it("an unknown key falls back to instanceId / principal / active", () => {
    const tap = { ...THREAD, badgeKey: "bkNew", principal: "bob" };
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER], { badgeKeys, activeServerId: "o1" })?.id).toBe("m1");
    expect(
      matchTapServer({ ...THREAD, badgeKey: "bkNew" }, [R_OWNER, R_MEMBER], { activeServerId: "m1" })?.id
    ).toBe("m1");
    expect(matchTapServer({ ...THREAD, badgeKey: "bkNew" }, [R_OWNER, R_MEMBER], { activeServerId: null })).toBeNull();
  });

  it("never routes by badgeKey across hosts: the subdomain stays the anchor", () => {
    // The key belongs to the work login, but the push says riley.
    const tap = { ...THREAD, badgeKey: "bkW" };
    expect(matchTapServer(tap, [R_OWNER, R_MEMBER, WORK], { badgeKeys, activeServerId: "o1" })?.id).toBe("o1");
    expect(matchTapServer({ ...tap, subdomain: "" }, [WORK], { badgeKeys })).toBeNull();
    expect(matchTapServer({ ...tap, subdomain: "stranger" }, [WORK], { badgeKeys })).toBeNull();
  });

  it("a shared key (owner token + owner-linked login) narrows, then the usual tiebreaks", () => {
    const dup = srv("o2", "https://riley.k2.dev", "riley");
    const keys = { o1: "bkO", o2: "bkO", m1: "bkM" };
    expect(
      matchTapServer({ ...THREAD, badgeKey: "bkO" }, [R_OWNER, dup, R_MEMBER], { badgeKeys: keys, activeServerId: "o2" })
        ?.id
    ).toBe("o2");
    // Active is the member: not among the two key holders → ignored.
    expect(
      matchTapServer({ ...THREAD, badgeKey: "bkO" }, [R_OWNER, dup, R_MEMBER], { badgeKeys: keys, activeServerId: "m1" })
    ).toBeNull();
  });
});

describe("routeTap with badgeKey", () => {
  it("a learned key settles a tie without probing boot-status or whoami", async () => {
    learnBadgeKey("o1", "bkO");
    learnBadgeKey("m1", "bkM");
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    const navigate = vi.fn();
    await routeTap({ ...THREAD, badgeKey: "bkM", principal: "bob" }, navigate);
    expect(getBootStatus).not.toHaveBeenCalled();
    expect(tauriFetch).not.toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("m1");
    expect(navigate).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&seq=9");
  });

  it("an unknown key still probes (instanceId)", async () => {
    vi.mocked(getBootStatus).mockImplementation(async (scope) => ({
      instanceId: scope.id === "m1" ? "inst-r" : "old",
      features: [],
      version: null,
    }) as never);
    vi.mocked(connectServer).mockResolvedValue("still-valid");
    await routeTap({ ...THREAD, badgeKey: "bkUnknown" }, vi.fn());
    expect(getBootStatus).toHaveBeenCalled();
    expect(useServersStore.getState().activeServerId).toBe("m1");
  });
});

describe("learning the badgeKey", () => {
  it("from the register-device reply, per server", async () => {
    tauriFetch.mockImplementation(async (url: string) =>
      reply(
        url.includes("work")
          ? { ok: true, badgeKey: "bkW" }
          : { ok: true, badgeKey: url.includes("riley") ? "bkR" : undefined }
      )
    );
    await registerAllSignedIn();
    expect(badgeKeyOf("s2")).toBe("bkW");
    expect(badgeKeyOf("o1")).toBe("bkR");
  });

  it("an older daemon (no badgeKey) leaves what was learned", async () => {
    learnBadgeKey("s2", "bkW");
    tauriFetch.mockResolvedValue(reply({ ok: true }));
    await registerAllSignedIn();
    expect(badgeKeyOf("s2")).toBe("bkW");
  });

  it("from the device read-back (GET /cli/push/device)", async () => {
    vi.mocked(serverHasFeature).mockResolvedValue(true);
    tauriFetch.mockResolvedValue(reply({ ok: true, previews: true, badgeKey: "bkW2" }));
    await readBackPreviews("s2");
    expect(badgeKeyOf("s2")).toBe("bkW2");
  });

  it("is dropped when the server is removed", async () => {
    learnBadgeKey("s2", "bkW");
    useServersStore.getState().removeServer("s2");
    expect(readBadgeKeys()).toEqual({});
  });
});

describe("matchTapServer across hosted zones (fqdn, cross-zone aliases)", () => {
  // One box, one login, saved under both zones; plus a second box.
  const R_K2 = srv("rk", "https://dana.k2.dev", "dana");
  const R_Z2 = srv("rz", "https://dana.k5.dev", "dana");
  const OTHER_Z2 = srv("oz", "https://other.k5.dev");
  const TAP = { kind: "thread", subdomain: "dana", addr: "k2/reviewer" };

  it("no fqdn: the subdomain in any hosted zone", () => {
    expect(matchTapServer(TAP, [R_Z2, OTHER_Z2])?.id).toBe("rz");
    expect(matchTapServer(TAP, [R_K2, OTHER_Z2])?.id).toBe("rk");
    expect(matchTapServer(TAP, [srv("u", "https://dana.zone3.test"), OTHER_Z2])).toBeNull();
  });

  it("fqdn present: exactly that host, else the same label in the other zone", () => {
    expect(matchTapServer({ ...TAP, fqdn: "dana.k5.dev" }, [R_K2, R_Z2, WORK], { activeServerId: "s2" })?.id).toBe(
      "rz"
    );
    expect(matchTapServer({ ...TAP, fqdn: "dana.k2.dev" }, [R_K2, R_Z2, WORK], { activeServerId: "rz" })?.id).toBe(
      "rk"
    );
    // The fqdn names the other zone of the only saved alias.
    expect(matchTapServer({ ...TAP, fqdn: "dana.k5.dev" }, [R_K2, WORK])?.id).toBe("rk");
    expect(matchTapServer({ ...TAP, fqdn: "dana.k2.dev" }, [R_Z2, WORK])?.id).toBe("rz");
    // An fqdn without a subdomain names nothing.
    expect(matchTapServer({ kind: "thread", fqdn: "other.k5.dev" }, [R_K2, OTHER_Z2])).toBeNull();
  });

  it("a junk fqdn (or one naming another label) falls back to the subdomain; one in another zone names nothing", () => {
    for (const fqdn of ["not a host", "dana.k5.dev:443", "https://x.k5.dev", "other.k5.dev", "dana"]) {
      expect(matchTapServer({ ...TAP, fqdn }, [R_Z2, OTHER_Z2])?.id, fqdn).toBe("rz");
    }
    // A valid fqdn naming its own label in a zone that isn't hosted is that
    // label in another namespace (a partner zone has labels of its own):
    // it names no hosted server, so the tap opens nothing.
    expect(matchTapServer({ ...TAP, fqdn: "dana.zone3.test" }, [R_K2, OTHER_Z2])).toBeNull();
  });

  it("a foreign fqdn (custom domain, IP, web edge, another label) lands on the push's own box or nowhere", () => {
    const CORP = srv("corp", "https://corp.example.com");
    const IP = srv("ip", "https://10.0.0.5");
    const EDGE = srv("edge", "https://x.app.k2.dev");
    for (const fqdn of ["corp.example.com", "10.0.0.5", "x.app.k2.dev", "other.k5.dev"]) {
      expect(matchTapServer({ ...TAP, fqdn }, [R_K2, CORP, IP, EDGE, OTHER_Z2])?.id, fqdn).toBe("rk");
      expect(matchTapServer({ ...TAP, fqdn }, [CORP, IP, EDGE, OTHER_Z2]), fqdn).toBeNull();
    }
  });

  it("a sealed tap's k2ServerId (the key that opened it) wins over the payload, and fails closed when gone", async () => {
    const CORP = srv("corp", "https://corp.example.com");
    useServersStore.setState({ servers: [R_K2, CORP], activeServerId: "corp", tokens: { rk: "t1", corp: "t2" } });
    expect((await resolveTapServer({ ...TAP, fqdn: "corp.example.com", k2ServerId: "rk", k2KeyId: "k1" }))?.id).toBe("rk");
    expect((await resolveTapServer({ ...TAP, fqdn: "corp.example.com" }))?.id).toBe("rk");
    // Sealed, but its server is gone: none (never the label's server).
    expect(await resolveTapServer({ ...TAP, k2ServerId: "gone", k2KeyId: "k1" })).toBeNull();
    expect(await resolveTapServer({ ...TAP, k2KeyId: "k1" })).toBeNull();
    // A clear push's own k2ServerId (no k2KeyId) doesn't steer: the host decides.
    expect((await resolveTapServer({ ...TAP, k2ServerId: "corp" }))?.id).toBe("rk");
  });

  it("one box saved under both zones: instanceId when known, else the active one, else the first", () => {
    const tap = { ...TAP, instanceId: "i-k5" };
    expect(matchTapServer(tap, [R_K2, R_Z2], { instanceIds: { rk: "i-k2", rz: "i-k5" } })?.id).toBe("rz");

    expect(matchTapServer(TAP, [R_K2, R_Z2], { activeServerId: "rz" })?.id).toBe("rz");
    expect(matchTapServer(TAP, [R_K2, R_Z2], { activeServerId: "s2" })?.id).toBe("rk");
    expect(matchTapServer(TAP, [R_Z2, R_K2], { activeServerId: null })?.id).toBe("rz");
  });

  it("still ambiguous: two logins on one host, or different logins across zones", () => {
    const member = srv("mz", "https://dana.k5.dev", "carol");
    expect(matchTapServer(TAP, [R_K2, member], { activeServerId: null })).toBeNull();
    expect(matchTapServer(TAP, [srv("o2", "https://dana.k2.dev", "dana"), srv("m2", "https://dana.k2.dev", "carol"), R_Z2], { activeServerId: null })).toBeNull();
    // The badgeKey still picks the login.
    expect(matchTapServer({ ...TAP, badgeKey: "bkB" }, [R_K2, member], { badgeKeys: { mz: "bkB" } })?.id).toBe("mz");
  });
});

// A partner server (another brand's zone, lib/partnerZones) has labels of
// its own: a push is never matched to it by label, and a push whose fqdn
// is its label under a zone that isn't hosted names no hosted server.
// Example zone only (partner.example).
describe("matchTapServer never picks a partner server by label", () => {
  const PARTNER = srv("p1", "https://riley.partner.example", "riley");
  it("a label match lands on the hosted box, never the partner host", () => {
    expect(matchTapServer({ ...THREAD, subdomain: "riley" }, [PARTNER, R_OWNER], {})?.id).toBe("o1");
    expect(matchTapServer({ ...THREAD, subdomain: "riley" }, [PARTNER], {})).toBeNull();
    // Not even when its learned badgeKey is the push's: the label step
    // never reaches it.
    expect(matchTapServer({ ...THREAD, subdomain: "riley", badgeKey: "bkP" }, [PARTNER], { badgeKeys: { p1: "bkP" } })).toBeNull();
  });

  it("a push naming its label under a partner zone opens nothing", () => {
    expect(matchTapServer({ ...THREAD, subdomain: "riley", fqdn: "riley.partner.example" }, [PARTNER, R_OWNER], {})).toBeNull();
  });
});
