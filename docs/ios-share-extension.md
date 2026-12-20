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
| Native command | `plugin:k2-push\|share_op` (iOS `shareOp`) | `snapshot`, `donate`, `refresh`, `prune`, `forget`, `clear` |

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
it keeps its old ids (`thread:…`, `hc:…`). A donation under one of these
ids has its conversation id as its `groupIdentifier`, so one conversation's
suggestion can be deleted alone (`INInteraction.delete(with:)`); any other
has the saved server id. Removing a server deletes its conversations'
groups and the server's.

A Voice & Chat login's agent uses the shared agent's address (what
`/cli/shared/thread/post` takes as `agent`), the same address the app's list
holds.

## The snapshot

`<App Group>/share/targets.json`, version 1:

- `servers`: each saved server with a login: `id`, `url`, `label`, `role`
  (`voice_chat` or null), `attachments` (`thread-attachments-v1`),
  `clientMsgId` (`post-idempotency-v1`), `homeChatFiles`
  (`home-chat-attachments-v1`; absent in older snapshots, read as false).
- `conversations`: at most 50, newest first: `id`, `kind`, `server`,
  `title`, `avatarKey` (a key in the App Group avatar cache: the share
  picture `share|<id>` once it is queued or cached, else the notification
  extension's key on a hosted server, else null), `color`, `initials`,
  `lastAt`; an agent also `addr`, `workspace` and `uploadDir`; a DM `conv`
  and `ext`; a channel `conv`.

Share pictures (`src/zen/sharePictures.ts`) are the ones the app draws: an
agent's workspace picture from the agent picture store, a DM's person
picture; channels use initials. Each is stored on the color the app draws
behind it (the agent's or the person's color, else the app's gray,
`#2c2c2e`), so a picture with a clear background doesn't look empty in the
share sheet; the color is part of the cache rev. An SVG is drawn as a 256px
PNG first; a drawing that comes out empty is tried once more, then skipped.

## Keeping suggestions current

iOS shows a suggestion with the name and picture of its last donated
interaction. Without a newer donation, a renamed agent or a new picture
keeps the old one there.

- Every donation is noted in `<App Group>/share/donated.json` (under a file
  lock): per conversation id, the name, a fingerprint of the cached picture
  (empty for initials) and whether it was sent or received. The app's and
  K2Share's sends note theirs (`K2ShareDonations`), and so does the
  notification extension for received messages (`K2ShareTargets
  noteDonated`).
- After each snapshot write, and when a share picture lands, the app sends
  the conversations whose look changed since it last sent them (name,
  picture key, the rev cached under it, color) to `share_op` `refresh`. A
  conversation whose new picture is still queued waits for it.
- `refresh` donates again each conversation the log knows whose name or
  picture fingerprint differs, the way it was last donated (sent: as the
  app sends; received: the agent or person as the sender, no text). A
  received channel message isn't redone (it names its sender). Old
  interactions are not deleted first: that would also drop the history iOS
  ranks suggestions by.
- Once, in the 10 minutes after the first `refresh` since the log appeared,
  conversations it doesn't know are donated too if the person sent there
  from this phone ("out"), or, at most 20, agents and DMs active in the last
  14 days ("in"): they may hold names from before the log. (A window, not a
  single call: a conversation waiting for its picture joins a later call.)
- The notification extension shows the picture the snapshot names for the
  conversation (the share picture) before its own subdomain key, so a push,
  the suggestion and the Share extension agree.
- A removed server's entries leave the log, and their groups and the
  server's are deleted (`forget`); `clear` empties it.

## Conversations that no longer exist

An agent's id is its address, so an agent given a new address (a renamed
handle) is a new conversation: the old suggestion stays, under the old name
and picture, and nothing reads it. Likewise a removed agent, a channel left,
a DM gone.

- The list loaders note each COMPLETE read (`src/lib/shareReads.ts`): the
  agent list and the workspace list both read and understood, with every
  agent joined to its workspace (`buildServerRows` `addresses`), or a Voice
  & Chat login's whole shared list; Home chat's summary with its chat link
  `live`. A failed or partial read notes nothing, so an agent that only
  failed to load keeps its suggestion.
