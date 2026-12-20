// K2 app-icon badge store — ONE implementation shared by two targets:
//   - the app, through the k2-push plugin (this Swift package), and
//   - the Notification Service Extension: gen/apple/project.yml adds this
//     same file to the K2NotificationService target's sources.
// So it may only import Foundation (no Tauri, no UIKit: UIApplication is
// unavailable in an extension). Badge APIs live in the callers.
//
// Layout in the App Group container (group.com.alakazamlabs.k2so.companion):
//   <AppGroup>/badges/totals.json
//     {"version":1,"servers":{"<key>":{"unread":N,"waiting":N,"at":epochMs}}}
//   <AppGroup>/badges/received.json   (delivery diagnostics)
//     {"version":1,"days":{"YYYY-MM-DD":{"<subdomain>":{"silent":N,"alert":N,"lastAt":epochMs}}}}
// Totals key = the push's `badgeKey` (K2 0.46.1: opaque, stable per person
// per server, so two logins on one host get two entries) when present,
// else its tunnel label (`<label>.k2.dev` or `<label>.k5.dev`, lowercased) for older daemons.
// JS picks the same way (badgeTotals.ts: the learned badgeKey, else the
// label) and moves a server off its label once it learns the key.
// Diagnostics stay per tunnel label.
// Badge = sum of `unread` across servers (K2's `unreadTotal` already is
// "unmuted unread + all waiting"), plus each server's `home` (K2 0.46.16
// `homeUnread`: the person's unread Home chat conversations, apart from the
// Thread totals; a Voice & Chat only login's badge is Home chat's alone).
// `home` rides Home chat alerts, format-2 nudges and clear badge pushes; a
// push without it keeps the stored value (JS never sends it). Servers never send `aps.badge`: with
// several servers on one phone only the phone can sum. Totals entries are
// never expired (stale beats wrong-zero); received days are kept 30 days.
//
// Home only (the owner's rule: the badge counts what Home shows). When the
// app has Home groups it writes each server's Home `scope`: the Home agents'
// handles and conversations there, and the ones counted now (unread, not
// muted, or a card waiting). Such a server counts its Home chats, one each,
// never the server's `unreadTotal` (every message in every Thread there).
// The NSE adds a Home chat on its alert (matched by conversation or addr);
// a silent push's read hints take one off, and a server with nothing unread
// and nothing waiting empties it. Each app write replaces the set, except
// what the NSE added after the app's state (`asOf`) and the app has not
// seen since (`fresh`). No scope = the server's `unreadTotal`, as before.
// What still buzzes outside Home counts in the set too, so the badge is
// never 0 after a buzz: a project chat with something new (`p:<group>`,
// one each) and each card waiting on the person from an agent outside Home
// (`card:<conversation>|<n>` from the app, `card:<conversation>|<request>`
// from an alert; one per card). A Home chat with a card counts once.
// Every alert that buzzes (`buzzes`) leaves its server counting at least
// one: a key for its chat, else a placeholder (`alert:<ms>`) the app's
// next summary replaces.
//
// The server's own count (K5 0.47.7 `home-badge-chats-v1`): a server that
// keeps it sends `homeChats` (its chats with something new: one agent with
// all its Threads, or one project chat; only the Home agents when it keeps
// the person's Home) and `homeScope` (`home`, or `all` when it doesn't keep
// the Home and `homeChats` is every chat) on its unread answers and on
// Thread, permission card, project, Home chat, badge, generic-lane and
// format-2 nudge pushes (never format-1 nudges or approval cards). Once the
// app has said the server keeps it (`serverChats`, from an answer), that
// server counts `homeChats`, one per chat, instead of the rules above;
// pushes that carry the numbers replace them, pushes without keep them,
// and the app's next write (its guess after a read here, then the reply's
// numbers) replaces them again. The one exception: `homeScope` "all" on a
// server the app gave a Home scope still counts the Home scope (the phone
// knows the Home the server doesn't; alerts outside it arrive quietly and
// must not add). Values that are missing, negative, not whole or at least
// Int32.max are ignored. A server the app never said keeps it (an older
// server, a Voice & Chat only login) keeps the rules above exactly.
//
// Tickets (the owner, 12-19: off unless the person turns them on): each
// server's ticket count (`tickets`: tickets waiting on an answer, all or
// only the person's, as the app chose) counts only while `ticketsOn`
// (Settings → Notifications, this phone). The app writes both; the NSE
// reads the same file, so both follow the switch. Cards waiting in a chat
// are not tickets: they count with their Home chat.
//
// Live keys: the app writes which keys belong to a signed-in server
// (`live`). A push under any other key (a signed-out or removed server, an
// old badgeKey) never reaches the badge; one whose badgeKey is not live yet
// but whose tunnel label is goes under the label. No `live` yet: every key.
//
// Concurrency: the app and the NSE are separate processes writing the same
// files. Every read-modify-write runs inside an NSFileCoordinator write
// (cross-process, serialises writers) and the write itself is
// `.atomic` (temp file + rename), so a reader never sees a torn file.
// An in-process lock serialises callers on different threads too.

