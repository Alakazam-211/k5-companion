// @vitest-environment jsdom
// Who is signed in is one login's: a saved server keeps its id when another
// person (or the same person, with a new session) signs in, so a whoami
// read for one login must never be kept, shared or shown for the next.
// The agent switches' role gate reads it: a stale "owner" would let the
// next person's taps through on the phone (the server still checks).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => ({ ok: true, status: 200, text: async () => "{}" })) }));

import { __resetScopesForTests, scopeFor, type ServerScope } from "../api/scope";
import { onServerLeave, signOutServer, useServersStore } from "../stores/servers";
import { __resetIdentityForTests, ensureIdentity, getIdentity } from "./sessionAuthor";
import { useSessionIdentity } from "./useSessionIdentity";

const URL_ = "https://studio.example";
/** Who each token is. */
const WHO: Record<string, { username: string; role: string }> = {
  "sam-1": { username: "sam", role: "owner" },
  "sam-2": { username: "sam", role: "owner" },
  "ana-1": { username: "ana", role: "member" },
};

const whoamis = () => fetchMock.mock.calls.filter((c) => c[1] === "/cli/auth/whoami");
/** Answer a whoami for the token it went out with. */
const answerFor = (token: string) => ({ ok: true, status: 200, text: JSON.stringify({ ...WHO[token], owner: false }) });

function signIn(user: string, token: string): void {
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Studio", url: URL_, username: user, rememberPassword: false }],
    tokens: { s1: token },
  } as never);
}

beforeEach(() => {
  __resetIdentityForTests();
  __resetScopesForTests();
  fetchMock.mockReset();
  // Each whoami answers for the token it carried when it left.
  fetchMock.mockImplementation(async (scope: ServerScope) => answerFor(scope.token()));
  useServersStore.setState({ activeServerId: "s1", hydrated: true, recovery: { s1: "connected" } } as never);
  signIn("sam", "sam-1");
});
afterEach(() => cleanup());

describe("the identity belongs to the login that read it", () => {
  it("an answer that comes back after another person signed in is dropped: not kept, not returned", async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const scope = scopeFor("s1");
    const sams = ensureIdentity(scope);
    signIn("ana", "ana-1");
    answer(answerFor("sam-1"));
    expect(await sams).toBeNull();
    expect(getIdentity(scope)).toBeNull();
    // Ana's own read follows, with ana's token.
    expect(await ensureIdentity(scope)).toEqual({ username: "ana", owner: false, role: "member" });
    expect(whoamis()).toHaveLength(2);
  });

  it("a read in flight for the last login is never shared with the next", async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const scope = scopeFor("s1");
    const sams = ensureIdentity(scope);
    signIn("ana", "ana-1");
    const anas = ensureIdentity(scope);
    expect(whoamis()).toHaveLength(2);
    answer(answerFor("sam-1"));
    expect(await anas).toMatchObject({ username: "ana", role: "member" });
    expect(await sams).toBeNull();
    expect(getIdentity(scope)).toMatchObject({ username: "ana", role: "member" });
  });

  it("a new token for the same person: read again, the old one isn't handed out", async () => {
    const scope = scopeFor("s1");
    await ensureIdentity(scope);
    expect(getIdentity(scope)?.role).toBe("owner");
    signIn("sam", "sam-2");
    expect(getIdentity(scope)).toBeNull();
    await ensureIdentity(scope);
    expect(whoamis()).toHaveLength(2);
    expect(fetchMock.mock.results.length).toBe(2);
  });

  it("signing out forgets it at once (onServerLeave, before the token goes)", async () => {
    const scope = scopeFor("s1");
    await ensureIdentity(scope);
    let seenDuringLeave: unknown = "unset";
    const off = onServerLeave(() => {
      seenDuringLeave = getIdentity(scope);
    });
    try {
      signOutServer("s1");
      // The hooks run in order; ours (registered first) already forgot it.
      expect(seenDuringLeave).toBeNull();
      expect(getIdentity(scope)).toBeNull();
    } finally {
      off();
    }
  });

  it("a scope whose token changes outside the store: the cached identity isn't shown for the new one", async () => {
    let token = "sam-1";
    const scope = { id: "s9", httpBase: () => URL_, token: () => token, username: () => (token.startsWith("sam") ? "sam" : "ana") } as unknown as ServerScope;
    await ensureIdentity(scope);
    expect(getIdentity(scope)?.username).toBe("sam");
    token = "ana-1";
    expect(getIdentity(scope)).toBeNull();
    expect(await ensureIdentity(scope)).toMatchObject({ username: "ana" });
  });
});

describe("useSessionIdentity follows the login", () => {
  it("reads again for the next person, and never shows the last one's role meanwhile", async () => {
    const scope = scopeFor("s1");
    const { result } = renderHook(() => useSessionIdentity(scope));
    await waitFor(() => expect(result.current).toMatchObject({ username: "sam", role: "owner" }));
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    act(() => signIn("ana", "ana-1"));
    // Ana's read is out: nothing of sam's shows.
    await waitFor(() => expect(whoamis()).toHaveLength(2));
    expect(result.current).toBeNull();
    await act(async () => answer(answerFor("ana-1")));
    await waitFor(() => expect(result.current).toMatchObject({ username: "ana", role: "member" }));
  });
});
