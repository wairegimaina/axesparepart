import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, Pencil, Plus, ShoppingCart, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, Pager, useBusy } from '@/components/common'
import { CustomerPicker, walkIn, type CustomerChoice } from '@/components/shop/CustomerPicker'
import { A4Document, DocActions } from '@/components/shop/DocPaper'
import { cartTotals, itemPrice, LineEditor, PriceListSwitch, repriceLines, toApiLines, type CartLine } from '@/components/shop/LineEditor'
import { emptyPayment, PaymentFields, toApiPayment } from '@/components/shop/PaymentFields'
import { FilterTabs, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { date, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { QuoteDetail as Quote, QuoteRow, SaleDetail, ShopCustomer } from '@/lib/shop'
import { cn } from '@/lib/utils'

const TONE: Record<string, string> = {
  Open: 'bg-sky-100 text-sky-900', Accepted: 'bg-emerald-100 text-emerald-900', Declined: 'bg-muted text-muted-foreground',
  Expired: 'bg-muted text-muted-foreground', 'Turned into a sale': 'bg-emerald-100 text-emerald-900',
}
const QuoteBadge = ({ label }: { label: string }) => <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', TONE[label])}>{label}</span>

export function QuoteList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', status: params.get('status') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'quotations', q], queryFn: () => get<Paginated<QuoteRow>>(`/shop/quotations/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Quotations" description="Price quotes. Stock isn't touched until a quote becomes a sale."
        actions={<Button render={<Link to="/shop/quotes/new" />}><Plus /> New quotation</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Number, customer, phone" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search quotations" />
        <FilterTabs options={[{ key: '', label: 'All' }, { key: 'open', label: 'Open' }, { key: 'accepted', label: 'Accepted' }, { key: 'converted', label: 'Sold' }, { key: 'expired', label: 'Expired' }, { key: 'declined', label: 'Declined' }]} />
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Quotation</TableHead><TableHead>Customer</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((x) => (
                <TableRow key={x.id} className="cursor-pointer" onClick={() => navigate(`/shop/quotes/${x.id}`)}>
                  <TableCell><span className="font-mono text-sm">{x.number}</span><span className="block text-xs text-muted-foreground">{date(x.created_at)} · valid to {date(x.valid_until)}</span></TableCell>
                  <TableCell>{x.customer_display}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(x.total)}</TableCell>
                  <TableCell><QuoteBadge label={x.status_display} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No quotations here" action={<Button render={<Link to="/shop/quotes/new" />}><Plus /> New quotation</Button>} />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

export function QuoteEditor() {
  const { id } = useParams()
  const existing = useQuery({ queryKey: ['shop', 'quotation', id], queryFn: () => get<Quote>(`/shop/quotations/${id}/`), enabled: !!id })
  if (id && existing.isLoading) return <Loading />
  return <QuoteForm key={existing.data?.id ?? 'new'} quote={existing.data} />
}

function QuoteForm({ quote }: { quote?: Quote }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [wholesale, setWholesale] = useState(quote?.wholesale ?? false)
  const [lines, setLines] = useState<CartLine[]>(() => quote?.lines.map((l) => {
    const prices = l.retail_price !== null ? { retail: l.retail_price, wholesale: l.wholesale_price } : null
    return {
      key: `q${l.id}`, item_id: l.item_id, description: l.description, part_number: l.part_number, quantity: l.quantity,
      unit_price: l.unit_price, list_price: prices ? itemPrice(prices, quote.wholesale) : null, stock: l.in_stock, prices,
      from_store: l.from_store, store: l.in_store, sizes: { box_size: l.box_size, carton_size: l.carton_size },
    }
  }) ?? [])
  const switchPrices = (w: boolean) => {
    if (w === wholesale) return
    setWholesale(w)
    setLines((cur) => repriceLines(cur, w))
  }
  const [customer, setCustomer] = useState<CustomerChoice>(() => quote
    ? { customer: quote.customer_id ? ({ id: quote.customer_id, display_name: quote.customer_display, name: quote.customer_name, phone: quote.customer_phone, balance: '0', credit_limit: '0' } as ShopCustomer) : null,
        name: quote.customer_id ? '' : quote.customer_name, phone: quote.customer_id ? '' : quote.customer_phone }
    : walkIn())
  const [discount, setDiscount] = useState(quote && Number(quote.discount) ? quote.discount : '')
  const [validUntil, setValidUntil] = useState(quote?.valid_until ?? '')
  const [notes, setNotes] = useState(quote?.notes ?? '')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const t = cartTotals(lines, discount)
  const save = () => run(async () => {
    setErrors({})
    const body = { lines: toApiLines(lines), discount: discount || '0', notes, wholesale, valid_until: validUntil || undefined,
      customer_id: customer.customer?.id ?? null, customer_name: customer.name, customer_phone: customer.phone }
    try {
      const saved = quote ? await patch<Quote>(`/shop/quotations/${quote.id}/`, body) : await post<Quote>('/shop/quotations/', body)
      qc.invalidateQueries({ queryKey: ['shop'] })
      toast.success(quote ? 'Quotation saved' : `Quotation ${saved.number} made`)
      navigate(`/shop/quotes/${saved.id}`, { replace: true })
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })
  return (
    <>
      <Link to={quote ? `/shop/quotes/${quote.id}` : '/shop/quotes'} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Back</Link>
      <PageHeader title={quote ? `Edit ${quote.number}` : 'New quotation'} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="surface p-4">
          <LineEditor lines={lines} onChange={setLines} wholesale={wholesale} />
          {errors.lines && <p className="mt-2 text-sm text-destructive">{errors.lines}</p>}
        </section>
        <aside className="grid content-start gap-4">
          <section className="grid gap-2 surface p-4"><h2 className="text-sm font-semibold">Customer</h2><CustomerPicker value={customer} onChange={(c) => { setCustomer(c); if (c.customer) switchPrices(!!c.customer.is_wholesale) }} />
            <PriceListSwitch wholesale={wholesale} onChange={switchPrices} /></section>
          <section className="grid gap-3 surface p-4">
            <div className="flex justify-between text-sm"><span>Subtotal</span><span className="tabular-nums">{money(t.subtotal)}</span></div>
            <Field label="Discount (KES)" htmlFor="q-disc" error={errors.discount}><Input id="q-disc" type="number" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
            <div className="flex justify-between border-t pt-2 text-xl font-semibold"><span>Total</span><span className="figure">{money(t.total)}</span></div>
            <Field label="Valid until" htmlFor="q-valid" hint={validUntil ? undefined : 'Default from Shop settings'}><Input id="q-valid" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
            <Field label="Note" htmlFor="q-notes"><Input id="q-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Prices include fitting" /></Field>
            <Button size="lg" disabled={busy || !lines.length} onClick={save}>{quote ? 'Save quotation' : 'Make quotation'}</Button>
          </section>
        </aside>
      </div>
    </>
  )
}

export function QuoteDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const quote = useQuery({ queryKey: ['shop', 'quotation', id], queryFn: () => get<Quote>(`/shop/quotations/${id}/`) })
  const [converting, setConverting] = useState(false)
  const [busy, run] = useBusy()
  if (quote.isLoading) return <Loading />
  const q = quote.data
  if (!q) return <p className="text-sm text-muted-foreground">Quotation not found.</p>
  const open = q.status === 'open' || q.status === 'accepted'
  const setStatus = (status: string) => run(async () => { await post(`/shop/quotations/${q.id}/status/`, { status }); qc.invalidateQueries({ queryKey: ['shop'] }) })
  const short = q.lines.filter((l) => l.in_stock !== null && l.in_stock < l.quantity)
  return (
    <>
      <Link to="/shop/quotes" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Quotations</Link>
      <PageHeader title={q.number} description={<span className="flex flex-wrap items-center gap-2">{q.customer_display} · {money(q.total)} <QuoteBadge label={q.status_display} /></span>}
        actions={<>
          {q.status === 'open' && <Button variant="outline" render={<Link to={`/shop/quotes/${q.id}/edit`} />}><Pencil /> Edit</Button>}
          {q.status === 'open' && <Button variant="ghost" disabled={busy} onClick={() => setStatus('accepted')}><Check /> Accepted</Button>}
          {open && <Button variant="ghost" disabled={busy} onClick={() => setStatus('declined')}><X /> Declined</Button>}
          {open && <Button onClick={() => setConverting(true)}><ShoppingCart /> Make it a sale</Button>}
          {q.sale_id && <Button variant="outline" render={<Link to={`/shop/invoices/${q.sale_id}`} />}>Open sale {q.sale_number}</Button>}
        </>} />
      {open && short.length > 0 && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Not enough stock now for: {short.map((l) => `${l.description} (${l.in_stock} of ${l.quantity})`).join(', ')}. Restock before making the sale.</p>
      )}
      <div className="grid max-w-3xl gap-4">
        <DocActions doc={q.document} />
        <div className="overflow-x-auto rounded-xl border bg-white p-6 shadow-sm"><A4Document doc={q.document} /></div>
      </div>
      {converting && <ConvertDialog quote={q} onClose={() => setConverting(false)} onDone={(s) => { qc.invalidateQueries({ queryKey: ['shop'] }); navigate(`/shop/invoices/${s.id}`) }} />}
    </>
  )
}

function ConvertDialog({ quote, onClose, onDone }: { quote: Quote; onClose: () => void; onDone: (s: SaleDetail) => void }) {
  const [p, setP] = useState(() => emptyPayment(quote.total))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Make {quote.number} a sale</DialogTitle></DialogHeader>
        <p className="text-sm">Total <b>{money(quote.total)}</b>. The parts come off stock now.{!quote.customer_id && ' Without a saved customer, it must be paid in full.'}</p>
        <PaymentFields value={p} onChange={setP} total={Number(quote.total)} errors={errors} />
        {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy} onClick={() => run(async () => {
            setErrors({})
            try {
              const s = await post<SaleDetail>(`/shop/quotations/${quote.id}/convert/`, { payment: toApiPayment(p) })
              toast.success(`Sale ${s.number} made`)
              onDone(s)
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Make sale</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
