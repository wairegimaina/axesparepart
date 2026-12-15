"""
Website sales agents ("field agents" in the main admin): marketers who bring sales to the online shop.

They never touch My Shop stock (that is apps.shop's ShopAgent). An order is credited to an agent when:
- a customer orders through the agent's link (/?ref=CODE) or types the agent's code at checkout, or
- the agent signs in and places the order on the website for their customer.

The agent earns a % of the order's parts subtotal (delivery excluded) when the order completes.
"""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from apps.core.models import MarketplaceSettings, TimeStampedModel
from apps.payments.models import SupplierPayout


class Marketer(TimeStampedModel):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="marketer")
    code = models.CharField(max_length=20, unique=True, help_text="Referral code customers type or get in a link.")
    commission_rate = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True,
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))],
        help_text="% of the parts in orders they bring. Empty = the website agent % in Settings.")
    is_active = models.BooleanField(default=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                   related_name="+")

    class Meta:
        ordering = ["user__full_name", "id"]

    def __str__(self):
        return self.user.full_name or self.user.email

    @property
    def name(self) -> str:
        return str(self)

    @property
    def rate(self) -> Decimal:
        if self.commission_rate is not None:
            return self.commission_rate
        return MarketplaceSettings.load().marketer_commission_percent


class MarketerCommission(models.Model):
    """Earned once, when a credited order completes. Refunds after completion reduce it."""

    order = models.OneToOneField("orders.Order", on_delete=models.PROTECT, related_name="marketer_commission")
    marketer = models.ForeignKey(Marketer, on_delete=models.PROTECT, related_name="commissions")
    base_amount = models.DecimalField(max_digits=12, decimal_places=2, help_text="Parts subtotal the rate applies to.")
    rate_percent = models.DecimalField(max_digits=5, decimal_places=2, help_text="Rate when the order completed.")
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reversed_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    earned_at = models.DateTimeField(db_index=True)

    class Meta:
        ordering = ["-earned_at"]

    @property
    def net_amount(self):
        return self.amount - self.reversed_amount

    def __str__(self):
        return f"Agent commission {self.amount} to {self.marketer} for {self.order}"


class MarketerPayout(models.Model):
    marketer = models.ForeignKey(Marketer, on_delete=models.PROTECT, related_name="payouts")
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    method = models.CharField(max_length=20, choices=SupplierPayout.Method.choices, default=SupplierPayout.Method.CASH)
    reference = models.CharField(max_length=80, blank=True)
    note = models.CharField(max_length=255, blank=True)
    paid_at = models.DateTimeField()
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-paid_at"]

    def __str__(self):
        return f"Agent payout {self.amount} to {self.marketer}"
