// Share targets: what the app tells its Share extension (K2Share) about
// the conversations the person can share into, and the one conversation id
// the app, the notification extension and the share sheet all use.
//
// ONE source: compiled into the app's k2-push plugin, the Notification
// Service Extension and K2Share (project.yml). Foundation + UIKit only.
//
// Conversation id (the same string on Android):
//   <serverId>|agent|<agent address>
//   <serverId>|dm|<Home chat conversation id>
//   <serverId>|channel|<Home chat conversation id>
// `serverId` is the phone's saved server id. It is the
// `conversationIdentifier` of every INSendMessageIntent the app donates
// (sent) and the notification extension donates (received), so iOS joins
// both into one suggestion in the share sheet.
//
// The snapshot (`<App Group>/share/targets.json`), written by the app
// (src/lib/shareTargets.ts) and read by K2Share: the saved servers that
// have a login (id, address, name, role) and the recent conversations,
// newest first, at most about 50. No message text, no tokens: the tokens
// are in the Keychain (K2SecureTokens).

import Foundation
import UIKit

public enum K2ShareTargets {
  public static let appGroupId = "group.com.alakazamlabs.k2so.companion"

  // ── Conversation ids ─────────────────────────────────────────────────

  public enum Kind: String, Codable {
    case agent
    case dm
    case channel
  }

  public static func conversationId(server: String, kind: Kind, key: String) -> String? {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty, !k.isEmpty, !s.contains("|") else { return nil }
    return "\(s)|\(kind.rawValue)|\(k)"
  }

  /// `(server, kind, key)`, or nil when `id` isn't one of ours.
  public static func parse(_ id: String) -> (server: String, kind: Kind, key: String)? {
    let parts = id.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
    guard parts.count == 3, !parts[0].isEmpty, !parts[2].isEmpty, let kind = Kind(rawValue: String(parts[1])) else {
      return nil
    }
    return (String(parts[0]), kind, String(parts[2]))
  }

  // ── Snapshot ─────────────────────────────────────────────────────────

  public struct Server: Codable, Equatable {
    public var id: String
    /// The server's origin, `https://<name>.k2.dev` (or another zone).
    public var url: String
    public var label: String
    /// `voice_chat` for a Voice & Chat only login; nil otherwise.
    public var role: String?
    /// `thread-attachments-v1`: files go as attachments, not as paths in
    /// the text.
    public var attachments: Bool?
    /// `post-idempotency-v1`: a post may carry a `clientMsgId`.
    public var clientMsgId: Bool?
    /// `home-chat-attachments-v1`: photos and files go to DMs and channels
    /// (the chunked `/cli/home-chat/uploads/*` routes, then `attachments`
    /// on the send).
    public var homeChatFiles: Bool?

    public var isVoiceChat: Bool { role == "voice_chat" }
  }

  public struct Conversation: Codable, Equatable {
    /// The conversation id (above).
    public var id: String
    public var kind: Kind
    public var server: String
    public var title: String
    /// The App Group avatar cache key (`<subdomain>|<projectId>`,
    /// `<subdomain>|person:<ext>`), or nil.
    public var avatarKey: String?
    /// `#rrggbb` for the initials, or nil.
    public var color: String?
    public var initials: String?
    /// Last activity, ms since 1970, or nil when unknown.
    public var lastAt: Double?
    /// An agent: its address (what `/cli/thread/post` takes as `addr`, and
    /// a Voice & Chat login's `/cli/shared/thread/post` as `agent`).
    public var addr: String?
    /// An agent: the upload workspace handle and folder
    /// (`<workspace>/.k2/downloads`), nil when files can't go there.
    public var workspace: String?
    public var uploadDir: String?
    /// A DM or channel: Sew's conversation id.
    public var conv: String?
    /// A DM: the other person's ext, to open the DM again if it moved.
    public var ext: String?
    /// A DM or channel: false when this login may not add files there
    /// (its `myPerms` lack ATTACH_FILES); nil when they may or it isn't known.
    public var filesAllowed: Bool?
  }

