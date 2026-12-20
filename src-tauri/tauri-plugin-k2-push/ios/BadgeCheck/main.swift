// Checks K2BadgeStore's pure badge rules (no device, no App Group):
//   swiftc Sources/K2BadgeStore.swift BadgeCheck/main.swift -o /tmp/k2bc && /tmp/k2bc

import Foundation
var fails = 0
func check(_ c: Bool, _ m: String) { if !c { fails += 1; print("FAIL", m) } else { print("ok  ", m) } }
typealias S = K2BadgeStore.HomeScope
typealias T = K2BadgeStore.ServerTotals

// What a server adds: its total without a scope, its Home chats with one.
check(K2BadgeStore.counted(T(unread: 4529, waiting: 0, at: 0)) == 4529, "no scope: the server's total")
let scope = S(addrs: ["atlas", "nova"], convs: ["c-atlas"], unread: ["c-atlas"], asOf: 100)
check(K2BadgeStore.counted(T(unread: 4529, waiting: 3, at: 0, home: 2, scope: scope)) == 3,
  "Home scope: one per Home chat counted, plus Home chat's count, never the server's 4529")
let dup = S(addrs: [], convs: [], unread: ["c1", "c1"], asOf: 0)
check(K2BadgeStore.counted(T(unread: 0, waiting: 0, at: 0, scope: dup)) == 1, "a chat counts once")
let totals = K2BadgeStore.Totals(version: 1, servers: [
  "k1": T(unread: 4000, waiting: 0, at: 0, scope: scope),
  "k2": T(unread: 5, waiting: 0, at: 0),
])
check(K2BadgeStore.sum(totals) == 6, "sum over servers: Home chats on one, the total on the other")

// Tickets count only while the switch is on (off when never told).
var withTickets = K2BadgeStore.Totals(version: 1, servers: [
  "k1": T(unread: 4000, waiting: 0, at: 0, scope: scope, tickets: 3),
  "k2": T(unread: 5, waiting: 0, at: 0, tickets: 2),
])
check(K2BadgeStore.sum(withTickets) == 6, "tickets off by default: Home chats and totals only")
withTickets.ticketsOn = true
check(K2BadgeStore.sum(withTickets) == 11, "tickets on: each server's ticket count adds")
withTickets.ticketsOn = false
check(K2BadgeStore.sum(withTickets) == 6, "tickets switched off: they leave the badge")

// Which alerts are Home chats.
check(K2BadgeStore.homeChat(of: ["kind": "thread", "conversationId": "c-atlas", "addr": "atlas"], in: scope) == "c-atlas",
  "a Home agent's alert by its conversation")
check(K2BadgeStore.homeChat(of: ["kind": "thread", "conversationId": "c-nova", "addr": "Nova"], in: scope) == "c-nova",
  "a Home agent the app has not mapped: by its addr, keyed by its conversation")
check(K2BadgeStore.homeChat(of: ["kind": "thread", "addr": "nova"], in: scope) == "addr:nova", "no conversation: by addr")
check(K2BadgeStore.homeChat(of: ["kind": "thread", "conversationId": "c-x", "addr": "other"], in: scope) == nil,
  "an agent outside Home is not counted")
check(K2BadgeStore.homeChat(of: ["kind": "thread", "conversationId": "c-s", "addr": "atlas/side"], in: scope) == nil,
  "a Home agent's sidecar is not its main chat")
check(K2BadgeStore.homeChat(of: ["kind": "project", "groupId": "g", "addr": "atlas"], in: scope) == nil, "a project chat is not a Home chat")

