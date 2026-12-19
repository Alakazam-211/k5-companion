// A server (or tunnel) that accepts the connection and never answers the
// WebSocket upgrade, for real: Node's own WebSocket, a TCP server that says
// nothing, and the app's own chat store over HTTP. The open chat must get
// every message, once, without being reopened.
//
// The limits are shortened here. The real ones, with a 30 s hang (a few
// minutes): SILENT_HANDSHAKE=real npx vitest run <this file>

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (...a: Parameters<typeof fetch>) => globalThis.fetch(...a),
}));
vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

import { __resetDialQueueForTests } from "../api/dialQueue";
import { __setHandshakeLimitsForTests } from "../api/handshakeLimit";
import type { ThreadItem } from "../api/client";
import { __resetLifecycleForTests, setLifecycleEnabled } from "../lib/appLifecycle";
import { fakeScope, type FakeScope } from "../test/fakeScope";
import { startSilentLine, type SilentLine } from "../test/silentServer";
import { setZenScope } from "../test/zenScopeMock";
import { createChatCache, setChatCacheForTests } from "./chatCache";
import { memoryBackend } from "./chatCacheBackend";
import { __resetHubViewingForTests, connectHubViewing } from "./hubViewing";
import { connectOverlayEvents, type OverlayLiveHandle } from "./overlayEvents";
import { useZenStore } from "./zenStore";

/** How long the line hangs, and how soon a message must be there. */
const REAL =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.SILENT_HANDSHAKE === "real";
const HANG_MS = REAL ? 30_000 : 4_000;
const WITHIN_MS = REAL ? 30_000 : 5_000;
const TEST_MS = REAL ? 150_000 : 60_000;

/** Node's WebSocket, whose close() inside an `error` handler fires `error`
 *  again without end (browsers don't). */
const NodeWebSocket = globalThis.WebSocket;
class OnceClosed extends NodeWebSocket {
  private closing = false;
  close(): void {
    if (this.closing) return;
    this.closing = true;
    super.close();
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await wait(20);
  }
  return ok();
}

let line: SilentLine;
let scope: FakeScope;
let live: OverlayLiveHandle | null = null;
let offStore: () => void = () => {};
/** When each message first showed, and whether one ever showed twice. */
let shownAt: Map<string, number>;
let twice: string[];

const texts = () => useZenStore.getState().thread.map((m) => m.text);

let visibility: "visible" | "hidden" = "visible";
function setVisibility(v: "visible" | "hidden") {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
  // As ThreadPane's own listener does.
  live?.setViewing(v === "visible");
}

/** One document for the file: the app hooks `visibilitychange` once. */
const doc = new EventTarget();
Object.defineProperty(doc, "visibilityState", { get: () => visibility });

beforeEach(async () => {
  visibility = "visible";
  vi.stubGlobal("document", doc);
  vi.stubGlobal("WebSocket", OnceClosed);
  __setHandshakeLimitsForTests(REAL ? null : { first: 600, later: 1_200, base: 100, cap: 1_500 });
  __resetLifecycleForTests();
  setLifecycleEnabled(true);
  __resetDialQueueForTests();
  __resetHubViewingForTests();
  line = await startSilentLine();
  scope = fakeScope({ id: `s-${line.base}`, base: line.base, username: "me", token: "tok" });
  setZenScope(scope);
  setChatCacheForTests(createChatCache({ backend: () => memoryBackend() }));
  useZenStore.setState({
    agentSource: "live",
    agentId: "alpha",
    screen: "thread",
    thread: [],
    threadCached: false,
    threadSource: "loading",
    threadAddr: null,
    threadGroupId: null,
    threadConversationId: null,
    outbox: [],
  });
  shownAt = new Map();
  twice = [];
  offStore = useZenStore.subscribe((s) => {
    const seen = new Set<string>();
    for (const m of s.thread) {
      if (seen.has(m.id)) twice.push(m.id);
      seen.add(m.id);
      if (!shownAt.has(m.id)) shownAt.set(m.id, Date.now());
    }
  });
});

afterEach(async () => {
  live?.stop();
  live = null;
  offStore();
  __resetLifecycleForTests();
  await line.stop();
  __setHandshakeLimitsForTests(null);
  vi.unstubAllGlobals();
});

/** Open the chat as ThreadPane does: its read, then its live line. */
async function openChat(connect: typeof connectOverlayEvents): Promise<void> {
  await useZenStore.getState().hydrateThread("alpha");
  expect(useZenStore.getState().threadSource).toBe("live");
  live = connect({
    scope,
    conversationId: line.conversationId,
    onItem: (raw: ThreadItem) => useZenStore.getState().ingestThreadRaw(raw),
    onNeedCatchUp: () => void useZenStore.getState().refreshOpenThread(),
  });
  live.setViewing(true);
}

