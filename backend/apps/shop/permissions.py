from rest_framework.permissions import SAFE_METHODS, BasePermission

from apps.core.permissions import strip_costs  # noqa: F401  (re-exported for views)


def is_owner(user) -> bool:
    """The shop owner: a full marketplace admin."""
    return bool(user and user.is_authenticated and user.is_active and user.role == "admin" and user.admin_scope == "full")


def is_shop_staff(user) -> bool:
    return bool(user and user.is_authenticated and user.is_active and user.role == "shop")


class IsShop(BasePermission):
    """
    My Shop: the owner can do everything; shop staff can do the day-to-day work.
    A view keeps staff out with `owner_only = True`, `owner_only_writes = True` (staff may read),
    or `owner_only_actions = {...}` (named actions, e.g. cancel, void, destroy).
    """

    message = "Shop access required."

    def has_permission(self, request, view):
        user = request.user
        if is_owner(user):
            return True
        if not is_shop_staff(user):
            return False
        action = getattr(view, "action", None)
        blocked = (
            getattr(view, "owner_only", False)
            or (getattr(view, "owner_only_writes", False) and request.method not in SAFE_METHODS)
            or (action is not None and action in getattr(view, "owner_only_actions", ()))
        )
        if blocked:
            self.message = "Only the owner can do this."
            return False
        return True


class IsShopOwner(IsShop):
    message = "Only the shop owner can see this."

    def has_permission(self, request, view):
        return is_owner(request.user)


PROFIT_KEYS = {"profit", "cost_total", "unit_cost", "margin", "cost_back"}


def hide_profit(data):
    """Shop staff don't see what the shop made on a sale."""
    if isinstance(data, dict):
        return {k: hide_profit(v) for k, v in data.items() if k not in PROFIT_KEYS}
    if isinstance(data, list):
        return [hide_profit(v) for v in data]
    return data


class HideProfitFromStaff:
    def finalize_response(self, request, response, *args, **kwargs):
        if is_shop_staff(getattr(request, "user", None)) and hasattr(response, "data"):
            response.data = hide_profit(response.data)
        return super().finalize_response(request, response, *args, **kwargs)
