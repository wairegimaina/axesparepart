import uuid
from io import BytesIO

from django.test import TestCase
from django.utils import timezone
from openpyxl import load_workbook

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class ReportAndStaffTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.owner)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500)
        self.plug = ShopItem.objects.create(name="Spark plug", cost_price=100, selling_price=250)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.owner)
        adjust(self.plug, 10, ShopStockMovement.Reason.OPENING, self.owner)

    def test_report_figures_and_excel(self):
        # Shop sale: 2 shoes (1000) + 2 plugs (500), discount 150 -> 1350, cost 800.
        r = self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": 2}, {"item_id": self.plug.id, "quantity": 2}],
                                              "discount": "150", "payment": {"method": "cash", "amount": "1350"}}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        # Agent day: sells 1 shoe (500) by M-Pesa, 5% commission, 1 plug short.
        a = self.api.post("/api/shop/agents/", {"full_name": "Peter", "email": "p@t.ke", "password": "agent-pass-1", "commission_rate": "5"}, format="json").json()
        ld = self.api.post("/api/shop/loads/", {"agent_id": a["id"], "lines": [{"item_id": self.shoe.id, "quantity": 2}, {"item_id": self.plug.id, "quantity": 1}]}, format="json").json()
        agent = client(User.objects.get(email="p@t.ke"))
        self.assertEqual(agent.post("/api/shop/agent/sales/", {"client_ref": str(uuid.uuid4()), "lines": [{"item_id": self.shoe.id, "quantity": 1}],
                                                               "payment": {"method": "mpesa", "amount": "500", "reference": "Q1"}}, format="json").status_code, 201)
        self.api.post(f"/api/shop/loads/{ld['id']}/check-in/", {"returned": {str(self.shoe.id): 1, str(self.plug.id): 0}, "cash_received": "0"}, format="json")
        # Expense 200.
        self.assertEqual(self.api.post("/api/shop/expenses/", {"spent_on": str(timezone.localdate()), "category": "transport",
                                                               "description": "Boda delivery", "amount": "200"}, format="json").status_code, 201)
        rep = self.api.get("/api/shop/reports/").json()
        s = rep["summary"]
        self.assertEqual((s["sales_count"], s["revenue"], s["cost"], s["gross_profit"], s["agent_revenue"]), (2, "1850.00", "1100.00", "750.00", "500.00"))
        # net = 750 - 200 expenses - 25 commission - 250 plug short
        self.assertEqual((s["expenses"], s["commission"], s["shortages"], s["net_profit"]), ("200.00", "25.00", "250.00", "275.00"))
        self.assertEqual((rep["money_in"]["by_method"]["cash"], rep["money_in"]["by_method"]["mpesa"]), ("1350.00", "500.00"))
        shoe = next(p for p in rep["parts"] if p["item_id"] == self.shoe.id)
        self.assertEqual((shoe["quantity"], shoe["revenue"], shoe["cost"]), (3, "1400.00", "900.00"))  # 1000*0.9 + 500
        self.assertEqual(rep["agents"][0]["short_days"], 1)
        self.assertEqual(rep["now"]["stock_value_cost"], "2800.00")  # 7 shoes*300 + 7 plugs*100
        x = self.api.get("/api/shop/reports/export/")
        self.assertEqual(x.status_code, 200)
        wb = load_workbook(BytesIO(x.content))
        self.assertIn("Parts", wb.sheetnames)
        self.assertEqual(self.api.get("/api/shop/reports/?from=2026-02-01&to=2026-01-01").status_code, 400)

    def test_shop_staff_can_work_but_not_owner_things(self):
        r = self.api.post("/api/shop/staff/", {"full_name": "Jane Counter", "email": "jane@t.ke", "password": "staff-pass-1"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        staff = client(User.objects.get(email="jane@t.ke"))
        self.assertEqual(staff.get("/api/shop/items/").status_code, 200)
        s = staff.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": 1}], "payment": {"method": "cash", "amount": "500"}}, format="json")
        self.assertEqual(s.status_code, 201, s.content)
        self.assertNotIn("profit", s.json())
        self.assertNotIn("cost_total", s.json())
        sid = s.json()["id"]
        self.assertEqual(staff.post("/api/shop/expenses/", {"spent_on": str(timezone.localdate()), "description": "Tea", "amount": "50"}, format="json").status_code, 201)
        for method, url in [("post", f"/api/shop/sales/{sid}/cancel/"), ("get", "/api/shop/reports/"), ("patch", "/api/shop/settings/"),
                            ("get", "/api/shop/staff/"), ("post", "/api/shop/agents/"), ("get", "/api/shop/supplier-payments/"),
                            ("delete", f"/api/shop/items/{self.shoe.id}/"), ("get", "/api/admin/orders/")]:
            self.assertEqual(getattr(staff, method)(url, {}, format="json").status_code, 403, url)
        self.assertEqual(staff.get("/api/shop/settings/").status_code, 200)
        exp = self.api.get("/api/shop/expenses/").json()["results"][0]
        self.assertEqual(staff.delete(f"/api/shop/expenses/{exp['id']}/").status_code, 403)
        self.assertEqual(self.api.delete(f"/api/shop/expenses/{exp['id']}/").status_code, 204)
        # Switching staff off.
        self.api.patch(f"/api/shop/staff/{r.json()['id']}/", {"is_active": False}, format="json")
        self.assertFalse(User.objects.get(email="jane@t.ke").is_active)
