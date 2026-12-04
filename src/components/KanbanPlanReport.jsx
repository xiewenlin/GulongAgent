import React, { useEffect, useState } from "react";
import { slotLabel } from "./kanban-plan-geometry.mjs";
import "./kanban-tree-views.css";

const digits = ["一","二","三","四","五"];
const stamp = new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const pct = n => n?.active ? n.effectiveProgress+"%" : "未规划";
const deadline = n => n?.dueAt ? Date.parse(n.dueAt) : NaN;
function deadlineText(diff) {
  const minutes=Math.max(1,Math.ceil(Math.abs(diff)/60000));
  return (diff<0 ? "逾期 " : "剩余 ")+(minutes>=1440 ? Math.floor(minutes/1440)+" 天" : minutes>=60 ? Math.floor(minutes/60)+" 小时" : minutes+" 分钟");
}
function Bar({node}) {
  return <span className="kpt-bar" aria-hidden="true"><i style={{width:(node?.effectiveProgress || 0)+"%"}} /></span>;
}
export default function KanbanPlanReport(props) {
  const {nodes=[],month} = props.tree || props, select = props.onOpenNode || props.onSelect;
  const [now,setNow]=useState(Date.now), members=props.members || [];
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),30000); return ()=>clearInterval(t);},[]);
  const root=nodes.find(n=>n.id==="month"), weeks=nodes.filter(n=>n.parentId==="month"), days=nodes.filter(n=>/^w[1-4]d[1-5]$/.test(n.id));
  const activeDays=days.filter(n=>n.active), completedDays=activeDays.filter(n=>n.effectiveProgress===100);
  const upcoming=nodes.filter(n=>n.active && n.effectiveProgress<100 && Number.isFinite(deadline(n))).sort((a,b)=>deadline(a)-deadline(b));
  const late=upcoming.filter(n=>deadline(n)<now);
  return <section className="kpt-report" aria-label="团队计划执行数据报表">
    <header className="kpt-report-overview">
      <div className="kpt-report-heading"><span>月度执行概览 · {month}</span><h3>{root?.title || "月度计划进度"}</h3></div>
      <div className="kpt-summary-stats">
        <div><small>月度总进度</small><b>{pct(root)}</b><Bar node={root}/></div>
        <div><small>已完成日任务</small><b>{completedDays.length}<em> / {activeDays.length}</em></b><small>仅计已规划工作日</small></div>
        <div data-warning={late.length>0}><small>逾期模块</small><b>{late.length}</b><small>月、周、日全部层级</small></div>
      </div>
    </header>
    <section aria-label="周与工作日进度矩阵" className="kpt-matrix">
      <div className="kpt-report-heading"><span>执行矩阵</span><h3>周计划与工作日</h3><p>点击任一模块查看任务。空白模块不计入上级平均进度。</p></div>
      <div className="kpt-matrix-row kpt-matrix-label" aria-hidden="true">
        <span>周模块 / 总进度</span>{digits.map(d=><span key={d}>周{d}</span>)}
      </div>
      {weeks.map(w=><div className="kpt-matrix-row" key={w.id}>
        <button type="button" className="kpt-week-meter" aria-label={slotLabel(w.id)+" "+(w.title || "")+" "+pct(w)} onClick={()=>select?.(w.id)}>
          <span><b>{slotLabel(w.id)}</b><strong>{pct(w)}</strong></span>
          <small>{w.title || "周模块"}</small><Bar node={w}/>
        </button>
        {days.filter(d=>d.parentId===w.id).map(d=><button type="button" key={d.id} className="kpt-day-meter" data-active={Boolean(d.active)}
          title={[slotLabel(d.id),d.title,pct(d)].filter(Boolean).join(" · ")}
          aria-label={[slotLabel(d.id),d.title,pct(d)].filter(Boolean).join(" · ")} onClick={()=>select?.(d.id)}>
          <small>周{digits[Number(d.id.slice(-1))-1]}</small><strong>{d.active ? pct(d) : "—"}</strong><Bar node={d}/>
        </button>)}
      </div>)}
    </section>
    <section className="kpt-deadlines" aria-label="未完成模块的截止时间">
      <div className="kpt-report-heading"><span>时间节点</span><h3>接下来要关注的任务</h3><p>仅显示设有截止时间的未完成模块；按截止时间由早到晚排列。</p></div>
      {!upcoming.length ? <p className="kpt-no-deadline">当前没有待跟进的截止节点。</p> :
        <ol>{upcoming.map(n=><li key={n.id}>
          <div><small>{slotLabel(n.id)} · {members.find(m=>m.id===n.ownerId)?.name || "暂无负责人"}</small>
            <button type="button" onClick={()=>select?.(n.id)}>{n.title || "未命名模块"}</button></div>
          <div><span data-late={deadline(n)<now}>{deadlineText(deadline(n)-now)}</span>
            <time dateTime={n.dueAt}>{stamp.format(deadline(n))}</time></div>
        </li>)}</ol>}
    </section>
  </section>;
}
