from django.test import TestCase, override_settings

from apps.catalogue.models import ProductImage
from apps.orders.tests import test_orders as base
from apps.orders.tests.test_orders import client


@override_settings(CLOUDINARY_URL="", CELERY_TASK_ALWAYS_EAGER=True)
class ProductPhotoTests(TestCase):
    setUp = base.OrderFlowTests.setUp
    _supplier = base.OrderFlowTests._supplier
    _listing = base.OrderFlowTests._listing

    def photo(self, n, listing=None):
        return ProductImage.objects.create(
            product=self.oil, listing=listing, url=f"https://example.com/{n}.jpg", public_id="",
            position=ProductImage.next_position(self.oil.id, listing.id if listing else None),
        )

    def order(self, listing=None):
        return list(ProductImage.objects.filter(product=self.oil, listing=listing).values_list("url", flat=True))

    def test_admin_sets_cover_and_deletes_photos(self):
        ProductImage.objects.filter(product=self.oil).delete()
        a, b, c = self.photo("a"), self.photo("b"), self.photo("c")
        base_url = f"/api/admin/products/{self.oil.id}/images/"

        r = client(self.admin).post(f"{base_url}{c.id}/cover/")
        self.assertEqual(r.status_code, 204, r.content)
        self.assertEqual([u[-5:] for u in self.order()], ["c.jpg", "a.jpg", "b.jpg"])

        r = client(self.admin).delete(f"{base_url}{a.id}/")
        self.assertEqual(r.status_code, 204)
        d = self.photo("d")  # new uploads always go last, even after gaps
        self.assertEqual([u[-5:] for u in self.order()], ["c.jpg", "b.jpg", "d.jpg"])
        self.assertTrue(ProductImage.objects.filter(pk=d.pk).exists())

    def test_supplier_cover_only_reorders_their_own_offer_photos(self):
        ProductImage.objects.filter(product=self.oil).delete()
        catalogue = self.photo("cat")
        mine1, mine2 = self.photo("m1", self.a_oil), self.photo("m2", self.a_oil)
        url = f"/api/supplier/listings/{self.a_oil.id}/images/"

        r = client(self.a_owner).post(f"{url}{mine2.id}/cover/")
        self.assertEqual(r.status_code, 204, r.content)
        self.assertEqual([u[-6:] for u in self.order(self.a_oil)], ["m2.jpg", "m1.jpg"])
        self.assertEqual(self.order(), [catalogue.url])

        r = client(self.a_owner).delete(f"{url}{mine1.id}/")
        self.assertEqual(r.status_code, 204)
        self.assertFalse(ProductImage.objects.filter(pk=mine1.pk).exists())

        # Another supplier can't touch this listing's photos.
        r = client(self.b_owner).post(f"{url}{mine2.id}/cover/")
        self.assertIn(r.status_code, (403, 404))
