import { invoke, isTauri } from "@tauri-apps/api/core";
import { netFetch as tauriFetch } from "./netStats";
import { useServersStore } from "../stores/servers";
import { iconRevOf, parseCliProjects } from "../zen/agentRow";
import { PUSH_PLUGIN, pushAvailability } from "./pushAvailability";
import { hostedLabelOf } from "./hostedZones";

// Notification avatar cache — iOS Communication Notifications.
//
// A Thread push names `subdomain` + `projectId`. The iOS Notification
// Service Extension (gen/apple/K2NotificationService) shows that
// workspace's picture as the big notification icon, read from the App
// Group container. This module feeds that container: whenever a
// server's `/cli/projects/list` (or a `get-icon` fill-in) is loaded, the
// workspace icons go to the k2-push plugin's `cache_avatars` command.
//
// Key: `<subdomain>|<projectId>` lowercased, where subdomain is the
// server's tunnel label (`<label>.<zone>` in any hosted zone, the same
// rule `push.ts` uses
// to match a tap). Servers on any other host never get a push with a
// subdomain, so they are skipped. `rev` = the row's `iconRev` when K2
// sends it, else a hash of the icon string.
//
// Every workspace gets a picture when one exists:
// - a `data:image/…` iconUrl goes as is;
// - an http(s) iconUrl is downloaded here (Tauri HTTP, no auth, raster
//   only, at most 2 MB) and sent as a data URL;
// - an empty iconUrl asks the server's `GET /cli/projects/get-icon`
//   (`ensureRemoteIcon`: once a day per server + project), which feeds
//   `queueAvatar` with its `dataUrl`.
// The extension itself never touches the network.
//
// The share sheet (lib/shareTargets.ts) puts its pictures in the same cache
// under `share|<conversation id>` (`shareAvatarKey`), from the pictures the
// app draws (zen/sharePictures.ts), on the color the app draws behind them
// (`bg`); no hosted subdomain needed.
//
// Best-effort and quiet: coalesced on a short timer, no-op unless the
// push plugin is available on iOS, and nothing here throws into callers.

export type AvatarItem = {
  key: string;
  rev: string;
  dataUrl: string;
  /** `#rrggbb` painted under the picture natively (share pictures: the
   *  color the app draws behind one that sees through). Part of `rev`. */
  bg?: string | null;
};

type CacheResult = {
  available: boolean;
  written?: number;
  skipped?: number;
  failed?: number;
  reason?: string | null;
};

/** How long a queued batch waits for more before it is sent. */
export const AVATAR_FLUSH_MS = 1500;
/** Items per plugin call (each carries a data URL). */
export const AVATAR_CHUNK = 20;

type Deps = {
  /** Cheap synchronous gate; false = do nothing at all. */
  enabled: () => boolean;
  availability: () => Promise<{ available: boolean; platform: string }>;
  call: (items: AvatarItem[]) => Promise<CacheResult>;
  serverUrl: (serverId: string) => string | null;
  flushMs: number;
  /** An http(s) icon → a raster data URL, or null. */
  download: (url: string) => Promise<string | null>;
  /** A workspace with no iconUrl: ask its server (`get-icon`). */
  fillIn: (serverId: string, projectId: string, path: string) => void;
};

/** Largest downloaded icon accepted. */
export const AVATAR_DOWNLOAD_MAX = 2 * 1024 * 1024;

/** An http(s) icon → a raster data URL (Tauri HTTP, no auth, at most
 *  AVATAR_DOWNLOAD_MAX), or null. Also the agent picture store's download. */
export async function downloadIcon(url: string): Promise<string | null> {
  const r = await tauriFetch(url, { method: "GET" });
  if (!r.ok) return null;
  const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/") || type.includes("svg")) return null;
  const buf = new Uint8Array(await r.arrayBuffer());
  if (!buf.length || buf.length > AVATAR_DOWNLOAD_MAX) return null;
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return `data:${type};base64,${btoa(bin)}`;
}

