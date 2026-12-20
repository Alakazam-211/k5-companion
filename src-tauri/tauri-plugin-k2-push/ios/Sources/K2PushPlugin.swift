// K2 Companion push plugin — iOS half (Companion C6; feedback PRD §8.1).
//
// DORMANT-FIRST: this file must behave in a build with NO Push
// Notifications capability / `aps-environment` entitlement (today's
// shipped state). The load path only installs hooks — it never talks to
// APNs and never prompts. The availability probe uses
// `registerForRemoteNotifications`, which is prompt-free by design;
// without the entitlement it fails fast ("no valid 'aps-environment'
// entitlement string found", code 3000) and we surface that as
// `available: false` — never a crash, never a rejection.
//
// Token capture: tao's UIApplicationDelegate does not implement the
// remote-notification callbacks, so we splice them onto the live
// delegate class at runtime (class_addMethod; if a future tao version
// adds its own implementations we wrap and call the originals). Three
// traps this must survive (all bit us on-device):
//   1. UIApplication caches the delegate's respondsToSelector answers
//      in a flags bitfield when setDelegate: runs — tao sets the
//      delegate at app start, before the plugin loads, so methods
//      added later are never called until the delegate is RE-assigned.
//   2. The live delegate's runtime class may differ from what an early
//      hook saw (late-set or KVO-wrapped delegate), so hooks install
//      lazily at probe time against object_getClass(delegate) and are
//      re-verified before every registration.
//   3. registerForRemoteNotifications and the delegate mutation are
//      main-thread work; everything below is confined to main.
//
// Taps: we become the UNUserNotificationCenter delegate. A tap while
// running triggers the `tap` event; every tap is ALSO buffered so a
// cold-start tap (delegate set after the system delivered the response)
// can be drained by JS via `getLaunchTap`.
//
// Avatars: `cacheAvatars` writes each workspace's icon as a 128px PNG
// into the App Group container (`K2AvatarStore` below). The Notification
// Service Extension (gen/apple/K2NotificationService) reads it to show
// the agent's picture on a Thread push (Communication Notifications).
// Without the App Group entitlement the container is nil and the command
// answers `available: false` — dormant, like the rest of this file.
//
// Badge (K2 0.46.1): the app-icon badge is the sum of each server's
// `unreadTotal`, kept in the App Group by `K2BadgeStore` (K2BadgeStore.swift,
// the same source file the NSE compiles). Three writers:
//   - the NSE, for Thread / project-chat alert pushes carrying totals;
//   - this plugin, for the silent `{kind:"badge"}` push
//     (`application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`,
//     spliced like the token callbacks; needs UIBackgroundModes
//     remote-notification). Foreground deliveries arrive here too;
//   - JS, via `setServerTotals` / `clearServerTotals` (live frames, list
//     fetches, server removed / signed out). JS also gives each server's
//     Home scope (`mode` "home" + `scope`: the badge counts Home chats, not
//     the server's total) or `mode` "server", and the signed-in servers'
//     keys (`clearServerTotals {keep}`: every other entry goes). A server
//     that counts the badge's chats itself (K5 0.47.7) gets `chatsMode`
//     "server" with `homeChats` + `homeScope`; "phone" = it doesn't.
// Each sets the icon badge to the new sum and emits `badgeTotals`
// `{key, subdomain?, badgeKey?, unread, waiting, sum}` so a running UI can
// update. The store key is the push's `badgeKey` (K2 0.46.1) when present,
// else its `subdomain`; JS sends the key it picked the same way.

import SwiftRs
import Tauri
import UIKit
import UserNotifications
import WebKit
import ObjectiveC.runtime
import os.log

/// Console breadcrumb. Grep the device stream for "K2Push".
private func pushLog(_ message: String) {
  os_log("[K2Push] %{public}@", log: OSLog(subsystem: "com.alakazamlabs.k2so.companion", category: "k2push"), type: .default, message)
}

/// Registration outcome: an APNs token hex string, or a human-readable
/// failure reason (Result<String, String> needs Failure: Error).
private enum TokenResult {
  case success(String)
  case failure(String)
}

class K2PushPlugin: Plugin {
  // The delegate-hook C blocks need a way back into the instance; the
  // PluginManager keeps the plugin alive for the app's lifetime.
  static var shared: K2PushPlugin?
  /// The Home chat on screen (saved server id, Sew conversation), set by
  /// `notificationOp homeChatViewing`. Under `homeChatLock` (the
  /// notification delegate may run off the main thread).
  private static var homeChatOpen: (server: String, conv: String)?
  private static let homeChatLock = NSLock()

  static var homeChatOnScreen: (server: String, conv: String)? {
    get {
      homeChatLock.lock()
      defer { homeChatLock.unlock() }
      return homeChatOpen
    }
    set {
      homeChatLock.lock()
      homeChatOpen = newValue
      homeChatLock.unlock()
    }
  }

  /// A Home chat push for the chat on screen (K2 0.46.16): no banner. Its
  /// server is the saved server whose key opened it (`k2ServerId`, sealed
  /// pushes only; Home chat text is never on the clear lane).
  static func isHomeChatOnScreen(_ info: [AnyHashable: Any]) -> Bool {
    guard let open = homeChatOnScreen, (info["kind"] as? String) == "home_chat",
      let server = info["k2ServerId"] as? String, let conv = info["conversationId"] as? String
    else { return false }
    return server == open.server && conv.trimmingCharacters(in: .whitespacesAndNewlines) == open.conv
  }

  private var apnsToken: String?
  /// `wireCallShim` ran (main queue).
  private var callShimWired = false
  /// A VoIP ring answered in CallKit, for the webview to adopt (`callOp
  /// voipTake`, main queue): `{server, conv, callId, title, video, at}`.
  private var pendingAnswer: [String: Any]?
  private var waiters: [(TokenResult) -> Void] = []
  private var launchTap: [String: Any]?
  /// The runtime class the callbacks are currently spliced onto, plus a
  /// short human description ("AppDelegate add+add") for reason strings.
  private var hookedClass: AnyClass?
  private var hookDescription = "not installed"
  private let tapDelegate = K2PushTapDelegate()
  /// `callOp haptic` (main thread only).
  private lazy var tileHaptic = UIImpactFeedbackGenerator(style: .light)

