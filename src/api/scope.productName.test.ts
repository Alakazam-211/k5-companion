// @vitest-environment jsdom
// The server's product name and command name, per server, from its own
// /boot-status (`productName` / `cliName`, K2 0.46.15+). A K5 phone on a
// K2 server says K2 for that server's things; a server that never said one
// (older, or not read yet) reads as the brand (K5) / k2. Kept across
// launches so offline and cached views have them.

import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));

import {
  NO_SERVER_SCOPE,
  SERVER_BRANDS_KEY,
  __relaunchForTests,
  __resetScopesForTests,
  bootInfoFor,
  cliNameOf,
  noteBootStatus,
  productNameForServer,
  productNameOf,
  refreshBootStatus,
  scopeFor,
} from "./scope";
import { parseBrandName, productOr } from "../lib/serverBrand";
import { APP_NAME, CONNECT_NAME, appSettingsPath } from "../lib/brand";
import { ABOUT } from "../lib/about";
import { useServersStore, type ServerEntry } from "../stores/servers";
import { fakeScope } from "../test/fakeScope";

const A: ServerEntry = { id: "a", nickname: "Riley", url: "https://riley.k2.dev", username: "riley", rememberPassword: false };
const B: ServerEntry = { id: "b", nickname: "", url: "https://bravo.k2.dev", username: "bob", rememberPassword: false };

const json = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

beforeEach(() => {
  fetchMock.mockReset();
  __resetScopesForTests();
  useServersStore.setState({
    hydrated: true,
    servers: [A, B],
    activeServerId: "a",
    tokens: { a: "tok-a", b: "tok-b" },
    recovery: {},
  });
});

describe("scope.productName() / scope.cliName()", () => {
  it("reads the server's own /boot-status, trimmed", () => {
    noteBootStatus("a", { version: "0.47.0", productName: "  K5 ", cliName: " k5", features: [] });
    expect(scopeFor("a").productName()).toBe("K5");
    expect(scopeFor("a").cliName()).toBe("k5");
    expect(bootInfoFor("a")?.productName).toBe("K5");
  });

  it("falls back to the brand (K5) / k2: not read yet, absent (before 0.46.15), empty, not a string", () => {
    expect(scopeFor("a").productName()).toBe("K5");
    expect(scopeFor("a").cliName()).toBe("k2");
    noteBootStatus("a", { version: "0.46.14", features: [] });
    expect(scopeFor("a").productName()).toBe("K5");
    expect(scopeFor("a").cliName()).toBe("k2");
    noteBootStatus("a", { version: "0.46.15", productName: "  ", cliName: 5, features: [] });
    expect(scopeFor("a").productName()).toBe("K5");
    expect(scopeFor("a").cliName()).toBe("k2");
    expect(NO_SERVER_SCOPE.productName()).toBe("K5");
    expect(NO_SERVER_SCOPE.cliName()).toBe("k2");
  });

  it("is per server: two scopes, two names, never mixed", () => {
    noteBootStatus("a", { version: "0.46.20", productName: "K2", cliName: "k2", features: [] });
    noteBootStatus("b", { version: "0.47.0", productName: "K5", cliName: "k5", features: [] });
    expect(scopeFor("a").productName()).toBe("K2");
    expect(scopeFor("b").productName()).toBe("K5");
    expect(scopeFor("a").cliName()).toBe("k2");
    expect(scopeFor("b").cliName()).toBe("k5");
    expect(productNameForServer("b")).toBe("K5");
    expect(productNameForServer("a")).toBe("K2");
    expect(productNameForServer(null)).toBe("K5");
  });

  it("refreshBootStatus records them from the wire", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { version: "0.47.0", productName: "K5", cliName: "k5", features: [], view: "full" }));
    await refreshBootStatus(scopeFor("b"));
    expect(scopeFor("b").productName()).toBe("K5");
    expect(scopeFor("a").productName()).toBe("K5");
  });

  it("a stranger's view (compat / public) without the field keeps what was known", () => {
    noteBootStatus("b", { version: "0.47.0", productName: "K5", cliName: "k5", features: [], view: "full" });
    noteBootStatus("b", { view: "public", phase: "ready" });
    expect(scopeFor("b").productName()).toBe("K5");
    expect(scopeFor("b").cliName()).toBe("k5");
    // A full answer without it: an older server again (the brand).
    noteBootStatus("b", { version: "0.46.14", features: [], view: "full" });
    expect(scopeFor("b").productName()).toBe("K5");
  });

  it("is kept across launches (cached and offline views), per server, and forgotten with the server", () => {
    noteBootStatus("b", { version: "0.47.0", productName: "K5", cliName: "k5", features: [] });
    expect(JSON.parse(localStorage.getItem(SERVER_BRANDS_KEY) || "{}")).toEqual({ b: { productName: "K5", cliName: "k5" } });
    __relaunchForTests();
    expect(bootInfoFor("b")).toBeNull();
    expect(scopeFor("b").productName()).toBe("K5");
    expect(scopeFor("b").cliName()).toBe("k5");
    expect(scopeFor("a").productName()).toBe("K5");
    // A public answer after a relaunch keeps the kept name.
    noteBootStatus("b", { view: "public" });
    expect(scopeFor("b").productName()).toBe("K5");
    useServersStore.getState().removeServer("b");
    expect(JSON.parse(localStorage.getItem(SERVER_BRANDS_KEY) || "{}")).toEqual({});
    __relaunchForTests();
    expect(productNameForServer("b")).toBe("K5");
  });

  it("an older server writes nothing to storage", () => {
    noteBootStatus("a", { version: "0.46.10", features: [] });
    expect(localStorage.getItem(SERVER_BRANDS_KEY)).toBeNull();
  });
});

