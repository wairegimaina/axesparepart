"""
Buying: suppliers, deliveries (purchases) and paying suppliers.

Rules
- Receiving a delivery adds the parts to stock straight away and is also the supplier's bill.
  Whatever isn't paid on the spot is what the shop owes them (due after their payment terms).
- A part's cost becomes the average of the stock on hand and the new delivery, so the profit
  on each sale stays honest when buying prices change.
- A payment to a supplier clears one delivery, or their oldest unpaid ones first. A wrong one
  can be voided (with a reason).
- A delivery can be cancelled (entered by mistake) only before it's paid and while its parts
  are still in stock. The parts come back off stock.
"""

from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import F, Sum
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.exceptions import ValidationError

from . import services
from .models import (
    DocumentCounter, ShopItem, ShopPurchase, ShopPurchaseLine, ShopStockMovement, ShopSupplier, ShopSupplierPayment,
    ShopSupplierPaymentAllocation,
)
from .sales import CENT, ZERO, _money

R = ShopStockMovement.Reason


@dataclass
class InLine:
    item: ShopItem | None
    new: dict | None  # a part not in the shop yet: {name, brand, part_number, barcode, selling_price}
    quantity: int
    unit_cost: Decimal
    selling_price: Decimal | None  # set a new shop price while receiving

    @property
    def total(self) -> Decimal:
        return (self.unit_cost * self.quantity).quantize(CENT)


def parse_in_lines(raw: list[dict]) -> list[InLine]:
    if not raw:
        raise ValidationError({"lines": "Add the parts that came in."})
    items = {i.id: i for i in ShopItem.objects.filter(id__in=[r.get("item_id") for r in raw if r.get("item_id")])}
    out = []
    for n, r in enumerate(raw, start=1):
        try:
            qty = int(r.get("quantity", 0))
        except (TypeError, ValueError):
            raise ValidationError({"lines": f"Line {n}: quantity must be a whole number."})
        if qty < 1:
            raise ValidationError({"lines": f"Line {n}: quantity must be at least 1."})
        try:
            cost = Decimal(str(r.get("unit_cost") if r.get("unit_cost") not in (None, "") else "x")).quantize(CENT)
        except Exception:
            raise ValidationError({"lines": f"Line {n}: enter the buying price."})
        if cost < 0:
            raise ValidationError({"lines": f"Line {n}: price can't be negative."})
        sell = None
        if r.get("selling_price") not in (None, ""):
            try:
                sell = Decimal(str(r["selling_price"])).quantize(CENT)
            except Exception:
                raise ValidationError({"lines": f"Line {n}: selling price must be a number."})
            if sell < 0:
                raise ValidationError({"lines": f"Line {n}: selling price can't be negative."})
        item, new = None, None
        if r.get("item_id"):
            item = items.get(int(r["item_id"]))
            if item is None:
                raise ValidationError({"lines": f"Line {n}: that part no longer exists."})
        else:
            new = {k: (r.get(k) or "").strip() for k in ("name", "brand", "part_number", "barcode")}
            if not new["name"]:
                raise ValidationError({"lines": f"Line {n}: name the new part."})
            if new["barcode"] and ShopItem.objects.filter(barcode=new["barcode"]).exists():
                raise ValidationError({"lines": f"Line {n}: barcode {new['barcode']} is already on another part."})
        out.append(InLine(item, new, qty, cost, sell))
    return out


def supplier_balance(supplier: ShopSupplier) -> Decimal:
    agg = supplier.purchases.filter(status=ShopPurchase.Status.COMPLETED).aggregate(t=Sum("total"), p=Sum("amount_paid"))
    return (agg["t"] or ZERO) - (agg["p"] or ZERO)


@transaction.atomic
def receive_stock(*, user, supplier: ShopSupplier, lines: list[InLine], supplier_ref="", received_on=None,
                  notes="", payment: dict | None = None) -> ShopPurchase:
    if not supplier.is_active:
        raise ValidationError({"supplier": "This supplier is archived."})
    day = parse_date(str(received_on)) if received_on else timezone.localdate()
    if day is None:
        raise ValidationError({"received_on": "Enter a valid date."})
    if day > timezone.localdate():
        raise ValidationError({"received_on": "Can't be in the future."})
    ref = (supplier_ref or "").strip()[:60]
    if ref and ShopPurchase.objects.filter(supplier=supplier, supplier_ref__iexact=ref, status=ShopPurchase.Status.COMPLETED).exists():
        raise ValidationError({"supplier_ref": f"Their invoice {ref} is already entered."})
    total = sum((ln.total for ln in lines), ZERO)
    paid = _money((payment or {}).get("amount"), "amount") if payment else ZERO
    if paid > total:
        raise ValidationError({"amount": "Payment is more than the delivery total."})
    purchase = ShopPurchase.objects.create(
        number=DocumentCounter.next("GRN"), supplier=supplier, supplier_ref=ref, received_on=day, total=total,
        due_date=(day + timedelta(days=supplier.payment_terms_days)) if paid < total else None,
        notes=(notes or "")[:500], received_by=user,
    )
    for ln in lines:
        if ln.item is None:
            ln.item = ShopItem.objects.create(
                name=ln.new["name"][:200], brand=ln.new["brand"][:100], part_number=ln.new["part_number"][:80],
                barcode=ln.new["barcode"][:64], cost_price=ln.unit_cost, selling_price=ln.selling_price or ZERO,
                created_by=user,
            )
    # Lock parts in id order, then average the cost in and add the stock.
    got = defaultdict(lambda: [0, ZERO])
    for ln in lines:
        got[ln.item.id][0] += ln.quantity
        got[ln.item.id][1] += ln.total
    locked = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in=got).order_by("id")}
    for ln in lines:
        ShopPurchaseLine.objects.create(purchase=purchase, item=locked[ln.item.id], quantity=ln.quantity,
                                        unit_cost=ln.unit_cost, line_total=ln.total)
    for item_id, (qty, value) in got.items():
        item = locked[item_id]
        on_hand = max(item.quantity, 0)
        item.cost_price = ((item.cost_price * on_hand + value) / (on_hand + qty)).quantize(CENT)
        fields = ["cost_price", "updated_at"]
        new_price = next((ln.selling_price for ln in reversed(lines) if ln.item.id == item_id and ln.selling_price is not None), None)
        if new_price is not None:
            item.selling_price = new_price
            fields.append("selling_price")
        item.save(update_fields=fields)
        services.adjust(item, qty, R.RECEIVED, user, f"{purchase.number} {supplier.name}"[:255])
    if paid > 0:
        pay_supplier(user=user, supplier=supplier, amount=paid, method=payment.get("method", "cash"),
                     reference=payment.get("reference", ""), purchase=purchase)
        purchase.refresh_from_db()
    return purchase


