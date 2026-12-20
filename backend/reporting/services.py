from datetime import timedelta
from decimal import Decimal

from django.core.exceptions import PermissionDenied, ValidationError
from django.db import transaction
from django.db.models import Count, DecimalField, ExpressionWrapper, F, Sum
from django.db.models.functions import TruncDay, TruncMonth, TruncWeek
from django.utils import timezone

from inventory.models import InventoryCountLine, StockBalance, VariantInventoryCost
from promotions.models import SalePromotionAllocation
from returns.models import CustomerReturn
from sales.exchange_services import exchange_totals, exchanges_in_period
from sales.models import Sale, SaleLine, exclude_superseded

from .models import ReportSnapshot, ReportWidget


def modification_returns_excluded(returns):
    """I resi fatti dietro le quinte da "Modifica vendita" non sono resi veri:
    la vendita originale è già esclusa dai conteggi perché sostituita."""
    return returns.exclude(
        reason__startswith="Modifica vendita",
        original_sale__exchanges__status=Sale.Status.CONFIRMED,
    )


def ensure_reporting_access(user):
    if not user or not user.is_active or not (user.is_superuser or user.groups.filter(name="Titolare").exists()):
        raise PermissionDenied("La reportistica è riservata al titolare.")


def resolve_period(widget, today=None):
    today = today or timezone.localdate()
    if widget.period == ReportWidget.Period.TODAY:
        return today, today
    if widget.period == ReportWidget.Period.THIS_WEEK:
        return today - timedelta(days=today.weekday()), today
    if widget.period == ReportWidget.Period.THIS_MONTH:
        return today.replace(day=1), today
    if widget.period == ReportWidget.Period.LAST_30_DAYS:
        return today - timedelta(days=29), today
    if widget.period == ReportWidget.Period.THIS_YEAR:
        return today.replace(month=1, day=1), today
    if not widget.custom_date_from or not widget.custom_date_to:
        raise ValidationError("Il periodo personalizzato richiede entrambe le date.")
    return widget.custom_date_from, widget.custom_date_to


def _sales_queryset(date_from, date_to, filters):
    queryset = exclude_superseded(Sale.objects.filter(status=Sale.Status.CONFIRMED, confirmed_at__date__range=(date_from, date_to)))
    if filters.get("channel"):
        queryset = queryset.filter(channel__in=filters["channel"])
    if filters.get("location_ids"):
        queryset = queryset.filter(location_id__in=filters["location_ids"])
    return queryset


def _exchanges(date_from, date_to, filters):
    """Cambi del periodo: contano solo la differenza, nel giorno del cambio.
    Si fanno al banco, quindi non rientrano nei filtri per altri canali."""
    channels = filters.get("channel")
    queryset = exchanges_in_period(date_from, date_to, filters.get("location_ids"))
    if channels and "POS" not in channels:
        queryset = queryset.none()
    return exchange_totals(queryset)


def _cash_refunds(date_from, date_to, filters):
    """Rimborsi in contanti del periodo: si fanno al banco, contano nel giorno del reso."""
    from returns.services import cash_refunds_in_period

    channels = filters.get("channel")
    if channels and "POS" not in channels:
        return {"cash": Decimal("0.00"), "cost": Decimal("0.00"), "units": 0}
    return cash_refunds_in_period(date_from, date_to, filters.get("location_ids"))


def _metric_value(widget, sales, date_from, date_to):
    if widget.metric == ReportWidget.Metric.SALES:
        return sales.count()
    if widget.metric == ReportWidget.Metric.REVENUE:
        revenue = sales.aggregate(value=Sum("final_total_amount"))["value"] or Decimal("0.00")
        return (
            revenue
            + _exchanges(date_from, date_to, widget.filters)["charged"]
            - _cash_refunds(date_from, date_to, widget.filters)["cash"]
        )
    if widget.metric == ReportWidget.Metric.DISCOUNTS:
        return sales.aggregate(value=Sum("discount_amount"))["value"] or Decimal("0.00")
    if widget.metric == ReportWidget.Metric.GROSS_MARGIN:
        totals = sales.aggregate(revenue=Sum("final_total_amount"), cost=Sum("total_cost_amount"))
        margin = (totals["revenue"] or Decimal("0.00")) - (totals["cost"] or Decimal("0.00"))
        refunds = _cash_refunds(date_from, date_to, widget.filters)
        return margin + _exchanges(date_from, date_to, widget.filters)["margin"] - (refunds["cash"] - refunds["cost"])
    if widget.metric == ReportWidget.Metric.UNITS:
        units = SaleLine.objects.filter(sale__in=sales).aggregate(value=Sum("quantity"))["value"] or 0
        return (
            units
            + _exchanges(date_from, date_to, widget.filters)["units"]
            - _cash_refunds(date_from, date_to, widget.filters)["units"]
        )
    if widget.metric == ReportWidget.Metric.RETURNS:
        refunds = modification_returns_excluded(
            CustomerReturn.objects.filter(status=CustomerReturn.Status.CONFIRMED, confirmed_at__date__range=(date_from, date_to))
        ).aggregate(value=Sum("total_refund_amount"))["value"] or Decimal("0.00")
        # Un cambio verso un capo più economico genera un buono: conta come reso.
        return refunds + _exchanges(date_from, date_to, {})["vouchers"]
    if widget.metric == ReportWidget.Metric.INVENTORY_VALUE:
        return VariantInventoryCost.objects.aggregate(value=Sum("inventory_value"))["value"] or Decimal("0.00")
    if widget.metric == ReportWidget.Metric.INVENTORY_VARIANCE:
        return InventoryCountLine.objects.filter(session__status="CONFIRMED", session__confirmed_at__date__range=(date_from, date_to)).aggregate(value=Sum("difference_value"))["value"] or Decimal("0.00")
    raise ValidationError("Metrica non supportata.")


