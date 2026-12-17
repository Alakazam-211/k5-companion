// Hosted zones: the DNS zones hosted tunnels live under. A hosted box
// answers at `<label>.<zone>` (the apex) and its web edge at
// `<label>.app.<zone>`.
//
// The list is the app's own constant, never taken from a server: a server
// may name hosts, but the app only treats `<label>.<zone>` and
// `<label>.app.<zone>` as hosted for a zone in HOSTED_ZONES, matched on
// whole DNS labels.
//
// SHARED LABEL NAMESPACE: every zone in HOSTED_ZONES must share ONE label
// space, so `bob.<zone A>` and `bob.<zone B>` are always the same box (true
// of k2.dev and k5.dev: one tunnel service hands out both names). Push
// matching, `sameHostedBox`, `pickAliasedServer` and the label-keyed badge
// and avatar caches all rely on it. A zone with labels of its own (a
// partner's) must NOT be added here as one more line: it needs its own
// list, and those rules must key by zone as well as label, or
// `bob.<partner>` would receive `bob.k2.dev`'s pushes.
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
// Partner zones (lib/partnerZones) are a separate list, never read here:
// a partner host is never `hostedLabelOf`, so no rule in this file ever
// matches a partner server by its label. A push whose `fqdn` names its
// own label under a zone that isn't hosted (`pushFqdnOffHosted`) names no
// hosted server either.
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
/** A tunnel label: one DNS label, 1 to 63 of `[a-z0-9-]`, a letter or
 *  digit at both ends. */
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Every hosted zone (HOSTED_ZONES). */
export function hostedZones(): readonly string[] {
  return HOSTED_ZONES;
}

/** Is `zone` one of the app's hosted zones (exact, lowercase)?
 *  (Every one shares one label namespace: see the top of this file.) */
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
  if (!DNS_LABEL.test(label) || RESERVED_LABELS.has(label)) return null;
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
  const m = /^([^.]+)\.app\.(.+)$/.exec(host);
  if (!m || !DNS_LABEL.test(m[1]) || RESERVED_LABELS.has(m[1]) || !hostedZones().includes(m[2])) return null;
  return { label: m[1], zone: m[2] };
}

/** The bare hostname of a host, host key or URL of any scheme, port
 *  dropped; null for anything that isn't one (a path, a query, `@`,
 *  characters a hostname can't have). */
