import {
  iconRevFallback,
  isCacheableIcon,
  onAvatarsTaken,
  queueShareAvatars,
  queuedAvatarRev,
  shareAvatarKey,
  takenAvatarRev,
  type AvatarItem,
} from "../lib/avatarCache";
import { redonateWithPicture, shareConversationId, type ShareAgentSource, type ShareDmSource } from "../lib/shareTargets";
import { projectPictureKey, shownIcon, useAgentPictures } from "./agentPictureStore";
import { pictureKey, usePersonPictures } from "./homeChat/personPictures";

// The share sheet's pictures: the ones the app draws, put in the avatar
// cache (lib/avatarCache.ts) under `share|<conversation id>`, so the Share
// extension and the share sheet's suggestions show them on any server.
//
//   - an agent: its workspace picture (the agent picture store: what the
//     row's `iconUrl` draws, else the stored picture for its workspace);
//   - a DM: the other person's picture (personPictures), when the people
//     list says they have one;
//   - a channel: initials.
//
// UIImage can't read SVG, so an SVG picture is drawn on a canvas here and
// sent as a PNG (once per picture rev per launch; a failure is skipped).
// When a picture lands natively, a conversation the person sent to is
// donated again with it (lib/shareTargets `redonateWithPicture`).

/** Side of an SVG picture drawn as PNG. */
export const SHARE_PICTURE_SIDE = 256;
/** An SVG that hasn't drawn by then is skipped. */
export const SHARE_RASTER_TIMEOUT_MS = 5_000;

export type SharePictureSource = { id: string; rev: string; url: string };

function isImageDataUrl(v: unknown): v is string {
  return typeof v === "string" && /^data:image\//i.test(v.trim()) && v.includes(",");
}

function isSvgDataUrl(v: string): boolean {
  return /^data:image\/svg/i.test(v.trim());
}

/** An agent's picture as its avatar draws it, with a rev. */
function agentPicture(a: ShareAgentSource): { url: string; rev: string } | null {
  const state = useAgentPictures.getState();
  const row = a.projectId ? state.pics[projectPictureKey(a.serverId, a.projectId)] : undefined;
  const shown = shownIcon(state, a.iconUrl);
  if (isImageDataUrl(shown)) {
    return { url: shown, rev: row && row.url === shown && row.rev ? row.rev : iconRevFallback(shown) };
  }
  if (row && isImageDataUrl(row.url)) return { url: row.url, rev: row.rev || iconRevFallback(row.url) };
  return null;
}

/** A DM's picture (the person's), with its rev. */
function dmPicture(d: ShareDmSource): { url: string; rev: string } | null {
  if (!d.ext || !d.hasPicture) return null;
  const p = usePersonPictures.getState().pics[pictureKey(d.serverId, d.ext)];
  if (!p || !isImageDataUrl(p.url)) return null;
  return { url: p.url, rev: p.rev || iconRevFallback(p.url) };
}

/** The pictures the app has for the `wanted` conversations (all when
 *  omitted). Pure apart from reading the two picture stores. */
export function sharePictureSources(
  input: { agents: ReadonlyArray<ShareAgentSource>; dms: ReadonlyArray<ShareDmSource> },
  wanted?: ReadonlySet<string>
): SharePictureSource[] {
  const out: SharePictureSource[] = [];
  const seen = new Set<string>();
  const add = (id: string | null, pic: { url: string; rev: string } | null) => {
    if (!id || seen.has(id) || !pic) return;
    seen.add(id);
    out.push({ id, rev: pic.rev, url: pic.url.trim() });
  };
  for (const a of input.agents) {
    try {
      const id = shareConversationId(a.serverId, "agent", a.addr);
      if (id && (!wanted || wanted.has(id))) add(id, agentPicture(a));
    } catch {
      /* one row's picture; never the list */
    }
  }
  for (const d of input.dms) {
    try {
      const id = shareConversationId(d.serverId, "dm", d.conv);
      if (id && (!wanted || wanted.has(id))) add(id, dmPicture(d));
    } catch {
      /* as above */
    }
  }
  return out;
}

/** Sources → cache items: raster pictures go as they are, SVGs (returned
 *  apart) are drawn first, anything else is skipped. Pure. */
