from django.db import transaction
from django.db.models import Count, Q, Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import BasePermission
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.audit import audit
from .permissions import IsShop

from . import agents
from .models import AgentLoad, AgentPayout, ShopAgent, ShopSale, ShopSettings
from .views_sales import ZERO

fmt = lambda v: f"{v:.2f}"  # noqa: E731


def _today_start():
    return timezone.localtime().replace(hour=0, minute=0, second=0, microsecond=0)


# ---------- shop side: agents ----------

class AgentSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    email = serializers.CharField(source="user.email", read_only=True)
    phone = serializers.CharField(source="user.phone", read_only=True)
    open_load = serializers.SerializerMethodField()
    today_sales = serializers.SerializerMethodField()
    commission_owed = serializers.SerializerMethodField()
    flagged_loads = serializers.IntegerField(read_only=True, default=0)
    commission_rate = serializers.DecimalField(source="rate", max_digits=5, decimal_places=2, read_only=True)
    own_commission_rate = serializers.DecimalField(source="commission_rate", max_digits=5, decimal_places=2, read_only=True, allow_null=True)

    class Meta:
        model = ShopAgent
        fields = ["id", "full_name", "email", "phone", "commission_rate", "own_commission_rate", "can_discount", "max_discount_percent", "notes",
                  "is_active", "open_load", "today_sales", "commission_owed", "flagged_loads", "created_at"]

    def get_open_load(self, obj):
        load = next((ld for ld in obj.loads.all() if ld.status in agents.OPEN), None) if hasattr(obj, "_prefetched_objects_cache") \
            else obj.loads.filter(status__in=agents.OPEN).first()
        return {"id": load.id, "number": load.number, "status": load.status, "issued_at": load.issued_at} if load else None

    def get_today_sales(self, obj):
        s = ShopSale.objects.filter(sold_by=obj.user, load__isnull=False, status=ShopSale.Status.COMPLETED, sold_at__gte=_today_start())
        agg = s.aggregate(n=Count("id"), t=Sum("total"))
        return {"count": agg["n"], "total": fmt(agg["t"] or ZERO)}

    def get_commission_owed(self, obj):
        return fmt(agents.commission_owed(obj))


class ShopAgentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, mixins.UpdateModelMixin,
                       viewsets.GenericViewSet):
    """Field agents. POST/PATCH take full_name, email, phone, password (to set a new one), commission_rate,
    can_discount, max_discount_percent, notes, is_active."""

    owner_only_actions = {"create", "partial_update", "pay", "payouts"}

    permission_classes = [IsShop]
    serializer_class = AgentSerializer
    http_method_names = ["get", "post", "patch"]
    filter_backends = []
    pagination_class = None

    def get_queryset(self):
        qs = ShopAgent.objects.select_related("user").prefetch_related("loads").annotate(flagged_loads=Count("loads", filter=Q(loads__flagged=True)))
        if self.action == "list" and self.request.query_params.get("status", "active") == "active":
            qs = qs.filter(is_active=True)
        return qs

    def create(self, request, *args, **kwargs):
        d = request.data
        a = agents.create_agent(by=request.user, email=d.get("email"), full_name=d.get("full_name"), phone=d.get("phone", ""),
                                password=d.get("password"), commission_rate=d.get("commission_rate"),
                                can_discount=d.get("can_discount", False), max_discount_percent=d.get("max_discount_percent", 0),
                                notes=d.get("notes", ""))
        audit(request, "shop.agent_added", a, name=a.name)
        return Response(AgentSerializer(self.get_queryset().get(pk=a.pk)).data, status=status.HTTP_201_CREATED)

    @transaction.atomic
    def partial_update(self, request, *args, **kwargs):
        a = self.get_object()
        d = request.data
        u = a.user
        if "full_name" in d:
            if not str(d["full_name"]).strip():
                raise ValidationError({"full_name": "Enter the agent's name."})
            u.full_name = str(d["full_name"]).strip()[:150]
        if "phone" in d:
            u.phone = str(d["phone"]).strip()[:20]
        if "email" in d:
            email = str(d["email"]).strip().lower()
            if "@" not in email:
                raise ValidationError({"email": "Enter a valid email."})
            if type(u).objects.filter(email__iexact=email).exclude(pk=u.pk).exists():
                raise ValidationError({"email": "This email already has an account."})
            u.email = email
        if d.get("password"):
            if len(d["password"]) < 8:
                raise ValidationError({"password": "At least 8 characters."})
            u.set_password(d["password"])
        if "is_active" in d:
            a.is_active = u.is_active = bool(d["is_active"])
        u.save()
        if "commission_rate" in d:
            a.commission_rate = agents.own_rate(d["commission_rate"])
        if "can_discount" in d:
            a.can_discount = bool(d["can_discount"])
        if "max_discount_percent" in d:
            a.max_discount_percent = agents._pct(d["max_discount_percent"], "max_discount_percent")
        if "notes" in d:
            a.notes = str(d["notes"])
        a.save()
        audit(request, "shop.agent_edited", a, fields=sorted(k for k in d.keys() if k != "password") + (["password"] if d.get("password") else []))
        return Response(AgentSerializer(self.get_queryset().get(pk=a.pk)).data)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        """Pay commission."""
        a = self.get_object()
        d = request.data
        p = agents.pay_commission(by=request.user, agent=a, amount=d.get("amount"), method=d.get("method", ""),
                                  reference=d.get("reference", ""), note=d.get("note", ""))
        audit(request, "shop.commission_paid", p, amount=str(p.amount), agent=a.pk)
        return Response(PayoutSerializer(p).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def payouts(self, request, pk=None):
        return Response(PayoutSerializer(self.get_object().payouts.all()[:100], many=True).data)


class PayoutSerializer(serializers.ModelSerializer):
    method_display = serializers.CharField(source="get_method_display", read_only=True)

    class Meta:
        model = AgentPayout
        fields = ["id", "number", "amount", "method", "method_display", "reference", "note", "paid_at", "voided_at"]


# ---------- shop side: loads ----------

class LoadListSerializer(serializers.ModelSerializer):
    agent_name = serializers.CharField(source="agent.name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    pieces = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = AgentLoad
        fields = ["id", "number", "agent_id", "agent_name", "status", "status_display", "issued_at", "submitted_at", "closed_at",
                  "sales_total", "cash_short", "stock_short_value", "commission", "flagged", "pieces"]


class LoadDetailSerializer(LoadListSerializer):
    lines = serializers.SerializerMethodField()
    sales = serializers.SerializerMethodField()
    money = serializers.SerializerMethodField()
    issued_by_name = serializers.SerializerMethodField()
    closed_by_name = serializers.SerializerMethodField()

    class Meta(LoadListSerializer.Meta):
        fields = LoadListSerializer.Meta.fields + [
            "notes", "agent_cash", "agent_note", "cash_expected", "cash_received", "commission_rate", "check_note", "lines", "sales",
            "money", "issued_by_name", "closed_by_name"]

    def get_lines(self, obj):
        sold = agents.sold_per_item(obj) if obj.status in agents.OPEN else None
        out = []
        for ln in obj.lines.select_related("item"):
            s = sold.get(ln.item_id, 0) if sold is not None else ln.quantity_sold
            out.append({"item_id": ln.item_id, "code": ln.item.code, "name": ln.item.name, "part_number": ln.item.part_number,
                        "unit_price": str(ln.unit_price), "quantity_out": ln.quantity_out, "sold": s, "left": ln.quantity_out - s,
                        "agent_returned": ln.agent_returned, "quantity_returned": ln.quantity_returned, "quantity_short": ln.quantity_short})
        return out

    def get_sales(self, obj):
        return [{"id": s.id, "number": s.number, "sold_at": s.sold_at, "customer": s.display_customer, "total": str(s.total),
                 "discount": str(s.discount), "status": s.status, "method": ", ".join(sorted({a.receipt.get_method_display() for a in s.allocations.all()}))}
                for s in obj.sales.prefetch_related("allocations__receipt").order_by("sold_at")]

    def get_money(self, obj):
        took = agents.money_in(obj)
        return {k: fmt(v) for k, v in took.items()} | {"total": fmt(sum(took.values(), ZERO))}

    def get_issued_by_name(self, obj):
        return obj.issued_by.full_name if obj.issued_by_id else ""

    def get_closed_by_name(self, obj):
        return obj.closed_by.full_name if obj.closed_by_id else ""


class AgentLoadViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """Stock given to agents. ?agent=, ?status=out|submitted|closed|cancelled|open, ?flagged=1.
    POST {agent_id, lines:[{item_id, quantity}], notes?}."""

    owner_only_actions = {"cancel"}

    permission_classes = [IsShop]
    filter_backends = []

    def get_queryset(self):
        qs = AgentLoad.objects.select_related("agent__user", "issued_by", "closed_by").annotate(pieces=Sum("lines__quantity_out"))
        p = self.request.query_params
        if p.get("agent"):
            qs = qs.filter(agent_id=p["agent"])
        st = p.get("status", "")
        if st == "open":
            qs = qs.filter(status__in=agents.OPEN)
        elif st:
            qs = qs.filter(status=st)
        if p.get("flagged") in ("1", "true"):
            qs = qs.filter(flagged=True)
        return qs

    def get_serializer_class(self):
        return LoadListSerializer if self.action == "list" else LoadDetailSerializer

    def _detail(self, load):
        return Response(LoadDetailSerializer(self.get_queryset().get(pk=load.pk)).data)

    def create(self, request, *args, **kwargs):
        d = request.data
        if not d.get("agent_id"):
            raise ValidationError({"agent": "Choose the agent."})
        agent = get_object_or_404(ShopAgent, pk=d["agent_id"])
        load = agents.issue_load(by=request.user, agent=agent, lines=d.get("lines") or [], notes=d.get("notes", ""))
        audit(request, "shop.load_issued", load, agent=agent.pk)
        r = self._detail(load)
        r.status_code = status.HTTP_201_CREATED
        return r

    @action(detail=True, methods=["post"])
    def add(self, request, pk=None):
        load = agents.add_to_load(by=request.user, load=self.get_object(), lines=request.data.get("lines") or [])
        audit(request, "shop.load_topped_up", load)
        return self._detail(load)

    @action(detail=True, methods=["post"], url_path="check-in")
    def check_in(self, request, pk=None):
        d = request.data
        load = agents.check_in(by=request.user, load=self.get_object(), returned=d.get("returned") or {},
                               cash_received=d.get("cash_received"), note=d.get("note", ""))
        audit(request, "shop.load_checked_in", load, flagged=load.flagged, cash_short=str(load.cash_short),
              stock_short=str(load.stock_short_value))
        return self._detail(load)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        load = agents.cancel_load(by=request.user, load=self.get_object(), reason=request.data.get("reason", ""))
        audit(request, "shop.load_cancelled", load)
        return self._detail(load)


# ---------- the agent's own app ----------

class IsAgent(BasePermission):
    message = "Field agent account required."

    def has_permission(self, request, view):
        u = request.user
        if not (u and u.is_authenticated and u.role == "agent" and u.is_active):
            return False
        request.agent = ShopAgent.objects.filter(user=u, is_active=True).first()
        return request.agent is not None


def _agent_sale(s: ShopSale):
    r = s.allocations.select_related("receipt").first()
    return {"client_ref": s.client_ref, "id": s.id, "number": s.number, "token": s.token, "total": str(s.total),
            "discount": str(s.discount), "sold_at": s.sold_at, "customer_name": s.customer_name, "customer_phone": s.customer_phone,
            "status": s.status, "method": r.receipt.method if r else "",
            "lines": [{"item_id": ln.item_id, "name": ln.description, "quantity": ln.quantity, "unit_price": str(ln.unit_price)} for ln in s.lines.all()]}


class AgentTodayView(APIView):
    """Everything the agent's phone needs, saved there for working offline."""

    permission_classes = [IsAgent]

    def get(self, request):
        a = request.agent
        s = ShopSettings.load()
        load = a.loads.filter(status__in=agents.OPEN).first()
        data = {
            "agent": {"id": a.id, "name": a.name, "commission_rate": str(a.rate), "can_discount": a.can_discount,
                      "max_discount_percent": str(a.max_discount_percent), "commission_owed": fmt(agents.commission_owed(a))},
            "shop": {"name": s.name, "phone": s.phone, "address": s.address, "payment_details": s.payment_details,
                     "receipt_footer": s.receipt_footer},
            "load": None, "sales": [], "fetched_at": timezone.now(),
        }
        if load:
            sold = agents.sold_per_item(load)
            data["load"] = {
                "id": load.id, "number": load.number, "status": load.status, "issued_at": load.issued_at,
                "lines": [{"item_id": ln.item_id, "name": ln.item.name, "brand": ln.item.brand, "part_number": ln.item.part_number,
                           "codes": [c for c in (ln.item.code, ln.item.barcode) if c], "unit_price": str(ln.unit_price),
                           "quantity_out": ln.quantity_out, "sold": sold.get(ln.item_id, 0), "agent_returned": ln.agent_returned}
                          for ln in load.lines.select_related("item")],
            }
            data["sales"] = [_agent_sale(x) for x in load.sales.prefetch_related("lines", "allocations__receipt").order_by("-sold_at")]
        recent = a.loads.filter(status=AgentLoad.Status.CLOSED).order_by("-closed_at")[:10]
        data["history"] = [{"number": ld.number, "closed_at": ld.closed_at, "sales_total": str(ld.sales_total),
                            "commission": str(ld.commission), "flagged": ld.flagged} for ld in recent]
        return Response(data)


class AgentSaleView(APIView):
    permission_classes = [IsAgent]

    def post(self, request):
        sale, created = agents.agent_sale(agent=request.agent, data=request.data)
        if created:
            audit(request, "shop.agent_sale", sale, total=str(sale.total))
        return Response(_agent_sale(sale), status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class AgentFinishView(APIView):
    permission_classes = [IsAgent]

    def post(self, request):
        d = request.data
        load = agents.submit_day(agent=request.agent, returns=d.get("returns") or {}, cash=d.get("cash"), note=d.get("note", ""))
        audit(request, "shop.agent_day_submitted", load)
        return Response({"number": load.number, "status": load.status})
