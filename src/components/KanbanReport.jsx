import React, { useState } from "react";
import "./kanban-report.css";

const STATUS = [
  { key: "todo", text: "待处理" },
  { key: "doing", text: "进行中" },
  { key: "done", text: "已完成" },
  { key: "unknown", text: "历史不明" },
];
const STAGES = [
  { key: "waitingMs", tone: "todo", text: "待处理停留" },
  { key: "workingMs", tone: "doing", text: "进行中停留" },
];
const SCALES = [{ key: "month", text: "月度" }, { key: "week", text: "周度" }];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const isCount = value => Number.isFinite(value) && value >= 0;
const fromCount = value => isCount(value) ? value : 0;
const pct = value => isCount(value) && value <= 100 ? value + "%" : "—";
const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const shanghai = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const stamp = value => {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? shanghai.format(date) : "";
};
function duration(value) {
  if (!isCount(value)) return "暂无记录";
  if (value === 0) return "0 分钟";
  if (value < 1_000) return "< 1 秒";
  if (value < MINUTE) return format.format(value / 1_000) + " 秒";
  if (value < HOUR) return format.format(value / MINUTE) + " 分钟";
  if (value < DAY) return format.format(value / HOUR) + " 小时";
  return format.format(value / DAY) + " 天";
}
function compactPeriod(kind, value) {
  if (!value) return "";
  if (kind === "month") return value.slice(0, 4) + " 年 " + Number(value.slice(5, 7)) + " 月";
  const start = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(start.getTime())) return value;
  const end = new Date(start.getTime() + 6 * DAY);
  return value.slice(5) + " 至 " + end.toISOString().slice(5, 10);
}
const statusCounts = metrics => ({ todo: metrics.todo, doing: metrics.doing, done: metrics.completed });
const nTasks = row => STATUS.reduce((total, item) => total + fromCount(row[item.key]), 0);
const timeSum = row => fromCount(row.waitingMs) + fromCount(row.workingMs);

function StatusLegend({ values }) {
  return <div className="kbr-legend">{STATUS
    .filter(item => item.key !== "unknown" || fromCount(values[item.key]) > 0)
    .map(item => <span key={item.key} className="kbr-legend-item">
      <i data-tone={item.key} aria-hidden="true" />
      {item.text}<strong>{fromCount(values[item.key])}</strong>
    </span>)}</div>;
}

function StatusTrack({ values }) {
  const total = nTasks(values);
  return <div className="kbr-status-track" aria-hidden="true">
    {total > 0 && STATUS.filter(item => fromCount(values[item.key]) > 0).map(item =>
      <i key={item.key} data-tone={item.key} style={{ flexGrow: values[item.key] }} />
    )}
  </div>;
}

export function KanbanProgressCards({ report, month, week }) {
  if (!report || !report.month || !report.week) return null;
  return <section className="kbr-progress-grid" aria-label="团队任务完成概览">
    {SCALES.map(({ key, text }) => {
      const data = report[key];
      const values = statusCounts(data);
      const when = compactPeriod(key, key === "month" ? month : week);
      return <article key={key} className="kbr-panel kbr-progress-card" data-period={key}>
        <div className="kbr-card-top">
          <h3>{text}任务完成率</h3>
          {when && <span className="kbr-period-chip">{when}</span>}
        </div>
        <div className="kbr-reading">
          <strong className="kbr-pct">{pct(data.completion)}</strong>
          <span>{data.total ? `已完成 ${data.completed} / ${data.total} 项` : "本期暂无任务"}</span>
        </div>
        <StatusTrack values={values} />
        <StatusLegend values={values} />
      </article>;
    })}
    <p className="kbr-method">任务按截止日归入月份和周次，未设截止日按创建日归入。完成率 = 已完成任务数 ÷ 本期任务总数。</p>
  </section>;
}

