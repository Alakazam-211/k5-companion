# Radius tokens and the corner shape

Every rounded corner in the app reads a **role**: a named token such as `--radius-card`.
The roles live in `src/styles/corners.css`. Their table, with what each is for, is `RADIUS_ROLES` in `src/theme/corners.ts`.
The names are K2 desktop Glass's (`styles/glass/tokens.json`, groups `radius` and `corner`), so one vocabulary covers both apps.

## How a role is built

- There is one knob, `--radius-base` (16px).
- Each role is `calc(var(--radius-base) * factor)`. At 16px every role is exactly the px the phone drew before it had roles.
- Containers (`box`, `group`, `sheet`, `card`) also multiply by `--corner-comp`. It is 1 under Round and 1.5 under Squircle, so a squircle cuts in about as far as today's round corner. `field-multiline` goes from 12 to 16 under Squircle.
- Shapes are constants: `pill` (999px, a capsule), `avatar` (50%: avatars, round buttons, status dots) and `circle` (50%, a real circle that stays one under Squircle: spinners, rings, radio dots).

| Role | px | Use |
|---|---|---|
| `box` | 16 | tiles, drawers, big cards |
| `group`, `sheet` | 14 | Settings groups; bottom sheets (top corners only) |
| `card`, `field-multiline` | 12 | small cards; text boxes |
| `menu`, `field` | 22 | menus; one-line fields |
| `composer` | 20 | the message box |
| `bubble`, `bubble-tail` | 18, 14 | chat bubbles; the corner under a tail |
| `button` | 12 | sheet and form buttons |
| `control` | 10 | small buttons, segments, drawer rows |
| `chip`, `tag`, `mark` | 8, 6, 4 | chips and thumbnails; tags; tiny marks |

## Writing a corner

- Inline: `borderRadius: "var(--radius-card)"`. Per corner: `borderTopLeftRadius: "var(--radius-sheet)"`.
- Tailwind: `rounded-card`, `rounded-pill`, `rounded-avatar`, `rounded-circle` (`@utility` in corners.css). Tailwind's own `rounded`, `rounded-lg`, `rounded-full` and so on are not used.
- A style sheet: `border-radius: var(--radius-card)`. Also add the class to the class hooks in corners.css (the block above "Squircle"), or Squircle won't see it.
- A corner inside another one: `calc(var(--radius-box) - 4px)`.
- Some corners are not all four. A sheet's role already rounds only the top. Elsewhere, set `--k2-r` inline to the mask's four side widths (top, right, bottom, left), e.g. `["--k2-r" as string]: "var(--radius-card) var(--radius-card) 0px var(--radius-card)"`.
- Never write a px literal. `src/theme/radiusRatchet.test.ts` counts hard-coded radii per file against `src/theme/radius-allowlist.json`, and a count may only go down. Count them with `node --experimental-strip-types scripts/radius-scan.ts [file…]`. What's left on the allowlist is geometry (animations, canvas), art, the terminal, the call kit and documents in their own frame.

## Changing corners later

- **Everything rounder or squarer:** change `--radius-base` in corners.css.
- **One kind of thing:** change that role's factor in corners.css and in `RADIUS_ROLES`. The test pins the two together.
- **Squircle's strength:** `--corner-k` (native) and `SUPERELLIPSE_1_6` in `src/lib/squircleSvg.ts` (the mask's curve). Keep them the same k.
- **How much containers grow under Squircle:** `--corner-comp-squircle` and `CORNER_COMP_SQUIRCLE`.

## Corner shape: Round | Squircle

Settings → Themes → Corner shape. Round is the default and today's look. The choice is per device, under desktop's key `k2.choice.glass.corner-shape`.
`src/theme/corners.ts` stamps `data-corners="round|squircle"` on `<html>`, and under Squircle also `data-corner-engine`:

- **`native`:** the engine has `corner-shape` (Android's Chromium, future iOS). Every element with a role gets `corner-shape: superellipse(var(--corner-k))`, as on desktop.
- **`mask`:** iPhone WebKit today. Each element with a role gets a squircle mask, `-webkit-mask-box-image` 9-slicing one SVG at the element's radius (`--k2-r`, set per role by corners.css). A pill or an avatar clamps to half its short side, as border-radius does. The SVG comes from `src/lib/squircleSvg.ts`, which draws superellipse(1.6) as two cubics per corner, within 0.004px.
  - A mask clips the element's border, so tiles, glass and avatar rims redraw their edge as a squircle ring (a `::after` masked to a ring, painted in `--k2-edge`).
  - Chat bubbles paint their colour on a masked `::before`, so the tail outside the box isn't cut off.
  - Known losses: an outer `box-shadow` on a masked element is clipped; hairline borders outside tiles, glass and avatars fade out along the curve; the header's merged glass stays round.
- Neither: the row is hidden and the app stays Round.

Opt an element out with `data-corner-skip` (its subtree too). The terminal uses px literals and the call kit (`.sew-kit`) its own tokens, so neither changes.
