import { useState } from 'react'
import { toast } from 'sonner'
import { Field, NativeSelect, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cleanCode, CodeInput } from './CodeInput'
import { ApiError, post } from '@/lib/api'
import { money } from '@/lib/format'
import { PAYMENT_METHODS, type SaleDetail } from '@/lib/shop'

/** Take parts back from a sale. Works out what comes off the sale and what is paid back, as the server will. */
export function ReturnDialog({ sale, onClose, onDone }: { sale: SaleDetail; onClose: () => void; onDone: () => void }) {
  const open = sale.lines.filter((l) => l.quantity > l.returned_quantity)
  const [qty, setQty] = useState<Record<number, number>>({})
  const [damaged, setDamaged] = useState<Record<number, boolean>>({})
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState('cash')
  const [reference, setReference] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()

  const share = Number(sale.subtotal) ? Number(sale.discount) / Number(sale.subtotal) : 0
  const picked = open.filter((l) => (qty[l.id] ?? 0) > 0)
  const everything = open.length > 0 && open.every((l) => (qty[l.id] ?? 0) === l.quantity - l.returned_quantity)
  const raw = picked.reduce((a, l) => a + Math.round(Number(l.unit_price) * qty[l.id] * (1 - share) * 100) / 100, 0)
  const value = everything ? Number(sale.total) : Math.min(raw, Number(sale.total))
  const refund = Math.max(Number(sale.amount_paid) - (Number(sale.total) - value), 0)
  const offOwed = Math.min(value, Number(sale.balance))

  const save = () => run(async () => {
    setErrors({})
    try {
      await post(`/shop/sales/${sale.id}/return/`, {
        reason,
        lines: picked.map((l) => ({ sale_line_id: l.id, quantity: qty[l.id], restock: !damaged[l.id] })),
        refund: refund > 0 ? { method, reference: cleanCode(reference, method === 'mpesa') } : undefined,
      })
      toast.success(refund > 0 ? `Returned. Pay back ${money(refund)}.` : 'Returned')
      onDone()
      onClose()
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Return parts from {sale.number}</DialogTitle></DialogHeader>
        <div className="grid gap-3 text-sm">
          <ul className="divide-y rounded-lg border">
            {open.map((l) => {
              const left = l.quantity - l.returned_quantity
              return (
                <li key={l.id} className="grid gap-2 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="font-medium">{l.description}</span>
                      <span className="block text-xs text-muted-foreground">
                        Bought {l.quantity} at {money(l.unit_price)}{l.returned_quantity > 0 && ` · ${l.returned_quantity} already back`}
                      </span>
                    </span>
                    <Input type="number" min={0} max={left} inputMode="numeric" className="w-20 text-right" aria-label={`How many ${l.description} back`}
                      value={qty[l.id] ?? ''} placeholder="0"
                      onChange={(e) => setQty({ ...qty, [l.id]: Math.max(0, Math.min(left, Math.floor(Number(e.target.value) || 0))) })} />
                  </div>
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <button type="button" className="text-primary hover:underline" onClick={() => setQty({ ...qty, [l.id]: left })}>All {left}</button>
                    {l.item_id ? (
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" checked={!!damaged[l.id]} onChange={(e) => setDamaged({ ...damaged, [l.id]: e.target.checked })} />
                        Damaged, don't put back on the shelf
                      </label>
                    ) : <span className="text-muted-foreground">Not a stock part</span>}
                  </div>
                </li>
              )
            })}
          </ul>
          {errors.lines && <p className="text-destructive">{errors.lines}</p>}
          <Field label="Why did it come back?" htmlFor="ret-reason" error={errors.reason}>
            <Input id="ret-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong model, faulty" />
          </Field>
          {picked.length > 0 && (
            <div className="grid gap-1 rounded-lg bg-muted/60 p-3">
              <p className="flex justify-between"><span>Worth{share > 0 && ' (after their discount)'}</span><b className="tabular-nums">{money(value)}</b></p>
              {offOwed > 0 && <p className="flex justify-between"><span>Comes off what they owe</span><span className="tabular-nums">{money(offOwed)}</span></p>}
              {refund > 0
                ? <p className="flex justify-between text-base font-semibold"><span>Pay them back</span><span className="tabular-nums">{money(refund)}</span></p>
                : <p className="text-muted-foreground">No money to pay back.</p>}
            </div>
          )}
          {refund > 0 && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Paid back by" htmlFor="ret-method" error={errors.method}>
                <NativeSelect id="ret-method" value={method} onChange={(e) => setMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </NativeSelect>
              </Field>
              <Field label={method === 'mpesa' ? 'M-Pesa code' : 'Reference'} htmlFor="ret-ref" error={errors.reference}>
                <CodeInput id="ret-ref" mpesa={method === 'mpesa'} value={reference} onChange={setReference} />
              </Field>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !picked.length || !reason.trim() || (refund > 0 && method === 'mpesa' && !reference.trim())} onClick={save}>
            {refund > 0 ? `Return and pay back ${money(refund)}` : 'Return parts'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
