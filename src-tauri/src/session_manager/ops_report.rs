use super::ops_schedule as sched;
use super::*;
use serde_json::{json, Value};

const STATE_FILE: &str = "prism-ops-schedule-v1.json";
const MAIN_ID: &str = "S0";
const ACTIVE_TIMEOUT_MS: u64 = 15 * 60_000;
const DIGEST_LOOKBACK_MS: u64 = 20 * 3_600_000;
// The current Muse side-chat protocol has a per-account transport lock. Keep
// six isolated contexts, but do not pretend they are six cloud computers.
const ACTUAL_PARALLELISM: usize = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsChannelFact {
  platform: String,
  live: String,
  ads: String,
  negative: String,
  entrance: String,
  platform_update: String,
  omission: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsEvaluationFact {
  platform: String,
  pending: String,
  drafted: String,
  displayed: String,
  manual: String,
  review: String,
  needs_check: String,
  failed: String,
  carry_next: String,
  blocker: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsChannelEvidence {
  platform: String,
  validated_at_ms: u64,
  generation: u64,
  // Task whose validated receipt produced this evidence — the audit trail
  // for recovery judgments (which receipt proved this channel alive).
  #[serde(default)]
  task_id: String,
  #[serde(default)]
  attempt: u32,
  #[serde(default)]
  receipt_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsReceiptTrack {
  #[serde(default, skip_serializing_if = "Option::is_none")]
  member_key: Option<AccountKey>,
  #[serde(default)]
  target: String,
  #[serde(default)]
  attempt: u32,
  #[serde(default)]
  generation: u64,
  #[serde(default)]
  success_attempt: u32,
  #[serde(default)]
  success_generation: u64,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  receipt_ids: Vec<String>,
}

impl OpsReceiptTrack {
  fn rank(&self) -> (u64, u32) {
    (self.generation, self.attempt)
  }

  fn success_rank(&self) -> (u64, u32) {
    (self.success_generation, self.success_attempt)
  }

  fn has_receipt(&self, binding: &crate::storage::ChatReceiptBinding) -> bool {
    let key = binding.receipt_key();
    self.receipt_ids.iter().any(|seen| seen == &key)
  }

  fn note_terminal(&mut self, binding: &crate::storage::ChatReceiptBinding) {
    let key = binding.receipt_key();
    if !self.receipt_ids.iter().any(|seen| seen == &key) {
      self.receipt_ids.push(key);
      if self.receipt_ids.len() > 64 {
        let excess = self.receipt_ids.len() - 64;
        self.receipt_ids.drain(0..excess);
      }
    }
    if binding.rank() >= self.rank() {
      self.generation = binding.generation;
      self.attempt = binding.attempt;
    }
  }

  fn note_success(&mut self, binding: &crate::storage::ChatReceiptBinding) {
    if binding.rank() >= self.success_rank() {
      self.success_generation = binding.generation;
      self.success_attempt = binding.attempt;
    }
  }

  fn success_is_stale(&self, binding: &crate::storage::ChatReceiptBinding) -> bool {
    self.success_attempt > 0 && binding.rank() < self.success_rank()
  }

  fn failure_is_stale(&self, binding: &crate::storage::ChatReceiptBinding) -> bool {
    self.success_attempt > 0 && binding.rank() <= self.success_rank()
  }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsTask {
  id: String,
  store_id: String,
  // Empty = legacy whole-store task covering every channel. Non-empty =
  // single-platform task (split mode only); its id is
  // platform_task_id(base, platform) so receipts stay traceable.
  #[serde(default)]
  platform: String,
  kind: String,
  window_start_ms: u64,
  slot: String,
  created_at_ms: u64,
  #[serde(default)]
  dispatched_at_ms: u64,
  topic_id: String,
  request_id: String,
  reply_id: String,
  status: String,
  #[serde(default)]
  error: String,
  #[serde(default)]
  complete_channels: usize,
  #[serde(default)]
  expected_channels: usize,
  #[serde(default)]
  has_negative: bool,
  #[serde(default)]
  captured_label: String,
  #[serde(default)]
  advice: String,
  #[serde(default)]
  channels: Vec<OpsChannelFact>,
  #[serde(default)]
  evaluations: Vec<OpsEvaluationFact>,
  #[serde(default)]
  validated_at_ms: u64,
  #[serde(default)]
  generation: u64,
  #[serde(default)]
  channel_generations: String,
  #[serde(default)]
  channel_evidence: Vec<OpsChannelEvidence>,
  #[serde(default)]
  receipt: OpsReceiptTrack,
  // Recovery probe tasks are read-only authority checks dispatched to 02
  // while the standby holds the channel. Their receipts feed takeover
  // evidence only — never ops coverage, digests, negative cards or live
  // sessions — so a probe can never masquerade as collected business data.
  #[serde(default)]
  probe_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsNegativeCard {
  key: String,
  store_id: String,
  platform: String,
  severity: String,
  open: bool,
  opened_task: String,
  opened_at_ms: u64,
  last_task: String,
  updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsLiveSession {
  key: String,
  store_id: String,
  platform: String,
  started_window_ms: u64,
  last_seen_ms: u64,
  open: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsTakeover {
  key: String,
  store_id: String,
  #[serde(default)]
  platform: String,
  capability: String,
  #[serde(default)]
  login_group: String,
  #[serde(default)]
  health_probe_streak: u8,
  #[serde(default)]
  readonly_verified: bool,
  #[serde(default)]
  primary_probe_streak: u8,
  #[serde(default)]
  primary_readonly_verified: bool,
  #[serde(default)]
  primary_resource_held_ms: u64,
  #[serde(default)]
  last_standby_report_ms: u64,
  #[serde(default)]
  last_primary_report_ms: u64,
  #[serde(default)]
  standby_stop_requested_ms: u64,
  #[serde(default)]
  standby_stopped_confirmed_ms: u64,
  #[serde(default)]
  handover_started_ms: u64,
  executor: String,
  #[serde(default)]
  primary_executor: String,
  #[serde(default)]
  standby_executor: String,
  generation: u64,
  lease_until_ms: u64,
  status: String,
  checkpoint_window_ms: u64,
  in_flight_task: String,
  submission_unknown: bool,
  updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsEveningReport {
  day_start_ms: u64,
  generated_at_ms: u64,
  revised_at_ms: u64,
  revisions: u32,
  text: String,
  missing_stores: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsMainBatch {
  kind: String,
  #[serde(default)]
  source_task_id: String,
  #[serde(default)]
  alert_key: String,
  #[serde(default)]
  event_detail: String,
  window_start_ms: u64,
  slot: String,
  created_at_ms: u64,
  #[serde(default)]
  dispatched_at_ms: u64,
  topic_id: String,
  request_id: String,
  reply_id: String,
  status: String,
  #[serde(default)]
  error: String,
  #[serde(default)]
  digest: String,
  // F03 unchanged_no_model_call 的稳定比较键：只含经营事实，不含检查时间/任务号。
  // 旧持久化行缺省为空，下一轮会如实调用一次模型并补齐指纹。
  #[serde(default)]
  fact_fingerprint: String,
  #[serde(default)]
  receipt: OpsReceiptTrack,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsState {
  // Bind once on explicit enrollment. Empty means the original single-seat deployment.
  #[serde(default)]
  store_seats: std::collections::BTreeMap<String, String>,
  version: u32,
  enabled: bool,
  account: String,
  created_at_ms: u64,
  updated_at_ms: u64,
  #[serde(default)]
  topics: std::collections::BTreeMap<String, String>,
  #[serde(default)]
  tasks: Vec<OpsTask>,
  #[serde(default)]
  main_batches: Vec<OpsMainBatch>,
  #[serde(default)]
  negative_cards: Vec<OpsNegativeCard>,
  #[serde(default)]
  live_sessions: Vec<OpsLiveSession>,
  #[serde(default)]
  evening_reports: Vec<OpsEveningReport>,
  #[serde(default)]
  takeovers: Vec<OpsTakeover>,
  #[serde(default)]
  probe_batches_done: Vec<String>,
  // Per-platform task split is opt-in (isolated rehearsal only). When false
  // every queued task keeps the legacy whole-store shape and behavior.
  #[serde(default)]
  split_platform_tasks: bool,
  #[serde(default)]
  last_tick_ms: u64,
}

impl OpsState {
  fn new(account: &str, now: u64) -> Self {
    Self {
      version: 1,
      enabled: true,
      store_seats: Default::default(),
      account: account.to_string(),
      created_at_ms: now,
      updated_at_ms: now,
      topics: Default::default(),
      tasks: vec![],
      main_batches: vec![],
      negative_cards: vec![],
      live_sessions: vec![],
      evening_reports: vec![],
      takeovers: vec![],
      probe_batches_done: vec![],
      split_platform_tasks: false,
      last_tick_ms: 0,
    }
  }
}

fn kind_key(kind: sched::BatchKind) -> &'static str {
  match kind {
    sched::BatchKind::NegativeAlert => "negative_alert",
    sched::BatchKind::Inspection => "inspection",
    sched::BatchKind::EvaluationPrep => "evaluation_prep",
    sched::BatchKind::EvaluationDraft => "evaluation_draft",
    sched::BatchKind::EvaluationReconcile => "evaluation_reconcile",
    sched::BatchKind::EveningPrep => "evening_prep",
    sched::BatchKind::EveningReport => "evening_report",
    sched::BatchKind::DailyReconcile => "daily_reconcile",
  }
}

fn state_path(directory: &Path) -> PathBuf {
  directory.join(STATE_FILE)
}

// Cross-process exclusion for the load→mutate→save window. The in-process
// OPS_TICK_LOCK and inner mutex cannot stop a second App instance; an OS
// advisory lock on a single persistent file can. try_lock maps to flock /
// LockFileEx: contention returns Busy, and the kernel releases the lock
// automatically when the holder exits or crashes — liveness is never
// inferred from file age or content, so a live holder can never be
// displaced and a dead one never blocks. Exactly one lock file exists per
// state directory; it is never renamed, archived or deleted, so nothing
// accumulates. save_state's tmp+rename already guarantees readers never
// see a partial file.
const STATE_LOCK_FILE: &str = "prism-ops-schedule.lock";

enum StateLockAcquire {
  Held(OpsStateLock),
  Busy,
}

struct OpsStateLock {
  file: std::fs::File,
}

impl OpsStateLock {
  fn acquire(directory: &Path, now: u64) -> Result<StateLockAcquire, String> {
    let path = directory.join(STATE_LOCK_FILE);
    let mut file = std::fs::OpenOptions::new()
      .read(true)
      .write(true)
      .create(true)
      .truncate(false)
      .open(&path)
      .map_err(|_| "无法打开六店巡检互斥锁".to_string())?;
    match file.try_lock() {
      Ok(()) => {
        // Best-effort metadata for operators; never used for decisions.
        use std::io::{Seek, SeekFrom, Write};
        let _ = file.set_len(0);
        let _ = file.seek(SeekFrom::Start(0));
        let _ = writeln!(
          file,
          "{}",
          json!({ "pid": std::process::id(), "startedAtMs": now })
        );
        Ok(StateLockAcquire::Held(OpsStateLock { file }))
      }
      Err(std::fs::TryLockError::WouldBlock) => Ok(StateLockAcquire::Busy),
      Err(_) => Err("六店巡检互斥锁状态读取失败".into()),
    }
  }
}

impl Drop for OpsStateLock {
  fn drop(&mut self) {
    // Closing the file releases the OS lock; the single lock file stays in
    // place for the next holder — nothing to clean up, nothing accumulates.
    let _ = self.file.unlock();
  }
}

fn load_state(path: &Path) -> Result<Option<OpsState>, String> {
  let data = match std::fs::read(path) {
    Ok(data) => data,
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
    Err(_) => return Err("无法读取六店巡检登记".into()),
  };
  let mut state: OpsState = serde_json::from_slice(&data).map_err(|_| "六店巡检登记异常，请关闭后重新启用")?;
  if state.version != 1 {
    return Err("六店巡检登记版本不符，请关闭后重新启用".into());
  }
  // Isolated-rehearsal opt-in only: PRISM_OPS_SPLIT_PLATFORM=1 enables
  // per-platform task splitting for THIS process. The env var is the single
  // source of truth on every load — unsetting it or restarting without it
  // withdraws the rehearsal even if an older state file persisted true, so
  // the switch can never stay enabled by accident.
  state.split_platform_tasks = std::env::var("PRISM_OPS_SPLIT_PLATFORM").ok().as_deref() == Some("1");
  Ok(Some(state))
}

fn save_state(path: &Path, state: &OpsState) -> Result<(), String> {
  use std::io::Write;
  let tmp = path.with_extension(format!("tmp-{}", Uuid::new_v4()));
  let mut file = std::fs::OpenOptions::new()
    .create_new(true)
    .write(true)
    .open(&tmp)
    .map_err(|_| "无法创建六店巡检登记")?;
  let payload = serde_json::to_vec(state).map_err(|_| "无法生成六店巡检登记")?;
  file
    .write_all(&payload)
    .and_then(|_| file.sync_all())
    .map_err(|_| "无法保存六店巡检登记")?;
  drop(file);
  std::fs::rename(&tmp, path).map_err(|_| "无法更新六店巡检登记".to_string())
}

/// H49 隔离验收专用纯读路径已由 A 分支 `ops_authority`/`sched::authority_query`
/// 承接(精确核权+显式拒绝);编排器 A 段直接对虚构快照调 authority_query。

fn active_message(status: GroupReplyStatus) -> bool {
  matches!(
    status,
    GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming | GroupReplyStatus::WaitingApproval
  )
}

fn active_task(status: &str) -> bool {
  matches!(status, "sent" | "waiting" | "parked")
}

fn queued_task(status: &str) -> bool {
  status == "queued"
}

fn open_task(status: &str) -> bool {
  active_task(status) || queued_task(status)
}

fn done_task(status: &str) -> bool {
  matches!(status, "done" | "late_done")
}

fn parse_kind(value: &str) -> sched::BatchKind {
  match value {
    "negative_alert" => sched::BatchKind::NegativeAlert,
    "evaluation_prep" => sched::BatchKind::EvaluationPrep,
    "evaluation_draft" => sched::BatchKind::EvaluationDraft,
    "evaluation_reconcile" => sched::BatchKind::EvaluationReconcile,
    "evening_prep" => sched::BatchKind::EveningPrep,
    "evening_report" => sched::BatchKind::EveningReport,
    "daily_reconcile" => sched::BatchKind::DailyReconcile,
    _ => sched::BatchKind::Inspection,
  }
}

fn cards_to_sched(cards: &[OpsNegativeCard]) -> Vec<sched::NegativeCard> {
  cards
    .iter()
    .map(|card| sched::NegativeCard {
      key: card.key.clone(),
      store_id: card.store_id.clone(),
      platform: card.platform.clone(),
      severity: card.severity.clone(),
      open: card.open,
      opened_task: card.opened_task.clone(),
      opened_at_ms: card.opened_at_ms,
      last_task: card.last_task.clone(),
      updated_at_ms: card.updated_at_ms,
    })
    .collect()
}

fn cards_from_sched(cards: Vec<sched::NegativeCard>) -> Vec<OpsNegativeCard> {
  cards
    .into_iter()
    .map(|card| OpsNegativeCard {
      key: card.key,
      store_id: card.store_id,
      platform: card.platform,
      severity: card.severity,
      open: card.open,
      opened_task: card.opened_task,
      opened_at_ms: card.opened_at_ms,
      last_task: card.last_task,
      updated_at_ms: card.updated_at_ms,
    })
    .collect()
}

fn sessions_to_sched(sessions: &[OpsLiveSession]) -> Vec<sched::LiveSession> {
  sessions
    .iter()
    .map(|session| sched::LiveSession {
      key: session.key.clone(),
      store_id: session.store_id.clone(),
      platform: session.platform.clone(),
      started_window_ms: session.started_window_ms,
      last_seen_ms: session.last_seen_ms,
      open: session.open,
    })
    .collect()
}

fn sessions_from_sched(sessions: Vec<sched::LiveSession>) -> Vec<OpsLiveSession> {
  sessions
    .into_iter()
    .map(|session| OpsLiveSession {
      key: session.key,
      store_id: session.store_id,
      platform: session.platform,
      started_window_ms: session.started_window_ms,
      last_seen_ms: session.last_seen_ms,
      open: session.open,
    })
    .collect()
}

fn takeovers_to_sched(records: &[OpsTakeover]) -> Vec<sched::TakeoverRecord> {
  records
    .iter()
    .map(|record| sched::TakeoverRecord {
      key: record.key.clone(),
      store_id: record.store_id.clone(),
      platform: record.platform.clone(),
      capability: record.capability.clone(),
      login_group: record.login_group.clone(),
      health_probe_streak: record.health_probe_streak,
      readonly_verified: record.readonly_verified,
      primary_probe_streak: record.primary_probe_streak,
      primary_readonly_verified: record.primary_readonly_verified,
      primary_resource_held_ms: record.primary_resource_held_ms,
      last_standby_report_ms: record.last_standby_report_ms,
      last_primary_report_ms: record.last_primary_report_ms,
      standby_stop_requested_ms: record.standby_stop_requested_ms,
      standby_stopped_confirmed_ms: record.standby_stopped_confirmed_ms,
      handover_started_ms: record.handover_started_ms,
      executor: record.executor.clone(),
      primary_executor: record.primary_executor.clone(),
      standby_executor: record.standby_executor.clone(),
      generation: record.generation,
      lease_until_ms: record.lease_until_ms,
      status: record.status.clone(),
      checkpoint_window_ms: record.checkpoint_window_ms,
      in_flight_task: record.in_flight_task.clone(),
      submission_unknown: record.submission_unknown,
      updated_at_ms: record.updated_at_ms,
    })
    .collect()
}

fn takeovers_from_sched(records: Vec<sched::TakeoverRecord>) -> Vec<OpsTakeover> {
  records
    .into_iter()
    .map(|record| OpsTakeover {
      key: record.key,
      store_id: record.store_id,
      platform: record.platform,
      capability: record.capability,
      login_group: record.login_group,
      health_probe_streak: record.health_probe_streak,
      readonly_verified: record.readonly_verified,
      primary_probe_streak: record.primary_probe_streak,
      primary_readonly_verified: record.primary_readonly_verified,
      primary_resource_held_ms: record.primary_resource_held_ms,
      last_standby_report_ms: record.last_standby_report_ms,
      last_primary_report_ms: record.last_primary_report_ms,
      standby_stop_requested_ms: record.standby_stop_requested_ms,
      standby_stopped_confirmed_ms: record.standby_stopped_confirmed_ms,
      handover_started_ms: record.handover_started_ms,
      executor: record.executor,
      primary_executor: record.primary_executor,
      standby_executor: record.standby_executor,
      generation: record.generation,
      lease_until_ms: record.lease_until_ms,
      status: record.status,
      checkpoint_window_ms: record.checkpoint_window_ms,
      in_flight_task: record.in_flight_task,
      submission_unknown: record.submission_unknown,
      updated_at_ms: record.updated_at_ms,
    })
    .collect()
}

// Trusted probe/readonly write path: unique batch files inside app_data_dir.
// The manager webview has no filesystem access, so reports cannot be
// self-certified from the page; the desktop adapter writes one new
// `prism-ops-takeover-probes-<batch>.jsonl` per batch (the legacy bare name is
// accepted as batch "adhoc"). Each report binds store|platform|capability +
// login_group + target executor + generation + timestamp; stale, duplicate,
// out-of-order, mismatched or over-age reports are rejected. Rejections are
// audited as sanitized summaries only — raw report lines are never archived.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeReportLine {
  store_id: String,
  platform: String,
  capability: String,
  login_group: String,
  target_executor: String,
  generation: u64,
  ok: bool,
  readonly: bool,
  #[serde(default)]
  standby_stopped: bool,
  #[serde(default)]
  resource_held: bool,
  reported_at_ms: u64,
}

struct ProbeBatch {
  name: String,
  path: PathBuf,
  content: String,
}

fn is_probe_batch_name(name: &str) -> bool {
  name.starts_with("prism-ops-takeover-probes")
    && name.ends_with(".jsonl")
    && !name.contains(".processed.")
    && !name.contains(".rejected.")
}

fn collect_probe_batches(state: &OpsState, directory: &Path) -> Vec<ProbeBatch> {
  let Ok(entries) = std::fs::read_dir(directory) else {
    return Vec::new();
  };
  let mut batches: Vec<ProbeBatch> = entries
    .flatten()
    .filter_map(|entry| {
      let name = entry.file_name().to_string_lossy().to_string();
      if !is_probe_batch_name(&name) || state.probe_batches_done.contains(&name) {
        return None;
      }
      let content = std::fs::read_to_string(entry.path()).ok()?;
      Some(ProbeBatch { name, path: entry.path(), content })
    })
    .collect();
  batches.sort_by(|a, b| a.name.cmp(&b.name));
  batches
}

// Apply one batch's reports to the in-memory state. Returns (applied,
// rejected) and appends sanitized rejection summaries to the audit sidecar.
// Nothing touches the filesystem inbox here — archiving happens only after
// the state is persisted, so a crash can never strand applied reports.
fn apply_probe_batch(state: &mut OpsState, batch: &ProbeBatch, now: u64) -> (usize, usize) {
  let mut applied = 0usize;
  let mut rejected = 0usize;
  let mut audit_lines: Vec<String> = Vec::new();
  for raw in batch.content.lines() {
    let line = raw.trim();
    if line.is_empty() {
      continue;
    }
    let outcome: Result<(), String> = (|| {
      let report = serde_json::from_str::<ProbeReportLine>(line).map_err(|_| "invalid_json".to_string())?;
      let key = sched::takeover_key(&report.store_id, &report.platform, &report.capability);
      let index = state
        .takeovers
        .iter()
        .position(|record| record.key == key)
        .ok_or_else(|| "record_missing".to_string())?;
      if state.takeovers[index].login_group != report.login_group {
        return Err("login_group_mismatch".into());
      }
      let mut record = takeover_record(&state.takeovers[index]);
      let probe = sched::ProbeReport {
        target_executor: &report.target_executor,
        generation: report.generation,
        ok: report.ok,
        readonly: report.readonly,
        standby_stopped: report.standby_stopped,
        resource_held: report.resource_held,
        reported_at_ms: report.reported_at_ms,
      };
      sched::apply_probe_report(&mut record, &probe, now).map_err(|e| e.to_string())?;
      state.takeovers[index] = takeovers_from_sched(vec![record]).remove(0);
      Ok(())
    })();
    match outcome {
      Ok(()) => applied += 1,
      Err(reason) => {
        rejected += 1;
        // Sanitized summary only: identifiers needed for debugging, never the
        // raw report body.
        let summary = serde_json::from_str::<serde_json::Value>(line)
          .ok()
          .map(|v| {
            json!({
              "batch": batch.name,
              "reason": reason,
              "storeId": v.get("storeId"),
              "platform": v.get("platform"),
              "capability": v.get("capability"),
              "targetExecutor": v.get("targetExecutor"),
              "generation": v.get("generation"),
              "reportedAtMs": v.get("reportedAtMs"),
            })
          })
          .unwrap_or_else(|| json!({ "batch": batch.name, "reason": reason }));
        audit_lines.push(summary.to_string());
      }
    }
  }
  if !audit_lines.is_empty() {
    let audit = directory_probe_audit_path(&batch.path);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&audit) {
      use std::io::Write;
      for line in audit_lines {
        let _ = writeln!(file, "{line}");
      }
    }
  }
  (applied, rejected)
}

fn directory_probe_audit_path(batch_path: &Path) -> PathBuf {
  batch_path
    .parent()
    .unwrap_or_else(|| Path::new("."))
    .join("prism-ops-takeover-probes.rejected.jsonl")
}

// Archive consumed batches only after the state carrying their effects was
// persisted. A failed rename leaves the batch eligible for the next tick;
// persisted per-target report timestamps make replays reject as duplicates,
// and probe_batches_done prevents re-auditing once archived.
fn archive_probe_batches(state: &mut OpsState, batches: &[ProbeBatch]) {
  for batch in batches {
    // The batch's reports are already applied and the state persisted, so the
    // batch is done regardless of rename outcome — otherwise a persistent
    // rename failure would re-audit the same duplicates every tick. Batch
    // names are unique by contract, so skipping it later is safe.
    state.probe_batches_done.push(batch.name.clone());
    let processed = batch.path.with_file_name(format!(
      "{}.processed.jsonl",
      batch.path.file_stem().unwrap_or_default().to_string_lossy()
    ));
    let _ = std::fs::rename(&batch.path, &processed);
  }
  if state.probe_batches_done.len() > 500 {
    let excess = state.probe_batches_done.len() - 500;
    state.probe_batches_done.drain(0..excess);
  }
}

// Seed per-store collection/evaluation authority for the primary executor and
// keep it alive while this process ticks. A suspended primary lease is
// reclaimed only because the standby has never activated; once a standby holds
// a capability its records stay untouched until the handback flow runs.
fn ensure_takeovers(state: &mut OpsState, now: u64) {
  // Conservative migration: records whose key does not match the current
  // store|platform|capability contract carry no authority and are dropped.
  state.takeovers.retain(|record| sched::is_current_takeover_key(&record.key));
  for store in sched::STORES {
    for fresh in sched::new_takeover_records(store.id, now) {
      if !state.takeovers.iter().any(|record| record.key == fresh.key) {
        state.takeovers.push(OpsTakeover {
          key: fresh.key,
          store_id: fresh.store_id,
          platform: fresh.platform,
          capability: fresh.capability,
          login_group: fresh.login_group,
          health_probe_streak: fresh.health_probe_streak,
          readonly_verified: fresh.readonly_verified,
          primary_probe_streak: fresh.primary_probe_streak,
          primary_readonly_verified: fresh.primary_readonly_verified,
          primary_resource_held_ms: fresh.primary_resource_held_ms,
          last_standby_report_ms: fresh.last_standby_report_ms,
          last_primary_report_ms: fresh.last_primary_report_ms,
          standby_stop_requested_ms: fresh.standby_stop_requested_ms,
          standby_stopped_confirmed_ms: fresh.standby_stopped_confirmed_ms,
          handover_started_ms: fresh.handover_started_ms,
          executor: fresh.executor,
          primary_executor: fresh.primary_executor,
          standby_executor: fresh.standby_executor,
          generation: fresh.generation,
          lease_until_ms: fresh.lease_until_ms,
          status: fresh.status,
          checkpoint_window_ms: fresh.checkpoint_window_ms,
          in_flight_task: fresh.in_flight_task,
          submission_unknown: fresh.submission_unknown,
          updated_at_ms: fresh.updated_at_ms,
        });
      }
    }
  }
}

// Liveness evidence is per store+capability key and counts validated receipts
// only. A dispatch attempt proves the channel accepted a message, not that the
// executor answered; main-chat batches orchestrate text and never count as
// store executor evidence. Platform records of the same pair share the value
// because a validated task receipt covers all its declared channels at once —
// per-channel timestamps are a documented gap.
// Liveness evidence is per store+platform+capability+generation key. Only
// channel rows that fully validated under the exact generation the task was
// dispatched with renew that record; missing channels and stale-generation
// receipts renew nothing. Tasks validated before per-channel evidence existed
// carry no entries and simply stop counting — conservative migration.
fn takeover_evidence_ms(state: &OpsState, record: &sched::TakeoverRecord) -> u64 {
  let capability = record.capability.as_str();
  let mut entries: Vec<(String, u64, u64)> = Vec::new();
  for task in &state.tasks {
    if task.store_id != record.store_id
      || sched::capability_for_kind(parse_kind(&task.kind)) != capability
    {
      continue;
    }
    for evidence in &task.channel_evidence {
      entries.push((evidence.platform.clone(), evidence.validated_at_ms, evidence.generation));
    }
  }
  sched::channel_evidence_ms(&entries, &record.platform, record.generation)
}

// Evidence detail for recovery contracts: the freshest validated-receipt
// timestamp for this exact key (platform + generation matched) plus the id
// of the task whose receipt produced it. Read-only; same selection rule as
// takeover_evidence_ms.
fn takeover_evidence_detail(state: &OpsState, record: &sched::TakeoverRecord) -> (u64, String) {
  let capability = record.capability.as_str();
  let mut best: (u64, String) = (0, String::new());
  for task in &state.tasks {
    if task.store_id != record.store_id
      || sched::capability_for_kind(parse_kind(&task.kind)) != capability
    {
      continue;
    }
    for evidence in &task.channel_evidence {
      if evidence.platform == record.platform && evidence.generation == record.generation {
        if evidence.validated_at_ms > best.0 {
          best = (evidence.validated_at_ms, evidence.task_id.clone());
        }
      }
    }
  }
  best
}

// Latest per-channel gap classification for read-only verification: the
// omission reason from the freshest validated receipt that covered this
// exact store+platform+capability key. Probe tasks carry no channel facts
// and never appear here; a later complete receipt clears the omission.
fn latest_channel_gap(state: &OpsState, record: &sched::TakeoverRecord) -> (String, String, u64) {
  let capability = record.capability.as_str();
  let mut best: Option<(u64, u64, String, String)> = None;
  for task in &state.tasks {
    if task.probe_only
      || task.store_id != record.store_id
      || (!task.platform.is_empty() && task.platform != record.platform)
      || sched::capability_for_kind(parse_kind(&task.kind)) != capability
    {
      continue;
    }
    for fact in &task.channels {
      if fact.platform != record.platform {
        continue;
      }
      let stamp = (task.validated_at_ms, task.created_at_ms);
      let better = match &best {
        None => true,
        Some((v, c, _, _)) => stamp > (*v, *c),
      };
      if better {
        best = Some((
          task.validated_at_ms,
          task.created_at_ms,
          fact.omission.clone(),
          task.id.clone(),
        ));
      }
    }
  }
  best.map(|(at, _, omission, id)| (omission, id, at)).unwrap_or_default()
}

// Same freshness rule maintain_primary_record applies: evidence counts only
// while it is non-future (60s skew) and no older than one lease period.
fn evidence_fresh(evidence_ms: u64, now: u64) -> bool {
  evidence_ms > 0
    && evidence_ms <= now.saturating_add(sched::EVIDENCE_CLOCK_SKEW_MS)
    && now.saturating_sub(evidence_ms) <= sched::TAKEOVER_LEASE_MS
}

fn maintain_takeovers(state: &mut OpsState, now: u64) {
  let mut records = takeovers_to_sched(&state.takeovers);
  for record in records.iter_mut() {
    let evidence = takeover_evidence_ms(state, record);
    sched::maintain_primary_record(record, evidence, now);
    // Resource deferral keeps single ownership: fresh held-reports prove 02
    // is alive but gated, so its lease renews on that trusted signal and the
    // record never suspends into a standby flap. When held-reports stop the
    // freshness window lapses and the normal offline path resumes.
    if sched::resource_deferred(record, now) {
      record.lease_until_ms = now.saturating_add(sched::TAKEOVER_LEASE_MS);
    }
  }
  sched::suspend_expired(&mut records, now);
  state.takeovers = takeovers_from_sched(records);
}

fn takeover_record(record: &OpsTakeover) -> sched::TakeoverRecord {
  sched::TakeoverRecord {
    key: record.key.clone(),
    store_id: record.store_id.clone(),
    platform: record.platform.clone(),
    capability: record.capability.clone(),
    login_group: record.login_group.clone(),
    executor: record.executor.clone(),
    primary_executor: record.primary_executor.clone(),
    standby_executor: record.standby_executor.clone(),
    generation: record.generation,
    lease_until_ms: record.lease_until_ms,
    status: record.status.clone(),
    checkpoint_window_ms: record.checkpoint_window_ms,
    in_flight_task: record.in_flight_task.clone(),
    submission_unknown: record.submission_unknown,
    health_probe_streak: record.health_probe_streak,
    readonly_verified: record.readonly_verified,
    primary_probe_streak: record.primary_probe_streak,
    primary_readonly_verified: record.primary_readonly_verified,
    primary_resource_held_ms: record.primary_resource_held_ms,
    last_standby_report_ms: record.last_standby_report_ms,
    last_primary_report_ms: record.last_primary_report_ms,
    standby_stop_requested_ms: record.standby_stop_requested_ms,
    standby_stopped_confirmed_ms: record.standby_stopped_confirmed_ms,
    handover_started_ms: record.handover_started_ms,
    updated_at_ms: record.updated_at_ms,
  }
}

fn takeover_matches(record: &OpsTakeover, store_id: &str, capability: &str) -> bool {
  record.store_id == store_id && record.capability == capability
}

// Per-platform generation stamp for this task's capability: each channel's
// record generation at dispatch time, persisted so late receipts only renew
// the exact keys they were sent under.
fn channel_generations_stamp(state: &OpsState, store_id: &str, kind: sched::BatchKind, platform: &str) -> String {
  let capability = sched::capability_for_kind(kind);
  let Some(store) = sched::STORES.iter().find(|store| store.id == store_id) else {
    return String::new();
  };
  let pairs: Vec<(String, u64)> = store
    .channels
    .iter()
    .filter(|channel| platform.is_empty() || **channel == platform)
    .map(|platform| {
      let generation = state
        .takeovers
        .iter()
        .find(|record| {
          takeover_matches(record, store_id, capability) && record.platform == *platform
        })
        .map(|record| record.generation)
        .unwrap_or(0);
      (platform.to_string(), generation)
    })
    .collect();
  sched::format_channel_generations(&pairs)
}

// A store task spans every platform channel, so its stamped generation is the
// oldest generation across the matching platform records — conservative.
fn takeover_min_generation(state: &OpsState, store_id: &str, kind: sched::BatchKind, platform: &str) -> u64 {
  let capability = sched::capability_for_kind(kind);
  state
    .takeovers
    .iter()
    .filter(|record| {
      takeover_matches(record, store_id, capability)
        && (platform.is_empty() || record.platform == platform)
    })
    .map(|record| record.generation)
    .min()
    .unwrap_or(0)
}

// Queue read-only recovery probes for standby-held channels whose primary
// receipt evidence has gone stale. This is the deadlock breaker: while the
// standby holds authority regular tasks for that platform are dispatch-blocked,
// so without an explicit probe 02 could never produce the fresh validated
// receipt handback requires. Probes are per store+platform+capability, at most
// one open at a time, and only start once primary-side probe reports show 02
// is answering again — a fully dead 02 generates no probe traffic.
fn ensure_recovery_probes(state: &mut OpsState, now: u64) -> usize {
  let mut added = 0usize;
  for record in &state.takeovers {
    if !sched::standby_holds_authority(&takeover_record(record)) || record.status != "active" {
      continue;
    }
    // Only probe when the primary side is demonstrably answering again;
    // primary_probe_streak is fed exclusively by trusted "02" inbox reports.
    if record.primary_probe_streak == 0 {
      continue;
    }
    let sched_record = takeover_record(record);
    let (evidence_ms, _) = takeover_evidence_detail(state, &sched_record);
    if evidence_fresh(evidence_ms, now) {
      continue;
    }
    let capability = record.capability.as_str();
    let Some(store) = sched::STORES.iter().find(|store| store.id == record.store_id) else {
      continue;
    };
    let window = sched::window_start(now);
    let kind = if capability == "evaluation" {
      sched::BatchKind::EvaluationPrep
    } else {
      sched::BatchKind::Inspection
    };
    let spec = sched::task_spec(store, kind, window);
    if capability != sched::capability_for_kind(kind) {
      continue;
    }
    let Some(probe_id) = sched::scoped_task_id(store, &spec, &record.platform, true) else {
      continue;
    };
    // One probe per window slot, ever: a finished probe with this exact id
    // must not be re-queued (duplicate ids break single-execution tracing).
    if state.tasks.iter().any(|task| task.probe_only && task.id == probe_id) {
      continue;
    }
    if state.tasks.iter().any(|task| {
      task.probe_only
        && task.store_id == record.store_id
        && task.platform == record.platform
        && sched::capability_for_kind(parse_kind(&task.kind)) == capability
        && open_task(&task.status)
    }) {
      continue;
    }
    state.tasks.push(OpsTask {
      id: probe_id,
      store_id: record.store_id.clone(),
      platform: record.platform.clone(),
      kind: kind_key(kind).into(),
      window_start_ms: window,
      slot: spec.slot,
      created_at_ms: now,
      dispatched_at_ms: 0,
      topic_id: state.topics.get(store.id).cloned().unwrap_or_default(),
      request_id: String::new(),
      reply_id: String::new(),
      status: "queued".into(),
      error: String::new(),
      complete_channels: 0,
      expected_channels: 1,
      has_negative: false,
      captured_label: String::new(),
      advice: String::new(),
      channels: vec![],
      evaluations: vec![],
      validated_at_ms: 0,
      generation: 0,
      channel_generations: String::new(),
      channel_evidence: vec![],
      receipt: OpsReceiptTrack::default(),
      probe_only: true,
    });
    added += 1;
  }
  added
}

// Automatic per-channel authority transitions, driven entirely by the formal
// tick. Forward direction: a suspended primary record whose standby has
// reported enough healthy probes plus a same-store read-only verification
// activates through activate_standby_guarded — every gate (in-flight,
// unknown submissions, shared-login serialization) is enforced there, and a
// standby that stops reporting never accumulates evidence. Reverse direction:
// standby-active + all recovery signals → begin_handover (freeze new work);
// handover → persisted stop-standby instruction; stop confirmed + in-flight
// clean + fresh receipt evidence + dual probes → complete_handover
// (generation+1, executor back to 02); handover older than
// HANDOVER_DEADLINE_MS → resume_standby (recoverable, generation unchanged).
// Returns human-readable notes; state is mutated in place and persisted by
// the caller like every other takeover transition.
fn advance_takeover_handover(state: &mut OpsState, now: u64) -> Vec<String> {
  let mut notes = Vec::new();
  // Evidence must be computed against the pre-mutation snapshot.
  let evidence: std::collections::HashMap<String, u64> = state
    .takeovers
    .iter()
    .map(|record| {
      let sched_record = takeover_record(record);
      (record.key.clone(), takeover_evidence_detail(state, &sched_record).0)
    })
    .collect();
  let mut records = takeovers_to_sched(&state.takeovers);
  // Reclaim first: a standby-held record that suspended because its lease
  // lapsed without probe reports yields authority back to 02 — standby
  // silence is itself the failure evidence, and without this a dead standby
  // would block the primary forever.
  for record in records.iter_mut() {
    if record.status == "suspended" && sched::standby_holds_authority(record) {
      if sched::reclaim_primary(record, now, sched::TAKEOVER_LEASE_MS) {
        notes.push(format!(
          "{} {} {} 备用端租约过期失联，执行权已回收至 {}（代次 {}）",
          record.store_id, record.platform, record.capability, record.executor, record.generation
        ));
      }
    }
  }
  // Forward: activate standbys that earned authority since the last tick.
  // activate_standby_guarded re-checks every gate on the live record set, so
  // races between evidence and in-flight state resolve conservatively.
  let standby_candidates: Vec<String> = records
    .iter()
    .filter(|record| record.status == "suspended")
    .map(|record| record.key.clone())
    .collect();
  for key in standby_candidates {
    if let Ok(generation) = sched::activate_standby_guarded(&mut records, &key, now, sched::TAKEOVER_LEASE_MS) {
      if let Some(record) = records.iter().find(|record| record.key == key) {
        notes.push(format!(
          "{} {} {} 备用端 {} 已激活（代次 {}）：回切持有端租约过期且备用双探测+只读通过",
          record.store_id, record.platform, record.capability, record.executor, generation
        ));
      }
    }
  }
  for record in records.iter_mut() {
    let evidence_ms = evidence.get(&record.key).copied().unwrap_or(0);
    if sched::standby_holds_authority(record) && record.status == "active" {
      if sched::handover_ready(record, evidence_ms, now) && sched::begin_handover(record, now) {
        notes.push(format!(
          "{} {} {} 检测到 {} 恢复证据（双探测+只读+新鲜回执），已冻结新任务并进入交还",
          record.store_id, record.platform, record.capability, sched::return_executor(record)
        ));
      }
      continue;
    }
    if record.status != "handover" {
      continue;
    }
    if now.saturating_sub(record.handover_started_ms) > sched::HANDOVER_DEADLINE_MS {
      if sched::resume_standby(record, now) {
        notes.push(format!(
          "{} {} {} 交还超过时限未完成，已退回备用端执行权（代次不变，可重试）",
          record.store_id, record.platform, record.capability
        ));
      }
      continue;
    }
    if sched::request_standby_stop(record, now) && record.standby_stop_requested_ms == now {
      notes.push(format!(
        "{} {} {} 已下发停备用指令（standbyStopRequestedMs={}），等待 {} 停止确认",
        record.store_id, record.platform, record.capability, now, record.executor
      ));
    }
    match sched::complete_handover(record, now, sched::TAKEOVER_LEASE_MS, evidence_ms) {
      Ok(_) => notes.push(format!(
        "{} {} {} 交还完成：执行权回到 {}，代次 {}，下一周期按新代次唯一派发",
        record.store_id, record.platform, record.capability, record.executor, record.generation
      )),
      Err(_) => {}
    }
  }
  state.takeovers = takeovers_from_sched(records);
  notes
}

// One takeover maintenance pass, shared by the production tick and isolated
// rehearsals: seed records, ingest trusted probe batches, renew/reconcile
// authority, queue read-only recovery probes and advance the automatic
// handback state machine. Probe batches are returned unapplied-archived so
// the caller archives them only after save_state succeeds.
struct TakeoverTick {
  batches: Vec<ProbeBatch>,
  applied: usize,
  rejected: usize,
  notes: Vec<String>,
}

fn takeover_tick(state: &mut OpsState, directory: &Path, now: u64) -> TakeoverTick {
  ensure_takeovers(state, now);
  let batches = collect_probe_batches(state, directory);
  let mut applied = 0usize;
  let mut rejected = 0usize;
  for batch in &batches {
    let (a, r) = apply_probe_batch(state, batch, now);
    applied += a;
    rejected += r;
  }
  maintain_takeovers(state, now);
  reconcile_takeovers(state, now);
  let probes_queued = ensure_recovery_probes(state, now);
  let mut notes = advance_takeover_handover(state, now);
  if probes_queued > 0 {
    notes.push(format!("为 {} 个备用持权渠道补充回切持有端只读恢复探测（不读写门店）", probes_queued));
  }
  TakeoverTick { batches, applied, rejected, notes }
}

// Reconcile executor authority after scan: dispatched tasks mark in-flight;
// terminal outcomes resolve them; timeouts keep the in-flight marker and flag
// the submission as unknown so standby activation stays blocked until checked.
fn reconcile_takeovers(state: &mut OpsState, now: u64) {
  let mut records = takeovers_to_sched(&state.takeovers);
  for task in &state.tasks {
    if task.dispatched_at_ms == 0 || task.request_id.is_empty() {
      continue;
    }
    let capability = sched::capability_for_kind(parse_kind(&task.kind));
    for record in records
      .iter_mut()
      .filter(|record| {
        record.store_id == task.store_id
          && record.capability == capability
          && (task.platform.is_empty() || record.platform == task.platform)
      })
    {
      if record.in_flight_task.is_empty() && matches!(task.status.as_str(), "sent" | "parked") {
        sched::mark_in_flight(record, &task.id);
      }
      match task.status.as_str() {
        "timeout" => sched::mark_submission_unknown(record),
        "done" | "late_done" | "error" | "rejected" => {
          sched::resolve_in_flight(record, &task.id, task.window_start_ms, now);
        }
        _ => {}
      }
    }
  }
  state.takeovers = takeovers_from_sched(records);
}

fn topic_messages<'a>(chat: &'a CueDirectChatRecord, topic_id: &str) -> Option<&'a [GroupChatMessage]> {
  if chat.active_topic_id.as_deref() == Some(topic_id) {
    return Some(&chat.messages);
  }
  chat
    .archived_topics
    .iter()
    .find(|t| t.id == topic_id)
    .map(|t| t.messages.as_slice())
}

fn topic_messages_mut<'a>(chat: &'a mut CueDirectChatRecord, topic_id: &str) -> Option<&'a mut Vec<GroupChatMessage>> {
  if chat.active_topic_id.as_deref() == Some(topic_id) {
    return Some(&mut chat.messages);
  }
  chat
    .archived_topics
    .iter_mut()
    .find(|t| t.id == topic_id)
    .map(|t| &mut t.messages)
}

fn ops_topic_id(store_id: &str) -> String {
  if store_id == MAIN_ID {
    "topic-ops-main".to_string()
  } else {
    sched::store_topic_id(store_id)
  }
}

fn ensure_topics(chat: &mut CueDirectChatRecord, state: &mut OpsState, now: u64) -> bool {
  let mut changed = false;
  let mut ensure = |scope: &str, title: String| {
    let id = ops_topic_id(scope);
    if state.topics.get(scope) != Some(&id) {
      state.topics.insert(scope.to_string(), id.clone());
      changed = true;
    }
    let exists = chat.active_topic_id.as_deref() == Some(&id)
      || chat.archived_topics.iter().any(|t| t.id == id);
    if !exists {
      chat.archived_topics.push(DirectChatTopic {
        id,
        title,
        thread_url: None,
        last_remote_event_id: None,
        updated_at_ms: now,
        messages: vec![],
      });
      changed = true;
    }
  };
  ensure(MAIN_ID, "02经营主聊 · 统筹".to_string());
  for store in sched::STORES {
    ensure(store.id, format!("02门店旁聊 · {} {}", store.id, store.brand));
  }
  changed
}

fn ops_account(locked: &InnerState) -> Result<(AccountRecord, AccountKey), String> {
  let mut matches = locked
    .store
    .accounts
    .iter()
    .filter(|a| a.provider_id.is_muse() && a.alias == "02 · 五店经营");
  let Some(acc) = matches.next().cloned() else {
    return Err("暂停 · 请核对 02 五店经营席位".into());
  };
  if matches.next().is_some() || acc.auth_state != AuthState::Authenticated {
    return Err("暂停 · 请核对 02 绑定和登录状态".into());
  }
  let key = AccountKey {
    provider_id: acc.provider_id.clone(),
    uuid: acc.uuid.clone(),
  };
  let mut seats = locked
    .store
    .prism_members
    .iter()
    .filter(|m| m.id == "merchant-ops");
  if seats.next().and_then(|m| m.account.as_ref()) != Some(&key) || seats.next().is_some() {
    return Err("暂停 · 请核对五店经营岗位与 02 绑定".into());
  }
  Ok((acc, key))
}

const SPLIT_SEATS: [(&str, &str); 3] = [("S2", "Muse07"), ("S3", "Muse08"), ("S4", "muse 09")];

fn split_enrollment(accounts: &[AccountRecord], primary: &str) -> Result<std::collections::BTreeMap<String, String>, String> {
  let mut pins = std::collections::BTreeMap::new();
  for (store, alias) in SPLIT_SEATS {
    let mut found = accounts.iter().filter(|a| a.provider_id.is_muse() && a.alias == alias);
    let Some(a) = found.next() else { return Err(format!("{store} 未找到 {alias}")); };
    if found.next().is_some() || a.uuid.is_empty() || a.uuid == primary || pins.values().any(|id| id == &a.uuid)
      || a.auth_state != AuthState::Authenticated {
      return Err(format!("{store} 请核对 {alias} 的唯一绑定及登录"));
    }
    pins.insert(store.into(), a.uuid.clone());
  }
  Ok(pins)
}

fn assigned_chat<'a>(primary: &'a CueDirectChatRecord, others: &'a [CueDirectChatRecord], pin: Option<&String>) -> Option<&'a CueDirectChatRecord> {
  let Some(id) = pin else { return Some(primary); };
  let mut found = others.iter().filter(|c| c.account_uuid == *id && c.provider_id.as_ref().is_some_and(|p| p.is_muse()));
  let chat = found.next()?;
  found.next().is_none().then_some(chat)
}

#[cfg(test)]
fn scan_ops(chat: &CueDirectChatRecord, state: &mut OpsState, now: u64) -> (bool, Vec<sched::NegativeEvent>) {
  scan_routed(chat, &[], state, now)
}

fn scan_routed(chat: &CueDirectChatRecord, others: &[CueDirectChatRecord], state: &mut OpsState, now: u64) -> (bool, Vec<sched::NegativeEvent>) {
  let mut changed = false;
  let mut negative_events: Vec<sched::NegativeEvent> = Vec::new();
  let mut cards = cards_to_sched(&state.negative_cards);
  let mut sessions = sessions_to_sched(&state.live_sessions);
  for task in &mut state.tasks {
    let terminal_scan = matches!(task.status.as_str(), "error" | "rejected" | "done" | "late_done");
    if !(active_task(&task.status) || task.status == "timeout" || terminal_scan) {
      continue;
    }
    // Successful legacy tasks predate receipt tracking. Do not revalidate them
    // at scan time and accidentally freshen old recovery evidence.
    if terminal_scan && done_task(&task.status) && task.receipt.attempt == 0 {
      continue;
    }
    if task.topic_id != sched::store_topic_id(&task.store_id) {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "旁聊与登记门店不符，未采纳回执".into();
        changed = true;
      }
      continue;
    }
    let Some(messages) = assigned_chat(chat, others, state.store_seats.get(&task.store_id))
      .and_then(|owner| topic_messages(owner, &task.topic_id)) else {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "原旁聊话题不可用".into();
        changed = true;
      }
      continue;
    };
    let Some(request) = messages.iter().find(|m| m.id == task.request_id) else {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "原请求不可唯一核对".into();
        changed = true;
      }
      continue;
    };
    let Some(reply) = messages.iter().find(|m| m.id == task.reply_id) else {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "原回执不可唯一核对".into();
        changed = true;
      }
      continue;
    };
    if reply_to_id(reply) != Some(task.request_id.as_str()) || request.content.rfind(task.id.as_str()).is_none() {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "请求与回执绑定不符".into();
        changed = true;
      }
      continue;
    }
    let Some(reply_member) = reply.sender.clone() else {
      if !terminal_scan {
        task.status = "error".into();
        task.error = "回执缺少成员身份，未采纳".into();
        changed = true;
      }
      continue;
    };
    let expected_member = task
      .receipt
      .member_key
      .clone()
      .unwrap_or_else(|| reply_member.clone());
    let expected_target = ops_store_receipt_target(&task.store_id, &task.platform, &task.topic_id);
    let binding = reply_ops_receipt_binding(
      reply,
      &task.id,
      &expected_member,
      &expected_target,
      task.generation,
    );
    match gate_ops_receipt(&mut task.receipt, &binding, &task.id, &expected_member, &expected_target, terminal_scan) {
      ReceiptGate::Apply => {}
      ReceiptGate::Duplicate | ReceiptGate::Stale => continue,
      ReceiptGate::TaskMismatch | ReceiptGate::MemberMismatch | ReceiptGate::TargetMismatch => {
        if !terminal_scan {
          task.status = "error".into();
          task.error = "回执任务、成员或目标不符，未采纳".into();
          changed = true;
        }
        continue;
      }
    }
    let was_timeout = task.status == "timeout";
    if active_message(reply.status) {
      if terminal_scan {
        task.status = if reply.status == GroupReplyStatus::WaitingApproval {
          "parked".into()
        } else {
          "sent".into()
        };
        task.error.clear();
        changed = true;
      }
      if reply.status == GroupReplyStatus::WaitingApproval && task.status != "parked" {
        task.status = "parked".into();
        task.error = "需人工批准，系统不代批；独立门店继续串行，共用登录门店显式等待；人工处理后回执只作迟到修订，超时按缺口登记".into();
        changed = true;
      }
      let started = if task.dispatched_at_ms > 0 { task.dispatched_at_ms } else { task.created_at_ms };
      if active_task(&task.status) && now.saturating_sub(started) >= ACTIVE_TIMEOUT_MS {
        task.status = "timeout".into();
        task.error = "本轮超过十五分钟未确认，按缺口登记；迟到回执只作修订".into();
        changed = true;
      }
      continue;
    }
    match reply.status {
      GroupReplyStatus::Done if !reply.content.trim().is_empty() => {
        if task.receipt.success_is_stale(&binding) {
          continue;
        }
        task.receipt.note_terminal(&binding);
        let spec = sched::TaskSpec {
          task_id: task.id.clone(),
          store_id: task.store_id.clone(),
          kind: parse_kind(&task.kind),
          window_start_ms: task.window_start_ms,
          slot: task.slot.clone(),
        };
        // Per-channel liveness evidence: only platforms whose 渠道 row fully
        // validates under the dispatch-time generation AND carries a native
        // platform-update timestamp renew that key's lease. A receipt that
        // could not read the platform's own business date is never recovery
        // proof — simulated heartbeats, title-only replies and unknown-date
        // rows all fail here by construction.
        let evidence_receipt_id = binding.receipt_key();
        let dispatched_gens = sched::parse_channel_generations(&task.channel_generations);
        for platform in sched::evidence_receipt_platforms(&spec, &reply.content, now) {
          let Some((_, gen)) = dispatched_gens.iter().find(|(p, _)| *p == platform) else {
            continue;
          };
          match task.channel_evidence.iter_mut().find(|e| e.platform == platform) {
            Some(entry) => {
              entry.validated_at_ms = now;
              entry.generation = *gen;
              entry.task_id = task.id.clone();
              entry.attempt = binding.attempt;
              entry.receipt_id = evidence_receipt_id.clone();
            }
            None => task.channel_evidence.push(OpsChannelEvidence {
              platform,
              validated_at_ms: now,
              generation: *gen,
              task_id: task.id.clone(),
              attempt: binding.attempt,
              receipt_id: evidence_receipt_id.clone(),
            }),
          }
        }
        let validation = if task.platform.is_empty() {
          sched::validate_store_receipt(&spec, &reply.content, now)
        } else {
          sched::validate_platform_receipt(&spec, &task.platform, &reply.content, now)
        };
        match validation {
          Ok(summary) => {
            // Probe receipts validate and produce takeover evidence but never
            // feed business facts: no negative cards, no live sessions, no
            // coverage rows.
            if !task.probe_only {
              negative_events.extend(sched::update_negative_cards(
                &mut cards,
                &task.store_id,
                &summary.channels,
                &task.id,
                now,
              ));
              sched::update_live_sessions(&mut sessions, &task.store_id, &summary.channels, task.window_start_ms);
            }
            let late = was_timeout || now.saturating_sub(task.window_start_ms) >= sched::TEN_MINUTES_MS;
            task.status = if late { "late_done".into() } else { "done".into() };
            task.error.clear();
            task.complete_channels = summary.complete_channels;
            task.expected_channels = summary.expected_channels;
            task.has_negative = summary.has_negative;
            task.captured_label = summary.captured_label;
            task.advice = summary.advice;
            task.channels = if task.probe_only {
              vec![]
            } else {
              summary
                .channels
                .into_iter()
                .map(|row| OpsChannelFact {
                  platform: row.platform,
                  live: row.live,
                  ads: row.ads,
                  negative: row.negative,
                  entrance: row.entrance,
                  platform_update: row.platform_update,
                  omission: row.omission,
                })
                .collect()
            };
            task.evaluations = if task.probe_only {
              vec![]
            } else {
              summary
                .evaluations
                .into_iter()
                .map(|row| OpsEvaluationFact {
                  platform: row.platform,
                  pending: row.pending,
                  drafted: row.drafted,
                  displayed: row.displayed,
                  manual: row.manual,
                  review: row.review,
                  needs_check: row.needs_check,
                  failed: row.failed,
                  carry_next: row.carry_next,
                  blocker: row.blocker,
                })
                .collect()
            };
            task.validated_at_ms = now;
            task.receipt.note_success(&binding);
          }
          Err(error) => {
            task.status = "rejected".into();
            task.error = error;
          }
        }
        changed = true;
      }
      GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth => {
        if task.receipt.failure_is_stale(&binding) {
          continue;
        }
        task.receipt.note_terminal(&binding);
        task.status = "error".into();
        task.error = reply.error.clone().unwrap_or_else(|| "02 未确认本轮巡检".into());
        changed = true;
      }
      GroupReplyStatus::Done => {
        if task.receipt.failure_is_stale(&binding) {
          continue;
        }
        task.receipt.note_terminal(&binding);
        task.status = "error".into();
        task.error = "02 回执为空，未入账".into();
        changed = true;
      }
      _ => {}
    }
  }
  for batch in &mut state.main_batches {
    let terminal_scan = matches!(batch.status.as_str(), "error" | "rejected" | "done" | "late_done");
    if !(active_task(&batch.status) || batch.status == "timeout" || terminal_scan) {
      continue;
    }
    if terminal_scan && done_task(&batch.status) && batch.receipt.attempt == 0 {
      continue;
    }
    let Some(messages) = topic_messages(chat, &batch.topic_id) else {
      if !terminal_scan {
        batch.status = "error".into();
        batch.error = "02 经营主聊话题不可用".into();
        changed = true;
      }
      continue;
    };
    let Some(request) = messages.iter().find(|m| m.id == batch.request_id) else {
      if !terminal_scan {
        batch.status = "error".into();
        batch.error = "02 主聊请求不可唯一核对".into();
        changed = true;
      }
      continue;
    };
    let Some(reply) = messages.iter().find(|m| m.id == batch.reply_id) else {
      if !terminal_scan {
        batch.status = "error".into();
        batch.error = "02 主聊回执不可唯一核对".into();
        changed = true;
      }
      continue;
    };
    if reply_to_id(reply) != Some(batch.request_id.as_str())
      || !request.content.contains(format!("时间窗：{}", batch.slot).as_str())
    {
      if !terminal_scan {
        batch.status = "error".into();
        batch.error = "02 主聊请求与回执绑定不符".into();
        changed = true;
      }
      continue;
    }
    let Some(reply_member) = reply.sender.clone() else {
      if !terminal_scan {
        batch.status = "error".into();
        batch.error = "02 主聊回执缺少成员身份，未采纳".into();
        changed = true;
      }
      continue;
    };
    let expected_member = batch
      .receipt
      .member_key
      .clone()
      .unwrap_or_else(|| reply_member.clone());
    let expected_target = ops_main_receipt_target(&batch.topic_id);
    let binding = reply_ops_receipt_binding(
      reply,
      &batch.request_id,
      &expected_member,
      &expected_target,
      0,
    );
    match gate_ops_receipt(&mut batch.receipt, &binding, &batch.request_id, &expected_member, &expected_target, terminal_scan) {
      ReceiptGate::Apply => {}
      ReceiptGate::Duplicate | ReceiptGate::Stale => continue,
      ReceiptGate::TaskMismatch | ReceiptGate::MemberMismatch | ReceiptGate::TargetMismatch => {
        if !terminal_scan {
          batch.status = "error".into();
          batch.error = "02 主聊回执任务、成员或目标不符，未采纳".into();
          changed = true;
        }
        continue;
      }
    }
    let was_timeout = batch.status == "timeout";
    if active_message(reply.status) {
      if terminal_scan {
        batch.status = if reply.status == GroupReplyStatus::WaitingApproval {
          "parked".into()
        } else {
          "sent".into()
        };
        batch.error.clear();
        changed = true;
      }
      if reply.status == GroupReplyStatus::WaitingApproval && batch.status != "parked" {
        batch.status = "parked".into();
        batch.error = "需人工批准，系统不代批；其余门店与主聊批次继续串行，人工处理后回执只作迟到修订".into();
        changed = true;
      }
      let started = if batch.dispatched_at_ms > 0 { batch.dispatched_at_ms } else { batch.created_at_ms };
      if active_task(&batch.status) && now.saturating_sub(started) >= ACTIVE_TIMEOUT_MS {
        batch.status = "timeout".into();
        batch.error = "主聊超过十五分钟未确认，按缺口登记；迟到回执只作修订".into();
        changed = true;
      }
      continue;
    }
    match reply.status {
      GroupReplyStatus::Done if !reply.content.trim().is_empty() => {
        if batch.receipt.success_is_stale(&binding) {
          continue;
        }
        batch.receipt.note_terminal(&binding);
        match sched::validate_main_receipt(parse_kind(&batch.kind), &batch.slot, &reply.content) {
          Ok(()) => {
            let late = was_timeout || now.saturating_sub(batch.window_start_ms) >= sched::TEN_MINUTES_MS;
            batch.status = if late { "late_done".into() } else { "done".into() };
            batch.error.clear();
            batch.receipt.note_success(&binding);
          }
          Err(error) => {
            batch.status = "rejected".into();
            batch.error = error;
          }
        }
        changed = true;
      }
      GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth => {
        if batch.receipt.failure_is_stale(&binding) {
          continue;
        }
        batch.receipt.note_terminal(&binding);
        batch.status = "error".into();
        batch.error = reply.error.clone().unwrap_or_else(|| "02 主聊未确认".into());
        changed = true;
      }
      GroupReplyStatus::Done => {
        if batch.receipt.failure_is_stale(&binding) {
          continue;
        }
        batch.receipt.note_terminal(&binding);
        batch.status = "error".into();
        batch.error = "02 主聊回执为空".into();
        changed = true;
      }
      _ => {}
    }
  }
  state.negative_cards = cards_from_sched(cards);
  state.live_sessions = sessions_from_sched(sessions);
  (changed, negative_events)
}
fn reply_to_id(message: &GroupChatMessage) -> Option<&str> {
  message.reply_to_id.as_deref()
}

