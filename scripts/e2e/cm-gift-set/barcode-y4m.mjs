// A fake camera feed for the E2E scan test: an EAN-13 barcode drawn into a Y4M file that Chromium
// plays as the camera (--use-file-for-fake-video-capture). No barcode writer ships with the app, so
// EAN-13 is encoded here from its public tables.
import { writeFileSync } from 'node:fs'

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111']
const R = L.map((c) => [...c].map((b) => (b === '1' ? '0' : '1')).join(''))
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

/** The check digit for 12 digits. */
export function ean13Check(d12) {
  const s = [...d12].reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0)
  return String((10 - (s % 10)) % 10)
}

/** 95 modules ('1' = bar) for a 13-digit EAN. */
export function ean13Modules(code) {
  if (!/^\d{13}$/.test(code) || ean13Check(code.slice(0, 12)) !== code[12]) throw new Error(`not a valid EAN-13: ${code}`)
  const p = PARITY[Number(code[0])]
  let m = '101'
  for (let i = 0; i < 6; i++) m += (p[i] === 'L' ? L : G)[Number(code[1 + i])]
  m += '01010'
  for (let i = 0; i < 6; i++) m += R[Number(code[7 + i])]
  return m + '101'
}

/** Grey-scale pixels (W×H, 0 = black) with the barcode in the middle. */
export function barcodeLuma(code, W = 640, H = 480, module = 5) {
  const m = ean13Modules(code)
  const y = new Uint8Array(W * H).fill(255)
  const x0 = Math.floor((W - m.length * module) / 2), top = Math.floor(H * 0.3), bottom = Math.floor(H * 0.7)
  for (let r = top; r < bottom; r++) for (let i = 0; i < m.length; i++) if (m[i] === '1') y.fill(0, r * W + x0 + i * module, r * W + x0 + (i + 1) * module)
  return y
}

export function writeY4m(file, code, W = 640, H = 480, frames = 5) {
  const y = barcodeLuma(code, W, H)
  const uv = new Uint8Array((W / 2) * (H / 2)).fill(128)
  const parts = [Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)]
  for (let f = 0; f < frames; f++) parts.push(Buffer.from('FRAME\n'), Buffer.from(y), Buffer.from(uv), Buffer.from(uv))
  writeFileSync(file, Buffer.concat(parts))
}
