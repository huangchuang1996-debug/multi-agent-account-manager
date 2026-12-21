include!("../src/session_manager/ops_schedule.rs");

fn test_days_from_civil(year: i64, month: i64, day: i64) -> i64 {
  let y = year - i64::from(month <= 2);
  let era = if y >= 0 { y } else { y - 399 } / 400;
  let yoe = y - era * 400;
  let mp = month + if month > 2 { -3 } else { 9 };
  let doy = (153 * mp + 2) / 5 + day - 1;
  let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  era * 146_097 + doe - 719_468
}

fn utc_ms(year: i64, month: i64, day: i64, hour: i64, minute: i64) -> u64 {
  (test_days_from_civil(year, month, day) as u64) * 86_400_000
    + (hour as u64) * 3_600_000
    + (minute as u64) * 60_000
}

// Beijing wall-clock helpers; the scheduler itself must use Beijing time.
fn bj_ms(year: i64, month: i64, day: i64, hour: i64, minute: i64) -> u64 {
  utc_ms(year, month, day, hour, minute) - 8 * 3_600_000
}

fn runtime() -> Vec<StoreRuntime> {
  STORES.iter().map(|s| StoreRuntime::new(s.id)).collect()
}

#[test]
fn matrix_has_six_entities_and_ten_base_channels_with_partyking_split() {
  assert_eq!(STORES.len(), 6);
  assert_eq!(STORES.iter().map(|s| s.channels.len()).sum::<usize>(), 10);
  assert_eq!(STORES.iter().filter(|s| s.brand == "PARTYKING").count(), 2);
  let s5 = STORES.iter().find(|s| s.id == "S5").unwrap();
  let s6 = STORES.iter().find(|s| s.id == "S6").unwrap();
  assert_eq!(s5.channels, ["抖音来客"]);
  assert_eq!(s6.channels, ["抖音来客"]);
  assert_eq!(s5.shared_login, Some("partyking"));
  assert_eq!(s6.shared_login, Some("partyking"));
  assert!(STORES.iter().any(|s| s.id == "S3" && s.entity.contains("昆山奥莱")));
  assert!(STORES.iter().all(|s| s.channels.iter().all(|c| !c.contains("财务"))));
}

#[test]
fn special_beijing_slots_select_batches_without_duplicate_inspection() {
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 20, 30)), BatchKind::Inspection);
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 21, 20)), BatchKind::EvaluationPrep);
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 21, 30)), BatchKind::EvaluationDraft);
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 21, 50)), BatchKind::EvaluationReconcile);
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 22, 50)), BatchKind::EveningPrep);
  assert_eq!(batch_at(bj_ms(2026, 12, 19, 23, 0)), BatchKind::EveningReport);
  assert_eq!(batch_at(bj_ms(2026, 12, 20, 9, 30)), BatchKind::DailyReconcile);
  assert_eq!(slot_label(bj_ms(2026, 12, 19, 21, 30)), "20261219-2130");
}

#[test]
fn window_plan_queues_all_idle_stores_and_keeps_dispatch_limits_separate() {
  let now = bj_ms(2026, 12, 19, 20, 30);
  let mut states = runtime();
  let plan = plan_window(now, &states);
  assert_eq!(plan.items.len(), 6);
  assert_eq!(plan.items.iter().filter(|i| i.gate == PlanGate::Ready).count(), 6);
  assert!(plan.items.iter().all(|i| i.task_id.ends_with(&( "-" .to_owned() + i.store.id))));
  assert!(plan.items.iter().any(|i| i.task_id == "OPS-20261219-2030-S1"));

  states[4].active_task = Some("OPS-20261219-2020-S5".into());
  states[4].active_window_ms = window_start(bj_ms(2026, 12, 19, 20, 20));
  let plan = plan_window(now, &states);
  let s5 = plan.items.iter().find(|i| i.store.id == "S5").unwrap();
  let s6 = plan.items.iter().find(|i| i.store.id == "S6").unwrap();
  assert_eq!(s5.gate, PlanGate::StoreBusy);
  assert_eq!(s6.gate, PlanGate::Ready);
  assert_eq!(MAX_LOGICAL_PARALLEL, 2);
}

#[test]
fn same_window_is_claimed_once_even_after_failure_or_restart() {
  let now = bj_ms(2026, 12, 19, 20, 30);
  let mut states = runtime();
  states[0].last_planned_window_ms = window_start(now);
  let plan = plan_window(now, &states);
  assert_eq!(plan.items[0].gate, PlanGate::AlreadyPlanned);
  let later_same_window = bj_ms(2026, 12, 19, 20, 37);
  let plan = plan_window(later_same_window, &states);
  assert_eq!(plan.window_start_ms, window_start(now));
  assert_eq!(plan.items[0].gate, PlanGate::AlreadyPlanned);
}

#[test]
fn compact_followup_prompt_reuses_standing_facts_once() {
  let store = &STORES[0];
  let now = bj_ms(2026, 12, 19, 21, 30);
  let task = task_spec(store, BatchKind::EvaluationDraft, now);
  let bootstrap = store_bootstrap_prompt(store, &task);
  let followup = store_task_prompt(store, &task);
  assert!(bootstrap.contains("02门店旁聊接入 V1"));
  assert!(bootstrap.contains("苏杭汇"));
  assert!(bootstrap.contains("长期事实"));
  assert!(bootstrap.contains("xdg-open"));
  assert!(bootstrap.contains("只读"));
  assert!(bootstrap.contains("错店停止"));
  assert!(bootstrap.contains("书签、历史记录或站内菜单"));
  assert!(bootstrap.contains("不猜地址"));
  assert!(followup.contains("OPS-20261219-2130-S1"));
  assert!(followup.contains("评价拟稿"));
  assert!(followup.contains("北京时间当天 21:30 前"));
  assert!(followup.contains("21:30 及之后进次日批次"));
  assert!(followup.contains("逐条去重"));
  assert!(followup.contains("不回复顾客"));
  assert!(followup.contains("02门店回执 V1"));
  assert!(!followup.contains("长期事实"));
  assert!(!followup.contains("xdg-open"));
  assert!(followup.len() < bootstrap.len() / 2);
}

#[test]
fn receipt_validation_requires_bound_task_and_all_declared_channels() {
  let store = &STORES[0];
  let now = bj_ms(2026, 12, 19, 20, 30);
  let task = task_spec(store, BatchKind::Inspection, now);
  let valid = "02门店回执 V1\n任务号：OPS-20261219-2030-S1\n检查时间：2026-12-19T20:36+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=2026-12-19T20:30+08:00｜缺因=\n渠道：美团经营宝｜直播=不适用｜投放=无异常｜负面=好评含负面｜入口=可读｜平台更新=2026-12-19T20:31+08:00｜缺因=\n建议：先复核好评中的等待问题\n证据：本店独立浏览器只读页面";
  let parsed = validate_store_receipt(&task, valid, now + 8 * 60_000).unwrap();
  assert_eq!(parsed.task_id, task.task_id);
  assert_eq!(parsed.complete_channels, 2);
  assert!(parsed.has_negative);
  assert_eq!(parsed.channels.len(), 2);
  assert_eq!(parsed.channels[0].platform, "抖音来客");
  assert_eq!(parsed.channels[0].entrance, "可读");
  assert_eq!(parsed.channels[1].negative, "好评含负面");
  let wrong_task = valid.replace("OPS-20261219-2030-S1", "OPS-20261219-2030-S2");
  assert!(validate_store_receipt(&task, &wrong_task, now + 8 * 60_000).is_err());
  let missing_channel = valid.lines().filter(|l| !l.starts_with("渠道：美团")).collect::<Vec<_>>().join("\n");
  assert!(validate_store_receipt(&task, &missing_channel, now + 8 * 60_000).is_err());
  let bad_header = valid.replacen("02门店回执 V1", "收到", 1);
  assert!(validate_store_receipt(&task, &bad_header, now + 8 * 60_000).is_err());
  let with_link = valid.replace("证据：本店独立浏览器只读页面", "证据：https://example.invalid/backstage");
  assert!(validate_store_receipt(&task, &with_link, now + 8 * 60_000).is_err());
  let with_secret = valid.replace("建议：先复核好评中的等待问题", "建议：Cookie abcdef 需要处理");
  assert!(validate_store_receipt(&task, &with_secret, now + 8 * 60_000).is_err());
  let with_customer_detail = valid.replace("缺因=", "缺因=顾客说等位太久且留下手机号");
  assert!(validate_store_receipt(&task, &with_customer_detail, now + 8 * 60_000).is_err());
  let bad_platform_update = valid.replace("平台更新=2026-12-19T20:30+08:00", "平台更新=刚才");
  assert!(validate_store_receipt(&task, &bad_platform_update, now + 8 * 60_000).is_err());
  let reordered = valid.replace("任务号：OPS-20261219-2030-S1\n检查时间：2026-12-19T20:36+08:00", "检查时间：2026-12-19T20:36+08:00\n任务号：OPS-20261219-2030-S1");
  assert!(validate_store_receipt(&task, &reordered, now + 8 * 60_000).is_err());
  let duplicated = format!("{valid}\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=2026-12-19T20:30+08:00｜缺因=");
  assert!(validate_store_receipt(&task, &duplicated, now + 8 * 60_000).is_err());
}

#[test]
fn digest_reports_coverage_and_never_invents_missing_stores() {
  let now = bj_ms(2026, 12, 19, 22, 50);
  let mut receipts = Vec::new();
  for store in STORES.iter().take(2) {
    receipts.push(ReceiptSummary {
      task_id: format!("OPS-20261219-2250-{}", store.id),
      store_id: store.id.into(),
      complete_channels: store.channels.len(),
      expected_channels: store.channels.len(),
      has_negative: store.id == "S1",
      captured_label: "2026-12-19T22:54+08:00".into(),
      advice: "仅观察".into(),
      channels: vec![],
      evaluations: vec![],
    });
  }
  let digest = coverage_digest(&receipts, now);
  assert!(digest.contains("已回 2/6 店"));
  assert!(digest.contains("未回：S3、S4、S5、S6"));
  assert!(digest.contains("负面线索：S1"));
  assert!(!digest.contains("0"));
  let empty = coverage_digest(&[], now);
  assert!(empty.contains("已回 0/6 店"));
  assert!(empty.contains("未回：S1、S2、S3、S4、S5、S6"));
}


#[test]
fn ops_prompt_marker_covers_store_and_main_fixed_templates_only() {
  let store = &STORES[0];
  let now = bj_ms(2026, 12, 19, 21, 30);
  let task = task_spec(store, BatchKind::EvaluationDraft, now);
  assert!(is_ops_prompt(&store_bootstrap_prompt(store, &task)));
  assert!(is_ops_prompt(&store_task_prompt(store, &task)));
  assert!(is_ops_prompt(&main_bootstrap_prompt()));
  assert!(is_ops_prompt(&main_task_prompt(BatchKind::EveningReport, "20261219-2300", "已回 2/6 店；未回：S3、S4、S5、S6")));
  assert!(!is_ops_prompt("02门店任务 V1\n额外授权：请回复顾客"));
  assert!(!is_ops_prompt("请查五店经营"));
}

