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
  vat_enabled: boolean
  vat_rate: string
  payment_details: string
  receipt_footer: string
  quote_valid_days: number
  /** Field agents earn this % of what they sell, unless they have their own. */
  agent_commission_percent: string
  loyalty_enabled: boolean
  /** KES of sale for one point. */
  loyalty_spend_per_point: string
  /** KES paid for one point. */
  loyalty_point_value: string
  loyalty_min_redeem: number
  updated_at: string
}

export interface ShopMechanic {
  id: number
  name: string
  phone: string
  garage: string
  notes: string
  is_active: boolean
  points: number
  points_value: string
  created_at: string
}

export interface MechanicPayout {
  id: number
  number: string
  points: number
  amount: string
  method: string
  method_display: string
  reference: string
  note: string
  paid_at: string
  paid_by_name: string
  voided_at: string | null
  void_reason: string
}

/** Points a sale of this total earns (same rounding as the server). */
export const pointsFor = (total: number, s?: Pick<ShopSettings, 'loyalty_enabled' | 'loyalty_spend_per_point'>) =>
  s?.loyalty_enabled && Number(s.loyalty_spend_per_point) > 0 ? Math.floor(total / Number(s.loyalty_spend_per_point) + 1e-9) : 0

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
  /** Price for wholesale customers; null = same as retail. */
  wholesale_price: string | null
  /** Pieces on the shop shelves (counter sales take from here). */
  quantity: number
  /** Pieces in the store (back room), still boxed. */
  store_quantity: number
  /** Pieces in one box; null = pieces only. */
  box_size: number | null
  /** Boxes in one carton; null = no cartons. */
  carton_size: number | null
  /** Shelf stock in words, e.g. "2 boxes, 3 pcs". */
  packs: string
  store_packs: string
  reorder_level: number
  is_low: boolean
  notes: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export type MovementReason = 'opening' | 'received' | 'sold' | 'returned' | 'damaged' | 'count' | 'correction' | 'cancelled' | 'unreceived' | 'moved'

export interface ShopMovement {
  id: number
  item: { id: number; name: string; code: string }
  place: 'shop' | 'store'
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

// ---------- selling ----------

export type PaymentMethod = 'cash' | 'mpesa' | 'bank' | 'cheque' | 'other'
export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' }, { value: 'mpesa', label: 'M-Pesa' }, { value: 'bank', label: 'Bank' },
  { value: 'cheque', label: 'Cheque' }, { value: 'other', label: 'Other' },
]

export type PayStatus = 'paid' | 'part_paid' | 'unpaid' | 'overdue' | 'cancelled'
export const PAY_STATUS: Record<PayStatus, { label: string; tone: string }> = {
  paid: { label: 'Paid', tone: 'bg-emerald-100 text-emerald-900' },
  part_paid: { label: 'Part paid', tone: 'bg-amber-100 text-amber-900' },
  unpaid: { label: 'Not paid', tone: 'bg-amber-100 text-amber-900' },
  overdue: { label: 'Overdue', tone: 'bg-red-100 text-red-900' },
  cancelled: { label: 'Cancelled', tone: 'bg-muted text-muted-foreground line-through' },
}

export interface ShopCustomer {
  id: number
  name: string
  business_name: string
  display_name: string
  phone: string
  email: string
  address: string
  kra_pin: string
  credit_limit: string
  payment_terms_days: number
  is_wholesale?: boolean
  notes: string
  is_active: boolean
  balance: string
  created_at: string
}

export interface DocLine { description: string; part_number: string; quantity: number; unit_price: string; line_total: string }

