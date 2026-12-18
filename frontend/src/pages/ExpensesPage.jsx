import { useEffect, useMemo, useState } from "react";
import { BanknoteArrowDown, CheckCircle2, Plus, Search, Trash2 } from "lucide-react";
import { request } from "../api";
import PaginatedRows from "../components/PaginatedRows";
import "../products.css";

const list = (data) => data?.results || data || [];
const today = () => new Date().toISOString().slice(0, 10);
const blank = () => ({
  category: "",
  description: "",
  amount: "",
  document_date: today(),
  due_date: "",
  notifications_enabled: false,
  notes: "",
});
const money = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const statusLabel = {
  OPEN: "Da pagare",
  PARTIALLY_PAID: "Parziale",
  PAID: "Pagata",
  CANCELLED: "Eliminata",
  DRAFT: "Bozza",
};

export default function ExpensesPage() {
  const [expenses, setExpenses] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selected, setSelected] = useState([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ALL");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(blank());
  const [newCategoryOpen, setNewCategoryOpen] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const notice = (text, ok = true) => {
    setSuccess(ok);
    setMessage(text);
  };
  const load = async () => {
    try {
      const [expenseData, categoryData] = await Promise.all([
        request("/expenses/expenses/?page_size=200"),
        request("/expenses/categories/?is_active=True"),
      ]);
      setExpenses(list(expenseData));
      setCategories(list(categoryData));
    } catch (error) {
      notice(error.message, false);
    }
  };
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);
  const items = useMemo(
    () =>
      expenses.filter((expense) => {
        const text = `${expense.description} ${expense.document_number || ""}`.toLowerCase();
        return (
          (!query.trim() || text.includes(query.trim().toLowerCase())) &&
          (status === "ALL" || expense.status === status)
        );
      }),
    [expenses, query, status],
  );
  const categoryName = (id) => categories.find((item) => item.id === id)?.name || "Categoria non indicata";
  const outstanding = (item) => Number(item.total_amount || 0) - Number(item.paid_amount || 0);
  const date = (value) =>
    value ? new Intl.DateTimeFormat("it-IT").format(new Date(`${value}T00:00:00`)) : "Senza scadenza";
  const toggle = (id) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const toggleAll = () => setSelected(selected.length === items.length ? [] : items.map((item) => item.id));

  async function createExpense(event) {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const expense = await request("/expenses/expenses/", {
        method: "POST",
        body: JSON.stringify({
          category: form.category,
          description: form.description,
          document_date: form.document_date,
          due_date: form.due_date || null,
          notifications_enabled: form.notifications_enabled,
          taxable_amount: form.amount,
          tax_amount: "0.00",
          total_amount: form.amount,
          notes: form.notes,
        }),
      });
      await request(`/expenses/expenses/${expense.id}/open/`, { method: "POST", body: JSON.stringify({}) });
      if (form.due_date && form.notifications_enabled)
        await request("/expenses/expenses/refresh-due-notifications/", {
          method: "POST",
          body: JSON.stringify({}),
        });
      setFormOpen(false);
      setForm(blank());
      notice(
        form.due_date && form.notifications_enabled
          ? "Spesa registrata: riceverai un avviso alla scadenza."
          : "Spesa registrata correttamente.",
      );
      await load();
    } catch (error) {
      notice(error.message, false);
    } finally {
      setSaving(false);
    }
  }
  async function createCategory() {
    if (!newCategory.trim()) return notice("Inserisci il nome della categoria.", false);
    try {
      const created = await request("/expenses/categories/", {
        method: "POST",
        body: JSON.stringify({ code: `SPESA-${Date.now()}`, name: newCategory.trim(), is_active: true }),
      });
      setCategories((current) => [...current, created].sort((a, b) => a.name.localeCompare(b.name, "it")));
      setForm((current) => ({ ...current, category: created.id }));
      setNewCategory("");
      setNewCategoryOpen(false);
      notice("Categoria creata correttamente.");
    } catch (error) {
      notice(error.message, false);
    }
  }
  async function markSelectedPaid() {
    const payable = expenses.filter(
      (item) =>
        selected.includes(item.id) &&
        ["OPEN", "PARTIALLY_PAID"].includes(item.status) &&
        outstanding(item) > 0,
    );
    if (!payable.length) return notice("Seleziona almeno una spesa da pagare.", false);
    setSaving(true);
    try {
      await Promise.all(
        payable.map((item) =>
          request(`/expenses/expenses/${item.id}/add-payment/`, {
            method: "POST",
            body: JSON.stringify({
              amount: outstanding(item).toFixed(2),
              payment_method: "CASH",
              paid_at: new Date().toISOString(),
              notes: "Pagamento registrato dalla lista spese.",
            }),
          }),
        ),
      );
      setSelected([]);
      notice("Spese selezionate segnate come pagate.");
      await load();
    } catch (error) {
      notice(error.message, false);
    } finally {
      setSaving(false);
    }
  }
  async function deleteSelected() {
    const removable = expenses.filter(
      (item) =>
        selected.includes(item.id) && Number(item.paid_amount || 0) === 0 && item.status !== "CANCELLED",
    );
    if (!removable.length) return notice("Puoi eliminare soltanto spese non ancora pagate.", false);
    setSaving(true);
    try {
      await Promise.all(
        removable.map((item) =>
          request(`/expenses/expenses/${item.id}/cancel/`, {
            method: "POST",
            body: JSON.stringify({ reason: "Eliminata dalla lista spese." }),
          }),
        ),
      );
      setSelected([]);
      notice("Spese selezionate eliminate correttamente.");
      await load();
    } catch (error) {
      notice(error.message, false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="products-page expenses-page">
      <style>{`.expense-form{display:grid;grid-template-columns:1.25fr repeat(3,minmax(140px,1fr));gap:14px;align-items:end;padding:20px;border-radius:14px;background:#fff;box-shadow:0 7px 22px #25171a09}.expense-form label{display:grid;gap:6px;font-size:11px;font-weight:900}.expense-form input,.expense-form select{box-sizing:border-box;width:100%;height:42px;border:1px solid #ded9db;border-radius:8px;padding:0 10px;background:#fff;font:inherit}.expense-copy{grid-row:span 2}.expense-form .expense-notes{grid-column:2/4}.expense-form label.notification-control{display:flex;align-items:center;gap:10px;min-height:42px;padding:0 12px;border:1px solid #ded9db;border-radius:8px;background:#fff;font-size:12px;cursor:pointer}.expense-form .notification-control input{width:18px;height:18px;margin:0;padding:0;accent-color:#ed001b;cursor:pointer}.expense-category-add{display:flex;gap:7px}.expense-category-add select{min-width:0;flex:1}.expense-category-add button{display:grid;width:42px;height:42px;place-items:center;border:1px solid #e2dddf;border-radius:8px;background:#fff;color:#b70018;font-size:21px;font-weight:800;cursor:pointer}.expense-new-category{display:flex;gap:7px}.expense-new-category input{min-width:0;flex:1}.expense-new-category button{height:42px;border:0;border-radius:8px;padding:0 12px;background:#18151a;color:#fff;font:inherit;font-size:12px;font-weight:800;cursor:pointer}.expense-heading,.expense-row{display:grid;grid-template-columns:34px minmax(175px,1.25fr) minmax(130px,.8fr) 120px 130px 110px;align-items:center;gap:18px;padding:15px 22px}.expense-heading{color:#8b858a;font-size:10px;font-weight:900;letter-spacing:.07em;text-transform:uppercase}.expense-row{border-top:1px solid #eeeaea}.expense-row.selected{background:#edf8f7}.expense-row>div{display:grid;gap:4px}.expense-row strong{font-size:13px}.expense-row span{color:#817b80;font-size:12px}.expense-row b{color:#b70018;font-size:13px}.expense-check{display:grid!important;place-items:center}.expense-check input{width:17px;height:17px;accent-color:#178c82;cursor:pointer}.expense-status{justify-self:start;padding:5px 8px;border-radius:7px;background:#fff3d9;color:#a56800;font-size:10px;font-style:normal;font-weight:900}.expense-status.paid{background:#edf9f1;color:#167444}.expense-status.cancelled{background:#fff0f2;color:#b00019}.expense-status.partially_paid{background:#fff3d9;color:#a56800}@media(max-width:900px){.expense-form{grid-template-columns:1fr 1fr}.expense-copy{grid-column:1/-1;grid-row:auto}.expense-form .expense-notes{grid-column:auto}.expense-heading{display:none}.expense-row{grid-template-columns:28px 1fr auto;padding:16px}.expense-row>span,.expense-row>b{display:none}.expense-check{grid-column:1;grid-row:1}.expense-row>div:nth-child(2){grid-column:2}.expense-status{grid-column:3;grid-row:1}}@media(max-width:560px){.expense-form{grid-template-columns:1fr}.expense-form .inline-form-actions button{flex:1}.voucher-filters{align-items:stretch;flex-direction:column}.status-tabs{overflow-x:auto;padding-bottom:2px;white-space:nowrap}}`}</style>
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Gestione</p>
          <h2>Spese</h2>
          <span>Rendiconto unico per fatture, bollette, affitto e uscite quotidiane.</span>
        </div>
        <button
          className="primary-action"
          onClick={() => {
            setForm(blank());
            setFormOpen(true);
          }}
        >
          <Plus size={17} /> Registra spesa
        </button>
      </div>
      {formOpen && (
        <form className="expense-form" onSubmit={createExpense}>
          <div className="inventory-form-copy expense-copy">
            <p className="eyebrow">Nuova spesa</p>
            <h3>Registra una spesa</h3>
            <span>Imposta una scadenza per ricevere il promemoria tra le notifiche.</span>
          </div>
          <label>
            Categoria
            <span className="expense-category-add">
              <select
                name="category"
                required
                value={form.category}
                onChange={(event) => setForm({ ...form, category: event.target.value })}
              >
                <option value="">Seleziona categoria</option>
                {categories.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                title="Aggiungi categoria"
                onClick={() => setNewCategoryOpen((current) => !current)}
              >
                +
              </button>
            </span>
          </label>
          {newCategoryOpen && (
            <label>
              Nuova categoria
              <span className="expense-new-category">
                <input
                  name="new_category"
                  value={newCategory}
                  onChange={(event) => setNewCategory(event.target.value)}
                  placeholder="Es. Utenze"
                />
                <button type="button" onClick={createCategory}>
                  Aggiungi
                </button>
              </span>
            </label>
          )}
          <label>
            Descrizione
            <input
              name="description"
              required
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="Es. Bolletta elettrica"
            />
          </label>
          <label>
            Importo €
            <input
              name="total_amount"
              required
              type="number"
              min="0.01"
              step="0.01"
              value={form.amount}
              onChange={(event) => setForm({ ...form, amount: event.target.value })}
            />
          </label>
          <label>
            Data documento
            <input
              name="document_date"
              required
              type="date"
              value={form.document_date}
              onChange={(event) => setForm({ ...form, document_date: event.target.value })}
            />
          </label>
          <label>
            Scadenza
            <input
              name="due_date"
              type="date"
              min={form.document_date}
              value={form.due_date}
              onChange={(event) => setForm({ ...form, due_date: event.target.value })}
            />
          </label>
          <label className="notification-control">
            <input
              name="notifications_enabled"
              type="checkbox"
              checked={form.notifications_enabled}
              onChange={(event) => setForm({ ...form, notifications_enabled: event.target.checked })}
            />
            <span>Avvisami alla scadenza</span>
          </label>
          <label className="expense-notes">
            Note
            <input
              name="notes"
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
              placeholder="Facoltative"
            />
          </label>
          <div className="inline-form-actions">
            <button type="button" className="secondary-action" onClick={() => setFormOpen(false)}>
              Annulla
            </button>
            <button className="primary-action" disabled={saving}>
              {saving ? "Registrazione..." : "Registra"}
            </button>
          </div>
        </form>
      )}
      {message && <p className={success ? "operation-success" : "catalog-error"}>{message}</p>}
      <div className="voucher-filters">
        <div className="products-search">
          <Search size={18} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Cerca una spesa"
          />
        </div>
        <div className="status-tabs">
          {[
            ["ALL", "Tutte"],
            ["OPEN", "Da pagare"],
            ["PARTIALLY_PAID", "Parziali"],
            ["PAID", "Pagate"],
            ["CANCELLED", "Eliminate"],
          ].map(([value, label]) => (
            <button
              type="button"
              className={status === value ? "active" : ""}
              key={value}
              onClick={() => setStatus(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {selected.length > 0 && (
        <div className="table-selection-actions">
          <span>
            {selected.length} {selected.length === 1 ? "spesa selezionata" : "spese selezionate"}
          </span>
          <button type="button" onClick={() => setSelected([])}>
            Deseleziona
          </button>
          <button type="button" onClick={markSelectedPaid} disabled={saving}>
            <CheckCircle2 size={16} /> Segna come pagate
          </button>
          <button type="button" className="delete-selected" onClick={deleteSelected} disabled={saving}>
            <Trash2 size={16} /> Elimina
          </button>
        </div>
      )}
      <article className="products-list">
        <div className="expense-heading">
          <span className="expense-check">
            <input
              type="checkbox"
              checked={items.length > 0 && selected.length === items.length}
              onChange={toggleAll}
              aria-label="Seleziona tutte le spese"
            />
          </span>
          <span>Spesa</span>
          <span>Categoria</span>
          <span>Scadenza</span>
          <span>Totale</span>
          <span>Stato</span>
        </div>
        {!items.length ? (
          <div className="empty-product-state">
            <BanknoteArrowDown size={28} />
            <strong>Nessuna spesa trovata</strong>
            <span>Registra la prima uscita per tenere sotto controllo il negozio.</span>
          </div>
        ) : (
          <PaginatedRows items={items} resetKey={`${query}-${status}`}>
            {(rows) =>
              rows.map((item) => (
                <div className={`expense-row ${selected.includes(item.id) ? "selected" : ""}`} key={item.id}>
                  <span className="expense-check">
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      onChange={() => toggle(item.id)}
                      aria-label={`Seleziona ${item.description}`}
                    />
                  </span>
                  <div>
                    <strong>{item.description}</strong>
                    <span>{item.notes || `Documento del ${date(item.document_date)}`}</span>
                  </div>
                  <span>{categoryName(item.category)}</span>
                  <span>{date(item.due_date)}</span>
                  <b>{money.format(Number(item.total_amount || 0))}</b>
                  <em className={`expense-status ${item.status.toLowerCase()}`}>
                    {statusLabel[item.status] || item.status}
                  </em>
                </div>
              ))
            }
          </PaginatedRows>
        )}
      </article>
    </section>
  );
}
