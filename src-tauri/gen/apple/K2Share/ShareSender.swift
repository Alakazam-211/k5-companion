// Sending from the share sheet, with this phone's own login on the
// conversation's server (K2SecureTokens), through the same routes and
// bodies the app uses:
//
//   an agent's Thread   files: POST /cli/fs/upload-binary
//                         {workspace, dir, filename, base64} → {path}
//                       then POST /cli/thread/post
//                         {addr, text, via: "compose", attachments?: [{path}], clientMsgId?}
//                       (files as attachments, workspace-relative, when the
//                       server has `thread-attachments-v1`; else the paths
//                       in the text, as the app's compose bar writes them)
//   a Voice & Chat      POST /cli/shared/thread/post {agent, text, via: "compose", clientMsgId?}
//   login's agent       text and links only, at most 2000 characters
//   a DM or channel     POST /cli/home-chat/send {conv, text, nonce}
//                       text and links only (Home chat has no file upload);
//                       a DM Sew lost (`conversation_gone`) is opened again
//                       with POST /cli/home-chat/dm {ext} and sent once more
//
// One job per draft: a retry after a failure reuses its `clientMsgId` /
// `nonce` (the server answers a repeat with the first post) and the paths
// of files already uploaded.

import Foundation

struct ShareFailure: Error {
  let message: String
}

final class ShareSendJob {
  let conversation: K2ShareTargets.Conversation
  let server: K2ShareTargets.Server
  private let session: URLSession
  private var clientMsgId = UUID().uuidString.lowercased()
  private var nonce = UUID().uuidString.lowercased()
  /// The words the ids above were made for: other words get new ids (a
  /// repeat of an id with other words isn't posted again).
  private var idsText: String?
  private var uploaded: [URL: String] = [:]
  private var conv: String?

  /// The longest post a Voice & Chat login may send (shared.ts SHARED_TEXT_MAX).
  static let sharedTextMax = 2000

  init(conversation: K2ShareTargets.Conversation, server: K2ShareTargets.Server) {
    self.conversation = conversation
    self.server = server
    self.conv = conversation.conv
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 600
    config.waitsForConnectivity = false
    session = URLSession(configuration: config)
  }

  deinit { session.finishTasksAndInvalidate() }

  /// Send `text` (and `files`, for an agent). `progress` runs on the main
  /// queue with a line to show and a fraction (nil: not measured).
  func send(text: String, files: [SharedFile], progress: @escaping (String, Double?) -> Void) async throws {
    if let before = idsText, before != text {
      clientMsgId = UUID().uuidString.lowercased()
      nonce = UUID().uuidString.lowercased()
    }
    idsText = text
    let token = try loginToken()
    let base = server.url.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(
      of: "/+$", with: "", options: .regularExpression)
    guard URL(string: base) != nil else { throw ShareFailure(message: "This server's address isn't valid.") }
    switch conversation.kind {
    case .agent where server.isVoiceChat:
      try await sendShared(base: base, token: token, text: text, progress: progress)
    case .agent:
      try await sendAgent(base: base, token: token, text: text, files: files, progress: progress)
    case .dm, .channel:
      try await sendHomeChat(base: base, token: token, text: text, progress: progress)
    }
  }

  private func loginToken() throws -> String {
    guard let token = K2SecureTokens.get(server: server.id), !token.isEmpty else {
      throw ShareFailure(
        message: "K2 can't read your sign-in for \(server.label) here yet. Open K2 once, then share again.")
    }
    return token
  }

  // ── Agent ────────────────────────────────────────────────────────────

