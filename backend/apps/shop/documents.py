"""
One shape for every shop document (invoice, quotation, receipt), used on screen, when printing
(A4 or the thermal printer) and on the public share link sent by WhatsApp.
Never includes costs or profit: the customer sees these.
"""

from django.utils import timezone

from .models import ShopPurchaseOrder, ShopQuotation, ShopReceipt, ShopSale, ShopSettings


def _shop() -> dict:
    s = ShopSettings.load()
    return {
        "name": s.name, "phone": s.phone, "email": s.email, "address": s.address, "kra_pin": s.kra_pin,
        "payment_details": s.payment_details, "footer": s.receipt_footer, "receipt_width": s.receipt_width,
    }


def _customer(c, name="", phone="") -> dict | None:
    if c is not None:
        return {"name": c.business_name or c.name, "contact": c.name if c.business_name else "", "phone": c.phone,
                "email": c.email, "address": c.address, "kra_pin": c.kra_pin}
    if name or phone:
        return {"name": name or "Customer", "contact": "", "phone": phone, "email": "",
                "address": "", "kra_pin": ""}
    return None


def _description(ln) -> str:
    """Box sales say how many boxes: "Spark plug (2 boxes; 12 pcs a box)". The price stays per piece."""
    item = ln.item if getattr(ln, "from_store", False) and ln.item_id else None
    if item is None or not item.box_size:
        return ln.description
    return f"{ln.description} ({item.packs(ln.quantity)}; {item.box_size} pcs a box)"


def _lines(lines) -> list[dict]:
    return [{"description": _description(ln), "part_number": ln.part_number, "quantity": ln.quantity,
             "unit_price": str(ln.unit_price), "line_total": str(ln.line_total)} for ln in lines]


def _vat(total, rate) -> str:
    if not rate:
        return "0.00"
    return f"{total * rate / (100 + rate):.2f}"


STATUS_TEXT = {"paid": "Paid", "part_paid": "Part paid", "unpaid": "Not paid", "overdue": "Overdue", "cancelled": "Cancelled"}


def sale_doc(sale: ShopSale) -> dict:
    receipts = [a for a in sale.allocations.all() if a.receipt.voided_at is None]
    return {
        "kind": "invoice", "title": "Invoice" if sale.balance > 0 else "Receipt",
        "number": sale.number, "token": sale.token, "date": sale.sold_at, "status": sale.payment_status,
        "status_display": STATUS_TEXT[sale.payment_status], "customer": _customer(sale.customer, sale.customer_name, sale.customer_phone),
        "lines": _lines(sale.lines.select_related("item")), "subtotal": str(sale.subtotal), "discount": str(sale.discount),
        "total": str(sale.total), "vat_rate": str(sale.vat_rate), "vat_amount": _vat(sale.total, sale.vat_rate),
        "amount_paid": str(sale.amount_paid), "balance": str(sale.balance), "due_date": sale.due_date,
        "payments": [{"number": a.receipt.number, "date": a.receipt.received_at, "method": a.receipt.get_method_display(),
                      "reference": a.receipt.reference, "amount": str(a.amount),
                      "tendered": str(a.receipt.tendered) if a.receipt.tendered is not None and len(receipts) == 1 else None,
                      "change": str(a.receipt.change) if a.receipt.change is not None and len(receipts) == 1 else None}
                     for a in receipts],
        "notes": sale.notes, "served_by": sale.sold_by.full_name if sale.sold_by_id else "",
        "mechanic": _mechanic(sale), "shop": _shop(), **_returns(sale),
    }


def _mechanic(sale: ShopSale | None) -> dict | None:
    """The mechanic (fundi) who brought the sale, printed on the receipt."""
    m = sale.mechanic if sale is not None and sale.mechanic_id else None
    return {"name": m.name, "phone": m.phone, "points": sale.mechanic_points} if m else None


def _returns(sale: ShopSale) -> dict:
    if not sale.returned_total:
        return {}
    rets = list(sale.returns.prefetch_related("lines__sale_line"))
    return {
        "total_before_returns": str(sale.total + sale.returned_total), "returned": str(sale.returned_total),
        "returns": [{"number": r.number, "date": r.returned_at, "value": str(r.value),
                     "refund": str(r.refund_amount) if r.refund_amount else None,
                     "refund_method": r.get_refund_method_display() if r.refund_method else "",
                     "items": [f"{ln.quantity} × {ln.sale_line.description}" for ln in r.lines.all()]} for r in rets],
    }


def quotation_doc(q: ShopQuotation) -> dict:
    status = "expired" if q.is_expired else q.status
    return {
        "kind": "quotation", "title": "Quotation", "number": q.number, "token": q.token, "date": q.created_at,
        "status": status, "status_display": "Expired" if q.is_expired else q.get_status_display(),
        "customer": _customer(q.customer, q.customer_name, q.customer_phone), "lines": _lines(q.lines.select_related("item")), "subtotal": str(q.subtotal),
        "discount": str(q.discount), "total": str(q.total), "vat_rate": str(q.vat_rate),
        "vat_amount": _vat(q.total, q.vat_rate), "valid_until": q.valid_until, "notes": q.notes,
        "served_by": q.created_by.full_name if q.created_by_id else "", "shop": _shop(),
    }


def receipt_doc(r: ShopReceipt) -> dict:
    allocations = list(r.allocations.select_related("sale"))
    customer = _customer(r.customer)
    if customer is None and allocations:
        s = allocations[0].sale
        customer = _customer(s.customer, s.customer_name, s.customer_phone)
    balance = None
    if r.customer_id:
        from .sales import customer_balance
        balance = str(customer_balance(r.customer))
    return {
        "kind": "receipt", "title": "Payment receipt", "number": r.number, "token": r.token, "date": r.received_at,
        "status": "void" if r.voided_at else "valid", "status_display": "Void" if r.voided_at else "Received",
        "customer": customer, "amount": str(r.amount), "method": r.get_method_display(), "reference": r.reference,
        "tendered": str(r.tendered) if r.tendered is not None else None,
        "change": str(r.change) if r.change is not None else None,
        # What each paid invoice was for, so the receipt shows the parts and how many.
        "applied_to": [{"number": a.sale.number, "amount": str(a.amount), "balance": str(a.sale.balance), "total": str(a.sale.total),
                        "lines": _lines(a.sale.lines.select_related("item"))} for a in allocations],
        "account_balance": balance, "note": r.note,
        "mechanic": _mechanic(allocations[0].sale) if len(allocations) == 1 else None,
        "served_by": r.received_by.full_name if r.received_by_id else "", "shop": _shop(),
        "printed_at": timezone.now(),
    }


def order_doc(o: ShopPurchaseOrder) -> dict:
    sup = o.supplier
    return {
        "kind": "order", "title": "Purchase order", "number": o.number, "token": o.token, "date": o.created_at,
        "status": o.status, "status_display": o.get_status_display(),
        "customer": {"name": sup.name, "contact": sup.contact_person, "phone": sup.phone, "email": sup.email,
                     "address": sup.address, "kra_pin": sup.kra_pin},
        "lines": [{"description": ln.description, "part_number": ln.part_number, "quantity": ln.quantity,
                   "unit_price": str(ln.unit_cost), "line_total": str(ln.line_total)} for ln in o.lines.all()],
        "subtotal": str(o.total), "discount": "0", "total": str(o.total), "vat_rate": "0", "vat_amount": "0.00",
        "expected_on": o.expected_on, "notes": o.notes,
        "served_by": o.created_by.full_name if o.created_by_id else "", "shop": _shop(),
    }
