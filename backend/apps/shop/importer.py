"""
Excel import / export of shop stock.

Export gives every part with its shop code; edit it in Excel and import it back to update.
Rows are matched by shop code, then barcode, then brand + part number; anything else is a new part.
A changed quantity is recorded as a stock movement (new parts: opening stock).
"""

from decimal import Decimal, InvalidOperation
from io import BytesIO

from django.db import transaction
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from rest_framework.exceptions import ValidationError

from apps.catalogue.models import Category, normalize_part_number

from . import services
from .models import ShopItem, ShopSettings, ShopStockMovement

MAX_ROWS = 5000

COLUMNS = [
    ("code", False, "Shop code (AX00001). Leave empty for new parts; keep it to update"),
    ("name", True, "Name of the part"),
    ("brand", False, "Manufacturer"),
    ("part_number", False, "Manufacturer part number"),
    ("barcode", False, "Barcode on the box, if any"),
    ("category", False, "Category (see the Categories sheet)"),
    ("fits", False, "Bike models it fits, separated by ;"),
    ("location", False, "Shelf / bin, e.g. A3"),
    ("cost_price", False, "What you pay, KES"),
    ("selling_price", True, "Retail selling price, KES"),
    ("wholesale_price", False, "Price for wholesale customers, KES. Empty = same as retail"),
    ("quantity", False, "Stock on hand"),
    ("reorder_level", False, "Warn when stock falls to this"),
    ("notes", False, ""),
    ("store_quantity", False, "Pieces in the store (back room). Count boxes x pieces per box"),
    ("box_size", False, "Pieces in one box. Empty = pieces only"),
    ("carton_size", False, "Boxes in one carton. Empty = no cartons"),
]
EXAMPLE = ["", "Brake shoe (rear)", "TVS", "N9110160", "", "", "TVS Star HLX; TVS HLX 125", "B2", "350", "550", "480", "12", "3", "", "120", "12", "10"]


