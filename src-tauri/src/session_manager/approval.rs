//! H48-B scoped work-order approval commands and dispatcher context.
//!
//! Trust boundary: ApprovalCallContext is built only from local dispatcher /
//! work-order metadata. Chat text, web pages and model output may fill a
//! DirectApprovalRequest, but they can never create or widen a grant.

use super::team_accounts::{audit_team_write_locked, locked_actor, locked_actor_key};
use super::*;
use crate::approval_policy::{
    apply_approval_handoff, finalize_approval_action, reserve_scoped_approval,
    ApprovalReserveOutcome, ACTION_EXTERNAL_WRITE, ACTION_INTERNAL_WRITE, ACTION_PUBLISH,
    ACTION_READ,
};
use crate::review_reply_policy::{
    reconcile_2130_review_reply_ledger, reconcile_2130_review_reply_ledger_value,
    ReviewReply2130Reconcile, ReviewReply2130ReconcileRequest, ReviewReplyBatchJob,
};
use crate::storage::{
    ApprovalActionStatus, ApprovalCallContext, ApprovalEvent, ApprovalEventKind, ApprovalGrant,
    ApprovalGrantInput, ApprovalGrantStatus, WorkOrderStatus,
};
use uuid::Uuid;

pub(crate) enum ScopedApprovalAttempt {
    Allow {
        decision: String,
        action_key: String,
    },
    Hold,
}

pub(crate) fn persist_approval_mutation_locked<T>(
    locked: &mut InnerState,
    mutate: impl FnOnce(&mut InnerState) -> Result<T, String>,
) -> Result<T, String> {
    let backup = (
        locked.store.approval_grants.clone(),
        locked.store.approval_actions.clone(),
        locked.store.approval_events.clone(),
        locked.store.work_orders.clone(),
    );
    let out = match mutate(locked) {
        Ok(out) => out,
        Err(error) => {
            locked.store.approval_grants = backup.0;
            locked.store.approval_actions = backup.1;
            locked.store.approval_events = backup.2;
            locked.store.work_orders = backup.3;
            return Err(error);
        }
    };
    let unchanged = locked.store.approval_grants == backup.0
        && locked.store.approval_actions == backup.1
        && locked.store.approval_events == backup.2
        && locked.store.work_orders == backup.3;
    if unchanged {
        return Ok(out);
    }
    if let Err(error) = locked.persist_metadata() {
        locked.store.approval_grants = backup.0;
        locked.store.approval_actions = backup.1;
        locked.store.approval_events = backup.2;
        locked.store.work_orders = backup.3;
        return Err(error);
    }
    Ok(out)
}

fn clean_text(raw: &str, label: &str, max: usize) -> Result<String, String> {
    let clean: String = raw.chars().filter(|c| !c.is_control()).take(max).collect();
    let clean = clean.trim().to_string();
    if clean.is_empty() {
        return Err(format!("{label}不能为空"));
    }
    Ok(clean)
}

fn clean_list(values: &[String], label: &str) -> Result<Vec<String>, String> {
    if values.is_empty() {
        return Err(format!("{label}不能为空；如确需不限定请显式填写 *"));
    }
    let mut out = Vec::new();
    for raw in values {
        let item = clean_text(raw, label, 180)?;
        if !out.contains(&item) {
            out.push(item);
        }
    }
    if out.is_empty() {
        return Err(format!("{label}不能为空"));
    }
    Ok(out)
}

fn same_account(a: &Option<AccountKey>, b: &Option<AccountKey>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.provider_id == y.provider_id && x.uuid.eq_ignore_ascii_case(&y.uuid)
        }
        _ => false,
    }
}

fn action_token(raw: &str) -> String {
    raw.trim().to_ascii_lowercase().replace([' ', '-'], "_")
}

fn validate_actions(values: &[String]) -> Result<Vec<String>, String> {
    let actions = clean_list(values, "业务动作")?
        .into_iter()
        .map(|v| action_token(&v))
        .collect::<Vec<_>>();
    for action in &actions {
        if !matches!(
            action.as_str(),
            ACTION_READ | ACTION_INTERNAL_WRITE | ACTION_EXTERNAL_WRITE | ACTION_PUBLISH
        ) {
            return Err(format!(
                "业务动作「{action}」暂不支持；只允许 read、internal_write、external_write、publish"
            ));
        }
    }
    Ok(actions)
}

