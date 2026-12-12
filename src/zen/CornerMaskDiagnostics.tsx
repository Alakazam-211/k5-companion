import { useCornerStore } from "../theme/cornerStore";
import { appleNativeAvailable, nativeCorners } from "../theme/corners";
import { Switch } from "./ZenSettings";

const MUTED = "var(--color-text-muted)";

/** Diagnostics → Squircle by mask (temporary): compare the two ways this
 *  iPhone can draw Settings → Themes → Corner shape → Squircle, the closest
 *  round corner (off) and an exact squircle mask (on). Hidden where the
 *  engine draws squircles itself. */
export function CornerMaskRow() {
  const on = useCornerStore((s) => s.maskOn);
  const setOn = useCornerStore((s) => s.setMaskOn);
  const squircle = useCornerStore((s) => s.shape === "squircle");
  const appleOn = useCornerStore((s) => s.appleNativeOn);
  const labelId = "corner-mask-label";
  if (nativeCorners(appleOn)) return null;
  return (
    <div className="flex items-center justify-between" style={{ padding: "0 16px" }} data-testid="server-settings-corner-mask">
      <span id={labelId} className="flex-1 text-[15px]" style={{ minHeight: 40, lineHeight: "40px", color: MUTED }}>
        {squircle ? "Squircle by mask" : "Squircle by mask (pick Squircle first)"}
      </span>
      <Switch on={on} disabled={!squircle} onToggle={() => setOn(!on)} labelledBy={labelId} />
    </div>
  );
}

/** Diagnostics → Apple's own squircles (temporary): the engine's own
 *  corner-shape on this iPhone, held back for everyone else until it has
 *  been checked (corners.ts HOLD_APPLE_NATIVE). Hidden before iOS 27.3. */
export function AppleNativeCornersRow() {
  const on = useCornerStore((s) => s.appleNativeOn);
  const setOn = useCornerStore((s) => s.setAppleNativeOn);
  const squircle = useCornerStore((s) => s.shape === "squircle");
  const labelId = "corner-apple-native-label";
  if (!appleNativeAvailable()) return null;
  return (
    <div className="flex items-center justify-between" style={{ padding: "0 16px" }} data-testid="server-settings-corner-apple-native">
      <span id={labelId} className="flex-1 text-[15px]" style={{ minHeight: 40, lineHeight: "40px", color: MUTED }}>
        {squircle ? "Apple's own squircles" : "Apple's own squircles (pick Squircle first)"}
      </span>
      <Switch on={on} disabled={!squircle} onToggle={() => setOn(!on)} labelledBy={labelId} />
    </div>
  );
}
