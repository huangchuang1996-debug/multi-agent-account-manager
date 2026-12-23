//! H49-B offline review-reply contract.
//!
//! This module is deliberately a policy/contract layer, not a second sender.
//! The original store-machine program supplies trusted review state, template
//! catalog and executor identity; this module decides what may be sent, reserves
//! one scoped approval action, and maps platform outcomes to record/recheck
//! instructions.

use crate::approval_policy::{
    finalize_approval_action, reserve_scoped_approval, unknown_write_recheck_budget,
    ApprovalReserveOutcome, ACTION_EXTERNAL_WRITE,
};
use crate::storage::{
    ApprovalActionRecord, ApprovalActionStatus, ApprovalCallContext, ApprovalEvent, ApprovalGrant,
    ApprovalGrantStatus, DirectApprovalOption, DirectApprovalRequest,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const REVIEW_REPLY_PROVIDER: &str = "h49_review_reply";
pub const REVIEW_REPLY_TOOL: &str = "review_reply";
pub const REVIEW_REPLY_ACTION: &str = "send_review_reply";
pub const DAILY_REVIEW_BATCH: &str = "daily_21_30";
pub const BEIJING_OFFSET_MS: i64 = 8 * 3_600_000;
pub const DAILY_REVIEW_CUTOFF_MS_OF_DAY: u64 = 21 * 3_600_000 + 30 * 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrustedTimeSource {
    /// Timestamp supplied directly by the platform/API.
    PlatformTimestamp,
    /// Collector-normalized timestamp taken from a platform-visible time.
    NormalizedPlatformDisplay,
    /// Trusted local/scheduler clock; valid for fetch time and batch clock only.
    TrustedLocalClock,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrustedInstant {
    pub unix_ms: u64,
    pub source: TrustedTimeSource,
}

impl TrustedInstant {
    pub fn platform(unix_ms: u64) -> Self {
        Self {
            unix_ms,
            source: TrustedTimeSource::PlatformTimestamp,
        }
    }

    pub fn normalized_platform(unix_ms: u64) -> Self {
        Self {
            unix_ms,
            source: TrustedTimeSource::NormalizedPlatformDisplay,
        }
    }

    pub fn trusted_local(unix_ms: u64) -> Self {
        Self {
            unix_ms,
            source: TrustedTimeSource::TrustedLocalClock,
        }
    }

    fn platform_sourced(&self) -> bool {
        matches!(
            self.source,
            TrustedTimeSource::PlatformTimestamp
                | TrustedTimeSource::NormalizedPlatformDisplay
        )
    }

    fn trusted(&self) -> bool {
        self.unix_ms > 0 && self.source != TrustedTimeSource::Unknown
    }
}

/// Trusted clock injected by the scheduler/dispatcher. The policy module never
/// reads wall-clock time itself, so tests and cross-end reconciliation use the
/// same explicit instant.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrustedClock {
    pub unix_ms: u64,
    pub source: TrustedTimeSource,
}

impl TrustedClock {
    pub fn trusted_local(unix_ms: u64) -> Self {
        Self {
            unix_ms,
            source: TrustedTimeSource::TrustedLocalClock,
        }
    }

    pub fn platform(unix_ms: u64) -> Self {
        Self {
            unix_ms,
            source: TrustedTimeSource::PlatformTimestamp,
        }
    }

    fn trusted(&self) -> bool {
        self.unix_ms > 0 && self.source != TrustedTimeSource::Unknown
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReviewTimeDecision {
    CurrentBatch,
    DeferredToNextBatch { reason: String },
    Unknown { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewSentiment {
    Positive,
    Neutral,
    Negative,
    Mixed,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewReplyState {
    #[default]
    NotReplied,
    ManuallyReplied,
    AlreadyRepliedByWorkflow,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewTemplateSource {
    #[default]
    PlatformTemplate,
    ApprovedFallback,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewItem {
    pub platform: String,
    pub merchant_subject: String,
    pub entity_id: String,
    pub review_id: String,
    pub revision: u64,
    /// Platform-visible creation time. This is required for 17.2 cutoff
    /// eligibility; local scrape time cannot replace it.
    pub created_at: Option<TrustedInstant>,
    /// Trusted collector acquisition time. A review produced before the cutoff
    /// but fetched after it belongs to the next business-day batch.
    pub fetched_at: Option<TrustedInstant>,
    pub sentiment: ReviewSentiment,
    pub state: ReviewReplyState,
    pub topics: Vec<String>,
    pub variables: BTreeMap<String, String>,
    pub merchant_replied: bool,
    pub follow_up_present: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyTemplate {
    pub id: String,
    pub source: ReviewTemplateSource,
    pub platform: String,
    pub entity_id: String,
    pub topics: Vec<String>,
    pub body: String,
    pub required_variables: Vec<String>,
    pub default_variables: BTreeMap<String, String>,
    pub enabled: bool,
    pub approved_decision_id: String,
    pub rule_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyBatch {
    pub id: String,
    pub business_day: String,
    pub scheduled_name: String,
    pub sequence_no: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewExecutorAuthority {
    pub executor_id: String,
    pub expected_executor_id: String,
    pub generation: u64,
    pub expected_generation: u64,
    pub active: bool,
}

pub struct ReviewReplyBatchJob<'a> {
    pub batch: &'a ReviewReplyBatch,
    pub expected_business_day: &'a str,
    pub context: &'a ApprovalCallContext,
    pub reviews: &'a [ReviewItem],
    pub templates: &'a [ReviewReplyTemplate],
    pub template_load_error: Option<&'a str>,
    pub executor: &'a ReviewExecutorAuthority,
    /// Injected trusted clock used only for Beijing business-day/cutoff checks.
    /// Missing or unknown source fails closed.
    pub trusted_clock: Option<TrustedClock>,
    pub now_ms: u64,
    pub device_id: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyDraft {
    pub dedupe_key: String,
    pub batch_id: String,
    pub review_id: String,
    pub revision: u64,
    pub platform: String,
    pub merchant_subject: String,
    pub entity_id: String,
    pub body: String,
    pub template_id: String,
    pub template_source: ReviewTemplateSource,
    pub template_rule_version: String,
    pub approved_decision_id: String,
    pub action_key: String,
    pub grant_id: String,
    pub decision_id: String,
    pub rule_version: String,
    pub executor_id: String,
    pub executor_generation: u64,
    pub created_at_ms: u64,
    pub fetched_at_ms: u64,
    pub cutoff_at_ms: u64,
    pub template_hash: String,
    pub body_hash: String,
    pub grant_tools: Vec<String>,
    pub grant_resources: Vec<String>,
    pub grant_actions: Vec<String>,
    pub grant_external_send_allowed: bool,
    pub grant_valid_from_ms: u64,
    pub grant_expires_at_ms: u64,
    pub grant_max_actions: u32,
    pub grant_used_actions_at_reserve: u32,
    pub grant_scope_hash: String,
    pub reserved_at_ms: u64,
}

pub struct ReviewSendCheck<'a> {
    pub latest_review: &'a ReviewItem,
    pub templates: &'a [ReviewReplyTemplate],
    pub template_load_error: Option<&'a str>,
    pub executor: &'a ReviewExecutorAuthority,
    pub now_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReviewReplyItemOutcome {
    Eligible { draft: ReviewReplyDraft },
    InternalAlert {
        dedupe_key: String,
        review_id: String,
        reason: String,
    },
    Held {
        dedupe_key: String,
        review_id: String,
        code: String,
        reason: String,
    },
    Skipped {
        dedupe_key: String,
        review_id: String,
        code: String,
        reason: String,
    },
    Recheck {
        dedupe_key: String,
        review_id: String,
        code: String,
        reason: String,
    },
    Deferred {
        dedupe_key: String,
        review_id: String,
        code: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyBatchResult {
    pub batch_id: String,
    pub items: Vec<ReviewReplyItemOutcome>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewSendPreflight {
    pub allow: bool,
    pub must_recheck: bool,
    pub code: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReviewSendObservation {
    PlatformAccepted { platform_reply_id: String },
    PlatformUnderReview { platform_reply_id: String },
    Displayed { platform_reply_id: String },
    AlreadyProcessed { platform_reply_id: String },
    ResultUnknown { reason: String },
    Failed { status: u32, reason: String },
    ManuallyReplied { platform_reply_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewSubmissionStatus {
    PlatformAccepted,
    PlatformUnderReview,
    Displayed,
    AlreadyProcessed,
    ResultUnknown,
    Failed,
    ManuallyReplied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPostSubmit {
    pub status: ReviewSubmissionStatus,
    pub must_recheck: bool,
    pub may_resubmit: bool,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReviewRecoveryDecision {
    NoPreparedSend { reason: String },
    PreflightRequired {
        action_key: String,
        grant_id: String,
        dedupe_key: String,
        reason: String,
    },
    RecheckOnly {
        action_key: String,
        grant_id: String,
        dedupe_key: String,
        reason: String,
    },
    DoNotSend {
        action_key: String,
        grant_id: String,
        dedupe_key: String,
        code: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyReviewIdentity {
    pub platform: String,
    pub merchant_subject: String,
    pub entity_id: String,
    pub review_id: String,
    pub revision: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LegacyReviewReplyState {
    Displayed,
    SubmissionUnknown,
    Blocked,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyReviewReplyEntry {
    pub key: String,
    pub review: LegacyReviewIdentity,
    pub final_text: String,
    pub state: LegacyReviewReplyState,
    pub reserved_at_ms: Option<u64>,
    pub evidence: BTreeMap<String, String>,
    pub updated_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum LegacyReviewReconcile {
    ApplyObservation {
        observation: Box<ReviewSendObservation>,
        code: String,
        reason: String,
    },
    RecheckOnly { code: String, reason: String },
    Ignore { code: String, reason: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewPreviewSource {
    BatchEvaluation,
    ExistingDraft,
    LegacyLedger,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewPreviewDisposition {
    Prepared,
    PreflightPassed,
    NeedsRecheck,
    Deferred,
    PlatformAccepted,
    PlatformUnderReview,
    Displayed,
    ManuallyReplied,
    Settled,
    Blocked,
    Skipped,
    Ignored,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewReplyPreviewItem {
    pub source: ReviewPreviewSource,
    pub disposition: ReviewPreviewDisposition,
    pub dedupe_key: String,
    pub review_id: String,
    pub code: String,
    pub reason: String,
    pub action_key: String,
    pub grant_id: String,
    pub draft_ref: Option<String>,
    pub observation: Option<ReviewSubmissionStatus>,
    pub evidence_ref: Option<String>,
    pub must_recheck: bool,
    pub resend_blocked: bool,
    pub final_display: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyPreviewResult {
    pub batch_id: String,
    pub items: Vec<ReviewReplyPreviewItem>,
}

fn norm(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

/// Primary idempotency key from V3.1 §23: platform + merchant + entity +
/// platform review number. Revision, batch id and business day are audit data
/// only and are intentionally not part of this key.
pub fn review_reply_dedupe_key(
    platform: &str,
    merchant_subject: &str,
    entity_id: &str,
    review_id: &str,
) -> String {
    [
        norm(platform),
        norm(merchant_subject),
        norm(entity_id),
        review_id.trim().to_string(),
    ]
    .join("|")
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (if month <= 2 { y + 1 } else { y }, month, day)
}

fn parse_business_day(raw: &str) -> Option<(i64, i64, i64)> {
    let mut parts = raw.trim().split('-');
    let year = parts.next()?.parse::<i64>().ok()?;
    let month = parts.next()?.parse::<i64>().ok()?;
    let day = parts.next()?.parse::<i64>().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    (civil_from_days(days) == (year, month, day)).then_some((year, month, day))
}

fn beijing_day_start_unix_ms(business_day: &str) -> Option<i64> {
    let (year, month, day) = parse_business_day(business_day)?;
    Some(days_from_civil(year, month, day) * 86_400_000 - BEIJING_OFFSET_MS)
}

/// Unix epoch ms for the Beijing 21:30 cutoff of a business day. Reviews must
/// have both platform creation and trusted acquisition times strictly before
/// this instant; exactly 21:30 belongs to the next business day.
pub fn daily_review_cutoff_unix_ms(business_day: &str) -> Option<u64> {
    let cutoff = beijing_day_start_unix_ms(business_day)?
        .checked_add(DAILY_REVIEW_CUTOFF_MS_OF_DAY as i64)?;
    u64::try_from(cutoff).ok()
}

/// Beijing calendar date (YYYY-MM-DD) for a unix ms — used by the isolated
/// H49 preview to anchor the fictional batch to a real business day.
pub fn beijing_business_day(unix_ms: u64) -> String {
    beijing_date_and_ms_of_day(unix_ms).0
}

fn beijing_date_and_ms_of_day(unix_ms: u64) -> (String, u64) {
    let shifted = unix_ms as i64 + BEIJING_OFFSET_MS;
    let days = shifted.div_euclid(86_400_000);
    let ms_of_day = shifted.rem_euclid(86_400_000) as u64;
    let (year, month, day) = civil_from_days(days);
    (format!("{year:04}-{month:02}-{day:02}"), ms_of_day)
}

/// Public time decision used both by the batch evaluator and by mainline
/// compatibility adapters. It intentionally treats missing platform creation
/// or trusted fetch time as recheck-only evidence.
pub fn review_time_decision(review: &ReviewItem, cutoff_unix_ms: u64) -> ReviewTimeDecision {
    let Some(created) = review.created_at.as_ref() else {
        return ReviewTimeDecision::Unknown {
            reason: "缺少评价产生时间，不能按本地抓取时间代替平台时间".into(),
        };
    };
    if !created.trusted() || !created.platform_sourced() {
        return ReviewTimeDecision::Unknown {
            reason: "评价产生时间来源不可信，先回查平台时间".into(),
        };
    }
    let Some(fetched) = review.fetched_at.as_ref() else {
        return ReviewTimeDecision::Unknown {
            reason: "缺少评价获取时间，不能证明 21:30 前已获取".into(),
        };
    };
    if !fetched.trusted() {
        return ReviewTimeDecision::Unknown {
            reason: "评价获取时间来源不可信，先回查采集时钟".into(),
        };
    }
    if fetched.unix_ms < created.unix_ms {
        return ReviewTimeDecision::Unknown {
            reason: "获取时间早于产生时间，平台时间证据不一致".into(),
        };
    }
    if created.unix_ms >= cutoff_unix_ms {
        return ReviewTimeDecision::DeferredToNextBatch {
            reason: "评价在恰好 21:30 或之后产生，进入次日批次".into(),
        };
    }
    if fetched.unix_ms >= cutoff_unix_ms {
        return ReviewTimeDecision::DeferredToNextBatch {
            reason: "评价在 21:30 后才获取，进入次日批次".into(),
        };
    }
    ReviewTimeDecision::CurrentBatch
}

fn batch_gate(job: &ReviewReplyBatchJob<'_>) -> Option<(String, String)> {
    let batch = job.batch;
    if batch.sequence_no != 1 {
        return Some((
            "not_single_batch".into(),
            "同一业务日只执行一个评价回复批次，追加批次不得重发".into(),
        ));
    }
    if batch.business_day.trim() != job.expected_business_day.trim() {
        return Some((
            "wrong_business_day".into(),
            "非当日批次，不得换日期补发".into(),
        ));
    }
    let scheduled = norm(&batch.scheduled_name);
    if scheduled != "21:30" && scheduled != DAILY_REVIEW_BATCH {
        return Some((
            "wrong_batch_kind".into(),
            "仅允许当日 21:30 评价回复批次".into(),
        ));
    }
    if batch.id.trim().is_empty() {
        return Some(("missing_batch_id".into(), "批次缺少稳定编号".into()));
    }
    let Some(_) = daily_review_cutoff_unix_ms(&batch.business_day) else {
        return Some((
            "invalid_business_day".into(),
            "业务日期不是可校验的 YYYY-MM-DD".into(),
        ));
    };
    let Some(clock) = job.trusted_clock.as_ref().filter(|clock| clock.trusted()) else {
        return Some((
            "trusted_time_unknown".into(),
            "缺少可信时钟，不能证明已到北京 21:30 批次窗口".into(),
        ));
    };
    let (clock_day, clock_ms_of_day) = beijing_date_and_ms_of_day(clock.unix_ms);
    if clock_day < batch.business_day {
        return Some((
            "batch_not_due".into(),
            "可信北京时间还未到当日 21:30 批次".into(),
        ));
    }
    if clock_day > batch.business_day {
        return Some((
            "missed_batch".into(),
            "错过整批不自动补发，等待下一次 21:30 集中处理".into(),
        ));
    }
    if clock_ms_of_day < DAILY_REVIEW_CUTOFF_MS_OF_DAY {
        return Some((
            "batch_not_due".into(),
            "可信北京时间还未到当日 21:30 批次".into(),
        ));
    }
    None
}

fn executor_gate(job: &ReviewReplyBatchJob<'_>) -> Option<(String, String)> {
    let e = job.executor;
    if !e.active {
        return Some((
            "executor_inactive".into(),
            "当班执行端未激活，不能发送".into(),
        ));
    }
    if e.executor_id.trim().is_empty()
        || e.expected_executor_id.trim().is_empty()
        || e.executor_id != e.expected_executor_id
        || e.generation == 0
        || e.generation != e.expected_generation
    {
        return Some((
            "executor_not_current".into(),
            "触发端不是当前唯一当班执行端，改走回查/交接".into(),
        ));
    }
    if !job.context.seat_id.is_empty() && job.context.seat_id != e.executor_id {
        return Some((
            "executor_context_mismatch".into(),
            "可信工单上下文与当班执行端不一致".into(),
        ));
    }
    None
}

fn review_state_gate(review: &ReviewItem) -> Option<ReviewReplyItemOutcome> {
    let dedupe_key = review_reply_dedupe_key(
        &review.platform,
        &review.merchant_subject,
        &review.entity_id,
        &review.review_id,
    );
    if review.merchant_replied || review.state == ReviewReplyState::ManuallyReplied {
        return Some(ReviewReplyItemOutcome::Skipped {
            dedupe_key,
            review_id: review.review_id.clone(),
            code: "manual_reply".into(),
            reason: "平台显示人工已回复，绝不重复发送".into(),
        });
    }
    if review.state == ReviewReplyState::AlreadyRepliedByWorkflow {
        return Some(ReviewReplyItemOutcome::Skipped {
            dedupe_key,
            review_id: review.review_id.clone(),
            code: "already_replied".into(),
            reason: "平台显示已有工作流回复，绝不重复发送".into(),
        });
    }
    if review.state == ReviewReplyState::Unknown {
        return Some(ReviewReplyItemOutcome::Recheck {
            dedupe_key,
            review_id: review.review_id.clone(),
            code: "latest_state_unknown".into(),
            reason: "评价最新状态未知，先回查，不发送".into(),
        });
    }
    if review.follow_up_present {
        return Some(ReviewReplyItemOutcome::Recheck {
            dedupe_key,
            review_id: review.review_id.clone(),
            code: "revision_changed".into(),
            reason: "存在追评或版本变化，先回查最新版本".into(),
        });
    }
    match review.sentiment {
        ReviewSentiment::Negative | ReviewSentiment::Mixed | ReviewSentiment::Unknown => {
            Some(ReviewReplyItemOutcome::InternalAlert {
                dedupe_key,
                review_id: review.review_id.clone(),
                reason: "负面、混合或无法确定的情绪只做内部告警，不自动对客回复".into(),
            })
        }
        ReviewSentiment::Positive | ReviewSentiment::Neutral => None,
    }
}

fn topic_score(template: &ReviewReplyTemplate, review: &ReviewItem) -> Option<usize> {
    if !template.enabled {
        return None;
    }
    if norm(&template.platform) != norm(&review.platform) {
        return None;
    }
    if norm(&template.entity_id) != "*" && norm(&template.entity_id) != norm(&review.entity_id) {
        return None;
    }
    if template.topics.is_empty() {
        return Some(0);
    }
    let wanted: Vec<String> = review.topics.iter().map(|t| norm(t)).collect();
    let score = template
        .topics
        .iter()
        .filter(|topic| wanted.contains(&norm(topic)))
        .count();
    (score > 0).then_some(score)
}

/// Best applicable template within one source tier. The store's own
/// templates outrank all-store (`*`) ones regardless of topic score; within
/// a scope the higher topic score wins; remaining ties resolve by template
/// id so the pick never depends on catalog order (evaluation and the send
/// preflight must land on the same template or the draft hash breaks).
fn best_template_in<'a>(
    candidates: impl Iterator<Item = &'a ReviewReplyTemplate>,
    review: &ReviewItem,
) -> Option<&'a ReviewReplyTemplate> {
    candidates
        .filter_map(|t| {
            let score = topic_score(t, review)?;
            let store_scoped = norm(&t.entity_id) != "*";
            Some(((store_scoped, score, std::cmp::Reverse(t.id.as_str())), t))
        })
        .max_by(|(a, _), (b, _)| a.cmp(b))
        .map(|(_, t)| t)
}

fn select_template<'a>(
    templates: &'a [ReviewReplyTemplate],
    review: &ReviewItem,
) -> Option<&'a ReviewReplyTemplate> {
    best_template_in(
        templates
            .iter()
            .filter(|t| t.source == ReviewTemplateSource::PlatformTemplate),
        review,
    )
    .or_else(|| {
        best_template_in(
            templates.iter().filter(|t| {
                t.source == ReviewTemplateSource::ApprovedFallback
                    && !t.approved_decision_id.trim().is_empty()
            }),
            review,
        )
    })
}

fn render_template(
    template: &ReviewReplyTemplate,
    review: &ReviewItem,
) -> Result<String, String> {
    let mut variables = template.default_variables.clone();
    variables.extend(review.variables.clone());
    for key in &template.required_variables {
        if variables.get(key).map_or(true, |v| v.trim().is_empty()) {
            return Err(format!("模板变量缺失：{key}"));
        }
    }
    let mut body = template.body.clone();
    for (key, value) in &variables {
        body = body.replace(&format!("{{{{{key}}}}}"), value.trim());
    }
    if body.contains("{{") || body.contains("}}") {
        return Err("模板存在未解析变量".into());
    }
    if body.trim().is_empty() {
        return Err("模板渲染结果为空".into());
    }
    Ok(body.trim().to_string())
}

fn stable_hash(parts: &[String]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    format!("{:x}", hasher.finalize())
}

pub fn review_reply_template_fingerprint(template: &ReviewReplyTemplate) -> String {
    let mut topics: Vec<String> = template.topics.iter().map(|topic| norm(topic)).collect();
    topics.sort();
    let mut required: Vec<String> = template
        .required_variables
        .iter()
        .map(|key| norm(key))
        .collect();
    required.sort();
    let defaults = template
        .default_variables
        .iter()
        .map(|(key, value)| format!("{}={}", norm(key), value.trim()))
        .collect::<Vec<_>>();
    stable_hash(&[
        norm(&template.id),
        match template.source {
            ReviewTemplateSource::PlatformTemplate => "platform".to_string(),
            ReviewTemplateSource::ApprovedFallback => "fallback".to_string(),
        },
        norm(&template.platform),
        norm(&template.entity_id),
        topics.join("|"),
        template.body.clone(),
        required.join("|"),
        defaults.join("|"),
        template.enabled.to_string(),
        norm(&template.approved_decision_id),
        norm(&template.rule_version),
    ])
}

pub fn review_reply_body_fingerprint(body: &str) -> String {
    stable_hash(&[body.to_string()])
}

pub fn approval_grant_scope_fingerprint(grant: &ApprovalGrant) -> String {
    let mut tools: Vec<String> = grant.tools.iter().map(|item| norm(item)).collect();
    tools.sort();
    let mut resources: Vec<String> = grant.resources.iter().map(|item| norm(item)).collect();
    resources.sort();
    let mut actions: Vec<String> = grant.actions.iter().map(|item| norm(item)).collect();
    actions.sort();
    stable_hash(&[
        norm(&grant.id),
        norm(&grant.decision_id),
        norm(&grant.rule_version),
        norm(&grant.work_order_id),
        norm(&grant.subtask_id),
        norm(grant.group_id.as_deref().unwrap_or_default()),
        norm(&grant.seat_id),
        serde_json::to_string(&grant.account).unwrap_or_default(),
        norm(&grant.account_alias),
        norm(&grant.store_id),
        norm(&grant.platform),
        tools.join("|"),
        resources.join("|"),
        actions.join("|"),
        grant.publish_allowed.to_string(),
        grant.external_send_allowed.to_string(),
        grant.valid_from_ms.to_string(),
        grant.expires_at_ms.to_string(),
        grant.max_actions.to_string(),
    ])
}

fn contains_compensation_promise(body: &str) -> bool {
    let low = body.to_ascii_lowercase();
    [
        "赔偿",
        "赔付",
        "退款",
        "退钱",
        "免单",
        "补偿",
        "优惠券",
        "代金券",
        "compensation",
        "refund",
        "free order",
    ]
    .iter()
    .any(|term| low.contains(term) || body.contains(term))
}

fn option(label: &str, decision: &str) -> DirectApprovalOption {
    DirectApprovalOption {
        label: label.into(),
        decision: decision.into(),
        destructive: false,
    }
}

fn review_approval_request(review: &ReviewItem, dedupe_key: &str) -> DirectApprovalRequest {
    DirectApprovalRequest {
        provider: REVIEW_REPLY_PROVIDER.into(),
        approval_id: format!("h49:{dedupe_key}"),
        conversation_id: None,
        dispatch_id: None,
        display_hint: Some("离线评价回复 | review_reply | send_review_reply".into()),
        message_revision: Some(review.revision as i64),
        allow_always_scope: None,
        input_mode: None,
        input_placeholder: None,
        summary: "回复门店公开评价".into(),
        options: vec![option("仅本次允许", "allow_once"), option("拒绝", "deny")],
        approval_type: Some("review_reply".into()),
        tool_name: Some(REVIEW_REPLY_TOOL.into()),
        action_type: Some(REVIEW_REPLY_ACTION.into()),
        resource_hint: Some(format!("review:{}:{}", norm(&review.platform), norm(&review.entity_id))),
        destination: Some(review.merchant_subject.clone()),
        connector_slug: Some(REVIEW_REPLY_TOOL.into()),
        store_id: Some(review.entity_id.clone()),
        platform: Some(review.platform.clone()),
        request_dedupe_id: Some(dedupe_key.into()),
    }
}

fn duplicate_outcome(
    actions: &[ApprovalActionRecord],
    action_key: &str,
    review: &ReviewItem,
    dedupe_key: String,
) -> ReviewReplyItemOutcome {
    let live_index = crate::approval_policy::live_action_index(actions, action_key);
    let status = live_index.map(|i| actions[i].status);
    match status {
        Some(ApprovalActionStatus::DecisionSent) | Some(ApprovalActionStatus::AlreadyProcessed) => {
            ReviewReplyItemOutcome::Skipped {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "already_submitted".into(),
                reason: "主幂等键已有提交结果，不重复发送".into(),
            }
        }
        Some(ApprovalActionStatus::ResultUnknown) => {
            let index = live_index.expect("result_unknown implies a live row");
            let budget = unknown_write_recheck_budget(&actions[index]);
            if !budget.automatic_recheck_allowed {
                return ReviewReplyItemOutcome::Recheck {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "recheck_budget_exhausted".into(),
                    reason: format!(
                        "主幂等键已有未确认动作；已自动只读补查 {} 次仍无回执，保持待核并禁止二次提交",
                        budget.used
                    ),
                };
            }
            ReviewReplyItemOutcome::Recheck {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "existing_unresolved_action".into(),
                reason: "主幂等键已有未确认动作，先回查平台结果".into(),
            }
        }
        _ => ReviewReplyItemOutcome::Recheck {
            dedupe_key,
            review_id: review.review_id.clone(),
            code: "existing_unresolved_action".into(),
            reason: "主幂等键已有未确认动作，先回查平台结果".into(),
        },
    }
}

/// Evaluate one daily batch and reserve an approval action for each eligible
/// item. The returned draft is the only object the original sender may submit;
/// held, skipped, alert and recheck outcomes must not reach a reply UI action.
pub fn evaluate_review_reply_batch(
    grants: &mut [ApprovalGrant],
    actions: &mut Vec<ApprovalActionRecord>,
    events: &mut Vec<ApprovalEvent>,
    job: &ReviewReplyBatchJob<'_>,
) -> ReviewReplyBatchResult {
    let mut result = ReviewReplyBatchResult {
        batch_id: job.batch.id.clone(),
        items: Vec::new(),
    };
    let batch_gate = batch_gate(job);
    let executor_gate = executor_gate(job);
    let cutoff = daily_review_cutoff_unix_ms(&job.batch.business_day).unwrap_or(0);
    for review in job.reviews {
        let dedupe_key = review_reply_dedupe_key(
            &review.platform,
            &review.merchant_subject,
            &review.entity_id,
            &review.review_id,
        );
        if let Some((code, reason)) = batch_gate.clone().or_else(|| executor_gate.clone()) {
            result.items.push(ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: code.into(),
                reason: reason.into(),
            });
            continue;
        }
        if review.review_id.trim().is_empty() {
            result.items.push(ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "missing_id".into(),
                reason: "缺评价 ID，停止拟稿".into(),
            });
            continue;
        }
        if let Some(outcome) = review_state_gate(review) {
            result.items.push(outcome);
            continue;
        }
        match review_time_decision(review, cutoff) {
            ReviewTimeDecision::CurrentBatch => {}
            ReviewTimeDecision::DeferredToNextBatch { reason } => {
                result.items.push(ReviewReplyItemOutcome::Deferred {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "next_business_day".into(),
                    reason,
                });
                continue;
            }
            ReviewTimeDecision::Unknown { reason } => {
                result.items.push(ReviewReplyItemOutcome::Recheck {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "review_time_unknown".into(),
                    reason,
                });
                continue;
            }
        }
        if let Some(error) = job.template_load_error {
            result.items.push(ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "template_catalog_unavailable".into(),
                reason: format!("离线模板不可用，停止本项发送：{error}"),
            });
            continue;
        }
        let submit_state = match review.state {
            ReviewReplyState::Unknown => "unknown",
            ReviewReplyState::AlreadyRepliedByWorkflow | ReviewReplyState::ManuallyReplied => "submitted",
            _ => "none",
        };
        match draft_review_with_platform_template(
            Some(review.review_id.as_str()),
            &review.platform,
            job.templates,
            submit_state,
        ) {
            ReviewDraftBranch::MissingId { reason } => {
                result.items.push(ReviewReplyItemOutcome::Held {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "missing_id".into(),
                    reason,
                });
                continue;
            }
            ReviewDraftBranch::UnknownSubmit { reason } => {
                result.items.push(ReviewReplyItemOutcome::Recheck {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "unknown_submit".into(),
                    reason,
                });
                continue;
            }
            ReviewDraftBranch::EmptyTemplate { reason } => {
                result.items.push(ReviewReplyItemOutcome::Held {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "template_missing".into(),
                    reason,
                });
                continue;
            }
            ReviewDraftBranch::AlreadySubmitted { reason } => {
                result.items.push(ReviewReplyItemOutcome::Skipped {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "already_submitted".into(),
                    reason,
                });
                continue;
            }
            ReviewDraftBranch::Draft { .. } => {}
        }
        let Some(template) = select_template(job.templates, review) else {
            result.items.push(ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "template_missing".into(),
                reason: "没有命中平台原模板或本店已核准兜底话术".into(),
            });
            continue;
        };
        let body = match render_template(template, review) {
            Ok(body) => body,
            Err(reason) => {
                result.items.push(ReviewReplyItemOutcome::Held {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: "template_render_failed".into(),
                    reason,
                });
                continue;
            }
        };
        if contains_compensation_promise(&body) {
            result.items.push(ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id: review.review_id.clone(),
                code: "compensation_promise".into(),
                reason: "回复内容含赔偿、退款或优惠承诺，不能自动对客发送".into(),
            });
            continue;
        }
        let template_hash = review_reply_template_fingerprint(template);
        let body_hash = review_reply_body_fingerprint(&body);
        let request = review_approval_request(review, &dedupe_key);
        match reserve_scoped_approval(
            grants,
            actions,
            events,
            job.context,
            &request,
            job.now_ms,
            job.device_id,
        ) {
            ApprovalReserveOutcome::AutoAllowOnce {
                action_key,
                grant_id,
                ..
            } => {
                let grant = grants.iter().find(|g| g.id == grant_id);
                result.items.push(ReviewReplyItemOutcome::Eligible {
                    draft: ReviewReplyDraft {
                        dedupe_key,
                        batch_id: job.batch.id.clone(),
                        review_id: review.review_id.clone(),
                        revision: review.revision,
                        platform: review.platform.clone(),
                        merchant_subject: review.merchant_subject.clone(),
                        entity_id: review.entity_id.clone(),
                        body,
                        template_id: template.id.clone(),
                        template_source: template.source.clone(),
                        template_rule_version: template.rule_version.clone(),
                        approved_decision_id: template.approved_decision_id.clone(),
                        action_key,
                        grant_id: grant_id.clone(),
                        decision_id: grant.map(|g| g.decision_id.clone()).unwrap_or_default(),
                        rule_version: grant.map(|g| g.rule_version.clone()).unwrap_or_default(),
                        executor_id: job.executor.executor_id.clone(),
                        executor_generation: job.executor.generation,
                        created_at_ms: review
                            .created_at
                            .as_ref()
                            .map(|instant| instant.unix_ms)
                            .unwrap_or_default(),
                        fetched_at_ms: review
                            .fetched_at
                            .as_ref()
                            .map(|instant| instant.unix_ms)
                            .unwrap_or_default(),
                        cutoff_at_ms: cutoff,
                        template_hash,
                        body_hash,
                        grant_tools: grant.map(|g| g.tools.clone()).unwrap_or_default(),
                        grant_resources: grant.map(|g| g.resources.clone()).unwrap_or_default(),
                        grant_actions: grant.map(|g| g.actions.clone()).unwrap_or_default(),
                        grant_external_send_allowed: grant
                            .map(|g| g.external_send_allowed)
                            .unwrap_or_default(),
                        grant_valid_from_ms: grant.map(|g| g.valid_from_ms).unwrap_or_default(),
                        grant_expires_at_ms: grant.map(|g| g.expires_at_ms).unwrap_or_default(),
                        grant_max_actions: grant.map(|g| g.max_actions).unwrap_or_default(),
                        grant_used_actions_at_reserve: grant
                            .map(|g| g.used_actions)
                            .unwrap_or_default(),
                        grant_scope_hash: grant
                            .map(approval_grant_scope_fingerprint)
                            .unwrap_or_default(),
                        reserved_at_ms: job.now_ms,
                    },
                });
            }
            ApprovalReserveOutcome::DuplicateHeld { action_key, .. } => {
                result.items.push(duplicate_outcome(actions, &action_key, review, dedupe_key));
            }
            ApprovalReserveOutcome::NotApproved(verdict) => {
                let (code, reason) = match verdict {
                    crate::approval_policy::ApprovalVerdict::NeedsSupplement { reason, .. } => {
                        ("authorization_missing", reason)
                    }
                    crate::approval_policy::ApprovalVerdict::NeedsHuman { reason, .. } => {
                        ("manual_required", reason)
                    }
                    crate::approval_policy::ApprovalVerdict::DuplicateHeld { reason, .. } => {
                        ("existing_action", reason)
                    }
                    crate::approval_policy::ApprovalVerdict::AutoAllowOnce { .. } => {
                        unreachable!()
                    }
                };
                result.items.push(ReviewReplyItemOutcome::Held {
                    dedupe_key,
                    review_id: review.review_id.clone(),
                    code: code.into(),
                    reason,
                });
            }
        }
    }
    result
}

/// Required immediately before the original sender submits a prepared draft.
/// It re-checks the latest review state/revision, the Reserved action and the
/// grant's revocation/time-window state.
pub fn preflight_review_reply_send(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    draft: &ReviewReplyDraft,
    check: ReviewSendCheck<'_>,
) -> ReviewSendPreflight {
    let latest = check.latest_review;
    let executor = check.executor;
    if !executor.active
        || executor.executor_id != draft.executor_id
        || executor.executor_id != executor.expected_executor_id
        || executor.generation != draft.executor_generation
        || executor.generation != executor.expected_generation
    {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "executor_changed".into(),
            reason: "发送前当班执行端已变化，先回查/交接".into(),
        };
    }
    let key = review_reply_dedupe_key(
        &latest.platform,
        &latest.merchant_subject,
        &latest.entity_id,
        &latest.review_id,
    );
    if key != draft.dedupe_key || latest.revision != draft.revision {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "latest_revision_changed".into(),
            reason: "发送前评价版本已变化，先回查".into(),
        };
    }
    if latest.merchant_replied || latest.state == ReviewReplyState::ManuallyReplied {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "manual_reply".into(),
            reason: "发送前发现人工已回复，取消本次发送".into(),
        };
    }
    if latest.state == ReviewReplyState::Unknown || latest.follow_up_present {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "latest_state_unknown".into(),
            reason: "发送前评价状态未知或有追评，先回查".into(),
        };
    }
    if matches!(
        latest.sentiment,
        ReviewSentiment::Negative | ReviewSentiment::Mixed | ReviewSentiment::Unknown
    ) {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "internal_alert".into(),
            reason: "发送前识别为负面、混合或不明情绪，改内部告警".into(),
        };
    }
    if draft.cutoff_at_ms == 0 {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "cutoff_unknown".into(),
            reason: "草稿缺少可信 21:30 截止时间，先回查".into(),
        };
    }
    match review_time_decision(latest, draft.cutoff_at_ms) {
        ReviewTimeDecision::CurrentBatch => {}
        ReviewTimeDecision::DeferredToNextBatch { reason } => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: false,
                code: "next_business_day".into(),
                reason,
            };
        }
        ReviewTimeDecision::Unknown { reason } => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: true,
                code: "review_time_unknown".into(),
                reason,
            };
        }
    }
    let Some(action) = crate::approval_policy::live_action_index(actions, &draft.action_key)
        .map(|i| &actions[i])
    else {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "reservation_missing".into(),
            reason: "找不到发送前预留动作，先回查".into(),
        };
    };
    if action.grant_id != draft.grant_id
        || action.request_dedupe_id != draft.dedupe_key
        || action.approval_id != format!("h49:{}", draft.dedupe_key)
        || action.tool != REVIEW_REPLY_TOOL
        || action.action != crate::approval_policy::ACTION_EXTERNAL_WRITE
        || action.resource != format!("review:{}:{}", norm(&draft.platform), norm(&draft.entity_id))
        || action.seat_id != draft.executor_id
        || action.store_id != draft.entity_id
        || action.platform != draft.platform
    {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "reservation_mismatch".into(),
            reason: "发送前预留动作与草稿不一致，先回查".into(),
        };
    }
    match action.status {
        ApprovalActionStatus::Reserved => {}
        ApprovalActionStatus::ResultUnknown => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: true,
                code: "result_unknown".into(),
                reason: "已有发送结果未确认，只能回查，不能重发".into(),
            };
        }
        ApprovalActionStatus::Failed => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: false,
                code: "platform_failed".into(),
                reason: "平台已返回明确失败，不重发".into(),
            };
        }
        ApprovalActionStatus::DecisionSent | ApprovalActionStatus::AlreadyProcessed => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: false,
                code: "already_submitted".into(),
                reason: "同一主幂等键已提交，取消重复发送".into(),
            };
        }
        ApprovalActionStatus::Blocked | ApprovalActionStatus::Cancelled => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: false,
                code: "reservation_closed".into(),
                reason: "发送前预留动作已关闭".into(),
            };
        }
    }
    // Only a live Reserved action can reach here, so this is the point where
    // a send would otherwise be authorized. The draft belongs to one business
    // day's 21:30 batch window: the cutoff is 21:30 of that day, so its
    // Beijing date *is* the batch business day. Once the Beijing calendar day
    // rolls over, the batch is over — a stale draft must never catch-up-send
    // at an arbitrary later hour; the next batch re-evaluates the review
    // fresh. The caller's correct response is to close the stale reservation
    // so the key returns to the pool; nothing needs verifying on the platform
    // for this judgment (unlike ResultUnknown, which keeps its recheck-only
    // outcome above regardless of the calendar).
    let (now_beijing_day, _) = beijing_date_and_ms_of_day(check.now_ms);
    let (batch_beijing_day, _) = beijing_date_and_ms_of_day(draft.cutoff_at_ms);
    if now_beijing_day != batch_beijing_day {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "batch_window_closed".into(),
            reason: "草稿属于已过期的 21:30 批次窗口，不得跨日补发，交下一批次重新评估".into(),
        };
    }
    let Some(grant) = grants.iter().find(|g| g.id == draft.grant_id) else {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "grant_missing".into(),
            reason: "发送前授权记录不存在".into(),
        };
    };
    if grant.status != ApprovalGrantStatus::Active
        || check.now_ms < grant.valid_from_ms
        || check.now_ms >= grant.expires_at_ms
        || !grant.external_send_allowed
        || (!grant.seat_id.is_empty() && grant.seat_id != draft.executor_id)
        || (!grant.store_id.is_empty() && grant.store_id != draft.entity_id)
        || (!grant.platform.is_empty() && grant.platform != draft.platform)
    {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "authorization_revoked".into(),
            reason: "发送前授权已撤销、过期或不再允许对外发送".into(),
        };
    }
    if grant.decision_id != draft.decision_id
        || grant.rule_version != draft.rule_version
        || grant.tools != draft.grant_tools
        || grant.resources != draft.grant_resources
        || grant.actions != draft.grant_actions
        || grant.external_send_allowed != draft.grant_external_send_allowed
        || grant.valid_from_ms != draft.grant_valid_from_ms
        || grant.expires_at_ms != draft.grant_expires_at_ms
        || grant.max_actions != draft.grant_max_actions
        || approval_grant_scope_fingerprint(grant) != draft.grant_scope_hash
    {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "grant_scope_changed".into(),
            reason: "同一授权编号在预留后发生范围变化，不沿用旧草稿".into(),
        };
    }
    if grant.used_actions < draft.grant_used_actions_at_reserve {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "grant_usage_regressed".into(),
            reason: "恢复后的授权使用次数早于预留快照，先回查台账".into(),
        };
    }
    if grant.used_actions > grant.max_actions {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "authorization_exhausted".into(),
            reason: "发送前授权次数已耗尽".into(),
        };
    }
    if review_reply_body_fingerprint(&draft.body) != draft.body_hash {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "draft_body_changed".into(),
            reason: "恢复后的草稿正文与指纹不一致，先回查".into(),
        };
    }
    if let Some(error) = check.template_load_error {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "template_catalog_unavailable".into(),
            reason: format!("发送前离线模板不可用，取消发送：{error}"),
        };
    }
    let Some(template) = select_template(check.templates, latest) else {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: false,
            code: "template_missing".into(),
            reason: "发送前模板目录不再命中原模板或已核准兜底".into(),
        };
    };
    if review_reply_template_fingerprint(template) != draft.template_hash {
        return ReviewSendPreflight {
            allow: false,
            must_recheck: true,
            code: "template_changed".into(),
            reason: "发送前模板内容、来源或核准版本已变化，先回查".into(),
        };
    }
    match render_template(template, latest) {
        Ok(rendered) if rendered == draft.body => {}
        Ok(_) => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: true,
                code: "template_variables_changed".into(),
                reason: "发送前模板变量已变化，旧正文不可放行".into(),
            };
        }
        Err(reason) => {
            return ReviewSendPreflight {
                allow: false,
                must_recheck: false,
                code: "template_render_failed".into(),
                reason,
            };
        }
    }
    ReviewSendPreflight {
        allow: true,
        must_recheck: false,
        code: "allowed".into(),
        reason: "最新版本、人工回复状态、模板、预留动作与授权快照均有效".into(),
    }
}

