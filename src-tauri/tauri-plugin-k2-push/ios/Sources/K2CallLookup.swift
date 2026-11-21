// A generic VoIP ring's call, looked up natively (K2 `GET
// /cli/home-chat/calls`, the caller's own login only): with the server's
// address (`hosts`, K2CallPush) and this phone's login there (the Keychain
// copy, K2SecureTokens), so it works with the webview asleep. The answer's
// rules (and the route's field names, in one place) are K2VoipRing's
// `lookup`; the retries are K2CallShim's.
//
// No address or login here: `.unsupported`, and the webview looks the call
// up among its Home chat sockets' rings instead (dmCall.ts
// `resolveGenericRing`).

import Foundation

enum K2CallLookup {
  /// Calls `done` once, on any queue.
  static func fetch(server: String, done: @escaping (K2VoipRing.Lookup) -> Void) {
    guard let base = K2CallPush.hosts()[server],
      let url = URL(
        string: base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + K2VoipRing.CallsRoute.path),
      let token = K2SecureTokens.get(server: server)
    else {
      done(.unsupported)
      return
    }
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
    req.httpMethod = "GET"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    URLSession.shared.dataTask(with: req) { data, response, error in
      let status = error == nil ? (response as? HTTPURLResponse)?.statusCode ?? 0 : 0
      done(K2VoipRing.lookup(status: status, body: data))
    }.resume()
  }
}
