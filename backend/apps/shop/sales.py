"""
Selling: sales (= invoices), payments (receipts) and quotations.

Rules
- A sale takes stock off the shelf when it's made, and records the cost of each part then,
  so profit reports stay right after prices change.
- Paying less than the total leaves the rest on the customer's account (credit). Only named
  customers can buy on credit, and never past their credit limit.
- A receipt is money received. It can pay one sale or, from the customer's page, several
  (oldest first). Voiding a receipt (a mistake) takes the money off the sales it paid.
- A sale with payments can't be cancelled: void the payments first. Cancelling puts stock back.
- A return (credit note) takes parts back from a sale: its value comes off the sale's total, so
  what the customer owes and the profit reports follow. If they had paid more than the new
  total, the difference is paid back (the refund). Damaged parts don't go back on the shelf,
  and their cost stays on the sale as a loss.
"""

from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import F, Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from . import loyalty, services
from .models import (
    DocumentCounter, ShopCustomer, ShopItem, ShopQuotation, ShopQuotationLine, ShopReceipt, ShopReceiptAllocation,
    ShopReturn, ShopReturnLine, ShopSale, ShopSaleLine, ShopSettings, ShopStockMovement,
)

CENT = Decimal("0.01")
ZERO = Decimal("0")


@dataclass
class Line:
    item: ShopItem | None
    description: str
    part_number: str
    quantity: int
    unit_price: Decimal
    list_price: Decimal | None = None  # the shop's price for this kind of sale (retail or wholesale)
    from_store: bool = False  # whole boxes from the store, not pieces off the shelves

    @property
    def place(self) -> str:
        return services.STORE if self.from_store else services.SHOP

    @property
    def total(self) -> Decimal:
        return (self.unit_price * self.quantity).quantize(CENT)


def parse_lines(raw: list[dict], wholesale=False) -> list[Line]:
    """[{item_id?, description?, quantity, unit_price?}] → Lines. Stock parts default to the shop price
    (the wholesale price on a wholesale sale, where the part has one)."""
    if not raw:
        raise ValidationError({"lines": "Add at least one part."})
    ids = [r.get("item_id") for r in raw if r.get("item_id")]
    items = {i.id: i for i in ShopItem.objects.filter(id__in=ids)}
    lines = []
    for n, r in enumerate(raw, start=1):
        try:
            qty = int(r.get("quantity", 1))
        except (TypeError, ValueError):
            raise ValidationError({"lines": f"Line {n}: quantity must be a whole number."})
        if qty < 1:
            raise ValidationError({"lines": f"Line {n}: quantity must be at least 1."})
        item = None
        if r.get("item_id"):
            item = items.get(int(r["item_id"]))
            if item is None:
                raise ValidationError({"lines": f"Line {n}: that part no longer exists."})
        price_raw = r.get("unit_price")
        if price_raw in (None, ""):
            if item is None:
                raise ValidationError({"lines": f"Line {n}: enter a price."})
            price = item.price(wholesale)
        else:
            try:
                price = Decimal(str(price_raw)).quantize(CENT)
            except Exception:
                raise ValidationError({"lines": f"Line {n}: price must be a number."})
        if price < 0:
            raise ValidationError({"lines": f"Line {n}: price can't be negative."})
        description = (r.get("description") or (item.name if item else "")).strip()[:255]
        if not description:
            raise ValidationError({"lines": f"Line {n}: describe the item."})
        part_number = (r.get("part_number") or (item.part_number if item else ""))[:80]
        from_store = bool(r.get("from_store")) and item is not None
        lines.append(Line(item, description, part_number, qty, price, item.price(wholesale) if item else price, from_store))
    return lines


def _money(value, field) -> Decimal:
    try:
        d = Decimal(str(value or 0)).quantize(CENT)
    except Exception:
        raise ValidationError({field: "Must be a number."})
    if d < 0:
        raise ValidationError({field: "Can't be negative."})
    return d


def _totals(lines: list[Line], discount) -> tuple[Decimal, Decimal, Decimal]:
    subtotal = sum((ln.total for ln in lines), ZERO)
    discount = _money(discount, "discount")
    if discount > subtotal:
        raise ValidationError({"discount": "The discount is more than the total."})
    return subtotal, discount, subtotal - discount