  override init() {
    super.init()
    K2PushPlugin.shared = self
    // Silent badge pushes can launch the app in the background, where the
    // webview (and so `load`) may come late or not at all. Try the hooks
    // as soon as the main run loop turns; harmless if `load` repeats it.
    DispatchQueue.main.async {
      _ = self.ensureDelegateHooks()
      // A DM call's VoIP ring (K2VoipPush): the call shim's events wired
      // first (an answer may come before the webview loads), then PushKit,
      // as early in the launch as this plugin runs, so a VoIP push that
      // launched the app is handed over.
      self.wireCallShim()
      if #available(iOS 14.0, *) {
        K2VoipPush.shared.onToken = { [weak self] token in
          if let data = JSTypes.coerceDictionaryToJSObject(["token": token]) { self?.trigger("voipToken", data: data) }
        }
        K2VoipPush.shared.start()
      }
    }
  }

  /// The call shim's events: to Rust (`voiceWatch`'s channel), which acts
  /// on them through the voice engine, and to the UI as `call`. A VoIP
  /// ring's answer is also kept for the webview (`callOp voipTake`) and
  /// sent as `voipAnswer`; a CallKit Decline that couldn't be sent here goes
  /// to the webview as a notification's would (`tap`, action `decline`).
  private func wireCallShim() {
    guard #available(iOS 14.0, *), !callShimWired else { return }
    callShimWired = true
    K2CallShim.shared.onEvent = { [weak self] event in
      guard let self = self else { return }
      self.sendToRust(event)
      let name = event["event"] as? String
      DispatchQueue.main.async {
        switch name {
        case "answer_requested":
          var answer = event
          answer["event"] = nil
          answer["base"] = nil
          answer["call"] = nil
          answer["at"] = Date().timeIntervalSince1970
          self.pendingAnswer = answer
          if let data = JSTypes.coerceDictionaryToJSObject(answer) { self.trigger("voipAnswer", data: data) }
        case "answer_failed":
          self.pendingAnswer = nil
        case "voip_generic":
          // A ring with no ids: the webview finds the call (`voipResolve`).
          var ring = event
          ring["event"] = nil
          if let data = JSTypes.coerceDictionaryToJSObject(ring) { self.trigger("voipGeneric", data: data) }
        case "voip_declined":
          if (event["outcome"] as? String) == K2CallPush.DeclineOutcome.unsendable.rawValue,
            let data = event["data"] as? [String: Any]
          {
            self.handleTap(data, action: "decline", title: data["title"] as? String)
          }
        default:
          break
        }
        if let data = JSTypes.coerceDictionaryToJSObject(event) { self.trigger("call", data: data) }
      }
    }
  }

  @objc public override func load(webview: WKWebView) {
    tapDelegate.plugin = self
    if #available(iOS 15.0, *) { K2PiP.shared.webView = webview }
    K2SelfView.shared.webView = webview
    // The call shim's events (to Rust and the UI): wired once, also from
    // init for a VoIP push that wakes the app with no webview yet.
    DispatchQueue.main.async { self.wireCallShim() }
    // Picture in Picture's events (K2PiP) go to the UI as `pip`, and to Rust
    // (the sink's keyframe and size).
    if #available(iOS 15.0, *) {
      K2PiP.shared.onEvent = { [weak self] event in
        self?.sendToRust(event)
        DispatchQueue.main.async {
          if let data = JSTypes.coerceDictionaryToJSObject(event) { self?.trigger("pip", data: data) }
        }
      }
    }
    // Push keys left by an earlier install (keychain items outlive it).
    K2PushPlugin.badgeQueue.async { K2PushKeys.wipeIfFreshInstall() }
    // The voice call's device keys, the same way (before any join can sign).
    K2PushPlugin.keyQueue.async { K2DeviceKey.wipeIfFreshInstall() }
    DispatchQueue.main.async {
      // Best-effort early install; ensureDelegateHooks re-verifies (and
      // re-installs against the live delegate class) before every probe.
      _ = self.ensureDelegateHooks()
      UNUserNotificationCenter.current().delegate = self.tapDelegate
      // A DM call's ring carries Accept and Decline (K2CallPush).
      K2CallPush.registerCategories()
    }
  }

  // ── Commands ────────────────────────────────────────────────────────

  /// Availability = "can this build obtain an APNs token". The probe
  /// registers for remote notifications (prompt-free) and waits for the
  /// delegate callback: token → available, error (missing entitlement,
  /// no network to APNs) → unavailable with the reason. Timeout answers
  /// unavailable without caching, so a later probe may recover.
  @objc public func isAvailable(_ invoke: Invoke) {
    // 10s: cold APNs handshakes on some networks exceed 5s.
    requestToken(timeoutSecs: 10) { result in
      switch result {
      case .success:
        invoke.resolve(["available": true, "platform": "ios"])
      case .failure(let reason):
        invoke.resolve(["available": false, "platform": "ios", "reason": reason])
      }
    }
  }

  /// The ONLY call that can show a system prompt. JS gates it behind
  /// `is_available()` + an explicit yes (the Settings toggle or the
  /// onboarding prompt; src/lib/pushOnboard.ts).
  @objc public func requestPermission(_ invoke: Invoke) {
    UNUserNotificationCenter.current().requestAuthorization(options: [
      .alert, .badge, .sound,
    ]) { granted, error in
      if let error = error {
        invoke.reject(error.localizedDescription)
      } else {
        invoke.resolve(["granted": granted])
      }
    }
  }

  /// The onboarding prompt's two native needs (no Rust handler: Tauri
  /// forwards `notification_op` here). Never shows a system prompt.
  ///   `{op: "state"}` → `{state}`: "notDetermined" | "denied" |
  ///     "authorized" | "provisional" | "ephemeral" ("unknown" otherwise).
  ///   `{op: "openSettings"}` → `{ok}`: this app's notification settings
  ///     in iOS Settings (iOS 16+; the app's own Settings page before).
  ///   `{op: "openAppSettings"}` → `{ok}`: this app's own page in iOS
  ///     Settings (`openSettingsURLString`), where Siri's "Learn from this
  ///     App" lives (the share intro card).
  ///   `{op: "homeChatViewing", server, conv}` → `{ok}`: the Home chat on
  ///     screen (empty: none), for the foreground banner (K2 0.46.16).
  @objc public func notificationOp(_ invoke: Invoke) {
    let args: NotificationOpArgs
    do {
      args = try invoke.parseArgs(NotificationOpArgs.self)
    } catch {
      invoke.reject("notificationOp: invalid args (\(error.localizedDescription))")
      return
    }
    switch args.op {
    case "state":
      UNUserNotificationCenter.current().getNotificationSettings { settings in
        // Raw values: `.ephemeral` (4) is iOS 14+, below the package floor.
        let names = [0: "notDetermined", 1: "denied", 2: "authorized", 3: "provisional", 4: "ephemeral"]
        invoke.resolve(["state": names[settings.authorizationStatus.rawValue] ?? "unknown"])
      }
    case "homeChatViewing":
      // K2 0.46.16: the Home chat on screen (both empty: none). A Home chat
      // push for it shows no banner while the app is in front (willPresent).
      let server = (args.server ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let conv = (args.conv ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if server.isEmpty || conv.isEmpty {
        K2PushPlugin.homeChatOnScreen = nil
      } else {
        K2PushPlugin.homeChatOnScreen = (server: server, conv: conv)
      }
      invoke.resolve(["ok": true])
    case "openSettings":
      DispatchQueue.main.async {
        var raw = UIApplication.openSettingsURLString
        if #available(iOS 16.0, *) { raw = UIApplication.openNotificationSettingsURLString }
        guard let url = URL(string: raw) else {
          invoke.resolve(["ok": false])
          return
        }
        UIApplication.shared.open(url, options: [:]) { ok in invoke.resolve(["ok": ok]) }
      }
    case "openAppSettings":
      DispatchQueue.main.async {
        guard let url = URL(string: UIApplication.openSettingsURLString) else {
          invoke.resolve(["ok": false])
          return
        }
        UIApplication.shared.open(url, options: [:]) { ok in invoke.resolve(["ok": ok]) }
      }
    default:
      invoke.reject("notificationOp: unknown op \(args.op)")
    }
  }

  @objc public func getToken(_ invoke: Invoke) {
    requestToken(timeoutSecs: 10) { result in
      switch result {
      case .success(let token):
        invoke.resolve(["token": token, "platform": "apns"])
      case .failure(let reason):
        invoke.reject(reason)
      }
    }
  }

  /// Drain the buffered (cold-start) tap payload.
  @objc public func getLaunchTap(_ invoke: Invoke) {
    DispatchQueue.main.async {
      let tap = self.launchTap
      self.launchTap = nil
      if let tap = tap {
        invoke.resolve(["tap": tap])
      } else {
        invoke.resolve(["tap": NSNull()])
      }
    }
  }

  /// Store workspace avatars for the Notification Service Extension.
  /// Args `{items: [{key, rev, dataUrl}]}`. Decoding/scaling runs off
  /// the main thread on a serial queue. Never rejects for bad items
  /// (they count as `failed`); rejects only for unparseable args.
  @objc public func cacheAvatars(_ invoke: Invoke) {
    let args: CacheAvatarsArgs
    do {
      args = try invoke.parseArgs(CacheAvatarsArgs.self)
    } catch {
      invoke.reject("cacheAvatars: invalid args (\(error.localizedDescription))")
      return
    }
    K2AvatarStore.queue.async {
      let outcome = K2AvatarStore.store(args.items)
      var res: JsonObject = [
        "available": outcome.available,
        "written": outcome.written,
        "skipped": outcome.skipped,
        "failed": outcome.failed,
      ]
      if let reason = outcome.reason { res["reason"] = reason }
      invoke.resolve(res)
    }
  }

  // ── Attach pickers (K2Pickers.swift) ────────────────────────────────

  /// Photo Library: PHPicker, images + videos, up to `limit` (10).
  /// Args `{limit?, maxBytes?, maxTotalBytes?}` → `{files, skipped, cancelled}`.
  @objc public func pickMedia(_ invoke: Invoke) {
    K2Pickers.pick(invoke, media: true, root: manager.viewController)
  }

  /// Choose Files: the document picker (any type, copies), multi-select.
  @objc public func pickDocuments(_ invoke: Invoke) {
    K2Pickers.pick(invoke, media: false, root: manager.viewController)
  }

  // ── Signed approvals (K2Approvals.swift, K2ApprovalScreen.swift) ─────

  /// `{server, url, requestId}` → the native approval screen for that
  /// request; resolves `{outcome: "approved"|"declined"|"closed"|"failed",
  /// detail?}` when it closes. Native code fetches, shows, signs and
  /// answers; nothing to sign comes from, or goes back to, the web view.
  @objc public func approvalOpen(_ invoke: Invoke) {
    let args: ApprovalOpenArgs
    do {
      args = try invoke.parseArgs(ApprovalOpenArgs.self)
    } catch {
      invoke.reject("approvalOpen: invalid args (\(error.localizedDescription))")
      return
    }
    guard #available(iOS 15.0, *) else {
      invoke.resolve(["outcome": "failed", "detail": "needs iOS 15"])
      return
    }
    K2Approvals.open(server: args.server, url: args.url, requestId: args.requestId, root: manager.viewController) {
      outcome, detail in
      var out: [String: Any] = ["outcome": outcome]
      if let detail { out["detail"] = detail }
      invoke.resolve(out)
    }
  }

  /// `{op: "status"}` → `{keys: [{check, keyId}]}` (no words: the native
  /// screen shows those); `{op: "open"}` → the native Approver keys
  /// screen, resolving when it closes.
  @objc public func approverKeys(_ invoke: Invoke) {
    let args = (try? invoke.parseArgs(ApproverKeysArgs.self)) ?? ApproverKeysArgs(op: "status")
    guard #available(iOS 15.0, *) else {
      invoke.resolve(["keys": [] as [Any]])
      return
    }
    switch args.op {
    case "open":
      K2Approvals.openKeys(root: manager.viewController) {
        invoke.resolve(["keys": K2ApproverKeys.current().map { ["check": $0.check.rawValue, "keyId": $0.keyId] }])
      }
    default:
      invoke.resolve(["keys": K2ApproverKeys.current().map { ["check": $0.check.rawValue, "keyId": $0.keyId] }])
    }
  }

  /// `{reason}` → `{ok, code}`: Face ID with the passcode as the fallback
  /// (K2LocalAuth), before the phone turns an agent's permission off.
  /// Always resolves, never rejects.
  @objc public func localAuth(_ invoke: Invoke) {
    let args = (try? invoke.parseArgs(LocalAuthArgs.self)) ?? LocalAuthArgs(reason: "")
    K2LocalAuth.check(reason: args.reason) { ok, code in
      invoke.resolve(["ok": ok, "code": code])
    }
  }

  /// → `{hour24}`: does the phone show 24-hour times (iOS Settings → General
  /// → Date & Time)? The web view only sees the language and region. Null
  /// when iOS doesn't say. Reads one setting; always resolves.
  @objc public func phoneClock(_ invoke: Invoke) {
    let format = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .autoupdatingCurrent)
    let hour24: Any = format.flatMap(K2PushPlugin.isHour24) ?? NSNull()
    invoke.resolve(["hour24": hour24])
  }

  /// "HH" is 24-hour, "h a" is not. The hour letter says it, outside the
  /// quoted words ("HH 'h'" in French): the day half isn't always "a"
  /// ("B h" in Hindi, "Bh時" in Chinese for Taiwan).
  static func isHour24(_ format: String) -> Bool? {
    var quoted = false
    for c in format {
      switch c {
      case "'": quoted.toggle()
      case "H" where !quoted, "k" where !quoted: return true
      case "h" where !quoted, "K" where !quoted: return false
      default: break
      }
    }
    return nil
  }

  // ── QR scanner (K2QrScanner.swift): "Pair with a code" ──────────────

  /// A full-screen camera that reads one QR → `{text, cancelled, denied}`.
  @objc public func scanQr(_ invoke: Invoke) {
    if #available(iOS 14.0, *) {
      K2QrScanner.scan(invoke, root: manager.viewController)
    } else {
      invoke.reject("unsupported: QR scanning needs iOS 14")
    }
  }

  // ── Badge commands (App Group, K2BadgeStore) ────────────────────────

  /// `{key, unread, waiting}` (older JS: `{subdomain, …}`) → store it, set
  /// the icon badge. Resolves `{available, sum}`. Never rejects for a bad
  /// key (it is ignored); rejects only for unparseable args.
  @objc public func setServerTotals(_ invoke: Invoke) {
    let args: ServerTotalsArgs
    do {
      args = try invoke.parseArgs(ServerTotalsArgs.self)
    } catch {
      invoke.reject("setServerTotals: invalid args (\(error.localizedDescription))")
      return
    }
    K2PushPlugin.badgeQueue.async {
      let sum: Int?
      if let key = K2BadgeStore.commandKey(key: args.key, subdomain: args.subdomain) {
        sum = K2BadgeStore.set(
          key: key, unread: max(0, args.unread), waiting: args.waiting.map { max(0, $0) },
          home: args.home.map { max(0, $0) }, scope: args.scopeWrite, chats: args.chatsWrite,
          tickets: args.tickets.map { max(0, $0) }, ticketsOn: args.ticketsOn)
      } else {
        sum = K2BadgeStore.currentSum()
      }
      invoke.resolve(K2PushPlugin.sumResponse(sum))
      if let sum = sum { K2PushPlugin.setIconBadge(sum) }
    }
  }

  /// `{key}` (older JS: `{subdomain}`) → drop that entry, set the icon
  /// badge. `{keep: [keys]}` → keep only those entries (the signed-in
  /// servers'), and only they count from now on. `{available, sum}`.
  @objc public func clearServerTotals(_ invoke: Invoke) {
    let args: ClearTotalsArgs
    do {
      args = try invoke.parseArgs(ClearTotalsArgs.self)
    } catch {
      invoke.reject("clearServerTotals: invalid args (\(error.localizedDescription))")
      return
    }
    K2PushPlugin.badgeQueue.async {
      let sum: Int?
      if let keep = args.keep {
        sum = K2BadgeStore.keepOnly(keys: keep)
      } else if let key = K2BadgeStore.commandKey(key: args.key, subdomain: args.subdomain) {
        sum = K2BadgeStore.clear(key: key)
      } else {
        sum = K2BadgeStore.currentSum()
      }
      invoke.resolve(K2PushPlugin.sumResponse(sum))
      if let sum = sum { K2PushPlugin.setIconBadge(sum) }
    }
  }

  /// `{badgeKey?, subdomain?, instanceId?, mode: "read"|"keepOnly",
  /// chats: [{kind, id, seq?}], before?}` → remove the delivered Thread /
  /// project notifications that state covers (`K2DeliveredClear`).
  /// `before` (ms since 1970) defaults to now. Resolves `{removed}`.
  @objc public func clearDelivered(_ invoke: Invoke) {
    let args: ClearDeliveredArgs
    do {
      args = try invoke.parseArgs(ClearDeliveredArgs.self)
    } catch {
      invoke.reject("clearDelivered: invalid args (\(error.localizedDescription))")
      return
    }
    let chats = args.chats.compactMap { c -> K2DeliveredClear.Chat? in
      guard !c.id.isEmpty else { return nil }
      if c.kind == "home" {
        // A Sew id as a decimal string (JS numbers lose digits past 2^53);
        // none = everything delivered before `before`.
        let upTo = c.upTo.flatMap { Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return K2DeliveredClear.Chat(kind: "home", id: c.id, seq: upTo)
      }
      guard c.kind == "thread" || c.kind == "project" else { return nil }
      return K2DeliveredClear.Chat(kind: c.kind, id: c.id, seq: c.seq)
    }
    let op: K2DeliveredClear.Op = args.mode == "keepOnly" ? .keepOnly(chats) : .read(chats)
    let before = args.before.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
    K2DeliveredClear.clear(
      server: K2DeliveredClear.Server(badgeKey: args.badgeKey, subdomain: args.subdomain, instanceId: args.instanceId),
      op: op, before: before
    ) { removed in
      invoke.resolve(["removed": removed])
    }
  }

  /// `{available, sum, version, servers}` — the totals.json contents.
  @objc public func getBadgeTotals(_ invoke: Invoke) {
    K2PushPlugin.badgeQueue.async {
      guard let totals = K2BadgeStore.snapshot() else {
        invoke.resolve(["available": false, "sum": 0, "version": 1, "servers": [:] as JsonObject, "reason": K2PushPlugin.noGroupReason])
        return
      }
      var servers: JsonObject = [:]
      for (key, t) in totals.servers {
        let mode = K2BadgeStore.usesServerChats(t) ? "chats" : (t.scope == nil ? "server" : "home")
        var row: JsonObject = [
          "unread": t.unread, "waiting": t.waiting, "at": Double(t.at),
          "mode": mode, "counted": K2BadgeStore.counted(t),
        ]
        if let c = t.serverChats {
          row["homeChats"] = c.homeChats
          row["homeScope"] = c.homeScope
        }
        if let home = t.home { row["home"] = home }
        if let tickets = t.tickets { row["tickets"] = tickets }
        servers[key] = row
      }
      invoke.resolve([
        "available": true, "sum": K2BadgeStore.sum(totals), "version": totals.version,
        "servers": servers, "ticketsOn": totals.ticketsOn == true,
      ])
    }
  }

  /// `{available, version, days}` — the received.json delivery counters.
  @objc public func getBadgeDiagnostics(_ invoke: Invoke) {
    K2PushPlugin.badgeQueue.async {
      guard let rec = K2BadgeStore.diagnostics() else {
        invoke.resolve(["available": false, "version": 1, "days": [:] as JsonObject, "reason": K2PushPlugin.noGroupReason])
        return
      }
      var days: JsonObject = [:]
      for (day, servers) in rec.days {
        var row: JsonObject = [:]
        for (key, c) in servers {
          var entry: JsonObject = ["silent": c.silent, "alert": c.alert]
          if let lastAt = c.lastAt { entry["lastAt"] = Double(lastAt) }
          row[key] = entry
        }
        days[day] = row
      }
      invoke.resolve(["available": true, "version": rec.version, "days": days])
    }
  }

  // ── Voice-room calls: the system call UI (K2CallShim) ────────────────

  /// `{op, room?, server?, state?, reason?, on?, title?, video?}` (models.rs
  /// CallOpRequest). `start` answers once CallKit took the call.
  @objc public func callOp(_ invoke: Invoke) {
    let args: CallOpArgs
    do {
      args = try invoke.parseArgs(CallOpArgs.self)
    } catch {
      invoke.reject("callOp: invalid args (\(error.localizedDescription))")
      return
    }
    guard #available(iOS 14.0, *) else {
      invoke.resolve(["ok": false, "error": "ios_too_old"])
      return
    }
    let shim = K2CallShim.shared
    switch args.op {
    case "label":
      shim.label(room: args.room ?? "", server: args.server ?? "")
      invoke.resolve(["ok": true])
    case "start":
      shim.start(room: args.room ?? "", server: args.server ?? "", video: args.video ?? false) { error in
        if let error = error { invoke.resolve(["ok": false, "error": error]) } else { invoke.resolve(["ok": true]) }
      }
    case "report":
      shim.report(state: args.state ?? "", reason: args.reason, video: args.video)
      if args.state == "ended" {
        k2PiPCallEnded()
        k2SelfViewCallEnded()
      }
      invoke.resolve(["ok": true])
    case "mute":
      shim.setMuted(args.on ?? false)
      invoke.resolve(["ok": true])
    case "title":
      shim.setTitle(args.title ?? "")
      invoke.resolve(["ok": true])
    case "end":
      shim.end()
      k2PiPCallEnded()
      k2SelfViewCallEnded()
      invoke.resolve(["ok": true])
    case "speaker":
      invoke.resolve(["ok": shim.setSpeaker(args.on ?? false), "route": K2CallShim.currentRoute()])
    case "autoSpeaker":
      invoke.resolve(["ok": shim.autoSpeaker(args.on ?? false), "route": K2CallShim.currentRoute()])
    case "route":
      invoke.resolve([
        "ok": true, "route": K2CallShim.currentRoute(), "active": shim.active, "autoSpeaker": shim.autoSpeakerActive,
      ])
    case "mic":
      K2CallShim.microphone { invoke.resolve(["ok": true, "mic": $0]) }
    case "pip":
      // Picture in Picture (K2PiP): `{on?}` starts or stops it, answers its state.
      guard #available(iOS 15.0, *) else { return invoke.resolve(["ok": false, "error": "ios_too_old"]) }
      DispatchQueue.main.async { invoke.resolve(K2PiP.shared.op(on: args.on)) }
    case "pipLayer":
      // Rust's PiP sink opened (`on`: the layer goes in the window, for
      // PiP's automatic start) or closed (`off`: PiP and the layer go).
      guard #available(iOS 15.0, *) else { return invoke.resolve(["ok": false, "error": "ios_too_old"]) }
      DispatchQueue.main.async {
        if args.on == true {
          let ok = K2PiP.shared.prepare()
          invoke.resolve(K2PiP.shared.state().merging(["ok": ok]) { $1 })
        } else {
          K2PiP.shared.teardown()
          invoke.resolve(["ok": true])
        }
      }
    case "pipFrame":
      // The call screen's video tile: `{x, y, w, h, visible, radius?}` in the
      // webview's points puts K2PiP's layer over it; `visible: false` puts
      // it back under the webview (PiP still works from there). `corners:
      // "top"` rounds the top two only (the floating card: its controls strip
      // is under the picture). `animate` (the floating tile's snap) gets it
      // there on its own, on the page's curve. `fill: true` (someone's
      // camera on the call screen's tile): aspect fill on that tile; absent
      // (a screen share, the floating card, an older page): aspect fit.
      guard #available(iOS 15.0, *) else { return invoke.resolve(["ok": false, "error": "ios_too_old"]) }
      let rect: CGRect? =
        args.visible == true
        ? CGRect(x: args.x ?? 0, y: args.y ?? 0, width: args.w ?? 0, height: args.h ?? 0) : nil
      let motion = args.animate.map { a in
        K2TileMotion(
          duration: a.duration,
          spring: a.stiffness.map { (mass: a.mass ?? 1, stiffness: $0, damping: a.damping ?? 10) },
          velocity: CGVector(dx: a.velocityX ?? 0, dy: a.velocityY ?? 0),
          startedAt: a.startedAt.map { $0 / 1000 })
      }
      DispatchQueue.main.async {
        invoke.resolve(
          K2PiP.shared.setTile(
            rect, radius: CGFloat(args.radius ?? 0), corners: K2PiP.cornerMask(args.corners), motion: motion,
            fill: args.fill == true))
      }
    case "selfViewFrame":
      // The native self-view (K2SelfView): your camera's tile at `{x, y, w,
      // h, radius}` in the webview's points; `visible: false` hides it.
      let rect: CGRect? =
        args.visible == true
        ? CGRect(x: args.x ?? 0, y: args.y ?? 0, width: args.w ?? 0, height: args.h ?? 0) : nil
      DispatchQueue.main.async {
        invoke.resolve(K2SelfView.shared.setTile(rect, radius: CGFloat(args.radius ?? 0)))
      }
    case "haptic":
      // The mini video tile landing in its corner: a light tap. `state:
      // "prepare"` just warms the engine up for it.
      DispatchQueue.main.async {
        if args.state == "prepare" {
          self.tileHaptic.prepare()
        } else {
          self.tileHaptic.impactOccurred()
        }
        invoke.resolve(["ok": true])
      }
    case "voipToken":
      // PushKit's token for the device registration (src/lib/voipPush.ts).
      DispatchQueue.main.async {
        let token: Any = K2VoipPush.shared.token ?? NSNull()
        invoke.resolve(["ok": true, "token": token])
      }
    case "voipTake":
      // The webview, at start and on `voipAnswer`: a VoIP ring answered in
      // CallKit in the last two minutes, once.
      DispatchQueue.main.async {
        let a = self.pendingAnswer
        self.pendingAnswer = nil
        let fresh = a.flatMap { $0["at"] as? Double }.map { Date().timeIntervalSince1970 - $0 < 120 } ?? false
        let answer: Any = fresh ? (a ?? [:]) : NSNull()
        // Generic rings (no ids) still waiting for the webview's lookup.
        invoke.resolve(["ok": true, "answer": answer, "generic": shim.genericRings()])
      }
    case "voipResolve":
      // The webview's lookup of a generic ring: its ids (none: not found).
      shim.resolveGeneric(uuid: args.uuid ?? "", callId: args.callId, conv: args.conv, server: args.server, caller: args.title)
      invoke.resolve(["ok": true])
    case "answerFailed":
      // Rust's join of the answered call failed (voice.rs).
      shim.answerFailed()
      invoke.resolve(["ok": true])
    case "voipEnd":
      // The webview's ring card went (declined there, answered, the call
      // over): CallKit's ring for it goes too. Report only, no POST.
      if let callId = args.callId {
        shim.endRing(callId: callId, reason: K2VoipRing.endReason(callState: args.reason ?? "ended") ?? .remoteEnded)
      }
      invoke.resolve(["ok": true])
    case "ring":
      // Settings → Calls → Ring for incoming calls: `{on}` stores it for the
      // Notification Service Extension (K2CallPush.ringKey); without `on`
      // it only answers the stored value.
      if let on = args.on {
        invoke.resolve(["ok": K2CallPush.setRing(on), "on": on])
      } else {
        invoke.resolve(["ok": true, "on": K2CallPush.ringOn()])
      }
    case "appGroup":
      // The screen share's ring lives in the App Group's container (Rust
      // arms it there once a call is connected; K2ScreenShare.swift).
      if let path = K2ScreenShare.containerPath() {
        invoke.resolve(["ok": true, "path": path])
      } else {
        invoke.resolve(["ok": false, "error": "no_app_group"])
      }
    case "broadcastPicker":
      // Share screen in the call bar: iOS's broadcast sheet, K2's extension
      // chosen. The share itself starts with the extension's first frame.
      DispatchQueue.main.async {
        invoke.resolve(["ok": K2ScreenShare.showPicker()])
      }
    case "broadcastPickerStop":
      // Stop sharing in the call bar: the same sheet (Stop Broadcast there
      // ends it without iOS's alert). Answers once the sheet is gone.
      DispatchQueue.main.async {
        K2ScreenShare.showPickerUntilClosed { ok in invoke.resolve(["ok": ok]) }
      }
    case "copyText":
      // Plain text only. WebKit's writeText also stores text that parses as
      // a URL ("Reminder: …") as an NSURL, which pastes as `reminder:%20…`.
      DispatchQueue.main.async {
        UIPasteboard.general.string = args.text ?? ""
        invoke.resolve(["ok": true])
      }
    case "broadcastPickerClose":
      // The share started or stopped: iOS's sheet has no close button, so
      // it goes away by itself.
      DispatchQueue.main.async {
        invoke.resolve(["ok": K2ScreenShare.closePicker()])
      }
    #if DEBUG
    case "pipTest":
      // Debug builds only: `{on, state?: "h264"}` plays K2PiP's test pattern.
      guard #available(iOS 15.0, *) else { return invoke.resolve(["ok": false, "error": "ios_too_old"]) }
      let callActive = shim.active
      DispatchQueue.main.async {
        if args.on == true {
          invoke.resolve(K2PiP.shared.startTestPattern(h264: args.state == "h264", callActive: callActive))
        } else {
          K2PiP.shared.teardown()
          invoke.resolve(["ok": true])
        }
      }
    #endif
    default:
      invoke.reject("callOp: unknown op \(args.op)")
    }
  }

  // ── The voice engine's native side (Rust only) ──────────────────────
  // Neither command has a JS permission: Rust calls them with
  // `run_mobile_plugin`, from its own threads.

  private let rustEvents = DispatchQueue(label: "k2.voice-events")
  private var rustChannel: Channel?

  /// `{channel}`: every call shim event goes to Rust on this channel from
  /// now on (the last one registered wins).
  @objc public func voiceWatch(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(VoiceWatchArgs.self)
      rustEvents.async {
        self.rustChannel = args.channel
        if let answer = self.rustAnswer, let data = JSTypes.coerceDictionaryToJSObject(answer) {
          self.rustAnswer = nil
          try? args.channel.send(data)
        }
      }
      invoke.resolve(["ok": true])
    } catch {
      invoke.reject("voiceWatch: invalid args (\(error.localizedDescription))")
    }
  }

  private func sendToRust(_ event: [String: Any]) {
    rustEvents.async {
      guard let channel = self.rustChannel else {
        // A VoIP ring answered before Rust's channel was there (a cold
        // launch): it gets it as soon as it registers (`voiceWatch`).
        if (event["event"] as? String) == "answer_requested" { self.rustAnswer = event }
        return
      }
      guard let data = JSTypes.coerceDictionaryToJSObject(event) else { return }
      try? channel.send(data)
    }
  }

  /// On `rustEvents`: an answer Rust hasn't had yet.
  private var rustAnswer: [String: Any]?

  /// The E2EE device key (K2DeviceKey): `{op: "public"|"generate"|"sign"|
  /// "delete", id, message?}` (base64 in and out). `public` answers
  /// `{public: null}` when there is no key; anything the Secure Enclave
  /// can't do rejects (Sew then fails the join: no software fallback).
  @objc public func voiceKey(_ invoke: Invoke) {
    let args: VoiceKeyArgs
    do {
      args = try invoke.parseArgs(VoiceKeyArgs.self)
    } catch {
      invoke.reject("voiceKey: invalid args (\(error.localizedDescription))")
      return
    }
    K2PushPlugin.keyQueue.async {
      do {
        switch args.op {
        case "public":
          if let pub = try K2DeviceKey.publicKey(args.id) {
            invoke.resolve(["public": pub.base64EncodedString()])
          } else {
            invoke.resolve(["public": NSNull()])
          }
        case "generate":
          invoke.resolve(["public": try K2DeviceKey.generate(args.id).base64EncodedString()])
        case "sign":
          guard let msg = Data(base64Encoded: args.message ?? "") else {
            invoke.reject("voiceKey: message is not base64")
            return
          }
          invoke.resolve(["signature": try K2DeviceKey.sign(args.id, msg).base64EncodedString()])
        case "delete":
          K2DeviceKey.delete(args.id)
          invoke.resolve(["ok": true])
        default:
          invoke.reject("voiceKey: unknown op \(args.op)")
        }
      } catch K2DeviceKey.Failure.unavailable(let why) {
        invoke.reject("voiceKey \(args.op): \(why)")
      } catch {
        invoke.reject("voiceKey \(args.op): \(error.localizedDescription)")
      }
    }
  }

  private static let keyQueue = DispatchQueue(label: "k2.voice-key")

  /// `{op: "post", title, body}` or `{op: "clear"}`: the recording notice's
  /// local notification (K2CallNotice).
  @objc public func voiceNotice(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(VoiceNoticeArgs.self)
      switch args.op {
      case "post": K2CallNotice.post(title: args.title ?? "", body: args.body ?? "")
      case "clear": K2CallNotice.clear()
      default:
        invoke.reject("voiceNotice: unknown op \(args.op)")
        return
      }
      invoke.resolve(["ok": true])
    } catch {
      invoke.reject("voiceNotice: invalid args (\(error.localizedDescription))")
    }
  }

  // ── Login tokens in the Keychain (K2SecureTokens) ───────────────────

  /// `{op: "set"|"remove"|"sync", server?, token?, tokens?}`.
  @objc public func tokenOp(_ invoke: Invoke) {
    let args: TokenOpArgs
    do {
      args = try invoke.parseArgs(TokenOpArgs.self)
    } catch {
      invoke.reject("tokenOp: invalid args (\(error.localizedDescription))")
      return
    }
    DispatchQueue.global(qos: .utility).async {
      switch args.op {
      case "set":
        invoke.resolve(["ok": K2SecureTokens.set(server: args.server ?? "", token: args.token ?? "")])
      case "remove":
        K2SecureTokens.remove(server: args.server ?? "")
        invoke.resolve(["ok": true])
      case "sync":
        invoke.resolve(["ok": K2SecureTokens.sync(args.tokens ?? [:])])
      case "hosts":
        // The servers' addresses, from Rust (voice.rs `set_hosts`): a DM
        // call's Decline from a notification posts to the push's server.
        K2CallPush.setHosts(args.hosts ?? [:])
        invoke.resolve(["ok": true])
      case "get":
        // For Rust's voice provider, which may run with the webview asleep.
        if let token = K2SecureTokens.get(server: args.server ?? "") {
          invoke.resolve(["ok": true, "token": token])
        } else {
          invoke.resolve(["ok": false])
        }
      default:
        invoke.reject("tokenOp: unknown op \(args.op)")
      }
    }
  }

  // ── Share targets (K2Share, K2ShareTargets / K2ShareDonations) ─────

  /// `{op: "snapshot", json}` writes the share sheet's snapshot to the App
  /// Group; `{op: "donate", id, title, avatarKey?, color?, initials?, ext?}`
  /// donates one sent message for the share sheet's suggestions;
  /// `{op: "refresh", targets: [{id, title, avatarKey?, color?, initials?,
  /// ext?, seed?}]}` donates again each conversation iOS was told about
  /// whose name or picture changed (K2ShareDonations `refresh`);
  /// `{op: "prune", server, kinds, keep, readAt, targets}`: a complete,
  /// fresh list read of one server (kinds "agent", or "dm" and "channel";
  /// `keep` the conversation ids that exist; `readAt` ms when it was
  /// asked): the suggestions of logged conversations it doesn't list are
  /// deleted, and the server's one-time cleanup runs (K2ShareDonations
  /// `prune`);
  /// `{op: "forget", server}` deletes a removed server's suggestions;
  /// `{op: "clear"}` deletes the snapshot and every suggestion.
  @objc public func shareOp(_ invoke: Invoke) {
    let args: ShareOpArgs
    do {
      args = try invoke.parseArgs(ShareOpArgs.self)
    } catch {
      invoke.reject("shareOp: invalid args (\(error.localizedDescription))")
      return
    }
    switch args.op {
    case "snapshot":
      K2PushPlugin.shareQueue.async {
        invoke.resolve(["ok": K2ShareTargets.writeSnapshot(json: args.json ?? "")])
      }
    case "donate":
      let target = K2ShareDonations.Target(
        id: args.id ?? "",
        title: args.title ?? "",
        avatarKey: args.avatarKey,
        color: args.color,
        initials: args.initials,
        ext: args.ext)
      K2PushPlugin.shareQueue.async {
        K2ShareDonations.donateOutgoing(target) { ok in invoke.resolve(["ok": ok]) }
      }
    case "refresh":
      let targets = (args.targets ?? []).map {
        K2ShareDonations.Target(
          id: $0.id, title: $0.title, avatarKey: $0.avatarKey, color: $0.color, initials: $0.initials, ext: $0.ext,
          seed: $0.seed)
      }
      K2PushPlugin.shareQueue.async {
        invoke.resolve(["ok": true, "donated": K2ShareDonations.refresh(targets)])
      }
    case "prune":
      let kinds = Set((args.kinds ?? []).compactMap { K2ShareTargets.Kind(rawValue: $0) })
      let server = (args.server ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !server.isEmpty, !kinds.isEmpty, let readAt = args.readAt, readAt > 0 else {
        invoke.resolve(["ok": false])
        return
      }
      let req = K2ShareTargets.PruneRequest(
        server: server, kinds: kinds, keep: Set(args.keep ?? []), readAt: readAt / 1000)
      let targets = (args.targets ?? []).map {
        K2ShareDonations.Target(
          id: $0.id, title: $0.title, avatarKey: $0.avatarKey, color: $0.color, initials: $0.initials, ext: $0.ext,
          seed: $0.seed)
      }
      K2PushPlugin.onShareQueue { finished in
        // Only a server the app's snapshot lists (signed in; written
        // before this on the same queue).
        guard K2ShareTargets.readSnapshot()?.server(server) != nil else {
          invoke.resolve(["ok": false])
          finished()
          return
        }
        K2ShareDonations.prune(req, targets: targets) { r in
          invoke.resolve(["ok": true, "gone": r.gone, "cleaned": r.cleaned, "redonated": r.redonated])
          finished()
        }
      }
    case "forget":
      K2PushPlugin.onShareQueue { finished in
        K2ShareDonations.forget(server: args.server ?? "") { ok in
          invoke.resolve(["ok": ok])
          finished()
        }
      }
    case "clear":
      K2PushPlugin.onShareQueue { finished in
        K2ShareTargets.clearSnapshot()
        K2ShareDonations.forgetAll { ok in
          invoke.resolve(["ok": ok])
          finished()
        }
      }
    default:
      invoke.reject("shareOp: unknown op \(args.op)")
    }
  }

  private static let shareQueue = DispatchQueue(label: "com.alakazamlabs.k2so.companion.share", qos: .utility)

  /// Run `work` on the share queue and hold the queue until it calls
  /// `finished` (at most a minute): a prune's cleanup, a forget and a
  /// clear finish before the next share op starts, so two can't race on
  /// one server's donations. Nothing `work` waits for runs on this queue.
  private static func onShareQueue(_ work: @escaping (@escaping () -> Void) -> Void) {
    shareQueue.async {
      let sem = DispatchSemaphore(value: 0)
      work { sem.signal() }
      _ = sem.wait(timeout: .now() + 60)
    }
  }

  // ── Sealed push keys (K2 0.46.3 push-e2e-v1) ────────────────────────

  /// `{op, server?, subdomain?, rotate?, on?}` (see models.rs E2eOpRequest).
  /// Never returns a private key; `key` returns the public key and PSK the
  /// box needs, base64url.
  @objc public func e2eOp(_ invoke: Invoke) {
    let args: E2eOpArgs
    do {
      args = try invoke.parseArgs(E2eOpArgs.self)
    } catch {
      invoke.reject("e2eOp: invalid args (\(error.localizedDescription))")
      return
    }
    K2PushPlugin.badgeQueue.async {
      switch args.op {
      case "key":
        guard let server = args.server, !server.isEmpty, let sub = args.subdomain, !sub.isEmpty,
          let deviceId = K2PushKeys.deviceId(server: server),
          let r = K2PushKeys.current(server: server, subdomain: sub, rotate: args.rotate ?? false),
          let pub = Data(base64Encoded: r.publicKey), let psk = Data(base64Encoded: r.psk)
        else {
          invoke.resolve(["available": false, "reason": "no key (keychain unavailable)"])
          return
        }
        invoke.resolve([
          "available": true,
          "deviceId": deviceId,
          "publicKey": K2PushCrypto.base64urlString(pub),
          "psk": K2PushCrypto.base64urlString(psk),
          "createdAt": Int(r.createdAt),
          "keyId": r.keyId,
        ])
      case "forget":
        if let server = args.server, !server.isEmpty {
          let ids = K2PushKeys.keys(server: server).map { $0.keyId }
          K2PushKeys.forget(server: server)
          K2PushReplay.forget(keyIds: ids)
        }
        invoke.resolve(["available": true])
      case "enforce":
        if let sub = args.subdomain, !sub.isEmpty { K2PushSealed.setEnforce(subdomain: sub, args.on ?? false) }
        invoke.resolve(["available": true])
      case "drainInbox":
        // Sealed messages the NSE saved, for the chat cache (then gone).
        invoke.resolve(["available": true, "items": K2PushInbox.drain()])
      case "diagnostics":
        let keys: [JsonObject] = (K2PushKeys.all() ?? []).map { r in
          var row: JsonObject = [
            "server": r.server, "subdomain": r.subdomain, "keyId": r.keyId,
            "createdAt": r.createdAt, "enclave": r.enclave,
          ]
          if let at = r.retireAt { row["retireAt"] = at }
          return row
        }
        let pushes: [JsonObject] = K2PushSealed.diagnostics().map { row in
          var out: JsonObject = [:]
          for (k, v) in row {
            if let s = v as? String { out[k] = s } else if let n = v as? NSNumber { out[k] = n.doubleValue } else if let a = v as? [String] { out[k] = a }
          }
          return out
        }
        invoke.resolve(["available": true, "keys": keys, "pushes": pushes])
      default:
        invoke.reject("e2eOp: unknown op '\(args.op)'")
      }
    }
  }

  static let badgeQueue = DispatchQueue(label: "com.alakazamlabs.k2so.companion.badges", qos: .utility)
  private static let noGroupReason = "no App Group container (\(K2BadgeStore.appGroupId) entitlement missing)"

  private static func sumResponse(_ sum: Int?) -> JsonObject {
    if let sum = sum { return ["available": true, "sum": sum] }
    return ["available": false, "sum": 0, "reason": noGroupReason]
  }

  /// iOS 16+: UNUserNotificationCenter.setBadgeCount; earlier:
  /// applicationIconBadgeNumber (main thread).
  /// `done` runs once the badge is set (or failed).
  static func setIconBadge(_ count: Int, done: (() -> Void)? = nil) {
    let n = max(0, count)
    if #available(iOS 16.0, *) {
      UNUserNotificationCenter.current().setBadgeCount(n) { error in
        if let error = error { pushLog("setBadgeCount failed: \(error.localizedDescription)") }
        done?()
      }
    } else {
      DispatchQueue.main.async {
        UIApplication.shared.applicationIconBadgeNumber = n
        done?()
      }
    }
  }

  // ── Silent badge push ───────────────────────────────────────────────

  /// `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`
  /// (background AND foreground). `{kind:"badge", unreadTotal, waitingTotal,
  /// badgeKey, subdomain, instanceId}` (K2 0.46.1; older daemons send no
  /// `badgeKey`) → store under `badgeKey` (else `subdomain`), icon badge,
  /// `badgeTotals` event, `.newData`.
  /// Anything else → `.noData`. A duplicate (same collapse id) is applied
  /// again: idempotent apart from the received counter.
  fileprivate func handleRemoteNotification(
    _ userInfo: [AnyHashable: Any], completion: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    let kind = userInfo["kind"] as? String
    guard kind == "badge" || kind == "nudge" else {
      completion(.noData)
      return
    }
    K2PushPlugin.badgeQueue.async {
      // K2 0.46.3 sealed nudge: totals only, inside the blob. Opened and
      // fresh → the same totals push a plaintext `badge` would have been.
      var push: [AnyHashable: Any] = userInfo
      if kind == "nudge" {
        guard case .success(let u) = K2PushSealed.unseal(userInfo) else {
          completion(.noData)
          return
        }
        push = u.userInfo
        push["kind"] = "badge"
      }
      // K2 0.46.8 read hints: a Home-scoped server's badge drops those chats
      // (a project chat under its scope key, `p:<group>`).
      let hints = K2DeliveredClear.parseReadHints(push["read"])
      let readThreads = hints.compactMap { h -> String? in
        h.kind == "thread" ? h.id : h.kind == "project" ? "p:" + h.id : nil
      }
      guard let applied = K2BadgeStore.apply(push: push, source: .silent, read: readThreads) else {
        pushLog("badge push without usable totals, or from a server not signed in here")
        completion(.noData)
        return
      }
      self.emitBadgeTotals(applied.totals, sum: applied.sum)
      // Read elsewhere: nothing unread or waiting left on that server clears
      // its Thread / project notifications (a chat with a card waiting keeps
      // its notification, as the app's summary does); K2 0.46.8 read hints
      // clear those chats (Plan - Clear Notifications on Read Elsewhere).
      let server = K2DeliveredClear.Server(
        badgeKey: push["badgeKey"] as? String, subdomain: push["subdomain"] as? String,
        instanceId: push["instanceId"] as? String)
      // K2 0.46.16: `h:` hints clear those Home chats; `homeUnread` 0 clears
      // every Home chat notification from the server.
      let ops = K2DeliveredClear.silentOps(
        unread: applied.totals.unread, waiting: applied.totals.waiting,
        hints: hints, homeUnread: applied.totals.home)
      // Complete only once the badge is set and the clearing done: iOS may
      // suspend us right after.
      K2PushPlugin.setIconBadge(applied.sum) {
        guard !ops.isEmpty else {
          DispatchQueue.main.async { completion(.newData) }
          return
        }
        // iOS can deliver a silent push late: a notification that arrived
        // in the last few seconds may be newer than the state this push
        // describes, so it stays (the next open's summary judges it).
        K2DeliveredClear.clear(server: server, ops: ops, before: Date().addingTimeInterval(-K2PushPlugin.silentClearMarginSecs)) { removed in
          if removed > 0 { pushLog("cleared \(removed) read notification(s)") }
          DispatchQueue.main.async { completion(.newData) }
        }
      }
    }
  }

  /// A presented alert push (app in the foreground): the NSE already stored
  /// its totals; just tell a running UI.
  fileprivate func handlePresentedTotals(_ userInfo: [AnyHashable: Any]) {
    guard let t = K2BadgeStore.totals(fromPush: userInfo) else { return }
    K2PushPlugin.badgeQueue.async {
      let sum = K2BadgeStore.currentSum() ?? 0
      self.emitBadgeTotals(t, sum: sum)
    }
  }

  private func emitBadgeTotals(_ t: K2BadgeStore.PushTotals, sum: Int) {
    let event = BadgeTotalsEvent(
      key: t.key, subdomain: t.subdomain, badgeKey: t.badgeKey, unread: t.unread, waiting: t.waiting,
      sum: sum)
    DispatchQueue.main.async {
      try? self.trigger("badgeTotals", data: event)
    }
  }

  // ── Token plumbing ──────────────────────────────────────────────────

  /// All registration state is confined to the main queue (plugin
  /// commands arrive on the ipc queue; UIKit registration wants main).
  private func requestToken(timeoutSecs: Double, completion: @escaping (TokenResult) -> Void) {
    DispatchQueue.main.async {
      if let token = self.apnsToken {
        completion(.success(token))
        return
      }
      if !self.ensureDelegateHooks() {
        // Delegate hooks couldn't be installed — a token could never be
        // observed; answer instead of hanging into the timeout.
        completion(.failure("APNs delegate hooks unavailable (\(self.hookDescription))"))
        return
      }
      var settled = false
      let settle: (TokenResult) -> Void = { result in
        if settled { return }
        settled = true
        completion(result)
      }
      self.waiters.append(settle)
      pushLog("registerForRemoteNotifications (\(self.hookDescription))")
      UIApplication.shared.registerForRemoteNotifications()
      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSecs) {
        if !settled {
          pushLog("probe timed out after \(timeoutSecs)s (\(self.hookDescription))")
        }
        settle(.failure("timed out waiting for APNs registration (\(self.hookDescription))"))
      }
    }
  }

  fileprivate func handleDeviceToken(_ deviceToken: Data) {
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    pushLog("callback received, token length \(deviceToken.count)")
    DispatchQueue.main.async {
      let rotated = self.apnsToken != nil && self.apnsToken != token
      self.apnsToken = token
      let pending = self.waiters
      self.waiters = []
      pending.forEach { $0(.success(token)) }
      if rotated {
        // Mid-session rotation — tell JS to re-run register-device.
        try? self.trigger("tokenRefresh", data: TokenRefreshEvent(token: token, platform: "apns"))
      }
    }
  }

  fileprivate func handleRegistrationError(_ error: Error) {
    pushLog("registration failed: \(error.localizedDescription)")
    DispatchQueue.main.async {
      let pending = self.waiters
      self.waiters = []
      pending.forEach { $0(.failure(error.localizedDescription)) }
    }
  }

  // ── Tap plumbing ────────────────────────────────────────────────────

  /// Push payload custom keys ride at the top level of `userInfo`
  /// (relay `apns.rs` convention): {kind, feedbackId?|groupId?,
  /// subdomain?}. Content-free by contract.
  fileprivate func handleTap(_ userInfo: [AnyHashable: Any], action: String? = nil, title: String? = nil) {
    var data: [String: Any] = [:]
    for (key, value) in userInfo {
      guard let key = key as? String, key != "aps" else { continue }
      if let value = value as? String {
        data[key] = value
      }
    }
    // A DM call's button (`accept`, or a `decline` this side couldn't send),
    // and its title (the caller's name), which userInfo doesn't carry.
    if let action = action { data["action"] = action }
    if K2CallPush.isCall(userInfo), let title = title, !title.isEmpty { data["title"] = title }
    DispatchQueue.main.async {
      self.launchTap = data
      if let jsData = JSTypes.coerceDictionaryToJSObject(data) {
        self.trigger("tap", data: jsData)
      }
    }
  }

  /// A DM call push while the app is in front: no banner (the in-app ring
  /// card shows the ring from the Home chat socket); the webview hears it
  /// as `callPush`, in case its socket hasn't said so yet.
  fileprivate func handleCallPush(_ userInfo: [AnyHashable: Any], title: String) {
    var data: [String: Any] = [:]
    for (key, value) in userInfo {
      guard let key = key as? String, key != "aps", let value = value as? String else { continue }
      data[key] = value
    }
    if !title.isEmpty { data["title"] = title }
    DispatchQueue.main.async {
      if let jsData = JSTypes.coerceDictionaryToJSObject(data) {
        self.trigger("callPush", data: jsData)
      }
    }
  }

  /// A Home chat push while the app is in front: the webview hears it as
  /// `homeChatArrived {server, conv}` (the saved server id). The daemon
  /// only pushes when no socket holds the chat's viewing lease, so for the
  /// chat on screen its socket is not carrying frames: the chat reads its
  /// newest (lib/homeChatPush.ts).
  fileprivate func handleHomeChatArrived(_ userInfo: [AnyHashable: Any]) {
    guard (userInfo["kind"] as? String) == "home_chat",
      let server = (userInfo["k2ServerId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
      let conv = (userInfo["conversationId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
      !server.isEmpty, !conv.isEmpty
    else { return }
    DispatchQueue.main.async {
      if let data = JSTypes.coerceDictionaryToJSObject(["server": server, "conv": conv]) {
        self.trigger("homeChatArrived", data: data)
      }
    }
  }

  /// Decline from the ring's button, the app in the background: the POST
  /// here (K2CallPush); what can't be sent here goes to the webview.
  fileprivate func handleCallDecline(_ userInfo: [AnyHashable: Any], title: String, done: @escaping () -> Void) {
    var task: UIBackgroundTaskIdentifier = .invalid
    let finish = {
      DispatchQueue.main.async {
        done()
        if task != .invalid {
          UIApplication.shared.endBackgroundTask(task)
          task = .invalid
        }
      }
    }
    DispatchQueue.main.async {
      task = UIApplication.shared.beginBackgroundTask(withName: "k2.call.decline") {
        if task != .invalid {
          UIApplication.shared.endBackgroundTask(task)
          task = .invalid
        }
      }
      // A CallKit ring for the same call (a VoIP push too): it goes.
      if #available(iOS 14.0, *), let callId = K2VoipRing.callIdDigits(userInfo["callId"]) {
        K2CallShim.shared.endRing(callId: callId, reason: .declinedElsewhere)
      }
      K2CallPush.decline(userInfo) { outcome in
        pushLog("call decline: \(outcome.rawValue)")
        if outcome == .unsendable { self.handleTap(userInfo, action: "decline", title: title) }
        finish()
      }
    }
  }

  // ── AppDelegate splicing ────────────────────────────────────────────

  /// Splice the two remote-notification callbacks onto the RUNTIME
  /// class of the live UIApplicationDelegate, then re-assign the
  /// delegate so UIApplication rebuilds its cached respondsToSelector
  /// flags (built at setDelegate: time — tao sets the delegate before
  /// the plugin loads, so without the re-assign our late-added methods
  /// are never called). Called before every registration: if the live
  /// delegate's class no longer matches what we hooked (late-set or
  /// KVO-wrapped delegate), we re-install. Behavior-neutral until
  /// something calls `registerForRemoteNotifications` — i.e. dormant.
  /// Main thread only. Returns whether hooks are in place.
  private func ensureDelegateHooks() -> Bool {
    guard let delegate = UIApplication.shared.delegate else {
      hookDescription = "no app delegate"
      pushLog("hook skipped: no app delegate yet")
      return false
    }
    // object_getClass = the true runtime class (sees KVO wrappers that
    // type(of:)/`class` would hide); that is the class UIKit dispatches to.
    guard let cls = object_getClass(delegate) else {
      hookDescription = "delegate has no runtime class"
      pushLog("hook skipped: object_getClass returned nil")
      return false
    }
    if hookedClass === cls {
      return true
    }

    let successSel = #selector(
      UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:))
    let successBlock: @convention(block) (AnyObject, UIApplication, NSData) -> Void = {
      _self, application, token in
      K2PushPlugin.shared?.handleDeviceToken(token as Data)
      if let original = K2PushPlugin.originalSuccessImp {
        typealias Fn = @convention(c) (AnyObject, Selector, UIApplication, NSData) -> Void
        unsafeBitCast(original, to: Fn.self)(_self, successSel, application, token)
      }
    }
    let successMode = spliceMethod(
      cls, successSel, imp_implementationWithBlock(successBlock), types: "v@:@@",
      original: &K2PushPlugin.originalSuccessImp)

    let failureSel = #selector(
      UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:))
    let failureBlock: @convention(block) (AnyObject, UIApplication, NSError) -> Void = {
      _self, application, error in
      K2PushPlugin.shared?.handleRegistrationError(error)
      if let original = K2PushPlugin.originalFailureImp {
        typealias Fn = @convention(c) (AnyObject, Selector, UIApplication, NSError) -> Void
        unsafeBitCast(original, to: Fn.self)(_self, failureSel, application, error)
      }
    }
    let failureMode = spliceMethod(
      cls, failureSel, imp_implementationWithBlock(failureBlock), types: "v@:@@",
      original: &K2PushPlugin.originalFailureImp)

    // Silent (content-available) pushes: the `{kind:"badge"}` totals push.
    // Needs UIBackgroundModes remote-notification (Info.ios.plist +
    // project.yml) to be delivered in the background.
    let remoteSel = #selector(
      UIApplicationDelegate.application(_:didReceiveRemoteNotification:fetchCompletionHandler:))
    typealias FetchCompletion = @convention(block) (UIBackgroundFetchResult) -> Void
    let remoteBlock: @convention(block) (AnyObject, UIApplication, NSDictionary, @escaping FetchCompletion) -> Void = {
      _self, application, userInfo, completion in
      let info = userInfo as? [AnyHashable: Any] ?? [:]
      guard let plugin = K2PushPlugin.shared else {
        K2PushPlugin.forwardRemote(_self, remoteSel, application, userInfo, completion, ours: .noData)
        return
      }
      plugin.handleRemoteNotification(info) { ours in
        K2PushPlugin.forwardRemote(_self, remoteSel, application, userInfo, completion, ours: ours)
      }
    }
    let remoteMode = spliceMethod(
      cls, remoteSel, imp_implementationWithBlock(remoteBlock), types: "v@:@@@?",
      original: &K2PushPlugin.originalRemoteImp)

    // Bust UIApplication's cached delegate-flags bitfield: setDelegate:
    // re-scans which selectors the delegate answers — now including the
    // ones we just spliced in. Nil-then-restore because a same-pointer
    // assignment may short-circuit; safe because we're synchronous on
    // the main thread (no runloop dispatch can observe the nil).
    // CRITICAL: UIApplication *owns* the UIApplicationMain-created
    // delegate and releases it inside setDelegate:, while `.delegate`
    // itself is assign — without a replacement strong reference the
    // restore leaves a dangling pointer (crashed on-device as
    // "-[__NSSingleObjectArrayI applicationDidBecomeActive:]").
    K2PushPlugin.retainedDelegate = delegate
    UIApplication.shared.delegate = nil
    UIApplication.shared.delegate = delegate

    hookedClass = cls
    hookDescription =
      "hook on \(NSStringFromClass(cls)), installed=\(successMode)+\(failureMode)+\(remoteMode), "
      + "responds=\(delegate.responds(to: successSel))"
    pushLog("hooks installed: \(hookDescription)")
    return true
  }

  /** A silent push clears only notifications delivered at least this long
   *  before it arrived (a late push must not clear a newer alert). */
  static let silentClearMarginSecs: TimeInterval = 10

  private static var originalSuccessImp: IMP?
  private static var originalFailureImp: IMP?
  private static var originalRemoteImp: IMP?

  /// The completion handler must run exactly once. With no original
  /// implementation we call it with our result; with one (a future tao)
  /// it gets a wrapper and the combined answer is `.newData` if either
  /// side had new data, else the original's.
  private static func forwardRemote(
    _ target: AnyObject, _ sel: Selector, _ application: UIApplication, _ userInfo: NSDictionary,
    _ completion: @escaping (UIBackgroundFetchResult) -> Void, ours: UIBackgroundFetchResult
  ) {
    guard let original = originalRemoteImp else {
      completion(ours)
      return
    }
    typealias Fn = @convention(c) (
      AnyObject, Selector, UIApplication, NSDictionary, @escaping @convention(block) (UIBackgroundFetchResult) -> Void
    ) -> Void
    var called = false
    let wrapped: @convention(block) (UIBackgroundFetchResult) -> Void = { theirs in
      if called { return }
      called = true
      completion(ours == .newData ? .newData : theirs)
    }
    unsafeBitCast(original, to: Fn.self)(target, sel, application, userInfo, wrapped)
  }
  /// Keeps the (re-assigned) app delegate alive: UIApplication released
  /// its ownership during our setDelegate: dance and never re-retains.
  private static var retainedDelegate: UIApplicationDelegate?
  /// Every IMP we ever installed — a re-install must never "chain" to a
  /// stale hook of our own (infinite recursion through the statics).
  private static var installedImps: [IMP] = []

  /// class_addMethod when the class doesn't implement the selector (tao
  /// today); otherwise replace the implementation, storing the original
  /// IMP so the hook can chain to it. Returns the path taken ("add" /
  /// "replace") for breadcrumbs.
  private func spliceMethod(
    _ cls: AnyClass, _ selector: Selector, _ imp: IMP, types: String, original: inout IMP?
  ) -> String {
    K2PushPlugin.installedImps.append(imp)
    if class_addMethod(cls, selector, imp, types) {
      original = nil
      return "add"
    }
    guard let method = class_getInstanceMethod(cls, selector) else {
      original = nil
      return "add-failed"
    }
    let previous = method_setImplementation(method, imp)
    original = K2PushPlugin.installedImps.contains(previous) ? nil : previous
    return "replace"
  }
}

