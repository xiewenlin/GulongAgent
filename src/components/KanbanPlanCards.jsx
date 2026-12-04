import React, { useEffect, useState } from "react";
import { slotLabel } from "./kanban-plan-geometry.mjs";
import { ImagePreview } from "./KanbanPlanWorkspace.jsx";

export const planTitle = task => task.title || slotLabel(task.nodeId);
const dateTime = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", dateStyle:"medium", timeStyle:"short" });
export const planTime = value => value ? dateTime.format(new Date(value)) : "未设置";

export function usePlanCards({ boardId, revision, active, call, refreshTick }) {
  const [view,setView]=useState(null), [paging,setPaging]=useState({id:"",pages:1}), [pending,setPending]=useState(false), [error,setError]=useState("");
  const pages = paging.id===boardId ? paging.pages : 1;
  useEffect(()=>{
    if (!active || !boardId) return;
    const ctrl = new AbortController();
    setPending(true);setError("");
    (async()=>{
      try {
        const tasks=[]; let nextBefore = null;
        for (let i=0;i<pages;i++) {
          const res = await call("/plan-board-tasks"+(nextBefore ? "?before="+encodeURIComponent(nextBefore) : ""),{signal:ctrl.signal});
          tasks.push(...res.tasks); nextBefore=res.nextBefore;
          if (!nextBefore) break;
        }
        if (!ctrl.signal.aborted) setView({boardId,call,tasks,nextBefore});
      } catch(e){
        if (!ctrl.signal.aborted) {
          if ([401,403,404].includes(e.status)) setView(null);
          setError("计划任务暂未同步，请重试。");
        }
      } finally { if(!ctrl.signal.aborted) setPending(false); }
    })();
    return ()=>ctrl.abort();
  },[boardId,revision,active,call,pages,refreshTick]);
  const data=view?.boardId===boardId && view?.call===call ? view : null;
  return { tasks:data?.tasks||[], hasMore:!!data?.nextBefore, pending,error,
    more:()=>setPaging({id:boardId,pages:pages+1}) };
}

export function PlanCardDetails({ task, members, call, openPlan }) {
  const [state,setState]=useState(null);
  useEffect(()=>{
    const ctrl=new AbortController();
    call("/plan-tree/"+task.month, {signal:ctrl.signal}).then(tree=>{
      if(!ctrl.signal.aborted)setState({id:task.id,node:tree.nodes.find(n=>n.id===task.nodeId)});
    }).catch(e=>{if(!ctrl.signal.aborted)setState({id:task.id,error:e.detail||"未能读取计划任务，请重试。"});});
    return ()=>ctrl.abort();
  },[call,task.id,task.month,task.nodeId,task.revision]);
  const names=new Map(members.map(m=>[m.id,m.name]));
  const detail=state?.id===task.id?state:null, n=detail?.node;
  return <>
    <p className="kb-eyebrow">来自团队计划 · {task.month} · {slotLabel(task.nodeId)}</p>
    <h3 className="kb-detail-title">{planTitle(n ? {...task,title:n.title}:task)}</h3>
    <dl className="kb-details">
      <div><dt>开始时间</dt><dd>{planTime(n?.startAt ?? task.startAt)}</dd></div>
      <div><dt>截止时间</dt><dd>{planTime(n?.dueAt ?? task.dueAt)}</dd></div>
      <div><dt>执行人</dt><dd>{(n?.executorIds ?? task.executorIds).map(id=>names.get(id)||"原成员已移除").join("、") || "未指派"}</dd></div>
      <div><dt>负责人</dt><dd>{(n?.ownerId ?? task.ownerId) ? names.get(n?.ownerId ?? task.ownerId)||"原负责人已移除" : "未指派"}</dd></div>
      <div><dt>任务进度</dt><dd>{n?.effectiveProgress ?? task.progress}%</dd></div>
    </dl>
    {detail?.error ? <p className="kb-alert" role="alert">{detail.error}</p> : !n ? <p role="status">正在读取任务详情…</p> : <>
      <h4 className="kb-subhead">任务详情</h4><p className="kb-description">{n.details || "尚未填写详情。"}</p>
      {n.attachments.length>0 && <div className="kp-attachments"><h4 className="kb-subhead">附件</h4><ul>
        {n.attachments.map((a,i)=><li key={a.id||i}>{a.type==="link" ?
          <a href={a.url} target="_blank" rel="noopener noreferrer">{a.name} · {a.url}</a> :
          <ImagePreview attachment={a} call={call} endpoint={"/plan-tree/"+task.month+"/"+task.nodeId}/>}</li>)}
      </ul></div>}
    </>}
    <div className="kb-actions"><button type="button" className="kb-primary" onClick={openPlan}>打开原计划</button></div>
  </>;
}
