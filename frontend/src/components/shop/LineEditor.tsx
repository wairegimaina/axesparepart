import { useQuery } from '@tanstack/react-query'
import { Minus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useScanner } from '@/hooks/useScanner'
import { ApiError, get, qs } from '@/lib/api'
import { money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ShopItem } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { packText, PackQtyInput, type PackSizes } from './Packs'
import { ScanInput } from './ScanInput'

export interface CartLine {
  key: string
  item_id: number | null
  description: string
  part_number: string
  quantity: number
  unit_price: string
  list_price: string | null
  stock: number | null
  /** The part's shop prices, so the sale can switch between retail and wholesale. Null for lines not from stock. */
  prices?: { retail: string; wholesale: string | null } | null
  /** Sold in whole boxes straight from the store, not off the shelves. */
  from_store?: boolean
  /** Pieces in the store, and the part's pack sizes (for store lines). */
  store?: number | null
  sizes?: PackSizes
}

/** The shop price for this kind of sale: wholesale if asked and the part has one, otherwise retail. */
export const itemPrice = (p: { retail: string; wholesale: string | null }, wholesale: boolean) =>
  wholesale && p.wholesale !== null ? p.wholesale : p.retail

/** Switch a cart between retail and wholesale prices. Prices the cashier typed by hand are kept. */
export const repriceLines = (lines: CartLine[], wholesale: boolean): CartLine[] => lines.map((l) => {
  if (!l.prices) return l
  const price = itemPrice(l.prices, wholesale)
  const untouched = l.list_price === null || Number(l.unit_price) === Number(l.list_price)
  return { ...l, list_price: price, unit_price: untouched ? price : l.unit_price }
})

/** Retail / Wholesale buttons for a sale or quotation. */
export function PriceListSwitch({ wholesale, onChange }: { wholesale: boolean; onChange: (wholesale: boolean) => void }) {
  return (
    <div className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1" role="radiogroup" aria-label="Prices">
      {([false, true] as const).map((w) => (
        <button key={String(w)} type="button" role="radio" aria-checked={wholesale === w} onClick={() => onChange(w)}
          className={cn('rounded-md px-3 py-1.5 text-sm font-medium', wholesale === w ? 'bg-primary text-primary-foreground shadow-xs' : 'hover:bg-card')}>
          {w ? 'Wholesale prices' : 'Retail prices'}
        </button>
      ))}
    </div>
  )
}

let seq = 0
const nextKey = () => `l${++seq}`

export const lineFromItem = (i: ShopItem, quantity = 1, wholesale = false): CartLine => {
  const prices = { retail: i.selling_price, wholesale: i.wholesale_price }
  const price = itemPrice(prices, wholesale)
  return {
    key: nextKey(), item_id: i.id, description: i.name, part_number: i.part_number, quantity,
    unit_price: price, list_price: price, stock: i.quantity, prices,
    store: i.store_quantity, sizes: { box_size: i.box_size, carton_size: i.carton_size },
  }
}

export const cartTotals = (lines: CartLine[], discount: string) => {
  const subtotal = lines.reduce((a, l) => a + Number(l.unit_price || 0) * l.quantity, 0)
  const d = Math.min(Number(discount || 0), subtotal)
  return { subtotal, discount: d, total: subtotal - d }
}

export const toApiLines = (lines: CartLine[]) => lines.map((l) => ({
  item_id: l.item_id, description: l.description, part_number: l.part_number, quantity: l.quantity, unit_price: l.unit_price,
  from_store: !!(l.item_id && l.from_store),
}))

/**
 * The parts on a sale or quotation. Scan anywhere on the page (or into the box) to add a part;
 * scanning it again adds one more. Search by name for parts without a barcode.
 * `checkStock` warns when a line asks for more than is on the shelf (sales; quotes don't need it).
 */
