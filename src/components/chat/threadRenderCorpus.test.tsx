// @vitest-environment jsdom
// The shared Thread rendering corpus (src/shared, vendored unchanged from the
// desktop repo): every client draws one message the same way, and each
// renders every case in its own tests. Here:
//   1. the vendored files are whole: the corpus's own sha256 (by the
//      bundle's method), each file's checksum, and the corpus's emoji lists
//      equal the lists file;
//   2. every Thread case renders as a Thread bubble's words do (a reply
//      header read first, then the markdown body, under a FileLinkProvider
//      whose stand-in server confirms exactly the case's `linkable`) and
//      reads back as `expect`;
//   3. every Home chat case renders through the Home chat message row and
//      reads back as `expect`, with the mention ring as `expect_ring`;
//   4. presentEmoji then stripPresentation gives back each round-trip string.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import corpus from "../../shared/thread-render-corpus.json";
import emojiLists from "../../shared/thread-emoji-lists.json";
import corpusText from "../../shared/thread-render-corpus.json?raw";
import listsText from "../../shared/thread-emoji-lists.json?raw";
import presentationText from "../../shared/emoji-presentation.ts?raw";
import { presentEmoji, stripPresentation } from "../../shared/emoji-presentation";
import { FileLinkProvider, type FileLinkTransport } from "./fileLinks";
import { ChatMentionsProvider } from "./chatMentions";
import type { MentionDirectory } from "../../api/homeChatMentions";
import { homeChatMentionsMe, parseHomeChatMessage } from "../../api/homeChatPure";
import { APP_SCHEME } from "../../lib/appDeepLink";
import { ThreadMessageBody } from "../../zen/ThreadMessageBody";
import { HomeChatMessageRow, type HomeChatRowActions } from "../../zen/homeChat/HomeChatMessageRow";
import { bubbleBlocks, type Token } from "../../test/threadRenderTokens";

/** The bundle's published checksums (its README). */
const CORPUS_FIELD_SHA = "edcf4bc5a1bc06c0ec472fb784783c1e2826725bc3ed42eff2524239446b1cab";
const FILE_SHA = {
  corpus: "e15b59dc5dc75dbbafc2854e32c4f347f262ed8a05124ccee100eb4df2963140",
  lists: "2696e5addf378bf8bdec4de5b9985a916a9ec51e31452a15f8181ffd2c642869",
  presentation: "b648d7c02d6f57c3d9024b282f8f671578aaeec24e1ac5a88dbbbee54523c6c2",
};

interface Member {
  id: string;
  username: string;
  display_name: string;
}
interface Group {
  id: string;
  handle: string;
  members: string[];
}
interface CorpusCase {
  id: string;
  surface?: "thread" | "home";
  input: string;
  linkable: string[];
  expect: Token[];
  members?: Member[];
  groups?: Group[];
  space_id?: string;
  me?: string;
  author?: string;
  mentions_me?: boolean;
  expect_ring?: boolean;
}

const CASES = corpus.cases as unknown as CorpusCase[];
const THREAD_CASES = CASES.filter((c) => (c.surface ?? "thread") === "thread");
const HOME_CASES = CASES.filter((c) => c.surface === "home");

/** The corpus writes the app's own deep-link scheme as `app_scheme`; this
 *  app's is `k2companion`. */
const CORPUS_SCHEME = `${corpus.app_scheme}:`;
const OWN_SCHEME = `${APP_SCHEME}:`;
function ownScheme<T>(v: T): T {
  if (typeof v === "string") return v.split(CORPUS_SCHEME).join(OWN_SCHEME) as T;
  if (Array.isArray(v)) return v.map(ownScheme) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ownScheme(x)])) as T;
  return v;
}

function hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

async function flush(): Promise<void> {
  // The resolver batches on a microtask and the stand-in answers on another.
  for (let i = 0; i < 6; i++) await act(async () => {});
}

/** The stand-in server: confirms exactly `linkable`, refuses the rest. */
function standIn(linkable: readonly string[]): FileLinkTransport {
  return vi.fn(async (_workspace: string, paths: string[]) => ({
    root: "/work/app",
    prefixes: [],
    links: paths.map((p) =>
      linkable.includes(p)
        ? { input: p, linkable: true, kind: "file" as const, rel: p, path: p.startsWith("/") ? p : `/work/app/${p.replace(/^\.\//, "")}` }
        : { input: p, linkable: false }
    ),
  }));
}

