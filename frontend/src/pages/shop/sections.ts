import type { Me } from '@/lib/types'
import { BarChart3, Bike, Building2, Calculator, ClipboardList, FileText, Package, Receipt, ScanBarcode, Truck, Users, Wallet, Warehouse, Wrench } from 'lucide-react'

/** Build phases already live. Sections from later phases show "Soon". */
export const LIVE_PHASE = 5

/** The parts of My Shop, in menu order. `phase` is the build phase that brings each one; `ownerOnly` hides it from shop staff. */
export const SHOP_SECTIONS = [
  { label: 'Counter sale', to: '/shop/sale', icon: ScanBarcode, phase: 2, description: 'Scan or search parts, take payment and print the receipt for walk-in customers.' },
  { label: 'Inventory', to: '/shop/inventory', icon: Package, phase: 1, description: 'Your shop parts: stock, prices, shelf locations, barcodes, stock counts and low-stock alerts.' },
  { label: 'Store', to: '/shop/store', icon: Warehouse, phase: 1, description: 'Bulk stock in cartons and boxes. Move it onto the shop shelves, or sell whole boxes.' },
  { label: 'Quotations', to: '/shop/quotes', icon: ClipboardList, phase: 2, description: 'Price quotes for customers that turn into invoices with one click.' },
  { label: 'Sales & invoices', to: '/shop/invoices', icon: FileText, phase: 2, description: 'Numbered invoices with part payments, returns and refunds, and sending by WhatsApp.' },
  { label: 'Receipts', to: '/shop/receipts', icon: Receipt, phase: 2, description: 'A receipt for every payment, printed on A4 or the thermal printer.' },
  { label: 'Customers', to: '/shop/customers', icon: Users, phase: 2, description: 'Mechanics, garages and regulars, with credit limits, statements and who owes what.' },
  { label: 'Mechanics', to: '/shop/mechanics', icon: Wrench, phase: 2, description: 'Fundis who bring customers: loyalty points on every sale they bring, paid out in cash or M-Pesa.' },
  { label: 'Stock received', to: '/shop/purchases', icon: Truck, phase: 3, description: 'Deliveries from suppliers: scan them in, set buying and selling prices, print labels.' },
  { label: 'Suppliers', to: '/shop/suppliers', icon: Building2, phase: 3, ownerOnly: true, description: 'Who you buy from, what you owe each one, and paying them.' },
  { label: 'Field agents', to: '/shop/agents', icon: Bike, phase: 4, description: 'Agents selling outside: stock for the day, sales from their phone, check-in, shortages and commission.' },
  { label: 'End of day', to: '/shop/cashup', icon: Calculator, phase: 5, description: 'Count the cash in the till against what it should be, and check M-Pesa.' },
  { label: 'Expenses', to: '/shop/expenses', icon: Wallet, phase: 5, description: 'Rent, wages, transport and other running costs, for net profit.' },
  { label: 'Reports', to: '/shop/reports', icon: BarChart3, phase: 5, ownerOnly: true, description: 'Profit, money in, what is owed both ways, stock value, and how each part, agent and staff member is doing.' },
] as { label: string; to: string; icon: typeof Package; phase: number; ownerOnly?: boolean; description: string }[]


/** The shop owner (a full admin). Shop staff see less. */
export const isShopOwner = (me: Me | null | undefined) => me?.role === 'admin' && me.admin_scope === 'full'
export const sectionsFor = (me: Me | null | undefined) => SHOP_SECTIONS.filter((s) => !s.ownerOnly || isShopOwner(me))
