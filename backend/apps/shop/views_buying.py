from collections import defaultdict
from datetime import datetime, time

from django.db.models import F, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from apps.core.audit import audit
from .permissions import HideProfitFromStaff, IsShop  # noqa: F401

from . import buying
from . import documents
from .models import ShopItem, ShopPurchase, ShopPurchaseOrder, ShopSupplier, ShopSupplierPayment, ShopSupplierReturn
from .views_sales import MONEY, ZERO

fmt = lambda v: f"{v:.2f}"  # noqa: E731


def _day_range(qs, request, field):
    p = request.query_params
    if d := parse_date(p.get("from", "") or ""):
        qs = qs.filter(**{f"{field}__gte": d})
    if d := parse_date(p.get("to", "") or ""):
        qs = qs.filter(**{f"{field}__lte": d})
    return qs


def with_balance(qs):
    done = Q(purchases__status=ShopPurchase.Status.COMPLETED)
    return qs.annotate(balance=Coalesce(Sum("purchases__total", filter=done), Value(ZERO), output_field=MONEY)
                       - Coalesce(Sum("purchases__amount_paid", filter=done), Value(ZERO), output_field=MONEY))


# ---------- suppliers ----------

class SupplierSerializer(serializers.ModelSerializer):
    balance = serializers.DecimalField(max_digits=14, decimal_places=2, read_only=True)

    class Meta:
        model = ShopSupplier
        fields = ["id", "name", "contact_person", "phone", "email", "address", "kra_pin", "payment_terms_days", "notes",
                  "is_active", "balance", "created_at"]
        read_only_fields = ["created_at"]

    def validate_name(self, v):
        v = v.strip()
        if not v:
            raise serializers.ValidationError("Enter a name.")
        if ShopSupplier.objects.filter(name__iexact=v).exclude(pk=getattr(self.instance, "pk", None)).exists():
            raise serializers.ValidationError("A supplier with this name already exists.")
        return v


