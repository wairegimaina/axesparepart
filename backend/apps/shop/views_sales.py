from collections import defaultdict
from datetime import datetime, time
from decimal import Decimal

from django.db.models import DecimalField, F, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.audit import audit
from .permissions import HideProfitFromStaff, IsShop  # noqa: F401

from . import documents, sales
from .models import new_token, ShopCustomer, ShopMechanic, ShopPurchaseOrder, ShopQuotation, ShopReceipt, ShopReturn, ShopSale

ZERO = Decimal("0")
MONEY = DecimalField(max_digits=14, decimal_places=2)


def _date_range(qs, request, field):
    p = request.query_params
    tz = timezone.get_current_timezone()
    if d := parse_date(p.get("from", "") or ""):
        qs = qs.filter(**{f"{field}__gte": datetime.combine(d, time.min, tz)})
    if d := parse_date(p.get("to", "") or ""):
        qs = qs.filter(**{f"{field}__lte": datetime.combine(d, time.max, tz)})
    return qs


def _customer_from(data):
    cid = data.get("customer_id")
    if not cid:
        return None
    return get_object_or_404(ShopCustomer, pk=cid)


def _wholesale(data) -> bool:
    """Wholesale prices when asked for; if not said, when the customer is a wholesale customer."""
    if "wholesale" in data:
        return data.get("wholesale") in (True, "true", "1", 1)
    c = _customer_from(data)
    return bool(c and c.is_wholesale)


# ---------- customers ----------

class ShopCustomerSerializer(serializers.ModelSerializer):
    balance = serializers.DecimalField(max_digits=14, decimal_places=2, read_only=True)
    display_name = serializers.SerializerMethodField()

    class Meta:
        model = ShopCustomer
        fields = ["id", "name", "business_name", "display_name", "phone", "email", "address", "kra_pin", "credit_limit",
                  "payment_terms_days", "is_wholesale", "notes", "is_active", "balance", "created_at"]
        read_only_fields = ["created_at"]

    def get_display_name(self, obj):
        return str(obj)

    def validate_name(self, v):
        if not v.strip():
            raise serializers.ValidationError("Enter a name.")
        return v.strip()

    def validate_phone(self, v):
        v = (v or "").strip()
        clash = ShopCustomer.objects.filter(phone=v).exclude(pk=getattr(self.instance, "pk", None)).first() if v else None
        if clash:
            raise serializers.ValidationError(f"{clash} already has this number.")
        return v


def with_balance(qs):
    done = Q(sales__status=ShopSale.Status.COMPLETED)
    return qs.annotate(balance=Coalesce(Sum("sales__total", filter=done), Value(ZERO), output_field=MONEY)
                       - Coalesce(Sum("sales__amount_paid", filter=done), Value(ZERO), output_field=MONEY))


def customer_statement(c: ShopCustomer, start=None) -> dict:
    """Sales (they owe more), payments and returns (they owe less), refunds (more), oldest first, with a running balance."""
    tz = timezone.get_current_timezone()
    rows = []
    for s in c.sales.filter(status=ShopSale.Status.COMPLETED):
        rows.append({"date": s.sold_at, "kind": "sale", "number": s.number, "id": s.id,
                     "description": "Sale" + (f" (due {s.due_date:%d %b %Y})" if s.due_date else ""),
                     "debit": s.total + s.returned_total, "credit": ZERO})
    for rt in ShopReturn.objects.filter(sale__customer=c, sale__status=ShopSale.Status.COMPLETED).select_related("sale"):
        rows.append({"date": rt.returned_at, "kind": "return", "number": rt.number, "id": rt.sale_id,
                     "description": f"Parts returned from {rt.sale.number}", "debit": ZERO, "credit": rt.value})
        if rt.refund_amount:
            rows.append({"date": rt.returned_at, "kind": "refund", "number": rt.number, "id": rt.sale_id,
                         "description": f"Paid back, {rt.get_refund_method_display()}" + (f" {rt.refund_reference}" if rt.refund_reference else ""),
                         "debit": rt.refund_amount, "credit": ZERO})
    for r in c.receipts.filter(voided_at__isnull=True):
        rows.append({"date": r.received_at, "kind": "payment", "number": r.number, "id": r.id,
                     "description": f"Payment, {r.get_method_display()}" + (f" {r.reference}" if r.reference else ""),
                     "debit": ZERO, "credit": r.amount})
    rows.sort(key=lambda x: (x["date"], {"sale": 0, "return": 1, "refund": 2}.get(x["kind"], 3)))
    opening = ZERO
    if start:
        cut = datetime.combine(start, time.min, tz)
        opening = sum((x["debit"] - x["credit"] for x in rows if x["date"] < cut), ZERO)
        rows = [x for x in rows if x["date"] >= cut]
    bal = opening
    for x in rows:
        bal += x["debit"] - x["credit"]
        x["balance"] = bal
    fmt = lambda v: f"{v:.2f}"  # noqa: E731
    return {"opening": fmt(opening), "closing": fmt(bal),
            "entries": [{**x, "debit": fmt(x["debit"]), "credit": fmt(x["credit"]), "balance": fmt(x["balance"])} for x in rows]}


