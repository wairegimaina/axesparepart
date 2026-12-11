from django.contrib import admin

from .models import ShopItem, ShopSettings, ShopStockMovement, StockCount


@admin.register(ShopItem)
class ShopItemAdmin(admin.ModelAdmin):
    list_display = ["code", "name", "brand", "part_number", "quantity", "selling_price", "is_active"]
    search_fields = ["code", "name", "barcode", "part_number"]
    readonly_fields = ["quantity"]


admin.site.register(ShopSettings)
admin.site.register(StockCount)
admin.site.register(ShopStockMovement)


from .models import ShopCustomer, ShopPurchase, ShopReceipt, ShopSale, ShopSupplier, ShopSupplierPayment  # noqa: E402

for _m in (ShopCustomer, ShopSale, ShopReceipt, ShopSupplier, ShopPurchase, ShopSupplierPayment):
    admin.site.register(_m)
