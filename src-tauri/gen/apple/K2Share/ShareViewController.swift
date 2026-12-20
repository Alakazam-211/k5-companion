// K2's Share extension: K2 in iOS's share sheet, and K2's recent agents,
// people (DMs) and channels in the sheet's suggestions row.
//
// Picked from the suggestions row, the sheet opens on that conversation
// (`extensionContext.intent` is the INSendMessageIntent the app or the
// notification extension donated; its `conversationIdentifier` is the
// shared id, K2ShareTargets). A suggestion iOS still shows for a
// conversation that is gone (the app found it gone: an agent renamed or
// removed, a channel left), for a server this phone isn't signed in to, or
// with an id from an older version opens the list instead, saying so. Picked as K2, the person first chooses a
// conversation from the app's snapshot, grouped by server and searchable.
// Then: the target, an optional note, a preview of what's shared, Send.
// It sends from here (ShareSender.swift) without opening the app; a
// failure keeps the draft and says why.
//
// Native UIKit, K2's dark palette (ShareStyle.swift). No webview.

import Intents
import UIKit

final class ShareViewController: UIViewController {
  private let nav = UINavigationController()
  private var snapshot: K2ShareTargets.Snapshot?
  private var payload: SharedPayload?

  override func viewDidLoad() {
    super.viewDidLoad()
    overrideUserInterfaceStyle = .dark
    view.backgroundColor = ShareStyle.bg
    ShareStyle.apply(to: nav.navigationBar)
    nav.navigationBar.prefersLargeTitles = false
    addChild(nav)
    nav.view.frame = view.bounds
    nav.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(nav.view)
    nav.didMove(toParent: self)

    let loading = MessageViewController(title: "K5", message: "Getting ready…", spinner: true)
    loading.onClose = { [weak self] in self?.cancel() }
    nav.setViewControllers([loading], animated: false)

    snapshot = K2ShareTargets.readSnapshot()
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    ShareItems.load(items) { [weak self] payload in
      self?.payload = payload
      self?.route()
    }
  }

  /// The first screen once the items are read.
  private func route() {
    guard let payload = payload else { return }
    guard let snap = snapshot, !snap.servers.isEmpty else {
      let empty = MessageViewController(
        title: "K5",
        message: "Open K5 and sign in first. Your agents, people and channels show up here after that.",
        spinner: false)
      empty.onClose = { [weak self] in self?.cancel() }
      nav.setViewControllers([empty], animated: false)
      return
    }
    let picker = PickerViewController(snapshot: snap, notice: staleSuggestion(snap))
    picker.onClose = { [weak self] in self?.cancel() }
    picker.onPick = { [weak self] c in self?.compose(c, payload: payload) }
    if let picked = preselected(snap) {
      let compose = makeCompose(picked, payload: payload)
      nav.setViewControllers([picker, compose], animated: false)
    } else {
      nav.setViewControllers([picker], animated: false)
    }
  }

  /// The conversation the suggestions row named, if it's one we know.
  private func preselected(_ snap: K2ShareTargets.Snapshot) -> K2ShareTargets.Conversation? {
    guard let intent = extensionContext?.intent as? INSendMessageIntent,
      let id = intent.conversationIdentifier, let parsed = K2ShareTargets.parse(id),
      snap.server(parsed.server) != nil
    else { return nil }
    if let hit = snap.conversation(id) { return hit }
    // Found gone by the app: never sent to (`staleSuggestion` says why).
    if K2ShareTargets.conversationGone(id) { return nil }
    // A suggestion older than the snapshot's list: enough to send to.
    let title = Self.suggestionName(intent, kind: parsed.kind, key: parsed.key)
    return K2ShareTargets.Conversation(
      id: id, kind: parsed.kind, server: parsed.server, title: title, avatarKey: nil, color: nil,
      initials: K2ShareTargets.initials(title), lastAt: nil,
      addr: parsed.kind == .agent ? parsed.key : nil, workspace: nil, uploadDir: nil,
      conv: parsed.kind == .agent ? nil : parsed.key, ext: nil)
  }

