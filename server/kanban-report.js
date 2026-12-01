const DAY = 86_400_000;
const SHANGHAI = 8 * 3_600_000;
const LANES = new Set(["todo", "doing", "done"]);
const dayStart = date => Date.parse(date + "T00:00:00.000Z");
const dateISO = millis => new Date(millis).toISOString().slice(0, 10);
const median = values => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : Math.round((ordered[mid - 1] + ordered[mid]) / 2);
};

// The plans are prose, not a join table. The current deadline (or original
// Shanghai creation day for undated tasks) is the explicit reporting proxy.
export function reportCohorts(tasks, month, week) {
  const monthStart = dayStart(month + "-01");
  const monthEnd = new Date(monthStart);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1);
  const weekStart = dayStart(week), weekEnd = weekStart + 7 * DAY;
  const cohorts = { month: [], week: [] };
  for (const task of tasks) {
    const created = Date.parse(task.createdAt);
    const date = task.dueDate ? dayStart(task.dueDate)
      : Number.isFinite(created) ? Math.floor((created + SHANGHAI) / DAY) * DAY : NaN;
    if (date >= monthStart && date < monthEnd.getTime()) cohorts.month.push(task);
    // A cross-month reporting week is the full Monday–Sunday interval.
    if (date >= weekStart && date < weekEnd) cohorts.week.push(task);
  }
  return { cohorts, intervals: {
    month: [monthStart, monthEnd.getTime()],
    week: [weekStart, weekEnd],
  }, ids: [...new Set([...cohorts.month, ...cohorts.week].map(task => task.id))] };
}

function recordedFlow(task, rows, asOf) {
  const created = Date.parse(task.createdAt);
  if (!Number.isFinite(created) || !rows?.length || rows[0].at !== created) return null;
  const entries = [];
  for (const row of rows) {
    if (!LANES.has(row.status) || !Number.isFinite(row.at) || row.at < created || row.at > asOf) return null;
    const prior = entries.at(-1);
    if (prior && row.at < prior.at) return null;
    // A title/progress/assignee edit is not a status change.
    if (prior?.status !== row.status) entries.push(row);
  }
  const last = entries.at(-1);
  if (!last || last.status !== task.status) return null;
  let waitingMs = 0, workingMs = 0;
  for (const [index, entry] of entries.entries()) {
    const until = entries[index + 1]?.at ?? asOf;
    if (entry.status === "todo") waitingMs += until - entry.at;
    if (entry.status === "doing") workingMs += until - entry.at;
  }
  const firstDoing = entries.find(entry => entry.status === "doing");
  const isDone = last.status === "done";
  return { entries, waitingMs, workingMs,
    cycleMs: isDone && firstDoing ? last.at - firstDoing.at : null,
    leadMs: isDone ? last.at - created : null,
    createdAt: new Date(created).toISOString(),
    startedAt: firstDoing ? new Date(firstDoing.at).toISOString() : null,
    completedAt: isDone ? new Date(last.at).toISOString() : null,
    lastChangedAt: new Date(last.at).toISOString(),
  };
}

function dailyStates(tasks, flows, interval, asOf) {
  const [start, end] = interval, points = [];
  const shanghaiToday = Math.floor((asOf + SHANGHAI) / DAY) * DAY;
  for (let day = start; day < end && day <= shanghaiToday; day += DAY) {
    points.push({ date: dateISO(day), until: Math.min(day + DAY - SHANGHAI - 1, asOf),
      todo: 0, doing: 0, done: 0, unknown: 0 });
  }
  for (const task of tasks) {
    const flow = flows.get(task.id), created = Date.parse(task.createdAt);
    let cursor = -1;
    for (const point of points) {
      if (Number.isFinite(created) && created > point.until) continue;
      if (!flow) { point.unknown += 1; continue; }
      while (flow.entries[cursor + 1]?.at <= point.until) cursor++;
      if (cursor >= 0) point[flow.entries[cursor].status] += 1;
    }
  }
  return points.map(({ until, ...point }) => point);
}

function summarize(tasks, flows, names, window, asOf, quality) {
  const total = tasks.length, completed = tasks.filter(task => task.status === "done").length;
  const shanghaiDate = dateISO(asOf + SHANGHAI);
  const rows = tasks.flatMap(task => {
    const flow = flows.get(task.id);
    if (!flow) return [];
    const { waitingMs, workingMs, cycleMs, leadMs, createdAt, startedAt, completedAt, lastChangedAt } = flow;
    return [{ id: task.id, title: task.title, assigneeName: names.get(task.assigneeId) || "",
      status: task.status, waitingMs, workingMs, cycleMs, leadMs, createdAt, startedAt, completedAt, lastChangedAt }];
  });
  const cycle = rows.flatMap(row => row.cycleMs === null ? [] : [row.cycleMs]);
  const lead = rows.flatMap(row => row.leadMs === null ? [] : [row.leadMs]);
  const hasJournal = quality === "observed";
  return {
    total, completed,
    doing: tasks.filter(task => task.status === "doing").length,
    todo: tasks.filter(task => task.status === "todo").length,
    overdue: tasks.filter(task => task.status !== "done" && task.dueDate && task.dueDate < shanghaiDate).length,
    completion: total ? Math.round(completed * 100 / total) : null,
    progress: total ? Math.round(tasks.reduce((sum, task) => sum + (
      Number.isInteger(task.progress) && task.progress >= 0 && task.progress <= 100
        ? task.progress : task.status === "done" ? 100 : 0), 0) / total) : null,
    history: !total ? "complete" : hasJournal ? (rows.length === total ? "complete" : "partial") : quality,
    trend: hasJournal && total ? dailyStates(tasks, flows, window, asOf) : [],
    timing: {
      tracked: rows.length, missing: total - rows.length,
      waitingMs: rows.length ? rows.reduce((sum, row) => sum + row.waitingMs, 0) : null,
      workingMs: rows.length ? rows.reduce((sum, row) => sum + row.workingMs, 0) : null,
      medianCycleMs: median(cycle), medianLeadMs: median(lead), cycleSamples: cycle.length,
    },
    slow: rows.sort((a, b) => (b.waitingMs + b.workingMs) - (a.waitingMs + a.workingMs) ||
      a.id.localeCompare(b.id)).slice(0, 8),
  };
}

// A status journal is authoritative for stage time; the board snapshot is
// authoritative for the visible cohort and current counts. Never infer a
// transition from updatedAt, a missing creation record, or a cut query.
export function buildKanbanReport({ period, members, rows, quality = "observed", asOf }) {
  const snapshot = asOf.getTime(), events = new Map(), flows = new Map();
  if (quality === "observed") {
    for (const row of rows) {
      if (!events.has(row.taskId)) events.set(row.taskId, []);
      events.get(row.taskId).push({ at: row.at instanceof Date ? row.at.getTime() : Date.parse(row.at),
        status: row.task?.status, revision: row.revision });
    }
    for (const task of [...period.cohorts.month, ...period.cohorts.week]) {
      if (flows.has(task.id)) continue;
      const chronological = events.get(task.id)?.sort((a, b) => a.at - b.at || a.revision - b.revision);
      flows.set(task.id, recordedFlow(task, chronological, snapshot));
    }
  }
  const names = new Map(members.map(member => [member.id, member.name]));
  return { asOf: asOf.toISOString(),
    month: summarize(period.cohorts.month, flows, names, period.intervals.month, snapshot, quality),
    week: summarize(period.cohorts.week, flows, names, period.intervals.week, snapshot, quality),
  };
}
