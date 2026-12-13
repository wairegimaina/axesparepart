import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, ArrowLeft, Minus, Plus, Printer, Search, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Field, Loading, NativeSelect, PageHeader, Pager, useBusy } from '@/components/common'
import { CameraButton } from '@/components/shop/CameraScan'
import { PrintLabelsDialog } from '@/components/shop/PrintLabelsDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, del, get, patch, post, qs } from '@/lib/api'
import { dateTime, money } from '@/lib/format'
import type { Category, Paginated, Ref } from '@/lib/types'
import type { MovementReason, ShopItem, ShopMovement } from '@/lib/shop'
import { useShopSettings } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { packRule, packText, PackQtyInput } from '@/components/shop/Packs'
import { useShopOwner } from '@/hooks/useShopOwner'

interface Draft {
  name: string
  brand: string
  part_number: string
  barcode: string
  category_id: string
  product_id: number | null
  fits: string
  location: string
  cost_price: string
  selling_price: string
  wholesale_price: string
  box_size: string
  carton_size: string
  reorder_level: string
  opening_quantity: string
  opening_store_quantity: number
  notes: string
}

const fromItem = (i: ShopItem): Draft => ({
  name: i.name, brand: i.brand, part_number: i.part_number, barcode: i.barcode, category_id: i.category_id ? String(i.category_id) : '',
  product_id: i.product_id, fits: i.fits, location: i.location, cost_price: i.cost_price, selling_price: i.selling_price, wholesale_price: i.wholesale_price ?? '', box_size: i.box_size ? String(i.box_size) : '', carton_size: i.carton_size ? String(i.carton_size) : '', opening_store_quantity: 0,
  reorder_level: String(i.reorder_level), opening_quantity: '0', notes: i.notes,
})

export default function ItemPage() {
  const { id } = useParams()
  const isNew = !id || id === 'new'
  const item = useQuery({ queryKey: ['shop', 'item', id], queryFn: () => get<ShopItem>(`/shop/items/${id}/`), enabled: !isNew })
  if (!isNew && item.isLoading) return <Loading />
  if (!isNew && !item.data) return <p className="text-sm text-muted-foreground">Part not found. <Link to="/shop/inventory" className="text-primary underline">Back to inventory</Link></p>
  return <ItemEditor key={item.data?.id ?? 'new'} item={item.data} />
}

