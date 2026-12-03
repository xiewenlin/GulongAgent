import React, { useEffect, useRef, useState } from "react";
import KanbanReport, { KanbanProgressCards } from "./KanbanReport.jsx";

const DAY = 86_400_000;
const MAX_TEAM_PLAN_ITEMS = 30;
const iso = date => date.toISOString().slice(0, 10);
const monday = date => new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY);
function weeksOf(month) {
  const first = new Date(month + "-01T00:00:00Z");
  if (!Number.isFinite(first.getTime())) return [];
  const weeks = [];
  for (let date = monday(first); weeks.length < 6 && iso(date).slice(0, 7) <= month; date = new Date(date.getTime() + 7 * DAY)) {
    weeks.push({ value: iso(date), label: iso(date).slice(5) + " 至 " + iso(new Date(date.getTime() + 6 * DAY)).slice(5) });
  }
  return weeks;
}
const fallbackError = e => e.detail || "未能保存或加载计划，请稍后重试。";
const PLAN_LABELS = {
  monthly: { form: "月度计划", group: "月计划", history: "月计划历史" },
  "team-weekly": { form: "团队周计划", group: "团队周计划", history: "团队周计划历史" },
  weekly: { form: "我的周计划", history: "周计划历史" },
};
function PlanText({ entry, empty }) {
  if (!entry) return <p className="kb-plan-text">{empty}</p>;
  return <div className="kb-plan-record">
    <h4 className="kb-plan-title">{entry.title || "未填写标题"}</h4>
    <p className="kb-plan-text">{entry.body}</p>
  </div>;
}
function GroupedPlanText({ entry, empty }) {
  if (!entry) return <PlanText empty={empty} />;
  return <ol className="kb-month-items">{(entry.items || [entry]).map((item, index) =>
    <li key={index}><PlanText entry={item} /></li>)}</ol>;
}
export default function KanbanPlans({ board, today, call, refresh, openTask, Dialog }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [week, setWeek] = useState(() => iso(monday(new Date(today + "T00:00:00Z"))));
  const [memberId, setMemberId] = useState("");
  const [result, setResult] = useState(null);
  const [reportResult, setReportResult] = useState(null);
  const [edit, setEdit] = useState(null);
  const [history, setHistory] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [reportReload, setReportReload] = useState(0);
  const itemSequence = useRef(0);
  const period = month + "/" + week;
  const plan = result?.period === period ? result.value : null;
  const selectedMember = board.members.find(member => member.id === memberId);
  const reportState = reportResult?.period === period ? reportResult : null;
  const report = reportState?.value;
  const isOwnView = memberId === board.self.id;
  const canManageTeam = board.self.role === "owner" || board.self.role === "admin";
  const canEditMonth = canManageTeam && plan?.canEditMonth === true;
  const canEditTeamWeek = canManageTeam && plan?.canEditTeamWeek === true;
  const canEdit = kind => kind === "monthly" ? canEditMonth : kind === "team-weekly" ? canEditTeamWeek : isOwnView;
  const weekly = (plan?.weekly || []).filter(entry => !memberId || entry.memberId === memberId);
  const myWeek = isOwnView ? weekly[0] : null;
  const activeEdit = edit?.memberId === memberId && canEdit(edit.kind) ? edit : null;
  const validEdit = activeEdit && (activeEdit.items ?? [activeEdit]).every(item => item.title.trim() && item.body.trim());
  const closeEdit = () => { setEdit(null); setNotice(""); };
  const activeHistory = history?.memberId === memberId ? history : null;
  const name = id => board.members.find(member => member.id === id)?.name || "团队成员";
  useEffect(() => {
    const ctrl = new AbortController();
    const query = new URLSearchParams({ month, week });
    call("/plans?" + query, { signal: ctrl.signal })
      .then(value => { if (!ctrl.signal.aborted) setResult({ period, value }); })
      .catch(e => { if (!ctrl.signal.aborted) setNotice(fallbackError(e)); });
    return () => ctrl.abort();
  }, [call, board.revision, month, week, period, reload]);
  useEffect(() => {
    const ctrl = new AbortController();
    const query = new URLSearchParams({ month, week });
    call("/plans/report?" + query, { signal: ctrl.signal })
      .then(value => { if (!ctrl.signal.aborted) setReportResult({ period, value }); })
      .catch(e => { if (!ctrl.signal.aborted) setReportResult(prior => ({
        period, value: prior?.period === period ? prior.value : null, error: e.detail || "暂时无法读取执行报表。",
      })); });
    return () => ctrl.abort();
  }, [call, board.revision, month, week, period, reportReload]);
  useEffect(() => { setEdit(null); setHistory(null); setNotice(""); }, [memberId]);
  const changePeriod = (nextMonth, nextWeek) => {
    setMonth(nextMonth); setWeek(nextWeek); setEdit(null); setHistory(null); setNotice("");
  };
  const open = kind => {
    if (!plan || !canEdit(kind)) return;
    const existing = kind === "monthly" ? plan.monthly : kind === "team-weekly" ? plan.teamWeekly : myWeek;
    setEdit({ kind, memberId, title: existing?.title || "", body: existing?.body || "",
      ...(kind !== "weekly" ? { items: (existing?.items ?? [existing ?? { title: "", body: "" }]).map(item =>
        ({ key: ++itemSequence.current, title: item.title || "", body: item.body || "" })) } : {}),
      revision: existing?.revision || 0, monthRevision: plan.monthly?.revision ?? null });
    setNotice(""); setHistory(null);
  };
  const save = async e => {
    e.preventDefault();
    if (busy || !validEdit) return;
    setBusy(true); setNotice("");
    try {
      const { kind, title, body, items, revision, monthRevision } = activeEdit;
      const content = items ? { items: items.map(({ title, body }) => ({ title, body })) } : { title, body };
      await call("/plans/" + kind, { method: "PUT", data: { month, week, ...content, revision, monthRevision } });
      setEdit(null); setReload(n => n + 1); await refresh();
    } catch (e) { setNotice(fallbackError(e)); setReload(n => n + 1); }
    finally { setBusy(false); }
  };
  const updatePlanItem = (key, field, value) => setEdit(current => ({
    ...current, items: current.items.map(item => item.key === key ? { ...item, [field]: value } : item),
  }));
  const fetchHistory = async kind => {
    setBusy(true); setNotice(""); setHistory(null);
    try {
      const qs = new URLSearchParams(kind === "monthly" ? { month } : { month, week });
      if (kind === "weekly" && memberId) qs.set("memberId", memberId);
      if (kind === "team-weekly") qs.set("kind", kind);
      const data = await call("/plans/history?" + qs);
      setHistory({ kind, memberId, rows: data.records });
    } catch (e) { setNotice(fallbackError(e)); }
    finally { setBusy(false); }
  };
  return <section className="kb-planning" aria-label="团队计划">
    <div className="kb-planning-period">
      <h2>计划周期</h2>
      <label><span>月份</span><input type="month" value={month} disabled={busy || !!activeEdit} onChange={e => {
        const next = e.target.value, first = weeksOf(next)[0];
        if (/^[1-9]\d{3}-\d{2}$/.test(next) && first) changePeriod(next, first.value);
      }} /></label>
      <label><span>周次</span><select value={week} disabled={busy || !!activeEdit} onChange={e => changePeriod(month, e.target.value)}>
        {weeksOf(month).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select></label>
      <button type="button" className="kb-link" onClick={() => setReportReload(n => n + 1)}>更新报表</button>
    </div>
    {reportState?.error && <p className="kb-alert" role="alert">{reportState.error} {report && "当前显示上次成功的报表。"}</p>}
    {!reportState && <p className="kb-hint" role="status">正在汇总月度与周度任务进度…</p>}
    {report && <KanbanProgressCards report={report} month={month} week={week} />}
    <div className="kb-plan-view-control">
      <label><span>周计划视角</span><select value={memberId} onChange={e => setMemberId(e.target.value)} disabled={busy || !!activeEdit}>
        <option value="">团队汇总</option>
        {board.members.map(member => <option key={member.id} value={member.id}>
          {member.id === board.self.id ? "我的周计划（" + member.name + "）" : member.name}
        </option>)}
      </select></label>
      <p className="kb-hint">只筛选成员周计划，不改变团队计划或报表统计。</p>
    </div>
    {notice && !activeEdit && <p className="kb-alert" role="alert">{notice}</p>}
    <div className="kb-plan-grid">
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>团队月计划</h3>
          {canEditMonth && <button type="button" className="kb-secondary" aria-haspopup="dialog" disabled={busy} onClick={() => open("monthly")}>
            {plan.monthly ? "编辑月计划" : "制定月计划"}
          </button>}
        </div>
        <GroupedPlanText entry={plan?.monthly} empty={plan ? "创建者或管理员尚未发布本月计划。" : "正在读取计划…"} />
        {plan?.monthly && <button type="button" className="kb-link" disabled={busy || !!activeEdit} onClick={() => fetchHistory("monthly")}>月计划历史</button>}
      </article>
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>团队周计划</h3>
          {canEditTeamWeek && <button type="button" className="kb-secondary" aria-haspopup="dialog" disabled={busy} onClick={() => open("team-weekly")}>编辑团队周计划</button>}
        </div>
        <GroupedPlanText entry={plan?.teamWeekly} empty={plan ? "创建者或管理员尚未发布本周团队计划。" : "正在读取计划…"} />
        {plan?.teamWeekly && <button type="button" className="kb-link" disabled={busy || !!activeEdit} onClick={() => fetchHistory("team-weekly")}>团队周计划历史</button>}
        <section className="kb-member-plans" aria-label={selectedMember ? "个人周计划" : "成员周计划汇总"}>
          <div className="kb-plan-head"><h4>{selectedMember ? "个人周计划" : "成员周计划汇总"}</h4>
            {plan && isOwnView && <button type="button" className="kb-secondary" aria-haspopup="dialog" disabled={busy} onClick={() => open("weekly")}>编辑我的周计划</button>}
          </div>
          <p className="kb-hint">{selectedMember ? selectedMember.name + " · " : ""}
            {plan?.monthly ? "对应 " + month + " 团队月计划。" : "团队月计划未发布，可先填写个人周计划。"}
            {!selectedMember && " 在「周计划视角」选择自己即可编辑。"}
          </p>
          {weekly.length ? <ul className="kb-week-list">{weekly.map(row => <li key={row.memberId}>
            <small>{name(row.memberId)}</small>
            <PlanText entry={row} />
          </li>)}</ul> : <p className="kb-hint">{selectedMember ? "该成员本周暂无计划。" : "本周暂无成员计划。"}</p>}
          {!!weekly.length && <button type="button" className="kb-link" disabled={busy || !!activeEdit} onClick={() => fetchHistory("weekly")}>周计划历史</button>}
        </section>
      </article>
    </div>
    {activeEdit && <Dialog title={activeEdit.kind === "monthly" ? "编辑月计划" : activeEdit.kind === "team-weekly" ? "编辑团队周计划" : "编辑我的周计划"}
      onClose={closeEdit} busy={busy} className="kb-plan-dialog">
      <form className="kb-form kb-plan-dialog-form" onSubmit={save}>
      <div className="kb-plan-dialog-body">
      <p className="kb-hint">{month}{activeEdit.kind !== "monthly" ? " · 周次 " + week : ""}</p>
      {activeEdit.items ? <>
        {activeEdit.items.map((item, index) => <fieldset className="kb-month-fieldset" key={item.key}>
          <legend>第 {index + 1} 组{PLAN_LABELS[activeEdit.kind].group}</legend>
          <label>{PLAN_LABELS[activeEdit.kind].form}标题<input type="text" required maxLength={120} value={item.title}
            onChange={e => updatePlanItem(item.key, "title", e.target.value)} /></label>
          <label>{PLAN_LABELS[activeEdit.kind].form}内容<textarea rows={4} required maxLength={3000} value={item.body}
            onChange={e => updatePlanItem(item.key, "body", e.target.value)} /></label>
          {activeEdit.items.length > 1 && <button type="button" className="kb-link" disabled={busy} aria-label={`删除第 ${index + 1} 组${PLAN_LABELS[activeEdit.kind].group}`}
            onClick={() => setEdit(current => ({ ...current, items: current.items.filter(row => row.key !== item.key) }))}>删除本组</button>}
        </fieldset>)}
        <button type="button" className="kb-secondary" disabled={busy || activeEdit.items.length >= MAX_TEAM_PLAN_ITEMS}
          onClick={() => {
            const item = { key: ++itemSequence.current, title: "", body: "" };
            setEdit(current => ({ ...current, items: [...current.items, item] }));
          }}>添加一组{PLAN_LABELS[activeEdit.kind].group}（{activeEdit.items.length}/{MAX_TEAM_PLAN_ITEMS}）</button>
      </> : <><label>{PLAN_LABELS[activeEdit.kind].form}标题<input type="text" required maxLength={120}
        value={activeEdit.title} onChange={e => setEdit({ ...activeEdit, title: e.target.value })} /></label>
      <label>{PLAN_LABELS[activeEdit.kind].form}内容<textarea rows={5} required maxLength={3000}
        value={activeEdit.body} onChange={e => setEdit({ ...activeEdit, body: e.target.value })} /></label></>}
      </div>
      <div className="kb-plan-dialog-footer">
        {notice && <p className="kb-alert" role="alert">{notice}</p>}
        <div className="kb-actions"><button type="button" className="kb-secondary" disabled={busy} onClick={closeEdit}>取消</button>
          <button className="kb-primary" disabled={busy || !validEdit}>保存计划</button></div>
      </div>
      </form>
    </Dialog>}
    {activeHistory && <div className="kb-plan-edit">
      <div className="kb-plan-head"><h3>{PLAN_LABELS[activeHistory.kind].history} · 最近 {activeHistory.rows.length} 条</h3>
        <button type="button" className="kb-link" onClick={() => setHistory(null)}>关闭历史</button></div>
      <ul className="kb-week-list">{activeHistory.rows.map(row => <li key={(row.memberId || "team") + ":" + row.revision}>
        <b>{name(row.updatedBy)} · 第 {row.revision} 版</b>
        <small>{new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone:"Asia/Shanghai" }).format(new Date(row.updatedAt))}</small>
        {activeHistory.kind === "weekly" ? <PlanText entry={row} /> : <GroupedPlanText entry={row} />}
      </li>)}</ul>
    </div>}
    {report && <KanbanReport report={report} month={month} week={week} onTask={openTask} />}
  </section>;
}
