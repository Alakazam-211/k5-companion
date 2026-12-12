// Theme preview only (preview/vite.config.ts aliases `@tauri-apps/plugin-http`
// here). Every daemon request the app makes goes through this fetch: it is
// recorded and never answered, so loaders stay "in flight" and the
// fixtures the preview put in the stores stay on screen. An abort (the
// app's 15 s timeout) rejects, as a real fetch would.

import { notePreviewRequest } from "./netStub";

export async function fetch(input: URL | Request | string, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  notePreviewRequest("tauri-http", url);
  // `turn=1`: the open Thread's agent is working, so the drawer is out.
  if (url.includes("/cli/thread/activity") && new URLSearchParams(location.search).get("turn") === "1") {
    const now = Date.now();
    const turn = { turnId: "preview", state: "working", phase: "thinking", startedAt: now - 42_000, phaseSince: now - 9_000, serverNow: now, rev: 1, tally: { read: 3, cmd: 2 } };
    return new Response(JSON.stringify({ turn }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
}
