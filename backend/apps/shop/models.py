"""
My Shop: the owner's own physical shop, run from the admin side.

Kept apart from supplier listings on purpose: shop stock, prices and sales are the
owner's private business and never show on the marketplace unless chosen later.
"""

import secrets
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models, transaction
from django.db.models import Q
from django.utils import timezone

from apps.catalogue.models import normalize_part_number
from apps.core.models import TimeStampedModel


def pack_text(pieces: int, box_size: int | None, carton_size: int | None) -> str:
    """Pieces in words, by pack: "3 cartons, 4 boxes, 2 pcs". Plain "12 pcs" for parts without boxes."""
    if not box_size or pieces <= 0:
        return f"{pieces} pc{'' if pieces == 1 else 's'}"
    out = []
    rest = pieces
    if carton_size:
        cartons, rest = divmod(rest, box_size * carton_size)
        if cartons:
            out.append(f"{cartons} carton{'' if cartons == 1 else 's'}")
    boxes, rest = divmod(rest, box_size)
    if boxes:
        out.append(f"{boxes} box{'' if boxes == 1 else 'es'}")
    if rest:
        out.append(f"{rest} pc{'' if rest == 1 else 's'}")
    return ", ".join(out)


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
    vat_enabled = models.BooleanField(default=False, help_text="Prices include VAT; documents show the VAT part.")
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("16.00"), validators=[MinValueValidator(0)])
    payment_details = models.TextField(blank=True, help_text="How to pay, printed on invoices: M-Pesa paybill/till, bank account.")
    receipt_footer = models.CharField(max_length=200, blank=True, default="Thank you for your business.")
    quote_valid_days = models.PositiveSmallIntegerField(default=14)
    agent_commission_percent = models.DecimalField(
        max_digits=5, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(0), MaxValueValidator(100)],
        help_text="Share of what a field agent sells that they earn, unless the agent has their own %.",
    )
    loyalty_enabled = models.BooleanField(default=True, help_text="Mechanics earn points on sales they bring.")
    loyalty_spend_per_point = models.DecimalField(
        max_digits=10, decimal_places=2, default=Decimal("100"), validators=[MinValueValidator(Decimal("1"))],
        help_text="KES of sale for one point, e.g. 100 = 1 point for every KES 100.",
    )
    loyalty_point_value = models.DecimalField(
        max_digits=8, decimal_places=2, default=Decimal("1"), validators=[MinValueValidator(0)],
        help_text="KES paid out for one point.",
    )
    loyalty_min_redeem = models.PositiveIntegerField(default=100, help_text="Fewest points a mechanic can cash out at once.")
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
    selling_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(0)],
                                        help_text="Retail price.")
    wholesale_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True, validators=[MinValueValidator(0)],
                                          help_text="Price for wholesale customers. Empty = same as retail.")
    quantity = models.IntegerField(default=0, help_text="Pieces on the shop shelves (what counter sales take from).")
    store_quantity = models.IntegerField(default=0, help_text="Pieces in the store (back room), still in their boxes.")
    box_size = models.PositiveIntegerField(null=True, blank=True, help_text="Pieces in one box. Empty = sold as pieces only.")
    carton_size = models.PositiveIntegerField(null=True, blank=True, help_text="Boxes in one carton. Empty = no cartons.")
    reorder_level = models.PositiveIntegerField(default=0)
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["name", "id"]
        constraints = [
            models.UniqueConstraint(fields=["barcode"], condition=~Q(barcode=""), name="shop_item_unique_barcode"),
            models.CheckConstraint(condition=Q(quantity__gte=0), name="shop_item_quantity_not_negative"),
            models.CheckConstraint(condition=Q(store_quantity__gte=0), name="shop_item_store_quantity_not_negative"),
            models.CheckConstraint(condition=Q(box_size__isnull=True) | Q(box_size__gte=1), name="shop_item_box_size_positive"),
            models.CheckConstraint(condition=Q(carton_size__isnull=True) | (Q(carton_size__gte=1) & Q(box_size__isnull=False)),
                                   name="shop_item_carton_needs_box"),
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
    def carton_pieces(self) -> int | None:
        return self.box_size * self.carton_size if self.box_size and self.carton_size else None

    def packs(self, pieces: int) -> str:
        """Pieces in words, by pack: "3 cartons, 4 boxes, 2 pcs"."""
        return pack_text(pieces, self.box_size, self.carton_size)

    def price(self, wholesale=False) -> Decimal:
        """The shop price for this kind of sale: wholesale if asked and set, otherwise retail."""
        return self.wholesale_price if wholesale and self.wholesale_price is not None else self.selling_price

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
        CANCELLED = "cancelled", "Sale cancelled"
        UNRECEIVED = "unreceived", "Delivery cancelled"
        LOADED = "loaded", "Given to agent"
        UNLOADED = "unloaded", "Returned by agent"
        SENT_BACK = "sent_back", "Sent back to supplier"
        MOVED = "moved", "Moved between store and shop"

    class Place(models.TextChoices):
        SHOP = "shop", "Shop"
        STORE = "store", "Store"

    item = models.ForeignKey(ShopItem, on_delete=models.CASCADE, related_name="movements")
    place = models.CharField(max_length=5, choices=Place.choices, default=Place.SHOP, help_text="Which stock changed.")
    change = models.IntegerField()
    quantity_after = models.IntegerField()
    reason = models.CharField(max_length=12, choices=Reason.choices)
    note = models.CharField(max_length=255, blank=True)
    stock_count = models.ForeignKey(StockCount, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]


def new_token() -> str:
    """Unguessable id for a document's share link (WhatsApp)."""
    return secrets.token_urlsafe(16)


class DocumentCounter(models.Model):
    """Gap-free numbers per document type and year: INV-2026-00001."""

    prefix = models.CharField(max_length=10)
    year = models.PositiveSmallIntegerField()
    last = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["prefix", "year"], name="document_counter_once")]

    @classmethod
    def next(cls, prefix: str) -> str:
        year = timezone.localdate().year
        with transaction.atomic():
            cls.objects.get_or_create(prefix=prefix, year=year)
            row = cls.objects.select_for_update().get(prefix=prefix, year=year)
            row.last += 1
            row.save(update_fields=["last"])
        return f"{prefix}-{year}-{row.last:05d}"


