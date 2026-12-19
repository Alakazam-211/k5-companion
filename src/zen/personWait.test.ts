import { beforeEach, describe, expect, it } from "vitest";
import { activityForRow, chatSessionsOf, otherSession, parseActivitySnapshot, rowEvidence, sameActivity, NO_CHAT_SESSIONS } from "./agentActivity";
import { __resetLiveActivityForTests, liveRowBusy, noteLiveActivityFrame, useLiveActivity } from "./liveActivity";
import { oneWait, rowWait, sameWait, shownSince, turnSession, turnWait } from "./personWait";
import { SAME_STEP_MS, __resetPromptWaitForTests, notePost, waitState } from "./promptWait";

const T = 1_700_000_000_000;
const LATER = T + SAME_STEP_MS + 60_000;
const asks = (over: object = {}) => ({ by: "lead", on: "permission", since: T, confirmed: true, ...over });
const row = (over: Record<string, unknown> = {}) => ({
  sessionId: "m",
  agentName: "m",
  workspacePath: "/w",
  display: "waiting",
  lead: { state: "waiting", since: T },
  counts: { subagents: 0, tools: 4, commands: 0 },
  evidenceAt: T,
  rev: 1,
  ...over,
});
const snapOf = (r: unknown, display = "waiting") =>
  parseActivitySnapshot({ rows: [r], workspaces: [{ workspacePath: "/w", display, counts: { waiting: display === "waiting" ? 1 : 0 } }] }, "s");
const mark = (r: unknown, display?: string) => activityForRow({ path: "/w", addr: "w" }, snapOf(r, display), false, NO_CHAT_SESSIONS)?.display ?? null;

beforeEach(() => {
  __resetPromptWaitForTests();
  __resetLiveActivityForTests();
});

describe("rowWait", () => {
  it("an object, null and missing are three answers", () => {
    expect(rowWait({ waitsOnPerson: asks() })).toEqual({ by: "lead", on: "permission", since: T, confirmed: true });
    expect(rowWait({ waitsOnPerson: null })).toBeNull();
    expect(rowWait({})).toBeUndefined();
    expect(rowWait(null)).toBeUndefined();
  });

  it("a value it can't read is not known; an object still means somebody waits", () => {
    for (const bad of ["lead", 1, true, [], undefined]) expect(rowWait({ waitsOnPerson: bad })).toBeUndefined();
    expect(rowWait({ waitsOnPerson: { by: "team", on: "<b>x</b>", since: "soon", confirmed: "no" } })).toEqual({ by: null, on: null, since: null, confirmed: true });
    for (const since of [0, -1, NaN, Infinity]) expect(rowWait({ waitsOnPerson: asks({ since }) })?.since).toBeNull();
  });
});

describe("turnWait", () => {
  const body = (over: object = {}) => ({ phase: "working", sessionId: "m", waitingBy: null, waitingSince: null, waitingConfirmed: null, ...over });

  it("reads the fields; null and missing stay apart", () => {
    expect(turnWait(body({ phase: "waiting", waitingOn: "question", waitingBy: "lead", waitingSince: T, waitingConfirmed: false }))).toEqual({ by: "lead", on: "question", since: T, confirmed: false });
    expect(turnWait(body())).toBeNull();
    expect(turnWait({ phase: "waiting", waitingOn: "permission", sessionId: "m" })).toBeUndefined();
    expect(turnWait(null)).toBeUndefined();
  });

  it("null is no news while a message is delivered, or without a session", () => {
    expect(turnWait(body({ phase: "delivering" }))).toBeUndefined();
    expect(turnWait(body({ sessionId: null }))).toBeUndefined();
  });

  it("wrong types, an unknown word, or fields that disagree: not known", () => {
    expect(turnWait(body({ waitingBy: "team", waitingSince: T }))).toBeUndefined();
    expect(turnWait(body({ waitingBy: 3 }))).toBeUndefined();
    expect(turnWait(body({ waitingSince: T }))).toBeUndefined();
    expect(turnWait(body({ waitingBy: "subagent", waitingSince: "x", waitingConfirmed: 1 }))).toEqual({ by: "subagent", on: null, since: null, confirmed: true });
    expect(turnSession({ sessionId: 4 })).toBeNull();
    expect(turnSession({ sessionId: "m" })).toBe("m");
  });
});

