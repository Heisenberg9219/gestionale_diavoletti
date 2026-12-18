from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.test import TestCase
from rest_framework.test import APIClient

from .models import BusinessDocument, DocumentType


class DocumentCreateApiTests(TestCase):
    """Caricamento di una fattura da Documenti e OCR: bastano i campi della schermata."""

    def setUp(self):
        user = get_user_model().objects.create_user(email="doc-owner@example.com", password="test-password")
        user.groups.add(Group.objects.get_or_create(name="Titolare")[0])
        self.client = APIClient()
        self.client.force_authenticate(user)
        self.invoice_type = DocumentType.objects.create(code="DOC_API_FA", name="Fattura test", direction="INCOMING")

    def create(self, **extra):
        payload = {
            "document_type": str(self.invoice_type.pk),
            "direction": "INCOMING",
            "status": "DRAFT",
            "number": "15814",
            "document_date": "2026-12-17",
            "title": "MELBY",
            "taxable_amount": "0.00",
            "tax_amount": "0.00",
            "total_amount": "0.00",
            "counterparty_name": "F.LLI CAMPAGNOLO",
            **extra,
        }
        return self.client.post("/api/v1/documents/documents/", payload, format="json")

    def test_invoice_without_vat_number_is_accepted(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["counterparty_vat_number"], "")

    def test_same_number_from_another_supplier_is_accepted(self):
        self.assertEqual(self.create().status_code, 201)
        response = self.create(counterparty_name="ALTRO FORNITORE")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(BusinessDocument.objects.filter(number="15814").count(), 2)

    def test_same_invoice_twice_is_refused_with_a_clear_message(self):
        self.assertEqual(self.create().status_code, 201)
        response = self.create()
        self.assertEqual(response.status_code, 400)
        self.assertNotIn("vincolo", response.data["error"]["message"])

    def test_same_number_after_cancellation_is_accepted(self):
        first = self.create()
        BusinessDocument.objects.filter(pk=first.data["id"]).update(status=BusinessDocument.Status.CANCELLED)
        self.assertEqual(self.create().status_code, 201)

    def test_duplicate_message_is_shown_as_written(self):
        self.create()
        message = self.create().data["error"]["message"]
        self.assertIn("esiste già una fattura test n. 15814 di f.lli campagnolo", message.lower())
        self.assertNotIn("Inserisci un numero valido", message)