def _vat_rate() -> Decimal:
    s = ShopSettings.load()
    return s.vat_rate if s.vat_enabled else ZERO


def customer_balance(customer: ShopCustomer, lock=False) -> Decimal:
    qs = ShopSale.objects.filter(customer=customer, status=ShopSale.Status.COMPLETED)
    if lock:
        list(ShopCustomer.objects.select_for_update().filter(pk=customer.pk))
    agg = qs.aggregate(t=Sum("total"), p=Sum("amount_paid"))
    return (agg["t"] or ZERO) - (agg["p"] or ZERO)


@transaction.atomic
def create_sale(*, user, lines: list[Line], customer: ShopCustomer | None = None, customer_name="", customer_phone="",
                discount=0, payment: dict | None = None, notes="", sold_at=None, wholesale=False, mechanic=None) -> ShopSale:
    subtotal, discount, total = _totals(lines, discount)
    paid = _money((payment or {}).get("amount"), "amount") if payment else ZERO
    if paid > total:
        raise ValidationError({"amount": "Payment is more than the sale total. Enter the amount kept, and the cash handed over for change."})
    owing = total - paid
    if owing > 0:
        if customer is None:
            raise ValidationError({"customer": "Choose a customer to sell on credit (or take full payment)."})
        balance = customer_balance(customer, lock=True)
        if balance + owing > customer.credit_limit:
            room = max(customer.credit_limit - balance, ZERO)
            raise ValidationError({"amount": (
                f"{customer} can owe at most KES {customer.credit_limit:,.0f} and already owes KES {balance:,.0f}. "
                f"Take at least KES {owing - room:,.0f} now, or raise their credit limit."
            ) if customer.credit_limit else f"{customer} has no credit. Take full payment or set a credit limit on their account."})

    sale = ShopSale(
        number=DocumentCounter.next("INV"), customer=customer,
        customer_name=(customer.business_name or customer.name) if customer else customer_name.strip()[:150],
        customer_phone=(customer.phone if customer else customer_phone.strip()[:20]),
        subtotal=subtotal, discount=discount, total=total, vat_rate=_vat_rate(), notes=notes[:500], sold_by=user,
        wholesale=bool(wholesale), sold_at=sold_at or timezone.now(),
        due_date=(timezone.localdate() + timedelta(days=customer.payment_terms_days)) if owing > 0 else None,
    )
    loyalty.award(sale, mechanic)
    sale.save()
    # Take stock off, part by part, from the shelves or the store (lock items in id order to avoid deadlocks).
    need = defaultdict(int)
    for ln in lines:
        if ln.item:
            need[(ln.item.id, ln.place)] += ln.quantity
    locked = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in={k[0] for k in need}).order_by("id")}
    short = [f"{locked[i].name}: {locked[i].packs(getattr(locked[i], services.FIELD[pl]))} {'in the store' if pl == services.STORE else 'on the shelves'}"
             for (i, pl), q in need.items() if getattr(locked[i], services.FIELD[pl]) < q]
    if short:
        raise ValidationError({"lines": "Not enough stock. " + "; ".join(short)})
    cost_total = ZERO
    for ln in lines:
        cost = locked[ln.item.id].cost_price if ln.item else ZERO
        cost_total += cost * ln.quantity
        ShopSaleLine.objects.create(
            sale=sale, item=ln.item, description=ln.description, part_number=ln.part_number, quantity=ln.quantity,
            list_price=ln.list_price if ln.list_price is not None else (ln.item.price(wholesale) if ln.item else ln.unit_price), unit_price=ln.unit_price, unit_cost=cost,
            line_total=ln.total, from_store=ln.from_store,
        )
    for (item_id, place), qty in sorted(need.items()):
        services.adjust(locked[item_id], -qty, ShopStockMovement.Reason.SOLD, user, sale.number, place=place)
    sale.cost_total = cost_total.quantize(CENT)
    sale.save(update_fields=["cost_total"])
    if paid > 0:
        receive(user=user, amount=paid, method=payment.get("method", "cash"), reference=payment.get("reference", ""),
                tendered=payment.get("tendered"), sale=sale)
        sale.refresh_from_db()
    return sale


