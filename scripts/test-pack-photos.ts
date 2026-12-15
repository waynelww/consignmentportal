// Packing photo rules. Run: npx tsx scripts/test-pack-photos.ts
import assert from 'node:assert/strict'
import { sniffImageType, photoPath, photoCounts, photoCountLine, uploadError, PHOTO_MAX_PER_STAGE, PHOTO_MAX_BYTES } from '../lib/layout/pack-photos'

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
assert.equal(sniffImageType(jpeg), 'image/jpeg')
assert.equal(sniffImageType(png), 'image/png')
assert.equal(sniffImageType(webp), 'image/webp')
// A file with an image name but text bytes is refused, whatever the browser says.
assert.equal(sniffImageType(new TextEncoder().encode('<script>alert(1)</script>')), null)
assert.equal(sniffImageType(new Uint8Array([0xff, 0xd8])), null)

assert.equal(photoPath('e1', 'out', 'p9', 'image/png'), 'e1/out/p9.png')
assert.equal(photoPath('e1', 'back', 'p9', 'image/jpeg'), 'e1/back/p9.jpg')

const rows = [{ stage: 'out' }, { stage: 'out' }, { stage: 'out' }, { stage: 'back' }, { stage: 'bogus' }]
assert.deepEqual(photoCounts(rows), { out: 3, back: 1 })
assert.equal(photoCountLine({ out: 3, back: 0 }), 'Photos: 3 out · 0 back')

assert.equal(uploadError({ sizeBytes: 1000, countInStage: 0, sniffed: 'image/jpeg' }), null)
assert.match(uploadError({ sizeBytes: 1000, countInStage: 0, sniffed: null }) ?? '', /JPG, PNG or WebP/)
assert.match(uploadError({ sizeBytes: PHOTO_MAX_BYTES + 1, countInStage: 0, sniffed: 'image/jpeg' }) ?? '', /5 MB/)
assert.match(uploadError({ sizeBytes: 1000, countInStage: PHOTO_MAX_PER_STAGE, sniffed: 'image/jpeg' }) ?? '', /10 photos/)
assert.equal(PHOTO_MAX_PER_STAGE, 10)

console.log('✓ packing photo rule tests passed')
