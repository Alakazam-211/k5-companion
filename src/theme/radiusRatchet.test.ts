import { beforeAll, describe, expect, it } from "vitest";
import { radiusHits, radiusScanned } from "./radiusScan";
import allowlist from "./radius-allowlist.json";

type Allowed = Record<string, { count: number; reason: string }>;
const allowed = allowlist.files as Allowed;

/** Every source file under src/, as text (keys like "src/zen/X.tsx"). Read
 *  from disk: vitest drops CSS imports. */
let sources: Record<string, string> = {};
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const fs = await import("fs");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d: { name: string; isDirectory: () => boolean }) =>
      d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]
    );
  sources = Object.fromEntries(walk("src").map((path) => [path, fs.readFileSync(path, "utf8") as string]));
});

describe("radius ratchet (docs/radius-tokens.md)", () => {
  it("guard: no file has more hard-coded corner radii than the allowlist says; new files have none", () => {
    const over: string[] = [];
    const under: string[] = [];
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    for (const path of Object.keys(sources).filter(radiusScanned)) {
      const hits = radiusHits(sources[path], path);
      const max = allowed[path]?.count ?? 0;
      if (hits.length > max) over.push(`${path}: ${hits.length} (allowed ${max}): ${hits.map((h) => `${h.line} ${h.text}`).join(" · ")}`);
      else if (hits.length < max) under.push(`${path}: ${hits.length} < ${max}`);
    }
    // A count that dropped: lower it in radius-allowlist.json (it may only go down).
    if (under.length) console.info(`radius ratchet: lower these in src/theme/radius-allowlist.json:\n  ${under.join("\n  ")}`);
    expect(over).toEqual([]);
  });

  it("guard: every allowlisted file says why, and the total only goes down", () => {
    for (const [path, entry] of Object.entries(allowed)) {
      expect(entry.reason.length, path).toBeGreaterThan(3);
      expect(entry.count, path).toBeGreaterThan(0);
    }
    const total = Object.values(allowed).reduce((n, e) => n + e.count, 0);
    expect(total).toBeLessThanOrEqual(allowlist.total);
  });
});

describe("radiusHits", () => {
  it("counts px literals, Tailwind's own scale and literal circles", () => {
    const src = `
      const a = { borderRadius: 12, borderTopLeftRadius: "14px" };
      el.style.borderRadius = "50%";
      const b = <div className="rounded-full rounded-lg rounded rounded-[14px] p-2" />;
      const c = \`.x { border-radius: 8px; }\`;
    `;
    expect(radiusHits(src, "x.tsx").map((h) => h.text.split(/\s*[:=]\s*/)[0])).toEqual([
      "border-radius",
      "borderRadius",
      "borderTopLeftRadius",
      "borderRadius",
      "rounded-full",
      "rounded-lg",
      "rounded",
      "rounded-[14px]",
    ]);
  });

  it("lets roles, squares, inherit and comments through", () => {
    const src = `
      // borderRadius: 12 in a comment
      /* rounded-full in a comment */
      const a = { borderRadius: "var(--radius-card)", borderTopRightRadius: "calc(var(--radius-box) - 4px)" };
      const b = { borderRadius: 0, borderBottomLeftRadius: "inherit", borderTopLeftRadius: undefined };
      const c = <div className="rounded-card rounded-pill rounded-avatar rounded-circle rounded-none" />;
      const rounded = Math.round(x);
    `;
    expect(radiusHits(src, "x.tsx")).toEqual([]);
    expect(radiusHits(".a { border-radius: var(--radius-pill) !important; } .b { border-radius: 0; } .c { border-top-left-radius: 6px; }", "x.css").map((h) => h.line)).toEqual([1]);
  });
});