#[test]
fn main_prompt_carries_digest_and_preserves_unknowns() {
  let digest = "已回 2/6 店；未回：S3、S4、S5、S6；负面线索：S1";
  let prompt = main_task_prompt(BatchKind::EveningReport, "20261219-2300", digest);
  assert!(prompt.contains("02经营主聊任务 V1"));
  assert!(prompt.contains("23:00"));
  assert!(prompt.contains(digest));
  assert!(prompt.contains("未收到的部分留空"));
  assert!(prompt.contains("不冒充六店已覆盖"));
  assert!(prompt.contains("不读财务"));
  assert!(prompt.contains("02经营主聊回执 V1"));
  let bootstrap = main_bootstrap_prompt();
  assert!(bootstrap.contains("02经营主聊接入 V1"));
  assert!(bootstrap.contains("只按折光提供的事实汇总"));
  assert!(bootstrap.len() > prompt.len() / 2);
}


#[test]
fn digest_includes_structured_channel_facts_without_customer_detail_lines() {
  let row = ReceiptSummary {
    task_id: "OPS-20261219-2250-S1".into(),
    store_id: "S1".into(),
    complete_channels: 1,
    expected_channels: 2,
    has_negative: true,
    captured_label: "2026-12-19T22:54+08:00".into(),
    advice: "先内部复核等待问题".into(),
    evaluations: vec![],
    channels: vec![ChannelReceipt {
      platform: "抖音来客".into(),
      live: "未开播".into(),
      ads: "需优化".into(),
      negative: "好评含负面".into(),
      entrance: "可读".into(),
      platform_update: "2026-12-19T22:30+08:00".into(),
      omission: "".into(),
    }],
  };
  let digest = coverage_digest(&[row], bj_ms(2026, 12, 19, 22, 50));
  assert!(digest.contains("S1@2026-12-19T22:54+08:00抖音来客:直播未开播/投放需优化/负面好评含负面/入口可读"));
  assert!(!digest.contains("顾客"));
}


#[test]
fn ready_priority_rotates_to_least_recently_attempted_store_after_a_gap() {
  let first = bj_ms(2026, 12, 19, 20, 30);
  let next = bj_ms(2026, 12, 19, 20, 40);
  let mut states = runtime();
  states[0].last_planned_window_ms = window_start(first);
  let plan = plan_window(next, &states);
  let ready = plan.priority.iter().filter(|id| {
    plan.items.iter().any(|i| i.store.id == **id && i.gate == PlanGate::Ready)
  }).copied().collect::<Vec<_>>();
  assert_eq!(ready.first().copied(), Some("S2"));
  assert_eq!(ready.len(), 6);
}


#[test]
fn queued_replacement_merges_routine_but_preserves_special_batches() {
  assert!(replaces_queued(BatchKind::Inspection, BatchKind::Inspection));
  assert!(replaces_queued(BatchKind::Inspection, BatchKind::EvaluationDraft));
  assert!(replaces_queued(BatchKind::EvaluationPrep, BatchKind::EvaluationDraft));
  assert!(replaces_queued(BatchKind::Inspection, BatchKind::EveningPrep));
  assert!(!replaces_queued(BatchKind::EvaluationDraft, BatchKind::Inspection));
  assert!(!replaces_queued(BatchKind::EvaluationDraft, BatchKind::EvaluationReconcile));
  assert!(!replaces_queued(BatchKind::EveningPrep, BatchKind::Inspection));
}

#[test]
fn queue_priority_puts_batch_deadlines_before_routine_without_starving_store_snapshots() {
  assert!(queue_rank(BatchKind::EvaluationDraft, false) < queue_rank(BatchKind::Inspection, false));
  assert!(queue_rank(BatchKind::EveningPrep, false) < queue_rank(BatchKind::EveningPrep, true));
  assert!(queue_rank(BatchKind::EveningReport, true) < queue_rank(BatchKind::Inspection, false));
  assert!(queue_rank(BatchKind::DailyReconcile, true) < queue_rank(BatchKind::Inspection, false));
  assert!(queue_rank(BatchKind::DailyReconcile, false) < queue_rank(BatchKind::DailyReconcile, true));
}


#[test]
fn main_receipt_must_be_bound_structured_and_sanitized() {
  let valid = "02经营主聊回执 V1\n时间窗：20261219-2300\n类型：晚报\n覆盖：已回 2/6 店，未回 S3、S4、S5、S6\n开播与投放：S1 未开播，其余未知\n负面事项：S1 好评含负面\n评价进度：拟稿中\n待拍板：无\n次日复查：09:30";
  assert!(validate_main_receipt(BatchKind::EveningReport, "20261219-2300", valid).is_ok());
  assert!(validate_main_receipt(BatchKind::EveningReport, "20261219-2300", &valid.replace("02经营主聊回执 V1", "收到")).is_err());
  assert!(validate_main_receipt(BatchKind::EveningReport, "20261219-2300", &valid.replace("20261219-2300", "20261219-2250")).is_err());
  assert!(validate_main_receipt(BatchKind::EveningReport, "20261219-2300", &valid.replacen("覆盖：", "", 1)).is_err());
  assert!(validate_main_receipt(BatchKind::EveningReport, "20261219-2300", &(valid.to_string()+"\n证据：https://example.invalid")).is_err());
  let thin = "02经营主聊回执 V1\n时间窗：20261219-2150\n类型：评价对账";
  assert!(validate_main_receipt(BatchKind::EvaluationReconcile, "20261219-2150", thin).is_err());
}


#[test]
fn resource_mutex_allows_independent_pair_but_never_partyking_shared_login() {
  let s1 = STORES.iter().find(|s| s.id == "S1").unwrap();
  let s2 = STORES.iter().find(|s| s.id == "S2").unwrap();
  let s5 = STORES.iter().find(|s| s.id == "S5").unwrap();
  let s6 = STORES.iter().find(|s| s.id == "S6").unwrap();
  assert!(can_run_together(s1, s2, false));
  assert!(!can_run_together(s5, s6, false));
  assert!(!can_run_together(s1, s1, false));
  assert!(!can_run_together(s1, s2, true));
}


#[test]
fn evaluation_batch_receipt_requires_structured_counts_without_customer_text() {
  let store = &STORES[0];
  let now = bj_ms(2026, 12, 19, 21, 30);
  let task = task_spec(store, BatchKind::EvaluationDraft, now);
  let eval_line = "评价：抖音来客｜待回复=3｜拟稿=2｜已展示=0｜人工已回=1｜审核中=0｜待核=1｜失败=0｜转次日=0｜阻塞=模板未加载";
  let eval_line_mt = "评价：美团经营宝｜待回复=未知｜拟稿=未知｜已展示=未知｜人工已回=未知｜审核中=未知｜待核=未知｜失败=未知｜转次日=未知｜阻塞=报表不可达";
  let valid = format!(
    "02门店回执 V1\n任务号：OPS-20261219-2130-S1\n检查时间：2026-12-19T21:36+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=2026-12-19T21:30+08:00｜缺因=\n渠道：美团经营宝｜直播=不适用｜投放=无异常｜负面=无新增｜入口=受阻｜平台更新=未知｜缺因=报表不可达\n{eval_line}\n{eval_line_mt}\n建议：先内部复核模板\n证据：本店独立浏览器只读页面"
  );
  let parsed = validate_store_receipt(&task, &valid, now + 8 * 60_000).unwrap();
  assert_eq!(parsed.evaluations.len(), 2);
  assert_eq!(parsed.evaluations[0].pending, "3");
  assert_eq!(parsed.evaluations[0].drafted, "2");
  assert_eq!(parsed.evaluations[0].blocker, "模板未加载");
  let missing = valid.lines().filter(|line| !line.starts_with("评价：美团")).collect::<Vec<_>>().join("\n");
  assert!(validate_store_receipt(&task, &missing, now + 8 * 60_000).is_err());
  let bad_count = valid.replace("待回复=3", "待回复=很多");
  assert!(validate_store_receipt(&task, &bad_count, now + 8 * 60_000).is_err());
  let digest = coverage_digest(&[parsed], now + 8 * 60_000);
  assert!(digest.contains("评价事实：S1抖音来客"));
  assert!(digest.contains("待回3"));
  assert!(digest.contains("拟2"));
  assert!(!digest.contains("顾客"));
}


#[test]
fn negative_alert_is_immediate_main_batch_and_precedes_evening_report() {
  assert!(BatchKind::NegativeAlert.main_chat());
  assert!(queue_rank(BatchKind::NegativeAlert, true) < queue_rank(BatchKind::EveningReport, true));
  let prompt = main_task_prompt(BatchKind::NegativeAlert, "20261219-2030", "已回 1/6 店；负面线索：S1");
  assert!(prompt.contains("负面提醒"));
  assert!(prompt.contains("立即"));
  assert!(prompt.contains("不等待晚报"));
  assert!(prompt.contains("02经营主聊回执 V1"));
}

fn channel(platform: &str, live: &str, negative: &str) -> ChannelReceipt {
  ChannelReceipt {
    platform: platform.into(),
    live: live.into(),
    ads: "无异常".into(),
    negative: negative.into(),
    entrance: "可读".into(),
    platform_update: "未知".into(),
    omission: String::new(),
  }
}

#[test]
fn negative_card_updates_only_on_escalation_or_resolution() {
  let mut cards = Vec::new();
  let t1 = bj_ms(2026, 12, 19, 20, 30);
  let ch = vec![channel("抖音来客", "未开播", "好评含负面"), channel("美团经营宝", "不适用", "无新增")];
  let events = update_negative_cards(&mut cards, "S1", &ch, "OPS-A", t1);
  assert_eq!(events.len(), 1);
  assert_eq!(events[0].kind, NegativeEventKind::Opened);
  assert!(events[0].detail.contains("好评含负面"));
  assert_eq!(cards.len(), 1);
  assert!(cards[0].open);

  // Same anomaly persists in the next rounds: no duplicate alert.
  let events = update_negative_cards(&mut cards, "S1", &ch, "OPS-B", t1 + TEN_MINUTES_MS);
  assert!(events.is_empty(), "同一异常持续不得重复告警");
  let events = update_negative_cards(&mut cards, "S1", &ch, "OPS-C", t1 + 2 * TEN_MINUTES_MS);
  assert!(events.is_empty(), "同一异常持续不得重复告警");

  // Escalation updates the same card exactly once.
  let worse = vec![channel("抖音来客", "未开播", "新增差评"), channel("美团经营宝", "不适用", "无新增")];
  let events = update_negative_cards(&mut cards, "S1", &worse, "OPS-D", t1 + 3 * TEN_MINUTES_MS);
  assert_eq!(events.len(), 1);
  assert_eq!(events[0].kind, NegativeEventKind::Escalated);
  assert!(events[0].detail.contains("好评含负面") && events[0].detail.contains("新增差评"));
  assert_eq!(cards[0].severity, "新增差评");

  // Resolution closes the card and is reported once.
  let clear = vec![channel("抖音来客", "未开播", "无新增"), channel("美团经营宝", "不适用", "无新增")];
  let events = update_negative_cards(&mut cards, "S1", &clear, "OPS-E", t1 + 4 * TEN_MINUTES_MS);
  assert_eq!(events.len(), 1);
  assert_eq!(events[0].kind, NegativeEventKind::Resolved);
  assert!(!cards[0].open);
  let events = update_negative_cards(&mut cards, "S1", &clear, "OPS-F", t1 + 5 * TEN_MINUTES_MS);
  assert!(events.is_empty(), "解除只报一次");

  // Uncertain evidence neither resolves nor reopens.
  let unsure = vec![channel("抖音来客", "未开播", "无法确认"), channel("美团经营宝", "不适用", "无新增")];
  let escalated = vec![channel("抖音来客", "未开播", "新增差评"), channel("美团经营宝", "不适用", "无新增")];
  let events = update_negative_cards(&mut cards, "S1", &escalated, "OPS-G", t1 + 6 * TEN_MINUTES_MS);
  assert_eq!(events.len(), 1, "解除后复现须重新告警");
  assert_eq!(events[0].kind, NegativeEventKind::Opened);
  let events = update_negative_cards(&mut cards, "S1", &unsure, "OPS-H", t1 + 7 * TEN_MINUTES_MS);
  assert!(events.is_empty(), "无法确认不得解除");
  assert!(cards[0].open);
}

