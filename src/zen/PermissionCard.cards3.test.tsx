// @vitest-environment jsdom
// Permission card tiers (K2 0.46.19/20, `cards=3`) against K2's golden
// samples: src/test/fixtures/permission-cards-cards3/, written by the
// daemon's own code (`cargo test -p k2-daemon permission_samples`) with an
// index of each file's sha256.
//
// Public-repo rule, as with the v1 samples: neutral names only. K2's
// generator writes them itself (the owner login reads `riley`), so the
// copies here are byte for byte K2's, and the drift test below checks each
// against K2's own index sha256.
//
// The set: admin-tier permission cards (choice) and their stubs for a
// non-admin (card_stub), plus general-tier cards (a choice to choose, a
// secret) for the person, an App user and an App reader.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import { __resetScopesForTests, scopeFor } from "../api/scope";
import { useServersStore } from "../stores/servers";
import { CARD_CHANGED_TEXT, CARD_NOT_FOR_YOU_TEXT } from "../api/permissionCards";
import { cardFallback, normaliseThreadItem } from "./threadModel";
import { PermissionCard } from "./PermissionCard";
import { CardStubCard, CardTierHeader } from "./CardTierMarks";
import { parsePermissionCard, type PermissionCardModel } from "./permissionCardModel";
import {
  ADMIN_MARK,
  cannotAnswerText,
  cardForLine,
  parseCardStub,
  parseCardTiers,
  type CannotAnswerWhy,
  type CardTiers,
} from "./cardTiers";

const DIR = "src/test/fixtures/permission-cards-cards3";

type Doc = Record<string, unknown> & { id: string; kind: string; choice?: Record<string, unknown> };
type IndexEntry = { file: string; form: string; view: string; state: string; sha256: string };

const files = import.meta.glob("../test/fixtures/permission-cards-cards3/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
const S: Record<string, Record<string, unknown>> = Object.fromEntries(
  Object.entries(files).map(([p, v]) => [p.split("/").pop()!.replace(/\.json$/, ""), v as Record<string, unknown>])
);
const INDEX = (S.index as { files: IndexEntry[] }).files;
const cards3 = INDEX.filter((f) => f.form === "cards3");
const names = Object.keys(S).filter((n) => n.endsWith("__cards3")).sort();
const doc = (name: string) => S[name] as Doc;
const stubs = names.filter((n) => doc(n).kind === "card_stub");
const choices = names.filter((n) => doc(n).kind === "choice");
/** Admin-tier permission cards: the rich permission view. */
const permChoices = choices.filter((n) => doc(n).cardTier === "admin");
/** General-tier cards: a plain choice (cardKind choose) or a secret. */
const generalChoices = choices.filter((n) => doc(n).cardTier === "general");
const generalSecrets = names.filter((n) => doc(n).kind === "secret" && doc(n).cardTier === "general");

const res = (status: number, body: unknown) => ({ status, ok: status < 300, text: async () => JSON.stringify(body), json: async () => body });
const posts = () =>
  tauriFetch.mock.calls.map(([u, init]) => ({ path: new URL(u as string).pathname, body: JSON.parse((init as { body?: string })?.body || "{}") }));

beforeEach(() => {
  tauriFetch.mockReset();
  tauriFetch.mockImplementation(async () => res(200, { ok: true }));
  __resetScopesForTests();
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Home", url: "https://home.k2.dev", username: "riley", rememberPassword: false }],
    activeServerId: "s1",
    tokens: { s1: "tok1" },
    recovery: {},
  });
});
afterEach(() => cleanup());

function draw(d: Doc, extra: { onChanged?: (doc: Record<string, unknown>) => void; tiers?: CardTiers | null } = {}) {
  const onWritten = vi.fn();
  const tiers = "tiers" in extra ? extra.tiers : parseCardTiers(d);
  render(
    <PermissionCard
      card={parsePermissionCard(d.choice)!}
      id={d.id}
      addr="billing"
      scope={scopeFor("s1")}
      enabled
      onWritten={onWritten}
      tiers={tiers}
      onChanged={extra.onChanged}
    />
  );
  return onWritten;
}

