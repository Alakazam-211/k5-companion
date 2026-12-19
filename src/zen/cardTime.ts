// When a system line happened, from the times the server sends. Pure, with
// no imports: the card parsers use it.

/** A time the server really sent, in its own unit (Unix seconds or ms).
 *  Nothing, 0 or a nonsense value is no time: better none than a wrong one. */
export function realTime(at: unknown): number | null {
  return typeof at === "number" && Number.isFinite(at) && at >= 1e9 ? at : null;
}

/** When a card was settled: its `answeredAt` (K2 sets it on an answer, a
 *  dismissal, a withdrawal and an expiry), else, for an expired one, the
 *  moment it ran out. Never the time it was asked. Null while it waits, or
 *  when the server doesn't say. */
export function cardSettledAt(status: string | null | undefined, answeredAt: unknown, expiresAt: unknown): number | null {
  if (status === "pending") return null;
  const at = realTime(answeredAt);
  if (at != null || status !== "expired") return at;
  const ranOut = realTime(expiresAt);
  return ranOut != null && ranOut * 1000 <= Date.now() ? ranOut : null;
}