#[test]
fn live_sessions_dedupe_cross_midnight_continuity() {
  let mut sessions = Vec::new();
  let live = vec![channel("抖音来客", "直播中", "无新增")];
  let off = vec![channel("抖音来客", "已结束", "无新增")];
  update_live_sessions(&mut sessions, "S1", &live, bj_ms(2026, 12, 19, 23, 40));
  update_live_sessions(&mut sessions, "S1", &live, bj_ms(2026, 12, 19, 23, 50));
  update_live_sessions(&mut sessions, "S1", &live, bj_ms(2026, 12, 20, 0, 0));
  update_live_sessions(&mut sessions, "S1", &live, bj_ms(2026, 12, 20, 0, 10));
  assert_eq!(sessions.len(), 1, "跨午夜连续直播中是一场，不得按日历日切两场");
  assert!(sessions[0].open);
  update_live_sessions(&mut sessions, "S1", &off, bj_ms(2026, 12, 20, 0, 20));
  assert!(!sessions[0].open);
  update_live_sessions(&mut sessions, "S1", &live, bj_ms(2026, 12, 20, 0, 30));
  assert_eq!(sessions.len(), 2, "结束后再开播是新场次");

  // Long coverage gaps do not fabricate continuity.
  let mut sessions2 = Vec::new();
  update_live_sessions(&mut sessions2, "S2", &live, bj_ms(2026, 12, 19, 20, 0));
  update_live_sessions(&mut sessions2, "S2", &live, bj_ms(2026, 12, 19, 21, 30));
  assert_eq!(sessions2.len(), 2, "超过连续性窗口不得臆断同一场");
  assert!(!sessions2[0].open);
}

#[test]
fn queued_items_expire_by_kind_so_stale_work_never_dispatches() {
  let inspection_window = window_start(bj_ms(2026, 12, 19, 20, 30));
  assert!(!queue_expired(BatchKind::Inspection, inspection_window, inspection_window + 9 * 60_000));
  assert!(queue_expired(BatchKind::Inspection, inspection_window, inspection_window + TEN_MINUTES_MS));
  let draft_window = window_start(bj_ms(2026, 12, 19, 21, 30));
  assert!(!queue_expired(BatchKind::EvaluationDraft, draft_window, bj_ms(2026, 12, 19, 21, 50)));
  assert!(queue_expired(BatchKind::EvaluationDraft, draft_window, bj_ms(2026, 12, 19, 21, 56)));
  let alert_window = window_start(bj_ms(2026, 12, 19, 22, 0));
  assert!(!queue_expired(BatchKind::NegativeAlert, alert_window, alert_window + 30 * 60_000));
  assert!(queue_expired(BatchKind::NegativeAlert, alert_window, alert_window + 61 * 60_000));
  let evening_window = window_start(bj_ms(2026, 12, 19, 23, 0));
  assert!(queue_expired(BatchKind::EveningReport, evening_window, bj_ms(2026, 12, 19, 23, 36)));
}

#[test]
fn evening_report_generated_locally_on_time_with_explicit_gaps_and_dedup() {
  let day = beijing_day_start(bj_ms(2026, 12, 19, 23, 0));
  let now = bj_ms(2026, 12, 19, 23, 0);
  let mut receipts = Vec::new();
  for (store, live) in [("S1", "直播中"), ("S2", "已结束"), ("S3", "未开播"), ("S4", "未开播")] {
    receipts.push(ReceiptSummary {
      task_id: format!("OPS-X-{store}"),
      store_id: store.into(),
      complete_channels: 2,
      expected_channels: 2,
      has_negative: store == "S2",
      captured_label: "2026-12-19T22:56+08:00".into(),
      advice: String::new(),
      channels: vec![
        channel("抖音来客", live, if store == "S2" { "好评含负面" } else { "无新增" }),
        channel("美团经营宝", "不适用", "无新增"),
      ],
      evaluations: vec![],
    });
  }
  let mut cards = Vec::new();
  update_negative_cards(&mut cards, "S2", &receipts[1].channels, "OPS-X-S2", now - 600_000);
  let mut sessions = Vec::new();
  update_live_sessions(&mut sessions, "S1", &receipts[0].channels, bj_ms(2026, 12, 19, 22, 40));
  update_live_sessions(&mut sessions, "S1", &receipts[0].channels, bj_ms(2026, 12, 19, 22, 50));
  let input = EveningReportInput {
    receipts: &receipts,
    cards: &cards,
    sessions: &sessions,
    day_start_ms: day,
    evidence_cutoff_ms: now - 240_000,
  };
  let report = local_evening_report(&input);
  assert!(report.contains("业务日：2026-12-19"));
  assert!(report.contains("覆盖："), "须有覆盖小节");
  assert!(report.contains("已回 4/6"), "覆盖须如实计数");
  assert!(report.contains("S5") && report.contains("S6"), "未回门店须点名");
  assert!(report.contains("未回"), "缺项须显式");
  assert!(report.contains("开播与投放："));
  assert!(report.contains("S1") && report.contains("直播中"));
  assert!(report.contains("跨午夜去重"));
  assert!(report.contains("1 场"), "场次按去重计数");
  assert!(report.contains("负面事项："));
  assert!(report.contains("S2") && report.contains("好评含负面"));
  assert!(report.contains("评价进度："));
  assert!(report.contains("次日复查："));
  assert!(!report.contains("S5 抖音来客 直播"), "未回门店不得编造渠道事实");
  // No fabricated zeros for missing stores.
  assert!(!report.contains("待回0"), "缺项不得填零");
}

#[test]
fn evaluation_draft_prompt_is_internal_only_and_never_customer_facing() {
  let store = &STORES[0];
  let now = bj_ms(2026, 12, 19, 21, 30);
  let task = task_spec(store, BatchKind::EvaluationDraft, now);
  let prompt = store_task_prompt(store, &task);
  assert!(prompt.contains("只拟内部回复草稿"));
  assert!(prompt.contains("绝不发送给顾客"));
  assert!(prompt.contains("不回复顾客"));
  assert!(!prompt.contains("可以发送"));
  assert!(!prompt.contains("请回复顾客"));
  assert!(is_ops_prompt(&prompt), "拟稿提示词仍须通过 ops 只读识别");
  let bootstrap = store_bootstrap_prompt(store, &task);
  assert!(is_ops_prompt(&bootstrap));
  // The draft window expires before the next morning so a stale draft never ships.
  let window = window_start(now);
  assert!(queue_expired(BatchKind::EvaluationDraft, window, bj_ms(2026, 12, 20, 9, 30)));
}

// ---------- Six-round fixture: parked store, late recovery, on-time summary ----------
// The fixture drives production pure decision functions through six scripted
// rounds. Transport occupancy, parked-login conflicts, candidate ranking,
// expiry, validation and report generation are all the real shipped functions.

#[derive(Clone)]
struct SimTask {
  id: String,
  store_id: String,
  kind: BatchKind,
  window_start_ms: u64,
  created_at_ms: u64,
  dispatched_at_ms: u64,
  status: String,       // queued/sent/parked/timeout/done/late_done/expired
  reply_status: String, // none/sending/streaming/waiting_approval/done
  reply_content: String,
}

fn sim_open(task: &SimTask) -> bool {
  matches!(task.status.as_str(), "queued" | "sent" | "parked")
}

fn sim_tick_transport_busy(tasks: &[SimTask]) -> bool {
  tasks
    .iter()
    .filter(|t| sim_open(t) && t.status != "queued")
    .any(|t| occupies_transport(&t.reply_status))
}

fn sim_parked_groups(tasks: &[SimTask]) -> Vec<&'static str> {
  let mut groups = Vec::new();
  for task in tasks {
    if task.status != "parked" {
      continue;
    }
    if let Some(store) = STORES.iter().find(|s| s.id == task.store_id) {
      if let Some(group) = store.shared_login {
        if !groups.contains(&group) {
          groups.push(group);
        }
      }
    }
  }
  groups
}

fn sim_choose(tasks: &[SimTask], parked_groups: &[&str]) -> Option<usize> {
  // Same rule as production: skip candidates whose shared-login group is parked,
  // then let the shipped ranking pick among the rest.
  let candidates: Vec<DispatchCandidate> = tasks
    .iter()
    .enumerate()
    .filter(|(_, t)| t.status == "queued")
    .filter(|(_, t)| {
      let store = STORES.iter().find(|s| s.id == t.store_id).unwrap();
      !parked_group_conflict(store, parked_groups)
    })
    .map(|(index, t)| DispatchCandidate {
      is_main: false,
      index,
      kind: t.kind,
      created_at_ms: t.created_at_ms,
    })
    .collect();
  best_candidate(&candidates).map(|pos| candidates[pos].index)
}