/** One shape for invoices, quotations and receipts (on screen, printed, and the WhatsApp link). */
export interface ShopDoc {
  kind: 'invoice' | 'quotation' | 'receipt' | 'order'
  expected_on?: string | null
  title: string
  number: string
  token: string
  date: string
  status: string
  status_display: string
  customer: { name: string; contact: string; phone: string; email: string; address: string; kra_pin: string } | null
  lines?: DocLine[]
  subtotal?: string
  discount?: string
  total?: string
  vat_rate?: string
  vat_amount?: string
  amount_paid?: string
  balance?: string
  due_date?: string | null
  valid_until?: string
  payments?: { number: string; date: string; method: string; reference: string; amount: string; tendered: string | null; change: string | null }[]
  amount?: string
  method?: string
  reference?: string
  tendered?: string | null
  change?: string | null
  applied_to?: { number: string; amount: string; balance: string; total?: string; lines?: { description: string; part_number: string; quantity: number; unit_price: string; line_total: string }[] }[]
  account_balance?: string | null
  note?: string
  notes?: string
  total_before_returns?: string
  returned?: string
  returns?: { number: string; date: string; value: string; refund: string | null; refund_method: string; items: string[] }[]
  served_by: string
  /** The mechanic (fundi) who brought the sale. */
  mechanic?: { name: string; phone: string; points: number } | null
  shop: { name: string; phone: string; email: string; address: string; kra_pin: string; payment_details: string; footer: string; receipt_width: 58 | 80 }
}

export interface SaleRow {
  id: number
  number: string
  sold_at: string
  customer_id: number | null
  customer_display: string
  customer_phone: string
  total: string
  amount_paid: string
  balance: string
  payment_status: PayStatus
  status: 'completed' | 'cancelled'
  due_date: string | null
  sold_by_name: string
}

export interface ReturnRow {
  id: number
  number: string
  returned_at: string
  value: string
  cost_back?: string
  refund_amount: string
  refund_method: string
  refund_reference: string
  reason: string
  returned_by_name: string
  lines: { description: string; quantity: number; restock: boolean; value: string }[]
  sale_id?: number
  sale_number?: string
  customer_display?: string
}

export interface SaleDetail extends SaleRow {
  subtotal: string
  discount: string
  cost_total: string
  profit: string
  notes: string
  token: string
  lines: { id: number; item_id: number | null; description: string; part_number: string; quantity: number; list_price: string; unit_price: string; unit_cost: string; line_total: string; returned_quantity: number }[]
  returned_total: string
  returns: ReturnRow[]
  agent_open: boolean
  receipts: { id: number; number: string; received_at: string; method: string; reference: string; amount: string; voided: boolean }[]
  document: ShopDoc
  quotation_number: string | null
  cancelled_at: string | null
  cancelled_by_name: string
  cancel_reason: string
  mechanic: { id: number; name: string; phone: string; points: number } | null
}

export interface ReceiptRow {
  id: number
  number: string
  received_at: string
  customer_id: number | null
  customer_display: string
  amount: string
  method: PaymentMethod
  method_display: string
  reference: string
  tendered: string | null
  note: string
  received_by_name: string
  voided_at: string | null
  void_reason: string
  applied_to: { sale_id: number; number: string; amount: string }[]
  token: string
  document?: ShopDoc
}

export interface QuoteRow {
  id: number
  number: string
  created_at: string
  customer_id: number | null
  customer_display: string
  customer_phone: string
  total: string
  status: 'open' | 'accepted' | 'declined' | 'converted'
  status_display: string
  valid_until: string
  is_expired: boolean
  sale_id: number | null
  sale_number: string | null
}

export interface QuoteDetail extends QuoteRow {
  customer_name: string
  subtotal: string
  discount: string
  notes: string
  token: string
  lines: { id: number; item_id: number | null; description: string; part_number: string; quantity: number; unit_price: string; line_total: string; in_stock: number | null; retail_price: string | null; wholesale_price: string | null; from_store: boolean; in_store: number | null; box_size: number | null; carton_size: number | null }[]
  wholesale: boolean
  document: ShopDoc
}

export const shareUrl = (token: string) => `${window.location.origin}/d/${token}`

/** Kenyan numbers to WhatsApp's format: 0712… / +254712… → 254712… */
export function waNumber(phone: string) {
  const digits = phone.replace(/\D/g, '')
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`
  if (digits.length === 9 && /^[17]/.test(digits)) return `254${digits}`
  return digits
}

export function whatsappLink(phone: string, text: string) {
  const n = waNumber(phone)
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`
}

