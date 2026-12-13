"""
Mechanic (fundi) loyalty points.

- A sale can name the mechanic who brought it. They earn one point for every `loyalty_spend_per_point`
  KES of the sale total (after discount), rounded down. The KES-per-point is kept on the sale.
- Returns take points back (worked out again on the new total); a cancelled sale earns nothing.
- Points are paid out in money: points x `loyalty_point_value`, at least `loyalty_min_redeem` points at a time.
- Balance = points on completed sales - points paid out (payouts not voided).
"""

from decimal import ROUND_DOWN, Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import DocumentCounter, MechanicPayout, PaymentMethod, ShopMechanic, ShopSale, ShopSettings

CENT = Decimal("0.01")


def points_for(total: Decimal, spend_per_point: Decimal | None) -> int:
    if not spend_per_point or spend_per_point <= 0 or total <= 0:
        return 0
    return int((total / spend_per_point).to_integral_value(rounding=ROUND_DOWN))


def award(sale: ShopSale, mechanic: ShopMechanic | None) -> None:
    """Set the mechanic and their points on a new sale (not saved here)."""
    if mechanic is None:
        return
    if not mechanic.is_active:
        raise ValidationError({"mechanic": f"{mechanic} is archived."})
    s = ShopSettings.load()
    sale.mechanic = mechanic
    if s.loyalty_enabled:
        sale.points_spend = s.loyalty_spend_per_point
        sale.mechanic_points = points_for(sale.total, sale.points_spend)


def recount(sale: ShopSale) -> None:
    """After a return lowers the total: the points follow it (not saved here)."""
    if sale.mechanic_id and sale.points_spend:
        sale.mechanic_points = points_for(sale.total, sale.points_spend)


@transaction.atomic
def pay_out(*, by, mechanic: ShopMechanic, points, method, reference="", note="") -> MechanicPayout:
    list(ShopMechanic.objects.select_for_update().filter(pk=mechanic.pk))
    try:
        points = int(points)
    except (TypeError, ValueError):
        raise ValidationError({"points": "Enter how many points to cash out."})
    s = ShopSettings.load()
    have = mechanic.points()
    if points <= 0:
        raise ValidationError({"points": "Enter how many points to cash out."})
    if points > have:
        raise ValidationError({"points": f"{mechanic} has only {have} points."})
    if points < s.loyalty_min_redeem:
        raise ValidationError({"points": f"At least {s.loyalty_min_redeem} points at a time."})
    if method not in PaymentMethod.values:
        raise ValidationError({"method": "Choose how you paid."})
    reference = (reference or "").strip()[:80]
    if method == "mpesa" and not reference:
        raise ValidationError({"reference": "Enter the M-Pesa code."})
    amount = (Decimal(points) * s.loyalty_point_value).quantize(CENT)
    return MechanicPayout.objects.create(
        number=DocumentCounter.next("LOY"), mechanic=mechanic, points=points, amount=amount, method=method,
        reference=reference, note=(note or "")[:255], paid_by=by,
    )


@transaction.atomic
def void_payout(payout: MechanicPayout, reason: str) -> MechanicPayout:
    payout = MechanicPayout.objects.select_for_update().get(pk=payout.pk)
    if payout.voided_at:
        raise ValidationError("Already voided.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why it's voided."})
    payout.voided_at = timezone.now()
    payout.void_reason = reason.strip()[:255]
    payout.save(update_fields=["voided_at", "void_reason"])
    return payout
