"""
End of day at the counter (cash-up).

Expected cash in the till =
    opening (what was left in the till at the last cash-up)
  + cash taken at the counter (receipts, not counting agents' own sales)
  + cash agents handed in at check-in
  - cash paid out: refunds, expenses, suppliers, agent commission, mechanic loyalty payouts
Staff count the cash and enter it; the difference (counted - expected) is over (+) or short (-).
Cash taken out to the bank or by the owner is entered too, so tomorrow starts from what's left.
M-Pesa received is shown so it can be checked against the M-Pesa statement.
"""

from datetime import date
from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import (
    AgentLoad, AgentPayout, CashUp, MechanicPayout, ShopExpense, ShopReceipt, ShopReturn, ShopSupplierPayment, ShopSupplierReturn,
)
from .reports import bounds

ZERO = Decimal("0")
CENT = Decimal("0.01")


def _sum(qs, field) -> Decimal:
    return (qs.aggregate(s=Sum(field))["s"] or ZERO).quantize(CENT)


def opening_for(day: date) -> Decimal:
    last = CashUp.objects.filter(day__lt=day).order_by("-day").first()
    return (last.left_in_till if last else ZERO).quantize(CENT)


def figures(day: date) -> dict:
    t0, t1 = bounds(day, day)
    receipts = ShopReceipt.objects.filter(voided_at__isnull=True, received_at__range=(t0, t1))
    counter = receipts.exclude(allocations__sale__load__isnull=False)
    returns = ShopReturn.objects.filter(returned_at__range=(t0, t1), refund_amount__gt=0)
    b = {
        "cash_sales": _sum(counter.filter(method="cash"), "amount"),
        "agent_cash": _sum(AgentLoad.objects.filter(status=AgentLoad.Status.CLOSED, closed_at__range=(t0, t1)), "cash_received"),
        "supplier_refunds": _sum(ShopSupplierReturn.objects.filter(returned_at__range=(t0, t1), refund_method="cash"), "refund_amount"),
        "refunds": _sum(returns.filter(refund_method="cash"), "refund_amount"),
        "expenses": _sum(ShopExpense.objects.filter(spent_on=day, method="cash"), "amount"),
        "suppliers": _sum(ShopSupplierPayment.objects.filter(voided_at__isnull=True, paid_at__range=(t0, t1), method="cash"), "amount"),
        "commission": _sum(AgentPayout.objects.filter(voided_at__isnull=True, paid_at__range=(t0, t1), method="cash"), "amount"),
        "loyalty": _sum(MechanicPayout.objects.filter(voided_at__isnull=True, paid_at__range=(t0, t1), method="cash"), "amount"),
        "mpesa_in": _sum(receipts.filter(method="mpesa"), "amount"),
        "mpesa_refunds": _sum(returns.filter(refund_method="mpesa"), "refund_amount"),
        "bank_in": _sum(receipts.filter(method__in=["bank", "cheque"]), "amount"),
    }
    cash_in = b["cash_sales"] + b["agent_cash"] + b["supplier_refunds"]
    cash_out = b["refunds"] + b["expenses"] + b["suppliers"] + b["commission"] + b["loyalty"]
    opening = opening_for(day)
    return {
        "day": day.isoformat(), "opening": opening, "cash_in": cash_in, "cash_out": cash_out,
        "expected": opening + cash_in - cash_out, "mpesa_expected": b["mpesa_in"] - b["mpesa_refunds"], "breakdown": b,
    }


def _money(v, field) -> Decimal:
    try:
        d = Decimal(str(v if v not in (None, "") else "x")).quantize(CENT)
    except Exception:
        raise ValidationError({field: "Enter an amount."})
    if d < 0:
        raise ValidationError({field: "Can't be negative."})
    return d


@transaction.atomic
def close_day(*, user, day: date, counted, taken_out=0, mpesa_checked=False, note="") -> CashUp:
    if day > timezone.localdate():
        raise ValidationError({"day": "That day hasn't happened yet."})
    list(CashUp.objects.select_for_update().filter(day__gte=day))
    if CashUp.objects.filter(day=day).exists():
        raise ValidationError({"day": "This day is already cashed up."})
    if CashUp.objects.filter(day__gt=day).exists():
        raise ValidationError({"day": "A later day is already cashed up. Cash-ups go in order."})
    counted = _money(counted, "counted")
    taken_out = _money(taken_out or 0, "taken_out")
    if taken_out > counted:
        raise ValidationError({"taken_out": "You can't take out more than was counted."})
    f = figures(day)
    return CashUp.objects.create(
        day=day, opening=f["opening"], cash_in=f["cash_in"], cash_out=f["cash_out"], expected=f["expected"],
        counted=counted, difference=counted - f["expected"], taken_out=taken_out, mpesa_expected=f["mpesa_expected"],
        mpesa_checked=bool(mpesa_checked), breakdown={k: str(v) for k, v in f["breakdown"].items()},
        note=(note or "").strip()[:500], closed_by=user,
    )


@transaction.atomic
def reopen(cashup: CashUp) -> None:
    """Undo the latest cash-up (e.g. miscounted) so it can be done again."""
    latest = CashUp.objects.select_for_update().order_by("-day").first()
    if latest is None or latest.pk != cashup.pk:
        raise ValidationError("Only the latest cash-up can be reopened.")
    cashup.delete()
