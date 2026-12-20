#!/usr/bin/env node
// Screenshots of the theme preview (preview/theme.html): every screen ×
// palette × accent, in full Chromium and in WebKit, at iPhone size (393×852
// @3x). No server needed: the preview runs on fixtures with the network
// stubbed (src/preview/).
//
//   node scripts/theme-shots.mjs
//   node scripts/theme-shots.mjs --screens thread,home --palettes veil --accents default,#ff375f --engines webkit
//   node scripts/theme-shots.mjs --corners round,squircle   # Settings → Themes → Corner shape
//
// Pictures taken any other way: never from a zoomed page (WKWebView's
// pageZoom, or CSS zoom). WebKit draws shape() wrongly there, with a star
// across round buttons, and a phone never does. For 3x from a Mac, set
// WKSnapshotConfiguration.snapshotWidth, or use the iOS simulator.
//
// Writes <out>/<screen>__<palette>__<accent>.png (Chromium) and
// <out>/webkit/<screen>__<palette>__<accent>.png (WebKit); <accent> is
// `default` or the hex without `#`; with --corners, `__<round|squircle>` is
// added before `.png`. Default out: $K2C_SHARED_DIR/theme-shots
// (K2C_SHARED_DIR defaults to /Users/Shared/k2-companion).
//
// Starts the preview dev server (vite --config preview/vite.config.ts, port
// 1430) unless one already answers, and stops the one it started.
//
// Playwright isn't a dependency of this repo: playwright-core is imported
// from an existing install (PLAYWRIGHT_CORE=/path/to/playwright-core, else
// the first of CANDIDATES below that exists). Its browsers come from
// ~/Library/Caches/ms-playwright. Chromium runs as the full browser
// (channel "chromium"), never the headless shell, which draws no
// backdrop-filter.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// K2C_ROOT: shoot another checkout (a base commit) with this script.
const ROOT = process.env.K2C_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 1430;
const BASE = `http://127.0.0.1:${PORT}/preview/theme.html`;

const CANDIDATES = [
  process.env.PLAYWRIGHT_CORE,
  path.join(ROOT, "node_modules/playwright-core"),
].filter(Boolean);

const SCREENS = [
  "thread",
  "thread-jump",
  "home",
  "settings",
  "themes",
  "themes-end",
  "home-chat",
  "home-chat-channel",
  "home-chat-menu",
  "home-chat-members",
  "home-groups",
  "home-groups-sheet",
  "home-people",
  "home-people-menu",
  "home-same-person",
  "add-to-home",
  "add-to-home-channels",
  "add-to-home-new",
];
// Asked for by name only (`--screens delivery-held,…`): a Thread message on
// its way to the agent. `delivery-wrap` is the narrowest phone with large
// text in the widest font.
//   delivery-held|turn|reason|inbox|failed|mid|three|afterread|unknown|wrap
// And the agent needs you: `needs-you` (the working strip and a held message,
// each with Open terminal), `needs-you-open` (the strip expanded). Where the
// server says who waits: `needs-you-since|subagent|unsure|yesterday`, also
// with `-open` and `-large` (large text).
// K5's system lines with their times: `system-notices`, `system-notices-open`
// (groups open), `system-cards` (settled cards); `-large` at the end: large
// text. Tall: give them a --height.
// Settings with tickets on the app icon's count: `settings-tickets` (the
// second switch shows), `settings-tickets-mine` (both on); `-large` at the
// end: large text.
// Markdown in chat bodies (src/preview/markdownCases.ts): `md-lists`,
// `md-breaks`, `md-boxes`; `-mine` puts the lists and breaks in your own
// bubble; `-large` at the end: large text. Tall: give them a --height.
// One sheet or page of src/preview/sheets.tsx: `sheet-<name>`, for example
// `sheet-server-sounds`, `sheet-agent-sound-user`; `-large` and `-meslo` at
// the end: large text, the widest font.
const PALETTES = ["obsidian", "veil", "yellow"];
const SCHEME = { obsidian: "dark", veil: "light", yellow: "dark" };

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  return process.argv[i + 1];
}
const list = (v) => v.split(",").map((s) => s.trim()).filter(Boolean);

