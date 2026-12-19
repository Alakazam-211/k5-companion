// The words of the Thread working strip. Pure: a turn and a clock in, three
// lines out. The phone only labels what the daemon decided.
//
//   header  a pulse, a state word only where it adds something, the time
//           since your message
//   step    what the agent is doing: the tool line, "Thinking… 8s",
//           "Delivering…", "Stuck on a permission prompt"
//   tally   "Read 3 files · ran 2 commands", subagents, background tasks
//
// "Working" is said at most once. A wait is stated as a fact; the way to
// its answer is the strip's own Open terminal link (ThreadWorkingStrip), not
// words here. An ended turn shows nothing, except "Stopped" for a moment
// after an interrupt.
//
// Port of desktop `SessionView/threadStrip.ts`. No Stop button on the phone
// yet, so `stoppable` is not carried.

import { shownSince, type PersonWait } from "./personWait";
import { systemWhen } from "./systemWhen";
import type { ThreadTurn, ThreadTurnTally } from "./threadTurn";

export const STOPPED_LINGER_MS = 3_000;
/** The daemon's `staleAfterSecs` (1800). */
export const STALE_AFTER_MS = 30 * 60 * 1000;

export type ThreadStripTone =
  | "working"
  | "monitoring"
  | "needs-you"
  | "unverifiable"
  | "stopped";

export type ThreadStripStep = {
  /** `line`: a tool line with backtick code spans; `thinking` shimmers. */
  kind: "line" | "thinking" | "plain" | "needs";
  text: string;
  /** Time in this step ("12s"), or null when the text carries it. */
  elapsed: string | null;
  /** `needs`, when the server says who waits: the collapsed line's shorter
   *  words ("Waiting since 14:05"). */
  short?: string;
  /** The words say since when: the line's own clock makes room for them. */
  timed?: boolean;
  /** Nothing has confirmed the wait lately: a quieter look. */
  quiet?: boolean;
};

export type ThreadStripView = {
  tone: ThreadStripTone;
  /** State word where it adds something; empty while the step says it. */
  label: string;
  since: string;
  ariaLabel: string;
  step: ThreadStripStep | null;
  /** Muted bits, joined with " · ". */
  tally: string[];
};

/** "8s", "1m 05s", "1h 02m". */
export function stripClock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One expanded-detail bit with the counter it explains (its icon). */
export type StripDetailItem = { key: StripCounterKey; text: string };

/** "Read 3 files", "searched 1 time", "ran 2 commands", "edited 1 file". */
export function tallyItems(t: ThreadTurnTally): StripDetailItem[] {
  const out: StripDetailItem[] = [];
  if (t.read) out.push({ key: "read", text: `read ${plural(t.read, "file", "files")}` });
  if (t.search) out.push({ key: "search", text: `searched ${plural(t.search, "time", "times")}` });
  if (t.cmd) out.push({ key: "cmd", text: `ran ${plural(t.cmd, "command", "commands")}` });
  if (t.edit) out.push({ key: "edit", text: `edited ${plural(t.edit, "file", "files")}` });
  if (out.length) out[0] = { ...out[0], text: out[0].text.charAt(0).toUpperCase() + out[0].text.slice(1) };
  return out;
}

export function tallyBits(t: ThreadTurnTally): string[] {
  return tallyItems(t).map((i) => i.text);
}

/** Counts only, never names. "2 subagents running, 1 done", "1 background task". */
export function childItems(turn: ThreadTurn): StripDetailItem[] {
  const out: StripDetailItem[] = [];
  if (turn.subagents > 0) {
    const done = turn.subagentsDone > 0 ? `, ${turn.subagentsDone} done` : "";
    out.push({ key: "subagents", text: `${plural(turn.subagents, "subagent", "subagents")} running${done}` });
  } else if (turn.subagentsDone > 0) {
    out.push({ key: "subagents", text: `${plural(turn.subagentsDone, "subagent", "subagents")} done` });
  }
  if (turn.background > 0) {
    out.push({ key: "background", text: plural(turn.background, "background task", "background tasks") });
  }
  return out;
}

export function childBits(turn: ThreadTurn): string[] {
  return childItems(turn).map((i) => i.text);
}

/** "2:05 PM", "yesterday 2:05 PM", "Dec 10 2:05 PM": the chat's own times
 *  (the phone's 12 or 24-hour clock), inside a sentence. A line never
 *  breaks before AM or PM. */
function sinceWhen(at: number): string {
  return systemWhen(at).replace(/^Yesterday/, "yesterday").replace(/\s(?=[AP]M$)/, "\u00a0");
}