import Foundation

enum K2BadgeStore {
  static let appGroupId = "group.com.alakazamlabs.k2so.companion"
  /// Days of delivery diagnostics kept (today included).
  static let diagnosticsDays = 30

  struct ServerTotals: Codable, Equatable {
    var unread: Int
    var waiting: Int
    var at: Int64
    /// Unread Home chat conversations (K2 0.46.16); nil = never told.
    var home: Int? = nil
    /// Home only: what this server counts instead of `unread`; nil = the
    /// server's own total.
    var scope: HomeScope? = nil
    /// Tickets waiting on an answer (the app's count); counted only while
    /// `Totals.ticketsOn`. nil = never told.
    var tickets: Int? = nil
    /// The server's own count of the badge's chats (`home-badge-chats-v1`);
    /// nil = the app never said this server keeps one (the rules above).
    var serverChats: ServerChats? = nil
  }

  /// A server's own count: `homeChats` and its `homeScope`.
  struct ServerChats: Codable, Equatable {
    var homeChats: Int
    /// "home" (the server keeps the person's Home) or "all".
    var homeScope: String
  }

  /// One server's Home chats (lowercased handles, conversation ids).
  struct HomeScope: Codable, Equatable {
    /// The Home agents' overlay handles on this server.
    var addrs: [String]
    /// Their conversation ids, as the app knows them.
    var convs: [String]
    /// The Home chats counted now (conversation ids).
    var unread: [String]
    /// The app's state time (epoch ms): its last full unread summary.
    var asOf: Int64
    /// Chats the NSE added from an alert: conversation id → epoch ms.
    var added: [String: Int64]? = nil
  }

  struct Totals: Codable {
    var version: Int
    var servers: [String: ServerTotals]
    /// The keys of signed-in servers (the app's last word); nil = not told.
    var live: [String]? = nil
    /// Tickets count toward the badge (the app's switch); nil = off.
    var ticketsOn: Bool? = nil
  }

  struct DayCount: Codable, Equatable {
    var silent: Int
    var alert: Int
    var lastAt: Int64?
  }

  struct Received: Codable {
    var version: Int
    var days: [String: [String: DayCount]]
  }

  enum Source {
    /// A `content-available` `kind:"badge"` push, handled by the app.
    case silent
    /// A Thread / project-chat alert push with totals, handled by the NSE.
    case alert
  }

  /// Totals parsed out of a push payload.
  struct PushTotals: Equatable {
    /// The totals.json key: `badgeKey` when present, else `subdomain`.
    var key: String
    /// The tunnel label (nil when the push carried none / a bad one).
    var subdomain: String?
    var badgeKey: String?
    var unread: Int
    var waiting: Int?
    /// `homeUnread` (K2 0.46.16), when the push carried it.
    var home: Int? = nil
    /// `homeChats` + `homeScope` (K5 0.47.7), when the push carried both.
    var chats: ServerChats? = nil
  }

