// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
const api = vi.hoisted(() => ({ rooms: vi.fn() }));
vi.mock("./voiceApi", async (orig) => ({ ...(await orig<typeof import("./voiceApi")>()), fetchVoiceRooms: api.rooms }));
const hub = vi.hoisted(() => ({ subscribe: vi.fn(() => ({ stop() {} })) }));
vi.mock("../ticketEvents", () => ({ subscribeAppEvents: hub.subscribe }));
const ios = vi.hoisted(() => ({ on: false, share: vi.fn() }));
vi.mock("../../lib/nativePicker", async (orig) => ({
  ...(await orig<typeof import("../../lib/nativePicker")>()),
  isIosWebView: () => ios.on,
}));
vi.mock("./sewVoice", async (orig) => ({
  ...(await orig<typeof import("./sewVoice")>()),
  shareCallLog: ios.share,
}));
const scopes = vi.hoisted(() => ({ hosts: new Set<string>() }));
vi.mock("../../api/scope", async (orig) => ({
  ...(await orig<typeof import("../../api/scope")>()),
  scopeFor: (id: string) => ({ id, supports: (f: string) => f === "voice-rooms-v1" && scopes.hosts.has(id) }),
}));

import { useServersStore, type ServerEntry } from "../../stores/servers";
import { __resetPipForTests, __setTileSenderForTests, HIDDEN, onPipEvent, type TileFrame } from "./videoTile";
import type { CallShim } from "./callShim";
import { __resetVoiceCallForTests, __setCallShimForTests, setPhoneVoiceEngine, useVoiceCall } from "./voiceCall";
import { __resetVoiceNamesForTests, useVoiceNames } from "./voiceNames";
import { voiceServers, VoiceRoomsOverlay } from "./VoiceRooms";
import { useThemeStore } from "../../theme/themeStore";
import { OWNER_KEEP_TEXT } from "../../lib/ownerKeep";

const server = (id: string, nickname: string) =>
  ({ id, nickname, url: `https://${id}.k2.dev` }) as unknown as ServerEntry;
const LIST = {
  ok: true,
  list: {
    hosting: { state: "ok", line: null, detail: null },
    rev: 1,
    canManage: false,
    feedLive: true,
    me: null as unknown,
    rooms: [
      {
        id: "room-1",
        name: "Standup",
        limit: 25,
        closing: false,
        closesAt: null,
        unavailable: null,
        occupants: [
          { user: "bob", name: "Bob", role: null, color: null, muted: false, deafened: false, speaking: false },
        ],
      },
      {
        id: "room-2",
        name: "Full one",
        limit: 1,
        closing: false,
        closesAt: null,
        unavailable: "room_full",
        occupants: [],
      },
    ],
  },
};

beforeEach(() => {
  __resetVoiceCallForTests();
  __resetVoiceNamesForTests();
  __resetPipForTests();
  scopes.hosts = new Set(["s1"]);
  api.rooms.mockReset();
  api.rooms.mockResolvedValue(LIST);
  useServersStore.setState({
    servers: [server("s1", "skylab"), server("s2", "harbor")],
    tokens: { s1: "t1", s2: "t2" },
    activeServerId: "s2",
  });
});
afterEach(cleanup);

