// The style sheet that draws Squircle's true curve (corners.ts engine
// `curve`), as text: the lasting answer for WebKits without `corner-shape`,
// which older iPhones keep. Generated, never edited by hand:
//
//   node --experimental-strip-types scripts/gen-curve-css.ts
//
// writes src/styles/curve.css and src/styles/curveStrong.css from this file;
// curveSheet.test.ts fails when they differ. The outlines come from
// src/lib/squircleShape.ts. No part of the app imports this module.
//
// An element takes the curve from its role (`--k2-r`, corners.css) and its
// material, with no elements of its own for it. Today's one material:
//
//   tile (.k2-tile)  the element keeps its fill, on a plain round corner
//                    that runs just inside the curve, and a dark palette's
//                    shadow; over that, `::before` is the light along the
//                    top and `::after` the rim, both cut to the curve. The
//                    rim is opaque (its see-through colour over the fill)
//                    and hides the fill's own edge. On Veil, which has no
//                    light along the top, `::before` casts the shadow: from
//                    the closest round corner, 1px in, so no gap shows
//                    between it and the rim.
//
// Nothing clips the element, so whatever hangs over its edge survives.

import { curveShape, DEFAULT_STRENGTH, matchedRatio, underlayRatio } from "../lib/squircleShape.ts";

/** Temporary, to compare: Diagnostics → Squircle corners → In between and
 *  Stronger. They only add curveStrong.css; the curve itself doesn't depend
 *  on them. */
export const COMPARED_STRENGTHS: readonly number[] = [1.8, 2];

/** The tiles that draw the curve: add one here (or a role, e.g.
 *  `[style*="var(--radius-card)"]`) and run the generator. So far the message
 *  box and its Send button. A pill must say its height (corners.css). */
export const CURVED_TILES: readonly string[] = ["[data-composer-field]", '[data-composer-field] > [type="submit"]'];
const TILES = `.k2-tile:where(${CURVED_TILES.join(", ")})`;
/** Veil's tile shadow (index.css; curveSheet.test.ts keeps the two the
 *  same), with 1px of spread for the 1px its box sits in. */
export const VEIL_SHADOW = "0 2px 5px 1px rgba(0, 0, 0, 0.08), 0 1px 1px 1px rgba(0, 0, 0, 0.06)";

/** Boxes among them that clip their content. The rim lies on the border,
 *  outside what `overflow: hidden` shows, so they stop clipping. */
const UNCLIPPED = "[data-composer-field]";

/** The radius, not above half the box. A message box with no Send button is
 *  as tall as one line of text. */
const R = "var(--k2-cr)";

function tileRules(root: string, k: number): string {
  const tile = `${root} ${TILES}`;
  const dark = `${root}:not([data-scheme="light"]) ${TILES}`;
  const light = `${root}[data-scheme="light"] ${TILES}`;
  return `  ${tile} {
    --k2-cr: calc(var(--k2-r) / var(--corner-fit));
    isolation: isolate;
    border-color: transparent !important;
    border-radius: calc(${R} * ${underlayRatio(k)}) !important;
    /* Half a pixel in from the edge, under the rim. */
    background: linear-gradient(var(--k2-fill), var(--k2-fill)) center / calc(100% - 1px) calc(100% - 1px) no-repeat border-box !important;
  }
  ${dark} {
    box-shadow: var(--tile-shadow);
  }
  ${light} {
    box-shadow: none;
  }
  ${root} ${UNCLIPPED} {
    overflow: visible;
  }
  ${root} ${UNCLIPPED}:not(:has(> [type="submit"])) {
    --k2-cr: min(var(--k2-r) / var(--corner-fit), (max(24px, 22px * var(--zen-text-scale, 1) + 8px) + 10px) / 2);
  }
  ${tile}::before,
  ${tile}::after {
    content: "";
    position: absolute;
    inset: -1px;
    z-index: -1;
    pointer-events: none;
  }
  ${dark}::before {
    /* The colour of --tile-sheen (palettes.test.ts keeps the two the same). */
    background: var(--color-ring-edge-strong);
    clip-path: ${curveShape({ radius: R, layer: { kind: "highlight", inset: 1, offset: 1, tuck: 0.5 }, strength: k })};
  }
  ${light}::before {
    inset: 0;
    border-radius: calc(${R} * ${matchedRatio(k)} - 1px);
    box-shadow: ${VEIL_SHADOW};
  }
  ${tile}::after {
    background: linear-gradient(var(--k2-edge), var(--k2-edge)), var(--k2-fill);
    clip-path: ${curveShape({ radius: R, layer: { kind: "rim", width: 1 }, strength: k })};
  }
  /* A file dragged over the message box: the accent ring around the curve,
     in place of the light or the shadow. The element's own shadow (inline)
     has its glow. */
${[
  ["armed", 1],
  ["hot", 2],
]
  .map(
    ([state, w]) => `  ${tile}[data-drop-target="${state}"][data-drop-target]::before {
    inset: -${Number(w) + 1}px;
    border-radius: 0;
    box-shadow: none;
    background: var(--color-accent);
    clip-path: ${curveShape({ radius: R, layer: { kind: "rim", width: Number(w), inset: -Number(w) }, strength: k, grow: Number(w) })};
  }`
  )
  .join("\n")}
  @media (prefers-reduced-transparency: reduce) {
    ${tile} {
      --k2-edge: var(--color-border);
    }
  }`;
}

/** One strength's whole sheet. */
export function curveSheet(k = DEFAULT_STRENGTH): string {
  const root = `html[data-corner-engine="plain"][data-corner-curve="${k}"]`;
  const note =
    k === DEFAULT_STRENGTH
      ? "Squircle's true curve, superellipse(1.6)"
      : `Temporary: a stronger squircle, superellipse(${k}), to compare
   (Diagnostics → Squircle corners). To remove it: this file, its @import in
   index.css, and COMPARED_STRENGTHS in src/theme/curveSheet.ts`;
  return `/* ${note}. Generated by
   scripts/gen-curve-css.ts from src/theme/curveSheet.ts: don't edit.
   Without clip-path: shape() (before iOS 18.4) none of it applies, and the
   corners stay Plain's (corners.css). */
@layer components {
  /* Under Tailwind's utilities and inline styles: a tile with a position of
     its own keeps it. */
  ${root} ${TILES} {
    position: relative;
  }
}
@supports (clip-path: shape(from 0px 0px, line to 1px 1px)) {
${tileRules(root, k)}
}
`;
}

export const CURVE_SHEETS: Readonly<Record<string, string>> = {
  "src/styles/curve.css": curveSheet(),
  "src/styles/curveStrong.css": COMPARED_STRENGTHS.map((k) => curveSheet(k)).join("\n"),
};
