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
import { refreshKnownShareDonations, shareConversationId, type ShareAgentSource, type ShareDmSource } from "../lib/shareTargets";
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
// Each is stored on the color the app draws behind it (the agent's or the
// person's color, else the app's elevated gray): a picture that sees
// through (a logo on a clear ground) would otherwise look empty in the
// share sheet, on a background the app never puts it on. The color is
// part of the cache rev, so a new color redraws it.
//
// UIImage can't read SVG, so an SVG picture is drawn on a canvas here and
// sent as a PNG (once per picture rev per launch; a failure is skipped). A
// drawing that came out empty (WebKit may draw an SVG's own embedded images
// only on a later frame) is tried once more, then skipped, never stored.
// When a picture lands natively, the suggestions iOS shows are refreshed
// (lib/shareTargets `refreshKnownShareDonations`).

/** Side of an SVG picture drawn as PNG. */
export const SHARE_PICTURE_SIDE = 256;
/** An SVG that hasn't drawn by then is skipped. */
export const SHARE_RASTER_TIMEOUT_MS = 5_000;

/** Behind a picture with no color of its own: the app's elevated gray
 *  (`--color-bg-elevated`, the Share extension's `ShareStyle.elevated`). */
export const SHARE_PICTURE_BG = "#2c2c2e";

export type SharePictureSource = { id: string; rev: string; url: string; bg: string };

/** `#rgb`, `#rrggbb` or `#rrggbbaa`, lowercased, else the default. */
export function sharePictureBg(color: string | null | undefined): string {
  const c = (color ?? "").trim().toLowerCase();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(c) ? c : SHARE_PICTURE_BG;
}

/** The cache rev of a share picture: its own rev and its color. */
export function sharePictureRev(s: Pick<SharePictureSource, "rev" | "bg">): string {
  return `${s.rev}~${s.bg}`;
}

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
  const add = (id: string | null, pic: { url: string; rev: string } | null, color: string | null | undefined) => {
    if (!id || seen.has(id) || !pic) return;
    seen.add(id);
    out.push({ id, rev: pic.rev, url: pic.url.trim(), bg: sharePictureBg(color) });
  };
  for (const a of input.agents) {
    try {
      const id = shareConversationId(a.serverId, "agent", a.addr);
      if (id && (!wanted || wanted.has(id))) add(id, agentPicture(a), a.color);
    } catch {
      /* one row's picture; never the list */
    }
  }
  for (const d of input.dms) {
    try {
      const id = shareConversationId(d.serverId, "dm", d.conv);
      if (id && (!wanted || wanted.has(id))) add(id, dmPicture(d), d.color);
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
    if (isCacheableIcon(s.url)) ready.push({ key: shareAvatarKey(s.id), rev: sharePictureRev(s), dataUrl: s.url, bg: s.bg });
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

/** Did a drawing come out empty (every pixel fully clear)? RGBA bytes. */
export function isBlankPixels(rgba: ArrayLike<number>): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 0) return false;
  return true;
}

/** Wait before drawing an empty SVG drawing again. */
export const SHARE_RASTER_RETRY_MS = 150;

/** An SVG data URL drawn as a square PNG data URL (aspect-fill, as the
 *  native cache does), or null: also when it draws empty twice. Never
 *  throws. */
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
      const draw = (again: boolean) => {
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
          if (isBlankPixels(ctx.getImageData(0, 0, side, side).data)) {
            if (again) setTimeout(() => draw(false), SHARE_RASTER_RETRY_MS);
            else finish(null);
            return;
          }
          const png = canvas.toDataURL("image/png");
          finish(isCacheableIcon(png) ? png : null);
        } catch {
          finish(null);
        }
      };
      img.onload = () => {
        // Decoded first where the engine can (embedded images included).
        const ready = typeof img.decode === "function" ? img.decode().catch(() => {}) : Promise.resolve();
        void ready.then(() => draw(true));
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
      const rev = sharePictureRev(s);
      const memo = `${key}\n${rev}`;
      const png = drawn.get(memo);
      if (png) ready.push({ key, rev, dataUrl: png, bg: s.bg });
      if (drawn.has(memo) || drawing.has(memo)) continue;
      drawing.add(memo);
      void deps
        .rasterize(s.url)
        .catch(() => null)
        .then((out) => {
          drawing.delete(memo);
          drawn.set(memo, out && isCacheableIcon(out) ? out : null);
          if (!out || !isCacheableIcon(out)) return;
          queueShareAvatars([{ key, rev, dataUrl: out, bg: s.bg }]);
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

/** Refresh the share sheet's suggestions when a share picture lands (its
 *  conversation may wait for it); returns the stop. */
export function startSharePictures(): () => void {
  return onAvatarsTaken((items) => {
    if (items.some((it) => convOfKey.has(it.key))) refreshKnownShareDonations();
  });
}

/** Tests only: swap the drawing and forget all state. */
export function __resetSharePicturesForTests(next?: Partial<Deps> | null): void {
  drawn.clear();
  drawing.clear();
  convOfKey.clear();
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}
