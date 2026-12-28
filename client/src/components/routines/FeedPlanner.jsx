import { useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { addDays, forecast, formatDate, money, quantity } from "../../utils/routines";
import { Amount, Audience, Field, Modal, Times } from "./Controls";
import { MobileIcon } from "../MobileDashboard";

function calculate(d, stock, row, { day, animals, data }) {
  const details = { ...d, count: d.scope === "herd" ? animals.length : d.count,
    animalIds: d.animalIds.filter(id => animals.some(a => a.id === id)) };
  const checked = data.checks.filter(c => c.routine_id === row?.id && c.done && d.times.includes(c.slot)).length;
  return forecast(details, stock, day, checked);
}

function Summary({ d, stock, totals, animals }) {
  if (!totals) return <aside className="bb-record-panel rt-summary">
    <h3>Shopping estimate</h3>
    <p className="rt-muted">Choose animals, an amount per feeding and a planning period to see your totals.</p>
  </aside>;
  const t = totals;
  const weight = n => quantity(n) + " " + d.unit;
  const perAnimal = d.scope === "selected" && Object.keys(d.overrides).length > 0;
  return <aside className="bb-record-panel rt-summary">
    <h3>Shopping estimate</h3>
    <div aria-live="polite" className="rt-total">
      <strong>{!t.purchase ? "Covered" : t.bags ? quantity(t.bags) + (t.bags === 1 ? " bag" : " bags") : weight(t.purchase)}</strong>
      {t.cost != null && <strong>{money(t.cost)}</strong>}
    </div>
    <p>{!t.purchase ? "Enough on hand" : t.bags ? weight(t.purchase) + " to buy" : "Bulk feed to buy"} for {t.days} {t.days === 1 ? "day" : "days"}</p>
    <progress aria-label="Feed already on hand" max={1} value={t.covered} />
    <dl>
      <div><dt>Feed needed</dt><dd>{weight(t.needed)}</dd></div>
      <div><dt>On hand</dt><dd>{weight(stock)}</dd></div>
      <div><dt>Shortfall</dt><dd>{weight(t.shortage)}</dd></div>
      <div><dt>Left after this period</dt><dd>{weight(t.leftover)}</dd></div>
    </dl>
    <h3>Daily breakdown</h3>
    <dl>
      <div><dt>Per feeding · {t.count} {t.count === 1 ? "animal" : "animals"}</dt><dd>{weight(t.meal)}</dd></div>
      <div><dt>Per day · {d.times.length}×</dt><dd>{weight(t.daily)}</dd></div>
      {t.dailyCost != null && <>
        <div><dt>Daily cost</dt><dd>{money(t.dailyCost)}</dd></div>
        <div><dt>{perAnimal ? "Average per animal" : "Per animal"} / day</dt><dd>{money(t.perHead)}</dd></div>
        {perAnimal && animals.filter(a => d.animalIds.includes(a.id)).map(a =>
          <div key={a.id}><dt>{a.name || a.tag_id || "Animal #" + a.id} / day</dt>
            <dd>{money(Number(d.overrides[a.id] || d.amount) * d.times.length * d.price / (d.bag || 1))}</dd></div>)}
      </>}
    </dl>
    <p className="rt-muted">{t.restock ? "With current stock, restock by " + formatDate(t.restock) + "." : "More than 100 years of feed on hand. Check your amounts."}</p>
  </aside>;
}

function PlanEditor({ row, close, ...props }) {
  const { animals, save, data, busy, day } = props;
  const [d, set] = useState(() => row ? {
    ...row.details, animalIds: row.details.animalIds.filter(id => animals.some(a => a.id === id)),
  } : {
    title: "", notes: "", animalIds: [], scope: animals.length ? "herd" : "count", count: "",
    amount: "", unit: "lb", overrides: {}, bag: "", price: "", linked: true,
    times: ["Morning", "Evening"], days: 14, until: "",
  });
  const [byDate, chooseDate] = useState(Boolean(d.until));
  const [stock, setStock] = useState(row?.quantity ?? "0");
  const [item, select] = useState(null);
  const update = change => set({ ...d, ...change });
  const totals = calculate(d, stock, row, props);
  async function submit(e) {
    e.preventDefault();
    if (await save(row ? "put" : "post", row ? "/" + row.id : "", {
      kind: "feed", details: d, quantity: stock, inventory_id: item?.id,
      previousQuantity: row?.quantity ?? item?.quantity, record_version: row?.record_version,
    }, d.linked ? "Feed plan saved and linked to Chores." : "Feed plan saved.")) close?.();
  }
  async function remove() {
    if (window.confirm("Delete this plan and its scheduled chores? Your stock, purchases and SAE entries will stay.") &&
      await save("delete", "/" + row.id, { record_version: row.record_version }, "Feed plan deleted.")) close();
  }
  return <form className="rt-plan" onSubmit={submit} data-account-draft="true">
    <div className="bb-record-panel rt-stack rt-form">
      <div className="rt-bar"><h2>{row ? "Edit feed plan" : "New feed plan"}</h2>
        {close && <button type="button" className="bb-text-link" onClick={close}>Cancel</button>}
      </div>
      {!row && data.inventory.length > 0 && <Field as="select" label="Inventory" value={item?.id || ""} onChange={value => {
        const selected = data.inventory.find(i => String(i.id) === value);
        select(selected);
        setStock(selected?.quantity ?? "0");
        update({ title: selected?.item_name || "", unit: selected?.unit || "lb" });
      }}>
        <option value="">Create a new feed item</option>
        {data.inventory.map(i => <option key={i.id} value={i.id}>{i.item_name} · {quantity(i.quantity)} {i.unit}</option>)}
      </Field>}
      <div className="rt-pair">
        <Field label="Feed name" required placeholder="e.g. Grower pellets" maxLength={120} value={d.title} onChange={title => update({ title })} />
        <Field as="select" label="Weight unit" disabled={Boolean(row || item)} value={d.unit} onChange={unit => update({ unit })}>
          <option value="lb">Pounds (lb)</option><option value="kg">Kilograms (kg)</option>
        </Field>
      </div>
      <Audience animals={animals} details={d} update={update} feed />
      <Times details={d} update={update} feed />
      <div className="rt-pair">
        <Amount label={"Bag weight (" + d.unit + ", optional)"} value={d.bag} max="999999" required={false}
          placeholder="Leave blank for bulk" onChange={bag => update({ bag, price: Boolean(d.bag) === Boolean(bag) ? d.price : "" })} />
        <Amount label={"Price per " + (d.bag ? "bag" : d.unit) + " ($, optional)"} required={false} value={d.price} min="0" max="999999" onChange={price => update({ price })} />
        <Amount label={"On hand (" + d.unit + ")"} min="0" value={stock} onChange={setStock} />
        <Field as="select" label="Plan purchases by" value={byDate ? "date" : "days"} onChange={key => {
          chooseDate(key === "date");
          update(key === "date" ? { until: addDays(day, Math.max(0, Math.min(3649, Math.floor(Number(d.days) || 14) - 1))) } : { days: d.days || 14, until: "" });
        }}>
          <option value="days">Number of days</option><option value="date">End date or fair day</option>
        </Field>
        {byDate ? <Field label="Through (inclusive)" required type="date" min={day} max={addDays(day, 3649)} value={d.until} onChange={until => update({ until })} /> :
          <Amount label="Days including today" min="1" step="1" max="3650" value={d.days} onChange={days => update({ days })} />}
      </div>
      <p className="rt-muted">Saving updates Inventory. The shopping period starts today and excludes feedings already checked off.</p>
      <label className="rt-check">
        <input type="checkbox" checked={d.linked} onChange={e => update({ linked: e.target.checked })} />
        <span><strong>Add feedings to Chores</strong>
          <span className="rt-muted">Repeat daily until you turn this off. Checking off a feeding subtracts it from stock.</span></span>
      </label>
      {d.linked && <Field as="textarea" rows={2} label="Feeding instructions (optional)" maxLength={1500} value={d.notes} onChange={notes => update({ notes })} />}
    </div>
    <div className="rt-stack rt-result">
      <Summary d={d} stock={stock} totals={totals} animals={animals} />
      <button className="bb-action bb-action-primary" disabled={busy || !totals || !d.title.trim()}>Save feed plan</button>
      {row && <button type="button" className="bb-text-link rt-danger" disabled={busy} onClick={remove}>Delete plan</button>}
    </div>
  </form>;
}

function Purchase({ row, close, busy, save, saveError }) {
  const d = row.details;
  const [amount, set] = useState(d.bag ?? "");
  const [cost, price] = useState(d.bag ? d.price ?? "" : "");
  async function submit(e) {
    e.preventDefault();
    if (await save("post", "/" + row.id + "/purchase", { record_version: row.record_version, amount, cost },
      "Purchase added to Feed records and Inventory.")) close();
  }
  return <Modal title={"Restock " + d.title} close={close}>
    <form className="rt-stack" onSubmit={submit}>
      <p>Record today’s purchase and increase stock. For a purchase you already logged, adjust the quantity in Inventory instead.</p>
      <Amount label={"Total weight purchased (" + d.unit + ")"} value={amount} onChange={value => {
        set(value);
        if (d.price != null) price((Number(value) * d.price / (d.bag || 1)).toFixed(2));
      }} />
      <Amount label="Total paid ($)" min="0" value={cost} onChange={price} />
      <p className="rt-muted">New balance · {quantity(Number(row.quantity) + Number(amount))} {d.unit}</p>
      {saveError && <p role="alert" className="rt-warning">{saveError}</p>}
      <button className="bb-action bb-action-primary" disabled={busy}>Record purchase</button>
    </form>
  </Modal>;
}

function ShoppingList({ plans, context, close }) {
  const lines = plans.map(row => ({ d: row.details, t: calculate(row.details, row.quantity, row, context) }));
  const known = lines.every(({ t }) => t && (t.cost != null || !t.purchase));
  const total = lines.reduce((sum, { t }) => sum + (t?.cost || 0), 0);
  const sheet = <div className="rt-paper">
    <header><strong>BarnBuddy.</strong> {context.herd.name}</header>
    <h2>Feed shopping list</h2>
    <p>{formatDate(context.day)}</p>
    {lines.map(({ d, t }, i) => <section className="rt-shopping-line" key={i}>
      <span className="rt-box" />
      <div><strong>{d.title}</strong>
        <p>{!t ? "Review plan before buying" : !t.purchase ? "Enough on hand" :
          t.bags ? quantity(t.bags) + " × " + quantity(d.bag) + " " + d.unit + " bags" : quantity(t.purchase) + " " + d.unit + " bulk"}</p>
        {t && <p>Through {formatDate(addDays(context.day, t.days - 1))}</p>}
      </div>
      {t?.purchase > 0 && <strong>{money(t.cost)}</strong>}
    </section>)}
    <p><strong>{known ? "Estimated total" : "Subtotal for priced items"} · {money(total)}</strong></p>
  </div>;
  return <Modal title="Shopping list" close={close}>
    <button className="bb-action bb-action-primary" onClick={() => window.print()}>Print shopping list</button>
    <div className="rt-paper-preview">{sheet}</div>
    {createPortal(<div className="rt-print">{sheet}</div>, document.body)}
  </Modal>;
}

export default function FeedPlanner(props) {
  const { data, viewPath, animals, reminders } = props;
  const plans = data.routines.filter(r => r.kind === "feed");
  const [editing, edit] = useState(null);
  const [purchase, buy] = useState(null);
  const [shopping, showShopping] = useState(false);
  if (!plans.length || editing) return <PlanEditor row={editing?.id ? editing : null} {...props} close={plans.length ? () => edit(null) : null} />;
  return <>
    <div className="rt-bar">
      <h2>Feed plans</h2>
      <div className="rt-actions">
        <Link className="bb-action" to={viewPath("chores")}>View chores</Link>
        <button className="bb-action" onClick={() => showShopping(true)}>Shopping list</button>
        <button className="bb-action bb-action-primary" onClick={() => edit({})}><MobileIcon name="add" />New plan</button>
      </div>
    </div>
    {plans.map(r => {
      const d = r.details;
      const totals = calculate(d, r.quantity, r, props);
      return <section className="bb-record-panel rt-saved" key={r.id}>
        <div className="rt-stack">
          <div><h2>{d.title}</h2><p className="rt-muted">{r.target}</p></div>
          <div>
            <h3>{quantity(r.quantity)} {d.unit} on hand</h3>
            <p className="rt-muted">{r.amount} per feeding · {d.times.join(", ")}</p>
            <p>{d.linked ? "Linked to daily chores" : "Manual inventory updates"}</p>
          </div>
          {r.missing > 0 && <p className="rt-warning">Some selected animals are no longer in this herd. Review your plan.</p>}
          {totals?.fullDays <= 2 && <p className="rt-warning">Low stock · {totals.fullDays === 0 ? "More feed needed today" : "Two days or less remaining"}</p>}
          <div className="rt-actions">
            <button className="bb-action bb-action-primary" onClick={() => buy(r)}>Restock</button>
            <button className="bb-action" onClick={() => edit(r)}>Edit plan</button>
          </div>
        </div>
        {totals ? <Summary d={d} stock={r.quantity} totals={totals} animals={animals} /> :
          <p className="rt-warning">{r.paused ? "No active animals. Feedings paused." : "Choose a new end date for your shopping estimate. Daily chores continue."}</p>}
      </section>;
    })}
    <p className="rt-muted">{reminders ? "Estimated restock dates are included in your automatic reminders." :
      <>For low stock reminders, turn on automatic reminders in <Link to="/settings/account" className="bb-text-link">Settings</Link>.</>}</p>
    {purchase && <Purchase row={purchase} close={() => { buy(null); props.clearError(); }} {...props} />}
    {shopping && <ShoppingList plans={plans} context={props} close={() => showShopping(false)} />}
  </>;
}
