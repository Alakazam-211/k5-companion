// The one request under the picture routes: `GET /cli/projects/get-icon`
// and `GET /cli/project-group/icon`. Both answer `{found, dataUrl}`.
//
// Pictures by rev (`project-icons-rev-v1`): the server sends `ETag` = the
// picture's rev and answers `If-None-Match: <rev>` with 304 (keep the copy
// you have). The caller passes `ifNoneMatch` only on a server with that
// feature, so an older server gets the same request as before.

import { apiErrorText } from "../lib/apiError";
import { NOT_CONNECTED, scopedFetch } from "./scopedFetch";
import type { ServerScope } from "./scope";

export type PictureBody = { found?: unknown; dataUrl?: unknown };

export type PictureAnswer = {
  ok: boolean;
  data?: PictureBody;
  error?: string;
  status?: number;
  /** 304: the copy the caller holds is current. */
  notModified?: boolean;
  /** The answer's rev (from `ETag`, quotes and `W/` removed), or null. */
  etag?: string | null;
};

/** `"abc"` / `W/"abc"` / `abc` → `abc`; blank → null. */
export function etagRev(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (s.startsWith("W/")) s = s.slice(2).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  s = s.trim();
  return s || null;
}

/** One picture request on `scope`. Never throws. */
export async function pictureRequest(
  scope: ServerScope,
  path: string,
  query: Record<string, string>,
  ifNoneMatch?: string | null
): Promise<PictureAnswer> {
  try {
    const out = await scopedFetch(scope, path, {
      query,
      ...(ifNoneMatch ? { headers: { "If-None-Match": ifNoneMatch } } : {}),
    });
    const etag = etagRev(out.etag);
    if (out.status === 304) return { ok: true, notModified: true, etag };
    if (!out.ok) return { ok: false, error: apiErrorText(out.text, `HTTP ${out.status}`), status: out.status };
    return { ok: true, data: JSON.parse(out.text) as PictureBody, etag };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    if (msg === NOT_CONNECTED) return { ok: false, error: NOT_CONNECTED };
    return { ok: false, error: `Could not reach server: ${msg}` };
  }
}
