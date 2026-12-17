/// Light, Dark or Auto on the native side (Settings → Themes).
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod appearance;

/// What the shell tells the page about the keyboard (tested on the host).
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod kb_ping;

/// The dismiss sampler's display-link guards, the keyboard's show/hide
/// order and the keyboard log's lines (tested on the host).
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod kb_link;

/// The interactive-dismiss sampler's decisions, platform-free (tested on
/// the host). Fed one reading per display frame while a pan that began
/// with the keyboard up is in progress: it says when to post a sample and
/// when to stop. A keyboard that does not move posts nothing.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub(crate) mod kb_sampler {
    /// Samples posted at the start of an excursion from rest.
    pub const EARLY_SAMPLES: u32 = 4;
    /// One more sample this long (ms) into the excursion.
    pub const LATE_SAMPLE_MS: f64 = 100.0;
    /// Pan over and the keyboard still this many frames: stop.
    pub const IDLE_STOP_FRAMES: u32 = 8;
    /// Smaller changes (px) are noise.
    pub const MOVE_EPS: f64 = 0.5;

    #[derive(Debug, Default, Clone, Copy, PartialEq)]
    pub struct Frame {
        pub sample: bool,
        pub stop: bool,
    }

    #[derive(Debug, Default)]
    pub struct Sampler {
        rest: Option<f64>,
        prev: Option<f64>,
        move_start_ms: Option<f64>,
        early_sent: u32,
        late_sent: bool,
        idle: u32,
    }

    impl Sampler {
        pub fn reset(&mut self) {
            *self = Self::default();
        }

        /// One frame: `overlap` = keyboard overlap now (None: unknown),
        /// `now_ms` since the run started, `pan_active` = finger down.
        pub fn frame(&mut self, overlap: Option<f64>, now_ms: f64, pan_active: bool) -> Frame {
            let mut out = Frame::default();
            match overlap {
                None => self.idle += 1,
                Some(cur) => {
                    let rest = *self.rest.get_or_insert(cur);
                    let still = self.prev.map_or(true, |p| (cur - p).abs() < MOVE_EPS);
                    self.prev = Some(cur);
                    if still {
                        self.idle += 1;
                    } else {
                        self.idle = 0;
                    }
                    if (cur - rest).abs() >= MOVE_EPS {
                        let start = *self.move_start_ms.get_or_insert(now_ms);
                        if self.early_sent < EARLY_SAMPLES {
                            self.early_sent += 1;
                            out.sample = true;
                        } else if !self.late_sent && now_ms - start >= LATE_SAMPLE_MS {
                            self.late_sent = true;
                            out.sample = true;
                        }
                    } else {
                        // Back at rest: the next excursion samples afresh.
                        self.move_start_ms = None;
                        self.early_sent = 0;
                        self.late_sent = false;
                    }
                }
            }
            if !pan_active && self.idle >= IDLE_STOP_FRAMES {
                out.stop = true;
            }
            out
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_static_keyboard_posts_nothing_and_stops_after_the_pan() {
            let mut s = Sampler::default();
            for i in 0..120 {
                let f = s.frame(Some(336.0), i as f64 * 16.7, true);
                assert!(!f.sample, "frame {i}");
                assert!(!f.stop, "frame {i}: pan still active");
            }
            let mut stopped = false;
            for i in 0..IDLE_STOP_FRAMES {
                let f = s.frame(Some(336.0), 2000.0 + i as f64 * 16.7, false);
                assert!(!f.sample);
                stopped |= f.stop;
            }
            assert!(stopped);
        }

        #[test]
        fn an_excursion_posts_the_early_frames_then_one_late_sample() {
            let mut s = Sampler::default();
            let mut posted = vec![];
            let mut t = 0.0;
            let mut k = 336.0;
            s.frame(Some(k), t, true); // rest
            for _ in 0..30 {
                t += 16.7;
                k -= 6.0; // the finger pulls it down
                if s.frame(Some(k), t, true).sample {
                    posted.push(t);
                }
            }
            assert_eq!(posted.len() as u32, EARLY_SAMPLES + 1);
            let start = posted[0];
            assert!(posted[..EARLY_SAMPLES as usize]
                .windows(2)
                .all(|w| (w[1] - w[0] - 16.7).abs() < 1e-6));
            assert!(posted[EARLY_SAMPLES as usize] - start >= LATE_SAMPLE_MS);
        }

        #[test]
        fn back_at_rest_re_arms_and_a_moving_keyboard_never_stops() {
            let mut s = Sampler::default();
            s.frame(Some(336.0), 0.0, true);
            assert!(s.frame(Some(330.0), 16.0, true).sample);
            s.frame(Some(336.0), 32.0, true); // back up
            assert!(s.frame(Some(320.0), 48.0, true).sample);
            // Pan over but the keyboard still moving (no Will* yet): run on.
            for i in 0..20 {
                let f = s.frame(Some(300.0 - i as f64), 64.0 + i as f64 * 16.0, false);
                assert!(!f.stop);
            }
        }

        #[test]
        fn unknown_readings_count_as_idle() {
            let mut s = Sampler::default();
            let mut stop = false;
            for i in 0..IDLE_STOP_FRAMES {
                let f = s.frame(None, i as f64, false);
                assert!(!f.sample);
                stop |= f.stop;
            }
            assert!(stop);
        }
    }
}

#[cfg(target_os = "ios")]
mod ios_keyboard {
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
    use objc2::{msg_send, sel, class};

    const NO_ACCESSORY_CLASS_NAME: &std::ffi::CStr = c"K2NoAccessoryContentView";

    extern "C-unwind" fn null_input_accessory_view(
        _this: &AnyObject,
        _cmd: Sel,
    ) -> *mut AnyObject {
        std::ptr::null_mut()
    }

    /// Removes the system keyboard accessory bar (form prev/next arrows + Done)
    /// by swapping the WKContentView's class for a lazily-registered runtime
    /// subclass whose `inputAccessoryView` returns nil.
    ///
    /// Idempotent: once reclassed, the view's class name no longer starts with
    /// "WKContent", so subsequent walks are no-ops. Must run on the main thread.
    /// Failure-silent: if the content view isn't found, nothing happens.
    pub fn strip_accessory_bar(webview_ptr: *mut std::ffi::c_void) {
        unsafe {
            let wk: *mut AnyObject = webview_ptr.cast();
            if wk.is_null() {
                return;
            }
            let scroll_view: *mut AnyObject = msg_send![wk, scrollView];
            if scroll_view.is_null() {
                return;
            }
            let subviews: *mut AnyObject = msg_send![scroll_view, subviews];
            if subviews.is_null() {
                return;
            }
            let count: usize = msg_send![subviews, count];
            for i in 0..count {
                let sv: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
                if sv.is_null() {
                    continue;
                }
                let cls = (*sv).class();
                if !cls.name().to_bytes().starts_with(b"WKContent") {
                    continue;
                }
                // Lazily register the subclass; registration happens once per process.
                let subclass = match AnyClass::get(NO_ACCESSORY_CLASS_NAME) {
                    Some(existing) => existing,
                    None => match ClassBuilder::new(NO_ACCESSORY_CLASS_NAME, cls) {
                        Some(mut builder) => {
                            builder.add_method(
                                sel!(inputAccessoryView),
                                null_input_accessory_view
                                    as extern "C-unwind" fn(_, _) -> _,
                            );
                            builder.register()
                        }
                        None => continue,
                    },
                };
                // Only reclass if the subclass actually extends this view's class
                // (guards against a WebKit class change across content-process respawns).
                if subclass.superclass() != Some(cls) {
                    continue;
                }
                AnyObject::set_class(&*sv, subclass);
            }
        }
    }

    // ── Resume / keyboard re-sync (IMG_0844) ─────────────────────────
    //
    // Coming back from the background with the composer focused, iOS
    // re-shows the keyboard and WebKit pans the web content up to reveal
    // the input: the scroll view's contentOffset moves even with
    // scrolling disabled, and no focusin fires (focus never left), so the
    // fixed column slid under the status bar. UIKit notifications tell
    // the page how things stand (`window.__k2ViewportPing`, installed by
    // the page: src/lib/useViewportHeight.ts, so a reloaded page has it);
    // when no keyboard can be up (hidden / app just became active) the
    // pan is reset here too. With the keyboard up the web hook
    // (useViewportHeight) decides, since a screen without it may rely on
    // WebKit's reveal scroll.

    use std::sync::atomic::{AtomicPtr, Ordering};

    static WEBVIEW: AtomicPtr<std::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
    const OBSERVER_CLASS_NAME: &std::ffi::CStr = c"K2ViewportObserver";

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    unsafe impl objc2::Encode for CGPoint {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    unsafe impl objc2::Encode for CGSize {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    unsafe impl objc2::Encode for CGRect {
        const ENCODING: objc2::Encoding =
            objc2::Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
    }

    #[link(name = "UIKit", kind = "framework")]
    extern "C" {
        static UIKeyboardDidShowNotification: *const AnyObject;
        static UIKeyboardDidHideNotification: *const AnyObject;
        static UIKeyboardWillShowNotification: *const AnyObject;
        static UIKeyboardWillHideNotification: *const AnyObject;
        static UIKeyboardWillChangeFrameNotification: *const AnyObject;
        static UIKeyboardAnimationDurationUserInfoKey: *const AnyObject;
        static UIKeyboardAnimationCurveUserInfoKey: *const AnyObject;
        static UIKeyboardFrameEndUserInfoKey: *const AnyObject;
        static UIKeyboardFrameBeginUserInfoKey: *const AnyObject;
        static UIApplicationDidBecomeActiveNotification: *const AnyObject;
        static UIApplicationWillResignActiveNotification: *const AnyObject;
    }

    #[link(name = "Foundation", kind = "framework")]
    extern "C" {
        static NSRunLoopCommonModes: *const AnyObject;
    }

    /// Scroll the WKWebView's (disabled) scroll view back to the origin.
    fn reset_content_offset(wk: *mut AnyObject) {
        unsafe {
            let scroll_view: *mut AnyObject = msg_send![wk, scrollView];
            if scroll_view.is_null() {
                return;
            }
            // Keep insets from being re-derived from the keyboard/safe area.
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: 2i64]; // .never
            let current: CGPoint = msg_send![scroll_view, contentOffset];
            if current.x != 0.0 || current.y != 0.0 {
                let zero = CGPoint { x: 0.0, y: 0.0 };
                let _: () = msg_send![scroll_view, setContentOffset: zero, animated: false];
            }
        }
    }

    /// Tell the page how things stand (`why`: see kb_ping::ping_js): is the
    /// app active, how much the keyboard covers now, is the focus hold on.
    fn ping_page(wk: *mut AnyObject, why: &str) {
        // The guide only once a drag has set it up (reading it is what
        // makes UIKit lay it out); the host view always.
        let guide = if TRACK.with(|t| t.borrow().guide_configured) {
            guide_overlap(wk, false)
        } else {
            None
        };
        let host = find_keyboard_host(wk).and_then(|(h, w)| host_overlap_of(wk, h, w));
        let overlap = crate::kb_ping::overlap_now(KEYBOARD_UP.load(Ordering::Acquire), guide, host);
        // WillResignActive comes while the app still counts as active.
        let active = why != "leaving" && app_active();
        eval_js(
            wk,
            &crate::kb_ping::ping_js(why, active, overlap, FOCUS_HELD.load(Ordering::Acquire)),
        );
    }

    /// Run a JS snippet in the page (fire and forget).
    fn eval_js(wk: *mut AnyObject, js: &str) {
        let Ok(c) = std::ffi::CString::new(js) else {
            return;
        };
        unsafe {
            let s: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()];
            if s.is_null() {
                return;
            }
            let _: () = msg_send![wk, evaluateJavaScript: s, completionHandler: std::ptr::null::<AnyObject>()];
        }
    }