// An alert adds once; a silent push takes off.
let a1 = K2BadgeStore.addingAlert(scope, chat: "c-nova", now: 200)
check(Set(a1.unread) == ["c-atlas", "c-nova"] && a1.added?["c-nova"] == 200, "an alert adds its chat: \(a1.unread)")
let a2 = K2BadgeStore.addingAlert(a1, chat: "c-nova", now: 300)
check(a2.unread.count == 2 && a2.added?["c-nova"] == 300, "a second alert for the same chat adds nothing")
let r1 = K2BadgeStore.afterSilent(a2, unread: 7, waiting: 0, read: ["c-nova"])
check(r1.unread == ["c-atlas"] && r1.added == nil, "a read hint takes its chat off: \(r1.unread)")
let r2 = K2BadgeStore.afterSilent(a2, unread: 0, waiting: 0, read: [])
check(r2.unread.isEmpty, "nothing unread and nothing waiting on the server empties it")
let r3 = K2BadgeStore.afterSilent(a2, unread: 0, waiting: 1, read: [])
check(r3.unread.count == 2, "a card still waiting keeps the set")
let r4 = K2BadgeStore.afterSilent(a2, unread: 4529, waiting: 0, read: [])
check(r4 == a2, "a silent push's total never adds to a Home server")

// The app's write replaces the set, keeping only newer NSE adds it hasn't seen.
let app = S(addrs: ["atlas", "nova"], convs: ["c-atlas", "c-nova"], unread: [], asOf: 250)
let m1 = K2BadgeStore.merging(app: app, over: a2, fresh: [:])
check(m1.unread == ["c-nova"] && m1.added == ["c-nova": 300], "an alert after the app's summary survives the write: \(m1.unread)")
let m2 = K2BadgeStore.merging(app: app, over: a2, fresh: ["c-nova": 310])
check(m2.unread.isEmpty && m2.added == nil, "a read the app saw after that alert clears it: \(m2.unread)")
let old = S(addrs: [], convs: [], unread: ["c-gone"], asOf: 0, added: ["c-gone": 100])
let m3 = K2BadgeStore.merging(app: app, over: old, fresh: [:])
check(m3.unread.isEmpty, "an alert older than the app's summary is the summary's to judge")

// Bounds: a key that isn't one of ours is ignored; alert adds stay bounded.
let long = String(repeating: "x", count: K2BadgeStore.maxChatKey + 1)
check(K2BadgeStore.addingAlert(scope, chat: long, now: 1) == scope, "an over-long chat key changes nothing")
check(K2BadgeStore.addingAlert(scope, chat: "", now: 1) == scope, "an empty chat key changes nothing")
var many = S(addrs: [], convs: [], unread: [], asOf: 0)
for i in 0..<(K2BadgeStore.maxAdded + 10) { many = K2BadgeStore.addingAlert(many, chat: "c\(i)", now: Int64(i)) }
check(many.added?.count == K2BadgeStore.maxAdded && many.unread.count == K2BadgeStore.maxAdded,
  "at most \(K2BadgeStore.maxAdded) alert-added chats: \(many.added?.count ?? 0) / \(many.unread.count)")
check(many.added?["c0"] == nil && !many.unread.contains("c0") && many.unread.contains("c\(K2BadgeStore.maxAdded + 9)"),
  "the oldest go, the newest stay")

// Live keys.
let pt = K2BadgeStore.PushTotals(key: "bk1", subdomain: "zed", badgeKey: "bk1", unread: 3, waiting: 0)
check(K2BadgeStore.liveKey(for: pt, live: nil) == "bk1", "nothing told: every key counts")
check(K2BadgeStore.liveKey(for: pt, live: ["bk1"]) == "bk1", "a live badgeKey")
check(K2BadgeStore.liveKey(for: pt, live: ["zed"]) == "zed", "badgeKey not learned yet: under the live label")
check(K2BadgeStore.liveKey(for: pt, live: ["other"]) == nil, "a signed-out server never reaches the badge")
check(K2BadgeStore.liveKey(for: pt, live: []) == nil, "signed out of everything")

// Older files still decode (no scope, no live).
let legacy = #"{"version":1,"servers":{"zed":{"unread":3,"waiting":1,"at":5}}}"#.data(using: .utf8)!
let dec = try? JSONDecoder().decode(K2BadgeStore.Totals.self, from: legacy)
check(dec?.servers["zed"]?.unread == 3 && dec?.servers["zed"]?.scope == nil && dec?.live == nil, "a file from an older build decodes")
let enc = try! JSONEncoder().encode(totals)
let back = try? JSONDecoder().decode(K2BadgeStore.Totals.self, from: enc)
check(back.map(K2BadgeStore.sum) == 6, "a scoped file round-trips")

