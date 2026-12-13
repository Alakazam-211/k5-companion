// Agent and group pictures on the device, per server, so a relaunch paints
// every avatar without asking any server again.
//
// One row per (server, workspace) and per (server, group) in IndexedDB
// (`k2-agent-pictures`), read back once per launch (`loadAgentPictures`,
// from main.tsx); memory only when IndexedDB is missing or fails. At most
// AGENT_PICTURE_MAX rows, oldest first out. A removed or re-keyed server
// drops its rows.
//
// Sources, each with one "need bytes?" rule and one request:
//   - List rows (`/cli/projects/list`, `notePictures`):
//       inline data URL → stored under `iconRev` (else a hash of it);
//       http(s) URL     → downloaded once and stored as a data URL; again
//                         only when the URL or `iconRev` changes, or after
//                         PICTURE_REFRESH_MS when the row has no `iconRev`;
//       by rev (`project-icons-rev-v1`, `?icons=rev`: `iconRev`, no
//                         `iconUrl`) → `get-icon` only when the stored rev
//                         differs, with `If-None-Match` (304 keeps it);
//       no picture      → a stored list picture is dropped.
//   - `get-icon` (`ensureProjectPicture`, rows with no `iconUrl`): not
//     asked while a stored row is under PICTURE_REFRESH_MS old (or its rev
//     matches the list's); PICTURE_RETRY_MS after a failure.
//   - Group icons (`ensureGroupPicture`): as `get-icon`, with the group
//     row's `iconRev` on a by-rev server; `groups-changed` drops them
//     (`dropGroupPictures`) and they are fetched again.
// Workspace pictures also go to the notification avatar cache.
//
// Profile colours ride along (a second object store, `colors`): each list
// read (workspaces and groups, `notePictures` / `noteGroupColors`) stores
// the colour it lists and drops a cleared one, so a row whose server has
// not answered yet still shows its real colour.
//
// Every picture is kept at most PICTURE_STORE_PX on its short side
// (pictureShrink.ts), made smaller once before it is kept; rows kept before
// that are made smaller once, a while after launch (`shrinkStoredPictures`).
// An inline list picture is drawn from its smaller copy (`small`).
//
// Never blocks a paint and never throws into a list: a store failure only
// means a picture is asked for again.

import { isTauri } from "@tauri-apps/api/core";
import { getProjectIcon } from "../api/client";
import { fetchProjectGroupIcon, type GroupIconResult } from "../api/projectGroups";
import type { PictureAnswer } from "../api/pictureRequest";
import { projectIconsByRev, scopeFor } from "../api/scope";
import { downloadIcon, iconRevFallback, queueAvatar } from "../lib/avatarCache";
import { onServerForget } from "../stores/servers";
import { iconRevOf, parseCliProjects } from "./agentRow";
import {
  groupPictureKey,
  pictureRef,
  projectPictureKey,
  srcIndexOf,
  useAgentPictures,
  type AgentColor,
  type AgentPicture,
} from "./agentPictureStore";
import { workspaceColorOf, workspaceIconOf } from "./workspaceSwatch";
import { PICTURE_STORE_PX, shrinkPicture } from "./pictureShrink";

/** No `iconRev` to compare: a stored picture is asked again after this. */
export const PICTURE_REFRESH_MS = 24 * 60 * 60 * 1000;
/** A failed fetch waits this long before it is asked again. */
export const PICTURE_RETRY_MS = 60_000;
/** Rows kept on the device (oldest go first). */
export const AGENT_PICTURE_MAX = 400;
/** Larger data URLs (after shrinking) are shown but not stored. */
export const PICTURE_MAX_CHARS = 3_000_000;
/** Profile colours kept on the device (oldest change goes first). */
export const AGENT_COLOR_MAX = 1000;

// ─── The device store ───

export interface AgentPictureBackend {
  readonly kind: "indexeddb" | "memory";
  loadAll(): Promise<AgentPicture[]>;
  put(row: AgentPicture): Promise<void>;
  delete(keys: string[]): Promise<void>;
  loadColors(): Promise<AgentColor[]>;
  putColors(rows: AgentColor[]): Promise<void>;
  deleteColors(keys: string[]): Promise<void>;
}

export function memoryPictureBackend(): AgentPictureBackend {
  const rows = new Map<string, AgentPicture>();
  const colors = new Map<string, AgentColor>();
  return {
    kind: "memory",
    loadAll: async () => [...rows.values()],
    put: async (row) => {
      rows.set(row.key, row);
    },
    delete: async (keys) => {
      for (const k of keys) rows.delete(k);
    },
    loadColors: async () => [...colors.values()],
    putColors: async (list) => {
      for (const r of list) colors.set(r.key, r);
    },
    deleteColors: async (keys) => {
      for (const k of keys) colors.delete(k);
    },
  };
}

