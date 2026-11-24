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
//   a DM or channel     files (`home-chat-attachments-v1` only), each:
//                         POST /cli/home-chat/uploads/create
//                           {conv, filename, size, contentType?} → {upload}
//                         POST /cli/home-chat/uploads/data?id= raw bytes,
//                           `Content-Range: bytes a-b/total`, from
//                           `committed`, whole chunks (the last may be
//                           short), at most `maxRequestBytes`, read from the
//                           file a piece at a time
//                         GET /cli/home-chat/uploads/status?id= after a cut
//                           (go on from `committed`, never from zero)
//                       then POST /cli/home-chat/send
//                         {conv, text, nonce, attachments?: [uploadId…]}
//                       HEIC, HEIF and AVIF go as JPEG (ShareItems'
//                       redraw); a DM Sew lost (`conversation_gone`) is
//                       opened again with POST /cli/home-chat/dm {ext}, its
//                       files uploaded there, and sent once more. Uploads
//                       are keyed by the login, so the app could resume
//                       them too; one refused for good is aborted
//                       (POST /cli/home-chat/uploads/abort {id}).
//
// One job per draft: a retry after a failure reuses its `clientMsgId` /
// `nonce` (the server answers a repeat with the first post), the paths of
// files already uploaded, and the Home chat uploads made (resumed by
// status).

