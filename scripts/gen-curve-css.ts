// Writes src/styles/curve.css and curveStrong.css from src/theme/curveSheet.ts.
// Plain Node, no install:
//
//   node --experimental-strip-types scripts/gen-curve-css.ts

import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CURVE_SHEETS } from "../src/theme/curveSheet.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const [file, css] of Object.entries(CURVE_SHEETS)) {
  writeFileSync(path.join(root, file), css);
  console.log(file);
}
