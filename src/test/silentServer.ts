// Tests only: a made-up K2 server on 127.0.0.1 behind a switch that can
// send connections to a TCP server which accepts them and never answers (a
// half-dead tunnel). Real sockets, no test doubles: the handshakes hang for
// real.
//
//   mode "real"         everything reaches the server
//   mode "silent-ws"    new WebSocket dials hang; HTTP still answers
//   mode "silent-all"   new connections of both kinds hang

// No @types/node in this project: Node's modules are loaded untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = (m: string): Promise<Any> => import(/* @vite-ignore */ m);

export type LineMode = "real" | "silent-ws" | "silent-all";

export interface TestMessage {
  id: string;
  seq: number;
  rev: number;
  doc: { from: string; body: string; created_at: number };
}

export interface SilentLine {
  base: string;
  conversationId: string;
  /** For connections from now on: what already hangs goes on hanging. */
  setMode(mode: LineMode): void;
  /** Cut every live WebSocket (TCP reset of the line, no close frame). */
  cutLive(): void;
  /** Store a message and push it on every live socket. */
  post(body: string): TestMessage;
  /** WebSocket dials that reached the silent server, with their times. */
  hungDials: number[];
  /** Silent connections still held open by the client. */
  hungOpen(): number;
  /** WebSockets open on the real server now that get this chat's pushes. */
  live(): number;
  /** Paths of the HTTP requests that arrived, answered or not. */
  requests: string[];
  /** Everything that happened on the line, with ms since its start. */
  log: string[];
  stop(): Promise<void>;
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const CONVERSATION = "conv-alpha";

/** `handle` answers any other HTTP request (a browser run serves the app and
 *  its list reads here); false = 404. */
export async function startSilentLine(opts: { handle?: (req: Any, res: Any) => boolean } = {}): Promise<SilentLine> {
  const [net, http, crypto] = await Promise.all(["node:net", "node:http", "node:crypto"].map(load));
  const B: Any = (globalThis as Any).Buffer;

  // ── the silent server: accepts, never answers ──
  const silentSocks = new Set<Any>();
  const silent = net.createServer((s: Any) => {
    silentSocks.add(s);
    s.on("data", () => {});
    s.on("error", () => {});
    s.on("close", () => silentSocks.delete(s));
  });

  // ── the real one ──
  const messages: TestMessage[] = [];
  const requests: string[] = [];
  const log: string[] = [];
  const t0 = Date.now();
  const note = (what: string) => void log.push(`${Date.now() - t0} ${what}`);
  const instanceId = "instance-1";
  type Live = { sock: Any; hub: boolean; viewing: string | null };
  const lives = new Set<Live>();
  const textFrame = (text: string): Any => {
    const body = B.from(text, "utf8");
    const head =
      body.length < 126 ? B.from([0x81, body.length]) : B.from([0x81, 126, body.length >> 8, body.length & 0xff]);
    return B.concat([head, body]);
  };
  const send = (l: Live, v: unknown) => l.sock.write(textFrame(JSON.stringify(v)));
  const rev = () => (messages.length ? messages[messages.length - 1].rev : 0);
  const onClientFrame = (l: Live, text: string) => {
    let f: { t?: string; conversationId?: string; visible?: boolean };
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (!l.hub || f.t !== "viewing" || !f.conversationId) return;
    l.viewing = f.visible ? f.conversationId : null;
    if (f.visible) {
      send(l, { kind: "viewing_ok", conversation_id: f.conversationId, rev: rev(), convRev: rev(), instanceId, turn: null });
    }
  };
  const server = http.createServer((req: Any, res: Any) => {
    const url = new URL(req.url, "http://x");
    requests.push(url.pathname);
    note(`GET ${url.pathname}`);
    res.setHeader("content-type", "application/json");
    // No kept-alive connection: Node would send a WebSocket dial down it,
    // past the switch.
    res.setHeader("connection", "close");
    if (url.pathname === "/cli/thread") {
      res.end(JSON.stringify({ conversation_id: CONVERSATION, has_more: false, items: messages }));
    } else if (!opts.handle?.(req, res)) {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  server.on("upgrade", (req: Any, sock: Any) => {
    const url = new URL(req.url, "http://x");
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    sock.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const l: Live = { sock, hub: url.pathname === "/cli/sessions/events", viewing: null };
    lives.add(l);
    note("socket opened");
    sock.on("error", () => {});
    sock.on("close", () => {
      lives.delete(l);
      note("socket closed");
    });
    if (l.hub) send(l, { kind: "hello", instance_id: instanceId });
    let buf: Any = B.alloc(0);
    sock.on("data", (d: Any) => {
      buf = B.concat([buf, d]);
      // Small masked client frames only.
      while (buf.length >= 6) {
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let at = 2;
        if (len === 126) {
          if (buf.length < 8) return;
          len = buf.readUInt16BE(2);
          at = 4;
        }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4);
        const body = B.from(buf.subarray(at + 4, at + 4 + len)).map((b: number, i: number) => b ^ mask[i % 4]);
        buf = buf.subarray(at + 4 + len);
        if (op === 8) {
          sock.end(B.from([0x88, 0]));
          return;
        }
        if (op === 1) onClientFrame(l, B.from(body).toString("utf8"));
      }
    });
  });

  const listen = (s: Any): Promise<number> =>
    new Promise((resolve) => s.listen(0, "127.0.0.1", () => resolve(s.address().port)));
  const [silentPort, realPort] = await Promise.all([listen(silent), listen(server)]);

  // ── the switch in front ──
  let mode: LineMode = "real";
  const hungDials: number[] = [];
  const pairs = new Set<{ a: Any; b: Any; ws: boolean }>();
  const front = net.createServer((a: Any) => {
    a.on("error", () => {});
    a.once("data", (first: Any) => {
      const ws = /upgrade: websocket/i.test(first.toString("latin1"));
      const hang = mode === "silent-all" || (mode === "silent-ws" && ws);
      if (ws && hang) hungDials.push(Date.now());
      if (hang) note(`${ws ? "dial" : "request"} left hanging`);
      if (!ws && hang) requests.push(new URL(first.toString("latin1").split(" ")[1], "http://x").pathname);
      const b = net.connect(hang ? silentPort : realPort, "127.0.0.1");
      const pair = { a, b, ws };
      pairs.add(pair);
      const end = () => {
        pairs.delete(pair);
        a.destroy();
        b.destroy();
      };
      b.on("error", end);
      a.on("close", end);
      b.on("close", end);
      b.write(first);
      a.pipe(b);
      b.pipe(a);
    });
  });
  const port = await listen(front);

  return {
    base: `http://127.0.0.1:${port}`,
    conversationId: CONVERSATION,
    setMode(next) {
      mode = next;
      note(`mode ${next}`);
    },
    cutLive() {
      for (const p of [...pairs]) if (p.ws) p.a.destroy();
    },
    post(body) {
      const seq = messages.length + 1;
      const m = { id: `m${seq}`, seq, rev: 100 + seq, doc: { from: "alpha", body, created_at: 1_700_000_000 + seq } };
      messages.push(m);
      note(`posted ${m.id}`);
      for (const l of lives) {
        if (!l.hub) send(l, { collection: "thread", ...m });
        else if (l.viewing === CONVERSATION) {
          send(l, { kind: "thread_message", conversation_id: CONVERSATION, collection: "thread", ...m });
        }
      }
      return m;
    },
    hungDials,
    hungOpen: () => silentSocks.size,
    live: () => [...lives].filter((l) => !l.hub || l.viewing === CONVERSATION).length,
    requests,
    log,
    async stop() {
      for (const p of [...pairs]) p.a.destroy();
      for (const s of [...silentSocks]) s.destroy();
      for (const l of [...lives]) l.sock.destroy();
      server.closeAllConnections();
      await Promise.all([front, server, silent].map((s: Any) => new Promise((r) => s.close(r))));
    },
  };
}
