// Thread file links (thread rendering spec §4; the desktop's
// `components/common/file-links.tsx`):
//
//   - `rehypeFileLinks` marks path-shaped text in a rendered message
//     (prose, and inline code that is a path and nothing else; never inside
//     a fenced code block or an existing link) as candidates (./fileLinkMatch),
//     at most 100 per message.
//   - The server decides: `POST /cli/fs/resolve-links` resolves each
//     candidate against the Thread's workspace and answers linkable (kind +
//     path) or "not linkable". Candidates are batched (one request per tick)
//     and cached per server, workspace and path. A path goes only to the
//     Thread's own server, never anywhere else.
//   - `FileLink` draws a confirmed candidate as a link; anything else
//     (unconfirmed, refused, failed, offline, a login not allowed the route)
//     stays plain text, in the same span, so a late answer only adds the
//     underline and the link role and never moves the words.
//
// Only a message drawn under a `FileLinkProvider` gets links (the Thread);
// Home chat has none.

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { findFilePaths, matchWholeFilePath } from "./fileLinkMatch";
import { InsideFileLinkContext } from "./chatImages";
import { resolveFileLinks } from "../../api/client";
import type { ServerScope } from "../../api/scope";

/** One server answer. */
export interface FileLinkAnswer {
  input: string;
  linkable: boolean;
  kind?: "file" | "directory";
  rel?: string;
  /** The absolute path on the server. */
  path?: string;
}

export interface ResolveLinksResponse {
  root?: string;
  prefixes?: string[];
  links: FileLinkAnswer[];
}

/** What a tap does with a confirmed answer. */
export type FileLinkOpen = (answer: FileLinkAnswer & { linkable: true; path: string }, line?: number, col?: number) => void;

/** Sends one batch to the server. Injectable for tests. Rejects when the
 *  server can't be reached or refuses the route. */
export type FileLinkTransport = (workspace: string, paths: string[]) => Promise<ResolveLinksResponse>;

const MAX_BATCH = 200;
const MAX_CANDIDATES_PER_MESSAGE = 100;

/** A batched, cached view of one workspace's answers on one server. */
export class FileLinkResolver {
  private answers = new Map<string, FileLinkAnswer | "pending">();
  private queue: string[] = [];
  private flushScheduled = false;
  private listeners = new Set<() => void>();
  private prefixList: string[] = [];
  private dead = false;

  constructor(
    private readonly workspace: string,
    private readonly transport: FileLinkTransport,
    private readonly onDead?: () => void
  ) {}

  /** Root spellings (from the server) the matcher may take with spaces. */
  prefixes(): string[] {
    return this.prefixList;
  }

  get(path: string): FileLinkAnswer | "pending" | undefined {
    return this.answers.get(path);
  }

  /** Ask for `path` (no-op when asked before, or after the server failed). */
  request(path: string): void {
    if (this.dead || this.answers.has(path)) return;
    this.answers.set(path, "pending");
    this.queue.push(path);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => this.flush());
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private bump(): void {
    for (const fn of this.listeners) fn();
  }

  private flush(): void {
    this.flushScheduled = false;
    while (this.queue.length > 0) this.send(this.queue.splice(0, MAX_BATCH));
  }

  private send(batch: string[]): void {
    this.transport(this.workspace, batch)
      .then((res) => {
        const byInput = new Map((Array.isArray(res.links) ? res.links : []).map((a) => [a.input, a]));
        for (const p of batch) this.answers.set(p, byInput.get(p) ?? { input: p, linkable: false });
        const prefixes = Array.isArray(res.prefixes) ? res.prefixes.filter((p) => typeof p === "string") : [];
        if (prefixes.join("\n") !== this.prefixList.join("\n")) this.prefixList = prefixes;
        this.bump();
      })
      .catch(() => {
        // No connection, a server without the route, or a login that may
        // not call it: every candidate stays plain, quietly. A later open
        // asks again (onDead drops this resolver from the cache).
        this.dead = true;
        for (const p of batch) this.answers.set(p, { input: p, linkable: false });
        this.onDead?.();
        this.bump();
      });
  }
}

