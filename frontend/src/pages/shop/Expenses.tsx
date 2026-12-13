import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { EmptyState, Field, Loading, NativeSelect, PageHeader, Pager, useBusy } from '@/components/common'
import { useListParams } from '@/components/shop/ShopBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cleanCode, CodeInput } from '@/components/shop/CodeInput'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useMe } from '@/hooks/useAuth'
import { ApiError, del, get, post, qs } from '@/lib/api'
import { date, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import { PAYMENT_METHODS } from '@/lib/shop'
import { isShopOwner } from './sections'

interface Expense { id: number; spent_on: string; category: string; category_display: string; description: string; amount: string; method: string; method_display: string; reference: string; recorded_by_name: string }

export default function Expenses() {
  const qc = useQueryClient()
  const { data: me } = useMe()
  const owner = isShopOwner(me)
  const { params, set, page } = useListParams()
  const q = { category: params.get('category') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', search: params.get('search') ?? '', page }
  const list = useQuery({ queryKey: ['shop', 'expenses', q], queryFn: () => get<Paginated<Expense>>(`/shop/expenses/${qs(q)}`), placeholderData: (p) => p })
  const cats = useQuery({ queryKey: ['shop', 'expense-categories'], queryFn: () => get<{ value: string; label: string }[]>('/shop/expenses/categories/'), staleTime: Infinity })
  const [adding, setAdding] = useState(false)
  const [busy, run] = useBusy()
  const shownTotal = list.data?.results.reduce((a, e) => a + Number(e.amount), 0) ?? 0
  return (
    <>
      <PageHeader title="Expenses" description="Running costs that aren't stock: rent, wages, transport, power, fees. They come off profit in Reports."
        actions={<Button onClick={() => setAdding(true)}><Plus /> Add expense</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="w-full sm:w-56" placeholder="Search" defaultValue={q.search} key={q.search} aria-label="Search expenses"
          onKeyDown={(e) => e.key === 'Enter' && set('search', e.currentTarget.value.trim())} onBlur={(e) => set('search', e.target.value.trim())} />
        <NativeSelect className="w-52" value={q.category} onChange={(e) => set('category', e.target.value)} aria-label="Category">
          <option value="">All kinds</option>
          {cats.data?.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </NativeSelect>
        <div className="flex items-center gap-1 text-sm">
          <Input type="date" className="w-36" value={q.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <span>–</span>
          <Input type="date" className="w-36" value={q.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
        </div>
      </div>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>What for</TableHead><TableHead className="hidden sm:table-cell">Paid by</TableHead><TableHead className="text-right">Amount</TableHead>{owner && <TableHead />}</TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="text-sm">{date(e.spent_on)}</TableCell>
                  <TableCell>{e.description}<span className="block text-xs text-muted-foreground">{e.category_display}{e.recorded_by_name && ` · ${e.recorded_by_name}`}</span></TableCell>
                  <TableCell className="hidden sm:table-cell">{e.method_display}{e.reference && <span className="block font-mono text-xs text-muted-foreground">{e.reference}</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(e.amount)}</TableCell>
                  {owner && <TableCell><Button size="icon" variant="ghost" aria-label={`Delete ${e.description}`} disabled={busy}
                    onClick={() => run(async () => { await del(`/shop/expenses/${e.id}/`); qc.invalidateQueries({ queryKey: ['shop'] }); toast.success('Deleted') })}><Trash2 /></Button></TableCell>}
                </TableRow>
              ))}
              <TableRow><TableCell colSpan={3} className="text-right text-sm text-muted-foreground">Total on this page</TableCell><TableCell className="text-right font-semibold tabular-nums">{money(shownTotal)}</TableCell>{owner && <TableCell />}</TableRow>
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No expenses here" action={<Button onClick={() => setAdding(true)}><Plus /> Add expense</Button>} />}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set('page', String(p))} />}
      {adding && <ExpenseDialog cats={cats.data ?? []} onClose={() => setAdding(false)} onDone={() => qc.invalidateQueries({ queryKey: ['shop'] })} />}
    </>
  )
}

function ExpenseDialog({ cats, onClose, onDone }: { cats: { value: string; label: string }[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(() => ({ spent_on: new Date().toLocaleDateString('en-CA'), category: 'other', description: '', amount: '', method: 'cash', reference: '' }))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add expense</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label="What for" htmlFor="ex-desc" error={errors.description}><Input id="ex-desc" autoFocus value={f.description} onChange={up('description')} placeholder="e.g. December rent" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount" htmlFor="ex-amt" error={errors.amount}><Input id="ex-amt" type="number" min="0" step="any" inputMode="decimal" value={f.amount} onChange={up('amount')} /></Field>
            <Field label="Date" htmlFor="ex-date" error={errors.spent_on}><Input id="ex-date" type="date" value={f.spent_on} onChange={up('spent_on')} /></Field>
          </div>
          <Field label="Kind" htmlFor="ex-cat"><NativeSelect id="ex-cat" value={f.category} onChange={up('category')}>{cats.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</NativeSelect></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Paid by" htmlFor="ex-method"><NativeSelect id="ex-method" value={f.method} onChange={up('method')}>{PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</NativeSelect></Field>
            <Field label="Reference" htmlFor="ex-ref"><CodeInput id="ex-ref" mpesa={f.method === 'mpesa'} value={f.reference} onChange={(reference) => setF({ ...f, reference })} /></Field>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.description.trim() || !Number(f.amount)} onClick={() => run(async () => {
            setErrors({})
            try { await post('/shop/expenses/', { ...f, reference: cleanCode(f.reference, f.method === 'mpesa') }); toast.success('Expense added'); onDone(); onClose() } catch (e) {
              if (e instanceof ApiError) setErrors(e.fields)
              toast.error((e as Error).message)
            }
          })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
