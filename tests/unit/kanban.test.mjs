import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { registerKanbanRoutes } from "../../server/kanban.js";
import { createKanbanMemory } from "../helpers/kanban-memory.mjs";
import { KANBAN_PRESETS } from "../../shared/kanban-appearances.mjs";

// A patch-only workspace may point at the original project's installed dependencies.
const { Hono } = createRequire(process.env.KANBAN_TEST_DEPENDENCIES_FROM || import.meta.url)("hono");
const base = "/api/kanban/boards";
function harness({ onlyOwner = false } = {}) {
  const app = new Hono();
  let clock = new Date("2026-11-30T15:59:59.999Z");
  const { deps, collections, failJournal } = createKanbanMemory({ now: () => clock });
  registerKanbanRoutes(app, deps);
  async function req(method, path, token, body, extraHeaders = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...extraHeaders };
    const response = await app.request("https://kanban.test" + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, data: await response.json() };
  }
  async function create() {
    const { status, data } = await req("POST", base, null, { teamName: "协作组", ownerName: "组长" });
    assert.equal(status, 201);
    if (onlyOwner) {
      const board = collections.kanbanBoards.get(data.boardId);
      board.administratorIds = [board.members[0].id];
    }
    return { path: base + "/" + data.boardId, token: data.token, id: data.boardId };
  }
  return { req, create, collections, setClock: (d) => { clock = new Date(d); }, failJournal };
}

test("teams authenticate solely by scoped random credentials; owner-only invites, membership and themes", async () => {
  const h = harness(), a = await h.create(), b = await h.create();
  assert.match(a.token, /^kb_[\w-]{43}$/);
  assert.notEqual(a.token, b.token);
  let r = await h.req("GET", a.path, a.token);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const board = r.data.board;
  assert.equal(board.teamName, "协作组"); assert.equal(board.self.role, "owner");
  assert.deepEqual(board.administratorIds, [board.self.id]);
  assert.deepEqual(board.members, [{ id: board.self.id, name: "组长", planAdmin: true }]);
  assert.ok(!JSON.stringify(h.collections.kanbanBoards.get(a.id)).includes(a.token));
  for (const path of [a.path, a.path + "/history?date=2026-11-30"]) {
    assert.equal((await h.req("GET", path, b.token)).status, 404);
    assert.equal((await h.req("GET", path)).status, 404);
  }
  assert.equal((await h.req("GET", a.path + "?token=" + a.token)).status, 404);
  assert.equal((await h.req("POST", a.path + "/members", a.token, { name: "新成员", role: "owner", revision: 1 })).status, 400);
  r = await h.req("POST", a.path + "/members", a.token, { name: "新成员", revision: 1 });
  assert.equal(r.status, 201);
  const invite = r.data;
  assert.deepEqual(Object.keys(invite.member).sort(), ["id", "name"]);
  assert.ok(!JSON.stringify(h.collections.kanbanBoards.get(a.id)).includes(invite.token));
  const joined = (await h.req("GET", a.path, invite.token)).data.board;
  assert.deepEqual(joined.self, { id: invite.member.id, role: "admin", planAdmin: true });
  assert.ok(!JSON.stringify(joined).includes("tokenHash"));
  assert.equal((await h.req("POST", a.path + "/members", invite.token, { name: "其他", revision: 2 })).status, 403);
  assert.equal((await h.req("PATCH", a.path + "/theme", invite.token, { theme: { fontSize: 20 }, revision: 2 })).status, 403);
  assert.equal((await h.req("PATCH", a.path + "/theme", a.token, { theme: { accent: "url(no)" }, revision: 2 })).status, 400);
  r = await h.req("PATCH", a.path + "/theme", a.token, { theme: { accent: "#336677", fontSize: 18 }, revision: 2 });
  assert.equal(r.status, 200); assert.equal(r.data.theme.fontSize, 18);
  assert.equal((await h.req("GET", a.path, invite.token)).data.board.theme.accent, "#336677");
});