pub fn recover_review_reply_action(
    actions: &[ApprovalActionRecord],
    dedupe_key: &str,
) -> ReviewRecoveryDecision {
    let Some(action) = actions
        .iter()
        .filter(|action| {
            action.tool == REVIEW_REPLY_TOOL && action.request_dedupe_id == dedupe_key
        })
        .max_by_key(|action| action.last_seen_ms)
    else {
        return ReviewRecoveryDecision::NoPreparedSend {
            reason: "持久化台账中没有该主幂等键的已预留动作".into(),
        };
    };
    let action_key = action.action_key.clone();
    let grant_id = action.grant_id.clone();
    let dedupe_key = dedupe_key.to_string();
    match action.status {
        ApprovalActionStatus::Reserved => ReviewRecoveryDecision::PreflightRequired {
            action_key,
            grant_id,
            dedupe_key,
            reason: "重启后只能恢复为发前复核，不能直接发送".into(),
        },
        ApprovalActionStatus::ResultUnknown => ReviewRecoveryDecision::RecheckOnly {
            action_key,
            grant_id,
            dedupe_key,
            reason: "已有跨端提交但平台结果未知，恢复后只回查".into(),
        },
        ApprovalActionStatus::Failed => ReviewRecoveryDecision::DoNotSend {
            action_key,
            grant_id,
            dedupe_key,
            code: "platform_failed".into(),
            reason: "平台已返回明确失败，恢复后不重发".into(),
        },
        ApprovalActionStatus::DecisionSent | ApprovalActionStatus::AlreadyProcessed => {
            ReviewRecoveryDecision::DoNotSend {
                action_key,
                grant_id,
                dedupe_key,
                code: "already_submitted".into(),
                reason: "已有终态回执，恢复后绝不重发".into(),
            }
        }
        ApprovalActionStatus::Blocked | ApprovalActionStatus::Cancelled => {
            ReviewRecoveryDecision::DoNotSend {
                action_key,
                grant_id,
                dedupe_key,
                code: "reservation_closed".into(),
                reason: "预留动作已关闭，恢复后不发送".into(),
            }
        }
    }
}

fn legacy_evidence_value<'a>(entry: &'a LegacyReviewReplyEntry, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| entry.evidence.get(*key).map(|value| value.trim()))
        .filter(|value| !value.is_empty())
}

fn legacy_platform_reply_ref(entry: &LegacyReviewReplyEntry) -> String {
    legacy_evidence_value(
        entry,
        &[
            "platform_reply_id",
            "platformReplyId",
            "reply_id",
            "replyId",
            "url",
            "evidence_url",
        ],
    )
    .map(str::to_string)
    .unwrap_or_else(|| format!("legacy:{}", entry.key.trim()))
}

pub fn reconcile_legacy_review_reply(
    entry: &LegacyReviewReplyEntry,
    draft: &ReviewReplyDraft,
) -> LegacyReviewReconcile {
    match writeoff_review_business_object(
        ReviewWriteoffKind::UnresolvedReview,
        Some(entry.review.review_id.as_str()),
        if entry.review.review_id.trim().is_empty() {
            "none"
        } else {
            "submitted"
        },
    ) {
        ReviewWriteoffBranch::MissingId { reason } => {
            return LegacyReviewReconcile::RecheckOnly {
                code: "missing_id".into(),
                reason,
            };
        }
        ReviewWriteoffBranch::UnknownSubmit { reason } => {
            return LegacyReviewReconcile::RecheckOnly {
                code: "unknown_submit".into(),
                reason,
            };
        }
        ReviewWriteoffBranch::Writeoff { .. } => {}
    }
    if entry.key.trim().is_empty()
        || entry.review.platform.trim().is_empty()
        || entry.review.merchant_subject.trim().is_empty()
        || entry.review.entity_id.trim().is_empty()
        || entry.review.review_id.trim().is_empty()
        || entry.final_text.trim().is_empty()
    {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_history_incomplete".into(),
            reason: "旧台账缺少评价身份、键或最终文本，不能核销当前动作".into(),
        };
    }
    let Some(updated_at_ms) = entry.updated_at_ms.filter(|value| *value > 0) else {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_history_incomplete".into(),
            reason: "旧台账缺少可信更新时间，不能核销当前动作".into(),
        };
    };
    if entry
        .reserved_at_ms
        .is_some_and(|reserved_at_ms| reserved_at_ms > updated_at_ms)
    {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_history_inconsistent".into(),
            reason: "旧台账预留时间晚于更新时间，历史顺序不一致".into(),
        };
    }
    let entry_key = review_reply_dedupe_key(
        &entry.review.platform,
        &entry.review.merchant_subject,
        &entry.review.entity_id,
        &entry.review.review_id,
    );
    if entry_key != draft.dedupe_key {
        return LegacyReviewReconcile::Ignore {
            code: "foreign_review".into(),
            reason: "旧台账条目属于其他门店、主体或评价，与本审批动作无关".into(),
        };
    }
    let Some(revision) = entry.review.revision else {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_history_incomplete".into(),
            reason: "旧台账缺少评价修订号，不能证明对应本次发送".into(),
        };
    };
    if revision != draft.revision {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_revision_changed".into(),
            reason: "旧台账修订号与当前草稿不同，先回查最新版本".into(),
        };
    }
    if entry.final_text.trim() != draft.body.trim() {
        return LegacyReviewReconcile::RecheckOnly {
            code: "legacy_final_text_changed".into(),
            reason: "旧台账最终文本与当前草稿不同，不能核销本次发送".into(),
        };
    }
    match entry.state {
        LegacyReviewReplyState::Displayed => {
            let platform_reply_id = legacy_platform_reply_ref(entry);
            let (observation, code, reason) = if updated_at_ms < draft.reserved_at_ms {
                (
                    ReviewSendObservation::AlreadyProcessed { platform_reply_id },
                    "legacy_already_processed",
                    "旧程序在本审批预留前已显示同一回复，核销为已处理".to_string(),
                )
            } else {
                (
                    ReviewSendObservation::Displayed { platform_reply_id },
                    "legacy_displayed",
                    "旧程序已显示同一回复，核销为平台展示成功".to_string(),
                )
            };
            LegacyReviewReconcile::ApplyObservation {
                observation: Box::new(observation),
                code: code.into(),
                reason,
            }
        }
        LegacyReviewReplyState::SubmissionUnknown | LegacyReviewReplyState::Unknown => {
            LegacyReviewReconcile::ApplyObservation {
                observation: Box::new(ReviewSendObservation::ResultUnknown {
                    reason: "旧台账提交结果未知，恢复后只回查".into(),
                }),
                code: "legacy_unknown".into(),
                reason: "旧台账状态未知，映射为 ResultUnknown，绝不重发".into(),
            }
        }
        LegacyReviewReplyState::Blocked => LegacyReviewReconcile::ApplyObservation {
            observation: Box::new(ReviewSendObservation::Failed {
                status: 0,
                reason: legacy_evidence_value(entry, &["reason", "error", "block_reason"])
                    .map(str::to_string)
                    .unwrap_or_else(|| "旧程序已拦截，未形成可重发许可".into()),
            }),
            code: "legacy_blocked".into(),
            reason: "旧台账为 blocked，核销为失败终态，不自动重发".into(),
        },
    }
}

fn preview_flags(disposition: ReviewPreviewDisposition) -> (bool, bool, bool) {
    match disposition {
        ReviewPreviewDisposition::Prepared | ReviewPreviewDisposition::PreflightPassed => {
            (false, false, false)
        }
        ReviewPreviewDisposition::NeedsRecheck
        | ReviewPreviewDisposition::PlatformAccepted
        | ReviewPreviewDisposition::PlatformUnderReview => (true, true, false),
        ReviewPreviewDisposition::Deferred => (false, true, false),
        ReviewPreviewDisposition::Displayed => (false, true, true),
        ReviewPreviewDisposition::ManuallyReplied
        | ReviewPreviewDisposition::Settled
        | ReviewPreviewDisposition::Blocked
        | ReviewPreviewDisposition::Skipped => (false, true, false),
        ReviewPreviewDisposition::Ignored => (false, false, false),
    }
}

fn preview_draft_ref(draft: &ReviewReplyDraft) -> String {
    format!(
        "draft:{}",
        &stable_hash(&[
            draft.action_key.clone(),
            draft.dedupe_key.clone(),
            draft.revision.to_string(),
            draft.template_hash.clone(),
            draft.body_hash.clone(),
            draft.grant_scope_hash.clone(),
        ])[..16]
    )
}

fn preview_item(
    source: ReviewPreviewSource,
    disposition: ReviewPreviewDisposition,
    dedupe_key: String,
    review_id: String,
    code: String,
    reason: String,
    draft: Option<&ReviewReplyDraft>,
    observation: Option<ReviewSubmissionStatus>,
    evidence_ref: Option<String>,
) -> ReviewReplyPreviewItem {
    let (must_recheck, resend_blocked, final_display) = preview_flags(disposition);
    ReviewReplyPreviewItem {
        source,
        disposition,
        dedupe_key,
        review_id,
        code,
        reason,
        action_key: draft.map(|draft| draft.action_key.clone()).unwrap_or_default(),
        grant_id: draft.map(|draft| draft.grant_id.clone()).unwrap_or_default(),
        draft_ref: draft.map(preview_draft_ref),
        observation,
        evidence_ref,
        must_recheck,
        resend_blocked,
        final_display,
    }
}

fn preview_disposition_for_preflight(
    preflight: &ReviewSendPreflight,
) -> ReviewPreviewDisposition {
    if preflight.allow {
        return ReviewPreviewDisposition::PreflightPassed;
    }
    match preflight.code.as_str() {
        "next_business_day" => ReviewPreviewDisposition::Deferred,
        "manual_reply" => ReviewPreviewDisposition::ManuallyReplied,
        "already_submitted" => ReviewPreviewDisposition::Settled,
        _ if preflight.must_recheck => ReviewPreviewDisposition::NeedsRecheck,
        _ => ReviewPreviewDisposition::Blocked,
    }
}

fn preview_disposition_for_batch_hold(code: &str) -> ReviewPreviewDisposition {
    match code {
        "batch_not_due" | "missed_batch" => ReviewPreviewDisposition::Deferred,
        "trusted_time_unknown" | "executor_not_current" | "executor_context_mismatch"
        | "existing_action" => ReviewPreviewDisposition::NeedsRecheck,
        _ => ReviewPreviewDisposition::Blocked,
    }
}

fn observation_status(observation: &ReviewSendObservation) -> ReviewSubmissionStatus {
    match observation {
        ReviewSendObservation::PlatformAccepted { .. } => {
            ReviewSubmissionStatus::PlatformAccepted
        }
        ReviewSendObservation::PlatformUnderReview { .. } => {
            ReviewSubmissionStatus::PlatformUnderReview
        }
        ReviewSendObservation::Displayed { .. } => ReviewSubmissionStatus::Displayed,
        ReviewSendObservation::AlreadyProcessed { .. } => {
            ReviewSubmissionStatus::AlreadyProcessed
        }
        ReviewSendObservation::ResultUnknown { .. } => ReviewSubmissionStatus::ResultUnknown,
        ReviewSendObservation::Failed { .. } => ReviewSubmissionStatus::Failed,
        ReviewSendObservation::ManuallyReplied { .. } => {
            ReviewSubmissionStatus::ManuallyReplied
        }
    }
}

fn preview_disposition_for_status(status: &ReviewSubmissionStatus) -> ReviewPreviewDisposition {
    match status {
        ReviewSubmissionStatus::PlatformAccepted => ReviewPreviewDisposition::PlatformAccepted,
        ReviewSubmissionStatus::PlatformUnderReview => {
            ReviewPreviewDisposition::PlatformUnderReview
        }
        ReviewSubmissionStatus::Displayed => ReviewPreviewDisposition::Displayed,
        ReviewSubmissionStatus::AlreadyProcessed => ReviewPreviewDisposition::Settled,
        ReviewSubmissionStatus::ResultUnknown => ReviewPreviewDisposition::NeedsRecheck,
        ReviewSubmissionStatus::Failed => ReviewPreviewDisposition::Blocked,
        ReviewSubmissionStatus::ManuallyReplied => ReviewPreviewDisposition::ManuallyReplied,
    }
}

fn status_rank(status: &ReviewSubmissionStatus) -> u8 {
    match status {
        ReviewSubmissionStatus::Displayed => 70,
        ReviewSubmissionStatus::AlreadyProcessed => 60,
        ReviewSubmissionStatus::ManuallyReplied => 55,
        ReviewSubmissionStatus::Failed => 50,
        ReviewSubmissionStatus::PlatformUnderReview => 40,
        ReviewSubmissionStatus::PlatformAccepted => 30,
        ReviewSubmissionStatus::ResultUnknown => 10,
    }
}

fn action_submission_status(action: &ApprovalActionRecord) -> Option<ReviewSubmissionStatus> {
    match action.status {
        ApprovalActionStatus::DecisionSent => {
            if action.protocol_status == 202 || action.result_note.contains("审核中") {
                Some(ReviewSubmissionStatus::PlatformUnderReview)
            } else if action.result_note.contains("展示") {
                Some(ReviewSubmissionStatus::Displayed)
            } else {
                Some(ReviewSubmissionStatus::PlatformAccepted)
            }
        }
        ApprovalActionStatus::AlreadyProcessed => {
            if action.result_note.contains("人工已回复") {
                Some(ReviewSubmissionStatus::ManuallyReplied)
            } else {
                Some(ReviewSubmissionStatus::AlreadyProcessed)
            }
        }
        ApprovalActionStatus::ResultUnknown => Some(ReviewSubmissionStatus::ResultUnknown),
        ApprovalActionStatus::Failed
        | ApprovalActionStatus::Blocked
        | ApprovalActionStatus::Cancelled => Some(ReviewSubmissionStatus::Failed),
        ApprovalActionStatus::Reserved => None,
    }
}

fn approval_action_evidence_ref(action: &ApprovalActionRecord) -> Option<String> {
    if action.action_key.is_empty() {
        return None;
    }
    Some(format!(
        "approval-evidence:{}",
        &stable_hash(&[
            action.action_key.clone(),
            action.request_dedupe_id.clone(),
            format!("{:?}", action.status),
            action.protocol_status.to_string(),
            action.result_note.clone(),
        ])[..16]
    ))
}

fn legacy_evidence_ref(entry: &LegacyReviewReplyEntry) -> Option<String> {
    let source = legacy_evidence_value(
        entry,
        &[
            "platform_reply_id",
            "platformReplyId",
            "reply_id",
            "replyId",
            "url",
            "evidence_url",
        ],
    )
    .unwrap_or(entry.key.trim());
    if source.is_empty() {
        return None;
    }
    Some(format!(
        "legacy-evidence:{}",
        &stable_hash(&[entry.key.clone(), source.to_string()])[..16]
    ))
}

