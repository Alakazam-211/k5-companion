import "@sew/voice/theme.css";
import "@sew/voice/styles.css";
import "./sewKit.css";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { Member } from "@sew/client/proto";
import { CallBar, CallView, useVoice, VoiceProvider, type HostTileInfo, type VoiceUi } from "@sew/voice";
import { useServersStore } from "../../../stores/servers";
import { useCallDuration, useElapsedSince } from "../callDuration";
import { Circle, CircleStop } from "lucide-react";
import { scopeFor } from "../../../api/scope";
import { subscribeAppEvents } from "../../ticketEvents";
import {
  readRecordingRights,
  recordButton,
  recordingCommand,
  useCallRecording,
  type RecordButton as RecordButtonState,
} from "../callRecording";
import { isAccessChanged } from "../voiceApi";
import { startRecordingFeed } from "../recordingFeed";
import { serverDisplayName } from "../../homeView";
import { probeNativeSelfView, useNativeSelfView } from "../nativeSelfView";
import { LayerSlot, NativeSelfSlot, SelfView, useLayerPlacement, useLiveVideo, VideoTile } from "../videoLayer";
import { useVoiceCall, type CallRoom } from "../voiceCall";
import { occupantByMember, roomByKey, useVoiceNames } from "../voiceNames";
import type { VoiceRoom } from "../voiceWire";
import { CALL_GRID_MIN_ROW, callGrid, isWide, type CallGrid } from "./callGrid";
import type { LayerVideo } from "./layerVideo";
import { kitChannelId, kitRoomOf, kitSelfId, note, sewKit } from "./sewKit";

// The call screen's kit parts (Sew's @sew/voice), loaded with the call
// screen so the kit never weighs on the app's start:
//   - the kit's CallView: one tile per person (speaking ring, mute mark),
//     from the plugin's roster. The person whose picture the native layer
//     shows gets a video tile: `renderTile` draws the phone's LayerSlot in
//     its rect, `onTileRect` puts the layer there (videoLayer.tsx). The
//     tiles fill the space between the header and the bar, split by how
//     many are in the call (`PeopleArea`, callGrid.ts, sewKit.css); when
//     that split changes, the layer and the self-view are told where their
//     tiles went at once (`useReflowReport`);
//   - the kit's CallBar, docked: E2EE status, quality, the security code,
//     Mute, Deafen, the camera (with its switch while on), Share screen
//     (iOS's broadcast picker; layerVideo.ts) and Leave; the call's time
//     beside the room's name is ours (BarTime). The switch and Share screen
//     are here only, never on the floating call tile;
//   - your own tile, while your camera is on: `SelfView` in its rect (the
//     kit's `local:camera` sink, mirrored for the front camera, "Camera
//     paused" in the background). Never the native layer, never PiP. On
//     iOS the native self-view draws it instead (nativeSelfView.ts: Swift's
//     own display layer over the tile's box, from Sew's `local:camera`
//     native sink, about one frame behind the camera); the box stays here.
// The phone's own parts stay around it in VoiceRooms.tsx: the recording
// notice (ConsentSheet, wired to CallKit and the background notice; the
// kit's RecordingConsent is never placed), and the floating call tile
// outside the call screen (callTile.tsx).
//
// Record and Stop are the phone's own: one round button in the bar's row,
// before Leave (RecordButton, placed by useBarSlot), and the recording's
// details under the bar (RecordingRow), not the kit's
// RecordingBadge/RecordingControls: those read Sew's store and call
// Sew's API (`/channels/{id}/recording/start`) through the host's `send`,
// which the phone doesn't have (K2's door passes only the call-credential
// routes), and never read the plugin's `recording_controls`. The row
// follows the plugin and presses Record and Stop through it, so K2 posts
// them with the phone's own login (callRecording.ts). Hidden until K2
// passes Sew's API through and a gateway feeds the store: VoiceChannelMembers
// (not placed). The screen button shows once the broadcast extension's ring
// is armed for the call (layerVideo.ts). The bar's device check opens the
// webview's own mic prompt, so its button is hidden and never answers here
// (sewKit.css, `guard`).

const FALLBACK_NAME = "Someone";

/** The device check's button (the kit's `voice-devices`). */
const DEVICE_CHECK = '[data-testid="voice-devices"]';

