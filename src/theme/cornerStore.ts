import { create } from "zustand";
import {
  applyCorners,
  readAppleNativeOn,
  readCornerShape,
  readCurveChoice,
  readMaskOn,
  squircleEngine,
  writeAppleNativeOn,
  writeCornerShape,
  writeCurveChoice,
  writeMaskOn,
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
  /** Temporary, Diagnostics only: Squircle by mask instead of Plain. */
  maskOn: boolean;
  setMaskOn: (on: boolean) => void;
  /** Temporary, Diagnostics only: the engine's own corners on an iPhone. */
  appleNativeOn: boolean;
  setAppleNativeOn: (on: boolean) => void;
  /** Temporary, Diagnostics only: matched corners, the true curve, or a
   *  stronger one. */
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
    applyCorners(shape, undefined, squircleEngine(get().maskOn, get().appleNativeOn, get().curve), get().curve);
    set({ shape, saveFailed: !saved });
  },
  maskOn: readMaskOn(),
  engine: squircleEngine(),
  setMaskOn: (on) => {
    writeMaskOn(on);
    const engine = squircleEngine(on, get().appleNativeOn, get().curve);
    applyCorners(get().shape, undefined, engine, get().curve);
    set({ maskOn: on, engine });
  },
  appleNativeOn: readAppleNativeOn(),
  setAppleNativeOn: (on) => {
    writeAppleNativeOn(on);
    const engine = squircleEngine(get().maskOn, on, get().curve);
    applyCorners(get().shape, undefined, engine, get().curve);
    set({ appleNativeOn: on, engine });
  },
  curve: readCurveChoice(),
  setCurve: (curve) => {
    writeCurveChoice(curve);
    const engine = squircleEngine(get().maskOn, get().appleNativeOn, curve);
    applyCorners(get().shape, undefined, engine, curve);
    set({ curve, engine });
  },
}));

/** Large pictures draw their own curve (zen/GlassPicture.tsx): under
 *  Squircle, unless the engine draws corner-shape itself. */
export function useCurvedPictures(): boolean {
  return useCornerStore((s) => s.shape === "squircle" && s.engine !== "native");
}
