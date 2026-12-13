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
- Parts can be sent back to the supplier from a delivery (faulty, wrong part). Their value comes
  off that bill. If we had already paid more than the new total, the supplier pays it back, or it
  becomes credit on our other unpaid bills with them.
- A purchase order is what we asked for. A delivery can be received against it, line by line;
  the order is marked received once everything has come.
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
    DocumentCounter, ShopItem, ShopPurchase, ShopPurchaseLine, ShopPurchaseOrder, ShopPurchaseOrderLine, ShopStockMovement,
    ShopSupplier, ShopSupplierPayment, ShopSupplierPaymentAllocation, ShopSupplierReturn, ShopSupplierReturnLine,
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
    order_line_id: int | None = None
    to_store: bool = False  # into the store (boxes), not onto the shop shelves
    box_size: int | None = None  # set the part's pack sizes while receiving
    carton_size: int | None = None

    @property
    def place(self) -> str:
        return services.STORE if self.to_store else services.SHOP

    @property
    def total(self) -> Decimal:
        return (self.unit_cost * self.quantity).quantize(CENT)


def _pack(v, field, n) -> int | None:
    if v in (None, ""):
        return None
    try:
        size = int(v)
    except (TypeError, ValueError):
        raise ValidationError({"lines": f"Line {n}: {field} must be a whole number."})
    if size < 1:
        raise ValidationError({"lines": f"Line {n}: {field} must be at least 1."})
    return size


def parse_in_lines(raw: list[dict], to_store=False) -> list[InLine]:
    """to_store: where the delivery goes unless a line says otherwise (line "to_store")."""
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
        box, carton = _pack(r.get("box_size"), "pieces per box", n), _pack(r.get("carton_size"), "boxes per carton", n)
        if carton and not (box or (item and item.box_size)):
            raise ValidationError({"lines": f"Line {n}: say how many pieces are in a box first."})
        out.append(InLine(item, new, qty, cost, sell, int(r["order_line_id"]) if r.get("order_line_id") else None,
                          bool(r.get("to_store", to_store)), box, carton))
    return out


def supplier_balance(supplier: ShopSupplier) -> Decimal:
    agg = supplier.purchases.filter(status=ShopPurchase.Status.COMPLETED).aggregate(t=Sum("total"), p=Sum("amount_paid"))
    return (agg["t"] or ZERO) - (agg["p"] or ZERO)


@transaction.atomic
def receive_stock(*, user, supplier: ShopSupplier, lines: list[InLine], supplier_ref="", received_on=None,
                  notes="", payment: dict | None = None, order: ShopPurchaseOrder | None = None) -> ShopPurchase:
    if order is not None:
        order = ShopPurchaseOrder.objects.select_for_update().get(pk=order.pk)
        if order.supplier_id != supplier.id:
            raise ValidationError({"order": "That order is for another supplier."})
        if order.status != ShopPurchaseOrder.Status.OPEN:
            raise ValidationError({"order": f"Order {order.number} is {order.get_status_display().lower()}."})
        ok = set(order.lines.values_list("id", flat=True))
        if any(ln.order_line_id and ln.order_line_id not in ok for ln in lines):
            raise ValidationError({"lines": "A line doesn't belong to that order."})
    else:
        for ln in lines:
            ln.order_line_id = None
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
        notes=(notes or "")[:500], received_by=user, order=order,
    )
    for ln in lines:
        if ln.item is None:
            ln.item = ShopItem.objects.create(
                name=ln.new["name"][:200], brand=ln.new["brand"][:100], part_number=ln.new["part_number"][:80],
                barcode=ln.new["barcode"][:64], cost_price=ln.unit_cost, selling_price=ln.selling_price or ZERO,
                box_size=ln.box_size, carton_size=ln.carton_size if ln.box_size else None, created_by=user,
            )
    # Lock parts in id order, then average the cost in and add the stock.
    got = defaultdict(lambda: [0, ZERO])
    places = defaultdict(int)
    for ln in lines:
        got[ln.item.id][0] += ln.quantity
        got[ln.item.id][1] += ln.total
        places[(ln.item.id, ln.place)] += ln.quantity
    locked = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in=got).order_by("id")}
    for ln in lines:
        ShopPurchaseLine.objects.create(purchase=purchase, item=locked[ln.item.id], quantity=ln.quantity,
                                        unit_cost=ln.unit_cost, line_total=ln.total, order_line_id=ln.order_line_id,
                                        to_store=ln.to_store)
    note = f"{purchase.number} {supplier.name}"[:255]
    for item_id, (qty, value) in got.items():
        item = locked[item_id]
        on_hand = max(item.quantity, 0) + max(item.store_quantity, 0)  # store and shelves share one average cost
        item.cost_price = ((item.cost_price * on_hand + value) / (on_hand + qty)).quantize(CENT)
        fields = ["cost_price", "updated_at"]
        new_price = next((ln.selling_price for ln in reversed(lines) if ln.item.id == item_id and ln.selling_price is not None), None)
        if new_price is not None:
            item.selling_price = new_price
            fields.append("selling_price")
        box = next((ln.box_size for ln in reversed(lines) if ln.item.id == item_id and ln.box_size), None)
        carton = next((ln.carton_size for ln in reversed(lines) if ln.item.id == item_id and ln.carton_size), None)
        if box and box != item.box_size:
            item.box_size = box
            fields.append("box_size")
        if carton and carton != item.carton_size:
            item.carton_size = carton
            fields.append("carton_size")
        item.save(update_fields=fields)
    for (item_id, place), qty in sorted(places.items()):
        services.adjust(locked[item_id], qty, R.RECEIVED, user, note, place=place)
    if paid > 0:
        pay_supplier(user=user, supplier=supplier, amount=paid, method=payment.get("method", "cash"),
                     reference=payment.get("reference", ""), purchase=purchase)
        purchase.refresh_from_db()
    if order is not None:
        update_order_status(order)
    return purchase


