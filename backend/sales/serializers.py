from decimal import Decimal
from rest_framework import serializers

from api.visibility import OwnerOnlyFieldsMixin
from .models import CashRegister, CashSession, Sale, SaleExchange, SaleExchangeLine, SaleLine, SalePayment


class CashRegisterSerializer(serializers.ModelSerializer):
    class Meta:
        model = CashRegister; fields = "__all__"; read_only_fields = ("id", "created_at", "updated_at")


class CashSessionSerializer(serializers.ModelSerializer):
    cash_payments_total = serializers.SerializerMethodField()
    card_payments_total = serializers.SerializerMethodField()
    # Contanti da contributi liste regalo e vendita buoni.
    other_cash_total = serializers.SerializerMethodField()
    # Contanti restituiti ai clienti con i resi rimborsati in questa sessione.
    cash_refunds_total = serializers.SerializerMethodField()

    def _payment_totals(self, session):
        from django.db.models import Sum
        if not hasattr(self, "_session_payment_totals"):
            self._session_payment_totals = {}
        if session.pk not in self._session_payment_totals:
            self._session_payment_totals[session.pk] = dict(
                SalePayment.objects.filter(sale__cash_session=session, sale__status=Sale.Status.CONFIRMED)
                .order_by().values("method").annotate(total=Sum("amount"))
                .values_list("method", "total")
            )
            # Differenze incassate con un Cambio nella stessa cassa.
            for method, total in (
                SaleExchange.objects.filter(cash_session=session, charged_amount__gt=0)
                .order_by().values("payment_method").annotate(total=Sum("charged_amount"))
                .values_list("payment_method", "total")
            ):
                totals = self._session_payment_totals[session.pk]
                totals[method] = totals.get(method, Decimal("0.00")) + total
        return self._session_payment_totals[session.pk]

    def get_cash_payments_total(self, session):
        return str(self._payment_totals(session).get("CASH", Decimal("0.00")))

    def get_card_payments_total(self, session):
        return str(self._payment_totals(session).get("CARD", Decimal("0.00")))

    def get_cash_refunds_total(self, session):
        from .services import cash_refunds_total
        return str(cash_refunds_total(session))

    def get_other_cash_total(self, session):
        from .services import other_cash_income_total
        return str(other_cash_income_total(session))

    class Meta:
        model = CashSession; fields = "__all__"
        read_only_fields = ("id", "status", "opened_at", "opened_by", "closed_at", "closed_by", "expected_cash_amount", "counted_cash_amount", "cash_difference", "created_at", "updated_at")


class SaleLineSerializer(OwnerOnlyFieldsMixin, serializers.ModelSerializer):
    owner_only_fields = ("unit_cost_snapshot", "total_cost_amount")

    class Meta:
        model = SaleLine; fields = "__all__"; read_only_fields = tuple(field.name for field in SaleLine._meta.fields)


class SalePaymentSerializer(serializers.ModelSerializer):
    class Meta:
        model = SalePayment; fields = "__all__"; read_only_fields = tuple(field.name for field in SalePayment._meta.fields)


class SaleSerializer(OwnerOnlyFieldsMixin, serializers.ModelSerializer):
    owner_only_fields = ("total_cost_amount",)
    lines = SaleLineSerializer(many=True, read_only=True); payments = SalePaymentSerializer(many=True, read_only=True)
    customer_name = serializers.SerializerMethodField()
    location_name = serializers.CharField(source="location.name", read_only=True)
    cash_register_name = serializers.SerializerMethodField()

    def get_customer_name(self, sale):
        return sale.customer.full_name if sale.customer else ""

    exchange = serializers.SerializerMethodField()
    replaced_by = serializers.SerializerMethodField()
    item_exchanges = serializers.SerializerMethodField()
    customer_returns = serializers.SerializerMethodField()

    def get_customer_returns(self, sale):
        return [
            {
                "id": str(item.id),
                "number": item.number,
                "confirmed_at": item.confirmed_at,
                "total_refund_amount": str(item.total_refund_amount),
                "refund_method": item.refund_method,
                "cash_refund_amount": str(item.cash_refund_amount),
            }
            for item in sorted(sale.customer_returns.all(), key=lambda item: item.confirmed_at or item.created_at)
            if item.status == "CONFIRMED"
        ]

    def get_item_exchanges(self, sale):
        return SaleExchangeSerializer(sale.item_exchanges.all(), many=True).data

    def get_exchange(self, sale):
        if not sale.exchanged_from_id:
            return None
        from .edit_services import exchange_details

        return exchange_details(sale)

    def get_replaced_by(self, sale):
        return [
            {"id": str(item.id), "number": item.number, "status": item.status}
            for item in sorted(sale.exchanges.all(), key=lambda item: item.opened_at)
            if item.status != Sale.Status.CANCELLED
        ]

    def get_cash_register_name(self, sale):
        if sale.cash_session_id:
            return sale.cash_session.cash_register.name
        return ""

    class Meta:
        model = Sale; fields = "__all__"
        read_only_fields = ("id", "number", "status", "exchanged_from", "opened_at", "opened_by", "confirmed_at", "confirmed_by", "cancelled_at", "cancelled_by", "subtotal_amount", "discount_amount", "tax_amount", "calculated_total_amount", "manual_total_adjustment", "manual_total_override_amount", "manual_override_reason", "final_total_amount", "total_cost_amount", "manual_override_by", "created_at", "updated_at")


