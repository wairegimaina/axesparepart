import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ApiError, post } from '@/lib/api'
import { money } from '@/lib/format'
import { PAY_STATUS, type PayStatus } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { emptyPayment, PaymentFields, toApiPayment } from './PaymentFields'

export function PayBadge({ status }: { status: PayStatus }) {
  const s = PAY_STATUS[status]
  return <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', s.tone)}>{s.label}</span>
}

/** Tabs kept in the page address (?status=…), so back/forward and links keep the view. */
export function FilterTabs({ name = 'status', options }: { name?: string; options: { key: string; label: string }[] }) {
  const [params, setParams] = useSearchParams()
  const current = params.get(name) ?? ''
  return (
    <div className="flex flex-wrap rounded-lg border bg-card p-0.5 text-sm">
      {options.map((o) => (
        <button key={o.key} type="button"
          onClick={() => { const p = new URLSearchParams(params); if (o.key) p.set(name, o.key); else p.delete(name); p.delete('page'); setParams(p, { replace: true }) }}
          className={cn('rounded-md px-3 py-1.5', current === o.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function useListParams() {
  const [params, setParams] = useSearchParams()
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params)
    if (v) p.set(k, v); else p.delete(k)
    if (k !== 'page') p.delete('page')
    setParams(p, { replace: true })
  }
  return { params, set, page: Number(params.get('page') ?? 1) }
}

/** Record money received against a sale or a customer's account. */
export function PaymentDialog({ title, path, owed, onClose, onDone, children, paying = false }: {
  title: string; path: string; owed: number; onClose: () => void; onDone: () => void; children?: ReactNode; paying?: boolean
}) {
  const [p, setP] = useState(() => emptyPayment(String(owed)))
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <p className="text-sm">{paying ? 'We owe' : 'Owing'}: <b>{money(owed)}</b></p>
        {children}
        <PaymentFields value={p} onChange={setP} errors={errors} paying={paying} />
        <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !Number(p.amount)} onClick={() => run(async () => {
            setErrors({})
            try {
              await post(path, { ...toApiPayment(p), note })
              toast.success('Payment recorded')
              onDone()
              onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Record {Number(p.amount) ? money(Number(p.amount)) : 'payment'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Ask for a reason, then do something (cancel a sale, void a receipt). */
export function ReasonDialog({ title, text, action, onClose, onConfirm }: {
  title: string; text: ReactNode; action: string; onClose: () => void; onConfirm: (reason: string) => Promise<unknown>
}) {
  const [reason, setReason] = useState('')
  const [busy, run] = useBusy()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="text-sm">{text}</div>
        <Input autoFocus placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Back</Button>
          <Button variant="destructive" disabled={busy || !reason.trim()} onClick={() => run(async () => {
            try { await onConfirm(reason); onClose() } catch (e) { toast.error((e as Error).message) }
          })}>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
