import { beforeAll, describe, expect, it } from "vitest";

// The app's name people see is K5. This reads every person-visible string
// the app ships (the web UI's string literals and JSX text, the native
// string literals, the plists and Android's strings) and fails on a "K2"
// left behind. What keeps its K2 spelling on purpose is listed below, each
// with its reason: wire values, the server's own words, and code names.

// Node's modules by name: the app's tsconfig has no Node types (DOM only).
type Any = any;
const load = (m: string): Promise<Any> => import(/* @vite-ignore */ m);
let fs: Any, path: Any, ts: Any;
let ROOT = "";
beforeAll(async () => {
  [fs, path] = await Promise.all(["node:fs", "node:path"].map(load));
  const url: Any = await load("node:url");
  const tsMod: Any = await load("typescript");
  ts = tsMod.default ?? tsMod;
  ROOT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..");
});

const K2 = /\bK2\b/;

/** A literal that may keep "K2": the file (repo-relative), what the literal
 *  matches, and why. */
type Keep = { file: string | RegExp; text: RegExp; why: string };
const KEEP: Keep[] = [
  { file: /\.fixtures\.ts$/, text: /./, why: "samples of the server's own words" },
  { file: /./, text: /X-K2-/, why: "an HTTP header name" },
  { file: /./, text: /Alakazam-211\/K2\b/, why: "the server's GitHub repo, a URL" },
  { file: "src/api/homeChat.ts", text: /^callId is K2's call id/, why: "a developer refusal, never shown" },
  { file: /src\/(lib\/voipPush|zen\/calls\/dmCall)\.ts$/, text: /^K2$/, why: "an older server's generic call title, read and hidden" },
  { file: /K2VoipRing\.swift$/, text: /^"K2"$/, why: "an older server's generic call title, read and hidden" },
  { file: /\.swift$/, text: /K2-(SIGNED-APPROVAL|APPROVER-ENROL)-1/, why: "signed-approval domain tags" },
  { file: /K2Approvals\.swift$/, text: /^"K2 \\\(appVersion\(\)\)"$/, why: "the enrolment's app field, read by the server" },
  {
    file: /K2ApprovalPayload\.swift$/,
    text: /Approve K2 release|K2 has no built-in wording/,
    why: "signed-approval screen text, shared with the server's describe.rs vectors",
  },
  { file: "src/lib/brand.ts", text: /^K2 Connect$/, why: "the Connect service's name until its new one is cleared (one line)" },
  {
    file: "src/lib/serverBrand.ts",
    text: /^K2$/,
    why: "the product's name before 0.47.0, shown only next to such a version (productForVersion)",
  },
  { file: "src/zen/systemNotice.ts", text: /^K2$/, why: "older servers' notice lead (K2: / [K2]), read and hidden" },
  { file: "src-tauri/src/lib.rs", text: /error while building K2 Companion/, why: "a panic message, never shown" },
  { file: "src-tauri/src/voice.rs", text: /^"K2's notice is OK or leave/, why: "a Rust test's message" },
];

const kept = (file: string, text: string): boolean =>
  KEEP.some((k) => (typeof k.file === "string" ? k.file === file : k.file.test(file)) && k.text.test(text));

const walk = (dir: string, ok: (f: string) => boolean, out: string[] = []): string[] => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ok, out);
    else if (ok(p)) out.push(p);
  }
  return out;
};
const rel = (p: string): string => path.relative(ROOT, p).split(path.sep).join("/");

/** The web UI's source files (no tests, no test helpers). */
const webFiles = (): string[] =>
  walk(path.join(ROOT, "src"), (f) => /\.(ts|tsx)$/.test(f) && !/\.d\.ts$|\.test\.|[\\/]test[\\/]/.test(f));

/** A web file's string literals and JSX text, with their lines. */
function webLiterals(f: string): { line: number; text: string }[] {
  const src: string = fs.readFileSync(f, "utf8");
  const kind = f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, kind);
  const out: { line: number; text: string }[] = [];
  const visit = (n: Any): void => {
    const lit =
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n) ||
      ts.isJsxText(n);
    if (lit) out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: n.text });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The web UI's strings that say K2 and aren't kept. */
function webLeftovers(): string[] {
  return webFiles().flatMap((f) =>
    webLiterals(f)
      .filter((l) => K2.test(l.text) && !kept(rel(f), l.text))
      .map((l) => `${rel(f)}:${l.line}: ${JSON.stringify(l.text.trim())}`)
  );
}

const NATIVE_DIRS = [
  "src-tauri/src",
  "src-tauri/gen/apple/K2Share",
  "src-tauri/gen/apple/K2NotificationService",
  "src-tauri/gen/apple/K2Broadcast",
  "src-tauri/tauri-plugin-k2-push/ios/Sources",
  "src-tauri/tauri-plugin-k2-push/ios/Approval",
  "src-tauri/tauri-plugin-k2-push/ios/BroadcastFrames",
  "src-tauri/tauri-plugin-k2-push/ios/VideoFrames",
  "src-tauri/tauri-plugin-k2-push/android/src",
];

/** A native file's string literals (Swift, Kotlin, Rust), with their lines.
 *  Line-based: comment lines are skipped. */