def received_per_order_line(order: ShopPurchaseOrder) -> dict[int, int]:
    return dict(ShopPurchaseLine.objects.filter(order_line__order=order, purchase__status=ShopPurchase.Status.COMPLETED)
                .values_list("order_line").annotate(q=Sum("quantity")))


def update_order_status(order: ShopPurchaseOrder):
    got = received_per_order_line(order)
    done = all(got.get(ln.id, 0) >= ln.quantity for ln in order.lines.all())
    want = ShopPurchaseOrder.Status.RECEIVED if done else ShopPurchaseOrder.Status.OPEN
    if order.status != ShopPurchaseOrder.Status.CANCELLED and order.status != want:
        order.status = want
        order.save(update_fields=["status", "updated_at"])


def _recompute_paid(purchase_ids):
    for p in ShopPurchase.objects.filter(id__in=purchase_ids):
        s = ShopSupplierPaymentAllocation.objects.filter(purchase=p, payment__voided_at__isnull=True).aggregate(s=Sum("amount"))["s"]
        back = p.returns.aggregate(s=Sum("refund_amount"))["s"]
        p.amount_paid = (s or ZERO) - (back or ZERO)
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
    if hasattr(payment, "from_return"):
        raise ValidationError(f"This is credit from returning parts ({payment.from_return.number}), so it can't be voided.")
    if ShopSupplierReturn.objects.filter(purchase__allocations__payment=payment, refund_amount__gt=0).exists():
        raise ValidationError("Part of this payment came back on a return, so it can't be voided.")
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
    if purchase.returns.exists():
        raise ValidationError("Parts from this delivery were sent back already, so it can't be cancelled.")
    back = defaultdict(int)
    for ln in purchase.lines.all():
        back[(ln.item_id, services.STORE if ln.to_store else services.SHOP)] += ln.quantity
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in={k[0] for k in back}).order_by("id")}
    short = [f"{items[i].name}: {getattr(items[i], services.FIELD[pl])} left {'in the store' if pl == services.STORE else 'on the shelves'} of {q}"
             for (i, pl), q in back.items() if getattr(items[i], services.FIELD[pl]) < q]
    if short:
        raise ValidationError("Some of these parts are already sold or moved, so the delivery can't be taken off stock. " + "; ".join(short))
    for (item_id, place), qty in sorted(back.items()):
        services.adjust(items[item_id], -qty, R.UNRECEIVED, user, purchase.number, place=place)
    purchase.status = ShopPurchase.Status.CANCELLED
    purchase.cancelled_at = timezone.now()
    purchase.cancelled_by = user
    purchase.cancel_reason = reason.strip()[:255]
    purchase.save(update_fields=["status", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
    if purchase.order_id:
        update_order_status(purchase.order)
    return purchase


@transaction.atomic
def return_to_supplier(*, purchase: ShopPurchase, user, lines: list[dict], reason: str, refund: dict | None = None) -> ShopSupplierReturn:
    """lines: [{purchase_line_id, quantity}]. refund: {method, reference}; method "credit" puts it on other bills."""
    purchase = ShopPurchase.objects.select_for_update().get(pk=purchase.pk)
    if purchase.status != ShopPurchase.Status.COMPLETED:
        raise ValidationError("This delivery was cancelled.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why it's going back (e.g. faulty, wrong part)."})
    plines = {ln.id: ln for ln in ShopPurchaseLine.objects.select_for_update().filter(purchase=purchase).select_related("item")}
    picked = []
    for n, r in enumerate(lines or [], start=1):
        ln = plines.get(int(r.get("purchase_line_id") or 0))
        if ln is None:
            raise ValidationError({"lines": f"Line {n}: that part isn't on this delivery."})
        try:
            qty = int(r.get("quantity") or 0)
        except (TypeError, ValueError):
            raise ValidationError({"lines": f"{ln.item.name}: quantity must be a whole number."})
        if qty <= 0:
            continue
        left = ln.quantity - ln.returned_quantity
        if qty > left:
            raise ValidationError({"lines": f"{ln.item.name}: only {left} can still go back."})
        picked.append((ln, qty))
    if not picked:
        raise ValidationError({"lines": "Choose what is going back."})
    if len({ln.id for ln, _ in picked}) != len(picked):
        raise ValidationError({"lines": "Each part once, please."})
    want = {ln.id: q for ln, q in picked}
    everything_back = all(ln.returned_quantity + want.get(ln.id, 0) == ln.quantity for ln in plines.values())
    values = [(ln.unit_cost * q).quantize(CENT) for ln, q in picked]
    value = purchase.total if everything_back else min(sum(values, ZERO), purchase.total)
    if everything_back and values:
        values[-1] += value - sum(values, ZERO)
    new_total = purchase.total - value
    refund_amount = max(purchase.amount_paid - new_total, ZERO)
    method, reference = "", ""
    if refund_amount > 0:
        refund = refund or {}
        method = refund.get("method") or "cash"
        reference = (refund.get("reference") or "").strip()[:80]
        if method not in ShopSupplierReturn.Settle.values:
            raise ValidationError({"method": "Choose how the supplier settles it."})
        if method == "mpesa" and not reference:
            raise ValidationError({"reference": "Enter the M-Pesa code of the money they sent."})
        if method == "credit":
            other = ShopPurchase.objects.filter(supplier=purchase.supplier, status=ShopPurchase.Status.COMPLETED,
                                                amount_paid__lt=F("total")).exclude(pk=purchase.pk)
            room = sum((p.total - p.amount_paid for p in other), ZERO)
            if room < refund_amount:
                raise ValidationError({"method": f"We only owe them KES {room:,.2f} on other bills, so KES {refund_amount:,.2f} "
                                                 "can't all be credit. Ask for a refund instead."})

    # Take the parts off stock. The average cost of what's left takes out what these cost.
    by_item = defaultdict(lambda: [0, ZERO])
    by_place = defaultdict(int)
    for (ln, q), v in zip(picked, values):
        by_item[ln.item_id][0] += q
        by_item[ln.item_id][1] += ln.unit_cost * q
        by_place[(ln.item_id, services.STORE if ln.to_store else services.SHOP)] += q
    ret = ShopSupplierReturn.objects.create(
        number=DocumentCounter.next("SRN"), purchase=purchase, supplier=purchase.supplier, value=value,
        refund_amount=refund_amount, refund_method=method, refund_reference=reference, reason=reason.strip()[:255],
        returned_by=user,
    )
    note = f"{ret.number} {purchase.supplier.name}"[:255]
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in=by_item).order_by("id")}
    for (item_id, place), qty in by_place.items():
        item = items[item_id]
        have = getattr(item, services.FIELD[place])
        if have < qty:
            where = "in the store" if place == services.STORE else "on the shelves"
            raise ValidationError({"lines": f"{item.name}: only {have} {where}, so {qty} can't go back. Move them there first."})
    for item in items.values():
        qty, cost = by_item[item.id]
        on_hand = item.quantity + item.store_quantity
        left = on_hand - qty
        if left > 0:
            avg = ((item.cost_price * on_hand - cost) / left).quantize(CENT)
            if avg > 0:
                item.cost_price = avg
                item.save(update_fields=["cost_price", "updated_at"])
    for (item_id, place), qty in sorted(by_place.items()):
        services.adjust(items[item_id], -qty, R.SENT_BACK, user, note, place=place)
    for (ln, q), v in zip(picked, values):
        ShopSupplierReturnLine.objects.create(ret=ret, purchase_line=ln, quantity=q, value=v)
        ln.returned_quantity += q
        ln.save(update_fields=["returned_quantity"])
    purchase.total = new_total
    purchase.returned_total += value
    purchase.save(update_fields=["total", "returned_total", "updated_at"])
    _recompute_paid([purchase.id])
    if method == "credit":
        ret.credit_payment = pay_supplier(user=user, supplier=purchase.supplier, amount=refund_amount, method="other",
                                          reference=ret.number, note=f"Credit from parts sent back ({ret.number})")
        ret.save(update_fields=["credit_payment"])
    return ret


