//! H46 团队非敏感同步：多端只交换账号目录、分岗、绑定、在线可用性、执行设备、
//! 工单、拍板、聊天与知识等业务数据。登录态（Cookie/OAuth）、代理、API Key、
//! 外部智能体命令与私聊记录一律留在原执行端本机。

use crate::storage::{
    AccountKey, AccountRecord, AccountsStoreFile, ApprovalActionRecord, ApprovalEvent,
    ApprovalGrant, DecisionCycle, DecisionRecord, PrismMember, RoleMethod, TeamTemplate, WorkOrder,
};
use crate::sync_bundle::SyncBundlePayload;
use serde::{Deserialize, Serialize};

pub const NON_SENSITIVE_SCOPE: &str = "non_sensitive";
/// 执行端每 5 分钟推送一次席位目录心跳；超过 12 分钟（约两次心跳）未刷新即判为「原执行端未在线」。
pub const SEAT_DIRECTORY_HEARTBEAT_MS: u64 = 5 * 60_000;
pub const SEAT_HOST_STALE_MS: u64 = 12 * 60_000;

/// 非敏感模式下允许经事件流进出本机的业务事件；私聊与一切 remote_* 远控事件不出本机。
pub fn non_sensitive_event_kind_allowed(kind: &str) -> bool {
  matches!(
    kind,
    "group_upsert"
      | "group_message_upsert"
      | "group_delete"
      | "note_upsert"
      | "note_delete"
      | "seat_directory_upsert"
      | "seat_login_evidence_upsert"
  )
}

/// 跨设备登录证据事件（kind=seat_login_evidence_upsert）的信封真实性校验。
/// payload 须含 evidence_kind 与 device_id：
/// - directory/identity/verification 属自证类：payload.device_id 必须等于信封认证设备——任何设备不得代签他端的在场、身份或验证证据；
/// - revoke 可跨设备发起：payload.revoker_device_id 必须等于信封认证设备——撤销者必须是真实发起端，目标设备可以是任意端。
/// 校验只认服务端认证的信封设备，事件自报字段不作数。
pub fn seat_login_evidence_event_authentic(
  evidence_kind: &str,
  payload_device_id: &str,
  revoker_device_id: &str,
  envelope_device_id: &str,
) -> bool {
  if envelope_device_id.trim().is_empty() {
    return false;
  }
  match evidence_kind {
    "directory" | "identity" | "verification" => {
      !payload_device_id.trim().is_empty() && payload_device_id == envelope_device_id
    }
    "revoke" => !revoker_device_id.trim().is_empty() && revoker_device_id == envelope_device_id,
    _ => false,
  }
}

/// 目录心跳只能由执行端自报：事件声明的设备与每个席位的执行设备都必须等于服务端认证的信封设备。
pub fn seat_directory_event_authentic(
  device_id: &str,
  seats: &[SeatDirectoryEntry],
  envelope_device_id: &str,
) -> bool {
  !envelope_device_id.trim().is_empty()
    && device_id == envelope_device_id
    && seats.iter().all(|e| e.host_device_id == envelope_device_id)
}

