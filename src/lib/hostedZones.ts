// Hosted zones: the DNS zones hosted tunnels live under. A hosted box
// answers at `<label>.<zone>` (the apex) and its web edge at
// `<label>.app.<zone>`.
//
// The list is the app's own constant, never taken from a server: a server
// may name hosts, but the app only treats `<label>.<zone>` and
// `<label>.app.<zone>` as hosted for a zone in HOSTED_ZONES, matched on
// whole DNS labels. To add a partner zone, add one line to HOSTED_ZONES.
//
// One box can answer under the same label in two zones (`alice.k2.dev`,
// `alice.k5.dev`). The two names are NOT aliases for credentials: each is
// its own saved server with its own sign-in, and a token for one name is
// never sent to the other. The label alone is used only where no
// credential is involved: picking which saved server a push is about
// (`serversForPush`, `sameHostedBox`), and the label-keyed badge and
// avatar caches. Showing one box once is done by its `/boot-status`
// serverId (zen/homeServerIds), never by the label.
//
// Which hosts count as hosted comes from HOSTED_ZONES only. A server's own
// `/boot-status` `hostedZones` is never read for that, and its own address
// is its `publicHost`.
//
// Never throws.

import { tryHostKey } from "./hostKey";

/** Every hosted zone, in order: the first is the one the app has always
 *  known. The app's own list; never from a server. */
export const HOSTED_ZONES: readonly string[] = Object.freeze([
  "k2.dev",
  "k5.dev",
]);

/** Labels reserved for the edge itself and never a tunnel subdomain
 *  (mapping `app` would yield `app.app.<zone>`). */
const RESERVED_LABELS: ReadonlySet<string> = new Set(["app", "www"]);
/** A tunnel label as the hosted rules have always read it. */
const TUNNEL_LABEL = /^[a-z0-9-]+$/;
/** A DNS label (push fqdn checks). */
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Every hosted zone (HOSTED_ZONES). */
export function hostedZones(): readonly string[] {
  return HOSTED_ZONES;
}

/** Is `zone` one of the app's hosted zones (exact, lowercase)? */
export function isHostedZone(zone: string | null | undefined): boolean {
  return !!zone && HOSTED_ZONES.includes(zone);
}

/** The bare lowercase host of a host, host key or URL; null when it has a
 *  scheme other than `allowScheme`, a path, a query or a fragment. A port
 *  stays on (so it never matches a zone). */
