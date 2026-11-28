// localAuth: Face ID (or Touch ID / Optic ID) with the passcode as the
// fallback, before the phone turns an agent's permission off (the agent
// drawer). Only a yes/no comes back: no key, no signature, no raw error.
//
//   ok           the device owner passed
//   cancelled    the person (or the system) cancelled
//   unavailable  no passcode set on this phone (nothing to check against)
//   failed       anything else

import Foundation
import LocalAuthentication

enum K2LocalAuth {
  static func check(reason: String, done: @escaping (_ ok: Bool, _ code: String) -> Void) {
    let ctx = LAContext()
    var probe: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &probe) else {
      done(false, "unavailable")
      return
    }
    let text = reason.trimmingCharacters(in: .whitespacesAndNewlines)
    ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: text.isEmpty ? "Confirm it's you" : text) { ok, error in
      DispatchQueue.main.async {
        if ok {
          done(true, "ok")
          return
        }
        let code = (error as NSError?)?.code ?? 0
        switch code {
        case LAError.userCancel.rawValue, LAError.systemCancel.rawValue, LAError.appCancel.rawValue:
          done(false, "cancelled")
        case LAError.passcodeNotSet.rawValue:
          done(false, "unavailable")
        default:
          done(false, "failed")
        }
      }
    }
  }
}
