// Pure scheduling rules for the six-store 02 operations loop.
//
// This file intentionally has no crate dependencies so its behavior can be
// checked with a small rustc harness before it is wired into the desktop app.

pub const TEN_MINUTES_MS: u64 = 600_000;
pub const DAY_MS: u64 = 86_400_000;
pub const BEIJING_OFFSET_MS: u64 = 8 * 3_600_000;
pub const MAX_LOGICAL_PARALLEL: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoreSpec {
  pub id: &'static str,
  pub brand: &'static str,
  pub entity: &'static str,
  pub channels: &'static [&'static str],
  pub browser_resource: &'static str,
  pub shared_login: Option<&'static str>,
}

pub const STORES: &[StoreSpec] = &[
  StoreSpec {
    id: "S1",
    brand: "苏杭汇",
    entity: "昆山首创奥特莱斯店",
    channels: &["抖音来客", "美团经营宝"],
    browser_resource: "browser-s1",
    shared_login: None,
  },
  StoreSpec {
    id: "S2",
    brand: "江南公社",
    entity: "奥特莱斯店",
    channels: &["抖音来客", "美团经营宝"],
    browser_resource: "browser-s2",
    shared_login: None,
  },
  StoreSpec {
    id: "S3",
    brand: "海屿季",
    entity: "昆山奥莱店",
    channels: &["抖音来客", "美团经营宝"],
    browser_resource: "browser-s3",
    shared_login: None,
  },
  StoreSpec {
    id: "S4",
    brand: "芝小官",
    entity: "太仓华发广场店",
    channels: &["抖音来客", "美团经营宝"],
    browser_resource: "browser-s4",
    shared_login: None,
  },
  StoreSpec {
    id: "S5",
    brand: "PARTYKING",
    entity: "工业园区星悦里",
    channels: &["抖音来客"],
    browser_resource: "browser-s5",
    shared_login: Some("partyking"),
  },
  StoreSpec {
    id: "S6",
    brand: "PARTYKING",
    entity: "昆山钜潮荟",
    channels: &["抖音来客"],
    browser_resource: "browser-s6",
    shared_login: Some("partyking"),
  },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchKind {
  Inspection,
  NegativeAlert,
  EvaluationPrep,
  EvaluationDraft,
  EvaluationReconcile,
  EveningPrep,
  EveningReport,
  DailyReconcile,
}

impl BatchKind {
  pub fn label(self) -> &'static str {
    match self {
      Self::Inspection => "十分钟巡检",
      Self::NegativeAlert => "负面提醒",
      Self::EvaluationPrep => "评价准备",
      Self::EvaluationDraft => "评价拟稿",
      Self::EvaluationReconcile => "评价对账",
      Self::EveningPrep => "晚报预汇总",
      Self::EveningReport => "晚报",
      Self::DailyReconcile => "完整日核对",
    }
  }

  pub fn main_chat(self) -> bool {
    matches!(
      self,
      Self::NegativeAlert | Self::EvaluationReconcile | Self::EveningPrep | Self::EveningReport | Self::DailyReconcile
    )
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreRuntime {
  pub store_id: String,
  pub active_task: Option<String>,
  pub active_window_ms: u64,
  pub last_planned_window_ms: u64,
}

impl StoreRuntime {
  pub fn new(store_id: &str) -> Self {
    Self {
      store_id: store_id.to_string(),
      active_task: None,
      active_window_ms: 0,
      last_planned_window_ms: 0,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanGate {
  Ready,
  StoreBusy,
  AlreadyPlanned,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskSpec {
  pub task_id: String,
  pub store_id: String,
  pub kind: BatchKind,
  pub window_start_ms: u64,
  pub slot: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreTaskPlan {
  pub store: &'static StoreSpec,
  pub task_id: String,
  pub gate: PlanGate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowPlan {
  pub kind: BatchKind,
  pub window_start_ms: u64,
  pub slot: String,
  pub items: Vec<StoreTaskPlan>,
  pub priority: Vec<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChannelReceipt {
  pub platform: String,
  pub live: String,
  pub ads: String,
  pub negative: String,
  pub entrance: String,
  pub platform_update: String,
  pub omission: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvaluationReceipt {
  pub platform: String,
  pub pending: String,
  pub drafted: String,
  pub displayed: String,
  pub manual: String,
  pub review: String,
  pub needs_check: String,
  pub failed: String,
  pub carry_next: String,
  pub blocker: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceiptSummary {
  pub task_id: String,
  pub store_id: String,
  pub complete_channels: usize,
  pub expected_channels: usize,
  pub has_negative: bool,
  pub captured_label: String,
  pub advice: String,
  pub channels: Vec<ChannelReceipt>,
  pub evaluations: Vec<EvaluationReceipt>,
}

fn days_from_civil(year: i64, month: i64, day: i64) -> Option<i64> {
  if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
    return None;
  }
  let y = year - i64::from(month <= 2);
  let era = if y >= 0 { y } else { y - 399 } / 400;
  let yoe = y - era * 400;
  let mp = month + if month > 2 { -3 } else { 9 };
  let doy = (153 * mp + 2) / 5 + day - 1;
  let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  Some(era * 146_097 + doe - 719_468)
}

fn civil_from_days(days0: i64) -> (i64, i64, i64) {
  let z = days0 + 719_468;
  let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
  let doe = z - era * 146_097;
  let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
  let y = yoe + era * 400;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let day = doy - (153 * mp + 2) / 5 + 1;
  let month = mp + if mp < 10 { 3 } else { -9 };
  (y + i64::from(month <= 2), month, day)
}

fn beijing_parts(ms: u64) -> (i64, i64, i64, i64, i64) {
  let shifted = ms.saturating_add(BEIJING_OFFSET_MS) as i64;
  let days = shifted.div_euclid(DAY_MS as i64);
  let within = shifted.rem_euclid(DAY_MS as i64);
  let (year, month, day) = civil_from_days(days);
  (
    year,
    month,
    day,
    within / 3_600_000,
    (within % 3_600_000) / 60_000,
  )
}

pub fn window_start(ms: u64) -> u64 {
  ms - ms % TEN_MINUTES_MS
}

pub fn slot_label(ms: u64) -> String {
  let (year, month, day, hour, minute) = beijing_parts(ms);
  format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}")
}

pub fn batch_at(ms: u64) -> BatchKind {
  let minute = ((ms.saturating_add(BEIJING_OFFSET_MS) % DAY_MS) / 60_000) as u32;
  match minute {
    570 => BatchKind::DailyReconcile,
    1280 => BatchKind::EvaluationPrep,
    1290 => BatchKind::EvaluationDraft,
    1310 => BatchKind::EvaluationReconcile,
    1370 => BatchKind::EveningPrep,
    1380 => BatchKind::EveningReport,
    _ => BatchKind::Inspection,
  }
}

pub fn task_spec(store: &StoreSpec, kind: BatchKind, ms: u64) -> TaskSpec {
  let start = window_start(ms);
  let slot = slot_label(start);
  TaskSpec {
    task_id: format!("OPS-{slot}-{}", store.id),
    store_id: store.id.to_string(),
    kind,
    window_start_ms: start,
    slot,
  }
}

pub fn plan_window(now: u64, states: &[StoreRuntime]) -> WindowPlan {
  plan_window_at(window_start(now), states)
}

// Plan for an explicit window start — used by both the live window and
// same-day catch-up of special slots missed while the process slept or
// started late. Gates are evaluated per store exactly as for live windows.
pub fn plan_window_at(start: u64, states: &[StoreRuntime]) -> WindowPlan {
  let kind = batch_at(start);
  let slot = slot_label(start);
  let mut priority = STORES.iter().copied().collect::<Vec<_>>();
  priority.sort_by_key(|store| {
    let runtime = states.iter().find(|s| s.store_id == store.id);
    (runtime.map(|s| s.last_planned_window_ms).unwrap_or(0), store.id)
  });
  let priority_ids = priority.iter().map(|store| store.id).collect::<Vec<_>>();
  let mut gates = std::collections::HashMap::new();
  for store in priority {
    let runtime = states.iter().find(|s| s.store_id == store.id);
    // Queue eligibility is deliberately separate from execution parallelism.
    // Every idle store receives its window item; the dispatcher then serializes
    // actual cloud/account/browser resources and reports any delay explicitly.
    let gate = if runtime.is_some_and(|s| s.active_task.is_some()) {
      PlanGate::StoreBusy
    } else if runtime.is_some_and(|s| s.last_planned_window_ms == start) {
      PlanGate::AlreadyPlanned
    } else {
      PlanGate::Ready
    };
    gates.insert(store.id, gate);
  }
  let mut items = Vec::new();
  for store in STORES {
    items.push(StoreTaskPlan {
      store,
      task_id: format!("OPS-{slot}-{}", store.id),
      gate: gates.get(store.id).copied().unwrap_or(PlanGate::StoreBusy),
    });
  }
  WindowPlan {
    kind,
    window_start_ms: start,
    slot,
    items,
    priority: priority_ids,
  }
}


// Beijing minutes of the day that carry non-Inspection batch kinds.
const SPECIAL_SLOT_MINUTES: [u32; 6] = [570, 1280, 1290, 1310, 1370, 1380];

// Same-day catch-up for special windows the process missed (asleep, closed,
// or started after the slot). A slot qualifies only while the clock is past
// its natural ten-minute window AND still inside the kind's queue TTL —
// later than that the work is stale by design and stays a registered gap.
// Task ids keep the original window stamp, so receipts and dedup stay bound
// to the slot they belong to; repeated ticks dedup on task id.
pub fn missed_special_windows(now: u64) -> Vec<u64> {
  let day = beijing_day_start(now);
  let current = window_start(now);
  let mut out = Vec::new();
  for minute in SPECIAL_SLOT_MINUTES {
    let start = day + minute as u64 * 60_000;
    if start >= current {
      continue;
    }
    if now < start + queue_ttl_ms(batch_at(start)) {
      out.push(start);
    }
  }
  out
}

pub fn replaces_queued(existing: BatchKind, next: BatchKind) -> bool {
  if existing == BatchKind::Inspection && next == BatchKind::Inspection {
    return true;
  }
  if next == BatchKind::Inspection {
    return false;
  }
  match existing {
    BatchKind::Inspection => true,
    BatchKind::EvaluationPrep => next == BatchKind::EvaluationDraft,
    BatchKind::EveningPrep => next == BatchKind::EveningReport,
    _ => false,
  }
}

pub fn queue_rank(kind: BatchKind, main: bool) -> u8 {
  if main {
    match kind {
      BatchKind::NegativeAlert => 1,
      BatchKind::EveningReport => 5,
      BatchKind::DailyReconcile => 15,
      BatchKind::EvaluationReconcile => 20,
      BatchKind::EveningPrep => 30,
      _ => 90,
    }
  } else {
    match kind {
      BatchKind::NegativeAlert | BatchKind::EvaluationDraft | BatchKind::EveningPrep | BatchKind::DailyReconcile => 10,
      BatchKind::EvaluationPrep | BatchKind::EvaluationReconcile | BatchKind::EveningReport => 20,
      BatchKind::Inspection => 80,
    }
  }
}

pub fn can_run_together(a: &StoreSpec, b: &StoreSpec, shared_desktop: bool) -> bool {
  if a.id == b.id || a.browser_resource == b.browser_resource || shared_desktop {
    return false;
  }
  match (a.shared_login, b.shared_login) {
    (Some(left), Some(right)) => left != right,
    _ => true,
  }
}

fn receipt_format() -> &'static str {
  "只回纯文本，不要代码块。首行严格为 02门店回执 V1；第二行 任务号：本任务号；第三行 检查时间：YYYY-MM-DDTHH:mm+08:00。其后每个已声明渠道各一行：渠道：平台｜直播=状态｜投放=状态｜负面=状态｜入口=状态｜平台更新=YYYY-MM-DDTHH:mm+08:00或未知｜缺因=原因。直播状态限未开播、待开播、直播中、中断、已结束、无法确认、不适用；投放状态限无异常、需优化、异常、无投放、无法确认、不适用；负面状态限无新增、新增差评、好评含负面、无法确认；入口状态限可读、未更新、登录失效、需扫码、受阻、不适用。缺因只能留空或填分店待核、多店待核、原生弹窗、升级遮挡、登录失效、需要授权、费用提示、日期待核、口径不符、指标缺失、报表不可达、平台未更新、直播不可见、评价不可见、投放不可见、错店停止、站点验证之一。评价准备、拟稿或对账任务每个渠道还必须各加一行：评价：平台｜待回复=数或未知｜拟稿=数或未知｜已展示=数或未知｜人工已回=数或未知｜审核中=数或未知｜待核=数或未知｜失败=数或未知｜转次日=数或未知｜阻塞=原因；计数只填非负整数、未知或不适用，未知不填零；阻塞只能留空、上述缺因或模板未加载、平台审核、结果不明、已有回复之一。草稿全文只放在其后草稿区，不进入计数行。最后可写 建议：一行和 证据：一行。缺项留原因，不填零，不编造，不写顾客原文、手机号、链接或凭据。"
}

// Reassert the store even when an existing side chat has lost its initial context.
fn store_boundary(store: &StoreSpec) -> String {
  let branch = if store.shared_login.is_some() { "共享登录须串行选定本分店，禁止使用总部汇总。" } else { "" };
  format!(
    "门店：{} {}（{}）。仅用本店登记环境，禁用默认配置。{}进入及切页后核对店名和单店范围，错店停止，多店未分清记多店待核，不引用他店数据。",
    store.id, store.brand, store.entity, branch
  )
}

pub fn store_topic_id(id: &str) -> String {
  format!("topic-ops-{}", id.to_ascii_lowercase())
}

// Queue creation and dispatch must use the same id even for standby recovery.
pub fn scoped_task_id(store: &StoreSpec, task: &TaskSpec, platform: &str, probe: bool) -> Option<String> {
  if store.id != task.store_id {
    return None;
  }
  if platform.is_empty() {
    return (!probe).then(|| task.task_id.clone());
  }
  if !store.channels.contains(&platform) {
    return None;
  }
  let base = platform_task_id(&task.task_id, platform);
  if !probe {
    return Some(base);
  }
  if !matches!(task.kind, BatchKind::Inspection | BatchKind::EvaluationPrep) {
    return None;
  }
  Some(format!("{base}-探测-{}-{}", capability_for_kind(task.kind), task.slot))
}

fn bootstrap_prompt_text(store: &StoreSpec, task: &TaskSpec, scope: &str, extra: &str) -> String {
  format!(
    "02门店旁聊接入 V1\n本旁聊固定负责{}。长期事实：使用本店既有独立浏览器和已登录授权环境，不换绑、不串店、不复制他店链接；只经既有书签、历史记录或站内菜单进入官方后台，不猜地址。选中实体与登记全名不符即错店停止，该入口记分店待核，不跳到其他店补读；PARTYKING 两实体不得合计。只读核对直播、投放、评价和入口可用性，禁读财务和客户明细，不回复顾客、不发布、不写表、不改预算、启停、出价或素材，不新建定时任务。遇 Open xdg-open 或外部应用请求只取消，不勾始终允许；纯免费升级介绍可按已授权流程处理；遇扫码、授权、付费、绑定或站点验证即停该入口并记缺项。后续任务仍须核对门店身份；同一任务未完成就继续原任务，不重新开始。{}\n\n当前任务：{}\n任务号：{}\n时间窗：{}\n类型：{}\n范围：{}\n{}{}",
    format!("{} {}（{}），渠道：{}", store.id, store.brand, store.entity, scope),
    if store.id == "S1" || store.id == "S2" || store.id == "S3" || store.id == "S4" {
      "美团只看经营宝/经营参谋，不看财务。"
    } else {
      "本实体只查抖音来客；切店前后都必须重新核实体店名。"
    },
    task.task_id,
    task.task_id,
    task.slot,
    task.kind.label(),
    scope,
    format!("{}{}\n", extra, store_boundary(store)),
    receipt_format(),
  )
}

pub fn store_bootstrap_prompt(store: &StoreSpec, task: &TaskSpec) -> String {
  bootstrap_prompt_text(store, task, &store.channels.join("、"), "")
}

// First-contact bootstrap for a single-platform task: identical fixed facts,
// but the declared scope is exactly one channel so the side chat never
// widens into sibling platforms.
pub fn store_platform_bootstrap_prompt(store: &StoreSpec, task: &TaskSpec, platform: &str) -> String {
  bootstrap_prompt_text(
    store,
    task,
    platform,
    &format!("本任务只声明渠道：{}；只查该平台，不查本店其他渠道。\n", platform),
  )
}

pub fn store_task_prompt(store: &StoreSpec, task: &TaskSpec) -> String {
  let work = match task.kind {
    BatchKind::EvaluationPrep => "核待回复评价数、平台已有模板可见性和已有人处理项，仅登记，不提前发送。",
    BatchKind::EvaluationDraft => "只固定北京时间当天 21:30 前已获取且仍待回复的合格评价，含前批未处理项；21:30 及之后进次日批次。逐条去重，发前状态只能登记；本轮只拟内部回复草稿，绝不发送给顾客。模板未加载或结果不明先核实。",
    BatchKind::EvaluationReconcile => "核对本轮评价拟稿数量、阻塞和严重负面，只交内部对账事实。",
    BatchKind::EveningPrep => "交关键指标最后一轮完整快照；直播未结束标进行中，迟到或缺失如实写。",
    BatchKind::EveningReport => "照常巡检并交可用于 23:00 晚报的有效状态；已到事实不得改写。",
    BatchKind::DailyReconcile => "复核最近完整业务日十渠道口径，缺项按字段补查，不把 23:00 当全天结算。",
    BatchKind::Inspection => "核开停播、投放状态和优化需要、差评及好评中的负面、入口可用性。投放建议只基于同口径已更新数据；样本不足或平台未更新写需观察，不下因果结论。",
    BatchKind::NegativeAlert => "负面提醒只由主聊处理；门店旁聊不另执行。",
  };
  format!(
    "02门店任务 V1\n任务号：{}\n时间窗：{}\n类型：{}\n范围：{}\n{}\n{}只读、内部使用；不回复顾客，不调整投放，不读财务或客户明细。复用本旁聊已核事实，平台未更新就标未更新。\n{}",
    task.task_id,
    task.slot,
    task.kind.label(),
    store.channels.join("、"),
    store_boundary(store),
    work,
    "按本旁聊已确认的 02门店回执 V1 格式回复；不得增加表头、链接、代码块、顾客信息或财务内容。",
  )
}

// Read-only recovery probe dispatched to 02 while the standby holds a
// channel's authority. It exists solely to prove 02 can still read this
// store+platform — it executes nothing, writes nothing and its receipt feeds
// only takeover evidence, never ops coverage or facts. The receipt format is
// the same 02门店回执 V1 so scan validation stays identical.
pub fn store_recovery_probe_prompt(store: &StoreSpec, task: &TaskSpec, platform: &str, capability: &str) -> String {
  let eval_ask = if capability == "evaluation" {
    format!("本探测属评价能力核验：除渠道行外，还必须按格式各加一行 评价：{platform}｜待回复=…｜阻塞=…（只读登记，不拟稿、不发送）。")
  } else {
    String::new()
  };
  let row_scope = if capability == "evaluation" {
    "回执渠道行与评价行都只含".to_string()
  } else {
    "回执渠道行只含".to_string()
  };
  format!(
    "02门店恢复探测 V1\n任务号：{}\n时间窗：{}\n类型：{}\n范围：{}\n{}\n本任务只声明渠道：{}；只查该平台，不查本店其他渠道。\n这是接管恢复核验：备用端当前持有本渠道执行权，本探测仅做只读核对——核实体店名、入口可用性、直播/投放/负面当前状态是否可读，不回复顾客、不发布、不写表、不改预算、启停、出价或素材，不读财务或客户明细。\n{}\n{}{}这一行；按本旁聊已确认的 02门店回执 V1 格式回复；不得增加表头、链接、代码块、顾客信息或财务内容。",
    task.task_id,
    task.slot,
    task.kind.label(),
    platform,
    store_boundary(store),
    platform,
    eval_ask,
    row_scope,
    platform,
  )
}

// Per-platform task id keeps the base window id traceable: OPS-<slot>-S1
// becomes OPS-<slot>-S1-抖音来客. The receipt echoes it verbatim, so late
// replies stay bound to the exact platform task they answer.
pub fn platform_task_id(base_task_id: &str, platform: &str) -> String {
  format!("{base_task_id}-{platform}")
}

// Single-channel variant of store_task_prompt: the task declares exactly one
// platform, so the receipt must contain exactly that channel's rows.
pub fn store_platform_task_prompt(store: &StoreSpec, task: &TaskSpec, platform: &str) -> String {
  let work = match task.kind {
    BatchKind::EvaluationPrep => "核待回复评价数、平台已有模板可见性和已有人处理项，仅登记，不提前发送。",
    BatchKind::EvaluationDraft => "只固定北京时间当天 21:30 前已获取且仍待回复的合格评价，含前批未处理项；21:30 及之后进次日批次。逐条去重，发前状态只能登记；本轮只拟内部回复草稿，绝不发送给顾客。模板未加载或结果不明先核实。",
    BatchKind::EvaluationReconcile => "核对本轮评价拟稿数量、阻塞和严重负面，只交内部对账事实。",
    BatchKind::EveningPrep => "交关键指标最后一轮完整快照；直播未结束标进行中，迟到或缺失如实写。",
    BatchKind::EveningReport => "照常巡检并交可用于 23:00 晚报的有效状态；已到事实不得改写。",
    BatchKind::DailyReconcile => "复核最近完整业务日十渠道口径，缺项按字段补查，不把 23:00 当全天结算。",
    BatchKind::Inspection => "核开停播、投放状态和优化需要、差评及好评中的负面、入口可用性。投放建议只基于同口径已更新数据；样本不足或平台未更新写需观察，不下因果结论。",
    BatchKind::NegativeAlert => "负面提醒只由主聊处理；门店旁聊不另执行。",
  };
  format!(
    "02门店任务 V1
任务号：{}
时间窗：{}
类型：{}
范围：{}
{}
本任务只声明渠道：{}；只查该平台，不查本店其他渠道。{}只读、内部使用；不回复顾客，不调整投放，不读财务或客户明细。复用本旁聊已核事实，平台未更新就标未更新。
回执渠道行与评价行都只含{}这一行；按本旁聊已确认的 02门店回执 V1 格式回复；不得增加表头、链接、代码块、顾客信息或财务内容。",
    task.task_id,
    task.slot,
    task.kind.label(),
    platform,
    store_boundary(store),
    platform,
    work,
    platform,
  )
}

// Validate a receipt for a single-platform task: the envelope rules are
// identical, but exactly one 渠道 row (and one 评价 row for evaluation kinds)
// for the declared platform is required — other channels must be absent.
pub fn validate_platform_receipt(
  task: &TaskSpec,
  platform: &str,
  reply: &str,
  now: u64,
) -> Result<ReceiptSummary, String> {
  let store = STORES
    .iter()
    .find(|s| s.id == task.store_id)
    .ok_or_else(|| "任务门店不在六实体范围".to_string())?;
  if !store.channels.contains(&platform) {
    return Err("平台不在本店渠道范围".into());
  }
  let (captured_label, captured_ms, lines) = receipt_preamble(task, reply, now)?;
  let rest: Vec<&str> = lines.collect();
  let prefix = format!("渠道：{platform}｜");
  let matches: Vec<&&str> = rest.iter().filter(|line| line.starts_with(&prefix)).collect();
  if matches.len() != 1 {
    return Err(format!("02 门店回执渠道 {platform} 行数不符"));
  }
  let receipt = channel_receipt_row(platform, matches[0], captured_ms, now)?;
  let complete = usize::from(matches!(receipt.entrance.as_str(), "可读" | "未更新"));
  let negative = matches!(receipt.negative.as_str(), "新增差评" | "好评含负面");
  for other in store.channels.iter().filter(|c| **c != platform) {
    let other_prefix = format!("渠道：{other}｜");
    if rest.iter().any(|line| line.starts_with(&other_prefix)) {
      return Err(format!("02 门店回执混入非本任务渠道 {other}"));
    }
  }
  let evaluation_kind = matches!(
    task.kind,
    BatchKind::EvaluationPrep | BatchKind::EvaluationDraft | BatchKind::EvaluationReconcile
  );
  let mut evaluation_rows = Vec::new();
  let eval_prefix = format!("评价：{platform}｜");
  let eval_matches: Vec<&&str> = rest.iter().filter(|line| line.starts_with(&eval_prefix)).collect();
  if eval_matches.len() > 1 {
    return Err(format!("02 门店回执渠道 {platform} 评价行重复"));
  }
  if evaluation_kind && eval_matches.is_empty() {
    return Err(format!("02 门店回执缺少渠道 {platform} 评价计数"));
  }
  if let Some(row) = eval_matches.first() {
    let fields = channel_fields(row)
      .ok_or_else(|| format!("02 门店回执渠道 {platform} 评价字段不完整"))?;
    for key in ["待回复", "拟稿", "已展示", "人工已回", "审核中", "待核", "失败", "转次日", "阻塞"] {
      if !fields.contains_key(key) {
        return Err(format!("02 门店回执渠道 {platform} 评价缺少{key}"));
      }
    }
    for key in ["待回复", "拟稿", "已展示", "人工已回", "审核中", "待核", "失败", "转次日"] {
      if !valid_eval_count(fields[key].as_str()) {
        return Err(format!("02 门店回执渠道 {platform} 评价{key}计数不符"));
      }
    }
    if !valid_eval_blocker(fields["阻塞"].as_str()) {
      return Err(format!("02 门店回执渠道 {platform} 评价阻塞原因不符"));
    }
    evaluation_rows.push(EvaluationReceipt {
      platform: platform.to_string(),
      pending: fields["待回复"].clone(),
      drafted: fields["拟稿"].clone(),
      displayed: fields["已展示"].clone(),
      manual: fields["人工已回"].clone(),
      review: fields["审核中"].clone(),
      needs_check: fields["待核"].clone(),
      failed: fields["失败"].clone(),
      carry_next: fields["转次日"].clone(),
      blocker: fields["阻塞"].clone(),
    });
  }
  let advice = rest
    .iter()
    .filter_map(|line| line.strip_prefix("建议："))
    .collect::<Vec<_>>()
    .join("；")
    .chars()
    .take(400)
    .collect();
  Ok(ReceiptSummary {
    task_id: task.task_id.clone(),
    store_id: task.store_id.clone(),
    complete_channels: complete,
    expected_channels: 1,
    has_negative: negative,
    captured_label,
    advice,
    channels: vec![receipt],
    evaluations: evaluation_rows,
  })
}

fn parse_bj_minute(stamp: &str) -> Option<u64> {
  if stamp.len() != 22 || !stamp.ends_with("+08:00") {
    return None;
  }
  let bytes = stamp.as_bytes();
  if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' {
    return None;
  }
  if ![0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15]
    .iter()
    .all(|i| bytes[*i as usize].is_ascii_digit())
  {
    return None;
  }
  let year = stamp[0..4].parse().ok()?;
  let month = stamp[5..7].parse().ok()?;
  let day = stamp[8..10].parse().ok()?;
  let hour: i64 = stamp[11..13].parse().ok()?;
  let minute: i64 = stamp[14..16].parse().ok()?;
  if hour >= 24 || minute >= 60 {
    return None;
  }
  let days = days_from_civil(year, month, day)? as u64;
  Some(
    days
      .saturating_mul(DAY_MS)
      .saturating_add((hour as u64) * 3_600_000 + (minute as u64) * 60_000)
      .saturating_sub(BEIJING_OFFSET_MS),
  )
}

fn channel_fields(line: &str) -> Option<std::collections::HashMap<String, String>> {
  let mut out = std::collections::HashMap::new();
  for part in line.split('｜').skip(1) {
    let (key, value) = part.split_once('=')?;
    out.insert(key.trim().to_string(), value.trim().to_string());
  }
  Some(out)
}

fn one_of(value: &str, allowed: &[&str]) -> bool {
  allowed.contains(&value)
}


fn has_sensitive_receipt_text(value: &str) -> bool {
  let lower = value.to_lowercase();
  if lower.contains('@')
    || lower.contains("http://")
    || lower.contains("https://")
    || lower.contains("cookie")
    || lower.contains("token")
    || lower.contains("secret")
    || lower.contains("password")
    || lower.contains("bearer")
    || lower.contains("api key")
    || lower.contains("api-key")
    || lower.contains("sk-")
    || value.contains("密钥")
    || value.contains("密码")
    || value.contains("验证码")
  {
    return true;
  }
  let mut digits = 0usize;
  value.chars().any(|ch| {
    if ch.is_ascii_digit() {
      digits += 1;
    } else {
      digits = 0;
    }
    digits >= 11
  })
}


fn valid_omission(value: &str) -> bool {
  value.is_empty()
    || matches!(
      value,
      "分店待核"
        | "多店待核"
        | "原生弹窗"
        | "升级遮挡"
        | "登录失效"
        | "需要授权"
        | "费用提示"
        | "日期待核"
        | "口径不符"
        | "指标缺失"
        | "报表不可达"
        | "平台未更新"
        | "直播不可见"
        | "评价不可见"
        | "投放不可见"
        | "错店停止"
        | "站点验证"
    )
}


fn valid_eval_count(value: &str) -> bool {
  value == "未知"
    || value == "不适用"
    || (!value.is_empty() && value.len() <= 5 && value.chars().all(|ch| ch.is_ascii_digit()))
}

fn valid_eval_blocker(value: &str) -> bool {
  value.is_empty()
    || valid_omission(value)
    || matches!(value, "模板未加载" | "平台审核" | "结果不明" | "已有回复")
}

// Shared receipt preamble: sensitive-text scan, fixed header, bound task id
// and an in-window capture timestamp. Returns the remaining lines so callers
// can keep parsing without re-checking the envelope.
fn receipt_preamble<'a>(
  task: &TaskSpec,
  reply: &'a str,
  now: u64,
) -> Result<(String, u64, std::str::Lines<'a>), String> {
  let text = reply.trim();
  if has_sensitive_receipt_text(text) {
    return Err("02 门店回执含链接、凭据或长数字标识，未入账".into());
  }
  let mut lines = text.lines();
  if lines.next() != Some("02门店回执 V1") {
    return Err("02 门店回执首行不符".into());
  }
  if lines.next() != Some(format!("任务号：{}", task.task_id).as_str()) {
    return Err("02 门店回执任务号不符或不在第二行".into());
  }
  let captured = lines
    .next()
    .and_then(|line| line.strip_prefix("检查时间："))
    .ok_or_else(|| "02 门店回执缺少第三行检查时间".to_string())?;
  let captured_ms = parse_bj_minute(captured.trim())
    .ok_or_else(|| "02 门店回执检查时间格式不符".to_string())?;
  if captured_ms < task.window_start_ms || captured_ms > now {
    return Err("02 门店回执检查时间不在本轮有效范围".into());
  }
  Ok((captured.trim().to_string(), captured_ms, lines))
}

// One 渠道 row under the same rules the full validator enforces. Used both by
// validate_store_receipt and by the lenient per-channel evidence extractor.
fn channel_receipt_row(
  channel: &str,
  row: &str,
  captured_ms: u64,
  now: u64,
) -> Result<ChannelReceipt, String> {
  let fields = channel_fields(row)
    .ok_or_else(|| format!("02 门店回执渠道 {channel} 字段不完整"))?;
  for key in ["直播", "投放", "负面", "入口", "平台更新", "缺因"] {
    if !fields.contains_key(key) {
      return Err(format!("02 门店回执渠道 {channel} 缺少{key}"));
    }
  }
  if !one_of(fields["直播"].as_str(), &["未开播", "待开播", "直播中", "中断", "已结束", "无法确认", "不适用"])
    || !one_of(fields["投放"].as_str(), &["无异常", "需优化", "异常", "无投放", "无法确认", "不适用"])
    || !one_of(fields["负面"].as_str(), &["无新增", "新增差评", "好评含负面", "无法确认"])
    || !one_of(fields["入口"].as_str(), &["可读", "未更新", "登录失效", "需扫码", "受阻", "不适用"])
  {
    return Err(format!("02 门店回执渠道 {channel} 状态值不符"));
  }
  if !valid_omission(fields["缺因"].as_str()) {
    return Err(format!("02 门店回执渠道 {channel} 缺因不在受限枚举"));
  }
  let platform_update = fields["平台更新"].as_str();
  if platform_update != "未知" {
    let updated_ms = parse_bj_minute(platform_update)
      .ok_or_else(|| format!("02 门店回执渠道 {channel} 平台更新格式不符"))?;
    if updated_ms > captured_ms.saturating_add(60_000) || updated_ms > now.saturating_add(60_000) {
      return Err(format!("02 门店回执渠道 {channel} 平台更新时间超出本轮"));
    }
  }
  Ok(ChannelReceipt {
    platform: channel.to_string(),
    live: fields["直播"].clone(),
    ads: fields["投放"].clone(),
    negative: fields["负面"].clone(),
    entrance: fields["入口"].clone(),
    platform_update: fields["平台更新"].clone(),
    omission: fields["缺因"].clone(),
  })
}

// Lenient per-channel verification for executor evidence: the envelope must be
// valid and each returned platform must have exactly one fully valid 渠道 row.
// Missing or malformed channels simply do not appear — they never renew a
// lease. This never accepts the receipt as a whole; validate_store_receipt
// still decides task status.
pub fn verified_receipt_platforms(task: &TaskSpec, reply: &str, now: u64) -> Vec<String> {
  verified_platforms_impl(task, reply, now, false)
}

// Evidence-grade variant for takeover authority: identical row validation
// plus a NATIVE business date — the channel row's 平台更新 must carry the
// platform's own timestamp, never "未知", must be RECENT relative to the
// receipt's own 检查时间 (platform dashboards refresh at least daily; an
// older stamp means cached or stale data, not a live read), and the row
// must report no omission — a channel that declares 报表不可达/日期待核/
// 登录失效/分页未完类缺因 is business data at best, never handback proof.
// Recovery evidence must prove 02 reached real platform data; simulated
// heartbeats, title-only replies, unknown-date rows and gapped rows all
// fail here by construction.
pub const EVIDENCE_PLATFORM_UPDATE_MAX_AGE_MS: u64 = 48 * 3_600_000;
pub fn evidence_receipt_platforms(task: &TaskSpec, reply: &str, now: u64) -> Vec<String> {
  verified_platforms_impl(task, reply, now, true)
}

fn verified_platforms_impl(task: &TaskSpec, reply: &str, now: u64, require_native_date: bool) -> Vec<String> {
  let Some(store) = STORES.iter().find(|s| s.id == task.store_id) else {
    return Vec::new();
  };
  let Ok((_label, captured_ms, lines)) = receipt_preamble(task, reply, now) else {
    return Vec::new();
  };
  let rest: Vec<&str> = lines.collect();
  let mut verified = Vec::new();
  for channel in store.channels {
    let prefix = format!("渠道：{channel}｜");
    let matches: Vec<&&str> = rest.iter().filter(|line| line.starts_with(&prefix)).collect();
    if matches.len() == 1
      && channel_receipt_row(channel, matches[0], captured_ms, now)
        .map(|receipt| {
          if !require_native_date {
            return true;
          }
          if receipt.platform_update == "未知" || !receipt.omission.is_empty() {
            return false;
          }
          parse_bj_minute(&receipt.platform_update)
            .is_some_and(|updated| updated + EVIDENCE_PLATFORM_UPDATE_MAX_AGE_MS >= captured_ms)
        })
        .unwrap_or(false)
    {
      verified.push(channel.to_string());
    }
  }
  verified
}

// Per-platform dispatch generations, persisted on the task as "platform=gen"
// pairs so a late receipt only renews the platform keys it was dispatched
// under.
pub fn format_channel_generations(pairs: &[(String, u64)]) -> String {
  pairs
    .iter()
    .map(|(platform, generation)| format!("{platform}={generation}"))
    .collect::<Vec<_>>()
    .join(",")
}

pub fn parse_channel_generations(text: &str) -> Vec<(String, u64)> {
  text
    .split(',')
    .filter_map(|pair| {
      let (platform, generation) = pair.split_once('=')?;
      generation.parse::<u64>().ok().map(|gen| (platform.to_string(), gen))
    })
    .collect()
}

// Latest verified-receipt timestamp for one platform under one generation.
// Entries are (platform, validated_at_ms, dispatched_generation).
pub fn channel_evidence_ms(entries: &[(String, u64, u64)], platform: &str, generation: u64) -> u64 {
  entries
    .iter()
    .filter(|(entry_platform, _, entry_generation)| {
      entry_platform == platform && *entry_generation == generation
    })
    .map(|(_, validated_ms, _)| *validated_ms)
    .max()
    .unwrap_or(0)
}

pub fn validate_store_receipt(
  task: &TaskSpec,
  reply: &str,
  now: u64,
) -> Result<ReceiptSummary, String> {
  let store = STORES
    .iter()
    .find(|s| s.id == task.store_id)
    .ok_or_else(|| "任务门店不在六实体范围".to_string())?;
  let (_captured_label, captured_ms, mut lines) = receipt_preamble(task, reply, now)?;
  let mut complete = 0usize;
  let mut negative = false;
  let mut channel_rows = Vec::new();
  for channel in store.channels {
    let prefix = format!("渠道：{channel}｜");
    let matches = lines.clone().filter(|line| line.starts_with(&prefix)).collect::<Vec<_>>();
    if matches.len() > 1 {
      return Err(format!("02 门店回执渠道 {channel} 重复"));
    }
    let row = matches
      .first()
      .copied()
      .ok_or_else(|| format!("02 门店回执缺少渠道 {channel}"))?;
    let receipt = channel_receipt_row(channel, row, captured_ms, now)?;
    if matches!(receipt.entrance.as_str(), "可读" | "未更新") {
      complete += 1;
    }
    if matches!(receipt.negative.as_str(), "新增差评" | "好评含负面") {
      negative = true;
    }
    channel_rows.push(receipt);
  }
  let evaluation_kind = matches!(
    task.kind,
    BatchKind::EvaluationPrep | BatchKind::EvaluationDraft | BatchKind::EvaluationReconcile
  );
  let mut evaluation_rows = Vec::new();
  for channel in store.channels {
    let prefix = format!("评价：{channel}｜");
    let matches = lines.clone().filter(|line| line.starts_with(&prefix)).collect::<Vec<_>>();
    if matches.len() > 1 {
      return Err(format!("02 门店回执渠道 {channel} 评价行重复"));
    }
    if matches.is_empty() {
      if evaluation_kind {
        return Err(format!("02 门店回执缺少渠道 {channel} 评价计数"));
      }
      continue;
    }
    let row = matches[0];
    let fields = channel_fields(row).ok_or_else(|| format!("02 门店回执渠道 {channel} 评价字段不完整"))?;
    for key in ["待回复", "拟稿", "已展示", "人工已回", "审核中", "待核", "失败", "转次日", "阻塞"] {
      if !fields.contains_key(key) {
        return Err(format!("02 门店回执渠道 {channel} 评价缺少{key}"));
      }
    }
    for key in ["待回复", "拟稿", "已展示", "人工已回", "审核中", "待核", "失败", "转次日"] {
      if !valid_eval_count(fields[key].as_str()) {
        return Err(format!("02 门店回执渠道 {channel} 评价{key}计数不符"));
      }
    }
    if !valid_eval_blocker(fields["阻塞"].as_str()) {
      return Err(format!("02 门店回执渠道 {channel} 评价阻塞原因不符"));
    }
    evaluation_rows.push(EvaluationReceipt {
      platform: channel.to_string(),
      pending: fields["待回复"].clone(),
      drafted: fields["拟稿"].clone(),
      displayed: fields["已展示"].clone(),
      manual: fields["人工已回"].clone(),
      review: fields["审核中"].clone(),
      needs_check: fields["待核"].clone(),
      failed: fields["失败"].clone(),
      carry_next: fields["转次日"].clone(),
      blocker: fields["阻塞"].clone(),
    });
  }
  let advice = lines
    .filter_map(|line| line.strip_prefix("建议："))
    .collect::<Vec<_>>()
    .join("；")
    .chars()
    .take(240)
    .collect();
  Ok(ReceiptSummary {
    task_id: task.task_id.clone(),
    store_id: task.store_id.clone(),
    complete_channels: complete,
    expected_channels: store.channels.len(),
    has_negative: negative,
    captured_label: _captured_label,
    advice,
    channels: channel_rows,
    evaluations: evaluation_rows,
  })
}

pub fn validate_main_receipt(kind: BatchKind, slot: &str, reply: &str) -> Result<(), String> {
  let text = reply.trim();
  if text.len() > 20_000 || has_sensitive_receipt_text(text) {
    return Err("02 主聊回执过长或含链接、凭据、长数字标识".into());
  }
  let mut lines = text.lines();
  if lines.next() != Some("02经营主聊回执 V1") {
    return Err("02 主聊回执首行不符".into());
  }
  if lines.next() != Some(format!("时间窗：{slot}").as_str()) {
    return Err("02 主聊回执时间窗不符".into());
  }
  if lines.next() != Some(format!("类型：{}", kind.label()).as_str()) {
    return Err("02 主聊回执类型不符".into());
  }
  for required in ["覆盖：", "开播与投放：", "负面事项：", "评价进度：", "待拍板：", "次日复查："] {
    if !lines.clone().any(|line| line.starts_with(required)) {
      return Err(format!("02 主聊回执缺少{required}"));
    }
  }
  Ok(())
}

pub fn coverage_digest(receipts: &[ReceiptSummary], _now: u64) -> String {
  let mut returned: Vec<&str> = Vec::new();
  let mut negative: Vec<&str> = Vec::new();
  for store in STORES {
    if let Some(row) = receipts.iter().find(|r| r.store_id == store.id) {
      returned.push(store.id);
      if row.has_negative {
        negative.push(store.id);
      }
    }
  }
  let missing = STORES
    .iter()
    .filter(|store| !returned.contains(&store.id))
    .map(|store| store.id)
    .collect::<Vec<_>>();
  let mut parts = vec![
    format!("已回 {}/6 店", returned.len()),
    format!("未回：{}", missing.join("、")),
  ];
  if !negative.is_empty() {
    parts.push(format!("负面线索：{}", negative.join("、")));
  } else {
    parts.push("负面线索：无已确认新增".to_string());
  }
  let partial = receipts
    .iter()
    .filter(|row| row.complete_channels < row.expected_channels)
    .map(|row| format!("{} {}/{}渠道", row.store_id, row.complete_channels, row.expected_channels))
    .collect::<Vec<_>>();
  if !partial.is_empty() {
    parts.push(format!("渠道缺项：{}", partial.join("、")));
  }
  let facts = receipts
    .iter()
    .flat_map(|row| row.channels.iter().map(move |ch| (row.store_id.as_str(), row.captured_label.as_str(), ch)))
    .map(|(store, captured, ch)| {
      let omission = if ch.omission.is_empty() {
        String::new()
      } else {
        format!("/缺因{}", ch.omission)
      };
      format!(
        "{store}@{}{}:直播{}/投放{}/负面{}/入口{}{}",
        captured, ch.platform, ch.live, ch.ads, ch.negative, ch.entrance, omission
      )
    })
    .collect::<Vec<_>>();
  if !facts.is_empty() {
    parts.push(format!("渠道事实：{}", facts.join("；")));
  }
  let evaluation_facts = receipts
    .iter()
    .flat_map(|row| row.evaluations.iter().map(move |eval| (row.store_id.as_str(), eval)))
    .map(|(store, eval)| {
      format!(
        "{store}{}[待回{}/拟{}/展{}/人工{}/审{}/核{}/败{}/转{}{}]",
        eval.platform,
        eval.pending,
        eval.drafted,
        eval.displayed,
        eval.manual,
        eval.review,
        eval.needs_check,
        eval.failed,
        eval.carry_next,
        if eval.blocker.is_empty() { String::new() } else { format!("/阻{}", eval.blocker) },
      )
    })
    .collect::<Vec<_>>();
  if !evaluation_facts.is_empty() {
    parts.push(format!("评价事实：{}", evaluation_facts.join("；")));
  }
  parts.join("；")
}

// F03 稳定事实指纹：与 coverage_digest 使用同一组 ReceiptSummary，但只保留
// 会影响经营判断的事实字段。检查时间、任务号、平台更新时刻等易变元数据一律
// 不参与；同一事实反复核验不得造成“假变化”，任一开播/投放/评价事实或覆盖
// 状态变化则必须变化。仅供 unchanged_no_model_call 闸门比较，不替代展示摘要。
pub fn coverage_fingerprint(receipts: &[ReceiptSummary]) -> String {
  let mut returned: Vec<&str> = Vec::new();
  let mut negative: Vec<&str> = Vec::new();
  for store in STORES {
    let store_rows = receipts.iter().filter(|row| row.store_id == store.id).collect::<Vec<_>>();
    if !store_rows.is_empty() {
      returned.push(store.id);
      if store_rows.iter().any(|row| row.has_negative) {
        negative.push(store.id);
      }
    }
  }
  let missing = STORES
    .iter()
    .filter(|store| !returned.contains(&store.id))
    .map(|store| store.id)
    .collect::<Vec<_>>();
  let mut parts = vec![
    "ops-facts-v1".to_string(),
    format!("已回{}/6", returned.len()),
    format!("未回{}", missing.join("、")),
    format!("负面{}", if negative.is_empty() { "无".into() } else { negative.join("、") }),
  ];
  let mut partial = receipts
    .iter()
    .filter(|row| row.complete_channels < row.expected_channels)
    .map(|row| format!("{}:{}/{}", row.store_id, row.complete_channels, row.expected_channels))
    .collect::<Vec<_>>();
  partial.sort();
  if !partial.is_empty() {
    parts.push(format!("缺项{}", partial.join(";")));
  }
  let mut facts = receipts
    .iter()
    .flat_map(|row| row.channels.iter().map(move |ch| (row.store_id.as_str(), ch)))
    .map(|(store, ch)| {
      format!(
        "{store}|{}|直播{}|投放{}|负面{}|入口{}|缺因{}",
        ch.platform, ch.live, ch.ads, ch.negative, ch.entrance, ch.omission
      )
    })
    .collect::<Vec<_>>();
  facts.sort();
  if !facts.is_empty() {
    parts.push(format!("渠道{}", facts.join(";")));
  }
  let mut evaluation_facts = receipts
    .iter()
    .flat_map(|row| row.evaluations.iter().map(move |eval| (row.store_id.as_str(), eval)))
    .map(|(store, eval)| {
      format!(
        "{store}|{}|待{}|拟{}|展{}|人工{}|审{}|核{}|败{}|转{}|阻{}",
        eval.platform,
        eval.pending,
        eval.drafted,
        eval.displayed,
        eval.manual,
        eval.review,
        eval.needs_check,
        eval.failed,
        eval.carry_next,
        eval.blocker,
      )
    })
    .collect::<Vec<_>>();
  evaluation_facts.sort();
  if !evaluation_facts.is_empty() {
    parts.push(format!("评价{}", evaluation_facts.join(";")));
  }
  parts.join("|")
}

pub fn main_bootstrap_prompt() -> String {
  "02经营主聊接入 V1\n本旁聊固定负责五品牌六实体经营统筹。只按折光提供的事实汇总，不直接读取顾客、财务、凭据或其他席位对话；未经事实支持不得补全、填零或推断。职责：跟踪六店旁聊覆盖、缺因、直播、投放建议、负面线索、评价批次进度、待拍板与次日复查；严重异常只内部报告。21:30 评价本轮只拟稿，23:00 按时晚报，次日 09:30 核完整日表。未收到的部分留空并写原因，迟到事实只修订原报告，不冒充当时已知。后续任务只给时间窗、类型和事实摘要，复用本旁聊规则。".to_string()
}

fn main_deadline(kind: BatchKind) -> &'static str {
  match kind {
    BatchKind::NegativeAlert => "立即",
    BatchKind::EvaluationReconcile => "21:50",
    BatchKind::EveningPrep => "22:50",
    BatchKind::EveningReport => "23:00",
    BatchKind::DailyReconcile => "次日 09:30",
    _ => "本轮",
  }
}

pub fn main_task_prompt(kind: BatchKind, slot: &str, digest: &str) -> String {
  let ask = match kind {
    BatchKind::NegativeAlert => "立即只做内部严重负面提醒：列门店、平台、问题类型、最近检查时间、负责人建议和下一步，不等待晚报，不搬运顾客原文。",
    BatchKind::EvaluationReconcile => "只做内部对账：核对评价拟稿进度、模板/登录/平台阻塞和严重负面，不推晚报。",
    BatchKind::EveningPrep => "预生成晚报骨架，缺店列原因，迟到不阻塞其他店，暂不封板。",
    BatchKind::EveningReport => "按时输出晚报：数据截止时间、六店覆盖、开播与投放、负面事项、评价进度、待拍板、责任人及次日复查。未收到的部分留空，不冒充六店已覆盖。",
    BatchKind::DailyReconcile => "复核最近完整业务日，区分报表未更新、已发送待回执、授权失效和错店，不把 23:00 当全天结算。",
    _ => "汇总本轮覆盖和异常。",
  };
  format!(
    "02经营主聊任务 V1\n时间窗：{slot}\n截止点：{}\n类型：{}\n事实摘要：{}\n{}只读、内部使用；不读财务，不回复顾客，不调整投放。没有事实的字段留空并写缺因。只回纯文本，首行严格为 02经营主聊回执 V1；第二行 时间窗：{slot}；第三行 类型：{}。其后用固定小标题 覆盖：、开播与投放：、负面事项：、评价进度：、待拍板：、次日复查：，不搬运顾客原文，不放链接、凭据、财务或长数字标识。",
    main_deadline(kind),
    kind.label(),
    digest,
    ask,
    kind.label(),
  )
}




// ---------- Executor takeover: per-store per-capability authority ----------
// The cloud executor fleet (七云 01/02/03/04/05/10/11) and the five-store
// machine share one execution right per store+platform+capability. "02" remains
// the default legacy primary; `EXECUTOR_STANDBY` is the machine id for the
// five-store endpoint, not the only endpoint allowed to act as standby.
// Authority is a lease with heartbeat, a monotonic generation and an in-flight
// reconciliation checkpoint. Expired authority suspends; a standby activates
// only after in-flight and unknown submissions are checked; handback freezes
// standby work, reconciles, bumps the generation and requests the standby job
// be shut down. A stale generation never submits again.

pub const EXECUTOR_PRIMARY: &str = "02";
pub const EXECUTOR_STANDBY: &str = "windows";
pub const CLOUD_EXECUTORS: [&str; 7] = ["01", "02", "03", "04", "05", "10", "11"];
pub const EXECUTOR_FLEET: [&str; 8] = ["01", "02", "03", "04", "05", "10", "11", EXECUTOR_STANDBY];
pub const TAKEOVER_LEASE_MS: u64 = 15 * 60_000;
pub const REQUIRED_HEALTH_PROBES: u8 = 2;
// Evidence timestamped further than this into the future is treated as clock
// skew and never counts as liveness.
pub const EVIDENCE_CLOCK_SKEW_MS: u64 = 60_000;
// A probe report older than this is stale and rejected outright.
pub const PROBE_REPORT_MAX_AGE_MS: u64 = 10 * 60_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TakeoverRecord {
  pub key: String,
  pub store_id: String,
  pub platform: String,
  pub capability: String,
  pub login_group: String,
  pub executor: String,
  // Persistent return holder for this key. `executor` is the current sole
  // holder; when the two differ the current holder is the standby side and a
  // handback must return authority to `primary_executor` with generation+1.
  pub primary_executor: String,
  // Candidate/current standby endpoint learned only through trusted probe
  // reports. This makes failover target identity explicit instead of hardcoding
  // the legacy Windows endpoint.
  pub standby_executor: String,
  pub generation: u64,
  pub lease_until_ms: u64,
  pub status: String,
  pub checkpoint_window_ms: u64,
  pub in_flight_task: String,
  pub submission_unknown: bool,
  // Standby-side evidence (target = windows): consecutive self-check probes
  // and a same-store read-only verification gating activation.
  pub health_probe_streak: u8,
  pub readonly_verified: bool,
  // Primary-side evidence (target = 02): consecutive recovery probes and a
  // same-store read-only verification gating handback. Standby self-checks
  // can never populate these — the targets are structurally separate.
  pub primary_probe_streak: u8,
  pub primary_readonly_verified: bool,
  // Last accepted 02 probe report that declared a resource hold (executor
  // alive but deferred, e.g. memory gate). Fresh held-reports keep the
  // primary's single ownership and block standby activation — resource
  // deferral is NOT executor-offline and must never flap 02/standby.
  pub primary_resource_held_ms: u64,
  // Per-target last accepted report timestamps for stale/duplicate/order
  // rejection.
  pub last_standby_report_ms: u64,
  pub last_primary_report_ms: u64,
  // Handback coordination: when the stop-standby instruction was issued, when
  // the standby confirmed it stopped, and when the handover began. Persisted
  // so a restart replays the same pending instruction instead of losing it.
  pub standby_stop_requested_ms: u64,
  pub standby_stopped_confirmed_ms: u64,
  pub handover_started_ms: u64,
  pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TakeoverAction {
  ShutdownStandby,
}

pub fn capability_for_kind(kind: BatchKind) -> &'static str {
  match kind {
    BatchKind::EvaluationPrep | BatchKind::EvaluationDraft | BatchKind::EvaluationReconcile => "evaluation",
    _ => "collection",
  }
}

// Authority is scoped per store + platform + capability, and every record
// carries the login subject so shared-login stores serialize standby work.
pub fn takeover_key(store_id: &str, platform: &str, capability: &str) -> String {
  format!("{store_id}|{platform}|{capability}")
}

// Normalize executor aliases to the canonical fleet ids. Unknown values return
// None instead of being silently treated as a holder.
pub fn canonical_executor_id(value: &str) -> Option<&'static str> {
  let raw = value.trim();
  if raw.is_empty() {
    return None;
  }
  if raw == "五店机" {
    return Some(EXECUTOR_STANDBY);
  }
  let compact: String = raw
    .to_lowercase()
    .chars()
    .filter(|ch| ch.is_ascii_alphanumeric())
    .collect();
  if compact.is_empty() {
    return None;
  }
  let stripped = compact
    .strip_prefix("cloudmachine")
    .or_else(|| compact.strip_prefix("cloud"))
    .or_else(|| compact.strip_prefix("yun"))
    .or_else(|| compact.strip_prefix("vm"))
    .unwrap_or(compact.as_str());
  let id = match stripped {
    "1" | "01" => "01",
    "2" | "02" => "02",
    "3" | "03" => "03",
    "4" | "04" => "04",
    "5" | "05" => "05",
    "10" => "10",
    "11" => "11",
    "windows" | "storemachine" | "wudian" | "wudianji" => EXECUTOR_STANDBY,
    _ => return None,
  };
  EXECUTOR_FLEET.iter().copied().find(|candidate| *candidate == id)
}

pub fn executor_is_cloud(value: &str) -> bool {
  canonical_executor_id(value).is_some_and(|id| CLOUD_EXECUTORS.contains(&id))
}

pub fn executor_is_fleet(value: &str) -> bool {
  canonical_executor_id(value).is_some()
}

// Canonical fleet id when recognized, otherwise the trimmed original. Use this
// only for equality decisions; unknown endpoints are never silently admitted.
pub fn executor_id_or_self(value: &str) -> &str {
  if let Some(id) = canonical_executor_id(value) {
    id
  } else {
    value.trim()
  }
}

// Return holder for this key. Legacy records predate the persisted field and
// were created for 02, so an empty value conservatively means the legacy 02.
pub fn return_executor(record: &TakeoverRecord) -> &str {
  if record.primary_executor.trim().is_empty() {
    return EXECUTOR_PRIMARY;
  }
  if let Some(id) = canonical_executor_id(&record.primary_executor) {
    id
  } else {
    record.primary_executor.as_str()
  }
}

// Any current holder other than the return holder is the standby side. This is
// deliberately identity-based rather than hardcoded to Windows.
pub fn standby_holds_authority(record: &TakeoverRecord) -> bool {
  executor_id_or_self(&record.executor) != return_executor(record)
}

pub fn new_takeover_records(store_id: &str, now: u64) -> Vec<TakeoverRecord> {
  new_takeover_records_for_executor(store_id, EXECUTOR_PRIMARY, now)
}

// Seed authority for an explicit fleet endpoint. The endpoint is both the
// current holder and the return holder at generation 1.
pub fn new_takeover_records_for_executor(store_id: &str, primary_executor: &str, now: u64) -> Vec<TakeoverRecord> {
  let Some(store) = STORES.iter().find(|store| store.id == store_id) else {
    return Vec::new();
  };
  let primary = canonical_executor_id(primary_executor).unwrap_or(EXECUTOR_PRIMARY);
  let login_group = store.shared_login.unwrap_or(store.id).to_string();
  let mut records = Vec::new();
  for platform in store.channels {
    for capability in ["collection", "evaluation"] {
      records.push(TakeoverRecord {
        key: takeover_key(store_id, platform, capability),
        store_id: store_id.to_string(),
        platform: platform.to_string(),
        capability: capability.to_string(),
        login_group: login_group.clone(),
        executor: primary.to_string(),
        primary_executor: primary.to_string(),
        standby_executor: String::new(),
        generation: 1,
        lease_until_ms: now.saturating_add(TAKEOVER_LEASE_MS),
        status: "active".to_string(),
        checkpoint_window_ms: 0,
        in_flight_task: String::new(),
        submission_unknown: false,
        health_probe_streak: 0,
        readonly_verified: false,
        primary_probe_streak: 0,
        primary_readonly_verified: false,
        primary_resource_held_ms: 0,
        last_standby_report_ms: 0,
        last_primary_report_ms: 0,
        standby_stop_requested_ms: 0,
        standby_stopped_confirmed_ms: 0,
        handover_started_ms: 0,
        updated_at_ms: now,
      });
    }
  }
  records
}

// True when the persisted key belongs to the current store/platform/capability
// contract. Records written by older builds fail this check and are dropped on
// load instead of silently carrying authority across a schema change.
pub fn is_current_takeover_key(key: &str) -> bool {
  let mut parts = key.split('|');
  let (Some(store_id), Some(platform), Some(capability), None) =
    (parts.next(), parts.next(), parts.next(), parts.next())
  else {
    return false;
  };
  if !matches!(capability, "collection" | "evaluation") {
    return false;
  }
  STORES.iter().any(|store| {
    store.id == store_id && store.channels.contains(&platform)
  })
}

fn takeover_find<'a>(records: &'a mut [TakeoverRecord], key: &str) -> Option<&'a mut TakeoverRecord> {
  records.iter_mut().find(|record| record.key == key)
}

pub fn lease_ok(record: &TakeoverRecord, now: u64) -> bool {
  matches!(record.status.as_str(), "active" | "handover") && now < record.lease_until_ms
}

// The primary executor is blocked only while a standby actually holds the
// capability or a handback is in flight. A lapsed lease merely marks the
// record standby-eligible; it never blocks 02 by itself.
pub fn takeover_blocked_reason(record: &TakeoverRecord, now: u64) -> Option<&'static str> {
  if record.status == "handover" {
    Some("交还中")
  } else if standby_holds_authority(record) {
    Some("备用端持有执行权")
  } else {
    let _ = now;
    None
  }
}

pub fn heartbeat(record: &mut TakeoverRecord, now: u64) {
  if record.status == "active" && !standby_holds_authority(record) {
    record.lease_until_ms = now.saturating_add(TAKEOVER_LEASE_MS);
    record.updated_at_ms = now;
  }
}

pub fn mark_in_flight(record: &mut TakeoverRecord, task_id: &str) {
  if !task_id.is_empty() {
    record.in_flight_task = task_id.to_string();
    record.submission_unknown = false;
    record.updated_at_ms = record.updated_at_ms.max(0);
  }
}

pub fn mark_submission_unknown(record: &mut TakeoverRecord) {
  record.submission_unknown = true;
}

// Reconcile an in-flight task whose late receipt was validated in place. The
// checkpoint advances to the completed window; nothing is ever resent.
pub fn resolve_in_flight(record: &mut TakeoverRecord, task_id: &str, completed_window_ms: u64, now: u64) -> bool {
  if record.in_flight_task != task_id {
    return false;
  }
  record.in_flight_task.clear();
  record.submission_unknown = false;
  record.checkpoint_window_ms = completed_window_ms;
  record.updated_at_ms = now;
  true
}

// Lease renewal is gated on verifiable executor contact evidence (a dispatch
// entering the 02 channel or a validated receipt), never on the scheduler
// merely ticking. While evidence is fresh the primary lease extends; once it
// goes stale the record suspends and only then becomes standby-eligible.
// A suspended primary record whose evidence returns is reclaimed in place —
// same generation, no takeover occurred.
// Per-record renewal so each store|platform|capability key is judged on its
// own evidence only — a receipt from another store must never keep this lease
// alive. Only validated receipts count as evidence; a dispatch attempt proves
// the channel accepted a message, not that the executor answered.
pub fn maintain_primary_record(record: &mut TakeoverRecord, evidence_ms: u64, now: u64) -> bool {
  if standby_holds_authority(record) {
    return false;
  }
  let fresh = evidence_ms > 0
    && evidence_ms <= now.saturating_add(EVIDENCE_CLOCK_SKEW_MS)
    && now.saturating_sub(evidence_ms) <= TAKEOVER_LEASE_MS;
  if !fresh {
    return false;
  }
  let mut changed = false;
  if record.status == "suspended" {
    record.status = "active".to_string();
    changed = true;
  }
  if record.status == "active" {
    heartbeat(record, now);
    changed = true;
  }
  changed
}

pub fn maintain_primary_authority(records: &mut [TakeoverRecord], evidence_ms: u64, now: u64) -> usize {
  let mut changed = 0usize;
  for record in records.iter_mut() {
    if maintain_primary_record(record, evidence_ms, now) {
      changed += 1;
    }
  }
  changed
}

// Shared login subjects serialize standby work: at most one standby-held
// capability per login group at a time. A key in "handover" still counts —
// its standby is being stopped, not gone, so a sibling must not activate a
// second standby against the same login mid-handback.
pub fn shared_login_standby_held(records: &[TakeoverRecord], login_group: &str, exclude_key: &str) -> bool {
  records.iter().any(|record| {
    record.login_group == login_group
      && record.key != exclude_key
      && standby_holds_authority(record)
      && matches!(record.status.as_str(), "active" | "handover")
  })
}

pub fn suspend_expired(records: &mut [TakeoverRecord], now: u64) -> usize {
  let mut suspended = 0usize;
  for record in records.iter_mut() {
    if record.status == "active" && now >= record.lease_until_ms {
      record.status = "suspended".to_string();
      record.updated_at_ms = now;
      suspended += 1;
    }
  }
  suspended
}

// Standby may take over only a suspended capability whose in-flight and unknown
// submissions have been reconciled. Activation bumps the generation so every
// later receipt from the old generation is rejected. The target is the trusted
// probe-nominated standby endpoint; legacy direct tests with no probe identity
// still default to the five-store machine.
pub fn activate_standby(record: &mut TakeoverRecord, now: u64, lease_ms: u64) -> Result<u64, &'static str> {
  if record.status != "suspended" {
    return Err("执行权未挂起，备用不得抢占");
  }
  if !record.in_flight_task.is_empty() {
    return Err("在途任务未核销，须先查结果");
  }
  if record.submission_unknown {
    return Err("提交结果未知，须先回查核销");
  }
  // Resource deferral is not executor-offline: while fresh held-reports show
  // the return executor alive but gated, standby must not take over — that
  // would flap the executor pair every time memory pressure crosses the
  // threshold.
  if primary_resource_hold_fresh(record, now) {
    return Err("主端资源暂缓（存活但资源不足），保持原执行权不切换");
  }
  if record.health_probe_streak < REQUIRED_HEALTH_PROBES {
    return Err("健康探测不足两次连续成功");
  }
  if !record.readonly_verified {
    return Err("同店只读验证未通过");
  }
  let nominated = if record.standby_executor.trim().is_empty() {
    EXECUTOR_STANDBY
  } else {
    record.standby_executor.as_str()
  };
  let Some(target) = canonical_executor_id(nominated) else {
    return Err("备用执行端不在七云或五店机识别范围");
  };
  let primary = return_executor(record).to_string();
  if target == primary.as_str() {
    return Err("备用执行端不能与回切持有端相同");
  }
  record.executor = target.to_string();
  record.primary_executor = primary;
  record.standby_executor = target.to_string();
  record.generation += 1;
  record.status = "active".to_string();
  record.lease_until_ms = now.saturating_add(lease_ms);
  record.health_probe_streak = 0;
  record.readonly_verified = false;
  record.primary_probe_streak = 0;
  record.primary_readonly_verified = false;
  record.last_standby_report_ms = 0;
  record.last_primary_report_ms = 0;
  record.standby_stop_requested_ms = 0;
  record.standby_stopped_confirmed_ms = 0;
  record.handover_started_ms = 0;
  record.updated_at_ms = now;
  Ok(record.generation)
}

