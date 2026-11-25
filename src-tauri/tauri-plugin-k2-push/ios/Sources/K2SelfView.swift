// The native self-view: your own camera on the call screen's tile, drawn
// over the webview instead of the webview's WebCodecs path (encode, bridge,
// decode: several frames late). Two paths, in one rounded box:
//
// 1. The camera's own preview (zero hops): when Sew opens a camera source
//    with a preview, Rust makes an AVCaptureVideoPreviewLayer on the
//    camera's AVCaptureSession on the main thread and hands it here
//    (`k2_self_view_preview_layer`, +1, one per source `generation`). The
//    system draws it straight from the camera, as the Camera app does. It
//    sits in the box as a sibling above the display view (never inside it:
//    it mirrors a front camera itself, so it must not get the display
//    view's mirror flip), aspect fill, at the box's bounds. Kessel applies
//    no rotation: its connection is turned by Apple's RotationCoordinator
//    for the session's camera on iOS 17+ (read only, the session never
//    configured), else by the interface orientation. A newer generation
//    replaces an older layer; a Gone for any other generation is ignored;
//    `k2_self_view_preview_gone_all` (our sink closed: Sew sends no Gone
//    then) or the call ending removes it. For its first 15 frames the
//    display view stays up and draws under it (no blank flash before the
//    preview draws); then the display view hides and frames skip it.
//    One layer per source: attaching a layer reconfigures the camera's
//    session (a hitch the far end sees), so when our sink closes the layer
//    leaves the tree but is kept (`cachedPreview`, with its generation; its
//    rotation torn down). The next sink's Ready for the same generation
//    puts it back (`k2_self_view_preview_reuse`, as a new layer would go
//    in: a new rotation, a new grace) instead of Rust making another. The
//    kept layer goes (ARC) when another generation's layer goes in, its
//    own Gone comes, or the call ends.
// 2. Frames (the fallback, about one frame behind): the display view's
//    AVSampleBufferDisplayLayer, below. When the preview goes, the display
//    view shows again and the next frame draws.
//
// Frames: Sew's `local:camera` native sink (voice/self_view.rs) hands each
// camera frame's own CVPixelBuffer (NV12, from the camera's pool) to
// `k2_self_view_frame`, on the sink's thread. The buffer is borrowed for the
// call: binding it here takes ARC's retain (CFRetain), which the sample
// buffer and the layer keep while they need it and release after (CFRelease).
// No copy. The frame goes to the layer on `queue` synchronously, so at most
// the layer's own one or two buffers are held: a slow layer makes Sew's
// one-frame slot drop, never a queue here.
//
// Placement: the page keeps the tile's box and reports its rect in webview
// points (`callOp selfViewFrame {x, y, w, h, visible, radius}`) on layout,
// scroll, resize and orientation; this view follows it, above the webview,
// rounded like the kit's tile, aspect fill. `visible: false` (the tile went,
// the camera paused, something covers it) hides it. It hides in the
// background on its own and comes back on return if the page still has a
// rect, the preview layer with it (it lives in the box). Touches go through
// to the page.
//
// Mirror: the frames come upright and never mirrored; the front camera's are
// shown flipped (as a mirror). A change of camera (a flip) comes with a
// discontinuity: the layer is flushed and the next frame goes to it only
// after the view's mirror changed on the main thread, so no frame shows the
// wrong way round.

import AVFoundation
import CoreMedia
import K2VideoFrames
import UIKit
import os.log

private func selfViewLog(_ message: String) {
  os_log(
    "[K2SelfView] %{public}@", log: OSLog(subsystem: "com.alakazamlabs.k2so.companion", category: "k2selfview"),
    type: .default, message)
}

// ── Rust's entry points (k2-push `selfview`), on Sew's sink thread ─────