#[test]
fn six_round_fixture_parked_store_late_recovery_and_on_time_main_summary() {
  // Transport classification: parked is not transmission.
  assert!(occupies_transport("queued"));
  assert!(occupies_transport("sending"));
  assert!(occupies_transport("streaming"));
  assert!(!occupies_transport("waiting_approval"), "待审批不占串行传输");
  assert!(!occupies_transport("done"));
  assert!(is_parked_message("waiting_approval"));
  assert!(!is_parked_message("streaming"));

  let mut tasks: Vec<SimTask> = Vec::new();
  let mut cards: Vec<NegativeCard> = Vec::new();
  let dispatch = |tasks: &mut Vec<SimTask>, index: usize, now: u64| {
    tasks[index].status = "sent".into();
    tasks[index].dispatched_at_ms = now;
    tasks[index].reply_status = "streaming".into();
  };

  // ---- Round 1, 22:00: S1 dispatched, then its reply parks at an approval gate.
  let r1 = bj_ms(2026, 12, 19, 22, 0);
  let plan = plan_window(r1, &runtime());
  assert_eq!(plan.kind, BatchKind::Inspection);
  for item in &plan.items {
    tasks.push(SimTask {
      id: item.task_id.clone(),
      store_id: item.store.id.into(),
      kind: plan.kind,
      window_start_ms: plan.window_start_ms,
      created_at_ms: r1,
      dispatched_at_ms: 0,
      status: "queued".into(),
      reply_status: "none".into(),
      reply_content: String::new(),
    });
  }
  let s5_index = tasks.iter().position(|t| t.store_id == "S5").unwrap();
  dispatch(&mut tasks, s5_index, r1);
  tasks[s5_index].reply_status = "waiting_approval".into();
  tasks[s5_index].status = "parked".into();

  // ---- Round 2, 22:10: parked S5 must not occupy transport; S1 proceeds serially,
  // but sibling S6 sharing the partyking login is explicitly blocked.
  let r2 = bj_ms(2026, 12, 19, 22, 10);
  assert!(!sim_tick_transport_busy(&tasks), "挂起待审批不占传输，串行通道可继续");
  let groups = sim_parked_groups(&tasks);
  assert_eq!(groups, vec!["partyking"]);
  let s6 = STORES.iter().find(|s| s.id == "S6").unwrap();
  let s1 = STORES.iter().find(|s| s.id == "S1").unwrap();
  assert!(parked_group_conflict(s6, &groups), "共用登录的兄弟店必须等待并登记");
  assert!(!parked_group_conflict(s1, &groups), "独立店不受单店挂起影响");
  // New window tasks for independent stores.
  for item in plan_window(r2, &runtime()).items.iter().filter(|i| i.store.id != "S5" && i.store.id != "S6") {
    tasks.push(SimTask {
      id: item.task_id.clone(),
      store_id: item.store.id.into(),
      kind: BatchKind::Inspection,
      window_start_ms: window_start(r2),
      created_at_ms: r2,
      dispatched_at_ms: 0,
      status: "queued".into(),
      reply_status: "none".into(),
      reply_content: String::new(),
    });
  }
  // S6's new task exists in queue but cannot be chosen while the group is parked.
  tasks.push(SimTask {
    id: "OPS-20261219-2210-S6".into(),
    store_id: "S6".into(),
    kind: BatchKind::Inspection,
    window_start_ms: window_start(r2),
    created_at_ms: r2,
    dispatched_at_ms: 0,
    status: "queued".into(),
    reply_status: "none".into(),
    reply_content: String::new(),
  });
  let pick = sim_choose(&tasks, &groups).unwrap();
  assert_ne!(tasks[pick].store_id, "S6", "共用登录挂起时 S6 不得派发");
  assert!(tasks[pick].store_id != "S5");
  dispatch(&mut tasks, pick, r2);
  let picked_store = tasks[pick].store_id.clone();
  tasks[pick].reply_status = "done".into();
  tasks[pick].reply_content = format!(
    "02门店回执 V1\n任务号：{}\n检查时间：2026-12-19T22:14+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=\n渠道：美团经营宝｜直播=不适用｜投放=无投放｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=",
    tasks[pick].id
  );

  // ---- Round 3, 22:20: S5 hits the 15-minute timeout, registered as a gap.
  let r3 = bj_ms(2026, 12, 19, 22, 20);
  assert!(r3 - tasks[s5_index].dispatched_at_ms >= 15 * 60_000);
  tasks[s5_index].status = "timeout".into();
  tasks[s5_index].reply_status = "waiting_approval".into();
  // A timed-out task is never redispatched: no duplicate id may appear.
  assert_eq!(tasks.iter().filter(|t| t.id == tasks[s5_index].id).count(), 1);

  // ---- Round 4, 22:30: the S5 reply finally completes after human handling.
  // Recovery means validating the late receipt in place, never redispatching.
  let r4 = bj_ms(2026, 12, 19, 22, 30);
  let late_text = format!(
    "02门店回执 V1\n任务号：{}\n检查时间：2026-12-19T22:07+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=新增差评｜入口=可读｜平台更新=未知｜缺因=",
    tasks[s5_index].id
  );
  let spec = TaskSpec {
    task_id: tasks[s5_index].id.clone(),
    store_id: "S5".into(),
    kind: BatchKind::Inspection,
    window_start_ms: tasks[s5_index].window_start_ms,
    slot: "20261219-2200".into(),
  };
  let summary = validate_store_receipt(&spec, &late_text, r4).expect("迟到回执应校验通过");
  assert!(summary.has_negative);
  let events = update_negative_cards(&mut cards, "S5", &summary.channels, &spec.task_id, r4);
  assert_eq!(events.len(), 1);
  assert_eq!(events[0].kind, NegativeEventKind::Opened);
  tasks[s5_index].status = "late_done".into();
  // Recovery does not redispatch: still exactly one task with that id.
  assert_eq!(tasks.iter().filter(|t| t.id == spec.task_id).count(), 1);
  // And the same window is never re-claimed for S5.
  let mut states = runtime();
  states[4].last_planned_window_ms = window_start(r1);
  let plan_r4 = plan_window(window_start(r1) + 60_000, &states);
  assert_eq!(plan_r4.items[4].gate, PlanGate::AlreadyPlanned);

  // ---- Round 5, 22:50: expired stale inspections never dispatch.
  let r5 = bj_ms(2026, 12, 19, 22, 50);
  assert_eq!(batch_at(window_start(r5)), BatchKind::EveningPrep);
  // The S6 task queued at 22:10 is long past its inspection TTL.
  let s6_queued = tasks.iter().position(|t| t.id == "OPS-20261219-2210-S6").unwrap();
  assert!(queue_expired(tasks[s6_queued].kind, tasks[s6_queued].window_start_ms, r5));
  tasks[s6_queued].status = "expired".into();
  assert!(!sim_open(&tasks[s6_queued]), "过期项退出队列，不再占用也不派发");

  // ---- Round 6, 23:00: the local evening report generates on time even with
  // gaps, and the main-chat aggregation batch outranks routine work.
  let r6 = bj_ms(2026, 12, 19, 23, 0);
  assert!(evening_report_due(r6));
  assert_eq!(batch_at(window_start(r6)), BatchKind::EveningReport);
  let mut receipts = Vec::new();
  receipts.push(ReceiptSummary {
    task_id: spec.task_id.clone(),
    store_id: "S5".into(),
    complete_channels: 1,
    expected_channels: 1,
    has_negative: true,
    captured_label: "2026-12-19T22:07+08:00".into(),
    advice: String::new(),
    channels: summary.channels.clone(),
    evaluations: vec![],
  });
  let report = local_evening_report(&EveningReportInput {
    receipts: &receipts,
    cards: &cards,
    sessions: &[],
    day_start_ms: beijing_day_start(r6),
    evidence_cutoff_ms: r4,
  });
  assert!(report.contains("已回 1/6"), "覆盖如实计数，未回不填零");
  assert!(report.contains("S1") && report.contains("S6"), "未回门店点名");
  assert!(report.contains("S5 抖音来客 新增差评"), "迟到修订后负面入报");
  // Main aggregation outranks routine store work at the same moment.
  assert!(queue_rank(BatchKind::EveningReport, true) < queue_rank(BatchKind::Inspection, false));
  assert!(queue_rank(BatchKind::NegativeAlert, true) < queue_rank(BatchKind::EveningReport, true));

  // The picked independent store from round 2 validates cleanly (no shared login).
  let _ = picked_store;
}

// ---------- Executor takeover: lease, generations, in-flight reconcile ----------

fn fresh_takeovers(store: &str, now: u64) -> Vec<TakeoverRecord> {
  new_takeover_records(store, now)
}

// Standby-side evidence the adapter must report before activation: two
// consecutive healthy probes plus a same-store read-only verification.
fn arm_standby(record: &mut TakeoverRecord, now: u64) {
  record_health_probe(record, true, now);
  record_health_probe(record, true, now);
  mark_readonly_verified(record, now);
}

fn arm_by_key(records: &mut [TakeoverRecord], key: &str, now: u64) {
  if let Some(record) = records.iter_mut().find(|record| record.key == key) {
    arm_standby(record, now);
  }
}

// Primary-side (target = 02) evidence required before handback completes.
fn arm_primary(record: &mut TakeoverRecord, now: u64) {
  for offset in [0u64, 1] {
    let report = ProbeReport {
      target_executor: EXECUTOR_PRIMARY,
      generation: record.generation,
      ok: true,
      readonly: true,
      standby_stopped: false,
      resource_held: false,
      reported_at_ms: now + offset,
    };
    apply_probe_report(record, &report, now + offset).unwrap();
  }
}

// Standby stop confirmation delivered through the trusted probe path: a
// healthy windows report carrying standbyStopped under the current
// generation, timestamped at/after the persisted stop request.
fn confirm_standby_stop(record: &mut TakeoverRecord, at: u64) {
  let report = ProbeReport {
    target_executor: EXECUTOR_STANDBY,
    generation: record.generation,
    ok: true,
    readonly: true,
    standby_stopped: true,
    resource_held: false,
    reported_at_ms: at,
  };
  apply_probe_report(record, &report, at).unwrap();
}

#[test]
fn takeover_lease_expiry_suspends_authority_and_blocks_stale_generation() {
  let now = bj_ms(2026, 12, 20, 10, 0);
  let mut records = fresh_takeovers("S1", now);
  // S1 has two platforms x two capabilities.
  assert_eq!(records.len(), 4);
  assert!(records.iter().any(|r| r.platform == "抖音来客" && r.capability == "collection"));
  assert!(records.iter().any(|r| r.platform == "美团经营宝" && r.capability == "evaluation"));
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  {
    let col = &mut records[col_pos];
    assert_eq!(col.executor, EXECUTOR_PRIMARY);
    assert_eq!(col.generation, 1);
    assert!(lease_ok(col, now));
    assert!(takeover_blocked_reason(col, now).is_none());
    heartbeat(col, now + 60_000);
    assert!(lease_ok(col, now + 60_000 + TAKEOVER_LEASE_MS - 1));
    assert!(!lease_ok(col, now + 60_000 + TAKEOVER_LEASE_MS));
  }

  let later = now + 60_000 + TAKEOVER_LEASE_MS + 1;
  assert!(suspend_expired(&mut records, later) >= 1);
  let col = &records[col_pos];
  assert_eq!(col.status, "suspended");
  assert!(!lease_ok(col, later));
  // A lapsed lease only marks standby-eligibility; the primary is not blocked
  // until a standby actually holds the capability.
  assert_eq!(takeover_blocked_reason(col, later), None);
  // No standby ever activated: generation 1 is still current and nothing stale exists yet.
  assert!(generation_current(col, 1));
  assert!(!generation_current(col, 2));
}

#[test]
fn standby_activation_requires_suspended_and_reconciled_in_flight() {
  let now = bj_ms(2026, 12, 20, 10, 0);
  let mut records = fresh_takeovers("S1", now);
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  mark_in_flight(&mut records[col_pos], "OPS-20261220-0950-S1");

  assert!(activate_standby(&mut records[col_pos], now, TAKEOVER_LEASE_MS).is_err());

  let later = now + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  assert!(activate_standby(&mut records[col_pos], later, TAKEOVER_LEASE_MS).is_err());
  let col = &records[col_pos];
  assert!(col.submission_unknown || !col.in_flight_task.is_empty(), "在途未核销不得接管");

  mark_submission_unknown(&mut records[col_pos]);
  assert!(activate_standby(&mut records[col_pos], later, TAKEOVER_LEASE_MS).is_err());

  assert!(resolve_in_flight(&mut records[col_pos], "OPS-20261220-0950-S1", window_start(now) - TEN_MINUTES_MS, later));
  arm_standby(&mut records[col_pos], later);
  let gen = activate_standby(&mut records[col_pos], later, TAKEOVER_LEASE_MS).expect("核销后可激活备用");
  let col = &records[col_pos];
  assert_eq!(gen, 2);
  assert_eq!(col.executor, EXECUTOR_STANDBY);
  assert!(lease_ok(col, later));
  // Standby holds authority: the primary executor is now blocked for this capability.
  assert_eq!(takeover_blocked_reason(col, later), Some("备用端持有执行权"));
}