    // ── Keyboard motion ──────────────────────────────────────────────
    //
    // UIKeyboardWill{Show,Hide,ChangeFrame} arrive as the keyboard starts
    // to move, with its end frame, duration and curve. The page
    // (useViewportHeight) goes straight to the height the keyboard is
    // heading for and eases its column on the same curve, so the composer
    // rides the keyboard instead of stepping after it.

    /// How far a keyboard ending at `end` (screen coordinates) covers the
    /// web view's bottom edge, in the web view's points (= CSS px).
    fn keyboard_overlap(wk: *mut AnyObject, end: CGRect) -> f64 {
        unsafe {
            let window: *mut AnyObject = msg_send![wk, window];
            if window.is_null() {
                return 0.0;
            }
            let screen: *mut AnyObject = msg_send![window, screen];
            if screen.is_null() {
                return 0.0;
            }
            let space: *mut AnyObject = msg_send![screen, coordinateSpace];
            if space.is_null() {
                return 0.0;
            }
            let r: CGRect = msg_send![wk, convertRect: end, fromCoordinateSpace: space];
            let b: CGRect = msg_send![wk, bounds];
            let bottom = b.origin.y + b.size.height;
            // Floating / undocked keyboards do not reach the bottom edge.
            if r.size.height <= 0.0 || r.origin.y + r.size.height < bottom - 1.0 {
                return 0.0;
            }
            (bottom - r.origin.y).clamp(0.0, b.size.height.max(0.0))
        }
    }

    /// Tell the page where the keyboard is heading and how it gets there
    /// (`window.__k2KeyboardWill`).
    fn keyboard_will(note: *mut AnyObject, hiding: bool) {
        let Some(wk) = live_webview() else {
            return;
        };
        let mut duration_ms = 250.0f64;
        let mut curve: isize = 7;
        let mut overlap = 0.0f64;
        // Where the keyboard is as this animation begins (web view px from
        // the top): after an interactive drag, where the finger left it.
        let mut from_top: Option<f64> = None;
        unsafe {
            let info: *mut AnyObject = if note.is_null() {
                std::ptr::null_mut()
            } else {
                msg_send![note, userInfo]
            };
            if !info.is_null() {
                let d: *mut AnyObject =
                    msg_send![info, objectForKey: UIKeyboardAnimationDurationUserInfoKey];
                if !d.is_null() {
                    let secs: f64 = msg_send![d, doubleValue];
                    if secs.is_finite() && secs >= 0.0 {
                        duration_ms = secs * 1000.0;
                    }
                }
                let c: *mut AnyObject =
                    msg_send![info, objectForKey: UIKeyboardAnimationCurveUserInfoKey];
                if !c.is_null() {
                    curve = msg_send![c, integerValue];
                }
                let fb: *mut AnyObject =
                    msg_send![info, objectForKey: UIKeyboardFrameBeginUserInfoKey];
                if !fb.is_null() {
                    let begin: CGRect = msg_send![fb, CGRectValue];
                    let b: CGRect = msg_send![wk, bounds];
                    let o = keyboard_overlap(wk, begin);
                    if o > 0.0 {
                        from_top = Some(b.size.height - o);
                    }
                }
                if !hiding {
                    let f: *mut AnyObject =
                        msg_send![info, objectForKey: UIKeyboardFrameEndUserInfoKey];
                    if !f.is_null() {
                        let end: CGRect = msg_send![f, CGRectValue];
                        overlap = keyboard_overlap(wk, end);
                    }
                }
            }
        }
        // Wall-clock ms with sub-ms precision (the page compares it with
        // performance.timeOrigin + now).
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let show = !hiding && overlap > 0.0;
        // The keyboard moves on its own now (a release, or a plain show /
        // hide): any dismiss sampling is over — unless the drag recorder
        // is on and a drag was being sampled: it records the release
        // animation too, then stops.
        // The dragged list's offset now (same frame as this Will*): the page
        // places the real composer exactly where its copy is drawn.
        let pan_scroll: Option<f64> = TRACK.with(|t| {
            t.borrow().pan_view.as_ref().map(|v| unsafe {
                let p: CGPoint = msg_send![&**v, contentOffset];
                p.y
            })
        });
        if !rec_tail(duration_ms) {
            stop_sampling(StopWhy::Will);
        }
        // The scroll views get interactive dismiss on DidShow (one walk
        // per show), not on every Will* (WillShow + WillChangeFrame).
        KEYBOARD_UP.store(show, Ordering::Release);
        SHOW_SEQ.with(|q| {
            let mut v = q.get();
            v.will(show);
            q.set(v);
        });
        let from = match from_top {
            Some(v) if v.is_finite() => format!("{:.2}", v),
            _ => "null".to_string(),
        };
        let scroll = match pan_scroll {
            Some(v) if v.is_finite() => format!("{:.2}", v),
            _ => "null".to_string(),
        };
        diag(format!(
            "keyboard will {} · overlap={:.0} from={} · {:.0}ms · active={}",
            if hiding { "hide" } else if show { "show" } else { "change" },
            overlap,
            from,
            duration_ms,
            app_active()
        ));
        let js = format!(
            "window.__k2KeyboardWill && window.__k2KeyboardWill({{height:{:.1},duration:{:.0},curve:{},show:{},at:{:.2},fromTop:{},scrollY:{},active:{}}});",
            overlap, duration_ms, curve, show, at, from, scroll, app_active()
        );
        eval_js(wk, &js);
    }

    extern "C-unwind" fn on_keyboard_will_change(_this: &AnyObject, _cmd: Sel, note: *mut AnyObject) {
        keyboard_will(note, false);
    }

    extern "C-unwind" fn on_keyboard_will_hide(_this: &AnyObject, _cmd: Sel, note: *mut AnyObject) {
        keyboard_will(note, true);
    }

    // ── Interactive dismiss (iMessage) ───────────────────────────────
    //
    // The Thread's list is an overflow:auto div, which WebKit backs with a
    // native child UIScrollView (WKChildScrollView). With
    // keyboardDismissMode = .interactive, dragging it down into the
    // keyboard moves the keyboard with the finger. UIKit posts no
    // notifications while the finger drags it. The page does not move
    // the composer per frame (IPC jitter): it switches a stand-in of it
    // into the natively scrolled list content as the drag starts
    // (src/zen/keyboardDragDock.ts), normally on a touchmove crossing the
    // keyboard's top minus keyboardDismissPadding (iOS 17+, the composer's
    // height, set from the page: ios_keyboard_dismiss_padding).
    //
    // Idle by default: nothing runs while the keyboard just sits there.
    // While the keyboard is up (DidShow walks the scroll views; a DidHide
    // that is not coming back walks them again to undo it all) every
    // child scroll view's panGestureRecognizer gets a target (except a
    // strip that scrolls only sideways, like the terminal's key row right
    // over the keyboard: UIKit's dismiss follows the finger's height
    // whatever way the view scrolls, so there a sideways scroll would
    // drag the keyboard down and close it; the walk leaves it plain); a pan
    // that BEGINS while the keyboard is up starts a CADisplayLink sampler.
    // It reads the keyboard's top each frame but posts only when the
    // keyboard has left its rest: the first EARLY_SAMPLES frames of the
    // excursion and one ~LATE_SAMPLE_MS later
    // (`window.__k2KeyboardSample({top, scrollY, t})`, with the panning
    // scroll view's contentOffset.y in the same frame). The page uses them
    // to place the composer copy exactly on the keyboard (one or two
    // corrections) and the first as a fallback attach trigger. It stops
    // when the pan has ended and the keyboard has been still for
    // IDLE_STOP_FRAMES, on any Will* (the release animation takes over,
    // keyboard_will) and on DidHide.
    //
    // Keyboard top: UIKeyboardLayoutGuide (public, iOS 15+) first. If it
    // sits still while the keyboard's host view moves (it did not follow
    // the interactive drag), the host view's frame is used: found by
    // class name in the scene's windows, only its public geometry read.
    // Absent views / selectors just mean no tracking.

    const UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_NONE: isize = 0;
    const UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_INTERACTIVE: isize = 2;
    const UI_GESTURE_STATE_BEGAN: isize = 1;
    const UI_GESTURE_STATE_ENDED: isize = 3;
    const UI_GESTURE_STATE_CANCELLED: isize = 4;
    const UI_GESTURE_STATE_FAILED: isize = 5;

    use std::cell::RefCell;
    use std::sync::atomic::{AtomicU64, AtomicUsize};

    use crate::kb_link::{RateGate, StopWhy, WalkMode};

    /// Display frames the dismiss sampler's link has run (this run, or the
    /// last one once stopped).
    static LINK_TICKS: AtomicU64 = AtomicU64::new(0);

    /// Scroll views the last dismiss walk left interactive (diagnostics).
    static INTERACTIVE_N: AtomicUsize = AtomicUsize::new(0);
    /// The last dismiss walk applied (true) or reset (false) it.
    static DISMISS_APPLIED: AtomicBool = AtomicBool::new(false);

    /// Milliseconds since the first call (for the log gates).
    fn mono_ms() -> f64 {
        static T0: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        T0.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.0
    }

    #[derive(Default)]
    struct LogGates {
        /// Per-pan lines (the link's start and its frequent stops).
        pan: RateGate,
        /// Dismiss walks for a padding change.
        pad: RateGate,
    }

    thread_local! {
        // Main thread only, like TRACK.
        static LOG_GATES: RefCell<LogGates> = RefCell::new(LogGates::default());
        /// The order of the keyboard's Will* notifications (DidShow checks
        /// that no hide came after the latest show).
        static SHOW_SEQ: std::cell::Cell<crate::kb_link::ShowSeq> =
            std::cell::Cell::new(crate::kb_link::ShowSeq::default());
    }

    /// keyboardDismissPadding (iOS 17+) for every scroll view: the
    /// composer's height, so a dismiss drag starts at its top (f64 bits).
    static DISMISS_PADDING: AtomicU64 = AtomicU64::new(0);

    /// Whether this iOS has `UIScrollView.keyboardDismissPadding`.
    pub fn dismiss_padding_supported() -> bool {
        let Some(cls) = AnyClass::get(c"UIScrollView") else {
            return false;
        };
        unsafe { msg_send![cls, instancesRespondToSelector: sel!(setKeyboardDismissPadding:)] }
    }