/// One camera frame's CVPixelBufferRef, borrowed for the call: the binding
/// below holds ARC's own retain until the layer is done with it.
@_cdecl("k2_self_view_frame")
public func k2SelfViewFrame(_ buffer: UnsafeMutableRawPointer?, _ mirror: Bool, _ discontinuity: Bool, _ pts90k: Int64) {
  guard let buffer = buffer else { return }
  let pixelBuffer = Unmanaged<CVPixelBuffer>.fromOpaque(buffer).takeUnretainedValue()
  K2SelfView.shared.enqueue(
    pixelBuffer, mirror: mirror, discontinuity: discontinuity, pts: CMTime(value: pts90k, timescale: 90_000))
}

/// Drop what the layer holds (`removeImage`: show nothing).
@_cdecl("k2_self_view_flush")
public func k2SelfViewFlush(_ removeImage: Bool) {
  K2SelfView.shared.flush(removeImage: removeImage)
}

/// The camera's preview layer for `generation`: an owned (+1)
/// AVCaptureVideoPreviewLayer from Rust, taken here (released exactly once,
/// by ARC, when it is replaced, gone or refused). Rust calls on the main
/// thread; another thread hops.
@_cdecl("k2_self_view_preview_layer")
public func k2SelfViewPreviewLayer(_ generation: UInt64, _ layer: UnsafeMutableRawPointer?) {
  guard let layer = layer else { return }
  let caLayer = Unmanaged<CALayer>.fromOpaque(layer).takeRetainedValue()
  K2SelfView.shared.showPreview(caLayer, generation: generation)
}

/// `generation`'s camera source went: its layer goes (any other generation:
/// ignored).
@_cdecl("k2_self_view_preview_gone")
public func k2SelfViewPreviewGone(_ generation: UInt64) {
  K2SelfView.shared.previewGone(generation)
}

/// Our sink closed: whatever preview layer is up leaves the tree, kept for
/// the same source's next sink (`k2_self_view_preview_reuse`).
@_cdecl("k2_self_view_preview_gone_all")
public func k2SelfViewPreviewGoneAll() {
  K2SelfView.shared.previewSinkClosed()
}

/// The layer kept for `generation` back in the tree, as a new one would go
/// in (true); false when none is kept for it (Rust makes one). Main thread
/// only: Rust calls it there, before it would make a layer. No ownership
/// crosses.
@_cdecl("k2_self_view_preview_reuse")
public func k2SelfViewPreviewReuse(_ generation: UInt64) -> Bool {
  K2SelfView.shared.reusePreview(generation)
}

/// The call ended: the self-view hides (callOp `end` / `report ended`).
func k2SelfViewCallEnded() {
  K2SelfView.shared.setTile(nil, radius: 0)
  K2SelfView.shared.previewGoneAll(why: "call ended")
}

/// The display view, flipped as a whole for the mirror. Its own layer is
/// the display layer.
private final class K2SelfDisplayView: UIView {
  override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
  var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }
}

/// The rounded, clipping box at the page's rect. Lays the display view out
/// by bounds and centre, so the mirror transform never fights the frame.
/// The camera's preview layer, when there is one, is the box layer's own
/// sublayer above the display view, at the box's bounds, unflipped.
private final class K2SelfBox: UIView {
  let display = K2SelfDisplayView()
  private(set) var preview: AVCaptureVideoPreviewLayer?
  /// The preview's rotation (K2SelfView owns it with the preview).
  private var rotation: K2PreviewRotation?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(display)
  }

  required init?(coder: NSCoder) { fatalError("not from a coder") }

  override func layoutSubviews() {
    super.layoutSubviews()
    display.bounds = CGRect(origin: .zero, size: bounds.size)
    display.center = CGPoint(x: bounds.midX, y: bounds.midY)
    layoutPreview()
  }

  /// `layer` in place of any older preview (nil: none). Above the display
  /// view: added last to the box's own layer, outside the flipped view.
  func setPreview(_ layer: AVCaptureVideoPreviewLayer?, rotation: K2PreviewRotation?) {
    self.rotation = rotation
    if preview !== layer {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      preview?.removeFromSuperlayer()
      preview = layer
      if let layer = layer {
        self.layer.addSublayer(layer)
      }
      CATransaction.commit()
    }
    layoutPreview()
  }

  /// The preview at the box's bounds (no implicit animation), turned.
  func layoutPreview() {
    guard let preview = preview else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    preview.frame = bounds
    CATransaction.commit()
    rotatePreview()
  }

  /// The preview's rotation brought up to date (the interface's
  /// orientation, where no rotation coordinator drives it).
  func rotatePreview() {
    rotation?.layout(orientation: window?.windowScene?.interfaceOrientation)
  }
}

