// Pictures made ready for a DM or channel: HEIC / HEIF / AVIF always become
// JPEG; others only when over 4096 px; a GIF never; an undecodable file
// goes as it is.
import { describe, expect, it, vi } from "vitest";
import { fitSide, jpegName, needsJpeg, prepareImageForUpload, type ImageCodec } from "./imagePrep";

function codec(width: number, height: number, ok = true): ImageCodec & { draws: Array<[number, number]> } {
  const draws: Array<[number, number]> = [];
  return {
    draws,
    decode: vi.fn(async () =>
      ok
        ? {
            width,
            height,
            draw: async (w: number, h: number) => {
              draws.push([w, h]);
              return new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
            },
            close: () => {},
          }
        : null
    ),
  };
}

const file = (name: string, type: string) => new File([new Uint8Array(10)], name, { type });

describe("prepareImageForUpload", () => {
  it("HEIC becomes JPEG (same size when small), named .jpg", async () => {
    const c = codec(3024, 4032);
    const out = await prepareImageForUpload(file("IMG_1.HEIC", "image/heic"), c);
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_1.jpg");
    expect(c.draws).toEqual([[3024, 4032]]);
  });

  it("AVIF and an extension-only HEIF are converted too", async () => {
    expect((await prepareImageForUpload(file("a.avif", "image/avif"), codec(10, 10))).type).toBe("image/jpeg");
    expect((await prepareImageForUpload(file("b.heif", ""), codec(10, 10))).name).toBe("b.jpg");
    expect(needsJpeg({ name: "c.png", type: "image/png" })).toBe(false);
  });

  it("a JPEG at or under 4096 px goes as it is; over it, it's drawn at 4096 on the long side", async () => {
    const small = file("s.jpg", "image/jpeg");
    expect(await prepareImageForUpload(small, codec(4096, 3000))).toBe(small);
    const c = codec(8192, 6144);
    const out = await prepareImageForUpload(file("p.png", "image/png"), c);
    expect(c.draws).toEqual([[4096, 3072]]);
    expect(out.name).toBe("p.jpg");
  });

  it("a GIF and other files are never decoded; an undecodable HEIC goes as it is", async () => {
    const c = codec(9000, 9000);
    const gif = file("g.gif", "image/gif");
    expect(await prepareImageForUpload(gif, c)).toBe(gif);
    const pdf = file("d.pdf", "application/pdf");
    expect(await prepareImageForUpload(pdf, c)).toBe(pdf);
    expect(c.decode).not.toHaveBeenCalled();
    const heic = file("x.heic", "image/heic");
    expect(await prepareImageForUpload(heic, codec(1, 1, false))).toBe(heic);
  });

  it("fitSide and jpegName", () => {
    expect(fitSide(100, 50)).toEqual({ w: 100, h: 50 });
    expect(fitSide(10000, 5000)).toEqual({ w: 4096, h: 2048 });
    expect(jpegName("a.b.HEIC")).toBe("a.b.jpg");
    expect(jpegName("")).toBe("image.jpg");
  });
});
