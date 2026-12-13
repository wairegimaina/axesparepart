from django.db import transaction
from django.db.models import Count, DecimalField, ExpressionWrapper, F, Q, Sum
from django.http import Http404, HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import generics, mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.catalogue.models import normalize_part_number
from apps.core.audit import audit
from .permissions import HideProfitFromStaff, IsShop  # noqa: F401

from . import importer, services
from .models import ShopItem, ShopSettings, ShopStockMovement, StockCount
from .serializers import (
    AdjustSerializer, MovementSerializer, ShopItemSerializer, ShopSettingsSerializer, StockCountDetailSerializer,
    StockCountSerializer,
)

R = ShopStockMovement.Reason
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class ShopSettingsView(APIView):
    """The owner changes settings; shop staff can read them (for printing)."""

    owner_only_writes = True

    permission_classes = [IsShop]

    def get(self, request):
        return Response(ShopSettingsSerializer(ShopSettings.load()).data)

    def patch(self, request):
        obj = ShopSettings.load()
        s = ShopSettingsSerializer(obj, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        s.save(updated_by=request.user)
        audit(request, "shop.settings_changed", obj, fields=sorted(request.data.keys()))
        return Response(s.data)


def search_items(qs, term: str):
    term = term.strip()
    if not term:
        return qs
    q = Q()
    for word in term.split():
        q &= (Q(name__icontains=word) | Q(brand__icontains=word) | Q(fits__icontains=word)
              | Q(location__iexact=word) | Q(category__name__icontains=word))
    normalized = normalize_part_number(term)
    if normalized:
        q |= Q(part_number_normalized__icontains=normalized)
    q |= Q(barcode=term) | Q(code__iexact=term)
    return qs.filter(q)


class ShopItemViewSet(viewsets.ModelViewSet):
    """
    The shop's parts. Filters: ?search=, ?status=active (default) | archived | all, ?low=1, ?in_store=1, ?category=<id>,
    ?ordering=name | -quantity | quantity | location | -updated_at | selling_price.
    Stock changes only through /adjust/ (or a stock count), so every change has a reason.
    """

    owner_only_actions = {"destroy", "import_file"}

    permission_classes = [IsShop]
    serializer_class = ShopItemSerializer
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    http_method_names = ["get", "post", "patch", "delete"]
    filter_backends = []  # filtering is done by hand below
    ORDERINGS = {"name", "-quantity", "quantity", "location", "-updated_at", "selling_price", "-selling_price", "code",
                 "store_quantity", "-store_quantity"}

    def get_queryset(self):
        qs = ShopItem.objects.select_related("category", "product").prefetch_related("product__images")
        if self.action != "list":
            return qs
        p = self.request.query_params
        state = p.get("status", "active")
        if state == "active":
            qs = qs.filter(is_active=True)
        elif state == "archived":
            qs = qs.filter(is_active=False)
        if p.get("low") in ("1", "true"):
            qs = qs.filter(is_active=True, quantity__lte=F("reorder_level"))
        if p.get("in_store") in ("1", "true"):
            qs = qs.filter(store_quantity__gt=0)
        if p.get("category"):
            qs = qs.filter(category_id=p["category"])
        qs = search_items(qs, p.get("search", ""))
        ordering = p.get("ordering", "name")
        return qs.order_by(ordering if ordering in self.ORDERINGS else "name", "id")

    def perform_create(self, serializer):
        opening = serializer.validated_data.pop("opening_quantity", 0)
        opening_store = serializer.validated_data.pop("opening_store_quantity", 0)
        if "reorder_level" not in serializer.validated_data:
            serializer.validated_data["reorder_level"] = ShopSettings.load().default_reorder_level
        with transaction.atomic():
            item = serializer.save(created_by=self.request.user)
            if opening:
                services.adjust(item, opening, R.OPENING, self.request.user)
            if opening_store:
                services.adjust(item, opening_store, R.OPENING, self.request.user, place=services.STORE)
        audit(self.request, "shop.item_added", item, name=item.name)

    def perform_update(self, serializer):
        serializer.validated_data.pop("opening_quantity", None)
        serializer.validated_data.pop("opening_store_quantity", None)
        item = serializer.save()
        audit(self.request, "shop.item_edited", item, fields=sorted(self.request.data.keys()))

    def destroy(self, request, *args, **kwargs):
        """Delete only parts that never moved after their opening stock; otherwise archive them."""
        item = self.get_object()
        if item.movements.exclude(reason=R.OPENING).exists():
            raise ValidationError("This part has stock history. Archive it instead, so the history stays.")
        audit(request, "shop.item_deleted", item, name=item.name, code=item.code)
        item.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def adjust(self, request, pk=None):
        item = self.get_object()
        s = AdjustSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        if d["mode"] == "set":
            services.set_quantity(item, d["quantity"], d["reason"], request.user, d["note"], place=d["place"])
        else:
            services.adjust(item, d["quantity"] if d["mode"] == "add" else -d["quantity"], d["reason"], request.user, d["note"],
                            place=d["place"])
        item.refresh_from_db()
        return Response(self.get_serializer(item).data)

    @action(detail=False, methods=["post"])
    def move(self, request):
        """Move stock between the store and the shop shelves.
        Body: {to: "shop" | "store", note?, lines: [{item_id, quantity}]} (quantity in pieces)."""
        d = request.data
        raw = d.get("lines") or []
        items = {i.id: i for i in ShopItem.objects.filter(id__in=[r.get("item_id") for r in raw if r.get("item_id")])}
        lines = []
        for n, r in enumerate(raw, start=1):
            item = items.get(int(r.get("item_id") or 0))
            if item is None:
                raise ValidationError({"lines": f"Line {n}: that part no longer exists."})
            try:
                qty = int(r.get("quantity") or 0)
            except (TypeError, ValueError):
                raise ValidationError({"lines": f"{item.name}: quantity must be a whole number."})
            lines.append((item, qty))
        moved = services.move(lines, d.get("to", services.SHOP), request.user, str(d.get("note") or "")[:200])
        for item, qty in lines:
            audit(request, "shop.stock_moved", item, to=d.get("to"), quantity=qty)
        return Response(self.get_serializer(ShopItem.objects.filter(id__in=[i.id for i in moved]), many=True).data)

    @action(detail=True, methods=["get"])
    def movements(self, request, pk=None):
        item = self.get_object()
        page = self.paginate_queryset(item.movements.select_related("user", "item"))
        return self.get_paginated_response(MovementSerializer(page, many=True).data)

    @action(detail=False, methods=["get"])
    def lookup(self, request):
        item = services.lookup(request.query_params.get("code", ""))
        if item is None:
            raise Http404("No part with that code.")
        return Response(self.get_serializer(item).data)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        active = ShopItem.objects.filter(is_active=True)
        money = DecimalField(max_digits=16, decimal_places=2)
        totals = active.aggregate(
            parts=Count("id"),
            units=Sum("quantity"),
            store_units=Sum("store_quantity"),
            cost_value=Sum(ExpressionWrapper((F("quantity") + F("store_quantity")) * F("cost_price"), output_field=money)),
            selling_value=Sum(ExpressionWrapper((F("quantity") + F("store_quantity")) * F("selling_price"), output_field=money)),
            low=Count("id", filter=Q(quantity__lte=F("reorder_level"))),
            out=Count("id", filter=Q(quantity=0)),
        )
        for k in ("cost_value", "selling_value"):
            totals[k] = f"{totals[k] or 0:.2f}"
        return Response({k: (v if v is not None else 0) for k, v in totals.items()})

    @action(detail=False, methods=["get"], url_path="import-template")
    def import_template(self, request):
        resp = HttpResponse(importer.build_template(), content_type=XLSX)
        resp["Content-Disposition"] = 'attachment; filename="shop-stock-template.xlsx"'
        return resp

    @action(detail=False, methods=["get"])
    def export(self, request):
        qs = ShopItem.objects.all() if request.query_params.get("status") == "all" else ShopItem.objects.filter(is_active=True)
        resp = HttpResponse(importer.build_export(qs.order_by("name")), content_type=XLSX)
        resp["Content-Disposition"] = f'attachment; filename="shop-stock-{timezone.localdate():%Y-%m-%d}.xlsx"'
        return resp

    @action(detail=False, methods=["post"], url_path="import")
    def import_file(self, request):
        upload = request.FILES.get("file")
        if not upload:
            raise ValidationError({"file": "Choose the filled-in Excel file."})
        if upload.size > 10 * 1024 * 1024:
            raise ValidationError({"file": "The file is larger than 10 MB."})
        dry_run = request.data.get("dry_run") in ("1", "true", True)
        result = importer.run_import(request.user, upload, dry_run=dry_run)
        if not dry_run:
            audit(request, "shop.imported", ShopSettings.load(), created=result["created"], updated=result["updated"])
        return Response(result)


class ShopMovementListView(generics.ListAPIView):
    """Every stock change in the shop, newest first. ?reason=, ?item=<id>."""

    permission_classes = [IsShop]
    serializer_class = MovementSerializer
    filter_backends = []

    def get_queryset(self):
        qs = ShopStockMovement.objects.select_related("item", "user")
        p = self.request.query_params
        if p.get("reason"):
            qs = qs.filter(reason=p["reason"])
        if p.get("item"):
            qs = qs.filter(item_id=p["item"])
        return qs


class StockCountViewSet(mixins.ListModelMixin, mixins.CreateModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):

    owner_only_actions = {"apply"}
    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = StockCount.objects.select_related("started_by").annotate(line_count=Count("lines"))
        if self.action == "retrieve":
            qs = qs.prefetch_related("lines__item")
        return qs

    def get_serializer_class(self):
        return StockCountDetailSerializer if self.action == "retrieve" else StockCountSerializer

    def perform_create(self, serializer):
        serializer.save(started_by=self.request.user)

    def _detail(self, count):
        return Response(StockCountDetailSerializer(self.get_queryset().get(pk=count.pk)).data)

    @action(detail=True, methods=["post"])
    def scan(self, request, pk=None):
        """Body: {code} adds one of the scanned part; {item_id, add} adds any amount (negative to undo)."""
        count = self.get_object()
        if request.data.get("item_id"):
            item = get_object_or_404(ShopItem, pk=request.data["item_id"])
        else:
            item = services.lookup(str(request.data.get("code", "")))
            if item is None:
                raise ValidationError({"code": f"No part with the code {request.data.get('code', '')!s}."})
        try:
            add = int(request.data.get("add", 1))
        except (TypeError, ValueError):
            raise ValidationError({"add": "Must be a whole number."})
        services.count_scan(count, item, add)
        return self._detail(count)

    @action(detail=True, methods=["post"], url_path="set")
    def set_line(self, request, pk=None):
        count = self.get_object()
        item = get_object_or_404(ShopItem, pk=request.data.get("item_id"))
        try:
            counted = int(request.data.get("counted"))
        except (TypeError, ValueError):
            raise ValidationError({"counted": "Must be a whole number."})
        if counted < 0:
            raise ValidationError({"counted": "Can't be negative."})
        services.count_set(count, item, counted)
        return self._detail(count)

    @action(detail=True, methods=["post"], url_path="remove")
    def remove_line(self, request, pk=None):
        count = self.get_object()
        services._check_open(count)
        count.lines.filter(item_id=request.data.get("item_id")).delete()
        return self._detail(count)

    @action(detail=True, methods=["post"])
    def apply(self, request, pk=None):
        count = services.apply_count(self.get_object(), request.user)
        audit(request, "shop.count_applied", count, lines=count.lines.count())
        return self._detail(count)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        count = self.get_object()
        services._check_open(count)
        count.status = StockCount.Status.CANCELLED
        count.save(update_fields=["status"])
        return self._detail(count)
