// Agent and group pictures made only as large as they are ever drawn, once,
// before they are kept (agentPictures.ts). A server may send a picture at
// any size; drawn full size in a 50px row, every paint decodes and resamples
// all of it, and WebKit decodes it again each time it drops its decoded
// images under memory pressure (a list that hitches after a while).
//
// The cap is 3x the largest size an agent or group picture is drawn at
// (the Change icon sheet's 96px preview; rows are 50, pins 74), on the
// picture's SHORT side: avatars fill their square (cover), so the short side
// is the one that meets the edge. Never larger than the original; same
// aspect. PNG stays PNG (it may see through), JPEG stays JPEG, WebP stays
// WebP where the WebView can write it (else PNG). A GIF (it may move) and an
// SVG (no pixels to shrink) are kept as they are. Any failure keeps the
// original.

/** The largest size (CSS px) an agent or group picture is drawn at: the
 *  Change icon sheet's preview (AgentIconSheet.tsx). */
export const PICTURE_SHOWN_MAX_PX = 96;
/** Kept pictures are at most this on their short side (3x screens). */
export const PICTURE_STORE_PX = PICTURE_SHOWN_MAX_PX * 3;
/** JPEG and WebP quality. */
export const PICTURE_QUALITY = 0.9;

/** The size to draw `w` x `h` at so its short side is at most `cap`, or
 *  null when it already is (never larger). */
export function shrunkSize(w: number, h: number, cap = PICTURE_STORE_PX): { w: number; h: number } | null {
  if (!(w > 0) || !(h > 0)) return null;
  const short = Math.min(w, h);
  if (short <= cap) return null;
  const scale = cap / short;
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** What a picture is written back as, or null to keep it as it is. */
export function shrunkType(dataUrl: string): { type: string; quality?: number } | null {
  const m = /^data:(image\/[a-z0-9.+-]+)/i.exec(dataUrl);
  if (!m) return null;
  const type = m[1].toLowerCase();
  if (type === "image/gif" || type.startsWith("image/svg")) return null;
  if (type === "image/jpeg" || type === "image/jpg") return { type: "image/jpeg", quality: PICTURE_QUALITY };
  if (type === "image/webp") return { type: "image/webp", quality: PICTURE_QUALITY };
  // PNG and anything else that may see through.
  return { type: "image/png" };
}

/** What decodes and redraws a picture (the WebView's; tests pass their own). */
export interface PictureCodec {
  /** The picture's size and a way to draw it smaller, or null when it can't
   *  be decoded here. */
  decode(dataUrl: string): Promise<{
    width: number;
    height: number;
    draw: (w: number, h: number, type: string, quality?: number) => Promise<string | null>;
    close: () => void;
  } | null>;
}

function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { canvas, ctx };
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/** The WebView's codec: createImageBitmap (off the main thread), canvases
 *  that halve the size until the last step is under 2x (each step a high
 *  quality resample, so a large picture doesn't alias), `toBlob`. Null
 *  where there is no createImageBitmap (old engines, tests). */
export const webPictureCodec: PictureCodec = {
  async decode(dataUrl) {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined" || typeof fetch !== "function") return null;
    let bmp: ImageBitmap;
    try {
      const blob = await (await fetch(dataUrl)).blob();
      bmp = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
    } catch {
      return null;
    }
    return {
      width: bmp.width,
      height: bmp.height,
      async draw(w, h, type, quality) {
        const used: HTMLCanvasElement[] = [];
        try {
          let src: CanvasImageSource = bmp;
          let sw = bmp.width;
          let sh = bmp.height;
          while (sw / 2 >= w * 2 && sh / 2 >= h * 2) {
            sw = Math.round(sw / 2);
            sh = Math.round(sh / 2);
            const step = canvasOf(sw, sh);
            if (!step) return null;
            used.push(step.canvas);
            step.ctx.drawImage(src, 0, 0, sw, sh);
            src = step.canvas;
          }
          const out = canvasOf(w, h);
          if (!out) return null;
          used.push(out.canvas);
          out.ctx.drawImage(src, 0, 0, w, h);
          const blob = await new Promise<Blob | null>((resolve) => out.canvas.toBlob(resolve, type, quality));
          return blob && blob.size ? await blobToDataUrl(blob) : null;
        } catch {
          return null;
        } finally {
          // Let WebKit have the canvases' memory back now.
          for (const c of used) {
            c.width = 0;
            c.height = 0;
          }
        }
      },
      close: () => bmp.close(),
    };
  },
};

/** `dataUrl` at most PICTURE_STORE_PX on its short side: the same string
 *  when it already is, or is a GIF or SVG, or the smaller copy came out no
 *  smaller in bytes; null when it can't be decoded or drawn here (try again
 *  some other time). Never throws. */
export async function shrinkPicture(dataUrl: string, codec: PictureCodec = webPictureCodec): Promise<string | null> {
  const out = shrunkType(dataUrl);
  if (!out) return dataUrl;
  let img: Awaited<ReturnType<PictureCodec["decode"]>> = null;
  try {
    img = await codec.decode(dataUrl);
  } catch {
    img = null;
  }
  if (!img) return null;
  try {
    const size = shrunkSize(img.width, img.height);
    if (!size) return dataUrl;
    const drawn = await img.draw(size.w, size.h, out.type, out.quality);
    if (!drawn || !drawn.startsWith("data:image/")) return null;
    return drawn.length < dataUrl.length ? drawn : dataUrl;
  } catch {
    return null;
  } finally {
    try {
      img.close();
    } catch {
      /* already closed */
    }
  }
}
