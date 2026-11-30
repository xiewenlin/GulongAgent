import assert from "node:assert/strict";

// No authenticated account, cookie or notification data is used or modified.
for (const raw of process.argv.slice(2)) {
  const origin = new URL(raw).origin;
  assert.equal(new URL(origin).protocol, "https:");
  const spec = await fetch(`${origin}/api/openapi.json`, { signal: AbortSignal.timeout(30000) });
  assert.equal(spec.status, 200);
  const document = await spec.json();
  const route = document.paths["/api/account/notifications/read-all"]?.post;
  assert.ok(route?.responses["200"].content["application/json"].schema.properties.unread);
  const response = await fetch(`${origin}/api/account/notifications/read-all`, {
    method: "POST", credentials: "omit", headers: { Origin: origin, "Content-Type": "application/json" },
    body: "{}", signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 401);
  assert.match(response.headers.get("cache-control"), /no-store/);
  await response.body?.cancel();
  console.log(JSON.stringify({ origin, notification_read_all: "documented-and-auth-protected", status: 401, real_notifications_modified: false }));
}
