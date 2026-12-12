import { create } from "zustand";
import { applyCorners, readCornerShape, squircleEngine, writeCornerShape, type CornerShape, type SquircleEngine } from "./corners";

/** Settings → Themes → Corner shape: Round or Squircle, on this device
 *  (corners.ts; the same key as desktop's Glass choice). */
type CornerState = {
  /** As chosen (a saved Squircle with no way to draw it shows Round). */
  shape: CornerShape;
  /** How this engine draws Squircle; null hides the row. */
  engine: SquircleEngine | null;
  /** The last pick couldn't be saved (it still applies, for this session). */
  saveFailed: boolean;
  setShape: (shape: CornerShape) => void;
};

const engine = squircleEngine();

export const useCornerStore = create<CornerState>((set) => ({
  shape: readCornerShape(),
  engine,
  saveFailed: false,
  setShape: (shape) => {
    const saved = writeCornerShape(shape);
    applyCorners(shape, undefined, engine);
    set({ shape, saveFailed: !saved });
  },
}));