export function sharePictureItems(sources: ReadonlyArray<SharePictureSource>): {
  ready: AvatarItem[];
  svg: SharePictureSource[];
} {
  const ready: AvatarItem[] = [];
  const svg: SharePictureSource[] = [];
  for (const s of sources) {
    if (isCacheableIcon(s.url)) ready.push({ key: shareAvatarKey(s.id), rev: s.rev, dataUrl: s.url });
    else if (isSvgDataUrl(s.url)) svg.push(s);
  }
  return { ready, svg };
}

/** Conversation id → its `share|…` key, for those whose picture is queued
 *  or already in the native cache. Pure apart from the cache's state. */
export function heldShareAvatars(ids: Iterable<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ids) {
    const key = shareAvatarKey(id);
    if (queuedAvatarRev(key) || takenAvatarRev(key)) out[id] = key;
  }
  return out;
}

/** An SVG data URL drawn as a square PNG data URL (aspect-fill, as the
 *  native cache does), or null. Never throws. */
export function rasterizeSvg(
  dataUrl: string,
  side = SHARE_PICTURE_SIDE,
  timeoutMs = SHARE_RASTER_TIMEOUT_MS
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      if (typeof document === "undefined" || typeof Image === "undefined") return finish(null);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = side;
          canvas.height = side;
          const ctx = canvas.getContext("2d");
          if (!ctx) return finish(null);
          // An SVG with no size of its own fills the square.
          const w = img.naturalWidth || side;
          const h = img.naturalHeight || side;
          const k = Math.max(side / w, side / h);
          ctx.drawImage(img, (side - w * k) / 2, (side - h * k) / 2, w * k, h * k);
          const png = canvas.toDataURL("image/png");
          finish(isCacheableIcon(png) ? png : null);
        } catch {
          finish(null);
        }
      };
      img.onerror = () => finish(null);
      img.src = dataUrl;
    } catch {
      finish(null);
    }
  });
}

type Deps = { rasterize: (dataUrl: string) => Promise<string | null> };
const defaultDeps: Deps = { rasterize: (u) => rasterizeSvg(u) };
let deps: Deps = defaultDeps;

/** `<key>\n<rev>` → its PNG (null: it didn't draw; not tried again). */
const drawn = new Map<string, string | null>();
const drawing = new Set<string>();
/** `share|…` key → its conversation id (the key is lowercased). */
const convOfKey = new Map<string, string>();

/** Queue the share pictures of the `wanted` conversations and say which
 *  may name their `share|…` key now (queued or cached). An SVG is drawn
 *  first; `later` is told when one joins the queue, so the snapshot is
 *  written again. Never throws. */
export function queueSharePictures(
  input: { agents: ReadonlyArray<ShareAgentSource>; dms: ReadonlyArray<ShareDmSource> },
  wanted: ReadonlySet<string>,
  later?: () => void
): Record<string, string> {
  try {
    const sources = sharePictureSources(input, wanted);
    for (const s of sources) convOfKey.set(shareAvatarKey(s.id), s.id);
    const { ready, svg } = sharePictureItems(sources);
    for (const s of svg) {
      const key = shareAvatarKey(s.id);
      const memo = `${key}\n${s.rev}`;
      const png = drawn.get(memo);
      if (png) ready.push({ key, rev: s.rev, dataUrl: png });
      if (drawn.has(memo) || drawing.has(memo)) continue;
      drawing.add(memo);
      void deps
        .rasterize(s.url)
        .catch(() => null)
        .then((out) => {
          drawing.delete(memo);
          drawn.set(memo, out && isCacheableIcon(out) ? out : null);
          if (!out || !isCacheableIcon(out)) return;
          queueShareAvatars([{ key, rev: s.rev, dataUrl: out }]);
          try {
            later?.();
          } catch {
            /* the next change writes it */
          }
        });
    }
    queueShareAvatars(ready);
    return heldShareAvatars(sources.map((s) => s.id));
  } catch {
    return {};
  }
}

/** Donate a sent-to conversation again when its share picture lands;
 *  returns the stop. */
export function startSharePictures(): () => void {
  return onAvatarsTaken((items) => {
    for (const it of items) {
      const id = convOfKey.get(it.key);
      if (id) redonateWithPicture(id, it.rev);
    }
  });
}

/** Tests only: swap the drawing and forget all state. */
export function __resetSharePicturesForTests(next?: Partial<Deps> | null): void {
  drawn.clear();
  drawing.clear();
  convOfKey.clear();
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}
