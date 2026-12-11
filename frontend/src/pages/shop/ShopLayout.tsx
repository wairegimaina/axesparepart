import { Home } from 'lucide-react'
import { PortalLayout, type NavItem } from '@/components/layout/PortalLayout'
import { useShopApp } from '@/lib/installApp'
import { SHOP_SECTIONS } from './sections'


const items: NavItem[] = [
  { label: 'Home', to: '/shop', icon: Home, end: true },
  ...SHOP_SECTIONS.map((s) => ({ label: s.label, to: s.to, icon: s.icon, soon: true })),
]

export default function ShopLayout() {
  useShopApp()
  return (
    <PortalLayout
      items={items}
      base="/shop"
      label="My Shop"
      // Full admins for now; a "Shop staff" access level comes with phase 5.
      allow={(m) => m.role === 'admin' && m.admin_scope !== 'orders'}
      back={{ to: '/admin', label: '← Admin portal' }}
    />
  )
}
