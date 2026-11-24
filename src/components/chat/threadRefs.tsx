// `#N` references in a Thread message (K2 thread-reply-to-v1, the desktop's
// `common/thread-refs.tsx`): a `#N` that names a message or card of THIS
// Thread (a card's number is its seq) is a link that jumps to it; any other
// `#N` stays plain text.
//
// The rehype step below marks every candidate once (it never depends on
// what is loaded, so a new message doesn't re-parse every bubble), and only
// under a ThreadRefProvider: a body drawn without one (the rendering
// corpus, Home chat, project chats) keeps `#N` as plain text. Each marked
// span asks the provider's resolver whether its seq is real:
//   - a seq among the messages in memory: yes;
//   - older than the oldest loaded one while there is more history: the
//     server is asked once (`GET /cli/thread?before_seq=N+1&limit=1`), when
//     the span comes into view; the answer is kept per Thread and seq, one
//     read at a time per seq, a few at once in all;
//   - anything else (between loaded messages but not one, newer than the
//     newest): no, until a message with that seq arrives.
// A link's tap area is at least 44pt (`.thread-ref-link::before` in
// index.css), while it draws at the text's size.

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

/** The server's answer for a seq older than everything loaded: does this
 *  Thread have a message or card with it? A rejection is "don't know". */
export type ThreadRefProbe = (seq: number) => Promise<boolean>;

/** At most this many server reads per open Thread. */
export const THREAD_REF_MAX_PROBES = 50;
/** At most this many server reads at once. */
export const THREAD_REF_PROBE_CONCURRENCY = 2;
/** Answers kept across opens (oldest go first). */
const ANSWERS_MAX = 1000;

/** Server answers per Thread and seq (`<thread key>\n<seq>`). */
const answers = new Map<string, boolean>();
/** Reads in flight per Thread and seq (at most one each). */
const inFlight = new Map<string, Promise<boolean>>();

function remember(key: string, yes: boolean): void {
  answers.delete(key);
  answers.set(key, yes);
  while (answers.size > ANSWERS_MAX) {
    const first = answers.keys().next().value;
    if (first === undefined) break;
    answers.delete(first);
  }
}

/** Tests: forget every kept answer. */
export function resetThreadRefAnswers(): void {
  answers.clear();
  inFlight.clear();
}

export type ThreadRefState = boolean | "pending" | "ask";

export class ThreadRefResolver {
  private known = new Set<number>();
  private oldest = Number.POSITIVE_INFINITY;
  private hasMore = false;
  /** This open's answers that aren't kept (a read that failed). */
  private local = new Map<number, false | "pending">();
  private listeners = new Set<() => void>();
  private probes = 0;
  private queue: number[] = [];
  private running = 0;

  constructor(
    /** The Thread this resolver serves (server, address, conversation). */
    private readonly key: string,
    private readonly probe: ThreadRefProbe | null
  ) {}

