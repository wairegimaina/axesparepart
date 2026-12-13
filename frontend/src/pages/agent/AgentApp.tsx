import { CheckCircle2, CloudOff, History, LogOut, MessageCircle, Minus, Package, Plus, RefreshCw, Receipt, ShoppingCart, Trash2, Wifi } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Loading } from '@/components/common'
import { CameraButton } from '@/components/shop/CameraScan'
import { cleanCode, CodeInput } from '@/components/shop/CodeInput'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { homeFor, useLogout, useMe } from '@/hooks/useAuth'
import { useScanner } from '@/hooks/useScanner'
import {
  dismissRejected, finishDay, forgetPhoneData, recordSale, rememberMe, shareText, stockLeft, sync, todaysSales, useAgentStore, useAgentSync,
  type AgentSale, type AgentToday, type LoadLine,
} from '@/lib/agentStore'
import { money } from '@/lib/format'
import { useAgentApp } from '@/lib/installApp'
import { whatsappLink } from '@/lib/shop'
import { cn } from '@/lib/utils'

/** The field agent's phone app at /agent. Works offline: see lib/agentStore. */
export default function AgentApp() {
  useAgentApp()
  const me = useMe()
  const store = useAgentStore()
  // Someone else's unsent sales are on this phone: don't mix them up.
  const mismatch = !!(me.data && store.me && me.data.id !== store.me.id && store.local.some((l) => l.state === 'pending'))
  useEffect(() => {
    if (me.data?.role === 'agent' && !mismatch) rememberMe(me.data)
  }, [me.data, mismatch])

  // Signed out (the server says so), or another kind of account.
  if (me.data === null) return <Navigate to="/login?next=/agent" replace />
  if (me.data && me.data.role !== 'agent') return <Navigate to={homeFor(me.data)} replace />
  // With no signal, the account saved on this phone is used.
  const who = me.data ?? store.me
  if (!who) return me.fetchStatus === 'paused' || me.isError ? <NoSignalFirstTime /> : <Loading />
  if (mismatch) return <Mismatch />
  return <Shell />
}

function NoSignalFirstTime() {
  return (
    <div className="grid min-h-svh place-items-center bg-[#0b1b3f] p-6 text-center text-white">
      <div className="grid max-w-xs gap-3">
        <CloudOff className="mx-auto size-10 opacity-80" />
        <h1 className="text-xl font-semibold">No connection</h1>
        <p className="opacity-80">Open the app once with internet so it can save your stock on this phone. After that it works without a signal.</p>
        <Button onClick={() => location.reload()}>Try again</Button>
      </div>
    </div>
  )
}

function Mismatch() {
  return (
    <div className="grid min-h-svh place-items-center p-6 text-center">
      <div className="grid max-w-sm gap-3">
        <h1 className="text-xl font-semibold">Another agent's sales are on this phone</h1>
        <p className="text-muted-foreground">They haven't reached the shop yet. Sign in as that agent with internet so they're sent, then switch.</p>
        <LogoutButton />
      </div>
    </div>
  )
}

function LogoutButton() {
  const logout = useLogout()
  const navigate = useNavigate()
  const store = useAgentStore()
  const unsent = store.local.filter((l) => l.state === 'pending').length
  return (
    <Button variant="ghost" size="sm" className="text-inherit" onClick={async () => {
      if (unsent) { toast.error(`${unsent} sale${unsent === 1 ? '' : 's'} not sent yet. Get a signal first.`); return }
      try { await logout() } catch { /* offline: just leave */ }
      forgetPhoneData()
      navigate('/login?next=/agent', { replace: true })
    }}><LogOut className="size-4" /> Sign out</Button>
  )
}

