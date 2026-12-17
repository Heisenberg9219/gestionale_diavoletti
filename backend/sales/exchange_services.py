"""Cambio sulla vendita originale.

La cliente riporta uno o più capi di una vendita già conclusa e ne prende
altri. La vendita originale resta nel suo giorno con il suo importo; il cambio
registra soltanto:
- il magazzino: i capi riportati rientrano, quelli nuovi escono;
- la differenza, nel giorno e nella cassa del cambio:
  * nuovo più caro: si incassa la differenza o l'importo scelto (anche 0, alla pari);
  * nuovo più economico: non si ridanno soldi, si emette un buono dell'importo
    scelto (proposto pari alla differenza).
"""

from decimal import Decimal, ROUND_HALF_UP

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from inventory.models import StockMovement
from inventory.services import post_stock_movement
from pricing.models import VariantSalePrice

from .models import CashSession, Sale, SaleExchange, SaleExchangeLine, SaleLine
from .services import consume_stock_for_sale

ZERO = Decimal("0.00")


def _money(value):
    return Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _labels(variant):
    return {
        "sku_snapshot": variant.sku,
        "product_name_snapshot": variant.product.name,
        "color_snapshot": variant.color.name if variant.color_id else "",
        "size_snapshot": variant.size.label if variant.size_id else "",
    }


def current_list_price(variant):
    now = timezone.now()
    price = (
        VariantSalePrice.objects.filter(variant=variant, valid_from__lte=now)
        .filter(Q(valid_until__isnull=True) | Q(valid_until__gt=now))
        .order_by("-valid_from")
        .first()
    )
    if price is None:
        raise ValidationError(f"{variant.sku} non ha un prezzo di vendita attivo.")
    return price.amount


def exchange_holdings(sale):
    """Capi di questa vendita che la cliente ha ancora, con quanto valgono.

    Valgono quanto è stato pagato: per i capi della vendita il prezzo pagato
    (al netto di sconti), per quelli presi in un cambio il valore che hanno
    avuto nel cambio (prezzo pagato prima + differenza incassata).
    """
    from returns.models import CustomerReturn, CustomerReturnLine

    holdings = []
    for line in sale.lines.select_related("variant").order_by("created_at", "id"):
        returned = CustomerReturnLine.objects.filter(
            original_sale_line=line, customer_return__status=CustomerReturn.Status.CONFIRMED
        ).aggregate(quantity=Sum("quantity"), amount=Sum("total_refund_amount"))
        exchanged = line.exchange_returns.aggregate(quantity=Sum("quantity"), amount=Sum("total_value"))
        quantity = line.quantity - (returned["quantity"] or 0) - (exchanged["quantity"] or 0)
        if quantity <= 0:
            continue
        value = _money(line.net_amount - (returned["amount"] or ZERO) - (exchanged["amount"] or ZERO))
        holdings.append({
            "key": f"line:{line.pk}",
            "variant": line.variant,
            "quantity": quantity,
            "value": max(value, ZERO),
            "unit_cost": line.unit_cost_snapshot,
            "original_sale_line": line,
            "source_line": None,
            "labels": {
                "sku_snapshot": line.sku_snapshot,
                "product_name_snapshot": line.product_name_snapshot,
                "color_snapshot": line.color_snapshot,
                "size_snapshot": line.size_snapshot,
            },
            "since": sale.confirmed_at,
        })
    new_lines = SaleExchangeLine.objects.filter(
        exchange__sale=sale, direction=SaleExchangeLine.Direction.NEW
    ).select_related("variant", "exchange")
    for line in new_lines:
        taken = line.returned_by.aggregate(quantity=Sum("quantity"), amount=Sum("total_value"))
        quantity = line.quantity - (taken["quantity"] or 0)
        if quantity <= 0:
            continue
        holdings.append({
            "key": f"exchange:{line.pk}",
            "variant": line.variant,
            "quantity": quantity,
            "value": max(_money(line.total_value - (taken["amount"] or ZERO)), ZERO),
            "unit_cost": line.unit_cost,
            "original_sale_line": None,
            "source_line": line,
            "labels": {
                "sku_snapshot": line.sku_snapshot,
                "product_name_snapshot": line.product_name_snapshot,
                "color_snapshot": line.color_snapshot,
                "size_snapshot": line.size_snapshot,
            },
            "since": line.exchange.occurred_at,
        })
    return holdings