const DB_NAME = "k2-agent-pictures";
const STORE = "pictures";
const COLORS = "colors";
/** 2 adds `colors`; the pictures store is kept across the upgrade. */
const DB_VERSION = 2;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB request failed"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
  });
}

/** IndexedDB, or null when this WebView has none. */
export function indexedDbPictureBackend(
  factory: IDBFactory | undefined = globalThis.indexedDB
): AgentPictureBackend | null {
  if (!factory) return null;
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () =>
    (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      let r: IDBOpenDBRequest;
      try {
        r = factory.open(DB_NAME, DB_VERSION);
      } catch (e) {
        reject(e);
        return;
      }
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: "key" });
        if (!d.objectStoreNames.contains(COLORS)) d.createObjectStore(COLORS, { keyPath: "key" });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("IndexedDB open failed"));
      r.onblocked = () => reject(new Error("IndexedDB open blocked"));
    }));
  return {
    kind: "indexeddb",
    async loadAll() {
      const d = await db();
      return (await req(d.transaction(STORE, "readonly").objectStore(STORE).getAll())) as AgentPicture[];
    },
    async put(row) {
      const d = await db();
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(row);
      await done(tx);
    },
    async delete(keys) {
      if (!keys.length) return;
      const d = await db();
      const tx = d.transaction(STORE, "readwrite");
      for (const k of keys) tx.objectStore(STORE).delete(k);
      await done(tx);
    },
    async loadColors() {
      const d = await db();
      return (await req(d.transaction(COLORS, "readonly").objectStore(COLORS).getAll())) as AgentColor[];
    },
    async putColors(list) {
      if (!list.length) return;
      const d = await db();
      const tx = d.transaction(COLORS, "readwrite");
      for (const r of list) tx.objectStore(COLORS).put(r);
      await done(tx);
    },
    async deleteColors(keys) {
      if (!keys.length) return;
      const d = await db();
      const tx = d.transaction(COLORS, "readwrite");
      for (const k of keys) tx.objectStore(COLORS).delete(k);
      await done(tx);
    },
  };
}

/** `primary`, switching to memory for good at its first failure. */
export function withPictureMemoryFallback(primary: AgentPictureBackend | null): AgentPictureBackend {
  const mem = memoryPictureBackend();
  if (!primary) return mem;
  let broken = false;
  const run = async <T>(op: (b: AgentPictureBackend) => Promise<T>): Promise<T> => {
    if (!broken) {
      try {
        return await op(primary);
      } catch (e) {
        broken = true;
        console.warn("[agent-pictures] IndexedDB failed; memory only from here", e);
      }
    }
    return op(mem);
  };
  return {
    get kind() {
      return broken ? "memory" : primary.kind;
    },
    loadAll: () => run((b) => b.loadAll()),
    put: (row) => run((b) => b.put(row)),
    delete: (keys) => run((b) => b.delete(keys)),
    loadColors: () => run((b) => b.loadColors()),
    putColors: (rows) => run((b) => b.putColors(rows)),
    deleteColors: (keys) => run((b) => b.deleteColors(keys)),
  };
}

// ─── State ───

type Deps = {
  backend: AgentPictureBackend;
  now: () => number;
  /** An http(s) picture → a raster data URL, or null. */
  download: (url: string) => Promise<string | null>;
  /** Is `serverId` a by-rev server (`project-icons-rev-v1`)? */
  byRev: (serverId: string) => boolean;
  /** To the notification avatar cache. */
  toNse: (serverId: string, projectId: string, url: string, rev: string) => void;
  /** A picture at most PICTURE_STORE_PX on its short side (the same string
   *  when it already is); null when it can't be done here. */
  shrink: (dataUrl: string) => Promise<string | null>;
  /** Runs the one-time shrink of rows kept before it, off the launch. */
  later: (run: () => void) => void;
};

/** After launch, before rows kept unshrunk are made smaller (ms). */
const SHRINK_STORED_DELAY_MS = 4_000;
/** Between two of them (ms), so a scroll in progress keeps its frames. */
const SHRINK_STORED_GAP_MS = 60;