/** Resolvers by transport (one per server), then workspace: the cache. */
const resolvers = new WeakMap<FileLinkTransport, Map<string, FileLinkResolver>>();

export function fileLinkResolverFor(transport: FileLinkTransport, workspace: string): FileLinkResolver {
  let byWorkspace = resolvers.get(transport);
  if (!byWorkspace) {
    byWorkspace = new Map();
    resolvers.set(transport, byWorkspace);
  }
  let r = byWorkspace.get(workspace);
  if (!r) {
    const map = byWorkspace;
    const made: FileLinkResolver = new FileLinkResolver(workspace, transport, () => {
      if (map.get(workspace) === made) map.delete(workspace);
    });
    r = made;
    map.set(workspace, r);
  }
  return r;
}

function parseAnswer(v: unknown): FileLinkAnswer | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.input !== "string") return null;
  return {
    input: o.input,
    linkable: o.linkable === true,
    ...(o.kind === "file" || o.kind === "directory" ? { kind: o.kind as "file" | "directory" } : {}),
    ...(typeof o.rel === "string" ? { rel: o.rel } : {}),
    ...(typeof o.path === "string" ? { path: o.path } : {}),
  };
}

/** The real transports, one per server (so its cache lives as long as the
 *  app): the Thread's own server and nothing else. */
const scopeTransports = new Map<string, FileLinkTransport>();

export function scopeFileLinkTransport(scope: ServerScope): FileLinkTransport {
  const key = scope.id;
  let t = scopeTransports.get(key);
  if (!t) {
    t = async (workspace, paths) => {
      const r = await resolveFileLinks(scope, workspace, paths);
      if (!r.ok || !r.data) throw new Error(r.ok ? "empty answer" : r.error);
      const links = Array.isArray(r.data.links)
        ? r.data.links.map(parseAnswer).filter((a): a is FileLinkAnswer => a !== null)
        : [];
      const prefixes = Array.isArray(r.data.prefixes) ? r.data.prefixes.filter((p): p is string => typeof p === "string") : [];
      return { root: typeof r.data.root === "string" ? r.data.root : undefined, prefixes, links };
    };
    scopeTransports.set(key, t);
  }
  return t;
}

interface FileLinkContextValue {
  resolver: FileLinkResolver;
  open: FileLinkOpen;
}

const FileLinkContext = createContext<FileLinkContextValue | null>(null);

/** Turn on file links for the messages below, resolved against `workspace`
 *  (a workspace handle or path) by `transport`'s server. */
export function FileLinkProvider({
  workspace,
  transport,
  open,
  children,
}: {
  workspace: string;
  transport: FileLinkTransport;
  open: FileLinkOpen;
  children: ReactNode;
}) {
  // No workspace (not known yet): no links, and nothing is asked.
  const resolver = useMemo(() => (workspace ? fileLinkResolverFor(transport, workspace) : null), [workspace, transport]);
  const value = useMemo(() => (resolver ? { resolver, open } : null), [resolver, open]);
  return <FileLinkContext.Provider value={value}>{children}</FileLinkContext.Provider>;
}

const noopSubscribe = (): (() => void) => () => {};
const NO_PREFIXES: string[] = [];
const emptyPrefixes = (): string[] => NO_PREFIXES;

/** Whether file links are on here, and the root spellings for the matcher.
 *  Re-renders only when the spellings change, not on every answer. */
