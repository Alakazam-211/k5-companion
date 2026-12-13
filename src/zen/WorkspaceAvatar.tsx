import "./workspaceAvatar.css";
import { useShownIcon } from "./agentPictureStore";
import { GlassPicture } from "./GlassPicture";

/** At or below this size the glass sheen is softened (28px headers). */
export const AVATAR_SMALL_PX = 32;
/** Above this size the rim is the large one (corners.ts AVATAR_RINGS). */
export const AVATAR_LARGE_PX = 56;

type Props = {
  initial: string;
  color?: string | null;
  iconUrl?: string | null;
  size: number;
  fontSize: number;
  fallback?: string;
};

export function WorkspaceAvatar({
  initial,
  color,
  iconUrl,
  size,
  fontSize,
  fallback = "var(--color-bg-elevated)",
}: Props) {
  const small = size <= AVATAR_SMALL_PX;
  // The device's copy of an http(s) or by-rev picture (agentPictureStore).
  const icon = useShownIcon(iconUrl);
  const ink = color ? "#fff" : "var(--color-text-primary)";
  const plain = (shown: string | null) => (
    <span
      data-testid="workspace-avatar"
      className={`k2-avatar${small ? " k2-avatar-sm" : size > AVATAR_LARGE_PX ? " k2-avatar-lg" : ""} flex items-center justify-center shrink-0 font-bold overflow-hidden`}
      data-radius="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: "var(--radius-avatar)",
        background: color || fallback,
        fontSize,
        color: ink,
        position: "relative",
        // Own stacking context: the glass layer stays inside the avatar,
        // so a sibling activity dot (later in the DOM) paints above it.
        zIndex: 0,
      }}
    >
      {shown ? (
        <img
          src={shown}
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "center",
          }}
        />
      ) : (
        initial
      )}
      {/* Glass edge (rim + top sheen), over the image or the initial. */}
      <span
        aria-hidden
        data-testid="workspace-avatar-glass"
        className="k2-avatar-glass"
        style={{ pointerEvents: "none", borderRadius: "inherit", zIndex: 1 }}
      />
    </span>
  );
  return (
    <GlassPicture size={size} fill={color || fallback} src={icon} glass plain={plain} host={{ "data-testid": "workspace-avatar" }} text={{ fontSize, color: ink }}>
      {initial}
    </GlassPicture>
  );
}
