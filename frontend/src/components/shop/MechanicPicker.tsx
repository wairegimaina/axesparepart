import { useQuery, useQueryClient } from '@tanstack/react-query'
import { UserPlus, Wrench, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Field, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import type { ShopMechanic } from '@/lib/shop'
import type { Paginated } from '@/lib/types'

/** Pick the mechanic (fundi) who brought the sale, or add a new one. Optional. */
export function MechanicPicker({ value, onChange, points }: {
  value: ShopMechanic | null; onChange: (m: ShopMechanic | null) => void
  /** Points this sale will earn, shown under the chosen mechanic. */
  points?: number
}) {
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const results = useQuery({
    queryKey: ['shop', 'mechanics', 'pick', search],
    queryFn: () => get<Paginated<ShopMechanic>>(`/shop/mechanics/${qs({ search, page_size: 6 })}`),
    enabled: search.trim().length >= 2,
  })
  if (value) {
    return (
      <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
        <span className="flex min-w-0 gap-2">
          <Wrench className="mt-0.5 size-4 shrink-0 text-primary" />
          <span className="min-w-0">
            <span className="block font-medium">{value.name}</span>
            <span className="block text-muted-foreground">{[value.phone, value.garage].filter(Boolean).join(' · ')}</span>
            <span className="mt-1 block text-xs">Has {value.points} points{points !== undefined && <> · this sale earns <b>{points}</b></>}</span>
          </span>
        </span>
        <Button type="button" size="icon" variant="ghost" aria-label="Remove mechanic" onClick={() => onChange(null)}><X /></Button>
      </div>
    )
  }
  return (
    <div className="relative grid gap-2">
      <div className="flex gap-2">
        <Input placeholder="Mechanic who brought them (optional)" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find mechanic" />
        <Button type="button" variant="outline" size="icon" aria-label="New mechanic" onClick={() => setAdding(true)}><UserPlus /></Button>
      </div>
      {search.trim().length >= 2 && results.data && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 divide-y rounded-lg border bg-popover shadow-lg">
          {results.data.results.map((m) => (
            <li key={m.id}>
              <button type="button" className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { onChange(m); setSearch('') }}>
                <span><span className="font-medium">{m.name}</span> <span className="text-muted-foreground">{m.phone}</span></span>
                <span className="text-xs text-muted-foreground">{m.points} pts</span>
              </button>
            </li>
          ))}
          {results.data.results.length === 0 && (
            <li><button type="button" className="w-full px-3 py-2 text-left text-sm text-primary hover:bg-muted" onClick={() => setAdding(true)}>No mechanic found. Add "{search.trim()}"</button></li>
          )}
        </ul>
      )}
      {adding && <MechanicDialog initialName={search.trim()} onClose={() => setAdding(false)} onSaved={(m) => { onChange(m); setSearch('') }} />}
    </div>
  )
}

/** Add or edit a mechanic. */
export function MechanicDialog({ mechanic, initialName = '', onClose, onSaved }: {
  mechanic?: ShopMechanic; initialName?: string; onClose: () => void; onSaved: (m: ShopMechanic) => void
}) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: mechanic?.name ?? initialName, phone: mechanic?.phone ?? '', garage: mechanic?.garage ?? '', notes: mechanic?.notes ?? '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{mechanic ? `Edit ${mechanic.name}` : 'New mechanic'}</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            setErrors({})
            try {
              const m = mechanic ? await patch<ShopMechanic>(`/shop/mechanics/${mechanic.id}/`, f) : await post<ShopMechanic>('/shop/mechanics/', f)
              qc.invalidateQueries({ queryKey: ['shop', 'mechanics'] })
              toast.success(mechanic ? 'Saved' : `${m.name} added`)
              onSaved(m)
              onClose()
            } catch (err) {
              if (err instanceof ApiError) setErrors(err.fields)
              toast.error((err as Error).message)
            }
          })
        }}>
          <Field label="Name" htmlFor="mc-name" error={errors.name}><Input id="mc-name" autoFocus value={f.name} onChange={up('name')} /></Field>
          <Field label="Phone" htmlFor="mc-phone" error={errors.phone} hint="Printed on receipts; used to pay them by M-Pesa.">
            <Input id="mc-phone" inputMode="tel" value={f.phone} onChange={up('phone')} />
          </Field>
          <Field label="Garage / where they work" htmlFor="mc-garage"><Input id="mc-garage" value={f.garage} onChange={up('garage')} /></Field>
          <Field label="Notes" htmlFor="mc-notes"><Textarea id="mc-notes" rows={2} value={f.notes} onChange={up('notes')} /></Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !f.name.trim()}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