    /// Store the padding; with the keyboard up, apply it to the live web
    /// view's scroll views now (else the next DidShow walk applies it).
    pub fn set_dismiss_padding(webview_ptr: *mut std::ffi::c_void, px: f64) {
        let px = if px.is_finite() { px.clamp(0.0, 400.0) } else { 0.0 };
        let was = DISMISS_PADDING.swap(px.to_bits(), Ordering::AcqRel);
        if was == px.to_bits() || !KEYBOARD_UP.load(Ordering::Acquire) {
            return;
        }
        let wk: *mut AnyObject = webview_ptr.cast();
        if !wk.is_null() {
            // The composer grows line by line: at most one log line a second.
            let log = LOG_GATES.with(|g| g.borrow_mut().pad.allow(mono_ms()).is_some());
            set_interactive_dismiss(wk, log);
        }
    }
    use std::sync::atomic::AtomicBool;

    use crate::kb_sampler::Sampler;

    static OBSERVER: AtomicPtr<AnyObject> = AtomicPtr::new(std::ptr::null_mut());
    static LINK: AtomicPtr<AnyObject> = AtomicPtr::new(std::ptr::null_mut());
    /// The keyboard is up (a Will*Show / DidShow, until a Will*Hide).
    static KEYBOARD_UP: AtomicBool = AtomicBool::new(false);
    /// A scroll view's pan is in progress (began … ended).
    static PAN_ACTIVE: AtomicBool = AtomicBool::new(false);
    /// We hold WebKit's focused state while the app is away (see hold_focus).
    static FOCUS_HELD: AtomicBool = AtomicBool::new(false);

    // ── Drag recorder hook (diagnostics; off by default) ─────────────
    //
    // Server settings → Diagnostics → "Keyboard drag recorder" turns it on
    // (ios_keyboard_recorder). Only while it is on AND a dismiss drag is
    // being sampled, every frame also posts
    // `window.__k2KeyboardRec({t, top, scrollY})` (src/lib/kbDragRecorder.ts),
    // and the sampler keeps running through the release animation (+150ms)
    // instead of stopping on the Will*. Off: exactly the sampler above.
    static RECORDING: AtomicBool = AtomicBool::new(false);

    pub fn set_recording(on: bool) {
        RECORDING.store(on, Ordering::Release);
    }

    /// A Will* while recording a sampled drag: keep the link for the
    /// release animation. True when the tail took over (do not stop).
    fn rec_tail(duration_ms: f64) -> bool {
        if !RECORDING.load(Ordering::Acquire) || LINK.load(Ordering::Acquire).is_null() {
            return false;
        }
        let ms = if duration_ms.is_finite() { duration_ms.clamp(0.0, 1000.0) } else { 250.0 };
        TRACK.with(|t| {
            t.borrow_mut().tail_until = Some(
                std::time::Instant::now() + std::time::Duration::from_millis(ms as u64 + 150),
            );
        });
        true
    }

    fn send_rec(wk: *mut AnyObject, overlap: f64, scroll_y: Option<f64>) {
        let height = unsafe {
            let b: CGRect = msg_send![wk, bounds];
            b.size.height
        };
        let t = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let scroll = match scroll_y {
            Some(y) if y.is_finite() => format!("{:.1}", y),
            _ => "null".to_string(),
        };
        let js = format!(
            "window.__k2KeyboardRec && window.__k2KeyboardRec({{top:{:.1},scrollY:{},t:{:.2}}});",
            height - overlap,
            scroll,
            t
        );
        eval_js(wk, &js);
    }

    #[derive(Clone, Copy, PartialEq)]
    enum TrackSource {
        Guide,
        Host,
    }

    struct Track {
        /// First frame of a sampling run: take the readings as baseline.
        fresh: bool,
        prev_guide: f64,
        prev_host: f64,
        source: TrackSource,
        guide_configured: bool,
        sampler: Sampler,
        /// The scroll view whose pan started this run (its contentOffset
        /// goes with each sample).
        pan_view: Option<objc2::rc::Retained<AnyObject>>,
        started: Option<std::time::Instant>,
        /// Recorder only: the release animation is being recorded until then.
        tail_until: Option<std::time::Instant>,
        /// The keyboard's host view and its window, found once per run
        /// (not by searching the scene's windows every frame).
        host: Option<(objc2::rc::Retained<AnyObject>, objc2::rc::Retained<AnyObject>)>,
    }

    thread_local! {
        // Main thread only (notifications, gestures, display link).
        static TRACK: RefCell<Track> = RefCell::new(Track {
            fresh: true,
            prev_guide: 0.0,
            prev_host: 0.0,
            source: TrackSource::Guide,
            guide_configured: false,
            sampler: Sampler::default(),
            pan_view: None,
            started: None,
            tail_until: None,
            host: None,
        });
    }

    /// Keyboard up (DidShow, a padding change): interactive dismiss on
    /// every UIScrollView inside the web view except its own (disabled)
    /// top-level scroll view. `log`: put the walk in the keyboard log.
    fn set_interactive_dismiss(wk: *mut AnyObject, log: bool) {
        let (n, seen) = walk_dismiss(wk, WalkMode::Apply);
        if log {
            diag(crate::kb_link::walk_line(WalkMode::Apply, n, seen));
        }
    }

    /// Keyboard gone (DidHide, not coming back): undo the apply walk, so
    /// nothing of the keyboard stays on the scroll views (a list scrolled
    /// with the keyboard down is UIKit's plain scroll view again: no
    /// dismiss mode, no pan target, no padding). The next DidShow applies
    /// it all again.
    fn reset_interactive_dismiss(wk: *mut AnyObject) {
        let (n, seen) = walk_dismiss(wk, WalkMode::Reset);
        diag(crate::kb_link::walk_line(WalkMode::Reset, n, seen));
    }

    /// Back in the app with a keyboard on screen but the dismiss reset (it
    /// hid on the way out and no DidShow came back with it): apply it
    /// again, as it was before the trip. Leaves KEYBOARD_UP alone.
    fn reapply_dismiss_if_shown(wk: *mut AnyObject) {
        if DISMISS_APPLIED.load(Ordering::Acquire) {
            return;
        }
        let host = find_keyboard_host(wk).and_then(|(h, w)| host_overlap_of(wk, h, w));
        if host.map_or(false, |o| o > crate::kb_link::UP_EPS) {
            set_interactive_dismiss(wk, true);
        }
    }

    /// One walk over the web view's scroll views; (changed, seen).
    fn walk_dismiss(wk: *mut AnyObject, mode: WalkMode) -> (usize, usize) {
        let mut counts = (0usize, 0usize);
        unsafe {
            let Some(scroll_class) = AnyClass::get(c"UIScrollView") else {
                return counts;
            };
            let top: *mut AnyObject = msg_send![wk, scrollView];
            let mut budget = 5000usize;
            walk_scroll_views(wk, top, scroll_class, mode, 0, &mut budget, &mut counts);
        }
        let applied = mode == WalkMode::Apply;
        DISMISS_APPLIED.store(applied, Ordering::Release);
        INTERACTIVE_N.store(if applied { counts.1 } else { 0 }, Ordering::Release);
        counts
    }

    unsafe fn walk_scroll_views(
        view: *mut AnyObject,
        top: *mut AnyObject,
        scroll_class: &AnyClass,
        mode: WalkMode,
        depth: u32,
        budget: &mut usize,
        counts: &mut (usize, usize),
    ) {
        if view.is_null() || depth > 64 || *budget == 0 {
            return;
        }
        *budget -= 1;
        if view != top {
            let is_scroll: bool = msg_send![view, isKindOfClass: scroll_class];
            if is_scroll {
                counts.1 += 1;
                let changed = match mode {
                    // A sideways-only strip (the terminal's key row) gets
                    // none of it: a sideways scroll is not a dismiss.
                    WalkMode::Apply if scrolls_sideways_only(view) => reset_dismiss(view),
                    WalkMode::Apply => apply_dismiss(view),
                    WalkMode::Reset => reset_dismiss(view),
                };
                if changed {
                    counts.0 += 1;
                }
            }
        }
        let subviews: *mut AnyObject = msg_send![view, subviews];
        if subviews.is_null() {
            return;
        }
        let n: usize = msg_send![subviews, count];
        for i in 0..n {
            let sv: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            walk_scroll_views(sv, top, scroll_class, mode, depth + 1, budget, counts);
        }
    }

    /// The scroll view's content is wider than it and never taller
    /// (`kb_link::sideways_only`): a strip that scrolls only sideways.
    unsafe fn scrolls_sideways_only(view: *mut AnyObject) -> bool {
        let content: CGSize = msg_send![view, contentSize];
        let b: CGRect = msg_send![view, bounds];
        crate::kb_link::sideways_only(content.width, content.height, b.size.width, b.size.height)
    }

    /// Interactive dismiss, the pan target and the padding on one scroll
    /// view; true when its mode or padding changed.
    unsafe fn apply_dismiss(view: *mut AnyObject) -> bool {
        let mut changed = false;
        let mode: isize = msg_send![view, keyboardDismissMode];
        if mode != UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_INTERACTIVE {
            let _: () = msg_send![view, setKeyboardDismissMode: UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_INTERACTIVE];
            changed = true;
        }
        // Know when a drag that may dismiss the keyboard starts.
        let observer = OBSERVER.load(Ordering::Acquire);
        if !observer.is_null() {
            let pan: *mut AnyObject = msg_send![view, panGestureRecognizer];
            if !pan.is_null() {
                // remove + add: idempotent across walks.
                let _: () = msg_send![pan, removeTarget: observer, action: sel!(k2Pan:)];
                let _: () = msg_send![pan, addTarget: observer, action: sel!(k2Pan:)];
            }
        }
        let pad = f64::from_bits(DISMISS_PADDING.load(Ordering::Acquire));
        if pad > 0.0 {
            let can: bool = msg_send![view, respondsToSelector: sel!(setKeyboardDismissPadding:)];
            if can {
                let cur: f64 = msg_send![view, keyboardDismissPadding];
                if (cur - pad).abs() >= 0.5 {
                    let _: () = msg_send![view, setKeyboardDismissPadding: pad];
                    changed = true;
                }
            }
        }
        changed
    }

    /// Undo `apply_dismiss` on one scroll view (only what it set: a mode
    /// other than interactive is left alone); true when anything changed.
    unsafe fn reset_dismiss(view: *mut AnyObject) -> bool {
        let mut changed = false;
        let mode: isize = msg_send![view, keyboardDismissMode];
        if mode == UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_INTERACTIVE {
            let _: () = msg_send![view, setKeyboardDismissMode: UI_SCROLL_VIEW_KEYBOARD_DISMISS_MODE_NONE];
            changed = true;
        }
        let observer = OBSERVER.load(Ordering::Acquire);
        if !observer.is_null() {
            let pan: *mut AnyObject = msg_send![view, panGestureRecognizer];
            if !pan.is_null() {
                let _: () = msg_send![pan, removeTarget: observer, action: sel!(k2Pan:)];
            }
        }
        let can: bool = msg_send![view, respondsToSelector: sel!(setKeyboardDismissPadding:)];
        if can {
            let cur: f64 = msg_send![view, keyboardDismissPadding];
            if cur.abs() > 0.0 {
                let _: () = msg_send![view, setKeyboardDismissPadding: 0.0f64];
                changed = true;
            }
        }
        changed
    }

