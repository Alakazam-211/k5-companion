// Partner zones: the DNS zones of other brands' servers this app may sign
// in to (through each server's own advertised sign-in edge,
// lib/partnerSignIn) and pair with.
//
// The list is built into the app when it is built, from the build value
// `VITE_K2_SERVED_ZONES` (zones joined by commas or spaces, the desktop's
// format and name). It is never read from a server's answer, a QR code, a
// link or a setting. A build without the value (dev, CI, open source) has
// an empty list: no partner host is ever treated as one.
//
// The value is private: it is never logged, shown, or put in diagnostics,
// and no real partner zone is ever written in this repository (tests use
// `partner.example`).
//
// A SEPARATE LIST from HOSTED_ZONES (lib/hostedZones). Hosted zones share
// one label namespace (`bob.k2.dev` and `bob.k5.dev` are one box); a
// partner zone has labels of its own, so `bob.<partner zone>` is never the
// same box as `bob.k5.dev`, or as `bob.<another partner zone>`. Nothing that
// matches by label alone (push routing, `sameHostedBox`,
// `pickAliasedServer`, the label-keyed badge and avatar caches, sealed
// push keys) ever applies to a partner host: those read HOSTED_ZONES only.
//
// Matching is on the whole label and the whole zone, never "ends with".
// Never throws.

import { HOSTED_ZONES } from "./hostedZones";

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Labels reserved for a zone's own site and edge, never a server. */
const RESERVED_LABELS: ReadonlySet<string> = new Set(["app", "www"]);

/** A plain DNS name of two or more labels. */
function isZone(zone: string): boolean {
  const labels = zone.split(".");
  return labels.length >= 2 && labels.every((l) => LABEL.test(l));
}

/** A zone that is, or is under, or holds, a hosted zone: never a partner
 *  zone (the hosted rules own those names). */
function overlapsHosted(zone: string, hosted: readonly string[]): boolean {
  return hosted.some((h) => zone === h || zone.endsWith(`.${h}`) || h.endsWith(`.${zone}`));
}

/**
 * The partner list from its build-time text: zones joined by commas or
 * spaces, lowercased, one trailing dot dropped, duplicates dropped, hosted
 * zones (and names under them) left out. Throws on an entry that isn't a
 * plain zone of two or more labels, naming only its position (the value
 * itself is never put in a message). release.sh checks the same rules
 * before a release build.
 */
export function parsePartnerZones(raw: string | undefined | null, hosted: readonly string[] = HOSTED_ZONES): readonly string[] {
  const out: string[] = [];
  let i = 0;
  for (const part of (raw ?? "").split(/[\s,]+/)) {
    const z = part.trim().toLowerCase().replace(/\.$/, "");
    if (!z) continue;
    i += 1;
    if (!isZone(z)) throw new Error(`VITE_K2_SERVED_ZONES: entry ${i} is not a zone (like example.com)`);
    if (overlapsHosted(z, hosted) || out.includes(z)) continue;
    out.push(z);
  }
  return out;
}

/** The list for a build value; empty (fail closed) when the value is
 *  malformed, so a bad value never widens the list. */
export function partnerZonesFrom(raw: string | undefined | null): readonly string[] {
  try {
    return Object.freeze([...parsePartnerZones(raw)]);
  } catch {
    return Object.freeze([]);
  }
}

function buildValue(): string | undefined {
  try {
    // Vite puts the build value in here when it builds the app.
    const v: unknown = import.meta.env.VITE_K2_SERVED_ZONES;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** This build's partner zones: read once, parsed, frozen. */
export const PARTNER_ZONES: readonly string[] = partnerZonesFrom(buildValue());

/** `<label>` and `<zone>` of exactly `https://<label>.<zone>` (no port, no
 *  path, no user, one trailing slash allowed), where `zone` is one of
 *  `zones` and `label` one DNS label that isn't `app` or `www`. Null for
 *  anything else: another scheme, a nested name, a look-alike zone. */
export function partnerHostParts(
  hostBaseUrl: string | null | undefined,
  zones: readonly string[] = PARTNER_ZONES
): { label: string; zone: string } | null {
  if (!hostBaseUrl || zones.length === 0) return null;
  const m = /^https:\/\/([^/:?#@\s]+)$/i.exec(hostBaseUrl.trim().replace(/\/+$/, ""));
  if (!m) return null;
  const host = m[1].toLowerCase();
  const dot = host.indexOf(".");
  if (dot <= 0) return null;
  const label = host.slice(0, dot);
  const zone = host.slice(dot + 1);
  if (!LABEL.test(label) || RESERVED_LABELS.has(label)) return null;
  if (!zones.includes(zone)) return null;
  return { label, zone };
}

/** A bare host (`<label>.<zone>`, no scheme) on the list: its parts. */
export function partnerHostOf(
  host: string | null | undefined,
  zones: readonly string[] = PARTNER_ZONES
): { label: string; zone: string } | null {
  if (!host) return null;
  const h = host.trim();
  if (!h || /^[a-z][a-z0-9+.-]*:\/\//i.test(h)) return null;
  return partnerHostParts(`https://${h}`, zones);
}

/** Is `hostBaseUrl` exactly `https://<label>.<partner zone>`? */
export function isPartnerHost(hostBaseUrl: string | null | undefined, zones: readonly string[] = PARTNER_ZONES): boolean {
  return partnerHostParts(hostBaseUrl, zones) !== null;
}

/** The bare hostname of a URL or host of any scheme (port dropped), or null. */
function hostnameOf(hostOrUrl: string): string | null {
  const s = hostOrUrl.trim().toLowerCase();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`);
    return u.hostname.replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

/**
 * A name under (or equal to) a partner zone that is NOT exactly
 * `https://<label>.<zone>`: the zone itself, its `app` / `www` site, a
 * nested name, the sign-in edge, plain http, a port, a path. Refused as a
 * server address and as a pairing host: nothing is ever sent to it.
 */
export function isInexactPartnerName(hostOrUrl: string | null | undefined, zones: readonly string[] = PARTNER_ZONES): boolean {
  if (!hostOrUrl || zones.length === 0) return false;
  const host = hostnameOf(hostOrUrl);
  if (!host) return false;
  const under = zones.some((z) => host === z || host.endsWith(`.${z}`));
  if (!under) return false;
  const s = hostOrUrl.trim();
  const asUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  return partnerHostParts(asUrl, zones) === null;
}
