from decimal import Decimal

from django.test import TestCase

from apps.accounts.models import User
from apps.core.models import MarketplaceSettings
from apps.shop.models import ShopAgent, ShopCustomer, ShopItem, ShopSale, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class WholesaleTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.shop = client(self.admin)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500, wholesale_price=420)
        self.plug = ShopItem.objects.create(name="Spark plug", cost_price=150, selling_price=250)  # no wholesale price
        adjust(self.shoe, 20, ShopStockMovement.Reason.OPENING, self.admin)
        adjust(self.plug, 20, ShopStockMovement.Reason.OPENING, self.admin)
        self.garage = ShopCustomer.objects.create(name="Juma Garage", phone="0711000001", is_wholesale=True, credit_limit=10000)
        self.walk = ShopCustomer.objects.create(name="Ann", phone="0711000002", credit_limit=10000)

    def sale(self, **body):
        r = self.shop.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": 2}, {"item_id": self.plug.id, "quantity": 1}],
                                                "payment": None, **body}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return ShopSale.objects.get(pk=r.json()["id"])

    def test_wholesale_customer_gets_wholesale_prices(self):
        s = self.sale(customer_id=self.garage.id)
        self.assertTrue(s.wholesale)
        self.assertEqual(s.total, Decimal("1090.00"))  # 2 x 420 + 250 (no wholesale price: retail)
        shoe = s.lines.get(item=self.shoe)
        self.assertEqual((shoe.list_price, shoe.unit_price), (Decimal("420"), Decimal("420")))

    def test_retail_by_default_and_switch_can_override(self):
        self.assertEqual(self.sale(customer_id=self.walk.id).total, Decimal("1250.00"))
        s = self.sale(customer_id=self.garage.id, wholesale=False)
        self.assertFalse(s.wholesale)
        self.assertEqual(s.total, Decimal("1250.00"))
        self.assertTrue(self.sale(customer_id=self.walk.id, wholesale=True).wholesale)

    def test_quotation_keeps_wholesale_when_converted(self):
        r = self.shop.post("/api/shop/quotations/", {"customer_id": self.garage.id, "lines": [{"item_id": self.shoe.id, "quantity": 1}]}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()["wholesale"])
        r = self.shop.post(f"/api/shop/quotations/{r.json()['id']}/convert/", {"payment": {"method": "cash", "amount": "420"}}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        sale = ShopSale.objects.latest("id")
        self.assertTrue(sale.wholesale)
        self.assertEqual(sale.lines.get().list_price, Decimal("420"))


class AgentCommissionSettingTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.shop = client(self.admin)
        s = MarketplaceSettings.load()
        s.agent_commission_percent = Decimal("4")
        s.save()

    def add(self, email, **kw):
        r = self.shop.post("/api/shop/agents/", {"full_name": "Agent", "email": email, "password": "agent-pass-1", **kw}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def test_new_agents_follow_main_setting_unless_given_their_own(self):
        a = self.add("a@t.ke")
        self.assertEqual((a["commission_rate"], a["own_commission_rate"]), ("4.00", None))
        b = self.add("b@t.ke", commission_rate="6")
        self.assertEqual((b["commission_rate"], b["own_commission_rate"]), ("6.00", "6.00"))
        s = MarketplaceSettings.load()
        s.agent_commission_percent = Decimal("5")
        s.save()
        self.assertEqual(ShopAgent.objects.get(pk=a["id"]).rate, Decimal("5"))
        self.assertEqual(ShopAgent.objects.get(pk=b["id"]).rate, Decimal("6"))
        r = self.shop.patch(f"/api/shop/agents/{b['id']}/", {"commission_rate": ""}, format="json")
        self.assertEqual(r.json()["commission_rate"], "5.00")

    def test_admin_settings_has_agent_commission(self):
        r = self.shop.patch("/api/admin/settings/", {"agent_commission_percent": "3.5"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["agent_commission_percent"], "3.50")
        self.assertEqual(MarketplaceSettings.load().agent_commission_percent, Decimal("3.5"))