// Standby adapter reports one health probe outcome. Two consecutive successes
// plus a same-store read-only verification are required before activation;
// a failure resets the streak.
pub fn record_health_probe(record: &mut TakeoverRecord, ok: bool, now: u64) -> u8 {
  record.health_probe_streak = if ok {
    record.health_probe_streak.saturating_add(1)
  } else {
    0
  };
  record.updated_at_ms = now;
  record.health_probe_streak
}

// The standby proves it can read the same store's data without writing before
// it may hold execution authority for that capability.
pub fn mark_readonly_verified(record: &mut TakeoverRecord, now: u64) {
  record.readonly_verified = true;
  record.updated_at_ms = now;
}

// One trusted probe/readonly report as delivered through the local inbox.
// `target_executor` selects which evidence pair it may touch: the key's return
// executor feeds only the primary-side (handback) streak, while the nominated
// standby endpoint feeds only the standby-side (activation) streak — a standby
// self-check can never count as return-executor recovery. Targets are limited
// to the seven cloud endpoints and the five-store machine.
pub struct ProbeReport<'a> {
  pub target_executor: &'a str,
  pub generation: u64,
  pub ok: bool,
  pub readonly: bool,
  // Standby-only acknowledgement: the adapter confirms it has fully stopped
  // the standby executor for this key. Only meaningful on reports from the
  // current standby endpoint.
  pub standby_stopped: bool,
  // Return-side resource hold: the executor is alive and answering probes
  // but declares it cannot run business work right now (e.g. the dual memory
  // threshold is unmet). Only meaningful on return-executor reports. A fresh held report
  // keeps single ownership and defers dispatch — it is neither offline
  // evidence nor recovery evidence.
  pub resource_held: bool,
  pub reported_at_ms: u64,
}