private struct TokenRefreshEvent: Encodable {
  let token: String
  let platform: String
}

/// UNUserNotificationCenter delegate: foreground presentation + tap
/// forwarding. Held strongly by the plugin (the center keeps a weak
/// reference).
private class K2PushTapDelegate: NSObject, UNUserNotificationCenterDelegate {
  weak var plugin: K2PushPlugin?

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler:
      @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // A recording notice in the foreground: the sheet is already showing.
    if K2CallNotice.isOurs(notification) {
      completionHandler([])
      return
    }
    // A DM call's ring or its end: the in-app ring card says it.
    if K2CallPush.isCall(notification.request.content.userInfo) {
      let info = K2PushSealed.verified(notification.request.content.userInfo)
      // Missed / ended / answered elsewhere: a CallKit ring for it ends.
      if #available(iOS 14.0, *), let callId = K2VoipRing.callIdDigits(info["callId"]),
        let reason = K2VoipRing.endReason(callState: (info["callState"] as? String) ?? "")
      {
        K2CallShim.shared.endRing(callId: callId, reason: reason)
      }
      plugin?.handleCallPush(info, title: notification.request.content.title)
      completionHandler([])
      return
    }
    plugin?.handlePresentedTotals(notification.request.content.userInfo)
    // `k2ServerId` only when a sealed push set it (never a clear payload's).
    let trusted = K2PushSealed.verified(notification.request.content.userInfo)
    // A Home chat push in front: the webview hears it (its socket may be
    // down; the chat on screen reads its newest, others their badges).
    plugin?.handleHomeChatArrived(trusted)
    // A Home chat push for the chat on screen: the chat shows it already.
    if K2PushPlugin.isHomeChatOnScreen(trusted) {
      completionHandler([])
      return
    }
    if #available(iOS 14.0, *) {
      completionHandler([.banner, .sound, .badge])
    } else {
      completionHandler([.alert, .sound, .badge])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    // A recording notice's tap only opens the app (the call's resync shows
    // the sheet): it is no push to route.
    if K2CallNotice.isOurs(response.notification) {
      completionHandler()
      return
    }
    // `k2ServerId` only when a sealed push set it (never a clear payload's).
    let info = K2PushSealed.verified(response.notification.request.content.userInfo)
    let title = response.notification.request.content.title
    switch response.actionIdentifier {
    case K2CallPush.declineAction:
      // Background: iOS waits for the handler, so the POST finishes first.
      guard let plugin = plugin else {
        completionHandler()
        return
      }
      plugin.handleCallDecline(info, title: title, done: completionHandler)
      return
    case K2CallPush.acceptAction:
      plugin?.handleTap(info, action: "accept", title: title)
    case UNNotificationDismissActionIdentifier:
      break
    default:
      plugin?.handleTap(info, title: title)
    }
    completionHandler()
  }
}