describe("cards=3 golden samples: drift", () => {
  it("the set is all here: every cards3 line in the index has its file, and no other file", () => {
    expect(cards3).toHaveLength(53);
    expect(cards3.map((f) => f.file.replace(/\.json$/, "")).sort()).toEqual(names);
    expect(stubs).toHaveLength(15);
    expect(permChoices).toHaveLength(31);
    expect(generalChoices).toHaveLength(4);
    expect(generalSecrets).toHaveLength(3);
  });

  it("each in-repo sample hashes to its index sha256", async () => {
    // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
    const { readFileSync } = await import("fs");
    // @ts-expect-error Node crypto — vitest runtime, not in app tsconfig libs
    const { createHash } = await import("crypto");
    for (const f of cards3) {
      const bytes = readFileSync(`${DIR}/${f.file}`);
      expect(createHash("sha256").update(bytes).digest("hex"), f.file).toBe(f.sha256);
    }
  });

  it("no private names or paths in the copies", async () => {
    // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
    const { readFileSync } = await import("fs");
    for (const f of cards3) {
      const text = readFileSync(`${DIR}/${f.file}`, "utf8") as string;
      expect(text, f.file).not.toMatch(/\/Users\//);
    }
  });
});

describe("cards=3 golden samples: model", () => {
  it("every choice doc parses as a rich card with its tier fields", () => {
    for (const n of permChoices) {
      const d = doc(n);
      expect(parsePermissionCard(d.choice), n).not.toBeNull();
      const t = parseCardTiers(d)!;
      expect(t, n).not.toBeNull();
      expect(t.tier, n).toBe("admin");
      expect(t.cardKind, n).toBe("permission");
      expect(t.shownSha256, n).toBe(d.shownSha256);
      expect(t.cardFor, n).toBeNull();
      expect(t.canAnswer, n).toBe(d.canAnswer);
      expect(t.why, n).toBe(d.canAnswer === false ? d.canAnswerWhy : null);
      const m = normaliseThreadItem({ doc: d } as never, "riley")!;
      expect(m.tiers, n).toEqual(t);
      expect(m.choice?.permission, n).toBeTruthy();
      expect(m.cardStub, n).toBeUndefined();
      expect(m.choice?.general, n).toBeUndefined();
    }
  });

  it("permission views say tier admin too (the view alone is enough)", () => {
    for (const n of permChoices) {
      const d = doc(n);
      const view = ((d.choice!.action as Record<string, unknown>).view as Record<string, unknown>) ?? {};
      expect(view.tier, n).toBe("admin");
      expect(parseCardTiers({ choice: d.choice })?.tier, n).toBe("admin");
    }
  });

  it("each why: answered for settled cards, closed for withdrawn / turned off / expired", () => {
    const why = (n: string) => parseCardTiers(doc(n))!.why;
    expect(why("approver-click__approved__cards3")).toBe("answered");
    expect(why("approver-click__denied__cards3")).toBe("answered");
    expect(why("approver-click__cancelled__cards3")).toBe("closed");
    expect(why("approver-click__closed__cards3")).toBe("closed");
    expect(why("approver-click__expired__cards3")).toBe("closed");
    expect(why("approver-click__pending__cards3")).toBeNull();
  });

  it("every stub (a non-admin on an admin card) reads read-only, never the fallback card", () => {
    for (const n of stubs) {
      const d = doc(n);
      const m = normaliseThreadItem({ doc: d } as never, "dana")!;
      expect(m, n).not.toBeNull();
      expect(m.cardStub, n).toEqual(parseCardStub(d));
      // K2's own words for the stub vary with the card's state (waiting
      // while pending, "An administrator answered this." once done).
      expect(m.cardStub, n).toMatchObject({ tier: "admin", why: "admin_only", required: "admin" });
      expect(m.cardStub?.text, n).toBe(parseCardStub(d)?.text);
      expect(m.cardStub?.text, n).toMatch(/administrator/);
      expect(m.tiers?.canAnswer, n).toBe(false);
      expect(m.tiers?.shownSha256, n).toBeNull();
      expect(m.choice, n).toBeNull();
      expect(m.unsupportedCard, n).toBeUndefined();
      expect(cardFallback(m), n).toBe(false);
      expect(m.at, n).toBe(d.createdAt);
    }
  });

  it("a cards=2 doc has no tiers: it reads exactly as before", () => {
    const d = { ...doc("approver-click__pending__cards3") };
    for (const k of ["cardTier", "cardKind", "shownSha256", "cardFor", "canAnswer", "canAnswerWhy"]) delete d[k];
    const choice = JSON.parse(JSON.stringify(d.choice)) as Record<string, unknown>;
    delete ((choice.action as Record<string, unknown>).view as Record<string, unknown>).tier;
    d.choice = choice;
    expect(parseCardTiers(d)).toBeNull();
    const m = normaliseThreadItem({ doc: d } as never, "riley")!;
    expect(m.tiers).toBeUndefined();
    expect(m.cardStub).toBeUndefined();
    expect(parseCardStub(d)).toBeNull();
  });

  it("defaults when fields are missing; unknown values and fields are ignored", () => {
    expect(parseCardTiers({ cardKind: "share" })).toEqual({
      tier: null,
      cardKind: "share",
      shownSha256: null,
      cardFor: null,
      canAnswer: true,
      why: null,
    });
    expect(parseCardTiers({ canAnswer: false, canAnswerWhy: "someday", cardTier: "super", cardFor: { kind: "person" }, extra: 1 })).toEqual({
      tier: null,
      cardKind: null,
      shownSha256: null,
      cardFor: null,
      canAnswer: false,
      why: null,
    });
    // A why on an answerable card means nothing.
    expect(parseCardTiers({ canAnswer: true, canAnswerWhy: "closed" })?.why).toBeNull();
  });
});

describe("cards=3 golden samples: drawing", () => {
  it("every choice sample draws, with the Admin mark; read-only ones have no live buttons and one line why", () => {
    for (const n of permChoices) {
      const d = doc(n);
      const c = parsePermissionCard(d.choice)! as PermissionCardModel;
      const t = parseCardTiers(d)!;
      draw(d);
      expect(screen.getByTestId("card-admin-mark").textContent, n).toBe(ADMIN_MARK);
      expect(screen.queryByTestId("card-for"), n).toBeNull();
      if (!t.canAnswer) {
        for (const id of [
          "permission-allow",
          "permission-deny",
          "permission-close",
          "permission-note-box",
          "permission-allow-all",
          "permission-deny-all",
          "permission-item-allow",
          "permission-item-deny",
          "permission-git-setup",
        ]) {
          expect(screen.queryByTestId(id), `${n} ${id}`).toBeNull();
        }
        expect(screen.getByTestId("card-read-only").textContent, n).toBe(cannotAnswerText(t.why));
        expect(screen.getByTestId("permission-card").hasAttribute("data-read-only"), n).toBe(true);
      } else {
        expect(screen.queryByTestId("card-read-only"), n).toBeNull();
        const answerable = c.open && c.viewer.mode === "approve" && c.viewer.canAnswer;
        if (c.kind === "permission") expect(!!screen.queryByTestId("permission-allow"), n).toBe(answerable && c.state === "pending");
      }
      cleanup();
    }
  });

  it("every stub draws K2's words, the Admin mark and 'Only an admin can answer this.'; no buttons", () => {
    for (const n of stubs) {
      const m = normaliseThreadItem({ doc: doc(n) } as never, "dana")!;
      render(<CardStubCard stub={m.cardStub!} />);
      expect(screen.getByTestId("card-stub-text").textContent, n).toBe(m.cardStub!.text);
      expect(screen.getByTestId("card-admin-mark"), n).toBeTruthy();
      expect(screen.getByTestId("card-read-only").textContent, n).toBe("Only an admin can answer this.");
      expect(screen.queryAllByRole("button"), n).toHaveLength(0);
      cleanup();
    }
  });

  it("canAnswer false is read-only with each why's words", () => {
    const words: Record<CannotAnswerWhy, string> = {
      not_for_you: "This is for someone else.",
      admin_only: "Only an admin can answer this.",
      closed: "This request is closed.",
      answered: "Already answered.",
    };
    for (const [why, text] of Object.entries(words) as [CannotAnswerWhy, string][]) {
      // A pending card an approver could otherwise answer.
      const d = { ...doc("approver-click__pending__cards3"), canAnswer: false, canAnswerWhy: why };
      draw(d);
      expect(screen.getByTestId("card-read-only").textContent, why).toBe(text);
      expect(screen.queryByTestId("permission-allow"), why).toBeNull();
      expect(screen.queryByTestId("permission-deny"), why).toBeNull();
      cleanup();
    }
    // The asker's note box goes too.
    draw({ ...doc("admin-wait-confirm__pending__cards3"), canAnswer: false, canAnswerWhy: "not_for_you" });
    expect(screen.queryByTestId("permission-note-box")).toBeNull();
    cleanup();
    // A batch: no Allow all, no item buttons.
    draw({ ...doc("batch-approver__pending__cards3"), canAnswer: false, canAnswerWhy: "not_for_you" });
    expect(screen.queryByTestId("permission-allow-all")).toBeNull();
    expect(screen.queryAllByTestId("permission-item-allow")).toHaveLength(0);
    expect(screen.queryAllByTestId("permission-item-deny")).toHaveLength(0);
  });

  it("the For line, worded by kind", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ kind: "person", id: "u_1", name: "Sam" }, "For Sam"],
      [{ kind: "agent", id: "billing", name: "billing" }, "For the agent billing"],
      [{ kind: "app_user", id: "au_7", name: "Jamie" }, "For the app user Jamie"],
      [{ kind: "room", id: "r_1", name: "#general" }, "For the room #general"],
      [{ kind: "team", id: "t_1", name: "Ops" }, "For Ops"],
      [{ kind: "person", id: "u_2", name: "" }, "For u_2"],
    ];
    for (const [f, line] of cases) {
      const t = parseCardTiers({ cardTier: "general", cardFor: f })!;
      expect(cardForLine(t.cardFor), line).toBe(line);
      render(<CardTierHeader tiers={t} />);
      expect(screen.getByTestId("card-for").textContent, line).toBe(line);
      // General tier: no Admin mark.
      expect(screen.queryByTestId("card-admin-mark"), line).toBeNull();
      cleanup();
    }
    expect(cardForLine(null)).toBeNull();
    // Nothing to say: no header at all.
    render(<CardTierHeader tiers={parseCardTiers({ cardTier: "general", cardFor: null })} />);
    expect(screen.queryByTestId("card-tier-header")).toBeNull();
  });

  it("a cards=2 card draws as today: no marks, no read-only line", () => {
    draw(doc("approver-click__pending__cards3"), { tiers: null });
    expect(screen.queryByTestId("card-tier-header")).toBeNull();
    expect(screen.queryByTestId("card-read-only")).toBeNull();
    expect(screen.getByTestId("permission-allow")).toBeTruthy();
  });

  it("card buttons have 44pt hit areas", () => {
    draw(doc("approver-click__pending__cards3"));
    for (const id of ["permission-allow", "permission-deny"]) {
      const s = (screen.getByTestId(id) as HTMLElement).style;
      expect(s.minHeight, id).toBe("44px");
      expect(s.minWidth, id).toBe("44px");
    }
  });
});