  private static let lock = NSLock()

  // ── Paths ───────────────────────────────────────────────────────────

  static func directory() -> URL? {
    guard
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: appGroupId)
    else { return nil }
    return container.appendingPathComponent("badges", isDirectory: true)
  }

  // ── Parsing ─────────────────────────────────────────────────────────

  /// Lowercased, trimmed tunnel label; nil when empty or not a DNS label.
  static func label(_ subdomain: String) -> String? {
    let k = subdomain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !k.isEmpty, k.count <= 63,
      k.unicodeScalars.allSatisfy({ CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789-").contains($0) })
    else { return nil }
    return k
  }

  private static let storeKeyChars = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~:+/=-")

  /// A totals.json key as given (a badgeKey, or a label JS already
  /// lowercased): trimmed, 1–128 chars of `[A-Za-z0-9._~:+/=-]`, case
  /// kept. Same rule as `normalizeBadgeKey` in JS. nil otherwise.
  static func storeKey(_ raw: String) -> String? {
    let k = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !k.isEmpty, k.count <= 128, k.unicodeScalars.allSatisfy({ storeKeyChars.contains($0) })
    else { return nil }
    return k
  }

  /// The key a JS command names: `key` (new), else `subdomain` (older JS).
  static func commandKey(key: String?, subdomain: String?) -> String? {
    if let k = key.flatMap(storeKey) { return k }
    return subdomain.flatMap(label)
  }

  /// A non-negative integer from a push value: K2 sends strings ("3"),
  /// numbers are accepted too. Anything else = nil.
  static func count(_ value: Any?) -> Int? {
    if let s = value as? String {
      guard let n = Int(s.trimmingCharacters(in: .whitespacesAndNewlines)), n >= 0 else { return nil }
      return n
    }
    if let n = value as? NSNumber {
      // Bool bridges to NSNumber too; a boolean is not a count.
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
      let d = n.doubleValue
      guard d >= 0, d == d.rounded(), d < Double(Int32.max) else { return nil }
      return n.intValue
    }
    return nil
  }

  /// Chat counts at or above this are not counts.
  static let maxChatCount = Int(Int32.max)

  /// A chat count (`count`, and below `maxChatCount`); nil otherwise.
  static func chatCount(_ value: Any?) -> Int? {
    guard let n = count(value), n < maxChatCount else { return nil }
    return n
  }

  /// `homeChats` + `homeScope` from a push (or the app's args); nil unless
  /// both are usable.
  static func serverChats(homeChats: Any?, homeScope: Any?) -> ServerChats? {
    guard let n = chatCount(homeChats), let word = homeScope as? String, word == "home" || word == "all"
    else { return nil }
    return ServerChats(homeChats: n, homeScope: word)
  }

  /// `{badgeKey?, subdomain?, unreadTotal, waitingTotal?}` from a push's
  /// userInfo (custom keys at the top level). Keyed by `badgeKey` when it
  /// is usable, else by `subdomain`. nil = no usable totals or key.
  static func totals(fromPush info: [AnyHashable: Any]) -> PushTotals? {
    guard let unread = count(info["unreadTotal"]) else { return nil }
    let sub = (info["subdomain"] as? String).flatMap(label)
    let badgeKey = (info["badgeKey"] as? String).flatMap(storeKey)
    guard let key = badgeKey ?? sub else { return nil }
    return PushTotals(
      key: key, subdomain: sub, badgeKey: badgeKey, unread: unread,
      waiting: count(info["waitingTotal"]), home: count(info["homeUnread"]),
      chats: serverChats(homeChats: info["homeChats"], homeScope: info["homeScope"]))
  }

  static func sum(_ totals: Totals) -> Int {
    let tickets = totals.ticketsOn == true
    return totals.servers.values.reduce(0) { $0 + counted($1) + (tickets ? max(0, $1.tickets ?? 0) : 0) }
  }

  /// Does this server's share come from the server's own count? Yes once
  /// the app said it keeps one, unless it said `all` (it doesn't keep the
  /// Home) and the app gave a Home scope: the phone's Home narrows it.
  static func usesServerChats(_ t: ServerTotals) -> Bool {
    guard let c = t.serverChats else { return false }
    return c.homeScope == "home" || t.scope == nil
  }

  /// What one server adds to the badge: the server's own count where it
  /// keeps one (`usesServerChats`), else its Home chats (one each) when the
  /// app gave it a scope, else its `unreadTotal`; plus its Home chat count.
  static func counted(_ t: ServerTotals) -> Int {
    let main: Int
    if usesServerChats(t), let c = t.serverChats {
      main = max(0, c.homeChats)
    } else {
      main = t.scope.map { Set($0.unread).count } ?? max(0, t.unread)
    }
    return main + max(0, t.home ?? 0)
  }

  // ── Home scope (pure) ───────────────────────────────────────────────

  /// The Home chat an alert is about, or nil (not a Thread alert, or not in
  /// Home). Matched by its conversation, else its addr (a handle the app
  /// has not mapped yet); the key is the conversation id when it has one.
  static func homeChat(of info: [AnyHashable: Any], in scope: HomeScope) -> String? {
    guard (info["kind"] as? String) == "thread" else { return nil }
    let conv = (info["conversationId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let addr = (info["addr"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    if !conv.isEmpty, scope.convs.contains(conv) { return conv }
    if !addr.isEmpty, scope.addrs.contains(addr) { return conv.isEmpty ? "addr:" + addr : conv }
    return nil
  }

  /// Longest chat key kept (a conversation id, `addr:` + a handle,
  /// `p:` + a project chat, `card:` + a conversation + its card).
  static let maxChatKey = 160

  private static func str(_ info: [AnyHashable: Any], _ key: String) -> String {
    (info[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  /// A Thread alert that is a card waiting on the person (a permission, an
  /// approval, a choice or a secret): never quieted, always counted.
  static func isCard(_ info: [AnyHashable: Any]) -> Bool {
    let msgKind = str(info, "msgKind")
    return !(msgKind.isEmpty || msgKind == "text") || str(info, "permission") == "1" || str(info, "approval") == "1"
  }

  /// Does this alert make a sound (the NSE's own rules)? A Thread message
  /// from an agent outside Home on a Home-scoped server is quiet unless it
  /// is a card; a passive Home chat summary is quiet; project chats and
  /// other Home chat messages buzz. Tickets follow their own setting.
  static func buzzes(_ info: [AnyHashable: Any], scope: HomeScope?) -> Bool {
    switch str(info, "kind") {
    case "thread":
      if isCard(info) { return true }
      guard let sc = scope else { return true }
      return homeChat(of: info, in: sc) != nil
    case "project": return true
    case "home_chat": return str(info, "passive") != "1"
    default: return false
    }
  }

  /// The key an alert counts under in a Home scope: its Home chat, else a
  /// card from an agent outside Home (one per request), else a project
  /// chat; nil = nothing to count (a quiet message outside Home).
  static func alertChat(of info: [AnyHashable: Any], in scope: HomeScope) -> String? {
    if let chat = homeChat(of: info, in: scope) { return chat }
    switch str(info, "kind") {
    case "thread":
      guard isCard(info) else { return nil }
      let conv = str(info, "conversationId")
      let addr = str(info, "addr").lowercased()
      let chat = conv.isEmpty ? (addr.isEmpty ? "" : "addr:" + addr) : conv
      let rid = str(info, "requestId")
      let seq = str(info, "seq")
      let card = rid.isEmpty ? (seq.isEmpty ? "" : "s" + seq) : rid
      guard !chat.isEmpty, !card.isEmpty else { return nil }
      return "card:\(chat)|\(card)"
    case "project":
      let g = str(info, "groupId")
      return g.isEmpty ? nil : "p:" + g
    default: return nil
    }
  }

  /// The `fresh` entry that answers for a counted key: a card's
  /// conversation, else the key itself.
  static func freshKey(_ chat: String) -> String {
    guard chat.hasPrefix("card:") else { return chat }
    let rest = chat.dropFirst("card:".count)
    return String(rest.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false).first ?? rest)
  }
  /// Most chats the NSE adds between two app writes (the oldest go).
  static let maxAdded = 256
  /// Most handles / conversations / counted chats one app write keeps.
  static let maxScopeItems = 2000

  /// An alert for a Home chat: it counts (once) from `now`. A key past
  /// `maxChatKey` is not one of ours: nothing changes. At most `maxAdded`
  /// alert-added chats are kept: past that the oldest stops counting until
  /// the app's next write says where it stands.
  static func addingAlert(_ scope: HomeScope, chat: String, now: Int64) -> HomeScope {
    guard !chat.isEmpty, chat.count <= maxChatKey else { return scope }
    var s = scope
    var added = s.added ?? [:]
    added[chat] = now
    if !s.unread.contains(chat) { s.unread.append(chat) }
    if added.count > maxAdded {
      let oldest = added.sorted { $0.value < $1.value || ($0.value == $1.value && $0.key < $1.key) }
        .prefix(added.count - maxAdded).map { $0.key }
      for old in oldest {
        added[old] = nil
        s.unread.removeAll { $0 == old }
      }
    }
    s.added = added
    return s
  }

  /// A silent push: read hints take those chats off; nothing unread and
  /// nothing waiting on the server empties the set.
  static func afterSilent(_ scope: HomeScope, unread: Int, waiting: Int?, read: [String]) -> HomeScope {
    var s = scope
    if unread == 0 && (waiting ?? 0) == 0 {
      s.unread = []
      s.added = nil
      return s
    }
    guard !read.isEmpty else { return s }
    let gone = Set(read)
    s.unread.removeAll { gone.contains($0) }
    if var added = s.added {
      for c in gone { added[c] = nil }
      s.added = added.isEmpty ? nil : added
    }
    return s
  }

  /// The app's new scope over the stored one: the app's set, plus what the
  /// NSE added after the app's state and the app has not seen since.
  static func merging(app next: HomeScope, over prev: HomeScope?, fresh: [String: Int64]) -> HomeScope {
    var out = next
    var kept: [String: Int64] = [:]
    for (chat, at) in prev?.added ?? [:] where at > next.asOf {
      if let seen = fresh[freshKey(chat)], seen >= at { continue }
      kept[chat] = at
      if !out.unread.contains(chat) { out.unread.append(chat) }
    }
    out.added = kept.isEmpty ? nil : kept
    return out
  }

  /// Where a push's totals go: its key when live (or nothing is told), else
  /// its tunnel label when that is live; nil = a server not signed in here.
  static func liveKey(for t: PushTotals, live: [String]?) -> String? {
    guard let live = live else { return t.key }
    if live.contains(t.key) { return t.key }
    if let sub = t.subdomain, live.contains(sub) { return sub }
    return nil
  }

  static func nowMs() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }

  // ── Totals ──────────────────────────────────────────────────────────

  /// How an app write treats the Home scope.
  enum ScopeWrite {
    /// Leave the stored scope as it is.
    case keep
    /// The server counts its `unreadTotal` (no Home groups, or not a
    /// server Home can follow).
    case server
    /// The server counts its Home chats; `fresh`: chats the app saw after
    /// `asOf` (id → epoch ms).
    case home(HomeScope, fresh: [String: Int64])
  }

  /// How an app write treats the server's own count.
  enum ChatsWrite: Equatable {
    /// Leave it as it is.
    case keep
    /// The server keeps none (or not for this login): the rules above.
    case phone
    /// The server's count, as the app has it now.
    case server(ServerChats)
  }

  /// One server's entry after an app write (pure). `waiting` / `home` /
  /// `tickets` nil keep the stored values.
  static func written(
    prev: ServerTotals?, unread: Int, waiting: Int?, home: Int?, scope: ScopeWrite, chats: ChatsWrite,
    tickets: Int?, now: Int64
  ) -> ServerTotals {
    let nextScope: HomeScope?
    switch scope {
    case .keep: nextScope = prev?.scope
    case .server: nextScope = nil
    case .home(let s, let fresh): nextScope = merging(app: s, over: prev?.scope, fresh: fresh)
    }
    let nextChats: ServerChats?
    switch chats {
    case .keep: nextChats = prev?.serverChats
    case .phone: nextChats = nil
    case .server(let c): nextChats = c
    }
    return ServerTotals(
      unread: max(0, unread), waiting: max(0, waiting ?? prev?.waiting ?? 0), at: now,
      home: home.map { max(0, $0) } ?? prev?.home, scope: nextScope,
      tickets: tickets.map { max(0, $0) } ?? prev?.tickets, serverChats: nextChats)
  }

  /// One server's entry after a push (pure): an alert adds its Home chat to
  /// a Home scope, a silent push's read hints take some off; the server's
  /// own count follows the push where the push carries it and the app said
  /// the server keeps one (a push never turns it on: the app does, from an
  /// answer for this login).
  static func pushed(
    _ t: PushTotals, info: [AnyHashable: Any], source: Source, read: [String], prev: ServerTotals?, now: Int64
  ) -> ServerTotals {
    var scope = prev?.scope
    var keyed = false
    if let sc = scope {
      switch source {
      case .alert:
        if let chat = alertChat(of: info, in: sc) {
          scope = addingAlert(sc, chat: chat, now: now)
          keyed = true
        }
      case .silent:
        scope = afterSilent(sc, unread: t.unread, waiting: t.waiting, read: read)
      }
    }
    var next = ServerTotals(
      unread: max(0, t.unread), waiting: max(0, t.waiting ?? prev?.waiting ?? 0), at: now,
      home: t.home.map { max(0, $0) } ?? prev?.home, scope: scope, tickets: prev?.tickets,
      serverChats: prev?.serverChats.map { t.chats ?? $0 })
    guard source == .alert, buzzes(info, scope: prev?.scope) else { return next }
    // A buzz raises the badge. A Home chat message without the server's
    // count (it left it out for room) counts at least its own chat.
    if str(info, "kind") == "home_chat", t.home == nil { next.home = max(1, next.home ?? 0) }
    // The server's count, and the push carried none: one more, until the
    // next answer or push says where it stands.
    if t.chats == nil, var c = next.serverChats, usesServerChats(next), str(info, "kind") != "home_chat" {
      c.homeChats = min(maxChatCount - 1, c.homeChats + 1)
      next.serverChats = c
    }
    // The phone's Home rule and nothing to key it by (a generic lane): a
    // placeholder for this alert, until the app's next summary.
    if !keyed, !usesServerChats(next), let sc = next.scope, str(info, "kind") != "home_chat" {
      next.scope = addingAlert(sc, chat: "alert:\(now)", now: now)
    }
    // Never 0 after a buzz.
    if counted(next) == 0 {
      if var c = next.serverChats, usesServerChats(next) {
        c.homeChats = 1
        next.serverChats = c
      } else if let sc = next.scope {
        next.scope = addingAlert(sc, chat: "alert:\(now)", now: now)
      } else {
        next.unread = 1
      }
    }
    return next
  }

  /// Set one server's totals under `key` (a badgeKey or a tunnel label);
  /// `waiting` / `home` nil keep the stored values. An app write (the only
  /// caller) also marks the key live. Returns the new badge sum, or nil
  /// when there is no App Group.
  @discardableResult
  static func set(
    key raw: String, unread: Int, waiting: Int?, home: Int? = nil, scope: ScopeWrite = .keep,
    chats: ChatsWrite = .keep, tickets: Int? = nil, ticketsOn: Bool? = nil, now: Int64 = nowMs()
  ) -> Int? {
    guard let key = storeKey(raw) else { return currentSum() }
    return mutateTotals { totals in
      totals.servers[key] = written(
        prev: totals.servers[key], unread: unread, waiting: waiting, home: home, scope: scope, chats: chats,
        tickets: tickets, now: now)
      if let on = ticketsOn { totals.ticketsOn = on }
      if var live = totals.live, !live.contains(key) {
        live.append(key)
        totals.live = live
      }
    }
  }

  /// Drop one entry (server removed / signed out, or moved to a new key).
  /// Returns the new sum.
  @discardableResult
  static func clear(key raw: String) -> Int? {
    guard let key = storeKey(raw) else { return currentSum() }
    return mutateTotals { totals in
      totals.servers[key] = nil
      totals.live?.removeAll { $0 == key }
    }
  }

  /// Keep only `keys` (the signed-in servers' keys): every other entry
  /// goes, and from now on only these (and keys the app writes) count.
  /// Returns the new sum.
  @discardableResult
  static func keepOnly(keys raw: [String]) -> Int? {
    let keys = raw.compactMap(storeKey)
    return mutateTotals { totals in
      let keep = Set(keys)
      totals.servers = totals.servers.filter { keep.contains($0.key) }
      totals.live = Array(keep).sorted()
    }
  }

  /// The stored totals (empty when the file is missing or unreadable),
  /// or nil when there is no App Group.
  static func snapshot() -> Totals? {
    guard let dir = directory() else { return nil }
    lock.lock()
    defer { lock.unlock() }
    var out = Totals(version: 1, servers: [:])
    coordinatedRead(dir.appendingPathComponent("totals.json")) { data in
      if let data = data, let t = try? JSONDecoder().decode(Totals.self, from: data) { out = t }
    }
    return out
  }

  static func currentSum() -> Int? {
    snapshot().map(sum)
  }

  // ── Received counters (delivery diagnostics) ───────────────────────

  /// Count one received push for `subdomain` on the local day. A
  /// duplicate delivery (same collapse id) simply counts again.
  static func recordReceived(subdomain: String, source: Source, now: Date = Date()) {
    guard let key = label(subdomain), let dir = directory() else { return }
    lock.lock()
    defer { lock.unlock() }
    let file = dir.appendingPathComponent("received.json")
    coordinatedWrite(file) { data in
      var rec = data.flatMap { try? JSONDecoder().decode(Received.self, from: $0) }
        ?? Received(version: 1, days: [:])
      let day = dayKey(now)
      var entry = rec.days[day]?[key] ?? DayCount(silent: 0, alert: 0, lastAt: nil)
      switch source {
      case .silent: entry.silent += 1
      case .alert: entry.alert += 1
      }
      entry.lastAt = Int64((now.timeIntervalSince1970 * 1000).rounded())
      rec.days[day, default: [:]][key] = entry
      let cutoff = dayKey(now.addingTimeInterval(-Double(diagnosticsDays - 1) * 86_400))
      rec.days = rec.days.filter { $0.key >= cutoff }
      return try? JSONEncoder().encode(rec)
    }
  }

  /// The received counters (empty when none), or nil without an App Group.
  static func diagnostics() -> Received? {
    guard let dir = directory() else { return nil }
    lock.lock()
    defer { lock.unlock() }
    var out = Received(version: 1, days: [:])
    coordinatedRead(dir.appendingPathComponent("received.json")) { data in
      if let data = data, let r = try? JSONDecoder().decode(Received.self, from: data) { out = r }
    }
    return out
  }

  /// `YYYY-MM-DD` in the phone's current time zone.
  static func dayKey(_ date: Date) -> String {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone.current
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: date)
  }

  // ── Push entry point (app + NSE) ────────────────────────────────────

  /// Apply a push's totals: update the entry under its key (badgeKey,
  /// else subdomain), count the delivery (per subdomain), and return the
  /// new badge sum. nil = the push carried no usable totals (or no App
  /// Group): leave the badge alone.
  /// A push from a server not signed in here (`live`) only counts as
  /// received. A Home-scoped server: an alert adds its Home chat (`read`:
  /// conversation ids a silent push's read hints name).
  static func apply(
    push info: [AnyHashable: Any], source: Source, read: [String] = [], now: Int64 = nowMs()
  ) -> (totals: PushTotals, sum: Int)? {
    guard let t = totals(fromPush: info) else { return nil }
    var counted = false
    let s = mutateTotals { totals in
      guard let key = liveKey(for: t, live: totals.live) else { return }
      counted = true
      totals.servers[key] = pushed(t, info: info, source: source, read: read, prev: totals.servers[key], now: now)
    }
    if let sub = t.subdomain { recordReceived(subdomain: sub, source: source) }
    guard counted, let sum = s else { return nil }
    return (t, sum)
  }

  /// In Home mode, is this alert outside Home? nil = not a Thread alert,
  /// not Home mode for its server, or no App Group: show it as sent.
  static func outsideHome(_ info: [AnyHashable: Any]) -> Bool? {
    guard (info["kind"] as? String) == "thread", let t = totals(fromPush: info) ?? keyOnly(info),
      let snap = snapshot(), let key = liveKey(for: t, live: snap.live),
      let scope = snap.servers[key]?.scope
    else { return nil }
    return homeChat(of: info, in: scope) == nil
  }

  /// A push's key without totals (the server part only).
  private static func keyOnly(_ info: [AnyHashable: Any]) -> PushTotals? {
    let sub = (info["subdomain"] as? String).flatMap(label)
    let badgeKey = (info["badgeKey"] as? String).flatMap(storeKey)
    guard let key = badgeKey ?? sub else { return nil }
    return PushTotals(key: key, subdomain: sub, badgeKey: badgeKey, unread: 0, waiting: nil)
  }

  // ── File plumbing ───────────────────────────────────────────────────

  /// Read-modify-write of totals.json; returns the new sum.
  private static func mutateTotals(_ change: (inout Totals) -> Void) -> Int? {
    guard let dir = directory() else { return nil }
    lock.lock()
    defer { lock.unlock() }
    var result = 0
    coordinatedWrite(dir.appendingPathComponent("totals.json")) { data in
      var totals = data.flatMap { try? JSONDecoder().decode(Totals.self, from: $0) }
        ?? Totals(version: 1, servers: [:])
      totals.version = 1
      change(&totals)
      result = sum(totals)
      let enc = JSONEncoder()
      enc.outputFormatting = [.sortedKeys]
      return try? enc.encode(totals)
    }
    return result
  }

  /// Coordinated write: `body` gets the current bytes (nil if none) and
  /// returns the new bytes (nil = leave the file as it is). The write is
  /// atomic (temp + rename). Errors are swallowed: best effort.
  private static func coordinatedWrite(_ file: URL, _ body: (Data?) -> Data?) {
    try? FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    var coordError: NSError?
    var ran = false
    NSFileCoordinator(filePresenter: nil).coordinate(
      writingItemAt: file, options: .forMerging, error: &coordError
    ) { url in
      ran = true
      let current = try? Data(contentsOf: url)
      guard let next = body(current) else { return }
      try? next.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    if !ran {
      // Coordination itself failed (should not happen in a container we
      // own): still do the atomic write rather than drop the update.
      let current = try? Data(contentsOf: file)
      if let next = body(current) {
        try? next.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      }
    }
  }

  private static func coordinatedRead(_ file: URL, _ body: (Data?) -> Void) {
    var coordError: NSError?
    var ran = false
    NSFileCoordinator(filePresenter: nil).coordinate(
      readingItemAt: file, options: [], error: &coordError
    ) { url in
      ran = true
      body(try? Data(contentsOf: url))
    }
    if !ran { body(try? Data(contentsOf: file)) }
  }
}
