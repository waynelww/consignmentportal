// Unit test for the share page's stage keys (lib/layout/pack.ts). buildPublicView
// returns packStageKeys() as stage_keys, and ShareChecklist falls back to the same
// list when a response has none. Without it the share page crashed on stageKeys[0].
// Run: npx tsx scripts/test-layout-public-view.ts
import assert from 'node:assert/strict'
import { PACK_STAGES, packStageKeys, stageKeysOrDefault, type PackStage } from '../lib/layout/pack'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (e) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${e instanceof Error ? e.message : String(e)}`)
  }
}

const ALL_THREE: PackStage[] = ['packed_office', 'set_up_booth', 'packed_back']

test('packStageKeys: all 3 stages, in order (what the share view sends)', () => {
  assert.deepEqual(packStageKeys(), ALL_THREE)
})

test('packStageKeys: matches the PACK_STAGES list it is built from', () => {
  assert.equal(packStageKeys().length, 3)
  assert.deepEqual(packStageKeys(), [...PACK_STAGES])
})

test('packStageKeys: returns a fresh array (callers cannot change the shared list)', () => {
  const a = packStageKeys()
  a.push('packed_office')
  assert.deepEqual(packStageKeys(), ALL_THREE)
})

test('stageKeysOrDefault: missing stage_keys (older response) gives all 3 stages', () => {
  assert.deepEqual(stageKeysOrDefault(undefined), ALL_THREE)
  assert.deepEqual(stageKeysOrDefault(null), ALL_THREE)
})

test('stageKeysOrDefault: empty list gives all 3 stages (first button is never missing)', () => {
  assert.deepEqual(stageKeysOrDefault([]), ALL_THREE)
})

test('stageKeysOrDefault: a given list is kept as sent', () => {
  assert.deepEqual(stageKeysOrDefault(['set_up_booth', 'packed_back']), ['set_up_booth', 'packed_back'])
})

test('stageKeysOrDefault: first key is always defined, so stageKeys[0] cannot throw', () => {
  for (const input of [undefined, null, [], ALL_THREE]) {
    const keys = stageKeysOrDefault(input as PackStage[] | null | undefined)
    assert.ok(keys[0] !== undefined, `first key undefined for ${JSON.stringify(input)}`)
  }
})

console.log(failures === 0 ? '\nAll layout public view tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
