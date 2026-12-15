'use client'

// Browser-side photo shrink for packing photos: longest edge about 1600 px,
// JPEG. HEIC from iPhones is decoded by Safari (createImageBitmap / <img>) and
// re-encoded as JPEG. Browsers that cannot decode a file throw a clear error.
export async function compressPhoto(file: File, maxEdge = 1600, quality = 0.85): Promise<Blob> {
  const bitmap = await decode(file)
  const width = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width
  const height = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not prepare the photo')
  ctx.fillStyle = '#ffffff' // PNG transparency becomes white, not black
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, w, h)
  if ('close' in bitmap && typeof (bitmap as ImageBitmap).close === 'function') (bitmap as ImageBitmap).close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
  if (!blob) throw new Error('Could not shrink the photo')
  return blob
}

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file)
  } catch {
    // Fall back to an <img> element (Safari can show HEIC this way).
    const url = URL.createObjectURL(file)
    try {
      const img = new Image()
      img.decoding = 'async'
      img.src = url
      await img.decode()
      return img
    } catch {
      throw new Error('This photo could not be read. Try a JPG or PNG.')
    } finally {
      // The image is drawn before this object URL is needed again; revoke after drawing in compressPhoto
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }
  }
}