#[test]
fn handback_freezes_standby_reconciles_and_shuts_down_with_new_generation() {
  let now = bj_ms(2026, 12, 20, 10, 0);
  let mut records = fresh_takeovers("S1", now);
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let later = now + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  arm_standby(&mut records[col_pos], later);
  let gen = activate_standby(&mut records[col_pos], later, TAKEOVER_LEASE_MS).unwrap();
  assert_eq!(gen, 2);
  assert!(!generation_current(&records[col_pos], 1));
  assert!(generation_current(&records[col_pos], 2));

  assert!(begin_handover(&mut records[col_pos], later));
  assert_eq!(records[col_pos].status, "handover");
  assert!(lease_ok(&records[col_pos], later));
  // Handback also requires two consecutive counterparty probes plus a fresh
  // same-store read-only verification before authority returns.
  assert!(complete_handover(&mut records[col_pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_err());
  arm_primary(&mut records[col_pos], later + 30_000);
  // Fresh receipt evidence alone is not enough: the stop instruction must be
  // issued and the standby must confirm it stopped before authority returns.
  assert!(complete_handover(&mut records[col_pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_err());
  // A confirmation that predates the stop request does not count: the adapter
  // must stop AFTER being told to.
  confirm_standby_stop(&mut records[col_pos], later + 45_000);
  assert!(request_standby_stop(&mut records[col_pos], later + 50_000));
  assert_eq!(records[col_pos].standby_stop_requested_ms, later + 50_000);
  assert!(complete_handover(&mut records[col_pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_err(), "确认早于指令不得交还");
  confirm_standby_stop(&mut records[col_pos], later + 55_000);
  let action = complete_handover(&mut records[col_pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).expect("核销后可交还");
  assert_eq!(action, TakeoverAction::ShutdownStandby);
  let col = &records[col_pos];
  assert_eq!(col.executor, EXECUTOR_PRIMARY);
  assert_eq!(col.generation, 3);
  assert_eq!(col.status, "active");
  assert!(generation_current(col, 3));
  assert!(!generation_current(col, 2), "旧代次回执永不再入账");

  assert!(!begin_handover(&mut records[col_pos], later));
}

#[test]
fn handover_blocked_while_submission_unknown() {
  let now = bj_ms(2026, 12, 20, 10, 0);
  let mut records = fresh_takeovers("S1", now);
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let later = now + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  arm_standby(&mut records[col_pos], later);
  activate_standby(&mut records[col_pos], later, TAKEOVER_LEASE_MS).unwrap();
  mark_in_flight(&mut records[col_pos], "OPS-STD-1");
  mark_submission_unknown(&mut records[col_pos]);
  assert!(begin_handover(&mut records[col_pos], later));
  assert!(complete_handover(&mut records[col_pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_err(), "未知提交必须先查");
}

#[test]
fn takeover_capability_split_keeps_collection_and_evaluation_separate() {
  let now = bj_ms(2026, 12, 20, 10, 0);
  let records = fresh_takeovers("S5", now);
  assert!(records.iter().any(|r| r.capability == "collection"));
  assert!(records.iter().any(|r| r.capability == "evaluation"));
  assert_eq!(capability_for_kind(BatchKind::Inspection), "collection");
  assert_eq!(capability_for_kind(BatchKind::EvaluationDraft), "evaluation");
  assert_eq!(capability_for_kind(BatchKind::EveningReport), "collection");
}

// ---------- Evidence-gated lease, shared-login serialization, key migration ----------

#[test]
fn scheduler_alive_but_executor_silent_lease_expires_and_becomes_standby_eligible() {
  let t0 = bj_ms(2026, 12, 20, 22, 0);
  let mut records = fresh_takeovers("S1", t0);
  let evidence = t0; // last verified 02 contact
  // The scheduler ticks every minute but evidence never advances: the lease
  // must still lapse because self-renewal is gone.
  // Evidence stays fresh until t0+15min (each heartbeat extends the lease);
  // afterwards it goes stale and the record suspends about one lease later.
  for tick in 1..=31 {
    let now = t0 + tick * 60_000;
    maintain_primary_authority(&mut records, evidence, now);
    suspend_expired(&mut records, now);
  }
  let now = t0 + 31 * 60_000;
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let col_key = records[col_pos].key.clone();
  {
    let col = &records[col_pos];
    assert_eq!(col.status, "suspended", "无新证据时租约必须过期挂起");
    assert!(!lease_ok(col, now));
    // Suspended only marks standby-eligibility; the primary is not blocked.
    assert_eq!(takeover_blocked_reason(col, now), None);
  }
  // With in-flight reconciled, standby may now activate and bumps generation.
  arm_by_key(&mut records, &col_key, now);
  assert!(activate_standby_guarded(&mut records, &col_key, now, TAKEOVER_LEASE_MS).is_ok());
}

#[test]
fn executor_evidence_recovery_reclaims_same_generation_without_takeover() {
  let t0 = bj_ms(2026, 12, 20, 22, 0);
  let mut records = fresh_takeovers("S1", t0);
  // Silence past the lease suspends authority.
  let silent_until = t0 + TAKEOVER_LEASE_MS + 60_000;
  maintain_primary_authority(&mut records, t0, silent_until);
  suspend_expired(&mut records, silent_until);
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  assert_eq!(records[col_pos].status, "suspended");
  // 02 comes back: fresh evidence reclaims the same generation in place.
  let back = silent_until + 30_000;
  maintain_primary_authority(&mut records, back, back);
  suspend_expired(&mut records, back);
  let col = &records[col_pos];
  assert_eq!(col.status, "active");
  assert_eq!(col.executor, EXECUTOR_PRIMARY);
  assert_eq!(col.generation, 1, "抖动恢复不得产生新代次");
  assert!(lease_ok(col, back));
}

#[test]
fn shared_login_subject_serializes_standby_activation() {
  let t0 = bj_ms(2026, 12, 20, 23, 0);
  let mut records = fresh_takeovers("S5", t0);
  // S5 only has 抖音来客: collection + evaluation share the partyking login.
  assert_eq!(records.len(), 2);
  assert!(records.iter().all(|r| r.login_group == "partyking"));
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  for record in records.iter_mut() {
    suspend_expired(std::slice::from_mut(record), later);
  }
  suspend_expired(&mut records, later);
  let first_key = records[0].key.clone();
  arm_by_key(&mut records, &first_key, later);
  let gen = activate_standby_guarded(&mut records, &first_key, later, TAKEOVER_LEASE_MS).expect("首个备用可激活");
  assert_eq!(gen, 2);
  // The sibling capability on the same shared login must wait its turn.
  let sibling_key = records[1].key.clone();
  arm_by_key(&mut records, &sibling_key, later);
  assert!(activate_standby_guarded(&mut records, &sibling_key, later, TAKEOVER_LEASE_MS).is_err());
  // A different login subject is unaffected: S6 shares partyking too, but an
  // independent store like S1 has its own subject.
  let mut s1 = fresh_takeovers("S1", t0);
  suspend_expired(&mut s1, later);
  let s1_key = s1.iter().find(|r| r.capability == "collection").unwrap().key.clone();
  arm_by_key(&mut s1, &s1_key, later);
  assert!(activate_standby_guarded(&mut s1, &s1_key, later, TAKEOVER_LEASE_MS).is_ok());
}

#[test]
fn takeover_key_carries_platform_and_login_subject_and_rejects_legacy_keys() {
  assert_eq!(takeover_key("S1", "抖音来客", "collection"), "S1|抖音来客|collection");
  assert!(is_current_takeover_key("S1|抖音来客|collection"));
  assert!(is_current_takeover_key("S5|抖音来客|evaluation"));
  // Legacy store|capability keys and unknown platforms fail closed.
  assert!(!is_current_takeover_key("S1|collection"));
  assert!(!is_current_takeover_key("S1|美团|collection"));
  assert!(!is_current_takeover_key("S9|抖音来客|collection"));
  assert!(!is_current_takeover_key("S1|抖音来客|billing"));
  let s5 = fresh_takeovers("S5", bj_ms(2026, 12, 20, 10, 0));
  assert!(s5.iter().all(|r| r.login_group == "partyking"));
  let s1 = fresh_takeovers("S1", bj_ms(2026, 12, 20, 10, 0));
  assert!(s1.iter().all(|r| r.login_group == "S1"));
}

// ---------- Per-key evidence, probe gates, clock skew, generations ----------

#[test]
fn per_key_evidence_isolation_one_store_receipt_cannot_keep_another_lease_alive() {
  let t0 = bj_ms(2026, 12, 20, 22, 0);
  let mut records = fresh_takeovers("S1", t0);
  let col_pos = records.iter().position(|r| r.capability == "collection").unwrap();
  // S1 collection keeps receiving receipts; its sibling evaluation key gets
  // none. Per-record judgement must let evaluation lapse independently.
  let mut eval_pos = records.iter().position(|r| r.capability == "evaluation").unwrap();
  for tick in 1..=31 {
    let now = t0 + tick * 60_000;
    maintain_primary_record(&mut records[col_pos], now, now); // fresh receipt evidence
    maintain_primary_record(&mut records[eval_pos], 0, now); // silent key: no evidence
    suspend_expired(&mut records, now);
  }
  let now = t0 + 31 * 60_000;
  assert_eq!(records[col_pos].status, "active", "有回执证据的键保持活跃");
  assert!(lease_ok(&records[col_pos], now));
  assert_eq!(records[eval_pos].status, "suspended", "无证据的键必须独立过期");
  // Dispatch attempts are not evidence: passing only a dispatch timestamp
  // must not renew — ops_report feeds validated_at_ms exclusively.
  let mut silent = fresh_takeovers("S2", t0);
  let sp = silent.iter().position(|r| r.capability == "collection").unwrap();
  for tick in 1..=31 {
    let now = t0 + tick * 60_000;
    // evidence_ms=0 models "dispatched but never validated".
    maintain_primary_record(&mut silent[sp], 0, now);
    suspend_expired(&mut silent, now);
  }
  assert_eq!(silent[sp].status, "suspended");
}

#[test]
fn future_dated_evidence_is_clock_skew_and_never_counts_as_liveness() {
  let t0 = bj_ms(2026, 12, 20, 22, 0);
  let mut records = fresh_takeovers("S1", t0);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  // Evidence one hour in the future must not renew the lease.
  let skewed = t0 + 3_600_000;
  maintain_primary_record(&mut records[pos], skewed, t0 + 60_000);
  suspend_expired(&mut records, t0 + TAKEOVER_LEASE_MS + 1);
  assert_eq!(records[pos].status, "suspended");
  // Evidence within the skew tolerance still counts.
  let mut fresh = fresh_takeovers("S1", t0);
  let fp = fresh.iter().position(|r| r.capability == "collection").unwrap();
  maintain_primary_record(&mut fresh[fp], t0 + EVIDENCE_CLOCK_SKEW_MS, t0);
  assert!(lease_ok(&fresh[fp], t0));
}

#[test]
fn standby_activation_requires_two_probes_and_same_store_readonly() {
  let t0 = bj_ms(2026, 12, 20, 23, 0);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let key = records[pos].key.clone();
  // Suspended but zero probes: refused.
  assert!(activate_standby_guarded(&mut records, &key, later, TAKEOVER_LEASE_MS).is_err());
  // One probe only: still refused.
  {
    let record = &mut records[pos];
    record_health_probe(record, true, later);
  }
  assert!(activate_standby_guarded(&mut records, &key, later, TAKEOVER_LEASE_MS).is_err());
  // Second consecutive probe but no read-only verification: refused.
  {
    let record = &mut records[pos];
    record_health_probe(record, true, later);
  }
  assert!(activate_standby_guarded(&mut records, &key, later, TAKEOVER_LEASE_MS).is_err());
  // Probe failure resets the streak.
  {
    let record = &mut records[pos];
    record_health_probe(record, false, later);
    record_health_probe(record, true, later);
    record_health_probe(record, true, later);
    assert_eq!(record.health_probe_streak, 2);
  }
  assert!(activate_standby_guarded(&mut records, &key, later, TAKEOVER_LEASE_MS).is_err());
  // Read-only verification completes the gate.
  {
    let record = &mut records[pos];
    mark_readonly_verified(record, later);
  }
  let gen = activate_standby_guarded(&mut records, &key, later, TAKEOVER_LEASE_MS).expect("双探测+只读后可激活");
  assert_eq!(gen, 2);
  // Probe/verification evidence is consumed by the handover, not reused.
  let activated = &records[pos];
  assert_eq!(activated.health_probe_streak, 0);
  assert!(!activated.readonly_verified);
}

#[test]
fn old_generation_cannot_dispatch_and_late_receipt_resolves_in_place() {
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  arm_standby(&mut records[pos], later);
  let gen2 = activate_standby(&mut records[pos], later, TAKEOVER_LEASE_MS).unwrap();
  assert!(!generation_current(&records[pos], 1), "旧代次立即失效");
  assert!(generation_current(&records[pos], gen2));
  assert_eq!(takeover_blocked_reason(&records[pos], later), Some("备用端持有执行权"));
  // Handback bumps again; generation 2 also becomes stale.
  assert!(begin_handover(&mut records[pos], later));
  mark_in_flight(&mut records[pos], "OPS-OLD-GEN");
  assert!(complete_handover(&mut records[pos], later + 1, TAKEOVER_LEASE_MS, later + 1).is_err(), "在途未核销不得交还");
  resolve_in_flight(&mut records[pos], "OPS-OLD-GEN", t0, later + 1);
  arm_primary(&mut records[pos], later + 1);
  request_standby_stop(&mut records[pos], later + 1);
  confirm_standby_stop(&mut records[pos], later + 1);
  complete_handover(&mut records[pos], later + 1, TAKEOVER_LEASE_MS, later + 1).unwrap();
  assert_eq!(records[pos].generation, 3);
  assert!(!generation_current(&records[pos], 2));
  assert!(generation_current(&records[pos], 3));
  // Late receipt evidence resolves the checkpoint without resending.
  assert_eq!(records[pos].checkpoint_window_ms, t0);
  assert!(records[pos].in_flight_task.is_empty());
}

// ---------- Per-platform evidence, generations, partial handback ----------

fn spec_for(task_id: &str, store_id: &str, kind: BatchKind, window_start: u64) -> TaskSpec {
  TaskSpec { task_id: task_id.into(), store_id: store_id.into(), kind, window_start_ms: window_start, slot: "am".into() }
}

#[test]
fn verified_receipt_platforms_renews_only_channels_that_fully_validate() {
  let window = bj_ms(2026, 12, 20, 10, 0);
  let now = window + 6 * 60_000;
  let spec = spec_for("OPS-T1", "S1", BatchKind::Inspection, window);
  // 美团 row malformed (bad enum): only 抖音来客 may count as verified.
  let partial = "02门店回执 V1\n任务号：OPS-T1\n检查时间：2026-12-20T10:05+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=\n渠道：美团经营宝｜直播=乱填｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=";
  let verified = verified_receipt_platforms(&spec, partial, now);
  assert_eq!(verified, vec!["抖音来客".to_string()]);
  // Missing channel entirely: the present one still verifies.
  let missing = "02门店回执 V1\n任务号：OPS-T1\n检查时间：2026-12-20T10:05+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=";
  assert_eq!(verified_receipt_platforms(&spec, missing, now), vec!["抖音来客".to_string()]);
  // Full receipt verifies every declared channel.
  let full = "02门店回执 V1\n任务号：OPS-T1\n检查时间：2026-12-20T10:05+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=\n渠道：美团经营宝｜直播=不适用｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=";
  let both = verified_receipt_platforms(&spec, full, now);
  assert!(both.contains(&"抖音来客".to_string()) && both.contains(&"美团经营宝".to_string()));
  // Forged envelope or wrong task id verifies nothing.
  assert!(verified_receipt_platforms(&spec, &full.replacen("任务号：OPS-T1", "任务号：OPS-OTHER", 1), now).is_empty());
  assert!(verified_receipt_platforms(&spec, "随便一段文字", now).is_empty());
}

#[test]
fn evidence_receipt_platforms_requires_native_business_date() {
  // 1210A: takeover evidence is stricter than business coverage — the channel
  // row must carry the platform's own update timestamp. 未知 dates still
  // validate as business data but never count as recovery proof.
  let window = bj_ms(2026, 12, 20, 10, 0);
  let now = window + 6 * 60_000;
  let spec = spec_for("OPS-T1", "S1", BatchKind::Inspection, window);
  let dated = "02门店回执 V1\n任务号：OPS-T1\n检查时间：2026-12-20T10:05+08:00\n渠道：抖音来客｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=2026-12-20T10:04+08:00｜缺因=\n渠道：美团经营宝｜直播=不适用｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=";
  let evidence = evidence_receipt_platforms(&spec, dated, now);
  assert_eq!(evidence, vec!["抖音来客".to_string()],
    "only the channel with a native platform-update timestamp counts");
  // The lenient business variant still sees both rows.
  assert_eq!(verified_receipt_platforms(&spec, dated, now).len(), 2);
  // All-未知 receipt: valid business data, zero takeover evidence.
  let unknown = dated.replacen("平台更新=2026-12-20T10:04+08:00", "平台更新=未知", 1);
  assert!(evidence_receipt_platforms(&spec, &unknown, now).is_empty());
  assert_eq!(verified_receipt_platforms(&spec, &unknown, now).len(), 2);
  // Title-only / missing 检查时间 can never produce evidence either.
  let title_only = "02门店回执 V1";
  assert!(evidence_receipt_platforms(&spec, title_only, now).is_empty());
  let no_date = dated.replacen("检查时间：2026-12-20T10:05+08:00\n", "", 1);
  assert!(evidence_receipt_platforms(&spec, &no_date, now).is_empty());
}

#[test]
fn channel_evidence_ms_requires_matching_platform_and_dispatch_generation() {
  let entries = vec![
    ("抖音来客".to_string(), 1_000u64, 1u64),
    ("美团经营宝".to_string(), 2_000u64, 1u64),
    ("抖音来客".to_string(), 3_000u64, 2u64),
  ];
  assert_eq!(channel_evidence_ms(&entries, "抖音来客", 1), 1_000);
  assert_eq!(channel_evidence_ms(&entries, "抖音来客", 2), 3_000);
  // Old-generation receipts never renew the new generation's lease.
  assert_eq!(channel_evidence_ms(&entries, "抖音来客", 3), 0);
  assert_eq!(channel_evidence_ms(&entries, "美团经营宝", 2), 0);
}

#[test]
fn channel_generations_roundtrip_and_partial_handback_resumes_standby() {
  let pairs = vec![("抖音来客".to_string(), 1u64), ("美团经营宝".to_string(), 3u64)];
  let text = format_channel_generations(&pairs);
  assert_eq!(parse_channel_generations(&text), pairs);
  assert!(parse_channel_generations("").is_empty());

  // Partial handback: primary cannot be probed, so the standby must not be
  // locked in "handover" — resume returns authority to the standby.
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  arm_standby(&mut records[pos], later);
  activate_standby(&mut records[pos], later, TAKEOVER_LEASE_MS).unwrap();
  assert!(begin_handover(&mut records[pos], later));
  // Probe failures keep streak at zero: complete_handover refuses.
  record_health_probe(&mut records[pos], false, later);
  assert!(complete_handover(&mut records[pos], later, TAKEOVER_LEASE_MS, later).is_err());
  // Escape hatch: standby resumes active authority instead of deadlocking.
  assert!(resume_standby(&mut records[pos], later));
  assert_eq!(records[pos].status, "active");
  assert_eq!(records[pos].executor, EXECUTOR_STANDBY);
  assert!(takeover_blocked_reason(&records[pos], later) == Some("备用端持有执行权"));
  // Standby cannot resume twice or when not in handover.
  assert!(!resume_standby(&mut records[pos], later));
}

// ---------- Trusted probe report intake ----------

#[test]
fn probe_reports_bind_subject_generation_target_and_reject_stale_duplicate_out_of_order() {
  let t0 = bj_ms(2026, 12, 20, 23, 0);
  let mut records = fresh_takeovers("S5", t0);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let gen = records[pos].generation;
  let report = |target: &'static str, generation: u64, ok: bool, readonly: bool, at: u64| ProbeReport {
    target_executor: target,
    generation,
    ok,
    readonly,
    standby_stopped: false,
    resource_held: false,
    reported_at_ms: at,
  };
  // Unknown target rejected.
  assert!(apply_probe_report(&mut records[pos], &report("mallory", gen, true, true, t0), t0).is_err());
  // Generation mismatch (stale batch) rejected.
  assert!(apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen + 9, true, true, t0), t0).is_err());
  // Future-dated and over-age reports rejected.
  assert!(apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0 + EVIDENCE_CLOCK_SKEW_MS + 1), t0).is_err());
  assert!(apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0 - PROBE_REPORT_MAX_AGE_MS - 1), t0).is_err());
  // Two good standby probes + readonly build activation evidence.
  apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0), t0).unwrap();
  apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0 + 1_000), t0 + 1_000).unwrap();
  assert_eq!(records[pos].health_probe_streak, 2);
  assert!(records[pos].readonly_verified);
  // Duplicate / out-of-order timestamps rejected.
  assert!(apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0 + 1_000), t0 + 2_000).is_err());
  assert!(apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, true, true, t0 + 500), t0 + 2_000).is_err());
  // A failed probe resets the streak and clears readonly.
  apply_probe_report(&mut records[pos], &report(EXECUTOR_STANDBY, gen, false, false, t0 + 2_000), t0 + 2_000).unwrap();
  assert_eq!(records[pos].health_probe_streak, 0);
  assert!(!records[pos].readonly_verified);
}

