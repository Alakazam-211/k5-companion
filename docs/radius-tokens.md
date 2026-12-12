# Radius tokens and the corner shape

Every rounded corner in the app reads a **role**: a named token such as `--radius-card`.
The roles live in `src/styles/corners.css`. Their table, with what each is for, is `RADIUS_ROLES` in `src/theme/corners.ts`.
The names are K2 desktop Glass's (`styles/glass/tokens.json`, groups `radius` and `corner`), so one vocabulary covers both apps.

## How a role is built

- There is one knob, `--radius-base` (16px).
- Each role is `calc(var(--radius-base) * factor)`. At 16px every role is exactly the px the phone drew before it had roles.
- Containers (`box`, `group`, `sheet`, `card`, `field-multiline`) also multiply by `--corner-comp`. It is 1 under Round and 1.5 under Squircle, so a squircle cuts in about as far as today's round corner (box 16 → 24, card 12 → 18, text boxes 12 → 18). Controls and menus keep their size.
- Shapes are constants: `pill` (999px, a capsule), `avatar` (50%: avatars, round buttons, count badges) and `circle` (50%, a real circle that stays one under Squircle: dots and any mark with no text, spinners, rings).
- `avatar` is a percentage, so it is for squares only: on anything else it draws an oval. A test checks it.

| Role | px | Use |
|---|---|---|
| `box` | 16 | tiles, drawers, big cards |
| `group`, `sheet` | 14 | Settings groups; bottom sheets (top corners only) |
| `card`, `field-multiline` | 12 | small cards; text boxes |
| `menu`, `field` | 22 | menus; one-line fields |
| `composer`, `drawer` | 20, 15 | the message box; the drawer behind it (top only) |
| `row` | 10 | rows in a menu or drawer: the box less 6px |
| `bubble`, `bubble-tail` | 18, 14 | chat bubbles; the corner under a tail |
| `button` | 12 | sheet and form buttons |
| `control` | 10 | small buttons, segments, drawer rows |
| `chip`, `tag`, `mark` | 8, 6, 4 | chips and thumbnails; tags; tiny marks |

## Writing a corner

- Inline: `borderRadius: "var(--radius-card)"`. Per corner: `borderTopLeftRadius: "var(--radius-sheet)"`.
- Tailwind: `rounded-card`, `rounded-pill`, `rounded-avatar`, `rounded-circle` (`@utility` in corners.css). Tailwind's own `rounded`, `rounded-lg`, `rounded-full` and so on are not used.
- A style sheet: `border-radius: var(--radius-card)`. Also add the class to the class hooks in corners.css (the block above "Squircle"), or `native` and `mask` won't see it.
- A corner inside another one is the outer corner less the gap, so the two run parallel and the inner is never the rounder: `calc(var(--radius-control) - 2px)`. A segment in its track, or a switch's knob, is a pill with the class `k2-pill-in` and the gap between the two edges as `--k2-gap` (2.5px if unsaid).
- An odd size with no role: `calc(var(--radius-base) * 1.25 * var(--corner-own))` for a container, `var(--corner-fit)` in place of `--corner-own` for anything else.
- Some corners are not all four. A sheet's role already rounds only the top. Elsewhere, set `--k2-r` inline to the mask's four side widths (top, right, bottom, left), e.g. `["--k2-r" as string]: "var(--radius-card) var(--radius-card) 0px var(--radius-card)"`.
- Never write a px literal. `src/theme/radiusRatchet.test.ts` counts hard-coded radii per file against `src/theme/radius-allowlist.json`, and a count may only go down. Count them with `node --experimental-strip-types scripts/radius-scan.ts [file…]`. What's left on the allowlist is geometry (animations, canvas), art, the terminal, the call kit and documents in their own frame.

## Changing corners later

- **Everything rounder or squarer:** change `--radius-base` in corners.css.
- **One kind of thing:** change that role's factor in corners.css and in `RADIUS_ROLES`. The test pins the two together.
- **Plain's fit:** `MATCH` in the shared file (below). `CORNER_PLAIN` reads it, and `--corner-fit-plain` is in `src/styles/cornerFit.css`, which is generated from it. It belongs to k 1.6; a new k needs a new fit.
- **Squircle's strength:** `K` in the shared file, and `--corner-k` (native) in corners.css; a test keeps the two the same. Regenerate, never hand-edit a path.
- **How much containers grow under Squircle:** `--corner-comp-squircle` and `CORNER_COMP_SQUIRCLE`.

## The curve's maths is one shared file

`src/shared/shape-calc.mjs` ("shape calculator") has the curve, its numbers, the matched corner, the outlines as SVG and as CSS `shape()`, the drawing of a picture and the hold on Apple's own corners. The desktop app has the same file. It comes as four files, word for word: `shape-calc.mjs`, `.d.mts`, `.golden.json` and `.test.ts`. Never change a byte of them here; a change goes to the file's owner and comes back as a new version. `src/theme/shapeCalc.guard.test.ts` checks them against `src/shared/shape-calc.sums`, and fails if one of the curve's numbers is typed anywhere else in `src/`.