fn lifecycle_event(
    kind: ApprovalEventKind,
    grant: &ApprovalGrant,
    actor: &str,
    device_id: &str,
    now: u64,
    reason: &str,
) -> ApprovalEvent {
    ApprovalEvent {
        id: format!("approval-event-{}", Uuid::new_v4().simple()),
        at_ms: now,
        kind,
        grant_id: grant.id.clone(),
        decision_id: grant.decision_id.clone(),
        rule_version: grant.rule_version.clone(),
        work_order_id: grant.work_order_id.clone(),
        work_epoch: grant.work_epoch.clone(),
        approval_id: String::new(),
        action_key: String::new(),
        actor: actor.into(),
        device_id: device_id.into(),
        outcome: String::new(),
        reason: reason.chars().take(180).collect(),
        supplement_delta: Vec::new(),
        target_alias: if grant.store_id.is_empty() {
            grant.account_alias.clone()
        } else {
            grant.store_id.clone()
        },
        tool: String::new(),
        action: String::new(),
        store_id: grant.store_id.clone(),
    }
}

fn validate_grant_input(
    locked: &InnerState,
    raw: ApprovalGrantInput,
    now: u64,
) -> Result<ApprovalGrantInput, String> {
    let mut input = raw;
    input.id = clean_text(&input.id, "授权编号", 120)?;
    if !input
        .id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
    {
        return Err("授权编号仅支持字母、数字及 - _ : .".into());
    }
    input.decision_id = clean_text(&input.decision_id, "决策号", 160)?;
    input.work_order_id = clean_text(&input.work_order_id, "工单号", 160)?;
    input.rule_version = input.rule_version.trim().to_string();
    input.subtask_id = input.subtask_id.trim().to_string();
    input.work_epoch = input.work_epoch.trim().to_string();
    input.seat_id = input.seat_id.trim().chars().take(120).collect();
    input.account_alias = input.account_alias.trim().chars().take(120).collect();
    input.store_id = input.store_id.trim().to_string();
    input.platform = input.platform.trim().to_string();
    input.tools = clean_list(&input.tools, "工具范围")?;
    input.resources = clean_list(&input.resources, "资源范围")?;
    input.actions = validate_actions(&input.actions)?;
    if input.max_actions == 0 || input.max_actions > 10_000 {
        return Err("动作次数上限需在 1 至 10000 之间".into());
    }
    if input.valid_from_ms == 0 {
        input.valid_from_ms = now;
    }
    if input.expires_at_ms <= input.valid_from_ms.max(now) {
        return Err("授权截止时间必须晚于当前时间".into());
    }
    if input.publish_allowed || input.actions.iter().any(|a| a == ACTION_PUBLISH) {
        return Err("发布、投放、上架或改价不属于工单制作自动审批范围".into());
    }
    if input.publish_allowed != input.actions.iter().any(|a| a == ACTION_PUBLISH) {
        return Err("发布动作与 publishAllowed 标记必须一致".into());
    }
    if input.external_send_allowed != input.actions.iter().any(|a| a == ACTION_EXTERNAL_WRITE) {
        return Err("对外发送动作与 externalSendAllowed 标记必须一致".into());
    }

    let order = locked
        .store
        .work_orders
        .iter()
        .find(|o| o.id == input.work_order_id)
        .ok_or_else(|| "未找到授权对应工单，请先由派单链路创建工单".to_string())?;
    if input.group_id.is_none() {
        input.group_id = order.group_id.clone();
    }
    if input.group_id != order.group_id {
        return Err("授权项目与工单项目不一致".into());
    }
    if input.account.is_none() {
        input.account = order.account.clone();
    }
    if input.account.is_none() {
        return Err("授权必须绑定执行账号".into());
    }
    if order.account.is_some() && !same_account(&input.account, &order.account) {
        return Err("授权账号与工单执行账号不一致".into());
    }
    if input.seat_id.is_empty() {
        if let Some(position) = &order.position {
            input.seat_id = position.clone();
        }
    }
    if let Some(position) = &order.position {
        if !position.is_empty() && input.seat_id != *position {
            return Err("授权执行席与工单岗位不一致".into());
        }
    }
    if input.seat_id.is_empty() {
        return Err("授权必须绑定执行席；请先为工单岗位或成员岗位建档".into());
    }
    if !order.decision_id.is_empty() && order.decision_id != input.decision_id {
        return Err("授权决策号与工单决策号不一致".into());
    }
    if !order.store_id.is_empty() && input.store_id.is_empty() {
        input.store_id = order.store_id.clone();
    }
    if !order.store_id.is_empty() && input.store_id != order.store_id {
        return Err("授权门店与工单门店不一致".into());
    }
    if !order.platform.is_empty() && input.platform.is_empty() {
        input.platform = order.platform.clone();
    }
    if !order.platform.is_empty() && input.platform != order.platform {
        return Err("授权平台与工单平台不一致".into());
    }
    if !order.work_epoch.is_empty() {
        if input.work_epoch.is_empty() {
            input.work_epoch = order.work_epoch.clone();
        }
        if input.work_epoch != order.work_epoch {
            return Err("授权工作代次与工单当前执行代次不一致".into());
        }
    }

    let decision = locked
        .store
        .decisions
        .iter()
        .find(|d| d.id == input.decision_id)
        .ok_or_else(|| "未找到授权对应拍板记录".to_string())?;
    if input.rule_version.is_empty() {
        input.rule_version = if !order.rule_version.is_empty() {
            order.rule_version.clone()
        } else {
            decision.history.len().to_string()
        };
    }
    let current_revision = if !order.rule_version.is_empty() {
        order.rule_version.clone()
    } else {
        decision.history.len().to_string()
    };
    if input.rule_version != current_revision {
        return Err(format!(
            "规则版本已变化：卡内为 {}，当前为 {}",
            input.rule_version, current_revision
        ));
    }
    Ok(input)
}