export function LineEditor({ lines, onChange, checkStock, scanAnywhere = true, wholesale = false }: {
  lines: CartLine[]; onChange: (lines: CartLine[]) => void; checkStock?: boolean; scanAnywhere?: boolean
  /** New parts come in at wholesale prices. */
  wholesale?: boolean
}) {
  const [search, setSearch] = useState('')
  const box = useRef<HTMLInputElement>(null)
  const latest = useRef(lines)
  useEffect(() => { latest.current = lines })

  const add = (item: ShopItem) => {
    const cur = latest.current
    const existing = cur.find((l) => l.item_id === item.id && !l.from_store)
    if (checkStock && item.quantity <= (existing?.quantity ?? 0)) {
      toast.error(`${item.name}: only ${item.quantity} in stock`)
    }
    onChange(existing
      ? cur.map((l) => (l === existing ? { ...l, quantity: l.quantity + 1, stock: item.quantity } : l))
      : [...cur, lineFromItem(item, 1, wholesale)])
    setSearch('')
  }
  const scan = async (code: string) => {
    try {
      add(await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`))
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setSearch(code)
        toast.error(`No part with the code ${code}. Search by name below.`)
      } else toast.error((e as Error).message)
    }
  }
  useScanner(scan, { enabled: scanAnywhere })
  const results = useQuery({
    queryKey: ['shop', 'items', 'pick', search],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs({ search, page_size: 8 })}`),
    enabled: search.trim().length >= 2,
  })
  const set = (key: string, patch: Partial<CartLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  return (
    <div className="grid gap-3">
      <div className="relative">
        <ScanInput ref={box} placeholder="Scan, or type a name / part number" aria-label="Add part" value={search}
          onChange={(e) => setSearch(e.target.value)}
          onCode={async (code) => {
            const top = results.data?.results
            if (top?.length === 1) add(top[0])
            else await scan(code)
          }} />
        {search.trim().length >= 2 && !!results.data && (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 divide-y overflow-y-auto rounded-lg border bg-popover shadow-lg">
            {results.data.results.map((i) => (
              <li key={i.id}>
                <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { add(i); box.current?.focus() }}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{i.name}</span>
                    <span className="block text-xs text-muted-foreground">{[i.brand, i.part_number, i.location && `Shelf ${i.location}`].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-right">
                    <span className="block tabular-nums">{money(itemPrice({ retail: i.selling_price, wholesale: i.wholesale_price }, wholesale))}</span>
                    <span className={cn('block text-xs', i.quantity ? 'text-muted-foreground' : 'text-destructive')}>{i.quantity} in stock</span>
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="w-full px-3 py-2 text-left text-sm text-primary hover:bg-muted"
                onClick={() => { onChange([...lines, { key: nextKey(), item_id: null, description: search.trim(), part_number: '', quantity: 1, unit_price: '', list_price: null, stock: null }]); setSearch('') }}>
                <Plus className="mr-1 inline size-4" /> Add "{search.trim()}" as a line not from stock (service, sourced part…)
              </button>
            </li>
          </ul>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Scan a part or search above to add it.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {lines.map((l) => {
            const avail = l.from_store ? (l.store ?? null) : l.stock
            const over = checkStock && avail !== null && l.quantity > avail
            const sizes = l.sizes ?? { box_size: null, carton_size: null }
            const canStore = !!l.item_id && ((l.store ?? 0) > 0 || l.from_store)
            const stockText = l.from_store
              ? `Store has ${packText(l.store ?? 0, sizes)}`
              : l.stock !== null && `${l.stock} on shelves${(l.store ?? 0) > 0 ? ` · ${packText(l.store ?? 0, sizes)} in store` : ''}`
            const changed = l.list_price !== null && Number(l.unit_price) !== Number(l.list_price)
            return (
              <li key={l.key} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 p-3 sm:grid-cols-[1fr_auto_auto_auto_auto] sm:items-center">
                <div className="min-w-0">
                  {l.item_id ? <p className="line-clamp-2 font-medium break-words">{l.description}</p> : (
                    <Input value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} placeholder="Description" aria-label="Description" />
                  )}
                  <p className={cn('text-xs', over ? 'text-destructive' : 'text-muted-foreground')}>
                    {[l.part_number, stockText, !l.item_id && 'Not from stock'].filter(Boolean).join(' · ')}
                    {over && ' · not enough!'}
                  </p>
                  {canStore && (
                    <div className="mt-1.5 inline-flex rounded-md border p-0.5 text-xs" role="radiogroup" aria-label={`Take ${l.description} from`}>
                      {([false, true] as const).map((fs) => (
                        <button key={String(fs)} type="button" role="radio" aria-checked={!!l.from_store === fs}
                          onClick={() => set(l.key, { from_store: fs, quantity: fs ? Math.max(sizes.box_size || 1, 1) : 1 })}
                          className={cn('rounded px-2 py-0.5 font-medium', !!l.from_store === fs ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>
                          {fs ? 'Store (boxes)' : 'Shelves'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <Button type="button" size="icon" variant="ghost" className="sm:order-last" aria-label={`Remove ${l.description}`} onClick={() => onChange(lines.filter((x) => x.key !== l.key))}><Trash2 /></Button>
                {l.from_store && sizes.box_size ? (
                  <PackQtyInput sizes={sizes} value={l.quantity} max={checkStock ? (l.store ?? undefined) : undefined} onChange={(q) => set(l.key, { quantity: q })} />
                ) : <div className="flex items-center gap-1">
                  <Button type="button" size="icon" variant="outline" aria-label="One less" disabled={l.quantity <= 1} onClick={() => set(l.key, { quantity: l.quantity - 1 })}><Minus /></Button>
                  <Input type="number" min={1} inputMode="numeric" className="w-14 text-center" aria-label="Quantity" value={l.quantity}
                    onChange={(e) => set(l.key, { quantity: Math.max(1, Number(e.target.value) || 1) })} />
                  <Button type="button" size="icon" variant="outline" aria-label="One more" onClick={() => set(l.key, { quantity: l.quantity + 1 })}><Plus /></Button>
                </div>}
                <div className="flex items-center gap-1 text-sm">
                  <span className="text-muted-foreground">@</span>
                  <Input type="number" min={0} step="any" inputMode="decimal" className={cn('w-24 text-right', changed && 'border-amber-500')} aria-label="Price each"
                    value={l.unit_price} onChange={(e) => set(l.key, { unit_price: e.target.value })} />
                </div>
                <p className="text-right font-semibold tabular-nums sm:w-24">{money(Number(l.unit_price || 0) * l.quantity)}</p>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
