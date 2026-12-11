import { Home, Settings, UserCog } from 'lucide-react'
import { PortalLayout, type NavItem } from '@/components/layout/PortalLayout'
import { useShopApp } from '@/lib/installApp'
import { useMe } from '@/hooks/useAuth'
import { isShopOwner, LIVE_PHASE, sectionsFor } from './sections'

function navFor(owner: boolean, sections: ReturnType<typeof sectionsFor>): NavItem[] {
  return [
    { label: 'Home', to: '/shop', icon: Home, end: true },
    ...sections.map((s) => ({
      label: s.label, to: s.to, icon: s.icon, soon: s.phase > LIVE_PHASE,
      children: s.to === '/shop/inventory' ? [
        { label: 'All parts', to: '/shop/inventory' },
        { label: 'Low stock', to: '/shop/inventory?filter=low' },
        { label: 'Stock counts', to: '/shop/counts' },
        ...(owner ? [{ label: 'Import / export', to: '/shop/inventory/import' }] : []),
      ] : s.to === '/shop/purchases' ? [
        { label: 'Deliveries', to: '/shop/purchases' },
        { label: 'Purchase orders', to: '/shop/orders' },
      ] : s.to === '/shop/invoices' ? [
        { label: 'All sales', to: '/shop/invoices' },
        { label: 'Returns', to: '/shop/returns' },
      ] : undefined,
    })),
    ...(owner ? [
      { label: 'Shop staff', to: '/shop/staff', icon: UserCog },
      { label: 'Shop settings', to: '/shop/settings', icon: Settings },
    ] : []),
  ]
}

export default function ShopLayout() {
  useShopApp()
  const { data: me } = useMe()
  const owner = isShopOwner(me)
  return (
    <PortalLayout
      items={navFor(owner, sectionsFor(me))}
      base="/shop"
      label="My Shop"
      // The owner (full admin) and shop staff. Orders staff work in the admin portal only.
      allow={(m) => (m.role === 'admin' && m.admin_scope !== 'orders') || m.role === 'shop'}
      back={owner ? { to: '/admin', label: '← Admin portal' } : undefined}
    />
  )
}
