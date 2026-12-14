import { describe, expect, it, vi } from "vitest";
import { createHitchMeter, HITCH_BEATS, HITCH_GAP_MS, HITCH_LINES_PER_MIN, type HitchLoad, type LongTask } from "./scrollHitch";

/** A meter on a hand-driven clock and frame queue. */
function rig(longTasks?: () => readonly LongTask[] | null, load?: () => HitchLoad | null) {
  let now = 1_000;
  let queued: ((t: number) => void)[] = [];
  const lines: string[] = [];
  const meter = createHitchMeter({
    now: () => now,
    raf: (cb) => {
      queued.push(cb);
    },
    mark: (l) => lines.push(l),
    longTasks,
    load,
  });
  /** Advance the clock and run the frame queued by then. */
  const frame = (afterMs: number) => {
    now += afterMs;
    const run = queued;
    queued = [];
    for (const cb of run) cb(now);
  };
  return {
    meter,
    lines,
    frame,
    pending: () => queued.length,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("scroll hitch meter", () => {
  it("does nothing until a list scrolls", () => {
    const r = rig();
    expect(r.meter.measuring()).toBe(false);
    expect(r.pending()).toBe(0);
    r.meter.store("zen");
    r.meter.frame({ kind: "activity_changed" });
    r.meter.scrolled("agents");
    expect(r.meter.measuring()).toBe(true);
    expect(r.pending()).toBe(1);
  });

  it("logs a gap over 25 ms and not one at or under it", () => {
    expect(HITCH_GAP_MS).toBe(25);
    const r = rig();
    r.meter.scrolled("agents");
    r.frame(16); // baseline
    r.frame(16);
    r.meter.scrolled("agents");
    r.frame(25);
    expect(r.lines).toEqual([]);
    r.meter.scrolled("agents");
    r.frame(33);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^hitch 33ms · list=agents · /);
  });

  it("at a capped 30 fps (Low Power Mode) steady frames aren't hitches", () => {
    expect(HITCH_BEATS).toBe(1.6);
    const r = rig(() => []);
    r.meter.scrolled("home");
    r.frame(33); // baseline
    for (let i = 0; i < 10; i++) {
      r.meter.scrolled("home");
      r.frame(i % 2 ? 33 : 34);
    }
    expect(r.lines).toEqual([]);
    r.meter.scrolled("home");
    r.frame(70);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^hitch 70ms · list=home · /);
    expect(r.lines[0]).toMatch(/ · beat 33ms( · |$)/);
  });

  it("at 30 fps one early frame doesn't make the next ones hitches", () => {
    const r = rig(() => []);
    const step = (ms: number) => {
      r.meter.scrolled("home");
      r.frame(ms);
    };
    step(33); // baseline
    for (let i = 0; i < 25; i++) step(33);
    step(45);
    step(17);
    for (let i = 0; i < 25; i++) step(i % 2 ? 33 : 34);
    expect(r.lines).toEqual([]);
    // A dropped frame still shows.
    step(67);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^hitch 67ms .* beat 33ms( · |$)/);
  });

  it("a page that drops from 60 to 30 fps is reported, then becomes the beat", () => {
    const r = rig(() => []);
    const step = (ms: number) => {
      r.meter.scrolled("home");
      r.frame(ms);
    };
    for (let i = 0; i < 30; i++) step(17);
    for (let i = 0; i < 40; i++) step(33);
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.lines.length).toBeLessThanOrEqual(11);
  });

  it("sums up each scroll as it ends", () => {
    const sums: string[] = [];
    let now = 1_000;
    let next: ((t: number) => void) | null = null;
    const meter = createHitchMeter({
      now: () => now,
      raf: (cb) => {
        next = cb;
      },
      mark: () => {},
      summary: (l) => sums.push(l),
    });
    const frame = (ms: number) => {
      now += ms;
      const cb = next;
      next = null;
      cb?.(now);
    };
    const scroll = (each: number, n: number) => {
      meter.scrolled("home");
      frame(each); // baseline
      for (let i = 0; i < n; i++) {
        meter.scrolled("home");
        frame(each);
      }
      expect(sums).toEqual(seen);
      while (meter.measuring()) frame(each);
    };
    const seen: string[] = [];
    scroll(20, 49); // the last scroll is at frame 48; 26 more pass 500 ms
    expect(sums).toEqual(["scroll home 1.5s · 74 frames · beat 20ms · longest 20ms · hitches 0"]);
    seen.push(...sums);
    scroll(40, 10); // counted on its own
    expect(sums).toHaveLength(2);
    expect(sums[1]).toMatch(/^scroll home 0\.9s · 22 frames · beat 40ms · longest 40ms · hitches \d+$/);
  });

  it("stops 500 ms after the last scroll", () => {
    const r = rig();
    r.meter.scrolled("home");
    for (let i = 0; i < 31; i++) r.frame(16); // 496 ms
    expect(r.meter.measuring()).toBe(true);
    r.frame(16);
    expect(r.meter.measuring()).toBe(false);
    expect(r.pending()).toBe(0);
    // Counters are off again.
    r.meter.store("zen");
    r.meter.scrolled("home");
    r.frame(16);
    r.frame(100);
    expect(r.lines[0]).toContain("store: zen 0,");
  });

  it("writes what ran since the previous frame, in one line", () => {
    const r = rig(() => [
      { startTime: 1_000, duration: 10 }, // long before the gap
      { startTime: 1_030, duration: 72 },
    ]);
    r.meter.scrolled("agents");
    r.frame(16); // t = 1016
    r.meter.store("zen"); // before this frame: not counted
    r.frame(16); // t = 1032
    r.meter.commit("ChatsList", 20);
    r.meter.commit("ChatsList", 11.4);
    r.meter.store("zen");
    r.meter.store("zen");
    r.meter.store("zen");
    r.meter.store("unread");
    for (let i = 0; i < 4; i++) r.meter.frame({ kind: "activity_changed", row: { agentName: "secret" } });
    r.meter.frame({ kind: "thread_read" });
    r.meter.fix("vp");
    r.frame(83); // t = 1115
    expect(r.lines).toEqual([
      "hitch 83ms · list=agents · late 0ms · react: ChatsList 2 (31ms), HomeList 0 · " +
        "store: zen 3, turnMarks 0, unread 1 · frames: activity 4, thread_read 1 · " +
        "fix: check 0, soon 0, vp 1 · longtask 70ms",
    ]);
  });

  it("names other stores that wrote and the inputs that changed (why)", () => {
    const r = rig(() => []);
    r.meter.scrolled("home");
    r.frame(16);
    r.meter.store("pool");
    r.meter.store("pool");
    r.meter.why("headerPx");
    r.meter.why("multiEntries");
    r.meter.why("multiEntries");
    r.meter.why("not a word!");
    r.frame(70);
    expect(r.lines[0]).toContain("store: zen 0, turnMarks 0, unread 0, pool 2 · ");
    expect(r.lines[0]).toMatch(/ · longtask 0 · why: multiEntries 2, headerPx 1, other 1$/);
    // Nothing changed: no why part.
    r.meter.scrolled("home");
    r.frame(70);
    expect(r.lines[1]).not.toContain("why:");
  });

  it("says n/a without long task support, 0 with none", () => {
    const none = rig(() => null);
    none.meter.scrolled("home");
    none.frame(16);
    none.frame(60);
    expect(none.lines[0]).toMatch(/ · frames: 0 · fix: check 0, soon 0, vp 0 · longtask n\/a$/);
    const zero = rig(() => []);
    zero.meter.scrolled("home");
    zero.frame(16);
    zero.frame(60);
    expect(zero.lines[0]).toMatch(/ · longtask 0$/);
  });

  it("keeps no content: odd frame kinds and list names become 'other'", () => {
    const r = rig();
    r.meter.scrolled("my list!");
    r.frame(16);
    r.meter.frame({ kind: "Hello there, a sentence" });
    r.meter.frame({ kind: 42 });
    r.meter.frame("not json");
    for (let i = 0; i < 10; i++) r.meter.frame({ kind: `k${i}` });
    r.frame(60);
    const l = r.lines[0];
    expect(l).toContain("list=other");
    expect(l).not.toContain("Hello");
    // Six kinds at most; the rest count as "other".
    expect(l).toContain("frames: other 8, k0 1, k1 1, k2 1, k3 1, k4 1 · ");
    expect(l.length).toBeLessThanOrEqual(480);
  });

  it("writes at most 60 lines a minute and says how many it dropped", () => {
    const r = rig();
    const hitch = () => {
      r.meter.scrolled("agents");
      r.frame(60);
    };
    r.meter.scrolled("agents");
    r.frame(16);
    for (let i = 0; i < HITCH_LINES_PER_MIN + 5; i++) hitch();
    expect(r.lines).toHaveLength(HITCH_LINES_PER_MIN);
    expect(r.lines.every((l) => !l.includes("dropped"))).toBe(true);
    // A minute later, room again (this frame is itself a hitch).
    r.advance(60_000);
    hitch();
    expect(r.lines).toHaveLength(HITCH_LINES_PER_MIN + 1);
    expect(r.lines[r.lines.length - 1]).toMatch(/ · dropped 5$/);
    hitch();
    expect(r.lines[r.lines.length - 1]).not.toContain("dropped");
  });

  it("adds the page's load, read only when a line is written", () => {
    const load = vi.fn((): HitchLoad | null => ({ dom: 2140, anims: 9, running: 7, imgs: 31 }));
    const r = rig(() => [], load);
    r.meter.scrolled("home");
    for (let i = 0; i < 5; i++) r.frame(16);
    expect(load).not.toHaveBeenCalled();
    r.frame(40);
    expect(load).toHaveBeenCalledTimes(1);
    expect(r.lines[0]).toMatch(/ · longtask 0 · load: dom 2140, anims 9, running 7, imgs 31$/);
  });

  it("says n/a for what the WebView can't count", () => {
    const r = rig(() => [], () => ({ dom: 10, anims: null, running: null, imgs: 0 }));
    r.meter.scrolled("home");
    r.frame(16);
    r.frame(16);
    r.frame(40);
    expect(r.lines[0]).toMatch(/ · load: dom 10, anims n\/a, running n\/a, imgs 0$/);
    const broken = rig(() => [], () => {
      throw new Error("no");
    });
    broken.meter.scrolled("home");
    broken.frame(16);
    broken.frame(16);
    broken.frame(40);
    expect(broken.lines[0]).toMatch(/ · load n\/a$/);
  });
});
