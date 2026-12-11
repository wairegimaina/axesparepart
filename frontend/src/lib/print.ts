import JsBarcode from 'jsbarcode'
import { money } from '@/lib/format'
import type { ShopSettings } from '@/lib/shop'

/**
 * Printing for the shop: thermal receipts and part labels on an Xprinter (or any printer).
 *
 * Uses the browser's own print, so it works on every system and device. The page to print is
 * put in a #print-root element and everything else is hidden while printing. Paper size comes
 * from CSS @page: exact sticker sizes for label rolls, the roll width for receipt paper.
 */
export function printHtml(html: string, css: string) {
  document.getElementById('print-root')?.remove()
  document.getElementById('print-style')?.remove()
  const root = document.createElement('div')
  root.id = 'print-root'
  root.innerHTML = html
  const style = document.createElement('style')
  style.id = 'print-style'
  style.textContent = `
    #print-root { display: none; }
    @media print {
      body > *:not(#print-root) { display: none !important; }
      html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
      #print-root { display: block; color: #000; font-family: Arial, Helvetica, sans-serif; }
      #print-root * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
    }
    ${css}`
  document.head.appendChild(style)
  document.body.appendChild(root)
  const cleanup = () => {
    root.remove()
    style.remove()
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup)
  // Let images/SVG lay out before the print dialog snapshots the page.
  requestAnimationFrame(() => setTimeout(() => window.print(), 50))
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** A Code 128 barcode as SVG markup, stretched to fill its box (bar ratios stay exact). */
export function barcodeSvg(value: string, heightMm: number) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  JsBarcode(svg, value, { format: 'CODE128', displayValue: false, margin: 0, width: 2, height: 60 })
  const w = svg.getAttribute('width')?.replace('px', '') ?? '200'
  const h = svg.getAttribute('height')?.replace('px', '') ?? '60'
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', `${heightMm}mm`)
  svg.removeAttribute('style')
  return svg.outerHTML
}

export interface LabelPart {
  name: string
  brand: string
  part_number: string
  selling_price: string
  scan_code: string
  location: string
}

const SIZES: Record<Exclude<ShopSettings['label_size'], 'roll'>, [number, number]> = {
  '40x30': [40, 30], '50x30': [50, 30], '50x25': [50, 25], '60x40': [60, 40],
}

export function printLabels(parts: { part: LabelPart; copies: number }[], s: Pick<ShopSettings, 'label_size' | 'label_show_price' | 'receipt_width'>) {
  const roll = s.label_size === 'roll'
  // Receipt rolls: printable width is the paper minus the head's margins (80 → 72 mm, 58 → 48 mm).
  const [w, h] = s.label_size === 'roll' ? [s.receipt_width === 58 ? 48 : 72, s.receipt_width === 58 ? 30 : 34] : SIZES[s.label_size]
  const small = w < 50
  const barH = roll ? 11 : Math.max(8, h * 0.34)
  const html = parts.flatMap(({ part, copies }) => Array.from({ length: copies }, () => `
    <div class="lbl">
      <div class="name">${esc(part.name)}</div>
      <div class="meta">${esc([part.brand, part.part_number].filter(Boolean).join(' · '))}</div>
      <div class="row">
        ${s.label_show_price ? `<div class="price">${esc(money(part.selling_price))}</div>` : '<span></span>'}
        ${part.location ? `<div class="loc">${esc(part.location)}</div>` : ''}
      </div>
      <div class="bar">${barcodeSvg(part.scan_code, barH)}</div>
      <div class="code">${esc(part.scan_code)}</div>
    </div>`)).join('')
  const css = `
    @media print {
      @page { ${roll ? '' : `size: ${w}mm ${h}mm;`} margin: 0; }
      #print-root .lbl {
        width: ${w}mm; ${roll ? `min-height: ${h}mm; margin: 0 auto; padding: 2mm 1mm 3mm; border-bottom: 1px dashed #000;` : `height: ${h}mm; padding: 1.2mm 1.6mm;`}
        overflow: hidden; page-break-after: ${roll ? 'auto' : 'always'}; break-inside: avoid; display: flex; flex-direction: column;
      }
      #print-root .name { font-weight: 700; font-size: ${small ? 8 : 9.5}pt; line-height: 1.15; max-height: 2.3em; overflow: hidden; }
      #print-root .meta { font-size: ${small ? 6.5 : 7.5}pt; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #print-root .row { display: flex; justify-content: space-between; align-items: baseline; }
      #print-root .price { font-weight: 800; font-size: ${small ? 10 : 12}pt; }
      #print-root .loc { font-size: 7pt; border: 1px solid #000; padding: 0 1mm; }
      #print-root .bar { margin-top: auto; padding-top: 0.6mm; }
      #print-root .bar svg { display: block; }
      #print-root .code { font-family: 'Courier New', monospace; font-size: ${small ? 6.5 : 7.5}pt; text-align: center; letter-spacing: 0.5px; }
    }`
  printHtml(html, css)
}