/** Three messages while the line hangs, then the line works again. */
async function writeThreeWhileHanging(): Promise<Map<string, number>> {
  const written = new Map<string, number>();
  let at = 0;
  for (const [i, part] of [0.1, 0.4, 0.8].entries()) {
    await wait(HANG_MS * part - at);
    at = HANG_MS * part;
    written.set(line.post(`while hanging ${i + 1}`).id, Date.now());
  }
  await wait(HANG_MS - at);
  line.setMode("real");
  return written;
}

async function expectAllThree(written: Map<string, number>, within = WITHIN_MS): Promise<void> {
  const ids = [...written.keys()];
  await until(() => ids.every((id) => shownAt.has(id)), within);
  expect(ids.filter((id) => !shownAt.has(id))).toEqual([]);
  const delays = ids.map((id) => shownAt.get(id)! - written.get(id)!);
  if (REAL) console.log(`${expect.getState().currentTestName}: shown after ${delays.join(", ")} ms`);
  for (const ms of delays) expect(ms).toBeLessThanOrEqual(within);
  // The live line itself is back, not only the poll: a push shows at once.
  expect(await until(() => line.live() === 1, WITHIN_MS)).toBe(true);
  await wait(200);
  const requests = line.requests.length;
  const pushed = line.post("after");
  expect(await until(() => shownAt.has(pushed.id), 500)).toBe(true);
  expect(line.requests.slice(requests), line.log.join("\n")).toEqual([]);
  expect(twice).toEqual([]);
  expect(texts()).toEqual([...new Set(texts())]);
}

describe.each([
  ["own socket (/cli/overlay/events)", connectOverlayEvents],
  ["the server's hub (hub-viewing-v1)", connectHubViewing],
])("a hung handshake, the open chat on %s", (_name, connect) => {
  it(
    "cut while open, redials hang: every message arrives, once",
    async () => {
      line.post("before");
      await openChat(connect);
      expect(await until(() => line.live() === 1, 2_000)).toBe(true);
      await wait(100);
      line.setMode("silent-ws");
      line.cutLive();
      await expectAllThree(await writeThreeWhileHanging());
    },
    TEST_MS
  );

  it(
    "the very first connection hangs: every message arrives, once",
    async () => {
      line.post("before");
      line.setMode("silent-ws");
      await openChat(connect);
      await expectAllThree(await writeThreeWhileHanging());
    },
    TEST_MS
  );

  it(
    "the app goes to the background during the hang: nothing runs there, and the return gets everything",
    async () => {
      line.post("before");
      await openChat(connect);
      expect(await until(() => line.live() === 1, 2_000)).toBe(true);
      await wait(100);
      line.setMode("silent-ws");
      line.cutLive();
      await wait(HANG_MS * 0.25);
      const ids = [line.post("in front").id];
      setVisibility("hidden");
      await wait(100);
      const dials = line.hungDials.length;
      const requests = line.requests.length;
      expect(line.hungOpen()).toBe(0);
      await wait(HANG_MS * 0.5);
      ids.push(line.post("in the background").id);
      expect(line.hungDials.length).toBe(dials);
      expect(line.requests.length).toBe(requests);

      // Back while the line still hangs, then it works again.
      setVisibility("visible");
      const back = Date.now();
      ids.push(line.post("just back").id);
      await wait(HANG_MS * 0.25);
      expect(line.hungDials.length).toBeGreaterThan(dials);
      line.setMode("real");
      await expectAllThree(new Map(ids.map((id) => [id, back])));
    },
    TEST_MS
  );

  // Takes the app's real 15 s request timeout: only with the real limits.
  it.runIf(REAL)(
    "HTTP hangs as well: one read at a time, and every message arrives, once",
    async () => {
      line.post("before");
      await openChat(connect);
      expect(await until(() => line.live() === 1, 2_000)).toBe(true);
      await wait(100);
      const before = line.requests.length;
      line.setMode("silent-all");
      line.cutLive();
      const written = await writeThreeWhileHanging();
      // A read every 15 s at most (its timeout), never one per poll tick.
      expect(line.requests.length - before).toBeLessThanOrEqual(3);
      expect(line.hungOpen()).toBeLessThanOrEqual(2); // a read and a dial
      await expectAllThree(written, 60_000);
    },
    TEST_MS
  );
});
