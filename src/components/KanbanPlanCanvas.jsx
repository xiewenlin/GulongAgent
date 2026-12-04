import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CARD, fitNodes, slotLabel, slotPosition, zoomAt } from "./kanban-plan-geometry.mjs";
import "./kanban-tree-views.css";

const clampCoord = n => Math.max(-1_000_000, Math.min(1_000_000, Math.round(n)));
const midpoint = (a,b) => ({ x: (a.x+b.x)/2, y: (a.y+b.y)/2 });
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const source = "https://github.com/basketikun/infinite-canvas/blob/a848b4694c81409992bff6950a188a8c97ec6e1b/packages/workbench/src/lib/canvas/canvas-view.ts";

export default function KanbanPlanCanvas(props) {
  const data = props.tree || props;
  return <PlanCanvas key={data.month} nodes={data.nodes || []} canManage={data.canManage}
    onSelect={props.onOpenNode || props.onSelect} onMove={props.onMoveNode || props.onMove} />;
}
function PlanCanvas({ nodes, canManage, onSelect, onMove }) {
  const host = useRef(null), gestures = useRef({ contacts: new Map() }), mounted = useRef(true), deferred = useRef(new Set());
  const [view,setView] = useState({x:12,y:12,k:1});
  const [drag,setDrag] = useState(null), [notice,setNotice] = useState(""), [focusId,setFocusId] = useState("");
  const camera = useRef(view), suppressClick = useRef(false);
  const points = new Map(nodes.map(n => [n.id, drag?.id === n.id ? drag.pos : slotPosition(n)]));
  function moveView(v) { camera.current=v; setView(v); }
  function fit() {
    if (host.current) moveView(fitNodes([...points.values()],host.current.clientWidth,host.current.clientHeight));
  }
  function focusNode(id) {
    const pt = points.get(id), el = host.current;
    if (pt && el) moveView({k:1, x:(el.clientWidth-CARD.w)/2-pt.x, y:(el.clientHeight-CARD.h)/2-pt.y});
  }
  function changeZoom(factor) {
    const el=host.current;
    if (el) moveView(zoomAt(camera.current, camera.current.k*factor, {x:el.clientWidth/2,y:el.clientHeight/2}));
  }
  useLayoutEffect(() => {
    if (!nodes.length) return;
    if (host.current.clientWidth < 510) focusNode("month"); else fit();
    // Polls must not reset a user's pan/zoom on each tree fetch.
  }, [nodes.length]);
  useEffect(() => {
    mounted.current=true;
    const el=host.current;
    const wheel = e => {
      e.preventDefault();
      const r=el.getBoundingClientRect(), factor=e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      moveView(zoomAt(camera.current,camera.current.k*Math.exp(Math.max(-2,Math.min(2,-e.deltaY*factor/500))),
        {x:e.clientX-r.left,y:e.clientY-r.top}));
    };
    el.addEventListener("wheel",wheel,{passive:false});
    return () => { mounted.current=false; el.removeEventListener("wheel",wheel); };
  }, []);
  async function saveMove(id,pos) {
    if (!canManage || !onMove || deferred.current.has(id)) return;
    deferred.current.add(id);
    setNotice("正在保存位置…");
    try {
      const ok=await onMove(id,{x:clampCoord(pos.x),y:clampCoord(pos.y)});
      if (mounted.current) setNotice(ok === false ? "位置未保存，请重试。" : "位置已保存");
    } catch {
      if (mounted.current) setNotice("位置未保存，请重试。");
    } finally {
      deferred.current.delete(id);
      if (mounted.current) setDrag(last=>last?.id===id ? null : last);
    }
  }
  const coords=e=>{const r=host.current.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top};};
  function down(e) {
    if (e.button !== 0 && e.button !== 1) return;
    const g=gestures.current, p=coords(e), btn=e.target.closest("[data-task-node]");
    g.contacts.set(e.pointerId,p);
    const capture=btn || host.current;
    capture.setPointerCapture(e.pointerId);
    if (g.contacts.size >= 2) {
      const [a,b]=[...g.contacts.values()]; g.action={type:"pinch",d:Math.max(1,distance(a,b)),mid:midpoint(a,b),base:camera.current};
      suppressClick.current=true; setDrag(null); return;
    }
    suppressClick.current=false;
    const id=btn?.dataset.taskNode;
    g.action={type:id && canManage && !deferred.current.has(id) && e.button === 0 ? "node":"pan",id,base:camera.current,
      start:p,origin:points.get(id),moved:false};
  }
  function move(e) {
    const g=gestures.current, a=g.action;
    if (!a || !g.contacts.has(e.pointerId)) return;
    const p=coords(e); g.contacts.set(e.pointerId,p);
    if (a.type==="pinch" && g.contacts.size>=2) {
      const [b,c]=[...g.contacts.values()];
      moveView(zoomAt(a.base,a.base.k*distance(b,c)/a.d,a.mid,midpoint(b,c))); return;
    }
    const dx=p.x-a.start.x,dy=p.y-a.start.y;
    if (!a.moved && Math.hypot(dx,dy)<5) return;
    a.moved=true; suppressClick.current=true;
    if (a.type==="node") {
      a.pos={x:clampCoord(a.origin.x+dx/a.base.k),y:clampCoord(a.origin.y+dy/a.base.k)};
      setDrag({id:a.id,pos:a.pos});
    } else moveView({...a.base,x:a.base.x+dx,y:a.base.y+dy});
  }
  function end(e,cancelled) {
    const g=gestures.current,a=g.action;
    if (!g.contacts.delete(e.pointerId)) return;
    if (cancelled) suppressClick.current=true;
    if (a?.type==="node" && a.pos && !cancelled) void saveMove(a.id,a.pos);
    else if (a?.type==="node") setDrag(null);
    if (g.contacts.size>=2) {
      const [b,c]=[...g.contacts.values()];
      g.action={type:"pinch",d:Math.max(1,distance(b,c)),mid:midpoint(b,c),base:camera.current};
    } else g.action=g.contacts.size ? {type:"pan",base:camera.current,start:[...g.contacts.values()][0],moved:true} : null;
  }
  function keyboard(e) {
    const step={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (!step) return;
    e.preventDefault();
    const id=e.target.closest("[data-task-node]")?.dataset.taskNode;
    if (e.altKey && id && canManage) {
      const p=points.get(id); void saveMove(id,{x:p.x+step[0]*16,y:p.y+step[1]*16});
    } else moveView({...camera.current,x:camera.current.x-step[0]*72,y:camera.current.y-step[1]*72});
  }
  return <section className="kpt-canvas" aria-label="计划无限画布">
    <header className="kpt-canvas-tools">
      <label>定位模块 <select value={focusId} onChange={e=>{setFocusId(e.target.value);focusNode(e.target.value);}}>
        <option value="">选择模块</option>{nodes.map(n=><option key={n.id} value={n.id}>{slotLabel(n.id)}{n.title ? " / "+n.title : ""}</option>)}
      </select></label>
      <div className="kpt-camera-controls"><button type="button" onClick={()=>changeZoom(1/1.25)} aria-label="缩小画布">−</button>
        <output aria-label="画布缩放比例">{Math.max(.001,Math.round(view.k*1000)/10)}%</output>
        <button type="button" onClick={()=>changeZoom(1.25)} aria-label="放大画布">＋</button>
        <button type="button" onClick={()=>{setFocusId("");fit();}}>全图</button></div>
    </header>
    <div className="kpt-stage" ref={host} tabIndex={0} aria-label="计划关系画布，方向键平移，使用定位模块可快速浏览" onKeyDown={keyboard}
      style={{backgroundSize:(Math.max(7,24*view.k))+"px "+(Math.max(7,24*view.k))+"px",backgroundPosition:view.x+"px "+view.y+"px"}}
      onPointerDown={down} onPointerMove={move} onPointerUp={e=>end(e,false)} onPointerCancel={e=>end(e,true)} onLostPointerCapture={e=>end(e,true)}>
      <div className="kpt-world" style={{transform:"translate("+view.x+"px,"+view.y+"px) scale("+view.k+")"}}>
        <svg aria-hidden="true" width="1" height="1">{nodes.filter(n=>points.has(n.parentId)).map(n=>{
          const p=points.get(n.parentId),q=points.get(n.id), isDay=n.parentId!=="month";
          const x=p.x+CARD.w/2,y=p.y+CARD.h, t=q.x+CARD.w/2;
          const route=isDay ? "M "+p.x+" "+(p.y+CARD.h/2)+" H "+(Math.min(p.x,q.x)-12)+" V "+(q.y+CARD.h/2)+" H "+q.x :
            "M "+x+" "+y+" V "+((y+q.y)/2)+" H "+t+" V "+q.y;
          return <path key={n.id} d={route}/>;
        })}</svg>
        {nodes.map(n=>{const pos=points.get(n.id); return <button type="button" key={n.id} data-task-node={n.id} data-level={n.id==="month"?"month":n.parentId==="month"?"week":"day"}
          className="kpt-canvas-node" style={{left:pos.x,top:pos.y,width:CARD.w,height:CARD.h}}
          onFocus={e=>{if(e.target.matches(":focus-visible")) focusNode(n.id);}}
          onClick={e=>{if (!suppressClick.current || e.detail===0) onSelect?.(n.id);}}>
          <small>{slotLabel(n.id)} <span>{n.active ? n.effectiveProgress+"%" : "未规划"}</span></small>
          <strong>{n.title || "未命名模块"}</strong><i style={{width:(n.effectiveProgress || 0)+"%"}}/>
        </button>;})}
      </div>
    </div>
    <footer className="kpt-canvas-footer"><span>点击模块查看详情 · 拖空白平移 · 滚轮或双指缩放{canManage && " · 拖动模块调整位置（键盘 Alt＋方向键）"}</span>
      <span role="status">{notice}</span><span><a href={source} target="_blank" rel="noopener noreferrer">infinite-canvas · basketikun</a> · <a href="/infinite-canvas-license.txt" target="_blank" rel="noopener noreferrer">MIT</a></span>
    </footer>
  </section>;
}
