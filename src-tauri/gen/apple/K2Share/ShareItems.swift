// What was shared: text, web links, images and files, read from the
// share sheet's item providers into this extension's temporary folder.
//
// Memory stays low: files are copied, never read whole; an image over
// 4096 px on its long side, or in a format other than JPEG, PNG or GIF
// (HEIC from Photos), is redrawn by ImageIO straight from the file as a
// JPEG at quality 0.85, at most 4096 px. Previews are small thumbnails.

import ImageIO
import UIKit
import UniformTypeIdentifiers

struct SharedFile {
  /// A copy in this extension's temporary folder.
  let url: URL
  let name: String
  let isImage: Bool
  let size: Int64
  var thumbnail: UIImage?
}

struct SharedPayload {
  var texts: [String] = []
  var links: [URL] = []
  var files: [SharedFile] = []
  /// Items that couldn't be read, in words.
  var problems: [String] = []

  var images: [SharedFile] { files.filter { $0.isImage } }
  var otherFiles: [SharedFile] { files.filter { !$0.isImage } }

  /// The shared words and links, one per line, without repeats.
  var sharedText: String {
    var seen = Set<String>()
    var out: [String] = []
    for piece in texts.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) + links.map({ $0.absoluteString })
    where !piece.isEmpty && !seen.contains(piece) {
      // Safari sends a page's link both as a link and as text: once.
      seen.insert(piece)
      out.append(piece)
    }
    return out.joined(separator: "\n")
  }
}

enum ShareItems {
  static let maxImages = 10
  static let maxFiles = 5
  /// The app's upload limit (composerAttach.ts MAX_UPLOAD_BYTES).
  static let maxBytes: Int64 = 50_000_000
  static let maxImageSide = 4096
  static let jpegQuality: CGFloat = 0.85
  static let thumbSide = 240

  /// This share's folder (removed by `cleanUp`).
  static let folder: URL = FileManager.default.temporaryDirectory
    .appendingPathComponent("k2-share-" + UUID().uuidString, isDirectory: true)

  static func cleanUp() {
    try? FileManager.default.removeItem(at: folder)
  }

  private enum Piece {
    case text(String)
    case link(URL)
    case file(SharedFile)
    case problem(String)
  }

  /// Read every attachment, in order. `done` runs on the main queue.
  static func load(_ items: [NSExtensionItem], done: @escaping (SharedPayload) -> Void) {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let providers = items.flatMap { $0.attachments ?? [] }
    var pieces = [Piece?](repeating: nil, count: providers.count)
    let lock = NSLock()
    let group = DispatchGroup()
    for (i, provider) in providers.enumerated() {
      group.enter()
      loadOne(provider, index: i) { piece in
        lock.lock()
        pieces[i] = piece
        lock.unlock()
        group.leave()
      }
    }
    // A plain text item on the extension item itself (some apps send only that).
    let contentTexts = items.compactMap { $0.attributedContentText?.string }
    group.notify(queue: .main) {
      var out = SharedPayload()
      for piece in pieces.compactMap({ $0 }) {
        switch piece {
        case .text(let t): out.texts.append(t)
        case .link(let u): out.links.append(u)
        case .file(let f):
          if f.isImage && out.images.count >= maxImages {
            out.problems.append("Only \(maxImages) photos can be shared at once.")
          } else if !f.isImage && out.otherFiles.count >= maxFiles {
            out.problems.append("Only \(maxFiles) files can be shared at once.")
          } else {
            out.files.append(f)
          }
        case .problem(let p): out.problems.append(p)
        }
      }
      if out.texts.isEmpty && out.links.isEmpty && out.files.isEmpty {
        out.texts = contentTexts.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      }
      out.problems = Array(NSOrderedSet(array: out.problems)) as? [String] ?? out.problems
      done(out)
    }
  }