  /// The name a suggestion showed (a channel without its `#`).
  private static func suggestionName(_ intent: INSendMessageIntent, kind: K2ShareTargets.Kind?, key: String) -> String {
    let name =
      intent.speakableGroupName?.spokenPhrase ?? intent.recipients?.first?.displayName
      ?? intent.sender?.displayName ?? key
    return kind == .channel && name.hasPrefix("#") ? String(name.dropFirst()) : name
  }

  /// Why the suggestion picked can't be sent to, said over the list (nil:
  /// none was picked, or it can be).
  private func staleSuggestion(_ snap: K2ShareTargets.Snapshot) -> String? {
    guard let intent = extensionContext?.intent as? INSendMessageIntent, let id = intent.conversationIdentifier,
      !id.isEmpty
    else { return nil }
    return Self.staleNotice(
      id: id, name: { kind, key in Self.suggestionName(intent, kind: kind, key: key) }, snapshot: snap,
      gone: K2ShareTargets.conversationGone)
  }

  /// `staleSuggestion`'s words (pure apart from `gone`).
  static func staleNotice(
    id: String, name: (K2ShareTargets.Kind?, String) -> String, snapshot snap: K2ShareTargets.Snapshot,
    gone: (String) -> Bool
  ) -> String? {
    let pick = "Choose where to send this."
    guard let parsed = K2ShareTargets.parse(id) else {
      return "That suggestion is from an older version of K5 and can't be sent to. \(pick)"
    }
    guard let server = snap.server(parsed.server) else {
      return "You're not signed in to the server that suggestion is for. \(pick) Or open K5 to sign in."
    }
    guard snap.conversation(id) == nil, gone(id) else { return nil }
    let who = name(parsed.kind, parsed.key)
    switch parsed.kind {
    case .agent:
      return "\(who) isn't on \(server.label) anymore: it was renamed or removed. \(pick)"
    case .dm:
      return "Your chat with \(who) on \(server.label) is gone. \(pick)"
    case .channel:
      return "#\(who) is gone from \(server.label): you left it, or it was removed. \(pick)"
    }
  }

  private func makeCompose(_ c: K2ShareTargets.Conversation, payload: SharedPayload) -> ComposeViewController {
    let server = snapshot?.server(c.server)
    let vc = ComposeViewController(conversation: c, server: server, payload: payload)
    vc.note = draftNote
    vc.onNote = { [weak self] text in self?.draftNote = text }
    vc.onClose = { [weak self] in self?.cancel() }
    vc.onSent = { [weak self] in self?.finish() }
    return vc
  }

  /// The note typed so far: "Change" keeps it for the next target.
  private var draftNote = ""

  private func compose(_ c: K2ShareTargets.Conversation, payload: SharedPayload) {
    let picker = nav.viewControllers.first { $0 is PickerViewController }
    var stack: [UIViewController] = picker.map { [$0] } ?? []
    stack.append(makeCompose(c, payload: payload))
    nav.setViewControllers(stack, animated: true)
  }

  private func cancel() {
    view.endEditing(true)
    ShareItems.cleanUp()
    extensionContext?.cancelRequest(
      withError: NSError(domain: "com.alakazamlabs.k2so.companion.Share", code: NSUserCancelledError))
  }

  private func finish() {
    view.endEditing(true)
    ShareItems.cleanUp()
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }
}

// ── A message screen (getting ready, nothing to share to) ─────────────

final class MessageViewController: UIViewController {
  var onClose: (() -> Void)?
  private let message: String
  private let spinner: Bool

  init(title: String, message: String, spinner: Bool) {
    self.message = message
    self.spinner = spinner
    super.init(nibName: nil, bundle: nil)
    self.title = title
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = ShareStyle.bg
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.onClose?() })
    let label = UILabel()
    label.text = message
    label.numberOfLines = 0
    label.textAlignment = .center
    label.textColor = ShareStyle.secondary
    label.font = ShareStyle.body()
    label.adjustsFontForContentSizeCategory = true
    let stack = UIStackView(arrangedSubviews: [label])
    stack.axis = .vertical
    stack.spacing = 16
    stack.alignment = .center
    if spinner {
      let s = UIActivityIndicatorView(style: .medium)
      s.color = ShareStyle.muted
      s.startAnimating()
      stack.insertArrangedSubview(s, at: 0)
    }
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
      stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor, constant: -12),
    ])
  }
}