def _grouped_series(widget, sales):
    lines = SaleLine.objects.filter(sale__in=sales)
    if widget.group_by == ReportWidget.GroupBy.BRAND:
        rows = lines.values("variant__product__brand__name").annotate(value=Sum("net_amount")).order_by("variant__product__brand__name")
        return [{"label": row["variant__product__brand__name"] or "Senza marca", "value": str(row["value"])} for row in rows]
    if widget.group_by == ReportWidget.GroupBy.CATEGORY:
        rows = lines.values("variant__product__category__name").annotate(value=Sum("net_amount")).order_by("variant__product__category__name")
        return [{"label": row["variant__product__category__name"], "value": str(row["value"])} for row in rows]
    if widget.group_by == ReportWidget.GroupBy.PROMOTION:
        rows = SalePromotionAllocation.objects.filter(application__sale__in=sales, application__status="APPLIED").values("application__offer_name_snapshot").annotate(value=Sum("discount_amount")).order_by("application__offer_name_snapshot")
        return [{"label": row["application__offer_name_snapshot"], "value": str(row["value"])} for row in rows]
    return []


def calculate_widget(widget, today=None):
    date_from, date_to = resolve_period(widget, today=today)
    sales = _sales_queryset(date_from, date_to, widget.filters)
    value = _metric_value(widget, sales, date_from, date_to)

    result = {"value": str(value), "date_from": str(date_from), "date_to": str(date_to), "series": []}
    if widget.group_by in (ReportWidget.GroupBy.DAY, ReportWidget.GroupBy.WEEK, ReportWidget.GroupBy.MONTH):
        trunc = {ReportWidget.GroupBy.DAY: TruncDay, ReportWidget.GroupBy.WEEK: TruncWeek, ReportWidget.GroupBy.MONTH: TruncMonth}[widget.group_by]
        buckets = {}
        for row in sales.annotate(bucket=trunc("confirmed_at")).values("bucket").annotate(value=Sum("final_total_amount")):
            buckets[row["bucket"].date()] = buckets.get(row["bucket"].date(), Decimal("0.00")) + row["value"]
        exchanges = exchanges_in_period(date_from, date_to, widget.filters.get("location_ids")).filter(charged_amount__gt=0)
        for row in exchanges.annotate(bucket=trunc("occurred_at")).values("bucket").annotate(value=Sum("charged_amount")):
            buckets[row["bucket"].date()] = buckets.get(row["bucket"].date(), Decimal("0.00")) + row["value"]
        # I rimborsi in contanti tolgono incasso nel giorno del reso.
        refunds = CustomerReturn.objects.filter(
            status=CustomerReturn.Status.CONFIRMED,
            cash_refund_amount__gt=0,
            confirmed_at__date__range=(date_from, date_to),
        )
        if widget.filters.get("location_ids"):
            refunds = refunds.filter(location_id__in=widget.filters["location_ids"])
        channels = widget.filters.get("channel")
        if channels and "POS" not in channels:
            refunds = refunds.none()
        for row in refunds.annotate(bucket=trunc("confirmed_at")).values("bucket").annotate(value=Sum("cash_refund_amount")):
            buckets[row["bucket"].date()] = buckets.get(row["bucket"].date(), Decimal("0.00")) - row["value"]
        result["series"] = [{"label": day.isoformat(), "value": str(value)} for day, value in sorted(buckets.items())]
    elif widget.group_by == ReportWidget.GroupBy.CHANNEL:
        grouped = sales.values("channel").annotate(value=Sum("final_total_amount")).order_by("channel")
        result["series"] = [{"label": row["channel"], "value": str(row["value"])} for row in grouped]
    else:
        result["series"] = _grouped_series(widget, sales)
    if widget.compare_previous_period:
        days = (date_to - date_from).days + 1
        previous_to = date_from - timedelta(days=1)
        previous_from = previous_to - timedelta(days=days - 1)
        previous = _metric_value(widget, _sales_queryset(previous_from, previous_to, widget.filters), previous_from, previous_to)
        result["previous_value"] = str(previous)
        result["previous_date_from"] = str(previous_from)
        result["previous_date_to"] = str(previous_to)
    return result


@transaction.atomic
def refresh_widget(widget, user=None, today=None):
    if user is not None:
        ensure_reporting_access(user)
    result = calculate_widget(widget, today=today)
    snapshot_date = today or timezone.localdate()
    snapshot, _ = ReportSnapshot.objects.update_or_create(
        widget=widget, snapshot_date=snapshot_date,
        defaults={"period_from": result["date_from"], "period_to": result["date_to"], "result": result, "generated_by": user},
    )
    widget.last_refreshed_at = timezone.now()
    widget.save(update_fields=("last_refreshed_at", "updated_at"))
    return snapshot