// Validate and apply one report. Rejects unknown targets, generation mismatch
// (stale batch), future-dated or over-age reports, and per-target
// out-of-order/duplicate timestamps. A failed probe resets that target's
// streak and clears its readonly flag; success increments the streak and a
// readonly=true report sets the verification flag. While no standby holds the
// key a different fleet endpoint may replace the nomination, but its evidence
// never carries over.
pub fn apply_probe_report(record: &mut TakeoverRecord, report: &ProbeReport, now: u64) -> Result<(), &'static str> {
  let Some(target) = canonical_executor_id(report.target_executor) else {
    return Err("探测目标执行端不在七云或五店机识别范围");
  };
  if report.generation != record.generation {
    return Err("探测报告代次与当前执行权代次不符");
  }
  if report.reported_at_ms > now.saturating_add(EVIDENCE_CLOCK_SKEW_MS) {
    return Err("探测报告时间在未来，疑似时钟异常");
  }
  if now.saturating_sub(report.reported_at_ms) > PROBE_REPORT_MAX_AGE_MS {
    return Err("探测报告已过有效期");
  }

  let primary = return_executor(record).to_string();
  let is_primary = target == primary.as_str();
  if !is_primary {
    let current = executor_id_or_self(&record.executor);
    let nominated = if !record.standby_executor.trim().is_empty() {
      executor_id_or_self(&record.standby_executor)
    } else if standby_holds_authority(record) {
      current
    } else {
      ""
    };
    if nominated.is_empty() {
      record.standby_executor = target.to_string();
    } else if nominated != target {
      if standby_holds_authority(record) {
        return Err("探测目标与当前备用执行端冲突");
      }
      // A candidate that has not taken over may be replaced. Evidence is bound
      // to endpoint identity, so changing the nomination resets the streak,
      // readonly proof and duplicate-order baseline rather than transferring it.
      record.standby_executor = target.to_string();
      record.health_probe_streak = 0;
      record.readonly_verified = false;
      record.last_standby_report_ms = 0;
    }
  }

  let last = if is_primary { record.last_primary_report_ms } else { record.last_standby_report_ms };
  if report.reported_at_ms <= last {
    return Err("探测报告陈旧、重复或乱序");
  }
  if is_primary {
    record.last_primary_report_ms = report.reported_at_ms;
    record.primary_probe_streak = if report.ok {
      record.primary_probe_streak.saturating_add(1)
    } else {
      0
    };
    record.primary_readonly_verified = report.ok && report.readonly;
    // Resource hold is per-report state, not a streak: the newest accepted
    // healthy report decides. A held report marks deferral; a healthy report
    // without the flag clears it (recovery observed by the executor itself).
    if report.ok {
      record.primary_resource_held_ms = if report.resource_held {
        report.reported_at_ms
      } else {
        0
      };
    }
  } else {
    record.last_standby_report_ms = report.reported_at_ms;
    record.health_probe_streak = if report.ok {
      record.health_probe_streak.saturating_add(1)
    } else {
      0
    };
    record.readonly_verified = report.ok && report.readonly;
    // An accepted standby report is verifiable executor contact: while the
    // standby holds authority its lease renews on probe evidence, never on
    // the scheduler merely ticking. A stopped/failed standby stops reporting
    // and the lease expires on its own.
    if report.ok
      && target == executor_id_or_self(&record.executor)
      && record.status == "active"
    {
      record.lease_until_ms = now.saturating_add(TAKEOVER_LEASE_MS);
    }
    // Standby stop acknowledgement for the handback contract: only an
    // accepted, healthy report from the current standby may confirm it stopped.
    if report.ok
      && report.standby_stopped
      && target == executor_id_or_self(&record.executor)
    {
      record.standby_stopped_confirmed_ms = report.reported_at_ms;
    }
  }
  record.updated_at_ms = now;
  Ok(())
}

