#![cfg_attr(not(target_os = "ios"), allow(dead_code))]
//! The native self-view: your own camera on the call screen's tile, about
//! one frame behind the camera, instead of the webview's path (VP8 encode,
//! the bridge, a WebCodecs decode).
//!
//! Sew's native sink on `local:camera` (plugin 0.9.3) hands over each camera
//! frame as captured: the OS's own CVPixelBuffer from the camera's pool,
//! upright, never mirrored, with the camera's facing. It never opens the
//! camera itself. Each frame goes to K2SelfView.swift (k2-push
//! `selfview::frame`) with its mirror flag (the front camera) and its
//! discontinuity (after an open, a pause or a flip: the layer flushes).
//!
//! When the sink is open ([`SelfPlan`]): in a call, while the webview shows
//! your tile on the call screen and your camera is on or paused
//! (`voice_self_view {tile, camera}`). It closes when the camera stops, the
//! call ends or the tile goes. Opening and closing run on a thread of their
//! own ([`self_loop`]): the voice listener can't call [`VoiceControl`]
//! (it runs under the plugin's lock), so it and the command only queue.
//!
//! Buffer lifetime: the pointer is borrowed from the sink's event, which
//! lives for the whole consumer call; Swift takes its own retain (ARC)
//! before returning and releases it once the layer is done. Nothing here
//! retains or releases.
//!
//! The call log gets a `camera self_view` line every [`STATS_EVERY`] while
//! the sink is open: Sew's `frames_in` (the camera's frames the sink took)
//! against `frames_out` and the drops, so a TestFlight log shows the camera
//! pool's pressure.
//!
//! The camera's own preview (feature `self-preview`, off until Sew's crates
//! carry the events): the frame path above still costs a frame or more, so
//! when Sew's sink says `PreviewReady {preview, generation}` the main thread
//! makes an AVCaptureVideoPreviewLayer on the camera's own session
//! (`new_preview_layer`) and K2SelfView shows it over the frames, drawn by
//! the system straight from the camera; the frames stay the fallback.
//! `PreviewGone {generation}` takes it down. Sew sends no Gone when we close
//! the sink, so closing takes it down itself. Which generation is up is
//! [`PreviewPlan`]'s (pure, tested without the feature). With the feature
//! the stats line also gives each window's capture age (capture to this
//! consumer, from `VideoFrame::host_time`) and whether the preview is up.
//!
//! One layer per camera source: attaching a layer reconfigures the camera's
//! session for a moment (a hitch remote viewers see too), so a closed sink
//! doesn't throw its layer away. K2SelfView keeps it, out of the tree, with
//! its generation; the next sink gets the live `PreviewReady` again, and for
//! the same generation the main thread puts the kept layer back
//! (`selfview::preview_reuse`) instead of making one. Another generation
//! (a flip, a reopen: a new session) makes a new layer and the kept one
//! goes; so do its `PreviewGone` and the end of the call.

use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use tauri::Manager;
use tauri_plugin_k2_push::selfview;
use tauri_plugin_sew_voice::native::{
    CameraFeed, NativePayload, NativeSink, NativeSinkStats, NativeSinkTarget, NativeVideoConsumer, NativeVideoEvent,
};
use tauri_plugin_sew_voice::VoiceControl;

use super::{code, pixel_buffer, pts_90k, Native};

/// Sew's self-view track (`tauri_plugin_sew_voice::video::LOCAL_CAMERA`).
pub const LOCAL_CAMERA: &str = "local:camera";

/// How often an open sink notes its counts in the call log.
pub const STATS_EVERY: Duration = Duration::from_secs(5);

/// What [`self_loop`] hears, in order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToSelf {
    /// The call screen shows your tile (the webview's `tile`).
    Tile(bool),
    /// Your camera is on or paused (the webview's `camera`, from the kit's
    /// `local_video`).
    Camera(bool),
    /// In a call (connecting, connected, reconnecting), or not any more.
    Call(bool),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelfAct {
    Open,
    Close,
}

/// Whether the self-view sink should be open, and whether it is.
#[derive(Debug, Default)]
pub struct SelfPlan {
    tile: bool,
    camera: bool,
    call: bool,
    open: bool,
}

impl SelfPlan {
    pub fn next(&mut self, msg: ToSelf) -> Option<SelfAct> {
        match msg {
            ToSelf::Tile(on) => self.tile = on,
            ToSelf::Camera(on) => self.camera = on,
            ToSelf::Call(on) => self.call = on,
        }
        self.want()
    }

    fn want(&self) -> Option<SelfAct> {
        match (self.tile && self.camera && self.call, self.open) {
            (true, false) => Some(SelfAct::Open),
            (false, true) => Some(SelfAct::Close),
            _ => None,
        }
    }

    /// What `act` did (`ok`: an open opened). A refused open tries again on
    /// the next message that still wants it.
    pub fn done(&mut self, act: SelfAct, ok: bool) {
        self.open = act == SelfAct::Open && ok;
    }

    pub fn is_open(&self) -> bool {
        self.open
    }
}

