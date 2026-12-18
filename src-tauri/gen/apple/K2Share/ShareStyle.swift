// K2's dark palette (the Obsidian palette, src/theme/glass/obsidian.json)
// for the Share extension's native screens, and small shared views.

import UIKit

enum ShareStyle {
  static let bg = UIColor(hex: 0x0a0a0a)
  static let surface = UIColor(hex: 0x1c1c1e)
  static let elevated = UIColor(hex: 0x2c2c2e)
  static let border = UIColor(hex: 0x333333)
  static let text = UIColor.white
  static let secondary = UIColor(hex: 0xc7c7cc)
  static let muted = UIColor(hex: 0xa1a1a6)
  static let accent = UIColor(hex: 0x0a84ff)
  static let error = UIColor(hex: 0xff6961)
  static let warn = UIColor(hex: 0xffc35c)

  static func body(_ size: CGFloat = 17, _ weight: UIFont.Weight = .regular) -> UIFont {
    UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: size, weight: weight))
  }

  /// The navigation bar in the palette.
  static func apply(to bar: UINavigationBar) {
    let a = UINavigationBarAppearance()
    a.configureWithOpaqueBackground()
    a.backgroundColor = surface
    a.shadowColor = border
    a.titleTextAttributes = [.foregroundColor: text]
    a.largeTitleTextAttributes = [.foregroundColor: text]
    bar.standardAppearance = a
    bar.scrollEdgeAppearance = a
    bar.compactAppearance = a
    bar.tintColor = accent
    bar.barStyle = .black
  }
}

extension UIColor {
  convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
      blue: CGFloat(hex & 0xff) / 255, alpha: 1)
  }
}

/// A round picture: the conversation's cached avatar or its initials.
final class AvatarView: UIImageView {
  private static let cache = NSCache<NSString, UIImage>()

  init(side: CGFloat) {
    super.init(frame: CGRect(x: 0, y: 0, width: side, height: side))
    contentMode = .scaleAspectFill
    clipsToBounds = true
    layer.cornerRadius = side / 2
    backgroundColor = ShareStyle.elevated
    translatesAutoresizingMaskIntoConstraints = false
    widthAnchor.constraint(equalToConstant: side).isActive = true
    heightAnchor.constraint(equalToConstant: side).isActive = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /// The conversation shown now (a reused row may change before its
  /// picture is read).
  private var showing: String?

  func show(_ c: K2ShareTargets.Conversation) {
    showing = c.id
    // Keyed by how it looks, not only who it is: the extension may stay
    // alive across shares while the app renames a conversation or caches
    // a new picture under the same key (a new rev).
    image = nil
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let rev = c.avatarKey == nil ? "" : (K2ShareTargets.readAvatarIndex()?.rev(c.avatarKey) ?? "")
      let key =
        [c.id, c.title, c.avatarKey ?? "", rev, c.color ?? "", c.initials ?? ""].joined(separator: "\n") as NSString
      let img: UIImage
      if let hit = Self.cache.object(forKey: key) {
        img = hit
      } else {
        guard let data = K2ShareTargets.picture(c, side: 96), let made = UIImage(data: data) else { return }
        Self.cache.setObject(made, forKey: key)
        img = made
      }
      DispatchQueue.main.async {
        guard let self = self, self.showing == c.id else { return }
        self.image = img
      }
    }
  }
}

extension K2ShareTargets.Kind {
  /// The row's second line.
  var label: String {
    switch self {
    case .agent: return "Agent"
    case .dm: return "Direct message"
    case .channel: return "Channel"
    }
  }
}

extension K2ShareTargets.Conversation {
  /// The name as the list shows it (a channel with its `#`).
  var displayTitle: String { kind == .channel ? "#" + title : title }
}