describe("cards=3 answers", () => {
  const ID = "7f3a2c90-4f1e-4c2a-9b0d-3e5f6a7b8c90";

  it("Allow, Deny and Close echo the drawn doc's shownSha256, with client phone", async () => {
    const d = doc("approver-click__pending__cards3");
    draw(d);
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-allow"));
    });
    expect(posts()[0]).toEqual({
      path: "/cli/thread/answer",
      body: { addr: "billing", id: ID, answer: "Allow", client: "phone", shownSha256: d.shownSha256 },
    });
    fireEvent.click(screen.getByTestId("permission-deny"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-deny-send"));
    });
    expect(posts()[1].body).toEqual({ addr: "billing", id: ID, answer: "Deny", client: "phone", shownSha256: d.shownSha256 });
    cleanup();
    const b = doc("batch-approver__pending__cards3");
    draw(b);
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("permission-item-allow")[0]);
    });
    expect(posts()[2].body).toMatchObject({ answer: "Allow", client: "phone", item: "pr_a1a1a1", shownSha256: b.shownSha256 });
  });

  it("a 409 card_changed redraws from the doc in its body and says so; nothing is resent", async () => {
    const before = doc("approver-click__pending__cards3");
    const current = { ...before, shownSha256: "sha-now", body: "billing asks for something else." };
    tauriFetch.mockImplementation(async () =>
      res(409, { ok: false, error: { code: "card_changed", hint: "the card changed; check it and answer again" }, card: current })
    );
    const onChanged = vi.fn();
    const onWritten = draw(before, { onChanged });
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-allow"));
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(current));
    expect(screen.getByTestId("permission-error").textContent).toBe(CARD_CHANGED_TEXT);
    expect(onWritten).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
  });

  it("a 403 card_not_for_you says whose it is", async () => {
    tauriFetch.mockImplementation(async () => res(403, { ok: false, error: { code: "card_not_for_you", hint: "not yours" } }));
    draw(doc("approver-click__pending__cards3"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-allow"));
    });
    expect((await screen.findByTestId("permission-error")).textContent).toBe(CARD_NOT_FOR_YOU_TEXT);
  });
});

