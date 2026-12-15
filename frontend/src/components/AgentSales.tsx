import { Link } from 'react-router-dom'
import { EmptyState, StatCard } from '@/components/common'
import { StatusPill } from '@/components/OrderStatus'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { date, dateTime, moneyCents as money } from '@/lib/format'

type Money = string | number

/** A field agent: sells on the website (their link or code, or orders they place for customers). */
export interface AgentProfile {
  id: number
  name: string
  email: string
  phone: string
  code: string
  commission_rate: Money | null
  rate: Money
  is_active: boolean
  notes: string
  created_at: string
}

export interface AgentOrderRow {
  number: string
  created_at: string
  status: string
  status_display: string
  subtotal: Money
  total: Money
  placed_by_agent: boolean
  customer: string
  town: string
  commission: Money | null
  commission_expected: Money | null
}

export interface AgentSalesData {
  from: string
  to: string
  agent: AgentProfile
  stats: { orders: number; sales: Money; open_orders: number; earned: Money; paid: Money; balance: Money }
  statement: {
    opening_balance: Money
    earned: Money
    paid: Money
    closing_balance: Money
    current_balance: Money
    earnings: { number: string; earned_at: string; base_amount: Money; rate_percent: Money; amount: Money; reversed_amount: Money }[]
    payouts: { id: number; amount: Money; method: string; reference: string; note: string; paid_at: string }[]
  }
  orders: AgentOrderRow[]
}

export function AgentStats({ data }: { data: AgentSalesData }) {
  const s = data.stats
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard label="Commission owed now" value={money(s.balance)} tone={Number(s.balance) > 0 ? 'warn' : undefined} hint={`Paid so far ${money(s.paid)}`} />
      <StatCard label="Commission earned" value={money(s.earned)} hint={`${Number(data.agent.rate)}% of parts on completed orders`} />
      <StatCard label="Orders brought" value={s.orders} hint={`${s.open_orders} still in progress`} />
      <StatCard label="Parts sold" value={money(s.sales)} hint="Not counting cancelled orders" />
    </div>
  )
}

/** `orderHref` links an order: the agent opens the ones they placed; admins open all. */
export function AgentOrders({ rows, orderHref }: { rows: AgentOrderRow[]; orderHref: (r: AgentOrderRow) => string | null }) {
  if (!rows.length) return <EmptyState title="No orders yet" description="Orders show here when a customer orders through the agent link or code, or when the agent orders for a customer." />
  return (
    <div className="overflow-x-auto surface">
      <Table>
        <TableHeader><TableRow><TableHead>Order</TableHead><TableHead className="hidden sm:table-cell">Customer</TableHead><TableHead>Status</TableHead><TableHead className="hidden text-right sm:table-cell">Parts</TableHead><TableHead className="text-right">Commission</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.map((r) => {
            const href = orderHref(r)
            return (
              <TableRow key={r.number}>
                <TableCell>
                  {href ? <Link to={href} className="font-medium hover:underline">{r.number}</Link> : <span className="font-medium">{r.number}</span>}
                  <p className="text-xs text-muted-foreground">{dateTime(r.created_at)} · {r.placed_by_agent ? 'Placed by agent' : 'Through link or code'}</p>
                  <p className="text-xs text-muted-foreground sm:hidden">{r.customer}{r.town && `, ${r.town}`}</p>
                </TableCell>
                <TableCell className="hidden sm:table-cell">{r.customer}<p className="text-xs text-muted-foreground">{r.town}</p></TableCell>
                <TableCell><StatusPill status={r.status} label={r.status_display} /></TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{money(r.subtotal)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.commission != null ? money(r.commission)
                    : r.commission_expected != null ? <span className="text-muted-foreground" title="Earned when the order completes">{money(r.commission_expected)}*</span>
                      : '—'}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">* Expected: earned when the order is delivered, paid and completed.</p>
    </div>
  )
}

export function AgentStatement({ data, orderHref }: { data: AgentSalesData; orderHref?: (n: string) => string }) {
  const st = data.statement
  const lines = [
    ...st.earnings.map((e) => ({
      at: e.earned_at, key: `e${e.number}`, label: `Order ${e.number}`, number: e.number,
      detail: `${Number(e.rate_percent)}% of ${money(e.base_amount)}` + (Number(e.reversed_amount) > 0 ? ` · ${money(e.reversed_amount)} taken back for refunds` : ''),
      earned: e.amount,
    })),
    ...st.payouts.map((p) => ({ at: p.paid_at, key: `p${p.id}`, label: 'Payout', number: '', detail: [p.method, p.reference, p.note].filter(Boolean).join(' · '), paid: p.amount })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  if (!lines.length && !Number(st.opening_balance)) return <EmptyState title="Nothing in this period" description="Commission is earned when an order brought by the agent is completed." />
  return (
    <div className="overflow-x-auto surface">
      <Table>
        <TableHeader><TableRow><TableHead className="hidden sm:table-cell">Date</TableHead><TableHead>Item</TableHead><TableHead className="text-right">Earned</TableHead><TableHead className="text-right">Paid out</TableHead></TableRow></TableHeader>
        <TableBody>
          <TableRow><TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{date(data.from)}</TableCell><TableCell className="text-muted-foreground">Opening balance</TableCell><TableCell colSpan={2} className="text-right tabular-nums">{money(st.opening_balance)}</TableCell></TableRow>
          {lines.map((l) => (
            <TableRow key={l.key}>
              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{dateTime(l.at)}</TableCell>
              <TableCell>
                {l.number && orderHref ? <Link to={orderHref(l.number)} className="font-medium hover:underline">{l.label}</Link> : <span className="font-medium">{l.label}</span>}
                <p className="text-xs text-muted-foreground">{l.detail}</p><p className="text-xs text-muted-foreground sm:hidden">{dateTime(l.at)}</p>
              </TableCell>
              <TableCell className="text-right tabular-nums">{'earned' in l ? money(l.earned) : ''}</TableCell>
              <TableCell className="text-right tabular-nums">{'paid' in l ? money(l.paid) : ''}</TableCell>
            </TableRow>
          ))}
          <TableRow><TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{date(data.to)}</TableCell><TableCell className="font-semibold">Balance at end</TableCell><TableCell colSpan={2} className="text-right font-semibold tabular-nums">{money(st.closing_balance)}</TableCell></TableRow>
        </TableBody>
      </Table>
    </div>
  )
}
