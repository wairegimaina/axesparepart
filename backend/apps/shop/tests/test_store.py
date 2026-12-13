from django.test import TestCase

from apps.accounts.models import User
from apps.shop.models import ShopItem, ShopSale, ShopSupplier, pack_text

from .test_inventory import client


class StoreTests(TestCase):
    """Bulk stock in the store (cartons → boxes → pieces), moved to the shop shelves or sold in whole boxes."""

    def setUp(self):
        self.admin = User.objects.create_superuser(email="owner@t.ke", password="x-pass-12345", full_name="Owner")
        self.api = client(self.admin)
        # 1 carton = 10 boxes, 1 box = 12 pieces.
        r = self.api.post("/api/shop/items/", {"name": "Spark plug", "cost_price": "100", "selling_price": "250",
                                               "box_size": 12, "carton_size": 10, "opening_quantity": 5,
                                               "opening_store_quantity": 240}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.item_id = r.json()["id"]
        self.assertEqual((r.json()["packs"], r.json()["store_packs"]), ("5 pcs", "2 cartons"))

    def item(self):
        return ShopItem.objects.get(pk=self.item_id)

    def test_pack_text(self):
        self.assertEqual(pack_text(132, 12, 10), "1 carton, 1 box")
        self.assertEqual(pack_text(25, 12, None), "2 boxes, 1 pc")
        self.assertEqual(pack_text(7, None, None), "7 pcs")
        self.assertEqual(pack_text(0, 12, 10), "0 pcs")

    def test_carton_needs_box_size(self):
        r = self.api.post("/api/shop/items/", {"name": "Bolt", "selling_price": "10", "carton_size": 5}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("carton_size", r.json()["fields"] if "fields" in r.json() else r.json())

    def test_move_store_to_shop_and_back(self):
        r = self.api.post("/api/shop/items/move/", {"to": "shop", "lines": [{"item_id": self.item_id, "quantity": 24}]}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        i = self.item()
        self.assertEqual((i.quantity, i.store_quantity), (29, 216))
        self.assertEqual(list(i.movements.filter(reason="moved").order_by("id").values_list("place", "change")),
                         [("store", -24), ("shop", 24)])
        r = self.api.post("/api/shop/items/move/", {"to": "shop", "lines": [{"item_id": self.item_id, "quantity": 1000}]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.item().store_quantity, 216)  # nothing moved
        r = self.api.post("/api/shop/items/move/", {"to": "store", "lines": [{"item_id": self.item_id, "quantity": 12}]}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((self.item().quantity, self.item().store_quantity), (17, 228))

    def test_counter_sale_takes_shelves_only_and_box_sale_takes_store(self):
        r = self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.item_id, "quantity": 6}], "payment": {"method": "cash", "amount": "1500"}}, format="json")
        self.assertEqual(r.status_code, 400)  # only 5 on the shelves, even though the store has 240
        r = self.api.post("/api/shop/sales/", {"lines": [{"item_id": self.item_id, "quantity": 24, "unit_price": "200", "from_store": True}],
                                               "payment": {"method": "cash", "amount": "4800"}}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((self.item().quantity, self.item().store_quantity), (5, 216))
        sale = ShopSale.objects.get(pk=r.json()["id"])
        self.assertTrue(sale.lines.get().from_store)
        # Cancelling puts the boxes back in the store.
        self.api.post(f"/api/shop/receipts/{sale.allocations.get().receipt_id}/void/", {"reason": "test"}, format="json")
        r = self.api.post(f"/api/shop/sales/{sale.id}/cancel/", {"reason": "test"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((self.item().quantity, self.item().store_quantity), (5, 240))

    def test_delivery_into_store_sets_pack_sizes_and_averages_cost_over_both_places(self):
        sup = ShopSupplier.objects.create(name="Bulk Ltd")
        r = self.api.post("/api/shop/purchases/", {"supplier_id": sup.id, "to_store": True, "lines": [
            {"item_id": self.item_id, "quantity": 120, "unit_cost": "130"},
            {"name": "Brake shoe", "quantity": 40, "unit_cost": "300", "selling_price": "550", "box_size": 20},
        ]}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        i = self.item()
        self.assertEqual((i.quantity, i.store_quantity), (5, 360))
        # (245 x 100 + 120 x 130) / 365
        self.assertEqual(str(i.cost_price), "109.86")
        shoe = ShopItem.objects.get(name="Brake shoe")
        self.assertEqual((shoe.quantity, shoe.store_quantity, shoe.box_size), (0, 40, 20))
        # Cancelling the delivery takes it back out of the store.
        r = self.api.post(f"/api/shop/purchases/{r.json()['id']}/cancel/", {"reason": "wrong"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.item().store_quantity, 240)

    def test_adjust_store_stock(self):
        r = self.api.post(f"/api/shop/items/{self.item_id}/adjust/", {"mode": "remove", "quantity": 12, "reason": "damaged",
                                                                      "place": "store"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["quantity"], r.json()["store_quantity"]), (5, 228))