// Standby activation with the shared-login serialization check applied.
pub fn activate_standby_guarded(
  records: &mut [TakeoverRecord],
  key: &str,
  now: u64,
  lease_ms: u64,
) -> Result<u64, &'static str> {
  let login_group = records
    .iter()
    .find(|record| record.key == key)
    .map(|record| record.login_group.clone())
    .ok_or("执行权记录不存在")?;
  if shared_login_standby_held(records, &login_group, key) {
    return Err("共享登录主体已有备用端在任");
  }
  let index = records.iter().position(|record| record.key == key).ok_or("执行权记录不存在")?;
  activate_standby(&mut records[index], now, lease_ms)
}

// Abort a handback and return authority to the standby. Used when the primary
// cannot be probed healthy or the standby never confirms its stop — without
// this escape a stalled handover would freeze the standby forever. All
// handover coordination fields reset so a later attempt starts clean.
pub fn resume_standby(record: &mut TakeoverRecord, now: u64) -> bool {
  if record.status == "handover" && standby_holds_authority(record) {
    record.status = "active".to_string();
    record.standby_stop_requested_ms = 0;
    record.standby_stopped_confirmed_ms = 0;
    record.handover_started_ms = 0;
    record.updated_at_ms = now;
    return true;
  }
  false
}

// Read-only authority check for rehearsal and adapters. The caller supplies
// an isolated snapshot of records plus the claimed identity tuple; nothing is
// mutated and no files are touched. Every mismatch is an explicit denial.
pub struct AuthorityQuery<'a> {
  pub store_id: &'a str,
  pub platform: &'a str,
  pub capability: &'a str,
  pub login_group: &'a str,
  pub executor: &'a str,
  pub generation: u64,
  pub at_ms: u64,
}

