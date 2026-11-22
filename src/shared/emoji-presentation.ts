// Emoji presentation for chat text (render only).
//
// Whether a character draws as a colour emoji or a flat glyph depends on the
// OS and the font, so the drawn text pins it both ways:
//   - an emoji that defaults to TEXT presentation (Emoji=Yes,
//     Emoji_Presentation=No: ⏸ ⏭ ▶ ☑ ✔ ⚠ ☀ ✏ ❤ …) gets U+FE0F (VS16), so it
//     draws as an emoji beside full-colour ones like ✅;
//   - a character in the text set (`EMOJI_KEEP_TEXT`) gets U+FE0E (VS15), so
//     it stays text even where the platform would draw it as an emoji;
//   - keycap bases (0–9, # and *) get nothing: digits stay byte-identical,
//     and a bare base is text everywhere;
//   - a character that already carries FE0E or FE0F is left alone.
// The stored text, Copy, replies, search and the stash keep the characters
// as sent; only the drawn text goes through `presentEmoji`.
//
// The lists are data (src/shared/thread-emoji-lists.json, built once from
// Unicode data by scripts/gen-thread-emoji-lists.mjs). Nothing here asks the
// JS engine's Unicode tables at run time, so engines on different Unicode
// versions draw the same message alike. Pure, with no imports but the lists,
// so another client can copy it (and the JSON) as is.

import lists from '@shared/thread-emoji-lists.json'

/** The lists' version: bumped whenever the rules or the lists change, so
 *  clients that copy them can tell whether they match. */
export const EMOJI_PRESENTATION_VERSION: number = lists.version

/** Code points (sorted) that stay TEXT even though they could be emoji: they
 *  read as typography in prose (©, ™, arrows, small squares), and ↩ is the
 *  Thread's reply marker. ▶ and ◀ are not here: they are wanted as emoji.
 *  The phone's Thread uses this same set, so both platforms draw them alike. */
export const EMOJI_KEEP_TEXT: readonly number[] = Object.freeze([...lists.vs15])

/** Draw as emoji: text-default emoji (Extended_Pictographic, Emoji=Yes,
 *  Emoji_Presentation=No) less the text set and the keycap bases. */
const AS_EMOJI: ReadonlySet<number> = new Set(lists.vs16)
const AS_TEXT: ReadonlySet<number> = new Set(lists.vs15)
/** Nothing below this can change (a cheap skip for plain ASCII). */
const LOWEST = Math.min(...lists.vs16, ...lists.vs15)

const VS15 = 0xfe0e
const VS16 = 0xfe0f

/** Leave the character alone when a selector already follows it, or a
 *  skin-tone modifier (that sequence is emoji already, and a selector between
 *  them would split it). */
function settled(next: number | undefined): boolean {
  return next === VS15 || next === VS16 || (next !== undefined && next >= 0x1f3fb && next <= 0x1f3ff)
}

/** `text` with each listed character pinned: U+FE0F after one that should
 *  draw as an emoji, U+FE0E after one in the text set. Keycap bases (0–9, #
 *  and *) are in neither list and never change. Every other character is
 *  kept as is; text with nothing to change comes back as the same string. */
export function presentEmoji(text: string): string {
  let out = ''
  let from = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const next = i + (cp > 0xffff ? 2 : 1)
    if (cp >= LOWEST) {
      const sel = AS_EMOJI.has(cp) ? '\uFE0F' : AS_TEXT.has(cp) ? '\uFE0E' : ''
      if (sel && !settled(text.codePointAt(next))) {
        out += text.slice(from, next) + sel
        from = next
      }
    }
    i = next
  }
  return from === 0 ? text : out + text.slice(from)
}

/** `text` with a U+FE0E or U+FE0F removed wherever it directly follows a
 *  listed character: what `presentEmoji` adds, taken back out. Text copied or
 *  quoted from a selection of drawn Thread text goes through this, so it
 *  carries the characters as sent. Text with nothing to remove comes back as
 *  the same string. */
export function stripPresentation(text: string): string {
  let out = ''
  let from = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const next = i + (cp > 0xffff ? 2 : 1)
    i = next
    if (cp < LOWEST || !(AS_EMOJI.has(cp) || AS_TEXT.has(cp))) continue
    const sel = text.codePointAt(next)
    if (sel !== VS15 && sel !== VS16) continue
    out += text.slice(from, next)
    from = next + 1
    i = next + 1
  }
  return from === 0 ? text : out + text.slice(from)
}
