// @vitest-environment jsdom
// The agent's row is one agent's: a slow answer for the agent shown before
// must never land under the one shown now (its switches would write to
// the other agent's workspace with one tap).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));

import type { ServerScope } from "../api/scope";
import { useProjectRow } from "./AgentAccessPanel";

const LIST = [
  { id: "p-alpha", path: "/w/alpha", handle: "alpha" },
  { id: "p-beta", path: "/w/beta", handle: "beta" },
];
const ok = (rows: unknown) => ({ ok: true, status: 200, text: JSON.stringify(rows) });
const S1 = { id: "s1" } as unknown as ServerScope;
const S2 = { id: "s2" } as unknown as ServerScope;

/** Hold the next list read; returns its answer. */
function holdNext(): (v: unknown) => void {
  let answer!: (v: unknown) => void;
  fetchMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
  return (v) => answer(v);
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok(LIST));
});
afterEach(() => cleanup());

describe("useProjectRow: one agent's row, never another's", () => {
  it("a slow answer for the agent shown before doesn't land on the one shown now", async () => {
    const alphaAnswer = holdNext();
    const { result, rerender } = renderHook(({ id }) => useProjectRow(S1, id), { initialProps: { id: "p-alpha" } });
    rerender({ id: "p-beta" });
    await waitFor(() => expect(result.current.row?.id).toBe("p-beta"));
    // Alpha's read comes back late (as a list where alpha's row differs).
    await act(async () => alphaAnswer(ok([{ id: "p-alpha", path: "/w/alpha" }, { id: "p-beta", path: "/w/OLD" }])));
    expect(result.current.row).toMatchObject({ id: "p-beta", path: "/w/beta" });
  });

  it("another agent starts from nothing: the last agent's row isn't returned while its own loads", async () => {
    const { result, rerender } = renderHook(({ id }) => useProjectRow(S1, id), { initialProps: { id: "p-alpha" } });
    await waitFor(() => expect(result.current.row?.id).toBe("p-alpha"));
    const betaAnswer = holdNext();
    rerender({ id: "p-beta" });
    expect(result.current.row).toBeNull();
    expect(result.current.failed).toBe(false);
    await act(async () => betaAnswer(ok(LIST)));
    expect(result.current.row?.id).toBe("p-beta");
  });

  it("another server with the same agent id: the same rule", async () => {
    const firstAnswer = holdNext();
    const { result, rerender } = renderHook(({ scope }) => useProjectRow(scope, "p-alpha"), { initialProps: { scope: S1 } });
    rerender({ scope: S2 });
    await waitFor(() => expect(result.current.row?.id).toBe("p-alpha"));
    await act(async () => firstAnswer(ok([{ id: "p-alpha", path: "/w/from-s1" }])));
    expect(result.current.row?.path).toBe("/w/alpha");
  });

  it("an older read that ends after a newer one doesn't undo it", async () => {
    const { result } = renderHook(() => useProjectRow(S1, "p-alpha"));
    await waitFor(() => expect(result.current.row?.id).toBe("p-alpha"));
    const older = holdNext();
    let olderDone!: Promise<void>;
    act(() => {
      olderDone = result.current.reload();
    });
    fetchMock.mockImplementationOnce(async () => ok([{ id: "p-alpha", path: "/w/alpha", dnsManageEnabled: 1 }]));
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.row?.dnsManageEnabled).toBe(1);
    await act(async () => {
      older(ok([{ id: "p-alpha", path: "/w/alpha", dnsManageEnabled: 0 }]));
      await olderDone;
    });
    expect(result.current.row?.dnsManageEnabled).toBe(1);
  });

  it("a failed re-read keeps what was shown", async () => {
    const { result } = renderHook(() => useProjectRow(S1, "p-alpha"));
    await waitFor(() => expect(result.current.row?.id).toBe("p-alpha"));
    fetchMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.row?.id).toBe("p-alpha");
    expect(result.current.failed).toBe(false);
  });
});