function plotMax(count) {
  if (count <= 3) return 3;
  const seed = count / 3;
  const factor = 10 ** Math.floor(Math.log10(seed));
  const step = ([1, 2, 5, 10].find(n => n * factor >= seed) || 10) * factor;
  return step * 3;
}
function FlowTrend({ trend, history }) {
  const [chosenDate, selectDate] = useState("");
  const points = Array.isArray(trend) ? trend : [];
  const current = points.find(point => point.date === chosenDate) || points.at(-1);
  if (!current) return <p className="kbr-empty">
    {history === "truncated" || history === "unavailable" ? "历史记录暂不可完整读取，未绘制趋势。" : "本周期暂无可绘制的状态趋势。"}
  </p>;
  const max = plotMax(Math.max(0, ...points.map(nTasks)));
  const tickIndices = new Set([0, ...[.25, .5, .75, 1].map(part => Math.round((points.length - 1) * part))]);
  return <div className="kbr-trend">
    <div className="kbr-trend-plot" aria-hidden="true">
      <div className="kbr-y-ticks">
        {[max, 2 * max / 3, max / 3, 0].map(tick => <span key={tick}>{tick}</span>)}
      </div>
      <div className="kbr-chart">
        <div className="kbr-chart-lines"><i /><i /><i /><i /></div>
        <div className="kbr-trend-bars" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
          {points.map(point =>
            <div key={point.date} className="kbr-trend-column" data-current={current.date === point.date ? "yes" : undefined}>
              {STATUS.filter(item => fromCount(point[item.key]) > 0).map(item =>
                <i key={item.key} data-tone={item.key} style={{ height: `${point[item.key] / max * 100}%` }} />
              )}
            </div>
          )}
        </div>
      </div>
      <div className="kbr-x-ticks">
        {points.map((point, index) => tickIndices.has(index) && <time dateTime={point.date}
          key={point.date} style={{left: `${(index + .5) / points.length * 100}%` }}>{point.date.slice(5)}</time>)}
      </div>
    </div>
    <div className="kbr-chart-readout">
      <label>查看日期<select value={current.date} onChange={event => selectDate(event.target.value)}>
        {points.map(point => <option key={point.date} value={point.date}>{point.date}</option>)}
      </select></label>
      <div aria-live="polite" aria-atomic="true"><StatusLegend values={current} /></div>
    </div>
  </div>;
}

function TimingStages({ timing = {} }) {
  const sum = timeSum(timing);
  return <>
    {isCount(timing.waitingMs) || isCount(timing.workingMs) ? <>
      <div className="kbr-timing-track" aria-hidden="true">
        {sum > 0 && STAGES.filter(stage => fromCount(timing[stage.key]) > 0).map(stage =>
          <i key={stage.key} data-tone={stage.tone} style={{ flexGrow: timing[stage.key] }} />
        )}
      </div>
      <dl className="kbr-stage-metrics">{STAGES.map(stage => <div key={stage.key}>
        <dt><i data-tone={stage.tone} aria-hidden="true" />{stage.text}</dt>
        <dd>{duration(timing[stage.key])}</dd>
      </div>)}
        <div><dt>完成周期中位数</dt><dd>{duration(timing.medianCycleMs)}</dd>
          {isCount(timing.cycleSamples) && timing.cycleSamples > 0 && <small>{timing.cycleSamples} 项样本 · 从首次开工到最近完成</small>}
        </div>
      </dl>
    </> : <p className="kbr-empty">暂无可核实的阶段耗时。</p>}
    <p className="kbr-method">以任务状态的历史变更计算累计停留时间，非实际工时。已完成期间不计入阶段停留。</p>
    {(fromCount(timing.tracked) > 0 || fromCount(timing.missing) > 0) &&
      <p className="kbr-coverage">有记录 {fromCount(timing.tracked)} 项 · 缺少记录 {fromCount(timing.missing)} 项</p>}
  </>;
}

