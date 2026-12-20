// Checks the share sheet's donation log and prune plan (K2ShareTargets,
// K2ShareDonations): which suggestions a complete list read deletes, the
// one-time cleanup, a removed server. UIKit and Intents, so it is built for
// Mac Catalyst (or run in the iOS simulator), from ios/:
//   SDK=$(xcrun --sdk macosx --show-sdk-path)
//   swiftc -target arm64-apple-ios17.0-macabi -sdk "$SDK" \
//     -Fsystem "$SDK/System/iOSSupport/System/Library/Frameworks" \
//     Sources/K2ShareTargets.swift Sources/K2ShareDonations.swift ShareCheck/main.swift -o /tmp/k2sharecheck \
//     && /tmp/k2sharecheck
// No App Group here: only the pure parts run (the log as a value).
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) {
  if !ok {
    failures += 1
    print("FAIL", what)
  }
}

typealias T = K2ShareTargets

func entry(_ t: String, _ d: String = "out", at: Double, g: Bool? = true, k: String? = nil) -> T.Donated {
  T.Donated(t: t, p: "", d: d, at: at, g: g, k: k)
}

// ── A renamed agent (a new address): only its old suggestion goes ──────

do {
  var log = T.DonatedLog()
  log.cleaned = ["s1": 1, "s2": 1]
  log.entries = [
    "s1|agent|k2-companion": entry("K2 Companion", at: 100),
    "s1|agent|k5-companion": entry("K5 Companion", at: 200),
    "s1|agent|helper": entry("Helper", "in", at: 150),
    "s1|dm|conv-a": entry("Sam", at: 120),
    "s2|agent|k2-companion": entry("Other box agent", at: 100),
  ]
  let req = T.PruneRequest(
    server: "s1", kinds: [.agent], keep: ["s1|agent|k5-companion", "s1|agent|helper"], readAt: 1_000)
  let plan = T.planPrune(&log, req, now: 2_000)
  check(plan.gone == ["s1|agent|k2-companion"], "renamed: the old address is gone (\(plan.gone))")
  check(plan.deleteGroups == ["s1|agent|k2-companion"], "renamed: its own group is deleted")
  check(!plan.cleanup, "renamed: no cleanup once cleaned")
  check(log.entries["s1|agent|k2-companion"] == nil, "renamed: left the log")
  check(log.entries["s1|agent|k5-companion"] != nil, "renamed: the new address stays")
  check(log.entries["s1|agent|helper"] != nil, "another agent stays")
  check(log.entries["s1|dm|conv-a"] != nil, "a DM stays (not this read's kind)")
  check(log.entries["s2|agent|k2-companion"] != nil, "the same address on another server stays")
  check(T.isGone("s1|agent|k2-companion", in: log), "renamed: noted gone")
  check(!T.isGone("s1|agent|k5-companion", in: log), "the new address isn't gone")

  // Donated again later (the address came back): not gone any more.
  T.noteDonated(&log, id: "s1|agent|k2-companion", title: "K2 Companion", picture: nil, incoming: false, grouped: true, at: 3_000)
  check(!T.isGone("s1|agent|k2-companion", in: log), "donated again: not gone")
  check(log.gone == nil, "gone list empties")
}

// ── A donation after the read was asked is never pruned by it ──────────

do {
  var log = T.DonatedLog(cleaned: ["s1": 1])
  log.entries = ["s1|agent|new-agent": entry("New", "in", at: 1_500)]
  let plan = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: [], readAt: 1_000), now: 2_000)
  check(plan.gone.isEmpty, "a newer donation stays")
  check(log.entries["s1|agent|new-agent"] != nil, "a newer donation stays in the log")
}

// ── Home chat: DMs and channels, by conv, kind-agnostic keep ───────────

do {
  var log = T.DonatedLog(cleaned: ["s1": 1])
  log.entries = [
    "s1|channel|c-left": entry("general", at: 10),
    "s1|channel|c-here": entry("random", at: 10),
    "s1|dm|d-moved": entry("Sam", "in", at: 10),
    "s1|dm|d-here": entry("Kai", "in", at: 10),
    "s1|agent|gone-but-not-this-read": entry("Agent", at: 10),
  ]
  let keep: Set<String> = ["s1|channel|c-here", "s1|dm|c-here", "s1|dm|d-here", "s1|channel|d-here"]
  let plan = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.dm, .channel], keep: keep, readAt: 100), now: 200)
  check(Set(plan.gone) == ["s1|channel|c-left", "s1|dm|d-moved"], "chat: left channel and moved DM go (\(plan.gone))")
  check(log.entries["s1|agent|gone-but-not-this-read"] != nil, "chat read never prunes agents")
}

// ── Legacy donations (server-id group): the one-time cleanup ───────────