const defaultDeps: Deps = {
  enabled: () => {
    try {
      return isTauri();
    } catch {
      return false;
    }
  },
  availability: pushAvailability,
  call: (items) => invoke<CacheResult>(`plugin:${PUSH_PLUGIN}|cache_avatars`, { items }),
  serverUrl: (serverId) =>
    useServersStore.getState().servers.find((x) => x.id === serverId)?.url ?? null,
  flushMs: AVATAR_FLUSH_MS,
  download: downloadIcon,
  // Lazy: remoteIcons imports this module.
  fillIn: (serverId, projectId, path) => {
    void import("../zen/multi/remoteIcons")
      .then((m) => m.ensureRemoteIcon(serverId, projectId, path))
      .catch(() => {});
  },
};

let deps: Deps = defaultDeps;

/** key → item waiting for the next flush (last one wins). */
const pending = new Map<string, AvatarItem>();
/** key → rev the native side has taken this session. */
const sent = new Map<string, string>();
/** key → the icon string its fallback rev was hashed from. */
const revMemo = new Map<string, { url: string; rev: string }>();
/** http(s) icon URL → the time it was last tried (once a day each). */
const downloadedAt = new Map<string, number>();
export const AVATAR_DOWNLOAD_EVERY_MS = 24 * 60 * 60 * 1000;
/** Told which items the native side took after each call. */
const takenListeners = new Set<(items: { key: string; rev: string }[]) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
/** Native said no (no App Group entitlement, not iOS): stop for the session. */
let disabled = false;

/** `<subdomain>|<projectId>`, lowercased (the extension looks up the same). */
export function avatarKey(subdomain: string, projectId: string): string {
  return `${subdomain.trim()}|${projectId.trim()}`.toLowerCase();
}

/** The tunnel label of a `https://<label>.<zone>` server URL in any hosted
 *  zone (`lib/hostedZones`), lowercased; null for any other host. The same
 *  label in two zones is one box, so the label alone keys it. Matches
 *  push.ts `matchTapServer`. */
export function subdomainOfServerUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return hostedLabelOf(host)?.label ?? null;
}

/** 32-bit FNV-1a over the UTF-16 code units, plus the length. Stable,
 *  cheap; only a change detector, never security. */
