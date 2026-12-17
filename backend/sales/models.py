from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

from core.models import UUIDTimeStampedModel


class SaleDraftChange(UUIDTimeStampedModel):
    sale = models.ForeignKey("Sale", on_delete=models.PROTECT, related_name="draft_changes")
    operation = models.CharField(max_length=32, choices=[("REMOVE_LINE", "Rimozione riga"), ("REMOVE_PAYMENT", "Rimozione pagamento"), ("CANCEL", "Annullamento"), ("REGULARIZE", "Conclusione vendita rimasta aperta"), ("RESUME", "Ripresa vendita aperta"), ("EDIT_CANCEL", "Annullamento modifica vendita")])
    reason = models.CharField(max_length=255)
    snapshot = models.JSONField(default=dict)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)

    class Meta:
        ordering = ("created_at", "pk")


class CashRegister(UUIDTimeStampedModel):
    code = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=120)
    location = models.ForeignKey(
        "core.Location",
        on_delete=models.PROTECT,
        related_name="cash_registers",
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ("name",)

    def __str__(self):
        return f"{self.code} - {self.name}"


class CashSession(UUIDTimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "OPEN", "Aperta"
        CLOSED = "CLOSED", "Chiusa"

    cash_register = models.ForeignKey(
        CashRegister,
        on_delete=models.PROTECT,
        related_name="sessions",
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.OPEN,
    )
    opened_at = models.DateTimeField(default=timezone.now)
    opened_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="opened_cash_sessions",
    )
    opening_cash_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="closed_cash_sessions",
    )
    expected_cash_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    counted_cash_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    cash_difference = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ("-opened_at",)
        constraints = [
            models.UniqueConstraint(
                fields=("cash_register",),
                condition=Q(status="OPEN"),
                name="sales_one_open_session_per_register",
            ),
            models.CheckConstraint(
                condition=Q(opening_cash_amount__gte=0),
                name="sales_opening_cash_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(expected_cash_amount__isnull=True)
                    | Q(expected_cash_amount__gte=0)
                ),
                name="sales_expected_cash_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(counted_cash_amount__isnull=True)
                    | Q(counted_cash_amount__gte=0)
                ),
                name="sales_counted_cash_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(closed_at__isnull=True)
                    | Q(closed_at__gte=F("opened_at"))
                ),
                name="sales_cash_session_dates_valid",
            ),
        ]

    def __str__(self):
        return f"{self.cash_register.code} - {self.opened_at}"

class SaleNumberSequence(UUIDTimeStampedModel):
    year = models.PositiveSmallIntegerField(unique=True)
    last_number = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ("-year",)

    def __str__(self):
        return f"{self.year}: {self.last_number}"
    
def exclude_superseded(queryset):
    """Toglie dai conteggi le vendite sostituite da una modifica conclusa.

    La vendita originale resta nello storico ("Modificata"), ma i suoi articoli
    sono stati resi e riportati nella vendita nuova: contarle entrambe
    raddoppierebbe incassi e pezzi venduti.
    """
    return queryset.exclude(exchanges__status=Sale.Status.CONFIRMED)


class Sale(UUIDTimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "OPEN", "Aperta"
        CONFIRMED = "CONFIRMED", "Confermata"
        CANCELLED = "CANCELLED", "Annullata"

    class Channel(models.TextChoices):
        POS = "POS", "Negozio"
        SHOPIFY = "SHOPIFY", "Shopify"

    number = models.CharField(max_length=32, blank=True)
    channel = models.CharField(
        max_length=16,
        choices=Channel.choices,
        default=Channel.POS,
    )
    cash_session = models.ForeignKey(
        CashSession,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="sales",
    )
    customer = models.ForeignKey(
        "customers.Customer",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="sales",
    )
    location = models.ForeignKey(
        "core.Location",
        on_delete=models.PROTECT,
        related_name="sales",
    )
    # Vendita nata dalla modifica di una vendita conclusa: gli articoli della
    # vendita originale sono stati resi (con buono) e riportati qui.
    exchanged_from = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="exchanges",
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.OPEN,
    )
    opened_at = models.DateTimeField(default=timezone.now)
    opened_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="opened_sales",
    )
    confirmed_at = models.DateTimeField(null=True, blank=True)
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="confirmed_sales",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_sales",
    )
    subtotal_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    discount_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    calculated_total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    manual_total_override_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    manual_total_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    final_total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    total_cost_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    manual_override_reason = models.CharField(
        max_length=255,
        blank=True,
    )
    manual_override_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="manually_overridden_sales",
    )
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ("-opened_at",)
        indexes = [
            models.Index(
                fields=("status", "confirmed_at"),
                name="sales_status_confirmed_idx",
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=("number",),
                condition=~Q(number=""),
                name="sales_number_unique_when_present",
            ),
            models.CheckConstraint(
                condition=(
                    Q(subtotal_amount__gte=0)
                    & Q(discount_amount__gte=0)
                    & Q(tax_amount__gte=0)
                    & Q(calculated_total_amount__gte=0)
                    & Q(final_total_amount__gte=0)
                    & Q(total_cost_amount__gte=0)
                ),
                name="sales_totals_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(manual_total_override_amount__isnull=True)
                    | Q(manual_total_override_amount__gte=0)
                ),
                name="sales_manual_total_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    ~Q(status="CONFIRMED")
                    | ~Q(number="")
                ),
                name="sales_confirmed_number_required",
            ),
        ]

    def __str__(self):
        return self.number or f"Vendita aperta {self.id}"

