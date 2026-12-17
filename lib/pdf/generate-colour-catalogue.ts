// Colour Catalogue PDF (A4, 4-column photo grid), the same layout as the screen:
// title, "Available colours as of …", centred underlined section headings,
// Regular colours then Flush colours (tinted, "Flush" tag, note) per section.
// Admin PDF: "A09 · 6 pairs" captions, red at 3 pairs or fewer. Store PDF: code only.
// Generated on every download from a fresh Shopify read; nothing is stored.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import { sanitizePdfText } from './text'
import { adminCaption, formatReadAt, type Catalogue } from '@/lib/catalogue/build'
import { CATALOGUE_TITLE } from '@/lib/catalogue/config'

const W = 595.28
const H = 841.89
const M = 36
const CW = W - M * 2
const COLS = 4
const GAP = 10
const TILE = (CW - GAP * (COLS - 1)) / COLS
const CAPTION_H = 16
const ROW_H = TILE + CAPTION_H + GAP
const FLUSH_PAD = 8

const BLACK = rgb(0, 0, 0)
const GREY = rgb(0.4, 0.4, 0.4)
const BORDER = rgb(0.82, 0.82, 0.82)
const TILE_GREY = rgb(0.9, 0.9, 0.9)
const RED = rgb(0.8, 0.1, 0.1)
const FLUSH_BG = rgb(1, 0.95, 0.85)
const FLUSH_TAG = rgb(0.72, 0.4, 0.02)
const WHITE = rgb(1, 1, 1)

export interface CataloguePdfLayout {
  pages: number
  tiles: { page: number; sku: string; caption: string; flush: boolean; red: boolean; photo: boolean }[]
  texts: { page: number; text: string }[]
}

function sniff(bytes: Uint8Array): 'jpg' | 'png' | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  return null
}

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (font.widthOfTextAtSize(next, size) <= maxW || !line) line = next
    else { lines.push(line); line = w }
  }
  if (line) lines.push(line)
  return lines
}

