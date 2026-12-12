import { useCornerStore } from "../theme/cornerStore";
import { appleNativeAvailable, curveAvailable, nativeCorners, type CurveChoice } from "../theme/corners";
import { Segments } from "./ThemesPage";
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

const CURVES: readonly { id: CurveChoice; label: string }[] = [
  { id: "simple", label: "Simple" },
  { id: "curve", label: "True curve" },
  { id: "between", label: "In between" },
  { id: "stronger", label: "Stronger" },
];
/** Which one is on, in words. */
const CURVE_NOW: Readonly<Record<CurveChoice, string>> = {
  simple: "On now: Simple. Ordinary round corners, sized to look like a squircle.",
  curve: "On now: True curve (1.6). The exact squircle.",
  between: "On now: In between (1.8). A little stronger, only here to compare.",
  stronger: "On now: Stronger (2). A full squircle, only here to compare.",
};

/** Diagnostics → Squircle corners (temporary): flip the message box and its
 *  Send button between Plain's matched corner, the true curve and two
 *  stronger ones, live, and say which is on. Hidden where the engine draws squircles
 *  itself. */
export function CornerCurveRow() {
  const squircle = useCornerStore((s) => s.shape === "squircle");
  const engine = useCornerStore((s) => s.engine);
  const curve = useCornerStore((s) => s.curve);
  const setCurve = useCornerStore((s) => s.setCurve);
  const appleOn = useCornerStore((s) => s.appleNativeOn);
  if (nativeCorners(appleOn)) return null;
  const can = curveAvailable();
  const now = !squircle
    ? "Pick Squircle first."
    : !can
      ? "On now: Simple. The other two need iOS 18.4."
      : engine === "mask"
        ? "On now: Squircle by mask. Turn it off to compare these."
        : CURVE_NOW[curve];
  return (
    <div style={{ padding: "6px 16px 10px" }} data-testid="server-settings-corner-curve">
      <div className="text-[15px]" style={{ minHeight: 34, lineHeight: "34px", color: MUTED }}>
        Squircle corners
      </div>
      <Segments
        options={CURVES}
        value={squircle && !can ? "simple" : curve}
        onPick={setCurve}
        label="Squircle corners"
        testId="corner-curve"
        disabled={!squircle || !can || engine === "mask"}
      />
      <p className="text-[13px] leading-snug" style={{ marginTop: 8, color: MUTED }} aria-live="polite" data-testid="corner-curve-now">
        {now}
        {squircle ? " Changes the message box and its Send button. Big pictures stay at True curve." : ""}
      </p>
    </div>
  );
}