def _resolve(sale, returned, new):
    """Controlla le scelte e calcola i valori, senza salvare niente."""
    from catalog.models import ProductVariant

    if sale.status != Sale.Status.CONFIRMED:
        raise ValidationError("Il cambio si fa solo su una vendita conclusa.")
    holdings = {item["key"]: item for item in exchange_holdings(sale)}
    if not holdings:
        raise ValidationError("Di questa vendita la cliente non ha più capi da cambiare.")

    returned_items = []
    for choice in returned or []:
        item = holdings.get(str(choice.get("key")))
        quantity = int(choice.get("quantity") or 0)
        if item is None:
            raise ValidationError("Uno dei capi riportati non appartiene più a questa vendita.")
        if quantity <= 0:
            continue
        if quantity > item["quantity"]:
            raise ValidationError(
                f"{item['labels']['sku_snapshot']}: la cliente ne ha {item['quantity']}, non {quantity}."
            )
        value = item["value"] if quantity == item["quantity"] else _money(item["value"] * quantity / item["quantity"])
        returned_items.append({**item, "quantity": quantity, "value": value})
    if not returned_items:
        raise ValidationError("Scegli almeno un capo che la cliente riporta.")

    new_items = []
    merged = {}
    for choice in new or []:
        quantity = int(choice.get("quantity") or 0)
        if quantity <= 0:
            continue
        merged[str(choice.get("variant"))] = merged.get(str(choice.get("variant")), 0) + quantity
    for variant_id, quantity in merged.items():
        variant = ProductVariant.objects.select_related("product", "size", "color").filter(pk=variant_id).first()
        if variant is None:
            raise ValidationError("Uno dei capi nuovi non esiste.")
        unit_price = current_list_price(variant)
        new_items.append({
            "variant": variant,
            "quantity": quantity,
            "unit_price": unit_price,
            "list_total": _money(unit_price * quantity),
        })

    returned_value = _money(sum((item["value"] for item in returned_items), ZERO))
    new_value = _money(sum((item["list_total"] for item in new_items), ZERO))
    return returned_items, new_items, returned_value, new_value, _money(new_value - returned_value)


def preview_exchange(*, sale, returned, new):
    returned_items, new_items, returned_value, new_value, difference = _resolve(sale, returned, new)
    return {
        "returned_value": str(returned_value),
        "new_value": str(new_value),
        "difference": str(difference),
        "new_items": [
            {"variant": str(item["variant"].pk), "quantity": item["quantity"], "unit_price": str(item["unit_price"]),
             "list_total": str(item["list_total"])}
            for item in new_items
        ],
    }