fn grant_matches_input(
    grant: &ApprovalGrant,
    input: &ApprovalGrantInput,
    created_by: &str,
) -> bool {
    grant.decision_id == input.decision_id
        && grant.rule_version == input.rule_version
        && grant.work_order_id == input.work_order_id
        && grant.subtask_id == input.subtask_id
        && grant.work_epoch == input.work_epoch
        && grant.group_id == input.group_id
        && grant.seat_id == input.seat_id
        && same_account(&grant.account, &input.account)
        && grant.account_alias == input.account_alias
        && grant.store_id == input.store_id
        && grant.platform == input.platform
        && grant.tools == input.tools
        && grant.resources == input.resources
        && grant.actions == input.actions
        && grant.publish_allowed == input.publish_allowed
        && grant.external_send_allowed == input.external_send_allowed
        && grant.valid_from_ms == input.valid_from_ms
        && grant.expires_at_ms == input.expires_at_ms
        && grant.max_actions == input.max_actions
        && grant.created_by == created_by
}

fn work_status_name(status: WorkOrderStatus) -> &'static str {
    match status {
        WorkOrderStatus::Pending => "pending",
        WorkOrderStatus::InProgress => "in_progress",
        WorkOrderStatus::Paused => "paused",
        WorkOrderStatus::Done => "done",
        WorkOrderStatus::Failed => "failed",
    }
}

/// Build trusted approval context for one group member turn. A matching
/// work-order root is required; otherwise the caller must stay on the legacy
/// non-scoped path and must not treat this as a principal grant.
pub(crate) fn approval_context_for_group_message_locked(
    locked: &InnerState,
    group_id: &str,
    member_key: &AccountKey,
    msg_id: &str,
    user_msg_id: &str,
) -> Option<ApprovalCallContext> {
    let order = locked
        .store
        .work_orders
        .iter()
        .filter(|order| {
            order.group_id.as_deref() == Some(group_id)
                && order
                    .root_msg_id
                    .as_deref()
                    .is_some_and(|root| root == user_msg_id || root == msg_id)
        })
        .max_by_key(|order| order.updated_at_ms)?;
    let mut decision_id = order.decision_id.clone();
    if decision_id.is_empty() {
        if let Some(rest) = order.id.strip_prefix("cycle-") {
            decision_id = rest.to_string();
        }
    }
    let decision = locked
        .store
        .decisions
        .iter()
        .find(|d| !decision_id.is_empty() && d.id == decision_id);
    let rule_version = if !order.rule_version.is_empty() {
        order.rule_version.clone()
    } else {
        decision
            .map(|d| d.history.len().to_string())
            .unwrap_or_default()
    };
    let seat_id = order.position.clone().unwrap_or_else(|| {
        locked
            .store
            .prism_members
            .iter()
            .find(|m| same_account(&m.account, &Some(member_key.clone())))
            .map(|m| m.position_id.clone())
            .unwrap_or_default()
    });
    let subtask_id = locked
        .store
        .group_chats
        .iter()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter().find(|m| m.id == msg_id))
        .and_then(|m| m.task.as_ref())
        .and_then(|t| t.task_card_id.clone())
        .unwrap_or_default();
    Some(ApprovalCallContext {
        group_id: Some(group_id.to_string()),
        work_order_id: order.id.clone(),
        subtask_id,
        decision_id,
        rule_version,
        seat_id,
        account: Some(member_key.clone()),
        store_id: order.store_id.clone(),
        platform: order.platform.clone(),
        work_epoch: order.work_epoch.clone(),
        session_id: msg_id.to_string(),
        device_id: locked.store.settings.webdav.sync_device_id.clone(),
        task_status: work_status_name(order.status).to_string(),
    })
}

