// Corners: the radius roles and Settings → Themes → Corner shape (Round |
// Squircle). The same vocabulary as K2 desktop Glass (styles/glass/
// tokens.json "radius" and "corner"; K5 Design's squircle and radius
// rounds): one `--radius-base`, every role `calc(base * factor)`, and
// containers also times `--corner-comp`, so Squircle can draw them a
// little bigger. The CSS lives in src/styles/corners.css; this module is
// its table (for tests and docs) and the per-device choice.

import { HOLD_APPLE_NATIVE, K, MATCH, nativeCondition } from "../shared/shape-calc.mjs";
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
/** How Squircle is drawn here: `native` or `plain`. The true curve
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
 *  true curve cut by clip-path: shape(), styles/curve.css) or `plain`
 *  (border-radius at CORNER_PLAIN of the squircle's radius). */
export type SquircleEngine = "native" | "curve" | "plain";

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

/** Temporary (Server settings → Diagnostics → Squircle corners): what an
 *  iPhone without corner-shape draws, the true curve or, to compare, Plain
 *  (`simple`). Goes when the owner has approved every shape. */
export type CurveChoice = "simple" | "curve";
export const CORNER_CURVE_KEY = "k2.debug.corner-curve";

export function readCurveChoice(): CurveChoice {
  try {
    return localStorage.getItem(CORNER_CURVE_KEY) === "simple" ? "simple" : "curve";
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

/** What styles/curve.css writes, with a length for each variable (an engine
 *  accepts any value with a var() in it): a cut, the trim and a rim. Every
 *  form the sheet uses is in one of them; curveSheet.test.ts checks that. */
export const CURVE_SAMPLES: readonly string[] = [
  "shape(from 0.5px max(20px, 0.5px), curve to calc(0.3978px + max(20px, 0.5px) * 0.2) calc(0.3978px + max(20px, 0.5px) * 0.2) with 0.5px calc(0.1395px + 20px * 0.7) / 0.5px calc(20px * 0.4), line to calc(100% - 20px) 0.5px, close)",
  "shape(evenodd from -140px -140px, line to calc(100% + 140px) -140px, line to calc(100% + 140px) calc(100% + 140px), close, move to 0px max(0px, 20px * 0.7), arc to max(0px, 20px * 0.7) 0px of max(0px, 20px * 0.7) cw, line to calc(100% - max(0px, 20px * 0.7)) 0px, close)",
  "shape(evenodd from 0px calc(2px + min(20px, 20px * 99 - 2px)), curve to calc(100% - 0.4px - min(20px, 20px * 99 - 2px) * 0.2) calc(calc(20px - 1px) * 0.2) with 100% calc(1.4px + min(20px, 20px * 99 - 2px) * 0.7) / 100% calc(calc(20px - 1px) * 0.4), close, move to 0px 20px, line to 20px 0px, close)",
];

/** clip-path: shape() with every form the curve uses (iOS 18.4). An engine
 *  that read only some of them would drop the clip: a rim would then cover
 *  its whole element. So it has to read them all, or the app draws Plain. */
export function curveAvailable(): boolean {
  return CURVE_SAMPLES.every((sample) => supports("clip-path", sample));
}

/** In order: native corner-shape wherever the engine has it (desktop's gate:
 *  the function the tokens use) and isn't held back; the true curve where it
 *  has clip-path: shape(); Plain. Older iPhones stay on the last two for
 *  good. (Diagnostics can put Plain in the curve's place.) */
export function squircleEngine(appleOn = readAppleNativeOn(), choice = readCurveChoice()): SquircleEngine {
  if (nativeCorners(appleOn)) return "native";
  return choice !== "simple" && curveAvailable() ? "curve" : "plain";
}

/** Stamp a corner shape on <html> (or `root`): `data-corners`, and under
 *  Squircle `data-corner-engine` and, for the true curve, its strength.
 *  Never throws. */
export function applyCorners(shape: CornerShape, root?: HTMLElement, engine: SquircleEngine = squircleEngine()): void {
  const el = root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!el) return;
  try {
    el.setAttribute(CORNERS_ATTR, shape);
    if (shape === "squircle") el.setAttribute(CORNER_ENGINE_ATTR, engine === "curve" ? "plain" : engine);
    else el.removeAttribute(CORNER_ENGINE_ATTR);
    if (shape === "squircle" && engine === "curve") el.setAttribute(CORNER_CURVE_ATTR, String(CORNER_K));
    else el.removeAttribute(CORNER_CURVE_ATTR);
  } catch {
    /* a stamp that fails leaves today's round corners */
  }
}

/** main.tsx, before the first render: the saved corner shape. */
export function initCorners(): void {
  applyCorners(readCornerShape());
}
