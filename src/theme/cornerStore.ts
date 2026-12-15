import { create } from "zustand";
import { applyCorners, readCornerShape, squircleEngine, writeCornerShape, type CornerShape, type SquircleEngine } from "./corners";

/** Settings → Themes → Corner shape: Round or Squircle, on this device
 *  (corners.ts; the same key as desktop's Glass choice). */
type CornerState = {
  shape: CornerShape;
  /** The last pick couldn't be saved (it still applies, for this session). */
  saveFailed: boolean;
  setShape: (shape: CornerShape) => void;
  /** How Squircle is drawn here now. */
  engine: SquircleEngine;
};

export const useCornerStore = create<CornerState>((set) => ({
  shape: readCornerShape(),
  saveFailed: false,
  setShape: (shape) => {
    const saved = writeCornerShape(shape);
    applyCorners(shape, undefined, squircleEngine());
    set({ shape, saveFailed: !saved });
  },
  engine: squircleEngine(),
}));

/** Pictures draw their own curve (zen/GlassPicture.tsx): under Squircle,
 *  unless the engine draws corner-shape itself. Beside Plain's corners only
 *  the large ones do, where a round corner's flat sides show. */
export function useCurvedPictures(): "all" | "large" | "none" {
  return useCornerStore((s) => (s.shape !== "squircle" || s.engine === "native" ? "none" : s.engine === "curve" ? "all" : "large"));
}