function SlowTasks({ rows, onTask }) {
  const list = (Array.isArray(rows) ? rows : []).filter(row => timeSum(row) > 0).slice(0, 5);
  if (!list.length) return <p className="kbr-empty">暂无有耗时记录的关注任务。</p>;
  const max = Math.max(...list.map(timeSum));
  return <ol className="kbr-watch-list">{list.map(row => {
    const milestones = [
      ["创建", row.createdAt],
      ["首次开工", row.startedAt],
      [row.status === "done" ? "完成" : "上次完成", row.completedAt],
      ["最近换列", row.status === "done" && row.completedAt ? null : row.lastChangedAt],
    ].filter(([, value]) => stamp(value));
    return <li key={row.id}>
      <div className="kbr-watch-head">
        {onTask
          ? <button type="button" className="kbr-task-link" onClick={() => onTask(row.id)}>{row.title}</button>
          : <strong>{row.title}</strong>}
        <span className="kbr-task-status" data-state={row.status}>{STATUS.find(item => item.key === row.status)?.text || "状态不明"}</span>
      </div>
      <div className="kbr-task-track" aria-hidden="true">{STAGES.filter(stage => fromCount(row[stage.key]) > 0).map(stage =>
        <i key={stage.key} data-tone={stage.tone} style={{ width: `${row[stage.key] / max * 100}%` }} />
      )}</div>
      <div className="kbr-watch-meta">
        <span>{row.assigneeName || "未指派"}</span>
        {STAGES.map(stage => <span key={stage.key}>{stage.text} <strong>{duration(row[stage.key])}</strong></span>)}
      </div>
      {milestones.length > 0 && <div className="kbr-watch-meta kbr-milestones">{milestones.map(([label, value]) =>
        <span key={label}>{label} <time dateTime={value}>{stamp(value)}</time></span>
      )}</div>}
    </li>;
  })}</ol>;
}

export default function KanbanReport({ report, month, week, onTask }) {
  const [view, setView] = useState("month");
  if (!report || !report.month || !report.week) return null;
  const metrics = report[view];
  const when = compactPeriod(view, view === "month" ? month : week);
  const titleTime = stamp(report.asOf);
  const periodText = view === "month" ? "所选月" : "所选周";
  return <section className="kbr-report" aria-label="执行数据报表">
    <header className="kbr-report-top">
      <div>
        <h2>执行数据报表</h2>
        {titleTime && <p>统计时点 <time dateTime={report.asOf}>{titleTime}</time>（北京时间）</p>}
      </div>
      <div className="kbr-switch" role="group" aria-label="报表周期">{SCALES.map(({ key, text }) =>
        <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{text}</button>
      )}</div>
    </header>
    {metrics.total > 0 ? <>
      <dl className="kbr-kpis">
        <div><dt>{periodText}任务</dt><dd>{metrics.total}<small>项</small></dd></div>
        <div><dt>进行中</dt><dd>{metrics.doing}<small>项</small></dd></div>
        <div><dt>逾期未完成</dt><dd>{metrics.overdue}<small>项</small></dd></div>
        <div><dt>平均填报进度</dt><dd>{pct(metrics.progress)}</dd></div>
      </dl>
      <div className="kbr-chart-grid">
        <article className="kbr-panel">
          <div className="kbr-card-top"><h3>任务状态趋势</h3>{when && <span className="kbr-period-chip">{when}</span>}</div>
          <p className="kbr-method">同组任务按天统计：过去日期取日末，今天取统计时点；不含未来日期。</p>
          <FlowTrend key={view + when} trend={metrics.trend} history={metrics.history} />
          {metrics.history === "partial" && <p className="kbr-coverage">部分任务历史不完整，图中单列为「历史不明」。</p>}
        </article>
        <article className="kbr-panel">
          <div className="kbr-card-top"><h3>耗时节点</h3><span className="kbr-period-chip">累计时长</span></div>
          <TimingStages timing={metrics.timing || {}} />
        </article>
      </div>
      <article className="kbr-panel">
        <div className="kbr-card-top"><h3>关注任务列表</h3><span className="kbr-period-chip">累计停留最长的 5 项</span></div>
        <SlowTasks rows={metrics.slow} onTask={onTask} />
      </article>
    </> : <p className="kbr-panel kbr-empty">本期暂无归档任务。为看板中的任务设置截止日后，可在对应周期查看执行报告。</p>}
  </section>;
}
