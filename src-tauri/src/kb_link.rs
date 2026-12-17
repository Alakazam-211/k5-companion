//! The keyboard display link's guards and the keyboard-up bookkeeping,
//! platform-free (tested on the host). Nothing the keyboard set up may
//! outlive it: the dismiss sampler's display link stops on every path
//! here, and a DidShow that arrives after its keyboard already started
//! hiding does not mark it up again.

/// Why the dismiss sampler's display link stopped (the log's `why=`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopWhy {
    /// A Will* notification: the keyboard animates on its own.
    Will,
    /// DidHide.
    Hide,
    /// The sampler: pan over and the keyboard still.
    Idle,
    /// The recorder's release tail ran out.
    Tail,
    /// No live web view.
    NoWebView,
    /// Ran too long (see `over_cap`).
    Cap,
}

impl StopWhy {
    pub fn as_str(self) -> &'static str {
        match self {
            StopWhy::Will => "will",
            StopWhy::Hide => "hide",
            StopWhy::Idle => "idle",
            StopWhy::Tail => "tail",
            StopWhy::NoWebView => "nowk",
            StopWhy::Cap => "cap",
        }
    }

    /// Happens about once per pan (rate-limited in the log); the others
    /// are rare and always logged.
    pub fn per_pan(self) -> bool {
        matches!(self, StopWhy::Will | StopWhy::Idle | StopWhy::Tail)
    }
}

/// After this long (ms) a run stops unless the keyboard is up.
pub const SOFT_CAP_MS: f64 = 2000.0;
/// After this long (ms) a run stops whatever the state.
pub const HARD_CAP_MS: f64 = 10_000.0;
/// Smaller overlaps (px) are no keyboard.
pub const UP_EPS: f64 = 0.5;

/// Should a running link stop for its age? `elapsed_ms` since it started,
/// `tail` = a recorder tail is set (it ends at its own deadline),
/// `overlap` = this frame's keyboard reading, `pan_active` and `kb_up` =
/// the flags. The keyboard counts as up when this frame's reading says so,
/// or while a finger is dragging it (it may sit at the bottom edge, still
/// owned by the drag, until the finger lifts).
pub fn over_cap(
    elapsed_ms: f64,
    tail: bool,
    overlap: Option<f64>,
    pan_active: bool,
    kb_up: bool,
) -> bool {
    if !elapsed_ms.is_finite() || elapsed_ms > HARD_CAP_MS {
        return true;
    }
    let fresh_up = overlap.map_or(false, |o| o.is_finite() && o > UP_EPS) || (pan_active && kb_up);
    elapsed_ms > SOFT_CAP_MS && !tail && !fresh_up
}

/// A recorder tail still pending when the keyboard has gone (DidHide)
/// ends this many ms later at the latest.
pub const TAIL_CAP_AFTER_HIDE_MS: u64 = 200;

/// The order of the keyboard's Will* notifications: did a hide (a Will*
/// that leaves no keyboard) come after the latest show?
#[derive(Debug, Default, Clone, Copy)]
pub struct ShowSeq {
    seq: u64,
    last_show: u64,
    last_hide: u64,
}

impl ShowSeq {
    /// One Will*: `show` = it ends with the keyboard covering the view.
    pub fn will(&mut self, show: bool) {
        self.seq += 1;
        if show {
            self.last_show = self.seq;
        } else {
            self.last_hide = self.seq;
        }
    }

    pub fn hide_after_show(&self) -> bool {
        self.last_hide > self.last_show
    }

    /// On DidShow: is the keyboard up? Yes unless a hide came after the
    /// latest show, in which case only a reading taken now (`fresh`) can
    /// say so. False: stale (log it, leave the flag alone).
    pub fn did_show_up(&self, fresh: Option<f64>) -> bool {
        !self.hide_after_show() || fresh.map_or(false, |o| o.is_finite() && o > UP_EPS)
    }
}

/// At most one log line per `MIN_GAP_MS`; counts what it held back.
#[derive(Debug, Default, Clone, Copy)]
pub struct RateGate {
    last_ms: Option<f64>,
    skipped: u32,
}

impl RateGate {
    pub const MIN_GAP_MS: f64 = 1000.0;

