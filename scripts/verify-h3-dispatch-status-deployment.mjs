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
}