/// One preview layer's rotation (main thread): kessel applies none and the
/// layer follows the app's interface, which may be landscape. Only the
/// layer's connection is turned; the session is read (its camera input),
/// never configured.
///
/// iOS 17+: Apple's AVCaptureDevice.RotationCoordinator for the session's
/// camera and this layer, its `videoRotationAngleForHorizonLevelPreview`
/// observed (and applied once at the start). No camera device or session:
/// the interface orientation by hand, as on iOS 15 and 16
/// (`videoOrientation`). Torn down with its preview (`invalidate`).
private final class K2PreviewRotation {
  private let preview: AVCaptureVideoPreviewLayer
  /// The RotationCoordinator (iOS 17+), nil when turned by hand.
  private var coordinator: AnyObject?
  private var observation: NSKeyValueObservation?
  /// The rotation last applied (degrees), to log once per change.
  private var lastAngle: CGFloat?

  init(preview: AVCaptureVideoPreviewLayer) {
    dispatchPrecondition(condition: .onQueue(.main))
    self.preview = preview
    if #available(iOS 17.0, *) { startCoordinator() }
  }

  deinit {
    observation?.invalidate()
  }

  /// The coordinator and its observation go (the preview was replaced or
  /// removed).
  func invalidate() {
    observation?.invalidate()
    observation = nil
    coordinator = nil
  }

  @available(iOS 17.0, *)
  private func startCoordinator() {
    // Read only: the session's camera input, never its configuration.
    let input = preview.session?.inputs.compactMap { $0 as? AVCaptureDeviceInput }.first
    guard let device = input?.device else {
      selfViewLog("preview rotation: no camera device, by the interface")
      return
    }
    let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: preview)
    self.coordinator = coordinator
    // `.initial`: applied once now (this is the main thread).
    observation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) {
      [weak self] coordinator, _ in
      let angle = coordinator.videoRotationAngleForHorizonLevelPreview
      if Thread.isMainThread {
        self?.applyCoordinated(angle)
      } else {
        DispatchQueue.main.async { self?.applyCoordinated(angle) }
      }
    }
  }

  @available(iOS 17.0, *)
  private func applyCoordinated(_ angle: CGFloat) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard coordinator != nil else { return }  // torn down meanwhile
    apply(angle, how: "coordinator")
  }

  /// On layout and placement: the coordinator's angle again (the layer's
  /// connection may have come since), else the interface orientation by
  /// hand.
  func layout(orientation: UIInterfaceOrientation?) {
    dispatchPrecondition(condition: .onQueue(.main))
    if #available(iOS 17.0, *), let coordinator = coordinator as? AVCaptureDevice.RotationCoordinator {
      apply(coordinator.videoRotationAngleForHorizonLevelPreview, how: "coordinator")
      return
    }
    let turn: (AVCaptureVideoOrientation, CGFloat)
    switch orientation ?? .portrait {
    case .landscapeRight: turn = (.landscapeRight, 0)
    case .landscapeLeft: turn = (.landscapeLeft, 180)
    case .portraitUpsideDown: turn = (.portraitUpsideDown, 270)
    default: turn = (.portrait, 90)
    }
    if #available(iOS 17.0, *) {
      apply(turn.1, how: "interface")
    } else {
      guard let connection = preview.connection, connection.isVideoOrientationSupported else { return }
      if connection.videoOrientation != turn.0 { connection.videoOrientation = turn.0 }
      logOnce(turn.1, "(orientation)")
    }
  }

  @available(iOS 17.0, *)
  private func apply(_ angle: CGFloat, how: String) {
    guard let connection = preview.connection else { return }
    guard connection.isVideoRotationAngleSupported(angle) else {
      logOnce(angle, "unsupported (\(how))")
      return
    }
    if connection.videoRotationAngle != angle { connection.videoRotationAngle = angle }
    logOnce(angle, "(\(how))")
  }

  private func logOnce(_ angle: CGFloat, _ note: String) {
    if lastAngle == angle { return }
    lastAngle = angle
    selfViewLog("preview rotation \(Int(angle)) \(note)")
  }
}

