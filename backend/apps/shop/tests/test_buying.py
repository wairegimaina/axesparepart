from datetime import timedelta

from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopPurchase, ShopStockMovement, ShopSupplier
from apps.shop.services import adjust

from .test_inventory import client


class BuyingTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.admin)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=550)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.admin)
        self.sup = ShopSupplier.objects.create(name="Kirinyaga Motors", phone="0711000000", payment_terms_days=30)

    def receive(self, lines, expect=201, **body):
        r = self.api.post("/api/shop/purchases/", {"supplier_id": self.sup.id, "lines": lines, **body}, format="json")
        self.assertEqual(r.status_code, expect, r.content)
        return r.json()

    def test_delivery_adds_stock_averages_cost_and_is_owed(self):
        p = self.receive([{"item_id": self.shoe.id, "quantity": 10, "unit_cost": "400", "selling_price": "600"},
                          {"name": "Clutch cable", "part_number": "CC-1", "barcode": "123456789", "quantity": 5, "unit_cost": "150",
                           "selling_price": "250"}], supplier_ref="KM-778")
        self.assertRegex(p["number"], r"^GRN-\d{4}-00001$")
        self.assertEqual((p["total"], p["balance"], p["payment_status"]), ("4750.00", "4750.00", "unpaid"))
        self.assertEqual(p["due_date"], str(timezone.localdate() + timedelta(days=30)))
        self.shoe.refresh_from_db()
        self.assertEqual((self.shoe.quantity, str(self.shoe.cost_price), str(self.shoe.selling_price)), (20, "350.00", "600.00"))
        cable = ShopItem.objects.get(barcode="123456789")
        self.assertEqual((cable.quantity, str(cable.cost_price), str(cable.selling_price)), (5, "150.00", "250.00"))
        self.assertEqual(self.shoe.movements.order_by("-id").first().reason, "received")
        # Same supplier invoice twice is refused.
        r = self.receive([{"item_id": self.shoe.id, "quantity": 1, "unit_cost": "1"}], expect=400, supplier_ref="km-778")
        self.assertIn("already entered", str(r["supplier_ref"]))
        # What we owe shows up.
        pay = self.api.get("/api/shop/suppliers/payables/").json()
        self.assertEqual((pay["totals"]["total"], pay["suppliers"][0]["name"]), ("4750.00", "Kirinyaga Motors"))
        self.assertEqual(self.api.get(f"/api/shop/suppliers/{self.sup.id}/").json()["balance"], "4750.00")

    def test_paying_clears_oldest_first_and_void_restores(self):
        a = self.receive([{"item_id": self.shoe.id, "quantity": 2, "unit_cost": "300"}], received_on=str(timezone.localdate() - timedelta(days=40)))
        b = self.receive([{"item_id": self.shoe.id, "quantity": 1, "unit_cost": "300"}], payment={"method": "cash", "amount": "100"})
        self.assertEqual(b["payment_status"], "part_paid")
        self.assertEqual(a["payment_status"], "overdue")  # 40 days old, 30-day terms
        r = self.api.post(f"/api/shop/suppliers/{self.sup.id}/pay/", {"amount": "700", "method": "mpesa"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("M-Pesa code", str(r.json()["reference"]))
        r = self.api.post(f"/api/shop/suppliers/{self.sup.id}/pay/", {"amount": "700", "method": "bank", "reference": "TT1"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual([x["number"] for x in r.json()["applied_to"]], [a["number"], b["number"]])
        get = lambda x: self.api.get(f"/api/shop/purchases/{x['id']}/").json()  # noqa: E731
        self.assertEqual((get(a)["payment_status"], get(b)["balance"]), ("paid", "100.00"))
        r = self.api.post(f"/api/shop/suppliers/{self.sup.id}/pay/", {"amount": "101", "method": "cash"}, format="json")
        self.assertIn("Only KES 100.00", str(r.json()["amount"]))
        r_id = self.api.get("/api/shop/supplier-payments/").json()["results"][0]["id"]
        self.assertEqual(self.api.post(f"/api/shop/supplier-payments/{r_id}/void/", {"reason": "wrong"}, format="json").status_code, 200)
        self.assertEqual(get(a)["payment_status"], "overdue")
        st = self.api.get(f"/api/shop/suppliers/{self.sup.id}/statement/").json()
        self.assertEqual(st["closing"], "800.00")

    def test_cancel_delivery_takes_stock_back_only_if_unpaid_and_on_shelf(self):
        p = self.receive([{"item_id": self.shoe.id, "quantity": 5, "unit_cost": "300"}], payment={"method": "cash", "amount": "500"})
        r = self.api.post(f"/api/shop/purchases/{p['id']}/cancel/", {"reason": "mistake"}, format="json")
        self.assertEqual(r.status_code, 400)
        q = self.receive([{"item_id": self.shoe.id, "quantity": 5, "unit_cost": "300"}])
        adjust(self.shoe, -18, ShopStockMovement.Reason.SOLD, self.admin)  # only 2 left on the shelf
        r = self.api.post(f"/api/shop/purchases/{q['id']}/cancel/", {"reason": "mistake"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("already sold", str(r.json()))
        adjust(self.shoe, 10, ShopStockMovement.Reason.CORRECTION, self.admin)
        r = self.api.post(f"/api/shop/purchases/{q['id']}/cancel/", {"reason": "mistake"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 7)
        self.assertEqual(ShopPurchase.objects.get(pk=q["id"]).balance, 0)

    def test_validation(self):
        self.assertIn("parts", str(self.receive([], expect=400)["lines"]))
        self.assertIn("buying price", str(self.receive([{"item_id": self.shoe.id, "quantity": 1}], expect=400)["lines"]))
        self.assertIn("future", str(self.receive([{"item_id": self.shoe.id, "quantity": 1, "unit_cost": 1}], expect=400,
                                                 received_on=str(timezone.localdate() + timedelta(days=2)))["received_on"]))
        self.assertEqual(self.api.delete(f"/api/shop/suppliers/{self.sup.id}/").status_code, 204)
