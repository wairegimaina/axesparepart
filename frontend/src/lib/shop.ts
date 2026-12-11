import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'

export interface ShopSettings {
  name: string
  phone: string
  email: string
  address: string
  kra_pin: string
  receipt_width: 58 | 80
  label_size: 'roll' | '40x30' | '50x30' | '50x25' | '60x40'
  label_show_price: boolean
  default_reorder_level: number
  updated_at: string
}

export interface ShopItem {
  id: number
  code: string
  barcode: string
  scan_code: string
  name: string
  brand: string
  part_number: string
  category_id: number | null
  category_name: string
  product_id: number | null
  product: { id: number; name: string; slug: string; image: string | null } | null
  fits: string
  location: string
  cost_price: string
  selling_price: string
  quantity: number
  reorder_level: number
  is_low: boolean
  notes: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export type MovementReason = 'opening' | 'received' | 'sold' | 'returned' | 'damaged' | 'count' | 'correction'

export interface ShopMovement {
  id: number
  item: { id: number; name: string; code: string }
  change: number
  quantity_after: number
  reason: MovementReason
  reason_display: string
  note: string
  user_name: string
  created_at: string
}

export interface ShopSummary {
  parts: number
  units: number
  cost_value: string
  selling_value: string
  low: number
  out: number
}

export interface CountLine {
  id: number
  item: { id: number; name: string; code: string; barcode: string; brand: string; part_number: string; location: string }
  counted: number
  expected: number | null
  system_quantity: number
  difference: number
  updated_at: string
}

export interface StockCount {
  id: number
  name: string
  note: string
  status: 'open' | 'applied' | 'cancelled'
  status_display: string
  started_by_name: string
  created_at: string
  applied_at: string | null
  line_count?: number
  lines?: CountLine[]
}

export const useShopSettings = () =>
  useQuery({ queryKey: ['shop', 'settings'], queryFn: () => get<ShopSettings>('/shop/settings/'), staleTime: 5 * 60_000 })

/** Fetch a file from the API and save it with the given name. */
export async function downloadFile(path: string, filename: string) {
  const blob = await get<Blob>(path)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
