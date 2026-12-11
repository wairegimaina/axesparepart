import uuid

from django.test import TestCase

from apps.accounts.models import User
from apps.shop.models import AgentLoad, ShopItem, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class AgentTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.shop = client(self.admin)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500)
        self.plug = ShopItem.objects.create(name="Spark plug", barcode="4006381333931", cost_price=150, selling_price=250)
        adjust(self.shoe, 20, ShopStockMovement.Reason.OPENING, self.admin)
        adjust(self.plug, 20, ShopStockMovement.Reason.OPENING, self.admin)
        r = self.shop.post("/api/shop/agents/", {"full_name": "Peter Agent", "email": "peter@t.ke", "phone": "0722000000",
                                                 "password": "agent-pass-1", "commission_rate": "5"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.agent_id = r.json()["id"]
        self.agent = client(User.objects.get(email="peter@t.ke"))

    def load(self, **kw):
        r = self.shop.post("/api/shop/loads/", {"agent_id": self.agent_id, "lines": [
            {"item_id": self.shoe.id, "quantity": 5}, {"item_id": self.plug.id, "quantity": 10}], **kw}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def sell(self, lines, expect=201, **body):
        body.setdefault("client_ref", str(uuid.uuid4()))
        r = self.agent.post("/api/shop/agent/sales/", {"lines": lines, **body}, format="json")
        self.assertEqual(r.status_code, expect, r.content)
        return r.json()

    def test_agent_cannot_use_shop_api_and_needs_a_load(self):
        self.assertEqual(self.agent.get("/api/shop/items/").status_code, 403)
        self.assertEqual(self.shop.get("/api/shop/agent/today/").status_code, 403)
        self.assertIsNone(self.agent.get("/api/shop/agent/today/").json()["load"])
        self.assertIn("no stock out", str(self.sell([{"item_id": self.shoe.id, "quantity": 1}], expect=400)))

    def test_full_day_with_shortage_and_cash_short(self):
        ld = self.load()
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 15)
        self.assertEqual(self.shop.post("/api/shop/loads/", {"agent_id": self.agent_id, "lines": [{"item_id": self.shoe.id, "quantity": 1}]},
                                        format="json").status_code, 400)  # one open load at a time
        today = self.agent.get("/api/shop/agent/today/").json()
        self.assertEqual([ln["quantity_out"] for ln in today["load"]["lines"]], [5, 10])
        self.assertIn("4006381333931", today["load"]["lines"][1]["codes"])
        ref = str(uuid.uuid4())
        tok = "abcdefghijklmnopqrstuv"
        s1 = self.sell([{"item_id": self.shoe.id, "quantity": 2}], client_ref=ref, token=tok,
                       customer_phone="0711222333", payment={"method": "cash", "amount": "1000"})
        self.assertEqual((s1["total"], s1["token"]), ("1000.00", tok))
        again = self.sell([{"item_id": self.shoe.id, "quantity": 2}], expect=200, client_ref=ref)  # resent: saved once
        self.assertEqual(again["number"], s1["number"])
        self.assertEqual(self.shop.get(f"/api/shop/public/{tok}/").status_code, 200)
        self.sell([{"item_id": self.plug.id, "quantity": 4}], payment={"method": "mpesa", "amount": "1000", "reference": "QX1"})
        self.assertIn("don't have that many", str(self.sell([{"item_id": self.shoe.id, "quantity": 4}], expect=400)))
        # Shop staff top up during the day.
        self.assertEqual(self.shop.post(f"/api/shop/loads/{ld['id']}/add/", {"lines": [{"item_id": self.shoe.id, "quantity": 1}]},
                                        format="json").status_code, 200)
        # Agent finishes: says 4 shoes and 6 plugs left, has KES 1000 cash.
        r = self.agent.post("/api/shop/agent/finish/", {"returns": {str(self.shoe.id): 4, str(self.plug.id): 6}, "cash": "1000"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIn("no stock out", str(self.sell([{"item_id": self.shoe.id, "quantity": 1}], expect=400)))
        # Staff count: only 3 shoes came back (1 short) and 900 cash (100 short).
        r = self.shop.post(f"/api/shop/loads/{ld['id']}/check-in/", {"returned": {str(self.shoe.id): 3, str(self.plug.id): 6},
                                                                     "cash_received": "900"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        d = r.json()
        self.assertEqual((d["status"], d["flagged"], d["cash_expected"], d["cash_short"], d["stock_short_value"]),
                         ("closed", True, "1000.00", "100.00", "500.00"))
        self.assertEqual((d["sales_total"], d["commission"], d["money"]["mpesa"]), ("2000.00", "100.00", "1000.00"))
        self.assertEqual([(ln["sold"], ln["quantity_returned"], ln["quantity_short"]) for ln in d["lines"]], [(2, 3, 1), (4, 6, 0)])
        self.shoe.refresh_from_db()
        self.plug.refresh_from_db()
        self.assertEqual((self.shoe.quantity, self.plug.quantity), (17, 16))  # 20-6+3, 20-10+6
        # Commission: owed 100, pay it.
        self.assertEqual(self.shop.get(f"/api/shop/agents/{self.agent_id}/").json()["commission_owed"], "100.00")
        self.assertEqual(self.shop.post(f"/api/shop/agents/{self.agent_id}/pay/", {"amount": "150", "method": "cash"}, format="json").status_code, 400)
        self.assertEqual(self.shop.post(f"/api/shop/agents/{self.agent_id}/pay/", {"amount": "100", "method": "cash"}, format="json").status_code, 201)
        self.assertEqual(self.shop.get(f"/api/shop/agents/{self.agent_id}/").json()["commission_owed"], "0.00")
        # Closed loads can't have sales cancelled.
        r = self.shop.post(f"/api/shop/sales/{s1['id']}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_discounts_only_when_allowed(self):
        self.load()
        line = [{"item_id": self.shoe.id, "quantity": 2, "unit_price": "450"}]
        self.assertIn("can't give discounts", str(self.sell(line, expect=400, payment={"method": "cash", "amount": "900"})))
        self.assertIn("full payment", str(self.sell([{"item_id": self.shoe.id, "quantity": 1}], expect=400, payment={"method": "cash", "amount": "100"})))
        self.shop.patch(f"/api/shop/agents/{self.agent_id}/", {"can_discount": True, "max_discount_percent": "5"}, format="json")
        self.assertIn("more discount", str(self.sell(line, expect=400, payment={"method": "cash", "amount": "900"})))
        s = self.sell([{"item_id": self.shoe.id, "quantity": 2}], discount="50", payment={"method": "cash", "amount": "950"})
        self.assertEqual(s["total"], "950.00")

    def test_cancel_sale_returns_to_load_and_cancel_load(self):
        ld = self.load()
        s = self.sell([{"item_id": self.shoe.id, "quantity": 5}], payment={"method": "cash", "amount": "2500"})
        self.assertEqual(self.shop.post(f"/api/shop/loads/{ld['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)
        rid = self.shop.get(f"/api/shop/sales/{s['id']}/").json()["receipts"][0]["id"]
        self.shop.post(f"/api/shop/receipts/{rid}/void/", {"reason": "customer returned"}, format="json")
        self.assertEqual(self.shop.post(f"/api/shop/sales/{s['id']}/cancel/", {"reason": "returned"}, format="json").status_code, 200)
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 15)  # back on the agent's load, not the shelf
        self.sell([{"item_id": self.shoe.id, "quantity": 5}], payment={"method": "cash", "amount": "2500"})
        self.assertEqual(self.shop.post(f"/api/shop/loads/{ld['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)

    def test_cancel_unused_load_and_switch_off_agent(self):
        ld = self.load()
        r = self.shop.post(f"/api/shop/loads/{ld['id']}/cancel/", {"reason": "agent sick"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 20)
        self.assertEqual(AgentLoad.objects.get(pk=ld["id"]).status, "cancelled")
        self.shop.patch(f"/api/shop/agents/{self.agent_id}/", {"is_active": False}, format="json")
        self.assertEqual(self.agent.get("/api/shop/agent/today/").status_code, 403)
