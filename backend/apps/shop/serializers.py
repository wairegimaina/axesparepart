from rest_framework import serializers

from apps.catalogue.models import Category, Product

from .models import ShopItem, ShopSettings, ShopStockMovement, StockCount, StockCountLine


class ShopSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = ShopSettings
        fields = [
            "name", "phone", "email", "address", "kra_pin", "receipt_width", "label_size", "label_show_price",
            "default_reorder_level", "vat_enabled", "vat_rate", "payment_details", "receipt_footer", "quote_valid_days",
            "agent_commission_percent", "loyalty_enabled", "loyalty_spend_per_point", "loyalty_point_value", "loyalty_min_redeem",
            "updated_at",
        ]
        read_only_fields = ["updated_at"]


class ShopItemSerializer(serializers.ModelSerializer):
    category_id = serializers.PrimaryKeyRelatedField(
        source="category", queryset=Category.objects.all(), required=False, allow_null=True,
    )
    category_name = serializers.SerializerMethodField()
    product_id = serializers.PrimaryKeyRelatedField(
        source="product", queryset=Product.objects.all(), required=False, allow_null=True,
    )
    product = serializers.SerializerMethodField()
    is_low = serializers.BooleanField(read_only=True)
    scan_code = serializers.CharField(read_only=True)
    opening_quantity = serializers.IntegerField(write_only=True, required=False, min_value=0, default=0)
    opening_store_quantity = serializers.IntegerField(write_only=True, required=False, min_value=0, default=0)
    packs = serializers.SerializerMethodField()
    store_packs = serializers.SerializerMethodField()
    reorder_level = serializers.IntegerField(required=False, min_value=0)

    class Meta:
        model = ShopItem
        fields = [
            "id", "code", "barcode", "scan_code", "name", "brand", "part_number", "category_id", "category_name",
            "product_id", "product", "fits", "location", "cost_price", "selling_price", "wholesale_price", "quantity", "store_quantity", "box_size", "carton_size",
            "packs", "store_packs", "reorder_level",
            "is_low", "notes", "is_active", "created_at", "updated_at", "opening_quantity", "opening_store_quantity",
        ]
        read_only_fields = ["code", "quantity", "store_quantity", "created_at", "updated_at"]
        # Barcode clashes get a clearer message in validate_barcode.
        validators = []
        extra_kwargs = {"barcode": {"validators": []}}

    def get_packs(self, obj):
        return obj.packs(obj.quantity)

    def get_store_packs(self, obj):
        return obj.packs(obj.store_quantity)

    def validate(self, data):
        box = data.get("box_size", getattr(self.instance, "box_size", None))
        carton = data.get("carton_size", getattr(self.instance, "carton_size", None))
        if carton and not box:
            raise serializers.ValidationError({"carton_size": "Say how many pieces are in a box first."})
        return data

    def get_category_name(self, obj):
        return str(obj.category) if obj.category_id else ""

    def get_product(self, obj):
        p = obj.product
        if p is None:
            return None
        img = next(iter(p.images.all()), None) if hasattr(p, "images") else None
        return {"id": p.id, "name": p.name, "slug": p.slug, "image": img.url if img else None}

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the part a name.")
        return value

    def validate_barcode(self, value):
        value = (value or "").strip()
        if value:
            clash = ShopItem.objects.filter(barcode=value).exclude(pk=getattr(self.instance, "pk", None)).first()
            if clash:
                raise serializers.ValidationError(f"Already used by {clash.name} ({clash.code}).")
            clash = ShopItem.objects.filter(code__iexact=value).exclude(pk=getattr(self.instance, "pk", None)).first()
            if clash:
                raise serializers.ValidationError(f"That's the shop code of {clash.name}.")
        return value


class MovementSerializer(serializers.ModelSerializer):
    reason_display = serializers.CharField(source="get_reason_display", read_only=True)
    user_name = serializers.SerializerMethodField()
    item = serializers.SerializerMethodField()

    class Meta:
        model = ShopStockMovement
        fields = ["id", "item", "place", "change", "quantity_after", "reason", "reason_display", "note", "user_name", "created_at"]

    def get_user_name(self, obj):
        return obj.user.full_name if obj.user_id else ""

    def get_item(self, obj):
        return {"id": obj.item_id, "name": obj.item.name, "code": obj.item.code}


class AdjustSerializer(serializers.Serializer):
    MODES = ("add", "remove", "set")
    mode = serializers.ChoiceField(choices=MODES)
    quantity = serializers.IntegerField(min_value=0)
    reason = serializers.ChoiceField(choices=ShopStockMovement.Reason.choices)
    note = serializers.CharField(required=False, allow_blank=True, max_length=255, default="")
    place = serializers.ChoiceField(choices=ShopStockMovement.Place.choices, default=ShopStockMovement.Place.SHOP)

    def validate(self, data):
        if data["mode"] != "set" and data["quantity"] == 0:
            raise serializers.ValidationError({"quantity": "Enter how many."})
        if data["reason"] == ShopStockMovement.Reason.MOVED:
            raise serializers.ValidationError({"reason": "Use Move stock to move between the store and the shop."})
        if data["reason"] == ShopStockMovement.Reason.OPENING:
            raise serializers.ValidationError({"reason": "Opening stock is set when the part is added."})
        return data


class CountLineSerializer(serializers.ModelSerializer):
    item = serializers.SerializerMethodField()
    system_quantity = serializers.SerializerMethodField()
    difference = serializers.SerializerMethodField()

    class Meta:
        model = StockCountLine
        fields = ["id", "item", "counted", "expected", "system_quantity", "difference", "updated_at"]

    def get_item(self, obj):
        i = obj.item
        return {"id": i.id, "name": i.name, "code": i.code, "barcode": i.barcode, "brand": i.brand,
                "part_number": i.part_number, "location": i.location}

    def get_system_quantity(self, obj):
        return obj.expected if obj.expected is not None else obj.item.quantity

    def get_difference(self, obj):
        return obj.counted - self.get_system_quantity(obj)


class StockCountSerializer(serializers.ModelSerializer):
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    started_by_name = serializers.SerializerMethodField()
    line_count = serializers.IntegerField(read_only=True, required=False)

    class Meta:
        model = StockCount
        fields = ["id", "name", "note", "status", "status_display", "started_by_name", "created_at", "applied_at", "line_count"]
        read_only_fields = ["status", "created_at", "applied_at"]

    def get_started_by_name(self, obj):
        return obj.started_by.full_name if obj.started_by_id else ""


class StockCountDetailSerializer(StockCountSerializer):
    lines = CountLineSerializer(many=True, read_only=True)

    class Meta(StockCountSerializer.Meta):
        fields = StockCountSerializer.Meta.fields + ["lines"]
