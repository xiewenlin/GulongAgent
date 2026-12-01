import assert from "node:assert/strict";
import test from "node:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { ObjectId } from "mongodb";
import { registerH3NodePresenceRoute } from "../../server/h3-node-presence.js";
import { projectSharedNodePresence } from "../../server/shared-node-presence.js";
import { hashOpaqueToken } from "../../server/security.js";
import platform from "../../api/platform.js";
import production from "../../server/app.js";

const path = "/api/h3/tasks/presence";
const node = "xuanwei-test-node";
const token = `gab_${"a".repeat(48)}`, wrong = `gab_${"b".repeat(48)}`;
const start = new Date("2026-12-01T00:00:00.000Z");
const body = { protocol: "gulong-h3-node-presence/v1", node_id: node };
const hash = (value) => hashOpaqueToken(value, "h3-account-binding");
const equal = (left, right) => right === null ? left == null : String(left) === String(right);
const matches = (row, filter) => Object.entries(filter).every(([k, v]) => k === "$or" ? v.some(test => matches(row, test))
  : v?.$lte instanceof Date ? row[k] instanceof Date && row[k] <= v.$lte : equal(row[k], v));

function fixture({ activeUser = true, brokenStorage = false, beforeUpdate } = {}) {
  let instant = start;
  const row = { _id: new ObjectId(), nodeId: node, userId: new ObjectId(), tokenHash: hash(token), status: "active", revokedAt: null,
    lastSeenAt: new Date(+start - 600_000), updatedAt: new Date(+start - 600_000), queueStatus: "idle",
    h3Resources: { gpu_state: "busy" }, capabilityAutoMigration: false, nextClaimAt: new Date(+start + 60_000) };
  const original = { ...row }, writes = [], opened = [], updates = [];
  const app = new OpenAPIHono();
  registerH3NodePresenceRoute(app, { now: () => instant, getCollection: async name => {
    opened.push(name);
    if (brokenStorage) throw new Error("db-internal-error-secret");
    if (name === "users") return { async findOne(query) { return activeUser && matches({ _id: row.userId, status: "active" }, query) ? { _id: row.userId } : null; } };
    assert.equal(name, "nodeAccountBindings");
    return {
      async findOne(query) { return matches(row, query) ? { ...row } : null; },
      async updateOne(query, update) {
        updates.push({ query, update });
        await beforeUpdate?.(row);
        if (!matches(row, query)) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(row, update.$set); writes.push(update);
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  } });
  const post = async ({ data = body, auth = token, contentType = "application/json", extra = {} } = {}) => {
    const res = await app.request(path, { method: "POST", headers: { "Content-Type": contentType, ...(auth ? { "X-Gulong-Account-Binding": auth } : {}), ...extra },
      body: typeof data === "string" ? data : JSON.stringify(data) });
    assert.match(res.headers.get("cache-control"), /no-store/);
    return res;
  };
  return { row, original, writes, opened, updates, post, clock: (ms) => { instant = new Date(+start + ms); } };
}

test("heartbeat writes only the server-owned presence timestamp and leaves dispatch state untouched", async () => {
  const f = fixture();
  const res = await f.post();
  assert.equal(res.status, 204); assert.equal(await res.text(), "");
  assert.deepEqual(f.writes, [{ $set: { h3PresenceAt: start } }]);
  const { h3PresenceAt: timestamp, ...remaining } = f.row;
  assert.deepEqual(remaining, f.original);
  assert.deepEqual(f.opened, ["nodeAccountBindings", "users"]);
  for (const [k, v] of Object.entries({ _id: f.row._id, nodeId: node, userId: f.row.userId, tokenHash: hash(token), status: "active", revokedAt: null })) {
    assert.equal(f.updates[0].query[k], v);
  }
  assert.equal(+timestamp, +start);
});

test("duplicate and concurrent reports persist at most one timestamp per 30 seconds", async () => {
  const f = fixture();
  const responses = await Promise.all(Array.from({ length: 12 }, () => f.post()));
  assert.ok(responses.every(r => r.status === 204));
  assert.equal(f.writes.length, 1);
  f.clock(29_999);
  assert.equal((await f.post()).status, 204);
  assert.equal(f.writes.length, 1);
  f.clock(30_000);
  assert.equal((await f.post()).status, 204);
  assert.equal(f.writes.length, 2);
  f.clock(75_000);
  assert.equal((await f.post()).status, 204);
  assert.equal(+f.row.h3PresenceAt, +start + 75_000);
});

test("nonmember, revoked, invalid and wrong-node requests never record presence", async () => {
  const f = fixture();
  const statusAndCode = async (res) => [res.status, (await res.json()).code];
  assert.deepEqual(await statusAndCode(await f.post({ auth: null })), [401, "ACCOUNT_BINDING_REQUIRED"]);
  assert.deepEqual(await statusAndCode(await f.post({ auth: wrong })), [401, "INVALID_ACCOUNT_BINDING"]);
  assert.deepEqual(await statusAndCode(await f.post({ data: { ...body, node_id: "other-test-node" } })), [403, "NODE_BINDING_MISMATCH"]);
  f.row.revokedAt = start;
  assert.deepEqual(await statusAndCode(await f.post()), [401, "INVALID_ACCOUNT_BINDING"]);
  const disabled = fixture({ activeUser: false });
  assert.deepEqual(await statusAndCode(await disabled.post()), [403, "BOUND_ACCOUNT_UNAVAILABLE"]);
  assert.equal(f.updates.length + disabled.updates.length, 0);
});

test("token rotation between identity read and write fails closed without inheriting a heartbeat", async () => {
  const f = fixture({ beforeUpdate: row => { row.tokenHash = hash(wrong); } });
  const res = await f.post();
  assert.equal(res.status, 401); assert.equal((await res.json()).code, "INVALID_ACCOUNT_BINDING");
  assert.equal(f.row.h3PresenceAt, undefined);
  assert.equal((await f.post({ auth: wrong })).status, 204);
});

test("malformed, unrelated or oversized input is rejected before database access", async () => {
  const f = fixture();
  for (const data of [{ ...body, gpu_state: "idle" }, { ...body, timestamp: start }, { ...body, protocol: "v0" }, { ...body, node_id: "bad" }, "{broken"]) {
    assert.equal((await f.post({ data })).status, 400);
  }
  assert.equal((await f.post({ contentType: "text/plain" })).status, 400);
  assert.equal((await f.post({ data: "a".repeat(1025) })).status, 413);
  assert.equal((await f.post({ data: "a".repeat(1025), extra: { "Content-Length": "10" } })).status, 413);
  assert.equal(f.opened.length, 0);
});

test("fresh independent presence beats old dispatch data and expires without a write", async () => {
  const f = fixture();
  assert.equal(projectSharedNodePresence(f.row, [], start).online_status, "offline");
  await f.post();
  const after = ms => new Date(+start + ms);
  const fresh = projectSharedNodePresence(f.row, [], after(179_999));
  assert.equal(fresh.online_status, "online");
  assert.equal(fresh.last_seen_at, start.toISOString());
  assert.equal(fresh.online_expires_at, after(180_000).toISOString());
  assert.equal(projectSharedNodePresence(f.row, [], after(180_000)).online_status, "offline");
  assert.equal(projectSharedNodePresence({ ...f.row, status: "revoked" }, [], start).online, false);
  assert.equal(projectSharedNodePresence({ ...f.row, lastSeenAt: after(180_000) }, [], after(180_001)).online_status, "online");
  assert.equal(f.writes.length, 1);
});

test("storage error reports a retryable generic failure instead of claiming an online update", async () => {
  const res = await fixture({ brokenStorage: true }).post();
  assert.equal(res.status, 503);
  const reply = await res.json();
  assert.equal(reply.code, "H3_NODE_PRESENCE_UNAVAILABLE");
  assert.doesNotMatch(reply.message, /db-internal-error-secret/);
});

test("the published contract and Vercel rewrite are guarded without a binding or database connection", async () => {
  const spec = await (await production.request("/api/openapi.json")).json();
  assert.deepEqual(spec.paths[path].post.security, [{ accountBinding: [] }]);
  assert.ok(spec.paths[path].post.responses["204"]);
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  for (const res of [await production.request(path, init),
    await platform.fetch(new Request("https://www.sologle.com/api/platform?_platform_path=h3/tasks/presence", init))]) {
    assert.equal(res.status, 401);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal((await res.json()).code, "ACCOUNT_BINDING_REQUIRED");
  }
});
