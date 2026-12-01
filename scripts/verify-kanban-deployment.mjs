// Release smoke: anonymous GETs only; no valid token, board creation or task mutation.
// The pre-existing public catalog lazily seeds missing built-in entries on GET.
// Opt in to that call explicitly; the default checks do not initiate that lifecycle.
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const catalog = args.includes("--check-catalog");
const origins = args.filter((a) => a !== "--check-catalog");
if (!origins.length) throw Error("用法：node scripts/verify-kanban-deployment.mjs [--check-catalog] https://官网 https://腾讯云");
const id = "00000000-0000-4000-8000-000000000000";
for (const value of origins) {
  const base = new URL(value);
  assert.equal(base.protocol, "https:");
  assert.ok(!base.username && !base.password && !base.search && !base.hash && base.pathname === "/", "只接受不含凭据的 HTTPS 源站");
  const get = (path) => fetch(new URL(path, base), {
    credentials: "omit", method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
  });
  for (const path of ["/kanban", "/kanban/" + id, "/kanban/" + id + "?view=plans"]) {
    const page = await get(path);
    assert.equal(page.status, 200, `${base.origin}${path} 不可用`);
    assert.match(page.headers.get("content-type") || "", /text\/html/i);
    assert.match(page.headers.get("cache-control") || "", /no-store/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.match(await page.text(), /id=["']root["']/);
  }
  const manifestResponse = await get("/deployment-manifest.json");
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert.match(manifest.commit || "", /^[a-f\d]{40}$/i);
  assert.ok(manifest.files?.["workflows/kanban-tile.webp"], "当前版本未打包看板目录图");
  assert.ok(Object.keys(manifest.files).some((p) => /^assets\/KanbanPage-[^/]+\.js$/.test(p)), "当前版本未打包看板页面");
  const guarded = await get(`/api/kanban/boards/${id}`);
  assert.equal(guarded.status, 404);
  assert.match(guarded.headers.get("cache-control") || "", /no-store/);
  assert.equal((await guarded.json()).code, "BOARD_NOT_FOUND", "匿名响应必须来自看板 API，而非 CDN 或 SPA");
  const reportGuard = await get(`/api/kanban/boards/${id}/plans/report?month=2026-12&week=2026-11-30`);
  assert.equal(reportGuard.status, 404);
  assert.match(reportGuard.headers.get("cache-control") || "", /no-store/);
  assert.equal((await reportGuard.json()).code, "BOARD_NOT_FOUND", "团队报表必须与看板使用相同的鉴权");
  if (catalog) {
    const response = await get("/api/workflows?" + new URLSearchParams({ q: "敏捷看板" }));
    assert.equal(response.status, 200);
    assert.ok((await response.json()).workflows.some((w) => w.systemKey === "agile-kanban" &&
      w.name === "敏捷看板" && w.url === "/kanban" && w.status === "active"), "公开工作流目录缺少有效看板入口");
  }
  console.log(JSON.stringify({ origin: base.origin, commit: manifest.commit, publicPage: 200, anonymousGuard: 404,
    catalog: catalog ? "verified (standard catalog initialization allowed)" : "not requested", boardsCreated: 0, tasksCreated: 0 }));
}
