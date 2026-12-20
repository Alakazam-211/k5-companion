// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { pushBackLayer } from "../lib/androidBack";
import { edgeSwipe, settleSwipe, swipeTakesTouch } from "../test/edgeSwipe";

const scoped = vi.fn();
vi.mock("../api/scopedFetch", () => ({ scopedFetch: (...a: unknown[]) => scoped(...a) }));
vi.mock("../lib/useSessionIdentity", () => ({ useSessionIdentity: () => ({ role: "owner" }) }));

import { AgentSettingsPage } from "./AgentSettingsPage";

const scope = { id: "s1" } as never;
afterEach(cleanup);

describe("AgentSettingsPage", () => {
  it("shows that workspace's settings and permissions", async () => {
    scoped.mockResolvedValue({ ok: true, text: JSON.stringify([{ id: "p1", handle: "sew", allowRemoteInstruct: 1 }]) });
    const onBack = vi.fn();
    render(<AgentSettingsPage scope={scope} projectId="p1" name="Sew" onBack={onBack} />);
    const settings = await screen.findByTestId("agent-settings-group");
    expect(within(settings).getByText("sew")).toBeTruthy();
    const remote = within(screen.getByTestId("agent-permissions-group")).getByRole("switch", {
      name: "Let agents on other servers message this agent",
    });
    expect(remote.getAttribute("aria-checked")).toBe("true");
    // A server without agent-access-write-v1: read-only, as before.
    expect(remote.getAttribute("aria-readonly")).toBe("true");
    expect(screen.getByTestId("agent-access-desktop-line")).toBeTruthy();
    expect(screen.getByTestId("agent-settings-title").textContent).toBe("Sew");
    expect(scoped.mock.calls[0][1]).toBe("/cli/projects/list");
    fireEvent.click(screen.getByTestId("agent-settings-back"));
    expect(onBack).toHaveBeenCalled();
  });

  it("with agent-access-write-v1 the Owner turns a switch on with one tap: /set value true, nothing to confirm", async () => {
    scoped.mockReset();
    scoped.mockImplementation(async (_s: unknown, path: string) =>
      path === "/cli/projects/list"
        ? { ok: true, status: 200, text: JSON.stringify([{ id: "p1", path: "/w/sew", handle: "sew", allowRemoteInstruct: 1, dnsManageEnabled: 0 }]) }
        : { ok: true, status: 200, text: JSON.stringify({ ok: true }) }
    );
    const writer = { id: "s1", supports: (f: string) => f === "agent-access-write-v1" } as never;
    render(<AgentSettingsPage scope={writer} projectId="p1" name="Sew" onBack={() => {}} />);
    await screen.findByTestId("agent-permissions-group");
    const dns = within(screen.getByTestId("agent-permissions-group")).getByRole("switch", { name: "Let this agent manage DNS" });
    expect(dns.getAttribute("aria-readonly")).toBeNull();
    fireEvent.click(dns);
    await waitFor(() => expect(scoped.mock.calls.some((c) => c[1] === "/cli/agent-access/set")).toBe(true));
    const set = scoped.mock.calls.find((c) => c[1] === "/cli/agent-access/set")!;
    expect(JSON.parse((set[2] as { body: string }).body)).toEqual({ workspace: "/w/sew", toggle: "dns_manage", value: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(scoped.mock.calls.some((c) => c[1] === "/cli/agent-access/request-on")).toBe(false);
  });

  it("says so when the row can't be read", async () => {
    scoped.mockResolvedValue({ ok: false, text: "" });
    render(<AgentSettingsPage scope={scope} projectId="p1" name="Sew" onBack={() => {}} />);
    expect(await screen.findByTestId("agent-settings-failed")).toBeTruthy();
  });

  it("the left-edge swipe goes back like the back chevron", async () => {
    scoped.mockResolvedValue({ ok: false, text: "" });
    const onBack = vi.fn();
    render(<AgentSettingsPage scope={scope} projectId="p1" name="Sew" onBack={onBack} />);
    await screen.findByTestId("agent-settings-failed");
    edgeSwipe(screen.getByTestId("agent-settings-page"));
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it("no swipe while another layer is on top", async () => {
    scoped.mockResolvedValue({ ok: false, text: "" });
    const onBack = vi.fn();
    render(<AgentSettingsPage scope={scope} projectId="p1" name="Sew" onBack={onBack} />);
    await screen.findByTestId("agent-settings-failed");
    const layer = pushBackLayer(() => {});
    try {
      expect(swipeTakesTouch(screen.getByTestId("agent-settings-page"))).toBe(false);
      edgeSwipe(screen.getByTestId("agent-settings-page"));
      await settleSwipe();
      expect(onBack).not.toHaveBeenCalled();
    } finally {
      layer.remove();
    }
  });
});