// ── The server's own count (K5 0.47.7 home-badge-chats-v1) ─────────────
typealias C = K2BadgeStore.ServerChats
let homeC = C(homeChats: 2, homeScope: "home")
let allC = C(homeChats: 45, homeScope: "all")

// What a server adds with it.
check(K2BadgeStore.counted(T(unread: 4529, waiting: 3, at: 0, home: 1, scope: scope, serverChats: homeC)) == 3,
  "homeScope home: the server's homeChats (2) + Home chat (1), whatever the phone's scope says")
check(K2BadgeStore.counted(T(unread: 4529, waiting: 3, at: 0, serverChats: homeC)) == 2,
  "homeScope home, no phone scope: the server's homeChats, never the 4529")
check(K2BadgeStore.counted(T(unread: 4529, waiting: 0, at: 0, home: 1, scope: scope, serverChats: allC)) == 2,
  "homeScope all with the phone's Home: the phone narrows it (1 Home chat + Home chat's 1), not 45")
check(K2BadgeStore.counted(T(unread: 4529, waiting: 0, at: 0, serverChats: allC)) == 45,
  "homeScope all, no Home on the phone: every chat, one each (45), not 4529 messages")
check(K2BadgeStore.usesServerChats(T(unread: 0, waiting: 0, at: 0, serverChats: homeC))
  && !K2BadgeStore.usesServerChats(T(unread: 0, waiting: 0, at: 0, scope: scope, serverChats: allC))
  && !K2BadgeStore.usesServerChats(T(unread: 0, waiting: 0, at: 0)), "usesServerChats follows the rule")
var mixed = K2BadgeStore.Totals(version: 1, servers: [
  "new": T(unread: 4000, waiting: 0, at: 0, home: 2, scope: scope, tickets: 4, serverChats: homeC),
  "old": T(unread: 5, waiting: 0, at: 0, tickets: 1),
])
check(K2BadgeStore.sum(mixed) == 9, "a server with the key (2+2) beside one without (5): \(K2BadgeStore.sum(mixed))")
mixed.ticketsOn = true
check(K2BadgeStore.sum(mixed) == 14, "tickets on: each server's tickets add on top")

// Bounds: missing, negative, non-numeric, fractional, boolean or huge are not counts.
check(K2BadgeStore.serverChats(homeChats: "3", homeScope: "home") == C(homeChats: 3, homeScope: "home"), "a string count")
check(K2BadgeStore.serverChats(homeChats: NSNumber(value: 3), homeScope: "all") == C(homeChats: 3, homeScope: "all"), "a number")
for bad: Any? in [nil, "-1", "abc", "", "1.5", NSNumber(value: -1), NSNumber(value: 1.5), NSNumber(value: true),
  "2147483647", "99999999999999999999", NSNumber(value: 1e12)] {
  check(K2BadgeStore.serverChats(homeChats: bad, homeScope: "home") == nil, "not a count: \(String(describing: bad))")
}
for word: Any? in [nil, "", "Home", "everything", NSNumber(value: 1)] {
  check(K2BadgeStore.serverChats(homeChats: "2", homeScope: word) == nil, "not a scope word: \(String(describing: word))")
}
check(K2BadgeStore.serverChats(homeChats: "2147483646", homeScope: "home")?.homeChats == 2147483646, "the largest kept")

