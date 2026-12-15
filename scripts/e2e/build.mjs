// Bundles the component harness for the Playwright checks. Output: scripts/e2e/.build (gitignored).
// Run: node scripts/e2e/build.mjs
import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const out = path.join(here, '.build')
mkdirSync(out, { recursive: true })

await build({
  entryPoints: [path.join(here, 'harness/main.tsx')],
  bundle: true,
  outfile: path.join(out, 'harness.js'),
  format: 'iife',
  jsx: 'automatic',
  target: 'es2020',
  define: { 'process.env.NODE_ENV': '"production"' },
  tsconfig: path.join(root, 'tsconfig.json'),
  logLevel: 'warning',
})

// Tailwind styles from the app's own sources, so layout checks (390 px overflow) use the real classes.
const css = await postcss([tailwind({ base: root })]).process(
  `@import "tailwindcss";\n@source "${path.join(root, 'components')}";\n@source "${path.join(root, 'app')}";\n`,
  { from: path.join(root, 'app/globals.css') },
)
writeFileSync(path.join(out, 'harness.css'), css.css)
console.log('built', path.join(out, 'harness.js'), 'and harness.css')