To take a new version, from a folder with the four files and their checksums (`sums`):

```sh
NEW=/path/to/the/new/version
(cd "$NEW" && shasum -a 256 -c sums) && cp "$NEW"/shape-calc.* src/shared/ && cp "$NEW/sums" src/shared/shape-calc.sums \
  && node --experimental-strip-types scripts/gen-curve-css.ts
```

The last command writes the generated style sheets again (`curve.css`, `cornerFit.css`). Then run the tests, look at Squircle, and commit it all together.

## Corner shape: Round | Squircle

Settings → Themes → Corner shape. Round is the default and today's look. The choice is per device, under desktop's key `k2.choice.glass.corner-shape`.
`src/theme/corners.ts` stamps `data-corners="round|squircle"` on `<html>`, and under Squircle also `data-corner-engine`:

- **`native`:** the engine has `corner-shape` (Android's Chromium). iOS gets it in 27.3, but `HOLD_APPLE_NATIVE` in the shared file keeps it off there until Squircle has been checked on a 27.3 iPhone; a version of that file with it off turns it on. (Server settings → Diagnostics → Apple's own squircles lifts it on one phone.) Every element with a role gets `corner-shape: superellipse(var(--corner-k))`, as on desktop.
- **`curve`:** every other engine with `clip-path: shape()` (iOS 18.4), and only where `src/styles/curve.css` draws it: so far the message box and its Send button. It is `plain` (the attribute says so) plus `data-corner-curve="1.6"`, so everything it doesn't draw is Plain's. See "The true curve" below.
- **`plain`:** the rest, so iPhones before iOS 18.4, and every shape `curve` doesn't draw yet. `border-radius` alone, at `CORNER_PLAIN` (0.723, `--corner-fit-plain`) of the squircle's radius. That round corner stays within 0.0104 r of the curve: 0.25px at r 24. Borders, shadows, focus rings, blur and clipping work as in Round.
  - A pill needs 0.723 of half its height, and CSS can't read a height. An inline `height` or `minHeight` is matched from a list in corners.css (a test checks the list). Where the content fixes the height instead, say it: `["--k2-pill-h" as string]: "33px"`. A pill that is always one line takes the class `k2-pill-line`, with its vertical padding and borders as `--k2-pill-pad` (2px if unsaid); that uses the `lh` unit, so before iOS 16.4 it stays a capsule. Any other pill, one that can wrap above all, stays a full capsule.
- **`mask`:** kept only to compare with `plain`, behind Server settings → Diagnostics → Squircle by mask. One SVG from `src/lib/squircleSvg.ts` (the shared file's curve) is 9-sliced at the element's radius.
  - A mask clips an element's border, shadow, outline and anything over its edge. So tiles and glass paint a masked layer behind their content (`--k2-fill`, `--k2-edge`), an outlined button is `.k2-edge`, and everything else with an edge stays round.

### The true curve

The lasting fallback for iPhones whose WebKit has no `corner-shape`: they keep it for good. The order is native (where supported and not held back), then `shape()`, then Plain.

- **The outline** is `curveShape()` in the shared file, which the app imports through `src/lib/squircleShape.ts`: radius, layer (body, highlight, rim) and strength in, a `shape()` string out.
- **Big pictures** (`TRUE_CURVE_MIN_PX`, 48px, and up) draw their own curve: `src/zen/GlassPicture.tsx`, from the shared file's `avatarLayers()` and `avatarShadowBox()`, wherever Squircle isn't native.
- **The style sheets** `src/styles/curve.css` and `curveStrong.css` are generated: edit `src/theme/curveSheet.ts`, then run `node --experimental-strip-types scripts/gen-curve-css.ts`. A test fails when they differ.
- **A tile** (`.k2-tile`) needs no elements for it. It keeps its fill, on a round corner just inside the curve. `::before` is the light along the top (on Veil, which has none, the shadow) and `::after` the rim, cut to the curve. The tile itself is never clipped, so what hangs over its edge stays.
- **To draw another tile or role:** add its selector to `CURVED_TILES` in `curveSheet.ts`, run the generator, and look at it in both schemes. The radius comes from the role (`--k2-r`), so it needs no outline of its own. Check three things first: `::before` and `::after` are free; its fill is opaque (an inline background says it again as `--k2-fill`); its radius is at most half its shorter side, because `shape()` doesn't clamp.
- A tile with `overflow: hidden` would cut its own rim off, so the message box stops clipping; its text field scrolls by itself.
- **Temporary:** Server settings → Diagnostics → Squircle corners switches Simple (`plain`), True curve, In between (`superellipse(1.8)`) and Stronger (`superellipse(2)`); the last two are `curveStrong.css`. Removing it takes that row, `CurveChoice` and its key in `corners.ts`, `COMPARED_STRENGTHS` and `curveStrong.css`; the curve stays.

Opt an element out with `data-corner-skip`. The glass pieces in a chat's header (`[data-glass-shape]`) are left out of these rules too: they merge into one drawn shape, and `src/zen/glassMerge.ts` draws it with the same curve, on every engine. The terminal and the call kit (`.sew-kit`) have their own corners.
