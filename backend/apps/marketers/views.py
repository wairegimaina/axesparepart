from decimal import Decimal

from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.audit import audit
from apps.core.models import MarketplaceSettings
from apps.core.permissions import IsAdmin
from apps.orders.models import Order
from apps.payments.models import SupplierPayout
from apps.reports.periods import parse_period

from . import services
from .models import Marketer, MarketerPayout


class IsMarketer(BasePermission):
    message = "Website agent account required."

    def has_permission(self, request, view):
        u = request.user
        m = getattr(u, "marketer", None) if u and u.is_authenticated and u.role == u.Role.MARKETER else None
        if m is None:
            return False
        request.marketer = m
        return True


def _profile(m: Marketer) -> dict:
    u = m.user
    return {"id": m.id, "name": m.name, "email": u.email, "phone": u.phone, "code": m.code,
            "commission_rate": m.commission_rate, "rate": m.rate, "is_active": m.is_active and u.is_active,
            "notes": m.notes, "created_at": m.created_at}


def _orders(m: Marketer, mine_user_id=None, limit=200) -> list:
    rows = []
    qs = (Order.objects.filter(marketer=m).select_related("marketer_commission")
          .order_by("-created_at")[:limit])
    for o in qs:
        c = getattr(o, "marketer_commission", None)
        placed_by_agent = o.customer_id == m.user_id
        rows.append({
            "number": o.number, "created_at": o.created_at, "status": o.status, "status_display": o.get_status_display(),
            "subtotal": o.subtotal, "total": o.total, "placed_by_agent": placed_by_agent,
            # Orders a customer placed through the link only show the first name to the agent.
            "customer": o.recipient_name if placed_by_agent or mine_user_id is None else (o.recipient_name.split(" ")[0]),
            "town": o.town,
            "commission": c.net_amount if c else None,
            "commission_expected": None if c or o.status == Order.Status.CANCELLED else services._round(o.subtotal * m.rate / 100),
        })
    return rows


def _stats(m: Marketer) -> dict:
    b = services.balances([m.id]).get(m.id, {"earned": services.ZERO, "paid": services.ZERO, "balance": services.ZERO})
    n = services.order_counts([m.id]).get(m.id, {"orders": 0, "sales": None})
    pending = Order.objects.filter(marketer=m).exclude(status__in=[Order.Status.COMPLETED, Order.Status.CANCELLED])
    return {**b, "orders": n["orders"], "sales": n["sales"] or services.ZERO, "open_orders": pending.count()}


# --- public ----------------------------------------------------------------------------------


class ReferralCodeView(APIView):
    """Checks an agent code typed at checkout or carried in a link."""

    permission_classes = [AllowAny]

    def get(self, request, code):
        m = services.by_code(code)
        if m is None:
            return Response({"detail": "No agent has this code."}, status=404)
        return Response({"code": m.code, "name": m.name})


# --- the agent's own page ----------------------------------------------------------------------


class MyAgentView(APIView):
    permission_classes = [IsMarketer]

    def get(self, request):
        m = request.marketer
        d0, d1, start, end = parse_period(request.query_params)
        return Response({"from": d0, "to": d1, "agent": _profile(m), "stats": _stats(m),
                         "statement": services.statement(m, start, end), "orders": _orders(m, mine_user_id=m.user_id)})


# --- admin -------------------------------------------------------------------------------------


class MarketerInSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=150, required=False)
    email = serializers.CharField(max_length=254, required=False)
    phone = serializers.CharField(max_length=20, required=False, allow_blank=True)
    password = serializers.CharField(max_length=128, required=False, allow_blank=True)
    code = serializers.CharField(max_length=30, required=False, allow_blank=True)
    commission_rate = serializers.CharField(max_length=10, required=False, allow_blank=True, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, max_length=2000)
    is_active = serializers.BooleanField(required=False)


class PayoutInSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"))
    method = serializers.ChoiceField(choices=SupplierPayout.Method.choices)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=80)
    note = serializers.CharField(required=False, allow_blank=True, max_length=255)
    paid_at = serializers.DateTimeField(required=False)


