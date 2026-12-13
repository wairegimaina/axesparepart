import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Download } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EmptyState, Loading, PageHeader, StatCard, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, qs } from '@/lib/api'
import { date, money } from '@/lib/format'
import { downloadFile, PAYMENT_METHODS } from '@/lib/shop'
import { cn } from '@/lib/utils'

interface Report {
  from: string
  to: string
  summary: Record<'revenue' | 'discounts' | 'cost' | 'gross_profit' | 'margin' | 'agent_revenue' | 'shop_revenue' | 'expenses' | 'commission' | 'loyalty_paid' | 'shortages' | 'till_difference' | 'returns_value' | 'refunds' | 'net_profit', string> & { sales_count: number; returns_count: number }
  money_in: { by_method: Record<string, string>; total: string }
  expenses: { category: string; label: string; amount: string }[]
  now: Record<'customers_owe' | 'customers_overdue' | 'we_owe_suppliers' | 'stock_value_cost' | 'stock_value_retail' | 'unpaid_stock', string> & { parts_in_stock: number; low_stock: number; agents_out: number }
  daily: { date: string; sales: number; revenue: string; profit: string; money_in: string; expenses: string }[]
  parts: { item_id: number | null; code: string; name: string; part_number: string; quantity: number; revenue: string; cost: string; profit: string; margin: string; in_stock: number | null }[]
  slow: { item_id: number; code: string; name: string; quantity: number; value: string; last_sold: string | null }[]
  agents: { agent_id: number; name: string; sales: number; revenue: string; discounts: string; days: number; commission: string; short_days: number; stock_short: string; cash_short: string }[]
  staff: { user_id: number; name: string; sales: number; revenue: string; discounts: string }[]
  customers: { customer_id: number; name: string; sales: number; revenue: string; owes: string }[]
}

const iso = (d: Date) => d.toLocaleDateString('en-CA')
function presets() {
  const t = new Date()
  const day = (n: number) => new Date(t.getFullYear(), t.getMonth(), t.getDate() + n)
  const monday = day(-((t.getDay() + 6) % 7))
  return [
    { key: 'today', label: 'Today', from: iso(t), to: iso(t) },
    { key: 'yesterday', label: 'Yesterday', from: iso(day(-1)), to: iso(day(-1)) },
    { key: 'week', label: 'This week', from: iso(monday), to: iso(t) },
    { key: 'month', label: 'This month', from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) },
    { key: 'last_month', label: 'Last month', from: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: iso(new Date(t.getFullYear(), t.getMonth(), 0)) },
    { key: 'year', label: 'This year', from: iso(new Date(t.getFullYear(), 0, 1)), to: iso(t) },
  ]
}

const TABS = [
  { key: 'overview', label: 'Overview' }, { key: 'parts', label: 'Parts' }, { key: 'slow', label: 'Not selling' },
  { key: 'agents', label: 'Agents' }, { key: 'staff', label: 'Staff' }, { key: 'customers', label: 'Customers' },
] as const

