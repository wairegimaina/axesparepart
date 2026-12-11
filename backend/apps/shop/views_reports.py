from datetime import date

from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.core.audit import audit

from . import reports
from .models import ShopExpense
from .permissions import IsShop, IsShopOwner


def _period(request) -> tuple[date, date]:
    today = timezone.localdate()
    start = parse_date(request.query_params.get("from", "") or "") or today.replace(day=1)
    end = parse_date(request.query_params.get("to", "") or "") or today
    if end < start:
        raise ValidationError({"to": "The end date is before the start date."})
    if (end - start).days > 400:
        raise ValidationError({"from": "Choose at most about a year at a time."})
    return start, end


class ReportView(APIView):
    """Everything for the reports page, for ?from=&to= (default: this month so far). Owner only."""

    permission_classes = [IsShopOwner]

    def get(self, request):
        return Response(reports.build(*_period(request)))


class ReportExportView(APIView):
    permission_classes = [IsShopOwner]

    def get(self, request):
        start, end = _period(request)
        data = reports.to_excel(reports.build(start, end))
        resp = HttpResponse(data, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        resp["Content-Disposition"] = f'attachment; filename="axe-shop-report-{start}-to-{end}.xlsx"'
        return resp


# ---------- expenses ----------

class ExpenseSerializer(serializers.ModelSerializer):
    category_display = serializers.CharField(source="get_category_display", read_only=True)
    method_display = serializers.CharField(source="get_method_display", read_only=True)
    recorded_by_name = serializers.SerializerMethodField()

    class Meta:
        model = ShopExpense
        fields = ["id", "spent_on", "category", "category_display", "description", "amount", "method", "method_display",
                  "reference", "recorded_by_name", "created_at"]
        read_only_fields = ["created_at"]

    def get_recorded_by_name(self, obj):
        return obj.recorded_by.full_name if obj.recorded_by_id else ""

    def validate_description(self, v):
        if not v.strip():
            raise serializers.ValidationError("Say what it was for.")
        return v.strip()

    def validate_spent_on(self, v):
        if v > timezone.localdate():
            raise serializers.ValidationError("Can't be in the future.")
        return v


class ShopExpenseViewSet(viewsets.ModelViewSet):
    """Shop expenses. ?from=&to=, ?category=, ?search=. Staff can record them; only the owner edits or deletes."""

    permission_classes = [IsShop]
    owner_only_actions = {"partial_update", "update", "destroy"}
    serializer_class = ExpenseSerializer
    http_method_names = ["get", "post", "patch", "delete"]
    filter_backends = []

    def get_queryset(self):
        qs = ShopExpense.objects.select_related("recorded_by")
        p = self.request.query_params
        if d := parse_date(p.get("from", "") or ""):
            qs = qs.filter(spent_on__gte=d)
        if d := parse_date(p.get("to", "") or ""):
            qs = qs.filter(spent_on__lte=d)
        if p.get("category"):
            qs = qs.filter(category=p["category"])
        if term := p.get("search", "").strip():
            qs = qs.filter(description__icontains=term)
        return qs

    def perform_create(self, serializer):
        e = serializer.save(recorded_by=self.request.user)
        audit(self.request, "shop.expense_added", e, amount=str(e.amount))

    def perform_update(self, serializer):
        e = serializer.save()
        audit(self.request, "shop.expense_edited", e, amount=str(e.amount))

    def perform_destroy(self, instance):
        audit(self.request, "shop.expense_deleted", instance, amount=str(instance.amount), description=instance.description)
        instance.delete()

    @action(detail=False, methods=["get"])
    def categories(self, request):
        return Response([{"value": v, "label": label} for v, label in ShopExpense.Category.choices])


# ---------- shop staff accounts ----------

class StaffSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "full_name", "email", "phone", "is_active", "last_login", "date_joined"]
        read_only_fields = ["last_login", "date_joined"]


class ShopStaffViewSet(mixins.ListModelMixin, mixins.CreateModelMixin, mixins.UpdateModelMixin, viewsets.GenericViewSet):
    """People who work in the shop: they sell, receive stock and check agents in, but can't see reports,
    change settings, void or cancel, or pay anyone. Owner only."""

    permission_classes = [IsShopOwner]
    serializer_class = StaffSerializer
    http_method_names = ["get", "post", "patch"]
    filter_backends = []
    pagination_class = None

    def get_queryset(self):
        return User.objects.filter(role=User.Role.SHOP).order_by("-is_active", "full_name")

    def create(self, request, *args, **kwargs):
        d = request.data
        email = str(d.get("email") or "").strip().lower()
        name = str(d.get("full_name") or "").strip()
        if not name:
            raise ValidationError({"full_name": "Enter their name."})
        if "@" not in email:
            raise ValidationError({"email": "Enter their email (they sign in with it)."})
        if User.objects.filter(email__iexact=email).exists():
            raise ValidationError({"email": "This email already has an account on the site. Use another one."})
        if len(d.get("password") or "") < 8:
            raise ValidationError({"password": "At least 8 characters."})
        u = User.objects.create_user(email=email, password=d["password"], full_name=name[:150],
                                     phone=str(d.get("phone") or "").strip()[:20], role=User.Role.SHOP)
        audit(request, "shop.staff_added", u, name=u.full_name)
        return Response(StaffSerializer(u).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        u = self.get_object()
        d = request.data
        if "full_name" in d:
            if not str(d["full_name"]).strip():
                raise ValidationError({"full_name": "Enter their name."})
            u.full_name = str(d["full_name"]).strip()[:150]
        if "phone" in d:
            u.phone = str(d["phone"]).strip()[:20]
        if d.get("password"):
            if len(d["password"]) < 8:
                raise ValidationError({"password": "At least 8 characters."})
            u.set_password(d["password"])
        if "is_active" in d:
            u.is_active = bool(d["is_active"])
        u.save()
        audit(request, "shop.staff_edited", u, fields=sorted(k for k in d.keys() if k != "password") + (["password"] if d.get("password") else []))
        return Response(StaffSerializer(u).data)
