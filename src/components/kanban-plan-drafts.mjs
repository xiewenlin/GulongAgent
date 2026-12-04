// Keep field edits made during an in-flight save separate from its acknowledgement.
// Each node has its own optimistic lock; editing a different branch never replaces it.
export function createPlanDrafts({ write, accept, changed, debounce = 650 }) {
  const entries = new Map();
  const notify = () => changed();
  const schedule = entry => {
    clearTimeout(entry.timer);
    if (!entry.conflict) entry.timer = setTimeout(() => { void flush(entry.id); }, debounce);
  };
  function edit(node, changes) {
    let entry = entries.get(node.id);
    if (!entry) {
      entry = { id: node.id, revision: node.revision, changes: {}, seq: {}, error: "", conflict: false };
      entries.set(node.id, entry);
    }
    for (const [key, value] of Object.entries(changes)) {
      entry.changes[key] = value;
      entry.seq[key] = (entry.seq[key] || 0) + 1;
    }
    if (!entry.conflict) entry.error = "";
    schedule(entry); notify();
  }
  async function flush(id) {
    const entry = entries.get(id);
    if (!entry) return true;
    clearTimeout(entry.timer);
    if (entry.conflict) return false;
    if (entry.promise) {
      if (!await entry.promise) return false;
      return flush(id);
    }
    const snapshot = { ...entry.changes }, versions = { ...entry.seq };
    entry.error = "";
    entry.promise = Promise.resolve().then(async () => {
      try {
        const tree = await write(id, entry.revision, snapshot);
        const saved = tree.nodes.find(n => n.id === id);
        if (!saved) throw Error("invalid response");
        entry.revision = saved.revision;
        for (const key of Object.keys(snapshot)) {
          if (entry.seq[key] === versions[key]) delete entry.changes[key];
        }
        accept(tree);
        if (!Object.keys(entry.changes).length) entries.delete(id);
        return true;
      } catch (error) {
        entry.conflict = error.status === 409 && (!error.code || error.code === "PLAN_REVISION_CONFLICT");
        entry.error = error.detail || (entry.conflict ? "此任务已被其他成员修改。" : "没有保存成功，请检查网络后重试。");
        return false;
      } finally {
        entry.promise = null;
        if (entries.get(id) === entry && !entry.error) schedule(entry);
        notify();
      }
    });
    notify();
    return entry.promise;
  }
  return {
    edit, flush, get: id => entries.get(id), all: () => Array.from(entries.values()),
    flushAll: async () => (await Promise.all(Array.from(entries.keys(), flush))).every(Boolean) && entries.size === 0,
    discard(id) {
      const e = entries.get(id);
      if (e && !e.promise) { clearTimeout(e.timer); entries.delete(id); notify(); }
    },
    rebase(id, revision) {
      const e = entries.get(id);
      if (!e?.conflict || revision <= e.revision) return;
      e.revision = revision; e.conflict = false; e.error = ""; return flush(id);
    },
  };
}