/// What [`self_loop`] does, so tests can stand in.
pub trait SelfOps {
    /// True when the sink opened.
    fn open(&mut self) -> bool;
    /// Drop the sink.
    fn close(&mut self);
    /// Every [`STATS_EVERY`] while open: the call log's counts.
    fn tick(&mut self);
}

/// The self-view sink's own thread, until every sender is gone (then an
/// open sink is closed).
pub fn self_loop(ops: &mut impl SelfOps, rx: mpsc::Receiver<ToSelf>, every: Duration) {
    let mut plan = SelfPlan::default();
    loop {
        match rx.recv_timeout(every) {
            Ok(msg) => {
                let Some(act) = plan.next(msg) else { continue };
                let ok = match act {
                    SelfAct::Open => ops.open(),
                    SelfAct::Close => {
                        ops.close();
                        true
                    }
                };
                plan.done(act, ok);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if plan.is_open() {
                    ops.tick();
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if plan.is_open() {
                    ops.close();
                }
                return;
            }
        }
    }
}

/// Start the thread; its sender goes to `native`.
pub fn start(native: &Native) -> mpsc::Sender<ToSelf> {
    let (tx, rx) = mpsc::channel();
    let mut sink = SelfViewSink {
        native: native.clone(),
        sink: None,
        counts: Arc::new(SelfCounts::default()),
        #[cfg(feature = "self-preview")]
        preview: Arc::default(),
    };
    std::thread::Builder::new()
        .name("k2-self-view".into())
        .spawn(move || self_loop(&mut sink, rx, STATS_EVERY))
        .expect("the self-view thread starts");
    tx
}

/// The listener's state as [`ToSelf::Call`]: a live call (connecting,
/// connected, reconnecting), not one held for a recording answer or over.
pub fn in_call(state: &tauri_plugin_sew_voice::CallState) -> bool {
    use tauri_plugin_sew_voice::CallState;
    matches!(state, CallState::Connecting | CallState::Connected | CallState::Reconnecting { .. })
}

/// What the consumer handed Swift, for the call log.
#[derive(Debug, Default)]
pub struct SelfCounts {
    /// Frames to K2SelfView.
    pub shown: AtomicU64,
    /// Camera frames with no CVPixelBuffer (CPU planes): not shown.
    pub no_buffer: AtomicU64,
    pub discontinuities: AtomicU64,
    pub mirrored: AtomicU64,
    /// The feed now: 0 off, 1 live, 2 paused.
    pub feed: AtomicU8,
    /// Swift holds the camera's preview layer now.
    #[cfg(feature = "self-preview")]
    pub preview_live: std::sync::atomic::AtomicBool,
    /// Preview layers made and handed to Swift.
    #[cfg(feature = "self-preview")]
    pub preview_layers: AtomicU64,
    /// A Ready that put Swift's kept layer back (no new layer made).
    #[cfg(feature = "self-preview")]
    pub preview_reused: AtomicU64,
    /// `new_preview_layer` refused (its error is in the call log).
    #[cfg(feature = "self-preview")]
    pub preview_failed: AtomicU64,
    /// This window's capture ages (frames with a `host_time`).
    #[cfg(feature = "self-preview")]
    pub capture_age: std::sync::Mutex<AgeWindow>,
}

impl SelfCounts {
    fn feed_name(&self) -> &'static str {
        match self.feed.load(Ordering::Relaxed) {
            1 => "live",
            2 => "paused",
            _ => "off",
        }
    }
}

/// The call log's line: Sew's sink counters and ours (counts only).
#[cfg_attr(not(feature = "self-preview"), allow(clippy::let_and_return))]
pub fn stats_line(stats: &NativeSinkStats, counts: &SelfCounts) -> String {
    let n = |a: &AtomicU64| a.load(Ordering::Relaxed);
    let line = format!(
        "camera self_view feed={} frames_in={} frames_out={} fps={:.1} dropped_queue_full={} consumer_us_avg={} shown={} no_buffer={} discontinuities={} mirrored={}",
        counts.feed_name(),
        stats.frames_in,
        stats.frames_out,
        stats.fps,
        stats.dropped_queue_full,
        stats.consumer_us_avg,
        n(&counts.shown),
        n(&counts.no_buffer),
        n(&counts.discontinuities),
        n(&counts.mirrored),
    );
    // The capture ages are this window's: taken (and cleared) per line.
    #[cfg(feature = "self-preview")]
    let line = line
        + &preview_words(
            counts.preview_live.load(Ordering::Relaxed),
            n(&counts.preview_layers),
            n(&counts.preview_reused),
            n(&counts.preview_failed),
            counts.capture_age.lock().unwrap_or_else(|e| e.into_inner()).take(),
        );
    line
}

/// The stats line's preview words (feature `self-preview`): whether the
/// camera's preview layer is up, the layers made, kept layers put back and
/// layers refused, and the window's capture age (capture to this consumer)
/// in µs.
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
pub fn preview_words(live: bool, layers: u64, reused: u64, failed: u64, age: Option<AgeSummary>) -> String {
    let mut s = format!(
        " preview={} preview_layers={layers} preview_reused={reused} preview_failed={failed}",
        if live { "live" } else { "off" }
    );
    match age {
        Some(a) => s.push_str(&format!(
            " capture_age_n={} capture_age_us_p50={} capture_age_us_p95={} capture_age_us_max={}",
            a.n,
            a.p50_ns / 1_000,
            a.p95_ns / 1_000,
            a.max_ns / 1_000,
        )),
        None => s.push_str(" capture_age_n=0"),
    }
    s
}

