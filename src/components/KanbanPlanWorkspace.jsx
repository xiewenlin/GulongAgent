import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, CalendarDays, ChevronDown, ChevronRight, GitBranch, Image as ImageIcon, LayoutGrid, ListChecks, Paperclip, Plus, TriangleAlert, X } from "lucide-react";
import KanbanPlanCanvas from "./KanbanPlanCanvas.jsx";
import KanbanPlanReport from "./KanbanPlanReport.jsx";
import KanbanPlanDateTime from "./KanbanPlanDateTime.jsx";
import { createPlanDrafts } from "./kanban-plan-drafts.mjs";
import "./kanban-plan-workspace.css";

const DAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const TABS = [{ id:"tree", label:"思维导图", icon:GitBranch }, { id:"canvas", label:"无限画布", icon:LayoutGrid }, { id:"report", label:"数据报表", icon:ListChecks }];
const slot = id => id === "month" ? "月度计划" : id.length === 2 ? "第 " + id[1] + " 周" : DAYS[Number(id[3])-1];
const pathLabel = id => id.length === 4 ? slot(id.slice(0,2)) + " · " + slot(id) : slot(id);
const revisionSum = tree => tree?.nodes.reduce((sum,n) => sum + n.revision,0) ?? -1;
const when = iso => iso ? new Intl.DateTimeFormat("zh-CN", { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" }).format(new Date(iso)) : "未设置";
function localTime(iso) {
  if (!iso) return "";
  const dt = new Date(iso);
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}
const toISO = v => v ? new Date(v).toISOString() : "";
const readFile = file => new Promise((resolve,reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(Error("读取图片失败，请重新选择。"));
  reader.onload = () => resolve(reader.result);
  reader.readAsDataURL(file);
});
export function ImagePreview({ attachment:a, call, endpoint }) {
  const [view, setView] = useState(null), [error, setError] = useState(false), [retry, setRetry] = useState(0);
  useEffect(() => {
    if (a.data) return;
    const ctrl = new AbortController(); let url;
    setError(false);
    call(endpoint + "/images/" + a.id, { signal:ctrl.signal, responseType:"blob" }).then(blob => {
      if (!ctrl.signal.aborted) {
        url = URL.createObjectURL(blob);
        setView({ id:a.id, url });
      }
    }).catch(() => { if (!ctrl.signal.aborted) setError(true); });
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); };
  }, [a.id,a.data,call,endpoint,retry]);
  const url = a.data || (view?.id === a.id ? view.url : "");
  if (error) return <button type="button" onClick={() => setRetry(n => n+1)}>图片加载失败 · 重试</button>;
  return url ? <a className="kp-img" href={url} download={a.name}><img src={url} alt={a.name}/><span>{a.name}</span></a> : <span>正在读取图片…</span>;
}
function Attachments({ node, call, endpoint, disabled, busy, update, onReading }) {
  const [link,setLink] = useState(""), [error,setError] = useState(""), [reading,setReading] = useState(false);
  const picker = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const files = node.attachments, locked = disabled || busy || reading;
  async function upload(e) {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file || locked) return;
    if (file.size > 1024*1024 || !["image/png","image/jpeg","image/gif","image/webp"].includes(file.type)) {
      setError("支持 PNG、JPG、GIF、WebP；每张图片最大 1 MiB。"); return;
    }
    setError(""); setReading(true); onReading(true);
    try { const data = await readFile(file); if (alive.current) update([...files, { type:"image", name:file.name, data }]); }
    catch { if (alive.current) setError("图片未能读取，请重新选择。"); }
    finally { if (alive.current) setReading(false); onReading(false); }
  }
  function addLink(e) {
    e.preventDefault(); if (locked || !link.trim()) return;
    let url;
    try { url = new URL(link.trim()); } catch { /* display validation below */ }
    if (!url || !["http:","https:"].includes(url.protocol) || url.username || url.password) {
      setError("请粘贴以 http 或 https 开头的文件、网盘或网页链接。"); return;
    }
    setError(""); update([...files,{ type:"link", name:url.hostname, url:url.href }]); setLink("");
  }
  return <div className="kp-attachments"><strong><Paperclip/>附件 <small>{files.length}/10</small></strong>
    {files.length > 0 && <ul>{files.map((a,i) => <li key={a.id || (a.url || a.name) + ":" + i}>
      {a.type === "image" ? <ImagePreview attachment={a} call={call} endpoint={endpoint}/> :
        <a href={a.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" title={a.url}>{a.name} · {a.url}</a>}
      {!disabled && <button type="button" aria-label={"移除附件 " + a.name} disabled={locked} onClick={() => update(files.filter((_,j) => j!==i))}><X/></button>}
    </li>)}</ul>}
    {!disabled && <form onSubmit={addLink}><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" ref={picker} hidden onChange={upload}/>
      <button type="button" className="kp-plain" disabled={locked || files.length>=10} onClick={() => picker.current.click()}><ImageIcon/>{reading ? "读取中…" : "上传图片"}</button>
      <input type="url" value={link} maxLength={2048} placeholder="粘贴文件或网盘链接" aria-label="附件链接" onChange={e => setLink(e.target.value)}/>
      <button type="submit" disabled={locked || files.length>=10 || !link.trim()} aria-label="添加链接"><Plus/></button></form>}
    {error && <p role="alert" className="kb-alert">{error}</p>}
  </div>;
}
const fieldName = { title:"标题",details:"详情",startAt:"开始时间",dueAt:"截止时间",ownerId:"负责人",executorIds:"执行人",progress:"进度",attachments:"附件",position:"坐标" };
function NodeEditor({ node, stored, entry, queue, update, members, canManage, call, month, refresh, onReading, childActive, Dialog }) {
  const disabled = !stored.canEdit, names = new Map(members.map(m => [m.id,m.name]));
  const set = (key,val) => update({[key]:val});
  const currentExecutors = node.executorIds.filter(id => names.has(id));
  const resolveValue = (k,v) => k === "attachments" ? (v || []).map(a => a.name).join("、") : k==="executorIds" ? v.map(id=>names.get(id)).join("、") : k==="ownerId" ? names.get(v) : k==="position" ? JSON.stringify(v) : String(v ?? "");
  return <section className="kp-editor" aria-label={pathLabel(node.id) + "任务详情"}>
    <header><strong>{pathLabel(node.id)} · 任务详情</strong>
      <small role="status">{!entry ? disabled ? "仅查看" : "已同步" : entry.error ? "未保存" : entry.promise ? "正在保存…" : "等待自动保存…"}</small></header>
    {entry?.error && <div className="kp-save-error" role="alert">{entry.error}
      {entry.conflict && <><p>你的输入已保留。请核对服务器上的最新值，再选择使用哪一版。</p>
        <dl>{Object.keys(entry.changes).map(k => <React.Fragment key={k}><dt>{fieldName[k]}</dt><dd>{resolveValue(k,stored[k]) || "（空）"}</dd></React.Fragment>)}</dl></>}
      <div><button type="button" className="kp-plain" onClick={() => refresh()}>获取最新版本</button>
        {entry.conflict ? <button type="button" disabled={stored.revision <= entry.revision || disabled} onClick={() => queue.rebase(node.id,stored.revision)}>以我的修改覆盖上述字段</button> :
          <button type="button" disabled={disabled} onClick={() => queue.flush(node.id)}>重新保存</button>}
        <button type="button" onClick={() => queue.discard(node.id)}>放弃本地修改</button></div></div>}
    <div className="kp-edit-grid">
      <label className="kp-span">任务标题<input value={node.title} maxLength={120} placeholder="给这个模块起一个清楚的标题" disabled={disabled} onChange={e => set("title",e.target.value)}/></label>
      <label className="kp-span">任务详情<textarea rows={3} maxLength={4000} value={node.details} disabled={disabled} placeholder="目标、交付物或执行步骤" onChange={e => set("details",e.target.value)}/></label>
      <KanbanPlanDateTime label="开始时间" value={localTime(node.startAt)} disabled={disabled} Dialog={Dialog} onChange={v => set("startAt",toISO(v))}/>
      <KanbanPlanDateTime label="截止时间" value={localTime(node.dueAt)} disabled={disabled} Dialog={Dialog} onChange={v => set("dueAt",toISO(v))}/>
      <label>负责人<select value={node.ownerId} disabled={!canManage} onChange={e => set("ownerId",e.target.value)}>
        {node.ownerId && !names.has(node.ownerId) && <option value={node.ownerId}>原负责人已移除</option>}
        <option value="">未指派</option>{members.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <label>{childActive ? "汇总进度（按下级任务）" : "任务进度（%）"}<input type="number" min={0} max={100} step={1}
        value={childActive ? stored.effectiveProgress : node.progress} disabled={disabled || childActive}
        onChange={e => { const n = e.target.valueAsNumber; if (Number.isInteger(n) && n>=0 && n<=100) set("progress",n); }}/></label>
      <fieldset className="kp-span"><legend>执行人 · 可多选</legend><div>{members.map(m => <label key={m.id}><input type="checkbox" checked={node.executorIds.includes(m.id)}
        disabled={!canManage} onChange={e => set("executorIds",e.target.checked ? [...currentExecutors,m.id] : currentExecutors.filter(id=>id!==m.id))}/>{m.name}</label>)}</div>
        {currentExecutors.length !== node.executorIds.length && <small>原执行人有成员已移除，可重新分配。</small>}</fieldset>
    </div>
    <Attachments node={node} endpoint={"/plan-tree/"+month+"/"+node.id} call={call} disabled={disabled} busy={Boolean(entry?.changes.attachments && !entry.error)} onReading={onReading} update={v=>set("attachments",v)}/>
  </section>;
}

function YearChoice({ year, change }) {
  const [v,set] = useState(year);
  const commit = () => { if (v !== year && /^[1-9]\d{3}$/.test(v)) void change(v); set(year); };
  useEffect(()=>set(year),[year]);
  return <label className="kp-year"><CalendarDays/><span>年份</span><input type="number" min="1000" max="9999" aria-label="选择年份"
    value={v} onChange={e=>set(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==="Enter")e.target.blur();}}/></label>;
}
function MonthWorkspace({ month, initialNode, changeMonth, board, call, children, Dialog, tab, setTab }) {
  const [tree,setTree] = useState(null), [loadError,setLoadError] = useState(""), [refreshTick,setTick] = useState(0);
  const [selected,setSelected] = useState(initialNode || ""), [folded,setFolded] = useState(new Set());
  const [alerts,setAlerts] = useState(null), [showAlerts,setShowAlerts] = useState(false), [alertError,setAlertError] = useState("");
  const [marking,setMarking] = useState(false), [notice,setNotice] = useState(""), [archive,setArchive] = useState(false);
  const [,redraw] = useState(0), alive = useRef(true), reading = useRef(false), nav = useRef(null);
  const alertVersion = useRef(0), mutationGen = useRef(0), readRef = useRef(null), alertRef = useRef(null);
  const latestTree = useRef(null);
  const accept = useCallback(data => {
    if (!alive.current || data.month !== month || revisionSum(data)<revisionSum(latestTree.current)) return;
    latestTree.current=data; setTree(data); setLoadError("");
  },[month]);
  const queue = useMemo(()=>createPlanDrafts({
    write:(id,revision,changes)=>call("/plan-tree/"+month+"/"+id,{method:"PATCH",data:{ revision,changes }}),
    accept:data=>{ mutationGen.current++; accept(data); if (alive.current) void alertRef.current?.(); },
    changed:()=>{ if (alive.current) redraw(n=>n+1); },
  }),[call,month,accept]);
  useEffect(()=>{
    alive.current=true;
    const guard=e=>{ if (queue.all().length || reading.current) { e.preventDefault(); e.returnValue=""; } };
    window.addEventListener("beforeunload",guard);
    return ()=>{ alive.current=false; window.removeEventListener("beforeunload",guard);
      // Final normal edits survive navigation through the surrounding board.
      for(const e of queue.all()) if (!e.error) void queue.flush(e.id);
    };
  },[queue]);
  useEffect(()=>{
    const ctrl=new AbortController();
    let treePending=false, alertCounter=0;
    async function reload() {
      if (treePending) return;
      const epoch=mutationGen.current; treePending=true;
      try { const data=await call("/plan-tree/"+month,{signal:ctrl.signal});
        if (!ctrl.signal.aborted && epoch===mutationGen.current) accept(data);
      } catch(e) { if (!ctrl.signal.aborted) {
        if (e.status===401 || e.status===403 || e.status===404) { latestTree.current=null;setTree(null); }
        setLoadError(e.detail || "暂时无法同步计划，请检查网络并重试。");
      } } finally { treePending=false; }
    }
    async function readAlerts() {
      const n=++alertCounter, version=alertVersion.current;
      try { const data=await call("/plan-alerts",{signal:ctrl.signal});
        if (!ctrl.signal.aborted && n===alertCounter && version===alertVersion.current) {setAlerts(data);setAlertError("");}
      } catch(e) { if (!ctrl.signal.aborted && n===alertCounter && version===alertVersion.current) {
        if ([401,403,404].includes(e.status)) setAlerts(null);
        setAlertError(e.detail || "逾期提醒暂时无法同步。");
      } }
    }
    readRef.current=reload; alertRef.current=readAlerts;
    const poll=()=>{if(!document.hidden){void reload();void readAlerts();}};
    poll();const timer=setInterval(poll,5000);document.addEventListener("visibilitychange",poll);
    return ()=>{clearInterval(timer);ctrl.abort();document.removeEventListener("visibilitychange",poll);readRef.current=null;alertRef.current=null;};
  },[call,month,accept,refreshTick]);
  useEffect(()=>{
    const list=nav.current, btn=list?.querySelector('[aria-pressed="true"]');
    if(list && btn && list.scrollWidth>list.clientWidth) list.scrollLeft=Math.max(0,btn.offsetLeft-list.offsetLeft-(list.clientWidth-btn.offsetWidth)/2);
  },[month]);
  async function markAll(){
    if (!alerts?.count || marking) return;
    ++alertVersion.current;setMarking(true);
    try {await call("/plan-alerts/read-all",{method:"POST",data:{asOf:alerts.asOf}});
      if(alive.current){ ++alertVersion.current;setAlerts(null);setShowAlerts(false);void alertRef.current?.(); }
    } catch(e){ if(alive.current)setAlertError(e.detail || "未能标记已读，请重试。"); }
    finally{if(alive.current)setMarking(false);}
  }
  function openNode(id){
    if(reading.current){setNotice("请等图片读取完成再切换。");return;}
    setSelected(id);setTab("tree");setFolded(prev=>{const next=new Set(prev);next.delete("month");next.delete(id.slice(0,2));return next;});
    requestAnimationFrame(()=>document.getElementById("kp-row-"+id)?.scrollIntoView({block:"nearest"}));
  }
  async function goMonth(next,id){
    if(next===month){if(id)openNode(id);return;}
    if(reading.current){setNotice("请等图片读取完成再切换月份。");return;}
    if(!(await queue.flushAll())){setNotice("还有未保存的修改，请处理后再切换月份。");return;}
    if(alive.current) changeMonth(next,id || "");
  }
  async function move(id,position){
    const n=latestTree.current?.nodes.find(x=>x.id===id);
    if(!n || !latestTree.current.canManage)return false;
    queue.edit(n,{position});
    const ok=await queue.flush(id);
    if(!ok) {void readRef.current?.();setNotice("坐标未保存，可在任务详情中核对或重试。");}
    return ok;
  }
  const errors=queue.all().filter(e=>e.error);
  useEffect(()=>{if(errors.some(e=>e.conflict))void readRef.current?.();},[errors.map(e=>e.id+e.error).join("|")]);
  const names=new Map(board.members.map(m=>[m.id,m.name]));
  const rows=tree?.nodes || [];
  const visible=n=> n.id==="month" || (!folded.has("month") && !folded.has(n.parentId));
  const flip = id=>setFolded(prev=>{const next=new Set(prev); if(next.has(id))next.delete(id);else next.add(id);return next;});
  const readPanel = <div className="kp-alert-list">
    <div className="kp-alert-lead"><span>所有月份 · 按成员单独记录已读</span><button className="kp-plain" type="button" onClick={markAll} disabled={marking || !alerts?.count}>全部已读</button></div>
    {alertError && <p role="alert">{alertError}</p>}
    {!alerts ? !alertError && <p>正在获取提醒…</p> : alerts.count===0 ? <p>暂无未读逾期提醒。</p> : <><ul>{alerts.items.map(a=><li key={a.month+a.nodeId}>
      <button type="button" onClick={()=>{setShowAlerts(false);setTab("tree");void goMonth(a.month,a.nodeId);}}>
        <b>{a.title || pathLabel(a.nodeId)}</b><small>{a.month} · {pathLabel(a.nodeId)} · 截止 {when(a.dueAt)}</small></button></li>)}</ul>
      {alerts.count> alerts.items.length && <small>显示最近 {alerts.items.length} 条；全部已读会处理此刻的所有未读提醒。</small>}</>}
  </div>;
  return <section className="kp-workspace" aria-label="团队计划">
    <header className="kp-period"><div className="kp-months" ref={nav} role="group" aria-label="选择月份">{Array.from({length:12},(_,i)=>{
      const m=String(i+1).padStart(2,"0");return <button type="button" key={m} aria-pressed={month.slice(5)===m} onClick={()=>void goMonth(month.slice(0,5)+m)}>{i+1}月</button>;
    })}</div><div className="kp-period-tools"><YearChoice year={month.slice(0,4)} change={year=>goMonth(year+month.slice(4))}/>
      <button type="button" className={"kp-bell"+(alerts?.count?" has-alerts":"")} aria-haspopup={Dialog ? "dialog":undefined}
        aria-label={"逾期提醒："+(alerts?.count ?? "尚未同步")} onClick={()=>{setShowAlerts(v=>!v);void alertRef.current?.();}}><Bell/>
        {!!alerts?.count && <b>{alerts.count}</b>}</button></div></header>
    {showAlerts && (Dialog ? <Dialog title="逾期提醒" onClose={()=>setShowAlerts(false)} busy={marking}>{readPanel}</Dialog>:readPanel)}
    <nav className="kp-tabs" aria-label="计划视图">{TABS.map(({id,label,icon:Icon})=><button type="button" key={id} aria-pressed={tab===id}
      onClick={()=>{if(!reading.current)setTab(id);}}><Icon/>{label}</button>)}</nav>
    {loadError && <p className="kb-alert" role="alert">{loadError} <button type="button" onClick={()=>setTick(v=>v+1)}>重新加载</button></p>}
    {notice && <div role="status" className="kp-notice">{notice}<button type="button" onClick={()=>setNotice("")} aria-label="关闭提示"><X/></button></div>}
    {errors.length>0 && <div className="kp-notice" role="alert"><TriangleAlert/> 有 {errors.length} 个模块尚未保存：
      {errors.map(e=><button type="button" key={e.id} onClick={()=>openNode(e.id)}>{pathLabel(e.id)}</button>)}</div>}
    {!tree ? !loadError && <p role="status">正在加载 {month} 团队计划…</p> : tab==="tree" ? <>
      <div className="kp-title"><div><small>团队计划 / SOP</small><h2>{Number(month.slice(5))} 月执行树</h2></div>
        <span>4 周 × 7 天 <i>·</i> 自动保存</span></div>
      <div className="kp-sop"><div className="kp-row kp-col-head" aria-hidden="true"><b>模块 / 任务标题</b><b>负责人</b><b>截止时间</b><b>进度</b></div>
        {rows.filter(visible).map(n=>{
          const entry=queue.get(n.id), data={...n,...entry?.changes}, expanded=selected===n.id, branch=n.id==="month" || n.id.length===2;
          return <React.Fragment key={n.id}><div id={"kp-row-"+n.id} className={"kp-row kp-depth-"+(n.id==="month"?0:branch?1:2)+(expanded?" is-open":"")}>
            <div className="kp-task-title">{branch ? <button type="button" className="kp-fold" aria-label={(folded.has(n.id)?"展开":"折叠")+pathLabel(n.id)}
              aria-expanded={!folded.has(n.id)} onClick={()=>flip(n.id)}>{folded.has(n.id)?<ChevronRight/>:<ChevronDown/>}</button>:<i/>}
              <button type="button" className="kp-task" onClick={()=>{if(!reading.current)setSelected(expanded?"":n.id);}} aria-expanded={expanded}>
                <small>{slot(n.id)}</small><strong>{data.title || "未命名任务"}</strong></button></div>
            <span className="kp-task-owner">{names.get(data.ownerId) || (data.ownerId ? "原负责人已移除" : "未指派")}</span>
            <time className="kp-task-due" dateTime={data.dueAt || undefined}>{when(data.dueAt)}</time>
            <span className="kp-progress" aria-label={"完成 "+n.effectiveProgress+"%"}>{n.effectiveProgress}%</span></div>
            {expanded && <NodeEditor key={n.id} node={data} stored={n} entry={entry} queue={queue} members={board.members} canManage={tree.canManage}
              call={call} month={month} Dialog={Dialog} childActive={rows.some(c=>c.parentId===n.id && c.active)} update={fields=>queue.edit(n,fields)}
              onReading={v=>{reading.current=v;}} refresh={()=>readRef.current?.()}/>}
          </React.Fragment>;
        })}
      </div></> : tab==="canvas" ? <KanbanPlanCanvas nodes={rows} month={month} members={board.members} canManage={tree.canManage} onSelect={openNode} onMove={move}/> :
        <KanbanPlanReport nodes={rows} month={month} members={board.members} canManage={tree.canManage} onSelect={openNode}/>}
    {children && <details className="kp-archive" open={archive} onToggle={e=>setArchive(e.currentTarget.open)}>
      <summary>{month} · 原有计划、个人周计划及执行记录</summary>{archive && (React.isValidElement(children)
        ? React.cloneElement(children,{today:children.props.today?.slice(0,7)===month ? children.props.today : month+"-01"})
        : children)}</details>}
  </section>;
}
export default function KanbanPlanWorkspace({board,today,call,children,Dialog,initialPlan}) {
  const [period,setPeriod]=useState(()=>initialPlan || {month:today.slice(0,7),node:""});
  const [tab,setTab]=useState("tree");
  return <MonthWorkspace key={period.month} month={period.month} initialNode={period.node} changeMonth={(month,node)=>setPeriod({month,node})}
    board={board} call={call} tab={tab} setTab={setTab} Dialog={Dialog}>{children}</MonthWorkspace>;
}
