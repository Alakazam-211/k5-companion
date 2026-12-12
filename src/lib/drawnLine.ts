// One line for the keyboard log: what the page thinks is on screen and how
// it is drawn, beside what the shell last said (keyboardTruth.ts). Added
// when the log is opened and at each return, so a box left up says at once
// why. Screens by name and numbers only: never a text, a name or an
// address.

import { keyboardTruth } from "./keyboardTruth";
import { viewportDrawn } from "./useViewportHeight";

/** What the app has open, as its own state has it. */
export type ScreenNow = { screen: string; chat: boolean; homeChat: boolean };
let screenNow: ScreenNow | null = null;

/** The main page says what it shows (null: it is not mounted). */
export function noteScreen(s: ScreenNow | null): void {
  screenNow = s;
}

/** Columns top to bottom as they stack, with the box docked in each. */
const COLUMNS: [name: string, column: string, dock: string][] = [
  ["home-chat", "home-chat-column", '[data-testid="home-chat-dock"]'],
  ["chat", "thread-column", '[data-testid="thread-composer-dock"]'],
  ["list", "chats-column", "[data-bottom]"],
];

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** An inline translate's offset (px): what the kit and the swipe write. */
function shift(el: HTMLElement | null, axis: "x" | "y"): number {
  const t = el?.style.transform ?? "";
  const m = axis === "x" ? /translateX\((-?[\d.]+)/.exec(t) : /translate3d\([^,]+,\s*(-?[\d.]+)/.exec(t);
  return m ? Math.round(parseFloat(m[1])) : 0;
}

/** Which kind of element has the focus. */
function focusKind(): string {
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return "none";
  const tag = a.tagName.toLowerCase();
  return tag === "input" ? `input ${(a as HTMLInputElement).type}` : tag;
}

const yn = (b: boolean) => (b ? "yes" : "no");

export function drawnLine(): string {
  if (typeof document === "undefined") return "";
  const v = viewportDrawn();
  const t = keyboardTruth();
  const route = window.location.pathname.split("/").slice(1, 3).join("/") || "/";
  const s = screenNow;
  const top = COLUMNS.find(([, id]) => byId(id));
  const column = top ? byId(top[1]) : null;
  const dock = top && column ? column.querySelector<HTMLElement>(top[2]) : null;
  const ping = typeof (window as unknown as { __k2ViewportPing?: unknown }).__k2ViewportPing === "function";
  return [
    `drawn: ${route} screen=${s?.screen ?? "?"} chat=${s ? yn(s.chat) : "?"} home-chat=${s ? yn(s.homeChat) : "?"}`,
    `on top=${top?.[0] ?? "other"} peek=${yn(!!document.querySelector("[data-peek]"))} slid=${shift(byId("thread-home"), "x")}`,
    `visible=${Math.round(window.visualViewport?.height ?? window.innerHeight)}/${v.full} box at=${v.height} column=${column ? Math.round(column.getBoundingClientRect().height) : "?"}`,
    `hold=${yn(v.held)} dragging=${yn(v.dragging)} motion=${yn(v.motion)} stand-in=${yn(!!byId("thread-composer-standin"))} moved=${shift(dock, "y")}`,
    `focus=${focusKind()}`,
    `shell: active=${t ? yn(t.active) : "?"} covers=${t?.overlap == null ? "?" : Math.round(t.overlap)} held=${t ? yn(t.held) : "?"} ping=${yn(ping)}`,
  ].join(" · ");
}
