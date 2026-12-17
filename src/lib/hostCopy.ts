// The words the app uses about server ADDRESSES (placeholders, examples,
// the not-hosted warning). The one place they live, apart from the
// product name (lib/brand), so either can change without touching the
// other. Which hosts count as hosted is lib/hostedZones, not this file.

import { appEdgeLabelOf, hostedLabelOf, hostedZoneOf } from "./hostedZones";

/** The example address in placeholders and hints. */
export const EXAMPLE_HOST = "your-name.k5.dev";

/** A typed address that isn't one. */
export const ADDRESS_EXAMPLE_ERROR = `Enter a server address like ${EXAMPLE_HOST}`;

/** Pairing with an address outside the hosted zones. */
export const NOT_HOSTED_PAIR_WARNING = "This isn't a hosted server address. Only pair with a computer you own or trust.";

/** A hosted zone's own site (`k5.dev`, `app.k5.dev`) given as a server. */
export const ZONE_SITE_ERROR = `That's the website, not a server. Enter a server address like ${EXAMPLE_HOST}`;

/** The zone servers move to, a few at a time. Until a server has moved,
 *  its name there may fail to connect (TLS) or answer 503. */
const NEW_ZONE = "k5.dev";
/** The zone every server answers in until it has moved. */
const OLD_ZONE = "k2.dev";

/** A k5.dev address that couldn't be reached on first contact. */
export const K5_UNREACHABLE_TEXT = `Can't reach this server at its ${NEW_ZONE} address. It may be offline or not on K5 yet.`;

/** What to say when a first contact with a k5.dev address fails, and the
 *  same box's k2.dev address to try (null when no label can be read). */
export interface K5UnreachableHint {
  message: string;
  k2Host: string | null;
}

/**
 * The words for a failed first contact (sign-in, pairing, a pair link)
 * with `hostOrUrl`. `status`: the HTTP status, or null when no HTTP answer
 * came at all (DNS, TLS, connect, timeout). Only a host in the k5.dev zone
 * with no answer or a 503 gets them; anything else is null and keeps its
 * own words. Words only: no token ever moves from one name to the other.
 * `online`: false when the phone itself has no network; then a missing
 * answer isn't the server's fault and the usual words stay.
 */
export function k5UnreachableHint(
  hostOrUrl: string | null | undefined,
  status: number | null,
  online: boolean = phoneOnline()
): K5UnreachableHint | null {
  if (status !== null && status !== 503) return null;
  if (status === null && !online) return null;
  if (hostedZoneOf(hostOrUrl) !== NEW_ZONE) return null;
  const named = hostedLabelOf(hostOrUrl) ?? appEdgeLabelOf(hostOrUrl);
  const k2Host = named ? `${named.label}.${OLD_ZONE}` : null;
  return { message: k2Host ? `${K5_UNREACHABLE_TEXT} Try ${k2Host}.` : K5_UNREACHABLE_TEXT, k2Host };
}

/** False only when the webview knows the phone has no network. */
function phoneOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** The phone itself has no network. */
export const OFFLINE_TEXT = "You're offline. Check your connection and try again.";

/**
 * The words for a request that got no HTTP answer at all: offline when the
 * phone has no network, else "Could not connect: <reason>". The reason is
 * the error's message, or the text itself when the native HTTP layer
 * rejects with a plain string.
 */
export function connectFailureText(err: unknown, online: boolean = phoneOnline()): string {
  if (!online) return OFFLINE_TEXT;
  const reason =
    err instanceof Error ? err.message : typeof err === "string" && err.trim() ? err.trim() : "unknown error";
  return `Could not connect: ${reason}`;
}

/** `k5UnreachableHint`'s words alone, or null. */
export function k5UnreachableMessage(hostOrUrl: string | null | undefined, status: number | null): string | null {
  return k5UnreachableHint(hostOrUrl, status)?.message ?? null;
}

/** The button that puts the k2.dev address in the address field. */
export function otherAddressButtonText(k2Host: string): string {
  return `Use ${k2Host}`;
}