class ShopCustomer(TimeStampedModel):
    """Someone who buys from the shop: a mechanic, a garage, a regular. Walk-ins don't need one."""

    name = models.CharField(max_length=150)
    business_name = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, blank=True, db_index=True)
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    kra_pin = models.CharField("KRA PIN", max_length=20, blank=True)
    credit_limit = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(0)],
        help_text="Most they may owe at once. 0 = no credit; they pay in full.",
    )
    payment_terms_days = models.PositiveSmallIntegerField(default=30, help_text="Days to pay a credit sale.")
    is_wholesale = models.BooleanField(default=False, help_text="Sales and quotations for them start at wholesale prices.")
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    share_token = models.CharField(max_length=32, null=True, blank=True, unique=True, editable=False,
                                   help_text="For the statement link sent by WhatsApp. Made the first time it's shared.")

    class Meta:
        ordering = ["name", "id"]

    def __str__(self):
        return self.business_name or self.name

    def balance(self) -> Decimal:
        """What they owe now: unpaid parts of their sales."""
        agg = self.sales.filter(status=ShopSale.Status.COMPLETED).aggregate(
            t=models.Sum("total"), p=models.Sum("amount_paid"))
        return (agg["t"] or Decimal("0")) - (agg["p"] or Decimal("0"))


class PaymentMethod(models.TextChoices):
    CASH = "cash", "Cash"
    MPESA = "mpesa", "M-Pesa"
    BANK = "bank", "Bank transfer"
    CHEQUE = "cheque", "Cheque"
    OTHER = "other", "Other"


