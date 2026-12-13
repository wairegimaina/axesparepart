import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Copy, PackagePlus, Plus, Wallet } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, StatCard, useBusy } from '@/components/common'
import { PaymentDialog } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { LoadRow, ShopAgent } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { useShopOwner } from '@/hooks/useShopOwner'

export function LoadBadge({ load }: { load: Pick<LoadRow, 'status' | 'status_display' | 'flagged'> }) {
  const tone = { out: 'bg-sky-100 text-sky-900', submitted: 'bg-amber-100 text-amber-900', closed: 'bg-emerald-100 text-emerald-900', cancelled: 'bg-muted text-muted-foreground' }[load.status]
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', tone)}>{load.status_display}</span>
      {load.flagged && <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive"><AlertTriangle className="size-3" /> Short</span>}
    </span>
  )
}

const agentLink = () => `${window.location.origin}/agent`

export function AgentBoard() {
  const owner = useShopOwner()
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const list = useQuery({ queryKey: ['shop', 'agents'], queryFn: () => get<ShopAgent[]>('/shop/agents/') })
  const flagged = useQuery({ queryKey: ['shop', 'loads', 'flagged'], queryFn: () => get<Paginated<LoadRow>>('/shop/loads/?flagged=1&page_size=5') })
  const agents = list.data ?? []
  const out = agents.filter((a) => a.open_load?.status === 'out').length
  const waiting = agents.filter((a) => a.open_load?.status === 'submitted')
  return (
    <>
      <PageHeader title="Field agents" description="Give agents stock for the day, see what they sell, and check them in when they come back."
        actions={<>
          <Button variant="outline" render={<Link to="/shop/loads" />}>All loads</Button>
          {owner && <Button onClick={() => setAdding(true)}><Plus /> New agent</Button>}
        </>} />
      {list.isLoading ? <Loading /> : !agents.length ? (
        <EmptyState title="No agents yet" description="Add an agent, give them stock, and they sell from the Axe Agent app on their phone." action={<Button onClick={() => setAdding(true)}><Plus /> New agent</Button>} />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Out selling" value={out} />
            <StatCard label="Back, waiting for check-in" value={waiting.length} tone={waiting.length ? 'warn' : undefined} />
            <StatCard label="Sold by agents today" value={money(agents.reduce((a, x) => a + Number(x.today_sales.total), 0))} />
            <StatCard label="Commission owed" value={money(agents.reduce((a, x) => a + Number(x.commission_owed), 0))} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {agents.map((a) => (
              <button key={a.id} type="button" onClick={() => navigate(`/shop/agents/${a.id}`)} className="grid gap-2 surface p-4 text-left hover:border-primary">
                <div className="flex items-start justify-between gap-2">
                  <div><p className="font-semibold">{a.full_name}</p><p className="text-xs text-muted-foreground">{a.phone || a.email}</p></div>
                  {a.open_load ? <LoadBadge load={{ status: a.open_load.status, status_display: a.open_load.status === 'out' ? 'Out selling' : 'Back, check in', flagged: false }} />
                    : <span className="rounded-full bg-muted px-2 py-0.5 text-xs">No stock out</span>}
                </div>
                <p className="text-sm">Today: <b>{money(a.today_sales.total)}</b> <span className="text-muted-foreground">· {a.today_sales.count} sale{a.today_sales.count === 1 ? '' : 's'}</span></p>
                <p className="text-xs text-muted-foreground">
                  {Number(a.commission_rate)}% commission · owed {money(a.commission_owed)}
                  {a.flagged_loads > 0 && <span className="text-destructive"> · {a.flagged_loads} short day{a.flagged_loads === 1 ? '' : 's'}</span>}
                </p>
              </button>
            ))}
          </div>
          {!!flagged.data?.results.length && (
            <section className="mt-6">
              <h2 className="mb-2 font-semibold">Recent shortages</h2>
              <div className="overflow-x-auto surface">
                <Table>
                  <TableHeader><TableRow><TableHead>Load</TableHead><TableHead>Agent</TableHead><TableHead className="text-right">Stock short</TableHead><TableHead className="text-right">Cash short</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {flagged.data.results.map((l) => (
                      <TableRow key={l.id} className="cursor-pointer" onClick={() => navigate(`/shop/loads/${l.id}`)}>
                        <TableCell><span className="font-mono text-sm">{l.number}</span><span className="block text-xs text-muted-foreground">{dateTime(l.closed_at)}</span></TableCell>
                        <TableCell>{l.agent_name}</TableCell>
                        <TableCell className="text-right tabular-nums text-destructive">{Number(l.stock_short_value) ? money(l.stock_short_value) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums text-destructive">{Number(l.cash_short) > 0 ? money(l.cash_short) : '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          )}
        </>
      )}
      {adding && <AgentDialog onClose={() => setAdding(false)} onSaved={(a) => navigate(`/shop/agents/${a.id}`)} />}
    </>
  )
}

function AgentDialog({ agent, onClose, onSaved }: { agent?: ShopAgent; onClose: () => void; onSaved: (a: ShopAgent) => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({
    full_name: agent?.full_name ?? '', email: agent?.email ?? '', phone: agent?.phone ?? '', password: '',
    own_rate: agent ? agent.own_commission_rate !== null : false, commission_rate: agent?.own_commission_rate ?? '', can_discount: agent?.can_discount ?? false, max_discount_percent: agent?.max_discount_percent ?? '0',
  })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const main = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => get<{ agent_commission_percent: string }>('/admin/settings/') })
  const mainRate = main.data ? `${Number(main.data.agent_commission_percent)}%` : '…'
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <DialogHeader><DialogTitle>{agent ? `Edit ${agent.full_name}` : 'New agent'}</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label="Name" htmlFor="ag-name" error={errors.full_name}><Input id="ag-name" autoFocus value={f.full_name} onChange={up('full_name')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Email (to sign in)" htmlFor="ag-email" error={errors.email}><Input id="ag-email" type="email" value={f.email} onChange={up('email')} /></Field>
            <Field label="Phone" htmlFor="ag-phone"><Input id="ag-phone" value={f.phone} onChange={up('phone')} /></Field>
          </div>
          <Field label={agent ? 'New password (leave empty to keep)' : 'Password'} htmlFor="ag-pass" error={errors.password} hint="At least 8 characters. Give it to the agent.">
            <Input id="ag-pass" value={f.password} onChange={up('password')} autoComplete="new-password" />
          </Field>
          <div className="grid gap-2 rounded-lg border p-3">
            <p className="text-sm font-medium">Commission (% of what they sell)</p>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={!f.own_rate} onCheckedChange={(v) => setF({ ...f, own_rate: !v })} /> Use the main Settings rate ({mainRate})</label>
            {f.own_rate && (
              <Field label="This agent's own %" htmlFor="ag-com" error={errors.commission_rate}>
                <Input id="ag-com" type="number" min="0" max="100" step="any" value={f.commission_rate} onChange={up('commission_rate')} />
              </Field>
            )}
            {!f.own_rate && errors.commission_rate && <p className="text-sm text-destructive">{errors.commission_rate}</p>}
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={f.can_discount} onCheckedChange={(v) => setF({ ...f, can_discount: !!v })} /> Allowed to give discounts</label>
          {f.can_discount && (
            <Field label="Biggest discount (% off the price)" htmlFor="ag-disc" error={errors.max_discount_percent}>
              <Input id="ag-disc" type="number" min="0" max="100" step="any" value={f.max_discount_percent} onChange={up('max_discount_percent')} />
            </Field>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.full_name.trim() || !f.email.trim() || (!agent && f.password.length < 8)} onClick={() => run(async () => {
            setErrors({})
            try {
              const { own_rate, ...rest } = f
              const body = { ...rest, commission_rate: own_rate ? f.commission_rate || '0' : '', password: f.password || undefined, max_discount_percent: f.can_discount ? f.max_discount_percent : '0' }
              const a = agent ? await patch<ShopAgent>(`/shop/agents/${agent.id}/`, body) : await post<ShopAgent>('/shop/agents/', body)
              qc.invalidateQueries({ queryKey: ['shop', 'agents'] })
              qc.invalidateQueries({ queryKey: ['shop', 'agent', String(a.id)] })
              toast.success(agent ? 'Saved' : `${a.full_name} added`)
              onSaved(a)
              onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AgentDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const agent = useQuery({ queryKey: ['shop', 'agent', id], queryFn: () => get<ShopAgent>(`/shop/agents/${id}/`) })
  const loads = useQuery({ queryKey: ['shop', 'loads', { agent: id }], queryFn: () => get<Paginated<LoadRow>>(`/shop/loads/${qs({ agent: id, page_size: 30 })}`) })
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  if (agent.isLoading) return <Loading />
  const a = agent.data
  if (!a) return <p className="text-sm text-muted-foreground">Agent not found.</p>
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  const owed = Number(a.commission_owed)
  return (
    <>
      <Link to="/shop/agents" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Field agents</Link>
      <PageHeader title={a.full_name} description={[a.phone, a.email, !a.is_active && 'Switched off'].filter(Boolean).join(' · ')}
        actions={<>
          {a.open_load ? <Button render={<Link to={`/shop/loads/${a.open_load.id}`} />}>{a.open_load.status === 'submitted' ? 'Check in' : 'Open today\'s load'}</Button>
            : a.is_active && <Button render={<Link to={`/shop/loads/new?agent=${a.id}`} />}><PackagePlus /> Give stock</Button>}
          {owner && owed > 0 && <Button variant="outline" onClick={() => setPaying(true)}><Wallet /> Pay commission</Button>}
          {owner && <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>}
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Sold today" value={money(a.today_sales.total)} hint={`${a.today_sales.count} sales`} />
        <StatCard label="Commission owed" value={money(a.commission_owed)} hint={`${Number(a.commission_rate)}% of sales${a.own_commission_rate === null ? ' (main rate)' : ''}`} />
        <StatCard label="Discounts" value={a.can_discount ? `Up to ${Number(a.max_discount_percent)}%` : 'Not allowed'} />
        <StatCard label="Short days" value={a.flagged_loads} tone={a.flagged_loads ? 'warn' : undefined} />
      </div>
      <section className="mb-6 flex flex-wrap items-center gap-2 surface p-4 text-sm">
        <span>The agent opens <b className="font-mono">{agentLink()}</b> on their phone, signs in with <b>{a.email}</b>, and adds it to the home screen.</span>
        <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(agentLink()); toast.success('Link copied') }}><Copy /> Copy link</Button>
      </section>
      <h2 className="mb-2 font-semibold">Loads</h2>
      {loads.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Load</TableHead><TableHead className="text-right">Pieces</TableHead><TableHead className="text-right">Sold</TableHead><TableHead className="hidden text-right sm:table-cell">Commission</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {loads.data.results.map((l) => (
                <TableRow key={l.id} className="cursor-pointer" onClick={() => navigate(`/shop/loads/${l.id}`)}>
                  <TableCell><Link to={`/shop/loads/${l.id}`} className="font-mono text-sm">{l.number}</Link><span className="block text-xs text-muted-foreground">{dateTime(l.issued_at)}</span></TableCell>
                  <TableCell className="text-right tabular-nums">{l.pieces}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.status === 'closed' ? money(l.sales_total) : '—'}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{l.status === 'closed' ? money(l.commission) : '—'}</TableCell>
                  <TableCell><LoadBadge load={l} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <p className="text-sm text-muted-foreground">No loads yet.</p>}
      {editing && <AgentDialog agent={a} onClose={() => setEditing(false)} onSaved={refresh} />}
      {paying && <PaymentDialog paying title={`Pay ${a.full_name}'s commission`} path={`/shop/agents/${a.id}/pay/`} owed={owed} onClose={() => setPaying(false)} onDone={refresh} />}
      {owner && <ActiveSwitch agent={a} onDone={refresh} />}
    </>
  )
}

function ActiveSwitch({ agent, onDone }: { agent: ShopAgent; onDone: () => void }) {
  const [busy, run] = useBusy()
  return (
    <p className="mt-6 text-sm text-muted-foreground">
      {agent.is_active ? 'Agent left? ' : 'This agent is switched off and can\'t sign in. '}
      <button type="button" disabled={busy || (agent.is_active && !!agent.open_load)} className="text-primary underline disabled:opacity-50"
        onClick={() => run(async () => { await patch(`/shop/agents/${agent.id}/`, { is_active: !agent.is_active }); onDone(); toast.success(agent.is_active ? 'Switched off' : 'Switched on') })}>
        {agent.is_active ? 'Switch them off' : 'Switch back on'}
      </button>
      {agent.is_active && agent.open_load && ' (check them in first)'}
    </p>
  )
}

