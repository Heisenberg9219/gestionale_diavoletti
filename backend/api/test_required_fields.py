from django.apps import apps
from django.test import SimpleTestCase

from .factories import serializer_for

APPS = {
    "accounts", "catalog", "core", "customers", "documents", "expenses", "giftlists", "integrations", "inventory",
    "loyalty", "notifications", "pricing", "promotions", "purchasing", "reorders", "reporting", "returns", "sales",
    "suppliers", "vouchers",
}


class RequiredFieldsTests(SimpleTestCase):
    """Un campo facoltativo nel database non deve diventare obbligatorio nell'API.

    Succede quando un campo entra in una regola di unicità senza un valore
    predefinito: l'API lo pretende anche se la schermata non lo mostra
    (era il caso della partita IVA nel caricamento delle fatture).
    """

    def test_optional_model_fields_stay_optional_in_the_api(self):
        problems = []
        for model in apps.get_models():
            if model._meta.app_label not in APPS:
                continue
            try:
                serializer = serializer_for(model)()
            except Exception:
                continue
            for name, field in serializer.fields.items():
                if field.read_only or not field.required:
                    continue
                try:
                    model_field = model._meta.get_field(field.source)
                except Exception:
                    continue
                if getattr(model_field, "blank", False) or getattr(model_field, "null", False):
                    problems.append(f"{model.__name__}.{name}")
        self.assertEqual(problems, [], "Campi facoltativi resi obbligatori dall'API: " + ", ".join(problems))