describe("cards=3 golden samples: general tier (choose and secret)", () => {
  it("every general choice is a plain choice card with its tier fields, never a permission card", () => {
    for (const n of generalChoices) {
      const d = doc(n);
      expect(parsePermissionCard(d.choice), n).toBeNull();
      const t = parseCardTiers(d)!;
      expect(t, n).not.toBeNull();
      expect(t.tier, n).toBe("general");
      expect(t.cardKind, n).toBe("choose");
      expect(t.shownSha256, n).toBe(d.shownSha256);
      expect(t.canAnswer, n).toBe(d.canAnswer);
      expect(t.why, n).toBe(d.canAnswer === false ? d.canAnswerWhy : null);
      const m = normaliseThreadItem({ doc: d } as never, "riley")!;
      expect(m, n).not.toBeNull();
      expect(m.tiers, n).toEqual(t);
      expect(m.choice?.permission, n).toBeFalsy();
      expect(m.choice?.options.length, n).toBe((d.choice!.options as unknown[]).length);
      expect(m.cardStub, n).toBeUndefined();
    }
  });

  it("an App reader's general cards are read-only as someone else's; the person's and an App user's can be answered", () => {
    const tiersOf = (n: string) => parseCardTiers(doc(n))!;
    expect(tiersOf("general-choice-app-reader__pending__cards3")).toMatchObject({ canAnswer: false, why: "not_for_you" });
    expect(tiersOf("general-choice-app-user__pending__cards3")).toMatchObject({ canAnswer: true, why: null });
    expect(tiersOf("general-choice__pending__cards3")).toMatchObject({ canAnswer: true, why: null });
    expect(tiersOf("general-choice__answered__cards3")).toMatchObject({ canAnswer: false, why: "answered" });
    expect(tiersOf("general-secret-app-reader__pending__cards3")).toMatchObject({ canAnswer: false, why: "not_for_you" });
    expect(tiersOf("general-secret-app-user__pending__cards3")).toMatchObject({ canAnswer: true, why: null });
  });

  it("every general secret keeps its secret card and its tier fields", () => {
    for (const n of generalSecrets) {
      const d = doc(n);
      const t = parseCardTiers(d)!;
      expect(t.tier, n).toBe("general");
      expect(t.cardKind, n).toBe("secret");
      expect(t.shownSha256, n).toBe(d.shownSha256);
      const m = normaliseThreadItem({ doc: d } as never, "riley")!;
      expect(m, n).not.toBeNull();
      expect(m.kind, n).toBe("secret");
      expect(m.tiers, n).toEqual(t);
    }
  });
});