@transaction.atomic
def create_exchange(*, sale, cash_session, returned, new, created_by,
                    charged_amount=None, payment_method="", voucher_amount=None, notes=""):
    from vouchers.models import Voucher
    from vouchers.services import issue_voucher

    sale = Sale.objects.select_for_update(of=("self",)).select_related("customer").get(pk=sale.pk)
    session = CashSession.objects.select_for_update(of=("self",)).select_related("cash_register").get(pk=cash_session.pk)
    if session.status != CashSession.Status.OPEN:
        raise ValidationError("Apri prima la cassa: la differenza del cambio entra nella cassa di oggi.")
    # Blocca le righe da cui si calcola cosa la cliente ha ancora.
    list(SaleLine.objects.select_for_update().filter(sale=sale).values_list("pk", flat=True))

    returned_items, new_items, returned_value, new_value, difference = _resolve(sale, returned, new)

    charged = ZERO
    voucher_value = ZERO
    if difference >= 0:
        if voucher_amount not in (None, "") and _money(voucher_amount) > 0:
            raise ValidationError("Il nuovo costa di più: non si emette un buono.")
        charged = difference if charged_amount in (None, "") else _money(charged_amount)
        if charged < 0:
            raise ValidationError("L'importo da incassare non può essere negativo.")
        if charged > 0 and payment_method not in SaleExchange.PaymentMethod.values:
            raise ValidationError("Scegli se la differenza è pagata in contanti o con carta.")
        outcome = SaleExchange.Outcome.CHARGE if charged > 0 else SaleExchange.Outcome.EVEN
        new_total_value = returned_value + charged
    else:
        if charged_amount not in (None, "") and _money(charged_amount) > 0:
            raise ValidationError("Il nuovo costa meno: non si incassa niente, la differenza va su un buono.")
        voucher_value = -difference if voucher_amount in (None, "") else _money(voucher_amount)
        if voucher_value < 0:
            raise ValidationError("L'importo del buono non può essere negativo.")
        if voucher_value > returned_value:
            raise ValidationError(f"Il buono non può superare il valore dei capi riportati ({returned_value} €).")
        outcome = SaleExchange.Outcome.VOUCHER if voucher_value > 0 else SaleExchange.Outcome.EVEN
        new_total_value = returned_value - voucher_value
        payment_method = ""
    if not new_items:
        new_total_value = ZERO

    now = timezone.now()
    location = session.cash_register.location
    exchange = SaleExchange.objects.create(
        sale=sale,
        cash_session=session,
        location=location,
        occurred_at=now,
        returned_value=returned_value,
        new_value=new_value,
        difference=difference,
        outcome=outcome,
        charged_amount=charged,
        payment_method=payment_method if charged > 0 else "",
        voucher_amount=voucher_value,
        notes=notes.strip(),
        created_by=created_by,
    )

    reference = sale.number
    returned_cost = ZERO
    for item in returned_items:
        unit_cost = item["unit_cost"] or Decimal("0.0000")
        post_stock_movement(
            variant=item["variant"],
            location=location,
            movement_type=StockMovement.Type.CUSTOMER_RETURN,
            quantity_delta=item["quantity"],
            unit_cost=unit_cost,
            occurred_at=now,
            source_type="sales.SaleExchange",
            source_id=exchange.id,
            reference_number=reference,
            notes="Cambio: capo riportato",
            created_by=created_by,
        )
        returned_cost += _money(unit_cost * item["quantity"])
        SaleExchangeLine.objects.create(
            exchange=exchange,
            direction=SaleExchangeLine.Direction.RETURNED,
            variant=item["variant"],
            quantity=item["quantity"],
            total_value=item["value"],
            unit_cost=unit_cost,
            original_sale_line=item["original_sale_line"],
            source_line=item["source_line"],
            **item["labels"],
        )

    # Il valore dei capi nuovi (quanto la cliente li ha pagati in tutto) si
    # divide in proporzione al prezzo di listino.
    new_cost = ZERO
    list_sum = sum((item["list_total"] for item in new_items), ZERO)
    allocated = ZERO
    for position, item in enumerate(new_items):
        if position == len(new_items) - 1:
            value = _money(new_total_value - allocated)
        elif list_sum > 0:
            value = _money(new_total_value * item["list_total"] / list_sum)
        else:
            value = _money(new_total_value / len(new_items))
        allocated += value
        movement = consume_stock_for_sale(
            variant=item["variant"],
            location=location,
            quantity=item["quantity"],
            label=item["variant"].sku,
            occurred_at=now,
            source_type="sales.SaleExchange",
            source_id=exchange.id,
            reference_number=reference,
            created_by=created_by,
        )
        new_cost += _money(movement.unit_cost * item["quantity"])
        SaleExchangeLine.objects.create(
            exchange=exchange,
            direction=SaleExchangeLine.Direction.NEW,
            variant=item["variant"],
            quantity=item["quantity"],
            total_value=max(value, ZERO),
            list_unit_price=item["unit_price"],
            unit_cost=movement.unit_cost,
            **_labels(item["variant"]),
        )

    if voucher_value > 0:
        customer = sale.customer
        exchange.voucher = issue_voucher(
            voucher_type=Voucher.Type.RETURN_CREDIT,
            initial_amount=voucher_value,
            issued_by=created_by,
            issued_at=now,
            holder_first_name=customer.first_name if customer else "",
            holder_last_name=customer.last_name if customer else "",
            customer=customer,
            source_type="sales.SaleExchange",
            source_id=exchange.id,
            notes=f"Buono dal cambio sulla vendita {sale.number}",
        )

    exchange.returned_cost = returned_cost
    exchange.new_cost = new_cost
    exchange.save(update_fields=("voucher", "returned_cost", "new_cost", "updated_at"))
    return exchange


def exchanges_in_period(date_from, date_to, location_ids=None):
    queryset = SaleExchange.objects.filter(occurred_at__date__range=(date_from, date_to))
    if location_ids:
        queryset = queryset.filter(location_id__in=location_ids)
    return queryset


def exchange_totals(queryset):
    """Incassato dai cambi, buoni emessi, effetto sul margine e sui pezzi."""
    totals = queryset.aggregate(
        charged=Sum("charged_amount"), vouchers=Sum("voucher_amount"),
        returned_cost=Sum("returned_cost"), new_cost=Sum("new_cost"),
    )
    lines = SaleExchangeLine.objects.filter(exchange__in=queryset)
    new_units = lines.filter(direction=SaleExchangeLine.Direction.NEW).aggregate(total=Sum("quantity"))["total"] or 0
    returned_units = lines.filter(direction=SaleExchangeLine.Direction.RETURNED).aggregate(total=Sum("quantity"))["total"] or 0
    charged = totals["charged"] or ZERO
    return {
        "charged": charged,
        "vouchers": totals["vouchers"] or ZERO,
        "margin": charged - ((totals["new_cost"] or ZERO) - (totals["returned_cost"] or ZERO)),
        "units": new_units - returned_units,
    }
