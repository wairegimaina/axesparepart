import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Ban, Minus, PackagePlus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, Pager, StatCard, useBusy } from '@/components/common'
import { ScanInput } from '@/components/shop/ScanInput'
import { FilterTabs, ReasonDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useScanner } from '@/hooks/useScanner'
import { ApiError, get, post, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { LoadDetail as Load, LoadRow, ShopAgent, ShopItem } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { LoadBadge } from './Agents'
import { useShopOwner } from '@/hooks/useShopOwner'

export function LoadList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const q = { status: params.get('status') ?? '', flagged: params.get('flagged') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'loads', q], queryFn: () => get<Paginated<LoadRow>>(`/shop/loads/${qs(q)}`), placeholderData: (p) => p })
  return (
    <>
      <Link to="/shop/agents" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Field agents</Link>
      <PageHeader title="Agent loads" description="Stock given to agents, and how each day ended." actions={<Button render={<Link to="/shop/loads/new" />}><PackagePlus /> Give stock</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <FilterTabs options={[{ key: '', label: 'All' }, { key: 'open', label: 'Out now' }, { key: 'submitted', label: 'To check in' }, { key: 'closed', label: 'Checked in' }]} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={q.flagged === '1'} onChange={(e) => set('flagged', e.target.checked ? '1' : '')} /> Shortages only</label>
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Load</TableHead><TableHead>Agent</TableHead><TableHead className="text-right">Pieces</TableHead><TableHead className="text-right">Sold</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((l) => (
                <TableRow key={l.id} className="cursor-pointer" onClick={() => navigate(`/shop/loads/${l.id}`)}>
                  <TableCell><span className="font-mono text-sm">{l.number}</span><span className="block text-xs text-muted-foreground">{dateTime(l.issued_at)}</span></TableCell>
                  <TableCell>{l.agent_name}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.pieces}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.status === 'closed' ? money(l.sales_total) : '—'}</TableCell>
                  <TableCell><LoadBadge load={l} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No loads here" />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
    </>
  )
}

interface Pick { item_id: number; name: string; part_number: string; stock: number; price: string; quantity: number }

