import { useEffect, useRef, useState } from "react";
import {
  Banknote,
  Barcode,
  CreditCard,
  Minus,
  Percent,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import { request } from "../api";
import { askConfirm } from "../components/Dialogs";
import { notify } from "../components/Toasts";
import "../new-sale.css";

const euro = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const list = (payload) => payload.results || payload || [];
const decimal = (value) => Number(String(value).replace(",", "."));
// Percentuale valida: maggiore di 0, al massimo 100, fino a due decimali.
const parsePercentage = (value) => {
  const text = String(value ?? "").trim();
  if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(text)) return null;
  const number = decimal(text);
  return number > 0 && number <= 100 ? number : null;
};
const formatPercentage = (value) => Number(value).toLocaleString("it-IT", { maximumFractionDigits: 2 });
const paymentLabels = {
  CASH: "Contanti",
  CARD: "Carta",
  OTHER: "Altro",
  GIFT_CARD: "Gift card",
  STORE_CREDIT: "Buono reso",
};

// Importi tondi proposti per i contanti: esatto e le banconote più vicine sopra il dovuto.
function quickCashAmounts(due) {
  if (!Number.isFinite(due) || due <= 0) return [];
  const options = [
    due,
    Math.ceil(due / 5) * 5,
    Math.ceil(due / 10) * 10,
    Math.ceil(due / 20) * 20,
    Math.ceil(due / 50) * 50,
    Math.ceil(due / 100) * 100,
  ];
  return [...new Set(options.map((value) => Math.round(value * 100) / 100))].slice(0, 5);
}