export default function Reports() {
  const [params, setParams] = useSearchParams()
  const [list] = useState(presets)
  const month = list.find((p) => p.key === 'month')!
  const from = params.get('from') ?? month.from
  const to = params.get('to') ?? month.to
  const tab = params.get('tab') ?? 'overview'
  const set = (p: Record<string, string>) => setParams({ ...Object.fromEntries(params), ...p }, { replace: true })
  const rep = useQuery({ queryKey: ['shop', 'report', from, to], queryFn: () => get<Report>(`/shop/reports/${qs({ from, to })}`), placeholderData: (p) => p })
  const [busy, run] = useBusy()
  return (
    <>
      <PageHeader title="Reports" description="How the shop is doing. Profit counts sales made in the period; 'now' figures are as of today."
        actions={<Button variant="outline" disabled={busy} onClick={() => run(() => downloadFile(`/shop/reports/export/${qs({ from, to })}`, `axe-shop-report-${from}-to-${to}.xlsx`))}><Download /> Excel</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-lg border bg-card p-0.5 text-sm">
          {list.map((p) => (
            <button key={p.key} type="button" onClick={() => set({ from: p.from, to: p.to })}
              className={cn('rounded-md px-3 py-1.5', from === p.from && to === p.to ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>{p.label}</button>
          ))}
        </div>
        <div className="flex items-center gap-1 text-sm">
          <Input type="date" className="w-36" value={from} onChange={(e) => e.target.value && set({ from: e.target.value })} aria-label="From" />
          <span>–</span>
          <Input type="date" className="w-36" value={to} onChange={(e) => e.target.value && set({ to: e.target.value })} aria-label="To" />
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-1 border-b">
        {TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => set({ tab: t.key })}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm', tab === t.key ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{t.label}</button>
        ))}
      </div>
      {rep.isLoading ? <Loading /> : rep.error ? <p className="text-sm text-destructive">{(rep.error as Error).message}</p> : rep.data && (
        <div className={cn(rep.isFetching && 'opacity-60 transition-opacity')}>
          {tab === 'overview' && <Overview r={rep.data} />}
          {tab === 'parts' && <Parts r={rep.data} />}
          {tab === 'slow' && <Slow r={rep.data} />}
          {tab === 'agents' && <Agents r={rep.data} />}
          {tab === 'staff' && <Simple rows={rep.data.staff.map((x) => ({ key: x.user_id, name: x.name, sales: x.sales, revenue: x.revenue, extra: x.discounts }))} who="Staff member" extra="Discounts" empty="No counter sales in this period." />}
          {tab === 'customers' && <Simple rows={rep.data.customers.map((x) => ({ key: x.customer_id, name: x.name, sales: x.sales, revenue: x.revenue, extra: x.owes, to: `/shop/customers/${x.customer_id}` }))} who="Customer" extra="Owes now" empty="No sales to saved customers in this period." />}
        </div>
      )}
    </>
  )
}

function Line({ label, value, strong, minus, hint }: { label: string; value: string | number; strong?: boolean; minus?: boolean; hint?: string }) {
  return (
    <p className={cn('flex justify-between gap-3 py-1', strong && 'border-t pt-2 font-semibold')}>
      <span>{label}{hint && <span className="block text-xs font-normal text-muted-foreground">{hint}</span>}</span>
      <span className="tabular-nums">{minus && Number(value) ? '−' : ''}{money(value)}</span>
    </p>
  )
}