/// Direct chat execution can carry its local user-message id through the
/// dispatcher. When a direct work order uses that exact id as its root, it is
/// the same kind of trusted binding as a group root message.
pub(crate) fn approval_context_for_direct_message_locked(
    locked: &InnerState,
    key: &AccountKey,
    user_msg_id: &str,
) -> Option<ApprovalCallContext> {
    if user_msg_id.trim().is_empty() {
        return None;
    }
    let mut matches = locked.store.work_orders.iter().filter(|order| {
        order.status != WorkOrderStatus::Done
            && order.status != WorkOrderStatus::Failed
            && order.root_msg_id.as_deref() == Some(user_msg_id)
            && order.account.as_ref().is_some_and(|account| {
                account.provider_id == key.provider_id
                    && account.uuid.eq_ignore_ascii_case(&key.uuid)
            })
    });
    let order = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let mut decision_id = order.decision_id.clone();
    if decision_id.is_empty() {
        if let Some(rest) = order.id.strip_prefix("cycle-") {
            decision_id = rest.to_string();
        }
    }
    let decision = locked
        .store
        .decisions
        .iter()
        .find(|d| !decision_id.is_empty() && d.id == decision_id);
    let rule_version = if !order.rule_version.is_empty() {
        order.rule_version.clone()
    } else {
        decision
            .map(|d| d.history.len().to_string())
            .unwrap_or_default()
    };
    Some(ApprovalCallContext {
        group_id: order.group_id.clone(),
        work_order_id: order.id.clone(),
        subtask_id: String::new(),
        decision_id,
        rule_version,
        seat_id: order.position.clone().unwrap_or_default(),
        account: Some(key.clone()),
        store_id: order.store_id.clone(),
        platform: order.platform.clone(),
        work_epoch: order.work_epoch.clone(),
        session_id: user_msg_id.to_string(),
        device_id: locked.store.settings.webdav.sync_device_id.clone(),
        task_status: work_status_name(order.status).to_string(),
    })
}

/// Manual approval clicks arrive with the assistant message id. Find the
/// nearest preceding user turn in that direct topic and reuse its trusted
/// work-order binding; otherwise the caller must fail closed.
pub(crate) fn approval_context_for_direct_assistant_locked(
    locked: &InnerState,
    key: &AccountKey,
    assistant_msg_id: &str,
) -> Option<ApprovalCallContext> {
    if assistant_msg_id.trim().is_empty() {
        return None;
    }
    for chat in &locked.store.cue_direct_chats {
        let provider_matches = chat
            .provider_id
            .as_ref()
            .map_or_else(crate::providers::ProviderId::cue, |provider| provider.clone())
            == key.provider_id;
        if !provider_matches || !chat.account_uuid.eq_ignore_ascii_case(&key.uuid) {
            continue;
        }
        for messages in std::iter::once(&chat.messages).chain(
            chat.archived_topics.iter().map(|topic| &topic.messages),
        ) {
            let Some(pos) = messages.iter().position(|m| m.id == assistant_msg_id) else {
                continue;
            };
            let user_msg_id = messages[..pos]
                .iter()
                .rev()
                .find(|m| m.role == "user")
                .map(|m| m.id.as_str());
            if let Some(user_msg_id) = user_msg_id {
                return approval_context_for_direct_message_locked(locked, key, user_msg_id);
            }
        }
    }
    None
}