    /// Keyboard overlap of the web view per its keyboardLayoutGuide.
    fn guide_overlap(wk: *mut AnyObject, configure: bool) -> Option<f64> {
        unsafe {
            let has: bool = msg_send![wk, respondsToSelector: sel!(keyboardLayoutGuide)];
            if !has {
                return None;
            }
            let guide: *mut AnyObject = msg_send![wk, keyboardLayoutGuide];
            if guide.is_null() {
                return None;
            }
            if configure {
                // Docked keyboard only; and reach the real bottom edge, not
                // the home-indicator inset, when it is down (iOS 17+).
                let can: bool = msg_send![guide, respondsToSelector: sel!(setFollowsUndockedKeyboard:)];
                if can {
                    let _: () = msg_send![guide, setFollowsUndockedKeyboard: false];
                }
                let can: bool = msg_send![guide, respondsToSelector: sel!(setUsesBottomSafeArea:)];
                if can {
                    let _: () = msg_send![guide, setUsesBottomSafeArea: false];
                }
            }
            let f: CGRect = msg_send![guide, layoutFrame];
            if f.origin.y <= 0.0 && f.size.height <= 0.0 {
                return None; // not laid out yet
            }
            let b: CGRect = msg_send![wk, bounds];
            let bottom = b.origin.y + b.size.height;
            Some((bottom - f.origin.y).clamp(0.0, b.size.height.max(0.0)))
        }
    }

    unsafe fn find_view_named(
        view: *mut AnyObject,
        name: &[u8],
        depth: u32,
    ) -> Option<*mut AnyObject> {
        if view.is_null() || depth > 5 {
            return None;
        }
        if (*view).class().name().to_bytes() == name {
            let b: CGRect = msg_send![view, bounds];
            if b.size.height > 0.0 {
                return Some(view);
            }
        }
        let subviews: *mut AnyObject = msg_send![view, subviews];
        if subviews.is_null() {
            return None;
        }
        let n: usize = msg_send![subviews, count];
        for i in 0..n {
            let sv: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            if let Some(found) = find_view_named(sv, name, depth + 1) {
                return Some(found);
            }
        }
        None
    }

    /// The keyboard's host view (and its window) in the web view's scene,
    /// by class name; None when there is none.
    fn find_keyboard_host(wk: *mut AnyObject) -> Option<(*mut AnyObject, *mut AnyObject)> {
        unsafe {
            let window: *mut AnyObject = msg_send![wk, window];
            if window.is_null() {
                return None;
            }
            let scene: *mut AnyObject = msg_send![window, windowScene];
            if scene.is_null() {
                return None;
            }
            let windows: *mut AnyObject = msg_send![scene, windows];
            if windows.is_null() {
                return None;
            }
            let n: usize = msg_send![windows, count];
            for i in 0..n {
                let w: *mut AnyObject = msg_send![windows, objectAtIndex: i];
                if w.is_null() || w == window {
                    continue;
                }
                let screen: *mut AnyObject = msg_send![w, screen];
                if screen.is_null() {
                    continue;
                }
                if let Some(host) = find_view_named(w, b"UIInputSetHostView", 0) {
                    return Some((host, w));
                }
            }
            None
        }
    }

    /// Keyboard overlap of the web view per a host view found by
    /// `find_keyboard_host`; None once it left its window (re-find then).
    fn host_overlap_of(wk: *mut AnyObject, host: *mut AnyObject, w: *mut AnyObject) -> Option<f64> {
        unsafe {
            let in_w: *mut AnyObject = msg_send![host, window];
            if in_w != w {
                return None;
            }
            let hb: CGRect = msg_send![host, bounds];
            if hb.size.height <= 0.0 {
                return None;
            }
            let in_window: CGRect =
                msg_send![host, convertRect: hb, toView: std::ptr::null_mut::<AnyObject>()];
            let screen: *mut AnyObject = msg_send![w, screen];
            if screen.is_null() {
                return None;
            }
            let space: *mut AnyObject = msg_send![screen, coordinateSpace];
            if space.is_null() {
                return None;
            }
            let on_screen: CGRect = msg_send![w, convertRect: in_window, toCoordinateSpace: space];
            Some(keyboard_overlap(wk, on_screen))
        }
    }

    /// Keyboard overlap of the web view per the keyboard's host view: the
    /// one cached for this sampling run while it is still in place, else
    /// found again (and cached).
    fn host_overlap(wk: *mut AnyObject) -> Option<f64> {
        let cached = TRACK.with(|t| {
            t.borrow()
                .host
                .as_ref()
                .map(|(h, w)| (objc2::rc::Retained::as_ptr(h) as *mut AnyObject, objc2::rc::Retained::as_ptr(w) as *mut AnyObject))
        });
        if let Some((h, w)) = cached {
            if let Some(o) = host_overlap_of(wk, h, w) {
                return Some(o);
            }
        }
        let found = find_keyboard_host(wk);
        let retained = found.and_then(|(h, w)| unsafe {
            Some((objc2::rc::Retained::retain(h)?, objc2::rc::Retained::retain(w)?))
        });
        TRACK.with(|t| t.borrow_mut().host = retained);
        let (h, w) = found?;
        host_overlap_of(wk, h, w)
    }

    /// One sample to the page: the keyboard's top (web view px) and the
    /// panning scroll view's contentOffset.y, read in the same frame.
    fn send_sample(wk: *mut AnyObject, overlap: f64, scroll_y: Option<f64>) {
        let height = unsafe {
            let b: CGRect = msg_send![wk, bounds];
            b.size.height
        };
        let t = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let scroll = match scroll_y {
            Some(y) if y.is_finite() => format!("{:.2}", y),
            _ => "null".to_string(),
        };
        let js = format!(
            "window.__k2KeyboardSample && window.__k2KeyboardSample({{top:{:.2},scrollY:{},t:{:.1}}});",
            height - overlap,
            scroll,
            t
        );
        eval_js(wk, &js);
    }

    extern "C-unwind" fn on_pan(_this: &AnyObject, _cmd: Sel, pan: *mut AnyObject) {
        if pan.is_null() {
            return;
        }
        let state: isize = unsafe { msg_send![pan, state] };
        if state == UI_GESTURE_STATE_BEGAN {
            if !KEYBOARD_UP.load(Ordering::Acquire) {
                return;
            }
            PAN_ACTIVE.store(true, Ordering::Release);
            let view: *mut AnyObject = unsafe { msg_send![pan, view] };
            let retained = unsafe { objc2::rc::Retained::retain(view) };
            TRACK.with(|t| t.borrow_mut().pan_view = retained);
            start_sampling();
        } else if state == UI_GESTURE_STATE_ENDED
            || state == UI_GESTURE_STATE_CANCELLED
            || state == UI_GESTURE_STATE_FAILED
        {
            PAN_ACTIVE.store(false, Ordering::Release);
        }
    }

    extern "C-unwind" fn on_keyboard_tick(_this: &AnyObject, _cmd: Sel, _link: *mut AnyObject) {
        let Some(wk) = live_webview() else {
            stop_sampling(StopWhy::NoWebView);
            return;
        };
        LINK_TICKS.fetch_add(1, Ordering::AcqRel);
        // A pan whose scroll view left its window (the page removed it
        // mid-drag) never reports ended or cancelled: it is over.
        if PAN_ACTIVE.load(Ordering::Acquire) {
            let gone = TRACK.with(|t| {
                t.borrow().pan_view.as_ref().map_or(false, |v| unsafe {
                    let w: *mut AnyObject = msg_send![&**v, window];
                    w.is_null()
                })
            });
            if gone {
                PAN_ACTIVE.store(false, Ordering::Release);
                if let Some(skipped) = LOG_GATES.with(|g| g.borrow_mut().pan.allow(mono_ms())) {
                    diag(format!(
                        "kb pan view gone{}",
                        crate::kb_link::skipped_suffix(skipped)
                    ));
                }
            }
        }
        let configure = TRACK.with(|t| {
            let mut t = t.borrow_mut();
            let c = !t.guide_configured;
            t.guide_configured = true;
            c
        });
        let guide = guide_overlap(wk, configure);
        let host = host_overlap(wk);
        let pan_active = PAN_ACTIVE.load(Ordering::Acquire);
        let recording = RECORDING.load(Ordering::Acquire);
        let (out, overlap, scroll_y, rec_scroll, from_tail) = TRACK.with(|t| {
            let mut t = t.borrow_mut();
            let now_ms = t
                .started
                .map_or(0.0, |s| s.elapsed().as_secs_f64() * 1000.0);
            if t.fresh {
                t.fresh = false;
                if let Some(g) = guide {
                    t.prev_guide = g;
                }
                if let Some(h) = host {
                    t.prev_host = h;
                }
                t.source = TrackSource::Guide;
            } else {
                let guide_moved = guide.map_or(false, |g| (g - t.prev_guide).abs() >= 0.5);
                let host_moved = host.map_or(false, |h| (h - t.prev_host).abs() >= 0.5);
                if let Some(g) = guide {
                    t.prev_guide = g;
                }
                if let Some(h) = host {
                    t.prev_host = h;
                }
                if guide_moved {
                    t.source = TrackSource::Guide;
                } else if host_moved {
                    t.source = TrackSource::Host;
                }
            }
            let cur = match t.source {
                TrackSource::Guide => guide.or(host),
                TrackSource::Host => host.or(guide),
            };
            fn offset(t: &Track) -> Option<f64> {
                t.pan_view.as_ref().map(|v| unsafe {
                    let p: CGPoint = msg_send![&**v, contentOffset];
                    p.y
                })
            }
            if let Some(until) = t.tail_until {
                // Recorder tail: no samples (the Will* owns the keyboard).
                let stop = std::time::Instant::now() >= until;
                let out = kb_sampler_frame_stop(stop);
                return (out, cur, None, offset(&t), true);
            }
            let out = t.sampler.frame(cur, now_ms, pan_active);
            let scroll_y = if out.sample { offset(&t) } else { None };
            let rec_scroll = if recording { offset(&t) } else { None };
            (out, cur, scroll_y, rec_scroll, false)
        });
        // Hard limits, whatever the flags say (a stale KEYBOARD_UP or
        // PAN_ACTIVE must not keep a link running behind a hidden keyboard).
        let (elapsed_ms, tail_set) = TRACK.with(|t| {
            let mut t = t.borrow_mut();
            let started = *t.started.get_or_insert_with(std::time::Instant::now);
            (started.elapsed().as_secs_f64() * 1000.0, t.tail_until.is_some())
        });
        if crate::kb_link::over_cap(
            elapsed_ms,
            tail_set,
            overlap,
            pan_active,
            KEYBOARD_UP.load(Ordering::Acquire),
        ) {
            stop_sampling(StopWhy::Cap);
            return;
        }
        if recording {
            if let Some(overlap) = overlap {
                send_rec(wk, overlap, rec_scroll);
            }
        }
        if out.sample {
            if let Some(overlap) = overlap {
                send_sample(wk, overlap, scroll_y);
            }
        }
        if out.stop {
            stop_sampling(if from_tail { StopWhy::Tail } else { StopWhy::Idle });
        }
    }

