// The style sheet that draws Squircle's true curve (corners.ts engine
// `curve`), as text: the lasting answer for WebKits without `corner-shape`,
// which older iPhones keep. Generated, never edited by hand:
//
//   node --experimental-strip-types scripts/gen-curve-css.ts
//
// writes src/styles/curve.css from this file; curveSheet.test.ts fails when
// they differ. The outlines come from src/lib/squircleShape.ts. No part of
// the app imports this module.
//
// An element takes the curve from its role (`--k2-r`, corners.css) and its
// material (its class and its inline style), with no elements of its own:
//
//   fill      a plain fill, a picture: the element itself is cut.
//   edged     .k2-edge, an outlined button or picture: cut, its border given
//             over to `::after`, the rim in --k2-edge.
//   window    what can't be taken apart: a form field, a box that clips or
//             scrolls its content, one with a border and nothing else, a
//             picture whose drawing failed, and glass (.zen-glass). It keeps its own border, shadow and blur,
//             and one clip, the trim, cuts what is past the curve. Not
//             for a box with a badge over its edge (the cut draws a hairline
//             through it), a menu that opens past it (the clip stacks it), or
//             frost inside it that overlaps its edge (it loses its blur).
//             On Veil the cut also shows as a hairline in a big box's
//             shadow, so a tile clips only where its content needs it. Glass
//             and clipping tiles have a patch, `::after`, where that thins
//             their rim.
//   tile      .k2-tile. Never cut, so its shadow and what hangs over its
//             edge survive. Its fill sits on a round corner just inside the
//             curve; `::before` is the light along the top (on Veil, which
//             has none, the shadow) and `::after` the rim, opaque, so it
//             hides the fill's own edge.
//   lifted    a fill with a shadow of its own (an inline box-shadow and
//             --k2-fill): the shadow stays, `::before` is the fill.
//   ringed    picked: a ring around it, in --k2-ring (2px away) or
//             --k2-ring-close. `::before` is its own fill, `::after` the ring.
//   fitted    .k2-pill-fit, a pill whose words can wrap (PillCurve.tsx).
//   bubble    .k2-bubble. `::before` is the fill; the tail stays as it is.

import { CURVE_SHAPE_CONDITION, curveShape, DEFAULT_STRENGTH, hostRatio, matchedRatio, underlayRatio, type Layer } from "../lib/squircleShape.ts";
import { ROLE_CLASSES } from "./radiusScan.ts";

// Keys. WebKit finds the rules to try on an element by the class, id,
// attribute name or tag in the last part of a selector; a rule with none
// (one that starts with :is() or :where()) is tried on every element, and
// one found by its `class` or `style` attribute ([class*=…], [style*=…]) on
// nearly every element too. So every selector here starts with a key of its
// own: a class, a tag, or a data attribute only the elements it draws carry.
// What comes after the key may test anything; it only runs where the key
// matched. (selectorKeys.test.ts keeps it so.)

/** An inline role is marked beside it: an element whose inline style reads
 *  var(--radius-<role>) carries data-radius="<role …>" (radiusMarks.test.ts
 *  finds every such style in the app). */
export const INLINE_ROLE = "[data-radius]";
export const inlineRole = (role: string): string => `[data-radius~="${role}"]`;
/** The rounded-<role> classes the app uses (radiusRatchet.test.ts counts any
 *  class that isn't a role; selectorKeys.test.ts fails on a role class used
 *  and not listed here). Each is a key, so only the ones in use. */
export const USED_ROLE_CLASSES = ["pill", "circle", "card", "group", "avatar", "box", "mark", "control"] as const;
export const ROLE_CLASS_KEYS: readonly string[] = USED_ROLE_CLASSES.map((r) => `.rounded-${r}`).filter((c) => ROLE_CLASSES.has(c.slice(1)));

/** Everything that reads a role, as keys; corners.css's native rule has the
 *  same keys and the same exclusions (a test compares them). A key with two
 *  classes keeps one of them inside :where(), so it weighs one class. */
