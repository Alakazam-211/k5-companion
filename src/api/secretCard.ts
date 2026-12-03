// Answering a secret-request card (`k2 thread secret`) from the phone: the
// desktop's SecretCard wire, byte for byte.
//
//   POST /cli/thread/answer
//   { addr, id, secret: <value>, inject?: {dst, fmt}, disclosed: "1", confirm?: "1",
//     client: "phone", shownSha256?: <the drawn doc's> }
//
// `client` and `shownSha256` are K2 0.46.19/20 card tiers (K2 confirmed
// both on secret answers): the sha is echoed from the doc, never computed,
// and a 409 `card_changed` brings the card's current doc to draw.
//
// The same JSON body the desktop builds (`threadAnswerBody` in K2's
// overlayThread.ts): `disclosed` because the card showed the agent's choice
// in a plain sentence before Save, `inject` echoed when the card named how
// K2 sends it (the daemon refuses an answer without it), `confirm` only for
// the second click after `card_host_mismatch` / `card_readable_delivery`.
// The phone never changes scope, sites or delivery (no Advanced), so those
// keys are never sent and the agent's proposal stands.
//
// The value rides this request body only. Nothing here keeps, logs or
// returns it: a refusal comes back as the daemon's code and words, which
// never echo the value. The success keeps only `status` and `ref`.

import type { ServerScope } from "./scope";
import { scopedFetch } from "./scopedFetch";
import {
  CARD_CHANGED,
  CARD_CHANGED_TEXT,
  CARD_NOT_FOR_YOU,
  CARD_NOT_FOR_YOU_TEXT,
  cardChangedDoc,
  parseError,
  shownShaField,
} from "./permissionCards";
import type { SecretInject } from "../zen/threadModel";

export const SECRET_ANSWER_ROUTE = "/cli/thread/answer";

export type SecretAnswerResult =
  | { ok: true; status: string; ref: string | null }
  | {
      ok: false;
      status: number | null;
      code: string;
      text: string;
      /** 409 `card_changed`: the card's current doc, to draw at once. */
      doc?: Record<string, unknown>;
    };

type SecretAnswerOpts = { inject: SecretInject | null; confirm: boolean; shownSha256?: string | null };

/** The answer body (K2 `threadAnswerBody` for a secret payload). */
export function secretAnswerBody(addr: string, id: string, value: string, opts: SecretAnswerOpts): Record<string, unknown> {
  return {
    addr,
    id,
    secret: value,
    ...(opts.inject ? { inject: { dst: opts.inject.dst, fmt: opts.inject.fmt } } : {}),
    disclosed: "1",
    ...(opts.confirm ? { confirm: "1" } : {}),
    client: "phone",
    ...shownShaField(opts.shownSha256),
  };
}

/** One answer on the card's own server (that server's login). */
export async function answerSecretCard(
  scope: ServerScope,
  addr: string,
  id: string,
  value: string,
  opts: SecretAnswerOpts
): Promise<SecretAnswerResult> {
  let r;
  try {
    r = await scopedFetch(scope, SECRET_ANSWER_ROUTE, {
      method: "POST",
      body: JSON.stringify(secretAnswerBody(addr, id, value, opts)),
      timeoutMs: 20_000,
      // The body is a secret: never re-sent to wherever a redirect points.
      noRedirects: true,
    });
  } catch {
    return { ok: false, status: null, code: "network", text: "Could not reach the server." };
  }
  if (r.ok) {
    let status = "set";
    let ref: string | null = null;
    try {
      const j = JSON.parse(r.text) as { status?: unknown; ref?: unknown };
      if (typeof j.status === "string" && j.status.trim()) status = j.status.trim();
      if (typeof j.ref === "string" && j.ref.trim()) ref = j.ref.trim();
    } catch {
      /* an answer without a body still saved */
    }
    return { ok: true, status, ref };
  }
  const e = parseError(r.text);
  const doc = e.code === CARD_CHANGED ? cardChangedDoc(r.text) : null;
  return {
    ok: false,
    status: r.status,
    code: e.code,
    text:
      e.code === CARD_CHANGED
        ? CARD_CHANGED_TEXT
        : e.code === CARD_NOT_FOR_YOU
          ? CARD_NOT_FOR_YOU_TEXT
          : e.message || e.code || `Could not save (HTTP ${r.status}).`,
    ...(doc ? { doc } : {}),
  };
}
