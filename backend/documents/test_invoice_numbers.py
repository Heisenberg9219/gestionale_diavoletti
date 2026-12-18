"""Numeri delle fatture ricevute: due fornitori possono usare lo stesso numero,
ma la stessa fattura dello stesso fornitore non si carica due volte."""

from copy import deepcopy
from datetime import date

from django.core.exceptions import ValidationError

from documents.models import BusinessDocument, DocumentAttachment, DocumentOcrAnalysis
from documents.services import cancel_document, import_ocr_review_to_inventory, save_ocr_review
from inventory.models import StockMovement
from suppliers.models import Supplier

from .test_ocr_inventory import OcrInventoryTests


class InvoiceNumberTests(OcrInventoryTests):
    def second_invoice(self, *, supplier, sku, name):
        document = BusinessDocument.objects.create(
            document_type=self.document.document_type, direction="INCOMING", document_date=date(2026, 9, 2),
            title="Fattura 2", created_by=self.user,
        )
        attachment = DocumentAttachment.objects.create(
            document=document, file="documents/second.pdf", original_name="second.pdf", uploaded_by=self.user
        )
        analysis = DocumentOcrAnalysis.objects.create(
            attachment=attachment, provider="AZURE_DOCUMENT_INTELLIGENCE", status="SUCCEEDED", proposed_data={"items": []}
        )
        review = deepcopy(self.review)
        review["supplier"] = str(supplier.pk)
        review["items"][0]["new_product"].update(sku=sku, name=name, barcode="")
        save_ocr_review(attachment=attachment, analysis_id=analysis.pk, review=review)
        return attachment, analysis

    def load_first(self):
        self.save()
        self.run_import()

    def test_same_number_from_another_supplier_is_allowed(self):
        self.load_first()
        other = Supplier.objects.create(code="OCR-S2", business_name="Altro fornitore", vat_number="IT01234567890")
        attachment, analysis = self.second_invoice(supplier=other, sku="OCR-NEW-2", name="Maglia bosco")
        receipt = import_ocr_review_to_inventory(attachment=attachment, analysis_id=analysis.pk, imported_by=self.user)
        self.assertEqual(receipt.status, "CONFIRMED")
        self.assertEqual(BusinessDocument.objects.filter(number="FA-2026-1").count(), 2)

    def test_same_invoice_same_supplier_is_blocked_with_clear_message(self):
        self.load_first()
        movements = StockMovement.objects.count()
        attachment, analysis = self.second_invoice(supplier=self.supplier, sku="OCR-NEW-2", name="Maglia bosco")
        with self.assertRaises(ValidationError) as raised:
            import_ocr_review_to_inventory(attachment=attachment, analysis_id=analysis.pk, imported_by=self.user)
        message = " ".join(raised.exception.messages)
        self.assertIn("FA-2026-1", message)
        self.assertIn("già stata caricata", message)
        self.assertNotIn("vincolo", message)
        self.assertEqual(StockMovement.objects.count(), movements)

    def test_cancelled_document_does_not_block_the_number(self):
        self.load_first()
        old = BusinessDocument.objects.get(number="FA-2026-1")
        BusinessDocument.objects.filter(pk=old.pk).update(status="CANCELLED")
        other = Supplier.objects.get(pk=self.supplier.pk)
        attachment, analysis = self.second_invoice(supplier=other, sku="OCR-NEW-2", name="Maglia bosco")
        # Il carico precedente è ancora confermato: va bloccato lo stesso dal controllo sui carichi.
        with self.assertRaises(ValidationError):
            import_ocr_review_to_inventory(attachment=attachment, analysis_id=analysis.pk, imported_by=self.user)