  /** The messages in memory (their seqs) and whether older ones exist. */
  setLoaded(seqs: readonly number[], hasMore: boolean): void {
    const next = new Set<number>();
    let oldest = Number.POSITIVE_INFINITY;
    for (const s of seqs) {
      if (!Number.isSafeInteger(s) || s <= 0) continue;
      next.add(s);
      if (s < oldest) oldest = s;
    }
    const same = next.size === this.known.size && hasMore === this.hasMore && [...next].every((s) => this.known.has(s));
    if (same) return;
    this.known = next;
    this.oldest = oldest;
    this.hasMore = hasMore;
    this.emit();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private answerKey(seq: number): string {
    return `${this.key}\n${seq}`;
  }

  /** Is `seq` a message or card of this Thread? `ask`: older than
   *  everything loaded, the server can say (`request`); `pending` while
   *  it is asked. */
  resolves(seq: number): ThreadRefState {
    if (this.known.has(seq)) return true;
    const kept = answers.get(this.answerKey(seq));
    if (kept !== undefined) return kept;
    const local = this.local.get(seq);
    if (local !== undefined) return local;
    if (inFlight.has(this.answerKey(seq))) return "pending";
    if (this.probe && seq < this.oldest && this.hasMore && this.probes < THREAD_REF_MAX_PROBES) return "ask";
    return false;
  }

  /** Ask the server about `seq` (when it is older than everything loaded).
   *  Queued: a few reads run at once. */
  request(seq: number): void {
    if (this.resolves(seq) !== "ask" || !this.probe) return;
    this.probes += 1;
    this.local.set(seq, "pending");
    this.queue.push(seq);
    this.emit();
    this.pump();
  }

  private pump(): void {
    while (this.running < THREAD_REF_PROBE_CONCURRENCY && this.queue.length) {
      const seq = this.queue.shift() as number;
      this.running += 1;
      void this.read(seq).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async read(seq: number): Promise<void> {
    const key = this.answerKey(seq);
    let p = inFlight.get(key);
    if (!p) {
      const probe = this.probe as ThreadRefProbe;
      p = (async () => probe(seq))();
      inFlight.set(key, p);
      const mine = p;
      void mine.then(
        (yes) => {
          if (inFlight.get(key) === mine) inFlight.delete(key);
          remember(key, yes === true);
        },
        () => {
          if (inFlight.get(key) === mine) inFlight.delete(key);
        }
      );
    }
    try {
      await p;
      this.local.delete(seq);
    } catch {
      // Not known: plain text for this open; asked again next time.
      this.local.set(seq, false);
    }
    this.emit();
  }
}

interface ThreadRefContextValue {
  resolver: ThreadRefResolver;
  jump: (seq: number) => void;
}

const ThreadRefContext = createContext<ThreadRefContextValue | null>(null);

/** Turn on `#N` links for the messages below: `seqs` are the messages in
 *  memory, `probe` asks the server about an older one, `jump` goes there.
 *  `threadKey` names the Thread (answers are kept per Thread). */
export function ThreadRefProvider({
  threadKey,
  seqs,
  hasMore,
  probe,
  jump,
  off,
  children,
}: {
  threadKey: string;
  seqs: readonly number[];
  hasMore: boolean;
  probe: ThreadRefProbe | null;
  jump: (seq: number) => void;
  /** No links here (a project chat: its seqs are list positions). */
  off?: boolean;
  children: ReactNode;
}) {
  const resolver = useMemo(() => new ThreadRefResolver(threadKey, probe), [threadKey, probe]);
  // A new resolver knows what is loaded before its first readers draw (it
  // has no listeners yet); later changes reach them before paint.
  const fresh = useRef<ThreadRefResolver | null>(null);
  if (fresh.current !== resolver) {
    fresh.current = resolver;
    resolver.setLoaded(seqs, hasMore);
  }
  useLayoutEffect(() => resolver.setLoaded(seqs, hasMore), [resolver, seqs, hasMore]);
  const value = useMemo(() => (off ? null : { resolver, jump }), [off, resolver, jump]);
  return <ThreadRefContext.Provider value={value}>{children}</ThreadRefContext.Provider>;
}

/** True under a ThreadRefProvider (the rehype step runs only there). */
export function useThreadRefsOn(): boolean {
  return useContext(ThreadRefContext) !== null;
}

// ── Marking candidates in the rendered tree (hast) ───────────────────────

interface HastText {
  type: "text";
  value: string;
}
interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };

/** Never inside code, a link, or script and style. */
const SKIP_TAGS = new Set(["pre", "code", "a", "script", "style"]);
/** Nor inside a file link's candidate, an image's label or a mention. */
const SKIP_PROPS = ["dataK2FileCandidate", "dataChatImage", "dataChatMention"] as const;
const MAX_REFS_PER_MESSAGE = 50;

/** `#N`: not after a letter, digit, `_`, `&`, `#`, `/` or `\` (a URL's
 *  fragment, `GH#22`, `&#39;`), and not followed by a letter, digit or `_`. */
const REF = /(^|[^\p{L}\p{N}_&#/\\])#(\d{1,9})(?![\p{L}\p{N}_])/gu;

/** The `#N` candidates in `text`: where each starts and ends, and its seq. */
export function findThreadRefs(text: string): { start: number; end: number; seq: number }[] {
  const out: { start: number; end: number; seq: number }[] = [];
  for (const m of text.matchAll(REF)) {
    const seq = Number(m[2]);
    if (!Number.isSafeInteger(seq) || seq <= 0) continue;
    const start = (m.index ?? 0) + m[1].length;
    out.push({ start, end: start + 1 + m[2].length, seq });
  }
  return out;
}

/** rehype plugin: wrap each `#N` candidate in a marked `span`. */
export function rehypeThreadRefs() {
  return (tree: HastNode): void => {
    let budget = MAX_REFS_PER_MESSAGE;
    const walk = (parent: { children?: HastNode[] }): void => {
      const kids = parent.children;
      if (!kids) return;
      const next: HastNode[] = [];
      for (const node of kids) {
        if (budget <= 0) {
          next.push(node);
          continue;
        }
        if (node.type === "element") {
          const el = node as HastElement;
          if (!SKIP_TAGS.has(el.tagName) && !SKIP_PROPS.some((p) => el.properties?.[p] !== undefined)) walk(el);
          next.push(el);
          continue;
        }
        if (node.type === "text") {
          const value = (node as HastText).value;
          const refs = findThreadRefs(value).slice(0, budget);
          if (refs.length === 0) {
            next.push(node);
            continue;
          }
          let at = 0;
          for (const r of refs) {
            budget--;
            if (r.start > at) next.push({ type: "text", value: value.slice(at, r.start) });
            next.push({
              type: "element",
              tagName: "span",
              properties: { dataThreadRefSeq: String(r.seq) },
              children: [{ type: "text", value: value.slice(r.start, r.end) }],
            });
            at = r.end;
          }
          if (at < value.length) next.push({ type: "text", value: value.slice(at) });
          continue;
        }
        next.push(node);
      }
      parent.children = next;
    };
    walk(tree as { children?: HastNode[] });
  };
}

// ── The link ─────────────────────────────────────────────────────────────

const noopSubscribe = (): (() => void) => () => {};
const never = (): false => false;

function selectingText(): boolean {
  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

/** A marked `#N`: a link when its seq is a message or card of this Thread.
 *  A seq the server has to confirm is asked about once it is on screen. */
export function ThreadRef({ seq, children }: { seq: number; children?: ReactNode }) {
  const ctx = useContext(ThreadRefContext);
  const state = useSyncExternalStore(
    ctx?.resolver.subscribe ?? noopSubscribe,
    ctx ? () => ctx.resolver.resolves(seq) : never
  );
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (state !== "ask" || !ctx) return;
    const el = ref.current;
    const IO = typeof IntersectionObserver === "function" ? IntersectionObserver : null;
    if (!IO || !el) {
      ctx.resolver.request(seq);
      return;
    }
    const io = new IO((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      ctx.resolver.request(seq);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ctx, seq, state]);
  if (!ctx || state !== true) {
    return (
      <span ref={ref} data-thread-ref={seq}>
        {children}
      </span>
    );
  }
  const go = () => ctx.jump(seq);
  return (
    <span
      ref={ref}
      role="link"
      tabIndex={0}
      className="thread-ref-link"
      data-thread-ref={seq}
      data-thread-ref-link={seq}
      data-testid="thread-ref-link"
      aria-label={`#${seq}: show that message`}
      onClick={(e: MouseEvent) => {
        if (e.button !== 0 || selectingText()) return;
        e.preventDefault();
        e.stopPropagation();
        go();
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        go();
      }}
    >
      {children}
    </span>
  );
}
