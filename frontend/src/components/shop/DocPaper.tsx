import { Copy, MessageCircle, Printer, ReceiptText } from 'lucide-react'
import { renderToStaticMarkup } from 'react-dom/server'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { date, dateTime, money, moneyCents } from '@/lib/format'
import { printHtml } from '@/lib/print'
import { shareUrl, whatsappLink, type ShopDoc } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { DocHeader } from './DocHeader'

const isMoney = (v?: string | null) => v !== undefined && v !== null && v !== ''
const nonZero = (v?: string | null) => isMoney(v) && Number(v) !== 0

/** A4 invoice / quotation / receipt. Shown on screen, on the share page and printed. */
export function A4Document({ doc, className }: { doc: ShopDoc; className?: string }) {
  const s = doc.shop
  const c = doc.customer
  const isReceipt = doc.kind === 'receipt'
  return (
    <div className={cn('bg-white text-[13px] leading-snug text-black', className)}>
      <DocHeader title={doc.title} when={doc.date} shop={s}>
        <p className="font-mono">No. {doc.number}</p>
        {doc.due_date && Number(doc.balance) > 0 && <p>Due: {date(doc.due_date)}</p>}
        {doc.valid_until && <p>Valid until: {date(doc.valid_until)}</p>}
        {doc.expected_on && <p>Needed by: {date(doc.expected_on)}</p>}
        {['cancelled', 'void', 'expired', 'declined'].includes(doc.status) && <p className="font-bold text-[#facc15] uppercase">{doc.status_display}</p>}
      </DocHeader>
      {(s.address || s.kra_pin) && (
        <p className="border-b-2 border-[#0b1b3f] px-1 py-1.5 text-xs text-neutral-700">{[s.address, s.kra_pin && `KRA PIN: ${s.kra_pin}`].filter(Boolean).join(' · ')}</p>
      )}

      {(c || doc.mechanic) && <div className="mt-4 flex flex-wrap justify-between gap-6">
      {c && (
        <div>
          <p className="text-xs font-semibold uppercase text-neutral-600">{doc.kind === 'quotation' ? 'Prepared for' : doc.kind === 'order' ? 'Order to' : isReceipt ? 'Received from' : 'Bill to'}</p>
          <p className="font-semibold">{c.name}</p>
          {c.contact && <p>{c.contact}</p>}
          {c.phone && <p>{c.phone}</p>}
          {c.address && <p>{c.address}</p>}
          {c.kra_pin && <p>KRA PIN: {c.kra_pin}</p>}
        </div>
      )}
      {doc.mechanic && (
        <div className="text-right">
          <p className="text-xs font-semibold uppercase text-neutral-600">Mechanic</p>
          <p className="font-semibold">{doc.mechanic.name}</p>
          {doc.mechanic.phone && <p>{doc.mechanic.phone}</p>}
          {doc.kind === 'invoice' && doc.mechanic.points > 0 && <p className="text-xs text-neutral-600">{doc.mechanic.points} loyalty points earned</p>}
        </div>
      )}
      </div>}

      {isReceipt ? (
        <div className="mt-6">
          <p className="text-lg">Received <b>{moneyCents(doc.amount)}</b> by {doc.method}{doc.reference && ` (${doc.reference})`}.</p>
          {doc.tendered && <p>Cash given {moneyCents(doc.tendered)}{doc.change && `, change ${moneyCents(doc.change)}`}</p>}
          {doc.applied_to?.map((a) => !!a.lines?.length && (
            <div key={`items-${a.number}`} className="mt-5">
              <p className="text-xs font-semibold uppercase text-neutral-600">Items on {a.number}</p>
              <table className="mt-1 w-full border-collapse">
                <thead><tr className="border-b border-black text-left"><th className="py-1.5">Item</th><th className="py-1.5 text-right">Qty</th><th className="py-1.5 text-right">Price</th><th className="py-1.5 text-right">Amount</th></tr></thead>
                <tbody>{a.lines.map((l, i) => (
                  <tr key={i} className="border-b border-neutral-300 align-top">
                    <td className="py-1.5">{l.description}{l.part_number && <span className="block text-xs text-neutral-600">{l.part_number}</span>}</td>
                    <td className="py-1.5 text-right">{l.quantity}</td><td className="py-1.5 text-right">{moneyCents(l.unit_price)}</td><td className="py-1.5 text-right">{moneyCents(l.line_total)}</td>
                  </tr>
                ))}</tbody>
                {a.total && <tfoot><tr><td colSpan={3} className="py-1.5 text-right font-semibold">Invoice total</td><td className="py-1.5 text-right font-semibold">{moneyCents(a.total)}</td></tr></tfoot>}
              </table>
            </div>
          ))}
          {!!doc.applied_to?.length && (
            <table className="mt-5 w-full border-collapse">
              <thead><tr className="border-b border-black text-left"><th className="py-1.5">For invoice</th><th className="py-1.5 text-right">Paid</th><th className="py-1.5 text-right">Still owing on it</th></tr></thead>
              <tbody>{doc.applied_to.map((a) => (
                <tr key={a.number} className="border-b border-neutral-300"><td className="py-1.5 font-mono">{a.number}</td><td className="py-1.5 text-right">{moneyCents(a.amount)}</td><td className="py-1.5 text-right">{moneyCents(a.balance)}</td></tr>
              ))}</tbody>
            </table>
          )}
          {isMoney(doc.account_balance) && <p className="mt-3">Account balance now: <b>{moneyCents(doc.account_balance)}</b></p>}
          {doc.note && <p className="mt-2">{doc.note}</p>}
        </div>
      ) : (
        <>
          <table className="mt-6 w-full border-collapse">
            <thead>
              <tr className="border-b border-black text-left">
                <th className="py-1.5">Item</th><th className="py-1.5 text-right">Qty</th><th className="py-1.5 text-right">Price</th><th className="py-1.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines?.map((l, i) => (
                <tr key={i} className="border-b border-neutral-300 align-top">
                  <td className="py-1.5">{l.description}{l.part_number && <span className="block text-xs text-neutral-600">{l.part_number}</span>}</td>
                  <td className="py-1.5 text-right">{l.quantity}</td>
                  <td className="py-1.5 text-right">{moneyCents(l.unit_price)}</td>
                  <td className="py-1.5 text-right">{moneyCents(l.line_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-4 ml-auto grid w-72 gap-1">
            {nonZero(doc.discount) && <>
              <Row label="Subtotal" value={moneyCents(doc.subtotal)} />
              <Row label="Discount" value={`− ${moneyCents(doc.discount)}`} />
            </>}
            {nonZero(doc.returned) && <>
              <Row label="Sold for" value={moneyCents(doc.total_before_returns)} />
              <Row label="Returned" value={`− ${moneyCents(doc.returned)}`} />
            </>}
            <Row label={nonZero(doc.returned) ? 'Total after returns' : 'Total'} value={moneyCents(doc.total)} strong />
            {nonZero(doc.vat_rate) && <Row label={`Includes VAT ${Number(doc.vat_rate)}%`} value={moneyCents(doc.vat_amount)} muted />}
            {doc.kind === 'invoice' && <>
              <Row label="Paid" value={moneyCents(doc.amount_paid)} />
              <Row label="Balance" value={moneyCents(doc.balance)} strong />
            </>}
          </dl>
          {doc.kind === 'invoice' && !!doc.payments?.length && (
            <p className="mt-3 text-xs text-neutral-700">
              Payments: {doc.payments.map((p) => `${p.number} ${p.method}${p.reference ? ` ${p.reference}` : ''} ${moneyCents(p.amount)} (${date(p.date)})`).join('; ')}
            </p>
          )}
          {!!doc.returns?.length && (
            <p className="mt-2 text-xs text-neutral-700">
              Returns: {doc.returns.map((x) => `${x.number} ${date(x.date)}: ${x.items.join(', ')} − ${moneyCents(x.value)}${x.refund ? `, paid back ${moneyCents(x.refund)} (${x.refund_method})` : ''}`).join('; ')}
            </p>
          )}
          {doc.notes && <p className="mt-3">{doc.notes}</p>}
        </>
      )}

      {s.payment_details && doc.kind !== 'receipt' && doc.kind !== 'order' && Number(doc.balance ?? doc.total) > 0 && (
        <div className="mt-6 rounded border border-neutral-400 p-3">
          <p className="text-xs font-semibold uppercase text-neutral-600">How to pay</p>
          <p className="whitespace-pre-line">{s.payment_details}</p>
        </div>
      )}
      <div className="mt-8 flex justify-between text-xs text-neutral-600">
        <span>{doc.served_by && `${doc.kind === 'order' ? 'Ordered by' : 'Served by'} ${doc.served_by}`}</span>
        <span>{s.footer}</span>
      </div>
    </div>
  )
}

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-4', strong && 'border-t border-black pt-1 font-semibold', muted && 'text-xs text-neutral-600')}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>
  )
}