// The push lanes (custom keys at the top level, as the NSE / plugin see them).
let base: [AnyHashable: Any] = ["badgeKey": "bk1", "subdomain": "zed", "unreadTotal": "4529", "waitingTotal": "1"]
func lane(_ extra: [AnyHashable: Any]) -> [AnyHashable: Any] { base.merging(extra) { _, b in b } }
let counts: [AnyHashable: Any] = ["chats": "45", "homeChats": "3", "homeScope": "home"]
let lanes: [(String, [AnyHashable: Any], K2BadgeStore.Source)] = [
  ("thread alert", lane(["kind": "thread", "addr": "atlas", "conversationId": "c-atlas", "msgKind": "text"]).merging(counts) { a, _ in a }, .alert),
  ("permission card", lane(["kind": "thread", "addr": "atlas", "conversationId": "c-atlas", "msgKind": "choice", "permission": "1", "requestId": "pr_1"]).merging(counts) { a, _ in a }, .alert),
  ("project chat", lane(["kind": "project", "groupId": "g1", "projectId": "p1"]).merging(counts) { a, _ in a }, .alert),
  ("Home chat", lane(["kind": "home_chat", "conversationId": "dm1", "homeUnread": "1"]).merging(counts) { a, _ in a }, .alert),
  ("generic lane", lane(["kind": "thread", "instanceId": "i1"]).merging(counts) { a, _ in a }, .alert),
  ("badge push", lane(["kind": "badge"]).merging(counts) { a, _ in a }, .silent),
  ("format-2 nudge (opened)", lane(["kind": "badge", "read": "t:c-x:4", "homeUnread": "0"]).merging(counts) { a, _ in a }, .silent),
]
let optedIn = T(unread: 10, waiting: 0, at: 0, home: 1, scope: scope, tickets: 2, serverChats: homeC)
for (name, info, source) in lanes {
  let t = K2BadgeStore.totals(fromPush: info)
  check(t?.chats == C(homeChats: 3, homeScope: "home"), "\(name): carries homeChats + homeScope")
  if let t = t {
    let next = K2BadgeStore.pushed(t, info: info, source: source, read: [], prev: optedIn, now: 500)
    check(next.serverChats == C(homeChats: 3, homeScope: "home") && next.tickets == 2,
      "\(name): replaces the server's count (tickets kept)")
    let fresh = K2BadgeStore.pushed(t, info: info, source: source, read: [], prev: T(unread: 10, waiting: 0, at: 0), now: 500)
    check(fresh.serverChats == nil, "\(name): never turns it on by itself (the app does, from an answer)")
  }
}
// Format-1 nudges have no room for them: the stored count stays.
let f1 = lane(["kind": "badge"])
if let t = K2BadgeStore.totals(fromPush: f1) {
  check(t.chats == nil, "format-1 nudge: no chat counts")
  let next = K2BadgeStore.pushed(t, info: f1, source: .silent, read: [], prev: optedIn, now: 500)
  check(next.serverChats == homeC && K2BadgeStore.counted(next) == K2BadgeStore.counted(optedIn),
    "format-1 nudge: the stored count stays (\(K2BadgeStore.counted(next)))")
} else { check(false, "format-1 nudge: totals") }
// Approval cards carry no numbers, but buzz, and the server counts each
// card waiting (rc.2): one more until the next answer says where it stands.
let approval = lane(["kind": "thread", "addr": "other", "conversationId": "c-other", "approval": "1", "requestId": "ar_1"])
if let t = K2BadgeStore.totals(fromPush: approval) {
  check(t.chats == nil, "approval card: no chat counts")
  let next = K2BadgeStore.pushed(t, info: approval, source: .alert, read: [], prev: optedIn, now: 500)
  check(next.serverChats == C(homeChats: 3, homeScope: "home"), "approval card: the server's count + 1 (\(String(describing: next.serverChats)))")
} else { check(false, "approval card: totals") }
// A push with bad numbers keeps what is stored.
for bad in [["homeChats": "-2", "homeScope": "home"], ["homeChats": "x", "homeScope": "home"],
  ["homeChats": "3", "homeScope": "nope"], ["homeChats": "99999999999", "homeScope": "all"]] {
  let info = lane(["kind": "badge"]).merging(bad) { a, _ in a }
  let t = K2BadgeStore.totals(fromPush: info)!
  check(K2BadgeStore.pushed(t, info: info, source: .silent, read: [], prev: optedIn, now: 1).serverChats == homeC,
    "bad push numbers keep the stored count: \(bad)")
}
// homeScope all on a push: stored as sent; the phone's Home scope still decides there.
let allPush = lane(["kind": "thread", "addr": "nova", "conversationId": "c-nova", "chats": "7", "homeChats": "7", "homeScope": "all"])
let allNext = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: allPush)!, info: allPush, source: .alert, read: [], prev: optedIn, now: 600)
check(allNext.serverChats == C(homeChats: 7, homeScope: "all") && K2BadgeStore.counted(allNext) == 2 + 1,
  "an all push with the phone's Home: the alert adds its Home chat (2) + Home chat (1), not 7: \(K2BadgeStore.counted(allNext))")