do {
  var log = T.DonatedLog()
  log.entries = [
    "s1|agent|old-name": entry("Old Name", at: 50, g: nil),
    "s1|agent|kept-legacy": entry("Kept", "in", at: 40, g: nil, k: "box|p1"),
    "s1|agent|kept-new": entry("Kept New", at: 60, g: true),
    "s1|channel|ch": entry("general", "in", at: 30, g: nil),
    "s2|agent|x": entry("Other", at: 10, g: nil),
  ]
  let req = T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept-legacy", "s1|agent|kept-new"], readAt: 100)
  let plan = T.planPrune(&log, req, now: 200)
  check(plan.gone == ["s1|agent|old-name"], "legacy: old name gone")
  check(plan.deleteGroups.isEmpty, "legacy: no own group to delete (the cleanup removes it)")
  check(plan.cleanup, "legacy: cleanup due on the first prune")
  check(plan.redonate == ["s1|channel|ch", "s1|agent|kept-legacy"], "legacy: redone oldest first, grouped ones not (\(plan.redonate))")
  check(log.cleaned == nil, "cleanup marked only once its delete worked")

  // What it donates again: the app's look wins, else the logged one; the
  // channel's received messages aren't redone; seeds the log doesn't know.
  let targets = [
    K2ShareDonations.Target(id: "s1|agent|kept-legacy", title: "Kept (renamed)", avatarKey: "share|s1|agent|kept-legacy"),
    K2ShareDonations.Target(id: "s1|agent|pre-log", title: "Pre Log", seed: "out"),
    K2ShareDonations.Target(id: "s1|dm|recent", title: "Recent", seed: "in"),
    K2ShareDonations.Target(id: "s1|channel|recent-ch", title: "recent", seed: "in"),
    K2ShareDonations.Target(id: "s1|agent|kept-new", title: "Kept New", seed: "out"),
    K2ShareDonations.Target(id: "s1|agent|old-name", title: "Old Name", seed: "out"),
    K2ShareDonations.Target(id: "s2|agent|y", title: "Other server", seed: "out"),
    K2ShareDonations.Target(id: "s1|agent|no-seed", title: "No seed"),
  ]
  let again = K2ShareDonations.cleanupDonations(plan, server: "s1", targets: targets)
  let ids = again.map { $0.0.id }
  check(
    ids == ["s1|agent|kept-legacy", "s1|agent|pre-log", "s1|dm|recent"],
    "cleanup donations (\(ids))")
  check(again.first?.0.title == "Kept (renamed)", "cleanup uses the app's current name")
  check(again.first?.1 == true, "cleanup keeps the direction (received)")
  check(again.first?.0.avatarKey == "share|s1|agent|kept-legacy", "cleanup uses the app's picture key")
  let fromLog = K2ShareDonations.cleanupDonations(plan, server: "s1", targets: [])
  check(fromLog.map { $0.0.avatarKey ?? "" } == ["box|p1"], "without the app's look: as logged")

  T.noteCleaned(&log, server: "s1", at: 300)
  let next = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: [], readAt: 400), now: 500)
  check(!next.cleanup, "cleanup only once per server")
  let other = T.planPrune(&log, T.PruneRequest(server: "s2", kinds: [.dm], keep: [], readAt: 400), now: 500)
  check(other.cleanup, "another server has its own cleanup")
}

// ── Two prunes of one server while its cleanup is in flight ────────────
// The agents read starts the one-time cleanup (it will donate the legacy
// entries again once the server group is deleted); the chat read prunes a
// DM meanwhile. That DM must not come back, and no second cleanup starts.

do {
  var log = T.DonatedLog()
  log.entries = [
    "s1|dm|gone-dm": entry("Old DM", "in", at: 10, g: nil),
    "s1|agent|kept": entry("Kept", at: 20, g: nil),
  ]
  let a = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 200)
  check(a.cleanup && a.redonate.contains("s1|dm|gone-dm"), "race: the first prune plans the cleanup")
  let b = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.dm, .channel], keep: [], readAt: 100), now: 201)
  check(b.gone == ["s1|dm|gone-dm"], "race: the second prune finds the DM gone")
  check(!b.cleanup, "race: no second cleanup while one is in flight")
  // The first prune's delete is done: it donates from the log as it is now.
  let aNow = T.cleanupNow(a, log: log, server: "s1")
  check(aNow.redonate == ["s1|agent|kept"], "race: the DM found gone meanwhile isn't donated again (\(aNow.redonate))")
  let seeds = K2ShareDonations.cleanupDonations(
    aNow, server: "s1", targets: [K2ShareDonations.Target(id: "s1|dm|gone-dm", title: "Old DM", seed: "in")])
  check(seeds.map { $0.0.id } == ["s1|agent|kept"], "race: nor seeded again (\(seeds.map { $0.0.id }))")
  T.noteCleaned(&log, server: "s1", at: 300)
  check(log.cleaning == nil && log.cleaned?["s1"] == 300, "race: cleanup done, marker cleared")
  check(T.isGone("s1|dm|gone-dm", in: log), "race: the DM stays gone")
}

