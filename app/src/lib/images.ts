// Reads an image File into bytes + dimensions, downscaling when needed so it
// fits under the server's size limit (screenshots are often multi-MB PNGs).

export interface PreparedImage {
  bytes: ArrayBuffer;
  mime: string;
  width: number;
  height: number;
  name: string;
}

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_EDGE = 2048; // downscale target for the long edge

function loadBitmap(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file);
}

async function encodeCanvas(
  bitmap: ImageBitmap,
  scale: number,
  mime: string,
  quality: number,
): Promise<Blob> {
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("encode failed"))),
      mime,
      quality,
    );
  });
}

/**
 * Returns bytes ready to (encrypt and) upload. Small images pass through
 * untouched; oversized ones are re-encoded to JPEG, shrinking the long edge
 * and dropping quality until they fit or we give up.
 */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const original = await file.arrayBuffer();
  if (original.byteLength <= MAX_BYTES && file.type !== "image/bmp") {
    const bmp = await loadBitmap(file);
    const dims = { width: bmp.width, height: bmp.height };
    bmp.close();
    return { bytes: original, mime: file.type, width: dims.width, height: dims.height, name: file.name };
  }

  const bitmap = await loadBitmap(file);
  const longEdge = Math.max(bitmap.width, bitmap.height);
  let scale = Math.min(1, MAX_EDGE / longEdge);
  let quality = 0.85;

  for (let attempt = 0; attempt < 6; attempt++) {
    const blob = await encodeCanvas(bitmap, scale, "image/jpeg", quality);
    if (blob.size <= MAX_BYTES || attempt === 5) {
      const bytes = await blob.arrayBuffer();
      const w = Math.round(bitmap.width * scale);
      const h = Math.round(bitmap.height * scale);
      bitmap.close();
      if (bytes.byteLength > MAX_BYTES) {
        throw new Error("image is too large even after compression");
      }
      const base = file.name.replace(/\.[^.]+$/, "");
      return { bytes, mime: "image/jpeg", width: w, height: h, name: `${base}.jpg` };
    }
    // Shrink further: alternate between lowering quality and scale.
    if (quality > 0.5) quality -= 0.15;
    else scale *= 0.8;
  }
  throw new Error("unreachable");
}
