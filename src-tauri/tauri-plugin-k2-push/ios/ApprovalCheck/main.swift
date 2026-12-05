// Holds the phone's signed-approval reader (ios/Approval) to K2's shared
// fixtures (wire contract §10), on macOS:
//   cd src-tauri/tauri-plugin-k2-push/ios && swift run ApprovalCheck [fixtures dir]
// or, without the Tauri package (a fresh worktree), with swiftc alone:
//   swiftc -parse-as-library -emit-library -static -emit-module -module-name K2Approval \
//     -emit-module-path $B/K2Approval.swiftmodule -o $B/libK2Approval.a Approval/*.swift
//   swiftc -I $B -L $B -lK2Approval ApprovalCheck/main.swift -o $B/ApprovalCheck
//   $B/ApprovalCheck "$PWD/ApprovalCheck/sa1"
// Every valid payload parses and its screen text equals the .txt; every
// invalid one is refused with its code; key ids and words match keys.json;
// records rebuild byte for byte.
import Foundation
import K2Approval

let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let dir = CommandLine.arguments.dropFirst().first.map { URL(fileURLWithPath: $0) } ?? here.appendingPathComponent("sa1")
func file(_ p: String) -> Data { try! Data(contentsOf: dir.appendingPathComponent(p)) }
func json(_ p: String) -> [String: Any] { try! JSONSerialization.jsonObject(with: file(p)) as! [String: Any] }

var failed = 0
var passed = 0
func check(_ ok: Bool, _ what: String) {
  if ok { passed += 1 } else { failed += 1; print("FAIL \(what)") }
}

// Payloads.
let manifest = json("payloads.json")
for v in manifest["valid"] as! [[String: Any]] {
  let name = v["name"] as! String
  do {
    let p = try K2ApprovalPayload.parse(file(v["payload"] as! String))
    let want = String(decoding: file(v["display"] as! String), as: UTF8.self)
    check(p.text == want, "valid \(name): text\n--- got\n\(p.text)--- want\n\(want)")
    check(p.bytes == Array(file(v["payload"] as! String)), "valid \(name): bytes kept")
  } catch {
    check(false, "valid \(name): refused \(error)")
  }
}
for v in manifest["invalid"] as! [[String: Any]] {
  let name = v["name"] as! String
  let code = v["code"] as! String
  do {
    _ = try K2ApprovalPayload.parse(file(v["payload"] as! String))
    check(false, "invalid \(name): accepted (want \(code))")
  } catch let r as K2ApprovalRefusal {
    check(r.code.rawValue == code, "invalid \(name): got \(r.code.rawValue) (\(r.message)), want \(code)")
  } catch {
    check(false, "invalid \(name): \(error)")
  }
}

