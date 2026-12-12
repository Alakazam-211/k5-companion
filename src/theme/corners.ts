// Corners: the radius roles and Settings → Themes → Corner shape (Round |
// Squircle). The same vocabulary as K2 desktop Glass (styles/glass/
// tokens.json "radius" and "corner"; K5 Design's squircle and radius
// rounds): one `--radius-base`, every role `calc(base * factor)`, and
// containers also times `--corner-comp`, so Squircle can draw them a
// little bigger. The CSS lives in src/styles/corners.css; this module is
// its table (for tests and docs) and the per-device choice.

import { HOLD_APPLE_NATIVE, K, MATCH, nativeCondition } from "../shared/shape-calc.mjs";
import { squircleMaskSvg, squircleRingSvg, svgUrl } from "../lib/squircleSvg";
//
// Round is today's look and the default (owner 2026-12-12). Squircle draws
// the same corners as continuous curves: natively with `corner-shape`
// where the engine has it, else as the closest plain border-radius
// (iPhone WebKit today has no corner-shape). See docs/radius-tokens.md.

/** Glass's base radius (desktop's `radius.base`). */
export const RADIUS_BASE_PX = 16;
/** superellipse() strength under Squircle (desktop's `corner.k`): the shared
 *  file's. */
export const CORNER_K = K;
/** How much bigger a container's corner is drawn as a squircle, so it cuts
 *  in about as far as today's round one (desktop's `corner.comp-squircle`). */
export const CORNER_COMP_SQUIRCLE = 1.5;

/** What a role is, for Squircle: a container grows by the comp, a control
 *  keeps its size, a shape (pill, avatar) is round at any size. */
export type RoleKind = "container" | "control" | "shape";

export type RadiusRole = {
  /** `--radius-<name>`. */
  name: string;
  /** Today's px (Round). Shapes: the constant. */
  px: number | string;
  /** `calc(var(--radius-base) * factor)`; null for shapes. */
  factor: number | null;
  kind: RoleKind;
  /** Only the top corners (a sheet rising from the bottom edge). */
  topOnly?: boolean;
  /** A corner inside another: that role's corner less the gap (px). */
  inner?: { of: string; gap: number };
  /** Never squircled: a real circle (dots, spinners, rings). */
  staysRound?: boolean;
  use: string;
};

/** Every role, in corners.css's order. `px` at the default base is exactly
 *  what the phone drew before the roles (Round moves no corner). */
export const RADIUS_ROLES: readonly RadiusRole[] = [
  { name: "box", px: 16, factor: 1, kind: "container", use: "tiles, drawers, big cards" },
  { name: "group", px: 14, factor: 0.875, kind: "container", use: "Settings groups, list cards" },
  { name: "sheet", px: 14, factor: 0.875, kind: "container", topOnly: true, use: "bottom sheets (top corners)" },
  { name: "card", px: 12, factor: 0.75, kind: "container", use: "small cards, panels inside a sheet" },
  { name: "field-multiline", px: 12, factor: 0.75, kind: "container", use: "text boxes (textareas)" },
  { name: "menu", px: 22, factor: 1.375, kind: "control", use: "hold, attach and more menus" },
  { name: "field", px: 22, factor: 1.375, kind: "control", use: "one-line fields" },
  { name: "composer", px: 20, factor: 1.25, kind: "control", use: "the message box" },
  { name: "drawer", px: 15, factor: 0.9375, kind: "control", topOnly: true, use: "the drawer behind the message box" },
  { name: "row", px: 10, factor: 0.625, kind: "control", inner: { of: "box", gap: 6 }, use: "rows in a menu or drawer, 6px in" },
  { name: "bubble", px: 18, factor: 1.125, kind: "control", use: "chat bubbles" },
  { name: "bubble-tail", px: 14, factor: 0.875, kind: "control", use: "a bubble's corner under its tail" },
  { name: "button", px: 12, factor: 0.75, kind: "control", use: "sheet and form buttons" },
  { name: "control", px: 10, factor: 0.625, kind: "control", use: "small buttons, segments, inputs in a row" },
  { name: "chip", px: 8, factor: 0.5, kind: "control", use: "chips, thumbnails, small tiles" },
  { name: "tag", px: 6, factor: 0.375, kind: "control", use: "tags, small marks with words" },
  { name: "mark", px: 4, factor: 0.25, kind: "control", use: "tiny marks (Tailwind's old `rounded`)" },
  { name: "pill", px: "999px", factor: null, kind: "shape", use: "capsules (pills, pill buttons)" },
  { name: "avatar", px: "50%", factor: null, kind: "shape", use: "avatars, round buttons, count badges (squares only)" },
  { name: "circle", px: "50%", factor: null, kind: "shape", staysRound: true, use: "real circles: dots and other marks with no text, spinners, rings" },
];

export function roleByName(name: string): RadiusRole | undefined {
  return RADIUS_ROLES.find((r) => r.name === name);
}

