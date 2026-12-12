import { useCornerStore } from "../theme/cornerStore";
import { nativeCorners } from "../theme/corners";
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
  const labelId = "corner-mask-label";
  if (nativeCorners()) return null;
  return (
    <div className="flex items-center justify-between" style={{ padding: "0 16px" }} data-testid="server-settings-corner-mask">
      <span id={labelId} className="flex-1 text-[15px]" style={{ minHeight: 40, lineHeight: "40px", color: MUTED }}>
        {squircle ? "Squircle by mask" : "Squircle by mask (pick Squircle first)"}
      </span>
      <Switch on={on} disabled={!squircle} onToggle={() => setOn(!on)} labelledBy={labelId} />
    </div>
  );
}
