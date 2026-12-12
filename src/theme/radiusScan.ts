// The radius ratchet's counter (radiusRatchet.test.ts): hard-coded corner
// radii in a source file, i.e. any radius that doesn't read a role from
// src/styles/corners.css. Pure (text in, count out), so the test and a
// one-off `node --experimental-strip-types` run agree.

/** Tailwind classes that are roles (corners.css's @utility rounded-<role>). */
export const ROLE_CLASSES: ReadonlySet<string> = new Set(
  [
    "box",
    "group",
    "sheet",
    "card",
    "field-multiline",
    "menu",
    "field",
    "composer",
    "drawer",
    "row",
    "bubble",
    "bubble-tail",
    "button",
    "control",
    "chip",
    "tag",
    "mark",
    "pill",
    "avatar",
    "circle",
  ].map((r) => `rounded-${r}`)
);

/** Square on purpose, or taken from the parent: not a hard-coded corner. */
const NEUTRAL = /^\s*(?:0|0px|"0"|'0'|"0px"|'0px'|"inherit"|'inherit'|inherit|initial|unset|undefined|null|"")\s*$/;

function stripComments(src: string, css: boolean): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  if (!css) out = out.replace(/(^|[^:"'`\w\\])\/\/.*$/gm, "$1");
  return out;
}

export type RadiusHit = { line: number; text: string };

function lineOf(src: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (src.charCodeAt(i) === 10) n++;
  return n;
}

/** Every hard-coded radius in one file's text. `path` picks CSS or TS rules. */
export function radiusHits(src: string, path: string): RadiusHit[] {
  const css = path.endsWith(".css");
  const text = stripComments(src, css);
  const hits: RadiusHit[] = [];
  const hit = (index: number, what: string) => hits.push({ line: lineOf(text, index), text: what.trim().slice(0, 80) });

  // CSS declarations, in .css files and in CSS inside TS strings.
  const decl = /border(?:-(?:top|bottom|start|end))?(?:-(?:left|right|start|end))?-radius\s*:\s*([^;}{"`]+)/g;
  for (let m = decl.exec(text); m; m = decl.exec(text)) {
    const value = m[1].replace(/!important/, "").trim();
    if (/var\(--radius-/.test(value) || NEUTRAL.test(value)) continue;
    hit(m.index, m[0]);
  }
  if (css) return hits;

  // JS style properties: `borderRadius: 12`, `style.borderTopLeftRadius = …`.
  const prop = /\bborder(?:Top|Bottom|Start|End)?(?:Left|Right|Start|End)?Radius\s*(?::|=(?!=))\s*([^,}\n;]+)/g;
  for (let m = prop.exec(text); m; m = prop.exec(text)) {
    const value = m[1].trim();
    if (/var\(--radius-/.test(value) || NEUTRAL.test(value)) continue;
    hit(m.index, m[0]);
  }

  // Tailwind classes inside string and template literals.
  const strings = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (let s = strings.exec(text); s; s = strings.exec(text)) {
    const cls = /(?<![\w-])rounded(?:-\[[^\]\s]+\]|(?:-[a-z0-9]+)+)?(?![\w-])/g;
    for (let m = cls.exec(s[0]); m; m = cls.exec(s[0])) {
      if (ROLE_CLASSES.has(m[0]) || m[0] === "rounded-none") continue;
      hit(s.index + m.index, m[0]);
    }
  }
  return hits;
}

/** Files the ratchet never counts: the role definitions themselves, the
 *  squircle drawing, this counter, and tests. */
export function radiusScanned(path: string): boolean {
  if (!/\.(tsx?|css)$/.test(path)) return false;
  if (/\.test\.tsx?$/.test(path) || /\.wktest\.tsx?$/.test(path) || path.startsWith("src/test/")) return false;
  return ![
    "src/styles/corners.css",
    "src/styles/curve.css",
    "src/styles/curveStrong.css",
    "src/theme/corners.ts",
    "src/theme/curveSheet.ts",
    "src/theme/radiusScan.ts",
    "src/lib/squircleSvg.ts",
  ].includes(path);
}