pub fn preview_review_reply_pipeline(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    events: &[ApprovalEvent],
    persisted_drafts: &[ReviewReplyDraft],
    legacy_entries: &[LegacyReviewReplyEntry],
    job: &ReviewReplyBatchJob<'_>,
) -> ReviewReplyPreviewResult {
    let mut simulated_grants = grants.to_vec();
    let mut simulated_actions = actions.to_vec();
    let mut simulated_events = events.to_vec();
    let batch = evaluate_review_reply_batch(
        &mut simulated_grants,
        &mut simulated_actions,
        &mut simulated_events,
        job,
    );
    let mut items = Vec::new();
    let mut prepared_drafts = Vec::new();
    for outcome in batch.items {
        match outcome {
            ReviewReplyItemOutcome::Eligible { draft } => {
                prepared_drafts.push(draft.clone());
                items.push(preview_item(
                    ReviewPreviewSource::BatchEvaluation,
                    ReviewPreviewDisposition::Prepared,
                    draft.dedupe_key.clone(),
                    draft.review_id.clone(),
                    "prepared".into(),
                    "预演已生成草稿，未写正式台账、未发送".into(),
                    Some(&draft),
                    None,
                    None,
                ));
            }
            ReviewReplyItemOutcome::Held {
                dedupe_key,
                review_id,
                code,
                reason,
            } => items.push(preview_item(
                ReviewPreviewSource::BatchEvaluation,
                preview_disposition_for_batch_hold(&code),
                dedupe_key,
                review_id,
                code,
                reason,
                None,
                None,
                None,
            )),
            ReviewReplyItemOutcome::Recheck {
                dedupe_key,
                review_id,
                code,
                reason,
            } => items.push(preview_item(
                ReviewPreviewSource::BatchEvaluation,
                ReviewPreviewDisposition::NeedsRecheck,
                dedupe_key,
                review_id,
                code,
                reason,
                None,
                None,
                None,
            )),
            ReviewReplyItemOutcome::Deferred {
                dedupe_key,
                review_id,
                code,
                reason,
            } => items.push(preview_item(
                ReviewPreviewSource::BatchEvaluation,
                ReviewPreviewDisposition::Deferred,
                dedupe_key,
                review_id,
                code,
                reason,
                None,
                None,
                None,
            )),
            ReviewReplyItemOutcome::Skipped {
                dedupe_key,
                review_id,
                code,
                reason,
            } => items.push(preview_item(
                ReviewPreviewSource::BatchEvaluation,
                ReviewPreviewDisposition::Skipped,
                dedupe_key,
                review_id,
                code,
                reason,
                None,
                None,
                None,
            )),
            ReviewReplyItemOutcome::InternalAlert {
                dedupe_key,
                review_id,
                reason,
            } => items.push(preview_item(
                ReviewPreviewSource::BatchEvaluation,
                ReviewPreviewDisposition::Blocked,
                dedupe_key,
                review_id,
                "internal_alert".into(),
                reason,
                None,
                None,
                None,
            )),
        }
    }

    for draft in persisted_drafts {
        let Some(latest) = job.reviews.iter().find(|review| {
            review_reply_dedupe_key(
                &review.platform,
                &review.merchant_subject,
                &review.entity_id,
                &review.review_id,
            ) == draft.dedupe_key
        }) else {
            items.push(preview_item(
                ReviewPreviewSource::ExistingDraft,
                ReviewPreviewDisposition::NeedsRecheck,
                draft.dedupe_key.clone(),
                draft.review_id.clone(),
                "latest_review_missing".into(),
                "本批最新评价快照中找不到该草稿，先回查".into(),
                Some(draft),
                None,
                None,
            ));
            continue;
        };
        match recover_review_reply_action(&simulated_actions, &draft.dedupe_key) {
            ReviewRecoveryDecision::PreflightRequired { .. } => {
                let preflight = preflight_review_reply_send(
                    &simulated_grants,
                    &simulated_actions,
                    draft,
                    ReviewSendCheck {
                        latest_review: latest,
                        templates: job.templates,
                        template_load_error: job.template_load_error,
                        executor: job.executor,
                        now_ms: job.now_ms,
                    },
                );
                items.push(preview_item(
                    ReviewPreviewSource::ExistingDraft,
                    preview_disposition_for_preflight(&preflight),
                    draft.dedupe_key.clone(),
                    draft.review_id.clone(),
                    preflight.code,
                    preflight.reason,
                    Some(draft),
                    None,
                    None,
                ));
            }
            ReviewRecoveryDecision::RecheckOnly {
                action_key, reason, ..
            } => {
                let action = simulated_actions
                    .iter()
                    .find(|action| action.action_key == action_key);
                let automatic_allowed = action
                    .map(|action| unknown_write_recheck_budget(action).automatic_recheck_allowed)
                    .unwrap_or(false);
                let (code, reason): (String, String) = if automatic_allowed {
                    ("result_unknown".into(), reason)
                } else {
                    let used = action
                        .map(|action| unknown_write_recheck_budget(action).used)
                        .unwrap_or_default();
                    (
                        "recheck_budget_exhausted".into(),
                        format!(
                            "{}；已自动只读补查 {} 次仍无回执，保持待核并禁止二次提交",
                            reason, used
                        ),
                    )
                };
                items.push(preview_item(
                    ReviewPreviewSource::ExistingDraft,
                    ReviewPreviewDisposition::NeedsRecheck,
                    draft.dedupe_key.clone(),
                    draft.review_id.clone(),
                    code,
                    reason,
                    Some(draft),
                    Some(ReviewSubmissionStatus::ResultUnknown),
                    action.and_then(approval_action_evidence_ref),
                ));
            }
            ReviewRecoveryDecision::DoNotSend {
                action_key,
                code,
                reason,
                ..
            } => {
                let action = simulated_actions
                    .iter()
                    .find(|action| action.action_key == action_key);
                let status = action.and_then(action_submission_status);
                let disposition = status
                    .as_ref()
                    .map(preview_disposition_for_status)
                    .unwrap_or(ReviewPreviewDisposition::Blocked);
                items.push(preview_item(
                    ReviewPreviewSource::ExistingDraft,
                    disposition,
                    draft.dedupe_key.clone(),
                    draft.review_id.clone(),
                    code,
                    reason,
                    Some(draft),
                    status,
                    action.and_then(approval_action_evidence_ref),
                ));
            }
            ReviewRecoveryDecision::NoPreparedSend { reason } => items.push(preview_item(
                ReviewPreviewSource::ExistingDraft,
                ReviewPreviewDisposition::NeedsRecheck,
                draft.dedupe_key.clone(),
                draft.review_id.clone(),
                "reservation_missing".into(),
                reason,
                Some(draft),
                None,
                None,
            )),
        }
    }

    let mut reconcilable_drafts = persisted_drafts.to_vec();
    reconcilable_drafts.extend(prepared_drafts);
    let mut legacy_groups: BTreeMap<String, Vec<&LegacyReviewReplyEntry>> = BTreeMap::new();
    for (index, entry) in legacy_entries.iter().enumerate() {
        let entry_key = if entry.review.platform.trim().is_empty()
            || entry.review.merchant_subject.trim().is_empty()
            || entry.review.entity_id.trim().is_empty()
            || entry.review.review_id.trim().is_empty()
        {
            format!("incomplete:{index}")
        } else {
            review_reply_dedupe_key(
                &entry.review.platform,
                &entry.review.merchant_subject,
                &entry.review.entity_id,
                &entry.review.review_id,
            )
        };
        legacy_groups.entry(entry_key).or_default().push(entry);
    }

    for (entry_key, entries) in legacy_groups {
        if entries.is_empty() {
            continue;
        }
        let Some(draft) = reconcilable_drafts
            .iter()
            .find(|draft| !entry_key.starts_with("incomplete:") && draft.dedupe_key == entry_key)
        else {
            let first = entries[0];
            let matches_current_review = !entry_key.starts_with("incomplete:")
                && job.reviews.iter().any(|review| {
                    review_reply_dedupe_key(
                        &review.platform,
                        &review.merchant_subject,
                        &review.entity_id,
                        &review.review_id,
                    ) == entry_key
                });
            let (disposition, code, reason) = if entry_key.starts_with("incomplete:") {
                (
                    ReviewPreviewDisposition::NeedsRecheck,
                    "legacy_history_incomplete",
                    "旧台账缺少评价身份，无法定位审批动作".to_string(),
                )
            } else if matches_current_review {
                (
                    ReviewPreviewDisposition::NeedsRecheck,
                    "draft_missing",
                    "旧台账条目无法绑定已持久化草稿，只回查，不猜正文".to_string(),
                )
            } else {
                (
                    ReviewPreviewDisposition::Ignored,
                    "foreign_review",
                    "旧台账条目不属于本批门店或评价，跳过".to_string(),
                )
            };
            items.push(preview_item(
                ReviewPreviewSource::LegacyLedger,
                disposition,
                if entry_key.starts_with("incomplete:") {
                    String::new()
                } else {
                    entry_key
                },
                first.review.review_id.clone(),
                code.into(),
                reason,
                None,
                None,
                entries.iter().find_map(|entry| legacy_evidence_ref(entry)),
            ));
            continue;
        };

        let mut best: Option<(u8, u64, &LegacyReviewReplyEntry, LegacyReviewReconcile)> = None;
        for entry in entries {
            let reconcile = reconcile_legacy_review_reply(entry, draft);
            let rank = match &reconcile {
                LegacyReviewReconcile::ApplyObservation { observation, .. } => {
                    status_rank(&observation_status(observation))
                }
                LegacyReviewReconcile::RecheckOnly { .. }
                | LegacyReviewReconcile::Ignore { .. } => 0,
            };
            let updated_at_ms = entry.updated_at_ms.unwrap_or_default();
            let replace = best
                .as_ref()
                .map_or(true, |(best_rank, best_updated, _, _)| {
                    rank > *best_rank || (rank == *best_rank && updated_at_ms > *best_updated)
                });
            if replace {
                best = Some((rank, updated_at_ms, entry, reconcile));
            }
        }
        let Some((_, _, best_entry, best_reconcile)) = best else {
            continue;
        };
        match best_reconcile {
            LegacyReviewReconcile::ApplyObservation {
                observation,
                code,
                reason,
            } => {
                let status = observation_status(&observation);
                items.push(preview_item(
                    ReviewPreviewSource::LegacyLedger,
                    preview_disposition_for_status(&status),
                    draft.dedupe_key.clone(),
                    draft.review_id.clone(),
                    code,
                    reason,
                    Some(draft),
                    Some(status),
                    legacy_evidence_ref(best_entry),
                ));
            }
            LegacyReviewReconcile::RecheckOnly { code, reason } => items.push(preview_item(
                ReviewPreviewSource::LegacyLedger,
                ReviewPreviewDisposition::NeedsRecheck,
                draft.dedupe_key.clone(),
                draft.review_id.clone(),
                code,
                reason,
                Some(draft),
                None,
                legacy_evidence_ref(best_entry),
            )),
            LegacyReviewReconcile::Ignore { code, reason } => items.push(preview_item(
                ReviewPreviewSource::LegacyLedger,
                ReviewPreviewDisposition::Ignored,
                draft.dedupe_key.clone(),
                draft.review_id.clone(),
                code,
                reason,
                Some(draft),
                None,
                legacy_evidence_ref(best_entry),
            )),
        }
    }

    ReviewReplyPreviewResult {
        batch_id: job.batch.id.clone(),
        items,
    }
}

/// Per-review verdict the original auto-reply adapter consumes at its
/// pre-invoke gate. One row per dedupe key — never one per pipeline item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewSendGate {
    /// The adapter may preview/preflight this draft for the original sender.
    /// A prepared draft is never counted as an already-sent reply.
    AllowedPreview,
    /// Something must be rechecked (platform readback, ledger conflict,
    /// unknown timeout, executor generation) before any send decision.
    NeedsCheck,
    /// Must not send in this batch: already displayed/manually replied,
    /// blocked, skipped, deferred to the next business day, or contradictory
    /// evidence where any terminal state exists.
    Forbidden,
}

/// Where a `final_display` observation came from. A display recorded by the
/// legacy/old-program ledger must never be credited to the 21:30 batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewSendDisplayOrigin {
    #[default]
    None,
    /// Displayed evidence on this pipeline's own approval action.
    CurrentPipeline,
    /// Displayed evidence sourced from the legacy ledger (e.g. the old
    /// program's 06:42 morning run). Forbidden, but not batch success.
    LegacyProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSendGateDecision {
    pub dedupe_key: String,
    pub review_id: String,
    pub gate: ReviewSendGate,
    pub code: String,
    pub reason: String,
    pub draft_ref: Option<String>,
    pub evidence_ref: Option<String>,
    /// True only when a displayed/terminal observation exists — a draft never
    /// sets this, so a prepared item is never counted as replied.
    pub final_display: bool,
    /// True whenever this row must never trigger a send again.
    pub resend_blocked: bool,
    /// True when a platform/ledger recheck is required before any send.
    pub must_recheck: bool,
    /// Provenance of the displayed evidence, if any.
    #[serde(default)]
    pub display_origin: ReviewSendDisplayOrigin,
    /// True only when the display is proven to come from this pipeline's own
    /// send. A legacy-ledger display (e.g. the old program's early-morning
    /// reply) keeps this false — never count it as 21:30 batch success.
    #[serde(default)]
    pub batch_display: bool,
}

/// When a persisted draft exists for a dedupe key, the batch-evaluation item
/// that only reports "an unresolved action already exists" describes this
/// very attempt — the draft's own recovery/preflight verdict is authoritative
/// for it. Without a persisted draft the same signal stays a real NeedsCheck
/// (the action cannot be reconstructed). Shared by the send gate and the
/// display tally so both read the same evidence set.
fn effective_preview_items<'a>(
    items: Vec<&'a ReviewReplyPreviewItem>,
) -> Vec<&'a ReviewReplyPreviewItem> {
    let has_draft_item = items
        .iter()
        .any(|item| item.source == ReviewPreviewSource::ExistingDraft);
    items
        .into_iter()
        .filter(|item| {
            !(has_draft_item
                && item.source == ReviewPreviewSource::BatchEvaluation
                && (item.code == "existing_unresolved_action"
                    || item.code == "existing_action"))
        })
        .collect()
}

fn send_gate_rank(disposition: &ReviewPreviewDisposition) -> u8 {
    match disposition {
        ReviewPreviewDisposition::Displayed => 60,
        ReviewPreviewDisposition::ManuallyReplied => 55,
        ReviewPreviewDisposition::Settled => 50,
        ReviewPreviewDisposition::Blocked => 45,
        ReviewPreviewDisposition::Skipped => 40,
        ReviewPreviewDisposition::Deferred => 35,
        ReviewPreviewDisposition::NeedsRecheck => 25,
        ReviewPreviewDisposition::PlatformAccepted => 20,
        ReviewPreviewDisposition::PlatformUnderReview => 15,
        ReviewPreviewDisposition::Prepared => 5,
        ReviewPreviewDisposition::PreflightPassed => 10,
        ReviewPreviewDisposition::Ignored => 0,
    }
}

/// Reduce the read-only preview to one decision per review for the adapter's
/// pre-invoke gate. `Ignored` (foreign) items produce no row. When several
/// items exist for one dedupe key, the strictest verdict wins: any terminal or
/// forbidden state beats recheck, and recheck beats an allowed preview — a
/// contradiction between ledger and fresh evaluation can never become a send.
pub fn review_send_gate_from_preview(
    result: &ReviewReplyPreviewResult,
) -> Vec<ReviewSendGateDecision> {
    let mut by_key: BTreeMap<&str, Vec<&ReviewReplyPreviewItem>> = BTreeMap::new();
    for item in &result.items {
        if item.disposition == ReviewPreviewDisposition::Ignored {
            continue;
        }
        by_key
            .entry(item.dedupe_key.as_str())
            .or_default()
            .push(item);
    }
    let mut decisions = Vec::new();
    for (dedupe_key, items) in by_key {
        let items = effective_preview_items(items);
        if items.is_empty() {
            continue;
        }
        let best = items
            .iter()
            .max_by_key(|item| send_gate_rank(&item.disposition))
            .copied()
            .expect("non-empty group");
        let gate = match best.disposition {
            ReviewPreviewDisposition::Displayed
            | ReviewPreviewDisposition::ManuallyReplied
            | ReviewPreviewDisposition::Settled
            | ReviewPreviewDisposition::Blocked
            | ReviewPreviewDisposition::Skipped
            | ReviewPreviewDisposition::Deferred => ReviewSendGate::Forbidden,
            ReviewPreviewDisposition::NeedsRecheck
            | ReviewPreviewDisposition::PlatformAccepted
            | ReviewPreviewDisposition::PlatformUnderReview => ReviewSendGate::NeedsCheck,
            ReviewPreviewDisposition::Prepared
            | ReviewPreviewDisposition::PreflightPassed => ReviewSendGate::AllowedPreview,
            ReviewPreviewDisposition::Ignored => unreachable!("ignored filtered"),
        };
        // Display attribution: any legacy-ledger displayed item for this key
        // means the display cannot be credited to this batch — the old
        // program's own run (e.g. a 06:42 morning reply) is the provenance.
        // Only a display that exists without legacy display evidence counts
        // as this pipeline's batch success.
        let legacy_displayed = items.iter().any(|item| {
            item.source == ReviewPreviewSource::LegacyLedger
                && item.disposition == ReviewPreviewDisposition::Displayed
        });
        let display_origin = if legacy_displayed {
            ReviewSendDisplayOrigin::LegacyProgram
        } else if items.iter().any(|item| {
            item.disposition == ReviewPreviewDisposition::Displayed
        }) {
            ReviewSendDisplayOrigin::CurrentPipeline
        } else {
            ReviewSendDisplayOrigin::None
        };
        decisions.push(ReviewSendGateDecision {
            dedupe_key: dedupe_key.to_string(),
            review_id: best.review_id.clone(),
            gate,
            code: best.code.clone(),
            reason: best.reason.clone(),
            draft_ref: best.draft_ref.clone(),
            evidence_ref: best.evidence_ref.clone(),
            final_display: items.iter().any(|item| item.final_display),
            resend_blocked: gate != ReviewSendGate::AllowedPreview
                || items.iter().any(|item| item.resend_blocked),
            must_recheck: gate == ReviewSendGate::NeedsCheck
                || items.iter().any(|item| item.must_recheck),
            display_origin,
            batch_display: display_origin == ReviewSendDisplayOrigin::CurrentPipeline,
        });
    }
    decisions
}

/// Per-review automatic recheck contract for the mainline adapter. Exhausted
/// unknown-write rows stay visible in `decisions` as manual holds, but are not
/// queued again; queued rows may only be resolved by read-only platform/ledger
/// recheck — never by resending.
pub fn review_send_gate_rechecks(
    decisions: &[ReviewSendGateDecision],
) -> Vec<ReviewSendGateDecision> {
    decisions
        .iter()
        .filter(|decision| {
            decision.gate == ReviewSendGate::NeedsCheck
                && decision.code != "recheck_budget_exhausted"
        })
        .cloned()
        .collect()
}

/// Same-business-day display reconciliation between this batch's ledger and
/// the global legacy ledger, deduplicated by business (dedupe) key. Buckets
/// are disjoint: a key appears in at most one count bucket, and conflicting
/// evidence lands in `conflicts` for read-only recheck — never summed.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReplyDisplayTally {
    /// Beijing business day this tally covers.
    pub business_day: String,
    /// Displayed with pipeline-attributed evidence only — the real 21:30
    /// batch success set.
    pub batch_2130_displayed: Vec<String>,
    /// Legacy-ledger displayed with a Beijing morning (before noon) evidence
    /// time — the old program's early-shift run (e.g. 06:42).
    pub early_shift_displayed: Vec<String>,
    /// Legacy-ledger displayed with a Beijing afternoon/evening evidence
    /// time — the old program's late run (e.g. 23:xx).
    pub late_program_displayed: Vec<String>,
    /// A submission went unknown/timeout and display evidence exists.
    pub timeout_then_displayed: Vec<String>,
    /// Submission result unknown and no display evidence — recheck only.
    pub unknown_submission: Vec<String>,
    /// The merchant/customer side shows a manual reply.
    pub manually_replied: Vec<String>,
    /// Conflicting evidence (display claimed by both ledgers, or display plus
    /// a recheck-worthy contradiction): read-only recheck, never counted.
    pub conflicts: Vec<String>,
    /// Non-display rows that still need recheck (unknown times, missing
    /// drafts, generation changes, ...).
    pub needs_recheck: Vec<String>,
}

/// Reconcile displayed counts per dedupe key for one business day. Works on
/// the read-only preview plus the same legacy slice that produced it, so the
/// tally is deterministic, key-deduplicated and additive-safe: no key is ever
/// counted twice, and a contradiction can only move a key into `conflicts`.
pub fn review_reply_display_tally(
    result: &ReviewReplyPreviewResult,
    legacy_entries: &[LegacyReviewReplyEntry],
    business_day: &str,
) -> ReviewReplyDisplayTally {
    let mut tally = ReviewReplyDisplayTally {
        business_day: business_day.to_string(),
        ..Default::default()
    };
    let mut by_key: BTreeMap<&str, Vec<&ReviewReplyPreviewItem>> = BTreeMap::new();
    for item in &result.items {
        if item.disposition == ReviewPreviewDisposition::Ignored {
            continue;
        }
        by_key
            .entry(item.dedupe_key.as_str())
            .or_default()
            .push(item);
    }
    for (dedupe_key, items) in by_key {
        if dedupe_key.is_empty() {
            // Entries that failed identity normalization are surfaced via the
            // normalization rejected list, not by a business key.
            continue;
        }
        let items = effective_preview_items(items);
        // The ledger's own `state` is authoritative for what the old program
        // displayed; reconcile outcome only decides whether our action can
        // be settled from it.
        let raw_displayed: Vec<&LegacyReviewReplyEntry> = legacy_entries
            .iter()
            .filter(|entry| {
                entry.state == LegacyReviewReplyState::Displayed
                    && !entry.review.platform.trim().is_empty()
                    && !entry.review.merchant_subject.trim().is_empty()
                    && !entry.review.entity_id.trim().is_empty()
                    && !entry.review.review_id.trim().is_empty()
                    && review_reply_dedupe_key(
                        &entry.review.platform,
                        &entry.review.merchant_subject,
                        &entry.review.entity_id,
                        &entry.review.review_id,
                    ) == dedupe_key
            })
            .collect();
        let legacy_displayed = !raw_displayed.is_empty()
            || items.iter().any(|item| {
                item.source == ReviewPreviewSource::LegacyLedger
                    && item.disposition == ReviewPreviewDisposition::Displayed
            });
        let pipeline_displayed = items.iter().any(|item| {
            item.source != ReviewPreviewSource::LegacyLedger
                && item.disposition == ReviewPreviewDisposition::Displayed
        });
        let displayed = legacy_displayed || pipeline_displayed;
        // Real ledgers keep the reply body at evidence.path (never read):
        // text absence is unsettleable but not a contradiction.
        let display_text_absent = raw_displayed
            .iter()
            .all(|entry| entry.final_text.trim().is_empty());
        let unknown = items.iter().any(|item| {
            item.observation == Some(ReviewSubmissionStatus::ResultUnknown)
                || item.code == "result_unknown"
                || item.code == "legacy_unknown"
        });
        let manual = items.iter().any(|item| {
            item.disposition == ReviewPreviewDisposition::ManuallyReplied
        });
        let contradiction = items.iter().any(|item| {
            item.disposition == ReviewPreviewDisposition::NeedsRecheck
                && match item.code.as_str() {
                    // Unlinkable gaps, same-attempt signals and unknown
                    // submissions are not display contradictions.
                    "draft_missing" | "existing_unresolved_action" | "existing_action"
                    | "legacy_history_incomplete" | "result_unknown" | "legacy_unknown"
                    | "recheck_budget_exhausted" => {
                        false
                    }
                    // A text mismatch only contradicts the display when the
                    // ledger actually carried a comparable body.
                    "legacy_final_text_changed" => !display_text_absent,
                    _ => true,
                }
        });
        let recheck = items.iter().any(|item| {
            item.disposition == ReviewPreviewDisposition::NeedsRecheck
        });
        let key = dedupe_key.to_string();
        if legacy_displayed && pipeline_displayed {
            // Both ledgers claim the display — attribution cannot be proven;
            // recheck only, counted in neither bucket.
            tally.conflicts.push(key);
            continue;
        }
        if displayed && unknown {
            // Submission timed out/unknown, then a display appeared — its own
            // accounting bucket, still never resendable.
            tally.timeout_then_displayed.push(key);
            continue;
        }
        if displayed {
            if contradiction {
                tally.conflicts.push(key);
                continue;
            }
            if legacy_displayed {
                match legacy_display_shift(dedupe_key, legacy_entries) {
                    Some(hour) if hour < 12 => tally.early_shift_displayed.push(key),
                    Some(_) => tally.late_program_displayed.push(key),
                    // No Beijing evidence time on the legacy record: the
                    // early-vs-late attribution cannot be proven.
                    None => tally.conflicts.push(key),
                }
            } else {
                tally.batch_2130_displayed.push(key);
            }
            continue;
        }
        if unknown {
            tally.unknown_submission.push(key);
            continue;
        }
        if manual {
            tally.manually_replied.push(key);
            continue;
        }
        if recheck {
            tally.needs_recheck.push(key);
        }
    }
    tally
}

/// Beijing hour (0-23) of the newest legacy display evidence for a dedupe
/// key, or `None` when no entry carries a trusted update time.
fn legacy_display_shift(
    dedupe_key: &str,
    legacy_entries: &[LegacyReviewReplyEntry],
) -> Option<u64> {
    legacy_entries
        .iter()
        .filter(|entry| {
            entry.state == LegacyReviewReplyState::Displayed
                && !entry.review.platform.trim().is_empty()
                && !entry.review.merchant_subject.trim().is_empty()
                && !entry.review.entity_id.trim().is_empty()
                && !entry.review.review_id.trim().is_empty()
                && review_reply_dedupe_key(
                    &entry.review.platform,
                    &entry.review.merchant_subject,
                    &entry.review.entity_id,
                    &entry.review.review_id,
                ) == dedupe_key
        })
        .filter_map(|entry| entry.updated_at_ms.or(entry.reserved_at_ms))
        .max()
        .map(|unix_ms| beijing_date_and_ms_of_day(unix_ms).1 / 3_600_000)
}

/// Parse a UTC timestamp from the real ledger: either bare unix epoch ms or
/// an RFC3339-shaped `YYYY-MM-DD[ T]HH:MM[:SS[.fff...]][Z|±HH:MM|±HHMM]`
/// string. Fractional seconds keep millisecond precision (extra digits are
/// truncated, shorter ones padded); `±` offsets are applied so every form
/// lands on the same UTC instant. Dates are validated — impossible dates
/// (e.g. 2026-02-29) return `None` instead of being normalized silently.
/// Any other shape is `None` — callers must not guess.
pub fn parse_utc_ms(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.chars().all(|c| c.is_ascii_digit()) {
        return s.parse::<u64>().ok();
    }
    let normalized = s.replace('T', " ");
    let (date, rest) = normalized.split_once(' ')?;
    // Timezone suffix: `Z`, or ±HH:MM / ±HHMM inside the time part. A bare
    // time without any suffix is already UTC.
    let (time, offset_ms) = if let Some(body) = rest.strip_suffix('Z') {
        (body.trim_end(), 0i64)
    } else if let Some(tz_pos) = rest.find(|c| c == '+' || c == '-') {
        let off = &rest[tz_pos + 1..];
        let (hours, minutes) = if let Some((h, m)) = off.split_once(':') {
            (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?)
        } else if off.len() == 4 && off.chars().all(|c| c.is_ascii_digit()) {
            (off[..2].parse().ok()?, off[2..].parse().ok()?)
        } else {
            return None;
        };
        if !(0..=23).contains(&hours) || !(0..=59).contains(&minutes) {
            return None;
        }
        let sign = if &rest[tz_pos..tz_pos + 1] == "+" { 1 } else { -1 };
        (rest[..tz_pos].trim_end(), sign * (hours * 3_600_000 + minutes * 60_000))
    } else {
        (rest, 0i64)
    };
    let (year, month, day) = parse_business_day(date)?;
    let mut t = time.split(':');
    let hour = t.next()?.parse::<i64>().ok()?;
    let min = t.next()?.parse::<i64>().ok()?;
    let sec_raw = t.next().unwrap_or("0");
    let mut sec_parts = sec_raw.splitn(2, '.');
    let sec = sec_parts.next()?.parse::<i64>().ok()?;
    let frac_ms = sec_parts
        .next()
        .filter(|frac| !frac.is_empty() && frac.chars().all(|c| c.is_ascii_digit()))
        .map(|frac| {
            let padded = format!("{:0<3}", &frac[..frac.len().min(3)]);
            padded.parse::<i64>().unwrap_or(0)
        })
        .unwrap_or(0);
    if t.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let local_ms = days * 86_400_000 + hour * 3_600_000 + min * 60_000 + sec * 1_000 + frac_ms;
    u64::try_from(local_ms - offset_ms).ok()
}