const defaultDeps = (): Deps => ({
  backend: withPictureMemoryFallback(indexedDbPictureBackend()),
  now: Date.now,
  // Tauri HTTP only (outside the app shell, <img> loads the URL itself).
  download: async (url) => {
    try {
      if (!isTauri()) return null;
    } catch {
      return null;
    }
    return downloadIcon(url);
  },
  byRev: (serverId) => {
    try {
      return projectIconsByRev(scopeFor(serverId));
    } catch {
      return false;
    }
  },
  toNse: (serverId, projectId, url, rev) => queueAvatar(serverId, projectId, url, rev),
  shrink: (dataUrl) => shrinkPicture(dataUrl),
  later: (run) => {
    setTimeout(run, SHRINK_STORED_DELAY_MS);
  },
});

let deps: Deps = defaultDeps();
let hydrated: Promise<void> | null = null;
/** key → when its fetch last failed. */
const failedAt = new Map<string, number>();
/** key (or `key\nurl` for a download) being fetched now. */
const inflight = new Set<string>();
/** By-rev list rows: key → `iconRev`; null = the list says no picture. */
const listRevs = new Map<string, string | null>();
/** key → the colour row behind `colors` (its server and age, for forgets
 *  and eviction). */
const colorRows = new Map<string, AgentColor>();
/** serverId → bumped on forget: an answer that started before is dropped. */
const epochs = new Map<string, number>();
const running = new Set<Promise<unknown>>();
/** key → bumped by each keep and drop: a keep still shrinking when a newer
 *  one (or a drop) comes is dropped. */
const keepSeq = new Map<string, number>();
/** key → the inline list picture being shrunk and kept now. */
const pendingInline = new Map<string, string>();
/** key → the inline picture last hashed for it (`orig` checks). */
const origMemo = new Map<string, { src: string; fp: string }>();
/** key → the inline picture its `small` entry is for. */
const smallOf = new Map<string, string>();
let shrinkingStored: Promise<void> | null = null;

function track<T>(p: Promise<T>): Promise<T> {
  running.add(p);
  void p.finally(() => running.delete(p)).catch(() => {});
  return p;
}

function isImageDataUrl(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("data:image/");
}

function validRow(r: unknown): r is AgentPicture {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return (
    typeof o.key === "string" &&
    typeof o.serverId === "string" &&
    (o.kind === "project" || o.kind === "group") &&
    typeof o.id === "string" &&
    typeof o.rev === "string" &&
    typeof o.src === "string" &&
    (o.url === null || isImageDataUrl(o.url)) &&
    typeof o.fetchedAt === "number"
  );
}

function validColor(r: unknown): r is AgentColor {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return (
    typeof o.key === "string" &&
    typeof o.serverId === "string" &&
    (o.kind === "project" || o.kind === "group") &&
    typeof o.id === "string" &&
    !!workspaceColorOf(o.color) &&
    typeof o.at === "number"
  );
}

function setPics(update: (pics: Record<string, AgentPicture>) => Record<string, AgentPicture> | null): void {
  useAgentPictures.setState((s) => {
    const pics = update(s.pics);
    return pics ? { pics, bySrc: srcIndexOf(pics) } : s;
  });
}

/** Read the device's pictures back, once per launch (memory wins). Safe to
 *  call often; never throws. */
export function loadAgentPictures(): Promise<void> {
  return (hydrated ??= track(
    (async () => {
      let saved: unknown[] = [];
      let savedColors: unknown[] = [];
      try {
        saved = await deps.backend.loadAll();
      } catch {
        saved = [];
      }
      try {
        savedColors = await deps.backend.loadColors();
      } catch {
        savedColors = [];
      }
      const colors = savedColors.filter(validColor).filter((c) => !colorRows.has(c.key));
      if (colors.length) {
        for (const c of colors) colorRows.set(c.key, c);
        useAgentPictures.setState((s) => {
          const next = { ...s.colors };
          for (const c of colors) if (!(c.key in next)) next[c.key] = c.color;
          return { colors: next };
        });
      }
      const fresh = saved.filter(validRow);
      if (!fresh.length) return;
      setPics((pics) => {
        const next = { ...pics };
        for (const r of fresh) if (!next[r.key]) next[r.key] = r;
        return next;
      });
      for (const r of fresh) {
        // Keeps the notification extension's copy (same rev: skipped there).
        if (r.kind === "project" && r.url) deps.toNse(r.serverId, r.id, r.url, r.rev);
      }
      if (fresh.some((r) => r.url && r.px !== PICTURE_STORE_PX)) deps.later(() => void shrinkStoredPictures());
    })()
  ));
}

export function storedPicture(key: string): AgentPicture | null {
  return useAgentPictures.getState().pics[key] ?? null;
}

function epochOf(serverId: string): number {
  return epochs.get(serverId) ?? 0;
}

function bumpKeep(key: string): number {
  const n = (keepSeq.get(key) ?? 0) + 1;
  keepSeq.set(key, n);
  return n;
}