import Foundation
import UniformTypeIdentifiers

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
  /// Home chat uploads by file (and the conversation they're in): a retry
  /// resumes them; `done` once every byte is in.
  private var homeUploads: [URL: (id: String, done: Bool)] = [:]
  private var homeUploadsConv: String?

  /// Most files on one Home chat message (`too_many_files` past it).
  static let homeChatFilesMax = 10
  /// Bytes per data request: four 1 MiB chunks, never more than the
  /// server's `maxRequestBytes`.
  static let homeChatRequestBytes = 4 * 1_048_576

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
      try await sendHomeChat(base: base, token: token, text: text, files: files, progress: progress)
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

  private func sendHomeChat(
    base: String, token: String, text: String, files: [SharedFile], progress: @escaping (String, Double?) -> Void
  ) async throws {
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty || !files.isEmpty else {
      throw ShareFailure(message: "Write something or share a link to send here.")
    }
    guard let first = conv, !first.isEmpty else { throw ShareFailure(message: "Open this chat in K2 once first.") }
    if !files.isEmpty && server.homeChatFiles != true {
      throw ShareFailure(message: "Photos and files can't go to DMs and channels on \(server.label) yet.")
    }
    if files.count > Self.homeChatFilesMax {
      throw ShareFailure(message: "Up to \(Self.homeChatFilesMax) photos and files can go on one message.")
    }
    var ids = try await uploadHomeChatFiles(base: base, token: token, conv: first, files: files, progress: progress)
    await main { progress("Sending…", files.isEmpty ? nil : 0.98) }
    var r = try await homeChatSend(base: base, token: token, conv: first, text: words, attachments: ids)
    if r.code == "conversation_gone", conversation.kind == .dm, let ext = conversation.ext, !ext.isEmpty {
      // The DM is gone on the chat server's side: open it again and send
      // once more (its files go up again there: an upload is one
      // conversation's).
      let again = try await post(base: base, token: token, path: "/cli/home-chat/dm", body: ["ext": ext])
      if (200..<300).contains(again.status), let o = again.json, let next = o["conv"].flatMap(Self.idString),
        !next.isEmpty
      {
        conv = next
        if !files.isEmpty {
          await abortHomeUploads(base: base, token: token)
          ids = try await uploadHomeChatFiles(base: base, token: token, conv: next, files: files, progress: progress)
        }
        r = try await homeChatSend(base: base, token: token, conv: next, text: words, attachments: ids)
      }
    }
    guard (200..<300).contains(r.status) else {
      if !files.isEmpty, ["channel_archived", "missing_permission", "too_many_files"].contains(r.code ?? "") {
        await abortHomeUploads(base: base, token: token)
      }
      throw homeChatFailure(r, file: nil)
    }
    homeUploads = [:]
  }

  private func homeChatSend(base: String, token: String, conv: String, text: String, attachments: [String]) async throws
    -> Answer
  {
    var body: [String: Any] = ["conv": conv, "text": text, "nonce": nonce]
    if !attachments.isEmpty { body["attachments"] = attachments }
    var r = try await post(base: base, token: token, path: "/cli/home-chat/send", body: body)
    // The server is still sending the first try: ask again with the same nonce.
    for wait in [1.0, 2.0] where r.code == "send_in_progress" {
      try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
      r = try await post(base: base, token: token, path: "/cli/home-chat/send", body: body)
    }
    return r
  }

  // ── Home chat uploads ────────────────────────────────────────────────

  /// One upload as the daemon tells it.
  struct HomeUpload {
    var id: String
    var committed: Int64
    var size: Int64
    var complete: Bool
    var chunkBytes: Int64
    var maxRequestBytes: Int64

    init?(_ json: [String: Any]?, keeping old: HomeUpload? = nil) {
      let u = (json?["upload"] as? [String: Any]) ?? json
      guard let u = u, let id = u["id"].flatMap(ShareSendJob.idString), !id.isEmpty else { return nil }
      func int(_ k: String) -> Int64? { (u[k] as? NSNumber)?.int64Value }
      self.id = id
      size = int("size") ?? old?.size ?? 0
      committed = int("committed") ?? 0
      complete = (u["complete"] as? Bool) ?? false
      chunkBytes = int("chunkBytes") ?? old?.chunkBytes ?? 1_048_576
      maxRequestBytes = int("maxRequestBytes") ?? old?.maxRequestBytes ?? 8_388_608
    }
  }

  /// Every file into `conv`, in order: the finished uploads' ids.
  private func uploadHomeChatFiles(
    base: String, token: String, conv: String, files: [SharedFile], progress: @escaping (String, Double?) -> Void
  ) async throws -> [String] {
    if homeUploadsConv != conv {
      homeUploads = [:]
      homeUploadsConv = conv
    }
    let total = max(1, files.reduce(Int64(0)) { $0 + max(1, $1.size) })
    var before: Int64 = 0
    var ids: [String] = []
    for (i, f) in files.enumerated() {
      let line = files.count == 1 ? "Uploading \(f.name)…" : "Uploading \(i + 1) of \(files.count)…"
      if let held = homeUploads[f.url], held.done {
        ids.append(held.id)
        before += max(1, f.size)
        continue
      }
      let start = before
      let id = try await uploadHomeChatFile(base: base, token: token, conv: conv, file: f) { sent in
        let fraction = Double(start + sent) / Double(total) * 0.95
        Task { @MainActor in progress(line, fraction) }
      }
      ids.append(id)
      before += max(1, f.size)
    }
    return ids
  }

  /// A HEIC, HEIF or AVIF picture as a JPEG copy (the chat server makes no
  /// thumbnails for them); else the file itself.
  private func sendable(_ f: SharedFile) -> (url: URL, name: String, size: Int64) {
    let ext = f.url.pathExtension.lowercased()
    if ["heic", "heif", "avif"].contains(ext) {
      let base = (f.name as NSString).deletingPathExtension
      if let jpeg = ShareItems.prepareImage(at: f.url, base: base.isEmpty ? "image" : base) {
        return (jpeg.url, jpeg.name, jpeg.size)
      }
    }
    return (f.url, f.name, f.size)
  }

  private func uploadHomeChatFile(
    base: String, token: String, conv: String, file f: SharedFile, sent: @escaping (Int64) -> Void
  ) async throws -> String {
    let src = sendable(f)
    guard src.size > 0 else { throw ShareFailure(message: "\(src.name) is empty.") }
    var up: HomeUpload?
    if let held = homeUploads[f.url] {
      let s = try await homeGet(base: base, token: token, path: "/cli/home-chat/uploads/status", id: held.id)
      if (200..<300).contains(s.status), let u = HomeUpload(s.json), u.size == src.size {
        up = u
      }
    }
    if up == nil {
      up = try await createHomeUpload(base: base, token: token, conv: conv, name: src.name, url: src.url, size: src.size)
      homeUploads[f.url] = (up!.id, false)
    }
    let reader = try FileHandle(forReadingFrom: src.url)
    defer { try? reader.close() }
    var misses = 0
    var remade = false
    let waits: [Double] = [1, 2, 4, 8]
    while var u = up {
      sent(min(u.committed, src.size))
      if u.complete || u.committed >= src.size {
        if u.complete {
          homeUploads[f.url] = (u.id, true)
          return u.id
        }
        let s = try await homeGet(base: base, token: token, path: "/cli/home-chat/uploads/status", id: u.id)
        if let n = HomeUpload(s.json, keeping: u), n.complete {
          homeUploads[f.url] = (n.id, true)
          return n.id
        }
        throw ShareFailure(message: "Couldn't upload \(src.name): the server didn't finish it.")
      }
      let chunk = max(1, u.chunkBytes)
      let cap = min(max(chunk, u.maxRequestBytes), max(chunk, Int64(Self.homeChatRequestBytes)))
      let end = min(src.size, u.committed + max(1, cap / chunk) * chunk)
      let piece: Data = try autoreleasepool {
        try reader.seek(toOffset: UInt64(u.committed))
        return reader.readData(ofLength: Int(end - u.committed))
      }
      guard Int64(piece.count) == end - u.committed else {
        throw ShareFailure(message: "\(src.name) couldn't be read.")
      }
      var r: Answer
      var cut = false
      do {
        r = try await putHomeData(base: base, token: token, id: u.id, piece: piece, start: u.committed, total: src.size)
      } catch {
        r = Answer(status: 0, data: Data())
        cut = true
      }
      if (200..<300).contains(r.status), let n = HomeUpload(r.json, keeping: u) {
        misses = 0
        u.committed = n.committed
        u.complete = n.complete
        up = u
        continue
      }
      if r.code == "upload_not_found" && !remade {
        // Expired or aborted under us: one fresh upload.
        remade = true
        up = try await createHomeUpload(base: base, token: token, conv: conv, name: src.name, url: src.url, size: src.size)
        homeUploads[f.url] = (up!.id, false)
        continue
      }
      // A cut (or the server's "try again", or a range refusal): wait, ask
      // where it got to, go on from there.
      let resumable =
        cut || [429, 503, 409, 416].contains(r.status) || r.hasSewDetails || r.code == "rate_limited"
      guard resumable, r.code != "channel_archived", misses < waits.count else {
        if !cut && !resumable { await abortHomeUpload(base: base, token: token, id: u.id, file: f.url) }
        if cut { throw ShareFailure(message: "The upload of \(src.name) stopped. Your message is kept; try again.") }
        throw homeChatFailure(r, file: src.name)
      }
      try? await Task.sleep(nanoseconds: UInt64((r.retryAfterMs.map { $0 / 1000 } ?? waits[misses]) * 1_000_000_000))
      misses += 1
      if let s = try? await homeGet(base: base, token: token, path: "/cli/home-chat/uploads/status", id: u.id),
        (200..<300).contains(s.status), let n = HomeUpload(s.json, keeping: u)
      {
        up = n
      }
    }
    throw ShareFailure(message: "Couldn't upload \(src.name).")
  }

  private func createHomeUpload(base: String, token: String, conv: String, name: String, url: URL, size: Int64)
    async throws -> HomeUpload
  {
    var body: [String: Any] = ["conv": conv, "filename": name, "size": size]
    if let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType { body["contentType"] = mime }
    let r = try await post(base: base, token: token, path: "/cli/home-chat/uploads/create", body: body)
    guard (200..<300).contains(r.status) else { throw homeChatFailure(r, file: name) }
    guard let up = HomeUpload(r.json) else { throw ShareFailure(message: "The server didn't take \(name).") }
    return up
  }

  private func putHomeData(base: String, token: String, id: String, piece: Data, start: Int64, total: Int64)
    async throws -> Answer
  {
    var comps = URLComponents(string: base + "/cli/home-chat/uploads/data")!
    comps.queryItems = [URLQueryItem(name: "id", value: id)]
    var req = URLRequest(url: comps.url!)
    req.httpMethod = "POST"
    req.timeoutInterval = 120
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    req.setValue("bytes \(start)-\(start + Int64(piece.count) - 1)/\(total)", forHTTPHeaderField: "Content-Range")
    // From Data: an exact Content-Length, never chunked.
    let (data, resp) = try await session.upload(for: req, from: piece)
    return Answer(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, data: data)
  }

  private func homeGet(base: String, token: String, path: String, id: String) async throws -> Answer {
    var comps = URLComponents(string: base + path)!
    comps.queryItems = [URLQueryItem(name: "id", value: id)]
    var req = URLRequest(url: comps.url!)
    req.httpMethod = "GET"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (data, resp) = try await transport { try await self.session.data(for: req) }
    return Answer(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, data: data)
  }

  private func abortHomeUpload(base: String, token: String, id: String, file: URL) async {
    homeUploads[file] = nil
    _ = try? await post(base: base, token: token, path: "/cli/home-chat/uploads/abort", body: ["id": id])
  }

  /// Abort every upload this draft made (refused for good, or moved).
  private func abortHomeUploads(base: String, token: String) async {
    for (file, held) in homeUploads { await abortHomeUpload(base: base, token: token, id: held.id, file: file) }
    homeUploads = [:]
  }

  private func homeChatFailure(_ r: Answer, file: String?) -> ShareFailure {
    switch r.code ?? "" {
    case "too_large":
      return ShareFailure(message: "\(file ?? "A file") is too large to send here.")
    case "chunk_too_large":
      return ShareFailure(message: "Couldn't upload \(file ?? "a file"): the server refused its size.")
    case "too_many_files":
      return ShareFailure(message: "Up to \(Self.homeChatFilesMax) photos and files can go on one message.")
    case "missing_permission":
      return ShareFailure(message: "You can't send files in this conversation.")
    case "upload_not_found":
      return ShareFailure(message: "The upload of \(file ?? "a file") expired. Try again.")
    case "chat_unavailable":
      return ShareFailure(message: "Chat isn't available on \(server.label) right now. Try again.")
    default:
      return failure(r, who: conversation.displayTitle, uploading: file)
    }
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
    /// `{error: "code"}`, `{error: {code, hint, retryAfterMs}}`, or K2's
    /// `{ok: false, code, hint, details}`.
    var code: String? {
      if let e = json?["error"] {
        if let s = e as? String { return s }
        if let c = (e as? [String: Any])?["code"] as? String { return c }
      }
      return json?["code"] as? String
    }
    var hint: String? {
      if let e = json?["error"] as? [String: Any], let h = e["hint"] as? String, !h.isEmpty { return h }
      if let h = json?["hint"] as? String, !h.isEmpty { return h }
      if let m = json?["message"] as? String, !m.isEmpty { return m }
      return nil
    }
    var retryAfterMs: Double? {
      if let v = ((json?["error"] as? [String: Any])?["retryAfterMs"] as? NSNumber)?.doubleValue { return v }
      return ((json?["details"] as? [String: Any])?["retry_after_ms"] as? NSNumber)?.doubleValue
    }
    /// One of Sew's refusals passed through (`details.sew`).
    var hasSewDetails: Bool { (json?["details"] as? [String: Any])?["sew"] != nil }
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
