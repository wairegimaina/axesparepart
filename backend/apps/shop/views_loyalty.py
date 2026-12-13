"""Mechanics (fundis) and their loyalty points. Staff add mechanics and pick them on sales; the owner pays out."""

from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.core.audit import audit

from . import loyalty
from .models import MechanicPayout, ShopMechanic, ShopSale, ShopSettings
from .permissions import IsShop


class MechanicSerializer(serializers.ModelSerializer):
    points = serializers.SerializerMethodField()
    points_value = serializers.SerializerMethodField()

    class Meta:
        model = ShopMechanic
        fields = ["id", "name", "phone", "garage", "notes", "is_active", "points", "points_value", "created_at"]
        read_only_fields = ["created_at"]

    def _points(self, obj) -> int:
        if not hasattr(obj, "_points_cache"):
            obj._points_cache = obj.points()
        return obj._points_cache

    def get_points(self, obj):
        return self._points(obj)

    def get_points_value(self, obj):
        return f"{self._points(obj) * self.context['point_value']:.2f}" if "point_value" in self.context \
            else f"{self._points(obj) * ShopSettings.load().loyalty_point_value:.2f}"

    def validate_name(self, v):
        if not v.strip():
            raise serializers.ValidationError("Enter the mechanic's name.")
        return v.strip()

    def validate_phone(self, v):
        v = (v or "").strip()
        clash = ShopMechanic.objects.filter(phone=v).exclude(pk=getattr(self.instance, "pk", None)).first() if v else None
        if clash:
            raise serializers.ValidationError(f"{clash} already has this number.")
        return v


class MechanicPayoutSerializer(serializers.ModelSerializer):
    method_display = serializers.CharField(source="get_method_display", read_only=True)
    paid_by_name = serializers.SerializerMethodField()

    class Meta:
        model = MechanicPayout
        fields = ["id", "number", "points", "amount", "method", "method_display", "reference", "note", "paid_at",
                  "paid_by_name", "voided_at", "void_reason"]

    def get_paid_by_name(self, obj):
        return obj.paid_by.full_name if obj.paid_by_id else ""


class ShopMechanicViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, mixins.UpdateModelMixin,
                          viewsets.GenericViewSet):
    """
    Mechanics. ?search= (name, phone, garage), ?status=active (default) | archived | all.
    GET /{id}/sales/ (sales that earned points), /{id}/payouts/; POST /{id}/pay/ {points, method, reference?, note?};
    POST /{id}/payouts/{payout_id}/void/ {reason}.
    """

    owner_only_actions = {"pay", "void_payout"}
    permission_classes = [IsShop]
    serializer_class = MechanicSerializer
    http_method_names = ["get", "post", "patch"]
    filter_backends = []

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "point_value": ShopSettings.load().loyalty_point_value}

    def get_queryset(self):
        qs = ShopMechanic.objects.all()
        if self.action != "list":
            return qs
        p = self.request.query_params
        state = p.get("status", "active")
        if state == "active":
            qs = qs.filter(is_active=True)
        elif state == "archived":
            qs = qs.filter(is_active=False)
        if term := p.get("search", "").strip():
            qs = qs.filter(Q(name__icontains=term) | Q(phone__icontains=term) | Q(garage__icontains=term))
        return qs

    def perform_create(self, serializer):
        m = serializer.save(created_by=self.request.user)
        audit(self.request, "shop.mechanic_added", m, name=m.name)

    def perform_update(self, serializer):
        m = serializer.save()
        audit(self.request, "shop.mechanic_edited", m, fields=sorted(self.request.data.keys()))

    @action(detail=True, methods=["get"])
    def sales(self, request, pk=None):
        m = self.get_object()
        qs = m.sales.filter(status=ShopSale.Status.COMPLETED).order_by("-sold_at")[:200]
        return Response([{"id": s.id, "number": s.number, "sold_at": s.sold_at, "customer": s.display_customer,
                          "total": str(s.total), "points": s.mechanic_points} for s in qs])

    @action(detail=True, methods=["get"])
    def payouts(self, request, pk=None):
        return Response(MechanicPayoutSerializer(self.get_object().payouts.select_related("paid_by")[:200], many=True).data)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        m = self.get_object()
        d = request.data
        p = loyalty.pay_out(by=request.user, mechanic=m, points=d.get("points"), method=d.get("method", ""),
                            reference=d.get("reference", ""), note=d.get("note", ""))
        audit(request, "shop.loyalty_paid", p, points=p.points, amount=str(p.amount), mechanic=m.pk)
        return Response(MechanicPayoutSerializer(p).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path=r"payouts/(?P<payout_id>\d+)/void")
    def void_payout(self, request, pk=None, payout_id=None):
        m = self.get_object()
        p = loyalty.void_payout(get_object_or_404(m.payouts, pk=payout_id), request.data.get("reason", ""))
        audit(request, "shop.loyalty_payout_voided", p, reason=p.void_reason)
        return Response(MechanicPayoutSerializer(p).data)
