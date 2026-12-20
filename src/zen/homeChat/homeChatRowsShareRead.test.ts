// @vitest-environment jsdom
// Home chat's summary as the share sheet's complete read of a server's DMs
// and channels: only a good answer with the chat link live counts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetchHomeChatSummary: vi.fn() }));
vi.mock("../../api/homeChat", async (orig) => ({ ...(await orig<typeof import("../../api/homeChat")>()), ...api }));
vi.mock("../../api/homeChatEvents", () => ({ subscribeHomeChat: vi.fn(() => () => {}) }));

import type { HomeChatGate } from "../../api/homeChat";
import { useServersStore } from "../../stores/servers";
import { __resetShareReadsForTests, sharePruneRequests } from "../../lib/shareReads";
import { __resetHomeChatRowsStoreForTests, refreshChatSummary, seedHomeChatServer } from "./homeChatRowsStore";

const T0 = 1_800_000_000_000;
const row = (conv: string, kind: "dm" | "channel") => ({
  conv,
  kind,
  unread: false,
  badge: { kind: "none" },
  lastAt: null,
  lastAtMs: null,
  lastMessageId: null,
  with: null,
  inviteOnly: null,
});

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  __resetHomeChatRowsStoreForTests();
  __resetShareReadsForTests();
  api.fetchHomeChatSummary.mockReset();
  useServersStore.setState({
    servers: [{ id: "s1", url: "https://box.k2.dev", nickname: "Box", username: "sam", rememberPassword: false }],
    tokens: { s1: "tok" },
    activeServerId: "s1",
  });
  seedHomeChatServer("s1", { gate: { offered: true } as HomeChatGate });
});

describe("refreshChatSummary and the share sheet", () => {
  it("a live summary notes every DM and channel, asked when the read began", async () => {
    api.fetchHomeChatSummary.mockResolvedValue({ ok: true, chat: "live", convs: [row("42", "dm"), row("7", "channel")] });
    await refreshChatSummary("s1");
    expect(sharePruneRequests(new Set(["s1"]), T0)).toEqual([
      { server: "s1", kinds: ["dm", "channel"], keep: ["s1|dm|42", "s1|channel|42", "s1|dm|7", "s1|channel|7"], readAt: T0 },
    ]);
  });

  it("a summary that lands after the login changed notes nothing", async () => {
    let release: () => void = () => {};
    api.fetchHomeChatSummary.mockImplementation(async () => {
      await new Promise<void>((r) => (release = r));
      return { ok: true, chat: "live", convs: [row("42", "dm")] };
    });
    const read = refreshChatSummary("s1");
    await Promise.resolve();
    useServersStore.setState((st) => ({
      tokens: { s1: "tok2" },
      servers: st.servers.map((x) => ({ ...x, username: "someone" })),
    }));
    release();
    await read;
    expect(sharePruneRequests(new Set(["s1"]), T0)).toEqual([]);
  });

  it("a summary while the chat link isn't live, or a failed read, notes nothing", async () => {
    api.fetchHomeChatSummary.mockResolvedValue({ ok: true, chat: "connecting", convs: [] });
    await refreshChatSummary("s1");
    api.fetchHomeChatSummary.mockResolvedValue({ ok: false, code: "unavailable", hint: "down" });
    await refreshChatSummary("s1");
    expect(sharePruneRequests(new Set(["s1"]), T0)).toEqual([]);
  });
});
