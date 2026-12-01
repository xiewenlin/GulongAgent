import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildKanbanReport, reportCohorts } from "../../server/kanban-report.js";
import { registerKanbanRoutes } from "../../server/kanban.js";
import { createKanbanMemory } from "../helpers/kanban-memory.mjs";

const { Hono } = createRequire(process.env.KANBAN_TEST_DEPENDENCIES_FROM || import.meta.url)("hono");
const HOUR = 3_600_000;
const base = "/api/kanban/boards";
const month = "2026-12", week = "2026-11-30";
const endpoint = `/plans/report?month=${month}&week=${week}`;

test("report scopes month and full cross-month week by deadline or Shanghai creation day", () => {
  const createdAt = "2026-11-30T16:00:00.000Z";
  const tasks = [
    { id: "at-midnight", createdAt },
    { id: "before-midnight", createdAt: "2026-11-30T15:59:59.999Z" },
    { id: "previous-month", createdAt, dueDate: "2026-11-30" },
    { id: "sunday", createdAt, dueDate: "2026-12-06" },
    { id: "monday", createdAt, dueDate: "2026-12-07" },
    { id: "next-month", createdAt, dueDate: "2027-01-01" },
  ];
  const { cohorts, ids } = reportCohorts(tasks, month, week);
  assert.deepEqual(cohorts.month.map(row => row.id), ["at-midnight", "sunday", "monday"]);
  assert.deepEqual(cohorts.week.map(row => row.id), ["at-midnight", "before-midnight", "previous-month", "sunday"]);
  assert.equal(ids.length, 5);
});

test("time in lane, cycle and lead derive from status transitions; missing journals stay explicitly unknown", () => {
  const t = Date.parse("2026-11-30T15:00:00.000Z");
  const at = hours => new Date(t + hours * HOUR);
  const tasks = [
    { id: "closed", title: "已完成返工项", assigneeId: "me", status: "done", progress: 95,
      createdAt: at(0).toISOString(), dueDate: "2026-12-02" },
    { id: "working", title: "执行中", status: "doing", progress: 25,
      createdAt: at(1).toISOString(), dueDate: "2026-12-01" },
    { id: "unknown", title: "早期记录缺失", status: "todo", progress: 0,
      createdAt: at(10).toISOString(), updatedAt: at(18).toISOString(), dueDate: "2026-12-06" },
  ];
  const event = (taskId, h, status, revision) => ({ taskId, at: at(h), revision, task: { status } });
  const rows = [
    event("closed", 0, "todo", 1), event("closed", 2, "doing", 2), event("closed", 3, "doing", 3),
    event("closed", 5, "done", 4), event("closed", 20, "todo", 5), event("closed", 25, "doing", 6),
    event("closed", 27, "done", 7), event("closed", 29, "done", 8),
    event("working", 1, "todo", 2), event("working", 10, "doing", 4),
    // First edit is not a substitute for the missing creation snapshot.
    event("unknown", 18, "todo", 5),
  ];
  const report = buildKanbanReport({ period: reportCohorts(tasks, month, week), members: [{ id: "me", name: "队员" }],
    rows, asOf: at(30) });
  assert.equal(report.asOf, at(30).toISOString());
  assert.deepEqual(
    [report.month.total, report.month.completed, report.month.doing, report.month.todo, report.month.overdue,
      report.month.completion, report.month.progress, report.month.history],
    [3, 1, 1, 1, 1, 33, 40, "partial"]);
  assert.deepEqual(report.month.timing, {
    tracked: 2, missing: 1, waitingMs: 16 * HOUR, workingMs: 25 * HOUR,
    medianCycleMs: 25 * HOUR, medianLeadMs: 27 * HOUR, cycleSamples: 1,
  });
  assert.deepEqual(report.month.slow, [
    { id: "working", title: "执行中", assigneeName: "", status: "doing", waitingMs: 9 * HOUR,
      workingMs: 20 * HOUR, cycleMs: null, leadMs: null, createdAt: at(1).toISOString(),
      startedAt: at(10).toISOString(), completedAt: null, lastChangedAt: at(10).toISOString() },
    { id: "closed", title: "已完成返工项", assigneeName: "队员", status: "done", waitingMs: 7 * HOUR,
      workingMs: 5 * HOUR, cycleMs: 25 * HOUR, leadMs: 27 * HOUR, createdAt: at(0).toISOString(),
      startedAt: at(2).toISOString(), completedAt: at(27).toISOString(), lastChangedAt: at(27).toISOString() },
  ]);
  assert.deepEqual(report.week.trend, [
    { date: "2026-11-30", todo: 1, doing: 0, done: 0, unknown: 0 },
    { date: "2026-12-01", todo: 1, doing: 1, done: 0, unknown: 1 },
    { date: "2026-12-02", todo: 0, doing: 1, done: 1, unknown: 1 },
  ]);
  assert.deepEqual(report.month.trend, report.week.trend.slice(1));
});

