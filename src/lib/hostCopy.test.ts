import { describe, expect, it } from "vitest";
import {
  ADDRESS_EXAMPLE_ERROR,
  EXAMPLE_HOST,
  K5_UNREACHABLE_TEXT,
  OFFLINE_TEXT,
  connectFailureText,
  NOT_HOSTED_PAIR_WARNING,
  ZONE_SITE_ERROR,
  k5UnreachableHint,
  k5UnreachableMessage,
  otherAddressButtonText,
} from "./hostCopy";
import { hostedLabelOf } from "./hostedZones";

describe("address copy", () => {
  it("the example host is a real hosted address in the k5.dev zone", () => {
    expect(EXAMPLE_HOST).toBe("your-name.k5.dev");
    expect(hostedLabelOf(EXAMPLE_HOST)).toEqual({ label: "your-name", zone: "k5.dev" });
  });

  it("the messages use the one example and name no zone of their own", () => {
    expect(ADDRESS_EXAMPLE_ERROR).toBe("Enter a server address like your-name.k5.dev");
    expect(NOT_HOSTED_PAIR_WARNING).toBe("This isn't a hosted server address. Only pair with a computer you own or trust.");
    expect(NOT_HOSTED_PAIR_WARNING).not.toMatch(/k2\.dev|k5\.dev/);
    expect(ZONE_SITE_ERROR).toBe("That's the website, not a server. Enter a server address like your-name.k5.dev");
  });
});

describe("a k5.dev address that can't be reached on first contact", () => {
  const WITH_ADDRESS =
    "Can't reach this server at its k5.dev address. It may be offline or not on K5 yet. Try alice.k2.dev.";

  it("no HTTP answer (TLS, connect): the words and the k2.dev address", () => {
    expect(k5UnreachableHint("https://alice.k5.dev", null)).toEqual({ message: WITH_ADDRESS, k2Host: "alice.k2.dev" });
    expect(k5UnreachableMessage("alice.k5.dev", null)).toBe(WITH_ADDRESS);
    // The web edge in front of the box names the same label.
    expect(k5UnreachableHint("https://alice.app.k5.dev", null)?.k2Host).toBe("alice.k2.dev");
  });

  it("the phone itself offline: no answer keeps the usual words", () => {
    expect(k5UnreachableHint("https://alice.k5.dev", null, false)).toBeNull();
    expect(k5UnreachableHint("https://alice.k5.dev", null, true)?.k2Host).toBe("alice.k2.dev");
    // A 503 is an answer, so the phone is online whatever it thinks.
    expect(k5UnreachableHint("https://alice.k5.dev", 503, false)?.k2Host).toBe("alice.k2.dev");
  });

  it("a 503: the same words", () => {
    expect(k5UnreachableHint("https://alice.k5.dev", 503)).toEqual({ message: WITH_ADDRESS, k2Host: "alice.k2.dev" });
  });

  it("any other answer keeps its own words", () => {
    expect(k5UnreachableHint("https://alice.k5.dev", 401)).toBeNull();
    expect(k5UnreachableMessage("https://alice.k5.dev", 404)).toBeNull();
    expect(k5UnreachableMessage("https://alice.k5.dev", 500)).toBeNull();
    expect(k5UnreachableMessage("https://alice.k5.dev", 200)).toBeNull();
  });

  it("only the k5.dev zone: a k2.dev 503 or failure keeps today's words", () => {
    expect(k5UnreachableHint("https://alice.k2.dev", 503)).toBeNull();
    expect(k5UnreachableHint("https://alice.k2.dev", null)).toBeNull();
  });

  it("a host outside the hosted zones is never named", () => {
    expect(k5UnreachableHint("https://dana.zone3.test", null)).toBeNull();
    expect(k5UnreachableHint("http://192.168.1.50:60710", 503)).toBeNull();
    expect(k5UnreachableHint("https://k5.dev.evil.test", null)).toBeNull();
    expect(k5UnreachableHint("", null)).toBeNull();
    expect(k5UnreachableHint(null, null)).toBeNull();
  });

  it("no label to build a k2.dev address from: the words alone", () => {
    expect(K5_UNREACHABLE_TEXT).toBe("Can't reach this server at its k5.dev address. It may be offline or not on K5 yet.");
    expect(k5UnreachableHint("https://k5.dev", null)).toEqual({ message: K5_UNREACHABLE_TEXT, k2Host: null });
    expect(k5UnreachableHint("a.b.k5.dev", 503)).toEqual({ message: K5_UNREACHABLE_TEXT, k2Host: null });
  });

  it("the button names the k2.dev address", () => {
    expect(otherAddressButtonText("alice.k2.dev")).toBe("Use alice.k2.dev");
  });
});

describe("a request with no HTTP answer", () => {
  it("offline: says so, whatever the error", () => {
    expect(OFFLINE_TEXT).toBe("You're offline. Check your connection and try again.");
    expect(connectFailureText(new Error("TLS handshake failed"), false)).toBe(OFFLINE_TEXT);
    expect(connectFailureText("error sending request", false)).toBe(OFFLINE_TEXT);
  });

  it("online: the reason, from an Error or a plain string", () => {
    expect(connectFailureText(new Error("TLS handshake failed"), true)).toBe("Could not connect: TLS handshake failed");
    expect(connectFailureText("  error sending request ", true)).toBe("Could not connect: error sending request");
    expect(connectFailureText("", true)).toBe("Could not connect: unknown error");
    expect(connectFailureText({ code: 7 }, true)).toBe("Could not connect: unknown error");
  });
});