/// The most capture ages one window keeps (5 s at 60 fps is 300).
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
pub const AGE_SAMPLES: usize = 1024;

/// One stats window's capture ages, in ns.
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
#[derive(Debug, Default)]
pub struct AgeWindow {
    samples: Vec<u64>,
}

/// A window's capture ages: how many, the median, the 95th percentile and
/// the worst (ns).
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgeSummary {
    pub n: usize,
    pub p50_ns: u64,
    pub p95_ns: u64,
    pub max_ns: u64,
}

#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
impl AgeWindow {
    /// One frame's age; past [`AGE_SAMPLES`] a window keeps its first ones.
    pub fn push(&mut self, ns: u64) {
        if self.samples.len() < AGE_SAMPLES {
            self.samples.push(ns);
        }
    }

    /// The window's summary (nearest rank, rounding down), and a new window.
    /// `None` when no frame had an age.
    pub fn take(&mut self) -> Option<AgeSummary> {
        let s = &mut self.samples;
        let last = s.len().checked_sub(1)?;
        s.sort_unstable();
        let at = |q: usize| s[last * q / 100];
        let out = AgeSummary { n: s.len(), p50_ns: at(50), p95_ns: at(95), max_ns: s[last] };
        s.clear();
        Some(out)
    }
}

/// mach_absolute_time ticks → ns with the timebase (`numer / denom`), as
/// kessel-video stamps `host_time`. A zero `denom` counts ticks as ns.
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
pub fn mach_ticks_to_ns(ticks: u64, numer: u32, denom: u32) -> u64 {
    if denom == 0 {
        return ticks;
    }
    u64::try_from(u128::from(ticks) * u128::from(numer) / u128::from(denom)).unwrap_or(u64::MAX)
}

/// Now on the clock `host_time` uses: mach_absolute_time in ns (the clock
/// of CACurrentMediaTime and CADisplayLink). libSystem's, which every Apple
/// binary links.
#[cfg(feature = "self-preview")]
mod host_clock {
    use std::sync::OnceLock;

    #[repr(C)]
    #[derive(Default)]
    struct MachTimebaseInfo {
        numer: u32,
        denom: u32,
    }

    extern "C" {
        fn mach_absolute_time() -> u64;
        fn mach_timebase_info(info: *mut MachTimebaseInfo) -> i32;
    }

    pub fn now_ns() -> u64 {
        static TIMEBASE: OnceLock<(u32, u32)> = OnceLock::new();
        let (numer, denom) = *TIMEBASE.get_or_init(|| {
            let mut info = MachTimebaseInfo::default();
            // SAFETY: `info` is a valid, writable mach_timebase_info_data_t.
            let kr = unsafe { mach_timebase_info(&mut info) };
            if kr == 0 && info.denom != 0 {
                (info.numer, info.denom)
            } else {
                (1, 1)
            }
        });
        // SAFETY: no arguments; reads the clock.
        super::mach_ticks_to_ns(unsafe { mach_absolute_time() }, numer, denom)
    }
}

/// A camera frame's capture time in mach ns (`VideoFrame::host_time`), when
/// the backend stamped one.
#[cfg(feature = "self-preview")]
fn capture_host_ns(event: &NativeVideoEvent) -> Option<u64> {
    let NativeVideoEvent::Frame(f) = event else { return None };
    let NativePayload::Camera(cam) = &f.payload else { return None };
    // Verified against kessel-video 0.1.9: `VideoFrame::host_time:
    // Option<HostTime { nanos, clock: HostClock }>` (both non_exhaustive).
    let t = cam.frame.host_time.as_ref()?;
    matches!(t.clock, sew_call_client::kessel_video::HostClock::MachAbsoluteTime).then_some(t.nanos)
}

/// What Swift is told about the camera's preview layer.
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewAct {
    /// Make `generation`'s layer (main thread) and show it, replacing any
    /// older one.
    Show(u64),
    /// `generation`'s layer goes.
    Gone(u64),
    /// Our sink closed: whatever layer is up goes (Sew sends no Gone).
    GoneAll,
}

/// Which preview generation is up, for one open sink (a new sink, a new
/// plan). Sew delivers in order, Gone(old) before Ready(new), one
/// generation per camera source; a source without a preview takes a
/// generation and sends neither. The main thread asks [`is_current`]
/// before it makes a layer, so a Ready overtaken by its Gone, a newer
/// Ready or our close makes nothing.
///
/// [`is_current`]: PreviewPlan::is_current
#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
#[derive(Debug, Default)]
pub struct PreviewPlan {
    /// The generation shown (or being made).
    live: Option<u64>,
    /// The newest generation seen: an older or repeated Ready is stale.
    newest: Option<u64>,
    closed: bool,
}