  private func sendAgent(
    base: String, token: String, text: String, files: [SharedFile], progress: @escaping (String, Double?) -> Void
  ) async throws {
    guard let addr = conversation.addr, !addr.isEmpty else {
      throw ShareFailure(message: "This agent can't take messages from here. Open K2 to send it.")
    }
    var paths: [String] = []
    if !files.isEmpty {
      guard let workspace = conversation.workspace, let dir = conversation.uploadDir, !workspace.isEmpty, !dir.isEmpty
      else { throw ShareFailure(message: "Files can't go to this agent from here. Send the text only, or open K2.") }
      for (i, f) in files.enumerated() {
        if let done = uploaded[f.url] {
          paths.append(done)
          continue
        }
        let line = files.count == 1 ? "Uploading \(f.name)…" : "Uploading \(i + 1) of \(files.count)…"
        await main { progress(line, Double(i) / Double(files.count + 1)) }
        let path = try await upload(base: base, token: token, file: f, workspace: workspace, dir: dir)
        uploaded[f.url] = path
        paths.append(path)
      }
    }
    await main { progress("Sending…", files.isEmpty ? nil : Double(files.count) / Double(files.count + 1)) }
    var body: [String: Any] = ["addr": addr, "via": "compose"]
    if !paths.isEmpty, server.attachments == true, let rel = ShareText.workspaceRelative(paths, conversation.uploadDir) {
      body["text"] = text
      body["attachments"] = rel.map { ["path": $0] }
    } else {
      body["text"] = ShareText.attachmentSendBody(text, paths)
    }
    if server.clientMsgId == true { body["clientMsgId"] = clientMsgId }
    let r = try await post(base: base, token: token, path: "/cli/thread/post", body: body)
    guard (200..<300).contains(r.status) else { throw failure(r, who: conversation.title) }
  }

  private func upload(base: String, token: String, file: SharedFile, workspace: String, dir: String) async throws
    -> String
  {
    let bodyFile = try ShareText.uploadBody(file: file.url, workspace: workspace, dir: dir, filename: file.name)
    defer { try? FileManager.default.removeItem(at: bodyFile) }
    var req = request(base: base, token: token, path: "/cli/fs/upload-binary")
    req.timeoutInterval = 300
    let (data, resp) = try await transport { try await self.session.upload(for: req, fromFile: bodyFile) }
    let r = Answer(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, data: data)
    guard (200..<300).contains(r.status) else { throw failure(r, who: conversation.title, uploading: file.name) }
    guard let o = r.json, let path = o["path"] as? String, !path.isEmpty else {
      throw ShareFailure(message: "The server didn't say where it put \(file.name).")
    }
    return path
  }

  // ── Voice & Chat login ───────────────────────────────────────────────

  private func sendShared(base: String, token: String, text: String, progress: @escaping (String, Double?) -> Void)
    async throws
  {
    guard let agent = conversation.addr, !agent.isEmpty else {
      throw ShareFailure(message: "This agent can't take messages from here. Open K2 to send it.")
    }
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { throw ShareFailure(message: "This server only takes text from your login.") }
    if words.unicodeScalars.count > Self.sharedTextMax {
      throw ShareFailure(
        message: "Messages here can be at most \(Self.sharedTextMax) characters. Shorten this one to send it.")
    }
    await main { progress("Sending…", nil) }
    var body: [String: Any] = ["agent": agent, "text": words, "via": "compose"]
    if server.clientMsgId == true { body["clientMsgId"] = clientMsgId }
    let r = try await post(base: base, token: token, path: "/cli/shared/thread/post", body: body)
    guard (200..<300).contains(r.status) else { throw failure(r, who: conversation.title) }
  }

  // ── DM / channel ─────────────────────────────────────────────────────

  private func sendHomeChat(base: String, token: String, text: String, progress: @escaping (String, Double?) -> Void)
    async throws
  {
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { throw ShareFailure(message: "Write something or share a link to send here.") }
    guard let first = conv, !first.isEmpty else { throw ShareFailure(message: "Open this chat in K2 once first.") }
    await main { progress("Sending…", nil) }
    var r = try await homeChatSend(base: base, token: token, conv: first, text: words)
    if r.code == "conversation_gone", conversation.kind == .dm, let ext = conversation.ext, !ext.isEmpty {
      // The DM is gone on the chat server's side: open it again and send once more.
      let again = try await post(base: base, token: token, path: "/cli/home-chat/dm", body: ["ext": ext])
      if (200..<300).contains(again.status), let o = again.json, let next = o["conv"].flatMap(Self.idString),
        !next.isEmpty
      {
        conv = next
        r = try await homeChatSend(base: base, token: token, conv: next, text: words)
      }
    }
    guard (200..<300).contains(r.status) else { throw failure(r, who: conversation.displayTitle) }
  }