// k2.release v2 (Windows code signing, slot ac): each refusal's exact
// wording (payload.rs check_known), from the fixtures and from edits of
// release-windows-signing, so every new verdict is reached.
func refusal(_ bytes: [UInt8]) -> String {
  do { _ = try K2ApprovalPayload.parse(bytes); return "ok" } catch let r as K2ApprovalRefusal { return r.description } catch { return "?" }
}
let releaseRefusals: [(String, String)] = [
  ("release-kind-v-3", "shape: k2.release: version 3 is not one this reader knows (1, 2)"),
  ("release-v2-without-ac", "shape: k2.release: body field ac_subject is missing"),
  ("release-v1-with-ac-slot", "shape: k2.release: unexpected body field ac_subject"),
  ("release-v1-ac-fields-no-slot", "shape: k2.release: unexpected body field ac_subject"),
  ("release-v2-missing-ac-files", "shape: k2.release: body field ac_files is missing"),
  ("release-v2-ac-files-zero", "shape: k2.release: ac_files must be a whole number from 1 to 64"),
  ("release-v2-ac-max-per-role-ten", "shape: k2.release: ac_max_per_role must be a whole number from 1 to 9"),
  ("release-v2-ac-subject-empty", "shape: k2.release: ac_subject must be printable text of 1 to 128 characters"),
  ("access-kind-v-2", "shape: k2.agent.access: version 2 is not one this reader knows (1)"),
]
for (name, want) in releaseRefusals {
  let got = refusal(Array(file("payloads/invalid/\(name).bin")))
  check(got == want, "wording \(name): got \(got), want \(want)")
}
let win = String(decoding: file("payloads/valid/release-windows-signing.bin").dropFirst(K2ApprovalPayload.prefix.count), as: UTF8.self)
let acSubject = "\"ac_subject\":\"LZTEK, LLC\""
let acUnchecked = "\"ac_unchecked\":\"k5-app.exe, k2-daemon.exe, k5-cli.exe, the 3 document workers, the uninstaller and the installer\""
let acBlock = ",\(acSubject),\"ac_files\":14,\"ac_max_per_role\":2,\(acUnchecked)"
check(win.contains(acBlock) && win.contains("\"slots\":[\"u1\",\"u2\",\"ac\"]") && win.contains("\"kind_v\":2"), "windows-signing: edit anchors")
func winEdit(_ edits: [(String, String)]) -> [UInt8] {
  var t = win
  for (a, b) in edits { t = t.replacingOccurrences(of: a, with: b) }
  return K2ApprovalPayload.prefix + Array(t.utf8)
}
let shapeP = "shape: k2.release: "
let slotMsg = shapeP + "the ac slot needs version 2 and its ac fields; version 2 needs the ac slot"
let subjectMsg = shapeP + "ac_subject must be printable text of 1 to 128 characters"
let uncheckedMsg = shapeP + "ac_unchecked must be printable text of 1 to 300 characters"
let filesMsg = shapeP + "ac_files must be a whole number from 1 to 64"
let perRoleMsg = shapeP + "ac_max_per_role must be a whole number from 1 to 9"
let edited: [(String, [(String, String)], String)] = [
  ("v1, ac slot, no ac fields", [("\"kind_v\":2", "\"kind_v\":1"), (acBlock, "")], slotMsg),
  ("v2, ac fields, no ac slot", [("\"slots\":[\"u1\",\"u2\",\"ac\"]", "\"slots\":[\"u1\",\"u2\"]")], slotMsg),
  ("v2, extra field", [("\"ac_files\":14", "\"ac_files\":14,\"project\":\"other\"")], shapeP + "unexpected body field project"),
  ("ac_subject 129", [(acSubject, "\"ac_subject\":\"\(String(repeating: "a", count: 129))\"")], subjectMsg),
  ("ac_subject number", [(acSubject, "\"ac_subject\":7")], subjectMsg),
  ("ac_unchecked empty", [(acUnchecked, "\"ac_unchecked\":\"\"")], uncheckedMsg),
  ("ac_unchecked 301", [(acUnchecked, "\"ac_unchecked\":\"\(String(repeating: "a", count: 301))\"")], uncheckedMsg),
  ("ac_files 65", [("\"ac_files\":14", "\"ac_files\":65")], filesMsg),
  ("ac_files string", [("\"ac_files\":14", "\"ac_files\":\"14\"")], filesMsg),
  ("ac_max_per_role 0", [("\"ac_max_per_role\":2", "\"ac_max_per_role\":0")], perRoleMsg),
  ("ac_max_per_role bool", [("\"ac_max_per_role\":2", "\"ac_max_per_role\":true")], perRoleMsg),
  // Controls never get past the strict reader (as in Rust: json.rs refuses
  // them before check_known's is_control test).
  ("ac_subject control", [(acSubject, "\"ac_subject\":\"a\\u0085b\"")], "forbidden_char: a string holds U+0085, which is not allowed in a signed approval"),
]
for (what, edits, want) in edited {
  let got = refusal(winEdit(edits))
  check(got == want, "v2 \(what): got \(got), want \(want)")
}
// Edges that stay valid, and the "each at most" wording.
func winLine(_ edits: [(String, String)]) -> String {
  guard let p = try? K2ApprovalPayload.parse(winEdit(edits)) else { return "refused" }
  return p.lines.first(where: { $0.hasPrefix("Windows programs:") }) ?? "no line"
}
let winTail = "have no independent check)."
for (what, edits, want) in [
  ("ac_max_per_role 1", [("\"ac_max_per_role\":2", "\"ac_max_per_role\":1")], "each at most once ("),
  ("ac_max_per_role 9", [("\"ac_max_per_role\":2", "\"ac_max_per_role\":9")], "each at most 9 times ("),
  ("ac_files 64", [("\"ac_files\":14", "\"ac_files\":64")], "Windows programs: up to 64, signed as LZTEK, LLC, each at most twice ("),
  ("ac_files 1", [("\"ac_files\":14", "\"ac_files\":1")], "Windows programs: up to 1, "),
  ("ac_subject 128 two-byte chars", [(acSubject, "\"ac_subject\":\"\(String(repeating: "\u{e9}", count: 128))\"")], "signed as \(String(repeating: "\u{e9}", count: 128)), "),
  ("ac_unchecked 300", [(acUnchecked, "\"ac_unchecked\":\"\(String(repeating: "a", count: 300))\"")], "(\(String(repeating: "a", count: 300)) \(winTail)"),
] as [(String, [(String, String)], String)] {
  let line = winLine(edits)
  check(line.contains(want) && line.hasSuffix(winTail), "v2 \(what): \(line)")
}
// v1 shows no Windows programs line; the prompt line is unchanged for v2.
if let r = try? K2ApprovalPayload.parse(file("payloads/valid/release.bin")) {
  check(!r.lines.contains(where: { $0.hasPrefix("Windows programs:") }), "v1: no Windows programs line")
}
if let w = try? K2ApprovalPayload.parse(file("payloads/valid/release-windows-signing.bin")) {
  check(w.promptReason == "Approve K2 release 0.46.13 for k2sign@build-mac", "reason release v2: \(w.promptReason)")
  check(w.isKnownKind, "release v2: known kind")
} else {
  check(false, "release-windows-signing refused")
}