class ShopSale(TimeStampedModel):
    """A sale, which is also its invoice. Never edited after it's made; cancelling puts the stock back."""

    class Status(models.TextChoices):
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    number = models.CharField(max_length=20, unique=True)
    token = models.CharField(max_length=32, unique=True, default=new_token, editable=False)
    customer = models.ForeignKey(ShopCustomer, null=True, blank=True, on_delete=models.PROTECT, related_name="sales")
    customer_name = models.CharField(max_length=150, blank=True, help_text="For walk-ins, or as it was at the time.")
    customer_phone = models.CharField(max_length=20, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.COMPLETED, db_index=True)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    discount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    total = models.DecimalField(max_digits=12, decimal_places=2)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"))
    wholesale = models.BooleanField(default=False, help_text="Priced from the wholesale price list.")
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    cost_total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    due_date = models.DateField(null=True, blank=True)
    notes = models.CharField(max_length=500, blank=True)
    sold_at = models.DateTimeField(default=timezone.now, db_index=True)
    sold_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    cancel_reason = models.CharField(max_length=255, blank=True)
    load = models.ForeignKey("AgentLoad", null=True, blank=True, on_delete=models.PROTECT, related_name="sales",
                             help_text="Sold by a field agent from this load of stock.")
    client_ref = models.CharField(max_length=40, null=True, blank=True, unique=True,
                                  help_text="Id from the agent's phone, so a sale sent twice is only saved once.")
    returned_total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"),
                                         help_text="Value of parts brought back. Already taken off total.")
    mechanic = models.ForeignKey("ShopMechanic", null=True, blank=True, on_delete=models.PROTECT, related_name="sales",
                                 help_text="The mechanic (fundi) who brought this sale. Earns loyalty points.")
    mechanic_points = models.IntegerField(default=0, help_text="Points the mechanic earned (less any returns).")
    points_spend = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True,
                                       help_text="KES per point when it was sold, so returns take back the right number.")

    class Meta:
        ordering = ["-sold_at", "-id"]

    def __str__(self):
        return self.number

    @property
    def balance(self) -> Decimal:
        return Decimal("0") if self.status == self.Status.CANCELLED else max(self.total - self.amount_paid, Decimal("0"))

    @property
    def payment_status(self) -> str:
        if self.status == self.Status.CANCELLED:
            return "cancelled"
        if self.amount_paid >= self.total:
            return "paid"
        if self.due_date and self.due_date < timezone.localdate():
            return "overdue"
        return "part_paid" if self.amount_paid > 0 else "unpaid"

    @property
    def vat_amount(self) -> Decimal:
        if not self.vat_rate:
            return Decimal("0")
        return (self.total * self.vat_rate / (100 + self.vat_rate)).quantize(Decimal("0.01"))

    @property
    def display_customer(self) -> str:
        return str(self.customer) if self.customer_id else (self.customer_name or "Walk-in customer")


class ShopSaleLine(models.Model):
    sale = models.ForeignKey(ShopSale, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    description = models.CharField(max_length=255)
    part_number = models.CharField(max_length=80, blank=True)
    quantity = models.PositiveIntegerField()
    list_price = models.DecimalField(max_digits=12, decimal_places=2, help_text="The shop price at the time.")
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, help_text="What was charged.")
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    line_total = models.DecimalField(max_digits=12, decimal_places=2)
    returned_quantity = models.PositiveIntegerField(default=0)
    from_store = models.BooleanField(default=False, help_text="Taken from the store (whole boxes), not the shop shelves.")

    class Meta:
        ordering = ["id"]


class ShopReceipt(models.Model):
    """Money received. One receipt can pay several invoices (see allocations)."""

    number = models.CharField(max_length=20, unique=True)
    token = models.CharField(max_length=32, unique=True, default=new_token, editable=False)
    customer = models.ForeignKey(ShopCustomer, null=True, blank=True, on_delete=models.PROTECT, related_name="receipts")
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    method = models.CharField(max_length=10, choices=PaymentMethod.choices)
    reference = models.CharField(max_length=80, blank=True, help_text="M-Pesa code, bank reference, cheque number.")
    tendered = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True, help_text="Cash handed over, for change.")
    note = models.CharField(max_length=255, blank=True)
    received_at = models.DateTimeField(default=timezone.now, db_index=True)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    void_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-received_at", "-id"]

    def __str__(self):
        return self.number

    @property
    def change(self) -> Decimal | None:
        return self.tendered - self.amount if self.tendered is not None and self.tendered > self.amount else None


class ShopReceiptAllocation(models.Model):
    receipt = models.ForeignKey(ShopReceipt, on_delete=models.CASCADE, related_name="allocations")
    sale = models.ForeignKey(ShopSale, on_delete=models.PROTECT, related_name="allocations")
    amount = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        ordering = ["id"]


