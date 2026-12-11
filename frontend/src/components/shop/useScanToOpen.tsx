import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ApiError, get, qs } from '@/lib/api'
import type { ShopItem } from '@/lib/shop'

/** Look a scanned code up; open the part, or offer to add it. */
export function useScanToOpen() {
  const navigate = useNavigate()
  const [unknown, setUnknown] = useState<string | null>(null)
  const open = async (code: string) => {
    try {
      const item = await get<ShopItem>(`/shop/items/lookup/${qs({ code })}`)
      navigate(`/shop/inventory/${item.id}`)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnknown(code)
      else throw e
    }
  }
  const dialog = (
    <Dialog open={!!unknown} onOpenChange={(o) => !o && setUnknown(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New barcode</DialogTitle></DialogHeader>
        <p className="text-sm">No part has the code <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{unknown}</span> yet.</p>
        <DialogFooter>
          <Button variant="outline" onClick={() => { navigate(`/shop/inventory?search=${encodeURIComponent(unknown ?? '')}`); setUnknown(null) }}>Search for it</Button>
          <Button onClick={() => { navigate(`/shop/inventory/new?barcode=${encodeURIComponent(unknown ?? '')}`); setUnknown(null) }}><Plus /> Add as new part</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { open, dialog }
}