/** No device check on the phone: a tap on its button never reaches it. */
function guard(e: MouseEvent): void {
  // A person's tap on the camera button, so the call log can tell taps from
  // anything else turning the camera on or off.
  const cam = (e.target as Element | null)?.closest?.('[data-testid="voice-camera"]');
  if (cam) note(["camera", "tap", cam.getAttribute("data-state") ?? "none"]);
  if ((e.target as Element | null)?.closest?.(DEVICE_CHECK)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function Avatar({ name, color, size }: { name: string; color: string | null; size: number }) {
  // The kit asks 64 for a call tile: sized by the call screen's grid
  // (sewKit.css, `--k2-avatar`; 46 anywhere else).
  const tile = size >= 64;
  const style: CSSProperties = tile
    ? { background: color ?? "#3a3a3c" }
    : { width: size, height: size, fontSize: Math.round(size * 0.4), background: color ?? "#3a3a3c" };
  return (
    <span className={tile ? "k2-kit-avatar k2-kit-avatar-tile" : "k2-kit-avatar"} style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

function useLayerVideo<T>(video: LayerVideo, read: (v: LayerVideo) => T): T {
  const sub = useCallback((fn: () => void) => video.subscribe(fn), [video]);
  return useSyncExternalStore(sub, () => read(video), () => read(video));
}

/** Under a call tile's avatar: "Video starting…" for a few seconds before
 *  someone's first frame (then the plain avatar), and your camera's state
 *  when this webview can't draw your self-view. */
export function AvatarNote({ memberId, video }: { memberId: string; video: LayerVideo }) {
  const starting = useLayerVideo(video, (v) => v.starting() === memberId);
  const self = memberId === kitSelfId();
  const undrawn = useLayerVideo(video, (v) => self && v.selfUndrawn());
  const paused = useLayerVideo(video, (v) => v.selfState() === "paused");
  const text = starting ? "Video starting…" : undrawn ? (paused ? "Camera paused" : "Camera on") : null;
  if (!text) return null;
  return (
    <span className="k2-kit-avatar-note" style={{ color: "#8e8e93", fontSize: 11 }} data-testid="voice-avatar-note">
      {text}
    </span>
  );
}

/** Your own tile's video rect while your camera is on: the native self-view
 *  where the shell has one (no webview sink then), else the kit's sink. */
export function Self({ handle, video, covered }: { handle: HostTileInfo["handle"]; video: LayerVideo; covered: boolean }) {
  const camera = useLayerVideo(video, (v) => v.selfState());
  const native = useNativeSelfView((s) => s.available);
  if (native) return <NativeSelfSlot camera={camera} covered={covered} />;
  return <SelfView handle={handle} paused={camera === "paused"} />;
}

/** Names for the kit, from what the phone knows: the rooms lists (each
 *  occupant can carry Sew's member id) and your own name on the server. */
export function kitNames(
  room: CallRoom | null,
  rooms: Record<string, VoiceRoom[]>,
  username: (serverId: string) => string | null
) {
  const listed = (channelId: string) => {
    const r = kitRoomOf(channelId);
    return r ? { server: r.serverId, room: roomByKey(rooms[r.serverId], r.roomKey), roomKey: r.roomKey } : null;
  };
  const here = room ? roomByKey(rooms[room.serverId], room.roomId) : null;
  const person = (memberId: string) => {
    const o = room ? occupantByMember(rooms[room.serverId], memberId, here) : null;
    if (o) return { name: o.name ?? o.user, color: o.color };
    if (room && memberId === kitSelfId()) return { name: username(room.serverId) ?? "You", color: null };
    return { name: FALLBACK_NAME, color: null };
  };
  return {
    /** The kit's member record for someone the rooms list names (`null`:
     *  nobody here knows them). Only the name is real: the kit reads
     *  `display_name` alone, the rest fills the type. */
    memberRecord: (memberId: string): Member | null => {
      const o = room ? occupantByMember(rooms[room.serverId], memberId, here) : null;
      if (!o) return null;
      return {
        id: memberId,
        display_name: o.name ?? o.user,
        username: o.user,
        kind: "person",
        install_role: "member",
        deactivated: false,
        created_at: new Date(0).toISOString(),
      };
    },
    memberName: (memberId: string) => person(memberId).name,
    avatar: (memberId: string, size: number, video?: LayerVideo): ReactNode => {
      const p = person(memberId);
      const avatar = <Avatar name={p.name} color={p.color} size={size} />;
      // A call tile (the kit asks 64): room for its note.
      if (!video || size < 64) return avatar;
      return (
        <span className="k2-kit-avatar-stack">
          {avatar}
          <AvatarNote memberId={memberId} video={video} />
        </span>
      );
    },
    channelName: (channelId: string) => {
      const l = listed(channelId);
      const mine = room && l && l.server === room.serverId && (l.roomKey === room.roomId || l.room?.id === room.roomId);
      const name = l?.room?.name ?? (mine ? room.roomName : null) ?? "Voice room";
      const label = mine ? room.serverLabel : null;
      return label ? `${name} · ${label}` : name;
    },
  };
}

/** The people, the video on the tile of whoever the layer shows, and your
 *  own camera on yours. */
function People({ covered, video }: { covered: boolean; video: LayerVideo }) {
  const v = useVoice();
  // Someone else's picture plays (never yours: the sink never shows you).
  const playing = useLiveVideo();
  const others = useLayerVideo(video, (x) => x.othersPlaying());
  const live = playing && others;
  const place = useLayerPlacement(covered);
  if (v.phase === "idle" || !v.channelId) return null;
  const hosted = v.participants.some((p) => !p.local && (p.camera || p.screen));
  return (
    <>
      {/* The picture plays but the kit can't tell whose yet: the tile alone. */}
      {live && !hosted ? <VideoTile covered={covered} /> : null}
      <CallView
        channelId={v.channelId}
        renderTile={(t: HostTileInfo) =>
          t.participant.local ? <Self handle={t.handle} video={video} covered={covered} /> : <LayerSlot />
        }
        // The layer goes on someone else's tile only: never yours.
        onTileRect={(t: HostTileInfo, rect) => {
          if (!t.participant.local) place(rect, t.source);
        }}
        tileChrome="below"
      />
    </>
  );
}

/** The people area's shape, followed as it resizes: whether it's wider than
 *  tall (a phone on its side, an iPad in landscape) and its height (px, 0
 *  unmeasured): callGrid scrolls rather than make a row too short to read. */
function useArea(ref: RefObject<HTMLElement | null>): { wide: boolean; height: number } {
  const [wide, setWide] = useState(false);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      setWide(isWide(el.clientWidth, el.clientHeight));
      setHeight(Math.round(el.clientHeight));
    };
    read();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    ro?.observe(el);
    window.addEventListener("resize", read);
    window.addEventListener("orientationchange", read);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", read);
      window.removeEventListener("orientationchange", read);
    };
  }, [ref]);
  return { wide, height };
}