test("the first two members are admins, and replacement and credential recovery are scoped and atomic", async () => {
  const h = harness(), a = await h.create(), b = await h.create();
  const read = async token => (await h.req("GET", a.path, token)).data.board;
  const owner = (await read(a.token)).self.id;
  const add = async (name, revision) => (await h.req("POST", a.path + "/members", a.token, { name, revision })).data;
  const first = await add("先加入", 1), second = await add("后加入", 2);
  const role = (token, member, fields) => h.req("PATCH", a.path + "/members/" + member + "/role", token, fields);
  const invite = (token, member, revision) => h.req("POST", a.path + "/members/" + member + "/recovery-invite", token, { revision });
  const redeem = (team, token, data) => h.req("POST", team.path + "/account-recovery/redeem", token, data);
  const initial = (await h.req("PUT", a.path + "/login-credentials", a.token, { username: "原创建者", password: "旧密码" })).data;
  const credentials = { username: "新创建者", password: " 新密码🔐 " };
  assert.deepEqual((await read(a.token)).administratorIds, [owner, first.member.id]);
  assert.equal((await read(first.token)).self.role, "admin");
  assert.equal((await invite(second.token, owner, 4)).status, 403);
  assert.equal((await invite(b.token, owner, 4)).status, 404);
  assert.equal((await role(a.token, second.member.id, { role:"admin", revision:4 })).data.code, "ADMIN_LIMIT");
  const firstInvite = await invite(first.token, owner, 4);
  assert.equal(firstInvite.status, 201);
  assert.equal((await h.req("GET", a.path, firstInvite.data.token)).status, 404);
  assert.equal((await redeem(b, firstInvite.data.token, credentials)).status, 404);
  assert.equal((await role(a.token, second.member.id, { role:"admin", replaceMemberId:first.member.id, revision:5 })).status, 200);
  assert.deepEqual((await read(a.token)).administratorIds, [owner, second.member.id]);
  assert.equal((await redeem(a, firstInvite.data.token, credentials)).status, 404);
  assert.equal((await invite(first.token, owner, 6)).status, 403);
  const one = await invite(second.token, owner, 6);
  const two = await invite(second.token, owner, 7);
  assert.equal((await redeem(a, one.data.token, credentials)).status, 404);
  assert.equal((await h.req("GET", a.path, initial.token)).status, 200);
  const pair = await Promise.all([redeem(a,two.data.token,credentials),redeem(a,two.data.token,credentials)]);
  assert.deepEqual(pair.map(r=>r.status).sort((x,y)=>x-y), [200,404]);
  const newToken = pair.find(r=>r.status===200).data.token;
  assert.equal((await read(newToken)).self.id, owner);
  assert.equal((await read(newToken)).self.role, "owner");
  assert.equal((await h.req("GET", a.path, a.token)).status, 404);
  assert.equal((await h.req("GET", a.path, initial.token)).status, 404);
  assert.equal((await h.req("POST", a.path + "/login", null, { username: "原创建者", password: "旧密码" })).status, 401);
  assert.equal((await h.req("POST", a.path + "/login", null, credentials)).status, 200);
  const events = [...h.collections.kanbanRecoveryEvents.values()];
  assert.equal(events.filter(e=>e.action==="credentials_reset").length, 1);
  assert.ok(!JSON.stringify(events).includes("新密码") && !JSON.stringify(events).includes(two.data.token));
});

test("recovery expires, does not consume a link on a username collision, and rolls back if auditing fails", async () => {
  const h = harness(), a = await h.create();
  const member = (await h.req("POST", a.path + "/members", a.token, { name: "成员", revision: 1 })).data;
  await h.req("PUT", a.path + "/login-credentials", a.token, { username: "已占用", password: "原密码" });
  const endpoint = a.path + "/members/" + member.member.id + "/recovery-invite";
  const redeem = (token, username) => h.req("POST", a.path+"/account-recovery/redeem", token, { username, password:"新密码" });
  const one = await h.req("POST", endpoint, a.token, { revision: 3 });
  assert.equal((await redeem(one.data.token,"已占用")).data.code,"USERNAME_TAKEN");
  h.setClock(new Date(one.data.expiresAt).toISOString());
  assert.equal((await redeem(one.data.token,"找回后")).status,404);
  const two = await h.req("POST", endpoint, a.token, { revision:4 });
  h.failJournal();
  assert.equal((await redeem(two.data.token,"找回后")).status,503);
  assert.equal((await h.req("GET", a.path, member.token)).status,200);
  assert.equal(h.collections.kanbanRecoveryEvents.size,2);
});

test("Shanghai day-end task history returns original detail and assignment, not current state or earlier assignments", async () => {
  const h = harness(), a = await h.create();
  const ownerId = (await h.req("GET", a.path, a.token)).data.board.self.id;
  const { data: invite } = await h.req("POST", a.path + "/members", a.token, { name: "阿青", revision: 1 });
  const r = await h.req("POST", a.path + "/tasks", invite.token, { revision: 2, title: "编辑任务", description: "原详情\n完整第二行", assigneeId: ownerId, dueDate: "2026-12-15" });
  assert.equal(r.status, 201);
  const taskPath = a.path + "/tasks/" + r.data.task.id;
  assert.equal(r.data.task.status, "todo");
  h.setClock("2026-11-30T16:00:00.000Z");
  let changed = await h.req("PATCH", taskPath, a.token, { revision: 3, title: "执行任务", description: "新详情", status: "doing", assigneeId: invite.member.id });
  assert.equal(changed.status, 200); assert.equal(changed.data.revision, 4);
  changed = await h.req("PATCH", taskPath, invite.token, { revision: 4, status: "done" });
  assert.equal(changed.status, 200); assert.equal(changed.data.task.status, "done");
  assert.equal((await h.req("GET", a.path, a.token)).data.board.tasks[0].description, "新详情");
  const hist = async (date, member = "") => (await h.req("GET", a.path + "/history?date=" + date + "&member=" + encodeURIComponent(member), invite.token)).data.tasks;
  assert.deepEqual(await hist("2026-11-29"), []);
  assert.deepEqual(await hist("2026-11-30", "组"), [{ ...r.data.task, assigneeName: "组长" }]);
  assert.deepEqual(await hist("2026-12-01", "组"), []);
  assert.deepEqual(await hist("2026-12-01", "青"), [{ ...changed.data.task, assigneeName: "阿青" }]);
  assert.equal((await h.req("GET", a.path + "/history?date=2026-02-31", a.token)).status, 400);
});