  private func homeChatSend(base: String, token: String, conv: String, text: String) async throws -> Answer {
    var r = try await post(
      base: base, token: token, path: "/cli/home-chat/send", body: ["conv": conv, "text": text, "nonce": nonce])
    // The server is still sending the first try: ask again with the same nonce.
    for wait in [1.0, 2.0] where r.code == "send_in_progress" {
      try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
      r = try await post(
        base: base, token: token, path: "/cli/home-chat/send", body: ["conv": conv, "text": text, "nonce": nonce])
    }
    return r
  }

  static func idString(_ v: Any) -> String? {
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
  }

  // ── HTTP ─────────────────────────────────────────────────────────────

  struct Answer {
    let status: Int
    let data: Data
    var json: [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }
    /// `{error: "code"}` or `{error: {code, hint, retryAfterMs}}`.
    var code: String? {
      guard let e = json?["error"] else { return nil }
      if let s = e as? String { return s }
      return (e as? [String: Any])?["code"] as? String
    }
    var hint: String? {
      if let e = json?["error"] as? [String: Any], let h = e["hint"] as? String, !h.isEmpty { return h }
      if let m = json?["message"] as? String, !m.isEmpty { return m }
      return nil
    }
    var retryAfterMs: Double? {
      ((json?["error"] as? [String: Any])?["retryAfterMs"] as? NSNumber)?.doubleValue
    }
  }

  private func request(base: String, token: String, path: String) -> URLRequest {
    var req = URLRequest(url: URL(string: base + path)!)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    return req
  }

  private func post(base: String, token: String, path: String, body: [String: Any]) async throws -> Answer {
    var req = request(base: base, token: token, path: path)
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, resp) = try await transport { try await self.session.data(for: req) }
    return Answer(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, data: data)
  }

  /// A network error in words.
  private func transport<T>(_ run: () async throws -> T) async throws -> T {
    do {
      return try await run()
    } catch let e as ShareFailure {
      throw e
    } catch let e as URLError {
      switch e.code {
      case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
        throw ShareFailure(message: "No internet connection. Your message is kept; try again.")
      case .timedOut:
        throw ShareFailure(message: "\(server.label) took too long to answer. Try again.")
      default:
        throw ShareFailure(message: "Can't reach \(server.label). Try again.")
      }
    } catch {
      throw ShareFailure(message: "Can't reach \(server.label). Try again.")
    }
  }

  private func failure(_ r: Answer, who: String, uploading: String? = nil) -> ShareFailure {
    let name = who.isEmpty ? "The agent" : who
    switch (r.status, r.code ?? "") {
    case (401, _):
      return ShareFailure(message: "Your sign-in on \(server.label) has ended. Open K2 to sign in again.")
    case (_, "role_required"):
      return ShareFailure(message: "Your login on \(server.label) can't send this. Open K2 to check your access.")
    case (_, "agent_busy"):
      return ShareFailure(message: "\(name) is still answering your last message. Send this when it replies.")
    case (_, "rate_limited"):
      let s = max(1, Int(((r.retryAfterMs ?? 10_000) / 1000).rounded(.up)))
      return ShareFailure(message: "You can send again in \(s) second\(s == 1 ? "" : "s").")
    case (_, "daily_limit"):
      return ShareFailure(
        message: "You've sent the most messages this login can send today (200). You can send again tomorrow.")
    case (_, "too_large"):
      return ShareFailure(
        message: "Messages here can be at most \(Self.sharedTextMax) characters. Shorten this one to send it.")
    case (_, "not_shared"):
      return ShareFailure(message: "\(name) is no longer shared with you.")
    case (_, "channel_archived"):
      return ShareFailure(message: "This channel is archived.")
    case (_, "conversation_gone"):
      return ShareFailure(message: "This chat is gone. Open K2 to start it again.")
    default:
      let what = uploading.map { "Couldn't upload \($0)" } ?? "Couldn't send"
      let why = r.hint ?? r.code ?? "the server answered \(r.status)"
      return ShareFailure(message: "\(what): \(why).")
    }
  }

  private func main(_ f: @escaping () -> Void) async {
    await MainActor.run { f() }
  }
}