/// `badgeTotals` event. `subdomain` / `badgeKey` / `waiting` are omitted
/// when the push had none. `key` = the totals.json key it was stored under.
private struct BadgeTotalsEvent: Encodable {
  let key: String
  let subdomain: String?
  let badgeKey: String?
  let unread: Int
  let waiting: Int?
  let sum: Int
}

/// `key` (current JS) or `subdomain` (older JS); `key` wins.
private struct CallOpArgs: Decodable {
  let op: String
  let room: String?
  let server: String?
  let state: String?
  let reason: String?
  let on: Bool?
  let title: String?
  let video: Bool?
  // `copyText`
  let text: String?
  /// `voipEnd`, `voipResolve`: Sew's call id.
  let callId: String?
  /// `voipResolve`: the generic ring's CallKit UUID and the DM.
  let uuid: String?
  let conv: String?
  // `pipFrame`, `selfViewFrame`
  let x: Double?
  let y: Double?
  let w: Double?
  let h: Double?
  let visible: Bool?
  let radius: Double?
  let corners: String?
  let animate: PipAnimateArgs?
  /// `pipFrame`: the picture fills the tile (aspect fill); absent: fit.
  let fill: Bool?
}

/// `pipFrame`'s `animate` (seconds, points/s): a spring when `stiffness`
/// is there, else an ease-out.
private struct PipAnimateArgs: Decodable {
  let duration: Double
  let mass: Double?
  let stiffness: Double?
  let damping: Double?
  let velocityX: Double?
  let velocityY: Double?
  let startedAt: Double?
}

