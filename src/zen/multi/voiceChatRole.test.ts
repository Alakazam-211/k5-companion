// A Voice & Chat only login (K2 0.46.10) on the multi-server surfaces: it
// may open only the agents shared with it, lists them where the server has
// `voice-chat-role-v1`, and says the server needs an update where it
// hasn't. Owner, Admin and Member behave exactly as before.
import { describe, expect, it } from "vitest";
import { blankEntry, roleAllowsRoom, roleListsAgents, type PoolEntry } from "./pool";
import { pickerSectionState, pickerWantsLoad, type PickerSectionInput } from "./homePicker";
import { emptyRemoteRows } from "./remoteRows";
import { resolveRowStatus } from "./rowStatus";
import { sharedNeedsUpdateCopy } from "../sharedChat";

const boot = (features: string[]) => ({ phase: "ready", ready: true, version: "0.46.10", protocol: 1, instanceId: "i", features, at: 1 });
const entry = (role: string | null, features: string[] = []): PoolEntry => ({
  ...blankEntry("b", "bravo.k2.example"),
  reach: "live",
  auth: "ok",
  authKnown: true,
  role,
  boot: boot(features),
});
const picker = (e: PoolEntry): PickerSectionInput => ({
  label: "Bravo",
  hasLogin: true,
  signingIn: false,
  entry: e,
  rows: undefined,
});

describe("roleAllowsRoom", () => {
  it("owner, admin, member and an unread role: unchanged, with or without an agent", () => {
    for (const r of ["owner", "admin", "member", null]) {
      expect(roleAllowsRoom(r)).toBe(true);
      expect(roleAllowsRoom(r, { shared: false })).toBe(true);
      expect(roleAllowsRoom(r, { shared: true })).toBe(true);
    }
    for (const r of ["viewer", "", "guest"]) expect(roleAllowsRoom(r, { shared: true })).toBe(false);
  });

  it("Voice & Chat only: its shared agents only", () => {
    expect(roleAllowsRoom("voice_chat")).toBe(false);
    expect(roleAllowsRoom("voice_chat", null)).toBe(false);
    expect(roleAllowsRoom("voice_chat", {})).toBe(false);
    expect(roleAllowsRoom("voice_chat", { shared: true })).toBe(true);
  });

  it("lists agents where the server has the shared routes", () => {
    expect(roleListsAgents("voice_chat", boot(["voice-chat-role-v1"]))).toBe(true);
    expect(roleListsAgents("voice_chat", boot([]))).toBe(false);
    expect(roleListsAgents("voice_chat", null)).toBe(false);
    for (const r of ["owner", "admin", "member", null]) expect(roleListsAgents(r, boot([]))).toBe(true);
    expect(roleListsAgents("viewer", boot(["voice-chat-role-v1"]))).toBe(false);
  });
});

describe("Add Agent → Other servers", () => {
  it("without the feature: the reworded no-access line, nothing asked", () => {
    const s = pickerSectionState(picker(entry("voice_chat")));
    expect(s).toEqual({ kind: "no-access", copy: sharedNeedsUpdateCopy("Bravo") });
    expect(pickerWantsLoad(picker(entry("voice_chat")), true)).toBe(false);
  });

  it("with it: loads and lists (the shared agents)", () => {
    const e = entry("voice_chat", ["voice-chat-role-v1"]);
    expect(pickerSectionState(picker(e)).kind).toBe("loading");
    expect(pickerWantsLoad(picker(e), true)).toBe(true);
    const rows = { ...emptyRemoteRows(), status: "live" as const, loadedAt: 1, agents: [{ id: "demo", name: "Demo", initial: "D", addr: "demo", shared: true }] };
    expect(pickerSectionState({ ...picker(e), rows })).toMatchObject({ kind: "ok", agents: rows.agents });
  });

  it("other roles keep today's copy", () => {
    expect(pickerSectionState(picker(entry("viewer")))).toEqual({ kind: "no-access", copy: "Your login can’t list agents here" });
  });
});

describe("row status", () => {
  const status = (e: PoolEntry) => resolveRowStatus({ saved: true, hasLogin: true, entry: e, serverLabel: "Bravo" });

  it("a shared agent's row is live on a server with the feature", () => {
    expect(status(entry("voice_chat", ["voice-chat-role-v1"])).kind).toBe("live");
  });

  it("without it: no access, and the server needs an update", () => {
    const s = status(entry("voice_chat"));
    expect(s.kind).toBe("no-access");
    expect(s.detail).toBe(sharedNeedsUpdateCopy("Bravo"));
  });

  it("other roles: today's words", () => {
    const s = status(entry("viewer"));
    expect(s.kind).toBe("no-access");
    expect(s.detail).toBe("Your login on Bravo is viewer. Ask its owner for Member access.");
    expect(status(entry("member")).kind).toBe("live");
  });
});