    /// Start the dismiss sampler (idempotent): only while a pan that began
    /// with the keyboard up is (or was just) in progress.
    fn start_sampling() {
        if !LINK.load(Ordering::Acquire).is_null() {
            return;
        }
        let observer = OBSERVER.load(Ordering::Acquire);
        if observer.is_null() {
            return;
        }
        let Some(link_class) = AnyClass::get(c"CADisplayLink") else {
            return;
        };
        TRACK.with(|t| {
            let mut t = t.borrow_mut();
            t.fresh = true;
            t.sampler.reset();
            t.started = Some(std::time::Instant::now());
            t.host = None;
        });
        LINK_TICKS.store(0, Ordering::Release);
        unsafe {
            let link: *mut AnyObject = msg_send![link_class, displayLinkWithTarget: observer, selector: sel!(k2KeyboardTick:)];
            if link.is_null() {
                return;
            }
            let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), mainRunLoop];
            if run_loop.is_null() {
                return;
            }
            // Common modes: keep ticking while a scroll view is tracking.
            let _: () = msg_send![link, addToRunLoop: run_loop, forMode: NSRunLoopCommonModes];
            LINK.store(link, Ordering::Release);
        }
        if let Some(skipped) = LOG_GATES.with(|g| g.borrow_mut().pan.allow(mono_ms())) {
            diag(crate::kb_link::start_line(
                KEYBOARD_UP.load(Ordering::Acquire),
                PAN_ACTIVE.load(Ordering::Acquire),
                RECORDING.load(Ordering::Acquire),
                skipped,
            ));
        }
    }

    fn kb_sampler_frame_stop(stop: bool) -> crate::kb_sampler::Frame {
        crate::kb_sampler::Frame { sample: false, stop }
    }

    /// Stop the dismiss sampler (idempotent); `why` goes in the log when a
    /// running link stopped.
    fn stop_sampling(why: StopWhy) {
        let link = LINK.swap(std::ptr::null_mut(), Ordering::AcqRel);
        if !link.is_null() {
            // The run loop held the only reference: invalidate releases it.
            unsafe {
                let _: () = msg_send![link, invalidate];
            }
        }
        let ms = TRACK.with(|t| {
            let mut t = t.borrow_mut();
            let ms = t.started.map_or(0.0, |s| s.elapsed().as_secs_f64() * 1000.0);
            t.pan_view = None;
            t.started = None;
            t.tail_until = None;
            t.host = None;
            ms
        });
        if link.is_null() {
            return;
        }
        // The frequent stops at most once a second; the rare ones always.
        let skipped = if why.per_pan() {
            LOG_GATES.with(|g| g.borrow_mut().pan.allow(mono_ms()))
        } else {
            Some(0)
        };
        if let Some(skipped) = skipped {
            diag(crate::kb_link::stop_line(
                why,
                LINK_TICKS.load(Ordering::Acquire),
                ms,
                skipped,
            ));
        }
    }

    /// True while the app is in the foreground (UIApplicationStateActive).
    /// A keyboard hide that comes from the app leaving the screen (Home,
    /// app switcher, lock) must not end the input session from here: in the
    /// background UIKit's keyboard task queue can wait forever on a
    /// programmatic focus change, which hangs the main thread until the
    /// watchdog kills the app (0x8BADF00D, TestFlight 202610181404). iOS
    /// puts the keyboard back on its own when the app returns.
    fn app_active() -> bool {
        unsafe {
            let app: *mut AnyObject = msg_send![class!(UIApplication), sharedApplication];
            if app.is_null() {
                return true;
            }
            let state: i64 = msg_send![app, applicationState];
            state == 0
        }
    }

    fn live_webview() -> Option<*mut AnyObject> {
        let wk = WEBVIEW.load(Ordering::Acquire);
        if wk.is_null() {
            None
        } else {
            Some(wk.cast())
        }
    }

    extern "C-unwind" fn on_keyboard_did_show(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        if let Some(wk) = live_webview() {
            diag(format!("keyboard did show · {}", keyboard_frame_str(wk)));
            // A WillHide (or a frame change to nothing) after the latest
            // WillShow: this DidShow is late, the keyboard is already on
            // its way down. Marking it up would make the DidHide read as
            // "coming back" and leave everything set up. Only a keyboard
            // on screen right now overrides that.
            let seq = SHOW_SEQ.with(|q| q.get());
            let fresh = if seq.hide_after_show() {
                find_keyboard_host(wk).and_then(|(h, w)| host_overlap_of(wk, h, w))
            } else {
                None
            };
            if seq.did_show_up(fresh) {
                KEYBOARD_UP.store(true, Ordering::Release);
                set_interactive_dismiss(wk, true);
            } else {
                diag(format!(
                    "keyboard did show stale · hide after show · overlap={}",
                    fresh.map_or("none".to_string(), |o| format!("{:.0}", o))
                ));
            }
            ping_page(wk, "shown");
        }
    }

    extern "C-unwind" fn on_keyboard_did_hide(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        // A Will*Show since this hide began (a field tapped mid-animation):
        // the keyboard is coming back — leave its session alone.
        let coming_back = KEYBOARD_UP.load(Ordering::Acquire);
        PAN_ACTIVE.store(false, Ordering::Release);
        // A recorder tail ends itself (it records the keyboard settling),
        // shortly when the keyboard is gone for good; else stop now.
        let tail = TRACK.with(|t| t.borrow().tail_until.is_some());
        if !tail {
            stop_sampling(StopWhy::Hide);
        } else if !coming_back {
            TRACK.with(|t| {
                let mut t = t.borrow_mut();
                if let Some(until) = t.tail_until {
                    let cap = std::time::Instant::now()
                        + std::time::Duration::from_millis(crate::kb_link::TAIL_CAP_AFTER_HIDE_MS);
                    t.tail_until = Some(until.min(cap));
                }
            });
        }
        if let Some(wk) = live_webview() {
            diag(format!(
                "keyboard did hide · coming_back={} up={} · retaining={}",
                coming_back,
                KEYBOARD_UP.load(Ordering::Acquire),
                retaining_str(wk)
            ));
            if !coming_back && app_active() {
                // The keyboard is gone. If it went by an interactive dismiss
                // (or on its own), WebKit's content view can still be the
                // first responder with its input view hidden: the next tap on
                // a field focuses it (the page sees focus) but UIKit never
                // shows the keyboard again (TestFlight 1446, Tickets). Resign
                // it, as UIKit does for a native field; a no-op when the page
                // blurred the field itself.
                unsafe {
                    let _: bool = msg_send![wk, endEditing: true];
                }
            }
            if !coming_back {
                // Really gone (in the app or on the way out of it): nothing
                // it set up stays on the scroll views. Property sets only,
                // no focus change, so safe in the background too.
                reset_interactive_dismiss(wk);
            }
            reset_content_offset(wk);
            ping_page(wk, "hidden");
        }
    }

    extern "C-unwind" fn on_reset(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        if let Some(wk) = live_webview() {
            diag(format!(
                "app did become active · held={} · retaining={}",
                FOCUS_HELD.load(Ordering::Acquire),
                retaining_str(wk)
            ));
            reset_content_offset(wk);
            reapply_dismiss_if_shown(wk);
            ping_page(wk, "active");
        }
        // Back in the foreground: WebKit sees the app as focused again by
        // itself; hand its focus state back once the keyboard has settled.
        // With the return fix the same moment also tells the page how it
        // ended up, so it comes after every return.
        if FOCUS_HELD.load(Ordering::Acquire) || RETURN_FIX_ON.load(Ordering::Acquire) {
            let observer = OBSERVER.load(Ordering::Acquire);
            if !observer.is_null() {
                unsafe {
                    let none = std::ptr::null::<AnyObject>();
                    let _: () = msg_send![observer, performSelector: sel!(k2ReleaseFocusHold:), withObject: none, afterDelay: FOCUS_RELEASE_S];
                }
            } else {
                release_focus_hold();
            }
        }
    }

    // ── Keyboard as left, on return ──────────────────────────────────
    //
    // A native app comes back with its keyboard already up: the field never
    // stops being first responder and UIKit restores the keyboard from a
    // snapshot. WKWebView instead unfocuses the page when the app goes to the
    // background (`PageClientImpl::isViewFocused` is false while
    // `_isBackground`): the DOM gets `blur`, the input session ends and the
    // keyboard hides; on return WebKit refocuses the field and presents the
    // keyboard as a fresh, animated focus (its `_restoreFocusWithToken:`
    // opts out of UIKit's restore). Nothing in the page can stop that.
    //
    // WebKit's own way to keep its focused state across such moments (it
    // uses it for its form-control overlays) is a hold counter on the
    // WKWebView: while held, `isViewFocused` / `isViewWindowActive` stay
    // true, so no blur, no refocus, and UIKit's own restore applies. We take
    // it on WillResignActive when the keyboard is up (left closed, it stays
    // closed) and give it back FOCUS_RELEASE_S after DidBecomeActive.
    // A blur while held resets the count inside WebKit, and WebKit documents
    // the decrement as harmless after a reset. These are WKWebView SPI:
    // checked with respondsToSelector, so a WebKit without them just keeps
    // today's behaviour. Also no focus change happens in the background any
    // more (the 0x8BADF00D hang above came from one).

    /// Seconds after DidBecomeActive before the hold is given back.
    const FOCUS_RELEASE_S: f64 = 1.0;

    fn responds(obj: *mut AnyObject, sel: Sel) -> bool {
        unsafe { msg_send![obj, respondsToSelector: sel] }
    }

    /// Hold WebKit's focused state (no-op if already held or unsupported).
    fn hold_focus(wk: *mut AnyObject) {
        if FOCUS_HELD.load(Ordering::Acquire) || !RETURN_HOLD_ON.load(Ordering::Acquire) {
            return;
        }
        if !responds(wk, sel!(_incrementFocusPreservationCount))
            || !responds(wk, sel!(_decrementFocusPreservationCount))
        {
            return;
        }
        unsafe {
            let _: () = msg_send![wk, _incrementFocusPreservationCount];
        }
        FOCUS_HELD.store(true, Ordering::Release);
        diag(format!("hold focus · retaining={}", retaining_str(wk)));
    }

    /// Give the hold back (once).
    fn release_focus_hold() {
        if !FOCUS_HELD.swap(false, Ordering::AcqRel) {
            return;
        }
        if let Some(wk) = live_webview() {
            unsafe {
                let _: () = msg_send![wk, _decrementFocusPreservationCount];
            }
            // UIKit's own background save (`_preserveFocusWithToken:`)
            // adds to the same counter, and its matching restore may never
            // run when focus never left: a leftover count keeps WebKit
            // treating the view as focused, so a later blur would not end
            // editing. Clear it, as WebKit itself does on every blur. Active
            // and no focus change: safe (cf. the hang above).
            let before = retaining_str(wk);
            if retaining(wk) == Some(true)
                && responds(wk, sel!(_resetFocusPreservationCountAndReleaseActiveFocusState))
            {
                unsafe {
                    let _: () = msg_send![wk, _resetFocusPreservationCountAndReleaseActiveFocusState];
                }
            }
            diag(format!("release hold · retaining {} → {}", before, retaining_str(wk)));
        }
    }

    extern "C-unwind" fn on_will_resign_active(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        diag(format!(
            "app will resign active · keyboardUp={} · retaining={}",
            KEYBOARD_UP.load(Ordering::Acquire),
            live_webview().map(retaining_str).unwrap_or("?")
        ));
        if let Some(wk) = live_webview() {
            ping_page(wk, "leaving");
        }
        // Left again within a second of coming back: the release from that
        // return must not run in the middle of the next one (it would give
        // the hold back 0.2 s into it). The next DidBecomeActive schedules
        // it again (return fix).
        if RETURN_FIX_ON.load(Ordering::Acquire) {
            let observer = OBSERVER.load(Ordering::Acquire);
            if !observer.is_null() {
                unsafe {
                    let none = std::ptr::null::<AnyObject>();
                    let _: () = msg_send![
                        class!(NSObject),
                        cancelPreviousPerformRequestsWithTarget: observer,
                        selector: sel!(k2ReleaseFocusHold:),
                        object: none
                    ];
                }
            }
        }
        if !KEYBOARD_UP.load(Ordering::Acquire) {
            return;
        }
        if let Some(wk) = live_webview() {
            hold_focus(wk);
        }
    }

    // ── Keyboard for a focus the page asks for ──────────────────────
    //
    // WebKit shows the keyboard for a focus only while the user is
    // interacting (a tap); a script's focus() outside that gets the caret
    // but no keyboard. The page sometimes must give the keyboard back
    // itself: a swipe-back that springs home refocuses the field it
    // blurred when the slide began. For that it arms a one-shot allowance
    // (`ios_keyboard_allow_focus`), then focuses; WebKit asks its input
    // delegate (`_webView:decidePolicyForFocusedElement:`, iOS 12+ SPI, set
    // to our observer), which says Allow once within ALLOW_FOCUS_MS and
    // Auto (WebKit's own rule) otherwise.

    /// How long an armed allowance waits for its focus (ms).
    const ALLOW_FOCUS_MS: u128 = 1500;
    static ALLOW_FOCUS_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

    pub fn allow_next_focus() -> bool {
        if !INPUT_DELEGATE_SET.load(Ordering::Acquire) {
            return false;
        }
        if let Ok(mut a) = ALLOW_FOCUS_AT.lock() {
            *a = Some(std::time::Instant::now());
        }
        diag("page: allow keyboard for next focus".into());
        true
    }

    static INPUT_DELEGATE_SET: AtomicBool = AtomicBool::new(false);

    /// `_WKFocusStartsInputSessionPolicy`: Auto 0, Allow 1, Disallow 2.
    extern "C-unwind" fn decide_focus_policy(
        _this: &AnyObject,
        _cmd: Sel,
        _webview: *mut AnyObject,
        info: *mut AnyObject,
    ) -> isize {
        let armed = ALLOW_FOCUS_AT
            .lock()
            .ok()
            .and_then(|mut a| a.take())
            .map(|t| t.elapsed().as_millis() <= ALLOW_FOCUS_MS)
            .unwrap_or(false);
        let user = !info.is_null()
            && responds(info, sel!(isUserInitiated))
            && unsafe { msg_send![info, isUserInitiated] };
        diag(format!(
            "focus policy · userInitiated={} · {}",
            user,
            if armed { "allow (armed)" } else { "auto" }
        ));
        if armed {
            1
        } else {
            0
        }
    }

    fn install_input_delegate(wk: *mut AnyObject) {
        let observer = OBSERVER.load(Ordering::Acquire);
        if observer.is_null() || !responds(wk, sel!(_setInputDelegate:)) {
            return;
        }
        unsafe {
            let current: *mut AnyObject = msg_send![wk, _inputDelegate];
            // Someone else's delegate: leave it alone.
            if !current.is_null() && current != observer {
                return;
            }
            let _: () = msg_send![wk, _setInputDelegate: observer];
        }
        INPUT_DELEGATE_SET.store(true, Ordering::Release);
    }

    // ── Diagnostics: keyboard events (Server settings → Diagnostics) ───
    //
    // A short, content-free log of the app / keyboard lifecycle and of
    // WebKit's focus-hold state, for comparing behaviour on a device
    // (src/lib/kbDiag.ts; the page adds marks such as a swipe's start).
    // Plus the switch for the return hold above (on by default).

    static RETURN_HOLD_ON: AtomicBool = AtomicBool::new(true);
    /// The return fix's switch (src/lib/returnFix.ts), on by default.
    static RETURN_FIX_ON: AtomicBool = AtomicBool::new(true);
    static DIAG: std::sync::Mutex<std::collections::VecDeque<String>> =
        std::sync::Mutex::new(std::collections::VecDeque::new());
    /// Full: the oldest line goes.
    const DIAG_MAX: usize = 120;
    /// A page mark's length: room for the page's state (src/lib/drawnLine.ts).
    const DIAG_MARK_MAX: usize = 480;

    fn diag(line: String) {
        static T0: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        let t = T0.get_or_init(std::time::Instant::now).elapsed().as_secs_f64();
        if let Ok(mut q) = DIAG.lock() {
            if q.len() >= DIAG_MAX {
                q.pop_front();
            }
            q.push_back(format!("{:>9.3}s  {}", t, line));
        }
    }

    /// WebKit's "treat the view as focused" state; None if unknown.
    fn retaining(wk: *mut AnyObject) -> Option<bool> {
        if !responds(wk, sel!(_isRetainingActiveFocusedState)) {
            return None;
        }
        Some(unsafe { msg_send![wk, _isRetainingActiveFocusedState] })
    }

    fn retaining_str(wk: *mut AnyObject) -> &'static str {
        match retaining(wk) {
            Some(true) => "yes",
            Some(false) => "no",
            None => "?",
        }
    }

    /// The keyboard host view's frame on screen, or "no keyboard".
    fn keyboard_frame_str(wk: *mut AnyObject) -> String {
        let Some((host, _w)) = find_keyboard_host(wk) else {
            return "no keyboard host".into();
        };
        unsafe {
            let b: CGRect = msg_send![host, bounds];
            let none = std::ptr::null::<AnyObject>();
            let r: CGRect = msg_send![host, convertRect: b, toView: none];
            format!(
                "keyboard x={:.0} y={:.0} w={:.0} h={:.0}",
                r.origin.x, r.origin.y, r.size.width, r.size.height
            )
        }
    }

    pub fn set_return_hold(on: bool) {
        RETURN_HOLD_ON.store(on, Ordering::Release);
        diag(format!("return hold {}", if on { "on" } else { "off" }));
    }

    pub fn set_return_fix(on: bool) {
        RETURN_FIX_ON.store(on, Ordering::Release);
        diag(format!("return fix {}", if on { "on" } else { "off" }));
    }

    /// A page mark (e.g. "swipe start") with the state at that moment.
    pub fn diag_mark(webview_ptr: *mut std::ffi::c_void, label: &str) {
        let wk: *mut AnyObject = webview_ptr.cast();
        let label: String = label.chars().filter(|c| !c.is_control()).take(DIAG_MARK_MAX).collect();
        diag(format!(
            "page: {} · retaining={} · held={} · {}",
            label,
            retaining_str(wk),
            FOCUS_HELD.load(Ordering::Acquire),
            keyboard_frame_str(wk)
        ));
    }

    /// The log, oldest first, plus a header with the current state.
    pub fn diag_report(webview_ptr: *mut std::ffi::c_void) -> String {
        let wk: *mut AnyObject = webview_ptr.cast();
        let mut out = format!(
            "now: retaining={} · held={} · returnHold={} · keyboardUp={} · active={} · link={} ticks={} panActive={} interactive={} · {}\n",
            retaining_str(wk),
            FOCUS_HELD.load(Ordering::Acquire),
            RETURN_HOLD_ON.load(Ordering::Acquire),
            KEYBOARD_UP.load(Ordering::Acquire),
            app_active(),
            if LINK.load(Ordering::Acquire).is_null() { "off" } else { "running" },
            LINK_TICKS.load(Ordering::Acquire),
            PAN_ACTIVE.load(Ordering::Acquire),
            INTERACTIVE_N.load(Ordering::Acquire),
            keyboard_frame_str(wk)
        );
        if let Ok(q) = DIAG.lock() {
            for l in q.iter() {
                out.push_str(l);
                out.push('\n');
            }
        }
        out
    }

    pub fn diag_clear() {
        if let Ok(mut q) = DIAG.lock() {
            q.clear();
        }
    }

    extern "C-unwind" fn on_release_focus_hold(_this: &AnyObject, _cmd: Sel, _arg: *mut AnyObject) {
        // Inactive again before the delay ran (a banner, Control Center):
        // keep holding; the next DidBecomeActive schedules this again.
        if app_active() {
            release_focus_hold();
            if let Some(wk) = live_webview() {
                // The keyboard may only be back now (after the return).
                reapply_dismiss_if_shown(wk);
                if RETURN_FIX_ON.load(Ordering::Acquire) {
                    ping_page(wk, "settled");
                }
            }
        }
    }

    /// Registers the keyboard / app-active observers once per process.
    fn install_observers(webview_ptr: *mut std::ffi::c_void) {
        WEBVIEW.store(webview_ptr, Ordering::Release);
        if AnyClass::get(OBSERVER_CLASS_NAME).is_some() {
            return; // already observing; the pointer above is refreshed
        }
        let Some(mut builder) = ClassBuilder::new(OBSERVER_CLASS_NAME, class!(NSObject)) else {
            return;
        };
        unsafe {
            builder.add_method(
                sel!(k2KeyboardDidShow:),
                on_keyboard_did_show as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(sel!(k2ResetViewport:), on_reset as extern "C-unwind" fn(_, _, _));
            builder.add_method(
                sel!(k2WillResignActive:),
                on_will_resign_active as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(k2ReleaseFocusHold:),
                on_release_focus_hold as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(_webView:decidePolicyForFocusedElement:),
                decide_focus_policy as extern "C-unwind" fn(_, _, _, _) -> _,
            );
            builder.add_method(
                sel!(k2KeyboardDidHide:),
                on_keyboard_did_hide as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(k2KeyboardTick:),
                on_keyboard_tick as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(sel!(k2Pan:), on_pan as extern "C-unwind" fn(_, _, _));
            builder.add_method(
                sel!(k2KeyboardWillChange:),
                on_keyboard_will_change as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(k2KeyboardWillHide:),
                on_keyboard_will_hide as extern "C-unwind" fn(_, _, _),
            );
        }
        let cls = builder.register();
        unsafe {
            // Lives for the process (never released): the center keeps a
            // weak reference.
            let observer: *mut AnyObject = msg_send![cls, new];
            if observer.is_null() {
                return;
            }
            OBSERVER.store(observer, Ordering::Release);
            let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            if center.is_null() {
                return;
            }
            let none = std::ptr::null::<AnyObject>();
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2KeyboardDidShow:), name: UIKeyboardDidShowNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2KeyboardDidHide:), name: UIKeyboardDidHideNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2ResetViewport:), name: UIApplicationDidBecomeActiveNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2WillResignActive:), name: UIApplicationWillResignActiveNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2KeyboardWillChange:), name: UIKeyboardWillShowNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2KeyboardWillChange:), name: UIKeyboardWillChangeFrameNotification, object: none];
            let _: () = msg_send![center, addObserver: observer, selector: sel!(k2KeyboardWillHide:), name: UIKeyboardWillHideNotification, object: none];
        }
    }

    /// Disables WKWebView's native scroll view so web content handles all scrolling.
    pub fn setup(webview_ptr: *mut std::ffi::c_void) {
        unsafe {
            let wk: *mut AnyObject = webview_ptr.cast();

            // Settings → Themes' look (saved by `set_appearance`; Dark on
            // black until the page first sends one): keyboard, status bar
            // and the colour behind the page take the palette on screen
            // (src/appearance.rs).
            crate::appearance::ios::apply(webview_ptr, None);

            let scroll_view: *mut AnyObject = msg_send![wk, scrollView];
            let _: () = msg_send![scroll_view, setScrollEnabled: false];
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: 2i64]; // .never
            let _: () = msg_send![scroll_view, setBounces: false];

            // Kill the keyboard accessory bar for all web inputs.
            strip_accessory_bar(webview_ptr);

            // Re-pin the page on keyboard show/hide and app resume.
            install_observers(webview_ptr);
            install_input_delegate(webview_ptr.cast());
        }
    }
}

