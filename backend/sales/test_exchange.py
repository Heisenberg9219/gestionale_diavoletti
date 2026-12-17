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
from returns.services import get_returnable_quantity
from vouchers.models import Voucher

from . import tests as fixtures
from .models import CashSession, Sale, SaleExchange
from .services import add_sale_payment, close_cash_session, confirm_sale, expected_cash_for_session, open_cash_session, set_sale_line


class SaleExchangeTests(TestCase):
    """Cambio sulla vendita originale: la vendita resta com'è, conta solo la differenza."""

    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.groups.add(Group.objects.get(name="Titolare"))
        scale = cls.variant.size.size_scale
        cls.felpa6 = cls.variant  # 24,90 € di listino, venduta scontata a 44,14 nel test
        cls.felpa8 = ProductVariant.objects.create(
            product=cls.variant.product, sku="FELPA-8", size=Size.objects.create(size_scale=scale, code="X8", label="8 anni")
        )
        cls.cheap = ProductVariant.objects.create(
            product=cls.variant.product, sku="FELPA-2", size=Size.objects.create(size_scale=scale, code="X2", label="2 anni")
        )
        VariantSalePrice.objects.create(variant=cls.felpa8, amount="46.90", created_by=cls.user)
        VariantSalePrice.objects.create(variant=cls.cheap, amount="40.00", created_by=cls.user)

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        for variant in (self.felpa8, self.cheap):
            StockBalance.objects.update_or_create(variant=variant, location=self.location, defaults={"quantity_on_hand": 3})
            VariantInventoryCost.objects.update_or_create(
                variant=variant,
                defaults={"weighted_average_unit_cost": Decimal("20.0000"), "total_quantity": 3, "inventory_value": Decimal("60.00")},
            )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        # Lunedì: felpa taglia 6 pagata 44,14 € con carta.
        monday = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")
        sale = Sale.objects.create(cash_session=monday, location=self.location, opened_by=self.user)
        set_sale_line(sale=sale, variant=self.felpa6, quantity=1, manual_unit_price=Decimal("44.14"),
                      manual_override_reason="prezzo", manual_override_by=self.user)
        add_sale_payment(sale=sale, method="CARD", amount=Decimal("44.14"), created_by=self.user)
        self.sale = confirm_sale(sale=sale, confirmed_by=self.user, confirmed_at=timezone.now() - timedelta(days=1))
        close_cash_session(cash_session=monday, counted_cash_amount="0.00", closed_by=self.user)
        # Martedì: cassa aperta.
        self.today = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="50.00")

    def stock(self, variant):
        return StockBalance.objects.get(variant=variant, location=self.location).quantity_on_hand

    def items(self, sale=None):
        response = self.client.get(f"/api/v1/sales/sales/{(sale or self.sale).pk}/exchange-items/")
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def exchange(self, new, returned=None, sale=None, **extra):
        returned = returned or [{"key": self.items(sale)[0]["key"], "quantity": 1}]
        payload = {"cash_session": str(self.today.pk), "returned": returned,
                   "new": [{"variant": str(variant.pk), "quantity": quantity} for variant, quantity in new], **extra}
        return self.client.post(f"/api/v1/sales/sales/{(sale or self.sale).pk}/exchange/", payload, format="json")

    def today_metric(self, metric):
        today = timezone.localdate()
        return _metric_value(ReportWidget(metric=metric, filters={}), _sales_queryset(today, today, {}), today, today)

    def test_items_show_price_paid(self):
        items = self.items()
        self.assertEqual(len(items), 1)
        self.assertEqual((items[0]["quantity"], items[0]["value"]), (1, "44.14"))

    def test_preview_shows_difference(self):
        key = self.items()[0]["key"]
        result = self.client.post(f"/api/v1/sales/sales/{self.sale.pk}/exchange-preview/",
                                  {"returned": [{"key": key, "quantity": 1}], "new": [{"variant": str(self.felpa8.pk), "quantity": 1}]},
                                  format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual((result.data["returned_value"], result.data["new_value"], result.data["difference"]), ("44.14", "46.90", "2.76"))

    def test_more_expensive_charges_difference_today(self):
        result = self.exchange([(self.felpa8, 1)], payment_method="CASH")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual((result.data["outcome"], result.data["charged_amount"]), ("CHARGE", "2.76"))
        # Magazzino: la 6 rientra, la 8 esce.
        self.assertEqual((self.stock(self.felpa6), self.stock(self.felpa8)), (10, 2))
        # La vendita di lunedì non cambia.
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.final_total_amount, Decimal("44.14"))
        # Cassa di oggi: solo la differenza.
        self.assertEqual(expected_cash_for_session(self.today), Decimal("52.76"))
        session = self.client.get(f"/api/v1/sales/sessions/{self.today.pk}/").data
        self.assertEqual(session["cash_payments_total"], "2.76")
        # Totali di oggi: 2,76 €, nessuna vendita in più, pezzi netti 0.
        self.assertEqual(self.today_metric(ReportWidget.Metric.REVENUE), Decimal("2.76"))
        self.assertEqual(self.today_metric(ReportWidget.Metric.SALES), 0)
        self.assertEqual(self.today_metric(ReportWidget.Metric.UNITS), 0)
        overview = self.client.get("/api/v1/reporting/overview/").data
        self.assertEqual(Decimal(overview["metrics"]["revenue"]), Decimal("2.76"))
        # Nello storico la vendita mostra il cambio.
        detail = self.client.get(f"/api/v1/sales/sales/{self.sale.pk}/").data
        self.assertEqual(len(detail["item_exchanges"]), 1)
        self.assertEqual([line["direction"] for line in detail["item_exchanges"][0]["lines"]], ["RETURNED", "NEW"])

    def test_written_amount_by_card(self):
        result = self.exchange([(self.felpa8, 1)], charged_amount="2.50", payment_method="CARD")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["charged_amount"], "2.50")
        self.assertEqual(expected_cash_for_session(self.today), Decimal("50.00"))
        session = self.client.get(f"/api/v1/sales/sessions/{self.today.pk}/").data
        self.assertEqual(session["card_payments_total"], "2.50")

    def test_even_exchange(self):
        result = self.exchange([(self.felpa8, 1)], charged_amount="0")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["outcome"], "EVEN")
        self.assertEqual(self.today_metric(ReportWidget.Metric.REVENUE), Decimal("0.00"))

    def test_charge_needs_payment_method(self):
        self.assertEqual(self.exchange([(self.felpa8, 1)]).status_code, 400)
        self.assertEqual(self.stock(self.felpa8), 3)

    def test_cheaper_gives_editable_voucher(self):
        result = self.exchange([(self.cheap, 1)], voucher_amount="4.10")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual((result.data["outcome"], result.data["voucher_amount"]), ("VOUCHER", "4.10"))
        voucher = Voucher.objects.get(pk=result.data["voucher"])
        self.assertEqual((voucher.voucher_type, voucher.initial_amount), (Voucher.Type.RETURN_CREDIT, Decimal("4.10")))
        self.assertEqual(expected_cash_for_session(self.today), Decimal("50.00"))
        self.assertEqual(self.today_metric(ReportWidget.Metric.REVENUE), Decimal("0.00"))
        self.assertEqual(self.today_metric(ReportWidget.Metric.RETURNS), Decimal("4.10"))

    def test_cheaper_default_voucher_is_difference(self):
        result = self.exchange([(self.cheap, 1)])
        self.assertEqual(result.data["voucher_amount"], "4.14")

    def test_cheaper_never_charges_and_voucher_has_a_limit(self):
        self.assertEqual(self.exchange([(self.cheap, 1)], charged_amount="1.00", payment_method="CASH").status_code, 400)
        self.assertEqual(self.exchange([(self.cheap, 1)], voucher_amount="50.00").status_code, 400)

    def test_nothing_taken_gives_voucher_for_everything(self):
        result = self.exchange([], voucher_amount="44.00")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["voucher_amount"], "44.00")
        self.assertEqual(self.stock(self.felpa6), 10)
        self.assertEqual(self.items(), [])

    def test_second_exchange_uses_value_paid_in_total(self):
        self.exchange([(self.felpa8, 1)], charged_amount="2.50", payment_method="CASH")
        items = self.items()
        self.assertEqual([(item["sku_snapshot"], item["value"]) for item in items], [("FELPA-8", "46.64")])
        result = self.exchange([(self.cheap, 1)])
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["voucher_amount"], "6.64")
        self.assertEqual((self.stock(self.felpa8), self.stock(self.cheap)), (3, 2))

    def test_exchanged_item_cannot_be_returned_again_by_old_flow(self):
        self.exchange([(self.felpa8, 1)], charged_amount="0")
        self.assertEqual(get_returnable_quantity(original_sale_line=self.sale.lines.get()), 0)

    def test_needs_open_cash(self):
        close_cash_session(cash_session=self.today, counted_cash_amount="50.00", closed_by=self.user)
        self.assertEqual(self.exchange([(self.felpa8, 1)], charged_amount="0").status_code, 400)
        self.assertFalse(SaleExchange.objects.exists())

    def test_insufficient_stock_changes_nothing(self):
        StockBalance.objects.filter(variant=self.felpa8).update(quantity_on_hand=0)
        result = self.exchange([(self.felpa8, 1)], charged_amount="0")
        self.assertEqual(result.status_code, 400)
        self.assertFalse(SaleExchange.objects.exists())
        self.assertEqual(self.stock(self.felpa6), 9)

    def test_cannot_return_more_than_owned(self):
        key = self.items()[0]["key"]
        self.assertEqual(self.exchange([(self.felpa8, 1)], returned=[{"key": key, "quantity": 2}], charged_amount="0").status_code, 400)

    def test_cash_list_endpoint(self):
        self.exchange([(self.felpa8, 1)], payment_method="CASH")
        result = self.client.get("/api/v1/sales/exchanges/", {"cash_session": str(self.today.pk)})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["count"], 1)
        self.assertEqual(result.data["results"][0]["sale_number"], self.sale.number)