// A server without the key: today's rule exactly (pushes carry nothing new).
let oldPush = lane(["kind": "thread", "addr": "nova", "conversationId": "c-nova"])
let oldNext = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: oldPush)!, info: oldPush, source: .alert, read: [],
  prev: T(unread: 10, waiting: 0, at: 0, scope: scope), now: 700)
check(oldNext.serverChats == nil && Set(oldNext.scope!.unread) == ["c-atlas", "c-nova"] && K2BadgeStore.counted(oldNext) == 2,
  "no key: the alert adds its Home chat as before")

// App writes: on with the numbers, off, or kept.
let w1 = K2BadgeStore.written(prev: nil, unread: 9, waiting: 0, home: nil, scope: .keep, chats: .server(homeC), tickets: nil, now: 1)
check(w1.serverChats == homeC && K2BadgeStore.counted(w1) == 2, "an app write turns it on with its numbers")
let w2 = K2BadgeStore.written(prev: w1, unread: 9, waiting: nil, home: nil, scope: .keep, chats: .keep, tickets: nil, now: 2)
check(w2.serverChats == homeC, "a write that says nothing keeps it")
let w3 = K2BadgeStore.written(prev: w1, unread: 9, waiting: nil, home: nil, scope: .keep, chats: .phone, tickets: nil, now: 3)
check(w3.serverChats == nil && K2BadgeStore.counted(w3) == 9, "phone: back to the phone's rule (the server lost the key)")
let w4 = K2BadgeStore.written(prev: w1, unread: 9, waiting: nil, home: nil, scope: .keep, chats: .server(C(homeChats: 1, homeScope: "home")), tickets: nil, now: 4)
check(K2BadgeStore.counted(w4) == 1, "the app's guess after a read here lowers it at once")

// Older files decode; new ones round-trip.
let withChats = K2BadgeStore.Totals(version: 1, servers: ["k": T(unread: 1, waiting: 0, at: 0, serverChats: allC)])
let rt = try? JSONDecoder().decode(K2BadgeStore.Totals.self, from: try! JSONEncoder().encode(withChats))
check(rt?.servers["k"]?.serverChats == allC, "the server's count round-trips")
check(dec?.servers["zed"]?.serverChats == nil, "a file from before has no server count")

// ── What still buzzes outside Home counts (rc.2: never 0 after a buzz) ──
let hs = S(addrs: ["atlas"], convs: ["c-atlas"], unread: [], asOf: 100)
let thread = { (extra: [AnyHashable: Any]) in lane(["kind": "thread", "msgKind": "text"]).merging(extra) { _, b in b } }
check(K2BadgeStore.isCard(thread(["msgKind": "choice"])) && K2BadgeStore.isCard(thread(["msgKind": "secret"]))
  && K2BadgeStore.isCard(thread(["permission": "1"])) && K2BadgeStore.isCard(thread(["approval": "1"]))
  && !K2BadgeStore.isCard(thread([:])), "cards: choice, secret, permission, approval; text is not")
check(K2BadgeStore.alertChat(of: thread(["addr": "other", "conversationId": "c-o", "permission": "1", "requestId": "pr_1"]), in: hs)
  == "card:c-o|pr_1", "a permission card outside Home counts by its request")
check(K2BadgeStore.alertChat(of: thread(["addr": "other", "conversationId": "c-o", "msgKind": "choice", "seq": "9"]), in: hs)
  == "card:c-o|s9", "a choice card without a request: by its seq")