/// Re-applies the accessory-bar strip against the live WKWebView.
///
/// Tauri commands don't run on the main thread, but `with_webview` dispatches
/// its closure through the runtime's event loop, which IS the main thread on
/// iOS — so no raw-pointer stash is needed; we re-fetch the platform webview
/// each call. No-op on non-iOS targets. The page calls it as it loads
/// (src/lib/useViewportHeight.ts): a page reloaded after WebKit's content
/// process ended has a new content view, with the bar back.
#[tauri::command]
fn open_external_url(url: String, webview: tauri::WebviewWindow) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:"))
    {
        return Err("unsupported url".into());
    }
    #[cfg(target_os = "ios")]
    {
        let to_open = trimmed.clone();
        let slot = std::sync::Arc::new(std::sync::Mutex::new(Ok(())));
        let out = slot.clone();
        webview
            .with_webview(move |_wv| {
                *out.lock().expect("opener slot") = ios_open::open_url(&to_open);
            })
            .map_err(|e| e.to_string())?;
        return slot
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = webview;
        let _ = trimmed;
        Err("no native opener".into())
    }
}

#[cfg(target_os = "ios")]
mod ios_open {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::ffi::CString;

    pub fn open_url(url: &str) -> Result<(), String> {
        let c = CString::new(url).map_err(|_| "url")?;
        unsafe {
            let nsstr: *mut AnyObject =
                msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()];
            if nsstr.is_null() {
                return Err("nsstring".into());
            }
            let nsurl: *mut AnyObject = msg_send![class!(NSURL), URLWithString: nsstr];
            if nsurl.is_null() {
                return Err("nsurl".into());
            }
            let app: *mut AnyObject = msg_send![class!(UIApplication), sharedApplication];
            if app.is_null() {
                return Err("app".into());
            }
            // iOS 26 forces UIApplication.openURL(_:) to return false.
            // Use openURL:options:completionHandler: (completion may be nil).
            let opts: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
            let handler: *mut AnyObject = std::ptr::null_mut();
            let _: () = msg_send![
                app,
                openURL: nsurl,
                options: opts,
                completionHandler: handler
            ];
            Ok(())
        }
    }
}