# ---------- purchase orders ----------

def parse_order_lines(raw: list[dict]) -> list[dict]:
    if not raw:
        raise ValidationError({"lines": "Add the parts you're ordering."})
    items = {i.id: i for i in ShopItem.objects.filter(id__in=[r.get("item_id") for r in raw if r.get("item_id")])}
    out = []
    for n, r in enumerate(raw, start=1):
        try:
            qty = int(r.get("quantity", 0))
        except (TypeError, ValueError):
            raise ValidationError({"lines": f"Line {n}: quantity must be a whole number."})
        if qty < 1:
            raise ValidationError({"lines": f"Line {n}: quantity must be at least 1."})
        item = items.get(int(r["item_id"])) if r.get("item_id") else None
        if r.get("item_id") and item is None:
            raise ValidationError({"lines": f"Line {n}: that part no longer exists."})
        desc = (r.get("description") or (item.name if item else "")).strip()[:255]
        if not desc:
            raise ValidationError({"lines": f"Line {n}: describe the part."})
        raw_cost = r.get("unit_cost")
        try:
            cost = Decimal(str(raw_cost)).quantize(CENT) if raw_cost not in (None, "") else (item.cost_price if item else ZERO)
        except Exception:
            raise ValidationError({"lines": f"Line {n}: price must be a number."})
        if cost < 0:
            raise ValidationError({"lines": f"Line {n}: price can't be negative."})
        out.append({"item": item, "description": desc, "part_number": (r.get("part_number") or (item.part_number if item else ""))[:80],
                    "quantity": qty, "unit_cost": cost, "line_total": (cost * qty).quantize(CENT)})
    return out


