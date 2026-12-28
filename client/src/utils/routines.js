export const periods = ["Morning", "Afternoon", "Evening", "Night", "Anytime"];
export const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const quantity = n => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
export const money = n => n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
export const formatDate = day => new Date(day + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const addDays = (day, days) => new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
export const toggle = (values, key) => values.includes(key) ? values.filter(v => v !== key) : [...values, key];

export function todaysTasks(data) {
  return periods.flatMap(slot => data.routines
    .filter(r => r.due && !r.paused && (r.kind === "chore" || r.details.linked) && r.details.times.includes(slot))
    .map(r => ({ ...r, slot, check: data.checks.find(c => c.routine_id === r.id && c.slot === slot) })));
}

// Use hundredths through the bag rounding step. A full bag must never become two
// because of a small floating point error. Today's checked meals already left stock.
export function forecast(d, stock, day, completed = 0) {
  const amounts = d.scope === "selected" ? d.animalIds.map(id => Number(d.overrides[id] || d.amount)) : [];
  const count = d.scope === "selected" ? amounts.length : Number(d.count);
  const meal = amounts.length ? amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0) :
    Math.round(Number(d.amount) * 100) * count;
  const daily = meal * d.times.length;
  const days = d.until ? Math.round((Date.parse(d.until) - Date.parse(day)) / 86400000) + 1 : Number(d.days);
  const bag = d.bag == null || d.bag === "" ? null : Math.round(d.bag * 100);
  const onHand = Math.round(stock * 100);
  if (!(daily > 0 && days > 0 && count > 0 && onHand >= 0 && (bag == null || bag > 0))) return null;
  const needed = daily * days - meal * completed;
  const shortage = Math.max(0, needed - onHand);
  const bags = bag ? Math.ceil(shortage / bag) : null;
  const purchase = bag ? bags * bag : shortage;
  const price = d.price === "" || d.price == null ? null : Number(d.price);
  const fullDays = Math.floor((onHand + meal * completed) / daily);
  return {
    count, days, meal: meal / 100, daily: daily / 100, needed: needed / 100,
    shortage: shortage / 100, bags, purchase: purchase / 100, leftover: (onHand + purchase - needed) / 100,
    cost: price == null ? null : purchase * price / (bag || 100),
    dailyCost: price == null ? null : daily * price / (bag || 100),
    perHead: price == null ? null : daily * price / (bag || 100) / count,
    fullDays, restock: fullDays > 36500 ? null : addDays(day, fullDays),
    covered: needed ? Math.min(1, onHand / needed) : 1,
  };
}
