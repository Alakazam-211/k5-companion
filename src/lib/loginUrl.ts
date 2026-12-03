// Login URL rule for K2 Connect password sign-in (desktop `login-url.ts`,
// PRD connect-login-edge-only §4.3 D1/D2/D4).
//
// The daemon no longer answers `POST /cli/auth/login` on public tunnel
// ingress unless the request carries a K2 first-party edge attestation.
// The only first-party edge in front of a hosted tunnel is the
// `*.app.k2.dev` Worker, so a client that wants to password-sign-in to
// `https://<label>.k2.dev` must POST to
// `https://<label>.app.k2.dev/cli/auth/login` instead.
//
// Nothing else moves host: token-bearing `/cli/*`, grid WS, whoami, and
// revive probes stay on `https://<label>.k2.dev`. Every login call site
// (add-server + silent revive, both via `loginToServer`) MUST build its
// URL with {@link loginUrlFor}.
//
// The same holds in every hosted zone (`lib/hostedZones`): the edge for
// `<label>.<zone>` is `<label>.app.<zone>`.

import { hostedLabelOf, webEdgeHost } from "./hostedZones";

import { APP_NAME } from "./brand";

/**
 * Only an APEX label under a hosted zone (`lib/hostedZones`: k2.dev,
 * k5.dev) is a hosted tunnel host: `https://`, exactly one DNS label
 * `[a-z0-9-]`, then `.<zone>`, no port, no path. Nested labels
 * (`alice.app.<zone>`, `a.b.<zone>`), the reserved edge labels `app` /
 * `www`, custom domains, LAN `ip:port`, plain http and any explicit port
 * are all "everything else".
 */
export function hostedApexOf(hostBaseUrl: string): { label: string; zone: string } | null {
  const base = hostBaseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base)) return null;
  return hostedLabelOf(base);
}

/**
 * The tunnel label when `hostBaseUrl` is an apex `https://<label>.<zone>`
 * host in any hosted zone, else null. Case-insensitive on the host; the
 * returned label is lowercased (the Worker signs the lowercase `sub`).
 */
export function k2DevApexLabel(hostBaseUrl: string): string | null {
  return hostedApexOf(hostBaseUrl)?.label ?? null;
}

/**
 * Where a client must POST `/cli/auth/login` for `hostBaseUrl`.
 *
 *   https://example.k2.dev       → https://example.app.k2.dev/cli/auth/login
 *   https://<label>.<zone>       → https://<label>.app.<zone>/cli/auth/login
 *   https://example.app.k2.dev   → https://example.app.k2.dev/cli/auth/login
 *   http://192.168.1.50:60710    → http://192.168.1.50:60710/cli/auth/login
 *
 * Pure; no I/O. The first branch is the ONLY host change this rule makes.
 */
export function loginUrlFor(hostBaseUrl: string): string {
  const base = hostBaseUrl.trim().replace(/\/+$/, "");
  const apex = hostedApexOf(base);
  if (apex) return `https://${webEdgeHost(apex.label, apex.zone)}/cli/auth/login`;
  return `${base}/cli/auth/login`;
}

/**
 * D3 copy: a `404` from login on a hosted apex host means the daemon
 * refused password sign-in on this ingress (edge-only gate) and the client
 * did not reach it through the edge — or the edge is not yet signing.
 */
export const LOGIN_404_K2DEV_MESSAGE = `Sign-in through this server's web address failed (404). Make sure both ${APP_NAME} and the server are up to date.`;
