// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as drawing from "../shared/shape-calc.mjs";
import { useCornerStore } from "../theme/cornerStore";
import { SHARED_VARS } from "../theme/palettes";
import { GlassPicture } from "./GlassPicture";
import { ChannelAvatar, PersonAvatar } from "./homeChat/HomeChatGlyphs";
import { WorkspaceAvatar } from "./WorkspaceAvatar";

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
const JPEG = "data:image/jpeg;base64,/9j/4AAQ";
const squircle = () => useCornerStore.setState({ shape: "squircle", engine: "plain" });
const art = () => screen.queryAllByTestId("glass-picture");
const root = () => screen.getByTestId("workspace-avatar");

beforeEach(squircle);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useCornerStore.setState({ shape: "round", engine: "plain" });
});

describe("large pictures under Squircle", () => {
  it("an initial on its colour: the drawing, with the letter as text over it", () => {
    render(<WorkspaceAvatar initial="S" color="#ff9f0a" size={74} fontSize={26} />);
    expect(art()).toHaveLength(1);
    expect(art()[0].innerHTML).toContain("fill: rgb(255, 159, 10)");
    expect(art()[0].innerHTML).toContain("var(--k2-avatar-rim)");
    expect(root().textContent).toBe("S");
    expect(root().querySelector("image")).toBeNull();
  });

  it("with the true curve on, every size is drawn, a small one with the softer light; beside Plain's corners only large ones", () => {
    const one = () => render(<WorkspaceAvatar initial="S" color="#ff9f0a" size={28} fontSize={12} />);
    one();
    expect(art()).toHaveLength(0);
    cleanup();
    useCornerStore.setState({ engine: "curve" });
    one();
    expect(art()).toHaveLength(1);
    expect(art()[0].innerHTML).toContain("var(--color-ring-edge)");
    cleanup();
    useCornerStore.setState({ engine: "native" });
    one();
    expect(art()).toHaveLength(0);
  });

  it("a photo: drawn inside the curve, no letter", () => {
    render(<WorkspaceAvatar initial="S" color="#ff9f0a" iconUrl={PHOTO} size={50} fontSize={18} />);
    expect(root().querySelector("image")!.getAttribute("href")).toBe(PHOTO);
    expect(root().textContent).toBe("");
    expect(root().querySelector("img")).toBeNull();
  });

  it("a missing photo (a saved picture this phone doesn't have yet): the initial", () => {
    render(<WorkspaceAvatar initial="M" iconUrl="k2-picture:none" size={74} fontSize={26} />);
    expect(root().querySelector("image")).toBeNull();
    expect(root().textContent).toBe("M");
    expect(art()).toHaveLength(1);
  });

  it("a photo that fails to load: the plain corner with its colour and initial; a new photo is tried again", () => {
    const view = render(<WorkspaceAvatar initial="F" color="#30d158" iconUrl="https://x/gone.png" size={74} fontSize={26} />);
    fireEvent.error(root().querySelector("image")!);
    expect(art()).toHaveLength(0);
    expect(root().textContent).toBe("F");
    expect(root().querySelector("img")).toBeNull();
    expect(root().style.borderRadius).toBe("var(--radius-avatar)");
    expect(root().style.background).toMatch(/rgb\(48, 209, 88\)|#30d158/);
    view.rerender(<WorkspaceAvatar initial="F" color="#30d158" iconUrl={PHOTO} size={74} fontSize={26} />);
    expect(root().querySelector("image")!.getAttribute("href")).toBe(PHOTO);
  });

  it("a drawing that throws, or values it can't draw: the plain corner, and the row stands", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const spy = vi.spyOn(drawing, "avatarLayers").mockImplementation(() => {
      throw new Error("boom");
    });
    render(
      <div>
        <WorkspaceAvatar initial="A" color="#f00" size={50} fontSize={18} />
        <span data-testid="row-name">Aspen</span>
      </div>
    );
    expect(screen.getByTestId("row-name").textContent).toBe("Aspen");
    expect(art()).toHaveLength(0);
    expect(root().textContent).toBe("A");
    expect(root().style.borderRadius).toBe("var(--radius-avatar)");
    cleanup();
    spy.mockRestore();
    render(<WorkspaceAvatar initial="B" color="red;background:url(x)" iconUrl={PHOTO} size={50} fontSize={18} />);
    expect(art()).toHaveLength(0);
    expect(root().querySelector("img")!.getAttribute("src")).toBe(PHOTO);
  });

  it("two on one screen name their clips apart", () => {
    render(
      <>
        <WorkspaceAvatar initial="A" iconUrl={PHOTO} size={50} fontSize={18} />
        <PersonAvatar username="maya" name="Maya Chen" picture={PHOTO} size={74} glass />
        <ChannelAvatar inviteOnly={false} size={74} glass />
      </>
    );
    const ids = Array.from(document.querySelectorAll("clipPath")).map((c) => c.id);
    expect(ids.length).toBe(3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const el of document.querySelectorAll("[clip-path]")) {
      const id = el.getAttribute("clip-path")!.match(/^url\(#([\w-]+)\)$/)![1];
      expect(el.closest("svg")!.querySelector(`[id="${id}"]`)).not.toBeNull();
    }
  });

  it("the status dot stays outside it, after it, and nothing clips it", () => {
    render(
      <span className="relative">
        <WorkspaceAvatar initial="A" size={74} fontSize={26} />
        <span data-testid="dot" className="absolute" style={{ right: -1, bottom: -1 }} />
      </span>
    );
    const dot = screen.getByTestId("dot");
    expect(root().contains(dot)).toBe(false);
    expect(root().compareDocumentPosition(dot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root().className).not.toContain("overflow-hidden");
    expect(root().parentElement!.className).not.toContain("overflow-hidden");
  });

  it("keeps test ids and names", () => {
    render(<PersonAvatar username="maya" name="Maya Chen" size={74} testId="person" glass />);
    const el = screen.getByTestId("person");
    expect(el.getAttribute("data-person-avatar")).toBe("initials");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.textContent).toBe("MC");
  });

  it("Round, a small picture and an engine with corner-shape never use the drawing", () => {
    const spy = vi.spyOn(drawing, "avatarLayers");
    render(<WorkspaceAvatar initial="A" size={44} fontSize={16} />);
    cleanup();
    act(() => useCornerStore.setState({ engine: "native" }));
    render(<WorkspaceAvatar initial="A" size={74} fontSize={26} />);
    cleanup();
    act(() => useCornerStore.setState({ shape: "round", engine: "plain" }));
    render(
      <>
        <WorkspaceAvatar initial="A" iconUrl={PHOTO} size={74} fontSize={26} />
        <PersonAvatar username="maya" name="Maya" size={74} glass />
        <ChannelAvatar inviteOnly={false} size={74} glass />
      </>
    );
    expect(art()).toHaveLength(0);
    expect(root().className).toContain("k2-avatar");
    expect(screen.getAllByTestId("workspace-avatar-glass")).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it("guard: the drawing is the shared file's, its colours live, its fill under the photo, its shadow on a box behind it", () => {
    render(<WorkspaceAvatar initial="A" color="#ff9f0a" iconUrl={JPEG} size={74} fontSize={26} />);
    const layers = drawing.avatarLayers({
      size: 74,
      fill: "#ff9f0a",
      photo: JPEG,
      rim: { width: 1, color: "var(--k2-avatar-rim)" },
      highlight: "inset 0 1px 0 var(--k2-avatar-sheen)",
    });
    const [svg] = art();
    expect(svg.querySelector("clipPath path")!.getAttribute("d")).toBe(layers.clip);
    const drawn = Array.from(svg.querySelector("g")!.children);
    expect(drawn.map((el) => el.getAttribute("d") ?? el.getAttribute("href"))).toEqual([layers.body.d, JPEG, layers.highlights[0].d, layers.rim!.d]);
    expect(drawn.filter((el) => el.tagName === "path").map((el) => el.getAttribute("style"))).toEqual(
      ["rgb(255, 159, 10)", "var(--k2-avatar-sheen)", "var(--k2-avatar-rim)"].map((c) => expect.stringContaining(c))
    );
    expect(drawn[3].getAttribute("fill-rule")).toBe("evenodd");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("focusable")).toBe("false");
    const shadow = svg.previousElementSibling as HTMLElement;
    expect(shadow.style.boxShadow).toBe("0 1px 3px 1px var(--k2-avatar-shadow)");
    expect(shadow.style.pointerEvents).toBe("none");
  });

  it("guard: a logo with see-through edges keeps its colour under the rim; a JPEG's stops at it", () => {
    const body = () => art()[0].querySelector("g > path")!.getAttribute("d");
    const { rerender } = render(<WorkspaceAvatar initial="S" color="#ff3040" iconUrl={PHOTO} size={74} fontSize={26} />);
    const shared = (opaque: boolean) => drawing.avatarLayers({ size: 74, fill: "#ff3040", photo: "x", opaque, rim: { width: 1, color: "red" } }).body.d;
    expect(shared(false)).not.toBe(shared(true));
    expect(body()).toBe(shared(false));
    rerender(<WorkspaceAvatar initial="S" color="#ff3040" iconUrl={JPEG} size={74} fontSize={26} />);
    expect(body()).toBe(shared(true));
  });

  it("guard: a channel's tile keeps its own hairline, under the light and the rim", () => {
    render(<ChannelAvatar inviteOnly={false} size={74} glass />);
    const fills = Array.from(art()[0].querySelectorAll("g > path")).map((p) => p.getAttribute("style"));
    expect(fills).toEqual(
      ["var(--color-bg-elevated)", "var(--color-control-edge)", "var(--k2-avatar-sheen)", "var(--k2-avatar-rim)"].map((c) => expect.stringContaining(c))
    );
    expect(art()[0].querySelector("g > path:nth-of-type(2)")!.getAttribute("d")).toBe(drawing.avatarBand(74, "squircle", -1, 2));
  });

  it("guard: a change of ring keeps the photo's own element", () => {
    const picture = (ring?: string) => (
      <GlassPicture size={74} fill="#fff" src={PHOTO} glass ring={ring} plain={() => null} host={{}} text={{}}>
        A
      </GlassPicture>
    );
    const view = render(picture());
    const photo = art()[0].querySelector("image");
    view.rerender(picture("red"));
    expect(art()[0].innerHTML).toContain("red");
    expect(art()[0].querySelector("image")).toBe(photo);
  });

  it("guard: the light's colour is --tile-sheen's", () => {
    expect(SHARED_VARS["--tile-sheen"]).toBe("inset 0 1px 0 var(--color-ring-edge-strong)");
  });
});