/** `row` with its picture at most PICTURE_STORE_PX on its short side,
 *  marked checked (`px`); the same row when it already was, or when the
 *  picture can't be decoded here (checked again next time). */
async function shrinkRow(row: AgentPicture): Promise<AgentPicture> {
  if (!row.url || row.px === PICTURE_STORE_PX) return row;
  let url: string | null;
  try {
    url = await deps.shrink(row.url);
  } catch {
    url = null;
  }
  if (!url || !isImageDataUrl(url)) return row;
  if (url === row.url) return { ...row, px: PICTURE_STORE_PX };
  // An unchecked row's url is the server's own picture.
  return { ...row, url, px: PICTURE_STORE_PX, orig: iconRevFallback(row.url) };
}

/** Shrink, then keep `row`. Resolves with what was kept (null: dropped,
 *  superseded, or too large to store). */
async function keepPicture(row: AgentPicture): Promise<AgentPicture | null> {
  const seq = bumpKeep(row.key);
  const epoch = epochOf(row.serverId);
  const kept = await shrinkRow(row);
  if (keepSeq.get(row.key) !== seq || epochOf(row.serverId) !== epoch) return null;
  if (kept.url && kept.url.length > PICTURE_MAX_CHARS) return null;
  putPicture(kept);
  return kept;
}

function putPicture(row: AgentPicture): void {
  setPics((pics) => ({ ...pics, [row.key]: row }));
  void deps.backend.put(row).catch(() => {});
  if (row.kind === "project" && row.url) deps.toNse(row.serverId, row.id, row.url, row.rev);
  const all = Object.values(useAgentPictures.getState().pics);
  if (all.length > AGENT_PICTURE_MAX) {
    const oldest = all.sort((a, b) => a.fetchedAt - b.fetchedAt).slice(0, all.length - AGENT_PICTURE_MAX);
    dropPictures(oldest.map((r) => r.key));
  }
}

function dropPictures(keys: string[]): void {
  for (const k of keys) {
    // A keep still shrinking for it is dropped too.
    if (keepSeq.has(k)) bumpKeep(k);
    origMemo.delete(k);
    noteSmall(k, null, null);
  }
  const pics = useAgentPictures.getState().pics;
  const gone = keys.filter((k) => k in pics);
  if (!gone.length) return;
  setPics((cur) => {
    const next = { ...cur };
    for (const k of gone) delete next[k];
    return next;
  });
  void deps.backend.delete(gone).catch(() => {});
}

/** `key`'s inline list picture `inline` is drawn from `url` (null: from
 *  nothing; its old entry goes). */
function noteSmall(key: string, inline: string | null, url: string | null): void {
  const old = smallOf.get(key);
  const cur = useAgentPictures.getState().small;
  if (inline && url && inline !== url) {
    if (old === inline && cur.get(inline) === url) return;
    const next = new Map(cur);
    if (old !== undefined) next.delete(old);
    next.set(inline, url);
    smallOf.set(key, inline);
    useAgentPictures.setState({ small: next });
  } else if (old !== undefined) {
    smallOf.delete(key);
    const next = new Map(cur);
    next.delete(old);
    useAgentPictures.setState({ small: next });
  }
}

/** Is `icon` (a list row's inline picture) the one `stored` holds, as it is
 *  or as its smaller copy? */
function sameInline(key: string, stored: AgentPicture, icon: string): boolean {
  if (!stored.url) return false;
  if (stored.url === icon) return true;
  if (!stored.orig) return false;
  const m = origMemo.get(key);
  if (m && m.src === icon) return m.fp === stored.orig;
  const fp = iconRevFallback(icon);
  origMemo.set(key, { src: icon, fp });
  return fp === stored.orig;
}

/** Rows kept before pictures were shrunk: each made smaller once, one at a
 *  time with a gap between, after launch. A row that changed meanwhile is
 *  left to its own keep. Never throws. */
