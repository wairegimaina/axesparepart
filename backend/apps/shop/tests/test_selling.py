import json
from datetime import timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import User
from apps.shop.models import ShopCustomer, ShopItem, ShopSale, ShopSettings, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class SellingTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.admin)
        self.shoe = ShopItem.objects.create(name="Brake shoe", brand="TVS", part_number="N9", cost_price=350, selling_price=550)
        self.plug = ShopItem.objects.create(name="Spark plug", brand="NGK", cost_price=180, selling_price=300)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.admin)
        adjust(self.plug, 20, ShopStockMovement.Reason.OPENING, self.admin)
        self.garage = ShopCustomer.objects.create(name="John", business_name="Kamau Garage", phone="0712345678",
                                                  credit_limit=5000, payment_terms_days=30)

    def sell(self, lines, expect=201, **body):
        r = self.api.post("/api/shop/sales/", {"lines": lines, **body}, format="json")
        self.assertEqual(r.status_code, expect, r.content)
        return r.json()

    def test_cash_sale_takes_stock_records_cost_and_change(self):
        s = self.sell([{"item_id": self.shoe.id, "quantity": 2}, {"item_id": self.plug.id, "quantity": 1, "unit_price": "280"},
                       {"description": "Fitting labour", "quantity": 1, "unit_price": "200"}],
                      payment={"method": "cash", "amount": "1580", "tendered": "2000"})
        self.assertRegex(s["number"], r"^INV-\d{4}-00001$")
        self.assertEqual((s["total"], s["amount_paid"], s["payment_status"], s["cost_total"], s["profit"]),
                         ("1580.00", "1580.00", "paid", "880.00", "700.00"))
        self.assertEqual(s["document"]["title"], "Receipt")
        self.assertEqual((s["document"]["payments"][0]["tendered"], s["document"]["payments"][0]["change"]), ("2000.00", "420.00"))
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 8)
        self.assertTrue(self.shoe.movements.filter(reason="sold", change=-2, note=s["number"]).exists())
        # Customers never see costs on the shared copy.
        public = self.api.get(f"/api/shop/public/{s['token']}/").json()
        self.assertNotIn("cost", json.dumps(public))
        self.assertEqual(public["number"], s["number"])

    def test_cannot_sell_more_than_in_stock(self):
        r = self.sell([{"item_id": self.shoe.id, "quantity": 11}], expect=400, payment={"method": "cash", "amount": "6050"})
        self.assertIn("Not enough stock", str(r["lines"]))
        self.assertEqual(ShopSale.objects.count(), 0)

    def test_credit_needs_a_customer_and_respects_the_limit(self):
        r = self.sell([{"item_id": self.shoe.id, "quantity": 1}], expect=400)
        self.assertIn("customer", r)
        s = self.sell([{"item_id": self.shoe.id, "quantity": 6}], customer_id=self.garage.id,
                      payment={"method": "mpesa", "amount": "300", "reference": "SLK4H7"})
        self.assertEqual((s["balance"], s["payment_status"]), ("3000.00", "part_paid"))
        self.assertEqual(s["due_date"], str(timezone.localdate() + timedelta(days=30)))
        # Owes 3000 of 5000: another 2500 on credit is too much.
        r = self.sell([{"item_id": self.shoe.id, "quantity": 1}, {"description": "Oil", "quantity": 1, "unit_price": "1950"}],
                      customer_id=self.garage.id, expect=400)
        self.assertIn("Take at least KES 500", str(r["amount"]))
        # M-Pesa needs its code
        r = self.sell([{"item_id": self.plug.id, "quantity": 1}], customer_id=self.garage.id, expect=400,
                      payment={"method": "mpesa", "amount": "300"})
        self.assertIn("reference", r)

    def test_customer_payment_pays_oldest_first_and_statement(self):
        a = self.sell([{"item_id": self.plug.id, "quantity": 5}], customer_id=self.garage.id)  # 1500
        b = self.sell([{"item_id": self.shoe.id, "quantity": 2}], customer_id=self.garage.id)  # 1100
        r = self.api.post(f"/api/shop/customers/{self.garage.id}/pay/", {"amount": "2000", "method": "cash"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual([(x["number"], x["amount"]) for x in r.json()["applied_to"]], [(a["number"], "1500.00"), (b["number"], "500.00")])
        r = self.api.post(f"/api/shop/customers/{self.garage.id}/pay/", {"amount": "700", "method": "cash"}, format="json")
        self.assertIn("Only KES 600.00", str(r.json()["amount"]))

        st = self.api.get(f"/api/shop/customers/{self.garage.id}/statement/").json()
        self.assertEqual([e["balance"] for e in st["entries"]], ["1500.00", "2600.00", "600.00"])
        self.assertEqual(st["closing"], "600.00")
        cust = self.api.get("/api/shop/customers/", {"owing": 1}).json()["results"]
        self.assertEqual((cust[0]["display_name"], cust[0]["balance"]), ("Kamau Garage", "600.00"))
        debt = self.api.get("/api/shop/customers/debtors/").json()
        self.assertEqual((debt["totals"]["total"], debt["customers"][0]["0_30"]), ("600.00", "600.00"))

    def test_void_receipt_then_cancel_sale_puts_stock_back(self):
        s = self.sell([{"item_id": self.shoe.id, "quantity": 3}], payment={"method": "cash", "amount": "1650"})
        r = self.api.post(f"/api/shop/sales/{s['id']}/cancel/", {"reason": "Wrong part"}, format="json")
        self.assertEqual(r.status_code, 400)  # paid: void the payment first
        receipt_id = s["receipts"][0]["id"]
        self.assertEqual(self.api.post(f"/api/shop/receipts/{receipt_id}/void/", {}, format="json").status_code, 400)  # needs reason
        self.api.post(f"/api/shop/receipts/{receipt_id}/void/", {"reason": "Refunded"}, format="json")
        r = self.api.post(f"/api/shop/sales/{s['id']}/cancel/", {"reason": "Wrong part"}, format="json")
        self.assertEqual(r.json()["status"], "cancelled", r.content)
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 10)
        self.assertTrue(self.shoe.movements.filter(reason="cancelled", change=3).exists())

    def test_quotation_edit_convert_and_vat(self):
        ShopSettings.objects.update_or_create(pk=1, defaults={"vat_enabled": True, "vat_rate": Decimal("16")})
        r = self.api.post("/api/shop/quotations/", {"customer_name": "Walk-in Ali", "customer_phone": "0700000001",
                                                   "lines": [{"item_id": self.shoe.id, "quantity": 2}], "discount": "100"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        q = r.json()
        self.assertRegex(q["number"], r"^QUO-")
        self.assertEqual((q["total"], q["document"]["vat_amount"]), ("1000.00", "137.93"))
        self.assertEqual(ShopItem.objects.get(pk=self.shoe.pk).quantity, 10)  # quotes don't touch stock
        r = self.api.patch(f"/api/shop/quotations/{q['id']}/", {"customer_name": "Walk-in Ali",
                                                               "lines": [{"item_id": self.shoe.id, "quantity": 3}]}, format="json")
        self.assertEqual(r.json()["total"], "1650.00")
        r = self.api.post(f"/api/shop/quotations/{q['id']}/convert/", {"payment": {"method": "cash", "amount": "1650"}}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((r.json()["payment_status"], r.json()["quotation_number"]), ("paid", q["number"]))
        self.assertEqual(ShopItem.objects.get(pk=self.shoe.pk).quantity, 7)
        self.assertEqual(self.api.post(f"/api/shop/quotations/{q['id']}/convert/", {}, format="json").status_code, 400)

    def test_lists_filter_and_staff_kept_out(self):
        self.sell([{"item_id": self.plug.id, "quantity": 1}], payment={"method": "cash", "amount": "300"})
        self.sell([{"item_id": self.plug.id, "quantity": 2}], customer_id=self.garage.id)
        statuses = lambda st: [s["payment_status"] for s in self.api.get("/api/shop/sales/", {"status": st}).json()["results"]]  # noqa: E731
        self.assertEqual(statuses("paid"), ["paid"])
        self.assertEqual(statuses("owing"), ["unpaid"])
        ShopSale.objects.filter(customer=self.garage).update(due_date=timezone.localdate() - timedelta(days=1))
        self.assertEqual(statuses("overdue"), ["overdue"])
        staff = User.objects.create_user(email="caller@t.ke", password="x-pass-12345", full_name="Caller",
                                         role=User.Role.ADMIN, admin_scope=User.AdminScope.ORDERS)
        for url in ("/api/shop/sales/", "/api/shop/customers/", "/api/shop/receipts/", "/api/shop/quotations/"):
            self.assertEqual(client(staff).get(url).status_code, 403, url)
        self.assertEqual(client().get("/api/shop/public/not-a-real-token-at-all/").status_code, 404)