pub fn workspace_from_store(store: &AccountsStoreFile) -> TeamWorkspaceSnapshot {
  TeamWorkspaceSnapshot {
    prism_members: store.prism_members.clone(),
    team_templates: store.team_templates.clone(),
    role_methods: store.role_methods.clone(),
    work_orders: store.work_orders.clone(),
    decisions: store.decisions.clone(),
        approval_grants: store.approval_grants.clone(),
        approval_actions: store.approval_actions.clone(),
        approval_events: store.approval_events.clone(),
  }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatDirectoryEntry {
  pub account: AccountKey,
  #[serde(default)]
  pub alias: String,
  /// 执行端本机该席位是否已登录可用（只传布尔，不传任何登录资料）。
  #[serde(default)]
  pub available: bool,
  #[serde(default)]
  pub positions: Vec<String>,
  #[serde(default)]
  pub member_names: Vec<String>,
  pub host_device_id: String,
  #[serde(default)]
  pub host_device_name: String,
  #[serde(default)]
  pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamWorkspaceSnapshot {
  #[serde(default)]
  pub prism_members: Vec<PrismMember>,
  #[serde(default)]
  pub team_templates: Vec<TeamTemplate>,
  #[serde(default)]
  pub role_methods: Vec<RoleMethod>,
  #[serde(default)]
  pub work_orders: Vec<WorkOrder>,
  #[serde(default)]
  pub decisions: Vec<DecisionRecord>,
    #[serde(default)]
    pub approval_grants: Vec<ApprovalGrant>,
    #[serde(default)]
    pub approval_actions: Vec<ApprovalActionRecord>,
    #[serde(default)]
    pub approval_events: Vec<ApprovalEvent>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMergeCounts {
  pub members: usize,
  pub templates: usize,
  pub role_methods: usize,
  pub work_orders: usize,
  pub decisions: usize,
    pub approval_grants: usize,
    pub approval_actions: usize,
    pub approval_events: usize,
}

impl TeamMergeCounts {
  pub fn total(&self) -> usize {
        self.members
            + self.templates
            + self.role_methods
            + self.work_orders
            + self.decisions
            + self.approval_grants
            + self.approval_actions
            + self.approval_events
  }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatHostStatus {
  pub host_online: bool,
  pub last_seen_ago_ms: u64,
  pub notice: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSeatView {
  #[serde(flatten)]
  pub entry: SeatDirectoryEntry,
  pub host_online: bool,
  pub last_seen_ago_ms: u64,
  pub notice: Option<String>,
}

pub fn seat_views(dir: &[SeatDirectoryEntry], now_ms: u64) -> Vec<TeamSeatView> {
  let mut out: Vec<TeamSeatView> = dir
    .iter()
    .map(|e| {
      let st = seat_host_status(e, now_ms);
      TeamSeatView {
        entry: e.clone(),
        host_online: st.host_online,
        last_seen_ago_ms: st.last_seen_ago_ms,
        notice: st.notice,
      }
    })
    .collect();
  out.sort_by(|a, b| {
    a.entry
      .host_device_name
      .cmp(&b.entry.host_device_name)
      .then_with(|| a.entry.alias.cmp(&b.entry.alias))
  });
  out
}

pub fn build_seat_directory(
  accounts: &[AccountRecord],
  members: &[PrismMember],
  host_device_id: &str,
  host_device_name: &str,
  now_ms: u64,
) -> Vec<SeatDirectoryEntry> {
  let host = host_device_id.trim();
  if host.is_empty() {
    return Vec::new();
  }
  accounts
    .iter()
    .filter(|a| !a.uuid.trim().is_empty())
    .map(|a| {
      let bound = |m: &&PrismMember| {
        m.account.as_ref().is_some_and(|k| {
          k.provider_id == a.provider_id && k.uuid.eq_ignore_ascii_case(&a.uuid)
        })
      };
      let mut positions: Vec<String> = members
        .iter()
        .filter(bound)
        .map(|m| m.position_id.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
      positions.sort();
      positions.dedup();
      let mut member_names: Vec<String> = members
        .iter()
        .filter(bound)
        .map(|m| m.name.trim().to_string())
        .filter(|n| !n.is_empty())
        .collect();
      member_names.sort();
      member_names.dedup();
      SeatDirectoryEntry {
        account: AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() },
        alias: a.alias.clone(),
        available: a.auth_state == crate::storage::AuthState::Authenticated,
        positions,
        member_names,
        host_device_id: host.to_string(),
        host_device_name: host_device_name.trim().to_string(),
        updated_at_ms: now_ms,
      }
    })
    .collect()
}

/// 非敏感口径：账号整包、Cookie、OAuth、代理池、私聊、外部智能体（含 API Key/命令）全部剔除。
pub fn sanitize_non_sensitive(payload: &mut SyncBundlePayload) {
  payload.accounts.clear();
  payload.account_cookies.clear();
  payload.dot_oauth_credentials.clear();
  payload.proxy_pools.clear();
  payload.cue_direct_chats.clear();
  payload.external_agents.clear();
  payload.scope = NON_SENSITIVE_SCOPE.to_string();
}

/// 按实际内容判定（不信任 scope 标签），供推送前自检与接收端防御。
pub fn sensitive_findings(payload: &SyncBundlePayload) -> Vec<&'static str> {
  let mut out = Vec::new();
  if !payload.accounts.is_empty() {
    out.push("accounts");
  }
  if !payload.account_cookies.is_empty() {
    out.push("cookies");
  }
  if !payload.dot_oauth_credentials.is_empty() {
    out.push("oauth");
  }
  if !payload.proxy_pools.is_empty() {
    out.push("proxy_pools");
  }
  if !payload.cue_direct_chats.is_empty() {
    out.push("direct_chats");
  }
  if !payload.external_agents.is_empty() {
    out.push("external_agents");
  }
  out
}

pub fn is_non_sensitive_payload(payload: &SyncBundlePayload) -> bool {
  payload.scope == NON_SENSITIVE_SCOPE
}

fn same_seat(a: &SeatDirectoryEntry, b: &SeatDirectoryEntry) -> bool {
  a.host_device_id == b.host_device_id
    && a.account.provider_id == b.account.provider_id
    && a.account.uuid.eq_ignore_ascii_case(&b.account.uuid)
}

/// 远端目录合并：按（执行设备, 席位）后写覆盖；本机执行端以本地为准不回灌；空端永不删除。
pub fn merge_seat_directory(
  dir: &mut Vec<SeatDirectoryEntry>,
  incoming: Vec<SeatDirectoryEntry>,
  local_device_id: &str,
) -> usize {
  let local = local_device_id.trim();
  let mut changed = 0usize;
  for item in incoming {
    let host = item.host_device_id.trim();
    if host.is_empty() || item.account.uuid.trim().is_empty() || (!local.is_empty() && host == local) {
      continue;
    }
    match dir.iter_mut().find(|e| same_seat(e, &item)) {
      Some(cur) if item.updated_at_ms > cur.updated_at_ms => {
        *cur = item;
        changed += 1;
      }
      Some(_) => {}
      None => {
        dir.push(item);
        changed += 1;
      }
    }
  }
  changed
}

pub fn seat_host_status(entry: &SeatDirectoryEntry, now_ms: u64) -> SeatHostStatus {
  let ago = now_ms.saturating_sub(entry.updated_at_ms);
  let host_online = ago <= SEAT_HOST_STALE_MS;
  let host = if entry.host_device_name.trim().is_empty() {
    entry.host_device_id.as_str()
  } else {
    entry.host_device_name.as_str()
  };
  let notice = if !host_online {
    Some(format!(
      "原执行端「{host}」未在线（最后心跳 {} 分钟前），该席位任务需等执行端上线或改派",
      ago / 60_000
    ))
  } else if !entry.available {
    Some(format!("原执行端「{host}」在线，但该席位未登录，需在执行端本机登录后再派单"))
  } else {
    None
  };
  SeatHostStatus { host_online, last_seen_ago_ms: ago, notice }
}

fn decision_cycle_stamp(record: &DecisionRecord) -> u64 {
    record.cycle.as_ref().map_or(0, |cycle| cycle.updated_ms)
}

fn same_decision_cycle_identity(a: &DecisionCycle, b: &DecisionCycle) -> bool {
    a.actor == b.actor
        && a.plan == b.plan
        && a.execution_id == b.execution_id
        && a.review_id == b.review_id
}

fn mark_decision_scope_conflict(
    winner: &mut DecisionCycle,
    loser_stamp: u64,
    scope_created_at_ms: u64,
) {
    let conflict_at = winner
        .updated_ms
        .max(loser_stamp)
        .max(scope_created_at_ms)
        .max(1);
    if let Some(scope) = winner.decision_scope.as_mut() {
        scope.revoked_at_ms = conflict_at;
        scope.revoke_reason = "范围副本不一致，已停止继承".into();
    }
    winner.grant_ms = 0;
    winner.updated_ms = winner.updated_ms.max(conflict_at);
}

fn merge_decision_cycle_scope(winner: &mut DecisionCycle, loser: &DecisionCycle) {
    if winner.decision_scope.is_none()
        && loser.decision_scope.is_some()
        && same_decision_cycle_identity(winner, loser)
    {
        winner.decision_scope = loser.decision_scope.clone();
        winner.grant_ms = loser.grant_ms;
    }
    if winner.grant_rule_id.is_empty() && same_decision_cycle_identity(winner, loser) {
        winner.grant_rule_id = loser.grant_rule_id.clone();
    }
    let Some(other) = loser.decision_scope.as_ref() else {
        return;
    };
    let Some((created_at_ms, same_target, same_actions, same_expiry, winner_revoked_at_ms)) = winner
        .decision_scope
        .as_ref()
        .map(|scope| {
            (
                scope.created_at_ms,
                scope.target == other.target,
                scope.actions == other.actions,
                scope.expires_at_ms == other.expires_at_ms,
                scope.revoked_at_ms,
            )
        })
    else {
        return;
    };
    if created_at_ms != other.created_at_ms {
        // A regrant is legitimate only after the previous unrevoked scope has expired.
        // Overlapping replicas are not intersected or widened; they fail closed.
        let winner_is_expired_successor =
            other.revoked_at_ms == 0 && other.expires_at_ms <= created_at_ms;
        if !winner_is_expired_successor {
            mark_decision_scope_conflict(winner, loser.updated_ms, created_at_ms);
        }
        return;
    }
    let conflict_at = winner
        .updated_ms
        .max(loser.updated_ms)
        .max(created_at_ms)
        .max(1);
    if !same_target || !same_actions || !same_expiry {
        if let Some(scope) = winner.decision_scope.as_mut() {
            scope.revoked_at_ms = conflict_at;
            scope.revoke_reason = "范围副本不一致，已停止继承".into();
        }
        winner.grant_ms = 0;
        winner.updated_ms = winner.updated_ms.max(conflict_at);
        return;
    }
    if other.revoked_at_ms != 0
        && (winner_revoked_at_ms == 0 || other.revoked_at_ms < winner_revoked_at_ms)
    {
        if let Some(scope) = winner.decision_scope.as_mut() {
            scope.revoked_at_ms = other.revoked_at_ms;
            scope.revoke_reason = other.revoke_reason.clone();
        }
    }
    if winner
        .decision_scope
        .as_ref()
        .is_some_and(|scope| scope.revoked_at_ms != 0)
    {
        winner.grant_ms = 0;
    }
}

fn merge_decision_record(current: &DecisionRecord, incoming: &DecisionRecord) -> DecisionRecord {
    let current_key = (current.history.len(), decision_cycle_stamp(current));
    let incoming_key = (incoming.history.len(), decision_cycle_stamp(incoming));
    let incoming_wins = incoming_key.0 > current_key.0
        || (incoming_key.0 == current_key.0 && incoming_key.1 > current_key.1);
    let (mut winner, loser) = if incoming_wins {
        (incoming.clone(), current)
    } else {
        (current.clone(), incoming)
    };
    if let (Some(winner_cycle), Some(loser_cycle)) = (winner.cycle.as_mut(), loser.cycle.as_ref()) {
        merge_decision_cycle_scope(winner_cycle, loser_cycle);
    }
    winner
}

/// 工作区合并：成员/模板/工单按 updatedAtMs 后写覆盖，岗位方法只补缺不覆盖，
/// 拍板按历史条数取更完整者，同历史按执行周期更新时间取新；同一免审范围的撤销与冲突副本优先；
/// 工单按去重键防重；对端为空时本端零变化。
pub fn merge_team_workspace(
    members: &mut Vec<PrismMember>,
    templates: &mut Vec<TeamTemplate>,
    role_methods: &mut Vec<RoleMethod>,
    work_orders: &mut Vec<WorkOrder>,
    decisions: &mut Vec<DecisionRecord>,
    approval_grants: &mut Vec<ApprovalGrant>,
    approval_actions: &mut Vec<ApprovalActionRecord>,
    approval_events: &mut Vec<ApprovalEvent>,
    incoming: TeamWorkspaceSnapshot,
) -> TeamMergeCounts {
    let mut counts = TeamMergeCounts::default();
    for m in incoming.prism_members {
        if m.id.trim().is_empty() {
            continue;
        }
        match members.iter_mut().find(|x| x.id == m.id) {
            Some(cur) if m.updated_at_ms > cur.updated_at_ms => {
                *cur = m;
                counts.members += 1;
            }
            Some(_) => {}
            None => {
                members.push(m);
                counts.members += 1;
            }
        }
    }
    for t in incoming.team_templates {
        if t.id.trim().is_empty() {
            continue;
        }
        match templates.iter_mut().find(|x| x.id == t.id) {
            Some(cur) if t.updated_at_ms > cur.updated_at_ms => {
                *cur = t;
                counts.templates += 1;
            }
            Some(_) => {}
            None => {
                templates.push(t);
                counts.templates += 1;
            }
        }
    }
    for rm in incoming.role_methods {
        if rm.id.trim().is_empty() {
            continue;
        }
        if !role_methods
            .iter()
            .any(|x| x.id == rm.id && x.role_id == rm.role_id)
        {
            role_methods.push(rm);
            counts.role_methods += 1;
        }
    }
    for wo in incoming.work_orders {
        if wo.id.trim().is_empty() {
            continue;
        }
        if let Some(cur) = work_orders.iter_mut().find(|x| x.id == wo.id) {
            if wo.updated_at_ms > cur.updated_at_ms {
                *cur = wo;
                counts.work_orders += 1;
            }
            continue;
        }
        let dup = !wo.dedupe_key.trim().is_empty()
            && work_orders.iter().any(|x| x.dedupe_key == wo.dedupe_key);
        if !dup {
            work_orders.push(wo);
            counts.work_orders += 1;
        }
    }
    for d in incoming.decisions {
        if d.id.trim().is_empty() {
            continue;
        }
        match decisions.iter_mut().find(|x| x.id == d.id) {
            Some(cur) => {
                let merged = merge_decision_record(cur, &d);
                if merged != *cur {
                    *cur = merged;
                    counts.decisions += 1;
                }
            }
            None => {
                decisions.push(d);
                counts.decisions += 1;
            }
        }
    }
    for grant in incoming.approval_grants {
        if grant.id.trim().is_empty() {
            continue;
        }
        match approval_grants.iter_mut().find(|x| x.id == grant.id) {
            Some(cur) => {
                let merged = crate::approval_policy::merge_approval_grant(cur, &grant);
                if merged != *cur {
                    *cur = merged;
                    counts.approval_grants += 1;
                }
            }
            None => {
                approval_grants.push(grant);
                counts.approval_grants += 1;
            }
        }
    }
    counts.approval_actions +=
        crate::approval_policy::merge_approval_actions(approval_actions, incoming.approval_actions);
    counts.approval_events +=
        crate::approval_policy::merge_approval_events(approval_events, incoming.approval_events);
    counts
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::providers::ProviderId;
  use serde_json::json;

  const NOW: u64 = 1_800_000_000_000;

  fn account(provider: &str, uuid: &str, alias: &str, auth: &str) -> AccountRecord {
    serde_json::from_value(json!({
      "providerId": provider, "uuid": uuid, "alias": alias, "createdAtMs": 1,
      "authState": auth, "proxyUrl": "http://user:secret@10.0.0.1:8080",
      "proxyPoolId": "pool-1", "cookieExpiresAtMs": 99
    }))
    .unwrap()
  }

  fn member(id: &str, name: &str, position: &str, uuid: Option<&str>, updated: u64) -> PrismMember {
    serde_json::from_value(json!({
      "id": id, "name": name, "title": "t", "positionId": position, "avatarChar": "x",
      "account": uuid.map(|u| json!({"providerId": "muse", "uuid": u})),
      "createdAtMs": 0, "updatedAtMs": updated
    }))
    .unwrap()
  }

  fn key(uuid: &str) -> AccountKey {
    AccountKey { provider_id: ProviderId::muse(), uuid: uuid.to_string() }
  }

  fn entry(device: &str, uuid: &str, updated: u64) -> SeatDirectoryEntry {
    SeatDirectoryEntry {
      account: key(uuid),
      alias: format!("seat-{uuid}"),
      available: true,
      positions: vec!["ops".into()],
      member_names: vec![],
      host_device_id: device.into(),
      host_device_name: format!("{device}-name"),
      updated_at_ms: updated,
    }
  }

  fn full_payload() -> SyncBundlePayload {
    serde_json::from_value(json!({
      "schemaVersion": 1, "exportedAtMs": NOW, "sourcePlatform": "macos",
      "accounts": [{"providerId": "muse", "uuid": "u1", "alias": "02", "createdAtMs": 1}],
      "accountCookies": {"muse:u1": [{"name": "sid", "value": "SECRET-COOKIE", "domain": ".x.com",
        "path": "/", "secure": true, "httpOnly": true, "sameSite": null, "maxAgeSecs": null}]},
      "dotOauthCredentials": {"dot:d1": {"accessToken": "SECRET-TOKEN"}},
      "groupChats": [],
      "externalAgents": [{"id": "e1", "kind": "openai_api", "name": "ext", "apiKey": "SECRET-KEY"}],
      "cueDirectChats": [{"accountUuid": "u1", "messages": []}],
      "customProviders": [{"id": "custom-1", "name": "Grok", "shortName": "G",
        "entryUrl": "https://grok.com", "allowedHosts": ["grok.com"], "createdAtMs": 1}],
      "promptTemplates": [{"id": "p1", "shortcut": "/r", "title": "复盘", "content": "复盘模板"}],
      "notes": [{"id": "n1", "title": "知识", "content": "门店口径", "updatedAtMs": 5}],
      "proxyPools": [{"id": "pool-1", "name": "p", "proxies": ["http://u:SECRET@1.2.3.4:1"]}],
      "providerOrder": ["muse"]
    }))
    .unwrap()
  }

  #[test]
  fn seat_directory_carries_positions_bindings_and_availability_only() {
    let accounts = vec![
      account("muse", "u-02", "02 · 五店经营", "authenticated"),
      account("muse", "u-05", "05 · 竞品选题", "logged_out"),
    ];
    let members = vec![
      member("ops", "陆遥", "growth", Some("u-05"), 3),
      member("lead", "林岚", "director", Some("u-02"), 3),
      member("copy", "南乔", "copy", Some("u-02"), 3),
      member("idle", "空岗", "visual", None, 0),
    ];
    let dir = build_seat_directory(&accounts, &members, "mac-dev", "Mac 主机", NOW);
    assert_eq!(dir.len(), 2);
    let s02 = dir.iter().find(|e| e.account.uuid == "u-02").expect("02 in directory");
    assert!(s02.available);
    assert_eq!(s02.positions, vec!["copy".to_string(), "director".to_string()]);
    assert_eq!(s02.member_names, vec!["南乔".to_string(), "林岚".to_string()]);
    assert_eq!(s02.host_device_id, "mac-dev");
    assert_eq!(s02.updated_at_ms, NOW);
    let s05 = dir.iter().find(|e| e.account.uuid == "u-05").unwrap();
    assert!(!s05.available);
    let wire = serde_json::to_string(&dir).unwrap();
    for banned in ["secret", "proxy", "cookie", "pool-1", "token"] {
      assert!(!wire.to_lowercase().contains(banned), "directory leaked {banned}: {wire}");
    }
    assert!(build_seat_directory(&accounts, &members, " ", "x", NOW).is_empty());
  }

  #[test]
  fn sanitize_strips_every_credential_class_and_keeps_business_data() {
    let mut payload = full_payload();
    assert_eq!(
      sensitive_findings(&payload),
      vec!["accounts", "cookies", "oauth", "proxy_pools", "direct_chats", "external_agents"]
    );
    sanitize_non_sensitive(&mut payload);
    assert!(sensitive_findings(&payload).is_empty());
    assert!(is_non_sensitive_payload(&payload));
    assert_eq!(payload.notes.len(), 1);
    assert_eq!(payload.prompt_templates.len(), 1);
    assert_eq!(payload.custom_providers.len(), 1);
    let wire = serde_json::to_string(&payload).unwrap();
    assert!(!wire.contains("SECRET"), "sanitized payload still has secrets: {wire}");
  }

  #[test]
  fn legacy_payload_without_scope_is_not_trusted_as_non_sensitive() {
    let payload = full_payload();
    assert!(!is_non_sensitive_payload(&payload));
    assert!(payload.seat_directory.is_empty());
    assert!(payload.team_workspace.is_none());
    let mut forged = full_payload();
    forged.scope = NON_SENSITIVE_SCOPE.to_string();
    assert!(!sensitive_findings(&forged).is_empty(), "scope label alone must not hide findings");
  }

  #[test]
  fn directory_merge_is_lww_idempotent_and_never_imports_local_host() {
    let mut dir = vec![entry("mac", "u1", 100)];
    let incoming = vec![
      entry("mac", "u1", 200),
      entry("mac", "u2", 150),
      entry("win-local", "u9", 300),
      entry("", "u8", 300),
    ];
    assert_eq!(merge_seat_directory(&mut dir, incoming.clone(), "win-local"), 2);
    assert_eq!(dir.len(), 2);
    assert_eq!(dir.iter().find(|e| e.account.uuid == "u1").unwrap().updated_at_ms, 200);
    assert_eq!(merge_seat_directory(&mut dir, incoming, "win-local"), 0, "replay must not change");
    assert_eq!(merge_seat_directory(&mut dir, vec![entry("mac", "u1", 50)], "win-local"), 0);
    assert_eq!(dir.iter().find(|e| e.account.uuid == "u1").unwrap().updated_at_ms, 200);
    assert_eq!(merge_seat_directory(&mut dir, Vec::new(), "win-local"), 0);
    assert_eq!(dir.len(), 2, "empty side never removes entries");
  }

  #[test]
  fn host_status_flags_offline_executor_and_unlogged_seat() {
    let fresh = entry("mac", "u1", NOW - 30_000);
    let st = seat_host_status(&fresh, NOW);
    assert!(st.host_online);
    assert!(st.notice.is_none());
    let beat_late = entry("mac", "u1", NOW - SEAT_DIRECTORY_HEARTBEAT_MS - 60_000);
    assert!(seat_host_status(&beat_late, NOW).host_online, "one late heartbeat is not offline");
    let stale = entry("mac", "u1", NOW - 20 * 60_000);
    let st = seat_host_status(&stale, NOW);
    assert!(!st.host_online);
    let notice = st.notice.expect("offline notice");
    assert!(notice.contains("原执行端") && notice.contains("未在线") && notice.contains("20 分钟"));
    let mut unlogged = entry("mac", "u1", NOW - 1_000);
    unlogged.available = false;
    let st = seat_host_status(&unlogged, NOW);
    assert!(st.host_online);
    assert!(st.notice.expect("unlogged notice").contains("未登录"));
  }

  #[test]
  fn directory_heartbeat_cannot_be_forged_for_another_host() {
    let own = vec![entry("mac", "u1", NOW)];
    assert!(seat_directory_event_authentic("mac", &own, "mac"));
    assert!(!seat_directory_event_authentic("mac", &own, "win"), "envelope from another device");
    assert!(!seat_directory_event_authentic("win", &own, "win"), "seat claims foreign host");
    assert!(!seat_directory_event_authentic("", &[], ""), "unattested envelope");
  }

  #[test]
  fn login_evidence_attestations_cannot_be_forged_for_another_device() {
    // 自证类:本端证据只认本端信封
    assert!(seat_login_evidence_event_authentic("verification", "lenovo", "", "lenovo"));
    assert!(!seat_login_evidence_event_authentic("verification", "lenovo", "", "mac"), "mac cannot sign lenovo verification");
    assert!(!seat_login_evidence_event_authentic("identity", "mac", "", "lenovo"), "lenovo cannot sign mac identity");
    assert!(!seat_login_evidence_event_authentic("directory", "", "", "lenovo"), "empty device rejected");
    // 撤销类:发起者必须是信封设备,目标可跨设备
    assert!(seat_login_evidence_event_authentic("revoke", "mac", "lenovo", "lenovo"), "lenovo revokes mac authorization");
    assert!(!seat_login_evidence_event_authentic("revoke", "mac", "mac", "lenovo"), "forged revoker rejected");
    // 未知证据种类一律拒绝
    assert!(!seat_login_evidence_event_authentic("unknown_kind", "lenovo", "", "lenovo"));
    assert!(!seat_login_evidence_event_authentic("verification", "lenovo", "", ""), "unattested envelope");
  }

  #[test]
  fn non_sensitive_event_gate_blocks_private_and_remote_control_kinds() {
    for ok in ["group_upsert", "group_message_upsert", "group_delete", "note_upsert", "note_delete", "seat_directory_upsert", "seat_login_evidence_upsert"] {
      assert!(non_sensitive_event_kind_allowed(ok), "{ok} should pass");
    }
    for blocked in ["direct_message_upsert", "remote_host_presence", "remote_task_dispatch", "remote_tool_call", "remote_tool_result", "", "GROUP_UPSERT"] {
      assert!(!non_sensitive_event_kind_allowed(blocked), "{blocked} must be blocked");
    }
  }

  #[test]
  fn workspace_merge_keeps_source_when_other_side_is_empty_and_is_idempotent() {
      let mut members = vec![member("lead", "林岚", "director", None, 0)];
      let mut templates: Vec<TeamTemplate> = Vec::new();
      let mut methods: Vec<RoleMethod> = vec![serde_json::from_value(
    json!({"roleId": "ops", "id": "m1", "name": "本地方法", "action": "local", "enabled": true}),
  )
  .unwrap()];
      let mut orders: Vec<WorkOrder> = vec![serde_json::from_value(
          json!({"id": "wo-local", "dedupeKey": "dk-1", "title": "本地单", "updatedAtMs": 10}),
      )
      .unwrap()];
      let mut decisions: Vec<DecisionRecord> = Vec::new();
      let mut approval_grants: Vec<ApprovalGrant> = Vec::new();
      let mut approval_actions: Vec<ApprovalActionRecord> = Vec::new();
      let mut approval_events: Vec<ApprovalEvent> = Vec::new();

      let empty = merge_team_workspace(
          &mut members,
          &mut templates,
          &mut methods,
          &mut orders,
          &mut decisions,
          &mut approval_grants,
          &mut approval_actions,
          &mut approval_events,
          TeamWorkspaceSnapshot::default(),
      );
      assert_eq!(empty.total(), 0);
      assert_eq!((members.len(), methods.len(), orders.len()), (1, 1, 1));

      let incoming: TeamWorkspaceSnapshot = serde_json::from_value(json!({
        "prismMembers": [
          {"id": "lead", "name": "林岚", "positionId": "director",
           "account": {"providerId": "muse", "uuid": "u-06"}, "updatedAtMs": 50},
          {"id": "audit", "name": "沈砚", "positionId": "reviewer", "updatedAtMs": 40}
        ],
        "teamTemplates": [{"id": "tpl", "name": "内容组", "roles": [], "workflowMode": "relay",
          "createdAtMs": 1, "updatedAtMs": 2}],
        "roleMethods": [
          {"roleId": "ops", "id": "m1", "name": "远端覆盖", "action": "remote", "enabled": false},
          {"roleId": "ops", "id": "m2", "name": "新方法", "action": "remote", "enabled": true}
        ],
        "workOrders": [
          {"id": "wo-remote-dup", "dedupeKey": "dk-1", "title": "重复单", "updatedAtMs": 99},
          {"id": "wo-2", "dedupeKey": "dk-2", "title": "新工单", "updatedAtMs": 20}
        ],
        "decisions": [{"id": "d1", "submittedBy": "02", "createdAtMs": 1, "brief": {},
          "history": [{"result": "adopt", "by": "主理人", "note": "", "atMs": 3}]}]
      }))
      .unwrap();

      let counts = merge_team_workspace(
          &mut members,
          &mut templates,
          &mut methods,
          &mut orders,
          &mut decisions,
          &mut approval_grants,
          &mut approval_actions,
          &mut approval_events,
          incoming.clone(),
      );
      assert_eq!(
          counts,
          TeamMergeCounts {
              members: 2,
              templates: 1,
              role_methods: 1,
              work_orders: 1,
              decisions: 1,
              approval_grants: 0,
              approval_actions: 0,
              approval_events: 0,
          }
      );
      let lead = members.iter().find(|m| m.id == "lead").unwrap();
      assert_eq!(
          lead.account.as_ref().map(|k| k.uuid.as_str()),
          Some("u-06"),
          "binding synced"
      );
      let m1 = methods.iter().find(|m| m.id == "m1").unwrap();
      assert_eq!(m1.name, "本地方法", "local method never overwritten");
      assert!(
          orders.iter().all(|o| o.id != "wo-remote-dup"),
          "dedupe key duplicate skipped"
      );
      assert_eq!(orders.len(), 2);

      let replay = merge_team_workspace(
          &mut members,
          &mut templates,
          &mut methods,
          &mut orders,
          &mut decisions,
          &mut approval_grants,
          &mut approval_actions,
          &mut approval_events,
          incoming,
      );
      assert_eq!(
          replay.total(),
          0,
          "replaying the same snapshot changes nothing"
      );

      let longer: TeamWorkspaceSnapshot = serde_json::from_value(json!({
        "decisions": [{"id": "d1", "submittedBy": "02", "createdAtMs": 1, "brief": {},
          "history": [{"result": "adopt", "by": "主理人", "note": "", "atMs": 3},
                      {"result": "reopen", "by": "主理人", "note": "复盘", "atMs": 9}]}]
      }))
      .unwrap();
      let c = merge_team_workspace(
          &mut members,
          &mut templates,
          &mut methods,
          &mut orders,
          &mut decisions,
          &mut approval_grants,
          &mut approval_actions,
          &mut approval_events,
          longer,
      );
      assert_eq!(c.decisions, 1);
      assert_eq!(decisions[0].history.len(), 2);
  }


  fn scoped_decision(target: &str, updated: u64, revoked: u64) -> DecisionRecord {
    let grant_ms = if revoked == 0 { 100 } else { 0 };
    let revoke_reason = if revoked == 0 { "" } else { "主理人撤销" };
    serde_json::from_value(json!({
      "id": "d-scope", "groupId": "g", "submittedBy": "02", "createdAtMs": 1,
      "brief": {"area": "运营", "title": "同范围只读", "proposal": "读取报表", "impact": "", "question": ""},
      "history": [{"result": "adopt", "by": "主理人", "note": "", "atMs": 2}],
      "cycle": {
        "plan": {"groupId": "g", "executor": {"providerId": "muse", "uuid": "1"},
          "reviewer": {"providerId": "muse", "uuid": "2"}, "metric": "核销率", "baseline": "",
          "hours": 24, "analysisOnly": true},
        "actor": "local-operator", "executorLabel": "运营", "reviewerLabel": "主审", "phase": "reviewed",
        "executionId": "e", "reviewId": "r", "receipt": "范围：甲店", "review": "", "problem": "",
        "nextId": "", "dueMs": 0, "updatedMs": updated, "grantMs": grant_ms,
        "automatic": false,
        "decisionScope": {"target": target, "actions": ["read"], "createdAtMs": 100,
          "expiresAtMs": 200000, "revokedAtMs": revoked, "revokeReason": revoke_reason}
      }
    }))
    .unwrap()
  }

  #[test]
  fn b05_decision_scope_merge_keeps_revocation_and_rejects_scope_conflict() {
    let mut members: Vec<PrismMember> = Vec::new();
    let mut templates: Vec<TeamTemplate> = Vec::new();
    let mut methods: Vec<RoleMethod> = Vec::new();
    let mut orders: Vec<WorkOrder> = Vec::new();
    let mut approval_grants: Vec<ApprovalGrant> = Vec::new();
    let mut approval_actions: Vec<ApprovalActionRecord> = Vec::new();
    let mut approval_events: Vec<ApprovalEvent> = Vec::new();
    let mut merge_in = |local: &mut Vec<DecisionRecord>, incoming: DecisionRecord| {
      merge_team_workspace(
        &mut members,
        &mut templates,
        &mut methods,
        &mut orders,
        local,
        &mut approval_grants,
        &mut approval_actions,
        &mut approval_events,
        TeamWorkspaceSnapshot {
          decisions: vec![incoming],
          ..TeamWorkspaceSnapshot::default()
        },
      )
    };

    let active = scoped_decision("甲店", 200, 0);
    let mut decisions = vec![active.clone()];
    assert_eq!(merge_in(&mut decisions, scoped_decision("甲店", 300, 300)).decisions, 1);
    let cycle = decisions[0].cycle.as_ref().unwrap();
    assert_eq!(cycle.grant_ms, 0);
    assert_eq!(cycle.decision_scope.as_ref().unwrap().revoked_at_ms, 300);
    assert_eq!(merge_in(&mut decisions, active).decisions, 0, "stale active replica must not undo revocation");
    assert_eq!(decisions[0].cycle.as_ref().unwrap().decision_scope.as_ref().unwrap().revoked_at_ms, 300);

    let mut retained = vec![scoped_decision("甲店", 200, 0)];
    let mut stripped = scoped_decision("甲店", 400, 0);
    {
      let cycle = stripped.cycle.as_mut().unwrap();
      cycle.decision_scope = None;
      cycle.grant_ms = 0;
    }
    assert_eq!(merge_in(&mut retained, stripped).decisions, 1);
    assert!(retained[0].cycle.as_ref().unwrap().decision_scope.is_some(), "scope metadata must not be erased by a replica");

    let mut overlapping = vec![scoped_decision("甲店", 200, 0)];
    let mut second_grant = scoped_decision("甲店", 300, 0);
    {
      let cycle = second_grant.cycle.as_mut().unwrap();
      cycle.grant_ms = 150;
      let scope = cycle.decision_scope.as_mut().unwrap();
      scope.created_at_ms = 150;
      scope.expires_at_ms = 200100;
    }
    assert_eq!(merge_in(&mut overlapping, second_grant).decisions, 1);
    assert_ne!(
      overlapping[0].cycle.as_ref().unwrap().decision_scope.as_ref().unwrap().revoked_at_ms,
      0,
      "overlapping grants must fail closed"
    );

    let mut conflicted = vec![scoped_decision("甲店", 200, 0)];
    assert_eq!(merge_in(&mut conflicted, scoped_decision("乙店", 300, 0)).decisions, 1);
    let cycle = conflicted[0].cycle.as_ref().unwrap();
    let scope = cycle.decision_scope.as_ref().unwrap();
    assert_eq!(cycle.grant_ms, 0);
    assert_ne!(scope.revoked_at_ms, 0, "target conflict must fail closed");
    assert_eq!(scope.revoke_reason, "范围副本不一致，已停止继承");
  }
}