fn runtime_states(state: &OpsState) -> Vec<sched::StoreRuntime> {
  sched::STORES
    .iter()
    .map(|store| {
      let mut runtime = sched::StoreRuntime::new(store.id);
      if let Some(active) = state
        .tasks
        .iter()
        .rev()
        .find(|task| task.store_id == store.id && open_task(&task.status))
      {
        runtime.active_task = Some(active.id.clone());
        runtime.active_window_ms = active.window_start_ms;
      }
      runtime.last_planned_window_ms = state
        .tasks
        .iter()
        .filter(|task| task.store_id == store.id)
        .map(|task| task.window_start_ms)
        .max()
        .unwrap_or(0);
      runtime
    })
    .collect()
}

fn core_fact(row: &OpsChannelFact) -> sched::ChannelReceipt {
  sched::ChannelReceipt {
    platform: row.platform.clone(),
    live: row.live.clone(),
    ads: row.ads.clone(),
    negative: row.negative.clone(),
    entrance: row.entrance.clone(),
    platform_update: row.platform_update.clone(),
    omission: row.omission.clone(),
  }
}

fn core_eval_fact(row: &OpsEvaluationFact) -> sched::EvaluationReceipt {
  sched::EvaluationReceipt {
    platform: row.platform.clone(),
    pending: row.pending.clone(),
    drafted: row.drafted.clone(),
    displayed: row.displayed.clone(),
    manual: row.manual.clone(),
    review: row.review.clone(),
    needs_check: row.needs_check.clone(),
    failed: row.failed.clone(),
    carry_next: row.carry_next.clone(),
    blocker: row.blocker.clone(),
  }
}