function Shell() {
  useAgentSync()
  // Load the camera barcode reader now, while there's a signal, so it's saved for offline use.
  useEffect(() => { void import('@zxing/browser').catch(() => {}) }, [])
  const s = useAgentStore()
  const unsent = s.local.filter((l) => l.state === 'pending').length
  const rejected = s.local.filter((l) => l.state === 'rejected').length
  const today = s.today
  return (
    <div className="mx-auto flex min-h-svh max-w-lg flex-col bg-muted/30">
      <header className="sticky top-0 z-20 bg-[#0b1b3f] px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3 text-white">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs tracking-wide text-yellow-300 uppercase">Axe Agent</p>
            <p className="truncate font-semibold">{today?.agent.name ?? s.me?.full_name}</p>
          </div>
          <button type="button" onClick={() => void sync()} className={cn('flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium',
            s.online ? 'bg-emerald-500/20 text-emerald-200' : 'bg-amber-400/20 text-amber-200')}>
            {s.syncing ? <RefreshCw className="size-3.5 animate-spin" /> : s.online ? <Wifi className="size-3.5" /> : <CloudOff className="size-3.5" />}
            {s.online ? 'Online' : 'Offline'}{unsent ? ` · ${unsent} to send` : ''}
          </button>
        </div>
        {s.signedOut && <Link to="/login?next=/agent" className="mt-2 block rounded-lg bg-amber-400 px-3 py-2 text-sm font-medium text-black">Sign in again to send your sales →</Link>}
        {rejected > 0 && <Link to="/agent/sales" className="mt-2 block rounded-lg bg-red-500 px-3 py-2 text-sm font-medium">{rejected} sale{rejected === 1 ? ' was' : 's were'} refused by the shop. Tap to see.</Link>}
      </header>
      <main className="flex-1 px-3 py-4 pb-24">
        {!today ? (s.syncing ? <Loading /> : <p className="p-6 text-center text-muted-foreground">{s.lastError || 'Loading your stock…'}</p>)
          : !today.load ? <NoLoad today={today} />
            : today.load.status === 'submitted' ? <Submitted today={today} />
              : (
                <Routes>
                  <Route index element={<Sell today={today} />} />
                  <Route path="stock" element={<Stock today={today} />} />
                  <Route path="sales" element={<Sales today={today} />} />
                  <Route path="finish" element={<Finish today={today} />} />
                  <Route path="*" element={<Navigate to="/agent" replace />} />
                </Routes>
              )}
      </main>
      {today?.load?.status === 'out' && (
        <nav className="fixed inset-x-0 bottom-0 z-20 mx-auto grid max-w-lg grid-cols-4 border-t bg-card pb-[env(safe-area-inset-bottom)]">
          {[{ to: '/agent', label: 'Sell', icon: ShoppingCart, end: true }, { to: '/agent/stock', label: 'My stock', icon: Package },
            { to: '/agent/sales', label: 'Sales', icon: Receipt }, { to: '/agent/finish', label: 'End day', icon: CheckCircle2 }].map((t) => (
            <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => cn('flex flex-col items-center gap-0.5 py-2.5 text-xs', isActive ? 'text-primary' : 'text-muted-foreground')}>
              <t.icon className="size-5" />{t.label}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  )
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn('rounded-xl border bg-card p-4 shadow-sm', className)}>{children}</section>
}

function NoLoad({ today }: { today: AgentToday }) {
  return (
    <div className="grid gap-4">
      <Card className="text-center">
        <Package className="mx-auto mb-2 size-10 text-muted-foreground" />
        <h1 className="text-lg font-semibold">No stock with you</h1>
        <p className="text-sm text-muted-foreground">When the shop gives you your stock for the day, it shows here. Keep the app open with internet once so it saves.</p>
        <Button className="mt-3" variant="outline" onClick={() => void sync()}><RefreshCw /> Check now</Button>
      </Card>
      <Commission today={today} />
      <div className="flex justify-center"><LogoutButton /></div>
    </div>
  )
}

function Commission({ today }: { today: AgentToday }) {
  return (
    <Card>
      <p className="flex justify-between"><span>Commission owed to you</span><b>{money(today.agent.commission_owed)}</b></p>
      <p className="text-xs text-muted-foreground">{Number(today.agent.commission_rate)}% of what you sell, worked out when the shop checks you in.</p>
      {today.history.length > 0 && (
        <ul className="mt-3 divide-y text-sm">
          {today.history.map((h) => (
            <li key={h.number} className="flex justify-between py-1.5">
              <span>{new Date(h.closed_at).toLocaleDateString()} {h.flagged && <span className="text-destructive">· flagged</span>}</span>
              <span>sold {money(h.sales_total)} · <b>{money(h.commission)}</b></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Submitted({ today }: { today: AgentToday }) {
  return (
    <div className="grid gap-4">
      <Card className="text-center">
        <History className="mx-auto mb-2 size-10 text-muted-foreground" />
        <h1 className="text-lg font-semibold">Day finished</h1>
        <p className="text-sm text-muted-foreground">Bring the stock and cash to the shop. Staff will count them and check you in.</p>
        <Button className="mt-3" variant="outline" onClick={() => void sync()}><RefreshCw /> Check now</Button>
      </Card>
      <Commission today={today} />
    </div>
  )
}

// ---------- selling ----------

interface CartLine { item_id: number; quantity: number; unit_price: string }

function Sell({ today }: { today: AgentToday }) {
  const s = useAgentStore()
  const load = today.load!
  const left = useMemo(() => stockLeft(s), [s])
  const byId = useMemo(() => Object.fromEntries(load.lines.map((l) => [l.item_id, l])), [load])
  const [cart, setCart] = useState<CartLine[]>([])
  const [q, setQ] = useState('')
  const [discount, setDiscount] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [method, setMethod] = useState<'cash' | 'mpesa' | 'bank'>('cash')
  const [ref, setRef] = useState('')
  const [given, setGiven] = useState('')
  const [done, setDone] = useState<string | null>(null)

  const inCart = (id: number) => cart.find((c) => c.item_id === id)?.quantity ?? 0
  const add = (ln: LoadLine) => {
    if ((left[ln.item_id] ?? 0) - inCart(ln.item_id) <= 0) { toast.error(`No ${ln.name} left`); return }
    setCart((c) => c.some((x) => x.item_id === ln.item_id)
      ? c.map((x) => (x.item_id === ln.item_id ? { ...x, quantity: x.quantity + 1 } : x))
      : [...c, { item_id: ln.item_id, quantity: 1, unit_price: ln.unit_price }])
    setQ('')
  }
  const byCode = (code: string) => {
    const c = code.trim().toUpperCase()
    const ln = load.lines.find((l) => l.codes.some((x) => x.toUpperCase() === c) || l.part_number.toUpperCase() === c)
    if (ln) add(ln)
    else { setQ(code); toast.error(`${code} isn't in your stock`) }
  }
  useScanner(byCode, { enabled: !done })

  const listTotal = cart.reduce((a, c) => a + Number(byId[c.item_id].unit_price) * c.quantity, 0)
  const subtotal = cart.reduce((a, c) => a + Number(c.unit_price || 0) * c.quantity, 0)
  const total = Math.max(subtotal - Number(discount || 0), 0)
  const given_ = listTotal - total
  const maxPct = Number(today.agent.max_discount_percent)
  const tooMuch = given_ > 0.005 && (!today.agent.can_discount || given_ > listTotal * maxPct / 100 + 0.005)
  const change = method === 'cash' && given ? Number(given) - total : null
  const term = q.trim().toLowerCase()
  const shown = load.lines.filter((l) => !term || `${l.name} ${l.brand} ${l.part_number} ${l.codes.join(' ')}`.toLowerCase().includes(term))

  if (done) {
    const sale = s.local.find((l) => l.client_ref === done)
    if (sale) return <ReceiptView sale={sale} today={today} onNew={() => setDone(null)} />
  }

  return (
    <div className="grid gap-3">
      <div className="flex gap-2">
        <Input placeholder="Search or scan a part" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search parts"
          onKeyDown={(e) => { if (e.key === 'Enter' && q.trim()) { if (shown.length === 1) add(shown[0]); else byCode(q) } }} />
        <CameraButton onScan={byCode} />
      </div>

      {cart.length > 0 && (
        <Card className="grid gap-3 p-3">
          <ul className="divide-y">
            {cart.map((c) => {
              const ln = byId[c.item_id]
              const room = (left[c.item_id] ?? 0) - c.quantity
              return (
                <li key={c.item_id} className="grid gap-2 py-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 font-medium break-words">{ln.name}</p>
                    <button type="button" aria-label={`Remove ${ln.name}`} className="text-muted-foreground" onClick={() => setCart(cart.filter((x) => x !== c))}><Trash2 className="size-4" /></button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <Button size="icon" variant="outline" aria-label="One less" disabled={c.quantity <= 1} onClick={() => setCart(cart.map((x) => (x === c ? { ...x, quantity: x.quantity - 1 } : x)))}><Minus /></Button>
                      <span className="w-8 text-center font-semibold tabular-nums">{c.quantity}</span>
                      <Button size="icon" variant="outline" aria-label="One more" disabled={room <= 0} onClick={() => setCart(cart.map((x) => (x === c ? { ...x, quantity: x.quantity + 1 } : x)))}><Plus /></Button>
                    </div>
                    {today.agent.can_discount ? (
                      <Input type="number" inputMode="decimal" className="w-24 text-right" aria-label="Price each" value={c.unit_price}
                        onChange={(e) => setCart(cart.map((x) => (x === c ? { ...x, unit_price: e.target.value } : x)))} />
                    ) : <span className="text-sm text-muted-foreground">@ {money(ln.unit_price)}</span>}
                    <b className="w-20 text-right tabular-nums">{money(Number(c.unit_price || 0) * c.quantity)}</b>
                  </div>
                </li>
              )
            })}
          </ul>
          {today.agent.can_discount && (
            <label className="flex items-center justify-between gap-2 text-sm">
              <span>Discount <span className="text-xs text-muted-foreground">(up to {maxPct}%)</span></span>
              <Input type="number" inputMode="decimal" className="w-28 text-right" value={discount} onChange={(e) => setDiscount(e.target.value)} aria-label="Discount" />
            </label>
          )}
          {tooMuch && <p className="text-sm text-destructive">{today.agent.can_discount ? `That's more than your ${maxPct}% discount.` : "You can't sell below the price shown."}</p>}
          <p className="flex justify-between border-t pt-2 text-2xl font-bold"><span>Total</span><span className="tabular-nums">{money(total)}</span></p>
          <div className="grid grid-cols-2 gap-2">
            <Input placeholder="Customer name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Customer name" />
            <Input placeholder="Phone (WhatsApp)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Customer phone" />
          </div>
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Payment method">
            {(['cash', 'mpesa', 'bank'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={method === m} onClick={() => setMethod(m)}
                className={cn('rounded-lg border py-2.5 text-sm font-medium', method === m ? 'border-primary bg-primary text-primary-foreground' : 'bg-card')}>
                {m === 'cash' ? 'Cash' : m === 'mpesa' ? 'M-Pesa' : 'Bank'}
              </button>
            ))}
          </div>
          {method === 'cash'
            ? <Input type="number" inputMode="decimal" placeholder="Cash given (for change)" value={given} onChange={(e) => setGiven(e.target.value)} aria-label="Cash given" />
            : <CodeInput mpesa={method === 'mpesa'} placeholder={method === 'mpesa' ? 'M-Pesa code' : 'Bank reference'} value={ref} onChange={setRef} aria-label={method === 'mpesa' ? 'M-Pesa code' : 'Bank reference'} />}
          {change !== null && change >= 0 && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xl font-semibold text-emerald-900">Change: {money(change)}</p>}
          {change !== null && change < 0 && <p className="text-sm text-destructive">Cash given is less than the total.</p>}
          <Button size="lg" className="h-12 text-base" disabled={tooMuch || (method === 'mpesa' && !ref.trim()) || (change !== null && change < 0)}
            onClick={() => {
              const sale = recordSale({
                total: total.toFixed(2), discount: (Number(discount) || 0).toFixed(2), customer_name: name.trim(), customer_phone: phone.trim(), method,
                payment: { method, amount: total.toFixed(2), reference: method === 'cash' ? '' : cleanCode(ref, method === 'mpesa'), tendered: method === 'cash' && given ? given : undefined },
                lines: cart.map((c) => ({ item_id: c.item_id, name: byId[c.item_id].name, quantity: c.quantity, unit_price: Number(c.unit_price || 0).toFixed(2) })),
              })
              setCart([]); setDiscount(''); setName(''); setPhone(''); setRef(''); setGiven(''); setMethod('cash')
              setDone(sale.client_ref)
            }}>
            Complete sale · {money(total)}
          </Button>
          <button type="button" className="text-sm text-muted-foreground" onClick={() => setCart([])}>Clear</button>
        </Card>
      )}

      <ul className="grid gap-2">
        {shown.map((ln) => {
          const n = (left[ln.item_id] ?? 0) - inCart(ln.item_id)
          return (
            <li key={ln.item_id}>
              <button type="button" disabled={n <= 0} onClick={() => add(ln)}
                className="flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm active:bg-muted disabled:opacity-50">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-words">{ln.name}</span>
                  <span className="block text-xs text-muted-foreground">{[ln.brand, ln.part_number].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="text-right">
                  <span className="block font-semibold tabular-nums">{money(ln.unit_price)}</span>
                  <span className={cn('block text-xs', n > 0 ? 'text-muted-foreground' : 'text-destructive')}>{n} left</span>
                </span>
              </button>
            </li>
          )
        })}
        {!shown.length && <p className="p-4 text-center text-sm text-muted-foreground">Nothing in your stock matches “{q}”.</p>}
      </ul>
    </div>
  )
}

function ReceiptView({ sale, today, onNew }: { sale: AgentSale & { state?: string; local_no?: number }; today: AgentToday; onNew?: () => void }) {
  const text = shareText(sale, today)
  return (
    <div className="grid gap-3">
      <Card className="grid gap-2 text-center">
        <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
        <p className="text-sm text-muted-foreground">{sale.number ?? `${today.load?.number ?? ''}-${sale.local_no ?? ''}`}</p>
        <p className="text-3xl font-bold tabular-nums">{money(sale.total)}</p>
        <p className="text-sm">{sale.state === 'synced' ? 'Sent to the shop' : 'Saved on this phone. It goes to the shop when there is a signal.'}</p>
      </Card>
      <Card className="text-sm">
        <ul className="divide-y">
          {sale.lines.map((l) => <li key={l.item_id} className="flex justify-between py-1.5"><span>{l.quantity} × {l.name}</span><span className="tabular-nums">{money(Number(l.unit_price) * l.quantity)}</span></li>)}
        </ul>
        {Number(sale.discount) > 0 && <p className="flex justify-between pt-1.5 text-muted-foreground"><span>Discount</span><span>−{money(sale.discount)}</span></p>}
      </Card>
      <Button size="lg" className="h-12 bg-[#25D366] text-base text-white hover:bg-[#1fb457]"
        render={<a href={sale.customer_phone ? whatsappLink(sale.customer_phone, text) : `https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" />}>
        <MessageCircle /> Send receipt on WhatsApp
      </Button>
      {onNew && <Button size="lg" variant="outline" className="h-12 text-base" onClick={onNew}>New sale</Button>}
    </div>
  )
}

// ---------- stock, sales, end of day ----------

function Stock({ today }: { today: AgentToday }) {
  const s = useAgentStore()
  const left = stockLeft(s)
  const load = today.load!
  return (
    <Card className="p-0">
      <div className="border-b p-4">
        <h1 className="font-semibold">My stock · {load.number}</h1>
        <p className="text-xs text-muted-foreground">Given {new Date(load.issued_at).toLocaleString()}</p>
      </div>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted-foreground"><th className="p-3 font-medium">Part</th><th className="p-3 text-right font-medium">Took</th><th className="p-3 text-right font-medium">Sold</th><th className="p-3 text-right font-medium">Left</th></tr></thead>
        <tbody className="divide-y">
          {load.lines.map((l) => (
            <tr key={l.item_id}>
              <td className="p-3">{l.name}<span className="block text-xs text-muted-foreground">{money(l.unit_price)}</span></td>
              <td className="p-3 text-right tabular-nums">{l.quantity_out}</td>
              <td className="p-3 text-right tabular-nums">{l.quantity_out - (left[l.item_id] ?? 0)}</td>
              <td className="p-3 text-right font-semibold tabular-nums">{left[l.item_id] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

function Sales({ today }: { today: AgentToday }) {
  const s = useAgentStore()
  const list = todaysSales(s)
  const [open, setOpen] = useState<string | null>(null)
  const ok = list.filter((x) => x.state !== 'rejected' && x.status !== 'cancelled')
  const sum = (m?: string) => ok.filter((x) => !m || x.method === m).reduce((a, x) => a + Number(x.total), 0)
  const opened = list.find((x) => x.client_ref === open)
  if (opened) return (
    <div className="grid gap-3">
      <button type="button" className="text-left text-sm text-muted-foreground" onClick={() => setOpen(null)}>← All sales</button>
      <ReceiptView sale={opened} today={today} />
    </div>
  )
  return (
    <div className="grid gap-3">
      <Card className="grid grid-cols-3 gap-2 text-center">
        <div><p className="text-xs text-muted-foreground">Sold today</p><p className="font-bold tabular-nums">{money(sum())}</p></div>
        <div><p className="text-xs text-muted-foreground">Cash</p><p className="font-bold tabular-nums">{money(sum('cash'))}</p></div>
        <div><p className="text-xs text-muted-foreground">M-Pesa / bank</p><p className="font-bold tabular-nums">{money(sum('mpesa') + sum('bank'))}</p></div>
      </Card>
      {list.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No sales yet today.</p>}
      <ul className="grid gap-2">
        {list.map((x) => (
          <li key={x.client_ref}>
            <Card className="p-3">
              <button type="button" className="flex w-full items-center justify-between gap-3 text-left" onClick={() => x.state !== 'rejected' && setOpen(x.client_ref)}>
                <span className="min-w-0">
                  <span className="block font-medium">{x.number ?? `${today.load?.number}-${x.local_no}`} · {new Date(x.sold_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  <span className="block truncate text-xs text-muted-foreground">{x.customer_name || 'Customer'} · {x.lines.map((l) => `${l.quantity}× ${l.name}`).join(', ')}</span>
                </span>
                <span className="text-right">
                  <span className={cn('block font-semibold tabular-nums', (x.state === 'rejected' || x.status === 'cancelled') && 'line-through')}>{money(x.total)}</span>
                  <span className={cn('block text-xs', x.state === 'pending' ? 'text-amber-700' : x.state === 'rejected' || x.status === 'cancelled' ? 'text-destructive' : 'text-emerald-700')}>
                    {x.state === 'pending' ? 'Not sent yet' : x.state === 'rejected' ? 'Refused' : x.status === 'cancelled' ? 'Cancelled by shop' : 'Sent'}
                  </span>
                </span>
              </button>
              {x.state === 'rejected' && (
                <div className="mt-2 rounded-lg bg-destructive/10 p-2 text-sm text-destructive">
                  {x.error} The parts are counted back in your stock.
                  <Button size="sm" variant="ghost" className="ml-1" onClick={() => dismissRejected(x.client_ref)}>OK</Button>
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Finish({ today }: { today: AgentToday }) {
  const s = useAgentStore()
  const left = stockLeft(s)
  const load = today.load!
  const cashSales = todaysSales(s).filter((x) => x.state !== 'rejected' && x.status !== 'cancelled' && x.method === 'cash').reduce((a, x) => a + Number(x.total), 0)
  const [counts, setCounts] = useState<Record<number, string>>(() => Object.fromEntries(load.lines.map((l) => [l.item_id, String(left[l.item_id] ?? 0)])))
  const [cash, setCash] = useState(String(cashSales))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const unsent = s.local.filter((l) => l.state === 'pending').length
  const off = load.lines.filter((l) => Number(counts[l.item_id]) !== (left[l.item_id] ?? 0))
  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="font-semibold">End of day</h1>
        <p className="text-sm text-muted-foreground">Count what you have left, and your cash. The shop checks it when you bring it back.</p>
        {unsent > 0 && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">{unsent} sale{unsent === 1 ? '' : 's'} still on this phone. You need a signal to finish.</p>}
      </Card>
      <Card className="p-0">
        <ul className="divide-y">
          {load.lines.map((l) => (
            <li key={l.item_id} className="flex items-center justify-between gap-3 p-3">
              <span className="min-w-0"><span className="block text-sm font-medium">{l.name}</span><span className="block text-xs text-muted-foreground">Should have {left[l.item_id] ?? 0}</span></span>
              <Input type="number" inputMode="numeric" min={0} className={cn('w-20 text-center', Number(counts[l.item_id]) !== (left[l.item_id] ?? 0) && 'border-amber-500')}
                aria-label={`${l.name} left`} value={counts[l.item_id]} onChange={(e) => setCounts({ ...counts, [l.item_id]: e.target.value })} />
            </li>
          ))}
        </ul>
      </Card>
      <Card className="grid gap-2">
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Cash I have<span className="block text-xs text-muted-foreground">Cash sales: {money(cashSales)}</span></span>
          <Input type="number" inputMode="decimal" className="w-32 text-right" value={cash} onChange={(e) => setCash(e.target.value)} aria-label="Cash I have" />
        </label>
        <Input placeholder="Note for the shop (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
        {(off.length > 0 || Number(cash) < cashSales) && <p className="text-sm text-amber-700">Some counts don't match. The shop will see this.</p>}
      </Card>
      <Button size="lg" className="h-12 text-base" disabled={busy || !s.online} onClick={async () => {
        setBusy(true)
        try {
          await finishDay(Object.fromEntries(load.lines.map((l) => [l.item_id, Math.max(0, Number(counts[l.item_id]) || 0)])), cash, note)
          toast.success('Day finished. Take the stock and cash to the shop.')
        } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
      }}>{s.online ? 'Finish day' : 'Needs a signal to finish'}</Button>
    </div>
  )
}
