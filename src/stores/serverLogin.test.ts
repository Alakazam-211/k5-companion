import { beforeEach, describe, expect, it, vi } from "vitest";
import { useServersStore } from "./servers";
import { loginOf, onLoginEnd, stillLogin } from "./serverLogin";

const SERVER = { id: "s1", nickname: "", url: "https://dune.k2.dev", username: "Bob", rememberPassword: false };

beforeEach(() => {
  useServersStore.setState({ hydrated: true, servers: [SERVER], activeServerId: "s1", tokens: { s1: "tok" } });
});

describe("a login on a saved server", () => {
  it("is the lowercased username and the session token", () => {
    expect(loginOf("s1")).toEqual({ user: "bob", token: "tok" });
    expect(loginOf("nope")).toEqual({ user: "", token: "" });
  });

  it("ends on sign-out and when someone else signs in; a refreshed token is the same login", () => {
    const ended = vi.fn();
    const off = onLoginEnd(ended);
    const before = loginOf("s1");
    useServersStore.setState({ tokens: { s1: "tok2" } });
    expect(ended).not.toHaveBeenCalled();
    expect(stillLogin("s1", before)).toBe(false);
    useServersStore.setState({ servers: [{ ...SERVER, username: "eve" }], tokens: { s1: "tok3" } });
    expect(ended).toHaveBeenCalledWith("s1");
    ended.mockClear();
    useServersStore.setState({ tokens: {} });
    expect(ended).toHaveBeenCalledWith("s1");
    off();
  });
});