// ── Pick a conversation ───────────────────────────────────────────────

final class PickerViewController: UITableViewController, UISearchResultsUpdating {
  var onClose: (() -> Void)?
  var onPick: ((K2ShareTargets.Conversation) -> Void)?
  private let snapshot: K2ShareTargets.Snapshot
  /// Why the suggestion picked opened the list (`staleSuggestion`).
  private let notice: String?
  private var sections: [(server: K2ShareTargets.Server, rows: [K2ShareTargets.Conversation])] = []
  private let search = UISearchController(searchResultsController: nil)

  init(snapshot: K2ShareTargets.Snapshot, notice: String? = nil) {
    self.snapshot = snapshot
    self.notice = notice
    super.init(style: .insetGrouped)
    title = "Send to"
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func viewDidLoad() {
    super.viewDidLoad()
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.onClose?() })
    navigationItem.backButtonTitle = "Back"
    tableView.backgroundColor = ShareStyle.bg
    tableView.separatorColor = ShareStyle.border
    tableView.keyboardDismissMode = .onDrag
    tableView.register(ConversationCell.self, forCellReuseIdentifier: ConversationCell.id)
    search.searchResultsUpdater = self
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search agents, people and channels"
    search.searchBar.searchTextField.textColor = ShareStyle.text
    navigationItem.searchController = search
    navigationItem.hidesSearchBarWhenScrolling = false
    definesPresentationContext = true
    if let notice = notice { tableView.tableHeaderView = noticeHeader(notice) }
    rebuild(filter: "")
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if let notice = notice { UIAccessibility.post(notification: .announcement, argument: notice) }
  }

  // The notice above the list, sized to its words.
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    guard let header = tableView.tableHeaderView else { return }
    let width = tableView.bounds.width
    let height = header.systemLayoutSizeFitting(
      CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel
    ).height
    if header.frame.width != width || header.frame.height != height {
      header.frame = CGRect(x: 0, y: 0, width: width, height: height)
      tableView.tableHeaderView = header
    }
  }

  private func noticeHeader(_ text: String) -> UIView {
    let box = UIView()
    let label = UILabel()
    label.text = text
    label.numberOfLines = 0
    label.font = ShareStyle.body(15)
    label.textColor = ShareStyle.warn
    label.adjustsFontForContentSizeCategory = true
    label.translatesAutoresizingMaskIntoConstraints = false
    box.addSubview(label)
    NSLayoutConstraint.activate([
      label.topAnchor.constraint(equalTo: box.topAnchor, constant: 12),
      label.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -4),
      label.leadingAnchor.constraint(equalTo: box.layoutMarginsGuide.leadingAnchor, constant: 4),
      label.trailingAnchor.constraint(equalTo: box.layoutMarginsGuide.trailingAnchor, constant: -4),
    ])
    return box
  }

  func updateSearchResults(for searchController: UISearchController) {
    rebuild(filter: searchController.searchBar.text ?? "")
  }

  /// Grouped by server, the server with the newest conversation first;
  /// newest first inside each.
  private func rebuild(filter: String) {
    let q = filter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let known = Dictionary(uniqueKeysWithValues: snapshot.servers.map { ($0.id, $0) })
    var order: [String] = []
    var rows: [String: [K2ShareTargets.Conversation]] = [:]
    let sorted = snapshot.conversations.enumerated().sorted { a, b in
      let x = a.element.lastAt ?? -1
      let y = b.element.lastAt ?? -1
      return x != y ? x > y : a.offset < b.offset
    }.map { $0.element }
    for c in sorted where known[c.server] != nil {
      if !q.isEmpty && !c.displayTitle.lowercased().contains(q) { continue }
      if rows[c.server] == nil { order.append(c.server) }
      rows[c.server, default: []].append(c)
    }
    sections = order.compactMap { id in known[id].map { ($0, rows[id] ?? []) } }
    tableView.backgroundView = sections.isEmpty ? emptyLabel(q.isEmpty) : nil
    tableView.reloadData()
  }

  private func emptyLabel(_ noSearch: Bool) -> UIView {
    let l = UILabel()
    l.text =
      noSearch
      ? "Nothing to send to yet. Open K5 and open a chat; it shows up here after that."
      : "No match."
    l.numberOfLines = 0
    l.textAlignment = .center
    l.textColor = ShareStyle.muted
    l.font = ShareStyle.body(15)
    return l
  }

  override func numberOfSections(in tableView: UITableView) -> Int { sections.count }

  override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
    sections.count > 1 || snapshot.servers.count > 1 ? sections[section].server.label : nil
  }

  override func tableView(_ tableView: UITableView, willDisplayHeaderView view: UIView, forSection section: Int) {
    (view as? UITableViewHeaderFooterView)?.textLabel?.textColor = ShareStyle.muted
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    sections[section].rows.count
  }

  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: ConversationCell.id, for: indexPath)
    if let c = cell as? ConversationCell { c.show(sections[indexPath.section].rows[indexPath.row]) }
    return cell
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    search.searchBar.resignFirstResponder()
    onPick?(sections[indexPath.section].rows[indexPath.row])
  }
}