fn receipt_rows(state: &OpsState, now: u64) -> Vec<sched::ReceiptSummary> {
  let cutoff = now.saturating_sub(DIGEST_LOOKBACK_MS);
  let mut rows = Vec::new();
  for store in sched::STORES {
    // 裂路运行后同店会有多个单渠道任务：事实输入必须按 店+渠道 选最新，
    // 不能只取同店最新一张票，否则另一渠道的开播/投放/评价变化会被漏掉。
    // 旧整店票只作为该渠道没有更新裂路票时的回退证据，且同票只入一次。
    let mut selected: Vec<&OpsTask> = Vec::new();
    for platform_ref in store.channels.iter() {
      let platform = *platform_ref;
      let exact = state
        .tasks
        .iter()
        .filter(|task| {
          task.store_id == store.id
            && task.platform == platform
            && !task.probe_only
            && done_task(&task.status)
            && task.window_start_ms >= cutoff
        })
        .max_by_key(|task| (task.validated_at_ms, task.created_at_ms));
      let whole_store = state
        .tasks
        .iter()
        .filter(|task| {
          task.store_id == store.id
            && task.platform.is_empty()
            && !task.probe_only
            && done_task(&task.status)
            && task.window_start_ms >= cutoff
            && task.channels.iter().any(|row| row.platform == platform)
        })
        .max_by_key(|task| (task.validated_at_ms, task.created_at_ms));
      let chosen = match (exact, whole_store) {
        (Some(split_task), Some(legacy_task)) => {
          if (split_task.validated_at_ms, split_task.created_at_ms)
            >= (legacy_task.validated_at_ms, legacy_task.created_at_ms)
          {
            Some(split_task)
          } else {
            Some(legacy_task)
          }
        }
        (Some(split_task), None) => Some(split_task),
        (None, Some(legacy_task)) => Some(legacy_task),
        (None, None) => None,
      };
      if let Some(task) = chosen {
        if !selected.iter().any(|row| row.id.as_str() == task.id.as_str()) {
          selected.push(task);
        }
      }
    }
    for task in selected {
      rows.push(sched::ReceiptSummary {
        task_id: task.id.clone(),
        store_id: task.store_id.clone(),
        complete_channels: task.complete_channels,
        expected_channels: task.expected_channels,
        has_negative: task.has_negative,
        captured_label: task.captured_label.clone(),
        advice: task.advice.clone(),
        channels: task.channels.iter().map(core_fact).collect(),
        evaluations: task.evaluations.iter().map(core_eval_fact).collect(),
      });
    }
  }
  rows
}

fn receipt_digest(state: &OpsState, now: u64) -> String {
  sched::coverage_digest(&receipt_rows(state, now), now)
}

fn receipt_fact_fingerprint(state: &OpsState, now: u64) -> String {
  sched::coverage_fingerprint(&receipt_rows(state, now))
}

fn ops_message_pair(key: &AccountKey, now: u64, prompt: String) -> (GroupChatMessage, GroupChatMessage) {
  let q = GroupChatMessage {
    id: Uuid::new_v4().to_string(),
    role: "user".into(),
    sender: None,
    sender_name: "我".into(),
    content: prompt,
    created_at_ms: now,
    status: GroupReplyStatus::Done,
    targets: vec![key.clone()],
    error: None,
    stage_label: None,
    hop_depth: 0,
    auto_routed_channel: None,
    media: vec![],
    pending_approval: None,
    remote_id: None,
    note_actions: vec![],
    reply_to_id: None,
    task: None,
  };
  let a = GroupChatMessage {
    id: Uuid::new_v4().to_string(),
    role: "assistant".into(),
    sender: Some(key.clone()),
    sender_name: "02 · 五店经营".into(),
    content: String::new(),
    created_at_ms: now + 1,
    status: GroupReplyStatus::Sending,
    targets: vec![],
    reply_to_id: Some(q.id.clone()),
    ..q.clone()
  };
  (q, a)
}

fn ops_store_receipt_target(store_id: &str, platform: &str, topic_id: &str) -> String {
  let channel = if platform.trim().is_empty() { "all" } else { platform };
  format!("ops-store:{store_id}|platform:{channel}|topic:{topic_id}")
}

fn ops_main_receipt_target(topic_id: &str) -> String {
  format!("ops-main|topic:{topic_id}")
}

fn attach_ops_receipt_binding(
  request: &GroupChatMessage,
  reply: &mut GroupChatMessage,
  member: &AccountKey,
  logical_task_id: &str,
  target: &str,
  generation: u64,
  attempt: u32,
) {
  let mut task = GroupReplyTask::new(&request.id, &request.content, GroupTaskKind::Reply);
  task.receipt_binding = Some(crate::storage::ChatReceiptBinding::new(
    logical_task_id,
    member,
    target,
    generation,
    attempt,
  ));
  reply.task = Some(Box::new(task));
}

fn reply_ops_receipt_binding(
  reply: &GroupChatMessage,
  logical_task_id: &str,
  member: &AccountKey,
  target: &str,
  generation: u64,
) -> crate::storage::ChatReceiptBinding {
  reply
    .task
    .as_ref()
    .and_then(|task| task.receipt_binding.clone())
    .unwrap_or_else(|| {
      crate::storage::ChatReceiptBinding::new(logical_task_id, member, target, generation, 1)
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReceiptGate {
  Apply,
  Duplicate,
  Stale,
  TaskMismatch,
  MemberMismatch,
  TargetMismatch,
}

fn gate_ops_receipt(
  track: &mut OpsReceiptTrack,
  binding: &crate::storage::ChatReceiptBinding,
  logical_task_id: &str,
  member: &AccountKey,
  target: &str,
  terminal_scan: bool,
) -> ReceiptGate {
  if binding.task_id != logical_task_id {
    return ReceiptGate::TaskMismatch;
  }
  if binding.member_provider != member.provider_id || binding.member_uuid != member.uuid {
    return ReceiptGate::MemberMismatch;
  }
  if binding.target != target {
    return ReceiptGate::TargetMismatch;
  }
  if track.member_key.is_none() {
    track.member_key = Some(member.clone());
  }
  if track.member_key.as_ref() != Some(member) {
    return ReceiptGate::MemberMismatch;
  }
  if track.target.is_empty() {
    track.target = target.to_string();
  }
  if track.target != target {
    return ReceiptGate::TargetMismatch;
  }
  if track.has_receipt(binding) {
    return ReceiptGate::Duplicate;
  }
  if terminal_scan && binding.rank() <= track.rank() {
    return ReceiptGate::Stale;
  }
  ReceiptGate::Apply
}

struct PendingOpsDispatch {
  key: AccountKey,
  proxy: Option<Url>,
  timezone: Option<String>,
  prompt: String,
  user_id: String,
  reply_id: String,
}

fn wire_status(status: GroupReplyStatus) -> &'static str {
  match status {
    GroupReplyStatus::Queued => "queued",
    GroupReplyStatus::Sending => "sending",
    GroupReplyStatus::Streaming => "streaming",
    GroupReplyStatus::WaitingApproval => "waiting_approval",
    GroupReplyStatus::Done => "done",
    GroupReplyStatus::NeedsAuth => "needs_auth",
    GroupReplyStatus::Error => "error",
  }
}

fn transmitting(chat: &CueDirectChatRecord, topic_ids: &std::collections::HashSet<&str>, ops_side: bool) -> bool {
  let occupied = |m: &GroupChatMessage| sched::occupies_transport(wire_status(m.status));
  let active_is_ops = chat
    .active_topic_id
    .as_deref()
    .is_some_and(|id| topic_ids.contains(id));
  if active_is_ops == ops_side && chat.messages.iter().any(occupied) {
    return true;
  }
  chat.archived_topics.iter().any(|topic| {
    topic_ids.contains(topic.id.as_str()) == ops_side && topic.messages.iter().any(occupied)
  })
}

// A parked approval never occupies the serial transport. Only messages that are
// actually in flight (queued/sending/streaming) do. The lock itself stays.
fn non_ops_busy(chat: &CueDirectChatRecord, ops_topics: &std::collections::BTreeMap<String, String>) -> bool {
  let ids: std::collections::HashSet<&str> = ops_topics.values().map(String::as_str).collect();
  transmitting(chat, &ids, false)
}

fn ops_transport_busy(chat: &CueDirectChatRecord, state: &OpsState) -> bool {
  let ids: std::collections::HashSet<&str> = state.topics.values().map(String::as_str).collect();
  transmitting(chat, &ids, true)
}

fn parked_login_groups(state: &OpsState) -> Vec<&'static str> {
  let mut groups = Vec::new();
  for task in state.tasks.iter().filter(|task| task.status == "parked") {
    if let Some(store) = sched::STORES.iter().find(|store| store.id == task.store_id) {
      if let Some(group) = store.shared_login {
        if !groups.contains(&group) {
          groups.push(group);
        }
      }
    }
  }
  groups
}

// Pick the best queued entry, skipping stores whose shared login group has a
// parked approval. Main-chat batches orchestrate text only and are never
// blocked by a parked store browser. Returns the pick plus the registered
// reasons for every skipped store.
fn choose_dispatch(state: &OpsState, parked_groups: &[&str], now: u64) -> (Option<(bool, usize)>, Vec<String>) {
  let mut candidates = Vec::new();
  let mut blocked: Vec<String> = Vec::new();
  for (index, task) in state.tasks.iter().enumerate().filter(|(_, task)| queued_task(&task.status)) {
    if let Some(store) = sched::STORES.iter().find(|store| store.id == task.store_id) {
      if sched::parked_group_conflict(store, parked_groups) {
        let note = format!("{} 共用登录 {} 有审批挂起", store.id, store.shared_login.unwrap_or_default());
        if !blocked.contains(&note) {
          blocked.push(note);
        }
        continue;
      }
      let capability = sched::capability_for_kind(parse_kind(&task.kind));
      let mut store_blocked = false;
      for record in state
        .takeovers
        .iter()
        .filter(|record| {
          takeover_matches(record, store.id, capability)
            && (task.platform.is_empty() || record.platform == task.platform)
        })
      {
        // Resource deferral is a separate judgment from takeover: 02 is alive
        // (fresh held-reports) but resource-gated, so it keeps ownership and
        // this key's business dispatch waits queued — never a standby flap.
        // Sibling keys and probe tasks are unaffected; window expiry still
        // registers the gap instead of sending stale work later.
        if !task.probe_only && sched::resource_deferred(&takeover_record(record), now) {
          let note = format!("{} {} {} 主端资源暂缓（存活但资源不足），保持原执行权、暂缓派发", store.id, record.platform, capability);
          if !blocked.contains(&note) {
            blocked.push(note);
          }
          store_blocked = true;
          continue;
        }
        // A recovery probe is a read-only check dispatched TO 02 precisely
        // because the standby holds this channel — blocking it would deadlock
        // the handback evidence loop. It bypasses the takeover gate only while
        // the standby genuinely holds the key; handover/suspended states keep
        // the normal block.
        if task.probe_only
          && sched::standby_holds_authority(&takeover_record(record))
          && record.status == "active"
          && sched::lease_ok(&takeover_record(record), now)
        {
          continue;
        }
        if let Some(reason) = sched::takeover_blocked_reason(&takeover_record(record), now) {
          let note = format!("{} {} {} 执行权{}", store.id, record.platform, capability, reason);
          if !blocked.contains(&note) {
            blocked.push(note);
          }
          store_blocked = true;
        }
      }
      if store_blocked {
        continue;
      }
    }
    candidates.push(sched::DispatchCandidate {
      is_main: false,
      index,
      kind: parse_kind(&task.kind),
      created_at_ms: task.created_at_ms,
    });
  }
  for (index, batch) in state.main_batches.iter().enumerate().filter(|(_, batch)| queued_task(&batch.status)) {
    candidates.push(sched::DispatchCandidate {
      is_main: true,
      index,
      kind: parse_kind(&batch.kind),
      created_at_ms: batch.created_at_ms,
    });
  }
  let pick = sched::best_candidate(&candidates).map(|pos| {
    let candidate = candidates[pos];
    (candidate.is_main, candidate.index)
  });
  (pick, blocked)
}

// Final clearance at the dispatch mutation boundary. choose_dispatch screened
// candidates earlier in the same pass, but marking a task "sent" is only safe
// when re-validated against the live takeover records: work-order binding
// (store+platform+capability), executor authority, channel scope, standby
// lease freshness and the absence of any handover/stop-pending state. A
// failure leaves the task queued — it never aborts the tick and never sends.
fn dispatch_clearance(state: &OpsState, task: &OpsTask, now: u64) -> Result<(), String> {
  let capability = sched::capability_for_kind(parse_kind(&task.kind));
  let matching: Vec<&OpsTakeover> = state
    .takeovers
    .iter()
    .filter(|record| {
      takeover_matches(record, &task.store_id, capability)
        && (task.platform.is_empty() || record.platform == task.platform)
    })
    .collect();
  if task.probe_only {
    // A recovery probe is only meaningful while a standby genuinely holds
    // this key on a live lease; anything else means the authority picture
    // changed after queueing and the probe must wait or expire.
    return match matching
      .iter()
      .find(|record| sched::standby_holds_authority(&takeover_record(record)))
    {
      Some(record)
        if record.status == "active"
          && sched::lease_ok(&takeover_record(record), now) =>
      {
        Ok(())
      }
      _ => Err("备用端持权租约已失效或已交还，恢复探测不再派发".into()),
    };
  }
  for record in matching {
    let sched_record = takeover_record(record);
    if let Some(reason) = sched::takeover_blocked_reason(&sched_record, now) {
      return Err(format!("{} 执行权{}", record.platform, reason));
    }
    if sched::resource_deferred(&sched_record, now) {
      return Err(format!("{} 主端资源暂缓", record.platform));
    }
  }
  Ok(())
}

fn queue_store_tasks(state: &mut OpsState, plan: &sched::WindowPlan, now: u64) -> (usize, usize) {
  let mut added = 0usize;
  let mut merged = 0usize;
  for store_id in &plan.priority {
    let Some(item) = plan.items.iter().find(|item| item.store.id == *store_id) else {
      continue;
    };
    if item.gate == sched::PlanGate::AlreadyPlanned || state.tasks.iter().any(|task| task.id == item.task_id) {
      continue;
    }
    let store = item.store;
    let mut blocked = false;
    let mut replace_indices = Vec::new();
    for (index, existing) in state.tasks.iter().enumerate().filter(|(_, task)| task.store_id == store.id) {
      // Recovery probes never block or merge real work: they are read-only
      // authority checks, not business collection.
      if existing.probe_only {
        continue;
      }
      // Open per-platform tasks (split rehearsal) keep their in-flight
      // isolation: a whole-store task must never supersede, merge into or
      // re-dispatch channels a platform task already owns. Closed platform
      // tasks fall through and are ignored as before.
      if !existing.platform.is_empty() {
        // Legacy mode only: open platform tasks keep in-flight isolation so a
        // whole-store task never covers or re-dispatches their channels. In
        // split mode the pre-loop ignores platform tasks entirely — each
        // channel is judged independently below.
        if !state.split_platform_tasks && open_task(&existing.status) {
          blocked = true;
        }
        continue;
      }
      if queued_task(&existing.status) {
        if sched::replaces_queued(parse_kind(&existing.kind), plan.kind) {
          replace_indices.push(index);
        } else {
          blocked = true;
        }
      } else if active_task(&existing.status) {
        blocked = true;
      }
    }
    if blocked {
      continue;
    }
    if state.split_platform_tasks {
      // Per-platform split (isolated rehearsal only): one OpsTask per declared
      // channel. An open whole-store task keeps its in-flight isolation and
      // freezes the store; platform tasks of different channels stay
      // independent so a standby-held or offline channel never blocks a
      // healthy sibling.
      let whole_store_open = state.tasks.iter().any(|task| {
        task.store_id == store.id && task.platform.is_empty() && open_task(&task.status)
      });
      if whole_store_open {
        continue;
      }
      for platform in store.channels.iter() {
        let task_id = sched::platform_task_id(&item.task_id, platform);
        if state.tasks.iter().any(|task| task.id == task_id) {
          continue;
        }
        let mut blocked = false;
        let mut replace_indices = Vec::new();
        for (index, existing) in state
          .tasks
          .iter()
          .enumerate()
          .filter(|(_, task)| task.store_id == store.id && task.platform == *platform)
        {
          if existing.probe_only {
            continue;
          }
          if queued_task(&existing.status) {
            if sched::replaces_queued(parse_kind(&existing.kind), plan.kind) {
              replace_indices.push(index);
            } else {
              blocked = true;
            }
          } else if open_task(&existing.status) {
            blocked = true;
          }
        }
        if blocked {
          continue;
        }
        for index in replace_indices.into_iter().rev() {
          if let Some(existing) = state.tasks.get_mut(index) {
            existing.status = "superseded".into();
            existing.error = format!("未开始部分已并入 {}", task_id);
            merged += 1;
          }
        }
        state.tasks.push(OpsTask {
          id: task_id,
          store_id: store.id.into(),
          platform: platform.to_string(),
          kind: kind_key(plan.kind).into(),
          window_start_ms: plan.window_start_ms,
          slot: plan.slot.clone(),
          created_at_ms: now,
          dispatched_at_ms: 0,
          topic_id: state.topics.get(store.id).cloned().unwrap_or_default(),
          request_id: String::new(),
          reply_id: String::new(),
          status: "queued".into(),
          error: String::new(),
          complete_channels: 0,
          expected_channels: 1,
          has_negative: false,
          captured_label: String::new(),
          advice: String::new(),
          channels: vec![],
          evaluations: vec![],
          validated_at_ms: 0,
          generation: 0,
          channel_generations: String::new(),
          channel_evidence: vec![],
          receipt: OpsReceiptTrack::default(),
          probe_only: false,
        });
        added += 1;
      }
      continue;
    }
    for index in replace_indices.into_iter().rev() {
      if let Some(existing) = state.tasks.get_mut(index) {
        existing.status = "superseded".into();
        existing.error = format!("未开始部分已并入 {}", item.task_id);
        merged += 1;
      }
    }
    state.tasks.push(OpsTask {
      id: item.task_id.clone(),
      store_id: store.id.into(),
      platform: String::new(),
      kind: kind_key(plan.kind).into(),
      window_start_ms: plan.window_start_ms,
      slot: plan.slot.clone(),
      created_at_ms: now,
      dispatched_at_ms: 0,
      topic_id: state.topics.get(store.id).cloned().unwrap_or_default(),
      request_id: String::new(),
      reply_id: String::new(),
      status: "queued".into(),
      error: String::new(),
      complete_channels: 0,
      expected_channels: store.channels.len(),
      has_negative: false,
      captured_label: String::new(),
      advice: String::new(),
      channels: vec![],
      evaluations: vec![],
      validated_at_ms: 0,
      generation: 0,
      channel_generations: String::new(),
      channel_evidence: vec![],
      receipt: OpsReceiptTrack::default(),
      probe_only: false,
    });
    added += 1;
  }
  (added, merged)
}

fn queue_negative_events(state: &mut OpsState, events: Vec<sched::NegativeEvent>, now: u64) -> usize {
  let mut added = 0usize;
  for event in events {
    let Some(task) = state.tasks.iter().find(|task| task.id == event.task_id) else {
      continue;
    };
    let kind_label = match event.kind {
      sched::NegativeEventKind::Opened => "open",
      sched::NegativeEventKind::Escalated => "escalated",
      sched::NegativeEventKind::Resolved => "resolved",
    };
    let alert_key = format!("{}|{}|{}", event.task_id, event.card_key, kind_label);
    if state.main_batches.iter().any(|batch| batch.alert_key == alert_key) {
      continue;
    }
    state.main_batches.push(OpsMainBatch {
      kind: kind_key(sched::BatchKind::NegativeAlert).into(),
      source_task_id: task.id.clone(),
      alert_key,
      event_detail: event.detail.clone(),
      window_start_ms: task.window_start_ms,
      slot: task.slot.clone(),
      created_at_ms: now,
      dispatched_at_ms: 0,
      topic_id: state.topics.get(MAIN_ID).cloned().unwrap_or_default(),
      request_id: String::new(),
      reply_id: String::new(),
      status: "queued".into(),
      error: String::new(),
      digest: String::new(),
      fact_fingerprint: String::new(),
      receipt: OpsReceiptTrack::default(),
    });
    added += 1;
  }
  added
}

fn expire_stale_queues(state: &mut OpsState, now: u64) -> usize {
  let mut expired = 0usize;
  for task in &mut state.tasks {
    if queued_task(&task.status) && sched::queue_expired(parse_kind(&task.kind), task.window_start_ms, now) {
      task.status = "expired".into();
      task.error = "排队超过时限未派发，按缺口登记；过期任务不补发，由后续窗口自然覆盖".into();
      expired += 1;
    }
  }
  for batch in &mut state.main_batches {
    // Alerts are not window work: their evidence is already captured, so the
    // expiry clock starts at creation. Window-bound batches expire by window.
    let kind = parse_kind(&batch.kind);
    let base = if kind == sched::BatchKind::NegativeAlert { batch.created_at_ms } else { batch.window_start_ms };
    if queued_task(&batch.status) && sched::queue_expired(kind, base, now) {
      batch.status = "expired".into();
      batch.error = "排队超过时限未派发，按缺口登记；过期任务不补发".into();
      expired += 1;
    }
  }
  expired
}

fn evening_receipts(state: &OpsState, day_start_ms: u64) -> Vec<sched::ReceiptSummary> {
  let day_end = day_start_ms.saturating_add(sched::DAY_MS);
  let mut rows: Vec<&OpsTask> = state
    .tasks
    .iter()
    .filter(|task| {
      !task.probe_only
        && done_task(&task.status)
        && task.window_start_ms >= day_start_ms
        && task.window_start_ms < day_end
    })
    .collect();
  rows.sort_by_key(|task| (task.window_start_ms, task.validated_at_ms));
  rows
    .into_iter()
    .map(|task| sched::ReceiptSummary {
      task_id: task.id.clone(),
      store_id: task.store_id.clone(),
      complete_channels: task.complete_channels,
      expected_channels: task.expected_channels,
      has_negative: task.has_negative,
      captured_label: task.captured_label.clone(),
      advice: task.advice.clone(),
      channels: task.channels.iter().map(core_fact).collect(),
      evaluations: task.evaluations.iter().map(core_eval_fact).collect(),
    })
    .collect()
}

fn build_evening_report(state: &OpsState, day_start_ms: u64, fallback_cutoff_ms: u64) -> String {
  let receipts = evening_receipts(state, day_start_ms);
  let cards = cards_to_sched(&state.negative_cards);
  let sessions = sessions_to_sched(&state.live_sessions);
  let day_end = day_start_ms.saturating_add(sched::DAY_MS);
  let evidence_cutoff_ms = state
    .tasks
    .iter()
    .filter(|task| {
      !task.probe_only
        && done_task(&task.status)
        && task.window_start_ms >= day_start_ms
        && task.window_start_ms < day_end
    })
    .map(|task| task.validated_at_ms)
    .max()
    .unwrap_or(fallback_cutoff_ms);
  sched::local_evening_report(&sched::EveningReportInput {
    receipts: &receipts,
    cards: &cards,
    sessions: &sessions,
    day_start_ms,
    evidence_cutoff_ms,
  })
}

// Split-mode coverage merge: a store counts as covered for the day when a
// whole-store task finished, or — only in split mode — every declared channel
// has its own finished platform task. Legacy mode keeps the old any-task rule.
fn store_covered_for_day(state: &OpsState, store: &sched::StoreSpec, day: u64, day_end: u64) -> bool {
  let done_in_day = |task: &&OpsTask| {
    !task.probe_only && done_task(&task.status) && task.window_start_ms >= day && task.window_start_ms < day_end
  };
  if state
    .tasks
    .iter()
    .any(|task| task.store_id == store.id && task.platform.is_empty() && done_in_day(&task))
  {
    return true;
  }
  if !state.split_platform_tasks {
    return state.tasks.iter().any(|task| task.store_id == store.id && done_in_day(&task));
  }
  store.channels.iter().all(|channel| {
    state.tasks.iter().any(|task| {
      task.store_id == store.id && task.platform == *channel && done_in_day(&task)
    })
  })
}

fn store_recently_validated(state: &OpsState, store: &sched::StoreSpec, cutoff: u64) -> bool {
  let fresh = |task: &&OpsTask| !task.probe_only && done_task(&task.status) && task.validated_at_ms >= cutoff;
  if state
    .tasks
    .iter()
    .any(|task| task.store_id == store.id && task.platform.is_empty() && fresh(&task))
  {
    return true;
  }
  if !state.split_platform_tasks {
    return state.tasks.iter().any(|task| task.store_id == store.id && fresh(&task));
  }
  store.channels.iter().all(|channel| {
    state.tasks.iter().any(|task| {
      task.store_id == store.id && task.platform == *channel && fresh(&task)
    })
  })
}

// Generate the 23:00 report locally and on time even when the serial cloud
// transport is congested. Late validated receipts only ever revise the text;
// the original generation timestamp is never rewritten.
fn update_evening_report(state: &mut OpsState, now: u64) -> Option<String> {
  let mut note = None;
  // Missed-run recovery: if the process slept through yesterday's 23:00 window
  // the day simply has no report — a silent permanent gap. Backfill exactly
  // once per day (dedup on day_start_ms, honest generated_at=now) while the
  // missed day is still the most recent past day. Older days stay gaps by
  // design: expired batches are never replayed. Inserted in day order so the
  // latest-day revision logic below is unaffected.
  let yesterday = sched::beijing_day_start(now).saturating_sub(sched::DAY_MS);
  if now >= yesterday + sched::DAY_MS
    && !state.evening_reports.iter().any(|report| report.day_start_ms == yesterday)
  {
    let text = build_evening_report(state, yesterday, now);
    let day_end = yesterday + sched::DAY_MS;
    let missing = sched::STORES
      .iter()
      .filter(|store| !store_covered_for_day(state, store, yesterday, day_end))
      .count();
    let report = OpsEveningReport {
      day_start_ms: yesterday,
      generated_at_ms: now,
      revised_at_ms: now,
      revisions: 0,
      text,
      missing_stores: missing,
    };
    let pos = state
      .evening_reports
      .iter()
      .position(|r| r.day_start_ms > yesterday)
      .unwrap_or(state.evening_reports.len());
    state.evening_reports.insert(pos, report);
    note = Some(format!(
      "昨日晚报补生成（23:00 窗口漏跑）：{} 店未回按缺项列出，生成时间为实际补生成时刻",
      missing
    ));
  }
  if sched::evening_report_due(now) {
    let day = sched::beijing_day_start(now);
    if !state.evening_reports.iter().any(|report| report.day_start_ms == day) {
      let text = build_evening_report(state, day, now);
      let day_end = day + sched::DAY_MS;
      let missing = sched::STORES
        .iter()
        .filter(|store| !store_covered_for_day(state, store, day, day_end))
        .count();
      state.evening_reports.push(OpsEveningReport {
        day_start_ms: day,
        generated_at_ms: now,
        revised_at_ms: now,
        revisions: 0,
        text,
        missing_stores: missing,
      });
      note = Some(format!(
        "晚报已本地生成（不依赖云端传输）；{} 店未回按缺项列出，迟到回执只修订不改写生成时间",
        missing
      ));
    }
  }
  // Only the latest report is revised; once the next day's report exists the
  // previous one is final. There is no hard cutoff: late validated receipts
  // keep revising the report they belong to.
  if let Some(report) = state.evening_reports.last() {
    let day = report.day_start_ms;
    let generated_at = report.generated_at_ms;
    let old_revisions = report.revisions;
    if now >= generated_at {
      let text = build_evening_report(state, day, generated_at);
      let missing = {
        let day_end = day + sched::DAY_MS;
        sched::STORES
          .iter()
          .filter(|store| !store_covered_for_day(state, store, day, day_end))
          .count()
      };
      let report = state.evening_reports.last_mut().unwrap();
      if text != report.text {
        report.missing_stores = missing;
        report.text = text;
        report.revisions += 1;
        report.revised_at_ms = now;
        if note.is_none() {
          note = Some(format!("晚报按迟到回执第 {} 次修订，原生成时间不变", old_revisions + 1));
        }
      }
    }
  }
  note
}

fn queue_main_batch(state: &mut OpsState, plan: &sched::WindowPlan, now: u64) -> bool {
  if !plan.kind.main_chat()
    || state.main_batches.iter().any(|batch| {
      batch.window_start_ms == plan.window_start_ms && batch.kind == kind_key(plan.kind)
    })
    || state.main_batches.iter().any(|batch| {
      batch.kind == kind_key(plan.kind) && open_task(&batch.status)
    })
  {
    return false;
  }
  state.main_batches.push(OpsMainBatch {
    kind: kind_key(plan.kind).into(),
    source_task_id: String::new(),
    alert_key: String::new(),
    event_detail: String::new(),
    window_start_ms: plan.window_start_ms,
    slot: plan.slot.clone(),
    created_at_ms: now,
    dispatched_at_ms: 0,
    topic_id: state.topics.get(MAIN_ID).cloned().unwrap_or_default(),
    request_id: String::new(),
    reply_id: String::new(),
    status: "queued".into(),
    error: String::new(),
    digest: String::new(),
    fact_fingerprint: String::new(),
    receipt: OpsReceiptTrack::default(),
  });
  true
}

fn prune_state(state: &mut OpsState, now: u64) {
  let keep_after = now.saturating_sub(3 * sched::DAY_MS);
  state.tasks.retain(|task| {
    open_task(&task.status) || task.window_start_ms >= keep_after
  });
  state.main_batches.retain(|batch| {
    open_task(&batch.status) || batch.window_start_ms >= keep_after
  });
  state.live_sessions.retain(|session| {
    session.open || session.last_seen_ms >= keep_after
  });
  state.negative_cards.retain(|card| {
    card.open || card.updated_at_ms >= now.saturating_sub(7 * sched::DAY_MS)
  });
  if state.evening_reports.len() > 7 {
    let drop = state.evening_reports.len() - 7;
    state.evening_reports.drain(0..drop);
  }
}


fn coverage_risk_stores(state: &OpsState, now: u64) -> Vec<String> {
  if now.saturating_sub(state.created_at_ms) < 2 * sched::TEN_MINUTES_MS {
    return Vec::new();
  }
  let cutoff = now.saturating_sub(2 * sched::TEN_MINUTES_MS);
  sched::STORES
    .iter()
    .filter(|store| !store_recently_validated(state, store, cutoff))
    .map(|store| store.id.to_string())
    .collect()
}

// Per-key recovery signals for the mainline/Windows contract: validated
// receipt evidence (ms + producing task id + freshness under the same rule
// the lease renewal uses) alongside executor probe streaks. Read-only view
// of persisted state — no side effects.
fn takeover_status(state: Option<&OpsState>, now: u64) -> Vec<Value> {
  let Some(state) = state else { return Vec::new() };
  state
    .takeovers
    .iter()
    .map(|record| {
      let sched_record = takeover_record(record);
      let (evidence_ms, evidence_task) = takeover_evidence_detail(state, &sched_record);
      let (gap_omission, gap_task, gap_at) = latest_channel_gap(state, &sched_record);
      json!({
        "storeId": record.store_id,
        "platform": record.platform,
        "capability": record.capability,
        "loginGroup": record.login_group,
        "executor": record.executor,
        "primaryExecutor": record.primary_executor,
        "standbyExecutor": record.standby_executor,
        "generation": record.generation,
        "status": record.status,
        "leaseUntilMs": record.lease_until_ms,
        "inFlightTask": record.in_flight_task,
        "submissionUnknown": record.submission_unknown,
        "updatedAtMs": record.updated_at_ms,
        "healthProbeStreak": record.health_probe_streak,
        "readonlyVerified": record.readonly_verified,
        "primaryProbeStreak": record.primary_probe_streak,
        "primaryReadonlyVerified": record.primary_readonly_verified,
        "primaryEvidenceMs": evidence_ms,
        "primaryEvidenceTaskId": evidence_task,
        "primaryEvidenceFresh": evidence_fresh(evidence_ms, now),
        "channelGapOmission": gap_omission,
        "channelGapTaskId": gap_task,
        "channelGapAtMs": gap_at,
        "primaryResourceHeldMs": record.primary_resource_held_ms,
        "primaryResourceDeferred": sched::resource_deferred(&takeover_record(record), now),
        "standbyStopRequestedMs": record.standby_stop_requested_ms,
        "standbyStopConfirmedMs": record.standby_stopped_confirmed_ms,
        "handoverStartedMs": record.handover_started_ms,
        "handoverDeadlineMs": record.handover_started_ms.saturating_add(sched::HANDOVER_DEADLINE_MS),
        "checkpointWindowMs": record.checkpoint_window_ms,
      })
    })
    .collect()
}


// F03 30 格异常投影：最近三个 10 分钟窗 × 现行六实体十路。
// 纯派生只读视图——probe_only 不进入；整店旧任务按渠道拆格，裂路任务只填本渠道；
// 未决格显式 noResend，不把未回事实补零或冒充已采。
fn grid_count_positive(value: &str) -> bool {
  value.trim().parse::<u64>().map(|n| n > 0).unwrap_or(false)
}

fn grid_live_anomaly(status: &str) -> bool {
  matches!(status, "中断" | "无法确认")
}

fn grid_ads_anomaly(status: &str) -> bool {
  matches!(status, "需优化" | "异常" | "无法确认")
}

fn grid_review_fact(channel: Option<&OpsChannelFact>, evaluation: Option<&OpsEvaluationFact>) -> (String, bool) {
  let negative = channel.map(|row| row.negative.as_str()).unwrap_or("");
  let blocker = evaluation.map(|row| row.blocker.as_str()).unwrap_or("");
  let check_or_failed = evaluation.is_some_and(|row| {
    grid_count_positive(&row.needs_check) || grid_count_positive(&row.failed)
  });
  let negative_anomaly = matches!(negative, "新增差评" | "好评含负面" | "无法确认");
  let anomaly = negative_anomaly || !blocker.trim().is_empty() || check_or_failed;
  let mut status = negative.to_string();
  if status.is_empty() && !blocker.is_empty() {
    status = blocker.to_string();
  }
  if status.is_empty() {
    if let Some(row) = evaluation {
      status = format!("待核{}/失败{}", row.needs_check, row.failed);
    }
  }
  (status, anomaly)
}

fn grid_channel_fact<'a>(task: &'a OpsTask, platform: &str) -> Option<&'a OpsChannelFact> {
  task.channels.iter().find(|row| row.platform == platform).or_else(|| {
    if task.platform == platform { task.channels.first() } else { None }
  })
}

