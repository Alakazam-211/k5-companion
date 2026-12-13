# Radius tokens and the corner shape

Every rounded corner in the app reads a **role**: a named token such as `--radius-card`.
The roles live in `src/styles/corners.css`. Their table, with what each is for, is `RADIUS_ROLES` in `src/theme/corners.ts`.
The names are K2 desktop Glass's (`styles/glass/tokens.json`, groups `radius` and `corner`), so one vocabulary covers both apps.

## How a role is built

- There is one knob, `--radius-base` (16px).
- Each role is `calc(var(--radius-base) * factor)`. At 16px every role is exactly the px the phone drew before it had roles.
- Containers (`box`, `group`, `sheet`, `card`, `field-multiline`) also multiply by `--corner-comp`. It is 1 under Round and 1.5 under Squircle, so a squircle cuts in about as far as today's round corner (box 16 → 24, card 12 → 18, text boxes 14 → 21). Controls and menus keep their size.
- Shapes are constants: `pill` (999px, a capsule), `avatar` (50%: avatars, round buttons, count badges) and `circle` (50%, a real circle that stays one under Squircle: dots and any mark with no text, spinners, rings).
- `avatar` is a percentage, so it is for squares only: on anything else it draws an oval. A test checks it.

| Role | px | Use |
|---|---|---|
| `box` | 16 | tiles, drawers, big cards |
| `group`, `sheet` | 14 | Settings groups; bottom sheets (top corners only) |
| `field-multiline` | 14 | every text box of several lines (12 on the desktop) |
| `card` | 12 | small cards |
| `menu` | 22 | menus |
| `composer`, `drawer` | 20, 15 | the message box; the drawer behind it (top only) |
| `row` | 10 | rows in a menu or drawer: the box less 6px |
| `bubble`, `bubble-tail` | 18, 14 | chat bubbles; the corner under a tail |
| `control` | 10 | rows in a list, code blocks, tips; never a button you press |
| `chip`, `tag`, `mark` | 8, 6, 4 | chips and thumbnails; tags; tiny marks |

### Buttons and fields

- **A button you press is a pill**, at every size, in Round and Squircle: main, quiet and destructive alike, so a pair always matches.
- **A field of one line is a pill**, its words 16px in from both ends. An icon or button inside it sits 16px from the edge or centered in the round end, and keeps its 44px tap area.
- **A text box of several lines** has one softer corner everywhere (`field-multiline`), also one that starts as one line and grows.
- What only looks like a button keeps its own: rows, menu items, icon tiles, swatches, two-line choices. They are listed by name in `src/theme/pillButtons.test.ts`, which fails on any other button or field that isn't a pill.
- **A switch between a few choices** is a pill with pills inside it (`k2-pill-in`, below).

## Writing a corner

- Inline: `borderRadius: "var(--radius-card)"`, with the role said beside it as `data-radius="card"` (several: `data-radius="card pill"`; one that comes and goes: `data-radius={on ? "group" : undefined}`). Per corner: `borderTopLeftRadius: "var(--radius-sheet)"` and `data-radius="sheet"`. The style sheets find a role by that mark, never by searching every element's style (`src/theme/selectorKeys.test.ts` says why); `src/theme/radiusMarks.test.ts` fails on a style without its mark or a mark without its style.
- Tailwind: `rounded-card`, `rounded-pill`, `rounded-avatar`, `rounded-circle` (`@utility` in corners.css). Tailwind's own `rounded`, `rounded-lg`, `rounded-full` and so on are not used. A role class used for the first time goes in `USED_ROLE_CLASSES` (curveSheet.ts) and corners.css's hooks; a test says so.
- A style sheet: `border-radius: var(--radius-card)`. Also add the class to the class hooks in corners.css (the block above "Squircle"), or Squircle won't see it.
- A corner inside another one is the outer corner less the gap, so the two run parallel and the inner is never the rounder: `calc(var(--radius-control) - 2px)`. A segment in its track, or a switch's knob, is a pill with the class `k2-pill-in` and the gap between the two edges as `--k2-gap` (2.5px if unsaid).
- An odd size with no role: `calc(var(--radius-base) * 1.25 * var(--corner-own))` for a container, `var(--corner-fit)` in place of `--corner-own` for anything else.
- Some corners are not all four. A sheet's role already rounds only the top. With another role, round the top two and add `data-corner-top`.
- Never write a px literal. `src/theme/radiusRatchet.test.ts` counts hard-coded radii per file against `src/theme/radius-allowlist.json`, and a count may only go down. Count them with `node --experimental-strip-types scripts/radius-scan.ts [file…]`. What's left on the allowlist is geometry (animations, canvas), art, the terminal, the call kit and documents in their own frame.

## Changing corners later

- **Everything rounder or squarer:** change `--radius-base` in corners.css.
- **One kind of thing:** change that role's factor in corners.css and in `RADIUS_ROLES`. The test pins the two together.
- **Plain's fit:** `MATCH` in the shared file (below). `CORNER_PLAIN` reads it, and `--corner-fit-plain` is in `src/styles/cornerFit.css`, which is generated from it. It belongs to k 1.6; a new k needs a new fit.
- **Squircle's strength:** `K` in the shared file, and `--corner-k` (native) in corners.css; a test keeps the two the same. Regenerate, never hand-edit a path.
- **How much containers grow under Squircle:** `--corner-comp-squircle` and `CORNER_COMP_SQUIRCLE`.

## The curve's maths is one shared file

