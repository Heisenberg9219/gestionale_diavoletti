from datetime import timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from inventory.models import StockBalance
from sales.models import CashRegister, CashSession, SalePayment
from sales.serializers import CashSessionSerializer
from sales.services import expected_cash_for_session, open_cash_session

from . import tests as fixtures
from .models import CustomerReturn
from .services import (
    cancel_confirmed_return,
    cash_refunds_in_period,
    confirm_customer_return,
    set_return_line,
)


class CashRefundTests(TestCase):
    """Reso rimborsato in contanti: soldi dalla cassa di oggi, capo in magazzino, nessun buono."""

    @classmethod
    def setUpTestData(cls):
        fixtures.CustomerReturnServiceTests.setUpTestData.__func__(cls)
        register = CashRegister.objects.create(code="REFUND_REG", name="Cassa rimborsi", location=cls.location)
        cls.register = register

    create_draft_return = fixtures.CustomerReturnServiceTests.create_draft_return

    def setUp(self):
        fixtures.CustomerReturnServiceTests.setUp(self)
        # La vendita era di una settimana fa; oggi la cassa è aperta con 100 € di fondo.
        self.sale.confirmed_at = timezone.now() - timedelta(days=7)
        self.sale.save(update_fields=("confirmed_at",))
        SalePayment.objects.create(sale=self.sale, method=SalePayment.Method.CASH, amount=Decimal("49.80"), created_by=self.user)
        self.session = open_cash_session(cash_register=self.register, opened_by=self.user, opening_cash_amount=Decimal("100.00"))

    def refund_one(self, **extra):
        customer_return = self.create_draft_return()
        set_return_line(customer_return=customer_return, original_sale_line=self.sale_line, quantity=1, restock=True)
        return confirm_customer_return(
            customer_return=customer_return, confirmed_by=self.user, refund_method="CASH", **extra
        )

    def test_cash_refund_takes_money_from_todays_drawer(self):
        result = self.refund_one()
        self.assertEqual(result.refund_method, CustomerReturn.RefundMethod.CASH)
        self.assertEqual(result.total_refund_amount, Decimal("24.90"))
        self.assertEqual(result.cash_refund_amount, Decimal("24.90"))
        self.assertIsNone(result.return_voucher)
        self.assertEqual(result.cash_session, self.session)
        self.assertEqual(expected_cash_for_session(self.session), Decimal("75.10"))
        self.assertEqual(CashSessionSerializer(self.session).data["cash_refunds_total"], "24.90")
        stock = StockBalance.objects.get(variant=self.variant, location=self.location)
        self.assertEqual(stock.quantity_on_hand, 1)

    def test_refund_counts_on_the_day_of_the_return(self):
        self.refund_one()
        today = timezone.localdate()
        self.assertEqual(cash_refunds_in_period(today, today)["cash"], Decimal("24.90"))
        sale_day = timezone.localdate(self.sale.confirmed_at)
        self.assertEqual(cash_refunds_in_period(sale_day, sale_day)["cash"], Decimal("0.00"))

    def test_sale_paid_with_a_voucher_is_still_refunded_all_in_cash(self):
        SalePayment.objects.filter(sale=self.sale).delete()
        SalePayment.objects.create(sale=self.sale, method=SalePayment.Method.STORE_CREDIT, amount=Decimal("19.92"), created_by=self.user)
        SalePayment.objects.create(sale=self.sale, method=SalePayment.Method.CASH, amount=Decimal("29.88"), created_by=self.user)
        result = self.refund_one()
        # Con il rimborso in contanti si restituisce tutto, anche se la vendita era pagata in parte con un buono.
        self.assertEqual(result.cash_refund_amount, Decimal("24.90"))
        self.assertIsNone(result.return_voucher)
        self.assertEqual(expected_cash_for_session(self.session), Decimal("75.10"))

    def test_only_the_selected_piece_is_refunded(self):
        # La vendita ha 2 pezzi (49,80 €): se ne rende uno, si rimborsano solo i suoi 24,90 €.
        result = self.refund_one()
        self.assertEqual(self.sale_line.quantity, 2)
        self.assertEqual(result.cash_refund_amount, Decimal("24.90"))
        second = self.refund_one()
        self.assertEqual(second.cash_refund_amount, Decimal("24.90"))
        self.assertEqual(expected_cash_for_session(self.session), Decimal("50.20"))

    def test_cash_refund_needs_an_open_cash_session(self):
        CashSession.objects.filter(pk=self.session.pk).update(status=CashSession.Status.CLOSED)
        with self.assertRaisesMessage(ValidationError, "apri prima la cassa"):
            self.refund_one()

    def test_cash_refund_cannot_be_cancelled(self):
        result = self.refund_one()
        with self.assertRaisesMessage(ValidationError, "rimborsato in contanti"):
            cancel_confirmed_return(customer_return=result, cancelled_by=self.user, reason="errore")

    def test_voucher_return_is_unchanged(self):
        customer_return = self.create_draft_return()
        set_return_line(customer_return=customer_return, original_sale_line=self.sale_line, quantity=1, restock=True)
        result = confirm_customer_return(customer_return=customer_return, confirmed_by=self.user)
        self.assertEqual(result.refund_method, CustomerReturn.RefundMethod.VOUCHER)
        self.assertEqual(result.return_voucher.initial_amount, Decimal("24.90"))
        self.assertEqual(result.cash_refund_amount, Decimal("0.00"))
        self.assertEqual(expected_cash_for_session(self.session), Decimal("100.00"))

    def test_api_confirm_with_cash_refund(self):
        self.user.is_superuser = True
        self.user.save()
        client = APIClient()
        client.force_authenticate(self.user)
        customer_return = self.create_draft_return()
        set_return_line(customer_return=customer_return, original_sale_line=self.sale_line, quantity=1, restock=True)
        response = client.post(f"/api/v1/returns/returns/{customer_return.pk}/confirm/", {"refund_method": "CASH"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["refund_method"], "CASH")
        self.assertEqual(response.data["cash_refund_amount"], "24.90")