final class K2SelfView: NSObject {
  static let shared = K2SelfView()

  /// The app's webview: tile rects are in its points. Set by the plugin.
  weak var webView: UIView?

  // Main thread.
  private var box: K2SelfBox?
  /// The page's tile (`selfViewFrame`), nil while it isn't on screen.
  private var tile: (rect: CGRect, radius: CGFloat)?
  private var backgrounded = false
  private var mirroredOnMain = false
  private var observers: [NSObjectProtocol] = []
  /// The camera's preview layer and its source's generation, while one is
  /// up (kept here too, so a box made later gets it).
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private var previewGeneration: UInt64?
  /// The preview's rotation (its coordinator), torn down with it.
  private var previewRotation: K2PreviewRotation?
  /// The grace is over: the display view is hidden under the preview.
  private var previewCovering = false
  /// The layer our closed sink left, out of the tree and without a
  /// rotation, with its source's generation: the same source's next sink
  /// puts it back (`reusePreview`) rather than attach a new layer. Our only
  /// reference to it; dropping it is ARC's release.
  private var cachedPreview: (layer: AVCaptureVideoPreviewLayer, generation: UInt64)?

  /// Frames still drawn after a preview goes in, so the display view shows
  /// until the preview (above it) is drawing: no blank flash.
  private static let previewGraceFrames = 15

  // `queue`: every frame goes through it.
  private let queue = DispatchQueue(label: "k2.selfview", qos: .userInteractive)
  private var layer: AVSampleBufferDisplayLayer?
  /// The view is on screen: frames go to the layer only then.
  private var showing = false
  /// The mirror the view has (or is getting), as the queue last set it.
  private var mirrored = false
  /// The view's mirror is changing on the main thread: frames wait (drop)
  /// until it has, so none shows the wrong way round.
  private var mirroring = false
  /// The camera's preview layer is up and its grace is over: frames are
  /// taken but not shown (the display view is hidden under it).
  private var previewLive = false
  /// Frames left to draw under a new preview before `previewLive`, and that
  /// preview's generation.
  private var previewGrace = 0
  private var previewGraceGeneration: UInt64 = 0
  /// Frames shown and dropped, and taken while the preview was up, for the
  /// log when the tile hides.
  private var shown: UInt64 = 0
  private var dropped: UInt64 = 0
  private var bypassed: UInt64 = 0

  private override init() {
    super.init()
  }

  // ── Placement (main) ───────────────────────────────────────────────

