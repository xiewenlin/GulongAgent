import assert from "node:assert/strict";

for (const value of process.argv.slice(2)) {
  const origin = new URL(value).origin;
  assert.equal(new URL(origin).protocol, "https:");
  const path = "/api/h3/tasks/dispatch-status";
  const specResponse = await fetch(origin + "/api/openapi.json", { signal: AbortSignal.timeout(30000) });
  assert.equal(specResponse.status, 200);
  const spec = await specResponse.json();
  assert.deepEqual(spec.paths[path].get.security, [{ accountBinding: [] }]);
  assert.ok(spec.paths[path].get.responses["503"]);
  const response = await fetch(origin + path + "?node_id=dispatch-status-smoke", { credentials: "omit", signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "ACCOUNT_BINDING_REQUIRED");
  assert.match(response.headers.get("cache-control"), /no-store/);
  console.log(JSON.stringify({ origin, status: 401, auth_guard: "verified", production_queue_touched: false }));
  const presencePath = "/api/h3/tasks/presence";
  assert.deepEqual(spec.paths[presencePath].post.security, [{ accountBinding: [] }]);
  assert.ok(spec.paths[presencePath].post.responses["204"]);
  const presence = await fetch(origin + presencePath, { method: "POST", credentials: "omit",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ protocol: "gulong-h3-node-presence/v1", node_id: "node-presence-smoke" }),
    signal: AbortSignal.timeout(30000) });
  assert.equal(presence.status, 401);
  assert.equal((await presence.json()).code, "ACCOUNT_BINDING_REQUIRED");
  assert.match(presence.headers.get("cache-control"), /no-store/);
  console.log(JSON.stringify({ origin, presence_status: 401, presence_auth_guard: "verified", production_heartbeat_written: false }));
}