#[cfg_attr(not(feature = "self-preview"), allow(dead_code))]
impl PreviewPlan {
    /// Sew's PreviewReady.
    pub fn ready(&mut self, generation: u64) -> Option<PreviewAct> {
        if self.closed || self.newest.is_some_and(|n| generation <= n) {
            return None;
        }
        self.newest = Some(generation);
        self.live = Some(generation);
        Some(PreviewAct::Show(generation))
    }

    /// Sew's PreviewGone: only the generation up counts.
    pub fn gone(&mut self, generation: u64) -> Option<PreviewAct> {
        if self.closed || self.live != Some(generation) {
            return None;
        }
        self.live = None;
        Some(PreviewAct::Gone(generation))
    }

    /// We closed the sink: the layer goes (once), and nothing after counts.
    pub fn close(&mut self) -> Option<PreviewAct> {
        if std::mem::replace(&mut self.closed, true) {
            return None;
        }
        self.live = None;
        Some(PreviewAct::GoneAll)
    }

    /// `generation` is still the one to show (the main thread, before it
    /// makes the layer).
    pub fn is_current(&self, generation: u64) -> bool {
        !self.closed && self.live == Some(generation)
    }

    pub fn live(&self) -> Option<u64> {
        if self.closed {
            None
        } else {
            self.live
        }
    }
}

/// What Swift gets for one of the sink's events.
#[derive(Debug, PartialEq)]
pub enum SelfFeed {
    /// A camera frame's CVPixelBufferRef, borrowed while the event lives.
    Frame { buffer: *mut std::ffi::c_void, mirror: bool, discontinuity: bool, pts_90k: i64 },
    Flush { remove_image: bool },
}

/// The sink's event as Swift's calls (and the counts).
pub fn self_feed(event: &NativeVideoEvent, counts: &SelfCounts) -> Option<SelfFeed> {
    let add = |n: &AtomicU64| {
        n.fetch_add(1, Ordering::Relaxed);
    };
    match event {
        NativeVideoEvent::SelfView { feed } => {
            let (n, out) = match feed {
                CameraFeed::Live => (1, None),
                // Kept: the page shows "Camera paused" and hides the view.
                CameraFeed::Paused => (2, None),
                // No camera: nothing to show.
                _ => (0, Some(SelfFeed::Flush { remove_image: true })),
            };
            counts.feed.store(n, Ordering::Relaxed);
            out
        }
        NativeVideoEvent::Frame(f) => {
            let NativePayload::Camera(cam) = &f.payload else { return None };
            let Some(buffer) = pixel_buffer(&f.payload) else {
                add(&counts.no_buffer);
                return None;
            };
            add(&counts.shown);
            if f.discontinuity {
                add(&counts.discontinuities);
            }
            let mirror = cam.mirror();
            if mirror {
                add(&counts.mirrored);
            }
            Some(SelfFeed::Frame { buffer, mirror, discontinuity: f.discontinuity, pts_90k: pts_90k(f.timestamp_us) })
        }
        NativeVideoEvent::Reset { .. } => Some(SelfFeed::Flush { remove_image: false }),
        _ => None,
    }
}

/// Sew's `local:camera` native sink, into K2SelfView.
struct SelfViewSink {
    native: Native,
    sink: Option<NativeSink>,
    counts: Arc<SelfCounts>,
    /// The open sink's preview generation (a new one per sink).
    #[cfg(feature = "self-preview")]
    preview: Arc<std::sync::Mutex<PreviewPlan>>,
}

#[cfg(feature = "self-preview")]
impl SelfViewSink {
    /// After the sink closed: Sew sends no Gone for it, so the layer goes
    /// here, and a layer still on its way to the main thread is never made
    /// (the plan is closed).
    fn close_preview(&mut self) {
        let mut plan = self.preview.lock().unwrap_or_else(|e| e.into_inner());
        if plan.close() == Some(PreviewAct::GoneAll) {
            self.counts.preview_live.store(false, Ordering::Relaxed);
            selfview::preview_gone_all();
        }
    }
}

impl SelfOps for SelfViewSink {
    fn open(&mut self) -> bool {
        let Some(app) = self.native.app() else { return false };
        let control = app.state::<VoiceControl>().inner().clone();
        self.counts = Arc::new(SelfCounts::default());
        #[cfg(feature = "self-preview")]
        let feed = {
            self.preview = Arc::default();
            SelfViewFeed {
                counts: self.counts.clone(),
                native: self.native.clone(),
                app: app.clone(),
                preview: self.preview.clone(),
            }
        };
        #[cfg(not(feature = "self-preview"))]
        let feed = SelfViewFeed { counts: self.counts.clone() };
        // `max_size` changes nothing for the self-view: frames are the camera's.
        match control.open_native_sink(NativeSinkTarget::Track(LOCAL_CAMERA.into()), (0, 0), Arc::new(feed)) {
            Ok(sink) => {
                self.native.note("camera self_view open");
                self.sink = Some(sink);
                true
            }
            Err(e) => {
                self.native.note(&format!("camera self_view refused {}", code(&e.code)));
                false
            }
        }
    }