test("direct completion has no guessed cycle time; empty and truncated results are distinct from zero", () => {
  const createdAt = "2026-12-01T00:00:00.000Z";
  const tasks = [{ id: "task", status: "done", createdAt, dueDate: "2026-12-02", title: "直接完成" }];
  const period = reportCohorts(tasks, month, week);
  const rows = [
    { at: new Date(createdAt), taskId: "task", revision: 2, task: { status: "todo" } },
    { at: new Date(createdAt), taskId: "task", revision: 3, task: { status: "done" } },
  ].reverse();
  const asOf = new Date("2026-12-02T00:00:00.000Z");
  const complete = buildKanbanReport({ period, members: [], rows, asOf }).month;
  assert.equal(complete.history, "complete");
  assert.equal(complete.timing.medianCycleMs, null);
  assert.equal(complete.timing.medianLeadMs, 0);
  assert.equal(complete.timing.workingMs, 0);
  assert.equal(complete.slow[0].startedAt, null);
  assert.equal(complete.slow[0].completedAt, createdAt);
  assert.equal(complete.trend[0].done, 1, "same timestamps are ordered by board revision");
  for (const quality of ["truncated", "unavailable"]) {
    const fallback = buildKanbanReport({ period, members: [], rows, asOf, quality }).month;
    assert.equal(fallback.history, quality);
    assert.equal(fallback.completion, 100);
    assert.equal(fallback.timing.waitingMs, null);
    assert.equal(fallback.timing.missing, 1);
    assert.deepEqual(fallback.trend, []);
    assert.deepEqual(fallback.slow, []);
  }
  const empty = buildKanbanReport({ period: reportCohorts([], month, week), members: [], rows: [], asOf }).month;
  assert.equal(empty.total, 0);
  assert.equal(empty.completion, null);
  assert.equal(empty.progress, null);
});

function setup() {
  const app = new Hono();
  let time = new Date("2026-12-01T01:00:00.000Z"), queryMode = "normal";
  const { deps, collections } = createKanbanMemory({ now: () => time });
  const getCollection = async name => {
    const collection = await deps.getCollection(name);
    if (name !== "kanbanTaskEvents") return collection;
    return { ...collection, find(query, options) {
      if (queryMode === "normal") return collection.find(query, options);
      if (queryMode === "failure") throw Error("simulated read deadline");
      return { sort: () => ({ limit: n => ({ toArray: async () => Array(n) }) }) };
    } };
  };
  registerKanbanRoutes(app, { ...deps, getCollection });
  async function req(method, path, token, body) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }) };
    const response = await app.request("https://kanban.test" + path,
      { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  async function team(teamName) {
    const { status, body } = await req("POST", base, null, { teamName, ownerName: "负责人" });
    assert.equal(status, 201);
    return { id: body.boardId, path: base + "/" + body.boardId, token: body.token };
  }
  return { req, team, collections, setClock: utc => { time = new Date(utc); },
    setQuery: mode => { queryMode = mode; } };
}

test("plan report is private, board scoped, revision fenced, and keeps status when the journal exceeds limits", async () => {
  const { team, req, collections, setClock, setQuery } = setup();
  const first = await team("报告团队"), other = await team("其他团队");
  const { body: { task } } = await req("POST", first.path + "/tasks", first.token,
    { title: "正常任务", revision: 1, dueDate: "2026-12-03" });
  await req("POST", other.path + "/tasks", other.token, { title: "另一团队私密任务", revision: 1 });
  setClock("2026-12-02T01:00:00.000Z");
  await req("PATCH", first.path + "/tasks/" + task.id, first.token, { revision: 2, status: "doing", progress: 60 });
  // A later snapshot exists in the journal but was not part of the read board's
  // revision. It must not contaminate the new report or mark history invalid.
  collections.kanbanTaskEvents.set("later", { _id: "later", boardId: first.id, taskId: task.id, revision: 4,
    at: new Date("2026-12-02T01:00:00.000Z"), task: { status: "done" } });
  for (const token of [null, other.token]) {
    assert.equal((await req("GET", first.path + endpoint, token)).status, 404);
  }
  assert.equal((await req("GET", first.path + "/plans/report?month=2026-12&week=2026-12-01", first.token)).status, 400);
  const response = await req("GET", first.path + endpoint, first.token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.body.month.total, 1);
  assert.equal(response.body.month.doing, 1);
  assert.equal(response.body.month.progress, 60);
  assert.equal(response.body.month.history, "complete");
  assert.equal(response.body.month.timing.waitingMs, 24 * HOUR);
  assert.equal(response.body.week.timing.workingMs, 0);
  assert.ok(!JSON.stringify(response.body).includes("另一团队私密任务"));
  for (const [mode, history] of [["overflow", "truncated"], ["failure", "unavailable"]]) {
    setQuery(mode);
    const result = await req("GET", first.path + endpoint, first.token);
    assert.equal(result.body.month.doing, 1);
    assert.equal(result.body.month.history, history);
    assert.equal(result.body.month.timing.waitingMs, null);
    assert.deepEqual(result.body.month.trend, []);
  }
});