export function shrinkStoredPictures(gapMs: number = SHRINK_STORED_GAP_MS): Promise<void> {
  if (shrinkingStored) return shrinkingStored;
  // Assigned before the body's first await returns, so `finally` sees it.
  let run: Promise<void> | undefined = undefined;
  run = (async () => {
    await Promise.resolve();
    try {
      const todo = Object.values(useAgentPictures.getState().pics).filter((r) => r.url && r.px !== PICTURE_STORE_PX);
      for (const before of todo) {
        if (storedPicture(before.key) !== before) continue;
        const after = await shrinkRow(before);
        if (after === before || storedPicture(before.key) !== before) continue;
        setPics((pics) => ({ ...pics, [after.key]: after }));
        void deps.backend.put(after).catch(() => {});
        // An inline row's list may already have been read this launch.
        if (after.src === "inline" && before.url && after.url !== before.url) noteSmall(after.key, before.url, after.url);
        if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
    } catch {
      /* the rest are tried next launch */
    } finally {
      if (shrinkingStored === run) shrinkingStored = null;
    }
  })();
  shrinkingStored = run;
  return track(run);
}

type ColorNote = { kind: AgentColor["kind"]; id: string; color: string | null };

/** Store the colours a list read gave (a cleared one goes). Call after the
 *  read-back. */
function applyColors(serverId: string, notes: ColorNote[]): void {
  const cur = useAgentPictures.getState().colors;
  const put: AgentColor[] = [];
  const gone: string[] = [];
  const at = deps.now();
  for (const n of notes) {
    const key = n.kind === "group" ? groupPictureKey(serverId, n.id) : projectPictureKey(serverId, n.id);
    if (n.color) {
      if (cur[key] === n.color) continue;
      put.push({ key, serverId, kind: n.kind, id: n.id, color: n.color, at });
    } else if (key in cur) {
      gone.push(key);
    }
  }
  for (const r of put) colorRows.set(r.key, r);
  for (const k of gone) colorRows.delete(k);
  if (colorRows.size > AGENT_COLOR_MAX) {
    const oldest = [...colorRows.values()].sort((a, b) => a.at - b.at).slice(0, colorRows.size - AGENT_COLOR_MAX);
    for (const r of oldest) {
      colorRows.delete(r.key);
      gone.push(r.key);
    }
  }
  if (!put.length && !gone.length) return;
  const kept = put.filter((r) => colorRows.has(r.key));
  useAgentPictures.setState((s) => {
    const colors = { ...s.colors };
    for (const r of kept) colors[r.key] = r.color;
    for (const k of gone) delete colors[k];
    return { colors };
  });
  if (kept.length) void deps.backend.putColors(kept).catch(() => {});
  if (gone.length) void deps.backend.deleteColors(gone).catch(() => {});
}

function dropColors(keys: string[]): void {
  const cur = useAgentPictures.getState().colors;
  const gone = [...new Set(keys)].filter((k) => k in cur || colorRows.has(k));
  if (!gone.length) return;
  for (const k of gone) colorRows.delete(k);
  useAgentPictures.setState((s) => {
    const colors = { ...s.colors };
    for (const k of gone) delete colors[k];
    return { colors };
  });
  void deps.backend.deleteColors(gone).catch(() => {});
}

/** A server's group list (`/cli/project-group/list`) was read: keep each
 *  group's colour (a cleared one goes). Never throws. */
export function noteGroupColors(serverId: string, groups: unknown): Promise<void> {
  if (!serverId || !Array.isArray(groups)) return Promise.resolve();
  const notes: ColorNote[] = [];
  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const o = g as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    if (id) notes.push({ kind: "group", id, color: workspaceColorOf(o.color) });
  }
  if (!notes.length) return Promise.resolve();
  const epoch = epochOf(serverId);
  return track(
    loadAgentPictures().then(() => {
      if (epochOf(serverId) === epoch) applyColors(serverId, notes);
    })
  ).catch(() => {});
}

function backedOff(key: string, t: number): boolean {
  const f = failedAt.get(key);
  return f !== undefined && t - f < PICTURE_RETRY_MS;
}

// ─── "Need bytes?" (one rule per source) ───

/** A list row's http(s) picture: download it? */
export function needListDownload(
  stored: AgentPicture | null,
  url: string,
  rev: string,
  hasRev: boolean,
  now: number
): boolean {
  if (!stored || !stored.url || stored.src !== url || stored.rev !== rev) return true;
  return !hasRev && now - stored.fetchedAt >= PICTURE_REFRESH_MS;
}

/** `get-icon` or a group icon: ask? `listRev` is the list's rev on a
 *  by-rev server (exact), else unknown (refresh by age). */
export function needPictureFetch(stored: AgentPicture | null, listRev: string | null | undefined, now: number): boolean {
  if (!stored) return true;
  if (listRev) return stored.rev !== listRev;
  return now - stored.fetchedAt >= PICTURE_REFRESH_MS;
}

/** `If-None-Match` for a fetch: the stored rev, only on a by-rev server
 *  and only when there is a picture to keep. */
function conditionalRev(serverId: string, stored: AgentPicture | null): string | null {
  if (!stored || !stored.url || !stored.rev) return null;
  return deps.byRev(serverId) ? stored.rev : null;
}