def _recompute_paid(purchase_ids):
    for p in ShopPurchase.objects.filter(id__in=purchase_ids):
        s = ShopSupplierPaymentAllocation.objects.filter(purchase=p, payment__voided_at__isnull=True).aggregate(s=Sum("amount"))["s"]
        p.amount_paid = s or ZERO
        p.save(update_fields=["amount_paid", "updated_at"])


@transaction.atomic
def pay_supplier(*, user, supplier: ShopSupplier, amount, method, reference="", note="",
                 purchase: ShopPurchase | None = None, paid_at=None) -> ShopSupplierPayment:
    amount = _money(amount, "amount")
    if amount <= 0:
        raise ValidationError({"amount": "Enter the amount paid."})
    if method not in dict(ShopSupplierPayment._meta.get_field("method").choices):
        raise ValidationError({"method": "Choose how you paid."})
    if method == "mpesa" and not (reference or "").strip():
        raise ValidationError({"reference": "Enter the M-Pesa code."})
    list(ShopSupplier.objects.select_for_update().filter(pk=supplier.pk))
    open_ = ShopPurchase.objects.select_for_update().filter(
        supplier=supplier, status=ShopPurchase.Status.COMPLETED, amount_paid__lt=F("total"))
    if purchase is not None:
        open_ = open_.filter(pk=purchase.pk)
    targets = list(open_.order_by("received_on", "id"))
    owed = sum((p.total - p.amount_paid for p in targets), ZERO)
    if amount > owed:
        raise ValidationError({"amount": f"Only KES {owed:,.2f} is owed." if owed else "Nothing is owed."})
    payment = ShopSupplierPayment.objects.create(
        number=DocumentCounter.next("PAY"), supplier=supplier, amount=amount, method=method,
        reference=(reference or "").strip()[:80], note=(note or "")[:255], paid_by=user, paid_at=paid_at or timezone.now(),
    )
    left = amount
    for p in targets:
        if left <= 0:
            break
        part = min(left, p.total - p.amount_paid)
        ShopSupplierPaymentAllocation.objects.create(payment=payment, purchase=p, amount=part)
        left -= part
    _recompute_paid([p.id for p in targets])
    return payment


@transaction.atomic
def void_supplier_payment(payment: ShopSupplierPayment, user, reason: str) -> ShopSupplierPayment:
    payment = ShopSupplierPayment.objects.select_for_update().get(pk=payment.pk)
    if payment.voided_at:
        raise ValidationError("Already voided.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why (e.g. wrong amount, entered twice)."})
    payment.voided_at = timezone.now()
    payment.voided_by = user
    payment.void_reason = reason.strip()[:255]
    payment.save(update_fields=["voided_at", "voided_by", "void_reason"])
    _recompute_paid(payment.allocations.values_list("purchase_id", flat=True))
    return payment


@transaction.atomic
def cancel_purchase(purchase: ShopPurchase, user, reason: str) -> ShopPurchase:
    purchase = ShopPurchase.objects.select_for_update().get(pk=purchase.pk)
    if purchase.status == ShopPurchase.Status.CANCELLED:
        raise ValidationError("Already cancelled.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why it's cancelled."})
    if purchase.amount_paid > 0:
        raise ValidationError("This delivery has payments. Void them first.")
    back = defaultdict(int)
    for ln in purchase.lines.all():
        back[ln.item_id] += ln.quantity
    items = list(ShopItem.objects.select_for_update().filter(id__in=back).order_by("id"))
    short = [f"{i.name}: {i.quantity} left of {back[i.id]}" for i in items if i.quantity < back[i.id]]
    if short:
        raise ValidationError("Some of these parts are already sold, so the delivery can't be taken off stock. " + "; ".join(short))
    for item in items:
        services.adjust(item, -back[item.id], R.UNRECEIVED, user, purchase.number)
    purchase.status = ShopPurchase.Status.CANCELLED
    purchase.cancelled_at = timezone.now()
    purchase.cancelled_by = user
    purchase.cancel_reason = reason.strip()[:255]
    purchase.save(update_fields=["status", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
    return purchase
