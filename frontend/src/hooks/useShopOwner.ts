import { useMe } from '@/hooks/useAuth'
import { isShopOwner } from '@/pages/shop/sections'

/** True for the shop owner; false for shop staff (who don't see owner-only buttons). */
export const useShopOwner = () => isShopOwner(useMe().data)
