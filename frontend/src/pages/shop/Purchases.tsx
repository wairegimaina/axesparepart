import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Ban, Plus, Tag, Trash2, Truck, Undo2, Wallet } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, Pager, useBusy } from '@/components/common'
import { cleanCode, CodeInput } from '@/components/shop/CodeInput'
import { packText, PackQtyInput } from '@/components/shop/Packs'
import { emptyPayment, PaymentFields, toApiPayment } from '@/components/shop/PaymentFields'
import { PrintLabelsDialog } from '@/components/shop/PrintLabelsDialog'
import { ScanInput } from '@/components/shop/ScanInput'
import { FilterTabs, PayBadge, PaymentDialog, ReasonDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useScanner } from '@/hooks/useScanner'
import { ApiError, get, post, qs } from '@/lib/api'
import { date, dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import { PAYMENT_METHODS, type OrderDetail, type PurchaseDetail as Purchase, type PurchaseRow, type ShopItem, type ShopSupplier } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { NewSupplierDialog } from './Suppliers'
import { useShopOwner } from '@/hooks/useShopOwner'

export function PurchaseList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', status: params.get('status') ?? '', supplier: params.get('supplier') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'purchases', q], queryFn: () => get<Paginated<PurchaseRow>>(`/shop/purchases/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Stock received" description="Deliveries from suppliers. Each one adds stock and is their bill to you."
        actions={<Button render={<Link to="/shop/purchases/new" />}><Truck /> Receive stock</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Number, supplier, their invoice" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search deliveries" />
        <FilterTabs options={[{ key: '', label: 'All' }, { key: 'owing', label: 'Not paid' }, { key: 'overdue', label: 'Overdue' }, { key: 'paid', label: 'Paid' }, { key: 'cancelled', label: 'Cancelled' }]} />
        <div className="flex items-center gap-1 text-sm">
          <Input type="date" className="w-36" value={q.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <span>–</span>
          <Input type="date" className="w-36" value={q.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
        </div>
        {q.supplier && <Button variant="ghost" size="sm" onClick={() => set('supplier', '')}>All suppliers ×</Button>}
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Delivery</TableHead><TableHead>Supplier</TableHead><TableHead className="hidden text-right sm:table-cell">Pieces</TableHead>
              <TableHead className="text-right">Total</TableHead><TableHead className="hidden text-right sm:table-cell">We owe</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((p) => (
                <TableRow key={p.id} className="cursor-pointer" onClick={() => navigate(`/shop/purchases/${p.id}`)}>
                  <TableCell><span className="font-mono text-sm">{p.number}</span><span className="block text-xs text-muted-foreground">{date(p.received_on)}</span></TableCell>
                  <TableCell>{p.supplier_name}{p.supplier_ref && <span className="block text-xs text-muted-foreground">Their invoice {p.supplier_ref}</span>}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{p.item_count}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(p.total)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{Number(p.balance) ? money(p.balance) : '—'}</TableCell>
                  <TableCell><PayBadge status={p.payment_status} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No deliveries here" action={<Button render={<Link to="/shop/purchases/new" />}><Truck /> Receive stock</Button>} />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

interface InLine {
  key: string
  item_id: number | null
  name: string
  part_number: string
  barcode: string
  stock: number | null
  quantity: number
  unit_cost: string
  selling_price: string
  old_selling: string | null
  order_line_id?: number
  ordered?: number
  /** Pack sizes (pieces in a box, boxes in a carton), as typed. Changing them updates the part. */
  box_size: string
  carton_size: string
  old_box: string
  old_carton: string
  store: number | null
}

const sizeText = (n: number | null | undefined) => (n ? String(n) : '')
const lineSizes = (l: InLine) => ({ box_size: Number(l.box_size) || null, carton_size: Number(l.box_size) && Number(l.carton_size) ? Number(l.carton_size) : null })

let seq = 0
const fromItem = (i: ShopItem): InLine => ({
  key: `r${++seq}`, item_id: i.id, name: i.name, part_number: i.part_number, barcode: '', stock: i.quantity, quantity: 1,
  unit_cost: Number(i.cost_price) ? i.cost_price : '', selling_price: i.selling_price, old_selling: i.selling_price,
  box_size: sizeText(i.box_size), carton_size: sizeText(i.carton_size), old_box: sizeText(i.box_size), old_carton: sizeText(i.carton_size),
  store: i.store_quantity,
})
const newPart = (name: string, barcode = ''): InLine => ({
  key: `r${++seq}`, item_id: null, name, part_number: '', barcode, stock: null, quantity: 1, unit_cost: '', selling_price: '', old_selling: null,
  box_size: '', carton_size: '', old_box: '', old_carton: '', store: null,
})

/** Receive a delivery: scan what came in, type the buying prices, and it all goes on the shelf. ?order= receives against an order. */
export function ReceiveStock() {
  const [params] = useSearchParams()
  const orderId = params.get('order')
  const order = useQuery({ queryKey: ['shop', 'order', orderId], queryFn: () => get<OrderDetail>(`/shop/orders/${orderId}/`), enabled: !!orderId })
  if (orderId && order.isLoading) return <Loading />
  return <ReceiveForm order={order.data} />
}

function fromOrder(o: OrderDetail): InLine[] {
  return o.lines.filter((l) => l.received < l.quantity).map((l) => ({
    key: `r${++seq}`, item_id: l.item_id, name: l.description, part_number: l.part_number, barcode: l.barcode, stock: null,
    quantity: l.quantity - l.received, unit_cost: Number(l.unit_cost) ? l.unit_cost : '', selling_price: l.selling_price ?? '',
    old_selling: l.selling_price, order_line_id: l.id, ordered: l.quantity - l.received,
    box_size: sizeText(l.box_size), carton_size: sizeText(l.carton_size), old_box: sizeText(l.box_size), old_carton: sizeText(l.carton_size),
    store: null,
  }))
}

function ReceiveForm({ order }: { order?: OrderDetail }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const suppliers = useQuery({ queryKey: ['shop', 'suppliers', 'all'], queryFn: () => get<Paginated<ShopSupplier>>('/shop/suppliers/?page_size=200') })
  const [supplierId, setSupplierId] = useState(order ? String(order.supplier_id) : params.get('supplier') ?? '')
  const [addingSupplier, setAddingSupplier] = useState(false)
  const [ref, setRef] = useState('')
  const [day, setDay] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<InLine[]>(() => (order ? fromOrder(order) : []))
  // Deliveries go into the store (still boxed) unless they go straight onto the shelves.
  const [toStore, setToStore] = useState(true)
  const [paidNow, setPaidNow] = useState(false)
  const [pay, setPay] = useState(() => emptyPayment())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const [search, setSearch] = useState('')
  const box = useRef<HTMLInputElement>(null)
  const latest = useRef(lines)
  useEffect(() => { latest.current = lines })

  const total = lines.reduce((a, l) => a + Number(l.unit_cost || 0) * l.quantity, 0)
  const add = (i: ShopItem) => {
    const cur = latest.current
    const hit = cur.find((l) => l.item_id === i.id)
    setLines(hit ? cur.map((l) => (l === hit ? { ...l, quantity: l.quantity + 1 } : l)) : [...cur, fromItem(i)])
    setSearch('')
  }
  const scan = async (code: string) => {
    try {
      add(await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`))
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setLines([...latest.current, newPart('', code)])
        toast.info(`New barcode ${code}: type the part's name.`)
      } else toast.error((e as Error).message)
    }
  }
  useScanner(scan)
  const results = useQuery({
    queryKey: ['shop', 'items', 'pick', search],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ search, page_size: 8 })}`),
    enabled: search.trim().length >= 2,
  })
  const set = (key: string, p: Partial<InLine>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...p } : l)))

  const save = () => run(async () => {
    setErrors({})
    try {
      const p = await post<Purchase>('/shop/purchases/', {
        supplier_id: supplierId ? Number(supplierId) : null, supplier_ref: ref, received_on: day, notes, order_id: order?.id, to_store: toStore,
        lines: lines.map((l) => ({
          order_line_id: l.order_line_id, item_id: l.item_id, name: l.name, part_number: l.part_number, barcode: l.barcode, quantity: l.quantity, unit_cost: l.unit_cost,
          selling_price: l.item_id && l.selling_price === l.old_selling ? undefined : l.selling_price,
          box_size: l.box_size !== l.old_box || !l.item_id ? lineSizes(l).box_size : undefined,
          carton_size: l.carton_size !== l.old_carton || !l.item_id ? lineSizes(l).carton_size : undefined,
        })),
        payment: paidNow ? toApiPayment(pay) : null,
      })
      qc.invalidateQueries({ queryKey: ['shop'] })
      toast.success(`${p.number}: stock added ${toStore ? 'to the store' : 'to the shelves'}`)
      navigate(`/shop/purchases/${p.id}?labels=1`, { replace: true })
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })

  return (
    <>
      <Link to="/shop/purchases" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Stock received</Link>
      <PageHeader title={order ? `Receive order ${order.number}` : 'Receive stock'}
        description={order ? 'What is still to come from this order is filled in. Change quantities to what actually arrived and remove what didn\'t.' : 'Scan each part as you unpack it. Scanning again adds one more.'} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="grid content-start gap-3 surface p-4">
          <div className="relative">
            <ScanInput ref={box} placeholder="Scan, or type a name / part number" aria-label="Add part" value={search}
              onChange={(e) => setSearch(e.target.value)}
              onCode={async (code) => { const top = results.data?.results; if (top?.length === 1) add(top[0]); else await scan(code) }} />
            {search.trim().length >= 2 && !!results.data && (
              <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 divide-y overflow-y-auto rounded-lg border bg-popover shadow-lg">
                {results.data.results.map((i) => (
                  <li key={i.id}>
                    <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { add(i); box.current?.focus() }}>
                      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{i.name}</span><span className="block text-xs text-muted-foreground">{[i.brand, i.part_number].filter(Boolean).join(' · ')}</span></span>
                      <span className="text-right text-xs text-muted-foreground">{i.quantity} in stock<br />cost {money(i.cost_price)}</span>
                    </button>
                  </li>
                ))}
                <li>
                  <button type="button" className="w-full px-3 py-2 text-left text-sm text-primary hover:bg-muted" onClick={() => { setLines([...lines, newPart(search.trim())]); setSearch('') }}>
                    <Plus className="mr-1 inline size-4" /> "{search.trim()}" is a new part (add it to the shop)
                  </button>
                </li>
              </ul>
            )}
          </div>
          {lines.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Scan a part or search above to add it.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {lines.map((l) => {
                const margin = Number(l.selling_price) && Number(l.unit_cost) ? (Number(l.selling_price) - Number(l.unit_cost)) / Number(l.selling_price) : null
                return (
                  <li key={l.key} className="grid gap-3 p-3">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        {l.item_id ? <p className="font-medium break-words">{l.name}</p> : (
                          <div className="grid gap-2 sm:grid-cols-3">
                            <Input className="sm:col-span-3" value={l.name} autoFocus={!l.name} placeholder="New part name" aria-label="New part name" onChange={(e) => set(l.key, { name: e.target.value })} />
                            <Input value={l.part_number} placeholder="Part number" aria-label="Part number" onChange={(e) => set(l.key, { part_number: e.target.value })} />
                            <Input value={l.barcode} placeholder="Barcode (optional)" aria-label="Barcode" onChange={(e) => set(l.key, { barcode: e.target.value })} />
                          </div>
                        )}
                        <p className="text-xs text-muted-foreground">{l.ordered !== undefined && <span className="mr-1 rounded bg-primary/10 px-1 text-primary">ordered {l.ordered}</span>}{l.item_id ? [l.part_number, l.stock !== null && `${l.stock} on shelves`, l.store ? `${packText(l.store, lineSizes(l))} in store` : null].filter(Boolean).join(' · ') : 'New part: gets its own code and label'}</p>
                      </div>
                      <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${l.name || 'line'}`} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 /></Button>
                    </div>
                    <div className="grid gap-3 rounded-lg bg-muted/40 p-3 sm:grid-cols-2">
                      <div className="grid content-start gap-2">
                        <p className="flex flex-wrap items-center gap-x-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          <span>1 · How it's packed</span>
                          {(l.box_size !== l.old_box || l.carton_size !== l.old_carton) && l.item_id && <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium normal-case tracking-normal text-amber-800">new pack size, saved on the part</span>}
                        </p>
                        <label className="flex items-center gap-2 text-sm">
                          <span className="w-16 shrink-0">1 box =</span>
                          <Input type="number" min={1} inputMode="numeric" className="w-20 bg-background text-right" value={l.box_size} placeholder="—" aria-label="Pieces in one box"
                            onChange={(e) => set(l.key, { box_size: e.target.value })} />
                          <span>pieces</span>
                        </label>
                        <label className={cn('flex items-center gap-2 text-sm', !l.box_size && 'opacity-50')}>
                          <span className="w-16 shrink-0">1 carton =</span>
                          <Input type="number" min={1} inputMode="numeric" className="w-20 bg-background text-right" value={l.box_size ? l.carton_size : ''} disabled={!l.box_size} placeholder="—" aria-label="Boxes in one carton"
                            onChange={(e) => set(l.key, { carton_size: e.target.value })} />
                          <span>boxes</span>
                        </label>
                        <p className="text-xs text-muted-foreground">{(() => {
                          const z = lineSizes(l)
                          if (!z.box_size) return 'Not boxed? Leave empty and count in pieces.'
                          if (!z.carton_size) return 'No cartons? Leave the carton empty.'
                          return `So 1 carton = ${(z.box_size * z.carton_size).toLocaleString()} pieces.`
                        })()}</p>
                      </div>
                      <div className="grid content-start gap-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">2 · How many came</p>
                        {lineSizes(l).box_size
                          ? <PackQtyInput key={`${l.box_size}-${l.carton_size}`} sizes={lineSizes(l)} value={l.quantity} onChange={(q) => set(l.key, { quantity: q })} />
                          : <label className="flex items-center gap-2 text-sm">
                              <Input type="number" min={1} inputMode="numeric" className="w-24 bg-background text-right" value={l.quantity} aria-label="Quantity" onChange={(e) => set(l.key, { quantity: Math.max(1, Number(e.target.value) || 1) })} />
                              <span>pieces</span>
                            </label>}
                      </div>
                    </div>
                    <div className="grid gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">3 · Price for one piece</p>
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <label className="grid gap-1"><span className="text-xs text-muted-foreground">We paid (cost)</span>
                          <Input type="number" min={0} step="any" inputMode="decimal" value={l.unit_cost} aria-label="Cost of one piece" onChange={(e) => set(l.key, { unit_cost: e.target.value })} /></label>
                        <label className="grid gap-1"><span className="text-xs text-muted-foreground">We sell at (retail)</span>
                          <Input type="number" min={0} step="any" inputMode="decimal" value={l.selling_price} aria-label="Selling price of one piece"
                            className={cn(l.old_selling !== null && l.selling_price !== l.old_selling && 'border-amber-500')} onChange={(e) => set(l.key, { selling_price: e.target.value })} /></label>
                      </div>
                    </div>
                    <p className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
                      <span className="text-xs text-muted-foreground">{margin !== null && <span className={cn(margin < 0.1 && 'text-destructive')}>Profit {(margin * 100).toFixed(0)}% of the price</span>}</span>
                      <span className="text-muted-foreground">{l.quantity.toLocaleString()} pcs × {money(Number(l.unit_cost || 0))} = <b className="text-foreground tabular-nums">{money(Number(l.unit_cost || 0) * l.quantity)}</b></span>
                    </p>
                  </li>
                )
              })}
            </ul>
          )}
          {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
        </section>
        <aside className="grid content-start gap-4">
          <section className="grid gap-3 surface p-4">
            <Field label="Supplier" htmlFor="rs-sup" error={errors.supplier}>
              <div className="flex gap-2">
                <NativeSelect id="rs-sup" className="flex-1" value={supplierId} disabled={!!order} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Choose…</option>
                  {suppliers.data?.results.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </NativeSelect>
                <Button type="button" variant="outline" size="icon" aria-label="New supplier" onClick={() => setAddingSupplier(true)}><Plus /></Button>
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Their invoice no." htmlFor="rs-ref" error={errors.supplier_ref}><Input id="rs-ref" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
              <Field label="Date received" htmlFor="rs-day" error={errors.received_on}><Input id="rs-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
            </div>
            <Field label="Note" htmlFor="rs-notes"><Input id="rs-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Put it into</span>
              <div className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1" role="radiogroup" aria-label="Put the delivery into">
                {([true, false] as const).map((s) => (
                  <button key={String(s)} type="button" role="radio" aria-checked={toStore === s} onClick={() => setToStore(s)}
                    className={cn('rounded-md px-3 py-1.5 text-sm font-medium', toStore === s ? 'bg-primary text-primary-foreground shadow-xs' : 'hover:bg-card')}>
                    {s ? 'Store (boxed)' : 'Shop shelves'}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{toStore ? 'Move it to the shelves later from Store.' : 'Ready to sell at the counter straight away.'}</p>
            </div>
          </section>
          <section className="grid gap-3 surface p-4">
            <div className="flex justify-between text-xl font-semibold"><span>Total</span><span className="figure">{money(total)}</span></div>
            <p className="text-xs text-muted-foreground">{(n => `${n} piece${n === 1 ? '' : 's'}`)(lines.reduce((a, l) => a + l.quantity, 0))} · into the {toStore ? 'store' : 'shop shelves'}</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={paidNow} onChange={(e) => { setPaidNow(e.target.checked); setPay(emptyPayment(e.target.checked ? String(total) : '')) }} /> Paid some or all of it now</label>
            {paidNow ? <PaymentFields paying value={pay} onChange={setPay} total={total} errors={errors} />
              : <p className="text-sm text-amber-700">The whole {money(total)} goes on what you owe this supplier.</p>}
            <Button size="lg" disabled={busy || !lines.length || !supplierId || lines.some((l) => l.quantity < 1)} onClick={save}>{toStore ? 'Add to the store' : 'Add to the shelves'}</Button>
          </section>
        </aside>
      </div>
      {addingSupplier && <NewSupplierDialog onClose={() => setAddingSupplier(false)} onCreated={(s) => { qc.invalidateQueries({ queryKey: ['shop', 'suppliers'] }); setSupplierId(String(s.id)) }} />}
    </>
  )
}

export function PurchaseDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const p = useQuery({ queryKey: ['shop', 'purchase', id], queryFn: () => get<Purchase>(`/shop/purchases/${id}/`) })
  const [paying, setPaying] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [sending, setSending] = useState(false)
  const [labels, setLabels] = useState(params.get('labels') === '1')
  if (p.isLoading) return <Loading />
  const d = p.data
  if (!d) return <p className="text-sm text-muted-foreground">Delivery not found.</p>
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  const live = d.status === 'completed'
  const closeLabels = () => { setLabels(false); if (params.get('labels')) setParams({}, { replace: true }) }
  return (
    <>
      <Link to="/shop/purchases" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Stock received</Link>
      <PageHeader title={d.number} description={<span className="flex flex-wrap items-center gap-2">{date(d.received_on)} · <Link to={`/shop/suppliers/${d.supplier_id}`} className="hover:underline">{d.supplier_name}</Link>{d.supplier_ref && ` · their invoice ${d.supplier_ref}`} <PayBadge status={d.payment_status} /></span>}
        actions={<>
          {live && owner && Number(d.balance) > 0 && <Button onClick={() => setPaying(true)}><Wallet /> Pay</Button>}
          <Button variant="outline" onClick={() => setLabels(true)}><Tag /> Print labels</Button>
          {live && d.lines.some((l) => l.quantity > l.returned_quantity) && <Button variant="outline" onClick={() => setSending(true)}><Undo2 /> Send back</Button>}
          {live && owner && !d.returns.length && <Button variant="ghost" onClick={() => setCancelling(true)}><Ban /> Cancel delivery</Button>}
        </>} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Part</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Cost each</TableHead><TableHead className="hidden text-right sm:table-cell">Sells at</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell><Link to={`/shop/inventory/${l.item_id}`} className="font-medium hover:underline">{l.name}</Link><span className="block text-xs text-muted-foreground">{[l.code, l.part_number].filter(Boolean).join(' · ')}</span></TableCell>
                  <TableCell className="text-right tabular-nums">{l.quantity}{l.returned_quantity > 0 && <span className="block text-xs text-amber-700">{l.returned_quantity} sent back</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(l.unit_cost)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{money(l.selling_price)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(l.line_total)}</TableCell>
                </TableRow>
              ))}
              {Number(d.returned_total) > 0 && <TableRow><TableCell colSpan={4} className="text-right text-muted-foreground">Sent back</TableCell><TableCell className="text-right tabular-nums text-muted-foreground">− {money(d.returned_total)}</TableCell></TableRow>}
              <TableRow><TableCell colSpan={4} className="text-right font-semibold">Total</TableCell><TableCell className="text-right font-semibold tabular-nums">{money(d.total)}</TableCell></TableRow>
            </TableBody>
          </Table>
        </section>
        <aside className="grid content-start gap-4 text-sm">
          <section className="grid gap-1 surface p-4">
            <p className="flex justify-between"><span>Total</span><b>{money(d.total)}</b></p>
            <p className="flex justify-between"><span>Paid</span><span>{money(d.amount_paid)}</span></p>
            <p className="flex justify-between"><span>We owe</span><b>{money(d.balance)}</b></p>
            {d.due_date && <p className="flex justify-between text-muted-foreground"><span>Due</span><span>{date(d.due_date)}</span></p>}
          </section>
          {d.payments.length > 0 && (
            <section className="surface p-4">
              <h2 className="mb-2 font-semibold">Payments</h2>
              <ul className="divide-y">
                {d.payments.map((x) => (
                  <li key={x.id} className="py-2">
                    <p className="flex justify-between"><span className={x.voided ? 'line-through' : ''}>{x.number}</span><span className="tabular-nums">{money(x.amount)}</span></p>
                    <span className="text-xs text-muted-foreground">{x.method}{x.reference && ` ${x.reference}`} · {dateTime(x.paid_at)}{x.voided && ' · void'}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">To undo a payment, void it from the supplier's statement.</p>
            </section>
          )}
          {d.returns.length > 0 && (
            <section className="surface p-4">
              <h2 className="mb-2 font-semibold">Sent back</h2>
              <ul className="divide-y">
                {d.returns.map((x) => (
                  <li key={x.id} className="grid gap-0.5 py-2">
                    <span className="flex justify-between"><b>{x.number}</b><span className="tabular-nums">− {money(x.value)}</span></span>
                    {x.lines.map((l, i) => <span key={i} className="text-xs">{l.quantity} × {l.name}</span>)}
                    {Number(x.refund_amount) > 0 && <span className="text-xs">{x.refund_method === 'Credit on another bill' ? `${money(x.refund_amount)} put as credit on other bills` : `They paid back ${money(x.refund_amount)} by ${x.refund_method}${x.refund_reference ? ` ${x.refund_reference}` : ''}`}</span>}
                    <span className="text-xs text-muted-foreground">{x.reason} · {x.returned_by_name} · {dateTime(x.returned_at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="grid gap-1 surface p-4 text-muted-foreground">
            {d.order_id && <Link to={`/shop/orders/${d.order_id}`} className="text-primary hover:underline">Against order {d.order_number} →</Link>}
            {d.received_by_name && <p>Received by {d.received_by_name}</p>}
            {d.notes && <p>{d.notes}</p>}
            {d.status === 'cancelled' && <p className="text-destructive">Cancelled {dateTime(d.cancelled_at)} by {d.cancelled_by_name}: {d.cancel_reason}</p>}
          </section>
        </aside>
      </div>
      {paying && <PaymentDialog paying title={`Pay for ${d.number}`} path={`/shop/purchases/${d.id}/pay/`} owed={Number(d.balance)} onClose={() => setPaying(false)} onDone={refresh} />}
      {sending && <SendBackDialog d={d} onClose={() => setSending(false)} onDone={refresh} />}
      {cancelling && <ReasonDialog title={`Cancel ${d.number}?`} action="Cancel delivery"
        text={Number(d.amount_paid) > 0 ? 'This delivery has payments. Void them first (on the supplier\'s statement), then cancel.' : 'Use this if it was entered by mistake. The parts come back off stock. If the supplier took parts back, use this too.'}
        onClose={() => setCancelling(false)} onConfirm={async (reason) => { await post(`/shop/purchases/${d.id}/cancel/`, { reason }); refresh() }} />}
      {labels && <PrintLabelsDialog onClose={closeLabels}
        items={d.lines.map((l) => ({ id: l.item_id, name: l.name, brand: l.brand, part_number: l.part_number, selling_price: l.selling_price, scan_code: l.scan_code, location: l.location, quantity: l.quantity }))} />}
    </>
  )
}

/** Parts going back to the supplier. Works out what comes off their bill and what they owe us back. */
function SendBackDialog({ d, onClose, onDone }: { d: Purchase; onClose: () => void; onDone: () => void }) {
  const open = d.lines.filter((l) => l.quantity > l.returned_quantity)
  const [qty, setQty] = useState<Record<number, number>>({})
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState('cash')
  const [reference, setReference] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const picked = open.filter((l) => (qty[l.id] ?? 0) > 0)
  const everything = open.every((l) => (qty[l.id] ?? 0) === l.quantity - l.returned_quantity)
  const value = everything ? Number(d.total) : Math.min(picked.reduce((a, l) => a + Number(l.unit_cost) * qty[l.id], 0), Number(d.total))
  const refund = Math.max(Number(d.amount_paid) - (Number(d.total) - value), 0)
  const offOwed = Math.min(value, Number(d.balance))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Send parts back to {d.supplier_name}</DialogTitle></DialogHeader>
        <div className="grid gap-3 text-sm">
          <ul className="divide-y rounded-lg border">
            {open.map((l) => {
              const left = Math.min(l.quantity - l.returned_quantity, l.in_stock)
              return (
                <li key={l.id} className="flex items-center justify-between gap-3 p-3">
                  <span className="min-w-0">
                    <span className="font-medium">{l.name}</span>
                    <span className="block text-xs text-muted-foreground">Got {l.quantity} at {money(l.unit_cost)} · {l.in_stock} in stock{l.returned_quantity > 0 && ` · ${l.returned_quantity} already back`}</span>
                    {left > 0 && <button type="button" className="text-xs text-primary hover:underline" onClick={() => setQty({ ...qty, [l.id]: left })}>All {left}</button>}
                  </span>
                  <Input type="number" min={0} max={left} inputMode="numeric" className="w-20 text-right" aria-label={`How many ${l.name} back`}
                    value={qty[l.id] ?? ''} placeholder="0" disabled={left <= 0}
                    onChange={(e) => setQty({ ...qty, [l.id]: Math.max(0, Math.min(left, Math.floor(Number(e.target.value) || 0))) })} />
                </li>
              )
            })}
          </ul>
          {errors.lines && <p className="text-destructive">{errors.lines}</p>}
          <Field label="Why is it going back?" htmlFor="sb-reason" error={errors.reason}>
            <Input id="sb-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. faulty, wrong part" />
          </Field>
          {picked.length > 0 && (
            <div className="grid gap-1 rounded-lg bg-muted/60 p-3">
              <p className="flex justify-between"><span>Worth</span><b className="tabular-nums">{money(value)}</b></p>
              {offOwed > 0 && <p className="flex justify-between"><span>Comes off what we owe them</span><span className="tabular-nums">{money(offOwed)}</span></p>}
              {refund > 0 ? <p className="flex justify-between text-base font-semibold"><span>They owe us back</span><span className="tabular-nums">{money(refund)}</span></p>
                : <p className="text-muted-foreground">Nothing for them to pay back.</p>}
            </div>
          )}
          {refund > 0 && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="They settle it by" htmlFor="sb-method" error={errors.method}>
                <NativeSelect id="sb-method" value={method} onChange={(e) => setMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  <option value="credit">Credit on our other bills</option>
                </NativeSelect>
              </Field>
              {method !== 'credit' && <Field label={method === 'mpesa' ? 'M-Pesa code' : 'Reference'} htmlFor="sb-ref" error={errors.reference}>
                <CodeInput id="sb-ref" mpesa={method === 'mpesa'} value={reference} onChange={setReference} />
              </Field>}
            </div>
          )}
          {errors.method && refund <= 0 && <p className="text-destructive">{errors.method}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !picked.length || !reason.trim() || (refund > 0 && method === 'mpesa' && !reference.trim())} onClick={() => run(async () => {
            setErrors({})
            try {
              await post(`/shop/purchases/${d.id}/return/`, {
                reason, lines: picked.map((l) => ({ purchase_line_id: l.id, quantity: qty[l.id] })),
                refund: refund > 0 ? { method, reference: cleanCode(reference, method === 'mpesa') } : undefined,
              })
              toast.success('Sent back. Stock updated.')
              onDone()
              onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Send back</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
