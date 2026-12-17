import { beforeAll, describe, expect, it } from "vitest";
import { HOSTED_ZONES } from "./hostedZones";

// Links that open the app by themselves name the hosted zones only. A
// partner zone (lib/partnerZones) never goes into iOS `applinks:` or an
// Android `autoVerify` intent filter: that would publish it, and partner
// pair links open through scanning, typing the code, or the page's
// k2companion:// button instead.

// Node's modules by name: the app's tsconfig has no Node types (DOM only).
type Any = any;
const load = (m: string): Promise<Any> => import(/* @vite-ignore */ m);
let fs: Any, path: Any;
let ROOT = "";
beforeAll(async () => {
  [fs, path] = await Promise.all(["node:fs", "node:path"].map(load));
  const url: Any = await load("node:url");
  ROOT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..");
});

const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** `host` is a hosted zone, or a wildcard or name under one. */
function hostedName(host: string): boolean {
  const h = host.replace(/^\*\./, "");
  return HOSTED_ZONES.some((z) => h === z || h.endsWith(`.${z}`));
}

describe("app links name hosted zones only", () => {
  it("iOS applinks", () => {
    for (const rel of [
      "src-tauri/gen/apple/k2so-companion_iOS/k2so-companion_iOS.entitlements",
      "src-tauri/gen/apple/k2so-companion_iOS/k2so-companion_iOS.debug.entitlements",
    ]) {
      const hosts = [...read(rel).matchAll(/applinks:([^<\s]+)/g)].map((m) => m[1]);
      expect(hosts.length, rel).toBeGreaterThan(0);
      for (const h of hosts) expect(hostedName(h), `${rel}: ${h}`).toBe(true);
    }
  });

  it("Android autoVerify intent filters", () => {
    const xml = read("src-tauri/gen/android/app/src/main/AndroidManifest.xml");
    const filters = [...xml.matchAll(/<intent-filter[^>]*android:autoVerify="true"[^>]*>([\s\S]*?)<\/intent-filter>/g)].map((m) => m[1]);
    expect(filters.length).toBeGreaterThan(0);
    for (const f of filters) {
      for (const m of f.matchAll(/android:host="([^"]+)"/g)) expect(hostedName(m[1]), m[1]).toBe(true);
    }
  });
});