/// Recovery polling has no message id. Only one active work order bound to
/// this exact account may be used as trusted context. If several are active we
/// cannot know which one produced the platform request, so the caller must use
/// an unattributed hold context instead of guessing.
pub(crate) fn approval_context_for_account_locked(
    locked: &InnerState,
    key: &AccountKey,
) -> Option<ApprovalCallContext> {
    let mut matches = locked.store.work_orders.iter().filter(|order| {
        order.status != WorkOrderStatus::Done
            && order.status != WorkOrderStatus::Failed
            && order.account.as_ref().is_some_and(|account| {
                account.provider_id == key.provider_id
                    && account.uuid.eq_ignore_ascii_case(&key.uuid)
            })
    });
    let order = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let mut decision_id = order.decision_id.clone();
    if decision_id.is_empty() {
        if let Some(rest) = order.id.strip_prefix("cycle-") {
            decision_id = rest.to_string();
        }
    }
    let decision = locked
        .store
        .decisions
        .iter()
        .find(|d| !decision_id.is_empty() && d.id == decision_id);
    let rule_version = if !order.rule_version.is_empty() {
        order.rule_version.clone()
    } else {
        decision
            .map(|d| d.history.len().to_string())
            .unwrap_or_default()
    };
    Some(ApprovalCallContext {
        group_id: order.group_id.clone(),
        work_order_id: order.id.clone(),
        subtask_id: String::new(),
        decision_id,
        rule_version,
        seat_id: order.position.clone().unwrap_or_default(),
        account: Some(key.clone()),
        store_id: order.store_id.clone(),
        platform: order.platform.clone(),
        work_epoch: order.work_epoch.clone(),
        session_id: String::new(),
        device_id: locked.store.settings.webdav.sync_device_id.clone(),
        task_status: work_status_name(order.status).to_string(),
    })
}

pub(crate) fn account_has_scoped_work_locked(locked: &InnerState, key: &AccountKey) -> bool {
    locked.store.work_orders.iter().any(|order| {
        order.status != WorkOrderStatus::Done
            && order.status != WorkOrderStatus::Failed
            && order.account.as_ref().is_some_and(|account| {
                account.provider_id == key.provider_id
                    && account.uuid.eq_ignore_ascii_case(&key.uuid)
            })
    })
}

/// Deliberately unattributed context used when this account has scoped work
/// but the current request cannot be bound to one work-order root. Evaluation
/// fails closed and records a redacted manual-required event instead of falling
/// back to page text or the legacy global clicker.
pub(crate) fn unattributed_scoped_hold_context_locked(
    locked: &InnerState,
    key: &AccountKey,
) -> ApprovalCallContext {
    let seat_id = locked
        .store
        .prism_members
        .iter()
        .find(|m| same_account(&m.account, &Some(key.clone())))
        .map(|m| m.position_id.clone())
        .unwrap_or_default();
    ApprovalCallContext {
        group_id: None,
        work_order_id: String::new(),
        subtask_id: String::new(),
        decision_id: String::new(),
        rule_version: String::new(),
        work_epoch: String::new(),
        seat_id,
        account: Some(key.clone()),
        store_id: String::new(),
        platform: String::new(),
        session_id: String::new(),
        device_id: locked.store.settings.webdav.sync_device_id.clone(),
        task_status: String::new(),
    }
}

pub(crate) fn hold_context_if_scoped_work_locked(
    locked: &InnerState,
    key: &AccountKey,
) -> Option<ApprovalCallContext> {
    account_has_scoped_work_locked(locked, key)
        .then(|| unattributed_scoped_hold_context_locked(locked, key))
}

pub(crate) fn approval_receipt_status(status: u64, error: Option<&str>) -> ApprovalActionStatus {
    if error.is_some() || status == 0 {
        ApprovalActionStatus::ResultUnknown
    } else if (200..300).contains(&status) {
        ApprovalActionStatus::DecisionSent
    } else if matches!(status, 404 | 409 | 410) {
        ApprovalActionStatus::AlreadyProcessed
    } else {
        ApprovalActionStatus::Failed
    }
}