@transaction.atomic
def save_order(*, user, supplier: ShopSupplier, lines: list[dict], expected_on=None, notes="",
               order: ShopPurchaseOrder | None = None) -> ShopPurchaseOrder:
    day = parse_date(str(expected_on)) if expected_on else None
    fields = dict(supplier=supplier, expected_on=day, notes=(notes or "")[:500],
                  total=sum((ln["line_total"] for ln in lines), ZERO))
    if order is None:
        order = ShopPurchaseOrder.objects.create(number=DocumentCounter.next("PO"), created_by=user, **fields)
    else:
        order = ShopPurchaseOrder.objects.select_for_update().get(pk=order.pk)
        if order.status != ShopPurchaseOrder.Status.OPEN or order.deliveries.exists():
            raise ValidationError("Only an open order with nothing received yet can be changed.")
        for k, v in fields.items():
            setattr(order, k, v)
        order.save()
        order.lines.all().delete()
    ShopPurchaseOrderLine.objects.bulk_create([ShopPurchaseOrderLine(order=order, **ln) for ln in lines])
    return order


def close_order(order: ShopPurchaseOrder) -> ShopPurchaseOrder:
    if order.status != ShopPurchaseOrder.Status.OPEN:
        raise ValidationError("This order isn't open.")
    order.status = ShopPurchaseOrder.Status.CANCELLED
    order.save(update_fields=["status", "updated_at"])
    return order


def reorder_suggestions(supplier: ShopSupplier | None) -> list[dict]:
    """Low-stock parts, last bought from this supplier first, with how many to order (up to twice the reorder level)."""
    low = ShopItem.objects.filter(is_active=True, reorder_level__gt=0, quantity__lte=F("reorder_level"))
    last = {}
    for item_id, sup in (ShopPurchaseLine.objects.filter(item__in=low, purchase__status=ShopPurchase.Status.COMPLETED)
                         .order_by("purchase__received_on", "id").values_list("item_id", "purchase__supplier_id")):
        last[item_id] = sup
    out = []
    for i in low.order_by("name"):
        out.append({"item_id": i.id, "name": i.name, "part_number": i.part_number, "in_stock": i.quantity,
                    "reorder_level": i.reorder_level, "quantity": max(i.reorder_level * 2 - i.quantity, 1),
                    "unit_cost": str(i.cost_price), "from_this_supplier": bool(supplier and last.get(i.id) == supplier.id),
                    "bought_before": i.id in last})
    out.sort(key=lambda x: (not x["from_this_supplier"], x["name"]))
    return out
