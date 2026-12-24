//! Muse failure never auto-forwards. Own-API send requires a fresh explicit consent
//! bound to this request, actor, project, content and target. Duplicate and
//! unconfirmed records are judged before any recovery replay.

use super::{team_accounts, SessionManager};
use crate::storage::{AccountsStoreFile, ExternalAgentKind, ExternalAgentRecord};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RequestState {
  Pending,
  Submitted,
  Unconfirmed,
  Sending,
  Done,
  Cancelled,
}

#[derive(Debug, Clone)]
struct LedgerRow {
  actor_id: String,
  project_id: String,
  content: String,
  target_model_id: String,
  config_fingerprint: String,
  state: RequestState,
  recovered: bool,
}

#[derive(Debug, Clone)]
struct ConsentGrant {
  actor_id: String,
  project_id: String,
  content: String,
  target_model_id: String,
  config_fingerprint: String,
}

#[derive(Default)]
struct Ledger {
  requests: HashMap<String, LedgerRow>,
  consents: HashMap<String, ConsentGrant>,
  sends: u64,
}

fn ledger() -> &'static Mutex<Ledger> {
  static LEDGER: OnceLock<Mutex<Ledger>> = OnceLock::new();
  LEDGER.get_or_init(|| Mutex::new(Ledger::default()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TakeoverAction {
  Prompt { reason: String },
  Sent { text: String },
  Block { reason: String },
}

#[derive(Debug, Clone)]
pub(crate) struct ExecuteInput {
  pub request_id: String,
  pub actor_id: String,
  pub project_id: String,
  pub content: String,
  pub target_model_id: String,
  pub configured_model_ids: Vec<String>,
  pub account_authorized: bool,
  pub text_only: bool,
  pub has_attachments: bool,
  pub business_write: bool,
  pub background_message: bool,
  pub merchant_data: bool,
  pub task_forward: bool,
  pub muse_recovered: bool,
}

pub(crate) fn safe_service_host(base_url: &str) -> Option<String> {
  let raw = base_url.trim();
  if raw.is_empty() {
    return None;
  }
  let parsed = url::Url::parse(raw).ok()?;
  if !parsed.username().is_empty() || parsed.password().is_some() {
    return parsed.host_str().map(str::to_string);
  }
  parsed.host_str().map(str::to_string)
}

pub(crate) fn agent_config_fingerprint(agent: &ExternalAgentRecord) -> Option<String> {
  let host = safe_service_host(&agent.base_url)?;
  let model = agent.model.trim();
  if agent.id.trim().is_empty() || model.is_empty() {
    return None;
  }
  Some(format!("{}|{}|{}", agent.id.trim(), host, model))
}

pub(crate) fn classify_muse_failure(message: &str) -> &'static str {
  let text = message.trim();
  if text.contains("缺少 Muse 登录 Cookie")
    || text.contains("Muse 登录已过期")
    || text.contains("Muse 会话未登录")
    || text.contains("Muse 登录状态已失效")
  {
    "account-auth"
  } else if text.contains("全线不可用") || text.contains("Muse 服务中断") {
    "line-down"
  } else {
    "other"
  }
}

pub(crate) fn request_state(request_id: &str) -> Option<RequestState> {
  ledger()
    .lock()
    .expect("takeover ledger")
    .requests
    .get(request_id)
    .map(|row| row.state)
}

pub(crate) fn begin_request(
  request_id: &str,
  actor_id: &str,
  project_id: &str,
  content: &str,
  target_model_id: &str,
) {
  let mut guard = ledger().lock().expect("takeover ledger");
  guard.requests.insert(
    request_id.to_string(),
    LedgerRow {
      actor_id: actor_id.to_string(),
      project_id: project_id.to_string(),
      content: content.to_string(),
      target_model_id: target_model_id.to_string(),
      config_fingerprint: String::new(),
      state: RequestState::Pending,
      recovered: false,
    },
  );
}

pub(crate) fn mark_submit_attempted(request_id: &str) {
  let mut guard = ledger().lock().expect("takeover ledger");
  if let Some(row) = guard.requests.get_mut(request_id) {
    if row.state == RequestState::Pending {
      row.state = RequestState::Submitted;
    }
  }
}

pub(crate) fn mark_unconfirmed(request_id: &str) {
  let mut guard = ledger().lock().expect("takeover ledger");
  if let Some(row) = guard.requests.get_mut(request_id) {
    if row.state != RequestState::Cancelled && row.state != RequestState::Done {
      row.state = RequestState::Unconfirmed;
    }
  }
}

pub(crate) fn grant_consent(
  request_id: &str,
  actor_id: &str,
  project_id: &str,
  content: &str,
  target_model_id: &str,
) {
  grant_consent_with_fingerprint(request_id, actor_id, project_id, content, target_model_id, "");
}

pub(crate) fn grant_consent_with_fingerprint(
  request_id: &str,
  actor_id: &str,
  project_id: &str,
  content: &str,
  target_model_id: &str,
  config_fingerprint: &str,
) {
  let mut guard = ledger().lock().expect("takeover ledger");
  if let Some(row) = guard.requests.get_mut(request_id) {
    row.config_fingerprint = config_fingerprint.to_string();
  }
  guard.consents.insert(
    request_id.to_string(),
    ConsentGrant {
      actor_id: actor_id.to_string(),
      project_id: project_id.to_string(),
      content: content.to_string(),
      target_model_id: target_model_id.to_string(),
      config_fingerprint: config_fingerprint.to_string(),
    },
  );
}

pub(crate) fn cancel_feedback(request_id: &str, actor_id: &str) -> TakeoverAction {
  let mut guard = ledger().lock().expect("takeover ledger");
  let Some(row) = guard.requests.get(request_id) else {
    return TakeoverAction::Block { reason: "没有对应请求记录".into() };
  };
  if !row.actor_id.is_empty() && row.actor_id != actor_id {
    return TakeoverAction::Block { reason: "请求归属不匹配，未改写结果".into() };
  }
  match row.state {
    RequestState::Pending => {
      if let Some(row) = guard.requests.get_mut(request_id) {
        row.state = RequestState::Cancelled;
      }
      guard.consents.remove(request_id);
      TakeoverAction::Block { reason: "已取消，尚未发送".into() }
    }
    RequestState::Sending | RequestState::Submitted => {
      TakeoverAction::Block { reason: "发送中，不能声称未外传".into() }
    }
    RequestState::Unconfirmed => {
      TakeoverAction::Block { reason: "结果未知，不能声称未外传".into() }
    }
    RequestState::Done => TakeoverAction::Block { reason: "已完成，不能改写结果".into() },
    RequestState::Cancelled => TakeoverAction::Block { reason: "请求已取消".into() },
  }
}

pub(crate) fn cancel_request(request_id: &str) {
  let mut guard = ledger().lock().expect("takeover ledger");
  if let Some(row) = guard.requests.get_mut(request_id) {
    if row.state != RequestState::Done {
      row.state = RequestState::Cancelled;
    }
  }
  guard.consents.remove(request_id);
}

pub(crate) fn send_count() -> u64 {
  ledger().lock().expect("takeover ledger").sends
}

pub(crate) fn note_muse_submit_attempt(request_id: &str, project_id: &str, content: &str) {
  begin_request(request_id, "", project_id, content, "");
  mark_submit_attempted(request_id);
}

pub(crate) fn prompt_after_muse_failure(request_id: &str, message: &str) -> String {
  mark_unconfirmed(request_id);
  let kind = classify_muse_failure(message);
  let hint = if kind == "account-auth" {
    "单账号登录异常，不能视为全线故障。原文未转交自有模型。如需转交，请另行明确发起新问题并完成本次同意。"
  } else {
    "本次 Muse 未完成。原文未转交自有模型。如需转交，请另行明确发起新问题并完成本次同意。"
  };
  format!("{message}\n{hint}")
}

fn same_scope(grant: &ConsentGrant, input: &ExecuteInput) -> bool {
  grant.actor_id == input.actor_id
    && grant.project_id == input.project_id
    && grant.content == input.content
    && grant.target_model_id == input.target_model_id
}

pub(crate) async fn execute_consented_takeover<F, Fut>(
  input: ExecuteInput,
  sender: F,
) -> TakeoverAction
where
  F: FnOnce(String, String) -> Fut,
  Fut: std::future::Future<Output = Result<String, String>>,
{
  {
    let mut guard = ledger().lock().expect("takeover ledger");
    let Some(row) = guard.requests.get(&input.request_id) else {
      return TakeoverAction::Block { reason: "没有对应请求记录，未外传".into() };
    };
    if (!row.actor_id.is_empty() && row.actor_id != input.actor_id)
      || (!row.project_id.is_empty() && row.project_id != input.project_id)
      || (!row.content.is_empty() && row.content != input.content)
      || (!row.target_model_id.is_empty() && row.target_model_id != input.target_model_id)
    {
      return TakeoverAction::Prompt {
        reason: "缺少本次转交同意，或目标、内容、用户、项目已变更".into(),
      };
    }
    if row.state == RequestState::Cancelled {
      return TakeoverAction::Block { reason: "请求已取消".into() };
    }
    if row.state == RequestState::Done || row.state == RequestState::Sending {
      return TakeoverAction::Block { reason: "重复提交未再次外传".into() };
    }
    if row.state == RequestState::Unconfirmed || row.state == RequestState::Submitted {
      return TakeoverAction::Block {
        reason: "原请求结果未确认，不重试也不改道。请另行明确发起新问题".into(),
      };
    }
    if row.recovered || input.muse_recovered {
      return TakeoverAction::Block { reason: "恢复后不重放原请求".into() };
    }
    if input.business_write || input.background_message || input.merchant_data || input.task_forward {
      return TakeoverAction::Block { reason: "任务、商户数据和后台消息不自动转交".into() };
    }
    if !input.text_only || input.has_attachments {
      return TakeoverAction::Block { reason: "附件与媒体不转交".into() };
    }
    if !input.account_authorized {
      return TakeoverAction::Block { reason: "无账号授权，未外传".into() };
    }
    let consent_ok = guard
      .consents
      .get(&input.request_id)
      .map(|grant| {
        same_scope(grant, &input)
          && (grant.config_fingerprint.is_empty()
            || row.config_fingerprint.is_empty()
            || grant.config_fingerprint == row.config_fingerprint)
      })
      .unwrap_or(false);
    if !consent_ok {
      return TakeoverAction::Prompt {
        reason: "缺少本次转交同意，或目标、内容、用户、项目已变更".into(),
      };
    }
    if !input.configured_model_ids.iter().any(|id| id == &input.target_model_id) {
      return TakeoverAction::Block { reason: "目标模型未配置或已变更".into() };
    }
    if let Some(row) = guard.requests.get_mut(&input.request_id) {
      row.state = RequestState::Sending;
    }
  }

  match sender(input.target_model_id.clone(), input.content.clone()).await {
    Ok(text) => {
      let mut guard = ledger().lock().expect("takeover ledger");
      guard.sends += 1;
      if let Some(row) = guard.requests.get_mut(&input.request_id) {
        row.state = RequestState::Done;
      }
      guard.consents.remove(&input.request_id);
      TakeoverAction::Sent { text }
    }
    Err(_) => {
      mark_unconfirmed(&input.request_id);
      TakeoverAction::Block { reason: "提交结果未确认，不重试".into() }
    }
  }
}

pub(crate) fn configured_own_api_ids(store: &AccountsStoreFile) -> Vec<String> {
  let mut ids = Vec::new();
  for id in store
    .settings
    .computer_use
    .local_brain_agent_keys
    .iter()
    .filter_map(|k| k.strip_prefix("api:"))
    .chain(store.settings.computer_use.local_brain_agent_id.as_deref())
  {
    if ids.iter().any(|seen| seen == id) {
      continue;
    }
    if store.external_agents.iter().any(|agent| {
      agent.id == id
        && agent.kind == ExternalAgentKind::OpenaiApi
        && !agent.model.trim().is_empty()
        && !agent.base_url.trim().is_empty()
    }) {
      ids.push(id.to_string());
    }
  }
  ids
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TakeoverCommandResult {
  action: String,
  reason: String,
  text: Option<String>,
  send_count: u64,
}

fn command_result(action: TakeoverAction) -> TakeoverCommandResult {
  match action {
    TakeoverAction::Prompt { reason } => TakeoverCommandResult {
      action: "prompt".into(),
      reason,
      text: None,
      send_count: send_count(),
    },
    TakeoverAction::Sent { text } => TakeoverCommandResult {
      action: "sent".into(),
      reason: "已按本次同意发送".into(),
      text: Some(text),
      send_count: send_count(),
    },
    TakeoverAction::Block { reason } => TakeoverCommandResult {
      action: "block".into(),
      reason,
      text: None,
      send_count: send_count(),
    },
  }
}

#[tauri::command]
pub(crate) async fn muse_own_api_takeover_grant(
  mgr: State<'_, Arc<SessionManager>>,
  request_id: String,
  project_id: String,
  content: String,
  target_model_id: String,
  config_fingerprint: String,
) -> Result<TakeoverCommandResult, String> {
  mgr.require_team_command("muse_own_api_takeover_grant").await?;
  verify_takeover_project(&mgr, &project_id).await?;
  let (actor, selected, current_fp) = {
    let locked = mgr.inner.lock().await;
    let selected = user_selected_own_api_id(&locked.store);
    let current_fp = selected
      .as_deref()
      .and_then(|id| selected_own_api_agent(&locked.store, id))
      .and_then(agent_config_fingerprint);
    (team_accounts::locked_actor_key(&locked), selected, current_fp)
  };
  if actor == "anonymous" {
    return Ok(command_result(TakeoverAction::Block { reason: "无账号授权，未外传".into() }));
  }
  if selected.as_deref() != Some(target_model_id.as_str()) {
    return Ok(command_result(TakeoverAction::Block {
      reason: "目标模型或服务方已变更，本次同意无效".into(),
    }));
  }
  let Some(current_fp) = current_fp else {
    return Ok(command_result(TakeoverAction::Block { reason: "无真实配置，禁发".into() }));
  };
  if current_fp != config_fingerprint {
    return Ok(command_result(TakeoverAction::Block {
      reason: "服务端点或模型已变动，请重新预览确认".into(),
    }));
  }
  match request_state(&request_id) {
    Some(RequestState::Submitted | RequestState::Unconfirmed | RequestState::Sending | RequestState::Done) => {
      return Ok(command_result(TakeoverAction::Block {
        reason: "原请求结果未确认或已提交，不能把旧问题改成转交。请另行明确发起新问题".into(),
      }));
    }
    Some(RequestState::Cancelled) => {
      return Ok(command_result(TakeoverAction::Block { reason: "请求已取消".into() }));
    }
    Some(RequestState::Pending) | None => {
      begin_request(&request_id, &actor, &project_id, &content, &target_model_id);
    }
  }
  grant_consent_with_fingerprint(
    &request_id,
    &actor,
    &project_id,
    &content,
    &target_model_id,
    &config_fingerprint,
  );
  Ok(TakeoverCommandResult {
    action: "consent-recorded".into(),
    reason: "已记录本次转交同意，尚未发送".into(),
    text: None,
    send_count: send_count(),
  })
}

#[tauri::command]
pub(crate) async fn muse_own_api_takeover_execute(
  mgr: State<'_, Arc<SessionManager>>,
  request_id: String,
  project_id: String,
  content: String,
  target_model_id: String,
  config_fingerprint: String,
) -> Result<TakeoverCommandResult, String> {
  mgr.require_team_command("muse_own_api_takeover_execute").await?;
  verify_takeover_project(&mgr, &project_id).await?;
  let (actor, configured, selected, agent) = {
    let locked = mgr.inner.lock().await;
    let actor = team_accounts::locked_actor_key(&locked);
    let configured = configured_own_api_ids(&locked.store);
    let selected = user_selected_own_api_id(&locked.store);
    let agent = selected_own_api_agent(&locked.store, &target_model_id).cloned();
    (actor, configured, selected, agent)
  };
  if selected.as_deref() != Some(target_model_id.as_str()) {
    return Ok(command_result(TakeoverAction::Block {
      reason: "目标模型或服务方已变更，本次同意无效".into(),
    }));
  }
  let Some(agent) = agent else {
    return Ok(command_result(TakeoverAction::Block { reason: "无真实配置，禁发".into() }));
  };
  let Some(current_fp) = agent_config_fingerprint(&agent) else {
    return Ok(command_result(TakeoverAction::Block { reason: "无真实配置，禁发".into() }));
  };
  if current_fp != config_fingerprint {
    return Ok(command_result(TakeoverAction::Block {
      reason: "服务端点或模型已变动，请重新预览确认".into(),
    }));
  }
  let result = execute_consented_takeover(
    ExecuteInput {
      request_id,
      actor_id: actor.clone(),
      project_id,
      content: content.clone(),
      target_model_id,
      configured_model_ids: configured,
      account_authorized: actor != "anonymous",
      text_only: !content.trim().is_empty(),
      has_attachments: false,
      business_write: false,
      background_message: false,
      merchant_data: false,
      task_forward: false,
      muse_recovered: false,
    },
    move |_target, question| async move {
      super::model_center::consult(agent, "文本问答", &question, "")
        .await
        .map(|answer| answer.text)
    },
  )
  .await;
  Ok(command_result(result))
}

pub(crate) fn user_selected_own_api_id(store: &AccountsStoreFile) -> Option<String> {
  store
    .settings
    .computer_use
    .local_brain_agent_id
    .as_deref()
    .map(str::trim)
    .filter(|id| !id.is_empty())
    .map(str::to_string)
}

async fn verify_takeover_project(mgr: &SessionManager, project_id: &str) -> Result<(), String> {
  let project_id = project_id.trim();
  if project_id.is_empty() {
    return Err("缺少当前项目范围，未外传".into());
  }
  if project_id.starts_with("direct:") {
    return Ok(());
  }
  mgr
    .require_team_project_access("自提新问题", project_id, true)
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TakeoverPreview {
  available: bool,
  target_model_id: String,
  model_label: String,
  model_name: String,
  provider_label: String,
  service_host: String,
  config_fingerprint: String,
  scope: String,
  reason: Option<String>,
}

fn empty_preview(reason: &str) -> TakeoverPreview {
  TakeoverPreview {
    available: false,
    target_model_id: String::new(),
    model_label: String::new(),
    model_name: String::new(),
    provider_label: String::new(),
    service_host: String::new(),
    config_fingerprint: String::new(),
    scope: String::new(),
    reason: Some(reason.into()),
  }
}

#[tauri::command]
pub(crate) async fn muse_own_api_takeover_preview(
  mgr: State<'_, Arc<SessionManager>>,
  project_id: String,
) -> Result<TakeoverPreview, String> {
  mgr.require_team_command("muse_own_api_takeover_preview").await?;
  verify_takeover_project(&mgr, &project_id).await?;
  let locked = mgr.inner.lock().await;
  let actor = team_accounts::locked_actor_key(&locked);
  if actor == "anonymous" {
    return Ok(empty_preview("无账号授权，未外传"));
  }
  let selected = user_selected_own_api_id(&locked.store);
  let configured = configured_own_api_ids(&locked.store);
  let Some(target) = selected.filter(|id| configured.iter().any(|item| item == id)) else {
    return Ok(empty_preview("未选定已配置的自有模型"));
  };
  let Some(agent) = selected_own_api_agent(&locked.store, &target) else {
    return Ok(empty_preview("所选服务方与目标配置不一致"));
  };
  let Some(host) = safe_service_host(&agent.base_url) else {
    return Ok(empty_preview("无真实配置，禁发"));
  };
  let Some(fingerprint) = agent_config_fingerprint(agent) else {
    return Ok(empty_preview("无真实配置，禁发"));
  };
  Ok(TakeoverPreview {
    available: true,
    target_model_id: agent.id.clone(),
    model_label: agent.name.clone(),
    model_name: agent.model.clone(),
    provider_label: host.clone(),
    service_host: host,
    config_fingerprint: fingerprint,
    scope: "仅本次新问题，不含原对话、历史、任务、商户数据和附件".into(),
    reason: None,
  })
}

#[tauri::command]
pub(crate) async fn muse_own_api_takeover_cancel(
  mgr: State<'_, Arc<SessionManager>>,
  request_id: String,
) -> Result<TakeoverCommandResult, String> {
  mgr.require_team_command("muse_own_api_takeover_cancel").await?;
  let actor = {
    let locked = mgr.inner.lock().await;
    team_accounts::locked_actor_key(&locked)
  };
  Ok(command_result(cancel_feedback(&request_id, &actor)))
}

pub(crate) fn selected_own_api_agent<'a>(
  store: &'a AccountsStoreFile,
  target: &str,
) -> Option<&'a ExternalAgentRecord> {
  store.external_agents.iter().find(|agent| {
    agent.id == target
      && agent.kind == ExternalAgentKind::OpenaiApi
      && !agent.model.trim().is_empty()
      && !agent.base_url.trim().is_empty()
  })
}

#[cfg(test)]
pub(crate) fn reset_ledger_for_test() {
  let mut guard = ledger().lock().expect("takeover ledger");
  *guard = Ledger::default();
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;
  use std::sync::atomic::{AtomicU64, Ordering};
  use std::sync::{Arc, Mutex, OnceLock};

  fn test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().expect("takeover test lock")
  }

  fn sample(id: &str) -> ExecuteInput {
    ExecuteInput {
      request_id: id.into(),
      actor_id: "user-a".into(),
      project_id: "proj-a".into(),
      content: "今晚库存怎么看".into(),
      target_model_id: "api-local".into(),
      configured_model_ids: vec!["api-local".into(), "api-other".into()],
      account_authorized: true,
      text_only: true,
      has_attachments: false,
      business_write: false,
      background_message: false,
      merchant_data: false,
      task_forward: false,
      muse_recovered: false,
    }
  }

  fn counting_sender(counter: Arc<AtomicU64>) -> impl FnOnce(String, String) -> std::future::Ready<Result<String, String>> {
    move |_target, content| {
      counter.fetch_add(1, Ordering::SeqCst);
      std::future::ready(Ok(format!("echo:{content}")))
    }
  }

  #[tokio::test]
  async fn default_closed_and_admin_selected_are_not_consent() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-1", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let counter = Arc::new(AtomicU64::new(0));
    let result = execute_consented_takeover(sample("req-1"), counting_sender(counter.clone())).await;
    assert!(matches!(result, TakeoverAction::Prompt { .. }));
    assert_eq!(counter.load(Ordering::SeqCst), 0);
    assert_eq!(send_count(), 0);
  }

  #[tokio::test]
  async fn explicit_consent_sends_once_and_duplicate_is_blocked() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-2", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-2", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let counter = Arc::new(AtomicU64::new(0));
    let first = execute_consented_takeover(sample("req-2"), counting_sender(counter.clone())).await;
    assert!(matches!(first, TakeoverAction::Sent { .. }));
    let second = execute_consented_takeover(sample("req-2"), counting_sender(counter.clone())).await;
    assert!(matches!(second, TakeoverAction::Block { .. }));
    assert_eq!(counter.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn concurrent_duplicate_sends_at_most_once() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-dup", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-dup", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let counter = Arc::new(AtomicU64::new(0));
    let left = counting_sender(counter.clone());
    let right = counting_sender(counter.clone());
    let (a, b) = tokio::join!(
      execute_consented_takeover(sample("req-dup"), left),
      execute_consented_takeover(sample("req-dup"), right)
    );
    let sent = [a, b].into_iter().filter(|item| matches!(item, TakeoverAction::Sent { .. })).count();
    assert_eq!(sent, 1);
    assert_eq!(counter.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn unconfirmed_is_judged_before_recovery() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-3", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    mark_submit_attempted("req-3");
    mark_unconfirmed("req-3");
    grant_consent("req-3", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let mut input = sample("req-3");
    input.muse_recovered = true;
    let counter = Arc::new(AtomicU64::new(0));
    let result = execute_consented_takeover(input, counting_sender(counter.clone())).await;
    assert!(matches!(result, TakeoverAction::Block { reason } if reason.contains("未确认")));
    assert_eq!(counter.load(Ordering::SeqCst), 0);
  }

  #[tokio::test]
  async fn scope_change_cancel_auth_and_attachments_do_not_send() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-4", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-4", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let mut switched = sample("req-4");
    switched.target_model_id = "api-other".into();
    let counter = Arc::new(AtomicU64::new(0));
    assert!(matches!(
      execute_consented_takeover(switched, counting_sender(counter.clone())).await,
      TakeoverAction::Prompt { .. }
    ));
    cancel_request("req-4");
    assert!(matches!(
      execute_consented_takeover(sample("req-4"), counting_sender(counter.clone())).await,
      TakeoverAction::Block { .. }
    ));
    begin_request("req-5", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-5", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let mut no_auth = sample("req-5");
    no_auth.account_authorized = false;
    assert!(matches!(
      execute_consented_takeover(no_auth, counting_sender(counter.clone())).await,
      TakeoverAction::Block { .. }
    ));
    begin_request("req-6", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-6", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let mut files = sample("req-6");
    files.has_attachments = true;
    files.text_only = false;
    assert!(matches!(
      execute_consented_takeover(files, counting_sender(counter.clone())).await,
      TakeoverAction::Block { .. }
    ));
    assert_eq!(counter.load(Ordering::SeqCst), 0);
    assert_eq!(classify_muse_failure("Muse 登录已过期"), "account-auth");
  }

  #[test]
  fn selected_agent_must_be_local_openai_api() {
    let _guard = test_lock();
    let mut store = AccountsStoreFile::default();
    store.settings.computer_use.local_brain_agent_id = Some("brain".into());
    store.settings.computer_use.local_brain_agent_keys = vec!["api:brain".into()];
    store.external_agents = vec![serde_json::from_value(json!({
      "id":"brain","kind":"openai_api","name":"自有","baseUrl":"https://example.invalid/v1",
      "model":"text-demo","apiKey":"dummy","supportsVision":false,"enableComputerUse":false
    }))
    .unwrap()];
    assert_eq!(configured_own_api_ids(&store), vec!["brain".to_string()]);
    assert!(selected_own_api_agent(&store, "brain").is_some());
    assert_eq!(user_selected_own_api_id(&store).as_deref(), Some("brain"));
    assert_eq!(
      safe_service_host("https://user:secret@api.example.invalid/v1/chat/completions?api_key=sk-hidden").as_deref(),
      Some("api.example.invalid")
    );
    assert_eq!(safe_service_host(""), None);
  }

  #[test]
  fn cancel_reports_real_stage_and_does_not_claim_unsent_after_send() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-pending", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    assert!(matches!(
      cancel_feedback("req-pending", "user-a"),
      TakeoverAction::Block { reason } if reason.contains("尚未发送")
    ));
    begin_request("req-send", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    {
      let mut guard = ledger().lock().unwrap();
      guard.requests.get_mut("req-send").unwrap().state = RequestState::Sending;
    }
    assert!(matches!(
      cancel_feedback("req-send", "user-a"),
      TakeoverAction::Block { reason } if reason.contains("发送中") && reason.contains("不能声称未外传")
    ));
    {
      let mut guard = ledger().lock().unwrap();
      guard.requests.get_mut("req-send").unwrap().state = RequestState::Unconfirmed;
    }
    assert!(matches!(
      cancel_feedback("req-send", "user-a"),
      TakeoverAction::Block { reason } if reason.contains("未知")
    ));
    {
      let mut guard = ledger().lock().unwrap();
      guard.requests.get_mut("req-send").unwrap().state = RequestState::Done;
    }
    assert!(matches!(
      cancel_feedback("req-send", "user-a"),
      TakeoverAction::Block { reason } if reason.contains("已完成")
    ));
    assert!(matches!(
      cancel_feedback("req-send", "user-b"),
      TakeoverAction::Block { reason } if reason.contains("归属")
    ));
  }

  #[tokio::test]
  async fn restart_does_not_replay_and_same_id_target_change_drops_consent() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-restart", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-restart", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    reset_ledger_for_test();
    let counter = Arc::new(AtomicU64::new(0));
    let after_restart = execute_consented_takeover(sample("req-restart"), counting_sender(counter.clone())).await;
    assert!(matches!(after_restart, TakeoverAction::Block { .. }));
    assert_eq!(counter.load(Ordering::SeqCst), 0);

    begin_request("req-switch", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent("req-switch", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    let mut switched = sample("req-switch");
    switched.target_model_id = "api-other".into();
    let changed = execute_consented_takeover(switched, counting_sender(counter.clone())).await;
    assert!(matches!(changed, TakeoverAction::Prompt { .. }));
    assert_eq!(counter.load(Ordering::SeqCst), 0);
  }

  #[tokio::test]
  async fn same_id_endpoint_or_model_change_requires_new_preview() {
    let _guard = test_lock();
    reset_ledger_for_test();
    begin_request("req-fp", "user-a", "proj-a", "今晚库存怎么看", "api-local");
    grant_consent_with_fingerprint(
      "req-fp",
      "user-a",
      "proj-a",
      "今晚库存怎么看",
      "api-local",
      "api-local|api.example.invalid|text-demo",
    );
    {
      let mut guard = ledger().lock().unwrap();
      guard.requests.get_mut("req-fp").unwrap().config_fingerprint =
        "api-local|other.example.invalid|text-demo".into();
    }
    let counter = Arc::new(AtomicU64::new(0));
    let result = execute_consented_takeover(sample("req-fp"), counting_sender(counter.clone())).await;
    assert!(matches!(result, TakeoverAction::Prompt { .. } | TakeoverAction::Block { .. }));
    assert_eq!(counter.load(Ordering::SeqCst), 0);
  }
}
