import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlanDrafts } from "../../src/components/kanban-plan-drafts.mjs";

test("autosave keeps edits made while a previous revision is being written", async () => {
  const writes = [];
  let done;
  const queue = createPlanDrafts({
    async write(id, revision, changes) {
      writes.push({ id, revision, changes });
      if (revision === 0) await new Promise(resolve => { done = resolve; });
      return { nodes: [{ id, revision: revision + 1 }] };
    },
    accept() {}, changed() {},
  });
  queue.edit({ id: "w1d1", revision: 0 }, { title: "草稿", details: "第一栏" });
  const pending = queue.flush("w1d1");
  await Promise.resolve();
  queue.edit({ id: "w1d1", revision: 0 }, { title: "新标题" });
  done();
  assert.equal(await pending, true);
  assert.equal(await queue.flushAll(), true);
  assert.deepEqual(writes, [
    { id: "w1d1", revision: 0, changes: { title: "草稿", details: "第一栏" } },
    { id: "w1d1", revision: 1, changes: { title: "新标题" } },
  ]);
});

test("autosave never overwrites another editor after a conflict without an explicit decision", async () => {
  const writes = [];
  const queue = createPlanDrafts({
    async write(id, revision, changes) {
      writes.push({ revision, changes });
      if (revision === 2) throw Object.assign(new Error("conflict"), { status: 409, code: "PLAN_REVISION_CONFLICT" });
      return { nodes: [{ id, revision: revision + 1 }] };
    },
    accept() {}, changed() {},
  });
  queue.edit({ id: "w2", revision: 2 }, { title: "保留此草稿" });
  assert.equal(await queue.flushAll(), false);
  queue.edit({ id: "w2", revision: 3 }, { details: "补充详情" });
  assert.equal(await queue.flushAll(), false);
  assert.equal(writes.length, 1);
  assert.equal(await queue.rebase("w2", 3), true);
  assert.deepEqual(writes[1], { revision: 3, changes: { title: "保留此草稿", details: "补充详情" } });
  assert.deepEqual(queue.all(), []);
});