/** Choose parts and how many: scan or search. Used to give stock and to add more during the day. */
function StockPicker({ picks, onChange }: { picks: Pick[]; onChange: (p: Pick[]) => void }) {
  const [search, setSearch] = useState('')
  const box = useRef<HTMLInputElement>(null)
  const latest = useRef(picks)
  useEffect(() => { latest.current = picks })
  const add = (i: ShopItem) => {
    const cur = latest.current
    const hit = cur.find((p) => p.item_id === i.id)
    if ((hit?.quantity ?? 0) >= i.quantity) { toast.error(`Only ${i.quantity} ${i.name} in stock`); return }
    onChange(hit ? cur.map((p) => (p === hit ? { ...p, quantity: p.quantity + 1 } : p))
      : [...cur, { item_id: i.id, name: i.name, part_number: i.part_number, stock: i.quantity, price: i.selling_price, quantity: 1 }])
    setSearch('')
  }
  const scan = async (code: string) => {
    try { add(await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`)) } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setSearch(code); toast.error(`No part with the code ${code}`) } else toast.error((e as Error).message)
    }
  }
  useScanner(scan)
  const results = useQuery({
    queryKey: ['shop', 'items', 'pick', search],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ search, page_size: 8 })}`),
    enabled: search.trim().length >= 2,
  })
  const set = (id: number, quantity: number) => onChange(picks.map((p) => (p.item_id === id ? { ...p, quantity } : p)))
  return (
    <div className="grid gap-3">
      <div className="relative">
        <ScanInput ref={box} placeholder="Scan, or type a name / part number" aria-label="Add part" value={search} onChange={(e) => setSearch(e.target.value)}
          onCode={async (code) => { const top = results.data?.results; if (top?.length === 1) add(top[0]); else await scan(code) }} />
        {search.trim().length >= 2 && !!results.data && (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 divide-y overflow-y-auto rounded-lg border bg-popover shadow-lg">
            {results.data.results.map((i) => (
              <li key={i.id}>
                <button type="button" disabled={!i.quantity} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50" onClick={() => { add(i); box.current?.focus() }}>
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium">{i.name}</span><span className="block text-xs text-muted-foreground">{[i.brand, i.part_number].filter(Boolean).join(' · ')}</span></span>
                  <span className="text-right text-xs"><span className="block tabular-nums">{money(i.selling_price)}</span><span className="text-muted-foreground">{i.quantity} in stock</span></span>
                </button>
              </li>
            ))}
            {!results.data.results.length && <li className="px-3 py-2 text-sm text-muted-foreground">No parts match.</li>}
          </ul>
        )}
      </div>
      {picks.length === 0 ? <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Scan or search the parts the agent is taking.</p> : (
        <ul className="divide-y rounded-lg border">
          {picks.map((p) => (
            <li key={p.item_id} className="flex flex-wrap items-center gap-3 p-3">
              <span className="min-w-0 flex-1"><span className="block font-medium">{p.name}</span><span className={cn('block text-xs', p.quantity > p.stock ? 'text-destructive' : 'text-muted-foreground')}>{[p.part_number, `${p.stock} in stock`, `sells at ${money(p.price)}`].filter(Boolean).join(' · ')}</span></span>
              <div className="flex items-center gap-1">
                <Button size="icon" variant="outline" aria-label="One less" disabled={p.quantity <= 1} onClick={() => set(p.item_id, p.quantity - 1)}><Minus /></Button>
                <Input type="number" min={1} className="w-16 text-center" aria-label={`${p.name} quantity`} value={p.quantity} onChange={(e) => set(p.item_id, Math.max(1, Number(e.target.value) || 1))} />
                <Button size="icon" variant="outline" aria-label="One more" disabled={p.quantity >= p.stock} onClick={() => set(p.item_id, p.quantity + 1)}><Plus /></Button>
              </div>
              <Button size="icon" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => onChange(picks.filter((x) => x !== p))}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const pieceCount = (picks: Pick[]) => picks.reduce((a, p) => a + p.quantity, 0)
const pickValue = (picks: Pick[]) => picks.reduce((a, p) => a + Number(p.price) * p.quantity, 0)

export function NewLoad() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const agents = useQuery({ queryKey: ['shop', 'agents'], queryFn: () => get<ShopAgent[]>('/shop/agents/') })
  const [agentId, setAgentId] = useState(params.get('agent') ?? '')
  const [picks, setPicks] = useState<Pick[]>([])
  const [notes, setNotes] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const free = (agents.data ?? []).filter((a) => !a.open_load)
  const chosen = agents.data?.find((a) => String(a.id) === agentId)
  return (
    <>
      <Link to="/shop/agents" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Field agents</Link>
      <PageHeader title="Give stock to an agent" description="It comes off the shop's stock now. What the agent doesn't sell comes back at check-in." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="surface p-4"><StockPicker picks={picks} onChange={setPicks} />{errors.lines && <p className="mt-2 text-sm text-destructive">{errors.lines}</p>}</section>
        <aside className="grid content-start gap-3 surface p-4">
          <Field label="Agent" htmlFor="ld-agent" error={errors.agent}>
            <NativeSelect id="ld-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">Choose…</option>
              {free.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
            </NativeSelect>
          </Field>
          {chosen?.open_load && <p className="text-sm text-amber-700">{chosen.full_name} already has stock out. <Link className="underline" to={`/shop/loads/${chosen.open_load.id}`}>Add to that load</Link>.</p>}
          <Field label="Note" htmlFor="ld-notes"><Input id="ld-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Route: Thika" /></Field>
          <p className="flex justify-between text-sm"><span>{pieceCount(picks)} pieces</span><span>worth <b>{money(pickValue(picks))}</b></span></p>
          <Button size="lg" disabled={busy || !agentId || !picks.length} onClick={() => run(async () => {
            setErrors({})
            try {
              const l = await post<Load>('/shop/loads/', { agent_id: Number(agentId), notes, lines: picks.map((p) => ({ item_id: p.item_id, quantity: p.quantity })) })
              qc.invalidateQueries({ queryKey: ['shop'] })
              toast.success(`${l.number} given to ${l.agent_name}`)
              navigate(`/shop/loads/${l.id}`, { replace: true })
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Give stock</Button>
        </aside>
      </div>
    </>
  )
}

export function LoadDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const qc = useQueryClient()
  const load = useQuery({ queryKey: ['shop', 'load', id], queryFn: () => get<Load>(`/shop/loads/${id}/`), refetchInterval: 60_000 })
  const [adding, setAdding] = useState(false)
  const [checking, setChecking] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  if (load.isLoading) return <Loading />
  const l = load.data
  if (!l) return <p className="text-sm text-muted-foreground">Load not found.</p>
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  const open = l.status === 'out' || l.status === 'submitted'
  const sold = l.sales.filter((s) => s.status === 'completed')
  const soldTotal = sold.reduce((a, s) => a + Number(s.total), 0)
  return (
    <>
      <Link to={`/shop/agents/${l.agent_id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> {l.agent_name}</Link>
      <PageHeader title={l.number} description={<span className="flex flex-wrap items-center gap-2">{l.agent_name} · given {dateTime(l.issued_at)} <LoadBadge load={l} /></span>}
        actions={<>
          {open && <Button onClick={() => setChecking(true)}>Check in</Button>}
          {l.status === 'out' && <Button variant="outline" onClick={() => setAdding(true)}><PackagePlus /> Add stock</Button>}
          {open && owner && !sold.length && <Button variant="ghost" onClick={() => setCancelling(true)}><Ban /> Cancel</Button>}
        </>} />
      {l.status === 'submitted' && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {l.agent_name} finished the day {dateTime(l.submitted_at)}{l.agent_cash !== null && ` and says they have ${money(l.agent_cash)} cash`}. Count the stock and cash, then check them in.
          {l.agent_note && <span className="block">Note: {l.agent_note}</span>}
        </p>
      )}
      {l.flagged && (
        <p className="mb-4 flex gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive"><AlertTriangle className="size-4 shrink-0" />
          Short: {[Number(l.stock_short_value) > 0 && `stock worth ${money(l.stock_short_value)}`, Number(l.cash_short) > 0 && `cash ${money(l.cash_short)}`].filter(Boolean).join(' and ')}.
        </p>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Sold" value={money(l.status === 'closed' ? l.sales_total : soldTotal)} hint={`${sold.length} sales`} />
        <StatCard label="Cash taken" value={money(l.money.cash ?? 0)} hint={l.status === 'closed' ? `${money(l.cash_received)} handed in` : undefined} />
        <StatCard label="M-Pesa / bank" value={money(Number(l.money.mpesa ?? 0) + Number(l.money.bank ?? 0))} hint="Check against the statement" />
        <StatCard label="Commission" value={l.status === 'closed' ? money(l.commission) : '—'} hint={l.status === 'closed' ? `${Number(l.commission_rate)}%` : 'Worked out at check-in'} />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Part</TableHead><TableHead className="text-right">Took</TableHead><TableHead className="text-right">Sold</TableHead>
              <TableHead className="text-right">{l.status === 'closed' ? 'Back' : 'Left'}</TableHead>
              {l.status === 'submitted' && <TableHead className="text-right">Agent says</TableHead>}
              {l.status === 'closed' && <TableHead className="text-right">Short</TableHead>}
            </TableRow></TableHeader>
            <TableBody>
              {l.lines.map((ln) => (
                <TableRow key={ln.item_id}>
                  <TableCell><Link to={`/shop/inventory/${ln.item_id}`} className="font-medium hover:underline">{ln.name}</Link><span className="block text-xs text-muted-foreground">{money(ln.unit_price)}</span></TableCell>
                  <TableCell className="text-right tabular-nums">{ln.quantity_out}</TableCell>
                  <TableCell className="text-right tabular-nums">{ln.sold}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.status === 'closed' ? ln.quantity_returned : ln.left}</TableCell>
                  {l.status === 'submitted' && <TableCell className={cn('text-right tabular-nums', ln.agent_returned !== ln.left && 'text-destructive')}>{ln.agent_returned ?? '—'}</TableCell>}
                  {l.status === 'closed' && <TableCell className={cn('text-right tabular-nums', ln.quantity_short > 0 && 'font-semibold text-destructive')}>{ln.quantity_short || '—'}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
        <section className="surface p-4">
          <h2 className="mb-2 font-semibold">Sales</h2>
          {l.sales.length ? (
            <ul className="divide-y text-sm">
              {l.sales.map((s) => (
                <li key={s.id}>
                  <Link to={`/shop/invoices/${s.id}`} className="flex justify-between gap-3 py-2 hover:underline">
                    <span><span className={cn('font-mono', s.status === 'cancelled' && 'line-through')}>{s.number}</span><span className="block text-xs text-muted-foreground">{dateTime(s.sold_at)} · {s.customer} · {s.method}</span></span>
                    <span className="text-right tabular-nums">{money(s.total)}{Number(s.discount) > 0 && <span className="block text-xs text-amber-700">−{money(s.discount)} discount</span>}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">No sales yet. They show here as the agent's phone sends them.</p>}
        </section>
      </div>
      <div className="mt-4 text-sm text-muted-foreground">
        {l.issued_by_name && <p>Given by {l.issued_by_name}{l.notes && ` · ${l.notes}`}</p>}
        {l.status === 'closed' && <p>Checked in {dateTime(l.closed_at)} by {l.closed_by_name}{l.check_note && ` · ${l.check_note}`}</p>}
        {l.status === 'cancelled' && <p>Cancelled: {l.check_note}</p>}
      </div>
      {adding && <AddStockDialog load={l} onClose={() => setAdding(false)} onDone={refresh} />}
      {checking && <CheckInDialog load={l} onClose={() => setChecking(false)} onDone={refresh} />}
      {cancelling && <ReasonDialog title={`Cancel ${l.number}?`} action="Cancel load" text="All the stock goes back on the shelf." onClose={() => setCancelling(false)}
        onConfirm={async (reason) => { await post(`/shop/loads/${l.id}/cancel/`, { reason }); refresh() }} />}
    </>
  )
}

function AddStockDialog({ load, onClose, onDone }: { load: Load; onClose: () => void; onDone: () => void }) {
  const [picks, setPicks] = useState<Pick[]>([])
  const [busy, run] = useBusy()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>Add stock to {load.number}</DialogTitle></DialogHeader>
        <StockPicker picks={picks} onChange={setPicks} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !picks.length} onClick={() => run(async () => {
            try {
              await post(`/shop/loads/${load.id}/add/`, { lines: picks.map((p) => ({ item_id: p.item_id, quantity: p.quantity })) })
              toast.success(`${pieceCount(picks)} more pieces given`)
              onDone(); onClose()
            } catch (e) { toast.error((e as Error).message) }
          })}>Add {pieceCount(picks) || ''} pieces</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CheckInDialog({ load, onClose, onDone }: { load: Load; onClose: () => void; onDone: () => void }) {
  const [counts, setCounts] = useState<Record<number, string>>(() => Object.fromEntries(load.lines.map((ln) => [ln.item_id, ''])))
  const [cash, setCash] = useState('')
  const [note, setNote] = useState('')
  const [busy, run] = useBusy()
  const expectedCash = Number(load.money.cash ?? 0)
  const short = load.lines.map((ln) => ({ ...ln, n: counts[ln.item_id] === '' ? null : Number(counts[ln.item_id]) }))
  const missingValue = short.reduce((a, ln) => a + (ln.n === null ? 0 : Math.max(ln.left - ln.n, 0)) * Number(ln.unit_price), 0)
  const cashShort = cash === '' ? 0 : expectedCash - Number(cash)
  const ready = short.every((ln) => ln.n !== null && ln.n >= 0 && ln.n <= ln.left) && cash !== ''
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Check in {load.agent_name}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Count what came back. It goes back on the shelf. Anything missing is recorded as short.</p>
        <ul className="divide-y rounded-lg border">
          {short.map((ln) => (
            <li key={ln.item_id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 text-sm"><span className="block font-medium">{ln.name}</span>
                <span className="text-xs text-muted-foreground">Should be {ln.left}{ln.agent_returned !== null && ` · agent says ${ln.agent_returned}`}</span></span>
              <span className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => setCounts({ ...counts, [ln.item_id]: String(ln.left) })}>All</Button>
                <Input type="number" min={0} max={ln.left} className={cn('w-20 text-center', ln.n !== null && ln.n < ln.left && 'border-destructive', ln.n !== null && ln.n > ln.left && 'border-destructive')}
                  aria-label={`${ln.name} counted`} value={counts[ln.item_id]} onChange={(e) => setCounts({ ...counts, [ln.item_id]: e.target.value })} />
              </span>
            </li>
          ))}
        </ul>
        <Field label={`Cash handed in (cash sales: ${money(expectedCash)})`} htmlFor="ci-cash">
          <div className="flex gap-2">
            <Input id="ci-cash" type="number" min={0} step="any" value={cash} onChange={(e) => setCash(e.target.value)} />
            <Button variant="outline" onClick={() => setCash(String(expectedCash))}>Exact</Button>
          </div>
        </Field>
        <Input placeholder="Note (optional)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
        {(missingValue > 0 || cashShort > 0) && (
          <p className="rounded-lg bg-destructive/10 p-2 text-sm text-destructive">
            Short: {[missingValue > 0 && `stock worth ${money(missingValue)}`, cashShort > 0 && `cash ${money(cashShort)}`].filter(Boolean).join(' and ')}. The load will be flagged.
          </p>
        )}
        {cashShort < 0 && <p className="text-sm text-amber-700">{money(-cashShort)} more cash than the cash sales.</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !ready} onClick={() => run(async () => {
            try {
              await post(`/shop/loads/${load.id}/check-in/`, { returned: Object.fromEntries(short.map((ln) => [ln.item_id, ln.n])), cash_received: cash, note })
              toast.success(`${load.agent_name} checked in`)
              onDone(); onClose()
            } catch (e) { toast.error((e as Error).message) }
          })}>Check in</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
