// Copies the Central Market guide pictures from docs/guides/cm/screens (the committed source)
// to public/guides/cm/screens, where the till loads them. Runs before every build (prebuild).
// public/guides/cm is git-ignored, so each picture is committed once.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = join(root, 'docs', 'guides', 'cm', 'screens')
const dest = join(root, 'public', 'guides', 'cm', 'screens')

rmSync(dest, { recursive: true, force: true })
if (!existsSync(src)) {
  console.log('[guides] no screenshots yet (docs/guides/cm/screens missing); nothing copied')
} else {
  mkdirSync(dirname(dest), { recursive: true })
  cpSync(src, dest, { recursive: true })
  console.log(`[guides] copied screenshots to public/guides/cm/screens`)
}
