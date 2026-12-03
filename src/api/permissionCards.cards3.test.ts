import { beforeEach, describe, expect, it, vi } from "vitest";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import { FEATURE_PERMISSION_CARD_TIERS, __resetScopesForTests, noteBootStatus, permissionCardsParam, scopeFor } from "./scope";
import { answerThread, getThread } from "./client";
import { fetchThreadDelta } from "./threadDelta";
import { catchupBody, postCatchup } from "./threadCatchup";
import { overlayEventsUrl } from "../zen/threadLive";
import { useServersStore } from "../stores/servers";
import {
  CARD_CHANGED_TEXT,
  CARD_NOT_FOR_YOU_TEXT,
  answerPermission,
  cardChangedDoc,
  permissionErrorText,
} from "./permissionCards";
import { answerSecretCard, secretAnswerBody } from "./secretCard";

// K2 0.46.19/20 permission card tiers: `cards=3` (a superset of `cards=2`)
// on every Thread read, catch-up and socket, only when the server lists the
// tiers capability; every answer shape echoes the drawn doc's
// `shownSha256` and says `client:"phone"`.

const ok = (body: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(body), json: async () => body });
const res = (status: number, body: unknown) => ({ status, ok: status < 300, text: async () => JSON.stringify(body), json: async () => body });

beforeEach(() => {
  tauriFetch.mockReset();
  tauriFetch.mockResolvedValue(ok({ items: [] }));
  __resetScopesForTests();
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "H", url: "https://home.k2.dev", username: "riley", rememberPassword: false }],
    activeServerId: "s1",
    tokens: { s1: "t" },
    recovery: {},
  });
});

const lastCall = () => tauriFetch.mock.calls[tauriFetch.mock.calls.length - 1];
const lastUrl = () => new URL(lastCall()[0] as string);
const lastBody = () => JSON.parse((lastCall()[1] as { body: string }).body) as Record<string, unknown>;

/** What each surface sends for `cards`: page, delta, catch-up, socket. */
async function sent(): Promise<unknown[]> {
  const out: unknown[] = [];
  await getThread(scopeFor("s1"), "billing");
  out.push(lastUrl().searchParams.get("cards"));
  await fetchThreadDelta(scopeFor("s1"), "billing", 40);
  out.push(lastUrl().searchParams.get("cards"));
  tauriFetch.mockResolvedValueOnce(ok({ ok: true, threads: [] }));
  await postCatchup(scopeFor("s1"), catchupBody([{ addr: "billing", afterSeq: 1 }], []));
  out.push(lastBody().cards ?? null);
  const ws = overlayEventsUrl("https://home.k2.dev", "t", "c-1", { cards: permissionCardsParam(scopeFor("s1")) });
  out.push(new URL(ws!.replace(/^wss/, "https")).searchParams.get("cards"));
  return out;
}

describe("cards=3", () => {
  it("only with the tiers capability; cards=2 exactly as before without it; nothing without either", async () => {
    noteBootStatus("s1", { version: "0.46.18", features: ["thread-delta-v1"] });
    expect(await sent()).toEqual([null, null, null, null]);

    noteBootStatus("s1", { version: "0.46.18", features: ["permission-cards-v1", "thread-delta-v1"] });
    expect(await sent()).toEqual(["2", "2", 2, "2"]);

    noteBootStatus("s1", { version: "0.46.19", features: ["permission-cards-v1", "thread-delta-v1", FEATURE_PERMISSION_CARD_TIERS] });
    expect(await sent()).toEqual(["3", "3", 3, "3"]);
  });

  it("keys on the tiers capability alone", async () => {
    noteBootStatus("s1", { version: "0.46.19", features: ["thread-delta-v1", FEATURE_PERMISSION_CARD_TIERS] });
    expect(await sent()).toEqual(["3", "3", 3, "3"]);
  });

  it("the socket URL keeps today's cards2 flag", () => {
    expect(overlayEventsUrl("https://home.k2.dev", "t", "c-1", { cards2: true })).toContain("cards=2");
    expect(overlayEventsUrl("https://home.k2.dev", "t", "c-1", { cards: 3 })).toContain("cards=3");
    expect(overlayEventsUrl("https://home.k2.dev", "t", "c-1", { cards: null })).not.toContain("cards=");
  });
});