private struct VoiceWatchArgs: Decodable {
  let channel: Channel
}

private struct VoiceNoticeArgs: Decodable {
  let op: String
  let title: String?
  let body: String?
}

private struct VoiceKeyArgs: Decodable {
  let op: String
  let id: String
  let message: String?
}

private struct ApprovalOpenArgs: Decodable {
  let server: String
  let url: String
  let requestId: String
}

private struct ApproverKeysArgs: Decodable {
  let op: String
}

private struct LocalAuthArgs: Decodable {
  let reason: String
}

private struct NotificationOpArgs: Decodable {
  let op: String
  /// `homeChatViewing`: the saved server id and the conversation on screen.
  let server: String?
  let conv: String?
}

private struct ShareOpArgs: Decodable {
  let op: String
  /// `snapshot`: the snapshot JSON (no tokens, no message text).
  let json: String?
  /// `donate`: the conversation id and how it looks.
  let id: String?
  let title: String?
  let avatarKey: String?
  let color: String?
  let initials: String?
  let ext: String?
  /// `forget`, `prune`: the saved server id.
  let server: String?
  /// `refresh`, `prune`: the conversations as the app names them now.
  let targets: [ShareTargetArg]?
  /// `prune`: the kinds the read lists ("agent", "dm", "channel").
  let kinds: [String]?
  /// `prune`: the conversation ids of those kinds that exist.
  let keep: [String]?
  /// `prune`: when the read was asked, ms since 1970.
  let readAt: Double?
}