check(K2BadgeStore.alertChat(of: thread(["addr": "atlas", "conversationId": "c-atlas", "permission": "1", "requestId": "pr_2"]), in: hs)
  == "c-atlas", "a Home chat's card counts once, as the Home chat")
check(K2BadgeStore.alertChat(of: lane(["kind": "project", "groupId": "g1"]), in: hs) == "p:g1", "a project chat: one each")
check(K2BadgeStore.alertChat(of: thread(["addr": "other", "conversationId": "c-o"]), in: hs) == nil,
  "a text message outside Home: nothing (it arrives quietly)")
check(K2BadgeStore.freshKey("card:c-o|pr_1") == "c-o" && K2BadgeStore.freshKey("p:g1") == "p:g1"
  && K2BadgeStore.freshKey("c-atlas") == "c-atlas", "fresh keys: a card answers to its conversation")
// The app saw that conversation after the alert: its own count wins.
let withCard = K2BadgeStore.addingAlert(hs, chat: "card:c-o|pr_1", now: 200)
check(K2BadgeStore.merging(app: hs, over: withCard, fresh: ["c-o": 210]).unread.isEmpty, "the app's later look at the card's chat replaces the alert's")
check(K2BadgeStore.merging(app: hs, over: withCard, fresh: [:]).unread == ["card:c-o|pr_1"], "until then the alert's card stays")
// A project read hint (`p:` from the plugin) takes it off.
let withProject = K2BadgeStore.addingAlert(hs, chat: "p:g1", now: 200)
check(K2BadgeStore.afterSilent(withProject, unread: 3, waiting: 0, read: ["p:g1"]).unread.isEmpty, "a project read hint takes it off")

// Every alert that buzzes raises the badge by at least one, on both NSE
// paths (Home chat, and Thread / project), with and without the key.
let buzzing: [(String, [AnyHashable: Any])] = [
  ("Home agent", thread(["addr": "atlas", "conversationId": "c-atlas"])),
  ("permission card outside Home", thread(["addr": "other", "conversationId": "c-o", "msgKind": "choice", "permission": "1", "requestId": "pr_1"])),
  ("approval card outside Home", thread(["addr": "other", "conversationId": "c-o", "approval": "1", "requestId": "ar_1"])),
  ("choice card outside Home", thread(["addr": "other", "conversationId": "c-o", "msgKind": "choice", "seq": "4"])),
  ("project chat", lane(["kind": "project", "groupId": "g1", "seq": "2"])),
  ("project chat, generic lane (no ids)", lane(["kind": "project"])),
  ("Home chat DM", lane(["kind": "home_chat", "conversationId": "dm1", "homeUnread": "1"])),
  ("Home chat DM without homeUnread", lane(["kind": "home_chat", "conversationId": "dm1"])),
  ("Thread, Home mode off (generic lane)", lane(["kind": "thread"])),
]
let quiet: [(String, [AnyHashable: Any])] = [
  ("text outside Home", thread(["addr": "other", "conversationId": "c-o"])),
  ("generic Thread lane in Home mode", lane(["kind": "thread"])),
  ("passive Home chat", lane(["kind": "home_chat", "conversationId": "dm1", "passive": "1"])),
  ("ticket", lane(["kind": "ticket", "feedbackId": "f1"])),
]
for (name, info) in quiet {
  check(!K2BadgeStore.buzzes(info, scope: hs), "quiet: \(name)")
}
let zero = lane(["unreadTotal": "0", "waitingTotal": "0"])
for (name, raw) in buzzing {
  let homeModeOff = name.contains("Home mode off")
  let prevScope: S? = homeModeOff ? nil : hs
  check(K2BadgeStore.buzzes(raw, scope: prevScope), "buzzes: \(name)")
  // Server totals at 0 as stored (a push sent before the count moved).
  let info = raw.merging(zero) { a, _ in a }.merging(["unreadTotal": "0"]) { _, b in b }
  let t = K2BadgeStore.totals(fromPush: info)!
  let starts: [(String, T)] = [
    ("phone rule", T(unread: 0, waiting: 0, at: 0, home: 0, scope: prevScope)),
    ("with the key, counts left out", T(unread: 0, waiting: 0, at: 0, home: 0, scope: prevScope, serverChats: C(homeChats: 0, homeScope: "home"))),
    ("with the key, homeScope all", T(unread: 0, waiting: 0, at: 0, home: 0, scope: prevScope, serverChats: C(homeChats: 0, homeScope: "all"))),
  ]
  for (mode, prev) in starts {
    let next = K2BadgeStore.pushed(t, info: info, source: .alert, read: [], prev: prev, now: 900)
    check(K2BadgeStore.counted(next) >= 1, "\(name), \(mode): never 0 after a buzz (\(K2BadgeStore.counted(next)))")
  }
  // From a badge already at 2 for other chats, the buzz adds its own.
  if !homeModeOff {
    let busy = T(unread: 0, waiting: 0, at: 0, home: 0, scope: S(addrs: ["atlas"], convs: ["c-atlas"], unread: ["x1", "x2"], asOf: 100))
    let next = K2BadgeStore.pushed(t, info: info, source: .alert, read: [], prev: busy, now: 900)
    check(K2BadgeStore.counted(next) >= 3, "\(name), phone rule: 2 → \(K2BadgeStore.counted(next))")
    let keyed = T(unread: 0, waiting: 0, at: 0, home: 0, scope: busy.scope, serverChats: C(homeChats: 2, homeScope: "home"))
    let nk = K2BadgeStore.pushed(t, info: info, source: .alert, read: [], prev: keyed, now: 900)
    check(K2BadgeStore.counted(nk) >= 3, "\(name), with the key (no numbers): 2 → \(K2BadgeStore.counted(nk))")
    let sent = info.merging(["chats": "3", "homeChats": "3", "homeScope": "home"]) { _, b in b }
    let ns = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: sent)!, info: sent, source: .alert, read: [], prev: keyed, now: 900)
    check(K2BadgeStore.counted(ns) >= 3, "\(name), with the key (the server's 3): 2 → \(K2BadgeStore.counted(ns))")
  }
}
// The same chat again adds nothing more (one per chat), but stays counted.
let again = thread(["addr": "atlas", "conversationId": "c-atlas"])
let once = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: again)!, info: again, source: .alert, read: [],
  prev: T(unread: 0, waiting: 0, at: 0, scope: hs), now: 1000)