`src/shared/shape-calc.mjs` ("shape calculator") has the curve, its numbers, the matched corner, the outlines as SVG and as CSS `shape()`, the drawing of a picture and the hold on Apple's own corners. The desktop app has the same file. It is at version 1.2.1 and comes as four files, word for word: `shape-calc.mjs`, `.d.mts`, `.golden.json` and `.test.ts`. Never change a byte of them here; a change goes to the file's owner and comes back as a new version. `src/theme/shapeCalc.guard.test.ts` checks them against `src/shared/shape-calc.sums`, and fails if one of the curve's numbers is typed anywhere else in `src/`.

To take a new version, from a folder with the four files (compare their checksums with the ones its owner gives):

```sh
NEW=/path/to/the/new/version
cp "$NEW"/shape-calc.* src/shared/ && (cd src/shared && shasum -a 256 shape-calc.mjs shape-calc.d.mts shape-calc.golden.json shape-calc.test.ts > shape-calc.sums) \
  && node --experimental-strip-types scripts/gen-curve-css.ts
```

The last command writes the generated style sheets again (`curve.css`, `cornerFit.css`). Then run the tests, look at Squircle, and commit it all together.

## Corner shape: Round | Squircle

Settings → Themes → Corner shape. Round is the default and today's look. The choice is per device, under desktop's key `k2.choice.glass.corner-shape`.
`src/theme/corners.ts` stamps `data-corners="round|squircle"` on `<html>`, and under Squircle also `data-corner-engine`:

- **`native`:** the engine has `corner-shape` (Android's Chromium). iOS gets it in 27.3, but `HOLD_APPLE_NATIVE` in the shared file keeps it off there until Squircle has been checked on a 27.3 iPhone; a version of that file with it off turns it on. (Server settings → Diagnostics → Apple's own squircles lifts it on one phone.) Every element with a role gets `corner-shape: superellipse(var(--corner-k))`, as on desktop.
- **`curve`:** every other engine with `clip-path: shape()` (iOS 18.4). It is `plain` (the attribute says so) plus `data-corner-curve="1.6"`, so anything it can't draw is Plain's. See "The true curve" below.
- **`plain`:** the rest, so iPhones before iOS 18.4. `border-radius` alone, at 0.723 (`CORNER_PLAIN`, `--corner-fit-plain`) of the squircle's radius. That round corner stays within 0.0104 r of the curve: 0.25px at r 24. Borders, shadows, focus rings, blur and clipping work as in Round.
  - A pill needs 0.723 of half its height, and CSS can't read a height. An inline `height` or `minHeight` is matched from a list in corners.css (a test checks the list). Where the content fixes the height instead, say it: `["--k2-pill-h" as string]: "33px"`. A pill that is always one line takes the class `k2-pill-line`, with its vertical padding and borders as `--k2-pill-pad` (2px if unsaid); that uses the `lh` unit, so before iOS 16.4 it stays a capsule. Any other pill, one that can wrap above all, stays a full capsule.

### The true curve

The lasting fallback for iPhones whose WebKit has no `corner-shape`: they keep it for good. The order is native (where supported and not held back), then `shape()`, then Plain.

- **The outline** is `curveShape()` in the shared file, which the app imports through `src/lib/squircleShape.ts`: radius, layer (body, highlight, rim) and strength in, a `shape()` string out. Its `trim` is one clip for what can't be taken apart, on an element that keeps a round corner of `hostRatio()` of the radius; its `patch` puts the rim back where the trim thins it.
- **Pictures** draw their own curve: `src/zen/GlassPicture.tsx`, from the shared file's `avatarLayers()` and `avatarShadowBox()`. Beside Plain's corners, only from `TRUE_CURVE_MIN_PX` (48px) up.
- **The style sheet** `src/styles/curve.css` is generated: edit `src/theme/curveSheet.ts`, then run `node --experimental-strip-types scripts/gen-curve-css.ts`. A test fails when they differ.
- **An element needs nothing of its own** beyond its role's mark. The radius comes from its role and the drawing from its material, which the sheet reads from its class and inline style. Every selector starts from a key of its own (a class, a tag or a data attribute), so WebKit tries a rule only on the elements that carry it; what follows the key may test the inline style. The materials, and how each is drawn, are at the top of `curveSheet.ts`. One can be held back: take it out of `DRAWN`.

When you add or change a rounded thing:

- An inline `background` on a `.k2-tile`, or on a fill with an outer `boxShadow`, is said again as `--k2-fill`. Without it the element keeps Plain's corners.
- A picked ring around something is `--k2-ring` (2px away) or `--k2-ring-close`, beside the box-shadow Round uses.
- A pill says its height (an inline height, `--k2-pill-h`, or `k2-pill-line`), or it is drawn for its line of text alone. `shape()` doesn't clamp: a radius over half the height draws a point.
- A pill whose words can wrap has the class `k2-pill-fit` and `<PillCurve />` as its first child.
- A corner inside another one: `--k2-in`, the gap. Only the top corners, with a role other than a sheet's: `data-corner-top`.
- A badge over the edge of glass stands beside it, not inside: the cut draws a hairline through it.
- A button that is only a frame for a picture (nothing of its own painted) has `data-corner-bare`: the cut would take the picture's shadow off.
- A menu scrolls inside its glass, in a child.
- A tile has `overflow: hidden` only if its content paints its corners.
- **Temporary:** Server settings → Diagnostics → Squircle corners switches between Simple (`plain`) and True curve. It goes, with `CurveChoice` and its key in `corners.ts`, once the owner has approved every shape; the curve stays.

Opt an element out with `data-corner-skip`. The glass pieces in a chat's header (`[data-glass-shape]`) are left out of these rules too: they merge into one drawn shape, and `src/zen/glassMerge.ts` draws it with the same curve, on every engine. The terminal and the call kit (`.sew-kit`) have their own corners.
