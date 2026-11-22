// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => http.fetch(...a) }));

import { __resetHttpCapForTests } from "./httpCap";
import { scopedFetch } from "./scopedFetch";
import {
  __resetServerRolesForTests,
  isVoiceChat,
  isVoiceChatRefusal,
  isVoiceChatScope,
  noteServerRole,
  onServerRoleChange,
  roleFromWhoami,
  serverRole,
  socketRefused,
  voiceChatRefuses,
  type RoleChange,
} from "./serverRole";
import { fakeScope } from "../test/fakeScope";

const answer = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: () => "" },
  text: async () => JSON.stringify(body),
});

beforeEach(() => {
  localStorage.clear();
  __resetServerRolesForTests();
  __resetHttpCapForTests();
  http.fetch.mockReset();
});

describe("the role memory", () => {
  it("remembers a role per server and login, on the device", () => {
    expect(serverRole("s1")).toBeNull();
    noteServerRole("s1", "voice_chat", "Alice");
    expect(isVoiceChat("s1", "alice")).toBe(true);
    expect(isVoiceChat("s1", "ALICE")).toBe(true);
    // Another login on that server: unknown.
    expect(serverRole("s1", "bob")).toBeNull();
    expect(isVoiceChat("s2", "alice")).toBe(false);
    // A cold start reads it back.
    __resetServerRolesForTests();
    expect(isVoiceChat("s1", "alice")).toBe(true);
    noteServerRole("s1", null);
    expect(serverRole("s1")).toBeNull();
  });

  it("tells listeners only when the role changes, with where it came from", () => {
    const seen: RoleChange[] = [];
    onServerRoleChange((c) => seen.push(c));
    noteServerRole("s1", "member", "alice");
    noteServerRole("s1", "member", "alice");
    noteServerRole("s1", "voice_chat", "alice", "refusal");
    expect(seen).toEqual([
      { serverId: "s1", role: "member", prev: null, source: "whoami" },
      { serverId: "s1", role: "voice_chat", prev: "member", source: "refusal" },
    ]);
  });

  it("owner, admin and member logins are never Voice & Chat only", () => {
    for (const r of ["owner", "admin", "member"]) {
      noteServerRole("s1", r, "u");
      expect(isVoiceChatScope(fakeScope({ id: "s1", username: "u" }))).toBe(false);
      expect(socketRefused(fakeScope({ id: "s1", username: "u" }))).toBe(false);
    }
    noteServerRole("s1", "voice_chat", "u");
    expect(socketRefused(fakeScope({ id: "s1", username: "u" }))).toBe(true);
    // A scope with no login name never throws.
    expect(isVoiceChatScope({ id: "s1", username: () => { throw new Error("gone"); } })).toBe(false);
  });

  it("reads whoami: voiceChatOnly is a second signal; the login lowercased", () => {
    expect(roleFromWhoami({ role: "voice_chat", voiceChatOnly: true, username: "Alice" })).toEqual({ role: "voice_chat", username: "alice" });
    expect(roleFromWhoami({ voiceChatOnly: true })).toEqual({ role: "voice_chat", username: null });
    expect(roleFromWhoami({ role: "member", voiceChatOnly: false, username: "bob" })).toEqual({ role: "member", username: "bob" });
    expect(roleFromWhoami(null)).toEqual({ role: null, username: null });
  });

  it("reads K2's Voice & Chat only refusal", () => {
    const body = JSON.stringify({ error: "role_required", required: "member", role: "voice_chat", message: "m" });
    expect(isVoiceChatRefusal(403, body)).toBe(true);
    expect(isVoiceChatRefusal(403, JSON.stringify({ error: "role_required", role: "member" }))).toBe(false);
    expect(isVoiceChatRefusal(401, body)).toBe(false);
    expect(isVoiceChatRefusal(403, "nope")).toBe(false);
  });

  it("knows which routes K2 refuses the role", () => {
    for (const p of [
      "/cli/projects/list",
      "/cli/agent/list",
      "/cli/agents/list",
      "/cli/project-group/list",
      "/cli/companion/sessions",
      "/cli/thread",
      "/cli/thread/post",
      "/cli/thread/unread",
      "/cli/thread/catchup",
      "/cli/thread/latest?addrs=a",
      "/cli/activity/snapshot",
      "/cli/settings/get",
      "/cli/focus-groups/list",
      "/cli/me/stash",
      "/cli/me/homes",
      "/cli/fs/read-file",
      "/cli/vault/confirm/start",
      "/cli/chatter",
    ]) {
      expect(voiceChatRefuses(p), p).toBe(true);
    }
    for (const p of [
      "/cli/shared",
      "/cli/shared/thread",
      "/cli/shared/thread/post",
      "/cli/auth/whoami",
      "/cli/presence/summary",
      "/cli/voice/rooms",
      "/cli/zen/remote/gardens",
      "/cli/push/register-device",
      "/cli/home-chat/status",
    ]) {
      expect(voiceChatRefuses(p), p).toBe(false);
    }
  });
});

describe("scopedFetch for a Voice & Chat only login", () => {
  const vc = () => fakeScope({ id: "s1", username: "alice", base: "https://box.k2.example" });

  it("answers a refused route itself: nothing is sent", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    for (const p of ["/cli/projects/list", "/cli/thread", "/cli/thread/post", "/cli/sessions/grid"]) {
      const r = await scopedFetch(vc(), p, { revive: false });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.text)).toMatchObject({ error: "role_required", role: "voice_chat", local: true });
    }
    expect(http.fetch).not.toHaveBeenCalled();
  });

  it("its own routes go out", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    http.fetch.mockResolvedValue(answer(200, { ok: true, agents: [] }));
    const r = await scopedFetch(vc(), "/cli/shared", { revive: false });
    expect(r.status).toBe(200);
    expect(http.fetch.mock.calls[0][0]).toBe("https://box.k2.example/cli/shared");
  });

  it("a member's requests are untouched", async () => {
    noteServerRole("s1", "member", "alice");
    http.fetch.mockResolvedValue(answer(200, []));
    const r = await scopedFetch(vc(), "/cli/projects/list", { revive: false });
    expect(r.status).toBe(200);
    expect(http.fetch).toHaveBeenCalledTimes(1);
  });

  it("learns the role from K2's refusal, then stops asking", async () => {
    http.fetch.mockResolvedValue(
      answer(403, { error: "role_required", required: "member", role: "voice_chat", message: "m" })
    );
    await scopedFetch(vc(), "/cli/projects/list", { revive: false });
    expect(http.fetch).toHaveBeenCalledTimes(1);
    expect(isVoiceChat("s1", "alice")).toBe(true);
    await scopedFetch(vc(), "/cli/agent/list", { revive: false });
    expect(http.fetch).toHaveBeenCalledTimes(1);
  });
});
