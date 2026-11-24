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
func full(_ caller: String) -> R.Action {
  .ring(.init(callId: "77", conv: "901", server: "s1", caller: caller))
}
let ring: [String: Any] = ["kind": "call", "callId": "77", "conversationId": "901", "callState": "ringing", "k2ServerId": "s1"]
check(R.action(info: ring, title: "Ada") == full("Ada"), "a sealed or clear ring")
if case .ring(let r) = R.action(info: ring, title: "Ada") { check(!r.generic, "with every id it isn't generic") }
var noState = ring
noState["callState"] = nil
check(R.action(info: noState, title: "Ada") == full("Ada"), "no callState is a ring (as the NSE reads it)")
var vid = ring
vid["video"] = "1"
check(R.action(info: vid, title: "Ada") == full("Ada"), "no video key in K2's pushes: one sent anyway changes nothing")
check(R.action(info: ring, title: "K2") == full("Incoming call"), "a generic title falls back to Incoming call")
check(R.action(info: ring, title: "K5") == full("Incoming call"), "the K5 generic title falls back too")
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
let genericRing = R.Action.ring(.init(callId: nil, conv: nil, server: nil, caller: "Incoming call"))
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

// ── the generic ring's lookup (GET /cli/home-chat/calls) ──
func body(_ o: Any) -> Data { try! JSONSerialization.data(withJSONObject: o) }
let one = body(["ok": true, "chat": "live", "calls": [["callId": "4455", "conv": "900", "startedBy": "200", "silent": false, "expiresAt": 1]]])
check(R.lookup(status: 200, body: one) == .found(callId: "4455", conv: "900"), "one ringing call: found")
check(R.lookup(status: 200, body: body(["ok": true, "chat": "live", "calls": []])) == .none, "nothing ringing: none")
let two = body(["ok": true, "chat": "live", "calls": [["callId": "1", "conv": "9"], ["callId": "2", "conv": "8"]]])
check(R.lookup(status: 200, body: two) == .none, "two ringing: can't tell, none")
let oneLeft = body(["ok": true, "chat": "live", "calls": [["callId": "1", "conv": "9", "ringing": false], ["callId": "2", "conv": "8", "ringing": true]]])
check(R.lookup(status: 200, body: oneLeft) == .found(callId: "2", conv: "8"), "an entry no longer ringing is skipped")
check(R.lookup(status: 200, body: body(["ok": true, "chat": "live", "calls": [["callId": 4455, "conv": 900]]])) == .found(callId: "4455", conv: "900"), "numbers as ids")
check(R.lookup(status: 200, body: body(["ok": true, "chat": "live", "calls": [["callId": "x", "conv": "900"]]])) == .none, "a bad id isn't a call")
check(R.lookup(status: 200, body: body(["ok": true, "chat": "connecting", "calls": []])) == .retry, "connecting (a daemon restart): retry")
check(R.lookup(status: 200, body: body(["ok": true, "chat": "unavailable", "calls": []])) == .failed, "unavailable: failed")
check(R.lookup(status: 200, body: body(["ok": true, "calls": [["callId": "1", "conv": "9"]]])) == .failed, "no chat field: not trusted")
check(R.lookup(status: 200, body: Data("nope".utf8)) == .retry, "unreadable: retry")
check(R.lookup(status: 404, body: body(["ok": false, "error": "home_chat_off"])) == .failed, "404 home_chat_off: failed")
check(R.lookup(status: 404, body: body(["ok": false, "error": ["code": "home_chat_off"]])) == .failed, "404 home_chat_off (nested): failed")
check(R.lookup(status: 404, body: Data("Not Found".utf8)) == .unsupported, "a plain 404 (no route): the webview")
check(R.lookup(status: 405, body: nil) == .unsupported, "405: the webview")
check(R.lookup(status: 503, body: body(["ok": false, "error": "chat_unavailable"])) == .retry, "503 chat_unavailable: retry")
check(R.lookup(status: 0, body: nil) == .retry, "no answer (network): retry")
check(R.lookup(status: 401, body: nil) == .failed, "401: failed")
check(R.lookupDelays.last! < R.genericResolveSecs, "the lookups fit inside the generic ring's wait")

print(fails == 0 ? "ALL OK" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
