import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isPrivateLetterPath } from "../../shared/private-page.js";

// Do not accidentally connect to a developer or production database: db.js reads
// these env vars at import time, before the real app / adapter is registered.
delete process.env.MONGODB_URI;
const { default: app } = await import("../../server/app.js");
const { default: platform } = await import("../../api/platform.js");
const read = (name) => readFile(new URL(name, import.meta.url), "utf8");
const config = JSON.parse(await read("../../vercel.json"));
const origin = "https://kanban.invalid";
const id = "00000000-0000-4000-8000-000000000000";
const router = config.rewrites.find((r) => r.source === "/api/kanban/:path*");

test("anonymous guards and validation run inside both real website API adapters", async () => {
  assert.equal(router?.destination, "/api/platform?_platform_path=kanban/:path*");
  for (const [method, suffix, status, code] of [
    ["GET", `boards/${id}`, 404, "BOARD_NOT_FOUND"],
    ["GET", `boards/${id}/history?date=2026-10-01`, 404, "BOARD_NOT_FOUND"],
    ["POST", `boards/${id}/tasks`, 404, "BOARD_NOT_FOUND"],
    ["POST", `boards/${id}/join`, 404, "JOIN_INVITE_INVALID"],
    ["POST", `boards/${id}/join-invite`, 404, "BOARD_NOT_FOUND"],
    ["PATCH", `boards/${id}/appearance`, 404, "BOARD_NOT_FOUND"],
    ["PATCH", `boards/${id}/tasks/batch-status`, 404, "BOARD_NOT_FOUND"],
    ["PUT", `boards/${id}/login-credentials`, 404, "BOARD_NOT_FOUND"],
    ["POST", `boards/${id}/members/${id}/recovery-invite`, 404, "BOARD_NOT_FOUND"],
    ["POST", `boards/${id}/account-recovery/redeem`, 404, "RECOVERY_INVITE_INVALID"],
    ["GET", `boards/${id}/plans?month=2026-12&week=2026-11-30`, 404, "BOARD_NOT_FOUND"],
    ["GET", `boards/${id}/plans/report?month=2026-12&week=2026-11-30`, 404, "BOARD_NOT_FOUND"],
    ["PUT", `boards/${id}/plans/team-weekly`, 404, "BOARD_NOT_FOUND"],
    ["GET", `boards/${id}/plans/history?month=2026-12&week=2026-11-30&kind=team-weekly`, 404, "BOARD_NOT_FOUND"],
    ["POST", "boards", 400, "INVALID_TEXT"],
  ]) {
    const path = `/api/kanban/${suffix}`;
    const direct = new URL(path, origin);
    const target = new URL(router.destination.replace(":path*", direct.pathname.slice("/api/kanban/".length)), origin);
    for (const [key, value] of direct.searchParams) target.searchParams.append(key, value);
    for (const [adapter, url] of [[app, direct], [platform, target]]) {
      const init = method === "GET" ? {} : { method, headers: { origin, "content-type": "application/json" }, body: "{}" };
      const response = await adapter.fetch(new Request(url, init));
      assert.equal(response.status, status, `${url.pathname}: ${method} ${path}`);
      assert.match(response.headers.get("cache-control") || "", /\bno-store\b/);
      assert.equal((await response.json()).code, code);
    }
  }
});

test("standalone client route and share-link privacy cover entry and deep links", async () => {
  const client = await read("../../src/App.jsx");
  assert.match(client, /import\(["']\.\/components\/KanbanPage\.jsx["']\)/);
  assert.match(client, /pathname === "\/kanban" \|\| pathname\.startsWith\("\/kanban\/"\)/);
  assert.match(client, /<KanbanPage\s[^>]*boardId=/);
  const anchorHandler = client.slice(client.indexOf("function scrollToPageAnchor()"), client.indexOf("export function App()"));
  assert.match(anchorHandler, /if \(!hash \|\| pathname === "\/kanban" \|\| pathname\.startsWith\("\/kanban\/"\)\) return;/);
  assert.match(anchorHandler, /document\.getElementById\(id\)/);
  assert.doesNotMatch(client, /querySelector\((?:window\.location\.)?hash\)/);
  for (const path of ["/kanban", `/kanban/${id}`, `/kanban/${id}#invite=invalid`]) assert.equal(isPrivateLetterPath(path), true);
  assert.equal(isPrivateLetterPath("/kanban-public"), false);
  const headers = config.headers.find((route) => route.source === "/kanban/:path*")?.headers;
  assert.ok(headers?.some((h) => h.key === "Referrer-Policy" && h.value === "no-referrer"));
  assert.ok(headers?.some((h) => h.key === "Cache-Control" && /no-store/.test(h.value)));
  assert.ok(config.rewrites.some((rule) => rule.destination === "/index.html" && /\(\?!api\//.test(rule.source)));
});

test("workflow seed is insert-only, honours its deletion tombstone and ships its tile", async () => {
  const source = await read("../../server/app.js");
  const seed = source.slice(source.indexOf('const kanbanDeleted ='), source.indexOf('const birthdayDeleted ='));
  assert.match(seed, /tombstones\.findOne\(\{ _id: "agile-kanban"/);
  assert.match(seed, /if \(!kanbanDeleted\).*?updateOne\(\s*\{ systemKey: "agile-kanban" \},\s*\{ \$setOnInsert:/s);
  assert.match(seed, /name: "敏捷看板"/);
  assert.match(seed, /url: "\/kanban"/);
  assert.match(seed, /upsert: true/);
  const asset = seed.match(/imageUrl: "(\/workflows\/[\w.-]+\.webp)"/)?.[1];
  assert.ok(asset);
  const bytes = await readFile(new URL("../../public" + asset, import.meta.url));
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
});
