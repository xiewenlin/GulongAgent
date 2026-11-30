import {
  ArrowRight,
  Bell,
  Brain,
  Briefcase,
  Camera,
  ChartLineUp,
  ChatCircleText,
  CheckCircle,
  Coins,
  Clock,
  Cpu,
  CreditCard,
  DesktopTower,
  FloppyDisk,
  Gauge,
  LockKey,
  PaperPlaneRight,
  Pulse,
  Receipt,
  ShieldCheck,
  UploadSimple,
  UserCircle,
  Wallet,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, formatMoney, localizedFetch } from "../api.js";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import { AccountSecurityPanel } from "./AccountSecurityPanel.jsx";
import { WorkerManagementPanel } from "./WorkerPages.jsx";
import { subscriptionOrderName } from "../subscriptions.js";

const dashboardMenu = [
  { id: "overview", label: "账户总览", icon: Gauge },
  { id: "brain", label: "第二大脑", icon: Brain },
  { id: "feedback", label: "我的反馈", icon: ChatCircleText },
  { id: "worker", label: "威客管理", icon: Briefcase },
  { id: "earnings", label: "我的收益", icon: ChartLineUp },
  { id: "billing", label: "会员与充值", icon: CreditCard },
  { id: "security", label: "账号安全", icon: LockKey },
  { id: "profile", label: "个人资料", icon: UserCircle },
];

const statusText = {
  uploading: "正在上传",
  queued_for_analysis: "等待分析",
  analyzing: "正在分析",
  completed: "处理完成",
  failed: "处理失败",
  pending: "待支付",
  paid: "已支付",
  approved: "已通过",
  rejected: "已拒绝",
  open: "待处理",
  processing: "处理中",
  resolved: "已处理",
  closed: "已处理",
};

function EmptyPanel({ icon: Icon, title, text, action }) {
  return <div className="account-empty"><Icon size={34} weight="duotone" /><strong>{title}</strong><p>{text}</p>{action}</div>;
}

function BrainCard({ item }) {
  const done = item.status === "completed";
  const failed = item.status === "failed";
  return <article className={`account-brain-card ${done ? "done" : failed ? "failed" : ""}`}>
    <header><div className="account-file-icon"><Brain size={21} /></div><div><strong>{item.originalName}</strong><span>{new Date(item.createdAt).toLocaleString("zh-CN")} · {(item.size / 1024 / 1024).toFixed(1)} MB</span></div><em>{statusText[item.status] || item.status}</em></header>
    <div className="account-progress"><span style={{ width: `${item.progress}%` }} /></div>
    <div className="account-progress-meta"><span>处理进度</span><strong>{item.progress}%</strong></div>
    {item.result && <div className="account-result"><CheckCircle size={18} weight="fill" /><div><strong>分析结果</strong><p>{item.result}</p></div></div>}
    {item.feedback && <div className="account-result feedback"><ChatCircleText size={18} weight="fill" /><div><strong>古龙团队反馈</strong><p>{item.feedback}</p></div></div>}
    {!item.result && !item.feedback && <p className="account-waiting"><Clock size={16} /> 系统会在分析过程中持续更新这里，无需重复上传。</p>}
  </article>;
}

function FeedbackCard({ item }) {
  const status = item.status || "open";
  return <article className={`account-feedback-card ${status}`}>
    <header><div><span>反馈编号</span><strong>{item.id}</strong></div><em className={`status-pill ${status}`}>{statusText[status] || status}</em></header>
    <section><span>我的反馈</span><p>{item.message}</p></section>
    {item.screenshots?.length > 0 && <div className="account-feedback-screenshots">{item.screenshots.map((url, index) => <a key={`${url}-${index}`} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`反馈截图 ${index + 1}`} /></a>)}</div>}
    {(item.progress || item.response) && <div className="account-feedback-worklog"><strong>{status === "resolved" || status === "closed" ? "处理结果" : "当前处理进度"}</strong>{item.progress && <p>{item.progress}</p>}{item.response && <div><span>古龙团队回复</span><p>{item.response}</p></div>}</div>}
    {item.responseAttachments?.length > 0 && <div className="account-feedback-results">{item.responseAttachments.map((asset) => asset.kind === "video" ? <figure key={asset.id}><video controls preload="metadata" src={asset.url} /><figcaption>{asset.filename}</figcaption></figure> : <a key={asset.id} href={asset.url} target="_blank" rel="noreferrer"><img src={asset.url} alt={asset.filename} /><span>{asset.filename}</span></a>)}</div>}
    {status === "open" && <p className="account-feedback-waiting"><Clock size={18} />反馈已进入待处理队列，我们会持续更新这里。</p>}
    <footer><time>{new Date(item.createdAt).toLocaleString("zh-CN")}</time>{item.resolvedAt && <span>处理完成：{new Date(item.resolvedAt).toLocaleString("zh-CN")}</span>}</footer>
  </article>;
}

