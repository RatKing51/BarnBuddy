const slots = ["Morning", "Afternoon", "Evening", "Night", "Anytime"];

function requireValue(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function clean(value, max) {
  requireValue(value == null || typeof value === "string" && value.trim().length <= max, "Check the length of your entry.");
  return value?.trim() || "";
}

function date(value) {
  requireValue(typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value && value >= "1900-01-01",
  "Choose a valid date.");
  return value;
}

function number(value, min = 0, max = 99999999.99, integer = false) {
  const n = Number(value);
  requireValue(["number", "string"].includes(typeof value) && /^\d+(\.\d{1,2})?$/.test(String(value)) &&
    n >= min && n <= max && (!integer || Number.isInteger(n)), "Check amounts, counts and prices. Use up to two decimal places.");
  return n;
}

function id(value) {
  return number(value, 1, 2147483647, true);
}

function normalizeRoutine(kind, input, animals) {
  const feed = kind === "feed";
  const { scope, times } = input;
  const title = clean(input.title, 120);
  requireValue(title, feed ? "Enter a feed name." : "Name your chore.");
  requireValue(Array.isArray(times) && times.length > 0 && times.length <= 5 &&
    times.every(t => slots.includes(t)) && (!times.includes("Anytime") || times.length === 1 && !feed), "Choose the time of day.");
  requireValue(["herd", "selected", feed ? "count" : "barn"].includes(scope), "Select who this is for.");
  const animalIds = scope === "selected" && Array.isArray(input.animalIds) ? [...new Set(input.animalIds.map(id))] : [];
  const active = new Set(animals.map(a => a.id));
  if (scope === "selected") requireValue(animalIds.length && animalIds.every(key => active.has(key)), "Choose active animals from this herd.");
  const details = { title, scope, animalIds, times: slots.filter(t => times.includes(t)), notes: clean(input.notes, 1500) };
  if (!feed) {
    const { repeat } = input;
    requireValue(["daily", "weekly", "once"].includes(repeat), "Choose how often to repeat.");
    if (repeat === "weekly") {
      requireValue(Array.isArray(input.days) && input.days.length > 0 && input.days.length <= 7, "Select at least one day.");
      details.days = [...new Set(input.days.map(d => number(d, 0, 6, true)))].sort();
    }
    if (repeat === "once") details.on = date(input.on);
    return { ...details, repeat, amount: clean(input.amount, 100) };
  }
  requireValue(["lb", "kg"].includes(input.unit), "Choose lb or kg.");
  const overrides = {};
  if (scope === "selected") {
    for (const key of animalIds) {
      if (input.overrides?.[key] != null && input.overrides[key] !== "") overrides[key] = number(input.overrides[key], 0.01, 99999);
    }
  }
  const plan = {
    ...details, repeat: "daily", unit: input.unit, overrides,
    amount: number(input.amount, 0.01, 99999),
    count: scope === "count" ? number(input.count, 1, 100000, true) : null,
    bag: input.bag == null || input.bag === "" ? null : number(input.bag, 0.01, 999999),
    price: input.price == null || input.price === "" ? null : number(input.price, 0, 999999),
    days: input.until ? null : number(input.days, 1, 3650, true),
    until: input.until ? date(input.until) : null,
    linked: input.linked === true,
  };
  const { perMeal } = portion(plan, animals);
  requireValue(perMeal > 0 && perMeal <= 99999999.99, "Check the number of animals and amount per feeding.");
  return plan;
}

function portion(details, animals) {
  const { scope, animalIds, amount, count, overrides } = details;
  const selected = new Set(animalIds);
  const group = scope === "count" || scope === "barn" ? [] :
    animals.filter(a => scope === "herd" || selected.has(a.id));
  const head = scope === "count" ? count : group.length;
  // Inventory is measured to hundredths. Sum in whole hundredths to avoid float drift.
  const perMeal = typeof amount === "number" ? (scope === "count" ? head * Math.round(amount * 100) :
    group.reduce((sum, a) => sum + Math.round((overrides[a.id] ?? amount) * 100), 0)) / 100 : 0;
  return { head, perMeal, group };
}

function occurs(details, day) {
  if (details.repeat === "once") return details.on === day;
  if (details.repeat === "weekly") return details.days.includes(new Date(day).getUTCDay());
  return true;
}

function describe(row, animals) {
  const d = row.details;
  const { head, perMeal, group } = portion(d, animals);
  const feed = row.kind === "feed";
  const people = group.map(a => [a.name, a.tag_id].filter(Boolean).join(" · ") || "Animal #" + a.id);
  const target = d.scope === "selected" ? people.map((label, i) => feed ?
    label + " (" + (d.overrides[group[i].id] ?? d.amount) + " " + d.unit + ")" : label).join(", ") :
    d.scope === "barn" ? "Barn" : (d.scope === "herd" ? "Whole herd" : "Group") +
      (feed ? " · " + head + (head === 1 ? " animal" : " animals") + " · " + d.amount + " " + d.unit + " each" : "");
  return {
    ...row, head, perMeal, target,
    title: feed ? "Feed " + d.title : d.title,
    amount: feed ? perMeal + " " + d.unit + " total" : d.amount,
    paused: (feed || d.scope === "selected") && !head,
    missing: d.scope === "selected" ? d.animalIds.length - head : 0,
  };
}

module.exports = { slots, requireValue, clean, date, number, id, normalizeRoutine, occurs, describe, portion };
