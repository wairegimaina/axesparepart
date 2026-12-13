import { useQuery } from '@tanstack/react-query'
import { UserPlus, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Field, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { ApiError, get, post, qs } from '@/lib/api'
import { money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ShopCustomer } from '@/lib/shop'

export interface CustomerChoice { customer: ShopCustomer | null; name: string; phone: string }
export const walkIn = (): CustomerChoice => ({ customer: null, name: '', phone: '' })

/** Pick a saved customer (needed for credit), or just note a walk-in's name and phone. */
export function CustomerPicker({ value, onChange }: { value: CustomerChoice; onChange: (v: CustomerChoice) => void }) {
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const results = useQuery({
    queryKey: ['shop', 'customers', 'pick', search],
    queryFn: () => get<Paginated<ShopCustomer>>(`/shop/customers/${qs({ search, page_size: 6 })}`),
    enabled: search.trim().length >= 2,
  })
  const c = value.customer
  if (c) {
    const room = Number(c.credit_limit) - Number(c.balance)
    return (
      <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/40 p-3">
        <div className="min-w-0 text-sm">
          <p className="font-medium">{c.display_name}{c.is_wholesale && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary uppercase">Wholesale</span>}</p>
          <p className="text-muted-foreground">{[c.business_name && c.name, c.phone].filter(Boolean).join(' · ')}</p>
          <p className="mt-1 text-xs">
            Owes <b>{money(c.balance)}</b>
            {Number(c.credit_limit) > 0 ? <> · can take {money(Math.max(room, 0))} more on credit</> : <> · no credit (pays in full)</>}
          </p>
        </div>
        <Button type="button" size="icon" variant="ghost" aria-label="Change customer" onClick={() => onChange(walkIn())}><X /></Button>
      </div>
    )
  }
  return (
    <div className="grid gap-2">
      <div className="relative">
        <Input placeholder="Find a customer by name or phone" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find customer" />
        {search.trim().length >= 2 && results.data && (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 divide-y rounded-lg border bg-popover shadow-lg">
            {results.data.results.map((r) => (
              <li key={r.id}>
                <button type="button" className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { onChange({ customer: r, name: '', phone: '' }); setSearch('') }}>
                  <span><span className="font-medium">{r.display_name}</span> <span className="text-muted-foreground">{r.phone}</span>{r.is_wholesale && <span className="ml-1.5 text-[11px] font-semibold text-primary uppercase">Wholesale</span>}</span>
                  {Number(r.balance) > 0 && <span className="text-xs text-amber-700">owes {money(r.balance)}</span>}
                </button>
              </li>
            ))}
            {results.data.results.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No customer found.</li>}
          </ul>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Input placeholder="Name (optional)" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} aria-label="Customer name" />
        <Input placeholder="Phone (for WhatsApp)" inputMode="tel" value={value.phone} onChange={(e) => onChange({ ...value, phone: e.target.value })} aria-label="Customer phone" />
      </div>
      <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setAdding(true)}><UserPlus /> Save as a customer (for credit)</Button>
      {adding && <NewCustomerDialog initial={{ name: value.name || search, phone: value.phone }} onClose={() => setAdding(false)}
        onCreated={(cust) => { onChange({ customer: cust, name: '', phone: '' }); setAdding(false) }} />}
    </div>
  )
}

export function NewCustomerDialog({ initial, onClose, onCreated }: { initial?: { name?: string; phone?: string }; onClose: () => void; onCreated: (c: ShopCustomer) => void }) {
  const [form, setForm] = useState({ name: initial?.name ?? '', business_name: '', phone: initial?.phone ?? '', credit_limit: '0', payment_terms_days: '30', is_wholesale: false })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New customer</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            try {
              const c = await post<ShopCustomer>('/shop/customers/', { ...form, credit_limit: form.credit_limit || '0', payment_terms_days: Number(form.payment_terms_days || 30) })
              toast.success(`${c.display_name} saved`)
              onCreated({ ...c, balance: '0.00' })
            } catch (err) {
              if (err instanceof ApiError) setErrors(err.fields)
              toast.error((err as Error).message)
            }
          })
        }}>
          <Field label="Name" htmlFor="nc-name" required error={errors.name}><Input id="nc-name" autoFocus value={form.name} onChange={up('name')} /></Field>
          <Field label="Business (garage, shop)" htmlFor="nc-biz" error={errors.business_name}><Input id="nc-biz" value={form.business_name} onChange={up('business_name')} /></Field>
          <Field label="Phone" htmlFor="nc-phone" error={errors.phone}><Input id="nc-phone" inputMode="tel" value={form.phone} onChange={up('phone')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Credit limit (KES)" htmlFor="nc-limit" hint="0 = pays in full" error={errors.credit_limit}><Input id="nc-limit" type="number" min="0" value={form.credit_limit} onChange={up('credit_limit')} /></Field>
            <Field label="Days to pay" htmlFor="nc-days" error={errors.payment_terms_days}><Input id="nc-days" type="number" min="0" value={form.payment_terms_days} onChange={up('payment_terms_days')} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={form.is_wholesale} onCheckedChange={(v) => setForm((p) => ({ ...p, is_wholesale: !!v }))} /> Wholesale customer (gets wholesale prices)</label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>Save customer</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
