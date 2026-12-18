import { useEffect, useState } from "react";
import { Award, Gift, Pencil, Plus, Search, Star, Trash2, UsersRound } from "lucide-react";
import { request } from "../api";
import "../products.css";

const list = (data) => data?.results || data || [];
const newCode = (prefix) => `${prefix}-${Date.now()}`;
const now = () => new Date().toISOString().slice(0, 16);
const blankRule = () => ({
  name: "",
  spend_block_amount: "10",
  points_per_block: "1",
  valid_from: now(),
  valid_until: "",
});

export default function LoyaltyPage() {
  const [customers, setCustomers] = useState([]);
  const [points, setPoints] = useState({});
  const [rules, setRules] = useState([]);
  const [activations, setActivations] = useState([]);
  const [rewards, setRewards] = useState([]);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const [formType, setFormType] = useState(null);
  const [editingRule, setEditingRule] = useState(null);
  const [rule, setRule] = useState(blankRule());
  const [reward, setReward] = useState({
    name: "",
    reward_type: "FIXED_AMOUNT_DISCOUNT",
    points_cost: "",
    fixed_amount: "",
    percentage: "",
    validity_days: "180",
  });
  const [issue, setIssue] = useState({ customer: "", definition: "" });
  const [promo, setPromo] = useState({ name: "", percentage: "", valid_from: now(), valid_until: "" });
  const notice = (text, ok = true) => {
    setSuccess(ok);
    setMessage(text);
  };
  const closeForm = () => {
    setFormType(null);
    setEditingRule(null);
  };
  const load = async (search = query) => {
    try {
      const [customerData, ruleData, activationData, rewardData] = await Promise.all([
        request(`/customers/customers/?search=${encodeURIComponent(search)}`),
        request("/loyalty/earning-rules/?is_active=True"),
        request("/loyalty/earning-activations/"),
        request("/loyalty/reward-definitions/?is_active=True"),
      ]);
      const people = list(customerData);
      setCustomers(people);
      setRules(list(ruleData));
      setActivations(list(activationData));
      setRewards(list(rewardData));
      const balances = await Promise.all(
        people.map(async (person) => [
          person.id,
          (await request(`/loyalty/point-movements/balance/?customer=${person.id}`)).points,
        ]),
      );
      setPoints(Object.fromEntries(balances));
    } catch (error) {
      notice(error.message, false);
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
  const openRule = (item = null) => {
    setEditingRule(item);
    setRule(
      item
        ? {
            name: item.name,
            spend_block_amount: item.spend_block_amount,
            points_per_block: item.points_per_block,
            valid_from: now(),
            valid_until: "",
          }
        : blankRule(),
    );
    setFormType("rule");
  };
  async function saveRule(event) {
    event.preventDefault();
    try {
      if (editingRule) {
        await request(`/loyalty/earning-rules/${editingRule.id}/`, {
          method: "PATCH",
          body: JSON.stringify({
            name: rule.name,
            spend_block_amount: rule.spend_block_amount,
            points_per_block: Number(rule.points_per_block),
          }),
        });
        notice("Raccolta punti modificata correttamente.");
      } else {
        const created = await request("/loyalty/earning-rules/", {
          method: "POST",
          body: JSON.stringify({
            code: newCode("RACCOLTA"),
            name: rule.name,
            spend_block_amount: rule.spend_block_amount,
            points_per_block: Number(rule.points_per_block),
            is_active: true,
          }),
        });
        await request("/loyalty/earning-activations/activate/", {
          method: "POST",
          body: JSON.stringify({
            rule: created.id,
            valid_from: new Date(rule.valid_from).toISOString(),
            valid_until: rule.valid_until ? new Date(rule.valid_until).toISOString() : null,
          }),
        });
        notice("Raccolta punti creata e attivata.");
      }
      closeForm();
      await load("");
    } catch (error) {
      notice(error.message, false);
    }
  }
  async function removeRule(item) {
    try {
      await request(`/loyalty/earning-rules/${item.id}/`, { method: "DELETE" });
      notice("Raccolta punti disattivata.");
      await load("");
    } catch (error) {
      notice(error.message, false);
    }
  }
  async function saveReward(event) {
    event.preventDefault();
    try {
      const fixed = reward.reward_type === "FIXED_AMOUNT_DISCOUNT";
      await request("/loyalty/reward-definitions/", {
        method: "POST",
        body: JSON.stringify({
          code: newCode("PREMIO"),
          name: reward.name,
          reward_type: reward.reward_type,
          points_cost: Number(reward.points_cost),
          fixed_amount: fixed ? reward.fixed_amount : null,
          percentage: fixed ? null : reward.percentage,
          minimum_purchase_amount: "0",
          validity_days: Number(reward.validity_days),
          is_active: true,
        }),
      });
      closeForm();
      notice("Premio fedeltà creato correttamente.");
      await load("");
    } catch (error) {
      notice(error.message, false);
    }
  }
  async function sendReward(event) {
    event.preventDefault();
    try {
      await request("/loyalty/issued-rewards/issue/", { method: "POST", body: JSON.stringify(issue) });
      closeForm();
      notice("Premio personale emesso correttamente.");
      await load("");
    } catch (error) {
      notice(error.message, false);
    }
  }
  async function savePromo(event) {
    event.preventDefault();
    try {
      if (!promo.valid_until) throw new Error("Per la promo automatica devi impostare una data di fine.");
      const discountRule = await request("/promotions/rules/", {
        method: "POST",
        body: JSON.stringify({
          code: newCode("PROMO-R"),
          name: promo.name,
          rule_type: "PERCENTAGE",
          required_quantity: 1,
          discounted_quantity: 1,
          discount_percentage: promo.percentage,
          repeatable: false,
          grouping_mode: "ANY_ELIGIBLE",
          target_selection: "ALL",
          is_active: true,
        }),
      });
      const campaign = await request("/promotions/campaigns/", {
        method: "POST",
        body: JSON.stringify({
          code: newCode("PROMO"),
          name: promo.name,
          campaign_type: "PROMOTION",
          is_active: true,
        }),
      });
      await request("/promotions/offers/", {
        method: "POST",
        body: JSON.stringify({
          campaign: campaign.id,
          rule: discountRule.id,
          code: newCode("OFFERTA"),
          name: promo.name,
          is_active: true,
          sort_order: 0,
        }),
      });
      await request(`/promotions/campaigns/${campaign.id}/activate/`, {
        method: "POST",
        body: JSON.stringify({
          valid_from: new Date(promo.valid_from).toISOString(),
          valid_until: new Date(promo.valid_until).toISOString(),
        }),
      });
      closeForm();
      notice("Promozione automatica attivata per tutti i clienti.");
    } catch (error) {
      notice(error.message, false);
    }
  }
  return (
    <section className="products-page">
      <div className="page-title-row">
        <div>
          <p className="eyebrow">Clienti</p>
          <h2>Fedeltà</h2>
          <span>Raccolte punti, premi personali e promozioni automatiche.</span>
        </div>
        <div className="page-actions">
          <button className="secondary-action" onClick={() => openRule()}>
            <Star size={17} /> Nuova raccolta
          </button>
          <button className="secondary-action" onClick={() => setFormType("reward")}>
            <Gift size={17} /> Nuovo premio
          </button>
          <button className="secondary-action" onClick={() => setFormType("promo")}>
            <Plus size={17} /> Promo per tutti
          </button>
          <button className="primary-action" onClick={() => setFormType("issue")}>
            <Award size={17} /> Emetti premio
          </button>
        </div>
      </div>
      {formType === "rule" && (
        <form className="loyalty-form" onSubmit={saveRule}>
          <label>
            Nome raccolta
            <input
              name="name"
              required
              value={rule.name}
              onChange={(event) => setRule({ ...rule, name: event.target.value })}
            />
          </label>
          <label>
            Spesa ogni €
            <input
              name="spend_block_amount"
              required
              type="number"
              min="0.01"
              step="0.01"
              value={rule.spend_block_amount}
              onChange={(event) => setRule({ ...rule, spend_block_amount: event.target.value })}
            />
          </label>
          <label>
            Punti assegnati
            <input
              name="points_per_block"
              required
              type="number"
              min="1"
              value={rule.points_per_block}
              onChange={(event) => setRule({ ...rule, points_per_block: event.target.value })}
            />
          </label>
          {!editingRule && (
            <>
              <label>
                Inizio
                <input
                  name="valid_from"
                  required
                  type="datetime-local"
                  value={rule.valid_from}
                  onChange={(event) => setRule({ ...rule, valid_from: event.target.value })}
                />
              </label>
              <label>
                Fine facoltativa
                <input
                  name="valid_until"
                  type="datetime-local"
                  value={rule.valid_until}
                  onChange={(event) => setRule({ ...rule, valid_until: event.target.value })}
                />
              </label>
            </>
          )}
          <button type="button" className="secondary-action" onClick={closeForm}>
            Annulla
          </button>
          <button className="primary-action">{editingRule ? "Salva modifiche" : "Crea raccolta"}</button>
        </form>
      )}
      {formType === "reward" && (
        <form className="loyalty-form loyalty-reward-form" onSubmit={saveReward}>
          <label>
            Nome premio
            <input
              name="name"
              required
              value={reward.name}
              onChange={(event) => setReward({ ...reward, name: event.target.value })}
            />
          </label>
          <label>
            Tipo
            <select
              name="reward_type"
              value={reward.reward_type}
              onChange={(event) => setReward({ ...reward, reward_type: event.target.value })}
            >
              <option value="FIXED_AMOUNT_DISCOUNT">Sconto in euro</option>
              <option value="PERCENTAGE_DISCOUNT">Sconto percentuale</option>
            </select>
          </label>
          <label>
            Costo punti
            <input
              name="points_cost"
              required
              type="number"
              min="1"
              value={reward.points_cost}
              onChange={(event) => setReward({ ...reward, points_cost: event.target.value })}
            />
          </label>
          {reward.reward_type === "FIXED_AMOUNT_DISCOUNT" ? (
            <label>
              Valore €
              <input
                name="fixed_amount"
                required
                type="number"
                min="0.01"
                step="0.01"
                value={reward.fixed_amount}
                onChange={(event) => setReward({ ...reward, fixed_amount: event.target.value })}
              />
            </label>
          ) : (
            <label>
              Percentuale
              <input
                name="percentage"
                required
                type="number"
                min="0.01"
                max="100"
                step="0.01"
                value={reward.percentage}
                onChange={(event) => setReward({ ...reward, percentage: event.target.value })}
              />
            </label>
          )}
          <label>
            Scadenza giorni
            <input
              name="validity_days"
              required
              type="number"
              min="1"
              value={reward.validity_days}
              onChange={(event) => setReward({ ...reward, validity_days: event.target.value })}
            />
          </label>
          <button type="button" className="secondary-action" onClick={closeForm}>
            Annulla
          </button>
          <button className="primary-action">Crea premio</button>
        </form>
      )}
      {formType === "issue" && (
        <form className="loyalty-form" onSubmit={sendReward}>
          <label>
            Cliente selezionato
            <select
              name="customer"
              required
              value={issue.customer}
              onChange={(event) => setIssue({ ...issue, customer: event.target.value })}
            >
              <option value="">Seleziona cliente</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.full_name} · {points[customer.id] || 0} punti
                </option>
              ))}
            </select>
          </label>
          <label>
            Premio personale
            <select
              name="definition"
              required
              value={issue.definition}
              onChange={(event) => setIssue({ ...issue, definition: event.target.value })}
            >
              <option value="">Seleziona premio</option>
              {rewards.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.points_cost} punti
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="secondary-action" onClick={closeForm}>
            Annulla
          </button>
          <button className="primary-action">Emetti al cliente</button>
        </form>
      )}
      {formType === "promo" && (
        <form className="loyalty-form" onSubmit={savePromo}>
          <label>
            Nome promozione
            <input
              name="name"
              required
              value={promo.name}
              onChange={(event) => setPromo({ ...promo, name: event.target.value })}
            />
          </label>
          <label>
            Sconto percentuale
            <input
              name="percentage"
              required
              type="number"
              min="0.01"
              max="100"
              step="0.01"
              value={promo.percentage}
              onChange={(event) => setPromo({ ...promo, percentage: event.target.value })}
            />
          </label>
          <label>
            Inizio
            <input
              name="valid_from"
              required
              type="datetime-local"
              value={promo.valid_from}
              onChange={(event) => setPromo({ ...promo, valid_from: event.target.value })}
            />
          </label>
          <label>
            Fine
            <input
              name="valid_until"
              required
              type="datetime-local"
              value={promo.valid_until}
              onChange={(event) => setPromo({ ...promo, valid_until: event.target.value })}
            />
          </label>
          <button type="button" className="secondary-action" onClick={closeForm}>
            Annulla
          </button>
          <button className="primary-action">Attiva per tutti</button>
        </form>
      )}
      {message && <p className={success ? "operation-success" : "catalog-error"}>{message}</p>}
      <section className="loyalty-summary">
        <article>
          <Star size={20} />
          <div>
            <span>Raccolte attive</span>
            <strong>{rules.length}</strong>
          </div>
        </article>
        <article>
          <Gift size={20} />
          <div>
            <span>Premi disponibili</span>
            <strong>{rewards.length}</strong>
          </div>
        </article>
      </section>
      <article className="products-list">
        <div className="loyalty-heading">
          <span>Raccolta punti</span>
          <span>Periodo</span>
          <span>Azioni</span>
        </div>
        {!rules.length ? (
          <div className="empty-product-state">
            <Star size={28} />
            <strong>Nessuna raccolta attiva</strong>
            <span>Crea una raccolta punti per iniziare.</span>
          </div>
        ) : (
          rules.map((item) => {
            const activation = activations.find((entry) => entry.rule === item.id);
            return (
              <div className="loyalty-row" key={item.id}>
                <div>
                  <strong>{item.name}</strong>
                  <span>
                    {item.points_per_block} punti ogni {item.spend_block_amount} €
                  </span>
                </div>
                <span>
                  {activation
                    ? `${new Intl.DateTimeFormat("it-IT").format(new Date(activation.valid_from))}${activation.valid_until ? ` - ${new Intl.DateTimeFormat("it-IT").format(new Date(activation.valid_until))}` : " · Senza scadenza"}`
                    : "Non ancora attivata"}
                </span>
                <div className="customer-actions">
                  <button title="Modifica raccolta" onClick={() => openRule(item)}>
                    <Pencil size={16} />
                  </button>
                  <button title="Elimina raccolta" onClick={() => removeRule(item)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </article>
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
          placeholder="Cerca cliente per nome, cognome o codice"
        />
        <button>Ricerca</button>
      </form>
      <article className="products-list">
        <div className="loyalty-heading">
          <span>Cliente</span>
          <span>Saldo punti</span>
          <span>Contatti</span>
        </div>
        {!customers.length ? (
          <div className="empty-product-state">
            <UsersRound size={28} />
            <strong>Nessun cliente trovato</strong>
            <span>Registra prima un cliente per attivare la raccolta punti.</span>
          </div>
        ) : (
          customers.map((customer) => (
            <div className="loyalty-row" key={customer.id}>
              <div>
                <strong>{customer.full_name}</strong>
                <span>{customer.customer_code}</span>
              </div>
              <b>{points[customer.id] ?? 0} punti</b>
              <span>{customer.phone || customer.email || "Nessun contatto"}</span>
            </div>
          ))
        )}
      </article>
    </section>
  );
}