fn grid_evaluation_fact<'a>(task: &'a OpsTask, platform: &str) -> Option<&'a OpsEvaluationFact> {
  task.evaluations.iter().find(|row| row.platform == platform).or_else(|| {
    if task.platform == platform { task.evaluations.first() } else { None }
  })
}

fn grid_task_matches(task: &OpsTask, route: &sched::RouteSpec, window_start_ms: u64) -> bool {
  if task.probe_only || task.store_id != route.store_id || task.window_start_ms != window_start_ms {
    return false;
  }
  if task.platform == route.platform {
    return true;
  }
  // 空 platform 是旧整店任务，覆盖本店全部声明渠道；非空裂路任务绝不倒灌别路。
  task.platform.is_empty()
}

fn grid_task_rank(task: &OpsTask) -> u64 {
  task.validated_at_ms.max(task.dispatched_at_ms).max(task.created_at_ms)
}

fn choose_grid_task<'a>(tasks: &'a [OpsTask], route: &sched::RouteSpec, window_start_ms: u64) -> Option<&'a OpsTask> {
  let mut best: Option<&OpsTask> = None;
  let mut best_key = (0u8, 0u64);
  for task in tasks.iter().filter(|task| grid_task_matches(task, route, window_start_ms)) {
    let exact = if task.platform == route.platform { 1u8 } else { 0u8 };
    let key = (exact, grid_task_rank(task));
    if best.is_none() || key > best_key {
      best = Some(task);
      best_key = key;
    }
  }
  best
}

fn anomaly_grid_json(state: Option<&OpsState>, now: u64) -> Value {
  let tasks: &[OpsTask] = match state {
    Some(state) => state.tasks.as_slice(),
    None => &[],
  };
  let routes = sched::ten_routes();
  let current = sched::window_start(now);
  let mut cells: Vec<Value> = Vec::new();
  let (mut recorded, mut unresolved, mut gaps, mut missing) = (0usize, 0usize, 0usize, 0usize);
  let (mut live_anomalies, mut ads_anomalies, mut review_anomalies) = (0usize, 0usize, 0usize);
  for round_index in 0..3u64 {
    let start = current.saturating_sub((2 - round_index) * sched::TEN_MINUTES_MS);
    for route in &routes {
      let task = choose_grid_task(tasks, route, start);
      let mut cell_state = "missing";
      let mut reason = "本格无任务记录".to_string();
      let mut live_status = String::new();
      let mut live_anomaly = false;
      let mut ads_status = String::new();
      let mut ads_anomaly = false;
      let mut review_status = String::new();
      let mut review_anomaly = false;
      let mut fingerprint = String::new();
      if let Some(task) = task {
        if open_task(&task.status) {
          cell_state = "unresolved";
          reason = "任务未决，保留原任务不重发".into();
        } else if done_task(&task.status) {
          let channel = grid_channel_fact(task, route.platform);
          let evaluation = grid_evaluation_fact(task, route.platform);
          if let Some(channel) = channel {
            cell_state = "recorded";
            reason.clear();
            live_status = channel.live.clone();
            live_anomaly = grid_live_anomaly(&live_status);
            ads_status = channel.ads.clone();
            ads_anomaly = grid_ads_anomaly(&ads_status);
            let review = grid_review_fact(Some(channel), evaluation);
            review_status = review.0;
            review_anomaly = review.1;
            fingerprint = format!(
              "{}|live:{}|ads:{}|review:{}|pending:{}|drafted:{}|needsCheck:{}|failed:{}|blocker:{}",
              route.platform,
              live_status,
              ads_status,
              review_status,
              evaluation.map(|row| row.pending.as_str()).unwrap_or(""),
              evaluation.map(|row| row.drafted.as_str()).unwrap_or(""),
              evaluation.map(|row| row.needs_check.as_str()).unwrap_or(""),
              evaluation.map(|row| row.failed.as_str()).unwrap_or(""),
              evaluation.map(|row| row.blocker.as_str()).unwrap_or(""),
            );
          } else {
            cell_state = "gap";
            reason = "已完成任务缺少本渠道事实行".into();
          }
        } else {
          cell_state = "gap";
          reason = format!("任务未形成有效回执：{}", task.status);
        }
      }
      match cell_state {
        "recorded" => recorded += 1,
        "unresolved" => unresolved += 1,
        "gap" => gaps += 1,
        _ => missing += 1,
      }
      if live_anomaly { live_anomalies += 1; }
      if ads_anomaly { ads_anomalies += 1; }
      if review_anomaly { review_anomalies += 1; }
      let mut anomalies: Vec<&str> = Vec::new();
      if live_anomaly { anomalies.push("live"); }
      if ads_anomaly { anomalies.push("ads"); }
      if review_anomaly { anomalies.push("review"); }
      cells.push(json!({
        "key": format!("{}|{}|{}", start, route.store_id, route.platform),
        "round": round_index + 1,
        "windowStartMs": start,
        "slot": task.map(|task| task.slot.clone()).unwrap_or_else(|| sched::slot_label(start)),
        "storeId": route.store_id,
        "brand": route.brand,
        "entity": route.entity,
        "platform": route.platform,
        "sharedLogin": route.shared_login,
        "requiresStoreReverification": route.shared_login.is_some(),
        "taskId": task.map(|task| task.id.as_str()).unwrap_or(""),
        "taskKind": task.map(|task| task.kind.as_str()).unwrap_or(""),
        "taskStatus": task.map(|task| task.status.as_str()).unwrap_or(""),
        "state": cell_state,
        "noResend": cell_state == "unresolved",
        "live": {"status": live_status, "anomaly": live_anomaly},
        "ads": {"status": ads_status, "anomaly": ads_anomaly},
        "review": {"status": review_status, "anomaly": review_anomaly},
        "anomalies": anomalies,
        "fingerprint": fingerprint,
        "updatedAtMs": task.map(grid_task_rank).unwrap_or(0),
        "reason": reason,
      }));
    }
  }
  let cell_count = cells.len();
  json!({
    "schema": "ops-anomaly-grid-v1",
    "generatedAtMs": now,
    "windowMs": sched::TEN_MINUTES_MS,
    "rounds": 3,
    "routeCount": sched::TEN_ROUTE_COUNT,
    "cells": cells,
    "summary": {
      "cells": cell_count,
      "recorded": recorded,
      "unresolved": unresolved,
      "gaps": gaps,
      "missing": missing,
      "liveAnomalies": live_anomalies,
      "adsAnomalies": ads_anomalies,
      "reviewAnomalies": review_anomalies,
    },
  })
}

fn status_json(
  enabled: bool,
  summary: String,
  state: Option<&OpsState>,
  now: u64,
) -> Value {
  let (active, queued, done, late_done, rejected, errors, timeouts, superseded, coverage) = if let Some(state) = state {
    (
      state.tasks.iter().filter(|t| active_task(&t.status)).count()
        + state.main_batches.iter().filter(|b| active_task(&b.status)).count(),
      state.tasks.iter().filter(|t| queued_task(&t.status)).count()
        + state.main_batches.iter().filter(|b| queued_task(&b.status)).count(),
      state.tasks.iter().filter(|t| t.status == "done").count()
        + state.main_batches.iter().filter(|b| b.status == "done").count(),
      state.tasks.iter().filter(|t| t.status == "late_done").count()
        + state.main_batches.iter().filter(|b| b.status == "late_done").count(),
      state.tasks.iter().filter(|t| t.status == "rejected").count()
        + state.main_batches.iter().filter(|b| b.status == "rejected").count(),
      state.tasks.iter().filter(|t| t.status == "error").count()
        + state.main_batches.iter().filter(|b| b.status == "error").count(),
      state.tasks.iter().filter(|t| t.status == "timeout").count()
        + state.main_batches.iter().filter(|b| b.status == "timeout").count(),
      state.tasks.iter().filter(|t| t.status == "superseded").count(),
      receipt_digest(state, now),
    )
  } else {
    (0, 0, 0, 0, 0, 0, 0, 0, sched::coverage_digest(&[], now))
  };
  let expired = state.map(|state| {
    state.tasks.iter().filter(|t| t.status == "expired").count()
      + state.main_batches.iter().filter(|b| b.status == "expired").count()
  }).unwrap_or(0);
  let parked = state.map(|state| {
    state.tasks.iter().filter(|t| t.status == "parked").count()
      + state.main_batches.iter().filter(|b| b.status == "parked").count()
  }).unwrap_or(0);
  let parked_blocking: Vec<String> = state.map(|state| {
    let mut out: Vec<String> = Vec::new();
    for task in state.tasks.iter().filter(|t| t.status == "parked") {
      if let Some(store) = sched::STORES.iter().find(|store| store.id == task.store_id) {
        let note = if let Some(group) = store.shared_login {
          format!("{} 审批挂起；共用登录 {} 门店显式等待，系统不代批", store.id, group)
        } else {
          format!("{} 审批挂起；独立资源不影响其他门店，系统不代批", store.id)
        };
        if !out.contains(&note) {
          out.push(note);
        }
      }
    }
    for batch in state.main_batches.iter().filter(|b| b.status == "parked") {
      let note = format!("主聊{}审批挂起，系统不代批，迟到回执只修订", parse_kind(&batch.kind).label());
      if !out.contains(&note) {
        out.push(note);
      }
    }
    out
  }).unwrap_or_default();
  let evening = state.and_then(|state| {
    state.evening_reports.last().map(|report| {
      let clock = production_report_clock(report.day_start_ms, report.generated_at_ms, "ops-evening-v1");
      json!({
        "generatedAt": report.generated_at_ms,
        "revisedAt": report.revised_at_ms,
        "revisions": report.revisions,
        "missingStores": report.missing_stores,
        "text": report.text,
        "businessDay": clock.business_day,
        "collectedAt": clock.collected_at,
        "tradeDay": clock.trade_day,
        "sourceVersion": clock.source_version,
      })
    })
  });
  let coverage_risk = state.map(|state| coverage_risk_stores(state, now)).unwrap_or_default();
  let mut queued_wait_seconds = 0u64;
  let mut max_dispatch_delay_seconds = 0u64;
  let delay_cutoff = now.saturating_sub(24 * 3_600_000);
  if let Some(state) = state {
    for (created, dispatched, status) in state
      .tasks
      .iter()
      .map(|t| (t.created_at_ms, t.dispatched_at_ms, t.status.as_str()))
      .chain(state.main_batches.iter().map(|b| (b.created_at_ms, b.dispatched_at_ms, b.status.as_str())))
    {
      if queued_task(status) {
        queued_wait_seconds = queued_wait_seconds.max(now.saturating_sub(created) / 1000);
      }
      if dispatched > 0 && created >= delay_cutoff {
        max_dispatch_delay_seconds = max_dispatch_delay_seconds.max(dispatched.saturating_sub(created) / 1000);
      }
    }
  }
  json!({
    "enabled": enabled,
    "summary": summary,
    "splitSeats": state.is_some_and(|s| !s.store_seats.is_empty()),
    "actualParallelism": ACTUAL_PARALLELISM,
    "logicalParallelism": sched::MAX_LOGICAL_PARALLEL,
    "activeTasks": active,
    "queuedTasks": queued,
    "queuedWaitSeconds": queued_wait_seconds,
    "maxDispatchDelaySeconds": max_dispatch_delay_seconds,
    "doneTasks": done,
    "lateDoneTasks": late_done,
    "rejectedTasks": rejected,
    "errorTasks": errors,
    "timeoutTasks": timeouts,
    "supersededTasks": superseded,
    "expiredTasks": expired,
    "parkedTasks": parked,
    "parkedBlocking": parked_blocking,
    "takeovers": takeover_status(state, now),
    "anomalyGrid": anomaly_grid_json(state, now),
    "eveningReport": evening,
    "historicalConsume": consume_historical_ops_reports(
      &[HISTORICAL_710_SAMPLE],
      &std::collections::BTreeSet::new(),
    ),
    "coverage": coverage,
    "coverageRisk": coverage_risk,
    "evaluationMode": "21:30 只拟稿，不对客发送",
    "splitPlatformTasks": state.map(|state| state.split_platform_tasks).unwrap_or(false),
    "resourceMutex": if sched::can_run_together(&sched::STORES[4], &sched::STORES[5], false) {
      "资源互斥登记异常"
    } else {
      "S5/S6 共用登录互斥；共用桌面前台操作互斥；当前云端账号串行"
    },
    "reportDeadline": "23:00",
    "reconcileDeadline": "09:30",
  })
}

impl SessionManager {
  // Pure read-only authority check for adapters and rehearsal: loads the
  // persisted snapshot and answers one query. No topics, queues, leases,
  // probe files or state are created, mutated, saved or archived — safe to
  // call from isolated previews.
  // H51Z2 面板接管核验只读源:与 ops_authority 同纪律——只加载持久快照,
  // 不建话题、不扫描、不入队、不 takeover_tick、不保存。注意 ops_report("status")
  // 会执行扫描与 takeover_tick 并改写状态,不得作为面板被动数据源。
  // 无登记状态即报错(缺源阻断),不返回空表冒充「已接入无键」。
  pub(crate) async fn ops_takeover_view(self: &Arc<Self>) -> Result<Value, String> {
    if !cfg!(desktop) {
      return Err("仅桌面端支持接管只读视图".into());
    }
    let now = now_ms();
    let locked = self.inner.lock().await;
    if locked.store.settings.team_mode_enabled {
      return Err("请在本机个人模式查看六店巡检接管".into());
    }
    let path = state_path(&locked.app_data_dir);
    let Some(state) = load_state(&path)? else {
      return Err("缺源:本机六店巡检尚未登记,无接管快照".into());
    };
    Ok(json!({
      "readOnly": true,
      "readAtMs": now,
      "stateUpdatedAtMs": state.updated_at_ms,
      "lastTickMs": state.last_tick_ms,
      "takeovers": takeover_status(Some(&state), now),
    }))
  }

  pub(crate) async fn ops_authority(
    self: &Arc<Self>,
    query: &Value,
  ) -> Result<Value, String> {
    if !cfg!(desktop) {
      return Err("仅桌面端支持接管核权查询".into());
    }
    let now = now_ms();
    let locked = self.inner.lock().await;
    if locked.store.settings.team_mode_enabled {
      return Err("请在本机个人模式管理六店巡检".into());
    }
    let path = state_path(&locked.app_data_dir);
    let state = load_state(&path)?.unwrap_or_else(|| OpsState::new("", now));
    let text = |key: &str| query.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let generation = query.get("generation").and_then(Value::as_u64).unwrap_or(0);
    let at_ms = query.get("atMs").and_then(Value::as_u64).unwrap_or(now);
    let authority = sched::AuthorityQuery {
      store_id: &text("storeId"),
      platform: &text("platform"),
      capability: &text("capability"),
      login_group: &text("loginGroup"),
      executor: &text("executor"),
      generation,
      at_ms,
    };
    let records = takeovers_to_sched(&state.takeovers);
    let decision = sched::authority_query(&records, &authority);
    let (granted, reason) = match decision {
      sched::AuthorityDecision::Granted => (true, ""),
      sched::AuthorityDecision::Denied(reason) => (false, reason),
    };
    Ok(json!({
      "granted": granted,
      "reason": reason,
      "queriedAtMs": now,
      "recordCount": records.len(),
    }))
  }

  pub(crate) async fn ops_report(
    self: &Arc<Self>,
    app: &AppHandle,
    action: &str,
  ) -> Result<Value, String> {
    static OPS_TICK_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    let _guard = if action == "tick" {
      let lock = OPS_TICK_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
      match lock.try_lock() {
        Ok(guard) => Some(guard),
        Err(_) => {
          return Ok(json!({
            "enabled": true,
            "summary": "上一轮六店巡检调度仍在处理，未重复触发",
            "actualParallelism": ACTUAL_PARALLELISM,
          }));
        }
      }
    } else {
      None
    };
    self.ops_report_inner(app, action).await
  }

  async fn ops_report_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    action: &str,
  ) -> Result<Value, String> {
    let enroll = action == "enable_split";
    let action = if enroll { "enable" } else { action };
    if !matches!(action, "status" | "enable" | "disable" | "tick") {
      return Err("不支持的六店巡检操作".into());
    }
    if !cfg!(desktop) {
      return Err("仅桌面端支持六店定时巡检".into());
    }
    let now = now_ms();
    let mut locked = self.inner.lock().await;
    if locked.store.settings.team_mode_enabled {
      return Err("请在本机个人模式管理六店巡检".into());
    }
    let path = state_path(&locked.app_data_dir);
    // Cross-process exclusion: every action below loads, mutates and saves
    // the same state file. A second App instance must see Busy, not a
    // torn read-modify-write. Held until the function returns — including
    // the dispatch awaits — so sends stay single-executor too.
    let _state_lock = match OpsStateLock::acquire(&locked.app_data_dir, now)? {
      StateLockAcquire::Held(lock) => lock,
      StateLockAcquire::Busy => {
        return Ok(status_json(
          true,
          "另一进程正在处理六店巡检登记，本次未重复触发".into(),
          None,
          now,
        ));
      }
    };
    if action == "disable" {
      let mut state_opt = load_state(&path)?;
      if let Some(mut state) = state_opt.take() {
        state.enabled = false;
        state.updated_at_ms = now;
        save_state(&path, &state)?;
        return Ok(status_json(false, "六店巡检已关闭；既有旁聊、消息和回执审计保留".into(), Some(&state), now));
      }
      return Ok(status_json(false, "六店巡检已关闭；尚未有过启用登记".into(), None, now));
    }
    let mut state_opt = load_state(&path)?;
    if state_opt.is_none() && action != "enable" {
      return Ok(status_json(false, "尚未启用六店巡检".into(), None, now));
    }
    if state_opt.as_ref().is_some_and(|state| !state.enabled) && action != "enable" {
      return Ok(status_json(false, "六店巡检已关闭；既有旁聊、消息和回执审计保留".into(), state_opt.as_ref(), now));
    }
    let enabled = state_opt.as_ref().is_some_and(|state| state.enabled);
    let (acc, key) = match ops_account(&locked) {
      Ok(pair) => pair,
      Err(summary) => return Ok(status_json(enabled, summary, state_opt.as_ref(), now)),
    };
    let ops_data_dir = locked.app_data_dir.clone();
    let mut chats = locked
      .store
      .cue_direct_chats
      .iter()
      .filter(|c| c.provider_id.as_ref().is_some_and(|p| p.is_muse()) && c.account_uuid == key.uuid);
    let Some(chat) = chats.next() else {
      return Ok(status_json(enabled, "请先打开 02 独立旁聊后再启用六店巡检".into(), state_opt.as_ref(), now));
    };
    if chats.next().is_some() {
      return Ok(status_json(enabled, "暂停 · 多个 02 会话待核对".into(), state_opt.as_ref(), now));
    }
    if state_opt.is_none() {
      state_opt = Some(OpsState::new(&key.uuid, now));
    }
    let mut state = state_opt.unwrap();
    if state.account != key.uuid {
      return Ok(status_json(state.enabled, "暂停 · 六店巡检登记账号与 02 不符".into(), Some(&state), now));
    }
    if action == "enable" {
      state.enabled = true;
    }
    if enroll && state.store_seats.is_empty() {
      if !state.tasks.is_empty() || !state.takeovers.is_empty() || !state.main_batches.is_empty() {
        return Err("已有单席任务或接管登记，请先完成交接，保留原绑定".into());
      }
      state.store_seats = split_enrollment(&locked.store.accounts, &key.uuid)?;
    }
    if !state.store_seats.is_empty() && (state.store_seats.len() != SPLIT_SEATS.len()
        || SPLIT_SEATS.iter().any(|(id, _)| !state.store_seats.contains_key(*id))) {
      return Err("分店登记不完整，暂停派发".into());
    }
    let primary = locked.store.cue_direct_chats.iter().position(|c| std::ptr::eq(c, chat)).ok_or("02 会话丢失")?;
    ensure_topics(&mut locked.store.cue_direct_chats[primary], &mut state, now);
    let chats = &locked.store.cue_direct_chats;
    let chat = &chats[primary];
    let (scan_changed, negative_events) = scan_routed(chat, chats, &mut state, now);
    let alerts_added = queue_negative_events(&mut state, negative_events, now);
    let expired_count = expire_stale_queues(&mut state, now);
    let evening_note = update_evening_report(&mut state, now);
    let takeover = takeover_tick(&mut state, &ops_data_dir, now);
    let probe_batches = takeover.batches;
    let probes_applied = takeover.applied;
    let probes_rejected = takeover.rejected;
    prune_state(&mut state, now);
    state.last_tick_ms = now;
    state.updated_at_ms = now;

    let should_run = matches!(action, "enable" | "tick");
    let mut dispatches: Vec<PendingOpsDispatch> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    if alerts_added > 0 {
      notes.push(format!("新增 {} 条主聊负面同卡更新", alerts_added));
    }
    if expired_count > 0 {
      notes.push(format!("{} 个排队项超过时限按缺口登记，不补发过期任务", expired_count));
    }
    if let Some(note) = evening_note {
      notes.push(note);
    }
    if probes_applied > 0 {
      notes.push(format!("已受理 {} 条接管探测报告", probes_applied));
    }
    if probes_rejected > 0 {
      notes.push(format!("{} 条接管探测报告被拒（代次/主体/时效/乱序不符），已留审计", probes_rejected));
    }
    notes.extend(takeover.notes);
    let runtimes = runtime_states(&state);
    let plan = sched::plan_window(now, &runtimes);
    if should_run {
      // Same-day catch-up runs BEFORE the live window: a missed special
      // window (asleep/startup-late) keeps priority over routine inspection
      // merges, queues under its ORIGINAL window stamp inside the kind TTL,
      // and task-id dedup keeps repeated ticks from double-queueing. The
      // live inspection window then merges around it normally.
      for missed in sched::missed_special_windows(now) {
        let catchup = sched::plan_window_at(missed, &runtime_states(&state));
        let (catch_added, _) = queue_store_tasks(&mut state, &catchup, now);
        let catch_main = queue_main_batch(&mut state, &catchup, now);
        if catch_added > 0 || catch_main {
          notes.push(format!(
            "补查错过窗口 {}（{}）新增 {} 个分店检查项{}",
            sched::bj_label(missed),
            catchup.kind.label(),
            catch_added,
            if catch_main { "，含主聊批次" } else { "" }
          ));
        }
      }
      let (added, merged) = queue_store_tasks(&mut state, &plan, now);
      let main_added = queue_main_batch(&mut state, &plan, now);
      if added > 0 || main_added {
        let mut parts = Vec::new();
        if added > 0 {
          parts.push(format!("新增 {} 个分店检查项", added));
        }
        if main_added {
          parts.push(format!("新增主聊{}", plan.kind.label()));
        }
        if merged > 0 {
          parts.push(format!("{} 个未开始旧项已合并", merged));
        }
        notes.push(parts.join("，"));
      }
      if non_ops_busy(chat, &state.topics) {
        notes.push("02 其他旁聊忙碌，本轮只排队不抢占经营通道".into());
      } else if ops_transport_busy(chat, &state) {
        notes.push("02 云端旁聊当前串行且已有传输在途，后续任务按优先级排队".into());
      } else {
        let parked_groups = parked_login_groups(&state);
        let (mut pick, blocked) = choose_dispatch(&state, &parked_groups, now);
        for reason in blocked {
          notes.push(format!("{reason}，该店等待并登记，其余门店继续串行"));
        }
        // Re-validate at the mutation boundary: the pick was screened against
        // takeover state earlier in this pass; clearance binds task id,
        // executor, channel, lease and handover/stop state once more before
        // anything is marked sent. A failed check keeps the task queued.
        if let Some((false, index)) = pick {
          let task = &state.tasks[index];
          if let Err(reason) = dispatch_clearance(&state, task, now) {
            notes.push(format!("派发前复核拦截 {}：{reason}，任务保持排队", task.id));
            pick = None;
          }
        }
        if let Some((is_main, index)) = pick {
        if is_main {
          let chat = &mut locked.store.cue_direct_chats[primary];
          let (kind_text, source_task_id, event_detail, slot, topic_id, created_at) = {
            let batch = &state.main_batches[index];
            (
              batch.kind.clone(),
              batch.source_task_id.clone(),
              batch.event_detail.clone(),
              batch.slot.clone(),
              batch.topic_id.clone(),
              batch.created_at_ms,
            )
          };
          let kind = parse_kind(&kind_text);
          let base_digest = receipt_digest(&state, now);
          let fact_fingerprint = receipt_fact_fingerprint(&state, now);
          let digest = match (source_task_id.is_empty(), event_detail.is_empty()) {
            (true, true) => base_digest,
            (true, false) => format!("{event_detail}；{base_digest}"),
            (false, true) => format!("触发任务：{source_task_id}；{base_digest}"),
            (false, false) => format!("{event_detail}；触发任务：{source_task_id}；{base_digest}"),
          };
          let unchanged_no_model_call = kind != sched::BatchKind::NegativeAlert
            && state.main_batches.iter().any(|batch| {
              batch.kind == kind_text && done_task(&batch.status) && batch.fact_fingerprint == fact_fingerprint
            });
          if unchanged_no_model_call {
            let batch = &mut state.main_batches[index];
            batch.status = "unchanged".into();
            batch.error = "unchanged_no_model_call：事实摘要无变化，未重复调用模型".into();
            batch.digest = digest.clone();
            batch.fact_fingerprint = fact_fingerprint.clone();
            notes.push(format!("主聊{}事实摘要无变化，unchanged_no_model_call，本次未调用模型", kind.label()));
          }
          if !unchanged_no_model_call {
          let task_prompt = sched::main_task_prompt(kind, &slot, &digest);
          let prompt = {
            let messages = topic_messages_mut(chat, &topic_id).ok_or("02 经营主聊话题不可用")?;
            if messages.is_empty() {
              format!("{}\n\n{}", sched::main_bootstrap_prompt(), task_prompt)
            } else {
              task_prompt
            }
          };
          let (q, mut a) = ops_message_pair(&key, now, prompt.clone());
          let (user_id, reply_id) = (q.id.clone(), a.id.clone());
          let receipt_target = ops_main_receipt_target(&topic_id);
          attach_ops_receipt_binding(&q, &mut a, &key, &user_id, &receipt_target, 0, 1);
          {
            let messages = topic_messages_mut(chat, &topic_id).ok_or("02 经营主聊话题不可用")?;
            messages.extend([q, a]);
          }
          {
            let batch = &mut state.main_batches[index];
            batch.request_id = user_id.clone();
            batch.reply_id = reply_id.clone();
            batch.status = "sent".into();
            batch.dispatched_at_ms = now;
            batch.digest = digest;
            batch.fact_fingerprint = fact_fingerprint;
            batch.receipt.member_key = Some(key.clone());
            batch.receipt.target = receipt_target.clone();
          }
          dispatches.push(PendingOpsDispatch {
            key: key.clone(),
            proxy: Self::resolve_account_effective_proxy(&locked.store, &acc)?,
            timezone: acc.timezone.clone(),
            prompt,
            user_id,
            reply_id,
          });
          notes.push(format!(
            "已提交 02 主聊{}，排队 {} 秒；未收到的分店留空",
            kind.label(),
            now.saturating_sub(created_at) / 1000
          ));
          }
        } else {
          let (task_id, store_id, kind_text, window_start, slot, topic_id, created_at, platform, probe_only) = {
            let task = &state.tasks[index];
            (
              task.id.clone(),
              task.store_id.clone(),
              task.kind.clone(),
              task.window_start_ms,
              task.slot.clone(),
              task.topic_id.clone(),
              task.created_at_ms,
              task.platform.clone(),
              task.probe_only,
            )
          };
          let Some(store) = sched::STORES.iter().find(|store| store.id == store_id) else {
            return Err("排队任务门店不在六实体范围".into());
          };
          let kind = parse_kind(&kind_text);
          let (acc, key, pos) = if let Some(id) = state.store_seats.get(store.id) {
            let (_, alias) = SPLIT_SEATS.iter().find(|(s, _)| *s == store.id).ok_or("分店未登记")?;
            let mut matches = locked.store.accounts.iter().filter(|a| a.provider_id.is_muse() && a.uuid == *id);
            let seat = matches.next().ok_or("分店席位缺失")?.clone();
            if matches.next().is_some() || seat.alias != *alias || seat.auth_state != AuthState::Authenticated || seat.uuid == key.uuid {
              return Err(format!("{} 席位变更或离线，未回退其他账号", store.brand));
            }
            let seat_key = AccountKey {provider_id: seat.provider_id.clone(), uuid: seat.uuid.clone()};
            let chats = &mut locked.store.cue_direct_chats;
            let pos = if let Some(pos) = chats.iter().position(|c| c.account_uuid == *id && c.provider_id.as_ref().is_some_and(|p| p.is_muse())) {
              pos
            } else {
              chats.push(CueDirectChatRecord { provider_id: Some(seat.provider_id.clone()), account_uuid: id.clone(),
                thread_url: None, last_remote_event_id: None, active_topic_id: None, active_topic_title: None,
                archived_topics: vec![], messages: vec![] });
              chats.len()-1
            };
            if assigned_chat(&chats[primary], chats, Some(id)).is_none() || non_ops_busy(&chats[pos], &state.topics) || ops_transport_busy(&chats[pos], &state) {
              return Err(format!("{} 席位忙碌或会话重复，未派发", store.brand));
            }
            (seat, seat_key, pos)
          } else { (acc.clone(), key.clone(), primary) };
          let chat = &mut locked.store.cue_direct_chats[pos];
          let task = sched::task_spec(store, kind, window_start);
          let expected_id = sched::scoped_task_id(store, &task, &platform, probe_only);
          if expected_id.as_deref() != Some(task_id.as_str()) || task.slot != slot
            || topic_id != sched::store_topic_id(store.id)
          {
            return Err("排队任务与门店旁聊、渠道或时间窗不符，已停止派发".into());
          }
          // The prompt must carry the actual (possibly platform-scoped) task
          // id — receipts echo it verbatim and scan validates against task.id.
          if topic_messages(chat, &topic_id).is_none() {
            chat.archived_topics.push(DirectChatTopic {id:topic_id.clone(),title:format!("门店巡检 · {} {}",store.brand,store.entity),
              thread_url:None,last_remote_event_id:None,updated_at_ms:now,messages:vec![]});
          }
          let mut prompt_task = task;
          prompt_task.task_id = task_id.clone();
          let task = prompt_task;
          let prompt = if probe_only {
            sched::store_recovery_probe_prompt(store, &task, &platform, sched::capability_for_kind(kind))
          } else {
            let messages = topic_messages_mut(chat, &topic_id).ok_or("门店旁聊话题不可用")?;
            if platform.is_empty() {
              if messages.is_empty() {
                sched::store_bootstrap_prompt(store, &task)
              } else {
                sched::store_task_prompt(store, &task)
              }
            } else if messages.is_empty() {
              sched::store_platform_bootstrap_prompt(store, &task, &platform)
            } else {
              sched::store_platform_task_prompt(store, &task, &platform)
            }
          };
          let generation = takeover_min_generation(&state, &store_id, kind, &platform);
          let channel_generations = channel_generations_stamp(&state, &store_id, kind, &platform);
          let receipt_target = ops_store_receipt_target(&store_id, &platform, &topic_id);
          let (q, mut a) = ops_message_pair(&key, now, prompt.clone());
          attach_ops_receipt_binding(&q, &mut a, &key, &task_id, &receipt_target, generation, 1);
          let (user_id, reply_id) = (q.id.clone(), a.id.clone());
          {
            let messages = topic_messages_mut(chat, &topic_id).ok_or("门店旁聊话题不可用")?;
            messages.extend([q, a]);
          }
          {
            let queued = &mut state.tasks[index];
            queued.request_id = user_id.clone();
            queued.reply_id = reply_id.clone();
            queued.status = "sent".into();
            queued.dispatched_at_ms = now;
            queued.generation = generation;
            queued.channel_generations = channel_generations;
            queued.receipt.member_key = Some(key.clone());
            queued.receipt.target = receipt_target.clone();
          }
          dispatches.push(PendingOpsDispatch {
            key: key.clone(),
            proxy: Self::resolve_account_effective_proxy(&locked.store, &acc)?,
            timezone: acc.timezone.clone(),
            prompt,
            user_id,
            reply_id,
          });
          notes.push(format!(
            "已提交 {} {}{}，排队 {} 秒；当前云端串行，其余分店在队列中显式等待",
            store.id,
            store.brand,
            kind.label(),
            now.saturating_sub(created_at) / 1000
          ));
        }
        } else {
          notes.push("本窗无待派发任务；缺口和迟到修订继续按店登记".into());
        }
      }
    }

    locked.persist_metadata()?;
    save_state(&path, &state)?;
    archive_probe_batches(&mut state, &probe_batches);
    let snap = Self::snapshot_from_locked(&locked);
    let digest = receipt_digest(&state, now);
    drop(locked);
    self.emit_snapshot(app, &snap);
    for dispatch in dispatches {
      self.dispatch_direct_turn_with_brain_targets(
        app,
        dispatch.key,
        dispatch.proxy,
        dispatch.timezone,
        None,
        Vec::new(),
        dispatch.prompt,
        vec![],
        None,
        None,
        None,
        Some(dispatch.user_id),
        dispatch.reply_id,
        false,
        None,
      );
    }
    let base = if notes.is_empty() {
      if action == "status" {
        "已启用 · 北京时间每 10 分钟巡检；当前云端串行，延误显式报告".to_string()
      } else {
        "本窗无新任务，继续等待既有回执".to_string()
      }
    } else {
      notes.join("；")
    };
    let summary = if scan_changed {
      format!("{base}；已回读并更新回执")
    } else {
      base
    };
    let mut value = status_json(true, summary, Some(&state), now);
    if let Some(obj) = value.as_object_mut() {
      obj.insert("slot".into(), json!(plan.slot));
      obj.insert("batch".into(), json!(kind_key(plan.kind)));
      obj.insert("coverage".into(), json!(digest));
    }
    Ok(value)
  }
}

