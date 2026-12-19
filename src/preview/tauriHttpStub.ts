// Theme preview only (preview/vite.config.ts aliases `@tauri-apps/plugin-http`
// here). Every daemon request the app makes goes through this fetch: it is
// recorded and never answered (but for a sheet's few routes, below), so loaders stay "in flight" and the
// fixtures the preview put in the stores stay on screen. An abort (the
// app's 15 s timeout) rejects, as a real fetch would.

import { notePreviewRequest } from "./netStub";

/** A route that does answer (sheets.tsx), by its path. */
const answers = new Map<string, unknown>();
export function answerPreview(path: string, body: unknown): void {
  answers.set(path, body);
}

/** A route that refuses, by its method and path. */
const refusals = new Map<string, { status: number; body: unknown }>();
export function refusePreview(method: string, path: string, status: number, body: unknown): void {
  refusals.set(`${method} ${path}`, { status, body });
}

export async function fetch(input: URL | Request | string, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  notePreviewRequest("tauri-http", url);
  const path = new URL(url, location.href).pathname;
  const no = refusals.get(`${init?.method ?? "GET"} ${path}`);
  if (no) return new Response(JSON.stringify(no.body), { status: no.status, headers: { "content-type": "application/json" } });
  if (answers.has(path)) return new Response(JSON.stringify(answers.get(path)), { status: 200, headers: { "content-type": "application/json" } });
  return new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
}
