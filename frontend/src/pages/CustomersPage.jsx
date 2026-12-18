import { useEffect, useState } from "react";
import { Download, Pencil, Plus, Search, Trash2, UsersRound } from "lucide-react";
import { request } from "../api";
import CustomerCard from "../components/CustomerCard";
import PaginatedRows from "../components/PaginatedRows";
import "../products.css";

const list = (data) => data?.results || data || [];
const emptyForm = { first_name: "", last_name: "", birth_date: "", email: "", phone: "", city: "" };

export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [query, setQuery] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState([]);
  const [openId, setOpenId] = useState(null);
  const load = async (search = query) => {
    try {
      setCustomers(
        list(await request(`/customers/customers/?search=${encodeURIComponent(search)}&page_size=200`)),
      );
    } catch (error) {
      setIsSuccess(false);
      setMessage(error.message);
    }
  };
  useEffect(() => {
    load("");
  }, []);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setMessage("");
    setFormOpen(true);
  };
  const openEdit = (customer) => {
    setEditing(customer);
    setForm({
      first_name: customer.first_name,
      last_name: customer.last_name,
      birth_date: customer.birth_date || "",
      email: customer.email || "",
      phone: customer.phone || "",
      city: customer.city || "",
    });
    setMessage("");
    setFormOpen(true);
  };
  async function save(event) {
    event.preventDefault();
    setMessage("");
    setSaving(true);
    try {
      const sameSurname = list(
        await request(`/customers/customers/?search=${encodeURIComponent(form.last_name)}`),
      );
      const duplicate = sameSurname.find(
        (item) =>
          item.id !== editing?.id &&
          item.first_name.trim().toLowerCase() === form.first_name.trim().toLowerCase() &&
          item.last_name.trim().toLowerCase() === form.last_name.trim().toLowerCase() &&
          (item.birth_date || "") === form.birth_date,
      );
      if (duplicate) throw new Error("Esiste già un cliente con stesso nome, cognome e data di nascita.");
      const payload = {
        ...form,
        birth_date: form.birth_date || null,
        customer_code: editing?.customer_code || `CLI-${Date.now()}`,
      };
      await request(editing ? `/customers/customers/${editing.id}/` : "/customers/customers/", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      setForm(emptyForm);
      setFormOpen(false);
      setIsSuccess(true);
      setMessage(editing ? "Cliente modificato correttamente." : "Cliente registrato correttamente.");
      await load("");
    } catch (error) {
      setIsSuccess(false);
      setMessage(error.message);
    } finally {
      setSaving(false);
    }
  }
  async function remove(customer) {
    try {
      await request(`/customers/customers/${customer.id}/`, { method: "DELETE" });
      setIsSuccess(true);
      setMessage("Cliente eliminato correttamente.");
      await load("");
    } catch (error) {
      setIsSuccess(false);
      setMessage(error.message);
    }
  }
  const toggleSelected = (id) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const toggleAll = () =>
    setSelected(selected.length === customers.length ? [] : customers.map((customer) => customer.id));
  function downloadSelected() {
    const rows = customers.filter((customer) => selected.includes(customer.id));
    const csv = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const content = [
      ["Codice", "Nome", "Cognome", "Data di nascita", "Email", "Telefono", "Città"],
      ...rows.map((customer) => [
        customer.customer_code,
        customer.first_name,
        customer.last_name,
        customer.birth_date,
        customer.email,
        customer.phone,
        customer.city,
      ]),
    ]
      .map((row) => row.map(csv).join(","))
      .join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    link.download = "clienti.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function deleteSelected() {
    try {
      await Promise.all(selected.map((id) => request(`/customers/customers/${id}/`, { method: "DELETE" })));
      setSelected([]);
      setIsSuccess(true);
      setMessage("Clienti eliminati correttamente.");
      await load();
    } catch (error) {
      setIsSuccess(false);
      setMessage(error.message);
    }
  }
  return (
    <section className="products-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Clienti</p>
          <h2>Anagrafica clienti</h2>
          <span>Contatti, dati anagrafici e riconoscimento degli omonimi.</span>
        </div>
        <button className="primary-action" onClick={openCreate}>
          <Plus size={17} /> Nuovo cliente
        </button>
      </div>
      {formOpen && (
        <form className="customer-form" onSubmit={save}>
          <div className="inventory-form-copy">
            <p className="eyebrow">{editing ? "Modifica anagrafica" : "Nuova anagrafica"}</p>
            <h3>{editing ? "Modifica cliente" : "Registra un cliente"}</h3>
            <span>Nome, cognome e data di nascita evitano le omonimie.</span>
          </div>
          <label>
            Nome
            <input
              name="first_name"
              required
              value={form.first_name}
              onChange={(event) => update("first_name", event.target.value)}
            />
          </label>
          <label>
            Cognome
            <input
              name="last_name"
              required
              value={form.last_name}
              onChange={(event) => update("last_name", event.target.value)}
            />
          </label>
          <label>
            Data di nascita
            <input
              name="birth_date"
              type="date"
              value={form.birth_date}
              onChange={(event) => update("birth_date", event.target.value)}
            />
          </label>
          <label>
            Email
            <input
              name="email"
              type="email"
              value={form.email}
              onChange={(event) => update("email", event.target.value)}
            />
          </label>
          <label>
            Telefono
            <input
              name="phone"
              value={form.phone}
              onChange={(event) => update("phone", event.target.value)}
            />
          </label>
          <label>
            Città
            <input name="city" value={form.city} onChange={(event) => update("city", event.target.value)} />
          </label>
          <div className="inline-form-actions">
            <button type="button" className="secondary-action" onClick={() => setFormOpen(false)}>
              Annulla
            </button>
            <button className="primary-action" disabled={saving}>
              {saving ? "Salvataggio..." : editing ? "Salva modifiche" : "Registra cliente"}
            </button>
          </div>
        </form>
      )}
      {message && <p className={isSuccess ? "operation-success" : "catalog-error"}>{message}</p>}
      <form
        className="products-search"
        onSubmit={(event) => {
          event.preventDefault();
          load();
        }}
      >
        <Search size={18} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Cerca codice, nome, cognome, email o telefono"
        />
        <button>Ricerca</button>
      </form>
      {selected.length > 0 && (
        <div className="table-selection-actions">
          <span>
            {selected.length} {selected.length === 1 ? "cliente selezionato" : "clienti selezionati"}
          </span>
          <button type="button" onClick={() => setSelected([])}>
            Deseleziona
          </button>
          <button type="button" onClick={downloadSelected}>
            <Download size={16} /> Scarica CSV
          </button>
          <button type="button" className="delete-selected" onClick={deleteSelected}>
            <Trash2 size={16} /> Elimina
          </button>
        </div>
      )}
      <div
        className={`sales-split${openId && customers.some((item) => item.id === openId) ? " has-detail" : ""}`}
      >
        <article className="products-list">
          <div className="customer-heading">
            <span className="table-row-check">
              <input
                type="checkbox"
                aria-label="Seleziona tutti i clienti"
                checked={customers.length > 0 && selected.length === customers.length}
                onChange={toggleAll}
              />
            </span>
            <span>Cliente</span>
            <span>Contatti</span>
            <span>Data di nascita</span>
            <span>Azioni</span>
          </div>
          {!customers.length ? (
            <div className="empty-product-state">
              <UsersRound size={28} />
              <strong>Nessun cliente trovato</strong>
              <span>Registra una nuova anagrafica per associarla a vendite, resi e buoni.</span>
            </div>
          ) : (
            <PaginatedRows items={customers} resetKey={query}>
              {(rows) =>
                rows.map((customer) => (
                  <div
                    className={`customer-row${selected.includes(customer.id) ? " selected" : ""}${
                      customer.id === openId ? " open" : ""
                    }`}
                    key={customer.id}
                  >
                    <span className="table-row-check">
                      <input
                        type="checkbox"
                        aria-label={`Seleziona ${customer.full_name}`}
                        checked={selected.includes(customer.id)}
                        onChange={() => toggleSelected(customer.id)}
                      />
                    </span>
                    <div>
                      <button
                        type="button"
                        className="customer-open"
                        title="Apri la scheda del cliente"
                        onClick={() => setOpenId(customer.id === openId ? null : customer.id)}
                      >
                        {customer.full_name}
                      </button>
                      <span>{customer.customer_code}</span>
                    </div>
                    <span>{customer.phone || customer.email || "Nessun contatto"}</span>
                    <b>
                      {customer.birth_date
                        ? new Intl.DateTimeFormat("it-IT").format(new Date(`${customer.birth_date}T00:00:00`))
                        : "Non indicata"}
                    </b>
                    <div className="customer-actions">
                      <button title="Modifica cliente" onClick={() => openEdit(customer)}>
                        <Pencil size={16} />
                      </button>
                      <button title="Elimina cliente" onClick={() => remove(customer)}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))
              }
            </PaginatedRows>
          )}
        </article>
        {(() => {
          const open = customers.find((item) => item.id === openId);
          return open ? (
            <CustomerCard customer={open} onClose={() => setOpenId(null)} onEdit={() => openEdit(open)} />
          ) : null;
        })()}
      </div>
    </section>
  );
}