// ─── List rows (`/cli/projects/list`) ───

type ListRow = { id: string; path: string; iconUrl: string | null; iconRev: string | null; color: string | null };

function listRowsOf(data: unknown): ListRow[] {
  const rows = parseCliProjects(data);
  if (!rows) return [];
  const out: ListRow[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : typeof r.id === "number" ? String(r.id) : "";
    if (!id) continue;
    out.push({
      id,
      path: typeof r.path === "string" ? r.path.trim() : "",
      iconUrl: workspaceIconOf(r.iconUrl),
      iconRev: iconRevOf(r.iconRev),
      color: workspaceColorOf(r.color),
    });
  }
  return out;
}

async function downloadListPicture(serverId: string, row: ListRow, url: string, rev: string): Promise<void> {
  const key = projectPictureKey(serverId, row.id);
  const ask = `${key}\n${url}`;
  if (inflight.has(ask) || backedOff(ask, deps.now())) return;
  inflight.add(ask);
  const epoch = epochOf(serverId);
  try {
    const dataUrl = await deps.download(url);
    if (epochOf(serverId) !== epoch) return;
    if (!dataUrl || !isImageDataUrl(dataUrl)) {
      failedAt.set(ask, deps.now());
      return;
    }
    failedAt.delete(ask);
    await keepPicture({ key, serverId, kind: "project", id: row.id, rev, src: url, url: dataUrl, fetchedAt: deps.now() });
  } catch {
    failedAt.set(ask, deps.now());
  } finally {
    inflight.delete(ask);
  }
}

/** A server's `/cli/projects/list` rows were read: store what changed and
 *  fetch what is due. Resolves when the fetches it started settle. */
export function notePictures(serverId: string, data: unknown, byRev: boolean = deps.byRev(serverId)): Promise<void> {
  let rows: ListRow[];
  try {
    rows = serverId ? listRowsOf(data) : [];
  } catch {
    rows = [];
  }
  if (!rows.length) return Promise.resolve();
  // At once, before any later ask for the same rows looks.
  if (byRev) {
    for (const r of rows) if (!r.iconUrl) listRevs.set(projectPictureKey(serverId, r.id), r.iconRev);
  }
  const epoch = epochOf(serverId);
  return track(
    loadAgentPictures().then(async () => {
      if (epochOf(serverId) !== epoch) return;
      // Colours first: a field of its own (by-rev rows carry it too).
      try {
        applyColors(
          serverId,
          rows.map((r) => ({ kind: "project" as const, id: r.id, color: r.color }))
        );
      } catch {
        /* colours never break the pictures */
      }
      const work: Promise<void>[] = [];
      const now = deps.now();
      for (const r of rows) {
        try {
          const key = projectPictureKey(serverId, r.id);
          const stored = storedPicture(key);
          const icon = r.iconUrl;
          if (icon && icon.startsWith("data:image/")) {
            const same = !!stored && sameInline(key, stored, icon);
            const rev = r.iconRev ?? (same && stored ? stored.rev : iconRevFallback(icon));
            if (stored && same && stored.rev === rev) {
              if (stored.url) noteSmall(key, icon, stored.url);
              continue;
            }
            // Already being shrunk and kept (a list read again meanwhile).
            if (pendingInline.get(key) === icon) continue;
            pendingInline.set(key, icon);
            work.push(
              keepPicture({ key, serverId, kind: "project", id: r.id, rev, src: "inline", url: icon, fetchedAt: now })
                .then((kept) => {
                  if (kept?.url) noteSmall(key, icon, kept.url);
                })
                .finally(() => {
                  if (pendingInline.get(key) === icon) pendingInline.delete(key);
                })
            );
          } else if (icon) {
            const rev = r.iconRev ?? iconRevFallback(icon);
            if (needListDownload(stored, icon, rev, !!r.iconRev, now)) work.push(downloadListPicture(serverId, r, icon, rev));
          } else if (byRev) {
            if (!r.iconRev) dropPictures([key]);
            else if (needPictureFetch(stored, r.iconRev, now)) work.push(ensureProjectPicture(serverId, r.id, r.path));
          } else if (stored && stored.src !== "get-icon") {
            // The list's picture was removed (a `get-icon` one keeps its
            // own schedule).
            dropPictures([key]);
          }
        } catch {
          /* one row's picture; never the list */
        }
      }
      await Promise.all(work);
    })
  ).catch(() => {});
}

/** By-rev rows carry `iconRev` and no `iconUrl`: point them at the stored
 *  picture (`k2-picture:<key>`), so every avatar reads it like any other
 *  `iconUrl`. Other rows and other answers are returned as they are. */
