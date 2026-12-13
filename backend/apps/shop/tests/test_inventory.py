from io import BytesIO

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from openpyxl import Workbook, load_workbook
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.shop.importer import COLUMNS
from apps.shop.models import ShopItem, ShopStockMovement


def client(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


class ShopInventoryTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.admin)

    def add(self, **body):
        data = {"name": "Brake shoe", "brand": "TVS", "part_number": "N9-110160", "selling_price": "550",
                "cost_price": "350", **body}
        r = self.api.post("/api/shop/items/", data, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def test_only_full_admins_get_in(self):
        staff = User.objects.create_user(email="caller@t.ke", password="x-pass-12345", full_name="Caller",
                                         role=User.Role.ADMIN, admin_scope=User.AdminScope.ORDERS)
        customer = User.objects.create_user(email="c@t.ke", password="x-pass-12345", full_name="Cust")
        for user in (None, staff, customer):
            with self.subTest(user=user):
                self.assertIn(client(user).get("/api/shop/items/").status_code, (401, 403))
                self.assertIn(client(user).get("/api/shop/settings/").status_code, (401, 403))

    def test_add_part_gets_code_and_opening_stock(self):
        item = self.add(opening_quantity=12)
        self.assertEqual(item["code"], f"AX{item['id']:05d}")
        self.assertEqual((item["quantity"], item["scan_code"]), (12, item["code"]))
        mv = ShopStockMovement.objects.get(item_id=item["id"])
        self.assertEqual((mv.change, mv.quantity_after, mv.reason), (12, 12, "opening"))
        # quantity can't be edited directly
        self.api.patch(f"/api/shop/items/{item['id']}/", {"quantity": 99}, format="json")
        self.assertEqual(ShopItem.objects.get(pk=item["id"]).quantity, 12)

    def test_barcode_is_unique_and_scans_find_parts(self):
        a = self.add(barcode="8901234567890")
        r = self.api.post("/api/shop/items/", {"name": "Other", "selling_price": "1", "barcode": "8901234567890"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("Already used", r.json()["barcode"][0])
        b = self.add(name="Clutch plate", part_number="CP 22", barcode="")

        for code, expected in (("8901234567890", a["id"]), (b["code"].lower(), b["id"]), ("cp-22", b["id"])):
            with self.subTest(code=code):
                r = self.api.get("/api/shop/items/lookup/", {"code": code})
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.json()["id"], expected)
        self.assertEqual(self.api.get("/api/shop/items/lookup/", {"code": "nope"}).status_code, 404)

    def test_adjust_records_reason_and_never_goes_negative(self):
        item = self.add(opening_quantity=5)
        url = f"/api/shop/items/{item['id']}/adjust/"
        r = self.api.post(url, {"mode": "add", "quantity": 10, "reason": "received", "note": "Invoice 22"}, format="json")
        self.assertEqual(r.json()["quantity"], 15)
        r = self.api.post(url, {"mode": "remove", "quantity": 20, "reason": "damaged"}, format="json")
        self.assertEqual(r.status_code, 400)
        r = self.api.post(url, {"mode": "set", "quantity": 7, "reason": "correction"}, format="json")
        self.assertEqual(r.json()["quantity"], 7)
        history = self.api.get(f"/api/shop/items/{item['id']}/movements/").json()["results"]
        self.assertEqual([(m["change"], m["reason"]) for m in history], [(-8, "correction"), (10, "received"), (5, "opening")])

    def test_low_stock_search_and_summary(self):
        self.add(name="Spark plug", brand="NGK", part_number="CR7HSA", opening_quantity=1, reorder_level=3, location="A1")
        self.add(name="Chain kit", brand="DID", part_number="428H", opening_quantity=10, reorder_level=2)
        names = lambda **p: [i["name"] for i in self.api.get("/api/shop/items/", p).json()["results"]]  # noqa: E731
        self.assertEqual(names(low=1), ["Spark plug"])
        self.assertEqual(names(search="cr7-hsa"), ["Spark plug"])
        self.assertEqual(names(search="did chain"), ["Chain kit"])
        s = self.api.get("/api/shop/items/summary/").json()
        self.assertEqual((s["parts"], s["units"], s["low"], s["selling_value"]), (2, 11, 1, "6050.00"))

    def test_delete_only_without_history_else_archive(self):
        fresh = self.add(opening_quantity=3)
        self.assertEqual(self.api.delete(f"/api/shop/items/{fresh['id']}/").status_code, 204)
        used = self.add(opening_quantity=3)
        self.api.post(f"/api/shop/items/{used['id']}/adjust/", {"mode": "remove", "quantity": 1, "reason": "damaged"}, format="json")
        self.assertEqual(self.api.delete(f"/api/shop/items/{used['id']}/").status_code, 400)
        self.api.patch(f"/api/shop/items/{used['id']}/", {"is_active": False}, format="json")
        self.assertEqual(self.api.get("/api/shop/items/").json()["count"], 0)
        self.assertEqual(self.api.get("/api/shop/items/", {"status": "archived"}).json()["count"], 1)

    def test_stock_count_by_scanning(self):
        a = self.add(name="Spark plug", barcode="111222", opening_quantity=10)
        b = self.add(name="Bulb", opening_quantity=4)
        untouched = self.add(name="Mirror", opening_quantity=6)
        count = self.api.post("/api/shop/counts/", {"name": "Shelf A"}, format="json").json()
        url = f"/api/shop/counts/{count['id']}/"
        for _ in range(8):
            self.api.post(url + "scan/", {"code": "111222"}, format="json")
        r = self.api.post(url + "set/", {"item_id": b["id"], "counted": 5}, format="json")
        lines = {line["item"]["id"]: line for line in r.json()["lines"]}
        self.assertEqual((lines[a["id"]]["counted"], lines[a["id"]]["difference"]), (8, -2))
        self.assertEqual(lines[b["id"]]["difference"], 1)
        self.assertEqual(self.api.post(url + "scan/", {"code": "zzz"}, format="json").status_code, 400)

        r = self.api.post(url + "apply/")
        self.assertEqual(r.json()["status"], "applied")
        q = lambda i: ShopItem.objects.get(pk=i["id"]).quantity  # noqa: E731
        self.assertEqual((q(a), q(b), q(untouched)), (8, 5, 6))
        self.assertEqual(ShopStockMovement.objects.filter(reason="count").count(), 2)
        self.assertEqual(self.api.post(url + "scan/", {"code": "111222"}, format="json").status_code, 400)

    def _xlsx(self, rows):
        wb = Workbook()
        ws = wb.active
        ws.title = "Stock"
        ws.append([c[0] + (" *" if c[1] else "") for c in COLUMNS])
        for r in rows:
            ws.append(r)
        out = BytesIO()
        wb.save(out)
        return SimpleUploadedFile("stock.xlsx", out.getvalue())

    def test_import_dry_run_create_then_update_by_code(self):
        rows = [
            ["", "Brake cable", "Bajaj", "BC-1", 6901234567892, "", "Boxer; CT100", "C4", 120, 250, 210, 30, 5, ""],
            ["", "", "", "", "", "", "", "", "", 100, "", "", "", ""],
            ["", "Horn", "", "", "", "", "", "", "", "abc", "", "", "", ""],
        ]
        r = self.api.post("/api/shop/items/import/", {"file": self._xlsx(rows), "dry_run": "true"}, format="multipart")
        self.assertEqual((r.json()["created"], len(r.json()["errors"])), (1, 2), r.content)
        self.assertEqual(ShopItem.objects.count(), 0)

        r = self.api.post("/api/shop/items/import/", {"file": self._xlsx(rows[:1])}, format="multipart")
        self.assertEqual(r.json()["created"], 1, r.content)
        item = ShopItem.objects.get()
        self.assertEqual((item.barcode, item.quantity, item.fits, item.reorder_level, str(item.wholesale_price)), ("6901234567892", 30, "Boxer\nCT100", 5, "210.00"))

        # Export, change price and stock, import back: same part updated, stock change recorded.
        exported = load_workbook(BytesIO(self.api.get("/api/shop/items/export/").content))["Stock"]
        row = [c.value for c in exported[2]]
        self.assertEqual(row[0], item.code)
        row[9], row[10], row[11] = 270, None, 25
        r = self.api.post("/api/shop/items/import/", {"file": self._xlsx([row])}, format="multipart")
        self.assertEqual((r.json()["created"], r.json()["updated"]), (0, 1), r.content)
        item.refresh_from_db()
        self.assertEqual((str(item.selling_price), item.wholesale_price, item.quantity), ("270.00", None, 25))
        self.assertTrue(item.movements.filter(reason="correction", change=-5).exists())