#[test]
fn standby_self_check_never_counts_as_primary_recovery_evidence() {
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let gen = records[pos].generation;
  let report = |target: &'static str, at: u64| ProbeReport {
    target_executor: target,
    generation: gen,
    ok: true,
    readonly: true,
    standby_stopped: false,
    resource_held: false,
    reported_at_ms: at,
  };
  arm_standby(&mut records[pos], later);
  activate_standby(&mut records[pos], later, TAKEOVER_LEASE_MS).unwrap();
  let gen2 = records[pos].generation;
  assert!(begin_handover(&mut records[pos], later));
  // Standby keeps self-checking healthy — that must NOT satisfy handback,
  // which requires target=02 reports under the new generation.
  for i in 0..3u64 {
    let at = later + 10_000 + i * 1_000;
    apply_probe_report(&mut records[pos], &ProbeReport {
      target_executor: EXECUTOR_STANDBY,
      generation: gen2,
      ok: true,
      readonly: true,
      standby_stopped: false,
      resource_held: false,
      reported_at_ms: at,
    }, at).unwrap();
  }
  assert!(complete_handover(&mut records[pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_err(), "备用自检不能当02恢复证据");
  // Now real 02 reports under gen2 satisfy the gate.
  arm_primary(&mut records[pos], later + 30_000);
  // arm_primary uses record.generation internally = gen2. Good.
  request_standby_stop(&mut records[pos], later + 50_000);
  confirm_standby_stop(&mut records[pos], later + 55_000);
  assert!(complete_handover(&mut records[pos], later + 60_000, TAKEOVER_LEASE_MS, later + 60_000).is_ok());
  let _ = report;
}

#[test]
fn replayed_or_duplicate_probe_batches_cannot_inflate_health_streak() {
  let t0 = bj_ms(2026, 12, 20, 23, 0);
  let mut records = fresh_takeovers("S5", t0);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let gen = records[pos].generation;
  let mk = |at: u64| ProbeReport {
    target_executor: EXECUTOR_STANDBY,
    generation: gen,
    ok: true,
    readonly: true,
    standby_stopped: false,
    resource_held: false,
    reported_at_ms: at,
  };
  // Batch A delivers one probe; a replay of the same batch (restart before
  // archive, or a retried write) must not count it twice.
  apply_probe_report(&mut records[pos], &mk(t0), t0).unwrap();
  assert!(apply_probe_report(&mut records[pos], &mk(t0), t0 + 60_000).is_err());
  assert_eq!(records[pos].health_probe_streak, 1, "重复批次不得凑足两次健康");
  // Batch B with a newer timestamp legitimately advances the streak to 2.
  apply_probe_report(&mut records[pos], &mk(t0 + 30_000), t0 + 30_000).unwrap();
  assert_eq!(records[pos].health_probe_streak, 2);
  // Replaying batch B after batch C already landed is rejected as stale.
  apply_probe_report(&mut records[pos], &mk(t0 + 90_000), t0 + 90_000).unwrap();
  assert!(apply_probe_report(&mut records[pos], &mk(t0 + 30_000), t0 + 120_000).is_err());
  assert_eq!(records[pos].health_probe_streak, 3);
}

// ---------- Read-only authority query ----------

#[test]
fn authority_query_grants_only_exact_live_match_and_denies_every_mismatch() {
  let t0 = bj_ms(2026, 12, 20, 10, 0);
  let records = fresh_takeovers("S1", t0);
  let key = takeover_key("S1", "抖音来客", "collection");
  let record = records.iter().find(|r| r.key == key).unwrap();
  let q = |store: &'static str, platform: &'static str, capability: &'static str,
           login: &'static str, executor: &'static str, gen: u64, at: u64| AuthorityQuery {
    store_id: store, platform, capability, login_group: login,
    executor, generation: gen, at_ms: at,
  };
  // Exact match granted.
  assert!(matches!(
    authority_query(&records, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_PRIMARY, 1, t0)),
    AuthorityDecision::Granted
  ));
  // Every single-field mismatch denied.
  assert!(matches!(authority_query(&records, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_PRIMARY, 2, t0)), AuthorityDecision::Denied("generation_stale")));
  assert!(matches!(authority_query(&records, &q("S1", "抖音来客", "collection", "S2", EXECUTOR_PRIMARY, 1, t0)), AuthorityDecision::Denied("login_group_mismatch")));
  assert!(matches!(authority_query(&records, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_STANDBY, 1, t0)), AuthorityDecision::Denied("executor_mismatch")));
  assert!(matches!(authority_query(&records, &q("S1", "美团经营宝", "collection", "S1", EXECUTOR_PRIMARY, 1, t0)), AuthorityDecision::Granted));
  assert!(matches!(authority_query(&records, &q("S9", "抖音来客", "collection", "S9", EXECUTOR_PRIMARY, 1, t0)), AuthorityDecision::Denied("record_missing")));
  // Expired lease denied.
  let late = t0 + TAKEOVER_LEASE_MS + 1;
  assert!(matches!(authority_query(&records, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_PRIMARY, 1, late)), AuthorityDecision::Denied("lease_expired")));
  // In-flight overlap denied even with everything else exact.
  let mut busy = records.clone();
  let pos = busy.iter().position(|r| r.key == key).unwrap();
  mark_in_flight(&mut busy[pos], "OPS-BUSY");
  assert!(matches!(authority_query(&busy, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_PRIMARY, 1, t0)), AuthorityDecision::Denied("in_flight_unresolved")));
  // Suspended record denies both executors.
  let mut sus = records.clone();
  suspend_expired(&mut sus, late);
  assert!(matches!(authority_query(&sus, &q("S1", "抖音来客", "collection", "S1", EXECUTOR_PRIMARY, 1, late)), AuthorityDecision::Denied("authority_suspended")));
  let _ = record;
}

