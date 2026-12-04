import { randomUUID } from "node:crypto";

// Stable slot IDs do not depend on locale or ISO calendar-week boundaries.
const slots = [{ id: "month", parentId: null }];
for (let week = 1; week <= 4; week++) {
  const parentId = "w" + week;
  slots.push({ id: parentId, parentId: "month" });
  for (let d = 1; d <= 7; d++) slots.push({ id: parentId + "d" + d, parentId });
}
const allowed = new Set(slots.map(s => s.id));
const editable = ["title", "details", "startAt", "dueAt", "ownerId", "executorIds", "progress", "position", "attachments"];
const MiB = 1024 * 1024;
const blank = () => ({ title: "", details: "", startAt: "", dueAt: "", ownerId: "", executorIds: [],
  attachments: [], progress: 0, position: null, revision: 0 });
const assigned = (node, id) => node.ownerId === id || node.executorIds.includes(id);
const treeKey = (board, month) => board + ":" + month;
const lane = n => n.effectiveProgress === 100 ? "done" : n.started || n.effectiveProgress > 0 ? "doing" : "todo";
const withTree = (stored, self, canManage) => {
  const nodes = slots.map(slot => {
    const item = stored?.nodes?.[slot.id] ?? blank();
    return { ...slot, ...item, canEdit: canManage || assigned(item, self.id) };
  });
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i], children = nodes.filter(c => c.parentId === n.id && c.active);
    n.active = Boolean(n.title || n.details || n.startAt || n.dueAt || n.ownerId || n.executorIds.length ||
      n.attachments.length || n.progress || children.length);
    n.effectiveProgress = children.length ? Math.round(children.reduce((s, c) => s + c.effectiveProgress, 0) / children.length) : n.progress;
    // Rounding a group to 100 must not mark an unfinished child as complete.
    if (children.some(c => c.effectiveProgress < 100)) n.effectiveProgress = Math.min(99, n.effectiveProgress);
  }
  return nodes;
};
const isoTime = (value, fail) => {
  if (value === "") return "";
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  const date = match && new Date(value), civil = match && new Date(match[1] + "T00:00:00Z");
  if (!date || !Number.isFinite(+date) || !Number.isFinite(+civil) || civil.toISOString().slice(0, 10) !== match[1])
    fail("INVALID_PLAN_TIME", "请设置有效的日期、时间和时区");
  return date.toISOString();
};
const sniff = (buf, mime) => ({
  "image/png": buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
  "image/jpeg": buf.subarray(0, 3).toString("hex") === "ffd8ff",
  "image/webp": buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP",
  "image/gif": ["GIF87a", "GIF89a"].includes(buf.toString("ascii", 0, 6)),
})[mime];

