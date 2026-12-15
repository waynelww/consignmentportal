// Packing photos on the server: list (signed URLs), add, delete (logged).
// Service client only. The admin routes and the share-link routes both call these;
// the share link can add but never delete.
import { createServiceClient } from '@/lib/supabase/server'
import {
  PHOTO_BUCKET, PHOTO_SIGNED_URL_SECONDS, PHOTO_STAGES, photoCounts, photoPath, sniffImageType, uploadError,
  type PhotoStage, type SniffedType,
} from './pack-photos'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

export interface PhotoView {
  id: string
  stage: PhotoStage
  uploaded_via: 'admin' | 'share'
  created_at: string
  url: string | null
}

const isMissingTable = (msg: string) => /event_pack_photos|does not exist|Could not find the table|schema cache/i.test(msg)

/** Photos of an event, newest last, with short-lived signed URLs. Missing table = none (and no error to the page). */
export async function listPackPhotos(svc: Svc, eventId: string): Promise<{ photos: PhotoView[]; counts: Record<PhotoStage, number>; available: boolean }> {
  const { data, error } = await svc.from('event_pack_photos')
    .select('id, stage, path, uploaded_via, created_at')
    .eq('event_id', eventId)
    .order('created_at', { ascending: true })
  if (error) {
    if (isMissingTable(error.message)) return { photos: [], counts: { out: 0, back: 0 }, available: false }
    throw new Error(error.message)
  }
  const rows = (data ?? []) as { id: string; stage: PhotoStage; path: string; uploaded_via: 'admin' | 'share'; created_at: string }[]
  const paths = rows.map((r) => r.path)
  const urls = new Map<string, string>()
  if (paths.length) {
    const { data: signed, error: sErr } = await svc.storage.from(PHOTO_BUCKET).createSignedUrls(paths, PHOTO_SIGNED_URL_SECONDS)
    if (sErr) throw new Error(sErr.message)
    for (const s of signed ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl)
  }
  const photos = rows.map((r) => ({ id: r.id, stage: r.stage, uploaded_via: r.uploaded_via, created_at: r.created_at, url: urls.get(r.path) ?? null }))
  return { photos, counts: photoCounts(photos), available: true }
}

/** Counts only, for the progress lines. Any failure shows zero rather than breaking the layout page. */
export async function packPhotoCounts(svc: Svc, eventId: string): Promise<Record<PhotoStage, number>> {
  const { data, error } = await svc.from('event_pack_photos').select('stage').eq('event_id', eventId)
  if (error) return { out: 0, back: 0 }
  return photoCounts((data ?? []) as { stage: string }[])
}

export type AddResult = { ok: true; id: string } | { ok: false; status: number; error: string }

/** Store one photo. The type comes from the bytes. Refused when the stage already has 10. */
export async function addPackPhoto(svc: Svc, args: {
  eventId: string; stage: PhotoStage; bytes: Uint8Array; uploadedBy: string | null; via: 'admin' | 'share'
}): Promise<AddResult> {
  if (!PHOTO_STAGES.includes(args.stage)) return { ok: false, status: 400, error: 'Stage must be out or back' }
  const sniffed: SniffedType | null = sniffImageType(args.bytes)
  const { count, error: cErr } = await svc.from('event_pack_photos')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', args.eventId).eq('stage', args.stage)
  if (cErr) return isMissingTable(cErr.message)
    ? { ok: false, status: 503, error: 'Photos are not switched on yet (migration pending)' }
    : { ok: false, status: 500, error: cErr.message }
  const refusal = uploadError({ sizeBytes: args.bytes.byteLength, countInStage: count ?? 0, sniffed })
  if (refusal) return { ok: false, status: refusal.includes('over 5 MB') ? 413 : 400, error: refusal }

  const id = crypto.randomUUID()
  const path = photoPath(args.eventId, args.stage, id, sniffed!)
  const { error: upErr } = await svc.storage.from(PHOTO_BUCKET).upload(path, args.bytes, { contentType: sniffed!, upsert: false })
  if (upErr) return { ok: false, status: 500, error: `Upload failed: ${upErr.message}` }

  const { error: insErr } = await svc.from('event_pack_photos').insert({
    id, event_id: args.eventId, stage: args.stage, path, uploaded_by: args.uploadedBy, uploaded_via: args.via,
  })
  if (insErr) {
    await svc.storage.from(PHOTO_BUCKET).remove([path])
    return { ok: false, status: 500, error: insErr.message }
  }
  return { ok: true, id }
}

export type DeleteResult = { ok: true } | { ok: false; status: number; error: string }

/** Admin delete: the file and the row go, and a log row keeps who, when and why. */
export async function deletePackPhoto(svc: Svc, args: { eventId: string; photoId: string; actorId: string; reason: string | null }): Promise<DeleteResult> {
  const { data: row, error } = await svc.from('event_pack_photos')
    .select('id, stage, path').eq('id', args.photoId).eq('event_id', args.eventId).maybeSingle()
  if (error) return { ok: false, status: 500, error: error.message }
  if (!row) return { ok: false, status: 404, error: 'Photo not found' }

  const { error: logErr } = await svc.from('event_pack_photo_log').insert({
    event_id: args.eventId, photo_id: row.id, stage: row.stage, path: row.path, action: 'deleted', actor_id: args.actorId, reason: args.reason,
  })
  if (logErr) return { ok: false, status: 500, error: `Not deleted: log failed (${logErr.message})` }
  const { error: rmErr } = await svc.storage.from(PHOTO_BUCKET).remove([row.path])
  if (rmErr) return { ok: false, status: 500, error: `Not deleted: ${rmErr.message}` }
  const { error: delErr } = await svc.from('event_pack_photos').delete().eq('id', row.id)
  if (delErr) return { ok: false, status: 500, error: delErr.message }
  return { ok: true }
}
