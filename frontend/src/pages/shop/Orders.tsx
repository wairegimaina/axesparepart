import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Ban, Pencil, Plus, Trash2, Truck } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, Pager, useBusy } from '@/components/common'
import { A4Document, DocActions } from '@/components/shop/DocPaper'
import { FilterTabs, useListParams } from '@/components/shop/ShopBits'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { date, dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { OrderDetail, OrderRow, ShopItem, ShopSupplier } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { NewSupplierDialog } from './Suppliers'

function OrderStatus({ o }: { o: Pick<OrderRow, 'status' | 'status_display' | 'part_received'> }) {
  const label = o.part_received ? 'Part received' : o.status_display
  return <Badge variant="outline" className={cn(o.status === 'received' && 'border-emerald-300 bg-emerald-50 text-emerald-800',
    o.status === 'open' && 'border-amber-300 bg-amber-50 text-amber-800', o.status === 'cancelled' && 'text-muted-foreground')}>{label}</Badge>
}

export function OrderList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', status: params.get('status') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'orders', q], queryFn: () => get<Paginated<OrderRow>>(`/shop/orders/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Purchase orders" description="What you've asked suppliers for. Send it by WhatsApp, then receive the delivery against it."
        actions={<Button render={<Link to="/shop/orders/new" />}><Plus /> New order</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Number, supplier, part" defaultValue={q.search} key={q.search} aria-label="Search orders"
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} />
        <FilterTabs options={[{ key: '', label: 'All' }, { key: 'open', label: 'Waiting' }, { key: 'received', label: 'Received' }, { key: 'cancelled', label: 'Closed' }]} />
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Supplier</TableHead><TableHead className="hidden sm:table-cell">Expected</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((o) => (
                <TableRow key={o.id} className="cursor-pointer" onClick={() => navigate(`/shop/orders/${o.id}`)}>
                  <TableCell><span className="font-mono text-sm">{o.number}</span><span className="block text-xs text-muted-foreground">{date(o.created_at)}</span></TableCell>
                  <TableCell>{o.supplier_name}</TableCell>
                  <TableCell className="hidden sm:table-cell">{o.expected_on ? date(o.expected_on) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(o.total)}</TableCell>
                  <TableCell><OrderStatus o={o} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No orders here" action={<Button render={<Link to="/shop/orders/new" />}><Plus /> New order</Button>} />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

interface OLine { key: string; item_id: number | null; description: string; part_number: string; quantity: number; unit_cost: string; stock: number | null }
interface Suggestion { item_id: number; name: string; part_number: string; in_stock: number; reorder_level: number; quantity: number; unit_cost: string; from_this_supplier: boolean; bought_before: boolean }
let seq = 0

export function OrderForm() {
  const { id } = useParams()
  const existing = useQuery({ queryKey: ['shop', 'order', id], queryFn: () => get<OrderDetail>(`/shop/orders/${id}/`), enabled: !!id })
  if (id && existing.isLoading) return <Loading />
  return <OrderEditor order={existing.data} />
}

function OrderEditor({ order }: { order?: OrderDetail }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const suppliers = useQuery({ queryKey: ['shop', 'suppliers', 'all'], queryFn: () => get<Paginated<ShopSupplier>>('/shop/suppliers/?page_size=200') })
  const [supplierId, setSupplierId] = useState(order ? String(order.supplier_id) : params.get('supplier') ?? '')
  const [addingSupplier, setAddingSupplier] = useState(false)
  const [expected, setExpected] = useState(order?.expected_on ?? '')
  const [notes, setNotes] = useState(order?.notes ?? '')
  const [lines, setLines] = useState<OLine[]>(() => order?.lines.map((l) => ({ key: `o${++seq}`, item_id: l.item_id, description: l.description, part_number: l.part_number, quantity: l.quantity, unit_cost: l.unit_cost, stock: null })) ?? [])
  const [search, setSearch] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const results = useQuery({
    queryKey: ['shop', 'items', 'pick', search],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ search, page_size: 8 })}`),
    enabled: search.trim().length >= 2,
  })
  const addItem = (i: { id: number; name: string; part_number: string; cost_price?: string; unit_cost?: string; quantity?: number; stock?: number }, qty = 1) => {
    setLines((cur) => cur.some((l) => l.item_id === i.id) ? cur : [...cur, {
      key: `o${++seq}`, item_id: i.id, description: i.name, part_number: i.part_number, quantity: qty,
      unit_cost: (i.unit_cost ?? i.cost_price) && Number(i.unit_cost ?? i.cost_price) ? (i.unit_cost ?? i.cost_price)! : '', stock: i.stock ?? null,
    }])
    setSearch('')
  }
  const addLow = async () => {
    const sug = await get<Suggestion[]>(`/shop/orders/reorder/${qs({ supplier: supplierId })}`)
    const pick = sug.some((s) => s.from_this_supplier) ? sug.filter((s) => s.from_this_supplier) : sug
    if (!pick.length) { toast.info('Nothing is low on stock. Set reorder levels on parts to use this.'); return }
    pick.forEach((s) => addItem({ id: s.item_id, name: s.name, part_number: s.part_number, unit_cost: s.unit_cost, stock: s.in_stock }, s.quantity))
    toast.success(`Added ${pick.length} low-stock part${pick.length === 1 ? '' : 's'}${sug.some((s) => s.from_this_supplier) ? ' you last bought from this supplier' : ''}`)
  }
  const set = (key: string, p: Partial<OLine>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...p } : l)))
  const total = lines.reduce((a, l) => a + Number(l.unit_cost || 0) * l.quantity, 0)
  const save = () => run(async () => {
    setErrors({})
    const body = { supplier_id: Number(supplierId), expected_on: expected || null, notes,
      lines: lines.map((l) => ({ item_id: l.item_id, description: l.description, part_number: l.part_number, quantity: l.quantity, unit_cost: l.unit_cost })) }
    try {
      const o = order ? await patch<OrderDetail>(`/shop/orders/${order.id}/`, body) : await post<OrderDetail>('/shop/orders/', body)
      qc.invalidateQueries({ queryKey: ['shop'] })
      toast.success(order ? 'Order saved' : `${o.number} made. Send it to the supplier.`)
      navigate(`/shop/orders/${o.id}`, { replace: true })
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })
  return (
    <>
      <Link to="/shop/orders" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Purchase orders</Link>
      <PageHeader title={order ? `Edit ${order.number}` : 'New purchase order'} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="grid content-start gap-3 surface p-4">
          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-60 flex-1">
              <Input placeholder="Search a part, or type a new one" aria-label="Add part" value={search} onChange={(e) => setSearch(e.target.value)} />
              {search.trim().length >= 2 && (
                <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 divide-y overflow-y-auto rounded-lg border bg-popover shadow-lg">
                  {results.data?.results.map((i) => (
                    <li key={i.id}>
                      <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => addItem({ ...i, stock: i.quantity })}>
                        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{i.name}</span><span className="block text-xs text-muted-foreground">{i.part_number}</span></span>
                        <span className="text-right text-xs text-muted-foreground">{i.quantity} in stock<br />cost {money(i.cost_price)}</span>
                      </button>
                    </li>
                  ))}
                  <li><button type="button" className="w-full px-3 py-2 text-left text-sm text-primary hover:bg-muted" onClick={() => { setLines([...lines, { key: `o${++seq}`, item_id: null, description: search.trim(), part_number: '', quantity: 1, unit_cost: '', stock: null }]); setSearch('') }}>
                    <Plus className="mr-1 inline size-4" /> Order "{search.trim()}" (not in the shop yet)
                  </button></li>
                </ul>
              )}
            </div>
            <Button variant="outline" onClick={addLow}><AlertTriangle /> Add low-stock parts</Button>
          </div>
          {lines.length === 0 ? <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Search for parts to order, or add everything that's low on stock.</p> : (
            <ul className="divide-y rounded-lg border">
              {lines.map((l) => (
                <li key={l.key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_90px_120px_auto] sm:items-center">
                  <div className="min-w-0">
                    {l.item_id ? <p className="font-medium">{l.description}</p>
                      : <Input value={l.description} aria-label="Part name" onChange={(e) => set(l.key, { description: e.target.value })} />}
                    <p className="text-xs text-muted-foreground">{[l.part_number, l.stock !== null && `${l.stock} in stock`, !l.item_id && 'New part'].filter(Boolean).join(' · ')}</p>
                  </div>
                  <Input type="number" min={1} inputMode="numeric" aria-label={`Quantity of ${l.description}`} value={l.quantity} onChange={(e) => set(l.key, { quantity: Math.max(1, Number(e.target.value) || 1) })} />
                  <Input type="number" min={0} step="any" inputMode="decimal" placeholder="Price each" aria-label={`Price of ${l.description}`} value={l.unit_cost} onChange={(e) => set(l.key, { unit_cost: e.target.value })} />
                  <Button size="icon" variant="ghost" aria-label={`Remove ${l.description}`} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 /></Button>
                </li>
              ))}
            </ul>
          )}
          {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
        </section>
        <aside className="grid content-start gap-3 surface p-4">
          <Field label="Supplier" htmlFor="po-sup" error={errors.supplier}>
            <div className="flex gap-2">
              <NativeSelect id="po-sup" className="flex-1" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">Choose…</option>
                {suppliers.data?.results.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
              <Button type="button" variant="outline" size="icon" aria-label="New supplier" onClick={() => setAddingSupplier(true)}><Plus /></Button>
            </div>
          </Field>
          <Field label="Expected by (optional)" htmlFor="po-exp"><Input id="po-exp" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
          <Field label="Note to the supplier" htmlFor="po-notes"><Input id="po-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. deliver to the shop, call before" /></Field>
          <p className="flex justify-between border-t pt-3 text-lg font-semibold"><span>Total</span><span className="tabular-nums">{money(total)}</span></p>
          <Button size="lg" disabled={busy || !supplierId || !lines.length} onClick={save}>{order ? 'Save order' : 'Make order'}</Button>
        </aside>
      </div>
      {addingSupplier && <NewSupplierDialog onClose={() => setAddingSupplier(false)} onCreated={(s) => { qc.invalidateQueries({ queryKey: ['shop', 'suppliers'] }); setSupplierId(String(s.id)) }} />}
    </>
  )
}

export function OrderPage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const o = useQuery({ queryKey: ['shop', 'order', id], queryFn: () => get<OrderDetail>(`/shop/orders/${id}/`) })
  const [busy, run] = useBusy()
  if (o.isLoading) return <Loading />
  const d = o.data
  if (!d) return <p className="text-sm text-muted-foreground">Order not found.</p>
  const open = d.status === 'open'
  return (
    <>
      <Link to="/shop/orders" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Purchase orders</Link>
      <PageHeader title={d.number} description={<span className="flex flex-wrap items-center gap-2">{dateTime(d.created_at)} · <Link to={`/shop/suppliers/${d.supplier_id}`} className="hover:underline">{d.supplier_name}</Link> <OrderStatus o={d} /></span>}
        actions={open && <>
          <Button render={<Link to={`/shop/purchases/new?order=${d.id}`} />}><Truck /> Receive delivery</Button>
          {!d.deliveries.length && <Button variant="outline" render={<Link to={`/shop/orders/${d.id}/edit`} />}><Pencil /> Edit</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => window.confirm(`Close ${d.number}? Use this when the rest isn't coming.`) && run(async () => { await post(`/shop/orders/${d.id}/close/`); qc.invalidateQueries({ queryKey: ['shop'] }); toast.success('Order closed') })}><Ban /> Close</Button>
        </>} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid content-start gap-4">
          <DocActions doc={d.document} phone={d.supplier_phone} />
          <div className="overflow-x-auto rounded-xl border bg-white p-6 shadow-sm"><A4Document doc={d.document} /></div>
        </div>
        <aside className="grid content-start gap-4 text-sm">
          <section className="surface p-4">
            <h2 className="mb-2 font-semibold">Received so far</h2>
            <ul className="divide-y">
              {d.lines.map((l) => (
                <li key={l.id} className="flex justify-between gap-3 py-1.5">
                  <span className="min-w-0">{l.description}</span>
                  <span className={cn('shrink-0 tabular-nums', l.received >= l.quantity ? 'text-emerald-700' : l.received ? 'text-amber-700' : 'text-muted-foreground')}>{l.received} / {l.quantity}</span>
                </li>
              ))}
            </ul>
          </section>
          {d.deliveries.length > 0 && (
            <section className="surface p-4">
              <h2 className="mb-2 font-semibold">Deliveries</h2>
              {d.deliveries.map((p) => (
                <Link key={p.id} to={`/shop/purchases/${p.id}`} className={cn('flex justify-between py-1 hover:underline', p.status === 'cancelled' && 'line-through')}>
                  <span>{p.number} · {date(p.received_on)}</span><span className="tabular-nums">{money(p.total)}</span>
                </Link>
              ))}
            </section>
          )}
          <section className="grid gap-1 surface p-4 text-muted-foreground">
            {d.created_by_name && <p>Made by {d.created_by_name}</p>}
            {d.expected_on && <p>Expected by {date(d.expected_on)}</p>}
            {!d.supplier_phone && <p className="text-amber-700">This supplier has no phone number, so WhatsApp won't know where to send it.</p>}
          </section>
        </aside>
      </div>
    </>
  )
}
