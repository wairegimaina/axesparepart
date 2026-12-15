import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Banknote, Copy, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AgentOrders, AgentStatement, AgentStats, type AgentProfile, type AgentSalesData } from '@/components/AgentSales'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, StatCard, useBusy } from '@/components/common'
import { PeriodPicker, usePeriod } from '@/components/PeriodPicker'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ApiError, get, patch, post } from '@/lib/api'
import { moneyCents as money } from '@/lib/format'
import { shareLink } from '@/lib/referral'

type Money = string | number

interface AgentRow extends AgentProfile { orders: number; sales: Money; earned: Money; paid: Money; balance: Money }
interface AgentList { agents: AgentRow[]; rate_percent: Money; total_owed: Money }

const emptyForm = { full_name: '', email: '', phone: '', password: '', code: '', commission_rate: '', notes: '', is_active: true }
type Form = typeof emptyForm

function AgentDialog({ open, onOpenChange, agent, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; agent?: AgentProfile; onSaved: (id: number) => void
}) {
  const qc = useQueryClient()
  const [form, setForm] = useState<Form>(emptyForm)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const [lastOpen, setLastOpen] = useState(false)
  if (open !== lastOpen) {
    setLastOpen(open)
    if (open) {
      setErrors({})
      setForm(agent ? { ...emptyForm, full_name: agent.name, email: agent.email, phone: agent.phone, code: agent.code,
        commission_rate: agent.commission_rate == null ? '' : String(Number(agent.commission_rate)), notes: agent.notes, is_active: agent.is_active } : emptyForm)
    }
  }
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  const save = () => run(async () => {
    setErrors({})
    try {
      const body = { ...form, commission_rate: form.commission_rate === '' ? null : form.commission_rate }
      const res = agent
        ? (await patch<AgentSalesData>(`/admin/marketers/${agent.id}/`, body)).agent
        : await post<AgentProfile>('/admin/marketers/', body)
      qc.invalidateQueries({ queryKey: ['admin', 'field-agents'] })
      qc.invalidateQueries({ queryKey: ['admin', 'field-agent', String(res.id)] })
      toast.success(agent ? 'Agent saved' : 'Agent added')
      onOpenChange(false)
      onSaved(res.id)
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{agent ? 'Edit field agent' : 'New field agent'}</DialogTitle>
          <DialogDescription>Field agents sell on the website: customers order through their link or code, or the agent orders for them. They don't use My Shop.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="fa-name" error={errors.full_name}><Input id="fa-name" value={form.full_name} onChange={set('full_name')} /></Field>
          <Field label="Phone" htmlFor="fa-phone" error={errors.phone}><Input id="fa-phone" value={form.phone} onChange={set('phone')} /></Field>
          <Field label="Email (they sign in with it)" htmlFor="fa-email" error={errors.email}><Input id="fa-email" type="email" value={form.email} onChange={set('email')} /></Field>
          <Field label={agent ? 'New password (optional)' : 'Password'} htmlFor="fa-pass" error={errors.password} hint="At least 8 characters">
            <Input id="fa-pass" type="text" autoComplete="new-password" value={form.password} onChange={set('password')} />
          </Field>
          <Field label="Agent code" htmlFor="fa-code" error={errors.code} hint={agent ? 'Changing it stops the old link working.' : 'Empty = made from their name, e.g. JOHN482'}>
            <Input id="fa-code" className="uppercase" value={form.code} onChange={set('code')} />
          </Field>
          <Field label="Own commission %" htmlFor="fa-rate" error={errors.commission_rate} hint="Empty = the % in Settings">
            <Input id="fa-rate" type="number" min="0" max="100" step="0.05" value={form.commission_rate} onChange={set('commission_rate')} />
          </Field>
          <Field label="Notes" htmlFor="fa-notes" error={errors.notes} className="sm:col-span-2"><Input id="fa-notes" value={form.notes} onChange={set('notes')} /></Field>
          {agent && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Checkbox checked={form.is_active} onCheckedChange={(v) => setForm({ ...form, is_active: !!v })} /> Active (can sign in, and new orders are credited to them)
            </label>
          )}
        </div>
        <DialogFooter><Button disabled={busy} onClick={save}>{agent ? 'Save' : 'Add agent'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function FieldAgentList() {
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['admin', 'field-agents'], queryFn: () => get<AgentList>('/admin/marketers/') })
  const rows = q.data?.agents ?? []
  return (
    <>
      <PageHeader title="Field agents" description={<>Agents who bring sales to the website. Customers order through an agent's link or code, or the agent orders for them, and the agent earns a % of the parts when the order completes. The shop's own agents, who carry shop stock, are in <Link to="/shop/agents" className="text-primary underline">My Shop</Link>.</>}
        actions={<Button onClick={() => setAdding(true)}><Plus /> New agent</Button>} />
      {!q.data ? <Loading /> : !rows.length ? (
        <EmptyState title="No field agents yet" description="Add an agent. They get a code and a link to share, and can sign in to order for their customers." action={<Button onClick={() => setAdding(true)}><Plus /> New agent</Button>} />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Agents" value={rows.filter((r) => r.is_active).length} hint={`${rows.length} in all`} />
            <StatCard label="Orders brought" value={rows.reduce((a, r) => a + r.orders, 0)} />
            <StatCard label="Parts sold" value={money(rows.reduce((a, r) => a + Number(r.sales), 0))} />
            <StatCard label="Commission owed" value={money(q.data.total_owed)} hint={<><Link to="/admin/settings" className="underline">{Number(q.data.rate_percent)}%</Link> unless an agent has their own</>} />
          </div>
          <div className="overflow-x-auto surface">
            <Table>
              <TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Code</TableHead><TableHead className="hidden text-right sm:table-cell">Orders</TableHead><TableHead className="hidden text-right md:table-cell">Parts sold</TableHead><TableHead className="hidden text-right md:table-cell">Earned</TableHead><TableHead className="text-right">Owed</TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/admin/agents/${r.id}`)}>
                    <TableCell className="font-medium">{r.name}{!r.is_active && <span className="ml-2 text-xs text-muted-foreground">(off)</span>}<p className="text-xs font-normal text-muted-foreground">{r.phone || r.email}</p></TableCell>
                    <TableCell className="font-mono">{r.code}<p className="font-sans text-xs text-muted-foreground">{Number(r.rate)}%</p></TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{r.orders}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{money(r.sales)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{money(r.earned)}</TableCell>
                    <TableCell className={`text-right font-medium tabular-nums ${Number(r.balance) > 0 ? '' : 'text-muted-foreground'}`}>{money(r.balance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
      <AgentDialog open={adding} onOpenChange={setAdding} onSaved={(id) => navigate(`/admin/agents/${id}`)} />
    </>
  )
}

export function FieldAgentDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const period = usePeriod()
  const key = ['admin', 'field-agent', id, period.query]
  const q = useQuery({ queryKey: key, queryFn: () => get<AgentSalesData>(`/admin/marketers/${id}/?${period.query}`), placeholderData: (p) => p })
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [form, setForm] = useState({ amount: '', method: 'cash', reference: '', note: '' })
  const [busy, run] = useBusy()
  if (!q.data) return <Loading />
  const d = q.data
  const a = d.agent
  return (
    <>
      <Link to="/admin/agents" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Field agents</Link>
      <PageHeader title={a.name} description={<>{[a.phone, a.email].filter(Boolean).join(' · ')} · code <span className="font-mono font-medium">{a.code}</span> · {Number(a.rate)}%{a.commission_rate == null && ' (from Settings)'}{!a.is_active && ' · switched off'}</>}
        actions={<>
          <Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(shareLink(a.code)); toast.success('Link copied') } catch { toast.error('Could not copy') } }}><Copy /> Copy link</Button>
          <Button variant="outline" onClick={() => setEditing(true)}><Pencil /> Edit</Button>
          <Button onClick={() => { setForm({ ...form, amount: Number(d.stats.balance) > 0 ? String(d.stats.balance) : '' }); setPaying(true) }}><Banknote /> Record payout</Button>
        </>} />
      {a.notes && <p className="mb-4 text-sm text-muted-foreground">{a.notes}</p>}
      <AgentStats data={d} />
      <h2 className="mt-8 mb-3 font-semibold">Orders</h2>
      <AgentOrders rows={d.orders} orderHref={(r) => `/admin/orders/${r.number}`} />
      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Commission statement</h2>
        <PeriodPicker period={period} />
      </div>
      <AgentStatement data={d} orderHref={(n) => `/admin/orders/${n}`} />
      <AgentDialog open={editing} onOpenChange={setEditing} agent={a} onSaved={() => qc.invalidateQueries({ queryKey: ['admin', 'field-agent', id] })} />
      <Dialog open={paying} onOpenChange={setPaying}>
        <DialogContent>
          <DialogHeader><DialogTitle>Pay commission to {a.name}</DialogTitle><DialogDescription>Owed now: {money(d.stats.balance)}</DialogDescription></DialogHeader>
          <Field label="Amount paid (KES)" htmlFor="fp-amt"><Input id="fp-amt" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Method" htmlFor="fp-method">
            <NativeSelect id="fp-method" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              <option value="cash">Cash / M-Pesa</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="other">Other</option>
            </NativeSelect>
          </Field>
          <Field label="Reference" htmlFor="fp-ref" hint="e.g. M-Pesa code"><Input id="fp-ref" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="fp-note"><Input id="fp-note" placeholder="e.g. November commission" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          <DialogFooter>
            <Button disabled={busy || !Number(form.amount)} onClick={() => run(async () => {
              try {
                qc.setQueryData(key, await post<AgentSalesData>(`/admin/marketers/${id}/payout/?${period.query}`, form))
                qc.invalidateQueries({ queryKey: ['admin', 'field-agents'] })
                setPaying(false); toast.success('Payout recorded')
              } catch (e) { toast.error((e as Error).message) }
            })}>Record payout</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