class ShopQuotation(TimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "open", "Open"
        ACCEPTED = "accepted", "Accepted"
        DECLINED = "declined", "Declined"
        CONVERTED = "converted", "Turned into a sale"

    number = models.CharField(max_length=20, unique=True)
    token = models.CharField(max_length=32, unique=True, default=new_token, editable=False)
    customer = models.ForeignKey(ShopCustomer, null=True, blank=True, on_delete=models.PROTECT, related_name="quotations")
    customer_name = models.CharField(max_length=150, blank=True)
    customer_phone = models.CharField(max_length=20, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN, db_index=True)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    discount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    total = models.DecimalField(max_digits=12, decimal_places=2)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"))
    wholesale = models.BooleanField(default=False, help_text="Priced from the wholesale price list.")
    valid_until = models.DateField()
    notes = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    sale = models.OneToOneField(ShopSale, null=True, blank=True, on_delete=models.SET_NULL, related_name="quotation")

    class Meta:
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return self.number

    @property
    def is_expired(self) -> bool:
        return self.status == self.Status.OPEN and self.valid_until < timezone.localdate()

    @property
    def display_customer(self) -> str:
        return str(self.customer) if self.customer_id else (self.customer_name or "Customer")

    @staticmethod
    def default_valid_until():
        return timezone.localdate() + timedelta(days=ShopSettings.load().quote_valid_days)


class ShopQuotationLine(models.Model):
    quotation = models.ForeignKey(ShopQuotation, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    description = models.CharField(max_length=255)
    part_number = models.CharField(max_length=80, blank=True)
    quantity = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    line_total = models.DecimalField(max_digits=12, decimal_places=2)
    from_store = models.BooleanField(default=False)

    class Meta:
        ordering = ["id"]


class ShopSupplier(TimeStampedModel):
    """A business the shop buys parts from."""

    name = models.CharField(max_length=150)
    contact_person = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    kra_pin = models.CharField("KRA PIN", max_length=20, blank=True)
    payment_terms_days = models.PositiveSmallIntegerField(default=30, help_text="Days we get to pay their bills.")
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["name", "id"]

    def __str__(self):
        return self.name


class ShopPurchase(TimeStampedModel):
    """Stock received from a supplier, which is also their bill to us."""

    class Status(models.TextChoices):
        COMPLETED = "completed", "Received"
        CANCELLED = "cancelled", "Cancelled"

    number = models.CharField(max_length=20, unique=True)
    supplier = models.ForeignKey(ShopSupplier, on_delete=models.PROTECT, related_name="purchases")
    supplier_ref = models.CharField(max_length=60, blank=True, help_text="Their invoice or delivery note number.")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.COMPLETED, db_index=True)
    received_on = models.DateField(default=timezone.localdate, db_index=True)
    total = models.DecimalField(max_digits=12, decimal_places=2)
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    due_date = models.DateField(null=True, blank=True)
    notes = models.CharField(max_length=500, blank=True)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    cancel_reason = models.CharField(max_length=255, blank=True)
    returned_total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"),
                                         help_text="Value of parts sent back. Already taken off total.")
    order = models.ForeignKey("ShopPurchaseOrder", null=True, blank=True, on_delete=models.SET_NULL, related_name="deliveries")

    class Meta:
        ordering = ["-received_on", "-id"]

    def __str__(self):
        return self.number

    @property
    def balance(self) -> Decimal:
        return Decimal("0") if self.status == self.Status.CANCELLED else max(self.total - self.amount_paid, Decimal("0"))

    @property
    def payment_status(self) -> str:
        if self.status == self.Status.CANCELLED:
            return "cancelled"
        if self.amount_paid >= self.total:
            return "paid"
        if self.due_date and self.due_date < timezone.localdate():
            return "overdue"
        return "part_paid" if self.amount_paid > 0 else "unpaid"


class ShopPurchaseLine(models.Model):
    purchase = models.ForeignKey(ShopPurchase, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, on_delete=models.PROTECT, related_name="purchase_lines")
    quantity = models.PositiveIntegerField()
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2)
    line_total = models.DecimalField(max_digits=12, decimal_places=2)
    returned_quantity = models.PositiveIntegerField(default=0)
    order_line = models.ForeignKey("ShopPurchaseOrderLine", null=True, blank=True, on_delete=models.SET_NULL, related_name="received_lines")
    to_store = models.BooleanField(default=False, help_text="Went into the store, not onto the shop shelves.")

    class Meta:
        ordering = ["id"]