function earningsTime(value) {
  return value ? new Date(value).toLocaleString("zh-CN") : "暂无记录";
}

function queueLabel(value) {
  return ({ processing: "任务处理中", polling: "正在轮询", reachable: "连接正常", idle: "等待接单", offline: "离线" })[value] || "等待接单";
}

function EarningsPanel({ summary, loading }) {
  if (loading) return <section className="account-module earnings-module"><div className="earnings-loading"><span /><strong>正在核对服务端结算流水</strong></div></section>;
  if (!summary) return <section className="account-module earnings-module"><EmptyPanel icon={ChartLineUp} title="收益数据暂时无法加载" text="请刷新后重试；未结算或失败任务不会计入收益。" /></section>;
  const account = summary.account || {};
  return <section className="account-module earnings-module">
    <header><div><span>H3 NODE EARNINGS</span><h2>MiniMax H3 共享节点收益</h2><p>收益以服务端成功回调后的真实结算流水为准；失败、取消与重复回调不会重复计入。</p></div><div className="earnings-currency">CNY · 人民币</div></header>
    <div className="earnings-metrics">
      <article className="primary"><Coins size={25} weight="duotone" /><span>累计总收益</span><strong>{formatMoney(account.total_earnings_fen || 0)}</strong><small>已结算与待结算合计</small></article>
      <article><ChartLineUp size={25} weight="duotone" /><span>平均每天收益</span><strong>{formatMoney(account.average_daily_earnings_fen || 0)}</strong><small>按中国自然日计算 · {account.active_days || 0} 天</small></article>
      <article><CheckCircle size={25} weight="duotone" /><span>已结算收益</span><strong>{formatMoney(account.settled_earnings_fen || 0)}</strong><small>已进入账户余额</small></article>
      <article><Clock size={25} weight="duotone" /><span>待结算收益</span><strong>{formatMoney(account.pending_earnings_fen || 0)}</strong><small>等待服务端完成结算</small></article>
      <article><DesktopTower size={25} weight="duotone" /><span>参与接单设备</span><strong>{account.device_count || 0} 台</strong><small>当前账户绑定与历史执行节点</small></article>
    </div>
    <div className="earnings-devices-head"><div><span>BOUND COMPUTE NODES</span><h3>我的接单设备</h3></div><p><Pulse size={19} /> 节点连续 3 分钟没有领取或回调心跳时显示为离线。</p></div>
    {summary.devices?.length ? <div className="earnings-device-list">{summary.devices.map((device) => <article className={`earnings-device ${device.online ? "online" : "offline"}`} key={`${device.node_id}-${device.node_name}`}>
      <header><div className="earnings-device-icon"><DesktopTower size={27} weight="duotone" /></div><div><strong>{device.node_name || "未命名节点"}</strong><code title="匿名稳定节点 ID">{device.node_id}</code></div><span><i />{device.online ? "在线" : "离线"}</span></header>
      <div className="earnings-device-grid">
        <dl><dt><Cpu size={18} /> GPU / 显存</dt><dd>{device.gpu_name || "未上报"}{device.vram_mb ? ` · ${(device.vram_mb / 1024).toFixed(device.vram_mb % 1024 ? 1 : 0)} GB` : ""}</dd></dl>
        <dl><dt>队列状态</dt><dd>{queueLabel(device.queue_status)}</dd></dl>
        <dl><dt>累计完成任务</dt><dd>{device.completed_task_count || 0} 个</dd></dl>
        <dl><dt>累计收益</dt><dd>{formatMoney(device.total_earnings_fen || 0)}</dd></dl>
        <dl><dt>平均每天收益</dt><dd>{formatMoney(device.average_daily_earnings_fen || 0)}</dd></dl>
        <dl><dt>最近接单时间</dt><dd>{earningsTime(device.last_claimed_at)}</dd></dl>
        <dl><dt>最近回调时间</dt><dd>{earningsTime(device.last_callback_at)}</dd></dl>
        <dl><dt>最近完成时间</dt><dd>{earningsTime(device.last_completed_at)}</dd></dl>
      </div>
    </article>)}</div> : <EmptyPanel icon={DesktopTower} title="还没有接单设备" text="在已激活的古龙桌面端绑定当前账号并开启 MiniMax H3 本地节点后，设备会显示在这里。" />}
  </section>;
}

