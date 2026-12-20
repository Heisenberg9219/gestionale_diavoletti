import csv

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.db import transaction
from rest_framework.exceptions import ValidationError
from rest_framework import filters, mixins, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from django.db.models import Q
from api.permissions import IsBusinessOperator, IsOwner
from api.viewsets import OwnerWriteReadViewSet
from catalog.models import ProductVariant
from customers.models import Customer
from giftlists.models import GiftListItem, ReservedStockSaleAuthorization
from .models import CashRegister, CashSession, Sale, SaleExchange, SaleLine, SalePayment
from .exchange_services import create_exchange, exchange_holdings, preview_exchange
from .serializers import ExchangeCommandSerializer, ExchangePreviewSerializer, SaleExchangeSerializer
from .serializers import CashRegisterSerializer, CashSessionSerializer, CloseCashSerializer, LineCommandSerializer, OpenCashSerializer, PaymentCommandSerializer, SaleLineSerializer, SalePaymentSerializer, SaleSerializer, TotalOverrideCommandSerializer
from .services import KEEP_DISCOUNT, add_sale_payment, close_cash_session, confirm_sale, get_open_sale_stock_warning, open_cash_session, set_sale_line, set_sale_total_override
from .edit_services import cancel_sale_edit, resume_open_sale, start_sale_edit
from .draft_services import remove_draft_line, remove_draft_payment, cancel_draft_sale, regularize_open_sale
from .serializers import DraftReasonSerializer, RegularizeSaleSerializer, RemoveLineSerializer, RemovePaymentSerializer
from api.factories import serializer_for
from .models import SaleDraftChange
from drf_spectacular.utils import extend_schema


class CashRegisterViewSet(OwnerWriteReadViewSet):
    queryset = CashRegister.objects.select_related("location"); serializer_class = CashRegisterSerializer


class CashSessionViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = CashSession.objects.select_related("cash_register", "opened_by", "closed_by"); serializer_class = CashSessionSerializer; permission_classes = (IsBusinessOperator,)
    @action(detail=False, methods=("post",))
    def open(self, request):
        data = OpenCashSerializer(data=request.data); data.is_valid(raise_exception=True)
        obj = open_cash_session(cash_register=get_object_or_404(CashRegister, pk=data.validated_data["cash_register"]), opened_by=request.user, opening_cash_amount=data.validated_data["opening_cash_amount"], notes=data.validated_data.get("notes", ""))
        return Response(self.get_serializer(obj).data, status=201)
    @action(detail=True, methods=("post",))
    def close(self, request, pk=None):
        data = CloseCashSerializer(data=request.data); data.is_valid(raise_exception=True)
        return Response(self.get_serializer(close_cash_session(cash_session=self.get_object(), counted_cash_amount=data.validated_data["counted_cash_amount"], closed_by=request.user)).data)