    fn close(&mut self) {
        // The sink first: no frame after the flush.
        if let Some(sink) = self.sink.take() {
            self.native.note(&stats_line(&sink.stats(), &self.counts));
            sink.close();
        }
        selfview::flush(true);
        #[cfg(feature = "self-preview")]
        self.close_preview();
        self.native.note("camera self_view closed");
    }

    fn tick(&mut self) {
        if let Some(sink) = &self.sink {
            self.native.note(&stats_line(&sink.stats(), &self.counts));
        }
    }
}

/// The sink's events to K2SelfView, on the sink's own thread.
struct SelfViewFeed {
    counts: Arc<SelfCounts>,
    #[cfg(feature = "self-preview")]
    native: Native,
    /// For the main thread (`run_on_main_thread`): preview layers are made
    /// there.
    #[cfg(feature = "self-preview")]
    app: tauri::AppHandle<tauri::Wry>,
    #[cfg(feature = "self-preview")]
    preview: Arc<std::sync::Mutex<PreviewPlan>>,
}

#[cfg(feature = "self-preview")]
impl SelfViewFeed {
    /// Sew's preview events (true when `event` was one).
    fn on_preview(&self, event: &NativeVideoEvent) -> bool {
        match event {
            NativeVideoEvent::PreviewReady { preview, facing, generation, .. } => {
                let generation = *generation;
                let mut plan = self.preview.lock().unwrap_or_else(|e| e.into_inner());
                if plan.ready(generation).is_none() {
                    self.native.note(&format!("camera self_view preview_ready_stale gen={generation}"));
                    return true;
                }
                drop(plan);
                self.native.note(&format!(
                    "camera self_view preview_ready gen={generation} facing={}",
                    code(&format!("{facing:?}"))
                ));
                // `ApplePreview` is Send + Sync + Clone: the clone rides to the
                // main thread; dropping it (an overtaken Ready) is safe.
                let preview = preview.clone();
                let plan = self.preview.clone();
                let counts = self.counts.clone();
                let native = self.native.clone();
                let posted = self.app.run_on_main_thread(move || {
                    // Held while Swift takes the layer: a Gone or our close
                    // waits, so its removal reaches the main thread after it.
                    let plan = plan.lock().unwrap_or_else(|e| e.into_inner());
                    if !plan.is_current(generation) {
                        // Gone, replaced or closed before the main thread got here.
                        native.note(&format!("camera self_view preview_skipped gen={generation}"));
                        return;
                    }
                    // Swift kept this source's layer when an earlier sink
                    // closed: back in the tree, no new layer (attaching one
                    // reconfigures the camera's session).
                    if selfview::preview_reuse(generation) {
                        counts.preview_live.store(true, Ordering::Relaxed);
                        counts.preview_reused.fetch_add(1, Ordering::Relaxed);
                        native.note(&format!("camera self_view preview_reused gen={generation}"));
                        return;
                    }
                    // SAFETY: the main thread (run_on_main_thread), the session
                    // left alone; the layer comes back +1 and k2-push hands that
                    // retain to Swift, which releases it once. `None`: mirrored
                    // for a front camera. Verified against kessel-video 0.1.9:
                    // `Result<NonNull<c_void>, VideoError>`, the +1 from
                    // `Retained::into_raw`; `NonNull` has no Drop, so
                    // `as_ptr()` hands over exactly that one retain.
                    match unsafe { preview.new_preview_layer(None) } {
                        Ok(layer) => {
                            selfview::preview_layer(generation, layer.as_ptr());
                            counts.preview_live.store(true, Ordering::Relaxed);
                            counts.preview_layers.fetch_add(1, Ordering::Relaxed);
                            native.note(&format!("camera self_view preview_layer gen={generation}"));
                        }
                        Err(e) => {
                            counts.preview_failed.fetch_add(1, Ordering::Relaxed);
                            native.note(&format!(
                                "camera self_view preview_failed gen={generation} error={}",
                                code(&e.to_string())
                            ));
                        }
                    }
                });
                if posted.is_err() {
                    self.native.note(&format!("camera self_view preview_no_main gen={generation}"));
                }
                true
            }
            NativeVideoEvent::PreviewGone { generation, .. } => {
                let generation = *generation;
                let mut plan = self.preview.lock().unwrap_or_else(|e| e.into_inner());
                if plan.gone(generation).is_some() {
                    self.counts.preview_live.store(false, Ordering::Relaxed);
                    // Swift only queues it for the main thread.
                    selfview::preview_gone(generation);
                    drop(plan);
                    self.native.note(&format!("camera self_view preview_gone gen={generation}"));
                } else {
                    drop(plan);
                    self.native.note(&format!("camera self_view preview_gone_stale gen={generation}"));
                }
                true
            }
            _ => false,
        }
    }

    /// A camera frame's capture age into this window's stats.
    fn note_age(&self, event: &NativeVideoEvent) {
        let Some(captured) = capture_host_ns(event) else { return };
        if let Some(age) = host_clock::now_ns().checked_sub(captured) {
            self.counts.capture_age.lock().unwrap_or_else(|e| e.into_inner()).push(age);
        }
    }
}