/** The wait as the server tells it: whose, since when, how sure. */
function waitStep(turn: ThreadTurn, said: PersonWait, serverNow: number): ThreadStripStep {
  const since = shownSince(said.since, serverNow);
  const when = since === null ? "" : `since ${sinceWhen(since)}`;
  const child = turn.waitingOn === "subagent";
  const question = turn.waitingOn === "question";
  let text: string;
  let short: string;
  if (said.confirmed) {
    text = child
      ? `A subagent ${when ? "has been" : "is"} at a permission prompt`
      : `Stuck on a ${question ? "question" : "permission prompt"}`;
    short = when ? `${child ? "Subagent waiting" : "Waiting"} ${when}` : text;
    if (when) text += ` ${when}`;
  } else {
    const may = child ? "A subagent may" : "May";
    text = `${may} still be ${question ? "stuck on a question" : "at a permission prompt"}${when && `, ${when}`}`;
    short = `${may} still be waiting${when && `, ${when}`}`;
  }
  if (child && turn.leadWorks) text += ". The agent itself is working";
  return {
    kind: "needs",
    text,
    // The words say since when; a time that can't be right has no length.
    elapsed: said.since === null ? stripClock(serverNow - turn.phaseSince) : null,
    short,
    timed: !!when,
    quiet: !said.confirmed,
  };
}

function stepOf(turn: ThreadTurn, serverNow: number): ThreadStripStep | null {
  const inPhase = stripClock(serverNow - turn.phaseSince);
  switch (turn.phase) {
    case "tool":
      return turn.line ? { kind: "line", text: turn.line, elapsed: inPhase } : null;
    case "thinking":
      return { kind: "thinking", text: `Thinking… ${inPhase}`, elapsed: null };
    case "waiting":
      if (turn.said) return waitStep(turn, turn.said, serverNow);
      return {
        kind: "needs",
        text:
          turn.waitingOn === "question"
            ? "Stuck on a question"
            : turn.waitingOn === "subagent"
              ? "A subagent is at a permission prompt"
              : "Stuck on a permission prompt",
        elapsed: inPhase,
      };
    case "delivering":
      return { kind: "plain", text: "Delivering…", elapsed: null };
    default:
      return null;
  }
}