let twice = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: again)!, info: again, source: .alert, read: [], prev: once, now: 1001)
check(K2BadgeStore.counted(once) == 1 && K2BadgeStore.counted(twice) == 1, "a second message in the same Home chat: still 1")
// A quiet message adds nothing and puts no placeholder in.
let q = thread(["addr": "other", "conversationId": "c-o"])
let qn = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: q)!, info: q, source: .alert, read: [], prev: T(unread: 0, waiting: 0, at: 0, scope: hs), now: 1000)
check(K2BadgeStore.counted(qn) == 0, "a quiet text outside Home adds nothing")
// The app's next summary replaces a placeholder.
let placeholder = K2BadgeStore.pushed(K2BadgeStore.totals(fromPush: lane(["kind": "project"]))!, info: lane(["kind": "project"]),
  source: .alert, read: [], prev: T(unread: 0, waiting: 0, at: 0, scope: hs), now: 1000)
check(K2BadgeStore.merging(app: S(addrs: [], convs: [], unread: [], asOf: 1500), over: placeholder.scope, fresh: [:]).unread.isEmpty,
  "a placeholder goes with the app's next summary")
// Tickets stay with the setting, cards or not.
var cardsAndTickets = K2BadgeStore.Totals(version: 1, servers: [
  "k": T(unread: 0, waiting: 2, at: 0, scope: S(addrs: [], convs: [], unread: ["card:c-o|0", "card:c-o|1", "p:g1"], asOf: 0), tickets: 4),
])
check(K2BadgeStore.sum(cardsAndTickets) == 3, "two cards and a project chat; tickets off")
cardsAndTickets.ticketsOn = true
check(K2BadgeStore.sum(cardsAndTickets) == 7, "tickets on: they add")

print(fails == 0 ? "ALL OK" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
