import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { PageHeader, useBusy } from '@/components/common'
import { CustomerPicker, walkIn, type CustomerChoice } from '@/components/shop/CustomerPicker'
import { MechanicPicker } from '@/components/shop/MechanicPicker'
import { DocActions } from '@/components/shop/DocPaper'
import { cartTotals, LineEditor, PriceListSwitch, repriceLines, toApiLines, type CartLine } from '@/components/shop/LineEditor'
import { emptyPayment, PaymentFields, toApiPayment, type PaymentDraft } from '@/components/shop/PaymentFields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, post } from '@/lib/api'
import { money } from '@/lib/format'
import { pointsFor, useShopSettings, type SaleDetail, type ShopMechanic } from '@/lib/shop'

export default function Sale() {
  const qc = useQueryClient()
  const [lines, setLines] = useState<CartLine[]>([])
  const [customer, setCustomer] = useState<CustomerChoice>(walkIn)
  const [wholesale, setWholesale] = useState(false)
  const [mechanic, setMechanic] = useState<ShopMechanic | null>(null)
  const settings = useShopSettings()
  const [discount, setDiscount] = useState('')
  const [payment, setPayment] = useState<PaymentDraft>(emptyPayment)
  const [amountTouched, setAmountTouched] = useState(false)
  const [notes, setNotes] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [done, setDone] = useState<SaleDetail | null>(null)
  const [busy, run] = useBusy()
  const t = cartTotals(lines, discount)
  // Unless the cashier typed an amount, they're paying the full total.
  const pay = amountTouched ? payment : { ...payment, amount: t.total ? String(t.total) : '' }

  const switchPrices = (w: boolean) => {
    if (w === wholesale) return
    setWholesale(w)
    setLines((cur) => repriceLines(cur, w))
  }
  // A wholesale customer gets wholesale prices; the cashier can still switch.
  const pickCustomer = (c: CustomerChoice) => { setCustomer(c); switchPrices(!!c.customer?.is_wholesale) }
  const reset = () => {
    setLines([]); setCustomer(walkIn()); setWholesale(false); setMechanic(null); setDiscount(''); setPayment(emptyPayment()); setAmountTouched(false); setNotes(''); setErrors({}); setDone(null)
  }
  const complete = () => run(async () => {
    setErrors({})
    try {
      const sale = await post<SaleDetail>('/shop/sales/', {
        lines: toApiLines(lines), discount: discount || '0', notes, wholesale, mechanic_id: mechanic?.id,
        customer_id: customer.customer?.id, customer_name: customer.name, customer_phone: customer.phone,
        payment: toApiPayment(pay),
      })
      qc.invalidateQueries({ queryKey: ['shop'] })
      setDone(sale)
      toast.success(`Sale ${sale.number} done`)
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })

  if (done) {
    const change = done.document.payments?.[0]?.change
    return (
      <div className="mx-auto grid max-w-xl gap-5 py-6 text-center">
        <CheckCircle2 className="mx-auto size-14 text-emerald-600" />
        <div>
          <h1 className="text-3xl">Sale done</h1>
          <p className="mt-1 text-muted-foreground"><span className="font-mono">{done.number}</span> · {money(done.total)} · {done.document.status_display}</p>
          {change && <p className="mt-3 text-2xl font-semibold text-emerald-800">Change: {money(change)}</p>}
          {Number(done.balance) > 0 && <p className="mt-2 text-amber-700">{money(done.balance)} on {done.customer_display}'s account</p>}
          {done.mechanic && <p className="mt-2 text-sm">{done.mechanic.name} earned <b>{done.mechanic.points} points</b></p>}
        </div>
        <div className="flex justify-center"><DocActions doc={done.document} size="lg" /></div>
        <div className="flex justify-center gap-2">
          <Button size="lg" onClick={reset}><Plus /> New sale</Button>
          <Button size="lg" variant="ghost" render={<Link to={`/shop/invoices/${done.id}`} />}>Open sale</Button>
        </div>
      </div>
    )
  }

  return (
    <>
      <PageHeader title="Counter sale" description="Scan parts to add them. Scan again for one more." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface p-4">
          <LineEditor lines={lines} onChange={setLines} checkStock wholesale={wholesale} />
          {errors.lines && <p className="mt-2 text-sm text-destructive">{errors.lines}</p>}
        </section>
        <aside className="grid content-start gap-4">
          <section className="grid gap-2 surface p-4">
            <h2 className="text-sm font-semibold">Customer</h2>
            <CustomerPicker value={customer} onChange={pickCustomer} />
            {errors.customer && <p className="text-sm text-destructive">{errors.customer}</p>}
            <PriceListSwitch wholesale={wholesale} onChange={switchPrices} />
            <MechanicPicker value={mechanic} onChange={setMechanic} points={pointsFor(t.total, settings.data)} />
            {errors.mechanic && <p className="text-sm text-destructive">{errors.mechanic}</p>}
          </section>
          <section className="grid gap-3 surface p-4">
            <dl className="grid gap-1 text-sm">
              <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{money(t.subtotal)}</dd></div>
              <div className="flex items-center justify-between gap-3">
                <dt>Discount</dt>
                <dd><Input type="number" min="0" step="any" inputMode="decimal" className="h-8 w-28 text-right" value={discount} onChange={(e) => setDiscount(e.target.value)} aria-label="Discount" placeholder="0" /></dd>
              </div>
              <div className="flex justify-between border-t pt-2 text-xl font-semibold"><dt>Total</dt><dd className="figure">{money(t.total)}</dd></div>
            </dl>
            {errors.discount && <p className="text-sm text-destructive">{errors.discount}</p>}
            <PaymentFields value={pay} total={t.total} errors={errors}
              onChange={(p) => { if (p.amount !== pay.amount) setAmountTouched(true); setPayment(p) }} />
            <Input placeholder="Note on the sale (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Note" />
            <Button size="lg" className="h-12 text-base" disabled={busy || !lines.length} onClick={complete}>
              Complete sale · {money(t.total)}
            </Button>
            {lines.length > 0 && <Button variant="ghost" size="sm" onClick={() => window.confirm('Clear this sale?') && reset()}>Clear</Button>}
          </section>
        </aside>
      </div>
    </>
  )
}
