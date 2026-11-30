import assert from "node:assert/strict";
import test from "node:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerH3DispatchStatusRoute } from "../../server/h3-dispatch-status.js";
import { hashOpaqueToken } from "../../server/security.js";
import production from "../../server/app.js";
import platform from "../../api/platform.js";

const path = "/api/h3/tasks/dispatch-status";
const token = `gab_${"t".repeat(48)}`;
const node = "xuanwei-test-node";
const header = { "X-Gulong-Account-Binding": token };
const seen = new Date("2026-01-01T00:00:00Z");
function fixture({ binding = { status: "active", revokedAt: null, nodeId: node, userId: "mock-user", lastSeenAt: seen }, active = true, broken = false } = {}) {
  const reads = [];
  const app = new OpenAPIHono();
  registerH3DispatchStatusRoute(app, { getCollection: async name => {
    // Only the two projected findOne operations exist in this harness.
    assert.ok(["nodeAccountBindings", "users"].includes(name));
    return { findOne: async (query, options) => {
      reads.push({ name, query, options });
      if (broken) throw new Error("internal storage detail");
      if (name === "nodeAccountBindings") {
        assert.deepEqual(query, { tokenHash: hashOpaqueToken(token, "h3-account-binding") });
        assert.equal(options.projection.tokenHash, undefined);
        return binding;
      }
      assert.deepEqual(query, { _id: "mock-user", status: "active" });
      return active ? { _id: "mock-user" } : null;
    } };
  } });
  const request = async (query = `?node_id=${node}`, headers = header) => {
    const res = await app.request(path + query, { headers });
    assert.match(res.headers.get("cache-control"), /no-store/);
    return { status: res.status, json: await res.json() };
  };
  return { request, reads };
}

test("same binding preflight reports only identity and old heartbeat without scheduling or writes", async () => {
  const f = fixture();
  const expected = { ok: true, protocol: "gulong-h3-dispatch-status/v1", service: "gulong-h3-shared",
    node_id: node, claim_identity: "authorized", website_dispatch_opened: null, last_seen_at: seen.toISOString() };
  assert.deepEqual(await f.request(), { status: 200, json: expected });
  assert.deepEqual(await f.request(), { status: 200, json: expected });
  assert.deepEqual(f.reads.map(item => item.name), ["nodeAccountBindings", "users", "nodeAccountBindings", "users"]);
});

test("missing GAB and malformed or ambiguous node IDs are rejected before storage", async () => {
  const f = fixture();
  const missing = await f.request(undefined, { Authorization: `Bearer ${token}` });
  assert.equal(missing.status, 401); assert.equal(missing.json.code, "ACCOUNT_BINDING_REQUIRED");
  for (const query of ["", "?node_id=short", `?node_id=${node}&node_id=${node}`, `?node_id=${node}&dry_run=true`]) {
    const res = await f.request(query); assert.equal(res.status, 400); assert.equal(res.json.code, "INVALID_NODE_ID");
  }
  assert.equal(f.reads.length, 0);
});

test("preflight fails closed for unknown or revoked bindings, another node, or inactive user", async () => {
  for (const binding of [null, { status: "revoked", nodeId: node, revokedAt: seen }, { status: "active", nodeId: node, revokedAt: seen }]) {
    const f = fixture({ binding }); const res = await f.request();
    assert.equal(res.status, 401); assert.equal(res.json.code, "INVALID_ACCOUNT_BINDING"); assert.equal(f.reads.length, 1);
  }
  const f = fixture();
  const wrong = await f.request("?node_id=another-test-node");
  assert.equal(wrong.status, 403); assert.equal(wrong.json.code, "NODE_BINDING_MISMATCH"); assert.equal(f.reads.length, 1);
  const disabled = await fixture({ active: false }).request();
  assert.equal(disabled.status, 403); assert.equal(disabled.json.code, "BOUND_ACCOUNT_UNAVAILABLE");
});

test("storage outage is not reported as a missing binding or successful dispatch", async () => {
  const res = await fixture({ broken: true }).request();
  assert.equal(res.status, 503); assert.equal(res.json.code, "H3_DISPATCH_STATUS_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(res.json), /internal storage detail/);
});

test("production and Vercel rewrite reach the protected preflight rather than the H3 order detail", async () => {
  const spec = await (await production.request("/api/openapi.json")).json();
  assert.deepEqual(spec.paths[path].get.security, [{ accountBinding: [] }]);
  for (const res of [
    await production.request(`${path}?node_id=${node}`),
    await platform.fetch(new Request(`https://www.sologle.com/api/platform?_platform_path=h3/tasks/dispatch-status&node_id=${node}`)),
  ]) {
    assert.equal(res.status, 401); assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal((await res.json()).code, "ACCOUNT_BINDING_REQUIRED");
  }
});