export function withPictureRefs(serverId: string, data: unknown): unknown {
  const patchRows = (list: unknown[]): unknown[] => {
    let changed = false;
    const out = list.map((raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const r = raw as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id.trim() : typeof r.id === "number" ? String(r.id) : "";
      if (!id || workspaceIconOf(r.iconUrl) || !iconRevOf(r.iconRev)) return raw;
      changed = true;
      return { ...r, iconUrl: pictureRef(projectPictureKey(serverId, id)) };
    });
    return changed ? out : list;
  };
  if (Array.isArray(data)) return patchRows(data);
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["projects", "rows", "data"]) {
      if (Array.isArray(o[k])) {
        const next = patchRows(o[k] as unknown[]);
        return next === o[k] ? data : { ...o, [k]: next };
      }
    }
  }
  return data;
}

/** After a server's `/cli/projects/list` read, before its rows are built:
 *  notes its pictures (fetching what is due) and, on a by-rev server,
 *  points rows at their stored pictures. Never throws. */
export function listPictures<T extends { ok: boolean; data?: unknown }>(serverId: string, r: T): T {
  try {
    if (!r.ok || !serverId) return r;
    const byRev = deps.byRev(serverId);
    void notePictures(serverId, r.data, byRev);
    return byRev ? { ...r, data: withPictureRefs(serverId, r.data) } : r;
  } catch {
    return r;
  }
}

/** A picture this phone just set on a workspace, under the rev the server
 *  now lists for it: shown at once, nothing fetched. */
export function adoptProjectPicture(serverId: string, projectId: string, rev: string | null, dataUrl: string): void {
  if (!serverId || !projectId || !rev || !isImageDataUrl(dataUrl)) return;
  void track(
    loadAgentPictures().then(() => {
      const key = projectPictureKey(serverId, projectId);
      return keepPicture({ key, serverId, kind: "project", id: projectId, rev, src: "inline", url: dataUrl, fetchedAt: deps.now() });
    })
  ).catch(() => {});
}

// ─── `get-icon` ───

/** Ask `serverId` for a workspace's picture when due (`get-icon`). Never
 *  throws. */
export async function ensureProjectPicture(
  serverId: string,
  projectId: string | null,
  path: string | null | undefined,
  now: () => number = deps.now
): Promise<void> {
  if (!serverId || !projectId || !path) return;
  await loadAgentPictures();
  const key = projectPictureKey(serverId, projectId);
  const listRev = listRevs.get(key);
  if (listRev === null) return; // a by-rev list says there is none
  const stored = storedPicture(key);
  const t = now();
  if (!needPictureFetch(stored, listRev, t) || backedOff(key, t) || inflight.has(key)) return;
  inflight.add(key);
  const epoch = epochOf(serverId);
  try {
    const scope = scopeFor(serverId);
    const ifNoneMatch = conditionalRev(serverId, stored);
    const r: PictureAnswer = ifNoneMatch
      ? await getProjectIcon(scope, path, projectId, ifNoneMatch)
      : await getProjectIcon(scope, path, projectId);
    if (epochOf(serverId) !== epoch) return;
    if (!r.ok || (r.notModified && !stored)) {
      failedAt.set(key, now());
      return;
    }
    failedAt.delete(key);
    if (r.notModified && stored) {
      await keepPicture({ ...stored, rev: listRev ?? r.etag ?? stored.rev, fetchedAt: now() });
      return;
    }
    const d = r.data;
    const dataUrl = d && d.found === true && isImageDataUrl(d.dataUrl) ? d.dataUrl : null;
    const rev = r.etag ?? listRev ?? (dataUrl ? iconRevFallback(dataUrl) : "");
    await keepPicture({ key, serverId, kind: "project", id: projectId, rev, src: "get-icon", url: dataUrl, fetchedAt: now() });
  } catch {
    failedAt.set(key, now());
  } finally {
    inflight.delete(key);
  }
}

// ─── Group icons (`/cli/project-group/icon`) ───

/** A group's picture: `show` gets the stored one at once (when there is
 *  one) and the fetched one when it lands. `groupRev`: the group row's
 *  `iconRev` on a by-rev server (null: no picture), undefined when not
 *  known. A failure with nothing stored shows "no picture" (never asked
 *  again this session, as before). Never throws. */
