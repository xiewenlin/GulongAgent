import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowClockwise, CalendarBlank, CaretDown, CheckCircle, CircleNotch, Clock,
  Copy, DotsSixVertical, Feather, Tray, Palette, Plus, SquaresFour, User, Users, X, ChartBar,
} from "@phosphor-icons/react";
import QRCode from "qrcode";
import { KANBAN_DEFAULT_FONT_SIZE, KANBAN_PRESETS } from "../../shared/kanban-appearances.mjs";
import KanbanPlans from "./KanbanPlans.jsx";
import KanbanPlanWorkspace from "./KanbanPlanWorkspace.jsx";
import { PlanCardDetails, planTime, planTitle, usePlanCards } from "./KanbanPlanCards.jsx";
import "./kanban.css";

const LANES = [
  { id: "todo", name: "待处理", icon: Tray, next: "doing", action: "开始", batch: "批量开始" },
  { id: "doing", name: "进行中", icon: CircleNotch, next: "done", action: "完成", batch: "批量完成" },
  { id: "done", name: "已完成", icon: CheckCircle, next: "todo", batch: "批量移回待处理" },
];
const DEFAULT_THEME = KANBAN_PRESETS[0];
const PREFIX = "gulong:kanban:v1:";
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN = /^kb_[A-Za-z0-9_-]{43}$/;
const JOIN_TOKEN = /^ki_[A-Za-z0-9_-]{43}$/;
const RECOVERY_TOKEN = /^kr_[A-Za-z0-9_-]{43}$/;
const BOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const roleName = role => role === "owner" ? "创建者" : role === "admin" ? "管理员" : "成员";
const sessionKey = (id, role) => id + ":" + (role === "owner" ? "owner" : "member");
const enc = encodeURIComponent;
const base = id => "/api/kanban/boards/" + enc(id);
const memberName = (board, task) => task.assigneeName || board?.members.find(m => m.id === task.assigneeId)?.name ||
  (task.assigneeId ? "原负责人已移除" : "未指派");
const laneName = status => LANES.find(l => l.id === status)?.name || "未知状态";
const mayRemove = (board, target) => target && target.id !== board.ownerId && target.id !== board.self.id &&
  (board.self.role === "owner" || (board.self.role === "admin" && !target.planAdmin));
