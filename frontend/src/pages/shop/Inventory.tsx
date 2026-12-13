import { useQuery } from '@tanstack/react-query'
import { ClipboardList, FileSpreadsheet, Plus, Printer, Wrench } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { EmptyState, Loading, PageHeader, Pager, StatCard } from '@/components/common'
import { PrintLabelsDialog } from '@/components/shop/PrintLabelsDialog'
import { ScanInput } from '@/components/shop/ScanInput'
import { useScanToOpen } from '@/components/shop/useScanToOpen'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useScanner } from '@/hooks/useScanner'
import { get, qs } from '@/lib/api'
import { money } from '@/lib/format'
import type { Paginated } from '@/lib/types'
import type { ShopItem, ShopSummary } from '@/lib/shop'
import { cn } from '@/lib/utils'
import { useShopOwner } from '@/hooks/useShopOwner'

const FILTERS = [
  { key: 'active', label: 'All parts' },
  { key: 'low', label: 'Low stock' },
  { key: 'archived', label: 'Archived' },
] as const

export default function Inventory() {
  const owner = useShopOwner()
  const [params, setParams] = useSearchParams()
  const filter = params.get('filter') ?? 'active'
  const search = params.get('search') ?? ''
  const page = Number(params.get('page') ?? 1)
  const navigate = useNavigate()
  const [selected, setSelected] = useState<Map<number, ShopItem>>(new Map())
  const [printing, setPrinting] = useState(false)
  const scan = useScanToOpen()
  useScanner((code) => { scan.open(code) })

  const query = { search, page, status: filter === 'archived' ? 'archived' : 'active', low: filter === 'low' ? 1 : undefined }
  const list = useQuery({
    queryKey: ['shop', 'items', query],
    queryFn: () => get<Paginated<ShopItem>>(`/shop/items/${qs(query)}`),
    placeholderData: (p) => p,
  })
  const summary = useQuery({ queryKey: ['shop', 'summary'], queryFn: () => get<ShopSummary>('/shop/items/summary/') })

  const set = (next: Record<string, string>) => {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k)
    if (!('page' in next)) p.delete('page')
    setParams(p, { replace: true })
  }
  const toggle = (item: ShopItem) => setSelected((prev) => {
    const next = new Map(prev)
    if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item)
    return next
  })
  const rows = list.data?.results ?? []
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id))

  return (
    <>
      <PageHeader
        title="Inventory"
        description="Scan a barcode any time to open that part."
        actions={<>
          <Button variant="outline" render={<Link to="/shop/counts" />}><ClipboardList /> Stock count</Button>
          {owner && <Button variant="outline" render={<Link to="/shop/inventory/import" />}><FileSpreadsheet /> Import / export</Button>}
          <Button render={<Link to="/shop/inventory/new" />}><Plus /> Add part</Button>
        </>}
      />
      {summary.data && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Parts" value={summary.data.parts.toLocaleString()} hint={`${summary.data.units.toLocaleString()} pieces in stock`} />
          <StatCard label="Stock value (selling)" value={money(summary.data.selling_value)} />
          <StatCard label="Stock value (cost)" value={money(summary.data.cost_value)} />
          <StatCard label="Low stock" value={summary.data.low} hint={summary.data.out ? `${summary.data.out} out of stock` : 'None out of stock'} tone={summary.data.low ? 'warn' : undefined} />
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ScanInput
          className="w-full sm:w-96"
          placeholder="Search name, part no., bike, shelf, or scan"
          aria-label="Search parts"
          key={search}
          defaultValue={search}
          onChange={(e) => { if (!e.target.value && search) set({ search: '' }) }}
          onCode={async (code) => {
            // An exact code opens the part straight away; anything else searches.
            try {
              const item = await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`)
              navigate(`/shop/inventory/${item.id}`)
            } catch {
              set({ search: code })
            }
          }}
          onBlur={(e) => e.target.value.trim() !== search && set({ search: e.target.value.trim() })}
        />
        <div className="flex rounded-lg border bg-card p-0.5 text-sm">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" onClick={() => set({ filter: f.key === 'active' ? '' : f.key })}
              className={cn('rounded-md px-3 py-1.5', filter === f.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>
              {f.label}
            </button>
          ))}
        </div>
        {selected.size > 0 && (
          <div className="ml-auto flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{selected.size} selected</span>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Map())}>Clear</Button>
            <Button size="sm" onClick={() => setPrinting(true)}><Printer /> Print labels</Button>
          </div>
        )}
      </div>

      {list.isLoading ? <Loading /> : rows.length ? (
        <div className="overflow-x-auto surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox aria-label="Select all on this page" checked={allOnPage}
                    onCheckedChange={(v) => setSelected((prev) => { const n = new Map(prev); for (const r of rows) { if (v) n.set(r.id, r); else n.delete(r.id) } return n })} />
                </TableHead>
                <TableHead>Part</TableHead>
                <TableHead className="hidden md:table-cell">Code</TableHead>
                <TableHead className="hidden sm:table-cell">Shelf</TableHead>
                <TableHead className="text-right">On shelves</TableHead>
                <TableHead className="hidden text-right sm:table-cell">In store</TableHead>
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((i) => (
                <TableRow key={i.id} className={cn('cursor-pointer', !i.is_active && 'opacity-60')}>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox aria-label={`Select ${i.name}`} checked={selected.has(i.id)} onCheckedChange={() => toggle(i)} />
                  </TableCell>
                  <TableCell>
                    <Link to={`/shop/inventory/${i.id}`} className="flex items-center gap-3">
                      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                        {i.product?.image ? <img src={i.product.image} alt="" className="h-full w-full object-contain" /> : <Wrench className="size-4 text-muted-foreground" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block max-w-72 truncate font-medium">{i.name}</span>
                        <span className="block text-xs text-muted-foreground">{[i.brand, i.part_number].filter(Boolean).join(' · ') || '—'}</span>
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs md:table-cell">{i.code}{i.barcode && <span className="block text-muted-foreground">{i.barcode}</span>}</TableCell>
                  <TableCell className="hidden sm:table-cell">{i.location || '—'}</TableCell>
                  <TableCell className="text-right">
                    <span className={cn('tabular-nums font-semibold', i.quantity === 0 ? 'text-destructive' : i.is_low && 'text-amber-600')}>{i.quantity}</span>
                    {i.is_low && <span className="block text-[11px] text-muted-foreground">{i.quantity === 0 ? 'Out of stock' : 'Low'}{i.store_quantity > 0 && ' · move from store'}</span>}
                  </TableCell>
                  <TableCell className="hidden text-right text-sm sm:table-cell">{i.store_quantity > 0 ? i.store_packs : <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(i.selling_price)}
                    {i.wholesale_price !== null && <span className="block text-[11px] text-muted-foreground">Wholesale {money(i.wholesale_price)}</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : search || filter !== 'active' ? (
        <EmptyState title="No parts found" description={search ? `Nothing matches "${search}".` : 'Nothing here.'}
          action={search ? <Button render={<Link to={`/shop/inventory/new?name=${encodeURIComponent(search)}`} />}><Plus /> Add "{search}"</Button> : undefined} />
      ) : (
        <EmptyState title="No parts yet" description="Add your first part, scan a barcode, or import your stock from Excel."
          action={<div className="flex gap-2"><Button render={<Link to="/shop/inventory/new" />}><Plus /> Add part</Button>{owner && <Button variant="outline" render={<Link to="/shop/inventory/import" />}>Import from Excel</Button>}</div>} />
      )}
      {list.data && <Pager page={page} count={list.data.count} onPage={(p) => set({ page: String(p) })} />}
      {scan.dialog}
      {printing && <PrintLabelsDialog items={[...selected.values()]} onClose={() => setPrinting(false)} />}
    </>
  )
}
