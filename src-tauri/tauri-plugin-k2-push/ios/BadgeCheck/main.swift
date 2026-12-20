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

print(fails == 0 ? "ALL OK" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