const screens = list(arg("screens", SCREENS.join(",")));
const palettes = list(arg("palettes", PALETTES.join(",")));
const accents = list(arg("accents", "default,#ff375f"));
const engines = list(arg("engines", "chromium,webkit"));
const cornersArg = arg("corners", null);
const cornerList = cornersArg ? list(cornersArg) : [null];
const SHARED_DIR = process.env.K2C_SHARED_DIR || "/Users/Shared/k2-companion";
const outDir = arg("out", path.join(SHARED_DIR, "theme-shots"));
const concurrency = Number(arg("jobs", "4")) || 4;
// --freeze: one fixed time and no CSS motion, so two runs (or two
// checkouts) can be compared pixel for pixel.
const freeze = process.argv.includes("--freeze");
// --width: the phone's width in px (default 393; 320 is the narrowest). Set,
// it is in the file's name.
const width = Number(arg("width", "0")) || 0;
// --height: a tall phone, to see a whole Thread in one picture.
const height = Number(arg("height", "0")) || 0;
// How long a screen may take to settle (ms): a cold dev server on a busy
// machine needs more than the default.
const readyTimeout = Number(arg("timeout", "20000")) || 20000;

async function loadPlaywright() {
  for (const dir of CANDIDATES) {
    const entry = path.join(dir, "index.mjs");
    if (existsSync(entry)) {
      const pw = await import(pathToFileURL(entry).href);
      return { pw: pw.default ?? pw, dir };
    }
  }
  throw new Error(`No playwright-core found. Set PLAYWRIGHT_CORE. Tried:\n  ${CANDIDATES.join("\n  ")}`);
}

async function answers(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await answers(BASE)) return null;
  const vite = path.join(ROOT, "node_modules/.bin/vite");
  const child = spawn(vite, ["--config", "preview/vite.config.ts"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    if (await answers(BASE)) return child;
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`The preview server did not start:\n${log}`);
}

/** The full Chromium build (not chromium_headless_shell), newest first:
 *  used only if channel "chromium" can't launch. */
function fullChromium() {
  const cache = path.join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const d of dirs) {
    for (const app of ["chrome-mac-arm64", "chrome-mac"]) {
      const exe = path.join(cache, d, app, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
      if (existsSync(exe)) return exe;
      const old = path.join(cache, d, app, "Chromium.app/Contents/MacOS/Chromium");
      if (existsSync(old)) return old;
    }
  }
  return null;
}

async function launch(pw, engine) {
  if (engine === "webkit") return pw.webkit.launch();
  try {
    return await pw.chromium.launch({ channel: "chromium" });
  } catch (e) {
    const exe = fullChromium();
    if (!exe) throw e;
    return pw.chromium.launch({ executablePath: exe, args: ["--headless=new"] });
  }
}

function jobsFor() {
  const out = [];
  for (const screen of screens)
    for (const palette of palettes)
      for (const accent of accents) for (const corners of cornerList) out.push({ screen, palette, accent, corners });
  return out;
}