/// The composer's height (px) as the scroll views' keyboardDismissPadding
/// (iOS 17+): an interactive dismiss drag starts at the composer's top.
/// Returns whether this iOS supports it (false elsewhere).
#[tauri::command]
fn ios_keyboard_dismiss_padding(px: f64, webview: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "ios")]
    {
        let supported = ios_keyboard::dismiss_padding_supported();
        if supported {
            let _ = webview.with_webview(move |wv| {
                ios_keyboard::set_dismiss_padding(wv.inner(), px);
            });
        }
        supported
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (px, webview);
        false
    }
}

/// Diagnostics: the keyboard drag recorder on / off (per-frame keyboard
/// frames during a sampled dismiss drag; src/lib/kbDragRecorder.ts).
#[tauri::command]
fn ios_keyboard_recorder(on: bool) -> bool {
    #[cfg(target_os = "ios")]
    {
        ios_keyboard::set_recording(on);
        true
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = on;
        false
    }
}

/// Let the page's next focus() raise the keyboard (once, shortly; see
/// `ios_keyboard::allow_next_focus`). False off iOS or when WebKit's
/// input delegate could not be set (then a plain focus is all there is).
#[tauri::command]
async fn ios_keyboard_allow_focus(webview: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "ios")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        let _ = webview.with_webview(move |_wv| {
            let _ = tx.send(ios_keyboard::allow_next_focus());
        });
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(false)
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = webview;
        false
    }
}

/// Diagnostics: keyboard events (src/lib/kbDiag.ts). `action`:
/// "report" → the log; "mark" → add `label`; "hold" → the return hold
/// on / off (`on`); "fix" → the return fix on / off (`on`); "clear".
/// Empty string off iOS.
#[tauri::command]
async fn ios_keyboard_diag(
    action: String,
    label: Option<String>,
    on: Option<bool>,
    webview: tauri::WebviewWindow,
) -> String {
    #[cfg(target_os = "ios")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let _ = webview.with_webview(move |wv| {
            let ptr = wv.inner();
            let out = match action.as_str() {
                "report" => ios_keyboard::diag_report(ptr),
                "mark" => {
                    ios_keyboard::diag_mark(ptr, label.as_deref().unwrap_or(""));
                    String::new()
                }
                "hold" => {
                    ios_keyboard::set_return_hold(on.unwrap_or(true));
                    String::new()
                }
                "fix" => {
                    ios_keyboard::set_return_fix(on.unwrap_or(true));
                    String::new()
                }
                "clear" => {
                    ios_keyboard::diag_clear();
                    String::new()
                }
                _ => String::new(),
            };
            let _ = tx.send(out);
        });
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or_default()
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (action, label, on, webview);
        String::new()
    }
}

/// Settings → Themes: the mode (`light` | `dark` | `auto`), the page
/// colour shown now (`bg`), and each side's page colour (`darkBg`,
/// `lightBg`) and palette scheme (`darkScheme`, `lightScheme`: `light` |
/// `dark`). The windows and the web view take the scheme of the palette on
/// screen (under Auto, by the iPhone's appearance, which native reads and
/// then tells the page), saved natively so the next launch starts in it
/// (src/appearance.rs). src/theme/nativeAppearance.ts calls it on iOS
/// only; false elsewhere (Android's look is another owner's).
#[tauri::command]
fn set_appearance(
    mode: String,
    bg: Option<String>,
    dark_bg: Option<String>,
    light_bg: Option<String>,
    dark_scheme: Option<String>,
    light_scheme: Option<String>,
    webview: tauri::WebviewWindow,
) -> bool {
    #[cfg(target_os = "ios")]
    {
        let Some(m) = appearance::Mode::parse(&mode) else {
            return false;
        };
        let a = appearance::Appearance::from_strs(
            appearance::ios::current(),
            appearance::Strs {
                mode: Some(m.as_str()),
                dark_bg: dark_bg.as_deref(),
                light_bg: light_bg.as_deref(),
                dark_scheme: dark_scheme.as_deref(),
                light_scheme: light_scheme.as_deref(),
            },
        );
        appearance::ios::set(a);
        let now = bg.as_deref().and_then(appearance::parse_hex);
        let _ = webview.with_webview(move |wv| {
            appearance::ios::apply(wv.inner(), now);
            // Under Auto the page picks its side by this: its media query
            // reports the override now, not the iPhone.
            appearance::ios::tell_page(true);
        });
        true
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (mode, bg, dark_bg, light_bg, dark_scheme, light_scheme, webview);
        false
    }
}

#[tauri::command]
fn ios_strip_accessory_bar(webview: tauri::WebviewWindow) {
    #[cfg(target_os = "ios")]
    {
        let _ = webview.with_webview(|wv| {
            ios_keyboard::strip_accessory_bar(wv.inner());
            // Re-assert the look: a window/scene created after startup
            // (e.g. iPad second scene) gets it on first input focus, and
            // the keyboard about to show takes the iPhone's appearance as
            // it is now (iOS 15–16 hear no trait change while active).
            appearance::ios::refresh(wv.inner());
        });
    }
    #[cfg(not(target_os = "ios"))]
    let _ = webview;
}

/// The APNs environment this build's push token belongs to. Xcode Debug
/// signs with the `.debug` entitlements (`aps-environment` development);
/// Release / the App Store archive signs production. Tauri's Xcode build
/// script compiles Rust with the matching cargo profile, so
/// `debug_assertions` follows the Xcode configuration. Push registration
/// sends it only to a daemon advertising `push-environment-v1`.
#[tauri::command]
fn aps_environment() -> &'static str {
    if cfg!(debug_assertions) {
        "development"
    } else {
        "production"
    }
}


/// Pair links (K2 0.46.4 `companion-pairing-v1`): `k2companion://pair…` and
/// the universal link `https://<label>.k2.dev/pair#…` open the app. While it
/// runs, tao turns them into `RunEvent::Opened`. On a cold launch the scene
/// path hands them only to the scene's connection options, which tao reads
/// for nothing, so `hook_launch_urls` wraps tao's `AppDelegate`
/// `application:configurationForConnectingSceneSession:options:` (it gets
/// the same options) to keep them. Either way they wait here until the
/// page takes them (`take_open_urls`); `k2-open-url` says one arrived.
#[cfg(target_os = "ios")]
mod ios_links {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{msg_send, sel};
    use std::ffi::CStr;
    use std::os::raw::c_char;
    use std::sync::{Mutex, OnceLock};

    static PENDING: Mutex<Vec<String>> = Mutex::new(Vec::new());
    static ORIGINAL: OnceLock<usize> = OnceLock::new();

