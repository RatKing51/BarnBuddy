const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const withTransaction = require("../utils/withTransaction");
const { sendRouteError } = require("../utils/routeErrors");
const { checkRecordVersion } = require("../utils/recordVersion");
const { slots, requireValue, clean, date, number, id, normalizeRoutine, occurs, describe } = require("../services/barnRoutines");

const router = express.Router();
router.use(authMiddleware);

function today(value) {
  const day = date(value);
  // The browser's local calendar day can differ from the server's UTC day.
  const now = Date.now();
  requireValue(Date.parse(day) <= now + 14 * 3600000 && Date.parse(day) > now - 36 * 3600000, "Refresh to see today's chores.");
  return day;
}

function requirePremium(premium) {
  requireValue(premium, "This feature requires BarnBuddy Premium.", 403);
}

async function activeAnimals(db, user, herd) {
  const { rows } = await db.query(
    `SELECT id,name,tag_id FROM animals WHERE user_id=$1 AND herd_id IS NOT DISTINCT FROM $2
       AND status NOT IN ('archived','deceased') ORDER BY name,id`, [user, herd]);
  return rows;
}

// All routes use the same ownership boundary, including "unassigned".
function action(handler, { paid = false, lock = false } = {}) {
  return async (req, res) => {
    try {
      const premium = Boolean(req.user.subscription?.isPremium);
      if (paid) requirePremium(premium);
      const user = req.user.id;
      const herd = req.params.herd === "unassigned" ? null : id(req.params.herd);
      const body = req.body || {};
      const result = await withTransaction(async db => {
        let name = "Unassigned";
        if (herd) {
          const { rows } = await db.query("SELECT name FROM herds WHERE id=$1 AND user_id=$2", [herd, user]);
          requireValue(rows.length, "Herd not found.", 404);
          name = rows[0].name;
        }
        let row;
        if (lock) {
          const found = await db.query(
            `SELECT * FROM barn_routines WHERE id=$1 AND user_id=$2 AND herd_id IS NOT DISTINCT FROM $3 FOR UPDATE`,
            [id(req.params.id), user, herd]);
          row = found.rows[0];
          requireValue(row, "Routine not found.", 404);
          if (row.kind === "feed") requirePremium(premium);
          checkRecordVersion(row, body.record_version ?? null, "Routine");
        }
        return handler({ db, user, herd, name, premium, body, row, query: req.query });
      });
      res.json(result);
    } catch (error) {
      if (!error.status && error.code !== "STALE_RECORD") console.error("Barn routine error", error.code);
      sendRouteError(res, error, "Unable to save or load barn routines.");
    }
  };
}

async function list(db, user, herd, premium) {
  const { rows } = await db.query(
    `SELECT r.id,r.record_version,r.kind,r.details,r.inventory_id,i.quantity
       FROM barn_routines r LEFT JOIN inventory_records i ON i.id=r.inventory_id AND i.user_id=r.user_id
       WHERE r.user_id=$1 AND r.herd_id IS NOT DISTINCT FROM $2 AND ($3 OR r.kind='chore')
       ORDER BY r.id`, [user, herd, premium]);
  if (!rows.length) return [];
  const animals = await activeAnimals(db, user, herd);
  return rows.map(row => describe(row, animals));
}

router.get("/:herd", action(async ({ db, user, herd, premium, query }) => {
  const day = today(query.day);
  const routines = await list(db, user, herd, premium);
  if (query.overview === "true" && !routines.length) return { day, total: 0, done: 0 };
  const { rows: checks } = await db.query(
    `SELECT c.routine_id,c.slot,c.done,c.deducted,a.duration_minutes
       FROM barn_completions c JOIN barn_routines r ON c.routine_id=r.id
       LEFT JOIN ffa_project_activities a ON a.id=c.activity_id AND a.user_id=r.user_id AND $3
       WHERE r.user_id=$1 AND r.herd_id IS NOT DISTINCT FROM $2 AND ($3 OR r.kind='chore') AND c.work_date=$4`,
    [user, herd, premium, day]);
  if (query.overview === "true") {
    const complete = new Set(checks.filter(c => c.done).map(c => c.routine_id + c.slot));
    const tasks = routines.filter(r => !r.paused && (r.kind === "chore" || r.details.linked) && occurs(r.details, day))
      .flatMap(r => r.details.times.map(slot => r.id + slot));
    return { day, total: tasks.length, done: tasks.filter(task => complete.has(task)).length };
  }
  const inventory = premium ? (await db.query(
    `SELECT id,item_name,unit,quantity FROM inventory_records i
       WHERE user_id=$1 AND herd_id IS NOT DISTINCT FROM $2 AND category='Feed' AND unit IN ('lb','kg')
       AND NOT EXISTS(SELECT FROM barn_routines WHERE inventory_id=i.id) ORDER BY item_name`, [user, herd])).rows : [];
  return { day, checks, inventory, routines: routines.map(r => ({ ...r, due: occurs(r.details, day) })) };
}));