    /// Some(lines held back since the last one) when a line may go now.
    pub fn allow(&mut self, now_ms: f64) -> Option<u32> {
        match self.last_ms {
            Some(last) if now_ms - last < Self::MIN_GAP_MS && now_ms >= last => {
                self.skipped = self.skipped.saturating_add(1);
                None
            }
            _ => {
                self.last_ms = Some(now_ms);
                Some(std::mem::take(&mut self.skipped))
            }
        }
    }
}

/// " (+N skipped)" after a gated line, empty when none were.
pub fn skipped_suffix(skipped: u32) -> String {
    if skipped > 0 {
        format!(" (+{} skipped)", skipped)
    } else {
        String::new()
    }
}

pub fn start_line(up: bool, pan: bool, rec: bool, skipped: u32) -> String {
    format!(
        "kb link start · up={} pan={} rec={}{}",
        up,
        pan,
        rec,
        skipped_suffix(skipped)
    )
}

pub fn stop_line(why: StopWhy, ticks: u64, ms: f64, skipped: u32) -> String {
    let ms = if ms.is_finite() { ms.max(0.0) } else { 0.0 };
    format!(
        "kb link stop · why={} ticks={} ms={:.0}{}",
        why.as_str(),
        ticks,
        ms,
        skipped_suffix(skipped)
    )
}

/// What one walk over the web view's scroll views does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalkMode {
    /// Keyboard up: interactive dismiss, the pan target, the padding.
    Apply,
    /// Keyboard gone: all of that undone.
    Reset,
}

/// Size slack (pt) when telling whether content overflows its view.
pub const OVERFLOW_EPS: f64 = 1.0;

/// A scroll view that scrolls only sideways (a strip of keys or chips
/// over the keyboard): its content is wider than it, never taller. The
/// apply walk leaves these without interactive dismiss. UIKit's
/// interactive dismiss follows the finger's height, not the scroll's
/// direction, and a strip sits in the dismiss zone right above the
/// keyboard (inside `keyboardDismissPadding`), so with it a sideways
/// scroll there drags the keyboard down and closes it. A vertical list is
/// untouched, as is a view that can't scroll at all. Non-finite sizes
/// (a view mid-teardown) are not sideways-only.
pub fn sideways_only(content_w: f64, content_h: f64, bounds_w: f64, bounds_h: f64) -> bool {
    if ![content_w, content_h, bounds_w, bounds_h].iter().all(|v| v.is_finite()) {
        return false;
    }
    content_w > bounds_w + OVERFLOW_EPS && content_h <= bounds_h + OVERFLOW_EPS
}

