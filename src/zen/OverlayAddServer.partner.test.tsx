// @vitest-environment jsdom
// The sign-in form for a partner server (rule 9): "Signing in to <host>
// (<product>)" is shown, and only then can the password be typed. Other
// addresses keep today's form. Example zones only (partner.example).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { fetchMock } = vi.hoisted(() => {
  vi.stubEnv("VITE_K2_SERVED_ZONES", "partner.example");
  return { fetchMock: vi.fn() };
});
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));
vi.mock("./phoneDevice", () => ({ phoneDevice: async () => ({ id: "install-1", name: "iPhone" }) }));

import { useServersStore } from "../stores/servers";
import { OverlayAddServer } from "./OverlayAddServer";
import { EXAMPLE_HOST } from "../lib/hostCopy";
import { PARTNER_NOT_ENABLED_MESSAGE } from "../lib/partnerSignIn";

function res(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 450)));
const address = () => screen.getByPlaceholderText(EXAMPLE_HOST) as HTMLInputElement;
const password = () => screen.getByTestId("add-server-password") as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  useServersStore.setState({ hydrated: true, servers: [], tokens: {}, activeServerId: null, recovery: {} });
});
afterEach(() => cleanup());

describe("signing in to a partner server", () => {
  it("shows the host and cleaned product name, and only then opens the password field", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === "/boot-status"
        ? res(200, { signIn: { edge: "acme.app.partner.example", brand: "xy", productName: "Globex‮ Desk" } })
        : res(404, {})
    );
    render(<OverlayAddServer onCancel={() => {}} />);
    fireEvent.change(address(), { target: { value: "acme.partner.example" } });
    expect(password().disabled).toBe(true);
    expect(screen.getByTestId("add-server-partner-checking").textContent).toContain("acme.partner.example");
    await settle();
    expect(screen.getByTestId("add-server-signing-in").textContent).toBe("Signing in to acme.partner.example (Globex Desk)");
    expect(password().disabled).toBe(false);
    // The read carried nothing of ours.
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://acme.partner.example/boot-status");
    expect(fetchMock.mock.calls[0][1].headers).toBeUndefined();
  });

  it("a server that hasn't turned it on: the reason, and the password stays shut", async () => {
    fetchMock.mockResolvedValue(res(200, { phase: "ready" }));
    render(<OverlayAddServer onCancel={() => {}} />);
    fireEvent.change(address(), { target: { value: "acme.partner.example" } });
    await settle();
    expect(screen.getByTestId("add-server-partner-refused").textContent).toBe(PARTNER_NOT_ENABLED_MESSAGE);
    expect(password().disabled).toBe(true);
  });

  it("a password typed for another address is cleared when the address becomes a partner host", async () => {
    fetchMock.mockResolvedValue(res(200, { signIn: { edge: "acme.app.partner.example", brand: "xy", productName: "Globex" } }));
    render(<OverlayAddServer onCancel={() => {}} />);
    fireEvent.change(address(), { target: { value: "192.168.1.5:60710" } });
    fireEvent.change(password(), { target: { value: "typed-for-lan" } });
    fireEvent.change(address(), { target: { value: "acme.partner.example" } });
    expect(password().value).toBe("");
    await settle();
  });

  it("other addresses keep today's form: no read, no line, the password open", async () => {
    render(<OverlayAddServer onCancel={() => {}} />);
    for (const a of ["riley.k5.dev", "192.168.1.5:60710", "box.self-hosted.example"]) {
      fireEvent.change(address(), { target: { value: a } });
      expect(password().disabled, a).toBe(false);
      expect(screen.queryByTestId("add-server-signing-in")).toBeNull();
      expect(screen.queryByTestId("add-server-partner-checking")).toBeNull();
    }
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("two-step sign-in asks for the code, then saves the server", async () => {
    let verify = 0;
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname;
      if (p === "/boot-status") return res(200, { signIn: { edge: "acme.app.partner.example", brand: "xy", productName: "Globex" } });
      if (p === "/cli/auth/login") return res(200, { mfaRequired: true, mfaToken: "k2mfa_abc", methods: ["totp"] });
      if (p === "/cli/auth/mfa/verify") {
        verify += 1;
        return res(200, { token: "seven-day", mustChangePassword: false });
      }
      if (p === "/cli/auth/whoami") return res(200, { username: "ada", role: "member" });
      return res(200, {});
    });
    const onSaved = vi.fn();
    render(<OverlayAddServer onCancel={() => {}} onSaved={onSaved} activate={false} />);
    fireEvent.change(address(), { target: { value: "acme.partner.example" } });
    await settle();
    fireEvent.change(screen.getByPlaceholderText("Username"), { target: { value: "ada" } });
    fireEvent.change(password(), { target: { value: "pw" } });
    await act(async () => {
      fireEvent.submit(password().closest("form")!);
    });
    expect(screen.getByTestId("add-server-mfa")).toBeTruthy();
    expect(useServersStore.getState().servers).toHaveLength(0);
    fireEvent.change(screen.getByTestId("add-server-mfa-code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.submit(screen.getByTestId("add-server-mfa"));
    });
    await settle();
    expect(verify).toBe(1);
    expect(useServersStore.getState().servers.map((s) => s.url)).toEqual(["https://acme.partner.example"]);
    expect(onSaved).toHaveBeenCalled();
  });
});