def _recompute_paid(sale_ids):
    for sale in ShopSale.objects.filter(id__in=sale_ids):
        paid = ShopReceiptAllocation.objects.filter(sale=sale, receipt__voided_at__isnull=True).aggregate(s=Sum("amount"))["s"]
        refunded = sale.returns.aggregate(s=Sum("refund_amount"))["s"]
        sale.amount_paid = (paid or ZERO) - (refunded or ZERO)
        sale.save(update_fields=["amount_paid", "updated_at"])


@transaction.atomic
def receive(*, user, amount, method, reference="", tendered=None, note="", sale: ShopSale | None = None,
            customer: ShopCustomer | None = None, received_at=None) -> ShopReceipt:
    """Record money received, for one sale or (customer) spread over their unpaid sales, oldest first."""
    amount = _money(amount, "amount")
    if amount <= 0:
        raise ValidationError({"amount": "Enter the amount received."})
    if method not in dict(ShopReceipt._meta.get_field("method").choices):
        raise ValidationError({"method": "Choose how they paid."})
    if method == "mpesa" and not (reference or "").strip():
        raise ValidationError({"reference": "Enter the M-Pesa code."})
    if sale is not None:
        sale = ShopSale.objects.select_for_update().get(pk=sale.pk)
        if sale.status != ShopSale.Status.COMPLETED:
            raise ValidationError("This sale was cancelled.")
        targets = [sale]
        customer = sale.customer
    elif customer is not None:
        list(ShopCustomer.objects.select_for_update().filter(pk=customer.pk))
        targets = list(ShopSale.objects.select_for_update().filter(
            customer=customer, status=ShopSale.Status.COMPLETED, amount_paid__lt=F("total"),
        ).order_by("sold_at", "id"))
    else:
        raise ValidationError("Choose the sale or customer this payment is for.")
    owed = sum((s.total - s.amount_paid for s in targets), ZERO)
    if amount > owed:
        raise ValidationError({"amount": f"Only KES {owed:,.2f} is owed." if owed else "Nothing is owed."})
    tendered_d = _money(tendered, "tendered") if tendered not in (None, "") else None
    if tendered_d is not None and tendered_d < amount:
        raise ValidationError({"tendered": "Cash handed over is less than the amount."})
    receipt = ShopReceipt.objects.create(
        number=DocumentCounter.next("RCT"), customer=customer, amount=amount, method=method,
        reference=(reference or "").strip()[:80], tendered=tendered_d if method == "cash" else None, note=note[:255],
        received_by=user, received_at=received_at or timezone.now(),
    )
    left = amount
    for s in targets:
        if left <= 0:
            break
        part = min(left, s.total - s.amount_paid)
        ShopReceiptAllocation.objects.create(receipt=receipt, sale=s, amount=part)
        left -= part
    _recompute_paid([s.id for s in targets])
    return receipt


@transaction.atomic
def void_receipt(receipt: ShopReceipt, user, reason: str) -> ShopReceipt:
    receipt = ShopReceipt.objects.select_for_update().get(pk=receipt.pk)
    if receipt.voided_at:
        raise ValidationError("Already voided.")
    if not reason.strip():
        raise ValidationError({"reason": "Say why (e.g. wrong amount, entered twice)."})
    if ShopReturn.objects.filter(sale__allocations__receipt=receipt, refund_amount__gt=0).exists():
        raise ValidationError("Money from this payment was refunded on a return, so it can't be voided.")
    receipt.voided_at = timezone.now()
    receipt.voided_by = user
    receipt.void_reason = reason.strip()[:255]
    receipt.save(update_fields=["voided_at", "voided_by", "void_reason"])
    _recompute_paid(receipt.allocations.values_list("sale_id", flat=True))
    return receipt