export async function generateColourCataloguePdf(
  catalogue: Catalogue,
  images: Map<string, Uint8Array | null>,
): Promise<{ bytes: Uint8Array; layout: CataloguePdfLayout }> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(CATALOGUE_TITLE)
  pdf.setProducer('XCMS')
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique)
  const layout: CataloguePdfLayout = { pages: 0, tiles: [], texts: [] }

  const embedded = new Map<string, PDFImage | null>()
  async function imageFor(sku: string): Promise<PDFImage | null> {
    if (embedded.has(sku)) return embedded.get(sku)!
    const bytes = images.get(sku) ?? null
    let img: PDFImage | null = null
    if (bytes) {
      const kind = sniff(bytes)
      try {
        if (kind === 'jpg') img = await pdf.embedJpg(bytes)
        else if (kind === 'png') img = await pdf.embedPng(bytes)
      } catch { img = null }
    }
    embedded.set(sku, img)
    return img
  }

  let page: PDFPage = pdf.addPage([W, H])
  let pageNo = 1
  let y = H - M

  const text = (t: string, x: number, yy: number, f: PDFFont, size: number, color = BLACK) => {
    const s = sanitizePdfText(t)
    page.drawText(s, { x, y: yy, size, font: f, color })
    layout.texts.push({ page: pageNo, text: s })
  }
  const centred = (t: string, yy: number, f: PDFFont, size: number, color = BLACK, x0 = M, w = CW) => {
    const s = sanitizePdfText(t)
    const tw = f.widthOfTextAtSize(s, size)
    text(s, x0 + (w - tw) / 2, yy, f, size, color)
    return tw
  }
  const newPage = () => {
    page = pdf.addPage([W, H])
    pageNo++
    y = H - M
  }
  const ensure = (needed: number) => { if (y - needed < M + 14) newPage() }

  // Title block
  centred(CATALOGUE_TITLE, y - 22, bold, 22)
  y -= 40
  centred(`Available colours as of ${formatReadAt(catalogue.readAt)}`, y, font, 11, GREY)
  y -= 24

  const isAdmin = catalogue.view === 'admin'
  if (catalogue.sections.length === 0) {
    centred('Nothing in stock', y - 20, font, 12, GREY)
  }

  for (const section of catalogue.sections) {
    const firstBlock = section.blocks[0]
    const blockHead = firstBlock?.heading ? (firstBlock.note ? 46 : 26) : 0
    ensure(32 + blockHead + ROW_H)
    // Section heading: centred, underlined
    y -= 22
    const hw = centred(section.title, y, bold, 16)
    page.drawLine({ start: { x: M + (CW - hw) / 2, y: y - 3 }, end: { x: M + (CW + hw) / 2, y: y - 3 }, thickness: 1, color: BLACK })
    y -= 14

    const allEmpty = section.blocks.every((b) => b.tiles.length === 0)
    if (allEmpty) {
      y -= 14
      centred('Nothing in stock', y, font, 11, GREY)
      y -= 10
      continue
    }

    for (const block of section.blocks) {
      const flush = block.kind === 'flush'
      const noteLines = block.note ? wrap(block.note, italic, 9, CW - FLUSH_PAD * 2) : []
      const headH = block.heading ? 26 + noteLines.length * 12 : 0
      ensure(headH + ROW_H + (flush ? FLUSH_PAD * 2 : 0))
      if (flush) {
        // Tinted panel behind the heading (rows add their own strip below).
        page.drawRectangle({ x: M - FLUSH_PAD, y: y - headH - FLUSH_PAD, width: CW + FLUSH_PAD * 2, height: headH + FLUSH_PAD, color: FLUSH_BG })
        y -= FLUSH_PAD
      }
      if (block.heading) {
        y -= 16
        text(block.heading, M, y, bold, 12, flush ? FLUSH_TAG : BLACK)
        y -= 6
        for (const l of noteLines) { y -= 12; text(l, M, y + 4, italic, 9, GREY) }
        y -= 4
      }
      if (block.tiles.length === 0) {
        ensure(24)
        y -= 16
        text('Nothing in stock', M, y, font, 10, GREY)
        y -= 8
        continue
      }
      for (let r = 0; r * COLS < block.tiles.length; r++) {
        if (y - ROW_H < M + 14) {
          newPage()
          if (flush) y -= FLUSH_PAD
        }
        if (flush) {
          const last = (r + 1) * COLS >= block.tiles.length
          page.drawRectangle({ x: M - FLUSH_PAD, y: y - ROW_H - (last ? FLUSH_PAD - GAP : 0), width: CW + FLUSH_PAD * 2, height: ROW_H + (last ? FLUSH_PAD - GAP : 0), color: FLUSH_BG })
        }
        const top = y - 4
        const row = block.tiles.slice(r * COLS, r * COLS + COLS)
        for (let c = 0; c < row.length; c++) {
          const t = row[c]
          const x = M + c * (TILE + GAP)
          const img = await imageFor(t.sku)
          page.drawRectangle({ x, y: top - TILE, width: TILE, height: TILE, color: img ? WHITE : TILE_GREY })
          if (img) {
            const s = Math.min((TILE - 2) / img.width, (TILE - 2) / img.height)
            const iw = img.width * s
            const ih = img.height * s
            page.drawImage(img, { x: x + (TILE - iw) / 2, y: top - TILE + (TILE - ih) / 2, width: iw, height: ih })
          } else {
            const lines = wrap(t.name, font, 10, TILE - 12).slice(0, 3)
            const startY = top - TILE / 2 + (lines.length - 1) * 6 - 3
            lines.forEach((l, i) => centred(l, startY - i * 12, font, 10, GREY, x, TILE))
          }
          page.drawRectangle({ x, y: top - TILE, width: TILE, height: TILE, borderColor: BORDER, borderWidth: 0.8 })
          if (flush) {
            const tw = bold.widthOfTextAtSize('FLUSH', 7)
            page.drawRectangle({ x: x + 4, y: top - 15, width: tw + 8, height: 11, color: FLUSH_TAG })
            page.drawText('FLUSH', { x: x + 8, y: top - 12, size: 7, font: bold, color: WHITE })
          }
          const qty = 'qty' in t ? (t as { qty: number }).qty : null
          const red = isAdmin && 'low' in t && (t as { low: boolean }).low
          const caption = isAdmin && qty != null ? adminCaption({ label: t.label, qty }) : t.label
          centred(caption, top - TILE - 12, bold, 10, red ? RED : BLACK, x, TILE)
          layout.tiles.push({ page: pageNo, sku: t.sku, caption: sanitizePdfText(caption), flush, red: !!red, photo: !!img })
        }
        y -= ROW_H
      }
      if (flush) y -= FLUSH_PAD
      y -= 4
    }
  }

  const pages = pdf.getPages()
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${pages.length}`
    p.drawText(label, { x: W - M - font.widthOfTextAtSize(label, 8), y: M - 16, size: 8, font, color: GREY })
  })
  layout.pages = pages.length
  return { bytes: await pdf.save(), layout }
}
