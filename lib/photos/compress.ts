// Browser-only: turn a camera photo into a small JPEG data URL, so it fits in a
// JSON request (Vercel's 4.5 MB body cap) and in the CM offline queue (IndexedDB).
// Longest side 1280 px, quality stepped down until it is under the target size.
// Never import this from server code.

export const PHOTO_MAX_SIDE = 1280
/** Target size of the compressed JPEG in bytes (the server refuses over PHOTO_MAX_BYTES). */
export const PHOTO_TARGET_BYTES = 600 * 1024

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That photo could not be read. Take it again.')) }
    img.src = url
  })
}

/** Approximate decoded size of a base64 data URL. */
export function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  return Math.floor((b64.length * 3) / 4)
}

/** Compress a photo from the camera input. Throws a readable message on failure. */
export async function compressPhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Take a photo (images only).')
  const img = await loadImage(file)
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This phone could not process the photo.')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  let out = ''
  for (const q of [0.72, 0.6, 0.48, 0.36]) {
    out = canvas.toDataURL('image/jpeg', q)
    if (dataUrlBytes(out) <= PHOTO_TARGET_BYTES) return out
  }
  return out
}

/**
 * Resize any image Blob to a JPEG data URL with the longest side at most `maxSide`,
 * stepping quality down until it is under `targetBytes`. Used for catalogue photos
 * (screen copy and small PDF copy). Browser only.
 */
export async function compressImage(file: Blob, maxSide: number, targetBytes: number): Promise<string> {
  const img = await loadImage(file)
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This device could not process the photo.')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  let out = ''
  for (const q of [0.82, 0.72, 0.6, 0.48]) {
    out = canvas.toDataURL('image/jpeg', q)
    if (dataUrlBytes(out) <= targetBytes) return out
  }
  return out
}