fn legacy_state_from_str(raw: &str) -> LegacyReviewReplyState {
    match raw.trim().to_ascii_lowercase().as_str() {
        "displayed" | "shown" | "replied" => LegacyReviewReplyState::Displayed,
        "blocked" | "failed" | "rejected" => LegacyReviewReplyState::Blocked,
        "submission_unknown" | "pending" | "timeout" | "submitted" => {
            LegacyReviewReplyState::SubmissionUnknown
        }
        _ => LegacyReviewReplyState::Unknown,
    }
}

/// One row of the real `review-reply-ledger.json` `replies[]`, flattened and
/// desensitized: no reply body, no customer text — evidence carries only
/// paths and hashes. `reserved_at`/`updated_at` in the real file are UTC;
/// pass them either as unix ms or as a UTC string via `parse_utc_ms`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RawLegacyReplyEntry {
    /// Ledger row key; falls back to `sha256` when absent.
    pub key: String,
    /// Hash of the evidence file — never the file itself.
    pub sha256: String,
    pub review_platform: String,
    pub review_merchant_subject: String,
    pub review_entity_id: String,
    pub review_id: String,
    pub review_revision: Option<u64>,
    /// Raw state string from the ledger (`displayed`, `blocked`,
    /// `submission_unknown`, ...); unmapped values become `Unknown`.
    pub state: String,
    /// UTC unix ms; callers may fill via `parse_utc_ms` from the raw string.
    pub reserved_at_ms: Option<u64>,
    pub updated_at_ms: Option<u64>,
    /// `evidence.path` — carried as a string only, never opened.
    pub evidence_path: String,
    /// Extra evidence keys already normalized upstream (reply id, url, ...).
    pub evidence: BTreeMap<String, String>,
    /// Reply text only if mainline already holds it (e.g. its own batch
    /// record). Real ledger bodies live at `evidence_path` and are never
    /// read — leave empty in that case.
    pub final_text: String,
}

/// Why a raw ledger row could not be normalized into the contract shape.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyLedgerRejectedItem {
    pub index: usize,
    pub code: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyLedgerNormalization {
    pub entries: Vec<LegacyReviewReplyEntry>,
    pub rejected: Vec<LegacyLedgerRejectedItem>,
}

/// Desensitized normalization for the real `replies[]` rows. Rows missing a
/// business identity (platform/merchant/entity/review_id) are not guessed —
/// they land in `rejected` for recheck. Nothing here reads files or bodies.
pub fn normalize_legacy_review_ledger(
    raw: &[RawLegacyReplyEntry],
) -> LegacyLedgerNormalization {
    let mut out = LegacyLedgerNormalization::default();
    for (index, row) in raw.iter().enumerate() {
        if row.review_platform.trim().is_empty()
            || row.review_merchant_subject.trim().is_empty()
            || row.review_entity_id.trim().is_empty()
            || row.review_id.trim().is_empty()
        {
            out.rejected.push(LegacyLedgerRejectedItem {
                index,
                code: "legacy_identity_incomplete".into(),
                reason: "旧台账行缺少平台/主体/门店/评价号，不能归一化".into(),
            });
            continue;
        }
        let mut evidence = row.evidence.clone();
        if !row.evidence_path.trim().is_empty() {
            evidence
                .entry("path".into())
                .or_insert_with(|| row.evidence_path.trim().to_string());
        }
        if !row.sha256.trim().is_empty() {
            evidence
                .entry("sha256".into())
                .or_insert_with(|| row.sha256.trim().to_string());
        }
        let key = if !row.key.trim().is_empty() {
            row.key.trim().to_string()
        } else if !row.sha256.trim().is_empty() {
            format!("sha256:{}", row.sha256.trim())
        } else {
            out.rejected.push(LegacyLedgerRejectedItem {
                index,
                code: "legacy_key_missing".into(),
                reason: "旧台账行既无条目键也无 sha256，不能归一化".into(),
            });
            continue;
        };
        out.entries.push(LegacyReviewReplyEntry {
            key,
            review: LegacyReviewIdentity {
                platform: row.review_platform.clone(),
                merchant_subject: row.review_merchant_subject.clone(),
                entity_id: row.review_entity_id.clone(),
                review_id: row.review_id.clone(),
                revision: row.review_revision,
            },
            final_text: row.final_text.clone(),
            state: legacy_state_from_str(&row.state),
            reserved_at_ms: row.reserved_at_ms,
            evidence,
            updated_at_ms: row.updated_at_ms,
        });
    }
    out
}

/// One-call read-only entry for the mainline adapter: normalize the real
/// `replies[]` slice, run the read-only preview, and return the per-review
/// gate decisions, the recheck queue and the display tally for the job's
/// business day. No state is written and nothing is sent — the unique
/// sender remains the original program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewReply2130Reconcile {
    pub business_day: String,
    pub normalization: LegacyLedgerNormalization,
    pub decisions: Vec<ReviewSendGateDecision>,
    pub rechecks: Vec<ReviewSendGateDecision>,
    pub tally: ReviewReplyDisplayTally,
}

pub fn reconcile_2130_review_reply_ledger(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    events: &[ApprovalEvent],
    persisted_drafts: &[ReviewReplyDraft],
    raw_legacy: &[RawLegacyReplyEntry],
    job: &ReviewReplyBatchJob<'_>,
) -> ReviewReply2130Reconcile {
    let normalization = normalize_legacy_review_ledger(raw_legacy);
    let preview = preview_review_reply_pipeline(
        grants,
        actions,
        events,
        persisted_drafts,
        &normalization.entries,
        job,
    );
    let mut decisions = review_send_gate_from_preview(&preview);
    // The ledger's own `state` is authoritative for display provenance even
    // when the entry cannot be settled into our action (no body at
    // evidence.path). Mirror the tally rule onto the gate rows: any key with
    // a normalized `Displayed` entry is legacy-sourced unless the pipeline
    // already claimed the display itself.
    for decision in &mut decisions {
        if decision.display_origin != ReviewSendDisplayOrigin::None {
            continue;
        }
        let legacy_displayed = normalization.entries.iter().any(|entry| {
            entry.state == LegacyReviewReplyState::Displayed
                && review_reply_dedupe_key(
                    &entry.review.platform,
                    &entry.review.merchant_subject,
                    &entry.review.entity_id,
                    &entry.review.review_id,
                ) == decision.dedupe_key
        });
        if legacy_displayed {
            decision.display_origin = ReviewSendDisplayOrigin::LegacyProgram;
            decision.batch_display = false;
        }
    }
    let rechecks = review_send_gate_rechecks(&decisions);
    let tally = review_reply_display_tally(&preview, &normalization.entries, &job.batch.business_day);
    ReviewReply2130Reconcile {
        business_day: job.batch.business_day.clone(),
        normalization,
        decisions,
        rechecks,
        tally,
    }
}

/// The real `review-reply-ledger.json` document, projected to its
/// desensitized fields only. Any key not listed here — reply bodies, customer
/// text inside `evidence`, etc. — is never deserialized; serde ignores
/// unknown keys, so bodies cannot leak into memory through this entry.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyReplyLedgerFile {
    /// Required — a container-level `default` would let a missing `replies`
    /// silently deserialize as an empty ledger, and anomalies must never be
    /// indistinguishable from "no rows". The real file carries `replies` as
    /// a map keyed by row id/sha256; array exports are accepted too.
    #[serde(deserialize_with = "deserialize_replies")]
    pub replies: Vec<LegacyReplyLedgerRow>,
}

fn deserialize_replies<'de, D>(
    deserializer: D,
) -> Result<Vec<LegacyReplyLedgerRow>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // The production `review-reply-ledger.json` stores `replies` as a map
    // keyed by sha256 (`{sha256: row}`); sequence exports carry their own
    // `key`. Accept both; map keys become the row key AND the sha256
    // fallback (real rows carry no inline sha256 field).
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum RepliesShape {
        List(Vec<LegacyReplyLedgerRow>),
        Map(BTreeMap<String, LegacyReplyLedgerRow>),
    }
    Ok(match RepliesShape::deserialize(deserializer)? {
        RepliesShape::List(rows) => rows,
        RepliesShape::Map(map) => map
            .into_iter()
            .map(|(key, mut row)| {
                if row.key.trim().is_empty() {
                    row.key = key.clone();
                } else if row.key.trim() != key {
                    row.conflict = Some("legacy_key_conflict".into());
                }
                if row.sha256.trim().is_empty() {
                    row.sha256 = key.clone();
                } else if row.conflict.is_none()
                    && looks_like_sha256_hex(&key)
                    && !row.sha256.trim().eq_ignore_ascii_case(&key)
                {
                    row.conflict = Some("legacy_sha256_mismatch".into());
                }
                row
            })
            .collect(),
    })
}

/// A 64-hex map key is itself a sha256, so a row carrying a different
/// `sha256` field contradicts its storage key. Non-hex keys name rows by id,
/// in which case `sha256` is only a content hash and never conflicts.
fn looks_like_sha256_hex(key: &str) -> bool {
    key.len() == 64 && key.chars().all(|c| c.is_ascii_hexdigit())
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyReplyLedgerRow {
    pub key: String,
    pub sha256: String,
    pub review: LegacyReplyLedgerReview,
    pub state: String,
    /// Real file carries UTC strings; numeric ms are accepted too.
    #[serde(alias = "reserved_at")]
    pub reserved_at: Option<serde_json::Value>,
    #[serde(alias = "updated_at")]
    pub updated_at: Option<serde_json::Value>,
    /// Alternate numeric fields some exports use.
    #[serde(alias = "reserved_at_ms")]
    pub reserved_at_ms: Option<u64>,
    #[serde(alias = "updated_at_ms")]
    pub updated_at_ms: Option<u64>,
    /// Only whitelisted evidence keys are carried — non-whitelisted keys are
    /// dropped during deserialization itself, so stray text never lands in
    /// memory (see `LEGACY_EVIDENCE_ALLOWED_KEYS`).
    #[serde(deserialize_with = "deserialize_evidence_whitelist")]
    pub evidence: BTreeMap<String, serde_json::Value>,
    /// Integrity flag set by `deserialize_replies` when a map row's storage
    /// key contradicts its own `key`/`sha256`. Never read from JSON.
    #[serde(skip)]
    pub conflict: Option<String>,
    // `final_text` / reply bodies are deliberately absent from this shape: a
    // real ledger body is never deserialized here. Callers that already hold
    // the text may pass it through `raw_rows` instead.
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyReplyLedgerReview {
    pub platform: String,
    #[serde(
        alias = "merchant_subject",
        alias = "merchant",
        alias = "store",
        alias = "store_id"
    )]
    pub merchant_subject: String,
    #[serde(alias = "entity_id")]
    pub entity_id: String,
    /// Real rows often carry `review_id: null`; the review's stable identity
    /// then lives in `unique_locator`. Accept string/number/null here and
    /// fall back to `unique_locator` in the row mapping.
    #[serde(alias = "review_id")]
    pub review_id: Option<serde_json::Value>,
    #[serde(alias = "unique_locator")]
    pub unique_locator: String,
    /// Number or numeric string; anything else becomes `None`.
    pub revision: Option<serde_json::Value>,
}

/// Evidence keys the contract may read downstream. Text-ish keys are
/// excluded on purpose so a body cannot ride in via `evidence`.
const LEGACY_EVIDENCE_ALLOWED_KEYS: &[&str] = &[
    "path",
    "sha256",
    "platform_reply_id",
    "platformReplyId",
    "reply_id",
    "replyId",
    "url",
    "evidence_url",
    "evidenceUrl",
    "receipt_url",
    "receiptUrl",
    "status",
];

fn deserialize_evidence_whitelist<'de, D>(
    deserializer: D,
) -> Result<BTreeMap<String, serde_json::Value>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // Real rows sometimes carry `evidence: null`; treat as empty.
    let raw =
        Option::<BTreeMap<String, serde_json::Value>>::deserialize(deserializer)?.unwrap_or_default();
    Ok(raw
        .into_iter()
        .filter(|(key, _)| LEGACY_EVIDENCE_ALLOWED_KEYS.contains(&key.as_str()))
        .collect())
}

fn legacy_ledger_ms_value(value: Option<&serde_json::Value>) -> Option<u64> {
    match value? {
        serde_json::Value::String(s) => parse_utc_ms(s),
        serde_json::Value::Number(n) => n.as_u64(),
        _ => None,
    }
}

fn legacy_ledger_revision(value: Option<&serde_json::Value>) -> Option<u64> {
    match value? {
        serde_json::Value::Number(n) => n.as_u64(),
        serde_json::Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Desensitized rows plus integrity signals from a parsed ledger document.
/// Rows whose storage key contradicts their own `key`/`sha256` never become
/// raw rows — they land in `rejected`, and the dedupe keys they claim must
/// be forced to recheck so a corrupt row can never pass as "no ledger row".
pub struct LegacyLedgerDocRows {
    pub raw: Vec<RawLegacyReplyEntry>,
    pub rejected: Vec<LegacyLedgerRejectedItem>,
    /// `(dedupe_key, code)` claimed by each rejected row.
    pub conflicts: Vec<(String, String)>,
}

/// Map the real ledger document to desensitized raw rows: UTC string times →
/// ms via `parse_utc_ms`, whitelisted evidence only, sha256 fallback for the
/// row key. Rows never carry customer text.
pub fn raw_rows_from_legacy_ledger_file(doc: &LegacyReplyLedgerFile) -> Vec<RawLegacyReplyEntry> {
    ledger_doc_rows(doc).raw
}

pub fn ledger_doc_rows(doc: &LegacyReplyLedgerFile) -> LegacyLedgerDocRows {
    let mut out = LegacyLedgerDocRows {
        raw: Vec::new(),
        rejected: Vec::new(),
        conflicts: Vec::new(),
    };
    for (index, row) in doc.replies.iter().enumerate() {
        if let Some(code) = &row.conflict {
            out.rejected.push(LegacyLedgerRejectedItem {
                index,
                code: code.clone(),
                reason: "旧台账映射键与行内 key/sha256 矛盾，暂停待人工核查".into(),
            });
            out.conflicts.push((legacy_row_review_dedupe_claim(row), code.clone()));
            continue;
        }
        out.raw.push(raw_row_from_ledger_row(row));
    }
    out
}

fn legacy_row_entity_id(row: &LegacyReplyLedgerRow) -> String {
    // Real rows bind the entity by `store_id` (mapped into merchant_subject);
    // when no entity slug exists, that store binding is the entity identity.
    if row.review.entity_id.trim().is_empty() {
        row.review.merchant_subject.clone()
    } else {
        row.review.entity_id.clone()
    }
}

fn legacy_row_review_id(row: &LegacyReplyLedgerRow) -> String {
    match row.review.review_id.as_ref() {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => s.clone(),
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => row.review.unique_locator.clone(),
    }
}

fn legacy_row_review_dedupe_claim(row: &LegacyReplyLedgerRow) -> String {
    review_reply_dedupe_key(
        &row.review.platform,
        &row.review.merchant_subject,
        &legacy_row_entity_id(row),
        &legacy_row_review_id(row),
    )
}

fn raw_row_from_ledger_row(row: &LegacyReplyLedgerRow) -> RawLegacyReplyEntry {
    {
            let mut evidence = BTreeMap::new();
            for (key, value) in &row.evidence {
                if !LEGACY_EVIDENCE_ALLOWED_KEYS.contains(&key.as_str()) {
                    continue;
                }
                let text = match value {
                    serde_json::Value::String(s) => s.trim().to_string(),
                    serde_json::Value::Number(n) => n.to_string(),
                    _ => continue,
                };
                if !text.is_empty() {
                    evidence.insert(key.clone(), text);
                }
            }
            let sha256 = if !row.sha256.trim().is_empty() {
                row.sha256.clone()
            } else {
                evidence.get("sha256").cloned().unwrap_or_default()
            };
            RawLegacyReplyEntry {
                key: row.key.clone(),
                sha256,
                review_platform: row.review.platform.clone(),
                review_merchant_subject: row.review.merchant_subject.clone(),
                review_entity_id: legacy_row_entity_id(row),
                review_id: legacy_row_review_id(row),
                review_revision: legacy_ledger_revision(row.review.revision.as_ref()),
                state: row.state.clone(),
                reserved_at_ms: row
                    .reserved_at_ms
                    .or_else(|| legacy_ledger_ms_value(row.reserved_at.as_ref())),
                updated_at_ms: row
                    .updated_at_ms
                    .or_else(|| legacy_ledger_ms_value(row.updated_at.as_ref())),
                evidence_path: evidence.get("path").cloned().unwrap_or_default(),
                evidence,
                final_text: String::new(),
            }
    }
}

/// Document-level one-call entry: parse the real `replies[]` file shape
/// directly (or pass pre-flattened `raw_rows` via the request instead) and
/// return the same reconcile bundle. Still read-only — nothing is written,
/// nothing is sent, customer text is never loaded.
pub fn reconcile_2130_review_reply_ledger_document(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    events: &[ApprovalEvent],
    persisted_drafts: &[ReviewReplyDraft],
    ledger: &LegacyReplyLedgerFile,
    job: &ReviewReplyBatchJob<'_>,
) -> ReviewReply2130Reconcile {
    let doc_rows = ledger_doc_rows(ledger);
    let mut out = reconcile_2130_review_reply_ledger(
        grants,
        actions,
        events,
        persisted_drafts,
        &doc_rows.raw,
        job,
    );
    if doc_rows.rejected.is_empty() {
        return out;
    }
    out.normalization.rejected.extend(doc_rows.rejected);
    // Fail closed on contradicted rows: a corrupt ledger row must pause the
    // review it claims, never silently behave as "no ledger record".
    for decision in &mut out.decisions {
        if let Some((_, code)) = doc_rows
            .conflicts
            .iter()
            .find(|(key, _)| key == &decision.dedupe_key)
        {
            decision.gate = ReviewSendGate::NeedsCheck;
            decision.code = code.clone();
            decision.reason =
                "旧台账映射键与行内 key/sha256 矛盾，暂停待人工核查".into();
            decision.resend_blocked = true;
            decision.must_recheck = true;
        }
    }
    out.rechecks = review_send_gate_rechecks(&out.decisions);
    out
}

/// Validate the raw ledger JSON before typed deserialization. A missing,
/// null, or non-map/array `replies` field — or a document that fails to
/// parse — is an anomaly and must pause for recheck; it is never treated
/// as an empty ledger. A present-but-empty `replies` map/array is a
/// legitimate empty ledger and parses to zero rows as before.
pub fn read_legacy_ledger_document(
    value: &serde_json::Value,
) -> Result<LegacyReplyLedgerFile, LegacyLedgerRejectedItem> {
    let invalid = |reason: &str| {
        Err(LegacyLedgerRejectedItem {
            index: 0,
            code: "legacy_ledger_structure_invalid".into(),
            reason: reason.into(),
        })
    };
    let replies = match value.as_object().and_then(|obj| obj.get("replies")) {
        Some(replies) => replies,
        None => {
            return invalid("旧台账缺少 replies 字段或文档不是对象，暂停待人工核查");
        }
    };
    if !(replies.is_object() || replies.is_array()) {
        return invalid("旧台账 replies 不是映射或数组，暂停待人工核查");
    }
    serde_json::from_value::<LegacyReplyLedgerFile>(value.clone()).map_err(|err| {
        LegacyLedgerRejectedItem {
            index: 0,
            code: "legacy_ledger_unparseable".into(),
            reason: format!("旧台账结构无法解析：{err}"),
        }
    })
}

/// Host-facing entry over the raw JSON document: validates `replies`
/// structure before typed projection and fails closed — every review in the
/// batch becomes `NeedsCheck` with the anomaly in `normalization.rejected` —
/// when the document is missing or corrupt. `raw_rows` callers that already
/// flattened rows keep using `reconcile_2130_review_reply_ledger`.
pub fn reconcile_2130_review_reply_ledger_value(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    events: &[ApprovalEvent],
    persisted_drafts: &[ReviewReplyDraft],
    ledger_value: &serde_json::Value,
    job: &ReviewReplyBatchJob<'_>,
) -> ReviewReply2130Reconcile {
    match read_legacy_ledger_document(ledger_value) {
        Ok(doc) => reconcile_2130_review_reply_ledger_document(
            grants,
            actions,
            events,
            persisted_drafts,
            &doc,
            job,
        ),
        Err(rejected) => fail_closed_ledger_reconcile(job, rejected),
    }
}

fn fail_closed_ledger_reconcile(
    job: &ReviewReplyBatchJob<'_>,
    rejected: LegacyLedgerRejectedItem,
) -> ReviewReply2130Reconcile {
    let decisions: Vec<ReviewSendGateDecision> = job
        .reviews
        .iter()
        .map(|review| ReviewSendGateDecision {
            dedupe_key: review_reply_dedupe_key(
                &review.platform,
                &review.merchant_subject,
                &review.entity_id,
                &review.review_id,
            ),
            review_id: review.review_id.clone(),
            gate: ReviewSendGate::NeedsCheck,
            code: rejected.code.clone(),
            reason: rejected.reason.clone(),
            draft_ref: None,
            evidence_ref: None,
            final_display: false,
            resend_blocked: true,
            must_recheck: true,
            display_origin: ReviewSendDisplayOrigin::None,
            batch_display: false,
        })
        .collect();
    ReviewReply2130Reconcile {
        business_day: job.batch.business_day.clone(),
        normalization: LegacyLedgerNormalization {
            entries: Vec::new(),
            rejected: vec![rejected],
        },
        rechecks: decisions.clone(),
        decisions,
        tally: ReviewReplyDisplayTally::default(),
    }
}

/// Everything the read-only 21:30 reconcile entry needs from the caller. The
/// session manager supplies grants/actions/events from its own store; all
/// other inputs come from the mainline adapter. `device_id` may be empty —
/// the manager then falls back to its stored device id.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewReply2130ReconcileRequest {
    pub batch: ReviewReplyBatch,
    /// Defaults to `batch.business_day` when empty.
    pub expected_business_day: String,
    pub context: ApprovalCallContext,
    pub reviews: Vec<ReviewItem>,
    pub templates: Vec<ReviewReplyTemplate>,
    /// Set when the template catalog exists but failed to load — the gate
    /// then forbids sends instead of pretending templates are fine.
    pub template_load_error: Option<String>,
    pub executor: ReviewExecutorAuthority,
    /// Missing or `Unknown`-sourced clock fails closed to recheck-only.
    pub trusted_clock: Option<TrustedClock>,
    pub now_ms: u64,
    pub device_id: String,
    pub persisted_drafts: Vec<ReviewReplyDraft>,
    /// The real `replies[]` document as raw JSON. Structure is validated
    /// before typed projection — a missing/null/wrong-typed `replies` fails
    /// closed instead of reading as an empty ledger. Pass `{"replies":{}}`
    /// explicitly for a legitimately empty ledger.
    pub ledger: serde_json::Value,
    /// Optional pre-flattened rows; used instead of `ledger` when non-empty.
    pub raw_rows: Vec<RawLegacyReplyEntry>,
}

/// Single-call pre-invoke gate for the original auto-reply adapter: runs the
/// read-only pipeline preview and reduces it to per-review verdicts. No state
/// is written, no grant is created or widened, nothing is sent.
pub fn review_reply_send_gate(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    events: &[ApprovalEvent],
    persisted_drafts: &[ReviewReplyDraft],
    legacy_entries: &[LegacyReviewReplyEntry],
    job: &ReviewReplyBatchJob<'_>,
) -> Vec<ReviewSendGateDecision> {
    review_send_gate_from_preview(&preview_review_reply_pipeline(
        grants,
        actions,
        events,
        persisted_drafts,
        legacy_entries,
        job,
    ))
}

/// Fully fictional, desensitized inputs for exercising
/// `preview_review_reply_pipeline` in mainline tests. Every identifier uses a
/// `fictional-` marker so it can never match a real store, seat, platform,
/// review, or approval record. Mainline may copy and mutate this fixture
/// freely; it must never be used to construct or modify a real grant, action
/// ledger entry, or send request.
pub struct ReviewReplyPreviewFixture {
    pub grants: Vec<ApprovalGrant>,
    pub actions: Vec<ApprovalActionRecord>,
    pub events: Vec<ApprovalEvent>,
    pub drafts: Vec<ReviewReplyDraft>,
    pub legacy_entries: Vec<LegacyReviewReplyEntry>,
    pub reviews: Vec<ReviewItem>,
    pub templates: Vec<ReviewReplyTemplate>,
    pub batch: ReviewReplyBatch,
    pub context: ApprovalCallContext,
    pub executor: ReviewExecutorAuthority,
    pub trusted_clock: TrustedClock,
    pub now_ms: u64,
    pub device_id: String,
    pub template_load_error: Option<String>,
}

impl ReviewReplyPreviewFixture {
    /// Borrow the fixture as a batch job for `preview_review_reply_pipeline`.
    pub fn job(&self) -> ReviewReplyBatchJob<'_> {
        ReviewReplyBatchJob {
            batch: &self.batch,
            expected_business_day: &self.batch.business_day,
            context: &self.context,
            reviews: &self.reviews,
            templates: &self.templates,
            template_load_error: self.template_load_error.as_deref(),
            executor: &self.executor,
            trusted_clock: Some(self.trusted_clock.clone()),
            now_ms: self.now_ms,
            device_id: &self.device_id,
        }
    }
}

/// Build a fictional "one positive review already reserved under a scoped
/// review-reply grant" state for preview-only testing. Pass a trusted `now_ms`
/// inside the intended Beijing business day (e.g. before the 21:30 cutoff);
/// the constructor never fabricates a timestamp that bypasses the cutoff
/// contract, so a `now_ms` past cutoff simply yields a deferred fixture.
pub fn fictional_review_reply_preview_fixture(now_ms: u64) -> ReviewReplyPreviewFixture {
    let business_day = beijing_date_and_ms_of_day(now_ms).0;
    let mut grants = vec![ApprovalGrant {
        id: "fictional-grant-review".into(),
        decision_id: "fictional-decision".into(),
        rule_version: "3.1".into(),
        work_order_id: "fictional-work-order".into(),
        subtask_id: String::new(),
        work_epoch: String::new(),
        group_id: Some("fictional-group".into()),
        seat_id: "fictional-seat".into(),
        account: None,
        account_alias: "fictional executor".into(),
        store_id: "fictional-store".into(),
        platform: "fictional-platform".into(),
        tools: vec![REVIEW_REPLY_TOOL.into()],
        resources: vec!["review:fictional-platform:fictional-store".into()],
        actions: vec![ACTION_EXTERNAL_WRITE.into()],
        publish_allowed: false,
        external_send_allowed: true,
        valid_from_ms: now_ms.saturating_sub(60_000),
        expires_at_ms: now_ms.saturating_add(3_600_000),
        max_actions: 5,
        used_actions: 0,
        status: ApprovalGrantStatus::Active,
        created_by: "fictional:owner".into(),
        created_at_ms: now_ms.saturating_sub(60_000),
        updated_at_ms: now_ms.saturating_sub(60_000),
        revoked_at_ms: 0,
        revoke_reason: String::new(),
        handoffs: Vec::new(),
    }];
    let mut actions = Vec::new();
    let mut events = Vec::new();
    let reviews = vec![ReviewItem {
        platform: "fictional-platform".into(),
        merchant_subject: "fictional-merchant".into(),
        entity_id: "fictional-store".into(),
        review_id: "fictional-review-1".into(),
        revision: 1,
        created_at: Some(TrustedInstant::platform(now_ms.saturating_sub(30 * 60_000))),
        fetched_at: Some(TrustedInstant::trusted_local(
            now_ms.saturating_sub(30 * 60_000),
        )),
        sentiment: ReviewSentiment::Positive,
        state: ReviewReplyState::NotReplied,
        topics: vec!["服务".into()],
        variables: BTreeMap::new(),
        merchant_replied: false,
        follow_up_present: false,
    }];
    let templates = vec![ReviewReplyTemplate {
        id: "fictional-tpl-service".into(),
        source: ReviewTemplateSource::PlatformTemplate,
        platform: "fictional-platform".into(),
        entity_id: "fictional-store".into(),
        topics: vec!["服务".into()],
        body: "感谢您对{{store_short}}的认可，我们会继续保持。".into(),
        required_variables: vec!["store_short".into()],
        default_variables: BTreeMap::from([("store_short".into(), "虚构门店".into())]),
        enabled: true,
        approved_decision_id: "fictional-decision".into(),
        rule_version: "3.1".into(),
    }];
    let batch = ReviewReplyBatch {
        id: format!("fictional-batch-{business_day}-2130"),
        business_day: business_day.clone(),
        scheduled_name: DAILY_REVIEW_BATCH.into(),
        sequence_no: 1,
    };
    let context = ApprovalCallContext {
        group_id: Some("fictional-group".into()),
        work_order_id: "fictional-work-order".into(),
        subtask_id: String::new(),
        decision_id: "fictional-decision".into(),
        rule_version: "3.1".into(),
        work_epoch: String::new(),
        seat_id: "fictional-seat".into(),
        account: None,
        store_id: "fictional-store".into(),
        platform: "fictional-platform".into(),
        session_id: "fictional-session".into(),
        device_id: "fictional-device".into(),
        task_status: String::new(),
    };
    let executor = ReviewExecutorAuthority {
        executor_id: "fictional-seat".into(),
        expected_executor_id: "fictional-seat".into(),
        generation: 1,
        expected_generation: 1,
        active: true,
    };
    let job = ReviewReplyBatchJob {
        batch: &batch,
        expected_business_day: &business_day,
        context: &context,
        reviews: &reviews,
        templates: &templates,
        template_load_error: None,
        executor: &executor,
        trusted_clock: Some(TrustedClock::trusted_local(now_ms)),
        now_ms,
        device_id: "fictional-device",
    };
    let drafts = evaluate_review_reply_batch(&mut grants, &mut actions, &mut events, &job)
        .items
        .into_iter()
        .filter_map(|item| match item {
            ReviewReplyItemOutcome::Eligible { draft } => Some(draft),
            _ => None,
        })
        .collect();
    ReviewReplyPreviewFixture {
        grants,
        actions,
        events,
        drafts,
        legacy_entries: Vec::new(),
        reviews,
        templates,
        batch,
        context,
        executor,
        trusted_clock: TrustedClock::trusted_local(now_ms),
        now_ms,
        device_id: "fictional-device".into(),
        template_load_error: None,
    }
}