impl NativeVideoConsumer for SelfViewFeed {
    fn on_video(&self, event: NativeVideoEvent) {
        #[cfg(feature = "self-preview")]
        {
            if self.on_preview(&event) {
                return;
            }
            self.note_age(&event);
        }
        match self_feed(&event, &self.counts) {
            // `event` (and so the buffer) lives until this returns.
            Some(SelfFeed::Frame { buffer, mirror, discontinuity, pts_90k }) => {
                selfview::frame(buffer, mirror, discontinuity, pts_90k)
            }
            Some(SelfFeed::Flush { remove_image }) => selfview::flush(remove_image),
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeOps {
        acts: Vec<&'static str>,
        refuse: bool,
    }

    impl SelfOps for FakeOps {
        fn open(&mut self) -> bool {
            self.acts.push("open");
            !self.refuse
        }
        fn close(&mut self) {
            self.acts.push("close");
        }
        fn tick(&mut self) {
            self.acts.push("tick");
        }
    }

    fn run(ops: &mut FakeOps, msgs: &[ToSelf]) -> Vec<&'static str> {
        let (tx, rx) = mpsc::channel();
        for m in msgs {
            tx.send(*m).unwrap();
        }
        drop(tx);
        self_loop(ops, rx, Duration::from_secs(60));
        std::mem::take(&mut ops.acts)
    }

    use ToSelf::*;

    #[test]
    fn open_only_in_a_call_with_the_tile_and_the_camera() {
        let mut ops = FakeOps::default();
        // Any order: the last of the three opens it, once.
        assert_eq!(run(&mut ops, &[Tile(true), Camera(true), Call(true), Tile(true), Camera(true)]), vec!["open", "close"]);
        assert_eq!(run(&mut ops, &[Call(true), Camera(true), Tile(true)]), vec!["open", "close"]);
        // Never without all three.
        assert_eq!(run(&mut ops, &[Call(true), Camera(true), Tile(false)]), Vec::<&str>::new());
        assert_eq!(run(&mut ops, &[Tile(true), Camera(true)]), Vec::<&str>::new());
        assert_eq!(run(&mut ops, &[Call(true), Tile(true)]), Vec::<&str>::new());
    }

    #[test]
    fn the_camera_off_the_call_ending_or_the_tile_hiding_drops_the_sink() {
        let mut plan = SelfPlan::default();
        let mut step = |m: ToSelf| {
            let act = plan.next(m);
            if let Some(a) = act {
                plan.done(a, true);
            }
            act
        };
        assert_eq!(step(Call(true)), None);
        assert_eq!(step(Tile(true)), None);
        assert_eq!(step(Camera(true)), Some(SelfAct::Open));
        // The camera stops.
        assert_eq!(step(Camera(false)), Some(SelfAct::Close));
        assert_eq!(step(Camera(true)), Some(SelfAct::Open));
        // The tile hides (the call screen closed).
        assert_eq!(step(Tile(false)), Some(SelfAct::Close));
        assert_eq!(step(Tile(false)), None);
        assert_eq!(step(Tile(true)), Some(SelfAct::Open));
        // The call ends.
        assert_eq!(step(Call(false)), Some(SelfAct::Close));
        assert_eq!(step(Call(false)), None);
        assert_eq!(step(Camera(false)), None);
    }

    #[test]
    fn a_refused_open_tries_again_and_the_end_of_the_thread_closes() {
        let mut ops = FakeOps { refuse: true, ..FakeOps::default() };
        assert_eq!(run(&mut ops, &[Call(true), Tile(true), Camera(true), Camera(true)]), vec!["open", "open"]);
        // Still open when the senders go: closed then.
        let mut ops = FakeOps::default();
        assert_eq!(run(&mut ops, &[Call(true), Tile(true), Camera(true)]), vec!["open", "close"]);
    }

    #[test]
    fn an_open_sink_notes_its_counts_on_the_clock() {
        let mut ops = FakeOps::default();
        let (tx, rx) = mpsc::channel();
        for m in [Call(true), Tile(true), Camera(true)] {
            tx.send(m).unwrap();
        }
        let sender = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            tx.send(Camera(false)).unwrap();
            std::thread::sleep(Duration::from_millis(60));
        });
        self_loop(&mut ops, rx, Duration::from_millis(20));
        sender.join().unwrap();
        let acts = ops.acts;
        assert_eq!(acts.first(), Some(&"open"));
        let close = acts.iter().position(|a| *a == "close").expect("closed");
        assert!(acts[1..close].iter().all(|a| *a == "tick") && close > 1, "{acts:?}");
        // No ticks once closed.
        assert_eq!(acts.len(), close + 1, "{acts:?}");
    }

    #[test]
    fn only_a_live_call_counts_as_in_a_call() {
        use tauri_plugin_sew_voice::CallState;
        assert!(in_call(&CallState::Connecting));
        assert!(in_call(&CallState::Connected));
        assert!(in_call(&CallState::Reconnecting { attempt: 1 }));
        assert!(!in_call(&CallState::Idle));
    }

    fn camera_frame(facing: sew_call_client::kessel_video::Facing, discontinuity: bool) -> NativeVideoEvent {
        use sew_call_client::kessel_video::{PixelFormat, Planes, VideoFrame};
        let planes = Planes::new(PixelFormat::Nv12, 4, 2, vec![0u8; 12], [4, 4, 0], [0, 8, 0]).unwrap();
        let frame = VideoFrame::from_planes(planes, 4, 2, 0).unwrap();
        NativeVideoEvent::Frame(tauri_plugin_sew_voice::native::NativeVideoFrame {
            track: LOCAL_CAMERA.into(),
            keyframe: true,
            discontinuity,
            timestamp_us: 1_000_000,
            rtp_ts: 90_000,
            payload: NativePayload::Camera(tauri_plugin_sew_voice::native::CameraFrame::new(frame, facing)),
        })
    }

    #[test]
    fn the_feed_and_frames_without_a_pixel_buffer() {
        use sew_call_client::kessel_video::Facing;
        let counts = SelfCounts::default();
        assert_eq!(self_feed(&NativeVideoEvent::SelfView { feed: CameraFeed::Live }, &counts), None);
        assert_eq!(counts.feed_name(), "live");
        assert_eq!(self_feed(&NativeVideoEvent::SelfView { feed: CameraFeed::Paused }, &counts), None);
        assert_eq!(counts.feed_name(), "paused");
        assert_eq!(
            self_feed(&NativeVideoEvent::SelfView { feed: CameraFeed::Off }, &counts),
            Some(SelfFeed::Flush { remove_image: true })
        );
        assert_eq!(counts.feed_name(), "off");
        assert_eq!(
            self_feed(&NativeVideoEvent::Reset { track: LOCAL_CAMERA.into() }, &counts),
            Some(SelfFeed::Flush { remove_image: false })
        );
        // CPU planes (no CVPixelBuffer) aren't shown: counted only.
        assert_eq!(self_feed(&camera_frame(Facing::Front, true), &counts), None);
        assert_eq!(counts.no_buffer.load(Ordering::Relaxed), 1);
        assert_eq!(counts.shown.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn a_camera_frame_carries_its_mirror_and_discontinuity() {
        // A frame with a real CVPixelBuffer needs the camera; what Swift gets
        // from one is the same mapping as this, with `pixel_buffer`'s pointer.
        use sew_call_client::kessel_video::Facing;
        let NativeVideoEvent::Frame(f) = camera_frame(Facing::Front, true) else { unreachable!() };
        let NativePayload::Camera(cam) = &f.payload else { unreachable!() };
        assert!(cam.mirror());
        let NativeVideoEvent::Frame(f) = camera_frame(Facing::Back, false) else { unreachable!() };
        let NativePayload::Camera(cam) = &f.payload else { unreachable!() };
        assert!(!cam.mirror());
        assert_eq!(pts_90k(f.timestamp_us), 90_000);
    }

    #[test]
    fn the_stats_line_is_counts_only() {
        let mut stats = NativeSinkStats::default();
        stats.frames_in = 300;
        stats.frames_out = 290;
        stats.fps = 29.5;
        stats.dropped_queue_full = 10;
        let counts = SelfCounts::default();
        counts.shown.store(290, Ordering::Relaxed);
        counts.feed.store(1, Ordering::Relaxed);
        let line = stats_line(&stats, &counts);
        assert!(
            line.starts_with("camera self_view feed=live frames_in=300 frames_out=290 fps=29.5 dropped_queue_full=10"),
            "{line}"
        );
        assert!(line.contains("shown=290 no_buffer=0"), "{line}");
    }

    #[cfg(feature = "self-preview")]
    #[test]
    fn the_stats_line_adds_the_preview_and_the_windows_capture_age() {
        let counts = SelfCounts::default();
        counts.preview_live.store(true, Ordering::Relaxed);
        counts.preview_layers.store(2, Ordering::Relaxed);
        counts.preview_reused.store(3, Ordering::Relaxed);
        counts.capture_age.lock().unwrap().push(4_000_000);
        let line = stats_line(&NativeSinkStats::default(), &counts);
        assert!(
            line.contains(" preview=live preview_layers=2 preview_reused=3 preview_failed=0 capture_age_n=1"),
            "{line}"
        );
        assert!(line.contains("capture_age_us_p50=4000"), "{line}");
        // The window was taken: the next line starts a new one.
        let line = stats_line(&NativeSinkStats::default(), &counts);
        assert!(line.ends_with(" capture_age_n=0"), "{line}");
    }

    use PreviewAct::{Gone, GoneAll, Show};

    #[test]
    fn a_preview_shows_once_per_generation_and_a_stale_ready_is_ignored() {
        let mut plan = PreviewPlan::default();
        assert_eq!(plan.live(), None);
        assert_eq!(plan.ready(3), Some(Show(3)));
        assert_eq!(plan.live(), Some(3));
        // The same generation again, or an older one: nothing.
        assert_eq!(plan.ready(3), None);
        assert_eq!(plan.ready(2), None);
        // A flip: Gone(old) then Ready(new).
        assert_eq!(plan.gone(3), Some(Gone(3)));
        assert_eq!(plan.live(), None);
        assert_eq!(plan.ready(4), Some(Show(4)));
        // A newer Ready without a Gone still replaces.
        assert_eq!(plan.ready(6), Some(Show(6)));
        assert_eq!(plan.live(), Some(6));
        // An older one after that Gone is still stale.
        assert_eq!(plan.gone(6), Some(Gone(6)));
        assert_eq!(plan.ready(5), None);
        assert_eq!(plan.live(), None);
    }

    #[test]
    fn a_preview_goes_only_for_its_own_generation() {
        let mut plan = PreviewPlan::default();
        // Nothing up: a Gone is stale.
        assert_eq!(plan.gone(1), None);
        assert_eq!(plan.ready(2), Some(Show(2)));
        assert_eq!(plan.gone(1), None);
        assert_eq!(plan.live(), Some(2));
        assert_eq!(plan.gone(2), Some(Gone(2)));
        // Twice: once.
        assert_eq!(plan.gone(2), None);
        // A source without a preview took generation 3 (neither event).
        assert_eq!(plan.ready(4), Some(Show(4)));
        assert_eq!(plan.gone(3), None);
        assert_eq!(plan.live(), Some(4));
    }

    #[test]
    fn closing_the_sink_takes_the_preview_down_once_and_ends_the_plan() {
        let mut plan = PreviewPlan::default();
        assert_eq!(plan.ready(7), Some(Show(7)));
        assert_eq!(plan.close(), Some(GoneAll));
        assert_eq!(plan.live(), None);
        assert_eq!(plan.close(), None);
        // Nothing counts after the close (a late event from the old sink).
        assert_eq!(plan.ready(8), None);
        assert_eq!(plan.gone(7), None);
        // A close with nothing up still clears (cheap; nothing is assumed).
        let mut plan = PreviewPlan::default();
        assert_eq!(plan.close(), Some(GoneAll));
        // The next sink's plan is new: the live generation shows again.
        let mut plan = PreviewPlan::default();
        assert_eq!(plan.ready(7), Some(Show(7)));
    }

    #[test]
    fn a_layer_on_its_way_to_the_main_thread_is_made_only_if_still_current() {
        // Ready(1) posted; Gone(1) arrives before the main thread runs.
        let mut plan = PreviewPlan::default();
        assert_eq!(plan.ready(1), Some(Show(1)));
        assert!(plan.is_current(1));
        assert_eq!(plan.gone(1), Some(Gone(1)));
        assert!(!plan.is_current(1));
        // Ready(2) then Ready(3) before the main thread ran either.
        assert_eq!(plan.ready(2), Some(Show(2)));
        assert_eq!(plan.ready(3), Some(Show(3)));
        assert!(!plan.is_current(2));
        assert!(plan.is_current(3));
        // Our close before the main thread ran.
        assert_eq!(plan.close(), Some(GoneAll));
        assert!(!plan.is_current(3));
    }

    #[test]
    fn capture_ages_summarise_per_window() {
        let mut w = AgeWindow::default();
        assert_eq!(w.take(), None);
        // Out of order on purpose.
        for ns in (1..=100u64).rev() {
            w.push(ns * 1_000);
        }
        assert_eq!(w.take(), Some(AgeSummary { n: 100, p50_ns: 50_000, p95_ns: 95_000, max_ns: 100_000 }));
        // Taken: a new window.
        assert_eq!(w.take(), None);
        w.push(7);
        assert_eq!(w.take(), Some(AgeSummary { n: 1, p50_ns: 7, p95_ns: 7, max_ns: 7 }));
        // A window keeps at most AGE_SAMPLES.
        for _ in 0..AGE_SAMPLES + 10 {
            w.push(1);
        }
        assert_eq!(w.take().map(|s| s.n), Some(AGE_SAMPLES));
    }

    #[test]
    fn mach_ticks_convert_to_ns_with_the_timebase() {
        // Apple silicon: 24 MHz ticks, timebase 125/3.
        assert_eq!(mach_ticks_to_ns(24_000_000, 125, 3), 1_000_000_000);
        // Intel and the simulator on it: 1/1.
        assert_eq!(mach_ticks_to_ns(42, 1, 1), 42);
        // No overflow on a long uptime; a zero denominator counts ticks.
        assert_eq!(mach_ticks_to_ns(u64::MAX / 2, 125, 3), u64::MAX);
        assert_eq!(mach_ticks_to_ns(5, 125, 0), 5);
    }

    #[test]
    fn the_preview_words_say_whether_it_is_live_and_the_ages_in_us() {
        assert_eq!(
            preview_words(false, 0, 0, 0, None),
            " preview=off preview_layers=0 preview_reused=0 preview_failed=0 capture_age_n=0"
        );
        let age = AgeSummary { n: 290, p50_ns: 4_200_500, p95_ns: 9_000_000, max_ns: 21_000_999 };
        assert_eq!(
            preview_words(true, 1, 4, 1, Some(age)),
            " preview=live preview_layers=1 preview_reused=4 preview_failed=1 capture_age_n=290 capture_age_us_p50=4200 capture_age_us_p95=9000 capture_age_us_max=21000"
        );
    }
}
