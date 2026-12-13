// How WebKit finds a style rule's selectors, for selectorKeys.test.ts: by the
// class, id, attribute name or tag in the last compound. Pure text in, text
// out; no part of the app imports it.

/** Every style rule as [selector, declarations]; at-rules opened up. */
export function styleRules(css: string): [string, string][] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: [string, string][] = [];
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = m[1].trim();
    if (!head.startsWith("@")) out.push([head, m[2].trim()]);
  }
  return out;
}

/** Split at the top level (outside brackets and quotes). */
export function splitTop(s: string, sep: (c: string) => boolean): string[] {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (!depth && sep(c)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += c;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The text at the top level of a selector: brackets' and parentheses'
 *  contents and strings blanked (to ·, one for one), so only the outer
 *  parts read. */
const BLANK = "\u00b7";
function topLevel(s: string): string {
  let out = "";
  let depth = 0;
  let quote = "";
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = "";
      out += BLANK;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += BLANK;
    } else if (c === "(" || c === "[") {
      out += depth ? BLANK : c;
      depth++;
    } else if (c === ")" || c === "]") {
      depth--;
      out += depth ? BLANK : c;
    } else out += depth ? BLANK : c;
  }
  return out;
}

/** The last compound of a complex selector, its pseudo-element dropped. */
export function lastCompound(selector: string): string {
  const top = topLevel(selector);
  let start = 0;
  for (let i = 0; i < top.length; i++) if (/[\s>+~]/.test(top[i]) && top[i + 1] !== "=") start = i + 1;
  return selector.slice(start).trim().replace(/::?(before|after|-webkit-[\w-]+|placeholder|selection|marker|backdrop)$/, "");
}

/** Why WebKit can't find a rule by a key of its own, or null. Its key is the
 *  first id, class, attribute (by name) or tag of the last compound, outside
 *  any :is(), :where(), :not() or :has(). */
export function costly(selector: string): string | null {
  const last = lastCompound(selector);
  if (/^:(is|where|not|has|matches)\(/.test(last)) return "starts with a list";
  // Blank what is inside the functional pseudo-classes and the brackets.
  const top = topLevel(last).replace(/:[\w-]+\(\u00b7*\)/g, "");
  if (/[.#]/.test(top) || /^[a-zA-Z]/.test(top)) return null;
  const attrs: string[] = [];
  for (let i = top.indexOf("["); i >= 0; i = top.indexOf("[", i + 1)) attrs.push(last.slice(i + 1).match(/^\s*([\w-]+)/)?.[1] ?? "");
  if (attrs.some((a) => a !== "class" && a !== "style")) return null;
  if (attrs.length) return "found by its class or style attribute";
  return "no key";
}
