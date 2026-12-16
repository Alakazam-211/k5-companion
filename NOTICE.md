# NOTICE

**K5** (K5 Companion, formerly K2 Companion), the phone app for K5 by Alakazam Labs.
Copyright 2025-2026 Alakazam Labs.

## Licensing

K5 Companion is licensed under the **MIT License**, from 4.2.2 on. See
[LICENSE](LICENSE). Releases up to and including 4.2.1 were licensed under
FSL-1.1-ALv2 and stay under it; each of those releases becomes available
under Apache 2.0 two years after its release.

## Trademarks

"K5 by Alakazam Labs", "K2 by Alakazam Labs" and the K5 and K2 logos are
trademarks of Alakazam Labs. The MIT License does not grant trademark rights.

## In the app

Settings → Acknowledgments shows `public/acknowledgements.txt`: every npm,
Rust and Android library in the iOS and Android builds with its license, and
the assets below. `npm run gen:notices` regenerates it.

## Third-party assets and code in this repository

| What | Where | License |
|--|--|--|
| MesloLGM Nerd Font Mono (Nerd Fonts 3.4.0, unmodified) | `src/assets/fonts/`, see its `NOTICE.md` and `licenses/` | Meslo: Apache-2.0. Nerd Fonts: MIT. Glyphs: each set's own (CC BY 4.0, SIL OFL 1.1, Apache-2.0, MIT) |
| Seti UI file icons | `src/assets/seti/` | MIT |
| LLM provider icons (Lobe Icons) | `src/assets/llm/` | MIT; the brand marks stay their owners' trademarks |
| Terminal key tables, ported from Orca | `src/lib/terminalKeys.ts` | MIT (Lovecast Inc.); header kept |
| wry and tauri-plugin-http, patched | `src-tauri/vendor/`, see its `README.md` | Apache-2.0 OR MIT |
| Sew's call kit and client packages | `vendor/sew-kit/` | MIT OR Apache-2.0 |
| Sew's native voice crates | Cargo dependencies from crates.io | MIT OR Apache-2.0; `sew-lk-compat` and `sew-lkproto` are Apache-2.0, with code ported from or generated from LiveKit (Apache-2.0, Copyright LiveKit, Inc.) |
| kessel-audio, kessel-frame-ring, kessel-video | Cargo dependencies | MIT OR Apache-2.0 |
| Emoji presentation lists (code points derived from the Unicode Character Database, © Unicode, Inc.) | `src/shared/thread-emoji-lists.json` | Unicode License v3 (https://www.unicode.org/license.txt; the text is in the app's Acknowledgements, `public/acknowledgements.txt`) |
| Gradle wrapper | `src-tauri/gen/android/gradlew*` | Apache-2.0 |
| Android libraries from Google's Maven (AndroidX: activity, appcompat, biometric, core, webkit; Material Components; Firebase Cloud Messaging) | Gradle dependencies in `src-tauri/gen/android/app/` and `src-tauri/tauri-plugin-k2-push/android/` | Apache-2.0 |

MPL-2.0 packages (`cssparser`, `cssparser-macros`, `selectors`,
`dtoa-short`, `option-ext`, through Tauri; `dompurify` is taken under
Apache-2.0) are used unmodified. Their source is at the addresses listed
in the Acknowledgements.

These do not relicense K5 Companion, and its MIT License does not relicense them.
