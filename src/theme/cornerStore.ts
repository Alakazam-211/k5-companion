import { create } from "zustand";
import { applyCorners, readCornerShape, readMaskOn, squircleEngine, writeCornerShape, writeMaskOn, type CornerShape } from "./corners";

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
};

export const useCornerStore = create<CornerState>((set, get) => ({
  shape: readCornerShape(),
  saveFailed: false,
  setShape: (shape) => {
    const saved = writeCornerShape(shape);
    applyCorners(shape, undefined, squircleEngine(get().maskOn));
    set({ shape, saveFailed: !saved });
  },
  maskOn: readMaskOn(),
  setMaskOn: (on) => {
    writeMaskOn(on);
    applyCorners(get().shape, undefined, squircleEngine(on));
    set({ maskOn: on });
  },
}));