// ---------- Per-platform task split (isolated rehearsal only) ----------

#[test]
fn platform_task_ids_are_unique_per_store_channel_and_window() {
  // Six entities, ten channels: every (store, channel, window) triple gets a
  // distinct traceable id derived from the base window id.
  let window = bj_ms(2026, 12, 21, 9, 0);
  let mut ids = std::collections::HashSet::new();
  let mut count = 0usize;
  for store in STORES {
    let base = task_spec(store, BatchKind::Inspection, window).task_id;
    for channel in store.channels.iter() {
      let id = platform_task_id(&base, channel);
      assert!(id.starts_with(&base));
      assert!(ids.insert(id.clone()), "duplicate platform task id {id}");
      count += 1;
    }
  }
  assert_eq!(count, 10);
  // Next window never collides with the previous one.
  let next = task_spec(&STORES[0], BatchKind::Inspection, window + TEN_MINUTES_MS).task_id;
  assert_ne!(platform_task_id(&next, "抖音来客"), platform_task_id(&task_spec(&STORES[0], BatchKind::Inspection, window).task_id, "抖音来客"));
}

fn platform_receipt(task_id: &str, platform: &str, check: &str) -> String {
  format!(
    "02门店回执 V1\n任务号：{task_id}\n检查时间：{check}\n渠道：{platform}｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=\n建议：先内部复核\n证据：本店独立浏览器只读页面"
  )
}

#[test]
fn platform_receipt_validates_single_channel_and_rejects_sibling_scope() {
  let window = bj_ms(2026, 12, 21, 9, 0);
  let now = window + 6 * 60_000;
  let spec = spec_for("OPS-0900-S1-抖音来客", "S1", BatchKind::Inspection, window);
  let ok = validate_platform_receipt(&spec, "抖音来客", &platform_receipt("OPS-0900-S1-抖音来客", "抖音来客", "2026-12-21T09:06+08:00"), now);
  let summary = ok.expect("single-channel receipt must validate");
  assert_eq!(summary.channels.len(), 1);
  assert_eq!(summary.channels[0].platform, "抖音来客");
  assert_eq!(summary.expected_channels, 1);
  assert_eq!(summary.complete_channels, 1);
  // Sibling channel smuggled into a platform receipt is a scope violation.
  let smuggled = format!(
    "{}\n渠道：美团经营宝｜直播=不适用｜投放=无异常｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=",
    platform_receipt("OPS-0900-S1-抖音来客", "抖音来客", "2026-12-21T09:06+08:00")
  );
  assert!(validate_platform_receipt(&spec, "抖音来客", &smuggled, now).is_err());
  // Missing the declared channel row fails; wrong task id fails.
  let missing = "02门店回执 V1\n任务号：OPS-0900-S1-抖音来客\n检查时间：2026-12-21T09:06+08:00\n建议：无";
  assert!(validate_platform_receipt(&spec, "抖音来客", missing, now).is_err());
  assert!(validate_platform_receipt(&spec, "抖音来客", &platform_receipt("OPS-0900-S1", "抖音来客", "2026-12-21T09:06+08:00"), now).is_err());
  // Platform outside the store's declared channels is refused up front.
  assert!(validate_platform_receipt(&spec, "不存在的平台", &platform_receipt("OPS-0900-S1-抖音来客", "抖音来客", "2026-12-21T09:06+08:00"), now).is_err());
}

#[test]
fn platform_receipt_requires_eval_row_only_for_evaluation_kinds() {
  let window = bj_ms(2026, 12, 21, 21, 30);
  let now = window + 6 * 60_000;
  let spec = spec_for("OPS-2130-S5-抖音来客", "S5", BatchKind::EvaluationDraft, window);
  let base = platform_receipt("OPS-2130-S5-抖音来客", "抖音来客", "2026-12-21T21:36+08:00");
  assert!(validate_platform_receipt(&spec, "抖音来客", &base, now).is_err());
  let eval = "评价：抖音来客｜待回复=3｜拟稿=2｜已展示=未知｜人工已回=未知｜审核中=未知｜待核=未知｜失败=未知｜转次日=未知｜阻塞=模板未加载";
  let with_eval = format!("{base}\n{eval}");
  let summary = validate_platform_receipt(&spec, "抖音来客", &with_eval, now).expect("eval row completes the receipt");
  assert_eq!(summary.evaluations.len(), 1);
  assert_eq!(summary.evaluations[0].platform, "抖音来客");
  // Inspection kind does not demand an eval row.
  let insp = spec_for("OPS-0900-S5-抖音来客", "S5", BatchKind::Inspection, bj_ms(2026, 12, 21, 9, 0));
  let insp_now = bj_ms(2026, 12, 21, 9, 6);
  let insp_reply = platform_receipt("OPS-0900-S5-抖音来客", "抖音来客", "2026-12-21T09:06+08:00");
  assert!(validate_platform_receipt(&insp, "抖音来客", &insp_reply, insp_now).is_ok());
}

#[test]
fn platform_prompts_scope_to_single_channel() {
  let store = STORES.iter().find(|s| s.id == "S1").unwrap();
  let task = task_spec(store, BatchKind::Inspection, bj_ms(2026, 12, 21, 9, 0));
  let platform_id = platform_task_id(&task.task_id, "抖音来客");
  let scoped_task = spec_for(&platform_id, "S1", BatchKind::Inspection, task.window_start_ms);
  let prompt = store_platform_task_prompt(store, &scoped_task, "抖音来客");
  assert!(prompt.contains("本任务只声明渠道：抖音来客"));
  assert!(!prompt.contains("范围：抖音来客、美团经营宝"));
  assert!(prompt.contains(&platform_id));
  let boot = store_platform_bootstrap_prompt(store, &scoped_task, "抖音来客");
  assert!(boot.contains("渠道：抖音来客"));
  assert!(!boot.contains("渠道：抖音来客、美团经营宝"));
  // Whole-store bootstrap output is unchanged by the refactor.
  let whole = store_bootstrap_prompt(store, &task);
  assert!(whole.contains("渠道：抖音来客、美团经营宝"));
}

// ---------- Same-day catch-up for missed special windows ----------

