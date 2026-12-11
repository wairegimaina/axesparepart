import { Printer } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { printLabels, type LabelPart } from '@/lib/print'
import { useShopSettings } from '@/lib/shop'

const SIZE_TEXT: Record<string, string> = {
  roll: 'receipt roll', '40x30': '40 × 30 mm stickers', '50x30': '50 × 30 mm stickers', '50x25': '50 × 25 mm stickers', '60x40': '60 × 40 mm stickers',
}

/** Choose how many labels per part, then print on the label size set in Shop settings. */
export function PrintLabelsDialog({ items, onClose }: { items: (LabelPart & { id: number; quantity: number })[]; onClose: () => void }) {
  const settings = useShopSettings()
  const [copies, setCopies] = useState<Record<number, number>>(() => Object.fromEntries(items.map((i) => [i.id, 1])))
  const total = Object.values(copies).reduce((a, b) => a + b, 0)
  const s = settings.data
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Print labels</DialogTitle></DialogHeader>
        <div className="flex flex-wrap gap-2 text-sm">
          <Button variant="outline" size="sm" onClick={() => setCopies(Object.fromEntries(items.map((i) => [i.id, 1])))}>1 each</Button>
          <Button variant="outline" size="sm" onClick={() => setCopies(Object.fromEntries(items.map((i) => [i.id, Math.max(1, i.quantity)])))}>One per piece in stock</Button>
        </div>
        <ul className="divide-y rounded-lg border">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{i.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{i.scan_code}</p>
              </div>
              <Input type="number" min={0} max={500} className="w-20" aria-label={`Labels for ${i.name}`} value={copies[i.id] ?? 0}
                onChange={(e) => setCopies((c) => ({ ...c, [i.id]: Math.max(0, Math.min(500, Number(e.target.value) || 0)) }))} />
            </li>
          ))}
        </ul>
        {s && (
          <p className="text-xs text-muted-foreground">
            Printing on {SIZE_TEXT[s.label_size]}{s.label_size === 'roll' && ` (${s.receipt_width} mm)`}{s.label_show_price ? ', with price' : ', without price'}.{' '}
            <Link to="/shop/settings" className="text-primary underline" onClick={onClose}>Change</Link>
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!s || total === 0} onClick={() => {
            printLabels(items.filter((i) => copies[i.id] > 0).map((i) => ({ part: i, copies: copies[i.id] })), s!)
            onClose()
          }}>
            <Printer /> Print {total} label{total === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