@transaction.atomic
def cancel_sale(sale: ShopSale, user, reason: str) -> ShopSale:
    sale = ShopSale.objects.select_for_update().get(pk=sale.pk)
    if sale.status == ShopSale.Status.CANCELLED:
        raise ValidationError("Already cancelled.")
    if not reason.strip():
        raise ValidationError({"reason": "Say why it's cancelled."})
    if sale.amount_paid > 0:
        raise ValidationError("This sale has payments. Void its receipts first (or keep the sale).")
    if sale.returns.exists():
        raise ValidationError("Parts were already returned from this sale. Return the rest instead of cancelling.")
    back = defaultdict(int)
    for ln in sale.lines.exclude(item=None):
        back[(ln.item_id, services.STORE if ln.from_store else services.SHOP)] += ln.quantity
    if sale.load_id:
        # Sold by an agent: the parts go back to the agent's load, not the shelf.
        if sale.load.status not in ("out", "submitted"):
            raise ValidationError("This agent's day is already checked in, so the sale can't be cancelled now.")
        back = {}
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in={k[0] for k in back}).order_by("id")}
    for (item_id, place), qty in sorted(back.items()):
        services.adjust(items[item_id], qty, ShopStockMovement.Reason.CANCELLED, user, sale.number, place=place)
    sale.status = ShopSale.Status.CANCELLED
    sale.cancelled_at = timezone.now()
    sale.cancelled_by = user
    sale.cancel_reason = reason.strip()[:255]
    sale.save(update_fields=["status", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
    return sale


@transaction.atomic
def return_sale(*, sale: ShopSale, user, lines: list[dict], reason: str, refund: dict | None = None) -> ShopReturn:
    """lines: [{sale_line_id, quantity, restock}]. refund: {method, reference} for any money paid back."""
    sale = ShopSale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != ShopSale.Status.COMPLETED:
        raise ValidationError("This sale was cancelled.")
    if sale.load_id and sale.load.status in ("out", "submitted"):
        raise ValidationError("This is an agent's sale and their day isn't checked in yet. Check them in first.")
    if not (reason or "").strip():
        raise ValidationError({"reason": "Say why it came back (e.g. wrong part, faulty)."})
    sale_lines = {ln.id: ln for ln in ShopSaleLine.objects.select_for_update().filter(sale=sale)}
    picked = []
    for n, r in enumerate(lines or [], start=1):
        ln = sale_lines.get(int(r.get("sale_line_id") or 0))
        if ln is None:
            raise ValidationError({"lines": f"Line {n}: that part isn't on this sale."})
        try:
            qty = int(r.get("quantity") or 0)
        except (TypeError, ValueError):
            raise ValidationError({"lines": f"{ln.description}: quantity must be a whole number."})
        if qty <= 0:
            continue
        left = ln.quantity - ln.returned_quantity
        if qty > left:
            raise ValidationError({"lines": f"{ln.description}: only {left} can still come back."})
        picked.append((ln, qty, bool(r.get("restock", True)) and ln.item_id is not None))
    if not picked:
        raise ValidationError({"lines": "Choose what is coming back."})
    if len({ln.id for ln, _, _ in picked}) != len(picked):
        raise ValidationError({"lines": "Each part once, please."})

    # Each part's share of the sale's discount comes off what it's worth.
    share = (sale.discount / sale.subtotal) if sale.subtotal else ZERO
    values = [((ln.unit_price * q) * (1 - share)).quantize(CENT) for ln, q, _ in picked]
    everything_back = all(ln.returned_quantity + q == ln.quantity for ln, q, _ in picked) and \
        all(ln.returned_quantity == ln.quantity for ln in sale_lines.values() if ln.id not in {p[0].id for p in picked})
    value = sale.total if everything_back else min(sum(values, ZERO), sale.total)
    if everything_back and values:
        values[-1] += value - sum(values, ZERO)  # rounding lands on the last line
    cost_back = sum((ln.unit_cost * q for ln, q, restock in picked if restock), ZERO).quantize(CENT)

    new_total = sale.total - value
    refund_amount = max(sale.amount_paid - new_total, ZERO)
    method, reference = "", ""
    if refund_amount > 0:
        refund = refund or {}
        method = refund.get("method") or "cash"
        reference = (refund.get("reference") or "").strip()[:80]
        if method not in dict(ShopReturn._meta.get_field("refund_method").choices):
            raise ValidationError({"method": "Choose how the money is paid back."})
        if method == "mpesa" and not reference:
            raise ValidationError({"reference": "Enter the M-Pesa code of the money sent back."})

    ret = ShopReturn.objects.create(
        number=DocumentCounter.next("RET"), sale=sale, customer=sale.customer, value=value, cost_back=cost_back,
        refund_amount=refund_amount, refund_method=method, refund_reference=reference, reason=reason.strip()[:255],
        returned_by=user,
    )
    back = defaultdict(int)
    for (ln, q, restock), v in zip(picked, values):
        ShopReturnLine.objects.create(ret=ret, sale_line=ln, quantity=q, restock=restock, value=v)
        ln.returned_quantity += q
        ln.save(update_fields=["returned_quantity"])
        if restock:
            back[(ln.item_id, services.STORE if ln.from_store else services.SHOP)] += q
    items = {i.id: i for i in ShopItem.objects.select_for_update().filter(id__in={k[0] for k in back}).order_by("id")}
    for (item_id, place), qty in sorted(back.items()):
        services.adjust(items[item_id], qty, ShopStockMovement.Reason.RETURNED, user, f"{ret.number} ({sale.number})", place=place)
    sale.total = new_total
    sale.returned_total += value
    sale.cost_total -= cost_back
    loyalty.recount(sale)
    sale.save(update_fields=["total", "returned_total", "cost_total", "mechanic_points", "updated_at"])
    _recompute_paid([sale.id])
    return ret


@transaction.atomic
def save_quotation(*, user, lines: list[Line], quotation: ShopQuotation | None = None, customer=None, customer_name="",
                   customer_phone="", discount=0, valid_until=None, notes="", wholesale=False) -> ShopQuotation:
    subtotal, discount, total = _totals(lines, discount)
    fields = dict(
        customer=customer, customer_name=(customer.business_name or customer.name) if customer else customer_name.strip()[:150],
        customer_phone=customer.phone if customer else customer_phone.strip()[:20],
        subtotal=subtotal, discount=discount, total=total, vat_rate=_vat_rate(), notes=notes[:500], wholesale=bool(wholesale),
        valid_until=valid_until or ShopQuotation.default_valid_until(),
    )
    if quotation is None:
        quotation = ShopQuotation.objects.create(number=DocumentCounter.next("QUO"), created_by=user, **fields)
    else:
        if quotation.status not in (ShopQuotation.Status.OPEN,):
            raise ValidationError("Only open quotations can be changed.")
        for k, v in fields.items():
            setattr(quotation, k, v)
        quotation.save()
        quotation.lines.all().delete()
    ShopQuotationLine.objects.bulk_create([
        ShopQuotationLine(quotation=quotation, item=ln.item, description=ln.description, part_number=ln.part_number,
                          quantity=ln.quantity, unit_price=ln.unit_price, line_total=ln.total, from_store=ln.from_store)
        for ln in lines
    ])
    return quotation


@transaction.atomic
def convert_quotation(q: ShopQuotation, user, payment: dict | None = None) -> ShopSale:
    q = ShopQuotation.objects.select_for_update().get(pk=q.pk)
    if q.status in (ShopQuotation.Status.CONVERTED, ShopQuotation.Status.DECLINED):
        raise ValidationError(f"This quotation is {q.get_status_display().lower()}.")
    lines = [Line(ln.item, ln.description, ln.part_number, ln.quantity, ln.unit_price, from_store=ln.from_store and ln.item_id is not None)
             for ln in q.lines.select_related("item")]
    sale = create_sale(user=user, lines=lines, customer=q.customer, customer_name=q.customer_name, wholesale=q.wholesale,
                       customer_phone=q.customer_phone, discount=q.discount, payment=payment,
                       notes=f"From quotation {q.number}" + (f". {q.notes}" if q.notes else ""))
    q.status = ShopQuotation.Status.CONVERTED
    q.sale = sale
    q.save(update_fields=["status", "sale", "updated_at"])
    return sale
