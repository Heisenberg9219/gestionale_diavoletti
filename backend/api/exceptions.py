"""Tutti gli errori delle API passano da qui e diventano messaggi in italiano
chiaro, con l'indicazione del campo a cui si riferiscono.

Risposta:
{"error": {"status": 400,
           "message": "Nome: questo campo è obbligatorio.",   # testo leggibile completo
           "fields": {"first_name": "Questo campo è obbligatorio."},  # per mostrare l'errore sotto il campo
           "details": {...}}}                                 # dati originali
"""

import logging
import re

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError
from django.http import Http404
from rest_framework import status
from rest_framework.exceptions import (
    AuthenticationFailed,
    ErrorDetail,
    NotAuthenticated,
    NotFound,
    ValidationError as DRFValidationError,
)
from rest_framework.response import Response
from rest_framework.views import exception_handler, set_rollback

from .messages import (
    CONSTRAINT_MESSAGES,
    GENERIC_INTERNAL,
    GENERIC_UNIQUE,
    INTERNAL_CONSTRAINTS,
    UNIQUE_FIELD_MESSAGES,
    field_label,
)

logger = logging.getLogger(__name__)

REQUIRED = "Questo campo è obbligatorio."
NOT_FOUND = "Questo elemento non esiste più (forse è stato cancellato): aggiorna la pagina."
UNEXPECTED = "Si è verificato un problema imprevisto e l'operazione non è stata salvata. Riprova; se succede ancora, avvisa Mario."
SESSION_EXPIRED = "La sessione è scaduta: accedi di nuovo."
NON_FIELD_KEYS = {"non_field_errors", "__all__", "detail"}

_CONSTRAINT_IN_TEXT = re.compile(r"(?:vincolo|constraint)\s*[“\"«]([^”\"»]+)[”\"»]", re.IGNORECASE)
_NUMBER = re.compile(r"-?\d+(?:[.,]\d+)?")


def constraint_message(name):
    """Campo e messaggio per una regola del database."""
    if name in CONSTRAINT_MESSAGES:
        return CONSTRAINT_MESSAGES[name]
    if name in INTERNAL_CONSTRAINTS:
        return None, GENERIC_INTERNAL
    return None, GENERIC_INTERNAL


def _limit(text):
    found = _NUMBER.findall(str(text))
    return found[-1].replace(".", ",") if found else ""


def translate(field, message, code=None):
    """Riscrive un singolo messaggio in modo comprensibile."""
    text = str(message)
    constraint = _CONSTRAINT_IN_TEXT.search(text)
    if constraint:
        return constraint_message(constraint.group(1))[1]
    if code in {"required", "null", "blank"} or text in {"Campo obbligatorio.", "Questo campo non può essere nullo.", "Questo campo non può essere omesso."}:
        return REQUIRED
    if code == "unique" or text.endswith("esiste già.") or text.endswith("already exists."):
        return UNIQUE_FIELD_MESSAGES.get(field) or (f"{field_label(field)}: valore già usato, scegline un altro." if field else GENERIC_UNIQUE)
    if code == "unique_together" or "insieme unico" in text:
        return GENERIC_UNIQUE
    if code == "does_not_exist" or code == "invalid_pk_value" or "non esiste" in text and "Pk" in text:
        return "L'elemento scelto non esiste più: aggiorna la pagina e sceglilo di nuovo."
    if code == "invalid_choice":
        return "Scelta non valida: scegli una delle voci proposte."
    if code == "min_value":
        limit = _limit(text)
        return "Deve essere maggiore di zero." if limit in {"0,01", "1"} else f"Deve essere almeno {limit}."
    if code == "max_value":
        return f"Deve essere al massimo {_limit(text)}."
    if code == "min_length":
        return f"Troppo corto: almeno {_limit(text)} caratteri."
    if code == "max_length":
        return f"Testo troppo lungo: al massimo {_limit(text)} caratteri."
    if code == "max_decimal_places":
        return f"Usa al massimo {_limit(text)} decimali."
    if code in {"max_digits", "max_whole_digits"}:
        return "Numero troppo grande."
    if code == "empty":
        return "Scegli almeno un elemento."
    # Solo i messaggi brevi e generici di Django/DRF vengono riscritti: una
    # spiegazione scritta da noi (es. "Esiste già una fattura n. ...") resta com'è.
    if code == "invalid" and len(text) <= 140:
        lowered = text.lower()
        if "email" in lowered:
            return "Inserisci un indirizzo email valido."
        if "intero" in lowered or "integer" in lowered:
            return "Inserisci un numero intero."
        if "numero" in lowered or "number" in lowered or "decimal" in lowered:
            return "Inserisci un numero valido (es. 12,50)."
        if "data" in lowered or "date" in lowered:
            return "Inserisci una data valida."
        if "uuid" in lowered:
            return "L'elemento scelto non è valido: aggiorna la pagina."
    if code in {"incorrect_type", "not_a_list", "not_a_dict"}:
        return "Valore non valido."
    if "matches the given query" in text or text in {"Non trovato.", "Not found."}:
        return NOT_FOUND
    return text