async function saveRoutine({ db, user, herd, premium, body, row }) {
  const kind = row?.kind || body.kind;
  requireValue(["chore", "feed"].includes(kind), "Choose a valid routine.");
  if (kind === "feed") requirePremium(premium);
  const animals = await activeAnimals(db, user, herd);
  const d = normalizeRoutine(kind, body.details || {}, animals);
  let inventory = row?.inventory_id || null;
  if (kind === "feed") {
    const quantity = number(body.quantity);
    const cost = d.price == null ? null : Math.round(d.price / (d.bag || 1) * 100) / 100;
    if (!inventory && body.inventory_id) inventory = id(body.inventory_id);
    if (inventory) {
      const { rows } = await db.query(
        `SELECT * FROM inventory_records WHERE id=$1 AND user_id=$2 AND herd_id IS NOT DISTINCT FROM $3
          AND category='Feed' AND unit=$4 FOR UPDATE`, [inventory, user, herd, d.unit]);
      requireValue(rows.length && Number(rows[0].quantity) === number(body.previousQuantity),
        "Inventory changed. Reload the planner and check your stock.", 409);
      await db.query(
        `UPDATE inventory_records SET quantity=$1,item_name=$2,cost_per_unit=COALESCE($3,cost_per_unit),
          updated_at=NOW() WHERE id=$4`, [quantity, d.title, cost, inventory]);
    } else {
      inventory = (await db.query(
        `INSERT INTO inventory_records (user_id,herd_id,item_name,category,quantity,unit,cost_per_unit)
           VALUES ($1,$2,$3,'Feed',$4,$5,$6) RETURNING id`, [user, herd, d.title, quantity, d.unit, cost ?? 0])).rows[0].id;
    }
  }
  if (row) {
    await db.query("UPDATE barn_routines SET details=$1, record_version=record_version+1 WHERE id=$2", [d, row.id]);
    return { id: row.id };
  }
  return (await db.query(
    `INSERT INTO barn_routines (user_id,herd_id,kind,details,inventory_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [user, herd, kind, d, inventory])).rows[0];
}

router.post("/:herd", action(saveRoutine));
router.put("/:herd/:id", action(saveRoutine, { lock: true }));
router.delete("/:herd/:id", action(async ({ db, row }) => {
  await db.query("DELETE FROM barn_routines WHERE id=$1", [row.id]);
  return { id: row.id };
}, { lock: true }));

router.put("/:herd/:id/check", action(async ({ db, user, herd, row, body }) => {
  const day = today(body.day);
  const { slot, done } = body;
  const task = describe(row, await activeAnimals(db, user, herd));
  const feed = row.kind === "feed";
  requireValue(typeof done === "boolean" && row.details.times.includes(slot) && occurs(row.details, day)
    && !task.paused && (!feed || row.details.linked), "That chore is no longer scheduled. Refresh the list.", 409);
  const args = [row.id, day, slot];
  const { rows: [old] } = await db.query(
    "SELECT done,deducted FROM barn_completions WHERE routine_id=$1 AND work_date=$2 AND slot=$3", args);
  if (Boolean(old?.done) === done) return { done };
  let deducted = 0;
  if (feed) {
    requireValue(!done || task.perMeal === body.perMeal, "The herd changed. Refresh to check the feeding amount.", 409);
    const { rows: [stock] } = await db.query(
      "SELECT quantity FROM inventory_records WHERE id=$1 AND user_id=$2 AND unit=$3 FOR UPDATE",
      [row.inventory_id, user, row.details.unit]);
    requireValue(stock, "Review this feed plan in Inventory.", 409);
    deducted = done ? Math.min(task.perMeal, Number(stock.quantity)) : 0;
    await db.query("UPDATE inventory_records SET quantity=quantity-$1,updated_at=NOW() WHERE id=$2",
      [done ? deducted : -Number(old.deducted), row.inventory_id]);
  }
  await db.query(
    `INSERT INTO barn_completions (routine_id,work_date,slot,done,deducted) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (routine_id,work_date,slot) DO UPDATE SET done=EXCLUDED.done,deducted=EXCLUDED.deducted`,
    [...args, done, deducted]);
  return { done, short: done && feed && deducted < task.perMeal };
}, { lock: true }));

router.post("/:herd/:id/purchase", action(async ({ db, user, herd, row, body }) => {
  requireValue(row.kind === "feed", "Select a feed plan.");
  const d = row.details;
  const amount = number(body.amount, 0.01);
  const cost = number(body.cost);
  const day = today(body.day);
  await db.query(
    `UPDATE inventory_records SET quantity=quantity+$1,updated_at=NOW() WHERE id=$2 AND user_id=$3`,
    [amount, row.inventory_id, user]);
  await db.query(
    `INSERT INTO feed_records (user_id,herd_id,record_date,feed_type,amount,unit,cost)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`, [user, herd, day, d.title, amount, d.unit, cost]);
  await db.query("UPDATE barn_routines SET record_version=record_version+1 WHERE id=$1", [row.id]);
  return { amount };
}, { lock: true, paid: true }));

router.post("/:herd/:id/labor", action(async ({ db, user, row, body }) => {
  const day = today(body.day);
  const { slot } = body;
  const minutes = number(body.minutes, 1, 1440, true);
  const project = id(body.project);
  const { rows: [check] } = await db.query(
    "SELECT * FROM barn_completions WHERE routine_id=$1 AND work_date=$2 AND slot=$3 AND done FOR UPDATE",
    [row.id, day, slot]);
  requireValue(check && !check.activity_id, "Complete the chore first or check for an existing journal entry.", 409);
  const owned = await db.query(
    `SELECT id FROM ffa_projects WHERE user_id=$1 AND id=$2 AND status='active'
       AND start_date <= $3 AND (end_date IS NULL OR end_date >= $3) FOR SHARE`, [user, project, day]);
  requireValue(owned.rowCount, "Choose an active SAE project that covers today.");
  // A journal can be shared with an advisor. Keep the rest of the farm's
  // instructions and any animals outside this project out of the activity.
  const title = clean(body.title, 160) || (row.kind === "feed" ? "Feed " : "") + row.details.title;
  const animal = row.details.animalIds.length === 1 ? (await db.query(
    "SELECT animal_id,animal_name FROM ffa_project_animals WHERE project_id=$1 AND user_id=$2 AND animal_id=$3",
    [project, user, row.details.animalIds[0]])).rows[0] : null;
  const entry = await db.query(
    `INSERT INTO ffa_project_activities (user_id,project_id,animal_id,animal_name,activity_date,category,title,description,duration_minutes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [user, project, animal?.animal_id || null, animal?.animal_name || "", day,
      row.kind === "feed" ? "Feeding and nutrition" : "Other", title,
      slot === "Anytime" ? "Barn chore" : slot + " chore", minutes]);
  await db.query(
    "UPDATE barn_completions SET activity_id=$1 WHERE routine_id=$2 AND work_date=$3 AND slot=$4",
    [entry.rows[0].id, row.id, day, slot]);
  return { minutes };
}, { lock: true, paid: true }));