function ItemEditor({ item }: { item?: ShopItem }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const settings = useShopSettings()
  const [busy, run] = useBusy()
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<Draft>(() => item ? fromItem(item) : {
    name: params.get('name') ?? '', brand: '', part_number: '', barcode: params.get('barcode') ?? '', category_id: '', product_id: null,
    fits: '', location: '', cost_price: '', selling_price: '', wholesale_price: '', box_size: '', carton_size: '', opening_store_quantity: 0, reorder_level: '', opening_quantity: '', notes: '',
  })
  const [picking, setPicking] = useState(false)
  const up = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value }))
  const categories = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => get<Category[]>('/admin/categories/') })
  const catOptions = useMemo(() => {
    const all = categories.data ?? []
    const byId = new Map(all.map((c) => [c.id, c]))
    return all.filter((c) => c.is_active).map((c) => ({ id: c.id, label: c.parent && byId.get(c.parent) ? `${byId.get(c.parent)!.name} › ${c.name}` : c.name }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [categories.data])

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['shop'] })
  }
  const margin = Number(draft.selling_price) - Number(draft.cost_price)
  const marginPct = Number(draft.cost_price) > 0 ? (margin / Number(draft.cost_price)) * 100 : null

  const save = () => run(async () => {
    setErrors({})
    const body = {
      name: draft.name, brand: draft.brand, part_number: draft.part_number, barcode: draft.barcode,
      category_id: draft.category_id ? Number(draft.category_id) : null, product_id: draft.product_id,
      fits: draft.fits, location: draft.location, cost_price: draft.cost_price || '0', selling_price: draft.selling_price || '0',
      wholesale_price: draft.wholesale_price === '' ? null : draft.wholesale_price,
      box_size: draft.box_size ? Number(draft.box_size) : null,
      carton_size: draft.box_size && draft.carton_size ? Number(draft.carton_size) : null,
      notes: draft.notes,
      ...(draft.reorder_level !== '' && { reorder_level: Number(draft.reorder_level) }),
      ...(!item && { opening_quantity: Number(draft.opening_quantity || 0), opening_store_quantity: draft.opening_store_quantity }),
    }
    try {
      const saved = item ? await patch<ShopItem>(`/shop/items/${item.id}/`, body) : await post<ShopItem>('/shop/items/', body)
      toast.success(item ? 'Saved' : `Added ${saved.name} (${saved.code})`)
      refresh()
      if (!item) navigate(`/shop/inventory/${saved.id}`, { replace: true })
    } catch (e) {
      if (e instanceof ApiError) { setErrors(e.fields); toast.error(e.message) } else throw e
    }
  })

  return (
    <>
      <Link to="/shop/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Inventory</Link>
      <PageHeader
        title={item ? item.name : 'Add part'}
        description={item ? <span className="font-mono">{item.code}{item.barcode && ` · ${item.barcode}`}{!item.is_active && ' · Archived'}</span> : 'Scan the barcode on the box, or leave it empty and print our own label.'}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <form className="grid content-start gap-5 surface p-5" onSubmit={(e) => { e.preventDefault(); save() }}>
          {!item && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 p-3 text-sm">
              <span>{draft.product_id ? 'Filled from the catalogue.' : 'Already in the online catalogue? Fill the details from there.'}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)}><Search /> From catalogue</Button>
            </div>
          )}
          <Field label="Name" htmlFor="si-name" required error={errors.name}>
            <Input id="si-name" value={draft.name} onChange={up('name')} placeholder="e.g. Brake shoe (rear)" autoFocus={!item} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Brand" htmlFor="si-brand" error={errors.brand}><Input id="si-brand" value={draft.brand} onChange={up('brand')} placeholder="e.g. TVS, Bajaj, NGK" /></Field>
            <Field label="Part number" htmlFor="si-pn" error={errors.part_number}><Input id="si-pn" value={draft.part_number} onChange={up('part_number')} /></Field>
          </div>
          <Field label="Barcode" htmlFor="si-barcode" error={errors.barcode}
            hint={item ? `Labels print ${draft.barcode ? 'this barcode' : `our code ${item.code}`}.` : 'Click here and scan, or use the camera. Empty = we print our own code.'}>
            <div className="flex gap-2">
              <Input id="si-barcode" value={draft.barcode} onChange={up('barcode')} className="font-mono" autoComplete="off"
                onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} placeholder="Scan or type" />
              <CameraButton onScan={(code) => setDraft((d) => ({ ...d, barcode: code }))} />
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" htmlFor="si-cat" error={errors.category_id}>
              <NativeSelect id="si-cat" value={draft.category_id} onChange={up('category_id')}>
                <option value="">None</option>
                {catOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Shelf / bin" htmlFor="si-loc" error={errors.location}><Input id="si-loc" value={draft.location} onChange={up('location')} placeholder="e.g. A3" /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Cost price (KES)" htmlFor="si-cost" error={errors.cost_price}><Input id="si-cost" type="number" inputMode="decimal" min="0" step="any" value={draft.cost_price} onChange={up('cost_price')} /></Field>
            <Field label="Retail price (KES)" htmlFor="si-sell" required error={errors.selling_price}
              hint={draft.selling_price && draft.cost_price ? `Profit ${money(margin)}${marginPct !== null ? ` (${marginPct.toFixed(0)}%)` : ''}` : undefined}>
              <Input id="si-sell" type="number" inputMode="decimal" min="0" step="any" value={draft.selling_price} onChange={up('selling_price')} />
            </Field>
            <Field label="Wholesale price (KES)" htmlFor="si-whole" error={errors.wholesale_price}
              hint={draft.wholesale_price === '' ? 'Empty = same as retail' : Number(draft.cost_price) ? `Profit ${money(Number(draft.wholesale_price) - Number(draft.cost_price))}` : undefined}>
              <Input id="si-whole" type="number" inputMode="decimal" min="0" step="any" value={draft.wholesale_price} onChange={up('wholesale_price')} placeholder={draft.selling_price || undefined} />
            </Field>
            <Field label="Warn when stock is at" htmlFor="si-reorder" error={errors.reorder_level}
              hint={draft.reorder_level === '' && settings.data ? `Default ${settings.data.default_reorder_level}` : undefined}>
              <Input id="si-reorder" type="number" inputMode="numeric" min="0" value={draft.reorder_level} onChange={up('reorder_level')} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Pieces in one box" htmlFor="si-box" error={errors.box_size} hint="Empty if it isn't boxed.">
              <Input id="si-box" type="number" inputMode="numeric" min="1" value={draft.box_size} onChange={up('box_size')} placeholder="e.g. 12" />
            </Field>
            <Field label="Boxes in one carton" htmlFor="si-carton" error={errors.carton_size} hint={draft.box_size ? 'Empty if it doesn\'t come in cartons.' : 'Set the box size first.'}>
              <Input id="si-carton" type="number" inputMode="numeric" min="1" disabled={!draft.box_size} value={draft.box_size ? draft.carton_size : ''} onChange={up('carton_size')} placeholder="e.g. 10" />
            </Field>
          </div>
          {!item && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Pieces on the shop shelves now" htmlFor="si-open" error={errors.opening_quantity}>
                <Input id="si-open" type="number" inputMode="numeric" min="0" className="sm:w-40" value={draft.opening_quantity} onChange={up('opening_quantity')} />
              </Field>
              <div className="grid gap-1.5 text-sm">
                <span className="font-medium">In the store now</span>
                <PackQtyInput sizes={{ box_size: Number(draft.box_size) || null, carton_size: Number(draft.box_size) && Number(draft.carton_size) ? Number(draft.carton_size) : null }}
                  value={draft.opening_store_quantity} onChange={(q) => setDraft((d) => ({ ...d, opening_store_quantity: q }))} />
              </div>
            </div>
          )}
          <Field label="Bikes it fits" htmlFor="si-fits" hint="One per line." error={errors.fits}>
            <Textarea id="si-fits" rows={3} value={draft.fits} onChange={up('fits')} placeholder={'TVS Star HLX\nBajaj Boxer 150'} />
          </Field>
          <Field label="Notes" htmlFor="si-notes"><Textarea id="si-notes" rows={2} value={draft.notes} onChange={up('notes')} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>{item ? 'Save changes' : 'Add part'}</Button>
            {item && <Button type="button" variant="ghost" onClick={() => setDraft(fromItem(item))}>Undo changes</Button>}
          </div>
        </form>
        {item && <StockPanel item={item} onChange={refresh} />}
      </div>
      {item && <History itemId={item.id} />}
      {picking && <CataloguePicker onClose={() => setPicking(false)} onPick={(p) => {
        setDraft((d) => ({ ...d, name: p.name, brand: p.brand.name, part_number: p.part_number, category_id: String(p.category.id), product_id: p.id, fits: p.compatibility || d.fits }))
        setPicking(false)
      }} />}
    </>
  )
}