final class ConversationCell: UITableViewCell {
  static let id = "conversation"
  private let avatar = AvatarView(side: 40)
  private let name = UILabel()
  private let kind = UILabel()

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = ShareStyle.surface
    let selected = UIView()
    selected.backgroundColor = ShareStyle.elevated
    selectedBackgroundView = selected
    name.font = ShareStyle.body(17, .medium)
    name.textColor = ShareStyle.text
    name.adjustsFontForContentSizeCategory = true
    kind.font = ShareStyle.body(13)
    kind.textColor = ShareStyle.muted
    kind.adjustsFontForContentSizeCategory = true
    let text = UIStackView(arrangedSubviews: [name, kind])
    text.axis = .vertical
    text.spacing = 2
    let row = UIStackView(arrangedSubviews: [avatar, text])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 12
    row.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: contentView.layoutMarginsGuide.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: contentView.layoutMarginsGuide.trailingAnchor),
      row.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 8),
      row.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -8),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func show(_ c: K2ShareTargets.Conversation) {
    name.text = c.displayTitle
    kind.text = c.kind.label
    avatar.show(c)
    accessibilityLabel = "\(c.displayTitle), \(c.kind.label)"
  }
}

// ── Compose and send ──────────────────────────────────────────────────

final class ComposeViewController: UIViewController, UITextViewDelegate {
  var onClose: (() -> Void)?
  var onSent: (() -> Void)?
  var onNote: ((String) -> Void)?
  /// The note typed so far (kept when the target changes).
  var note: String {
    get { noteView.text ?? "" }
    set { noteView.text = newValue }
  }

  private let conversation: K2ShareTargets.Conversation
  private let server: K2ShareTargets.Server?
  private let payload: SharedPayload
  private var job: ShareSendJob?
  private var sending = false

  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private let noteView = UITextView()
  private let placeholder = UILabel()
  private let notice = UILabel()
  private let errorLine = UILabel()
  private let progressBar = UIProgressView(progressViewStyle: .default)
  private let progressLine = UILabel()
  private let progressBox = UIStackView()
  private var sendButton: UIBarButtonItem!

