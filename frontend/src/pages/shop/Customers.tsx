import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, MessageCircle, Plus, Printer, Wallet } from 'lucide-react'
import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, Pager, StatCard, useBusy } from '@/components/common'
import { NewCustomerDialog } from '@/components/shop/CustomerPicker'
import { FilterTabs, PaymentDialog, useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { CodeInput } from '@/components/shop/CodeInput'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { date, money } from '@/lib/format'
import { printHtml } from '@/lib/print'
import { StatementPaper, type StatementData } from '@/components/shop/StatementPaper'
import type { Paginated } from '@/lib/types'
import { useShopSettings, whatsappLink, type ShopCustomer } from '@/lib/shop'
import { cn } from '@/lib/utils'

interface Debtors {
  customers: { id: number; name: string; phone: string; credit_limit: string; '0_30': string; '31_60': string; '61_90': string; '90_plus': string; total: string; overdue: string; oldest: string }[]
  totals: Record<'0_30' | '31_60' | '61_90' | '90_plus' | 'total' | 'overdue', string>
}

export function CustomerList() {
  const navigate = useNavigate()
  const { params, set, page } = useListParams()
  const view = params.get('view') ?? ''
  const [adding, setAdding] = useState(false)
  const q = { search: params.get('search') ?? '', page, status: view === 'archived' ? 'archived' : 'active' }
  const list = useQuery({ queryKey: ['shop', 'customers', q], queryFn: () => get<Paginated<ShopCustomer>>(`/shop/customers/${qs(q)}`), enabled: view !== 'owing', placeholderData: (p) => p })
  const debtors = useQuery({ queryKey: ['shop', 'debtors'], queryFn: () => get<Debtors>('/shop/customers/debtors/'), enabled: view === 'owing' })
  return (
    <>
      <PageHeader title="Customers" description="Mechanics, garages and regulars. Customers with a credit limit can buy now and pay later."
        actions={<Button onClick={() => setAdding(true)}><Plus /> New customer</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {view !== 'owing' && <Input className="w-full sm:w-64" placeholder="Name, business, phone" defaultValue={q.search} key={q.search}
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} aria-label="Search customers" />}
        <FilterTabs name="view" options={[{ key: '', label: 'All' }, { key: 'owing', label: 'Who owes us' }, { key: 'archived', label: 'Archived' }]} />
      </div>
      {view === 'owing' ? (debtors.isLoading ? <Loading /> : debtors.data && <DebtorsTable d={debtors.data} />) : list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Customer</TableHead><TableHead className="hidden sm:table-cell">Phone</TableHead><TableHead className="hidden text-right md:table-cell">Credit limit</TableHead><TableHead className="text-right">Owes</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/shop/customers/${c.id}`)}>
                  <TableCell className="font-medium">{c.display_name}{c.business_name && <span className="block text-xs font-normal text-muted-foreground">{c.name}</span>}</TableCell>
                  <TableCell className="hidden sm:table-cell">{c.phone || '—'}</TableCell>
                  <TableCell className="hidden text-right tabular-nums md:table-cell">{Number(c.credit_limit) ? money(c.credit_limit) : 'Cash only'}</TableCell>
                  <TableCell className={cn('text-right tabular-nums', Number(c.balance) > 0 && 'font-semibold text-amber-700')}>{Number(c.balance) ? money(c.balance) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No customers here" action={<Button onClick={() => setAdding(true)}><Plus /> New customer</Button>} />}
      {view !== 'owing' && list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
      {adding && <NewCustomerDialog onClose={() => setAdding(false)} onCreated={(c) => navigate(`/shop/customers/${c.id}`)} />}
    </>
  )
}

function DebtorsTable({ d }: { d: Debtors }) {
  const navigate = useNavigate()
  if (!d.customers.length) return <EmptyState title="Nobody owes the shop money" />
  const cols = [['0_30', '0–30 days'], ['31_60', '31–60'], ['61_90', '61–90'], ['90_plus', 'Over 90']] as const
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Owed to the shop" value={money(d.totals.total)} />
        <StatCard label="Overdue" value={money(d.totals.overdue)} tone={Number(d.totals.overdue) ? 'warn' : undefined} />
        <StatCard label="Over 60 days" value={money(Number(d.totals['61_90']) + Number(d.totals['90_plus']))} />
        <StatCard label="Customers owing" value={d.customers.length} />
      </div>
      <div className="overflow-x-auto surface">
        <Table>
          <TableHeader><TableRow><TableHead>Customer</TableHead>{cols.map(([k, l]) => <TableHead key={k} className="text-right">{l}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
          <TableBody>
            {d.customers.map((c) => (
              <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/shop/customers/${c.id}`)}>
                <TableCell className="font-medium">{c.name}<span className="block text-xs font-normal text-muted-foreground">{c.phone}{Number(c.overdue) > 0 && <span className="text-destructive"> · {money(c.overdue)} overdue</span>}</span></TableCell>
                {cols.map(([k]) => <TableCell key={k} className={cn('text-right tabular-nums', (k === '61_90' || k === '90_plus') && Number(c[k]) > 0 && 'text-destructive')}>{Number(c[k]) ? money(c[k]) : '—'}</TableCell>)}
                <TableCell className="text-right font-semibold tabular-nums">{money(c.total)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}

interface Statement extends StatementData {
  customer: ShopCustomer
}

/** WhatsApp the customer a link to their statement. The window opens first so the phone doesn't block it. */
async function sendStatement(c: ShopCustomer, owes: number, shopName: string, howToPay: string) {
  const w = window.open('', '_blank')
  try {
    const { token } = await post<{ token: string }>(`/shop/customers/${c.id}/share/`)
    const link = `${window.location.origin}/s/${token}`
    const text = owes > 0
      ? `Hello ${c.name}, this is ${shopName}. Your account balance is ${money(owes)}. Your statement: ${link}${howToPay ? `\n${howToPay}` : ''}\nThank you.`
      : `Hello ${c.name}, this is ${shopName}. Here is your account statement: ${link}\nThank you.`
    if (w) w.location.href = whatsappLink(c.phone, text)
  } catch (e) {
    w?.close()
    toast.error((e as Error).message)
  }
}

export function CustomerDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const shop = useShopSettings()
  const [from, setFrom] = useState('')
  const [paying, setPaying] = useState(false)
  const st = useQuery({ queryKey: ['shop', 'statement', id, from], queryFn: () => get<Statement>(`/shop/customers/${id}/statement/${qs({ from })}`) })
  if (st.isLoading) return <Loading />
  if (!st.data) return <p className="text-sm text-muted-foreground">Customer not found.</p>
  const c = st.data.customer
  const owes = Number(c.balance)
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  return (
    <>
      <Link to="/shop/customers" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Customers</Link>
      <PageHeader title={c.display_name} description={[c.business_name && c.name, c.phone].filter(Boolean).join(' · ')}
        actions={<>
          {owes > 0 && <Button onClick={() => setPaying(true)}><Wallet /> Receive payment</Button>}
          <Button variant="outline" render={<Link to={`/shop/invoices?search=${encodeURIComponent(c.phone || c.name)}`} />}>Sales</Button>
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label="Owes now" value={money(c.balance)} tone={owes > 0 ? 'warn' : undefined} />
        <StatCard label="Credit limit" value={Number(c.credit_limit) ? money(c.credit_limit) : 'Cash only'} hint={Number(c.credit_limit) ? `${money(Math.max(Number(c.credit_limit) - owes, 0))} left · ${c.payment_terms_days} days to pay` : undefined} />
      </div>
      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="surface p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Statement</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Statement from" />
              <Button variant="outline" size="sm" disabled={!shop.data} onClick={() => printHtml(renderToStaticMarkup(<StatementPaper st={st.data!} shop={shop.data!} name={c.display_name} phone={c.phone} from={from} printedOn={new Date().toISOString()} />), '@media print { @page { size: A4; margin: 14mm; } }')}><Printer /> Print</Button>
              {c.phone && <Button size="sm" className="bg-[#25D366] text-white hover:bg-[#1fb457]" onClick={() => sendStatement(c, owes, shop.data?.name ?? 'the shop', shop.data?.payment_details ?? '')}><MessageCircle /> {owes > 0 ? 'Send statement' : 'WhatsApp statement'}</Button>}
            </div>
          </div>
          {st.data.entries.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Details</TableHead><TableHead className="text-right">Charged</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Balance</TableHead></TableRow></TableHeader>
                <TableBody>
                  {from && <TableRow><TableCell colSpan={4} className="text-muted-foreground">Brought forward</TableCell><TableCell className="text-right tabular-nums">{money(st.data.opening)}</TableCell></TableRow>}
                  {st.data.entries.map((e) => (
                    <TableRow key={`${e.kind}${e.number}${e.id}`}>
                      <TableCell className="text-sm">{date(e.date)}</TableCell>
                      <TableCell className="min-w-40 whitespace-normal"><Link to={e.kind === 'payment' ? `/shop/receipts/${e.id}` : `/shop/invoices/${e.id}`} className="font-mono text-sm text-primary hover:underline">{e.number}</Link><span className="block text-xs text-muted-foreground">{e.description}</span></TableCell>
                      <TableCell className="text-right tabular-nums">{Number(e.debit) ? money(e.debit) : ''}</TableCell>
                      <TableCell className="text-right tabular-nums text-emerald-700">{Number(e.credit) ? money(e.credit) : ''}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{money(e.balance)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : <p className="text-sm text-muted-foreground">No sales or payments yet.</p>}
        </section>
        <CustomerForm customer={c} onSaved={refresh} />
      </div>
      {paying && <PaymentDialog title={`Payment from ${c.display_name}`} path={`/shop/customers/${c.id}/pay/`} owed={owes} onClose={() => setPaying(false)} onDone={refresh}>
        <p className="text-xs text-muted-foreground">It pays their oldest unpaid sales first.</p>
      </PaymentDialog>}
    </>
  )
}

function CustomerForm({ customer, onSaved }: { customer: ShopCustomer; onSaved: () => void }) {
  const [f, setF] = useState(customer)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof ShopCustomer) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  return (
    <form className="grid content-start gap-3 surface p-5" onSubmit={(e) => {
      e.preventDefault()
      run(async () => {
        setErrors({})
        try {
          await patch(`/shop/customers/${customer.id}/`, { name: f.name, business_name: f.business_name, phone: f.phone, email: f.email, address: f.address, kra_pin: f.kra_pin, credit_limit: f.credit_limit || '0', payment_terms_days: Number(f.payment_terms_days) || 0, is_wholesale: !!f.is_wholesale, notes: f.notes })
          toast.success('Saved')
          onSaved()
        } catch (err) {
          if (err instanceof ApiError) setErrors(err.fields)
          toast.error((err as Error).message)
        }
      })
    }}>
      <h2 className="font-semibold">Details</h2>
      <Field label="Name" htmlFor="cf-name" error={errors.name}><Input id="cf-name" value={f.name} onChange={up('name')} /></Field>
      <Field label="Business" htmlFor="cf-biz"><Input id="cf-biz" value={f.business_name} onChange={up('business_name')} /></Field>
      <Field label="Phone" htmlFor="cf-phone" error={errors.phone}><Input id="cf-phone" value={f.phone} onChange={up('phone')} /></Field>
      <Field label="Email" htmlFor="cf-email" error={errors.email}><Input id="cf-email" type="email" value={f.email} onChange={up('email')} /></Field>
      <Field label="Address" htmlFor="cf-addr"><Input id="cf-addr" value={f.address} onChange={up('address')} /></Field>
      <Field label="KRA PIN" htmlFor="cf-pin"><CodeInput id="cf-pin" value={f.kra_pin} onChange={(v) => setF((p) => ({ ...p, kra_pin: v }))} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Credit limit" htmlFor="cf-limit" hint="0 = cash only" error={errors.credit_limit}><Input id="cf-limit" type="number" min="0" value={f.credit_limit} onChange={up('credit_limit')} /></Field>
        <Field label="Days to pay" htmlFor="cf-days"><Input id="cf-days" type="number" min="0" value={f.payment_terms_days} onChange={up('payment_terms_days')} /></Field>
      </div>
      <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={!!f.is_wholesale} onCheckedChange={(v) => setF((p) => ({ ...p, is_wholesale: !!v }))} />
        <span>Wholesale customer <span className="block text-xs text-muted-foreground">Their sales and quotations start at wholesale prices.</span></span></label>
      <Field label="Notes" htmlFor="cf-notes"><Textarea id="cf-notes" rows={2} value={f.notes} onChange={up('notes')} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Save</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => run(async () => { await patch(`/shop/customers/${customer.id}/`, { is_active: !customer.is_active }); onSaved(); toast.success(customer.is_active ? 'Archived' : 'Restored') })}>
          {customer.is_active ? 'Archive' : 'Restore'}
        </Button>
      </div>
    </form>
  )
}
