// The pictures of Home chat (desktop `HomeChatGlyphs.tsx`):
//   - a person: their picture, else their initials on their colour (the
//     daemon's username hash, `personColor`), in the ink that reads better;
//     round, like the phone's agent avatars;
//   - a channel: `#` for an open channel, a lock for an invite-only one
//     (null: not known yet, drawn as `#`), in the app's line-icon stroke.
// Shared by the chat view and Home's person / channel rows (`glass` gives
// a row's avatar the agent avatars' glass edge).

import { personColor, personInitials, personInk } from "./homeChatModel";
import { usePersonPicture, type PersonPictureRef } from "./personPictures";
import { GlassPicture } from "../GlassPicture";
import "../workspaceAvatar.css";

/** The agent avatars' glass edge (rim + top sheen), over the picture. */
function GlassEdge() {
  return <span aria-hidden className="k2-avatar-glass" style={{ pointerEvents: "none", borderRadius: "inherit", zIndex: 1 }} />;
}

export function PersonAvatar({
  username,
  name,
  picture = null,
  pictureOf = null,
  size = 32,
  testId,
  fontSize,
  glass = false,
}: {
  /** Their username on that server (their colour comes from it). */
  username: string;
  /** Their shown name (the initials). */
  name: string;
  /** A `data:image/…` picture the row already carries (legacy). */
  picture?: string | null;
  /** Who they are on which server: their profile picture by `pictureRev`
   *  (personPictures.ts), fetched when due. `picture` wins when set. */
  pictureOf?: PersonPictureRef | null;
  size?: number;
  testId?: string;
  /** The initials' size (default: from `size`). */
  fontSize?: number;
  /** The glass edge (Home rows, beside agent avatars). */
  glass?: boolean;
}) {
  const loaded = usePersonPicture(pictureOf);
  const photo = picture || loaded;
  const color = personColor(username || name);
  const textPx = fontSize ?? Math.round(size * (size >= 20 ? 0.4 : 0.5));
  const plain = (shown: string | null) => (
    <span
      aria-hidden
      data-testid={testId}
      data-person-avatar={shown ? "picture" : "initials"}
      data-person-color={color}
      className={`k2-avatar${glass && size <= 32 ? " k2-avatar-sm" : ""} flex items-center justify-center shrink-0 font-bold overflow-hidden`}
      data-radius="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: "var(--radius-avatar)",
        background: color,
        color: personInk(color),
        fontSize: textPx,
        lineHeight: 1,
        position: "relative",
        zIndex: 0,
      }}
    >
      {shown ? (
        <img src={shown} alt="" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      ) : (
        personInitials(name, size)
      )}
      {glass ? <GlassEdge /> : null}
    </span>
  );
  return (
    <GlassPicture
      size={size}
      fill={color}
      src={photo}
      glass={glass}
      plain={plain}
      host={{ "aria-hidden": true, "data-testid": testId, "data-person-avatar": photo ? "picture" : "initials", "data-person-color": color }}
      text={{ fontSize: textPx, color: personInk(color), lineHeight: 1 }}
    >
      {personInitials(name, size)}
    </GlassPicture>
  );
}

/** A channel's glyph: `#` open, a lock invite-only (lucide hash / lock). */
export function ChannelGlyph({ inviteOnly, size = 16 }: { inviteOnly: boolean | null | undefined; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-channel-glyph={inviteOnly ? "lock" : "hash"}
      className="shrink-0"
    >
      {inviteOnly ? (
        <>
          <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </>
      ) : (
        <>
          <line x1="4" x2="20" y1="9" y2="9" />
          <line x1="4" x2="20" y1="15" y2="15" />
          <line x1="10" x2="8" y1="3" y2="21" />
          <line x1="16" x2="14" y1="3" y2="21" />
        </>
      )}
    </svg>
  );
}

/** A channel avatar for the header: the glyph on a soft round tile. */
export function ChannelAvatar({
  inviteOnly,
  size = 42,
  testId = "home-chat-channel-avatar",
  glass = false,
}: {
  inviteOnly: boolean | null | undefined;
  size?: number;
  testId?: string;
  /** The glass edge and a hairline ring (Home rows). */
  glass?: boolean;
}) {
  const only = inviteOnly === null || inviteOnly === undefined ? undefined : String(inviteOnly);
  const ink = glass ? "var(--color-text-secondary)" : "var(--color-text-primary)";
  const glyph = <ChannelGlyph inviteOnly={inviteOnly} size={Math.round(size * (glass ? 0.42 : 0.45))} />;
  const plain = () => (
    <span
      aria-hidden
      data-testid={testId}
      data-invite-only={only}
      className={`k2-avatar${glass && size <= 32 ? " k2-avatar-sm" : ""} flex items-center justify-center shrink-0 overflow-hidden`}
      data-radius="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: "var(--radius-avatar)",
        background: "var(--color-bg-elevated)",
        color: ink,
        boxShadow: glass ? "inset 0 0 0 1px var(--color-control-edge)" : undefined,
        position: "relative",
        zIndex: 0,
      }}
    >
      {glyph}
      {glass ? <GlassEdge /> : null}
    </span>
  );
  return (
    <GlassPicture
      size={size}
      fill="var(--color-bg-elevated)"
      src={null}
      glass={glass}
      ring={glass ? "var(--color-control-edge)" : undefined}
      plain={plain}
      host={{ "aria-hidden": true, "data-testid": testId, "data-invite-only": only }}
      text={{ color: ink }}
    >
      {glyph}
    </GlassPicture>
  );
}

/** lucide "phone": a person row's hold-menu Call. */
export function CallGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden data-testid="call-glyph">
      <path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
    </svg>
  );
}