describe("answers echo shownSha256 with client phone", () => {
  it("a permission answer", async () => {
    tauriFetch.mockResolvedValue(ok({ ok: true }));
    await answerPermission(scopeFor("s1"), "billing", "card-1", "Allow", { shownSha256: "sha-1" });
    expect(lastBody()).toEqual({ addr: "billing", id: "card-1", answer: "Allow", client: "phone", shownSha256: "sha-1" });
    await answerPermission(scopeFor("s1"), "billing", "card-1", "Allow", { shownSha256: null });
    expect(lastBody()).toEqual({ addr: "billing", id: "card-1", answer: "Allow", client: "phone" });
  });

  it("a plain choice answer", async () => {
    tauriFetch.mockResolvedValue(ok({ ok: true }));
    await answerThread(scopeFor("s1"), "billing", "card-2", "Ship", { shownSha256: "sha-2" });
    expect(lastUrl().pathname).toBe("/cli/thread/answer");
    expect(lastBody()).toEqual({ addr: "billing", id: "card-2", answer: "Ship", client: "phone", shownSha256: "sha-2" });
    await answerThread(scopeFor("s1"), "billing", "card-2", "Ship");
    expect(lastBody()).toEqual({ addr: "billing", id: "card-2", answer: "Ship", client: "phone" });
  });

  it("a secret answer", async () => {
    expect(secretAnswerBody("aspen", "c", "v", { inject: null, confirm: false, shownSha256: "sha-3" })).toEqual({
      addr: "aspen",
      id: "c",
      secret: "v",
      disclosed: "1",
      client: "phone",
      shownSha256: "sha-3",
    });
    tauriFetch.mockResolvedValue(ok({ ok: true, status: "set" }));
    await answerSecretCard(scopeFor("s1"), "aspen", "c", "v", { inject: null, confirm: false, shownSha256: "sha-3" });
    expect(lastBody()).toMatchObject({ client: "phone", shownSha256: "sha-3" });
    // A secret is never re-sent to a redirect's target.
    const init = lastCall()[1] as { maxRedirections?: number };
    expect(init.maxRedirections).toBe(0);
  });
});

describe("409 card_changed and 403 card_not_for_you", () => {
  const current = { id: "card-1", kind: "choice", shownSha256: "sha-now", choice: { prompt: "New?", options: [{ label: "Yes" }] } };
  const changed = { ok: false, error: { code: "card_changed", hint: "the card changed" }, card: current };

  it("the current doc is read from the 409 body, wherever it sits", () => {
    expect(cardChangedDoc(JSON.stringify(changed))).toEqual(current);
    // K2's shape: the current doc at the top-level key `card` (card_audit.rs).
    expect(cardChangedDoc(JSON.stringify({ ok: false, error: { code: "card_changed" }, card: current }))).toEqual(current);
    // Tolerated fallbacks.
    expect(cardChangedDoc(JSON.stringify({ error: { code: "card_changed", doc: current } }))).toEqual(current);
    expect(cardChangedDoc(JSON.stringify({ error: { code: "card_changed" }, item: { doc: current } }))).toEqual(current);
    expect(cardChangedDoc(JSON.stringify({ error: { code: "card_changed" } }))).toBeNull();
    expect(cardChangedDoc(JSON.stringify({ error: { code: "card_changed" }, doc: { kind: "choice" } }))).toBeNull();
    expect(cardChangedDoc("not json")).toBeNull();
  });

  it("each answer shape hands back the doc and the words", async () => {
    tauriFetch.mockResolvedValue(res(409, changed));
    const p = await answerPermission(scopeFor("s1"), "billing", "card-1", "Allow", { shownSha256: "sha-old" });
    expect(p).toMatchObject({ ok: false, status: 409, code: "card_changed", text: CARD_CHANGED_TEXT, doc: current });

    const c = await answerThread(scopeFor("s1"), "billing", "card-1", "Yes", { shownSha256: "sha-old" });
    expect(c).toMatchObject({ ok: false, status: 409, code: "card_changed", cardDoc: current });

    const s = await answerSecretCard(scopeFor("s1"), "aspen", "card-1", "v", { inject: null, confirm: false, shownSha256: "sha-old" });
    expect(s).toMatchObject({ ok: false, status: 409, code: "card_changed", text: CARD_CHANGED_TEXT, doc: current });
    // Never resent by itself: one call each.
    expect(tauriFetch).toHaveBeenCalledTimes(3);
  });

  it("other refusals carry no doc", async () => {
    tauriFetch.mockResolvedValue(res(409, { ok: false, error: { code: "card_not_pending", hint: "answered" }, doc: current }));
    const c = await answerThread(scopeFor("s1"), "billing", "card-1", "Yes");
    expect(c.cardDoc).toBeUndefined();
    const p = await answerPermission(scopeFor("s1"), "billing", "card-1", "Allow");
    expect(p.ok === false && p.doc).toBeFalsy();
  });

  it("403 card_not_for_you reads 'This card is for someone else.'", async () => {
    expect(permissionErrorText(403, "card_not_for_you")).toBe(CARD_NOT_FOR_YOU_TEXT);
    expect(CARD_NOT_FOR_YOU_TEXT).toBe("This card is for someone else.");
    expect(CARD_CHANGED_TEXT).toBe("This card changed. Check it and answer again.");
    tauriFetch.mockResolvedValue(res(403, { ok: false, error: { code: "card_not_for_you", hint: "not yours" } }));
    const s = await answerSecretCard(scopeFor("s1"), "aspen", "card-1", "v", { inject: null, confirm: false });
    expect(s).toMatchObject({ ok: false, code: "card_not_for_you", text: CARD_NOT_FOR_YOU_TEXT });
    const c = await answerThread(scopeFor("s1"), "billing", "card-1", "Yes");
    expect(c).toMatchObject({ ok: false, status: 403, code: "card_not_for_you" });
  });
});
