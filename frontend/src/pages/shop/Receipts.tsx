import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Ban } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { EmptyState, Loading, NativeSelect, PageHeader, Pager } from '@/components/common'
import { A4Document, DocActions } from '@/components/shop/DocPaper'
import { ReasonDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, post, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import { PAYMENT_METHODS, type ReceiptRow } from '@/lib/shop'
import { useShopOwner } from '@/hooks/useShopOwner'

export function ReceiptList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', method: params.get('method') ?? '', voided: params.get('voided') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'receipts', q], queryFn: () => get<Paginated<ReceiptRow>>(`/shop/receipts/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Receipts" description="Every payment received, with its receipt number." />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Number, M-Pesa code, customer" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search receipts" />
        <NativeSelect className="w-40" value={q.method} onChange={(e) => set('method', e.target.value)} aria-label="Method">
          <option value="">All methods</option>
          {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </NativeSelect>
        <div className="flex items-center gap-1 text-sm">
          <Input type="date" className="w-36" value={q.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <span>–</span>
          <Input type="date" className="w-36" value={q.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={q.voided === '1'} onChange={(e) => set('voided', e.target.checked ? '1' : '')} /> Voided only</label>
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Receipt</TableHead><TableHead>From</TableHead><TableHead>Method</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/shop/receipts/${r.id}`)}>
                  <TableCell><span className="font-mono text-sm">{r.number}</span><span className="block text-xs text-muted-foreground">{dateTime(r.received_at)}</span></TableCell>
                  <TableCell>{r.customer_display || 'Walk-in'}<span className="block text-xs text-muted-foreground">{r.applied_to.map((a) => a.number).join(', ')}</span></TableCell>
                  <TableCell>{r.method_display}{r.reference && <span className="block font-mono text-xs text-muted-foreground">{r.reference}</span>}</TableCell>
                  <TableCell className={`text-right tabular-nums ${r.voided_at ? 'line-through text-muted-foreground' : ''}`}>{money(r.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No receipts here" />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

export function ReceiptDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const qc = useQueryClient()
  const r = useQuery({ queryKey: ['shop', 'receipt', id], queryFn: () => get<ReceiptRow>(`/shop/receipts/${id}/`) })
  const [voiding, setVoiding] = useState(false)
  if (r.isLoading) return <Loading />
  const d = r.data
  if (!d?.document) return <p className="text-sm text-muted-foreground">Receipt not found.</p>
  return (
    <>
      <Link to="/shop/receipts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Receipts</Link>
      <PageHeader title={d.number} description={`${dateTime(d.received_at)} · ${money(d.amount)} by ${d.method_display}${d.received_by_name ? ` · received by ${d.received_by_name}` : ''}`}
        actions={!d.voided_at && owner && <Button variant="ghost" onClick={() => setVoiding(true)}><Ban /> Void</Button>} />
      {d.voided_at && <p className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">Voided {dateTime(d.voided_at)}: {d.void_reason}</p>}
      <div className="grid max-w-3xl gap-4">
        <DocActions doc={d.document} />
        <div className="overflow-x-auto rounded-xl border bg-white p-6 shadow-sm"><A4Document doc={d.document} /></div>
        <p className="text-sm">For: {d.applied_to.map((a) => <Link key={a.sale_id} to={`/shop/invoices/${a.sale_id}`} className="mr-3 font-mono text-primary hover:underline">{a.number}</Link>)}</p>
      </div>
      {voiding && <ReasonDialog title={`Void ${d.number}?`} action="Void receipt"
        text="Use this for a mistake (wrong amount, recorded twice, money given back). The money comes off the sales it paid, so they show as owing again."
        onClose={() => setVoiding(false)}
        onConfirm={async (reason) => { await post(`/shop/receipts/${d.id}/void/`, { reason }); qc.invalidateQueries({ queryKey: ['shop'] }) }} />}
    </>
  )
}
