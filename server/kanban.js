import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { KANBAN_DEFAULT_FONT_SIZE, KANBAN_PRESETS } from "../shared/kanban-appearances.mjs";
import { buildKanbanReport, reportCohorts } from "./kanban-report.js";
import { registerPlanTree } from "./kanban-plan-tree.js";

const BASE = "/api/kanban/boards";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY = 86_400_000;
const MAX_BODY = 16_384;
const MAX_TEAM_PLAN_ITEMS = 30;
const MAX_TEAM_PLAN_BODY = 1200 * 1024;
const MAX_TEAM_PLAN_HISTORY_BYTES = 3_800_000;
const THEME = { accent: "#ad4f2b", ink: "#382414", fontSize: KANBAN_DEFAULT_FONT_SIZE };
function teamTheme(board) {
  const theme = { ...THEME, ...board.theme };
  // Older boards stored the stock theme literally. Upgrade its default at
  // read time, without modifying saved personal appearances or custom themes.
  if (!board.themeCustomized && theme.accent === THEME.accent && theme.ink === THEME.ink && theme.fontSize === 16) {
    theme.fontSize = KANBAN_DEFAULT_FONT_SIZE;
  }
  return theme;
}
const STATUSES = new Set(["todo", "doing", "done"]);
const NEXT_LANE = new Map([["todo", "doing"], ["doing", "done"], ["done", "todo"]]);
const generateToken = () => "kb_" + randomBytes(32).toString("base64url");
const digest = (s) => createHash("sha256").update("kanban:v1:").update(s).digest("hex");
const joinHash = (s) => createHash("sha256").update("kanban:join:v1:").update(s).digest("hex");
const stretch = promisify(scrypt);
const dummySalt = randomBytes(16).toString("hex");
const derive = async (password, salt) => {
  const key = await stretch(JSON.stringify(password), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { verifier: key.subarray(0, 32), token: "kb_" + key.subarray(32).toString("base64url") };
};
const userKey = (username) => digest("login:" + JSON.stringify(username));
const hasToken = (member, hash) => member.tokenHash === hash || member.login?.tokenHash === hash;
const membership = (hash) => ({ $or: [{ "members.tokenHash": hash }, { "members.login.tokenHash": hash }] });
const recoveryHash = token => digest("recovery:" + token);
const administratorIds = board => {
  const roster = [...board.members.filter(m => m.role === "owner"), ...board.members.filter(m => m.role !== "owner")];
  return (Array.isArray(board.administratorIds) ? [...new Set(board.administratorIds)].filter(id => roster.some(m => m.id === id))
    : roster.map(m => m.id)).slice(0, 2);
};
const hasAdminGrant = (member, board) => administratorIds(board).includes(member.id);
const effectiveMember = (m, board) => ({ ...m, role: m.role === "owner" ? "owner" : hasAdminGrant(m, board) ? "admin" : "member" });
const canEditTeamPlans = member => member.role === "owner" || member.role === "admin";
class BoardError extends Error {
  constructor(code, message, status = 400) { super(message); Object.assign(this, { code, status }); }
}
function fail(code, message, status) { throw new BoardError(code, message, status); }
function notFound() { fail("BOARD_NOT_FOUND", "此看板不存在，或邀请凭据无效", 404); }
function conflict() { fail("REVISION_CONFLICT", "看板已被其他成员更新，请刷新后重试", 409); }
const publicMember = ({ id, name }) => ({ id, name });
const progressOf = (task) => task.progress ?? (task.status === "done" ? 100 : 0);
const taskWithProgress = (task) => ({ ...task, progress: progressOf(task) });
const transitionProgress = (task, status) => status === "done" ? 100 : task.status === "done" ? 0 : progressOf(task);
function newMember(board, name) {
  const key = (s) => s.normalize("NFKC").toLowerCase();
  if (board.members.some((m) => key(m.name) === key(name))) fail("DUPLICATE_MEMBER", "已有同名成员，请换一个显示名", 409);
  if (board.members.length >= 100) fail("MEMBER_LIMIT", "团队成员已达 100 人上限", 409);
  const token = generateToken();
  return { token, member: { id: randomUUID(), name, role: "member", tokenHash: digest(token) } };
}
function boardView(board, self) {
  const appearance = board.appearances?.[self.id];
  return {
    id: board._id, teamName: board.teamName, revision: board.revision, theme: teamTheme(board),
    ownerId: board.members.find(m => m.role === "owner")?.id,
    administratorIds: administratorIds(board),
    members: board.members.map(m => ({ ...publicMember(m), ...(effectiveMember(m, board).role === "admin" ? { role: "admin" } : {}),
      ...(hasAdminGrant(m, board) ? { planAdmin: true } : {}) })),
    tasks: board.tasks.map(taskWithProgress), self: { id: self.id, role: self.role,
      ...(hasAdminGrant(self, board) ? { planAdmin: true } : {}), ...(self.login ? { username: self.login.username } : {}) },
    ...(appearance ? { appearance } : {}),
  };
}
function fields(input, allowed) {
  if (input === null || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((k) => !allowed.includes(k))) fail("INVALID_FIELDS", "请求包含不支持的字段");
}
function loginFields(body, allowCurrent = false) {
  fields(body, allowCurrent ? ["username", "password", "currentPassword"] : ["username", "password"]);
  for (const key of ["username", "password"]) {
    if (typeof body[key] !== "string" || !body[key].length) fail("LOGIN_FIELDS_REQUIRED", "请输入用户名和密码");
  }
  if ("currentPassword" in body && typeof body.currentPassword !== "string") fail("LOGIN_FIELDS_REQUIRED", "请输入当前密码");
  return body;
}
function verifyKey(expected, actual) {
  const bytes = Buffer.from(expected || "", "hex");
  return bytes.length === actual.length && timingSafeEqual(bytes, actual);
}
function planMonth(value) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value)) fail("INVALID_MONTH", "请选择有效的月份");
  return value;
}
function planWeek(value, month) {
  const date = calendarDate(value);
  if (date.getUTCDay() !== 1) fail("INVALID_WEEK", "周计划日期须为该周周一");
  const end = new Date(date.getTime() + 6 * DAY).toISOString().slice(0, 7);
  if (value.slice(0, 7) !== month && end !== month) fail("INVALID_WEEK", "该周不属于所选月计划");
  return value;
}
function text(value, max, label, optional = false, multiline = false) {
  if (optional && value == null) return "";
  if (typeof value !== "string") fail("INVALID_TEXT", label + "格式不正确");
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if ((!optional && !normalized) || [...normalized].length > max ||
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u.test(normalized) || (!multiline && normalized.includes("\n"))) {
    fail("INVALID_TEXT", label + "不可超出 " + max + " 字、为空或包含不支持的字符");
  }
  return normalized;
}
function calendarDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("INVALID_DATE", "日期格式应为 YYYY-MM-DD");
  const utc = new Date(date + "T00:00:00.000Z");
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) fail("INVALID_DATE", "日期无效");
  return utc;
}
function taskChanges(body, board, creating) {
  fields(body, ["revision", "title", "description", "status", "assigneeId", "dueDate", "progress"]);
  const result = {};
  if (creating || "title" in body) result.title = text(body.title, 120, "任务标题");
  if (creating || "description" in body) result.description = text(body.description, 2000, "任务详情", true, true);
  if (creating || "status" in body) {
    result.status = "status" in body ? body.status : "todo";
    if (!STATUSES.has(result.status)) fail("INVALID_STATUS", "未知的任务状态");
  }
  if ("progress" in body) {
    if (!Number.isInteger(body.progress) || body.progress < 0 || body.progress > 100) {
      fail("INVALID_PROGRESS", "任务进度必须是 0–100 的整数");
    }
    result.progress = body.progress;
  } else if (creating) {
    result.progress = progressOf(result);
  }
  if (creating || "assigneeId" in body) {
    result.assigneeId = body.assigneeId ?? "";
    if (result.assigneeId !== "" && !board.members.some((m) => m.id === result.assigneeId)) fail("INVALID_ASSIGNEE", "负责人不在本团队内");
  }
  if (creating || "dueDate" in body) {
    result.dueDate = body.dueDate ?? "";
    if (result.dueDate !== "") calendarDate(result.dueDate);
  }
  if (!Object.keys(result).length) fail("EMPTY_CHANGE", "没有要保存的任务字段");
  return result;
}
async function readJson(c, maxBytes = MAX_BODY) {
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") || "")) fail("INVALID_JSON", "请提交 JSON 数据", 415);
  const tooLarge = () => fail("PAYLOAD_TOO_LARGE", "提交内容过长", 413);
  if (Number(c.req.header("content-length")) > maxBytes) tooLarge();
  // Also bound chunked or unlabelled requests before parsing or buffering the full body.
  const reader = c.req.raw.body?.getReader();
  if (!reader) fail("INVALID_JSON", "提交内容为空");
  try {
    const chunks = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > maxBytes) { void reader.cancel().catch(() => {}); tooLarge(); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch (error) {
    if (error instanceof BoardError) throw error;
    fail("INVALID_JSON", "提交的 JSON 数据无效");
  } finally { reader.releaseLock(); }
}

// Isolate the anonymous capability domain from existing Gulong account sessions.
// Lazy imports also allow domain tests without booting the production app or DB.
export function registerKanbanRoutes(app, deps = {}) {
  const collection = deps.getCollection ?? (async (name) => (await import("./db.js")).getCollection(name));
  const transact = deps.transaction ?? (async (fn) => (await import("./db.js")).withDatabaseTransaction(fn));
  const rate = deps.enforceRateLimit ?? (async (...args) => (await import("./rate-limit.js")).enforceRateLimit(...args));
  const trusted = deps.isTrustedBrowserRequest ?? (async (c) => (await import("./security.js")).isTrustedBrowserRequest(c));
  const fingerprint = deps.fingerprintIp ?? (async (ip) => (await import("./security.js")).fingerprintIp(ip));
  const now = deps.now ?? (() => new Date());
  let historyIndex, planHistoryIndex, reportHistoryIndex;
  async function journal() {
    const records = await collection("kanbanTaskEvents");
    historyIndex ??= records.createIndex({ boardId: 1, at: -1, revision: -1 }, { name: "kanban_day_events" })
      .catch((e) => { historyIndex = undefined; throw e; });
    await historyIndex;
    return records;
  }
  async function limit(key, quantity, windowMs = 60_000) {
    if (!(await rate("kanban:" + key, { limit: quantity, windowMs })).allowed) fail("RATE_LIMITED", "操作过于频繁，请稍后重试", 429);
  }
  function route(method, path, fn) {
    app[method](BASE + path, async (c) => {
      c.header("Cache-Control", "private, no-store"); c.header("Referrer-Policy", "no-referrer");
      try {
        if (method !== "get" && (!await trusted(c) || c.req.header("sec-fetch-site") === "cross-site")) fail("ORIGIN_REJECTED", "请在本站看板页面提交", 403);
        return await fn(c);
      } catch (err) {
        return err instanceof BoardError ? c.json({ code: err.code, message: err.message }, err.status)
          : c.json({ code: "KANBAN_UNAVAILABLE", message: "看板暂时不可用，请稍后刷新查看" }, 503);
      }
    });
  }
  function identity(c) {
    const id = c.req.param("id");
    const m = /^Bearer (kb_[A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") || "");
    if (!ID.test(id || "") || !m) notFound();
    return { id, tokenHash: digest(m[1]) };
  }
  async function read(scope, session) {
    const boards = await collection("kanbanBoards");
    const board = await boards.findOne({ _id: scope.id, ...membership(scope.tokenHash) }, { session });
    const self = board?.members.find((m) => hasToken(m, scope.tokenHash));
    if (!self) notFound();
    return { board, self: effectiveMember(self, board), boards };
  }
  registerPlanTree({ route, read, identity, fields, text, planMonth, readJson, fail, now,
    collection, transact, limit, canEditTeamPlans, membership, conflict });
  route("post", "", async (c) => {
    const input = await readJson(c);
    fields(input, ["teamName", "ownerName"]);
    const teamName = text(input.teamName, 60, "团队名称"), name = text(input.ownerName, 40, "创建者姓名");
    const ip = (c.req.header("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 80);
    await limit("create-ip:" + await fingerprint(ip), 10, DAY);
    // Shared ceiling also applies behind proxies where forwarding headers may be spoofed.
    await limit("create-global", 500, DAY);
    const id = randomUUID(), token = generateToken(), at = now();
    const member = { id: randomUUID(), name, role: "owner", tokenHash: digest(token) };
    await (await collection("kanbanBoards")).insertOne({ _id: id, teamName, revision: 1, theme: THEME, members: [member], tasks: [], createdAt: at, updatedAt: at });
    return c.json({ boardId: id, token }, 201);
  });
  route("get", "/:id", async (c) => {
    const { board, self } = await read(identity(c));
    return c.json({ board: boardView(board, self) });
  });
  route("post", "/:id/login", async (c) => {
    const id = c.req.param("id");
    if (!ID.test(id || "")) notFound();
    const { username, password } = loginFields(await readJson(c));
    const ip = (c.req.header("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 80);
    const key = userKey(username);
    await limit("login-ip:" + await fingerprint(ip), 18);
    await limit("login-user:" + id + ":" + key, 10);
    await limit("login-global", 180);
    const board = await (await collection("kanbanBoards")).findOne({ _id: id });
    const account = board?.members.find(m => m.login?.key === key)?.login;
    const candidate = await derive(password, account?.salt || dummySalt);
    if (!verifyKey(account?.verifier || "00".repeat(32), candidate.verifier) || !account) {
      fail("INVALID_CREDENTIALS", "团队地址、用户名或密码不正确", 401);
    }
    return c.json({ boardId: id, token: candidate.token });
  });
  route("put", "/:id/login-credentials", async (c) => {
    const scope = identity(c);
    const { username, password, currentPassword } = loginFields(await readJson(c), true);
    const { self } = await read(scope);
    await limit("credentials:" + scope.id + ":" + self.id, 6);
    await limit("credentials-global", 180);
    if (self.login && (typeof currentPassword !== "string" ||
        !verifyKey(self.login.verifier, (await derive(currentPassword, self.login.salt)).verifier))) {
      fail("INVALID_CURRENT_PASSWORD", "当前密码不正确", 401);
    }
    const key = userKey(username), salt = randomBytes(16).toString("hex");
    const { verifier, token } = await derive(password, salt);
    await transact(async (session) => {
      const { board, self: latest, boards } = await read(scope, session);
      if (self.login?.salt !== latest.login?.salt) conflict();
      if (board.members.some(m => m.id !== latest.id && m.login?.key === key)) {
        fail("USERNAME_TAKEN", "该用户名已被本团队的其他成员使用", 409);
      }
      const account = { username, key, salt, verifier: verifier.toString("hex"), tokenHash: digest(token) };
      const result = await boards.updateOne({ _id: board._id, revision: board.revision, ...membership(scope.tokenHash) },
        { $set: { members: board.members.map(m => m.id === latest.id ? { ...m, login: account, recoveryInvite: null } : m), revision: board.revision + 1 } }, { session });
      if (result.matchedCount !== 1) conflict();
    });
    return c.json({ username, token });
  });
  async function mutation(c, { owner = false, recovery = false, memberRemoval = false, event = false, status = 200 } = {}, change) {
    const scope = identity(c), input = await readJson(c);
    if (!Number.isSafeInteger(input?.revision) || input.revision < 1) fail("INVALID_REVISION", "必须带上当前看板版本");
    const allowed = ({ board, self }) => {
      if (owner && self.role !== "owner") fail("OWNER_REQUIRED", "只有团队创建者可以进行此操作", 403);
      if (recovery && !hasAdminGrant(self, board)) fail("RECOVERY_ADMIN_REQUIRED", "只有团队管理员可以发送账号重置邀请", 403);
      if (memberRemoval && !canEditTeamPlans(self)) fail("MEMBER_REMOVAL_ADMIN_REQUIRED", "只有团队创建者和管理员可以移除成员", 403);
    };
    // Authenticate before creating/charging a throttle bucket or provisioning storage.
    const initial = await read(scope);
    allowed(initial);
    if (recovery) {
      if (initial.board.revision !== input.revision) conflict();
      await limit("recovery:" + scope.id, 8);
      await limit("recovery-global", 120);
    } else await limit("write:" + scope.id, 120);
    const events = event ? await journal() : undefined;
    const result = await transact(async (session) => {
      const ctx = await read(scope, session);
      allowed(ctx);
      const { board, boards } = ctx;
      if (board.revision !== input.revision) conflict();
      const revision = board.revision + 1;
      const at = new Date(Math.max(now().getTime(), board.updatedAt.getTime()));
      const { set, response, task, eventTasks, recoveryAudit } = change(input, board, at, ctx.self);
      if (!set) return { ...response, revision: board.revision };
      const updated = await boards.updateOne({ _id: board._id, revision: board.revision, ...membership(scope.tokenHash) },
        { $set: { ...set, updatedAt: at, revision } }, { session });
      if (updated.matchedCount !== 1) conflict();
      if (recoveryAudit) await (await collection("kanbanRecoveryEvents")).insertOne({
        _id: board._id + ":" + revision, boardId: board._id, revision, actorId: ctx.self.id, at, ...recoveryAudit,
      }, { session });
      if (task) {
        const assigneeName = board.members.find((m) => m.id === task.assigneeId)?.name || "";
        await events.insertOne({ _id: board._id + ":" + revision, boardId: board._id, taskId: task.id, revision, at, task: { ...task, assigneeName } }, { session });
      }
      if (eventTasks?.length) {
        const names = new Map(board.members.map(m => [m.id, m.name]));
        await events.insertMany(eventTasks.map(task => ({
          _id: board._id + ":" + revision + ":" + task.id,
          boardId: board._id, taskId: task.id, revision, at,
          task: { ...task, assigneeName: names.get(task.assigneeId) || "" },
        })), { session });
      }
      return { ...response, revision };
    });
    return c.json(result, status);
  }
  route("post", "/:id/members/:memberId/recovery-invite", (c) => mutation(c, { recovery: true, status: 201 }, (body, board, at, issuer) => {
    fields(body, ["revision"]);
    const target = board.members.find(m => m.id === c.req.param("memberId"));
    if (!target) fail("INVALID_RECOVERY_MEMBER", "该成员不属于本团队", 404);
    const token = "kr_" + randomBytes(32).toString("base64url"), expiresAt = now().getTime() + 60 * 60_000;
    const recoveryInvite = { tokenHash: recoveryHash(token), expiresAt, issuerId: issuer.id };
    return { set: { members: board.members.map(m => m.id === target.id ? { ...m, recoveryInvite } : m) },
      response: { token, expiresAt, member: publicMember(target) },
      recoveryAudit: { action: "recovery_invite_issued", targetMemberId: target.id } };
  }));
  route("post", "/:id/account-recovery/redeem", async c => {
    const id = c.req.param("id"), proof = /^Bearer (kr_[A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") || "");
    const invalid = () => fail("RECOVERY_INVITE_INVALID", "重置邀请无效、已使用或已过期，请向管理员索取新的邀请", 404);
    if (!ID.test(id || "") || !proof) invalid();
    const hash = recoveryHash(proof[1]), boards = await collection("kanbanBoards");
    const getTarget = async session => {
      const board = await boards.findOne({ _id: id }, { session });
      const target = board?.members.find(m => m.recoveryInvite?.tokenHash === hash);
      if (!target || !(target.recoveryInvite.expiresAt > now().getTime()) || !administratorIds(board).includes(target.recoveryInvite.issuerId)) invalid();
      return { board, target };
    };
    const { username, password } = loginFields(await readJson(c));
    await getTarget();
    await limit("recovery-redeem:" + id, 20);
    await limit("recovery-redeem-global", 180);
    const key = userKey(username), salt = randomBytes(16).toString("hex");
    const { verifier, token } = await derive(password, salt);
    await transact(async session => {
      const { board, target } = await getTarget(session);
      if (board.members.some(m => m.id !== target.id && m.login?.key === key)) fail("USERNAME_TAKEN", "该用户名已被本团队的其他成员使用", 409);
      const at = new Date(Math.max(+now(), +board.updatedAt)), revision = board.revision + 1;
      const login = { username, key, salt, verifier: verifier.toString("hex"), tokenHash: digest(token) };
      const members = board.members.map(m => m.id === target.id ? { ...m, tokenHash: null, recoveryInvite: null, login }
        : m.recoveryInvite?.issuerId === target.id ? { ...m, recoveryInvite: null } : m);
      const saved = await boards.updateOne({ _id: id, revision: board.revision },
        { $set: { members, revision, updatedAt: at } }, { session });
      if (saved.matchedCount !== 1) conflict();
      await (await collection("kanbanRecoveryEvents")).insertOne({ _id: id + ":" + revision, boardId: id, revision, at,
        action: "credentials_reset", actorId: target.id, targetMemberId: target.id, issuerId: target.recoveryInvite.issuerId }, { session });
    });
    return c.json({ boardId: id, token });
  });
  route("post", "/:id/members", (c) => mutation(c, { owner: true, status: 201 }, (body, board) => {
    fields(body, ["name", "revision"]);
    const { token, member } = newMember(board, text(body.name, 40, "成员姓名"));
    return { set: { members: [...board.members, member] }, response: { member: publicMember(member), token } };
  }));
  route("delete", "/:id/members/:memberId", (c) => mutation(c, { memberRemoval: true }, (body, board, at, actor) => {
    fields(body, ["revision"]);
    const target = board.members.find(m => m.id === c.req.param("memberId"));
    if (!target) fail("MEMBER_NOT_FOUND", "没有找到该团队成员", 404);
    const current = administratorIds(board);
    if (target.role === "owner" || target.id === actor.id || (actor.role !== "owner" && current.includes(target.id))) {
      fail("MEMBER_REMOVAL_FORBIDDEN", "不能移除自己或团队创建者；移除管理员须由创建者操作", 403);
    }
    const next = current.filter(id => id !== target.id);
    if (!next.length) fail("ADMIN_REQUIRED", "请先将管理员权限转给其他成员，再移除这位管理员", 409);
    return {
      set: {
        members: board.members.filter(m => m.id !== target.id).map(m =>
          m.recoveryInvite?.issuerId === target.id ? { ...m, recoveryInvite: null } : m),
        administratorIds: next,
        // A removed member might still have the reusable public team invitation.
        // Leave other member-specific invitations and active accounts untouched.
        joinInvite: null,
      },
      response: { removedMemberId: target.id },
      recoveryAudit: { action: "member_removed", targetMemberId: target.id, previousAdministratorIds: current, administratorIds: next },
    };
  }));
  route("post", "/:id/join-invite", (c) => mutation(c, { owner: true, status: 201 }, (body) => {
    fields(body, ["revision"]);
    const token = "ki_" + randomBytes(32).toString("base64url");
    const expiresAt = now().getTime() + 7 * DAY;
    return { set: { joinInvite: { tokenHash: joinHash(token), expiresAt } }, response: { token, expiresAt } };
  }));
  route("post", "/:id/join", async (c) => {
    const id = c.req.param("id"), match = /^Bearer (ki_[A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") || "");
    const invalid = () => fail("JOIN_INVITE_INVALID", "邀请无效或已过期，请向创建者索取最新邀请", 404);
    if (!ID.test(id || "") || !match) invalid();
    const body = await readJson(c);
    fields(body, ["name"]);
    const name = text(body.name, 40, "成员姓名"), invited = { _id: id, "joinInvite.tokenHash": joinHash(match[1]) };
    const boards = await collection("kanbanBoards");
    const getBoard = async (session) => {
      const board = await boards.findOne(invited, { session });
      if (!board || !(board.joinInvite.expiresAt > now().getTime())) invalid();
      return board;
    };
    // Unauthenticated/incorrect tokens do not consume this team's write quota.
    await getBoard();
    const ip = (c.req.header("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 80);
    await limit("join-ip:" + await fingerprint(ip), 30);
    await limit("join:" + id, 120);
    const result = await transact(async (session) => {
      const board = await getBoard(session);
      const { token, member } = newMember(board, name);
      const updated = await boards.updateOne({ ...invited, revision: board.revision },
        { $set: { members: [...board.members, member], revision: board.revision + 1,
          updatedAt: new Date(Math.max(now().getTime(), board.updatedAt.getTime())) } }, { session });
      if (updated.matchedCount !== 1) conflict();
      return { boardId: id, token, member: publicMember(member) };
    });
    return c.json(result, 201);
  });
  route("patch", "/:id/members/:memberId/role", (c) => mutation(c, { owner: true }, (body, board) => {
    fields(body, ["revision", "role", "replaceMemberId"]);
    if (!["member", "admin"].includes(body.role)) fail("INVALID_ROLE", "请选择普通成员或管理员");
    const member = board.members.find(m => m.id === c.req.param("memberId"));
    if (!member) fail("MEMBER_ROLE_UNAVAILABLE", "没有找到该团队成员", 404);
    const current = administratorIds(board), add = body.role === "admin";
    const response = { role: member.role === "owner" ? "owner" : body.role, planAdmin: add };
    if (current.includes(member.id) === add && body.replaceMemberId === undefined) return { response };
    let next = current.filter(id => id !== member.id);
    if (body.replaceMemberId !== undefined) {
      if (!add || current.includes(member.id) || !current.includes(body.replaceMemberId)) fail("INVALID_ROLE", "请选择一位现任管理员进行替换");
      next = next.filter(id => id !== body.replaceMemberId);
    }
    if (add) next.push(member.id);
    if (next.length > 2) fail("ADMIN_LIMIT", "团队最多两位管理员，请先取消一位或选择替换", 409);
    if (!next.length) fail("ADMIN_REQUIRED", "请至少保留一位管理员", 409);
    return { set: { administratorIds: next, members: board.members.map(m =>
      m.recoveryInvite && !next.includes(m.recoveryInvite.issuerId) ? { ...m, recoveryInvite: null } : m) },
      response, recoveryAudit: { action: "administrators_changed", targetMemberId: member.id, previousAdministratorIds: current, administratorIds: next } };
  }));
  const planView = ({ month, week, title, body, items, revision, updatedAt, updatedBy, memberId, monthRevision }) => {
    const first = { title: typeof title === "string" ? title : "", body };
    return { month, week, ...first, revision, updatedAt, updatedBy, memberId, monthRevision,
      ...(!memberId ? { items: items ?? [first] } : {}) };
  };
  // Preserve the monthly and personal weekly keys for records already in use.
  const planKey = (id, month, week, teamWeekly = false) =>
    id + ":" + month + (week ? ":" + week : "") + (teamWeekly ? ":team" : "");
  const planKinds = new Set(["monthly", "weekly", "team-weekly"]);
  route("get", "/:id/plans", async (c) => {
    const { board, self } = await read(identity(c));
    const month = planMonth(c.req.query("month")), week = planWeek(c.req.query("week"), month);
    const plans = await collection("kanbanPlans");
    const [monthly, teamWeekly, weekly] = await Promise.all([plans.findOne({ _id: planKey(board._id, month) }),
      plans.findOne({ _id: planKey(board._id, month, week, true) }),
      plans.findOne({ _id: planKey(board._id, month, week) })]);
    return c.json({ month, week, canEditMonth: canEditTeamPlans(self), canEditTeamWeek: canEditTeamPlans(self),
      monthly: monthly ? planView(monthly) : null, teamWeekly: teamWeekly ? planView(teamWeekly) : null,
      weekly: (weekly?.entries || []).map(planView) });
  });
  route("get", "/:id/plans/report", async (c) => {
    const { board, self } = await read(identity(c));
    const month = planMonth(c.req.query("month")), week = planWeek(c.req.query("week"), month);
    await limit("plan-report-member:" + board._id + ":" + self.id, 30);
    await limit("plan-report-board:" + board._id, 150);
    const period = reportCohorts(board.tasks, month, week);
    const asOf = new Date(Math.max(now().getTime(), board.updatedAt.getTime()));
    let rows = [], quality = "observed";
    if (period.ids.length) {
      try {
        const ledger = await collection("kanbanTaskEvents");
        const ordering = { taskId: 1, at: 1, revision: 1 };
        reportHistoryIndex ??= ledger.createIndex({ boardId: 1, ...ordering }, { name: "kanban_report_task_timeline", maxTimeMS: 5000 })
          .catch(error => { reportHistoryIndex = undefined; throw error; });
        await reportHistoryIndex;
        const maximum = 16_000;
        // Match IDs from the authorized board snapshot only. The revision fence
        // excludes transitions committed after that snapshot even at equal times.
        rows = await ledger.find({ boardId: board._id, taskId: { $in: period.ids }, at: { $lte: asOf },
          revision: { $lte: board.revision } }, {
          projection: { _id: 0, taskId: 1, at: 1, revision: 1, "task.status": 1 }, maxTimeMS: 3500,
        }).sort(ordering).limit(maximum + 1).toArray();
        if (rows.length > maximum) { rows = []; quality = "truncated"; }
      } catch {
        // Current counts remain useful even if the journal is expensive or
        // unreachable. Fail closed instead of presenting a partial timing sum.
        rows = []; quality = "unavailable";
      }
    }
    return c.json(buildKanbanReport({ period, members: board.members, rows, quality, asOf }));
  });
  route("put", "/:id/plans/:kind", async (c) => {
    const scope = identity(c), kind = c.req.param("kind");
    if (!planKinds.has(kind)) fail("INVALID_PLAN", "未知的计划类型", 404);
    const monthly = kind === "monthly", teamWeekly = kind === "team-weekly", personalWeekly = kind === "weekly";
    const data = await readJson(c, personalWeekly ? MAX_BODY : MAX_TEAM_PLAN_BODY);
    fields(data, ["month", "week", "title", "body", "revision", "monthRevision", ...(personalWeekly ? [] : ["items"])]);
    const month = planMonth(data.month), week = monthly ? null : planWeek(data.week, month);
    let items, title, body;
    if (Object.hasOwn(data, "items")) {
      if (Object.hasOwn(data, "title") || Object.hasOwn(data, "body") ||
          !Array.isArray(data.items) || !data.items.length || data.items.length > MAX_TEAM_PLAN_ITEMS) {
        fail(monthly ? "INVALID_MONTH_ITEMS" : "INVALID_TEAM_WEEK_ITEMS", "请填写 1–30 组团队计划，每组包含标题和内容");
      }
      items = data.items.map((item, index) => {
        fields(item, ["title", "body"]);
        return { title: text(item.title, 120, "第 " + (index + 1) + " 组标题"),
          body: text(item.body, 3000, "第 " + (index + 1) + " 组内容", false, true) };
      });
    } else {
      title = Object.hasOwn(data, "title") ? text(data.title, 120, "计划标题") : undefined;
      body = text(data.body, 3000, "计划内容", false, true);
    }
    if (!Number.isSafeInteger(data.revision) || data.revision < 0) fail("INVALID_REVISION", "计划版本不正确");
    const allowed = self => {
      if (monthly && !canEditTeamPlans(self)) fail("PLAN_ADMIN_REQUIRED", "只有创建者和管理员可制定月计划", 403);
      if (teamWeekly && !canEditTeamPlans(self)) {
        fail("TEAM_WEEKLY_ADMIN_REQUIRED", "只有创建者和管理员可制定团队周计划", 403);
      }
    };
    const initial = await read(scope);
    allowed(initial.self);
    await limit("plans:" + scope.id + ":" + initial.self.id, 60);
    const result = await transact(async (session) => {
      const { board, self, boards } = await read(scope, session);
      allowed(self);
      // Fence role changes in the same transaction; a concurrent demotion cannot authorize a late write.
      const guard = await boards.updateOne({ _id: board._id, revision: board.revision, ...membership(scope.tokenHash) },
        { $set: { revision: board.revision + 1 } }, { session });
      if (guard.matchedCount !== 1) conflict();
      const plans = await collection("kanbanPlans");
      const _id = planKey(scope.id, month, week, teamWeekly);
      const stored = await plans.findOne({ _id }, { session });
      const monthPlan = monthly ? null : await plans.findOne({ _id: planKey(scope.id, month) }, { session });
      const monthRevision = monthPlan?.revision ?? null;
      if (!monthly && (data.monthRevision ?? null) !== monthRevision) {
        fail("PLAN_REVISION_CONFLICT", "月度计划已更新，请重新查看后提交", 409);
      }
      const previous = personalWeekly ? stored?.entries.find(entry => entry.memberId === self.id) : stored;
      if ((previous?.revision ?? 0) !== data.revision) fail("PLAN_REVISION_CONFLICT", "计划已有更新，请重新查看后提交", 409);
      const first = items?.[0] ?? { title: title ?? previous?.title ?? "", body };
      // Older clients edit only the first item; they must not discard the rest.
      const record = { month, week, ...first,
        ...(!personalWeekly ? { items: items ?? [first, ...(previous?.items?.slice(1) ?? [])] } : {}),
        revision: data.revision + 1, updatedAt: now().toISOString(),
        updatedBy: self.id, ...(personalWeekly ? { memberId: self.id } : {}), ...(monthly ? {} : { monthRevision }) };
      const saved = !personalWeekly ? record : { month, week, entries: [
        ...(stored?.entries || []).filter(entry => entry.memberId !== self.id), record,
      ] };
      if (stored) await plans.updateOne({ _id }, { $set: saved }, { session });
      else await plans.insertOne({ _id, ...saved }, { session });
      const actorKey = personalWeekly ? self.id : "team";
      await (await collection("kanbanPlanEvents")).insertOne({
        _id: _id + ":" + actorKey + ":" + record.revision, boardId: scope.id, planId: _id, ...record,
      }, { session });
      return planView(record);
    });
    return c.json({ plan: result });
  });
  route("get", "/:id/plans/history", async (c) => {
    const scope = identity(c);
    const { board } = await read(scope);
    const month = planMonth(c.req.query("month"));
    const week = c.req.query("week") ? planWeek(c.req.query("week"), month) : null;
    const kind = c.req.query("kind") ?? (week ? "weekly" : "monthly");
    if (!planKinds.has(kind) || (kind === "monthly") === Boolean(week)) fail("INVALID_PLAN", "请选择有效的计划周期");
    const planId = planKey(scope.id, month, week, kind === "team-weekly");
    const memberId = c.req.query("memberId");
    if (memberId !== undefined && (kind !== "weekly" || !board.members.some(m => m.id === memberId))) {
      fail("INVALID_PLAN_MEMBER", "所选成员不属于本团队");
    }
    await limit("plan-history:" + scope.id, 90);
    const events = await collection("kanbanPlanEvents");
    planHistoryIndex ??= events.createIndex({ boardId: 1, planId: 1, updatedAt: -1 }, { name: "kanban_plan_history" })
      .catch(error => { planHistoryIndex = undefined; throw error; });
    await planHistoryIndex;
    const rows = await events.find({ boardId: scope.id, planId, ...(memberId ? { memberId } : {}) })
      .sort({ updatedAt: -1, _id: -1 }).limit(kind === "weekly" ? 50 : 20).toArray();
    const records = [];
    let bytes = 14; // {"records":[]} plus one byte per separator below
    for (const row of rows) {
      const record = planView(row);
      bytes += Buffer.byteLength(JSON.stringify(record)) + 1;
      // Large team plans must fit within the production response limit.
      // Keep whole revisions in order; never truncate an item's text.
      if (kind !== "weekly" && bytes > MAX_TEAM_PLAN_HISTORY_BYTES) break;
      records.push(record);
    }
    return c.json({ records });
  });
  route("patch", "/:id/theme", (c) => mutation(c, { owner: true }, (body, board) => {
    fields(body, ["theme", "revision"]); fields(body.theme, ["accent", "ink", "fontSize"]);
    const { accent, ink, fontSize } = { ...teamTheme(board), ...body.theme };
    if (![accent, ink].every((s) => typeof s === "string" && /^#[\da-f]{6}$/i.test(s)) ||
        !Number.isInteger(fontSize) || fontSize < 12 || fontSize > 24) fail("INVALID_THEME", "请选择有效的颜色和 12–24 的字号");
    const theme = { accent, ink, fontSize };
    return { set: { theme, themeCustomized: true }, response: { theme } };
  }));
  // Update only the member's preference, not the shared task/roster revision.
  route("patch", "/:id/appearance", async (c) => {
    const scope = identity(c);
    const body = await readJson(c);
    fields(body, ["appearance", "revision"]);
    fields(body.appearance, ["style", "accent", "ink", "paper", "fontSize"]);
    const { style, accent, ink, paper, fontSize } = body.appearance;
    if (!KANBAN_PRESETS.some((preset) => preset.style === style) ||
        ![accent, ink, paper].every((s) => typeof s === "string" && /^#[\da-f]{6}$/i.test(s)) ||
        !Number.isInteger(fontSize) || fontSize < 12 || fontSize > 24) fail("INVALID_THEME", "请选择有效的风格、颜色与 12–24 的字号");
    const appearance = { style, accent, ink, paper, fontSize };
    const { boards, self } = await read(scope);
    if (!ID.test(self.id)) notFound();
    await limit("appearance:" + scope.id + ":" + self.id, 90);
    const updated = await boards.updateOne({ _id: scope.id, ...membership(scope.tokenHash) },
      { $set: { ["appearances." + self.id]: appearance } });
    if (updated.matchedCount !== 1) notFound();
    return c.json({ appearance });
  });
  route("post", "/:id/tasks", (c) => mutation(c, { event: true, status: 201 }, (body, board, at) => {
    if (board.tasks.length >= 250) fail("TASK_LIMIT", "看板任务已达 250 项上限", 409);
    const task = { id: randomUUID(), ...taskChanges(body, board, true), createdAt: at.toISOString(), updatedAt: at.toISOString() };
    return { set: { tasks: [...board.tasks, task] }, response: { task }, task };
  }));
  route("patch", "/:id/tasks/batch-status", (c) => mutation(c, { event: true }, (body, board, at) => {
    fields(body, ["revision", "taskIds", "fromStatus"]);
    const { taskIds, fromStatus } = body;
    if (!NEXT_LANE.has(fromStatus)) fail("INVALID_STATUS", "请选择有效的来源泳道");
    if (!Array.isArray(taskIds) || taskIds.length < 1 || taskIds.length > 250 ||
        taskIds.some(id => typeof id !== "string" || !ID.test(id)) || new Set(taskIds).size !== taskIds.length) {
      fail("INVALID_TASK_IDS", "请选择 1–250 条不同的任务");
    }
    const ids = new Set(taskIds);
    const matches = board.tasks.filter(task => ids.has(task.id));
    if (matches.length !== ids.size || matches.some(task => task.status !== fromStatus)) conflict();
    const status = NEXT_LANE.get(fromStatus);
    const eventTasks = matches.map(task => ({ ...task, status, progress: transitionProgress(task, status), updatedAt: at.toISOString() }));
    const changed = new Map(eventTasks.map(task => [task.id, task]));
    return { set: { tasks: board.tasks.map(task => changed.get(task.id) || task) },
      response: { count: eventTasks.length, status }, eventTasks };
  }));
  route("patch", "/:id/tasks/:taskId", (c) => mutation(c, { event: true }, (body, board, at) => {
    const stored = board.tasks.find((t) => t.id === c.req.param("taskId"));
    if (!stored) fail("TASK_NOT_FOUND", "此看板中没有找到任务", 404);
    const prior = taskWithProgress(stored);
    const changes = taskChanges(body, board, false);
    if ("status" in changes && changes.status !== prior.status && !("progress" in changes)) {
      changes.progress = transitionProgress(prior, changes.status);
    }
    if (Object.entries(changes).every(([k, v]) => prior[k] === v)) return { response: { task: prior } };
    const task = { ...prior, ...changes, updatedAt: at.toISOString() };
    return { set: { tasks: board.tasks.map((t) => t.id === task.id ? task : t) }, response: { task }, task };
  }));
  route("get", "/:id/history", async (c) => {
    const { board } = await read(identity(c));
    const date = c.req.query("date"), midnightUTC = calendarDate(date);
    const keyword = text(c.req.query("member"), 40, "成员关键词", true).normalize("NFKC").toLowerCase();
    const cutoff = new Date(midnightUTC.getTime() + DAY - 8 * 3_600_000);
    await limit("history:" + board._id, 90);
    // Group before filtering the assignee: an earlier assignment must not be revived.
    const tasks = await (await journal()).aggregate([
      { $match: { boardId: board._id, at: { $lt: cutoff } } },
      { $sort: { at: -1, revision: -1 } },
      { $group: { _id: "$taskId", task: { $first: "$task" } } },
      { $replaceRoot: { newRoot: "$task" } },
      { $sort: { createdAt: 1, id: 1 } },
    ], { maxTimeMS: 8000 }).toArray();
    return c.json({ date, tasks: (keyword ? tasks.filter((t) => t.assigneeName.normalize("NFKC").toLowerCase().includes(keyword)) : tasks).map(taskWithProgress) });
  });
}