class ShopSupplierViewSet(viewsets.ModelViewSet):
    """?search=, ?status=active|archived|all, ?owing=1."""

    owner_only_actions = {"destroy", "pay", "statement", "payables"}

    permission_classes = [IsShop]
    serializer_class = SupplierSerializer
    http_method_names = ["get", "post", "patch", "delete"]
    filter_backends = []

    def get_queryset(self):
        qs = with_balance(ShopSupplier.objects.all())
        if self.action != "list":
            return qs
        p = self.request.query_params
        state = p.get("status", "active")
        if state != "all":
            qs = qs.filter(is_active=state == "active")
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(name__icontains=term) | Q(contact_person__icontains=term) | Q(phone__icontains=term.replace(" ", "")))
        if p.get("owing") in ("1", "true"):
            return qs.filter(balance__gt=0).order_by("-balance", "name")
        return qs.order_by("name", "id")

    def perform_create(self, serializer):
        s = serializer.save(created_by=self.request.user)
        audit(self.request, "shop.supplier_added", s, name=s.name)

    def perform_update(self, serializer):
        s = serializer.save()
        audit(self.request, "shop.supplier_edited", s, fields=sorted(self.request.data.keys()))

    def destroy(self, request, *args, **kwargs):
        s = self.get_object()
        if s.purchases.exists() or s.payments.exists():
            raise ValidationError("This supplier has deliveries or payments. Archive them instead.")
        s.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        """Pay the supplier; clears their oldest unpaid deliveries first."""
        s = self.get_object()
        d = request.data
        pmt = buying.pay_supplier(user=request.user, supplier=s, amount=d.get("amount"), method=d.get("method", ""),
                                  reference=d.get("reference", ""), note=d.get("note", ""))
        audit(request, "shop.supplier_paid", pmt, amount=str(pmt.amount), supplier=s.pk)
        return Response(SupplierPaymentSerializer(pmt).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def statement(self, request, pk=None):
        """Deliveries (we owe more) and payments (we owe less), oldest first, with a running balance."""
        s = self.get_object()
        start = parse_date(request.query_params.get("from", "") or "")
        tz = timezone.get_current_timezone()
        rows = []
        for p in s.purchases.filter(status=ShopPurchase.Status.COMPLETED):
            rows.append({"date": datetime.combine(p.received_on, time.min, tz), "kind": "delivery", "number": p.number, "id": p.id,
                         "description": "Delivery" + (f", their invoice {p.supplier_ref}" if p.supplier_ref else "")
                         + (f" (due {p.due_date:%d %b %Y})" if p.due_date else ""),
                         "debit": p.total + p.returned_total, "credit": ZERO})
        for rt in s.returns.filter(purchase__status=ShopPurchase.Status.COMPLETED).select_related("purchase"):
            rows.append({"date": rt.returned_at, "kind": "return", "number": rt.number, "id": rt.purchase_id,
                         "description": f"Parts sent back from {rt.purchase.number}", "debit": ZERO, "credit": rt.value})
            if rt.refund_amount:
                rows.append({"date": rt.returned_at, "kind": "refund", "number": rt.number, "id": rt.purchase_id,
                             "description": "Credit put on other bills" if rt.refund_method == "credit"
                             else f"They paid back, {rt.get_refund_method_display()}" + (f" {rt.refund_reference}" if rt.refund_reference else ""),
                             "debit": rt.refund_amount, "credit": ZERO})
        for pm in s.payments.filter(voided_at__isnull=True):
            rows.append({"date": pm.paid_at, "kind": "payment", "number": pm.number, "id": pm.id,
                         "description": f"Paid, {pm.get_method_display()}" + (f" {pm.reference}" if pm.reference else ""),
                         "debit": ZERO, "credit": pm.amount})
        rows.sort(key=lambda x: (x["date"], {"delivery": 0, "return": 1, "refund": 2}.get(x["kind"], 3)))
        opening = ZERO
        if start:
            cut = datetime.combine(start, time.min, tz)
            opening = sum((x["debit"] - x["credit"] for x in rows if x["date"] < cut), ZERO)
            rows = [x for x in rows if x["date"] >= cut]
        bal = opening
        for x in rows:
            bal += x["debit"] - x["credit"]
            x["balance"] = bal
        return Response({
            "supplier": SupplierSerializer(self.get_queryset().get(pk=s.pk)).data, "opening": fmt(opening), "closing": fmt(bal),
            "entries": [{**x, "debit": fmt(x["debit"]), "credit": fmt(x["credit"]), "balance": fmt(x["balance"])} for x in rows],
        })

    @action(detail=False, methods=["get"])
    def payables(self, request):
        """What the shop owes, per supplier, by how old the delivery is; and how much of that is still on the shelves."""
        today = timezone.localdate()
        buckets = ("0_30", "31_60", "61_90", "90_plus")
        per = defaultdict(lambda: {b: ZERO for b in buckets} | {"total": ZERO, "overdue": ZERO, "due_soon": ZERO})
        unpaid = ShopPurchase.objects.filter(status=ShopPurchase.Status.COMPLETED, amount_paid__lt=F("total")).select_related("supplier")
        for p in unpaid:
            owed = p.total - p.amount_paid
            age = (today - p.received_on).days
            b = "0_30" if age <= 30 else "31_60" if age <= 60 else "61_90" if age <= 90 else "90_plus"
            row = per[p.supplier]
            row[b] += owed
            row["total"] += owed
            if p.due_date and p.due_date < today:
                row["overdue"] += owed
            elif p.due_date and (p.due_date - today).days <= 7:
                row["due_soon"] += owed
        out = sorted(per.items(), key=lambda kv: -kv[1]["total"])
        totals = {b: sum((r[b] for _, r in out), ZERO) for b in (*buckets, "total", "overdue", "due_soon")}
        stock_value = ShopItem.objects.filter(quantity__gt=0).aggregate(v=Sum(F("quantity") * F("cost_price"), output_field=MONEY))["v"] or ZERO
        return Response({
            "suppliers": [{"id": s.id, "name": s.name, "phone": s.phone, **{k: str(v) for k, v in r.items()}} for s, r in out],
            "totals": {k: str(v) for k, v in totals.items()},
            "stock_value": fmt(stock_value),
            # Stock we hold but haven't paid for (can't be more than all the stock).
            "unpaid_stock": fmt(min(totals["total"], stock_value)),
        })


# ---------- deliveries ----------

class PurchaseListSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    balance = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    payment_status = serializers.CharField(read_only=True)
    item_count = serializers.SerializerMethodField()

    class Meta:
        model = ShopPurchase
        fields = ["id", "number", "supplier_id", "supplier_name", "supplier_ref", "status", "received_on", "total",
                  "amount_paid", "balance", "payment_status", "due_date", "item_count"]

    def get_item_count(self, obj):
        return getattr(obj, "n_items", None) or sum(ln.quantity for ln in obj.lines.all())


def supplier_return_row(r: ShopSupplierReturn) -> dict:
    return {
        "id": r.id, "number": r.number, "returned_at": r.returned_at, "value": str(r.value), "refund_amount": str(r.refund_amount),
        "refund_method": r.get_refund_method_display() if r.refund_method else "", "refund_reference": r.refund_reference,
        "reason": r.reason, "returned_by_name": r.returned_by.full_name if r.returned_by_id else "",
        "lines": [{"name": ln.purchase_line.item.name, "quantity": ln.quantity, "value": str(ln.value)} for ln in r.lines.all()],
    }


class PurchaseDetailSerializer(PurchaseListSerializer):
    lines = serializers.SerializerMethodField()
    payments = serializers.SerializerMethodField()
    received_by_name = serializers.SerializerMethodField()
    cancelled_by_name = serializers.SerializerMethodField()

    class Meta(PurchaseListSerializer.Meta):
        fields = PurchaseListSerializer.Meta.fields + ["notes", "lines", "payments", "received_by_name", "created_at",
                                                       "cancelled_at", "cancelled_by_name", "cancel_reason", "returned_total",
                                                       "returns", "order_id", "order_number"]

    returns = serializers.SerializerMethodField()
    order_number = serializers.SerializerMethodField()

    def get_returns(self, obj):
        return [supplier_return_row(r) for r in obj.returns.select_related("returned_by").prefetch_related("lines__purchase_line__item")]

    def get_order_number(self, obj):
        return obj.order.number if obj.order_id else None

    def get_lines(self, obj):
        return [{"id": ln.id, "item_id": ln.item_id, "code": ln.item.code, "name": ln.item.name, "part_number": ln.item.part_number,
                 "quantity": ln.quantity, "unit_cost": str(ln.unit_cost), "line_total": str(ln.line_total),
                 "selling_price": str(ln.item.selling_price), "in_stock": ln.item.quantity, "brand": ln.item.brand,
                 "location": ln.item.location, "scan_code": ln.item.scan_code, "returned_quantity": ln.returned_quantity,
                 "to_store": ln.to_store, "packs": ln.item.packs(ln.quantity), "in_store": ln.item.store_quantity}
                for ln in obj.lines.select_related("item")]

    def get_payments(self, obj):
        return [{"id": a.payment_id, "number": a.payment.number, "amount": str(a.amount), "method": a.payment.get_method_display(),
                 "reference": a.payment.reference, "paid_at": a.payment.paid_at, "voided": bool(a.payment.voided_at)}
                for a in obj.allocations.select_related("payment")]

    def get_received_by_name(self, obj):
        return obj.received_by.full_name if obj.received_by_id else ""

    def get_cancelled_by_name(self, obj):
        return obj.cancelled_by.full_name if obj.cancelled_by_id else ""


class ShopPurchaseViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """
    Deliveries from suppliers. ?search=, ?supplier=, ?status=unpaid|part_paid|paid|overdue|owing|cancelled, ?from=&to=.
    POST {supplier_id, supplier_ref?, received_on?, notes?, lines:[{item_id | name,brand,part_number,barcode;
    quantity, unit_cost, selling_price?}], payment?: {method, amount, reference?}}
    """

    owner_only_actions = {"pay", "cancel"}

    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = ShopPurchase.objects.select_related("supplier", "received_by", "cancelled_by")
        if self.action != "list":
            return qs
        qs = qs.annotate(n_items=Sum("lines__quantity"))
        p = self.request.query_params
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(number__icontains=term) | Q(supplier_ref__icontains=term) | Q(supplier__name__icontains=term))
        if p.get("supplier"):
            qs = qs.filter(supplier_id=p["supplier"])
        done = qs.filter(status=ShopPurchase.Status.COMPLETED)
        today = timezone.localdate()
        qs = {
            "cancelled": qs.filter(status=ShopPurchase.Status.CANCELLED),
            "paid": done.filter(amount_paid__gte=F("total")),
            "owing": done.filter(amount_paid__lt=F("total")),
            "unpaid": done.filter(amount_paid=0, total__gt=0).exclude(due_date__lt=today),
            "part_paid": done.filter(amount_paid__gt=0, amount_paid__lt=F("total")).exclude(due_date__lt=today),
            "overdue": done.filter(amount_paid__lt=F("total"), due_date__lt=today),
        }.get(p.get("status", ""), qs)
        return _day_range(qs, self.request, "received_on")

    def get_serializer_class(self):
        return PurchaseListSerializer if self.action == "list" else PurchaseDetailSerializer

    def create(self, request, *args, **kwargs):
        d = request.data
        if not d.get("supplier_id"):
            raise ValidationError({"supplier": "Choose the supplier."})
        supplier = get_object_or_404(ShopSupplier, pk=d["supplier_id"])
        order = get_object_or_404(ShopPurchaseOrder, pk=d["order_id"]) if d.get("order_id") else None
        p = buying.receive_stock(user=request.user, supplier=supplier, lines=buying.parse_in_lines(d.get("lines") or [], to_store=bool(d.get("to_store"))),
                                 supplier_ref=d.get("supplier_ref", ""), received_on=d.get("received_on") or None,
                                 notes=d.get("notes", ""), payment=d.get("payment") or None, order=order)
        audit(request, "shop.stock_received", p, total=str(p.total), supplier=supplier.pk)
        return Response(PurchaseDetailSerializer(p).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        p = self.get_object()
        d = request.data
        pmt = buying.pay_supplier(user=request.user, supplier=p.supplier, amount=d.get("amount"), method=d.get("method", ""),
                                  reference=d.get("reference", ""), note=d.get("note", ""), purchase=p)
        audit(request, "shop.supplier_paid", pmt, amount=str(pmt.amount), purchase=p.number)
        return Response(PurchaseDetailSerializer(ShopPurchase.objects.get(pk=p.pk)).data)

    @action(detail=True, methods=["post"], url_path="return")
    def send_back(self, request, pk=None):
        d = request.data
        ret = buying.return_to_supplier(purchase=self.get_object(), user=request.user, lines=d.get("lines") or [],
                                        reason=d.get("reason", ""), refund=d.get("refund") or None)
        audit(request, "shop.sent_back_to_supplier", ret.purchase, ret=ret.number, value=str(ret.value), refund=str(ret.refund_amount))
        return Response(PurchaseDetailSerializer(ShopPurchase.objects.get(pk=ret.purchase_id)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        p = buying.cancel_purchase(self.get_object(), request.user, request.data.get("reason", ""))
        audit(request, "shop.delivery_cancelled", p, reason=p.cancel_reason)
        return Response(PurchaseDetailSerializer(p).data)


# ---------- supplier payments ----------

class SupplierPaymentSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    method_display = serializers.CharField(source="get_method_display", read_only=True)
    paid_by_name = serializers.SerializerMethodField()
    applied_to = serializers.SerializerMethodField()

    class Meta:
        model = ShopSupplierPayment
        fields = ["id", "number", "supplier_id", "supplier_name", "amount", "method", "method_display", "reference", "note",
                  "paid_at", "paid_by_name", "voided_at", "void_reason", "applied_to"]

    def get_paid_by_name(self, obj):
        return obj.paid_by.full_name if obj.paid_by_id else ""

    def get_applied_to(self, obj):
        return [{"purchase_id": a.purchase_id, "number": a.purchase.number, "amount": str(a.amount)} for a in obj.allocations.all()]


class ShopSupplierPaymentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Money paid to suppliers. ?search=, ?supplier=, ?method=, ?from=&to=, ?voided=1."""

    owner_only = True

    permission_classes = [IsShop]
    serializer_class = SupplierPaymentSerializer
    filter_backends = []

    def get_queryset(self):
        qs = ShopSupplierPayment.objects.select_related("supplier", "paid_by").prefetch_related("allocations__purchase")
        p = self.request.query_params
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(number__icontains=term) | Q(reference__icontains=term) | Q(supplier__name__icontains=term))
        if p.get("supplier"):
            qs = qs.filter(supplier_id=p["supplier"])
        if p.get("method"):
            qs = qs.filter(method=p["method"])
        if self.action == "list":
            qs = qs.filter(voided_at__isnull=p.get("voided") not in ("1", "true"))
        tz = timezone.get_current_timezone()
        if d := parse_date(p.get("from", "") or ""):
            qs = qs.filter(paid_at__gte=datetime.combine(d, time.min, tz))
        if d := parse_date(p.get("to", "") or ""):
            qs = qs.filter(paid_at__lte=datetime.combine(d, time.max, tz))
        return qs

    @action(detail=True, methods=["post"])
    def void(self, request, pk=None):
        pmt = buying.void_supplier_payment(self.get_object(), request.user, request.data.get("reason", ""))
        audit(request, "shop.supplier_payment_voided", pmt, reason=pmt.void_reason, amount=str(pmt.amount))
        return Response(SupplierPaymentSerializer(pmt).data)





# ---------- purchase orders ----------

class OrderListSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    part_received = serializers.SerializerMethodField()

    class Meta:
        model = ShopPurchaseOrder
        fields = ["id", "number", "supplier_id", "supplier_name", "status", "status_display", "part_received", "expected_on",
                  "total", "created_at"]

    def get_part_received(self, obj):
        return obj.status == ShopPurchaseOrder.Status.OPEN and obj.deliveries.filter(status=ShopPurchase.Status.COMPLETED).exists()


class OrderDetailSerializer(OrderListSerializer):
    lines = serializers.SerializerMethodField()
    deliveries = serializers.SerializerMethodField()
    document = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    supplier_phone = serializers.CharField(source="supplier.phone", read_only=True)

    class Meta(OrderListSerializer.Meta):
        fields = OrderListSerializer.Meta.fields + ["notes", "lines", "deliveries", "document", "created_by_name", "supplier_phone", "token"]

    def get_lines(self, obj):
        got = buying.received_per_order_line(obj)
        return [{"id": ln.id, "item_id": ln.item_id, "description": ln.description, "part_number": ln.part_number,
                 "quantity": ln.quantity, "unit_cost": str(ln.unit_cost), "line_total": str(ln.line_total),
                 "received": got.get(ln.id, 0), "barcode": ln.item.barcode if ln.item_id else "",
                 "selling_price": str(ln.item.selling_price) if ln.item_id else None,
                 "box_size": ln.item.box_size if ln.item_id else None, "carton_size": ln.item.carton_size if ln.item_id else None}
                for ln in obj.lines.select_related("item")]

    def get_deliveries(self, obj):
        return [{"id": p.id, "number": p.number, "received_on": p.received_on, "total": str(p.total), "status": p.status}
                for p in obj.deliveries.all()]

    def get_document(self, obj):
        return documents.order_doc(obj)

    def get_created_by_name(self, obj):
        return obj.created_by.full_name if obj.created_by_id else ""


class ShopPurchaseOrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """
    Purchase orders. ?search=, ?supplier=, ?status=open|received|cancelled.
    POST/PATCH {supplier_id, expected_on?, notes?, lines:[{item_id | description, part_number?; quantity, unit_cost?}]}
    GET reorder/?supplier= : low-stock parts to add.
    """

    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = ShopPurchaseOrder.objects.select_related("supplier", "created_by")
        p = self.request.query_params
        if self.action == "list":
            if term := p.get("search", "").strip():
                qs = qs.filter(Q(number__icontains=term) | Q(supplier__name__icontains=term) | Q(lines__description__icontains=term)).distinct()
            if p.get("supplier"):
                qs = qs.filter(supplier_id=p["supplier"])
            if p.get("status"):
                qs = qs.filter(status=p["status"])
        return qs

    def get_serializer_class(self):
        return OrderListSerializer if self.action == "list" else OrderDetailSerializer

    def _save(self, request, order=None):
        d = request.data
        if not d.get("supplier_id"):
            raise ValidationError({"supplier": "Choose the supplier."})
        supplier = get_object_or_404(ShopSupplier, pk=d["supplier_id"])
        return buying.save_order(user=request.user, supplier=supplier, lines=buying.parse_order_lines(d.get("lines") or []),
                                 expected_on=d.get("expected_on") or None, notes=d.get("notes", ""), order=order)

    def create(self, request, *args, **kwargs):
        o = self._save(request)
        audit(request, "shop.order_created", o, total=str(o.total))
        return Response(OrderDetailSerializer(o).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        o = self._save(request, self.get_object())
        audit(request, "shop.order_changed", o, total=str(o.total))
        return Response(OrderDetailSerializer(o).data)

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        o = buying.close_order(self.get_object())
        audit(request, "shop.order_closed", o)
        return Response(OrderDetailSerializer(o).data)

    @action(detail=False, methods=["get"])
    def reorder(self, request):
        sup = request.query_params.get("supplier")
        return Response(buying.reorder_suggestions(ShopSupplier.objects.filter(pk=sup).first() if sup else None))
