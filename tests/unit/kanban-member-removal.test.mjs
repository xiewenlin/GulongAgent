import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { registerKanbanRoutes } from "../../server/kanban.js";
import { createKanbanMemory } from "../helpers/kanban-memory.mjs";

const { Hono } = createRequire(process.env.KANBAN_TEST_DEPENDENCIES_FROM || import.meta.url)("hono");
const root = "/api/kanban/boards";
async function fixture() {
  const mem = createKanbanMemory({ now: () => new Date("2026-12-04T04:00:00Z") });
  const app = new Hono(); registerKanbanRoutes(app, mem.deps);
  const request = async (method, url, token, data, extra = {}) => {
    const r = await app.request("https://kanban.test" + url, { method,
      headers: { ...(token && { Authorization: "Bearer " + token }), ...(data && { "Content-Type": "application/json" }), ...extra },
      ...(data && { body: JSON.stringify(data) }) });
    return { status: r.status, data: await r.json() };
  };
  const create = async () => (await request("POST", root, null, { teamName: "成员组", ownerName: "创建者" })).data;
  const owner = await create(), other = await create(), path = root + "/" + owner.boardId;
  const req = (method, suffix, token, data, extra) => request(method, path + suffix, token, data, extra);
  const board = async (token = owner.token) => (await req("GET", "", token)).data.board;
  const revision = async () => (await board()).revision;
  const add = async name => (await req("POST", "/members", owner.token, { name, revision: await revision() })).data;
  const admin = await add("管理员"), member = await add("成员一"), bystander = await add("成员二");
  const remove = async (id, actor, rev) => req("DELETE", "/members/" + id, actor, { revision: rev ?? await revision() });
  const invite = async (id, actor) => (await req("POST", "/members/" + id + "/recovery-invite", actor, { revision: await revision() })).data;
  return { ...mem, owner, other, add, request, req, board, revision, admin, member, bystander, remove, invite };
}
const expectError = (r, status, code) => { assert.equal(r.status, status); if (code) assert.equal(r.data.code, code); };

test("removing a member requires the current revision, team authority and same origin; delegated admins can remove ordinary members", async () => {
  const h = await fixture(), { ownerId, revision } = await h.board(), adminId = h.admin.member.id, target = h.member.member.id;
  expectError(await h.remove(target, h.other.token), 404);
  expectError(await h.remove(target, ""), 404);
  expectError(await h.remove(target, h.bystander.token), 403, "MEMBER_REMOVAL_ADMIN_REQUIRED");
  for (const [id, actor] of [[ownerId,h.owner.token],[ownerId,h.admin.token],[adminId,h.admin.token]])
    expectError(await h.remove(id, actor), 403, "MEMBER_REMOVAL_FORBIDDEN");
  expectError(await h.remove(h.other.boardId, h.owner.token), 404, "MEMBER_NOT_FOUND");
  const url = "/members/" + target;
  expectError(await h.req("DELETE", url, h.admin.token, {}), 400);
  expectError(await h.req("DELETE", url, h.admin.token, { revision, undeclared: true }), 400);
  expectError(await h.req("DELETE", url, h.admin.token, { revision }, { Origin: "https://elsewhere.test" }), 403);
  expectError(await h.remove(target, h.admin.token, revision - 1), 409, "REVISION_CONFLICT");
  assert.equal((await h.board()).revision, revision);
  const outcomes = await Promise.all([h.remove(target, h.admin.token, revision), h.remove(target, h.owner.token, revision)]);
  assert.deepEqual(outcomes.map(r => r.status).sort(), [200,409]);
  const after = await h.board();
  assert.equal(after.revision, revision + 1);
  assert.ok(!after.members.some(m => m.id === target));
  assert.deepEqual(after.administratorIds, [ownerId, adminId]);
  assert.equal((await h.board(h.bystander.token)).self.role, "member");
  assert.equal([...h.collections.kanbanRecoveryEvents.values()].filter(e => e.action === "member_removed").length, 1);
});

