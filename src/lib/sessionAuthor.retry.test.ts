// @vitest-environment jsdom
// A failed whoami is never the last word: the switches on an agent's
// settings need the role, and a one-off timeout used to lock them until
// the app restarted.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));

import type { ServerScope } from "../api/scope";
import {
  __resetIdentityForTests,
  ensureIdentity,
  getIdentity,
  IDENTITY_RETRY_AFTER_MS,
  IDENTITY_RETRY_GAP_MS,
} from "./sessionAuthor";
import { useSessionIdentity } from "./useSessionIdentity";

const scope = {
  id: "s-alpha",
  httpBase: () => "https://alpha.example",
  token: () => "tok",
  username: () => "alex",
} as unknown as ServerScope;

const whoami = () => ({ ok: true, status: 200, text: JSON.stringify({ username: "alex", owner: false, role: "owner" }) });
const whoamis = () => fetchMock.mock.calls.filter((c) => c[1] === "/cli/auth/whoami").length;

let now = 1_000_000;
beforeEach(() => {
  __resetIdentityForTests();
  fetchMock.mockReset();
  now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ensureIdentity: a failed read is not final", () => {
  it("a failed read is an unverified stand-in with no role", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const id = await ensureIdentity(scope);
    expect(id).toMatchObject({ owner: false, unverified: true });
    expect(id?.role).toBeUndefined();
  });

  it("the next read asks again (after a short gap) and the role arrives", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    await ensureIdentity(scope);
    fetchMock.mockResolvedValue(whoami());
    // Within the gap: the stand-in, no new request.
    expect(await ensureIdentity(scope)).toMatchObject({ unverified: true });
    expect(whoamis()).toBe(1);
    now += IDENTITY_RETRY_GAP_MS;
    const id = await ensureIdentity(scope);
    expect(whoamis()).toBe(2);
    expect(id).toEqual({ username: "alex", owner: false, role: "owner" });
    expect(getIdentity(scope)?.unverified).toBeUndefined();
  });

  it("a refusal (401 during a revive) is not final either", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: "" });
    await ensureIdentity(scope);
    fetchMock.mockResolvedValue(whoami());
    expect(await ensureIdentity(scope, { fresh: true })).toMatchObject({ role: "owner" });
  });

  it("a confirmed identity is kept: no re-read, and a failed fresh read keeps it", async () => {
    fetchMock.mockResolvedValueOnce(whoami());
    await ensureIdentity(scope);
    now += 60_000;
    await ensureIdentity(scope);
    expect(whoamis()).toBe(1);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await ensureIdentity(scope, { fresh: true })).toEqual({ username: "alex", owner: false, role: "owner" });
  });

  it("reads in flight are shared", async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const a = ensureIdentity(scope);
    const b = ensureIdentity(scope, { fresh: true });
    answer(whoami());
    expect(await a).toEqual(await b);
    expect(whoamis()).toBe(1);
  });
});

describe("useSessionIdentity: asks again", () => {
  it("once, a short wait after a failed read", async () => {
    // Real timers: the wait is the hook's own (a few seconds).
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    fetchMock.mockResolvedValue(whoami());
    const { result } = renderHook(() => useSessionIdentity(scope));
    await waitFor(() => expect(result.current?.unverified).toBe(true));
    expect(whoamis()).toBe(1);
    await waitFor(() => expect(result.current).toEqual({ username: "alex", owner: false, role: "owner" }), {
      timeout: IDENTITY_RETRY_AFTER_MS + 3000,
    });
    expect(whoamis()).toBe(2);
  }, IDENTITY_RETRY_AFTER_MS + 8000);

  it("on the next open of the page", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const first = renderHook(() => useSessionIdentity(scope));
    await waitFor(() => expect(first.result.current?.unverified).toBe(true));
    first.unmount();
    now += IDENTITY_RETRY_GAP_MS;
    fetchMock.mockResolvedValue(whoami());
    const again = renderHook(() => useSessionIdentity(scope));
    await waitFor(() => expect(again.result.current?.role).toBe("owner"));
  });
});
