// A picture made ready to send to a DM or channel, on the device, by the
// share sheet's rule (K2Share/ShareItems.swift `prepareImage`): HEIC, HEIF
// and AVIF (no server thumbnail for them) and any image over 4096 px on its
// long side are redrawn as JPEG at quality 0.85, at most 4096 px. JPEG,
// PNG, GIF and WebP at or under 4096 px go as they are (a GIF is never
// redrawn: it may move). When the picture can't be decoded here, the file
// goes as it is (the server shows it as a file).

export const MAX_IMAGE_SIDE = 4096;
export const JPEG_QUALITY = 0.85;

/** Types always redrawn as JPEG. */
const CONVERT_TYPES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/avif"]);
const CONVERT_EXTS = /\.(heic|heif|avif)$/i;
/** Types kept as they are when small enough (the size is checked). */
const KEEP_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

function typeOf(file: Pick<File, "type">): string {
  return (file.type || "").toLowerCase().split(";")[0].trim();
}

/** Must this file be redrawn whatever its size (HEIC, HEIF, AVIF)? */
export function needsJpeg(file: Pick<File, "type" | "name">): boolean {
  return CONVERT_TYPES.has(typeOf(file)) || CONVERT_EXTS.test(file.name || "");
}

/** Might this file be redrawn (a type that's checked for its size)? */
export function mayRedraw(file: Pick<File, "type" | "name">): boolean {
  return needsJpeg(file) || KEEP_TYPES.has(typeOf(file));
}

/** The drawn size: within `max` on the long side, never larger. */
export function fitSide(w: number, h: number, max = MAX_IMAGE_SIDE): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const scale = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** `photo.HEIC` → `photo.jpg`. */
export function jpegName(name: string): string {
  const base = (name || "").replace(/\.[A-Za-z0-9]{1,5}$/, "") || "image";
  return `${base}.jpg`;
}

/** What draws and encodes a picture (the WebView's; tests pass their own). */
export interface ImageCodec {
  /** The picture's size and a way to draw it, or null when it can't be
   *  decoded here. */
  decode(file: Blob): Promise<{ width: number; height: number; draw: (w: number, h: number) => Promise<Blob | null>; close: () => void } | null>;
}

/** The WebView's codec: createImageBitmap (orientation from the file), a
 *  canvas, `toBlob("image/jpeg", 0.85)`. */
export const webImageCodec: ImageCodec = {
  async decode(file) {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    } catch {
      return null;
    }
    return {
      width: bmp.width,
      height: bmp.height,
      draw: (w, h) =>
        new Promise<Blob | null>((resolve) => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) return resolve(null);
            ctx.drawImage(bmp, 0, 0, w, h);
            canvas.toBlob((b) => {
              canvas.width = 0;
              canvas.height = 0;
              resolve(b);
            }, "image/jpeg", JPEG_QUALITY);
          } catch {
            resolve(null);
          }
        }),
      close: () => bmp.close(),
    };
  },
};

/** The file to upload: redrawn as JPEG when the rule says so, else the
 *  same file. Never throws. */
export async function prepareImageForUpload(file: File, codec: ImageCodec = webImageCodec): Promise<File> {
  if (!mayRedraw(file)) return file;
  const must = needsJpeg(file);
  let img: Awaited<ReturnType<ImageCodec["decode"]>> = null;
  try {
    img = await codec.decode(file);
  } catch {
    img = null;
  }
  if (!img) return file;
  try {
    if (!must && Math.max(img.width, img.height) <= MAX_IMAGE_SIDE) return file;
    const { w, h } = fitSide(img.width, img.height);
    if (!w || !h) return file;
    const blob = await img.draw(w, h);
    if (!blob || !blob.size) return file;
    return new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    try {
      img.close();
    } catch {
      /* already closed */
    }
  }
}