def _workbook(rows) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Stock"
    fill = PatternFill("solid", fgColor="0B1B3F")
    for i, (name, required, hint) in enumerate(COLUMNS, start=1):
        cell = ws.cell(row=1, column=i, value=name + (" *" if required else ""))
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = fill
        ws.column_dimensions[cell.column_letter].width = max(14, min(40, len(hint) // 2 + 8))
    for r in rows:
        ws.append(r)
    ws.freeze_panes = "A2"
    cats = wb.create_sheet("Categories")
    cats.append(["category"])
    for c in Category.objects.filter(is_active=True).select_related("parent"):
        cats.append([str(c)])
    cats.column_dimensions["A"].width = 50
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def build_template() -> bytes:
    return _workbook([[h for _, _, h in COLUMNS], EXAMPLE])


def build_export(queryset) -> bytes:
    rows = []
    for i in queryset.select_related("category"):
        rows.append([
            i.code, i.name, i.brand, i.part_number, i.barcode, str(i.category) if i.category_id else "",
            "; ".join(line.strip() for line in i.fits.splitlines() if line.strip()), i.location,
            float(i.cost_price), float(i.selling_price), float(i.wholesale_price) if i.wholesale_price is not None else "", i.quantity, i.reorder_level, i.notes,
            i.store_quantity, i.box_size or "", i.carton_size or "",
        ])
    return _workbook(rows)


def _clean(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)  # Excel turns barcodes and part numbers into floats
    return str(value).strip()


def _money(value, field, required=False):
    text = _clean(value).replace(",", "")
    if not text:
        if required:
            raise ValidationError({field: "is required"})
        return None
    try:
        d = Decimal(text)
    except InvalidOperation:
        raise ValidationError({field: "must be a number"})
    if d < 0:
        raise ValidationError({field: "can't be negative"})
    return d.quantize(Decimal("0.01"))


def _whole(value, field):
    text = _clean(value)
    if not text:
        return None
    try:
        n = int(float(text))
    except ValueError:
        raise ValidationError({field: "must be a whole number"})
    if n < 0:
        raise ValidationError({field: "can't be negative"})
    return n


def _error_text(exc: ValidationError) -> str:
    d = exc.detail
    if isinstance(d, dict):
        return "; ".join(f"{k}: {v[0] if isinstance(v, list) else v}" for k, v in d.items())
    if isinstance(d, list):
        return "; ".join(str(x) for x in d)
    return str(d)


def _find(row) -> ShopItem | None:
    code = _clean(row.get("code"))
    if code:
        item = ShopItem.objects.filter(code__iexact=code).first()
        if item is None:
            raise ValidationError({"code": f"No part has the shop code {code}. Leave it empty for a new part."})
        return item
    barcode = _clean(row.get("barcode"))
    if barcode:
        item = ShopItem.objects.filter(barcode=barcode).first()
        if item:
            return item
    pn = normalize_part_number(_clean(row.get("part_number")))
    if pn:
        return ShopItem.objects.filter(
            part_number_normalized=pn, brand__iexact=_clean(row.get("brand")),
        ).first()
    return None


def run_import(user, upload, dry_run=False) -> dict:
    try:
        wb = load_workbook(upload, read_only=True, data_only=True)
    except Exception:
        raise ValidationError({"file": "Couldn't read this file. Use the .xlsx template or an export."})
    ws = wb["Stock"] if "Stock" in wb.sheetnames else wb.active
    rows = ws.iter_rows(values_only=True)
    header = [_clean(h).replace("*", "").strip().lower() for h in next(rows, [])]
    if "name" not in header or "selling_price" not in header:
        raise ValidationError({"file": "The first row must be the template's column headers."})

    categories = {}
    for c in Category.objects.filter(is_active=True).select_related("parent"):
        categories.setdefault(str(c).lower(), c)
        categories.setdefault(c.name.lower(), c)
        categories.setdefault(c.slug.lower(), c)
    default_reorder = ShopSettings.load().default_reorder_level

    result = {"created": 0, "updated": 0, "unchanged": 0, "errors": [], "dry_run": dry_run}
    hints = [h for _, _, h in COLUMNS]
    for index, values in enumerate(rows, start=2):
        if index > MAX_ROWS + 1:
            result["errors"].append({"row": index, "error": f"Only {MAX_ROWS} rows per import."})
            break
        values = list(values)
        if not any(_clean(v) for v in values):
            continue
        row = dict(zip(header, values))
        if [_clean(v) for v in values[: len(hints)]] == hints or [_clean(v) for v in values[: len(EXAMPLE)]] == EXAMPLE:
            continue  # the template's help and example rows
        try:
            with transaction.atomic():
                name = _clean(row.get("name"))[:200]
                if not name:
                    raise ValidationError({"name": "is required"})
                selling = _money(row.get("selling_price"), "selling_price", required=True)
                cost = _money(row.get("cost_price"), "cost_price")
                qty = _whole(row.get("quantity"), "quantity")
                store_qty = _whole(row.get("store_quantity"), "store_quantity")
                reorder = _whole(row.get("reorder_level"), "reorder_level")
                cat_text = _clean(row.get("category")).lower()
                category = categories.get(cat_text) if cat_text else None
                if cat_text and category is None:
                    raise ValidationError({"category": f"'{row.get('category')}' isn't a category (see the Categories sheet)"})
                barcode = _clean(row.get("barcode"))[:64]
                fields = {
                    "name": name,
                    "brand": _clean(row.get("brand"))[:100],
                    "part_number": _clean(row.get("part_number"))[:80],
                    "fits": "\n".join(p.strip() for p in _clean(row.get("fits")).split(";") if p.strip()),
                    "location": _clean(row.get("location"))[:60],
                    "notes": _clean(row.get("notes")),
                    "selling_price": selling,
                }
                for k in ("box_size", "carton_size"):
                    if k in row:  # older sheets without the column leave it as it is
                        size = _whole(row.get(k), k)
                        fields[k] = size or None
                if fields.get("carton_size") and not fields.get("box_size", getattr(_find(row), "box_size", None)):
                    raise ValidationError({"carton_size": "needs box_size (pieces in a box)"})
                if "wholesale_price" in row:  # older sheets without the column leave it as it is
                    fields["wholesale_price"] = _money(row.get("wholesale_price"), "wholesale_price")
                if cost is not None:
                    fields["cost_price"] = cost
                if reorder is not None:
                    fields["reorder_level"] = reorder
                if category is not None:
                    fields["category"] = category

                item = _find(row)
                if barcode:
                    clash = ShopItem.objects.filter(barcode=barcode).exclude(pk=getattr(item, "pk", None)).first()
                    if clash:
                        raise ValidationError({"barcode": f"already used by {clash.name} ({clash.code})"})
                    fields["barcode"] = barcode

                if item is None:
                    fields.setdefault("reorder_level", default_reorder)
                    item = ShopItem.objects.create(created_by=user, **fields)
                    if qty:
                        services.adjust(item, qty, ShopStockMovement.Reason.OPENING, user, "Excel import")
                    if store_qty:
                        services.adjust(item, store_qty, ShopStockMovement.Reason.OPENING, user, "Excel import", place=services.STORE)
                    result["created"] += 1
                else:
                    changed = [k for k, v in fields.items() if getattr(item, k) != v]
                    for k in changed:
                        setattr(item, k, fields[k])
                    if changed:
                        item.save()
                    moved = qty is not None and qty != item.quantity
                    if moved:
                        services.set_quantity(item, qty, ShopStockMovement.Reason.CORRECTION, user, "Excel import")
                    if store_qty is not None and store_qty != item.store_quantity:
                        moved = True
                        services.set_quantity(item, store_qty, ShopStockMovement.Reason.CORRECTION, user, "Excel import",
                                              place=services.STORE)
                    result["updated" if changed or moved else "unchanged"] += 1
                if dry_run:
                    transaction.set_rollback(True)
        except ValidationError as exc:
            result["errors"].append({"row": index, "error": _error_text(exc)})
    return result
