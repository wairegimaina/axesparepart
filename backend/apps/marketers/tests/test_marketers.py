from decimal import Decimal

from django.test import TestCase, override_settings

from apps.accounts.models import User
from apps.core.models import MarketplaceSettings
from apps.marketers import services
from apps.marketers.models import Marketer, MarketerCommission
from apps.orders.models import Order, SupplierOrder
from apps.orders.tests import test_orders as base
from apps.orders.tests.test_orders import client


@override_settings(CLOUDINARY_URL="", CELERY_TASK_ALWAYS_EAGER=True)
class WebsiteAgentTests(TestCase):
    setUp_base = base.OrderFlowTests.setUp
    _supplier = base.OrderFlowTests._supplier
    _listing = base.OrderFlowTests._listing
    checkout = base.OrderFlowTests.checkout
    admin_post = base.OrderFlowTests.admin_post

    def setUp(self):
        self.setUp_base()
        MarketplaceSettings.objects.filter(pk=1).update(marketer_commission_percent=Decimal("2"))
        r = client(self.admin).post("/api/admin/marketers/", {
            "full_name": "John Kamau", "email": "john@agents.ke", "phone": "0711000000", "password": "agent-pass-123",
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.agent = Marketer.objects.get(pk=r.json()["id"])
        self.items = [{"listing_id": self.a_oil.id, "quantity": 2}, {"listing_id": self.b_air.id, "quantity": 1}]

    def complete(self, number):
        self.admin_post(f"/api/admin/orders/{number}/verify/", {"delivery_fee": "450"})
        for so in SupplierOrder.objects.filter(order__number=number):
            so.status = SupplierOrder.Status.COLLECTED
            so.save()
        self.admin_post(f"/api/admin/orders/{number}/dispatch/", {"courier": "G4S"})
        self.admin_post(f"/api/admin/orders/{number}/deliver/")
        self.admin_post(f"/api/admin/orders/{number}/payment/", {"amount": "4850", "method": "cash_on_delivery"})
        return self.admin_post(f"/api/admin/orders/{number}/complete/")

    def test_new_agent_is_a_website_agent_not_a_shop_agent(self):
        u = self.agent.user
        self.assertEqual(u.role, User.Role.MARKETER)
        self.assertFalse(hasattr(u, "shop_agent"))
        self.assertTrue(self.agent.code.startswith("JOHN"))
        # Shop pages and the shop agent app are closed to them.
        self.assertEqual(client(u).get("/api/shop/items/").status_code, 403)
        self.assertEqual(client(u).get("/api/shop/agent/today/").status_code, 403)

    def test_customer_ordering_with_agent_code_credits_the_agent(self):
        self.items = [{"listing_id": self.b_air.id, "quantity": 1}]
        r = self.checkout(self.items, ref=self.agent.code.lower())
        self.assertEqual(r.status_code, 201, r.content)
        order = Order.objects.get(number=r.json()["number"])
        self.assertEqual(order.marketer, self.agent)
        # A wrong or switched-off code credits nobody.
        self.assertIsNone(Order.objects.get(number=self.checkout(self.items, ref="NOPE1").json()["number"]).marketer)
        self.agent.is_active = False
        self.agent.save()
        self.assertIsNone(Order.objects.get(number=self.checkout(self.items, ref=self.agent.code).json()["number"]).marketer)

    def test_agent_places_an_order_for_a_customer(self):
        r = self.checkout(self.items, user=self.agent.user, ref="SOMEONEELSE")
        self.assertEqual(r.status_code, 201, r.content)
        order = Order.objects.get(number=r.json()["number"])
        self.assertEqual((order.customer, order.marketer), (self.agent.user, self.agent))
        mine = client(self.agent.user).get("/api/account/agent/").json()
        self.assertEqual(mine["orders"][0]["number"], order.number)
        self.assertTrue(mine["orders"][0]["placed_by_agent"])
        self.assertEqual(Decimal(str(mine["orders"][0]["commission_expected"])), Decimal("88.00"))

    def test_commission_earned_on_completion_and_paid_out(self):
        number = self.checkout(self.items, ref=self.agent.code).json()["number"]
        self.assertFalse(MarketerCommission.objects.exists())
        o = self.complete(number)
        c = MarketerCommission.objects.get(order__number=number)
        self.assertEqual((c.base_amount, c.rate_percent, c.amount), (Decimal("4400.00"), Decimal("2.00"), Decimal("88.00")))
        self.assertEqual(o["marketer"]["code"], self.agent.code)
        # A refund takes back the same share.
        self.admin_post(f"/api/admin/orders/{number}/refund/", {"amount": "485", "method": "cash", "reason": "Returned"})
        c.refresh_from_db()
        self.assertEqual(c.net_amount, Decimal("79.20"))
        d = self.admin_post(f"/api/admin/marketers/{self.agent.id}/payout/", {"amount": "50", "method": "cash"})
        self.assertEqual(Decimal(str(d["stats"]["balance"])), Decimal("29.20"))
        rows = client(self.admin).get("/api/admin/marketers/").json()["agents"]
        self.assertEqual((rows[0]["orders"], Decimal(str(rows[0]["balance"]))), (1, Decimal("29.20")))

    def test_own_rate_overrides_settings(self):
        r = client(self.admin).patch(f"/api/admin/marketers/{self.agent.id}/", {"commission_rate": "5"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        number = self.checkout(self.items, ref=self.agent.code).json()["number"]
        self.complete(number)
        self.assertEqual(MarketerCommission.objects.get().amount, Decimal("220.00"))

    def test_code_check_and_permissions(self):
        self.assertEqual(client().get(f"/api/agents/code/{self.agent.code}/").json()["name"], "John Kamau")
        self.assertEqual(client().get("/api/agents/code/NOPE1/").status_code, 404)
        self.assertEqual(client(self.customer).get("/api/account/agent/").status_code, 403)
        self.assertEqual(client(self.customer).get("/api/admin/marketers/").status_code, 403)
        self.assertEqual(client(self.agent.user).get("/api/admin/marketers/").status_code, 403)

    def test_duplicate_code_and_email_refused(self):
        r = client(self.admin).post("/api/admin/marketers/", {
            "full_name": "Jane", "email": "john@agents.ke", "password": "agent-pass-123"}, format="json")
        self.assertEqual(r.status_code, 400)
        r = client(self.admin).post("/api/admin/marketers/", {
            "full_name": "Jane", "email": "jane@agents.ke", "password": "agent-pass-123", "code": self.agent.code},
            format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(services.clean_code("ab-12 c"), "AB12C")
