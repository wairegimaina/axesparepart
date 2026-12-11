import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, ClipboardList, Minus, Plus, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Loading, PageHeader, StatusBadge, useBusy } from '@/components/common'
import { ScanInput } from '@/components/shop/ScanInput'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useScanner } from '@/hooks/useScanner'
import { get, post, qs } from '@/lib/api'
import { dateTime } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ShopItem, StockCount } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { useShopOwner } from '@/hooks/useShopOwner'

export function CountList() {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [busy, run] = useBusy()
  const list = useQuery({ queryKey: ['shop', 'counts'], queryFn: () => get<Paginated<StockCount>>('/shop/counts/') })
  const start = () => run(async () => {
    const c = await post<StockCount>('/shop/counts/', { name })
    navigate(`/shop/counts/${c.id}`)
  })
  return (
    <>
      <Link to="/shop/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Inventory</Link>
      <PageHeader title="Stock counts" description="Count a shelf or the whole shop by scanning. Stock is only changed when you apply the count." />
      <form className="mb-6 flex flex-wrap gap-2 surface p-4" onSubmit={(e) => { e.preventDefault(); start() }}>
        <Input className="w-full sm:w-72" placeholder="What are you counting? e.g. Shelf A" value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" disabled={busy}><ClipboardList /> Start a count</Button>
      </form>
      {list.isLoading ? <Loading /> : list.data?.results.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader><TableRow><TableHead>Count</TableHead><TableHead className="text-right">Parts</TableHead><TableHead>Status</TableHead><TableHead className="hidden sm:table-cell">Started</TableHead></TableRow></TableHeader>
            <TableBody>
              {list.data.results.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/shop/counts/${c.id}`)}>
                  <TableCell className="font-medium">{c.name || `Count #${c.id}`}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.line_count}</TableCell>
                  <TableCell><StatusBadge status={c.status === 'open' ? 'pending' : c.status === 'applied' ? 'approved' : 'rejected'} label={c.status_display} /></TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">{dateTime(c.created_at)}{c.started_by_name && ` · ${c.started_by_name}`}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="No stock counts yet" />}
    </>
  )
}

/** Short beeps so the person scanning hears each scan without looking. */
function beep(ok: boolean) {
  try {
    const ctx = new AudioContext()
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.frequency.value = ok ? 1250 : 330
    g.gain.value = 0.08
    o.connect(g).connect(ctx.destination)
    o.start()
    o.stop(ctx.currentTime + (ok ? 0.08 : 0.3))
    o.onended = () => ctx.close()
  } catch { /* no sound available */ }
}

export function CountDetail() {
  const owner = useShopOwner()
  const { id } = useParams()
  const qc = useQueryClient()
  const key = ['shop', 'count', id]
  const count = useQuery({ queryKey: key, queryFn: () => get<StockCount>(`/shop/counts/${id}/`) })
  const [busy, run] = useBusy()
  const [flash, setFlash] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const open = count.data?.status === 'open'

  const update = (data: StockCount, itemId?: number) => {
    qc.setQueryData(key, data)
    if (itemId) {
      setFlash(itemId)
      setTimeout(() => setFlash((f) => (f === itemId ? null : f)), 700)
    }
  }
  const scan = async (code: string) => {
    try {
      const data = await post<StockCount>(`/shop/counts/${id}/scan/`, { code })
      const line = data.lines?.[0]
      beep(true)
      update(data, line?.item.id)
    } catch (e) {
      beep(false)
      toast.error((e as Error).message)
    }
  }
  const change = (itemId: number, body: Record<string, unknown>, path = 'scan') =>
    post<StockCount>(`/shop/counts/${id}/${path}/`, { item_id: itemId, ...body }).then((d) => update(d, itemId)).catch((e) => toast.error((e as Error).message))
  useScanner((code) => { if (open) scan(code) }, { enabled: open })

  const results = useQuery({
    queryKey: ['shop', 'items', 'count-search', search],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ search, page_size: 8 })}`),
    enabled: open && search.trim().length >= 2,
  })

  if (count.isLoading) return <Loading />
  const c = count.data
  if (!c) return <p className="text-sm text-muted-foreground">Count not found.</p>
  const lines = c.lines ?? []
  const diffs = lines.filter((l) => l.difference !== 0)
  const pieces = lines.reduce((a, l) => a + l.counted, 0)

  return (
    <>
      <Link to="/shop/counts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Stock counts</Link>
      <PageHeader
        title={c.name || `Count #${c.id}`}
        description={`${c.status_display} · ${lines.length} part${lines.length === 1 ? '' : 's'}, ${pieces} piece${pieces === 1 ? '' : 's'} counted${c.applied_at ? ` · applied ${dateTime(c.applied_at)}` : ''}`}
        actions={open ? <>
          <Button variant="ghost" disabled={busy} onClick={() => window.confirm('Cancel this count? Stock stays as it is.') && run(async () => update(await post<StockCount>(`/shop/counts/${id}/cancel/`)))}><X /> Cancel count</Button>
          {owner ? <Button disabled={busy || !lines.length} onClick={() => {
            if (!window.confirm(`Set stock to the counted numbers for ${lines.length} part${lines.length === 1 ? '' : 's'}? ${diffs.length} will change.`)) return
            run(async () => {
              update(await post<StockCount>(`/shop/counts/${id}/apply/`))
              qc.invalidateQueries({ queryKey: ['shop', 'items'] })
              qc.invalidateQueries({ queryKey: ['shop', 'summary'] })
              toast.success('Stock updated')
            })
          }}><Check /> Apply count</Button> : <span className="self-center text-sm text-muted-foreground">The owner applies the count.</span>}
        </> : undefined}
      />

      {open && (
        <div className="mb-4 grid gap-3 surface p-4">
          <ScanInput ref={input} autoFocus clearOnCode placeholder="Scan each piece (or type a code and press Enter)" aria-label="Scan" onCode={scan} />
          <p className="text-xs text-muted-foreground">Each scan adds one. Parts you don't scan are left as they are. No barcode? Find it by name:</p>
          <Input placeholder="Search by name or part number" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:w-80" />
          {!!results.data?.results.length && search.trim().length >= 2 && (
            <ul className="divide-y rounded-lg border text-sm">
              {results.data.results.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate">{i.name} <span className="text-muted-foreground">{i.brand} {i.part_number}</span></span>
                  <Button size="sm" variant="outline" onClick={() => { change(i.id, { add: 1 }); setSearch(''); input.current?.focus() }}><Plus /> Count 1</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {lines.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Part</TableHead>
                <TableHead className="text-right">{open ? 'On system' : 'Was'}</TableHead>
                <TableHead className="text-center">Counted</TableHead>
                <TableHead className="text-right">Difference</TableHead>
                {open && <TableHead className="w-10" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id} className={cn('transition-colors', flash === l.item.id && 'bg-green-100')}>
                  <TableCell>
                    <Link to={`/shop/inventory/${l.item.id}`} className="font-medium hover:underline">{l.item.name}</Link>
                    <span className="block text-xs text-muted-foreground">{[l.item.brand, l.item.part_number, l.item.location && `Shelf ${l.item.location}`].filter(Boolean).join(' · ')}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l.system_quantity}</TableCell>
                  <TableCell>
                    {open ? (
                      <div className="flex items-center justify-center gap-1">
                        <Button size="icon" variant="ghost" aria-label="One less" onClick={() => change(l.item.id, { add: -1 })} disabled={l.counted === 0}><Minus /></Button>
                        <Input type="number" min="0" className="w-16 text-center" aria-label={`Counted ${l.item.name}`} key={l.counted} defaultValue={l.counted}
                          onBlur={(e) => { const v = Number(e.target.value); if (e.target.value !== '' && v >= 0 && v !== l.counted) change(l.item.id, { counted: v }, 'set') }}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
                        <Button size="icon" variant="ghost" aria-label="One more" onClick={() => change(l.item.id, { add: 1 })}><Plus /></Button>
                      </div>
                    ) : <p className="text-center tabular-nums">{l.counted}</p>}
                  </TableCell>
                  <TableCell className={cn('text-right font-semibold tabular-nums', l.difference > 0 ? 'text-green-700' : l.difference < 0 && 'text-destructive')}>
                    {l.difference > 0 ? `+${l.difference}` : l.difference || '—'}
                  </TableCell>
                  {open && (
                    <TableCell>
                      <Button size="icon" variant="ghost" aria-label="Take off this count" onClick={() => change(l.item.id, {}, 'remove')}><Trash2 /></Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : <EmptyState title="Nothing counted yet" description="Scan the first piece to start." />}
    </>
  )
}
