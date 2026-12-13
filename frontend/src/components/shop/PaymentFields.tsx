import { Input } from '@/components/ui/input'
import { cleanCode, CodeInput } from './CodeInput'
import { money } from '@/lib/format'
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/shop'
import { cn } from '@/lib/utils'

export interface PaymentDraft { method: PaymentMethod; amount: string; reference: string; tendered: string }
export const emptyPayment = (amount = ''): PaymentDraft => ({ method: 'cash', amount, reference: '', tendered: '' })

/** How they're paying: method buttons, amount, M-Pesa code / reference, and cash given for change. */
export function PaymentFields({ value, onChange, total, errors = {}, paying = false }: {
  value: PaymentDraft; onChange: (v: PaymentDraft) => void; total?: number; errors?: Record<string, string>
  /** The shop is paying (a supplier), not being paid: no change to give. */
  paying?: boolean
}) {
  const set = (p: Partial<PaymentDraft>) => onChange({ ...value, ...p })
  const change = value.method === 'cash' && value.tendered ? Number(value.tendered) - Number(value.amount || 0) : null
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Payment method">
        {PAYMENT_METHODS.slice(0, 4).map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={value.method === m.value} onClick={() => set({ method: m.value })}
            className={cn('rounded-lg border px-3 py-2 text-sm font-medium', value.method === m.value ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted')}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-sm">
          <span>{paying ? 'Amount we pay' : 'Amount paid now'}</span>
          <Input type="number" min="0" step="any" inputMode="decimal" value={value.amount} onChange={(e) => set({ amount: e.target.value })} aria-invalid={!!errors.amount} />
        </label>
        {value.method === 'cash' && !paying ? (
          <label className="grid gap-1 text-sm">
            <span>Cash given</span>
            <Input type="number" min="0" step="any" inputMode="decimal" value={value.tendered} placeholder="For change" onChange={(e) => set({ tendered: e.target.value })} />
          </label>
        ) : value.method === 'cash' ? null : (
          <label className="grid gap-1 text-sm">
            <span>{value.method === 'mpesa' ? 'M-Pesa code' : 'Reference'}</span>
            <CodeInput mpesa={value.method === 'mpesa'} value={value.reference} onChange={(reference) => set({ reference })} placeholder={value.method === 'mpesa' ? 'e.g. SLK4H7XYZ' : ''} aria-invalid={!!errors.reference} />
          </label>
        )}
      </div>
      {change !== null && change >= 0 && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-lg font-semibold text-emerald-900">Change: {money(change)}</p>}
      {total !== undefined && Number(value.amount || 0) < total && Number(value.amount || 0) >= 0 && value.amount !== '' && (
        <p className="text-sm text-amber-700">{money(total - Number(value.amount || 0))} {paying ? 'stays owed to the supplier' : "goes on the customer's account"}.</p>
      )}
      {(errors.amount || errors.reference || errors.tendered || errors.method) && (
        <p className="text-sm text-destructive">{errors.amount || errors.reference || errors.tendered || errors.method}</p>
      )}
    </div>
  )
}

export const toApiPayment = (p: PaymentDraft) => Number(p.amount || 0) > 0
  ? { method: p.method, amount: p.amount, reference: p.method === 'cash' ? '' : cleanCode(p.reference, p.method === 'mpesa'), tendered: p.method === 'cash' && p.tendered ? p.tendered : undefined }
  : null
