import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronDown,
  Download,
  Filter,
  ArrowRightLeft,
  PlayCircle,
  Search,
  ShoppingBag,
  Undo2,
  X,
} from "lucide-react";
import { downloadFile, request } from "../api";
import { askConfirm, askText } from "../components/Dialogs";
import PaginatedRows from "../components/PaginatedRows";
import SaleExchangePanel from "../components/SaleExchangePanel";
import { notify } from "../components/Toasts";
import "../sales.css";

const euro = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const dateFormatter = new Intl.DateTimeFormat("it-IT", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const initialFilters = {
  search: "",
  status: "ALL",
  dateFrom: "",
  dateTo: "",
  brand: "",
  category: "",
  season: "",
  location: "",
  cashRegister: "",
  channel: "",
  paymentMethod: "",
};

function listItems(payload) {
  return payload?.results || payload || [];
}
function asInputDate(date) {
  return date.toLocaleDateString("en-CA");
}
function periodRange(preset) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  if (preset === "TODAY") return [today, today];
  if (preset === "YESTERDAY") {
    const day = new Date(today);
    day.setDate(day.getDate() - 1);
    return [day, day];
  }
  if (preset === "LAST_7") {
    const start = new Date(today);
    start.setDate(start.getDate() - 6);
    return [start, today];
  }
  if (preset === "CURRENT_WEEK") return [startOfWeek, today];
  if (preset === "PREVIOUS_WEEK") {
    const end = new Date(startOfWeek);
    end.setDate(end.getDate() - 1);
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    return [start, end];
  }
  if (preset === "CURRENT_MONTH") return [new Date(today.getFullYear(), today.getMonth(), 1), today];
  return [
    new Date(today.getFullYear(), today.getMonth() - 1, 1),
    new Date(today.getFullYear(), today.getMonth(), 0),
  ];
}
const METHOD_LABELS = {
  CASH: "Contanti",
  CARD: "Carta",
  GIFT_CARD: "Gift card",
  STORE_CREDIT: "Buono reso",
  OTHER: "Altro",
};
const QUICK_PERIODS = [
  ["TODAY", "Oggi"],
  ["YESTERDAY", "Ieri"],
  ["LAST_7", "Ultimi 7 giorni"],
  ["CURRENT_MONTH", "Questo mese"],
];
const statusLabel = (status) =>
  status === "CONFIRMED" ? "Conclusa" : status === "CANCELLED" ? "Annullata" : "Aperta";
// Una vendita conclusa poi modificata resta nello storico, segnata come "Modificata".
const isModified = (sale) => sale.status === "CONFIRMED" && (sale.replaced_by || []).length > 0;
// Sostituita da una modifica già pagata: resta visibile ma non si conta nei totali,
// perché i suoi articoli sono già nella vendita nuova.
const isSuperseded = (sale) =>
  sale.status === "CONFIRMED" && (sale.replaced_by || []).some((item) => item.status === "CONFIRMED");
const statusOf = (sale) =>
  isModified(sale)
    ? { label: "Modificata", className: "modified" }
    : { label: statusLabel(sale.status), className: sale.status.toLowerCase() };
const exchangeItems = (exchange, direction) =>
  exchange.lines
    .filter((line) => line.direction === direction)
    .map(
      (line) =>
        `${line.quantity > 1 ? `${line.quantity}× ` : ""}${line.product_name_snapshot}${line.size_snapshot ? ` ${line.size_snapshot}` : ""}`,
    )
    .join(", ");
const exchangeSummary = (exchange) =>
  `${exchangeItems(exchange, "RETURNED")} → ${exchangeItems(exchange, "NEW") || "nessun capo"}`;
const exchangeOutcome = (exchange) =>
  exchange.outcome === "CHARGE"
    ? `+${euro.format(Number(exchange.charged_amount))} ${exchange.payment_method === "CARD" ? "carta" : "contanti"}`
    : exchange.outcome === "VOUCHER"
      ? `buono ${euro.format(Number(exchange.voucher_amount))}${exchange.voucher_code ? ` (${exchange.voucher_code})` : ""}`
      : "alla pari";