class OpenCashSerializer(serializers.Serializer):
    cash_register = serializers.UUIDField(); opening_cash_amount = serializers.DecimalField(max_digits=12, decimal_places=2, default="0.00"); notes = serializers.CharField(required=False, allow_blank=True)


class CloseCashSerializer(serializers.Serializer): counted_cash_amount = serializers.DecimalField(max_digits=12, decimal_places=2)


class LineCommandSerializer(serializers.Serializer):
    variant = serializers.UUIDField(); quantity = serializers.IntegerField(min_value=1)
    manual_unit_price = serializers.DecimalField(max_digits=10, decimal_places=2, required=False, allow_null=True)
    reason = serializers.CharField(required=False, allow_blank=True)
    reserved_stock_authorization = serializers.UUIDField(required=False, allow_null=True)
    gift_list_item = serializers.UUIDField(required=False, allow_null=True)
    # Sconto % sulla riga: null lo rimuove, se assente resta quello attuale.
    discount_percentage = serializers.DecimalField(
        max_digits=5, decimal_places=2, required=False, allow_null=True,
        min_value=Decimal("0.01"), max_value=Decimal("100"),
    )


class TotalOverrideCommandSerializer(serializers.Serializer):
    final_total_amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0)
    reason = serializers.CharField(allow_blank=False)


class PaymentCommandSerializer(serializers.Serializer):
    method = serializers.ChoiceField(choices=[choice for choice in SalePayment.Method.choices if choice[0] in ("CASH", "CARD", "OTHER")]); amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"))
    cash_received_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    transaction_reference = serializers.CharField(required=False, allow_blank=True)


class DraftReasonSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=255, allow_blank=False)


class RegularizeSaleSerializer(DraftReasonSerializer):
    payment_method = serializers.ChoiceField(
        choices=[choice for choice in SalePayment.Method.choices if choice[0] in ("CASH", "CARD", "OTHER")],
        required=False,
        allow_null=True,
    )


class RemoveLineSerializer(DraftReasonSerializer):
    line = serializers.UUIDField()


class RemovePaymentSerializer(DraftReasonSerializer):
    payment = serializers.UUIDField()


class ReleaseGiftItemCommandSerializer(serializers.Serializer):
    variant = serializers.UUIDField()
    quantity = serializers.IntegerField(min_value=1)
    previous_quantity = serializers.IntegerField(min_value=0)
    release_item = serializers.UUIDField(required=False)


class SaleExchangeLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = SaleExchangeLine
        fields = ("id", "direction", "variant", "quantity", "total_value", "list_unit_price",
                  "sku_snapshot", "product_name_snapshot", "color_snapshot", "size_snapshot")


class SaleExchangeSerializer(serializers.ModelSerializer):
    lines = SaleExchangeLineSerializer(many=True, read_only=True)
    sale_number = serializers.CharField(source="sale.number", read_only=True)
    customer_name = serializers.SerializerMethodField()
    voucher_code = serializers.CharField(source="voucher.code", read_only=True, default=None)
    created_by_name = serializers.SerializerMethodField()

    def get_customer_name(self, exchange):
        customer = exchange.sale.customer
        return customer.full_name if customer else ""

    def get_created_by_name(self, exchange):
        user = exchange.created_by
        return (user.get_full_name() or user.email) if user else ""

    class Meta:
        model = SaleExchange
        fields = ("id", "sale", "sale_number", "customer_name", "cash_session", "occurred_at", "returned_value",
                  "new_value", "difference", "outcome", "charged_amount", "payment_method", "voucher",
                  "voucher_code", "voucher_amount", "notes", "created_by_name", "lines")


class ExchangeChoiceSerializer(serializers.Serializer):
    key = serializers.CharField()
    quantity = serializers.IntegerField(min_value=0)


class ExchangeNewItemSerializer(serializers.Serializer):
    variant = serializers.UUIDField()
    quantity = serializers.IntegerField(min_value=0)


class ExchangePreviewSerializer(serializers.Serializer):
    returned = ExchangeChoiceSerializer(many=True)
    new = ExchangeNewItemSerializer(many=True, required=False, default=list)


class ExchangeCommandSerializer(ExchangePreviewSerializer):
    cash_session = serializers.UUIDField()
    charged_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    payment_method = serializers.ChoiceField(choices=SaleExchange.PaymentMethod.choices, required=False, allow_blank=True, default="")
    voucher_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, default="")
