import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  PackagePlus,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { downloadFile, request } from "../api";
import { askConfirm, askText } from "../components/Dialogs";
import { notify } from "../components/Toasts";
import PaginationControls from "../components/PaginationControls";
import "../products.css";

const list = (data) => data?.results || data || [];
const currentYear = String(new Date().getFullYear());
const formatMoneyInput = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toFixed(2) : "";
};
const blank = {
  code: "",
  name: "",
  description: "",
  brand: "",
  category: "",
  tax_rate: "",
  season_type: "",
  season_year: currentYear,
  sku: "",
  size: "",
  color: "",
  barcode: "",
  barcodeId: "",
  purchase_price: "",
  sale_price: "",
  current_sale_price: "",
  quantity: "",
  location: "",
  productId: "",
  rows: [],
};
let rowKey = 0;
const newRow = (sku = "", size = "") => ({ key: ++rowKey, size, sku, barcode: "", quantity: "", saved: "" });
function stockBadge(quantity) {
  if (quantity == null) return <span className="stock-chip">—</span>;
  const tone = quantity <= 0 ? "zero" : quantity <= 2 ? "low" : "ok";
  return <span className={`stock-chip ${tone}`}>{quantity <= 0 ? "esaurito" : quantity}</span>;
}
const blankBulk = {
  brand: "",
  category: "",
  color: "",
  size: "",
  sale_price: "",
  season_type: "",
  season_year: currentYear,
};
const Field = ({ label, children, className = "" }) => (
  <label className={`catalog-field ${className}`}>
    <span>{label}</span>
    {children}
  </label>
);

const seasonLabel = (type) =>
  ({ SPRING_SUMMER: "Primavera/Estate", AUTUMN_WINTER: "Autunno/Inverno" })[type] || "Altro";
const seasonCode = (type, year) =>
  `${type === "SPRING_SUMMER" ? "PE" : type === "AUTUMN_WINTER" ? "AI" : "ALTRO"}-${year}`;