export function registerPlanTree({ route, read, identity, fields, text, planMonth, readJson, fail, now,
  collection, transact, limit, canEditTeamPlans, membership, conflict }) {
  let alertIndex, boardIndex;
  async function alertsCollection() {
    const col = await collection("kanbanTreeAlerts");
    alertIndex ??= col.createIndex({ boardId: 1, alarmAt: -1, _id: 1 }, { name: "kanban_tree_due" })
      .catch(err => { alertIndex = undefined; throw err; });
    await alertIndex;
    return col;
  }
  const validateSlot = value => {
    if (!allowed.has(value)) fail("PLAN_NODE_NOT_FOUND", "计划模块不存在", 404);
    return value;
  };
  const view = (month, doc, self) => ({ month, canManage: canEditTeamPlans(self), nodes: withTree(doc, self, canEditTeamPlans(self)) });
  const references = (n, roster) => n.executorIds.some(id => roster.has(id)) || roster.has(n.ownerId);
  route("get", "/:id/plan-board-tasks", async c => {
    const scope = identity(c), { board, self } = await read(scope);
    const before = c.req.query("before"), limit = 12;
    const query = { boardId: scope.id, ...(before ? { month: { $lt: planMonth(before) } } : {}) };
    const trees = await collection("kanbanTrees");
    boardIndex ??= trees.createIndex({ boardId: 1, month: -1 }, { name:"kanban_tree_board_month" })
      .catch(error => { boardIndex = undefined; throw error; });
    await boardIndex;
    const docs = await trees.find(query, { projection: { month: 1, nodes: 1 } }).sort({ month: -1 }).limit(limit+1).toArray();
    const roster = new Set(board.members.map(m => m.id)), tasks=[];
    for (const doc of docs.slice(0,limit)) {
      const nodes=withTree(doc,self,canEditTeamPlans(self));
      for (const n of nodes) {
        if (!references(n,roster)) continue;
        const {id:nodeId,title,startAt,dueAt,ownerId,executorIds,revision,effectiveProgress:progress,canEdit} = n;
        tasks.push({ id:`plan:${doc.month}:${nodeId}`, month:doc.month,nodeId,title,startAt,dueAt,ownerId,
          executorIds:executorIds.filter(id=>roster.has(id)), revision,progress,canEdit,status:lane(n),
          hasChildren:nodes.some(c=>c.parentId===nodeId && c.active) });
      }
    }
    return c.json({ tasks, nextBefore:docs.length>limit?docs[limit-1].month:null });
  });
  route("get", "/:id/plan-tree/:month", async c => {
    const scope = identity(c), { self } = await read(scope), month = planMonth(c.req.param("month"));
    const doc = await (await collection("kanbanTrees")).findOne({ _id: treeKey(scope.id, month) });
    return c.json(view(month, doc, self));
  });

  function parseChanges(input, prev, board, self) {
    fields(input, editable);
    if (!Object.keys(input).length) fail("EMPTY_CHANGE", "没有要保存的计划字段");
    if (!canEditTeamPlans(self) && (!assigned(prev, self.id) ||
        ["ownerId", "executorIds", "position"].some(k => Object.hasOwn(input, k))))
      fail("TREE_EDIT_FORBIDDEN", "只有管理员能分配人员和布置画布；执行人和负责人可编辑自己负责的任务", 403);
    const next = { ...prev }, images = [];
    for (const key of ["title", "details"]) if (key in input) {
      next[key] = text(input[key], key === "title" ? 120 : 4000, key === "title" ? "任务标题" : "任务详情", true, key === "details");
    }
    for (const key of ["startAt", "dueAt"]) if (key in input) next[key] = isoTime(input[key], fail);
    if (next.startAt && next.dueAt && next.dueAt < next.startAt) fail("INVALID_PLAN_RANGE", "截止时间不能早于开始时间");
    const roster = new Set(board.members.map(m => m.id));
    if ("ownerId" in input) {
      if (input.ownerId !== "" && !roster.has(input.ownerId)) fail("INVALID_PLAN_OWNER", "只能选择一位本团队成员作为负责人");
      next.ownerId = input.ownerId;
    }
    if ("executorIds" in input) {
      if (!Array.isArray(input.executorIds) || input.executorIds.length > roster.size ||
        new Set(input.executorIds).size !== input.executorIds.length || input.executorIds.some(id => !roster.has(id)))
        fail("INVALID_PLAN_EXECUTORS", "执行人必须是本团队成员，且不能重复");
      next.executorIds = [...input.executorIds];
    }
    if ("progress" in input) {
      if (!Number.isInteger(input.progress) || input.progress < 0 || input.progress > 100)
        fail("INVALID_PROGRESS", "任务进度必须是 0–100 的整数");
      next.progress = input.progress;
    }
    if ("position" in input) {
      if (input.position !== null) {
        fields(input.position, ["x", "y"]);
        if (![input.position.x, input.position.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1_000_000))
          fail("INVALID_POSITION", "画布位置超出范围");
      }
      next.position = input.position;
    }
    if ("attachments" in input) {
      if (!Array.isArray(input.attachments) || input.attachments.length > 10) fail("INVALID_ATTACHMENTS", "每个模块最多添加 10 个附件");
      const seen = new Set(); let bytes = 0;
      next.attachments = input.attachments.map(a => {
        fields(a, a?.type === "link" ? ["type", "name", "url"] : ["type", "id", "name", "data", "mime", "size"]);
        const name = text(a.name, 160, "附件名称");
        if (a.type === "link") {
          let url;
          try { if (typeof a.url === "string" && a.url.length <= 2048) url = new URL(a.url); } catch { /* invalid */ }
          if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password)
            fail("INVALID_ATTACHMENT_LINK", "请输入有效的 http 或 https 文件或网盘链接");
          return { type: "link", name, url: url.href };
        }
        if (a.type !== "image") fail("INVALID_ATTACHMENT", "请上传图片或添加文件链接");
        if (Object.hasOwn(a, "id")) {
          const existing = prev.attachments.find(p => p.type === "image" && p.id === a.id);
          if (!existing || seen.has(a.id) || "data" in a) fail("INVALID_IMAGE", "图片不属于当前模块或被重复引用");
          seen.add(a.id); return { ...existing, name };
        }
        if (typeof a.data !== "string" || a.data.length > Math.ceil(MiB / 3) * 4 + 32)
          fail("IMAGE_TOO_LARGE", "每张图片不能超过 1 MiB", 413);
        const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([a-zA-Z0-9+/]+={0,2})$/.exec(a.data);
        if (!m) fail("INVALID_IMAGE", "仅支持 PNG、JPEG、WebP 和 GIF 图片");
        const buf = Buffer.from(m[2], "base64");
        if ((bytes += buf.length) > 2 * MiB || buf.length > MiB) fail("IMAGE_TOO_LARGE", "每张最多 1 MiB，每次新增图片总计最多 2 MiB", 413);
        if (buf.toString("base64") !== m[2] || !sniff(buf, m[1])) fail("INVALID_IMAGE", "文件内容与图片类型不符");
        const id = randomUUID();
        images.push({ _id: id, mime: m[1], data: m[2] });
        return { type: "image", name, id, mime: m[1], size: buf.length };
      });
    }
    return { next, images };
  }
  route("patch", "/:id/plan-tree/:month/:node", async c => {
    const scope = identity(c), initial = await read(scope), month = planMonth(c.req.param("month")), nodeId = validateSlot(c.req.param("node"));
    await limit("tree-patch:" + scope.id + ":" + initial.self.id, 120);
    const body = await readJson(c, 3 * MiB);
    fields(body, ["revision", "changes", "transition"]);
    if (!Number.isSafeInteger(body.revision) || body.revision < 0) fail("INVALID_REVISION", "请刷新后重新编辑");
    if (Object.hasOwn(body,"transition") === Object.hasOwn(body,"changes"))
      fail("INVALID_PLAN_CHANGE", "只能提交一次计划编辑或状态变更");
    const treeId = treeKey(scope.id, month);
    const [trees, files, notices, events] = await Promise.all([
      collection("kanbanTrees"), collection("kanbanTreeImages"), alertsCollection(), collection("kanbanPlanEvents"),
    ]);
    const result = await transact(async session => {
      const { board, self, boards } = await read(scope, session), opts = { session };
      const doc = await trees.findOne({ _id: treeId }, opts), prev = doc?.nodes[nodeId] ?? blank();
      if (prev.revision !== body.revision) fail("PLAN_REVISION_CONFLICT", "此模块已被他人更新，请先查看最新版本", 409);
      let next, images;
      if (body.transition !== undefined) {
        fields(body.transition,["from","to"]);
        const nodes=withTree(doc,self,canEditTeamPlans(self)), n=nodes.find(x=>x.id===nodeId);
        if (!references(n,new Set(board.members.map(m=>m.id))) || !n.canEdit)
          fail("TREE_EDIT_FORBIDDEN","仅管理员或任务执行人、负责人可推进已分配的计划任务",403);
        const {from,to}=body.transition;
        if (lane(n)!==from) fail("PLAN_REVISION_CONFLICT","任务状态已更新，请刷新看板",409);
        if (!["todo","doing","done"].includes(to) || from===to) fail("INVALID_STATUS","请选择有效的任务状态");
        if (to!=="doing" && nodes.some(c=>c.parentId===nodeId && c.active))
          fail("PLAN_CHILD_PROGRESS","此任务的进度取决于下级模块，请在团队计划中更新下级任务",409);
        images=[];
        next={...prev,started:to==="doing",progress:to==="done"?100:to==="todo"||from==="done"?0:prev.progress};
      } else ({ next, images } = parseChanges(body.changes, prev, board, self));
      if (JSON.stringify(next) === JSON.stringify(prev)) return view(month, doc, self);
      const at = now().toISOString();
      Object.assign(next, { revision: prev.revision + 1, updatedAt: at, updatedBy: self.id });
      const nodes = { ...doc?.nodes, [nodeId]: next };
      const bytes = records => records.reduce((total, a) => total + (a.type === "image" ? a.size : 0), 0);
      const imageBytes = (board.planTreeImageBytes || 0) + bytes(next.attachments) - bytes(prev.attachments);
      if (imageBytes > 100 * MiB) fail("TEAM_IMAGE_QUOTA", "团队图片已达 100 MiB，请移除旧图片或改用链接", 413);
      // Guard membership/role changes and quota in the same transaction. A server
      // retry re-reads all three; unrelated node revisions remain independent.
      const fenced = await boards.updateOne({ _id: scope.id, revision: board.revision, ...membership(scope.tokenHash) },
        { $set: { revision: board.revision + 1, planTreeImageBytes: imageBytes } }, opts);
      if (fenced.matchedCount !== 1) conflict();
      for (const image of images) await files.insertOne({ ...image, treeId, nodeId }, opts);
      for (const old of prev.attachments) if (old.type === "image" && !next.attachments.some(a => a.id === old.id))
        await files.deleteOne({ _id: old.id, treeId, nodeId }, opts);
      const record = { boardId: scope.id, month, nodes };
      if (doc) await trees.updateOne({ _id: treeId }, { $set: record }, opts);
      else await trees.insertOne({ _id: treeId, ...record }, opts);
      await events.insertOne({ _id: "tree:" + treeId + ":" + nodeId + ":" + next.revision, boardId: scope.id,
        planId: "tree:" + treeId, nodeId, ...next }, opts);
      const snapshot = view(month, record, self), before = withTree(doc, self, canEditTeamPlans(self));
      for (const n of snapshot.nodes) {
        const old = before.find(s => s.id === n.id), eligible = p => Boolean(p.dueAt && p.effectiveProgress < 100);
        if (eligible(n) === eligible(old) && n.dueAt === old.dueAt && n.title === old.title) continue;
        const _id = treeId + ":" + n.id;
        if (!eligible(n)) { if (eligible(old)) await notices.deleteOne({ _id }, opts); continue; }
        const previous = await notices.findOne({ _id }, opts);
        const alarmAt = previous && n.dueAt === old.dueAt && eligible(old) ? previous.alarmAt : at > n.dueAt ? at : n.dueAt;
        const notice = { boardId: scope.id, month, nodeId: n.id, title: n.title, dueAt: n.dueAt, alarmAt };
        if (previous) await notices.updateOne({ _id }, { $set: notice }, opts);
        else await notices.insertOne({ _id, ...notice }, opts);
      }
      return snapshot;
    });
    return c.json(result);
  });
  route("get", "/:id/plan-tree/:month/:node/images/:image", async c => {
    const scope = identity(c); await read(scope);
    const month = planMonth(c.req.param("month")), nodeId = validateSlot(c.req.param("node")), id = c.req.param("image");
    const image = /^[a-f0-9-]{36}$/.test(id) && await (await collection("kanbanTreeImages")).findOne({ _id: id,
      treeId: treeKey(scope.id, month), nodeId });
    if (!image) fail("PLAN_IMAGE_NOT_FOUND", "未找到此模块的图片", 404);
    c.header("Content-Type", image.mime); c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "default-src 'none'; sandbox");
    return c.body(Buffer.from(image.data, "base64"));
  });
  route("get", "/:id/plan-alerts", async c => {
    const scope = identity(c), { board, self } = await read(scope), asOf = now().toISOString();
    const col = await alertsCollection(), cutoff = board.planTreeReads?.[self.id] || "";
    const query = { boardId: scope.id, alarmAt: { $gt: cutoff, $lte: asOf } };
    const [count, items] = await Promise.all([col.countDocuments(query),
      col.find(query).sort({ alarmAt: -1, _id: 1 }).limit(100).toArray()]);
    return c.json({ count, asOf, items: items.map(({ month, nodeId, title, dueAt }) => ({ month, nodeId, title, dueAt })) });
  });
  route("post", "/:id/plan-alerts/read-all", async c => {
    const scope = identity(c); const who = await read(scope);
    await limit("tree-alert-read:" + scope.id + ":" + who.self.id, 60);
    const body = await readJson(c); fields(body, ["asOf"]);
    const asOf = isoTime(body.asOf, fail);
    if (!asOf || asOf > now().toISOString()) fail("INVALID_READ_CURSOR", "提醒时间无效，请刷新");
    await transact(async session => {
      const { board, boards, self } = await read(scope, session);
      if ((board.planTreeReads?.[self.id] ?? "") >= asOf) return;
      const result = await boards.updateOne({ _id: scope.id, revision: board.revision, ...membership(scope.tokenHash) },
        { $set: { planTreeReads: { ...board.planTreeReads, [self.id]: asOf }, revision: board.revision + 1 } }, { session });
      if (!result.matchedCount) conflict();
    });
    return c.json({ ok: true });
  });
}