/** When the split changes (someone joins or leaves, a share starts, the
 *  phone turns), the tiles move, and a tile that moved without changing
 *  size tells nobody: the kit's slots and the self-view follow their rects
 *  on resize and scroll only. So a scroll from the area, in the same commit
 *  (before paint) and again on the next frame: the kit's slots report their
 *  rects (the native layer goes there), the self-view and VideoTile
 *  measure again. Every sender skips a frame it already sent. */
function useReflowReport(ref: RefObject<HTMLElement | null>, layout: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => el.dispatchEvent(new Event("scroll"));
    report();
    if (typeof requestAnimationFrame === "undefined") return;
    const raf = requestAnimationFrame(report);
    return () => cancelAnimationFrame(raf);
  }, [ref, layout]);
}

/** The grid as the stylesheet reads it. */
function gridStyle(g: CallGrid): CSSProperties & Record<`--k2-${string}`, string> {
  return {
    "--k2-cols": String(g.cols),
    "--k2-rows": String(g.rows),
    "--k2-min-row": `${CALL_GRID_MIN_ROW}px`,
    "--k2-avatar": `${g.avatar}px`,
    "--k2-name": `${g.name}px`,
  };
}

/** The space between the header and the bar, the people's tiles filling it
 *  (callGrid.ts): `data-count`, `data-layout` (grid, or share: someone
 *  else's screen across the top), `data-orientation` and `data-scroll` for
 *  sewKit.css, the columns and rows as CSS variables. */