  public struct Snapshot: Codable, Equatable {
    public var v: Int
    public var at: Double?
    public var servers: [Server]
    public var conversations: [Conversation]

    public func server(_ id: String) -> Server? { servers.first { $0.id == id } }
    public func conversation(_ id: String) -> Conversation? { conversations.first { $0.id == id } }
  }

  public static let snapshotVersion = 1

  public static func directory() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
      .appendingPathComponent("share", isDirectory: true)
  }

  public static func snapshotURL() -> URL? {
    directory()?.appendingPathComponent("targets.json")
  }

  /// Write the app's snapshot (its JSON, checked first). False when it
  /// isn't a snapshot or there's no App Group.
  @discardableResult
  public static func writeSnapshot(json: String) -> Bool {
    guard let data = json.data(using: .utf8),
      let snap = try? JSONDecoder().decode(Snapshot.self, from: data), snap.v == snapshotVersion,
      let dir = directory(), let url = snapshotURL()
    else { return false }
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      return false
    }
  }

  public static func readSnapshot() -> Snapshot? {
    guard let url = snapshotURL(), let data = try? Data(contentsOf: url),
      let snap = try? JSONDecoder().decode(Snapshot.self, from: data), snap.v == snapshotVersion
    else { return nil }
    return snap
  }

  public static func clearSnapshot() {
    guard let url = snapshotURL() else { return }
    try? FileManager.default.removeItem(at: url)
  }

  /// The saved server whose address has the push's tunnel label (a push
  /// names only its label), from the snapshot. `labelOf` reads a saved
  /// server's label: only hosted apex hosts have one (the NSE passes
  /// K2HostedZones.hostedLabel), so a partner's or any other host is never
  /// matched by its label. Nil when none or several.
  public static func serverId(
    subdomain: String, in snap: Snapshot? = readSnapshot(), labelOf: (String) -> String?
  ) -> String? {
    let sub = subdomain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !sub.isEmpty, let snap = snap else { return nil }
    let hits = snap.servers.filter { labelOf($0.url) == sub }
    return hits.count == 1 ? hits[0].id : nil
  }

  // ── Pictures ─────────────────────────────────────────────────────────

  fileprivate struct AvatarEntry: Decodable {
    let file: String
    let rev: String?
  }

  /// The app's `avatars/` cache index, read once for several lookups.
  public struct AvatarIndex: Decodable {
    fileprivate let entries: [String: AvatarEntry]

    /// The rev an avatar key was cached under, or nil.
    public func rev(_ key: String?) -> String? {
      guard let key = K2ShareTargets.normalizedAvatarKey(key) else { return nil }
      return entries[key]?.rev
    }
  }

  static func normalizedAvatarKey(_ key: String?) -> String? {
    guard let k = key?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !k.isEmpty else { return nil }
    return k
  }

  static func avatarsDirectory() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
      .appendingPathComponent("avatars", isDirectory: true)
  }

  public static func readAvatarIndex() -> AvatarIndex? {
    guard let dir = avatarsDirectory(), let raw = try? Data(contentsOf: dir.appendingPathComponent("index.json")) else {
      return nil
    }
    return try? JSONDecoder().decode(AvatarIndex.self, from: raw)
  }

  /// The share sheet's key for a conversation's picture (the app's
  /// `shareAvatarKey`): `share|<conversation id>`, lowercased.
  public static func shareAvatarKey(_ conversationId: String) -> String {
    "share|\(conversationId.trimmingCharacters(in: .whitespacesAndNewlines))".lowercased()
  }

  /// The cached picture for an avatar key (the app's `avatars/` cache), or
  /// nil. `index`: one already read (several lookups), else it is read.
  public static func avatarPNG(key: String?, index: AvatarIndex? = nil) -> Data? {
    guard let key = normalizedAvatarKey(key), let dir = avatarsDirectory(),
      let index = index ?? readAvatarIndex(),
      let entry = index.entries[key], !entry.file.isEmpty, !entry.file.contains("/"), !entry.file.hasPrefix(".")
    else { return nil }
    guard let data = try? Data(contentsOf: dir.appendingPathComponent(entry.file)), UIImage(data: data) != nil else {
      return nil
    }
    return data
  }

  /// The picture the app last chose for a conversation (its snapshot's
  /// `avatarKey`), when the snapshot lists it and that picture is cached.
  /// The notification extension uses it before its own key, so a push, the
  /// share sheet and the Share extension show the same, newest picture.
  public static func snapshotPicture(_ conversationId: String, in snap: Snapshot? = readSnapshot()) -> Data? {
    guard let c = snap?.conversation(conversationId), c.avatarKey != nil else { return nil }
    return avatarPNG(key: c.avatarKey)
  }

  /// One or two letters from a name.
  public static func initials(_ name: String) -> String {
    let words = name.split { $0 == " " || $0 == "-" || $0 == "_" || $0 == "#" }.filter { !$0.isEmpty }
    let first = words.first?.first.map { String($0) } ?? "?"
    let second = words.count > 1 ? words[1].first.map { String($0) } ?? "" : ""
    return (first + second).uppercased()
  }

  /// Initials on a colour (a grey when `colorHex` doesn't parse), PNG.
  public static func initialsPNG(_ letters: String, colorHex: String?, side: CGFloat = 128) -> Data? {
    let text = letters.isEmpty ? "?" : String(letters.prefix(2))
    let fill = color(fromHex: colorHex ?? "") ?? UIColor(red: 0.42, green: 0.44, blue: 0.48, alpha: 1)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let size = CGSize(width: side, height: side)
    return UIGraphicsImageRenderer(size: size, format: format).pngData { _ in
      fill.setFill()
      UIBezierPath(ovalIn: CGRect(origin: .zero, size: size)).fill()
      let font = UIFont.systemFont(ofSize: side * (text.count > 1 ? 0.38 : 0.46), weight: .semibold)
      let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: isLight(fill) ? UIColor(white: 0.1, alpha: 1) : UIColor.white,
      ]
      let s = text as NSString
      let t = s.size(withAttributes: attrs)
      s.draw(at: CGPoint(x: (side - t.width) / 2, y: (side - t.height) / 2), withAttributes: attrs)
    }
  }

  /// The conversation's picture: the cached one, else its initials.
  public static func picture(_ c: Conversation, side: CGFloat = 128) -> Data? {
    avatarPNG(key: c.avatarKey) ?? initialsPNG(c.initials ?? initials(c.title), colorHex: c.color, side: side)
  }

  // ── What iOS was last told (donations) ───────────────────────────────
  //
  // iOS's share sheet shows a suggestion with the name and picture of the
  // conversation's LAST donated interaction, so a rename or a new picture
  // shows only after a newer donation. Every donation (the app's and
  // K2Share's sends, the notification extension's received messages, the
  // app's refreshes) is noted here, per conversation id: the name, a
  // fingerprint of the cached picture (empty for initials), whether it was
  // sent or received, and how it was drawn (picture key, color, initials,
  // the person's ext) so it can be donated again. The app compares its
  // current names and pictures with this log and donates again only what
  // changed (K2ShareDonations `refresh`). `<App Group>/share/donated.json`,
  // under a file lock (three processes write it). No message text.
  //
  // Each interaction's `groupIdentifier` is its conversation id (`g`), so
  // the suggestion of a conversation that no longer exists (a renamed or
  // removed agent, a left channel) can be deleted alone, keeping the others'
  // history (`planPrune`). Donations from before that carried the server id
  // as their group: each server's are deleted once and the conversations
  // still there donated again (`cleaned`).

  public struct Donated: Codable, Equatable {
    /// The name donated.
    public var t: String
    /// `pictureFingerprint` of the cached picture donated ("" initials).
    public var p: String
    /// "out" (sent) or "in" (received).
    public var d: String
    /// Seconds since 1970.
    public var at: Double
    /// Donated with the conversation id as its group (nil: the server id,
    /// from before; deleted only with the server's group).
    public var g: Bool?
    /// How it was drawn: the avatar cache key, the initials' color, the
    /// initials and a DM's ext (nil when not known).
    public var k: String?
    public var c: String?
    public var i: String?
    public var x: String?

    public init(
      t: String, p: String, d: String, at: Double, g: Bool? = nil, k: String? = nil, c: String? = nil,
      i: String? = nil, x: String? = nil
    ) {
      self.t = t
      self.p = p
      self.d = d
      self.at = at
      self.g = g
      self.k = k
      self.c = c
      self.i = i
      self.x = x
    }
  }

  public struct DonatedLog: Codable, Equatable {
    public var v: Int
    /// When the app's one-time refresh of donations made before this log
    /// existed began (seconds since 1970; 0: none needed). It stays open
    /// for `seedWindow`, so conversations whose pictures were still on their
    /// way at the first refresh are still seeded.
    public var seededAt: Double?
    /// "Received" seeds donated so far (capped).
    public var seededIn: Int?
    public var entries: [String: Donated]
    /// Server id → when its donations grouped by the server id (from
    /// before conversation groups) were deleted and the conversations still
    /// there donated again. Once per server.
    public var cleaned: [String: Double]?
    /// True when no donation grouped by a server id can be left (every
    /// suggestion was deleted since): no server needs the cleanup.
    public var legacyFree: Bool?
    /// Conversation id → when it was found gone (pruned): K2Share says so
    /// when its suggestion is still picked. Capped (`goneMax`).
    public var gone: [String: Double]?
    /// Conversation ids that left `entries` for room (`donatedMax`) while
    /// their interactions, grouped by the id, may still be there: a removed
    /// server deletes them too. Capped (`evictedMax`).
    public var ev: [String]?
    /// Server id → when its one-time cleanup began and hasn't finished: no
    /// other prune starts one meanwhile (`cleanupStaleAfter`).
    public var cleaning: [String: Double]?

    public init(
      v: Int = 1, seededAt: Double? = nil, seededIn: Int? = nil, entries: [String: Donated] = [:],
      cleaned: [String: Double]? = nil, legacyFree: Bool? = nil, gone: [String: Double]? = nil, ev: [String]? = nil,
      cleaning: [String: Double]? = nil
    ) {
      self.v = v
      self.seededAt = seededAt
      self.seededIn = seededIn
      self.entries = entries
      self.cleaned = cleaned
      self.legacyFree = legacyFree
      self.gone = gone
      self.ev = ev
      self.cleaning = cleaning
    }
  }

  /// A cleanup that began this long ago and never finished (the app was
  /// stopped) no longer holds the next one back.
  public static let cleanupStaleAfter: TimeInterval = 2 * 60

  /// How long the one-time refresh stays open after it began.
  public static let seedWindow: TimeInterval = 10 * 60

  /// Conversations kept in the log (oldest donation goes first).
  public static let donatedMax = 300
  /// Gone conversations remembered (newest kept).
  public static let goneMax = 200
  /// Evicted conversation ids remembered (newest kept).
  public static let evictedMax = 500

  /// A stable fingerprint of picture bytes ("" for none). FNV-1a 64; only
  /// a change detector.
  public static func pictureFingerprint(_ data: Data?) -> String {
    guard let data = data, !data.isEmpty else { return "" }
    var hash: UInt64 = 0xcbf2_9ce4_8422_2325
    for byte in data {
      hash ^= UInt64(byte)
      hash = hash &* 0x0000_0100_0000_01b3
    }
    return String(format: "%016llx-%llx", hash, UInt64(data.count))
  }

  /// The log's size limits, after any change: the oldest donations leave
  /// `entries` (those grouped by their id are remembered in `ev`), the
  /// oldest gone ids leave `gone`.
  public static func capDonatedLog(_ log: inout DonatedLog) {
    if log.entries.count > donatedMax {
      let extra = log.entries.count - donatedMax
      var ev = log.ev ?? []
      for (key, entry) in log.entries.sorted(by: { $0.value.at < $1.value.at }).prefix(extra) {
        log.entries[key] = nil
        if entry.g == true {
          ev.removeAll { $0 == key }
          ev.append(key)
        }
      }
      if ev.count > evictedMax { ev.removeFirst(ev.count - evictedMax) }
      log.ev = ev.isEmpty ? nil : ev
    }
    if let gone = log.gone, gone.count > goneMax {
      let kept = gone.sorted { $0.value > $1.value }.prefix(goneMax)
      log.gone = Dictionary(uniqueKeysWithValues: kept.map { ($0.key, $0.value) })
    }
  }

  /// Read, change and write the log under a lock. Nil when there is no App
  /// Group. Writes only when `body` changed it.
  @discardableResult
  public static func withDonatedLog<T>(_ body: (inout DonatedLog) -> T) -> T? {
    guard let dir = directory() else { return nil }
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let fd = open(dir.appendingPathComponent("donated.lock").path, O_CREAT | O_RDWR, 0o600)
    if fd >= 0 { flock(fd, LOCK_EX) }
    defer {
      if fd >= 0 {
        flock(fd, LOCK_UN)
        close(fd)
      }
    }
    let url = dir.appendingPathComponent("donated.json")
    let before =
      (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(DonatedLog.self, from: $0) }
      ?? DonatedLog()
    var log = before
    let out = body(&log)
    capDonatedLog(&log)
    if log != before, let data = try? JSONEncoder().encode(log) {
      try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    return out
  }

  /// How a donation was drawn (`Donated` k, c, i, x).
  public struct DonatedLook: Equatable {
    public var avatarKey: String?
    public var color: String?
    public var initials: String?
    public var ext: String?

    public init(avatarKey: String? = nil, color: String? = nil, initials: String? = nil, ext: String? = nil) {
      self.avatarKey = avatarKey
      self.color = color
      self.initials = initials
      self.ext = ext
    }
  }

  /// Note one donation in `log` (pure; `noteDonated` locks the file).
  /// `grouped`: its group is the conversation id.
  public static func noteDonated(
    _ log: inout DonatedLog, id: String, title: String, picture: Data?, incoming: Bool, grouped: Bool,
    look: DonatedLook = DonatedLook(), at: Double
  ) {
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard parse(id) != nil, !name.isEmpty else { return }
    func keep(_ s: String?) -> String? {
      guard let v = s?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty else { return nil }
      return v
    }
    log.entries[id] = Donated(
      t: name, p: pictureFingerprint(picture), d: incoming ? "in" : "out", at: at, g: grouped ? true : nil,
      k: keep(look.avatarKey), c: keep(look.color), i: keep(look.initials), x: keep(look.ext))
    // Donated again: it is there after all (an agent back under its old
    // address, a DM reopened).
    if log.gone?[id] != nil {
      log.gone?[id] = nil
      if log.gone?.isEmpty == true { log.gone = nil }
    }
    log.ev?.removeAll { $0 == id }
    if log.ev?.isEmpty == true { log.ev = nil }
  }

  /// One donation iOS took. `picture`: the cached picture it carried (nil:
  /// initials). Ids that aren't ours are ignored.
  public static func noteDonated(
    id: String, title: String, picture: Data?, incoming: Bool, grouped: Bool = true, look: DonatedLook = DonatedLook()
  ) {
    withDonatedLog { log in
      noteDonated(
        &log, id: id, title: title, picture: picture, incoming: incoming, grouped: grouped, look: look,
        at: Date().timeIntervalSince1970)
    }
  }

  // ── Conversations that no longer exist (prune) ───────────────────────

  /// One complete, fresh list read for a server, from the app: the
  /// conversations of `kinds` on `server` that exist (`keep`), as read at
  /// `readAt` (seconds since 1970, when the read was asked).
  public struct PruneRequest: Equatable {
    public var server: String
    public var kinds: Set<Kind>
    public var keep: Set<String>
    public var readAt: Double

    public init(server: String, kinds: Set<Kind>, keep: Set<String>, readAt: Double) {
      self.server = server
      self.kinds = kinds
      self.keep = keep
      self.readAt = readAt
    }
  }

  /// What a prune does once the log is updated.
  public struct PrunePlan: Equatable {
    /// Conversations found gone (left the log, noted in `gone`).
    public var gone: [String] = []
    /// Interaction groups to delete (gone conversations donated with their
    /// own group).
    public var deleteGroups: [String] = []
    /// The server's one-time cleanup is due: delete its server-id group,
    /// then donate `redonate` again (and mark it `cleaned`).
    public var cleanup = false
    /// The server's conversations still there whose interactions were
    /// grouped by the server id (oldest donation first).
    public var redonate: [String] = []
    /// Their entries as logged (before the cleanup donates them again).
    public var redonateEntries: [String: Donated] = [:]
    /// Every conversation of the server the log still knows (the cleanup
    /// seeds only others).
    public var known: Set<String> = []
  }

  /// Plan a prune and update `log` (pure apart from `now`). A logged
  /// conversation of the read's server and kinds that the read doesn't
  /// list, and that wasn't donated after the read was asked, is gone. Never
  /// touches another server, another kind, or a conversation donated since.
  public static func planPrune(_ log: inout DonatedLog, _ req: PruneRequest, now: Double) -> PrunePlan {
    var plan = PrunePlan()
    let server = req.server.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !server.isEmpty, !server.contains("|") else { return plan }
    func isGone(_ id: String) -> Bool {
      guard let p = parse(id), p.server == server, req.kinds.contains(p.kind) else { return false }
      return !req.keep.contains(id)
    }
    for (id, entry) in log.entries.sorted(by: { $0.key < $1.key }) where isGone(id) && entry.at < req.readAt {
      log.entries[id] = nil
      plan.gone.append(id)
      if entry.g == true { plan.deleteGroups.append(id) }
    }
    // Evicted ids grouped by themselves: their interactions may be there.
    if let ev = log.ev {
      let goneEv = ev.filter(isGone)
      if !goneEv.isEmpty {
        plan.deleteGroups.append(contentsOf: goneEv)
        log.ev = ev.filter { !goneEv.contains($0) }
        if log.ev?.isEmpty == true { log.ev = nil }
      }
    }
    if !plan.gone.isEmpty {
      var gone = log.gone ?? [:]
      for id in plan.gone { gone[id] = now }
      log.gone = gone
    }
    let inFlight = log.cleaning?[server].map { now - $0 < cleanupStaleAfter } ?? false
    if log.legacyFree != true && log.cleaned?[server] == nil && !inFlight {
      plan.cleanup = true
      var cleaning = log.cleaning ?? [:]
      cleaning[server] = now
      log.cleaning = cleaning
      let prefix = server + "|"
      let legacy = log.entries.filter { $0.key.hasPrefix(prefix) && $0.value.g != true }
      plan.redonate = legacy.sorted { ($0.value.at, $0.key) < ($1.value.at, $1.key) }.map { $0.key }
      plan.redonateEntries = legacy
      plan.known = Set(log.entries.keys.filter { $0.hasPrefix(prefix) })
    }
    return plan
  }

  /// The server's one-time cleanup is done (its server-id group deleted).
  public static func noteCleaned(_ log: inout DonatedLog, server: String, at: Double) {
    var cleaned = log.cleaned ?? [:]
    cleaned[server] = at
    log.cleaned = cleaned
    endCleaning(&log, server: server)
  }

  /// The cleanup's delete failed: the next prune tries again.
  public static func noteCleanupFailed(_ log: inout DonatedLog, server: String) {
    endCleaning(&log, server: server)
  }

  static func endCleaning(_ log: inout DonatedLog, server: String) {
    log.cleaning?[server] = nil
    if log.cleaning?.isEmpty == true { log.cleaning = nil }
  }

  /// The cleanup's donations as the log stands when its delete is done
  /// (pure): only entries still logged, still grouped by the server id and
  /// not found gone. Another prune of the server, a forget or a newer
  /// donation may have changed the log since `planPrune`.
  public static func cleanupNow(_ plan: PrunePlan, log: DonatedLog, server: String) -> PrunePlan {
    var now = plan
    let prefix = server + "|"
    now.redonate = plan.redonate.filter { id in
      guard let e = log.entries[id] else { return false }
      return e.g != true && log.gone?[id] == nil
    }
    now.redonateEntries = Dictionary(uniqueKeysWithValues: now.redonate.compactMap { id in log.entries[id].map { (id, $0) } })
    now.known = Set(log.entries.keys.filter { $0.hasPrefix(prefix) })
    let goneNow = (log.gone ?? [:]).keys.filter { $0.hasPrefix(prefix) }
    now.gone = plan.gone + goneNow.filter { !plan.gone.contains($0) }.sorted()
    return now
  }

  /// Was this conversation found gone (and not donated again since)?
  public static func isGone(_ id: String, in log: DonatedLog) -> Bool {
    log.gone?[id] != nil && log.entries[id] == nil
  }

  /// `isGone` from the App Group's log (K2Share).
  public static func conversationGone(_ id: String) -> Bool {
    withDonatedLog { isGone(id, in: $0) } ?? false
  }

  /// A removed server's conversations leave the log; returns the interaction
  /// groups to delete (its conversations', besides the server's own).
  public static func forgetDonated(_ log: inout DonatedLog, server: String) -> [String] {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty, !s.contains("|") else { return [] }
    let prefix = s + "|"
    var groups: [String] = []
    for key in log.entries.keys.sorted() where key.hasPrefix(prefix) {
      if log.entries[key]?.g == true { groups.append(key) }
      log.entries[key] = nil
    }
    if let ev = log.ev {
      groups.append(contentsOf: ev.filter { $0.hasPrefix(prefix) })
      log.ev = ev.filter { !$0.hasPrefix(prefix) }
      if log.ev?.isEmpty == true { log.ev = nil }
    }
    if let gone = log.gone {
      log.gone = gone.filter { !$0.key.hasPrefix(prefix) }
      if log.gone?.isEmpty == true { log.gone = nil }
    }
    // Signed in to again later: nothing of it is grouped by the server id.
    noteCleaned(&log, server: s, at: Date().timeIntervalSince1970)
    return groups
  }

  /// A removed server's conversations leave the log (see above).
  @discardableResult
  public static func forgetDonated(server: String) -> [String] {
    withDonatedLog { forgetDonated(&$0, server: server) } ?? []
  }

  /// Every suggestion was deleted: nothing donated, nothing to refresh,
  /// nothing grouped by a server id.
  public static func clearDonated() {
    withDonatedLog { log in
      log.entries = [:]
      log.seededAt = 0
      log.ev = nil
      log.gone = nil
      log.cleaning = nil
      log.legacyFree = true
    }
  }

  /// `#RGB`, `#RRGGBB` or `#RRGGBBAA` (the `#` optional).
  public static func color(fromHex hex: String) -> UIColor? {
    var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") { s.removeFirst() }
    if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
    guard s.count == 6 || s.count == 8, let value = UInt64(s, radix: 16) else { return nil }
    let hasAlpha = s.count == 8
    let r = CGFloat((value >> (hasAlpha ? 24 : 16)) & 0xff) / 255
    let g = CGFloat((value >> (hasAlpha ? 16 : 8)) & 0xff) / 255
    let b = CGFloat((value >> (hasAlpha ? 8 : 0)) & 0xff) / 255
    let a = hasAlpha ? CGFloat(value & 0xff) / 255 : 1
    return UIColor(red: r, green: g, blue: b, alpha: a)
  }

  static func isLight(_ color: UIColor) -> Bool {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return false }
    return 0.299 * r + 0.587 * g + 0.114 * b > 0.7
  }
}