class SaleLine(UUIDTimeStampedModel):
    class PricingMode(models.TextChoices):
        STANDARD = "STANDARD", "Prezzo normale"
        SALE = "SALE", "Saldo"
        PROMOTION = "PROMOTION", "Promozione"

    sale = models.ForeignKey(
        Sale,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    variant = models.ForeignKey(
        "catalog.ProductVariant",
        on_delete=models.PROTECT,
        related_name="sale_lines",
    )
    gift_list_item = models.ForeignKey(
        "giftlists.GiftListItem",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="sale_lines",
    )
    quantity = models.PositiveIntegerField()
    sku_snapshot = models.CharField(max_length=64)
    product_name_snapshot = models.CharField(max_length=160)
    color_snapshot = models.CharField(max_length=120, blank=True)
    size_snapshot = models.CharField(max_length=32, blank=True)
    pricing_mode = models.CharField(
        max_length=16,
        choices=PricingMode.choices,
        default=PricingMode.STANDARD,
    )
    source_sale_price = models.ForeignKey(
        "pricing.VariantSalePrice",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="sale_lines",
    )
    base_unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
    )
    manual_unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
    )
    # Sconto percentuale applicato alla riga (es. 10.00 = -10%).
    # Il prezzo scontato è salvato in manual_unit_price; la percentuale serve
    # a mantenere lo sconto quando cambia la quantità.
    manual_discount_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
    )
    final_unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
    )
    gross_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
    )
    discount_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    net_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
    )
    tax_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=14,
        decimal_places=4,
        default=Decimal("0.0000"),
    )
    total_cost_amount = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    manual_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    total_override_share = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
    )
    manual_override_reason = models.CharField(
        max_length=255,
        blank=True,
    )
    manual_override_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="manually_overridden_sale_lines",
    )

    class Meta:
        ordering = ("created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=("sale", "variant"),
                name="sales_sale_variant_unique",
            ),
            models.CheckConstraint(
                condition=Q(quantity__gt=0),
                name="sales_line_quantity_positive",
            ),
            models.CheckConstraint(
                condition=(
                    Q(base_unit_price__gte=0)
                    & Q(final_unit_price__gte=0)
                    & Q(gross_amount__gte=0)
                    & Q(discount_amount__gte=0)
                    & Q(net_amount__gte=0)
                    & Q(tax_amount__gte=0)
                    & Q(unit_cost_snapshot__gte=0)
                    & Q(total_cost_amount__gte=0)
                ),
                name="sales_line_amounts_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(manual_unit_price__isnull=True)
                    | Q(manual_unit_price__gte=0)
                ),
                name="sales_line_manual_price_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    Q(manual_discount_percentage__isnull=True)
                    | (
                        Q(manual_discount_percentage__gt=0)
                        & Q(manual_discount_percentage__lte=100)
                    )
                ),
                name="sales_line_discount_percentage_valid",
            ),
            models.CheckConstraint(
                condition=(
                    Q(tax_percentage__gte=0)
                    & Q(tax_percentage__lte=100)
                ),
                name="sales_line_tax_percentage_valid",
            ),
        ]

    def __str__(self):
        return (
            f"{self.sale} - {self.sku_snapshot} "
            f"x {self.quantity}"
        )

