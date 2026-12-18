"""Messaggi di errore comprensibili: niente nomi tecnici, campo giusto indicato."""

from django.apps import apps
from django.contrib.auth.models import Group
from django.test import TestCase
from rest_framework.test import APIClient

from api.exceptions import readable, translate
from api.messages import CONSTRAINT_MESSAGES, FIELD_LABELS, INTERNAL_CONSTRAINTS
from sales import tests as fixtures
from sales.models import Sale
from sales.services import open_cash_session

LOCAL_APPS = {
    "accounts", "core", "catalog", "suppliers", "pricing", "inventory", "customers", "loyalty", "purchasing", "sales",
    "promotions", "vouchers", "giftlists", "expenses", "documents", "notifications", "returns", "reorders",
    "integrations", "reporting",
}
TECHNICAL = ("vincolo", "constraint", "matches the given query", "[object", "HTTP", "backend", "Given token", "None")


class ConstraintCatalogTests(TestCase):
    def test_every_database_rule_has_a_message_or_is_internal(self):
        missing = []
        for model in apps.get_models():
            if model._meta.app_label not in LOCAL_APPS:
                continue
            for constraint in model._meta.constraints:
                if constraint.name not in CONSTRAINT_MESSAGES and constraint.name not in INTERNAL_CONSTRAINTS:
                    missing.append(f"{model._meta.label}: {constraint.name}")
        self.assertEqual(missing, [], "Regole del database senza messaggio: aggiungile in api/messages.py")

    def test_rule_names_never_reach_the_screen(self):
        message = translate("number", "Il vincolo “document_incoming_number_unique” è stato violato.")
        self.assertEqual(message, "Questo fornitore ha già un documento con questo numero.")

    def test_nested_row_errors_are_readable(self):
        message, fields = readable({"returned": [{}, {"quantity": ["Assicurati che il valore sia maggiore o uguale a 1."]}]})
        self.assertNotIn("object", message)
        self.assertIn("riga 2", message)
        self.assertIn("returned", fields)


class ApiErrorMessagesTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.SalesServiceTests.setUpTestData.__func__(cls)
        cls.user.groups.add(Group.objects.get(name="Titolare"))

    def setUp(self):
        fixtures.SalesServiceTests.setUp(self)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def error(self, response, status=400):
        self.assertEqual(response.status_code, status, response.content)
        error = response.json()["error"]
        for word in TECHNICAL:
            self.assertNotIn(word, error["message"])
        return error

    def test_missing_fields_are_named(self):
        error = self.error(self.client.post("/api/v1/customers/customers/", {}, format="json"))
        self.assertEqual(error["fields"]["first_name"], "Questo campo è obbligatorio.")
        self.assertIn("Nome: questo campo è obbligatorio.", error["message"])
        self.assertIn("Cognome: questo campo è obbligatorio.", error["message"])

    def test_duplicates_say_what_is_duplicated(self):
        self.client.post("/api/v1/catalog/brands/", {"code": "DUP", "name": "Marca"}, format="json")
        error = self.error(self.client.post("/api/v1/catalog/brands/", {"code": "ALTRO", "name": "MARCA"}, format="json"))
        self.assertEqual(error["fields"], {"name": "Esiste già un marchio con questo nome."})
        error = self.error(self.client.post("/api/v1/catalog/brands/", {"code": "DUP", "name": "Altra"}, format="json"))
        self.assertEqual(error["fields"], {"code": "Questo codice è già usato: scegline un altro."})

    def test_database_rule_becomes_field_message_instead_of_server_error(self):
        error = self.error(self.client.post(
            "/api/v1/catalog/variants/",
            {"product": str(self.variant.product_id), "sku": "ALTRO-SKU", "size": str(self.variant.size_id)},
            format="json",
        ))
        self.assertIn("taglia", error["fields"]["size"])
        error = self.error(self.client.post("/api/v1/pricing/sale-prices/", {"variant": str(self.variant.pk), "amount": "0"}, format="json"))
        self.assertEqual(error["fields"]["amount"], "Il prezzo di vendita deve essere maggiore di zero.")

    def test_numbers_and_limits_in_plain_words(self):
        session = open_cash_session(cash_register=self.cash_register, opened_by=self.user, opening_cash_amount="0")
        sale = Sale.objects.create(cash_session=session, location=self.location, opened_by=self.user)
        url = f"/api/v1/sales/sales/{sale.pk}/add-payment/"
        self.assertEqual(self.error(self.client.post(url, {"method": "CASH", "amount": "-1"}, format="json"))["fields"]["amount"], "Deve essere maggiore di zero.")
        self.assertEqual(self.error(self.client.post(url, {"method": "CASH", "amount": "dieci"}, format="json"))["fields"]["amount"], "Inserisci un numero valido (es. 12,50).")

    def test_not_found_in_italian(self):
        error = self.error(self.client.get("/api/v1/sales/sales/00000000-0000-0000-0000-000000000000/"), status=404)
        self.assertIn("non esiste più", error["message"])

    def test_expired_session_in_italian(self):
        error = self.error(APIClient(HTTP_AUTHORIZATION="Bearer abc").get("/api/v1/sales/sales/"), status=401)
        self.assertEqual(error["message"], "La sessione è scaduta: accedi di nuovo.")

    def test_every_field_has_an_italian_label(self):
        """Ogni campo che si può inviare alle API ha un nome italiano da mostrare."""
        from django.urls import get_resolver
        from rest_framework.test import APIRequestFactory

        factory, missing = APIRequestFactory(), set()

        def walk(patterns):
            for pattern in patterns:
                if hasattr(pattern, "url_patterns"):
                    walk(pattern.url_patterns)
                    continue
                cls = getattr(pattern.callback, "cls", None)
                if not cls or not hasattr(cls, "get_serializer_class"):
                    continue
                try:
                    view = cls()
                    view.action, view.request, view.format_kwarg, view.kwargs = "create", factory.post("/"), None, {}
                    serializer = view.get_serializer()
                except Exception:
                    continue
                for name, field in getattr(serializer, "fields", {}).items():
                    if not field.read_only and name not in FIELD_LABELS:
                        missing.add(name)

        walk(get_resolver().url_patterns)
        self.assertEqual(sorted(missing), [], "Campi senza nome italiano: aggiungili in api/messages.py")
