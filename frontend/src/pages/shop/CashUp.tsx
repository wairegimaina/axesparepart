import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Lock } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Field, Loading, PageHeader, Pager, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useShopOwner } from '@/hooks/useShopOwner'
import { ApiError, get, post, qs } from '@/lib/api'
import { date, dateTime, money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import { cn } from '@/lib/utils'

interface CashUpRow {
  id: number; day: string; opening: string; cash_in: string; cash_out: string; expected: string; counted: string; difference: string
  taken_out: string; left_in_till: string; mpesa_expected: string; mpesa_checked: boolean; breakdown: Record<string, string>
  note: string; closed_at: string; closed_by_name: string
}
interface DayFigures {
  day: string; opening: string; cash_in: string; cash_out: string; expected: string; mpesa_expected: string
  breakdown: Record<string, string>; cashup: CashUpRow | null; later_done: boolean
}

const today = () => new Date().toLocaleDateString('en-CA')

function Diff({ value, className }: { value: string | number; className?: string }) {
  const n = Number(value)
  if (Math.abs(n) < 0.005) return <span className={cn('font-semibold text-emerald-700', className)}>Exact</span>
  return <span className={cn('font-semibold', n < 0 ? 'text-destructive' : 'text-amber-700', className)}>{n < 0 ? `Short ${money(-n)}` : `Over ${money(n)}`}</span>
}

function Row({ label, value, sign, strong }: { label: string; value: string | number; sign?: '+' | '−'; strong?: boolean }) {
  if (sign && !Number(value)) return null
  return (
    <p className={cn('flex justify-between gap-3 py-1', strong && 'mt-1 border-t-2 pt-2 text-base font-bold')}>
      <span>{label}</span><span className="tabular-nums">{sign && `${sign} `}{money(value)}</span>
    </p>
  )
}

function Breakdown({ f }: { f: Pick<DayFigures, 'opening' | 'expected' | 'breakdown'> }) {
  const b = f.breakdown
  return (
    <>
      <Row label="In the till at the start" value={f.opening} />
      <Row label="Cash sales and payments" value={b.cash_sales} sign="+" />
      <Row label="Cash handed in by agents" value={b.agent_cash} sign="+" />
      <Row label="Cash paid back by suppliers" value={b.supplier_refunds ?? 0} sign="+" />
      <Row label="Refunds paid in cash" value={b.refunds} sign="−" />
      <Row label="Expenses paid in cash" value={b.expenses} sign="−" />
      <Row label="Suppliers paid in cash" value={b.suppliers} sign="−" />
      <Row label="Commission paid in cash" value={b.commission} sign="−" />
      {Number(b.loyalty || 0) > 0 && <Row label="Mechanic points paid in cash" value={b.loyalty} sign="−" />}
      <Row label="Should be in the till" value={f.expected} strong />
    </>
  )
}

export default function CashUp() {
  const [params, setParams] = useSearchParams()
  const day = params.get('day') || today()
  const qc = useQueryClient()
  const owner = useShopOwner()
  const fig = useQuery({ queryKey: ['shop', 'cashup-day', day], queryFn: () => get<DayFigures>(`/shop/cashups/day/${qs({ day })}`) })
  const page = Number(params.get('page') || 1)
  const history = useQuery({ queryKey: ['shop', 'cashups', page], queryFn: () => get<Paginated<CashUpRow>>(`/shop/cashups/${qs({ page })}`), placeholderData: (p) => p })
  const [busy, run] = useBusy()
  const refresh = () => qc.invalidateQueries({ queryKey: ['shop'] })
  const latestId = history.data?.results[0]?.id
  const f = fig.data
  return (
    <>
      <PageHeader title="End of day" description="Count the cash in the till and check it against what the system says should be there." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="date" className="w-40" value={day} max={today()} aria-label="Day"
          onChange={(e) => e.target.value && setParams({ day: e.target.value }, { replace: true })} />
        {day !== today() && <Button variant="ghost" size="sm" onClick={() => setParams({}, { replace: true })}>Today</Button>}
      </div>
      {fig.isLoading || !f ? <Loading /> : f.cashup ? (
        <section className="mb-8 grid max-w-2xl gap-4 surface p-5 text-sm sm:grid-cols-2">
          <div>
            <h2 className="mb-2 flex items-center gap-2 font-semibold"><Lock className="size-4" /> {date(f.cashup.day)} is closed</h2>
            <Breakdown f={f.cashup} />
          </div>
          <div className="grid content-start gap-1">
            <Row label="Counted" value={f.cashup.counted} />
            <p className="flex justify-between py-1"><span>Difference</span><Diff value={f.cashup.difference} /></p>
            <Row label="Taken out (bank / owner)" value={f.cashup.taken_out} />
            <Row label="Left in the till" value={f.cashup.left_in_till} />
            <p className="mt-2 flex justify-between border-t pt-2"><span>M-Pesa received</span><span className="tabular-nums">{money(f.cashup.mpesa_expected)}</span></p>
            <p className="text-muted-foreground">{f.cashup.mpesa_checked ? <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="size-4" /> Checked against the M-Pesa statement</span> : 'M-Pesa not checked'}</p>
            {f.cashup.note && <p className="mt-2 rounded-md bg-muted p-2">{f.cashup.note}</p>}
            <p className="mt-2 text-xs text-muted-foreground">Closed by {f.cashup.closed_by_name} · {dateTime(f.cashup.closed_at)}</p>
            {owner && f.cashup.id === latestId && (
              <Button variant="outline" size="sm" className="mt-2 justify-self-start" disabled={busy}
                onClick={() => window.confirm(`Reopen ${date(f.cashup!.day)} to count again?`) && run(async () => { await post(`/shop/cashups/${f.cashup!.id}/reopen/`); refresh(); toast.success('Reopened') })}>
                Reopen to count again
              </Button>
            )}
          </div>
        </section>
      ) : (
        <CloseDay f={f} onDone={refresh} />
      )}

      <h2 className="mb-2 font-semibold">Past days</h2>
      {history.data?.results.length ? (
        <>
          <div className="overflow-x-auto surface">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Day</TableHead><TableHead className="text-right">Should be</TableHead><TableHead className="text-right">Counted</TableHead>
                <TableHead className="text-right">Difference</TableHead><TableHead className="hidden text-right sm:table-cell">Taken out</TableHead>
                <TableHead className="hidden md:table-cell">Closed by</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {history.data.results.map((c) => (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => setParams({ day: c.day })}>
                    <TableCell className="font-medium">{date(c.day)}{c.note && <span className="block max-w-56 truncate text-xs text-muted-foreground">{c.note}</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.expected)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.counted)}</TableCell>
                    <TableCell className="text-right"><Diff value={c.difference} /></TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{money(c.taken_out)}</TableCell>
                    <TableCell className="hidden md:table-cell">{c.closed_by_name}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager page={page} count={history.data.count} onPage={(p) => setParams({ day, page: String(p) })} />
        </>
      ) : <p className="text-sm text-muted-foreground">No days closed yet.</p>}
    </>
  )
}

function CloseDay({ f, onDone }: { f: DayFigures; onDone: () => void }) {
  const [counted, setCounted] = useState('')
  const [takenOut, setTakenOut] = useState('')
  const [mpesa, setMpesa] = useState(false)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const diff = counted === '' ? null : Number(counted) - Number(f.expected)
  const left = Number(counted || 0) - Number(takenOut || 0)
  if (f.later_done) return <p className="mb-8 text-sm text-muted-foreground">A later day is already closed, so this day can't be cashed up now.</p>
  return (
    <section className="mb-8 grid max-w-3xl gap-6 surface p-5 text-sm md:grid-cols-2">
      <div>
        <h2 className="mb-2 font-semibold">Cash for {date(f.day)}</h2>
        <Breakdown f={f} />
        <p className="mt-4 flex justify-between border-t pt-2"><span>M-Pesa received</span><span className="tabular-nums">{money(f.mpesa_expected)}</span></p>
        {Number(f.breakdown.bank_in) > 0 && <p className="flex justify-between text-muted-foreground"><span>Bank and cheques</span><span className="tabular-nums">{money(f.breakdown.bank_in)}</span></p>}
      </div>
      <div className="grid content-start gap-3">
        <Field label="Cash counted in the till" htmlFor="cu-counted" error={errors.counted}>
          <Input id="cu-counted" type="number" min="0" step="any" inputMode="decimal" className="text-lg" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} />
        </Field>
        {diff !== null && <p className="rounded-md bg-muted p-2 text-center text-base"><Diff value={diff} /></p>}
        <Field label="Taken out now (to the bank or the owner)" htmlFor="cu-out" error={errors.taken_out}>
          <Input id="cu-out" type="number" min="0" step="any" inputMode="decimal" value={takenOut} onChange={(e) => setTakenOut(e.target.value)} />
        </Field>
        {counted !== '' && <p className="text-muted-foreground">Left in the till for tomorrow: <b className="text-foreground">{money(left)}</b></p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={mpesa} onChange={(e) => setMpesa(e.target.checked)} />
          <span>M-Pesa received ({money(f.mpesa_expected)}) matches the M-Pesa statement</span>
        </label>
        <Field label={diff !== null && Math.abs(diff) >= 0.005 ? 'Note (why is it different?)' : 'Note'} htmlFor="cu-note">
          <Input id="cu-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Button size="lg" disabled={busy || counted === '' || left < 0} onClick={() => run(async () => {
          setErrors({})
          try {
            await post('/shop/cashups/', { day: f.day, counted, taken_out: takenOut || '0', mpesa_checked: mpesa, note })
            toast.success('Day closed')
            onDone()
          } catch (e) {
            if (e instanceof ApiError) setErrors(e.fields)
            toast.error((e as Error).message)
          }
        })}>Close the day</Button>
      </div>
    </section>
  )
}