it("shownSince: no future time, nothing absurdly old, a clock slightly behind is fine", () => {
  expect(shownSince(T, T + 1)).toBe(T);
  expect(shownSince(T + 20_000, T)).toBe(T + 20_000);
  expect(shownSince(T + 3_600_000, T)).toBeNull();
  expect(shownSince(T / 1000, T)).toBeNull();
  expect(shownSince(T - 40 * 86_400_000, T)).toBeNull();
  expect(shownSince(null, T)).toBeNull();
});

it("oneWait: a confirmed wait, then the agent's own, then the longest; one unknown makes it unknown", () => {
  const own = rowWait({ waitsOnPerson: asks() })!;
  const child = rowWait({ waitsOnPerson: asks({ by: "subagent", since: T + 9 }) })!;
  expect(oneWait([child, own, null])).toBe(own);
  const late = rowWait({ waitsOnPerson: asks({ since: T + 5 }) })!;
  const unsure = rowWait({ waitsOnPerson: asks({ since: T - 9, confirmed: false }) })!;
  const untimed = rowWait({ waitsOnPerson: asks({ since: null }) })!;
  expect(oneWait([late, own])).toBe(own);
  expect(oneWait([own, late])).toBe(own);
  expect(oneWait([untimed, late])).toBe(late);
  expect(oneWait([untimed, child])).toBe(untimed);
  expect(oneWait([unsure, late])).toBe(late);
  expect(oneWait([unsure, child])).toBe(child);
  expect(oneWait([child, null])).toBe(child);
  expect(oneWait([null, null])).toBeNull();
  expect(oneWait([own, undefined])).toBeUndefined();
  expect(oneWait([])).toBeUndefined();
  expect(sameWait(null, undefined)).toBe(false);
  expect(sameWait(own, { ...own })).toBe(true);
  expect(sameWait(own, { ...own, confirmed: false })).toBe(false);
});

describe("the lists' mark, from a snapshot row", () => {
  it("an object: needs you, whoever waits and however unsure, whatever `display` says", () => {
    for (const w of [asks(), asks({ by: "subagent" }), asks({ confirmed: false }), {}]) expect(mark(row({ waitsOnPerson: w }))).toBe("waiting");
    expect(mark(row({ display: "working", waitsOnPerson: asks() }), "working")).toBe("waiting");
    expect(mark(row({ display: "unverifiable", waitsOnPerson: asks({ confirmed: false }) }), "unverifiable")).toBe("waiting");
  });

  it("null: doesn't, also when `display` still says waiting, and its workspace's rollup with it", () => {
    expect(mark(row({ display: "working", lead: { state: "working", since: T }, waitsOnPerson: null }), "working")).toBe("working");
    const snap = snapOf(row({ waitsOnPerson: null }));
    expect(snap.bySession.m.display).toBe("working");
    expect(snap.byPath["/w"].display).toBe("working");
    // Silence with nobody waited for is only silence.
    expect(mark(row({ display: "unverifiable", waitsOnPerson: null }), "unverifiable")).toBeNull();
  });

  it("missing: `display`, as before", () => {
    expect(mark(row())).toBe("waiting");
    expect(mark(row({ display: "working" }), "working")).toBe("working");
    expect(snapOf(row()).bySession.m).not.toHaveProperty("said");
  });

  it("the agent's next tool call or post ends no wait the server still names; on an older server it does", () => {
    const child = (over: object) => row({ lead: { state: "working", since: T - 9_000 }, children: { waiting: 1 }, ...over });
    const later = { evidenceAt: LATER, counts: { tools: 9 }, rev: 2 };
    const said = { waitsOnPerson: asks({ by: "subagent" }) };
    expect(waitState("s", child(said))).toBe("on");
    expect(waitState("s", child({ ...said, ...later }))).toBe("on");
    expect(notePost("s", ["m"], LATER)).toBe(false);
    expect(waitState("s", child({ ...said, ...later, rev: 3 }))).toBe("on");
    expect(waitState("old", child({}))).toBe("on");
    expect(waitState("old", child(later))).toBe("passed");
  });

  it("another time, or a wait nobody has confirmed, is a change; a counts tick isn't", () => {
    const a = snapOf(row({ waitsOnPerson: asks() }));
    expect(sameActivity(a, snapOf(row({ waitsOnPerson: asks(), counts: { tools: 99 }, rev: 8 })))).toBe(true);
    expect(sameActivity(a, snapOf(row({ waitsOnPerson: asks({ since: T + 5 }) })))).toBe(false);
    expect(sameActivity(a, snapOf(row({ waitsOnPerson: asks({ confirmed: false }) })))).toBe(false);
  });
});

