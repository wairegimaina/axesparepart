import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, MessageCircle, Plus, Wallet } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, Pager, StatCard, useBusy } from '@/components/common'
import { CodeInput } from '@/components/shop/CodeInput'
import { MechanicDialog } from '@/components/shop/MechanicPicker'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useShopOwner } from '@/hooks/useShopOwner'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import { PAYMENT_METHODS, useShopSettings, whatsappLink, type MechanicPayout, type PaymentMethod, type ShopMechanic } from '@/lib/shop'
import type { Paginated } from '@/lib/types'
import { cn } from '@/lib/utils'

/** Mechanics (fundis) who bring customers, and their loyalty points. */
export function MechanicList() {
  const navigate = useNavigate()
  const settings = useShopSettings()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'active' | 'archived'>('active')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const list = useQuery({
    queryKey: ['shop', 'mechanics', search, status, page],
    queryFn: () => get<Paginated<ShopMechanic>>(`/shop/mechanics/${qs({ search, status, page })}`),
    placeholderData: (p) => p,
  })
  const s = settings.data
  return (
    <>
      <PageHeader title="Mechanics" description={s?.loyalty_enabled
        ? `Fundis earn 1 point for every ${money(s.loyalty_spend_per_point)} of the sales they bring. 1 point = ${money(s.loyalty_point_value)}. Pick the mechanic on the counter sale.`
        : 'Loyalty points are off (My Shop → Settings).'}
        actions={<Button onClick={() => setAdding(true)}><Plus /> New mechanic</Button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <Input className="w-full sm:w-72" placeholder="Search name, phone or garage" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} aria-label="Search mechanics" />
        {(['active', 'archived'] as const).map((t) => (
          <Button key={t} size="sm" variant={status === t ? 'default' : 'outline'} onClick={() => { setStatus(t); setPage(1) }}>{t === 'active' ? 'Active' : 'Archived'}</Button>
        ))}
      </div>
      {list.isLoading ? <Loading /> : !list.data?.results.length ? (
        <EmptyState title={search ? 'No mechanic found' : 'No mechanics yet'} description="Add the fundis who bring you customers. They earn points on every sale they bring." />
      ) : (
        <div className="surface">
          <Table>
            <TableHeader><TableRow><TableHead>Mechanic</TableHead><TableHead className="hidden sm:table-cell">Garage</TableHead><TableHead className="text-right">Points</TableHead><TableHead className="text-right">Worth</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((m) => (
                <TableRow key={m.id} className="cursor-pointer" onClick={() => navigate(`/shop/mechanics/${m.id}`)}>
                  <TableCell><span className="font-medium">{m.name}</span><span className="block text-xs text-muted-foreground">{m.phone}</span></TableCell>
                  <TableCell className="hidden sm:table-cell">{m.garage || '—'}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{m.points}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(m.points_value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="px-4 pb-4"><Pager page={page} count={list.data.count} onPage={setPage} /></div>
        </div>
      )}
      {adding && <MechanicDialog onClose={() => setAdding(false)} onSaved={(m) => navigate(`/shop/mechanics/${m.id}`)} />}
    </>
  )
}

interface PointSale { id: number; number: string; sold_at: string; customer: string; total: string; points: number }

export function MechanicDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const owner = useShopOwner()
  const settings = useShopSettings()
  const m = useQuery({ queryKey: ['shop', 'mechanics', 'one', id], queryFn: () => get<ShopMechanic>(`/shop/mechanics/${id}/`) })
  const sales = useQuery({ queryKey: ['shop', 'mechanics', 'sales', id], queryFn: () => get<PointSale[]>(`/shop/mechanics/${id}/sales/`) })
  const payouts = useQuery({ queryKey: ['shop', 'mechanics', 'payouts', id], queryFn: () => get<MechanicPayout[]>(`/shop/mechanics/${id}/payouts/`) })
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [busy, run] = useBusy()
  if (m.isLoading) return <Loading />
  if (!m.data) return <p className="text-sm text-muted-foreground">Mechanic not found.</p>
  const mech = m.data
  const min = settings.data?.loyalty_min_redeem ?? 0
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop', 'mechanics'] })
  const voidPayout = (p: MechanicPayout) => {
    const reason = window.prompt(`Void payout ${p.number}? The ${p.points} points go back to ${mech.name}. Why?`)
    if (!reason) return
    run(async () => {
      try { await post(`/shop/mechanics/${mech.id}/payouts/${p.id}/void/`, { reason }); toast.success('Voided'); refresh() } catch (e) { toast.error((e as Error).message) }
    })
  }
  const message = `Hello ${mech.name}, you have ${mech.points} loyalty points at ${settings.data?.name ?? 'our shop'}, worth ${money(mech.points_value)}. Thank you for bringing your customers!`
  return (
    <>
      <Link to="/shop/mechanics" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Mechanics</Link>
      <PageHeader title={mech.name} description={[mech.phone, mech.garage, !mech.is_active && 'Archived'].filter(Boolean).join(' · ')}
        actions={<>
          {owner && mech.points > 0 && <Button onClick={() => setPaying(true)}><Wallet /> Pay out points</Button>}
          {mech.phone && <Button variant="outline" render={<a href={whatsappLink(mech.phone, message)} target="_blank" rel="noreferrer" />}><MessageCircle /> Send points</Button>}
          <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          <Button variant="ghost" disabled={busy} onClick={() => run(async () => { await patch(`/shop/mechanics/${mech.id}/`, { is_active: !mech.is_active }); refresh(); toast.success(mech.is_active ? 'Archived' : 'Restored') })}>
            {mech.is_active ? 'Archive' : 'Restore'}
          </Button>
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Points now" value={mech.points} hint={min ? `Cash out from ${min} points` : undefined} />
        <StatCard label="Worth" value={money(mech.points_value)} />
        <StatCard label="Sales brought" value={sales.data?.length ?? '…'} />
        <StatCard label="Paid out so far" value={money((payouts.data ?? []).filter((p) => !p.voided_at).reduce((a, p) => a + Number(p.amount), 0))} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="surface p-4">
          <h2 className="mb-3 font-semibold">Sales that earned points</h2>
          {!sales.data?.length ? <p className="text-sm text-muted-foreground">None yet. Pick {mech.name} on a counter sale.</p> : (
            <ul className="divide-y text-sm">
              {sales.data.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                  <span><Link to={`/shop/invoices/${s.id}`} className="font-mono hover:underline">{s.number}</Link><span className="block text-xs text-muted-foreground">{dateTime(s.sold_at)} · {s.customer} · {money(s.total)}</span></span>
                  <span className="font-semibold text-emerald-700 tabular-nums">+{s.points}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="surface p-4">
          <h2 className="mb-3 font-semibold">Payouts</h2>
          {!payouts.data?.length ? <p className="text-sm text-muted-foreground">No payouts yet.</p> : (
            <ul className="divide-y text-sm">
              {payouts.data.map((p) => (
                <li key={p.id} className={cn('flex items-center justify-between gap-3 py-2', p.voided_at && 'opacity-60')}>
                  <span>
                    <span className="font-mono">{p.number}</span> · {money(p.amount)} by {p.method_display}{p.reference && ` ${p.reference}`}
                    <span className="block text-xs text-muted-foreground">{dateTime(p.paid_at)}{p.paid_by_name && ` · ${p.paid_by_name}`}{p.voided_at && ` · void: ${p.void_reason}`}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="font-semibold text-destructive tabular-nums">−{p.points}</span>
                    {owner && !p.voided_at && <Button size="sm" variant="ghost" disabled={busy} onClick={() => voidPayout(p)}>Void</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {editing && <MechanicDialog mechanic={mech} onClose={() => setEditing(false)} onSaved={refresh} />}
      {paying && <PayPointsDialog mechanic={mech} onClose={() => setPaying(false)} onDone={refresh} />}
    </>
  )
}

function PayPointsDialog({ mechanic, onClose, onDone }: { mechanic: ShopMechanic; onClose: () => void; onDone: () => void }) {
  const settings = useShopSettings()
  const value = Number(settings.data?.loyalty_point_value ?? 0)
  const min = settings.data?.loyalty_min_redeem ?? 0
  const [points, setPoints] = useState(String(mechanic.points))
  const [method, setMethod] = useState<PaymentMethod>('mpesa')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const n = Math.floor(Number(points) || 0)
  const problem = n <= 0 ? 'Enter the points.' : n > mechanic.points ? `Only ${mechanic.points} points.` : n < min ? `At least ${min} points at a time.` : ''
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Pay {mechanic.name}</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label={`Points to cash out (has ${mechanic.points})`} htmlFor="pp-points" error={errors.points || (points ? problem : '')}>
            <Input id="pp-points" type="number" min={min} max={mechanic.points} inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value)} />
          </Field>
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-lg font-semibold text-emerald-900">Pay {money(n * value)}</p>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Paid by">
            {PAYMENT_METHODS.slice(0, 3).map((m) => (
              <button key={m.value} type="button" role="radio" aria-checked={method === m.value} onClick={() => setMethod(m.value)}
                className={cn('rounded-lg border px-3 py-2 text-sm font-medium', method === m.value ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted')}>{m.label}</button>
            ))}
          </div>
          {method !== 'cash' && (
            <Field label={method === 'mpesa' ? 'M-Pesa code' : 'Reference'} htmlFor="pp-ref" error={errors.reference}>
              <CodeInput id="pp-ref" mpesa={method === 'mpesa'} value={reference} onChange={setReference} />
            </Field>
          )}
          {method === 'cash' && <p className="text-xs text-muted-foreground">Cash comes out of today's till (shown in End of day).</p>}
          <Field label="Note" htmlFor="pp-note"><Input id="pp-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !!problem || (method === 'mpesa' && !reference.trim())} onClick={() => run(async () => {
            setErrors({})
            try {
              const p = await post<MechanicPayout>(`/shop/mechanics/${mechanic.id}/pay/`, { points: n, method, reference, note })
              toast.success(`${p.number}: paid ${money(p.amount)}`)
              onDone()
              onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Pay {money(n * value)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
