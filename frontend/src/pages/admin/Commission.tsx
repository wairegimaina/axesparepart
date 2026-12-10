import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Banknote } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, StatCard, useBusy } from '@/components/common'
import { PeriodPicker, usePeriod } from '@/components/PeriodPicker'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, post } from '@/lib/api'
import { date, dateTime, moneyCents as money } from '@/lib/format'

type Money = string | number

interface Balances {
  staff: { staff_id: number; name: string; email: string; is_active: boolean; orders: number; earned: Money; paid: Money; balance: Money }[]
  total_owed: Money
  rate_percent: string
}

interface CommissionStatement {
  from: string
  to: string
  staff: { id: number; name: string; email: string }
  opening_balance: Money
  earned: Money
  paid: Money
  closing_balance: Money
  current_balance: Money
  earnings: { number: string; earned_at: string; base_amount: Money; rate_percent: string; amount: Money; reversed_amount: Money }[]
  payouts: { id: number; amount: Money; method: string; reference: string; note: string; paid_at: string }[]
}

/** Team members with commission earned, paid and owed. Rendered inside Admin → Payments. */
export function CommissionBalances() {
  const navigate = useNavigate()
  const q = useQuery({ queryKey: ['admin', 'commission-balances'], queryFn: () => get<Balances>('/admin/commissions/') })
  if (!q.data) return <Loading />
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <p>Owed to the team: <span className="font-semibold">{money(q.data.total_owed)}</span> <span className="text-muted-foreground">· {q.data.rate_percent}% of parts on completed orders</span></p>
        <Button variant="outline" size="sm" render={<a href="/api/admin/commissions/?export=csv" download />}>CSV</Button>
      </div>
      {q.data.staff.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Team member</TableHead><TableHead className="hidden text-right sm:table-cell">Orders</TableHead><TableHead className="hidden text-right sm:table-cell">Earned</TableHead><TableHead className="hidden text-right sm:table-cell">Paid</TableHead><TableHead className="text-right">Owed</TableHead></TableRow></TableHeader>
            <TableBody>
              {q.data.staff.map((s) => (
                <TableRow key={s.staff_id} className="cursor-pointer" onClick={() => navigate(`/admin/commissions/${s.staff_id}`)}>
                  <TableCell className="font-medium">{s.name}{!s.is_active && <span className="ml-2 text-xs text-muted-foreground">(inactive)</span>}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{s.orders}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{money(s.earned)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{money(s.paid)}</TableCell>
                  <TableCell className={`text-right font-medium tabular-nums ${Number(s.balance) > 0 ? '' : 'text-muted-foreground'}`}>{money(s.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No commission yet" description="Team members earn commission when orders they handle are completed." />}
    </>
  )
}

function CommissionLines({ data }: { data: CommissionStatement }) {
  const lines = [
    ...data.earnings.map((e) => ({
      at: e.earned_at, key: `e${e.number}`, label: `Order ${e.number}`, href: `/admin/orders/${e.number}`,
      detail: `${e.rate_percent}% of ${money(e.base_amount)}` + (Number(e.reversed_amount) > 0 ? ` · ${money(e.reversed_amount)} taken back for refunds` : ''),
      earned: e.amount,
    })),
    ...data.payouts.map((p) => ({ at: p.paid_at, key: `p${p.id}`, label: 'Payout', href: undefined, detail: [p.method, p.reference, p.note].filter(Boolean).join(' · '), paid: p.amount })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Owed now" value={money(data.current_balance)} tone={Number(data.current_balance) > 0 ? 'warn' : undefined} />
        <StatCard label="Earned in period" value={money(data.earned)} hint={`${data.earnings.length} order${data.earnings.length === 1 ? '' : 's'}`} />
        <StatCard label="Paid in period" value={money(data.paid)} hint={`${data.payouts.length} payout${data.payouts.length === 1 ? '' : 's'}`} />
        <StatCard label="Balance at end" value={money(data.closing_balance)} hint={`Opening ${money(data.opening_balance)}`} />
      </div>
      <div className="mt-6 overflow-x-auto surface">
        {lines.length ? (
          <Table>
            <TableHeader><TableRow><TableHead className="hidden sm:table-cell">Date</TableHead><TableHead>Item</TableHead><TableHead className="text-right">Earned</TableHead><TableHead className="text-right">Paid out</TableHead></TableRow></TableHeader>
            <TableBody>
              <TableRow><TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{date(data.from)}</TableCell><TableCell className="text-muted-foreground">Opening balance</TableCell><TableCell colSpan={2} className="text-right tabular-nums">{money(data.opening_balance)}</TableCell></TableRow>
              {lines.map((l) => (
                <TableRow key={l.key}>
                  <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{dateTime(l.at)}</TableCell>
                  <TableCell>{l.href ? <Link to={l.href} className="font-medium hover:underline">{l.label}</Link> : <span className="font-medium">{l.label}</span>}<p className="text-xs text-muted-foreground">{l.detail}</p><p className="text-xs text-muted-foreground sm:hidden">{dateTime(l.at)}</p></TableCell>
                  <TableCell className="text-right tabular-nums">{'earned' in l ? money(l.earned) : ''}</TableCell>
                  <TableCell className="text-right tabular-nums">{'paid' in l ? money(l.paid) : ''}</TableCell>
                </TableRow>
              ))}
              <TableRow><TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{date(data.to)}</TableCell><TableCell className="font-semibold">Balance at end</TableCell><TableCell colSpan={2} className="text-right font-semibold tabular-nums">{money(data.closing_balance)}</TableCell></TableRow>
            </TableBody>
          </Table>
        ) : <EmptyState title="Nothing in this period" description="Commission is earned when an order you handled is completed." />}
      </div>
    </>
  )
}

/** A team member's own commission (orders staff included). */
export default function MyCommission() {
  const period = usePeriod()
  const q = useQuery({ queryKey: ['admin', 'my-commission', period.query], queryFn: () => get<CommissionStatement>(`/admin/my-commission/?${period.query}`), placeholderData: (p) => p })
  if (!q.data) return <Loading />
  return (
    <>
      <PageHeader title="My commission" description="You earn commission on the parts in orders you handle, once they're completed." />
      <div className="mb-6"><PeriodPicker period={period} csvHref={`/api/admin/my-commission/?${period.query}&export=csv`} /></div>
      <CommissionLines data={q.data} />
    </>
  )
}

/** Full admins: one team member's commission statement, and recording a payout. */
export function AdminCommissionStatement() {
  const { id } = useParams()
  const qc = useQueryClient()
  const period = usePeriod()
  const key = ['admin', 'commission', id, period.query]
  const q = useQuery({ queryKey: key, queryFn: () => get<CommissionStatement>(`/admin/commissions/${id}/?${period.query}`), placeholderData: (p) => p })
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ amount: '', method: 'bank_transfer', reference: '', note: '' })
  const [busy, run] = useBusy()
  if (!q.data) return <Loading />
  const d = q.data
  return (
    <>
      <Link to="/admin/payments?tab=commission" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Team commission</Link>
      <PageHeader title={d.staff.name} description={`Commission statement · ${d.staff.email}`}
        actions={<Button onClick={() => { setForm({ ...form, amount: Number(d.current_balance) > 0 ? String(d.current_balance) : '' }); setOpen(true) }}><Banknote /> Record payout</Button>} />
      <div className="mb-6"><PeriodPicker period={period} csvHref={`/api/admin/commissions/${id}/?${period.query}&export=csv`} /></div>
      <CommissionLines data={d} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record commission payout</DialogTitle><DialogDescription>Owed now: {money(d.current_balance)}</DialogDescription></DialogHeader>
          <Field label="Amount paid (KES)" htmlFor="cp-amt"><Input id="cp-amt" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Method" htmlFor="cp-method">
            <NativeSelect id="cp-method" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              <option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="other">Other</option>
            </NativeSelect>
          </Field>
          <Field label="Reference" htmlFor="cp-ref"><Input id="cp-ref" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="cp-note"><Input id="cp-note" placeholder="e.g. November commission" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          <DialogFooter>
            <Button disabled={busy || !Number(form.amount)} onClick={() => run(async () => {
              try {
                qc.setQueryData(key, await post<CommissionStatement>(`/admin/commissions/${id}/?${period.query}`, form))
                qc.invalidateQueries({ queryKey: ['admin', 'commission-balances'] })
                setOpen(false); toast.success('Payout recorded')
              } catch (e) { toast.error((e as Error).message) }
            })}>Record payout</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