const REASONS: { mode: 'add' | 'remove' | 'set'; reasons: { value: MovementReason; label: string }[] }[] = [
  { mode: 'add', reasons: [{ value: 'received', label: 'Received from supplier' }, { value: 'returned', label: 'Customer return' }, { value: 'correction', label: 'Correction' }] },
  { mode: 'remove', reasons: [{ value: 'sold', label: 'Sold (not invoiced)' }, { value: 'damaged', label: 'Damaged / lost' }, { value: 'correction', label: 'Correction' }] },
  { mode: 'set', reasons: [{ value: 'count', label: 'Counted on the shelf' }, { value: 'correction', label: 'Correction' }] },
]

function StockPanel({ item, onChange }: { item: ShopItem; onChange: () => void }) {
  const owner = useShopOwner()
  const navigate = useNavigate()
  const [mode, setMode] = useState<'add' | 'remove' | 'set' | null>(null)
  const [place, setPlace] = useState<'shop' | 'store'>('shop')
  const open = (m: 'add' | 'remove' | 'set', p: 'shop' | 'store') => { setPlace(p); setMode(m) }
  const [labels, setLabels] = useState(false)
  const [busy, run] = useBusy()
  const toggleArchive = () => run(async () => {
    await patch(`/shop/items/${item.id}/`, { is_active: !item.is_active })
    toast.success(item.is_active ? 'Archived. It no longer shows in the inventory.' : 'Restored')
    onChange()
  })
  const remove = () => {
    if (!window.confirm(`Delete ${item.name}? This can't be undone.`)) return
    run(async () => {
      try {
        await del(`/shop/items/${item.id}/`)
        toast.success('Deleted')
        onChange()
        navigate('/shop/inventory', { replace: true })
      } catch (e) {
        toast.error((e as Error).message)
      }
    })
  }
  return (
    <aside className="grid content-start gap-4">
      <div className="surface p-5">
        <p className="text-sm text-muted-foreground">On the shop shelves</p>
        <p className={cn('figure text-5xl', item.quantity === 0 ? 'text-destructive' : item.is_low && 'text-amber-600')}>{item.quantity}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {item.quantity === 0 ? 'Out of stock' : item.is_low ? `Low: warn level is ${item.reorder_level}` : `Warn at ${item.reorder_level}`}
          {' · '}worth {money(Number(item.selling_price) * item.quantity)}
        </p>
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Button variant="outline" onClick={() => open('add', 'shop')}><Plus /> Add</Button>
          <Button variant="outline" onClick={() => open('remove', 'shop')} disabled={item.quantity === 0}><Minus /> Remove</Button>
          <Button variant="outline" onClick={() => open('set', 'shop')}><SlidersHorizontal /> Count</Button>
        </div>
      </div>
      <div className="surface p-5">
        <p className="text-sm text-muted-foreground">In the store</p>
        <p className="text-2xl font-semibold">{item.store_packs}</p>
        <p className="mt-1 text-sm text-muted-foreground">{item.box_size ? `${item.store_quantity} pcs · ${packRule(item)}` : 'Set the box size above to count it in boxes.'}</p>
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Button variant="outline" onClick={() => open('add', 'store')}><Plus /> Add</Button>
          <Button variant="outline" onClick={() => open('remove', 'store')} disabled={item.store_quantity === 0}><Minus /> Remove</Button>
          <Button variant="outline" onClick={() => open('set', 'store')}><SlidersHorizontal /> Count</Button>
        </div>
        {item.store_quantity > 0 && <Button className="mt-2 w-full" variant="secondary" render={<Link to="/shop/store" />}>Move to the shelves</Button>}
      </div>
      <div className="grid gap-2 surface p-5">
        <Button variant="outline" onClick={() => setLabels(true)}><Printer /> Print labels</Button>
        <Button variant="ghost" disabled={busy} onClick={toggleArchive}>{item.is_active ? <><Archive /> Archive</> : <><ArchiveRestore /> Restore</>}</Button>
        {owner && <Button variant="ghost" disabled={busy} className="text-destructive hover:text-destructive" onClick={remove}><Trash2 /> Delete</Button>}
        <p className="text-xs text-muted-foreground">Parts with stock history can only be archived, so the history stays.</p>
      </div>
      {mode && <AdjustDialog item={item} mode={mode} place={place} onClose={() => setMode(null)} onDone={onChange} />}
      {labels && <PrintLabelsDialog items={[item]} onClose={() => setLabels(false)} />}
    </aside>
  )
}