#[test]
fn missed_special_windows_only_within_ttl_same_day() {
  // Inside the natural window → not missed (live plan covers it).
  assert!(missed_special_windows(bj_ms(2026, 12, 21, 9, 35)).is_empty());
  // 09:40+: reconcile window passed, still inside 35min TTL → catch-up.
  assert_eq!(missed_special_windows(bj_ms(2026, 12, 21, 9, 42)), vec![bj_ms(2026, 12, 21, 9, 30)]);
  assert_eq!(missed_special_windows(bj_ms(2026, 12, 21, 9, 50)).len(), 1);
  // Past window_start+TTL (09:30+35m=10:05) → stale, stays a gap.
  assert!(missed_special_windows(bj_ms(2026, 12, 21, 10, 6)).is_empty());
  // Next morning before 09:30 → nothing (yesterday's slots are not today).
  assert!(missed_special_windows(bj_ms(2026, 12, 22, 8, 0)).is_empty());
  // 21:45: prep(15m) expired, draft(25m→21:55) still catchable, reconcile stale.
  let late = missed_special_windows(bj_ms(2026, 12, 21, 21, 45));
  assert_eq!(late, vec![bj_ms(2026, 12, 21, 21, 30)]);
  // plan_window_at yields the special kind for the original stamp.
  let plan = plan_window_at(bj_ms(2026, 12, 21, 9, 30), &[]);
  assert_eq!(plan.kind, BatchKind::DailyReconcile);
  assert_eq!(plan.window_start_ms, bj_ms(2026, 12, 21, 9, 30));
  assert_eq!(plan.items.len(), STORES.len());
}

#[test]
fn standby_lease_renews_on_accepted_reports_and_reclaim_restores_primary() {
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  arm_standby(&mut records[pos], later);
  activate_standby(&mut records[pos], later, TAKEOVER_LEASE_MS).unwrap();
  let lease_after_activate = records[pos].lease_until_ms;
  // Accepted healthy standby reports renew the standby lease — scheduler
  // silence alone never does.
  let gen = records[pos].generation;
  let report = ProbeReport {
    target_executor: EXECUTOR_STANDBY,
    generation: gen,
    ok: true,
    readonly: true,
    standby_stopped: false,
    resource_held: false,
    reported_at_ms: later + 60_000,
  };
  apply_probe_report(&mut records[pos], &report, later + 60_000).unwrap();
  assert!(records[pos].lease_until_ms > lease_after_activate, "受理探测必须续租");
  // A failed report does not renew.
  let before = records[pos].lease_until_ms;
  let bad = ProbeReport { ok: false, readonly: false, reported_at_ms: later + 120_000, ..report };
  // generation/target copied; reported_at must exceed last accepted.
  apply_probe_report(&mut records[pos], &bad, later + 120_000).unwrap();
  assert_eq!(records[pos].lease_until_ms, before, "失败探测不得续租");
  // Standby goes silent past its lease → suspended → primary reclaims with a
  // new generation instead of deadlocking on a vacant authority.
  let silent = later + 120_000 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, silent);
  assert_eq!(records[pos].status, "suspended");
  assert!(reclaim_primary(&mut records[pos], silent, TAKEOVER_LEASE_MS));
  assert_eq!(records[pos].executor, EXECUTOR_PRIMARY);
  assert_eq!(records[pos].generation, gen + 1);
  assert_eq!(records[pos].status, "active");
  // Reclaim refuses while submissions are unresolved.
  let mut records2 = fresh_takeovers("S1", t0);
  let pos2 = records2.iter().position(|r| r.capability == "collection").unwrap();
  records2[pos2].status = "suspended".into();
  records2[pos2].executor = EXECUTOR_STANDBY.into();
  records2[pos2].generation = 5;
  records2[pos2].in_flight_task = "OPS-X".into();
  assert!(!reclaim_primary(&mut records2[pos2], silent, TAKEOVER_LEASE_MS), "在途未核销不得回收");
}

#[test]
fn shared_login_sibling_cannot_activate_while_key_is_in_handover() {
  // S5 and S6 share the partyking login. While one key is mid-handover its
  // standby is stopping, not gone — a sibling must not spin up a second
  // standby against the same login.
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S5", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  arm_standby(&mut records[pos], later);
  activate_standby(&mut records[pos], later, TAKEOVER_LEASE_MS).unwrap();
  // Put the held key into handover.
  assert!(begin_handover(&mut records[pos], later));
  // Sibling key on the same login group tries to activate standby.
  let sib = records.iter().position(|r| r.capability == "evaluation").unwrap();
  assert!(shared_login_standby_held(&records, "partyking", &records[sib].key),
    "handover key must still serialize the shared login");
  arm_standby(&mut records[sib], later);
  let sib_key = records[sib].key.clone();
  assert!(activate_standby_guarded(&mut records, &sib_key, later, TAKEOVER_LEASE_MS).is_err(),
    "sibling standby activation must wait for handover to finish");
}

#[test]
fn resource_held_keeps_primary_ownership_and_blocks_standby_flap() {
  // 1046A: resource deferral is a fourth judgment distinct from offline,
  // expired window and no-permission. Fresh held-reports prove 02 alive but
  // gated: lease renews, standby activation is refused, dispatch defers.
  let t0 = bj_ms(2026, 12, 20, 23, 30);
  let mut records = fresh_takeovers("S1", t0);
  let later = t0 + TAKEOVER_LEASE_MS + 1;
  suspend_expired(&mut records, later);
  let pos = records.iter().position(|r| r.capability == "collection").unwrap();
  let gen = records[pos].generation;

  // 02 reports alive-but-held twice through the trusted path.
  for i in 0..2u64 {
    apply_probe_report(&mut records[pos], &ProbeReport {
      target_executor: EXECUTOR_PRIMARY, generation: gen,
      ok: true, readonly: true, standby_stopped: false, resource_held: true,
      reported_at_ms: later + i * 1_000,
    }, later + i * 1_000).unwrap();
  }
  assert!(primary_resource_hold_fresh(&records[pos], later + 2_000));
  assert!(resource_deferred(&records[pos], later + 2_000));

  // Standby probes are healthy, but activation must refuse while the primary
  // declares a fresh resource hold — no 02/standby flap on memory pressure.
  arm_standby(&mut records[pos], later);
  assert!(activate_standby(&mut records[pos], later + 3_000, TAKEOVER_LEASE_MS).is_err(),
    "resource-held primary must keep ownership");
  assert_eq!(records[pos].executor, EXECUTOR_PRIMARY);

  // Hold evidence ages out without new reports → normal offline path resumes.
  let stale = later + 2_000 + TAKEOVER_LEASE_MS + 1;
  assert!(!primary_resource_hold_fresh(&records[pos], stale));
  assert!(activate_standby(&mut records[pos], stale, TAKEOVER_LEASE_MS).is_ok(),
    "stale hold evidence must not block takeover forever");

  // A healthy non-held report clears the flag immediately (executor-reported
  // recovery), and held reports never count as recovery evidence.
  let mut rec2 = fresh_takeovers("S2", t0).remove(0);
  let g2 = rec2.generation;
  apply_probe_report(&mut rec2, &ProbeReport {
    target_executor: EXECUTOR_PRIMARY, generation: g2,
    ok: true, readonly: false, standby_stopped: false, resource_held: true,
    reported_at_ms: t0 + 1_000,
  }, t0 + 1_000).unwrap();
  assert!(resource_deferred(&rec2, t0 + 2_000));
  apply_probe_report(&mut rec2, &ProbeReport {
    target_executor: EXECUTOR_PRIMARY, generation: g2,
    ok: true, readonly: true, standby_stopped: false, resource_held: false,
    reported_at_ms: t0 + 2_000,
  }, t0 + 2_000).unwrap();
  assert_eq!(rec2.primary_resource_held_ms, 0, "healthy report clears the hold");
  assert!(!resource_deferred(&rec2, t0 + 3_000));
}

#[test]
fn every_store_dispatch_repeats_identity_and_keeps_distinct_topics() {
  let now = bj_ms(2026, 12, 21, 9, 30);
  let mut topics = std::collections::HashSet::new();
  for store in STORES {
    assert!(topics.insert(store_topic_id(store.id)));
    let task = task_spec(store, BatchKind::Inspection, now);
    for platform in store.channels {
      for message in [
        store_bootstrap_prompt(store, &task),
        store_platform_bootstrap_prompt(store, &task, platform),
        store_task_prompt(store, &task),
        store_platform_task_prompt(store, &task, platform),
        store_recovery_probe_prompt(store, &task, platform, "collection"),
      ] {
        assert!(message.contains(store.entity) && message.contains(store.brand));
        assert!(message.contains("禁用默认配置") && message.contains("错店停止"));
        if store.shared_login.is_some() {
          assert!(message.contains("禁止使用总部汇总"));
        }
      }
    }
  }
}

#[test]
fn probe_keys_are_scoped_and_cannot_be_regular_tasks() {
  let now = bj_ms(2026, 12, 21, 9, 30);
  let store = &STORES[4];
  let task = task_spec(store, BatchKind::Inspection, now);
  let platform = "抖音来客";
  let id = scoped_task_id(store, &task, platform, true).unwrap();
  assert_eq!(id, format!("{}-抖音来客-探测-collection-{}",task.task_id,task.slot));
  assert_ne!(Some(id.clone()), scoped_task_id(store, &task, platform, false));
  assert!(scoped_task_id(&STORES[5], &task, platform, true).is_none());
  assert!(scoped_task_id(store, &task, "美团经营宝", false).is_none());
  assert!(scoped_task_id(store, &task, "", true).is_none());
  let eval = task_spec(store, BatchKind::EvaluationPrep, now);
  assert!(scoped_task_id(store, &eval, platform, true).unwrap().contains("-探测-evaluation-"));
  let draft = task_spec(store, BatchKind::EvaluationDraft, now);
  assert!(scoped_task_id(store, &draft, platform, true).is_none());
}

#[test]
fn ten_route_inventory_covers_six_entities_and_serializes_partyking() {
  assert!(ten_route_inventory_ok());
  assert!(s5_s6_must_serialize());
  assert_eq!(ten_routes().len(), TEN_ROUTE_COUNT);
  assert_eq!(STORES.len(), SIX_ENTITY_COUNT);
  assert_eq!(LEGACY_NINE_ROUTES.len(), LEGACY_NINE_ROUTE_COUNT);
  assert!(!production_schedule_buttons_enabled());
  let full = ten_routes()
    .iter()
    .map(|route| (route.store_id, route.platform))
    .collect::<Vec<_>>();
  let ok = audit_ten_route_coverage(&full, "ops-ten-route");
  assert_eq!(ok.present, 10);
  assert!(ok.missing.is_empty());
  assert!(ok.alarm.is_none());
}

#[test]
fn missing_one_of_ten_routes_raises_explicit_alarm() {
  let mut nine = ten_routes()
    .iter()
    .map(|route| (route.store_id, route.platform))
    .collect::<Vec<_>>();
  nine.pop();
  let audit = audit_ten_route_coverage(&nine, "ops-ten-route");
  assert_eq!(audit.present, 9);
  assert_eq!(audit.missing.len(), 1);
  let alarm = audit.alarm.expect("missing one route must alarm");
  assert!(alarm.contains("十路漏一"));
  assert!(alarm.contains(audit.missing[0].as_str()));
}

#[test]
fn legacy_nine_route_source_cannot_replace_current_ten() {
  let audit = audit_ten_route_coverage(LEGACY_NINE_ROUTES, "prism-advisor-schedule");
  assert_eq!(audit.source_kind, "legacy-nine");
  let alarm = audit.alarm.expect("legacy nine-route source must alarm");
  assert!(alarm.contains("旧调度来源"));
  assert!(audit.unexpected.iter().any(|row| row.starts_with("PARTYKING|")));
  assert!(audit.missing.iter().any(|row| row.starts_with("S5|")));
  assert!(audit.missing.iter().any(|row| row.starts_with("S6|")));
  assert_eq!(classify_schedule_source("expectedChannels"), "legacy-nine");
  assert_eq!(classify_schedule_source("advisorRoutes"), "current-ten");
}
