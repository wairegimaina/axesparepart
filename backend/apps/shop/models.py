"""
My Shop: the owner's own physical shop, run from the admin side.

Kept apart from supplier listings on purpose: shop stock, prices and sales are the
owner's private business and never show on the marketplace unless chosen later.
"""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q

from apps.catalogue.models import normalize_part_number
from apps.core.models import TimeStampedModel


class ShopSettings(models.Model):
    """Singleton: the shop's details (printed on documents) and printer setup."""

    class LabelSize(models.TextChoices):
        ROLL = "roll", "Receipt roll (continuous)"
        L40X30 = "40x30", "Sticker 40 × 30 mm"
        L50X30 = "50x30", "Sticker 50 × 30 mm"
        L50X25 = "50x25", "Sticker 50 × 25 mm"
        L60X40 = "60x40", "Sticker 60 × 40 mm"

    name = models.CharField(max_length=120, default="Axe Genuine Spare Parts")
    phone = models.CharField(max_length=40, blank=True)
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    kra_pin = models.CharField("KRA PIN", max_length=20, blank=True)
    receipt_width = models.PositiveSmallIntegerField(
        choices=[(80, "80 mm"), (58, "58 mm")], default=80, help_text="Paper width of the thermal printer.",
    )
    label_size = models.CharField(max_length=10, choices=LabelSize.choices, default=LabelSize.ROLL)
    label_show_price = models.BooleanField(default=True)
    default_reorder_level = models.PositiveIntegerField(default=2)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        verbose_name_plural = "shop settings"

    @classmethod
    def load(cls) -> "ShopSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


class ShopItem(TimeStampedModel):
    """A part on the shop's shelves. `code` is ours (printed on labels); `barcode` is the maker's, if any."""

    code = models.CharField(max_length=20, unique=True, null=True, blank=True, editable=False)
    barcode = models.CharField(max_length=64, blank=True, db_index=True)
    name = models.CharField(max_length=200)
    brand = models.CharField(max_length=100, blank=True)
    part_number = models.CharField(max_length=80, blank=True)
    part_number_normalized = models.CharField(max_length=80, blank=True, db_index=True, editable=False)
    category = models.ForeignKey("catalogue.Category", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    product = models.ForeignKey(
        "catalogue.Product", null=True, blank=True, on_delete=models.SET_NULL, related_name="shop_items",
        help_text="The matching catalogue part, if any.",
    )
    fits = models.TextField(blank=True, help_text="Bike models it fits, one per line.")
    location = models.CharField(max_length=60, blank=True, help_text="Shelf / bin, e.g. A3")
    cost_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(0)])
    selling_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(0)])
    quantity = models.IntegerField(default=0)
    reorder_level = models.PositiveIntegerField(default=0)
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["name", "id"]
        constraints = [
            models.UniqueConstraint(fields=["barcode"], condition=~Q(barcode=""), name="shop_item_unique_barcode"),
            models.CheckConstraint(condition=Q(quantity__gte=0), name="shop_item_quantity_not_negative"),
        ]

    def save(self, *args, **kwargs):
        self.part_number_normalized = normalize_part_number(self.part_number)
        self.barcode = (self.barcode or "").strip()
        super().save(*args, **kwargs)
        if not self.code:
            self.code = f"AX{self.pk:05d}"
            ShopItem.objects.filter(pk=self.pk).update(code=self.code)

    @property
    def is_low(self) -> bool:
        return self.is_active and self.quantity <= self.reorder_level

    @property
    def scan_code(self) -> str:
        """What the label's barcode carries: the maker's barcode, or our own code."""
        return self.barcode or self.code or ""

    def __str__(self):
        return f"{self.name} ({self.code})"


class StockCount(models.Model):
    """Counting the shelves. Lines are filled in by scanning; applying sets stock to what was counted."""

    class Status(models.TextChoices):
        OPEN = "open", "In progress"
        APPLIED = "applied", "Applied"
        CANCELLED = "cancelled", "Cancelled"

    name = models.CharField(max_length=80, blank=True, help_text="e.g. Shelf A, or Full count Dec")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN, db_index=True)
    note = models.CharField(max_length=255, blank=True)
    started_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    applied_at = models.DateTimeField(null=True, blank=True)
    applied_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return self.name or f"Stock count {self.pk}"


class StockCountLine(models.Model):
    count = models.ForeignKey(StockCount, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, on_delete=models.CASCADE, related_name="+")
    counted = models.PositiveIntegerField(default=0)
    expected = models.IntegerField(null=True, blank=True, help_text="Stock on the system when the count was applied.")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]
        constraints = [models.UniqueConstraint(fields=["count", "item"], name="stock_count_line_once")]


class ShopStockMovement(models.Model):
    """Every change to a shop item's stock, with why. Never edited or deleted."""

    class Reason(models.TextChoices):
        OPENING = "opening", "Opening stock"
        RECEIVED = "received", "Received"
        SOLD = "sold", "Sold"
        RETURNED = "returned", "Customer return"
        DAMAGED = "damaged", "Damaged / lost"
        COUNT = "count", "Stock count"
        CORRECTION = "correction", "Correction"

    item = models.ForeignKey(ShopItem, on_delete=models.CASCADE, related_name="movements")
    change = models.IntegerField()
    quantity_after = models.IntegerField()
    reason = models.CharField(max_length=12, choices=Reason.choices)
    note = models.CharField(max_length=255, blank=True)
    stock_count = models.ForeignKey(StockCount, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]