class AdminMarketerListView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request):
        qs = Marketer.objects.select_related("user")
        if q := request.query_params.get("search", "").strip():
            qs = qs.filter(Q(user__full_name__icontains=q) | Q(user__email__icontains=q) | Q(user__phone__icontains=q)
                           | Q(code__icontains=q))
        money, counts = services.balances(), services.order_counts()
        empty = {"earned": services.ZERO, "paid": services.ZERO, "balance": services.ZERO}
        rows = [{**_profile(m), **money.get(m.id, empty), **counts.get(m.id, {"orders": 0, "sales": services.ZERO})}
                for m in qs]
        return Response({"agents": rows, "rate_percent": MarketplaceSettings.load().marketer_commission_percent,
                         "total_owed": sum((r["balance"] for r in rows), services.ZERO)})

    def post(self, request):
        s = MarketerInSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        m = services.create_marketer(by=request.user, email=d.get("email"), full_name=d.get("full_name"),
                                     phone=d.get("phone", ""), password=d.get("password"), code=d.get("code", ""),
                                     commission_rate=d.get("commission_rate"), notes=d.get("notes", ""))
        audit(request, "marketer.created", m.user, code=m.code)
        return Response(_profile(m), status=201)


class AdminMarketerDetailView(APIView):
    permission_classes = [IsAdmin]

    def _get(self, pk):
        return get_object_or_404(Marketer.objects.select_related("user"), pk=pk)

    def _response(self, request, m):
        d0, d1, start, end = parse_period(request.query_params)
        return Response({"from": d0, "to": d1, "agent": _profile(m), "stats": _stats(m),
                         "statement": services.statement(m, start, end), "orders": _orders(m)})

    def get(self, request, pk):
        return self._response(request, self._get(pk))

    @transaction.atomic
    def patch(self, request, pk):
        m = self._get(pk)
        s = MarketerInSerializer(data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        d, u = s.validated_data, m.user
        if "full_name" in d:
            if not d["full_name"].strip():
                raise ValidationError({"full_name": "Enter the agent's name."})
            u.full_name = d["full_name"].strip()
        if "phone" in d:
            u.phone = d["phone"].strip()
        if "email" in d:
            email = d["email"].strip().lower()
            if "@" not in email:
                raise ValidationError({"email": "Enter a valid email."})
            if type(u).objects.filter(email__iexact=email).exclude(pk=u.pk).exists():
                raise ValidationError({"email": "This email already has an account on the site."})
            u.email = email
        if d.get("password"):
            if len(d["password"]) < 8:
                raise ValidationError({"password": "At least 8 characters."})
            u.set_password(d["password"])
        if "is_active" in d:
            m.is_active = u.is_active = d["is_active"]
        if d.get("code"):
            code = services.clean_code(d["code"])
            if Marketer.objects.filter(code=code).exclude(pk=m.pk).exists():
                raise ValidationError({"code": "Another agent has this code."})
            m.code = code
        if "commission_rate" in d:
            m.commission_rate = services.own_rate(d["commission_rate"])
        if "notes" in d:
            m.notes = d["notes"]
        u.save()
        m.save()
        audit(request, "marketer.updated", u, fields=sorted(k for k in d if k != "password"))
        return self._response(request, m)


class AdminMarketerPayoutView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, pk):
        m = get_object_or_404(Marketer.objects.select_related("user"), pk=pk)
        s = PayoutInSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        p = MarketerPayout.objects.create(marketer=m, recorded_by=request.user,
                                          paid_at=s.validated_data.pop("paid_at", None) or timezone.now(),
                                          **s.validated_data)
        audit(request, "marketer.paid", m.user, amount=str(p.amount), reference=p.reference)
        from apps.notifications.service import notify

        notify(m.user, "commission_payout", f"Commission payout of KES {p.amount:,.0f} sent",
               p.reference and f"Reference {p.reference}", "/account/agent")
        return AdminMarketerDetailView()._response(request, m)