function AdjustDialog({ item, mode, place, onClose, onDone }: {
  item: ShopItem; mode: 'add' | 'remove' | 'set'; place: 'shop' | 'store'; onClose: () => void; onDone: () => void
}) {
  const options = REASONS.find((r) => r.mode === mode)!.reasons
  const have = place === 'store' ? item.store_quantity : item.quantity
  const [qty, setQty] = useState(mode === 'set' ? String(have) : '')
  const [reason, setReason] = useState<MovementReason>(options[0].value)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, run] = useBusy()
  const n = Number(qty || 0)
  const after = mode === 'add' ? have + n : mode === 'remove' ? have - n : n
  const where = place === 'store' ? 'in the store' : 'on the shelves'
  const title = { add: 'Add stock', remove: 'Remove stock', set: 'Set the counted stock' }[mode] + (place === 'store' ? ' (store)' : ' (shelves)')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            try {
              await post(`/shop/items/${item.id}/adjust/`, { mode, quantity: n, reason, note, place })
              toast.success(`Now ${packText(after, item)} ${where}`)
              onDone()
              onClose()
            } catch (err) {
              setError((err as Error).message)
            }
          })
        }}>
          <Field label={mode === 'set' ? 'Counted' : 'How many'} htmlFor="adj-qty" error={error}>
            {item.box_size
              ? <PackQtyInput id="adj-qty" sizes={item} value={n} onChange={(q) => setQty(String(q))} />
              : <Input id="adj-qty" type="number" inputMode="numeric" min="0" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} />}
          </Field>
          <Field label="Why" htmlFor="adj-reason">
            <NativeSelect id="adj-reason" value={reason} onChange={(e) => setReason(e.target.value as MovementReason)}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Note" htmlFor="adj-note"><Input id="adj-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. supplier invoice no." /></Field>
          <p className="text-sm">{packText(have, item)} → <b className={cn(after < 0 && 'text-destructive')}>{after < 0 ? after : packText(after, item)}</b> {where}</p>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || after < 0 || (mode !== 'set' && n <= 0) || qty === ''}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function History({ itemId }: { itemId: number }) {
  const [page, setPage] = useState(1)
  const list = useQuery({
    queryKey: ['shop', 'movements', itemId, page],
    queryFn: () => get<Paginated<ShopMovement>>(`/shop/items/${itemId}/movements/${qs({ page })}`),
    placeholderData: (p) => p,
  })
  if (!list.data?.results.length) return null
  return (
    <section className="mt-6 surface p-5">
      <h2 className="mb-3 font-semibold">Stock history</h2>
      <ul className="divide-y text-sm">
        {list.data.results.map((m) => (
          <li key={m.id} className="flex items-center gap-3 py-2">
            <span className={cn('w-12 text-right font-semibold tabular-nums', m.change > 0 ? 'text-green-700' : 'text-destructive')}>{m.change > 0 ? `+${m.change}` : m.change}</span>
            <span className="min-w-0 flex-1">
              <span className={cn('mr-1.5 rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase', m.place === 'store' ? 'bg-amber-100 text-amber-900' : 'bg-muted')}>{m.place === 'store' ? 'Store' : 'Shelves'}</span>
              {m.reason_display}{m.note && <span className="text-muted-foreground"> · {m.note}</span>}
              <span className="block text-xs text-muted-foreground">{dateTime(m.created_at)}{m.user_name && ` · ${m.user_name}`}</span>
            </span>
            <span className="text-muted-foreground tabular-nums">→ {m.quantity_after}</span>
          </li>
        ))}
      </ul>
      <Pager page={page} count={list.data.count} onPage={setPage} />
    </section>
  )
}