router.post("/:herd/sheet", action(async ({ db, user, herd, premium, name, body }) => {
  const vacation = body.mode === "vacation";
  if (vacation) requirePremium(premium);
  const first = date(body.first);
  const last = vacation ? date(body.last) : first;
  const length = body.mode === "week" ? 7 : 1 + (Date.parse(last) - Date.parse(first)) / 86400000;
  requireValue(length >= 1 && length <= 90, "Choose a range of 1–90 days.");
  const herds = vacation && body.all ? [
    ...(await db.query("SELECT id,name FROM herds WHERE user_id=$1 ORDER BY name", [user])).rows,
    { id: null, name: "Unassigned" },
  ] : [{ id: herd, name }];
  const tasks = [];
  for (const group of herds) {
    const routines = await list(db, user, group.id, premium);
    for (const r of routines) {
      if (r.paused || r.kind === "feed" && !r.details.linked) continue;
      for (const slot of r.details.times) {
        tasks.push({ slot, herd: group.name, title: r.title, target: r.target, amount: r.amount,
          notes: r.details.notes, schedule: r.details });
      }
    }
  }
  const days = Array.from({ length }, (_, i) => new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10));
  const rows = tasks.sort((a, b) => slots.indexOf(a.slot) - slots.indexOf(b.slot))
    .map(({ schedule, ...task }) => ({ ...task, due: days.map(day => occurs(schedule, day)) }))
    .filter(task => task.due.some(Boolean));
  return {
    days, rows, name: herds.length > 1 ? "All herds" : name,
    sitter: vacation ? { contact: clean(body.contact, 300), notes: clean(body.notes, 3000) } : null,
  };
}));

module.exports = router;
