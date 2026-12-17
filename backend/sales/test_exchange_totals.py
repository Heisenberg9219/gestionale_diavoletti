"""Il caso della felpa (V-2026-000080 / 000081) riprodotto passo per passo.

Il 15: la cliente compra una felpa e paga 44,14 €.
Il 16: cambio taglia dai Resi (buono 44,14 €); la felpa nuova costa 46,90 €
e la differenza di 2,76 € viene incassata in contanti (V-80). Poi la vendita
viene modificata portando il prezzo a 44,00 € (V-81, pagata con il credito
della modifica). Nei totali del 16 la felpa deve contare una volta sola.
"""

from datetime import timedelta
from decimal import Decimal

from django.contrib.auth.models import Group
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from catalog.models import ProductVariant, Size
from inventory.models import StockBalance, VariantInventoryCost
from pricing.models import VariantSalePrice
from reporting.models import ReportWidget
from reporting.services import _metric_value, _sales_queryset
from returns.services import confirm_customer_return, create_customer_return, set_return_line
from vouchers.models import Voucher
from vouchers.services import redeem_voucher

from . import tests as fixtures
from .draft_services import remove_draft_line
from .edit_services import start_sale_edit
from .models import Sale
from .services import add_sale_payment, close_cash_session, confirm_sale, open_cash_session, set_sale_line


class ExchangeTotalsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.groups.add(Group.objects.get(name="Titolare"))
        size8 = Size.objects.create(size_scale=cls.variant.size.size_scale, code="T8", label="8 anni")
        cls.felpa8 = ProductVariant.objects.create(product=cls.variant.product, sku="FELPA-8A", size=size8)
        VariantSalePrice.objects.create(variant=cls.felpa8, amount="46.90", created_by=cls.user)

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        StockBalance.objects.update_or_create(variant=self.felpa8, location=self.location, defaults={"quantity_on_hand": 3})
        VariantInventoryCost.objects.update_or_create(
            variant=self.felpa8,
            defaults={"weighted_average_unit_cost": Decimal("20.0000"), "total_quantity": 3, "inventory_value": Decimal("60.00")},
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        yesterday = timezone.now() - timedelta(days=1)

        # 15 dicembre: vendita originale a 44,14 €.
        day15 = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")
        original = Sale.objects.create(cash_session=day15, location=self.location, opened_by=self.user)
        set_sale_line(sale=original, variant=self.variant, quantity=1, manual_unit_price=Decimal("44.14"),
                      manual_override_reason="prezzo", manual_override_by=self.user)
        add_sale_payment(sale=original, method="CARD", amount=Decimal("44.14"), created_by=self.user)
        self.original = confirm_sale(sale=original, confirmed_by=self.user, confirmed_at=yesterday)
        close_cash_session(cash_session=day15, counted_cash_amount="0.00", closed_by=self.user)

        # 16 dicembre: cambio taglia dai Resi.
        self.day16 = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="50.00")
        customer_return = create_customer_return(original_sale=self.original, reason="Cambio taglia", created_by=self.user)
        set_return_line(customer_return=customer_return, original_sale_line=self.original.lines.get(), quantity=1, restock=True)
        customer_return = confirm_customer_return(customer_return=customer_return, confirmed_by=self.user)
        credit = customer_return.return_voucher
        v80 = Sale.objects.create(cash_session=self.day16, location=self.location, opened_by=self.user)
        set_sale_line(sale=v80, variant=self.felpa8, quantity=1)
        redeem_voucher(voucher=credit, sale=v80, requested_amount=Decimal("44.14"), created_by=self.user)
        add_sale_payment(sale=v80, method="CASH", amount=Decimal("2.76"), cash_received_amount=Decimal("2.76"), created_by=self.user)
        self.v80 = confirm_sale(sale=v80, confirmed_by=self.user)

    def modify_v80_to_44(self):
        v81 = start_sale_edit(original_sale=self.v80, cash_session=self.day16, started_by=self.user)
        set_sale_line(sale=v81, variant=self.felpa8, quantity=1, manual_unit_price=Decimal("44.00"),
                      manual_override_reason="prezzo concordato", manual_override_by=self.user)
        v81.refresh_from_db()
        voucher = Voucher.objects.get(source_type="returns.CustomerReturn", source_id__in=self.v80.customer_returns.values("id"))
        redeem_voucher(voucher=voucher, sale=v81, requested_amount=Decimal("44.00"), created_by=self.user)
        return confirm_sale(sale=v81, confirmed_by=self.user), voucher

    def today_metric(self, metric):
        today = timezone.localdate()
        widget = ReportWidget(metric=metric, filters={})
        return _metric_value(widget, _sales_queryset(today, today, {}), today, today)

    def test_felpa_counts_once_in_dashboard_and_reports(self):
        v81, voucher = self.modify_v80_to_44()
        overview = self.client.get("/api/v1/reporting/overview/").data
        self.assertEqual(overview["metrics"]["sales_count"], 1)
        self.assertEqual(Decimal(overview["metrics"]["revenue"]), Decimal("44.00"))
        self.assertEqual(overview["metrics"]["units_sold"], 1)
        self.assertEqual([row["number"] for row in overview["recent_sales"]], [v81.number])
        self.assertEqual(self.today_metric(ReportWidget.Metric.REVENUE), Decimal("44.00"))
        self.assertEqual(self.today_metric(ReportWidget.Metric.SALES), 1)
        # Resta solo il reso vero del cambio taglia, non quello interno della modifica.
        self.assertEqual(self.today_metric(ReportWidget.Metric.RETURNS), Decimal("44.14"))

    def test_cash_counts_only_real_money(self):
        _, voucher = self.modify_v80_to_44()
        session = self.client.get(f"/api/v1/sales/sessions/{self.day16.pk}/").data
        self.assertEqual(Decimal(session["cash_payments_total"]), Decimal("2.76"))
        # La differenza tra 46,90 e 44,00 resta sul buono della modifica.
        voucher.refresh_from_db()
        self.assertEqual(voucher.current_balance, Decimal("2.90"))

    def test_history_marks_v80_as_modified(self):
        v81, _ = self.modify_v80_to_44()
        data = self.client.get(f"/api/v1/sales/sales/{self.v80.pk}/").data
        self.assertEqual([item["status"] for item in data["replaced_by"]], ["CONFIRMED"])
        export = self.client.get("/api/v1/sales/sales/export-csv/").content.decode("utf-8-sig")
        row = next(line for line in export.splitlines() if line.startswith(self.v80.number))
        self.assertIn(";Modificata;", row)

    def test_edit_in_progress_keeps_original_in_totals(self):
        start_sale_edit(original_sale=self.v80, cash_session=self.day16, started_by=self.user)
        overview = self.client.get("/api/v1/reporting/overview/").data
        self.assertEqual(Decimal(overview["metrics"]["revenue"]), Decimal("46.90"))

    def test_even_exchange_needs_no_cash(self):
        """Come andava fatto: cambio alla pari, la cliente non paga la differenza."""
        # Si rifà il cambio da capo su una vendita nuova a 44,14 €.
        original = Sale.objects.create(cash_session=self.day16, location=self.location, opened_by=self.user)
        set_sale_line(sale=original, variant=self.variant, quantity=1, manual_unit_price=Decimal("44.14"),
                      manual_override_reason="prezzo", manual_override_by=self.user)
        add_sale_payment(sale=original, method="CARD", amount=Decimal("44.14"), created_by=self.user)
        original = confirm_sale(sale=original, confirmed_by=self.user)
        customer_return = create_customer_return(original_sale=original, reason="Cambio taglia", created_by=self.user)
        set_return_line(customer_return=customer_return, original_sale_line=original.lines.get(), quantity=1, restock=True)
        credit = confirm_customer_return(customer_return=customer_return, confirmed_by=self.user).return_voucher
        exchange = Sale.objects.create(cash_session=self.day16, location=self.location, opened_by=self.user)
        set_sale_line(sale=exchange, variant=self.felpa8, quantity=1)
        result = self.client.post(f"/api/v1/sales/sales/{exchange.pk}/set-total/",
                                  {"final_total_amount": "44.14", "reason": "Cambio alla pari"}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        redeem_voucher(voucher=credit, sale=exchange, requested_amount=Decimal("44.14"), created_by=self.user)
        exchange = confirm_sale(sale=exchange, confirmed_by=self.user)
        self.assertEqual(exchange.final_total_amount, Decimal("44.14"))
        credit.refresh_from_db()
        self.assertEqual(credit.current_balance, Decimal("0.00"))
        session = self.client.get(f"/api/v1/sales/sessions/{self.day16.pk}/").data
        self.assertEqual(Decimal(session["cash_payments_total"]), Decimal("2.76"))  # solo il vecchio V-80