private struct ShareTargetArg: Decodable {
  let id: String
  let title: String
  let avatarKey: String?
  let color: String?
  let initials: String?
  let ext: String?
  /// "out" or "in": see K2ShareDonations `refresh`.
  let seed: String?
}

private struct TokenOpArgs: Decodable {
  let op: String
  let server: String?
  let token: String?
  let tokens: [String: String]?
  /// `hosts`: server id → base URL (K2CallPush).
  let hosts: [String: String]?
}

private struct E2eOpArgs: Decodable {
  let op: String
  let server: String?
  let subdomain: String?
  let rotate: Bool?
  let on: Bool?
}

private struct ServerTotalsArgs: Decodable {
  let key: String?
  let subdomain: String?
  let unread: Int
  let waiting: Int?
  /// Unread Home chat conversations (people and channels); nil = keep.
  let home: Int?
  /// "home" (with `scope`) or "server"; nil = keep the stored scope.
  let mode: String?
  let scope: HomeScopeArgs?
  /// Tickets waiting on an answer on this server (nil = keep).
  let tickets: Int?
  /// Settings → Notifications: tickets count toward the badge (nil = keep).
  let ticketsOn: Bool?
  /// "server" (with `homeChats` + `homeScope`: the server's own count of
  /// the badge's chats, K5 0.47.7) or "phone" (it keeps none); nil = keep.
  let chatsMode: String?
  let homeChats: Int?
  let homeScope: String?

