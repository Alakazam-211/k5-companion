// Each server's login token in the Keychain, for native code that runs
// with the webview asleep: the voice call's join and renewal, from a
// CallKit button or in the background, and the Share extension (K2Share),
// which sends from iOS's share sheet without opening the app.
//
// A copy for now: the app's own store (`servers.json`) stays the source,
// and the app writes every change through (`setToken` / `removeToken`) and
// resyncs the whole set on launch. Readable after the first unlock, never
// synced or backed up off this phone.
//
// The items live in the App Group's keychain access group (as K2PushKeys
// does), so the app and its extensions read the same items. Builds before
// the Share extension kept them in the app's own default group: `sync` (run
// on every launch) moves them over and deletes the old ones, and `get`
// still finds an old item until then (and moves it on the spot).
//
// ONE source: compiled into the app's k2-push plugin and into K2Share
// (project.yml).

import Foundation
import Security

public enum K2SecureTokens {
  static let service = "com.alakazamlabs.k2so.companion.login"
  /// The App Group, used as the keychain access group (the app's and every
  /// extension's entitlements carry it).
  static let accessGroup = "group.com.alakazamlabs.k2so.companion"

  /// The shared group's items (`server` nil: every server).
  static func query(_ server: String? = nil) -> [String: Any] {
    var q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccessGroup as String: accessGroup,
    ]
    if let server = server { q[kSecAttrAccount as String] = server }
    return q
  }

  /// Every group this process can read (no access group named): finds the
  /// old items too.
  static func anyGroupQuery(_ server: String? = nil) -> [String: Any] {
    var q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
    ]
    if let server = server { q[kSecAttrAccount as String] = server }
    return q
  }

  @discardableResult
  public static func set(server: String, token: String) -> Bool {
    guard !server.isEmpty, !token.isEmpty, let data = token.data(using: .utf8) else { return false }
    let q = query(server)
    let update: [String: Any] = [kSecValueData as String: data]
    let status = SecItemUpdate(q as CFDictionary, update as CFDictionary)
    if status == errSecSuccess { return true }
    guard status == errSecItemNotFound else { return false }
    var add = q
    add[kSecValueData as String] = data
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
  }

  public static func remove(server: String) {
    guard !server.isEmpty else { return }
    SecItemDelete(query(server) as CFDictionary)
    removeLegacy(server: server)
  }

  /// This server's token, or nil (none, or the phone not unlocked since boot).
  public static func get(server: String) -> String? {
    guard !server.isEmpty else { return nil }
    if let token = read(query(server)) { return token }
    // An item from a build before the shared group: found in any group the
    // process can read, then moved (the app only; an extension can't see the
    // app's own group, and it isn't asked to).
    guard let old = read(anyGroupQuery(server)) else { return nil }
    if set(server: server, token: old) { removeLegacy(server: server) }
    return old
  }

  /// The servers that have a token in the shared group (nil: the Keychain
  /// can't be read).
  public static func servers() -> [String]? {
    accounts(query())
  }

  /// Make the Keychain hold exactly `tokens` (server id → token) in the
  /// shared group, and delete every item left in another group. Returns
  /// false when the Keychain can't be read yet; the next launch tries again.
  @discardableResult
  public static func sync(_ tokens: [String: String]) -> Bool {
    guard let held = servers() else { return false }
    for server in held where tokens[server] == nil {
      SecItemDelete(query(server) as CFDictionary)
    }
    var ok = true
    for (server, token) in tokens where read(query(server)) != token {
      ok = set(server: server, token: token) && ok
    }
    // The move: only once every token is in the shared group.
    if ok { ok = removeAllLegacy() && ok }
    return ok
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  static func read(_ base: [String: Any]) -> String? {
    var q = base
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func accounts(_ base: [String: Any]) -> [String]? {
    var q = base
    q[kSecReturnAttributes as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitAll
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let rows = out as? [[String: Any]] else { return nil }
    return rows.compactMap { $0[kSecAttrAccount as String] as? String }
  }

  /// The groups other than the shared one holding a login item, by server
  /// (nil: unreadable).
  static func legacyItems(server: String? = nil) -> [(server: String, group: String)]? {
    var q = anyGroupQuery(server)
    q[kSecReturnAttributes as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitAll
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let rows = out as? [[String: Any]] else { return nil }
    return rows.compactMap { row in
      guard let account = row[kSecAttrAccount as String] as? String,
        let group = row[kSecAttrAccessGroup as String] as? String, group != accessGroup
      else { return nil }
      return (account, group)
    }
  }

  static func delete(server: String, group: String) {
    var q = anyGroupQuery(server)
    q[kSecAttrAccessGroup as String] = group
    SecItemDelete(q as CFDictionary)
  }

  static func removeLegacy(server: String) {
    for item in legacyItems(server: server) ?? [] { delete(server: item.server, group: item.group) }
  }

  /// False when the Keychain can't be read yet.
  static func removeAllLegacy() -> Bool {
    guard let items = legacyItems() else { return false }
    for item in items { delete(server: item.server, group: item.group) }
    return true
  }
}