export const HOOK_KEYS: readonly string[] = [
  INLINE_ROLE,
  ...ROLE_CLASS_KEYS,
  ...[".zen-glass-pill", ".zen-seg-btn", ".k2-drawer-tag", ".zen-fold-toggle", ".k2-hc-chip", ".zen-glass-round", ".k2-drawer:where(.k2-tile)", ".k2-drawer-row"],
  ...[".fv-fence", ".thread-link-card", ".thread-link-card-img", ".fv-md-img", "img:where(.fv-docx *)", ".k2-hc-wash"],
];
export const LEFT_OUT = '[style*="var(--radius-circle)"], .rounded-circle, [data-corner-skip], [data-corner-skip] *, .sew-kit *, [data-glass-shape]';

/** Only the top corners: a sheet, the drawer behind the message box. */
const TOP_KEYS = [inlineRole("sheet"), inlineRole("drawer"), "[data-corner-top]"];
const TOP_ONLY = TOP_KEYS.join(", ");

const FORM = "input, textarea, select";
const BORDERED = '.fv-fence, .border:not(.k2-edge), [style*="border: "]:not(.k2-edge, [style*="border: 0px;"], [style*="border: none;"])';
/** An inset shadow (a light, a picked ring) is cut with its element. */
const SHADOWED = '[style*="box-shadow"]:not([style*="box-shadow: inset"])';
const CLIPS = '.overflow-hidden, .k2-drawer, [style*="overflow: hidden"]';
const SCROLLS = '[class*="overflow-y-auto"], [style*="overflow-y: auto"], [style*="overflow: auto"]';
/** Made of layers, drawn some other way, or never painted. */
const LAYERED = "[data-corner-bare], .k2-pill-fit, .zen-seg-btn, .k2-tile, .zen-glass, .k2-bubble, .k2-avatar, .k2-avatar-glass, .k2-picture-curve";
/** A tile or glass with an inline background says it again as --k2-fill. */
const UNSAID = '[style*="background"]:not([style*="--k2-fill"])';

/** Veil's tile shadow (index.css; curveSheet.test.ts keeps the two the
 *  same), with 1px of spread for the 1px its box sits in. */
export const VEIL_SHADOW = "0 2px 5px 1px rgba(0, 0, 0, 0.08), 0 1px 1px 1px rgba(0, 0, 0, 0.06)";

/** index.css --accent-light-width (a test keeps the two the same). */
export const ACCENT_LIGHT_PX = 1.5;

/** The radius every shape reads: --k2-cr as a length (registered below), so
 *  each of its uses is a number and not the whole expression again. The
 *  first use in each value stays var(--k2-cr), so a value is dropped, as
 *  before, wherever --k2-cr is missing. */
const R = "var(--k2-crp)";
const CRP = "--k2-crp";
/** The smallest radius drawn. A rim needs one no smaller than its own width:
 *  under that its inner corner turns inside out. (A square corner is the
 *  number 0 in curveShape, never a custom property.) */
export const MIN_RADIUS_PX = 2;

export type Material = "fill" | "edged" | "window" | "tile" | "lifted" | "ringed" | "bubble";
/** The materials drawn. Take one out to leave it to Plain's corners. */
export const DRAWN: readonly Material[] = ["fill", "edged", "window", "tile", "lifted", "ringed", "bubble"];

type Selector = { keys: readonly string[]; rest: string };
/** How a plain fill's role can be written: the inline token, or a class. */
const ROLE_KEYS = [
  INLINE_ROLE,
  ...ROLE_CLASS_KEYS,
  ...[".k2-drawer-tag", ".zen-fold-toggle", ".k2-drawer-row", ".thread-link-card-img", ".fv-md-img", ".fv-docx", ".k2-hc-wash"],
];
/** What the curve's materials take as a role (`inRole`), as keys. */
const IN_ROLE_KEYS = [INLINE_ROLE, ...ROLE_CLASS_KEYS, ".zen-glass-pill", ".zen-glass-round", ".k2-drawer", ".k2-hc-chip", ".thread-link-card", ".fv-fence"];

