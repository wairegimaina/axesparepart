"""Stock changes for the shop. Every change locks the item row and writes a movement."""

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.catalogue.models import normalize_part_number

from .models import ShopItem, ShopStockMovement, StockCount, StockCountLine

R = ShopStockMovement.Reason


SHOP, STORE = ShopStockMovement.Place.SHOP, ShopStockMovement.Place.STORE
FIELD = {SHOP: "quantity", STORE: "store_quantity"}


@transaction.atomic
def adjust(item: ShopItem, change: int, reason: str, user, note: str = "", stock_count=None,
           place: str = SHOP) -> ShopStockMovement | None:
    """Add (positive) or take away (negative) stock, on the shop shelves or in the store. Never below zero."""
    if change == 0:
        return None
    if place not in FIELD:
        raise ValidationError({"place": "Choose the shop or the store."})
    field = FIELD[place]
    locked = ShopItem.objects.select_for_update().get(pk=item.pk)
    have = getattr(locked, field)
    new_qty = have + change
    if new_qty < 0:
        where = "in the store" if place == STORE else "on the shop shelves"
        raise ValidationError({"quantity": f"{locked.name}: only {locked.packs(have)} {where}; can't take away {locked.packs(-change)}."})
    setattr(locked, field, new_qty)
    locked.save(update_fields=[field, "updated_at"])
    setattr(item, field, new_qty)
    return ShopStockMovement.objects.create(
        item=locked, place=place, change=change, quantity_after=new_qty, reason=reason, note=note[:255], user=user,
        stock_count=stock_count,
    )


@transaction.atomic
def set_quantity(item: ShopItem, quantity: int, reason: str, user, note: str = "", stock_count=None, place: str = SHOP):
    if quantity < 0:
        raise ValidationError({"quantity": "Can't be negative."})
    locked = ShopItem.objects.select_for_update().get(pk=item.pk)
    return adjust(locked, quantity - getattr(locked, FIELD.get(place, "quantity")), reason, user, note, stock_count, place)


@transaction.atomic
def move(lines: list[tuple[ShopItem, int]], to: str, user, note: str = "") -> list[ShopItem]:
    """Move pieces between the store and the shop shelves: [(item, pieces)]. All or nothing."""
    if to not in FIELD:
        raise ValidationError({"to": "Move to the shop or to the store."})
    src = STORE if to == SHOP else SHOP
    want: dict[int, int] = {}
    for item, qty in lines:
        if qty < 1:
            raise ValidationError({"lines": f"{item.name}: enter how many to move."})
        want[item.id] = want.get(item.id, 0) + qty
    if not want:
        raise ValidationError({"lines": "Add the parts to move."})
    label = note.strip() or ("Store → shop" if to == SHOP else "Shop → store")
    moved = []
    for item in ShopItem.objects.select_for_update().filter(id__in=want).order_by("id"):
        adjust(item, -want[item.id], R.MOVED, user, label, place=src)
        adjust(item, want[item.id], R.MOVED, user, label, place=to)
        moved.append(item)
    return moved


def lookup(code: str) -> ShopItem | None:
    """Find a part from a scan or typed code: maker's barcode, our code, then an exact part number."""
    code = (code or "").strip()
    if not code:
        return None
    items = ShopItem.objects.select_related("category", "product")
    found = items.filter(Q(barcode=code) | Q(code__iexact=code)).order_by("-is_active").first()
    if found:
        return found
    normalized = normalize_part_number(code)
    if normalized:
        matches = list(items.filter(part_number_normalized=normalized, is_active=True)[:2])
        if len(matches) == 1:
            return matches[0]
    return None


def count_scan(count: StockCount, item: ShopItem, add: int = 1) -> StockCountLine:
    _check_open(count)
    with transaction.atomic():
        line, _ = StockCountLine.objects.select_for_update().get_or_create(count=count, item=item)
        line.counted = max(0, line.counted + add)
        line.save(update_fields=["counted", "updated_at"])
    return line


def count_set(count: StockCount, item: ShopItem, counted: int) -> StockCountLine:
    _check_open(count)
    line, _ = StockCountLine.objects.get_or_create(count=count, item=item)
    line.counted = counted
    line.save(update_fields=["counted", "updated_at"])
    return line


@transaction.atomic
def apply_count(count: StockCount, user) -> StockCount:
    """Set every counted item's stock to what was counted. Items not on the count are left alone."""
    count = StockCount.objects.select_for_update().get(pk=count.pk)
    _check_open(count)
    label = count.name or f"Stock count #{count.pk}"
    for line in count.lines.select_related("item"):
        item = ShopItem.objects.select_for_update().get(pk=line.item_id)
        line.expected = item.quantity
        line.save(update_fields=["expected"])
        adjust(item, line.counted - item.quantity, R.COUNT, user, label, stock_count=count)
    count.status = StockCount.Status.APPLIED
    count.applied_at = timezone.now()
    count.applied_by = user
    count.save(update_fields=["status", "applied_at", "applied_by"])
    return count


def _check_open(count: StockCount):
    if count.status != StockCount.Status.OPEN:
        raise ValidationError("This stock count is finished.")
