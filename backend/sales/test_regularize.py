from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from inventory.models import StockBalance, StockMovement

from . import tests as fixtures
from .models import CashSession, Sale, SaleDraftChange
from .services import add_sale_payment, close_cash_session


class RegularizeOpenSaleTests(TestCase):
    """Una vendita rimasta aperta si conclude nel giorno e nella cassa in cui è stata fatta."""

    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.groups.add(Group.objects.get(name="Titolare"))

    create_sale = fixtures.SalesServiceTests.create_sale
    add_standard_line = fixtures.SalesServiceTests.add_standard_line

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.sale = self.create_sale()
        self.add_standard_line(sale=self.sale, quantity=2)
        self.sale.refresh_from_db()
        self.total = self.sale.final_total_amount

    def post(self, data, sale=None):
        sale = sale or self.sale
        return self.client.post(f"/api/v1/sales/sales/{sale.pk}/regularize/", data, format="json")

    def stock(self):
        return StockBalance.objects.get(variant=self.variant, location=self.location).quantity_on_hand

    def backdate(self, days=2):
        """Simula una vendita fatta qualche giorno fa, nella cassa di quel giorno."""
        past = timezone.now() - timedelta(days=days)
        CashSession.objects.filter(pk=self.sale.cash_session_id).update(opened_at=past - timedelta(hours=1))
        Sale.objects.filter(pk=self.sale.pk).update(opened_at=past)
        self.sale.refresh_from_db()
        return past

    def test_paid_sale_with_closed_cash_is_concluded_on_its_day(self):
        past = self.backdate()
        add_sale_payment(sale=self.sale, method="CASH", amount=self.total, cash_received_amount=self.total, created_by=self.user)
        # Il contante era nel cassetto ma la vendita non risultava: la cassa era stata chiusa con una differenza.
        session = close_cash_session(cash_session=self.sale.cash_session, counted_cash_amount=Decimal("100.00") + self.total, closed_by=self.user)
        self.assertEqual(session.cash_difference, self.total)

        result = self.post({"reason": "Rimasta aperta per errore"})
        self.assertEqual(result.status_code, 200, result.data)

        self.sale.refresh_from_db()
        self.assertEqual(self.sale.status, Sale.Status.CONFIRMED)
        self.assertEqual(self.sale.confirmed_at, past)
        self.assertTrue(self.sale.number)
        self.assertEqual(self.stock(), 8)
        movement = StockMovement.objects.get(source_id=self.sale.pk, movement_type=StockMovement.Type.SALE)
        self.assertEqual(movement.occurred_at, past)

        session.refresh_from_db()
        self.assertEqual(session.status, CashSession.Status.CLOSED)
        self.assertEqual(session.expected_cash_amount, Decimal("100.00") + self.total)
        self.assertEqual(session.cash_difference, Decimal("0.00"))
        change = SaleDraftChange.objects.get(sale=self.sale, operation="REGULARIZE")
        self.assertTrue(change.snapshot["cash_session_closed"])
        self.assertEqual(change.snapshot["previous_cash_difference"], str(self.total))

    def test_unpaid_sale_needs_payment_method(self):
        result = self.post({"reason": "Rimasta aperta"})
        self.assertEqual(result.status_code, 400)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.status, Sale.Status.OPEN)
        self.assertEqual(self.stock(), 10)

    def test_unpaid_sale_gets_missing_payment_on_sale_day(self):
        past = self.backdate()
        close_cash_session(cash_session=self.sale.cash_session, counted_cash_amount="100.00", closed_by=self.user)

        result = self.post({"reason": "Pagata con carta, non chiusa", "payment_method": "CARD"})
        self.assertEqual(result.status_code, 200, result.data)

        self.sale.refresh_from_db()
        payment = self.sale.payments.get()
        self.assertEqual(payment.method, "CARD")
        self.assertEqual(payment.amount, self.total)
        self.assertEqual(payment.occurred_at, past)
        # Un pagamento con carta non cambia il contante atteso.
        session = CashSession.objects.get(pk=self.sale.cash_session_id)
        self.assertEqual(session.expected_cash_amount, Decimal("100.00"))
        self.assertEqual(session.cash_difference, Decimal("0.00"))

    def test_open_cash_session_is_not_recomputed(self):
        result = self.post({"reason": "Rimasta aperta", "payment_method": "CASH"})
        self.assertEqual(result.status_code, 200, result.data)
        session = CashSession.objects.get(pk=self.sale.cash_session_id)
        self.assertEqual(session.status, CashSession.Status.OPEN)
        self.assertIsNone(session.expected_cash_amount)

    def test_only_open_sales(self):
        self.assertEqual(self.post({"reason": "x", "payment_method": "CASH"}).status_code, 200)
        self.assertEqual(self.post({"reason": "x", "payment_method": "CASH"}).status_code, 400)
        self.assertEqual(self.stock(), 8)

    def test_reason_required(self):
        self.assertEqual(self.post({"reason": "", "payment_method": "CASH"}).status_code, 400)

    def test_empty_sale_cannot_be_concluded(self):
        empty = Sale.objects.create(cash_session=self.sale.cash_session, location=self.location, opened_by=self.user)
        self.assertEqual(self.post({"reason": "x", "payment_method": "CASH"}, sale=empty).status_code, 400)

    def test_clerk_cannot_regularize(self):
        clerk = get_user_model().objects.create_user(email="clerk-regularize@example.com", password="x")
        clerk.groups.add(Group.objects.get(name="Commesso"))
        client = APIClient()
        client.force_authenticate(clerk)
        result = client.post(f"/api/v1/sales/sales/{self.sale.pk}/regularize/", {"reason": "x", "payment_method": "CASH"}, format="json")
        self.assertEqual(result.status_code, 403)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.status, Sale.Status.OPEN)

    def test_history_period_includes_open_sales_by_opening_day(self):
        past = self.backdate(days=3)
        day = timezone.localtime(past).date().isoformat()
        result = self.client.get("/api/v1/sales/sales/", {"date_from": day, "date_to": day, "status": "OPEN"})
        self.assertEqual(result.status_code, 200)
        ids = [row["id"] for row in result.data["results"]]
        self.assertIn(str(self.sale.pk), ids)
        today = timezone.localdate().isoformat()
        result = self.client.get("/api/v1/sales/sales/", {"date_from": today, "status": "OPEN"})
        self.assertNotIn(str(self.sale.pk), [row["id"] for row in result.data["results"]])

    def test_filter_open_sales_by_cash_session(self):
        result = self.client.get("/api/v1/sales/sales/", {"cash_session": str(self.sale.cash_session_id), "status": "OPEN"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["count"], 1)
