// Complete, fresh list reads for deleting the share sheet's suggestions of
// conversations that no longer exist: only complete reads count, each is
// used once while fresh, only for a signed-in server.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHARE_READ_FRESH_MS,
  __resetShareReadsForTests,
  forgetShareReads,
  markSharePruneSent,
  noteShareAgentsRead,
  noteShareChatRead,
  onShareRead,
  sharePruneRequests,
  unmarkSharePruneSent,
} from "./shareReads";

const T0 = 1_800_000_000_000;
const ALL = new Set(["s1", "s2"]);

beforeEach(() => __resetShareReadsForTests());

describe("what a read keeps", () => {
  it("a complete agent read keeps every address as a conversation id (a renamed agent's old one isn't there)", () => {
    noteShareAgentsRead("s1", ["k5-companion", "helper", " helper ", "", "atlas/2"], T0);
    expect(sharePruneRequests(ALL, T0 + 1_000)).toEqual([
      { server: "s1", kinds: ["agent"], keep: ["s1|agent|k5-companion", "s1|agent|helper", "s1|agent|atlas/2"], readAt: T0 },
    ]);
  });

  it("an incomplete agent read (null addresses) notes nothing", () => {
    noteShareAgentsRead("s1", null, T0);
    noteShareAgentsRead("s1", undefined, T0);
    expect(sharePruneRequests(ALL, T0)).toEqual([]);
  });

  it("an empty but complete agent list is a read (every agent removed)", () => {
    noteShareAgentsRead("s1", [], T0);
    expect(sharePruneRequests(ALL, T0)).toEqual([{ server: "s1", kinds: ["agent"], keep: [], readAt: T0 }]);
  });

  it("Home chat's summary counts only with its chat link live; each conv kept as DM and channel", () => {
    noteShareChatRead("s1", "connecting", [{ conv: "7" }], T0);
    noteShareChatRead("s1", "unavailable", [{ conv: "7" }], T0);
    expect(sharePruneRequests(ALL, T0)).toEqual([]);
    noteShareChatRead("s1", "live", [{ conv: "7" }, { conv: "" }], T0);
    expect(sharePruneRequests(ALL, T0)).toEqual([
      { server: "s1", kinds: ["dm", "channel"], keep: ["s1|dm|7", "s1|channel|7"], readAt: T0 },
    ]);
  });

  it("a server id that can't be part of an id, or no time, notes nothing", () => {
    noteShareAgentsRead("a|b", ["x"], T0);
    noteShareAgentsRead("", ["x"], T0);
    noteShareAgentsRead("s1", ["x"], 0);
    noteShareAgentsRead("s1", ["x"], Number.NaN);
    expect(sharePruneRequests(new Set(["a|b", "", "s1"]), T0)).toEqual([]);
  });
});

describe("when a read is used", () => {
  it("only for a signed-in server", () => {
    noteShareAgentsRead("s1", ["a"], T0);
    noteShareAgentsRead("s3", ["a"], T0);
    expect(sharePruneRequests(ALL, T0).map((r) => r.server)).toEqual(["s1"]);
    expect(sharePruneRequests(new Set(), T0)).toEqual([]);
  });

  it("only while fresh", () => {
    noteShareAgentsRead("s1", ["a"], T0);
    expect(sharePruneRequests(ALL, T0 + SHARE_READ_FRESH_MS)).toHaveLength(1);
    expect(sharePruneRequests(ALL, T0 + SHARE_READ_FRESH_MS + 1)).toEqual([]);
  });

  it("once; again only after a newer read, or when the send failed", () => {
    noteShareAgentsRead("s1", ["a"], T0);
    const [req] = sharePruneRequests(ALL, T0);
    markSharePruneSent(req);
    expect(sharePruneRequests(ALL, T0)).toEqual([]);
    unmarkSharePruneSent(req);
    expect(sharePruneRequests(ALL, T0)).toEqual([req]);
    markSharePruneSent(req);
    noteShareAgentsRead("s1", ["a", "b"], T0 + 10);
    expect(sharePruneRequests(ALL, T0 + 10)).toEqual([{ ...req, keep: ["s1|agent|a", "s1|agent|b"], readAt: T0 + 10 }]);
  });

  it("an older read finishing late never replaces a newer one", () => {
    noteShareAgentsRead("s1", ["new-name"], T0 + 50);
    noteShareAgentsRead("s1", ["old-name"], T0);
    expect(sharePruneRequests(ALL, T0 + 60)).toEqual([{ server: "s1", kinds: ["agent"], keep: ["s1|agent|new-name"], readAt: T0 + 50 }]);
  });

  it("agents and chat are separate reads of one server", () => {
    noteShareAgentsRead("s1", ["a"], T0);
    noteShareChatRead("s1", "live", [{ conv: "9" }], T0 + 1);
    const reqs = sharePruneRequests(ALL, T0 + 2);
    expect(reqs.map((r) => r.kinds)).toEqual([["agent"], ["dm", "channel"]]);
    markSharePruneSent(reqs[0]);
    expect(sharePruneRequests(ALL, T0 + 2).map((r) => r.kinds)).toEqual([["dm", "channel"]]);
  });

  it("a server signed out, in again or removed loses its reads", () => {
    noteShareAgentsRead("s1", ["a"], T0);
    noteShareChatRead("s1", "live", [{ conv: "9" }], T0);
    noteShareAgentsRead("s2", ["b"], T0);
    forgetShareReads("s1");
    expect(sharePruneRequests(ALL, T0).map((r) => r.server)).toEqual(["s2"]);
  });

  it("tells its listeners after each read noted (not after one that notes nothing)", () => {
    const fn = vi.fn();
    const stop = onShareRead(fn);
    noteShareAgentsRead("s1", null, T0);
    expect(fn).not.toHaveBeenCalled();
    noteShareAgentsRead("s1", ["a"], T0);
    expect(fn).toHaveBeenCalledTimes(1);
    stop();
    noteShareAgentsRead("s1", ["a"], T0 + 1);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