class SalePayment(UUIDTimeStampedModel):
    class Method(models.TextChoices):
        CASH = "CASH", "Contanti"
        CARD = "CARD", "Carta"
        GIFT_CARD = "GIFT_CARD", "Gift card"
        STORE_CREDIT = "STORE_CREDIT", "Buono reso"
        OTHER = "OTHER", "Altro"

    sale = models.ForeignKey(
        Sale,
        on_delete=models.CASCADE,
        related_name="payments",
    )
    method = models.CharField(
        max_length=24,
        choices=Method.choices,
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
    )
    cash_received_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    cash_change_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    transaction_reference = models.CharField(
        max_length=120,
        blank=True,
    )
    source_type = models.CharField(max_length=64, blank=True)
    source_id = models.UUIDField(null=True, blank=True)
    occurred_at = models.DateTimeField(default=timezone.now)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_sale_payments",
    )

    class Meta:
        ordering = ("occurred_at", "created_at")
        constraints = [
            models.CheckConstraint(
                condition=Q(amount__gt=0),
                name="sales_payment_amount_positive",
            ),
            models.CheckConstraint(
                condition=(
                    Q(
                        method="CASH",
                        cash_received_amount__gte=F("amount"),
                        cash_change_amount=(
                            F("cash_received_amount") - F("amount")
                        ),
                    )
                    | Q(
                        ~Q(method="CASH"),
                        cash_received_amount__isnull=True,
                        cash_change_amount__isnull=True,
                    )
                ),
                name="sales_payment_cash_fields_valid",
            ),
        ]

    def __str__(self):
        return f"{self.sale} - {self.method}: {self.amount}"


class SaleExchange(UUIDTimeStampedModel):
    """Cambio fatto sulla vendita originale.

    La vendita resta nel suo giorno con il suo importo; qui si registra cosa
    la cliente ha riportato, cosa ha preso e come si è chiusa la differenza:
    incassata (anche con un importo scelto), alla pari o con un buono.
    """

    class Outcome(models.TextChoices):
        CHARGE = "CHARGE", "Differenza incassata"
        EVEN = "EVEN", "Alla pari"
        VOUCHER = "VOUCHER", "Buono"

    class PaymentMethod(models.TextChoices):
        CASH = "CASH", "Contanti"
        CARD = "CARD", "Carta"

    sale = models.ForeignKey("Sale", on_delete=models.PROTECT, related_name="item_exchanges")
    cash_session = models.ForeignKey("CashSession", on_delete=models.PROTECT, related_name="item_exchanges")
    location = models.ForeignKey("core.Location", on_delete=models.PROTECT, related_name="sale_exchanges")
    occurred_at = models.DateTimeField(default=timezone.now)
    returned_value = models.DecimalField(max_digits=12, decimal_places=2)
    new_value = models.DecimalField(max_digits=12, decimal_places=2)
    difference = models.DecimalField(max_digits=12, decimal_places=2)
    outcome = models.CharField(max_length=16, choices=Outcome.choices)
    charged_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0.00"))
    payment_method = models.CharField(max_length=8, choices=PaymentMethod.choices, blank=True)
    voucher = models.ForeignKey(
        "vouchers.Voucher", on_delete=models.PROTECT, null=True, blank=True, related_name="sale_exchanges"
    )
    voucher_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0.00"))
    returned_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0.00"))
    new_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0.00"))
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="sale_exchanges"
    )

    class Meta:
        ordering = ("occurred_at", "id")
        constraints = [
            models.CheckConstraint(
                condition=Q(charged_amount__gte=0) & Q(voucher_amount__gte=0) & Q(returned_value__gte=0) & Q(new_value__gte=0),
                name="sales_exchange_amounts_non_negative",
            ),
        ]

    def __str__(self):
        return f"Cambio su {self.sale.number} del {self.occurred_at:%d/%m/%Y}"


class SaleExchangeLine(UUIDTimeStampedModel):
    class Direction(models.TextChoices):
        RETURNED = "RETURNED", "Riportato"
        NEW = "NEW", "Nuovo"

    exchange = models.ForeignKey(SaleExchange, on_delete=models.CASCADE, related_name="lines")
    direction = models.CharField(max_length=8, choices=Direction.choices)
    variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="sale_exchange_lines")
    quantity = models.PositiveIntegerField()
    # Valore della riga: per un capo riportato quanto era stato pagato, per un
    # capo nuovo quanto vale dopo il cambio (serve per un eventuale altro cambio).
    total_value = models.DecimalField(max_digits=12, decimal_places=2)
    list_unit_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    unit_cost = models.DecimalField(max_digits=12, decimal_places=4, default=Decimal("0.0000"))
    original_sale_line = models.ForeignKey(
        "SaleLine", on_delete=models.PROTECT, null=True, blank=True, related_name="exchange_returns"
    )
    source_line = models.ForeignKey(
        "self", on_delete=models.PROTECT, null=True, blank=True, related_name="returned_by"
    )
    sku_snapshot = models.CharField(max_length=64)
    product_name_snapshot = models.CharField(max_length=160)
    color_snapshot = models.CharField(max_length=120, blank=True)
    size_snapshot = models.CharField(max_length=32, blank=True)

    class Meta:
        ordering = ("created_at", "id")
        constraints = [
            models.CheckConstraint(condition=Q(quantity__gt=0) & Q(total_value__gte=0), name="sales_exchange_line_positive"),
        ]