function Overview({ r }: { r: Report }) {
  const s = r.summary
  const n = r.now
  const net = Number(s.net_profit)
  const chart = r.daily.map((d) => ({ day: d.date.slice(5), Sales: Number(d.revenue), Profit: Number(d.profit) }))
  const methodLabel = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.value, m.label]))
  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Sales" value={money(s.revenue)} hint={`${s.sales_count} sales · ${money(s.agent_revenue)} by agents`} />
        <StatCard label="Gross profit" value={money(s.gross_profit)} hint={`${s.margin}% margin`} />
        <StatCard label="Net profit" value={money(s.net_profit)} tone={net < 0 ? 'warn' : undefined} hint="After expenses, commission, loyalty and shortages" />
        <StatCard label="Money in" value={money(r.money_in.total)} hint="All payments received" />
      </div>
      {r.daily.length > 1 && (
        <section className="surface p-4">
          <h2 className="mb-3 font-semibold">Sales and profit by day</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ left: 8, right: 8 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={12} interval="preserveStartEnd" />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={56} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
                <Tooltip formatter={(v) => money(Number(v))} />
                <Bar dataKey="Sales" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={28} />
                <Bar dataKey="Profit" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="surface p-4 text-sm">
          <h2 className="mb-2 font-semibold">Profit and loss</h2>
          <Line label="Sales" value={s.revenue} hint={[Number(s.discounts) && `after ${money(s.discounts)} discounts`, s.returns_count && `${s.returns_count} return${s.returns_count === 1 ? '' : 's'} (${money(s.returns_value)}) taken off`].filter(Boolean).join(' · ') || undefined} />
          <Line label="Cost of parts sold" value={s.cost} minus />
          <Line label="Gross profit" value={s.gross_profit} strong />
          <Line label="Expenses" value={s.expenses} minus />
          <Line label="Agent commission" value={s.commission} minus />
          <Line label="Mechanic loyalty paid" value={s.loyalty_paid ?? '0'} minus />
          <Line label="Agent shortages" value={s.shortages} minus />
          {Number(s.till_difference) !== 0 && <p className="flex justify-between gap-3 py-1"><span>Counter cash {Number(s.till_difference) < 0 ? 'short' : 'over'}</span><span className="tabular-nums">{Number(s.till_difference) < 0 ? '−' : '+'}{money(Math.abs(Number(s.till_difference)))}</span></p>}
          <p className={cn('mt-1 flex justify-between border-t-2 pt-2 text-base font-bold', net < 0 && 'text-destructive')}><span>Net profit</span><span className="tabular-nums">{money(s.net_profit)}</span></p>
        </section>
        <section className="surface p-4 text-sm">
          <h2 className="mb-2 font-semibold">Money in</h2>
          {Object.entries(r.money_in.by_method).length ? Object.entries(r.money_in.by_method).map(([k, v]) => <Line key={k} label={methodLabel[k] ?? k} value={v} />)
            : <p className="text-muted-foreground">No payments in this period.</p>}
          {Number(s.refunds) > 0 && <p className="py-1 text-xs text-muted-foreground">After {money(s.refunds)} paid back on returns</p>}
          <Line label="Total" value={r.money_in.total} strong />
          <h2 className="mt-4 mb-2 font-semibold">Expenses</h2>
          {r.expenses.length ? r.expenses.map((e) => <Line key={e.category} label={e.label} value={e.amount} />) : <p className="text-muted-foreground">None recorded. <Link className="text-primary underline" to="/shop/expenses">Add expenses</Link></p>}
        </section>
        <section className="surface p-4 text-sm">
          <h2 className="mb-2 font-semibold">Right now</h2>
          <Link to="/shop/customers?view=owing" className="block hover:underline"><Line label="Customers owe us" value={n.customers_owe} hint={Number(n.customers_overdue) ? `${money(n.customers_overdue)} overdue` : undefined} /></Link>
          <Link to="/shop/suppliers?view=owe" className="block hover:underline"><Line label="We owe suppliers" value={n.we_owe_suppliers} /></Link>
          <Line label="Stock value at cost" value={n.stock_value_cost} hint={`${n.parts_in_stock} parts in stock`} />
          <Line label="Stock value at selling price" value={n.stock_value_retail} />
          <Line label="Stock not yet paid for" value={n.unpaid_stock} />
          <p className="mt-2 text-muted-foreground">
            {n.low_stock > 0 && <Link className="mr-3 text-amber-700 underline" to="/shop/inventory?filter=low">{n.low_stock} low on stock</Link>}
            {n.agents_out > 0 && <Link className="underline" to="/shop/agents">{n.agents_out} agent{n.agents_out === 1 ? '' : 's'} out with stock</Link>}
          </p>
        </section>
      </div>
    </div>
  )
}