  /// `selfViewFrame`: the page's tile at `rect` (webview points), or nil when
  /// it isn't on screen.
  @discardableResult
  func setTile(_ rect: CGRect?, radius: CGFloat) -> [String: Any] {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.setTile(rect, radius: radius) }
      return ["ok": true]
    }
    let was = tile != nil
    tile = rect.flatMap { $0.width > 0 && $0.height > 0 ? ($0, max(0, radius)) : nil }
    if tile != nil { prepare() }
    place()
    if was != (tile != nil) { selfViewLog("tile \(tile != nil ? "on" : "off")") }
    return state()
  }

  func state() -> [String: Any] {
    ["ok": true, "tile": tile != nil, "shown": box.map { !$0.isHidden } ?? false]
  }

  /// The box in the webview's window, hidden (once).
  private func prepare() {
    if box != nil { return }
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let windows = scenes.flatMap { $0.windows }
    guard let window = webView?.window ?? windows.first(where: { $0.isKeyWindow }) ?? windows.first else {
      selfViewLog("no window")
      return
    }
    let b = K2SelfBox(frame: .zero)
    b.isUserInteractionEnabled = false
    b.backgroundColor = .clear
    b.clipsToBounds = true
    b.isHidden = true
    b.display.isUserInteractionEnabled = false
    b.display.backgroundColor = .clear
    b.display.displayLayer.videoGravity = .resizeAspectFill
    b.display.transform = mirroredOnMain ? CGAffineTransform(scaleX: -1, y: 1) : .identity
    window.addSubview(b)
    box = b
    if let preview = previewLayer {
      // It came before the box could be made.
      b.setPreview(preview, rotation: previewRotation)
      b.display.isHidden = previewCovering
    }
    let layer = b.display.displayLayer
    queue.async { self.layer = layer }
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
        [weak self] _ in
        self?.backgrounded = true
        self?.place()
      },
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) {
        [weak self] _ in
        self?.backgrounded = false
        self?.place()
      },
    ]
  }

  /// Over the webview at the tile, or hidden.
  private func place() {
    guard let b = box, let window = b.superview else { return }
    if let t = tile, !backgrounded, let web = webView, web.window === window {
      b.frame = web.convert(t.rect, to: window)
      b.layer.cornerRadius = t.radius
      window.bringSubviewToFront(b)
      // The page reports its rect on orientation too: the preview turns
      // here even when the box's size stays.
      b.rotatePreview()
      if b.isHidden {
        b.isHidden = false
        queue.async { self.showing = true }
      }
    } else if !b.isHidden {
      b.isHidden = true
      queue.async {
        self.showing = false
        // No stale picture when it comes back: the next frame is fresh.
        if let layer = self.layer { Self.flush(layer, removeImage: true) }
        selfViewLog(
          "hidden after \(self.shown) frames, \(self.dropped) dropped, \(self.bypassed) under the preview")
      }
    }
  }

  // ── Frames (any thread) ────────────────────────────────────────────

  /// One camera frame. Runs on `queue` before returning, so the caller's
  /// borrow is all it needs; the retains it takes live in the sample.
  func enqueue(_ pixelBuffer: CVPixelBuffer, mirror: Bool, discontinuity: Bool, pts: CMTime) {
    queue.sync {
      guard let layer = layer, showing else { return }
      if previewLive {
        // The camera's own preview is drawing: the call is taken, the frame
        // not shown. A flip meanwhile is caught by the mirror check below
        // on the first frame after the preview goes.
        bypassed += 1
        return
      }
      if previewGrace > 0 {
        // A new preview is coming up above: this frame still draws under it.
        previewGrace -= 1
        if previewGrace == 0 { coverWithPreview(previewGraceGeneration) }
      }
      if mirroring {
        dropped += 1
        return
      }
      if discontinuity { Self.flush(layer, removeImage: false) }
      if mirror != mirrored {
        // A flip: the old picture goes, and this frame (and any after it)
        // waits for the view's new mirror (the main thread), so none shows
        // the wrong way round.
        mirrored = mirror
        mirroring = true
        Self.flush(layer, removeImage: true)
        DispatchQueue.main.async {
          self.setMirror(mirror)
          self.queue.async {
            self.mirroring = false
            self.push(pixelBuffer, pts: pts, on: layer)
          }
        }
        return
      }
      push(pixelBuffer, pts: pts, on: layer)
    }
  }

  /// A flush asked by Rust (a reset, the sink closed or the camera off).
  func flush(removeImage: Bool) {
    queue.sync {
      guard let layer = layer else { return }
      Self.flush(layer, removeImage: removeImage)
    }
  }

  private func setMirror(_ on: Bool) {
    dispatchPrecondition(condition: .onQueue(.main))
    mirroredOnMain = on
    box?.display.transform = on ? CGAffineTransform(scaleX: -1, y: 1) : .identity
  }

  // ── The camera's preview layer (main) ──────────────────────────────

  /// `generation`'s preview layer, replacing an older one; one older than
  /// the one up is refused (ARC releases it). A kept layer goes: this one
  /// is its source's layer now, or a newer source's.
  func showPreview(_ layer: CALayer, generation: UInt64) {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.showPreview(layer, generation: generation) }
      return
    }
    if let current = previewGeneration, generation < current {
      selfViewLog("preview \(generation) refused: \(current) is up")
      return
    }
    guard let preview = layer as? AVCaptureVideoPreviewLayer else {
      selfViewLog("preview \(generation) refused: not a capture preview layer")
      return
    }
    dropCachedPreview(why: "a new layer \(generation) went in")
    let replaced = previewGeneration
    install(preview, generation: generation)
    selfViewLog("preview in: \(generation)" + (replaced.map { ", replacing \($0)" } ?? ""))
  }

  /// The layer kept for `generation` back in the tree, exactly as
  /// `showPreview` puts a new one in (a new rotation, a new grace): true.
  /// False when none is kept for `generation`; one kept for another
  /// generation is another source's (a stopped session) and goes. Main
  /// thread only (Rust's main-thread closure, before it makes a layer).
  func reusePreview(_ generation: UInt64) -> Bool {
    dispatchPrecondition(condition: .onQueue(.main))
    guard let cached = cachedPreview else { return false }
    guard cached.generation == generation else {
      dropCachedPreview(why: "\(generation) wanted")
      return false
    }
    if let current = previewGeneration, generation < current {
      dropCachedPreview(why: "\(current) is up")
      return false
    }
    cachedPreview = nil
    let replaced = previewGeneration
    install(cached.layer, generation: generation)
    selfViewLog("preview in: \(generation) (kept layer)" + (replaced.map { ", replacing \($0)" } ?? ""))
    return true
  }

  /// `generation`'s source went: its layer goes, the frames show again; a
  /// layer kept for it goes too.
  func previewGone(_ generation: UInt64) {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.previewGone(generation) }
      return
    }
    if cachedPreview?.generation == generation {
      dropCachedPreview(why: "\(generation) gone")
    }
    guard previewGeneration == generation else {
      let up = previewGeneration.map { String($0) } ?? "none"
      selfViewLog("preview gone \(generation) ignored: \(up) is up")
      return
    }
    removePreview()
    selfViewLog("preview out: \(generation)")
  }

  /// Our sink closed: the layer up leaves the tree and the frames show
  /// again, but the layer is kept (without its rotation) for the same
  /// source's next sink. Nothing up: a layer already kept stays.
  func previewSinkClosed() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.previewSinkClosed() }
      return
    }
    guard let layer = previewLayer, let generation = previewGeneration else { return }
    removePreview()
    cachedPreview = (layer, generation)
    selfViewLog("preview out: \(generation) (sink closed), kept")
  }

  /// The call ended: whatever preview layer is up goes, and a kept one.
  func previewGoneAll(why: String) {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.previewGoneAll(why: why) }
      return
    }
    dropCachedPreview(why: why)
    guard let generation = previewGeneration else { return }
    removePreview()
    selfViewLog("preview out: \(generation) (\(why))")
  }

  /// `preview` up for `generation`: any older layer (and its rotation)
  /// replaced, a new rotation, a new grace.
  private func install(_ preview: AVCaptureVideoPreviewLayer, generation: UInt64) {
    dispatchPrecondition(condition: .onQueue(.main))
    previewRotation?.invalidate()
    preview.videoGravity = .resizeAspectFill
    previewLayer = preview
    previewGeneration = generation
    let rotation = K2PreviewRotation(preview: preview)
    previewRotation = rotation
    box?.setPreview(preview, rotation: rotation)
    startGrace(generation)
  }

  /// The kept layer, if any, goes (ARC releases it: it is in no tree and
  /// has no rotation).
  private func dropCachedPreview(why: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard let cached = cachedPreview else { return }
    cachedPreview = nil
    selfViewLog("kept preview \(cached.generation) dropped (\(why))")
  }

  private func removePreview() {
    dispatchPrecondition(condition: .onQueue(.main))
    previewRotation?.invalidate()
    previewRotation = nil
    previewLayer = nil
    previewGeneration = nil
    previewCovering = false
    box?.setPreview(nil, rotation: nil)
    // The frames again: the display view shows, the next frame draws (it
    // comes with a discontinuity anyway).
    box?.display.isHidden = false
    queue.async {
      self.previewLive = false
      self.previewGrace = 0
    }
  }

  /// A new preview (each generation its own grace): the display view stays
  /// up and frames keep drawing under it for `previewGraceFrames`, so the
  /// tile never goes blank before the preview draws.
  private func startGrace(_ generation: UInt64) {
    dispatchPrecondition(condition: .onQueue(.main))
    previewCovering = false
    box?.display.isHidden = false
    queue.async {
      self.previewLive = false
      self.previewGrace = Self.previewGraceFrames
      self.previewGraceGeneration = generation
    }
  }

  /// `queue`: the grace is over. Frames skip the display view from now; the
  /// main thread hides it if that preview is still up, then its picture
  /// goes (no stale image to come back to).
  private func coverWithPreview(_ generation: UInt64) {
    dispatchPrecondition(condition: .onQueue(queue))
    previewLive = true
    DispatchQueue.main.async {
      guard self.previewGeneration == generation else { return }
      self.previewCovering = true
      self.box?.display.isHidden = true
      selfViewLog("preview \(generation) covers the frames")
      self.queue.async {
        if self.previewLive, let layer = self.layer { Self.flush(layer, removeImage: true) }
      }
    }
  }

  // ── Frames (queue) ─────────────────────────────────────────────────

  private func push(_ pixelBuffer: CVPixelBuffer, pts: CMTime, on layer: AVSampleBufferDisplayLayer) {
    guard showing, layer === self.layer else { return }
    // A failed layer (or one the system interrupted) takes nothing until it
    // is flushed; each camera frame stands alone.
    if Self.failed(layer) || Self.needsFlush(layer) { Self.flush(layer, removeImage: false) }
    guard Self.ready(layer) else {
      dropped += 1
      return
    }
    do {
      Self.enqueue(try K2VideoFrames.sampleBuffer(pixelBuffer: pixelBuffer, pts: pts), on: layer)
      shown += 1
    } catch {
      dropped += 1
      selfViewLog("frame: \(error)")
    }
  }

  // ── The layer's renderer (iOS 17 moved it to `sampleBufferRenderer`) ──

  private static func enqueue(_ sample: CMSampleBuffer, on layer: AVSampleBufferDisplayLayer) {
    if #available(iOS 17.0, *) { layer.sampleBufferRenderer.enqueue(sample) } else { layer.enqueue(sample) }
  }

  private static func failed(_ layer: AVSampleBufferDisplayLayer) -> Bool {
    if #available(iOS 17.0, *) { return layer.sampleBufferRenderer.status == .failed }
    return layer.status == .failed
  }

  private static func needsFlush(_ layer: AVSampleBufferDisplayLayer) -> Bool {
    if #available(iOS 17.0, *) { return layer.sampleBufferRenderer.requiresFlushToResumeDecoding }
    if #available(iOS 14.0, *) { return layer.requiresFlushToResumeDecoding }
    return false
  }

  private static func ready(_ layer: AVSampleBufferDisplayLayer) -> Bool {
    if #available(iOS 17.0, *) { return layer.sampleBufferRenderer.isReadyForMoreMediaData }
    return layer.isReadyForMoreMediaData
  }

  private static func flush(_ layer: AVSampleBufferDisplayLayer, removeImage: Bool) {
    if #available(iOS 17.0, *) {
      layer.sampleBufferRenderer.flush(removingDisplayedImage: removeImage, completionHandler: nil)
    } else if removeImage {
      layer.flushAndRemoveImage()
    } else {
      layer.flush()
    }
  }
}
