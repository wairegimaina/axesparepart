import { lazy, Suspense } from 'react'
import { createBrowserRouter, Navigate, Outlet, RouterProvider, ScrollRestoration, useSearchParams } from 'react-router-dom'
import { AuthDialog } from '@/components/AuthDialog'
import { Loading } from '@/components/common'
import { PublicLayout } from '@/components/layout/PublicLayout'
import { homeFor, useMe } from '@/hooks/useAuth'
import { ForgotPassword, Login, NotFound, Register, ResetPassword } from '@/pages/public/Auth'
import Home from '@/pages/public/Home'
import ProductDetail from '@/pages/public/ProductDetail'
import Products from '@/pages/public/Products'
import Brands from '@/pages/public/Brands'
import ComingSoon from '@/pages/shared/ComingSoon'
import Cart from '@/pages/public/Cart'
import Checkout from '@/pages/public/Checkout'
import Help from '@/pages/public/Help'
import { LIVE_PHASE, SHOP_SECTIONS } from '@/pages/shop/sections'

// Portals load on demand so shoppers don't download them.
const SupplierLayout = lazy(() => import('@/pages/supplier/SupplierLayout'))
const SupplierDashboard = lazy(() => import('@/pages/supplier/Dashboard'))
const SupplierProfile = lazy(() => import('@/pages/supplier/Profile'))
const SupplierProducts = lazy(() => import('@/pages/supplier/Products'))
const SupplierProductForm = lazy(() => import('@/pages/supplier/ProductForm'))
const SupplierImport = lazy(() => import('@/pages/supplier/Import'))
const SupplierInventory = lazy(() => import('@/pages/supplier/Inventory'))
const SupplierTeam = lazy(() => import('@/pages/supplier/Team'))
const SupplierAnalytics = lazy(() => import('@/pages/supplier/Analytics'))
const AdminLayout = lazy(() => import('@/pages/admin/AdminLayout'))
const AdminDashboard = lazy(() => import('@/pages/admin/Dashboard'))
const AdminSuppliers = lazy(() => import('@/pages/admin/Suppliers'))
const AdminSupplierDetail = lazy(() => import('@/pages/admin/SupplierDetail'))
const AdminListings = lazy(() => import('@/pages/admin/Listings'))
const AdminListingReview = lazy(() => import('@/pages/admin/ListingReview'))
const AdminCatalogue = lazy(() => import('@/pages/admin/Catalogue'))
const AdminSettings = lazy(() => import('@/pages/admin/Settings'))
const AdminTeam = lazy(() => import('@/pages/admin/Team'))
const AdminAudit = lazy(() => import('@/pages/admin/Audit'))
const AccountLayout = lazy(() => import('@/pages/account/AccountLayout'))
const AccountOrders = lazy(() => import('@/pages/account/Orders'))
const AccountOrderDetail = lazy(() => import('@/pages/account/OrderDetail'))
const AccountAddresses = lazy(() => import('@/pages/account/Addresses'))
const AccountAgentSales = lazy(() => import('@/pages/account/AgentSales'))
const AdminFieldAgents = lazy(() => import('@/pages/admin/FieldAgents').then((m) => ({ default: m.FieldAgentList })))
const AdminFieldAgentDetail = lazy(() => import('@/pages/admin/FieldAgents').then((m) => ({ default: m.FieldAgentDetail })))
const SupplierOrders = lazy(() => import('@/pages/supplier/Orders'))
const SupplierOrderDetail = lazy(() => import('@/pages/supplier/OrderDetail'))
const AdminOrders = lazy(() => import('@/pages/admin/Orders'))
const AdminOrderDetail = lazy(() => import('@/pages/admin/OrderDetail'))
const AdminDeliveries = lazy(() => import('@/pages/admin/Deliveries'))
const AdminPayments = lazy(() => import('@/pages/admin/Payments'))
const AdminReports = lazy(() => import('@/pages/admin/Reports'))
const AdminSupplierStatement = lazy(() => import('@/pages/admin/Payouts'))
const AdminMyCommission = lazy(() => import('@/pages/admin/Commission'))
const AdminCommissionStatement = lazy(() => import('@/pages/admin/Commission').then((m) => ({ default: m.AdminCommissionStatement })))
const SupplierStatement = lazy(() => import('@/pages/supplier/Statement'))
const AdminCustomers = lazy(() => import('@/pages/admin/Customers').then((m) => ({ default: m.AdminCustomers })))
const AdminCustomerDetail = lazy(() => import('@/pages/admin/Customers').then((m) => ({ default: m.AdminCustomerDetail })))
const Notifications = lazy(() => import('@/pages/shared/Notifications'))
const SupportList = lazy(() => import('@/pages/shared/Support').then((m) => ({ default: m.SupportList })))
const SupportNew = lazy(() => import('@/pages/shared/Support').then((m) => ({ default: m.SupportNew })))
const SupportDetail = lazy(() => import('@/pages/shared/Support').then((m) => ({ default: m.SupportDetail })))
const AdminSupportList = lazy(() => import('@/pages/admin/Support').then((m) => ({ default: m.AdminSupportList })))
const AdminSupportDetail = lazy(() => import('@/pages/admin/Support').then((m) => ({ default: m.AdminSupportDetail })))
const Account = lazy(() => import('@/pages/shared/Account'))
const ShopLayout = lazy(() => import('@/pages/shop/ShopLayout'))
const ShopHome = lazy(() => import('@/pages/shop/ShopHome'))
const ShopInventory = lazy(() => import('@/pages/shop/Inventory'))
const ShopItemPage = lazy(() => import('@/pages/shop/ItemPage'))
const ShopStore = lazy(() => import('@/pages/shop/Store'))
const ShopMechanicList = lazy(() => import('@/pages/shop/Mechanics').then((m) => ({ default: m.MechanicList })))
const ShopMechanicDetail = lazy(() => import('@/pages/shop/Mechanics').then((m) => ({ default: m.MechanicDetail })))
const ShopImportExport = lazy(() => import('@/pages/shop/ImportExport'))
const ShopCountList = lazy(() => import('@/pages/shop/Counts').then((m) => ({ default: m.CountList })))
const ShopCountDetail = lazy(() => import('@/pages/shop/Counts').then((m) => ({ default: m.CountDetail })))
const ShopSettingsPage = lazy(() => import('@/pages/shop/ShopSettings'))
const ShopSale = lazy(() => import('@/pages/shop/Sale'))
const ShopInvoiceList = lazy(() => import('@/pages/shop/Invoices').then((m) => ({ default: m.InvoiceList })))
const ShopInvoiceDetail = lazy(() => import('@/pages/shop/Invoices').then((m) => ({ default: m.InvoiceDetail })))
const ShopReceiptList = lazy(() => import('@/pages/shop/Receipts').then((m) => ({ default: m.ReceiptList })))
const ShopReceiptDetail = lazy(() => import('@/pages/shop/Receipts').then((m) => ({ default: m.ReceiptDetail })))
const ShopQuoteList = lazy(() => import('@/pages/shop/Quotes').then((m) => ({ default: m.QuoteList })))
const ShopQuoteEditor = lazy(() => import('@/pages/shop/Quotes').then((m) => ({ default: m.QuoteEditor })))
const ShopQuoteDetail = lazy(() => import('@/pages/shop/Quotes').then((m) => ({ default: m.QuoteDetail })))
const ShopCustomerList = lazy(() => import('@/pages/shop/Customers').then((m) => ({ default: m.CustomerList })))
const ShopCustomerDetail = lazy(() => import('@/pages/shop/Customers').then((m) => ({ default: m.CustomerDetail })))
const ShopPurchaseList = lazy(() => import('@/pages/shop/Purchases').then((m) => ({ default: m.PurchaseList })))
const ShopReceiveStock = lazy(() => import('@/pages/shop/Purchases').then((m) => ({ default: m.ReceiveStock })))
const ShopPurchaseDetail = lazy(() => import('@/pages/shop/Purchases').then((m) => ({ default: m.PurchaseDetail })))
const ShopSupplierList = lazy(() => import('@/pages/shop/Suppliers').then((m) => ({ default: m.SupplierList })))
const ShopSupplierDetail = lazy(() => import('@/pages/shop/Suppliers').then((m) => ({ default: m.SupplierDetail })))
const ShopAgentBoard = lazy(() => import('@/pages/shop/Agents').then((m) => ({ default: m.AgentBoard })))
const ShopAgentDetail = lazy(() => import('@/pages/shop/Agents').then((m) => ({ default: m.AgentDetail })))
const ShopLoadList = lazy(() => import('@/pages/shop/Loads').then((m) => ({ default: m.LoadList })))
const ShopNewLoad = lazy(() => import('@/pages/shop/Loads').then((m) => ({ default: m.NewLoad })))
const ShopLoadDetail = lazy(() => import('@/pages/shop/Loads').then((m) => ({ default: m.LoadDetail })))
const ShopReports = lazy(() => import('@/pages/shop/Reports'))
const ShopExpenses = lazy(() => import('@/pages/shop/Expenses'))
const ShopStaff = lazy(() => import('@/pages/shop/Staff'))
const ShopReturns = lazy(() => import('@/pages/shop/Returns'))
const ShopCashUp = lazy(() => import('@/pages/shop/CashUp'))
const ShopOrderList = lazy(() => import('@/pages/shop/Orders').then((m) => ({ default: m.OrderList })))
const ShopOrderForm = lazy(() => import('@/pages/shop/Orders').then((m) => ({ default: m.OrderForm })))
const ShopOrderPage = lazy(() => import('@/pages/shop/Orders').then((m) => ({ default: m.OrderPage })))
const AgentApp = lazy(() => import('@/pages/agent/AgentApp'))
const SharedDoc = lazy(() => import('@/pages/public/SharedDoc'))
const SharedStatement = lazy(() => import('@/pages/public/SharedStatement'))