/** A role's px under a corner shape (shapes: null, they have no px). */
export function rolePx(role: RadiusRole, shape: CornerShape, base = RADIUS_BASE_PX): number | null {
  if (role.factor === null) return null;
  if (role.inner) return rolePx(roleByName(role.inner.of)!, shape, base)! - role.inner.gap;
  const round = base * role.factor;
  if (shape === "round" || role.kind !== "container") return round;
  return round * CORNER_COMP_SQUIRCLE;
}

// ─── The choice (per device) ─────────────────────────────────────────────

export type CornerShape = "round" | "squircle";
export const CORNER_SHAPES: readonly { id: CornerShape; label: string }[] = [
  { id: "round", label: "Round" },
  { id: "squircle", label: "Squircle" },
];
export const DEFAULT_CORNER_SHAPE: CornerShape = "round";

/** Desktop's key for Glass's corner-shape choice (stores/style.ts
 *  `k2.choice.<style>.<choice>`), so one vocabulary covers both apps. */
export const CORNER_SHAPE_KEY = "k2.choice.glass.corner-shape";
export const CORNERS_ATTR = "data-corners";
/** How Squircle is drawn here: `native`, `plain` or `mask`. The true curve
 *  is stamped as `plain` plus CORNER_CURVE_ATTR: what it doesn't draw yet,
 *  and everything without clip-path: shape(), is Plain's. */
export const CORNER_ENGINE_ATTR = "data-corner-engine";
/** Set beside `plain` when the true curve is drawn over it: its strength. */
export const CORNER_CURVE_ATTR = "data-corner-curve";

export function parseCornerShape(raw: string | null | undefined): CornerShape {
  return raw === "squircle" || raw === "round" ? raw : DEFAULT_CORNER_SHAPE;
}

export function readCornerShape(): CornerShape {
  try {
    return parseCornerShape(localStorage.getItem(CORNER_SHAPE_KEY));
  } catch {
    return DEFAULT_CORNER_SHAPE;
  }
}

/** False when the device couldn't keep it (private mode, quota). The
 *  default stores nothing, as desktop's choices. */
export function writeCornerShape(shape: CornerShape): boolean {
  try {
    if (shape === DEFAULT_CORNER_SHAPE) localStorage.removeItem(CORNER_SHAPE_KEY);
    else localStorage.setItem(CORNER_SHAPE_KEY, shape);
    return true;
  } catch {
    return false;
  }
}

/** How Squircle is drawn: `native` (corner-shape), `curve` (Plain, with the
 *  true curve cut by clip-path: shape() where styles/curve.css draws it),
 *  `plain` (border-radius at CORNER_PLAIN of the squircle's radius) or `mask`
 *  (a squircle mask). */
export type SquircleEngine = "native" | "curve" | "plain" | "mask";

/** Plain's radius, as a share of the squircle's: the round corner closest
 *  to superellipse(1.6), within 0.0104 r of it (0.25px at r 24). CSS reads it
 *  as --corner-fit-plain (styles/cornerFit.css, generated). */
export const CORNER_PLAIN = MATCH;

function supports(prop: string, value: string): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports(prop, value);
  } catch {
    return false;
  }
}

/** A whole @supports condition. */
function supportsCondition(condition: string): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports(condition);
  } catch {
    return false;
  }
}

/** Apple's own corner-shape (iOS 27.3) stays off: nobody has seen this app
 *  drawn with it, and an installed app would switch by itself on the day iOS
 *  updates. The shared file holds it, for the desktop app too; a version
 *  with the hold off lifts it here with no other change. */
export { HOLD_APPLE_NATIVE };

/** Temporary (Server settings → Diagnostics → Apple's own squircles): lift
 *  the hold on this phone, to do that check. Goes with HOLD_APPLE_NATIVE. */
export const APPLE_NATIVE_KEY = "k2.debug.corner-apple-native";