function Parts({ r }: { r: Report }) {
  const [sort, setSort] = useState<'revenue' | 'profit' | 'quantity' | 'margin'>('revenue')
  if (!r.parts.length) return <EmptyState title="No parts sold in this period" />
  const rows = [...r.parts].sort((a, b) => Number(b[sort]) - Number(a[sort]))
  const head = (k: typeof sort, label: string) => (
    <TableHead className="text-right"><button type="button" className={cn('uppercase', sort === k && 'text-foreground underline')} onClick={() => setSort(k)}>{label}</button></TableHead>
  )
  return (
    <div className="overflow-x-auto surface">
      <Table>
        <TableHeader><TableRow><TableHead>Part</TableHead>{head('quantity', 'Sold')}{head('revenue', 'Sales')}<TableHead className="hidden text-right md:table-cell">Cost</TableHead>{head('profit', 'Profit')}{head('margin', 'Margin')}<TableHead className="hidden text-right sm:table-cell">In stock</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.map((p) => (
            <TableRow key={p.item_id ?? 'other'}>
              <TableCell>{p.item_id ? <Link to={`/shop/inventory/${p.item_id}`} className="font-medium hover:underline">{p.name}</Link> : <span className="text-muted-foreground">{p.name}</span>}<span className="block text-xs text-muted-foreground">{[p.code, p.part_number].filter(Boolean).join(' · ')}</span></TableCell>
              <TableCell className="text-right tabular-nums">{p.quantity}</TableCell>
              <TableCell className="text-right tabular-nums">{money(p.revenue)}</TableCell>
              <TableCell className="hidden text-right tabular-nums md:table-cell">{money(p.cost)}</TableCell>
              <TableCell className={cn('text-right tabular-nums', Number(p.profit) < 0 && 'text-destructive')}>{money(p.profit)}</TableCell>
              <TableCell className={cn('text-right tabular-nums', Number(p.margin) < 10 && 'text-amber-700')}>{p.margin}%</TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">{p.in_stock ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function Slow({ r }: { r: Report }) {
  if (!r.slow.length) return <EmptyState title="Every part in stock sold in this period" />
  const total = r.slow.reduce((a, p) => a + Number(p.value), 0)
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">Parts in stock that didn't sell between {date(r.from)} and {date(r.to)}: <b className="text-foreground">{money(total)}</b> of money sitting on the shelves (at cost).</p>
      <div className="overflow-x-auto surface">
        <Table>
          <TableHeader><TableRow><TableHead>Part</TableHead><TableHead className="text-right">In stock</TableHead><TableHead className="text-right">Value at cost</TableHead><TableHead className="text-right">Last sold</TableHead></TableRow></TableHeader>
          <TableBody>
            {r.slow.map((p) => (
              <TableRow key={p.item_id}>
                <TableCell><Link to={`/shop/inventory/${p.item_id}`} className="font-medium hover:underline">{p.name}</Link><span className="block text-xs text-muted-foreground">{p.code}</span></TableCell>
                <TableCell className="text-right tabular-nums">{p.quantity}</TableCell>
                <TableCell className="text-right tabular-nums">{money(p.value)}</TableCell>
                <TableCell className="text-right">{p.last_sold ? date(p.last_sold) : <span className="text-muted-foreground">Never</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}

function Agents({ r }: { r: Report }) {
  if (!r.agents.length) return <EmptyState title="No agent sales in this period" />
  return (
    <div className="overflow-x-auto surface">
      <Table>
        <TableHeader><TableRow>
          <TableHead>Agent</TableHead><TableHead className="text-right">Sales</TableHead><TableHead className="text-right">Sold</TableHead><TableHead className="hidden text-right md:table-cell">Discounts</TableHead>
          <TableHead className="text-right">Commission</TableHead><TableHead className="text-right">Short days</TableHead><TableHead className="hidden text-right sm:table-cell">Shortages</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {r.agents.map((a) => {
            const short = Number(a.stock_short) + Number(a.cash_short)
            return (
              <TableRow key={a.agent_id}>
                <TableCell><Link to={`/shop/agents/${a.agent_id}`} className="font-medium hover:underline">{a.name}</Link><span className="block text-xs text-muted-foreground">{a.days} day{a.days === 1 ? '' : 's'} checked in</span></TableCell>
                <TableCell className="text-right tabular-nums">{a.sales}</TableCell>
                <TableCell className="text-right tabular-nums">{money(a.revenue)}</TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">{money(a.discounts)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(a.commission)}</TableCell>
                <TableCell className={cn('text-right tabular-nums', a.short_days > 0 && 'font-semibold text-destructive')}>{a.short_days > 0 && <AlertTriangle className="mr-1 inline size-3.5" />}{a.short_days}</TableCell>
                <TableCell className={cn('hidden text-right tabular-nums sm:table-cell', short > 0 && 'text-destructive')}>{short ? money(short) : '—'}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function Simple({ rows, who, extra, empty }: { rows: { key: number; name: string; sales: number; revenue: string; extra: string; to?: string }[]; who: string; extra: string; empty: string }) {
  if (!rows.length) return <EmptyState title={empty} />
  return (
    <div className="overflow-x-auto surface">
      <Table>
        <TableHeader><TableRow><TableHead>{who}</TableHead><TableHead className="text-right">Sales</TableHead><TableHead className="text-right">Sold</TableHead><TableHead className="text-right">{extra}</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.map((x) => (
            <TableRow key={x.key}>
              <TableCell className="font-medium">{x.to ? <Link to={x.to} className="hover:underline">{x.name}</Link> : x.name}</TableCell>
              <TableCell className="text-right tabular-nums">{x.sales}</TableCell>
              <TableCell className="text-right tabular-nums">{money(x.revenue)}</TableCell>
              <TableCell className="text-right tabular-nums">{Number(x.extra) ? money(x.extra) : '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