  private static func loadOne(_ p: NSItemProvider, index: Int, done: @escaping (Piece?) -> Void) {
    let has = { (t: UTType) in p.hasItemConformingToTypeIdentifier(t.identifier) }
    if has(.url) && !has(.fileURL) {
      p.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
        if let u = item as? URL, !u.isFileURL { return done(.link(u)) }
        if let d = item as? Data, let u = URL(dataRepresentation: d, relativeTo: nil), !u.isFileURL {
          return done(.link(u))
        }
        if let s = item as? String, let u = URL(string: s), u.scheme != nil { return done(.link(u)) }
        done(nil)
      }
      return
    }
    if has(.image) {
      loadImage(p, index: index, done: done)
      return
    }
    if has(.plainText) && !has(.fileURL) {
      p.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
        if let s = item as? String { return done(.text(s)) }
        if let a = item as? NSAttributedString { return done(.text(a.string)) }
        if let d = item as? Data, let s = String(data: d, encoding: .utf8) { return done(.text(s)) }
        done(nil)
      }
      return
    }
    loadFile(p, index: index, done: done)
  }

  // ── Images ───────────────────────────────────────────────────────────

  private static func loadImage(_ p: NSItemProvider, index: Int, done: @escaping (Piece?) -> Void) {
    let base = baseName(p.suggestedName, fallback: "image-\(index + 1)")
    p.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
      if let url = url, let f = prepareImage(at: url, base: base) { return done(.file(f)) }
      // In-memory only (a screenshot, a copied image): through UIImage.
      p.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
        var data: Data?
        if let img = item as? UIImage { data = img.jpegData(compressionQuality: jpegQuality) }
        if let d = item as? Data { data = d }
        if let u = item as? URL { data = try? Data(contentsOf: u, options: .mappedIfSafe) }
        guard let d = data else { return done(.problem("A photo couldn't be read.")) }
        let tmp = folder.appendingPathComponent(UUID().uuidString)
        guard (try? d.write(to: tmp)) != nil, let f = prepareImage(at: tmp, base: base) else {
          return done(.problem("A photo couldn't be read."))
        }
        try? FileManager.default.removeItem(at: tmp)
        done(.file(f))
      }
    }
  }

  /// The image as it is sent: copied when it's small enough and a common
  /// format, else redrawn as JPEG (at most `maxImageSide`).
  static func prepareImage(at src: URL, base: String) -> SharedFile? {
    guard let source = CGImageSourceCreateWithURL(src as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
      CGImageSourceGetCount(source) > 0
    else { return nil }
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
    let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
    let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
    let type = (CGImageSourceGetType(source) as String?) ?? ""
    let common = [UTType.jpeg.identifier, UTType.png.identifier, UTType.gif.identifier].contains(type)
    let ext = UTType(type)?.preferredFilenameExtension ?? "jpg"
    let thumb = thumbnail(source)
    if common && max(w, h) <= maxImageSide && w > 0 {
      let dst = unique(base + "." + (ext == "jpeg" ? "jpg" : ext))
      do {
        try FileManager.default.copyItem(at: src, to: dst)
      } catch {
        return nil
      }
      return SharedFile(url: dst, name: dst.lastPathComponent, isImage: true, size: fileSize(dst), thumbnail: thumb)
    }
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: min(max(w, h) > 0 ? max(w, h) : maxImageSide, maxImageSide),
      kCGImageSourceShouldCacheImmediately: false,
    ]
    guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else { return nil }
    let dst = unique(base + ".jpg")
    guard let out = CGImageDestinationCreateWithURL(dst as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
      return nil
    }
    CGImageDestinationAddImage(out, cg, [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary)
    guard CGImageDestinationFinalize(out) else { return nil }
    return SharedFile(url: dst, name: dst.lastPathComponent, isImage: true, size: fileSize(dst), thumbnail: thumb)
  }

  static func thumbnail(_ source: CGImageSource) -> UIImage? {
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: thumbSide,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary).map { UIImage(cgImage: $0) }
  }

  // ── Files ────────────────────────────────────────────────────────────

  private static func loadFile(_ p: NSItemProvider, index: Int, done: @escaping (Piece?) -> Void) {
    let typeId = p.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .data) == true } ?? UTType.data.identifier
    p.loadFileRepresentation(forTypeIdentifier: typeId) { url, _ in
      guard let url = url else { return done(.problem("A file couldn't be read.")) }
      let size = fileSize(url)
      let given = p.suggestedName ?? url.deletingPathExtension().lastPathComponent
      var name = baseName(given, fallback: "file-\(index + 1)")
      let ext = url.pathExtension.isEmpty ? (UTType(typeId)?.preferredFilenameExtension ?? "") : url.pathExtension
      if !ext.isEmpty && !name.lowercased().hasSuffix("." + ext.lowercased()) { name += "." + ext }
      if size > maxBytes { return done(.problem("\(name) is larger than 50 MB.")) }
      let dst = unique(name)
      do {
        try FileManager.default.copyItem(at: url, to: dst)
      } catch {
        return done(.problem("\(name) couldn't be read."))
      }
      let isImage = UTType(typeId)?.conforms(to: .image) == true
      let thumb = isImage ? CGImageSourceCreateWithURL(dst as CFURL, nil).flatMap(thumbnail) : nil
      done(.file(SharedFile(url: dst, name: dst.lastPathComponent, isImage: isImage, size: fileSize(dst), thumbnail: thumb)))
    }
  }

  // ── Names ────────────────────────────────────────────────────────────

  /// A safe file name (no folders, no leading dot), without extension
  /// changes; `fallback` when nothing is left.
  static func baseName(_ name: String?, fallback: String) -> String {
    let bad = CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters).union(.newlines)
    let cleaned = (name ?? "").components(separatedBy: bad).joined(separator: "-")
      .trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".")))
    return cleaned.isEmpty ? fallback : String(cleaned.prefix(120))
  }

  /// A path in the folder that isn't taken yet (`name (2).ext`).
  static func unique(_ name: String) -> URL {
    let fm = FileManager.default
    var url = folder.appendingPathComponent(name)
    let stem = url.deletingPathExtension().lastPathComponent
    let ext = url.pathExtension
    var n = 2
    while fm.fileExists(atPath: url.path) {
      url = folder.appendingPathComponent(ext.isEmpty ? "\(stem) (\(n))" : "\(stem) (\(n)).\(ext)")
      n += 1
    }
    return url
  }

  static func fileSize(_ url: URL) -> Int64 {
    ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0
  }
}
