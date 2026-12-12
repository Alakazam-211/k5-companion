// A round picture (a person's, an agent's) as a squircle with its glass: one
// inline SVG holding the colour or photo, the light along its top and its
// rim, all cut from the same curve, so they can't drift apart.
//
// Pure and standalone like squircleSvg.ts (its only import): values in, an
// SVG string out, null when a value makes no sense. No app imports, so the
// desktop app can share it. Colours may be CSS variables: they are written
// as CSS, so a palette change repaints without a new drawing.
//
// S(h) is the picture's squircle h px in from its edge, its corner radius
// less h. Back to front:
//   body       S(0): the colour, and the photo over it clipped to S(0);
//   ring       S(0) − S(1), where the picture has one of its own;
//   highlight  S(UNDER_RIM) − S(1) moved down by the light's offset: a
//              crescent, full at the top and gone by the sides;
//   rim        S(0) − S(1).

import { unitCorner } from "./squircleSvg";

/** The rim's width. */
const RIM_PX = 1;
/** Where the highlight starts: a hair under the rim, or the picture's colour
 *  shows between the two where their edges blend (measured in WebKit). */
const UNDER_RIM = 0.9;

export type SquirclePicture = {
  /** Unique in the document (it names the clip paths). */
  id: string;
  /** The picture's side, px. */
  size: number;
  /** Any CSS colour; shows until the photo paints, and through it. */
  fill: string;
  /** A photo: `data:image/…`, `http(s):` or `blob:`. */
  image?: string | null;
  /** The glass, or null for a picture without it. */
  rim?: string | null;
  highlight?: string | null;
  /** How far down the light reaches (the sheen's y offset). */
  highlightY?: number;
  ring?: string | null;
};

/** S(h), moved down by dy. */
export function pictureCurve(size: number, h: number, dy = 0): string {
  const r = size / 2 - h;
  const c = unitCorner();
  const n = (v: number) => String(Number(v.toFixed(4)));
  const at = (right: boolean, bottom: boolean) =>
    c.map(([x, y]) => `${n(right ? size - h - r * x : h + r * x)} ${n((bottom ? size - h - r * y : h + r * y) + dy)}`);
  const corners = [at(false, false), at(true, false).reverse(), at(true, true), at(false, true).reverse()];
  return `M ${corners[0][0]} ${corners.map((p) => `C ${p[1]} ${p[2]} ${p[3]} C ${p[4]} ${p[5]} ${p[6]}`).join(" ")} Z`;
}

/** A colour safe inside a style attribute, or null. */
function colour(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return s && s.length < 200 && !/[;:{}<>"'\\]|url\(/i.test(s) ? s : null;
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function squirclePicture(p: SquirclePicture): string | null {
  const { size } = p;
  const fill = colour(p.fill);
  if (!/^[\w-]+$/.test(p.id) || !Number.isFinite(size) || size < 8 || size > 1024 || !fill) return null;
  const image = p.image || null;
  if (image && !/^(data:image\/|https?:|blob:)/i.test(image)) return null;
  const rim = colour(p.rim);
  const highlight = colour(p.highlight);
  const ring = colour(p.ring);
  const y = p.highlightY ?? 1;
  const outer = pictureCurve(size, 0);
  const inner = pictureCurve(size, RIM_PX);
  const under = pictureCurve(size, UNDER_RIM);
  const band = (c: string) => `<path d="${outer} ${inner}" fill-rule="evenodd" style="fill:${c}"/>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false">`,
    "<defs>",
    image ? `<clipPath id="${p.id}-o"><path d="${outer}"/></clipPath>` : "",
    highlight ? `<clipPath id="${p.id}-i"><path d="${under}"/></clipPath>` : "",
    "</defs>",
    `<path d="${outer}" style="fill:${fill}"/>`,
    image
      ? `<image href="${attr(image)}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${p.id}-o)"/>`
      : "",
    ring ? band(ring) : "",
    highlight
      ? `<path d="${under} ${pictureCurve(size, RIM_PX, y)}" fill-rule="evenodd" clip-path="url(#${p.id}-i)" style="fill:${highlight}"/>`
      : "",
    rim ? band(rim) : "",
    "</svg>",
  ].join("");
}