/** Slip for the thermal printer (80 or 58 mm). Plain classes, styled in the print CSS below. */
function ThermalDoc({ doc }: { doc: ShopDoc }) {
  const s = doc.shop
  const isReceipt = doc.kind === 'receipt'
  return (
    <div className="t">
      <div className="c b big">{s.name}</div>
      {s.address && <div className="c">{s.address}</div>}
      {s.phone && <div className="c">Tel {s.phone}</div>}
      {s.kra_pin && <div className="c">PIN {s.kra_pin}</div>}
      <div className="hr" />
      <div className="c b">{doc.title.toUpperCase()}</div>
      <div className="row"><span>{doc.number}</span><span>{dateTime(doc.date)}</span></div>
      {doc.customer && <div>To: {doc.customer.name}{doc.customer.phone && ` ${doc.customer.phone}`}</div>}
      {doc.mechanic && <div>Mechanic: {doc.mechanic.name}{doc.mechanic.phone && ` ${doc.mechanic.phone}`}{doc.kind === 'invoice' && doc.mechanic.points > 0 && ` (+${doc.mechanic.points} pts)`}</div>}
      {doc.valid_until && <div>Valid until {date(doc.valid_until)}</div>}
      {['cancelled', 'void', 'expired', 'declined'].includes(doc.status) && <div className="c b">*** {doc.status_display.toUpperCase()} ***</div>}
      <div className="hr" />
      {isReceipt ? (
        <>
          <div className="row b big"><span>RECEIVED</span><span>{money(doc.amount)}</span></div>
          <div className="row"><span>{doc.method}</span><span>{doc.reference}</span></div>
          {doc.tendered && <div className="row"><span>Cash given</span><span>{money(doc.tendered)}</span></div>}
          {doc.change && <div className="row"><span>Change</span><span>{money(doc.change)}</span></div>}
          {doc.applied_to?.map((a) => (
            <div key={a.number}>
              <div className="hr" />
              <div className="b">For {a.number}</div>
              {a.lines?.map((l, i) => (
                <div key={i} className="line">
                  <div>{l.description}</div>
                  <div className="row"><span>{l.quantity} × {money(l.unit_price)}</span><span>{money(l.line_total)}</span></div>
                </div>
              ))}
              {a.total && <div className="row"><span>Invoice total</span><span>{money(a.total)}</span></div>}
              <div className="row b"><span>Paid now</span><span>{money(a.amount)}</span></div>
              {Number(a.balance) > 0 && <div className="row"><span>Still owing on it</span><span>{money(a.balance)}</span></div>}
            </div>
          ))}
          {isMoney(doc.account_balance) && <><div className="hr" /><div className="row b"><span>Balance owing</span><span>{money(doc.account_balance)}</span></div></>}
        </>
      ) : (
        <>
          {doc.lines?.map((l, i) => (
            <div key={i} className="line">
              <div>{l.description}</div>
              <div className="row"><span>{l.quantity} × {money(l.unit_price)}</span><span>{money(l.line_total)}</span></div>
            </div>
          ))}
          <div className="hr" />
          {nonZero(doc.discount) && <div className="row"><span>Discount</span><span>− {money(doc.discount)}</span></div>}
          {nonZero(doc.returned) && <>
            <div className="row"><span>Sold for</span><span>{money(doc.total_before_returns)}</span></div>
            {doc.returns?.map((x) => <div key={x.number} className="row"><span>Returned {x.number}</span><span>− {money(x.value)}</span></div>)}
          </>}
          <div className="row b big"><span>TOTAL</span><span>{money(doc.total)}</span></div>
          {nonZero(doc.vat_rate) && <div className="row"><span>Incl. VAT {Number(doc.vat_rate)}%</span><span>{money(doc.vat_amount)}</span></div>}
          {doc.kind === 'invoice' && <>
            {doc.payments?.map((p) => (
              <div key={p.number}>
                <div className="row"><span>{p.method}{p.reference && ` ${p.reference}`}</span><span>{money(p.amount)}</span></div>
                {p.tendered && <div className="row"><span>Cash given</span><span>{money(p.tendered)}</span></div>}
                {p.change && <div className="row"><span>Change</span><span>{money(p.change)}</span></div>}
              </div>
            ))}
            {doc.returns?.filter((x) => x.refund).map((x) => <div key={x.number} className="row"><span>Paid back ({x.refund_method})</span><span>− {money(x.refund)}</span></div>)}
            {Number(doc.balance) > 0 && <div className="row b"><span>BALANCE{doc.due_date && ` (due ${date(doc.due_date)})`}</span><span>{money(doc.balance)}</span></div>}
          </>}
        </>
      )}
      <div className="hr" />
      {s.payment_details && doc.kind !== 'order' && Number(doc.balance ?? 0) > 0 && <div className="pre">{s.payment_details}</div>}
      {doc.served_by && <div className="c">Served by {doc.served_by}</div>}
      {s.footer && <div className="c">{s.footer}</div>}
      <div className="c small">{shareUrl(doc.token).replace(/^https?:\/\//, '')}</div>
    </div>
  )
}

export function printA4(doc: ShopDoc) {
  printHtml(renderToStaticMarkup(<A4Document doc={doc} />), '@media print { @page { size: A4; margin: 14mm; } }')
}

export function printThermal(doc: ShopDoc) {
  const w = doc.shop.receipt_width === 58 ? 48 : 72
  const small = w < 60
  printHtml(renderToStaticMarkup(<ThermalDoc doc={doc} />), `
    @media print {
      @page { margin: 0; }
      #print-root .t { width: ${w}mm; margin: 0 auto; padding: 2mm 0 6mm; font-family: Arial, Helvetica, sans-serif; font-size: ${small ? 8 : 9}pt; line-height: 1.3; }
      #print-root .c { text-align: center; }
      #print-root .b { font-weight: 700; }
      #print-root .big { font-size: ${small ? 10 : 12}pt; }
      #print-root .small { font-size: 7pt; margin-top: 1mm; }
      #print-root .row { display: flex; justify-content: space-between; gap: 2mm; }
      #print-root .row span:last-child { text-align: right; white-space: nowrap; }
      #print-root .line { margin-bottom: 1mm; }
      #print-root .hr { border-top: 1px dashed #000; margin: 1.5mm 0; }
      #print-root .pre { white-space: pre-line; }
    }`)
}

export function whatsappText(doc: ShopDoc) {
  const name = doc.customer?.name && doc.customer.name !== 'Customer' ? ` ${doc.customer.name}` : ''
  if (doc.kind === 'order') {
    return `Hello${name}, please supply the parts on our order ${doc.number}${doc.expected_on ? ` by ${date(doc.expected_on)}` : ''}:\n${
      (doc.lines ?? []).map((l) => `- ${l.quantity} × ${l.description}${l.part_number ? ` (${l.part_number})` : ''}`).join('\n')}\nFull order: ${shareUrl(doc.token)}\n${doc.shop.name}${doc.shop.phone ? `, ${doc.shop.phone}` : ''}`
  }
  const what = doc.kind === 'receipt'
    ? `your payment receipt ${doc.number} for ${money(doc.amount)}`
    : doc.kind === 'quotation'
      ? `your quotation ${doc.number} for ${money(doc.total)}${doc.valid_until ? `, valid until ${date(doc.valid_until)}` : ''}`
      : Number(doc.balance) > 0
        ? `your invoice ${doc.number}: total ${money(doc.total)}, balance ${money(doc.balance)}`
        : `your receipt ${doc.number} for ${money(doc.total)}`
  return `Hello${name}, here is ${what} from ${doc.shop.name}.\n${shareUrl(doc.token)}\n${doc.shop.footer}`.trim()
}

/** Print (thermal / A4), send on WhatsApp, copy the link. */
export function DocActions({ doc, phone, size = 'default' }: { doc: ShopDoc; phone?: string; size?: 'default' | 'lg' }) {
  const to = phone ?? doc.customer?.phone ?? ''
  return (
    <div className="flex flex-wrap gap-2">
      <Button size={size} variant="outline" onClick={() => printThermal(doc)}><ReceiptText /> Print slip</Button>
      <Button size={size} variant="outline" onClick={() => printA4(doc)}><Printer /> Print A4</Button>
      <Button size={size} className="bg-[#25D366] text-white hover:bg-[#1fb457]" render={<a href={whatsappLink(to, whatsappText(doc))} target="_blank" rel="noreferrer" />}>
        <MessageCircle /> WhatsApp
      </Button>
      <Button size={size} variant="ghost" onClick={() => navigator.clipboard.writeText(shareUrl(doc.token)).then(() => toast.success('Link copied'))}><Copy /> Copy link</Button>
    </div>
  )
}
