import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export interface PackSizes { box_size: number | null; carton_size: number | null }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Pieces in words, by pack: "3 cartons, 4 boxes, 2 pcs". Same wording as the server. */
export function packText(pieces: number, p: PackSizes): string {
  const box = p.box_size
  if (!box || pieces <= 0) return plural(pieces, 'pc', 'pcs')
  const out: string[] = []
  let rest = pieces
  if (p.carton_size) {
    const per = box * p.carton_size
    const cartons = Math.floor(rest / per)
    rest -= cartons * per
    if (cartons) out.push(plural(cartons, 'carton', 'cartons'))
  }
  const boxes = Math.floor(rest / box)
  rest -= boxes * box
  if (boxes) out.push(plural(boxes, 'box', 'boxes'))
  if (rest) out.push(plural(rest, 'pc', 'pcs'))
  return out.join(', ')
}

/** "1 carton = 10 boxes · 1 box = 12 pcs" */
export function packRule(p: PackSizes): string {
  if (!p.box_size) return 'Sold as pieces'
  return [p.carton_size && `1 carton = ${p.carton_size} boxes`, `1 box = ${p.box_size} pcs`].filter(Boolean).join(' · ')
}

const split = (pieces: number, p: PackSizes) => {
  const box = p.box_size || 0
  const per = box && p.carton_size ? box * p.carton_size : 0
  const cartons = per ? Math.floor(pieces / per) : 0
  let rest = pieces - cartons * per
  const boxes = box ? Math.floor(rest / box) : 0
  rest -= boxes * box
  return { cartons, boxes, pieces: rest }
}

/**
 * How many, typed as cartons + boxes + pieces for boxed parts (or just pieces). `value` and `onChange` are in pieces.
 */
export function PackQtyInput({ sizes, value, onChange, max, className, id }: {
  sizes: PackSizes; value: number; onChange: (pieces: number) => void; max?: number; className?: string; id?: string
}) {
  // Keep what was typed in each box, so "1 carton" doesn't turn into "10 boxes" while typing.
  const [parts, setParts] = useState(() => split(value, sizes))
  const [last, setLast] = useState(value)
  if (value !== last) {
    // Changed from outside (e.g. a reset or "+1 box"): show it split into packs.
    setLast(value)
    setParts(split(value, sizes))
  }
  const total = (q: typeof parts) => q.cartons * (sizes.box_size || 0) * (sizes.carton_size || 0) + q.boxes * (sizes.box_size || 0) + q.pieces
  const set = (k: keyof typeof parts, raw: string) => {
    const q = { ...parts, [k]: Math.max(0, Math.floor(Number(raw) || 0)) }
    // A new line starts as 1 piece: typing cartons or boxes replaces that, so it isn't "10 cartons + 1 piece".
    if (k !== 'pieces' && parts.cartons === 0 && parts.boxes === 0 && parts.pieces === 1 && q[k] > 0) q.pieces = 0
    const t = total(q)
    setParts(q)
    setLast(t)
    onChange(t)
  }
  const field = (k: keyof typeof parts, label: string) => (
    <label className="grid gap-0.5 text-xs text-muted-foreground">
      {label}
      <Input id={k === 'pieces' ? id : undefined} type="number" inputMode="numeric" min={0} className="w-20 bg-background text-right text-foreground"
        value={parts[k] || ''} placeholder="0" onChange={(e) => set(k, e.target.value)} />
    </label>
  )
  const over = max !== undefined && value > max
  return (
    <div className={cn('grid gap-1', className)}>
      <div className="flex flex-wrap items-end gap-2">
        {sizes.box_size && sizes.carton_size ? field('cartons', 'Cartons') : null}
        {sizes.box_size ? field('boxes', 'Boxes') : null}
        {field('pieces', sizes.box_size ? 'Loose pieces' : 'Pieces')}
      </div>
      {sizes.box_size ? <p className={cn('w-fit rounded-md px-2 py-1 text-sm font-semibold', over ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary')}>= {value.toLocaleString()} pieces{over && ` · only ${max} there`}</p>
        : over && <p className="text-xs text-destructive">Only {max} there</p>}
    </div>
  )
}