impl SessionManager {
    /// Trusted dispatcher contract used by H48-C/mainline after a decision is
    /// adopted and before work begins. These fields are business facts, not
    /// model-provided authorization; grant creation still validates them.
    pub async fn set_work_order_approval_scope(
        &self,
        work_order_id: &str,
        decision_id: &str,
        rule_version: &str,
        store_id: &str,
        platform: &str,
    ) -> Result<ManagerSnapshot, String> {
        let mut locked = self.inner.lock().await;
        if !locked_actor(&locked).is_admin() {
            return Err("只有当前主理人/管理员可以登记工单授权上下文".into());
        }
        let actor_key = locked_actor_key(&locked);
        let id = work_order_id.trim().to_string();
        let decision_id = decision_id.trim().to_string();
        if decision_id.is_empty() {
            return Err("决策号不能为空".into());
        }
        let Some(decision) = locked.store.decisions.iter().find(|d| d.id == decision_id) else {
            return Err("未找到工单对应拍板记录".into());
        };
        let current_revision = decision.history.len().to_string();
        let rule_version = if rule_version.trim().is_empty() {
            current_revision.clone()
        } else {
            rule_version.trim().to_string()
        };
        if rule_version != current_revision {
            return Err(format!(
                "规则版本已变化：登记为 {}，当前为 {}",
                rule_version, current_revision
            ));
        }
        let Some(index) = locked.store.work_orders.iter().position(|o| o.id == id) else {
            return Err("未找到工单".into());
        };
        let backup = locked.store.work_orders[index].clone();
        {
            let order = &mut locked.store.work_orders[index];
            order.decision_id = decision_id;
            order.rule_version = rule_version;
            order.store_id = store_id.trim().chars().take(160).collect();
            order.platform = platform.trim().chars().take(80).collect();
            order.updated_at_ms = now_ms();
        }
        audit_team_write_locked(&mut locked, "approval_scope_bind", &actor_key);
        if let Err(error) = locked.persist_metadata() {
            locked.store.work_orders[index] = backup;
            return Err(error);
        }
        self.mark_store_dirty();
        Ok(Self::snapshot_from_locked(&locked))
    }

    pub async fn upsert_approval_grant(
        &self,
        raw_input: ApprovalGrantInput,
    ) -> Result<ManagerSnapshot, String> {
        let mut locked = self.inner.lock().await;
        if !locked_actor(&locked).is_admin() {
            return Err("只有当前主理人/管理员可以创建授权范围".into());
        }
        let actor_key = locked_actor_key(&locked);
        let now = now_ms();
        let input = validate_grant_input(&locked, raw_input, now)?;
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let existing_same = locked
            .store
            .approval_grants
            .iter()
            .find(|g| g.id == input.id)
            .map(|g| {
                grant_matches_input(g, &input, &actor_key)
                    && g.status == ApprovalGrantStatus::Active
            })
            .unwrap_or(false);
        if existing_same {
            return Ok(Self::snapshot_from_locked(&locked));
        }
        if locked
            .store
            .approval_grants
            .iter()
            .any(|g| g.id == input.id)
        {
            return Err(
                "授权编号已存在且范围不可变；如需扩大或修改，请用新决策号/规则版本创建新授权"
                    .into(),
            );
        }
        let bind_work_order_id = input.work_order_id.clone();
        let bind_decision_id = input.decision_id.clone();
        let bind_rule_version = input.rule_version.clone();
        let bind_store_id = input.store_id.clone();
        let bind_platform = input.platform.clone();
        let grant = ApprovalGrant {
            id: input.id.clone(),
            decision_id: input.decision_id,
            rule_version: input.rule_version,
            work_order_id: input.work_order_id,
            subtask_id: input.subtask_id,
            work_epoch: input.work_epoch,
            group_id: input.group_id,
            seat_id: input.seat_id,
            account: input.account,
            account_alias: input.account_alias,
            store_id: input.store_id,
            platform: input.platform,
            tools: input.tools,
            resources: input.resources,
            actions: input.actions,
            publish_allowed: input.publish_allowed,
            external_send_allowed: input.external_send_allowed,
            valid_from_ms: input.valid_from_ms,
            expires_at_ms: input.expires_at_ms,
            max_actions: input.max_actions,
            used_actions: 0,
            status: ApprovalGrantStatus::Active,
            created_by: actor_key.clone(),
            created_at_ms: now,
            updated_at_ms: now,
            revoked_at_ms: 0,
            revoke_reason: String::new(),
            handoffs: Vec::new(),
        };
        let event = lifecycle_event(
            ApprovalEventKind::GrantCreated,
            &grant,
            &actor_key,
            &device_id,
            now,
            "主理人创建工单范围授权",
        );
        persist_approval_mutation_locked(&mut locked, move |locked| {
            if let Some(order) = locked
                .store
                .work_orders
                .iter_mut()
                .find(|order| order.id == bind_work_order_id)
            {
                if order.decision_id.is_empty() {
                    order.decision_id = bind_decision_id;
                }
                if order.rule_version.is_empty() {
                    order.rule_version = bind_rule_version;
                }
                if order.store_id.is_empty() && !bind_store_id.is_empty() {
                    order.store_id = bind_store_id;
                }
                if order.platform.is_empty() && !bind_platform.is_empty() {
                    order.platform = bind_platform;
                }
                order.updated_at_ms = now;
            }
            locked.store.approval_grants.push(grant);
            locked.store.approval_events.push(event);
            audit_team_write_locked(locked, "approval_grant_create", "创建工单范围授权");
            Ok(())
        })?;
        self.mark_store_dirty();
        Ok(Self::snapshot_from_locked(&locked))
    }

