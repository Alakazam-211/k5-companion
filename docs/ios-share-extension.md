# iOS Share Extension (K2Share)

K2 appears in iOS's share sheet, and K2's recent agents, people (DMs) and
channels appear in the sheet's suggestions row with their pictures. Picking
one, or picking K2 and then a conversation, opens K2's own sheet: the target,
an optional note, a preview of what's shared, and Send. It sends from the
sheet; the app doesn't open.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Share extension | `src-tauri/gen/apple/K2Share/` (target `K2Share`, bundle id `com.alakazamlabs.k2so.companion.Share`) | Native UIKit sheet in K2's dark palette: pick a conversation, write a note, send |
| Snapshot | `src/lib/shareTargets.ts` (builder), `src/zen/shareTargetsWiring.ts` (stores → snapshot) | The app writes `<App Group>/share/targets.json` a moment after its lists change |
| Donations | `noteShareSend` (app), `K2ShareDonations.swift` (native) | An outgoing `INSendMessageIntent` each time the person sends in a Thread, DM or channel |
| Shared Swift | `tauri-plugin-k2-push/ios/Sources/K2ShareTargets.swift`, `K2ShareDonations.swift`, `K2SecureTokens.swift` | Compiled into the plugin, and into the extensions that need them (project.yml) |
| Native command | `plugin:k2-push\|share_op` (iOS `shareOp`) | `snapshot`, `donate`, `forget`, `clear` |

## The conversation id

One string per target, the same on iOS and Android:

```
<serverId>|agent|<agent address>
<serverId>|dm|<Home chat conversation id>
<serverId>|channel|<Home chat conversation id>
```

`serverId` is the phone's saved server id. It is the `conversationIdentifier`
of every donation: the app's (sent) and the notification extension's
(received). Both feed one suggestion. The notification extension learns the
saved server from a sealed push's `k2ServerId`, else from the snapshot (the
saved server whose address has the push's tunnel label). When it can't tell,
it keeps its old ids (`thread:…`, `hc:…`). Every donation's
`groupIdentifier` is the saved server id, so removing a server deletes its
suggestions (`INInteraction.delete(with:)`).

A Voice & Chat login's agent uses the shared agent's address (what
`/cli/shared/thread/post` takes as `agent`), the same address the app's list
holds.

## The snapshot

`<App Group>/share/targets.json`, version 1:

- `servers`: each saved server with a login: `id`, `url`, `label`, `role`
  (`voice_chat` or null), `attachments` (`thread-attachments-v1`),
  `clientMsgId` (`post-idempotency-v1`).
- `conversations`: at most 50, newest first: `id`, `kind`, `server`,
  `title`, `avatarKey` (the avatar cache key the notification extension
  reads), `color`, `initials`, `lastAt`; an agent also `addr`, `workspace`
  and `uploadDir`; a DM `conv` and `ext`; a channel `conv`.

Agents come from the Agents list (main agents only: no groups, no sidecar
sessions). DMs and channels come from Home chat's summary, people and
channel names. Recency is the last message the app knows of, or the
person's own last send from this phone. No message text and no tokens.

## Sending

| Target | Route | What goes |
|---|---|---|
| Agent | `POST /cli/fs/upload-binary` per file, then `POST /cli/thread/post {addr, text, via: "compose", attachments?, clientMsgId?}` | Text, links, up to 10 photos and 5 files. Files go as attachments on a server with `thread-attachments-v1`, else as paths in the text, as the app does |
| Voice & Chat login's agent | `POST /cli/shared/thread/post {agent, text, via: "compose", clientMsgId?}` | Text and links only, 2000 characters at most. Photos and files: "This server only takes text from your login" |
| DM or channel | `POST /cli/home-chat/send {conv, text, nonce}` | Text and links only. Home chat has no file upload yet: the sheet says so and offers to send the text only |

The note comes first, then the shared text and links. Images over 4096 px,
or in a format other than JPEG, PNG or GIF (HEIC), are redrawn as JPEG at
0.85. Uploads stream from disk (the JSON body is written in chunks). A
retry reuses the same `clientMsgId` / `nonce` and the paths of files already
uploaded. On failure the sheet says why and keeps the draft; on success it
donates the conversation and closes.

## Login tokens

The extension reads each server's login token from the Keychain
(`K2SecureTokens`). The items are in the App Group's keychain access group
(`group.com.alakazamlabs.k2so.companion`, as `K2PushKeys` does), readable
after the first unlock, this device only, never synced.

Builds before the extension kept them in the app's own default group. The
app resyncs the whole set on every launch; that sync now writes the shared
group and deletes the old items. Until then, a read finds an old item and
moves it. So after updating, the person opens K2 once before the share sheet
can send ("Open K2 once, then share again" otherwise).

## Release

- Register the App ID and profile once: `node scripts/asc-register-share-ext.mjs --dry-run`,
  then without `--dry-run`, then assign the App Group in the developer portal
  (the API can't), then `--group-assigned` (add `--dev` for the development profile).
- `scripts/release.sh` exports `com.alakazamlabs.k2so.companion.Share` with
  "K2 Companion Share App Store", stamps `K2Share/Info.plist` with the
  app's version and build, and checks the appex's signature and App Group.
- `scripts/ios-remote-build.sh` checks the archive holds `K2Share.appex`.