function spokenStep(step: ThreadStripStep | null): string {
  return step ? `: ${step.text.replace(/`/g, "")}` : "";
}

/** What the clock counts from: your message, or (`wait:`, a prompt no turn
 *  covers: needsYouWatch) the prompt itself. */
function sinceWords(turn: ThreadTurn, clock: string): string {
  return turn.turnId.startsWith("wait:") ? `for ${clock}` : `${clock} since your message`;
}

/** The strip for `turn` at `now` (this clock), or null: nothing to show. */
export function threadStripView(turn: ThreadTurn, now: number): ThreadStripView | null {
  const serverNow = now + turn.skewMs;
  if (turn.end) {
    if (
      turn.end.reason !== "interrupted" ||
      serverNow - turn.end.at >= STOPPED_LINGER_MS
    ) {
      return null;
    }
    const since = `stopped after ${stripClock(turn.end.at - turn.startedAt)}`;
    return {
      tone: "stopped",
      label: "Stopped",
      since,
      ariaLabel: `Stopped, ${since}`,
      step: null,
      tally: [],
    };
  }
  const clock = stripClock(serverNow - turn.startedAt);
  const sinceMessage = sinceWords(turn, clock);
  const step = stepOf(turn, serverNow);
  if (
    turn.phase === "children" &&
    (turn.state === "working" || turn.state === "monitoring")
  ) {
    const children = childBits(turn);
    const label = children.length ? children.join(" · ") : "Background work";
    return {
      tone: turn.state,
      label,
      since: clock,
      ariaLabel: `Agent replied; ${label.charAt(0).toLowerCase()}${label.slice(1)}, ${sinceMessage}`,
      step: null,
      tally: tallyBits(turn.tally),
    };
  }
  const tally = [...tallyBits(turn.tally), ...childBits(turn)];
  switch (turn.state) {
    case "working":
    case "monitoring": {
      const word = turn.state === "working" ? "Working" : "Monitoring";
      return {
        tone: turn.state,
        label: turn.state === "monitoring" || !step ? word : "",
        since: clock,
        ariaLabel: `Agent ${word.toLowerCase()}, ${sinceMessage}${spokenStep(step)}`,
        step,
        tally,
      };
    }
    case "needs-you":
      return {
        tone: "needs-you",
        label: step?.quiet ? "May need you" : "Needs you",
        since: clock,
        ariaLabel: `Agent ${step?.quiet ? "may still need" : "needs"} you, ${sinceMessage}${spokenStep(step)}`,
        step,
        tally,
      };
    case "unverifiable": {
      // Phase `stale` starts at the row's staleSince = last evidence + 30m.
      const from = turn.phaseSince - STALE_AFTER_MS;
      const minutes = Math.max(0, Math.floor((serverNow - from) / 60_000));
      return {
        tone: "unverifiable",
        label: `No update in ${minutes}m`,
        since: "the session is still open",
        ariaLabel: `No update in ${minutes}m, the session is still open`,
        step: null,
        tally,
      };
    }
    default:
      return null;
  }
}

// ── The drawer's one line ───────────────────────────────────────────────
// Collapsed, the drawer above the composer is one line: pulse · step ·
// icon counters · clock. The icons are decoration for sighted readers;
// the drawer's aria-label stays the full sentence above, and each counter
// carries a visually hidden word equivalent. Subagents read
// `[agent] ⠋1  ✓2`: the agent icon, a spinner and the running count, then
// a check and the done count, each group only when it is above zero.

export type StripCounterKey = "subagents" | "background" | "read" | "search" | "cmd" | "edit";

/** Display order, left to right. */
const COUNTER_ORDER: StripCounterKey[] = ["subagents", "background", "read", "search", "cmd", "edit"];

/** Dropped first to last when the line is too narrow (after the
 *  subagents' done group). Subagents and background tasks always show. */
export const COUNTER_DROP_ORDER: StripCounterKey[] = ["search", "read", "edit", "cmd"];

export type StripCounter = {
  key: StripCounterKey;
  /** Subagents: the running ones. */
  count: number;
  /** Subagents only: finished ones (the check group). */
  done: number;
};

/** Non-zero counters, in display order. */
export function stripCounters(
  turn: Pick<ThreadTurn, "subagents" | "subagentsDone" | "background" | "tally">
): StripCounter[] {
  const counts: Record<StripCounterKey, number> = {
    subagents: turn.subagents,
    background: turn.background,
    read: turn.tally.read,
    search: turn.tally.search,
    cmd: turn.tally.cmd,
    edit: turn.tally.edit,
  };
  const out: StripCounter[] = [];
  for (const key of COUNTER_ORDER) {
    const count = Math.max(0, counts[key] || 0);
    const done = key === "subagents" ? Math.max(0, turn.subagentsDone || 0) : 0;
    if (count > 0 || done > 0) out.push({ key, count, done });
  }
  return out;
}

/** The counter in words, for screen readers. */
export function counterSpoken(c: StripCounter): string {
  switch (c.key) {
    case "subagents":
      if (c.count > 0) {
        const done = c.done > 0 ? `, ${c.done} done` : "";
        return `${plural(c.count, "subagent", "subagents")} running${done}`;
      }
      return `${plural(c.done, "subagent", "subagents")} done`;
    case "background":
      return plural(c.count, "background task", "background tasks");
    case "read":
      return `read ${plural(c.count, "file", "files")}`;
    case "search":
      return `searched ${plural(c.count, "time", "times")}`;
    case "cmd":
      return `ran ${plural(c.count, "command", "commands")}`;
    case "edit":
      return `edited ${plural(c.count, "file", "files")}`;
  }
}

/** Gap (px) between counters. */
export const COUNTER_GAP_PX = 6;
/** A counter's icon (px square) and the space between it and the number. */
export const COUNTER_ICON_PX = 13;
export const COUNTER_ICON_GAP_PX = 2;
/** The subagents' check icon (px square). */
export const COUNTER_CHECK_PX = 11;
/** Space between the subagents' running and done groups. */
export const COUNTER_GROUP_GAP_PX = 7;
/** The braille spinner's box, in em of the counter text. */
export const COUNTER_SPINNER_EM = 0.8;

/** A conservative width estimate (px) of drawer text at `fontPx`, digits
 *  tabular. No canvas, so it runs anywhere (and in tests). */
export function estimateStripTextPx(text: string, fontPx = 12): number {
  let w = 0;
  for (const ch of text) w += (/[0-9:]/.test(ch) ? 0.62 : 0.6) * fontPx;
  return Math.ceil(w);
}

/** A counter's width (px): its icon, a gap, the number. Subagents: the
 *  agent icon, then the spinner and running count, then a gap, the check
 *  and the done count (each group only when above zero). */
export function counterWidthPx(c: StripCounter, fontPx = 12): number {
  let w = COUNTER_ICON_PX + COUNTER_ICON_GAP_PX;
  if (c.key !== "subagents") return w + estimateStripTextPx(String(c.count), fontPx);
  if (c.count > 0) w += Math.ceil(COUNTER_SPINNER_EM * fontPx) + estimateStripTextPx(String(c.count), fontPx);
  if (c.done > 0) {
    w += (c.count > 0 ? COUNTER_GROUP_GAP_PX : 0) + COUNTER_CHECK_PX + COUNTER_ICON_GAP_PX;
    w += estimateStripTextPx(String(c.done), fontPx);
  }
  return w;
}

export function stripCountersWidth(list: StripCounter[], measure: (c: StripCounter) => number): number {
  if (!list.length) return 0;
  return list.reduce((sum, c) => sum + measure(c), 0) + COUNTER_GAP_PX * (list.length - 1);
}

/**
 * The counters that fit `budgetPx` (the room left after the step's minimum
 * width, the pulse and the clock). Drops, in order: the subagents' done
 * group (while some still run), then search, read, edit, commands. The
 * subagents counter and background tasks always stay, even over budget.
 */
export function fitStripCounters(
  counters: StripCounter[],
  budgetPx: number,
  measure: (c: StripCounter) => number = (c) => counterWidthPx(c)
): StripCounter[] {
  let list = counters.slice();
  const fits = () => stripCountersWidth(list, measure) <= budgetPx;
  if (!Number.isFinite(budgetPx) || fits()) return list;
  list = list.map((c) => (c.key === "subagents" && c.count > 0 && c.done > 0 ? { ...c, done: 0 } : c));
  if (fits()) return list;
  for (const key of COUNTER_DROP_ORDER) {
    list = list.filter((c) => c.key !== key);
    if (fits()) return list;
  }
  return list;
}

/** The clock at the far right: "0:08", "1:12", "1:02:03". */
export function stripClockShort(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export type ThreadDrawerLine = {
  tone: ThreadStripTone;
  /** Full sentence, from `threadStripView`. */
  ariaLabel: string;
  /** The middle of the collapsed line: the step, or the state word. */
  step: ThreadStripStep;
  counters: StripCounter[];
  /** Far right, "1:12". Empty beside words that say since when. */
  clock: string;
  /** Expanded, in words. */
  detail: {
    /** "Working · 1m 12s since your message". */
    head: string;
    /** "Needs you · 1m 12s": the head beside the Open terminal link. */
    headShort: string;
    /** The full step with its time in step, or null. */
    step: ThreadStripStep | null;
    /** "Read 3 files · searched 1 time · ran 2 commands · edited 1 file". */
    tally: string;
    /** "2 subagents running, 1 done · 1 background task". */
    children: string;
    /** The same bits with their counter keys, so each shows its icon. */
    tallyItems: StripDetailItem[];
    childItems: StripDetailItem[];
  };
};

/** The agent has gone on from a wait the server still names (needsYouWatch):
 *  the line says Working; the detail says what may still be open. */
function passedWait(turn: ThreadTurn): ThreadStripStep | null {
  if (turn.state !== "working" || !turn.waitingOn) return null;
  const text =
    turn.waitingOn === "subagent" ? "A subagent may still be at a permission prompt" : "It may still have a prompt open";
  return { kind: "plain", text, elapsed: null };
}

/** The drawer for `turn` at `now`, or null: nothing to show. */
export function threadDrawerLine(turn: ThreadTurn, now: number): ThreadDrawerLine | null {
  const view = threadStripView(turn, now);
  if (!view) return null;
  const tallyList = tallyItems(turn.tally);
  const childList = childItems(turn);
  const tally = tallyList.map((i) => i.text).join(" · ");
  const children = childList.map((i) => i.text).join(" · ");
  if (turn.end) {
    const clock = stripClockShort(turn.end.at - turn.startedAt);
    return {
      tone: view.tone,
      ariaLabel: view.ariaLabel,
      step: { kind: "plain", text: "Stopped", elapsed: null },
      counters: [],
      clock,
      detail: {
        head: `Stopped after ${stripClock(turn.end.at - turn.startedAt)}`,
        headShort: "Stopped",
        step: null,
        tally,
        children,
        tallyItems: tallyList,
        childItems: childList,
      },
    };
  }
  const serverNow = now + turn.skewMs;
  const elapsed = stripClock(serverNow - turn.startedAt);
  const replied =
    turn.phase === "children" && (turn.state === "working" || turn.state === "monitoring");
  let word: string;
  let step: ThreadStripStep;
  if (replied) {
    word = "Replied";
    step = { kind: "plain", text: "Replied", elapsed: null };
  } else if (view.tone === "unverifiable") {
    word = view.label;
    step = { kind: "plain", text: view.label, elapsed: null };
  } else {
    word =
      turn.state === "needs-you"
        ? view.label
        : turn.state === "monitoring"
          ? "Monitoring"
          : "Working";
    step = view.step ?? { kind: "plain", text: view.label || word, elapsed: null };
  }
  return {
    tone: view.tone,
    ariaLabel: view.ariaLabel,
    step: step.short ? { ...step, text: step.short } : step,
    counters: stripCounters(turn),
    clock: step.timed ? "" : stripClockShort(serverNow - turn.startedAt),
    detail: {
      head: `${word} · ${sinceWords(turn, elapsed)}`,
      headShort: `${word} · ${elapsed}`,
      step: replied || view.tone === "unverifiable" ? null : view.step ?? passedWait(turn),
      tally,
      children,
      tallyItems: tallyList,
      childItems: childList,
    },
  };
}
