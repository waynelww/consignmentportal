// Server-only: check a photo sent as a data URL and store it in a PRIVATE bucket.
// Images only (JPEG / PNG / WEBP, checked by the file's own bytes, not its label),
// capped at PHOTO_MAX_BYTES. Admins view photos only through short-lived signed URLs.
import type { SupabaseClient } from '@supabase/supabase-js'

export const PHOTO_MAX_BYTES = 1_500_000
export const SIGNED_URL_SECONDS = 10 * 60

type Kind = { mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: 'jpg' | 'png' | 'webp' }

function sniff(buf: Uint8Array): Kind | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: 'image/png', ext: 'png' }
  if (buf.length > 12 && String.fromCharCode(...buf.slice(0, 4)) === 'RIFF' && String.fromCharCode(...buf.slice(8, 12)) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' }
  }
  return null
}

/** Decode and check a data URL. Pure (no storage). */
export function decodePhoto(dataUrl: string): { ok: true; bytes: Uint8Array; kind: Kind } | { ok: false; error: string } {
  const m = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl)
  if (!m) return { ok: false, error: 'The photo is missing or not an image. Take the photo again.' }
  const bytes = new Uint8Array(Buffer.from(m[1], 'base64'))
  if (bytes.length === 0) return { ok: false, error: 'The photo is empty. Take the photo again.' }
  if (bytes.length > PHOTO_MAX_BYTES) return { ok: false, error: 'The photo is too large. Take the photo again.' }
  const kind = sniff(bytes)
  if (!kind) return { ok: false, error: 'The photo is not a JPEG, PNG or WEBP image. Take the photo again.' }
  return { ok: true, bytes, kind }
}

/**
 * Store the photo at `${pathNoExt}.<ext>`. upsert: a retried request (same client_id)
 * overwrites its own photo rather than making a second one. Returns the stored path.
 */
export async function storePhoto(
  db: SupabaseClient, bucket: string, pathNoExt: string, dataUrl: string,
): Promise<{ ok: true; path: string } | { ok: false; status: number; error: string }> {
  const d = decodePhoto(dataUrl)
  if (!d.ok) return { ok: false, status: 400, error: d.error }
  const path = `${pathNoExt}.${d.kind.ext}`
  const { error } = await db.storage.from(bucket).upload(path, d.bytes, { contentType: d.kind.mime, upsert: true })
  if (error) return { ok: false, status: 503, error: 'The photo could not be saved. Try again.' }
  return { ok: true, path }
}

/** Remove photos (best effort; a failure is only logged). */
export async function removePhotos(db: SupabaseClient, bucket: string, paths: string[]): Promise<void> {
  const list = paths.filter(Boolean)
  for (let i = 0; i < list.length; i += 100) {
    const { error } = await db.storage.from(bucket).remove(list.slice(i, i + 100))
    if (error) console.error(`[photos] remove from ${bucket} failed: ${error.message}`)
  }
}

/** Short-lived signed URLs for admin viewing. Missing files map to null. */
export async function signedPhotoUrls(db: SupabaseClient, bucket: string, paths: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const unique = [...new Set(paths.filter(Boolean))]
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100)
    const { data } = await db.storage.from(bucket).createSignedUrls(chunk, SIGNED_URL_SECONDS)
    for (const row of data ?? []) if (row.path) out.set(row.path, row.signedUrl ?? null)
  }
  for (const p of unique) if (!out.has(p)) out.set(p, null)
  return out
}
