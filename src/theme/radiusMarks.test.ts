// An inline role is marked beside it. corners.css and curve.css find an
// element whose inline style reads var(--radius-<role>) by its
// data-radius="<role …>" (selectorKeys.test.ts says why), so the two have to
// travel together: a style without its mark keeps Round's corner under
// Squircle, a mark without its style draws a corner nobody asked for.
import { beforeAll, describe, expect, it } from "vitest";
import ts from "typescript";

let sources: Record<string, string> = {};
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const fs = await import("fs");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d: { name: string; isDirectory: () => boolean }) =>
      d.isDirectory() ? (d.name === "shared" ? [] : walk(`${dir}/${d.name}`)) : [`${dir}/${d.name}`]
    );
  sources = Object.fromEntries(
    walk("src")
      .filter((p) => /\.tsx$/.test(p) && !/\.test\.tsx$/.test(p) && !p.startsWith("src/test/") && !p.startsWith("src/preview/"))
      .map((p) => [p, fs.readFileSync(p, "utf8") as string])
  );
});

/** Components that take a style with a role and mark the element they put
 *  it on themselves (path, component, that element's data-testid). */
const PASSED_IN: readonly [string, string, string][] = [["src/zen/TicketView.tsx", "TicketBubbleBox", "ticket-bubble"]];

const ROLE = /var\(--radius-([a-z-]+)\)/g;
const isText = (n: ts.Node): n is ts.StringLiteralLike | ts.TemplateLiteralLikeNode =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);

/** Every role named in a node's string literals. */
function rolesIn(node: ts.Node, out = new Set<string>()): Set<string> {
  if (isText(node)) for (const m of node.text.matchAll(ROLE)) out.add(m[1]);
  ts.forEachChild(node, (c) => void rolesIn(c, out));
  return out;
}
/** The roles a data-radius attribute or property can say. */
function markRoles(init: ts.Node | undefined): Set<string> {
  const out = new Set<string>();
  const add = (n: ts.Node) => {
    if (isText(n)) for (const r of n.text.split(/\s+/).filter(Boolean)) out.add(r);
    ts.forEachChild(n, add);
  };
  if (init) add(init);
  return out;
}
function attr(el: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return el.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
}

