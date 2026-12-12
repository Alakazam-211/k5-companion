// Hard-coded corner radii, per file (the radius ratchet's counter,
// src/theme/radiusScan.ts). Plain Node, no install:
//
//   node --experimental-strip-types scripts/radius-scan.ts            # counts per file
//   node --experimental-strip-types scripts/radius-scan.ts src/zen/X.tsx  # each hit
//   node --experimental-strip-types scripts/radius-scan.ts --json     # the allowlist's shape

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { radiusHits, radiusScanned } from "../src/theme/radiusScan.ts";

const args = process.argv.slice(2);
const json = args.includes("--json");
const named = args.filter((a) => !a.startsWith("--"));
const files = named.length
  ? named
  : execFileSync("git", ["ls-files", "src"], { encoding: "utf8" }).split("\n").filter((f) => f && radiusScanned(f));
const counts: Record<string, number> = {};
let total = 0;
for (const f of files) {
  const hits = radiusHits(readFileSync(f, "utf8"), f);
  if (!hits.length) continue;
  counts[f] = hits.length;
  total += hits.length;
  if (named.length) for (const h of hits) console.log(`${f}:${h.line}  ${h.text}`);
}
if (json) console.log(JSON.stringify(counts, null, 2));
else if (!named.length) {
  for (const [f, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(4), f);
}
console.log(`total ${total} in ${Object.keys(counts).length} files`);