class SaleViewSet(viewsets.ModelViewSet):
    queryset = Sale.objects.select_related("cash_session__cash_register", "customer", "location").prefetch_related("lines__variant__product__brand", "payments", "exchanges", "item_exchanges__lines", "item_exchanges__voucher", "item_exchanges__created_by", "customer_returns")
    serializer_class = SaleSerializer; permission_classes = (IsBusinessOperator,)
    filter_backends = (filters.SearchFilter, filters.OrderingFilter)
    search_fields = (
        "number", "customer__customer_code", "customer__first_name", "customer__last_name",
        "customer__children__first_name",
        "lines__variant__sku", "lines__variant__barcodes__code",
        "lines__variant__product__name", "lines__variant__product__brand__name",
    )
    ordering_fields = ("opened_at", "confirmed_at", "final_total_amount")
    # Permesso richiesto al commesso per ogni operazione della vendita.
    permission_actions = {
        "create": "can_create", "set_line": "can_create", "add_with_gift_check": "can_create",
        "set_customer": "can_create", "set_total": "can_create", "add_payment": "can_create",
        "remove_line": "can_delete", "remove_payment": "can_delete", "cancel": "can_delete",
        "resume": "can_create", "start_edit": "can_create", "cancel_edit": "can_delete",
        "exchange": "can_create", "exchange_preview": "can_create",
        "confirm": "can_update", "update": "can_update", "partial_update": "can_update",
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        filters_by_parameter = {
            "status": "status",
            "customer": "customer_id",
            "channel": "channel",
            "location": "location_id",
            "cash_register": "cash_session__cash_register_id",
            "cash_session": "cash_session_id",
            "brand": "lines__variant__product__brand_id",
            "category": "lines__variant__product__category_id",
            "season": "lines__variant__product__season_id",
            "payment_method": "payments__method",
        }
        for parameter, field in filters_by_parameter.items():
            if value := self.request.query_params.get(parameter):
                queryset = queryset.filter(**{field: value})
        # Le vendite non confermate non hanno data di conferma: per loro conta
        # il giorno in cui sono state aperte, così restano visibili nel periodo.
        if value := self.request.query_params.get("date_from"):
            queryset = queryset.filter(Q(confirmed_at__date__gte=value) | Q(confirmed_at__isnull=True, opened_at__date__gte=value))
        if value := self.request.query_params.get("date_to"):
            queryset = queryset.filter(Q(confirmed_at__date__lte=value) | Q(confirmed_at__isnull=True, opened_at__date__lte=value))
        return queryset.distinct()

    @action(detail=False, methods=("get",), url_path="export-csv")
    def export_csv(self, request):
        """Download the same sales history currently selected by query parameters."""
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = 'attachment; filename="vendite.csv"'
        response.write("\ufeff")
        csv_writer = csv.writer(response, delimiter=";")
        csv_writer.writerow((
            "Numero", "Data", "Stato", "Canale", "Sede", "Cassa", "Cliente",
            "Articolo", "Marca", "SKU", "Quantita", "Prezzo unitario", "Totale riga",
            "Totale scontrino", "Pagamenti",
        ))
        sales = self.filter_queryset(self.get_queryset())
        for sale in sales:
            common = (
                sale.number, (sale.confirmed_at or sale.opened_at).strftime("%d/%m/%Y %H:%M"),
                "Modificata" if any(item.status == Sale.Status.CONFIRMED for item in sale.exchanges.all()) else sale.get_status_display(),
                sale.get_channel_display(), sale.location.name,
                sale.cash_session.cash_register.name if sale.cash_session_id else "",
                sale.customer.full_name if sale.customer else "Vendita banco",
            )
            payment_methods = ", ".join(payment.get_method_display() for payment in sale.payments.all())
            lines = list(sale.lines.all())
            if not lines:
                csv_writer.writerow((*common, "", "", "", "", "", sale.final_total_amount, payment_methods))
                continue
            for line in lines:
                product = line.variant.product
                csv_writer.writerow((
                    *common, line.product_name_snapshot, product.brand.name if product.brand_id else "",
                    line.sku_snapshot, line.quantity, line.final_unit_price, line.net_amount,
                    sale.final_total_amount, payment_methods,
                ))
        return response
    def perform_create(self, serializer): serializer.save(opened_by=self.request.user)
    @action(detail=True, methods=("post",), url_path="set-customer")
    @transaction.atomic
    def set_customer(self, request, pk=None):
        sale = Sale.objects.select_for_update().get(pk=self.get_object().pk)
        if sale.status != Sale.Status.OPEN or sale.payments.exists():
            raise ValidationError("Il cliente può essere modificato solo prima del pagamento.")
        customer_id = request.data.get("customer")
        sale.customer = get_object_or_404(Customer, pk=customer_id) if customer_id else None
        sale.save(update_fields=("customer", "updated_at"))
        return Response(self.get_serializer(sale).data)
    @extend_schema(request=RemoveLineSerializer)
    @action(detail=True, methods=("post",), url_path="remove-line")
    def remove_line(self, request, pk=None):
        data = RemoveLineSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        sale = self.get_object()
        line = get_object_or_404(SaleLine, pk=data.validated_data["line"], sale=sale)
        remove_draft_line(sale=sale, line=line, removed_by=request.user, reason=data.validated_data["reason"])
        return Response(self.get_serializer(self.get_object()).data)

    @extend_schema(request=RemovePaymentSerializer)
    @action(detail=True, methods=("post",), url_path="remove-payment")
    def remove_payment(self, request, pk=None):
        data = RemovePaymentSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        sale = self.get_object()
        payment = get_object_or_404(SalePayment, pk=data.validated_data["payment"], sale=sale)
        remove_draft_payment(sale=sale, payment=payment, removed_by=request.user, reason=data.validated_data["reason"])
        return Response(self.get_serializer(self.get_object()).data)

    @extend_schema(request=DraftReasonSerializer)
    @action(detail=True, methods=("post",))
    def cancel(self, request, pk=None):
        data = DraftReasonSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        sale = cancel_draft_sale(sale=self.get_object(), cancelled_by=request.user, reason=data.validated_data["reason"])
        return Response(self.get_serializer(sale).data)

    @action(detail=True, methods=("get",), url_path="exchange-items")
    def exchange_items(self, request, pk=None):
        """Capi che la cliente ha ancora di questa vendita, con il valore pagato."""
        return Response([
            {
                "key": item["key"],
                "variant": str(item["variant"].pk),
                "quantity": item["quantity"],
                "value": str(item["value"]),
                "since": item["since"],
                **item["labels"],
            }
            for item in exchange_holdings(self.get_object())
        ])

    @extend_schema(request=ExchangePreviewSerializer)
    @action(detail=True, methods=("post",), url_path="exchange-preview")
    def exchange_preview(self, request, pk=None):
        data = ExchangePreviewSerializer(data=request.data); data.is_valid(raise_exception=True)
        return Response(preview_exchange(sale=self.get_object(), returned=data.validated_data["returned"], new=data.validated_data["new"]))

    @extend_schema(request=ExchangeCommandSerializer, responses=SaleExchangeSerializer)
    @action(detail=True, methods=("post",))
    def exchange(self, request, pk=None):
        """Cambio sulla vendita: capi riportati, capi nuovi e come si chiude la differenza."""
        data = ExchangeCommandSerializer(data=request.data); data.is_valid(raise_exception=True); values = data.validated_data
        exchange = create_exchange(
            sale=self.get_object(),
            cash_session=get_object_or_404(CashSession, pk=values["cash_session"]),
            returned=values["returned"],
            new=values["new"],
            created_by=request.user,
            charged_amount=values.get("charged_amount"),
            payment_method=values.get("payment_method", ""),
            voucher_amount=values.get("voucher_amount"),
            notes=values.get("notes", ""),
        )
        return Response(SaleExchangeSerializer(exchange).data, status=201)

    def _cash_session_from_request(self, request):
        session_id = request.data.get("cash_session")
        if not session_id:
            raise ValidationError({"cash_session": "Indica la cassa aperta."})
        return get_object_or_404(CashSession, pk=session_id)

    @extend_schema(request=None)
    @action(detail=True, methods=("post",))
    def resume(self, request, pk=None):
        """Riprende una vendita aperta nella cassa di oggi."""
        sale = resume_open_sale(sale=self.get_object(), cash_session=self._cash_session_from_request(request), resumed_by=request.user)
        return Response(self.get_serializer(sale).data)

    @extend_schema(request=None)
    @action(detail=True, methods=("post",), url_path="start-edit")
    def start_edit(self, request, pk=None):
        """Modifica una vendita conclusa: apre una nuova vendita con gli stessi articoli e il credito del reso."""
        sale = start_sale_edit(original_sale=self.get_object(), cash_session=self._cash_session_from_request(request), started_by=request.user)
        return Response(self.get_serializer(sale).data)

    @extend_schema(request=None)
    @action(detail=True, methods=("post",), url_path="cancel-edit")
    def cancel_edit(self, request, pk=None):
        """Annulla una modifica non conclusa: la vendita originale torna com'era."""
        return Response(self.get_serializer(cancel_sale_edit(sale=self.get_object(), cancelled_by=request.user)).data)

    @extend_schema(request=RegularizeSaleSerializer)
    @action(detail=True, methods=("post",), permission_classes=(IsOwner,))
    def regularize(self, request, pk=None):
        """Conclude una vendita rimasta aperta nel giorno e nella cassa in cui è stata fatta."""
        data = RegularizeSaleSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        sale = regularize_open_sale(
            sale=self.get_object(),
            confirmed_by=request.user,
            reason=data.validated_data["reason"],
            payment_method=data.validated_data.get("payment_method"),
        )
        return Response(self.get_serializer(sale).data)

    @extend_schema(responses=serializer_for(SaleDraftChange, fully_read_only=True)(many=True))
    @action(detail=True, methods=("get",), url_path="draft-changes")
    def draft_changes(self, request, pk=None):
        return Response(serializer_for(SaleDraftChange, fully_read_only=True)(self.get_object().draft_changes.all(), many=True).data)
    @transaction.atomic
    def perform_update(self, serializer):
        sale = Sale.objects.select_for_update().get(pk=serializer.instance.pk)
        if sale.status != Sale.Status.OPEN or sale.lines.exists() or sale.payments.exists():
            raise ValidationError("Usare le azioni operative: questa vendita contiene gia' righe o pagamenti oppure e' chiusa.")
        serializer.save()
    def destroy(self, request, *args, **kwargs): return Response({"detail": "Annullare la vendita invece di eliminarla."}, status=405)
    @action(detail=True, methods=("post",), url_path="set-line")
    def set_line(self, request, pk=None):
        data = LineCommandSerializer(data=request.data); data.is_valid(raise_exception=True); values = data.validated_data
        authorization = values.get("reserved_stock_authorization")
        gift_list_item = values.get("gift_list_item")
        line = set_sale_line(sale=self.get_object(), variant=get_object_or_404(ProductVariant, pk=values["variant"]), quantity=values["quantity"], manual_unit_price=values.get("manual_unit_price"), manual_override_reason=values.get("reason", ""), manual_override_by=request.user, reserved_stock_authorization=get_object_or_404(ReservedStockSaleAuthorization, pk=authorization) if authorization else None, gift_list_item=get_object_or_404(GiftListItem, pk=gift_list_item) if gift_list_item else None, discount_percentage=values["discount_percentage"] if "discount_percentage" in values else KEEP_DISCOUNT)
        return Response(SaleLineSerializer(line, context={"request": request}).data)
    @action(detail=True, methods=("post",), url_path="add-with-gift-check")
    @transaction.atomic
    def add_with_gift_check(self, request, pk=None):
        from .serializers import ReleaseGiftItemCommandSerializer
        from giftlists.services import get_reserved_stock_warning
        from giftlists.models import GiftList
        from django.db.models import F
        data = ReleaseGiftItemCommandSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        values = data.validated_data
        sale = Sale.objects.select_for_update().get(pk=self.get_object().pk)
        variant = get_object_or_404(ProductVariant, pk=values["variant"])
        existing = sale.lines.filter(variant=variant).first()
        previous = existing.quantity if existing else 0
        if previous != values["previous_quantity"]:
            raise ValidationError("Il carrello è cambiato. Ricarica la vendita e riprova.")
        if sale.status != Sale.Status.OPEN or sale.payments.exists():
            raise ValidationError("La vendita non può essere modificata dopo il pagamento.")
        quantity = values["quantity"]
        increment = quantity - previous
        if increment <= 0:
            raise ValidationError("La quantità da aggiungere deve essere positiva.")
        if existing and existing.gift_list_item_id:
            raise ValidationError("Questo articolo è già collegato a una lista nel carrello. Gestiscilo dalla lista regalo.")
        items = list(GiftListItem.objects.select_for_update(of=("self",)).filter(
            variant=variant, gift_list__location=sale.location,
            gift_list__status=GiftList.Status.OPEN,
            reserved_quantity__gt=F("purchased_quantity"),
        ).select_related("gift_list").order_by("pk"))
        release_id = values.get("release_item")
        if items and not release_id:
            return Response({"confirmation_required": True, "lists": [
                {"item": str(item.pk), "title": item.gift_list.title,
                 "beneficiary": f"{item.gift_list.beneficiary_first_name} {item.gift_list.beneficiary_last_name}",
                 "code": item.gift_list.code, "quantity": item.remaining_reserved_quantity}
                for item in items
            ]})
        if release_id:
            item = next((item for item in items if item.pk == release_id), None)
            if item is None or item.remaining_reserved_quantity < increment:
                raise ValidationError("La disponibilità della lista è cambiata. Cerca nuovamente l'articolo.")
            warning = get_reserved_stock_warning(sale=sale, variant=variant, quantity=quantity)
            ReservedStockSaleAuthorization.objects.create(
                sale=sale, variant=variant, requested_sale_quantity=quantity,
                stock_quantity_snapshot=warning["stock_quantity"],
                reserved_quantity_snapshot=warning["reserved_quantity"],
                affected_list_codes=[item.gift_list.code],
                reason=f"Rimozione di {increment} pezzi dalla lista per vendita al banco",
                authorized_by=request.user,
            )
            item.reserved_quantity -= increment
            item.requested_quantity = max(item.purchased_quantity, item.requested_quantity - increment, 1)
            item.save(update_fields=("reserved_quantity", "requested_quantity", "updated_at"))
            if not item.reserved_quantity and not item.purchased_quantity and not item.sale_lines.exists():
                item.delete()
        line = set_sale_line(sale=sale, variant=variant, quantity=quantity, manual_override_by=request.user)
        return Response({"confirmation_required": False, "line": SaleLineSerializer(line, context={"request": request}).data})

    @action(detail=True, methods=("post",), url_path="set-total")
    def set_total(self, request, pk=None):
        data = TotalOverrideCommandSerializer(data=request.data); data.is_valid(raise_exception=True)
        sale = set_sale_total_override(sale=self.get_object(), final_total_amount=data.validated_data["final_total_amount"], manual_override_reason=data.validated_data["reason"], manual_override_by=request.user)
        return Response(self.get_serializer(sale).data)
    @action(detail=True, methods=("post",), url_path="add-payment")
    def add_payment(self, request, pk=None):
        data = PaymentCommandSerializer(data=request.data); data.is_valid(raise_exception=True); values = data.validated_data
        obj = add_sale_payment(sale=self.get_object(), method=values["method"], amount=values["amount"], cash_received_amount=values.get("cash_received_amount"), transaction_reference=values.get("transaction_reference", ""), created_by=request.user)
        return Response(SalePaymentSerializer(obj).data, status=201)
    @action(detail=True, methods=("post",))
    def confirm(self, request, pk=None): return Response(self.get_serializer(confirm_sale(sale=self.get_object(), confirmed_by=request.user)).data)
    @action(detail=True, methods=("get",), url_path="stock-warning")
    def stock_warning(self, request, pk=None):
        variant = get_object_or_404(ProductVariant, pk=request.query_params.get("variant"))
        return Response(get_open_sale_stock_warning(variant=variant, location=self.get_object().location))


class SaleLineViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = SaleLine.objects.select_related("sale", "variant"); serializer_class = SaleLineSerializer; permission_classes = (IsBusinessOperator,)
    @action(detail=True, methods=("get",), url_path="returnable-quantity")
    def returnable_quantity(self, request, pk=None):
        from returns.services import get_returnable_quantity
        line = self.get_object()
        return Response({"line": str(line.pk), "quantity": get_returnable_quantity(original_sale_line=line) if line.sale.status == Sale.Status.CONFIRMED else 0})


class SalePaymentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = SalePayment.objects.select_related("sale", "created_by"); serializer_class = SalePaymentSerializer; permission_classes = (IsBusinessOperator,)


class SaleExchangeViewSet(viewsets.ReadOnlyModelViewSet):
    """Cambi fatti, per storico e cassa (filtri: cash_session, sale, date_from, date_to)."""

    queryset = SaleExchange.objects.select_related("sale__customer", "voucher", "created_by").prefetch_related("lines")
    serializer_class = SaleExchangeSerializer
    permission_classes = (IsBusinessOperator,)

    def get_queryset(self):
        queryset = super().get_queryset()
        params = self.request.query_params
        if value := params.get("cash_session"):
            queryset = queryset.filter(cash_session_id=value)
        if value := params.get("sale"):
            queryset = queryset.filter(sale_id=value)
        if value := params.get("date_from"):
            queryset = queryset.filter(occurred_at__date__gte=value)
        if value := params.get("date_to"):
            queryset = queryset.filter(occurred_at__date__lte=value)
        return queryset