function PeopleArea({ covered, video }: { covered: boolean; video: LayerVideo }) {
  const v = useVoice();
  const ref = useRef<HTMLDivElement>(null);
  const { wide, height } = useArea(ref);
  const people = v.phase === "idle" || !v.channelId ? [] : v.participants;
  // Someone else's screen on their tile (the kit's video rect for it; your
  // own screen is never drawn back).
  const share = people.some((p) => !p.local && !!p.screen && !p.mediaBlocked);
  const grid = callGrid(people.length, wide, share, height);
  const layout = [
    people.length,
    grid.layout,
    grid.cols,
    grid.rows,
    grid.scroll ? "s" : "f",
    wide ? "w" : "t",
    ...people.map((p) => `${p.identity}${p.screen ? ":s" : p.camera ? ":c" : ""}`),
  ].join("|");
  useReflowReport(ref, layout);
  return (
    <div
      ref={ref}
      className="k2-kit-people"
      style={gridStyle(grid)}
      data-count={people.length}
      data-cols={grid.cols}
      data-rows={grid.rows}
      data-layout={grid.layout}
      data-orientation={wide ? "landscape" : "portrait"}
      data-scroll={grid.scroll ? "yes" : "no"}
      data-testid="voice-kit-people"
    >
      <People covered={covered} video={video} />
    </div>
  );
}

/** Before the plugin's first state (the mic prompt, the join on its way):
 *  the room and a way out. */
function Joining({ room }: { room: CallRoom }) {
  const leave = useVoiceCall((s) => s.leave);
  return (
    <div className="flex items-center" style={{ gap: 10 }} data-testid="voice-kit-joining">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] truncate" style={{ color: "#fff" }}>
          {room.roomName}
        </div>
        <div className="text-[12px] truncate" style={{ color: "#30d158" }}>
          Joining… · {room.serverLabel}
        </div>
      </div>
      <button
        type="button"
        className="text-[14px] k2-filled-button"
        data-radius="pill"
        style={{ minHeight: 34, padding: "0 14px", ["--k2-button" as string]: "#ff453a", ["--k2-button-ink" as string]: "#fff", borderRadius: "var(--radius-pill)", border: 0 }}
        onClick={() => void leave()}
        data-testid="voice-kit-cancel"
      >
        Leave
      </button>
    </div>
  );
}

/** The kit's bar's text column: the status line, then the room's name. */
const BAR_TEXT = '[data-testid="call-bar"] .sv-bar-text';

/** The call's time beside the room's name, "Standup · skylab · 12:34",
 *  from the first connect, through a reconnect (the kit's status line says
 *  "Reconnecting…" over it). The kit's bar has no place for it, so a span
 *  of ours joins its text column (sewKit.css puts it beside the name, which
 *  gives way first), placed again whenever the bar renders. */
function BarTime({ scope }: { scope: RefObject<HTMLElement | null> }) {
  const time = useCallDuration();
  const [slot] = useState(() => {
    const el = document.createElement("span");
    el.className = "k2-kit-call-time";
    el.dataset.testid = "voice-call-duration";
    return el;
  });
  useLayoutEffect(() => {
    const text = scope.current?.querySelector(BAR_TEXT);
    if (text && text.lastChild !== slot) text.appendChild(slot);
  });
  useLayoutEffect(() => () => slot.remove(), [slot]);
  return time ? createPortal(`\u00a0· ${time}`, slot) : null;
}

/** Re-reads the person's rights in the call's room (callRecording.ts): on
 *  connecting, after a room change (the plugin's room; asked of K2 by the
 *  room's slug when the rooms list knows it), whenever the recording
 *  changes, on K2's `access_changed`, and (K2 0.46.17) on Sew's
 *  `perms_changed` for the call's channel or space from the call's event
 *  feed, open while connected (recordingFeed.ts). */
