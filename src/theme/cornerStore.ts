import { create } from "zustand";
import {
  applyCorners,
  readAppleNativeOn,
  readCornerShape,
  readCurveChoice,
  squircleEngine,
  writeAppleNativeOn,
  writeCornerShape,
  writeCurveChoice,
  type CornerShape,
  type CurveChoice,
  type SquircleEngine,
} from "./corners";

/** Settings → Themes → Corner shape: Round or Squircle, on this device
 *  (corners.ts; the same key as desktop's Glass choice). */
type CornerState = {
  shape: CornerShape;
  /** The last pick couldn't be saved (it still applies, for this session). */
  saveFailed: boolean;
  setShape: (shape: CornerShape) => void;
  /** Temporary, Diagnostics only: the engine's own corners on an iPhone. */
  appleNativeOn: boolean;
  setAppleNativeOn: (on: boolean) => void;
  /** Temporary, Diagnostics only: the true curve, or Plain to compare. */
  curve: CurveChoice;
  setCurve: (choice: CurveChoice) => void;
  /** How Squircle is drawn here now. */
  engine: SquircleEngine;
};

export const useCornerStore = create<CornerState>((set, get) => ({
  shape: readCornerShape(),
  saveFailed: false,
  setShape: (shape) => {
    const saved = writeCornerShape(shape);
    applyCorners(shape, undefined, squircleEngine(get().appleNativeOn, get().curve));
    set({ shape, saveFailed: !saved });
  },
  engine: squircleEngine(),
  appleNativeOn: readAppleNativeOn(),
  setAppleNativeOn: (on) => {
    writeAppleNativeOn(on);
    const engine = squircleEngine(on, get().curve);
    applyCorners(get().shape, undefined, engine);
    set({ appleNativeOn: on, engine });
  },
  curve: readCurveChoice(),
  setCurve: (curve) => {
    writeCurveChoice(curve);
    const engine = squircleEngine(get().appleNativeOn, curve);
    applyCorners(get().shape, undefined, engine);
    set({ curve, engine });
  },
}));

/** Pictures draw their own curve (zen/GlassPicture.tsx): under Squircle,
 *  unless the engine draws corner-shape itself. Beside Plain's corners only
 *  the large ones do, where a round corner's flat sides show. */
export function useCurvedPictures(): "all" | "large" | "none" {
  return useCornerStore((s) => (s.shape !== "squircle" || s.engine === "native" ? "none" : s.engine === "curve" ? "all" : "large"));
}
