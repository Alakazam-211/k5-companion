// K2 0.46.19's pairing check: a phone the server's owner must keep answers
// 403 `device_session_ended` with reason `owner_keep_required`. A session
// that really ended has no reason.

import { describe, expect, it } from "vitest";
import { deviceKeepRequired, OWNER_KEEP_REASON, OWNER_KEEP_SHORT, OWNER_KEEP_TEXT } from "./ownerKeep";

const REASON = { reason: "owner_keep_required" };

/** Every shape K2 sends it in. */
const KEEP_BODIES: Record<string, unknown> = {
  // `{ok:false, error:{code, hint, details}}` (most routes, Gardens).
  "error.details.reason": { ok: false, error: { code: "device_session_ended", hint: "h", details: REASON } },
  // Home chat and voice: `code` and `details` at the top level too.
  "top-level code and details": {
    ok: false,
    code: "device_session_ended",
    hint: "h",
    details: REASON,
    error: { code: "device_session_ended", hint: "h", details: REASON },
  },
  "top-level details only": { ok: false, code: "device_session_ended", details: REASON },
  // The desktop stream's WebSocket upgrade refusal (confirmed by K2).
  "desktop stream upgrade": {
    ok: false,
    error: { code: "device_session_ended", hint: "h", details: { reason: "owner_keep_required" } },
    code: "device_session_ended",
    reason: "owner_keep_required",
  },
  "top-level code and reason only": { ok: false, code: "device_session_ended", reason: "owner_keep_required" },
  "error as a string, top-level details": { error: "device_session_ended", details: REASON },
};

describe("deviceKeepRequired", () => {
  for (const [name, body] of Object.entries(KEEP_BODIES)) {
    it(`a 403 with the reason (${name}) is true, as text or parsed`, () => {
      expect(deviceKeepRequired(403, JSON.stringify(body))).toBe(true);
      expect(deviceKeepRequired(403, body)).toBe(true);
    });
    it(`the same body on another status (${name}) is false`, () => {
      expect(deviceKeepRequired(401, body)).toBe(false);
      expect(deviceKeepRequired(200, JSON.stringify(body))).toBe(false);
      expect(deviceKeepRequired(null, body)).toBe(false);
    });
  }

  it("a session that really ended (no details, no reason) is false", () => {
    for (const body of [
      { ok: false, error: { code: "device_session_ended", hint: "pair again" } },
      { ok: false, code: "device_session_ended", hint: "pair again", error: { code: "device_session_ended", hint: "pair again" } },
      { error: "device_session_ended" },
      { ok: false, error: { code: "device_session_ended", details: {} } },
      { ok: false, error: { code: "device_session_ended", details: { reason: "revoked" } } },
    ]) {
      expect(deviceKeepRequired(403, JSON.stringify(body))).toBe(false);
      expect(deviceKeepRequired(403, body)).toBe(false);
    }
  });

  it("other 403s are false, even with the reason under another code", () => {
    expect(deviceKeepRequired(403, { error: { code: "role_required", details: REASON } })).toBe(false);
    expect(deviceKeepRequired(403, { error: "Invalid or missing auth token" })).toBe(false);
    expect(deviceKeepRequired(403, { error: { code: "password_change_required" } })).toBe(false);
    expect(deviceKeepRequired(403, { error: { code: "garden_person_only", hint: "x" } })).toBe(false);
    expect(deviceKeepRequired(403, { code: "not_a_member", details: REASON })).toBe(false);
  });

  it("not K2's body is false (HTML, plain text, empty, nothing)", () => {
    expect(deviceKeepRequired(403, "<html>Forbidden owner_keep_required</html>")).toBe(false);
    expect(deviceKeepRequired(403, "device_session_ended owner_keep_required")).toBe(false);
    expect(deviceKeepRequired(403, "")).toBe(false);
    expect(deviceKeepRequired(403, null)).toBe(false);
    expect(deviceKeepRequired(403, undefined)).toBe(false);
    expect(deviceKeepRequired(403, [])).toBe(false);
  });

  it("the words: plain, the full form names where Keep is, the short form fits a line", () => {
    expect(OWNER_KEEP_REASON).toBe("owner_keep_required");
    expect(OWNER_KEEP_TEXT).toBe(
      "This phone needs the server's owner to keep it. Ask them to open Settings > Network > Companion > Paired phones on the desktop and tap Keep, or pair again from your own sign-in."
    );
    expect(OWNER_KEEP_SHORT).toBe("Ask the server's owner to keep this phone, or pair again.");
  });
});
