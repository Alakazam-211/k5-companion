// @vitest-environment jsdom
// Files in a Home chat: the ＋ only with `home-chat-attachments-v1` (and not
// where files were refused, nor in a read-only chat); the chips are the
// agent chat's; a message's pictures inline vs file tiles with Download and
// the "not scanned" note; a placeholder while media is pending.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { HomeChatAttachment, HomeChatMessage } from "../../api/homeChatPure";
import type { ServerScope } from "../../api/scope";

const api = vi.hoisted(() => ({
  fetchHomeChatMessages: vi.fn(),
  fetchHomeChatPeople: vi.fn(),
  fetchHomeChatMembers: vi.fn(),
  sendHomeChatMessage: vi.fn(),
  typingHomeChat: vi.fn(),
  ackHomeChat: vi.fn(async () => ({ ok: true })),
  viewHomeChat: vi.fn(async () => ({ ok: true, joined: false })),
  homeChatGateNow: vi.fn(() => ({ feature: true, on: true, files: null })),
  onHomeChatGate: vi.fn(() => () => {}),
}));
vi.mock("../../api/homeChat", () => ({ ...api, HOME_CHAT_PAGE_DEFAULT: 50, HOME_CHAT_PAGE_MAX: 100 }));
vi.mock("../../api/homeChatEvents", () => ({ subscribeHomeChat: vi.fn(() => () => {}) }));
const thumbs = vi.hoisted(() => ({ loadHomeChatThumb: vi.fn(() => new Promise(() => {})) }));
vi.mock("./homeChatThumbs", async (orig) => ({ ...(await orig<typeof import("./homeChatThumbs")>()), ...thumbs }));

import { HomeChatView } from "./HomeChatView";
import { HomeChatMessageRow, type HomeChatRowActions } from "./HomeChatMessageRow";
import { resetHomeChatStore, useHomeChatStore } from "./homeChatStore";
import { __resetHomeChatActionsForTests } from "./homeChatActions";
import { convKey, type HomeChatTarget } from "./homeChatModel";
import { useServersStore } from "../../stores/servers";
import { noteBootStatus } from "../../api/scope";
import { noteHomeChatPerms } from "../../api/homeChatPerms";

const DM: HomeChatTarget = { serverId: "s1", kind: "dm", conversationId: "9", title: "Ana", ext: "k2:connect:ana" };
const KEY = convKey("s1", "9");

function seed() {
  const st = useHomeChatStore.getState();
  st.setPeople("s1", {
    me: { ext: "k2:connect:me", memberId: "1" },
    people: [{ ext: "k2:connect:ana", username: "ana", displayName: "Ana Diaz", picture: null, role: null, ready: true, memberId: "2" }],
  });
  st.patchConv(KEY, { messages: [], hasMore: false, loaded: true });
}

