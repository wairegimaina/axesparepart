import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, PageHeader, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ApiError, patch, post, get } from '@/lib/api'
import { dateTime } from '@/lib/format'

interface Staff { id: number; full_name: string; email: string; phone: string; is_active: boolean; last_login: string | null }

export default function ShopStaff() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['shop', 'staff'], queryFn: () => get<Staff[]>('/shop/staff/') })
  const [editing, setEditing] = useState<Staff | 'new' | null>(null)
  const [busy, run] = useBusy()
  return (
    <>
      <PageHeader title="Shop staff" description="People who work the counter. They sign in at the same site and land in My Shop."
        actions={<Button onClick={() => setEditing('new')}><Plus /> Add staff</Button>} />
      <section className="mb-4 grid gap-2 surface p-4 text-sm sm:grid-cols-2">
        <div><p className="font-semibold">Staff can</p><p className="text-muted-foreground">Sell, take payments, make quotations, add customers, receive stock, count stock, give agents stock and check them in, record expenses.</p></div>
        <div><p className="font-semibold">Only you can</p><p className="text-muted-foreground">See reports and profit, change settings, cancel sales, void receipts, pay suppliers and agents, set up agents, delete parts and expenses, apply stock counts.</p></div>
      </section>
      {list.isLoading ? <Loading /> : list.data?.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Signs in with</TableHead><TableHead className="hidden sm:table-cell">Last signed in</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {list.data.map((s) => (
                <TableRow key={s.id} className={s.is_active ? '' : 'opacity-60'}>
                  <TableCell className="font-medium">{s.full_name}{!s.is_active && <span className="block text-xs text-muted-foreground">Switched off</span>}</TableCell>
                  <TableCell>{s.email}<span className="block text-xs text-muted-foreground">{s.phone}</span></TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{s.last_login ? dateTime(s.last_login) : 'Never'}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>Edit</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(async () => { await patch(`/shop/staff/${s.id}/`, { is_active: !s.is_active }); qc.invalidateQueries({ queryKey: ['shop', 'staff'] }); toast.success(s.is_active ? 'Switched off' : 'Switched on') })}>
                      {s.is_active ? 'Switch off' : 'Switch on'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No shop staff yet" action={<Button onClick={() => setEditing('new')}><Plus /> Add staff</Button>} />}
      {editing && <StaffDialog staff={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onDone={() => qc.invalidateQueries({ queryKey: ['shop', 'staff'] })} />}
    </>
  )
}

function StaffDialog({ staff, onClose, onDone }: { staff?: Staff; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ full_name: staff?.full_name ?? '', email: staff?.email ?? '', phone: staff?.phone ?? '', password: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{staff ? `Edit ${staff.full_name}` : 'Add shop staff'}</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label="Name" htmlFor="st-name" error={errors.full_name}><Input id="st-name" autoFocus value={f.full_name} onChange={up('full_name')} /></Field>
          <Field label="Email (to sign in)" htmlFor="st-email" error={errors.email}><Input id="st-email" type="email" value={f.email} disabled={!!staff} onChange={up('email')} /></Field>
          <Field label="Phone" htmlFor="st-phone"><Input id="st-phone" value={f.phone} onChange={up('phone')} /></Field>
          <Field label={staff ? 'New password (leave empty to keep)' : 'Password'} htmlFor="st-pass" error={errors.password} hint="At least 8 characters. Give it to them.">
            <Input id="st-pass" value={f.password} autoComplete="new-password" onChange={up('password')} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.full_name.trim() || (!staff && (!f.email.trim() || f.password.length < 8))} onClick={() => run(async () => {
            setErrors({})
            try {
              if (staff) await patch(`/shop/staff/${staff.id}/`, { full_name: f.full_name, phone: f.phone, password: f.password || undefined })
              else await post('/shop/staff/', f)
              toast.success(staff ? 'Saved' : `${f.full_name} can now sign in`)
              onDone(); onClose()
            } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