export function useFileLinkPrefixes(): { enabled: boolean; prefixes: string[] } {
  const ctx = useContext(FileLinkContext);
  const prefixes = useSyncExternalStore(ctx?.resolver.subscribe ?? noopSubscribe, ctx ? () => ctx.resolver.prefixes() : emptyPrefixes);
  return { enabled: !!ctx, prefixes };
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

const SKIP_TAGS = new Set(["pre", "a", "script", "style"]);

function candidateSpan(path: string, line: number | undefined, col: number | undefined, children: HastNode[]): HastElement {
  return {
    type: "element",
    tagName: "span",
    properties: {
      dataK2FileCandidate: path,
      ...(line !== undefined ? { dataK2FileLine: String(line) } : {}),
      ...(col !== undefined ? { dataK2FileCol: String(col) } : {}),
    },
    children,
  };
}

function textOf(node: HastElement): string | null {
  if (node.children.length !== 1 || node.children[0].type !== "text") return null;
  return (node.children[0] as HastText).value;
}

/** rehype plugin: wrap each path candidate in a marked `span`. */
export function rehypeFileLinks(options: { prefixes?: readonly string[] } = {}) {
  const prefixes = options.prefixes ?? [];
  return (tree: HastNode): void => {
    let budget = MAX_CANDIDATES_PER_MESSAGE;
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
          if (SKIP_TAGS.has(el.tagName)) {
            next.push(el);
            continue;
          }
          if (el.properties?.dataChatImage !== undefined) {
            // An image (./chatImages): its source, if it's a workspace path,
            // is the candidate; its label is never scanned.
            const src = el.properties.dataChatImage;
            const m = typeof src === "string" && src ? matchWholeFilePath(src) : null;
            if (m) {
              budget--;
              next.push(candidateSpan(m.path, m.line, m.col, [el]));
            } else {
              next.push(el);
            }
            continue;
          }
          if (el.tagName === "code") {
            // Inline code (a fenced block sits in a <pre>, skipped above):
            // the whole code text must be the path.
            const text = textOf(el);
            const m = text !== null ? matchWholeFilePath(text) : null;
            if (m) {
              budget--;
              next.push(candidateSpan(m.path, m.line, m.col, [el]));
            } else {
              next.push(el);
            }
            continue;
          }
          walk(el);
          next.push(el);
          continue;
        }
        if (node.type === "text") {
          const value = (node as HastText).value;
          const matches = findFilePaths(value, { prefixes }).slice(0, budget);
          if (matches.length === 0) {
            next.push(node);
            continue;
          }
          let at = 0;
          for (const m of matches) {
            budget--;
            if (m.start > at) next.push({ type: "text", value: value.slice(at, m.start) });
            next.push(candidateSpan(m.path, m.line, m.col, [{ type: "text", value: value.slice(m.start, m.end) }]));
            at = m.end;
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

/** Was this tap the end of a text selection inside the message? */
function selectingText(): boolean {
  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

export function FileLink({ path, line, col, children }: { path: string; line?: number; col?: number; children: ReactNode }) {
  const ctx = useContext(FileLinkContext);
  const answer = useSyncExternalStore(ctx?.resolver.subscribe ?? noopSubscribe, ctx ? () => ctx.resolver.get(path) : () => undefined);
  useEffect(() => {
    ctx?.resolver.request(path);
  }, [ctx, path]);
  // Unconfirmed, refused or offline: plain text, in the same span a
  // confirmation turns into the link.
  if (!ctx || !answer || answer === "pending" || !answer.linkable || !answer.path) {
    return (
      <span data-k2-file-candidate="">
        <InsideFileLinkContext.Provider value={false}>{children}</InsideFileLinkContext.Provider>
      </span>
    );
  }
  const target = answer as FileLinkAnswer & { linkable: true; path: string };
  const go = (): void => ctx.open(target, line, col);
  const where = `${target.rel || path}${line ? `:${line}${col ? `:${col}` : ""}` : ""}`;
  return (
    <span
      data-k2-file-candidate=""
      role="link"
      tabIndex={0}
      className="k2-file-link"
      data-testid="chat-file-link"
      data-k2-file-link={target.kind ?? "file"}
      data-k2-file-path={path}
      data-k2-file-line={line}
      data-k2-file-col={col}
      aria-label={target.kind === "directory" ? `Show ${where}` : `Open ${where}`}
      onClick={(e: MouseEvent) => {
        if (selectingText()) return;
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
      <InsideFileLinkContext.Provider value>{children}</InsideFileLinkContext.Provider>
    </span>
  );
}