function useRecordingRights(room: CallRoom): void {
  const connected = useVoiceCall((s) => s.phase === "connected");
  const pluginRoom = useCallRecording((s) => s.room) ?? room.roomId;
  const askRoom = useVoiceNames((s) => roomByKey(s.rooms[room.serverId], pluginRoom)?.id ?? pluginRoom);
  const recordingId = useCallRecording((s) => s.recording?.recordingId ?? null);
  const [access, setAccess] = useState(0);
  useEffect(() => {
    const live = subscribeAppEvents(scopeFor(room.serverId), isAccessChanged, () => setAccess((n) => n + 1));
    return () => live.stop();
  }, [room.serverId]);
  useEffect(() => {
    if (!connected) return;
    const feed = startRecordingFeed(room.serverId, () => setAccess((n) => n + 1));
    return () => feed.stop();
  }, [connected, room.serverId]);
  useEffect(() => {
    if (connected) void readRecordingRights(room.serverId, askRoom, pluginRoom);
  }, [connected, room.serverId, askRoom, pluginRoom, recordingId, access]);
}

/** The kit's row of round buttons in its bar, and its Leave. */
const BAR_ROW = ".sv-bar-buttons";
const BAR_LEAVE = '[data-testid="voice-leave"]';

/** A place of ours in the kit's row of round buttons, right before Leave:
 *  the kit's CallBar has no slot for a host's button yet (its only prop is
 *  `docked`). One span (`k2-rec-slot`, `display: contents`, so its button
 *  is the row's own flex item), put before Leave with insertBefore and kept
 *  there: the kit's React owns the row and re-renders it (a button coming
 *  in goes before Leave, after the span) or makes a new one (a phase
 *  change), so a MutationObserver on the bar puts the span back whenever
 *  it's out of the row or out of place. Only ever the one span moves; the
 *  kit's own nodes are never touched. sewKit.css also orders the span's
 *  button before Leave, so it can't show after it even for a moment.
 *  `null` while there's no row (an older kit): the caller draws the button
 *  under the bar instead. `bar` is an element, not a ref: a parent's ref
 *  isn't set yet when a child's layout effect first runs. Interim until
 *  the kit's CallBar takes host buttons. */
export function useBarSlot(bar: HTMLElement | null): HTMLElement | null {
  const [slot] = useState(() => {
    const el = document.createElement("span");
    el.className = "k2-rec-slot";
    el.dataset.testid = "voice-record-slot";
    return el;
  });
  const [placed, setPlaced] = useState(false);
  useLayoutEffect(() => {
    if (!bar) {
      setPlaced(false);
      return;
    }
    const place = () => {
      const row = bar.querySelector(BAR_ROW);
      if (!row) {
        slot.remove();
        setPlaced(false);
        return;
      }
      const leave = Array.from(row.children).find((c) => c !== slot && c.matches(BAR_LEAVE)) ?? null;
      // Already in place: nothing moves, so our own move never loops.
      if (slot.parentNode !== row || slot.nextSibling !== leave) row.insertBefore(slot, leave);
      setPlaced(true);
    };
    place();
    const watch = new MutationObserver(place);
    watch.observe(bar, { childList: true, subtree: true });
    return () => {
      watch.disconnect();
      slot.remove();
    };
  }, [bar, slot]);
  return placed ? slot : null;
}

/** The id of the line under the bar saying why the button is held. */
const RECORD_REASON = "voice-record-reason";

/** The round Record / Stop button (recordButton, callRecording.ts), sized
 *  and shaped as the bar's others: a red dot to record; Stop, marked on,
 *  while a recording is starting or running. */
function RecordButton({ state }: { state: RecordButtonState }) {
  if (state.kind === "none") return null;
  const stop = state.kind === "stop";
  const label = stop ? "Stop recording" : "Record";
  return (
    <button
      type="button"
      className={`sv-btn k2-rec-btn${stop ? " sv-on" : ""}`}
      aria-pressed={stop}
      aria-label={label}
      title={label}
      disabled={state.disabled}
      aria-describedby={state.reason ? RECORD_REASON : undefined}
      onClick={() => void recordingCommand(stop ? "stop" : "start")}
      data-testid={stop ? "voice-record-stop" : "voice-record"}
    >
      {stop ? <CircleStop size={18} aria-hidden="true" /> : <Circle size={18} fill="currentColor" aria-hidden="true" />}
    </button>
  );
}

/** The call's recording (K2 0.46.11, as desktop): Record or Stop as the
 *  plugin allows them, one round button in the bar's row (useBarSlot), and
 *  under the bar only while there's something to say: the badge while a
 *  recording is starting or on (with its running time from Sew's
 *  `started_at`), why the button is held (Sew's hint, a required
 *  recording), a refusal in K2's words. Without the kit's row the button
 *  goes under the bar too. */