export function curveSheet(k = DEFAULT_STRENGTH, drawn: readonly Material[] = DRAWN): string {
  const root = `html[data-corner-engine="plain"][data-corner-curve="${k}"]`;
  const dark = `${root}:not([data-scheme="light"])`;
  const light = `${root}[data-scheme="light"]`;
  const shape = (layer: Layer, grow = 0, bottom: 0 | string = R) => curveShape({ radius: [R, R, bottom, bottom], layer, strength: k, grow });
  /** The round corner just outside the curve that a trimmed element keeps. */
  const open = hostRatio(k);
  // A browser finds an element's rules by a class, an attribute or a tag at
  // the front of a selector. One with none of those is tried on every element,
  // and fifty of them made opening a long chat twice as slow. So each material
  // starts with its own, and a list of them is written out in full.
  const on = (m: Material, keys: readonly string[], rest: string): Selector => (drawn.includes(m) ? { keys, rest } : { keys: [".k2-not-drawn"], rest: "" });
  const inRole = ":where([style*=\"var(--radius-\"], [class*=\"rounded-\"], .zen-glass-pill, .zen-glass-round, .k2-drawer, .k2-hc-chip, .thread-link-card, .fv-fence)";
  const hooked = `${inRole}:where(:not(${LEFT_OUT}))`;
  /** The same, after a key that is itself a role. */
  const unskipped = `:where(:not(${LEFT_OUT}))`;
  const notField = `:where(:not(${FORM}, ${SCROLLS}))`;

  const fill = on("fill", ROLE_KEYS, `:where(:not(${LEFT_OUT}, ${LAYERED}, ${FORM}, ${BORDERED}, ${SHADOWED}, .k2-edge, :focus-visible))`);
  const edged = on("edged", [".k2-edge"], `${hooked}:where(:not(.k2-tile, .zen-glass, ${SCROLLS}, :focus-visible))`);
  const anyTile = `${hooked}${notField}:where(:not(${UNSAID}))`;
  const tile = on("tile", [".k2-tile"], `${anyTile}:where(:not(${CLIPS}), [data-composer-field])`);
  const clipping = on("window", [".k2-tile"], `${anyTile}:where(.k2-tile):where(${CLIPS}):where(:not([data-composer-field]))`);
  const glass = on("window", [".zen-glass"], `${hooked}${notField}:where(:not(.k2-pill-fit))`);
  const single = on("window", ["input", "textarea", "select", ".fv-fence", ".border", ".k2-tile", ".zen-glass", ".k2-avatar"], `${hooked}:where(${FORM}, .k2-avatar, :is(${BORDERED}):not(${LAYERED}, .k2-edge), :is(.k2-tile, .zen-glass):is(${SCROLLS}))`);
  /** One whose border is inline is found by its role. */
  const inlineBorder = on("window", IN_ROLE_KEYS, `${unskipped}:where([style*="border: "]):where(:not(${LAYERED}, .k2-edge, [style*="border: 0px;"], [style*="border: none;"]))`);
  const anything: Selector = { keys: [...ROLE_KEYS, ".k2-tile", ".zen-glass", ".k2-edge", ".zen-seg-btn", ".fv-fence", ".k2-avatar"], rest: "" };
  const windows = [single, inlineBorder, clipping, glass];
  // Found by their role; the inline fill or ring is tested after it.
  const lifted = on("lifted", IN_ROLE_KEYS, `${unskipped}:where([style*="--k2-fill"]):where(${SHADOWED}):where(:not(${LAYERED}, [style*="--k2-ring"]))`);
  const ringed = on("ringed", IN_ROLE_KEYS, `${unskipped}:where([style*="--k2-ring"]):where(:not(${LAYERED}))`);
  const bubble = on("bubble", [".k2-bubble"], "");

  /** A selector list: every key of every material under `at`, with `more`
   *  (a further condition) and `layer` (::before, ::after). */
  const each = (at: string, parts: readonly Selector[], layer = "", more = "") =>
    parts.flatMap((p) => p.keys.map((key) => `${at} ${key}${p.rest}${more}${layer}`)).join(",\n  ");
  const top = `:where(${TOP_ONLY})`;
  /** The same materials, only where just the top corners are round. */
  const onTop = (parts: readonly Selector[]): Selector[] => parts.map((p) => ({ keys: TOP_KEYS, rest: p.rest }));
  const unshadowed = `:where(:not(${SHADOWED}))`;
  const drop = (state: string, w: number) => `  ${root} .k2-tile[data-composer-field][data-drop-target="${state}"]::before {
    inset: -${w + 1}px;
    border-radius: 0;
    box-shadow: none;
    background: var(--color-accent);
    clip-path: ${shape({ kind: "rim", width: w, inset: -w }, w)};
  }`;

  return keepValid(`/* Squircle's true curve, superellipse(${k}). Generated by
   scripts/gen-curve-css.ts from src/theme/curveSheet.ts: don't edit.
   Without clip-path: shape() and every form used here (before iOS 18.4)
   none of it applies, and the corners stay Plain's (corners.css). */
@layer components {
  /* Under Tailwind's utilities and inline styles: one with a position of its
     own keeps it. */
  ${each(root, [edged, tile, clipping, glass, lifted, ringed])},
  ${root} .k2-pill-fit {
    position: relative;
  }
}
@supports ${CURVE_SHAPE_CONDITION} {
  /* --k2-cr, computed: a length or a percentage. */
  @property ${CRP} {
    syntax: "<length-percentage>";
    inherits: true;
    initial-value: 0px;
  }
  /* The radius: the role's, less the gap to a corner it runs inside of. */
  ${each(root, [anything])} {
    --k2-cr: max(${MIN_RADIUS_PX}px, var(--k2-r) / var(--corner-fit) - var(--k2-in, 0px));
    ${CRP}: var(--k2-cr);
    --k2-ew: 1px;
  }
  /* Half a square: shape() reads a percentage along each axis. (Inside
     max() WebKit gets it wrong.) */
  ${root} ${inlineRole("avatar")},
  ${root} .rounded-avatar {
    --k2-cr: 50%;
    ${CRP}: var(--k2-cr);
  }
  ${root} .k2-tile[style*="border: 0px;"],
  ${root} .k2-edge[style*="border: 0px;"] {
    --k2-ew: 0px;
  }
  ${root} .k2-edge.k2-edge-2 {
    --k2-ew: 1.5px;
  }
  ${root} .thread-link-card {
    --k2-ew: 0.5px;
  }
  /* A message box with no Send button is as tall as one line of text; a
     radius over half that would draw a pointed end. */
  ${root} [data-composer-field]:not(:has(> [type="submit"])) {
    --k2-cr: min(var(--k2-r) / var(--corner-fit), (max(24px, 22px * var(--zen-text-scale, 1) + 8px) + 10px) / 2);
    ${CRP}: var(--k2-cr);
  }

  /* Cut: the element itself, or the layer that is its fill. The round corner
     just outside the curve never shows; borders and inset shadows run along
     it. */
  ${each(root, [fill, edged])},
  ${each(root, [lifted], "::before")} {
    clip-path: ${shape({ kind: "body" })};
    border-radius: calc(${R} * ${open}) !important;
  }
  ${each(root, windows)} {
    clip-path: ${shape({ kind: "trim" })};
    border-radius: calc(${R} * ${open}) !important;
  }
  ${each(root, onTop([fill]))} {
    clip-path: ${shape({ kind: "body" }, 0, 0)};
  }
  ${each(root, onTop([single, inlineBorder, clipping]))} {
    clip-path: ${shape({ kind: "trim" }, 0, 0)};
  }

  /* The Text Size slider's knob (28px; it can't have layers). */
  ${root} .zen-text-slider::-webkit-slider-thumb {
    clip-path: ${curveShape({ radius: 14, layer: { kind: "trim" }, strength: k })};
    border-radius: ${14 * open}px;
  }

  /* The layers' boxes. */
  ${each(root, [tile, lifted, bubble], "::before")},
  ${each(root, [edged, tile], "::after")} {
    content: "";
    position: absolute;
    inset: calc(-1 * var(--k2-ew));
    z-index: -1;
    pointer-events: none;
  }
  ${each(root, [tile, lifted, bubble])} {
    isolation: isolate;
  }

  /* Rims. */
  ${each(root, [edged, tile], "::after")} {
    clip-path: ${shape({ kind: "rim", width: 1 })};
  }
  ${each(root, [tile], "::after", top)} {
    clip-path: ${shape({ kind: "rim", width: 1 }, 0, 0)};
  }
  ${each(root, [edged, tile], "::after", ".k2-edge-2")} {
    clip-path: ${shape({ kind: "rim", width: 2 })};
  }
  ${each(root, [edged, tile])} {
    border-color: transparent !important;
  }
  /* A picture or card cuts its content itself. */
  ${each(root, [edged])} {
    overflow: visible !important;
  }
  ${each(root, [edged], "::after")} {
    z-index: 1;
    background: var(--k2-edge);
    opacity: var(--k2-edge-o, 1);
  }
  ${each(root, [tile], "::after")} {
    background: linear-gradient(var(--k2-edge), var(--k2-edge)), var(--k2-fill);
  }
  ${each(root, [tile], "::after", top)} {
    bottom: -2px;
  }

  /* Tiles. The fill starts half a pixel in from the edge, under the rim. */
  ${each(root, [tile])} {
    border-radius: calc(${R} * ${underlayRatio(k)}) !important;
    background: linear-gradient(var(--k2-fill), var(--k2-fill)) center / calc(100% - 1px) calc(100% - 1px) no-repeat border-box !important;
  }
  ${root} [data-composer-field] {
    overflow: visible;
  }
  ${each(dark, [tile], "", unshadowed)} {
    box-shadow: var(--k2-cast, var(--tile-shadow));
  }
  ${each(dark, [tile], "::before")} {
    /* The colour of --tile-sheen (palettes.test.ts keeps the two the same). */
    background: var(--color-ring-edge-strong);
    clip-path: ${shape({ kind: "highlight", inset: 1, offset: 1, tuck: 0.5 })};
  }
  ${each(light, [tile], "", unshadowed)} {
    box-shadow: none;
  }
  ${each(light, [tile], "::before")} {
    inset: calc(1px - var(--k2-ew));
    border-radius: calc(${R} * ${matchedRatio(k)} - 1px);
    box-shadow: var(--k2-cast-veil, ${VEIL_SHADOW});
  }

  /* A tile in the accent (index.css .k2-accent-tile): its light is on the rim,
     which is as wide as the light, so nothing else is drawn for it. */
  ${each(root, [tile], "::after", ".k2-accent-tile")} {
    background: var(--accent-light), var(--k2-fill);
    clip-path: ${shape({ kind: "rim", width: ACCENT_LIGHT_PX })};
  }
  ${each(dark, [tile], "::before", ":where(.k2-accent-tile, .k2-accent-flat)")} {
    content: none;
  }
  /* A filled button that isn't a tile: the light is its own background,
     under a layer of its fill that leaves the band showing. */
  ${root} .k2-filled-button {
    background: var(--accent-light) border-box, var(--k2-button);
  }
  ${root} .k2-filled-button::before {
    content: "";
    position: absolute;
    inset: calc(var(--accent-light-width) - var(--k2-bw));
    z-index: -1;
    pointer-events: none;
    background: var(--k2-button);
    clip-path: ${curveShape({ radius: `calc(${R} - ${ACCENT_LIGHT_PX}px)`, layer: { kind: "body" }, strength: k })};
  }
  ${root} .k2-filled-button::after {
    content: none;
  }

  /* Square at the bottom. */
  ${TOP_KEYS.map((key) => `${root} ${key}`).join(",\n  ")},
  ${each(root, [tile], "::before", top)} {
    border-bottom-left-radius: 0 !important;
    border-bottom-right-radius: 0 !important;
  }

  /* The patches. */
  ${each(root, [clipping, glass], "::after")} {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }
  ${each(root, [clipping], "::after")} {
    background: linear-gradient(var(--k2-edge), var(--k2-edge)), var(--k2-fill);
    clip-path: ${shape({ kind: "patch", width: 1 })};
  }
  ${each(root, [clipping], "::after", top)} {
    clip-path: ${shape({ kind: "patch", width: 1 }, 0, 0)};
  }
  ${each(root, [glass], "::after")} {
    background: var(--k2-edge);
    clip-path: ${shape({ kind: "patch", width: 0.5 })};
  }

  /* The rim of a switch's knob, off on a light palette. */
  ${root} .k2-switch-knob::after {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--switch-knob-edge);
    clip-path: ${shape({ kind: "patch", width: 1 })};
  }
  ${root} .k2-edge > .k2-switch-knob::after {
    background: none;
  }

  /* A fill with its own shadow. */
  ${each(root, [lifted])} {
    --k2-ew: 0px;
    border-radius: calc(${R} * ${underlayRatio(k)}) !important;
  }
  ${each(root, [lifted], "::before")} {
    background: var(--k2-fill);
  }

  /* A pill whose words can wrap (PillCurve.tsx): its empty first child is the
     size container, so half its height can be read. */
  ${root} .k2-pill-fit {
    isolation: isolate;
    border-color: transparent !important;
    border-radius: 999px !important;
    background: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }
  ${dark} .k2-pill-fit {
    box-shadow: none;
  }
  ${root} .k2-pill-curve {
    display: block;
    position: absolute;
    inset: -1px;
    z-index: -1;
    container-type: size;
    pointer-events: none;
  }
  ${root} .k2-pill-curve::before,
  ${root} .k2-pill-curve::after {
    --k2-cr: min(50cqh, 50cqw);
    ${CRP}: var(--k2-cr);
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--k2-fill);
    clip-path: ${shape({ kind: "body" })};
  }
  ${root} .k2-pill-curve::after {
    background: var(--k2-edge);
    clip-path: ${shape({ kind: "rim", width: 1 })};
  }
  ${root} .zen-glass > .k2-pill-curve {
    inset: -0.5px;
  }
  ${root} .zen-glass > .k2-pill-curve::before {
    -webkit-backdrop-filter: var(--k2-frost-filter);
    backdrop-filter: var(--k2-frost-filter);
  }
  ${root} .zen-glass > .k2-pill-curve::after {
    clip-path: ${shape({ kind: "rim", width: 0.5 })};
  }

  /* Picked: the ring is a layer, outside an element that isn't cut. */
  ${each(root, [ringed])} {
    border-radius: calc(${R} * ${underlayRatio(k)}) !important;
    box-shadow: none !important;
  }
  ${each(root, [ringed], "::after")} {
    content: "";
    position: absolute;
    inset: -4px;
    pointer-events: none;
    background: var(--k2-ring);
    clip-path: ${shape({ kind: "rim", width: 2, inset: -4 }, 4)};
  }
  ${each(root, [ringed], "::after", ':where([style*="--k2-ring-close"])')} {
    inset: -2px;
    background: var(--k2-ring-close);
    clip-path: ${shape({ kind: "rim", width: 2, inset: -2 }, 2)};
  }

  /* Bubbles. The corner under a tail is smaller (chatBubbles.css). */
  ${root} .k2-bubble {
    --k2-ew: 0px;
    --k2-cr: min(var(--k2-r) / var(--corner-fit), (22px * var(--zen-text-scale, 1) + 14px) / 2);
    ${CRP}: var(--k2-cr);
    background: none !important;
  }
  ${root} .k2-bubble::before {
    background: var(--k2-bubble);
    --k2-crr: var(--k2-cr);
    --k2-crl: var(--k2-cr);
    clip-path: ${curveShape({ radius: [R, R, "var(--k2-crr)", "var(--k2-crl)"], layer: { kind: "body" }, strength: k })};
  }
  ${root} .k2-bubble[data-tail="mine"]::before {
    --k2-crr: min(var(--k2-cr), var(--radius-bubble-tail) / var(--corner-fit));
  }
  ${root} .k2-bubble[data-tail="theirs"]::before {
    --k2-crl: min(var(--k2-cr), var(--radius-bubble-tail) / var(--corner-fit));
  }

  /* A file dragged over the message box: the accent ring around the curve,
     in place of the light or the shadow. The element's own shadow (inline)
     has its glow. */
${drop("armed", 1)}
${drop("hot", 2)}
  @media (prefers-reduced-transparency: reduce) {
    ${each(root, [tile, clipping])} {
      --k2-edge: var(--color-border);
    }
  }
}
`);
}

/** In each declaration, the first var(--k2-crp) reads --k2-cr itself: where
 *  --k2-cr is missing the value is invalid and dropped, as it was before
 *  --k2-crp, never drawn at the registered property's initial 0px. */
function keepValid(css: string): string {
  return css.replace(/^(\s*[\w-]+: )([^;\n]*var\(--k2-crp\)[^;\n]*;)$/gm, (_, head: string, value: string) => head + value.replace("var(--k2-crp)", "var(--k2-cr)"));
}

export const CURVE_SHEETS: Readonly<Record<string, string>> = {
  "src/styles/curve.css": curveSheet(),
};
