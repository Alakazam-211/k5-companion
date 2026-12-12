import { create } from "zustand";
import { applyCorners, readAppleNativeOn, readCornerShape, readMaskOn, squircleEngine, writeAppleNativeOn, writeCornerShape, writeMaskOn, type CornerShape, type SquircleEngine } from "./corners";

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
  /** How Squircle is drawn here now. */
  engine: SquircleEngine;
};

export const useCornerStore = create<CornerState>((set, get) => ({
  shape: readCornerShape(),
  saveFailed: false,
  setShape: (shape) => {
    const saved = writeCornerShape(shape);
    applyCorners(shape, undefined, squircleEngine(get().maskOn, get().appleNativeOn));
    set({ shape, saveFailed: !saved });
  },
  maskOn: readMaskOn(),
  engine: squircleEngine(),
  setMaskOn: (on) => {
    writeMaskOn(on);
    const engine = squircleEngine(on, get().appleNativeOn);
    applyCorners(get().shape, undefined, engine);
    set({ maskOn: on, engine });
  },
  appleNativeOn: readAppleNativeOn(),
  setAppleNativeOn: (on) => {
    writeAppleNativeOn(on);
    const engine = squircleEngine(get().maskOn, on);
    applyCorners(get().shape, undefined, engine);
    set({ appleNativeOn: on, engine });
  },
}));

/** Large pictures draw their own curve (zen/GlassPicture.tsx): under
 *  Squircle, unless the engine draws corner-shape itself. */
export function useCurvedPictures(): boolean {
  return useCornerStore((s) => s.shape === "squircle" && s.engine !== "native");
}
