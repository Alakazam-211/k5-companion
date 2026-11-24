# src/shared

Files copied unchanged from the K2 desktop repo, so the phone and the desktop draw a Thread message the same way. Don't edit them here: a change comes from the K2 repo with a new version, and `src/components/chat/` tests check their checksums.

- `thread-render-corpus.json`: the shared rendering corpus (cases and expected tokens).
- `thread-emoji-lists.json`: the emoji presentation lists. They were generated once from the Unicode Character Database by K2's `scripts/gen-thread-emoji-lists.mjs` (in the K2 repo, not this one).
- `emoji-presentation.ts`: `presentEmoji` and `stripPresentation`, which read those lists.

The corpus and `emoji-presentation.ts` are the same owner's code, under this repo's licence. `thread-emoji-lists.json` is derived from the Unicode Character Database, © Unicode, Inc., under the Unicode License v3 (https://www.unicode.org/license.txt; see NOTICE.md).
