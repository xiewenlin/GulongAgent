import assert from "node:assert/strict";

// Used only by unit tests and the explicitly loopback-only QA entry point.
// This adapter has no filesystem/network/database dependencies.
export function createKanbanMemory({ now = () => new Date() } = {}) {
  const collections = Object.fromEntries(["kanbanBoards", "kanbanTaskEvents", "kanbanPlans", "kanbanPlanEvents",
    "kanbanRecoveryEvents", "kanbanTrees", "kanbanTreeImages", "kanbanTreeAlerts"].map(name => [name, new Map()]));
  const limits = new Map();
  let lane = Promise.resolve(), failEvent = false;
  const matches = (doc, query) => Object.entries(query).every(([k, v]) =>
    k === "$or" ? v.some(condition => matches(doc, condition)) :
      k === "members.tokenHash" ? doc.members?.some((m) => m.tokenHash === v) :
      k === "members.login.tokenHash" ? doc.members?.some((m) => m.login?.tokenHash === v) :
      k === "joinInvite.tokenHash" ? doc.joinInvite?.tokenHash === v :
      k === "month" && typeof v === "object" ? doc.month < v.$lt :
      k === "alarmAt" && typeof v === "object" ? doc.alarmAt > v.$gt && doc.alarmAt <= v.$lte : doc[k] === v);
  const deps = {
    now, fingerprintIp: () => "memory-client",
    isTrustedBrowserRequest: (c) => !c.req.header("origin") || c.req.header("origin") === new URL(c.req.url).origin,
    async enforceRateLimit(key, { limit, windowMs }) {
      const t = now().getTime(), entry = limits.get(key);
      const bucket = Math.floor(t / windowMs);
      const n = entry?.bucket === bucket ? entry.n + 1 : 1;
      limits.set(key, { bucket, n }); return { allowed: n <= limit };
    },
    transaction(fn) {
      const run = lane.then(async () => {
        // Stage just the touched documents. Readers never see an uncommitted update,
        // and concurrent single-document board creations are not lost on commit.
        const pending = Object.fromEntries(Object.keys(collections).map(name => [name, new Map()]));
        const result = await fn({ pending });
        for (const [name, changes] of Object.entries(pending)) {
          for (const [id, doc] of changes) {
            if (doc === null) { collections[name].delete(id); continue; }
            const appearances = name === "kanbanBoards" && collections[name].get(id)?.appearances;
            collections[name].set(id, appearances ? { ...doc, appearances } : doc);
          }
        }
        return result;
      });
      lane = run.catch(() => {});
      return run;
    },
    async getCollection(name) {
      assert.ok(Object.hasOwn(collections, name));
      const read = (id, opts) => opts?.session?.pending[name].has(id) ? opts.session.pending[name].get(id) : collections[name].get(id);
      const write = (doc, opts) => (opts?.session?.pending[name] ?? collections[name]).set(doc._id, structuredClone(doc));
      return {
        async createIndex() { return "memory-index"; },
        async countDocuments(query) { return [...collections[name].values()].filter(row => matches(row, query)).length; },
        async deleteOne(query, opts) {
          assert.ok(opts?.session?.pending);
          const doc = read(query._id, opts);
          if (!doc || !matches(doc, query)) return { deletedCount: 0 };
          opts.session.pending[name].set(doc._id, null); return { deletedCount: 1 };
        },
        async findOne(query, opts) {
          const doc = read(query._id, opts);
          return doc && matches(doc, query) ? structuredClone(doc) : null;
        },
        async insertOne(doc, opts) {
          if (name === "kanbanTaskEvents" || name === "kanbanPlanEvents" || name === "kanbanRecoveryEvents") {
            assert.ok(opts?.session?.pending); if (failEvent) throw Error("injected journal failure");
          }
          assert.ok(!read(doc._id, opts)); write(doc, opts);
        },
        async insertMany(docs, opts) {
          assert.ok(name === "kanbanTaskEvents" && opts?.session?.pending);
          for (const [index, doc] of docs.entries()) {
            if (failEvent && index === docs.length - 1) throw Error("injected batch journal failure");
            assert.ok(!read(doc._id, opts)); write(doc, opts);
          }
        },
        async updateOne(query, update, opts) {
          const doc = read(query._id, opts);
          if (!doc || !matches(doc, query)) return { matchedCount: 0 };
          if (!opts?.session?.pending) {
            const keys = Object.keys(update.$set);
            assert.ok(keys.length === 1 && /^appearances\.[0-9a-f-]+$/.test(keys[0]));
            const memberId = keys[0].split(".")[1];
            assert.ok(doc.members.some(m => m.id === memberId && matches({ members: [m] }, { $or: query.$or })));
            write({ ...doc, appearances: { ...doc.appearances, [memberId]: update.$set[keys[0]] } }, opts);
            return { matchedCount: 1 };
          }
          write({ ...doc, ...update.$set }, opts); return { matchedCount: 1 };
        },
        find(query, options) {
          if (name === "kanbanTrees") return { sort(order) {
            assert.deepEqual(order,{month:-1});
            return { limit(n) { return { toArray: async () => [...collections[name].values()]
              .filter(row=>matches(row,query)).sort((a,b)=>b.month.localeCompare(a.month)).slice(0,n).map(row=>structuredClone(row)) }; } };
          } };
          if (name === "kanbanTreeAlerts") return { sort(order) {
            assert.deepEqual(order, { alarmAt: -1, _id: 1 });
            return { limit(n) { return { toArray: async () => [...collections[name].values()].filter(row => matches(row, query))
              .sort((a,b) => b.alarmAt.localeCompare(a.alarmAt) || a._id.localeCompare(b._id)).slice(0,n) }; } };
          } };
          if (name === "kanbanTaskEvents" && Array.isArray(query.taskId?.$in)) {
            assert.deepEqual(options.projection, { _id: 0, taskId: 1, at: 1, revision: 1, "task.status": 1 });
            assert.ok(query.boardId && query.at.$lte instanceof Date && Number.isSafeInteger(query.revision.$lte));
            const ids = new Set(query.taskId.$in);
            return { sort(ordering) {
              assert.deepEqual(ordering, { taskId: 1, at: 1, revision: 1 });
              return { limit(n) { return { toArray: async () => [...collections[name].values()]
                .filter(row => row.boardId === query.boardId && ids.has(row.taskId) &&
                  row.at <= query.at.$lte && row.revision <= query.revision.$lte)
                .sort((a, b) => a.taskId.localeCompare(b.taskId) || a.at - b.at || a.revision - b.revision).slice(0, n)
                .map(row => ({ taskId: row.taskId, at: row.at, revision: row.revision, task: { status: row.task.status } })) }; } };
            } };
          }
          return { sort() { return { limit(n) { return { toArray: async () => [...collections[name].values()]
            .filter(row => matches(row, query)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b._id.localeCompare(a._id)).slice(0, n) }; } }; } };
        },
        aggregate(pipeline) {
          const [{ $match }, sort, group, replace, finalSort] = pipeline;
          assert.deepEqual(sort, { $sort: { at: -1, revision: -1 } });
          assert.deepEqual(group, { $group: { _id: "$taskId", task: { $first: "$task" } } });
          assert.deepEqual(replace, { $replaceRoot: { newRoot: "$task" } });
          assert.deepEqual(finalSort, { $sort: { createdAt: 1, id: 1 } });
          const events = [...collections[name].values()].filter((e) => e.boardId === $match.boardId && e.at < $match.at.$lt)
            .sort((a, b) => b.at - a.at || b.revision - a.revision);
          const tasks = new Map();
          for (const e of events) if (!tasks.has(e.taskId)) tasks.set(e.taskId, e.task);
          return { toArray: async () => [...tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) };
        },
      };
    },
  };
  return { collections, deps, failJournal: () => { failEvent = true; } };
}