def _collect(field, name, value, prefix, fields, lines):
    """field: campo principale (per mostrare l'errore sotto il campo giusto);
    name: nome del campo più interno (per il testo del messaggio)."""
    if isinstance(value, dict):
        for key, inner in value.items():
            if key in NON_FIELD_KEYS:
                _collect(field, name, inner, prefix, fields, lines)
            else:
                _collect(field or key, key, inner, f"{prefix}{field_label(key)}: ", fields, lines)
        return
    if isinstance(value, list):
        if any(isinstance(item, (dict, list)) for item in value):
            base = prefix[:-2] if prefix.endswith(": ") else prefix
            for index, item in enumerate(value, start=1):
                if item:
                    _collect(field, name, item, f"{base}, riga {index} · " if base else f"Riga {index} · ", fields, lines)
            return
        for item in value:
            _collect(field, name, item, prefix, fields, lines)
        return
    message = translate(name, value, getattr(value, "code", None))
    if field:
        fields.setdefault(field, message)
    if prefix and message[:1].isupper() and not message[:3].isupper():
        lines.append(f"{prefix}{message[0].lower()}{message[1:]}")
    else:
        lines.append(f"{prefix}{message}")


def readable(details):
    """(messaggio completo, errori per campo) da qualunque forma di errore DRF."""
    fields, lines = {}, []
    if isinstance(details, dict):
        for key, value in details.items():
            if key in NON_FIELD_KEYS:
                _collect(None, None, value, "", fields, lines)
            else:
                _collect(key, key, value, f"{field_label(key)}: ", fields, lines)
    else:
        _collect(None, None, details, "", fields, lines)
    return " ".join(dict.fromkeys(line for line in lines if line)), fields


def _from_integrity_error(exc):
    text = str(exc)
    constraint = re.search(r'constraint "([^"]+)"', text)
    if constraint:
        field, message = constraint_message(constraint.group(1))
        return DRFValidationError({field: [message]} if field else [message])
    column = re.search(r'null value in column "([^"]+)"', text)
    if column:
        return DRFValidationError({column.group(1): [ErrorDetail(REQUIRED, code="required")]})
    if "foreign key" in text:
        return DRFValidationError(["L'elemento collegato non esiste più o è ancora in uso: aggiorna la pagina e riprova."])
    return DRFValidationError([GENERIC_UNIQUE])


def _from_django_validation_error(exc):
    if hasattr(exc, "error_dict"):
        return DRFValidationError({
            field: [ErrorDetail(message, code=error.code) for error in errors for message in error.messages]
            for field, errors in exc.error_dict.items()
        })
    return DRFValidationError([ErrorDetail(message, code=getattr(exc, "code", None)) for message in exc.messages])


def api_exception_handler(exc, context):
    if isinstance(exc, DjangoValidationError):
        exc = _from_django_validation_error(exc)
    elif isinstance(exc, IntegrityError):
        exc = _from_integrity_error(exc)
    elif isinstance(exc, Http404):
        exc = NotFound(NOT_FOUND)
    elif isinstance(exc, NotFound):
        exc = NotFound(NOT_FOUND)

    response = exception_handler(exc, context)
    if response is None:
        # Errore imprevisto: lo registriamo e diamo comunque un messaggio comprensibile.
        logger.exception("Errore imprevisto nell'API", exc_info=exc)
        set_rollback()
        return Response(
            {"error": {"status": 500, "message": UNEXPECTED, "fields": {}, "details": None}},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    details = response.data
    if isinstance(exc, (AuthenticationFailed, NotAuthenticated)):
        code = getattr(exc, "get_codes", lambda: None)()
        codes = code.values() if isinstance(code, dict) else [code]
        if any(item in {"token_not_valid", "session_expired", "session_idle_expired"} for item in codes):
            message = str(exc.detail.get("detail") if isinstance(exc.detail, dict) else exc.detail)
            if "Given token" in message or "token" in message.lower():
                message = SESSION_EXPIRED
            details = {"detail": message}
    message, fields = readable(details)
    response.data = {
        "error": {
            "status": response.status_code,
            "message": message or "Operazione non riuscita.",
            "fields": fields,
            "details": details,
        }
    }
    return response
