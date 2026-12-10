import json
from decimal import Decimal

from django.test import TestCase, override_settings

from apps.accounts.models import User
from apps.core.models import MarketplaceSettings
from apps.orders.models import SupplierOrder
from apps.orders.tests import test_orders as base
from apps.orders.tests.test_orders import client
from apps.payments.models import StaffCommission


@override_settings(CLOUDINARY_URL="", CELERY_TASK_ALWAYS_EAGER=True)
class StaffCommissionTests(TestCase):
    setUp_base = base.OrderFlowTests.setUp
    _supplier = base.OrderFlowTests._supplier
    _listing = base.OrderFlowTests._listing
    checkout = base.OrderFlowTests.checkout
    place = base.OrderFlowTests.place
    admin_post = base.OrderFlowTests.admin_post

    def setUp(self):
        self.setUp_base()
        MarketplaceSettings.objects.filter(pk=1).update(staff_commission_percent=Decimal("0.70"))
        self.staff = User.objects.create_user(email="caller@t.ke", password="x-pass-12345", full_name="Caller",
                                              role=User.Role.ADMIN, admin_scope=User.AdminScope.ORDERS)
        self.other = User.objects.create_user(email="other@t.ke", password="x-pass-12345", full_name="Other",
                                              role=User.Role.ADMIN, admin_scope=User.AdminScope.ORDERS)

    def run_to_delivered(self, confirmed_by=None):
        number = self.place()["number"]  # parts subtotal 4,400 (2×1,100 + 2,200)
        r = client(confirmed_by or self.staff).post(f"/api/admin/orders/{number}/verify/", {"delivery_fee": "450"},
                                                    format="json")
        self.assertEqual(r.status_code, 200, r.content)
        for so in SupplierOrder.objects.filter(order__number=number):
            so.status = SupplierOrder.Status.COLLECTED
            so.save()
        self.admin_post(f"/api/admin/orders/{number}/dispatch/", {"courier": "G4S"})
        self.admin_post(f"/api/admin/orders/{number}/deliver/")
        self.admin_post(f"/api/admin/orders/{number}/payment/", {"amount": "4850", "method": "cash_on_delivery"})
        return number

    def test_whoever_confirms_earns_commission_on_parts_when_order_completes(self):
        number = self.run_to_delivered()
        self.assertFalse(StaffCommission.objects.exists())  # nothing until it completes
        self.admin_post(f"/api/admin/orders/{number}/complete/")
        c = StaffCommission.objects.get(order__number=number)
        self.assertEqual((c.staff, c.base_amount, c.rate_percent, c.amount),
                         (self.staff, Decimal("4400.00"), Decimal("0.70"), Decimal("30.80")))
        # Completing again is refused, and never pays twice.
        self.assertEqual(client(self.admin).post(f"/api/admin/orders/{number}/complete/").status_code, 400)
        self.assertEqual(StaffCommission.objects.count(), 1)

    def test_rate_is_fixed_when_earned(self):
        number = self.run_to_delivered()
        self.admin_post(f"/api/admin/orders/{number}/complete/")
        MarketplaceSettings.objects.filter(pk=1).update(staff_commission_percent=Decimal("2"))
        self.assertEqual(StaffCommission.objects.get().amount, Decimal("30.80"))

    def test_zero_rate_turns_it_off(self):
        MarketplaceSettings.objects.filter(pk=1).update(staff_commission_percent=Decimal("0"))
        self.admin_post(f"/api/admin/orders/{self.run_to_delivered()}/complete/")
        self.assertFalse(StaffCommission.objects.exists())

    def test_cancelled_orders_earn_nothing(self):
        number = self.place()["number"]
        self.admin_post(f"/api/admin/orders/{number}/cancel/", {"reason": "Changed mind"})
        self.assertFalse(StaffCommission.objects.exists())

    def test_full_admin_reassigns_handler_but_orders_staff_cannot(self):
        number = self.run_to_delivered()
        r = client(self.staff).post(f"/api/admin/orders/{number}/handler/", {"staff": self.staff.id}, format="json")
        self.assertEqual(r.status_code, 403)
        r = client(self.admin).post(f"/api/admin/orders/{number}/handler/", {"staff": self.customer.id}, format="json")
        self.assertEqual(r.status_code, 400)  # customers aren't on the team
        o = self.admin_post(f"/api/admin/orders/{number}/handler/", {"staff": self.other.id})
        self.assertEqual(o["handled_by"]["id"], self.other.id)
        self.admin_post(f"/api/admin/orders/{number}/complete/")
        self.assertEqual(StaffCommission.objects.get().staff, self.other)
        r = client(self.admin).post(f"/api/admin/orders/{number}/handler/", {"staff": self.staff.id}, format="json")
        self.assertEqual(r.status_code, 400)  # fixed once complete

    def test_refund_after_completion_takes_back_its_share(self):
        number = self.run_to_delivered()
        self.admin_post(f"/api/admin/orders/{number}/complete/")
        self.admin_post(f"/api/admin/orders/{number}/refund/",
                        {"amount": "2425", "method": "cash", "reason": "Returned one part"})  # half of 4,850
        c = StaffCommission.objects.get()
        self.assertEqual((c.reversed_amount, c.net_amount), (Decimal("15.40"), Decimal("15.40")))
        self.admin_post(f"/api/admin/orders/{number}/refund/", {"amount": "2425", "method": "cash", "reason": "Rest"})
        self.assertEqual(StaffCommission.objects.get().net_amount, Decimal("0.00"))

    def test_balances_payouts_and_privacy(self):
        self.admin_post(f"/api/admin/orders/{self.run_to_delivered()}/complete/")
        self.admin_post(f"/api/admin/orders/{self.run_to_delivered(self.other)}/complete/")

        rows = {r["staff_id"]: r for r in client(self.admin).get("/api/admin/commissions/").json()["staff"]}
        self.assertEqual((rows[self.staff.id]["earned"], rows[self.staff.id]["balance"]), (30.8, 30.8))
        self.assertIn(self.admin.id, rows)  # whole team listed, even with nothing earned

        r = client(self.admin).post(f"/api/admin/commissions/{self.staff.id}/",
                                    {"amount": "30.80", "method": "bank_transfer", "reference": "TX1"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["current_balance"], 0)

        # Orders staff see their own commission only.
        mine = client(self.staff).get("/api/admin/my-commission/").json()
        self.assertEqual((mine["earned"], mine["paid"], len(mine["earnings"])), (30.8, 30.8, 1))
        for path in ("/api/admin/commissions/", f"/api/admin/commissions/{self.other.id}/"):
            self.assertEqual(client(self.staff).get(path).status_code, 403, path)
        other_order = StaffCommission.objects.get(staff=self.other).order.number
        detail = client(self.staff).get(f"/api/admin/orders/{other_order}/").json()
        self.assertIsNone(detail["commission"])
        self.assertNotIn("30.80", json.dumps(detail["events"]))
        self.assertIsNotNone(client(self.admin).get(f"/api/admin/orders/{other_order}/").json()["commission"])

        sales = client(self.admin).get("/api/admin/reports/sales/").json()
        self.assertEqual(sales["staff_commission"], 61.6)