function urlFor({ screen, palette, accent, corners }) {
  if (screen.startsWith("sheet-")) {
    // Over Settings, which asks the server nothing: requests that never
    // answer would hold the few places a server's requests have.
    const q = new URLSearchParams({ palette, screen: "settings" });
    let name = screen.slice("sheet-".length);
    if (name.endsWith("-meslo")) {
      q.set("font", "meslo");
      name = name.slice(0, -"-meslo".length);
    }
    if (name.endsWith("-large")) {
      q.set("text", "large");
      name = name.slice(0, -"-large".length);
    }
    q.set("sheet", name);
    if (accent !== "default") q.set("accent", accent);
    return `${BASE}?${q}`;
  }
  if (screen.startsWith("md-")) {
    const parts = screen.slice("md-".length).split("-");
    const q = new URLSearchParams({ palette, screen: "thread", md: parts[0], draft: "" });
    if (parts.includes("mine")) q.set("mine", "1");
    if (parts.includes("large")) q.set("text", "large");
    if (accent !== "default") q.set("accent", accent);
    return `${BASE}?${q}`;
  }
  if (screen.startsWith("settings-tickets")) {
    const q = new URLSearchParams({ palette, screen: "settings", tickets: screen.includes("-mine") ? "mine" : "on" });
    if (screen.endsWith("-large")) q.set("text", "large");
    if (accent !== "default") q.set("accent", accent);
    return `${BASE}?${q}`;
  }
  const delivery = screen.startsWith("delivery-") ? screen.slice("delivery-".length) : null;
  const needsYou = screen === "needs-you" || screen.startsWith("needs-you-") ? screen.split("-").slice(2) : null;
  const system = screen.startsWith("system-") ? screen.slice("system-".length).split("-") : null;
  const base = delivery || needsYou || system || screen === "thread-jump" ? "thread" : screen === "themes-end" ? "themes" : screen;
  const q = new URLSearchParams({ palette, screen: base });
  if (screen === "thread-jump") q.set("jump", "1");
  if (delivery) {
    q.set("delivery", delivery);
    q.set("draft", "");
  }
  if (needsYou) {
    q.set("delivery", "held");
    q.set("draft", "");
    q.set("turn", "needs");
    if (needsYou.includes("open")) q.set("open", "1");
    if (needsYou.includes("large")) q.set("text", "large");
    const wait = needsYou.find((w) => w !== "open" && w !== "large");
    if (wait) q.set("wait", wait);
  }
  if (system) {
    q.set("system", system[0]);
    q.set("draft", "");
    if (system.includes("open")) q.set("open", "1");
    if (system.includes("large")) q.set("text", "large");
  }
  if (delivery === "wrap") {
    q.set("text", "large");
    q.set("font", "meslo");
  }
  if (screen === "themes-end") q.set("scroll", "end");
  // round, squircle, or squircle-<engine> (squircle-plain, squircle-mask, …).
  const [shape, engine] = (corners ?? "").split("-");
  if (shape) q.set("corners", shape);
  if (engine) q.set("engine", engine);
  if (accent !== "default") q.set("accent", accent);
  return `${BASE}?${q}`;
}

const fileFor = ({ screen, palette, accent, corners }) =>
  `${screen}__${palette}__${accent === "default" ? "default" : accent.replace(/^#/, "").toLowerCase()}${corners ? `__${corners}` : ""}${width ? `__${width}` : ""}.png`;

async function shoot(browser, engine, job, dir) {
  const context = await browser.newContext({
    viewport: { width: width || (job.screen === "delivery-wrap" ? 320 : 393), height: height || (job.screen === "delivery-wrap" ? 568 : 852) },
    deviceScaleFactor: 3,
    hasTouch: true,
    ...(engine === "chromium" ? { isMobile: true } : {}),
    colorScheme: SCHEME[job.palette] ?? "dark",
  });
  const page = await context.newPage();
  if (freeze) await page.clock.setFixedTime(new Date("2026-12-12T16:41:00Z"));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
  });
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
  });
  try {
    await page.goto(urlFor(job), { waitUntil: "load" });
    await page.waitForFunction(() => window.__previewReady === true, null, { timeout: readyTimeout });
    const net = await page.evaluate(() => (window.__previewNet || []).length);
    if (freeze) {
      await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }" });
      await page.waitForTimeout(300);
    }
    const file = path.join(dir, fileFor(job));
    await page.screenshot({ path: file });
    return { file, errors, net };
  } finally {
    await context.close();
  }
}

async function main() {
  const { pw, dir: pwDir } = await loadPlaywright();
  const server = await ensureServer();
  const jobs = jobsFor();
  let failed = 0;
  try {
    for (const engine of engines) {
      const dir = engine === "chromium" ? outDir : path.join(outDir, engine);
      mkdirSync(dir, { recursive: true });
      let browser;
      try {
        browser = await launch(pw, engine);
      } catch (e) {
        console.error(`${engine}: can't launch (${String(e.message || e).split("\n")[0]}); skipped`);
        failed++;
        continue;
      }
      console.log(`${engine} ${browser.version()} (playwright-core from ${pwDir})`);
      const queue = [...jobs];
      const work = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          try {
            const r = await shoot(browser, engine, job, dir);
            const notes = [r.net ? `${r.net} requests held` : "", r.errors.length ? `${r.errors.length} console errors` : ""]
              .filter(Boolean)
              .join(", ");
            console.log(`  ${path.relative(outDir, r.file)}${notes ? `  (${notes})` : ""}`);
            if (process.env.VERBOSE && r.errors.length) for (const e of r.errors) console.log(`    ! ${e}`);
          } catch (e) {
            failed++;
            console.error(`  ${fileFor(job)}: ${String(e.message || e).split("\n")[0]}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, work));
      await browser.close();
    }
  } finally {
    server?.kill();
  }
  console.log(`Done: ${outDir}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
