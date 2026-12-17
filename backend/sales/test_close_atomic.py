from decimal import Decimal

from django.test import TransactionTestCase

from . import tests as fixtures
from .models import CashSession
from .services import close_cash_session, open_cash_session


class CloseCashOutsideTransactionTests(TransactionTestCase):
    """La chiusura cassa deve funzionare anche fuori da una transazione,
    come succede sul server (i test normali girano già dentro una)."""

    def test_close_cash_session_in_autocommit(self):
        class Data:
            pass

        fixtures.SalesServiceTests.setUpTestData.__func__(Data)
        session = open_cash_session(cash_register=Data.cash_register, opened_by=Data.user, opening_cash_amount="10.00")
        closed = close_cash_session(cash_session=session, counted_cash_amount="10.00", closed_by=Data.user)
        self.assertEqual(closed.status, CashSession.Status.CLOSED)
        self.assertEqual(closed.cash_difference, Decimal("0.00"))
