from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from . import tests as fixtures
from .services import add_sale_payment, set_sale_line


class DiscountAfterPaymentTests(TestCase):
    """Cambio con buono: lo sconto sul totale e l'arrotondamento si applicano anche dopo il buono."""

    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.is_superuser = True
        cls.user.save()

    create_sale = fixtures.SalesServiceTests.create_sale

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.sale = self.create_sale()
        # Articolo da 24,90 €, già pagato in parte (come il credito del cambio).
        set_sale_line(sale=self.sale, variant=self.variant, quantity=1)
        add_sale_payment(sale=self.sale, method="CARD", amount=Decimal("20.00"), created_by=self.user)

    def set_total(self, value, reason="Sconto 10% sul totale"):
        return self.client.post(
            f"/api/v1/sales/sales/{self.sale.pk}/set-total/",
            {"final_total_amount": value, "reason": reason},
            format="json",
        )

    def test_discount_is_allowed_after_a_payment(self):
        response = self.set_total("22.41")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(Decimal(response.data["final_total_amount"]), Decimal("22.41"))
        self.assertEqual(Decimal(response.data["calculated_total_amount"]), Decimal("24.90"))

    def test_total_can_match_exactly_what_was_paid(self):
        response = self.set_total("20.00", reason="Arrotondamento al pagamento")
        self.assertEqual(response.status_code, 200, response.data)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.final_total_amount, Decimal("20.00"))

    def test_total_below_what_was_paid_is_refused(self):
        response = self.set_total("15.00")
        self.assertEqual(response.status_code, 400)
        self.assertIn("inferiore a quanto già pagato", response.data["error"]["message"])
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.final_total_amount, Decimal("24.90"))