/// Finalize the reserved approval action after the original sender observes a
/// platform result. Unknown results always become recheck-only; this function
/// never authorizes a second send.
pub fn finalize_review_reply_submission(
    actions: &mut [ApprovalActionRecord],
    events: &mut Vec<ApprovalEvent>,
    draft: &ReviewReplyDraft,
    observation: ReviewSendObservation,
    now_ms: u64,
    device_id: &str,
) -> Option<ReviewPostSubmit> {
    let (status, action_status, protocol_status, note, must_recheck) = match observation {
        ReviewSendObservation::PlatformAccepted { platform_reply_id } => (
            ReviewSubmissionStatus::PlatformAccepted,
            ApprovalActionStatus::DecisionSent,
            200,
            format!("平台受理：{platform_reply_id}"),
            false,
        ),
        ReviewSendObservation::PlatformUnderReview { platform_reply_id } => (
            ReviewSubmissionStatus::PlatformUnderReview,
            ApprovalActionStatus::DecisionSent,
            202,
            format!("平台审核中：{platform_reply_id}"),
            false,
        ),
        ReviewSendObservation::Displayed { platform_reply_id } => (
            ReviewSubmissionStatus::Displayed,
            ApprovalActionStatus::DecisionSent,
            200,
            format!("平台展示成功：{platform_reply_id}"),
            false,
        ),
        ReviewSendObservation::AlreadyProcessed { platform_reply_id } => (
            ReviewSubmissionStatus::AlreadyProcessed,
            ApprovalActionStatus::AlreadyProcessed,
            200,
            format!("平台已处理同一回复：{platform_reply_id}"),
            false,
        ),
        ReviewSendObservation::ResultUnknown { reason } => (
            ReviewSubmissionStatus::ResultUnknown,
            ApprovalActionStatus::ResultUnknown,
            0,
            format!("平台结果未知：{reason}"),
            true,
        ),
        ReviewSendObservation::Failed { status, reason } => (
            ReviewSubmissionStatus::Failed,
            ApprovalActionStatus::Failed,
            status,
            format!("平台明确失败：{reason}"),
            false,
        ),
        ReviewSendObservation::ManuallyReplied { platform_reply_id } => (
            ReviewSubmissionStatus::ManuallyReplied,
            ApprovalActionStatus::AlreadyProcessed,
            200,
            format!("人工已回复：{platform_reply_id}"),
            false,
        ),
    };
    if !finalize_approval_action(
        actions,
        events,
        &draft.action_key,
        action_status,
        protocol_status,
        &note,
        now_ms,
        device_id,
    ) {
        return None;
    }
    Some(ReviewPostSubmit {
        status,
        must_recheck,
        may_resubmit: false,
        note,
    })
}