function nativeLiterals(f: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  (fs.readFileSync(f, "utf8") as string).split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const code = line.replace(/\s\/\/.*$/, "");
    for (const s of code.match(/"(?:[^"\\]|\\.)*"/g) ?? []) out.push({ line: i + 1, text: s });
  });
  return out;
}

const nativeFiles = (): string[] =>
  NATIVE_DIRS.flatMap((d) => walk(path.join(ROOT, d), (p) => /\.(swift|kt|rs)$/.test(p)));

/** Native string literals that say K2 and aren't kept. */
function nativeLeftovers(): string[] {
  return nativeFiles().flatMap((f) =>
    nativeLiterals(f)
      .filter((l) => K2.test(l.text) && !kept(rel(f), l.text))
      .map((l) => `${rel(f)}:${l.line}: ${l.text}`)
  );
}

describe("the app's own name is K5", () => {
  it("leaves no person-visible K2 in the web UI's strings", () => {
    expect(webLeftovers()).toEqual([]);
  });

  it("leaves no person-visible K2 in the native strings", () => {
    expect(nativeLeftovers()).toEqual([]);
  });

  it("names the app K5 on the home screen, in Settings and in the share sheet", () => {
    const conf = JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
    expect(conf.productName).toBe("K5");
    expect(conf.identifier).toBe("com.alakazamlabs.k2so.companion");
    const yml: string = fs.readFileSync(path.join(ROOT, "src-tauri/gen/apple/project.yml"), "utf8");
    expect(yml).toMatch(/^ {6}PRODUCT_NAME: K5$/m);
    expect(yml).toMatch(/^ {8}CFBundleDisplayName: K5 Companion$/m);
    const plist = fs.readFileSync(path.join(ROOT, "src-tauri/gen/apple/k2so-companion_iOS/Info.plist"), "utf8");
    expect(plist).toMatch(/<key>CFBundleDisplayName<\/key>\s*<string>K5 Companion<\/string>/);
    const strings = fs.readFileSync(path.join(ROOT, "src-tauri/gen/android/app/src/main/res/values/strings.xml"), "utf8");
    expect(strings).toContain('<string name="app_name">K5 Companion</string>');
    expect(yml).toMatch(/PRODUCT_BUNDLE_IDENTIFIER: com\.alakazamlabs\.k2so\.companion$/m);
    expect(yml.match(/CFBundleDisplayName: .*/g)?.filter((l) => K2.test(l)) ?? []).toEqual([]);
    expect(yml.match(/Usage(Description)?: .*/g)?.filter((l) => K2.test(l)) ?? []).toEqual([]);
  });

  it("leaves no K2 in the plists' or Android's shown strings", () => {
    const files = [
      "src-tauri/Info.ios.plist",
      "src-tauri/gen/apple/k2so-companion_iOS/Info.plist",
      "src-tauri/gen/apple/K2Share/Info.plist",
      "src-tauri/gen/apple/K2Broadcast/Info.plist",
      "src-tauri/gen/apple/K2NotificationService/Info.plist",
      "src-tauri/gen/android/app/src/main/res/values/strings.xml",
    ];
    const left = files.flatMap((f) =>
      (fs.readFileSync(path.join(ROOT, f), "utf8") as string)
        .split("\n")
        .filter((l) => /<string[^>]*>[^<]*\bK2\b[^<]*<\/string>/.test(l))
        .map((l) => `${f}: ${l.trim()}`)
    );
    expect(left).toEqual([]);
  });

  it("spells the Connect name and the desktop's pairing page only in lib/brand.ts", async () => {
    const brand = await import("./lib/brand");
    const names = [brand.CONNECT_NAME, brand.DESKTOP_COMPANION_PAGE];
    // String literals only: old code comments still say "K2 Connect".
    const spelled = [
      ...webFiles().flatMap((f) => webLiterals(f).map((l) => ({ f, ...l }))),
      ...nativeFiles().flatMap((f) => nativeLiterals(f).map((l) => ({ f, ...l }))),
    ]
      .filter(({ f }) => rel(f) !== "src/lib/brand.ts")
      .flatMap(({ f, line, text }) => names.filter((n) => text.includes(n)).map((n) => `${rel(f)}:${line}: ${n}`));
    expect(spelled).toEqual([]);
    expect(brand.DESKTOP_COMPANION_PAGE).toBe("K5 Companion");
    expect(brand.DESKTOP_PAIRING_PATH).toBe("Settings → Network → K5 Companion");
  });

  it("never writes the uncleared Connect name", () => {
    const uncleared = ["K5", "Connect"].join(" ");
    const files = [
      ...walk(path.join(ROOT, "src"), (f) => /\.(ts|tsx)$/.test(f) && rel(f) !== "src/brandCopy.test.ts"),
      ...nativeFiles(),
    ];
    const found = files.filter((f) => (fs.readFileSync(f, "utf8") as string).includes(uncleared)).map(rel);
    expect(found).toEqual([]);
  });

  it("names the archive and IPA after PRODUCT_NAME in the release scripts", () => {
    for (const f of ["scripts/release.sh", "scripts/ios-remote-build.sh"]) {
      const sh: string = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(sh).toMatch(/^APP_NAME="K5"$/m);
      expect(sh).not.toMatch(/\bK2\.(app|ipa)\b/);
    }
  });
});
