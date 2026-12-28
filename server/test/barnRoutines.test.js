const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { normalizeRoutine, describe, occurs } = require("../services/barnRoutines");

const animals = [{ id: 1, name: "Clover" }, { id: 2, name: "Daisy" }];
const feed = {
  title: "Pellets", amount: 2, bag: 50, unit: "lb", price: 18,
  days: 14, times: ["Morning", "Evening"], linked: true, scope: "count", count: 4,
};

test("routines repeat on calendar days and reject invalid schedules and animals", () => {
  const chore = { scope: "barn", title: "Water", times: ["Anytime"], repeat: "weekly", days: [0, 2] };
  const weekly = normalizeRoutine("chore", chore, []);
  assert.equal(occurs(weekly, "2026-12-27"), true);
  assert.equal(occurs(weekly, "2026-12-28"), false);
  const once = normalizeRoutine("chore", { ...chore, repeat: "once", on: "2028-02-29" }, []);
  assert.equal(occurs(once, "2028-02-29"), true);
  assert.equal(occurs(once, "2028-03-01"), false);
  for (const invalid of [{ times: [] }, { days: [8] }, { repeat: "once", on: "2027-02-29" },
    { scope: "selected", animalIds: [3] }, { times: ["Anytime", "Morning"] }]) {
    assert.throws(() => normalizeRoutine("chore", { ...chore, ...invalid }, animals), { status: 400 });
  }
  for (const invalid of [{ count: 0 }, { times: ["Anytime"] }, { amount: -1 }, { bag: 0 },
    { price: "NaN" }, { amount: 0.001 }, { days: 1.5 }, { unit: "bag" }]) {
    assert.throws(() => normalizeRoutine("feed", { ...feed, ...invalid }, animals), { status: 400 });
  }
});

test("per-animal portions exclude animals that leave the herd and pause empty plans", () => {
  const details = normalizeRoutine("feed", { ...feed, scope: "selected", amount: 0.1,
    overrides: { 2: 0.2 }, animalIds: [1, 2, 1] }, animals);
  const plan = { kind: "feed", details };
  assert.equal(describe(plan, animals).perMeal, 0.3);
  assert.equal(describe(plan, animals.slice(1)).perMeal, 0.2);
  assert.equal(describe(plan, []).paused, true);
});

test("purchase math handles partial days, fair dates, whole bags and price per animal", async () => {
  const { forecast } = await import("../../client/src/utils/routines.js");
  const d = normalizeRoutine("feed", feed, []);
  const day = "2026-12-27";
  const t = forecast(d, 30, day);
  assert.deepEqual([t.meal, t.daily, t.needed, t.shortage, t.bags, t.cost, t.leftover, t.perHead, t.restock],
    [8, 16, 224, 194, 4, 72, 6, 1.44, "2026-12-28"]);
  assert.equal(forecast(d, 22, day, 1).shortage, t.shortage);
  assert.equal(forecast({ ...d, until: "2027-01-01" }, 0, day).days, 6);
  assert.equal(forecast({ ...d, until: day }, 0, day, 2).bags, 0);
  assert.equal(forecast({ ...d, price: null }, 0, day).perHead, null);
  const bulk = forecast(normalizeRoutine("feed", { ...feed, bag: "", price: 0.5 }, []), 30, day);
  assert.deepEqual([bulk.bags, bulk.purchase, bulk.cost, bulk.leftover, bulk.dailyCost], [null, 194, 97, 0, 8]);
  assert.equal(forecast({ ...d, amount: 0.1, count: 3, days: 5, bag: 3 }, 0, day).bags, 1);
  const selected = normalizeRoutine("feed", { ...feed, scope: "selected", animalIds: [1, 2],
    overrides: { 2: 1.5 } }, animals);
  assert.equal(forecast(selected, 0, day).meal, 3.5);
});

