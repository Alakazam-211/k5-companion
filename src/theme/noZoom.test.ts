import { beforeAll, describe, expect, it } from "vitest";

// The phone never zooms its page, and this keeps it that way.
//
// Why: curve.css registers `--k2-crp` (`@property`, <length-percentage>),
// a computed copy of the corner radius that every `clip-path: shape()`
// reads. WebKit zooms a value read from a typed `@property` a second time
// whenever the page is zoomed (CSS `zoom`, or WKWebView's pageZoom), so
// any zoom would quietly draw every true-curve corner at the wrong size.
// A zoom feature (bigger text, a scaled layout) must use font sizes, never
// zoom, or first take `--k2-crp` out of the generator (src/theme/curveSheet.ts).
//
// Also check the corners at the scaled size if the app ever runs as an iPad
// app on a Mac ("Designed for iPad"), where the system may scale the page.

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

function files(dir: string, exts: RegExp): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "target" || e.name === "gen") continue;
      out.push(...files(p, exts));
    } else if (exts.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Lines that would zoom the page, with where they are. */
function hits(list: string[], pattern: RegExp): string[] {
  const found: string[] = [];
  for (const f of list) {
    (fs.readFileSync(f, "utf8") as string).split("\n").forEach((line: string, i: number) => {
      if (pattern.test(line)) found.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
    });
  }
  return found;
}

describe("the page is never zoomed (registered --k2-crp)", () => {
  it("no CSS zoom in the web UI: stylesheets, inline styles or style writes", () => {
    const web = files(path.join(ROOT, "src"), /\.(css|ts|tsx)$/);
    // `zoom:` as a CSS property or a style object key, `style.zoom`, or
    // setting it by name.
    const zoom = /(^|[\s;{,"'])zoom\s*:|\.style\.zoom\b|setProperty\(\s*["']zoom["']/;
    expect(hits(web, zoom)).toEqual([]);
  });

  it("no page zoom from the native shell", () => {
    const native = files(path.join(ROOT, "src-tauri", "src"), /\.(rs|swift|m|mm)$/);
    expect(hits(native, /pageZoom|setPageZoom|set_zoom|textZoom|magnification/i)).toEqual([]);
  });

  it("curve.css still registers --k2-crp (else this guard can go)", () => {
    const css: string = fs.readFileSync(path.join(ROOT, "src", "styles", "curve.css"), "utf8");
    expect(css).toMatch(/@property --k2-crp/);
  });
});