    pub fn push(urls: impl IntoIterator<Item = String>) {
        if let Ok(mut p) = PENDING.lock() {
            for u in urls {
                if !p.contains(&u) {
                    p.push(u);
                }
            }
        }
    }

    pub fn take() -> Vec<String> {
        PENDING.lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default()
    }

    unsafe fn ns_string(s: *mut AnyObject) -> Option<String> {
        if s.is_null() {
            return None;
        }
        let bytes: *const c_char = msg_send![s, UTF8String];
        if bytes.is_null() {
            return None;
        }
        Some(CStr::from_ptr(bytes).to_string_lossy().into_owned())
    }

    unsafe fn url_string(url: *mut AnyObject) -> Option<String> {
        if url.is_null() {
            return None;
        }
        ns_string(msg_send![url, absoluteString])
    }

    /// Each object of an NSSet (or nothing).
    unsafe fn set_items(set: *mut AnyObject) -> Vec<*mut AnyObject> {
        if set.is_null() {
            return Vec::new();
        }
        let all: *mut AnyObject = msg_send![set, allObjects];
        if all.is_null() {
            return Vec::new();
        }
        let n: usize = msg_send![all, count];
        (0..n).map(|i| msg_send![all, objectAtIndex: i]).collect()
    }

    type ConfigFn = unsafe extern "C-unwind" fn(
        *mut AnyObject,
        Sel,
        *mut AnyObject,
        *mut AnyObject,
        *mut AnyObject,
    ) -> *mut AnyObject;

    unsafe extern "C-unwind" fn config_for_scene(
        this: *mut AnyObject,
        cmd: Sel,
        app: *mut AnyObject,
        session: *mut AnyObject,
        options: *mut AnyObject,
    ) -> *mut AnyObject {
        if !options.is_null() {
            let mut urls = Vec::new();
            for ctx in set_items(msg_send![options, URLContexts]) {
                if let Some(u) = url_string(msg_send![ctx, URL]) {
                    urls.push(u);
                }
            }
            for activity in set_items(msg_send![options, userActivities]) {
                if let Some(u) = url_string(msg_send![activity, webpageURL]) {
                    urls.push(u);
                }
            }
            push(urls);
        }
        match ORIGINAL.get() {
            Some(&orig) => {
                let f: ConfigFn = std::mem::transmute(orig);
                f(this, cmd, app, session, options)
            }
            None => std::ptr::null_mut(),
        }
    }

    /// Wrap tao's scene configuration once, after the event loop declared
    /// `AppDelegate` and before `UIApplicationMain` runs.
    pub fn hook_launch_urls() {
        if ORIGINAL.get().is_some() {
            return;
        }
        let Some(cls) = AnyClass::get(c"AppDelegate") else {
            return;
        };
        let Some(method) =
            cls.instance_method(sel!(application:configurationForConnectingSceneSession:options:))
        else {
            return;
        };
        unsafe {
            let new: Imp = std::mem::transmute(config_for_scene as ConfigFn);
            let old = method.set_implementation(new);
            let _ = ORIGINAL.set(old as usize);
        }
    }
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod voice;

/// The servers' addresses (id → base URL) for the voice join, whenever the
/// webview's servers change. Nothing off iOS.
#[tauri::command]
fn voice_hosts(_app: tauri::AppHandle, _hosts: std::collections::HashMap<String, String>) {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        voice::set_hosts(&_app.state::<voice::Native>(), _hosts);
    }
}

/// The voice call's recording notice as of now (`null`: none), for a
/// webview waking after the event went by. Null off iOS.
#[tauri::command]
fn voice_consent(_app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        if let Some(control) = _app.try_state::<tauri_plugin_sew_voice::VoiceControl>() {
            return voice::consent_now(&control);
        }
    }
    serde_json::Value::Null
}

/// The last voice join's call ids (`{room, dm, callId, sewCallId}`: K2's
/// `vc_…` id for session/leave, Sew's for cancel and ring again; a voice
/// room's has `dm: null`), or `null` (no join yet, or off iOS). For a
/// webview that missed `k2-voice://dm-call`.
#[tauri::command]
fn voice_dm_call(_app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        return voice::dm_call_now(&_app.state::<voice::Native>());
    }
    #[allow(unreachable_code)]
    serde_json::Value::Null
}

/// Why the last call ended when K2 left it itself (a held re-join nobody
/// answered: `recording_consent_timeout`), or `device_enrolment_refused`
/// when Sew refused this join's device enrolment; `null` otherwise, and
/// off iOS.
#[tauri::command]
fn voice_ended_why(_app: tauri::AppHandle) -> Option<String> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        return voice::ended_why(&_app.state::<voice::Native>()).map(str::to_owned);
    }
    #[allow(unreachable_code)]
    None
}

/// Whom the call's picture shows (the PiP sink's last switch: `{member_id,
/// track}`), for a call screen opened after the event; `null` otherwise
/// and off iOS.
#[tauri::command]
fn voice_pip_speaker(_app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        return voice::pip_speaker(&_app.state::<voice::Native>());
    }
    #[allow(unreachable_code)]
    serde_json::Value::Null
}

/// The iPhone screen share now (`{armed, active}`: the broadcast extension's
/// ring is ready; the screen is being shared), for a call screen opened
/// after `k2-voice://screen`; both false off iOS.
#[tauri::command]
fn voice_screen(_app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        return voice::screen_view(&_app.state::<voice::Native>());
    }
    #[allow(unreachable_code)]
    {
        serde_json::json!({ "armed": false, "active": false })
    }
}

/// The call screen's self-view tile is shown (`tile`) and your camera is on
/// or paused (`camera`): the native self-view's sink opens while both are
/// true in a call (voice/self_view.rs). Answers whether this shell draws the
/// self-view natively (iOS); false elsewhere, where the page keeps its own.
#[tauri::command]
fn voice_self_view(_app: tauri::AppHandle, tile: bool, camera: bool) -> bool {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        voice::set_self_view(&_app.state::<voice::Native>(), tile, camera);
        return true;
    }
    #[allow(unreachable_code)]
    {
        let _ = (tile, camera);
        false
    }
}

/// "Join with camera": the voice plugin's join with the camera on, as a
/// video call in CallKit. Rejects as the plugin's `join` does
/// (`{code, detail}`); `video_unsupported` off iOS.
#[tauri::command]
async fn voice_join_camera(
    _app: tauri::AppHandle,
    target: String,
    room: String,
) -> Result<serde_json::Value, serde_json::Value> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        let control = _app.state::<tauri_plugin_sew_voice::VoiceControl>().inner().clone();
        let native = _app.state::<voice::Native>().inner().clone();
        return voice::join_with_camera(&control, &native, target, room)
            .await
            .map_err(|e| serde_json::to_value(e).unwrap_or(serde_json::Value::Null));
    }
    #[allow(unreachable_code)]
    {
        let _ = (target, room);
        Err(serde_json::json!({ "code": "video_unsupported", "detail": null }))
    }
}

/// Open the call's event feed on `server` (K2 0.46.17
/// `/_k2/voice/sew/feed`, voice/feed.rs), closing any other: its number,
/// whose `k2-voice://feed` events follow. `None` with no address or token
/// for that server, and off iOS.
#[tauri::command]
async fn voice_feed_open(_app: tauri::AppHandle, server: String) -> Option<u64> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        let native = _app.state::<voice::Native>().inner().clone();
        return voice::feed::open(&native, server).await;
    }
    #[allow(unreachable_code)]
    {
        let _ = server;
        None
    }
}

/// Close the call's event feed. Nothing off iOS.
#[tauri::command]
fn voice_feed_close() {
    #[cfg(target_os = "ios")]
    voice::feed::close();
}

/// The last call events as text, for "Send call log" (codes only: no
/// tokens, addresses or names). Empty off iOS.
#[tauri::command]
fn voice_note(_app: tauri::AppHandle, words: Vec<String>) {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        voice::note_from_page(&_app.state::<voice::Native>(), &words);
    }
    #[cfg(not(target_os = "ios"))]
    let _ = words;
}

#[tauri::command]
fn voice_call_log(_app: tauri::AppHandle) -> String {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        let version = _app.package_info().version.to_string();
        return voice::call_log_text(&_app.state::<voice::Native>(), &version);
    }
    #[allow(unreachable_code)]
    String::new()
}

/// Pair links that opened the app and the page has not taken yet (oldest
/// first; each is handed over once). Android's wait in the k2-push plugin
/// (`takeOpenUrls`). Empty on desktop.
#[tauri::command]
async fn take_open_urls(_app: tauri::AppHandle) -> Vec<String> {
    #[cfg(target_os = "ios")]
    {
        ios_links::take()
    }
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_k2_push::K2PushExt;
        _app.k2_push()
            .native_async("takeOpenUrls", serde_json::json!({}))
            .await
            .ok()
            .and_then(|v| serde_json::from_value(v.get("urls")?.clone()).ok())
            .unwrap_or_default()
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        Vec::new()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before any window exists: each window takes the saved light/dark as
    // it becomes visible (no light frame for a dark user at launch).
    #[cfg(target_os = "ios")]
    appearance::ios::install_early();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_k2_push::init());
    // Voice rooms (4.2.0): after k2-push, whose native side it uses.
    #[cfg(target_os = "ios")]
    let voice_native = voice::Native::default();
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(voice::plugin(&voice_native)).manage(voice_native.clone());
    let app = builder
        // Gardens contract §10: K2's sealed-frame guard, at document start in
        // every frame. It does nothing in the top frame.
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("k2-frame-guard")
                .js_init_script_on_all_frames(include_str!("sealed-frame-guard.js").to_string())
                .build(),
        )
        .setup(move |app| {
            #[cfg(target_os = "ios")]
            voice::start(app.handle(), &voice_native);
            #[cfg(target_os = "ios")]
            {
                use tauri::Manager;
                if let Some(webview) = app.get_webview_window("main") {
                    let _ = webview.with_webview(|wv| {
                        ios_keyboard::setup(wv.inner());
                    });
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_appearance,
            ios_strip_accessory_bar,
            ios_keyboard_dismiss_padding,
            ios_keyboard_recorder,
            ios_keyboard_diag,
            ios_keyboard_allow_focus,
            open_external_url,
            aps_environment,
            take_open_urls,
            voice_hosts,
            voice_consent,
            voice_ended_why,
            voice_dm_call,
            voice_call_log,
            voice_note,
            voice_join_camera,
            voice_pip_speaker,
            voice_screen,
            voice_self_view,
            voice_feed_open,
            voice_feed_close
        ])
        .build(tauri::generate_context!())
        .expect("error while building K2 Companion");
    #[cfg(target_os = "ios")]
    ios_links::hook_launch_urls();
    app.run(|_handle, _event| {
        #[cfg(target_os = "ios")]
        if let tauri::RunEvent::Opened { urls } = _event {
            use tauri::Emitter;
            ios_links::push(urls.into_iter().map(|u| u.to_string()));
            let _ = _handle.emit("k2-open-url", ());
        }
    });
}
