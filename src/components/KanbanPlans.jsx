import React, { useEffect, useState } from "react";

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
export default function KanbanPlans({ board, today, call, refresh }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [week, setWeek] = useState(() => iso(monday(new Date(today + "T00:00:00Z"))));
  const [result, setResult] = useState(null);
  const [edit, setEdit] = useState(null);
  const [history, setHistory] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const period = month + "/" + week;
  const plan = result?.period === period ? result.value : null;
  const weekly = plan?.weekly || [];
  const myWeek = weekly.find(entry => entry.memberId === board.self.id);
  const name = id => board.members.find(member => member.id === id)?.name || "团队成员";
  useEffect(() => {
    const ctrl = new AbortController();
    const query = new URLSearchParams({ month, week });
    call("/plans?" + query, { signal: ctrl.signal })
      .then(value => { if (!ctrl.signal.aborted) setResult({ period, value }); })
      .catch(e => { if (!ctrl.signal.aborted) setNotice(fallbackError(e)); });
    return () => ctrl.abort();
  }, [call, board.revision, month, week, period, reload]);
  const changePeriod = (nextMonth, nextWeek) => {
    setMonth(nextMonth); setWeek(nextWeek); setEdit(null); setHistory(null); setNotice("");
  };
  const open = kind => {
    const existing = kind === "monthly" ? plan.monthly : myWeek;
    setEdit({ kind, body: existing?.body || "", revision: existing?.revision || 0, monthRevision: plan.monthly?.revision });
    setNotice(""); setHistory(null);
  };
  const save = async e => {
    e.preventDefault();
    if (busy || !edit?.body.trim()) return;
    setBusy(true); setNotice("");
    try {
      const { kind, ...values } = edit;
      await call("/plans/" + kind, { method: "PUT", data: { month, week, ...values } });
      setEdit(null); setReload(n => n + 1); await refresh();
    } catch (e) { setNotice(fallbackError(e)); setReload(n => n + 1); }
    finally { setBusy(false); }
  };
  const fetchHistory = async kind => {
    setBusy(true); setNotice(""); setHistory(null);
    try {
      const qs = new URLSearchParams(kind === "monthly" ? { month } : { month, week });
      const data = await call("/plans/history?" + qs);
      setHistory({ kind, rows: data.records });
    } catch (e) { setNotice(fallbackError(e)); }
    finally { setBusy(false); }
  };
  return <section className="kb-planning" aria-label="团队计划">
    <div className="kb-planning-period">
      <h2>团队计划</h2>
      <label>月份<input type="month" value={month} disabled={busy || !!edit} onChange={e => {
        const next = e.target.value, first = weeksOf(next)[0];
        if (/^[1-9]\d{3}-\d{2}$/.test(next) && first) changePeriod(next, first.value);
      }} /></label>
      <label>周次<select value={week} disabled={busy || !!edit} onChange={e => changePeriod(month, e.target.value)}>
        {weeksOf(month).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select></label>
    </div>
    {notice && <p className="kb-alert" role="alert">{notice}</p>}
    <div className="kb-plan-grid">
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>月度计划</h3>
          {plan?.canEditMonth && <button type="button" className="kb-secondary" disabled={busy || !!edit} onClick={() => open("monthly")}>制定月计划</button>}
        </div>
        <p className="kb-plan-text">{plan?.monthly?.body || (plan ? "管理员尚未发布本月计划。" : "正在读取计划…")}</p>
        {plan?.monthly && <button type="button" className="kb-link" disabled={busy || !!edit} onClick={() => fetchHistory("monthly")}>月计划历史</button>}
      </article>
      <article className="kb-plan">
        <div className="kb-plan-head"><h3>周计划</h3>
          {plan && <button type="button" className="kb-secondary" disabled={busy || !!edit || !plan.monthly} onClick={() => open("weekly")}>编辑我的周计划</button>}
        </div>
        <p className="kb-hint">关联 {month} 月度计划。每位成员只可编辑自己的周计划。</p>
        {weekly.length ? <ul className="kb-week-list">{weekly.map(row => <li key={row.memberId}>
          <b>{name(row.memberId)}</b><p className="kb-plan-text">{row.body}</p>
        </li>)}</ul> : <p className="kb-hint">本周暂无成员计划。</p>}
        {!!weekly.length && <button type="button" className="kb-link" disabled={busy || !!edit} onClick={() => fetchHistory("weekly")}>周计划历史</button>}
      </article>
    </div>
    {edit && <form className="kb-form kb-plan-edit" onSubmit={save}>
      <label>{edit.kind === "monthly" ? "月度计划内容" : "我的周计划内容"}<textarea rows={5} required maxLength={3000}
        value={edit.body} onChange={e => setEdit({ ...edit, body: e.target.value })} /></label>
      <div className="kb-actions"><button type="button" className="kb-secondary" disabled={busy} onClick={() => {setEdit(null);setNotice("");}}>取消</button>
        <button className="kb-primary" disabled={busy || !edit.body.trim()}>保存计划</button></div>
    </form>}
    {history && <div className="kb-plan-edit">
      <div className="kb-plan-head"><h3>{history.kind === "monthly" ? "月计划历史" : "周计划历史"} · 最近 50 条</h3>
        <button type="button" className="kb-link" onClick={() => setHistory(null)}>关闭历史</button></div>
      <ul className="kb-week-list">{history.rows.map(row => <li key={(row.memberId || "team") + ":" + row.revision}>
        <b>{name(row.updatedBy)} · 第 {row.revision} 版</b>
        <small>{new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone:"Asia/Shanghai" }).format(new Date(row.updatedAt))}</small>
        <p className="kb-plan-text">{row.body}</p>
      </li>)}</ul>
    </div>}
  </section>;
}