// D02: keep 业务日 / 采集时间 / 交易日 / 来源版本 as four independent fields.
// Missing metrics stay None — never fill zero. Already-submitted keys are not retransmitted.
pub const HISTORICAL_710_SAMPLE: &str =
  "苏杭汇,抖音来客,2026-07-10,2026-07-11T09:15:00+08:00,2026-07-10,hist-r76-v4,128人,6,3";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpsReportStamp {
  pub business_day: String,
  pub collected_at: String,
  pub trade_day: String,
  pub source_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpsReportSample {
  pub store: String,
  pub platform: String,
  pub stamp: OpsReportStamp,
  pub exposure: Option<u64>,
  pub favorites: Option<u64>,
  pub reviews: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpsReportRetransmit {
  Hold { reason: &'static str },
  SkipDuplicate { key: String },
  Ready { key: String },
}

pub fn parse_ops_report_metric(raw: &str) -> Option<u64> {
  let text = raw.trim();
  if text.is_empty() {
    return None;
  }
  let digits = text.strip_suffix('人').unwrap_or(text);
  if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
    return None;
  }
  digits.parse().ok()
}

fn looks_like_day(value: &str) -> bool {
  value.len() == 10
    && value.as_bytes().get(4) == Some(&b'-')
    && value.as_bytes().get(7) == Some(&b'-')
    && value.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() })
}

fn looks_like_collected_at(value: &str) -> bool {
  value.contains('T') && value.ends_with("+08:00") && value.len() >= 20
}

pub fn parse_historical_ops_report_row(line: &str) -> Result<OpsReportSample, String> {
  let cols: Vec<&str> = line.split(',').map(str::trim).collect();
  if cols.len() != 9 {
    return Err("历史报表列数不符".into());
  }
  if cols[0].is_empty() || cols[1].is_empty() {
    return Err("门店或平台缺失".into());
  }
  if !looks_like_day(cols[2]) {
    return Err("业务日格式不符".into());
  }
  if !looks_like_collected_at(cols[3]) {
    return Err("采集时间格式不符".into());
  }
  if !looks_like_day(cols[4]) {
    return Err("交易日格式不符".into());
  }
  if cols[5].is_empty() {
    return Err("来源版本缺失".into());
  }
  if cols[2] == cols[3] || cols[4] == cols[3] {
    return Err("业务日、采集时间、交易日不得混用同一字段".into());
  }
  Ok(OpsReportSample {
    store: cols[0].into(),
    platform: cols[1].into(),
    stamp: OpsReportStamp {
      business_day: cols[2].into(),
      collected_at: cols[3].into(),
      trade_day: cols[4].into(),
      source_version: cols[5].into(),
    },
    exposure: parse_ops_report_metric(cols[6]),
    favorites: parse_ops_report_metric(cols[7]),
    reviews: parse_ops_report_metric(cols[8]),
  })
}

pub fn historical_710_identifies_three(sample: &OpsReportSample) -> bool {
  sample.stamp.business_day == "2026-07-10"
    && sample.exposure.is_some()
    && sample.favorites.is_some()
    && sample.reviews.is_some()
}

pub fn ops_report_submit_key(sample: &OpsReportSample) -> String {
  format!(
    "{}|{}|{}|{}",
    sample.store, sample.platform, sample.stamp.business_day, sample.stamp.source_version
  )
}

pub fn decide_ops_report_retransmit(
  sample: &OpsReportSample,
  submitted: &std::collections::BTreeSet<String>,
) -> OpsReportRetransmit {
  if sample.exposure.is_none() || sample.favorites.is_none() || sample.reviews.is_none() {
    return OpsReportRetransmit::Hold {
      reason: "缺报不填零，三项未齐不得回传",
    };
  }
  let key = ops_report_submit_key(sample);
  if submitted.contains(&key) {
    OpsReportRetransmit::SkipDuplicate { key }
  } else {
    OpsReportRetransmit::Ready { key }
  }
}

pub fn production_report_clock(day_start_ms: u64, collected_at_ms: u64, source_version: &str) -> OpsReportStamp {
  let day = sched::bj_label(day_start_ms.saturating_add(60_000));
  let business_day = day.get(..10).unwrap_or("").to_string();
  OpsReportStamp {
    business_day: business_day.clone(),
    collected_at: sched::bj_label(collected_at_ms),
    trade_day: business_day,
    source_version: source_version.to_string(),
  }
}

pub fn consume_historical_ops_reports(
  lines: &[&str],
  submitted: &std::collections::BTreeSet<String>,
) -> Vec<serde_json::Value> {
  lines
    .iter()
    .map(|line| match parse_historical_ops_report_row(line) {
      Err(reason) => json!({"action":"reject","reason":reason}),
      Ok(sample) => match decide_ops_report_retransmit(&sample, submitted) {
        OpsReportRetransmit::Hold { reason } => json!({
          "action":"hold",
          "reason":reason,
          "businessDay": sample.stamp.business_day,
          "collectedAt": sample.stamp.collected_at,
          "tradeDay": sample.stamp.trade_day,
          "sourceVersion": sample.stamp.source_version,
          "exposure": sample.exposure,
          "favorites": sample.favorites,
          "reviews": sample.reviews,
        }),
        OpsReportRetransmit::SkipDuplicate { key } => json!({"action":"skip_duplicate","key":key}),
        OpsReportRetransmit::Ready { key } => json!({
          "action":"ready",
          "key":key,
          "identifiedThree": historical_710_identifies_three(&sample),
        }),
      },
    })
    .collect()
}

#[cfg(test)]
mod split_rehearsal_tests {
  use super::*;