function hostnameOfAny(hostOrUrl: string): string | null {
  const s = hostOrUrl.trim().toLowerCase();
  let host: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      host = new URL(s).hostname;
    } catch {
      return null;
    }
  } else {
    const bare = s.replace(/\/$/, "");
    if (!bare || /[/?#@\s]/.test(bare)) return null;
    host = bare.replace(/:\d{1,5}$/, "");
  }
  return host && /^[a-z0-9.-]+$/.test(host) ? host : null;
}

/** Any name under (or equal to) a known zone: an apex, the web edge, a
 *  nested name. A hostname, host key or URL of any scheme; a port is
 *  ignored. */
export function isHostedHost(hostOrUrl: string | null | undefined): boolean {
  if (!hostOrUrl) return false;
  const host = hostnameOfAny(hostOrUrl);
  if (!host) return false;
  return hostedZones().some((z) => host === z || host.endsWith(`.${z}`));
}

/** The hosted zone a name is under (or equal to): an apex, the web edge,
 *  a nested name or the zone itself. A hostname, host key or URL of any
 *  scheme; a port is ignored. Null for any other host. */
export function hostedZoneOf(hostOrUrl: string | null | undefined): string | null {
  if (!hostOrUrl) return null;
  const host = hostnameOfAny(hostOrUrl);
  if (!host) return null;
  return hostedZones().find((z) => host === z || host.endsWith(`.${z}`)) ?? null;
}

/** A zone's own site, never a box: the zone apex (`k5.dev`) or a reserved
 *  name under it (`app.k5.dev`, `www.k5.dev`). Refused as a server address
 *  (typed, pasted or from a pair link). */
export function isHostedZoneSite(hostOrUrl: string | null | undefined): boolean {
  if (!hostOrUrl) return false;
  const host = hostnameOfAny(hostOrUrl);
  if (!host) return false;
  return hostedZones().some(
    (z) => host === z || [...RESERVED_LABELS].some((l) => host === `${l}.${z}`)
  );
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

/** A push's `fqdn` (the box's full host), lowercased, one trailing dot
 *  dropped, ONLY when it is a hosted apex (`<label>.<zone>`) whose label is
 *  the push's own non-empty `subdomain`. It can then only choose between
 *  the zones of the box the relay authenticated, never name another
 *  server: a custom domain, an IP, a web-edge or nested name, another
 *  label, or an fqdn without a subdomain → null (ignored). A sealed push's
 *  data is the box's own choice, so this is the whole check. */
export function pushFqdn(fqdn: unknown, subdomain?: string | null): string | null {
  if (typeof fqdn !== "string") return null;
  const sub = (subdomain ?? "").trim().toLowerCase();
  if (!sub) return null;
  const h = fqdn.trim().toLowerCase().replace(/\.$/, "");
  // A bare hostname only (no scheme, port or path).
  if (!/^[a-z0-9.-]+$/.test(h)) return null;
  const apex = hostedLabelOf(h);
  return apex && apex.label === sub ? `${apex.label}.${apex.zone}` : null;
}

/** A push whose `fqdn` is its own `subdomain` label under a zone that is
 *  NOT hosted (another brand's: a partner zone has labels of its own). That
 *  label is not a hosted box's, so the push names no hosted server, and a
 *  partner server is never picked by label: it goes nowhere (a sealed push
 *  still names its server by this phone's own id). */
export function pushFqdnOffHosted(fqdn: unknown, subdomain?: string | null): boolean {
  if (typeof fqdn !== "string") return false;
  const sub = (subdomain ?? "").trim().toLowerCase();
  if (!sub) return false;
  const h = fqdn.trim().toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(h)) return false;
  const dot = h.indexOf(".");
  if (dot <= 0 || h.slice(0, dot) !== sub) return false;
  const zone = h.slice(dot + 1);
  if (!zone.includes(".") || zone.split(".").some((l) => !l)) return false;
  return hostedZoneOf(h) === null;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A sealed push's saved server, by this phone's own id. K2PushSealed sets
 * `k2ServerId` (the saved server whose key opened it) with `k2KeyId`
 * (that key), and the native side keeps the id only when this phone holds
 * that key (K2PushSealed.verified); a clear payload's own pair is stripped
 * natively. So:
 *   - no `k2KeyId`: not sealed (`undefined`); a `k2ServerId` without one
 *     is ignored, and the host rules decide.
 *   - `k2KeyId` and a saved `k2ServerId`: that id.
 *   - `k2KeyId`, but the id is missing or not saved (removed, signed out,
 *     key gone): `null`. Fail closed: nothing opens, never a host match.
 */
export function sealedPushServer(
  push: { k2ServerId?: unknown; k2KeyId?: unknown },
  known: (id: string) => boolean
): string | null | undefined {
  const keyId = typeof push.k2KeyId === "string" ? push.k2KeyId.trim() : "";
  if (!keyId) return undefined;
  const id = typeof push.k2ServerId === "string" ? push.k2ServerId.trim() : "";
  return id && known(id) ? id : null;
}

/**
 * The saved servers a push names. Pushes carry the relay's bare
 * `subdomain` (every app version reads it) and, if a later relay adds it,
 * `fqdn`: the box's full host (`<label>.<zone>`).
 *   - No subdomain: none (an fqdn alone names nothing).
 *   - `fqdn` valid (`pushFqdn`: the subdomain's own label in a hosted
 *     zone): servers saved at exactly that host, if any.
 *   - `fqdn` is the subdomain's label under a zone that isn't hosted
 *     (`pushFqdnOffHosted`): none.
 *   - Otherwise: servers whose host is `<subdomain>.<zone>` in any hosted
 *     zone. Never a server on another label or a non-hosted host (a
 *     partner server is never picked by its label).
 * Several hits (one box saved under both zones, or two logins) are
 * narrowed by the caller: badgeKey, instanceId, then `pickAliasedServer`.
 */
export function serversForPush<T extends { url: string }>(
  servers: readonly T[],
  push: { subdomain?: unknown; fqdn?: unknown }
): T[] {
  const sub = typeof push.subdomain === "string" ? push.subdomain.trim().toLowerCase() : "";
  if (!sub) return [];
  if (pushFqdnOffHosted(push.fqdn, sub)) return [];
  const fqdn = pushFqdn(push.fqdn, sub);
  if (fqdn) {
    const exact = servers.filter((s) => tryHostKey(s.url) === fqdn);
    if (exact.length) return exact;
  }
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

