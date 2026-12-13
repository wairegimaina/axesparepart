import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Ban, ClipboardList, Plus, Truck, Wallet } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, Pager, StatCard, useBusy } from '@/components/common'
import { FilterTabs, PaymentDialog, ReasonDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { CodeInput } from '@/components/shop/CodeInput'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { date, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ShopSupplier } from '@/lib/shop'
import { cn } from '@/lib/utils'

interface Payables {
  suppliers: { id: number; name: string; phone: string; '0_30': string; '31_60': string; '61_90': string; '90_plus': string; total: string; overdue: string; due_soon: string }[]
  totals: Record<'0_30' | '31_60' | '61_90' | '90_plus' | 'total' | 'overdue' | 'due_soon', string>
  stock_value: string
  unpaid_stock: string
}

export function SupplierList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const view = params.get('view') ?? ''
  const [adding, setAdding] = useState(false)
  const q = { search: params.get('search') ?? '', page, status: view === 'archived' ? 'archived' : 'active' }
  const list = useQuery({ queryKey: ['shop', 'suppliers', q], queryFn: () => get<Paginated<ShopSupplier>>(`/shop/suppliers/${qs(q)}`), enabled: view !== 'owe', placeholderData: (p) => p })
  const owe = useQuery({ queryKey: ['shop', 'payables'], queryFn: () => get<Payables>('/shop/suppliers/payables/'), enabled: view === 'owe' })
  return (
    <>
      <PageHeader title="Suppliers" description="Who you buy parts from, and what you owe them."
        actions={<>
          <Button variant="outline" render={<Link to="/shop/purchases/new" />}><Truck /> Receive stock</Button>
          <Button onClick={() => setAdding(true)}><Plus /> New supplier</Button>
        </>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {view !== 'owe' && <Input className="w-full sm:w-64" placeholder="Name, contact, phone" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search suppliers" />}
        <FilterTabs name="view" options={[{ key: '', label: 'All' }, { key: 'owe', label: 'What we owe' }, { key: 'archived', label: 'Archived' }]} />
      </div>
      {view === 'owe' ? (owe.isLoading ? <Loading /> : owe.data && <PayablesTable d={owe.data} />) : list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Supplier</TableHead><TableHead className="hidden sm:table-cell">Phone</TableHead><TableHead className="hidden text-right md:table-cell">Days to pay</TableHead><TableHead className="text-right">We owe</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((s) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => navigate(`/shop/suppliers/${s.id}`)}>
                  <TableCell className="font-medium">{s.name}{s.contact_person && <span className="block text-xs font-normal text-muted-foreground">{s.contact_person}</span>}</TableCell>
                  <TableCell className="hidden sm:table-cell">{s.phone || '—'}</TableCell>
                  <TableCell className="hidden text-right md:table-cell">{s.payment_terms_days}</TableCell>
                  <TableCell className={cn('text-right tabular-nums', Number(s.balance) > 0 && 'font-semibold text-amber-700')}>{Number(s.balance) ? money(s.balance) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No suppliers here" action={<Button onClick={() => setAdding(true)}><Plus /> New supplier</Button>} />}
      {view !== 'owe' && list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
      {adding && <NewSupplierDialog onClose={() => setAdding(false)} onCreated={(s) => navigate(`/shop/suppliers/${s.id}`)} />}
    </>
  )
}

function PayablesTable({ d }: { d: Payables }) {
  const navigate = useNavigate()
  const cols = [['0_30', '0–30 days'], ['31_60', '31–60'], ['61_90', '61–90'], ['90_plus', 'Over 90']] as const
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="We owe suppliers" value={money(d.totals.total)} />
        <StatCard label="Overdue" value={money(d.totals.overdue)} tone={Number(d.totals.overdue) ? 'warn' : undefined} />
        <StatCard label="Due in the next 7 days" value={money(d.totals.due_soon)} />
        <StatCard label="Stock not yet paid for" value={money(d.unpaid_stock)} hint={`of ${money(d.stock_value)} stock at cost`} />
      </div>
      {d.suppliers.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Supplier</TableHead>{cols.map(([k, l]) => <TableHead key={k} className="text-right">{l}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.suppliers.map((s) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => navigate(`/shop/suppliers/${s.id}`)}>
                  <TableCell className="font-medium">{s.name}<span className="block text-xs font-normal text-muted-foreground">{s.phone}{Number(s.overdue) > 0 && <span className="text-destructive"> · {money(s.overdue)} overdue</span>}</span></TableCell>
                  {cols.map(([k]) => <TableCell key={k} className="text-right tabular-nums">{Number(s[k]) ? money(s[k]) : '—'}</TableCell>)}
                  <TableCell className="text-right font-semibold tabular-nums">{money(s.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="You don't owe any supplier" />}
    </>
  )
}

const blank = { name: '', contact_person: '', phone: '', email: '', address: '', kra_pin: '', payment_terms_days: 30, notes: '' }

export function NewSupplierDialog({ onClose, onCreated, initialName = '' }: { onClose: () => void; onCreated: (s: ShopSupplier) => void; initialName?: string }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ ...blank, name: initialName })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New supplier</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label="Business name" htmlFor="ns-name" error={errors.name}><Input id="ns-name" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Contact person" htmlFor="ns-contact"><Input id="ns-contact" value={f.contact_person} onChange={(e) => setF({ ...f, contact_person: e.target.value })} /></Field>
            <Field label="Phone" htmlFor="ns-phone"><Input id="ns-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          </div>
          <Field label="Days we get to pay" htmlFor="ns-days" hint="0 if you pay on delivery"><Input id="ns-days" type="number" min="0" value={f.payment_terms_days} onChange={(e) => setF({ ...f, payment_terms_days: Number(e.target.value) })} /></Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.name.trim()} onClick={() => run(async () => {
            setErrors({})
            try {
              const s = await post<ShopSupplier>('/shop/suppliers/', f)
              qc.invalidateQueries({ queryKey: ['shop', 'suppliers'] })
              toast.success(`${s.name} added`)
              onCreated(s)
              onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Save supplier</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface Statement {
  supplier: ShopSupplier
  opening: string
  closing: string
  entries: { date: string; kind: 'delivery' | 'payment' | 'return' | 'refund'; number: string; id: number; description: string; debit: string; credit: string; balance: string }[]
}

export function SupplierDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const [from, setFrom] = useState('')
  const [paying, setPaying] = useState(false)
  const [voiding, setVoiding] = useState<{ id: number; number: string } | null>(null)
  const st = useQuery({ queryKey: ['shop', 'supplier-statement', id, from], queryFn: () => get<Statement>(`/shop/suppliers/${id}/statement/${qs({ from })}`) })
  if (st.isLoading) return <Loading />
  if (!st.data) return <p className="text-sm text-muted-foreground">Supplier not found.</p>
  const s = st.data.supplier
  const owe = Number(s.balance)
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  return (
    <>
      <Link to="/shop/suppliers" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Suppliers</Link>
      <PageHeader title={s.name} description={[s.contact_person, s.phone].filter(Boolean).join(' · ')}
        actions={<>
          {owe > 0 && <Button onClick={() => setPaying(true)}><Wallet /> Pay supplier</Button>}
          <Button variant="outline" render={<Link to={`/shop/orders/new?supplier=${s.id}`} />}><ClipboardList /> Order parts</Button>
          <Button variant="outline" render={<Link to={`/shop/purchases/new?supplier=${s.id}`} />}><Truck /> Receive stock</Button>
          <Button variant="ghost" render={<Link to={`/shop/purchases?supplier=${s.id}`} />}>Deliveries</Button>
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label="We owe them" value={money(s.balance)} tone={owe > 0 ? 'warn' : undefined} />
        <StatCard label="Days to pay" value={s.payment_terms_days} />
      </div>
      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="surface p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Statement</h2>
            <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Statement from" />
          </div>
          {st.data.entries.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Details</TableHead><TableHead className="text-right">Bought</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">We owe</TableHead><TableHead /></TableRow></TableHeader>
                <TableBody>
                  {from && <TableRow><TableCell colSpan={4} className="text-muted-foreground">Brought forward</TableCell><TableCell className="text-right tabular-nums">{money(st.data.opening)}</TableCell><TableCell /></TableRow>}
                  {st.data.entries.map((e) => (
                    <TableRow key={`${e.kind}${e.number}${e.id}`}>
                      <TableCell className="text-sm">{date(e.date)}</TableCell>
                      <TableCell className="min-w-40 whitespace-normal">
                        {e.kind !== 'payment'
                          ? <Link to={`/shop/purchases/${e.id}`} className="font-mono text-sm text-primary hover:underline">{e.number}</Link>
                          : <span className="font-mono text-sm">{e.number}</span>}
                        <span className="block text-xs text-muted-foreground">{e.description}</span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{Number(e.debit) ? money(e.debit) : ''}</TableCell>
                      <TableCell className="text-right tabular-nums text-emerald-700">{Number(e.credit) ? money(e.credit) : ''}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{money(e.balance)}</TableCell>
                      <TableCell>{e.kind === 'payment' && <Button size="icon" variant="ghost" aria-label={`Void ${e.number}`} title="Void this payment" onClick={() => setVoiding({ id: e.id, number: e.number })}><Ban /></Button>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : <p className="text-sm text-muted-foreground">No deliveries or payments yet.</p>}
        </section>
        <SupplierForm supplier={s} onSaved={refresh} />
      </div>
      {paying && <PaymentDialog paying title={`Pay ${s.name}`} path={`/shop/suppliers/${s.id}/pay/`} owed={owe} onClose={() => setPaying(false)} onDone={refresh}>
        <p className="text-xs text-muted-foreground">It pays their oldest unpaid deliveries first.</p>
      </PaymentDialog>}
      {voiding && <ReasonDialog title={`Void ${voiding.number}?`} action="Void payment"
        text="Use this for a mistake (wrong amount, entered twice). The deliveries it paid show as owed again."
        onClose={() => setVoiding(null)}
        onConfirm={async (reason) => { await post(`/shop/supplier-payments/${voiding.id}/void/`, { reason }); refresh(); toast.success('Payment voided') }} />}
    </>
  )
}

function SupplierForm({ supplier, onSaved }: { supplier: ShopSupplier; onSaved: () => void }) {
  const [f, setF] = useState(supplier)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof ShopSupplier) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  return (
    <form className="grid content-start gap-3 surface p-5" onSubmit={(e) => {
      e.preventDefault()
      run(async () => {
        setErrors({})
        try {
          await patch(`/shop/suppliers/${supplier.id}/`, { name: f.name, contact_person: f.contact_person, phone: f.phone, email: f.email, address: f.address, kra_pin: f.kra_pin, payment_terms_days: Number(f.payment_terms_days) || 0, notes: f.notes })
          toast.success('Saved')
          onSaved()
        } catch (err) {
          if (err instanceof ApiError) setErrors(err.fields)
          toast.error((err as Error).message)
        }
      })
    }}>
      <h2 className="font-semibold">Details</h2>
      <Field label="Business name" htmlFor="sf-name" error={errors.name}><Input id="sf-name" value={f.name} onChange={up('name')} /></Field>
      <Field label="Contact person" htmlFor="sf-contact"><Input id="sf-contact" value={f.contact_person} onChange={up('contact_person')} /></Field>
      <Field label="Phone" htmlFor="sf-phone"><Input id="sf-phone" value={f.phone} onChange={up('phone')} /></Field>
      <Field label="Email" htmlFor="sf-email" error={errors.email}><Input id="sf-email" type="email" value={f.email} onChange={up('email')} /></Field>
      <Field label="Address" htmlFor="sf-addr"><Input id="sf-addr" value={f.address} onChange={up('address')} /></Field>
      <Field label="KRA PIN" htmlFor="sf-pin"><CodeInput id="sf-pin" value={f.kra_pin} onChange={(v) => setF((p) => ({ ...p, kra_pin: v }))} /></Field>
      <Field label="Days we get to pay" htmlFor="sf-days"><Input id="sf-days" type="number" min="0" value={f.payment_terms_days} onChange={up('payment_terms_days')} /></Field>
      <Field label="Notes" htmlFor="sf-notes"><Textarea id="sf-notes" rows={2} value={f.notes} onChange={up('notes')} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Save</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => run(async () => { await patch(`/shop/suppliers/${supplier.id}/`, { is_active: !supplier.is_active }); onSaved(); toast.success(supplier.is_active ? 'Archived' : 'Restored') })}>
          {supplier.is_active ? 'Archive' : 'Restore'}
        </Button>
      </div>
    </form>
  )
}
