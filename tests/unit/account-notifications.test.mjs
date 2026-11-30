import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ObjectId } from "mongodb";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerNotificationReadRoutes } from "../../server/account-notifications.js";
import productionApp from "../../server/app.js";

const instant = new Date("2026-11-30T06:00:00.000Z");
const ownerId = new ObjectId(), otherId = new ObjectId();
function fixture({ authorized = true, trusted = true, failure = false, extra = [] } = {}) {
  const rows = [
    ...Array.from({ length: 35 }, () => ({ _id: new ObjectId(), ownerId, readAt: null, createdAt: new Date(+instant - 1000) })),
    { _id: new ObjectId(), ownerId, readAt: new Date(+instant - 5000), createdAt: new Date(+instant - 6000) },
    { _id: new ObjectId(), ownerId: otherId, readAt: null, createdAt: new Date(+instant - 1000) }, ...extra,
  ];
  const originalReadAt = rows[35].readAt, calls = [];
  const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
    if (key === "$or") return value.some(branch => matches(row, branch));
    if (value instanceof ObjectId) return row[key]?.equals(value);
    if (value && typeof value === "object" && "$lte" in value) return row[key] != null && row[key] <= value.$lte;
    if (value && typeof value === "object" && "$exists" in value) return Object.hasOwn(row, key) === value.$exists;
    return value === null ? row[key] == null : row[key] === value;
  });
  const collection = {
    async updateMany(filter, update) {
      calls.push(filter); if (failure) throw new Error("模拟保存失败");
      const selected = rows.filter(row => matches(row, filter)); selected.forEach(row => Object.assign(row, update.$set));
      return { matchedCount: selected.length, modifiedCount: selected.length };
    },
    async updateOne(filter, update) {
      calls.push(filter); if (failure) throw new Error("模拟保存失败");
      const row = rows.find(row => matches(row, filter)); if (row) Object.assign(row, update.$set);
      return { matchedCount: row ? 1 : 0, modifiedCount: row ? 1 : 0 };
    },
    async findOne(filter) { return rows.find(row => matches(row, filter)); },
    async countDocuments(filter) { return rows.filter(row => matches(row, filter)).length; },
  };
  const app = new OpenAPIHono(); app.onError((_, c) => c.json({ message: "保存失败，请重试" }, 500));
  registerNotificationReadRoutes(app, {
    authenticate: async c => authorized ? { user: { id: ownerId.toString() } } : { error: c.json({ message: "请先登录" }, 401) },
    requireTrustedMutation: c => trusted ? null : c.json({ message: "请求来源不受信任" }, 403),
    getCollection: async name => { assert.equal(name, "notifications"); return collection; }, now: () => instant,
  });
  const post = (path = "read-all", body = {}) => app.request(`/api/account/notifications/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { rows, calls, post, originalReadAt };
}

test("read-all acknowledges all own unread notifications beyond dashboard pagination without deleting history", async () => {
  const f = fixture(); const response = await f.post();
  assert.equal(response.status, 200); assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), { ok: true, readAt: instant.toISOString(), unread: 0, updatedCount: 35 });
  assert.equal(f.rows.length, 37); assert.equal(f.rows[35].readAt, f.originalReadAt); assert.equal(f.rows[36].readAt, null);
  assert.ok(f.calls[0].ownerId.equals(ownerId));
});

test("batch identity cannot be replaced by a caller-supplied owner ID", async () => {
  const f = fixture(); await f.post("read-all", { ownerId: otherId.toString() });
  assert.equal(f.rows[36].readAt, null); assert.equal(f.rows[0].readAt, instant);
});

test("batch acknowledgement is idempotent and leaves new notifications unread", async () => {
  const future = { _id: new ObjectId(), ownerId, readAt: null, createdAt: new Date(+instant + 1000) };
  const legacy = { _id: new ObjectId(), ownerId };
  const f = fixture({ extra: [future, legacy] });
  assert.equal((await (await f.post()).json()).updatedCount, 36);
  const repeat = await (await f.post()).json(); assert.equal(repeat.updatedCount, 0); assert.equal(repeat.unread, 1);
  assert.equal(future.readAt, null); assert.equal(legacy.readAt, instant);
});

test("single dismiss acknowledges once and returns the authoritative unread count", async () => {
  const f = fixture(), path = `${f.rows[0]._id}/read`;
  const first = await (await f.post(path)).json(); assert.equal(first.updatedCount, 1); assert.equal(first.unread, 34);
  const repeat = await (await f.post(path)).json(); assert.equal(repeat.updatedCount, 0); assert.equal(repeat.readAt, first.readAt);
});

test("invalid, missing and cross-account single notification IDs stay hidden", async () => {
  const f = fixture();
  for (const id of ["invalid", new ObjectId(), f.rows[36]._id]) assert.equal((await f.post(`${id}/read`)).status, 404);
  assert.equal(f.rows[36].readAt, null);
});

test("batch and single mutations require login and trusted origin before accessing storage", async () => {
  for (const [options, status] of [[{ authorized: false }, 401], [{ trusted: false }, 403]]) {
    const f = fixture(options);
    for (const path of ["read-all", `${f.rows[0]._id}/read`]) {
      const response = await f.post(path); assert.equal(response.status, status); assert.match(response.headers.get("cache-control"), /no-store/);
    }
    assert.equal(f.calls.length, 0);
  }
});

test("storage failures never return a successful acknowledgement or change unread state", async () => {
  const f = fixture({ failure: true }); assert.equal((await f.post()).status, 500); assert.equal(f.rows[0].readAt, null);
});

test("production OpenAPI exposes read-all and unauthenticated callers cannot mutate notifications", async () => {
  const spec = await (await productionApp.request("/api/openapi.json")).json();
  assert.ok(spec.paths["/api/account/notifications/read-all"].post.responses["200"]);
  const response = await productionApp.request("https://www.sologle.com/api/account/notifications/read-all", { method: "POST", headers: { Origin: "https://www.sologle.com" }, body: "{}" });
  assert.equal(response.status, 401);
});

test("notification UI closes individual reminders or all reminders only after server acknowledgement and syncs the bell", () => {
  const dashboard = readFileSync(new URL("../../src/components/AccountDashboard.jsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../../src/App.jsx", import.meta.url), "utf8");
  assert.match(dashboard, /已读全部/); assert.match(dashboard, /标记为已读并关闭/);
  assert.match(dashboard, /notificationAction\.current/); assert.match(dashboard, /version !== loadVersion\.current/);
  assert.match(dashboard, /onNotificationsRead\?\.\(result, ownerId\)/);
  assert.match(dashboard, /setNotificationError\(error\.message/);
  assert.doesNotMatch(dashboard, /notifications[^\n]*catch\(\(\) => \{\}\)/);
  assert.match(app, /version === notificationVersion\.current/); assert.match(app, /setNotificationCount\(result\.unread\)/);
  assert.match(app, /onNotificationsRead=\{handleNotificationsRead\}/);
});