describe("safe readers", () => {
  it("productNameOf / cliNameOf: any scope-shaped thing, else the brand (K5) / k2", () => {
    expect(productNameOf(fakeScope({ productName: "K5" }))).toBe("K5");
    expect(cliNameOf(fakeScope({ cliName: "k5" }))).toBe("k5");
    expect(productNameOf(fakeScope())).toBe("K2");
    expect(productNameOf(null)).toBe("K5");
    expect(productNameOf(undefined)).toBe("K5");
    expect(productNameOf({} as never)).toBe("K5");
    expect(productNameOf({ productName: () => { throw new Error("removed"); } })).toBe("K5");
    expect(cliNameOf({ cliName: () => "" })).toBe("k2");
  });

  it("cliNameOf: only a plain command name goes into a command a person runs", () => {
    for (const bad of ["k5; rm -rf ~", "$(id)", "k5 x", "`id`", "K5", "-k5", "k5|sh", "a".repeat(17)]) {
      expect(cliNameOf({ cliName: () => bad }), bad).toBe("k2");
    }
    expect(cliNameOf({ cliName: () => " k5 " })).toBe("k5");
    expect(cliNameOf({ cliName: () => "k5-beta" })).toBe("k5-beta");
  });

  it("parseBrandName / productOr", () => {
    expect(parseBrandName(" K5 ")).toBe("K5");
    expect(parseBrandName("")).toBeNull();
    expect(parseBrandName(null)).toBeNull();
    expect(productOr("K5")).toBe("K5");
    expect(productOr(undefined)).toBe("K5");
    expect(productOr("  ")).toBe("K5");
  });
});

describe("this app's own brand (lib/brand)", () => {
  it("is one module, separate from any server's product", () => {
    expect(APP_NAME).toBe("K5");
    expect(ABOUT.app).toBe(APP_NAME);
    expect(CONNECT_NAME).toBe("K2 Connect");
    expect(appSettingsPath()).toBe("Settings › K5");
    expect(appSettingsPath("Camera")).toBe("Settings › K5 › Camera");
    // A server's product name does not rename this app.
    noteBootStatus("b", { version: "0.46.15", productName: "K2", features: [] });
    expect(ABOUT.app).toBe("K5");
  });
});
