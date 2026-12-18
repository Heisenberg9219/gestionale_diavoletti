"""Campi obbligatori: lo schermo chiede esattamente quello che il server richiede.

Per ogni modulo: i campi che la persona compila e che il server vuole pieni
devono essere segnati `required` (asterisco) nella pagina, con lo stesso nome;
gli altri campi che il server vuole pieni devono essere riempiti dalla pagina
da sola (es. codici generati). Se il server inizia a richiedere un campo nuovo,
o la pagina smette di segnarlo, questo test lo segnala.
"""

import re
from pathlib import Path

from django.test import SimpleTestCase
from django.urls import resolve
from rest_framework import serializers
from rest_framework.test import APIRequestFactory

FRONTEND_SRC = Path(__file__).resolve().parents[2] / "frontend" / "src"

# endpoint, pagina, campi compilati dalla persona, campi riempiti dalla pagina
FORMS = [
    ("/api/v1/customers/customers/", "pages/CustomersPage.jsx", {"first_name", "last_name"}, {"customer_code", "country_code"}),
    ("/api/v1/suppliers/suppliers/", "pages/SuppliersPage.jsx", {"code", "business_name"}, {"country_code"}),
    ("/api/v1/sales/registers/", "pages/CashPage.jsx", {"code", "name", "location"}, set()),
    ("/api/v1/catalog/products/", "pages/CatalogPage.jsx", {"code", "name", "category", "tax_rate"}, set()),
    ("/api/v1/catalog/variants/", "pages/CatalogPage.jsx", {"sku", "size"}, {"product"}),
    ("/api/v1/expenses/expenses/", "pages/CostsPage.jsx",
     {"category", "description", "document_date", "taxable_amount", "tax_amount", "total_amount"}, {"paid_amount"}),
    ("/api/v1/expenses/expenses/", "pages/ExpensesPage.jsx",
     {"category", "description", "document_date", "total_amount"}, {"taxable_amount", "tax_amount", "paid_amount"}),
    ("/api/v1/inventory/counts/", "pages/CountsPage.jsx", {"name", "location"},
     {"code", "scope", "brands", "categories", "seasons", "products", "variants", "suppliers"}),
    ("/api/v1/gift-lists/lists/", "pages/GiftListsPage.jsx",
     {"title", "beneficiary_first_name", "beneficiary_last_name", "location"}, {"code", "list_type", "mode"}),
    ("/api/v1/integrations/connections/", "pages/IntegrationsPage.jsx",
     {"code", "name", "api_version", "credentials_env_prefix"}, {"provider", "online_locations"}),
    ("/api/v1/loyalty/earning-rules/", "pages/LoyaltyPage.jsx", {"name", "spend_block_amount", "points_per_block"}, {"code"}),
    ("/api/v1/loyalty/reward-definitions/", "pages/LoyaltyPage.jsx", {"name", "points_cost", "validity_days"},
     {"code", "reward_type", "minimum_purchase_amount"}),
    ("/api/v1/purchasing/orders/", "pages/PurchaseOrdersPage.jsx", {"supplier", "order_date"}, {"number"}),
    ("/api/v1/purchasing/order-lines/", "pages/PurchaseOrdersPage.jsx", {"variant", "quantity_ordered"}, {"order"}),
    ("/api/v1/reporting/widgets/", "pages/ReportsPage.jsx", {"title"},
     {"visualization", "metric", "period", "group_by", "filters", "position", "width", "height", "dashboard"}),
]


def must_fill(path):
    """Campi che il server non accetta vuoti in creazione."""
    view_class = resolve(path).func.cls
    view = view_class()
    view.action, view.request, view.format_kwarg, view.kwargs = "create", APIRequestFactory().post(path), None, {}
    names = set()
    for name, field in view.get_serializer().fields.items():
        if field.read_only:
            continue
        if isinstance(field, serializers.CharField):
            if not field.allow_blank:
                names.add(name)
        elif field.required:
            names.add(name)
        elif not getattr(field, "allow_null", True) and field.default is serializers.empty and not isinstance(field, serializers.BooleanField):
            names.add(name)
    return names


def required_names_in(page):
    """Nomi dei campi segnati come obbligatori nella pagina."""
    source = (FRONTEND_SRC / page).read_text(encoding="utf-8")
    names = set()
    for match in re.finditer(r"<(input|select|textarea)\b", source):
        end, depth = match.end(), 0
        while end < len(source) and (source[end] != ">" or depth):
            depth += source[end] == "{"
            depth -= source[end] == "}"
            end += 1
        tag = source[match.start():end]
        if not re.search(r"\brequired\b(?!=\{false\})", tag):
            continue
        for attribute in ("name", "data-field"):
            found = re.search(rf'{attribute}="([^"]+)"', tag)
            if found:
                names.add(found.group(1))
        dynamic = re.search(r"name=\{(\w+)\}", tag)
        if dynamic:
            names.add(f"{{{dynamic.group(1)}}}")
    return names, source


class FrontendRequiredFieldsTests(SimpleTestCase):
    def test_server_and_screen_agree_on_required_fields(self):
        problems = []
        for path, page, typed, automatic in FORMS:
            server = must_fill(path)
            unexpected = server - typed - automatic
            if unexpected:
                problems.append(f"{page}: il server richiede {sorted(unexpected)} ma la pagina non li chiede né li riempie")
            not_required = typed - server
            if not_required:
                problems.append(f"{page}: {sorted(not_required)} segnati obbligatori ma il server non li richiede")
            marked, source = required_names_in(page)
            for field in typed:
                if field in marked:
                    continue
                # Campi resi da un elenco (es. name={key} con ["Categoria", ..., "category", true]).
                if any(name.startswith("{") for name in marked) and re.search(rf'"{field}",\s*true\]', source):
                    continue
                problems.append(f"{page}: il campo {field} non è segnato come obbligatorio")
        self.assertEqual(problems, [], "\n".join(problems))
