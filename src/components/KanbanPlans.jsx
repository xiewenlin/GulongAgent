import React, { useEffect, useState } from "react";
import KanbanReport, { KanbanProgressCards } from "./KanbanReport.jsx";

const DAY = 86_400_000;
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
export default function KanbanPlans({ board, today, call, refresh, openTask }) {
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
  const period = month + "/" + week;
  const plan = result?.period === period ? result.value : null;
  const selectedMember = board.members.find(member => member.id === memberId);
  const reportState = reportResult?.period === period ? reportResult : null;
  const report = reportState?.value;
  const isOwnView = memberId === board.self.id;
  const canEditMonth = plan?.canEditMonth && board.self.planAdmin === true;
  const weekly = (plan?.weekly || []).filter(entry => !memberId || entry.memberId === memberId);
  const myWeek = isOwnView ? weekly[0] : null;
  const activeEdit = edit?.memberId === memberId && (edit.kind === "monthly" ? canEditMonth : isOwnView) ? edit : null;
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
    if (!plan || (kind === "monthly" ? !canEditMonth : !isOwnView)) return;
    const existing = kind === "monthly" ? plan.monthly : myWeek;
    setEdit({ kind, memberId, body: existing?.body || "", revision: existing?.revision || 0, monthRevision: plan.monthly?.revision ?? null });
    setNotice(""); setHistory(null);
  };
  const save = async e => {
    e.preventDefault();
    if (busy || !activeEdit?.body.trim()) return;
    setBusy(true); setNotice("");
    try {
      const { kind, body, revision, monthRevision } = activeEdit;
      await call("/plans/" + kind, { method: "PUT", data: { month, week, body, revision, monthRevision } });
      setEdit(null); setReload(n => n + 1); await refresh();
    } catch (e) { setNotice(fallbackError(e)); setReload(n => n + 1); }
    finally { setBusy(false); }
  };
  const fetchHistory = async kind => {
    setBusy(true); setNotice(""); setHistory(null);
    try {
      const qs = new URLSearchParams(kind === "monthly" ? { month } : { month, week });
      if (kind === "weekly" && memberId) qs.set("memberId", memberId);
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
      <p className="kb-hint">只筛选周计划内容，不改变团队报表统计。</p>
    </div>
    {notice && <p className="kb-alert" role="alert">{notice}</p>}
    <div className="kb-plan-grid">
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>团队月计划</h3>
          {canEditMonth && <button type="button" className="kb-secondary" disabled={busy || !!activeEdit} onClick={() => open("monthly")}>制定月计划</button>}
        </div>
        <p className="kb-plan-text">{plan?.monthly?.body || (plan ? "管理员尚未发布本月计划。" : "正在读取计划…")}</p>
        {plan?.monthly && <button type="button" className="kb-link" disabled={busy || !!activeEdit} onClick={() => fetchHistory("monthly")}>月计划历史</button>}
      </article>
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>{selectedMember ? "个人周计划" : "团队周计划"}</h3>
          {plan && isOwnView && <button type="button" className="kb-secondary" disabled={busy || !!activeEdit} onClick={() => open("weekly")}>编辑我的周计划</button>}
        </div>
        <p className="kb-hint">{selectedMember ? selectedMember.name + " · " : ""}
          {plan?.monthly ? "对应 " + month + " 团队月计划。" : "团队月计划未发布，可先填写个人周计划。"}
          {!selectedMember && " 在「周计划视角」选择自己即可编辑个人周计划。"}</p>
        {weekly.length ? <ul className="kb-week-list">{weekly.map(row => <li key={row.memberId}>
          <b>{name(row.memberId)}</b><p className="kb-plan-text">{row.body}</p>
        </li>)}</ul> : <p className="kb-hint">{selectedMember ? "该成员本周暂无计划。" : "本周暂无成员计划。"}</p>}
        {!!weekly.length && <button type="button" className="kb-link" disabled={busy || !!activeEdit} onClick={() => fetchHistory("weekly")}>周计划历史</button>}
      </article>
    </div>
    {activeEdit && <form className="kb-form kb-plan-edit" onSubmit={save}>
      <label>{activeEdit.kind === "monthly" ? "月度计划内容" : "我的周计划内容"}<textarea rows={5} required maxLength={3000}
        value={activeEdit.body} onChange={e => setEdit({ ...activeEdit, body: e.target.value })} /></label>
      <div className="kb-actions"><button type="button" className="kb-secondary" disabled={busy} onClick={() => {setEdit(null);setNotice("");}}>取消</button>
        <button className="kb-primary" disabled={busy || !activeEdit.body.trim()}>保存计划</button></div>
    </form>}
    {activeHistory && <div className="kb-plan-edit">
      <div className="kb-plan-head"><h3>{activeHistory.kind === "monthly" ? "月计划历史" : "周计划历史"} · 最近 50 条</h3>
        <button type="button" className="kb-link" onClick={() => setHistory(null)}>关闭历史</button></div>
      <ul className="kb-week-list">{activeHistory.rows.map(row => <li key={(row.memberId || "team") + ":" + row.revision}>
        <b>{name(row.updatedBy)} · 第 {row.revision} 版</b>
        <small>{new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone:"Asia/Shanghai" }).format(new Date(row.updatedAt))}</small>
        <p className="kb-plan-text">{row.body}</p>
      </li>)}</ul>
    </div>}
    {report && <KanbanReport report={report} month={month} week={week} onTask={openTask} />}
  </section>;
}
