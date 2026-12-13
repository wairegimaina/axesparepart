import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, PackageOpen, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { EmptyState, Loading, PageHeader, Pager, useBusy } from '@/components/common'
import { packRule, packText, PackQtyInput } from '@/components/shop/Packs'
import { ScanInput } from '@/components/shop/ScanInput'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useScanner } from '@/hooks/useScanner'
import { ApiError, get, post, qs } from '@/lib/api'
import type { ShopItem } from '@/lib/shop'
import type { Paginated } from '@/lib/types'
import { cn } from '@/lib/utils'

type To = 'shop' | 'store'
interface MoveLine { item: ShopItem; quantity: number }

/** What a part has where the stock comes from. */
const available = (i: ShopItem, to: To) => (to === 'shop' ? i.store_quantity : i.quantity)
/** One box if the part comes in boxes, otherwise one piece; never more than there is. */
const firstAmount = (i: ShopItem, to: To) => Math.min(i.box_size || 1, available(i, to)) || 1

/**
 * The store (back room): bulk stock in cartons and boxes, and moving it onto the shop shelves.
 * Counter sales only take from the shelves, so stock has to be moved here first (or sold in whole boxes).
 */
export default function Store() {
  const qc = useQueryClient()
  const [to, setTo] = useState<To>('shop')
  const [lines, setLines] = useState<MoveLine[]>([])
  const [note, setNote] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [busy, run] = useBusy()
  const latest = useRef(lines)
  useEffect(() => { latest.current = lines })

  const stock = useQuery({
    queryKey: ['shop', 'items', 'store', search, page],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ in_store: 1, search, page, ordering: 'name' })}`),
    placeholderData: (p) => p,
  })
  const lowOnShelves = useQuery({
    queryKey: ['shop', 'items', 'store', 'low'],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ in_store: 1, low: 1, page_size: 50 })}`),
  })

  const add = (item: ShopItem) => {
    if (available(item, to) <= 0) {
      toast.error(`${item.name}: nothing ${to === 'shop' ? 'in the store' : 'on the shelves'} to move.`)
      return
    }
    const cur = latest.current
    const existing = cur.find((l) => l.item.id === item.id)
    setLines(existing
      ? cur.map((l) => (l === existing ? { ...l, quantity: Math.min(l.quantity + (item.box_size || 1), available(item, to)) } : l))
      : [...cur, { item, quantity: firstAmount(item, to) }])
  }
  const scan = async (code: string) => {
    try {
      add(await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`))
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 404 ? `No part with the code ${code}.` : (e as Error).message)
    }
  }
  useScanner(scan)

  const switchTo = (t: To) => { setTo(t); setLines([]) }
  const bad = lines.some((l) => l.quantity < 1 || l.quantity > available(l.item, to))
  const save = () => run(async () => {
    try {
      await post('/shop/items/move/', { to, note, lines: lines.map((l) => ({ item_id: l.item.id, quantity: l.quantity })) })
      toast.success(`Moved ${lines.length} part${lines.length === 1 ? '' : 's'} ${to === 'shop' ? 'to the shop shelves' : 'back to the store'}`)
      setLines([]); setNote('')
      qc.invalidateQueries({ queryKey: ['shop'] })
    } catch (e) {
      toast.error((e as Error).message)
    }
  })

  return (
    <>
      <PageHeader title="Store" description="Bulk stock in cartons and boxes. Move it onto the shop shelves before selling it at the counter, or sell whole boxes straight from the store." />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid content-start gap-6">
          {!!lowOnShelves.data?.results.length && (
            <section className="surface p-4 ring-1 ring-amber-300/70">
              <h2 className="mb-1 font-semibold">Running low on the shelves</h2>
              <p className="mb-3 text-sm text-muted-foreground">These have stock in the store. Tap to add them to the move.</p>
              <div className="flex flex-wrap gap-2">
                {lowOnShelves.data.results.map((i) => (
                  <button key={i.id} type="button" onClick={() => { if (to !== 'shop') switchTo('shop'); add(i) }}
                    className="rounded-lg border bg-card px-3 py-2 text-left text-sm hover:border-primary">
                    <span className="block font-medium">{i.name}</span>
                    <span className="block text-xs text-muted-foreground">Shelf {i.quantity} · store {i.store_packs}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="surface p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold">In the store</h2>
              <Input className="w-full sm:w-64" placeholder="Search the store" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} aria-label="Search the store" />
            </div>
            {stock.isLoading ? <Loading /> : !stock.data?.results.length ? (
              <EmptyState title={search ? 'Nothing found' : 'The store is empty'}
                description="Receive a delivery into the store (Stock received → Put into: Store), or add store stock on a part's page." />
            ) : (
              <>
                <Table>
                  <TableHeader><TableRow><TableHead>Part</TableHead><TableHead className="text-right">In the store</TableHead><TableHead className="hidden text-right sm:table-cell">On shelves</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>
                    {stock.data.results.map((i) => (
                      <TableRow key={i.id}>
                        <TableCell>
                          <Link to={`/shop/inventory/${i.id}`} className="font-medium hover:underline">{i.name}</Link>
                          <span className="block text-xs text-muted-foreground">{[i.code, i.part_number, packRule(i)].filter(Boolean).join(' · ')}</span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-semibold">{i.store_packs}</span>
                          {i.box_size ? <span className="block text-xs text-muted-foreground">{i.store_quantity} pcs</span> : null}
                        </TableCell>
                        <TableCell className={cn('hidden text-right tabular-nums sm:table-cell', i.is_low && 'font-semibold text-amber-600')}>{i.quantity}</TableCell>
                        <TableCell className="text-right">
                          <Button size="sm" variant="outline" onClick={() => { if (to !== 'shop') switchTo('shop'); add(i) }}>To shop <ArrowRight /></Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Pager page={page} count={stock.data.count} onPage={setPage} />
              </>
            )}
          </section>
        </div>

        <aside className="grid content-start gap-3 surface p-4 lg:sticky lg:top-4">
          <div className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1" role="radiogroup" aria-label="Move which way">
            {(['shop', 'store'] as const).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={to === t} onClick={() => switchTo(t)}
                className={cn('rounded-md px-3 py-1.5 text-sm font-medium', to === t ? 'bg-primary text-primary-foreground shadow-xs' : 'hover:bg-card')}>
                {t === 'shop' ? 'Store → shop' : 'Shop → store'}
              </button>
            ))}
          </div>
          <ScanInput placeholder="Scan a part to move" aria-label="Scan a part to move" clearOnCode onCode={scan} />
          {lines.length === 0 ? (
            <p className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              <PackageOpen className="size-6" />
              Scan a box, or tap "To shop" on a part.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {lines.map((l) => (
                <li key={l.item.id} className="grid gap-2 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block font-medium">{l.item.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {to === 'shop' ? `Store has ${l.item.store_packs}` : `Shelves have ${l.item.packs}`} · {packRule(l.item)}
                      </span>
                    </span>
                    <Button size="icon" variant="ghost" aria-label={`Remove ${l.item.name}`} onClick={() => setLines(lines.filter((x) => x !== l))}><Trash2 /></Button>
                  </div>
                  <PackQtyInput sizes={l.item} value={l.quantity} max={available(l.item, to)}
                    onChange={(q) => setLines((cur) => cur.map((x) => (x.item.id === l.item.id ? { ...x, quantity: q } : x)))} />
                  {l.quantity > 0 && l.quantity <= available(l.item, to) && (
                    <p className="text-xs">Shelves after: <b>{to === 'shop' ? l.item.quantity + l.quantity : l.item.quantity - l.quantity}</b> · store after: <b>{packText(to === 'shop' ? l.item.store_quantity - l.quantity : l.item.store_quantity + l.quantity, l.item)}</b></p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
          <Button size="lg" disabled={busy || !lines.length || bad} onClick={save}>
            Move {lines.length || ''} part{lines.length === 1 ? '' : 's'} {to === 'shop' ? 'to the shelves' : 'to the store'}
          </Button>
        </aside>
      </div>
    </>
  )
}
