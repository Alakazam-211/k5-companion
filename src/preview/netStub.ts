// Theme preview only: no network. Imported first by ThemePreview.tsx, before
// any app module, so nothing the app starts can reach a server:
//   - window.fetch to another origin never answers (same-origin, i.e. the
//     dev server's own modules and assets, passes through);
//   - WebSocket / EventSource never open;
//   - storage starts empty on every load, so a run is the fixtures alone.
// What the app tried is kept on `window.__previewNet` (scripts/theme-shots.mjs
// prints a count).

type PreviewNet = { kind: string; url: string }[];

declare global {
  interface Window {
    __previewNet?: PreviewNet;
    __previewReady?: boolean;
  }
}

const log: PreviewNet = (window.__previewNet = []);

export function notePreviewRequest(kind: string, url: string): void {
  if (log.length < 500) log.push({ kind, url });
}

const realFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let sameOrigin = false;
  try {
    sameOrigin = new URL(url, location.href).origin === location.origin;
  } catch {
    sameOrigin = false;
  }
  if (sameOrigin) return realFetch(input, init);
  notePreviewRequest("fetch", url);
  return new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
};

/** `turn=1`: the open Thread's agent is working, so the drawer is out.
 *  `turn=needs`: it is stopped at a permission prompt, and with `wait=` the
 *  server says who waits: since|subagent|unsure|yesterday. */
const TURN = new URLSearchParams(location.search).get("turn");
const WAIT = new URLSearchParams(location.search).get("wait");
function workingFrame(): string {
  const now = Date.now();
  const doing = TURN === "needs" ? { state: "needs-you", phase: "waiting", waitingOn: "permission", subagents: 1 } : { state: "working", phase: "thinking" };
  const activity = { turnId: "preview", ...doing, startedAt: now - 42_000, phaseSince: now - 9_000, serverNow: now, rev: 1, tally: { read: 3, cmd: 2 } };
  if (TURN !== "needs" || !WAIT) return JSON.stringify({ collection: "activity", activity });
  const since = now - (WAIT === "yesterday" ? 24 : 0) * 3_600_000 - 35 * 60_000;
  const said = { sessionId: "preview", waitingBy: WAIT === "subagent" ? "subagent" : "lead", waitingSince: since, waitingConfirmed: WAIT !== "unsure" };
  return JSON.stringify({ collection: "activity", activity: { ...activity, ...said, startedAt: since - 60_000, phaseSince: since } });
}

/** A socket that stays CONNECTING: no open, no close, no frames (but the
 *  Thread's one frame of `turn=`). */
class SilentSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  onopen: ((ev: Event) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  constructor(readonly url: string) {
    super();
    notePreviewRequest("socket", String(url));
    if ((TURN === "1" || TURN === "needs") && String(url).includes("/cli/overlay/events")) {
      window.setTimeout(() => this.onmessage?.(new MessageEvent("message", { data: workingFrame() })), 600);
    }
  }
  send(): void {}
  close(): void {}
}

window.WebSocket = SilentSocket as unknown as typeof WebSocket;

class SilentEventSource extends EventTarget {
  readyState = 0;
  withCredentials = false;
  onopen = null;
  onmessage = null;
  onerror = null;
  constructor(readonly url: string) {
    super();
    notePreviewRequest("event-source", String(url));
  }
  close(): void {}
}
window.EventSource = SilentEventSource as unknown as typeof EventSource;

try {
  localStorage.clear();
  sessionStorage.clear();
} catch {
  /* storage blocked: the fixtures still set the stores */
}
