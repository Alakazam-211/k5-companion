import { beforeAll, describe, expect, it } from "vitest";

// scripts/partner-zones-env.sh, the release builds' check of
// VITE_K2_SERVED_ZONES: unset stops the build; set but empty goes on with
// no partner zones (a release before a partner's written OK is on file);
// a bad entry stops it. It never prints the value, nor how many zones.
// Example zones only.

// Node's modules by name: the app's tsconfig has no Node types (DOM only).
type Any = any;
const load = (m: string): Promise<Any> => import(/* @vite-ignore */ m);
let cp: Any, path: Any;
let SCRIPT = "";
beforeAll(async () => {
  [cp, path] = await Promise.all(["node:child_process", "node:path"].map(load));
  const url: Any = await load("node:url");
  SCRIPT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..", "scripts", "partner-zones-env.sh");
});

/** Run the check with `value` (undefined: unset). */
function run(value: string | undefined): { code: number; out: string } {
  const env: Record<string, string> = { PATH: (globalThis as Any).process?.env?.PATH ?? "/usr/bin:/bin" };
  if (value !== undefined) env.VITE_K2_SERVED_ZONES = value;
  const r = cp.spawnSync("bash", ["-c", 'source "$0"; require_partner_zones_env && echo "STATE=$(partner_zones_state)"', SCRIPT], {
    env,
    encoding: "utf8",
  });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("the release check of VITE_K2_SERVED_ZONES", () => {
  it("unset: the build stops, naming only the variable", () => {
    const r = run(undefined);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("VITE_K2_SERVED_ZONES is not set");
  });

  it("set but empty: the build goes on with no partner zones", () => {
    for (const v of ["", " , "]) {
      const r = run(v);
      expect(r.code, JSON.stringify(v)).toBe(0);
      expect(r.out).toContain("Partner sign-in: no partner zones in this build");
      expect(r.out).toContain("STATE=empty");
    }
  });

  it("set: goes on, printing neither the value nor how many zones", () => {
    const r = run("partner.example, box.other.example");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Partner sign-in: partner zones set (value not printed)");
    expect(r.out).toContain("STATE=set");
    expect(r.out).not.toContain("partner.example");
    expect(r.out).not.toContain("other.example");
    expect(r.out).not.toMatch(/\b2\b/);
  });

  it("a bad entry stops the build, naming only its position", () => {
    const r = run("partner.example *.bad.example");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("entry 2 is not a zone");
    expect(r.out).not.toContain("bad.example");
  });
});