class ShopSupplierReturn(models.Model):
    """Parts sent back to a supplier from a delivery. Takes the value off their bill; anything we
    had already paid beyond the new total comes back as a refund or as credit on another bill."""

    class Settle(models.TextChoices):
        CASH = "cash", "Cash"
        MPESA = "mpesa", "M-Pesa"
        BANK = "bank", "Bank transfer"
        CHEQUE = "cheque", "Cheque"
        OTHER = "other", "Other"
        CREDIT = "credit", "Credit on another bill"

    number = models.CharField(max_length=20, unique=True)
    purchase = models.ForeignKey(ShopPurchase, on_delete=models.PROTECT, related_name="returns")
    supplier = models.ForeignKey(ShopSupplier, on_delete=models.PROTECT, related_name="returns")
    value = models.DecimalField(max_digits=12, decimal_places=2)
    refund_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    refund_method = models.CharField(max_length=10, choices=Settle.choices, blank=True)
    refund_reference = models.CharField(max_length=80, blank=True)
    credit_payment = models.OneToOneField("ShopSupplierPayment", null=True, blank=True, on_delete=models.PROTECT, related_name="from_return")
    reason = models.CharField(max_length=255)
    returned_at = models.DateTimeField(default=timezone.now, db_index=True)
    returned_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-returned_at", "-id"]

    def __str__(self):
        return self.number


class ShopSupplierReturnLine(models.Model):
    ret = models.ForeignKey(ShopSupplierReturn, on_delete=models.CASCADE, related_name="lines")
    purchase_line = models.ForeignKey(ShopPurchaseLine, on_delete=models.PROTECT, related_name="return_lines")
    quantity = models.PositiveIntegerField()
    value = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        ordering = ["id"]


class ShopPurchaseOrder(TimeStampedModel):
    """What we asked a supplier for. Sent by WhatsApp or printed; deliveries are received against it."""

    class Status(models.TextChoices):
        OPEN = "open", "Waiting for delivery"
        RECEIVED = "received", "Received"
        CANCELLED = "cancelled", "Closed"

    number = models.CharField(max_length=20, unique=True)
    token = models.CharField(max_length=32, unique=True, default=new_token, editable=False)
    supplier = models.ForeignKey(ShopSupplier, on_delete=models.PROTECT, related_name="orders")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN, db_index=True)
    expected_on = models.DateField(null=True, blank=True)
    total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    notes = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return self.number


class ShopPurchaseOrderLine(models.Model):
    order = models.ForeignKey(ShopPurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    description = models.CharField(max_length=255)
    part_number = models.CharField(max_length=80, blank=True)
    quantity = models.PositiveIntegerField()
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), help_text="Price we expect to pay.")
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))

    class Meta:
        ordering = ["id"]


class ShopSupplierPayment(models.Model):
    """Money we paid a supplier. Clears their bills, oldest first, unless it's for one bill."""

    number = models.CharField(max_length=20, unique=True)
    supplier = models.ForeignKey(ShopSupplier, on_delete=models.PROTECT, related_name="payments")
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    method = models.CharField(max_length=10, choices=PaymentMethod.choices)
    reference = models.CharField(max_length=80, blank=True)
    note = models.CharField(max_length=255, blank=True)
    paid_at = models.DateTimeField(default=timezone.now, db_index=True)
    paid_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    void_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-paid_at", "-id"]

    def __str__(self):
        return self.number


class ShopSupplierPaymentAllocation(models.Model):
    payment = models.ForeignKey(ShopSupplierPayment, on_delete=models.CASCADE, related_name="allocations")
    purchase = models.ForeignKey(ShopPurchase, on_delete=models.PROTECT, related_name="allocations")
    amount = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        ordering = ["id"]


# ---------- field agents ----------

