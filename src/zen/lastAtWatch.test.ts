// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchLastAt } from "./lastAtWatch";

type Cb = (entries: { isIntersecting: boolean; target: Element }[]) => void;
const ios: FakeIO[] = [];
class FakeIO {
  targets = new Set<Element>();
  log: string[] = [];
  constructor(public cb: Cb) {
    ios.push(this);
  }
  observe(el: Element) {
    if (this.targets.has(el)) return;
    this.targets.add(el);
    this.log.push(`+${(el as HTMLElement).dataset.lastAtKey}`);
    // A real observer reports a new target's state at once (async).
    queueMicrotask(() => this.targets.has(el) && this.cb([{ isIntersecting: true, target: el }]));
  }
  unobserve(el: Element) {
    if (this.targets.delete(el)) this.log.push(`-${(el as HTMLElement).dataset.lastAtKey ?? "?"}`);
  }
  disconnect() {
    this.targets.clear();
  }
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function row(key: string): HTMLElement {
  const el = document.createElement("button");
  el.dataset.lastAtKey = key;
  return el;
}

let root: HTMLElement;
beforeEach(() => {
  ios.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeIO);
  root = document.createElement("div");
  root.append(row("s|t:a"), row("s|t:b"));
  document.body.append(root);
});
afterEach(() => {
  vi.unstubAllGlobals();
  root.remove();
});

describe("watchLastAt", () => {
  it("one observer: rows on screen ask once, new rows when they appear, nothing for a render without changes", async () => {
    const asked: string[] = [];
    let t = 0;
    const w = watchLastAt(root, (k) => asked.push(k), { now: () => t });
    await flush();
    expect(asked).toEqual(["s|t:a", "s|t:b"]);
    // Renders that change no rows: nothing new.
    w.rearmIfDue(1000);
    w.rearmIfDue(2000);
    await flush();
    expect(asked).toEqual(["s|t:a", "s|t:b"]);
    // A new row: observed and asked.
    root.append(row("s|t:c"));
    await flush();
    expect(asked).toEqual(["s|t:a", "s|t:b", "s|t:c"]);
    expect(ios).toHaveLength(1);
    w.stop();
  });

  it("a row whose key changes is observed again; a row that leaves is let go", async () => {
    const asked: string[] = [];
    const w = watchLastAt(root, (k) => asked.push(k));
    await flush();
    const first = root.firstElementChild as HTMLElement;
    first.dataset.lastAtKey = "s|t:z";
    await flush();
    expect(asked).toContain("s|t:z");
    first.remove();
    await flush();
    expect(ios[0]!.targets.has(first)).toBe(false);
    expect(ios[0]!.targets.size).toBe(1);
    w.stop();
  });

  it("re-reports the rows on screen at most once per rearm window", async () => {
    const asked: string[] = [];
    const w = watchLastAt(root, (k) => asked.push(k), { rearmMs: 30_000, now: () => 0 });
    await flush();
    asked.length = 0;
    w.rearmIfDue(29_999);
    await flush();
    expect(asked).toEqual([]);
    w.rearmIfDue(30_000);
    await flush();
    expect(asked.sort()).toEqual(["s|t:a", "s|t:b"]);
    asked.length = 0;
    w.rearmIfDue(45_000);
    await flush();
    expect(asked).toEqual([]);
    w.stop();
  });

  it("stop lets go of everything", async () => {
    const asked: string[] = [];
    const w = watchLastAt(root, (k) => asked.push(k));
    w.stop();
    root.append(row("s|t:c"));
    await flush();
    expect(ios[0]!.targets.size).toBe(0);
    expect(asked).toEqual([]);
  });
});