test("owners may remove an admin; all of that member's credentials, outstanding reset and shared invitations are revoked, without removing history", async () => {
  const h = await fixture(), admin = h.admin.member.id, owner = (await h.board()).ownerId;
  const credentials = { username: "退出的账号", password: "仅用于此内存测试 #123" };
  const login = (await h.req("PUT", "/login-credentials", h.admin.token, credentials)).data;
  const issued = await h.invite(h.member.member.id, h.admin.token);
  const targeted = await h.invite(admin, h.owner.token);
  const valid = await h.invite(h.bystander.member.id, h.owner.token);
  const join = (await h.req("POST", "/join-invite", h.owner.token, { revision: await h.revision() })).data;
  const task = (await h.req("POST", "/tasks", login.token, { revision: await h.revision(), title:"留存任务", assigneeId: admin })).data.task;
  const weeklyPath = "/plans?month=2026-12&week=2026-11-30";
  assert.equal((await h.req("PUT", "/plans/weekly", login.token, { month:"2026-12", week:"2026-11-30",
    revision:0, title:"保留周计划", body:"不可随成员删除", monthRevision:null })).status, 200);
  assert.equal((await h.req("PATCH", "/plan-tree/2026-12/w2", login.token, { revision:0,
    changes:{ title:"旧周模块", ownerId: admin, executorIds:[admin] } })).status, 200);
  const history = () => h.req("GET", "/history?date=2026-12-04&member=" + encodeURIComponent("管理员"), h.owner.token);
  const before = (await history()).data.tasks;
  assert.deepEqual(before.map(t => t.id), [task.id]);
  const beforePlanEvents = structuredClone([...h.collections.kanbanPlanEvents.values()]);
  const records = h.collections.kanbanBoards.get(h.owner.boardId);
  const prior = structuredClone(records.members.find(m => m.id === admin));
  assert.equal((await h.remove(admin, h.owner.token)).status, 200);
  const after = await h.board();
  assert.deepEqual(after.administratorIds, [owner]);
  assert.ok(after.tasks.some(t => t.id === task.id));
  assert.deepEqual((await history()).data.tasks, before);
  assert.ok((await h.req("GET", weeklyPath, h.owner.token)).data.weekly.some(p => p.memberId === admin && p.title === "保留周计划"));
  assert.deepEqual([...h.collections.kanbanPlanEvents.values()], beforePlanEvents);
  assert.equal((await h.req("GET", "/plan-tree/2026-12", h.owner.token)).data.nodes.find(n=>n.id==="w2").title, "旧周模块");
  for (const token of [h.admin.token, login.token]) expectError(await h.req("GET", "", token), 404);
  expectError(await h.req("POST", "/login", null, credentials), 401);
  for (const token of [targeted.token, issued.token]) expectError(await h.req("POST", "/account-recovery/redeem", token, credentials), 404);
  expectError(await h.req("POST", "/join", join.token, { name:"用旧通用链接再次加入" }), 404);
  assert.equal((await h.req("POST", "/account-recovery/redeem", valid.token, credentials)).status, 200);
  const raw = h.collections.kanbanBoards.get(h.owner.boardId);
  assert.ok(!raw.members.some(m => m.recoveryInvite?.issuerId === admin));
  assert.ok(!raw.members.some(m => m.id === admin));
  const removed = [...h.collections.kanbanRecoveryEvents.values()].filter(e => e.action === "member_removed");
  assert.equal(removed.length, 1); assert.equal(removed[0].targetMemberId, admin); assert.equal(removed[0].actorId, owner);
  const audit = JSON.stringify(removed[0]);
  for (const secret of [credentials.password, credentials.username, h.admin.token, login.token, targeted.token, issued.token,
    prior.tokenHash, prior.login.tokenHash, prior.login.salt, prior.login.verifier, prior.recoveryInvite.tokenHash]) {
    assert.ok(!audit.includes(secret), "removal audit must not contain credential material");
  }
  assert.equal((await h.board(h.member.token)).self.role, "member");
  const newcomer = await h.add("新入组者");
  assert.equal((await h.board(newcomer.token)).self.role, "member");
});

test("peer admins cannot remove one another, creator cannot strand the board without a recovery administrator", async () => {
  const h = await fixture(), creator = (await h.board()).ownerId;
  const change = async (id, role, extra = {}) => h.req("PATCH", "/members/" + id + "/role", h.owner.token,
    { revision: await h.revision(), role, ...extra });
  assert.equal((await change(h.member.member.id, "admin", { replaceMemberId: creator })).status, 200);
  expectError(await h.remove(h.member.member.id, h.admin.token), 403, "MEMBER_REMOVAL_FORBIDDEN");
  expectError(await h.remove(h.admin.member.id, h.member.token), 403, "MEMBER_REMOVAL_FORBIDDEN");
  assert.equal((await h.remove(h.admin.member.id, h.owner.token)).status, 200);
  expectError(await h.remove(h.member.member.id, h.owner.token), 409, "ADMIN_REQUIRED");
  assert.deepEqual((await h.board()).administratorIds, [h.member.member.id]);
  assert.equal((await h.board(h.bystander.token)).self.role, "member");
});

test("audit write failure does not revoke valid credentials, remove a member, consume the join link or advance the board revision", async () => {
  const h = await fixture(), join = (await h.req("POST", "/join-invite", h.owner.token, { revision: await h.revision() })).data;
  const before = await h.board();
  h.failJournal();
  expectError(await h.remove(h.admin.member.id, h.owner.token), 503);
  assert.deepEqual(await h.board(), before);
  assert.equal((await h.board(h.admin.token)).self.role, "admin");
  assert.equal((await h.req("POST", "/join", join.token, { name:"正常成员" })).status, 201);
});