  var chatsWrite: K2BadgeStore.ChatsWrite {
    switch chatsMode {
    case "phone": return .phone
    case "server":
      // Out of bounds or no scope word: not a count, keep what is stored.
      guard let c = K2BadgeStore.serverChats(homeChats: homeChats.map { NSNumber(value: $0) }, homeScope: homeScope)
      else { return .keep }
      return .server(c)
    default: return .keep
    }
  }

  var scopeWrite: K2BadgeStore.ScopeWrite {
    switch mode {
    case "server": return .server
    case "home":
      guard let s = scope else { return .keep }
      // An epoch-ms time JS sent: finite, not negative, before the year
      // 33658 (Int64 can't trap). Anything else isn't a time.
      let ms = { (d: Double) -> Int64? in d.isFinite && d >= 0 && d < 1e15 ? Int64(d) : nil }
      guard let asOf = ms(s.asOf) else { return .keep }
      let clean = { (xs: [String]) in
        Array(
          xs.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0.count <= K2BadgeStore.maxChatKey }
            .prefix(K2BadgeStore.maxScopeItems))
      }
      var fresh: [String: Int64] = [:]
      for (c, at) in s.fresh ?? [:] { if let v = ms(at) { fresh[c] = v } }
      return .home(
        K2BadgeStore.HomeScope(
          addrs: clean(s.addrs).map { $0.lowercased() }, convs: clean(s.convs), unread: clean(s.unread),
          asOf: asOf),
        fresh: fresh)
    default: return .keep
    }
  }
}