  init(conversation: K2ShareTargets.Conversation, server: K2ShareTargets.Server?, payload: SharedPayload) {
    self.conversation = conversation
    self.server = server
    self.payload = payload
    super.init(nibName: nil, bundle: nil)
    title = "Share"
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  // What this send can carry, and what it can't.
  private struct Plan {
    var text: String
    var files: [SharedFile]
    var notice: String?
    var canSend: Bool
    var buttonTitle: String
  }

  private func plan() -> Plan {
    let text = ShareText.message(note: note, shared: payload.sharedText)
    let hasText = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    var files = payload.files
    var notes: [String] = payload.problems
    let dropping = !files.isEmpty
    switch conversation.kind {
    case .agent where server?.isVoiceChat == true:
      if dropping {
        notes.append(
          "This server only takes text from your login. Photos and files can't be sent here"
            + (hasText ? "; the text and links can." : "."))
        files = []
      }
      if text.unicodeScalars.count > ShareSendJob.sharedTextMax {
        notes.append("Messages here can be at most \(ShareSendJob.sharedTextMax) characters. Shorten this one to send it.")
        return Plan(text: text, files: [], notice: notes.joined(separator: "\n"), canSend: false, buttonTitle: "Send")
      }
    case .agent:
      if dropping && (conversation.workspace ?? "").isEmpty {
        notes.append(
          "Files can't go to this agent from here"
            + (hasText ? ". You can send the text and links only, or open K5 to attach them." : ". Open K5 to attach them."))
        files = []
      } else {
        return Plan(
          text: text, files: files, notice: notes.isEmpty ? nil : notes.joined(separator: "\n"),
          canSend: hasText || !files.isEmpty, buttonTitle: "Send")
      }
    case .dm, .channel:
      if dropping && conversation.filesAllowed == false {
        notes.append(
          "You can't send files in this conversation."
            + (hasText ? " You can send the text and links only." : ""))
        files = []
      } else if dropping && server?.homeChatFiles == true {
        // This server takes files in DMs and channels: they go with the
        // words, at most ten on one message.
        if files.count > ShareSendJob.homeChatFilesMax {
          notes.append("Up to \(ShareSendJob.homeChatFilesMax) photos and files can go on one message; the first \(ShareSendJob.homeChatFilesMax) will be sent.")
          files = Array(files.prefix(ShareSendJob.homeChatFilesMax))
        }
        return Plan(
          text: text, files: files, notice: notes.isEmpty ? nil : notes.joined(separator: "\n"),
          canSend: hasText || !files.isEmpty, buttonTitle: "Send")
      } else if dropping {
        notes.append(
          "Photos and files can't go to DMs and channels on this server yet."
            + (hasText ? " You can send the text and links only, or pick an agent to send the files." : " Pick an agent to send them."))
        files = []
      }
    }
    return Plan(
      text: text, files: files, notice: notes.isEmpty ? nil : notes.joined(separator: "\n"), canSend: hasText,
      buttonTitle: dropping && hasText ? "Send text only" : "Send")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = ShareStyle.bg
    navigationItem.rightBarButtonItem = nil
    if navigationController?.viewControllers.first === self {
      navigationItem.leftBarButtonItem = UIBarButtonItem(
        systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.onClose?() })
    }
    sendButton = UIBarButtonItem(
      title: "Send", primaryAction: UIAction { [weak self] _ in self?.send() })
    sendButton.style = .done
    navigationItem.rightBarButtonItem = sendButton

    scroll.alwaysBounceVertical = true
    scroll.keyboardDismissMode = .interactive
    scroll.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scroll)
    stack.axis = .vertical
    stack.spacing = 14
    stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
    ])

    stack.addArrangedSubview(targetRow())
    stack.addArrangedSubview(noteBox())
    if let preview = sharedPreview() { stack.addArrangedSubview(preview) }

    for (label, color) in [(notice, ShareStyle.warn), (errorLine, ShareStyle.error)] {
      label.numberOfLines = 0
      label.font = ShareStyle.body(15)
      label.textColor = color
      label.adjustsFontForContentSizeCategory = true
      label.isHidden = true
      stack.addArrangedSubview(label)
    }
    progressBar.progressTintColor = ShareStyle.accent
    progressBar.trackTintColor = ShareStyle.elevated
    progressLine.font = ShareStyle.body(15)
    progressLine.textColor = ShareStyle.secondary
    progressLine.adjustsFontForContentSizeCategory = true
    progressBox.axis = .vertical
    progressBox.spacing = 6
    progressBox.addArrangedSubview(progressLine)
    progressBox.addArrangedSubview(progressBar)
    progressBox.isHidden = true
    stack.addArrangedSubview(progressBox)
    refresh()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if payload.sharedText.isEmpty && payload.files.isEmpty { noteView.becomeFirstResponder() }
  }

  // The target: picture, name, kind and server; tap to change.
  private func targetRow() -> UIView {
    let avatar = AvatarView(side: 44)
    avatar.show(conversation)
    let name = UILabel()
    name.text = conversation.displayTitle
    name.font = ShareStyle.body(17, .semibold)
    name.textColor = ShareStyle.text
    name.adjustsFontForContentSizeCategory = true
    let sub = UILabel()
    sub.text = [conversation.kind.label, server?.label].compactMap { $0 }.joined(separator: " · ")
    sub.font = ShareStyle.body(13)
    sub.textColor = ShareStyle.muted
    sub.adjustsFontForContentSizeCategory = true
    let text = UIStackView(arrangedSubviews: [name, sub])
    text.axis = .vertical
    text.spacing = 2
    let change = UIButton(type: .system)
    change.setTitle("Change", for: .normal)
    change.titleLabel?.font = ShareStyle.body(15, .medium)
    change.tintColor = ShareStyle.accent
    change.addAction(UIAction { [weak self] _ in self?.navigationController?.popViewController(animated: true) }, for: .touchUpInside)
    change.setContentHuggingPriority(.required, for: .horizontal)
    let row = UIStackView(arrangedSubviews: [avatar, text, change])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 12
    row.isLayoutMarginsRelativeArrangement = true
    row.layoutMargins = UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
    row.backgroundColor = ShareStyle.surface
    row.layer.cornerRadius = 12
    row.accessibilityElements = [name, change]
    return row
  }

  private func noteBox() -> UIView {
    noteView.font = ShareStyle.body()
    noteView.adjustsFontForContentSizeCategory = true
    noteView.textColor = ShareStyle.text
    noteView.backgroundColor = ShareStyle.surface
    noteView.tintColor = ShareStyle.accent
    noteView.layer.cornerRadius = 12
    noteView.textContainerInset = UIEdgeInsets(top: 12, left: 8, bottom: 12, right: 8)
    noteView.isScrollEnabled = false
    noteView.delegate = self
    noteView.accessibilityLabel = "Note"
    noteView.translatesAutoresizingMaskIntoConstraints = false
    noteView.heightAnchor.constraint(greaterThanOrEqualToConstant: 96).isActive = true
    placeholder.text = "Add a note (optional)"
    placeholder.font = ShareStyle.body()
    placeholder.textColor = ShareStyle.muted
    placeholder.translatesAutoresizingMaskIntoConstraints = false
    noteView.addSubview(placeholder)
    NSLayoutConstraint.activate([
      placeholder.topAnchor.constraint(equalTo: noteView.topAnchor, constant: 12),
      placeholder.leadingAnchor.constraint(equalTo: noteView.leadingAnchor, constant: 13),
    ])
    return noteView
  }

  /// What's shared: the words and links, the photos, the files.
  private func sharedPreview() -> UIView? {
    let box = UIStackView()
    box.axis = .vertical
    box.spacing = 10
    box.isLayoutMarginsRelativeArrangement = true
    box.layoutMargins = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
    box.backgroundColor = ShareStyle.surface
    box.layer.cornerRadius = 12
    let shared = payload.sharedText
    if !shared.isEmpty {
      let l = UILabel()
      l.text = shared
      l.numberOfLines = 8
      l.lineBreakMode = .byTruncatingTail
      l.font = ShareStyle.body(15)
      l.textColor = ShareStyle.secondary
      l.adjustsFontForContentSizeCategory = true
      box.addArrangedSubview(l)
    }
    let images = payload.images
    if !images.isEmpty {
      let strip = UIScrollView()
      strip.showsHorizontalScrollIndicator = false
      let row = UIStackView()
      row.axis = .horizontal
      row.spacing = 8
      row.translatesAutoresizingMaskIntoConstraints = false
      strip.addSubview(row)
      for f in images {
        let iv = UIImageView(image: f.thumbnail)
        iv.contentMode = .scaleAspectFill
        iv.clipsToBounds = true
        iv.layer.cornerRadius = 8
        iv.backgroundColor = ShareStyle.elevated
        iv.isAccessibilityElement = true
        iv.accessibilityLabel = "Photo \(f.name)"
        iv.translatesAutoresizingMaskIntoConstraints = false
        iv.widthAnchor.constraint(equalToConstant: 72).isActive = true
        iv.heightAnchor.constraint(equalToConstant: 72).isActive = true
        row.addArrangedSubview(iv)
      }
      NSLayoutConstraint.activate([
        row.topAnchor.constraint(equalTo: strip.contentLayoutGuide.topAnchor),
        row.bottomAnchor.constraint(equalTo: strip.contentLayoutGuide.bottomAnchor),
        row.leadingAnchor.constraint(equalTo: strip.contentLayoutGuide.leadingAnchor),
        row.trailingAnchor.constraint(equalTo: strip.contentLayoutGuide.trailingAnchor),
        strip.heightAnchor.constraint(equalTo: row.heightAnchor),
      ])
      box.addArrangedSubview(strip)
    }
    let sizes = ByteCountFormatter()
    sizes.countStyle = .file
    for f in payload.otherFiles {
      let icon = UIImageView(image: UIImage(systemName: "doc"))
      icon.tintColor = ShareStyle.muted
      icon.setContentHuggingPriority(.required, for: .horizontal)
      let l = UILabel()
      l.text = "\(f.name)  ·  \(sizes.string(fromByteCount: f.size))"
      l.lineBreakMode = .byTruncatingMiddle
      l.font = ShareStyle.body(15)
      l.textColor = ShareStyle.secondary
      l.adjustsFontForContentSizeCategory = true
      let row = UIStackView(arrangedSubviews: [icon, l])
      row.spacing = 8
      row.alignment = .center
      box.addArrangedSubview(row)
    }
    return box.arrangedSubviews.isEmpty ? nil : box
  }

  func textViewDidChange(_ textView: UITextView) {
    onNote?(note)
    refresh()
  }

  private func refresh() {
    placeholder.isHidden = !(noteView.text ?? "").isEmpty
    let p = plan()
    notice.text = p.notice
    notice.isHidden = p.notice == nil
    sendButton.title = p.buttonTitle
    sendButton.isEnabled = p.canSend && !sending && server != nil
    if server == nil {
      notice.text = "This server isn't saved in K5 any more."
      notice.isHidden = false
    }
  }

  private func setProgress(_ line: String, _ fraction: Double?) {
    progressBox.isHidden = false
    progressLine.text = line
    progressBar.isHidden = fraction == nil
    if let f = fraction { progressBar.setProgress(Float(f), animated: true) }
  }

  private var closed = false

  /// After a send: close the sheet, once.
  private func closeOnce() {
    guard !closed else { return }
    closed = true
    onSent?()
  }

  private func send() {
    guard !sending, let server = server else { return }
    let p = plan()
    guard p.canSend else { return }
    view.endEditing(true)
    sending = true
    errorLine.isHidden = true
    noteView.isEditable = false
    refresh()
    setProgress("Sending…", nil)
    if job == nil { job = ShareSendJob(conversation: conversation, server: server) }
    let job = self.job!
    let target = K2ShareDonations.Target(
      id: conversation.id, title: conversation.title, avatarKey: conversation.avatarKey, color: conversation.color,
      initials: conversation.initials, ext: conversation.ext)
    Task { @MainActor in
      do {
        try await job.send(text: p.text, files: p.files) { [weak self] line, fraction in
          self?.setProgress(line, fraction)
        }
        self.setProgress("Sent", 1)
        // The suggestions row learns this conversation (done or not, close).
        K2ShareDonations.donateOutgoing(target) { _ in
          DispatchQueue.main.async { [weak self] in self?.closeOnce() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.closeOnce() }
      } catch {
        self.sending = false
        self.progressBox.isHidden = true
        self.noteView.isEditable = true
        self.errorLine.text = (error as? ShareFailure)?.message ?? "Couldn't send. Try again."
        self.errorLine.isHidden = false
        self.refresh()
        UIAccessibility.post(notification: .announcement, argument: self.errorLine.text)
      }
    }
  }
}