export async function ensureGroupPicture(
  serverId: string,
  groupId: string,
  groupRev: string | null | undefined,
  show: (entry: GroupIconResult) => void,
  now: () => number = deps.now
): Promise<void> {
  if (!serverId || !groupId) return;
  await loadAgentPictures();
  const key = groupPictureKey(serverId, groupId);
  if (groupRev === null) {
    dropPictures([key]);
    show({ found: false, dataUrl: null });
    return;
  }
  const stored = storedPicture(key);
  if (stored) show({ found: !!stored.url, dataUrl: stored.url });
  const t = now();
  if (!needPictureFetch(stored, groupRev, t)) return;
  if (backedOff(key, t) || inflight.has(key)) {
    if (!stored) show({ found: false, dataUrl: null });
    return;
  }
  inflight.add(key);
  const epoch = epochOf(serverId);
  try {
    const scope = scopeFor(serverId);
    const ifNoneMatch = conditionalRev(serverId, stored);
    const r = ifNoneMatch
      ? await fetchProjectGroupIcon(scope, groupId, ifNoneMatch)
      : await fetchProjectGroupIcon(scope, groupId);
    if (epochOf(serverId) !== epoch) return;
    if (!r.ok || (r.notModified && !stored) || (!r.notModified && !r.data)) {
      failedAt.set(key, now());
      if (!stored) show({ found: false, dataUrl: null });
      return;
    }
    failedAt.delete(key);
    if (r.notModified && stored) {
      await keepPicture({ ...stored, rev: groupRev ?? r.etag ?? stored.rev, fetchedAt: now() });
      return;
    }
    const dataUrl = r.data?.found && isImageDataUrl(r.data.dataUrl) ? r.data.dataUrl : null;
    const rev = r.etag ?? groupRev ?? (dataUrl ? iconRevFallback(dataUrl) : "");
    const kept = await keepPicture({ key, serverId, kind: "group", id: groupId, rev, src: "group", url: dataUrl, fetchedAt: now() });
    show({ found: !!dataUrl, dataUrl: kept?.url ?? dataUrl });
  } catch {
    failedAt.set(key, now());
    if (!stored) show({ found: false, dataUrl: null });
  } finally {
    inflight.delete(key);
  }
}

/** `project-group:groups-changed`: that group's stored picture (or, with
 *  no group named, every group picture of `serverId`, or of every server
 *  when that is unknown) goes, so it is fetched fresh. */
export function dropGroupPictures(groupId?: string | null, serverId?: string | null): void {
  const pics = useAgentPictures.getState().pics;
  const keys = Object.values(pics)
    .filter((p) => p.kind === "group" && (!groupId || p.id === groupId) && (!serverId || p.serverId === serverId))
    .map((p) => p.key);
  dropPictures(keys);
  for (const k of keys) failedAt.delete(k);
}

// ─── Servers ───

function forgetServer(serverId: string): void {
  epochs.set(serverId, epochOf(serverId) + 1);
  const prefix = `${serverId}|`;
  for (const k of [...listRevs.keys()]) if (k.startsWith(prefix)) listRevs.delete(k);
  for (const k of [...failedAt.keys()]) if (k.startsWith(prefix)) failedAt.delete(k);
  const run = () => {
    dropPictures(
      Object.values(useAgentPictures.getState().pics)
        .filter((p) => p.serverId === serverId)
        .map((p) => p.key)
    );
    dropColors([
      ...[...colorRows.values()].filter((c) => c.serverId === serverId).map((c) => c.key),
      ...Object.keys(useAgentPictures.getState().colors).filter((k) => k.startsWith(prefix)),
    ]);
  };
  run();
  // Rows still being read back from the device go too.
  void loadAgentPictures().then(run);
}

onServerForget((id) => forgetServer(id));

// ─── Tests ───

/** Tests only: wait for every read-back and fetch started so far. */
export async function __settleAgentPicturesForTests(): Promise<void> {
  while (running.size) await Promise.all([...running].map((p) => p.catch(() => {})));
}

/** Tests only: swap the edges (a fresh memory store by default) and
 *  forget all state. */
export function __resetAgentPicturesForTests(next?: Partial<Deps> | null): void {
  hydrated = null;
  failedAt.clear();
  inflight.clear();
  listRevs.clear();
  epochs.clear();
  running.clear();
  colorRows.clear();
  keepSeq.clear();
  pendingInline.clear();
  origMemo.clear();
  smallOf.clear();
  shrinkingStored = null;
  useAgentPictures.setState({ pics: {}, bySrc: {}, colors: {}, small: new Map() });
  // The one-time shrink of stored rows runs only when a test calls it.
  deps = { ...defaultDeps(), backend: memoryPictureBackend(), later: () => {}, ...(next ?? {}) };
}

/** Tests only: forget a server as `onServerForget` would. */
export const __forgetServerPicturesForTests = forgetServer;