/// One server's Home chats, from JS (`src/lib/badgeTotals.ts`).
private struct HomeScopeArgs: Decodable {
  let addrs: [String]
  let convs: [String]
  let unread: [String]
  /// Epoch ms of the app's last full summary.
  let asOf: Double
  /// Chats the app saw after `asOf`: conversation id → epoch ms.
  let fresh: [String: Double]?
}

private struct ClearTotalsArgs: Decodable {
  let key: String?
  let subdomain: String?
  /// Keep only these keys (the signed-in servers'); wins over `key`.
  let keep: [String]?
}

private struct ClearDeliveredArgs: Decodable {
  let badgeKey: String?
  let subdomain: String?
  let instanceId: String?
  let mode: String
  let chats: [ClearDeliveredChat]
  let before: Double?
}

private struct ClearDeliveredChat: Decodable {
  let kind: String
  let id: String
  let seq: Int?
  /// Home chat: the newest message read, a Sew id as a string.
  let upTo: String?
}

// ── Notification avatar cache (App Group) ─────────────────────────────

private struct CacheAvatarsArgs: Decodable {
  let items: [AvatarItemArg]
}

private struct AvatarItemArg: Decodable {
  let key: String
  let rev: String
  let dataUrl: String
  /// `#rrggbb` painted under the picture (the share sheet's pictures: the
  /// color the app draws behind a picture that sees through). The app's
  /// rev names it, so a new color is a new rev.
  let bg: String?
}

/// Layout shared with the Notification Service Extension (keep in sync
/// with gen/apple/K2NotificationService/NotificationService.swift):
///   <AppGroup>/avatars/index.json
///     {"version":1,"entries":{"<subdomain>|<projectid>":{"rev","file","at"}}}
///   <AppGroup>/avatars/<file>.png   — 128x128 PNG, aspect-fill, square
/// Keys are lowercased. The share sheet's pictures sit beside them as
/// `share|<conversation id>` (K2ShareTargets reads both). `at` = last time
/// the app saw the entry (seconds since 1970); the oldest entries are
/// dropped past `maxEntries`.
enum K2AvatarStore {
  static let appGroupId = "group.com.alakazamlabs.k2so.companion"
  /// Workspaces and people for notifications, plus up to ~150 share entries.
  static let maxEntries = 500
  static let side: CGFloat = 128
  static let queue = DispatchQueue(label: "com.alakazamlabs.k2so.companion.avatars", qos: .utility)

  struct Entry: Codable {
    var rev: String
    var file: String
    var at: Double
  }

  struct Index: Codable {
    var version: Int
    var entries: [String: Entry]
  }

  struct Outcome {
    var available = true
    var written = 0
    var skipped = 0
    var failed = 0
    var reason: String?
  }

  static func directory() -> URL? {
    guard
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: appGroupId)
    else { return nil }
    return container.appendingPathComponent("avatars", isDirectory: true)
  }

  /// Serial-queue only.
  fileprivate static func store(_ items: [AvatarItemArg]) -> Outcome {
    var out = Outcome()
    guard let dir = directory() else {
      out.available = false
      out.reason = "no App Group container (\(appGroupId) entitlement missing)"
      return out
    }
    let fm = FileManager.default
    do {
      try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    } catch {
      out.available = false
      out.reason = "avatars directory: \(error.localizedDescription)"
      return out
    }
    var index = loadIndex(dir) ?? Index(version: 1, entries: [:])
    let now = Date().timeIntervalSince1970
    for item in items {
      let key = item.key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let rev = item.rev.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !key.isEmpty, !rev.isEmpty else {
        out.failed += 1
        continue
      }
      if var entry = index.entries[key], entry.rev == rev,
        fm.fileExists(atPath: dir.appendingPathComponent(entry.file).path)
      {
        entry.at = now
        index.entries[key] = entry
        out.skipped += 1
        continue
      }
      guard let data = decodeDataUrl(item.dataUrl),
        let image = UIImage(data: data),
        let png = squarePNG(image, background: item.bg.flatMap { K2ShareTargets.color(fromHex: $0) })
      else {
        out.failed += 1
        continue
      }
      let file = fileName(for: key)
      do {
        try png.write(
          to: dir.appendingPathComponent(file),
          options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      } catch {
        out.failed += 1
        continue
      }
      index.entries[key] = Entry(rev: rev, file: file, at: now)
      out.written += 1
    }
    prune(&index, dir: dir)
    if let json = try? JSONEncoder().encode(index) {
      try? json.write(
        to: dir.appendingPathComponent("index.json"),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    return out
  }

  private static func loadIndex(_ dir: URL) -> Index? {
    guard let data = try? Data(contentsOf: dir.appendingPathComponent("index.json")) else {
      return nil
    }
    return try? JSONDecoder().decode(Index.self, from: data)
  }

  /// Drop the least-recently-seen entries (and their files) past the cap.
  private static func prune(_ index: inout Index, dir: URL) {
    let extra = index.entries.count - maxEntries
    guard extra > 0 else { return }
    let oldest = index.entries.sorted { $0.value.at < $1.value.at }.prefix(extra)
    for (key, entry) in oldest {
      index.entries[key] = nil
      // Another key never shares a file name (the name embeds a hash of
      // the key), so deleting is safe.
      try? FileManager.default.removeItem(at: dir.appendingPathComponent(entry.file))
    }
  }

  /// `data:image/<type>[;base64],<payload>` → bytes. SVG is refused
  /// (UIImage cannot decode it).
  static func decodeDataUrl(_ url: String) -> Data? {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.lowercased().hasPrefix("data:image/"),
      let comma = trimmed.firstIndex(of: ",")
    else { return nil }
    let header = trimmed[..<comma].lowercased()
    if header.contains("svg") { return nil }
    let payload = String(trimmed[trimmed.index(after: comma)...])
    if header.hasSuffix(";base64") {
      return Data(base64Encoded: payload, options: .ignoreUnknownCharacters)
    }
    return payload.removingPercentEncoding?.data(using: .utf8)
  }

  /// Aspect-fill into a `side`x`side` square at scale 1 (128 px), over
  /// `background` when given (else what sees through stays clear).
  static func squarePNG(_ image: UIImage, background: UIColor? = nil) -> Data? {
    let size = image.size
    guard size.width > 0, size.height > 0 else { return nil }
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: side, height: side), format: format)
    let scale = max(side / size.width, side / size.height)
    let w = size.width * scale
    let h = size.height * scale
    return renderer.pngData { _ in
      if let background = background {
        background.setFill()
        UIRectFill(CGRect(x: 0, y: 0, width: side, height: side))
      }
      image.draw(in: CGRect(x: (side - w) / 2, y: (side - h) / 2, width: w, height: h))
    }
  }

  /// Filesystem-safe, collision-free name: a readable prefix of the key
  /// plus a 64-bit FNV-1a hash of the whole key.
  static func fileName(for key: String) -> String {
    var hash: UInt64 = 0xcbf2_9ce4_8422_2325
    for byte in key.utf8 {
      hash ^= UInt64(byte)
      hash = hash &* 0x0000_0100_0000_01b3
    }
    let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789-_.")
    let readable = String(key.map { allowed.contains($0) ? $0 : "_" }.prefix(60))
    return "\(readable)-\(String(format: "%016llx", hash)).png"
  }
}

@_cdecl("init_plugin_k2_push")
func initPlugin() -> Plugin {
  return K2PushPlugin()
}