export default function CatalogPage({ canSeeCosts = false }) {
  const [items, setItems] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState({ field: "", direction: "asc" });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(blank);
  const [options, setOptions] = useState({
    brands: [],
    categories: [],
    seasons: [],
    taxes: [],
    sizes: [],
    colors: [],
  });
  const [defaultMarkup, setDefaultMarkup] = useState(2.5);
  const [saving, setSaving] = useState(false);
  const [skuLoading, setSkuLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState([]);
  const [bulk, setBulk] = useState(blankBulk);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkNotice, setBulkNotice] = useState("");
  const scanOpen = useRef(false);
  const searchRef = useRef(null);

  const load = (requestedPage = page, requestedPageSize = pageSize, requestedSort = sort) => {
    setLoading(true);
    const sortParams = requestedSort.field
      ? `&sort=${requestedSort.field}&sort_direction=${requestedSort.direction}`
      : "";
    request(
      `/catalog/variants/?active=true&stock_scope=all&search=${encodeURIComponent(query)}&page=${requestedPage}&page_size=${requestedPageSize}${sortParams}`,
    )
      .then((data) => {
        const rows = list(data);
        // Codice sparato col lettore: se corrisponde esattamente a un solo articolo lo apre subito.
        const code = query.trim().toLowerCase();
        if (code && rows.length === 1 && scanOpen.current) {
          const only = rows[0];
          if (
            only.sku.toLowerCase() === code ||
            (only.barcodes || []).some((item) => item.toLowerCase() === code)
          )
            openEdit(only);
        }
        scanOpen.current = false;
        setItems(rows);
        setTotal(data.count ?? rows.length);
        setPage(requestedPage);
        setSelected((current) => current.filter((id) => rows.some((item) => item.id === id)));
      })
      .catch((requestError) => setError(requestError.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(1, 25);
    Promise.all([
      request("/catalog/brands/?active=true"),
      request("/catalog/categories/?active=true"),
      request("/catalog/seasons/?active=true"),
      request("/core/tax-rates/?is_active=true"),
      request("/catalog/sizes/?active=true"),
      request("/catalog/colors/?active=true"),
      request("/core/settings/"),
      request("/core/locations/").catch(() => []),
    ])
      .then(([brands, categories, seasons, taxes, sizes, colors, settings, locations]) => {
        setOptions({
          brands: list(brands),
          categories: list(categories),
          seasons: list(seasons),
          taxes: list(taxes),
          sizes: list(sizes),
          colors: list(colors),
          locations: list(locations).filter((location) => location.is_active !== false),
        });
        const markup = Number(list(settings)[0]?.default_markup);
        if (Number.isFinite(markup) && markup > 0) setDefaultMarkup(markup);
      })
      .catch((requestError) => setError(requestError.message));
  }, []);

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const updatePurchasePrice = (value) =>
    setForm((current) => {
      const purchasePrice = Number(value);
      const suggestedSalePrice =
        Number.isFinite(purchasePrice) && purchasePrice > 0 ? (purchasePrice * defaultMarkup).toFixed(2) : "";
      return { ...current, purchase_price: value, sale_price: suggestedSalePrice };
    });
  const updateBulk = (key, value) => setBulk((current) => ({ ...current, [key]: value }));
  const close = () => {
    if (!saving && !skuLoading) {
      setOpen(false);
      setEditing(null);
      setError("");
    }
  };
  const toggleSelected = (id) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  const selectedAll = items.length > 0 && items.every((item) => selected.includes(item.id));
  const changePage = (nextPage) => load(nextPage);
  const changePageSize = (nextPageSize) => load(1, nextPageSize);
  const toggleSort = (field) => {
    const nextSort = { field, direction: sort.field === field && sort.direction === "asc" ? "desc" : "asc" };
    setSort(nextSort);
    load(1, pageSize, nextSort);
  };
  const SortLabel = ({ field, children }) => {
    const active = sort.field === field;
    const Icon = active ? (sort.direction === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <button
        type="button"
        className={`catalog-sort${active ? " active" : ""}`}
        onClick={() => toggleSort(field)}
        aria-label={`Ordina per ${children}`}
      >
        <span>{children}</span>
        <Icon size={12} />
      </button>
    );
  };

  async function ensureSeason(type, year) {
    if (!type) return null;
    const normalizedYear = Number(year) || new Date().getFullYear();
    const found = options.seasons.find(
      (season) => season.season_type === type && Number(season.year) === normalizedYear,
    );
    if (found) return found.id;
    const created = await request("/catalog/seasons/", {
      method: "POST",
      body: JSON.stringify({
        code: seasonCode(type, normalizedYear),
        name: `${seasonLabel(type)} ${normalizedYear}`,
        season_type: type,
        year: normalizedYear,
      }),
    });
    setOptions((current) => ({ ...current, seasons: [...current.seasons, created] }));
    return created.id;
  }

  async function quickAdd(kind, target = "form") {
    const labels = { brands: "della marca", categories: "della categoria", colors: "del colore" };
    const name = (await askText(`Nome ${labels[kind]}`))?.trim();
    if (!name) return;
    const code = `${
      name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 20) || "NUOVO"
    }_${Date.now().toString().slice(-5)}`;
    try {
      const created = await request(
        { brands: "/catalog/brands/", categories: "/catalog/categories/", colors: "/catalog/colors/" }[kind],
        {
          method: "POST",
          body: JSON.stringify({ code, name }),
        },
      );
      setOptions((current) => ({ ...current, [kind]: [...current[kind], created] }));
      const field = { brands: "brand", categories: "category", colors: "color" }[kind];
      if (target === "bulk") updateBulk(field, created.id);
      else update(field, created.id);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function openEdit(item) {
    setSkuLoading(false);
    try {
      const [product, codes, prices] = await Promise.all([
        request(`/catalog/products/${item.product}/`),
        request(`/catalog/barcodes/?variant=${item.id}`),
        request(`/pricing/sale-prices/?variant=${item.id}&current=true`),
      ]);
      const barcode = list(codes)[0];
      const price = list(prices)[0];
      const season = options.seasons.find((entry) => entry.id === product.season);
      setEditing(item);
      setForm({
        code: product.code,
        name: product.name,
        description: product.description || "",
        brand: product.brand || "",
        category: product.category || "",
        tax_rate: product.tax_rate || "",
        season_type: season?.season_type || "",
        season_year: season?.year ? String(season.year) : currentYear,
        sku: item.sku,
        size: item.size,
        color: item.color || "",
        barcode: barcode?.code || "",
        barcodeId: barcode?.id || "",
        purchase_price: formatMoneyInput(item.purchase_price),
        sale_price: price?.amount || "",
        current_sale_price: price?.amount || "",
      });
      setOpen(true);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function openNew() {
    setEditing(null);
    setError("");
    setForm({ ...blank, rows: [newRow()] });
    setOpen(true);
    setSkuLoading(true);
    try {
      const result = await request("/catalog/variants/reserve-skus/", {
        method: "POST",
        body: JSON.stringify({ count: 1 }),
      });
      if (!result.skus?.[0]) throw new Error("Non è stato possibile generare il prossimo SKU.");
      setForm((current) => ({
        ...current,
        sku: result.skus[0],
        rows: current.rows.map((row, index) =>
          index === 0 && !row.sku ? { ...row, sku: result.skus[0] } : row,
        ),
      }));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSkuLoading(false);
    }
  }

  // ---------- Griglia taglie × quantità (solo nuovo articolo) ----------
  const updateRow = (key, field, value) =>
    setForm((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    }));
  const removeRow = (key) =>
    setForm((current) =>
      current.rows.length > 1 ? { ...current, rows: current.rows.filter((row) => row.key !== key) } : current,
    );

  async function addRow(size = "") {
    const empty = size && form.rows.find((item) => !item.size && !item.saved);
    if (empty) {
      updateRow(empty.key, "size", size);
      return;
    }
    const row = newRow("", size);
    setForm((current) => ({ ...current, rows: [...current.rows, row] }));
    setSkuLoading(true);
    try {
      const result = await request("/catalog/variants/reserve-skus/", {
        method: "POST",
        body: JSON.stringify({ count: 1 }),
      });
      setForm((current) => ({
        ...current,
        rows: current.rows.map((item) =>
          item.key === row.key && !item.sku ? { ...item, sku: result.skus?.[0] || "" } : item,
        ),
      }));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSkuLoading(false);
    }
  }

  function toggleSize(sizeId) {
    const existing = form.rows.find((row) => row.size === sizeId);
    if (existing) {
      if (existing.saved) return;
      if (form.rows.length > 1) removeRow(existing.key);
      else updateRow(existing.key, "size", "");
      return;
    }
    addRow(sizeId);
  }

  async function saveNew() {
    const rows = form.rows.filter((row) => !row.saved);
    const sizes = form.rows.map((row) => row.size);
    if (rows.some((row) => !row.size)) throw new Error("Scegli la taglia in ogni riga della griglia.");
    if (rows.some((row) => !row.sku.trim())) throw new Error("Ogni riga deve avere uno SKU.");
    if (new Set(sizes).size !== sizes.length) throw new Error("La stessa taglia compare in due righe.");
    const season = await ensureSeason(form.season_type, form.season_year);
    let productId = form.productId;
    if (!productId) {
      const product = await request("/catalog/products/", {
        method: "POST",
        body: JSON.stringify({
          code: form.code,
          name: form.name,
          description: form.description,
          brand: form.brand || null,
          category: form.category,
          season,
          tax_rate: form.tax_rate,
        }),
      });
      productId = product.id;
      setForm((current) => ({ ...current, productId }));
    }
    const location = form.location || options.locations?.[0]?.id || null;
    const warnings = [];
    let created = 0;
    let pieces = 0;
    for (const row of rows) {
      const sizeLabel = options.sizes.find((item) => item.id === row.size)?.label || "";
      let variant;
      try {
        variant = await request("/catalog/variants/", {
          method: "POST",
          body: JSON.stringify({
            product: productId,
            sku: row.sku.trim(),
            size: row.size,
            color: form.color || null,
            purchase_price: form.purchase_price || null,
          }),
        });
      } catch (requestError) {
        throw new Error(
          `Taglia ${sizeLabel}: ${requestError.message}${created ? ` (le altre ${created} taglie sono già salvate)` : ""}`,
        );
      }
      created += 1;
      setForm((current) => ({
        ...current,
        rows: current.rows.map((item) => (item.key === row.key ? { ...item, saved: variant.id } : item)),
      }));
      try {
        if (row.barcode.trim())
          await request("/catalog/barcodes/", {
            method: "POST",
            body: JSON.stringify({
              variant: variant.id,
              code: row.barcode.trim(),
              barcode_type: "OTHER",
              source: "INTERNAL",
              is_primary: true,
              is_active: true,
            }),
          });
        if (form.sale_price)
          await request("/pricing/sale-prices/", {
            method: "POST",
            body: JSON.stringify({ variant: variant.id, amount: form.sale_price, source: "MANUAL" }),
          });
      } catch (requestError) {
        warnings.push(`taglia ${sizeLabel}: ${requestError.message}`);
      }
      const quantity = Number(row.quantity);
      if (quantity > 0) {
        try {
          await request(`/catalog/variants/${variant.id}/initial-stock/`, {
            method: "POST",
            body: JSON.stringify({ quantity, location }),
          });
          pieces += quantity;
        } catch (requestError) {
          warnings.push(`taglia ${sizeLabel}, quantità non caricata: ${requestError.message}`);
        }
      }
    }
    return { created: form.rows.length, pieces, warnings };
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    if (!editing) {
      try {
        const result = await saveNew();
        setOpen(false);
        setForm(blank);
        load();
        notify(
          `${form.name}: ${result.created} ${result.created === 1 ? "taglia creata" : "taglie create"}${
            result.pieces ? `, ${result.pieces} pezzi caricati` : ""
          }.`,
        );
        if (result.warnings.length)
          setError(
            `Articolo creato, ma alcune operazioni non sono riuscite: ${result.warnings.join("; ")}. Puoi completarle dal Magazzino o modificando l'articolo.`,
          );
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setSaving(false);
      }
      return;
    }
    try {
      const season = await ensureSeason(form.season_type, form.season_year);
      const productData = {
        code: form.code,
        name: form.name,
        description: form.description,
        brand: form.brand || null,
        category: form.category,
        season,
        tax_rate: form.tax_rate,
      };
      let variantId = editing?.id;
      if (editing) {
        await request(`/catalog/products/${editing.product}/`, {
          method: "PATCH",
          body: JSON.stringify(productData),
        });
        await request(`/catalog/variants/${editing.id}/`, {
          method: "PATCH",
          body: JSON.stringify({
            sku: form.sku,
            size: form.size,
            color: form.color || null,
            purchase_price: form.purchase_price || null,
          }),
        });
      } else {
        const product = await request("/catalog/products/", {
          method: "POST",
          body: JSON.stringify(productData),
        });
        const variant = await request("/catalog/variants/", {
          method: "POST",
          body: JSON.stringify({
            product: product.id,
            sku: form.sku,
            size: form.size,
            color: form.color || null,
            purchase_price: form.purchase_price || null,
          }),
        });
        variantId = variant.id;
      }
      if (form.barcode.trim()) {
        await request(form.barcodeId ? `/catalog/barcodes/${form.barcodeId}/` : "/catalog/barcodes/", {
          method: form.barcodeId ? "PATCH" : "POST",
          body: JSON.stringify(
            form.barcodeId
              ? { code: form.barcode.trim() }
              : {
                  variant: variantId,
                  code: form.barcode.trim(),
                  barcode_type: "OTHER",
                  source: "INTERNAL",
                  is_primary: true,
                  is_active: true,
                },
          ),
        });
      } else if (form.barcodeId) await request(`/catalog/barcodes/${form.barcodeId}/`, { method: "DELETE" });
      if (form.sale_price && form.sale_price !== form.current_sale_price) {
        await request("/pricing/sale-prices/", {
          method: "POST",
          body: JSON.stringify({ variant: variantId, amount: form.sale_price, source: "MANUAL" }),
        });
      }
      setOpen(false);
      setEditing(null);
      setForm(blank);
      load();
      notify("Articolo aggiornato.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  async function applyBulk() {
    const changes = Object.fromEntries(
      Object.entries(bulk).filter(
        ([key, value]) => value !== "" && key !== "season_type" && key !== "season_year",
      ),
    );
    if (!Object.keys(changes).length && !bulk.season_type) {
      setError("Seleziona almeno un valore da modificare.");
      return;
    }
    setBulkSaving(true);
    setError("");
    setBulkNotice("");
    try {
      if (bulk.season_type) changes.season = await ensureSeason(bulk.season_type, bulk.season_year);
      const result = await request("/catalog/variants/bulk-update/", {
        method: "POST",
        body: JSON.stringify({ variants: selected, changes }),
      });
      setBulkNotice(`${result.updated} righe aggiornate correttamente.`);
      setBulk(blankBulk);
      load();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBulkSaving(false);
    }
  }

  async function archiveBulk() {
    if (
      !(await askConfirm(
        `Vuoi cancellare ${selected.length} righe dal catalogo? Le varianti saranno archiviate e non più visibili.`,
      ))
    )
      return;
    setBulkSaving(true);
    setError("");
    setBulkNotice("");
    try {
      const result = await request("/catalog/variants/bulk-archive/", {
        method: "POST",
        body: JSON.stringify({ variants: selected }),
      });
      setBulkNotice(`${result.archived} righe cancellate dal catalogo.`);
      setSelected([]);
      load();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBulkSaving(false);
    }
  }

  async function exportBulk() {
    try {
      await downloadFile("/catalog/variants/export-csv/", "catalogo-selezionato.csv", {
        method: "POST",
        body: JSON.stringify({ variants: selected }),
      });
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  return (
    <section className="products-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Prodotti</p>
          <h2>Catalogo</h2>
          <span>Clicca sul titolo dell’articolo per modificarlo.</span>
        </div>
        <button className="primary-action" onClick={openNew}>
          <PackagePlus size={17} /> Nuovo articolo
        </button>
      </div>
      <form
        className="products-search"
        onSubmit={(event) => {
          event.preventDefault();
          scanOpen.current = true;
          load(1);
        }}
      >
        <Search size={18} />
        <input
          ref={searchRef}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Cerca nome, SKU, barcode o codice prodotto"
        />
        <button>Ricerca</button>
      </form>
      {error && !open && <p className="catalog-error">{error}</p>}
      {selected.length > 0 && (
        <section className="catalog-bulk-panel">
          <div className="catalog-bulk-heading">
            <strong>{selected.length} righe selezionate</strong>
            <span>Applica solo i campi compilati.</span>
          </div>
          <div className="catalog-bulk-fields">
            <Field label="Marca">
              <span className="select-with-add">
                <select
                  name="brand"
                  value={bulk.brand}
                  onChange={(event) => updateBulk("brand", event.target.value)}
                >
                  <option value="">Non modificare</option>
                  {options.brands.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={() => quickAdd("brands", "bulk")} title="Aggiungi marca">
                  <Plus size={16} />
                </button>
              </span>
            </Field>
            <Field label="Categoria">
              <span className="select-with-add">
                <select
                  name="category"
                  value={bulk.category}
                  onChange={(event) => updateBulk("category", event.target.value)}
                >
                  <option value="">Non modificare</option>
                  {options.categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => quickAdd("categories", "bulk")}
                  title="Aggiungi categoria"
                >
                  <Plus size={16} />
                </button>
              </span>
            </Field>
            <Field label="Tipo collezione">
              <select
                name="season_type"
                value={bulk.season_type}
                onChange={(event) => updateBulk("season_type", event.target.value)}
              >
                <option value="">Non modificare</option>
                <option value="SPRING_SUMMER">Primavera/Estate</option>
                <option value="AUTUMN_WINTER">Autunno/Inverno</option>
              </select>
            </Field>
            <Field label="Anno collezione">
              <input
                name="season_year"
                type="number"
                min="2000"
                max="2100"
                disabled={!bulk.season_type}
                value={bulk.season_year}
                onChange={(event) => updateBulk("season_year", event.target.value)}
              />
            </Field>
            <Field label="Colore">
              <span className="select-with-add">
                <select
                  name="color"
                  value={bulk.color}
                  onChange={(event) => updateBulk("color", event.target.value)}
                >
                  <option value="">Non modificare</option>
                  {options.colors.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={() => quickAdd("colors", "bulk")} title="Aggiungi colore">
                  <Plus size={16} />
                </button>
              </span>
            </Field>
            <Field label="Taglia">
              <select
                name="size"
                value={bulk.size}
                onChange={(event) => updateBulk("size", event.target.value)}
              >
                <option value="">Non modificare</option>
                {options.sizes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Prezzo vendita">
              <input
                name="sale_price"
                type="number"
                min="0.01"
                step="0.01"
                value={bulk.sale_price}
                onChange={(event) => updateBulk("sale_price", event.target.value)}
                placeholder="Non modificare"
              />
            </Field>
          </div>
          <div className="catalog-bulk-actions">
            <button className="secondary-action" type="button" disabled={bulkSaving} onClick={exportBulk}>
              <Download size={16} /> Scarica CSV
            </button>
            <button
              className="secondary-action catalog-delete-action"
              type="button"
              disabled={bulkSaving}
              onClick={archiveBulk}
            >
              <Trash2 size={16} /> Cancella selezionati
            </button>
            <button className="primary-action" type="button" disabled={bulkSaving} onClick={applyBulk}>
              {bulkSaving ? "Salvataggio..." : "Applica modifiche"}
            </button>
          </div>
        </section>
      )}
      {bulkNotice && <p className="operation-success">{bulkNotice}</p>}
      <article className="products-list catalog-table">
        <div className="catalog-heading">
          <span>
            <input
              aria-label="Seleziona tutte le righe"
              type="checkbox"
              checked={selectedAll}
              onChange={() => setSelected(selectedAll ? [] : items.map((item) => item.id))}
            />
          </span>
          <span>Articolo</span>
          <span>
            <SortLabel field="brand">Marca</SortLabel>
          </span>
          <span>
            <SortLabel field="category">Categoria</SortLabel>
          </span>
          <span>
            <SortLabel field="season">Collezione</SortLabel>
          </span>
          <span>IVA</span>
          <span>
            <SortLabel field="sku">SKU</SortLabel>
          </span>
          <span>Variante</span>
          <span>Barcode</span>
          <span className="num">Giacenza</span>
        </div>
        {loading ? (
          <p>Caricamento catalogo...</p>
        ) : (
          items.map((item) => (
            <div className="catalog-row" key={item.id}>
              <span>
                <input
                  aria-label={`Seleziona ${item.product_name}`}
                  type="checkbox"
                  checked={selected.includes(item.id)}
                  onChange={() => toggleSelected(item.id)}
                />
              </span>
              <div>
                <button className="catalog-title" onClick={() => openEdit(item)}>
                  {item.product_name}
                </button>
                <span>{item.product_code}</span>
              </div>
              <span>{item.brand_name || "—"}</span>
              <span>{item.category_name || "—"}</span>
              <span>{item.season_name || "—"}</span>
              <span>{item.tax_rate_name || "—"}</span>
              <b>{item.sku}</b>
              <span>{[item.color_name, item.size_label].filter(Boolean).join(" · ") || "—"}</span>
              <span>{item.barcodes?.join(", ") || "—"}</span>
              <span className="num">{stockBadge(item.stock_quantity)}</span>
            </div>
          ))
        )}
        {!loading && !items.length && (
          <div className="empty-note catalog-empty">
            {query ? (
              <>
                Nessun articolo trovato per “{query}”. Controlla lo SKU o il barcode, oppure{" "}
                <button type="button" className="link-button" onClick={openNew}>
                  crea un nuovo articolo
                </button>
                .
              </>
            ) : (
              <>
                Il catalogo è vuoto.{" "}
                <button type="button" className="link-button" onClick={openNew}>
                  Crea il primo articolo
                </button>{" "}
                con le sue taglie e le quantità.
              </>
            )}
          </div>
        )}
      </article>
      {!loading && (
        <PaginationControls
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={changePage}
          onPageSizeChange={changePageSize}
        />
      )}
      {open && (
        <div className="catalog-modal-layer">
          <button className="catalog-modal-backdrop" onClick={close} />
          <form className="catalog-modal" onSubmit={save}>
            <header>
              <div>
                <p className="eyebrow">Catalogo</p>
                <h3>{editing ? "Modifica articolo" : "Nuovo articolo"}</h3>
              </div>
              <button type="button" onClick={close}>
                <X size={19} />
              </button>
            </header>
            {error && <p className="catalog-error">{error}</p>}
            <div className="catalog-form-grid">
              <Field label="Codice prodotto">
                <input
                  name="code"
                  required
                  value={form.code}
                  onChange={(event) => update("code", event.target.value)}
                />
              </Field>
              <Field label="Nome prodotto">
                <input
                  name="name"
                  required
                  value={form.name}
                  onChange={(event) => update("name", event.target.value)}
                />
              </Field>
              <Field label="Descrizione">
                <input
                  name="description"
                  value={form.description}
                  onChange={(event) => update("description", event.target.value)}
                />
              </Field>
              <Field label="Tipo collezione">
                <select
                  name="season_type"
                  value={form.season_type}
                  onChange={(event) => update("season_type", event.target.value)}
                >
                  <option value="">Nessuna</option>
                  <option value="SPRING_SUMMER">Primavera/Estate</option>
                  <option value="AUTUMN_WINTER">Autunno/Inverno</option>
                </select>
              </Field>
              <Field label="Anno collezione">
                <input
                  name="season_year"
                  type="number"
                  min="2000"
                  max="2100"
                  disabled={!form.season_type}
                  value={form.season_year}
                  onChange={(event) => update("season_year", event.target.value)}
                />
              </Field>
              {[
                ["Marca", "brands", "brand", false],
                ["Categoria", "categories", "category", true],
              ].map(([label, kind, key, required]) => (
                <Field key={key} label={label}>
                  <span className="select-with-add">
                    <select
                      name={key}
                      required={required}
                      value={form[key]}
                      onChange={(event) => update(key, event.target.value)}
                    >
                      <option value="">{required ? "Seleziona" : "Nessuna"}</option>
                      {options[kind].map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => quickAdd(kind)}>
                      <Plus size={16} />
                    </button>
                  </span>
                </Field>
              ))}
              <Field label="IVA">
                <select
                  name="tax_rate"
                  required
                  value={form.tax_rate}
                  onChange={(event) => update("tax_rate", event.target.value)}
                >
                  <option value="">Seleziona</option>
                  {options.taxes.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
              {editing && (
                <>
                  <Field label="SKU">
                    <input
                      name="sku"
                      required
                      disabled={!editing && skuLoading}
                      value={form.sku}
                      placeholder={skuLoading ? "Generazione SKU..." : "SKU progressivo"}
                      onChange={(event) => update("sku", event.target.value)}
                    />
                  </Field>
                  <Field label="Taglia">
                    <select
                      name="size"
                      required
                      value={form.size}
                      onChange={(event) => update("size", event.target.value)}
                    >
                      <option value="">Seleziona</option>
                      {options.sizes.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </>
              )}
              <Field label="Colore">
                <span className="select-with-add">
                  <select
                    name="color"
                    value={form.color}
                    onChange={(event) => update("color", event.target.value)}
                  >
                    <option value="">Nessuno</option>
                    {options.colors.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => quickAdd("colors")}>
                    <Plus size={16} />
                  </button>
                </span>
              </Field>
              {canSeeCosts && (
                <Field label="Prezzo di acquisto">
                  <input
                    name="purchase_price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.purchase_price}
                    onChange={(event) => updatePurchasePrice(event.target.value)}
                    placeholder="0,00"
                  />
                </Field>
              )}
              <Field label="Prezzo vendita">
                <input
                  name="sale_price"
                  data-field="amount"
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={form.sale_price}
                  onChange={(event) => update("sale_price", event.target.value)}
                />
                {canSeeCosts && (
                  <small className="catalog-markup">
                    {(() => {
                      const purchase = Number(form.purchase_price);
                      const sale = Number(form.sale_price);
                      const multiplier = purchase > 0 && sale > 0 ? sale / purchase : defaultMarkup;
                      const percentage = (multiplier - 1) * 100;
                      return (
                        <>
                          <span>Ricarico applicato: {multiplier.toFixed(2)}×</span>
                          <span>Margine: +{percentage.toFixed(2)}%</span>
                        </>
                      );
                    })()}
                  </small>
                )}
              </Field>
              {editing && (
                <Field label="Barcode">
                  <input
                    name="barcode"
                    value={form.barcode}
                    onChange={(event) => update("barcode", event.target.value)}
                  />
                </Field>
              )}
              {!editing && (options.locations || []).length > 1 && (
                <Field label="Sede del carico">
                  <select
                    name="location"
                    value={form.location || options.locations[0].id}
                    onChange={(event) => update("location", event.target.value)}
                  >
                    {options.locations.map((location) => (
                      <option key={location.id} value={location.id}>
                        {location.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {!editing && (
              <section className="size-grid" aria-label="Taglie e quantità">
                <div className="size-grid-head">
                  <div>
                    <h4>Taglie e quantità</h4>
                    <span>
                      Clicca le taglie da creare e scrivi quanti pezzi carichi: ogni taglia diventa una
                      variante con il suo SKU, subito vendibile.
                    </span>
                  </div>
                  <b>
                    {form.rows.filter((row) => row.size).length} taglie ·{" "}
                    {form.rows.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0)} pezzi
                  </b>
                </div>
                <div className="size-chips" role="group" aria-label="Taglie disponibili">
                  {options.sizes.map((size) => {
                    const active = form.rows.some((row) => row.size === size.id);
                    return (
                      <button
                        key={size.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleSize(size.id)}
                      >
                        {size.label}
                      </button>
                    );
                  })}
                </div>
                <table className="data-table size-grid-table">
                  <thead>
                    <tr>
                      <th>Taglia</th>
                      <th>SKU</th>
                      <th>Barcode</th>
                      <th className="num">Quantità da caricare</th>
                      <th aria-label="Rimuovi" />
                    </tr>
                  </thead>
                  <tbody>
                    {form.rows.map((row) => (
                      <tr key={row.key} className={row.saved ? "saved" : ""}>
                        <td>
                          <select
                            aria-label="Taglia"
                            required
                            disabled={Boolean(row.saved)}
                            value={row.size}
                            onChange={(event) => updateRow(row.key, "size", event.target.value)}
                          >
                            <option value="">Seleziona</option>
                            {options.sizes.map((item) => (
                              <option
                                key={item.id}
                                value={item.id}
                                disabled={
                                  item.id !== row.size && form.rows.some((other) => other.size === item.id)
                                }
                              >
                                {item.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            aria-label="SKU"
                            required
                            disabled={Boolean(row.saved)}
                            value={row.sku}
                            placeholder={skuLoading && !row.sku ? "Generazione SKU..." : "SKU progressivo"}
                            onChange={(event) => updateRow(row.key, "sku", event.target.value)}
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Barcode"
                            disabled={Boolean(row.saved)}
                            value={row.barcode}
                            placeholder="Spara o scrivi"
                            onChange={(event) => updateRow(row.key, "barcode", event.target.value)}
                          />
                        </td>
                        <td className="num">
                          <input
                            aria-label="Quantità da caricare"
                            type="number"
                            min="0"
                            max="9999"
                            step="1"
                            inputMode="numeric"
                            disabled={Boolean(row.saved)}
                            value={row.quantity}
                            placeholder="0"
                            onChange={(event) => updateRow(row.key, "quantity", event.target.value)}
                          />
                        </td>
                        <td>
                          {row.saved ? (
                            <span className="stock-chip ok">salvata</span>
                          ) : (
                            <button
                              type="button"
                              className="size-grid-remove"
                              aria-label="Rimuovi riga"
                              disabled={form.rows.length === 1}
                              onClick={() => removeRow(row.key)}
                            >
                              <Trash2 size={16} />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button type="button" className="secondary-action size-grid-add" onClick={() => addRow()}>
                  <Plus size={16} /> Aggiungi riga
                </button>
              </section>
            )}
            <footer>
              <button type="button" className="secondary-action" onClick={close}>
                Annulla
              </button>
              <button className="primary-action" disabled={saving || skuLoading}>
                {saving ? "Salvataggio..." : skuLoading ? "Generazione SKU..." : "Salva modifiche"}
              </button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