interface CatalogueProduct { id: number; name: string; part_number: string; brand: Ref; category: Ref; compatibility: string; images: { url: string }[] }

function CataloguePicker({ onPick, onClose }: { onPick: (p: CatalogueProduct) => void; onClose: () => void }) {
  const [search, setSearch] = useState('')
  const list = useQuery({
    queryKey: ['admin', 'products', 'pick', search],
    queryFn: () => get<Paginated<CatalogueProduct>>(`/admin/products/${qs({ search, page_size: 12 })}`),
    enabled: search.trim().length >= 2,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Fill from the catalogue</DialogTitle></DialogHeader>
        <Input autoFocus placeholder="Name, part number or brand" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border empty:hidden">
          {list.data?.results.map((p) => (
            <li key={p.id}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted" onClick={() => onPick(p)}>
                <span className="size-9 shrink-0 overflow-hidden rounded bg-muted">{p.images[0] && <img src={p.images[0].url} alt="" className="h-full w-full object-contain" />}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">{p.brand.name}{p.part_number && ` · ${p.part_number}`}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {search.trim().length >= 2 && list.data?.results.length === 0 && <p className="text-sm text-muted-foreground">Nothing in the catalogue matches. Fill in the details yourself.</p>}
      </DialogContent>
    </Dialog>
  )
}