export function RecordingRow({ room, bar }: { room: CallRoom; bar: HTMLElement | null }) {
  useRecordingRights(room);
  const rec = useCallRecording();
  const button = recordButton(rec);
  const running = useElapsedSince(rec.recording?.startedAt ?? null);
  const slot = useBarSlot(bar);
  const on = rec.recording !== null;
  const below = !slot && button.kind !== "none";
  const round = <RecordButton state={button} />;
  return (
    <>
      {slot ? createPortal(round, slot) : null}
      {on || below || button.reason || rec.error ? (
        <div className="k2-kit-recording" data-testid="voice-recording">
          {below ? round : null}
          {on ? (
            <p className="sv-rec-badge" role="status" data-testid="voice-recording-badge">
              <span className="sv-rec-badge-dot" aria-hidden="true" />
              <span className="sv-rec-badge-word">{rec.recording?.live ? "Recording" : "Starting recording…"}</span>
              {running ? (
                <span className="k2-kit-recording-time" data-testid="voice-recording-time">
                  {running}
                </span>
              ) : null}
            </p>
          ) : null}
          {button.reason ? (
            <p
              id={RECORD_REASON}
              className="k2-kit-recording-note"
              data-testid={button.kind === "record" ? "voice-record-hint" : "voice-record-stop-reason"}
            >
              {button.reason}
            </p>
          ) : null}
          {rec.error ? (
            <p className="k2-kit-recording-error" role="alert" data-testid="voice-recording-error">
              {rec.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Bar({ room, scope, bar }: { room: CallRoom; scope: RefObject<HTMLElement | null>; bar: HTMLElement | null }) {
  const v = useVoice();
  if (v.phase === "idle") return <Joining room={room} />;
  return (
    <>
      <CallBar docked />
      <BarTime scope={scope} />
      <RecordingRow room={room} bar={bar} />
    </>
  );
}

/** The kit's part of the call bar. */
export default function KitCall() {
  const kit = sewKit();
  const rootRef = useRef<HTMLDivElement>(null);
  // The bar's box, as state: Record's place in the kit's row is found in it
  // (useBarSlot), and a ref isn't set yet when a child's effect first runs.
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const room = useVoiceCall((s) => s.room);
  const rooms = useVoiceNames((s) => s.rooms);
  const covered = useVoiceCall((s) => !!s.consent);
  const servers = useServersStore((s) => s.servers);
  // A new call starts clean: the kit keeps its last line after a call ends.
  const key = room ? kitChannelId(room.serverId, room.roomId) : null;
  useEffect(() => {
    if (key) kit.controller.dismissNotice();
  }, [key, kit]);
  // Whether this shell draws your self-view natively (asked once, iOS only).
  useEffect(() => probeNativeSelfView(), []);
  const ui = useMemo<VoiceUi>(() => {
    const username = (id: string) => {
      const s = servers.find((x) => x.id === id);
      return s ? s.username || serverDisplayName(s) : null;
    };
    const { memberRecord, avatar, ...names } = kitNames(room, rooms, username);
    return {
      controller: kit.controller,
      store: kit.store,
      ...names,
      avatar: (memberId: string, size: number) => avatar(memberId, size, kit.video),
      // No Sew member lookup through K2 yet: the rooms list is the phone's
      // member loader (the kit shows a name at once for those it knows);
      // anyone else keeps the fallback.
      wantMembers: (ids: string[]) => {
        const known = ids.map(memberRecord).filter((m): m is Member => m !== null);
        if (known.length) kit.store.applyMembers(known);
      },
    };
  }, [kit, room, rooms, servers]);
  if (!room) return null;
  return (
    <div ref={rootRef} className="sew-kit k2-kit-call" onClickCapture={guard} data-testid="voice-kit">
      <VoiceProvider value={ui}>
        <PeopleArea covered={covered} video={kit.video} />
        <div ref={setBar} className="k2-tile k2-kit-bar">
          <Bar room={room} scope={rootRef} bar={bar} />
        </div>
      </VoiceProvider>
    </div>
  );
}
