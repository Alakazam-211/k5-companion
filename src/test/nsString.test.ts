import { beforeAll, describe, expect, it } from "vitest";

// A Rust &str has no terminating NUL. Handed to `initWithUTF8String:` /
// `stringWithUTF8String:`, Foundation reads on into whatever follows it in
// the binary, finds no valid UTF-8 and answers nil: lib.rs injected a page
// script that way and it never ran in any shipped build. Every such call
// must get a C string: a `c"…"` literal, a CString or a &CStr.

type Fs = { readFileSync(p: string, enc: string): string; readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[] };
let fs: Fs;
let root = "";

beforeAll(async () => {
  const load = (m: string) => import(/* @vite-ignore */ m);
  fs = (await load("node:fs")) as Fs;
  const { fileURLToPath } = (await load("node:url")) as { fileURLToPath(u: URL): string };
  root = fileURLToPath(new URL("../../src-tauri", import.meta.url));
});

const CALL = /(?:init|string)WithUTF8String:\s*([^\]]+?)\s*\]/g;

/** The calls in `src` whose argument is not known to be a C string. */
function bare(src: string): string[] {
  const code = src.replace(/\/\/.*$/gm, "");
  const out: string[] = [];
  for (const m of code.matchAll(CALL)) {
    const arg = m[1];
    if (/^c"/.test(arg)) continue;
    const name = /^(\w+)\.as_ptr\(\)$/.exec(arg)?.[1];
    // Its nearest binding above: `let x = …`, `Ok(x) = …`, or a parameter.
    const before = code.slice(0, m.index);
    const bound = name
      ? [...before.matchAll(new RegExp(`\\b${name}\\)?\\s*(?:=\\s*([^;{]*)|:\\s*&?([\\w:]*CStr(?:ing)?)\\b)`, "g"))].pop()
      : undefined;
    const how = bound ? (bound[1] ?? bound[2] ?? "") : "";
    if (!/^c"|CString|CStr\b/.test(how.trim())) out.push(m[0]);
  }
  return out;
}

function rustFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return ["target", "gen", "vendor", "node_modules"].includes(e.name) ? [] : rustFiles(`${dir}/${e.name}`);
    return e.name.endsWith(".rs") ? [`${dir}/${e.name}`] : [];
  });
}

describe("strings handed to Foundation", () => {
  it("every Rust string given to …WithUTF8String: ends with a NUL", () => {
    const files = rustFiles(root);
    expect(files.length).toBeGreaterThan(3);
    const found = files.flatMap((f) => bare(fs.readFileSync(f, "utf8")).map((c) => `${f.slice(root.length + 1)}: ${c}`));
    expect(found).toEqual([]);
  });

  it("the guard catches a plain &str, and lets C strings through", () => {
    expect(bare('let js = r#"x"#;\nmsg_send![s, initWithUTF8String: js.as_ptr()];')).toHaveLength(1);
    expect(bare("fn f(js: &str) { msg_send![s, stringWithUTF8String: js.as_ptr()]; }")).toHaveLength(1);
    expect(bare('let c = c"x";\nlet js = "y";\nmsg_send![s, initWithUTF8String: js.as_ptr()];')).toHaveLength(1);
    expect(bare('let js = c"x";\nmsg_send![s, stringWithUTF8String: js.as_ptr()];')).toEqual([]);
    expect(bare("let Ok(c) = std::ffi::CString::new(js) else {\nmsg_send![s, stringWithUTF8String: c.as_ptr()];")).toEqual([]);
    expect(bare("fn f(s: &CStr) { msg_send![n, stringWithUTF8String: s.as_ptr()]; }")).toEqual([]);
  });
});
