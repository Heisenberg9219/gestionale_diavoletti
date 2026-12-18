import { useEffect, useState } from "react";
import { ClipboardCheck, Copy, Download, Pencil, Plus, XCircle } from "lucide-react";
import { downloadFile, request } from "../api";
import "../products.css";

const list = (data) => data?.results || data || [];
const freshCode = () => `INV-${Date.now()}`;

export default function CountsPage() {
  const [counts, setCounts] = useState([]);
  const [locations, setLocations] = useState([]);
  const [brands, setBrands] = useState([]);
  const [categories, setCategories] = useState([]);
  const [seasons, setSeasons] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [hasCatalog, setHasCatalog] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("Inventario fisico");
  const [location, setLocation] = useState("");
  const [scope, setScope] = useState("FULL");
  const [filters, setFilters] = useState({ brands: [], categories: [], seasons: [], suppliers: [] });
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const visibleCounts = (data) => list(data).filter((item) => item.status !== "CANCELLED");
  const load = async () => {
    try {
      setCounts(visibleCounts(await request("/inventory/counts/")));
    } catch (error) {
      setMessage(error.message);
    }
  };
  useEffect(() => {
    const loadOptions = async () => {
      try {
        const [countData, locationData, brandData, categoryData, seasonData, supplierData, variantData] =
          await Promise.all([
            request("/inventory/counts/"),
            request("/core/locations/?active=true"),
            request("/catalog/brands/"),
            request("/catalog/categories/"),
            request("/catalog/seasons/"),
            request("/suppliers/suppliers/?is_active=true"),
            request("/catalog/variants/?page_size=1"),
          ]);
        setCounts(visibleCounts(countData));
        setLocations(list(locationData));
        setBrands(list(brandData));
        setCategories(list(categoryData));
        setSeasons(list(seasonData));
        setSuppliers(list(supplierData));
        setHasCatalog(list(variantData).length > 0);
      } catch (error) {
        setMessage(error.message);
      }
    };
    loadOptions();
  }, []);
  const setSelected = (key, values) =>
    setFilters((current) => ({ ...current, [key]: Array.from(values, (item) => item.value) }));
  const openCreate = () => {
    if (!hasCatalog) return setMessage("Prima crea almeno un articolo con variante nel Catalogo.");
    setEditing(null);
    setName("Inventario fisico");
    setLocation("");
    setScope("FULL");
    setFilters({ brands: [], categories: [], seasons: [], suppliers: [] });
    setMessage("");
    setFormOpen(true);
  };
  const openEdit = (item) => {
    setEditing(item);
    setName(item.name);
    setLocation(item.location);
    setScope(item.scope);
    setFilters({
      brands: item.brands || [],
      categories: item.categories || [],
      seasons: item.seasons || [],
      suppliers: item.suppliers || [],
    });
    setMessage("");
    setFormOpen(true);
  };
  async function save(event) {
    event.preventDefault();
    if (!location) return setMessage("Seleziona una sede.");
    const hasFilters = Object.values(filters).some((items) => items.length);
    if (scope === "PARTIAL" && !hasFilters)
      return setMessage("Per un inventario parziale scegli almeno un filtro.");
    setSaving(true);
    setMessage("");
    const payload = { name, location, scope, ...filters };
    try {
      if (editing) {
        await request(`/inventory/counts/${editing.id}/`, { method: "PATCH", body: JSON.stringify(payload) });
        setMessage("Inventario in bozza aggiornato.");
      } else {
        const created = await request("/inventory/counts/", {
          method: "POST",
          body: JSON.stringify({ ...payload, code: freshCode() }),
        });
        await request(`/inventory/counts/${created.id}/start/`, { method: "POST" });
        setMessage("Inventario creato e avviato.");
      }
      setFormOpen(false);
      await load();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setSaving(false);
    }
  }
  async function duplicate(item) {
    try {
      await request(`/inventory/counts/${item.id}/duplicate/`, {
        method: "POST",
        body: JSON.stringify({ code: freshCode(), name: `${item.name} (copia)` }),
      });
      setMessage("Copia creata in bozza: puoi modificarla prima di avviarla.");
      await load();
    } catch (error) {
      setMessage(error.message);
    }
  }
  async function remove(item) {
    try {
      await request(`/inventory/counts/${item.id}/`, { method: "DELETE" });
      setMessage("Inventario eliminato definitivamente.");
      await load();
    } catch (error) {
      setMessage(error.message);
    }
  }
  return (
    <section className="products-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Prodotti</p>
          <h2>Inventari</h2>
          <span>Conteggi fisici personalizzati, differenze e rettifiche tracciate.</span>
        </div>
        <button className="primary-action" onClick={openCreate}>
          <Plus size={17} /> Nuovo inventario
        </button>
      </div>
      {formOpen && (
        <form className="inventory-form" onSubmit={save}>
          <div className="inventory-form-copy">
            <p className="eyebrow">{editing ? "Modifica bozza" : "Nuovo conteggio"}</p>
            <h3>{editing ? "Personalizza l'inventario" : "Apri un inventario"}</h3>
            <span>Seleziona tutto il catalogo oppure solo gli articoli che vuoi contare.</span>
          </div>
          <label>
            Nome inventario
            <input name="name" required value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            Sede
            <select
              name="location"
              required
              value={location}
              onChange={(event) => setLocation(event.target.value)}
            >
              <option value="">Seleziona sede</option>
              {locations.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tipo
            <select name="scope" value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="FULL">Tutto il catalogo</option>
              <option value="PARTIAL">Inventario personalizzato</option>
            </select>
          </label>
          {scope === "PARTIAL" && (
            <div className="inventory-filter-grid">
              <label>
                Marca
                <select
                  name="brands"
                  multiple
                  value={filters.brands}
                  onChange={(event) => setSelected("brands", event.target.selectedOptions)}
                >
                  {brands.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Categoria
                <select
                  name="categories"
                  multiple
                  value={filters.categories}
                  onChange={(event) => setSelected("categories", event.target.selectedOptions)}
                >
                  {categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Collezione
                <select
                  name="seasons"
                  multiple
                  value={filters.seasons}
                  onChange={(event) => setSelected("seasons", event.target.selectedOptions)}
                >
                  {seasons.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Fornitore
                <select
                  name="suppliers"
                  multiple
                  value={filters.suppliers}
                  onChange={(event) => setSelected("suppliers", event.target.selectedOptions)}
                >
                  {suppliers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.business_name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="inline-form-actions">
            <button type="button" className="secondary-action" onClick={() => setFormOpen(false)}>
              Annulla
            </button>
            <button className="primary-action" disabled={saving}>
              {saving ? "Salvataggio..." : editing ? "Salva modifiche" : "Avvia inventario"}
            </button>
          </div>
        </form>
      )}
      {message && <p className="catalog-error">{message}</p>}
      <article className="products-list">
        <div className="inventory-heading">
          <span>Inventario</span>
          <span>Sede</span>
          <span>Stato</span>
          <span>Azioni</span>
        </div>
        {!counts.length ? (
          <div className="empty-product-state">
            <ClipboardCheck size={28} />
            <strong>Nessun inventario creato</strong>
            <span>
              Puoi creare un conteggio completo oppure limitarlo a marche, categorie, collezioni e fornitori.
            </span>
          </div>
        ) : (
          counts.map((item) => (
            <div className="inventory-row" key={item.id}>
              <div>
                <strong>{item.name || item.code}</strong>
                <span>
                  {item.code} · {item.scope === "PARTIAL" ? "Personalizzato" : "Completo"}
                </span>
              </div>
              <span>{item.location_name || item.location}</span>
              <b>{item.status}</b>
              <div className="inventory-actions">
                <button
                  title="Scarica CSV"
                  onClick={() => downloadFile(`/inventory/counts/${item.id}/export-csv/`, `${item.code}.csv`)}
                >
                  <Download size={16} />
                </button>
                <button title="Duplica" onClick={() => duplicate(item)}>
                  <Copy size={16} />
                </button>
                {item.status === "DRAFT" && (
                  <button title="Modifica" onClick={() => openEdit(item)}>
                    <Pencil size={16} />
                  </button>
                )}
                {["DRAFT", "IN_PROGRESS"].includes(item.status) && (
                  <button title="Elimina inventario" onClick={() => remove(item)}>
                    <XCircle size={16} />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </article>
    </section>
  );
}