class ShopCustomerViewSet(viewsets.ModelViewSet):
    """?search=, ?owing=1, ?status=active|archived|all."""

    owner_only_actions = {"destroy"}

    permission_classes = [IsShop]
    serializer_class = ShopCustomerSerializer
    http_method_names = ["get", "post", "patch", "delete"]
    filter_backends = []

    def get_queryset(self):
        qs = with_balance(ShopCustomer.objects.all())
        if self.action != "list":
            return qs
        p = self.request.query_params
        state = p.get("status", "active")
        if state != "all":
            qs = qs.filter(is_active=state == "active")
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(name__icontains=term) | Q(business_name__icontains=term) | Q(phone__icontains=term.replace(" ", "")))
        if p.get("owing") in ("1", "true"):
            qs = qs.filter(balance__gt=0).order_by("-balance")
        return qs.order_by(*(["-balance"] if p.get("owing") in ("1", "true") else []), "name", "id")

    def perform_create(self, serializer):
        c = serializer.save(created_by=self.request.user)
        audit(self.request, "shop.customer_added", c, name=c.name)

    def perform_update(self, serializer):
        c = serializer.save()
        audit(self.request, "shop.customer_edited", c, fields=sorted(self.request.data.keys()))

    def destroy(self, request, *args, **kwargs):
        c = self.get_object()
        if c.sales.exists() or c.quotations.exists() or c.receipts.exists():
            raise ValidationError("This customer has sales or quotations. Archive them instead.")
        c.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        """Money from the customer, spread over their unpaid sales, oldest first."""
        c = self.get_object()
        d = request.data
        r = sales.receive(user=request.user, amount=d.get("amount"), method=d.get("method", ""), reference=d.get("reference", ""),
                          tendered=d.get("tendered"), note=d.get("note", ""), customer=c)
        audit(request, "shop.payment_received", r, amount=str(r.amount), customer=c.pk)
        return Response(ReceiptSerializer(r).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def statement(self, request, pk=None):
        c = self.get_object()
        return Response({"customer": ShopCustomerSerializer(c).data,
                         **customer_statement(c, parse_date(request.query_params.get("from", "") or ""))})

    @action(detail=True, methods=["post"])
    def share(self, request, pk=None):
        """The link to send the customer their statement (made once, then reused)."""
        c = self.get_object()
        if not c.share_token:
            c.share_token = new_token()
            c.save(update_fields=["share_token"])
        return Response({"token": c.share_token})

    @action(detail=False, methods=["get"])
    def debtors(self, request):
        """Who owes what, by how old the unpaid sales are."""
        today = timezone.localdate()
        buckets = ("0_30", "31_60", "61_90", "90_plus")
        per = defaultdict(lambda: {b: ZERO for b in buckets} | {"total": ZERO, "overdue": ZERO, "oldest": None})
        unpaid = ShopSale.objects.filter(status=ShopSale.Status.COMPLETED, customer__isnull=False, amount_paid__lt=F("total"))
        for s in unpaid.select_related("customer"):
            owed = s.total - s.amount_paid
            age = (today - timezone.localtime(s.sold_at).date()).days
            b = "0_30" if age <= 30 else "31_60" if age <= 60 else "61_90" if age <= 90 else "90_plus"
            row = per[s.customer]
            row[b] += owed
            row["total"] += owed
            if s.due_date and s.due_date < today:
                row["overdue"] += owed
            row["oldest"] = min(filter(None, [row["oldest"], s.sold_at]))
        out = sorted(per.items(), key=lambda kv: -kv[1]["total"])
        totals = {b: sum((r[b] for _, r in out), ZERO) for b in (*buckets, "total", "overdue")}
        return Response({
            "customers": [{"id": c.id, "name": str(c), "phone": c.phone, "credit_limit": str(c.credit_limit),
                           **{k: (str(v) if isinstance(v, Decimal) else v) for k, v in r.items()}} for c, r in out],
            "totals": {k: str(v) for k, v in totals.items()},
        })


# ---------- sales ----------

class SaleListSerializer(serializers.ModelSerializer):
    customer_display = serializers.CharField(source="display_customer")
    balance = serializers.DecimalField(max_digits=12, decimal_places=2)
    payment_status = serializers.CharField()
    sold_by_name = serializers.SerializerMethodField()

    class Meta:
        model = ShopSale
        fields = ["id", "number", "sold_at", "customer_id", "customer_display", "customer_phone", "total", "amount_paid",
                  "balance", "payment_status", "status", "due_date", "sold_by_name", "wholesale"]

    def get_sold_by_name(self, obj):
        return obj.sold_by.full_name if obj.sold_by_id else ""


def return_row(r: ShopReturn) -> dict:
    return {
        "id": r.id, "number": r.number, "returned_at": r.returned_at, "value": str(r.value), "cost_back": str(r.cost_back),
        "refund_amount": str(r.refund_amount), "refund_method": r.get_refund_method_display() if r.refund_method else "",
        "refund_reference": r.refund_reference, "reason": r.reason,
        "returned_by_name": r.returned_by.full_name if r.returned_by_id else "",
        "lines": [{"description": ln.sale_line.description, "quantity": ln.quantity, "restock": ln.restock, "value": str(ln.value)}
                  for ln in r.lines.all()],
    }


class SaleDetailSerializer(SaleListSerializer):
    lines = serializers.SerializerMethodField()
    document = serializers.SerializerMethodField()
    profit = serializers.SerializerMethodField()
    receipts = serializers.SerializerMethodField()
    quotation_number = serializers.SerializerMethodField()
    cancelled_by_name = serializers.SerializerMethodField()

    class Meta(SaleListSerializer.Meta):
        fields = SaleListSerializer.Meta.fields + [
            "subtotal", "discount", "cost_total", "profit", "notes", "lines", "receipts", "document", "token",
            "quotation_number", "cancelled_at", "cancelled_by_name", "cancel_reason", "returned_total", "returns",
            "agent_open", "mechanic",
        ]

    returns = serializers.SerializerMethodField()
    agent_open = serializers.SerializerMethodField()
    mechanic = serializers.SerializerMethodField()

    def get_mechanic(self, obj):
        m = obj.mechanic
        return {"id": m.id, "name": m.name, "phone": m.phone, "points": obj.mechanic_points} if m else None

    def get_returns(self, obj):
        return [return_row(r) for r in obj.returns.select_related("returned_by").prefetch_related("lines__sale_line")]

    def get_agent_open(self, obj):
        return bool(obj.load_id and obj.load.status in ("out", "submitted"))

    def get_lines(self, obj):
        return [{"id": ln.id, "item_id": ln.item_id, "description": ln.description, "part_number": ln.part_number,
                 "quantity": ln.quantity, "list_price": str(ln.list_price), "unit_price": str(ln.unit_price),
                 "unit_cost": str(ln.unit_cost), "line_total": str(ln.line_total),
                 "returned_quantity": ln.returned_quantity, "from_store": ln.from_store} for ln in obj.lines.all()]

    def get_document(self, obj):
        return documents.sale_doc(obj)

    def get_profit(self, obj):
        return str(obj.total - obj.cost_total)

    def get_receipts(self, obj):
        return [{"id": a.receipt.id, "number": a.receipt.number, "received_at": a.receipt.received_at,
                 "method": a.receipt.get_method_display(), "reference": a.receipt.reference, "amount": str(a.amount),
                 "voided": a.receipt.voided_at is not None} for a in obj.allocations.select_related("receipt")]

    def get_quotation_number(self, obj):
        q = getattr(obj, "quotation", None)
        return q.number if q else None

    def get_cancelled_by_name(self, obj):
        return obj.cancelled_by.full_name if obj.cancelled_by_id else ""


class ShopSaleViewSet(HideProfitFromStaff, mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """
    Sales / invoices. ?search= (number, customer), ?status=unpaid|part_paid|paid|overdue|owing|cancelled,
    ?customer=<id>, ?from=&to= (dates).
    POST body: {customer_id?, customer_name?, customer_phone?, lines:[{item_id?|description, quantity, unit_price?}],
    discount?, notes?, payment?: {method, amount, reference?, tendered?}}
    """

    owner_only_actions = {"cancel"}

    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = ShopSale.objects.select_related("customer", "sold_by", "cancelled_by")
        if self.action == "retrieve":
            return qs.prefetch_related("lines", "allocations__receipt")
        p = self.request.query_params
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(number__icontains=term) | Q(customer_name__icontains=term) | Q(customer_phone__icontains=term)
                           | Q(customer__name__icontains=term) | Q(customer__business_name__icontains=term))
        if p.get("customer"):
            qs = qs.filter(customer_id=p["customer"])
        st = p.get("status", "")
        done = qs.filter(status=ShopSale.Status.COMPLETED)
        today = timezone.localdate()
        qs = {
            "cancelled": qs.filter(status=ShopSale.Status.CANCELLED),
            "paid": done.filter(amount_paid__gte=F("total")),
            "owing": done.filter(amount_paid__lt=F("total")),
            "unpaid": done.filter(amount_paid=0, total__gt=0).exclude(due_date__lt=today),
            "part_paid": done.filter(amount_paid__gt=0, amount_paid__lt=F("total")).exclude(due_date__lt=today),
            "overdue": done.filter(amount_paid__lt=F("total"), due_date__lt=today),
        }.get(st, qs)
        return _date_range(qs, self.request, "sold_at")

    def get_serializer_class(self):
        return SaleDetailSerializer if self.action in ("retrieve", "create") else SaleListSerializer

    def create(self, request, *args, **kwargs):
        d = request.data
        sale = sales.create_sale(
            user=request.user, lines=sales.parse_lines(d.get("lines") or [], wholesale=_wholesale(d)), customer=_customer_from(d),
            customer_name=d.get("customer_name", ""), customer_phone=d.get("customer_phone", ""),
            discount=d.get("discount", 0), payment=d.get("payment") or None, notes=d.get("notes", ""), wholesale=_wholesale(d),
            mechanic=get_object_or_404(ShopMechanic, pk=d["mechanic_id"]) if d.get("mechanic_id") else None,
        )
        audit(request, "shop.sale", sale, total=str(sale.total))
        return Response(SaleDetailSerializer(self.get_queryset().get(pk=sale.pk)).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        sale = self.get_object()
        d = request.data
        r = sales.receive(user=request.user, amount=d.get("amount"), method=d.get("method", ""), reference=d.get("reference", ""),
                          tendered=d.get("tendered"), note=d.get("note", ""), sale=sale)
        audit(request, "shop.payment_received", r, amount=str(r.amount), sale=sale.number)
        return Response(SaleDetailSerializer(ShopSale.objects.get(pk=sale.pk)).data)

    @action(detail=True, methods=["post"], url_path="return")
    def return_parts(self, request, pk=None):
        d = request.data
        ret = sales.return_sale(sale=self.get_object(), user=request.user, lines=d.get("lines") or [],
                                reason=d.get("reason", ""), refund=d.get("refund") or None)
        audit(request, "shop.sale_returned", ret.sale, ret=ret.number, value=str(ret.value), refund=str(ret.refund_amount))
        return Response(SaleDetailSerializer(self.get_queryset().get(pk=ret.sale_id)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        sale = sales.cancel_sale(self.get_object(), request.user, request.data.get("reason", ""))
        audit(request, "shop.sale_cancelled", sale, reason=sale.cancel_reason)
        return Response(SaleDetailSerializer(sale).data)


# ---------- receipts ----------

class ReceiptSerializer(serializers.ModelSerializer):
    customer_display = serializers.SerializerMethodField()
    method_display = serializers.CharField(source="get_method_display", read_only=True)
    received_by_name = serializers.SerializerMethodField()
    applied_to = serializers.SerializerMethodField()

    class Meta:
        model = ShopReceipt
        fields = ["id", "number", "received_at", "customer_id", "customer_display", "amount", "method", "method_display",
                  "reference", "tendered", "note", "received_by_name", "voided_at", "void_reason", "applied_to", "token"]

    def get_customer_display(self, obj):
        if obj.customer_id:
            return str(obj.customer)
        a = obj.allocations.first()
        return a.sale.display_customer if a else ""

    def get_received_by_name(self, obj):
        return obj.received_by.full_name if obj.received_by_id else ""

    def get_applied_to(self, obj):
        return [{"sale_id": a.sale_id, "number": a.sale.number, "amount": str(a.amount)} for a in obj.allocations.all()]


class ReceiptDetailSerializer(ReceiptSerializer):
    document = serializers.SerializerMethodField()

    class Meta(ReceiptSerializer.Meta):
        fields = ReceiptSerializer.Meta.fields + ["document"]

    def get_document(self, obj):
        return documents.receipt_doc(obj)


class ShopReceiptViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Money received. ?search=, ?method=, ?from=&to=, ?voided=1."""

    owner_only_actions = {"void"}

    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = ShopReceipt.objects.select_related("customer", "received_by").prefetch_related("allocations__sale__customer")
        p = self.request.query_params
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(number__icontains=term) | Q(reference__icontains=term) | Q(customer__name__icontains=term)
                           | Q(customer__business_name__icontains=term) | Q(allocations__sale__number__icontains=term)
                           | Q(allocations__sale__customer_name__icontains=term)).distinct()
        if p.get("method"):
            qs = qs.filter(method=p["method"])
        qs = qs.filter(voided_at__isnull=p.get("voided") not in ("1", "true"))
        return _date_range(qs, self.request, "received_at")

    def get_serializer_class(self):
        return ReceiptDetailSerializer if self.action == "retrieve" else ReceiptSerializer

    @action(detail=True, methods=["post"])
    def void(self, request, pk=None):
        r = sales.void_receipt(self.get_object(), request.user, request.data.get("reason", ""))
        audit(request, "shop.receipt_voided", r, reason=r.void_reason, amount=str(r.amount))
        return Response(ReceiptDetailSerializer(r).data)


# ---------- quotations ----------

class QuotationListSerializer(serializers.ModelSerializer):
    customer_display = serializers.CharField(source="display_customer")
    status_display = serializers.SerializerMethodField()
    sale_number = serializers.SerializerMethodField()

    class Meta:
        model = ShopQuotation
        fields = ["id", "number", "created_at", "customer_id", "customer_display", "customer_phone", "total", "status",
                  "status_display", "valid_until", "is_expired", "sale_id", "sale_number"]

    def get_status_display(self, obj):
        return "Expired" if obj.is_expired else obj.get_status_display()

    def get_sale_number(self, obj):
        return obj.sale.number if obj.sale_id else None


class QuotationDetailSerializer(QuotationListSerializer):
    lines = serializers.SerializerMethodField()
    document = serializers.SerializerMethodField()

    class Meta(QuotationListSerializer.Meta):
        fields = QuotationListSerializer.Meta.fields + ["customer_name", "subtotal", "discount", "notes", "lines", "document", "token", "wholesale"]

    def get_lines(self, obj):
        return [{"id": ln.id, "item_id": ln.item_id, "description": ln.description, "part_number": ln.part_number,
                 "quantity": ln.quantity, "unit_price": str(ln.unit_price), "line_total": str(ln.line_total),
                 "in_stock": ln.item.quantity if ln.item_id else None,
                 "retail_price": str(ln.item.selling_price) if ln.item_id else None,
                 "wholesale_price": str(ln.item.wholesale_price) if ln.item_id and ln.item.wholesale_price is not None else None,
                 "from_store": ln.from_store, "in_store": ln.item.store_quantity if ln.item_id else None,
                 "box_size": ln.item.box_size if ln.item_id else None, "carton_size": ln.item.carton_size if ln.item_id else None}
                for ln in obj.lines.select_related("item")]

    def get_document(self, obj):
        return documents.quotation_doc(obj)


class ShopQuotationViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """?search=, ?status=open|accepted|declined|converted|expired. Edit with PATCH while open."""

    permission_classes = [IsShop]
    filter_backends = []
    http_method_names = ["get", "post", "patch"]

    def get_queryset(self):
        qs = ShopQuotation.objects.select_related("customer", "created_by", "sale")
        if self.action != "list":
            return qs
        p = self.request.query_params
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(number__icontains=term) | Q(customer_name__icontains=term) | Q(customer_phone__icontains=term)
                           | Q(customer__name__icontains=term))
        st = p.get("status", "")
        today = timezone.localdate()
        if st == "expired":
            qs = qs.filter(status=ShopQuotation.Status.OPEN, valid_until__lt=today)
        elif st == "open":
            qs = qs.filter(status=st, valid_until__gte=today)
        elif st:
            qs = qs.filter(status=st)
        return _date_range(qs, self.request, "created_at")

    def get_serializer_class(self):
        return QuotationListSerializer if self.action == "list" else QuotationDetailSerializer

    def _save(self, request, quotation=None):
        d = request.data
        valid_until = parse_date(d.get("valid_until") or "") if d.get("valid_until") else None
        q = sales.save_quotation(
            user=request.user, quotation=quotation, lines=sales.parse_lines(d.get("lines") or [], wholesale=_wholesale(d)),
            customer=_customer_from(d), customer_name=d.get("customer_name", ""), customer_phone=d.get("customer_phone", ""),
            discount=d.get("discount", 0), valid_until=valid_until, notes=d.get("notes", ""), wholesale=_wholesale(d),
        )
        return QuotationDetailSerializer(ShopQuotation.objects.get(pk=q.pk)).data

    def create(self, request, *args, **kwargs):
        return Response(self._save(request), status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        return Response(self._save(request, self.get_object()))

    @action(detail=True, methods=["post"], url_path="status")
    def set_status(self, request, pk=None):
        q = self.get_object()
        new = request.data.get("status")
        if new not in (ShopQuotation.Status.OPEN, ShopQuotation.Status.ACCEPTED, ShopQuotation.Status.DECLINED):
            raise ValidationError({"status": "Use open, accepted or declined."})
        if q.status == ShopQuotation.Status.CONVERTED:
            raise ValidationError("Already turned into a sale.")
        q.status = new
        q.save(update_fields=["status", "updated_at"])
        return Response(QuotationDetailSerializer(q).data)

    @action(detail=True, methods=["post"])
    def convert(self, request, pk=None):
        sale = sales.convert_quotation(self.get_object(), request.user, payment=request.data.get("payment") or None)
        audit(request, "shop.sale", sale, total=str(sale.total), quotation=pk)
        return Response(SaleDetailSerializer(ShopSale.objects.get(pk=sale.pk)).data, status=status.HTTP_201_CREATED)


# ---------- public share link ----------

class PublicDocumentView(APIView):
    """The customer's copy, opened from the WhatsApp link. No sign-in; the token is the key."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, token):
        if len(token) < 16:
            raise Http404
        if s := ShopSale.objects.filter(token=token).first():
            return Response(documents.sale_doc(s))
        if q := ShopQuotation.objects.filter(token=token).first():
            return Response(documents.quotation_doc(q))
        if r := ShopReceipt.objects.filter(token=token).first():
            return Response(documents.receipt_doc(r))
        if o := ShopPurchaseOrder.objects.filter(token=token).first():
            return Response(documents.order_doc(o))
        raise Http404


class PublicStatementView(APIView):
    """A customer's statement, opened from the WhatsApp link. No sign-in; the token is the key."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, token):
        c = ShopCustomer.objects.filter(share_token=token).first() if len(token) >= 16 else None
        if c is None:
            raise Http404
        st = customer_statement(c, parse_date(request.query_params.get("from", "") or ""))
        for e in st["entries"]:
            e.pop("id", None)
        overdue = sum((s.balance for s in c.sales.filter(status=ShopSale.Status.COMPLETED, due_date__lt=timezone.localdate())), ZERO)
        return Response({"customer": {"name": str(c), "phone": c.phone}, "shop": documents._shop(),
                         "overdue": f"{overdue:.2f}", "printed_at": timezone.now(), **st})


class ShopReturnViewSet(HideProfitFromStaff, mixins.ListModelMixin, viewsets.GenericViewSet):
    """Every return, newest first. Made from the sale (POST /shop/sales/<id>/return/)."""

    permission_classes = [IsShop]

    def get_queryset(self):
        qs = ShopReturn.objects.select_related("sale", "customer", "returned_by").prefetch_related("lines__sale_line")
        qs = _date_range(qs, self.request, "returned_at")
        q = (self.request.query_params.get("search") or "").strip()
        if q:
            qs = qs.filter(Q(number__icontains=q) | Q(sale__number__icontains=q) | Q(sale__customer_name__icontains=q)
                           | Q(reason__icontains=q))
        return qs

    def list(self, request, *args, **kwargs):
        page = self.paginate_queryset(self.get_queryset())
        return self.get_paginated_response([
            {**return_row(r), "sale_id": r.sale_id, "sale_number": r.sale.number, "customer_display": r.sale.display_customer}
            for r in page
        ])
