import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { registerKanbanRoutes } from "../../server/kanban.js";
import { createKanbanMemory } from "../helpers/kanban-memory.mjs";

const { Hono } = createRequire(process.env.KANBAN_TEST_DEPENDENCIES_FROM || import.meta.url)("hono");
const root = "/api/kanban/boards", current = "/plan-tree/2026-12", next = "/plan-tree/2027-01";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE7AAAAAASUVORK5CYII=";
async function setup() {
  let t = Date.parse("2026-12-04T10:00:00Z");
  const store = createKanbanMemory({ now: () => new Date(t) }), app = new Hono();
  registerKanbanRoutes(app, store.deps);
  async function request(method, path, token, body) {
    const r = await app.request("https://kanban.test" + path, { method,
      headers: { ...(token && { authorization: "Bearer " + token }), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: r.status, headers: r.headers, data: r.headers.get("content-type")?.startsWith("image/") ?
      Buffer.from(await r.arrayBuffer()) : await r.json() };
  }
  const create = async () => (await request("POST", root, "", { teamName: "树", ownerName: "创建者" })).data;
  const team = await create(), other = await create(), path = root + "/" + team.boardId;
  const add = async (name, revision) => (await request("POST", path + "/members", team.token, { name, revision })).data;
  const admin = await add("第二人", 1), member = await add("第三人", 2);
  const get = (suffix, token = team.token) => request("GET", path + suffix, token);
  const patch = (slot, revision, changes, token = team.token, period = current) =>
    request("PATCH", path + period + "/" + slot, token, { revision, changes });
  const ack = (asOf, token = team.token) => request("POST", path + "/plan-alerts/read-all", token, { asOf });
  return { ...store, team, admin, member, other, request, path, patch, get, ack, advance: (m = 1) => { t += m; } };
}
const node = (r, id) => r.data.nodes.find(n => n.id === id);

test("assigned month, week and day project once into the shared board; edits, reassignments and lanes stay synchronized", async () => {
  const h=await setup(), admin=h.admin.member.id, member=h.member.member.id;
  const list = token=>h.get("/plan-board-tasks",token);
  const transition=(id,revision,from,to,token)=>h.request("PATCH",h.path+current+"/"+id,token,{revision,transition:{from,to}});
  assert.deepEqual((await list()).data,{tasks:[],nextBefore:null});
  assert.equal((await list(h.other.token)).status,404);
  const startAt="2026-12-04T11:00:00.000Z",dueAt="2026-12-05T09:30:00.000Z";
  await h.patch("month",0,{title:"月目标",ownerId:admin});
  await h.patch("w2",0,{title:"周工作",executorIds:[member]});
  await h.patch("w2d6",0,{title:"日计划",details:"交付验收",startAt,dueAt,ownerId:member,executorIds:[admin,member]});
  await h.patch("w2d7",0,{title:"未分派"});
  const cards=(await list(h.member.token)).data.tasks;
  assert.deepEqual(cards.map(c=>c.nodeId),["month","w2","w2d6"]);
  const day=cards[2];
  assert.deepEqual([day.status,day.startAt,day.dueAt,day.ownerId,day.executorIds],["todo",startAt,dueAt,member,[admin,member]]);
  assert.equal(day.id,"plan:2026-12:w2d6");
  assert.equal((await transition("month",1,"todo","doing",h.member.token)).status,403);
  assert.equal((await transition("w2",1,"todo","done",h.member.token)).data.code,"PLAN_CHILD_PROGRESS");
  assert.equal((await transition("w2d6",1,"todo","doing",h.member.token)).status,200);
  assert.equal((await list()).data.tasks.find(n=>n.id===day.id).status,"doing");
  assert.equal((await transition("w2d6",1,"doing","done",h.admin.token)).data.code,"PLAN_REVISION_CONFLICT");
  assert.equal((await transition("w2d6",2,"doing","done",h.admin.token)).status,200);
  assert.equal(node(await h.get(current),"w2d6").progress,100);
  await h.patch("w2d6",3,{title:"改派的日计划",ownerId:admin,executorIds:[]});
  assert.equal((await list()).data.tasks.find(n=>n.id===day.id).ownerId,admin);
  assert.equal((await transition("w2d6",4,"done","todo",h.member.token)).status,403);
  await h.patch("w2d6",4,{ownerId:""});
  assert.ok(!(await list()).data.tasks.some(n=>n.id===day.id));
  assert.equal(node(await h.get(current),"w2d6").details,"交付验收");
  assert.equal((await h.get("")).data.board.tasks.length,0);
  assert.equal((await h.get("/plan-board-tasks?before=bad")).status,400);
});

test("older assigned modules are accessible by a stable non-overlapping month cursor",async()=>{
  const h=await setup();
  for(const month of ["2025-12",...Array.from({length:12},(_,i)=>"2026-"+String(i+1).padStart(2,"0"))])
    assert.equal((await h.patch("month",0,{ownerId:h.member.member.id},h.team.token,"/plan-tree/"+month)).status,200);
  const first=(await h.get("/plan-board-tasks")).data;
  assert.equal(first.tasks.length,12);
  assert.equal(first.nextBefore,"2026-01");
  const second=(await h.get("/plan-board-tasks?before="+first.nextBefore)).data;
  assert.deepEqual(second.tasks.map(t=>t.id),["plan:2025-12:month"]);
  assert.equal(second.nextBefore,null);
});

test("monthly tree has 1/4/28 stable slots across years; reading or editing it never migrates existing grouped plans", async () => {
  const h = await setup();
  const legacy = await h.request("PUT", h.path + "/plans/monthly", h.team.token, { month: "2026-12", revision: 0,
    items: [{ title: "旧目标", body: "历史正文" }] });
  assert.equal(legacy.status, 200);
  const initial = await h.get(current);
  assert.equal(initial.status, 200); assert.equal(initial.data.nodes.length, 33);
  assert.equal(initial.data.nodes.filter(n => n.parentId === "month").length, 4);
  for (let w = 1; w <= 4; w++) assert.deepEqual(initial.data.nodes.filter(n => n.parentId === "w" + w).map(n => n.id),
    [1,2,3,4,5,6,7].map(day => "w" + w + "d" + day));
  assert.equal(initial.headers.get("cache-control"), "private, no-store");
  assert.equal(h.collections.kanbanTrees.size, 0);
  assert.equal((await h.patch("month", 0, { title: "经营计划" })).status, 200);
  await h.patch("w4d5", 0, { title: "原周五模块", progress: 100 });
  assert.equal((await h.patch("w4d6", 0, { title: "周六准备", progress: 20 })).status, 200);
  assert.equal((await h.patch("w4d7", 0, { title: "周日收尾", progress: 0 })).status, 200);
  const withWeekend = await h.get(current);
  assert.equal(node(withWeekend, "w4d5").title, "原周五模块");
  assert.equal(node(withWeekend, "w4d7").title, "周日收尾");
  assert.equal(node(withWeekend, "w4").effectiveProgress, 40);
  assert.equal(node(withWeekend, "month").effectiveProgress, 40);
  assert.equal(node(await h.get(next), "month").title, "");
  assert.equal((await h.get("/plans?month=2026-12&week=2026-12-07")).data.monthly.items[0].body, "历史正文");
  assert.equal((await h.get(current, h.other.token)).status, 404);
  assert.equal((await h.get(current, "")).status, 404);
  assert.equal((await h.patch("w5d1", 0, { title: "无效" })).status, 404);
  assert.equal((await h.get("/plan-tree/2026-13")).status, 400);
});

test("different nodes save independently; same-node stale revision conflicts, and journal failure rolls back", async () => {
  const h = await setup();
  const writes = await Promise.all(["w3d1", "w3d2"].map((id,i) => h.patch(id, 0, { title: "任务" + i, progress: i * 50 })));
  assert.deepEqual(writes.map(r=>r.status), [200,200]);
  let r = await h.get(current);
  assert.equal(node(r, "w3").effectiveProgress, 25);
  assert.equal(node(r, "month").effectiveProgress, 25);
  r = await h.patch("w4d5", 0, { position: { x: 30, y: -42 } });
  assert.equal(node(r, "w4d5").active, false); assert.equal(node(r, "month").effectiveProgress, 25);
  const collision = await Promise.all([10, 20].map(progress => h.patch("w3d1", 1, { progress })));
  assert.deepEqual(collision.map(x=>x.status).sort(), [200,409]);
  assert.equal(collision.find(x=>x.status===409).data.code, "PLAN_REVISION_CONFLICT");
  h.failJournal();
  assert.equal((await h.patch("w2", 0, { title: "不应入库", dueAt: "2026-11-01T12:00:00Z" })).status, 503);
  assert.equal(node(await h.get(current), "w2").revision, 0);
  assert.equal((await h.get("/plan-alerts")).data.count, 0);
});

test("team-scoped assignments: managers assign many collaborators and exactly one owner; only authorized participants can edit", async () => {
  const h = await setup(), member = h.member.member.id;
  assert.equal((await h.patch("w2", 0, { title: "非本人" }, h.member.token)).status, 403);
  let r = await h.patch("w2", 0, { title: "双人协作", ownerId: h.admin.member.id, executorIds: [h.admin.member.id, member] }, h.admin.token);
  assert.equal(r.status, 200); assert.equal(node(await h.get(current, h.member.token), "w2").canEdit, true);
  assert.equal((await h.patch("w2", 1, { progress: 25, details: "执行人同步" }, h.member.token)).status, 200);
  assert.equal((await h.patch("w2", 2, { ownerId: member }, h.member.token)).status, 403);
  for (const bad of [{ ownerId: [member] }, { executorIds: [member, member] }, { ownerId: h.other.boardId },
    { dueAt: "2026-02-30T14:00Z" }, {startAt: "2026-12-04T15:00Z", dueAt:"2026-12-04T12:00Z"}]) {
    assert.equal((await h.patch("w2", 2, bad)).status, 400);
  }
  assert.equal((await h.patch("w2", 2, { executorIds: [] })).status, 200);
  assert.equal((await h.patch("w2", 3, { progress: 50 }, h.member.token)).status, 403);
});

test("image attachment bytes are private, checked, fenced to node and reclaimed on removal; links are passive web URLs", async () => {
  const h = await setup(), file = { type: "image", name: "海报", data: "data:image/png;base64," + png };
  const link = { type: "link", name: "网盘", url: "https://example.test/s/123" };
  let r = await h.patch("month", 0, { attachments: [file, link] });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.data).includes(png));
  const image = node(r,"month").attachments[0], endpoint = current + "/month/images/" + image.id;
  r = await h.get(endpoint, h.member.token); assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png"); assert.equal(r.data.toString("base64"), png);
  assert.equal((await h.get(endpoint, h.other.token)).status, 404);
  assert.equal((await h.get(current + "/w1/images/" + image.id)).status, 404);
  assert.equal((await h.patch("w1", 0, { attachments: [image] })).status, 400);
  assert.equal((await h.patch("month", 1, { attachments: [{ ...link, url: "javascript:void(0)" }] })).status, 400);
  assert.equal((await h.patch("month", 1, { attachments: [{ ...file, data: "data:image/png;base64,Y29kZQ==" }] })).status, 400);
  r = await h.patch("month", 1, { attachments: [image] });
  assert.equal(r.status, 200); assert.equal((await h.get(endpoint)).status, 200);
  assert.equal((await h.patch("month", 2, { attachments: [] })).status, 200);
  assert.equal((await h.get(endpoint)).status, 404);
  assert.equal(h.collections.kanbanBoards.get(h.team.boardId).planTreeImageBytes, 0);
});