export function iconRevFallback(iconUrl: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < iconUrl.length; i++) {
    h ^= iconUrl.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `h${iconUrl.length.toString(36)}-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

/** A data: URL the native side can decode (raster image; not SVG). */
export function isCacheableIcon(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const s = v.trim().toLowerCase();
  return s.startsWith("data:image/") && !s.startsWith("data:image/svg") && s.includes(",");
}

function revFor(key: string, iconUrl: string, iconRev: string | null): string {
  if (iconRev) return iconRev;
  const memo = revMemo.get(key);
  if (memo && memo.url === iconUrl) return memo.rev;
  const rev = iconRevFallback(iconUrl);
  revMemo.set(key, { url: iconUrl, rev });
  return rev;
}

/** One server's `/cli/projects/list` body → cache items. Rows without an
 *  id or a cacheable data: icon are skipped. Pure apart from the hash memo. */
export function avatarItemsFromProjects(subdomain: string, data: unknown): AvatarItem[] {
  const rows = parseCliProjects(data);
  if (!rows) return [];
  const out: AvatarItem[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : typeof r.id === "number" ? String(r.id) : "";
    if (!id || !isCacheableIcon(r.iconUrl)) continue;
    const dataUrl = (r.iconUrl as string).trim();
    const key = avatarKey(subdomain, id);
    out.push({ key, rev: revFor(key, dataUrl, iconRevOf(r.iconRev)), dataUrl });
  }
  return out;
}

function enqueue(items: AvatarItem[]): void {
  let added = false;
  for (const it of items) {
    if (sent.get(it.key) === it.rev) {
      pending.delete(it.key);
      continue;
    }
    pending.set(it.key, it);
    added = true;
  }
  if (added && !timer) {
    timer = setTimeout(() => {
      timer = null;
      void flushAvatarCache();
    }, deps.flushMs);
  }
}

/** Rows whose picture is not a data: URL: an http(s) URL to download, or
 *  nothing (ask `get-icon`). Pure. */
export function missingAvatarSources(
  data: unknown
): { projectId: string; path: string; url: string | null; iconRev: string | null }[] {
  const rows = parseCliProjects(data);
  if (!rows) return [];
  const out: { projectId: string; path: string; url: string | null; iconRev: string | null }[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : typeof r.id === "number" ? String(r.id) : "";
    if (!id || isCacheableIcon(r.iconUrl)) continue;
    const icon = typeof r.iconUrl === "string" ? r.iconUrl.trim() : "";
    const path = typeof r.path === "string" ? r.path.trim() : "";
    if (/^https?:\/\//i.test(icon)) out.push({ projectId: id, path, url: icon, iconRev: iconRevOf(r.iconRev) });
    else if (!icon && path) out.push({ projectId: id, path, url: null, iconRev: null });
  }
  return out;
}

/** After a server's `/cli/projects/list` loaded. Never throws. */
export function queueServerAvatars(serverId: string, projectsData: unknown, now: () => number = Date.now): void {
  try {
    if (disabled || !deps.enabled()) return;
    const sub = subdomainOfServerUrl(deps.serverUrl(serverId));
    if (!sub) return;
    enqueue(avatarItemsFromProjects(sub, projectsData));
    for (const m of missingAvatarSources(projectsData)) {
      if (!m.url) {
        deps.fillIn(serverId, m.projectId, m.path);
        continue;
      }
      const url = m.url;
      const last = downloadedAt.get(url);
      if (last !== undefined && now() - last < AVATAR_DOWNLOAD_EVERY_MS) continue;
      downloadedAt.set(url, now());
      void deps
        .download(url)
        .then((dataUrl) => {
          // The rev follows the URL (or K2's iconRev), not the bytes.
          if (dataUrl) queueAvatar(serverId, m.projectId, dataUrl, m.iconRev ?? iconRevFallback(url));
        })
        .catch(() => {});
    }
  } catch (e) {
    console.warn("[avatars] queue skipped:", e);
  }
}

/** One workspace picture from elsewhere (a `get-icon` fill-in for a row
 *  whose projects/list entry had none). Never throws. */
export function queueAvatar(
  serverId: string,
  projectId: string | null | undefined,
  dataUrl: string | null | undefined,
  iconRev?: string | null
): void {
  try {
    if (disabled || !deps.enabled()) return;
    if (!projectId || !isCacheableIcon(dataUrl)) return;
    const sub = subdomainOfServerUrl(deps.serverUrl(serverId));
    if (!sub) return;
    const url = dataUrl.trim();
    const key = avatarKey(sub, projectId);
    enqueue([{ key, rev: revFor(key, url, iconRevOf(iconRev)), dataUrl: url }]);
  } catch (e) {
    console.warn("[avatars] queue skipped:", e);
  }
}

/** The cache key of a Home chat person's picture (K2 0.46.16 Home chat
 *  pushes: the NSE looks up `<subdomain>|person:<senderExt>`). */
export function personAvatarKey(subdomain: string, ext: string): string {
  return avatarKey(subdomain, `person:${ext.trim()}`);
}

/** A person's picture for the notification cache: a data URL, and its rev
 *  when K2 names one (`pictureRev`, the same value as a Home chat push's
 *  `avatarRev`; else a hash of the picture). */
export type PersonAvatarSource = { ext: string; picture: string | null; pictureRev?: string | null };

/** A server's Home chat people (`/cli/home-chat/people`, or a picture the
 *  app fetched from `/cli/people/picture`): those with a picture go to the
 *  notification cache, for a DM's or a channel's push. The rev is K2's
 *  `pictureRev` when sent, so the native side replaces the cached image
 *  exactly when the picture changes. Pure apart from the hash memo. */
export function personAvatarItems(subdomain: string, people: ReadonlyArray<PersonAvatarSource>): AvatarItem[] {
  const out: AvatarItem[] = [];
  for (const p of people) {
    if (!p.ext.trim() || !isCacheableIcon(p.picture)) continue;
    const dataUrl = p.picture.trim();
    const key = personAvatarKey(subdomain, p.ext);
    const rev = typeof p.pictureRev === "string" && p.pictureRev.trim() ? p.pictureRev.trim() : null;
    out.push({ key, rev: revFor(key, dataUrl, rev), dataUrl });
  }
  return out;
}

/** After a server's Home chat people loaded, or a person's picture was
 *  fetched or read back from the device. Never throws. */
export function queuePersonAvatars(serverId: string, people: ReadonlyArray<PersonAvatarSource>): void {
  try {
    if (disabled || !deps.enabled()) return;
    const sub = subdomainOfServerUrl(deps.serverUrl(serverId));
    if (!sub) return;
    enqueue(personAvatarItems(sub, people));
  } catch (e) {
    console.warn("[avatars] queue skipped:", e);
  }
}

/** The share sheet's key for a conversation's picture: `share|<conversation
 *  id>`, lowercased. The same on every server (no hosted subdomain). */
export function shareAvatarKey(conversationId: string): string {
  return `share|${conversationId.trim()}`.toLowerCase();
}

/** Share sheet pictures (zen/sharePictures.ts), keyed by `shareAvatarKey`.
 *  Raster data URLs only. Never throws. */
export function queueShareAvatars(items: ReadonlyArray<AvatarItem>): void {
  try {
    if (disabled || !deps.enabled()) return;
    enqueue(items.filter((it) => it.key.startsWith("share|") && !!it.rev && isCacheableIcon(it.dataUrl)));
  } catch (e) {
    console.warn("[avatars] queue skipped:", e);
  }
}

/** The rev waiting to go for `key`, or null. */
export function queuedAvatarRev(key: string): string | null {
  return disabled ? null : (pending.get(key)?.rev ?? null);
}

/** The rev the native side took for `key` this session, or null. */
export function takenAvatarRev(key: string): string | null {
  return disabled ? null : (sent.get(key) ?? null);
}

/** Told after each batch the native side took; returns the stop. */
export function onAvatarsTaken(fn: (items: { key: string; rev: string }[]) => void): () => void {
  takenListeners.add(fn);
  return () => {
    takenListeners.delete(fn);
  };
}

/** Send what is queued now (the timer calls this). Concurrent calls share
 *  one run. Never throws. */
export function flushAvatarCache(): Promise<void> {
  if (flushing) return flushing;
  // Nothing to send: no run. (A run that ended without awaiting cleared
  // `flushing` before it was set, and every later flush then returned that
  // finished run: the cache stopped taking pictures for the session.)
  if (!pending.size) return Promise.resolve();
  const run = (async () => {
    try {
      const avail = await deps.availability();
      if (!avail.available || avail.platform !== "ios") {
        disabled = true;
        pending.clear();
        return;
      }
      while (pending.size && !disabled) {
        const batch = [...pending.values()].slice(0, AVATAR_CHUNK);
        for (const it of batch) pending.delete(it.key);
        let res: CacheResult;
        try {
          res = await deps.call(batch);
        } catch (e) {
          // Plugin error: keep them unsent; the next list load re-queues.
          console.warn("[avatars] cache_avatars failed:", e);
          continue;
        }
        if (!res?.available) {
          disabled = true;
          pending.clear();
          if (res?.reason) console.info("[avatars] notification avatars off:", res.reason);
          return;
        }
        // Undecodable items count as taken too: re-sending the same rev
        // would fail the same way.
        for (const it of batch) sent.set(it.key, it.rev);
        const taken = batch.map((it) => ({ key: it.key, rev: it.rev }));
        for (const fn of [...takenListeners]) {
          try {
            fn(taken);
          } catch {
            /* a listener never stops the cache */
          }
        }
      }
    } catch (e) {
      console.warn("[avatars] flush skipped:", e);
    }
  })();
  flushing = run;
  void run.finally(() => {
    if (flushing === run) flushing = null;
  });
  return run;
}

/** Tests only: swap the platform edges and forget all state. */
export function __setAvatarCacheDepsForTests(next: Partial<Deps> | null): void {
  if (timer) clearTimeout(timer);
  timer = null;
  flushing = null;
  disabled = false;
  pending.clear();
  sent.clear();
  revMemo.clear();
  downloadedAt.clear();
  takenListeners.clear();
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

/** Tests only: what is waiting for the next flush. */
export function __pendingAvatarKeysForTests(): string[] {
  return [...pending.keys()];
}