/** /account: field agents start on their sales page, customers on their orders. */
function AccountHome() {
  const { data: me } = useMe()
  return <Navigate to={me?.role === 'marketer' ? '/account/agent' : '/account/orders'} replace />
}

function Root() {
  return (
    <Suspense fallback={<Loading />}>
      <ScrollRestoration />
      <Outlet />
      <AuthDialog />
    </Suspense>
  )
}

function GuestOnly({ children }: { children: React.ReactNode }) {
  const { data: me, isLoading } = useMe()
  const [params] = useSearchParams()
  if (isLoading) return <Loading />
  if (me) {
    // Signing in flips this guard; honour ?next= so "Sign in to check out" lands on checkout.
    const next = params.get('next')
    const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : null
    return <Navigate to={safeNext ?? homeFor(me)} replace />
  }
  return children
}

const router = createBrowserRouter([
  {
    element: <Root />,
    children: [
      {
        element: <PublicLayout />,
        children: [
          { path: '/', element: <Home /> },
          { path: '/products', element: <Products /> },
          { path: '/products/:slug', element: <ProductDetail /> },
          { path: '/brands', element: <Brands /> },
          { path: '/suppliers/*', element: <Navigate to="/brands" replace /> },
          { path: '/login', element: <GuestOnly><Login /></GuestOnly> },
          { path: '/register', element: <GuestOnly><Register /></GuestOnly> },
          { path: '/forgot-password', element: <ForgotPassword /> },
          { path: '/reset-password', element: <ResetPassword /> },
          { path: '/cart', element: <Cart /> },
          { path: '/checkout', element: <Checkout /> },
          { path: '/help', element: <Help /> },
          {
            path: '/account',
            element: <AccountLayout />,
            children: [
              { index: true, element: <AccountHome /> },
              { path: 'orders', element: <AccountOrders /> },
              { path: 'orders/:number', element: <AccountOrderDetail /> },
              { path: 'addresses', element: <AccountAddresses /> },
              { path: 'agent', element: <AccountAgentSales /> },
              { path: 'support', element: <SupportList base="/account/support" /> },
              { path: 'support/new', element: <SupportNew base="/account/support" /> },
              { path: 'support/:number', element: <SupportDetail base="/account/support" orderBase="/account/orders" /> },
              { path: 'notifications', element: <Notifications /> },
              { path: 'settings', element: <Account /> },
            ],
          },
          { path: '*', element: <NotFound /> },
        ],
      },
      {
        path: '/supplier',
        element: <SupplierLayout />,
        children: [
          { index: true, element: <SupplierDashboard /> },
          { path: 'profile', element: <SupplierProfile /> },
          { path: 'products', element: <SupplierProducts /> },
          { path: 'products/new', element: <SupplierProductForm /> },
          { path: 'products/import', element: <SupplierImport /> },
          { path: 'products/:id', element: <SupplierProductForm /> },
          { path: 'inventory', element: <SupplierInventory /> },
          { path: 'orders', element: <SupplierOrders /> },
          { path: 'orders/:number', element: <SupplierOrderDetail /> },
          { path: 'analytics', element: <SupplierAnalytics /> },
          { path: 'statement', element: <SupplierStatement /> },
          { path: 'reviews', element: <ComingSoon title="Reviews" description="Customer ratings of your products and service, after their orders are delivered." /> },
          { path: 'team', element: <SupplierTeam /> },
          { path: 'support', element: <SupportList base="/supplier/support" /> },
          { path: 'support/new', element: <SupportNew base="/supplier/support" /> },
          { path: 'support/:number', element: <SupportDetail base="/supplier/support" orderBase="/supplier/orders" /> },
          { path: 'notifications', element: <Notifications /> },
          { path: 'account', element: <Account /> },
        ],
      },
      { path: '/d/:token', element: <SharedDoc /> },
      { path: '/s/:token', element: <SharedStatement /> },
      { path: '/agent/*', element: <AgentApp /> },
      {
        path: '/shop',
        element: <ShopLayout />,
        children: [
          { index: true, element: <ShopHome /> },
          { path: 'inventory', element: <ShopInventory /> },
          { path: 'inventory/new', element: <ShopItemPage /> },
          { path: 'inventory/import', element: <ShopImportExport /> },
          { path: 'inventory/:id', element: <ShopItemPage /> },
          { path: 'store', element: <ShopStore /> },
          { path: 'mechanics', element: <ShopMechanicList /> },
          { path: 'mechanics/:id', element: <ShopMechanicDetail /> },
          { path: 'counts', element: <ShopCountList /> },
          { path: 'counts/:id', element: <ShopCountDetail /> },
          { path: 'settings', element: <ShopSettingsPage /> },
          { path: 'sale', element: <ShopSale /> },
          { path: 'invoices', element: <ShopInvoiceList /> },
          { path: 'invoices/:id', element: <ShopInvoiceDetail /> },
          { path: 'receipts', element: <ShopReceiptList /> },
          { path: 'receipts/:id', element: <ShopReceiptDetail /> },
          { path: 'quotes', element: <ShopQuoteList /> },
          { path: 'quotes/new', element: <ShopQuoteEditor /> },
          { path: 'quotes/:id', element: <ShopQuoteDetail /> },
          { path: 'quotes/:id/edit', element: <ShopQuoteEditor /> },
          { path: 'customers', element: <ShopCustomerList /> },
          { path: 'customers/:id', element: <ShopCustomerDetail /> },
          { path: 'purchases', element: <ShopPurchaseList /> },
          { path: 'purchases/new', element: <ShopReceiveStock /> },
          { path: 'purchases/:id', element: <ShopPurchaseDetail /> },
          { path: 'suppliers', element: <ShopSupplierList /> },
          { path: 'suppliers/:id', element: <ShopSupplierDetail /> },
          { path: 'agents', element: <ShopAgentBoard /> },
          { path: 'agents/:id', element: <ShopAgentDetail /> },
          { path: 'loads', element: <ShopLoadList /> },
          { path: 'loads/new', element: <ShopNewLoad /> },
          { path: 'loads/:id', element: <ShopLoadDetail /> },
          { path: 'reports', element: <ShopReports /> },
          { path: 'expenses', element: <ShopExpenses /> },
          { path: 'staff', element: <ShopStaff /> },
          { path: 'returns', element: <ShopReturns /> },
          { path: 'cashup', element: <ShopCashUp /> },
          { path: 'orders', element: <ShopOrderList /> },
          { path: 'orders/new', element: <ShopOrderForm /> },
          { path: 'orders/:id', element: <ShopOrderPage /> },
          { path: 'orders/:id/edit', element: <ShopOrderForm /> },
          ...SHOP_SECTIONS.filter((s) => s.phase > LIVE_PHASE)
            .map((s) => ({ path: s.to.slice('/shop/'.length), element: <ComingSoon title={s.label} description={s.description} /> })),
          { path: 'notifications', element: <Notifications /> },
          { path: 'account', element: <Account /> },
        ],
      },
      {
        path: '/admin',
        element: <AdminLayout />,
        children: [
          { index: true, element: <AdminDashboard /> },
          { path: 'orders', element: <AdminOrders /> },
          { path: 'orders/:number', element: <AdminOrderDetail /> },
          { path: 'deliveries', element: <AdminDeliveries /> },
          { path: 'payments', element: <AdminPayments /> },
          { path: 'payouts/:id', element: <AdminSupplierStatement /> },
          { path: 'commission', element: <AdminMyCommission /> },
          { path: 'commissions/:id', element: <AdminCommissionStatement /> },
          { path: 'reports', element: <AdminReports /> },
          { path: 'support', element: <AdminSupportList /> },
          { path: 'support/:number', element: <AdminSupportDetail /> },
          { path: 'customers', element: <AdminCustomers /> },
          { path: 'customers/:id', element: <AdminCustomerDetail /> },
          { path: 'agents', element: <AdminFieldAgents /> },
          { path: 'agents/:id', element: <AdminFieldAgentDetail /> },
          { path: 'suppliers', element: <AdminSuppliers /> },
          { path: 'suppliers/:id', element: <AdminSupplierDetail /> },
          { path: 'listings', element: <AdminListings /> },
          { path: 'listings/:id', element: <AdminListingReview /> },
          { path: 'catalogue', element: <AdminCatalogue /> },
          { path: 'settings', element: <AdminSettings /> },
          { path: 'team', element: <AdminTeam /> },
          { path: 'audit', element: <AdminAudit /> },
          { path: 'notifications', element: <Notifications /> },
          { path: 'account', element: <Account /> },
        ],
      },
    ],
  },
])

export default function App() {
  return <RouterProvider router={router} />
}