type Finding = { at: string; what: string };
function check(path: string, text: string): Finding[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bad: Finding[] = [];
  const at = (n: ts.Node) => `${path}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const bare = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e) ? bare(e.expression) : e);
  // Variables holding a style with a role: name -> its properties' roles.
  const styleVars = new Map<string, Map<string, Set<string>>>();
  /** A style's roles by property, in order, so a later property overrides
   *  what a spread gave (a conditional part counts whole). */
  const byProp = (expr: ts.Expression): Map<string, Set<string>> => {
    const e = bare(expr);
    const out = new Map<string, Set<string>>();
    if (ts.isIdentifier(e) && styleVars.has(e.text)) return new Map(styleVars.get(e.text));
    if (!ts.isObjectLiteralExpression(e)) {
      out.set("*", rolesIn(e));
      return out;
    }
    let n = 0;
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) for (const [k, v] of byProp(p.expression)) out.set(k === "*" ? `*${n++}` : k, v);
      else if (ts.isPropertyAssignment(p)) out.set(p.name.getText().replace(/["']/g, ""), rolesIn(p.initializer));
    }
    return out;
  };
  const visitVars = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isObjectLiteralExpression(bare(n.initializer))) {
      const props = byProp(n.initializer);
      if ([...props.values()].some((r) => r.size)) styleVars.set(n.name.text, props);
    }
    ts.forEachChild(n, visitVars);
  };
  visitVars(sf);
  /** The roles a style expression carries. */
  const styleRoles = (expr: ts.Node): Set<string> => {
    const e = ts.isJsxExpression(expr) ? expr.expression : (expr as ts.Expression);
    const roles = new Set<string>();
    if (e) for (const r of byProp(e).values()) for (const x of r) roles.add(x);
    return roles;
  };
  const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

  const visit = (n: ts.Node) => {
    // A JSX element: its style's roles and its mark agree.
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const style = attr(n, "style");
      const mark = attr(n, "data-radius");
      const want = style?.initializer ? styleRoles(style.initializer) : new Set<string>();
      const said = markRoles(mark?.initializer);
      const tag = n.tagName.getText();
      const testId = (attr(n, "data-testid")?.initializer as ts.StringLiteral | undefined)?.text;
      if (/^[A-Z]/.test(tag) || tag.includes(".")) {
        // A component: it marks the element it puts the style on.
        if (want.size && !PASSED_IN.some(([p, c]) => p === path && c === tag)) bad.push({ at: at(n), what: `<${tag}> takes a style with a role: mark the element it lands on, and list it in PASSED_IN` });
      } else if (PASSED_IN.some(([p, , id]) => p === path && id === testId)) {
        if (!said.size) bad.push({ at: at(n), what: "passed-in style lost its mark" });
      } else if (!same(want, said)) bad.push({ at: at(n), what: `style reads [${[...want]}], data-radius says [${[...said]}]` });
    }
    // An object of props (spread onto an element) with a style.
    if (ts.isObjectLiteralExpression(n)) {
      const prop = (name: string) => n.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText().replace(/["']/g, "") === name);
      const style = prop("style");
      if (style && !ts.isJsxExpression(n.parent)) {
        const want = styleRoles(style.initializer);
        const said = markRoles(prop("data-radius")?.initializer);
        if (want.size && !same(want, said)) bad.push({ at: at(n), what: `props' style reads [${[...want]}], data-radius says [${[...said]}]` });
      }
    }
    // A role anywhere else: only in a style variable, used where it is marked.
    if (isText(n) && ROLE.test(n.text)) {
      ROLE.lastIndex = 0;
      let p: ts.Node | undefined = n.parent;
      let home: "style" | "var" | null = null;
      while (p && !home) {
        if (ts.isJsxAttribute(p)) home = p.name.getText() === "style" ? "style" : null;
        else if (ts.isPropertyAssignment(p) && p.name.getText().replace(/["']/g, "") === "style" && ts.isObjectLiteralExpression(p.parent)) home = "style";
        else if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && styleVars.has(p.name.text)) home = "var";
        if (ts.isJsxAttribute(p) || ts.isFunctionLike(p)) break;
        p = p.parent;
      }
      if (!home) bad.push({ at: at(n), what: `var(--radius-…) outside a style: ${n.text.slice(0, 60)}` });
    }
    ROLE.lastIndex = 0;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Every use of a style variable is inside a style.
  const uses = (n: ts.Node) => {
    if (ts.isIdentifier(n) && styleVars.has(n.text) && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
      let p: ts.Node | undefined = n.parent;
      let ok = false;
      while (p && !ok && !ts.isFunctionLike(p)) {
        if ((ts.isJsxAttribute(p) && p.name.getText() === "style") || (ts.isPropertyAssignment(p) && p.name.getText().replace(/["']/g, "") === "style")) ok = true;
        p = p.parent;
      }
      if (!ok) bad.push({ at: at(n), what: `${n.text} (a style with a role) used outside a style` });
    }
    ts.forEachChild(n, uses);
  };
  uses(sf);
  return bad;
}

describe("inline roles carry their mark", () => {
  it("knows a missing or wrong mark", () => {
    const f = (src: string) => check("x.tsx", src).map((b) => b.what);
    expect(f(`const a = <div style={{ borderRadius: "var(--radius-pill)" }} />;`)).toEqual(["style reads [pill], data-radius says []"]);
    expect(f(`const a = <div data-radius="pill" style={{ borderRadius: "var(--radius-pill)" }} />;`)).toEqual([]);
    expect(f(`const a = <div data-radius="card" style={{ color: "red" }} />;`)).toEqual(["style reads [], data-radius says [card]"]);
    expect(f(`const a = <div data-radius={on ? "group" : undefined} style={{ borderRadius: on ? "var(--radius-group)" : undefined }} />;`)).toEqual([]);
    expect(f(`const S = { borderRadius: "var(--radius-row)" };\nconst a = <div style={S} />;`)).toEqual(["style reads [row], data-radius says []"]);
    expect(f(`const S = { borderRadius: "var(--radius-row)" };\nconst a = <div data-radius="row" style={{ ...S, gap: 2 }} />;`)).toEqual([]);
    expect(f(`const S = { borderRadius: "var(--radius-row)" };\nfoo(S);`)).toEqual(["S (a style with a role) used outside a style"]);
    expect(f(`el.style.borderRadius = "var(--radius-box)";`)).toEqual(["var(--radius-…) outside a style: var(--radius-box)"]);
  });

  it("guard: every element whose inline style reads a role says it in data-radius, and no other", () => {
    let seen = 0;
    const bad: string[] = [];
    for (const [path, text] of Object.entries(sources)) {
      if (!text.includes("--radius-") && !text.includes("data-radius")) continue;
      seen++;
      for (const b of check(path, text)) bad.push(`${b.at} ${b.what}`);
    }
    expect(seen).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });
});