// Word list.
let words = String(decoding: file("wordlist.txt"), as: UTF8.self).split(separator: "\n").map(String.init)
check(words == K2ApprovalWords.list, "wordlist.txt equals K2ApprovalWords.list")

// Key ids and words from the PEMs.
func spki(pem: String) -> Data {
  let b64 = pem.split(separator: "\n").filter { !$0.hasPrefix("-----") }.joined()
  return Data(base64Encoded: b64)!
}
let keys = json("keys.json")
for (name, any) in keys {
  guard let k = any as? [String: Any], (k["alg"] as? String) == "ES256",
    let pemData = try? Data(contentsOf: dir.appendingPathComponent("keys/\(name).pem"))
  else { continue }
  let der = spki(pem: String(decoding: pemData, as: UTF8.self))
  let id = K2ApprovalKeyId.keyId(spki: der)
  check(id == k["key_id"] as? String, "key \(name): key id \(id)")
  check(K2ApprovalKeyId.words(keyId: id) == k["words"] as? String, "key \(name): words")
  // A raw point rebuilds the same SPKI (what the phone does with SecKey).
  check(K2ApprovalKeyId.spki(rawPoint: der.suffix(65)) == der, "key \(name): SPKI from raw point")
}

// Records rebuild byte for byte.
let records = (try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("records").path)) ?? []
for r in records.sorted() where r.hasSuffix(".json") {
  let text = String(decoding: file("records/\(r)"), as: UTF8.self).trimmingCharacters(in: .newlines)
  let o = try! JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
  guard (o["alg"] as? String) == "ES256", let p = Data(base64Encoded: o["payload_b64"] as! String),
    let s = Data(base64Encoded: o["sig_b64"] as! String)
  else { continue }
  let built = K2ApprovalRecord.json(payload: Array(p), keyId: o["key_id"] as! String, signatureDER: s)
  check(built == text, "record \(r): rebuilt\n\(built)\n\(text)")
}

// Reader edge cases from json.rs's own tests.
func code(_ t: String) -> String {
  do { _ = try K2StrictJSON.parse(Array(t.utf8)); return "ok" } catch let r as K2ApprovalRefusal { return r.code.rawValue } catch { return "?" }
}
let edges: [(String, String)] = [
  ("{\"a\":1,\"a\":2}", "duplicate_key"), ("{\"nonce\":1,\"\\u006eonce\":2}", "duplicate_key"),
  ("{\"\u{e9}\":1,\"e\u{301}\":2}", "ok"),
  ("1.5", "not_integer"), ("1e3", "not_integer"), ("-0", "not_integer"), ("9007199254740992", "not_integer"),
  ("123456789012345678901234567890", "not_integer"), ("9007199254740991", "ok"), ("-9007199254740991", "ok"),
  ("\"a\\u202eb\"", "forbidden_char"), ("\"a\u{202e}b\"", "forbidden_char"), ("\"a\u{200b}b\"", "forbidden_char"),
  ("\"a\\nb\"", "forbidden_char"), ("\"a\nb\"", "forbidden_char"), ("\"\\ud800\"", "forbidden_char"),
  ("\"\\ud800\\u0041\"", "forbidden_char"), ("\"\\udc00\"", "forbidden_char"), ("\"\u{fe0f}\"", "forbidden_char"),
  ("\"\u{e0041}\"", "forbidden_char"), ("\"\u{ffff}\"", "forbidden_char"), ("\"\\ud83d\\ude00\"", "ok"),
  ("{} x", "json"), ("{", "json"), ("01", "json"), ("NaN", "json"), ("\u{feff}{}", "json"), ("\"\\x\"", "json"),
  ("[[[[[[[[[]]]]]]]]]", "json"), ("[[[[[[[[]]]]]]]]", "ok"),
]
for (t, want) in edges { check(code(t) == want, "edge \(t.debugDescription): got \(code(t)), want \(want)") }
check(K2StrictJSON.firstInvalidUTF8([0xED, 0xA0, 0x80]) == 0, "utf8: encoded surrogate refused")
check(K2StrictJSON.firstInvalidUTF8([0xC0, 0x80]) == 0, "utf8: overlong refused")
check(K2StrictJSON.firstInvalidUTF8([0x41, 0xE2, 0x82]) == 1, "utf8: cut short refused")
check(K2StrictJSON.firstInvalidUTF8(Array("é😀".utf8)) == nil, "utf8: good text")
check(K2ApprovalTime.parseUTC("2026-11-11T14:00:00Z") == 1_794_405_600, "time: epoch")
check(K2ApprovalTime.parseUTC("2028-02-29T00:00:00Z") != nil, "time: leap day")
for bad in ["2026-02-29T00:00:00Z", "2026-11-11T14:00:00.5Z", "2026-11-11T24:00:00Z", "1999-12-31T23:59:59Z", "2026-13-01T00:00:00Z"] {
  check(K2ApprovalTime.parseUTC(bad) == nil, "time: \(bad) refused")
}