/// `n` = scroll views changed by the walk, `seen` = scroll views found.
pub fn walk_line(mode: WalkMode, n: usize, seen: usize) -> String {
    format!(
        "kb dismiss {} n={} seen={}",
        match mode {
            WalkMode::Apply => "apply",
            WalkMode::Reset => "reset",
        },
        n,
        seen
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hard_cap_stops_whatever_the_state() {
        assert!(over_cap(10_001.0, true, Some(336.0), true, true));
        assert!(!over_cap(9_999.0, true, Some(336.0), true, true));
        assert!(over_cap(f64::NAN, false, Some(336.0), true, true));
    }

    #[test]
    fn the_soft_cap_stops_a_run_with_no_keyboard_and_no_tail() {
        // Keyboard gone, no tail, no drag: stop after 2 s.
        assert!(!over_cap(1_999.0, false, Some(0.0), false, false));
        assert!(over_cap(2_001.0, false, Some(0.0), false, false));
        assert!(over_cap(2_001.0, false, None, false, false));
        // A stale "up" flag alone does not keep it running.
        assert!(over_cap(2_001.0, false, Some(0.0), false, true));
        // Nor a stuck pan flag alone.
        assert!(over_cap(2_001.0, false, Some(0.0), true, false));
    }

    #[test]
    fn the_soft_cap_spares_a_keyboard_that_is_up_or_being_dragged_or_a_tail() {
        assert!(!over_cap(5_000.0, false, Some(336.0), false, true));
        assert!(!over_cap(5_000.0, false, Some(0.0), true, true));
        assert!(!over_cap(5_000.0, true, Some(0.0), false, false));
        assert!(!over_cap(5_000.0, false, Some(f64::NAN), true, true));
        assert!(over_cap(5_000.0, false, Some(f64::NAN), false, false));
    }

    #[test]
    fn did_show_trusts_the_latest_will() {
        let mut s = ShowSeq::default();
        // No Will* at all: a DidShow is believed.
        assert!(s.did_show_up(None));
        s.will(true);
        assert!(s.did_show_up(None));
        // WillShow, WillHide, DidShow: stale.
        s.will(false);
        assert!(s.hide_after_show());
        assert!(!s.did_show_up(None));
        assert!(!s.did_show_up(Some(0.0)));
        // ...unless the keyboard is there right now.
        assert!(s.did_show_up(Some(336.0)));
        // Shown again after the hide: up.
        s.will(true);
        assert!(s.did_show_up(None));
    }

    #[test]
    fn a_frame_change_to_nothing_counts_as_a_hide() {
        let mut s = ShowSeq::default();
        s.will(true);
        s.will(true); // WillChangeFrame, still up
        assert!(!s.hide_after_show());
        s.will(false); // WillChangeFrame off screen
        assert!(s.hide_after_show());
    }

    #[test]
    fn the_gate_lets_one_line_a_second_and_counts_the_rest() {
        let mut g = RateGate::default();
        assert_eq!(g.allow(0.0), Some(0));
        assert_eq!(g.allow(10.0), None);
        assert_eq!(g.allow(999.0), None);
        assert_eq!(g.allow(1_000.0), Some(2));
        assert_eq!(g.allow(2_500.0), Some(0));
        // A clock that went backwards does not lock the gate.
        assert_eq!(g.allow(100.0), Some(0));
    }

    #[test]
    fn the_lines_carry_counts_only() {
        assert_eq!(
            start_line(true, true, false, 0),
            "kb link start · up=true pan=true rec=false"
        );
        assert_eq!(
            stop_line(StopWhy::Cap, 600, 10_012.4, 0),
            "kb link stop · why=cap ticks=600 ms=10012"
        );
        assert_eq!(
            stop_line(StopWhy::Idle, 30, 512.0, 3),
            "kb link stop · why=idle ticks=30 ms=512 (+3 skipped)"
        );
        assert_eq!(
            stop_line(StopWhy::NoWebView, 1, f64::NAN, 0),
            "kb link stop · why=nowk ticks=1 ms=0"
        );
        assert_eq!(walk_line(WalkMode::Apply, 3, 3), "kb dismiss apply n=3 seen=3");
        assert_eq!(walk_line(WalkMode::Reset, 2, 3), "kb dismiss reset n=2 seen=3");
    }

    #[test]
    fn a_sideways_strip_is_left_out_of_interactive_dismiss() {
        // A key strip: 900pt of keys in a 390 × 36 view.
        assert!(sideways_only(900.0, 36.0, 390.0, 36.0));
        // Sub-point rounding of the height still counts as not scrolling.
        assert!(sideways_only(900.0, 36.5, 390.0, 36.0));
        // A chat list (scrolls down) keeps interactive dismiss, even when
        // something in it is also wider.
        assert!(!sideways_only(390.0, 4_000.0, 390.0, 600.0));
        assert!(!sideways_only(900.0, 4_000.0, 390.0, 600.0));
        // Fits both ways (nothing to scroll): unchanged.
        assert!(!sideways_only(390.0, 600.0, 390.0, 600.0));
        assert!(!sideways_only(390.5, 36.0, 390.0, 36.0));
        // A torn-down view's junk sizes: unchanged.
        assert!(!sideways_only(f64::NAN, 36.0, 390.0, 36.0));
        assert!(!sideways_only(900.0, 36.0, f64::INFINITY, 36.0));
    }

    #[test]
    fn only_the_frequent_stops_are_per_pan() {
        for w in [StopWhy::Will, StopWhy::Idle, StopWhy::Tail] {
            assert!(w.per_pan());
        }
        for w in [StopWhy::Hide, StopWhy::NoWebView, StopWhy::Cap] {
            assert!(!w.per_pan());
        }
    }
}