test("optimistic edits reject lost updates; failure to append journal rolls back the entire change", async () => {
  const h = harness(), a = await h.create();
  const createTask = (title) => h.req("POST", a.path + "/tasks", a.token, { revision: 1, title });
  const responses = await Promise.all([createTask("任务 A"), createTask("任务 B")]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const task = responses.find((r) => r.status === 201).data.task;
  const taskPath = a.path + "/tasks/" + task.id;
  assert.equal((await h.req("PATCH", taskPath, a.token, { revision: 2, assigneeId: "他组成员" })).status, 400);
  assert.equal((await h.req("PATCH", taskPath, a.token, { revision: 2, dueDate: "2026-02-29" })).status, 400);
  assert.equal((await h.req("PATCH", taskPath, a.token, { revision: 2, status: "todo" })).data.revision, 2);
  h.failJournal();
  const failed = await h.req("PATCH", taskPath, a.token, { revision: 2, status: "doing" });
  assert.equal(failed.status, 503); assert.equal(failed.data.code, "KANBAN_UNAVAILABLE");
  const board = (await h.req("GET", a.path, a.token)).data.board;
  assert.equal(board.revision, 2); assert.deepEqual(board.tasks, [task]); assert.equal(h.collections.kanbanTaskEvents.size, 1);
});

test("anonymous intake applies origin, size, field, and shared rate limits", async () => {
  const h = harness(), body = { teamName: "A", ownerName: "B" };
  assert.equal((await h.req("POST", base, null, body, { origin: "https://other.test" })).status, 403);
  assert.equal((await h.req("POST", base, null, body, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await h.req("POST", base, null, body, { "content-type": "text/plain" })).status, 415);
  assert.equal((await h.req("POST", base, null, { ...body, teamName: "x".repeat(16400) })).status, 413);
  assert.equal((await h.req("POST", base, null, { ...body, ownerName: "" })).status, 400);
  for (let i = 0; i < 10; i++) assert.equal((await h.req("POST", base, null, body)).status, 201);
  assert.equal((await h.req("POST", base, null, body)).status, 429);
  assert.equal(h.collections.kanbanBoards.size, 10);
});

test("self-join invitations are board-scoped, non-reading, and members get private access", async () => {
  const h = harness(), a = await h.create(), b = await h.create();
  const issue = await h.req("POST", a.path + "/join-invite", a.token, { revision: 1 });
  assert.equal(issue.status, 201); assert.match(issue.data.token, /^ki_[\w-]{43}$/);
  assert.ok(!JSON.stringify(h.collections.kanbanBoards.get(a.id)).includes(issue.data.token));
  const register = (name) => h.req("POST", a.path + "/join", issue.data.token, { name });
  for (const path of [a.path, a.path + "/history?date=2026-11-30"]) assert.equal((await h.req("GET", path, issue.data.token)).status, 404);
  assert.equal((await h.req("POST", b.path + "/join", issue.data.token, { name: "跨团队" })).status, 404);
  assert.equal((await h.req("POST", a.path + "/join", a.token, { name: "旧令牌" })).status, 404);
  assert.equal((await register(" ")).status, 400);
  assert.equal((await h.req("POST", a.path + "/join", issue.data.token, { name: "冒充", role: "owner" })).status, 400);
  assert.equal((await h.req("POST", a.path + "/join", issue.data.token, { name: "跨域" }, { "sec-fetch-site": "cross-site" })).status, 403);
  const pair = await Promise.all([register("自行加入"), register("自行加入")]);
  assert.deepEqual(pair.map(r => r.status).sort(), [201, 409]);
  const { data } = pair.find(r => r.status === 201);
  assert.equal(data.boardId, a.id); assert.match(data.token, /^kb_/);
  assert.deepEqual((await h.req("GET", a.path, data.token)).data.board.self, { role: "admin", id: data.member.id, planAdmin: true });
  const ownerBoard = (await h.req("GET", a.path, a.token)).data.board;
  assert.equal(ownerBoard.members.length, 2); assert.ok(!("joinInvite" in ownerBoard));
  assert.equal((await h.req("POST", a.path + "/join-invite", data.token, { revision: 3 })).status, 403);
  assert.equal((await register("另一成员")).status, 201);
});

test("generating a new invite revokes only the previous invite and expires at its own deadline", async () => {
  const h = harness(), a = await h.create();
  const issue = (revision) => h.req("POST", a.path + "/join-invite", a.token, { revision });
  const join = (token, name) => h.req("POST", a.path + "/join", token, { name });
  const one = await issue(1), joined = await join(one.data.token, "已加入");
  assert.equal(joined.status, 201);
  const two = await issue(3);
  assert.equal(two.status, 201);
  assert.equal((await join(one.data.token, "迟到")).data.code, "JOIN_INVITE_INVALID");
  assert.equal((await h.req("GET", a.path, joined.data.token)).status, 200);
  h.setClock(new Date(two.data.expiresAt).toISOString());
  assert.equal((await join(two.data.token, "过期")).status, 404);
});

test("seven personal presets and custom appearance persist only for the authenticated member", async () => {
  const h = harness(), a = await h.create();
  assert.equal(new Set(KANBAN_PRESETS.map(p => p.style)).size, 7);
  const { data: joined } = await h.req("POST", a.path + "/members", a.token, { name: "成员", revision: 1 });
  const target = a.path + "/appearance", member = joined.token;
  const { name: _label, ...appearance } = KANBAN_PRESETS[2];
  assert.equal((await h.req("PATCH", target, member, { appearance, revision: 2, memberId: "他人" })).status, 400);
  assert.equal((await h.req("PATCH", target, member, { appearance: { ...appearance, style: "unknown" }, revision: 2 })).status, 400);
  assert.equal((await h.req("PATCH", target, member, { appearance: { ...appearance, paper: "url(no)" }, revision: 2 })).status, 400);
  assert.equal((await h.req("PATCH", target, null, { appearance, revision: 2 })).status, 404);
  assert.equal((await h.req("PATCH", target, member, { appearance, revision: 2 })).status, 200);
  const view = async (token) => (await h.req("GET", a.path, token)).data.board;
  assert.deepEqual((await view(member)).appearance, appearance);
  assert.equal((await view(a.token)).appearance, undefined);
  for (const m of (await view(a.token)).members) assert.deepEqual(Object.keys(m).sort(), m.id === (await view(a.token)).ownerId ? ["id", "name", "planAdmin"] : ["id", "name", "planAdmin", "role"]);
  const custom = { ...appearance, ink: "#223344", paper: "#f9fafb", fontSize: 20 };
  assert.equal((await h.req("PATCH", target, member, { appearance: custom, revision: 2 })).status, 200);
  assert.deepEqual((await view(member)).appearance, custom);
  assert.equal((await view(a.token)).theme.fontSize, 12);
  assert.equal((await view(a.token)).revision, 2);
});

test("stock kanban font defaults to 12px without overriding saved personal or explicit team sizes", async () => {
  const h = harness(), a = await h.create();
  const view = async () => (await h.req("GET", a.path, a.token)).data.board;
  assert.ok(KANBAN_PRESETS.every(p => p.fontSize === 12));
  assert.equal((await view()).theme.fontSize,12);
  const stored = h.collections.kanbanBoards.get(a.id);
  stored.theme.fontSize = 16;
  assert.equal((await view()).theme.fontSize,12);
  assert.equal(stored.theme.fontSize,16);
  const { name, ...appearance } = KANBAN_PRESETS[0];
  assert.equal((await h.req("PATCH",a.path+"/appearance",a.token,{appearance:{...appearance,fontSize:16},revision:1})).status,200);
  assert.equal((await view()).appearance.fontSize,16);
  assert.equal((await h.req("PATCH",a.path+"/theme",a.token,{theme:{fontSize:16},revision:1})).status,200);
  assert.equal((await view()).theme.fontSize,16);
});

test("lane batches are all-or-nothing and preserve per-task history at each transition", async () => {
  const h = harness(), a = await h.create(), b = await h.create();
  const first = (await h.req("POST", a.path + "/tasks", a.token, { revision: 1, title: "第一条" })).data.task;
  const second = (await h.req("POST", a.path + "/tasks", a.token, { revision: 2, title: "第二条" })).data.task;
  const foreign = (await h.req("POST", b.path + "/tasks", b.token, { revision: 1, title: "其他团队" })).data.task;
  const path = a.path + "/tasks/batch-status";
  const taskIds = [first.id, second.id];
  const body = { taskIds, fromStatus: "todo", revision: 3 };
  assert.equal((await h.req("PATCH", path, b.token, body)).status, 404);
  assert.equal((await h.req("PATCH", path, a.token, { ...body, taskIds: [first.id, first.id] })).status, 400);
  assert.equal((await h.req("PATCH", path, a.token, { ...body, taskIds: [first.id, foreign.id] })).status, 409);
  assert.equal((await h.req("PATCH", path, a.token, { ...body, fromStatus: "doing" })).status, 409);
  assert.deepEqual((await h.req("PATCH", path, a.token, body)).data, { status: "doing", count: 2, revision: 4 });
  assert.equal((await h.req("PATCH", path, a.token, body)).status, 409);
  h.setClock("2026-11-30T16:00:00.000Z");
  const completed = await h.req("PATCH", path, a.token, { taskIds, fromStatus: "doing", revision: 4 });
  assert.deepEqual(completed.data, { status: "done", count: 2, revision: 5 });
  const history = async date => (await h.req("GET", a.path + "/history?date=" + date, a.token)).data.tasks.map(t => t.status);
  assert.deepEqual(await history("2026-11-30"), ["doing", "doing"]);
  assert.deepEqual(await history("2026-12-01"), ["done", "done"]);
  h.failJournal();
  const res = await h.req("PATCH", path, a.token, { taskIds, fromStatus: "done", revision: 5 });
  assert.equal(res.status, 503);
  const { board } = (await h.req("GET", a.path, a.token)).data;
  assert.equal(board.revision, 5);
  assert.deepEqual(board.tasks.map(t => t.status), ["done", "done"]);
  assert.deepEqual(board.tasks.map(t => t.progress), [100, 100]);
  assert.equal(h.collections.kanbanTaskEvents.size, 7); // 2 creations + 4 moves + another board's creation
});

test("task progress is an integer persisted with history; manual changes do not move lanes", async () => {
  const h = harness(), a = await h.create();
  const created = await h.req("POST", a.path + "/tasks", a.token, { revision: 1, title: "制作素材" });
  assert.equal(created.data.task.progress, 0);
  const p = a.path + "/tasks/" + created.data.task.id;
  for (const progress of [-1, 101, 1.5, "25", null]) {
    const invalid = await h.req("PATCH", p, a.token, { revision: 2, progress });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, "INVALID_PROGRESS");
  }
  const manual = await h.req("PATCH", p, a.token, { revision: 2, progress: 45 });
  assert.equal(manual.data.task.progress, 45);
  assert.equal(manual.data.task.status, "todo");
  const started = await h.req("PATCH", p, a.token, { revision: 3, status: "doing" });
  assert.equal(started.data.task.progress, 45);
  h.setClock("2026-11-30T16:00:00.000Z");
  const done = await h.req("PATCH", p, a.token, { revision: 4, status: "done" });
  assert.equal(done.data.task.progress, 100);
  const history = await h.req("GET", a.path + "/history?date=2026-11-30", a.token);
  assert.equal(history.data.tasks[0].progress, 45);
  const reopened = await h.req("PATCH", a.path + "/tasks/batch-status", a.token,
    { revision: 5, taskIds: [created.data.task.id], fromStatus: "done" });
  assert.equal(reopened.status, 200);
  assert.equal((await h.req("GET", a.path, a.token)).data.board.tasks[0].progress, 0);
});

test("pre-existing records and snapshots without progress derive it from their own status", async () => {
  const h = harness(), a = await h.create();
  const old = await h.req("POST", a.path + "/tasks", a.token, { revision: 1, title: "历史任务", status: "done" });
  delete h.collections.kanbanBoards.get(a.id).tasks[0].progress;
  delete h.collections.kanbanTaskEvents.get(a.id + ":2").task.progress;
  assert.equal((await h.req("GET", a.path, a.token)).data.board.tasks[0].progress, 100);
  assert.equal((await h.req("GET", a.path + "/history?date=2026-11-30", a.token)).data.tasks[0].progress, 100);
  const edit = await h.req("PATCH", a.path + "/tasks/" + old.data.task.id, a.token, { revision: 2, progress: 97 });
  assert.equal(edit.data.task.progress, 97);
  assert.equal(edit.data.task.status, "done");
});

test("independent team credentials accept arbitrary input, enforce team uniqueness, and rotate the password credential", async () => {
  const h = harness(), a = await h.create(), b = await h.create();
  const first = await h.req("POST", a.path + "/members", a.token, { revision: 1, name: "另一成员" });
  const username = " 团队📚@用户名 % " + "长".repeat(138);
  const password = " 前后空格🔒%<[]>\"\n\t " + "长".repeat(192);
  const set = (team, token, data) => h.req("PUT", team.path + "/login-credentials", token, data);
  const login = (team, data) => h.req("POST", team.path + "/login", null, data);
  const params = { username, password };
  const saved = await set(a, a.token, params);
  assert.equal(saved.status, 200);
  assert.equal((await set(a, first.data.token, params)).data.code, "USERNAME_TAKEN");
  assert.equal((await set(b, b.token, params)).status, 200);
  assert.equal((await login(a, { username, password: password.trim() })).status, 401);
  assert.equal((await login(a, { username: "不存在", password })).data.code, "INVALID_CREDENTIALS");
  const logged = await login(a, params);
  assert.equal(logged.status, 200); assert.equal(logged.data.token, saved.data.token);
  const view = (await h.req("GET", a.path, logged.data.token)).data.board;
  assert.equal(view.self.username, username);
  assert.equal((await h.req("GET", b.path, logged.data.token)).status, 404);
  assert.ok(!JSON.stringify(view).includes("verifier"));
  assert.ok(!JSON.stringify(h.collections.kanbanBoards.get(a.id)).includes(logged.data.token));
  assert.equal((await set(a, logged.data.token, { username, password: "new" })).status, 401);
  const changed = await set(a, logged.data.token, { username, currentPassword: password, password: "new" });
  assert.equal(changed.status, 200);
  assert.equal((await h.req("GET", a.path, logged.data.token)).status, 404);
  assert.equal((await h.req("GET", a.path, changed.data.token)).status, 200);
});

test("owner can appoint or revoke monthly planners; members keep only their own linked weekly plan and audited revisions", async () => {
  const h = harness({ onlyOwner: true }), a = await h.create();
  const memberA = (await h.req("POST", a.path + "/members", a.token, { revision: 1, name: "甲" })).data;
  const memberB = (await h.req("POST", a.path + "/members", a.token, { revision: 2, name: "乙" })).data;
  const plan = (token, kind, data) => h.req("PUT", a.path + "/plans/" + kind, token, data);
  const setRole = (token, role, revision) => h.req("PATCH", a.path + "/members/" + memberA.member.id + "/role", token, { role, revision });
  const period = { month: "2026-12", week: "2026-11-30" };
  const monthly = { month: period.month, body: "月目标", revision: 0 };
  const weekly = { ...period, body: "周执行", revision: 0, monthRevision: 1 };
  const draft = await plan(memberB.token, "weekly", { ...weekly, week: "2026-12-07", monthRevision: null });
  assert.equal(draft.status, 200); assert.equal(draft.data.plan.monthRevision, null);
  assert.equal((await plan(memberA.token, "monthly", monthly)).status, 403);
  assert.equal((await setRole(memberA.token, "admin", 4)).status, 403);
  assert.equal((await setRole(a.token, "admin", 4)).status, 200);
  assert.equal((await plan(memberA.token, "monthly", monthly)).status, 200);
  assert.equal((await plan(memberA.token, "weekly", weekly)).status, 200);
  assert.equal((await plan(memberB.token, "weekly", { ...weekly, memberId: memberA.member.id })).status, 400);
  assert.equal((await plan(memberB.token, "weekly", { ...weekly, body: "单独计划" })).status, 200);
  assert.equal((await plan(memberA.token, "monthly", { ...monthly, revision: 1, body: "新月目标" })).status, 200);
  assert.equal((await plan(memberB.token, "weekly", { ...weekly, revision: 1 })).data.code, "PLAN_REVISION_CONFLICT");
  const get = await h.req("GET", a.path + "/plans?month=" + period.month + "&week=" + period.week, memberB.token);
  assert.equal(get.data.monthly.body, "新月目标");
  assert.deepEqual(get.data.weekly.map(r => [r.memberId,r.body]), [[memberA.member.id, "周执行"],[memberB.member.id, "单独计划"]]);
  const history = await h.req("GET", a.path + "/plans/history?month=" + period.month, memberB.token);
  assert.deepEqual(history.data.records.map(r => r.body), ["新月目标", "月目标"]);
  const revision = (await h.req("GET", a.path, a.token)).data.board.revision;
  assert.equal((await setRole(a.token, "member", revision)).status, 200);
  assert.equal((await plan(memberA.token, "monthly", { ...monthly, revision: 2 })).status, 403);
  h.failJournal();
  assert.equal((await plan(memberB.token, "weekly", { ...weekly, revision: 1, monthRevision: 2 })).status, 503);
  const persisted = await h.req("GET", a.path + "/plans/history?month=" + period.month + "&week=" + period.week, a.token);
  assert.equal(persisted.data.records.length, 2);
  const personal = await h.req("GET", a.path + "/plans/history?month=" + period.month + "&week=" + period.week + "&memberId=" + memberA.member.id, a.token);
  assert.deepEqual(personal.data.records.map(record => record.memberId), [memberA.member.id]);
});

test("team creator can edit both team plans without granting themself an administrator role", async () => {
  const h = harness(), a = await h.create();
  const board = (await h.req("GET", a.path, a.token)).data.board;
  await h.req("POST", a.path + "/members", a.token, { revision:1, name:"备选" });
  const path = a.path + "/members/" + board.self.id + "/role";
  assert.equal((await h.req("PATCH", path, a.token, { role:"member", revision:2 })).status,200);
  const period = { month: "2026-12", week: "2026-11-30" };
  const request = a.path + "/plans";
  const flags = (await h.req("GET", request + "?month=" + period.month + "&week=" + period.week, a.token)).data;
  assert.equal(flags.canEditMonth, true);
  assert.equal(flags.canEditTeamWeek, true);
  assert.equal((await h.req("PUT", request + "/monthly", a.token, { ...period, title: "月", body: "目标", revision: 0 })).status, 200);
  assert.equal((await h.req("PUT", request + "/team-weekly", a.token,
    { ...period, title: "周", body: "目标", revision: 0, monthRevision: 1 })).status, 200);
  assert.equal((await h.req("PUT", request + "/monthly", a.token, { ...period, title: "月", body: "更新", revision: 1 })).status, 200);
  assert.equal((await h.req("GET", a.path, a.token)).data.board.self.role, "owner");
});

test("monthly plans save bounded ordered groups and preserve their history and legacy writers", async () => {
  const h = harness({ onlyOwner:true }), a = await h.create(), other = await h.create();
  const visitor = (await h.req("POST", a.path + "/members", a.token, { revision: 1, name: "成员" })).data;
  const url = a.path + "/plans";
  const month = "2026-12", week = "2026-11-30", period = "?month=" + month + "&week=" + week;
  const save = (fields, token = a.token) => h.req("PUT", url + "/monthly", token, { month, ...fields });
  const legacy = await save({ title:"旧标题", body:"旧正文", revision:0 });
  assert.equal(legacy.status,200);
  delete h.collections.kanbanPlans.get(a.id + ":" + month).items;
  delete h.collections.kanbanPlanEvents.get(a.id + ":" + month + ":team:1").items;
  assert.deepEqual((await h.req("GET",url+period,visitor.token)).data.monthly.items,[{title:"旧标题",body:"旧正文"}]);
  const items = [{ title:"第一组", body:"内容\n第二行" }, { title:"第二组", body:"正文" }, {title:"第三组",body:"详细".repeat(1400)}];
  assert.equal((await save({items,revision:1},other.token)).status,404);
  assert.equal((await save({items,revision:1},visitor.token)).status,403);
  for (const input of [[], Array(31).fill(items[0]), [{title:"缺正文"}], [{...items[0],extra:true}]]) {
    assert.equal((await save({items:input,revision:1})).status,400);
  }
  assert.equal((await save({items,body:"混合",revision:1})).status,400);
  const multi = await save({items,revision:1});
  assert.deepEqual(multi.data.plan.items,items);
  assert.equal(multi.data.plan.title,"第一组");
  assert.equal((await save({items,revision:1})).status,409);
  assert.equal((await h.req("PUT",url+"/weekly",a.token,{month,week,items,revision:0,monthRevision:2})).status,400);
  const changed = await save({body:"旧版更新了第一组",revision:2});
  assert.deepEqual(changed.data.plan.items,[{title:"第一组",body:"旧版更新了第一组"},...items.slice(1)]);
  const large = Array.from({length:30}, (_,index)=>({title:"项目"+index,body:"内容".repeat(1450)}));
  assert.equal((await save({items:large,revision:3})).status,200);
  const history = (await h.req("GET",url+"/history?month="+month,a.token)).data.records;
  assert.deepEqual(history.find(p=>p.revision===2).items,items);
  assert.deepEqual(history.find(p=>p.revision===1).items,[{title:"旧标题",body:"旧正文"}]);
  h.failJournal();
  assert.equal((await save({items:[items[0]],revision:4})).status,503);
  assert.deepEqual((await h.req("GET",url+period,a.token)).data.monthly.items,large);
});

test("team week groups preserve order, old first-item writes, and independent weekly revisions", async () => {
  const h = harness({ onlyOwner:true }), a = await h.create();
  const viewer = (await h.req("POST", a.path + "/members", a.token, { name:"成员",revision:1 })).data;
  const month = "2026-12", week = "2026-11-30";
  const base = a.path + "/plans", query = "?month="+month+"&week="+week;
  const save = (body, token = a.token) => h.req("PUT",base+"/team-weekly",token,{month,week,monthRevision:null,...body});
  const old = {title:"周目标",body:"保留旧正文"};
  assert.equal((await save({...old,revision:0})).status,200);
  delete h.collections.kanbanPlans.get(a.id+":"+month+":"+week+":team").items;
  const read = async () => (await h.req("GET",base+query,viewer.token)).data;
  assert.deepEqual((await read()).teamWeekly.items,[old]);
  const items = [old,{title:"交付",body:"完成发布"}];
  assert.equal((await save({items,revision:1},viewer.token)).status,403);
  assert.equal((await save({items:[],revision:1})).data.code,"INVALID_TEAM_WEEK_ITEMS");
  assert.deepEqual((await save({items,revision:1})).data.plan.items,items);
  assert.equal((await save({items,revision:1})).status,409);
  assert.deepEqual((await save({body:"旧版本的改动",revision:2})).data.plan.items,[{...old,body:"旧版本的改动"},items[1]]);
  const personal = await h.req("PUT",base+"/weekly",viewer.token,{month,week,title:"个人周计划",body:"不参与分组",revision:0,monthRevision:null});
  assert.equal(personal.status,200); assert.equal(personal.data.plan.items,undefined);
  const planned = await read();
  assert.equal(planned.weekly.length,1); assert.equal(planned.monthly,null);
  const history = (await h.req("GET",base+"/history"+query+"&kind=team-weekly",viewer.token)).data.records;
  assert.deepEqual(history.find(x=>x.revision===2).items,items);
  assert.equal((await h.req("PUT",base+"/monthly",a.token,{month,title:"月目标",body:"新发布",revision:0})).status,200);
  assert.equal((await save({items,revision:3})).data.code,"PLAN_REVISION_CONFLICT");
  const thirty = Array.from({length:30}, (_,index)=>({title:"周计划 "+index,body:"内容"}));
  assert.equal((await save({items:[...thirty,items[1]],revision:3,monthRevision:1})).status,400);
  assert.deepEqual((await save({items:thirty,revision:3,monthRevision:1})).data.plan.items,thirty);
});

test("team weekly, personal weekly and monthly titles and histories stay separate and compatible", async () => {
  const h = harness({ onlyOwner: true }), a = await h.create(), other = await h.create();
  const member = (await h.req("POST", a.path + "/members", a.token, { revision: 1, name: "甲" })).data;
  const path = a.path + "/plans", period = { month: "2026-12", week: "2026-11-30" };
  const periodQuery = "?month=2026-12&week=2026-11-30";
  const write = (kind, token, data) => h.req("PUT", path + "/" + kind, token, { ...period, ...data });
  const read = async () => (await h.req("GET", path + periodQuery, member.token)).data;
  const legacy = { body: "旧客户端只传正文", revision: 0 };
  assert.equal((await write("monthly", a.token, legacy)).status, 200);
  delete h.collections.kanbanPlans.get(a.id + ":2026-12").title;
  delete h.collections.kanbanPlanEvents.get(a.id + ":2026-12:team:1").title;
  assert.equal((await read()).monthly.title, "");
  assert.equal((await write("weekly", member.token,
    { title: "我自己的周计划", body: "个人正文", revision: 0, monthRevision: 1 })).status, 200);
  let board = await read();
  assert.equal(board.teamWeekly, null, "personal entries are never synthesized into a team plan");
  assert.equal(board.canEditMonth, false);
  assert.equal(board.canEditTeamWeek, false);
  assert.equal(board.weekly[0].title, "我自己的周计划");
  const initial = { title: "团队一号标题", body: "团队一号正文", revision: 0, monthRevision: 1 };
  assert.equal((await write("team-weekly", member.token, initial)).data.code, "TEAM_WEEKLY_ADMIN_REQUIRED");
  assert.equal((await write("team-weekly", other.token, initial)).status, 404);
  assert.equal((await write("team-weekly", a.token, { ...initial, title: "  " })).status, 400);
  assert.equal((await write("team-weekly", a.token, { ...initial, title: "第二\n行" })).status, 400);
  assert.equal((await write("team-weekly", a.token, { ...initial, title: "长".repeat(121) })).status, 400);
  assert.equal((await write("team-weekly", a.token, { ...initial, memberId: member.member.id })).status, 400);
  assert.equal((await write("team-weekly", a.token, initial)).status, 200);
  assert.equal((await write("team-weekly", a.token, initial)).data.code, "PLAN_REVISION_CONFLICT");
  const memberPath = a.path + "/members/" + member.member.id + "/role";
  const revision = async () => (await h.req("GET", a.path, a.token)).data.board.revision;
  assert.equal((await h.req("PATCH", memberPath, a.token, { role: "admin", revision: await revision() })).status, 200);
  board = await read();
  assert.equal(board.canEditMonth, true);
  assert.equal(board.canEditTeamWeek, true);
  assert.equal(board.teamWeekly.title, initial.title);
  assert.equal(board.teamWeekly.memberId, undefined);
  const newMonth = await write("monthly", member.token, { title: "团队月度目标", body: "补上月标题", revision: 1 });
  assert.equal(newMonth.data.plan.title, "团队月度目标");
  assert.equal((await write("team-weekly", member.token, { ...initial, revision: 1 })).data.code, "PLAN_REVISION_CONFLICT");
  h.setClock("2026-12-01T03:12:00.000Z");
  const later = await write("team-weekly", member.token, { body: "旧客户端编辑团队正文", revision: 1, monthRevision: 2 });
  assert.equal(later.data.plan.title, initial.title, "omitting a title must not erase a saved title");
  assert.equal(later.data.plan.revision, 2);
  assert.equal(later.data.plan.updatedBy, member.member.id);
  assert.equal((await read()).weekly.length, 1);

  const weekHistory = path + "/history" + periodQuery;
  const teamHistory = weekHistory + "&kind=team-weekly";
  const personalHistory = (await h.req("GET", weekHistory, member.token)).data.records;
  assert.deepEqual(personalHistory.map(r => r.title), ["我自己的周计划"]);
  const teamHistoryResponse = await h.req("GET", teamHistory, member.token);
  assert.deepEqual(teamHistoryResponse.data.records.map(r => [r.title, r.body, r.revision]),
    [[initial.title, "旧客户端编辑团队正文", 2], [initial.title, initial.body, 1]]);
  assert.equal((await h.req("GET", teamHistory, other.token)).status, 404);
  assert.equal((await h.req("GET", teamHistory + "&memberId=" + member.member.id, member.token)).status, 400);
  const monthHistory = (await h.req("GET", path + "/history?month=2026-12", member.token)).data.records;
  assert.deepEqual(monthHistory.map(row => row.title), ["团队月度目标", ""]);
  assert.equal((await h.req("PATCH", memberPath, a.token, { role: "member", revision: await revision() })).status, 200);
  assert.equal((await write("team-weekly", member.token, { ...initial, revision: 2, monthRevision: 2 })).status, 403);
  const before = await revision();
  h.failJournal();
  assert.equal((await write("team-weekly", a.token, { ...initial, revision: 2, monthRevision: 2 })).status, 503);
  assert.equal(await revision(), before, "failed history write also rolls back the board fence");
  assert.equal((await read()).teamWeekly.revision, 2);
});
