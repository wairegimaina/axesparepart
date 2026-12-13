from decimal import Decimal

from django.test import TestCase

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopSale, ShopSettings, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class LoyaltyTests(TestCase):
    """Mechanics earn 1 point per KES 100 they bring; points are paid out at KES 1 each, at least 50 at a time."""

    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.admin)
        s = ShopSettings.load()
        s.loyalty_spend_per_point, s.loyalty_point_value, s.loyalty_min_redeem = Decimal("100"), Decimal("1"), 50
        s.save()
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=550)
        adjust(self.shoe, 50, ShopStockMovement.Reason.OPENING, self.admin)
        r = self.api.post("/api/shop/mechanics/", {"name": "Juma Fundi", "phone": "0711222333", "garage": "Kirinyaga Rd"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.mech = r.json()["id"]

    def sell(self, qty, **body):
        r = self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": qty}], "mechanic_id": self.mech,
                                               "payment": {"method": "cash", "amount": str(550 * qty)}, **body}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def points(self):
        return self.api.get(f"/api/shop/mechanics/{self.mech}/").json()["points"]

    def test_sale_earns_points_and_prints_the_mechanic(self):
        sale = self.sell(3)  # KES 1,650 -> 16 points
        self.assertEqual(sale["mechanic"], {"id": self.mech, "name": "Juma Fundi", "phone": "0711222333", "points": 16})
        self.assertEqual(sale["document"]["mechanic"]["phone"], "0711222333")
        self.assertEqual(self.points(), 16)
        receipt = self.api.get("/api/shop/receipts/").json()["results"][0]
        self.assertEqual(self.api.get(f"/api/shop/receipts/{receipt['id']}/").json()["document"]["mechanic"]["name"], "Juma Fundi")

    def test_returns_take_points_back_and_cancel_removes_them(self):
        sale = self.sell(4)  # 2,200 -> 22
        line = sale["lines"][0]["id"]
        r = self.api.post(f"/api/shop/sales/{sale['id']}/return/", {"reason": "wrong", "lines": [{"sale_line_id": line, "quantity": 2}],
                                                                    "refund": {"method": "cash"}}, format="json")
        self.assertIn(r.status_code, (200, 201), r.content)
        self.assertEqual(self.points(), 11)  # 1,100 -> 11
        sale2 = self.sell(1)  # +5
        self.assertEqual(self.points(), 16)
        for rc in ShopSale.objects.get(pk=sale2["id"]).allocations.all():
            self.api.post(f"/api/shop/receipts/{rc.receipt_id}/void/", {"reason": "x"}, format="json")
        self.api.post(f"/api/shop/sales/{sale2['id']}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(self.points(), 11)

    def test_pay_out_points(self):
        self.sell(10)  # 5,500 -> 55
        r = self.api.post(f"/api/shop/mechanics/{self.mech}/pay/", {"points": 40, "method": "cash"}, format="json")
        self.assertEqual(r.status_code, 400)  # below the 50 minimum
        r = self.api.post(f"/api/shop/mechanics/{self.mech}/pay/", {"points": 60, "method": "cash"}, format="json")
        self.assertEqual(r.status_code, 400)  # more than they have
        r = self.api.post(f"/api/shop/mechanics/{self.mech}/pay/", {"points": 50, "method": "mpesa"}, format="json")
        self.assertEqual(r.status_code, 400)  # needs the M-Pesa code
        r = self.api.post(f"/api/shop/mechanics/{self.mech}/pay/", {"points": 50, "method": "cash"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["amount"], "50.00")
        self.assertEqual(self.points(), 5)
        cash = self.api.get("/api/shop/cashups/day/")
        self.assertEqual(cash.status_code, 200, cash.content)
        self.assertEqual(cash.json()["breakdown"]["loyalty"], "50.00")  # cash paid out comes off the till
        r = self.api.post(f"/api/shop/mechanics/{self.mech}/payouts/{r.json()['id']}/void/", {"reason": "mistake"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.points(), 55)

    def test_loyalty_off_earns_nothing(self):
        s = ShopSettings.load()
        s.loyalty_enabled = False
        s.save()
        self.assertEqual(self.sell(5)["mechanic"]["points"], 0)

    def test_receipt_lists_items(self):
        """A payment receipt lists the parts and quantities of the invoice it paid."""
        self.sell(3)
        rc = self.api.get("/api/shop/receipts/").json()["results"][0]
        doc = self.api.get(f"/api/shop/receipts/{rc['id']}/").json()["document"]
        line = doc["applied_to"][0]["lines"][0]
        self.assertEqual((line["description"][:10], line["quantity"], line["line_total"]), ("Brake shoe", 3, "1650.00"))
        self.assertEqual(doc["applied_to"][0]["total"], "1650.00")
