"""
Staff commission: the marketplace team member who handled an order earns a share of its parts
subtotal (delivery fees excluded) when the order completes.

- Who: `Order.handled_by`, set to whoever confirms the order; full admins can reassign it until it completes.
- Rate: `MarketplaceSettings.staff_commission_percent`, saved on each commission so later changes don't rewrite it.
- Refunds after completion take back the same share of the commission as the refund is of the order total.
- Balance owed = net commission earned - commission payouts.
"""

from decimal import ROUND_HALF_UP, Decimal

from django.db.models import Count, DecimalField, F, Sum
from django.db.models.functions import Coalesce

from apps.core.models import MarketplaceSettings

from .models import StaffCommission, StaffCommissionPayout

ZERO = Decimal("0")
CENT = Decimal("0.01")
MONEY = DecimalField(max_digits=14, decimal_places=2)
NET = F("amount") - F("reversed_amount")


def _round(v: Decimal) -> Decimal:
    return v.quantize(CENT, rounding=ROUND_HALF_UP)


def award(order, completed_by) -> StaffCommission | None:
    """Called when an order completes. Idempotent: an order earns commission once."""
    existing = StaffCommission.objects.filter(order=order).first()
    if existing:
        return existing
    rate = MarketplaceSettings.load().staff_commission_percent
    staff = order.handled_by or order.verified_by or completed_by
    if not rate or staff is None or not order.subtotal:
        return None
    return StaffCommission.objects.create(
        order=order, staff=staff, base_amount=order.subtotal, rate_percent=rate,
        amount=_round(order.subtotal * rate / 100), earned_at=order.completed_at,
    )


def reverse_for_refund(order, refund_amount: Decimal) -> Decimal:
    """A refund on a completed order takes back the same share of its commission. Returns what was taken back."""
    c = StaffCommission.objects.select_for_update().filter(order=order).first()
    if c is None or not order.total:
        return ZERO
    take = min(_round(c.amount * min(refund_amount / order.total, Decimal("1"))), c.net_amount)
    if take <= 0:
        return ZERO
    c.reversed_amount += take
    c.save(update_fields=["reversed_amount"])
    return take


def balances(staff_ids=None) -> dict:
    """All-time earned, paid and balance per staff member."""
    commissions, payouts = StaffCommission.objects.all(), StaffCommissionPayout.objects.all()
    if staff_ids is not None:
        commissions, payouts = commissions.filter(staff_id__in=staff_ids), payouts.filter(staff_id__in=staff_ids)
    earned = {r["staff_id"]: r["v"] for r in commissions.values("staff_id").annotate(v=Sum(NET, output_field=MONEY))}
    orders = {r["staff_id"]: r["n"] for r in commissions.values("staff_id").annotate(n=Count("id"))}
    paid = {r["staff_id"]: r["v"] for r in payouts.values("staff_id").annotate(v=Sum("amount"))}
    return {i: {"orders": orders.get(i, 0), "earned": earned.get(i, ZERO), "paid": paid.get(i, ZERO),
                "balance": earned.get(i, ZERO) - paid.get(i, ZERO)} for i in set(earned) | set(paid)}


def _total(qs, expr):
    return qs.aggregate(v=Coalesce(Sum(expr, output_field=MONEY), ZERO, output_field=MONEY))["v"]


def statement(staff, start, end) -> dict:
    """Commission earned and paid in the period, with opening, closing and current balances."""
    mine = StaffCommission.objects.filter(staff=staff)
    payouts = StaffCommissionPayout.objects.filter(staff=staff)
    lines = mine.filter(earned_at__gte=start, earned_at__lt=end).select_related("order").order_by("earned_at")
    paid = payouts.filter(paid_at__gte=start, paid_at__lt=end).order_by("paid_at")
    opening = _total(mine.filter(earned_at__lt=start), NET) - _total(payouts.filter(paid_at__lt=start), "amount")
    earned_in, paid_in = _total(lines, NET), _total(paid, "amount")
    return {
        "staff": {"id": staff.id, "name": staff.full_name or staff.email, "email": staff.email},
        "opening_balance": opening,
        "earned": earned_in,
        "paid": paid_in,
        "closing_balance": opening + earned_in - paid_in,
        "current_balance": balances([staff.id]).get(staff.id, {"balance": ZERO})["balance"],
        "earnings": [{"number": c.order.number, "earned_at": c.earned_at, "base_amount": c.base_amount,
                      "rate_percent": c.rate_percent, "amount": c.net_amount, "reversed_amount": c.reversed_amount}
                     for c in lines],
        "payouts": [{"id": p.id, "amount": p.amount, "method": p.get_method_display(), "reference": p.reference,
                     "note": p.note, "paid_at": p.paid_at} for p in paid],
    }