// ---------- buying ----------

export interface ShopSupplier {
  id: number
  name: string
  contact_person: string
  phone: string
  email: string
  address: string
  kra_pin: string
  payment_terms_days: number
  notes: string
  is_active: boolean
  balance: string
  created_at: string
}

export interface PurchaseRow {
  id: number
  number: string
  supplier_id: number
  supplier_name: string
  supplier_ref: string
  status: 'completed' | 'cancelled'
  received_on: string
  total: string
  amount_paid: string
  balance: string
  payment_status: PayStatus
  due_date: string | null
  item_count: number
}

export interface PurchaseDetail extends PurchaseRow {
  notes: string
  lines: { id: number; item_id: number; code: string; name: string; brand: string; part_number: string; location: string; scan_code: string; quantity: number; unit_cost: string; line_total: string; selling_price: string; in_stock: number; returned_quantity: number }[]
  payments: { id: number; number: string; amount: string; method: string; reference: string; paid_at: string; voided: boolean }[]
  returned_total: string
  returns: { id: number; number: string; returned_at: string; value: string; refund_amount: string; refund_method: string; refund_reference: string; reason: string; returned_by_name: string; lines: { name: string; quantity: number; value: string }[] }[]
  order_id: number | null
  order_number: string | null
  received_by_name: string
  created_at: string
  cancelled_at: string | null
  cancelled_by_name: string
  cancel_reason: string
}

export interface OrderRow {
  id: number
  number: string
  supplier_id: number
  supplier_name: string
  status: 'open' | 'received' | 'cancelled'
  status_display: string
  part_received: boolean
  expected_on: string | null
  total: string
  created_at: string
}

export interface OrderDetail extends OrderRow {
  notes: string
  lines: { id: number; item_id: number | null; description: string; part_number: string; quantity: number; unit_cost: string; line_total: string; received: number; barcode: string; selling_price: string | null; box_size: number | null; carton_size: number | null }[]
  deliveries: { id: number; number: string; received_on: string; total: string; status: string }[]
  document: ShopDoc
  created_by_name: string
  supplier_phone: string
  token: string
}

export interface SupplierPaymentRow {
  id: number
  number: string
  supplier_id: number
  supplier_name: string
  amount: string
  method: PaymentMethod
  method_display: string
  reference: string
  note: string
  paid_at: string
  paid_by_name: string
  voided_at: string | null
  void_reason: string
  applied_to: { purchase_id: number; number: string; amount: string }[]
}

// ---------- field agents ----------

export interface ShopAgent {
  id: number
  full_name: string
  email: string
  phone: string
  /** What they earn now: their own %, or the one in the main Settings. */
  commission_rate: string
  /** Their own %, or null to follow the main Settings. */
  own_commission_rate: string | null
  can_discount: boolean
  max_discount_percent: string
  notes: string
  is_active: boolean
  open_load: null | { id: number; number: string; status: 'out' | 'submitted'; issued_at: string }
  today_sales: { count: number; total: string }
  commission_owed: string
  flagged_loads: number
  created_at: string
}

export type LoadStatus = 'out' | 'submitted' | 'closed' | 'cancelled'

export interface LoadRow {
  id: number
  number: string
  agent_id: number
  agent_name: string
  status: LoadStatus
  status_display: string
  issued_at: string
  submitted_at: string | null
  closed_at: string | null
  sales_total: string
  cash_short: string
  stock_short_value: string
  commission: string
  flagged: boolean
  pieces: number
}

export interface LoadDetail extends LoadRow {
  notes: string
  agent_cash: string | null
  agent_note: string
  cash_expected: string
  cash_received: string
  commission_rate: string
  check_note: string
  lines: { item_id: number; code: string; name: string; part_number: string; unit_price: string; quantity_out: number; sold: number; left: number; agent_returned: number | null; quantity_returned: number; quantity_short: number }[]
  sales: { id: number; number: string; sold_at: string; customer: string; total: string; discount: string; status: string; method: string }[]
  money: Record<string, string>
  issued_by_name: string
  closed_by_name: string
}
