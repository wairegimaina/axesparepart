import { BarChart3, Bike, Building2, ClipboardList, FileText, Package, Receipt, ScanBarcode, Truck, Users } from 'lucide-react'

/** Build phases already live. Sections from later phases show "Soon". */
export const LIVE_PHASE = 4

/** The parts of My Shop, in menu order. `phase` is the build phase that brings each one. */
export const SHOP_SECTIONS = [
  { label: 'Counter sale', to: '/shop/sale', icon: ScanBarcode, phase: 2, description: 'Scan or search parts, take payment and print the receipt for walk-in customers.' },
  { label: 'Inventory', to: '/shop/inventory', icon: Package, phase: 1, description: 'Your shop parts: stock, prices, shelf locations, barcodes, stock counts and low-stock alerts.' },
  { label: 'Quotations', to: '/shop/quotes', icon: ClipboardList, phase: 2, description: 'Price quotes for customers that turn into invoices with one click.' },
  { label: 'Sales & invoices', to: '/shop/invoices', icon: FileText, phase: 2, description: 'Numbered invoices with part payments, VAT, due dates, and sending by email or WhatsApp.' },
  { label: 'Receipts', to: '/shop/receipts', icon: Receipt, phase: 2, description: 'A receipt for every payment, printed on A4 or the thermal printer.' },
  { label: 'Customers', to: '/shop/customers', icon: Users, phase: 2, description: 'Mechanics, garages and regulars, with credit limits, statements and who owes what.' },
  { label: 'Stock received', to: '/shop/purchases', icon: Truck, phase: 3, description: 'Deliveries from suppliers: scan them in, set buying and selling prices, print labels.' },
  { label: 'Suppliers', to: '/shop/suppliers', icon: Building2, phase: 3, description: 'Who you buy from, what you owe each one, and paying them.' },
  { label: 'Field agents', to: '/shop/agents', icon: Bike, phase: 4, description: 'Agents selling outside: stock for the day, sales from their phone, check-in, shortages and commission.' },
  { label: 'Reports', to: '/shop/reports', icon: BarChart3, phase: 5, description: 'Daily takings, sales and profit, best sellers, slow stock and stock value.' },
] as const