const saleTitle = (sale) =>
  sale.number || (sale.exchange ? `Modifica di ${sale.exchange.original_number}` : "Bozza senza numero");
const methodsOf = (sale) =>
  [...new Set((sale.payments || []).map((payment) => METHOD_LABELS[payment.method] || payment.method))].join(
    " + ",
  );
const piecesOf = (sale) => (sale.lines || []).reduce((sum, line) => sum + Number(line.quantity || 0), 0);

function SelectField({ label, value, onChange, options }) {
  return (
    <label className="history-filter-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Tutti</option>
        {options.map((option) => (
          <option key={option.id || option.value} value={option.id || option.value}>
            {option.name || option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const REGULARIZE_METHODS = [
  ["CASH", "Contanti"],
  ["CARD", "Carta"],
  ["OTHER", "Altro"],
];

// Vendita rimasta aperta: il titolare può concluderla (scarica il magazzino,
// nel giorno e nella cassa in cui è stata fatta) oppure annullarla.
function OpenSaleActions({ sale, onChanged }) {
  const paid = (sale.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  const missing = Math.max(0, Number(sale.final_total_amount || 0) - paid);
  const hasLines = (sale.lines || []).length > 0;
  const [method, setMethod] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saleDay = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "long", year: "numeric" }).format(
    new Date(sale.opened_at),
  );

  async function conclude() {
    setError("");
    if (missing > 0 && !method) {
      setError("Indica come è stata pagata la parte mancante.");
      return;
    }
    const ok = await askConfirm(
      `La vendita verrà conclusa con data ${saleDay} e gli articoli verranno scaricati dal magazzino. Se la cassa di quel giorno è già chiusa, il suo conteggio viene ricalcolato.`,
      { confirmLabel: "Concludi vendita" },
    );
    if (!ok) return;
    setBusy(true);
    try {
      const updated = await request(`/sales/sales/${sale.id}/regularize/`, {
        method: "POST",
        body: JSON.stringify({
          reason: "Vendita rimasta aperta conclusa dallo storico",
          payment_method: missing > 0 ? method : null,
        }),
      });
      notify(`Vendita conclusa: ${updated.number}`);
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setError("");
    const reason = await askText("Perché annulli questa vendita? (es. cliente non ha acquistato)");
    if (reason === null) return;
    if (!reason.trim()) {
      setError("Per annullare serve una motivazione.");
      return;
    }
    setBusy(true);
    try {
      await request(`/sales/sales/${sale.id}/cancel/`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim() }),
      });
      notify("Vendita annullata: il magazzino non è stato toccato.");
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="open-sale-actions">
      <p className="open-sale-title">Vendita rimasta aperta</p>
      <p className="open-sale-text">
        Finché non è conclusa, gli articoli non vengono scaricati dal magazzino. Concludila se il cliente ha
        comprato, annullala se non ha acquistato.
      </p>
      {hasLines && missing > 0 && (
        <label className="open-sale-method">
          <span>Pagamento mancante: {euro.format(missing)}. Pagata con</span>
          <select value={method} onChange={(event) => setMethod(event.target.value)} disabled={busy}>
            <option value="">Scegli…</option>
            {REGULARIZE_METHODS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && (
        <p className="open-sale-error" role="alert">
          {error}
        </p>
      )}
      <div className="open-sale-buttons">
        {hasLines && (
          <button type="button" className="primary-action" onClick={conclude} disabled={busy}>
            Concludi vendita
          </button>
        )}
        <button type="button" className="secondary-action" onClick={cancel} disabled={busy}>
          Annulla vendita
        </button>
      </div>
    </div>
  );
}

export default function SalesPage({ onResumeSale, onNavigate, onReturn, canManageOpenSales = false }) {
  const [filters, setFilters] = useState(initialFilters);
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [periodOpen, setPeriodOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [periodDraft, setPeriodDraft] = useState({ dateFrom: "", dateTo: "", preset: "" });
  const [selectedId, setSelectedId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [exchangeSale, setExchangeSale] = useState(null);
  const [periodExchanges, setPeriodExchanges] = useState([]);
  const [options, setOptions] = useState({
    brands: [],
    categories: [],
    seasons: [],
    locations: [],
    registers: [],
  });
  const query = useMemo(() => {
    const params = new URLSearchParams({ ordering: "-opened_at" });
    const fields = {
      search: "search",
      status: "status",
      dateFrom: "date_from",
      dateTo: "date_to",
      brand: "brand",
      category: "category",
      season: "season",
      location: "location",
      cashRegister: "cash_register",
      channel: "channel",
      paymentMethod: "payment_method",
    };
    Object.entries(fields).forEach(([key, parameter]) => {
      if (filters[key] && filters[key] !== "ALL") params.set(parameter, filters[key]);
    });
    return params.toString();
  }, [filters]);
  useEffect(() => {
    setLoading(true);
    setError("");
    request(`/sales/sales/?${query}&page_size=200`)
      .then((payload) => {
        const rows = listItems(payload);
        setSales(rows);
        setSelectedId((current) => (rows.some((sale) => sale.id === current) ? current : null));
      })
      .catch(() => setError("Non è stato possibile caricare lo storico vendite."))
      .finally(() => setLoading(false));
  }, [query, reloadKey]);
  // Cambi del periodo: nei totali conta solo la differenza incassata, nel giorno del cambio.
  useEffect(() => {
    const params = new URLSearchParams({ page_size: "200" });
    if (filters.dateFrom) params.set("date_from", filters.dateFrom);
    if (filters.dateTo) params.set("date_to", filters.dateTo);
    request(`/sales/exchanges/?${params}`)
      .then((payload) => setPeriodExchanges(listItems(payload)))
      .catch(() => setPeriodExchanges([]));
  }, [filters.dateFrom, filters.dateTo, reloadKey]);
  useEffect(() => {
    Promise.all([
      request("/catalog/brands/?active=true"),
      request("/catalog/categories/?active=true"),
      request("/catalog/seasons/?active=true"),
      request("/core/locations/?active=true"),
      request("/sales/registers/"),
    ])
      .then(([brands, categories, seasons, locations, registers]) =>
        setOptions({
          brands: listItems(brands),
          categories: listItems(categories),
          seasons: listItems(seasons),
          locations: listItems(locations),
          registers: listItems(registers),
        }),
      )
      .catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape" && selectedId && !periodOpen) setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, periodOpen]);
  const selected = sales.find((sale) => sale.id === selectedId) || null;
  const confirmed = sales.filter((sale) => sale.status === "CONFIRMED" && !isSuperseded(sale));
  const supersededCount = sales.filter(isSuperseded).length;
  const exchangesCharged = periodExchanges.reduce(
    (sum, exchange) => sum + Number(exchange.charged_amount || 0),
    0,
  );
  const confirmedTotal = confirmed.reduce((sum, sale) => sum + Number(sale.final_total_amount || 0), 0);
  const activeQuick = QUICK_PERIODS.find(([preset]) => {
    const [from, to] = periodRange(preset);
    return filters.dateFrom === asInputDate(from) && filters.dateTo === asInputDate(to);
  })?.[0];
  function quickPeriod(preset) {
    if (!preset) return setFilters((current) => ({ ...current, dateFrom: "", dateTo: "" }));
    const [from, to] = periodRange(preset);
    setFilters((current) => ({ ...current, dateFrom: asInputDate(from), dateTo: asInputDate(to) }));
  }
  function updateFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
  }
  function setPreset(preset) {
    const [from, to] = periodRange(preset);
    setPeriodDraft({ dateFrom: asInputDate(from), dateTo: asInputDate(to), preset });
  }
  function applyPeriod() {
    setFilters((current) => ({ ...current, dateFrom: periodDraft.dateFrom, dateTo: periodDraft.dateTo }));
    setPeriodOpen(false);
  }
  function clearPeriod() {
    setPeriodDraft({ dateFrom: "", dateTo: "", preset: "" });
    setFilters((current) => ({ ...current, dateFrom: "", dateTo: "" }));
    setPeriodOpen(false);
  }
  async function exportCsv() {
    try {
      await downloadFile(`/sales/sales/export-csv/?${query}`, "vendite.csv");
    } catch (downloadError) {
      setError(downloadError.message);
    }
  }
  return (
    <section className="sales-page history-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Operatività</p>
          <h2>Storico vendite</h2>
          <span>Ricerca gli scontrini e apri una vendita per avviare un reso.</span>
        </div>
        <button className="secondary-action csv-button" onClick={exportCsv}>
          <Download size={17} /> Scarica CSV
        </button>
      </div>
      <div className="history-toolbar">
        <label className="sales-search">
          <Search size={18} />
          <input
            name="search"
            value={filters.search}
            onChange={(event) => updateFilter("search", event.target.value)}
            placeholder="Cerca scontrino, cliente, marca, SKU o barcode"
          />
        </label>
        <button
          className={`history-tool-button ${filters.dateFrom || filters.dateTo ? "active" : ""}`}
          onClick={() => {
            setPeriodDraft({ dateFrom: filters.dateFrom, dateTo: filters.dateTo, preset: "" });
            setPeriodOpen(true);
          }}
        >
          <CalendarDays size={17} /> Periodo <ChevronDown size={15} />
        </button>
        <button
          className={`history-tool-button ${filtersOpen ? "active" : ""}`}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <Filter size={17} /> Filtri <ChevronDown size={15} />
        </button>
      </div>
      <div className="history-quickbar">
        <div className="seg" role="group" aria-label="Periodi rapidi">
          {QUICK_PERIODS.map(([preset, label]) => (
            <button
              key={preset}
              type="button"
              aria-pressed={activeQuick === preset}
              onClick={() => quickPeriod(preset)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={!filters.dateFrom && !filters.dateTo}
            onClick={() => quickPeriod("")}
          >
            Sempre
          </button>
        </div>
        {!loading && !error && (
          <span className="history-summary">
            <b>{confirmed.length}</b> {confirmed.length === 1 ? "vendita conclusa" : "vendite concluse"} ·{" "}
            <b>{euro.format(confirmedTotal)}</b>
            {periodExchanges.length > 0 && (
              <>
                {" "}
                · {periodExchanges.length === 1 ? "1 cambio" : `${periodExchanges.length} cambi`}{" "}
                <b>+{euro.format(exchangesCharged)}</b>
              </>
            )}
            {supersededCount > 0 && (
              <small className="history-summary-note">
                {" "}
                · {supersededCount === 1 ? "1 modificata esclusa" : `${supersededCount} modificate escluse`}
              </small>
            )}
          </span>
        )}
      </div>
      {filtersOpen && (
        <div className="history-filters-panel">
          <SelectField
            label="Stato"
            value={filters.status === "ALL" ? "" : filters.status}
            onChange={(value) => updateFilter("status", value || "ALL")}
            options={[
              { value: "OPEN", label: "Aperte" },
              { value: "CONFIRMED", label: "Concluse" },
              { value: "CANCELLED", label: "Annullate" },
            ]}
          />
          <SelectField
            label="Canale"
            value={filters.channel}
            onChange={(value) => updateFilter("channel", value)}
            options={[
              { value: "POS", label: "Negozio" },
              { value: "SHOPIFY", label: "Shopify" },
            ]}
          />
          <SelectField
            label="Sede"
            value={filters.location}
            onChange={(value) => updateFilter("location", value)}
            options={options.locations}
          />
          <SelectField
            label="Cassa"
            value={filters.cashRegister}
            onChange={(value) => updateFilter("cashRegister", value)}
            options={options.registers}
          />
          <SelectField
            label="Marca"
            value={filters.brand}
            onChange={(value) => updateFilter("brand", value)}
            options={options.brands}
          />
          <SelectField
            label="Categoria"
            value={filters.category}
            onChange={(value) => updateFilter("category", value)}
            options={options.categories}
          />
          <SelectField
            label="Stagione"
            value={filters.season}
            onChange={(value) => updateFilter("season", value)}
            options={options.seasons}
          />
          <SelectField
            label="Pagamento"
            value={filters.paymentMethod}
            onChange={(value) => updateFilter("paymentMethod", value)}
            options={[
              { value: "CASH", label: "Contanti" },
              { value: "CARD", label: "Carta" },
              { value: "GIFT_CARD", label: "Gift card" },
              { value: "STORE_CREDIT", label: "Buono reso" },
              { value: "OTHER", label: "Altro" },
            ]}
          />
          <button className="clear-history-filters" onClick={() => setFilters(initialFilters)}>
            Azzera filtri
          </button>
        </div>
      )}
      {periodOpen && (
        <div className="period-layer" role="dialog" aria-modal="true" aria-label="Seleziona periodo">
          <button className="period-backdrop" aria-label="Chiudi" onClick={() => setPeriodOpen(false)} />
          <aside className="period-drawer">
            <header>
              <div>
                <p className="eyebrow">Storico vendite</p>
                <h3>Seleziona periodo</h3>
              </div>
              <button aria-label="Chiudi" onClick={() => setPeriodOpen(false)}>
                <X size={20} />
              </button>
            </header>
            <div className="period-dates">
              <label>
                <span>Data inizio</span>
                <input
                  type="date"
                  value={periodDraft.dateFrom}
                  onChange={(event) =>
                    setPeriodDraft((current) => ({ ...current, dateFrom: event.target.value, preset: "" }))
                  }
                />
              </label>
              <label>
                <span>Data fine</span>
                <input
                  type="date"
                  value={periodDraft.dateTo}
                  onChange={(event) =>
                    setPeriodDraft((current) => ({ ...current, dateTo: event.target.value, preset: "" }))
                  }
                />
              </label>
            </div>
            <div className="period-presets">
              <h4>Periodi preimpostati</h4>
              {[
                ["TODAY", "Oggi"],
                ["YESTERDAY", "Ieri"],
                ["LAST_7", "Ultimi 7 giorni"],
                ["CURRENT_WEEK", "Settimana corrente"],
                ["PREVIOUS_WEEK", "Settimana scorsa"],
                ["CURRENT_MONTH", "Mese corrente"],
                ["PREVIOUS_MONTH", "Mese scorso"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  className={periodDraft.preset === value ? "selected" : ""}
                  onClick={() => setPreset(value)}
                >
                  <i />
                  {label}
                </button>
              ))}
            </div>
            <footer>
              <button className="secondary-action" onClick={clearPeriod}>
                Azzera
              </button>
              <button className="primary-action" onClick={applyPeriod}>
                Applica filtro
              </button>
            </footer>
          </aside>
        </div>
      )}
      <div className={`sales-split${selected ? " has-detail" : ""}`}>
        <article className="sales-list-panel">
          <div className="sales-list-heading">
            <span>Vendita</span>
            <span>Stato</span>
            <span>Totale</span>
          </div>
          {loading && <p className="sales-empty">Caricamento vendite...</p>}
          {error && <p className="sales-error">{error}</p>}
          {!loading && !error && !sales.length && (
            <p className="sales-empty">Nessuna vendita corrisponde ai filtri scelti.</p>
          )}
          {!loading && !error && sales.length > 0 && (
            <PaginatedRows items={sales} resetKey={query}>
              {(rows) =>
                rows.map((sale) => (
                  <button
                    className={`sales-list-row sales-record${sale.id === selectedId ? " selected" : ""}`}
                    key={sale.id}
                    title="Apri il dettaglio della vendita"
                    aria-pressed={sale.id === selectedId}
                    onClick={() => setSelectedId(sale.id === selectedId ? null : sale.id)}
                  >
                    <div>
                      <strong>{saleTitle(sale)}</strong>
                      <span>
                        {sale.customer_name || "Vendita banco"} ·{" "}
                        {dateFormatter.format(new Date(sale.confirmed_at || sale.opened_at))}
                        {piecesOf(sale)
                          ? ` · ${piecesOf(sale)} ${piecesOf(sale) === 1 ? "pezzo" : "pezzi"}`
                          : ""}
                        {methodsOf(sale) ? ` · ${methodsOf(sale)}` : ""}
                      </span>
                    </div>
                    <span className={`status-pill ${statusOf(sale).className}`}>{statusOf(sale).label}</span>
                    <strong
                      className={isSuperseded(sale) ? "amount-superseded" : undefined}
                      title={
                        isSuperseded(sale)
                          ? "Sostituita dalla vendita modificata: non conta nei totali"
                          : undefined
                      }
                    >
                      {euro.format(Number(sale.final_total_amount))}
                    </strong>
                  </button>
                ))
              }
            </PaginatedRows>
          )}
        </article>
        {selected && (
          <aside className="sale-detail" aria-label={`Dettaglio vendita ${selected.number || ""}`}>
            <header>
              <div>
                <p className="eyebrow">Dettaglio vendita</p>
                <h3>{saleTitle(selected)}</h3>
                <span>{dateFormatter.format(new Date(selected.confirmed_at || selected.opened_at))}</span>
              </div>
              <button
                type="button"
                className="sale-detail-close"
                aria-label="Chiudi"
                onClick={() => setSelectedId(null)}
              >
                <X size={18} />
              </button>
            </header>
            <dl className="sale-detail-facts">
              <div>
                <dt>Stato</dt>
                <dd>
                  <span className={`status-pill ${statusOf(selected).className}`}>
                    {statusOf(selected).label}
                  </span>
                </dd>
              </div>
              <div>
                <dt>Cliente</dt>
                <dd>{selected.customer_name || "Vendita banco"}</dd>
              </div>
              <div>
                <dt>Cassa</dt>
                <dd>
                  {[selected.cash_register_name, selected.location_name].filter(Boolean).join(" · ") || "—"}
                </dd>
              </div>
              <div>
                <dt>Pagamento</dt>
                <dd>{methodsOf(selected) || "—"}</dd>
              </div>
            </dl>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Articolo</th>
                  <th>Taglia</th>
                  <th className="num">Q.tà</th>
                  <th className="num">Prezzo</th>
                </tr>
              </thead>
              <tbody>
                {(selected.lines || []).map((line) => (
                  <tr key={line.id}>
                    <td>
                      <b>{line.product_name_snapshot}</b>
                      <small className="sale-line-sku">
                        {[line.sku_snapshot, line.color_snapshot].filter(Boolean).join(" · ")}
                      </small>
                    </td>
                    <td>{line.size_snapshot || "—"}</td>
                    <td className="num">{line.quantity}</td>
                    <td className="num">
                      {euro.format(
                        Number(line.final_unit_price ?? line.base_unit_price ?? 0) *
                          Number(line.quantity || 0),
                      )}
                      {Number(line.discount_amount) > 0 && (
                        <small className="sale-line-discount">
                          sconto {euro.format(Number(line.discount_amount))}
                        </small>
                      )}
                    </td>
                  </tr>
                ))}
                {!(selected.lines || []).length && (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      Nessun articolo in questa vendita.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <div className="sale-detail-totals">
              {Number(selected.discount_amount) > 0 && (
                <div>
                  <span>Sconti</span>
                  <span>−{euro.format(Number(selected.discount_amount))}</span>
                </div>
              )}
              <div className="total">
                <span>Totale</span>
                <b>{euro.format(Number(selected.final_total_amount || 0))}</b>
              </div>
              {(selected.payments || []).map((payment) => (
                <div key={payment.id}>
                  <span>{METHOD_LABELS[payment.method] || payment.method}</span>
                  <span>{euro.format(Number(payment.amount || 0))}</span>
                </div>
              ))}
            </div>
            {(selected.item_exchanges || []).length > 0 && (
              <div className="sale-exchanges">
                <h4>Cambi</h4>
                {selected.item_exchanges.map((exchange) => (
                  <div key={exchange.id} className="sale-exchange">
                    <strong>
                      Cambio del{" "}
                      {new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit" }).format(
                        new Date(exchange.occurred_at),
                      )}
                      : {exchangeSummary(exchange)}
                    </strong>
                    <span>{exchangeOutcome(exchange)}</span>
                  </div>
                ))}
              </div>
            )}
            {isModified(selected) ? (
              (() => {
                const latest = selected.replaced_by[selected.replaced_by.length - 1];
                return (
                  <div className="sale-detail-actions">
                    <p className="sale-detail-note">
                      {latest.status === "OPEN"
                        ? "Questa vendita ha una modifica in corso, non ancora pagata."
                        : `Questa vendita è stata modificata: la versione aggiornata è ${latest.number}. Per altre modifiche apri quella.`}
                    </p>
                    {latest.status === "OPEN" && (
                      <button
                        type="button"
                        className="primary-action"
                        onClick={() => onResumeSale?.({ id: latest.id })}
                      >
                        <PlayCircle size={17} /> Riprendi la modifica
                      </button>
                    )}
                  </div>
                );
              })()
            ) : selected.status === "CONFIRMED" ? (
              <div className="sale-detail-actions">
                {selected.customer_returns?.length > 0 && (
                  <div className="sale-detail-returns">
                    {selected.customer_returns.map((item) => (
                      <p key={item.id} className="sale-detail-note">
                        Reso {item.number} del {new Date(item.confirmed_at).toLocaleDateString("it-IT")}:{" "}
                        {Number(item.cash_refund_amount) > 0
                          ? `rimborsati ${euro.format(Number(item.cash_refund_amount))} in contanti`
                          : `buono di ${euro.format(Number(item.total_refund_amount))}`}
                        {Number(item.cash_refund_amount) > 0 &&
                        Number(item.total_refund_amount) > Number(item.cash_refund_amount)
                          ? ` + buono di ${euro.format(Number(item.total_refund_amount) - Number(item.cash_refund_amount))}`
                          : ""}
                        .
                      </p>
                    ))}
                    <p className="sale-detail-note">
                      Incasso netto della vendita:{" "}
                      <b>
                        {euro.format(
                          Number(selected.final_total_amount) -
                            selected.customer_returns.reduce(
                              (total, item) => total + Number(item.total_refund_amount),
                              0,
                            ),
                        )}
                      </b>
                    </p>
                  </div>
                )}
                <button type="button" className="primary-action" onClick={() => setExchangeSale(selected)}>
                  <ArrowRightLeft size={17} /> Cambio
                </button>
                {onReturn && (
                  <button type="button" className="secondary-action" onClick={() => onReturn(selected)}>
                    <Undo2 size={17} /> Reso o rimborso
                  </button>
                )}
                <p className="sale-detail-note">
                  <b>Cambio:</b> la cliente riporta dei capi e ne prende altri (o nessuno): incassi la
                  differenza che decidi, oppure, se il nuovo costa meno, le dai un buono.{" "}
                  <b>Reso o rimborso:</b> la cliente riporta il capo e riceve un buono o i contanti.
                </p>
              </div>
            ) : selected.status === "OPEN" ? (
              <div className="sale-detail-actions">
                {selected.exchange && (
                  <p className="sale-detail-note">
                    È la modifica della vendita {selected.exchange.original_number}, non ancora pagata.
                  </p>
                )}
                <button type="button" className="primary-action" onClick={() => onResumeSale?.(selected)}>
                  <PlayCircle size={17} /> {selected.exchange ? "Riprendi la modifica" : "Riprendi vendita"}
                </button>
                {!selected.exchange && canManageOpenSales && (
                  <OpenSaleActions
                    key={selected.id}
                    sale={selected}
                    onChanged={() => setReloadKey((value) => value + 1)}
                  />
                )}
              </div>
            ) : (
              <p className="sale-detail-note">Un reso richiede una vendita conclusa.</p>
            )}
          </aside>
        )}
      </div>
      {exchangeSale && (
        <SaleExchangePanel
          sale={exchangeSale}
          onNavigate={onNavigate}
          onClose={() => setExchangeSale(null)}
          onDone={() => {
            setExchangeSale(null);
            setReloadKey((value) => value + 1);
          }}
        />
      )}
      <div className="sales-count">
        <ShoppingBag size={16} /> {sales.length} vendite visualizzate
      </div>
    </section>
  );
}
