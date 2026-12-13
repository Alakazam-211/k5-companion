// The corner sheets stay cheap to match. WebKit finds the rules to try on an
// element by the class, id, attribute name or tag in the last compound of a
// selector. One that starts with a list (:is(), :where(), :not(), :has())
// gives it nothing to look up by, so it is tried on every element on every
// restyle; one found by [class*=…] or [style*=…] lands with the `class` or
// `style` attribute, which nearly every element has. With those, a full
// restyle of an agent list cost about twice what it does now.
import { beforeAll, describe, expect, it } from "vitest";
import { CURVE_SHEETS, curveSheet, ROLE_CLASS_KEYS, USED_ROLE_CLASSES } from "./curveSheet";
import { ROLE_CLASSES } from "./radiusScan";
import { costly, splitTop, styleRules } from "./selectorKeys";

let corners = "";
let index = "";
let sources: Record<string, string> = {};
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const fs = await import("fs");
  corners = fs.readFileSync("src/styles/corners.css", "utf8") as string;
  index = fs.readFileSync("src/styles/index.css", "utf8") as string;
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d: { name: string; isDirectory: () => boolean }) =>
      d.isDirectory() ? (d.name === "shared" ? [] : walk(`${dir}/${d.name}`)) : [`${dir}/${d.name}`]
    );
  sources = Object.fromEntries(
    walk("src")
      .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.startsWith("src/test/"))
      .map((p) => [p, fs.readFileSync(p, "utf8") as string])
  );
});

function costlyIn(css: string, keep: (selector: string, body: string) => boolean = () => true): string[] {
  const bad: string[] = [];
  for (const [list, body] of styleRules(css)) {
    if (!keep(list, body)) continue;
    for (const one of splitTop(list, (c) => c === ",")) {
      const why = costly(one);
      if (why && one !== ":root") bad.push(`${why}: ${one.slice(0, 120)}`);
    }
  }
  return bad;
}

describe("selector keys", () => {
  it("knows a costly selector when it sees one", () => {
    expect(costly(':is(.a, [data-b], .c):not(:where([data-zen-root] *))')).toBe("starts with a list");
    expect(costly('html[x] :where([style*="var(--radius-"], .a)')).toBe("starts with a list");
    expect(costly('html[x] [style*="var(--radius-"]:where(:not(.b))')).toBe("found by its class or style attribute");
    expect(costly('html [class*="rounded-"]::before')).toBe("found by its class or style attribute");
    expect(costly("html :where(.a) > *")).toBe("no key");
    expect(costly('html[x] .k2-tile:where([style*="border: 0px;"])::after')).toBeNull();
    expect(costly('[data-radius~="pill"]:where([style^="height: 12px"])')).toBeNull();
    expect(costly("img:where(.fv-docx *)")).toBeNull();
    expect(costly("html .k2-drawer:where(.k2-tile)")).toBeNull();
  });

  it("guard: every selector in the generated curve sheet has a key of its own", () => {
    expect(costlyIn(curveSheet())).toEqual([]);
    for (const text of Object.values(CURVE_SHEETS)) expect(costlyIn(text)).toEqual([]);
    expect(styleRules(curveSheet()).length).toBeGreaterThan(40);
  });

  it("guard: and in corners.css", () => {
    expect(costlyIn(corners)).toEqual([]);
  });

  it("guard: and in index.css's rules for corners", () => {
    const corner = (s: string, body: string) => /data-corner|radius|rounded-|k2-tile|k2-filled-button|k2-accent-tile|pill/.test(s) || /corner-shape|clip-path|--radius-|--k2-r\b/.test(body);
    expect(costlyIn(index, corner)).toEqual([]);
  });

  it("guard: every rounded-<role> class the app uses is a key (or it would lose its corner)", () => {
    const used = new Set<string>();
    for (const text of Object.values(sources)) for (const m of text.matchAll(/(?<![\w-])rounded-[a-z-]+(?![\w-])/g)) if (ROLE_CLASSES.has(m[0])) used.add(m[0].slice("rounded-".length));
    expect(used.size).toBeGreaterThan(4);
    const listed = new Set<string>(USED_ROLE_CLASSES);
    expect([...used].filter((r) => !listed.has(r)).sort(), "add it to USED_ROLE_CLASSES in curveSheet.ts").toEqual([]);
    expect(ROLE_CLASS_KEYS).toEqual(USED_ROLE_CLASSES.map((r) => `.rounded-${r}`));
  });
});