test("overdue alerts cover previous months, honor the member's read cursor and roll up parents on completion/reopening", async () => {
  const h = await setup(), dueAt = "2026-12-01T08:00:00Z", later = "2026-12-04T11:00:00Z";
  await h.patch("month", 0, { title:"总目标", dueAt });
  await h.patch("w1d1", 0, { title:"周一执行", dueAt });
  await h.patch("w1", 0, { title:"周目标", dueAt });
  await h.patch("w1", 0, { title:"下一期", dueAt: later }, h.team.token, next);
  let inbox = (await h.get("/plan-alerts")).data;
  assert.equal(inbox.count, 3);
  assert.equal((await h.ack(inbox.asOf)).status, 200);
  assert.equal((await h.get("/plan-alerts")).data.count, 0);
  assert.equal((await h.get("/plan-alerts", h.member.token)).data.count, 3);
  assert.equal((await h.get("/plan-alerts", h.other.token)).status, 404);
  assert.equal((await h.ack("2099-01-01T00:00:00Z")).status, 400);
  h.advance(3600001);
  inbox = (await h.get("/plan-alerts")).data;
  assert.equal(inbox.count, 1); assert.equal(inbox.items[0].month, "2027-01");
  await h.patch("w1d1", 1, { progress:100 });
  assert.equal((await h.get("/plan-alerts", h.member.token)).data.count, 1);
  h.advance(); await h.patch("w1d1", 2, { progress:10 });
  assert.equal((await h.get("/plan-alerts")).data.count, 4);
});
