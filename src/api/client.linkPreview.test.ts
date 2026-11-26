// `POST /cli/thread/post` with a link preview (K2 0.46.19 `link-preview-v1`):
// the card goes as `linkPreview`, never with its image bytes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (...args: unknown[]) => tauriFetch(...args),
}));

import { postThread } from "./client";
import { useServersStore } from "../stores/servers";
import { activeScope } from "./scope";

const REF = `lp:sha256-${"ab".repeat(32)}`;
const B64 = "iVBORw0KGgo=";

describe("postThread with a link preview", () => {
  beforeEach(() => {
    tauriFetch.mockReset();
    tauriFetch.mockResolvedValue({ status: 200, ok: true, text: async () => JSON.stringify({ id: "m1" }) });
    useServersStore.setState({
      servers: [{ id: "s1", nickname: "t", url: "http://127.0.0.1:9", username: "u", rememberPassword: false }],
      activeServerId: "s1",
      tokens: { s1: "tok" },
    });
  });

  afterEach(() => {
    useServersStore.setState({ servers: [], activeServerId: null, tokens: {} });
  });

  const body = () => JSON.parse((tauriFetch.mock.calls[0][1] as { body: string }).body);

  it("sends linkPreview minus image.base64", async () => {
    await postThread(activeScope(), "aspen", "see https://a.example/x", undefined, undefined, undefined, undefined, {
      url: "https://a.example/x",
      title: "X",
      image: { ref: REF, width: 10, height: 10, mime: "image/png", base64: B64 },
    });
    expect(body()).toEqual({
      addr: "aspen",
      text: "see https://a.example/x",
      via: "compose",
      linkPreview: { url: "https://a.example/x", title: "X", image: { ref: REF, width: 10, height: 10, mime: "image/png" } },
    });
    expect(JSON.stringify(body())).not.toContain(B64);
  });

  it("without one, the body is as before", async () => {
    await postThread(activeScope(), "aspen", "hi");
    expect(body()).toEqual({ addr: "aspen", text: "hi", via: "compose" });
  });
});
