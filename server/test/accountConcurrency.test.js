const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { checkRecordVersion } = require("../utils/recordVersion");

test("record conflicts distinguish missing rows, stale edits and older clients", () => {
  const row = { record_version: 3 };
  assert.throws(() => checkRecordVersion(undefined, 2, "Animal"), { status: 404 });
  assert.throws(() => checkRecordVersion(row, 2, "Animal"), { status: 409, code: "STALE_RECORD" });
  checkRecordVersion(row, 3, "Animal");
  checkRecordVersion(row, undefined, "Animal");
});

// Opt in with BARNBUDDY_TEST_POSTGRES=1. Node's test runner isolates this
// file in its own process. All connections use only the new scratch schema.
test("overlapping account and livestock requests", {
  skip: process.env.BARNBUDDY_TEST_POSTGRES !== "1",
}, async t => {
  const env = require("../config/env");
  assert.equal(env.nodeEnv, "development");
  assert.equal(env.databaseUrl, "");
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(env.db.host));
  const pool = require("../data-source");
  const schema = "bb_test_" + randomUUID().replaceAll("-", "");
  pool.options.options = "-c search_path=" + schema;
  await pool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    try {
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await pool.end();
    }
  });
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
  const { findOrCreateLocalUserFromAuth, syncClerkWebhookUser } = require("../services/clerkUserSync");
  const { ensureUserActivitySchema, logUserActivity, getAccountRevision } = require("../services/userActivity");
  const auth = { userId: "user_a", sessionClaims: { email: "a@example.test", name: "Alex" } };
  const users = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    i % 2 ? findOrCreateLocalUserFromAuth(auth) :
      syncClerkWebhookUser({ id: auth.userId, primaryEmailAddress: { emailAddress: auth.sessionClaims.email }, fullName: "Alex" })
  ));
  const user = users[0];
  assert.ok(users.every(current => current.id === user.id));
  const herds = await pool.query("SELECT * FROM herds");
  assert.equal(herds.rowCount, 1);
  const herd = herds.rows[0];
  assert.equal(herd.user_id, user.id);

  const other = await findOrCreateLocalUserFromAuth({ userId: "user_b", sessionClaims: { email: "b@example.test" } });
  assert.notEqual(user.id, other.id);
  const collision = await findOrCreateLocalUserFromAuth({ userId: "user_b", sessionClaims: auth.sessionClaims });
  assert.equal(collision.id, other.id);
  assert.equal(collision.email, "b@example.test");
  await assert.rejects(findOrCreateLocalUserFromAuth({ ...auth, userId: "user_c" }), /another account/);

  await ensureUserActivitySchema();
  const tab = id => ({ headers: { "x-barnbuddy-client": id.repeat(32) } });
  const write = id => logUserActivity({ userId: user.id, action: "saved", method: "PUT", path: "/api/herds",
    statusCode: 200, details: { clientId: id.repeat(32) } });
  await write("a");
  assert.equal(await getAccountRevision("user_a", tab("a")), 0);
  const first = await getAccountRevision("user_a", tab("b"));
  assert.ok(first > 0);
  await write("b");
  assert.ok(await getAccountRevision("user_a", tab("a")) > first);
  assert.equal(await getAccountRevision("user_a", tab("b")), first);
  assert.equal(await getAccountRevision("user_b", tab("a")), 0);

  await require("../services/ensureAnimalSchema")();
  const { ensureReproductionSchema, ensureBirthSchema } = require("../services/ensureAppSchema");
  await ensureReproductionSchema();
  await ensureBirthSchema();
  const animals = require("../routes/animals");
  const herdRoutes = require("../routes/herds");
  // Exercise the route handlers with an already-resolved user. No external
  // Clerk calls, email, object storage or real customer records are involved.
  async function request(router, method, path, params, body, actor = user) {
    const { route } = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]);
    const res = {
      statusCode: 200,
      status(status) { this.statusCode = status; return this; },
      json(data) { this.data = data; },
    };
    await route.stack.at(-1).handle({ user: actor, params, body }, res);
    return { status: res.statusCode, data: res.data };
  }
  const race = async (save) => {
    const results = await Promise.all([save("First"), save("Second")]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], JSON.stringify(results));
    assert.equal(results.find(r => r.status === 409).data.code, "STALE_RECORD");
    return results.find(r => r.status === 200).data;
  };
  const savedHerd = await race(name => request(herdRoutes, "put", "/:id", { id: herd.id }, { name, record_version: herd.record_version }));
  assert.equal((await request(herdRoutes, "delete", "/:id", { id: herd.id }, herd)).status, 409);

  const created = await request(animals, "post", "/", {}, { name: "Clover", herd_id: herd.id, species: "Cattle" });
  assert.equal(created.status, 201);
  const { id, record_version } = created.data;
  const edit = { herd_id: herd.id, species: "Cattle", record_version, weight_record_date: "2026-01-01", weight: 600 };
  const saved = await race(name => request(animals, "put", "/:id", { id }, { ...edit, name }));
  assert.equal((await request(animals, "put", "/:id", { id }, { ...edit, herd_id: null }, other)).status, 404);
  assert.equal((await request(animals, "delete", "/:id", { id }, { record_version })).status, 409);
  assert.equal((await request(animals, "get", "/:id", { id })).data.name, saved.name);
  const weights = "/:id/weight-records";
  const history = await request(animals, "get", weights, { id });
  assert.equal(history.data.length, 1);
  const record = history.data[0];
  const params = { id, recordId: record.id };
  await race(notes => request(animals, "put", weights + "/:recordId", params,
    { notes, weight: 610, recorded_date: "2026-01-01", record_version: record.record_version }));
  assert.equal((await request(animals, "delete", weights + "/:recordId", params, record)).status, 409);
  const additions = await Promise.all([4, 2, 3].map(day => request(animals, "post", weights, { id },
    { weight: 600 + day, recorded_date: "2026-01-0" + day })));
  assert.ok(additions.every(result => result.status === 201));
  const latest = (await request(animals, "get", "/:id", { id })).data;
  assert.equal(Number(latest.weight), 604);
  assert.equal((await request(herdRoutes, "delete", "/:id", { id: herd.id }, savedHerd)).status, 200);
  assert.equal((await request(animals, "delete", "/:id", { id }, latest)).status, 409);
  const moved = (await request(animals, "get", "/:id", { id })).data;
  assert.equal(moved.herd_id, null);
  assert.equal((await request(animals, "delete", "/:id", { id }, moved)).status, 200);
});