/// Text rules the app's compose bar uses (src/zen/composerAttach.ts), ported.
enum ShareText {
  static let downloadsSubdir = ".k2/downloads"
  static let imageExts = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".heif", ".pdf"]

  /// The message's words: the note, then what was shared.
  static func message(note: String, shared: String) -> String {
    [note, shared].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
      .joined(separator: "\n\n")
  }

  /// Uploaded paths as attachments take them: workspace-relative, or nil
  /// when one isn't inside the workspace (`workspaceRelative`).
  static func workspaceRelative(_ paths: [String], _ attachDir: String?) -> [String]? {
    let suffix = "/" + downloadsSubdir
    guard !paths.isEmpty, let dir = attachDir, dir.hasSuffix(suffix) else { return nil }
    let root = String(dir.dropLast(suffix.count))
    var out: [String] = []
    for p in paths {
      if p.hasPrefix(downloadsSubdir + "/") {
        out.append(p)
      } else if !root.isEmpty, p.hasPrefix(root + "/") {
        out.append(String(p.dropFirst(root.count + 1)))
      } else {
        return nil
      }
    }
    return out
  }

  /// The caption, then the paths (`attachmentSendBody`).
  static func attachmentSendBody(_ caption: String, _ paths: [String]) -> String {
    let c = caption.trimmingCharacters(in: .whitespacesAndNewlines)
    let list = paths.filter { !$0.isEmpty }
    guard !list.isEmpty else { return c }
    let payload = list.map { isImagePath($0) ? quoteImagePath($0) : shellEscape($0) }.joined(separator: " ")
    if c.isEmpty { return payload }
    let needSpace = !(c.last?.isWhitespace ?? false)
    return (c + (needSpace ? " " : "") + payload).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func isImagePath(_ p: String) -> Bool {
    let lower = p.lowercased()
    return imageExts.contains { lower.hasSuffix($0) }
  }

  static func quoteImagePath(_ p: String) -> String {
    let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./")
    if p.unicodeScalars.allSatisfy({ safe.contains($0) }) { return p }
    return "'" + p.replacingOccurrences(of: "'", with: "'\\''") + "'"
  }

  static func shellEscape(_ p: String) -> String {
    let special = Set(" '\"\\()&|;<>$`!#*?[]{}~")
    var out = ""
    for ch in p {
      if special.contains(ch) { out.append("\\") }
      out.append(ch)
    }
    return out
  }

  /// `/cli/fs/upload-binary`'s JSON body in a temporary file, the file's
  /// bytes base64-encoded in chunks (never the whole file in memory).
  static func uploadBody(file: URL, workspace: String, dir: String, filename: String) throws -> URL {
    let out = ShareItems.folder.appendingPathComponent("upload-" + UUID().uuidString + ".json")
    guard FileManager.default.createFile(atPath: out.path, contents: nil) else {
      throw ShareFailure(message: "Not enough room on this iPhone to send \(filename).")
    }
    let writer = try FileHandle(forWritingTo: out)
    defer { try? writer.close() }
    let reader = try FileHandle(forReadingFrom: file)
    defer { try? reader.close() }
    func json(_ s: String) -> String {
      (try? String(data: JSONEncoder().encode(s), encoding: .utf8)) ?? "\"\""
    }
    let head =
      "{\"workspace\":\(json(workspace)),\"dir\":\(json(dir)),\"filename\":\(json(filename)),\"base64\":\""
    writer.write(Data(head.utf8))
    // A multiple of 3 bytes, so the pieces join into one valid base64 string.
    let chunk = 3 * 128 * 1024
    while true {
      let more: Bool = autoreleasepool {
        let data = reader.readData(ofLength: chunk)
        if data.isEmpty { return false }
        writer.write(data.base64EncodedData())
        return true
      }
      if !more { break }
    }
    writer.write(Data("\"}".utf8))
    return out
  }
}
