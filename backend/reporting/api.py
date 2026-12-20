from decimal import Decimal

from django.db.models import Sum
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from api.permissions import IsOwner
from customers.models import Customer
from inventory.models import StockBalance
from sales.exchange_services import exchange_totals, exchanges_in_period
from sales.models import Sale, SaleLine, exclude_superseded


class OverviewAPIView(APIView):
    """Owner-only, lightweight payload for the operational landing page."""

    permission_classes = (IsOwner,)

    def get(self, request):
        today = timezone.localdate()
        sales = (
            exclude_superseded(
                Sale.objects.filter(
                    status=Sale.Status.CONFIRMED,
                    confirmed_at__date=today,
                )
            )
            .select_related("customer")
            .order_by("-confirmed_at")
        )
        # I cambi del giorno contano solo per la differenza incassata.
        exchanges = exchange_totals(exchanges_in_period(today, today))
        # I rimborsi in contanti di oggi abbassano l'incasso di oggi.
        from returns.services import cash_refunds_in_period

        refunds = cash_refunds_in_period(today, today)
        revenue = (
            (sales.aggregate(value=Sum("final_total_amount"))["value"] or Decimal("0.00"))
            + exchanges["charged"]
            - refunds["cash"]
        )
        units = (SaleLine.objects.filter(sale__in=sales).aggregate(value=Sum("quantity"))["value"] or 0) + exchanges["units"]

        recent_sales = []
        for sale in sales[:5]:
            customer_name = sale.customer.full_name if sale.customer else "Vendita banco"
            recent_sales.append(
                {
                    "id": str(sale.pk),
                    "number": sale.number or "Senza numero",
                    "customer_name": customer_name,
                    "confirmed_at": sale.confirmed_at.isoformat(),
                    "total_amount": str(sale.final_total_amount),
                }
            )

        return Response(
            {
                "date": today.isoformat(),
                "metrics": {
                    "revenue": str(revenue),
                    "sales_count": sales.count(),
                    "units_sold": units,
                    "new_customers": Customer.objects.filter(created_at__date=today).count(),
                },
                "recent_sales": recent_sales,
                "stock": {
                    "out_of_stock_balances": StockBalance.objects.filter(quantity_on_hand=0).count(),
                    "units_on_hand": StockBalance.objects.aggregate(value=Sum("quantity_on_hand"))["value"] or 0,
                },
            }
        )
