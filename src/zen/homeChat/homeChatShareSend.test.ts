// A Home chat send the server took tells the iOS share sheet: a DM as the
// other person (name, colour, picture), a channel by its name. A failed
// send tells it nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "../../api/scope";
import type { HomeChatMembers } from "../../api/homeChatPure";

const api = vi.hoisted(() => ({
  fetchHomeChatMessages: vi.fn(),
  fetchHomeChatPeople: vi.fn(),
  fetchHomeChatReactors: vi.fn(),
  fetchHomeChatMembers: vi.fn(),
  openHomeChatDm: vi.fn(),
  reactHomeChat: vi.fn(),
  sendHomeChatMessage: vi.fn(),
  typingHomeChat: vi.fn(),
}));
vi.mock("../../api/homeChat", () => ({ ...api, HOME_CHAT_PAGE_DEFAULT: 50, HOME_CHAT_PAGE_MAX: 100 }));

const share = vi.hoisted(() => ({ noteShareSend: vi.fn() }));
vi.mock("../../lib/shareTargets", () => ({ noteShareSend: share.noteShareSend }));

import { __resetHomeChatActionsForTests, homeChatShareSend, sendHomeChat } from "./homeChatActions";
import { resetHomeChatStore, useHomeChatStore } from "./homeChatStore";
import { convKey, personColor } from "./homeChatModel";

const scope = { id: "s1", username: () => "sam" } as unknown as ServerScope;

const channel = (name: string): HomeChatMembers => ({
  conv: "7",
  slug: "c-general",
  state: "active",
  name,
  open: true,
  inviteOnly: false,
  creator: "k2:owner",
  allowAgents: false,
  people: [],
  agents: [],
});

beforeEach(() => {
  resetHomeChatStore();
  __resetHomeChatActionsForTests();
  for (const f of Object.values(api)) f.mockReset();
  share.noteShareSend.mockClear();
  useHomeChatStore.getState().setPeople("s1", {
    me: { ext: "k2:owner", memberId: "1" },
    people: [
      {
        ext: "k2:connect:ana",
        username: "ana",
        displayName: "Ana Lee",
        picture: null,
        pictureRev: "r1",
        role: null,
        ready: true,
        memberId: "3",
      },
    ],
  });
});

describe("Home chat sends and the share sheet", () => {
  it("a DM send names the other person", async () => {
    useHomeChatStore.getState().openChat({ serverId: "s1", kind: "dm", conversationId: "9", title: "Ana", ext: "k2:connect:ana" });
    api.sendHomeChatMessage.mockResolvedValueOnce({ ok: true, message: null });
    expect(await sendHomeChat(scope, "9", { text: "hi" })).toBe(true);
    expect(share.noteShareSend).toHaveBeenCalledWith({
      kind: "dm",
      serverId: "s1",
      conv: "9",
      name: "Ana Lee",
      ext: "k2:connect:ana",
      hasPicture: true,
      color: personColor("ana"),
    });
  });

  it("a channel send names the channel", async () => {
    useHomeChatStore.getState().setChannel(convKey("s1", "7"), channel("general"));
    api.sendHomeChatMessage.mockResolvedValueOnce({ ok: true, message: null });
    expect(await sendHomeChat(scope, "7", { text: "hi all" })).toBe(true);
    expect(share.noteShareSend).toHaveBeenCalledWith({ kind: "channel", serverId: "s1", conv: "7", name: "general" });
  });

  it("a failed send tells it nothing", async () => {
    useHomeChatStore.getState().openChat({ serverId: "s1", kind: "dm", conversationId: "9", title: "Ana", ext: "k2:connect:ana" });
    api.sendHomeChatMessage.mockResolvedValueOnce({ ok: false, kind: "server", code: "sew_error", hint: "no", status: 502 });
    expect(await sendHomeChat(scope, "9", { text: "hi" })).toBe(false);
    expect(share.noteShareSend).not.toHaveBeenCalled();
  });

  it("a DM known from the store (not on screen) is named too; an unknown chat isn't", () => {
    useHomeChatStore.getState().noteDm("s1", "k2:connect:ana", "9");
    expect(homeChatShareSend("s1", "9")).toMatchObject({ kind: "dm", name: "Ana Lee", ext: "k2:connect:ana" });
    expect(homeChatShareSend("s1", "55")).toBeNull();
  });
});