/// D04: drafts prefer platform templates. Birthday coupons, product
/// rectification and unresolved reviews write off by business object.
/// Missing ID, unknown submit and empty template take independent branches.
/// This layer never performs a real submit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewDraftBranch {
    MissingId { reason: String },
    UnknownSubmit { reason: String },
    EmptyTemplate { reason: String },
    AlreadySubmitted { reason: String },
    Draft { template_id: String, source: ReviewTemplateSource, body: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewWriteoffKind {
    BirthdayCoupon,
    ProductRectify,
    UnresolvedReview,
}

impl ReviewWriteoffKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BirthdayCoupon => "birthday_coupon",
            Self::ProductRectify => "product_rectify",
            Self::UnresolvedReview => "unresolved_review",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewWriteoffBranch {
    MissingId { reason: String },
    UnknownSubmit { reason: String },
    Writeoff { kind: ReviewWriteoffKind, object_id: String },
}

pub fn draft_review_with_platform_template(
    review_id: Option<&str>,
    platform: &str,
    templates: &[ReviewReplyTemplate],
    submit_state: &str,
) -> ReviewDraftBranch {
    if review_id.map(str::trim).unwrap_or("").is_empty() {
        return ReviewDraftBranch::MissingId {
            reason: "缺评价 ID，停止拟稿".into(),
        };
    }
    if submit_state == "unknown" {
        return ReviewDraftBranch::UnknownSubmit {
            reason: "提交结果未知，只回查不重发".into(),
        };
    }
    if submit_state == "submitted" {
        return ReviewDraftBranch::AlreadySubmitted {
            reason: "已提交，不重复发送".into(),
        };
    }
    if templates.is_empty() || templates.iter().all(|item| item.body.trim().is_empty()) {
        return ReviewDraftBranch::EmptyTemplate {
            reason: "模板为空，停止拟稿".into(),
        };
    }
    let platform_hit = templates.iter().find(|item| {
        item.enabled
            && item.source == ReviewTemplateSource::PlatformTemplate
            && norm(&item.platform) == norm(platform)
            && !item.body.trim().is_empty()
    });
    let fallback_hit = templates.iter().find(|item| {
        item.enabled
            && item.source == ReviewTemplateSource::ApprovedFallback
            && norm(&item.platform) == norm(platform)
            && !item.body.trim().is_empty()
    });
    match platform_hit.or(fallback_hit) {
        Some(template) => ReviewDraftBranch::Draft {
            template_id: template.id.clone(),
            source: template.source.clone(),
            body: template.body.trim().to_string(),
        },
        None => ReviewDraftBranch::EmptyTemplate {
            reason: "没有可用平台模板或兜底话术".into(),
        },
    }
}

pub fn writeoff_review_business_object(
    kind: ReviewWriteoffKind,
    object_id: Option<&str>,
    submit_state: &str,
) -> ReviewWriteoffBranch {
    if object_id.map(str::trim).unwrap_or("").is_empty() {
        return ReviewWriteoffBranch::MissingId {
            reason: format!("{} 缺业务对象 ID，不核销", kind.as_str()),
        };
    }
    if submit_state == "unknown" {
        return ReviewWriteoffBranch::UnknownSubmit {
            reason: "提交结果未知，先回查，不核销".into(),
        };
    }
    ReviewWriteoffBranch::Writeoff {
        kind,
        object_id: object_id.unwrap_or("").trim().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::approval_policy::ACTION_EXTERNAL_WRITE;
    use crate::storage::{ApprovalGrant, ApprovalGrantStatus};

    // 2026-12-19 21:30:00 +08:00, the exact daily review cutoff.
    const NOW: u64 = 1_797_687_000_000;

    fn grant() -> ApprovalGrant {
        ApprovalGrant {
            id: "grant-review".into(),
            decision_id: "decision-h49".into(),
            rule_version: "3.1".into(),
            work_order_id: "h49-review-work-order".into(),
            subtask_id: String::new(),
            work_epoch: String::new(),
            group_id: Some("group-five-store".into()),
            seat_id: "seat-02".into(),
            account: None,
            account_alias: "02 评价执行".into(),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            tools: vec![REVIEW_REPLY_TOOL.into()],
            resources: vec!["review:douyin:suhanghui".into()],
            actions: vec![ACTION_EXTERNAL_WRITE.into()],
            publish_allowed: false,
            external_send_allowed: true,
            valid_from_ms: NOW - 60_000,
            expires_at_ms: NOW + 3_600_000,
            max_actions: 5,
            used_actions: 0,
            status: ApprovalGrantStatus::Active,
            created_by: "team:owner".into(),
            created_at_ms: NOW - 60_000,
            updated_at_ms: NOW - 60_000,
            revoked_at_ms: 0,
            revoke_reason: String::new(),
            handoffs: Vec::new(),
        }
    }

    fn context() -> ApprovalCallContext {
        ApprovalCallContext {
            group_id: Some("group-five-store".into()),
            work_order_id: "h49-review-work-order".into(),
            subtask_id: String::new(),
            decision_id: "decision-h49".into(),
            rule_version: "3.1".into(),
            work_epoch: String::new(),
            seat_id: "seat-02".into(),
            account: None,
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            session_id: "review-batch".into(),
            device_id: "store-machine-02".into(),
            task_status: String::new(),
        }
    }

    fn batch() -> ReviewReplyBatch {
        ReviewReplyBatch {
            id: "review-batch-2026-12-19-2130".into(),
            business_day: "2026-12-19".into(),
            scheduled_name: DAILY_REVIEW_BATCH.into(),
            sequence_no: 1,
        }
    }

    fn executor() -> ReviewExecutorAuthority {
        ReviewExecutorAuthority {
            executor_id: "seat-02".into(),
            expected_executor_id: "seat-02".into(),
            generation: 7,
            expected_generation: 7,
            active: true,
        }
    }

    fn review(id: &str) -> ReviewItem {
        ReviewItem {
            platform: "douyin".into(),
            merchant_subject: "merchant-a".into(),
            entity_id: "suhanghui".into(),
            review_id: id.into(),
            revision: 3,
            created_at: Some(TrustedInstant::platform(NOW - 30 * 60_000)),
            fetched_at: Some(TrustedInstant::trusted_local(NOW - 30 * 60_000)),
            sentiment: ReviewSentiment::Positive,
            state: ReviewReplyState::NotReplied,
            topics: vec!["服务".into()],
            variables: BTreeMap::new(),
            merchant_replied: false,
            follow_up_present: false,
        }
    }

    fn template(id: &str, source: ReviewTemplateSource) -> ReviewReplyTemplate {
        ReviewReplyTemplate {
            id: id.into(),
            source,
            platform: "douyin".into(),
            entity_id: "suhanghui".into(),
            topics: vec!["服务".into()],
            body: "感谢您对{{store_short}}的认可，我们会继续保持。".into(),
            required_variables: vec!["store_short".into()],
            default_variables: BTreeMap::from([("store_short".into(), "苏杭汇".into())]),
            enabled: true,
            approved_decision_id: "decision-h49".into(),
            rule_version: "3.1".into(),
        }
    }

    fn job<'a>(
        batch: &'a ReviewReplyBatch,
        context: &'a ApprovalCallContext,
        reviews: &'a [ReviewItem],
        templates: &'a [ReviewReplyTemplate],
        executor: &'a ReviewExecutorAuthority,
    ) -> ReviewReplyBatchJob<'a> {
        ReviewReplyBatchJob {
            batch,
            expected_business_day: "2026-12-19",
            context,
            reviews,
            templates,
            template_load_error: None,
            executor,
            trusted_clock: Some(TrustedClock::trusted_local(NOW)),
            now_ms: NOW,
            device_id: "store-machine-02",
        }
    }

    fn eligible_draft(result: &ReviewReplyBatchResult) -> ReviewReplyDraft {
        result
            .items
            .iter()
            .find_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            })
            .expect("expected an eligible review reply draft")
    }

    fn send_check<'a>(
        latest_review: &'a ReviewItem,
        templates: &'a [ReviewReplyTemplate],
        executor: &'a ReviewExecutorAuthority,
        now_ms: u64,
    ) -> ReviewSendCheck<'a> {
        ReviewSendCheck {
            latest_review,
            templates,
            template_load_error: None,
            executor,
            now_ms,
        }
    }

    fn prepared_draft(
        review_id: &str,
    ) -> (
        Vec<ApprovalGrant>,
        Vec<ApprovalActionRecord>,
        Vec<ApprovalEvent>,
        Vec<ReviewItem>,
        Vec<ReviewReplyTemplate>,
        ReviewReplyDraft,
    ) {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review(review_id)];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        (
            grants,
            actions,
            events,
            reviews,
            templates,
            eligible_draft(&result),
        )
    }

    fn legacy_entry(
        draft: &ReviewReplyDraft,
        state: LegacyReviewReplyState,
    ) -> LegacyReviewReplyEntry {
        LegacyReviewReplyEntry {
            key: format!("sha256:{}", draft.dedupe_key),
            review: LegacyReviewIdentity {
                platform: draft.platform.clone(),
                merchant_subject: draft.merchant_subject.clone(),
                entity_id: draft.entity_id.clone(),
                review_id: draft.review_id.clone(),
                revision: Some(draft.revision),
            },
            final_text: draft.body.clone(),
            state,
            reserved_at_ms: Some(draft.reserved_at_ms.saturating_sub(1_000)),
            evidence: BTreeMap::from([(
                "platform_reply_id".into(),
                "legacy-reply-1".into(),
            )]),
            updated_at_ms: Some(draft.reserved_at_ms + 1_000),
        }
    }

    #[test]
    fn offline_store_template_reserves_one_authorized_reply_and_replay_only_rechecks() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-1")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let job = job(&batch, &context, &reviews, &templates, &executor);

        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job,
        );
        let draft = eligible_draft(&result);
        assert_eq!(
            draft.dedupe_key,
            "douyin|merchant-a|suhanghui|review-1"
        );
        assert_eq!(draft.revision, 3);
        assert_eq!(draft.template_id, "tpl-service");
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);
        assert!(preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 1)
        )
        .allow);

        let replay_job = ReviewReplyBatchJob {
            device_id: "windows-backup",
            now_ms: NOW + 61_000,
            ..job
        };
        let replay = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &replay_job,
        );
        assert!(matches!(
            replay.items[0],
            ReviewReplyItemOutcome::Recheck { ref code, .. }
                if code == "existing_unresolved_action"
        ));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn approved_fallback_is_used_only_when_no_platform_template_matches() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut item = review("review-fallback");
        item.topics = vec!["环境".into()];
        let templates = vec![
            template("tpl-service", ReviewTemplateSource::PlatformTemplate),
            ReviewReplyTemplate {
                id: "fallback-approved".into(),
                source: ReviewTemplateSource::ApprovedFallback,
                topics: vec!["环境".into()],
                body: "谢谢反馈，已转门店继续核对。".into(),
                required_variables: Vec::new(),
                ..template("fallback-approved", ReviewTemplateSource::ApprovedFallback)
            },
        ];
        let reviews = vec![item];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        assert_eq!(draft.template_id, "fallback-approved");
        assert_eq!(draft.template_source, ReviewTemplateSource::ApprovedFallback);
    }

    #[test]
    fn unavailable_missing_or_unresolved_template_holds_without_consuming_authorization() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut no_match = review("review-no-template");
        no_match.topics = vec!["无匹配".into()];
        let reviews = vec![no_match, review("review-no-var")];
        let templates = vec![
            ReviewReplyTemplate {
                topics: vec!["出品".into()],
                ..template("tpl-other", ReviewTemplateSource::PlatformTemplate)
            },
            ReviewReplyTemplate {
                id: "tpl-missing-var".into(),
                required_variables: vec!["missing_value".into()],
                default_variables: BTreeMap::new(),
                ..template("tpl-missing-var", ReviewTemplateSource::PlatformTemplate)
            },
        ];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "template_missing"
        ));
        assert!(matches!(
            result.items[1],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "template_render_failed"
        ));
        assert_eq!(grants[0].used_actions, 0);
        assert!(actions.is_empty());
    }

    #[test]
    fn manual_negative_followup_and_batch_gate_never_send() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut bad_batch = batch();
        bad_batch.sequence_no = 2;
        let context = context();
        let executor = executor();
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let reviews = vec![review("review-batch-gate")];
        let held = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&bad_batch, &context, &reviews, &templates, &executor),
        );
        assert!(matches!(
            held.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "not_single_batch"
        ));

        let batch = batch();
        let mut manual = review("review-manual");
        manual.merchant_replied = true;
        let mut negative = review("review-negative");
        negative.sentiment = ReviewSentiment::Negative;
        let mut followup = review("review-followup");
        followup.follow_up_present = true;
        let reviews = vec![manual, negative, followup];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Skipped { ref code, .. } if code == "manual_reply"
        ));
        assert!(matches!(
            result.items[1],
            ReviewReplyItemOutcome::InternalAlert { .. }
        ));
        assert!(matches!(
            result.items[2],
            ReviewReplyItemOutcome::Recheck { ref code, .. } if code == "revision_changed"
        ));
        assert_eq!(grants[0].used_actions, 0);
        assert!(actions.is_empty());
    }

    #[test]
    fn preflight_blocks_revocation_manual_reply_and_revision_change() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-preflight")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);

        grants[0].status = ApprovalGrantStatus::Revoked;
        let revoked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 1),
        );
        assert!(!revoked.allow);
        assert_eq!(revoked.code, "authorization_revoked");

        grants[0].status = ApprovalGrantStatus::Active;
        let mut manual = reviews[0].clone();
        manual.merchant_replied = true;
        let manual = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&manual, &templates, &executor, NOW + 2),
        );
        assert!(!manual.allow);
        assert_eq!(manual.code, "manual_reply");

        let mut changed = reviews[0].clone();
        changed.revision = 4;
        let changed = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&changed, &templates, &executor, NOW + 3),
        );
        assert!(!changed.allow);
        assert!(changed.must_recheck);
        assert_eq!(changed.code, "latest_revision_changed");

        let mut late_fetch = reviews[0].clone();
        late_fetch.fetched_at = Some(TrustedInstant::trusted_local(NOW + 1_000));
        let late_fetch = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&late_fetch, &templates, &executor, NOW + 4),
        );
        assert!(!late_fetch.allow);
        assert!(!late_fetch.must_recheck);
        assert_eq!(late_fetch.code, "next_business_day");
    }

    #[test]
    fn catalog_failure_executor_change_and_compensation_promise_all_hold() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-no-catalog"), review("review-compensation")];
        let templates = vec![
            template("tpl-service", ReviewTemplateSource::PlatformTemplate),
            ReviewReplyTemplate {
                id: "tpl-compensation".into(),
                body: "给您申请退款作为补偿。".into(),
                required_variables: Vec::new(),
                ..template("tpl-compensation", ReviewTemplateSource::PlatformTemplate)
            },
        ];
        let mut unavailable = job(&batch, &context, &reviews, &templates, &executor);
        unavailable.template_load_error = Some("本地模板索引读取失败");
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &unavailable,
        );
        assert!(result.items.iter().all(|item| matches!(
            item,
            ReviewReplyItemOutcome::Held { code, .. } if code == "template_catalog_unavailable"
        )));

        let mut wrong_executor = executor.clone();
        wrong_executor.executor_id = "windows-backup".into();
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &wrong_executor),
        );
        assert!(result.items.iter().all(|item| matches!(
            item,
            ReviewReplyItemOutcome::Held { code, .. } if code == "executor_not_current"
        )));

        let mut compensation = review("review-compensation");
        compensation.topics = vec!["补偿".into()];
        let templates = vec![ReviewReplyTemplate {
            topics: vec!["补偿".into()],
            body: "给您申请退款作为补偿。".into(),
            required_variables: Vec::new(),
            ..template("tpl-compensation", ReviewTemplateSource::PlatformTemplate)
        }];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &[compensation], &templates, &executor),
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "compensation_promise"
        ));
        assert_eq!(grants[0].used_actions, 0);
        assert!(actions.is_empty());
    }

    #[test]
    fn unknown_result_is_recheck_only_and_never_authorizes_resubmit() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-unknown")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        let post = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "提交后页面超时".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        )
        .expect("finalize unknown result");
        assert_eq!(post.status, ReviewSubmissionStatus::ResultUnknown);
        assert!(post.must_recheck);
        assert!(!post.may_resubmit);
        assert_eq!(actions[0].status, ApprovalActionStatus::ResultUnknown);

        let preflight = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 61_000),
        );
        assert!(!preflight.allow);
        assert!(preflight.must_recheck);

        let replay_job = ReviewReplyBatchJob {
            device_id: "windows-backup",
            now_ms: NOW + 61_000,
            ..job(&batch, &context, &reviews, &templates, &executor)
        };
        let replay = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &replay_job,
        );
        assert!(matches!(
            replay.items[0],
            ReviewReplyItemOutcome::Recheck { ref code, .. }
                if code == "existing_unresolved_action"
        ));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn readonly_recheck_budget_survives_restart_then_stops_automatic_rechecks() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-bounded-recheck");
        let executor = executor();
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "提交后页面超时".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        )
        .expect("initial unknown result");
        assert_eq!(actions[0].unknown_rechecks, 0);
        assert!(unknown_write_recheck_budget(&actions[0]).automatic_recheck_allowed);

        let mut actions: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions).expect("serialize actions"),
        )
        .expect("restore actions");
        let mut events: Vec<ApprovalEvent> = serde_json::from_str(
            &serde_json::to_string(&events).expect("serialize events"),
        )
        .expect("restore events");
        let draft: ReviewReplyDraft = serde_json::from_str(
            &serde_json::to_string(&draft).expect("serialize draft"),
        )
        .expect("restore draft");
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::RecheckOnly { .. }
        ));

        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "第一次只读补查仍超时".into(),
            },
            NOW + 2_000,
            "store-machine-02",
        )
        .expect("first readonly recheck outcome");
        let first = unknown_write_recheck_budget(&actions[0]);
        assert_eq!(first.used, 1);
        assert_eq!(first.remaining, 1);
        assert!(first.automatic_recheck_allowed);

        let batch = batch();
        let context = context();
        let preview = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[],
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let decisions = review_send_gate_from_preview(&preview);
        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].code, "result_unknown");
        assert_eq!(review_send_gate_rechecks(&decisions).len(), 1);

        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "第二次只读补查仍超时".into(),
            },
            NOW + 3_000,
            "store-machine-02",
        )
        .expect("second readonly recheck outcome");
        let exhausted = unknown_write_recheck_budget(&actions[0]);
        assert_eq!(exhausted.used, 2);
        assert_eq!(exhausted.remaining, 0);
        assert!(!exhausted.automatic_recheck_allowed);

        let preview = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[],
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let decisions = review_send_gate_from_preview(&preview);
        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].code, "recheck_budget_exhausted");
        assert!(decisions[0].must_recheck);
        assert!(decisions[0].resend_blocked);
        assert!(review_send_gate_rechecks(&decisions).is_empty());
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 4_000),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "result_unknown");
        assert_eq!(actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);

        let settled = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::Displayed {
                platform_reply_id: "manual-readback-displayed".into(),
            },
            NOW + 5_000,
            "store-machine-02",
        )
        .expect("terminal readback still settles after budget exhaustion");
        assert_eq!(settled.status, ReviewSubmissionStatus::Displayed);
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::DoNotSend { .. }
        ));
    }

    #[test]
    fn readonly_recheck_budget_also_bounds_unknown_action_without_persisted_draft() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-bounded-no-draft");
        let executor = executor();
        for (round, at) in [(0, NOW + 1_000), (1, NOW + 2_000), (2, NOW + 3_000)] {
            finalize_review_reply_submission(
                &mut actions,
                &mut events,
                &draft,
                ReviewSendObservation::ResultUnknown {
                    reason: format!("第 {round} 次回执不明"),
                },
                at,
                "store-machine-02",
            )
            .expect("unknown outcome");
        }
        assert_eq!(actions[0].unknown_rechecks, 2);

        let batch = batch();
        let context = context();
        let preview = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &[],
            &[],
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let decisions = review_send_gate_from_preview(&preview);
        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].code, "recheck_budget_exhausted");
        assert!(decisions[0].must_recheck);
        assert!(decisions[0].resend_blocked);
        assert!(review_send_gate_rechecks(&decisions).is_empty());
    }

    #[test]
    fn platform_receipt_states_are_recorded_separately_without_resubmit() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-accepted")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        let accepted = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::PlatformAccepted {
                platform_reply_id: "platform-reply-1".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        )
        .expect("accepted receipt");
        assert_eq!(accepted.status, ReviewSubmissionStatus::PlatformAccepted);
        assert!(!accepted.must_recheck);
        assert!(!accepted.may_resubmit);
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
    }

    #[test]
    fn beijing_2130_cutoff_uses_platform_created_and_trusted_fetched_times() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];

        let mut before = review("review-before-2130");
        before.created_at = Some(TrustedInstant::platform(NOW - 1_000));
        before.fetched_at = Some(TrustedInstant::trusted_local(NOW - 1_000));

        let mut exact = review("review-exact-2130");
        exact.created_at = Some(TrustedInstant::platform(NOW));
        exact.fetched_at = Some(TrustedInstant::trusted_local(NOW));

        let mut fetched_after = review("review-fetched-after-2130");
        fetched_after.created_at = Some(TrustedInstant::platform(NOW - 1_000));
        fetched_after.fetched_at = Some(TrustedInstant::trusted_local(NOW + 1_000));

        let mut yesterday_leftover = review("review-yesterday-leftover");
        yesterday_leftover.created_at = Some(TrustedInstant::normalized_platform(
            NOW - (25 * 3_600_000 + 30 * 60_000),
        ));
        yesterday_leftover.fetched_at = Some(TrustedInstant::trusted_local(NOW - 3_600_000));

        let mut unknown_time = review("review-time-unknown");
        unknown_time.created_at = None;
        unknown_time.fetched_at = Some(TrustedInstant::trusted_local(NOW - 1_000));

        let reviews = vec![
            before,
            exact,
            fetched_after,
            yesterday_leftover,
            unknown_time,
        ];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );

        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Eligible { ref draft }
                if draft.review_id == "review-before-2130"
        ));
        assert!(matches!(
            result.items[1],
            ReviewReplyItemOutcome::Deferred { ref code, .. } if code == "next_business_day"
        ));
        assert!(matches!(
            result.items[2],
            ReviewReplyItemOutcome::Deferred { ref code, .. } if code == "next_business_day"
        ));
        assert!(matches!(
            result.items[3],
            ReviewReplyItemOutcome::Eligible { ref draft }
                if draft.review_id == "review-yesterday-leftover"
        ));
        assert!(matches!(
            result.items[4],
            ReviewReplyItemOutcome::Recheck { ref code, .. } if code == "review_time_unknown"
        ));
        assert_eq!(grants[0].used_actions, 2);
        assert_eq!(actions.len(), 2);
    }

    #[test]
    fn trusted_clock_gates_before_cutoff_unknown_time_and_missed_whole_batch() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-clock")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];

        let mut before_cutoff = job(&batch, &context, &reviews, &templates, &executor);
        before_cutoff.trusted_clock = Some(TrustedClock::trusted_local(NOW - 1_000));
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &before_cutoff,
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "batch_not_due"
        ));

        let mut no_clock = job(&batch, &context, &reviews, &templates, &executor);
        no_clock.trusted_clock = None;
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &no_clock,
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "trusted_time_unknown"
        ));

        let mut missed = job(&batch, &context, &reviews, &templates, &executor);
        missed.trusted_clock = Some(TrustedClock::trusted_local(NOW + 12 * 3_600_000));
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &missed,
        );
        assert!(matches!(
            result.items[0],
            ReviewReplyItemOutcome::Held { ref code, .. } if code == "missed_batch"
        ));

        assert_eq!(grants[0].used_actions, 0);
        assert!(actions.is_empty());
    }

    #[test]
    fn cross_end_same_batch_replay_never_resends_after_terminal_receipt() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-cross-end")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::Displayed {
                platform_reply_id: "platform-reply-cross-end".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        )
        .expect("displayed receipt");

        let mut replay_job = job(&batch, &context, &reviews, &templates, &executor);
        replay_job.device_id = "windows-backup";
        replay_job.now_ms = NOW + 2_000;
        let replay = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &replay_job,
        );
        assert!(matches!(
            replay.items[0],
            ReviewReplyItemOutcome::Skipped { ref code, .. } if code == "already_submitted"
        ));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn preflight_blocks_same_grant_scope_shrink_usage_regression_and_generation_switch() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-grant-drift")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        assert_eq!(draft.grant_used_actions_at_reserve, 1);

        let mut shrunk = grants.clone();
        shrunk[0].tools.clear();
        let blocked = preflight_review_reply_send(
            &shrunk,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 1),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "grant_scope_changed");

        let mut shrunk = grants.clone();
        shrunk[0].resources.clear();
        let blocked = preflight_review_reply_send(
            &shrunk,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 2),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "grant_scope_changed");

        let mut shrunk = grants.clone();
        shrunk[0].actions.clear();
        let blocked = preflight_review_reply_send(
            &shrunk,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 3),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "grant_scope_changed");

        let mut shrunk = grants.clone();
        shrunk[0].max_actions = 0;
        let blocked = preflight_review_reply_send(
            &shrunk,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 4),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "grant_scope_changed");

        let mut unscoped = grants.clone();
        unscoped[0].seat_id.clear();
        unscoped[0].store_id.clear();
        unscoped[0].platform.clear();
        let blocked = preflight_review_reply_send(
            &unscoped,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 5),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "grant_scope_changed");

        let mut regressed = grants.clone();
        regressed[0].used_actions = 0;
        let blocked = preflight_review_reply_send(
            &regressed,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 6),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "grant_usage_regressed");

        let mut next_generation = executor.clone();
        next_generation.generation = 8;
        next_generation.expected_generation = 8;
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &next_generation, NOW + 7),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "executor_changed");
    }

    #[test]
    fn preflight_blocks_template_and_variable_updates_after_reservation() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-template-drift")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);

        let mut changed_template = templates.clone();
        changed_template[0].body = "感谢您对{{store_short}}的认可。".into();
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &changed_template, &executor, NOW + 1),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "template_changed");

        let mut changed_variable = reviews[0].clone();
        changed_variable
            .variables
            .insert("store_short".into(), "另一门店".into());
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&changed_variable, &templates, &executor, NOW + 2),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "template_variables_changed");

        let mut no_catalog = send_check(&reviews[0], &templates, &executor, NOW + 3);
        no_catalog.template_load_error = Some("模板索引被清空");
        let blocked = preflight_review_reply_send(&grants, &actions, &draft, no_catalog);
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "template_catalog_unavailable");

        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &[], &executor, NOW + 4),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "template_missing");

        let mut tampered = draft.clone();
        tampered.body = "恢复出的旧文本被改动".into();
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &tampered,
            send_check(&reviews[0], &templates, &executor, NOW + 5),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "draft_body_changed");
    }

    #[test]
    fn restored_records_require_preflight_and_unknown_cross_day_only_rechecks() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-restart")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);

        let restored_grants: Vec<ApprovalGrant> = serde_json::from_str(
            &serde_json::to_string(&grants).expect("serialize grants"),
        )
        .expect("restore grants");
        let restored_actions: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions).expect("serialize actions"),
        )
        .expect("restore actions");
        let restored_draft: ReviewReplyDraft = serde_json::from_str(
            &serde_json::to_string(&draft).expect("serialize draft"),
        )
        .expect("restore draft");
        match recover_review_reply_action(&restored_actions, &restored_draft.dedupe_key) {
            ReviewRecoveryDecision::PreflightRequired {
                action_key,
                grant_id,
                dedupe_key,
                ..
            } => {
                assert_eq!(action_key, draft.action_key);
                assert_eq!(grant_id, draft.grant_id);
                assert_eq!(dedupe_key, draft.dedupe_key);
            }
            other => panic!("reserved action should require preflight: {other:?}"),
        }
        assert!(preflight_review_reply_send(
            &restored_grants,
            &restored_actions,
            &restored_draft,
            send_check(&reviews[0], &templates, &executor, NOW + 1)
        )
        .allow);

        let mut mismatched = restored_actions.clone();
        mismatched[0].platform = "meituan".into();
        let blocked = preflight_review_reply_send(
            &restored_grants,
            &mismatched,
            &restored_draft,
            send_check(&reviews[0], &templates, &executor, NOW + 2),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "reservation_mismatch");

        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "跨日恢复前未拿到平台回执".into(),
            },
            NOW + 2_000,
            "store-machine-02",
        )
        .expect("unknown observation");
        let next_day_actions = actions.clone();
        match recover_review_reply_action(&next_day_actions, &draft.dedupe_key) {
            ReviewRecoveryDecision::RecheckOnly {
                action_key,
                dedupe_key,
                ..
            } => {
                assert_eq!(action_key, draft.action_key);
                assert_eq!(dedupe_key, draft.dedupe_key);
            }
            other => panic!("unknown cross-day action must be recheck only: {other:?}"),
        }
        let blocked = preflight_review_reply_send(
            &grants,
            &next_day_actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 12 * 3_600_000),
        );
        assert!(!blocked.allow);
        assert!(blocked.must_recheck);
        assert_eq!(blocked.code, "result_unknown");

        let mut manual = reviews[0].clone();
        manual.merchant_replied = true;
        let blocked = preflight_review_reply_send(
            &restored_grants,
            &restored_actions,
            &restored_draft,
            send_check(&manual, &templates, &executor, NOW + 12 * 3_600_000),
        );
        assert!(!blocked.allow);
        assert!(!blocked.must_recheck);
        assert_eq!(blocked.code, "manual_reply");
    }

    #[test]
    fn legacy_displayed_reconciles_matching_action_and_ignores_foreign_review() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-legacy-displayed");
        let executor = executor();
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);

        let mut foreign = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        foreign.review.entity_id = "other-store".into();
        assert!(matches!(
            reconcile_legacy_review_reply(&foreign, &draft),
            LegacyReviewReconcile::Ignore { ref code, .. } if code == "foreign_review"
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);

        let entry = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        let observation = match reconcile_legacy_review_reply(&entry, &draft) {
            LegacyReviewReconcile::ApplyObservation {
                observation,
                code,
                ..
            } => {
                assert_eq!(code, "legacy_displayed");
                *observation
            }
            other => panic!("displayed legacy entry should reconcile: {other:?}"),
        };
        let post = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            observation,
            NOW + 2_000,
            "store-machine-02",
        )
        .expect("legacy displayed settlement");
        assert_eq!(post.status, ReviewSubmissionStatus::Displayed);
        assert!(!post.may_resubmit);
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 3_000),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "already_submitted");

        let mut old_displayed = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        old_displayed.updated_at_ms = Some(draft.reserved_at_ms.saturating_sub(1));
        match reconcile_legacy_review_reply(&old_displayed, &draft) {
            LegacyReviewReconcile::ApplyObservation {
                observation,
                code,
                ..
            } => {
                assert_eq!(code, "legacy_already_processed");
                assert!(matches!(
                    *observation,
                    ReviewSendObservation::AlreadyProcessed { .. }
                ));
            }
            other => panic!("old displayed entry should map to already processed: {other:?}"),
        }
    }

    #[test]
    fn legacy_incomplete_foreign_revision_and_text_never_settle_current_action() {
        let (_grants, actions, _events, _reviews, _templates, draft) =
            prepared_draft("review-legacy-incomplete");
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);

        let mut missing_identity = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        missing_identity.review.entity_id.clear();
        assert!(matches!(
            reconcile_legacy_review_reply(&missing_identity, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_history_incomplete"
        ));

        let mut missing_revision = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        missing_revision.review.revision = None;
        assert!(matches!(
            reconcile_legacy_review_reply(&missing_revision, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_history_incomplete"
        ));

        let mut missing_time = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        missing_time.updated_at_ms = None;
        assert!(matches!(
            reconcile_legacy_review_reply(&missing_time, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_history_incomplete"
        ));

        let mut inconsistent = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        inconsistent.reserved_at_ms = Some(draft.reserved_at_ms + 2_000);
        assert!(matches!(
            reconcile_legacy_review_reply(&inconsistent, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_history_inconsistent"
        ));

        let mut cross_day_revision = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        cross_day_revision.review.revision = Some(draft.revision + 1);
        assert!(matches!(
            reconcile_legacy_review_reply(&cross_day_revision, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_revision_changed"
        ));

        let mut changed_text = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        changed_text.final_text = "另一个版本的回复".into();
        assert!(matches!(
            reconcile_legacy_review_reply(&changed_text, &draft),
            LegacyReviewReconcile::RecheckOnly { ref code, .. }
                if code == "legacy_final_text_changed"
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);
    }

    #[test]
    fn legacy_unknown_and_blocked_states_never_authorize_resend() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-legacy-unknown");
        let executor = executor();
        let unknown = legacy_entry(&draft, LegacyReviewReplyState::SubmissionUnknown);
        let observation = match reconcile_legacy_review_reply(&unknown, &draft) {
            LegacyReviewReconcile::ApplyObservation {
                observation,
                code,
                ..
            } => {
                assert_eq!(code, "legacy_unknown");
                *observation
            }
            other => panic!("unknown legacy entry should map to recheck observation: {other:?}"),
        };
        let post = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            observation,
            NOW + 2_000,
            "store-machine-02",
        )
        .expect("legacy unknown settlement");
        assert_eq!(post.status, ReviewSubmissionStatus::ResultUnknown);
        assert!(post.must_recheck);
        assert!(!post.may_resubmit);
        assert_eq!(actions[0].status, ApprovalActionStatus::ResultUnknown);
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::RecheckOnly { .. }
        ));
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 3_000),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "result_unknown");

        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-legacy-blocked");
        let blocked_entry = legacy_entry(&draft, LegacyReviewReplyState::Blocked);
        let observation = match reconcile_legacy_review_reply(&blocked_entry, &draft) {
            LegacyReviewReconcile::ApplyObservation {
                observation,
                code,
                ..
            } => {
                assert_eq!(code, "legacy_blocked");
                *observation
            }
            other => panic!("blocked legacy entry should map to failed terminal: {other:?}"),
        };
        let post = finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            observation,
            NOW + 4_000,
            "store-machine-02",
        )
        .expect("legacy blocked settlement");
        assert_eq!(post.status, ReviewSubmissionStatus::Failed);
        assert!(!post.may_resubmit);
        assert_eq!(actions[0].status, ApprovalActionStatus::Failed);
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::DoNotSend { ref code, .. } if code == "platform_failed"
        ));
        let blocked = preflight_review_reply_send(
            &grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 5_000),
        );
        assert!(!blocked.allow);
        assert_eq!(blocked.code, "platform_failed");
    }

    #[test]
    fn read_only_preview_prepares_draft_and_reentry_has_no_side_effects() {
        let grants = vec![grant()];
        let actions = Vec::new();
        let events = Vec::new();
        let drafts = Vec::new();
        let legacy = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-preview-new")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let job = job(&batch, &context, &reviews, &templates, &executor);

        let first = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &legacy, &job,
        );
        let second = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &legacy, &job,
        );
        assert_eq!(first, second);
        assert!(matches!(
            first.items[0],
            ReviewReplyPreviewItem {
                source: ReviewPreviewSource::BatchEvaluation,
                disposition: ReviewPreviewDisposition::Prepared,
                ref code,
                ..
            } if code == "prepared"
        ));
        assert!(first.items[0].draft_ref.is_some());
        assert_eq!(grants[0].used_actions, 0);
        assert!(actions.is_empty());
        assert!(events.is_empty());
    }

    #[test]
    fn preview_preflights_existing_draft_and_blocks_revoked_or_missing_inputs() {
        let (mut grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-preview-existing");
        let batch = batch();
        let context = context();
        let executor = executor();
        let current_job = job(&batch, &context, &reviews, &templates, &executor);
        let drafts = vec![draft.clone()];

        let preview = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &[], &current_job,
        );
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::ExistingDraft
                && item.disposition == ReviewPreviewDisposition::PreflightPassed
                && item.code == "allowed"
        }));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);

        grants[0].status = ApprovalGrantStatus::Revoked;
        let preview = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &[], &current_job,
        );
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::ExistingDraft
                && item.disposition == ReviewPreviewDisposition::Blocked
                && item.code == "authorization_revoked"
        }));
        assert_eq!(actions.len(), 1);

        grants[0].status = ApprovalGrantStatus::Active;
        let other_reviews = vec![review("review-not-in-latest-snapshot")];
        let missing_job = job(&batch, &context, &other_reviews, &templates, &executor);
        let preview = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &[], &missing_job,
        );
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::ExistingDraft
                && item.disposition == ReviewPreviewDisposition::NeedsRecheck
                && item.code == "latest_review_missing"
        }));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn preview_classifies_legacy_displayed_unknown_blocked_foreign_and_incomplete() {
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-preview-legacy");
        let batch = batch();
        let context = context();
        let executor = executor();
        let job = job(&batch, &context, &reviews, &templates, &executor);
        let drafts = vec![draft.clone()];

        let displayed = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        let mut unknown = legacy_entry(&draft, LegacyReviewReplyState::SubmissionUnknown);
        unknown.key = "sha256:unknown".into();
        unknown.updated_at_ms = Some(draft.reserved_at_ms + 5_000);
        let mut blocked = legacy_entry(&draft, LegacyReviewReplyState::Blocked);
        blocked.key = "sha256:blocked".into();
        blocked.updated_at_ms = Some(draft.reserved_at_ms + 9_000);
        let mut foreign = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        foreign.review.entity_id = "other-store".into();
        foreign.key = "sha256:foreign".into();
        let mut incomplete = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        incomplete.review.entity_id.clear();
        incomplete.key = "sha256:incomplete".into();
        let legacy = vec![displayed, unknown, blocked, foreign, incomplete];

        let preview = preview_review_reply_pipeline(
            &grants, &actions, &events, &drafts, &legacy, &job,
        );
        let current_items: Vec<&ReviewReplyPreviewItem> = preview
            .items
            .iter()
            .filter(|item| {
                item.source == ReviewPreviewSource::LegacyLedger
                    && item.dedupe_key == draft.dedupe_key
            })
            .collect();
        assert_eq!(current_items.len(), 1);
        let current = current_items[0];
        assert_eq!(current.disposition, ReviewPreviewDisposition::Displayed);
        assert_eq!(current.code, "legacy_displayed");
        assert_eq!(current.observation, Some(ReviewSubmissionStatus::Displayed));
        assert!(current.final_display);
        assert!(current.resend_blocked);
        assert!(!current.must_recheck);
        assert!(current
            .evidence_ref
            .as_deref()
            .is_some_and(|value| value.starts_with("legacy-evidence:")));
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::LegacyLedger
                && item.disposition == ReviewPreviewDisposition::Ignored
                && item.code == "foreign_review"
        }));
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::LegacyLedger
                && item.disposition == ReviewPreviewDisposition::NeedsRecheck
                && item.code == "legacy_history_incomplete"
        }));
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0].status, ApprovalActionStatus::Reserved);

        let mut cross_day = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        cross_day.review.revision = Some(draft.revision + 1);
        cross_day.key = "sha256:cross-day".into();
        let preview = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &drafts,
            &[cross_day],
            &job,
        );
        assert!(preview.items.iter().any(|item| {
            item.source == ReviewPreviewSource::LegacyLedger
                && item.disposition == ReviewPreviewDisposition::NeedsRecheck
                && item.code == "legacy_revision_changed"
        }));
    }

    #[test]
    fn preview_distinguishes_platform_receipts_and_blocks_resend_without_display() {
        fn item_for_observation(
            review_id: &str,
            observation: ReviewSendObservation,
        ) -> ReviewReplyPreviewItem {
            let (grants, mut actions, mut events, reviews, templates, draft) =
                prepared_draft(review_id);
            finalize_review_reply_submission(
                &mut actions,
                &mut events,
                &draft,
                observation,
                NOW + 1_000,
                "store-machine-02",
            )
            .expect("preview platform observation");
            let batch = batch();
            let context = context();
            let executor = executor();
            let job = job(&batch, &context, &reviews, &templates, &executor);
            let preview = preview_review_reply_pipeline(
                &grants,
                &actions,
                &events,
                &[draft],
                &[],
                &job,
            );
            preview
                .items
                .into_iter()
                .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
                .expect("existing draft preview item")
        }

        let accepted = item_for_observation(
            "review-preview-accepted",
            ReviewSendObservation::PlatformAccepted {
                platform_reply_id: "reply-accepted".into(),
            },
        );
        assert_eq!(accepted.disposition, ReviewPreviewDisposition::PlatformAccepted);
        assert_eq!(
            accepted.observation,
            Some(ReviewSubmissionStatus::PlatformAccepted)
        );
        assert!(accepted.must_recheck);
        assert!(accepted.resend_blocked);
        assert!(!accepted.final_display);

        let under_review = item_for_observation(
            "review-preview-under-review",
            ReviewSendObservation::PlatformUnderReview {
                platform_reply_id: "reply-under-review".into(),
            },
        );
        assert_eq!(
            under_review.disposition,
            ReviewPreviewDisposition::PlatformUnderReview
        );
        assert_eq!(
            under_review.observation,
            Some(ReviewSubmissionStatus::PlatformUnderReview)
        );
        assert!(under_review.must_recheck);
        assert!(under_review.resend_blocked);
        assert!(!under_review.final_display);

        let manual = item_for_observation(
            "review-preview-manual",
            ReviewSendObservation::ManuallyReplied {
                platform_reply_id: "reply-manual".into(),
            },
        );
        assert_eq!(manual.disposition, ReviewPreviewDisposition::ManuallyReplied);
        assert_eq!(
            manual.observation,
            Some(ReviewSubmissionStatus::ManuallyReplied)
        );
        assert!(!manual.must_recheck);
        assert!(manual.resend_blocked);
        assert!(!manual.final_display);

        let displayed = item_for_observation(
            "review-preview-displayed",
            ReviewSendObservation::Displayed {
                platform_reply_id: "reply-displayed".into(),
            },
        );
        assert_eq!(displayed.disposition, ReviewPreviewDisposition::Displayed);
        assert_eq!(
            displayed.observation,
            Some(ReviewSubmissionStatus::Displayed)
        );
        assert!(!displayed.must_recheck);
        assert!(displayed.resend_blocked);
        assert!(displayed.final_display);
    }


    /// Run the read-only preview on explicit copies of fictional fixture
    /// state; the fixture itself is never passed mutably to the preview.
    fn preview_copies(fixture: &ReviewReplyPreviewFixture) -> ReviewReplyPreviewResult {
        preview_review_reply_pipeline(
            &fixture.grants.clone(),
            &fixture.actions.clone(),
            &fixture.events.clone(),
            &fixture.drafts.clone(),
            &fixture.legacy_entries.clone(),
            &fixture.job(),
        )
    }

    fn fixture_state(fixture: &ReviewReplyPreviewFixture) -> (String, String, String) {
        (
            serde_json::to_string(&fixture.grants).expect("grants json"),
            serde_json::to_string(&fixture.actions).expect("actions json"),
            serde_json::to_string(&fixture.events).expect("events json"),
        )
    }

    #[test]
    fn fictional_fixture_is_desensitized_and_preview_touches_only_copies() {
        let fixture = fictional_review_reply_preview_fixture(NOW);
        assert!(fixture.grants[0].id.starts_with("fictional-"));
        assert!(fixture.drafts[0]
            .dedupe_key
            .starts_with("fictional-platform|fictional-merchant|fictional-store|"));
        assert!(fixture.grants[0].external_send_allowed);
        assert!(!fixture.grants[0].publish_allowed);
        assert_eq!(fixture.drafts.len(), 1);
        assert_eq!(fixture.actions.len(), 1);
        assert_eq!(fixture.actions[0].status, ApprovalActionStatus::Reserved);

        let before = fixture_state(&fixture);
        let preview = preview_copies(&fixture);
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::PreflightPassed);
        assert!(item.draft_ref.is_some());

        let serialized = serde_json::to_string(&preview).expect("preview json");
        assert!(!serialized.contains(&fixture.drafts[0].body));
        assert!(!serialized.contains("虚构门店"));
        assert_eq!(fixture_state(&fixture), before);
    }

    #[test]
    fn preview_contract_without_send_permission_only_simulates() {
        let mut fixture = fictional_review_reply_preview_fixture(NOW);
        fixture.grants[0].external_send_allowed = false;
        let before = fixture_state(&fixture);
        let preview = preview_copies(&fixture);
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::Blocked);
        assert_eq!(item.code, "authorization_revoked");
        assert!(item.resend_blocked);
        assert!(!item.final_display);
        assert!(preview.items.iter().all(|item| {
            item.disposition != ReviewPreviewDisposition::PreflightPassed
                && item.disposition != ReviewPreviewDisposition::Prepared
                && !item.final_display
        }));
        assert_eq!(fixture_state(&fixture), before);
    }

    #[test]
    fn preview_contract_business_authorization_still_only_simulates() {
        let fixture = fictional_review_reply_preview_fixture(NOW);
        assert!(fixture.grants[0].external_send_allowed);
        let before = fixture_state(&fixture);
        let first = preview_copies(&fixture);
        let second = preview_copies(&fixture);
        assert_eq!(
            serde_json::to_string(&first).expect("first json"),
            serde_json::to_string(&second).expect("second json")
        );
        let item = first
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::PreflightPassed);
        assert_eq!(fixture_state(&fixture), before);
        assert_eq!(fixture.grants[0].used_actions, 1);
        assert_eq!(fixture.actions.len(), 1);
        assert!(fixture
            .actions
            .iter()
            .all(|action| action.status == ApprovalActionStatus::Reserved));
    }

    #[test]
    fn preview_contract_publish_authorization_is_not_applicable() {
        // Flipping publish_allowed widens nothing: the reservation scope
        // fingerprint no longer matches, so the draft cannot pass preflight.
        let mut fixture = fictional_review_reply_preview_fixture(NOW);
        fixture.grants[0].publish_allowed = true;
        let preview = preview_copies(&fixture);
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.code, "grant_scope_changed");
        assert_ne!(item.disposition, ReviewPreviewDisposition::PreflightPassed);
        assert!(item.resend_blocked);

        // A publish-only grant can neither prepare nor reserve a review reply.
        let mut publish_only = fictional_review_reply_preview_fixture(NOW);
        publish_only.grants[0].tools = vec!["publish".into()];
        publish_only.grants[0].actions = vec!["publish".into()];
        publish_only.grants[0].resources =
            vec!["publish:fictional-platform:fictional-store".into()];
        publish_only.grants[0].external_send_allowed = false;
        publish_only.grants[0].publish_allowed = true;
        publish_only.grants[0].used_actions = 0;
        publish_only.drafts.clear();
        publish_only.actions.clear();
        publish_only.events.clear();
        let before = fixture_state(&publish_only);
        let preview = preview_copies(&publish_only);
        assert!(preview.items.iter().all(|item| {
            item.disposition != ReviewPreviewDisposition::Prepared
                && item.disposition != ReviewPreviewDisposition::PreflightPassed
                && !item.final_display
        }));
        assert!(preview
            .items
            .iter()
            .any(|item| item.disposition == ReviewPreviewDisposition::Blocked));
        assert_eq!(fixture_state(&publish_only), before);
        assert!(publish_only.actions.is_empty());
    }

    #[test]
    fn preview_contract_fictional_states_cover_revoked_accepted_displayed_unknown() {
        // Revoked authorization blocks the existing draft without resend.
        let mut revoked = fictional_review_reply_preview_fixture(NOW);
        revoked.grants[0].status = ApprovalGrantStatus::Revoked;
        let preview = preview_copies(&revoked);
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::Blocked);
        assert_eq!(item.code, "authorization_revoked");
        assert!(item.resend_blocked);
        assert!(!item.final_display);

        // Platform-accepted is recheck-only: blocked from resend, never
        // counted as a final display.
        let mut accepted_actions;
        let mut accepted_events;
        let fixture = fictional_review_reply_preview_fixture(NOW);
        {
            accepted_actions = fixture.actions.clone();
            accepted_events = fixture.events.clone();
            finalize_review_reply_submission(
                &mut accepted_actions,
                &mut accepted_events,
                &fixture.drafts[0],
                ReviewSendObservation::PlatformAccepted {
                    platform_reply_id: "fictional-reply-accepted".into(),
                },
                NOW + 1_000,
                "fictional-device",
            );
        }
        let preview = preview_review_reply_pipeline(
            &fixture.grants.clone(),
            &accepted_actions.clone(),
            &accepted_events.clone(),
            &fixture.drafts.clone(),
            &fixture.legacy_entries.clone(),
            &fixture.job(),
        );
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::PlatformAccepted);
        assert_eq!(
            item.observation,
            Some(ReviewSubmissionStatus::PlatformAccepted)
        );
        assert!(item.must_recheck);
        assert!(item.resend_blocked);
        assert!(!item.final_display);

        // Displayed is the only terminal display outcome.
        let mut displayed_actions = fixture.actions.clone();
        let mut displayed_events = fixture.events.clone();
        finalize_review_reply_submission(
            &mut displayed_actions,
            &mut displayed_events,
            &fixture.drafts[0],
            ReviewSendObservation::Displayed {
                platform_reply_id: "fictional-reply-displayed".into(),
            },
            NOW + 1_000,
            "fictional-device",
        );
        let preview = preview_review_reply_pipeline(
            &fixture.grants.clone(),
            &displayed_actions.clone(),
            &displayed_events.clone(),
            &fixture.drafts.clone(),
            &fixture.legacy_entries.clone(),
            &fixture.job(),
        );
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::Displayed);
        assert_eq!(item.observation, Some(ReviewSubmissionStatus::Displayed));
        assert!(item.final_display);
        assert!(item.resend_blocked);
        assert!(!item.must_recheck);

        // Unknown results stay recheck-only and can never authorize a resend.
        let mut unknown_actions = fixture.actions.clone();
        let mut unknown_events = fixture.events.clone();
        finalize_review_reply_submission(
            &mut unknown_actions,
            &mut unknown_events,
            &fixture.drafts[0],
            ReviewSendObservation::ResultUnknown {
                reason: "fictional timeout".into(),
            },
            NOW + 1_000,
            "fictional-device",
        );
        let preview = preview_review_reply_pipeline(
            &fixture.grants.clone(),
            &unknown_actions.clone(),
            &unknown_events.clone(),
            &fixture.drafts.clone(),
            &fixture.legacy_entries.clone(),
            &fixture.job(),
        );
        let item = preview
            .items
            .iter()
            .find(|item| item.source == ReviewPreviewSource::ExistingDraft)
            .expect("existing draft preview item");
        assert_eq!(item.disposition, ReviewPreviewDisposition::NeedsRecheck);
        assert_eq!(
            item.observation,
            Some(ReviewSubmissionStatus::ResultUnknown)
        );
        assert!(item.must_recheck);
        assert!(item.resend_blocked);
        assert!(!item.final_display);

        // None of the state mutations above touched the fixture inputs.
        assert_eq!(fixture.actions.len(), 1);
        assert!(fixture
            .actions
            .iter()
            .all(|action| action.status == ApprovalActionStatus::Reserved));
    }

    #[test]
    fn send_gate_allowed_preview_never_counts_draft_as_replied() {
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-1");
        let executor = executor();
        let batch = batch();
        let context = context();
        let job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[],
            &job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("per-review gate row");
        assert_eq!(decision.gate, ReviewSendGate::AllowedPreview);
        assert!(decision.draft_ref.is_some());
        assert!(
            !decision.final_display && !decision.resend_blocked && !decision.must_recheck,
            "拟稿绝不计为已回复"
        );
    }

    #[test]
    fn send_gate_forbids_displayed_manual_template_failure_and_deferred() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-gate-2");
        let executor = executor();
        let batch = batch();
        let context = context();

        // Terminal display on the platform: forbidden + final_display.
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-1".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        let job_main = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[],
            &job_main,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("displayed gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.resend_blocked);

        // Manual reply must never resend.
        let mut manual = reviews[0].clone();
        manual.merchant_replied = true;
        manual.state = ReviewReplyState::ManuallyReplied;
        let (grants2, actions2, events2, _, templates2, _) = prepared_draft("review-gate-3");
        let manual_reviews = [manual.clone()];
        let job2 = job(&batch, &context, &manual_reviews, &templates2, &executor);
        let decisions = review_reply_send_gate(&grants2, &actions2, &events2, &[], &[], &job2);
        let decision = decisions
            .iter()
            .find(|d| d.review_id == manual.review_id)
            .expect("manual gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert_eq!(decision.code, "manual_reply");
        assert!(decision.resend_blocked);

        // Template catalog unavailable: the batch is blocked, never sent.
        let mut job3 = job(&batch, &context, &reviews, &templates, &executor);
        job3.template_load_error = Some("catalog read failed".into());
        let decisions = review_reply_send_gate(&grants, &actions, &events, &[], &[], &job3);
        assert!(decisions
            .iter()
            .all(|d| d.gate == ReviewSendGate::Forbidden
                && d.code == "template_catalog_unavailable"
                && d.resend_blocked));
    }

    #[test]
    fn send_gate_needs_check_for_timeout_generation_and_ledger_mismatch() {
        let (grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("review-gate-4");
        let exec = executor();
        let batch = batch();
        let context = context();

        // Submit timeout left the result unknown: NeedsCheck, resend blocked.
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::ResultUnknown {
                reason: "submit timed out".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        let job_main = job(&batch, &context, &reviews, &templates, &exec);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[],
            &job_main,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("unknown gate row");
        assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
        assert!(decision.must_recheck && decision.resend_blocked && !decision.final_display);

        // Seat-02 restarted under a new generation: old draft must recheck.
        let (grants2, actions2, events2, reviews2, templates2, draft2) =
            prepared_draft("review-gate-5");
        let mut next_gen = executor();
        next_gen.generation = 8;
        next_gen.expected_generation = 8;
        let job2 = job(&batch, &context, &reviews2, &templates2, &next_gen);
        let decisions =
            review_reply_send_gate(&grants2, &actions2, &events2, &[draft2.clone()], &[], &job2);
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft2.dedupe_key)
            .expect("generation gate row");
        assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
        assert!(decision.must_recheck && decision.resend_blocked);

        // Platform readback disagrees with the local ledger: recheck, no send.
        let (grants3, actions3, events3, reviews3, templates3, draft3) =
            prepared_draft("review-gate-6");
        let mut conflict = legacy_entry(&draft3, LegacyReviewReplyState::Displayed);
        conflict.review.revision = Some(draft3.revision + 1);
        let job3 = job(&batch, &context, &reviews3, &templates3, &exec);
        let decisions = review_reply_send_gate(
            &grants3,
            &actions3,
            &events3,
            &[draft3.clone()],
            &[conflict],
            &job3,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft3.dedupe_key)
            .expect("conflict gate row");
        assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
        assert!(decision.must_recheck && decision.resend_blocked);
    }

    #[test]
    fn send_gate_survives_process_restart_and_dedupes_same_review() {
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-7");
        let executor = executor();
        let batch = batch();
        let context = context();

        // "Process B": everything restored through real serde roundtrips —
        // the same review dedupes onto the same draft reference, not a new one.
        let grants: Vec<ApprovalGrant> =
            serde_json::from_str(&serde_json::to_string(&grants).unwrap()).unwrap();
        let actions: Vec<ApprovalActionRecord> =
            serde_json::from_str(&serde_json::to_string(&actions).unwrap()).unwrap();
        let events: Vec<ApprovalEvent> =
            serde_json::from_str(&serde_json::to_string(&events).unwrap()).unwrap();
        let restored_draft: ReviewReplyDraft =
            serde_json::from_str(&serde_json::to_string(&draft).unwrap()).unwrap();
        let job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[restored_draft.clone()],
            &[],
            &job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("restored gate row");
        assert_eq!(decision.gate, ReviewSendGate::AllowedPreview);
        assert_eq!(
            decision.draft_ref,
            Some(preview_draft_ref(&draft)),
            "跨进程恢复后同一评价的草稿引用必须一致，不得生成新草稿"
        );

        // "Process C": the send finalized as displayed before the crash.
        let mut actions_c = actions.clone();
        let mut events_c = events.clone();
        finalize_review_reply_submission(
            &mut actions_c,
            &mut events_c,
            &restored_draft,
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-final".into(),
            },
            NOW + 2_000,
            "store-machine-02",
        );
        let actions_c: Vec<ApprovalActionRecord> =
            serde_json::from_str(&serde_json::to_string(&actions_c).unwrap()).unwrap();
        let decisions = review_reply_send_gate(
            &grants,
            &actions_c,
            &events_c,
            &[restored_draft.clone()],
            &[],
            &job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("final gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.resend_blocked);
    }

    #[test]
    fn send_gate_prefers_terminal_over_conflicting_preview_items() {
        // A fresh Prepared item must never override a displayed legacy record
        // for the same review — contradictory evidence forbids the send.
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-8");
        let executor = executor();
        let batch = batch();
        let context = context();
        let displayed = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        let job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[displayed],
            &job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("conflict gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.resend_blocked);
    }

    #[test]
    fn send_gate_rejects_replayed_old_schedule_and_stale_batch() {
        // 旧程序 23:xx / 06:30 的计划任务名、旧业务日和追加序号重放一律禁止。
        let (grants, actions, events, reviews, templates, _draft) =
            prepared_draft("review-gate-9");
        let exec_auth = executor();
        let context = context();

        for scheduled in ["23:00", "06:30"] {
            let mut stale = batch();
            stale.scheduled_name = scheduled.into();
            let stale_job = job(&stale, &context, &reviews, &templates, &exec_auth);
            let decisions =
                review_reply_send_gate(&grants, &actions, &events, &[], &[], &stale_job);
            assert!(
                decisions.iter().all(|d| d.gate == ReviewSendGate::Forbidden
                    && d.code == "wrong_batch_kind"
                    && d.resend_blocked),
                "旧程序 {scheduled} 计划任务不得在新批次通道重放"
            );
        }

        let mut stale = batch();
        stale.business_day = "2026-12-18".into();
        let stale_job = job(&stale, &context, &reviews, &templates, &exec_auth);
        let decisions = review_reply_send_gate(&grants, &actions, &events, &[], &[], &stale_job);
        assert!(decisions
            .iter()
            .all(|d| d.gate == ReviewSendGate::Forbidden && d.code == "wrong_business_day"));

        let mut dup = batch();
        dup.sequence_no = 2;
        let dup_job = job(&dup, &context, &reviews, &templates, &exec_auth);
        let decisions = review_reply_send_gate(&grants, &actions, &events, &[], &[], &dup_job);
        assert!(decisions
            .iter()
            .all(|d| d.gate == ReviewSendGate::Forbidden && d.code == "not_single_batch"));

        // 02 切换代次重放同一任务：不禁止但必须先回查。
        let replay_batch = batch();
        let mut stale_exec = executor();
        stale_exec.expected_generation = 8; // 触发端仍是旧代次 7，权威已是 8
        let stale_exec_job = job(&replay_batch, &context, &reviews, &templates, &stale_exec);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[], &[], &stale_exec_job);
        assert!(decisions
            .iter()
            .all(|d| d.gate == ReviewSendGate::NeedsCheck && d.code == "executor_not_current"));
    }

    #[test]
    fn send_gate_maps_old_program_late_and_morning_display_records() {
        // 原程序晚 23:40 与早 06:30 的台账记录都按 dedupe 归约；同键冲突取最严。
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-10");
        let executor = executor();
        let batch = batch();
        let context = context();
        let mut late_blocked = legacy_entry(&draft, LegacyReviewReplyState::Blocked);
        late_blocked.updated_at_ms = Some(NOW + 7_800_000); // 北京时间当日 23:40
        let mut morning_displayed = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        morning_displayed.updated_at_ms = Some(NOW + 32_400_000); // 北京时间次日 06:30
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[late_blocked, morning_displayed],
            &gate_job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("legacy display gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(
            decision.final_display && decision.resend_blocked,
            "旧程序已展示的记录压过同键 blocked，禁止任何重发"
        );
    }

    #[test]
    fn send_gate_keeps_two_timeout_reviews_recheck_only() {
        // 原程序两次评价超时：两条都停在待回查，不得自动重发。
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-timeout-1"), review("review-timeout-2")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let drafts: Vec<ReviewReplyDraft> = result
            .items
            .iter()
            .filter_map(|item| match item {
                ReviewReplyItemOutcome::Eligible { draft } => Some(draft.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(drafts.len(), 2);
        for draft in &drafts {
            finalize_review_reply_submission(
                &mut actions,
                &mut events,
                draft,
                ReviewSendObservation::ResultUnknown {
                    reason: "submit timed out".into(),
                },
                NOW + 1_000,
                "store-machine-02",
            );
        }
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &drafts, &[], &gate_job);
        for draft in &drafts {
            let decision = decisions
                .iter()
                .find(|d| d.dedupe_key == draft.dedupe_key)
                .expect("timeout gate row");
            assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
            assert!(
                decision.must_recheck && decision.resend_blocked && !decision.final_display,
                "两次超时结果都只回查，不重发"
            );
        }
    }

    #[test]
    fn send_gate_defers_reviews_across_beijing_midnight() {
        // 跨北京日界：截止前产生且获取进本批；次日 00:30 产生或 21:30 后获取
        // 属次日批，本批一律禁发。
        let grants = vec![grant()];
        let actions = Vec::new();
        let events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut cross = review("review-cross-midnight");
        cross.created_at = Some(TrustedInstant::platform(NOW + 10_800_000)); // 北京 2026-12-20 00:30
        cross.fetched_at = Some(TrustedInstant::trusted_local(NOW + 10_800_000));
        let mut fetched_late = review("review-fetched-next-day");
        fetched_late.created_at = Some(TrustedInstant::platform(NOW - 5_400_000)); // 北京当日 20:00
        fetched_late.fetched_at = Some(TrustedInstant::trusted_local(NOW + 12_600_000)); // 次日 01:00
        let in_batch = review("review-in-batch");
        let reviews = vec![cross, fetched_late, in_batch];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[], &[], &gate_job);
        for review_id in ["review-cross-midnight", "review-fetched-next-day"] {
            let decision = decisions
                .iter()
                .find(|d| d.review_id == review_id)
                .expect("cross-day gate row");
            assert_eq!(decision.gate, ReviewSendGate::Forbidden);
            assert_eq!(decision.code, "next_business_day");
            assert!(decision.resend_blocked && !decision.final_display);
        }
        let decision = decisions
            .iter()
            .find(|d| d.review_id == "review-in-batch")
            .expect("same-batch gate row");
        assert_eq!(decision.gate, ReviewSendGate::AllowedPreview);
        assert!(!decision.final_display);
    }

    #[test]
    fn send_gate_alerts_negative_and_positive_with_complaint() {
        // 差评与好评夹投诉（上游归 Mixed）只做内部告警，不产生可发送草稿；
        // 已预留草稿在复核时情绪转 Mixed 同样禁止。
        let grants = vec![grant()];
        let actions = Vec::new();
        let events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut negative = review("review-negative-gate");
        negative.sentiment = ReviewSentiment::Negative;
        let mut complaint = review("review-positive-complaint");
        complaint.sentiment = ReviewSentiment::Mixed;
        complaint.topics = vec!["服务".into(), "投诉".into()];
        let reviews = vec![negative, complaint];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let alert_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[], &[], &alert_job);
        for review_id in ["review-negative-gate", "review-positive-complaint"] {
            let decision = decisions
                .iter()
                .find(|d| d.review_id == review_id)
                .expect("alert gate row");
            assert_eq!(decision.gate, ReviewSendGate::Forbidden);
            assert_eq!(decision.code, "internal_alert");
            assert!(decision.resend_blocked && !decision.final_display);
        }
        assert!(
            actions.is_empty(),
            "告警项不得预留审批动作，不产生可发送草稿"
        );

        // 草稿预留时还是好评，发送前上游改判夹投诉（Mixed）：复核禁止。
        let (grants2, actions2, events2, mut reviews2, templates2, draft2) =
            prepared_draft("review-gate-15");
        reviews2[0].sentiment = ReviewSentiment::Mixed;
        let gate_job2 = job(&batch, &context, &reviews2, &templates2, &executor);
        let decisions = review_reply_send_gate(
            &grants2,
            &actions2,
            &events2,
            &[draft2.clone()],
            &[],
            &gate_job2,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft2.dedupe_key)
            .expect("post-draft alert gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert_eq!(decision.code, "internal_alert");
    }

    #[test]
    fn send_gate_forbids_review_already_displayed_by_old_program() {
        // 同店同平台同评价已在旧程序展示 → 禁止；外店同号 → 忽略不出行；
        // 无持久化草稿可绑定的展示记录 → 只回查，仍不得发。
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-13");
        let executor = executor();
        let batch = batch();
        let context = context();
        let mut displayed = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        displayed.updated_at_ms = Some(NOW + 7_800_000); // 旧程序晚 23:40 展示
        let mut foreign = displayed.clone();
        foreign.review.entity_id = "other-store".into();
        foreign.key = "sha256:foreign-review".into();
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[displayed, foreign],
            &gate_job,
        );
        assert_eq!(decisions.len(), 1, "外店同号条目忽略，不出判断行");
        let decision = &decisions[0];
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.resend_blocked);

        // 无持久化草稿可绑定的同键展示记录：待回查，同样不得发。
        let (_grants3, actions3, events3, reviews3, templates3, draft3) =
            prepared_draft("review-gate-14");
        let grants3 = vec![grant()];
        let mut orphan = legacy_entry(&draft3, LegacyReviewReplyState::Displayed);
        orphan.updated_at_ms = Some(NOW + 7_800_000);
        let gate_job3 = job(&batch, &context, &reviews3, &templates3, &executor);
        let decisions =
            review_reply_send_gate(&grants3, &actions3, &events3, &[], &[orphan], &gate_job3);
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft3.dedupe_key)
            .expect("orphan legacy gate row");
        assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
        assert!(decision.resend_blocked && !decision.final_display);
    }

    #[test]
    fn send_gate_prefers_platform_template_over_higher_scored_fallback() {
        // 平台模板优先：即使备案模板匹配主题更多，仍选平台模板。
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut target = review("review-template-priority");
        target.topics = vec!["服务".into(), "环境".into()];
        let mut fallback = template("tpl-fallback", ReviewTemplateSource::ApprovedFallback);
        fallback.topics = vec!["服务".into(), "环境".into()]; // 得分更高
        let templates = vec![
            template("tpl-platform", ReviewTemplateSource::PlatformTemplate), // 只得 1 分
            fallback,
        ];
        let reviews = vec![target];
        let result = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        let draft = eligible_draft(&result);
        assert_eq!(draft.template_id, "tpl-platform");
        assert_eq!(draft.template_source, ReviewTemplateSource::PlatformTemplate);
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[draft.clone()], &[], &gate_job);
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("template priority gate row");
        assert_eq!(decision.gate, ReviewSendGate::AllowedPreview);
    }

    #[test]
    fn send_gate_morning_display_is_legacy_not_batch_success() {
        // 台账 06:42 的早班展示：禁止重发，但绝不计为 21:30 批次实绩。
        let (grants, actions, events, reviews, templates, draft) =
            prepared_draft("review-gate-16");
        let executor = executor();
        let batch = batch();
        let context = context();
        let mut morning = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        // 北京时间 2026-12-20 06:42，原程序早班批次。
        morning.reserved_at_ms = Some(NOW + 33_171_000); // 06:42:51
        morning.updated_at_ms = Some(NOW + 33_178_000); // 06:42:58
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions = review_reply_send_gate(
            &grants,
            &actions,
            &events,
            &[draft.clone()],
            &[morning],
            &gate_job,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("morning display gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.resend_blocked);
        assert_eq!(decision.display_origin, ReviewSendDisplayOrigin::LegacyProgram);
        assert!(
            !decision.batch_display,
            "早班 06:42 展示不得计入 21:30 批次成功"
        );

        // 对照：本管道自身动作已终态展示，才算批次实绩。
        let (grants2, mut actions2, mut events2, reviews2, templates2, draft2) =
            prepared_draft("review-gate-17");
        finalize_review_reply_submission(
            &mut actions2,
            &mut events2,
            &draft2,
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-batch".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        let gate_job2 = job(&batch, &context, &reviews2, &templates2, &executor);
        let decisions = review_reply_send_gate(
            &grants2,
            &actions2,
            &events2,
            &[draft2.clone()],
            &[],
            &gate_job2,
        );
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft2.dedupe_key)
            .expect("pipeline display gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert_eq!(
            decision.display_origin,
            ReviewSendDisplayOrigin::CurrentPipeline
        );
        assert!(decision.batch_display && decision.final_display);
    }

    #[test]
    fn send_gate_next_day_batch_dedupes_without_resend() {
        // 次日批次同一评价：dedupe 键不含业务日，终态仍禁止、在途仍同稿。
        // 授权需跨日有效：预留前把有效期延到次日之后，草稿捕获该指纹。
        let mut grants = vec![grant()];
        grants[0].expires_at_ms = NOW + 2 * 86_400_000;
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("review-gate-18")];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let day1_job = job(&batch, &context, &reviews, &templates, &executor);
        let result =
            evaluate_review_reply_batch(&mut grants, &mut actions, &mut events, &day1_job);
        let draft = eligible_draft(&result);
        let next_day = ReviewReplyBatch {
            id: "review-batch-2026-12-20-2130".into(),
            business_day: "2026-12-20".into(),
            scheduled_name: DAILY_REVIEW_BATCH.into(),
            sequence_no: 1,
        };
        let mut next_job = job(&next_day, &context, &reviews, &templates, &executor);
        next_job.expected_business_day = "2026-12-20";
        next_job.trusted_clock = Some(TrustedClock::trusted_local(NOW + 86_400_000));
        next_job.now_ms = NOW + 86_400_000;

        // 子场景一：昨日在途 Reserved 且授权跨日有效——批次窗口已随北京日
        // 更替关闭，次日门不得再放行该陈旧草稿（不产生新草稿，draft_ref 仍
        // 归约到同一尝试）。
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[draft.clone()], &[], &next_job);
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("next-day in-flight gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert_eq!(decision.code, "batch_window_closed");
        assert!(
            decision.resend_blocked,
            "跨日陈旧草稿不得补发，交下一批次重新评估"
        );
        assert_eq!(decision.draft_ref, Some(preview_draft_ref(&draft)));

        // 子场景二：昨日已终态展示，次日批次同键仍禁止。
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-d1".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[draft.clone()], &[], &next_job);
        let decision = decisions
            .iter()
            .find(|d| d.dedupe_key == draft.dedupe_key)
            .expect("next-day terminal gate row");
        assert_eq!(decision.gate, ReviewSendGate::Forbidden);
        assert!(decision.final_display && decision.batch_display);
    }

    #[test]
    fn send_gate_fails_closed_offline_without_clock_or_catalog() {
        // 离线形状：无可信时钟 → 全量待回查；模板目录不可用 → 全量禁止。
        let (grants, actions, events, reviews, templates, _draft) =
            prepared_draft("review-gate-19");
        let executor = executor();
        let batch = batch();
        let context = context();
        let mut no_clock = job(&batch, &context, &reviews, &templates, &executor);
        no_clock.trusted_clock = None;
        let decisions = review_reply_send_gate(&grants, &actions, &events, &[], &[], &no_clock);
        assert!(decisions.iter().all(|d| d.gate == ReviewSendGate::NeedsCheck
            && d.code == "trusted_time_unknown"
            && d.must_recheck
            && d.resend_blocked));

        let mut offline = job(&batch, &context, &reviews, &templates, &executor);
        offline.template_load_error = Some("catalog offline".into());
        let decisions = review_reply_send_gate(&grants, &actions, &events, &[], &[], &offline);
        assert!(decisions.iter().all(|d| d.gate == ReviewSendGate::Forbidden
            && d.code == "template_catalog_unavailable"));
    }

    #[test]
    fn send_gate_recheck_queue_lists_only_needs_check_rows() {
        // 逐条回查契约：混排结果中只回 NeedsCheck 行，且带原判定证据。
        let grants = vec![grant()];
        let actions = Vec::new();
        let events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let mut unknown = review("review-state-unknown");
        unknown.state = ReviewReplyState::Unknown;
        let mut manual = review("review-manual");
        manual.merchant_replied = true;
        manual.state = ReviewReplyState::ManuallyReplied;
        let ok = review("review-ok");
        let reviews = vec![unknown, manual, ok];
        let templates = vec![template(
            "tpl-service",
            ReviewTemplateSource::PlatformTemplate,
        )];
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let decisions =
            review_reply_send_gate(&grants, &actions, &events, &[], &[], &gate_job);
        let rechecks = review_send_gate_rechecks(&decisions);
        assert_eq!(rechecks.len(), 1);
        assert_eq!(rechecks[0].review_id, "review-state-unknown");
        assert_eq!(rechecks[0].code, "latest_state_unknown");
        assert!(rechecks[0].must_recheck && rechecks[0].resend_blocked);
        // AllowedPreview 与 Forbidden 行都不进回查队列。
        assert!(decisions
            .iter()
            .any(|d| d.gate == ReviewSendGate::AllowedPreview && d.review_id == "review-ok"));
        assert!(decisions
            .iter()
            .any(|d| d.gate == ReviewSendGate::Forbidden && d.review_id == "review-manual"));
    }

    fn merge_prepared(
        ids: &[&str],
    ) -> (
        Vec<ApprovalGrant>,
        Vec<ApprovalActionRecord>,
        Vec<ApprovalEvent>,
        Vec<ReviewItem>,
        Vec<ReviewReplyTemplate>,
        Vec<ReviewReplyDraft>,
    ) {
        let mut grants = Vec::new();
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut reviews = Vec::new();
        let mut templates = Vec::new();
        let mut drafts = Vec::new();
        for id in ids {
            let (g, mut a, mut e, mut r, t, d) = prepared_draft(id);
            if grants.is_empty() {
                grants = g;
                templates = t;
            }
            actions.append(&mut a);
            events.append(&mut e);
            reviews.append(&mut r);
            drafts.push(d);
        }
        (grants, actions, events, reviews, templates, drafts)
    }

    #[test]
    fn display_tally_reconciles_batch_and_global_ledger_by_key() {
        // 同业务日按业务键去重对账：早班、晚班、21:30、超时已展示、
        // 未知、手动回复各占一桶，不相加。
        let (grants, mut actions, mut events, mut reviews, templates, drafts) =
            merge_prepared(&[
                "tally-early",
                "tally-late",
                "tally-batch",
                "tally-timeout",
                "tally-unknown",
                "tally-manual",
            ]);
        let executor = executor();
        let batch = batch();
        let context = context();

        // 早班 06:42 旧台账展示（北京时间次日早晨，原程序早班）。
        let mut early = legacy_entry(&drafts[0], LegacyReviewReplyState::Displayed);
        early.reserved_at_ms = Some(NOW + 33_171_000);
        early.updated_at_ms = Some(NOW + 33_178_000);
        // 晚班 23:40 旧台账展示。
        let mut late = legacy_entry(&drafts[1], LegacyReviewReplyState::Displayed);
        late.updated_at_ms = Some(NOW + 7_800_000);
        // 21:30 批次自身终态展示。
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &drafts[2],
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-batch".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        // 超时未知后由旧台账证明已展示。
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &drafts[3],
            ReviewSendObservation::ResultUnknown {
                reason: "submit timed out".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        let timeout_display = legacy_entry(&drafts[3], LegacyReviewReplyState::Displayed);
        // 只有超时未知、无展示证据。
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &drafts[4],
            ReviewSendObservation::ResultUnknown {
                reason: "submit timed out".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        // 用户已手动回复。
        reviews[5].merchant_replied = true;
        reviews[5].state = ReviewReplyState::ManuallyReplied;

        let legacy = [early, late, timeout_display];
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let result = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &drafts,
            &legacy,
            &gate_job,
        );
        let tally = review_reply_display_tally(&result, &legacy, "2026-12-19");
        assert_eq!(tally.business_day, "2026-12-19");
        assert_eq!(tally.early_shift_displayed, vec![drafts[0].dedupe_key.clone()]);
        assert_eq!(tally.late_program_displayed, vec![drafts[1].dedupe_key.clone()]);
        assert_eq!(tally.batch_2130_displayed, vec![drafts[2].dedupe_key.clone()]);
        assert_eq!(
            tally.timeout_then_displayed,
            vec![drafts[3].dedupe_key.clone()],
            "超时后由旧台账证明展示单列一桶，不算 21:30 成功"
        );
        assert_eq!(tally.unknown_submission, vec![drafts[4].dedupe_key.clone()]);
        assert_eq!(tally.manually_replied, vec![drafts[5].dedupe_key.clone()]);
        assert!(tally.conflicts.is_empty());
        // 每键只占一桶：总键数守恒。
        let total = tally.batch_2130_displayed.len()
            + tally.early_shift_displayed.len()
            + tally.late_program_displayed.len()
            + tally.timeout_then_displayed.len()
            + tally.unknown_submission.len()
            + tally.manually_replied.len()
            + tally.conflicts.len()
            + tally.needs_recheck.len();
        assert_eq!(total, 6, "六条键、六个互斥桶，不相加");
    }

    #[test]
    fn display_tally_sends_conflicting_display_evidence_to_recheck() {
        // 本管道与旧台账同键都声称已展示 → 冲突只读回查，两桶都不计。
        let (grants, mut actions, mut events, reviews, templates, drafts) =
            merge_prepared(&["tally-conflict", "tally-recheck"]);
        let executor = executor();
        let batch = batch();
        let context = context();
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &drafts[0],
            ReviewSendObservation::Displayed {
                platform_reply_id: "r-pipe".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        // 同键双侧展示证据 + 展示与修订号矛盾并存 → 都进冲突回查。
        let mut legacy_dup = legacy_entry(&drafts[0], LegacyReviewReplyState::Displayed);
        legacy_dup.updated_at_ms = Some(NOW + 7_800_000);
        let mut conflict2 = legacy_entry(&drafts[1], LegacyReviewReplyState::Displayed);
        conflict2.review.revision = Some(drafts[1].revision + 1);
        conflict2.updated_at_ms = Some(NOW + 7_800_000);
        let legacy = [legacy_dup, conflict2];
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let result = preview_review_reply_pipeline(
            &grants,
            &actions,
            &events,
            &drafts,
            &legacy,
            &gate_job,
        );
        let tally = review_reply_display_tally(&result, &legacy, "2026-12-19");
        assert!(
            tally.conflicts.contains(&drafts[0].dedupe_key),
            "双侧展示证据冲突 → 只读回查"
        );
        assert!(
            tally.conflicts.contains(&drafts[1].dedupe_key),
            "旧台账展示的修订号与草稿矛盾 → 冲突只读回查"
        );
        assert!(tally.batch_2130_displayed.is_empty());
        assert!(tally.early_shift_displayed.is_empty());
        assert!(tally.late_program_displayed.is_empty());
    }

    #[test]
    fn normalize_legacy_ledger_maps_real_shape_and_rejects_incomplete() {
        // 真实 replies[] 形状：UTC 时间、evidence.path、sha256、无正文。
        assert_eq!(parse_utc_ms("1797768378000"), Some(1_797_768_378_000));
        assert_eq!(
            parse_utc_ms("2026-12-19T22:42:58Z"),
            Some(NOW + 33_178_000),
            "UTC 22:42:58 即北京次日 06:42:58"
        );
        assert_eq!(parse_utc_ms("2026-12-19 15:40:00"), Some(NOW + 7_800_000));
        assert_eq!(parse_utc_ms(""), None);
        assert_eq!(parse_utc_ms("2026/12/19 22:42:58"), None);
        // 1116B 集成复测三例：+00:00 偏移、毫秒精度、无效日期。
        assert_eq!(
            parse_utc_ms("2026-12-19T22:42:51.144386+00:00"),
            Some(1_797_720_171_144),
            "微秒级小数截断到毫秒，+00:00 偏移归零"
        );
        assert_eq!(
            parse_utc_ms("2026-12-19T22:42:51.120Z"),
            Some(NOW + 33_171_120),
            ".120Z 毫秒保留"
        );
        assert_eq!(
            parse_utc_ms("2026-02-29T10:00:00Z"),
            None,
            "无效日期 2026-02-29 不得静默归一化"
        );
        // 前后相邻时段回归：偏移等值、跨秒相邻、有效闰日、毫秒幂等。
        assert_eq!(
            parse_utc_ms("2026-12-20T06:42:51+08:00"),
            Some(NOW + 33_171_000),
            "+08:00 本地时间与 22:42:51Z 同一瞬间"
        );
        assert_eq!(
            parse_utc_ms("2026-12-19T17:42:51-05:00"),
            Some(NOW + 33_171_000),
            "-05:00 偏移换算同一 UTC 瞬间"
        );
        assert_eq!(
            parse_utc_ms("2026-12-19T22:42:51.999Z"),
            Some(NOW + 33_171_999)
        );
        assert_eq!(
            parse_utc_ms("2026-12-19T22:42:52.000Z"),
            Some(NOW + 33_172_000)
        );
        assert!(parse_utc_ms("2024-02-29T00:00:00Z").is_some());
        let parsed = parse_utc_ms("2026-12-19T22:42:51.144386+00:00").unwrap();
        assert_eq!(parse_utc_ms(&parsed.to_string()), Some(parsed));

        let raw = vec![
            RawLegacyReplyEntry {
                sha256: "a1b2c3".into(),
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "real-early".into(),
                review_revision: Some(3),
                state: "displayed".into(),
                reserved_at_ms: parse_utc_ms("2026-12-19T22:42:51Z"),
                updated_at_ms: parse_utc_ms("2026-12-19T22:42:58Z"),
                evidence_path: "evidence/real-early.png".into(),
                evidence: BTreeMap::from([("platform_reply_id".into(), "r-early".into())]),
                ..Default::default()
            },
            RawLegacyReplyEntry {
                key: "sha256:dead".into(),
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "real-timeout".into(),
                review_revision: Some(3),
                state: "submission_unknown".into(),
                reserved_at_ms: Some(NOW + 1_000),
                updated_at_ms: Some(NOW + 2_000),
                ..Default::default()
            },
            RawLegacyReplyEntry {
                key: "sha256:beef".into(),
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "".into(), // 缺评价号 → 拒绝，不猜
                state: "displayed".into(),
                ..Default::default()
            },
            RawLegacyReplyEntry {
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "real-nokey".into(),
                state: "blocked".into(),
                ..Default::default()
            },
        ];
        let normalized = normalize_legacy_review_ledger(&raw);
        assert_eq!(normalized.entries.len(), 2);
        assert_eq!(normalized.rejected.len(), 2);
        assert_eq!(normalized.rejected[0].code, "legacy_identity_incomplete");
        assert_eq!(normalized.rejected[1].code, "legacy_key_missing");

        let early = &normalized.entries[0];
        assert_eq!(early.key, "sha256:a1b2c3");
        assert_eq!(early.state, LegacyReviewReplyState::Displayed);
        assert_eq!(early.updated_at_ms, Some(NOW + 33_178_000));
        assert_eq!(
            early.evidence.get("path").map(String::as_str),
            Some("evidence/real-early.png"),
            "正文留在 evidence.path 文件里，归一化只携带路径，不读文件"
        );
        assert!(early.final_text.is_empty());
        assert_eq!(
            normalized.entries[1].state,
            LegacyReviewReplyState::SubmissionUnknown
        );
    }

    #[test]
    fn reconcile_2130_real_ledger_shape_end_to_end() {
        // 一体只读入口：真实形状台账归一化 → 门 → 回查 → 对账。
        // 早班 06:42 展示计早班桶且仍待回查（无正文不可核销），绝不发第二遍。
        let (grants, mut actions, mut events, mut reviews, templates, drafts) =
            merge_prepared(&["real-early", "real-late", "real-timeout", "real-manual"]);
        let executor = executor();
        let batch = batch();
        let context = context();

        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &drafts[2],
            ReviewSendObservation::ResultUnknown {
                reason: "submit timed out".into(),
            },
            NOW + 1_000,
            "store-machine-02",
        );
        reviews[3].merchant_replied = true;
        reviews[3].state = ReviewReplyState::ManuallyReplied;

        let raw = vec![
            RawLegacyReplyEntry {
                sha256: "a1b2c3".into(),
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "real-early".into(),
                review_revision: Some(3),
                state: "displayed".into(),
                reserved_at_ms: parse_utc_ms("2026-12-19T22:42:51Z"),
                updated_at_ms: parse_utc_ms("2026-12-19T22:42:58Z"),
                evidence_path: "evidence/real-early.png".into(),
                ..Default::default()
            },
            RawLegacyReplyEntry {
                sha256: "d4e5f6".into(),
                review_platform: "douyin".into(),
                review_merchant_subject: "merchant-a".into(),
                review_entity_id: "suhanghui".into(),
                review_id: "real-late".into(),
                review_revision: Some(3),
                state: "displayed".into(),
                reserved_at_ms: parse_utc_ms("2026-12-19T15:38:00Z"),
                updated_at_ms: parse_utc_ms("2026-12-19T15:40:00Z"),
                evidence_path: "evidence/real-late.png".into(),
                ..Default::default()
            },
        ];
        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let out = reconcile_2130_review_reply_ledger(
            &grants, &actions, &events, &drafts, &raw, &gate_job,
        );
        assert_eq!(out.business_day, "2026-12-19");
        assert_eq!(out.normalization.entries.len(), 2);
        assert!(out.normalization.rejected.is_empty());

        // 早班 06:42（UTC 22:42）计入 early_shift，但无正文不可核销：
        // 门仍是 NeedsCheck，绝不发送、不算 21:30 成功。
        assert_eq!(
            out.tally.early_shift_displayed,
            vec![drafts[0].dedupe_key.clone()]
        );
        assert_eq!(
            out.tally.late_program_displayed,
            vec![drafts[1].dedupe_key.clone()]
        );
        assert!(out.tally.batch_2130_displayed.is_empty());
        for (idx, draft) in drafts.iter().enumerate().take(2) {
            let decision = out
                .decisions
                .iter()
                .find(|d| d.dedupe_key == draft.dedupe_key)
                .unwrap_or_else(|| panic!("gate row for key {idx}"));
            assert_eq!(decision.gate, ReviewSendGate::NeedsCheck);
            assert!(decision.resend_blocked && !decision.batch_display);
            assert!(out
                .rechecks
                .iter()
                .any(|d| d.dedupe_key == draft.dedupe_key));
        }
        // 超时未知与手动回复照旧：回查 / 禁止。
        assert!(out
            .rechecks
            .iter()
            .any(|d| d.dedupe_key == drafts[2].dedupe_key));
        let manual = out
            .decisions
            .iter()
            .find(|d| d.review_id == "real-manual")
            .expect("manual row");
        assert_eq!(manual.gate, ReviewSendGate::Forbidden);
        assert_eq!(manual.code, "manual_reply");
    }

    #[test]
    fn ledger_document_shape_desensitizes_and_normalizes_real_rows() {
        // 真实 review-reply-ledger.json 形状 + 多余正文键：serde 结构性忽略，
        // evidence 只收白名单键，UTC 字符串经 parse_utc_ms 归一。
        let doc: LegacyReplyLedgerFile = serde_json::from_str(
            r#"{
              "replies": [
                {
                  "sha256": "a1b2c3",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-early", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T22:42:51.144386+00:00",
                  "updated_at": "2026-12-19T22:42:58+00:00",
                  "evidence": {"path": "evidence/doc-early.png", "sha256": "a1b2c3",
                               "platformReplyId": "r-early-1", "note": "MUST-DROP"},
                  "body": "CUSTOMER-TEXT-MUST-DROP",
                  "final_text": "CUSTOMER-TEXT-MUST-DROP"
                },
                {
                  "key": "k-blocked",
                  "review": {"platform": "douyin", "merchant": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-blocked", "revision": "3"},
                  "state": "blocked",
                  "updated_at": "2026-12-19T14:00:00Z",
                  "evidence": {"path": "evidence/doc-blocked.png", "reply_id": "r-blocked-1"}
                }
              ]
            }"#,
        )
        .expect("real ledger document deserializes");

        // 正文/未知键结构性不落文档结构；evidence 非白名单键在反序列化即丢弃。
        let serialized = serde_json::to_string(&doc).unwrap();
        assert!(!serialized.contains("MUST-DROP"));
        assert!(!doc.replies[0].evidence.contains_key("note"));

        let rows = raw_rows_from_legacy_ledger_file(&doc);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].reserved_at_ms, Some(1_797_720_171_144));
        assert_eq!(rows[0].updated_at_ms, Some(NOW + 33_178_000));
        // evidence 白名单：path/sha256/reply id 保留，note 丢弃，正文永不入行。
        assert_eq!(rows[0].evidence.get("note"), None);
        assert_eq!(
            rows[0].evidence.get("platformReplyId").map(String::as_str),
            Some("r-early-1")
        );
        assert_eq!(rows[0].evidence_path, "evidence/doc-early.png");
        assert!(rows[0].final_text.is_empty());
        // merchant 别名映射、字符串修订号、key 保留。
        assert_eq!(rows[1].review_merchant_subject, "merchant-a");
        assert_eq!(rows[1].review_revision, Some(3));
        assert_eq!(rows[1].key, "k-blocked");

        let out = normalize_legacy_review_ledger(&rows);
        assert_eq!(out.entries.len(), 2);
        assert!(out.rejected.is_empty());
    }

    #[test]
    fn reconcile_2130_document_entry_covers_required_scenarios() {
        // 正式只读入口（文档级）：跨日、早班展示、平台拒绝、未知两笔、
        // 模板存在但无法加载、无模型状态——全程纯函数，无任何模型入口。
        let (grants, actions, events, reviews, templates, drafts) = merge_prepared(&[
            "doc-early",
            "doc-late",
            "doc-timeout-a",
            "doc-timeout-b",
            "doc-blocked",
        ]);
        let executor = executor();
        let batch = batch();
        let context = context();

        let doc: LegacyReplyLedgerFile = serde_json::from_str(
            r#"{
              "replies": [
                {
                  "sha256": "a1b2c3",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-early", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T22:42:51Z",
                  "updated_at": "2026-12-19T22:42:58Z",
                  "evidence": {"path": "evidence/doc-early.png"}
                },
                {
                  "sha256": "d4e5f6",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-late", "revision": 3},
                  "state": "displayed",
                  "reserved_at": "2026-12-19T15:38:00Z",
                  "updated_at": "2026-12-19T15:40:00Z",
                  "evidence": {"path": "evidence/doc-late.png"}
                },
                {
                  "key": "k-to-a", "sha256": "t0a",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-timeout-a", "revision": 3},
                  "state": "submission_unknown",
                  "updated_at": "2026-12-19T14:30:00Z"
                },
                {
                  "key": "k-to-b", "sha256": "t0b",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-timeout-b", "revision": 3},
                  "state": "submission_unknown",
                  "updated_at": "2026-12-19T14:31:00Z"
                },
                {
                  "key": "k-blocked", "sha256": "b0c",
                  "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                             "entity_id": "suhanghui", "review_id": "doc-blocked", "revision": 3},
                  "state": "blocked",
                  "updated_at": "2026-12-19T14:00:00Z"
                }
              ]
            }"#,
        )
        .unwrap();

        let gate_job = job(&batch, &context, &reviews, &templates, &executor);
        let out = reconcile_2130_review_reply_ledger_document(
            &grants, &actions, &events, &drafts, &doc, &gate_job,
        );

        // 跨日：UTC 22:42 → 北京次日 06:42 早班；UTC 15:40 → 北京 23:40 晚班。
        assert_eq!(
            out.tally.early_shift_displayed,
            vec![drafts[0].dedupe_key.clone()]
        );
        assert_eq!(
            out.tally.late_program_displayed,
            vec![drafts[1].dedupe_key.clone()]
        );
        assert!(out.tally.batch_2130_displayed.is_empty());
        // 早班展示仍 NeedsCheck（正文不在台账、不可核销），重发受阻。
        let early = out
            .decisions
            .iter()
            .find(|d| d.review_id == "doc-early")
            .unwrap();
        assert_eq!(early.gate, ReviewSendGate::NeedsCheck);
        assert!(early.resend_blocked && !early.batch_display);
        // 未知两笔只回查，不发第二遍。
        let timeout_keys = [
            drafts[2].dedupe_key.clone(),
            drafts[3].dedupe_key.clone(),
        ];
        for key in &timeout_keys {
            let d = out
                .rechecks
                .iter()
                .find(|d| &d.dedupe_key == key)
                .expect("unknown row must be recheck-only");
            assert!(d.resend_blocked && !d.final_display);
        }
        // 平台拒绝（blocked）但台账无正文 → 不可核销为终态，只能回查且阻重发。
        let blocked = out
            .decisions
            .iter()
            .find(|d| d.review_id == "doc-blocked")
            .unwrap();
        assert_eq!(blocked.gate, ReviewSendGate::NeedsCheck);
        assert!(blocked.resend_blocked);
        assert_eq!(blocked.code, "legacy_history_incomplete");
        // 对照：主线自带正文（raw_rows 路径）的同形状 blocked 行核销为失败终态 → Forbidden。
        let mut blocked_row = RawLegacyReplyEntry {
            key: "k-blocked".into(),
            sha256: "b0c".into(),
            review_platform: "douyin".into(),
            review_merchant_subject: "merchant-a".into(),
            review_entity_id: "suhanghui".into(),
            review_id: "doc-blocked".into(),
            review_revision: Some(3),
            state: "blocked".into(),
            updated_at_ms: parse_utc_ms("2026-12-19T14:00:00Z"),
            ..Default::default()
        };
        blocked_row.final_text = drafts[4].body.clone();
        let out_settled = reconcile_2130_review_reply_ledger(
            &grants, &actions, &events, &drafts, &[blocked_row], &gate_job,
        );
        let blocked_settled = out_settled
            .decisions
            .iter()
            .find(|d| d.review_id == "doc-blocked")
            .unwrap();
        assert_eq!(blocked_settled.gate, ReviewSendGate::Forbidden);
        assert!(blocked_settled.resend_blocked);

        // 模板目录存在但无法加载 → 全量 Forbidden/template_catalog_unavailable。
        let mut load_err_job = job(&batch, &context, &reviews, &templates, &executor);
        load_err_job.template_load_error = Some("template dir unreadable".into());
        let out_err = reconcile_2130_review_reply_ledger_document(
            &grants, &actions, &events, &drafts, &doc, &load_err_job,
        );
        let new_keys: Vec<String> = out_err
            .decisions
            .iter()
            .map(|d| d.dedupe_key.clone())
            .collect();
        assert!(new_keys.contains(&drafts[0].dedupe_key));
        for d in &out_err.decisions {
            assert_eq!(d.gate, ReviewSendGate::Forbidden);
        }

        // 无可信时钟（含无模型状态下唯一时间来源缺失）→ 全量只回查。
        let mut no_clock_job = job(&batch, &context, &reviews, &templates, &executor);
        no_clock_job.trusted_clock = None;
        let out_no_clock = reconcile_2130_review_reply_ledger_document(
            &grants, &actions, &events, &drafts, &doc, &no_clock_job,
        );
        assert!(out_no_clock.decisions.iter().all(|d| {
            matches!(d.gate, ReviewSendGate::NeedsCheck | ReviewSendGate::Forbidden)
        }));
    }

    #[test]
    fn reconcile_request_serializes_for_real_invoke_and_roundtrips() {
        // 桌面 invoke 载荷契约：Tauri v2 按 serde camelCase 序列化 request——
        // 键名必须与前端 invoke('reconcile_review_reply_ledger_2130', {...})
        // 的 camelCase 参数一致，往返幂等，且无 body/model 类字段可进载荷。
        let doc: LegacyReplyLedgerFile = serde_json::from_str(
            r#"{"replies": [{
              "sha256": "a1b2c3",
              "review": {"platform": "douyin", "merchant_subject": "merchant-a",
                         "entity_id": "suhanghui", "review_id": "doc-early", "revision": 3},
              "state": "displayed",
              "updated_at": "2026-12-19T22:42:58Z",
              "evidence": {"path": "evidence/doc-early.png", "body": "MUST-DROP"}
            }]}"#,
        )
        .unwrap();
        let request = ReviewReply2130ReconcileRequest {
            batch: batch(),
            expected_business_day: "2026-12-19".into(),
            context: context(),
            templates: vec![template("tpl-service", ReviewTemplateSource::PlatformTemplate)],
            template_load_error: Some("template dir unreadable".into()),
            executor: executor(),
            trusted_clock: Some(TrustedClock::trusted_local(NOW)),
            now_ms: NOW,
            device_id: "store-machine-02".into(),
            ledger: serde_json::to_value(&doc).unwrap(),
            ..Default::default()
        };
        let json = serde_json::to_value(&request).unwrap();
        for key in [
            "expectedBusinessDay",
            "templateLoadError",
            "trustedClock",
            "nowMs",
            "deviceId",
            "persistedDrafts",
            "rawRows",
        ] {
            assert!(json.get(key).is_some(), "missing camelCase key {key}");
        }
        // 载荷内嵌台账文档同样不含被丢弃的正文键。
        let serialized = serde_json::to_string(&json).unwrap();
        assert!(!serialized.contains("MUST-DROP"));
        let roundtrip: ReviewReply2130ReconcileRequest =
            serde_json::from_value(json).expect("request must deserialize from its own payload");
        assert_eq!(roundtrip.batch.business_day, "2026-12-19");
        // ledger 是原始 JSON：结构校验在宿主入口 read_legacy_ledger_document。
        let roundtrip_doc = read_legacy_ledger_document(&roundtrip.ledger)
            .expect("roundtripped ledger doc must stay valid");
        assert_eq!(roundtrip_doc.replies.len(), 1);
        assert_eq!(
            roundtrip_doc.replies[0].updated_at_ms,
            None,
            "UTC 字符串留在文档层，由 raw_rows 映射统一换算"
        );
        assert!(
            roundtrip_doc.replies[0]
                .updated_at
                .as_ref()
                .and_then(|v| v.as_str())
                .is_some()
        );
    }


    #[test]
    fn preflight_blocks_stale_draft_after_batch_window_closes() {
        let (grants, actions, _events, reviews, templates, draft) = prepared_draft("stale-window");
        let executor = executor();
        // 授权拉长到 48 小时：排班授权跨日合法存在，批次窗口纪律必须独立于授权有效期。
        let mut long_grants = grants.clone();
        long_grants[0].expires_at_ms = NOW + 48 * 3_600_000;
        let mut draft = draft.clone();
        draft.grant_expires_at_ms = NOW + 48 * 3_600_000;
        draft.grant_scope_hash =
            crate::review_reply_policy::approval_grant_scope_fingerprint(&long_grants[0]);

        // 当晚 22:34（同业务日）一切未变 → 放行。
        let same_evening = preflight_review_reply_send(
            &long_grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 3_600_000),
        );
        assert!(same_evening.allow, "同业务日晚上的发送必须放行: {}", same_evening.code);

        // 北京午夜边界锁定：截止 21:30 + 2.5h 即次日 00:00。
        let cutoff = draft.cutoff_at_ms;
        let before_midnight = preflight_review_reply_send(
            &long_grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, cutoff + 2 * 3_600_000 + 30 * 60_000 - 1),
        );
        assert!(before_midnight.allow, "23:59:59.999 仍属当日窗口: {}", before_midnight.code);
        let after_midnight = preflight_review_reply_send(
            &long_grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, cutoff + 2 * 3_600_000 + 30 * 60_000),
        );
        assert!(!after_midnight.allow);
        assert_eq!(after_midnight.code, "batch_window_closed");
        assert!(!after_midnight.must_recheck, "窗口关闭无需平台回查，属批次纪律终态");

        // 次日下午（北京 2026-12-20 ~15:05）：授权仍有效、评价未变、模板未变——照样不得补发。
        let next_day_pm = NOW + 17 * 3_600_000 + 30 * 60_000;
        let stale = preflight_review_reply_send(
            &long_grants,
            &actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, next_day_pm),
        );
        assert!(!stale.allow);
        assert_eq!(stale.code, "batch_window_closed");
        assert!(!stale.must_recheck);

        // 跨日 ResultUnknown 优先级不受窗口判定影响：超时未明仍只回查。
        let mut unknown_actions = actions.clone();
        unknown_actions[0].status = ApprovalActionStatus::ResultUnknown;
        let unknown = preflight_review_reply_send(
            &long_grants,
            &unknown_actions,
            &draft,
            send_check(&reviews[0], &templates, &executor, next_day_pm),
        );
        assert_eq!(unknown.code, "result_unknown");
        assert!(unknown.must_recheck, "超时未明跨日仍必须回查，不得以窗口关闭替代");
    }

    #[test]
    fn duplicate_batch_trigger_never_produces_a_second_draft() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let batch = batch();
        let context = context();
        let executor = executor();
        let reviews = vec![review("dup-trigger")];
        let templates = vec![template("tpl-service", ReviewTemplateSource::PlatformTemplate)];
        let first = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert_eq!(
            first.items.iter().filter(|i| matches!(i, ReviewReplyItemOutcome::Eligible { .. })).count(),
            1,
            "首次触发必须产出一份草稿"
        );
        // 同一窗口内批次被原样重复触发。
        let second = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(
            second.items.iter().all(|i| !matches!(i, ReviewReplyItemOutcome::Eligible { .. })),
            "重复触发不得产出第二份草稿"
        );
        assert!(
            second.items.iter().all(|i| matches!(i, ReviewReplyItemOutcome::Recheck { code, .. } if code == "existing_unresolved_action")),
            "已有未确认动作必须先回查: {:?}",
            second.items
        );
        // 调度器错误地换了批次编号重发——幂等键仍压住。
        let mut renamed = batch.clone();
        renamed.id = "review-batch-2026-12-19-2130-retry".into();
        let third = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&renamed, &context, &reviews, &templates, &executor),
        );
        assert!(
            third.items.iter().all(|i| !matches!(i, ReviewReplyItemOutcome::Eligible { .. })),
            "换批次编号的重复触发同样不得产出草稿"
        );
        assert_eq!(
            actions.iter().filter(|a| a.tool == REVIEW_REPLY_TOOL).count(),
            1,
            "三次触发后台账仍只有一条动作"
        );
        // 首份草稿当晚如实发送后再次触发——终态跳过，不是回查。
        let draft = eligible_draft(&first);
        finalize_review_reply_submission(
            &mut actions,
            &mut events,
            &draft,
            ReviewSendObservation::PlatformAccepted { platform_reply_id: "platform-reply-1".into() },
            NOW + 60_000,
            "store-machine-02",
        );
        let fourth = evaluate_review_reply_batch(
            &mut grants,
            &mut actions,
            &mut events,
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(
            fourth.items.iter().all(|i| matches!(i, ReviewReplyItemOutcome::Skipped { code, .. } if code == "already_submitted")),
            "已提交后重复触发必须终态跳过: {:?}",
            fourth.items
        );
    }




    #[test]
    fn windows_sender_chain_with_synthetic_ledger_states_never_resends() {
        // Windows 发送方实际调用链端到端：评估→发前复核→(实发)→核销→重启
        // 恢复→重复触发——合成台账三状态各自归宿,任何重跑不得重复发送。

        // —— displayed：超时未明后回查确认展示,迟到超时重放不得回退 ——
        let (mut grants, mut actions, mut events, reviews, templates, draft) =
            prepared_draft("win-chain-displayed");
        let executor = executor();
        // 发前复核放行(同业务日窗口内)。
        let pre = preflight_review_reply_send(
            &grants, &actions, &draft,
            send_check(&reviews[0], &templates, &executor, NOW + 60_000),
        );
        assert!(pre.allow, "窗口内发前复核必须放行: {}", pre.code);
        // 实发超时→未明。
        finalize_review_reply_submission(
            &mut actions, &mut events, &draft,
            ReviewSendObservation::ResultUnknown { reason: "submit timeout".into() },
            NOW + 61_000, "win-store-pc",
        );
        // 第一次重启(serde 往返模拟持久化恢复)。
        let mut actions: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions).unwrap()).unwrap();
        let mut events: Vec<ApprovalEvent> = serde_json::from_str(
            &serde_json::to_string(&events).unwrap()).unwrap();
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::RecheckOnly { .. }
        ), "超时未明重启后只回查");
        // 合成台账 displayed 行核销为展示成功。
        let displayed_entry = legacy_entry(&draft, LegacyReviewReplyState::Displayed);
        let reconcile = reconcile_legacy_review_reply(&displayed_entry, &draft);
        let LegacyReviewReconcile::ApplyObservation { observation, .. } = reconcile else {
            panic!("displayed 台账必须给出观测: {reconcile:?}");
        };
        finalize_review_reply_submission(
            &mut actions, &mut events, &draft, *observation, NOW + 120_000, "win-store-pc",
        );
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        // 迟到的重复超时回执重放——终态粘住不回退。
        let post = finalize_review_reply_submission(
            &mut actions, &mut events, &draft,
            ReviewSendObservation::ResultUnknown { reason: "late duplicate timeout".into() },
            NOW + 130_000, "win-store-pc",
        );
        assert!(post.is_none(), "终态后迟到重放不得入账");
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent, "已确认展示不得回退为未明");
        // 第二次重启——恢复判定仍是终态不重发。
        let actions: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions).unwrap()).unwrap();
        assert!(matches!(
            recover_review_reply_action(&actions, &draft.dedupe_key),
            ReviewRecoveryDecision::DoNotSend { .. }
        ), "终态后重启绝不重发");
        // 批次重跑——同键终态跳过,无第二份草稿。
        let batch = batch();
        let context = context();
        let result = evaluate_review_reply_batch(
            &mut grants.clone(), &mut actions.clone(), &mut events.clone(),
            &job(&batch, &context, &reviews, &templates, &executor),
        );
        assert!(result.items.iter().all(|i| matches!(
            i, ReviewReplyItemOutcome::Skipped { code, .. } if code == "already_submitted")));

        // —— submission_unknown：双重重启仍只回查 ——
        let (mut grants2, mut actions2, mut events2, _r2, _t2, draft2) =
            prepared_draft("win-chain-unknown");
        finalize_review_reply_submission(
            &mut actions2, &mut events2, &draft2,
            ReviewSendObservation::ResultUnknown { reason: "timeout".into() },
            NOW + 61_000, "win-store-pc",
        );
        let unknown_entry = legacy_entry(&draft2, LegacyReviewReplyState::SubmissionUnknown);
        let reconcile2 = reconcile_legacy_review_reply(&unknown_entry, &draft2);
        assert!(matches!(reconcile2, LegacyReviewReconcile::ApplyObservation { .. }),
            "submission_unknown 台账须映射观测: {reconcile2:?}");
        // 双重重启:两次 serde 往返后恢复判定不漂移。
        let a_once: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions2).unwrap()).unwrap();
        let a_twice: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&a_once).unwrap()).unwrap();
        for (round, ledger) in [("once", &a_once), ("twice", &a_twice)] {
            assert!(matches!(
                recover_review_reply_action(ledger, &draft2.dedupe_key),
                ReviewRecoveryDecision::RecheckOnly { .. }
            ), "{round} 重启后超时未明仍只回查");
        }
        // 未明状态下任何 preflight 不得放行。
        let pre2 = preflight_review_reply_send(
            &grants2, &a_twice, &draft2,
            send_check(&_r2[0], &_t2, &executor, NOW + 90_000),
        );
        assert!(!pre2.allow && pre2.must_recheck && pre2.code == "result_unknown");

        // —— blocked：失败终态,迟到成功回执不得翻转 ——
        let (mut grants3, mut actions3, mut events3, _r3, _t3, draft3) =
            prepared_draft("win-chain-blocked");
        let blocked_entry = legacy_entry(&draft3, LegacyReviewReplyState::Blocked);
        let reconcile3 = reconcile_legacy_review_reply(&blocked_entry, &draft3);
        let LegacyReviewReconcile::ApplyObservation { observation: obs3, .. } = reconcile3 else {
            panic!("blocked 台账必须给出观测: {reconcile3:?}");
        };
        finalize_review_reply_submission(
            &mut actions3, &mut events3, &draft3, *obs3, NOW + 61_000, "win-store-pc",
        );
        assert_eq!(actions3[0].status, ApprovalActionStatus::Failed);
        assert!(matches!(
            recover_review_reply_action(&actions3, &draft3.dedupe_key),
            ReviewRecoveryDecision::DoNotSend { .. }
        ));
        let flip = finalize_review_reply_submission(
            &mut actions3, &mut events3, &draft3,
            ReviewSendObservation::Displayed { platform_reply_id: "late-success".into() },
            NOW + 70_000, "win-store-pc",
        );
        assert!(flip.is_none(), "失败终态不得被迟到成功回执翻转");
        assert_eq!(actions3[0].status, ApprovalActionStatus::Failed);
        let _ = (&mut grants2, &mut grants3);
    }

    #[test]
    fn cross_day_manual_reply_cancels_stale_draft_without_recheck() {
        // 跨日人工已回:昨日草稿在次日发送前发现平台显示人工已回复——
        // 取消发送(终态,无需回查),且优先于批次窗口判定给出更准确的原因。
        let (grants, actions, _e, reviews, templates, draft) = prepared_draft("win-manual-xday");
        let executor = executor();
        let mut long_grants = grants.clone();
        long_grants[0].expires_at_ms = NOW + 48 * 3_600_000;
        let mut draft = draft.clone();
        draft.grant_expires_at_ms = NOW + 48 * 3_600_000;
        draft.grant_scope_hash =
            crate::review_reply_policy::approval_grant_scope_fingerprint(&long_grants[0]);
        let mut manual = reviews[0].clone();
        manual.merchant_replied = true;
        manual.state = ReviewReplyState::ManuallyReplied;
        let next_day = NOW + 20 * 3_600_000;
        let verdict = preflight_review_reply_send(
            &long_grants, &actions, &draft,
            send_check(&manual, &templates, &executor, next_day),
        );
        assert!(!verdict.allow);
        assert_eq!(verdict.code, "manual_reply", "人工已回必须取消发送");
        assert!(!verdict.must_recheck, "人工已回是终态事实,无需回查");
        // 对照:无人工回复的同日草稿,次日只因窗口关闭而停。
        let verdict2 = preflight_review_reply_send(
            &long_grants, &actions, &draft,
            send_check(&reviews[0], &templates, &executor, next_day),
        );
        assert_eq!(verdict2.code, "batch_window_closed");
    }

}

