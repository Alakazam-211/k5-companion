// @vitest-environment jsdom
// The Postal friend card's code box, against K2's neutral sample
// (src/test/fixtures/postal-card/, byte for byte).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));
const device = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("../lib/localAuth", async (orig) => ({
  ...(await orig<typeof import("../lib/localAuth")>()),
  confirmWithDevice: (...a: unknown[]) => device.check(...a),
}));

import sample from "../test/fixtures/postal-card/postal-pair-accept__pending.json";
import type { ServerScope } from "../api/scope";
import { PermissionCard } from "./PermissionCard";
import { parsePermissionCard, type PermissionCardModel } from "./permissionCardModel";
import {
  MISMATCH_TEXT,
  NO_CODE_TEXT,
  PEOPLE_ONLY_TEXT,
  cleanCode,
  codeReadRefusal,
  decideRefusal,
  parsePostalCode,
  postalPairing,
  spacedCode,
} from "./postalCard";

const ID = "0d6f1c3a-2b4e-4f6a-8c9d-1e2f3a4b5c6d";
const card = () => parsePermissionCard(sample.choice) as Extract<PermissionCardModel, { kind: "permission" }>;
const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) });
const refused = (status: number, body: unknown) => ({ ok: false, status, text: JSON.stringify(body) });
const scopeWith = (features: string[]) => ({ id: "s1", supports: (f: string) => features.includes(f) }) as unknown as ServerScope;

describe("postal card: pure parts", () => {
  it("the sample is a code-pairing friend card: its workspace and request", () => {
    const c = card();
    expect(c.item.action).toBe("postal.pair.accept");
    expect(postalPairing(c.item)).toEqual({ workspace: "helper", id: ID });
  });

  it("without pairing: code (or another action) → null; the id falls back to requestId", () => {
    const item = card().item;
    expect(postalPairing({ ...item, values: item.values.filter((v) => v.key !== "pairing") })).toBeNull();
    expect(postalPairing({ ...item, action: "publish.pin" })).toBeNull();
    expect(postalPairing({ ...item, values: item.values.filter((v) => v.key !== "id") })).toEqual({ workspace: "helper", id: ID });
  });

  it("your code: 6 digits however the daemon formats it", () => {
    expect(parsePostalCode({ ok: true, id: ID, peer: "x", code: "123 456", hint: "Read it out." })).toEqual({ code: "123456", hint: "Read it out." });
    expect(parsePostalCode({ code: "123-456" })).toEqual({ code: "123456", hint: null });
    expect(parsePostalCode({ pairing: { code: "654321" } })?.code).toBe("654321");
    expect(parsePostalCode({ mine: { code: 111222 } })?.code).toBe("111222");
    expect(parsePostalCode({ code: "12345" })).toBeNull();
    expect(parsePostalCode({ code: "1234567" })).toBeNull();
    expect(parsePostalCode(null)).toBeNull();
    expect(spacedCode("123456")).toBe("123 456");
  });

  it("their code: digits only, six at most", () => {
    expect(cleanCode("12 3a-45678")).toBe("123456");
  });

  it("refusals by code, never raw JSON", () => {
    expect(codeReadRefusal(JSON.stringify({ ok: false, error: { code: "postal_people_only" } }))).toEqual({ kind: "people", text: PEOPLE_ONLY_TEXT });
    expect(codeReadRefusal(JSON.stringify({ error: { code: "postal_no_code" } })).text).toBe(NO_CODE_TEXT);
    expect(codeReadRefusal(JSON.stringify({ error: { code: "usage" } })).kind).toBe("retry");
    expect(decideRefusal(JSON.stringify({ ok: false, error: { code: "postal_code_mismatch", hint: "x" } }))).toEqual({ text: MISMATCH_TEXT, closed: true });
    expect(decideRefusal(JSON.stringify({ error: { code: "postal_code_needed" } })).text).toBe("Type the 6-digit code first.");
    expect(decideRefusal(JSON.stringify({ error: { code: "something", hint: "Plain words." } })).text).toBe("Plain words.");
    expect(decideRefusal("{not json").text).not.toContain("{");
  });
});