export function AccountDashboard({ user, openAuth, navigate, onUser, onNotificationsRead }) {
  const confirmAction = useConfirmDialog();
  const [active, setActive] = useState(() => {
    const section = new URLSearchParams(window.location.search).get("section");
    return dashboardMenu.some((item) => item.id === section) ? section : "overview";
  });
  const [data, setData] = useState(null);
  const [earnings, setEarnings] = useState(null);
  const [earningsLoading, setEarningsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [profile, setProfile] = useState({ displayName: "", username: "", bio: "", wechatId: "" });
  const [busy, setBusy] = useState("");
  const [resubmission, setResubmission] = useState(null);
  const [recharge, setRecharge] = useState(null);
  const [rechargeAmount, setRechargeAmount] = useState("100");
  const [securityRefresh, setSecurityRefresh] = useState(0);
  const [notificationBusy, setNotificationBusy] = useState("");
  const [notificationError, setNotificationError] = useState("");
  const notificationAction = useRef(false);
  const loadVersion = useRef(0);
  const notificationOwner = useRef(user?.id);
  notificationOwner.current = user?.id;

  async function load() {
    if (!user) { setLoading(false); return; }
    const version = ++loadVersion.current;
    setLoading(true); setMessage("");
    try {
      const result = await apiFetch("/api/account/dashboard");
      if (version !== loadVersion.current) return;
      setData(result);
      if (result.profile.role !== user.role || result.profile.edition?.key !== user.edition?.key) {
        onUser?.({ ...user, role: result.profile.role, edition: result.profile.edition });
      }
      setProfile({ displayName: result.profile.displayName || "", username: result.profile.username || "", bio: result.profile.bio || "", wechatId: result.profile.wechatId || "" });
    } catch (error) { setMessage(error.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { load(); }, [user]);

  async function loadEarnings() {
    if (!user) return;
    setEarningsLoading(true); setMessage("");
    try { setEarnings(await apiFetch("/api/account/earnings/summary")); }
    catch (error) { setMessage(error.message); }
    finally { setEarningsLoading(false); }
  }

  useEffect(() => { if (active === "earnings") loadEarnings(); }, [active, user?.id]);

  const activeUploads = useMemo(() => (data?.brainUploads || []).filter((item) => !["completed", "failed"].includes(item.status)).length, [data]);
  const completedUploads = useMemo(() => (data?.brainUploads || []).filter((item) => item.status === "completed").length, [data]);

  async function saveProfile(event) {
    event.preventDefault(); setBusy("profile"); setMessage("");
    try {
      const result = await apiFetch("/api/account/profile", { method: "PUT", body: JSON.stringify(profile) });
      onUser?.({ ...user, ...result.user });
      setData((current) => ({ ...current, profile: { ...current.profile, ...result.user } }));
      setMessage("个人资料已保存，网站右上角昵称已经同步更新。");
    } catch (error) { setMessage(error.message); }
    finally { setBusy(""); }
  }

  async function uploadAvatar(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("avatar"); setMessage("");
    try {
      const presigned = await apiFetch("/api/account/avatar/presign", { method: "POST", body: JSON.stringify({ filename: file.name, contentType: file.type, bytes: file.size }) });
      const upload = await localizedFetch(presigned.uploadUrl, { method: "PUT", headers: presigned.requiredHeaders, body: file });
      if (!upload.ok) throw new Error("头像上传到腾讯云 COS 失败，请重试");
      const completed = await apiFetch(`/api/account/avatar/${presigned.uploadId}/complete`, { method: "POST", body: "{}" });
      setData((current) => ({ ...current, profile: { ...current.profile, avatar: completed.avatar } }));
      onUser?.({ ...user, avatar: completed.avatar });
      setMessage("头像已更新，并可通过桌面端资料接口自动同步。");
    } catch (error) { setMessage(error.message); }
    finally { setBusy(""); }
  }

  async function readNotifications(notification = null, open = false) {
    if (notificationAction.current) return;
    notificationAction.current = true;
    const ownerId = user.id;
    setNotificationBusy(notification?.id || "all"); setNotificationError("");
    try {
      const result = await apiFetch(notification ? `/api/account/notifications/${notification.id}/read` : "/api/account/notifications/read-all", { method: "POST", body: "{}" });
      if (notificationOwner.current !== ownerId) return;
      // Discard dashboard snapshots started before the acknowledgement so a
      // late response cannot restore reminders that were just closed.
      loadVersion.current += 1;
      setData((current) => current && ({ ...current, notificationUnreadCount: result.unread,
        notifications: (current.notifications || []).map((item) =>
          (notification ? item.id === notification.id : !item.createdAt || new Date(item.createdAt) <= new Date(result.readAt))
            ? { ...item, readAt: item.readAt || result.readAt } : item) }));
      onNotificationsRead?.(result, ownerId);
      if (open && notification) setActive(notification.type?.startsWith("feedback_") ? "feedback" : notification.type?.startsWith("worker_") ? "worker" : notification.type === "administrator_role_granted" ? "overview" : "billing");
    } catch (error) { if (notificationOwner.current === ownerId) setNotificationError(error.message || "标记已读失败，请重试"); }
    finally { notificationAction.current = false; setNotificationBusy(""); }
  }

  async function openNotification(notification) {
    await readNotifications(notification, true);
  }

  async function resubmitOffline(event) {
    event.preventDefault();
    setBusy("resubmit"); setMessage("");
    try {
      await apiFetch(`/api/billing/offline-payments/${resubmission.order.id}/resubmit`, { method: "POST", body: JSON.stringify({ note: resubmission.note }) });
      setResubmission(null);
      await load();
      setActive("billing");
      setMessage("线下支付申请已重新提交，管理员会再次审核。");
    } catch (error) { setMessage(error.message); }
    finally { setBusy(""); }
  }

  async function cancelSubscription() {
    if (!await confirmAction({
      tone: "warning",
      eyebrow: "SUBSCRIPTION RENEWAL",
      title: "停止自动续订？",
      message: "当前会员权益会完整保留到本周期到期日，届时不再自动续费。",
      note: "你可以在到期前继续使用全部已开通的会员能力。",
      confirmLabel: "停止自动续订",
    })) return;
    try { await apiFetch("/api/billing/subscription/cancel", { method: "POST", body: "{}" }); setMessage("已关闭自动续订，本周期权益不受影响。"); await load(); }
    catch (error) { setMessage(error.message); }
  }

  async function submitOfflineRecharge(event) {
    event.preventDefault();
    const amountFen = Math.round(Number(rechargeAmount) * 100);
    if (!Number.isSafeInteger(amountFen) || amountFen < 100 || amountFen > 5_000_000) {
      setMessage("请输入 1–50000 元的有效充值金额。");
      return;
    }
    setBusy("offline-recharge"); setMessage("");
    try {
      const result = await apiFetch("/api/billing/orders", { method: "POST", body: JSON.stringify({ kind: "recharge", provider: "offline", amountFen }) });
      setRecharge(result);
      await load();
      setActive("billing");
    } catch (error) { setMessage(error.message); }
    finally { setBusy(""); }
  }

  if (!user) return <main id="main-content" className="account-gate section-shell"><LockKey size={42} weight="duotone" /><span>GULONG ACCOUNT</span><h1>登录你的古龙后台</h1><p>在一个地方查看第二大脑处理结果、会员、余额和网页版使用额度。</p><button className="button primary" onClick={() => openAuth("login")}>登录继续</button></main>;
  if (loading) return <main id="main-content" className="account-loading section-shell"><span /><strong>正在装载你的古龙工作空间</strong></main>;

  const subscription = data?.subscription;
  const isMember = subscription?.status === "active";
  const isShortVideoMember = isMember && subscription?.plan === "short_video_monthly";
  const accountRole = data?.profile.role || user.role || "user";
  const isAdmin = accountRole === "admin";
  const identityLabel = isAdmin ? "管理员" : isShortVideoMember ? "短视频包月用户" : isMember ? "订阅会员" : "普通用户";
  const editionName = data?.profile.edition?.name || user.edition?.name || "古龙版";
  const avatar = data?.profile.avatar || user.avatar || null;
  const unreadNotifications = (data?.notifications || []).filter((item) => !item.readAt);
  const unreadNotificationCount = data?.notificationUnreadCount ?? unreadNotifications.length;
  const rechargeFen = Math.round(Number(rechargeAmount || 0) * 100);
  const rechargeBonusFen = rechargeFen >= 50_000 ? Math.floor(rechargeFen * 0.1) : 0;
  return <main id="main-content" className="account-page section-shell">
    <aside className="account-sidebar">
      <div className="account-identity"><div>{avatar ? <img src={avatar} alt="个人头像" /> : (data?.profile.displayName || data?.profile.username || "古").slice(0, 1).toUpperCase()}</div><span>MY GULONG</span><strong>{data?.profile.displayName || data?.profile.username || "古龙用户"}</strong><small>{data?.profile.email}</small><p className="account-identity-meta"><b>{editionName}</b><em className={isAdmin ? "admin" : ""}>{identityLabel}</em></p></div>
      <nav>{dashboardMenu.map((item) => { const Icon = item.icon; return <button key={item.id} className={active === item.id ? "active" : ""} onClick={() => { setActive(item.id); setMessage(""); }}><Icon size={19} weight={active === item.id ? "fill" : "regular"} />{item.label}</button>; })}</nav>
      {isAdmin && <button className="account-admin-link" onClick={() => navigate("/admin")}><ShieldCheck size={20} /> 进入管理员后台 <ArrowRight size={17} /></button>}
    </aside>
    <section className="account-workspace">
      <header className="account-workspace-head"><div><span>PERSONAL CONSOLE</span><h1>{dashboardMenu.find((item) => item.id === active)?.label}</h1></div><button className="button small ghost" onClick={active === "earnings" ? loadEarnings : active === "security" ? () => setSecurityRefresh((value) => value + 1) : load}>刷新数据</button></header>
      {message && <div className={`account-message ${message.includes("已") || message.includes("现在") ? "success" : "error"}`}>{message}</div>}
      {unreadNotificationCount > 0 && <section className="account-notifications" aria-label="未读消息提醒" aria-busy={Boolean(notificationBusy)}>
        <header><h2><Bell size={20} />消息提醒 <span>{unreadNotificationCount} 条未读</span></h2><button type="button" className="button small secondary" disabled={Boolean(notificationBusy)} onClick={() => readNotifications()}><CheckCircle size={19} />{notificationBusy === "all" ? "正在标记已读…" : "已读全部"}</button></header>
        {notificationError && <p className="form-error" role="alert">{notificationError}</p>}
        <div className="account-notification-stack">{unreadNotifications.map((notification) => <article key={notification.id}>
          <button type="button" className="account-notification-open" disabled={Boolean(notificationBusy)} onClick={() => openNotification(notification)}><Bell size={21} weight="fill" /><span><strong>{notification.title}</strong><small>{notification.message}{notification.reason ? ` 原因：${notification.reason}` : ""}</small></span><ArrowRight size={18} /></button>
          <button type="button" className="account-notification-dismiss" disabled={Boolean(notificationBusy)} aria-label={`标记为已读并关闭：${notification.title}`} title="标记为已读并关闭" onClick={() => readNotifications(notification)}><X size={20} /></button>
        </article>)}</div>
      </section>}

      {active === "overview" && <>
        <div className="account-metric-grid"><article><Brain size={22} /><span>正在处理</span><strong>{activeUploads}</strong><small>第二大脑任务</small></article><article><CheckCircle size={22} /><span>完成分析</span><strong>{completedUploads}</strong><small>可查看结果与反馈</small></article><article><Wallet size={22} /><span>账户余额</span><strong>{formatMoney(data?.balanceFen || 0)}</strong><small>{isShortVideoMember ? `其中短视频额度 ${formatMoney(data?.shortVideoPackage?.packageBalanceFen || 0)}` : "用于模型与工作流"}</small></article><article><ShieldCheck size={22} /><span>账号身份</span><strong>{identityLabel}</strong><small>{editionName}{isMember && subscription.currentPeriodEnd ? ` · 有效至 ${new Date(subscription.currentPeriodEnd).toLocaleDateString("zh-CN")}` : ""}</small></article></div>
        <div className="account-overview-grid"><section><header><div><span>SECOND BRAIN</span><h2>最近处理进度</h2></div><button onClick={() => setActive("brain")}>查看全部 <ArrowRight size={15} /></button></header>{data?.brainUploads?.length ? data.brainUploads.slice(0, 2).map((item) => <BrainCard item={item} key={item.id} />) : <EmptyPanel icon={Brain} title="还没有第二大脑记录" text="上传 ZIP 后，分析进度和团队反馈会显示在这里。" action={<button className="button small secondary" onClick={() => navigate("/upload")}><UploadSimple size={16} /> 上传知识</button>} />}</section><section className="account-quick"><span>QUICK ACTIONS</span><h2>下一步做什么？</h2><button onClick={() => navigate("/agent")}><PaperPlaneRight size={20} /><div><strong>进入网页版古龙</strong><small>PearAPI 免费模型对话</small></div><ArrowRight size={16} /></button><button onClick={() => navigate("/upload")}><Brain size={20} /><div><strong>把知识带回古龙</strong><small>上传第二大脑 ZIP</small></div><ArrowRight size={16} /></button><button onClick={() => navigate("/pricing")}><CreditCard size={20} /><div><strong>订阅会员</strong><small>按月或按年手动续费</small></div><ArrowRight size={16} /></button></section></div>
      </>}

      {active === "brain" && <section className="account-module"><header><div><span>KNOWLEDGE RETURN</span><h2>“把你的知识带回古龙”处理记录</h2><p>从上传、排队、分析到完成，全流程状态与反馈都在这里。</p></div><button className="button primary" onClick={() => navigate("/upload")}><UploadSimple size={17} /> 上传新知识</button></header>{data?.brainUploads?.length ? <div className="account-brain-list">{data.brainUploads.map((item) => <BrainCard item={item} key={item.id} />)}</div> : <EmptyPanel icon={Brain} title="等待你的第一份知识" text="将第二大脑存储目录压缩为 ZIP，上传后我们会持续更新处理状态。" />}</section>}

      {active === "feedback" && <section className="account-module account-feedback-module"><header><div><span>MY FEEDBACK</span><h2>我的反馈</h2><p>查看你提交的问题、处理进度、团队回复以及图片和视频结果。</p></div><button className="button primary" onClick={() => navigate("/feedback")}><ChatCircleText size={18} />提交新反馈</button></header>{data?.feedback?.length ? <div className="account-feedback-list">{data.feedback.map((item) => <FeedbackCard item={item} key={item.id} />)}</div> : <EmptyPanel icon={ChatCircleText} title="还没有反馈记录" text="提交问题或建议后，处理状态和结果会在这里持续更新。" action={<button className="button small secondary" onClick={() => navigate("/feedback")}>去提交反馈</button>} />}</section>}

      {active === "worker" && <WorkerManagementPanel user={user} navigate={navigate} />}

      {active === "earnings" && <EarningsPanel summary={earnings} loading={earningsLoading} />}

      {active === "billing" && <section className="account-module">
        <header><div><span>MEMBERSHIP & WALLET</span><h2>会员、余额与订单</h2><p>线上支付即将开通，微信支付将优先上线；当前会员订阅可使用线下支付并等待管理员审核。</p></div></header>
        <div className="account-billing-grid"><article className={isMember || isAdmin ? "member active" : "member"}><ShieldCheck size={27} weight="duotone" /><span>当前身份 · {editionName}</span><h3>{identityLabel}</h3><p>{isAdmin ? "管理员拥有古龙官网全部后台权限，会员订阅状态不会覆盖管理员身份。" : isShortVideoMember ? `MiniMaxH3共享节点无限生成，有效至 ${new Date(subscription.currentPeriodEnd).toLocaleString("zh-CN")}；套餐额度用完后不再扣费或分佣。` : isMember ? `会员权益有效至 ${new Date(subscription.currentPeriodEnd).toLocaleString("zh-CN")}` : "升级后解锁第二大脑、完整工作流和本地模型能力。订阅实付金额还会额外赠送 10% 创作余额。"}</p><button className="button primary full" onClick={() => isAdmin ? navigate("/admin") : navigate("/pricing")}>{isAdmin ? "进入管理员后台" : isMember ? "查看会员方案" : "立即订阅会员"}</button>{!isAdmin && isMember && subscription.autoRenew && !subscription.cancelAtPeriodEnd && <button className="text-button" onClick={cancelSubscription}>关闭到期自动续订</button>}</article><article className="wallet"><Wallet size={27} weight="duotone" /><span>可用余额</span><h3>{formatMoney(data?.balanceFen || 0)}</h3><p>{isShortVideoMember ? `短视频包月剩余额度 ${formatMoney(data?.shortVideoPackage?.packageBalanceFen || 0)}；到期自动清除未使用套餐额度。` : "单次充值满 500 元额外赠送 10% 余额；管理员确认到账后同步到网页端与桌面端。"}</p><button className="button secondary full" onClick={() => { setRecharge({ mode: "cashier" }); setMessage(""); }}><CreditCard size={17} /> 输入金额，线下充值</button></article></div>
        <div className="account-order-list"><h3><Receipt size={20} /> 最近订单</h3>{data?.orders?.length ? data.orders.map((order) => <article className={order.status === "rejected" ? "rejected" : ""} key={`${order.provider}-${order.id}`}><div className="account-order-main"><div><strong>{order.kind === "recharge" ? "账户充值" : subscriptionOrderName(order)}<small>{order.orderNo}</small></strong></div><span>{order.provider === "wechat" ? "微信" : order.provider === "alipay" ? "支付宝" : "线下支付"}</span><strong>{formatMoney(order.amountFen)}</strong><em>{order.provider === "offline" && order.status === "pending" ? "待审核" : statusText[order.status] || order.status}</em><time>{new Date(order.createdAt).toLocaleDateString("zh-CN")}</time></div>{order.status === "rejected" && <div className="account-order-rejection"><WarningCircle size={22} weight="fill" /><div><strong>审核未通过</strong><p>{order.reviewReason || "管理员暂未填写原因，请联系客服确认。"}</p></div><button className="button small primary" onClick={() => setResubmission({ order, note: "" })}>调整后重新申请</button></div>}{order.status === "pending" && order.resubmissionNote && <div className="account-order-resubmitted"><CheckCircle size={18} /> 已重新提交：{order.resubmissionNote}</div>}</article>) : <EmptyPanel icon={Receipt} title="还没有订单" text="订阅或充值完成后，交易记录会显示在这里。" />}</div>
      </section>}

      {active === "security" && <AccountSecurityPanel refreshKey={securityRefresh} />}

      {active === "profile" && <section className="account-module"><header><div><span>PROFILE</span><h2>个人基本信息</h2><p>昵称会显示在网站右上角；头像保存到腾讯云 COS，并可同步到古龙桌面端。</p></div></header><form className="account-form" onSubmit={saveProfile}><label className="account-avatar-uploader"><div className="account-avatar-preview">{avatar ? <img src={avatar} alt="个人头像预览" /> : (profile.displayName || profile.username || "古").slice(0, 1).toUpperCase()}<span><Camera size={20} /></span></div><strong>{busy === "avatar" ? "正在上传" : "更换头像"}</strong><small>JPG / PNG / WebP / GIF，最大 10MB</small><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={busy === "avatar"} onChange={uploadAvatar} /></label><div className="account-form-fields"><label><span>昵称</span><input required maxLength={64} value={profile.displayName} onChange={(event) => setProfile({ ...profile, displayName: event.target.value })} placeholder="你希望大家如何称呼你" /></label><label><span>用户名</span><input minLength={3} maxLength={32} value={profile.username} onChange={(event) => setProfile({ ...profile, username: event.target.value })} placeholder="用于账户识别" /></label><label><span>邮箱</span><input value={data?.profile.email || ""} disabled /><small>邮箱由 Chandler 账号中心维护，官网不会绕过统一身份修改。</small></label><label><span>微信号</span><input minLength={5} maxLength={64} value={profile.wechatId} onChange={(event) => setProfile({ ...profile, wechatId: event.target.value })} placeholder="发单或接单前必须填写" /><small>默认保密；任务另一方需支付 2 元并审核通过后才能查看。</small></label><label><span>个人简介</span><textarea maxLength={240} value={profile.bio} onChange={(event) => setProfile({ ...profile, bio: event.target.value })} placeholder="简单介绍你的工作与希望古龙帮助你的方向" /></label><button className="button primary" disabled={busy === "profile"}><FloppyDisk size={17} /> {busy === "profile" ? "正在保存" : "保存个人资料"}</button></div></form></section>}

    </section>
    {recharge && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && setRecharge(null)}><section className="payment-modal offline-payment-modal" role="dialog" aria-modal="true" aria-labelledby="offline-recharge-title"><button className="modal-close" type="button" disabled={Boolean(busy)} onClick={() => setRecharge(null)}><X size={19} /></button><div className="payment-logo"><Wallet size={30} weight="duotone" /></div><span className="payment-eyebrow">OFFLINE WALLET RECHARGE</span><h2 id="offline-recharge-title">{recharge.mode === "cashier" ? "输入金额，线下充值" : "已提交，等待管理员审核"}</h2>{recharge.mode === "cashier" ? <form onSubmit={submitOfflineRecharge}><p>填写充值金额后扫描企业收款码付款，再点击“我已支付”。满 500 元额外赠送 10%，管理员确认到账后一次入账。</p><label><span>充值金额（元）</span><input type="number" min="1" max="50000" step="0.01" required autoFocus value={rechargeAmount} onChange={(event) => setRechargeAmount(event.target.value)} /></label><div className={`recharge-bonus-preview ${rechargeBonusFen ? "active" : ""}`}><Coins size={21} weight="duotone" /><span><strong>{rechargeBonusFen ? `额外赠送 ${formatMoney(rechargeBonusFen)}` : "满 500 元赠送 10%"}</strong><small>{rechargeBonusFen ? `预计到账 ${formatMoney(rechargeFen + rechargeBonusFen)}` : "当前金额按实付金额到账"}</small></span></div><img className="payment-qr enterprise-qr" src="/assets/enterprise-payment-qr.jpg" alt="古龙企业微信收款码" /><div className="offline-payment-summary"><span>账户余额充值</span><strong>{formatMoney(rechargeFen)}</strong></div><div className="payment-dialog-actions"><button type="button" className="button secondary" disabled={Boolean(busy)} onClick={() => setRecharge(null)}>稍后充值</button><button className="button primary" disabled={Boolean(busy)}>{busy ? "正在提交" : "我已支付"}</button></div></form> : <><p>订单 <strong>{recharge.orderNo}</strong> 已进入线下审核队列。管理员确认到账后，充值余额会自动入账。</p><div className="form-success">待审核 · 实付 {formatMoney(recharge.amountFen)}{recharge.bonusFen > 0 ? ` · 赠送 ${formatMoney(recharge.bonusFen)}` : ""}</div><p className="offline-payment-urgent">请尽快添加客服微信并发送支付截图，以加速审核进度。</p><img className="payment-qr service-qr" src="/assets/customer-service-wechat-20260823.jpg" alt="古龙客服微信二维码" /><button className="button primary full" type="button" onClick={() => setRecharge(null)}>我知道了</button></>}</section></div>}
    {resubmission && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && busy !== "resubmit" && setResubmission(null)}><form className="account-resubmit-modal" onSubmit={resubmitOffline}><button className="modal-close" type="button" disabled={busy === "resubmit"} onClick={() => setResubmission(null)}><X size={19} /></button><span>RESUBMIT OFFLINE PAYMENT</span><h2>调整后重新申请</h2><p>管理员拒绝原因：<strong>{resubmission.order.reviewReason}</strong></p><label><span>本次调整说明</span><textarea required minLength={2} maxLength={500} value={resubmission.note} onChange={(event) => setResubmission({ ...resubmission, note: event.target.value })} placeholder="例如：已补发付款截图，并核对了付款金额与订单号。" /></label><div className="account-resubmit-actions"><button className="button secondary" type="button" disabled={busy === "resubmit"} onClick={() => setResubmission(null)}>取消</button><button className="button primary" disabled={busy === "resubmit"}><PaperPlaneRight size={18} /> {busy === "resubmit" ? "正在提交" : "保存并重新申请"}</button></div></form></div>}
  </main>;
}
