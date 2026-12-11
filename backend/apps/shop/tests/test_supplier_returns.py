from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopStockMovement, ShopSupplier
from apps.shop.services import adjust

from .test_inventory import client


class SupplierReturnTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.owner)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=550)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.owner)
        self.sup = ShopSupplier.objects.create(name="Kirinyaga Motors", phone="0711000000")

    def receive(self, qty, cost, **body):
        r = self.api.post("/api/shop/purchases/", {"supplier_id": self.sup.id, "lines": [{"item_id": self.shoe.id, "quantity": qty, "unit_cost": cost}], **body}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def send_back(self, p, qty, refund=None, code=200):
        body = {"reason": "Faulty", "lines": [{"purchase_line_id": p["lines"][0]["id"], "quantity": qty}]}
        if refund:
            body["refund"] = refund
        r = self.api.post(f"/api/shop/purchases/{p['id']}/return/", body, format="json")
        self.assertEqual(r.status_code, code, r.content)
        return r.json()

    def balance(self):
        return self.api.get(f"/api/shop/suppliers/{self.sup.id}/").json()["balance"]

    def test_send_back_unpaid_paid_and_as_credit(self):
        a = self.receive(10, 400)  # shoe: 20 at an average of 350
        d = self.send_back(a, 2)
        self.assertEqual((d["total"], d["balance"], d["returned_total"]), ("3200.00", "3200.00", "800.00"))
        self.shoe.refresh_from_db()
        self.assertEqual((self.shoe.quantity, str(self.shoe.cost_price)), (18, "344.44"))
        self.api.post(f"/api/shop/purchases/{a['id']}/pay/", {"amount": "3200", "method": "bank", "reference": "TT1"}, format="json")
        # Paid in full, so 1 more back means they owe us 400: they pay it back in cash.
        d = self.send_back(a, 1, {"method": "cash"})
        self.assertEqual((d["total"], d["amount_paid"], d["returns"][0]["refund_amount"]), ("2800.00", "2800.00", "400.00"))
        self.assertEqual(self.api.get("/api/shop/cashups/day/").json()["breakdown"]["supplier_refunds"], "400.00")
        # Credit: needs another unpaid bill big enough.
        self.send_back(a, 1, {"method": "credit"}, code=400)
        self.receive(5, 400)  # bill B: 2000
        self.send_back(a, 1, {"method": "credit"})
        self.assertEqual(self.balance(), "1600.00")
        st = self.api.get(f"/api/shop/suppliers/{self.sup.id}/statement/").json()
        self.assertEqual(st["closing"], "1600.00")
        credit = next(x for x in self.api.get("/api/shop/supplier-payments/").json()["results"] if x["method"] == "other")
        self.assertEqual(self.api.post(f"/api/shop/supplier-payments/{credit['id']}/void/", {"reason": "x"}, format="json").status_code, 400)
        self.assertEqual(self.api.post(f"/api/shop/purchases/{a['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)
        self.send_back(a, 10, code=400)  # only 6 left on that delivery
        d = self.send_back(a, 6, {"method": "mpesa", "reference": "RF22"})
        self.assertEqual((d["total"], d["amount_paid"]), ("0.00", "0.00"))
        self.assertEqual(self.balance(), "1600.00")
        self.assertEqual(self.api.get(f"/api/shop/suppliers/{self.sup.id}/statement/").json()["closing"], "1600.00")


class PurchaseOrderTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.owner)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=550, reorder_level=25)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.owner)
        self.sup = ShopSupplier.objects.create(name="Kirinyaga Motors", phone="0711000000")

    def test_order_then_receive_in_two_deliveries(self):
        sug = self.api.get(f"/api/shop/orders/reorder/?supplier={self.sup.id}").json()
        self.assertEqual((sug[0]["item_id"], sug[0]["quantity"]), (self.shoe.id, 40))
        r = self.api.post("/api/shop/orders/", {"supplier_id": self.sup.id, "lines": [
            {"item_id": self.shoe.id, "quantity": 20, "unit_cost": "350"}, {"description": "Clutch cable", "quantity": 5, "unit_cost": "200"}]}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        o = r.json()
        self.assertEqual((o["total"], o["status"]), ("8000.00", "open"))
        pub = APIClient().get(f"/api/shop/public/{o['token']}/").json()
        self.assertEqual((pub["kind"], pub["customer"]["name"]), ("order", "Kirinyaga Motors"))
        shoe_line, cable_line = o["lines"]
        d1 = self.api.post("/api/shop/purchases/", {"supplier_id": self.sup.id, "order_id": o["id"], "lines": [
            {"item_id": self.shoe.id, "quantity": 15, "unit_cost": "350", "order_line_id": shoe_line["id"]},
            {"name": "Clutch cable", "quantity": 5, "unit_cost": "200", "selling_price": "400", "order_line_id": cable_line["id"]}]}, format="json")
        self.assertEqual(d1.status_code, 201, d1.content)
        o = self.api.get(f"/api/shop/orders/{o['id']}/").json()
        self.assertEqual((o["status"], o["part_received"], [ln["received"] for ln in o["lines"]]), ("open", True, [15, 5]))
        self.assertEqual(self.api.patch(f"/api/shop/orders/{o['id']}/", {"supplier_id": self.sup.id, "lines": [{"item_id": self.shoe.id, "quantity": 1}]}, format="json").status_code, 400)
        self.api.post("/api/shop/purchases/", {"supplier_id": self.sup.id, "order_id": o["id"], "lines": [
            {"item_id": self.shoe.id, "quantity": 5, "unit_cost": "350", "order_line_id": shoe_line["id"]}]}, format="json")
        o = self.api.get(f"/api/shop/orders/{o['id']}/").json()
        self.assertEqual((o["status"], len(o["deliveries"])), ("received", 2))
        self.assertEqual(self.api.post(f"/api/shop/orders/{o['id']}/close/").status_code, 400)
        other = ShopSupplier.objects.create(name="Other")
        self.assertEqual(self.api.post("/api/shop/purchases/", {"supplier_id": other.id, "order_id": o["id"], "lines": [
            {"item_id": self.shoe.id, "quantity": 1, "unit_cost": "1"}]}, format="json").status_code, 400)


class StatementShareTests(TestCase):
    def test_public_statement_matches_balance_after_refund(self):
        owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        api = client(owner)
        shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500)
        adjust(shoe, 10, ShopStockMovement.Reason.OPENING, owner)
        c = api.post("/api/shop/customers/", {"name": "Garage", "phone": "0711000000", "credit_limit": "5000"}, format="json").json()
        api.post("/api/shop/sales/", {"customer_id": c["id"], "lines": [{"item_id": shoe.id, "quantity": 2}]}, format="json")
        paid = api.post("/api/shop/sales/", {"customer_id": c["id"], "lines": [{"item_id": shoe.id, "quantity": 1}],
                                            "payment": {"method": "cash", "amount": "500"}}, format="json").json()
        api.post(f"/api/shop/sales/{paid['id']}/return/", {"reason": "Wrong", "lines": [{"sale_line_id": paid["lines"][0]["id"], "quantity": 1}]}, format="json")
        token = api.post(f"/api/shop/customers/{c['id']}/share/").json()["token"]
        self.assertEqual(api.post(f"/api/shop/customers/{c['id']}/share/").json()["token"], token)  # same link every time
        pub = APIClient().get(f"/api/shop/public/statement/{token}/")
        self.assertEqual(pub.status_code, 200)
        self.assertEqual(pub.json()["closing"], "1000.00")
        self.assertEqual(api.get(f"/api/shop/customers/{c['id']}/").json()["balance"], "1000.00")
        self.assertEqual(APIClient().get("/api/shop/public/statement/nope-nope-nope-nope/").status_code, 404)
