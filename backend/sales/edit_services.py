"""Riprendere una vendita aperta e modificare una vendita già conclusa.

La modifica di una vendita conclusa non riscrive la vendita originale (che ha
già il suo scontrino e la sua cassa): gli articoli ancora in mano al cliente
vengono resi con un buono e riportati in una nuova vendita, alla stessa cifra.
Lì si tolgono o si aggiungono articoli; al pagamento il buono copre il valore
della vendita originale e si incassa solo la differenza (o resta sul buono).
"""

from collections import OrderedDict
from decimal import Decimal

from django.db import transaction
from django.core.exceptions import ValidationError

from .models import CashSession, Sale, SaleDraftChange
from .services import _money, set_sale_line


def _open_cash_session(cash_session):
    session = CashSession.objects.select_for_update().select_related("cash_register").get(pk=cash_session.pk)
    if session.status != CashSession.Status.OPEN:
        raise ValidationError("Apri prima la cassa.")
    return session


def exchange_details(sale):
    """Credito del reso collegato a una vendita nata da una modifica."""
    from returns.models import CustomerReturn

    if not sale.exchanged_from_id:
        return None
    customer_return = (
        CustomerReturn.objects.filter(
            original_sale_id=sale.exchanged_from_id,
            status=CustomerReturn.Status.CONFIRMED,
            return_voucher__isnull=False,
        )
        .select_related("return_voucher", "original_sale")
        .order_by("-confirmed_at")
        .first()
    )
    if customer_return is None:
        return None
    voucher = customer_return.return_voucher
    return {
        "original_sale": str(sale.exchanged_from_id),
        "original_number": customer_return.original_sale.number,
        "return_id": str(customer_return.id),
        "return_number": customer_return.number,
        "voucher_id": str(voucher.id),
        "voucher_code": voucher.code,
        "credit_amount": str(customer_return.total_refund_amount),
        "voucher_balance": str(voucher.current_balance),
    }


@transaction.atomic
def start_sale_edit(*, original_sale, cash_session, started_by):
    """Avvia (o riprende) la modifica di una vendita conclusa."""
    from returns.services import (
        confirm_customer_return,
        create_customer_return,
        get_returnable_quantity,
        set_return_line,
    )

    original = Sale.objects.select_for_update().get(pk=original_sale.pk)
    if original.status != Sale.Status.CONFIRMED:
        raise ValidationError("Si può modificare solo una vendita conclusa.")

    # Una modifica già iniziata e non finita si riprende, non se ne apre un'altra.
    pending = original.exchanges.filter(status=Sale.Status.OPEN).first()
    if pending is not None:
        return resume_open_sale(sale=pending, cash_session=cash_session, resumed_by=started_by)

    session = _open_cash_session(cash_session)

    returnable = [
        (line, get_returnable_quantity(original_sale_line=line))
        for line in original.lines.select_related("variant").order_by("created_at", "id")
    ]
    returnable = [(line, quantity) for line, quantity in returnable if quantity > 0]
    if not returnable:
        raise ValidationError(
            "Tutti gli articoli di questa vendita sono già stati resi o modificati: "
            "modifica la vendita più recente."
        )

    customer_return = create_customer_return(
        original_sale=original,
        reason=f"Modifica vendita {original.number}",
        created_by=started_by,
    )
    return_lines = [
        set_return_line(
            customer_return=customer_return,
            original_sale_line=line,
            quantity=quantity,
            restock=True,
        )
        for line, quantity in returnable
    ]
    confirm_customer_return(customer_return=customer_return, confirmed_by=started_by)

    new_sale = Sale.objects.create(
        cash_session=session,
        location=session.cash_register.location,
        customer=original.customer,
        opened_by=started_by,
        exchanged_from=original,
    )

    # Stesso articolo su più righe: una sola riga con la quantità e l'importo sommati.
    by_variant = OrderedDict()
    for line in return_lines:
        variant = line.original_sale_line.variant
        quantity, amount = by_variant.get(variant, (0, Decimal("0.00")))
        by_variant[variant] = (quantity + line.quantity, amount + line.total_refund_amount)
    for variant, (quantity, amount) in by_variant.items():
        set_sale_line(
            sale=new_sale,
            variant=variant,
            quantity=quantity,
            manual_unit_price=_money(amount / Decimal(quantity)),
            manual_override_reason=f"Prezzo della vendita {original.number}",
            manual_override_by=started_by,
        )

    new_sale.refresh_from_db()
    return new_sale


@transaction.atomic
def resume_open_sale(*, sale, cash_session, resumed_by):
    """Riprende una vendita aperta nella cassa di oggi per modificarla e incassarla."""
    sale = Sale.objects.select_for_update(of=("self",)).select_related("cash_session").get(pk=sale.pk)
    if sale.status != Sale.Status.OPEN:
        raise ValidationError("Si può riprendere solo una vendita aperta.")
    session = _open_cash_session(cash_session)

    if sale.cash_session_id == session.pk:
        return sale
    if sale.cash_session and sale.cash_session.status == CashSession.Status.OPEN:
        raise ValidationError("Questa vendita è in corso su un'altra cassa aperta.")
    if sale.payments.exists():
        raise ValidationError(
            "Questa vendita ha già dei pagamenti di un'altra giornata: "
            "usa \"Concludi vendita\" dallo storico."
        )

    previous = sale.cash_session_id
    sale.cash_session = session
    sale.location = session.cash_register.location
    sale.save(update_fields=("cash_session", "location", "updated_at"))
    SaleDraftChange.objects.create(
        sale=sale,
        operation="RESUME",
        reason="Ripresa nella cassa aperta",
        snapshot={"previous_cash_session": str(previous) if previous else None, "cash_session": str(session.pk)},
        created_by=resumed_by,
    )
    return sale


@transaction.atomic
def cancel_sale_edit(*, sale, cancelled_by):
    """Annulla una modifica non conclusa: la vendita originale torna com'era."""
    from returns.models import CustomerReturn
    from returns.services import cancel_confirmed_return

    from .draft_services import cancel_draft_sale

    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != Sale.Status.OPEN or not sale.exchanged_from_id:
        raise ValidationError("Non c'è una modifica in corso da annullare.")
    if sale.payments.exists():
        raise ValidationError("Rimuovi prima i pagamenti registrati, poi annulla la modifica.")

    customer_return = (
        CustomerReturn.objects.filter(
            original_sale_id=sale.exchanged_from_id,
            status=CustomerReturn.Status.CONFIRMED,
        )
        .order_by("-confirmed_at")
        .first()
    )
    cancel_draft_sale(sale=sale, cancelled_by=cancelled_by, reason="Modifica della vendita annullata")
    if customer_return is not None:
        cancel_confirmed_return(
            customer_return=customer_return,
            cancelled_by=cancelled_by,
            reason="Modifica della vendita annullata",
        )
    SaleDraftChange.objects.create(
        sale=sale,
        operation="EDIT_CANCEL",
        reason="Modifica della vendita annullata",
        snapshot={"original_sale": str(sale.exchanged_from_id)},
        created_by=cancelled_by,
    )
    sale.refresh_from_db()
    return sale
