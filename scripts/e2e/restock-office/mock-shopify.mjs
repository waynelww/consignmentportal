// Mock Shopify Admin GraphQL for the E2E run (TEST DATA ONLY, never real Shopify).
// HTTPS :8443 answers the catalogue's read-only queries; HTTP :8444 is the control port.
import https from 'node:https'
import http from 'node:http'
import { readFileSync } from 'node:fs'
// Self-signed localhost cert and key: made by run.mjs in a temp folder (MOCK_CERT_DIR).
const dir = process.env.MOCK_CERT_DIR.replace(/\/?$/, '/')
const YARN = {1:'Purple Blue',2:'Light Purple Blue',3:'Denim Blue',4:'Sharp Blue',5:'Sea Blue',6:'Aqua Blue',7:'Sky Blue',8:'Tiffany Blue',9:'Grey Blue',10:'Neon Yellow',11:'Classic Green',12:'Deem Blue',13:'Army Green',14:'Deem Green',15:'Desert Green',16:'Charcoal Blue',17:'Light Grey',18:'Grey Black',19:'Dark Coffee',20:'Sand Brown',21:'Teddy Brown',22:'Desert Brown',23:'Pink Orange',24:'Classic Orange',25:'Light Rose',26:'Clean White',27:'Classic Black',28:'Orange Ginger',29:'Classic Maroon',30:'Chocolate',31:'Desert Army',32:'Light Yellow',33:'Mustard Yellow',34:'Grass Green',35:'Pink Ponk',36:'Neon Orange',37:'Cloud Blue',38:'Classic Blue',39:'Pinkish',40:'Lemorange',41:'Melon Melon',42:'Classic Purple',43:'Pinkple',44:'Juicy Orange',45:'Donald Blue',46:'Sharp Tiffany',47:'Sea Green',48:'Beach Blue',49:'Light Purple',50:'Deem Purple',51:'Bright Purple',52:'Blueple',53:'Purple',54:'Pink Clay',55:'Grey Green',56:'Pearl'}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
const PRODUCTS = [
  { id: 'gid://shopify/Product/1', title: 'Ankle (Offline)', letter: 'A', nos: range(1, 56) },
  { id: 'gid://shopify/Product/2', title: 'Half (Offline)', letter: 'H', nos: range(1, 56) },
  { id: 'gid://shopify/Product/3', title: 'Crew (Offline)', letter: 'C', nos: range(1, 56) },
  { id: 'gid://shopify/Product/4', title: 'Kids (Offline)', letter: 'K', nos: range(1, 12) },
  { id: 'gid://shopify/Product/5', title: 'Plain Series - No Show Socks', letter: 'V', nos: [6, 9, 15, 17, 26, 27, 32, 46, 54, 55] },
]
const state = { overrides: {}, fail: false, log: [] }
const qtyOf = (sku) => (sku in state.overrides ? state.overrides[sku] : 20)

const server = https.createServer({ key: readFileSync(dir + 'mock-key.pem'), cert: readFileSync(dir + 'mock-cert.pem') }, (req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    let parsed = {}
    try { parsed = JSON.parse(body) } catch {}
    const query = String(parsed.query ?? '')
    state.log.push({ at: Date.now(), path: req.url, method: req.method, token: req.headers['x-shopify-access-token'], query: query.slice(0, 60), mutation: /\bmutation\b/.test(query) })
    if (state.fail) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('mock failure'); return }
    if (/\bmutation\b/.test(query)) { res.writeHead(400); res.end('{"errors":[{"message":"mock refuses mutations"}]}'); return }
    const out = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data })) }
    if (query.startsWith('query CatalogueProducts')) return out({ products: { nodes: PRODUCTS.map((p) => ({ id: p.id, title: p.title, status: 'ACTIVE' })) } })
    if (query.startsWith('query CatalogueVariants')) {
      const p = PRODUCTS.find((x) => x.id === parsed.variables.id)
      if (!p) return out({ product: null })
      return out({ product: { id: p.id, variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: p.nos.map((n) => {
        const sku = `${p.letter}${n}`
        const yarn = p.letter === 'K' ? `Kids ${n}` : YARN[n]
        // Even numbers have a photo (served by the app itself), odd ones none -> grey tile.
        const media = n % 2 === 0 ? [{ image: { screen: 'http://localhost:3000/xocks-logo.png', pdf: 'http://localhost:3000/xocks-logo.png' } }] : []
        return { sku, title: `${n} ${yarn}`, media: { nodes: media }, inventoryItem: { inventoryLevel: { quantities: [{ name: 'available', quantity: qtyOf(sku) }] } } }
      }) } } })
    }
    res.writeHead(400); res.end('{"errors":[{"message":"unknown query"}]}')
  })
})
server.listen(8443, '127.0.0.1')

http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (req.url === '/set') { const b = JSON.parse(body || '{}'); if ('overrides' in b) state.overrides = b.overrides; if ('fail' in b) state.fail = !!b.fail }
    // /clearlog answers with the log so far, then empties it.
    const log = state.log
    if (req.url === '/clearlog') state.log = []
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ overrides: state.overrides, fail: state.fail, log }))
  })
}).listen(8444, '127.0.0.1')
console.log('mock shopify on https://localhost:8443 (control http://127.0.0.1:8444)')