do {
  // A forget during the cleanup: nothing of the server is donated again.
  var log = T.DonatedLog()
  log.entries = ["s1|agent|kept": entry("Kept", at: 20, g: nil)]
  let a = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 200)
  _ = T.forgetDonated(&log, server: "s1")
  check(T.cleanupNow(a, log: log, server: "s1").redonate.isEmpty, "forget mid-cleanup: nothing donated again")
  check(log.cleaning == nil, "forget mid-cleanup: marker cleared")

  // A failed delete, or a cleanup that never finished, lets the next one run.
  var l2 = T.DonatedLog()
  l2.entries = ["s1|agent|kept": entry("Kept", at: 20, g: nil)]
  _ = T.planPrune(&l2, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 200)
  T.noteCleanupFailed(&l2, server: "s1")
  check(T.planPrune(&l2, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 210).cleanup,
    "failed delete: the next prune cleans up")
  check(!T.planPrune(&l2, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 220).cleanup,
    "in flight again: no second")
  check(T.planPrune(&l2, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|kept"], readAt: 100), now: 210 + T.cleanupStaleAfter).cleanup,
    "a cleanup that never finished stops holding the next one back")
}

// ── After `clear` nothing is grouped by a server id ────────────────────

do {
  var log = T.DonatedLog(legacyFree: true)
  log.entries = ["s1|agent|a": entry("A", at: 1)]
  let plan = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: ["s1|agent|a"], readAt: 10), now: 20)
  check(!plan.cleanup, "legacy-free: no cleanup")
}

// ── Refused requests ───────────────────────────────────────────────────

do {
  var log = T.DonatedLog(cleaned: ["s1": 1])
  log.entries = ["s1|agent|a": entry("A", at: 1)]
  for bad in ["", "  ", "s1|x"] {
    let plan = T.planPrune(&log, T.PruneRequest(server: bad, kinds: [.agent], keep: [], readAt: 10), now: 20)
    check(plan == T.PrunePlan(), "bad server refused: \(bad)")
  }
  let none = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [], keep: [], readAt: 10), now: 20)
  check(none.gone.isEmpty, "no kinds: nothing gone")
}

// ── Evicted ids (grouped) are still deleted ────────────────────────────

do {
  var log = T.DonatedLog(cleaned: ["s1": 1])
  for n in 0..<(T.donatedMax + 2) {
    log.entries["s1|agent|a\(n)"] = entry("A\(n)", at: Double(n))
  }
  T.capDonatedLog(&log)
  check(log.entries.count == T.donatedMax, "log capped")
  check(log.ev == ["s1|agent|a0", "s1|agent|a1"] || log.ev == ["s1|agent|a1", "s1|agent|a0"], "evicted grouped ids kept (\(log.ev ?? []))")
  let keep = Set((2..<(T.donatedMax + 2)).map { "s1|agent|a\($0)" })
  let plan = T.planPrune(&log, T.PruneRequest(server: "s1", kinds: [.agent], keep: keep.union(["s1|agent|a1"]), readAt: 10_000), now: 10_001)
  check(plan.deleteGroups == ["s1|agent|a0"], "evicted and gone: its group is deleted (\(plan.deleteGroups))")
  check(log.ev == ["s1|agent|a1"], "evicted and still there: kept")
}

// ── A removed server ───────────────────────────────────────────────────

do {
  var log = T.DonatedLog()
  log.entries = [
    "s1|agent|a": entry("A", at: 1, g: true),
    "s1|dm|b": entry("B", at: 1, g: nil),
    "s2|agent|c": entry("C", at: 1, g: true),
  ]
  log.ev = ["s1|agent|old", "s2|agent|old"]
  log.gone = ["s1|agent|z": 5, "s2|agent|z": 5]
  check(T.forgetDonated(&log, server: "s1|agent").isEmpty, "forget: a server id with | is refused")
  check(log.entries.count == 3, "forget refused: nothing removed")
  let groups = T.forgetDonated(&log, server: "s1")
  check(groups == ["s1|agent|a", "s1|agent|old"], "forget: its conversations' groups (\(groups))")
  check(log.entries.keys.sorted() == ["s2|agent|c"], "forget: only the other server stays")
  check(log.ev == ["s2|agent|old"], "forget: evicted ids of it go")
  check(log.gone == ["s2|agent|z": 5], "forget: gone ids of it go")
  check(log.cleaned?["s1"] != nil, "forget: its server group is gone too (no cleanup later)")
}

// ── Old logs still read ────────────────────────────────────────────────

do {
  let old = #"{"v":1,"seededAt":12,"seededIn":3,"entries":{"s1|agent|a":{"t":"A","p":"","d":"out","at":5}}}"#
  let log = try? JSONDecoder().decode(T.DonatedLog.self, from: Data(old.utf8))
  check(log?.entries["s1|agent|a"]?.g == nil, "old entry: not grouped by itself")
  check(log?.cleaned == nil && log?.legacyFree == nil, "old log: cleanup due")
}

if failures == 0 {
  print("ShareCheck: all passed")
} else {
  print("ShareCheck: \(failures) failed")
  exit(1)
}