const BODY_STYLE = { color: "inherit", fontSize: "14px" };

async function renderThreadCase(c: CorpusCase): Promise<Token[]> {
  render(
    <FileLinkProvider workspace="app" transport={standIn(c.linkable)} open={vi.fn()}>
      <div data-testid="thread-bubble">
        <div data-bubble-body="">
          <ThreadMessageBody text={ownScheme(c.input)} style={BODY_STYLE} />
        </div>
      </div>
    </FileLinkProvider>
  );
  await flush();
  const bubbles = document.querySelectorAll('[data-testid="thread-bubble"]');
  expect(bubbles).toHaveLength(1);
  return bubbleBlocks(bubbles[0]);
}

/** The case's members and groups, as the Home chat view hands them down. */
function directoryOf(c: CorpusCase): MentionDirectory {
  return {
    members: new Map((c.members ?? []).map((m) => [m.id, { username: m.username, displayName: m.display_name }])),
    groups: new Map((c.groups ?? []).map((g) => [g.id, { handle: g.handle, members: g.members }])),
    spaceId: c.space_id ?? null,
    me: c.me ?? null,
  };
}

const NO_ACTIONS: HomeChatRowActions = {
  toggleReaction: () => {},
  whoReacted: async () => [],
  jump: () => {},
  retry: () => {},
  edit: () => {},
};

async function renderHomeCase(c: CorpusCase): Promise<{ tokens: Token[]; ring: boolean }> {
  const me = c.me ?? null;
  // The message as the server sends it; `mentions_me` is the server's answer.
  const m = parseHomeChatMessage({
    id: "5",
    channel_id: "7",
    author_id: c.author ?? "102",
    body: ownScheme(c.input),
    created_at: "2026-01-01T00:00:00Z",
    seq: 5,
    mentions_me: c.mentions_me,
  });
  if (!m) throw new Error("the message didn't parse");
  const mine = me !== null && m.authorId === me;
  render(
    <ChatMentionsProvider directory={directoryOf(c)}>
      <HomeChatMessageRow
        m={m}
        mine={mine}
        name={null}
        run={{ first: true, last: true }}
        reply={null}
        flash={false}
        mention={!mine && homeChatMentionsMe(m, { memberId: me })}
        held={false}
        send={null}
        readOnly={false}
        canEdit={false}
        actions={NO_ACTIONS}
      />
    </ChatMentionsProvider>
  );
  await flush();
  const bubble = document.querySelector('[data-testid="home-chat-bubble"]');
  if (!bubble) throw new Error("no Home chat bubble");
  return { tokens: bubbleBlocks(bubble), ring: bubble.hasAttribute("data-mention") };
}

afterEach(() => {
  cleanup();
});

describe("the vendored corpus files", () => {
  it("the corpus's sha256 is of the file with that field emptied", () => {
    const fields = corpusText.match(/"sha256": "[0-9a-f]*"/g) ?? [];
    expect(fields).toHaveLength(1);
    const blank = corpusText.replace(/"sha256": "[0-9a-f]*"/, '"sha256": ""');
    expect(hex(blank)).toBe(corpus.sha256);
    expect(corpus.sha256).toBe(CORPUS_FIELD_SHA);
  });

  it("each file is byte for byte the bundle's", () => {
    expect(hex(corpusText)).toBe(FILE_SHA.corpus);
    expect(hex(listsText)).toBe(FILE_SHA.lists);
    expect(hex(presentationText)).toBe(FILE_SHA.presentation);
  });

  it("the corpus carries the lists file's emoji lists", () => {
    expect(corpus.emoji).toEqual(emojiLists);
  });

  it("has 104 cases with unique ids", () => {
    expect(CASES).toHaveLength(104);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });
});

describe("Thread cases draw as expected", () => {
  it.each(THREAD_CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    expect(await renderThreadCase(c)).toEqual(ownScheme(c.expect));
  });
});

describe("Home chat cases draw as expected", () => {
  it.each(HOME_CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const got = await renderHomeCase(c);
    expect(got.tokens).toEqual(ownScheme(c.expect));
    expect(got.ring).toBe(c.expect_ring);
  });
});

describe("stripPresentation round trips", () => {
  it.each(corpus.roundtrip.map((s) => [JSON.stringify(s), s] as const))("%s", (_label, s) => {
    expect(s).not.toMatch(/[︎️]/);
    expect(stripPresentation(presentEmoji(s))).toBe(s);
  });
});