pub enum AuthorityDecision {
  Granted,
  Denied(&'static str),
}

pub fn authority_query(records: &[TakeoverRecord], query: &AuthorityQuery) -> AuthorityDecision {
  let key = takeover_key(query.store_id, query.platform, query.capability);
  let mut matching = records.iter().filter(|record| record.key == key);
  let Some(record) = matching.next() else {
    return AuthorityDecision::Denied("record_missing");
  };
  // The persisted authority set is keyed by store|platform|capability. A
  // duplicate row is corruption even when one row looks stale: choosing the
  // first match could revive an old owner, so the write fence stays closed.
  if matching.next().is_some() {
    return AuthorityDecision::Denied("dual_authority_conflict");
  }
  if record.login_group != query.login_group {
    return AuthorityDecision::Denied("login_group_mismatch");
  }
  if record.generation != query.generation {
    return AuthorityDecision::Denied("generation_stale");
  }
  let record_executor = executor_id_or_self(&record.executor);
  let query_executor = executor_id_or_self(query.executor);
  if record_executor != query_executor {
    return AuthorityDecision::Denied("executor_mismatch");
  }
  match record.status.as_str() {
    "active" if query.at_ms < record.lease_until_ms => {}
    "active" => return AuthorityDecision::Denied("lease_expired"),
    "handover" => return AuthorityDecision::Denied("handover_in_progress"),
    "suspended" => return AuthorityDecision::Denied("authority_suspended"),
    _ => return AuthorityDecision::Denied("authority_inactive"),
  }
  if !record.in_flight_task.is_empty() || record.submission_unknown {
    return AuthorityDecision::Denied("in_flight_unresolved");
  }
  if query_executor != return_executor(record)
    && shared_login_standby_held(records, &record.login_group, &record.key)
  {
    return AuthorityDecision::Denied("shared_login_standby_conflict");
  }
  AuthorityDecision::Granted
}

pub fn generation_current(record: &TakeoverRecord, generation: u64) -> bool {
  record.generation == generation
}

// Begin handback while the standby holds authority. New standby work freezes;
// completion still requires reconciliation, fresh primary evidence and a
// confirmed standby stop.
pub fn begin_handover(record: &mut TakeoverRecord, now: u64) -> bool {
  if record.status == "active" && standby_holds_authority(record) {
    record.status = "handover".to_string();
    record.handover_started_ms = now;
    record.updated_at_ms = now;
    return true;
  }
  false
}

// Issue (idempotently) the persisted stop-standby instruction for the mainline
// adapter. The instruction is visible in status JSON via
// standbyStopRequestedMs; the adapter must stop the standby executor for this
// key and confirm through a windows probe report carrying standbyStopped.
pub fn request_standby_stop(record: &mut TakeoverRecord, now: u64) -> bool {
  if record.status == "handover" && standby_holds_authority(record) {
    if record.standby_stop_requested_ms == 0 {
      record.standby_stop_requested_ms = now;
      record.updated_at_ms = now;
    }
    return true;
  }
  false
}

// Four distinct failure/defer judgments, never conflated:
// - resource_deferred: 02 alive (fresh held-reports) but resource-gated →
//   keep single ownership, defer dispatch, never flap to standby.
// - window expired: handled by queue_expired → gap registration, no resend.
// - no permission: parked approvals/login groups, orthogonal transport state.
// - executor offline: no fresh reports/evidence → lease expiry → suspend →
//   the only path that may activate standby.
pub fn primary_resource_hold_fresh(record: &TakeoverRecord, now: u64) -> bool {
  record.primary_resource_held_ms > 0
    && record.primary_resource_held_ms <= now.saturating_add(EVIDENCE_CLOCK_SKEW_MS)
    && now.saturating_sub(record.primary_resource_held_ms) <= TAKEOVER_LEASE_MS
}

pub fn resource_deferred(record: &TakeoverRecord, now: u64) -> bool {
  !standby_holds_authority(record) && primary_resource_hold_fresh(record, now)
}

// A handback may only start once the primary proves recovery through all
// three independent signals: consecutive healthy probes, a same-store
// read-only verification, and a fresh validated receipt for this exact
// platform+generation key. `evidence_ms` is the freshest validated-receipt
// timestamp; freshness uses the same rule lease renewal applies.
pub fn handover_ready(record: &TakeoverRecord, evidence_ms: u64, now: u64) -> bool {
  standby_holds_authority(record)
    && record.status == "active"
    && record.primary_probe_streak >= REQUIRED_HEALTH_PROBES
    && record.primary_readonly_verified
    && evidence_ms > 0
    && evidence_ms <= now.saturating_add(EVIDENCE_CLOCK_SKEW_MS)
    && now.saturating_sub(evidence_ms) <= TAKEOVER_LEASE_MS
}

// Reclaim authority for the return executor when a standby-held record
// suspends: the standby's lease lapsed without probe reports, which is itself
// the failure evidence. In-flight and unknown submissions must be reconciled
// first — same gate as standby activation. Generation bumps so any late
// standby-era receipt is rejected; the return executor's own evidence cycle
// then renews the new lease through ordinary receipts.
pub fn reclaim_primary(record: &mut TakeoverRecord, now: u64, lease_ms: u64) -> bool {
  if record.status != "suspended" || !standby_holds_authority(record) {
    return false;
  }
  if !record.in_flight_task.is_empty() || record.submission_unknown {
    return false;
  }
  let target = return_executor(record).to_string();
  record.executor = target.clone();
  record.primary_executor = target;
  record.standby_executor.clear();
  record.generation += 1;
  record.status = "active".to_string();
  record.lease_until_ms = now.saturating_add(lease_ms);
  record.health_probe_streak = 0;
  record.readonly_verified = false;
  record.standby_stop_requested_ms = 0;
  record.standby_stopped_confirmed_ms = 0;
  record.handover_started_ms = 0;
  record.updated_at_ms = now;
  true
}

// How long a handover may wait for in-flight reconciliation, fresh evidence
// and the standby stop confirmation before authority returns to the standby.
pub const HANDOVER_DEADLINE_MS: u64 = 30 * 60_000;

pub fn complete_handover(
  record: &mut TakeoverRecord,
  now: u64,
  lease_ms: u64,
  primary_evidence_ms: u64,
) -> Result<TakeoverAction, &'static str> {
  if record.status != "handover" {
    return Err("无进行中的交还");
  }
  if !record.in_flight_task.is_empty() || record.submission_unknown {
    return Err("在途或未知提交未核销，交还挂起");
  }
  if record.primary_probe_streak < REQUIRED_HEALTH_PROBES {
    return Err("回切前主端健康探测不足两次连续成功");
  }
  if !record.primary_readonly_verified {
    return Err("回切前主端同店只读验证未通过");
  }
  // Fresh validated-receipt evidence for this exact key — dispatch attempts,
  // file presence, stale receipts and single probes never satisfy this.
  if primary_evidence_ms == 0
    || primary_evidence_ms > now.saturating_add(EVIDENCE_CLOCK_SKEW_MS)
    || now.saturating_sub(primary_evidence_ms) > TAKEOVER_LEASE_MS
  {
    return Err("回切前缺少新鲜的主端有效回执证据");
  }
  // The standby must have been told to stop AND must have confirmed it.
  if record.standby_stop_requested_ms == 0 {
    return Err("未下发停备用指令");
  }
  if record.standby_stopped_confirmed_ms < record.standby_stop_requested_ms {
    return Err("备用端停止未确认，交还挂起");
  }
  let target = return_executor(record).to_string();
  record.executor = target.clone();
  record.primary_executor = target;
  record.standby_executor.clear();
  record.generation += 1;
  record.status = "active".to_string();
  record.lease_until_ms = now.saturating_add(lease_ms);
  record.health_probe_streak = 0;
  record.readonly_verified = false;
  record.primary_probe_streak = 0;
  record.primary_readonly_verified = false;
  record.last_standby_report_ms = 0;
  record.last_primary_report_ms = 0;
  record.standby_stop_requested_ms = 0;
  record.standby_stopped_confirmed_ms = 0;
  record.handover_started_ms = 0;
  record.updated_at_ms = now;
  Ok(TakeoverAction::ShutdownStandby)
}

