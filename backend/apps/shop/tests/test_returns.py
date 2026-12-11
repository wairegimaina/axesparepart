from datetime import timedelta

from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopSale, ShopStockMovement
from apps.shop.services import adjust

from .test_inventory import client


class ReturnTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.owner)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500)
        self.plug = ShopItem.objects.create(name="Spark plug", cost_price=100, selling_price=250)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.owner)
        adjust(self.plug, 10, ShopStockMovement.Reason.OPENING, self.owner)

    def sell(self, payment=None, customer=None, discount="0"):
        body = {"lines": [{"item_id": self.shoe.id, "quantity": 2}, {"item_id": self.plug.id, "quantity": 2}], "discount": discount}
        if payment:
            body["payment"] = payment
        if customer:
            body["customer_id"] = customer
        r = self.api.post("/api/shop/sales/", body, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def ret(self, sale, picks, refund=None, api=None, code=200):
        lines = {ln["description"]: ln["id"] for ln in sale["lines"]}
        body = {"reason": "Wrong part", "lines": [{"sale_line_id": lines[n], "quantity": q, "restock": rs} for n, q, rs in picks]}
        if refund:
            body["refund"] = refund
        r = (api or self.api).post(f"/api/shop/sales/{sale['id']}/return/", body, format="json")
        self.assertEqual(r.status_code, code, r.content)
        return r.json()

    def test_paid_sale_returned_bit_by_bit(self):
        # 1000 + 500 - 150 discount = 1350 paid cash, cost 800.
        sale = self.sell({"method": "cash", "amount": "1350"}, discount="150")
        d = self.ret(sale, [("Brake shoe", 1, True)])
        self.assertEqual((d["total"], d["amount_paid"], d["cost_total"], d["returned_total"]), ("900.00", "900.00", "500.00", "450.00"))
        self.assertEqual(d["returns"][0]["refund_amount"], "450.00")  # 500 less its 10% share of the discount
        self.shoe.refresh_from_db()
        self.assertEqual(self.shoe.quantity, 9)
        # A damaged plug: money back, but not on the shelf, and its cost stays (a loss).
        d = self.ret(sale, [("Spark plug", 1, False)])
        self.assertEqual((d["total"], d["cost_total"]), ("675.00", "500.00"))
        self.plug.refresh_from_db()
        self.assertEqual(self.plug.quantity, 8)
        self.ret(sale, [("Brake shoe", 2, True)], code=400)  # only 1 left to return
        self.assertEqual(self.api.post(f"/api/shop/sales/{sale['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)
        rcpt = d["receipts"][0]["id"]
        self.assertEqual(self.api.post(f"/api/shop/receipts/{rcpt}/void/", {"reason": "x"}, format="json").status_code, 400)
        # The rest: the total lands exactly on 0.
        d = self.ret(sale, [("Brake shoe", 1, True), ("Spark plug", 1, True)])
        self.assertEqual((d["total"], d["amount_paid"], d["balance"], d["cost_total"]), ("0.00", "0.00", "0.00", "100.00"))
        self.assertEqual(sum(float(r["refund_amount"]) for r in d["returns"]), 1350)
        self.assertEqual(d["document"]["returned"], "1350.00")
        rep = self.api.get("/api/shop/reports/").json()
        self.assertEqual(rep["money_in"]["by_method"]["cash"], "0.00")
        self.assertEqual((rep["summary"]["revenue"], rep["summary"]["gross_profit"], rep["summary"]["returns_count"]), ("0.00", "-100.00", 3))
        self.assertEqual([(p["name"], p["quantity"], p["cost"]) for p in rep["parts"]], [("Spark plug", 0, "100.00")])
        self.assertEqual(self.api.get("/api/shop/returns/").json()["count"], 3)

    def test_credit_sale_return_lowers_what_they_owe_then_refunds(self):
        c = self.api.post("/api/shop/customers/", {"name": "Garage", "phone": "0711000000", "credit_limit": "5000"}, format="json").json()
        sale = self.sell(customer=c["id"])  # 1500 on credit
        self.api.post(f"/api/shop/sales/{sale['id']}/pay/", {"method": "cash", "amount": "300"}, format="json")
        d = self.ret(sale, [("Brake shoe", 2, True)])
        self.assertEqual((d["total"], d["amount_paid"], d["balance"], d["returns"][0]["refund_amount"]), ("500.00", "300.00", "200.00", "0.00"))
        # Everything back: they paid 300, so 300 goes back. M-Pesa needs the code.
        self.ret(sale, [("Spark plug", 2, True)], refund={"method": "mpesa"}, code=400)
        d = self.ret(sale, [("Spark plug", 2, True)], refund={"method": "mpesa", "reference": "RFD1"})
        self.assertEqual((d["total"], d["amount_paid"], d["returns"][0]["refund_amount"]), ("0.00", "0.00", "300.00"))
        self.assertEqual(self.api.get(f"/api/shop/customers/{c['id']}/").json()["balance"], "0.00")

    def test_staff_can_return_but_not_see_cost(self):
        self.api.post("/api/shop/staff/", {"full_name": "Jane", "email": "jane@t.ke", "password": "staff-pass-1"}, format="json")
        staff = client(User.objects.get(email="jane@t.ke"))
        sale = self.sell({"method": "cash", "amount": "1500"})
        d = self.ret(sale, [("Spark plug", 1, True)], api=staff)
        self.assertNotIn("cost_back", d["returns"][0])
        self.assertNotIn("cost_total", d)


class CashUpTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.owner)
        self.shoe = ShopItem.objects.create(name="Brake shoe", cost_price=300, selling_price=500)
        adjust(self.shoe, 10, ShopStockMovement.Reason.OPENING, self.owner)

    def test_cash_up(self):
        today = timezone.localdate()
        s = self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": 3}], "payment": {"method": "cash", "amount": "1500"}}, format="json").json()
        self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.shoe.id, "quantity": 1}], "payment": {"method": "mpesa", "amount": "500", "reference": "QX1"}}, format="json")
        self.api.post(f"/api/shop/sales/{s['id']}/return/", {"reason": "Wrong size", "lines": [{"sale_line_id": s["lines"][0]["id"], "quantity": 1}]}, format="json")
        self.api.post("/api/shop/expenses/", {"spent_on": str(today), "category": "transport", "description": "Fuel", "amount": "200", "method": "cash"}, format="json")
        f = self.api.get("/api/shop/cashups/day/").json()
        # 1500 cash in, 500 refund and 200 fuel out.
        self.assertEqual((f["opening"], f["cash_in"], f["cash_out"], f["expected"], f["mpesa_expected"]), ("0.00", "1500.00", "700.00", "800.00", "500.00"))
        self.assertIsNone(f["cashup"])
        self.api.post("/api/shop/staff/", {"full_name": "Jane", "email": "jane@t.ke", "password": "staff-pass-1"}, format="json")
        staff = client(User.objects.get(email="jane@t.ke"))
        self.assertEqual(staff.post("/api/shop/cashups/", {"counted": "800", "taken_out": "900"}, format="json").status_code, 400)
        r = staff.post("/api/shop/cashups/", {"counted": "750", "taken_out": "700", "mpesa_checked": True}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((r.json()["difference"], r.json()["left_in_till"]), ("-50.00", "50.00"))
        self.assertEqual(staff.post("/api/shop/cashups/", {"counted": "800"}, format="json").status_code, 400)  # done already
        tomorrow = self.api.get(f"/api/shop/cashups/day/?day={today + timedelta(days=1)}").json()
        self.assertEqual(tomorrow["opening"], "50.00")
        self.assertEqual(self.api.post("/api/shop/cashups/", {"day": str(today + timedelta(days=1)), "counted": "1"}, format="json").status_code, 400)
        rep = self.api.get("/api/shop/reports/").json()["summary"]
        self.assertEqual(rep["till_difference"], "-50.00")
        cid = r.json()["id"]
        self.assertEqual(staff.post(f"/api/shop/cashups/{cid}/reopen/").status_code, 403)
        self.assertEqual(self.api.post(f"/api/shop/cashups/{cid}/reopen/").status_code, 204)
        self.assertEqual(ShopSale.objects.count(), 2)