    pub async fn revoke_approval_grant(
        &self,
        grant_id: &str,
        reason: &str,
    ) -> Result<ManagerSnapshot, String> {
        let mut locked = self.inner.lock().await;
        if !locked_actor(&locked).is_admin() {
            return Err("只有当前主理人/管理员可以撤销授权".into());
        }
        let actor_key = locked_actor_key(&locked);
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let now = now_ms();
        let id = grant_id.trim().to_string();
        let Some(index) = locked.store.approval_grants.iter().position(|g| g.id == id) else {
            return Err("未找到授权记录".into());
        };
        if locked.store.approval_grants[index].status == ApprovalGrantStatus::Revoked {
            return Ok(Self::snapshot_from_locked(&locked));
        }
        let mut grant = locked.store.approval_grants[index].clone();
        grant.status = ApprovalGrantStatus::Revoked;
        grant.revoked_at_ms = now;
        grant.updated_at_ms = now;
        grant.revoke_reason = reason.chars().take(180).collect();
        let event = lifecycle_event(
            ApprovalEventKind::GrantRevoked,
            &grant,
            &actor_key,
            &device_id,
            now,
            if reason.trim().is_empty() {
                "主理人撤销剩余授权"
            } else {
                reason
            },
        );
        persist_approval_mutation_locked(&mut locked, move |locked| {
            locked.store.approval_grants[index] = grant;
            locked.store.approval_events.push(event);
            audit_team_write_locked(locked, "approval_grant_revoke", &id);
            Ok(())
        })?;
        self.mark_store_dirty();
        Ok(Self::snapshot_from_locked(&locked))
    }

    pub async fn handoff_approval_grant(
        &self,
        grant_id: &str,
        to_seat_id: &str,
        to_account: Option<AccountKey>,
        reason: &str,
    ) -> Result<ManagerSnapshot, String> {
        let mut locked = self.inner.lock().await;
        if !locked_actor(&locked).is_admin() {
            return Err("只有当前主理人/管理员可以交接授权".into());
        }
        let actor_key = locked_actor_key(&locked);
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let now = now_ms();
        let id = grant_id.trim().to_string();
        let Some(index) = locked.store.approval_grants.iter().position(|g| g.id == id) else {
            return Err("未找到授权记录".into());
        };
        let mut grant = locked.store.approval_grants[index].clone();
        let from_seat = grant.seat_id.clone();
        let from_account = grant.account.clone();
        apply_approval_handoff(
            &mut grant,
            &from_seat,
            from_account,
            to_seat_id,
            to_account,
            &actor_key,
            reason,
            now,
        )?;
        let event = lifecycle_event(
            ApprovalEventKind::GrantHandoff,
            &grant,
            &actor_key,
            &device_id,
            now,
            reason,
        );
        persist_approval_mutation_locked(&mut locked, move |locked| {
            locked.store.approval_grants[index] = grant;
            locked.store.approval_events.push(event);
            audit_team_write_locked(locked, "approval_grant_handoff", &id);
            Ok(())
        })?;
        self.mark_store_dirty();
        Ok(Self::snapshot_from_locked(&locked))
    }

    pub async fn complete_approval_grant(
        &self,
        grant_id: &str,
        reason: &str,
    ) -> Result<ManagerSnapshot, String> {
        let mut locked = self.inner.lock().await;
        if !locked_actor(&locked).is_admin() {
            return Err("只有当前主理人/管理员可以结束授权".into());
        }
        let actor_key = locked_actor_key(&locked);
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let now = now_ms();
        let id = grant_id.trim().to_string();
        let Some(index) = locked.store.approval_grants.iter().position(|g| g.id == id) else {
            return Err("未找到授权记录".into());
        };
        let mut grant = locked.store.approval_grants[index].clone();
        if grant.status == ApprovalGrantStatus::Active {
            grant.status = ApprovalGrantStatus::Completed;
            grant.updated_at_ms = now;
        }
        let event = lifecycle_event(
            ApprovalEventKind::GrantCompleted,
            &grant,
            &actor_key,
            &device_id,
            now,
            if reason.trim().is_empty() {
                "工单结束，剩余授权关闭"
            } else {
                reason
            },
        );
        persist_approval_mutation_locked(&mut locked, move |locked| {
            locked.store.approval_grants[index] = grant;
            locked.store.approval_events.push(event);
            audit_team_write_locked(locked, "approval_grant_complete", &id);
            Ok(())
        })?;
        self.mark_store_dirty();
        Ok(Self::snapshot_from_locked(&locked))
    }