describe("voice rooms on the phone", () => {
  it("lists only signed-in servers that host rooms, this one first", () => {
    scopes.hosts = new Set(["s1", "s2", "s3"]);
    const all = [server("s1", "zeta"), server("s2", "alpha"), server("s3", "beta")];
    expect(voiceServers(all, { s1: "a", s2: "b" }, "s1").map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("shows each room with who's in it; a full room can't be joined", async () => {
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect(await screen.findByText("Standup")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    const rows = screen.getAllByTestId("voice-room-join");
    expect(rows.map((b) => [b.textContent, (b as HTMLButtonElement).disabled])).toEqual([
      ["Join", false],
      ["Full", true],
    ]);
    expect(screen.queryByTestId("voice-server-s2")).toBeNull();
    expect(hub.subscribe).toHaveBeenCalled();
  });

  it("Join in a build without call audio says so, and no call starts", async () => {
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    fireEvent.click((await screen.findAllByTestId("voice-room-join"))[0]);
    await waitFor(() => expect(screen.getByTestId("voice-notice").textContent).toMatch(/later K5 update/));
    expect(useVoiceCall.getState().phase).toBe("idle");
    expect(screen.queryByTestId("voice-call-bar")).toBeNull();
  });

  it("says when a server needs signing in again", async () => {
    api.rooms.mockResolvedValue({ ok: false, code: "signin_required", status: 401 });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-server-problem")).textContent).toBe(
      "Sign in to skylab again to see its rooms."
    );
  });

  it("with no hosting server, says where rooms come from", () => {
    scopes.hosts = new Set();
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect(screen.getByTestId("voice-empty").textContent).toMatch(/Linux servers with Pro/);
  });

  it("offers to move a call from another device here, or to rejoin this phone's", async () => {
    api.rooms.mockResolvedValue({
      ...LIST,
      list: {
        ...LIST.list,
        me: {
          inCall: true,
          roomId: "room-1",
          roomName: "Standup",
          here: false,
          elsewhere: true,
          on: { kind: "login" },
          callId: null,
        },
      },
    });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-me-offer")).textContent).toMatch(/You're in Standup on your computer/);
    expect(screen.getByTestId("voice-me-action").textContent).toBe("Move here");
    cleanup();
    api.rooms.mockResolvedValue({
      ...LIST,
      list: {
        ...LIST.list,
        me: {
          inCall: true,
          roomId: "room-1",
          roomName: "Standup",
          here: true,
          elsewhere: false,
          on: null,
          callId: "c1",
        },
      },
    });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-me-action")).textContent).toBe("Rejoin");
  });

  it("an ended pairing says pair again, not sign in; an ended password sign-in says sign in", async () => {
    api.rooms.mockResolvedValue({ ok: false, code: "device_session_ended", status: 403 });
    const servers = useServersStore.getState().servers;
    useServersStore.setState({ servers: servers.map((s) => ({ ...s, auth: "paired" as const })) });
    const paired = render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-server-problem")).textContent).toMatch(/Pair it again/);
    paired.unmount();
    useServersStore.setState({ servers: servers.map((s) => ({ ...s, deviceLogin: { maxExpiresAt: null } })) });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-server-problem")).textContent).toMatch(/^Sign in to .* again to see its rooms\.$/);
  });

  it("a phone the owner must keep (K2 0.46.19) asks for Keep, not sign in or pair again", async () => {
    api.rooms.mockResolvedValue({ ok: false, code: "owner_keep_required", status: 403 });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect((await screen.findByTestId("voice-server-problem")).textContent).toBe(OWNER_KEEP_TEXT);
  });

  it("in a call, the page is the call: no rooms list, the normal Back, the list again once it ends", async () => {
    useServersStore.setState({ servers: [{ id: "s1", nickname: "skylab", url: "https://sew.example", username: "r", rememberPassword: false }], tokens: { s1: "t" }, activeServerId: "s1" } as never);
    const room = { serverId: "s1", serverLabel: "skylab", roomId: "room-1", roomName: "Standup", limit: 25 };
    act(() => useVoiceCall.setState({ phase: "connected", room, consent: null }));
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect(screen.getByTestId("voice-call-bar")).toBeTruthy();
    expect(screen.queryByTestId("voice-server-s1")).toBeNull();
    expect(screen.queryByTestId("voice-send-log")).toBeNull();
    expect(screen.getByTestId("voice-done").getAttribute("aria-label")).toBe("Back");
    act(() => useVoiceCall.setState({ phase: "idle", room: null }));
    expect(screen.queryByTestId("voice-call-bar")).toBeNull();
  });

  it("a call holds the dark palette while on screen, in Veil too, and lets go when it ends or closes", async () => {
    useServersStore.setState({ servers: [{ id: "s1", nickname: "skylab", url: "https://sew.example", username: "r", rememberPassword: false }], tokens: { s1: "t" }, activeServerId: "s1" } as never);
    const room = { serverId: "s1", serverLabel: "skylab", roomId: "room-1", roomName: "Standup", limit: 25 };
    const holds = () => useThemeStore.getState().darkHolds;
    const before = holds();
    const { unmount } = render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect(holds()).toBe(before);
    act(() => useVoiceCall.setState({ phase: "connected", room, consent: null }));
    expect(holds()).toBe(before + 1);
    act(() => useVoiceCall.setState({ phase: "idle", room: null }));
    expect(holds()).toBe(before);
    act(() => useVoiceCall.setState({ phase: "connected", room, consent: null }));
    expect(holds()).toBe(before + 1);
    unmount();
    expect(holds()).toBe(before);
  });

  it("shows K2's own recording notice (OK or Don't join), and sends the answer", async () => {
    const answer = vi.fn(async () => {});
    useVoiceCall.setState({
      phase: "joining",
      room: { serverId: "s1", serverLabel: "skylab", roomId: "room-1", roomName: "Standup", limit: 25 },
      consent: {
        ask: "join",
        noticeVersion: 3141,
        startedByName: "Alice",
        required: false,
        audioKeepDays: 0,
        appReaders: [],
        agentReaders: false,
      },
      answerConsent: answer,
    });
    useVoiceNames.setState({ agentReaders: { s1: true } });
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    // K2's own notice for its rooms (K2 0.46.11): OK, or don't join.
    const notice = screen.getByTestId("voice-consent").textContent ?? "";
    expect(notice).toContain("Standup is being recorded");
    expect(notice).toContain("Alice started recording this call.");
    expect(notice).toContain("The audio is deleted once the transcript is final.");
    expect(notice).toContain("Agents on this server may read the transcript.");
    expect(notice).toContain("Joining means being recorded.");
    expect(screen.getByTestId("voice-call-bar").textContent).toContain("Waiting for your answer…");
    expect(screen.queryByTestId("voice-consent-choice")).toBeNull();
    expect(screen.getByTestId("voice-consent-ok").textContent).toBe("OK");
    expect(screen.getByTestId("voice-consent-leave").textContent).toBe("Don't join");
    fireEvent.click(screen.getByTestId("voice-consent-leave"));
    expect(answer).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByTestId("voice-consent-ok"));
    expect(answer).toHaveBeenCalledWith(true);
  });

  it("in a call with video, shows the tile once a frame plays; the tap starts PiP; a stall takes it away", async () => {
    const { invoke, addPluginListener } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(addPluginListener)
      .mockReset()
      .mockResolvedValue({ unregister: vi.fn() } as never);
    __resetPipForTests();
    const room = { serverId: "s1", serverLabel: "skylab", roomId: "room-1", roomName: "Standup", limit: 25 };
    useVoiceCall.setState({ phase: "connected", room });
    ios.on = true;
    try {
      render(<VoiceRoomsOverlay onClose={() => {}} />);
      expect(screen.queryByTestId("voice-video-tile")).toBeNull();
      // Video, but no frame yet: no empty tile.
      act(() => useVoiceCall.setState({ video: true }));
      expect(screen.queryByTestId("voice-video-tile")).toBeNull();
      act(() => onPipEvent({ event: "pip_first_frame" }));
      expect(screen.getByTestId("voice-video-tile")).toBeTruthy();
      expect(screen.queryByTestId("voice-video-line")).toBeNull();
      // No new frame for a while (a muted camera, a lost stream): gone.
      vi.mocked(invoke).mockClear();
      act(() => onPipEvent({ event: "pip_stalled" }));
      expect(screen.queryByTestId("voice-video-tile")).toBeNull();
      // The layer went under the page with it.
      expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "pipFrame", visible: false });
      act(() => onPipEvent({ event: "pip_first_frame" }));
      fireEvent.click(screen.getByTestId("voice-video-tile"));
      expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "pip", on: true });
      act(() => onPipEvent({ event: "pip_started" }));
      expect(screen.getByTestId("voice-video-line").textContent).toBe("Playing in Picture in Picture");
      act(() => useVoiceCall.setState({ video: false }));
      expect(screen.queryByTestId("voice-video-tile")).toBeNull();
    } finally {
      ios.on = false;
    }
  });

  it("the recording sheet over the tile sends the layer under the page", async () => {
    const sent: TileFrame[] = [];
    __setTileSenderForTests((f) => void sent.push(f));
    const room = { serverId: "s1", serverLabel: "skylab", roomId: "room-1", roomName: "Standup", limit: 25 };
    const sheet = {
      ask: "in_call" as const,
      noticeVersion: 1,
      startedByName: null, required: false, audioKeepDays: 0, appReaders: [], agentReaders: false,
    };
    useVoiceCall.setState({ phase: "connected", room, video: true });
    onPipEvent({ event: "pip_first_frame" });
    try {
      render(<VoiceRoomsOverlay onClose={() => {}} />);
      sent.length = 0;
      act(() => useVoiceCall.setState({ consent: sheet }));
      expect(screen.getByTestId("voice-video-tile")).toBeTruthy();
      expect(sent).toEqual([HIDDEN]);
    } finally {
      __setTileSenderForTests(null);
    }
  });

  it("Join with camera is offered beside Join where the engine can, and joins with the camera", async () => {
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    await screen.findAllByTestId("voice-room-join");
    // A build without camera joins: no button.
    expect(screen.queryByTestId("voice-room-join-camera")).toBeNull();
    cleanup();
    const join = vi.fn(async () => {});
    setPhoneVoiceEngine({
      available: true,
      drivesSystemCall: true,
      cameraJoin: true,
      join,
      cameraPermission: async () => ({ ok: true }),
      leave: async () => {},
      setMuted: () => {},
      system: () => {},
    });
    __setCallShimForTests({ label: vi.fn(), microphone: vi.fn(async () => "granted") } as unknown as CallShim);
    render(<VoiceRoomsOverlay onClose={() => {}} />);
    const buttons = await screen.findAllByTestId("voice-room-join-camera");
    // Not on the full room.
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("aria-label")).toBe("Join Standup with camera");
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(join).toHaveBeenCalledWith("s1", "room-1", expect.anything(), { camera: true }));
  });

  it("Send call log shows on the phone's engine only, and says when it couldn't", async () => {
    ios.on = false;
    const { unmount } = render(<VoiceRoomsOverlay onClose={() => {}} />);
    expect(screen.queryByTestId("voice-send-log")).toBeNull();
    unmount();
    ios.on = true;
    ios.share.mockReset().mockResolvedValueOnce("shared").mockResolvedValueOnce("failed");
    try {
      render(<VoiceRoomsOverlay onClose={() => {}} />);
      fireEvent.click(screen.getByTestId("voice-send-log"));
      await waitFor(() => expect(ios.share).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("voice-call-log").textContent).not.toMatch(/Couldn't/);
      fireEvent.click(screen.getByTestId("voice-send-log"));
      await waitFor(() => expect(screen.getByTestId("voice-call-log").textContent).toMatch(/Couldn't get the call log/));
    } finally {
      ios.on = false;
    }
  });
});