  // Injected-time rehearsal: every `now` below is an explicit argument, never
  // now_ms(). The only things replaced versus production are the cloud send
  // (ops_message_pair + direct state mutation, no transport) and wall clock.
  fn bj_ms(y: i64, mo: u64, d: u64, h: u64, mi: u64) -> u64 {
    // Days-from-civil (Howard Hinnant) → epoch ms at +08:00.
    let y = if mo <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (mo as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    ((days * 86400 + (h * 3600 + mi * 60) as i64 - 8 * 3600) * 1000) as u64
  }

  fn key() -> AccountKey {
    AccountKey { provider_id: crate::providers::ProviderId::muse(), uuid: "rehearsal-02".into() }
  }

  fn make_state(now: u64) -> OpsState {
    let mut state = OpsState::new("", now);
    state.split_platform_tasks = true;
    state
  }

  fn make_chat(state: &mut OpsState, now: u64) -> CueDirectChatRecord {
    let mut chat = CueDirectChatRecord {
      provider_id: None,
      account_uuid: "rehearsal".into(),
      thread_url: None,
      last_remote_event_id: None,
      active_topic_id: None,
      active_topic_title: None,
      archived_topics: vec![],
      messages: vec![],
    };
    ensure_topics(&mut chat, state, now);
    chat
  }

  #[test]
  fn receipt_never_falls_back_to_primary_when_seat_missing_or_ambiguous() {
    let mut state = make_state(1);
    let main = make_chat(&mut state, 1);
    let mut other = make_chat(&mut state, 1);
    other.provider_id = Some(ProviderId::muse());
    other.account_uuid = "s2".into();
    let pin = Some(&other.account_uuid);
    assert!(assigned_chat(&main, &[], pin).is_none());
    assert!(assigned_chat(&main, &[other.clone(), other.clone()], pin).is_none());
    assert_eq!(assigned_chat(&main, std::slice::from_ref(&other), pin).unwrap().account_uuid, "s2");
    assert!(std::ptr::eq(assigned_chat(&main, &[], None).unwrap(), &main));
    state.store_seats.insert("S2".into(), "s2".into());
    let restored: OpsState = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
    assert_eq!(restored.store_seats, state.store_seats);
  }

  fn queue_window(state: &mut OpsState, now: u64) {
    queue_window_full(state, now, true);
  }

  // Mirrors the tick wiring: live window plus same-day catch-up plans.
  fn queue_window_full(state: &mut OpsState, now: u64, catchup: bool) {
    // Tick order mirror: stale queued work expires before planning.
    expire_stale_queues(state, now);
    if catchup {
      for missed in sched::missed_special_windows(now) {
        let plan = sched::plan_window_at(missed, &runtime_states(state));
        queue_store_tasks(state, &plan, now);
      }
    }
    let plan = sched::plan_window(now, &runtime_states(state));
    queue_store_tasks(state, &plan, now);
  }

  // Simulated dispatch: identical bookkeeping to the production branch minus
  // the transport (no proxy call, no PendingOpsDispatch).
  fn dispatch_one(state: &mut OpsState, chat: &mut CueDirectChatRecord, now: u64) -> Option<String> {
    let (mut pick, _blocked) = choose_dispatch(state, &[], now);
    // Mirror the production send-boundary clearance: a pick that fails
    // re-validation against live takeover records is skipped, never sent.
    if let Some((false, index)) = pick {
      let task = &state.tasks[index];
      if dispatch_clearance(state, task, now).is_err() {
        pick = None;
      }
    }
    let (is_main, index) = pick?;
    assert!(!is_main, "rehearsal only dispatches store tasks");
    let (task_id, store_id, kind_text, window_start, slot, topic_id, created_at, platform) = {
      let task = &state.tasks[index];
      (task.id.clone(), task.store_id.clone(), task.kind.clone(), task.window_start_ms,
       task.slot.clone(), task.topic_id.clone(), task.created_at_ms, task.platform.clone())
    };
    let store = sched::STORES.iter().find(|s| s.id == store_id).unwrap();
    let kind = parse_kind(&kind_text);
    let base = sched::task_spec(store, kind, window_start);
    if state.tasks[index].probe_only {
      assert_eq!(sched::scoped_task_id(store, &base, &platform, true).as_deref(), Some(task_id.as_str()));
      assert_eq!(topic_id, sched::store_topic_id(store.id));
    }
    let mut spec = base.clone();
    spec.task_id = task_id.clone();
    assert_eq!(spec.store_id, store_id);
    assert_eq!(spec.slot, slot);
    let prompt = {
      let messages = topic_messages(chat, &topic_id).unwrap_or(&[]);
      if state.tasks[index].probe_only {
        sched::store_recovery_probe_prompt(store, &spec, &platform, sched::capability_for_kind(kind))
      } else if platform.is_empty() {
        if messages.is_empty() { sched::store_bootstrap_prompt(store, &spec) } else { sched::store_task_prompt(store, &spec) }
      } else if messages.is_empty() {
        sched::store_platform_bootstrap_prompt(store, &spec, &platform)
      } else {
        sched::store_platform_task_prompt(store, &spec, &platform)
      }
    };
    let generation = takeover_min_generation(state, &store_id, kind, &platform);
    let channel_generations = channel_generations_stamp(state, &store_id, kind, &platform);
    let receipt_target = ops_store_receipt_target(&store_id, &platform, &topic_id);
    let (q, mut a) = ops_message_pair(&key(), now, prompt);
    attach_ops_receipt_binding(&q, &mut a, &key(), &task_id, &receipt_target, generation, 1);
    let (user_id, reply_id) = (q.id.clone(), a.id.clone());
    topic_messages_mut(chat, &topic_id).unwrap().extend([q, a]);
    let task = &mut state.tasks[index];
    task.request_id = user_id;
    task.reply_id = reply_id;
    task.status = "sent".into();
    task.dispatched_at_ms = now;
    task.generation = generation;
    task.channel_generations = channel_generations;
    task.receipt.member_key = Some(key());
    task.receipt.target = receipt_target;
    let _ = created_at;
    Some(task_id)
  }

  fn platform_receipt_text(task_id: &str, platform: &str, kind: sched::BatchKind, now: u64) -> String {
    let eval = matches!(kind, sched::BatchKind::EvaluationPrep | sched::BatchKind::EvaluationDraft | sched::BatchKind::EvaluationReconcile);
    let eval_line = if eval {
      format!("\n评价：{platform}｜待回复=2｜拟稿=1｜已展示=未知｜人工已回=未知｜审核中=未知｜待核=未知｜失败=未知｜转次日=未知｜阻塞=")
    } else { String::new() };
    format!(
      "02门店回执 V1\n任务号：{task_id}\n检查时间：{}\n渠道：{platform}｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新={}｜缺因=\n建议：先内部复核\n证据：本店独立浏览器只读页面{eval_line}",
      sched::bj_label(now), sched::bj_label(now),
    )
  }

  // Evidence-gate variant: same envelope, caller controls 缺因 and the
  // channel row's own 平台更新 timestamp independently of 检查时间.
  fn evidence_receipt_text(task_id: &str, platform: &str, captured_ms: u64, omission: &str, update_ms: u64) -> String {
    format!(
      "02门店回执 V1\n任务号：{task_id}\n检查时间：{}\n渠道：{platform}｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新={}｜缺因={omission}\n建议：先内部复核\n证据：本店独立浏览器只读页面",
      sched::bj_label(captured_ms), sched::bj_label(update_ms),
    )
  }

  fn complete_reply(chat: &mut CueDirectChatRecord, state: &OpsState, task_id: &str, content: String, now: u64) {
    let task = state.tasks.iter().find(|t| t.id == task_id).unwrap();
    let messages = topic_messages_mut(chat, &task.topic_id).unwrap();
    let reply = messages.iter_mut().find(|m| m.id == task.reply_id).unwrap();
    reply.status = GroupReplyStatus::Done;
    reply.content = content;
    reply.created_at_ms = now;
  }

  #[test]
  fn receipt_retry_g7_p2_success_updates_initial_failure_with_evidence() {
    let t0 = bj_ms(2026, 12, 21, 9, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    ensure_takeovers(&mut state, t0);
    for record in &mut state.takeovers {
      record.generation = 7;
    }
    queue_window(&mut state, t0);
    let task_id = dispatch_one(&mut state, &mut chat, t0 + 30_000).unwrap();
    let (topic_id, reply_id, platform, kind) = {
      let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
      (task.topic_id.clone(), task.reply_id.clone(), task.platform.clone(), parse_kind(&task.kind))
    };

    // P1 fails first. The terminal projection records exactly that attempt.
    {
      let messages = topic_messages_mut(&mut chat, &topic_id).unwrap();
      let reply = messages.iter_mut().find(|message| message.id == reply_id).unwrap();
      reply.status = GroupReplyStatus::Error;
      reply.error = Some("首轮传输失败".into());
      reply.content.clear();
    }
    let first_at = t0 + 60_000;
    let (changed, _) = scan_ops(&chat, &mut state, first_at);
    assert!(changed);
    {
      let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
      assert_eq!(task.status, "error");
      assert_eq!(task.receipt.generation, 7);
      assert_eq!(task.receipt.attempt, 1);
      assert_eq!(task.receipt.receipt_ids.len(), 1);
      assert!(task.channel_evidence.is_empty());
    }
    // Replaying the exact same failure receipt is deduplicated.
    let (changed_again, _) = scan_ops(&chat, &mut state, first_at + 1_000);
    assert!(!changed_again, "duplicate P1 failure must not be applied twice");
    assert_eq!(state.tasks.iter().find(|task| task.id == task_id).unwrap().receipt.receipt_ids.len(), 1);

    // The user-visible retry reuses the same request/reply pair but advances P2.
    let p2_receipt_id = {
      let messages = topic_messages_mut(&mut chat, &topic_id).unwrap();
      let reply = messages.iter_mut().find(|message| message.id == reply_id).unwrap();
      let binding = reply
        .task
        .as_mut()
        .and_then(|task| task.receipt_binding.as_mut())
        .expect("ops reply carries receipt binding");
      binding.advance_attempt();
      assert_eq!(binding.generation, 7);
      assert_eq!(binding.attempt, 2);
      reply.status = GroupReplyStatus::Sending;
      reply.error = None;
      binding.receipt_key()
    };
    let (changed_retry, _) = scan_ops(&chat, &mut state, t0 + 120_000);
    assert!(changed_retry, "newer in-flight attempt reopens the failed projection");
    assert_eq!(state.tasks.iter().find(|task| task.id == task_id).unwrap().status, "sent");

    // P2 succeeds: the failed task becomes done and evidence is explicitly G7P2.
    let success_at = t0 + 5 * 60_000;
    complete_reply(
      &mut chat,
      &state,
      &task_id,
      platform_receipt_text(&task_id, &platform, kind, success_at),
      success_at,
    );
    scan_ops(&chat, &mut state, success_at);
    {
      let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
      assert_eq!(task.status, "done");
      assert_eq!(task.receipt.success_generation, 7);
      assert_eq!(task.receipt.success_attempt, 2);
      let evidence = task
        .channel_evidence
        .iter()
        .find(|entry| entry.platform == platform)
        .expect("validated platform evidence");
      assert_eq!(evidence.generation, 7);
      assert_eq!(evidence.attempt, 2);
      assert_eq!(evidence.receipt_id, p2_receipt_id);
    }

    // A distinct late transport copy of the old P1 failure is stale by rank and
    // cannot erase the newer success or its evidence.
    {
      let messages = topic_messages_mut(&mut chat, &topic_id).unwrap();
      let reply = messages.iter_mut().find(|message| message.id == reply_id).unwrap();
      let binding = reply
        .task
        .as_mut()
        .and_then(|task| task.receipt_binding.as_mut())
        .unwrap();
      binding.attempt = 1;
      binding.refresh_receipt_id();
      binding.receipt_id = format!("{}:late-copy", binding.receipt_key());
      reply.status = GroupReplyStatus::Error;
      reply.error = Some("旧失败晚到".into());
      reply.content.clear();
    }
    scan_ops(&chat, &mut state, success_at + 60_000);
    let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
    assert_eq!(task.status, "done", "late P1 failure overwrote P2 success");
    assert_eq!(task.receipt.success_attempt, 2);
    assert!(task.channel_evidence.iter().any(|entry| entry.generation == 7 && entry.attempt == 2));
  }

  #[test]
  fn receipt_wrong_target_is_not_adopted_or_counted_as_evidence() {
    let t0 = bj_ms(2026, 12, 21, 9, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    ensure_takeovers(&mut state, t0);
    queue_window(&mut state, t0);
    let task_id = dispatch_one(&mut state, &mut chat, t0 + 30_000).unwrap();
    let (topic_id, reply_id) = {
      let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
      (task.topic_id.clone(), task.reply_id.clone())
    };
    {
      let messages = topic_messages_mut(&mut chat, &topic_id).unwrap();
      let reply = messages.iter_mut().find(|message| message.id == reply_id).unwrap();
      reply
        .task
        .as_mut()
        .and_then(|task| task.receipt_binding.as_mut())
        .unwrap()
        .target
        .push_str("|wrong-target");
      reply.status = GroupReplyStatus::Error;
      reply.error = Some("目标不符的失败".into());
    }
    scan_ops(&chat, &mut state, t0 + 60_000);
    let task = state.tasks.iter().find(|task| task.id == task_id).unwrap();
    assert_eq!(task.status, "error");
    assert_eq!(task.error, "回执任务、成员或目标不符，未采纳");
    assert!(task.receipt.receipt_ids.is_empty(), "mismatched receipt must not be deduped as accepted");
    assert!(task.channel_evidence.is_empty());
  }

  #[tokio::test]
  async fn ops_takeover_view_missing_state_fails_closed_and_writes_nothing() {
    // H51Z2: 无登记状态→缺源报错(不返回空表冒充已接入);目录里不得长出状态文件。
    let dir = std::env::temp_dir().join(format!("maam-ops-takeover-view-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = std::sync::Arc::new(crate::session_manager::SessionManager::new(dir.clone()));
    let err = mgr.ops_takeover_view().await.err().expect("无状态必须报错");
    assert!(err.contains("缺源"), "错误须指明缺源: {err}");
    assert!(!state_path(&dir).exists(), "只读视图不得创建状态文件");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[tokio::test]
  async fn ops_takeover_view_reads_state_without_mutating_file() {
    // H51Z2: 有登记状态→返回只读快照;文件内容与修改时间逐字节不变(不 tick 不保存)。
    let dir = std::env::temp_dir().join(format!("maam-ops-takeover-view-rw-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = state_path(&dir);
    let now = bj_ms(2026, 12, 21, 9, 0);
    let state = make_state(now);
    save_state(&path, &state).unwrap();
    let before = std::fs::read(&path).unwrap();
    let mgr = std::sync::Arc::new(crate::session_manager::SessionManager::new(dir.clone()));
    let view = mgr.ops_takeover_view().await.expect("有状态须成功");
    assert_eq!(view["readOnly"], true);
    assert!(view["takeovers"].is_array(), "须含 takeovers 数组");
    assert!(view["stateUpdatedAtMs"].is_number());
    let after = std::fs::read(&path).unwrap();
    assert_eq!(before, after, "只读视图不得改写状态文件");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn split_rehearsal_ten_channels_six_windows_serial_unique_next_cycle() {
    // 09:00–09:50 six injected windows; every window queues 10 platform tasks
    // (S1-S4 × 抖音来客/美团经营宝 + S5/S6 × 抖音来客) and each is dispatched,
    // receipted and scanned through the real functions.
    let t0 = bj_ms(2026, 12, 21, 9, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    ensure_takeovers(&mut state, t0);
    let mut all_ids = std::collections::HashSet::new();
    let mut prior_fingerprint: Option<String> = None;
    let mut prior_digest: Option<String> = None;
    for round in 0..6u64 {
      let window = t0 + round * sched::TEN_MINUTES_MS;
      queue_window(&mut state, window);
      let window_ids: Vec<String> = state.tasks.iter()
        .filter(|t| t.window_start_ms == sched::window_start(window) && !t.platform.is_empty())
        .map(|t| t.id.clone()).collect();
      assert_eq!(window_ids.len(), 10, "round {round} must queue ten channel tasks");
      // Serial dispatch: exactly one pick per call, drained one receipt at a
      // time — the same order the cloud transport enforces in production.
      let mut dispatched = 0usize;
      while let Some(task_id) = dispatch_one(&mut state, &mut chat, window + 30_000) {
        dispatched += 1;
        let (platform, kind) = {
          let t = state.tasks.iter().find(|t| t.id == task_id).unwrap();
          (t.platform.clone(), parse_kind(&t.kind))
        };
        complete_reply(&mut chat, &state, &task_id,
          platform_receipt_text(&task_id, &platform, kind, window + 5 * 60_000), window + 5 * 60_000);
        scan_ops(&chat, &mut state, window + 5 * 60_000);
        reconcile_takeovers(&mut state, window + 5 * 60_000);
      }
      assert_eq!(dispatched, 10, "round {round} serial drain");
      // F03：裂路票必须逐渠道进入事实输入；同一事实在新检查时间/新任务号下
      // 指纹不变，而展示 digest 仍可带时间。任一事实变化才会改变指纹。
      let fact_rows = receipt_rows(&state, window + 6 * 60_000);
      assert_eq!(fact_rows.len(), 10, "round {round} must contribute ten channel fact rows");
      let fingerprint = receipt_fact_fingerprint(&state, window + 6 * 60_000);
      if let Some(previous) = prior_fingerprint.as_ref() {
        assert_eq!(&fingerprint, previous, "same facts under new timestamps must not look changed");
      }
      prior_fingerprint = Some(fingerprint);
      let digest = receipt_digest(&state, window + 6 * 60_000);
      if let Some(previous) = prior_digest.as_ref() {
        assert_ne!(&digest, previous, "display digest may retain capture-time detail");
      }
      prior_digest = Some(digest);
      for id in window_ids {
        assert!(all_ids.insert(id.clone()), "duplicate task id across cycles: {id}");
        let task = state.tasks.iter().find(|t| t.id == id).unwrap();
        assert!(done_task(&task.status), "{} ended as {}", id, task.status);
      }
    }
    assert_eq!(all_ids.len(), 60, "six windows × ten channels, all unique");
    // Channel evidence landed per platform for lease renewal.
    let s1 = state.tasks.iter().find(|t| t.id.contains("S1-抖音来客")).unwrap();
    assert!(!s1.channel_evidence.is_empty());
    // Recovery contract view: per-key validated evidence with source task id
    // and freshness under the same rule lease renewal uses.
    let view = status_json(false, "rehearsal".into(), Some(&state), t0 + 60 * 60_000);
    let tos = view["takeovers"].as_array().unwrap();
    assert!(!tos.is_empty());
    assert!(tos.iter().any(|t| t["primaryEvidenceFresh"] == true), "validated receipts must surface fresh primary evidence");
    assert!(tos.iter().any(|t| !t["primaryEvidenceTaskId"].as_str().unwrap_or("").is_empty()), "evidence must name its producing task");
    let stale = status_json(false, "rehearsal".into(), Some(&state), t0 + 80 * 60_000);
    assert!(stale["takeovers"].as_array().unwrap().iter().all(|t| t["primaryEvidenceFresh"] == false),
      "evidence older than one lease must read stale");
  }

  #[test]
  fn split_rehearsal_standby_partial_handover_late_and_legacy_inflight() {
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    ensure_takeovers(&mut state, t0);

    // Legacy whole-store task already in flight for S2 → S2 gets no platform
    // tasks this window (in-flight isolation), other stores unaffected.
    state.tasks.push(OpsTask {
      id: "OPS-1000-S2".into(), store_id: "S2".into(), platform: String::new(),
      kind: "inspection".into(), window_start_ms: sched::window_start(t0), slot: "am".into(),
      created_at_ms: t0, dispatched_at_ms: t0, topic_id: state.topics.get("S2").cloned().unwrap_or_default(),
      request_id: "legacy-q".into(), reply_id: "legacy-a".into(), status: "sent".into(),
      error: String::new(), complete_channels: 0, expected_channels: 2, has_negative: false,
      captured_label: String::new(), advice: String::new(), channels: vec![], evaluations: vec![],
      validated_at_ms: 0, generation: 1, channel_generations: String::new(), channel_evidence: vec![],
      receipt: OpsReceiptTrack::default(), probe_only: false,
    });

    // S1 抖音来客 collection held by standby → only that channel is blocked.
    {
      let rec = state.takeovers.iter_mut()
        .find(|r| r.store_id == "S1" && r.platform == "抖音来客" && r.capability == "collection").unwrap();
      rec.executor = "windows".into();
      rec.status = "active".into();
      rec.generation = 2;
      rec.lease_until_ms = t0 + sched::TAKEOVER_LEASE_MS;
    }

    queue_window(&mut state, t0);
    let s2_platform = state.tasks.iter().filter(|t| t.store_id == "S2" && !t.platform.is_empty() && t.status == "queued").count();
    assert_eq!(s2_platform, 0, "legacy in-flight whole-store task isolates S2");
    let s1_douyin = state.tasks.iter().any(|t| t.id == sched::platform_task_id("OPS-1000-S1", "抖音来客") || (t.store_id == "S1" && t.platform == "抖音来客" && t.status == "queued"));
    assert!(s1_douyin, "blocked channel still queued, not dropped");

    // choose_dispatch blocks only the standby-held channel; healthy sibling
    // channels of the same store still dispatch.
    let (_pick, blocked) = choose_dispatch(&state, &[], t0);
    assert!(blocked.iter().any(|n| n.contains("S1") && n.contains("抖音来客")), "blocked notes: {blocked:?}");
    assert!(!blocked.iter().any(|n| n.contains("S1") && n.contains("美团经营宝")), "healthy sibling not blocked: {blocked:?}");

    // Drain: every queued task except S1-抖音来客 completes.
    let mut late_seen = false;
    while let Some(task_id) = dispatch_one(&mut state, &mut chat, t0 + 30_000) {
      let (platform, kind, window_start) = {
        let t = state.tasks.iter().find(|t| t.id == task_id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      // One receipt deliberately lands after the ten-minute window → late_done.
      let reply_at = if !late_seen && task_id.contains("S3") {
        late_seen = true;
        window_start + sched::TEN_MINUTES_MS + 60_000
      } else {
        window_start + 5 * 60_000
      };
      complete_reply(&mut chat, &state, &task_id,
        platform_receipt_text(&task_id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      reconcile_takeovers(&mut state, reply_at);
    }
    assert!(late_seen, "late receipt path exercised");
    let s3_late = state.tasks.iter().find(|t| t.store_id == "S3" && t.status == "late_done");
    assert!(s3_late.is_some(), "late receipt recorded as late_done");
    let stuck = state.tasks.iter().find(|t| t.store_id == "S1" && t.platform == "抖音来客" && t.status == "queued");
    assert!(stuck.is_some(), "standby-held channel never dispatched to 02");
    // The 10:00 inspection may have been merged into the catch-up reconcile
    // task — what matters is the channel produced a completed task, not its kind.
    assert!(state.tasks.iter().any(|t| t.store_id == "S1" && t.platform == "美团经营宝" && done_task(&t.status)),
      "healthy sibling channel completed: {:?}", state.tasks.iter().filter(|t| t.store_id=="S1" && t.platform=="美团经营宝").map(|t| format!("{}:{}",t.id,t.status)).collect::<Vec<_>>());

    // Recovery is NOT simulated by editing executor/generation here: the
    // formal handback closed loop (takeover_tick → probes → recovery receipt
    // → stop confirmation → complete_handover) is covered end-to-end by
    // split_rehearsal_handover_closed_loop_confirm_next_cycle_and_timeout.
    // Queueing itself is authority-agnostic, so the next window still creates
    // the channel's task id — it simply stays dispatch-blocked until the
    // real handback completes.
    let next = t0 + sched::TEN_MINUTES_MS;
    queue_window(&mut state, next);
    let new_id = sched::platform_task_id(&format!("OPS-{}-S1", sched::slot_label(sched::window_start(next))), "抖音来客");
    assert!(state.tasks.iter().any(|t| t.id == new_id && t.status == "queued"), "next cycle still queues the standby-held channel: {new_id}");
    assert_ne!(new_id, sched::platform_task_id("OPS-1000-S1", "抖音来客"), "next cycle id is unique");

    // Day-cycle coverage: 21:30 evaluation window, 23:00 evening report,
    // next-day 09:30 reconcile — all driven by injected `now`.
    let eval_window = bj_ms(2026, 12, 21, 21, 30);
    queue_window(&mut state, eval_window);
    assert!(state.tasks.iter().any(|t| sched::capability_for_kind(parse_kind(&t.kind)) == "evaluation" && !t.platform.is_empty() && t.status == "queued"), "21:30 platform eval tasks queued");
    while let Some(task_id) = dispatch_one(&mut state, &mut chat, eval_window + 30_000) {
      let (platform, kind, window_start) = {
        let t = state.tasks.iter().find(|t| t.id == task_id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      let reply_at = window_start + 5 * 60_000;
      complete_reply(&mut chat, &state, &task_id,
        platform_receipt_text(&task_id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      reconcile_takeovers(&mut state, reply_at);
    }
    let report_at = bj_ms(2026, 12, 21, 23, 0);
    update_evening_report(&mut state, report_at);
    assert!(state.evening_reports.iter().any(|r| r.day_start_ms == sched::beijing_day_start(report_at)), "23:00 evening report generated locally");
    let reconcile_at = bj_ms(2026, 12, 22, 9, 30);
    queue_window(&mut state, reconcile_at);
    let reconcile: Vec<&OpsTask> = state.tasks.iter()
      .filter(|t| parse_kind(&t.kind) == sched::BatchKind::DailyReconcile && !t.platform.is_empty() && t.status == "queued")
      .collect();
    assert_eq!(reconcile.len(), 10, "next-day 09:30 reconcile queued per platform for all six entities");
  }
  // Serializes env-mutating tests; PRISM_OPS_SPLIT_PLATFORM is process-global.
  static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

  #[test]
  fn split_rehearsal_restart_persistence_withdrawal_and_cross_cycle_resume() {
    let _guard = ENV_LOCK.lock().unwrap();
    let dir = std::env::temp_dir().join(format!("ops-split-rehearsal-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = state_path(&dir);
    let w0 = bj_ms(2026, 12, 21, 10, 0);

    // --- Phase 1: split mode on, dispatch three tasks, persist, "kill". ---
    std::env::set_var("PRISM_OPS_SPLIT_PLATFORM", "1");
    let mut state = OpsState::new("", w0);
    state.split_platform_tasks = true;
    ensure_takeovers(&mut state, w0);
    let mut chat = make_chat(&mut state, w0);
    queue_window(&mut state, w0);
    let mut sent_ids = Vec::new();
    for _ in 0..3 {
      sent_ids.push(dispatch_one(&mut state, &mut chat, w0 + 30_000).unwrap());
    }
    save_state(&path, &state).unwrap();
    let chat_blob = serde_json::to_vec(&chat).unwrap();
    drop(state); drop(chat);

    // --- Phase 2: restart with env still 1 → flag stays on, in-flight tasks
    // are not re-dispatched, remaining queued tasks continue serially. ---
    let mut state = load_state(&path).unwrap().unwrap();
    assert!(state.split_platform_tasks, "env=1 keeps rehearsal on after restart");
    let mut chat: CueDirectChatRecord = serde_json::from_slice(&chat_blob).unwrap();
    let dispatched_before: std::collections::HashSet<String> = sent_ids.iter().cloned().collect();
    while let Some(task_id) = dispatch_one(&mut state, &mut chat, w0 + 40_000) {
      assert!(!dispatched_before.contains(&task_id), "in-flight task re-dispatched after restart: {task_id}");
      let (platform, kind, window_start) = {
        let t = state.tasks.iter().find(|t| t.id == task_id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      let reply_at = window_start + 5 * 60_000;
      complete_reply(&mut chat, &state, &task_id,
        platform_receipt_text(&task_id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      reconcile_takeovers(&mut state, reply_at);
    }
    save_state(&path, &state).unwrap();
    let chat_blob = serde_json::to_vec(&chat).unwrap();
    drop(state); drop(chat);

    // --- Phase 3: cross-cycle interruption — next window queues fresh unique
    // ids while this window's sent tasks are still open; a late receipt for
    // an interrupted task resolves in place without re-dispatch. ---
    let w1 = w0 + sched::TEN_MINUTES_MS;
    let mut state = load_state(&path).unwrap().unwrap();
    let mut chat: CueDirectChatRecord = serde_json::from_slice(&chat_blob).unwrap();
    // Channels whose earlier platform task is still in-flight stay blocked;
    // every other channel re-queues under a fresh unique id.
    let blocked_channels: std::collections::HashSet<(String, String)> = state.tasks.iter()
      .filter(|t| !t.platform.is_empty() && open_task(&t.status) && t.window_start_ms < sched::window_start(w1))
      .map(|t| (t.store_id.clone(), t.platform.clone())).collect();
    let expected_w1 = sched::STORES.iter().map(|store| store.channels.len()).sum::<usize>() - blocked_channels.len();
    queue_window(&mut state, w1);
    let w1_ids: std::collections::HashSet<String> = state.tasks.iter()
      .filter(|t| t.window_start_ms == sched::window_start(w1)).map(|t| t.id.clone()).collect();
    assert_eq!(w1_ids.len(), expected_w1, "next cycle queues fresh platform tasks minus in-flight channels");
    assert!(w1_ids.is_disjoint(&dispatched_before), "no id reuse across cycles");
    // The three interrupted sent tasks are still open, never re-queued.
    for id in &sent_ids {
      let t = state.tasks.iter().find(|t| &t.id == id).unwrap();
      assert!(active_task(&t.status), "interrupted task must stay in-flight, got {}", t.status);
    }
    // Late receipt for one interrupted task → late_done, still no re-dispatch.
    let late_id = sent_ids[0].clone();
    {
      let t = state.tasks.iter().find(|t| t.id == late_id).unwrap();
      let (platform, kind, window_start) = (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms);
      let reply_at = window_start + sched::TEN_MINUTES_MS + 30_000;
      complete_reply(&mut chat, &state, &late_id,
        platform_receipt_text(&late_id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      reconcile_takeovers(&mut state, reply_at);
    }
    assert_eq!(state.tasks.iter().find(|t| t.id == late_id).unwrap().status, "late_done");

    // --- Phase 4: withdraw the rehearsal — env removed → next load disables
    // split even though the state file persisted true. Legacy whole-store
    // queueing must not cover or re-dispatch open platform tasks. ---
    save_state(&path, &state).unwrap();
    drop(state); drop(chat);
    std::env::remove_var("PRISM_OPS_SPLIT_PLATFORM");
    let mut state = load_state(&path).unwrap().unwrap();
    assert!(!state.split_platform_tasks, "unsetting env withdraws rehearsal after restart");
    let open_platform_stores: std::collections::HashSet<String> = state.tasks.iter()
      .filter(|t| !t.platform.is_empty() && open_task(&t.status))
      .map(|t| t.store_id.clone()).collect();
    assert!(!open_platform_stores.is_empty(), "fixture must keep open platform tasks");
    // w2 stays inside the w1 tasks' queue TTL so platform tasks are still
    // genuinely in flight when the legacy path is evaluated.
    let w2 = w1 + 5 * 60_000;
    queue_window(&mut state, w2);
    for store_id in &open_platform_stores {
      assert!(!state.tasks.iter().any(|t| t.store_id == *store_id && t.platform.is_empty()
        && t.window_start_ms == sched::window_start(w2)),
        "whole-store task must not cover open platform tasks of {store_id}");
    }
    // A store with no open platform tasks still gets its legacy task; when
    // every store has one in flight the legacy path is simply fully gated —
    // either way no whole-store task may cover an open platform channel.
    if let Some(clean_store) = sched::STORES.iter().map(|s| s.id).find(|id| !open_platform_stores.contains(*id)) {
      assert!(state.tasks.iter().any(|t| t.store_id == clean_store && t.platform.is_empty()
        && t.window_start_ms == sched::window_start(w2)), "legacy path intact for clean stores");
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn split_rehearsal_sleep_miss_catchup_and_same_day_dedup() {
    // Process "asleep" through 09:30, first tick at 09:42: the reconcile
    // window is caught up under its ORIGINAL 09:30 stamp, once.
    let t0 = bj_ms(2026, 12, 21, 9, 42);
    let mut state = make_state(t0);
    ensure_takeovers(&mut state, t0);
    let mut chat = make_chat(&mut state, t0);
    queue_window(&mut state, t0);
    let catchup: Vec<&OpsTask> = state.tasks.iter()
      .filter(|t| parse_kind(&t.kind) == sched::BatchKind::DailyReconcile).collect();
    assert_eq!(catchup.len(), 10, "missed 09:30 reconcile caught up per platform");
    assert!(catchup.iter().all(|t| t.window_start_ms == bj_ms(2026, 12, 21, 9, 30)),
      "catch-up tasks keep the original window stamp");
    assert!(catchup.iter().all(|t| !t.platform.is_empty()), "split mode: per-platform catch-up");
    // Same-day dedup: a second tick at 09:45 creates nothing new.
    let before = state.tasks.len();
    queue_window(&mut state, bj_ms(2026, 12, 21, 9, 45));
    assert_eq!(state.tasks.iter().filter(|t| parse_kind(&t.kind) == sched::BatchKind::DailyReconcile).count(), 10);
    assert!(state.tasks.len() >= before);
    // Past TTL (10:06) the window is stale: no catch-up tasks appear.
    let mut fresh = make_state(bj_ms(2026, 12, 21, 10, 6));
    ensure_takeovers(&mut fresh, bj_ms(2026, 12, 21, 10, 6));
    queue_window(&mut fresh, bj_ms(2026, 12, 21, 10, 6));
    assert!(!fresh.tasks.iter().any(|t| parse_kind(&t.kind) == sched::BatchKind::DailyReconcile
      && t.window_start_ms == bj_ms(2026, 12, 21, 9, 30)), "stale window stays a registered gap");
    // Catch-up receipts validate against the ORIGINAL window stamp and land
    // as late_done — honest lateness, never rewritten to on-time.
    while let Some(id) = dispatch_one(&mut state, &mut chat, t0 + 30_000) {
      let (platform, kind, window_start) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      // Reply lands after the injected dispatch time, so catch-up receipts
      // are honestly late_done against their original 09:30 window.
      let reply_at = t0 + 30_000 + 8 * 60_000;
      let _ = window_start;
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      reconcile_takeovers(&mut state, reply_at);
    }
    for t in state.tasks.iter().filter(|t| parse_kind(&t.kind) == sched::BatchKind::DailyReconcile) {
      assert_eq!(t.status, "late_done", "{} catch-up must be late_done, got {}", t.id, t.status);
    }
  }

  // ---------- H49-A 0948A: automatic handback closed loop via takeover_tick --

  fn write_probe_batch(dir: &std::path::Path, name: &str, reports: Vec<serde_json::Value>) {
    let path = dir.join(format!("prism-ops-takeover-probes-{name}.jsonl"));
    let content = reports.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n";
    std::fs::write(path, content).unwrap();
  }

  fn probe_json(
    store_id: &str, platform: &str, capability: &str, login_group: &str,
    target: &str, generation: u64, ok: bool, readonly: bool, standby_stopped: bool, at: u64,
  ) -> serde_json::Value {
    probe_json_ex(store_id, platform, capability, login_group, target, generation,
      ok, readonly, standby_stopped, false, at)
  }

  fn probe_json_ex(
    store_id: &str, platform: &str, capability: &str, login_group: &str,
    target: &str, generation: u64, ok: bool, readonly: bool, standby_stopped: bool,
    resource_held: bool, at: u64,
  ) -> serde_json::Value {
    json!({
      "storeId": store_id, "platform": platform, "capability": capability,
      "loginGroup": login_group, "targetExecutor": target, "generation": generation,
      "ok": ok, "readonly": readonly, "standbyStopped": standby_stopped,
      "resourceHeld": resource_held,
      "reportedAtMs": at,
    })
  }

  fn takeover_of<'a>(state: &'a OpsState, key: &str) -> &'a OpsTakeover {
    state.takeovers.iter().find(|r| r.key == key).unwrap()
  }

  // Drives the formal tick path from a fresh state to "handover with stop
  // requested" for S1|抖音来客|collection: primary lease expires, standby
  // probes activate it, 02 probes plus a read-only recovery-probe receipt
  // satisfy handover_ready, begin_handover freezes the channel and the
  // persisted stop instruction is issued. Returns the request timestamp.
  fn drive_to_stop_request(
    state: &mut OpsState,
    chat: &mut CueDirectChatRecord,
    dir: &std::path::Path,
    t0: u64,
  ) -> u64 {
    drive_to_stop_request_pre(state, chat, dir, t0, None)
  }

  // Same drive with an optional standby_stopped confirmation injected while
  // the standby is still active — used to prove a confirm that predates the
  // stop instruction can never satisfy complete_handover.
  fn drive_to_stop_request_pre(
    state: &mut OpsState,
    chat: &mut CueDirectChatRecord,
    dir: &std::path::Path,
    t0: u64,
    pre_confirm_at: Option<u64>,
  ) -> u64 {
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    takeover_tick(state, dir, t0);
    // 02 silent past one lease → suspended (no receipts, no dispatch evidence).
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(state, dir, t_sil);
    assert_eq!(takeover_of(state, &key).status, "suspended");
    // Standby self-checks through the real JSONL inbox → auto-activation.
    let g1 = takeover_of(state, &key).generation;
    let lg = takeover_of(state, &key).login_group.clone();
    write_probe_batch(dir, "sb1", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil + 1_000),
    ]);
    takeover_tick(state, dir, t_sil + 2_000);
    let rec = takeover_of(state, &key);
    assert_eq!(rec.executor, "windows", "standby must activate via formal tick");
    assert_eq!(rec.status, "active");
    let g2 = rec.generation;
    assert!(g2 > g1, "activation bumps generation");
    if let Some(at) = pre_confirm_at {
      write_probe_batch(dir, "sb-pre", vec![
        probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, at),
      ]);
      takeover_tick(state, dir, at + 500);
      assert_eq!(takeover_of(state, &key).standby_stopped_confirmed_ms, at,
        "pre-request confirm is recorded but must not count later");
    }
    // Real window queues; the standby-held channel is dispatch-blocked while
    // siblings proceed.
    let t2 = t_sil + 3 * 60_000;
    queue_window(state, t2);
    // 02 answers probes again → recovery evidence loop starts.
    write_probe_batch(dir, "p1", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, t2),
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, t2 + 1_000),
    ]);
    takeover_tick(state, dir, t2 + 2_000);
    let probe = state.tasks.iter()
      .find(|t| t.probe_only && t.store_id == "S1" && t.platform == "抖音来客")
      .expect("recovery probe must be queued while standby holds the channel");
    let probe_id = probe.id.clone();
    let probe_kind = parse_kind(&probe.kind);
    assert!(probe_id.contains("探测"), "probe id traceable: {probe_id}");
    // Dispatch until the probe goes out — it bypasses the takeover block only
    // because the standby genuinely holds the key.
    let mut sent_probe = false;
    for _ in 0..20 {
      match dispatch_one(state, chat, t2 + 3_000) {
        Some(id) if id == probe_id => { sent_probe = true; break; }
        Some(_) => continue,
        None => break,
      }
    }
    assert!(sent_probe, "recovery probe must dispatch to 02 despite standby authority");
    // 02's read-only receipt validates → fresh channel evidence under g2.
    let reply_at = t2 + 5 * 60_000;
    complete_reply(chat, state, &probe_id,
      platform_receipt_text(&probe_id, "抖音来客", probe_kind, reply_at), reply_at);
    scan_ops(chat, state, reply_at);
    takeover_tick(state, dir, reply_at + 1_000);
    assert_eq!(takeover_of(state, &key).status, "handover", "fresh evidence + dual probes begin handover");
    // Next tick issues the persisted stop instruction.
    takeover_tick(state, dir, reply_at + 2_000);
    let requested = takeover_of(state, &key).standby_stop_requested_ms;
    assert!(requested > 0, "stop-standby instruction must be persisted");
    requested
  }

  #[test]
  fn split_rehearsal_handover_closed_loop_confirm_next_cycle_and_timeout() {
    let dir = std::env::temp_dir().join(format!("ops-handover-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");

    // --- Scenario A: full closed loop through the formal tick only. ---
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    let requested = drive_to_stop_request(&mut state, &mut chat, &dir, t0);
    // Frozen: the channel's real task stays queued, never dispatched to 02.
    assert!(state.tasks.iter().any(|t| {
      t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only && queued_task(&t.status)
    }), "handover freezes new work for the channel");
    let (_pick, blocked) = choose_dispatch(&state, &[], requested + 1_000);
    assert!(blocked.iter().any(|n| n.contains("S1") && n.contains("抖音来客")), "handover blocks dispatch: {blocked:?}");

    // Windows confirms the stop through the trusted inbox → handover completes.
    let g2 = takeover_of(&state, &key).generation;
    let lg = takeover_of(&state, &key).login_group.clone();
    write_probe_batch(&dir, "sb2", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 30_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 40_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "02", "authority must return to primary only after stop confirmation");
    assert_eq!(rec.status, "active");
    assert_eq!(rec.generation, g2 + 1, "handback bumps generation exactly once");
    assert_eq!(rec.standby_stop_requested_ms, 0, "stop instruction consumed");
    assert_eq!(rec.standby_stopped_confirmed_ms, 0);

    // Next cycle: the previously frozen channel dispatches exactly once under
    // the new generation; probe receipts never counted as business coverage.
    let t_next = sched::window_start(requested) + sched::TEN_MINUTES_MS + 30_000;
    queue_window(&mut state, t_next);
    while let Some(id) = dispatch_one(&mut state, &mut chat, t_next + 30_000) {
      let (platform, kind, window_start) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      let reply_at = window_start + 5 * 60_000;
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
    }
    let recovered = state.tasks.iter()
      .find(|t| t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only && done_task(&t.status))
      .expect("recovered channel must complete a real task");
    assert_eq!(recovered.generation, g2 + 1, "next-cycle dispatch stamps the new generation");
    assert!(!recovered.id.contains("探测"), "recovery probe never replaces business tasks");
    // Probe task itself stayed out of coverage/digest inputs.
    assert!(state.tasks.iter().filter(|t| t.probe_only && done_task(&t.status)).all(|t| t.channels.is_empty()));

    // --- Scenario B: handover that never confirms returns to standby. ---
    let mut state_b = make_state(t0);
    let mut chat_b = make_chat(&mut state_b, t0);
    let dir_b = std::env::temp_dir().join(format!("ops-handover-b-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir_b).unwrap();
    let requested_b = drive_to_stop_request(&mut state_b, &mut chat_b, &dir_b, t0);
    // Standby never confirms → deadline expires → authority returns to standby.
    let late = requested_b + sched::HANDOVER_DEADLINE_MS + 60_000;
    takeover_tick(&mut state_b, &dir_b, late);
    let rec_b = takeover_of(&state_b, &key);
    assert_eq!(rec_b.executor, "windows", "unconfirmed handover must fall back to standby");
    assert_eq!(rec_b.status, "active");
    assert_eq!(rec_b.standby_stop_requested_ms, 0, "stale stop instruction cleared");
    assert_eq!(rec_b.generation, 2, "no generation churn on abort");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&dir_b);
  }

  // ---------- H49-A 1027A: confirm guards, partial channel, zombie standby --

  #[test]
  fn split_rehearsal_handover_confirm_guards_partial_channel_and_zombie() {
    let dir = std::env::temp_dir().join(format!("ops-handover-guards-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let key_mt = sched::takeover_key("S1", "美团经营宝", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);

    // A standby_stopped confirmation lands while the standby is still active,
    // BEFORE any stop instruction exists. It is recorded but must never
    // satisfy complete_handover — confirmed < requested keeps the handover open.
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    let requested = drive_to_stop_request_pre(&mut state, &mut chat, &dir, t0, Some(t_sil + 10_000));
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.status, "handover");
    assert!(rec.standby_stop_requested_ms > 0);
    assert!(rec.standby_stopped_confirmed_ms < rec.standby_stop_requested_ms,
      "pre-request confirm predates the instruction and cannot release 02");
    let g2 = rec.generation;
    let lg = rec.login_group.clone();

    // Partial-channel check: while 抖音来客 is frozen in handover, the sibling
    // 美团经营宝 channel (still on 02) keeps working — receipts validate and a
    // fresh next-window task dispatches and completes. Per-key isolation, not
    // per-store. Tasks the probe-drive loop already sent are receipted first
    // so the next window can queue a fresh 美团 task.
    let sent_mt: Vec<String> = state.tasks.iter()
      .filter(|t| t.store_id == "S1" && t.platform == "美团经营宝" && t.status == "sent")
      .map(|t| t.id.clone()).collect();
    for id in sent_mt {
      let t = state.tasks.iter().find(|x| x.id == id).unwrap();
      let (platform, kind, ws) = (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms);
      let reply_at = ws + 5 * 60_000;
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
    }
    let next_window = requested + 10 * 60_000;
    queue_window(&mut state, next_window);
    let mt_new = state.tasks.iter()
      .find(|t| t.store_id == "S1" && t.platform == "美团经营宝" && queued_task(&t.status)
        && t.window_start_ms == sched::window_start(next_window))
      .map(|t| t.id.clone());
    let mt_id = mt_new.expect("fresh sibling-channel task must queue for the next window");
    // Drain serially until the 美团 task goes out; the frozen 抖音 task must
    // never be picked.
    let mut dispatched_mt = false;
    for _ in 0..40 {
      match dispatch_one(&mut state, &mut chat, next_window + 30_000) {
        Some(id) => {
          if id == mt_id { dispatched_mt = true; break; }
        }
        None => break,
      }
    }
    assert!(dispatched_mt, "sibling channel must dispatch during handover freeze");
    {
      let t = state.tasks.iter().find(|x| x.id == mt_id).unwrap();
      let (platform, kind, ws) = (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms);
      let reply_at = ws + 5 * 60_000;
      complete_reply(&mut chat, &state, &mt_id,
        platform_receipt_text(&mt_id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
    }
    assert_eq!(state.tasks.iter().find(|x| x.id == mt_id).unwrap().status, "done",
      "sibling channel receipt validates during freeze");
    assert!(state.tasks.iter().any(|t| {
      t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only && queued_task(&t.status)
    }), "frozen channel stays queued while siblings dispatch");
    assert_eq!(takeover_of(&state, &key_mt).executor, "02", "sibling record untouched");

    // Out-of-order confirm rejected: an older standby_stopped timestamp after
    // a newer standby report must not count.
    write_probe_batch(&dir, "sb-order", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, false, requested + 10_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, false, requested + 20_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 15_000),
    ]);
    let tick = takeover_tick(&mut state, &dir, requested + 25_000);
    assert!(tick.rejected >= 1, "out-of-order confirm must be rejected (rejected={})", tick.rejected);
    assert_eq!(takeover_of(&state, &key).status, "handover", "stale confirm cannot complete");

    // Fresh post-request confirm completes the handover exactly once.
    write_probe_batch(&dir, "sb-ok", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 30_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 40_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "02");
    assert_eq!(rec.generation, g2 + 1);
    assert_eq!(rec.status, "active");

    // Replayed batch is deduplicated: same reports under a new batch name are
    // rejected by per-target timestamp ordering, never double-counted.
    write_probe_batch(&dir, "sb-replay", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 30_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, false, requested + 35_000),
    ]);
    // Note: rehearsal never archives batches (production archives only after
    // save_state), so every tick replays history — rejections accumulate and
    // dedup is exercised on every pass. Assert the replay batch contributed.
    let tick2 = takeover_tick(&mut state, &dir, requested + 50_000);
    assert!(tick2.rejected >= 2, "old-generation replay fully rejected (rejected={})", tick2.rejected);
    assert_eq!(takeover_of(&state, &key).executor, "02");

    // Zombie standby: the old process may still be alive, but every report it
    // sends carries the dead generation — all rejected, and its claimed
    // authority is denied on both executor and generation.
    write_probe_batch(&dir, "sb-zombie", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, false, requested + 45_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2 + 1, true, true, true, requested + 46_000),
    ]);
    let tick3 = takeover_tick(&mut state, &dir, requested + 55_000);
    assert!(tick3.rejected >= 1, "old-generation zombie report rejected (rejected={})", tick3.rejected);
    assert!(tick3.applied >= 1, "gen3 standby report accepted but harmless while 02 holds");
    let recs = takeovers_to_sched(&state.takeovers);
    let sched_rec = recs.iter().find(|r| r.key == key).unwrap();
    let q = sched::AuthorityQuery {
      store_id: "S1", platform: "抖音来客", capability: "collection",
      login_group: &sched_rec.login_group, executor: "windows",
      generation: g2, at_ms: requested + 56_000,
    };
    assert!(matches!(sched::authority_query(&recs, &q), sched::AuthorityDecision::Denied(_)),
      "zombie standby authority denied");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn split_rehearsal_shared_login_serializes_during_and_after_handover() {
    let dir = std::env::temp_dir().join(format!("ops-shared-login-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let key_eval = sched::takeover_key("S1", "抖音来客", "evaluation");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    let requested = drive_to_stop_request(&mut state, &mut chat, &dir, t0);
    let g2 = takeover_of(&state, &key).generation;
    let lg = takeover_of(&state, &key).login_group.clone();
    assert_eq!(lg, "S1", "same-store channels share the login group");

    // The sibling key on the SAME login group (抖音来客 evaluation) is
    // suspended and has healthy standby probes — but the collection key is in
    // "handover": its standby is stopping, not gone, so no second standby may
    // spin up against the same login.
    let eval_gen = takeover_of(&state, &key_eval).generation;
    assert_eq!(takeover_of(&state, &key_eval).status, "suspended");
    write_probe_batch(&dir, "sb-eval", vec![
      probe_json("S1", "抖音来客", "evaluation", &lg, "windows", eval_gen, true, true, false, requested + 5_000),
      probe_json("S1", "抖音来客", "evaluation", &lg, "windows", eval_gen, true, true, false, requested + 6_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 10_000);
    assert_eq!(takeover_of(&state, &key_eval).status, "suspended",
      "shared login must stay serialized while sibling is mid-handover");
    assert_eq!(takeover_of(&state, &key_eval).executor, "02");

    // Collection handback completes → the login group is free → the sibling
    // standby activates on the next tick through the same formal path.
    write_probe_batch(&dir, "sb-ok2", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 20_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 30_000);
    assert_eq!(takeover_of(&state, &key).executor, "02", "collection handback done");
    takeover_tick(&mut state, &dir, requested + 31_000);
    let eval = takeover_of(&state, &key_eval);
    assert_eq!(eval.executor, "windows", "sibling standby activates once login frees");
    assert_eq!(eval.status, "active");
    assert!(eval.generation > eval_gen, "sibling activation bumps its own generation");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn split_rehearsal_handover_restart_persists_instruction_and_inflight() {
    let dir = std::env::temp_dir().join(format!("ops-handover-restart-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let state_dir = dir.join("state");
    std::fs::create_dir_all(&state_dir).unwrap();
    let path = state_path(&state_dir);
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    let requested = drive_to_stop_request(&mut state, &mut chat, &dir, t0);

    // A real task is already in flight (the probe-drive loop sent siblings
    // that were never receipted) when the process dies — reuse one as the
    // in-flight fixture rather than dispatching anew.
    let (inflight_id, inflight_key) = {
      let t = state.tasks.iter().find(|t| t.status == "sent")
        .expect("probe drive must leave sibling tasks in flight");
      (t.id.clone(), sched::takeover_key(&t.store_id, &t.platform, sched::capability_for_kind(parse_kind(&t.kind))))
    };
    save_state(&path, &state).unwrap();
    let chat_blob = serde_json::to_vec(&chat).unwrap();
    drop(state); drop(chat);

    // Restart: the stop instruction, handover status and in-flight markers
    // must all survive — nothing may be re-issued or lost.
    let mut state = load_state(&path).unwrap().unwrap();
    // Chat blob round-trips too — in-flight replies must survive the restart.
    let _chat: CueDirectChatRecord = serde_json::from_slice(&chat_blob).unwrap();
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.status, "handover", "handover survives restart");
    assert_eq!(rec.standby_stop_requested_ms, requested,
      "persisted stop instruction must not be re-issued or lost");
    assert!(state.tasks.iter().any(|t| t.id == inflight_id && t.status == "sent"),
      "in-flight task survives restart unanswered");

    // The in-flight task's own record keeps its marker; the handover key is
    // unaffected. Confirm arrives → handback completes while the other task
    // is still legitimately in flight.
    let g2 = rec.generation;
    let lg = rec.login_group.clone();
    write_probe_batch(&dir, "sb-rs", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 20_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 30_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "02", "handback completes across restart");
    assert_eq!(rec.generation, g2 + 1);
    // The unrelated in-flight task is neither redispatched nor resolved, and
    // reconcile re-marked its takeover record from persisted task state.
    assert!(state.tasks.iter().any(|t| t.id == inflight_id && t.status == "sent"),
      "in-flight task must not be touched by the handback");
    let inflight_rec = state.takeovers.iter().find(|r| r.key == inflight_key)
      .expect("in-flight task's takeover record must exist");
    assert_eq!(inflight_rec.in_flight_task, inflight_id,
      "in-flight marker re-derived from the persisted sent task after restart");
    let _ = std::fs::remove_dir_all(&dir);
  }

  // ---------- H49-A 1046A: resource deferral vs offline/window/permission --

  #[test]
  fn split_rehearsal_resource_deferral_keeps_owner_defers_then_recovers_per_channel() {
    let dir = std::env::temp_dir().join(format!("ops-resource-hold-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);
    let key_dy = sched::takeover_key("S1", "抖音来客", "collection");
    let key_mt = sched::takeover_key("S1", "美团经营宝", "collection");
    let lg = takeover_of(&state, &key_dy).login_group.clone();
    let gen = takeover_of(&state, &key_dy).generation;

    // 02 is alive but resource-gated: trusted held-reports for BOTH S1
    // channels arrive just before the lease would lapse. No receipts exist.
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    write_probe_batch(&dir, "held1", vec![
      probe_json_ex("S1", "抖音来客", "collection", &lg, "02", gen, true, true, false, true, t_sil - 30_000),
      probe_json_ex("S1", "美团经营宝", "collection", &lg, "02", gen, true, true, false, true, t_sil - 29_000),
    ]);
    takeover_tick(&mut state, &dir, t_sil);
    for key in [&key_dy, &key_mt] {
      let rec = takeover_of(&state, key);
      assert_eq!(rec.executor, "02", "resource hold must not hand ownership to standby");
      assert_eq!(rec.status, "active", "deferred primary keeps its lease, never suspends");
      assert!(rec.lease_until_ms > t_sil, "lease renews on held-report evidence");
      assert_eq!(rec.generation, gen, "no generation churn while deferred");
    }
    // status exposes the deferral as its own judgment.
    let view = status_json(false, "rehearsal".into(), Some(&state), t_sil);
    let tos = view["takeovers"].as_array().unwrap();
    assert!(tos.iter().any(|t| t["primaryResourceDeferred"] == true), "status must surface resource deferral");
    assert!(tos.iter().any(|t| t["primaryResourceHeldMs"].as_u64().unwrap_or(0) > 0));

    // Standby self-checks are healthy, yet activation cannot happen: the
    // records never suspended, and even forced they would refuse on fresh
    // held evidence. Single owner preserved — no 02/standby flap.
    write_probe_batch(&dir, "sb-arm", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", gen, true, true, false, t_sil + 1_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", gen, true, true, false, t_sil + 2_000),
    ]);
    takeover_tick(&mut state, &dir, t_sil + 3_000);
    assert_eq!(takeover_of(&state, &key_dy).executor, "02", "standby must not activate over a live deferred primary");

    // Dispatch gate: this window's S1 tasks queue but are deferred, not sent;
    // other stores continue. Deferral is per-key, not a global stop.
    queue_window(&mut state, t_sil + 4_000);
    let (_pick, blocked) = choose_dispatch(&state, &[], t_sil + 5_000);
    assert!(blocked.iter().any(|n| n.contains("资源暂缓") && n.contains("S1")),
      "deferred channels must be explicitly blocked: {blocked:?}");
    assert!(!blocked.iter().any(|n| n.contains("资源暂缓") && n.contains("S2")),
      "other stores unaffected by S1's resource hold");

    // Window passes while deferred: tasks expire as registered gaps — never
    // dispatched stale on a later cycle.
    let t_exp = t_sil + sched::TEN_MINUTES_MS + 120_000;
    expire_stale_queues(&mut state, t_exp);
    let s1_deferred: Vec<&OpsTask> = state.tasks.iter()
      .filter(|t| t.store_id == "S1" && !t.platform.is_empty() && t.window_start_ms == sched::window_start(t_sil + 4_000))
      .collect();
    assert!(!s1_deferred.is_empty());
    assert!(s1_deferred.iter().all(|t| t.status == "expired" && t.dispatched_at_ms == 0),
      "deferred work expires as gap, never sent stale: {:?}",
      s1_deferred.iter().map(|t| &t.status).collect::<Vec<_>>());

    // Hold lifts: executor reports healthy (resourceHeld cleared) and a real
    // receipt lands. Next window queues fresh ids; channels recover one at a
    // time through the same serial dispatch — single-flight per channel.
    let t_lift = t_exp + 60_000;
    write_probe_batch(&dir, "held-off", vec![
      probe_json_ex("S1", "抖音来客", "collection", &lg, "02", gen, true, true, false, false, t_lift - 1_000),
      probe_json_ex("S1", "美团经营宝", "collection", &lg, "02", gen, true, true, false, false, t_lift - 900),
    ]);
    takeover_tick(&mut state, &dir, t_lift);
    assert_eq!(takeover_of(&state, &key_dy).primary_resource_held_ms, 0, "healthy report clears the hold");
    queue_window(&mut state, t_lift + 1_000);
    let mut recovered = 0usize;
    while let Some(id) = dispatch_one(&mut state, &mut chat, t_lift + 30_000) {
      let is_s1 = state.tasks.iter().find(|t| t.id == id).unwrap().store_id == "S1";
      if !is_s1 { continue; }
      let (platform, kind, ws) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      let reply_at = ws + 5 * 60_000;
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, reply_at), reply_at);
      scan_ops(&chat, &mut state, reply_at);
      recovered += 1;
    }
    assert!(recovered >= 2, "both S1 channels recover through serial single-flight dispatch");
    assert!(state.tasks.iter().any(|t| t.store_id == "S1" && t.platform == "抖音来客" && done_task(&t.status)));
    assert!(state.tasks.iter().any(|t| t.store_id == "S1" && t.platform == "美团经营宝" && done_task(&t.status)));
    // Generation never moved — proof there was no takeover flap during the
    // entire deferral window.
    assert_eq!(takeover_of(&state, &key_dy).generation, gen);
    assert_eq!(takeover_of(&state, &key_dy).executor, "02");
    let _ = std::fs::remove_dir_all(&dir);
  }

  // ---------- H49-A 1123A: OS-level cross-process lock --------------------

  #[test]
  fn state_lock_os_exclusion_regardless_of_age_and_content() {
    // Regression for the two 1123A failures: (1) a just-created lock file
    // whose JSON was not yet written must still exclude; (2) a live holder
    // older than any age threshold must never be displaced. Exclusion now
    // comes from the OS lock on the file, not from file content or age.
    let dir = std::env::temp_dir().join(format!("ops-statlock-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // Bug 1 setup: lock file exists but is empty — no JSON metadata at all.
    std::fs::write(dir.join(STATE_LOCK_FILE), b"").unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let first = match OpsStateLock::acquire(&dir, t0).unwrap() {
      StateLockAcquire::Held(l) => l,
      StateLockAcquire::Busy => panic!("empty pre-existing lock file must still be acquirable"),
    };
    // Bug 1: second acquire while the first holds — even though the on-disk
    // content is not the holder's JSON — must see Busy.
    assert!(matches!(OpsStateLock::acquire(&dir, t0 + 1).unwrap(), StateLockAcquire::Busy),
      "held OS lock must exclude regardless of file content");
    // Bug 2: far beyond any plausible tick duration the live holder is NOT
    // stale — age is never consulted.
    assert!(matches!(
      OpsStateLock::acquire(&dir, t0 + 3_600_000).unwrap(),
      StateLockAcquire::Busy
    ), "live holder must never be displaced by age");
    // The exclusion is real at OS level: an independent fd on the same file
    // cannot take the lock either (same semantics a second process sees).
    let raw = std::fs::OpenOptions::new()
      .read(true)
      .write(true)
      .open(dir.join(STATE_LOCK_FILE))
      .unwrap();
    assert!(matches!(raw.try_lock(), Err(std::fs::TryLockError::WouldBlock)),
      "independent fd must observe the held OS lock");
    drop(raw);
    drop(first);
    // Release frees the lock for the next holder; still exactly one file.
    match OpsStateLock::acquire(&dir, t0 + 2).unwrap() {
      StateLockAcquire::Held(second) => {
        assert!(matches!(OpsStateLock::acquire(&dir, t0 + 3).unwrap(), StateLockAcquire::Busy));
        drop(second);
      }
      StateLockAcquire::Busy => panic!("released lock must be re-acquirable"),
    }
    let entries: Vec<_> = std::fs::read_dir(&dir).unwrap()
      .map(|e| e.unwrap().file_name().into_string().unwrap())
      .collect();
    assert_eq!(entries, vec![STATE_LOCK_FILE.to_string()],
      "lock must leave exactly one file — no archive pile-up");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn state_lock_released_on_process_death() {
    // Regression for the second half of bug 2: a holder that dies without
    // dropping (kill -9, panic, power loss) must free the lock via the
    // kernel — no stale-file reclamation, no age guesswork. The child is
    // this same test binary re-executed with an env marker.
    const CHILD_ENV: &str = "OPS_STATLOCK_CHILD_DIR";
    if let Ok(child_dir) = std::env::var(CHILD_ENV) {
      let dir = PathBuf::from(child_dir);
      let _guard = match OpsStateLock::acquire(&dir, 0).unwrap() {
        StateLockAcquire::Held(g) => g,
        StateLockAcquire::Busy => std::process::exit(3),
      };
      std::fs::write(dir.join("child-ready"), b"1").unwrap();
      std::thread::sleep(std::time::Duration::from_secs(120));
      return;
    }
    let dir = std::env::temp_dir().join(format!("ops-statlock-xproc-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let exe = std::env::current_exe().unwrap();
    // Substring filter: the name is unique, and --exact would also demand
    // the crate-root prefix that module_path! may or may not include.
    let mut child = std::process::Command::new(exe)
      .args(["state_lock_released_on_process_death", "--test-threads=1"])
      .env(CHILD_ENV, dir.to_string_lossy().to_string())
      .stdout(std::fs::File::create(dir.join("child-stdout.log")).unwrap())
      .stderr(std::fs::File::create(dir.join("child-stderr.log")).unwrap())
      .spawn()
      .expect("spawn lock-holder child");
    // Wait until the child confirms it holds the OS lock.
    let ready = dir.join("child-ready");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !ready.exists() {
      assert!(std::time::Instant::now() < deadline, "child never acquired the lock");
      std::thread::sleep(std::time::Duration::from_millis(50));
    }
    // While the other process lives, this process is refused — however long
    // it has held the lock.
    assert!(matches!(OpsStateLock::acquire(&dir, u64::MAX).unwrap(), StateLockAcquire::Busy),
      "live foreign process must hold the lock exclusively");
    // Kill it hard: no Drop, no cleanup — the kernel must release the lock.
    child.kill().unwrap();
    child.wait().unwrap();
    match OpsStateLock::acquire(&dir, 1).unwrap() {
      StateLockAcquire::Held(g) => drop(g),
      StateLockAcquire::Busy => panic!("killed holder's lock must be released by the OS"),
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn split_rehearsal_probe_heartbeats_alone_never_trigger_handback() {
    // 1116A: missing real signals must NOT auto-declare recovery. Standby
    // holds the channel; 02 sends nothing but healthy probe heartbeats —
    // streaks, readonly flags, even dozens of reports — yet with zero
    // validated receipts the handover must never begin.
    let dir = std::env::temp_dir().join(format!("ops-no-signal-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let mut state = make_state(t0);
    let chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(&mut state, &dir, t_sil);
    let g1 = takeover_of(&state, &key).generation;
    let lg = takeover_of(&state, &key).login_group.clone();
    write_probe_batch(&dir, "sb1", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil + 1_000),
    ]);
    takeover_tick(&mut state, &dir, t_sil + 2_000);
    assert_eq!(takeover_of(&state, &key).executor, "windows", "standby activated on real probes");
    let g2 = takeover_of(&state, &key).generation;

    // Ten rounds of pure 02 probe heartbeats — alive, readonly, current
    // generation — but NOT ONE validated business receipt exists.
    for i in 0..10u64 {
      let at = t_sil + 3 * 60_000 + i * 60_000;
      write_probe_batch(&dir, &format!("hb{i}"), vec![
        probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, at),
        probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, at + 1_000),
      ]);
      takeover_tick(&mut state, &dir, at + 2_000);
      let rec = takeover_of(&state, &key);
      assert_eq!(rec.status, "active", "heartbeat round {i}: no handover without receipt evidence");
      assert_eq!(rec.executor, "windows", "heartbeat round {i}: authority must not move");
      assert_eq!(rec.standby_stop_requested_ms, 0, "heartbeat round {i}: no stop instruction may issue");
    }
    // Simulated-heartbeat proof: probe streaks are saturated yet handover
    // gates still hold — only a validated receipt can open them.
    assert!(takeover_of(&state, &key).primary_probe_streak >= 10);
    assert!(takeover_of(&state, &key).primary_readonly_verified);
    let view = status_json(false, "rehearsal".into(), Some(&state), t_sil + 20 * 60_000);
    let rec_json = view["takeovers"].as_array().unwrap().iter()
      .find(|t| t["storeId"].as_str() == Some("S1")
        && t["platform"].as_str() == Some("抖音来客")
        && t["capability"].as_str() == Some("collection")).unwrap();
    assert_eq!(rec_json["primaryEvidenceFresh"], false,
      "no receipt evidence → recovery contract reads not-fresh");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = chat;
  }

  // ---------- H49-A 1056A: entry replay, dual-end refresh, in-flight conflict --

  #[test]
  fn split_rehearsal_entry_replay_dual_probe_and_late_inflight_conflict() {
    let dir = std::env::temp_dir().join(format!("ops-entry-race-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);

    // --- 同轮次重放（模拟第二个 tick 在状态已变后重跑 queue+dispatch）：
    // sent 任务绝不重派、任务号不重复、request_id 不被覆写。 ---
    queue_window(&mut state, t0);
    let first = dispatch_one(&mut state, &mut chat, t0 + 30_000).expect("first dispatch");
    let (first_req, first_reply) = {
      let t = state.tasks.iter().find(|t| t.id == first).unwrap();
      (t.request_id.clone(), t.reply_id.clone())
    };
    let ids_before: std::collections::HashSet<String> =
      state.tasks.iter().map(|t| t.id.clone()).collect();
    // Replay: same window queued and dispatched again — must pick a different
    // task or nothing, never the sent one.
    queue_window(&mut state, t0 + 31_000);
    assert!(state.tasks.iter().all(|t| ids_before.contains(&t.id)),
      "replayed queue_window must not mint duplicate task ids");
    if let Some(second) = dispatch_one(&mut state, &mut chat, t0 + 32_000) {
      assert_ne!(second, first, "sent task must never be dispatched twice");
    }
    let t = state.tasks.iter().find(|t| t.id == first).unwrap();
    assert_eq!(t.request_id, first_req, "replay must not overwrite the in-flight request");
    assert_eq!(t.reply_id, first_reply);

    // --- 两端同时刷新：同一批次内 02 与 windows 报告互不干扰，各自只喂
    // 自己的证据对。 ---
    let key = sched::takeover_key("S2", "美团经营宝", "collection");
    let lg = takeover_of(&state, &key).login_group.clone();
    let gen = takeover_of(&state, &key).generation;
    // Force S2 美团 collection suspended first so standby reports have a target.
    {
      // Age the lease by ticking far past expiry with no evidence for that key.
    }
    let t_late = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(&mut state, &dir, t_late);
    write_probe_batch(&dir, "dual", vec![
      probe_json("S2", "美团经营宝", "collection", &lg, "02", gen, true, true, false, t_late),
      probe_json("S2", "美团经营宝", "collection", &lg, "windows", gen, true, true, false, t_late + 500),
    ]);
    takeover_tick(&mut state, &dir, t_late + 1_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.primary_probe_streak, 1, "02 report feeds only primary evidence");
    assert_eq!(rec.health_probe_streak, 1, "windows report feeds only standby evidence");
    assert!(rec.primary_readonly_verified && rec.readonly_verified);
    assert_eq!(rec.executor, "02", "simultaneous refresh never transfers ownership by itself");

    // --- 过期持有人迟到 + 在途冲突：standby-held 渠道的恢复探测任务发出后
    // 未回执 → in_flight 挂上 → 交还被挂起；迟到回执原地核销后下一轮完成，
    // 旧代次证据不续新代次租约。 ---
    // Drive S1 抖音来客 collection to standby-held using the formal path.
    let mut state2 = make_state(t0);
    let mut chat2 = make_chat(&mut state2, t0);
    let dir2 = std::env::temp_dir().join(format!("ops-entry-race-b-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir2).unwrap();
    let key1 = sched::takeover_key("S1", "抖音来客", "collection");
    // Suspend via lease expiry, activate standby, queue window.
    takeover_tick(&mut state2, &dir2, t0);
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(&mut state2, &dir2, t_sil);
    let g1 = takeover_of(&state2, &key1).generation;
    let lg1 = takeover_of(&state2, &key1).login_group.clone();
    write_probe_batch(&dir2, "sb1", vec![
      probe_json("S1", "抖音来客", "collection", &lg1, "windows", g1, true, true, false, t_sil),
      probe_json("S1", "抖音来客", "collection", &lg1, "windows", g1, true, true, false, t_sil + 1_000),
    ]);
    takeover_tick(&mut state2, &dir2, t_sil + 2_000);
    assert_eq!(takeover_of(&state2, &key1).executor, "windows");
    let g2 = takeover_of(&state2, &key1).generation;
    // 02 probes revive → recovery probe queued.
    let t2 = t_sil + 3 * 60_000;
    write_probe_batch(&dir2, "p1", vec![
      probe_json("S1", "抖音来客", "collection", &lg1, "02", g2, true, true, false, t2),
      probe_json("S1", "抖音来客", "collection", &lg1, "02", g2, true, true, false, t2 + 1_000),
    ]);
    takeover_tick(&mut state2, &dir2, t2 + 2_000);
    let probe = state2.tasks.iter()
      .find(|t| t.probe_only && t.store_id == "S1" && t.platform == "抖音来客")
      .expect("recovery probe queued").id.clone();
    // Dispatch the probe but DO NOT receipt it → in_flight marker on next tick.
    for _ in 0..20 {
      match dispatch_one(&mut state2, &mut chat2, t2 + 3_000) {
        Some(id) if id == probe => break,
        Some(_) => continue,
        None => break,
      }
    }
    assert_eq!(state2.tasks.iter().find(|t| t.id == probe).unwrap().status, "sent");
    takeover_tick(&mut state2, &dir2, t2 + 4_000);
    assert_eq!(takeover_of(&state2, &key1).in_flight_task, probe,
      "open probe marks in-flight and blocks handover completion");
    assert_eq!(takeover_of(&state2, &key1).status, "active",
      "no fresh receipt evidence yet → handover cannot even begin");
    // The probe receipt lands LATE (past its window) → late_done, resolves
    // in-flight in place, and its evidence still counts (validated receipt).
    let reply_at = t2 + sched::TEN_MINUTES_MS + 60_000;
    complete_reply(&mut chat2, &state2, &probe,
      platform_receipt_text(&probe, "抖音来客", sched::BatchKind::Inspection, reply_at), reply_at);
    scan_ops(&chat2, &mut state2, reply_at);
    takeover_tick(&mut state2, &dir2, reply_at + 1_000);
    let rec1 = takeover_of(&state2, &key1);
    assert_eq!(rec1.in_flight_task, "", "late receipt resolves in-flight in place");
    assert_eq!(state2.tasks.iter().find(|t| t.id == probe).unwrap().status, "late_done");
    // Handback now proceeds through the formal path; the late probe's
    // evidence was stamped with the dispatch-time generation and matches.
    takeover_tick(&mut state2, &dir2, reply_at + 2_000);
    assert_eq!(takeover_of(&state2, &key1).status, "handover");
    // Windows confirms stop → complete → gen3. Any further old-gen receipt
    // for this key renews nothing.
    let requested = takeover_of(&state2, &key1).standby_stop_requested_ms;
    assert!(requested > 0);
    write_probe_batch(&dir2, "sb-ok", vec![
      probe_json("S1", "抖音来客", "collection", &lg1, "windows", g2, true, true, true, requested + 30_000),
    ]);
    takeover_tick(&mut state2, &dir2, requested + 40_000);
    let rec_done = takeover_of(&state2, &key1);
    assert_eq!(rec_done.executor, "02");
    assert_eq!(rec_done.generation, g2 + 1);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&dir2);
  }

  // ---------- H49-A 1133A: send-boundary clearance, dual-instance, cross-day -

  fn takeover_mut<'a>(state: &'a mut OpsState, key: &str) -> &'a mut OpsTakeover {
    state.takeovers.iter_mut().find(|r| r.key == key).unwrap()
  }

  fn first_task_index(state: &OpsState, pred: impl Fn(&OpsTask) -> bool) -> usize {
    state.tasks.iter().position(pred).expect("task must exist")
  }

  #[test]
  fn split_rehearsal_dispatch_clearance_binds_authority_at_send_boundary() {
    // The send-boundary gate re-validates work-order + executor + channel +
    // lease + handover state on the LIVE records — a pick screened earlier
    // can never slip through on stale authority.
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let mut state = make_state(t0);
    let _chat = make_chat(&mut state, t0);
    ensure_takeovers(&mut state, t0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    queue_window(&mut state, t0);
    let biz_idx = first_task_index(&state, |t| {
      t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only
    });
    let mut probe_task = state.tasks[biz_idx].clone();
    probe_task.id = "OPS-TEST-探测-S1-抖音来客".into();
    probe_task.probe_only = true;
    state.tasks.push(probe_task);
    let probe_idx = state.tasks.len() - 1;

    // 1) Healthy primary: both business and probe clearance pass.
    assert!(dispatch_clearance(&state, &state.tasks[biz_idx], t0).is_ok());
    // Probe against a primary-held key is meaningless → refused.
    assert!(dispatch_clearance(&state, &state.tasks[probe_idx], t0).is_err());

    // 2) Standby holds on a live lease: business refused, probe allowed.
    {
      let rec = takeover_mut(&mut state, &key);
      rec.executor = "windows".into();
      rec.status = "active".into();
      rec.generation = 2;
      rec.lease_until_ms = t0 + sched::TAKEOVER_LEASE_MS;
    }
    let err = dispatch_clearance(&state, &state.tasks[biz_idx], t0).unwrap_err();
    assert!(err.contains("备用端持有执行权"), "{err}");
    assert!(dispatch_clearance(&state, &state.tasks[probe_idx], t0).is_ok(),
      "live standby lease keeps the recovery probe dispatchable");

    // 3) Same standby record but lease lapsed: probe clearance fails too —
    //    and choose_dispatch no longer bypasses it for the probe.
    takeover_mut(&mut state, &key).lease_until_ms = t0 - 1;
    assert!(dispatch_clearance(&state, &state.tasks[probe_idx], t0).is_err(),
      "expired standby lease must refuse the probe at the boundary");
    let (pick, _) = choose_dispatch(&state, &[], t0);
    assert_ne!(pick, Some((false, probe_idx)),
      "lapsed-lease standby must not bypass the takeover block for probes");

    // 4) Handover in flight: everything for the key stays frozen.
    {
      let rec = takeover_mut(&mut state, &key);
      rec.status = "handover".into();
      rec.lease_until_ms = t0 + sched::TAKEOVER_LEASE_MS;
    }
    assert!(dispatch_clearance(&state, &state.tasks[biz_idx], t0).unwrap_err().contains("交还中"));
    assert!(dispatch_clearance(&state, &state.tasks[probe_idx], t0).is_err(),
      "probe bypass requires active standby, never handover");
  }

  #[test]
  fn split_rehearsal_cross_day_unique_single_execution_and_late_receipt() {
    // Day1 09:00 window dispatches; the S1 抖音来客 task is left unanswered
    // past its timeout. Day2 same clock must mint NEW unique ids, never
    // resend the dead one; a serialized second instance sees sent state and
    // cannot re-pick it; the day1 late receipt lands as late_done only.
    let day1 = bj_ms(2026, 12, 21, 9, 0);
    let day2 = bj_ms(2026, 12, 22, 9, 0);
    let mut state = make_state(day1);
    let mut chat = make_chat(&mut state, day1);
    ensure_takeovers(&mut state, day1);
    queue_window(&mut state, day1);
    let target_id = state.tasks.iter()
      .find(|t| t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only)
      .unwrap().id.clone();
    assert!(target_id.contains("20261221"), "day1 task id carries its date: {target_id}");
    // Drain dispatches until the target is sent; receipt everything else.
    for _ in 0..30 {
      let Some(id) = dispatch_one(&mut state, &mut chat, day1 + 30_000) else { break };
      if id == target_id { break }
      let (platform, kind, ws) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, ws + 5 * 60_000), ws + 5 * 60_000);
      scan_ops(&chat, &mut state, ws + 5 * 60_000);
    }
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    assert_eq!(state.tasks.iter().find(|t| t.id == target_id).unwrap().status, "sent");
    // Production reconciles every tick; mirror that while the task is sent so
    // the in-flight marker is attached before the timeout transition.
    reconcile_takeovers(&mut state, day1 + 5 * 60_000);
    assert_eq!(takeover_of(&state, &key).in_flight_task, target_id);
    // 15-minute timeout → gap registration; in-flight marker + unknown flag.
    let t_to = day1 + 20 * 60_000;
    scan_ops(&chat, &mut state, t_to);
    reconcile_takeovers(&mut state, t_to);
    assert_eq!(state.tasks.iter().find(|t| t.id == target_id).unwrap().status, "timeout");
    assert!(!takeover_of(&state, &key).in_flight_task.is_empty(), "in-flight must be tracked");
    assert!(takeover_of(&state, &key).submission_unknown, "timeout marks submission unknown");

    // Day2: expire stale queued work, queue the new window — ids are unique.
    queue_window(&mut state, day2);
    let day2_ids: Vec<String> = state.tasks.iter()
      .filter(|t| t.window_start_ms >= day2 - 60_000 && t.window_start_ms < day2 + 60_000)
      .map(|t| t.id.clone()).collect();
    assert!(day2_ids.iter().all(|id| id.contains("20261222")), "day2 ids carry their own date");
    assert!(!day2_ids.contains(&target_id), "dead day1 task is never resurrected");
    assert!(state.tasks.iter().find(|t| t.id == target_id).unwrap().status == "timeout",
      "timeout task is never re-dispatched");

    // Second instance: serialize + reload the state exactly like a second
    // process would; queueing and dispatch on the clone cannot double-send.
    let snapshot: OpsState = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
    let mut state_b = snapshot;
    let before = state_b.tasks.len();
    queue_window(&mut state_b, day2 + 60_000);
    assert_eq!(state_b.tasks.len(), before, "second instance queues zero duplicates");
    let mut chat_b = chat.clone();
    let mut repicked = Vec::new();
    for _ in 0..30 {
      match dispatch_one(&mut state_b, &mut chat_b, day2 + 90_000) {
        Some(id) => repicked.push(id),
        None => break,
      }
    }
    assert!(repicked.iter().all(|id| id.contains("20261222")),
      "second instance only dispatches day2 ids, never resurrects day1: {repicked:?}");

    // The day1 receipt finally lands on day2 → late_done in place, resolves
    // in-flight, and feeds nothing into day2 coverage.
    let (platform, kind) = {
      let t = state.tasks.iter().find(|t| t.id == target_id).unwrap();
      (t.platform.clone(), parse_kind(&t.kind))
    };
    complete_reply(&mut chat, &state, &target_id,
      platform_receipt_text(&target_id, &platform, kind, day2 + 120_000), day2 + 120_000);
    scan_ops(&chat, &mut state, day2 + 120_000);
    reconcile_takeovers(&mut state, day2 + 120_000);
    assert_eq!(state.tasks.iter().find(|t| t.id == target_id).unwrap().status, "late_done");
    assert!(takeover_of(&state, &key).in_flight_task.is_empty(), "late receipt resolves in-flight");
    assert!(takeover_of(&state, &key).submission_unknown == false);
  }

  #[test]
  fn split_rehearsal_late_receipt_after_handback_cannot_feed_new_generation() {
    // A receipt produced under the standby-era generation must never count
    // as fresh primary evidence for the post-handback generation — the
    // dispatch-time generation stamp is the binding, not arrival order.
    let dir = std::env::temp_dir().join(format!("ops-genbind-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    let requested = drive_to_stop_request(&mut state, &mut chat, &dir, t0);
    let g2 = takeover_of(&state, &key).generation;
    let lg = takeover_of(&state, &key).login_group.clone();
    write_probe_batch(&dir, "sb-ok", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 30_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 40_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "02");
    assert_eq!(rec.generation, g2 + 1, "handback bumped generation");
    // The standby-era probe receipt (generation g2) is already on record.
    // Re-scanning and re-ticking must NOT surface it as fresh evidence for
    // the new generation — primaryEvidence stays empty until a gen-g2+1
    // receipt validates.
    scan_ops(&chat, &mut state, requested + 41_000);
    takeover_tick(&mut state, &dir, requested + 42_000);
    let view = status_json(false, "rehearsal".into(), Some(&state), requested + 43_000);
    let entry = view["takeovers"].as_array().unwrap().iter()
      .find(|t| t["storeId"].as_str() == Some("S1")
        && t["platform"].as_str() == Some("抖音来客")
        && t["capability"].as_str() == Some("collection"))
      .unwrap();
    assert_eq!(entry["primaryEvidenceFresh"], false,
      "old-generation receipt must not renew the new epoch: {entry}");
    assert_eq!(entry["generation"], g2 + 1);
    let _ = std::fs::remove_dir_all(&dir);
  }

  // ---------- H49-A 1210A: evidence-grade receipts, partial recovery -------

  #[test]
  fn split_rehearsal_native_date_gate_partial_recovery_and_dual_instance() {
    // Recovery evidence must carry a NATIVE business date: a channel row whose
    // 平台更新 is 未知 validates as business data but produces zero takeover
    // evidence. Per-channel independence lets siblings continue; consecutive
    // probe failures reset the streak; a second instance re-applying the
    // same probe batch sees it already archived — single application only.
    let dir = std::env::temp_dir().join(format!("ops-native-date-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key_dy = sched::takeover_key("S1", "抖音来客", "collection");
    let key_mt = sched::takeover_key("S1", "美团经营宝", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);
    // 02 silent past one lease → both S1 channels suspend.
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(&mut state, &dir, t_sil);
    assert_eq!(takeover_of(&state, &key_dy).status, "suspended");
    // Standby reports for 抖音来客 only → that key activates; 美团 stays 02.
    let g1 = takeover_of(&state, &key_dy).generation;
    let lg = takeover_of(&state, &key_dy).login_group.clone();
    write_probe_batch(&dir, "sb-a", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil + 1_000),
    ]);
    takeover_tick(&mut state, &dir, t_sil + 2_000);
    let rec = takeover_of(&state, &key_dy);
    assert_eq!(rec.executor, "windows");
    let g2 = rec.generation;

    // Real window: 抖音来客 business task frozen, 美团 + other stores continue.
    let t2 = bj_ms(2026, 12, 21, 10, 20);
    queue_window(&mut state, t2);
    let dy_biz = state.tasks.iter().find(|t| {
      t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only
    }).unwrap().id.clone();
    let mt_biz = state.tasks.iter().find(|t| {
      t.store_id == "S1" && t.platform == "美团经营宝" && !t.probe_only
    }).unwrap().id.clone();
    // Drain: receipt everything dispatchable; the frozen channel never picks.
    let mut mt_done = false;
    for _ in 0..40 {
      let Some(id) = dispatch_one(&mut state, &mut chat, t2 + 30_000) else { break };
      assert_ne!(id, dy_biz, "standby-held channel must never dispatch to 02");
      if id == mt_biz { mt_done = true; }
      let (platform, kind, ws) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, ws + 5 * 60_000), ws + 5 * 60_000);
      scan_ops(&chat, &mut state, ws + 5 * 60_000);
    }
    assert!(mt_done, "sibling channel on the same store must continue");
    assert_eq!(state.tasks.iter().find(|t| t.id == mt_biz).unwrap().status, "done");
    assert_eq!(state.tasks.iter().find(|t| t.id == dy_biz).unwrap().status, "queued",
      "frozen channel stays queued, never sent");
    // Sibling evidence landed on its own key — partial recovery is real;
    // its lease renewal happens on the next takeover_tick's maintain pass.
    reconcile_takeovers(&mut state, t2 + 6 * 60_000);
    let mt_task = state.tasks.iter().find(|t| t.id == mt_biz).unwrap();
    assert!(!mt_task.channel_evidence.is_empty(),
      "sibling channel evidence recorded independently of the frozen key");

    // 02 answers probes again → recovery probe queued for the frozen key.
    let tA = t2 + 60_000;
    write_probe_batch(&dir, "p-ok1", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, tA),
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, tA + 1_000),
    ]);
    takeover_tick(&mut state, &dir, tA + 2_000);
    assert!(takeover_of(&state, &key_dy).primary_probe_streak >= 2);
    let probe1 = state.tasks.iter()
      .find(|t| t.probe_only && t.store_id == "S1" && t.platform == "抖音来客")
      .expect("recovery probe queued")
      .id.clone();
    for _ in 0..40 {
      match dispatch_one(&mut state, &mut chat, tA + 30_000) {
        Some(id) if id == probe1 => break,
        Some(_) => continue,
        None => panic!("recovery probe must dispatch"),
      }
    }
    // Receipt WITHOUT a native business date: validates as business data but
    // must produce zero takeover evidence — handover cannot begin.
    let no_date = platform_receipt_text(&probe1, "抖音来客", sched::BatchKind::Inspection, tA + 5 * 60_000)
      .replacen(&format!("平台更新={}", sched::bj_label(tA + 5 * 60_000)), "平台更新=未知", 1);
    assert!(no_date.contains("平台更新=未知"));
    complete_reply(&mut chat, &state, &probe1, no_date, tA + 5 * 60_000);
    scan_ops(&chat, &mut state, tA + 5 * 60_000 + 1_000);
    reconcile_takeovers(&mut state, tA + 5 * 60_000 + 1_000);
    takeover_tick(&mut state, &dir, tA + 5 * 60_000 + 2_000);
    let probe_task = state.tasks.iter().find(|t| t.id == probe1).unwrap();
    assert!(done_task(&probe_task.status), "unknown-date receipt still books as business data");
    assert!(probe_task.channel_evidence.is_empty(),
      "平台更新=未知 must yield zero takeover evidence");
    assert_eq!(takeover_of(&state, &key_dy).status, "active",
      "no native date → handover_ready false → no handover");

    // Consecutive failures: two unhealthy 02 reports reset the streak, and a
    // standby lease refresh keeps the standby alive meanwhile.
    let t_fail = tA + 7 * 60_000;
    write_probe_batch(&dir, "p-fail", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, false, true, false, t_fail),
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, false, true, false, t_fail + 1_000),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, false, t_fail + 2_000),
    ]);
    takeover_tick(&mut state, &dir, t_fail + 3_000);
    assert_eq!(takeover_of(&state, &key_dy).primary_probe_streak, 0,
      "consecutive failures reset the recovery streak");
    assert_eq!(takeover_of(&state, &key_dy).status, "active", "standby lease renewed by its own reports");

    // Recovery: healthy dual probes + readonly + a NATIVE-dated receipt on the
    // next window's probe → handover begins for this channel only.
    let t_rec = t_fail + 4 * 60_000;
    write_probe_batch(&dir, "p-ok2", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, false, t_rec),
      probe_json("S1", "抖音来客", "collection", &lg, "02", g2, true, true, true, t_rec + 1_000),
    ]);
    takeover_tick(&mut state, &dir, t_rec + 2_000);
    let probe2 = state.tasks.iter()
      .filter(|t| t.probe_only && t.store_id == "S1" && t.platform == "抖音来客" && queued_task(&t.status))
      .last().expect("second recovery probe queued")
      .id.clone();
    assert_ne!(probe2, probe1, "next window mints a distinct probe id");
    for _ in 0..40 {
      match dispatch_one(&mut state, &mut chat, t_rec + 30_000) {
        Some(id) if id == probe2 => break,
        Some(_) => continue,
        None => panic!("second recovery probe must dispatch"),
      }
    }
    let dated = platform_receipt_text(&probe2, "抖音来客", sched::BatchKind::Inspection, t_rec + 5 * 60_000);
    complete_reply(&mut chat, &state, &probe2, dated, t_rec + 5 * 60_000);
    scan_ops(&chat, &mut state, t_rec + 5 * 60_000 + 1_000);
    reconcile_takeovers(&mut state, t_rec + 5 * 60_000 + 1_000);
    takeover_tick(&mut state, &dir, t_rec + 5 * 60_000 + 2_000);
    assert_eq!(takeover_of(&state, &key_dy).status, "handover",
      "native-dated receipt + dual probes + readonly begin handover");
    assert_eq!(takeover_of(&state, &key_mt).executor, "02",
      "sibling channel untouched by this channel's handover");

    // Dual-instance on the native entry: archive consumed batches like the
    // production tick does, hand the persisted state to a second instance —
    // its takeover_tick must apply zero reports (batch already archived).
    let batches = collect_probe_batches(&state, &dir);
    archive_probe_batches(&mut state, &batches);
    let state_b: OpsState = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
    let mut state_b = state_b;
    let tick_b = takeover_tick(&mut state_b, &dir, t_rec + 6 * 60_000);
    assert_eq!(tick_b.applied, 0, "second instance must not re-apply archived batches");
    assert_eq!(tick_b.rejected, 0);
    let _ = std::fs::remove_dir_all(&dir);
  }

  // ---------- H49-A 1230A: per-channel gap classification readback ------

  #[test]
  fn split_rehearsal_channel_gap_omission_surfaces_per_key_in_status() {
    // The 09:30 daily receipt left eight channel gaps (日期待核/需要授权/
    // 报表不可达/身份冻结类). Ops-schedule receipts carry the same per-channel
    // 缺因 vocabulary; status must surface the freshest omission per takeover
    // key so the mainline can verify gap classification read-only. A later
    // complete receipt clears the omission; probe tasks never contribute.
    let dir = std::env::temp_dir().join(format!("ops-gapcls-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);
    assert!(state.takeovers.iter().any(|r| sched::takeover_key(&r.store_id, &r.platform, &r.capability) == key));

    let t2 = bj_ms(2026, 12, 21, 10, 20);
    queue_window(&mut state, t2);
    let (target, ws) = {
      let t = state.tasks.iter().find(|t| {
        t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only
          && t.window_start_ms == sched::window_start(t2)
      }).unwrap();
      (t.id.clone(), t.window_start_ms)
    };
    let mut guard = 0;
    loop {
      guard += 1;
      assert!(guard < 20, "target channel task must dispatch within the window");
      let id = dispatch_one(&mut state, &mut chat, t2 + 30_000).expect("dispatchable task");
      let (platform, kind, task_ws) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      let content = if id == target {
        format!(
          "02门店回执 V1\n任务号：{id}\n检查时间：{}\n渠道：{platform}｜直播=未开播｜投放=无异常｜负面=无新增｜入口=可读｜平台更新={}｜缺因=日期待核\n建议：先内部复核\n证据：本店独立浏览器只读页面",
          sched::bj_label(task_ws + 5 * 60_000), sched::bj_label(task_ws + 5 * 60_000),
        )
      } else {
        platform_receipt_text(&id, &platform, kind, task_ws + 5 * 60_000)
      };
      complete_reply(&mut chat, &state, &id, content, task_ws + 5 * 60_000);
      scan_ops(&chat, &mut state, task_ws + 5 * 60_000);
      if id == target { break; }
    }
    let find_entry = |view: &Value| {
      view["takeovers"].as_array().unwrap().iter().find(|t| {
        t["storeId"].as_str() == Some("S1")
          && t["platform"].as_str() == Some("抖音来客")
          && t["capability"].as_str() == Some("collection")
      }).cloned().unwrap()
    };
    let view = status_json(false, "rehearsal".into(), Some(&state), t2 + 6 * 60_000);
    let entry = find_entry(&view);
    assert_eq!(entry["channelGapOmission"].as_str(), Some("日期待核"),
      "freshest omission must surface for the exact key: {entry}");
    assert_eq!(entry["channelGapTaskId"].as_str(), Some(target.as_str()));
    assert_eq!(entry["channelGapAtMs"].as_u64(), Some(ws + 5 * 60_000));

    // A later complete receipt on the same channel clears the gap — the
    // classification always reflects the freshest validated receipt.
    let t3 = bj_ms(2026, 12, 21, 10, 30);
    queue_window(&mut state, t3);
    let target2 = state.tasks.iter().find(|t| {
      t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only
        && t.window_start_ms == sched::window_start(t3)
    }).unwrap().id.clone();
    let mut guard = 0;
    loop {
      guard += 1;
      assert!(guard < 20);
      let id = dispatch_one(&mut state, &mut chat, t3 + 30_000).expect("dispatchable task");
      let (platform, kind, task_ws) = {
        let t = state.tasks.iter().find(|t| t.id == id).unwrap();
        (t.platform.clone(), parse_kind(&t.kind), t.window_start_ms)
      };
      complete_reply(&mut chat, &state, &id,
        platform_receipt_text(&id, &platform, kind, task_ws + 5 * 60_000),
        task_ws + 5 * 60_000);
      scan_ops(&chat, &mut state, task_ws + 5 * 60_000);
      if id == target2 { break; }
    }
    let view = status_json(false, "rehearsal".into(), Some(&state), t3 + 6 * 60_000);
    let entry = find_entry(&view);
    assert_eq!(entry["channelGapOmission"].as_str(), Some(""),
      "complete receipt clears the gap: {entry}");
    assert_eq!(entry["channelGapTaskId"].as_str(), Some(target2.as_str()));
    let _ = std::fs::remove_dir_all(&dir);
  }

  // ---------- H49-A 1245A: recovery-evidence gates before handback --------

  // Drives one recovery-probe round through the formal entries: queues the
  // window's business tasks, feeds fresh 02 probe reports, lets the tick
  // queue recovery probes, then dispatches and receipts EVERY probe_only
  // task that goes out with the caller's receipt variant. Returns the ids.
  fn probe_round(
    state: &mut OpsState,
    chat: &mut CueDirectChatRecord,
    dir: &std::path::Path,
    window: u64,
    login_group: &str,
    generation: u64,
    receipt: &dyn Fn(&str, u64) -> String,
  ) -> (Vec<String>, u64) {
    queue_window(state, window);
    write_probe_batch(dir, &format!("p-{}", window), vec![
      probe_json("S1", "抖音来客", "collection", login_group, "02", generation, true, true, false, window),
      probe_json("S1", "抖音来客", "collection", login_group, "02", generation, true, true, false, window + 1_000),
      // Standby self-report keeps its lease alive across multi-window rounds.
      probe_json("S1", "抖音来客", "collection", login_group, "windows", generation, true, true, false, window + 500),
    ]);
    takeover_tick(state, dir, window + 2_000);
    let reply_at = window + 5 * 60_000;
    let mut receipted = Vec::new();
    for _ in 0..40 {
      let queued_probe = state.tasks.iter().any(|t| {
        t.probe_only && t.store_id == "S1" && t.platform == "抖音来客" && queued_task(&t.status)
      });
      if !receipted.is_empty() && !queued_probe {
        break;
      }
      let Some(id) = dispatch_one(state, chat, window + 3_000) else { break };
      let is_probe = state.tasks.iter().find(|t| t.id == id).unwrap().probe_only;
      if is_probe {
        complete_reply(chat, state, &id, receipt(&id, reply_at), reply_at);
        receipted.push(id);
      }
    }
    assert!(!receipted.is_empty(), "at least one recovery probe must dispatch and receipt");
    scan_ops(chat, state, reply_at);
    reconcile_takeovers(state, reply_at);
    takeover_tick(state, dir, reply_at + 1_000);
    (receipted, reply_at)
  }

  #[test]
  fn split_rehearsal_evidence_gates_gapped_stale_unknown_then_recovers_once() {
    // Real 02 recovery evidence must come from a receipt whose channel row
    // carries a NATIVE, RECENT platform-update timestamp AND an empty 缺因.
    // Rows that book as business data but declare an omission, carry an
    // unknown or stale (older than 48h before 检查时间) platform date, or
    // arrive for the wrong generation must never move the takeover toward
    // handback. Only the clean receipt may — and after stop-confirmation
    // the next cycle dispatches the channel exactly once.
    let dir = std::env::temp_dir().join(format!("ops-evgate-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let t0 = bj_ms(2026, 12, 21, 10, 0);
    let key = sched::takeover_key("S1", "抖音来客", "collection");
    let mut state = make_state(t0);
    let mut chat = make_chat(&mut state, t0);
    takeover_tick(&mut state, &dir, t0);
    let t_sil = t0 + sched::TAKEOVER_LEASE_MS + 60_000;
    takeover_tick(&mut state, &dir, t_sil);
    assert_eq!(takeover_of(&state, &key).status, "suspended");
    let g1 = takeover_of(&state, &key).generation;
    let lg = takeover_of(&state, &key).login_group.clone();
    write_probe_batch(&dir, "sb-ev", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil),
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g1, true, true, false, t_sil + 1_000),
    ]);
    takeover_tick(&mut state, &dir, t_sil + 2_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "windows");
    assert_eq!(rec.status, "active");
    let g2 = rec.generation;

    // Window 1: omission row (报表不可达) with a fresh native date — books as
    // business data but must yield zero takeover evidence.
    let w1 = sched::window_start(t_sil) + sched::TEN_MINUTES_MS;
    let (probes_a, _reply_a) = probe_round(&mut state, &mut chat, &dir, w1, &lg, g2,
      &|id, at| evidence_receipt_text(id, "抖音来客", at, "报表不可达", at));
    for id in &probes_a {
      let t = state.tasks.iter().find(|t| &t.id == id).unwrap();
      assert!(done_task(&t.status), "omission receipt still books as business data: {id}");
      assert!(t.channel_evidence.is_empty(), "缺因非空 must yield zero takeover evidence: {id}");
    }
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.status, "active", "omission row must not begin handover");
    assert_eq!(rec.standby_stop_requested_ms, 0);

    // Round 2: clean row but 平台更新 72h older than 检查时间 — stale cached
    // data, not a live read → zero evidence.
    let w2 = w1 + sched::TEN_MINUTES_MS;
    let (probes_b, _reply_b) = probe_round(&mut state, &mut chat, &dir, w2, &lg, g2,
      &|id, at| evidence_receipt_text(id, "抖音来客", at, "", at - 72 * 3_600_000));
    for id in &probes_b {
      assert!(state.tasks.iter().find(|t| &t.id == id).unwrap().channel_evidence.is_empty(),
        "platform_update older than 48h must yield zero takeover evidence: {id}");
    }
    assert_eq!(takeover_of(&state, &key).status, "active",
      "stale platform date must not begin handover");

    // Round 3: 平台更新=未知 → zero evidence (native-date gate, 1210A).
    let w3 = w2 + sched::TEN_MINUTES_MS;
    let (probes_c, _reply_c) = probe_round(&mut state, &mut chat, &dir, w3, &lg, g2,
      &|id, at| {
        evidence_receipt_text(id, "抖音来客", at, "", at)
          .replace(&format!("平台更新={}", sched::bj_label(at)), "平台更新=未知")
      });
    for id in &probes_c {
      assert!(state.tasks.iter().find(|t| &t.id == id).unwrap().channel_evidence.is_empty(),
        "平台更新=未知 must yield zero takeover evidence: {id}");
    }
    assert_eq!(takeover_of(&state, &key).status, "active");

    // Round 4: clean row — native fresh timestamp, empty 缺因 → evidence
    // lands and handover begins through the formal tick.
    let w4 = w3 + sched::TEN_MINUTES_MS;
    let (probes_d, reply_d) = probe_round(&mut state, &mut chat, &dir, w4, &lg, g2,
      &|id, at| evidence_receipt_text(id, "抖音来客", at, "", at));
    for id in &probes_d {
      assert!(!state.tasks.iter().find(|t| &t.id == id).unwrap().channel_evidence.is_empty(),
        "clean native-dated receipt must record takeover evidence: {id}");
    }
    takeover_tick(&mut state, &dir, reply_d + 2_000);
    assert_eq!(takeover_of(&state, &key).status, "handover",
      "clean evidence + dual probes + readonly begin handover");
    takeover_tick(&mut state, &dir, reply_d + 3_000);
    let requested = takeover_of(&state, &key).standby_stop_requested_ms;
    assert!(requested > 0, "stop instruction persisted");

    // Standby confirms stop → authority returns to 02 at generation+1.
    write_probe_batch(&dir, "sb-stop", vec![
      probe_json("S1", "抖音来客", "collection", &lg, "windows", g2, true, true, true, requested + 30_000),
    ]);
    takeover_tick(&mut state, &dir, requested + 40_000);
    let rec = takeover_of(&state, &key);
    assert_eq!(rec.executor, "02");
    assert_eq!(rec.generation, g2 + 1);

    // Next cycle: the channel dispatches exactly once under the new
    // generation — no standby double-run, no replayed probe as business.
    let t_next = sched::window_start(requested) + sched::TEN_MINUTES_MS + 30_000;
    queue_window(&mut state, t_next);
    let mut dispatches = 0usize;
    while let Some(id) = dispatch_one(&mut state, &mut chat, t_next + 30_000) {
      let t = state.tasks.iter().find(|t| t.id == id).unwrap();
      if t.store_id == "S1" && t.platform == "抖音来客" && !t.probe_only {
        dispatches += 1;
        assert_eq!(t.window_start_ms, sched::window_start(t_next));
      }
    }
    assert_eq!(dispatches, 1, "post-handback channel must dispatch exactly once");
    let _ = std::fs::remove_dir_all(&dir);
  }


  // ---------- H49-A 1332A: missed-run recovery & dedup across schedules ---

  // One tick mirror for schedule-level assertions: expire → catch-up → live
  // window → main batches, exactly the production order in ops_report_inner.
  fn schedule_tick(state: &mut OpsState, now: u64) {
    expire_stale_queues(state, now);
    for missed in sched::missed_special_windows(now) {
      let catchup = sched::plan_window_at(missed, &runtime_states(state));
      queue_store_tasks(state, &catchup, now);
      queue_main_batch(state, &catchup, now);
    }
    let plan = sched::plan_window(now, &runtime_states(state));
    queue_store_tasks(state, &plan, now);
    queue_main_batch(state, &plan, now);
    update_evening_report(state, now);
  }

  fn task_ids_for_window(state: &OpsState, window_start: u64) -> Vec<String> {
    let mut ids: Vec<String> = state.tasks.iter()
      .filter(|t| t.window_start_ms == window_start)
      .map(|t| t.id.clone()).collect();
    ids.sort();
    ids
  }

  #[test]
  fn split_rehearsal_missed_run_recovery_dedup_and_no_stale_replay() {
    // ---- Sleep across Beijing midnight -------------------------------------
    // Day1 22:55 last live window; process asleep until day2 00:20.
    let d1 = bj_ms(2026, 12, 21, 0, 0);
    let sleep_at = bj_ms(2026, 12, 21, 22, 55);
    let wake = bj_ms(2026, 12, 22, 0, 20);
    let mut state = make_state(d1);
    let _chat = make_chat(&mut state, d1);
    ensure_takeovers(&mut state, d1);
    // Leave day1's last inspection window queued but never dispatched.
    queue_window(&mut state, sleep_at);
    let stale_ids = task_ids_for_window(&state, sched::window_start(sleep_at));
    assert!(!stale_ids.is_empty());
    // Day2 00:20 tick: yesterday's windows must NOT replay; only the live
    // 00:20 inspection window queues; yesterday's queued work expires.
    schedule_tick(&mut state, wake);
    for id in &stale_ids {
      let t = state.tasks.iter().find(|t| &t.id == id).unwrap();
      assert_eq!(t.status, "expired", "{id} slept past TTL must expire, never dispatch");
    }
    let live_ids = task_ids_for_window(&state, sched::window_start(wake));
    assert_eq!(live_ids.len(), 10, "only the current window queues fresh work");
    assert!(state.tasks.iter().all(|t| t.window_start_ms < sched::beijing_day_start(wake)
      || t.status != "queued" || t.window_start_ms == sched::window_start(wake)),
      "no pre-midnight window may stay queued after the rollover tick");
    // Beijing day boundary is fixed +08:00 — host timezone cannot shift it.
    assert_eq!(sched::beijing_day_start(bj_ms(2026, 12, 22, 0, 1)), bj_ms(2026, 12, 22, 0, 0));
    assert_eq!(sched::beijing_day_start(bj_ms(2026, 12, 21, 23, 59)), bj_ms(2026, 12, 21, 0, 0));
    assert_eq!(sched::batch_at(bj_ms(2026, 12, 22, 21, 30)), sched::BatchKind::EvaluationDraft);
    assert_eq!(sched::batch_at(bj_ms(2026, 12, 22, 23, 0)), sched::BatchKind::EveningReport);
    assert_eq!(sched::batch_at(bj_ms(2026, 12, 22, 9, 30)), sched::BatchKind::DailyReconcile);

    // ---- Missed 23:00 evening report backfills exactly once ---------------
    // The day1 report was never generated (asleep at 23:00). The wake tick
    // already backfilled it; repeated ticks and later days never duplicate.
    assert_eq!(state.evening_reports.len(), 1,
      "the rollover tick must backfill yesterday's missed 23:00 report once");
    let backfilled = &state.evening_reports[0];
    assert_eq!(backfilled.day_start_ms, sched::beijing_day_start(sleep_at));
    assert_eq!(backfilled.generated_at_ms, wake, "honest late timestamp, not rewritten to 23:00");
    assert!(backfilled.missing_stores > 0, "slept-through day lists gaps, not fake coverage");
    schedule_tick(&mut state, wake + 2 * 60_000);
    assert_eq!(state.evening_reports.len(), 1, "backfill dedups on day_start_ms");
    // Two days later the same-day report path still works and no older day
    // is resurrected.
    let d3 = bj_ms(2026, 12, 24, 23, 5);
    schedule_tick(&mut state, d3);
    assert!(state.evening_reports.iter().any(|r| r.day_start_ms == sched::beijing_day_start(d3)));
    assert_eq!(state.evening_reports.iter().filter(|r| r.day_start_ms == sched::beijing_day_start(sleep_at)).count(), 1);

    // ---- Same-instant duplicate trigger ------------------------------------
    let dup_now = bj_ms(2026, 12, 24, 21, 33);
    schedule_tick(&mut state, dup_now);
    let count_after_first = state.tasks.len() + state.main_batches.len();
    schedule_tick(&mut state, dup_now);
    schedule_tick(&mut state, dup_now + 1_000);
    assert_eq!(state.tasks.len() + state.main_batches.len(), count_after_first,
      "same-window repeated ticks must not double-queue store tasks or main batches");

    // ---- Missed 21:30 evaluation draft catch-up within TTL -----------------
    // Fresh state, "asleep" 21:20→21:45: only the 21:30 Draft slot is inside
    // its 25-minute TTL; Prep (15m) already expired and must not replay.
    let d4 = bj_ms(2026, 12, 25, 0, 0);
    let mut s4 = make_state(d4);
    let mut c4 = make_chat(&mut s4, d4);
    ensure_takeovers(&mut s4, d4);
    let resume = bj_ms(2026, 12, 25, 21, 45);
    schedule_tick(&mut s4, resume);
    let draft_ids = task_ids_for_window(&s4, bj_ms(2026, 12, 25, 21, 30));
    assert_eq!(draft_ids.len(), 10, "missed 21:30 draft catch-up queues ten channel tasks");
    assert!(draft_ids.iter().all(|id| id.contains("-2130-")), "ids keep the ORIGINAL window stamp");
    assert!(s4.tasks.iter().all(|t| t.window_start_ms != bj_ms(2026, 12, 25, 21, 20)),
      "expired 21:20 prep window must never be queued");
    // Repeated ticks inside the TTL never duplicate the catch-up.
    schedule_tick(&mut s4, resume + 60_000);
    assert_eq!(task_ids_for_window(&s4, bj_ms(2026, 12, 25, 21, 30)).len(), 10);
    // Dispatch + receipt through the real scan path; then the draft closes.
    let mut done = 0;
    for _ in 0..40 {
      let Some(id) = dispatch_one(&mut s4, &mut c4, resume + 90_000) else { break };
      let kind = parse_kind(&s4.tasks.iter().find(|t| t.id == id).unwrap().kind);
      if kind != sched::BatchKind::EvaluationDraft { continue; }
      let platform = s4.tasks.iter().find(|t| t.id == id).unwrap().platform.clone();
      complete_reply(&mut c4, &s4, &id,
        platform_receipt_text(&id, &platform, kind, resume + 100_000), resume + 100_000);
      done += 1;
    }
    assert!(done > 0, "catch-up draft must actually dispatch and receipt");
    scan_ops(&c4, &mut s4, resume + 110_000);
    assert!(s4.tasks.iter().filter(|t| t.window_start_ms == bj_ms(2026, 12, 25, 21, 30))
      .all(|t| done_task(&t.status) || t.status == "sent" || t.status == "queued" || t.status == "timeout"),
      "no catch-up task may resurrect after receipt");

    // ---- Expired batch never replays a customer-facing action --------------
    // A second missed draft left queued past its 25-minute TTL expires; it
    // can never dispatch afterwards and the window is not re-queued.
    let resume2 = bj_ms(2026, 12, 25, 21, 56);
    schedule_tick(&mut s4, resume2);
    let expired_draft = s4.tasks.iter().filter(|t| {
      t.window_start_ms == bj_ms(2026, 12, 25, 21, 30) && t.status == "expired"
    }).count();
    assert!(expired_draft > 0 || s4.tasks.iter().filter(|t| t.window_start_ms == bj_ms(2026, 12, 25, 21, 30))
      .all(|t| !queued_task(&t.status)),
      "21:30 draft work past TTL must be expired or closed, never re-queued");
    let before = s4.tasks.len();
    schedule_tick(&mut s4, resume2 + 10 * 60_000);
    assert!(s4.tasks.iter().all(|t| !(t.window_start_ms == bj_ms(2026, 12, 25, 21, 30) && queued_task(&t.status))),
      "expired draft window must not re-enter the queue");
    let _ = before;

    // ---- Partial channel freeze: parked shared login blocks only its group --
    let mut s5 = make_state(d4);
    let mut c5 = make_chat(&mut s5, d4);
    ensure_takeovers(&mut s5, d4);
    let now5 = bj_ms(2026, 12, 25, 10, 0);
    queue_window(&mut s5, now5);
    // Park an S5 task → whole "partyking" login group freezes; S6 shares it.
    if let Some(t) = s5.tasks.iter_mut().find(|t| t.store_id == "S5" && t.platform == "抖音来客") {
      t.status = "parked".into();
    }
    let parked = parked_login_groups(&s5);
    assert!(parked.contains(&"partyking"));
    // choose_dispatch with the REAL parked set must skip S5+S6 (shared login)
    // while S1–S4 stay eligible. Simulate completions to walk the queue.
    let mut picked_stores = std::collections::HashSet::new();
    let mut blocked_notes = Vec::new();
    for _ in 0..40 {
      let (pick, blocked) = choose_dispatch(&s5, &parked, now5 + 30_000);
      for note in blocked { if !blocked_notes.contains(&note) { blocked_notes.push(note); } }
      let Some((false, index)) = pick else { break };
      let store_id = s5.tasks[index].store_id.clone();
      assert!(!["S5", "S6"].contains(&store_id.as_str()),
        "frozen shared-login store {store_id} must never be picked");
      picked_stores.insert(store_id);
      s5.tasks[index].status = "done".into();
      s5.tasks[index].validated_at_ms = now5 + 40_000;
    }
    // S5's only channel task is itself parked (not a queued candidate), so
    // only S6 registers a block note — the shared group still froze both.
    assert!(blocked_notes.iter().any(|n| n.contains("S6 共用登录 partyking")),
      "S6 must register as blocked by the shared partyking login, got {blocked_notes:?}");
    assert!(picked_stores.contains("S1") && picked_stores.contains("S4"),
      "unfrozen stores must keep dispatching while partyking group is parked");

    // ---- Pending receipt: sent-but-unanswered never duplicates, times out ---
    let now6 = bj_ms(2026, 12, 25, 10, 20);
    queue_window(&mut s5, now6);
    let Some(pending_id) = dispatch_one(&mut s5, &mut c5, now6 + 1_000) else {
      panic!("a dispatchable task must exist after the parked group drained");
    };
    // Same window re-tick while the reply is still pending: no duplicate task.
    schedule_tick(&mut s5, now6 + 2_000);
    assert_eq!(s5.tasks.iter().filter(|t| t.window_start_ms == sched::window_start(now6)
      && t.store_id == s5.tasks.iter().find(|t| t.id == pending_id).unwrap().store_id
      && t.platform == s5.tasks.iter().find(|t| t.id == pending_id).unwrap().platform).count(), 1,
      "pending receipt must not spawn a duplicate channel task");
    // Past ACTIVE_TIMEOUT the sent task resolves to timeout; its window is
    // stale by then and the NEXT window queues fresh ids instead.
    let later = now6 + 20 * 60_000;
    scan_ops(&c5, &mut s5, later);
    let pending = s5.tasks.iter().find(|t| t.id == pending_id).unwrap();
    assert!(matches!(pending.status.as_str(), "timeout" | "sent" | "waiting" | "parked"),
      "unanswered dispatch stays open until timeout, never silently done");
    schedule_tick(&mut s5, later);
    let next_window = sched::window_start(later);
    assert!(s5.tasks.iter().any(|t| t.window_start_ms == next_window && queued_task(&t.status)),
      "after the pending window the next inspection window must queue normally");
  }

}