describe("an `activity_changed` frame's row (other servers' rows)", () => {
  let seq = 0;
  const shown = (r: Record<string, unknown>, workspace = r.display) => {
    noteLiveActivityFrame("s", { kind: "activity_changed", seq: ++seq, instanceId: "i", row: r, workspace: { workspacePath: "/w", display: workspace, counts: { waiting: workspace === "waiting" ? 1 : 0 } } }, 1_000 + seq);
    const view = useLiveActivity.getState().byServer.s;
    return (["workspace", "sessions"] as const).map((by) => liveRowBusy(view, { path: "/w", addr: "w" }, false, NO_CHAT_SESSIONS, by, 0, null)?.display ?? null);
  };

  it("object, null and missing", () => {
    expect(shown(row({ waitsOnPerson: asks() }))).toEqual(["waiting", "waiting"]);
    expect(shown(row({ display: "working", waitsOnPerson: null }))).toEqual(["working", "working"]);
    expect(shown(row({ waitsOnPerson: null }))).toEqual(["working", "working"]);
    expect(shown(row({ waitsOnPerson: asks({ by: "subagent" }), lead: { state: "working", since: T } }))).toEqual(["waiting", "waiting"]);
    __resetPromptWaitForTests();
    expect(shown(row())).toEqual(["waiting", "waiting"]);
    expect(shown(row({ display: "idle" }))).toEqual([null, null]);
  });
});

describe("rowEvidence and otherSession", () => {
  const sessions = chatSessionsOf([
    { terminalId: "main", isMainChat: true, cwd: "/w" },
    { terminalId: "rev", isMainChat: false, cwd: "/w" },
  ]);
  const snap = parseActivitySnapshot({
    rows: [
      row({ sessionId: "main", lead: { state: "working", since: T }, waitsOnPerson: asks({ by: "subagent" }), rev: 7 }),
      row({ sessionId: "rev", agentName: "rev", display: "idle", waitsOnPerson: null }),
      row({ sessionId: "hb", agentName: "m:hb:daily", display: "idle", waitsOnPerson: null }),
    ],
  });

  it("carries who waits, the row's revision and whether the agent itself works", () => {
    expect(rowEvidence({ path: "/w" }, snap, false, sessions)).toMatchObject({ said: { by: "subagent", since: T }, waitOn: "subagent", rev: 7, leadWorks: true });
    expect(rowEvidence({ path: "/w", addr: "w/rev" }, snap, true, sessions)?.said).toBeNull();
  });

  it("names the session whose wait it is", () => {
    const two = parseActivitySnapshot({
      rows: [
        row({ sessionId: "late", waitsOnPerson: asks({ since: T + 5 }) }),
        row({ sessionId: "long", waitsOnPerson: asks() }),
      ],
    });
    expect(rowEvidence({ path: "/w" }, two, false)).toMatchObject({ said: { since: T }, saidSid: "long" });
  });

  it("knows a sidecar's and a heartbeat's session from the chat's own; unsure is not another", () => {
    const main = (sid: string) => otherSession({ path: "/w" }, snap, false, sessions, sid);
    expect([main("main"), main("rev"), main("hb"), main("new")]).toEqual([false, true, true, false]);
    const side = (sid: string) => otherSession({ path: "/w", addr: "w/rev" }, snap, true, sessions, sid);
    expect([side("rev"), side("main"), side("new")]).toEqual([false, true, false]);
  });
});
