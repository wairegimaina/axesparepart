"""Website sales agents: accounts, crediting orders, commission and payouts."""

import re
import secrets
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, DecimalField, F, Sum
from django.db.models.functions import Coalesce
from rest_framework.exceptions import ValidationError

from .models import Marketer, MarketerCommission, MarketerPayout

User = get_user_model()
ZERO = Decimal("0")
CENT = Decimal("0.01")
MONEY = DecimalField(max_digits=14, decimal_places=2)
NET = F("amount") - F("reversed_amount")
CODE_RE = re.compile(r"^[A-Z0-9]{3,20}$")


def _round(v: Decimal) -> Decimal:
    return v.quantize(CENT, rounding=ROUND_HALF_UP)


# --- accounts --------------------------------------------------------------------------------


def clean_code(code) -> str:
    code = re.sub(r"[\s-]", "", str(code or "")).upper()
    if not CODE_RE.match(code):
        raise ValidationError({"code": "Use 3–20 letters and numbers, no spaces."})
    return code


def new_code(name: str) -> str:
    """Easy to say on the phone: the first name in capitals plus three digits, e.g. JOHN482."""
    stem = re.sub(r"[^A-Z]", "", (name or "").split(" ")[0].upper())[:8] or "AXE"
    while True:
        code = f"{stem}{secrets.randbelow(900) + 100}"
        if not Marketer.objects.filter(code=code).exists():
            return code


def own_rate(v) -> Decimal | None:
    if v in (None, ""):
        return None
    try:
        d = Decimal(str(v))
    except InvalidOperation:
        raise ValidationError({"commission_rate": "Enter a number."})
    if d < 0 or d > 100:
        raise ValidationError({"commission_rate": "Between 0 and 100%."})
    return d


@transaction.atomic
def create_marketer(*, by, email, full_name, phone="", password, commission_rate=None, code="", notes="") -> Marketer:
    email = (email or "").strip().lower()
    if not email or "@" not in email:
        raise ValidationError({"email": "Enter the agent's email (they sign in with it)."})
    if not (full_name or "").strip():
        raise ValidationError({"full_name": "Enter the agent's name."})
    if User.objects.filter(email__iexact=email).exists():
        raise ValidationError({"email": "This email already has an account on the site. Use another one."})
    if len(password or "") < 8:
        raise ValidationError({"password": "At least 8 characters."})
    code = clean_code(code) if code else new_code(full_name)
    if Marketer.objects.filter(code=code).exists():
        raise ValidationError({"code": "Another agent has this code."})
    user = User.objects.create_user(email=email, password=password, full_name=full_name.strip()[:150],
                                    phone=(phone or "").strip()[:20], role=User.Role.MARKETER)
    return Marketer.objects.create(user=user, code=code, commission_rate=own_rate(commission_rate),
                                   notes=notes or "", created_by=by)


def by_code(code) -> Marketer | None:
    """An active agent by referral code, or None."""
    code = re.sub(r"[\s-]", "", str(code or "")).upper()
    if not code:
        return None
    return Marketer.objects.select_related("user").filter(code=code, is_active=True, user__is_active=True).first()


def credit_for(customer, ref="") -> Marketer | None:
    """Who an order placed now is credited to: the agent placing it, else the agent whose code came with it."""
    own = getattr(customer, "marketer", None) if customer.role == User.Role.MARKETER else None
    if own is not None:
        return own if own.is_active else None
    return by_code(ref)


# --- commission -------------------------------------------------------------------------------


def award(order) -> MarketerCommission | None:
    """Called when an order completes. Earns once per order."""
    if not order.marketer_id:
        return None
    existing = MarketerCommission.objects.filter(order=order).first()
    if existing:
        return existing
    m = order.marketer
    rate = m.rate
    if not rate or not order.subtotal:
        return None
    return MarketerCommission.objects.create(
        order=order, marketer=m, base_amount=order.subtotal, rate_percent=rate,
        amount=_round(order.subtotal * rate / 100), earned_at=order.completed_at,
    )


def reverse_for_refund(order, refund_amount: Decimal) -> Decimal:
    c = MarketerCommission.objects.select_for_update().filter(order=order).first()
    if c is None or not order.total:
        return ZERO
    take = min(_round(c.amount * min(refund_amount / order.total, Decimal("1"))), c.net_amount)
    if take <= 0:
        return ZERO
    c.reversed_amount += take
    c.save(update_fields=["reversed_amount"])
    return take


def balances(ids=None) -> dict:
    commissions, payouts = MarketerCommission.objects.all(), MarketerPayout.objects.all()
    if ids is not None:
        commissions, payouts = commissions.filter(marketer_id__in=ids), payouts.filter(marketer_id__in=ids)
    earned = {r["marketer_id"]: r["v"] for r in commissions.values("marketer_id").annotate(v=Sum(NET, output_field=MONEY))}
    paid = {r["marketer_id"]: r["v"] for r in payouts.values("marketer_id").annotate(v=Sum("amount"))}
    return {i: {"earned": earned.get(i, ZERO), "paid": paid.get(i, ZERO),
                "balance": earned.get(i, ZERO) - paid.get(i, ZERO)} for i in set(earned) | set(paid)}


def order_counts(ids=None) -> dict:
    from apps.orders.models import Order

    qs = Order.objects.filter(marketer__isnull=False).exclude(status=Order.Status.CANCELLED)
    if ids is not None:
        qs = qs.filter(marketer_id__in=ids)
    return {r["marketer_id"]: {"orders": r["n"], "sales": r["s"]}
            for r in qs.values("marketer_id").annotate(n=Count("id"), s=Sum("subtotal"))}


def _total(qs, expr):
    return qs.aggregate(v=Coalesce(Sum(expr, output_field=MONEY), ZERO, output_field=MONEY))["v"]


def statement(m: Marketer, start, end) -> dict:
    mine, payouts = m.commissions.all(), m.payouts.all()
    lines = mine.filter(earned_at__gte=start, earned_at__lt=end).select_related("order").order_by("earned_at")
    paid = payouts.filter(paid_at__gte=start, paid_at__lt=end).order_by("paid_at")
    opening = _total(mine.filter(earned_at__lt=start), NET) - _total(payouts.filter(paid_at__lt=start), "amount")
    earned_in, paid_in = _total(lines, NET), _total(paid, "amount")
    return {
        "opening_balance": opening,
        "earned": earned_in,
        "paid": paid_in,
        "closing_balance": opening + earned_in - paid_in,
        "current_balance": balances([m.id]).get(m.id, {"balance": ZERO})["balance"],
        "earnings": [{"number": c.order.number, "earned_at": c.earned_at, "base_amount": c.base_amount,
                      "rate_percent": c.rate_percent, "amount": c.net_amount, "reversed_amount": c.reversed_amount}
                     for c in lines],
        "payouts": [{"id": p.id, "amount": p.amount, "method": p.get_method_display(), "reference": p.reference,
                     "note": p.note, "paid_at": p.paid_at} for p in paid],
    }