class ShopAgent(TimeStampedModel):
    """A field sales agent: takes stock out for the day, sells from the phone app, brings the rest back."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="shop_agent")
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, validators=[MinValueValidator(0)],
                                          help_text="% of what they sell. Empty = the field agent % in Shop settings.")
    can_discount = models.BooleanField(default=False)
    max_discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"),
                                               validators=[MinValueValidator(0)])
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["user__full_name", "id"]

    def __str__(self):
        return self.user.full_name or self.user.email

    @property
    def name(self) -> str:
        return str(self)

    @property
    def rate(self) -> Decimal:
        """The commission % they earn now: their own, or the one in Shop settings."""
        if self.commission_rate is not None:
            return self.commission_rate
        return ShopSettings.load().agent_commission_percent


class AgentLoad(TimeStampedModel):
    """
    Stock an agent takes out. Out -> (agent says what's left) -> checked in at the shop by staff,
    who count what came back and the cash. Anything missing is a shortage and the load is flagged.
    """

    class Status(models.TextChoices):
        OUT = "out", "Out selling"
        SUBMITTED = "submitted", "Back, waiting for check-in"
        CLOSED = "closed", "Checked in"
        CANCELLED = "cancelled", "Cancelled"

    number = models.CharField(max_length=20, unique=True)
    agent = models.ForeignKey(ShopAgent, on_delete=models.PROTECT, related_name="loads")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OUT, db_index=True)
    issued_at = models.DateTimeField(default=timezone.now, db_index=True)
    issued_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    notes = models.CharField(max_length=500, blank=True)
    # The agent's end-of-day report.
    submitted_at = models.DateTimeField(null=True, blank=True)
    agent_cash = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True, help_text="Cash the agent says they have.")
    agent_note = models.CharField(max_length=500, blank=True)
    # Check-in at the shop.
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    sales_total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    cash_expected = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    cash_received = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    cash_short = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    stock_short_value = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    commission = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"))
    flagged = models.BooleanField(default=False, db_index=True)
    check_note = models.CharField(max_length=500, blank=True)

    class Meta:
        ordering = ["-issued_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["agent"], condition=Q(status__in=["out", "submitted"]), name="one_open_load_per_agent"),
        ]

    def __str__(self):
        return self.number


class AgentLoadLine(models.Model):
    load = models.ForeignKey(AgentLoad, on_delete=models.CASCADE, related_name="lines")
    item = models.ForeignKey(ShopItem, on_delete=models.PROTECT, related_name="load_lines")
    quantity_out = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, help_text="Selling price when it went out.")
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    agent_returned = models.PositiveIntegerField(null=True, blank=True, help_text="What the agent says is left.")
    quantity_sold = models.PositiveIntegerField(default=0, help_text="Set at check-in.")
    quantity_returned = models.PositiveIntegerField(default=0, help_text="Counted at the shop at check-in.")
    quantity_short = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["id"]
        constraints = [models.UniqueConstraint(fields=["load", "item"], name="one_line_per_item_per_load")]


class AgentPayout(models.Model):
    """Commission paid to an agent."""

    number = models.CharField(max_length=20, unique=True)
    agent = models.ForeignKey(ShopAgent, on_delete=models.PROTECT, related_name="payouts")
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    method = models.CharField(max_length=10, choices=PaymentMethod.choices)
    reference = models.CharField(max_length=80, blank=True)
    note = models.CharField(max_length=255, blank=True)
    paid_at = models.DateTimeField(default=timezone.now, db_index=True)
    paid_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    voided_at = models.DateTimeField(null=True, blank=True)
    void_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-paid_at", "-id"]


# ---------- expenses ----------

class ShopExpense(TimeStampedModel):
    """Money the shop spends that isn't stock: rent, wages, transport… Used for net profit."""

    class Category(models.TextChoices):
        RENT = "rent", "Rent"
        WAGES = "wages", "Wages and salaries"
        TRANSPORT = "transport", "Transport and fuel"
        UTILITIES = "utilities", "Electricity, water, internet"
        AIRTIME = "airtime", "Airtime and phone"
        LICENCES = "licences", "Licences and fees"
        REPAIRS = "repairs", "Repairs"
        MARKETING = "marketing", "Marketing"
        BANK = "bank", "Bank and M-Pesa charges"
        TAX = "tax", "Taxes"
        OTHER = "other", "Other"

    spent_on = models.DateField(default=timezone.localdate, db_index=True)
    category = models.CharField(max_length=12, choices=Category.choices, default=Category.OTHER, db_index=True)
    description = models.CharField(max_length=255)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    method = models.CharField(max_length=10, choices=PaymentMethod.choices, default=PaymentMethod.CASH)
    reference = models.CharField(max_length=80, blank=True)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-spent_on", "-id"]

    def __str__(self):
        return f"{self.spent_on} {self.description} {self.amount}"


class ShopReturn(models.Model):
    """Parts a customer brought back from a sale (a credit note). Takes the value off the sale; money
    already paid beyond the new total is paid back (the refund)."""

    number = models.CharField(max_length=20, unique=True)
    sale = models.ForeignKey(ShopSale, on_delete=models.PROTECT, related_name="returns")
    customer = models.ForeignKey(ShopCustomer, null=True, blank=True, on_delete=models.PROTECT, related_name="returns")
    value = models.DecimalField(max_digits=12, decimal_places=2, help_text="Taken off the sale (after its discount).")
    cost_back = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), help_text="Cost of parts put back on the shelf.")
    refund_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    refund_method = models.CharField(max_length=10, choices=PaymentMethod.choices, blank=True)
    refund_reference = models.CharField(max_length=80, blank=True)
    reason = models.CharField(max_length=255)
    returned_at = models.DateTimeField(default=timezone.now, db_index=True)
    returned_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-returned_at", "-id"]

    def __str__(self):
        return self.number