function bareHost(hostOrUrl: string, allowSchemes: readonly string[]): string | null {
  let s = hostOrUrl.trim().toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(s);
  if (scheme) {
    if (!allowSchemes.includes(scheme[1])) return null;
    s = s.slice(scheme[0].length);
  }
  s = s.replace(/\/+$/, "");
  if (!s || /[/?#@\s]/.test(s)) return null;
  return s;
}

/** `<label>.<zone>` → its parts, for a known zone and a tunnel label. */
function splitApex(host: string): { label: string; zone: string } | null {
  const dot = host.indexOf(".");
  if (dot <= 0) return null;
  const label = host.slice(0, dot);
  const zone = host.slice(dot + 1);
  if (!TUNNEL_LABEL.test(label) || RESERVED_LABELS.has(label)) return null;
  return hostedZones().includes(zone) ? { label, zone } : null;
}

/** The label and zone of an APEX hosted host: exactly one tunnel label
 *  under a known zone, no port, no path. A bare host or host key, or an
 *  `https://` URL (any other scheme is not hosted). Nested names
 *  (`<label>.app.<zone>`, `a.b.<zone>`), the reserved labels `app` / `www`,
 *  custom domains and LAN addresses → null. Label lowercased. */
export function hostedLabelOf(hostOrUrl: string | null | undefined): { label: string; zone: string } | null {
  if (!hostOrUrl) return null;
  const host = bareHost(hostOrUrl, ["https"]);
  return host ? splitApex(host) : null;
}

/** The web edge in front of a hosted box: `<label>.app.<zone>`. */
export function webEdgeHost(label: string, zone: string): string {
  return `${label}.app.${zone}`;
}

/** The label and zone of a web-edge host `<label>.app.<zone>` (a bare host
 *  or an `https://` URL), else null. */
export function appEdgeLabelOf(hostOrUrl: string | null | undefined): { label: string; zone: string } | null {
  if (!hostOrUrl) return null;
  const host = bareHost(hostOrUrl, ["https"]);
  if (!host) return null;
  const m = /^([a-z0-9-]+)\.app\.(.+)$/.exec(host);
  if (!m || RESERVED_LABELS.has(m[1]) || !hostedZones().includes(m[2])) return null;
  return { label: m[1], zone: m[2] };
}

/** Any name under (or equal to) a known zone: an apex, the web edge, a
 *  nested name. A hostname, host key or URL of any scheme; a port is
 *  ignored. */
export function isHostedHost(hostOrUrl: string | null | undefined): boolean {
  if (!hostOrUrl) return false;
  let host: string;
  try {
    host = /^[a-z][a-z0-9+.-]*:\/\//i.test(hostOrUrl.trim())
      ? new URL(hostOrUrl.trim()).hostname.toLowerCase()
      : hostOrUrl.trim().toLowerCase().replace(/\/+$/, "").replace(/:\d+$/, "");
  } catch {
    return false;
  }
  if (!host) return false;
  return hostedZones().some((z) => host === z || host.endsWith(`.${z}`));
}

/** Two host keys may be the same box: equal, or both apex hosted hosts
 *  with the same label (in the same or another hosted zone). For matching
 *  a push to saved servers only; never for credentials or saved-server
 *  de-duplication. */
export function sameHostedBox(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a ?? "").trim().toLowerCase();
  const y = (b ?? "").trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const hx = hostedLabelOf(x);
  if (!hx) return false;
  const hy = hostedLabelOf(y);
  return !!hy && hx.label === hy.label;
}

/** A push's `fqdn` (the box's full host) when it is a usable host key: a
 *  bare hostname, no port or path; lowercased. Null for junk. When the
 *  push also names a `subdomain` and the fqdn is a hosted apex, their
 *  labels must agree. */
export function pushFqdn(fqdn: unknown, subdomain?: string | null): string | null {
  if (typeof fqdn !== "string") return null;
  const h = fqdn.trim().toLowerCase().replace(/\.$/, "");
  if (!h || h.length > 253) return null;
  const labels = h.split(".");
  if (labels.length < 2 || !labels.every((l) => DNS_LABEL.test(l))) return null;
  const sub = (subdomain ?? "").trim().toLowerCase();
  const apex = hostedLabelOf(h);
  if (sub && apex && apex.label !== sub) return null;
  return h;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * The saved servers a push names. Pushes carry the relay's bare
 * `subdomain` (every app version reads it) and, if a later relay adds it,
 * `fqdn`: the box's full host (`<label>.<zone>`).
 *   - `fqdn` present and valid (`pushFqdn`): servers saved at exactly that
 *     host; none → servers saved under the same label in another hosted
 *     zone (`sameHostedBox`).
 *   - Otherwise, or when that names no saved server: servers whose host
 *     is `<subdomain>.<zone>` in any hosted zone.
 * Several hits (one box saved under both zones, or two logins) are
 * narrowed by the caller: badgeKey, instanceId, then `pickAliasedServer`.
 */
export function serversForPush<T extends { url: string }>(
  servers: readonly T[],
  push: { subdomain?: unknown; fqdn?: unknown }
): T[] {
  const sub = typeof push.subdomain === "string" ? push.subdomain.trim().toLowerCase() : "";
  const fqdn = pushFqdn(push.fqdn, sub);
  if (fqdn) {
    const exact = servers.filter((s) => tryHostKey(s.url) === fqdn);
    if (exact.length) return exact;
    const hits = servers.filter((s) => sameHostedBox(tryHostKey(s.url), fqdn));
    if (hits.length) return hits;
  }
  if (!sub) return [];
  const names = new Set(hostedZones().map((z) => `${sub}.${z}`));
  return servers.filter((s) => names.has(hostnameOf(s.url)));
}

/**
 * A push that still names several saved servers after badgeKey and
 * instanceId: when they are one box saved under different hosted zones
 * (every one an apex hosted host with the same label, no two on the same
 * host, one username), the active server if it is one of them, else the
 * first. Null otherwise (a real ambiguity, e.g. two logins on one host).
 * Only picks where a push goes; each server keeps its own token.
 */
export function pickAliasedServer<T extends { id: string; url: string; username?: string | null }>(
  pool: readonly T[],
  activeServerId?: string | null
): T | null {
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  const hosts = new Set<string>();
  const labels = new Set<string>();
  const users = new Set<string>();
  for (const s of pool) {
    const key = tryHostKey(s.url);
    const apex = key ? hostedLabelOf(key) : null;
    if (!key || !apex || hosts.has(key)) return null;
    hosts.add(key);
    labels.add(apex.label);
    users.add((s.username ?? "").trim().toLowerCase());
  }
  if (labels.size !== 1 || users.size !== 1) return null;
  return pool.find((s) => s.id === activeServerId) ?? pool[0];
}