#[cfg(test)]
mod h49_real_ledger_2130_tests {
    use super::*;
    use std::fs;

    /// 1116M→1208M 实证: 对五店机真台账 review-reply-ledger.json(3192条) 跑
    /// 正式只读归一化——投影行数/状态分布/窗口外 displayed 计数,全部实测不落断言。
    #[test]
    fn real_ledger_projection_stats() {
        let path = std::path::Path::new("/tmp/h49-ledger/review-reply-ledger.json");
        let text = fs::read_to_string(path).expect("real ledger file required");
        let doc: LegacyReplyLedgerFile = serde_json::from_str(&text).expect("real ledger parse");
        let rows = raw_rows_from_legacy_ledger_file(&doc);
        let mut by_state = std::collections::BTreeMap::new();
        for r in &rows {
            *by_state.entry(r.state.clone()).or_insert(0u32) += 1;
        }
        eprintln!("REAL_LEDGER rows={} states={:?}", rows.len(), by_state);
        assert!(rows.len() > 3000, "expected real-scale ledger, got {}", rows.len());
        // 每行必有平台+主体+状态(非空投影)
        assert!(rows.iter().all(|r| !r.review_platform.is_empty() && !r.state.is_empty()));
        // displayed 行必须有 updated_at_ms(时间证据)
        let displayed_no_time = rows.iter().filter(|r| r.state == "displayed" && r.updated_at_ms.is_none()).count();
        eprintln!("REAL_LEDGER displayed_no_time={}", displayed_no_time);
        // 正式归一化实测: 真台账 entries/rejected 计数
        let norm = normalize_legacy_review_ledger(&rows);
        eprintln!(
            "REAL_LEDGER normalized entries={} rejected={} reasons={:?}",
            norm.entries.len(),
            norm.rejected.len(),
            norm.rejected
                .iter()
                .map(|r| r.reason.clone())
                .collect::<std::collections::BTreeSet<_>>()
        );
    }
}