describe("postal card: the code box", () => {
  let code: () => unknown;
  let decide: () => unknown;
  const calls = (path: string) => fetchMock.mock.calls.filter((c) => c[1] === path);

  beforeEach(() => {
    code = () => ok({ ok: true, id: ID, peer: "assistant::example.postal.bot", code: "482 913" });
    decide = () => ok({ ok: true, hint: "Your side is confirmed; they become friends when the other side types your code." });
    device.check.mockReset();
    device.check.mockResolvedValue("ok");
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_s: unknown, path: string) =>
      path === "/cli/postal/code" ? code() : path === "/cli/postal/decide" ? decide() : ok({ ok: true })
    );
  });
  afterEach(() => cleanup());

  function draw(features = ["postal"], onWritten = vi.fn()) {
    render(<PermissionCard card={card()} id={sample.id} addr="helper" scope={scopeWith(features)} enabled onWritten={onWritten} />);
    return onWritten;
  }
  const type = (v: string) => fireEvent.change(screen.getByTestId("postal-their-code"), { target: { value: v } });

  it("shows your code; Accept waits for 6 digits; confirm → device check → decide, exactly", async () => {
    const onWritten = draw();
    expect(screen.queryByTestId("permission-allow")).toBeNull();
    expect((await screen.findByTestId("postal-your-code")).textContent).toBe("482 913");
    expect(screen.getByTestId("postal-your-code-hint").textContent).toBe("Read this code to the other person.");
    expect(calls("/cli/postal/code")[0][2].query).toEqual({ workspace: "helper", id: ID });
    const accept = screen.getByTestId("postal-accept") as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    type("12345");
    expect(accept.disabled).toBe(true);
    type("123 456");
    expect((screen.getByTestId("postal-their-code") as HTMLInputElement).value).toBe("123456");
    expect(accept.disabled).toBe(false);
    fireEvent.click(accept);
    expect(screen.getByTestId("postal-confirm-title").textContent).toBe("Accept Let assistant::example.postal.bot be friends with helper on Postal?");
    expect(device.check).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("postal-confirm-accept"));
    await waitFor(() => expect(calls("/cli/postal/decide")).toHaveLength(1));
    expect(device.check).toHaveBeenCalledWith("Accept a Postal friend for helper");
    const [, , opts] = calls("/cli/postal/decide")[0];
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ workspace: "helper", id: ID, decision: "accept", code: "123456" });
    await waitFor(() => expect(onWritten).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("postal-done-hint").textContent).toContain("Your side is confirmed");
    // No Allow after decide: the daemon closed the card itself.
    expect(calls("/cli/thread/answer")).toHaveLength(0);
  });

  it("the device check cancelled: nothing is sent", async () => {
    device.check.mockResolvedValue("cancelled");
    const onWritten = draw();
    await screen.findByTestId("postal-your-code");
    type("123456");
    fireEvent.click(screen.getByTestId("postal-accept"));
    fireEvent.click(screen.getByTestId("postal-confirm-accept"));
    expect(await screen.findByTestId("postal-error")).toHaveProperty("textContent", "Not changed: Face ID was cancelled.");
    expect(calls("/cli/postal/decide")).toHaveLength(0);
    expect(onWritten).not.toHaveBeenCalled();
  });

  it("no Face ID or passcode: nothing is sent", async () => {
    device.check.mockResolvedValue("unavailable");
    draw();
    await screen.findByTestId("postal-your-code");
    type("123456");
    fireEvent.click(screen.getByTestId("postal-accept"));
    fireEvent.click(screen.getByTestId("postal-confirm-accept"));
    expect(await screen.findByTestId("postal-error")).toHaveProperty("textContent", "This phone needs Face ID or a passcode to do this.");
    expect(calls("/cli/postal/decide")).toHaveLength(0);
  });

  it("codes that don't match: the closed wording, and a re-read", async () => {
    decide = () => refused(409, { ok: false, error: { code: "postal_code_mismatch", hint: "raw hint" } });
    const onWritten = draw();
    await screen.findByTestId("postal-your-code");
    type("999999");
    fireEvent.click(screen.getByTestId("postal-accept"));
    fireEvent.click(screen.getByTestId("postal-confirm-accept"));
    expect(await screen.findByTestId("postal-error")).toHaveProperty("textContent", MISMATCH_TEXT);
    expect(onWritten).toHaveBeenCalledTimes(1);
  });

  it("people only: the code box hides behind one line", async () => {
    code = () => refused(403, { ok: false, error: { code: "postal_people_only", hint: "x" } });
    draw();
    expect(await screen.findByTestId("postal-people")).toHaveProperty("textContent", PEOPLE_ONLY_TEXT);
    expect(screen.queryByTestId("postal-code-box")).toBeNull();
    expect(screen.getByTestId("permission-deny")).toBeTruthy();
  });

  it("an unreadable code: a retry", async () => {
    code = () => ok({ ok: true, code: "12" });
    draw();
    expect(await screen.findByTestId("postal-code-failed")).toHaveProperty("textContent", "Couldn't load your code");
    code = () => ok({ ok: true, code: "111 222" });
    fireEvent.click(screen.getByTestId("postal-code-retry"));
    expect((await screen.findByTestId("postal-your-code")).textContent).toBe("111 222");
  });

  it("without 'postal' listed: today's plain Allow, no code read", () => {
    draw([]);
    expect(screen.getByTestId("permission-allow")).toBeTruthy();
    expect(screen.queryByTestId("postal-code-box")).toBeNull();
    expect(calls("/cli/postal/code")).toHaveLength(0);
    draw(["postal-label"]);
    expect(calls("/cli/postal/code")).toHaveLength(0);
  });

  it("without 'postal', Allow refused postal_code_needed → set it up on the computer", async () => {
    fetchMock.mockImplementation(async () => refused(409, { error: { code: "postal_code_needed" } }));
    draw([]);
    fireEvent.click(screen.getByTestId("permission-allow"));
    expect(await screen.findByTestId("permission-form-elsewhere")).toHaveProperty("textContent", "Set this up in K2 on your computer.");
  });

  it("Deny is the card's own answer, never decide", async () => {
    draw();
    await screen.findByTestId("postal-your-code");
    fireEvent.click(screen.getByTestId("permission-deny"));
    fireEvent.click(screen.getByTestId("permission-deny-send"));
    await waitFor(() => expect(calls("/cli/thread/answer")).toHaveLength(1));
    expect(JSON.parse(calls("/cli/thread/answer")[0][2].body)).toMatchObject({ addr: "helper", id: sample.id, answer: "Deny" });
    expect(calls("/cli/postal/decide")).toHaveLength(0);
  });
});
