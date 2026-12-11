import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { EmptyState, Loading, PageHeader, Pager } from '@/components/common'
import { useListParams } from '@/components/shop/ShopBits'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ReturnRow } from '@/lib/shop'

export default function Returns() {
  const { params, set, page } = useListParams()
  const q = { search: params.get('search') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'returns', q], queryFn: () => get<Paginated<ReturnRow>>(`/shop/returns/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <PageHeader title="Returns" description="Parts customers brought back. To return parts, open the sale and press Return parts." />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-64" placeholder="Return or sale number, customer" defaultValue={q.search} key={q.search} aria-label="Search returns"
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} />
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
              <TableHead>Return</TableHead><TableHead>What came back</TableHead><TableHead className="text-right">Worth</TableHead>
              <TableHead className="text-right">Paid back</TableHead><TableHead className="hidden lg:table-cell">Why</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link to={`/shop/invoices/${r.sale_id}`} className="font-medium hover:underline">{r.number}</Link>
                    <span className="block text-xs text-muted-foreground">{r.sale_number} · {r.customer_display}</span>
                    <span className="block text-xs text-muted-foreground">{dateTime(r.returned_at)} · {r.returned_by_name}</span>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {r.lines.map((l, i) => <span key={i} className="block">{l.quantity} × {l.description}{!l.restock && <span className="text-amber-700"> (damaged)</span>}</span>)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(r.value)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(r.refund_amount) ? <>{money(r.refund_amount)}<span className="block text-xs text-muted-foreground">{r.refund_method} {r.refund_reference}</span></> : '—'}</TableCell>
                  <TableCell className="hidden max-w-60 whitespace-normal text-muted-foreground lg:table-cell">{r.reason}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No returns" />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}
