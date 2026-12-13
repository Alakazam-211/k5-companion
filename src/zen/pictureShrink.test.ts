// Pictures kept at most 3x their largest drawn size on the short side;
// never larger, same aspect and format; any failure keeps the original.
import { describe, expect, it, vi } from "vitest";
import {
  PICTURE_QUALITY,
  PICTURE_SHOWN_MAX_PX,
  PICTURE_STORE_PX,
  shrinkPicture,
  shrunkSize,
  shrunkType,
  webPictureCodec,
  type PictureCodec,
} from "./pictureShrink";

const PNG = `data:image/png;base64,${"A".repeat(5000)}`;
const JPEG = `data:image/jpeg;base64,${"B".repeat(5000)}`;

function codec(width: number, height: number, out: string | null = "data:image/png;base64,small", ok = true) {
  const draws: Array<[number, number, string, number | undefined]> = [];
  const close = vi.fn();
  const c: PictureCodec = {
    decode: vi.fn(async () =>
      ok
        ? {
            width,
            height,
            draw: async (w: number, h: number, type: string, quality?: number) => {
              draws.push([w, h, type, quality]);
              return out;
            },
            close,
          }
        : null
    ),
  };
  return { c, draws, close };
}

describe("shrunkSize", () => {
  it("caps the short side at 3x the largest drawn size, keeping the aspect", () => {
    expect(PICTURE_STORE_PX).toBe(PICTURE_SHOWN_MAX_PX * 3);
    expect(shrunkSize(1024, 1024)).toEqual({ w: PICTURE_STORE_PX, h: PICTURE_STORE_PX });
    expect(shrunkSize(2000, 1000)).toEqual({ w: PICTURE_STORE_PX * 2, h: PICTURE_STORE_PX });
    expect(shrunkSize(600, 1200)).toEqual({ w: PICTURE_STORE_PX, h: PICTURE_STORE_PX * 2 });
  });

  it("never upscales, and ignores a size that makes no sense", () => {
    expect(shrunkSize(PICTURE_STORE_PX, 4000)).toBeNull();
    expect(shrunkSize(64, 64)).toBeNull();
    expect(shrunkSize(0, 500)).toBeNull();
    expect(shrunkSize(Number.NaN, 500)).toBeNull();
  });
});

describe("shrunkType", () => {
  it("keeps the format: PNG stays PNG, JPEG and WebP at quality 0.9", () => {
    expect(shrunkType(PNG)).toEqual({ type: "image/png" });
    expect(shrunkType(JPEG)).toEqual({ type: "image/jpeg", quality: PICTURE_QUALITY });
    expect(shrunkType("data:image/jpg;base64,x")).toEqual({ type: "image/jpeg", quality: PICTURE_QUALITY });
    expect(shrunkType("data:image/webp;base64,x")).toEqual({ type: "image/webp", quality: PICTURE_QUALITY });
    expect(shrunkType("data:image/bmp;base64,x")).toEqual({ type: "image/png" });
  });

  it("a GIF (it may move), an SVG and anything not a picture are kept", () => {
    expect(shrunkType("data:image/gif;base64,x")).toBeNull();
    expect(shrunkType("data:image/svg+xml;utf8,<svg/>")).toBeNull();
    expect(shrunkType("https://cdn.example/a.png")).toBeNull();
  });
});

describe("shrinkPicture", () => {
  it("draws a large picture at the cap in its own format", async () => {
    const { c, draws, close } = codec(1024, 768);
    expect(await shrinkPicture(PNG, c)).toBe("data:image/png;base64,small");
    expect(draws).toEqual([[384, PICTURE_STORE_PX, "image/png", undefined]]);
    expect(close).toHaveBeenCalled();
    const j = codec(2048, 2048, "data:image/jpeg;base64,small");
    expect(await shrinkPicture(JPEG, j.c)).toBe("data:image/jpeg;base64,small");
    expect(j.draws[0]).toEqual([PICTURE_STORE_PX, PICTURE_STORE_PX, "image/jpeg", PICTURE_QUALITY]);
  });

  it("a picture already small enough comes back as the same string, not redrawn", async () => {
    const { c, draws } = codec(200, 200);
    expect(await shrinkPicture(PNG, c)).toBe(PNG);
    expect(draws).toEqual([]);
  });

  it("a GIF is kept without decoding it", async () => {
    const gif = "data:image/gif;base64,R0lGOD";
    const { c } = codec(1000, 1000);
    expect(await shrinkPicture(gif, c)).toBe(gif);
    expect(c.decode).not.toHaveBeenCalled();
  });

  it("a smaller copy that came out larger in bytes keeps the original", async () => {
    const { c } = codec(1000, 1000, `data:image/png;base64,${"C".repeat(6000)}`);
    expect(await shrinkPicture(PNG, c)).toBe(PNG);
  });

  it("can't decode, can't draw, or throws: null (the caller keeps the original)", async () => {
    expect(await shrinkPicture(PNG, codec(1000, 1000, null, false).c)).toBeNull();
    expect(await shrinkPicture(PNG, codec(1000, 1000, null).c)).toBeNull();
    expect(await shrinkPicture(PNG, codec(1000, 1000, "not a picture").c)).toBeNull();
    const throwing: PictureCodec = {
      decode: async () => {
        throw new Error("boom");
      },
    };
    expect(await shrinkPicture(PNG, throwing)).toBeNull();
  });

  it("the WebView codec is unavailable without createImageBitmap (old engines, tests)", async () => {
    expect(await webPictureCodec.decode(PNG)).toBeNull();
    expect(await shrinkPicture(PNG)).toBeNull();
  });
});
