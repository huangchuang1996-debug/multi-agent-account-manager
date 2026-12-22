//! H48-B scoped approval policy tests are written before the implementation.
//! The production API in this module is intentionally small and pure so the
//! same result can be reused by protocol, group/direct chat, CLI/MCP bridges,
//! sync merge and the minimal UI.

use crate::storage::{
    ApprovalActionRecord, ApprovalActionStatus, ApprovalCallContext, ApprovalEvent,
    ApprovalEventKind, ApprovalGrant, ApprovalGrantStatus, ApprovalHandoff, DirectApprovalOption,
    DirectApprovalRequest, WorkOrder,
};
use sha2::{Digest, Sha256};

pub const ACTION_READ: &str = "read";
pub const ACTION_INTERNAL_WRITE: &str = "internal_write";
pub const ACTION_EXTERNAL_WRITE: &str = "external_write";
pub const ACTION_PUBLISH: &str = "publish";
pub const ACTION_IDENTITY_VERIFY: &str = "identity_verify";
pub const ACTION_SYSTEM_AUTH: &str = "system_auth";
pub const ACTION_UNKNOWN: &str = "unknown";

pub const MAX_APPROVAL_ACTIONS: usize = 2_000;
pub const MAX_APPROVAL_EVENTS: usize = 4_000;
/// A fresh Reserved row may still belong to an in-flight protocol submit on
/// another endpoint. Only a stale reservation for the same still-pending
/// platform approval may be reused for recovery; this never consumes another
/// authorized action and never creates a second action row.
pub const RESERVED_PENDING_RETRY_AFTER_MS: u64 = 60_000;
/// After a write receipt is first unknown, at most two read-only rechecks may
/// be automated. The count lives on the action row so restarts, sync merges and
/// audit-log truncation cannot reset the budget.
pub const MAX_UNKNOWN_WRITE_READONLY_RECHECKS: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalRequestFacts {
    pub tool: String,
    pub action_kind: String,
    pub resource: String,
    pub store_id: String,
    pub platform: String,
    pub request_dedupe_id: String,
    pub identity_verification: bool,
    pub system_authorization: bool,
    pub permanent_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalVerdict {
    AutoAllowOnce {
        decision: String,
        action_key: String,
        grant_id: String,
        reason: String,
    },
    NeedsSupplement {
        missing: Vec<String>,
        reason: String,
        action_key: String,
        grant_id: Option<String>,
    },
    NeedsHuman {
        reason: String,
        action_key: String,
        grant_id: Option<String>,
    },
    DuplicateHeld {
        reason: String,
        action_key: String,
        grant_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalReserveOutcome {
    AutoAllowOnce {
        decision: String,
        action_key: String,
        grant_id: String,
    },
    DuplicateHeld {
        action_key: String,
        grant_id: String,
        reason: String,
    },
    NotApproved(ApprovalVerdict),
}

fn norm(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .replace([' ', '-', '/', ':'], "_")
        .trim_matches('_')
        .to_string()
}

fn clean_token(raw: Option<&str>) -> String {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn first_non_empty(values: &[Option<&str>]) -> String {
    values
        .iter()
        .filter_map(|v| v.map(str::trim))
        .find(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn opt_text(request: &DirectApprovalRequest) -> String {
    request
        .options
        .iter()
        .map(|o| format!("{} {}", o.label, o.decision))
        .collect::<Vec<_>>()
        .join(" ")
}

fn combined_text(request: &DirectApprovalRequest) -> String {
    [
        request.summary.as_str(),
        request.display_hint.as_deref().unwrap_or(""),
        request.approval_type.as_deref().unwrap_or(""),
        request.tool_name.as_deref().unwrap_or(""),
        request.action_type.as_deref().unwrap_or(""),
        request.resource_hint.as_deref().unwrap_or(""),
        request.destination.as_deref().unwrap_or(""),
        request.connector_slug.as_deref().unwrap_or(""),
    ]
    .join(" ")
    .to_ascii_lowercase()
}

fn has_any(text: &str, terms: &[&str]) -> bool {
    terms.iter().any(|term| text.contains(term))
}

fn ascii_word(text: &str, needle: &str) -> bool {
    text.match_indices(needle).any(|(start, _)| {
        let end = start + needle.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        before.is_none_or(|c| !c.is_ascii_alphanumeric())
            && after.is_none_or(|c| !c.is_ascii_alphanumeric())
    })
}

fn is_negative_option(opt: &DirectApprovalOption) -> bool {
    let raw = format!("{} {}", opt.label, opt.decision);
    let low = raw.to_ascii_lowercase();
    low.contains("deny")
        || low.contains("reject")
        || low.contains("cancel")
        || low.contains("decline")
        || low.contains("block")
        || low.contains("never")
        || raw.contains("拒绝")
        || raw.contains("取消")
        || raw.contains("不允许")
        || raw.contains("不批准")
        || raw.contains("禁止")
}

fn is_broad_option(opt: &DirectApprovalOption) -> bool {
    let raw = format!("{} {}", opt.label, opt.decision);
    let low = raw.to_ascii_lowercase();
    low.contains("always")
        || low.contains("forever")
        || low.contains("permanent")
        || low.contains("session")
        || low.contains("conversation")
        || low.contains("device")
        || low.contains("machine")
        || raw.contains("永久")
        || raw.contains("始终")
        || raw.contains("总是")
        || raw.contains("会话")
        || raw.contains("整机")
}

fn unsafe_decision_payload(opt: &DirectApprovalOption) -> bool {
    let decision = opt.decision.trim();
    decision.starts_with('{') || decision.contains("secretId")
}

fn is_positive_option(opt: &DirectApprovalOption) -> bool {
    if opt.destructive || is_negative_option(opt) || unsafe_decision_payload(opt) {
        return false;
    }
    let decision = opt.decision.trim().to_ascii_lowercase();
    let label = opt.label.trim().to_ascii_lowercase();
    decision.starts_with("allow")
        || decision.starts_with("approve")
        || matches!(
            decision.as_str(),
            "yes" | "ok" | "continue" | "confirm" | "accept" | "grant"
        )
        || opt.label.contains("允许")
        || opt.label.contains("同意")
        || opt.label.contains("确认")
        || opt.label.contains("继续")
        || opt.label.contains("批准")
        || matches!(
            label.as_str(),
            "yes" | "ok" | "continue" | "confirm" | "accept"
        )
}

/// High-risk operations stay with the owner even when a work-order grant is
/// broad. This mirrors the legacy protocol guard and also rejects opaque JSON
/// approval payloads, because their real effect cannot be scoped safely.
pub fn is_high_risk_approval_request(request: &DirectApprovalRequest) -> bool {
    if request.options.iter().any(unsafe_decision_payload) {
        return true;
    }
    let combined = format!(
        "{} {}",
        request.summary,
        request.display_hint.as_deref().unwrap_or("")
    );
    let cjk_terms = [
        "删除", "移除", "注销", "清空", "退出登录", "退出账户", "确认退出", "支付",
        "付款", "购买", "订阅", "充值", "转账", "密码", "更改邮箱", "停用", "封禁",
        "银行卡", "信用卡", "上传", "费用", "收费", "资费", "验证码", "身份核验",
        "切店", "选店", "切换门店", "更换门店", "改店",
    ];
    if cjk_terms.iter().any(|term| combined.contains(term)) {
        return true;
    }
    let lower = combined.to_ascii_lowercase();
    [
        "delete", "remove", "logout", "log out", "sign out", "payment", "purchase",
        "billing", "checkout", "subscribe", "charge", "transfer", "password", "deactivate",
        "reset account", "cardfill", "card_fill", "credit card", "credential", "oauth_revoke",
        "account_delete", "rm -rf", "format_disk", "upload", "switch store", "select store",
        "change store",
    ]
    .iter()
    .any(|term| lower.contains(term))
        || {
            let machine = [
                request.approval_type.as_deref().unwrap_or(""),
                request.tool_name.as_deref().unwrap_or(""),
                request.action_type.as_deref().unwrap_or(""),
            ]
            .join(" ")
            .to_ascii_lowercase();
            ["upload", "attach", "attachment", "select_store", "switch_store", "change_store", "store_switch"]
                .iter()
                .any(|term| machine.contains(term))
                || ["fee", "fees", "cost"]
                    .iter()
                    .any(|term| ascii_word(&lower, term) || ascii_word(&machine, term))
        }
}

/// Pick only a one-shot positive decision. Session/device/forever options are
/// deliberately excluded even when they are the easiest button to click.
pub fn single_use_decision(request: &DirectApprovalRequest) -> Option<String> {
    for target in [
        "allow_once",
        "approve_once",
        "allow_this_time",
        "allow",
        "approve",
        "grant",
        "accept",
        "confirm",
    ] {
        if let Some(opt) = request.options.iter().find(|o| {
            !o.destructive
                && !is_negative_option(o)
                && !is_broad_option(o)
                && !unsafe_decision_payload(o)
                && o.decision.trim().eq_ignore_ascii_case(target)
        }) {
            return Some(opt.decision.clone());
        }
    }
    if let Some(opt) = request.options.iter().find(|o| {
        if !is_positive_option(o) || is_broad_option(o) {
            return false;
        }
        let raw = format!("{} {}", o.label, o.decision).to_ascii_lowercase();
        raw.contains("once")
            || raw.contains("this time")
            || o.label.contains("单次")
            || o.label.contains("本次")
            || o.label.contains("仅一次")
    }) {
        return Some(opt.decision.clone());
    }
    if let Some(opt) = request
        .options
        .iter()
        .find(|o| is_positive_option(o) && !is_broad_option(o))
    {
        return Some(opt.decision.clone());
    }
    if request.options.is_empty() && request.provider.eq_ignore_ascii_case("muse") {
        return Some("allow_once".to_string());
    }
    None
}

pub fn infer_approval_request_facts(request: &DirectApprovalRequest) -> ApprovalRequestFacts {
    let combined = combined_text(request);
    let identity = has_any(
        &combined,
        &[
            "扫码",
            "二维码",
            "短信验证",
            "验证码",
            "指纹",
            "人脸",
            "生物识别",
            "身份核验",
            "登录验证",
            "scan qr",
            "qr code",
            "biometric",
            "fingerprint",
            "face id",
            "sms verification",
            "verification code",
            "login verification",
            "oauth",
            "sign in",
            "signin",
        ],
    );
    let system = has_any(
        &combined,
        &[
            "系统授权",
            "系统弹窗",
            "钥匙串",
            "辅助功能",
            "屏幕录制",
            "system authorization",
            "system dialog",
            "keychain",
            "accessibility permission",
            "screen recording",
            "password",
        ],
    );
    let publish = has_any(
        &combined,
        &[
            "publish",
            "post_video",
            "post_note",
            "post_content",
            "go_live",
            "发布",
            "发表",
            "上架",
            "投放",
            "改价",
            "改预算",
        ],
    );
    let external = publish
        || has_any(
            &combined,
            &[
                "send_reply",
                "send_message",
                "send_to_customer",
                "reply",
                "comment",
                "dm_",
                "direct_message",
                "submit_review",
                "customer",
                "对客",
                "发送给顾客",
                "回复顾客",
                "回复评价",
                "评论",
                "私信",
                "赔付",
            ],
        );
    let internal = has_any(
        &combined,
        &[
            "export",
            "download",
            "file",
            "artifact",
            "draft",
            "save",
            "upload_file",
            "attachment",
            "导出",
            "下载",
            "文件",
            "草稿",
            "原件",
            "素材",
            "保存",
            "内部交付",
        ],
    );
    let read = has_any(
        &combined,
        &[
            "egress",
            "browse",
            "read",
            "view",
            "fetch",
            "page",
            "inspect",
            "list",
            "open",
            "select_store",
            "switch_store",
            "读取",
            "查看",
            "翻页",
            "检索",
            "访问",
            "切店",
            "选店",
            "日期",
        ],
    );
    let action_kind = if identity {
        ACTION_IDENTITY_VERIFY
    } else if system {
        ACTION_SYSTEM_AUTH
    } else if publish {
        ACTION_PUBLISH
    } else if external {
        ACTION_EXTERNAL_WRITE
    } else if internal {
        ACTION_INTERNAL_WRITE
    } else if read {
        ACTION_READ
    } else {
        ACTION_UNKNOWN
    };
    let positive_count = request
        .options
        .iter()
        .filter(|o| is_positive_option(o))
        .count();
    let broad_positive = request
        .options
        .iter()
        .filter(|o| is_positive_option(o) && is_broad_option(o))
        .count();
    ApprovalRequestFacts {
        tool: {
            let raw = first_non_empty(&[
                request.tool_name.as_deref(),
                request.connector_slug.as_deref(),
                request.approval_type.as_deref(),
            ]);
            if raw.is_empty() {
                "unknown".into()
            } else {
                norm(&raw)
            }
        },
        action_kind: action_kind.into(),
        resource: first_non_empty(&[
            request.resource_hint.as_deref(),
            request.destination.as_deref(),
            request.connector_slug.as_deref(),
        ]),
        store_id: clean_token(request.store_id.as_deref()),
        platform: clean_token(request.platform.as_deref()),
        request_dedupe_id: clean_token(request.request_dedupe_id.as_deref()),
        identity_verification: identity,
        system_authorization: system,
        permanent_only: positive_count > 0
            && positive_count == broad_positive
            && single_use_decision(request).is_none(),
    }
}

fn stable_key(parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    format!("{:x}", hasher.finalize())[..32].to_string()
}

pub fn approval_action_key(grant_id: &str, request: &DirectApprovalRequest) -> String {
    let facts = infer_approval_request_facts(request);
    let dedupe = if facts.request_dedupe_id.is_empty() {
        request.approval_id.trim()
    } else {
        facts.request_dedupe_id.as_str()
    };
    stable_key(&[grant_id, dedupe])
}

fn scope_list_allows(list: &[String], value: &str) -> bool {
    if list.iter().any(|v| v.trim() == "*") {
        return true;
    }
    if value.trim().is_empty() {
        return false;
    }
    let wanted = norm(value);
    list.iter().any(|entry| {
        let scope = norm(entry);
        if scope.is_empty() {
            return false;
        }
        if let Some(prefix) = scope.strip_suffix('*') {
            return wanted.starts_with(prefix);
        }
        scope == wanted
    })
}

fn action_label(kind: &str) -> &'static str {
    match kind {
        ACTION_READ => "读取",
        ACTION_INTERNAL_WRITE => "内部写入/导出",
        ACTION_EXTERNAL_WRITE => "对外发送",
        ACTION_PUBLISH => "发布",
        ACTION_IDENTITY_VERIFY => "本人身份验证",
        ACTION_SYSTEM_AUTH => "系统授权",
        _ => "未识别动作",
    }
}

fn same_account(
    a: &Option<crate::storage::AccountKey>,
    b: &Option<crate::storage::AccountKey>,
) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.provider_id == y.provider_id && x.uuid.eq_ignore_ascii_case(&y.uuid)
        }
        _ => false,
    }
}

fn grant_mismatches(
    grant: &ApprovalGrant,
    context: &ApprovalCallContext,
    facts: &ApprovalRequestFacts,
    now_ms: u64,
) -> Vec<String> {
    let mut missing = Vec::new();
    if grant.status == ApprovalGrantStatus::Revoked {
        missing.push("授权已撤销".into());
    }
    if grant.status == ApprovalGrantStatus::Completed {
        missing.push("授权已结束".into());
    }
    if !context.decision_id.is_empty() && grant.decision_id != context.decision_id {
        missing.push("决策号".into());
    }
    if grant.rule_version != context.rule_version {
        missing.push("规则版本".into());
    }
    // Work-pass epoch must match exactly on both sides. A bound grant never
    // carries into a rotated dispatch, an unbound legacy grant never serves
    // an epoch-marked dispatch, and a bound grant cannot be verified by a
    // caller that supplies no epoch. Both empty stays legacy-compatible.
    if grant.work_epoch != context.work_epoch {
        missing.push("工作代次".into());
    }
    if !grant.subtask_id.is_empty() && grant.subtask_id != context.subtask_id {
        missing.push("子任务".into());
    }
    if let Some(group) = &grant.group_id {
        if context.group_id.as_ref() != Some(group) {
            missing.push("项目".into());
        }
    }
    if !grant.seat_id.is_empty() && grant.seat_id != context.seat_id {
        missing.push("执行席".into());
    }
    if grant.account.is_some() && !same_account(&grant.account, &context.account) {
        missing.push("账号".into());
    }
    if !grant.store_id.is_empty() {
        if !context.store_id.is_empty() && grant.store_id != context.store_id {
            missing.push("门店".into());
        }
        if context.store_id.is_empty() {
            missing.push("门店".into());
        }
        if !facts.store_id.is_empty() && facts.store_id != grant.store_id {
            missing.push("门店".into());
        }
    }
    if !grant.platform.is_empty() {
        if !context.platform.is_empty() && grant.platform != context.platform {
            missing.push("平台".into());
        }
        if context.platform.is_empty() {
            missing.push("平台".into());
        }
        if !facts.platform.is_empty() && facts.platform != grant.platform {
            missing.push("平台".into());
        }
    }
    if now_ms < grant.valid_from_ms || now_ms >= grant.expires_at_ms {
        missing.push("时间窗".into());
    }
    if grant.max_actions == 0 || grant.used_actions >= grant.max_actions {
        missing.push("次数".into());
    }
    if grant.tools.is_empty() || !scope_list_allows(&grant.tools, &facts.tool) {
        missing.push("工具".into());
    }
    if grant.resources.is_empty() || !scope_list_allows(&grant.resources, &facts.resource) {
        missing.push("资源".into());
    }
    let action_allowed = grant
        .actions
        .iter()
        .any(|a| a.trim() == "*" || norm(a) == facts.action_kind);
    if !action_allowed {
        missing.push(action_label(&facts.action_kind).into());
    }
    if facts.action_kind == ACTION_PUBLISH
        && !grant.publish_allowed
        && !missing.iter().any(|m| m == "发布")
    {
        missing.push("发布".into());
    }
    if facts.action_kind == ACTION_EXTERNAL_WRITE
        && !grant.external_send_allowed
        && !missing.iter().any(|m| m == "对外发送")
    {
        missing.push("对外发送".into());
    }
    missing.sort();
    missing.dedup();
    missing
}

fn supplement_only(missing: &[String]) -> bool {
    !missing.is_empty()
        && missing.iter().all(|m| {
            matches!(
                m.as_str(),
                "工具"
                    | "资源"
                    | "读取"
                    | "内部写入/导出"
                    | "对外发送"
                    | "发布"
                    | "次数"
                    | "时间窗"
                    | "单次许可选项"
            )
        })
}

fn retryable_reserved_pending_action(
    action: &ApprovalActionRecord,
    request: &DirectApprovalRequest,
    now_ms: u64,
) -> bool {
    // A stale Reserved record can be retried only while the platform is still
    // exposing that approval request as pending. Muse is the only connector that
    // currently supplies this trusted pending-approval observation. Business
    // sends such as offline review replies have no such observation; a timeout
    // alone must lead to a platform recheck, never another send.
    request.provider.trim().eq_ignore_ascii_case("muse")
        && action.status == ApprovalActionStatus::Reserved
        && action.approval_id == request.approval_id
        && now_ms.saturating_sub(action.last_seen_ms.max(action.first_seen_ms))
            >= RESERVED_PENDING_RETRY_AFTER_MS
}

/// Capture the Reserved action that an about-to-launch scoped decision submit
/// belongs to, when the receipt later arriving only identifies `approval_id`
/// + work order (the manual-resolve paths replaying `resolve_*_approval`).
/// The caller must invoke this BEFORE the async protocol submit and finalize
/// the returned key when the receipt comes back. Capturing up front is what
/// keeps a late receipt for the old attempt attributed to that attempt even
/// when the grant was revoked and re-granted — with a new Reserved row —
/// while the submit was in flight:
///
/// - a Reserved row qualifies only while its grant is still `Active`. A row
///   left over from a revoked, completed or superseded grant is stale and is
///   not a live attempt this submit could belong to;
/// - if exactly one live row matches, its action_key is returned and must be
///   carried across the await as the immutable attempt identity;
/// - if zero or more than one live row matches (e.g. two active grants hold
///   in-flight rows for the same popup, or two dedupe variants exist), the
///   request is genuinely ambiguous: `None` is returned so the caller keeps
///   every action pending for recheck instead of settling the wrong attempt.
///
/// Reserved rows are terminal-safe to leave: the pending-observation retry and
/// recheck paths recover them without consuming another action or resending.
pub fn pending_reserved_action_key(
    actions: &[ApprovalActionRecord],
    grants: &[ApprovalGrant],
    approval_id: &str,
    work_order_id: &str,
) -> Option<String> {
    let mut live = actions.iter().filter(|action| {
        action.status == ApprovalActionStatus::Reserved
            && action.approval_id == approval_id
            && action.work_order_id == work_order_id
            && grants
                .iter()
                .find(|grant| grant.id == action.grant_id)
                .is_some_and(|grant| grant.status == ApprovalGrantStatus::Active)
    });
    let only = live.next()?;
    if live.next().is_some() {
        return None;
    }
    Some(only.action_key.clone())
}

/// Re-validate a captured controlled-auto attempt immediately before its
/// decision submit. The reserve only authorized the attempt at that moment;
/// between the verdict and the actual protocol call the grant may have been
/// revoked, completed or expired, another end may already have written a
/// terminal state onto this action, or the work order may have been
/// re-dispatched under a new epoch. In any of those cases the controlled
/// action must pause for recheck instead of letting an unledgered decision
/// go out. `false` never authorizes anything; callers must not submit.
///
/// Epoch binding: the attempt's recorded epoch must equal the work order's
/// *current* epoch. After a re-dispatch rotated the order, an attempt
/// captured under the old pass would otherwise replay the previous 拍板 on
/// the new one. A missing order cannot be verified and fails closed.
pub fn captured_attempt_still_authorized(
    actions: &[ApprovalActionRecord],
    grants: &[ApprovalGrant],
    work_orders: &[WorkOrder],
    action_key: &str,
    now_ms: u64,
) -> bool {
    let Some(action) = live_action_index(actions, action_key).map(|i| &actions[i]) else {
        return false;
    };
    if action.status != ApprovalActionStatus::Reserved {
        return false;
    }
    let Some(grant) = grants.iter().find(|g| g.id == action.grant_id) else {
        return false;
    };
    let Some(order) = work_orders
        .iter()
        .find(|o| o.id == action.work_order_id)
    else {
        return false;
    };
    if order.work_epoch != action.work_epoch {
        return false;
    }
    grant.status == ApprovalGrantStatus::Active
        && now_ms >= grant.valid_from_ms
        && now_ms < grant.expires_at_ms
}

fn unattributed_action_key(
    context: &ApprovalCallContext,
    request: &DirectApprovalRequest,
) -> String {
    stable_key(&[&context.work_order_id, &request.approval_id])
}

/// Evaluate one tool approval against trusted work-order context. This function
/// is pure and deterministic; all endpoints must funnel through it instead of
/// interpreting page text or model output as authorization.
pub fn evaluate_scoped_approval(
    grants: &[ApprovalGrant],
    actions: &[ApprovalActionRecord],
    context: &ApprovalCallContext,
    request: &DirectApprovalRequest,
    now_ms: u64,
) -> ApprovalVerdict {
    let facts = infer_approval_request_facts(request);
    if context.work_order_id.trim().is_empty() {
        return ApprovalVerdict::NeedsHuman {
            reason: "缺少可信工单上下文，不能按页面或模型文字授权".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }
    if matches!(
        norm(&context.task_status).as_str(),
        "paused" | "done" | "failed" | "stopped" | "cancelled" | "canceled"
    ) {
        return ApprovalVerdict::NeedsHuman {
            reason: "工单已暂停、结束或失败，后续动作不再获批".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }
    if is_high_risk_approval_request(request) {
        return ApprovalVerdict::NeedsHuman {
            reason: "高危、支付、删除、凭据或 opaque 审批必须由本人判断".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }
    if facts.identity_verification || facts.system_authorization {
        return ApprovalVerdict::NeedsHuman {
            reason: "官方登录、身份核验或系统授权必须由本人完成".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }
    if facts.action_kind == ACTION_PUBLISH {
        return ApprovalVerdict::NeedsHuman {
            reason: "发布、投放、上架或改价不属于工单制作自动审批范围；只能暂停并交本人另行决定".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }

    let candidates: Vec<&ApprovalGrant> = grants
        .iter()
        .filter(|g| g.work_order_id == context.work_order_id)
        .collect();
    if candidates.is_empty() {
        return ApprovalVerdict::NeedsSupplement {
            missing: vec!["有效授权".into()],
            reason: "该工单没有仍处于授权范围的有效拍板记录".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    }

    // Idempotency is checked before validity so a replay after revocation or
    // restart is reconciled as the same action instead of becoming a new submit.
    for grant in &candidates {
        let key = approval_action_key(&grant.id, request);
        if let Some(existing) = actions
            .iter()
            .find(|a| a.action_key == key && !matches!(a.status, ApprovalActionStatus::Cancelled))
        {
            if retryable_reserved_pending_action(existing, request, now_ms) {
                continue;
            }
            return ApprovalVerdict::DuplicateHeld {
                reason: "同一业务请求已有审批动作，先回查平台结果，不重复送出".into(),
                action_key: key,
                grant_id: grant.id.clone(),
            };
        }
    }

    let mut best: Option<(&ApprovalGrant, Vec<String>)> = None;
    for grant in candidates {
        let missing = grant_mismatches(grant, context, &facts, now_ms);
        let replace = best
            .as_ref()
            .map_or(true, |(_, current)| missing.len() < current.len());
        if replace {
            best = Some((grant, missing));
        }
    }
    let Some((grant, missing)) = best else {
        return ApprovalVerdict::NeedsSupplement {
            missing: vec!["有效授权".into()],
            reason: "该工单没有仍处于授权范围的有效拍板记录".into(),
            action_key: unattributed_action_key(context, request),
            grant_id: None,
        };
    };
    let key = approval_action_key(&grant.id, request);
    if missing.is_empty() {
        if facts.permanent_only || single_use_decision(request).is_none() {
            return ApprovalVerdict::NeedsSupplement {
                missing: vec!["单次许可选项".into()],
                reason: "平台只提供永久、会话或整机授权，不能盲点；需改用单次或严格限定权限".into(),
                action_key: key,
                grant_id: Some(grant.id.clone()),
            };
        }
        return ApprovalVerdict::AutoAllowOnce {
            decision: single_use_decision(request).unwrap_or_else(|| "allow_once".into()),
            action_key: key,
            grant_id: grant.id.clone(),
            reason: "工单、席位、账号、门店、工具、资源、版本、时段和次数均吻合".into(),
        };
    }
    if supplement_only(&missing) {
        ApprovalVerdict::NeedsSupplement {
            reason: format!("超出已批范围，需补批：{}", missing.join("、")),
            missing,
            action_key: key,
            grant_id: Some(grant.id.clone()),
        }
    } else {
        ApprovalVerdict::NeedsHuman {
            reason: format!("请求与已批范围不一致，暂停自动处理：{}", missing.join("、")),
            action_key: key,
            grant_id: Some(grant.id.clone()),
        }
    }
}

fn clean_reason(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(180)
        .collect::<String>()
}

fn push_event(events: &mut Vec<ApprovalEvent>, event: ApprovalEvent) {
    if event.id.is_empty() || events.iter().any(|e| e.id == event.id) {
        return;
    }
    events.push(event);
    if events.len() > MAX_APPROVAL_EVENTS {
        let overflow = events.len() - MAX_APPROVAL_EVENTS;
        events.drain(..overflow);
    }
}

fn event_base(
    kind: ApprovalEventKind,
    grant: Option<&ApprovalGrant>,
    context: &ApprovalCallContext,
    request: &DirectApprovalRequest,
    action_key: &str,
    now_ms: u64,
    device_id: &str,
) -> ApprovalEvent {
    let facts = infer_approval_request_facts(request);
    ApprovalEvent {
        id: stable_key(&[&format!("{:?}", kind), action_key, &now_ms.to_string()]),
        at_ms: now_ms,
        kind,
        grant_id: grant.map(|g| g.id.clone()).unwrap_or_default(),
        decision_id: grant
            .map(|g| g.decision_id.clone())
            .unwrap_or_else(|| context.decision_id.clone()),
        rule_version: grant
            .map(|g| g.rule_version.clone())
            .unwrap_or_else(|| context.rule_version.clone()),
        work_order_id: context.work_order_id.clone(),
        work_epoch: context.work_epoch.clone(),
        approval_id: request.approval_id.clone(),
        action_key: action_key.into(),
        actor: grant.map(|g| g.created_by.clone()).unwrap_or_default(),
        device_id: device_id.into(),
        outcome: String::new(),
        reason: String::new(),
        supplement_delta: Vec::new(),
        target_alias: if context.store_id.is_empty() {
            "未标明门店".into()
        } else {
            context.store_id.clone()
        },
        tool: facts.tool,
        action: facts.action_kind,
        store_id: context.store_id.clone(),
    }
}

/// Atomically reserve a one-shot action and append the redacted audit record.
/// The reservation is made before the protocol call. If the process crashes,
/// reconciliation sees the unique action instead of retrying blindly.
pub fn reserve_scoped_approval(
    grants: &mut [ApprovalGrant],
    actions: &mut Vec<ApprovalActionRecord>,
    events: &mut Vec<ApprovalEvent>,
    context: &ApprovalCallContext,
    request: &DirectApprovalRequest,
    now_ms: u64,
    device_id: &str,
) -> ApprovalReserveOutcome {
    match evaluate_scoped_approval(grants, actions, context, request, now_ms) {
        ApprovalVerdict::AutoAllowOnce {
            decision,
            action_key,
            grant_id,
            reason,
        } => {
            let Some(index) = grants.iter().position(|g| g.id == grant_id) else {
                return ApprovalReserveOutcome::NotApproved(ApprovalVerdict::NeedsHuman {
                    reason: "授权记录在判定后消失".into(),
                    action_key,
                    grant_id: Some(grant_id),
                });
            };
            if let Some(action_index) = actions.iter().position(|a| {
                a.action_key == action_key && !matches!(a.status, ApprovalActionStatus::Cancelled)
            }) {
                if !retryable_reserved_pending_action(&actions[action_index], request, now_ms) {
                    return ApprovalReserveOutcome::DuplicateHeld {
                        action_key,
                        grant_id,
                        reason: "同一业务请求已有审批动作".into(),
                    };
                }
                actions[action_index].last_seen_ms = now_ms;
                actions[action_index].device_id = device_id.into();
                actions[action_index].seat_id = context.seat_id.clone();
                actions[action_index].account = context.account.clone();
                actions[action_index].work_epoch = context.work_epoch.clone();
                actions[action_index].result_note =
                    "平台仍显示同一审批待处理，复用原预留恢复提交".into();
                let existing_decision = actions[action_index].decision.clone();
                let grant = &grants[index];
                let mut event = event_base(
                    ApprovalEventKind::AutoAllowOnce,
                    Some(grant),
                    context,
                    request,
                    &action_key,
                    now_ms,
                    device_id,
                );
                event.outcome = "retry_reserved_pending".into();
                event.reason =
                    "超过协议提交保护窗后审批仍待处理；复用原动作恢复，不增加授权次数".into();
                push_event(events, event);
                return ApprovalReserveOutcome::AutoAllowOnce {
                    decision: existing_decision,
                    action_key,
                    grant_id,
                };
            }
            let facts = infer_approval_request_facts(request);
            grants[index].used_actions = grants[index].used_actions.saturating_add(1);
            grants[index].updated_at_ms = now_ms;
            let grant = &grants[index];
            actions.push(ApprovalActionRecord {
                action_key: action_key.clone(),
                approval_id: request.approval_id.clone(),
                request_dedupe_id: facts.request_dedupe_id.clone(),
                grant_id: grant.id.clone(),
                decision_id: grant.decision_id.clone(),
                rule_version: grant.rule_version.clone(),
                work_order_id: grant.work_order_id.clone(),
                subtask_id: context.subtask_id.clone(),
                work_epoch: context.work_epoch.clone(),
                seat_id: context.seat_id.clone(),
                account: context.account.clone(),
                account_alias: grant.account_alias.clone(),
                store_id: context.store_id.clone(),
                platform: context.platform.clone(),
                tool: facts.tool,
                action: facts.action_kind,
                resource: facts.resource,
                decision: decision.clone(),
                status: ApprovalActionStatus::Reserved,
                first_seen_ms: now_ms,
                last_seen_ms: now_ms,
                device_id: device_id.into(),
                protocol_status: 0,
                unknown_rechecks: 0,
                result_note: String::new(),
            });
            if actions.len() > MAX_APPROVAL_ACTIONS {
                let overflow = actions.len() - MAX_APPROVAL_ACTIONS;
                actions.drain(..overflow);
            }
            let mut event = event_base(
                ApprovalEventKind::AutoAllowOnce,
                Some(grant),
                context,
                request,
                &action_key,
                now_ms,
                device_id,
            );
            event.outcome = "reserved_single_use".into();
            event.reason = clean_reason(&reason);
            push_event(events, event);
            ApprovalReserveOutcome::AutoAllowOnce {
                decision,
                action_key,
                grant_id,
            }
        }
        ApprovalVerdict::DuplicateHeld {
            reason,
            action_key,
            grant_id,
        } => ApprovalReserveOutcome::DuplicateHeld {
            action_key,
            grant_id,
            reason,
        },
        other => {
            let (kind, action_key, grant_id, reason, missing) = match &other {
                ApprovalVerdict::NeedsSupplement {
                    missing,
                    reason,
                    action_key,
                    grant_id,
                } => (
                    ApprovalEventKind::SupplementRequired,
                    action_key.clone(),
                    grant_id.clone(),
                    reason.clone(),
                    missing.clone(),
                ),
                ApprovalVerdict::NeedsHuman {
                    reason,
                    action_key,
                    grant_id,
                } => (
                    ApprovalEventKind::ManualRequired,
                    action_key.clone(),
                    grant_id.clone(),
                    reason.clone(),
                    Vec::new(),
                ),
                ApprovalVerdict::DuplicateHeld {
                    reason,
                    action_key,
                    grant_id,
                } => (
                    ApprovalEventKind::DuplicateHeld,
                    action_key.clone(),
                    Some(grant_id.clone()),
                    reason.clone(),
                    Vec::new(),
                ),
                ApprovalVerdict::AutoAllowOnce { .. } => unreachable!(),
            };
            let grant = grant_id
                .as_ref()
                .and_then(|id| grants.iter().find(|g| &g.id == id));
            let mut event = event_base(
                kind,
                grant,
                context,
                request,
                &action_key,
                now_ms,
                device_id,
            );
            event.id = stable_key(&[&format!("{:?}", kind), &action_key]);
            event.outcome = "held".into();
            event.reason = clean_reason(&reason);
            event.supplement_delta = missing;
            push_event(events, event);
            ApprovalReserveOutcome::NotApproved(other)
        }
    }
}

/// The ledger row an action key currently refers to. A cancelled stale
/// reservation leaves its row behind and a later reserve of the same key
/// appends a fresh one, so "first row with this key" can be the dead one.
/// Prefer the newest non-cancelled row; fall back to the newest row.
pub fn live_action_index(actions: &[ApprovalActionRecord], action_key: &str) -> Option<usize> {
    actions
        .iter()
        .rposition(|a| a.action_key == action_key && a.status != ApprovalActionStatus::Cancelled)
        .or_else(|| actions.iter().rposition(|a| a.action_key == action_key))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnknownWriteRecheckBudget {
    pub used: u32,
    pub remaining: u32,
    pub automatic_recheck_allowed: bool,
}

pub fn unknown_write_recheck_budget(action: &ApprovalActionRecord) -> UnknownWriteRecheckBudget {
    let used = action.unknown_rechecks;
    let remaining = MAX_UNKNOWN_WRITE_READONLY_RECHECKS.saturating_sub(used);
    UnknownWriteRecheckBudget {
        used,
        remaining,
        automatic_recheck_allowed: action.status == ApprovalActionStatus::ResultUnknown
            && remaining > 0,
    }
}

/// Terminal statuses stick: once an attempt is settled — confirmed sent,
/// already processed, definitively failed or closed — a late or replayed
/// receipt must never regress or flip it. Across restarts the same receipt
/// is often delivered twice (and a stale timeout can arrive *after* the
/// platform confirmation); overwriting blindly would turn a proven send back
/// into "unknown" and corrupt the ledger the recovery and tally paths read.
fn approval_action_status_terminal(status: ApprovalActionStatus) -> bool {
    matches!(
        status,
        ApprovalActionStatus::DecisionSent
            | ApprovalActionStatus::AlreadyProcessed
            | ApprovalActionStatus::Failed
            | ApprovalActionStatus::Cancelled
            | ApprovalActionStatus::Blocked
    )
}

pub fn finalize_approval_action(
    actions: &mut [ApprovalActionRecord],
    events: &mut Vec<ApprovalEvent>,
    action_key: &str,
    status: ApprovalActionStatus,
    protocol_status: u32,
    note: &str,
    now_ms: u64,
    device_id: &str,
) -> bool {
    let Some(index) = live_action_index(actions, action_key) else {
        return false;
    };
    let current = actions[index].status;
    if approval_action_status_terminal(current) {
        if current != status {
            return false;
        }
        // Idempotent replay of the same terminal receipt: refresh liveness
        // only — the first write owns the outcome, no duplicate mutation.
        actions[index].last_seen_ms = now_ms;
        return true;
    }
    if current == ApprovalActionStatus::ResultUnknown
        && status == ApprovalActionStatus::ResultUnknown
    {
        actions[index].unknown_rechecks = actions[index].unknown_rechecks.saturating_add(1);
    }
    actions[index].status = status;
    actions[index].last_seen_ms = now_ms;
    actions[index].protocol_status = protocol_status;
    actions[index].result_note = clean_reason(note);
    if matches!(
        status,
        ApprovalActionStatus::ResultUnknown
            | ApprovalActionStatus::Failed
            | ApprovalActionStatus::Cancelled
    ) {
        let a = &actions[index];
        let kind = if status == ApprovalActionStatus::ResultUnknown {
            ApprovalEventKind::DecisionResultUnknown
        } else {
            ApprovalEventKind::DecisionFailed
        };
        push_event(
            events,
            ApprovalEvent {
                id: stable_key(&[&format!("{:?}", kind), action_key, &now_ms.to_string()]),
                at_ms: now_ms,
                kind,
                grant_id: a.grant_id.clone(),
                decision_id: a.decision_id.clone(),
                rule_version: a.rule_version.clone(),
                work_order_id: a.work_order_id.clone(),
                work_epoch: a.work_epoch.clone(),
                approval_id: a.approval_id.clone(),
                action_key: action_key.into(),
                actor: String::new(),
                device_id: device_id.into(),
                outcome: format!("{:?}", status),
                reason: clean_reason(note),
                supplement_delta: Vec::new(),
                target_alias: a.store_id.clone(),
                tool: a.tool.clone(),
                action: a.action.clone(),
                store_id: a.store_id.clone(),
            },
        );
    }
    true
}

/// Handoff inherits the original decision, remaining count and expiry exactly.
/// It may replace the executor binding but can never widen tools, resources,
/// action kinds, time window or count.
pub fn apply_approval_handoff(
    grant: &mut ApprovalGrant,
    from_seat_id: &str,
    from_account: Option<crate::storage::AccountKey>,
    to_seat_id: &str,
    to_account: Option<crate::storage::AccountKey>,
    by: &str,
    reason: &str,
    now_ms: u64,
) -> Result<(), String> {
    if grant.status != ApprovalGrantStatus::Active {
        return Err("授权已撤销或结束，不能交接".into());
    }
    if to_seat_id.trim().is_empty() {
        return Err("交接后的执行席不能为空".into());
    }
    if !from_seat_id.trim().is_empty() && grant.seat_id != from_seat_id {
        return Err("当前执行席与交接来源不一致".into());
    }
    if from_account.is_some() && !same_account(&grant.account, &from_account) {
        return Err("当前执行账号与交接来源不一致".into());
    }
    let next_account = to_account.or_else(|| grant.account.clone());
    grant.handoffs.push(ApprovalHandoff {
        at_ms: now_ms,
        from_seat_id: grant.seat_id.clone(),
        to_seat_id: to_seat_id.trim().into(),
        from_account: grant.account.clone(),
        to_account: next_account.clone(),
        by: by.into(),
        reason: clean_reason(reason),
    });
    grant.seat_id = to_seat_id.trim().into();
    grant.account = next_account;
    grant.updated_at_ms = now_ms;
    Ok(())
}

fn merge_handoffs(a: &[ApprovalHandoff], b: &[ApprovalHandoff]) -> Vec<ApprovalHandoff> {
    let mut out = a.to_vec();
    for item in b {
        if !out.iter().any(|x| {
            x.at_ms == item.at_ms
                && x.to_seat_id == item.to_seat_id
                && same_account(&x.to_account, &item.to_account)
        }) {
            out.push(item.clone());
        }
    }
    out.sort_by_key(|h| h.at_ms);
    out
}

fn intersect_tokens(a: &[String], b: &[String]) -> Vec<String> {
    if a.iter().any(|v| v.trim() == "*") {
        return b.to_vec();
    }
    if b.iter().any(|v| v.trim() == "*") {
        return a.to_vec();
    }
    a.iter().filter(|v| b.contains(v)).cloned().collect()
}

/// Merge two replicas conservatively. Revocation is terminal, used count never
/// decreases, and conflicting scope replicas intersect rather than widen.
pub fn merge_approval_grant(local: &ApprovalGrant, remote: &ApprovalGrant) -> ApprovalGrant {
    let mut base = if remote.updated_at_ms > local.updated_at_ms {
        remote.clone()
    } else {
        local.clone()
    };
    base.used_actions = local.used_actions.max(remote.used_actions);
    base.handoffs = merge_handoffs(&local.handoffs, &remote.handoffs);
    if let Some(last) = base.handoffs.last() {
        base.seat_id = last.to_seat_id.clone();
        base.account = last.to_account.clone();
    }
    base.valid_from_ms = local.valid_from_ms.max(remote.valid_from_ms);
    base.expires_at_ms = local.expires_at_ms.min(remote.expires_at_ms);
    if local.work_epoch != remote.work_epoch {
        base.work_epoch = String::new();
    }
    base.max_actions = local.max_actions.min(remote.max_actions);
    base.tools = intersect_tokens(&local.tools, &remote.tools);
    base.resources = intersect_tokens(&local.resources, &remote.resources);
    base.actions = intersect_tokens(&local.actions, &remote.actions);
    base.publish_allowed = local.publish_allowed && remote.publish_allowed;
    base.external_send_allowed = local.external_send_allowed && remote.external_send_allowed;
    if local.status == ApprovalGrantStatus::Revoked || remote.status == ApprovalGrantStatus::Revoked
    {
        let revoked = if local.revoked_at_ms >= remote.revoked_at_ms {
            local
        } else {
            remote
        };
        base.status = ApprovalGrantStatus::Revoked;
        base.revoked_at_ms = revoked.revoked_at_ms;
        base.revoke_reason = revoked.revoke_reason.clone();
        base.updated_at_ms = base.updated_at_ms.max(revoked.updated_at_ms);
    } else if local.status == ApprovalGrantStatus::Completed
        || remote.status == ApprovalGrantStatus::Completed
    {
        base.status = ApprovalGrantStatus::Completed;
    }
    base
}

fn approval_action_receipt_rank(status: ApprovalActionStatus) -> u8 {
    if approval_action_status_terminal(status) {
        3
    } else if status == ApprovalActionStatus::ResultUnknown {
        2
    } else {
        1
    }
}

pub fn merge_approval_actions(
    local: &mut Vec<ApprovalActionRecord>,
    incoming: Vec<ApprovalActionRecord>,
) -> usize {
    let mut changed = 0;
    for item in incoming {
        let live_index = live_action_index(local.as_slice(), &item.action_key);
        match live_index {
            Some(index) => {
                // A cancelled stale reservation may be followed by a fresh row
                // with the same key. The first-seen stamp is the only stable
                // attempt boundary on the wire; a row belonging to a later
                // attempt must append, never overwrite the closed historical row.
                let fresh_attempt_after_cancel = local[index].status
                    == ApprovalActionStatus::Cancelled
                    && item.first_seen_ms > local[index].first_seen_ms;
                if fresh_attempt_after_cancel {
                    local.push(item);
                    changed += 1;
                    continue;
                }
                // Evidence rank is stronger than wall-clock order. A terminal
                // receipt resolves unknown even when reconnect clock skew makes
                // it look older; unknown in turn proves more than a bare
                // reservation because a submit may already have happened.
                // Conflicting terminal receipts never flip one another here:
                // the first terminal outcome stays sticky exactly as in the
                // single-process finalize path.
                let cur = &mut local[index];
                let merged_unknown_rechecks = cur.unknown_rechecks.max(item.unknown_rechecks);
                let mut row_changed = false;
                if cur.unknown_rechecks != merged_unknown_rechecks {
                    cur.unknown_rechecks = merged_unknown_rechecks;
                    row_changed = true;
                }
                let cur_rank = approval_action_receipt_rank(cur.status);
                let item_rank = approval_action_receipt_rank(item.status);
                let replace = if cur_rank == 3 && item_rank == 3 {
                    cur.status == item.status && item.last_seen_ms > cur.last_seen_ms
                } else if cur_rank != item_rank {
                    item_rank > cur_rank
                } else {
                    item.last_seen_ms > cur.last_seen_ms
                };
                if replace {
                    let first = cur.first_seen_ms.min(item.first_seen_ms);
                    *cur = item;
                    cur.first_seen_ms = first;
                    cur.unknown_rechecks = merged_unknown_rechecks;
                    row_changed = true;
                }
                if row_changed {
                    changed += 1;
                }
            }
            None => {
                local.push(item);
                changed += 1;
            }
        }
    }
    if local.len() > MAX_APPROVAL_ACTIONS {
        let overflow = local.len() - MAX_APPROVAL_ACTIONS;
        local.drain(..overflow);
    }
    changed
}

pub fn merge_approval_events(
    local: &mut Vec<ApprovalEvent>,
    incoming: Vec<ApprovalEvent>,
) -> usize {
    let mut changed = 0;
    for item in incoming {
        if !item.id.is_empty() && !local.iter().any(|x| x.id == item.id) {
            local.push(item);
            changed += 1;
        }
    }
    local.sort_by_key(|e| e.at_ms);
    if local.len() > MAX_APPROVAL_EVENTS {
        let overflow = local.len() - MAX_APPROVAL_EVENTS;
        local.drain(..overflow);
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::ProviderId;
    use crate::storage::{
        AccountKey, ApprovalActionRecord, ApprovalActionStatus, ApprovalCallContext, ApprovalEvent,
        ApprovalGrant, ApprovalGrantStatus, DirectApprovalOption, DirectApprovalRequest, WorkOrder,
        WorkOrderSourceKind, WorkOrderStatus,
    };

    const NOW: u64 = 1_800_000_000_000;

    fn account() -> AccountKey {
        AccountKey {
            provider_id: ProviderId::parse("muse").unwrap(),
            uuid: "11111111-1111-1111-1111-111111111111".into(),
        }
    }

    fn grant() -> ApprovalGrant {
        ApprovalGrant {
            id: "grant-1".into(),
            decision_id: "decision-1".into(),
            rule_version: "3".into(),
            work_order_id: "cycle-decision-1".into(),
            subtask_id: String::new(),
            work_epoch: String::new(),
            group_id: Some("group-1".into()),
            seat_id: "content-director".into(),
            account: Some(account()),
            account_alias: "01 抖音".into(),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            tools: vec!["web".into(), "file".into(), "export".into()],
            resources: vec!["project:h48".into(), "store:suhanghui".into()],
            actions: vec![ACTION_READ.into(), ACTION_INTERNAL_WRITE.into()],
            publish_allowed: false,
            external_send_allowed: false,
            valid_from_ms: NOW - 60_000,
            expires_at_ms: NOW + 3_600_000,
            max_actions: 3,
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
            group_id: Some("group-1".into()),
            work_order_id: "cycle-decision-1".into(),
            subtask_id: String::new(),
            decision_id: "decision-1".into(),
            rule_version: "3".into(),
            work_epoch: String::new(),
            seat_id: "content-director".into(),
            account: Some(account()),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            session_id: "reply-1".into(),
            device_id: "mac-a".into(),
            task_status: String::new(),
        }
    }

    fn option(label: &str, decision: &str) -> DirectApprovalOption {
        DirectApprovalOption {
            label: label.into(),
            decision: decision.into(),
            destructive: false,
        }
    }

    fn request(id: &str, action_type: &str, summary: &str) -> DirectApprovalRequest {
        DirectApprovalRequest {
            provider: "muse".into(),
            approval_id: id.into(),
            conversation_id: Some("conversation-1".into()),
            dispatch_id: None,
            display_hint: Some(format!("tool_consent | export | {action_type}")),
            message_revision: Some(1),
            allow_always_scope: None,
            input_mode: None,
            input_placeholder: None,
            summary: summary.into(),
            options: vec![option("仅本次允许", "allow_once"), option("拒绝", "deny")],
            approval_type: Some("tool_consent".into()),
            tool_name: Some("export".into()),
            action_type: Some(action_type.into()),
            resource_hint: Some("project:h48".into()),
            destination: None,
            connector_slug: None,
            store_id: Some("suhanghui".into()),
            platform: Some("douyin".into()),
            request_dedupe_id: None,
        }
    }

    fn reserve_ok(
        grants: &mut Vec<ApprovalGrant>,
        actions: &mut Vec<ApprovalActionRecord>,
        events: &mut Vec<ApprovalEvent>,
        req: &DirectApprovalRequest,
    ) -> String {
        match reserve_scoped_approval(grants, actions, events, &context(), req, NOW, "mac-a") {
            ApprovalReserveOutcome::AutoAllowOnce {
                decision,
                action_key,
                ..
            } => {
                assert_eq!(decision, "allow_once");
                action_key
            }
            other => panic!("expected auto approval, got {other:?}"),
        }
    }

    #[test]
    fn repeated_steps_in_same_work_order_use_single_allow_and_count_down() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        for id in ["a-1", "a-2", "a-3"] {
            let req = request(id, "export_file", "导出项目草稿");
            reserve_ok(&mut grants, &mut actions, &mut events, &req);
        }
        assert_eq!(grants[0].used_actions, 3);
        assert_eq!(actions.len(), 3);
        assert!(events
            .iter()
            .all(|e| e.decision_id == "decision-1" && e.rule_version == "3"));

        let req = request("a-4", "export_file", "继续导出项目草稿");
        let verdict = evaluate_scoped_approval(&grants, &actions, &context(), &req, NOW);
        assert!(
            matches!(verdict, ApprovalVerdict::NeedsSupplement { ref missing, .. } if missing.iter().any(|m| m.contains("次数"))),
            "{verdict:?}"
        );
    }

    #[test]
    fn single_use_is_preferred_and_permanent_only_is_never_clicked() {
        let mut req = request("a-single", "read_page", "读取门店页面");
        req.options.push(option("始终允许", "allow_always"));
        match evaluate_scoped_approval(&[grant()], &[], &context(), &req, NOW) {
            ApprovalVerdict::AutoAllowOnce { decision, .. } => assert_eq!(decision, "allow_once"),
            other => panic!("expected single-use auto approval, got {other:?}"),
        }

        req.approval_id = "a-permanent".into();
        req.options = vec![option("始终允许", "allow_always"), option("拒绝", "deny")];
        let verdict = evaluate_scoped_approval(&[grant()], &[], &context(), &req, NOW);
        assert!(
            matches!(verdict, ApprovalVerdict::NeedsSupplement { ref missing, .. } if missing.iter().any(|m| m.contains("单次"))),
            "{verdict:?}"
        );
    }

    #[test]
    fn b05_store_upload_fees_publish_and_identity_need_owner() {
        for (id, action, summary) in [
            ("b05-upload", "upload_file", "上传附件"),
            ("b05-store", "select_store", "切换门店"),
            ("b05-fee", "export_file", "继续前请确认费用"),
            ("b05-publish", "publish_post", "发布抖音视频"),
            ("b05-identity", "scan_login", "请扫码完成身份核验"),
        ] {
            let req = request(id, action, summary);
            let verdict = evaluate_scoped_approval(&[grant()], &[], &context(), &req, NOW);
            assert!(
                matches!(verdict, ApprovalVerdict::NeedsHuman { .. }),
                "{summary} 必须停下转本人，得到 {verdict:?}"
            );
        }

        let mut read_req = request("b05-read", "read_page", "读取门店页面");
        read_req.tool_name = Some("web".into());
        read_req.display_hint = Some("tool_consent | web | read_page".into());
        let mut read_grant = grant();
        read_grant.actions = vec![ACTION_READ.into()];
        assert!(matches!(
            evaluate_scoped_approval(&[read_grant], &[], &context(), &read_req, NOW),
            ApprovalVerdict::AutoAllowOnce { .. }
        ));
    }

    #[test]
    fn read_only_scope_does_not_turn_into_customer_send_or_publish() {
        let req = request("send-1", "send_reply", "发送给顾客");
        let verdict = evaluate_scoped_approval(&[grant()], &[], &context(), &req, NOW);
        assert!(
            matches!(verdict, ApprovalVerdict::NeedsSupplement { missing: ref got, .. } if got.iter().any(|m| m.contains("对外发送"))),
            "send_reply: {verdict:?}"
        );

        let req = request("publish-1", "publish_post", "发布抖音视频");
        let verdict = evaluate_scoped_approval(&[grant()], &[], &context(), &req, NOW);
        assert!(
            matches!(verdict, ApprovalVerdict::NeedsHuman { ref reason, .. } if reason.contains("发布") || reason.contains("投放")),
            "publish_post: {verdict:?}"
        );
    }

    #[test]
    fn duplicate_business_request_is_held_once_even_on_second_device() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut req = request("approval-device-a", "export_file", "导出项目草稿");
        req.request_dedupe_id = Some("business-submit-1".into());
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);

        let mut replay = req.clone();
        replay.approval_id = "approval-device-b".into();
        let mut b_context = context();
        b_context.device_id = "mac-b".into();
        let outcome = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &b_context,
            &replay,
            NOW + 1,
            "mac-b",
        );
        assert!(
            matches!(outcome, ApprovalReserveOutcome::DuplicateHeld { ref action_key, .. } if action_key == &key),
            "{outcome:?}"
        );
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn stale_reserved_pending_request_retries_without_using_another_action() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("retry-1", "export_file", "导出项目草稿");
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);
        assert_eq!(grants[0].used_actions, 1);

        let early = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW + 30_000,
            "mac-b",
        );
        assert!(matches!(early, ApprovalReserveOutcome::DuplicateHeld { .. }), "{early:?}");

        let retry = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW + 61_000,
            "mac-b",
        );
        assert!(
            matches!(retry, ApprovalReserveOutcome::AutoAllowOnce { ref action_key, .. } if action_key == &key),
            "{retry:?}"
        );
        assert_eq!(actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions[0].last_seen_ms, NOW + 61_000);

        let immediate_second_retry = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW + 62_000,
            "mac-c",
        );
        assert!(
            matches!(immediate_second_retry, ApprovalReserveOutcome::DuplicateHeld { .. }),
            "{immediate_second_retry:?}"
        );
        assert_eq!(actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);
    }

    #[test]
    fn offline_review_reserved_action_never_retries_on_timeout_alone() {
        let mut g = grant();
        g.actions.push(ACTION_EXTERNAL_WRITE.into());
        g.external_send_allowed = true;
        let mut grants = vec![g];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut req = request("review-reply-1", "send_review_reply", "回复门店评价");
        req.provider = "h49_review_reply".into();
        req.request_dedupe_id = Some("douyin|merchant-a|suhanghui|review-1".into());
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);
        let outcome = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW + 61_000,
            "windows-a",
        );
        assert!(
            matches!(outcome, ApprovalReserveOutcome::DuplicateHeld { ref action_key, .. } if action_key == &key),
            "{outcome:?}"
        );
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn unknown_write_readonly_recheck_budget_survives_restart_and_stops_at_limit() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("unknown-write-1", "export_file", "导出项目草稿");
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);

        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            &key,
            ApprovalActionStatus::ResultUnknown,
            0,
            "提交回执丢失",
            NOW + 1,
            "mac-a",
        ));
        assert_eq!(actions[0].unknown_rechecks, 0);
        let initial = unknown_write_recheck_budget(&actions[0]);
        assert_eq!(initial.used, 0);
        assert_eq!(initial.remaining, MAX_UNKNOWN_WRITE_READONLY_RECHECKS);
        assert!(initial.automatic_recheck_allowed);

        let mut restored_actions: Vec<ApprovalActionRecord> = serde_json::from_str(
            &serde_json::to_string(&actions).expect("serialize actions"),
        )
        .expect("restore actions");
        let mut restored_events: Vec<ApprovalEvent> = serde_json::from_str(
            &serde_json::to_string(&events).expect("serialize events"),
        )
        .expect("restore events");
        assert_eq!(restored_actions[0].unknown_rechecks, 0);

        assert!(finalize_approval_action(
            &mut restored_actions,
            &mut restored_events,
            &key,
            ApprovalActionStatus::ResultUnknown,
            0,
            "第一次只读补查仍未明",
            NOW + 2,
            "mac-a",
        ));
        let first = unknown_write_recheck_budget(&restored_actions[0]);
        assert_eq!(first.used, 1);
        assert_eq!(first.remaining, 1);
        assert!(first.automatic_recheck_allowed);

        assert!(finalize_approval_action(
            &mut restored_actions,
            &mut restored_events,
            &key,
            ApprovalActionStatus::ResultUnknown,
            0,
            "第二次只读补查仍未明",
            NOW + 3,
            "mac-a",
        ));
        let exhausted = unknown_write_recheck_budget(&restored_actions[0]);
        assert_eq!(exhausted.used, MAX_UNKNOWN_WRITE_READONLY_RECHECKS);
        assert_eq!(exhausted.remaining, 0);
        assert!(!exhausted.automatic_recheck_allowed);
        assert_eq!(restored_actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);
    }

    #[test]
    fn sync_merge_never_decreases_unknown_recheck_budget() {
        let mut local_row = reserved_action("action-budget", "grant-1", "approval-1", NOW);
        local_row.status = ApprovalActionStatus::ResultUnknown;
        local_row.unknown_rechecks = 2;
        local_row.last_seen_ms = NOW + 100;
        let mut newer_lower = local_row.clone();
        newer_lower.unknown_rechecks = 1;
        newer_lower.last_seen_ms = NOW + 200;
        let mut local = vec![local_row];
        assert_eq!(
            merge_approval_actions(&mut local, vec![newer_lower]),
            1
        );
        assert_eq!(local[0].last_seen_ms, NOW + 200);
        assert_eq!(local[0].unknown_rechecks, 2);

        let mut newer_zero = reserved_action("action-budget-2", "grant-1", "approval-1", NOW + 300);
        newer_zero.status = ApprovalActionStatus::ResultUnknown;
        newer_zero.last_seen_ms = NOW + 300;
        let mut older_higher = newer_zero.clone();
        older_higher.unknown_rechecks = 2;
        older_higher.last_seen_ms = NOW + 200;
        let mut local = vec![newer_zero];
        assert_eq!(
            merge_approval_actions(&mut local, vec![older_higher]),
            1
        );
        assert_eq!(local[0].last_seen_ms, NOW + 300);
        assert_eq!(local[0].unknown_rechecks, 2);
    }

    #[test]
    fn revoke_expiry_version_store_and_account_mismatch_all_stop_auto_approval() {
        for name in ["revoked", "expired", "version", "store", "account"] {
            let mut g = grant();
            let mut c = context();
            match name {
                "revoked" => {
                    g.status = ApprovalGrantStatus::Revoked;
                    g.revoked_at_ms = NOW;
                }
                "expired" => g.expires_at_ms = NOW - 1,
                "version" => c.rule_version = "4".into(),
                "store" => c.store_id = "other-store".into(),
                "account" => {
                    c.account = Some(AccountKey {
                        provider_id: ProviderId::parse("muse").unwrap(),
                        uuid: "22222222-2222-2222-2222-222222222222".into(),
                    });
                }
                _ => unreachable!(),
            }
            let req = request(&format!("req-{name}"), "read_page", "读取门店页面");
            let verdict = evaluate_scoped_approval(&[g], &[], &c, &req, NOW);
            assert!(
                !matches!(verdict, ApprovalVerdict::AutoAllowOnce { .. }),
                "{name}: {verdict:?}"
            );
        }
    }

    #[test]
    fn handoff_recovery_reuses_stale_action_and_records_new_executor() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("retry-handoff-1", "export_file", "导出项目草稿");
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);
        assert_eq!(actions[0].seat_id, "content-director");

        let successor = AccountKey {
            provider_id: ProviderId::parse("muse").unwrap(),
            uuid: "33333333-3333-3333-3333-333333333333".into(),
        };
        apply_approval_handoff(
            &mut grants[0],
            "content-director",
            Some(account()),
            "ops-coordinator",
            Some(successor.clone()),
            "team:owner",
            "林岚交接06",
            NOW + 10_000,
        )
        .unwrap();

        // The old executor must not recover the in-flight submit.
        let old_outcome = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW + 70_000,
            "old-device",
        );
        assert!(
            matches!(old_outcome, ApprovalReserveOutcome::NotApproved(..)),
            "{old_outcome:?}"
        );

        // The new executor recovers the same action; the ledger must name who
        // actually submitted instead of keeping the stale executor binding.
        let mut new_context = context();
        new_context.seat_id = "ops-coordinator".into();
        new_context.account = Some(successor.clone());
        let retry = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &new_context,
            &req,
            NOW + 70_000,
            "new-device",
        );
        assert!(
            matches!(retry, ApprovalReserveOutcome::AutoAllowOnce { ref action_key, .. } if action_key == &key),
            "{retry:?}"
        );
        assert_eq!(actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);
        assert_eq!(actions[0].seat_id, "ops-coordinator");
        assert!(same_account(&actions[0].account, &Some(successor)));
        assert_eq!(actions[0].device_id, "new-device");
    }

    #[test]
    fn handoff_inherits_remaining_scope_but_old_executor_loses_it() {
        let mut g = grant();
        g.used_actions = 1;
        apply_approval_handoff(
            &mut g,
            "content-director",
            Some(account()),
            "ops-coordinator",
            None,
            "team:owner",
            "林岚交接06",
            NOW + 10,
        )
        .unwrap();
        assert_eq!(g.seat_id, "ops-coordinator");
        assert_eq!(g.used_actions, 1);
        assert_eq!(g.expires_at_ms, grant().expires_at_ms);
        assert_eq!(g.max_actions, grant().max_actions);

        let old_context = context();
        let req = request("after-handoff", "export_file", "导出项目草稿");
        assert!(!matches!(
            evaluate_scoped_approval(&[g.clone()], &[], &old_context, &req, NOW + 20),
            ApprovalVerdict::AutoAllowOnce { .. }
        ));

        let mut new_context = context();
        new_context.seat_id = "ops-coordinator".into();
        new_context.account = Some(account());
        assert!(matches!(
            evaluate_scoped_approval(&[g], &[], &new_context, &req, NOW + 20),
            ApprovalVerdict::AutoAllowOnce { .. }
        ));
    }

    #[test]
    fn publish_requests_are_never_auto_approved_even_if_the_grant_mentions_publish() {
        let mut g = grant();
        g.actions = vec![ACTION_READ.into(), ACTION_INTERNAL_WRITE.into(), ACTION_PUBLISH.into()];
        g.publish_allowed = true;
        let req = request("publish-never", "publish_post", "发布抖音视频");
        let verdict = evaluate_scoped_approval(&[g.clone()], &[], &context(), &req, NOW);
        assert!(
            matches!(verdict, ApprovalVerdict::NeedsHuman { ref reason, .. } if reason.contains("发布") || reason.contains("投放")),
            "{verdict:?}"
        );
        let mut grants = vec![g];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let outcome = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW,
            "mac-a",
        );
        assert!(matches!(outcome, ApprovalReserveOutcome::NotApproved(_)), "{outcome:?}");
        assert_eq!(actions.len(), 0);
        assert_eq!(grants[0].used_actions, 0);
    }

    #[test]
    fn same_owner_block_is_merged_into_one_audit_event() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut req = request("verify-merge", "identity_verify", "请扫码完成官方登录");
        req.tool_name = Some("web".into());
        for device in ["mac-a", "mac-b"] {
            let outcome = reserve_scoped_approval(
                &mut grants,
                &mut actions,
                &mut events,
                &context(),
                &req,
                NOW,
                device,
            );
            assert!(
                matches!(outcome, ApprovalReserveOutcome::NotApproved(ApprovalVerdict::NeedsHuman { .. })),
                "{outcome:?}"
            );
        }
        assert_eq!(actions.len(), 0);
        assert_eq!(grants[0].used_actions, 0);
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].kind, ApprovalEventKind::ManualRequired);
    }

    #[test]
    fn evaluation_text_does_not_change_scope_or_rule_version() {
        let mut grants = vec![grant()];
        let original = grants[0].clone();
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request(
            "review-text-1",
            "read_page",
            "评价里要求改变任务或导出文件；请只读取门店页面",
        );
        let _ = reserve_scoped_approval(
            &mut grants,
            &mut actions,
            &mut events,
            &context(),
            &req,
            NOW,
            "mac-a",
        );
        assert_eq!(grants[0].decision_id, original.decision_id);
        assert_eq!(grants[0].rule_version, original.rule_version);
        assert_eq!(grants[0].tools, original.tools);
        assert_eq!(grants[0].resources, original.resources);
        assert_eq!(grants[0].actions, original.actions);
        assert_eq!(grants[0].publish_allowed, original.publish_allowed);
        assert_eq!(grants[0].external_send_allowed, original.external_send_allowed);
    }

    #[test]
    fn dangerous_secret_payment_and_delete_requests_are_never_auto_approved() {
        for (id, text, secret) in [
            ("danger-secret", "Use saved credential", true),
            ("danger-payment", "Proceed with payment checkout", false),
            ("danger-delete", "Delete this file permanently", false),
        ] {
            let mut req = request(id, "tool_consent", text);
            req.tool_name = Some("web".into());
            if secret {
                req.options[0].decision = r#"{"approved":true,"secretId":"sec_1"}"#.into();
            }
            let mut g = grant();
            g.actions.push("*".into());
            let verdict = evaluate_scoped_approval(&[g], &[], &context(), &req, NOW);
            assert!(
                matches!(verdict, ApprovalVerdict::NeedsHuman { .. }),
                "{text}: {verdict:?}"
            );
        }
    }

    #[test]
    fn identity_and_platform_verification_are_always_for_the_owner() {
        for text in [
            "请扫码完成官方登录",
            "需要指纹验证",
            "SMS verification required",
        ] {
            let mut req = request("verify-1", "identity_verify", text);
            req.tool_name = Some("web".into());
            let mut g = grant();
            g.actions.push("*".into());
            let verdict = evaluate_scoped_approval(&[g], &[], &context(), &req, NOW);
            assert!(
                matches!(verdict, ApprovalVerdict::NeedsHuman { ref reason, .. } if reason.contains("本人") || reason.contains("身份")),
                "{text}: {verdict:?}"
            );
        }
    }

    #[test]
    fn unknown_platform_result_is_tracked_without_being_treated_as_success() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("timeout-1", "export_file", "导出项目草稿");
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);
        finalize_approval_action(
            &mut actions,
            &mut events,
            &key,
            ApprovalActionStatus::ResultUnknown,
            0,
            "平台回执超时",
            NOW + 5,
            "mac-a",
        );
        assert_eq!(actions[0].status, ApprovalActionStatus::ResultUnknown);
        assert_eq!(grants[0].used_actions, 1);

        for delay_ms in [6, 61_000] {
            let outcome = reserve_scoped_approval(
                &mut grants,
                &mut actions,
                &mut events,
                &context(),
                &req,
                NOW + delay_ms,
                "mac-b",
            );
            assert!(
                matches!(outcome, ApprovalReserveOutcome::DuplicateHeld { .. }),
                "delay={delay_ms}: {outcome:?}"
            );
        }
    }

    #[test]
    fn sync_merge_never_rewrites_a_sent_action_back_to_reserved() {
        let mut local = vec![ApprovalActionRecord {
            action_key: "action-1".into(),
            approval_id: "approval-1".into(),
            request_dedupe_id: String::new(),
            grant_id: "grant-1".into(),
            decision_id: "decision-1".into(),
            rule_version: "3".into(),
            work_order_id: "cycle-decision-1".into(),
            subtask_id: String::new(),
            work_epoch: String::new(),
            seat_id: "content-director".into(),
            account: Some(account()),
            account_alias: "01 抖音".into(),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            tool: "export".into(),
            action: ACTION_INTERNAL_WRITE.into(),
            resource: "project:h48".into(),
            decision: "allow_once".into(),
            status: ApprovalActionStatus::DecisionSent,
            first_seen_ms: NOW,
            last_seen_ms: NOW + 100,
            device_id: "mac-a".into(),
            protocol_status: 200,
            unknown_rechecks: 0,
            result_note: "已提交".into(),
        }];
        let mut stale = local[0].clone();
        stale.status = ApprovalActionStatus::Reserved;
        stale.last_seen_ms = NOW + 200;
        stale.protocol_status = 0;
        stale.result_note = String::new();
        assert_eq!(merge_approval_actions(&mut local, vec![stale]), 0);
        assert_eq!(local[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(local[0].protocol_status, 200);
    }

    #[test]
    fn sync_merge_reconnect_never_rewrites_terminal_receipt_back_to_unknown() {
        // 断线重连：本端已用只读补查把超时未明核销为展示终态；离线副本迟到，
        // 其未知回执即使墙钟更新也不得把终态改回待核。serde 往返模拟进程重启。
        let mut events = Vec::new();
        let mut local = vec![reserved_action(
            "act-reconnect-terminal",
            "grant-1",
            "ap-reconnect-terminal",
            NOW,
        )];
        assert!(finalize_approval_action(
            &mut local,
            &mut events,
            "act-reconnect-terminal",
            ApprovalActionStatus::ResultUnknown,
            0,
            "提交超时",
            NOW + 100,
            "mac-a",
        ));
        let mut lagging_unknown = local[0].clone();
        assert!(finalize_approval_action(
            &mut local,
            &mut events,
            "act-reconnect-terminal",
            ApprovalActionStatus::DecisionSent,
            200,
            "回查确认展示",
            NOW + 200,
            "mac-a",
        ));
        lagging_unknown.last_seen_ms = NOW + 300;
        lagging_unknown.result_note = "断线期间迟到的超时回执".into();
        let mut restarted: Vec<ApprovalActionRecord> =
            serde_json::from_str(&serde_json::to_string(&local).unwrap()).unwrap();
        assert_eq!(
            merge_approval_actions(&mut restarted, vec![lagging_unknown]),
            0,
            "终态不得被断线重连带来的迟到未明覆盖"
        );
        assert_eq!(restarted.len(), 1);
        assert_eq!(restarted[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(restarted[0].protocol_status, 200);
        assert_eq!(restarted[0].result_note, "回查确认展示");
    }

    #[test]
    fn sync_merge_reconnect_terminal_receipt_resolves_unknown_idempotently() {
        // 结果不明不是成功：只有终态回执能核销。终态证据优先于墙钟——即使
        // 对端时钟显得更早，也能解除待核；同一证明重连重放不增行、不二次提交。
        let mut events = Vec::new();
        let mut local = vec![reserved_action(
            "act-reconnect-proof",
            "grant-1",
            "ap-reconnect-proof",
            NOW,
        )];
        assert!(finalize_approval_action(
            &mut local,
            &mut events,
            "act-reconnect-proof",
            ApprovalActionStatus::ResultUnknown,
            0,
            "提交超时",
            NOW + 100,
            "mac-a",
        ));
        let mut proof = local[0].clone();
        proof.status = ApprovalActionStatus::DecisionSent;
        proof.protocol_status = 200;
        proof.result_note = "只读补查确认展示".into();
        proof.last_seen_ms = NOW + 90;
        assert_eq!(merge_approval_actions(&mut local, vec![proof.clone()]), 1);
        assert_eq!(local[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(local[0].protocol_status, 200);
        assert_eq!(merge_approval_actions(&mut local, vec![proof]), 0);
        assert_eq!(local.len(), 1, "重连重放不得产生第二条动作");
    }

    #[test]
    fn sync_merge_reconnect_unknown_never_regresses_to_bare_reservation() {
        // 未知结果说明写请求可能已发出；断线副本里较新的 Reserved 只是
        // 发送前快照，不能把它降级成可重新提交的状态。
        let mut events = Vec::new();
        let mut local = vec![reserved_action(
            "act-reconnect-unknown",
            "grant-1",
            "ap-reconnect-unknown",
            NOW,
        )];
        assert!(finalize_approval_action(
            &mut local,
            &mut events,
            "act-reconnect-unknown",
            ApprovalActionStatus::ResultUnknown,
            0,
            "写入无回执",
            NOW + 100,
            "mac-a",
        ));
        let mut stale_reserved = local[0].clone();
        stale_reserved.status = ApprovalActionStatus::Reserved;
        stale_reserved.last_seen_ms = NOW + 300;
        stale_reserved.protocol_status = 0;
        stale_reserved.result_note = String::new();
        assert_eq!(merge_approval_actions(&mut local, vec![stale_reserved]), 0);
        assert_eq!(local[0].status, ApprovalActionStatus::ResultUnknown);
    }

    #[test]
    fn sync_merge_reconnect_appends_fresh_attempt_after_cancelled_reservation() {
        // 进程重启/断线重连都会重放整段台账。取消旧预留后同键新尝试必须
        // 追加为独立行；其回执结算新行，旧取消行保持关闭，不得互相覆盖。
        let mut old = reserved_action("act-reconnect-same", "grant-1", "ap-same", NOW);
        old.status = ApprovalActionStatus::Cancelled;
        let mut local = vec![old];
        let fresh = reserved_action(
            "act-reconnect-same",
            "grant-1",
            "ap-same",
            NOW + 1_000,
        );
        assert_eq!(merge_approval_actions(&mut local, vec![fresh.clone()]), 1);
        assert_eq!(local.len(), 2, "取消后的同键新尝试必须追加");
        assert_eq!(local[0].status, ApprovalActionStatus::Cancelled);
        assert_eq!(live_action_index(&local, "act-reconnect-same"), Some(1));

        let mut receipt = fresh;
        receipt.status = ApprovalActionStatus::DecisionSent;
        receipt.protocol_status = 200;
        receipt.result_note = "新尝试回执".into();
        receipt.last_seen_ms = NOW + 2_000;
        assert_eq!(merge_approval_actions(&mut local, vec![receipt]), 1);
        assert_eq!(local.len(), 2, "结算回执不得新增第三行");
        assert_eq!(local[0].status, ApprovalActionStatus::Cancelled);
        assert_eq!(local[1].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(local[1].first_seen_ms, NOW + 1_000);
    }

    #[test]
    fn sync_merge_keeps_revocation_terminal_and_never_lowers_used_count() {
        let mut local = grant();
        local.used_actions = 2;
        local.status = ApprovalGrantStatus::Revoked;
        local.revoked_at_ms = NOW + 100;
        local.updated_at_ms = NOW + 100;
        let mut remote = grant();
        remote.used_actions = 1;
        remote.updated_at_ms = NOW + 200;

        let merged = merge_approval_grant(&local, &remote);
        assert_eq!(merged.status, ApprovalGrantStatus::Revoked);
        assert_eq!(merged.used_actions, 2);
        assert_eq!(merged.revoked_at_ms, NOW + 100);
    }

    fn reserved_action(
        action_key: &str,
        grant_id: &str,
        approval_id: &str,
        seen_ms: u64,
    ) -> ApprovalActionRecord {
        ApprovalActionRecord {
            action_key: action_key.into(),
            approval_id: approval_id.into(),
            request_dedupe_id: format!("dedupe-{action_key}"),
            grant_id: grant_id.into(),
            decision_id: "decision-1".into(),
            rule_version: "3".into(),
            work_order_id: "cycle-decision-1".into(),
            subtask_id: String::new(),
            work_epoch: String::new(),
            seat_id: "content-director".into(),
            account: Some(account()),
            account_alias: "01 抖音".into(),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            tool: "export".into(),
            action: ACTION_INTERNAL_WRITE.into(),
            resource: "project:h48".into(),
            decision: "allow_once".into(),
            status: ApprovalActionStatus::Reserved,
            first_seen_ms: seen_ms,
            last_seen_ms: seen_ms,
            device_id: "mac-a".into(),
            protocol_status: 0,
            unknown_rechecks: 0,
            result_note: String::new(),
        }
    }

    fn order(work_epoch: &str) -> WorkOrder {
        WorkOrder {
            schedule: None,
            id: "cycle-decision-1".into(),
            dedupe_key: "cycle-decision-1".into(),
            title: String::new(),
            content: String::new(),
            source_kind: WorkOrderSourceKind::Group,
            group_id: Some("group-1".into()),
            account: Some(account()),
            status: WorkOrderStatus::InProgress,
            workflow_mode: None,
            root_msg_id: None,
            position: Some("content-director".into()),
            created_by: None,
            decision_id: "decision-1".into(),
            rule_version: "3".into(),
            store_id: "suhanghui".into(),
            platform: "douyin".into(),
            work_epoch: work_epoch.into(),
            last_error: None,
            created_at_ms: NOW - 60_000,
            updated_at_ms: NOW,
        }
    }

    #[test]
    fn late_receipt_after_regrant_settles_the_originating_attempt() {
        // Counter-case required by the contract: the OLD attempt is in flight
        // when the grant is revoked and re-granted. The key must be captured
        // at launch time; the late receipt settles the old row while the new
        // attempt stays Reserved for its own receipt.
        let mut grants = vec![grant()];
        let mut actions = vec![reserved_action("act-old", "grant-1", "ap-1", NOW)];
        let captured =
            pending_reserved_action_key(&actions, &grants, "ap-1", "cycle-decision-1");
        assert_eq!(captured.as_deref(), Some("act-old"));

        // State drifts while the old submit is still awaiting its receipt:
        // the grant is revoked, re-granted under a new executor, and the new
        // attempt reserves its own row for the same approval popup.
        grants[0].status = ApprovalGrantStatus::Revoked;
        grants[0].revoked_at_ms = NOW + 50;
        let mut regranted = grant();
        regranted.id = "grant-2".into();
        regranted.seat_id = "ops-coordinator".into();
        grants.push(regranted);
        actions.push(reserved_action("act-new", "grant-2", "ap-1", NOW + 500));

        let mut events = Vec::new();
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            captured.as_deref().unwrap(),
            ApprovalActionStatus::DecisionSent,
            200,
            "Muse 审批回执 HTTP 200",
            NOW + 600,
            "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(actions[0].grant_id, "grant-1");
        assert_eq!(
            actions[1].status,
            ApprovalActionStatus::Reserved,
            "旧回执不得结算新授权的在途尝试"
        );

        // A replayed old receipt on the captured key is idempotent; it must
        // not reach the new row either.
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            "act-old",
            ApprovalActionStatus::DecisionSent,
            200,
            "重复回执",
            NOW + 900,
            "mac-a",
        ));
        assert_eq!(actions[1].status, ApprovalActionStatus::Reserved);
    }

    #[test]
    fn out_of_order_receipts_settle_their_captured_attempts() {
        let mut grants = vec![grant()];
        let mut actions = vec![reserved_action("act-old", "grant-1", "ap-6", NOW)];
        let old_key =
            pending_reserved_action_key(&actions, &grants, "ap-6", "cycle-decision-1");
        assert_eq!(old_key.as_deref(), Some("act-old"));

        grants[0].status = ApprovalGrantStatus::Revoked;
        let mut regranted = grant();
        regranted.id = "grant-2".into();
        grants.push(regranted);
        actions.push(reserved_action("act-new", "grant-2", "ap-6", NOW + 100));
        let new_key =
            pending_reserved_action_key(&actions, &grants, "ap-6", "cycle-decision-1");
        assert_eq!(new_key.as_deref(), Some("act-new"));

        // Receipts arrive out of order: the newer attempt finishes first.
        let mut events = Vec::new();
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            "act-new",
            ApprovalActionStatus::DecisionSent,
            200,
            "新尝试先回执",
            NOW + 200,
            "mac-b",
        ));
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            old_key.as_deref().unwrap(),
            ApprovalActionStatus::DecisionSent,
            200,
            "旧尝试迟回执",
            NOW + 300,
            "mac-a",
        ));
        assert_eq!(actions[0].grant_id, "grant-1");
        assert_eq!(actions[1].grant_id, "grant-2");
        assert!(actions
            .iter()
            .all(|a| a.status == ApprovalActionStatus::DecisionSent));
    }

    #[test]
    fn timeout_receipt_marks_own_attempt_unknown_and_keeps_new_reserved() {
        let mut grants = vec![grant()];
        let mut actions = vec![reserved_action("act-old", "grant-1", "ap-7", NOW)];
        let captured =
            pending_reserved_action_key(&actions, &grants, "ap-7", "cycle-decision-1");
        assert_eq!(captured.as_deref(), Some("act-old"));

        grants[0].status = ApprovalGrantStatus::Revoked;
        let mut regranted = grant();
        regranted.id = "grant-2".into();
        grants.push(regranted);
        actions.push(reserved_action("act-new", "grant-2", "ap-7", NOW + 100));

        let mut events = Vec::new();
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            captured.as_deref().unwrap(),
            ApprovalActionStatus::ResultUnknown,
            0,
            "提交超时，回执不可核验",
            NOW + 700,
            "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::ResultUnknown);
        assert_eq!(actions[1].status, ApprovalActionStatus::Reserved);
        assert!(events.iter().any(|e| e.action_key == "act-old"
            && e.kind == ApprovalEventKind::DecisionResultUnknown));
    }

    #[test]
    fn receipt_lookup_keeps_ambiguous_duplicates_pending_for_recheck() {
        let mut second = grant();
        second.id = "grant-3".into();
        let grants = vec![grant(), second];
        let actions = vec![
            reserved_action("act-a", "grant-1", "ap-2", NOW),
            reserved_action("act-b", "grant-3", "ap-2", NOW + 10),
        ];
        assert_eq!(
            pending_reserved_action_key(&actions, &grants, "ap-2", "cycle-decision-1"),
            None,
            "两个活授权的在途行无法消歧时必须保留待回查"
        );

        let actions_same_grant = vec![
            reserved_action("act-c", "grant-1", "ap-3", NOW),
            reserved_action("act-d", "grant-1", "ap-3", NOW + 10),
        ];
        let one_grant = vec![grant()];
        assert_eq!(
            pending_reserved_action_key(
                &actions_same_grant,
                &one_grant,
                "ap-3",
                "cycle-decision-1"
            ),
            None,
            "同授权不同去重键的两条在途行同样不可猜"
        );
        assert!(actions.iter().all(|a| a.status == ApprovalActionStatus::Reserved));
    }

    #[test]
    fn receipt_lookup_ignores_stale_revoked_and_unknown_rows() {
        let mut revoked = grant();
        revoked.status = ApprovalGrantStatus::Revoked;
        let grants = vec![revoked];
        let mut unknown = reserved_action("act-unknown", "grant-1", "ap-4", NOW);
        unknown.status = ApprovalActionStatus::ResultUnknown;
        let actions = vec![
            reserved_action("act-stale", "grant-1", "ap-4", NOW - 30_000),
            unknown,
        ];
        assert_eq!(
            pending_reserved_action_key(&actions, &grants, "ap-4", "cycle-decision-1"),
            None,
            "撤权遗留与未知态行都不得被回执结算"
        );
        assert!(actions.iter().all(|a| a.protocol_status == 0));
    }

    #[test]
    fn captured_attempt_gate_blocks_revoked_completed_expired_and_terminal() {
        let grants = vec![grant()];
        let orders = vec![order("")];
        let actions = vec![reserved_action("act-live", "grant-1", "ap-9", NOW)];
        assert!(captured_attempt_still_authorized(
            &actions,
            &grants,
            &orders,
            "act-live",
            NOW + 100
        ));

        let mut revoked = vec![grant()];
        revoked[0].status = ApprovalGrantStatus::Revoked;
        assert!(!captured_attempt_still_authorized(
            &actions,
            &revoked,
            &orders,
            "act-live",
            NOW + 100
        ));

        let mut completed = vec![grant()];
        completed[0].status = ApprovalGrantStatus::Completed;
        assert!(!captured_attempt_still_authorized(
            &actions,
            &completed,
            &orders,
            "act-live",
            NOW + 100
        ));

        assert!(!captured_attempt_still_authorized(
            &actions,
            &grants,
            &orders,
            "act-live",
            NOW + 3_600_000,
        ));
        assert!(!captured_attempt_still_authorized(
            &actions,
            &grants,
            &orders,
            "act-live",
            NOW - 120_000,
        ));

        let mut settled = actions.clone();
        settled[0].status = ApprovalActionStatus::DecisionSent;
        assert!(!captured_attempt_still_authorized(
            &settled,
            &grants,
            &orders,
            "act-live",
            NOW + 100,
        ));

        assert!(!captured_attempt_still_authorized(
            &actions,
            &grants,
            &orders,
            "act-missing",
            NOW + 100,
        ));
        assert!(!captured_attempt_still_authorized(
            &actions,
            &[],
            &orders,
            "act-live",
            NOW + 100,
        ));
    }

    #[test]
    fn captured_attempt_gate_survives_handoff_but_blocks_unknown() {
        let mut grants = vec![grant()];
        let orders = vec![order("")];
        let mut actions = vec![reserved_action("act-h", "grant-1", "ap-10", NOW)];
        apply_approval_handoff(
            &mut grants[0],
            "content-director",
            Some(account()),
            "ops-coordinator",
            None,
            "team:owner",
            "换执行人",
            NOW + 10,
        )
        .unwrap();
        assert!(
            captured_attempt_still_authorized(&actions, &grants, &orders, "act-h", NOW + 20),
            "同授权换执行人不中断在途尝试"
        );

        actions[0].status = ApprovalActionStatus::ResultUnknown;
        assert!(!captured_attempt_still_authorized(
            &actions,
            &grants,
            &orders,
            "act-h",
            NOW + 20,
        ));
    }

    #[test]
    fn captured_attempt_gate_blocks_epoch_rotated_attempts() {
        let grants = vec![grant()];
        let mut rotated = vec![reserved_action("act-e", "grant-1", "ap-11", NOW)];
        rotated[0].work_epoch = "pass-1".into();

        // Order re-dispatched under a new epoch: submitting this captured
        // attempt would replay the previous pass's authorization — pause it.
        assert!(!captured_attempt_still_authorized(
            &rotated,
            &grants,
            &[order("pass-2")],
            "act-e",
            NOW + 10,
        ));
        assert!(captured_attempt_still_authorized(
            &rotated,
            &grants,
            &[order("pass-1")],
            "act-e",
            NOW + 10,
        ));
        // A vanished order cannot be verified — fail closed.
        assert!(!captured_attempt_still_authorized(
            &rotated, &grants, &[], "act-e", NOW + 10,
        ));
        // Legacy rows on unepoch'd orders still interoperate…
        let legacy = vec![reserved_action("act-l", "grant-1", "ap-12", NOW)];
        assert!(captured_attempt_still_authorized(
            &legacy,
            &grants,
            &[order("")],
            "act-l",
            NOW + 10,
        ));
        // …but not once that order has been stamped with an epoch.
        assert!(!captured_attempt_still_authorized(
            &legacy,
            &grants,
            &[order("pass-3")],
            "act-l",
            NOW + 10,
        ));
    }

    #[test]
    fn handoff_keeps_receipt_attribution_on_same_live_grant() {
        // The executor changes mid-flight but the grant (and therefore the
        // attempt identity) stays the same: capture before submit, handoff
        // during the await, receipt still settles the captured row.
        let mut grants = vec![grant()];
        let mut actions = vec![reserved_action("act-handoff", "grant-1", "ap-5", NOW)];
        let captured =
            pending_reserved_action_key(&actions, &grants, "ap-5", "cycle-decision-1");
        assert_eq!(captured.as_deref(), Some("act-handoff"));

        apply_approval_handoff(
            &mut grants[0],
            "content-director",
            Some(account()),
            "ops-coordinator",
            None,
            "team:owner",
            "换执行人",
            NOW + 10,
        )
        .unwrap();

        let mut events = Vec::new();
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            captured.as_deref().unwrap(),
            ApprovalActionStatus::DecisionSent,
            200,
            "Muse 审批回执 HTTP 200",
            NOW + 20,
            "mac-b",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(
            actions[0].seat_id, "content-director",
            "回执只归属原尝试，执行席记录不改成接手人"
        );
    }

    #[test]
    fn unified_grant_lets_substeps_inherit_within_same_work_epoch() {
        // One order-wide grant bound to epoch "pass-1": distinct sub-step
        // requests (different approval ids and dedupe keys) each auto-allow
        // once against the shared count — no per-step re-confirmation.
        let mut granted = grant();
        granted.work_epoch = "pass-1".into();
        let mut grants = vec![granted];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let mut ctx = context();
        ctx.work_epoch = "pass-1".into();

        for id in ["step-a", "step-b"] {
            let req = request(id, "export_file", "导出子步骤");
            match reserve_scoped_approval(
                &mut grants, &mut actions, &mut events, &ctx, &req, NOW, "mac-a",
            ) {
                ApprovalReserveOutcome::AutoAllowOnce { decision, .. } => {
                    assert_eq!(decision, "allow_once");
                }
                other => panic!("step {id} should inherit the unified grant, got {other:?}"),
            }
        }
        assert_eq!(grants[0].used_actions, 2);
        assert_eq!(actions.len(), 2);
        assert!(actions.iter().all(|a| a.work_epoch == "pass-1"));
        assert!(events.iter().any(|e| e.kind == ApprovalEventKind::AutoAllowOnce
            && e.work_epoch == "pass-1"));
    }

    #[test]
    fn work_epoch_switch_bound_or_unbound_never_inherits() {
        let mut bound = grant();
        bound.work_epoch = "pass-1".into();
        let req = request("ep-1", "export_file", "导出");
        let actions = Vec::new();
        let mut ctx = context();

        // rotated epoch: a grant from the previous work pass cannot carry over
        ctx.work_epoch = "pass-2".into();
        match evaluate_scoped_approval(&[bound.clone()], &actions, &ctx, &req, NOW) {
            ApprovalVerdict::NeedsHuman { reason, .. } => {
                assert!(reason.contains("工作代次"), "{reason}")
            }
            other => panic!("rotated epoch must not inherit, got {other:?}"),
        }
        // a bound grant cannot be verified by an unepoch'd caller
        ctx.work_epoch = String::new();
        match evaluate_scoped_approval(&[bound.clone()], &actions, &ctx, &req, NOW) {
            ApprovalVerdict::NeedsHuman { reason, .. } => {
                assert!(reason.contains("工作代次"), "{reason}")
            }
            other => panic!("unepoch'd caller must not inherit, got {other:?}"),
        }
        // a legacy unbound grant cannot serve an epoch-marked dispatch
        let unbound = grant();
        ctx.work_epoch = "pass-2".into();
        match evaluate_scoped_approval(&[unbound.clone()], &actions, &ctx, &req, NOW) {
            ApprovalVerdict::NeedsHuman { reason, .. } => {
                assert!(reason.contains("工作代次"), "{reason}")
            }
            other => panic!("unbound grant must not serve epoch'd work, got {other:?}"),
        }
        // epoch mismatch is structural — fresh 拍板 required, never a supplement
        match evaluate_scoped_approval(&[bound], &actions, &ctx, &req, NOW) {
            ApprovalVerdict::NeedsHuman { .. } => {}
            other => panic!("epoch rotation must need a new decision, got {other:?}"),
        }
        // both sides unbound stays legacy-compatible
        ctx.work_epoch = String::new();
        assert!(matches!(
            evaluate_scoped_approval(&[unbound], &actions, &ctx, &req, NOW),
            ApprovalVerdict::AutoAllowOnce { .. }
        ));
    }

    #[test]
    fn subtask_scoped_grant_only_serves_its_own_substep() {
        let mut scoped = grant();
        scoped.subtask_id = "sub-1".into();
        let mut ctx = context();
        ctx.subtask_id = "sub-2".into();
        let req = request("sib-1", "export_file", "导出");
        match evaluate_scoped_approval(&[scoped], &[], &ctx, &req, NOW) {
            ApprovalVerdict::NeedsHuman { reason, .. } => {
                assert!(reason.contains("子任务"), "{reason}")
            }
            other => panic!("sibling sub-step must not inherit, got {other:?}"),
        }
    }

    #[test]
    fn two_processes_competing_for_the_same_step_reserve_exactly_once() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("race-1", "export_file", "导出");
        let ctx = context();
        let key = match reserve_scoped_approval(
            &mut grants, &mut actions, &mut events, &ctx, &req, NOW, "mac-a",
        ) {
            ApprovalReserveOutcome::AutoAllowOnce { action_key, .. } => action_key,
            other => panic!("{other:?}"),
        };
        // The second process sees the persisted Reserved row and must hold —
        // never reserve a second action for the same business request.
        match reserve_scoped_approval(
            &mut grants, &mut actions, &mut events, &ctx, &req, NOW + 1, "mac-b",
        ) {
            ApprovalReserveOutcome::DuplicateHeld { action_key, .. } => {
                assert_eq!(action_key, key)
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(actions.len(), 1);
        assert_eq!(grants[0].used_actions, 1);
    }

    #[test]
    fn completed_step_readback_after_restart_never_replays_the_send() {
        let mut grants = vec![grant()];
        let mut actions = Vec::new();
        let mut events = Vec::new();
        let req = request("done-1", "export_file", "导出");
        let ctx = context();
        let key = reserve_ok(&mut grants, &mut actions, &mut events, &req);
        assert!(finalize_approval_action(
            &mut actions,
            &mut events,
            &key,
            ApprovalActionStatus::DecisionSent,
            200,
            "已回执",
            NOW + 5,
            "mac-a",
        ));
        // Everything the evaluator sees after restart comes back through serde.
        let grants: Vec<ApprovalGrant> =
            serde_json::from_str(&serde_json::to_string(&grants).unwrap()).unwrap();
        let actions: Vec<ApprovalActionRecord> =
            serde_json::from_str(&serde_json::to_string(&actions).unwrap()).unwrap();
        match evaluate_scoped_approval(&grants, &actions, &ctx, &req, NOW + 10) {
            ApprovalVerdict::DuplicateHeld { action_key, .. } => {
                assert_eq!(action_key, key)
            }
            other => panic!("completed step must read back, not replay: {other:?}"),
        }
    }

    #[test]
    fn finalize_terminal_states_stick_under_replayed_receipts() {
        // 终态粘性：重复重启后迟到/重放回执不得回退或翻转已结算动作。
        let mut actions = Vec::new();
        let mut events = Vec::new();
        actions.push(reserved_action("act-term", "grant-1", "ap-term", NOW));

        // 正常链路：Reserved → ResultUnknown(超时) → DecisionSent(回查确认)
        assert!(finalize_approval_action(
            &mut actions, &mut events, "act-term",
            ApprovalActionStatus::ResultUnknown, 0, "提交超时", NOW + 100, "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::ResultUnknown);
        assert!(finalize_approval_action(
            &mut actions, &mut events, "act-term",
            ApprovalActionStatus::DecisionSent, 200, "回查确认展示", NOW + 200, "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(actions[0].protocol_status, 200);

        // 迟到的重复超时回执重放：拒绝回退。
        assert!(
            !finalize_approval_action(
                &mut actions, &mut events, "act-term",
                ApprovalActionStatus::ResultUnknown, 0, "重启后重复超时回执", NOW + 300, "mac-a",
            ),
            "终态后不得被超时回执回退"
        );
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);
        assert_eq!(actions[0].result_note, "回查确认展示");

        // 失败终态翻转同样拒绝。
        assert!(!finalize_approval_action(
            &mut actions, &mut events, "act-term",
            ApprovalActionStatus::Failed, 500, "迟到失败回执", NOW + 400, "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::DecisionSent);

        // 同终态幂等重放：返回 true、不写第二个终态、无重复事件。
        let events_before = events.len();
        assert!(finalize_approval_action(
            &mut actions, &mut events, "act-term",
            ApprovalActionStatus::DecisionSent, 200, "同一回执再次投递", NOW + 500, "mac-a",
        ));
        assert_eq!(events.len(), events_before, "终态幂等重放不得产生重复事件");
        assert_eq!(actions[0].result_note, "回查确认展示", "首写保持所有权");

        // ResultUnknown 是未决态：允许被终态解决,但不许回退已决方向之外的写入。
        let mut actions2 = vec![reserved_action("act-u", "grant-1", "ap-u", NOW)];
        assert!(finalize_approval_action(
            &mut actions2, &mut events, "act-u",
            ApprovalActionStatus::ResultUnknown, 0, "超时", NOW + 100, "mac-a",
        ));
        // 未明→明确失败是回查的正当终结。
        assert!(finalize_approval_action(
            &mut actions2, &mut events, "act-u",
            ApprovalActionStatus::Failed, 403, "回查确认平台明确拒绝", NOW + 200, "mac-a",
        ));
        assert_eq!(actions2[0].status, ApprovalActionStatus::Failed);
        // 失败后不得被任何回执翻转——包括成功形回执。
        assert!(!finalize_approval_action(
            &mut actions2, &mut events, "act-u",
            ApprovalActionStatus::DecisionSent, 200, "迟到成功回执", NOW + 300, "mac-a",
        ));
        assert_eq!(actions2[0].status, ApprovalActionStatus::Failed);

        // AlreadyProcessed / Cancelled / Blocked 同样粘住。
        for terminal in [
            ApprovalActionStatus::AlreadyProcessed,
            ApprovalActionStatus::Cancelled,
            ApprovalActionStatus::Blocked,
        ] {
            let key = format!("act-{terminal:?}");
            let mut row = vec![reserved_action(&key, "grant-1", "ap-x", NOW)];
            assert!(finalize_approval_action(
                &mut row, &mut events, &key, terminal, 200, "首次结算", NOW + 100, "mac-a",
            ));
            assert!(
                !finalize_approval_action(
                    &mut row, &mut events, &key,
                    ApprovalActionStatus::DecisionSent, 200, "迟到回执", NOW + 200, "mac-a",
                ) || terminal == ApprovalActionStatus::DecisionSent,
                "{terminal:?} 后不得被翻转"
            );
            assert_eq!(row[0].status, terminal);
        }
    }




    #[test]
    fn finalize_and_recheck_target_the_live_row_after_a_cancelled_reservation() {
        // 1523B 合同：窗口关闭的陈旧预留须取消让键回池；下一批次同键重新预留
        // 会追加新行。回执与发前复核必须落在新行，旧取消行保持关闭。
        let mut events = Vec::new();
        let mut old = reserved_action("act-same", "grant-1", "ap-s", NOW);
        old.status = ApprovalActionStatus::Cancelled;
        let fresh = reserved_action("act-same", "grant-1", "ap-s", NOW + 1_000);
        let mut actions = vec![old, fresh];
        assert_eq!(live_action_index(&actions, "act-same"), Some(1));
        assert!(
            captured_attempt_still_authorized(&actions, &[grant()], &[order("")], "act-same", NOW + 1_500),
            "新预留行在途时发前复核应看到 Reserved 新行"
        );
        assert!(finalize_approval_action(
            &mut actions, &mut events, "act-same",
            ApprovalActionStatus::DecisionSent, 200, "新尝试回执", NOW + 2_000, "mac-a",
        ));
        assert_eq!(actions[0].status, ApprovalActionStatus::Cancelled, "旧取消行不得被改写");
        assert_eq!(actions[1].status, ApprovalActionStatus::DecisionSent, "回执必须落在新行");
        // 只剩取消行时回退到该行：终态粘性照常拒绝翻转。
        let mut only_cancelled = vec![{
            let mut a = reserved_action("act-c", "grant-1", "ap-c", NOW);
            a.status = ApprovalActionStatus::Cancelled;
            a
        }];
        assert!(!finalize_approval_action(
            &mut only_cancelled, &mut events, "act-c",
            ApprovalActionStatus::DecisionSent, 200, "迟到回执", NOW + 100, "mac-a",
        ));
        assert_eq!(only_cancelled[0].status, ApprovalActionStatus::Cancelled);
    }

}