    pub(crate) async fn reserve_scoped_protocol_decision(
        &self,
        context: &ApprovalCallContext,
        approval: &crate::storage::DirectApprovalRequest,
    ) -> ScopedApprovalAttempt {
        let now = now_ms();
        let mut locked = self.inner.lock().await;
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let outcome = persist_approval_mutation_locked(&mut locked, |locked| {
            Ok(reserve_scoped_approval(
                &mut locked.store.approval_grants,
                &mut locked.store.approval_actions,
                &mut locked.store.approval_events,
                context,
                approval,
                now,
                &device_id,
            ))
        });
        if outcome.is_ok() {
            self.mark_store_dirty();
        }
        match outcome {
            Ok(ApprovalReserveOutcome::AutoAllowOnce {
                decision,
                action_key,
                ..
            }) => ScopedApprovalAttempt::Allow {
                decision,
                action_key,
            },
            Ok(_) => ScopedApprovalAttempt::Hold,
            Err(error) => {
                eprintln!("[scoped-approval] persist reserve failed: {error}");
                ScopedApprovalAttempt::Hold
            }
        }
    }

    pub(crate) async fn finalize_scoped_protocol_decision(
        &self,
        action_key: &str,
        status: ApprovalActionStatus,
        protocol_status: u32,
        note: &str,
    ) {
        let now = now_ms();
        let mut locked = self.inner.lock().await;
        let device_id = locked.store.settings.webdav.ensure_device_id();
        let key = action_key.to_string();
        let note_owned = note.to_string();
        let outcome = persist_approval_mutation_locked(&mut locked, |locked| {
            Ok(finalize_approval_action(
                &mut locked.store.approval_actions,
                &mut locked.store.approval_events,
                &key,
                status,
                protocol_status,
                &note_owned,
                now,
                &device_id,
            ))
        });
        if outcome.is_ok() {
            self.mark_store_dirty();
        }
        if let Err(error) = outcome {
            eprintln!("[scoped-approval] persist finalize failed: {error}");
        }
    }

    /// H49-B read-only 21:30 reconcile entry. Loads grants/actions/events
    /// from the store and reduces the caller-supplied desensitized ledger +
    /// job inputs through the pure contract. Nothing is written, nothing is
    /// sent, and customer text is never deserialized from the ledger.
    pub async fn reconcile_review_reply_ledger_2130(
        &self,
        request: ReviewReply2130ReconcileRequest,
    ) -> Result<ReviewReply2130Reconcile, String> {
        let locked = self.inner.lock().await;
        let expected_business_day = if request.expected_business_day.trim().is_empty() {
            request.batch.business_day.clone()
        } else {
            request.expected_business_day.clone()
        };
        let device_id = if request.device_id.trim().is_empty() {
            locked.store.settings.webdav.sync_device_id.clone()
        } else {
            request.device_id.clone()
        };
        let job = ReviewReplyBatchJob {
            batch: &request.batch,
            expected_business_day: &expected_business_day,
            context: &request.context,
            reviews: &request.reviews,
            templates: &request.templates,
            template_load_error: request.template_load_error.as_deref(),
            executor: &request.executor,
            trusted_clock: request.trusted_clock.clone(),
            now_ms: request.now_ms,
            device_id: &device_id,
        };
        let out = if request.raw_rows.is_empty() {
            reconcile_2130_review_reply_ledger_value(
                &locked.store.approval_grants,
                &locked.store.approval_actions,
                &locked.store.approval_events,
                &request.persisted_drafts,
                &request.ledger,
                &job,
            )
        } else {
            reconcile_2130_review_reply_ledger(
                &locked.store.approval_grants,
                &locked.store.approval_actions,
                &locked.store.approval_events,
                &request.persisted_drafts,
                &request.raw_rows,
                &job,
            )
        };
        Ok(out)
    }
}