// ---------- Transport occupancy vs parked approvals ----------
// The serial transport is occupied only while a message is actually in flight.
// A message parked at an approval gate is not transmitting: independent stores
// may proceed serially, but shared-login siblings must wait because the parked
// browser session belongs to their shared login. The system never approves on
// anyone's behalf and never drops the transport lock.

pub fn occupies_transport(message_status: &str) -> bool {
  matches!(message_status, "queued" | "sending" | "streaming")
}

pub fn is_parked_message(message_status: &str) -> bool {
  message_status == "waiting_approval"
}

pub fn parked_group_conflict(store: &StoreSpec, parked_groups: &[&str]) -> bool {
  store.shared_login.is_some_and(|group| parked_groups.contains(&group))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DispatchCandidate {
  pub is_main: bool,
  pub index: usize,
  pub kind: BatchKind,
  pub created_at_ms: u64,
}

// Rank first, then age. Returns the position inside the given slice.
pub fn best_candidate(candidates: &[DispatchCandidate]) -> Option<usize> {
  let mut best: Option<usize> = None;
  for (pos, candidate) in candidates.iter().enumerate() {
    let replace = match best {
      None => true,
      Some(b) => {
        (queue_rank(candidate.kind, candidate.is_main), candidate.created_at_ms)
          < (queue_rank(candidates[b].kind, candidates[b].is_main), candidates[b].created_at_ms)
      }
    };
    if replace {
      best = Some(pos);
    }
  }
  best
}

// ---------- Negative anomaly cards ----------
// One card per store+platform anomaly. A persistent anomaly never alerts twice;
// only escalation or resolution updates the same card.

pub fn negative_severity_rank(value: &str) -> u8 {
  match value {
    "好评含负面" => 1,
    "新增差评" => 2,
    _ => 0,
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NegativeCard {
  pub key: String,
  pub store_id: String,
  pub platform: String,
  pub severity: String,
  pub open: bool,
  pub opened_task: String,
  pub opened_at_ms: u64,
  pub last_task: String,
  pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NegativeEventKind {
  Opened,
  Escalated,
  Resolved,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NegativeEvent {
  pub card_key: String,
  pub kind: NegativeEventKind,
  pub detail: String,
  pub task_id: String,
}

pub fn update_negative_cards(
  cards: &mut Vec<NegativeCard>,
  store_id: &str,
  channels: &[ChannelReceipt],
  task_id: &str,
  now: u64,
) -> Vec<NegativeEvent> {
  let mut events = Vec::new();
  for ch in channels {
    let rank = negative_severity_rank(&ch.negative);
    let key = format!("{store_id}|{}", ch.platform);
    let index = cards.iter().position(|card| card.key == key);
    if rank > 0 {
      match index {
        Some(i) if cards[i].open => {
          let current = negative_severity_rank(&cards[i].severity);
          if rank > current {
            let old = cards[i].severity.clone();
            cards[i].severity = ch.negative.clone();
            cards[i].last_task = task_id.to_string();
            cards[i].updated_at_ms = now;
            events.push(NegativeEvent {
              card_key: key.clone(),
              kind: NegativeEventKind::Escalated,
              detail: format!("负面升级 {store_id} {} {old}→{}", ch.platform, ch.negative),
              task_id: task_id.to_string(),
            });
          } else {
            cards[i].last_task = task_id.to_string();
            cards[i].updated_at_ms = now;
          }
        }
        Some(i) => {
          cards[i].severity = ch.negative.clone();
          cards[i].open = true;
          cards[i].opened_task = task_id.to_string();
          cards[i].opened_at_ms = now;
          cards[i].last_task = task_id.to_string();
          cards[i].updated_at_ms = now;
          events.push(NegativeEvent {
            card_key: key.clone(),
            kind: NegativeEventKind::Opened,
            detail: format!("负面复现 {store_id} {} {}", ch.platform, ch.negative),
            task_id: task_id.to_string(),
          });
        }
        None => {
          cards.push(NegativeCard {
            key: key.clone(),
            store_id: store_id.to_string(),
            platform: ch.platform.clone(),
            severity: ch.negative.clone(),
            open: true,
            opened_task: task_id.to_string(),
            opened_at_ms: now,
            last_task: task_id.to_string(),
            updated_at_ms: now,
          });
          events.push(NegativeEvent {
            card_key: key.clone(),
            kind: NegativeEventKind::Opened,
            detail: format!("新负面 {store_id} {} {}", ch.platform, ch.negative),
            task_id: task_id.to_string(),
          });
        }
      }
    } else if ch.negative == "无新增" {
      if let Some(i) = index {
        if cards[i].open {
          let old = cards[i].severity.clone();
          cards[i].open = false;
          cards[i].last_task = task_id.to_string();
          cards[i].updated_at_ms = now;
          events.push(NegativeEvent {
            card_key: key.clone(),
            kind: NegativeEventKind::Resolved,
            detail: format!("负面解除 {store_id} {}（原{old}）", ch.platform),
            task_id: task_id.to_string(),
          });
        }
      }
    }
    // 无法确认 neither resolves nor opens a card.
  }
  events
}

// ---------- Live session continuity (cross-midnight dedupe) ----------

pub const LIVE_CONTINUITY_MS: u64 = 30 * 60_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveSession {
  pub key: String,
  pub store_id: String,
  pub platform: String,
  pub started_window_ms: u64,
  pub last_seen_ms: u64,
  pub open: bool,
}

pub fn update_live_sessions(
  sessions: &mut Vec<LiveSession>,
  store_id: &str,
  channels: &[ChannelReceipt],
  window_ms: u64,
) {
  for ch in channels {
    let key = format!("{store_id}|{}", ch.platform);
    let live = matches!(ch.live.as_str(), "直播中" | "中断");
    let closed = matches!(ch.live.as_str(), "已结束" | "未开播");
    if live {
      match sessions.iter().position(|session| session.key == key && session.open) {
        Some(i) if window_ms.saturating_sub(sessions[i].last_seen_ms) <= LIVE_CONTINUITY_MS => {
          sessions[i].last_seen_ms = window_ms;
        }
        Some(i) => {
          sessions[i].open = false;
          sessions.push(LiveSession {
            key,
            store_id: store_id.to_string(),
            platform: ch.platform.clone(),
            started_window_ms: window_ms,
            last_seen_ms: window_ms,
            open: true,
          });
        }
        None => sessions.push(LiveSession {
          key,
          store_id: store_id.to_string(),
          platform: ch.platform.clone(),
          started_window_ms: window_ms,
          last_seen_ms: window_ms,
          open: true,
        }),
      }
    } else if closed {
      if let Some(i) = sessions.iter().position(|session| session.key == key && session.open) {
        sessions[i].open = false;
      }
    }
  }
}

pub fn live_sessions_in_range(sessions: &[LiveSession], start_ms: u64, end_ms: u64) -> Vec<LiveSession> {
  sessions
    .iter()
    .filter(|session| session.started_window_ms < end_ms && session.last_seen_ms >= start_ms)
    .cloned()
    .collect()
}

// ---------- Queue expiry: stale work must never dispatch ----------

pub fn queue_ttl_ms(kind: BatchKind) -> u64 {
  match kind {
    BatchKind::Inspection => TEN_MINUTES_MS,
    BatchKind::EvaluationPrep | BatchKind::EveningPrep => 15 * 60_000,
    BatchKind::EvaluationDraft => 25 * 60_000,
    BatchKind::EvaluationReconcile | BatchKind::EveningReport | BatchKind::DailyReconcile => 35 * 60_000,
    BatchKind::NegativeAlert => 60 * 60_000,
  }
}

pub fn queue_expired(kind: BatchKind, window_start_ms: u64, now: u64) -> bool {
  now.saturating_sub(window_start_ms) >= queue_ttl_ms(kind)
}

// ---------- Local on-time evening report with explicit gaps ----------

pub fn beijing_day_start(ms: u64) -> u64 {
  ms.saturating_add(BEIJING_OFFSET_MS) / DAY_MS * DAY_MS - BEIJING_OFFSET_MS
}

pub fn bj_label(ms: u64) -> String {
  let (year, month, day, hour, minute) = beijing_parts(ms);
  format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}+08:00")
}

pub fn evening_report_due(now: u64) -> bool {
  let minute = ((now.saturating_add(BEIJING_OFFSET_MS) % DAY_MS) / 60_000) as u32;
  minute >= 1380
}

pub struct EveningReportInput<'a> {
  pub receipts: &'a [ReceiptSummary],
  pub cards: &'a [NegativeCard],
  pub sessions: &'a [LiveSession],
  pub day_start_ms: u64,
  // Cutoff of the underlying evidence, not the rebuild time. Keeping this
  // stable lets late-receipt revisions change the text only when facts change.
  pub evidence_cutoff_ms: u64,
}

pub fn local_evening_report(input: &EveningReportInput) -> String {
  let day_end = input.day_start_ms.saturating_add(DAY_MS);
  let (year, month, day, _, _) = beijing_parts(input.day_start_ms + 60_000);
  let day_label = format!("{year:04}-{month:02}-{day:02}");
  // Latest receipt per store; input is chronological so later entries win.
  let mut latest: std::collections::HashMap<&str, &ReceiptSummary> = std::collections::HashMap::new();
  let mut latest_eval: std::collections::HashMap<&str, &ReceiptSummary> = std::collections::HashMap::new();
  for row in input.receipts {
    latest.insert(row.store_id.as_str(), row);
    if !row.evaluations.is_empty() {
      latest_eval.insert(row.store_id.as_str(), row);
    }
  }
  let returned: Vec<&&ReceiptSummary> = STORES
    .iter()
    .filter_map(|store| latest.get(store.id))
    .collect();
  let missing: Vec<&str> = STORES
    .iter()
    .filter(|store| !latest.contains_key(store.id))
    .map(|store| store.id)
    .collect();
  let mut lines = vec![
    "折光六店晚报（本地值守）V1".to_string(),
    format!("业务日：{day_label}｜数据截止：{}", bj_label(input.evidence_cutoff_ms)),
  ];
  let partial: Vec<String> = returned
    .iter()
    .filter(|row| row.complete_channels < row.expected_channels)
    .map(|row| format!("{} {}/{}渠道", row.store_id, row.complete_channels, row.expected_channels))
    .collect();
  let mut coverage = format!("覆盖：已回 {}/6 店", returned.len());
  coverage.push_str(if missing.is_empty() {
    "；六店均有有效回执"
  } else {
    "；未回："
  });
  coverage.push_str(&missing.join("、"));
  if !partial.is_empty() {
    coverage.push_str(&format!("；渠道缺项：{}", partial.join("、")));
  }
  lines.push(coverage);

  let mut facts: Vec<String> = Vec::new();
  for store in STORES {
    let Some(row) = latest.get(store.id) else { continue };
    for ch in &row.channels {
      facts.push(format!("{} {} 直播{}/投放{}", store.id, ch.platform, ch.live, ch.ads));
    }
  }
  lines.push(format!(
    "开播与投放：{}{}",
    if facts.is_empty() { "无已核事实".to_string() } else { facts.join("；") },
    if missing.is_empty() { String::new() } else { format!("；{} 未回留空", missing.join("、")) },
  ));

  let day_sessions = live_sessions_in_range(input.sessions, input.day_start_ms, day_end);
  let session_text = if day_sessions.is_empty() {
    "无已核场次".to_string()
  } else {
    let mut per_key: std::collections::BTreeMap<String, (usize, bool)> = std::collections::BTreeMap::new();
    for session in &day_sessions {
      let entry = per_key.entry(format!("{} {}", session.store_id, session.platform)).or_insert((0, false));
      entry.0 += 1;
      entry.1 |= session.open;
    }
    per_key
      .iter()
      .map(|(key, (count, open))| format!("{key} {count} 场{}", if *open { "（进行中）" } else { "" }))
      .collect::<Vec<_>>()
      .join("；")
  };
  lines.push(format!("直播场次（跨午夜去重）：{session_text}"));

  let mut negatives: Vec<String> = Vec::new();
  let mut resolved: Vec<String> = Vec::new();
  for card in input.cards {
    if card.open {
      negatives.push(format!("{} {} {}（首见任务 {}）", card.store_id, card.platform, card.severity, card.opened_task));
    } else if card.updated_at_ms >= input.day_start_ms && card.updated_at_ms < day_end {
      resolved.push(format!("{} {} 原{}已解除", card.store_id, card.platform, card.severity));
    }
  }
  let mut negative_line = "负面事项：".to_string();
  if negatives.is_empty() && resolved.is_empty() {
    negative_line.push_str("无已确认新增");
  } else {
    let mut parts = negatives;
    parts.extend(resolved);
    negative_line.push_str(&parts.join("；"));
  }
  lines.push(negative_line);

  let mut evals: Vec<String> = Vec::new();
  for store in STORES {
    let Some(row) = latest_eval.get(store.id) else { continue };
    for eval in &row.evaluations {
      evals.push(format!(
        "{} {} 待回{}/拟{}/人工{}/转次日{}",
        store.id, eval.platform, eval.pending, eval.drafted, eval.manual, eval.carry_next
      ));
    }
  }
  lines.push(format!(
    "评价进度：{}",
    if evals.is_empty() { "无已核对账事实".to_string() } else { evals.join("；") }
  ));
  lines.push("待拍板：无本地可核事实".to_string());

  let mut recheck: Vec<String> = Vec::new();
  if !missing.is_empty() {
    recheck.push(format!("{} 全部渠道未回", missing.join("、")));
  }
  for store in STORES {
    let Some(row) = latest.get(store.id) else { continue };
    for ch in &row.channels {
      if !ch.omission.is_empty() {
        recheck.push(format!("{} {}（{}）", store.id, ch.platform, ch.omission));
      } else if matches!(ch.entrance.as_str(), "登录失效" | "需扫码" | "受阻") {
        recheck.push(format!("{} {}（入口{}）", store.id, ch.platform, ch.entrance));
      }
    }
  }
  lines.push(format!(
    "次日复查：{}",
    if recheck.is_empty() { "无登记缺项".to_string() } else { recheck.join("；") }
  ));
  lines.join("
")
}

// Current ops denominator: six legal entities and ten store-platform routes.
// S5/S6 share the PARTYKING login and must stay serial. The historical
// five-brand nine-route roster (PARTYKING merged) is an old schedule source
// and must never silently stand in for the current ten-route list.
pub const TEN_ROUTE_COUNT: usize = 10;
pub const SIX_ENTITY_COUNT: usize = 6;
pub const LEGACY_NINE_ROUTE_COUNT: usize = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteSpec {
  pub store_id: &'static str,
  pub brand: &'static str,
  pub entity: &'static str,
  pub platform: &'static str,
  pub shared_login: Option<&'static str>,
}

pub fn ten_routes() -> Vec<RouteSpec> {
  let mut out = Vec::new();
  for store in STORES {
    for platform in store.channels {
      out.push(RouteSpec {
        store_id: store.id,
        brand: store.brand,
        entity: store.entity,
        platform,
        shared_login: store.shared_login,
      });
    }
  }
  out
}

// Old daily/advisor schedule source: five brands, PARTYKING unsplit.
pub const LEGACY_NINE_ROUTES: &[(&str, &str)] = &[
  ("苏杭汇", "抖音来客"),
  ("苏杭汇", "美团经营宝"),
  ("江南公社", "抖音来客"),
  ("江南公社", "美团经营宝"),
  ("海屿季", "抖音来客"),
  ("海屿季", "美团经营宝"),
  ("芝小官", "抖音来客"),
  ("芝小官", "美团经营宝"),
  ("PARTYKING", "抖音来客"),
];

pub fn production_schedule_buttons_enabled() -> bool {
  false
}

pub fn s5_s6_must_serialize() -> bool {
  let s5 = STORES.iter().find(|store| store.id == "S5");
  let s6 = STORES.iter().find(|store| store.id == "S6");
  match (s5, s6) {
    (Some(left), Some(right)) => {
      left.shared_login == Some("partyking")
        && right.shared_login == Some("partyking")
        && !can_run_together(left, right, false)
    }
    _ => false,
  }
}

pub fn ten_route_inventory_ok() -> bool {
  let routes = ten_routes();
  let entities = STORES.iter().map(|store| store.entity).collect::<std::collections::BTreeSet<_>>();
  routes.len() == TEN_ROUTE_COUNT
    && STORES.len() == SIX_ENTITY_COUNT
    && entities.len() == SIX_ENTITY_COUNT
    && s5_s6_must_serialize()
    && routes.iter().any(|route| route.store_id == "S5" && route.platform == "抖音来客")
    && routes.iter().any(|route| route.store_id == "S6" && route.platform == "抖音来客")
    && !routes.iter().any(|route| route.brand == "PARTYKING" && route.platform == "美团经营宝")
}

fn alias_store_id(store: &str) -> Option<&'static str> {
  match store {
    "S1" | "苏杭汇" | "昆山首创奥特莱斯店" => Some("S1"),
    "S2" | "江南公社" | "奥特莱斯店" => Some("S2"),
    "S3" | "海屿季" | "昆山奥莱店" => Some("S3"),
    "S4" | "芝小官" | "太仓华发广场店" => Some("S4"),
    "S5" | "PARTYKING星悦里" | "工业园区星悦里" => Some("S5"),
    "S6" | "PARTYKING钜潮荟" | "昆山钜潮荟" => Some("S6"),
    _ => None,
  }
}

pub fn canonical_route_key(store: &str, platform: &str) -> Option<String> {
  let store_id = alias_store_id(store)?;
  let spec = STORES.iter().find(|item| item.id == store_id)?;
  if spec.channels.contains(&platform) {
    Some(format!("{store_id}|{platform}"))
  } else {
    None
  }
}

pub fn classify_schedule_source(source: &str) -> &'static str {
  let text = source.trim();
  if text.is_empty() {
    return "unknown";
  }
  let lower = text.to_ascii_lowercase();
  if matches!(
    text,
    "ops-ten-route" | "ops_schedule" | "advisorRoutes" | "prism-ops-schedule"
  ) {
    return "current-ten";
  }
  if matches!(
    text,
    "legacy-nine"
      | "expectedChannels"
      | "advisor-schedule"
      | "prism-advisor-schedule"
      | "五店九路"
      | "九渠道"
  ) || lower.contains("advisor-schedule")
    || lower.contains("expectedchannels")
    || text.contains("五店九路")
    || text.contains("九渠道")
    || text.contains("PARTYKING合并")
  {
    return "legacy-nine";
  }
  "unknown"
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteCoverageAudit {
  pub expected: usize,
  pub present: usize,
  pub missing: Vec<String>,
  pub unexpected: Vec<String>,
  pub source_kind: &'static str,
  pub alarm: Option<String>,
}

pub fn audit_ten_route_coverage(observed: &[(&str, &str)], source: &str) -> RouteCoverageAudit {
  let expected_keys = ten_routes()
    .iter()
    .map(|route| format!("{}|{}", route.store_id, route.platform))
    .collect::<Vec<_>>();
  let mut present_keys = std::collections::BTreeSet::new();
  let mut unexpected = Vec::new();
  let mut saw_legacy_merged = false;
  for (store, platform) in observed {
    if *store == "PARTYKING" {
      saw_legacy_merged = true;
      unexpected.push(format!("{store}|{platform}"));
      continue;
    }
    match canonical_route_key(store, platform) {
      Some(key) => {
        present_keys.insert(key);
      }
      None => unexpected.push(format!("{store}|{platform}")),
    }
  }
  let missing = expected_keys
    .iter()
    .filter(|key| !present_keys.contains(*key))
    .cloned()
    .collect::<Vec<_>>();
  let source_kind = classify_schedule_source(source);
  let present = present_keys.len();
  let mut reasons = Vec::new();
  if !ten_route_inventory_ok() {
    reasons.push("现行清单不是六实体十路或 S5/S6 未串行".to_string());
  }
  if source_kind == "legacy-nine" || saw_legacy_merged {
    reasons.push("旧调度来源仍按五店九路/PARTYKING 合并口径，不得替代现行十路".to_string());
  }
  if present == LEGACY_NINE_ROUTE_COUNT && missing.len() == 1 {
    reasons.push(format!("十路漏一：缺 {}", missing.join("、")));
  } else if !missing.is_empty() {
    reasons.push(format!("十路缺项：{}", missing.join("、")));
  }
  if !unexpected.is_empty() {
    reasons.push(format!("非现行十路：{}", unexpected.join("、")));
  }
  let alarm = if reasons.is_empty() {
    None
  } else {
    Some(format!("十路清单报警：{}", reasons.join("；")))
  };
  RouteCoverageAudit {
    expected: TEN_ROUTE_COUNT,
    present,
    missing,
    unexpected,
    source_kind,
    alarm,
  }
}

pub fn is_ops_prompt(text: &str) -> bool {
  let first = text.lines().next().unwrap_or_default();
  let fixed = matches!(
    first,
    "02门店恢复探测 V1" | "02门店旁聊接入 V1" | "02门店任务 V1" | "02经营主聊接入 V1" | "02经营主聊任务 V1"
  );
  if !fixed || text.len() > 20_000 {
    return false;
  }
  if text.contains("额外授权") || text.contains("请回复顾客") || text.contains("可以发布") || text.contains("调整预算") {
    return false;
  }
  match first {
    "02门店旁聊接入 V1" => text.contains("长期事实") && text.contains("只读") && text.contains("任务号："),
    "02门店任务 V1" | "02门店恢复探测 V1" => text.contains("任务号：") && text.contains("02门店回执 V1") && text.contains("不回复顾客"),
    "02经营主聊接入 V1" => text.contains("只按折光提供的事实汇总") && text.contains("未收到的部分留空"),
    "02经营主聊任务 V1" => text.contains("事实摘要：") && text.contains("不读财务") && text.contains("没有事实的字段留空"),
    _ => false,
  }
}

#[cfg(test)]
mod coverage_fingerprint_tests {
  use super::*;

  fn summary(captured_label: &str, live: &str, needs_check: &str) -> ReceiptSummary {
    ReceiptSummary {
      task_id: format!("task-{captured_label}"),
      store_id: "S1".into(),
      complete_channels: 1,
      expected_channels: 1,
      has_negative: false,
      captured_label: captured_label.into(),
      advice: String::new(),
      channels: vec![ChannelReceipt {
        platform: "抖音来客".into(),
        live: live.into(),
        ads: "无异常".into(),
        negative: "无新增".into(),
        entrance: "可读".into(),
        platform_update: captured_label.into(),
        omission: String::new(),
      }],
      evaluations: vec![EvaluationReceipt {
        platform: "抖音来客".into(),
        pending: "2".into(),
        drafted: "1".into(),
        displayed: "0".into(),
        manual: "0".into(),
        review: "0".into(),
        needs_check: needs_check.into(),
        failed: "0".into(),
        carry_next: "0".into(),
        blocker: String::new(),
      }],
    }
  }

  #[test]
  fn f03_coverage_fingerprint_ignores_time_and_task_identity_but_not_facts() {
    let a = summary("2026-12-22T10:00:00+08:00", "未开播", "0");
    let b = summary("2026-12-22T10:10:00+08:00", "未开播", "0");
    assert_eq!(coverage_fingerprint(&[a.clone()]), coverage_fingerprint(&[b.clone()]));
    assert_ne!(coverage_digest(&[a.clone()], 0), coverage_digest(&[b.clone()], 0), "展示摘要仍可保留检查时间");

    let live_changed = summary("2026-12-22T10:10:00+08:00", "直播中", "0");
    assert_ne!(coverage_fingerprint(&[a.clone()]), coverage_fingerprint(&[live_changed]));
    let review_changed = summary("2026-12-22T10:10:00+08:00", "未开播", "2");
    assert_ne!(coverage_fingerprint(&[a]), coverage_fingerprint(&[review_changed]));
  }
}