// The Touch ID / passcode prompt line (K2 Design 11-11).
func reason(_ kind: String, _ body: String = "{\"x\":\"y\"}") -> String {
  let json = "{\"kind\":\"\(kind)\",\"kind_v\":1,\"rp\":\"k2sign@build-mac\",\"approver\":\"r\",\"approver_keys\":[\"\(String(repeating: "a", count: 64))\"],\"nonce\":\"\(String(repeating: "0", count: 32))\",\"issued\":\"2026-11-11T14:00:00Z\",\"answer_by\":\"2026-11-11T14:15:00Z\",\"body\":\(body)}"
  return (try? K2ApprovalPayload.parse(K2ApprovalPayload.prefix + Array(json.utf8)).promptReason) ?? "refused"
}
check(reason("k2.delete") == "Approve a delete for k2sign@build-mac", "reason k2.delete: \(reason("k2.delete"))")
check(reason("k2.send") == "Approve a send for k2sign@build-mac", "reason k2.send")
check(reason("k2.device.add") == "Approve a new device for k2sign@build-mac", "reason k2.device.add")
check(reason("k2.confirm") == "Approve this for k2sign@build-mac", "reason k2.confirm")
check(reason("com.example.refund") == "Approve a com.example.refund request for k2sign@build-mac", "reason unknown kind")
if let r = try? K2ApprovalPayload.parse(file("payloads/valid/release.bin")) {
  check(r.promptReason == "Approve K2 release 0.46.13 for k2sign@build-mac", "reason release: \(r.promptReason)")
}
for f in ["agent-access", "agent-access-app-core"] {
  if let a = try? K2ApprovalPayload.parse(file("payloads/valid/\(f).bin")) {
    check(a.promptReason == "Turn ON a permission for k2-gardener", "reason \(f): \(a.promptReason)")
    check(a.isKnownKind, "\(f): known kind")
  } else {
    check(false, "reason \(f): refused")
  }
}

// Enrolment challenge and client data.
let ch = K2ApprovalEnrol.challenge(hex: String(repeating: "0a", count: 32))
check(ch == [UInt8](repeating: 10, count: 32), "enrol: 64 hex")
check(K2ApprovalEnrol.challenge(hex: "0A0A 0a0a" + String(repeating: "0a", count: 28) + "\n") == ch, "enrol: case and spaces forgiven")
check(K2ApprovalEnrol.challenge(hex: String(repeating: "0a", count: 31)) == nil, "enrol: short refused")
check(K2ApprovalEnrol.challenge(hex: String(repeating: "zz", count: 32)) == nil, "enrol: not hex refused")
let cd = K2ApprovalEnrol.clientData(challenge: ch!, biometric: Data([1]), credential: Data([2]))
check(cd == Data(Array("K2-APPROVER-ENROL-1".utf8) + [0] + ch! + [1, 2]), "enrol: client data layout")

print("ApprovalCheck: \(passed) passed, \(failed) failed")
exit(failed == 0 ? 0 : 1)
