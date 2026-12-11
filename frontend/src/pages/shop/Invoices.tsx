import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Ban, Plus, Undo2, Wallet } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { EmptyState, Loading, PageHeader, Pager } from '@/components/common'
import { A4Document, DocActions } from '@/components/shop/DocPaper'
import { ReturnDialog } from '@/components/shop/ReturnDialog'
import { FilterTabs, PayBadge, PaymentDialog, ReasonDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, post, qs } from '@/lib/api'
import { date, dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { SaleDetail, SaleRow } from '@/lib/shop'
import { useShopOwner } from '@/hooks/useShopOwner'

export function InvoiceList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', status: params.get('status') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'sales', q], queryFn: () => get<Paginated<SaleRow>>(`/shop/sales/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Sales & invoices" description="Every sale is an invoice. Unpaid ones stay on the customer's account."
        actions={<Button render={<Link to="/shop/sale" />}><Plus /> New sale</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Number, customer, phone" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search sales" />
        <FilterTabs options={[{ key: '', label: 'All' }, { key: 'owing', label: 'Owing' }, { key: 'overdue', label: 'Overdue' }, { key: 'paid', label: 'Paid' }, { key: 'cancelled', label: 'Cancelled' }]} />
        <div className="flex items-center gap-1 text-sm">
          <Input type="date" className="w-36" value={q.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <span>–</span>
          <Input type="date" className="w-36" value={q.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
        </div>
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Sale</TableHead><TableHead>Customer</TableHead><TableHead className="text-right">Total</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Balance</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((s) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => navigate(`/shop/invoices/${s.id}`)}>
                  <TableCell><span className="font-mono text-sm">{s.number}</span><span className="block text-xs text-muted-foreground">{dateTime(s.sold_at)}</span></TableCell>
                  <TableCell>{s.customer_display}{s.due_date && Number(s.balance) > 0 && <span className="block text-xs text-muted-foreground">Due {date(s.due_date)}</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(s.total)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{Number(s.balance) ? money(s.balance) : '—'}</TableCell>
                  <TableCell><PayBadge status={s.payment_status} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No sales here" action={<Button render={<Link to="/shop/sale" />}><Plus /> New sale</Button>} />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

export function InvoiceDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const qc = useQueryClient()
  const sale = useQuery({ queryKey: ['shop', 'sale', id], queryFn: () => get<SaleDetail>(`/shop/sales/${id}/`) })
  const [paying, setPaying] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [returning, setReturning] = useState(false)
  if (sale.isLoading) return <Loading />
  const s = sale.data
  if (!s) return <p className="text-sm text-muted-foreground">Sale not found.</p>
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  const live = s.status === 'completed'
  const canReturn = live && !s.agent_open && s.lines.some((l) => l.quantity > l.returned_quantity)
  return (
    <>
      <Link to="/shop/invoices" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Sales</Link>
      <PageHeader title={s.number} description={<span className="flex flex-wrap items-center gap-2">{dateTime(s.sold_at)} · {s.customer_display} <PayBadge status={s.payment_status} /></span>}
        actions={<>
          {live && Number(s.balance) > 0 && <Button onClick={() => setPaying(true)}><Wallet /> Record payment</Button>}
          {canReturn && <Button variant="outline" onClick={() => setReturning(true)}><Undo2 /> Return parts</Button>}
          {live && owner && !s.returns.length && <Button variant="ghost" onClick={() => setCancelling(true)}><Ban /> Cancel sale</Button>}
        </>} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid content-start gap-4">
          <DocActions doc={s.document} />
          <div className="overflow-x-auto rounded-xl border bg-white p-6 shadow-sm"><A4Document doc={s.document} /></div>
        </div>
        <aside className="grid content-start gap-4 text-sm">
          <section className="grid gap-1 surface p-4">
            <h2 className="mb-1 font-semibold">Money</h2>
            {Number(s.returned_total) > 0 && <>
              <p className="flex justify-between text-muted-foreground"><span>Sold for</span><span>{money(Number(s.total) + Number(s.returned_total))}</span></p>
              <p className="flex justify-between text-muted-foreground"><span>Returned</span><span>− {money(s.returned_total)}</span></p>
            </>}
            <p className="flex justify-between"><span>Total</span><b>{money(s.total)}</b></p>
            <p className="flex justify-between"><span>Paid</span><span>{money(s.amount_paid)}</span></p>
            <p className="flex justify-between"><span>Balance</span><b>{money(s.balance)}</b></p>
            {s.due_date && <p className="flex justify-between text-muted-foreground"><span>Due</span><span>{date(s.due_date)}</span></p>}
            {s.profit !== undefined && <>
            <p className="mt-2 flex justify-between border-t pt-2 text-muted-foreground"><span>Cost of parts</span><span>{money(s.cost_total)}</span></p>
            <p className="flex justify-between"><span>Profit</span><b className="text-emerald-700">{money(s.profit)}</b></p>
            </>}
          </section>
          {s.receipts.length > 0 && (
            <section className="surface p-4">
              <h2 className="mb-2 font-semibold">Payments</h2>
              <ul className="divide-y">
                {s.receipts.map((r) => (
                  <li key={r.id} className="py-2">
                    <Link to={`/shop/receipts/${r.id}`} className="flex justify-between hover:underline">
                      <span className={r.voided ? 'line-through' : ''}>{r.number}</span><span className="tabular-nums">{money(r.amount)}</span>
                    </Link>
                    <span className="text-xs text-muted-foreground">{r.method}{r.reference && ` ${r.reference}`} · {dateTime(r.received_at)}{r.voided && ' · void'}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {s.returns.length > 0 && (
            <section className="surface p-4">
              <h2 className="mb-2 font-semibold">Returns</h2>
              <ul className="divide-y">
                {s.returns.map((r) => (
                  <li key={r.id} className="grid gap-0.5 py-2">
                    <span className="flex justify-between"><b>{r.number}</b><span className="tabular-nums">− {money(r.value)}</span></span>
                    {r.lines.map((l, i) => <span key={i} className="text-xs">{l.quantity} × {l.description}{!l.restock && <span className="text-amber-700"> (damaged)</span>}</span>)}
                    {Number(r.refund_amount) > 0 && <span className="text-xs">Paid back {money(r.refund_amount)} by {r.refund_method}{r.refund_reference && ` ${r.refund_reference}`}</span>}
                    <span className="text-xs text-muted-foreground">{r.reason} · {r.returned_by_name} · {dateTime(r.returned_at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {s.agent_open && live && <p className="text-xs text-muted-foreground">Sold by an agent who isn't checked in yet. Parts can be returned after check-in.</p>}
          <section className="grid gap-1 surface p-4 text-muted-foreground">
            {s.sold_by_name && <p>Sold by {s.sold_by_name}</p>}
            {s.quotation_number && <p>From quotation {s.quotation_number}</p>}
            {s.customer_id && <Link to={`/shop/customers/${s.customer_id}`} className="text-primary hover:underline">Customer account →</Link>}
            {s.status === 'cancelled' && <p className="text-destructive">Cancelled {dateTime(s.cancelled_at)} by {s.cancelled_by_name}: {s.cancel_reason}</p>}
          </section>
        </aside>
      </div>
      {paying && <PaymentDialog title={`Payment for ${s.number}`} path={`/shop/sales/${s.id}/pay/`} owed={Number(s.balance)} onClose={() => setPaying(false)} onDone={refresh} />}
      {returning && <ReturnDialog sale={s} onClose={() => setReturning(false)} onDone={refresh} />}
      {cancelling && <ReasonDialog title={`Cancel ${s.number}?`} action="Cancel sale"
        text={Number(s.amount_paid) > 0 ? 'This sale has payments. Void its receipts first (open each payment and void it), then cancel.' : 'The parts go back into stock. The number stays, marked cancelled.'}
        onClose={() => setCancelling(false)} onConfirm={async (reason) => { await post(`/shop/sales/${s.id}/cancel/`, { reason }); refresh() }} />}
    </>
  )
}