const taskProgress = task => task?.progress ?? (task?.status === "done" ? 100 : 0);
const shortDate = date => date ? date.slice(5, 7) + "月" + date.slice(8, 10) + "日" : "未设日期";
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
const displayDay = () => {
  const date = today();
  const weekday = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", weekday: "short" }).format(new Date());
  return date.slice(0, 4) + "年" + date.slice(5, 7) + "月" + date.slice(8) + "日（" + weekday + "）";
};
function read(key, session = false) {
  try { return window[session ? "sessionStorage" : "localStorage"].getItem(PREFIX + key); }
  catch { return null; }
}
function keep(key, value, session = false) {
  try {
    const storage = window[session ? "sessionStorage" : "localStorage"];
    storage.setItem(PREFIX + key, value);
    return storage.getItem(PREFIX + key) === value;
  } catch { return false; }
}
function removePending(id) {
  try { window.sessionStorage.removeItem(PREFIX + id + ":pending"); } catch { /* storage may be disabled */ }
}
function removeJoin(id) {
  try { window.sessionStorage.removeItem(PREFIX + id + ":join"); } catch { /* storage may be disabled */ }
}
function startSession() {
  const path = window.location.pathname.match(/^\/kanban(?:\/([A-Za-z0-9_-]+))?\/?$/);
  const explicit = path?.[1];
  const id = explicit || (path && read("last"));
  if (!id || !ID.test(id)) return { id: "", token: "", pending: "" };
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const fromHash = explicit && fragment.get("invite");
  const fromJoin = explicit && fragment.get("join");
  const recovery = (explicit && fragment.get("recovery")) || read(id + ":recovery", true) || "";
  const pending = TOKEN.test(fromHash || "") ? fromHash : read(id + ":pending", true) || "";
  const token = [read(id + ":owner"), pending, read(id + ":member")].find(t => TOKEN.test(t || "")) || "";
  const join = JOIN_TOKEN.test(fromJoin || "") ? fromJoin : read(id + ":join", true) || "";
  return { id, token, pending: TOKEN.test(pending) ? pending : "", join: JOIN_TOKEN.test(join) ? join : "",
    recovery: RECOVERY_TOKEN.test(recovery) ? recovery : "" };
}
function cleanLocation(id) {
  window.history.replaceState(window.history.state, "", viewUrl(id, currentView()));
}
const currentView = () => new URLSearchParams(window.location.search).get("view") === "plans" ? "plans" : "board";
const viewUrl = (id, view) => "/kanban" + (id ? "/" + enc(id) : "") + (view === "plans" ? "?view=plans" : "");
function LaneSelect({ label, total, selected, busy, onChange }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.indeterminate = selected > 0 && selected < total; }, [selected, total]);
  return <input ref={ref} className="kb-task-check" type="checkbox" aria-label={label} title={label} checked={total > 0 && selected === total}
    disabled={busy || total === 0} onChange={e => onChange(e.target.checked)} />;
}
const shareUrl = (id, kind, token) => window.location.origin + "/kanban/" + enc(id) + "#" + kind + "=" + enc(token);
function describe(error) {
  if (error.detail) return error.detail;
  if (error.status === 409) return "看板已有人更新，本次未保存。请查看最新内容后重新提交。";
  if (error.status === 401 || error.status === 403) return "当前身份无权执行此操作，请检查你的成员邀请。";
  if (error.status === 404) return "未找到这条记录，请刷新看板。";
  if (error.status === 429) return "操作过于频繁，请稍后再试。";
  if (error.status === 400 || error.status === 422) return "提交内容无效，请检查名称、日期和字段长度。";
  if (error.status === 413) return "看板容量已满或内容过长，请缩短后再试。";
  return "未能连接看板，请检查网络后重试。";
}
function onAccent(hex) {
  const rgb = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (!rgb) return "#fff";
  const linear = rgb.slice(1).map(n => parseInt(n, 16) / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2] > .179 ? "#15100b" : "#fff";
}
async function request(url, token, { method = "GET", data, signal, responseType } = {}) {
  const response = await fetch(url, {
    method, signal, cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(data ? { "Content-Type": "application/json" } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = typeof body.message === "string" && /[\u3400-\u9fff]/.test(body.message) ? body.message.slice(0, 200) : "";
    throw Object.assign(new Error("Kanban request failed"), { status: response.status, code: body.code, detail });
  }
  return responseType === "blob" ? response.blob() : response.json();
}
function Modal({ title, children, onClose, busy, className = "" }) {
  const ref = useRef(null);
  const label = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el.open) el.showModal();
    const viewport = className === "kb-plan-dialog" ? window.visualViewport : null;
    const sync = () => {
      el.style.setProperty("--kb-visual-height", viewport.height + "px");
      el.style.setProperty("--kb-visual-top", viewport.offsetTop + "px");
    };
    if (viewport) { sync(); viewport.addEventListener("resize", sync); viewport.addEventListener("scroll", sync); }
    return () => {
      if (viewport) { viewport.removeEventListener("resize", sync); viewport.removeEventListener("scroll", sync); }
      if (el.open) el.close();
    };
  }, [className]);
  return <dialog ref={ref} className={`kb-modal ${className}`} aria-labelledby={label} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <div className="kb-modal-head"><h2 id={label}>{title}</h2><button type="button" className="kb-icon" aria-label="关闭窗口" onClick={onClose} disabled={busy}><X /></button></div>
    {children}
  </dialog>;
}
function TaskDetails({ board, task, readonly, onEdit }) {
  return <>
    <p className="kb-eyebrow">{readonly ? "历史快照 · 只读" : "任务手记"}</p>
    <h3 className="kb-detail-title">{task.title}</h3>
    <dl className="kb-details">
      <div><dt>负责人</dt><dd>{memberName(board, task)}</dd></div>
      <div><dt>截止日期</dt><dd>{task.dueDate || "未设置"}</dd></div>
      <div><dt>状态</dt><dd>{laneName(task.status)}</dd></div>
      <div><dt>任务进度</dt><dd>{taskProgress(task)}%</dd></div>
    </dl>
    <h4 className="kb-subhead">任务描述</h4>
    <p className="kb-description">{task.description || "尚未填写描述。"}</p>
    {!readonly && <div className="kb-actions"><button type="button" className="kb-primary" onClick={onEdit}>编辑任务</button></div>}
  </>;
}
function TaskEditor({ board, task, status, assignee, revision, onSave, busy, conflict }) {
  const [draft, setDraft] = useState(() => ({
    title: task?.title || "", description: task?.description || "", status: task?.status || status || "todo",
    assigneeId: task?.assigneeId || assignee || "", dueDate: task?.dueDate || "",
  }));
  const change = e => setDraft({ ...draft, [e.target.name]: e.target.value });
  const [progressInput, setProgressInput] = useState(null);
  const suggestedProgress = draft.status === task?.status ? taskProgress(task)
    : draft.status === "done" ? 100 : task?.status === "done" ? 0 : taskProgress(task);
  const progressValue = progressInput ?? String(suggestedProgress);
  const progressNumber = Number(progressValue);
  const progressValid = progressValue !== "" && Number.isInteger(progressNumber) && progressNumber >= 0 && progressNumber <= 100;
  const [accepted, setAccepted] = useState(null);
  const liveTask = task && board.tasks.find(t => t.id === task.id);
  return <form className="kb-form" onSubmit={e => {
    e.preventDefault();
    const fields = { ...draft, title: draft.title.trim() };
    if (!fields.title || !progressValid) return;
    if (progressInput !== null) fields.progress = progressNumber;
    const changed = task ? Object.fromEntries(Object.entries(fields).filter(([k,v]) =>
      k === "progress" ? v !== taskProgress(task) || draft.status !== task.status : v !== (task[k] || ""))) : fields;
    onSave(changed, accepted ?? revision);
  }}>
    <label>任务名称<input name="title" autoFocus required maxLength={120} value={draft.title} onChange={change} placeholder="给任务起个名字" /></label>
    <label>任务描述<textarea name="description" rows={5} maxLength={2000} value={draft.description} onChange={change} placeholder="记录目标、交付内容或协作备注…" /></label>
    <div className="kb-fields"><label>负责人<select name="assigneeId" value={draft.assigneeId} onChange={change}><option value="">未指派</option>
      {draft.assigneeId && !board.members.some(m => m.id === draft.assigneeId) && <option value={draft.assigneeId}>原负责人已移除</option>}
      {board.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <label>截止日期<input type="date" name="dueDate" value={draft.dueDate} onChange={change} /></label>
      <label>状态<select name="status" value={draft.status} onChange={change}>{LANES.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label></div>
    <div className="kb-progress-editor">
      <label>完成百分比（%）<input type="number" min="0" max="100" step="1" required inputMode="numeric"
        value={progressValue} onChange={e => setProgressInput(e.target.value)} /></label>
      <div className="kb-progress-track">
        <input type="range" min="0" max="100" step="1" aria-label="拖动设置完成百分比"
          value={progressValid ? progressNumber : suggestedProgress} onChange={e => setProgressInput(e.target.value)} />
        <div aria-hidden="true"><span>0%</span><span>100%</span></div>
      </div>
    </div>
    {!progressValid && <p className="kb-hint" role="status">请输入 0–100 的整数。</p>}
    {conflict && <div className="kb-reconcile">{liveTask && <details><summary>对照服务器最新任务</summary><TaskDetails board={board} task={liveTask} readonly /></details>}
      <label><input type="checkbox" checked={accepted === board.revision} onChange={e => setAccepted(e.target.checked ? board.revision : null)} /> 我已检查更新，以当前草稿继续</label></div>}
    <div className="kb-actions"><button className="kb-primary" disabled={busy || !draft.title.trim() || !progressValid || (conflict && accepted !== board.revision)}>{busy ? "正在保存…" : "保存任务"}</button></div>
  </form>;
}
function CreateTeam({ submit, busy }) {
  const [team, setTeam] = useState("");
  const [name, setName] = useState("");
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (team.trim() && name.trim()) submit({ teamName: team.trim(), ownerName: name.trim() }); }}>
    <p className="kb-hint">无需注册。团队创建后，这个浏览器将保留你的管理身份，请勿清除站点数据。</p>
    <label>团队名称<input required maxLength={60} autoFocus value={team} onChange={e => setTeam(e.target.value)} placeholder="例如：十二月设计迭代" /></label>
    <label>你的名字<input required maxLength={40} value={name} onChange={e => setName(e.target.value)} placeholder="团队成员如何称呼你？" /></label>
    <div className="kb-actions"><button className="kb-primary" disabled={busy || !team.trim() || !name.trim()}>{busy ? "正在创建…" : "创建团队"}</button></div>
  </form>;
}
function ShareCode({ share }) {
  const [qr, setQr] = useState("");
  const [copy, setCopy] = useState("");
  useEffect(() => {
    let live = true; setQr(""); setCopy("");
    QRCode.toDataURL(share.link, { width: 224, margin: 4, errorCorrectionLevel: "M" })
      .then(uri => { if (live) setQr(uri); }).catch(() => { if (live) setCopy("二维码不可用，请复制邀请链接。"); });
    return () => { live = false; };
  }, [share.link]);
  return <section className="kb-invite">
    <h3>{share.title}</h3><p>{share.note}</p>
    {qr && <img width="168" height="168" src={qr} alt={share.qrLabel} />}
    <label>{share.label}<input type="text" readOnly value={share.link} onFocus={e => e.target.select()} /></label>
    <div className="kb-share-actions">
      {share.open && <a className="kb-secondary" href={share.link} target="_blank" rel="noopener noreferrer">打开团队看板</a>}
      <button className="kb-secondary" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(share.link); setCopy("链接已复制。"); }
        catch { setCopy("无法自动复制，请选中上方链接并手动复制。"); }
      }}><Copy /> 复制链接</button>
    </div>
    <p role="status">{copy}</p>
  </section>;
}
function RecoverySettings({ board, reset, busy }) {
  const roster = [...board.members.filter(m => m.id === board.ownerId), ...board.members.filter(m => m.id !== board.ownerId)];
  const [target, setTarget] = useState("");
  return <section className="kb-form kb-join-option">
    <h3>账号找回</h3>
    <p className="kb-hint">管理员：{roster.filter(m => m.planAdmin).map(m => m.name).join("、")}。每个团队最多两位。</p>
    {board.self.planAdmin && <form className="kb-form" onSubmit={e => {
      e.preventDefault(); if (target) reset(target);
    }}>
      <label>选择要重置的成员<select required value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">请选择团队成员</option>
        {roster.map(m => <option key={m.id} value={m.id}>{m.name}{m.id === board.self.id ? "（我）" : ""}</option>)}
      </select></label>
      <p className="kb-hint">一次性链接仅发给本人，1 小时内有效。重新生成会作废上一个链接。</p>
      <button className="kb-secondary" disabled={busy || !target}>生成重置邀请</button>
    </form>}
  </section>;
}
function TeamPanel({ board, invite, add, issue, myAccess, credentials, roleChange, signOut, startReset, remove, busy }) {
  const [name, setName] = useState("");
  return <>
    <ul className="kb-roster">{board.members.map(m => <li key={m.id}><User /><span>{m.name}</span>
      {m.id === board.self.id ? <small>我 · {roleName(board.self.role)}{board.self.role === "owner" && m.planAdmin && " · 管理员"}</small> :
        (m.role === "admin" || m.id === board.ownerId) && <small>{roleName(m.id === board.ownerId ? "owner" : m.role)}</small>}
      <div className="kb-roster-actions">{board.self.role === "owner" && <button type="button" className="kb-link" disabled={busy}
        aria-label={(m.planAdmin ? "取消管理员：" : "设为管理员：") + m.name}
        onClick={() => roleChange(m.id, m.planAdmin ? "member" : "admin")}>{m.planAdmin ? "取消管理员" : "设为管理员"}</button>}
      {mayRemove(board,m) && <button type="button" className="kb-link kb-remove-member" disabled={busy}
        aria-label={"移除成员：" + m.name} onClick={() => remove(m)}>移除成员</button>}</div>
    </li>)}</ul>
    {board.self.role === "owner" ? <form className="kb-form" onSubmit={async e => { e.preventDefault(); if (name.trim() && await add(name.trim())) setName(""); }}>
      <label>成员姓名<input required value={name} maxLength={40} placeholder="输入成员姓名" onChange={e => setName(e.target.value)} /></label>
      <button className="kb-secondary" disabled={busy || !name.trim()}><Plus /> 添加成员</button>
    </form> : <p className="kb-hint">只有团队创建者可以添加成员。</p>}
    {board.self.role === "owner" && <section className="kb-form kb-join-option">
      <h3>让成员自行加入</h3>
      <p className="kb-hint">无需预填姓名。邀请有效期 7 天；生成新邀请后，旧邀请失效，已加入的成员不受影响。</p>
      <button type="button" className="kb-secondary" disabled={busy} onClick={issue}>生成团队邀请</button>
    </section>}
    <div className="kb-share-actions">
      {board.self.role !== "owner" && <button type="button" className="kb-secondary" onClick={myAccess}>我的访问链接</button>}
      <button type="button" className="kb-secondary" onClick={credentials}>登录账号设置</button>
      {board.self.username && <button type="button" className="kb-secondary" onClick={signOut}>退出团队登录</button>}
    </div>
    <RecoverySettings board={board} reset={startReset} busy={busy} />
    {invite && <ShareCode key={invite.link} share={invite} />}
  </>;
}
function parseBoardAddress(value) {
  const clean = value.trim();
  if (BOARD_ID.test(clean)) return clean;
  try {
    const path = new URL(clean, window.location.origin).pathname;
    const id = /^\/kanban\/([^/]+)\/?$/.exec(path)?.[1];
    return BOARD_ID.test(id || "") ? id : "";
  } catch { return ""; }
}
function LoginPanel({ boardId, submit, forgot, busy }) {
  const [address, setAddress] = useState(boardId || "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const id = parseBoardAddress(address);
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (id && username && password) submit(id, { username, password }); }}>
    <p className="kb-hint">仅使用本团队的敏捷看板账号，与古龙官网账号无关。</p>
    <label>团队地址或 ID<input required value={address} onChange={e => setAddress(e.target.value)} placeholder="粘贴团队看板地址或输入团队 ID" /></label>
    <label>登录用户名<input required autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></label>
    <label>登录密码<input required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
    {address && !id && <p className="kb-hint">请输入有效的团队看板地址或 ID。</p>}
    <div className="kb-actions">
      <button type="button" className="kb-link" disabled={busy} onClick={forgot}>忘记账号或密码？</button>
      <button className="kb-primary" disabled={busy || !id || !username || !password}>{busy ? "正在登录…" : "登录团队"}</button>
    </div>
  </form>;
}
function ResetLoginPanel({ submit, busy, cancel }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const valid = Boolean(username && password && password === repeat);
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (valid) submit({ username, password }); }}>
    <p className="kb-hint">请为你原来的团队身份设置新用户名和密码。完成后旧密码、登录会话和个人访问链接将失效，任务和历史不受影响。</p>
    <label>新登录用户名<input required autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} /></label>
    <label>新登录密码<input required type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
    <label>确认新密码<input required type="password" autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
    {repeat && password !== repeat && <p className="kb-hint">两次输入的密码不一致。</p>}
    <div className="kb-actions">
      <button type="button" className="kb-secondary" onClick={cancel} disabled={busy}>取消</button>
      <button className="kb-primary" disabled={busy || !valid}>确认重置</button>
    </div>
  </form>;
}
function ReplaceAdminPanel({ board, target, submit, busy, cancel }) {
  const [replace, setReplace] = useState("");
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (replace) submit(replace); }}>
    <p className="kb-hint">已有两位管理员。请选择由「{target.name}」接替哪一位。原管理员未使用的重置邀请也将作废。</p>
    <label>被替换的管理员<select required value={replace} onChange={e => setReplace(e.target.value)}>
      <option value="">请选择现任管理员</option>
      {board.members.filter(m => m.planAdmin).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select></label>
    <div className="kb-actions"><button type="button" className="kb-secondary" onClick={cancel} disabled={busy}>取消</button>
      <button className="kb-primary" disabled={busy || !replace}>确认替换</button></div>
  </form>;
}
function CredentialsPanel({ board, submit, busy }) {
  const [username, setUsername] = useState(board.self.username || "");
  const [password, setPassword] = useState("");
  const [currentPassword, setCurrent] = useState("");
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (username && password) submit({ username, password,
    ...(board.self.username ? { currentPassword } : {}) }); }}>
    <p className="kb-hint">用户名在本团队内唯一。请记住密码，并保存下面不含凭据的团队地址。</p>
    <label>团队登录地址<input readOnly value={window.location.origin + "/kanban/" + board.id} onFocus={e => e.target.select()} /></label>
    <label>登录用户名<input required autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></label>
    {board.self.username && <label>当前密码<input required type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrent(e.target.value)} /></label>}
    <label>{board.self.username ? "新密码" : "设置密码"}<input required type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
    <div className="kb-actions"><button className="kb-primary" disabled={busy || !username || !password || (!!board.self.username && !currentPassword)}>保存登录账号</button></div>
  </form>;
}
function JoinTeam({ submit, busy }) {
  const [name, setName] = useState("");
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); if (name.trim()) submit(name.trim()); }}>
    <p className="kb-hint">填写显示给团队成员的姓名即可加入，无需注册。</p>
    <label>你的姓名<input autoFocus required maxLength={40} value={name} onChange={e => setName(e.target.value)} placeholder="团队成员如何称呼你？" /></label>
    <div className="kb-actions"><button className="kb-primary" disabled={busy || !name.trim()}>{busy ? "正在加入…" : "加入团队"}</button></div>
  </form>;
}
const memberShare = (id, token) => ({
  title: "你的团队看板访问凭据", label: "团队看板链接", qrLabel: "团队看板访问二维码",
  note: "点击链接或在另一台设备扫码，即可用你的成员身份打开看板。请私下保存，不要转发给他人。",
  link: shareUrl(id, "invite", token), open: true,
});
function ThemePanel({ theme, busy, preview, save, status }) {
  const change = (key, value) => preview({ ...theme, [key]: value });
  return <form className="kb-form" onSubmit={e => { e.preventDefault(); save(theme); }}>
    <p className="kb-hint">只改变你自己的看板。点击主题立即应用并保存，自定义颜色和字号可先预览再保存。</p>
    <div className="kb-theme-grid" role="group" aria-label="七套预设主题">{KANBAN_PRESETS.map(preset =>
      <button className="kb-theme-option" type="button" key={preset.style} disabled={busy} aria-pressed={theme.style === preset.style}
        onClick={() => save(preset)}>
        <span className="kb-theme-swatch" aria-hidden="true" style={{background:preset.paper,color:preset.ink,borderColor:preset.accent}}>
          Aa <i style={{background:preset.accent}} />
        </span>
        <span>{preset.name}</span>
      </button>)}</div>
    <fieldset disabled={busy}><legend>自定义配色与字号</legend><div className="kb-fields">
      <label>背景色<input type="color" value={theme.paper} onChange={e => change("paper", e.target.value)} /></label>
      <label>强调色<input type="color" value={theme.accent} onChange={e => change("accent", e.target.value)} /></label>
      <label>文字色<input type="color" value={theme.ink} onChange={e => change("ink", e.target.value)} /></label>
      <label>基准字号<select value={theme.fontSize} onChange={e => change("fontSize", Number(e.target.value))}>{Array.from({ length: 13 }, (_, i) => i + 12).map(n => <option key={n} value={n}>{n} px</option>)}</select></label>
    </div></fieldset>
    <div className="kb-actions"><span className="kb-hint" role="status">{busy ? "正在保存…" : status}</span><button className="kb-primary" disabled={busy}>保存我的外观</button></div>
  </form>;
}
function HistoryPanel({ session, board, filter, update, openTask }) {
  const [result, setResult] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController(); setResult(null);
    if (!filter.date) return () => ctrl.abort();
    const timer = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ date: filter.date, member: filter.member.trim() });
        const data = await request(base(session.id) + "/history?" + qs, session.token, { signal: ctrl.signal });
        if (!ctrl.signal.aborted) setResult({ tasks: data.tasks });
      } catch (e) { if (!ctrl.signal.aborted) setResult({ error: describe(e) }); }
    }, 200);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
  }, [session.id, session.token, filter.date, filter.member, attempt, board.revision]);
  return <>
    <p className="kb-hint">按北京时间回看所选日期结束时的任务。</p>
    <div className="kb-form kb-fields"><label>查询日期<input type="date" value={filter.date} max={today()} onChange={e => update({ ...filter, date: e.target.value })} /></label>
      <label>成员姓名<input value={filter.member} maxLength={40} onChange={e => update({ ...filter, member: e.target.value })} placeholder="全部成员" /></label></div>
    {result?.error ? <p role="alert">{result.error} <button className="kb-link" onClick={() => retry(v => v + 1)}>重试</button></p> :
      !result ? <p className="kb-hint" role="status">{filter.date ? "正在查阅记录…" : "请选择日期。"}</p> :
      !result.tasks.length ? <p className="kb-hint" role="status">这一天没有符合条件的任务。</p> :
      <ul className="kb-history">{result.tasks.map(t => <li key={t.id}><button type="button" onClick={() => openTask(t)}><b>{t.title}</b><small>{memberName(board, t)} · {laneName(t.status)}</small></button></li>)}</ul>}
  </>;
}
export default function KanbanPage() {
  const [session, setSession] = useState(startSession);
  const [board, setBoard] = useState(null);
  const [view, setView] = useState(currentView);
  const [selected, select] = useState("");
  const [checked, setChecked] = useState({});
  const [modal, setModal] = useState(null);
  const [invite, setInvite] = useState(null);
  const [notice, setNotice] = useState("");
  const [connection, setConnection] = useState("");
  const [warning, setWarning] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [drop, setDrop] = useState("");
  const [historyFilter, setHistoryFilter] = useState(() => ({ date: today(), member: "" }));
  const [attempt, retry] = useState(0);
  const [initialPlan,setInitialPlan]=useState(null);
  const [planTick,setPlanTick]=useState(0);
  const [themePreview, setThemePreview] = useState(null);
  const [appearanceStatus, setAppearanceStatus] = useState("");
  const drag = useRef(null), saving = useRef(false);
  useEffect(() => {
    const syncView = () => setView(currentView());
    window.addEventListener("popstate", syncView);
    return () => window.removeEventListener("popstate", syncView);
  }, []);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const commitBoard = useCallback(next => {
    setBoard(prev => prev?.id === next.id && prev.revision > next.revision ? prev : next);
  }, []);
  const refresh = useCallback(async (s, signal) => {
    const data = await request(base(s.id), s.token, { signal });
    if (signal?.aborted || sessionRef.current !== s) return null;
    commitBoard(data.board); setConnection(""); return data.board;
  }, [commitBoard]);
  const planCall = useCallback((suffix, options) => request(base(session.id) + suffix, session.token, options), [session.id, session.token]);
  const planRefresh = useCallback(() => refresh(session).catch(() => {}), [refresh, session]);
  const planCards=usePlanCards({boardId:board?.id,revision:board?.revision,active:view!=="plans",call:planCall,refreshTick:planTick});
  useEffect(() => {
    if (session.join && window.location.hash && keep(session.id + ":join", session.join, true)) cleanLocation(session.id);
  }, [session.id, session.join]);
  useEffect(() => {
    if (session.recovery && window.location.hash && keep(session.id + ":recovery", session.recovery, true)) cleanLocation(session.id);
  }, [session.id, session.recovery]);
  useEffect(() => {
    if (!session.id || !session.token || session.recovery) return;
    const ctrl = new AbortController();
    if (session.pending && window.location.hash && keep(session.id + ":pending", session.pending, true)) cleanLocation(session.id);
    let inFlight = false;
    const poll = async () => {
      if (inFlight || ctrl.signal.aborted) return;
      inFlight = true;
      try {
        const latest = await refresh(session, ctrl.signal);
        if (!latest) return;
        const saved = keep(sessionKey(session.id, latest.self.role), session.token);
        keep("last", session.id);
        if (saved) { removePending(session.id); removeJoin(session.id); if (window.location.hash || window.location.pathname === "/kanban") cleanLocation(session.id); }
        else setWarning("浏览器未允许保存身份。请保留此页面与个人邀请链接。");
      } catch (e) {
        if (ctrl.signal.aborted) return;
        if ([401,403,404].includes(e.status) && session.pending && session.pending !== session.token) {
          setSession({ ...session, token: session.pending }); setBoard(null);
        } else if ([401,403,404].includes(e.status) && session.join) {
          setBoard(null); setConnection(""); setSession({ ...session, token: "", pending: "" });
        } else {
          if ([401,403,404].includes(e.status)) setBoard(null);
          setConnection(describe(e));
        }
      } finally { inFlight = false; }
    };
    void poll();
    const visible = () => { if (!document.hidden) void poll(); };
    const timer = window.setInterval(visible, 10000);
    document.addEventListener("visibilitychange", visible);
    return () => { ctrl.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [session, refresh, attempt]);
  const open = next => { setModal(next); setNotice(""); setConflict(false); setInvite(null); setThemePreview(null); setAppearanceStatus(""); };
  const close = () => open(null);
  const createTeam = () => open({ type: "create" });
  const access = action => { if (board) action(); else if (!session.id) createTeam(); else setNotice("需要此团队的有效成员身份，请使用创建者发送的专属邀请。"); };
  const perform = async fn => {
    if (saving.current) return false;
    saving.current = true; setBusy(true); setNotice("");
    try { await fn(); return true; }
    catch (e) {
      setNotice(describe(e));
      if (e.status === 409 && e.code === "REVISION_CONFLICT") {
        setConflict(true);
        try { await refresh(session); } catch { setConnection("无法载入最新看板，请刷新后重试。"); }
      }
      return false;
    } finally { saving.current = false; setBusy(false); }
  };
  const write = (path, method, fields, revision, success) => perform(async () => {
    const result = await request(base(session.id) + path, session.token, { method, data: { ...fields, revision } });
    success?.(result);
    try { await refresh(session); } catch { setConnection("操作已保存，但刷新失败。请重试同步。"); }
  });
  const login = (id, fields) => perform(async () => {
    const res = await request(base(id) + "/login", "", { method: "POST", data: fields });
    if (res.boardId !== id || !TOKEN.test(res.token)) throw new Error("Invalid login response");
    cleanLocation(id);
    setBoard(null); select(""); setChecked({}); setConnection(""); setWarning("");
    setSession({ id, token: res.token, pending: "" }); close();
  });
  const saveCredentials = fields => perform(async () => {
    const res = await request(base(session.id) + "/login-credentials", session.token, { method: "PUT", data: fields });
    if (!TOKEN.test(res.token)) throw new Error("Invalid credentials response");
    keep(sessionKey(session.id, board.self.role), res.token);
    setSession({ id:session.id, token:res.token, pending:"" });
    open({ type:"team" }); setNotice("团队登录账号已保存。");
  });
  const signOut = () => {
    for (const role of ["owner","member"]) {
      try { window.localStorage.removeItem(PREFIX + sessionKey(session.id, role)); } catch {}
    }
    removePending(session.id); removeJoin(session.id); cleanLocation(session.id);
    setBoard(null); select(""); setChecked({}); setConnection(""); setWarning("");
    setSession({ id:session.id, token:"", pending:"" }); open({ type:"login" });
  };
  const clearRecovery = () => {
    try { window.sessionStorage.removeItem(PREFIX + session.id + ":recovery"); } catch {}
    cleanLocation(session.id);
  };
  const cancelRecovery = () => {
    clearRecovery(); setSession({ ...session, recovery: "" }); setNotice("");
  };
  const resetLogin = fields => perform(async () => {
    const result = await request(base(session.id) + "/account-recovery/redeem", session.recovery, { method:"POST", data:fields });
    if (result.boardId !== session.id || !TOKEN.test(result.token)) throw new Error("Invalid recovery response");
    for (const role of ["owner", "member"]) {
      try { window.localStorage.removeItem(PREFIX + sessionKey(session.id, role)); } catch {}
    }
    clearRecovery(); removePending(session.id); removeJoin(session.id);
    setBoard(null); select(""); setChecked({}); setConnection("");
    setSession({ id: session.id, token: result.token, pending:"" });
    close();
  });
  const makeTeam = fields => perform(async () => {
    // Do not create an unrecoverable anonymous owner if persistence is unavailable.
    if (!keep("storage-check", "ok")) { setNotice("请先允许本站点保存浏览器数据，再创建团队。"); return; }
    const res = await request("/api/kanban/boards", "", { method: "POST", data: fields });
    if (!ID.test(res.boardId) || !TOKEN.test(res.token)) throw new Error("Invalid board response");
    if (!keep(res.boardId + ":owner", res.token)) setWarning("团队已创建，但身份未能永久保存。请保持本页打开。");
    keep("last", res.boardId); cleanLocation(res.boardId);
    setBoard(null); select(""); setConnection(""); setSession({ id: res.boardId, token: res.token, pending: "" }); close();
  });
  const joinTeam = name => perform(async () => {
    if (!keep("storage-check", "ok")) { setNotice("请允许浏览器保存网站数据，再加入团队。"); return; }
    const res = await request(base(session.id) + "/join", session.join, { method: "POST", data: { name } });
    if (res.boardId !== session.id || !TOKEN.test(res.token)) throw new Error("Invalid join response");
    if (!keep(res.boardId + ":member", res.token)) setWarning("浏览器未允许保存身份，请复制链接或保存二维码。");
    keep("last", res.boardId); removeJoin(res.boardId); cleanLocation(res.boardId);
    setBoard(null); select(""); setConnection(""); setSession({ id: res.boardId, token: res.token, pending: "" });
    open({ type: "memberAccess", share: memberShare(res.boardId, res.token) });
  });
  const move = (task, status, revision = board?.revision) => {
    if (!task || !board || status === task.status) return;
    if (task.nodeId) {
      if (!task.canEdit || (task.hasChildren && status!=="doing")) return;
      void perform(async()=>{
        try {await planCall("/plan-tree/"+task.month+"/"+task.nodeId,{method:"PATCH",
          data:{revision,transition:{from:task.status,to:status}}});}
        finally {setPlanTick(t=>t+1);}
      });
      return;
    }
    void write("/tasks/" + enc(task.id), "PATCH", { status }, revision, () => uncheck([task.id]));
  };
  const uncheck = ids => setChecked(prior => {
    const next = { ...prior };
    for (const id of ids) delete next[id];
    return next;
  });
  const goView = next => {
    if (next !== currentView()) window.history.pushState(window.history.state, "", viewUrl(session.id, next));
    setView(next);
  };
  const openPlan = task => {
    setInitialPlan({ month:task.month,node:task.nodeId }); close(); goView("plans");
  };
  const chooseMember = id => { select(id); setChecked({}); goView("board"); };
  const toggleTasks = (list, on) => setChecked(prior => {
    const next = { ...prior };
    for (const task of list) {
      if (on) next[task.id] = task.status;
      else delete next[task.id];
    }
    return next;
  });
  useEffect(() => {
    const present = new Map((board?.tasks || []).map(task => [task.id, task.status]));
    setChecked(prior => {
      const valid = Object.entries(prior).filter(([id, status]) => present.get(id) === status);
      return valid.length === Object.keys(prior).length ? prior : Object.fromEntries(valid);
    });
  }, [board?.tasks]);
  const forMember = selected && board?.members.find(m => m.id === selected);
  const removeTarget = modal?.type === "removeMember" && board?.members.find(m => m.id === modal.target.id);
  const tasks = [...(board?.tasks || []), ...planCards.tasks].filter(t =>
    !forMember || (t.nodeId ? t.ownerId === selected || t.executorIds.includes(selected) : t.assigneeId === selected));
  const liveDetail = modal?.type === "detail" && board?.tasks.find(t => t.id === modal.id);
  const planDetail = modal?.type === "planDetail" && planCards.tasks.find(t => t.id === modal.id);
  const theme = { ...DEFAULT_THEME, ...board?.theme, ...board?.appearance, ...themePreview };
  const cssVars = { "--kb-paper": theme.paper, "--kb-accent": theme.accent, "--kb-on-accent": onAccent(theme.accent), "--kb-ink": theme.ink, "--kb-scale": (Number(theme.fontSize) || KANBAN_DEFAULT_FONT_SIZE) / 16 };
  const preview = next => { setThemePreview(next); setAppearanceStatus(""); };
  const saveAppearance = async ({ style, accent, ink, paper, fontSize }) => {
    const appearance = { style, accent, ink, paper, fontSize };
    preview(appearance);
    if (await write("/appearance", "PATCH", { appearance }, board.revision, result => {
      setBoard(prev => prev?.id === board.id ? { ...prev, appearance: result.appearance } : prev);
    })) {
      setThemePreview(null);
      setAppearanceStatus("已保存，仅自己可见");
    }
  };
  const alert = notice && <p className="kb-alert" role="alert">{notice}</p>;
  const loading = session.token && !board && !connection;
  const planning = view === "plans";
  const heading = planning ? "团队计划" : forMember ? forMember.name + "的看板" : "全员看板";
  const teamName = board?.teamName || (loading ? "载入团队中" : "团队工作台");
  const openEditor = status => access(() => open({ type: "editor", status, revision: board.revision }));
  return <div className="kb-page" data-kb-style={theme.style} data-kb-tinted={theme.style !== "paper" || theme.paper !== DEFAULT_THEME.paper || undefined} style={cssVars}>
    <header className="kb-header">
      <nav className="kb-crumb" aria-label="面包屑"><a className="kb-brand" href="/" referrerPolicy="no-referrer"><Feather />古龙</a>
        <i>/</i><a href="/workflows" referrerPolicy="no-referrer">工作流</a><i>/</i><span aria-current="page">敏捷看板</span></nav>
      <nav className="kb-tools" aria-label="看板工具">
        <button type="button" onClick={() => access(() => open({ type: "theme", revision: board.revision }))}><Palette /><span>外观</span><CaretDown className="kb-caret" /></button>
        <button type="button" onClick={() => access(() => open({ type: "team" }))}><Users /><span>团队管理</span></button>
        <button type="button" onClick={() => access(() => open({ type: "history" }))}><Clock /><span>历史记录</span></button>
        {!board && !planning && <button type="button" onClick={() => open({ type:"login" })}><User /><span>团队登录</span></button>}
      </nav>
    </header>
    <div className="kb-body"><aside className="kb-sidebar" aria-label="成员筛选"><div className="kb-side-inner">
      <a href={viewUrl(session.id, "plans")} className={"kb-filter kb-plans-nav" + (planning ? " is-active" : "")}
        aria-current={planning ? "page" : undefined} onClick={e => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault(); if(!planning)setInitialPlan(null); goView("plans");
        }}><ChartBar />团队计划</a>
      <button type="button" className={"kb-filter kb-all" + (!planning && !forMember ? " is-active" : "")} onClick={() => chooseMember("")} aria-pressed={!planning && !forMember}><SquaresFour />全员看板</button>
      <h2 className={board ? "kb-roster-heading" : undefined}>团队成员{board && <> <span className="kb-member-count">{board.members.length} 人</span></>}</h2><div className="kb-member-list">{(board?.members || []).map(m => <button type="button" key={m.id} onClick={() => chooseMember(m.id)} aria-pressed={!planning && m.id === selected}
        className={"kb-filter" + (!planning && m.id === selected ? " is-active" : "")}><User /><span>{m.name}</span></button>)}</div>
      {board && <select className="kb-member-picker" aria-label="选择团队成员" value={planning ? "" : forMember?.id || ""}
        onChange={e => chooseMember(e.target.value)}>
        <option value="">{planning ? "查看成员看板…" : "全员看板"}</option>
        {board.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>}
      {!board && <p className="kb-side-empty">{loading ? "正在载入…" : "尚未加入团队"}</p>}
    </div></aside>
    <main className="kb-main"><div className="kb-heading"><div className="kb-heading-info"><h1 title={heading}>{heading}</h1>
      <div className="kb-context"><span className="kb-context-team" title={teamName}><Users /><b>{teamName}</b></span>
        <span className="kb-context-date" title={displayDay()}><CalendarBlank /><time dateTime={today()} aria-label={displayDay()}>
          <span className="kb-date-full">{displayDay()}</span><span className="kb-date-short">{today().slice(5).replace("-", "/")}</span>
        </time></span></div></div>
      {!planning && <button type="button" className="kb-primary kb-new" disabled={!!loading || busy} onClick={() => board ? openEditor("todo") : createTeam()}><Plus />{board ? "新建任务" : "创建团队"}</button>}
      {planning && !board && <button type="button" className="kb-primary kb-new" onClick={() => open({ type: "login" })}>团队登录</button>}
    </div>
    {connection && <div className="kb-banner" role="status">{connection} <button type="button" className="kb-link" onClick={() => retry(v => v + 1)}><ArrowClockwise /> 重试</button></div>}
    {warning && <div className="kb-banner" role="status">{warning}</div>}{!modal && alert}
    {!board && !loading && !connection && <div className="kb-banner">{session.id ? "此设备尚未加入这个团队。请使用创建者发给你的专属邀请链接。" : "创建团队，或打开团队发来的专属邀请，即可开始协作。"}</div>}
    {planning && board && <KanbanPlanWorkspace key={board.id + ":" + board.self.id} board={board} Dialog={Modal}
      today={today()} call={planCall} initialPlan={initialPlan}>
      <KanbanPlans board={board} Dialog={Modal} today={today()} call={planCall} refresh={planRefresh}
        openTask={id => open({ type: "detail", id })} />
    </KanbanPlanWorkspace>}
    {!planning && board && planCards.error && <div className="kb-banner" role="status">{planCards.error} <button type="button" className="kb-link" onClick={()=>setPlanTick(t=>t+1)}>重试</button></div>}
    {!planning && <section className="kb-lanes" aria-label="任务看板">{LANES.map(({ id, name, icon: Icon, next, action, batch }) => {
      const list = tasks.filter(t => t.status === id);
      const manual = list.filter(t=>!t.nodeId);
      const ids = manual.filter(t => checked[t.id] === id).map(t => t.id);
      return <section key={id} aria-label={name} className={"kb-lane kb-" + id + (drop === id ? " kb-drop" : "")}
        onDragOver={e => { if (drag.current && !busy) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setDrop(id); } }}
        onDrop={e => { if (!drag.current) return; e.preventDefault(); const d = drag.current; drag.current = null; setDrop(""); move(tasks.find(t => t.id === d.id), id, d.revision); }}>
        <div className="kb-lane-head">
          <div className="kb-lane-label"><LaneSelect label={"全选" + name + (manual.length!==list.length?"手动":"") + "任务"} total={manual.length} selected={ids.length} busy={busy}
            onChange={on => toggleTasks(manual, on)} /><Icon /><h2>{name}</h2><span className="kb-lane-count" aria-label={list.length + " 个任务"}>{list.length}</span></div>
          {ids.length > 0 && <button type="button" className="kb-lane-action" disabled={busy} onClick={() =>
            write("/tasks/batch-status", "PATCH", { taskIds: ids, fromStatus: id }, board.revision, () => uncheck(ids))}>
            {batch}（{ids.length}）</button>}
        </div>
        <div className="kb-stack">{list.map(task => <article key={task.id} className="kb-card" draggable={!busy && (!task.nodeId || task.canEdit && !task.hasChildren)}
          onDragStart={e => { drag.current = { id: task.id, revision: task.nodeId?task.revision:board.revision }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", task.id); }}
          onDragEnd={() => { drag.current = null; setDrop(""); }}>
          <div className="kb-card-top">{task.nodeId ? <ChartBar aria-label="来自团队计划"/> : <input className="kb-task-check" type="checkbox" disabled={busy} aria-label={"选中任务：" + task.title}
            checked={checked[task.id] === id} onChange={e => toggleTasks([task], e.target.checked)} />}
            <button type="button" className="kb-title" onClick={() => open({ type: task.nodeId?"planDetail":"detail", id: task.id })}>{task.nodeId?planTitle(task):task.title}</button>
            <span className="kb-progress-value" aria-label={"任务进度 " + taskProgress(task) + "%"}>{taskProgress(task)}%</span>
          </div>
          <div className="kb-card-meta"><span><User />{task.nodeId ? board.members.find(m=>m.id===task.ownerId)?.name || (task.executorIds.length+" 位执行人") : memberName(board, task)}</span>
            <span><CalendarBlank />{task.nodeId?planTime(task.dueAt):shortDate(task.dueDate)}</span>
            {action && (!task.nodeId || task.canEdit && (next==="doing" || !task.hasChildren)) && <button type="button" className="kb-card-action" disabled={busy}
              onClick={() => move(task,next,task.nodeId?task.revision:board.revision)}>{action}</button>}
            {task.nodeId && task.hasChildren && id==="doing" && <small>随下级任务完成</small>}</div>
          {(!task.nodeId || task.canEdit && !task.hasChildren) && <DotsSixVertical className="kb-grip" aria-hidden="true" weight="bold" />}
        </article>)}
        {!list.length && <p className="kb-empty">{loading ? "正在整理任务…" : board ? "暂无" + name + "任务" : "暂无任务"}</p>}</div>
      </section>;
    })}</section>}
    {!planning && board && planCards.hasMore && <button type="button" className="kb-secondary" disabled={planCards.pending}
      onClick={planCards.more}>加载更早的计划任务</button>}</main></div>
    {!modal && session.recovery && <Modal title="重设团队登录账号" busy={busy} onClose={cancelRecovery}>
      {alert}<ResetLoginPanel busy={busy} submit={resetLogin} cancel={cancelRecovery} />
    </Modal>}
    {!modal && !session.recovery && session.join && !session.token && <Modal title="加入敏捷看板团队" busy={busy}
      onClose={() => { removeJoin(session.id); cleanLocation(session.id); setSession({ ...session, join: "" }); setNotice(""); }}>
      {alert}<JoinTeam busy={busy} submit={joinTeam} />
    </Modal>}
    {modal && <Modal key={modal.type} busy={busy} title={{create:"创建团队",login:"团队登录",forgot:"找回团队账号",replaceAdmin:"更换团队管理员",removeMember:"移除团队成员",credentials:"登录账号设置",team:"团队管理",theme:"看板外观",history:"历史记录",historical:"历史任务详情",detail:"任务详情",planDetail:"计划任务详情",memberAccess:"已加入 · 团队看板",editor:modal.task ? "编辑任务" : "新建任务"}[modal.type]}
      onClose={() => modal.type === "historical" ? open({ type: "history" }) : modal.type === "removeMember" && board ? open({ type:"team" }) : close()}>
      {alert}{connection && <p role="status" className="kb-hint">{connection}</p>}
      {modal.type === "create" && <CreateTeam busy={busy} submit={makeTeam} />}
      {modal.type === "login" && <LoginPanel boardId={session.id} submit={login} forgot={() => open({ type:"forgot" })} busy={busy} />}
      {modal.type === "forgot" && <div className="kb-form">
        <p>请联系本团队管理员，在「团队管理 → 账号找回」为你生成一次性重置链接或二维码。</p>
        <p className="kb-hint">打开链接后自行设置新用户名和密码，不需要提供旧密码。请勿转发链接。</p>
        <button type="button" className="kb-secondary" onClick={() => open({ type:"login" })}>返回团队登录</button>
      </div>}
      {modal.type === "memberAccess" && <ShareCode share={modal.share} />}
      {board && <>
        {modal.type === "detail" && (liveDetail ? <TaskDetails board={board} task={liveDetail} onEdit={() => open({ type:"editor", task: liveDetail, revision: board.revision })} /> : <p>任务已不存在。</p>)}
        {modal.type === "planDetail" && (planDetail ? <PlanCardDetails task={planDetail} members={board.members} call={planCall}
          openPlan={()=>openPlan(planDetail)}/> : <p>此计划任务已取消分配。</p>)}
        {modal.type === "editor" && <TaskEditor board={board} task={modal.task} status={modal.status} assignee={modal.task ? "" : forMember?.id} revision={modal.revision} conflict={conflict} busy={busy}
          onSave={(fields, revision) => Object.keys(fields).length ? write(modal.task ? "/tasks/" + enc(modal.task.id) : "/tasks", modal.task ? "PATCH" : "POST", fields, revision, close) : close()} />}
        {modal.type === "team" && <TeamPanel board={board} busy={busy} invite={invite}
          credentials={() => open({ type:"credentials" })} signOut={signOut}
          remove={target => open({ type:"removeMember", target, revision:board.revision })}
          startReset={memberId => write("/members/" + enc(memberId) + "/recovery-invite", "POST", {}, board.revision, res => {
            if (!RECOVERY_TOKEN.test(res.token)) return;
            setInvite({ title:res.member.name + "的账号重置邀请", note:"1 小时内有效，仅可使用一次。请私下发给该成员本人。",
              label:"重置邀请链接", qrLabel:"账号重置二维码", link:shareUrl(board.id, "recovery", res.token) });
          })}
          roleChange={(memberId, role) => {
            const target = board.members.find(m => m.id === memberId);
            if (role === "admin" && board.members.filter(m => m.planAdmin).length >= 2 && target) open({ type:"replaceAdmin", target });
            else void write("/members/" + enc(memberId) + "/role", "PATCH", { role }, board.revision);
          }}
          myAccess={() => setInvite(memberShare(board.id, session.token))}
          issue={() => write("/join-invite", "POST", {}, board.revision, res => {
            setInvite({ title:"团队邀请已生成", note:"持有此邀请的人可填写自己的姓名加入团队，请只发给预期成员。",
              label:"团队邀请链接", qrLabel:"团队邀请二维码", link:shareUrl(board.id, "join", res.token) });
          })}
          add={name => write("/members", "POST", { name }, board.revision, res => {
            setInvite({ title:res.member.name + "的专属邀请", note:"成员已添加。此链接代表该成员的身份，请只发给本人。",
              label:"邀请链接", qrLabel:"成员专属邀请二维码", link:shareUrl(board.id, "invite", res.token) });
          })} />}
        {modal.type === "removeMember" && <div className="kb-form kb-remove-confirm">
          <p>确定将 <strong>{modal.target.name}</strong> 移出团队？该成员的登录、专属邀请和重置链接将失效。已有任务和计划历史会保留。</p>
          <p className="kb-hint">为防止通过旧链接重新加入，原有通用团队邀请也会失效；创建者可按需重新生成。</p>
          {(!mayRemove(board,removeTarget) || modal.revision !== board.revision) && <p role="status">成员或看板已更新，请返回团队管理重新确认。</p>}
          <div className="kb-actions">
            <button type="button" className="kb-secondary" autoFocus disabled={busy} onClick={() => open({ type:"team" })}>取消</button>
            <button type="button" className="kb-primary kb-danger" disabled={busy || !mayRemove(board,removeTarget) || modal.revision !== board.revision}
              onClick={() => write("/members/" + enc(modal.target.id), "DELETE", {}, modal.revision, () => {
                if (selected === modal.target.id) select("");
                open({ type:"team" }); setNotice("已移除成员。");
              })}>{busy ? "正在移除…" : "确认移除"}</button>
          </div>
        </div>}
        {modal.type === "credentials" && <CredentialsPanel board={board} submit={saveCredentials} busy={busy} />}
        {modal.type === "replaceAdmin" && <ReplaceAdminPanel board={board} target={modal.target} busy={busy}
          cancel={() => open({ type:"team" })} submit={replaceMemberId => write("/members/" + enc(modal.target.id) + "/role",
            "PATCH", { role:"admin", replaceMemberId }, board.revision, () => open({ type:"team" }))} />}
        {modal.type === "theme" && <ThemePanel theme={theme} busy={busy} preview={preview} save={saveAppearance} status={appearanceStatus} />}
        {modal.type === "history" && <HistoryPanel session={session} board={board} filter={historyFilter} update={setHistoryFilter} openTask={task => open({ type:"historical", task })} />}
        {modal.type === "historical" && <><TaskDetails board={board} task={modal.task} readonly /><div className="kb-actions"><button type="button" className="kb-secondary" onClick={() => open({ type:"history" })}>返回历史记录</button></div></>}
      </>}
    </Modal>}
  </div>;
}
