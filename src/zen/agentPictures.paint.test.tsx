// @vitest-environment jsdom
// Cold launch: every avatar paints from the pictures saved on the device,
// before (and without) any picture request.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    throw new Error("no tauri in tests");
  }),
  isTauri: vi.fn(() => false),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  getProjectIcon: vi.fn(),
}));
vi.mock("../api/projectGroups", async (orig) => ({
  ...(await orig<typeof import("../api/projectGroups")>()),
  fetchProjectGroupIcon: vi.fn(),
}));

import { getProjectIcon } from "../api/client";
import { fetchProjectGroupIcon } from "../api/projectGroups";
import { useProjectGroupsStore } from "../stores/projectGroups";
import { useServersStore } from "../stores/servers";
import { iconCacheKey } from "../lib/projectChat";
import {
  __resetAgentPicturesForTests,
  __settleAgentPicturesForTests,
  loadAgentPictures,
  memoryPictureBackend,
  type AgentPictureBackend,
} from "./agentPictures";
import { pictureRef, type AgentPicture } from "./agentPictureStore";
import { ensureRemoteIcon, remoteIconFor, useRemoteIcons } from "./multi/remoteIcons";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { GroupChatAvatar } from "./GroupChatAvatar";

const PNG = "data:image/png;base64,QUxJQ0U=";
const HTTP = "https://cdn.k2.example/alice.png";
const NOW = 5_000_000;

function saved(rows: AgentPicture[]): AgentPictureBackend {
  const b = memoryPictureBackend();
  for (const r of rows) void b.put(r);
  void b.putColors([{ key: "sa|g:g2", serverId: "sa", kind: "group", id: "g2", color: "#123456", at: 1 }]);
  return b;
}

const base = { rev: "v1", fetchedAt: NOW - 60_000 } as const;

beforeEach(() => {
  vi.clearAllMocks();
  useServersStore.setState({
    servers: [{ id: "sa", nickname: "Alpha", url: "https://alice.k2.example", username: "u", rememberPassword: false }],
    activeServerId: "sa",
    tokens: { sa: "t" },
  });
  useProjectGroupsStore.setState({ icons: {}, groups: null, forServerId: null });
  __resetAgentPicturesForTests({
    backend: saved([
      { ...base, key: "sa|p:p1", serverId: "sa", kind: "project", id: "p1", src: "get-icon", url: PNG },
      { ...base, key: "sa|p:p2", serverId: "sa", kind: "project", id: "p2", src: HTTP, url: PNG },
      { ...base, key: "sa|g:g1", serverId: "sa", kind: "group", id: "g1", src: "group", url: PNG },
    ]),
    now: () => NOW,
    byRev: () => false,
    toNse: () => {},
  });
});

afterEach(cleanup);

describe("cold launch paint from the device", () => {
  it("avatars draw stored by-rev and http(s) pictures with no request", async () => {
    await loadAgentPictures();
    render(<WorkspaceAvatar initial="A" iconUrl={pictureRef("sa|p:p1")} size={50} fontSize={18} />);
    expect(screen.getByTestId("workspace-avatar").querySelector("img")?.getAttribute("src")).toBe(PNG);
    cleanup();
    render(<WorkspaceAvatar initial="A" iconUrl={HTTP} size={50} fontSize={18} />);
    expect(screen.getByTestId("workspace-avatar").querySelector("img")?.getAttribute("src")).toBe(PNG);
    cleanup();
    // Nothing stored under that ref yet: initials, never a broken image.
    render(<WorkspaceAvatar initial="B" iconUrl={pictureRef("sa|p:nope")} size={50} fontSize={18} />);
    expect(screen.getByTestId("workspace-avatar").querySelector("img")).toBeNull();
    expect(screen.getByTestId("workspace-avatar").textContent).toBe("B");
  });

  it("other-server rows read the stored get-icon picture and do not ask again", async () => {
    await ensureRemoteIcon("sa", "p1", "/srv/a");
    expect(getProjectIcon).not.toHaveBeenCalled();
    expect(remoteIconFor(useRemoteIcons.getState().icons, "sa", "p1")).toBe(PNG);
  });

  it("a group avatar with no colour passed paints the saved colour", async () => {
    vi.mocked(fetchProjectGroupIcon).mockResolvedValue({ ok: true, data: { found: false, dataUrl: null } });
    await loadAgentPictures();
    render(<GroupChatAvatar groupId="g2" name="Ops" color={null} size={40} fontSize={16} />);
    expect(screen.getByTestId("workspace-avatar").style.background).toBe("rgb(18, 52, 86)");
    await __settleAgentPicturesForTests();
  });

  it("group avatars paint the stored picture and do not ask again", async () => {
    useProjectGroupsStore.getState().ensureIcon("g1");
    await __settleAgentPicturesForTests();
    await vi.waitFor(() =>
      expect(useProjectGroupsStore.getState().icons[iconCacheKey("sa", "g1")]).toEqual({ found: true, dataUrl: PNG })
    );
    expect(fetchProjectGroupIcon).not.toHaveBeenCalled();
  });
});