class ShopReturnLine(models.Model):
    ret = models.ForeignKey(ShopReturn, on_delete=models.CASCADE, related_name="lines")
    sale_line = models.ForeignKey(ShopSaleLine, on_delete=models.PROTECT, related_name="return_lines")
    quantity = models.PositiveIntegerField()
    restock = models.BooleanField(default=True, help_text="Back on the shelf. False when damaged and thrown away.")
    value = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        ordering = ["id"]


class CashUp(models.Model):
    """End of day at the counter: the cash that should be there against the cash counted."""

    day = models.DateField(unique=True)
    opening = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), help_text="Cash in the till at the start of the day.")
    cash_in = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    cash_out = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    expected = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    counted = models.DecimalField(max_digits=12, decimal_places=2)
    difference = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), help_text="Counted minus expected: below 0 is short.")
    taken_out = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"), help_text="Banked or taken by the owner after counting.")
    mpesa_expected = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    mpesa_checked = models.BooleanField(default=False, help_text="M-Pesa statement matches.")
    breakdown = models.JSONField(default=dict)
    note = models.CharField(max_length=500, blank=True)
    closed_at = models.DateTimeField(default=timezone.now)
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["-day"]

    @property
    def left_in_till(self) -> Decimal:
        return self.counted - self.taken_out


# ---------- mechanic loyalty ----------

class ShopMechanic(TimeStampedModel):
    """A local mechanic (fundi) who brings customers. Earns loyalty points on those sales, paid out in money."""

    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20, blank=True, db_index=True)
    garage = models.CharField(max_length=150, blank=True, help_text="Garage or where they work.")
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["name", "id"]
        constraints = [models.UniqueConstraint(fields=["phone"], condition=~Q(phone=""), name="shop_mechanic_unique_phone")]

    def __str__(self):
        return self.name

    def points(self) -> int:
        """Points they have now: earned on completed sales, less what was paid out."""
        earned = self.sales.filter(status=ShopSale.Status.COMPLETED).aggregate(p=models.Sum("mechanic_points"))["p"] or 0
        paid = self.payouts.filter(voided_at__isnull=True).aggregate(p=models.Sum("points"))["p"] or 0
        return earned - paid


class MechanicPayout(models.Model):
    """Points cashed out: money paid to a mechanic."""

    number = models.CharField(max_length=20, unique=True)
    mechanic = models.ForeignKey(ShopMechanic, on_delete=models.PROTECT, related_name="payouts")
    points = models.PositiveIntegerField()
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    method = models.CharField(max_length=10, choices=PaymentMethod.choices)
    reference = models.CharField(max_length=80, blank=True)
    note = models.CharField(max_length=255, blank=True)
    paid_at = models.DateTimeField(default=timezone.now, db_index=True)
    paid_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    voided_at = models.DateTimeField(null=True, blank=True)
    void_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-paid_at", "-id"]

    def __str__(self):
        return self.number
