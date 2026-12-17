import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Minus, Plus, Search, Trash2, X } from "lucide-react";
import { request } from "../api";
import { notify } from "./Toasts";
import "../exchange.css";

const euro = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const dayFormat = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", year: "numeric" });
const list = (payload) => payload?.results || payload || [];
const toNumber = (value) => Number(String(value ?? "").replace(",", "."));
const itemLabel = (item) =>
  [
    item.product_name_snapshot || item.product_name,
    item.size_snapshot || item.size_label,
    item.color_snapshot || item.color_name,
  ]
    .filter(Boolean)
    .join(" · ");

// Cambio sulla vendita originale: la cliente riporta dei capi e ne prende altri.
// La vendita resta com'è; nella cassa di oggi entra solo la differenza scelta,
// oppure, se il nuovo costa meno, si emette un buono dell'importo scelto.
export default function SaleExchangePanel({ sale, onClose, onDone, onNavigate }) {
  const [session, setSession] = useState(undefined);
  const [items, setItems] = useState(null);
  const [returned, setReturned] = useState({});
  const [newItems, setNewItems] = useState([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState(null);
  const [charge, setCharge] = useState("");
  const [method, setMethod] = useState("CASH");
  const [voucher, setVoucher] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const previewRequest = useRef(0);
  const searchRef = useRef(null);

  useEffect(() => {
    request("/sales/sessions/")
      .then((payload) => setSession(list(payload).find((item) => item.status === "OPEN") || null))
      .catch(() => setSession(null));
    request(`/sales/sales/${sale.id}/exchange-items/`)
      .then((payload) => {
        setItems(payload);
        // Con un solo capo, è quasi sempre quello da cambiare.
        if (payload.length === 1 && payload[0].quantity === 1) setReturned({ [payload[0].key]: 1 });
      })
      .catch((err) => {
        setItems([]);
        setError(err.message);
      });
  }, [sale.id]);

  const returnedChoices = Object.entries(returned)
    .filter(([, quantity]) => quantity > 0)
    .map(([key, quantity]) => ({ key, quantity }));
  const newChoices = newItems.map((item) => ({ variant: item.variant.id, quantity: item.quantity }));
  const selectionKey = JSON.stringify([returnedChoices, newChoices]);

  // Il conto si ricalcola sul server a ogni scelta: prezzo pagato e listino di oggi.
  useEffect(() => {
    if (!returnedChoices.length) {
      setPreview(null);
      return;
    }
    const requestId = ++previewRequest.current;
    request(`/sales/sales/${sale.id}/exchange-preview/`, {
      method: "POST",
      body: JSON.stringify({ returned: returnedChoices, new: newChoices }),
    })
      .then((result) => {
        if (requestId !== previewRequest.current) return;
        setPreview(result);
        const difference = Number(result.difference);
        setCharge(difference > 0 ? difference.toFixed(2) : "0.00");
        setVoucher(difference < 0 ? (-difference).toFixed(2) : "0.00");
        setError("");
      })
      .catch((err) => {
        if (requestId === previewRequest.current) setError(err.message);
      });
  }, [selectionKey]);

  async function searchVariants(event) {
    event?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const found = list(
        await request(`/catalog/variants/?search=${encodeURIComponent(query.trim())}&stock_scope=all`),
      );
      if (found.length === 1) {
        addNew(found[0]);
        setResults([]);
      } else {
        setResults(found);
        if (!found.length) setError("Nessun articolo trovato.");
      }
    } catch {
      setError("Ricerca articoli non disponibile. Riprova.");
    } finally {
      setSearching(false);
    }
  }

  function chosenQuantity(variantId) {
    return newItems.find((item) => item.variant.id === variantId)?.quantity || 0;
  }

  function addNew(variant) {
    if (variant.stock_quantity !== undefined && variant.stock_quantity <= chosenQuantity(variant.id)) {
      setError(`${variant.sku}: nessun altro pezzo disponibile nei magazzini.`);
      return;
    }
    setError("");
    setNewItems((current) =>
      current.some((item) => item.variant.id === variant.id)
        ? current.map((item) =>
            item.variant.id === variant.id ? { ...item, quantity: item.quantity + 1 } : item,
          )
        : [...current, { variant, quantity: 1 }],
    );
    setQuery("");
    searchRef.current?.focus();
  }

  function changeNew(variantId, delta) {
    setNewItems((current) =>
      current
        .map((item) => (item.variant.id === variantId ? { ...item, quantity: item.quantity + delta } : item))
        .filter((item) => item.quantity > 0),
    );
  }

  const difference = preview ? Number(preview.difference) : 0;
  const priceOf = (variantId) => preview?.new_items?.find((item) => item.variant === variantId)?.list_total;

  async function confirm() {
    setError("");
    if (!session) return setError("Apri prima la cassa: la differenza del cambio entra nella cassa di oggi.");
    if (!returnedChoices.length) return setError("Scegli almeno un capo che la cliente riporta.");
    const payload = { cash_session: session.id, returned: returnedChoices, new: newChoices };
    if (difference >= 0) {
      const amount = toNumber(charge);
      if (!Number.isFinite(amount) || amount < 0) return setError("Scrivi un importo valido da incassare.");
      payload.charged_amount = amount.toFixed(2);
      if (amount > 0) payload.payment_method = method;
    } else {
      const amount = toNumber(voucher);
      if (!Number.isFinite(amount) || amount < 0) return setError("Scrivi un importo valido per il buono.");
      payload.voucher_amount = amount.toFixed(2);
    }
    setSaving(true);
    try {
      const done = await request(`/sales/sales/${sale.id}/exchange/`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const outcome =
        done.outcome === "CHARGE"
          ? `incassati ${euro.format(Number(done.charged_amount))} (${done.payment_method === "CARD" ? "carta" : "contanti"})`
          : done.outcome === "VOUCHER"
            ? `buono ${done.voucher_code} da ${euro.format(Number(done.voucher_amount))}: consegnalo alla cliente`
            : "alla pari, niente da pagare";
      notify(`Cambio registrato sulla vendita ${sale.number}: ${outcome}.`);
      onDone?.(done);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="exchange-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <section
        className="exchange-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`Cambio sulla vendita ${sale.number}`}
      >
        <header>
          <div>
            <p className="eyebrow">Cambio</p>
            <h2>Vendita {sale.number}</h2>
            <span>
              {sale.customer_name || "Vendita banco"}
              {sale.confirmed_at && ` · ${dayFormat.format(new Date(sale.confirmed_at))}`}
            </span>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Chiudi"
            onClick={onClose}
            disabled={saving}
          >
            <X size={18} />
          </button>
        </header>

        {session === null && (
          <div className="exchange-warning">
            La cassa è chiusa: per fare un cambio apri prima la cassa di oggi.
            {onNavigate && (
              <button type="button" className="secondary-action" onClick={() => onNavigate("Cassa")}>
                Vai alla cassa
              </button>
            )}
          </div>
        )}

        <div className="exchange-columns">
          <div className="exchange-block">
            <h3>1. Cosa riporta la cliente</h3>
            {items === null ? (
              <p className="exchange-muted">Caricamento…</p>
            ) : !items.length ? (
              <p className="exchange-muted">Di questa vendita la cliente non ha più capi da cambiare.</p>
            ) : (
              <ul className="exchange-list">
                {items.map((item) => {
                  const quantity = returned[item.key] || 0;
                  return (
                    <li key={item.key} className={quantity ? "is-selected" : ""}>
                      <label>
                        <input
                          type="checkbox"
                          checked={quantity > 0}
                          onChange={(event) =>
                            setReturned((current) => ({
                              ...current,
                              [item.key]: event.target.checked ? 1 : 0,
                            }))
                          }
                        />
                        <span>
                          <strong>{itemLabel(item)}</strong>
                          <small>
                            {item.sku_snapshot} · pagato {euro.format(Number(item.value))}
                            {item.quantity > 1 && ` per ${item.quantity} pezzi`}
                          </small>
                        </span>
                      </label>
                      {item.quantity > 1 && quantity > 0 && (
                        <span className="exchange-qty">
                          <button
                            type="button"
                            aria-label="Meno"
                            onClick={() =>
                              setReturned((c) => ({ ...c, [item.key]: Math.max(1, quantity - 1) }))
                            }
                          >
                            <Minus size={14} />
                          </button>
                          <b>{quantity}</b>
                          <button
                            type="button"
                            aria-label="Più"
                            onClick={() =>
                              setReturned((c) => ({
                                ...c,
                                [item.key]: Math.min(item.quantity, quantity + 1),
                              }))
                            }
                          >
                            <Plus size={14} />
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="exchange-block">
            <h3>2. Cosa prende</h3>
            <form className="exchange-search" onSubmit={searchVariants}>
              <Search size={16} />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Scansiona o cerca per SKU / nome"
                aria-label="Cerca il capo nuovo"
              />
              <button type="submit" className="secondary-action" disabled={searching}>
                Cerca
              </button>
            </form>
            {results.length > 0 && (
              <ul className="exchange-results">
                {results.map((variant) => (
                  <li key={variant.id}>
                    <button type="button" onClick={() => addNew(variant)}>
                      <span>
                        <strong>{itemLabel(variant)}</strong>
                        <small>
                          {variant.sku}
                          {variant.stock_quantity !== undefined && ` · disponibili ${variant.stock_quantity}`}
                        </small>
                      </span>
                      <b>Aggiungi</b>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {newItems.length ? (
              <ul className="exchange-list">
                {newItems.map((item) => (
                  <li key={item.variant.id} className="is-selected">
                    <span>
                      <strong>{itemLabel(item.variant)}</strong>
                      <small>
                        {item.variant.sku}
                        {priceOf(item.variant.id) && ` · ${euro.format(Number(priceOf(item.variant.id)))}`}
                      </small>
                    </span>
                    <span className="exchange-qty">
                      <button type="button" aria-label="Meno" onClick={() => changeNew(item.variant.id, -1)}>
                        {item.quantity === 1 ? <Trash2 size={14} /> : <Minus size={14} />}
                      </button>
                      <b>{item.quantity}</b>
                      <button type="button" aria-label="Più" onClick={() => addNew(item.variant)}>
                        <Plus size={14} />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="exchange-muted">
                Nessun capo nuovo: se la cliente non prende niente, riceve un buono.
              </p>
            )}
          </div>
        </div>

        <div className="exchange-summary">
          <h3>3. Il conto</h3>
          {!preview ? (
            <p className="exchange-muted">Scegli cosa riporta la cliente per vedere il conto.</p>
          ) : (
            <>
              <div className="exchange-totals">
                <span>
                  Reso <b>{euro.format(Number(preview.returned_value))}</b>
                </span>
                <ArrowRightLeft size={16} />
                <span>
                  Nuovo <b>{euro.format(Number(preview.new_value))}</b>
                </span>
                <span className="exchange-diff">
                  Differenza <b>{euro.format(difference)}</b>
                </span>
              </div>
              {difference >= 0 ? (
                <div className="exchange-settle">
                  <label>
                    La cliente paga €
                    <input
                      inputMode="decimal"
                      value={charge}
                      onChange={(event) => setCharge(event.target.value)}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <button type="button" className="secondary-action" onClick={() => setCharge("0.00")}>
                    Alla pari
                  </button>
                  {toNumber(charge) > 0 && (
                    <div className="seg" role="group" aria-label="Come paga la differenza">
                      {[
                        ["CASH", "Contanti"],
                        ["CARD", "Carta"],
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={method === value}
                          onClick={() => setMethod(value)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {difference > 0 && toNumber(charge) === 0 && (
                    <small>Cambio alla pari: la cliente non paga niente.</small>
                  )}
                </div>
              ) : (
                <div className="exchange-settle">
                  <label>
                    Buono per la cliente €
                    <input
                      inputMode="decimal"
                      value={voucher}
                      onChange={(event) => setVoucher(event.target.value)}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <small>Il nuovo costa meno: non si ridanno soldi, la differenza va su un buono.</small>
                </div>
              )}
            </>
          )}
          {error && (
            <p className="exchange-error" role="alert">
              {error}
            </p>
          )}
          <div className="exchange-actions">
            <button type="button" className="secondary-action" onClick={onClose} disabled={saving}>
              Annulla
            </button>
            <button
              type="button"
              className="primary-action"
              onClick={confirm}
              disabled={saving || !preview || !session}
            >
              {saving ? "Registrazione…" : "Conferma cambio"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
