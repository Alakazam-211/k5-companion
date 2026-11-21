// Checks K2VoipRing's rules (no device needed):
//   swiftc Sources/K2VoipRing.swift VoipCheck/main.swift -o /tmp/k2voip && /tmp/k2voip

import Foundation
var fails = 0
func check(_ c: Bool, _ m: String) { if !c { fails += 1; print("FAIL", m) } else { print("ok  ", m) } }
typealias R = K2VoipRing

// ── callId → UUID ──
let u1 = R.uuid(callId: "880011")
check(u1?.uuidString == "6B320CA1-1000-0000-0000-000000880011", "uuid of 880011: \(String(describing: u1))")
check(R.uuid(callId: "880011") == u1, "the same call id gives the same UUID")
check(R.uuid(callId: "880012") != u1, "another call id gives another UUID")
check(u1.flatMap(R.callId(of:)) == "880011", "the call id comes back from its UUID")
let big = "18446744073709551615"
check(R.uuid(callId: big).flatMap(R.callId(of:)) == big, "20 digits round-trip")
check(R.uuid(callId: "123456789012345678901") == nil, "21 digits: nil")
check(R.uuid(callId: "12a") == nil && R.uuid(callId: "") == nil && R.uuid(callId: "-1") == nil, "non-digits: nil")
check(R.uuid(callId: " 42 ").flatMap(R.callId(of:)) == "42", "spaces trimmed")
check(R.callId(of: UUID()) == nil, "a random UUID is not ours")
check(R.uuid(callId: "0").flatMap(R.callId(of:)) == "0", "call id 0 round-trips")

// ── push → action ──
func full(_ caller: String, video: Bool = false) -> R.Action {
  .ring(.init(callId: "77", conv: "901", server: "s1", caller: caller, video: video))
}
let ring: [String: Any] = ["kind": "call", "callId": "77", "conversationId": "901", "callState": "ringing", "k2ServerId": "s1"]
check(R.action(info: ring, title: "Ada") == full("Ada"), "a sealed or clear ring")
if case .ring(let r) = R.action(info: ring, title: "Ada") { check(!r.generic, "with every id it isn't generic") }
var noState = ring
noState["callState"] = nil
check(R.action(info: noState, title: "Ada") == full("Ada"), "no callState is a ring (as the NSE reads it)")
var vid = ring
vid["video"] = "1"
check(R.action(info: vid, title: "Ada") == full("Ada", video: true), "video \"1\" rings as video")
check(R.action(info: ring, title: "K2") == full("Incoming call"), "a generic title falls back to Incoming call")
var named = ring
named["callerName"] = "Bea"
check(R.action(info: named, title: "") == full("Bea"), "callerName when there is no title")
func state(_ s: String) -> [String: Any] { var i = ring; i["callState"] = s; return i }
check(R.action(info: state("missed"), title: "Ada") == .end(callId: "77", reason: .unanswered), "missed → unanswered")
check(R.action(info: state("answered"), title: "Ada") == .end(callId: "77", reason: .answeredElsewhere), "answered → answeredElsewhere")
check(R.action(info: state("ended"), title: "Ada") == .end(callId: "77", reason: .remoteEnded), "ended → remoteEnded")
check(R.action(info: state("declined"), title: "Ada") == .end(callId: "77", reason: .declinedElsewhere), "declined → declinedElsewhere")
check(R.action(info: state("cancelled"), title: "Ada") == .end(callId: "77", reason: .remoteEnded), "an unknown end → remoteEnded")
// The no-content ring ("K2" / "Incoming call", no ids): generic.
let genericRing = R.Action.ring(.init(callId: nil, conv: nil, server: nil, caller: "Incoming call", video: false))
check(R.action(info: ["kind": "call", "subdomain": "riley", "badgeKey": "bk"], title: "K2") == genericRing, "the no-content ring rings generic")
if case .ring(let r) = R.action(info: ["kind": "call"], title: "K2") { check(r.generic, "and is generic") }
check(R.action(info: [:], title: nil) == genericRing, "no kind at all: generic")
check(R.action(info: nil, title: nil, failure: "locked") == genericRing, "a sealed ring that can't be opened (locked, no key) rings generic")
check(R.action(info: nil, title: nil, failure: "no-key") == genericRing, "no key: generic")
check(R.action(info: nil, title: nil, failure: "replay") == .fail("replay"), "a replay (the NSE opened it first): fail")
check(R.action(info: ["kind": "home_chat"], title: "x") == .fail("not a call: home_chat"), "another kind: fail")
var noServer = ring
noServer["k2ServerId"] = nil
if case .ring(let r) = R.action(info: noServer, title: "Ada") {
  check(r.generic && r.callId == "77" && r.conv == "901" && r.caller == "Ada", "a clear ring from a server not found here: generic, ids kept")
} else { check(false, "noServer ring") }
var badId = ring
badId["callId"] = "abc"
if case .ring(let r) = R.action(info: badId, title: "Ada") { check(r.generic && r.callId == nil, "a bad call id: generic") }
var endNoConv = state("missed")
endNoConv["conversationId"] = nil
check(R.action(info: endNoConv, title: "") == .end(callId: "77", reason: .unanswered), "an end needs only the call id")

// ── a second VoIP push for the same call ──
let t0 = 50_000.0
check(R.ringStep(callId: "77", live: false, reported: [:], now: t0) == .report, "new: report")
check(R.ringStep(callId: "77", live: true, reported: ["77": t0 - 2], now: t0) == .collapse, "ringing here: collapse into it")
check(R.ringStep(callId: "77", live: false, reported: ["77": t0 - 20], now: t0) == .reportAndEnd, "reported and over: report and end")
check(R.ringStep(callId: "77", live: false, reported: ["77": t0 - 500], now: t0) == .report, "long ago: a new ring")
check(R.ringStep(callId: nil, live: false, reported: ["77": t0], now: t0) == .report, "generic: report")

// ── the NSE's double-ring rule ──
let now = 10_000.0
check(R.nseRing(callId: "77", reported: [:], now: now) == .show, "nothing reported: show")
check(R.nseRing(callId: "77", reported: ["77": now - 3], now: now) == .quiet, "reported 3 s ago: quiet")
check(R.nseRing(callId: "77", reported: ["78": now - 3], now: now) == .show, "another call reported: show")
check(R.nseRing(callId: "77", reported: ["77": now - 200], now: now) == .show, "reported long ago: show")
check(R.nseRing(callId: "77", reported: ["77": now + 600], now: now) == .show, "a clock in the future: show")
check(R.nseUnopenedRing(reported: ["5": now - 10], now: now) == .quiet, "unopened, a call reported 10 s ago: quiet")
check(R.nseUnopenedRing(reported: ["5": now - 90], now: now) == .show, "unopened, nothing recent: show")
check(R.nseUnopenedRing(reported: [:], now: now) == .show, "unopened, nothing reported: show")
check(R.pruned(["a": now - 1, "b": now - 500, "c": now + 900], now: now) == ["a": now - 1], "prune keeps the recent ones")

print(fails == 0 ? "ALL OK" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
