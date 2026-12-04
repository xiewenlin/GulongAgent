import React, { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import "./kanban-plan-datetime.css";

const pad = value => String(value).padStart(2,"0");
const names = ["一","二","三","四","五","六","日"];
const validMonth = s => /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(s);
const validDay = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !validMonth(s.slice(0,7))) return false;
  const date = new Date(s+"T12:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0,10) === s;
};
const twoDigitTime = (v,max) => /^\d{1,2}$/.test(v) && Number(v)<=max;
const chinese = day => { const [y,m,d]=day.split("-").map(Number); return y+"年"+m+"月"+d+"日"; };
const nowLocal = () => {
  const n=new Date();
  return {day:n.getFullYear()+"-"+pad(n.getMonth()+1)+"-"+pad(n.getDate()), hh:pad(n.getHours()), mm:pad(n.getMinutes())};
};
function shiftDay(day,diff) {
  const d=new Date(day+"T12:00:00Z"); d.setUTCDate(d.getUTCDate()+diff);
  const result=d.toISOString().slice(0,10); return validDay(result)?result:day;
}
function shiftMonth(month,diff) {
  const d=new Date(month+"-01T12:00:00Z"); d.setUTCMonth(d.getUTCMonth()+diff);
  const result=d.toISOString().slice(0,7); return validMonth(result)?result:month;
}
function starting(value) {
  const n=nowLocal();
  if(!value)return {...n,cleared:false};
  const [day,clock]=value.split("T"), [hh,mm]=(clock || "").split(":");
  return validDay(day) && twoDigitTime(hh,23) && twoDigitTime(mm,59) ? {day,hh,mm,cleared:false} : {...n,cleared:false};
}
function NativeDialog({title,children,onClose,className}) {
  const ref=useRef(null), id=useId();
  useEffect(()=>{const el=ref.current;el.showModal();return ()=>{if(el.open)el.close();};},[]);
  return <dialog ref={ref} className={"kb-modal "+className} aria-labelledby={id} onCancel={e=>{e.preventDefault();onClose();}}>
    <div className="kb-modal-head"><h2 id={id}>{title}</h2></div>{children}</dialog>;
}
function Picker({label,value,onChange,onClose,Dialog=NativeDialog}) {
  const initial=useRef(null); if(!initial.current)initial.current=starting(value);
  const [{day,hh,mm,cleared},set]=useState(initial.current);
  const [month,setMonth]=useState(initial.current.day.slice(0,7));
  const [cursor,setCursor]=useState(initial.current.day), [invalid,setInvalid]=useState(false);
  const grid=useRef(null), dateInput=useRef(null), hourInput=useRef(null), minuteInput=useRef(null), focusDate=useRef("");
  const today=nowLocal().day;
  const choose = (day,focus=false) => {
    if(focus)focusDate.current=day;
    set(p=>({...p,day,cleared:false}));setMonth(day.slice(0,7));setCursor(day);setInvalid(false);
  };
  useEffect(()=>{
    if(!focusDate.current)return;
    grid.current?.querySelector('[data-day="'+focusDate.current+'"]')?.focus();focusDate.current="";
  },[cursor,month]);
  function arrow(e,date) {
    const weekday=(new Date(date+"T12:00:00Z").getUTCDay()+6)%7;
    const diffs={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-weekday,End:6-weekday};
    if(!Object.hasOwn(diffs,e.key))return;
    e.preventDefault();
    const next=shiftDay(date,diffs[e.key]);
    if(next===cursor)return;
    focusDate.current=next;setMonth(next.slice(0,7));setCursor(next);
  }
  function navigate(diff) {
    const target=shiftMonth(month,diff);setMonth(target);setCursor(day.startsWith(target+"-") ? day : target+"-01");
  }
  const first=new Date(month+"-01T12:00:00Z"), offset=(first.getUTCDay()+6)%7, last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  const count=Math.ceil((offset+last)/7)*7;
  const valid=validDay(day)&&twoDigitTime(hh,23)&&twoDigitTime(mm,59);
  function confirm(e) {
    e.preventDefault();
    if(!cleared&&!valid){
      setInvalid(true);
      const input=!validDay(day)?dateInput:!twoDigitTime(hh,23)?hourInput:minuteInput;
      input.current?.focus();return;
    }
    onChange(cleared?"":day+"T"+pad(Number(hh))+":"+pad(Number(mm)));onClose();
  }
  return <Dialog title={"设置"+label} className="kp-date-modal" onClose={onClose}>
    <form className="kp-date-form" onSubmit={confirm}>
      <div className="kp-date-nav"><button type="button" aria-label="上个月" disabled={month==="1000-01"} onClick={()=>navigate(-1)}><ChevronLeft/></button>
        <strong aria-live="polite">{month.slice(0,4)} 年 {Number(month.slice(5))} 月</strong>
        <button type="button" aria-label="下个月" disabled={month==="9999-12"} onClick={()=>navigate(1)}><ChevronRight/></button></div>
      <div className="kp-date-week" aria-hidden="true">{names.map(d=><small key={d}>{d}</small>)}</div>
      <div className="kp-date-grid" role="group" aria-label="选择日期，方向键可切换日期" ref={grid}>
        {Array.from({length:count},(_,i)=>{
          const d=i-offset+1; if(d<1||d>last)return <span aria-hidden="true" key={"blank"+i}/>;
          const iso=month+"-"+pad(d);return <button type="button" data-day={iso} key={iso} aria-label={chinese(iso)} aria-pressed={!cleared&&iso===day}
            aria-current={iso===today?"date":undefined} tabIndex={cursor===iso?0:-1}
            onFocus={()=>setCursor(iso)} onKeyDown={e=>arrow(e,iso)} onClick={()=>choose(iso)}>{d}</button>;
        })}
      </div>
      <div className="kp-date-entry">
        <label><span><CalendarDays/>日期</span><input ref={dateInput} type="text" aria-label="日期（年-月-日）" placeholder="YYYY-MM-DD" maxLength={10}
          value={day} aria-invalid={invalid&&!validDay(day)} onChange={e=>{const v=e.target.value;
            set(p=>({...p,day:v,cleared:false}));if(validDay(v)){setMonth(v.slice(0,7));setCursor(v);}setInvalid(false);}}/></label>
        <div className="kp-date-clock"><span><Clock3/>时间 <small>24 小时制</small></span>
          <div><input type="text" ref={hourInput} inputMode="numeric" aria-label="小时" maxLength={2} placeholder="时" value={hh}
            aria-invalid={invalid&&!twoDigitTime(hh,23)} onChange={e=>{const v=e.target.value;set(p=>({...p,hh:v,cleared:false}));setInvalid(false);}}/>
          <b aria-hidden="true">:</b>
          <input type="text" ref={minuteInput} inputMode="numeric" aria-label="分钟" maxLength={2} placeholder="分" value={mm}
            aria-invalid={invalid&&!twoDigitTime(mm,59)} onChange={e=>{const v=e.target.value;set(p=>({...p,mm:v,cleared:false}));setInvalid(false);}}/></div></div>
      </div>
      {invalid && <p role="alert">请输入有效日期及 00:00 至 23:59 之间的时间。</p>}
      {cleared && <p role="status">已选择清除，确认后此时间将留空。</p>}
      <div className="kp-date-actions"><button type="button" onClick={()=>choose(today)}>今天</button>
        <button type="button" onClick={()=>{set(p=>({...p,day:"",cleared:true}));setInvalid(false);}}>清除</button>
        <button type="button" onClick={onClose}>取消</button><button type="submit">确认</button></div>
    </form>
  </Dialog>;
}
export default function KanbanPlanDateTime({label,value="",onChange,disabled=false,Dialog}) {
  const [open,setOpen]=useState(false);
  const readable=value ? (validDay(value.slice(0,10))?chinese(value.slice(0,10))+" "+value.slice(11,16):value) : "选择日期和时间";
  return <div className="kp-date-control"><span>{label}</span>
    <button type="button" className="kp-date-trigger" aria-label={"选择"+label} aria-haspopup="dialog" aria-expanded={open&&!disabled}
      disabled={disabled} onClick={()=>setOpen(true)}><CalendarDays/><span>{readable}</span><ChevronDown/></button>
    {open&&!disabled && <Picker label={label} value={value} Dialog={Dialog} onChange={onChange} onClose={()=>setOpen(false)}/>}
  </div>;
}