export function readAppleNativeOn(): boolean {
  try {
    return localStorage.getItem(APPLE_NATIVE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeAppleNativeOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(APPLE_NATIVE_KEY, "1");
    else localStorage.removeItem(APPLE_NATIVE_KEY);
  } catch {
    /* this session only */
  }
}

/** Apple's engine, with a corner-shape of its own that is held back. */
export function appleNativeAvailable(): boolean {
  return HOLD_APPLE_NATIVE && supportsCondition(nativeCondition(false)) && !supportsCondition(nativeCondition(true));
}

export function nativeCorners(appleOn = readAppleNativeOn()): boolean {
  return supportsCondition(nativeCondition(HOLD_APPLE_NATIVE && !appleOn));
}

/** Temporary (Server settings → Diagnostics → Squircle by mask): draw with
 *  the mask instead of Plain, to compare the two on a real iPhone. */
export const CORNER_MASK_KEY = "k2.debug.corner-mask";

export function readMaskOn(): boolean {
  try {
    return localStorage.getItem(CORNER_MASK_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeMaskOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(CORNER_MASK_KEY, "1");
    else localStorage.removeItem(CORNER_MASK_KEY);
  } catch {
    /* this session only */
  }
}

/** Temporary (Server settings → Diagnostics → Squircle corners): what an
 *  iPhone without corner-shape draws. `simple` is Plain, `curve` the true
 *  curve; `between` and `stronger` (a full squircle) are there only to see
 *  how strong the owner wants it. */
export type CurveChoice = "simple" | "curve" | "between" | "stronger";
export const CORNER_CURVE_KEY = "k2.debug.corner-curve";
/** The strengths styles/curve.css and curveStrong.css are made for. */
export const CURVE_STRENGTH: Readonly<Record<Exclude<CurveChoice, "simple">, number>> = { curve: CORNER_K, between: 1.8, stronger: 2 };

export function readCurveChoice(): CurveChoice {
  try {
    const raw = localStorage.getItem(CORNER_CURVE_KEY);
    return raw === "simple" || raw === "between" || raw === "stronger" ? raw : "curve";
  } catch {
    return "curve";
  }
}

export function writeCurveChoice(choice: CurveChoice): void {
  try {
    if (choice === "curve") localStorage.removeItem(CORNER_CURVE_KEY);
    else localStorage.setItem(CORNER_CURVE_KEY, choice);
  } catch {
    /* this session only */
  }
}

/** clip-path: shape() (iOS 18.4). styles/curve.css asks the same. */
export function curveAvailable(): boolean {
  return supports("clip-path", "shape(from 0px 0px, line to 1px 1px)");
}

/** In order: native corner-shape wherever the engine has it (desktop's gate:
 *  the function the tokens use) and isn't held back; the true curve where it
 *  has clip-path: shape(); Plain. Older iPhones stay on the last two for
 *  good. (Diagnostics can put the mask, or Plain, in the curve's place.) */
export function squircleEngine(maskOn = readMaskOn(), appleOn = readAppleNativeOn(), choice = readCurveChoice()): SquircleEngine {
  if (nativeCorners(appleOn)) return "native";
  if (maskOn && supports("-webkit-mask-box-image", "url(x.svg) 1 fill / 1px stretch")) return "mask";
  return choice !== "simple" && curveAvailable() ? "curve" : "plain";
}

// ─── The squircle drawing (mask path) ────────────────────────────────────
// The SVGs come from src/lib/squircleSvg.ts (superellipse(1.6) as two
// cubics per corner; shared with K2 desktop).

/** Where a role's ring is drawn at (pills and avatars: a typical size; the
 *  stroke scales a little with the real one). */
function ringRadius(role: RadiusRole): number {
  if (role.name === "pill") return 18;
  if (role.factor === null) return 22;
  return rolePx(role, "squircle") ?? RADIUS_BASE_PX;
}

/** An avatar's rim by size (workspace avatars are 28 to ~74px across): the
 *  stroke scales with the avatar, so each size band has its own. */
export const AVATAR_RINGS: Readonly<Record<string, number>> = { "avatar-sm": 14, "avatar-lg": 36 };

/** The custom properties the mask path reads, stamped on <html> under
 *  Squircle: the mask, and each role's 1px and 2px edge rings
 *  (`--k2-sq-ring-<role>`, `--k2-sq-ring2-<role>`), made for the role's
 *  radius and sliced at 48 like the mask. */
export function maskVars(): Record<string, string> {
  const out: Record<string, string> = { "--k2-sq-mask": svgUrl(squircleMaskSvg()) };
  for (const role of RADIUS_ROLES) {
    if (role.staysRound) continue;
    const r = ringRadius(role);
    out[`--k2-sq-ring-${role.name}`] = svgUrl(squircleRingSvg(r));
    out[`--k2-sq-ring2-${role.name}`] = svgUrl(squircleRingSvg(r, 2));
  }
  for (const [name, r] of Object.entries(AVATAR_RINGS)) out[`--k2-sq-ring-${name}`] = svgUrl(squircleRingSvg(r));
  return out;
}

const MASK_VAR_NAMES = Object.keys(maskVars());

/** Stamp a corner shape on <html> (or `root`): `data-corners`, and under
 *  Squircle `data-corner-engine` plus the curve's strength or, on the mask
 *  path, its images. Never throws. */
export function applyCorners(
  shape: CornerShape,
  root?: HTMLElement,
  engine: SquircleEngine = squircleEngine(),
  choice: CurveChoice = readCurveChoice()
): void {
  const el = root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!el) return;
  try {
    for (const name of MASK_VAR_NAMES) el.style.removeProperty(name);
    el.setAttribute(CORNERS_ATTR, shape);
    if (shape === "squircle") el.setAttribute(CORNER_ENGINE_ATTR, engine === "curve" ? "plain" : engine);
    else el.removeAttribute(CORNER_ENGINE_ATTR);
    if (shape === "squircle" && engine === "curve") el.setAttribute(CORNER_CURVE_ATTR, String(CURVE_STRENGTH[choice === "simple" ? "curve" : choice]));
    else el.removeAttribute(CORNER_CURVE_ATTR);
    if (shape === "squircle" && engine === "mask") for (const [name, value] of Object.entries(maskVars())) el.style.setProperty(name, value);
  } catch {
    /* a stamp that fails leaves today's round corners */
  }
}

/** main.tsx, before the first render: the saved corner shape. */
export function initCorners(): void {
  applyCorners(readCornerShape());
}