// Nome dell'articolo di una riga già salvata (vendita ripresa o modificata).
const lineLabel = (line) =>
  [line.product_name_snapshot, [line.color_snapshot, line.size_snapshot].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(" · ") ||
  line.sku_snapshot ||
  "Articolo";

export default function NewSalePage({
  onNavigate,
  exchangeCredit,
  onClearExchange,
  onSetExchange,
  saleAction,
  onConsumeSaleAction,
  initialQuery,
  onConsumeQuery,
}) {
  const [session, setSession] = useState(null);
  const [register, setRegister] = useState(null);
  const [sale, setSale] = useState(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchMore, setSearchMore] = useState(false);
  const productRequest = useRef(0);
  const productTimer = useRef(null);
  const paymentPanelRef = useRef(null);
  const [paymentFocus, setPaymentFocus] = useState(0);
  const [labels, setLabels] = useState({});
  const [message, setMessage] = useState("");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [splitPayment, setSplitPayment] = useState(false);
  const [splitCash, setSplitCash] = useState("0.00");
  const [splitCard, setSplitCard] = useState("0.00");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [roundedTotal, setRoundedTotal] = useState("");
  const [totalDiscount, setTotalDiscount] = useState("");
  const [lineDiscountEditing, setLineDiscountEditing] = useState(null);
  const [lineDiscountValue, setLineDiscountValue] = useState("");
  const [lineDiscountSaving, setLineDiscountSaving] = useState(false);
  const [cashReceived, setCashReceived] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [paying, setPaying] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customers, setCustomers] = useState([]);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerError, setCustomerError] = useState("");
  const [customerMore, setCustomerMore] = useState(false);
  const [customerSaving, setCustomerSaving] = useState(false);
  const customerRequest = useRef(0);
  const customerTimer = useRef(null);
  const customerSubmitting = useRef(false);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [giftListOpen, setGiftListOpen] = useState(false);
  const [giftLists, setGiftLists] = useState([]);
  const [selectedGiftList, setSelectedGiftList] = useState(null);
  const [giftItems, setGiftItems] = useState([]);
  const [giftLoading, setGiftLoading] = useState(false);
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherOptions, setVoucherOptions] = useState([]);
  const [voucherDropdown, setVoucherDropdown] = useState(false);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherSearchError, setVoucherSearchError] = useState("");
  const [voucherMore, setVoucherMore] = useState(false);
  const voucherRequest = useRef(0);
  const [exchangeApplied, setExchangeApplied] = useState(false);
  const [voucherMessage, setVoucherMessage] = useState("");
  const [reservedPrompt, setReservedPrompt] = useState(null);
  const [reservedChoice, setReservedChoice] = useState("");
  const [reservedError, setReservedError] = useState("");
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const inputRef = useRef(null);

  useEffect(() => {
    Promise.all([request("/sales/sessions/"), request("/sales/registers/")])
      .then(([sessions, registers]) => {
        const open = list(sessions).find((item) => item.status === "OPEN");
        setSession(open || null);
        setRegister(list(registers).find((item) => item.id === open?.cash_register) || null);
      })
      .catch(() =>
        setMessage(
          "Non è stato possibile verificare la sessione di cassa. Controlla la connessione e ricarica la pagina.",
        ),
      )
      .finally(() => setCheckingSession(false));
  }, []);

  // Vendita ripresa dallo storico (aperta) o vendita conclusa da modificare:
  // appena la cassa è pronta si carica nel carrello.
  useEffect(() => {
    if (!saleAction || !session) return;
    const { type, sale: target } = saleAction;
    onConsumeSaleAction?.();
    const body = JSON.stringify({ cash_session: session.id });
    (type === "edit"
      ? request(`/sales/sales/${target.id}/start-edit/`, { method: "POST", body })
      : request(`/sales/sales/${target.id}/resume/`, { method: "POST", body })
    )
      .then((loaded) => {
        setSale(loaded);
        setSelectedCustomer(
          loaded.customer ? { id: loaded.customer, full_name: loaded.customer_name } : null,
        );
        if (loaded.exchange) {
          const credit = loaded.exchange;
          onSetExchange?.({
            voucherId: credit.voucher_id,
            code: credit.voucher_code,
            amount: Number(credit.credit_amount),
            returnNumber: credit.return_number,
            editOf: { id: credit.original_sale, number: credit.original_number },
            saleId: loaded.id,
          });
          setExchangeApplied((loaded.payments || []).some((payment) => payment.method === "STORE_CREDIT"));
          setMessage(
            `Stai modificando la vendita ${credit.original_number}: togli o aggiungi articoli, poi vai al pagamento.`,
          );
        } else {
          setMessage("Vendita ripresa: puoi aggiungere o togliere articoli e incassarla.");
        }
        inputRef.current?.focus();
      })
      .catch((error) => setMessage(`Impossibile aprire la vendita: ${error.message}`));
  }, [saleAction, session]);

  const editing = exchangeCredit?.editOf && sale && exchangeCredit.saleId === sale.id;

  function exchangeDifference() {
    const total = Number(sale?.final_total_amount || 0);
    const credit = Number(exchangeCredit.amount);
    const difference = Math.round((total - credit) * 100) / 100;
    return (
      <span className="exchange-difference-row">
        <b className="exchange-difference">
          Nuova spesa {euro.format(total)} − credito {euro.format(credit)}:{" "}
          {difference > 0
            ? `la cliente paga ${euro.format(difference)}`
            : difference < 0
              ? `restano ${euro.format(-difference)} sul buono`
              : "niente da pagare"}
        </b>
      </span>
    );
  }

  async function cancelEdit() {
    const ok = await askConfirm(
      `Annullare la modifica? La vendita ${exchangeCredit.editOf.number} torna com'era e gli articoli tornano venduti.`,
      { confirmLabel: "Annulla modifica" },
    );
    if (!ok) return;
    try {
      await request(`/sales/sales/${sale.id}/cancel-edit/`, { method: "POST", body: JSON.stringify({}) });
      setSale(null);
      setSelectedCustomer(null);
      setPaymentOpen(false);
      setExchangeApplied(false);
      onClearExchange?.();
      setMessage(`Modifica annullata: la vendita ${exchangeCredit.editOf.number} è tornata com'era.`);
    } catch (error) {
      setMessage(`Impossibile annullare la modifica: ${error.message}`);
    }
  }

  // La cliente riporta tutto e non prende niente: resta solo il reso, con il credito sul buono.
  async function finishAsReturnOnly() {
    const ok = await askConfirm(
      `La cliente non prende niente: il credito di ${euro.format(exchangeCredit.amount)} resta sul buono ${exchangeCredit.code} da consegnarle.`,
      { confirmLabel: "Conferma" },
    );
    if (!ok) return;
    try {
      await request(`/sales/sales/${sale.id}/cancel/`, {
        method: "POST",
        body: JSON.stringify({ reason: "Modifica vendita: la cliente ha reso tutto" }),
      });
      const done = `Reso registrato: il credito di ${euro.format(exchangeCredit.amount)} resta sul buono ${exchangeCredit.code}, consegnalo alla cliente.`;
      setSale(null);
      setSelectedCustomer(null);
      setPaymentOpen(false);
      setExchangeApplied(false);
      onClearExchange?.();
      setMessage(done);
      notify(done);
    } catch (error) {
      setMessage(`Operazione non riuscita: ${error.message}`);
    }
  }

  // Il pagamento resta aperto accanto al carrello e si aggiorna quando cambia il totale.
  const lineCount = sale?.lines?.length || 0;
  const saleTotal = sale?.final_total_amount;
  useEffect(() => {
    if (!lineCount) {
      setPaymentOpen(false);
      return;
    }
    if (!paying) openPayment({ auto: true });
  }, [lineCount, saleTotal]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "F4") {
        event.preventDefault();
        if (session && register) openCustomerPicker();
      } else if (event.key === "F8") {
        event.preventDefault();
        if (!lineCount || paying) return;
        if (paymentOpen) payNow();
        else openPayment();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // F2 da qualsiasi pagina riporta il cursore sul campo di scansione.
  useEffect(() => {
    const focusScan = () => inputRef.current?.focus();
    window.addEventListener("diavoletti:focus-scan", focusScan);
    return () => window.removeEventListener("diavoletti:focus-scan", focusScan);
  }, []);

  // Articolo scelto dalla ricerca globale (Ctrl K → Vendi).
  useEffect(() => {
    if (!initialQuery || !session || !register) return;
    setQuery(initialQuery);
    onConsumeQuery?.();
    inputRef.current?.focus();
  }, [initialQuery, session, register, onConsumeQuery]);

  async function ensureSale() {
    if (sale) return sale;
    const created = await request("/sales/sales/", {
      method: "POST",
      body: JSON.stringify({
        location: register.location,
        cash_session: session.id,
        customer: selectedCustomer?.id || null,
      }),
    });
    setSale(created);
    return created;
  }

  useEffect(() => {
    if (!query.trim()) {
      setMatches([]);
      setSearchLoading(false);
      setSearchError("");
      setSearchMore(false);
      return;
    }
    productTimer.current = setTimeout(() => searchProducts(query), 250);
    return () => {
      clearTimeout(productTimer.current);
      productRequest.current += 1;
    };
  }, [query]);

  async function searchProducts(value, addSingle = false) {
    clearTimeout(productTimer.current);
    const requestId = ++productRequest.current;
    setSearchLoading(true);
    setSearchError("");
    setMatches([]);
    setSearchMore(false);
    try {
      const result = await request(
        `/catalog/variants/?search=${encodeURIComponent(value.trim())}&stock_scope=all`,
      );
      if (requestId !== productRequest.current) return;
      const found = list(result);
      setMatches(found);
      setSearchMore(Boolean(result.next));
      if (addSingle && found.length === 1 && !result.next) {
        if (
          found[0].stock_quantity <=
          (sale?.lines?.find((line) => line.variant === found[0].id)?.quantity || 0)
        )
          setMessage("Nessun altro pezzo disponibile nei magazzini.");
        else await addVariant(found[0]);
      }
    } catch {
      if (requestId === productRequest.current) setSearchError("Ricerca articoli non disponibile. Riprova.");
    } finally {
      if (requestId === productRequest.current) setSearchLoading(false);
    }
  }
  async function search(event) {
    event?.preventDefault();
    if (!query.trim()) return;
    setMessage("");
    await searchProducts(query, true);
  }

  async function addVariant(variant, pending = null) {
    if (addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    setReservedError("");
    setMessage("");
    try {
      const currentSale = pending?.sale || (await ensureSale());
      const existing = currentSale.lines?.find((line) => line.variant === variant.id);
      const previous = pending?.previous ?? (existing?.quantity || 0);
      const result = await request(`/sales/sales/${currentSale.id}/add-with-gift-check/`, {
        method: "POST",
        body: JSON.stringify({
          variant: variant.id,
          quantity: previous + 1,
          previous_quantity: previous,
          ...(pending ? { release_item: reservedChoice } : {}),
        }),
      });
      if (result.confirmation_required) {
        setReservedPrompt({ variant, sale: currentSale, previous, lists: result.lists });
        setReservedChoice(result.lists.length === 1 ? result.lists[0].item : "");
        return;
      }
      setReservedPrompt(null);
      const refreshed = await request(`/sales/sales/${currentSale.id}/`);
      setSale(refreshed);
      setLabels((current) => ({
        ...current,
        [variant.id]: variant.product_name
          ? `${variant.product_name} · ${variant.color_name || ""} ${variant.size_label || ""}`.trim()
          : current[variant.id] || variant.sku || "Articolo",
      }));
      setMatches([]);
      setQuery("");
      inputRef.current?.focus();
    } catch (err) {
      if (pending) setReservedError(err.message);
      else setMessage(err.message);
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  async function changeQuantity(line, delta) {
    if (addingRef.current) return;
    if (delta > 0 && !line.gift_list_item) return addVariant({ id: line.variant, sku: line.sku_snapshot });
    if (line.quantity + delta < 1) return removeLine(line);
    try {
      await request(`/sales/sales/${sale.id}/set-line/`, {
        method: "POST",
        body: JSON.stringify({
          variant: line.variant,
          quantity: line.quantity + delta,
          gift_list_item: line.gift_list_item || null,
        }),
      });
      setSale(await request(`/sales/sales/${sale.id}/`));
    } catch (err) {
      setMessage(err.message);
    }
  }
  function openLineDiscount(line) {
    setLineDiscountEditing(line.id);
    setLineDiscountValue(
      line.manual_discount_percentage ? formatPercentage(line.manual_discount_percentage) : "",
    );
  }
  async function saveLineDiscount(line, value) {
    let percentage = null;
    if (value !== null) {
      percentage = parsePercentage(value);
      if (percentage === null)
        return setMessage("Inserisci uno sconto tra 0,01% e 100%, con al massimo due decimali.");
    }
    setLineDiscountSaving(true);
    try {
      await request(`/sales/sales/${sale.id}/set-line/`, {
        method: "POST",
        body: JSON.stringify({
          variant: line.variant,
          quantity: line.quantity,
          gift_list_item: line.gift_list_item || null,
          discount_percentage: percentage === null ? null : percentage.toFixed(2),
        }),
      });
      setSale(await request(`/sales/sales/${sale.id}/`));
      setLineDiscountEditing(null);
      setLineDiscountValue("");
      setMessage(
        percentage === null
          ? "Sconto rimosso dall'articolo."
          : `Sconto del ${formatPercentage(percentage)}% applicato all'articolo.`,
      );
    } catch (err) {
      setMessage(`Impossibile applicare lo sconto: ${err.message}`);
    } finally {
      setLineDiscountSaving(false);
    }
  }
  async function removeLine(line) {
    try {
      await request(`/sales/sales/${sale.id}/remove-line/`, {
        method: "POST",
        body: JSON.stringify({ line: line.id, reason: "Articolo rimosso dal carrello" }),
      });
      setSale(await request(`/sales/sales/${sale.id}/`));
      setMessage("Articolo rimosso dal carrello.");
    } catch (err) {
      setMessage(`Impossibile rimuovere l'articolo: ${err.message}`);
    }
  }
  useEffect(() => {
    if (!customerOpen) return;
    setCustomerLoading(true);
    setCustomerError("");
    setCustomers([]);
    setCustomerMore(false);
    customerTimer.current = setTimeout(() => searchCustomers(customerQuery), 250);
    return () => {
      clearTimeout(customerTimer.current);
      customerRequest.current += 1;
    };
  }, [customerOpen, customerQuery]);

  async function searchCustomers(value = customerQuery) {
    clearTimeout(customerTimer.current);
    const requestId = ++customerRequest.current;
    setCustomerLoading(true);
    setCustomerError("");
    setCustomers([]);
    setCustomerMore(false);
    try {
      const result = await request(
        `/customers/customers/?search=${encodeURIComponent(value.trim())}&ordering=last_name,first_name&page_size=50`,
      );
      if (requestId === customerRequest.current) {
        setCustomers(list(result));
        setCustomerMore(Boolean(result.next));
      }
    } catch (error) {
      if (requestId === customerRequest.current)
        setCustomerError(`Ricerca clienti non disponibile: ${error.message}`);
    } finally {
      if (requestId === customerRequest.current) setCustomerLoading(false);
    }
  }
  async function selectCustomer(customer) {
    if (customerSubmitting.current) return;
    customerSubmitting.current = true;
    setCustomerSaving(true);
    setCustomerError("");
    try {
      if (sale)
        setSale(
          await request(`/sales/sales/${sale.id}/set-customer/`, {
            method: "POST",
            body: JSON.stringify({ customer: customer.id }),
          }),
        );
      setSelectedCustomer(customer);
      setCustomerOpen(false);
      setMessage(`Cliente associato: ${customer.full_name}.`);
    } catch (error) {
      setCustomerError(`Impossibile associare il cliente: ${error.message}`);
    } finally {
      customerSubmitting.current = false;
      setCustomerSaving(false);
    }
  }
  async function openGiftLists() {
    setGiftListOpen(true);
    setSelectedGiftList(null);
    setGiftItems([]);
    setGiftLoading(true);
    try {
      setGiftLists(list(await request("/gift-lists/lists/?status=OPEN&mode=PRODUCTS")));
    } catch (error) {
      setMessage(`Impossibile caricare le liste regalo: ${error.message}`);
    } finally {
      setGiftLoading(false);
    }
  }
  async function selectGiftList(giftList) {
    setSelectedGiftList(giftList);
    setGiftLoading(true);
    try {
      const [items, variants] = await Promise.all([
        request(`/gift-lists/items/?gift_list=${giftList.id}`),
        request("/catalog/variants/?page_size=200"),
      ]);
      const variantsById = Object.fromEntries(list(variants).map((variant) => [variant.id, variant]));
      setGiftItems(list(items).map((item) => ({ ...item, variant_data: variantsById[item.variant] })));
    } catch (error) {
      setMessage(`Impossibile caricare gli articoli della lista: ${error.message}`);
    } finally {
      setGiftLoading(false);
    }
  }
  async function addGiftItem(item) {
    const quantity = Number(item.reserved_quantity || 0) - Number(item.purchased_quantity || 0);
    if (quantity < 1) return setMessage("Questa riga della lista è già stata acquistata.");
    try {
      const currentSale = await ensureSale();
      const existing = currentSale.lines?.find((line) => line.variant === item.variant);
      await request(`/sales/sales/${currentSale.id}/set-line/`, {
        method: "POST",
        body: JSON.stringify({
          variant: item.variant,
          quantity: (existing?.quantity || 0) + quantity,
          gift_list_item: item.id,
        }),
      });
      setSale(await request(`/sales/sales/${currentSale.id}/`));
      setLabels((current) => ({
        ...current,
        [item.variant]:
          `${item.variant_data?.product_name || "Articolo lista"} · ${item.variant_data?.color_name || ""} ${item.variant_data?.size_label || ""}`.trim(),
      }));
      setMessage(`Articolo della lista ${selectedGiftList.code} aggiunto al carrello.`);
    } catch (error) {
      setMessage(`Impossibile aggiungere l'articolo della lista: ${error.message}`);
    }
  }

  const paymentTotal = (currentSale) =>
    Number(currentSale?.final_total_amount || 0) -
    (currentSale?.payments || []).reduce((total, payment) => total + Number(payment.amount || 0), 0);
  useEffect(() => {
    if (!paymentOpen || !voucherDropdown) return;
    const requestId = ++voucherRequest.current;
    setVoucherLoading(true);
    setVoucherOptions([]);
    setVoucherSearchError("");
    setVoucherMore(false);
    const timer = setTimeout(async () => {
      try {
        const result = await request(
          `/vouchers/vouchers/?search=${encodeURIComponent(voucherCode.trim())}&status=ACTIVE`,
        );
        if (requestId !== voucherRequest.current) return;
        setVoucherOptions(
          list(result).filter(
            (item) =>
              item.status === "ACTIVE" &&
              Number(item.current_balance) > 0 &&
              new Date(item.expires_at).getTime() > Date.now(),
          ),
        );
        setVoucherMore(Boolean(result.next));
      } catch (error) {
        if (requestId === voucherRequest.current) setVoucherSearchError(error.message);
      } finally {
        if (requestId === voucherRequest.current) setVoucherLoading(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      voucherRequest.current += 1;
    };
  }, [paymentOpen, voucherDropdown, voucherCode]);
  async function openPayment({ auto = false } = {}) {
    try {
      const currentSale = await request(`/sales/sales/${sale.id}/`);
      const remaining = Math.max(0, paymentTotal(currentSale));
      setRoundedTotal(Number(currentSale.final_total_amount).toFixed(2));
      setTotalDiscount("");
      setVoucherMessage("");
      setVoucherDropdown(false);
      setSplitPayment(false);
      setSale(currentSale);
      setPaymentMethod("CASH");
      setPaymentAmount(remaining.toFixed(2));
      setCashReceived(remaining.toFixed(2));
      setPaymentReference("");
      setPaymentError("");
      setPaymentOpen(true);
      // Il credito del cambio si applica quando si sceglie di pagare, non a ogni articolo aggiunto.
      if (!auto && exchangeCredit?.code && !exchangeApplied && remaining > 0)
        await applyVoucher(exchangeCredit.code, currentSale);
      // Aperto a mano (pulsante o F8): porta il pannello in vista, anche su schermi bassi.
      if (!auto) setPaymentFocus((count) => count + 1);
    } catch (error) {
      setMessage(`Impossibile preparare il pagamento: ${error.message}`);
    }
  }

  function showPaymentPanel() {
    const panel = paymentPanelRef.current;
    if (!panel) return;
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    panel.querySelector(".checkout-dialog")?.scrollTo({ top: 0 });
    panel.querySelector("footer .primary-action")?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (paymentFocus) showPaymentPanel();
  }, [paymentFocus]);

  // Pulsante principale del pagamento (anche con F8).
  async function payNow() {
    if (paying || !sale) return;
    if (exchangeCredit?.code && !exchangeApplied && Math.round(paymentTotal(sale) * 100) > 0) {
      await applyVoucher(exchangeCredit.code, sale);
      return;
    }
    if (Math.round(paymentTotal(sale) * 100) > 0) {
      if (splitPayment) await registerSplitPayment();
      else await registerPayment(true);
    } else await completePayment();
  }

  function openCustomerPicker() {
    setCustomerOpen(true);
    setCustomerQuery("");
    setCustomers([]);
    setCustomerLoading(true);
    setCustomerError("");
  }
  async function applyVoucher(codeArg, saleArg) {
    const baseSale = saleArg || sale;
    setVoucherDropdown(false);
    const code = (typeof codeArg === "string" ? codeArg : voucherCode).trim().toUpperCase();
    if (!code) return setVoucherMessage("Inserisci il codice del buono.");
    setPaying(true);
    try {
      const vouchers = list(
        await request(`/vouchers/vouchers/?search=${encodeURIComponent(code)}&status=ACTIVE`),
      );
      const voucher = vouchers.find((item) => item.code?.toUpperCase() === code);
      if (!voucher) return setVoucherMessage("Buono non trovato o non utilizzabile.");
      const remaining = Math.max(0, paymentTotal(baseSale));
      await request(`/vouchers/vouchers/${voucher.id}/redeem/`, {
        method: "POST",
        body: JSON.stringify({ sale: baseSale.id, amount: remaining.toFixed(2) }),
      });
      const refreshed = await request(`/sales/sales/${baseSale.id}/`);
      const newRemaining = Math.max(0, paymentTotal(refreshed));
      setSale(refreshed);
      setPaymentAmount(newRemaining.toFixed(2));
      setCashReceived(newRemaining.toFixed(2));
      setVoucherCode("");
      if (exchangeCredit && code === exchangeCredit.code.toUpperCase()) setExchangeApplied(true);
      setVoucherMessage(
        `Buono applicato: ${euro.format(Math.min(Number(voucher.current_balance || 0), remaining))}.`,
      );
      setSplitCash(newRemaining.toFixed(2));
      setSplitCard("0.00");
    } catch (error) {
      setVoucherMessage(`Impossibile applicare il buono: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  // Sconto o arrotondamento anche dopo un pagamento (es. il buono del cambio).
  // Se il nuovo totale scende sotto quanto pagato con un buono, il buono viene
  // tolto e riapplicato sul nuovo totale: quello che avanza resta sul buono.
  async function setTotalAfterPayments(total, reason) {
    const payments = sale.payments || [];
    const paid = payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    let removedVoucher = false;
    if (Math.round(total * 100) < Math.round(paid * 100)) {
      const voucherMethods = ["STORE_CREDIT", "GIFT_CARD"];
      if (payments.some((payment) => !voucherMethods.includes(payment.method)))
        throw new Error(
          `il nuovo totale (${euro.format(total)}) è inferiore a quanto già incassato in contanti o carta (${euro.format(
            paid,
          )}). Togli prima quel pagamento.`,
        );
      for (const payment of payments)
        await request(`/sales/sales/${sale.id}/remove-payment/`, {
          method: "POST",
          body: JSON.stringify({ payment: payment.id, reason: "Buono riapplicato dopo lo sconto" }),
        });
      removedVoucher = true;
    }
    let updated = await request(`/sales/sales/${sale.id}/set-total/`, {
      method: "POST",
      body: JSON.stringify({ final_total_amount: total.toFixed(2), reason }),
    });
    if (removedVoucher) {
      if (exchangeCredit?.code) {
        setExchangeApplied(false);
        await applyVoucher(exchangeCredit.code, updated);
        updated = await request(`/sales/sales/${sale.id}/`);
      } else setVoucherMessage("Il buono è stato tolto: riapplicalo sul nuovo totale.");
    }
    return updated;
  }
  async function applyTotalDiscount() {
    const percentage = parsePercentage(totalDiscount);
    if (percentage === null)
      return setPaymentError("Inserisci uno sconto tra 0,01% e 100%, con al massimo due decimali.");
    // Lo sconto si calcola sul totale degli articoli (già scontati riga per riga),
    // poi il risultato si può ancora arrotondare.
    const base = Math.round(Number(sale.calculated_total_amount || 0) * 100);
    const discounted = Math.round((base * (100 - percentage)) / 100) / 100;
    setPaying(true);
    setPaymentError("");
    try {
      const updated = await setTotalAfterPayments(
        discounted,
        `Sconto ${formatPercentage(percentage)}% sul totale`,
      );
      setSale(updated);
      setRoundedTotal(Number(updated.final_total_amount).toFixed(2));
      const remaining = Math.max(0, paymentTotal(updated)).toFixed(2);
      setPaymentAmount(remaining);
      setCashReceived(remaining);
      setSplitCash(remaining);
      setSplitCard("0.00");
    } catch (error) {
      setPaymentError(`Impossibile applicare lo sconto: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  async function applyRounding() {
    const value = roundedTotal.trim();
    const total = Number(value.replace(",", "."));
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(value) || !Number.isFinite(total) || total < 0) {
      return setPaymentError("Inserisci un totale arrotondato valido, con al massimo due decimali.");
    }
    setPaying(true);
    setPaymentError("");
    try {
      // Se è già stato applicato uno sconto % sul totale, la motivazione lo conserva.
      const previous = sale.manual_override_reason || "";
      const discountReason = previous.startsWith("Sconto") ? previous.replace(/ \+ arrotondamento$/, "") : "";
      const reason = discountReason ? `${discountReason} + arrotondamento` : "Arrotondamento al pagamento";
      const updated = await setTotalAfterPayments(total, reason);
      setSale(updated);
      setRoundedTotal(Number(updated.final_total_amount).toFixed(2));
      const remaining = Math.max(0, paymentTotal(updated)).toFixed(2);
      setPaymentAmount(remaining);
      setCashReceived(remaining);
      setSplitCash(remaining);
      setSplitCard("0.00");
    } catch (error) {
      setPaymentError(`Impossibile applicare l'arrotondamento: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  // Dopo la conferma (da qualunque pulsante): svuota il carrello e, se era un
  // cambio o una modifica, dice quanto resta sul buono e chiude il cambio.
  async function afterConfirmed(confirmed) {
    setPaymentOpen(false);
    setSale(null);
    if (exchangeCredit?.editOf) setSelectedCustomer(null);
    setLabels({});
    let doneMessage = `Vendita ${confirmed.number} registrata correttamente.`;
    if (exchangeCredit) {
      const voucher = await request(`/vouchers/vouchers/${exchangeCredit.voucherId}/`).catch(() => null);
      const left = Number(voucher?.current_balance || 0);
      const what = exchangeCredit.editOf ? "Modifica conclusa" : "Cambio concluso";
      doneMessage +=
        left > 0
          ? ` ${what}: restano ${euro.format(left)} sul buono ${exchangeCredit.code}, consegnalo al cliente.`
          : ` ${what}: credito del reso interamente utilizzato.`;
      setExchangeApplied(false);
      onClearExchange?.();
    }
    setMessage(doneMessage);
    notify(doneMessage);
    inputRef.current?.focus();
  }
  async function completePayment() {
    if (Math.round(paymentTotal(sale) * 100) > 0)
      return setPaymentError("Registra i pagamenti prima di concludere la vendita.");
    setPaying(true);
    setPaymentError("");
    try {
      const confirmed = await request(`/sales/sales/${sale.id}/confirm/`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await afterConfirmed(confirmed);
    } catch (error) {
      setPaymentError(`Vendita non conclusa: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  async function removePayment(payment) {
    if (
      !(await askConfirm(
        `Rimuovere il pagamento di ${euro.format(Number(payment.amount))}? Questa operazione rimuove la registrazione; eventuali contanti o pagamenti con carta vanno restituiti separatamente.`,
      ))
    )
      return;
    setPaying(true);
    setPaymentError("");
    try {
      const updated = await request(`/sales/sales/${sale.id}/remove-payment/`, {
        method: "POST",
        body: JSON.stringify({ payment: payment.id, reason: "Pagamento rimosso dalla cassa" }),
      });
      setSale(updated);
      const remaining = Math.max(0, paymentTotal(updated)).toFixed(2);
      setPaymentAmount(remaining);
      setCashReceived(remaining);
      setVoucherMessage("");
    } catch (error) {
      setPaymentError(`Impossibile rimuovere il pagamento: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  async function cancelSale() {
    if (sale.payments?.length) {
      await openPayment();
      setPaymentError("Rimuovi i pagamenti registrati, poi torna alla vendita e premi Annulla vendita.");
      return;
    }
    if (!(await askConfirm("Annullare questa vendita e svuotare il carrello?"))) return;
    setPaying(true);
    try {
      await request(`/sales/sales/${sale.id}/cancel/`, {
        method: "POST",
        body: JSON.stringify({ reason: "Vendita annullata dalla cassa" }),
      });
      setSale(null);
      setLabels({});
      setMessage("Vendita annullata.");
      inputRef.current?.focus();
    } catch (error) {
      setMessage(`Impossibile annullare la vendita: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  async function registerPayment(closeSale = false) {
    if (Math.round(decimal(roundedTotal) * 100) !== Math.round(Number(sale.final_total_amount) * 100))
      return setPaymentError(
        "Applica l'arrotondamento prima di incassare oppure ripristina il totale attuale.",
      );
    const amount = Number(String(paymentAmount).replace(",", "."));
    const received = Number(String(cashReceived).replace(",", "."));
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(paymentAmount.trim()) || !Number.isFinite(amount) || amount <= 0)
      return setPaymentError("Inserisci un importo positivo, con al massimo due decimali.");
    if (Math.round(amount * 100) > Math.round(paymentTotal(sale) * 100))
      return setPaymentError("L'importo supera il residuo da pagare.");
    if (closeSale && Math.round(amount * 100) !== Math.round(paymentTotal(sale) * 100))
      return setPaymentError("L'importo deve coprire esattamente il totale residuo.");
    if (
      paymentMethod === "CASH" &&
      (!/^\d+(?:[.,]\d{1,2})?$/.test(cashReceived.trim()) || !Number.isFinite(received) || received < amount)
    )
      return setPaymentError(
        "Indica i contanti ricevuti, almeno pari all'importo da registrare e con al massimo due decimali.",
      );
    setPaying(true);
    setPaymentError("");
    try {
      const payment = await request(`/sales/sales/${sale.id}/add-payment/`, {
        method: "POST",
        body: JSON.stringify({
          method: paymentMethod,
          amount: amount.toFixed(2),
          cash_received_amount: paymentMethod === "CASH" ? received.toFixed(2) : undefined,
          transaction_reference: paymentReference,
        }),
      });
      const updated = { ...sale, payments: [...(sale.payments || []), payment] };
      setSale(updated);
      const remaining = Math.max(0, paymentTotal(updated)).toFixed(2);
      setPaymentAmount(remaining);
      setCashReceived(remaining);
      setPaymentReference("");
      if (closeSale && Math.round(paymentTotal(updated) * 100) === 0) {
        const confirmed = await request(`/sales/sales/${sale.id}/confirm/`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        await afterConfirmed(confirmed);
      }
    } catch (error) {
      setPaymentError(`Pagamento non completato: ${error.message}`);
    } finally {
      setPaying(false);
    }
  }
  async function registerSplitPayment() {
    if (Math.round(decimal(roundedTotal) * 100) !== Math.round(Number(sale.final_total_amount) * 100))
      return setPaymentError(
        "Applica l'arrotondamento prima di incassare oppure ripristina il totale attuale.",
      );
    const valid = (value) => /^\d+(?:[.,]\d{1,2})?$/.test(value.trim());
    const cash = decimal(splitCash),
      card = decimal(splitCard),
      received = decimal(cashReceived);
    if (!valid(splitCash) || !valid(splitCard))
      return setPaymentError("Inserisci importi validi con al massimo due decimali.");
    if (Math.round(cash * 100) + Math.round(card * 100) !== Math.round(paymentTotal(sale) * 100))
      return setPaymentError(
        "Contanti e carta devono coprire esattamente il residuo del totale, incluso l'arrotondamento applicato.",
      );
    if (cash > 0 && (!valid(cashReceived) || received < cash))
      return setPaymentError("I contanti ricevuti devono coprire la quota in contanti.");
    setPaying(true);
    setPaymentError("");
    let updated = sale;
    try {
      for (const [method, amount] of [
        ["CASH", cash],
        ["CARD", card],
      ]) {
        if (amount <= 0) continue;
        const payment = await request(`/sales/sales/${sale.id}/add-payment/`, {
          method: "POST",
          body: JSON.stringify({
            method,
            amount: amount.toFixed(2),
            cash_received_amount: method === "CASH" ? received.toFixed(2) : undefined,
          }),
        });
        updated = { ...updated, payments: [...(updated.payments || []), payment] };
        setSale(updated);
      }
      const confirmed = await request(`/sales/sales/${sale.id}/confirm/`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await afterConfirmed(confirmed);
    } catch (error) {
      const remaining = Math.max(0, paymentTotal(updated)).toFixed(2);
      setSplitCash("0.00");
      setSplitCard(remaining);
      setPaymentAmount(remaining);
      setCashReceived(remaining);
      setPaymentError(
        `Pagamento non completato: ${error.message}. I pagamenti già registrati sono nel riepilogo.`,
      );
    } finally {
      setPaying(false);
    }
  }

  if (checkingSession)
    return (
      <section className="new-sale-empty">
        <Barcode size={28} />
        <h2>Verifica della cassa…</h2>
      </section>
    );
  if (!session || !register)
    return (
      <section className="new-sale-empty">
        <Barcode size={28} />
        {message && <p className="pos-message">{message}</p>}
        <h2>Apri prima la cassa</h2>
        <p>Per iniziare una vendita è necessaria una sessione di cassa aperta.</p>
        <button className="primary-action" onClick={() => onNavigate("Cassa")}>
          Vai alla cassa
        </button>
      </section>
    );
  return (
    <section className="new-sale-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Cassa · {register.name}</p>
          <h2>Nuova vendita</h2>
          <span>Scansiona un barcode o cerca un articolo.</span>
        </div>
        <div className="sale-draft-badge">
          <ShoppingCart size={18} />
          {sale ? "Scontrino in corso" : "Scontrino vuoto"}
        </div>
      </div>
      {editing && (
        <div className="exchange-banner">
          <div>
            <strong>Modifica della vendita {exchangeCredit.editOf.number}</strong>
            <span>
              Credito {euro.format(exchangeCredit.amount)} (buono {exchangeCredit.code}): togli o aggiungi
              articoli, al pagamento il credito si applica da solo.
            </span>
            {exchangeDifference()}
          </div>
          {!sale.lines?.length && (
            <button type="button" className="secondary-action" onClick={finishAsReturnOnly}>
              Non prende niente
            </button>
          )}
          <button type="button" className="secondary-action" onClick={cancelEdit}>
            Annulla modifica
          </button>
        </div>
      )}
      {exchangeCredit && !editing && (
        <div className="exchange-banner">
          <div>
            <strong>Cambio dal reso {exchangeCredit.returnNumber}</strong>
            <span>
              Credito {euro.format(exchangeCredit.amount)} (buono {exchangeCredit.code})
              {exchangeApplied
                ? " già applicato al pagamento."
                : ": aggiungi i nuovi articoli, al pagamento viene applicato da solo."}{" "}
              Se il cambio non si conclude, il buono resta valido: consegnalo al cliente.
            </span>
            {sale?.lines?.length > 0 && exchangeDifference()}
          </div>
          <button
            type="button"
            className="secondary-action"
            onClick={() => {
              setExchangeApplied(false);
              onClearExchange?.();
            }}
          >
            Chiudi cambio
          </button>
        </div>
      )}
      <div className="pos-layout">
        <section className="pos-products">
          <form className="pos-search" onSubmit={search}>
            <Barcode size={21} />
            <input
              ref={inputRef}
              autoFocus
              aria-label="Cerca articolo per barcode, SKU o nome"
              value={query}
              onChange={(event) => {
                productRequest.current += 1;
                clearTimeout(productTimer.current);
                setMatches([]);
                setSearchError("");
                setSearchMore(false);
                setSearchLoading(Boolean(event.target.value.trim()));
                setQuery(event.target.value);
              }}
              placeholder="Scansiona barcode o cerca per SKU / nome"
            />
            <button aria-label="Cerca">
              <Search size={19} />
            </button>
          </form>
          {message && <p className="pos-message">{message}</p>}
          {searchLoading && (
            <p className="pos-message" role="status">
              Ricerca articoli…
            </p>
          )}
          {searchError && (
            <p className="pos-message" role="alert">
              {searchError}
            </p>
          )}
          {query.trim() && !searchLoading && !searchError && !matches.length && (
            <p className="pos-message">Nessun articolo trovato.</p>
          )}
          {searchMore && (
            <p className="pos-message">
              Continua a scrivere per restringere la ricerca: sono mostrati i primi risultati.
            </p>
          )}
          {matches.length > 0 && (
            <div className="product-matches">
              {matches.map((variant) => (
                <button
                  type="button"
                  disabled={
                    adding ||
                    variant.stock_quantity <=
                      (sale?.lines?.find((line) => line.variant === variant.id)?.quantity || 0)
                  }
                  key={variant.id}
                  onClick={() => addVariant(variant)}
                >
                  <div>
                    <strong>{variant.product_name}</strong>
                    <span>
                      {variant.sku} · {variant.color_name || ""} {variant.size_label || ""}
                    </span>
                    {variant.stock_quantity !== undefined && (
                      <span>
                        Giacenza totale magazzini: {variant.stock_quantity} · Nel carrello:{" "}
                        {sale?.lines?.find((line) => line.variant === variant.id)?.quantity || 0}
                      </span>
                    )}
                  </div>
                  <b>
                    {variant.stock_quantity <=
                    (sale?.lines?.find((line) => line.variant === variant.id)?.quantity || 0)
                      ? "Non disponibile"
                      : "Seleziona"}
                  </b>
                </button>
              ))}
            </div>
          )}
          <div className="shortcut-bar" aria-label="Tasti rapidi">
            <span>
              <kbd>F2</kbd>cerca articolo
            </span>
            <span>
              <kbd>F4</kbd>associa cliente
            </span>
            <span>
              <kbd>F8</kbd>incassa
            </span>
            <span>
              <kbd>Ctrl K</kbd>ricerca generale
            </span>
          </div>
          <div className="pos-hint">
            <Barcode size={19} />
            <span>
              Con uno scanner USB il codice viene inserito qui automaticamente: premi Invio per aggiungere
              l’articolo.
            </span>
          </div>
        </section>
        <aside className="receipt-panel">
          <div className="receipt-heading">
            <div>
              <p>Scontrino</p>
              <h3>{sale?.number || "Nuova vendita"}</h3>
            </div>
            <span>{sale?.lines?.length || 0} righe</span>
          </div>
          <div className="sale-tools">
            <button type="button" onClick={openCustomerPicker}>
              {selectedCustomer?.full_name || sale?.customer_name || "Associa cliente"}
            </button>
            <button type="button" onClick={openGiftLists}>
              Carica lista regalo
            </button>
          </div>
          <div className="receipt-lines">
            {sale?.lines?.length ? (
              sale.lines.map((line) => (
                <div className="receipt-line" key={line.id}>
                  <div>
                    <strong>{labels[line.variant] || lineLabel(line)}</strong>
                    <span>
                      {(() => {
                        const lineTotal =
                          Number(line.net_amount || 0) - Number(line.total_override_share || 0);
                        return line.manual_discount_percentage ? (
                          <>
                            <s>{euro.format(Number(line.gross_amount || 0))}</s> {euro.format(lineTotal)}{" "}
                            <em className="line-discount-badge">
                              -{formatPercentage(line.manual_discount_percentage)}%
                            </em>
                          </>
                        ) : (
                          euro.format(lineTotal)
                        );
                      })()}
                    </span>
                  </div>
                  <div className="quantity-control">
                    <button onClick={() => changeQuantity(line, -1)} aria-label="Diminuisci quantità">
                      <Minus size={15} />
                    </button>
                    <b>{line.quantity}</b>
                    <button onClick={() => changeQuantity(line, 1)} aria-label="Aumenta quantità">
                      <Plus size={15} />
                    </button>
                    <button
                      className={
                        line.manual_discount_percentage
                          ? "line-discount-toggle is-active"
                          : "line-discount-toggle"
                      }
                      onClick={() =>
                        lineDiscountEditing === line.id
                          ? setLineDiscountEditing(null)
                          : openLineDiscount(line)
                      }
                      aria-label="Sconto percentuale sull'articolo"
                      title="Sconto %"
                    >
                      <Percent size={14} />
                    </button>
                    <button
                      className="remove-sale-line"
                      onClick={() => removeLine(line)}
                      aria-label="Rimuovi articolo"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {lineDiscountEditing === line.id && (
                    <form
                      className="line-discount-editor"
                      onSubmit={(event) => {
                        event.preventDefault();
                        saveLineDiscount(line, lineDiscountValue);
                      }}
                    >
                      <label>
                        Sconto %
                        <input
                          autoFocus
                          inputMode="decimal"
                          value={lineDiscountValue}
                          disabled={lineDiscountSaving}
                          onChange={(event) => setLineDiscountValue(event.target.value)}
                          placeholder="Es. 10"
                        />
                      </label>
                      <button className="secondary-action" disabled={lineDiscountSaving}>
                        Applica
                      </button>
                      {line.manual_discount_percentage && (
                        <button
                          type="button"
                          className="secondary-action"
                          disabled={lineDiscountSaving}
                          onClick={() => saveLineDiscount(line, null)}
                        >
                          Rimuovi
                        </button>
                      )}
                    </form>
                  )}
                </div>
              ))
            ) : (
              <p className="receipt-empty">Lo scontrino è pronto. Aggiungi il primo articolo.</p>
            )}
          </div>
          <div className="receipt-total">
            <span>Totale</span>
            <strong>{euro.format(Number(sale?.final_total_amount || 0))}</strong>
          </div>
          <div className="receipt-actions">
            <button
              className="primary-action receipt-pay"
              disabled={!sale?.lines?.length}
              onClick={() => openPayment()}
            >
              Vai al pagamento
            </button>
            {sale && (
              <button
                type="button"
                className="secondary-action"
                disabled={paying || adding}
                onClick={cancelSale}
              >
                Annulla vendita
              </button>
            )}
          </div>
        </aside>
        {paymentOpen && (
          <aside
            ref={paymentPanelRef}
            className="payment-layer checkout-docked"
            aria-label="Pagamento vendita"
          >
            <section className="payment-dialog checkout-dialog">
              <header>
                <div>
                  <p className="eyebrow">Pagamento</p>
                  <h3>Incassa la vendita</h3>
                </div>
                <button
                  type="button"
                  aria-label="Chiudi"
                  disabled={paying}
                  onClick={() => setPaymentOpen(false)}
                >
                  <X size={20} />
                </button>
              </header>
              <div className="checkout-summary">
                <div>
                  <span>Totale vendita</span>
                  <strong>{euro.format(Number(sale?.final_total_amount || 0))}</strong>
                </div>
                <div>
                  <span>Già pagato</span>
                  <strong>
                    {euro.format((sale?.payments || []).reduce((sum, item) => sum + Number(item.amount), 0))}
                  </strong>
                </div>
                <div className="checkout-remaining">
                  <span>Residuo da pagare</span>
                  <strong>{euro.format(Math.max(0, paymentTotal(sale)))}</strong>
                </div>
              </div>
              {Number(sale?.manual_total_adjustment || 0) !== 0 && (
                <p className="payment-change">
                  {sale.manual_override_reason?.startsWith("Sconto")
                    ? sale.manual_override_reason
                    : "Arrotondamento applicato"}
                  : {Number(sale.manual_total_adjustment) > 0 ? "+" : ""}
                  {euro.format(Number(sale.manual_total_adjustment))}
                </p>
              )}
              {Boolean(sale?.payments?.length) && (
                <div className="checkout-payments">
                  <h4>Pagamenti registrati</h4>
                  {sale.payments.map((item) => (
                    <div key={item.id}>
                      <span>
                        {paymentLabels[item.method] || item.method}
                        {item.method === "CASH" && Number(item.cash_change_amount) > 0 && (
                          <small>Resto consegnato: {euro.format(Number(item.cash_change_amount))}</small>
                        )}
                      </span>
                      <strong>{euro.format(Number(item.amount))}</strong>
                      <button
                        type="button"
                        className="secondary-action"
                        disabled={paying}
                        onClick={() => removePayment(item)}
                      >
                        Rimuovi
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <details className="checkout-options">
                <summary>Sconto, arrotondamento e buoni</summary>
                <div className="voucher-apply rounding-row">
                  <label>
                    Sconto sul totale %
                    <input
                      inputMode="decimal"
                      value={totalDiscount}
                      placeholder="Es. 10"
                      disabled={paying}
                      onChange={(event) => setTotalDiscount(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-action"
                    disabled={paying}
                    onClick={applyTotalDiscount}
                  >
                    Applica sconto
                  </button>
                  <small>
                    Calcolato su {euro.format(Number(sale?.calculated_total_amount || 0))}; poi puoi
                    arrotondare il risultato.
                  </small>
                </div>
                <div className="voucher-apply rounding-row">
                  <label>
                    Totale arrotondato €
                    <input
                      inputMode="decimal"
                      value={roundedTotal}
                      disabled={paying}
                      onChange={(event) => setRoundedTotal(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-action"
                    disabled={paying}
                    onClick={applyRounding}
                  >
                    Arrotonda
                  </button>
                  <small>
                    Si possono usare anche dopo il buono del cambio: quello che avanza resta sul buono.
                  </small>
                </div>
                <div className="voucher-apply">
                  <div
                    className="voucher-picker"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setVoucherDropdown(false);
                    }}
                  >
                    <label>
                      Codice buono
                      <input
                        value={voucherCode}
                        disabled={paying}
                        role="combobox"
                        aria-expanded={voucherDropdown}
                        aria-controls="voucher-options"
                        aria-autocomplete="list"
                        autoComplete="off"
                        onFocus={() => setVoucherDropdown(true)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") setVoucherDropdown(false);
                          if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setVoucherDropdown(true);
                            document.getElementById("voucher-options")?.querySelector("button")?.focus();
                          }
                        }}
                        onChange={(event) => {
                          voucherRequest.current += 1;
                          setVoucherOptions([]);
                          setVoucherLoading(true);
                          setVoucherDropdown(true);
                          setVoucherCode(event.target.value);
                        }}
                        placeholder="Cerca o seleziona un buono"
                      />
                    </label>
                    {voucherDropdown && (
                      <div
                        className="voucher-options"
                        id="voucher-options"
                        role="listbox"
                        aria-label="Buoni utilizzabili"
                      >
                        {voucherLoading && <p role="status">Caricamento buoni…</p>}
                        {voucherSearchError && <p role="alert">{voucherSearchError}</p>}
                        {!voucherLoading && !voucherSearchError && !voucherOptions.length && (
                          <p>Nessun buono utilizzabile trovato.</p>
                        )}
                        {voucherOptions.map((voucher) => (
                          <button
                            key={voucher.id}
                            type="button"
                            role="option"
                            aria-selected={voucherCode === voucher.code}
                            disabled={paying}
                            onClick={() => {
                              setVoucherCode(voucher.code);
                              setVoucherDropdown(false);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") setVoucherDropdown(false);
                              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                event.preventDefault();
                                (event.key === "ArrowDown"
                                  ? event.currentTarget.nextElementSibling
                                  : event.currentTarget.previousElementSibling
                                )?.focus?.();
                              }
                            }}
                          >
                            <strong>{voucher.code}</strong>
                            <span>Saldo: {euro.format(Number(voucher.current_balance))}</span>
                          </button>
                        ))}
                        {voucherMore && <p>Continua a scrivere per restringere i risultati.</p>}
                      </div>
                    )}
                  </div>
                  <button type="button" className="secondary-action" disabled={paying} onClick={applyVoucher}>
                    Usa buono
                  </button>
                </div>
              </details>
              {Math.round(paymentTotal(sale) * 100) > 0 ? (
                <section className="checkout-entry">
                  <h4>Pagamento</h4>
                  {!splitPayment && (
                    <div className="checkout-methods" role="group" aria-label="Metodo di pagamento">
                      {["CASH", "CARD"].map((method) => (
                        <button
                          key={method}
                          type="button"
                          aria-pressed={paymentMethod === method}
                          disabled={paying}
                          onClick={() => {
                            setPaymentMethod(method);
                            setPaymentError("");
                          }}
                        >
                          {method === "CASH" ? (
                            <Banknote size={24} aria-hidden="true" />
                          ) : method === "CARD" ? (
                            <CreditCard size={24} aria-hidden="true" />
                          ) : (
                            <CreditCard size={24} aria-hidden="true" />
                          )}
                          {paymentLabels[method]}
                        </button>
                      ))}
                    </div>
                  )}
                  <label className="checkout-split">
                    <input
                      type="checkbox"
                      checked={splitPayment}
                      disabled={paying}
                      onChange={(event) => {
                        setSplitPayment(event.target.checked);
                        const remaining = Math.max(0, paymentTotal(sale)).toFixed(2);
                        setPaymentAmount(remaining);
                        setCashReceived(remaining);
                        setSplitCash(remaining);
                        setSplitCard("0.00");
                        setPaymentError("");
                      }}
                    />
                    Dividi tra più metodi di pagamento
                  </label>
                  {splitPayment && (
                    <>
                      <label>
                        Pagamento contanti €
                        <input
                          inputMode="decimal"
                          value={splitCash}
                          disabled={paying}
                          onChange={(event) => {
                            setSplitCash(event.target.value);
                            setCashReceived(event.target.value);
                          }}
                        />
                      </label>
                      <label>
                        Pagamento carta €
                        <input
                          inputMode="decimal"
                          value={splitCard}
                          disabled={paying}
                          onChange={(event) => setSplitCard(event.target.value)}
                        />
                      </label>
                      <p className="checkout-split-total">
                        Totale inserito: {euro.format((decimal(splitCash) || 0) + (decimal(splitCard) || 0))}{" "}
                        · Da coprire: {euro.format(Math.max(0, paymentTotal(sale)))}
                      </p>
                    </>
                  )}
                  {(splitPayment ? decimal(splitCash) > 0 : paymentMethod === "CASH") && (
                    <label>
                      Contanti consegnati dal cliente €
                      <input
                        inputMode="decimal"
                        value={cashReceived}
                        disabled={paying}
                        onChange={(event) => setCashReceived(event.target.value)}
                      />
                    </label>
                  )}
                  {(splitPayment ? decimal(splitCash) > 0 : paymentMethod === "CASH") && (
                    <div className="quick-cash" role="group" aria-label="Importi rapidi">
                      {quickCashAmounts(decimal(splitPayment ? splitCash : paymentAmount)).map((amount) => (
                        <button
                          key={amount}
                          type="button"
                          disabled={paying}
                          onClick={() => setCashReceived(amount.toFixed(2))}
                        >
                          {euro.format(amount)}
                        </button>
                      ))}
                    </div>
                  )}
                  {!splitPayment && paymentMethod !== "CASH" && (
                    <details className="checkout-options">
                      <summary>Aggiungi riferimento transazione</summary>
                      <label>
                        Riferimento <small>Facoltativo</small>
                        <input
                          value={paymentReference}
                          disabled={paying}
                          onChange={(event) => setPaymentReference(event.target.value)}
                          placeholder="Es. numero transazione"
                        />
                      </label>
                    </details>
                  )}
                  {(splitPayment ? decimal(splitCash) > 0 : paymentMethod === "CASH") &&
                    Number.isFinite(decimal(cashReceived)) &&
                    decimal(cashReceived) >= decimal(splitPayment ? splitCash : paymentAmount) && (
                      <p className="payment-change">
                        Resto da consegnare:{" "}
                        {euro.format(
                          Math.max(
                            0,
                            decimal(cashReceived) - decimal(splitPayment ? splitCash : paymentAmount),
                          ),
                        )}
                      </p>
                    )}
                </section>
              ) : (
                <p className="payment-change">Il totale è coperto. Puoi concludere la vendita.</p>
              )}
              {voucherMessage && (
                <p className="voucher-message" role="status">
                  {voucherMessage}
                </p>
              )}
              {paymentError && (
                <p className="payment-error" role="alert">
                  {paymentError}
                </p>
              )}
              <footer>
                <button
                  type="button"
                  className="secondary-action"
                  disabled={paying}
                  onClick={() => setPaymentOpen(false)}
                >
                  Torna alla vendita
                </button>
                <button type="button" className="primary-action" disabled={paying} onClick={payNow}>
                  {paying
                    ? "Attendi..."
                    : Math.round(paymentTotal(sale) * 100) <= 0
                      ? "Concludi vendita · F8"
                      : exchangeCredit?.code && !exchangeApplied
                        ? "Applica il credito del cambio · F8"
                        : "Incassa e concludi · F8"}
                </button>
              </footer>
            </section>
          </aside>
        )}
      </div>
      {reservedPrompt && (
        <div className="payment-layer" role="dialog" aria-modal="true" aria-labelledby="reserved-title">
          <button
            className="payment-backdrop"
            aria-label="Annulla"
            disabled={adding}
            onClick={() => setReservedPrompt(null)}
          />
          <section className="payment-dialog sale-selection-dialog reserved-dialog">
            <header>
              <h3 id="reserved-title">Articolo in lista regalo</h3>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={adding}
                onClick={() => setReservedPrompt(null)}
              >
                <X size={20} />
              </button>
            </header>
            <div className="reserved-product">
              <span>Articolo selezionato</span>
              <strong>
                {reservedPrompt.variant.product_name ||
                  labels[reservedPrompt.variant.id] ||
                  reservedPrompt.variant.sku}
              </strong>
            </div>
            <div
              className="reserved-lists"
              role={reservedPrompt.lists.length > 1 ? "radiogroup" : undefined}
              aria-label="Lista da cui rimuovere l'articolo"
            >
              {reservedPrompt.lists.length > 1 && (
                <p className="reserved-hint">Scegli da quale lista togliere il pezzo.</p>
              )}
              {reservedPrompt.lists.map((entry) => {
                const content = (
                  <>
                    <span className="reserved-list-info">
                      <strong>{entry.title}</strong>
                      <span className="reserved-beneficiary">{entry.beneficiary}</span>
                      <span className="reserved-code">{entry.code}</span>
                    </span>
                    <span className="reserved-count">
                      {entry.quantity} {entry.quantity === 1 ? "pezzo" : "pezzi"}
                    </span>
                  </>
                );
                return reservedPrompt.lists.length === 1 ? (
                  <div key={entry.item} className="reserved-list-card">
                    {content}
                  </div>
                ) : (
                  <label
                    key={entry.item}
                    className={`reserved-list-card reserved-list-option${reservedChoice === entry.item ? " is-selected" : ""}`}
                  >
                    <input
                      type="radio"
                      name="release-list"
                      value={entry.item}
                      checked={reservedChoice === entry.item}
                      disabled={adding}
                      onChange={() => setReservedChoice(entry.item)}
                    />
                    {content}
                  </label>
                );
              })}
            </div>
            <p className="reserved-question">
              Togliere <strong>1 pezzo</strong> dalla lista e aggiungerlo alla vendita?
            </p>
            {reservedError && (
              <p className="payment-error" role="alert">
                {reservedError}
              </p>
            )}
            <footer>
              <button
                type="button"
                className="secondary-action"
                disabled={adding}
                onClick={() => {
                  setReservedPrompt(null);
                  inputRef.current?.focus();
                }}
              >
                Annulla
              </button>
              <button
                type="button"
                className="primary-action"
                disabled={adding || !reservedChoice}
                onClick={() => addVariant(reservedPrompt.variant, reservedPrompt)}
              >
                {adding ? "Aggiunta…" : "Togli dalla lista e vendi"}
              </button>
            </footer>
          </section>
        </div>
      )}
      {customerOpen && (
        <div className="payment-layer" role="dialog" aria-modal="true" aria-label="Associa cliente">
          <button
            className="payment-backdrop"
            aria-label="Chiudi"
            disabled={customerSaving}
            onClick={() => setCustomerOpen(false)}
          />
          <section className="payment-dialog sale-selection-dialog">
            <header>
              <div>
                <p className="eyebrow">Cliente</p>
                <h3>Associa cliente alla vendita</h3>
              </div>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={customerSaving}
                onClick={() => setCustomerOpen(false)}
              >
                <X size={20} />
              </button>
            </header>
            <form
              className="customer-search"
              onSubmit={(event) => {
                event.preventDefault();
                searchCustomers();
              }}
            >
              <input
                autoFocus
                aria-label="Cerca cliente per nome, telefono o codice"
                disabled={customerSaving}
                value={customerQuery}
                onChange={(event) => {
                  customerRequest.current += 1;
                  setCustomers([]);
                  setCustomerLoading(true);
                  setCustomerError("");
                  setCustomerQuery(event.target.value);
                }}
                placeholder="Nome, telefono o codice cliente"
              />
              <button className="secondary-action" disabled={customerSaving}>
                Cerca
              </button>
            </form>
            {customerError && (
              <p className="selection-empty" role="alert">
                {customerError}
              </p>
            )}
            {customerLoading && (
              <p className="selection-empty" role="status">
                Ricerca clienti…
              </p>
            )}
            {customers.map((customer) => (
              <button
                type="button"
                className="selection-row"
                disabled={customerSaving}
                key={customer.id}
                onClick={() => selectCustomer(customer)}
              >
                <strong>{customer.full_name}</strong>
                <span>
                  {customer.customer_code} · {customer.phone || customer.email || "Nessun contatto"}
                </span>
              </button>
            ))}
            {!customerLoading && !customerError && !customers.length && (
              <p className="selection-empty">Nessun cliente trovato.</p>
            )}
            {!customerLoading && customerMore && (
              <p className="selection-empty">
                Mostrati i primi 50 risultati. Continua a scrivere per restringere la ricerca.
              </p>
            )}
          </section>
        </div>
      )}
      {giftListOpen && (
        <div className="payment-layer" role="dialog" aria-modal="true" aria-label="Carica lista regalo">
          <button className="payment-backdrop" aria-label="Chiudi" onClick={() => setGiftListOpen(false)} />
          <section className="payment-dialog sale-selection-dialog">
            <header>
              <div>
                <p className="eyebrow">Lista regalo</p>
                <h3>{selectedGiftList ? selectedGiftList.title : "Scegli una lista"}</h3>
              </div>
              <button type="button" aria-label="Chiudi" onClick={() => setGiftListOpen(false)}>
                <X size={20} />
              </button>
            </header>
            {giftLoading ? (
              <p className="selection-empty">Caricamento in corso…</p>
            ) : !selectedGiftList ? (
              giftLists.map((giftList) => (
                <button
                  type="button"
                  className="selection-row"
                  key={giftList.id}
                  onClick={() => selectGiftList(giftList)}
                >
                  <strong>{giftList.title}</strong>
                  <span>
                    {giftList.code} · {giftList.beneficiary_first_name} {giftList.beneficiary_last_name}
                  </span>
                </button>
              ))
            ) : (
              giftItems.map((item) => {
                const remaining = Number(item.reserved_quantity || 0) - Number(item.purchased_quantity || 0);
                return (
                  <div className="gift-item-row" key={item.id}>
                    <div>
                      <strong>{item.variant_data?.product_name || item.variant}</strong>
                      <span>
                        {item.variant_data?.sku || ""} · Disponibili dalla lista: {remaining}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={remaining < 1}
                      onClick={() => addGiftItem(item)}
                    >
                      Aggiungi
                    </button>
                  </div>
                );
              })
            )}
            {!giftLoading && !selectedGiftList && !giftLists.length && (
              <p className="selection-empty">Nessuna lista articoli aperta.</p>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