test("Free and Premium API boundaries, stock, daily checks and SAE labor", {
  skip: process.env.BARNBUDDY_TEST_POSTGRES !== "1",
}, async t => {
  const env = require("../config/env");
  assert.equal(env.nodeEnv, "development");
  assert.equal(env.databaseUrl, "");
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(env.db.host));
  const pool = require("../data-source");
  const schema = "bb_routines_" + randomUUID().replaceAll("-", "");
  pool.options.options = "-c search_path=" + schema;
  await pool.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    try { await pool.query("DROP SCHEMA " + schema + " CASCADE"); }
    finally { await pool.end(); }
  });
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
  await require("../services/clerkUserSync").ensureSchema();
  await require("../services/ensureAnimalSchema")();
  await pool.query("CREATE TABLE vaccinations (id serial); CREATE TABLE health_events (id serial)");
  const setup = require("../services/ensureAppSchema");
  await setup.ensurePremiumRecordSchema();
  await setup.ensureFfaProjectSchema();
  await setup.ensureRoutineSchema();
  await setup.ensureRoutineSchema();

  await t.test("publish the winter update once and preserve editorial changes", async () => {
    const site = require("../services/siteContent");
    const { newsPosts } = await import("../../client/src/data/newsPosts.js");
    const story = newsPosts.find(post => post.id === "winter-chores-and-feed-planner");
    const draft = { id: "existing", published: false, title: "Saved draft" };
    await site.ensureSiteContentSchema();
    assert.deepEqual((await site.getSiteContent()).newsPosts[0], story);
    await pool.query("UPDATE site_content SET news_posts = $1, seeded_news_ids = '{}'", [JSON.stringify([draft])]);
    await site.ensureSiteContentSchema();
    await site.ensureSiteContentSchema();
    assert.deepEqual((await site.getSiteContent({ includeDrafts: true })).newsPosts, [story, draft]);
    assert.deepEqual((await site.getSiteContent()).newsPosts, [story]);
    await pool.query("UPDATE site_content SET news_posts = $1", [JSON.stringify([draft])]);
    await site.ensureSiteContentSchema();
    assert.deepEqual((await site.getSiteContent()).newsPosts, []);
  });

  await pool.query(`
    INSERT INTO users (email) VALUES ('owner@example.test'),('other@example.test');
    INSERT INTO herds (user_id,name) VALUES (1,'North'),(2,'South');
    INSERT INTO animals (user_id,herd_id,name) VALUES (1,1,'Clover'),(2,2,'Daisy');
    INSERT INTO ffa_projects(user_id,name,start_date) VALUES (1,'Project',CURRENT_DATE - 10),(2,'Other',CURRENT_DATE - 10);
  `);
  const routes = require("../routes/routines");
  const records = require("../routes/premiumRecords");
  const day = new Date().toISOString().slice(0, 10);
  const free = { id: 1, subscription: { isPremium: false } };
  const paid = { id: 1, subscription: { isPremium: true } };
  const other = { id: 2, subscription: { isPremium: true } };
  async function request(method, path, body = {}, user = paid, key = 1, router = routes) {
    const { route } = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]);
    const res = { code: 200, status(n) { this.code = n; return this; }, json(value) { this.data = value; } };
    await route.stack.at(-1).handle({ user, body, params: { herd: "1", id: key }, query: { day } }, res);
    return res;
  }
  const payload = { kind: "feed", details: feed, quantity: 30 };
  assert.equal((await request("post", "/:herd", payload, free)).code, 403);
  assert.equal((await request("post", "/:herd", payload, other)).code, 404);
  assert.equal((await request("post", "/:herd", { ...payload, details: { ...feed, scope: "selected", animalIds: [2] } })).code, 400);
  assert.equal((await request("post", "/:herd", payload)).data.id, 1);
  const manual = { kind: "chore", details: { scope: "barn", repeat: "daily", times: ["Morning"], title: "Sweep" } };
  assert.equal((await request("post", "/:herd", manual, free)).data.id, 2);
  assert.equal((await request("get", "/:herd", {}, free)).data.routines.length, 1);
  const sheet = { first: day, last: day, mode: "vacation", all: true, notes: "Use gate A" };
  assert.equal((await request("post", "/:herd/sheet", sheet, free)).code, 403);
  const weekly = (await request("post", "/:herd/sheet", { ...sheet, mode: "week" }, free)).data;
  assert.equal(weekly.sitter, null);
  assert.equal(weekly.rows.length, 1);
  assert.equal(weekly.days.length, 7);
  const vacation = (await request("post", "/:herd/sheet", sheet)).data;
  assert.equal(vacation.rows.length, 3);
  assert.equal(vacation.sitter.notes, sheet.notes);
  const check = { day, slot: "Morning", perMeal: 8, done: true, record_version: 1 };
  const stock = async () => Number((await pool.query("SELECT quantity FROM inventory_records WHERE id=1")).rows[0].quantity);
  for (const [method, path] of [["put", "/:herd/:id"], ["delete", "/:herd/:id"], ["put", "/:herd/:id/check"],
    ["post", "/:herd/:id/labor"], ["post", "/:herd/:id/purchase"]]) {
    assert.equal((await request(method, path, check, free)).code, 403);
  }
  assert.equal((await request("put", "/:herd/:id/check", check, free, 2)).code, 200);
  const checks = await Promise.all([1, 2].map(() => request("put", "/:herd/:id/check", check)));
  assert.deepEqual(checks.map(c => c.code), [200, 200]);
  assert.equal(await stock(), 22);
  const labor = { ...check, minutes: 25, project: 1 };
  assert.equal((await request("post", "/:herd/:id/labor", { ...labor, project: 2 })).code, 400);
  const entries = await Promise.all([1, 2].map(() => request("post", "/:herd/:id/labor", labor)));
  assert.deepEqual(entries.map(e => e.code).sort(), [200, 409]);
  const item = { herd_id: 1, item_name: feed.title, category: "Feed", quantity: 35, unit: "lb", previousQuantity: 30 };
  assert.equal((await request("put", "/inventory/:id", item, paid, 1, records)).code, 409);
  assert.equal((await request("put", "/inventory/:id", { ...item, previousQuantity: 22 }, paid, 1, records)).code, 200);
  assert.equal((await request("delete", "/inventory/:id", {}, paid, 1, records)).code, 409);
  const edit = { ...payload, details: { ...feed, amount: 3 }, previousQuantity: 35, quantity: 35, record_version: 1 };
  assert.equal((await request("put", "/:herd/:id", edit)).code, 200);
  assert.equal((await request("put", "/:herd/:id", edit)).code, 409);
  assert.equal((await request("put", "/:herd/:id/check", { ...check, record_version: 2, done: false })).code, 200);
  assert.equal(await stock(), 43);
  assert.equal((await pool.query("SELECT duration_minutes FROM ffa_project_activities")).rows[0].duration_minutes, 25);
  const order = { day, amount: 50, cost: 18, record_version: 2 };
  assert.equal((await request("post", "/:herd/:id/purchase", order)).code, 200);
  assert.equal((await request("post", "/:herd/:id/purchase", order)).code, 409);
  assert.equal(await stock(), 93);
  assert.equal((await pool.query("SELECT * FROM feed_records")).rowCount, 1);
});