beforeEach(() => {
  resetHomeChatStore();
  __resetHomeChatActionsForTests();
  api.fetchHomeChatMessages.mockReturnValue(new Promise(() => {}));
  api.fetchHomeChatMembers.mockReturnValue(new Promise(() => {}));
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Studio", url: "https://x.invalid", username: "sam", rememberPassword: false }],
    activeServerId: "s1",
    tokens: { s1: "t" },
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

describe("the gate", () => {
  it("no ＋ without home-chat-attachments-v1", () => {
    noteBootStatus("s1", { features: ["home-chat-v1"] });
    seed();
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(screen.getByTestId("home-chat-composer-input")).toBeTruthy();
    expect(screen.queryByTestId("home-chat-composer-attach")).toBeNull();
  });

  it("the agent chat's ＋ with it; picked files become the same chips", async () => {
    noteBootStatus("s1", { features: ["home-chat-v1", "home-chat-attachments-v1"] });
    seed();
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(screen.getByTestId("home-chat-composer-attach")).toBeTruthy();
    const f = new File(["abc"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByTestId("home-chat-composer-file-input"), { target: { files: [f] } });
    await vi.waitFor(() => expect(screen.getAllByTestId("attach-chip").map((c) => c.textContent)).toEqual(["notes.txt ×"]));
    fireEvent.click(screen.getByTestId("attach-chip"));
    expect(screen.queryByTestId("attach-chip")).toBeNull();
  });

  it("a missing_permission refusal hides the ＋ for that conversation", () => {
    noteBootStatus("s1", { features: ["home-chat-v1", "home-chat-attachments-v1"] });
    seed();
    useHomeChatStore.getState().setNoFiles(KEY, "You can't send files in this conversation.");
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(screen.queryByTestId("home-chat-composer-attach")).toBeNull();
  });
});

describe("the conversation's own permissions (myPerms, ATTACH_FILES = 64)", () => {
  const plus = () => screen.queryByTestId("home-chat-composer-attach");
  beforeEach(() => {
    noteBootStatus("s1", { features: ["home-chat-v1", "home-chat-attachments-v1"] });
    seed();
  });

  it.each([
    ["absent (not sent)", undefined, true],
    ["unreadable", null, true],
    ["with 64", "68", true],
    ["without 64", "4", false],
    ["none at all", "0", false],
  ] as const)("%s", (_label, perms, shown) => {
    if (perms !== undefined) noteHomeChatPerms("s1", "9", perms);
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(!!plus()).toBe(shown);
  });

  it("a perms frame flips it live, both ways", () => {
    noteHomeChatPerms("s1", "9", "68");
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(plus()).toBeTruthy();
    act(() => noteHomeChatPerms("s1", "9", "4"));
    expect(plus()).toBeNull();
    act(() => noteHomeChatPerms("s1", "9", "68"));
    expect(plus()).toBeTruthy();
  });

  it("files allowed again clears a ＋ hidden by a files-denied refusal", () => {
    useHomeChatStore.getState().setNoFiles(KEY, "You can't send files in this conversation.");
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(plus()).toBeNull();
    act(() => noteHomeChatPerms("s1", "9", "68"));
    expect(plus()).toBeTruthy();
    expect(useHomeChatStore.getState().noFiles[KEY]).toBeUndefined();
  });

  it("another conversation's permissions don't touch this one", () => {
    noteHomeChatPerms("s1", "10", "4");
    noteHomeChatPerms("s2", "9", "4");
    render(<HomeChatView target={DM} onBack={() => {}} />);
    expect(plus()).toBeTruthy();
  });
});

// ─── Rows ───

const scope = { id: "s1" } as unknown as ServerScope;
const actions: HomeChatRowActions = {
  toggleReaction: () => {},
  whoReacted: async () => null,
  jump: () => {},
  retry: () => {},
  edit: () => {},
  scope,
  openImage: vi.fn(),
};

const att = (id: string, over: Partial<HomeChatAttachment> = {}): HomeChatAttachment => ({
  id,
  filename: `${id}.png`,
  contentType: "image/png",
  size: 2048,
  kind: "image",
  width: 400,
  height: 300,
  inline: true,
  animated: false,
  mediaPending: false,
  url: `/cli/home-chat/file?id=${id}`,
  thumbnailUrl: `/cli/home-chat/file?id=${id}&v=thumb`,
  previewUrl: null,
  posterUrl: null,
  ...over,
});

function row(m: Partial<HomeChatMessage>) {
  const msg: HomeChatMessage = {
    id: "40",
    conv: "9",
    authorId: "2",
    body: "",
    createdAtMs: 1,
    seq: 1,
    reactions: [],
    replyTo: null,
    edited: false,
    editedAtMs: null,
    deleted: false,
    nonce: null,
    call: null,
    ...m,
  };
  return render(
    <HomeChatMessageRow
      m={msg}
      mine={false}
      name={null}
      run={{ first: true, last: true }}
      reply={null}
      flash={false}
      held={false}
      send={null}
      readOnly={false}
      canEdit={false}
      actions={actions}
    />
  );
}

describe("a message's files", () => {
  it("a picture with a thumb draws inline (no bubble for files only) and loads through the thumb loader", () => {
    row({ attachments: [att("1")] });
    expect(screen.getByTestId("home-chat-image")).toBeTruthy();
    expect(screen.queryByTestId("home-chat-bubble")).toBeNull();
    expect(screen.getByTestId("home-chat-files-only")).toBeTruthy();
    expect(thumbs.loadHomeChatThumb).toHaveBeenCalledWith(scope, expect.objectContaining({ id: "1" }));
    fireEvent.click(screen.getByTestId("home-chat-image"));
    expect(actions.openImage).toHaveBeenCalled();
  });

  it("other types, and a picture with no variant, are file tiles with Download and the not-scanned note", () => {
    row({
      body: "the files",
      attachments: [att("2", { filename: "report.pdf", contentType: "application/pdf", thumbnailUrl: null }), att("3", { contentType: "image/svg+xml", filename: "logo.svg" }), att("4", { thumbnailUrl: null })],
    });
    expect(screen.getByTestId("home-chat-bubble")).toBeTruthy();
    expect(screen.queryByTestId("home-chat-image")).toBeNull();
    expect(screen.getAllByTestId("home-chat-file")).toHaveLength(3);
    expect(screen.getAllByTestId("home-chat-file-download")).toHaveLength(3);
    expect(screen.getAllByTestId("home-chat-not-scanned")[0].textContent).toBe("Files aren't virus-scanned");
    expect(screen.getAllByTestId("home-chat-file-size")[0].textContent).toBe("2 KB");
  });

  it("media still pending is a placeholder", () => {
    row({ attachments: [att("5", { mediaPending: true, thumbnailUrl: null })] });
    expect(screen.getByTestId("home-chat-image-pending").textContent).toBe("Processing…");
    expect(thumbs.loadHomeChatThumb).not.toHaveBeenCalledWith(scope, expect.objectContaining({ id: "5" }));
  });
});