- After each snapshot write, each such read of a signed-in server, asked at
  most 2 minutes ago and not sent yet, goes to `share_op` `prune` (server,
  kinds, the ids that exist, when it was asked) with that server's snapshot
  conversations. The plugin refuses a server the snapshot doesn't list.
- `prune` drops from the log the conversations of that server and kind the
  read doesn't list, unless donated after the read was asked, and deletes
  each one's group. Others keep their interactions and ranking history.
  They are noted as gone, so K2Share says so if their suggestion is still
  picked ("… isn't on <server> anymore: it was renamed or removed").
- Donations from before conversation groups (grouped by the server id) and
  from before the log can't be deleted one by one. So each server's first
  `prune` deletes its server-id group once, then donates again the logged
  conversations still there that were grouped that way (the way each was
  last donated, drawn as the app names it now) and the conversations the
  app would seed (sent to, or active in the last 14 days, at most 20
  received). Their ranking history starts over once; a suggestion left
  from an old name is gone. A received channel message isn't redone (it
  names its sender): that channel comes back with its next message.
- One at a time: the app queues one server's prunes and forgets one
  after the other, and the plugin holds its share queue until a prune
  (with its cleanup's donations), a forget or a clear is done. Only one
  cleanup per server is in flight (`cleaning`, released after 2 minutes
  if it never finished), and when its delete is done it donates from the
  log as it is then: nothing another prune found gone or a forget removed
  meanwhile, and nothing for a server no longer in the snapshot.
- A read counts only for the login that asked it: one that lands after a
  sign-out or a sign-in as someone else notes nothing. A login ending (not
  the same person's new token) drops its reads and deletes the server's
  suggestions (`forget`).
- Not covered: donations from before the share sheet (ids `thread:…`,
  `hc:…` without a group) can only go with `clear`; K2Share opens the list
  for them, saying the suggestion is from an older version.

Agents come from the Agents list (main agents only: no groups, no sidecar
sessions). DMs and channels come from Home chat's summary, people and
channel names. Recency is the last message the app knows of, or the
person's own last send from this phone. No message text and no tokens.

## Sending

| Target | Route | What goes |
|---|---|---|
| Agent | `POST /cli/fs/upload-binary` per file, then `POST /cli/thread/post {addr, text, via: "compose", attachments?, clientMsgId?}` | Text, links, up to 10 photos and 5 files. Files go as attachments on a server with `thread-attachments-v1`, else as paths in the text, as the app does |
| Voice & Chat login's agent | `POST /cli/shared/thread/post {agent, text, via: "compose", clientMsgId?}` | Text and links only, 2000 characters at most. Photos and files: "This server only takes text from your login" |
| DM or channel | Files: per file `POST /cli/home-chat/uploads/create`, then `POST /cli/home-chat/uploads/data?id=` in pieces; then `POST /cli/home-chat/send {conv, text, nonce, attachments?}` | Text, links, and on a server with `home-chat-attachments-v1` up to 10 photos and files on one message (the first 10 when more are shared; text may be empty). On a server without it, the sheet says files can't go there and offers to send the text only |

The note comes first, then the shared text and links. Images over 4096 px,
or in a format other than JPEG, PNG or GIF (HEIC), are redrawn as JPEG at
0.85; a HEIC, HEIF or AVIF shared as a file is redrawn the same way before
it goes to a DM or channel (the chat server makes no thumbnails for them).
Uploads stream from disk: an agent's JSON body is written in chunks; a DM's
or channel's file goes up in raw pieces read from the file a piece at a
time (`Content-Range: bytes a-b/total` from the upload's `committed`, four
1 MiB chunks per request at most, never over `maxRequestBytes`, an exact
Content-Length). After a cut (no network, 429, 503, 409, 416 or one of
Sew's range refusals) the sheet waits 1, 2, 4, 8 s, asks
`GET /cli/home-chat/uploads/status?id=` and goes on from `committed`, never
from zero; an expired upload (`upload_not_found`) is made again once. An
upload refused for good (too large, not allowed, archived channel) is
aborted (`POST /cli/home-chat/uploads/abort {id}`). Uploads belong to the
login, not the device, so one the sheet made could be resumed by the app.
A retry reuses the same `clientMsgId` / `nonce`, the paths of files already
uploaded, and the Home chat uploads made (resumed by status). On failure
the sheet says why and keeps the draft; on success it donates the
conversation and closes.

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
