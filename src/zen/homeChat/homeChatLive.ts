// Keeping an open Home chat live when its events socket is not (the owner's
// report: a DM on another server showed new messages only after leaving
// and coming back, its socket down while the daemon pushed every one).
//
//   - One reader per open view: `loadHomeChatNewest` never runs twice at
//     once for it. A read asked while one runs is folded into one more read
//     after it (nothing that landed meanwhile is missed); the fallback's
//     own tick just waits for the running one.
//   - The fallback (`startHomeChatFallback`): while the view is open and its
//     server's socket is not, read the newest every 10 s, easing to 30 s;
//     at once on each return to the foreground; nothing while the app is in
//     the background. The view stops it the moment the socket opens (the
//     reopen already reads the newest).
//   - A Home chat push for this chat that reached the app in front (the
//     native `homeChatArrived`, lib/homeChatPush.ts) reads the newest now.
//   - Diagnostics → Network → Events: each fallback, foreground and push
//     read is a line on that server (`chat read newest (…)`), beside the
//     socket's opens and wakes.

import type { ServerScope } from "../../api/scope";
import { noteServerEvent } from "../../lib/netStats";
import { noteHomeChatOpen, onHomeChatPushArrived } from "../../lib/homeChatPush";
import { loadHomeChatNewest } from "./homeChatActions";
import { convKey } from "./homeChatModel";

/** The fallback's pauses while the socket is down; the last repeats. */
export const HOME_CHAT_FALLBACK_MS = [10_000, 15_000, 20_000, 30_000] as const;

export type NewestWhy = "open" | "reopen" | "fallback" | "foreground" | "push";

/** Why-lines worth a Diagnostics event (the open's own read is not). */
const NOTED: ReadonlySet<NewestWhy> = new Set(["fallback", "foreground", "push"]);

export interface NewestReader {
  /** Read the newest (`loadHomeChatNewest`), one at a time. */
  read(why: NewestWhy): Promise<void>;
  /** Is a read running now? */
  busy(): boolean;
  /** The view closed: no more reads, out of the push registry. */
  dispose(): void;
}

const readers = new Map<string, Set<NewestReader>>();

/** The open view's reader for `conv`, in the push registry until disposed. */
export function createNewestReader(scope: ServerScope, conv: string): NewestReader {
  const key = convKey(scope.id, conv);
  let running: Promise<void> | null = null;
  let again = false;
  let disposed = false;
  const unOpen = noteHomeChatOpen(scope.id, conv);
  const reader: NewestReader = {
    read(why) {
      if (disposed) return Promise.resolve();
      if (running) {
        if (why !== "fallback") again = true;
        return running;
      }
      running = (async () => {
        let w: NewestWhy = why;
        try {
          for (;;) {
            if (NOTED.has(w)) noteServerEvent(scope, `chat read newest (${w})`);
            try {
              await loadHomeChatNewest(scope, conv);
            } catch {
              /* the store holds the error line */
            }
            if (!again || disposed) break;
            again = false;
            w = "reopen";
          }
        } finally {
          running = null;
          again = false;
        }
      })();
      return running;
    },
    busy: () => running !== null,
    dispose() {
      if (disposed) return;
      disposed = true;
      unOpen();
      const set = readers.get(key);
      set?.delete(reader);
      if (set && set.size === 0) readers.delete(key);
    },
  };
  let set = readers.get(key);
  if (!set) {
    set = new Set();
    readers.set(key, set);
  }
  set.add(reader);
  return reader;
}

onHomeChatPushArrived((serverId, conv) => {
  for (const r of [...(readers.get(convKey(serverId, conv)) ?? [])]) void r.read("push");
});

function hidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** Read the newest while the socket is down (see the top). The stop. */
export function startHomeChatFallback(reader: NewestReader): () => void {
  let step = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const arm = () => {
    clear();
    if (stopped || hidden()) return;
    const ms = HOME_CHAT_FALLBACK_MS[Math.min(step, HOME_CHAT_FALLBACK_MS.length - 1)];
    timer = setTimeout(() => {
      timer = null;
      void tick("fallback");
    }, ms);
  };
  const tick = async (why: NewestWhy) => {
    if (stopped || hidden()) return;
    if (why === "fallback") step += 1;
    await reader.read(why);
    arm();
  };
  const onVis = () => {
    if (stopped) return;
    if (hidden()) {
      clear();
      return;
    }
    clear();
    step = 0;
    void tick("foreground");
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
  arm();
  return () => {
    stopped = true;
    clear();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
  };
}
