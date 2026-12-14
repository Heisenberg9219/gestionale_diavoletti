from decimal import Decimal

from django.contrib.auth.models import Group
from django.test import TestCase
from rest_framework.test import APIClient

from catalog.models import ProductVariant, Size
from inventory.models import StockBalance, VariantInventoryCost
from pricing.models import VariantSalePrice
from returns.models import CustomerReturn
from vouchers.models import Voucher
from vouchers.services import redeem_voucher

from . import tests as fixtures
from .draft_services import remove_draft_line
from .models import CashSession, Sale
from .services import add_sale_payment, close_cash_session, confirm_sale, open_cash_session, set_sale_line


class SaleEditTests(TestCase):
    """Modificare una vendita conclusa e riprendere una vendita aperta."""

    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.groups.add(Group.objects.get(name="Titolare"))
        other_size = Size.objects.create(size_scale=cls.variant.size.size_scale, code="SALES_TEST_SIZE_B", label="Taglia B")
        cls.other_variant = ProductVariant.objects.create(product=cls.variant.product, sku="SALES_TEST_SKU_B", size=other_size)
        VariantSalePrice.objects.create(variant=cls.other_variant, amount="30.00", created_by=cls.user)

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        StockBalance.objects.update_or_create(
            variant=self.other_variant, location=self.location, defaults={"quantity_on_hand": 5}
        )
        VariantInventoryCost.objects.update_or_create(
            variant=self.other_variant,
            defaults={"weighted_average_unit_cost": Decimal("12.0000"), "total_quantity": 5, "inventory_value": Decimal("60.00")},
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        # Lunedì: vendita di una maglietta, pagata in contanti; la sera la cassa si chiude.
        monday = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="100.00")
        self.original = Sale.objects.create(cash_session=monday, location=self.location, opened_by=self.user)
        set_sale_line(sale=self.original, variant=self.variant, quantity=1)
        add_sale_payment(sale=self.original, method="CASH", amount=Decimal("24.90"), cash_received_amount=Decimal("24.90"), created_by=self.user)
        confirm_sale(sale=self.original, confirmed_by=self.user)
        close_cash_session(cash_session=monday, counted_cash_amount="124.90", closed_by=self.user)
        self.original.refresh_from_db()
        # Giovedì: nuova cassa aperta.
        self.today = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="50.00")

    def stock(self, variant=None):
        return StockBalance.objects.get(variant=variant or self.variant, location=self.location).quantity_on_hand

    def start_edit(self, sale=None):
        sale = sale or self.original
        return self.client.post(f"/api/v1/sales/sales/{sale.pk}/start-edit/", {"cash_session": str(self.today.pk)}, format="json")

    def pay_with_credit(self, draft, extra_cash=None):
        draft.refresh_from_db()
        details = self.client.get(f"/api/v1/sales/sales/{draft.pk}/").data["exchange"]
        voucher = Voucher.objects.get(pk=details["voucher_id"])
        amount = min(voucher.current_balance, draft.final_total_amount)
        redeem_voucher(voucher=voucher, sale=draft, requested_amount=amount, created_by=self.user)
        if extra_cash:
            add_sale_payment(sale=draft, method="CASH", amount=Decimal(extra_cash), cash_received_amount=Decimal(extra_cash), created_by=self.user)
        confirm_sale(sale=draft, confirmed_by=self.user)
        voucher.refresh_from_db()
        return voucher

    def test_start_edit_copies_items_at_original_price(self):
        self.assertEqual(self.stock(), 9)
        result = self.start_edit()
        self.assertEqual(result.status_code, 200, result.data)
        draft = Sale.objects.get(pk=result.data["id"])
        self.assertEqual(draft.status, Sale.Status.OPEN)
        self.assertEqual(draft.cash_session, self.today)
        line = draft.lines.get()
        self.assertEqual((line.variant, line.quantity, line.final_unit_price), (self.variant, 1, Decimal("24.90")))
        self.assertEqual(result.data["exchange"]["credit_amount"], "24.90")
        self.assertEqual(result.data["exchange"]["original_number"], self.original.number)
        # Il capo è rientrato con il reso, la nuova vendita non l'ha ancora scaricato.
        self.assertEqual(self.stock(), 10)
        original = self.client.get(f"/api/v1/sales/sales/{self.original.pk}/").data
        self.assertEqual([item["id"] for item in original["replaced_by"]], [str(draft.pk)])

    def test_exchange_for_more_expensive_item_pays_difference(self):
        draft = Sale.objects.get(pk=self.start_edit().data["id"])
        remove_draft_line(sale=draft, line=draft.lines.get(), removed_by=self.user, reason="Cambio")
        set_sale_line(sale=draft, variant=self.other_variant, quantity=1)
        voucher = self.pay_with_credit(draft, extra_cash="5.10")

        self.assertEqual(voucher.current_balance, Decimal("0.00"))
        self.assertEqual((self.stock(), self.stock(self.other_variant)), (10, 4))
        draft.refresh_from_db()
        self.assertEqual(draft.status, Sale.Status.CONFIRMED)
        # Nella cassa di oggi entra solo la differenza.
        session = close_cash_session(cash_session=self.today, counted_cash_amount="55.10", closed_by=self.user)
        self.assertEqual(session.expected_cash_amount, Decimal("55.10"))
        # La cassa di lunedì non cambia.
        monday = CashSession.objects.get(pk=self.original.cash_session_id)
        self.assertEqual(monday.cash_difference, Decimal("0.00"))

    def test_keeping_the_same_items_changes_nothing(self):
        draft = Sale.objects.get(pk=self.start_edit().data["id"])
        voucher = self.pay_with_credit(draft)
        self.assertEqual(voucher.current_balance, Decimal("0.00"))
        self.assertEqual(self.stock(), 9)

    def test_cheaper_choice_leaves_credit_on_voucher(self):
        draft = Sale.objects.get(pk=self.start_edit().data["id"])
        set_sale_line(sale=draft, variant=self.variant, quantity=1, discount_percentage="20")
        voucher = self.pay_with_credit(draft)
        self.assertEqual(voucher.current_balance, Decimal("4.98"))
        self.assertEqual(voucher.status, Voucher.Status.ACTIVE)

    def test_quantity_change_keeps_original_price(self):
        draft = Sale.objects.get(pk=self.start_edit().data["id"])
        set_sale_line(sale=draft, variant=self.variant, quantity=2)
        line = draft.lines.get()
        self.assertEqual((line.quantity, line.final_unit_price), (2, Decimal("24.90")))

    def test_second_start_resumes_the_same_edit(self):
        first = self.start_edit().data["id"]
        self.assertEqual(self.start_edit().data["id"], first)
        self.assertEqual(CustomerReturn.objects.filter(original_sale=self.original).count(), 1)

    def test_cancel_edit_restores_original(self):
        draft_id = self.start_edit().data["id"]
        result = self.client.post(f"/api/v1/sales/sales/{draft_id}/cancel-edit/", {}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(Sale.objects.get(pk=draft_id).status, Sale.Status.CANCELLED)
        self.assertEqual(self.stock(), 9)
        customer_return = CustomerReturn.objects.get(original_sale=self.original)
        self.assertEqual(customer_return.status, CustomerReturn.Status.CANCELLED)
        self.assertEqual(customer_return.return_voucher.status, Voucher.Status.CANCELLED)
        original = self.client.get(f"/api/v1/sales/sales/{self.original.pk}/").data
        self.assertEqual(original["replaced_by"], [])
        # E si può modificare di nuovo.
        self.assertEqual(self.start_edit().status_code, 200)

    def test_completed_edit_can_be_edited_again_on_the_new_sale(self):
        draft = Sale.objects.get(pk=self.start_edit().data["id"])
        self.pay_with_credit(draft)
        draft.refresh_from_db()
        self.assertEqual(self.start_edit().status_code, 400)
        again = self.start_edit(sale=draft)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data["exchange"]["original_number"], draft.number)

    def test_edit_requires_open_cash(self):
        close_cash_session(cash_session=self.today, counted_cash_amount="50.00", closed_by=self.user)
        self.assertEqual(self.start_edit().status_code, 400)
        self.assertEqual(self.stock(), 9)

    def test_edit_draft_cannot_be_regularized_without_credit(self):
        draft_id = self.start_edit().data["id"]
        result = self.client.post(f"/api/v1/sales/sales/{draft_id}/regularize/", {"reason": "x", "payment_method": "CASH"}, format="json")
        self.assertEqual(result.status_code, 400)

    def test_resume_open_sale_from_closed_cash(self):
        CashSession.objects.filter(pk=self.today.pk).update(status=CashSession.Status.CLOSED)
        old = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")
        stuck = Sale.objects.create(cash_session=old, location=self.location, opened_by=self.user)
        set_sale_line(sale=stuck, variant=self.variant, quantity=1)
        close_cash_session(cash_session=old, counted_cash_amount="0.00", closed_by=self.user)
        current = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")

        result = self.client.post(f"/api/v1/sales/sales/{stuck.pk}/resume/", {"cash_session": str(current.pk)}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        stuck.refresh_from_db()
        self.assertEqual(stuck.cash_session, current)
        self.assertTrue(stuck.draft_changes.filter(operation="RESUME").exists())
        # Ora si conclude normalmente nella cassa di oggi.
        add_sale_payment(sale=stuck, method="CARD", amount=Decimal("24.90"), created_by=self.user)
        confirm_sale(sale=stuck, confirmed_by=self.user)
        self.assertEqual(self.stock(), 8)

    def test_resume_refuses_sale_with_payments_of_another_day(self):
        CashSession.objects.filter(pk=self.today.pk).update(status=CashSession.Status.CLOSED)
        old = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")
        stuck = Sale.objects.create(cash_session=old, location=self.location, opened_by=self.user)
        set_sale_line(sale=stuck, variant=self.variant, quantity=1)
        add_sale_payment(sale=stuck, method="CARD", amount=Decimal("24.90"), created_by=self.user)
        close_cash_session(cash_session=old, counted_cash_amount="0.00", closed_by=self.user)
        current = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0.00")
        result = self.client.post(f"/api/v1/sales/sales/{stuck.pk}/resume/", {"cash_session": str(current.pk)}, format="json")
        self.assertEqual(result.status_code, 400)
        self.assertIn("Concludi vendita", str(result.data))
