// Terminal paste: clipboard text → the bytes a terminal writes to the PTY.
//
// Two modes, the rules real terminals use:
//   • bracketed (the app turned on DECSET 2004): line breaks become \r
//     (xterm.js prepareTextForTerminal), ESC and ^C are stripped
//     (Alacritty's paste, the emulator K2's daemon runs) so no pasted
//     byte can close the bracket early or interrupt, then the text is
//     wrapped in ESC[200~ … ESC[201~.
//   • plain (mode off, or not known): desktop K2's rule. Its terminal
//     sends clipboard text as is through the grid socket's `input`
//     (K2 src/renderer/kessel-term/TerminalPane.tsx, pasteText), and the
//     daemon's own injector sends LF line breaks unbracketed
//     (crates/k2-daemon/src/workspace_msg.rs inject_framed_locked). So
//     line breaks become \n (CRLF and lone CR folded in): a shell runs
//     each line as xterm's \r would, and an agent TUI that has bracketed
//     paste on but gets no bracket reads \n (Ctrl+J) as a new line, not
//     as submit. ESC is still stripped (the daemon's sanitize_inject_text
//     rule): a paste is text, never keys.
//
// The phone can't know the mode today: K2's k1 frame carries only
// mouseReport / sgrMouse / altScreen (K2 crates/k2-term-wire/src/k1.rs,
// src/kessel/gridWire.ts here). The terminal page pastes plain.
//
// Large pastes go out in chunks, each its own grid-socket `input` frame,
// cut on code-point boundaries (a lone surrogate would break the JSON on
// the server). The cap keeps a paste inside the socket's offline buffer
// (OUTBOUND_BUFFER_CAP frames, src/kessel/softResync.ts) so no chunk is
// ever dropped while it reconnects.
//
// Pure + Node-testable.

export const BRACKETED_PASTE_START = '\x1b[200~'
export const BRACKETED_PASTE_END = '\x1b[201~'

/** Characters per grid-socket `input` frame. */
export const PASTE_CHUNK_CHARS = 16 * 1024
/** Longest paste the phone sends (16 frames). */
export const MAX_PASTE_CHARS = 256 * 1024

export type TerminalPasteOptions = {
  /** The app has bracketed paste on (DECSET 2004). */
  readonly bracketed?: boolean
}

/** The bytes a terminal sends for pasting `text`. Empty when nothing is
 *  left to paste. */
export function encodeTerminalPaste(text: string, opts: TerminalPasteOptions = {}): string {
  if (opts.bracketed) {
    const body = text.replace(/[\x1b\x03]/g, '').replace(/\r?\n/g, '\r')
    if (body.length === 0) return ''
    return BRACKETED_PASTE_START + body + BRACKETED_PASTE_END
  }
  return text.replace(/\x1b/g, '').replace(/\r\n?/g, '\n')
}

/** Split `bytes` into chunks of at most `size` UTF-16 units, never
 *  between the two halves of a surrogate pair. */
export function chunkPasteBytes(bytes: string, size = PASTE_CHUNK_CHARS): string[] {
  const chunks: string[] = []
  let at = 0
  while (at < bytes.length) {
    let end = Math.min(at + size, bytes.length)
    if (end < bytes.length && end > at + 1) {
      const code = bytes.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    chunks.push(bytes.slice(at, end))
    at = end
  }
  return chunks
}

export type TerminalPastePlan =
  | { readonly kind: 'empty' }
  | { readonly kind: 'too-long' }
  | { readonly kind: 'send'; readonly chunks: readonly string[] }

/** Encode `text` and cut it into socket frames, or say why not. */
export function planTerminalPaste(text: string, opts: TerminalPasteOptions = {}): TerminalPastePlan {
  const bytes = encodeTerminalPaste(text, opts)
  if (bytes.length === 0) return { kind: 'empty' }
  if (bytes.length > MAX_PASTE_CHARS) return { kind: 'too-long' }
  return { kind: 'send', chunks: chunkPasteBytes(bytes) }
}

export type ClipboardReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'empty' | 'denied' | 'unavailable' }

type ClipboardReader = { readText?: () => Promise<string> }

/** Read the clipboard's text. Call it INSIDE the tap: readText() starts
 *  synchronously here, so WebKit sees the user gesture and shows its
 *  Paste prompt. Never throws. */
export async function readClipboardText(
  clip: ClipboardReader | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
): Promise<ClipboardReadResult> {
  if (!clip || typeof clip.readText !== 'function') return { ok: false, reason: 'unavailable' }
  try {
    const text = await clip.readText()
    if (typeof text !== 'string' || text.length === 0) return { ok: false, reason: 'empty' }
    return { ok: true, text }
  } catch {
    return { ok: false, reason: 'denied' }
  }
}
