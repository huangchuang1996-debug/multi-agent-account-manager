mod approval_policy;
#[cfg(desktop)]
mod browser_bridge;
mod context_guard;
mod desktop_tools;
mod doc_extract;
mod extensions;
mod hive_lark;
mod cloud_lark;
mod group_orchestrator;
mod group_transport;
mod model_diagnostic;
mod group_timing;
#[cfg(desktop)]
mod im_channel;
#[cfg(desktop)]
mod mcp_bridge;
mod note_agent;
mod platform;
mod prism_team;
mod prism_library;
mod prism_devices;
mod protocol_client;
mod protocol_cue;
mod protocol_dot;
mod protocol_hark;
mod protocol_muse;
mod protocol_xiaodou;
mod providers;
mod proxy_bridge;
pub mod review_reply_policy;
#[cfg(test)]
mod review_reply_ledger_doc_tests;
mod self_hosted_sync;
mod session_manager;
mod singbox_sidecar;
mod site_adapters;
mod storage;
mod sync_bundle;
mod team_accounts;
mod team_sync;
mod updater;

use platform::ProxyTestResult;
use session_manager::{
  CachedMediaPayload, GroupFileEntry, ImportSyncBundleResponse, ManagerSnapshot, ScanQrResult,
  SessionManager, StorageUsage, APP_TITLE,
};
use review_reply_policy::{ReviewReply2130Reconcile, ReviewReply2130ReconcileRequest};
use site_adapters::SiteAdaptersSnapshot;
use storage::{
  AccountKey, ActivityPrefs, ApprovalGrantInput, BrowserBridgeStatus, CalendarEvent,
  ComputerUseSettings, ExternalAgentKind,
  GatewayUpstream, GroupMemberRole, GroupSharedSkill, GroupTaskCardStatus, GroupWorkflowMode,
  HomeTodo, ImChannelConfig, ImChannelRuntimeStatus, ImWechatQrPollResult, ImWechatQrStartResult,
  LocalGatewayConfig, LocalGatewayPoolTestResult, LocalGatewayStatus, LocalMcpStatus,
  McpServerConfig, McpToolTestResult, PrismMember, ProjectCardPrefs, RoleMethod, SubscriptionNode,
  TeamTemplate, ToolRegistryEntry, WorkOrderSourceKind, WorkOrderStatus,
};
use sync_bundle::{
  CloudSyncConfigQrResult, CloudSyncPushResult, CloudSyncRequestConfig, CloudSyncTestResult,
  ExportSyncBundleResponse, LanSyncShareInfo, WebDavPushResult, WebDavTestResult,
};
#[cfg(desktop)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use updater::{InstallUpdateOutcome, InstallUpdateRequest, UpdateCheckResult};

#[cfg(desktop)]
static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(desktop)]
struct TrayItems {
  toggle: tauri::menu::MenuItem<tauri::Wry>,
  quit: tauri::menu::MenuItem<tauri::Wry>,
}

#[tauri::command]
async fn get_manager_state(mgr: State<'_, Arc<SessionManager>>) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("get_manager_state").await?;
  if let Some(error) = mgr.storage_error().await {
    return Err(error);
  }
  Ok(mgr.get_snapshot().await)
}

#[tauri::command]
async fn select_provider(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("select_provider").await?;
  mgr.select_provider(&app, &provider_id).await
}

#[tauri::command]
async fn sync_push_seat_login_evidence(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  evidence: serde_json::Value,
) -> Result<(), String> {
  mgr.require_team_command("sync_push_seat_login_evidence").await?;
  mgr.push_seat_login_evidence(&app, evidence).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn add_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
  alias: String,
  proxy_url: Option<String>,
  timezone: Option<String>,
  raw_cookies: Option<String>,
  proxy_pool_id: Option<String>,
  proxy_pool_node_id: Option<String>,
  proxy_via_relay: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("add_account").await?;
  mgr
    .add_account(
      &app,
      &provider_id,
      &alias,
      proxy_url.as_deref(),
      timezone.as_deref(),
      raw_cookies.as_deref(),
      proxy_pool_id.as_deref(),
      proxy_pool_node_id.as_deref(),
      proxy_via_relay,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn rename_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
  uuid: String,
  alias: String,
  proxy_url: Option<String>,
  timezone: Option<String>,
  proxy_pool_id: Option<String>,
  proxy_pool_node_id: Option<String>,
  proxy_via_relay: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("rename_account").await?;
  mgr
    .update_account_settings(
      &app,
      &provider_id,
      &uuid,
      &alias,
      proxy_url.as_deref(),
      timezone.as_deref(),
      proxy_pool_id.as_deref(),
      proxy_pool_node_id.as_deref(),
      proxy_via_relay,
    )
    .await
}

#[tauri::command]
async fn copy_account_cookie(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
) -> Result<(), String> {
  mgr.require_team_command("copy_account_cookie").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以复制 Cookie".to_string());
  }
  mgr.copy_account_cookie(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn import_account_cookies(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  raw_cookies: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("import_account_cookies").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导入 Cookie".to_string());
  }
  mgr
    .import_account_cookies(&app, &provider_id, &uuid, &raw_cookies)
    .await
}

#[tauri::command]
async fn start_cue_browser_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("start_cue_browser_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发起 Cue 登录".to_string());
  }
  mgr.start_cue_browser_login(&app, &uuid).await
}

#[tauri::command]
async fn import_cue_token_or_cookies(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  raw_input: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("import_cue_token_or_cookies").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导入 Cue 凭据".to_string());
  }
  mgr.import_cue_token_or_cookies(&app, &uuid, &raw_input).await
}

#[tauri::command]
async fn refresh_cue_account_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("refresh_cue_account_status").await?;
  mgr.refresh_cue_account_status(&app, &uuid).await
}

#[tauri::command]
async fn sync_cue_agents(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("sync_cue_agents").await?;
  mgr.sync_cue_agents(&app, &uuid).await
}

#[tauri::command]
async fn select_cue_agent(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
  agent_uid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("select_cue_agent").await?;
  mgr.select_cue_agent(&app, &uuid, &agent_uid).await
}

#[tauri::command]
async fn save_cue_custom_role(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
  role_id: Option<String>,
  name: String,
  session_uid: Option<String>,
  role_prompt: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_cue_custom_role").await?;
  mgr
    .save_cue_custom_role(
      &app,
      &uuid,
      role_id.as_deref(),
      &name,
      session_uid.as_deref(),
      role_prompt.as_deref(),
    )
    .await
}

#[tauri::command]
async fn delete_cue_custom_role(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
  role_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_cue_custom_role").await?;
  mgr.delete_cue_custom_role(&app, &uuid, &role_id).await
}

#[tauri::command]
async fn logout_cue_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("logout_cue_account").await?;
  mgr.logout_cue_account(&app, &uuid).await
}

#[tauri::command]
async fn start_xiaodou_qr_login(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<session_manager::XiaodouQrStartResult, String> {
  mgr.require_team_command("start_xiaodou_qr_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发起小豆扫码登录".to_string());
  }
  mgr.start_xiaodou_qr_login(&uuid).await
}

#[tauri::command]
async fn poll_xiaodou_qr_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  token: String,
) -> Result<session_manager::XiaodouQrPollResult, String> {
  mgr.require_team_command("poll_xiaodou_qr_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以轮询小豆扫码状态".to_string());
  }
  mgr.poll_xiaodou_qr_login(&app, &uuid, &token).await
}

#[tauri::command]
async fn logout_xiaodou_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("logout_xiaodou_account").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以退出小豆账号".to_string());
  }
  mgr.logout_xiaodou_account(&app, &uuid).await
}

#[tauri::command]
async fn start_dot_browser_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("start_dot_browser_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发起 ChatGPT Dot 授权登录".to_string());
  }
  mgr.start_dot_browser_login(&app, &uuid).await
}

#[tauri::command]
async fn cancel_dot_browser_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("cancel_dot_browser_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以取消 ChatGPT Dot 登录等待".to_string());
  }
  mgr.cancel_dot_browser_login(&app, &uuid).await
}

#[tauri::command]
async fn complete_dot_oauth_callback(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  input: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("complete_dot_oauth_callback").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导入 ChatGPT Dot 授权凭据".to_string());
  }
  mgr.complete_dot_oauth_callback(&app, &uuid, &input).await
}

#[tauri::command]
async fn logout_dot_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("logout_dot_account").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以退出 ChatGPT Dot 账号".to_string());
  }
  mgr.logout_dot_account(&app, &uuid).await
}

#[tauri::command]
async fn send_xiaodou_sms_code(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  mobile: String,
) -> Result<session_manager::XiaodouSmsSendResponse, String> {
  mgr.require_team_command("send_xiaodou_sms_code").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发送小豆短信验证码".to_string());
  }
  mgr.send_xiaodou_sms_code(&uuid, &mobile).await
}

#[tauri::command]
async fn login_xiaodou_sms_code(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  mobile: String,
  code: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("login_xiaodou_sms_code").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以登录小豆账号".to_string());
  }
  mgr.login_xiaodou_sms_code(&app, &uuid, &mobile, &code).await
}

#[tauri::command]
async fn open_xiaodou_sso_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("open_xiaodou_sso_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以打开小豆认证窗口".to_string());
  }
  mgr.open_xiaodou_sso_login(&app, &uuid).await
}

#[tauri::command]
async fn check_xiaodou_login_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("check_xiaodou_login_status").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以同步小豆登录态".to_string());
  }
  mgr.check_xiaodou_login_status(&app, &uuid).await
}

#[tauri::command]
async fn cancel_cue_browser_waiting(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("cancel_cue_browser_waiting").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以取消浏览器等待".to_string());
  }
  mgr.cancel_cue_browser_waiting(&app, &uuid).await
}

#[tauri::command]
async fn reopen_hark_browser_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reopen_hark_browser_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉起 Hark 登录".to_string());
  }
  mgr.reopen_hark_browser_login(&app, &uuid).await
}

#[tauri::command]
async fn cancel_hark_browser_waiting(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("cancel_hark_browser_waiting").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以取消浏览器等待".to_string());
  }
  mgr.cancel_hark_browser_waiting(&app, &uuid).await
}

#[tauri::command]
async fn send_cue_direct_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
  content: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("send_cue_direct_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发送 Cue 单聊消息".to_string());
  }
  mgr.send_cue_direct_message(&app, &uuid, &content).await
}

#[tauri::command]
async fn clear_cue_direct_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("clear_cue_direct_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以开启 Cue 新对话".to_string());
  }
  mgr.clear_cue_direct_chat(&app, &uuid).await
}

#[tauri::command]
async fn set_account_lightweight_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  enabled: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_account_lightweight_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换轻量单聊模式".to_string());
  }
  mgr
    .set_account_lightweight_chat(&app, &provider_id, &uuid, enabled)
    .await
}

#[tauri::command]
async fn prewarm_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
) -> Result<(), String> {
  mgr.require_team_command("prewarm_account").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以预热账号".to_string());
  }
  mgr.prewarm_account(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn batch_set_lightweight_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("batch_set_lightweight_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以批量切换轻量模式".to_string());
  }
  mgr.batch_set_lightweight_chat(&app, enabled).await
}

#[tauri::command]
async fn prism_advisor_cloud_policy(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  environments: serde_json::Value,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_advisor_cloud_policy").await?;
  mgr.set_advisor_cloud_policy(environments).await
}

#[tauri::command]
async fn prism_advisor_cloud_policy_status(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_advisor_cloud_policy_status").await?;
  mgr.advisor_cloud_policy_status().await
}

#[tauri::command]
async fn prism_daily_report(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  action: String,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_daily_report").await?;
  if action != "status" && action != "enable" && action != "disable"
    && action != "advisor_status" && action != "advisor_enable" && action != "advisor_disable"
    && action != "advisor_supplement" && action != "advisor_supplement_plan"
    && action != "advisor_identity_review"
    && !action.starts_with("advisor_supplement:") && !action.starts_with("advisor_identity_review:") {
    return Err("仅本机时钟可以触发取数".into());
  }
  mgr.business_report(&app, &action).await
}

/// H51Z2 面板接管核验只读源:加载持久六店巡检快照返回 takeovers,不 tick 不保存。
#[tauri::command]
async fn prism_ops_takeover_view(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_ops_takeover_view").await?;
  mgr.ops_takeover_view().await
}

#[tauri::command]
async fn prism_ops_authority(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  query: serde_json::Value,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_ops_authority").await?;
  mgr.ops_authority(&query).await
}

#[tauri::command]
async fn prism_ops_report(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  action: String,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_ops_report").await?;
  if !matches!(action.as_str(), "status" | "enable" | "enable_split" | "disable") {
    return Err("仅本机时钟可以触发六店巡检".into());
  }
  mgr.ops_report(&app, &action).await
}

/// H49 隔离验收编排: 单一工单走 A接管核权→B预演契约→预览边界→回执核销。
/// 隔离约束: 虚构单号 h49-iso- 前缀;独立数据根 prism-h49-isolated/;
/// A 段对虚构快照跑 authority_query(虚构非实物);runner 缺席=boundary 阻断。
#[tauri::command]
async fn prism_h49_work_order_preview(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  order_id: String,
  store_id: String,
  platform: Option<String>,
  capability: String,
  kind: String,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("prism_h49_work_order_preview").await?;
  let app_data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  h49_isolated_preview_core(
    &app_data_dir,
    &order_id,
    &store_id,
    platform.as_deref(),
    &capability,
    &kind,
  )
}

/// H49 隔离验收编排核心(无 AppHandle——临时目录直调同一后端逻辑,集成测试用)。
/// runner stdout 业务终态判定(0948M 独立复验): rc=0+非空不足为凭——
/// 末个 JSON 行的 status/ok/checks 须为正向终态才算 verified;
/// 负向或未决(failed/pending/timeout/held)→failed;
/// 非 JSON 或无终态字段→unverified(不失败但也不放行)。
fn h49_runner_terminal_status(stdout: &str) -> (&'static str, Option<Value>) {
  let mut parsed: Option<Value> = None;
  for line in stdout.trim().lines().rev() {
    let t = line.trim();
    if t.is_empty() {
      continue;
    }
    if let Ok(v) = serde_json::from_str::<Value>(t) {
      parsed = Some(v);
      break;
    }
  }
  let Some(v) = parsed else {
    return ("unverified", None);
  };
  // 1027M: 全信号核验——status/ok/checks 任一负向即 failed;矛盾输入不得误核销。
  let mut positive = false;
  if let Some(s) = v
    .get("status")
    .or_else(|| v.get("state"))
    .and_then(|x| x.as_str())
  {
    match s {
      "ok" | "verified" | "pass" | "passed" | "prepared" | "done" | "healthy" | "ready" => {
        positive = true;
      }
      "failed" | "error" | "pending" | "timeout" | "held" | "blocked" | "unknown" => {
        return ("failed", Some(v));
      }
      _ => {}
    }
  }
  if let Some(b) = v.get("ok").and_then(|x| x.as_bool()) {
    if !b {
      return ("failed", Some(v));
    }
    positive = true;
  }
  if let Some(checks) = v.get("checks").and_then(|c| c.as_object()) {
    if !checks.is_empty() {
      let mut any_bad = false;
      let mut all_ok = true;
      for x in checks.values() {
        let good = matches!(x.as_str(), Some("ok") | Some("pass") | Some("verified"))
          || x.as_bool() == Some(true);
        let bad = matches!(x.as_str(), Some("failed") | Some("error"))
          || x.as_bool() == Some(false);
        if bad {
          any_bad = true;
        }
        if !good {
          all_ok = false;
        }
      }
      if any_bad {
        return ("failed", Some(v));
      }
      if all_ok {
        positive = true;
      }
    }
  }
  (if positive { "verified" } else { "unverified" }, Some(v))
}

/// A 虚构快照核权→B 预演契约→预览边界→核销;runner 缺席=boundary 不伪造。
pub(crate) fn h49_isolated_preview_core(
  app_data_dir: &std::path::Path,
  order_id: &str,
  store_id: &str,
  platform: Option<&str>,
  capability: &str,
  kind: &str,
) -> Result<serde_json::Value, String> {
  // 虚构门禁: 非隔离单号一律拒绝——杜绝误触在用工单
  if !order_id.starts_with("h49-iso-") {
    return Err("隔离预览仅接受 h49-iso- 前缀的虚构单号".into());
  }
  // 预填调用计划(声明性质——非全链路实测,真实调用以本命令执行为准)
  let invoke_plan: Vec<String> = vec![
    "sched::authority_query".into(),
    "preview_review_reply_pipeline".into(),
    "outbox_availability_probe".into(),
  ];
  let mut stages = serde_json::Map::new();
  let blocked = |stages: &mut serde_json::Map<String, Value>, stage: &str, reason: &str| -> Value {
    stages.insert(stage.into(), json!({"status": "blocked", "reason": reason}));
    json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    })
  };

  // ── 独立隔离数据根(与在用 app 文件隔离) ──
  let iso_dir = app_data_dir.join("prism-h49-isolated");
  let seal_path = iso_dir.join("sealed.jsonl");
  let sealed_keys: std::collections::HashSet<String> = std::fs::read_to_string(&seal_path)
    .ok()
    .map(|raw| raw.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok())
      .filter_map(|v| v.get("key").and_then(|k| k.as_str()).map(String::from))
      .collect())
    .unwrap_or_default();

  // ── 段 1: A 接管核权——独立虚构快照 + authority_query 精确核权 ──
  // 快照由工单参数构造(虚构非实物),不读在用 app_data_dir;query 声明身份
  // 与快照比对——stale/missing/expired/conflict 全部显式拒绝。
  use crate::session_manager::ops_schedule as sched;
  let now_ms = {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
  };
  let platform_str = platform.unwrap_or_default().to_string();
  const ISO_EXECUTOR: &str = "h49-iso-executor";
  const ISO_LOGIN_GROUP: &str = "h49-iso-login";
  const ISO_GENERATION: u64 = 1;
  let snapshot = vec![sched::TakeoverRecord {
    key: sched::takeover_key(&store_id, &platform_str, &capability),
    store_id: store_id.to_string(),
    platform: platform_str.clone(),
    capability: capability.to_string(),
    login_group: ISO_LOGIN_GROUP.into(),
    executor: ISO_EXECUTOR.into(),
    primary_executor: ISO_EXECUTOR.into(),
    standby_executor: String::new(),
    generation: ISO_GENERATION,
    lease_until_ms: now_ms.saturating_add(3_600_000),
    status: "active".into(),
    checkpoint_window_ms: 0,
    in_flight_task: String::new(),
    submission_unknown: false,
    health_probe_streak: 0,
    readonly_verified: true,
    primary_probe_streak: 0,
    primary_readonly_verified: false,
    last_standby_report_ms: 0,
    last_primary_report_ms: 0,
    updated_at_ms: now_ms,
    handover_started_ms: 0,
    standby_stop_requested_ms: 0,
    standby_stopped_confirmed_ms: 0,
    primary_resource_held_ms: 0,
  }];
  let decision = sched::authority_query(&snapshot, &sched::AuthorityQuery {
    store_id,
    platform: &platform_str,
    capability,
    login_group: ISO_LOGIN_GROUP,
    executor: ISO_EXECUTOR,
    generation: ISO_GENERATION,
    at_ms: now_ms,
  });
  let granted = matches!(decision, sched::AuthorityDecision::Granted);
  if !granted {
    let reason = match decision {
      sched::AuthorityDecision::Denied(r) => r,
      sched::AuthorityDecision::Granted => unreachable!(),
    };
    stages.insert("takeover".into(), json!({
      "status": "blocked", "reason": reason, "contract": "authority_query",
      "snapshot": "fictional",
    }));
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  }
  stages.insert("takeover".into(), json!({
    "status": "verified",
    "generation": ISO_GENERATION,
    "executor": ISO_EXECUTOR,
    "contract": "authority_query",
    "snapshot": "fictional",
  }));

  // 核销判重(前置): orderId|gen 键在台账中=已跑过,杜绝重复预览
  let seal_key = format!("{order_id}|gen:{ISO_GENERATION}");
  if sealed_keys.contains(&seal_key) {
    stages.insert("receipt".into(), json!({"status": "already_sealed", "key": seal_key}));
    return Ok(json!({
      "status": "already_sealed",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  }

  // ── 段 2: B 预演契约——fictional_review_reply_preview_fixture 全套材料 ──
  // 用 B 分支自带合规虚构 fixture(grant/tools/resources/actions 全对齐),
  // 真实跑 preview_review_reply_pipeline;disposition 原样透传,Prepared/
  // PreflightPassed 才记 verified。虚构输入不代实物——仅证契约可达。
  use crate::review_reply_policy as rrp;
  let business_day = rrp::beijing_business_day(now_ms);
  let Some(cutoff) = rrp::daily_review_cutoff_unix_ms(&business_day) else {
    return Ok(blocked(&mut stages, "approval", "business_day_unparseable"));
  };
  let fixture = rrp::fictional_review_reply_preview_fixture(cutoff + 60_000);
  let job = rrp::ReviewReplyBatchJob {
    batch: &fixture.batch,
    expected_business_day: &fixture.batch.business_day,
    context: &fixture.context,
    reviews: &fixture.reviews,
    templates: &fixture.templates,
    template_load_error: fixture.template_load_error.as_deref(),
    executor: &fixture.executor,
    trusted_clock: Some(fixture.trusted_clock.clone()),
    now_ms: fixture.now_ms,
    device_id: &fixture.device_id,
  };
  let preview_result = rrp::preview_review_reply_pipeline(
    &fixture.grants,
    &fixture.actions,
    &fixture.events,
    &fixture.drafts,
    &fixture.legacy_entries,
    &job,
  );
  let dispositions: Vec<Value> = preview_result
    .items
    .iter()
    .map(|i| json!({
      "disposition": i.disposition,
      "code": i.code,
      "reason": i.reason,
      "grantId": i.grant_id,
      "mustRecheck": i.must_recheck,
      "resendBlocked": i.resend_blocked,
      "source": i.source,
    }))
    .collect();
  let any_prepared = preview_result.items.iter().any(|i| {
    matches!(
      i.disposition,
      rrp::ReviewPreviewDisposition::Prepared | rrp::ReviewPreviewDisposition::PreflightPassed
    )
  });
  if preview_result.items.is_empty() {
    return Ok(blocked(&mut stages, "approval", "pipeline_empty_result"));
  }
  if !any_prepared {
    stages.insert("approval".into(), json!({
      "status": "blocked",
      "reason": "pipeline_no_prepared_disposition",
      "items": dispositions,
      "contract": "preview_review_reply_pipeline",
    }));
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  }
  stages.insert("approval".into(), json!({
    "status": "verified",
    "contract": "preview_review_reply_pipeline",
    "batchId": preview_result.batch_id,
    "items": dispositions,
  }));

  // ── 段 2b: 唯一回复发送器前判定——review_reply_send_gate 真实决策 ──
  // Forbidden/NeedsCheck 即阻断(不得入队);AllowedPreview 续走 outbox。
  // 发送器未接(sender=not_wired)——决策只做前判定,绝不起第二个发送端。
  let gate_decisions = rrp::review_reply_send_gate(
    &fixture.grants,
    &fixture.actions,
    &fixture.events,
    &fixture.drafts,
    &fixture.legacy_entries,
    &job,
  );
  let gate_json: Vec<Value> = gate_decisions
    .iter()
    .map(|d| json!({
      "dedupeKey": d.dedupe_key,
      "reviewId": d.review_id,
      "gate": format!("{:?}", d.gate),
      "code": d.code,
      "reason": d.reason,
      "displayOrigin": format!("{:?}", d.display_origin),
      "batchDisplay": d.batch_display,
      "resendBlocked": d.resend_blocked,
      "mustRecheck": d.must_recheck,
    }))
    .collect();
  let gate_blocked = gate_decisions.iter().any(|d| {
    matches!(d.gate, rrp::ReviewSendGate::Forbidden | rrp::ReviewSendGate::NeedsCheck)
  });
  stages.insert("sendGate".into(), json!({
    "status": if gate_blocked { "blocked" } else { "decided" },
    "decisions": gate_json,
    "sender": "not_wired",
    "note": "前判定只读决策;实际发送器未接入——不外发、不多起发送器",
  }));
  if gate_blocked {
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
      "blockedAt": "sendGate",
    }));
  }

  // ── 段 3: runner 注入预览——iso_dir/runner.json 定义;缺席=boundary ──
  // 单项核权: 每 op 独立 authority_query;混合驳回不整批放行——
  // 仅全部 granted+verified 才进 outbox;任一 denied/failed 即 blocked 留明细。
  #[derive(serde::Deserialize)]
  struct RunnerOpSpec {
    name: String,
    argv: Vec<String>,
    capability: String,
    executor: String,
    generation: u64,
    #[serde(default)]
    login_group: String,
  }
  #[derive(serde::Deserialize)]
  struct OutboxSpec {
    cli_argv: Vec<String>,
    config: String,
  }
  #[derive(serde::Deserialize)]
  struct RunnerConfig {
    ops: Vec<RunnerOpSpec>,
    outbox: Option<OutboxSpec>,
  }
  let runner_cfg_path = iso_dir.join("runner.json");
  let runner_cfg: Option<RunnerConfig> = std::fs::read_to_string(&runner_cfg_path)
    .ok()
    .and_then(|raw| serde_json::from_str(&raw).ok());
  let Some(cfg) = runner_cfg else {
    stages.insert("preview".into(), json!({
      "status": "boundary",
      "reason": "no_runner_wired",
      "expectedOp": if kind == "collect" { "collect" } else { "review_check" },
      "hint": "place runner.json under prism-h49-isolated/ to wire the isolated adapter",
    }));
    stages.insert("outbox".into(), json!({"status": "not_reached"}));
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  };

  // 逐 op 单项核权+执行
  let mut op_results: Vec<Value> = Vec::new();
  let mut all_verified = true;
  for op in &cfg.ops {
    // 虚构快照记录(按 op capability 建)——核权输入仍虚构不代实物
    let snap = vec![sched::TakeoverRecord {
      key: sched::takeover_key(&store_id, &platform_str, &op.capability),
      store_id: store_id.to_string(),
      platform: platform_str.clone(),
      capability: op.capability.clone(),
      login_group: ISO_LOGIN_GROUP.into(),
      executor: ISO_EXECUTOR.into(),
      primary_executor: ISO_EXECUTOR.into(),
      standby_executor: String::new(),
      generation: ISO_GENERATION,
      lease_until_ms: now_ms.saturating_add(3_600_000),
      status: "active".into(),
      checkpoint_window_ms: 0,
      in_flight_task: String::new(),
      submission_unknown: false,
      health_probe_streak: 0,
      readonly_verified: true,
      primary_probe_streak: 0,
      primary_readonly_verified: false,
      last_standby_report_ms: 0,
      last_primary_report_ms: 0,
      updated_at_ms: now_ms,
      handover_started_ms: 0,
      standby_stop_requested_ms: 0,
      standby_stopped_confirmed_ms: 0,
      primary_resource_held_ms: 0,
    }];
    let login_group = if op.login_group.is_empty() { ISO_LOGIN_GROUP } else { op.login_group.as_str() };
    let decision = sched::authority_query(&snap, &sched::AuthorityQuery {
      store_id,
      platform: &platform_str,
      capability: &op.capability,
      login_group,
      executor: &op.executor,
      generation: op.generation,
      at_ms: now_ms,
    });
    let granted = matches!(decision, sched::AuthorityDecision::Granted);
    if !granted {
      let reason = match decision {
        sched::AuthorityDecision::Denied(r) => r,
        sched::AuthorityDecision::Granted => unreachable!(),
      };
      all_verified = false;
      op_results.push(json!({
        "op": op.name, "authority": "denied", "reason": reason,
        "status": "blocked",
      }));
      continue; // 单项驳回——不执行,不拖累其他项判定,但整批不得放行
    }
    // 核权通过→真实执行 runner argv(隔离只读)
    if op.argv.is_empty() {
      all_verified = false;
      op_results.push(json!({"op": op.name, "authority": "granted", "status": "unreachable", "reason": "empty_argv"}));
      continue;
    }
    let output = std::process::Command::new(&op.argv[0])
      .args(&op.argv[1..])
      .current_dir(&iso_dir)
      .output();
    match output {
      Ok(out) => {
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        // 0948M 独立复验修正: rc=0+非空不足为凭——必须核业务终态。
        // status/ok/checks 正向→verified;负向/未决→failed;非JSON或无终态字段→unverified。
        if out.status.success() {
          let (term, evidence) = h49_runner_terminal_status(&stdout);
          if term == "verified" {
            op_results.push(json!({
              "op": op.name, "authority": "granted", "status": "verified",
              "rc": out.status.code().unwrap_or(-1),
              "evidenceBytes": stdout.len(),
              "terminal": evidence,
            }));
          } else {
            all_verified = false;
            op_results.push(json!({
              "op": op.name, "authority": "granted", "status": term,
              "rc": out.status.code().unwrap_or(-1),
              "terminal": evidence,
              "stdoutTail": &stdout.chars().take(160).collect::<String>(),
            }));
          }
        } else {
          all_verified = false;
          op_results.push(json!({
            "op": op.name, "authority": "granted", "status": "failed",
            "rc": out.status.code().unwrap_or(-1),
            "stderrHead": &stderr.chars().take(160).collect::<String>(),
          }));
        }
      }
      Err(e) => {
        all_verified = false;
        op_results.push(json!({
          "op": op.name, "authority": "granted", "status": "unreachable",
          "reason": e.to_string().chars().take(160).collect::<String>(),
        }));
      }
    }
  }
  let preview_ok = all_verified && !op_results.is_empty();
  stages.insert("preview".into(), json!({
    "status": if preview_ok { "verified" } else { "blocked" },
    "ops": op_results,
    "runner": "iso_dir/runner.json",
  }));
  if !preview_ok {
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  }

  // ── 段 4: outbox——真实入队(outbox spec 在 runner.json);未接入保持阻断 ──
  let Some(outbox) = &cfg.outbox else {
    stages.insert("outbox".into(), json!({
      "status": "not_wired",
      "reason": "runner.json 未配 outbox——队列未接入保持阻断",
    }));
    return Ok(json!({
      "status": "blocked",
      "orderId": order_id,
      "invokePlan": invoke_plan,
      "stages": Value::Object(stages.clone()),
    }));
  };
  // 虚构执行事件落盘→CLI enqueue 真实入队
  let event_path = iso_dir.join(format!("event-{order_id}.json"));
  let event = json!({
    "eventId": format!("E-{order_id}"),
    "task": {"decisionId": format!("D-{order_id}"), "taskId": format!("T-{order_id}"), "version": 1},
    "kind": "result",
    "occurredAt": now_ms,
    "actor": {
      "seat": "09",
      "identity": {"verified": true, "verifier": "test-fixture", "subjectId": format!("sub-{order_id}"), "verifiedAt": now_ms},
      "grants": {"projectIds": ["h49"], "storeIds": [store_id], "channels": [platform_str]},
    },
    "scope": {"projectIds": ["h49"], "storeIds": [store_id], "channels": [platform_str]},
    "payload": {
      "summary": format!("虚构工单 {order_id} 隔离预览执行结果"),
      "workOrder": order_id, "fictional": true,
      "takeoverGeneration": ISO_GENERATION,
      "taskId": format!("T-{order_id}"),
      "previewOps": op_results.len(),
    },
    "sourceRefs": [{"type": "h49-isolated-preview", "id": order_id, "version": "v1"}],
  });
  if let Err(e) = std::fs::write(&event_path, serde_json::to_string_pretty(&event).unwrap_or_default()) {
    stages.insert("outbox".into(), json!({"status": "failed", "reason": format!("event_write: {e}")}));
    return Ok(json!({"status": "blocked", "orderId": order_id, "invokePlan": invoke_plan, "stages": Value::Object(stages.clone())}));
  }
  let cli_out = std::process::Command::new(&outbox.cli_argv[0])
    .args(&outbox.cli_argv[1..])
    .arg("enqueue")
    .arg("--config").arg(&outbox.config)
    .arg("--input").arg(&event_path)
    .current_dir(&iso_dir)
    .output();
  match cli_out {
    Ok(out) => {
      let stdout = String::from_utf8_lossy(&out.stdout);
      let last = stdout.trim().lines().last().unwrap_or("");
      let parsed: Option<Value> = serde_json::from_str(last).ok();
      let enq_status = parsed
        .as_ref()
        .and_then(|v| v.get("result")).and_then(|r| r.get("status"))
        .and_then(|s| s.as_str())
        .unwrap_or("");
      let business_key = parsed
        .as_ref()
        .and_then(|v| v.get("result")).and_then(|r| r.get("businessKey"))
        .and_then(|s| s.as_str())
        .unwrap_or("");
      // 0948M: 队列业务键必须与本工单一致——错键等于入了他队,不得核销。
      // 1027M: 外层信封 ok=false 与内层 queued 矛盾——待核不核销(不得重复执行)。
      let outer_ok = parsed
        .as_ref()
        .and_then(|v| v.get("ok")).and_then(|x| x.as_bool());
      let expected_key = format!("execution-event|E-{order_id}");
      if out.status.success()
        && outer_ok == Some(true)
        && matches!(enq_status, "queued" | "duplicate")
        && business_key == expected_key.as_str()
      {
        stages.insert("outbox".into(), json!({
          "status": "queued_for_replay",
          "businessKey": business_key,
          "cli": "enqueue",
          "duplicateOk": enq_status == "duplicate",
        }));
      } else {
        let reason = if !out.status.success() {
          format!("cli_rc_{}", out.status.code().unwrap_or(-1))
        } else if outer_ok != Some(true) {
          format!("envelope_ok_false:{}", outer_ok.map(|b| b.to_string()).unwrap_or_else(|| "missing".into()))
        } else if !matches!(enq_status, "queued" | "duplicate") {
          format!("enqueue_status:{enq_status}")
        } else {
          format!("business_key_mismatch:{business_key}")
        };
        stages.insert("outbox".into(), json!({
          "status": "failed",
          "reason": reason,
          "rc": out.status.code().unwrap_or(-1),
          "stdoutTail": &stdout.chars().take(200).collect::<String>(),
        }));
        return Ok(json!({"status": "blocked", "orderId": order_id, "invokePlan": invoke_plan, "stages": Value::Object(stages.clone())}));
      }
    }
    Err(e) => {
      stages.insert("outbox".into(), json!({"status": "unreachable", "reason": e.to_string().chars().take(160).collect::<String>()}));
      return Ok(json!({"status": "blocked", "orderId": order_id, "invokePlan": invoke_plan, "stages": Value::Object(stages.clone())}));
    }
  }

  // ── 段 5: 核销——preview verified+outbox queued 才写(持久化确认之后) ──
  let _ = std::fs::create_dir_all(&iso_dir);
  let seal_line = json!({"key": seal_key, "orderId": order_id, "at": now_ms});
  use std::io::Write as _;
  let sealed = std::fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(&seal_path)
    .and_then(|mut f| f.write_all(format!("{seal_line}\n").as_bytes()))
    .is_ok();
  stages.insert("receipt".into(), json!({
    "status": if sealed { "sealed" } else { "seal_write_failed" },
    "key": seal_key,
    "store": "prism-h49-isolated/sealed.jsonl",
  }));
  return Ok(json!({
    "status": if sealed { "queued_for_replay" } else { "blocked" },
    "orderId": order_id,
    "invokePlan": invoke_plan,
    "stages": Value::Object(stages.clone()),
  }));
}

#[tauri::command]
async fn send_direct_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  content: String,
  knowledge_context: Option<String>,
  attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("send_direct_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发送单聊消息".to_string());
  }
  mgr
    .send_direct_message(&app, &provider_id, &uuid, &content, attachments, knowledge_context)
    .await
}

#[tauri::command]
async fn resolve_direct_approval(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  msg_id: String,
  decision: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("resolve_direct_approval").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以处理单聊授权".to_string());
  }
  mgr
    .resolve_direct_approval(&app, &provider_id, &uuid, &msg_id, &decision, None)
    .await
}

#[tauri::command]
async fn clear_direct_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  muse_side: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("clear_direct_chat").await?;
  if muse_side == Some(true) {
    mgr.require_team_command("set_account_lightweight_chat").await?;
    if provider_id != "muse" {
      return Err("独立旁聊只支持 Muse".into());
    }
  }
  if webview.label() != "manager" {
    return Err("仅账号管理页可以开启新对话".to_string());
  }
  mgr.clear_direct_chat(&app, &provider_id, &uuid, muse_side.unwrap_or(false)).await
}

#[tauri::command]
async fn cancel_direct_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  msg_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("cancel_direct_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以停止单聊回复".to_string());
  }
  mgr
    .cancel_direct_message(&app, &provider_id, &uuid, &msg_id)
    .await
}

#[tauri::command]
async fn retry_direct_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  msg_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("retry_direct_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以重试单聊回复".to_string());
  }
  mgr
    .retry_direct_message(&app, &provider_id, &uuid, &msg_id)
    .await
}

#[tauri::command]
async fn import_dot_original_image(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  msg_id: String,
  file_name: String,
  mime_type: String,
  data_base64: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("import_dot_original_image").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以手动补入 Dot 原图".to_string());
  }
  mgr
    .import_dot_original_image(&app, &provider_id, &uuid, &msg_id, &file_name, &mime_type, &data_base64)
    .await
}

#[tauri::command]
async fn export_chat_markdown(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  filename: String,
  content: String,
) -> Result<session_manager::ExportChatMarkdownResponse, String> {
  mgr.require_team_command("export_chat_markdown").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导出对话记录".to_string());
  }
  mgr.export_chat_markdown(&app, &filename, &content).await
}

#[tauri::command]
async fn set_protocol_capture_enabled(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_protocol_capture_enabled").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换协议抓包诊断".to_string());
  }
  mgr.set_protocol_capture_enabled(&app, enabled).await
}

#[tauri::command]
async fn export_protocol_capture(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<session_manager::ExportProtocolCaptureResponse, String> {
  mgr.require_team_command("export_protocol_capture").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导出协议抓包日志".to_string());
  }
  mgr.export_protocol_capture(&app).await
}

#[tauri::command]
async fn remove_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("remove_account").await?;
  mgr.remove_account(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn reorder_accounts(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  ordered_uuids: Vec<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reorder_accounts").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以调整账号顺序".to_string());
  }
  mgr.reorder_accounts(&provider_id, ordered_uuids).await
}

#[tauri::command]
async fn reorder_providers(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  ordered_provider_ids: Vec<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reorder_providers").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以调整服务顺序".to_string());
  }
  mgr.reorder_providers(ordered_provider_ids).await
}

#[tauri::command]
async fn reorder_group_chats(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  ordered_group_ids: Vec<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reorder_group_chats").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以调整群聊顺序".to_string());
  }
  mgr.reorder_group_chats(ordered_group_ids).await
}

#[tauri::command]
async fn reveal_downloaded_file(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  download_id: u64,
) -> Result<(), String> {
  mgr.require_team_command("reveal_downloaded_file").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以打开下载文件夹".to_string());
  }
  mgr.reveal_downloaded_file(download_id).await
}

#[tauri::command]
async fn pick_download_directory(
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  webview: tauri::Webview,
  current_directory: Option<std::path::PathBuf>,
) -> Result<Option<String>, String> {
  mgr.require_team_command("pick_download_directory").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以选择下载目录".to_string());
  }
  #[cfg(desktop)]
  {
    use tauri_plugin_dialog::DialogExt;

    let mut dialog = app.dialog().file().set_parent(&webview.window());
    if let Some(directory) = current_directory
      .filter(|path| path.is_absolute() && path.is_dir())
      .or_else(|| app.path().download_dir().ok())
    {
      dialog = dialog.set_directory(directory);
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |path| {
      let _ = sender.send(path);
    });
    receiver
      .await
      .map_err(|_| "无法打开目录选择器".to_string())?
      .map(|path| {
        path.into_path()
          .map_err(|err| err.to_string())?
          .into_os_string()
          .into_string()
          .map_err(|_| "下载目录路径包含不支持的字符".to_string())
      })
      .transpose()
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, current_directory);
    Err("当前平台不支持选择下载目录".to_string())
  }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PickedLocalAttachment {
  name: String,
  mime_type: String,
  size: u64,
  is_binary: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  text_content: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  data_base64: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  preview_data_url: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  local_path: Option<String>,
  /// R3-09: set when the picker skipped this file (sensitive path,
  /// hard link, >200MB, unreadable...) so the UI can tell the user
  /// instead of silently dropping their selection.
  #[serde(skip_serializing_if = "Option::is_none")]
  skipped_reason: Option<String>,
}

#[cfg(desktop)]
fn infer_picked_mime(path: &std::path::Path) -> &'static str {
  let ext = path
    .extension()
    .and_then(|s| s.to_str())
    .map(|s| s.to_ascii_lowercase())
    .unwrap_or_default();
  match ext.as_str() {
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "webp" => "image/webp",
    "gif" => "image/gif",
    "bmp" => "image/bmp",
    "svg" => "image/svg+xml",
    "avif" => "image/avif",
    "heic" => "image/heic",
    "heif" => "image/heif",
    "ico" => "image/x-icon",
    "mp4" | "m4v" => "video/mp4",
    "webm" => "video/webm",
    "mov" => "video/quicktime",
    "mkv" => "video/x-matroska",
    "avi" => "video/x-msvideo",
    "mp3" => "audio/mpeg",
    "wav" => "audio/wav",
    "ogg" | "opus" => "audio/ogg",
    "m4a" => "audio/mp4",
    "flac" => "audio/flac",
    "aac" => "audio/aac",
    "pdf" => "application/pdf",
    "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "doc" => "application/msword",
    "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "xls" => "application/vnd.ms-excel",
    "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "ppt" => "application/vnd.ms-powerpoint",
    "zip" => "application/zip",
    "7z" => "application/x-7z-compressed",
    "tar" => "application/x-tar",
    "gz" | "tgz" => "application/gzip",
    "json" => "application/json",
    "md" | "markdown" => "text/markdown",
    "csv" => "text/csv",
    "xml" => "application/xml",
    "html" | "htm" => "text/html",
    "txt" | "log" | "py" | "rs" | "ts" | "tsx" | "js" | "jsx" | "css" | "sql" | "sh"
    | "yaml" | "yml" | "toml" | "ini" => "text/plain",
    _ => "application/octet-stream",
  }
}

#[tauri::command]
async fn pick_local_attachment_files(
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  webview: tauri::Webview,
  max_count: Option<usize>,
) -> Result<Vec<PickedLocalAttachment>, String> {
  mgr.require_team_command("pick_local_attachment_files").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以选择附件".to_string());
  }
  #[cfg(desktop)]
  {
    use base64::Engine as _;
    use tauri_plugin_dialog::DialogExt;

    let cap = max_count.unwrap_or(6).clamp(1, 6);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app
      .dialog()
      .file()
      .set_parent(&webview.window())
      .pick_files(move |paths| {
        let _ = sender.send(paths);
      });
    let picked = receiver
      .await
      .map_err(|_| "无法打开文件选择器".to_string())?;
    let Some(file_paths) = picked else {
      return Ok(Vec::new());
    };
    const INLINE_UPLOAD_LIMIT: u64 = 50 * 1024 * 1024;
    let mut out = Vec::new();
    let mut picked_paths: Vec<std::path::PathBuf> = Vec::new();
    // R3-09: skipped picks come back with a reason instead of
    // vanishing silently.
    fn skipped(name: String, size: u64, reason: &str) -> PickedLocalAttachment {
      PickedLocalAttachment {
        name,
        mime_type: "application/octet-stream".to_string(),
        size,
        is_binary: true,
        text_content: None,
        data_base64: None,
        preview_data_url: None,
        local_path: None,
        skipped_reason: Some(reason.to_string()),
      }
    }
    let picked_name = |path: &std::path::Path| {
      path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file.bin".to_string())
    };
    let over_cap = file_paths.len().saturating_sub(cap);
    for fp in file_paths.into_iter().take(cap) {
      let Ok(path) = fp.into_path() else {
        out.push(skipped("未知文件".to_string(), 0, "无法解析所选文件路径"));
        continue;
      };
      let name = picked_name(&path);
      let Ok(meta) = std::fs::metadata(&path) else {
        out.push(skipped(name, 0, "文件不存在或不可访问"));
        continue;
      };
      if !meta.is_file() {
        out.push(skipped(name, meta.len(), "不是普通文件"));
        continue;
      }
      if meta.len() > 200 * 1024 * 1024 {
        out.push(skipped(name, meta.len(), "超过 200MB 上限"));
        continue;
      }
      // R2-02: even an explicit pick must not read/sign sensitive or
      // hard-linked credential files into a chat attachment.
      let canonical = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
      if let Some(reason) = crate::desktop_tools::detect_sensitive_file_path(&canonical) {
        out.push(skipped(
          name,
          meta.len(),
          &format!("敏感路径（{reason}），安全策略拒绝作为附件"),
        ));
        continue;
      }
      if crate::desktop_tools::file_has_multiple_hardlinks(&canonical) {
        out.push(skipped(name, meta.len(), "多硬链接文件，安全策略拒绝作为附件"));
        continue;
      }
      picked_paths.push(canonical);
      let size = meta.len();
      let abs_str = path.to_string_lossy().to_string();
      let mime = infer_picked_mime(&path).to_string();
      let is_img = mime.starts_with("image/");
      let is_media = is_img || mime.starts_with("video/") || mime.starts_with("audio/");

      if size > INLINE_UPLOAD_LIMIT {
        out.push(PickedLocalAttachment {
          name,
          mime_type: mime,
          size,
          is_binary: true,
          text_content: None,
          data_base64: None,
          preview_data_url: None,
          local_path: Some(abs_str),
          skipped_reason: None,
        });
        continue;
      }

      let Ok(bytes) = std::fs::read(&path) else {
        out.push(skipped(name, size, "读取文件失败"));
        continue;
      };
      if !is_media && bytes.len() <= 60 * 1024 && !bytes.contains(&0) {
        if let Ok(text) = std::str::from_utf8(&bytes) {
          out.push(PickedLocalAttachment {
            name,
            mime_type: mime,
            size,
            is_binary: false,
            text_content: Some(text.to_string()),
            data_base64: None,
            preview_data_url: None,
            local_path: Some(abs_str),
            skipped_reason: None,
          });
          continue;
        }
      }
      let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
      let preview_data_url = if is_img && bytes.len() <= 12 * 1024 * 1024 {
        Some(format!("data:{mime};base64,{b64}"))
      } else {
        None
      };
      out.push(PickedLocalAttachment {
        name,
        mime_type: mime,
        size,
        is_binary: true,
        text_content: None,
        data_base64: Some(b64),
        preview_data_url,
        local_path: Some(abs_str),
        skipped_reason: None,
      });
    }
    if over_cap > 0 {
      out.push(skipped(
        format!("其余 {over_cap} 个文件"),
        0,
        "超过单次可选数量上限",
      ));
    }
    // Bind these explicit picks to the current actor; only they may
    // be signed as local-path markers at send time (R2-02).
    mgr.register_picked_attachment_paths(&picked_paths).await;
    Ok(out)
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, max_count);
    Err("移动端请使用系统文件选择器".to_string())
  }
}

#[tauri::command]
async fn switch_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("switch_account").await?;
  mgr.switch_account(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn set_modal_active(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  active: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_modal_active").await?;
  mgr.set_modal_active(&app, active).await
}

#[tauri::command]
async fn set_ui_zoom(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  zoom_percent: u16,
  persist: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_ui_zoom").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以修改缩放比例".to_string());
  }
  mgr
    .set_ui_zoom(&app, zoom_percent, persist.unwrap_or(true))
    .await
}

#[tauri::command]
async fn set_desktop_drawer_open(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  open: bool,
) -> Result<(), String> {
  mgr.require_team_command("set_desktop_drawer_open").await?;
  mgr.set_desktop_drawer_open(&app, open).await
}

#[tauri::command]
async fn set_desktop_left_pane_width(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  width: f64,
  top_offset: Option<f64>,
  right_inset: Option<f64>,
  bottom_inset: Option<f64>,
  viewport_width: Option<f64>,
  viewport_height: Option<f64>,
) -> Result<(), String> {
  mgr.require_team_command("set_desktop_left_pane_width").await?;
  mgr
    .set_desktop_left_pane_width(
      &app,
      width,
      top_offset,
      right_inset,
      bottom_inset,
      viewport_width,
      viewport_height,
    )
    .await
}

#[tauri::command]
async fn set_app_theme(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  mode: String,
  effective_dark: bool,
) -> Result<(), String> {
  mgr.require_team_command("set_app_theme").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换应用主题".to_string());
  }
  mgr.set_app_theme(&app, &mode, effective_dark).await
}

// Keep the native menu items, roles, and keyboard shortcuts. AppKit localizes
// its dialogs, but Tauri supplies its own menu titles in English.
#[cfg(target_os = "macos")]
fn localize_mac_menu(app: &AppHandle, english: bool) -> tauri::Result<()> {
  use tauri::menu::MenuItemKind;
  fn title(text: &str, english: bool) -> Option<&'static str> {
    let name = text.replace('&', "");
    let labels = [
      ("File", "文件"), ("Edit", "编辑"), ("View", "显示"), ("Window", "窗口"),
      ("Help", "帮助"), ("Close Window", "关闭窗口"), ("Minimize", "最小化"),
      ("Zoom", "缩放"), ("Toggle Full Screen", "切换全屏幕"), ("Undo", "撤销"),
      ("Redo", "重做"), ("Cut", "剪切"), ("Copy", "拷贝"), ("Paste", "粘贴"),
      ("Select All", "全选"), ("Services", "服务"), ("Hide Others", "隐藏其他应用"),
      ("Show All", "全部显示"), ("About 折光", "关于折光"), ("Hide 折光", "隐藏折光"),
      ("Quit 折光", "退出折光"),
    ];
    labels.into_iter().find_map(|(en, zh)| {
      if english { (name == zh).then_some(en) } else { (name == en).then_some(zh) }
    })
  }
  if let Some(menu) = app.menu() {
    for item in menu.items()? {
      if let MenuItemKind::Submenu(sub) = item {
        if let Some(label) = title(&sub.text()?, english) {
          sub.set_text(label)?;
        }
        for entry in sub.items()? {
          if let MenuItemKind::Predefined(cmd) = entry {
            if let Some(label) = title(&cmd.text()?, english) {
              cmd.set_text(label)?;
            }
          }
        }
      }
    }
  }
  Ok(())
}

#[tauri::command]
async fn set_app_language(
  app: AppHandle,
  webview: tauri::Webview,
  language: String,
) -> Result<(), String> {
  if webview.label() != "manager" {
    return Err("Only the account manager can change the app language".to_string());
  }
  let english = match language.as_str() {
    "en" => true,
    "zh-CN" => false,
    _ => return Err("Unsupported app language".to_string()),
  };
  app.state::<Arc<SessionManager>>().set_ui_language(english);
  #[cfg(target_os = "macos")]
  localize_mac_menu(&app, english).map_err(|_| "无法更新菜单语言".to_string())?;

  #[cfg(desktop)]
  {
    let (toggle, quit, tooltip) = if english {
      ("Show / Hide Window", "Quit 折光", "折光 · AI Account Manager")
    } else {
      ("显示 / 隐藏窗口", "退出折光", "折光 · AI 助手账号切换器")
    };
    let items = app.state::<TrayItems>();
    items.toggle.set_text(toggle).map_err(|err| err.to_string())?;
    items.quit.set_text(quit).map_err(|err| err.to_string())?;
    if let Some(tray) = app.tray_by_id("main-tray") {
      tray.set_tooltip(Some(tooltip)).map_err(|err| err.to_string())?;
    }
  }

  #[cfg(mobile)]
  platform::mobile::set_ui_language(&app, english).await?;

  Ok(())
}

#[tauri::command]
async fn open_official_site(
  dot_web_uuid: Option<String>,
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  provider_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("open_official_site").await?;
  mgr.open_official_site(&app, &provider_id, dot_web_uuid).await
}

#[tauri::command]
async fn resolve_uuid_conflict(
  mgr: State<'_, Arc<SessionManager>>,
  keep_provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("resolve_uuid_conflict").await?;
  mgr.resolve_uuid_conflict(&keep_provider_id, &uuid).await
}

#[tauri::command]
async fn dismiss_notice(mgr: State<'_, Arc<SessionManager>>) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("dismiss_notice").await?;
  Ok(mgr.dismiss_notice().await)
}

#[tauri::command]
async fn trigger_quota_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("trigger_quota_sync").await?;
  mgr.trigger_silent_sync(&app, true).await;
  Ok(mgr.get_snapshot().await)
}

#[tauri::command]
async fn check_account_exits(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<Vec<session_manager::ExitStatus>, String> {
  mgr.require_team_command("check_account_exits").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以检测出口".into());
  }
  let results = mgr.check_account_exits().await;
  mgr.require_team_command("check_account_exits").await?;
  Ok(results)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn test_account_proxy(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  proxy_url: String,
  account_uuid: Option<String>,
  proxy_pool_id: Option<String>,
  proxy_pool_node_id: Option<String>,
  proxy_via_relay: Option<bool>,
) -> Result<ProxyTestResult, String> {
  mgr.require_team_command("test_account_proxy").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试代理连接".to_string());
  }
  mgr
    .test_account_proxy(
      &app,
      &provider_id,
      &proxy_url,
      account_uuid.as_deref(),
      proxy_pool_id.as_deref(),
      proxy_pool_node_id.as_deref(),
      proxy_via_relay,
    )
    .await
}

#[tauri::command]
async fn update_relay_proxy_settings(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
  pool_id: Option<String>,
  node_id: Option<String>,
  manual_url: Option<String>,
  bypass_tun: Option<bool>,
  enable_ipv6: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_relay_proxy_settings").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置全局前置线路代理".to_string());
  }
  mgr
    .update_relay_proxy_settings(
      &app,
      enabled,
      pool_id.as_deref(),
      node_id.as_deref(),
      manual_url.as_deref(),
      bypass_tun,
      enable_ipv6,
    )
    .await
}

#[tauri::command]
async fn fetch_subscription_nodes(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  source: String,
) -> Result<Vec<SubscriptionNode>, String> {
  mgr.require_team_command("fetch_subscription_nodes").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取订阅节点".to_string());
  }
  mgr.fetch_subscription_nodes(&source).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save_proxy_pool(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: Option<String>,
  name: String,
  raw_proxies: Vec<String>,
  timezone: Option<String>,
  account_keys: Vec<AccountKey>,
  subscription_url: Option<String>,
  node_filter: Option<String>,
  subscription_nodes: Option<Vec<SubscriptionNode>>,
  bypass_tun: Option<bool>,
  dynamic_rotating: Option<bool>,
  enable_ipv6: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_proxy_pool").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置代理池".to_string());
  }
  mgr
    .save_proxy_pool(
      &app,
      id.as_deref(),
      &name,
      &raw_proxies,
      timezone.as_deref(),
      &account_keys,
      subscription_url.as_deref(),
      node_filter.as_deref(),
      subscription_nodes,
      bypass_tun.unwrap_or(true),
      dynamic_rotating.unwrap_or(false),
      enable_ipv6,
    )
    .await
}

#[tauri::command]
async fn rotate_account_proxy_session(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("rotate_account_proxy_session").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以刷新代理会话".to_string());
  }
  mgr
    .rotate_account_proxy_session(&app, &provider_id, &uuid)
    .await
}

#[tauri::command]
async fn delete_proxy_pool(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  pool_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_proxy_pool").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除代理池".to_string());
  }
  mgr.delete_proxy_pool(&app, &pool_id).await
}

#[tauri::command]
async fn test_proxy_pool(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  raw_proxies: Vec<String>,
  subscription_nodes: Option<Vec<SubscriptionNode>>,
  bypass_tun: Option<bool>,
  enable_ipv6: Option<bool>,
) -> Result<Vec<session_manager::ProxyPoolNodeTestResult>, String> {
  mgr.require_team_command("test_proxy_pool").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测速代理池".to_string());
  }
  mgr
    .test_proxy_pool(
      &app,
      &provider_id,
      &raw_proxies,
      subscription_nodes,
      bypass_tun.unwrap_or(true),
      enable_ipv6,
    )
    .await
}

#[tauri::command]
async fn check_accounts_proxy_health(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
) -> Result<Vec<session_manager::AccountProxyHealthResult>, String> {
  mgr.require_team_command("check_accounts_proxy_health").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以检测代理延迟".to_string());
  }
  mgr.check_accounts_proxy_health(&provider_id).await
}

#[tauri::command]
async fn reload_account(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reload_account").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以刷新账号".to_string());
  }
  mgr.reload_account(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn clear_account_data(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("clear_account_data").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以清理账号缓存".to_string());
  }
  mgr.clear_account_data(&app, &provider_id, &uuid).await
}

#[tauri::command]
async fn update_app_settings(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  minimize_to_tray: bool,
  global_shortcut: String,
  auto_approve: Option<bool>,
  isolate_same_proxy_keep_alive: Option<bool>,
  max_warm_desktop_views: Option<u8>,
  idle_reclaim_mins: Option<u16>,
  silent_sync_interval_mins: Option<u16>,
  enable_protocol_transport: Option<bool>,
  ui_zoom_percent: Option<u16>,
  reply_notification_enabled: Option<bool>,
  reply_sound_enabled: Option<bool>,
  reply_sound_preset: Option<String>,
  reply_sound_volume: Option<u8>,
  reply_sound_custom_name: Option<String>,
  reply_sound_custom_data_url: Option<String>,
  clear_reply_sound_custom: Option<bool>,
  notify_only_when_background: Option<bool>,
  download_directory: Option<String>,
  translation_engine: Option<String>,
  translation_target_lang: Option<String>,
  translation_secondary_lang: Option<String>,
  translation_muse_uuids: Option<Vec<String>>,
  role_method_injection_enabled: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_app_settings").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以修改应用设置".to_string());
  }
  mgr
    .update_app_settings(
      &app,
      minimize_to_tray,
      &global_shortcut,
      auto_approve,
      isolate_same_proxy_keep_alive,
      max_warm_desktop_views,
      idle_reclaim_mins,
      silent_sync_interval_mins,
      enable_protocol_transport,
      ui_zoom_percent,
      reply_notification_enabled,
      reply_sound_enabled,
      reply_sound_preset,
      reply_sound_volume,
      reply_sound_custom_name,
      reply_sound_custom_data_url,
      clear_reply_sound_custom,
      notify_only_when_background,
      download_directory,
      translation_engine,
      translation_target_lang,
      translation_secondary_lang,
      translation_muse_uuids,
      role_method_injection_enabled,
    )
    .await
}

#[tauri::command]
async fn translate_text(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  text: String,
  target_lang_override: Option<String>,
) -> Result<storage::TranslateTextResult, String> {
  mgr.require_team_command("translate_text").await?;
  if webview.label() != "manager" {
    return Err("仅主管理页可调用翻译".to_string());
  }
  mgr
    .translate_text(&app, &text, target_lang_override.as_deref())
    .await
}

#[tauri::command]
async fn test_reply_notification(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enable_popup: bool,
  enable_sound: bool,
) -> Result<(), String> {
  mgr.require_team_command("test_reply_notification").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试通知".to_string());
  }
  mgr.test_reply_notification(&app, enable_popup, enable_sound).await
}

#[tauri::command]
async fn switch_direct_chat_topic(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  topic_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("switch_direct_chat_topic").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换对话话题".to_string());
  }
  mgr
    .switch_direct_chat_topic(&app, &provider_id, &uuid, &topic_id)
    .await
}

#[tauri::command]
async fn delete_direct_chat_topic(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  uuid: String,
  topic_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_direct_chat_topic").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除历史话题".to_string());
  }
  mgr
    .delete_direct_chat_topic(&app, &provider_id, &uuid, &topic_id)
    .await
}

#[tauri::command]
async fn save_prompt_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: Option<String>,
  shortcut: String,
  title: String,
  content: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_prompt_template").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存提示词模板".to_string());
  }
  mgr
    .save_prompt_template(&app, id.as_deref(), &shortcut, &title, &content)
    .await
}

#[tauri::command]
async fn delete_prompt_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_prompt_template").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除提示词模板".to_string());
  }
  mgr.delete_prompt_template(&app, &id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn upsert_note(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: Option<String>,
  title: String,
  content: String,
  tags: Vec<String>,
  pinned: bool,
  source_label: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("upsert_note").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存笔记".to_string());
  }
  mgr
    .upsert_note(
      &app,
      id.as_deref(),
      &title,
      &content,
      tags,
      pinned,
      source_label.as_deref(),
    )
    .await
}

#[tauri::command]
async fn delete_note(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  note_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_note").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除笔记".to_string());
  }
  mgr.delete_note(&app, &note_id).await
}

#[tauri::command]
async fn set_ai_note_access(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_ai_note_access").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换 AI 笔记本权限".to_string());
  }
  mgr.set_ai_note_access(&app, enabled).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn resolve_ai_note_action(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  scope: String,
  target_id: String,
  msg_id: String,
  action_id: String,
  approve: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("resolve_ai_note_action").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以处理 AI 笔记请求".to_string());
  }
  mgr
    .resolve_ai_note_action(&app, &scope, &target_id, &msg_id, &action_id, approve)
    .await
}

#[tauri::command]
async fn undo_ai_note_action(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  scope: String,
  target_id: String,
  msg_id: String,
  action_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("undo_ai_note_action").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以撤销 AI 笔记操作".to_string());
  }
  mgr
    .undo_ai_note_action(&app, &scope, &target_id, &msg_id, &action_id)
    .await
}

#[tauri::command]
async fn export_note_markdown(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  note_id: String,
) -> Result<session_manager::ExportChatMarkdownResponse, String> {
  mgr.require_team_command("export_note_markdown").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导出笔记".to_string());
  }
  mgr.export_note_markdown(&app, &note_id).await
}

#[tauri::command]
async fn add_custom_provider(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  name: String,
  short_name: Option<String>,
  entry_url: String,
  allowed_hosts: Option<Vec<String>>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("add_custom_provider").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以添加自定义站点".to_string());
  }
  mgr
    .add_custom_provider(
      &app,
      &name,
      short_name.as_deref(),
      &entry_url,
      allowed_hosts.unwrap_or_default(),
    )
    .await
}

#[tauri::command]
async fn delete_custom_provider(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_custom_provider").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除自定义站点".to_string());
  }
  mgr.delete_custom_provider(&app, &provider_id).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserBridgeUpdateResponse {
  snapshot: ManagerSnapshot,
  status: BrowserBridgeStatus,
}

#[tauri::command]
async fn get_browser_bridge_status(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<BrowserBridgeStatus, String> {
  mgr.require_team_command("get_browser_bridge_status").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看浏览器伴侣状态".to_string());
  }
  #[cfg(desktop)]
  {
    Ok(mgr.get_browser_bridge_status().await)
  }
  #[cfg(not(desktop))]
  {
    let _ = mgr;
    Ok(BrowserBridgeStatus {
      supported: false,
      enabled: false,
      running: false,
      port: storage::DEFAULT_BROWSER_BRIDGE_PORT,
      connected_clients: 0,
      last_error: None,
      extension_dir: None,
    })
  }
}

#[tauri::command]
async fn get_local_mcp_status(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<LocalMcpStatus, String> {
  mgr.require_team_command("get_local_mcp_status").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看本地 MCP 状态".to_string());
  }
  #[cfg(desktop)]
  {
    Ok(mgr.get_local_mcp_status().await)
  }
  #[cfg(not(desktop))]
  {
    let _ = mgr;
    Ok(LocalMcpStatus {
      supported: false,
      enabled: false,
      running: false,
      port: storage::default_local_mcp_port(),
      token: String::new(),
      endpoint: String::new(),
      last_error: None,
    })
  }
}

#[tauri::command]
async fn update_local_mcp_server(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
  port: u16,
  regenerate_token: Option<bool>,
) -> Result<LocalMcpStatus, String> {
  mgr.require_team_command("update_local_mcp_server").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置本地 MCP Server".to_string());
  }
  #[cfg(desktop)]
  {
    let (_snap, status) = mgr
      .update_local_mcp_server(&app, enabled, port, regenerate_token.unwrap_or(false))
      .await?;
    Ok(status)
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, enabled, port, regenerate_token);
    Err("本地 MCP Server 仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn upsert_mcp_server(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: McpServerConfig,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("upsert_mcp_server").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以管理 MCP 扩展".to_string());
  }
  #[cfg(desktop)]
  {
    mgr.upsert_mcp_server(&app, config).await
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, config);
    Err("MCP 扩展仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn delete_mcp_server(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_mcp_server").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以管理 MCP 扩展".to_string());
  }
  #[cfg(desktop)]
  {
    mgr.delete_mcp_server(&app, &id).await
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, id);
    Err("MCP 扩展仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn test_mcp_server(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: McpServerConfig,
) -> Result<McpToolTestResult, String> {
  mgr.require_team_command("test_mcp_server").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试 MCP 扩展".to_string());
  }
  #[cfg(desktop)]
  {
    match mcp_bridge::list_server_tools(&config).await {
      Ok(tools) => Ok(McpToolTestResult {
        ok: true,
        tools,
        error: None,
      }),
      Err(err) => Ok(McpToolTestResult {
        ok: false,
        tools: Vec::new(),
        error: Some(err),
      }),
    }
  }
  #[cfg(not(desktop))]
  {
    let _ = config;
    Err("MCP 扩展仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn update_browser_bridge_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
  port: u16,
  max_agent_steps: u8,
  require_approval_for_sensitive: bool,
  regenerate_token: Option<bool>,
) -> Result<BrowserBridgeUpdateResponse, String> {
  mgr.require_team_command("update_browser_bridge_config").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置浏览器伴侣".to_string());
  }
  #[cfg(desktop)]
  {
    let (snapshot, status) = mgr
      .update_browser_bridge_config(
        &app,
        enabled,
        port,
        max_agent_steps,
        require_approval_for_sensitive,
        regenerate_token.unwrap_or(false),
      )
      .await?;
    Ok(BrowserBridgeUpdateResponse { snapshot, status })
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, enabled, port, max_agent_steps, require_approval_for_sensitive, regenerate_token);
    Err("浏览器伴侣仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn open_browser_extension_dir(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<String, String> {
  mgr.require_team_command("open_browser_extension_dir").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以打开浏览器扩展目录".to_string());
  }
  #[cfg(desktop)]
  {
    mgr.open_browser_extension_dir().await
  }
  #[cfg(not(desktop))]
  {
    let _ = mgr;
    Err("浏览器伴侣仅支持桌面端".to_string())
  }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImChannelSaveResponse {
  snapshot: ManagerSnapshot,
  statuses: Vec<ImChannelRuntimeStatus>,
}

#[tauri::command]
async fn get_im_channel_statuses(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<Vec<ImChannelRuntimeStatus>, String> {
  mgr.require_team_command("get_im_channel_statuses").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看消息通道状态".to_string());
  }
  #[cfg(desktop)]
  {
    Ok(mgr.get_im_channel_statuses().await)
  }
  #[cfg(not(desktop))]
  {
    let _ = mgr;
    Ok(Vec::new())
  }
}

#[tauri::command]
async fn save_im_channel(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  channel: ImChannelConfig,
) -> Result<ImChannelSaveResponse, String> {
  mgr.require_team_command("save_im_channel").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存消息通道配置".to_string());
  }
  #[cfg(desktop)]
  {
    let (snapshot, statuses) = mgr.save_im_channel(&app, channel).await?;
    Ok(ImChannelSaveResponse { snapshot, statuses })
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, channel);
    Err("外部消息通道仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn delete_im_channel(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  channel_id: String,
) -> Result<ImChannelSaveResponse, String> {
  mgr.require_team_command("delete_im_channel").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除消息通道".to_string());
  }
  #[cfg(desktop)]
  {
    let (snapshot, statuses) = mgr.delete_im_channel(&app, channel_id).await?;
    Ok(ImChannelSaveResponse { snapshot, statuses })
  }
  #[cfg(not(desktop))]
  {
    let _ = (app, mgr, channel_id);
    Err("外部消息通道仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn start_wechat_ilink_qr_login(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  base_url: Option<String>,
) -> Result<ImWechatQrStartResult, String> {
  mgr.require_team_command("start_wechat_ilink_qr_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发起微信扫码绑定".to_string());
  }
  #[cfg(desktop)]
  {
    crate::im_channel::start_wechat_qr_login(
      base_url
        .as_deref()
        .unwrap_or(storage::DEFAULT_WECHAT_ILINK_BASE_URL),
    )
    .await
  }
  #[cfg(not(desktop))]
  {
    let _ = base_url;
    Err("微信 iLink 通道仅支持桌面端".to_string())
  }
}

#[tauri::command]
async fn poll_wechat_ilink_qr_login(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  base_url: Option<String>,
  qrcode: String,
) -> Result<ImWechatQrPollResult, String> {
  mgr.require_team_command("poll_wechat_ilink_qr_login").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以轮询微信扫码状态".to_string());
  }
  #[cfg(desktop)]
  {
    crate::im_channel::poll_wechat_qr_login(
      base_url
        .as_deref()
        .unwrap_or(storage::DEFAULT_WECHAT_ILINK_BASE_URL),
      &qrcode,
    )
    .await
  }
  #[cfg(not(desktop))]
  {
    let _ = (base_url, qrcode);
    Err("微信 iLink 通道仅支持桌面端".to_string())
  }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn update_cloud_sync_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: CloudSyncRequestConfig,
  sync_passphrase: String,
  auto_sync_enabled: bool,
  auto_pull_on_startup: bool,
  auto_push_on_auth: bool,
  auto_pull_on_resume: bool,
  auto_push_interval_mins: u16,
  auto_include_proxy: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_cloud_sync_config").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置云端自动同步".to_string());
  }
  mgr
    .update_cloud_sync_config(
      &app,
      config,
      &sync_passphrase,
      auto_sync_enabled,
      auto_pull_on_startup,
      auto_push_on_auth,
      auto_pull_on_resume,
      auto_push_interval_mins,
      auto_include_proxy,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn export_cloud_sync_config_qr(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: CloudSyncRequestConfig,
  sync_passphrase: String,
  auto_sync_enabled: bool,
  auto_pull_on_startup: bool,
  auto_push_on_auth: bool,
  auto_pull_on_resume: bool,
  auto_push_interval_mins: u16,
  auto_include_proxy: bool,
) -> Result<CloudSyncConfigQrResult, String> {
  mgr.require_team_command("export_cloud_sync_config_qr").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以生成云同步配置码".to_string());
  }
  mgr
    .export_cloud_sync_config_qr(
      config,
      sync_passphrase,
      auto_sync_enabled,
      auto_pull_on_startup,
      auto_push_on_auth,
      auto_pull_on_resume,
      auto_push_interval_mins,
      auto_include_proxy,
    )
    .await
}

#[tauri::command]
async fn import_cloud_sync_config_uri(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config_uri: String,
  pull_now: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("import_cloud_sync_config_uri").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导入云同步配置码".to_string());
  }
  mgr
    .import_cloud_sync_config_uri(&app, config_uri, pull_now.unwrap_or(true))
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn update_webdav_auto_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  url: String,
  username: String,
  password: String,
  filename: Option<String>,
  sync_passphrase: String,
  auto_sync_enabled: bool,
  auto_pull_on_startup: bool,
  auto_push_interval_mins: u16,
  auto_include_proxy: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_webdav_auto_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置 WebDAV 自动同步".to_string());
  }
  mgr
    .update_webdav_auto_sync(
      &app,
      &url,
      &username,
      &password,
      filename.as_deref(),
      &sync_passphrase,
      auto_sync_enabled,
      auto_pull_on_startup,
      auto_push_interval_mins,
      auto_include_proxy,
    )
    .await
}

#[tauri::command]
async fn export_sync_bundle(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  passphrase: String,
  include_proxy: Option<bool>,
  account_keys: Option<Vec<String>>,
) -> Result<ExportSyncBundleResponse, String> {
  mgr.require_team_command("export_sync_bundle").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导出同步备份".to_string());
  }
  mgr
    .export_sync_bundle(
      &app,
      passphrase,
      include_proxy.unwrap_or(false),
      account_keys,
    )
    .await
}

#[tauri::command]
async fn import_sync_bundle(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  bundle_json: String,
  passphrase: String,
  include_proxy: Option<bool>,
) -> Result<ImportSyncBundleResponse, String> {
  mgr.require_team_command("import_sync_bundle").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以导入同步备份".to_string());
  }
  mgr
    .import_sync_bundle(&app, bundle_json, passphrase, include_proxy.unwrap_or(false))
    .await
}

#[tauri::command]
async fn start_lan_sync_share(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  passphrase: Option<String>,
  include_proxy: Option<bool>,
  account_keys: Option<Vec<String>>,
) -> Result<LanSyncShareInfo, String> {
  mgr.require_team_command("start_lan_sync_share").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以开启局域网同步".to_string());
  }
  mgr
    .start_lan_sync_share(
      &app,
      passphrase,
      include_proxy.unwrap_or(false),
      account_keys,
    )
    .await
}

#[tauri::command]
async fn start_relay_sync_share(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  relay_url: Option<String>,
  include_proxy: Option<bool>,
  account_keys: Option<Vec<String>>,
) -> Result<LanSyncShareInfo, String> {
  mgr.require_team_command("start_relay_sync_share").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以开启加密中转同步".to_string());
  }
  mgr
    .start_relay_sync_share(
      &app,
      relay_url,
      include_proxy.unwrap_or(false),
      account_keys,
    )
    .await
}

#[tauri::command]
async fn stop_lan_sync_share(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<(), String> {
  mgr.require_team_command("stop_lan_sync_share").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以停止同步共享".to_string());
  }
  mgr.stop_lan_sync_share(&app).await
}

#[tauri::command]
async fn pull_lan_sync_share(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  address: String,
  passphrase: String,
  include_proxy: Option<bool>,
) -> Result<ImportSyncBundleResponse, String> {
  mgr.require_team_command("pull_lan_sync_share").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取局域网同步".to_string());
  }
  mgr
    .pull_lan_sync_share(&app, address, passphrase, include_proxy.unwrap_or(false))
    .await
}

#[tauri::command]
async fn scan_sync_qr_code(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ScanQrResult, String> {
  mgr.require_team_command("scan_sync_qr_code").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以调用扫码同步".to_string());
  }
  mgr.scan_sync_qr_code(&app).await
}

#[tauri::command]
async fn test_cloud_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: CloudSyncRequestConfig,
) -> Result<CloudSyncTestResult, String> {
  mgr.require_team_command("test_cloud_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试云端同步".to_string());
  }
  mgr.test_cloud_sync(&app, config).await
}

#[tauri::command]
async fn push_cloud_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: CloudSyncRequestConfig,
  passphrase: String,
  include_proxy: Option<bool>,
  account_keys: Option<Vec<String>>,
) -> Result<CloudSyncPushResult, String> {
  mgr.require_team_command("push_cloud_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以上传云端同步".to_string());
  }
  mgr
    .push_cloud_sync(
      &app,
      config,
      passphrase,
      include_proxy.unwrap_or(false),
      account_keys,
    )
    .await
}

#[tauri::command]
async fn pull_cloud_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: CloudSyncRequestConfig,
  passphrase: String,
  include_proxy: Option<bool>,
) -> Result<ImportSyncBundleResponse, String> {
  mgr.require_team_command("pull_cloud_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取云端同步".to_string());
  }
  mgr
    .pull_cloud_sync(&app, config, passphrase, include_proxy.unwrap_or(false))
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn self_hosted_sync_auth(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  url: String,
  username: String,
  password: String,
  invite_code: Option<String>,
  sync_passphrase: String,
  is_register: bool,
  sync_realtime_enabled: Option<bool>,
  non_sensitive_only: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("self_hosted_sync_auth").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以登录自建同步服务".to_string());
  }
  mgr
    .self_hosted_sync_auth(
      &app,
      url,
      username,
      password,
      invite_code,
      sync_passphrase,
      is_register,
      sync_realtime_enabled.unwrap_or(true),
      non_sensitive_only,
    )
    .await
}

#[tauri::command]
async fn set_team_non_sensitive_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_cloud_sync_config").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以调整团队同步范围".to_string());
  }
  mgr.set_team_non_sensitive_sync(&app, enabled).await
}

#[tauri::command]
async fn self_hosted_sync_list_devices(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<Vec<self_hosted_sync::SelfHostedDeviceInfo>, String> {
  mgr.require_team_command("self_hosted_sync_list_devices").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看已登录设备".to_string());
  }
  mgr.self_hosted_sync_list_devices(&app).await
}

#[tauri::command]
async fn self_hosted_sync_revoke_device(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  device_id: String,
) -> Result<Vec<self_hosted_sync::SelfHostedDeviceInfo>, String> {
  mgr.require_team_command("self_hosted_sync_revoke_device").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以踢出同步设备".to_string());
  }
  mgr.self_hosted_sync_revoke_device(&app, &device_id).await
}

#[tauri::command]
async fn self_hosted_sync_logout(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("self_hosted_sync_logout").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以退出自建同步登录".to_string());
  }
  mgr.self_hosted_sync_logout(&app).await
}

#[tauri::command]
async fn account_auth(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  server_url: Option<String>,
  username: String,
  password: String,
  invite_code: Option<String>,
  is_register: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("account_auth").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以登录叠号账号".to_string());
  }
  mgr
    .account_auth(&app, server_url, username, password, invite_code, is_register)
    .await
}

#[tauri::command]
async fn account_refresh_profile(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("account_refresh_profile").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以刷新账号状态".to_string());
  }
  mgr.account_refresh_profile(&app).await
}

#[tauri::command]
async fn account_list_devices(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<self_hosted_sync::SelfHostedDevicesResponse, String> {
  mgr.require_team_command("account_list_devices").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看已登录设备".to_string());
  }
  mgr.account_list_devices(&app).await
}

#[tauri::command]
async fn account_revoke_device(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  device_id: String,
) -> Result<Vec<self_hosted_sync::SelfHostedDeviceInfo>, String> {
  mgr.require_team_command("account_revoke_device").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以踢出登录设备".to_string());
  }
  mgr.account_revoke_device(&app, &device_id).await
}

#[tauri::command]
async fn account_logout(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("account_logout").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以退出叠号账号".to_string());
  }
  mgr.account_logout(&app).await
}

#[tauri::command]
async fn self_hosted_sync_pull_events_now(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("self_hosted_sync_pull_events_now").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取实时消息".to_string());
  }
  mgr.self_hosted_sync_pull_events_now(&app).await
}

#[tauri::command]
async fn test_webdav_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  url: String,
  username: String,
  password: String,
  filename: Option<String>,
) -> Result<WebDavTestResult, String> {
  mgr.require_team_command("test_webdav_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试 WebDAV 同步".to_string());
  }
  mgr
    .test_webdav_sync(&app, url, username, password, filename)
    .await
}

#[tauri::command]
async fn push_webdav_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  url: String,
  username: String,
  password: String,
  filename: Option<String>,
  passphrase: String,
  include_proxy: Option<bool>,
  account_keys: Option<Vec<String>>,
) -> Result<WebDavPushResult, String> {
  mgr.require_team_command("push_webdav_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以上传 WebDAV 同步".to_string());
  }
  mgr
    .push_webdav_sync(
      &app,
      url,
      username,
      password,
      filename,
      passphrase,
      include_proxy.unwrap_or(false),
      account_keys,
    )
    .await
}

#[tauri::command]
async fn pull_webdav_sync(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  url: String,
  username: String,
  password: String,
  filename: Option<String>,
  passphrase: String,
  include_proxy: Option<bool>,
) -> Result<ImportSyncBundleResponse, String> {
  mgr.require_team_command("pull_webdav_sync").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取 WebDAV 同步".to_string());
  }
  mgr
    .pull_webdav_sync(
      &app,
      url,
      username,
      password,
      filename,
      passphrase,
      include_proxy.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn select_group_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("select_group_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以切换群聊".to_string());
  }
  mgr.select_group_chat(&app, group_id).await
}

#[tauri::command]
async fn create_group_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  name: String,
  members: Vec<AccountKey>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("create_group_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以创建群聊".to_string());
  }
  mgr.create_group_chat(&app, name, members).await
}

#[tauri::command]
async fn update_group_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  name: String,
  members: Vec<AccountKey>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_group_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以编辑群聊".to_string());
  }
  mgr.update_group_chat(&app, group_id, name, members).await
}

#[tauri::command]
async fn delete_group_chat(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_group_chat").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除群聊".to_string());
  }
  mgr.delete_group_chat(&app, group_id).await
}

#[tauri::command]
async fn prepare_group_routes(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  targets: Vec<AccountKey>,
) -> Result<(), String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以准备群聊连接".to_string());
  }
  mgr.require_team_command("prepare_group_routes").await?;
  mgr.prepare_group_routes(&app, group_id, targets).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn send_group_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  content: String,
  target_members: Option<Vec<AccountKey>>,
  auto_channels: Option<Vec<String>>,
  attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
  reply_to_id: Option<String>,
  template_id: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("send_group_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以发送群聊消息".to_string());
  }
  mgr
    .send_group_message(&app, group_id, content, target_members, auto_channels, attachments, reply_to_id, template_id)
    .await
}

#[tauri::command]
async fn retry_group_message(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  msg_id: String,
  resume_commander: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("retry_group_message").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以重试群聊消息".to_string());
  }
  mgr.retry_group_message(&app, group_id, msg_id, resume_commander.unwrap_or(false)).await
}

#[tauri::command]
async fn resolve_group_approval(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  msg_id: String,
  decision: String,
  input_text: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("resolve_group_approval").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以处理群聊授权".to_string());
  }
  mgr
    .resolve_group_approval(&app, group_id, msg_id, decision, input_text, None)
    .await
}

#[tauri::command]
async fn load_chat_history(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  owner: String,
  before: usize,
) -> Result<Vec<storage::GroupChatMessage>, String> {
  mgr.require_team_command("load_chat_history").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以读取历史消息".to_string());
  }
  mgr.load_chat_history(owner, before).await
}

#[tauri::command]
async fn find_group_messages_by_content(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  needle: String,
) -> Result<Vec<(String, usize, String)>, String> {
  mgr.require_team_command("find_group_messages_by_content").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查询群聊消息".to_string());
  }
  mgr.find_group_messages_by_content(&group_id, needle).await
}

#[tauri::command]
async fn load_cached_media(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  cache_file: String,
) -> Result<CachedMediaPayload, String> {
  mgr.require_team_command("load_cached_media").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以读取媒体缓存".to_string());
  }
  mgr.load_cached_media(&app, cache_file).await
}

#[tauri::command]
async fn save_cached_media_to_downloads(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  cache_file: String,
  suggested_name: Option<String>,
) -> Result<String, String> {
  mgr.require_team_command("save_cached_media_to_downloads").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存附件".to_string());
  }
  mgr
    .save_cached_media_to_downloads(&app, cache_file, suggested_name)
    .await
}

#[tauri::command]
async fn sync_group_message_reply(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  msg_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("sync_group_message_reply").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以同步群聊回复".to_string());
  }
  mgr.sync_group_message_reply(&app, group_id, msg_id).await
}

#[tauri::command]
async fn clear_group_messages(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("clear_group_messages").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以清空群聊记录".to_string());
  }
  mgr.clear_group_messages(group_id).await
}

#[tauri::command]
async fn start_group_new_topic(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  keep_shared_context: bool,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("start_group_new_topic").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以开启新话题".to_string());
  }
  mgr.start_group_new_topic(group_id, keep_shared_context).await
}

#[tauri::command]
async fn update_group_knowledge(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  shared_context: String,
  shared_skills: Vec<GroupSharedSkill>,
  member_roles: Vec<GroupMemberRole>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_group_knowledge").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存群聊知识配置".to_string());
  }
  let snap = mgr
    .update_group_knowledge(group_id.clone(), shared_context, shared_skills, member_roles)
    .await?;
  mgr.enqueue_group_upsert_by_id(&app, &group_id).await;
  Ok(snap)
}

/// H08-R2：保存项目岗位人设配置。权限链与群知识一致（队指令+仅管理页+项目写访问），
/// 另外要求调用方给出编辑基准 expected_body 做服务端冲突比对；
/// 不提升任何笔记/标记/用户文本，不改变任何权限与排班。
#[tauri::command]
async fn update_group_persona_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  member: AccountKey,
  persona_id: String,
  body: String,
  expected_body: String,
  expected_persona_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_group_persona_config").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置项目岗位人设".to_string());
  }
  let snap = mgr
    .update_group_persona_config(group_id.clone(), member, persona_id, body, expected_body, expected_persona_id)
    .await?;
  mgr.enqueue_group_upsert_by_id(&app, &group_id).await;
  Ok(snap)
}

/// H08-R2：撤销项目岗位人设配置（显式删除）。
#[tauri::command]
async fn revoke_group_persona_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  member: AccountKey,
  expected_persona_id: String,
  expected_body: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("revoke_group_persona_config").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以撤销项目岗位人设".to_string());
  }
  let snap = mgr
    .revoke_group_persona_config(group_id.clone(), member, expected_persona_id, expected_body)
    .await?;
  mgr.enqueue_group_upsert_by_id(&app, &group_id).await;
  Ok(snap)
}

#[tauri::command]
async fn append_group_shared_context(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  snippet: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("append_group_shared_context").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以沉淀群聊上下文".to_string());
  }
  let snap = mgr
    .append_group_shared_context(group_id.clone(), snippet)
    .await?;
  mgr.enqueue_group_upsert_by_id(&app, &group_id).await;
  Ok(snap)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn upsert_external_agent(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: Option<String>,
  kind: ExternalAgentKind,
  name: String,
  base_url: String,
  api_key: String,
  model: String,
  command: String,
  args: Vec<String>,
  workdir: Option<String>,
  provider_preset: Option<String>,
  supports_vision: Option<bool>,
  enable_computer_use: Option<bool>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("upsert_external_agent").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以管理 API / CLI 成员".to_string());
  }
  let res = mgr
    .upsert_external_agent(
      id,
      kind,
      name,
      base_url,
      api_key,
      model,
      command,
      args,
      workdir,
      provider_preset,
      supports_vision,
      enable_computer_use,
    )
    .await?;
  mgr.push_local_host_presence(&app).await;
  Ok(res)
}

#[tauri::command]
async fn fetch_openai_models(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  base_url: String,
  api_key: String,
) -> Result<Vec<String>, String> {
  mgr.require_team_command("fetch_openai_models").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以拉取模型列表".to_string());
  }
  group_transport::fetch_openai_models(&base_url, &api_key).await
}

#[tauri::command]
async fn check_desktop_control_permissions(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<desktop_tools::DesktopPermissionStatus, String> {
  mgr.require_team_command("check_desktop_control_permissions").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以检查桌面控制权限".to_string());
  }
  Ok(desktop_tools::check_permissions())
}

#[tauri::command]
async fn open_desktop_permission_settings(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  kind: String,
) -> Result<(), String> {
  mgr.require_team_command("open_desktop_permission_settings").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以打开权限设置".to_string());
  }
  desktop_tools::open_permission_settings(&kind)
}

#[tauri::command]
async fn update_computer_use_settings(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  settings: ComputerUseSettings,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_computer_use_settings").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以修改桌面控制设置".to_string());
  }
  mgr.update_computer_use_settings(&app, settings).await
}

#[tauri::command]
async fn stop_desktop_control(
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  webview: tauri::Webview,
) -> Result<(), String> {
  mgr.require_team_command("stop_desktop_control").await?;
  use tauri::Emitter;

  if webview.label() != "manager" {
    return Err("仅账号管理页可以停止桌面控制".to_string());
  }
  desktop_tools::trigger_emergency_stop();
  let _ = app.emit(
    "desktop-control-progress",
    desktop_tools::DesktopControlProgress {
      active: false,
      step: 0,
      max_steps: 0,
      action: "已手动停止".to_string(),
      target_name: String::new(),
    },
  );
  Ok(())
}

#[tauri::command]
async fn resolve_desktop_approval(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  approval_id: String,
  decision: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("resolve_desktop_approval").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以处理桌面控制审批".to_string());
  }
  mgr
    .resolve_desktop_approval_by_id(&app, &approval_id, &decision)
    .await
}

#[tauri::command]
async fn delete_external_agent(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_external_agent").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以删除 API / CLI 成员".to_string());
  }
  let res = mgr.delete_external_agent(id).await?;
  mgr.push_local_host_presence(&app).await;
  Ok(res)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn update_group_workflow(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  workflow_mode: GroupWorkflowMode,
  max_relay_hops: u8,
  commander: Option<AccountKey>,
  cross_member_context: Option<bool>,
  allow_relay_return: Option<bool>,
  max_revisits_per_member: Option<u8>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_group_workflow").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以修改协作模式".to_string());
  }
  mgr
    .update_group_workflow(
      group_id,
      workflow_mode,
      max_relay_hops,
      commander,
      cross_member_context,
      allow_relay_return,
      max_revisits_per_member,
    )
    .await
}

#[tauri::command]
async fn stop_group_relay(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  root_user_msg_id: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("stop_group_relay").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以停止群聊接力".to_string());
  }
  let root_user_msg_id = root_user_msg_id
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty());
  if let Some(root) = root_user_msg_id {
    mgr.stop_group_relay_task(&app, group_id, root).await
  } else {
    mgr.stop_group_relay(&app, group_id).await
  }
}

#[tauri::command]
async fn reset_group_thread_binding(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  member: AccountKey,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reset_group_thread_binding").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以重置成员绑定会话".to_string());
  }
  mgr.reset_group_thread_binding(group_id, member).await
}

#[tauri::command]
async fn get_site_adapters(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<SiteAdaptersSnapshot, String> {
  mgr.require_team_command("get_site_adapters").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看站点适配规则".to_string());
  }
  Ok(mgr.get_site_adapters().await)
}

#[tauri::command]
async fn save_site_adapter_overrides(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  raw_json: String,
) -> Result<SiteAdaptersSnapshot, String> {
  mgr.require_team_command("save_site_adapter_overrides").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以保存站点适配规则".to_string());
  }
  mgr.save_site_adapter_overrides(raw_json).await
}

#[tauri::command]
async fn reset_site_adapter_overrides(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<SiteAdaptersSnapshot, String> {
  mgr.require_team_command("reset_site_adapter_overrides").await?;
  if webview.label() != "manager" {
    return Err("仅账号管理页可以重置站点适配规则".to_string());
  }
  mgr.reset_site_adapter_overrides().await
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
  updater::check_for_updates(&app).await
}

#[tauri::command]
async fn download_and_install_update(
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  request: InstallUpdateRequest,
) -> Result<InstallUpdateOutcome, String> {
  mgr.require_team_command("download_and_install_update").await?;
  updater::download_and_install_update(&app, request).await
}

#[tauri::command]
async fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
  updater::open_external_url(&app, &url).await
}

#[tauri::command]
async fn get_community_qr(force: Option<bool>) -> Result<updater::CommunityQrInfo, String> {
  updater::fetch_community_qr(force.unwrap_or(false)).await
}

#[tauri::command]
async fn window_control(
  app: AppHandle,
  webview: tauri::Webview,
  action: String,
) -> Result<(), String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以控制主窗口".to_string());
  }
  #[cfg(desktop)]
  {
    let Some(win) = app.get_window("main") else {
      return Ok(());
    };
    match action.as_str() {
      "start_dragging" => {
        win.start_dragging().map_err(|e| format!("窗口拖拽失败: {e}"))?;
      }
      "minimize" => {
        win.minimize().map_err(|e| format!("最小化失败: {e}"))?;
      }
      "toggle_maximize" => {
        let max = win.is_maximized().unwrap_or(false);
        if max {
          win.unmaximize().map_err(|e| format!("还原窗口失败: {e}"))?;
        } else {
          win.maximize().map_err(|e| format!("最大化失败: {e}"))?;
        }
      }
      "close" => {
        win.close().map_err(|e| format!("关闭窗口失败: {e}"))?;
      }
      _ => {}
    }
  }
  #[cfg(not(desktop))]
  let _ = (app, action);
  Ok(())
}

#[cfg(desktop)]
fn resolve_default_app_data_dir() -> Option<std::path::PathBuf> {
  #[cfg(target_os = "macos")]
  {
    return std::env::var_os("HOME").map(|home| {
      std::path::PathBuf::from(home)
        .join("Library")
        .join("Application Support")
        .join("com.ldjx.accountmanager")
    });
  }
  #[cfg(windows)]
  {
    return std::env::var_os("APPDATA")
      .map(|appdata| std::path::PathBuf::from(appdata).join("com.ldjx.accountmanager"));
  }
  #[cfg(all(not(target_os = "macos"), not(windows)))]
  {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
      return Some(std::path::PathBuf::from(xdg).join("com.ldjx.accountmanager"));
    }
    std::env::var_os("HOME").map(|home| {
      std::path::PathBuf::from(home)
        .join(".local")
        .join("share")
        .join("com.ldjx.accountmanager")
    })
  }
}

#[cfg(desktop)]
fn try_forward_cue_callback_from_cli() -> bool {
  use std::io::Write;

  let mut args = std::env::args().skip(1);
  let mut callback_url: Option<String> = None;
  while let Some(arg) = args.next() {
    if arg == "--cue-callback" {
      callback_url = args.next();
      break;
    }
  }
  let Some(raw_url) = callback_url else {
    return false;
  };
  let Some(app_data_dir) = resolve_default_app_data_dir() else {
    return true;
  };
  let Ok(port_raw) = std::fs::read_to_string(app_data_dir.join("cue-callback-port")) else {
    return true;
  };
  let Ok(port) = port_raw.trim().parse::<u16>() else {
    return true;
  };
  let query = url::form_urlencoded::Serializer::new(String::new())
    .append_pair("url", &raw_url)
    .finish();
  if let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", port)) {
    let req = format!(
      "GET /cue-callback?{query} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    );
    let _ = stream.write_all(req.as_bytes());
    let _ = stream.flush();
  }
  true
}

// ---- PRISM team commands (Top3+四项, native; gateway/task-card commands
// replace plugin:pro with the same call shapes the frontend already uses)

fn require_manager_webview(webview: &tauri::Webview) -> Result<(), String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以执行此操作".to_string());
  }
  Ok(())
}

#[tauri::command]
async fn save_team_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  template: TeamTemplate,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_team_template").await?;
  require_manager_webview(&webview)?;
  mgr.save_team_template(&app, template).await
}

#[tauri::command]
async fn delete_team_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_team_template").await?;
  require_manager_webview(&webview)?;
  mgr.delete_team_template(&app, &id).await
}

#[tauri::command]
async fn save_role_methods(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  methods: Vec<RoleMethod>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_role_methods").await?;
  require_manager_webview(&webview)?;
  mgr.save_role_methods(&app, methods).await
}

#[tauri::command]
async fn set_work_order_approval_scope(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  work_order_id: String,
  decision_id: String,
  rule_version: Option<String>,
  store_id: Option<String>,
  platform: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_admin("set_work_order_approval_scope").await?;
  require_manager_webview(&webview)?;
  mgr
    .set_work_order_approval_scope(
      &work_order_id,
      &decision_id,
      rule_version.as_deref().unwrap_or(""),
      store_id.as_deref().unwrap_or(""),
      platform.as_deref().unwrap_or(""),
    )
    .await
}

#[tauri::command]
async fn upsert_approval_grant(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  input: ApprovalGrantInput,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_admin("upsert_approval_grant").await?;
  require_manager_webview(&webview)?;
  mgr.upsert_approval_grant(input).await
}

#[tauri::command]
async fn revoke_approval_grant(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  grant_id: String,
  reason: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_admin("revoke_approval_grant").await?;
  require_manager_webview(&webview)?;
  mgr
    .revoke_approval_grant(&grant_id, reason.as_deref().unwrap_or(""))
    .await
}

#[tauri::command]
async fn handoff_approval_grant(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  grant_id: String,
  to_seat_id: String,
  to_account: Option<AccountKey>,
  reason: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_admin("handoff_approval_grant").await?;
  require_manager_webview(&webview)?;
  mgr
    .handoff_approval_grant(
      &grant_id,
      &to_seat_id,
      to_account,
      reason.as_deref().unwrap_or(""),
    )
    .await
}

#[tauri::command]
async fn complete_approval_grant(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  grant_id: String,
  reason: Option<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_admin("complete_approval_grant").await?;
  require_manager_webview(&webview)?;
  mgr
    .complete_approval_grant(&grant_id, reason.as_deref().unwrap_or(""))
    .await
}

/// H49-B read-only 21:30 review-reply ledger reconcile. Returns per-review
/// gate decisions, the recheck queue and the display tally for the supplied
/// job. Never writes state and never sends — the unique sender stays the
/// original program.
#[tauri::command]
async fn reconcile_review_reply_ledger_2130(
  mgr: State<'_, Arc<SessionManager>>,
  request: ReviewReply2130ReconcileRequest,
) -> Result<ReviewReply2130Reconcile, String> {
  mgr
    .require_team_command("reconcile_review_reply_ledger_2130")
    .await?;
  mgr.reconcile_review_reply_ledger_2130(request).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn create_work_order(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  title: String,
  content: String,
  source_kind: WorkOrderSourceKind,
  group_id: Option<String>,
  account: Option<AccountKey>,
  workflow_mode: Option<String>,
  root_msg_id: Option<String>,
  position: Option<String>,
  schedule: Option<crate::storage::TaskSchedule>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("create_work_order").await?;
  require_manager_webview(&webview)?;
  mgr
    .create_work_order(
      &app,
      title,
      content,
      source_kind,
      group_id,
      account,
      workflow_mode,
      root_msg_id,
      position,
      schedule,
    )
    .await
}

#[tauri::command]
async fn set_work_order_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
  status: WorkOrderStatus,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("set_work_order_status").await?;
  require_manager_webview(&webview)?;
  mgr.set_work_order_status(&app, &id, status).await
}

#[tauri::command]
async fn save_prism_member(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  member: PrismMember,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_prism_member").await?;
  require_manager_webview(&webview)?;
  mgr.save_prism_member(&app, member).await
}

#[tauri::command]
async fn delete_prism_member(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_prism_member").await?;
  require_manager_webview(&webview)?;
  mgr.delete_prism_member(&app, &id).await
}

#[tauri::command]
async fn submit_prism_decision(
  app: AppHandle, mgr: State<'_, Arc<SessionManager>>, webview: tauri::Webview,
  group_id: Option<String>, brief: crate::storage::DecisionBrief,
) -> Result<ManagerSnapshot, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_command("submit_prism_decision").await?;
  mgr.submit_prism_decision(&app, group_id, brief).await
}

#[tauri::command]
async fn export_decision_report(
  app: AppHandle, mgr: State<'_, Arc<SessionManager>>, webview: tauri::Webview, id: String,
) -> Result<String, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("导出复盘报告").await?;
  mgr.export_decision_report(&app, &id).await
}

#[tauri::command]
async fn create_decision_lab(
  app: AppHandle, mgr: State<'_, Arc<SessionManager>>, webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("建立独立测试群").await?;
  mgr.create_decision_lab(&app).await
}

#[tauri::command]
async fn manage_decision_cycle(
  app: AppHandle, mgr: State<'_, Arc<SessionManager>>, webview: tauri::Webview,
  id: String, action: String, updated_ms: u64,
) -> Result<ManagerSnapshot, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("管理决策执行与免审规则").await?;
  mgr.manage_decision_cycle(&app, &id, &action, updated_ms).await
}

#[tauri::command]
async fn resolve_prism_decision(
  app: AppHandle, mgr: State<'_, Arc<SessionManager>>, webview: tauri::Webview,
  id: String, revision: usize, result: crate::storage::DecisionResult, note: String,
  plan: Option<crate::storage::DecisionPlan>,
) -> Result<ManagerSnapshot, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_command("resolve_prism_decision").await?;
  mgr.resolve_prism_decision(&app, id, revision, result, note, plan).await
}

#[tauri::command]
async fn save_home_todo(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  todo: HomeTodo,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_home_todo").await?;
  require_manager_webview(&webview)?;
  mgr.save_home_todo(&app, todo).await
}

#[tauri::command]
async fn delete_home_todo(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_home_todo").await?;
  require_manager_webview(&webview)?;
  mgr.delete_home_todo(&app, &id).await
}

#[tauri::command]
async fn reorder_home_todos(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  ids: Vec<String>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("reorder_home_todos").await?;
  require_manager_webview(&webview)?;
  mgr.reorder_home_todos(&app, ids).await
}

#[tauri::command]
async fn update_work_order(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
  title: Option<String>,
  content: Option<String>,
  position: Option<String>,
  status: Option<WorkOrderStatus>,
  schedule: Option<crate::storage::TaskSchedule>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_work_order").await?;
  require_manager_webview(&webview)?;
  mgr
    .update_work_order(&app, &id, title, content, position, status, schedule)
    .await
}

#[tauri::command]
async fn delete_work_order(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_work_order").await?;
  require_manager_webview(&webview)?;
  mgr.delete_work_order(&app, &id).await
}

#[tauri::command]
async fn save_activity_prefs(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  prefs: ActivityPrefs,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_activity_prefs").await?;
  require_manager_webview(&webview)?;
  mgr.save_activity_prefs(&app, prefs).await
}

#[tauri::command]
async fn sync_prism_projects(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  owner: String,
  upload: Option<session_manager::project_sync::Upload>,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("sync_prism_projects").await?;
  mgr.sync_prism_projects(&owner, upload).await
}

#[tauri::command]
async fn sync_prism_ops_status(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  owner: String,
  upload: Option<session_manager::ops_status_sync::Upload>,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("sync_prism_ops_status").await?;
  mgr.sync_prism_ops_status(&owner, upload).await
}

#[tauri::command]
async fn sync_prism_real_link_probe(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  owner: String,
  upload: Option<session_manager::real_link_probe::Upload>,
) -> Result<serde_json::Value, String> {
  require_manager_webview(&webview)?;
  mgr.require_team_admin("sync_prism_real_link_probe").await?;
  mgr.sync_prism_real_link_probe(&owner, upload).await
}

#[tauri::command]
async fn save_project_card_prefs(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  prefs: ProjectCardPrefs,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_project_card_prefs").await?;
  require_manager_webview(&webview)?;
  mgr.save_project_card_prefs(&app, prefs).await
}

#[tauri::command]
async fn update_group_task_card_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: String,
  status: GroupTaskCardStatus,
  owner: Option<AccountKey>,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("update_group_task_card_status").await?;
  require_manager_webview(&webview)?;
  mgr
    .update_group_task_card_status(&app, &group_id, &card_id, status, owner)
    .await
}

#[tauri::command]
async fn save_tool_registry_entry(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  entry: ToolRegistryEntry,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_tool_registry_entry").await?;
  require_manager_webview(&webview)?;
  mgr.save_tool_registry_entry(&app, entry).await
}

#[tauri::command]
async fn delete_tool_registry_entry(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_tool_registry_entry").await?;
  require_manager_webview(&webview)?;
  mgr.delete_tool_registry_entry(&app, &id).await
}

#[tauri::command]
async fn run_registry_tool(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
  input: String,
) -> Result<prism_team::ToolRunResult, String> {
  mgr.require_team_command("run_registry_tool").await?;
  require_manager_webview(&webview)?;
  Ok(mgr.run_registry_tool(&id, &input).await)
}

#[tauri::command]
async fn save_gateway_upstream(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  upstream: GatewayUpstream,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_gateway_upstream").await?;
  require_manager_webview(&webview)?;
  mgr.save_gateway_upstream(&app, upstream).await
}

#[tauri::command]
async fn delete_gateway_upstream(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_gateway_upstream").await?;
  require_manager_webview(&webview)?;
  mgr.delete_gateway_upstream(&app, &id).await
}

#[tauri::command]
async fn get_local_gateway_status(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<LocalGatewayStatus, String> {
  mgr.require_team_command("get_local_gateway_status").await?;
  require_manager_webview(&webview)?;
  Ok(mgr.get_local_gateway_status().await)
}

#[tauri::command]
async fn update_local_gateway_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: LocalGatewayConfig,
  regenerate_key: Option<bool>,
) -> Result<LocalGatewayStatus, String> {
  mgr.require_team_command("update_local_gateway_config").await?;
  require_manager_webview(&webview)?;
  mgr
    .update_local_gateway_config(&app, config, regenerate_key.unwrap_or(false))
    .await
}

#[tauri::command]
async fn test_local_gateway_pool(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  pool_id: String,
) -> Result<LocalGatewayPoolTestResult, String> {
  mgr.require_team_command("test_local_gateway_pool").await?;
  require_manager_webview(&webview)?;
  Ok(mgr.test_local_gateway_pool(&pool_id).await)
}

// ---- Team account commands （团队账号） ----

#[tauri::command]
async fn team_login(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  username: String,
  password: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("team_login").await?;
  require_manager_webview(&webview)?;
  mgr.team_login(&app, username, password).await
}

#[tauri::command]
async fn team_logout(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("team_logout").await?;
  require_manager_webview(&webview)?;
  mgr.team_logout(&app).await
}

#[tauri::command]
async fn team_save_user(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  user: team_accounts::TeamUserInput,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("team_save_user").await?;
  require_manager_webview(&webview)?;
  mgr.team_save_user(&app, user).await
}

#[tauri::command]
async fn team_delete_user(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("team_delete_user").await?;
  require_manager_webview(&webview)?;
  mgr.team_delete_user(&app, &id).await
}

#[tauri::command]
async fn team_set_team_mode(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  enabled: bool,
  server_url: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("team_set_team_mode").await?;
  require_manager_webview(&webview)?;
  mgr.team_set_team_mode(&app, enabled, server_url).await
}

#[tauri::command]
async fn team_export_audit(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<String, String> {
  mgr.require_team_command("team_export_audit").await?;
  require_manager_webview(&webview)?;
  mgr.team_export_audit().await
}

// ---- Enterprise batch 2 commands (calendar / backup / log /
// notification / storage / group files) ----

#[tauri::command]
async fn save_calendar_event(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  event: CalendarEvent,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("save_calendar_event").await?;
  require_manager_webview(&webview)?;
  mgr.save_calendar_event(&app, event).await
}

#[tauri::command]
async fn delete_calendar_event(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_calendar_event").await?;
  require_manager_webview(&webview)?;
  mgr.delete_calendar_event(&app, &id).await
}

#[tauri::command]
async fn export_full_backup(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  include_secrets: bool,
) -> Result<String, String> {
  mgr.require_team_command("export_full_backup").await?;
  require_manager_webview(&webview)?;
  mgr.export_full_backup(include_secrets).await
}

#[tauri::command]
async fn import_backup(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  json: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("import_backup").await?;
  require_manager_webview(&webview)?;
  mgr.import_backup(&app, json).await
}

#[tauri::command]
async fn export_error_log(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<String, String> {
  mgr.require_team_command("export_error_log").await?;
  require_manager_webview(&webview)?;
  mgr.export_error_log().await
}

#[tauri::command]
async fn send_system_notification(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  title: String,
  body: String,
) -> Result<bool, String> {
  mgr.require_team_command("send_system_notification").await?;
  require_manager_webview(&webview)?;
  mgr.push_system_notification(&app, title, body).await
}

#[tauri::command]
async fn get_storage_usage(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<StorageUsage, String> {
  mgr.require_team_command("get_storage_usage").await?;
  require_manager_webview(&webview)?;
  mgr.get_storage_usage().await
}

#[tauri::command]
async fn list_group_files(
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
) -> Result<Vec<GroupFileEntry>, String> {
  mgr.require_team_command("list_group_files").await?;
  require_manager_webview(&webview)?;
  mgr.list_group_files(&group_id).await
}

#[tauri::command]
async fn delete_group_file(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  msg_id: String,
) -> Result<ManagerSnapshot, String> {
  mgr.require_team_command("delete_group_file").await?;
  require_manager_webview(&webview)?;
  mgr.delete_group_file(&app, &group_id, &msg_id).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(desktop)]
  if try_forward_cue_callback_from_cli() {
    return;
  }

  let builder = tauri::Builder::default();

  #[cfg(desktop)]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
    if let Some(win) = app.get_window("main") {
      let _ = win.unminimize();
      let _ = win.show();
      let _ = win.set_focus();
    }
  }));

  let builder = builder.plugin(tauri_plugin_notification::init());

  #[cfg(desktop)]
  let builder = builder
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .plugin(tauri_plugin_dialog::init());

  #[cfg(mobile)]
  let builder = builder.plugin(platform::mobile::init());

  let builder = extensions::register_plugins(builder);

  builder
    .setup(|app| {
      let app_data_dir = app.path().app_data_dir()?;
      let session_mgr = Arc::new(SessionManager::new(app_data_dir));
      app.manage(Arc::clone(&session_mgr));

      #[cfg(desktop)]
      {
        let mgr = Arc::clone(&session_mgr);
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
          loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let _ = mgr.business_report(&handle, "tick").await;
            let _ = mgr.business_report(&handle, "advisor_tick").await;
            let _ = mgr.ops_report(&handle, "tick").await;
          }
        });
      }

      #[cfg(desktop)]
      {
        use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

        let toggle_item = MenuItem::with_id(app, "tray_toggle", "显示 / 隐藏窗口", true, None::<&str>)?;
        let sep_item = PredefinedMenuItem::separator(app)?;
        let quit_item = MenuItem::with_id(app, "tray_quit", "退出折光", true, None::<&str>)?;
        let tray_menu = Menu::with_items(app, &[&toggle_item, &sep_item, &quit_item])?;
        let tray_icon = match app.default_window_icon().cloned() {
          Some(icon) => icon,
          None => tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?,
        };
        let _tray = TrayIconBuilder::with_id("main-tray")
          .icon(tray_icon)
          .menu(&tray_menu)
          .tooltip("折光 · AI 助手账号切换器")
          .show_menu_on_left_click(false)
          .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray_toggle" => SessionManager::toggle_main_window(app_handle),
            "tray_quit" => {
              QUIT_REQUESTED.store(true, Ordering::SeqCst);
              app_handle.exit(0);
            }
            _ => {}
          })
          .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
              button: MouseButton::Left,
              button_state: MouseButtonState::Up,
              ..
            } = event
            {
              SessionManager::toggle_main_window(tray.app_handle());
            }
          })
          .build(app)?;
        app.manage(TrayItems {
          toggle: toggle_item,
          quit: quit_item,
        });
        SessionManager::register_desktop_stop_shortcut(app.handle());

        let main_window_builder = tauri::window::WindowBuilder::new(app, "main")
          .title(APP_TITLE)
          .inner_size(1440.0, 900.0)
          .min_inner_size(1180.0, 700.0);
        #[cfg(target_os = "macos")]
        let main_window_builder = main_window_builder
          .title_bar_style(tauri::TitleBarStyle::Overlay)
          .hidden_title(true);
        #[cfg(windows)]
        let main_window_builder = main_window_builder.decorations(false);
        let main_window = main_window_builder.build()?;
        let initial_zoom = session_mgr.ui_zoom_factor();
        #[cfg(target_os = "macos")]
        platform::position_macos_traffic_lights(
          &main_window,
          20.0 * initial_zoom,
          28.0 * initial_zoom,
        );

        let manager_builder =
          tauri::webview::WebviewBuilder::new("manager", tauri::WebviewUrl::App("index.html".into()))
            .disable_drag_drop_handler()
            .on_navigation(|url| {
              url.scheme() == "tauri"
                || url.domain() == Some("tauri.localhost")
                || (cfg!(dev) && url.host_str() == Some("localhost"))
            });

        let _manager_wv = main_window.add_child(
          manager_builder,
          tauri::LogicalPosition::new(0.0, 0.0),
          tauri::LogicalSize::new(1240.0, 800.0),
        )?;
        #[cfg(windows)]
        platform::lock_windows_manager_webview_zoom(&_manager_wv, initial_zoom);
        #[cfg(not(windows))]
        let _ = _manager_wv.set_zoom(initial_zoom);

        let app_for_resize = app.handle().clone();
        let mgr_for_resize = Arc::clone(&session_mgr);
        main_window.on_window_event(move |event| match event {
          tauri::WindowEvent::Resized(_)
          | tauri::WindowEvent::Moved(_)
          | tauri::WindowEvent::ScaleFactorChanged { .. } => {
            #[cfg(target_os = "macos")]
            if let Some(win) = app_for_resize.get_window("main") {
              let z = mgr_for_resize.ui_zoom_factor();
              platform::position_macos_traffic_lights(&win, 20.0 * z, 28.0 * z);
            }
            let app_inner = app_for_resize.clone();
            let mgr_inner = Arc::clone(&mgr_for_resize);
            tauri::async_runtime::spawn(async move {
              mgr_inner.recompute_desktop_bounds(&app_inner).await;
            });
          }
          tauri::WindowEvent::Focused(focused) => {
            mgr_for_resize.set_main_window_focused(*focused);
            #[cfg(target_os = "macos")]
            if let Some(win) = app_for_resize.get_window("main") {
              let z = mgr_for_resize.ui_zoom_factor();
              platform::position_macos_traffic_lights(&win, 20.0 * z, 28.0 * z);
            }
            if *focused {
              let app_inner = app_for_resize.clone();
              let mgr_inner = Arc::clone(&mgr_for_resize);
              tauri::async_runtime::spawn(async move {
                mgr_inner.trigger_silent_sync(&app_inner, false).await;
                mgr_inner.trigger_cloud_pull_on_resume(&app_inner, 60_000);
              });
            }
          }
          tauri::WindowEvent::CloseRequested { api, .. } => {
            if !QUIT_REQUESTED.load(Ordering::SeqCst) && mgr_for_resize.minimize_to_tray_enabled() {
              api.prevent_close();
              mgr_for_resize.set_main_window_focused(false);
              if let Some(win) = app_for_resize.get_window("main") {
                let _ = win.hide();
              }
            }
          }
          _ => {}
        });
      }

      #[cfg(mobile)]
      {
        let _ = APP_TITLE;
        let mobile_wv = tauri::WebviewWindowBuilder::new(
          app,
          "manager",
          tauri::WebviewUrl::App("index.html".into()),
        )
        .build()?;
        #[cfg(target_os = "ios")]
        let _ = mobile_wv.set_zoom(session_mgr.ui_zoom_factor());
        let app_for_mobile = app.handle().clone();
        let mgr_for_mobile = Arc::clone(&session_mgr);
        mobile_wv.on_window_event(move |event| {
          if let tauri::WindowEvent::Focused(true) = event {
            mgr_for_mobile.trigger_cloud_pull_on_resume(&app_for_mobile, 60_000);
          }
        });
      }

      {
        use tauri::Emitter;
        use tauri_plugin_notification::NotificationExt;
        let app_notif = app.handle().clone();
        let mgr_notif = Arc::clone(&session_mgr);
        let _ = app.notification().on_action(move |performed| {
          if performed.action_id() == "dismiss" {
            return;
          }
          #[cfg(desktop)]
          if let Some(win) = app_notif.get_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
          }
          if let Some(notif_id) = performed.notification().map(|n| n.id()) {
            if let Some(target) = mgr_notif.take_notification_target(notif_id) {
              let _ = app_notif.emit("notification-open-target", &target);
            }
          }
        });
      }

      let app_for_boot = app.handle().clone();
      let mgr_for_boot = Arc::clone(&session_mgr);
      #[cfg(desktop)]
      if matches!(
        std::env::var("MAAM_PROTOCOL_SMOKE_TEST").as_deref(),
        Ok("1") | Ok("cue")
      ) {
        let app_smoke = app.handle().clone();
        let mgr_smoke = Arc::clone(&session_mgr);
        tauri::async_runtime::spawn(async move {
          mgr_smoke.run_protocol_smoke_test(&app_smoke).await;
        });
      }
      if site_adapters::has_server_configured() {
        let adapters_dir = app.path().app_data_dir()?;
        tauri::async_runtime::spawn(async move {
          site_adapters::sync_remote_adapters(adapters_dir).await;
        });
      }
      tauri::async_runtime::spawn(async move {
        mgr_for_boot.run_startup_tasks(&app_for_boot).await;
      });

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      prism_devices::prism_devices,
      hive_lark::hive_lark_write,
      hive_lark::hive_lark_list,
      cloud_lark::cloud_lark_search,
      cloud_lark::cloud_lark_tables,
      cloud_lark::cloud_lark_records,
      session_manager::muse_own_api_takeover::muse_own_api_takeover_preview,
      session_manager::muse_own_api_takeover::muse_own_api_takeover_grant,
      session_manager::muse_own_api_takeover::muse_own_api_takeover_execute,
      session_manager::muse_own_api_takeover::muse_own_api_takeover_cancel,
      session_manager::model_center::model_center_status,
      session_manager::model_center::model_center_ask,
      prism_library::prism_read_libraries,
      get_manager_state,
      select_provider,
      sync_push_seat_login_evidence,
      add_account,
      rename_account,
      test_account_proxy,
      check_account_exits,
      update_relay_proxy_settings,
      fetch_subscription_nodes,
      save_proxy_pool,
      rotate_account_proxy_session,
      delete_proxy_pool,
      test_proxy_pool,
      check_accounts_proxy_health,
      copy_account_cookie,
      import_account_cookies,
      start_cue_browser_login,
      import_cue_token_or_cookies,
      refresh_cue_account_status,
      sync_cue_agents,
      select_cue_agent,
      save_cue_custom_role,
      delete_cue_custom_role,
      logout_cue_account,
      start_xiaodou_qr_login,
      poll_xiaodou_qr_login,
      logout_xiaodou_account,
      start_dot_browser_login,
      cancel_dot_browser_login,
      complete_dot_oauth_callback,
      logout_dot_account,
      send_xiaodou_sms_code,
      login_xiaodou_sms_code,
      open_xiaodou_sso_login,
      check_xiaodou_login_status,
      cancel_cue_browser_waiting,
      reopen_hark_browser_login,
      cancel_hark_browser_waiting,
      send_cue_direct_message,
      clear_cue_direct_chat,
      set_account_lightweight_chat,
      prewarm_account,
      batch_set_lightweight_chat,
      send_direct_message,
      prism_advisor_cloud_policy,
      prism_advisor_cloud_policy_status,
      prism_daily_report,
      prism_ops_authority,
      prism_ops_takeover_view,
      prism_ops_report,
      prism_h49_work_order_preview,
      resolve_direct_approval,
      clear_direct_chat,
      cancel_direct_message,
      retry_direct_message,
      import_dot_original_image,
      export_chat_markdown,
      set_protocol_capture_enabled,
      export_protocol_capture,
      remove_account,
      reorder_accounts,
      reorder_providers,
      reorder_group_chats,
      reload_account,
      clear_account_data,
      reveal_downloaded_file,
      pick_download_directory,
      switch_account,
      set_modal_active,
      set_ui_zoom,
      set_desktop_drawer_open,
      set_desktop_left_pane_width,
      set_app_theme,
      set_app_language,
      open_official_site,
      resolve_uuid_conflict,
      dismiss_notice,
      trigger_quota_sync,
      update_app_settings,
      translate_text,
      test_reply_notification,
      switch_direct_chat_topic,
      delete_direct_chat_topic,
      save_prompt_template,
      delete_prompt_template,
      upsert_note,
      delete_note,
      export_note_markdown,
      set_ai_note_access,
      resolve_ai_note_action,
      undo_ai_note_action,
      add_custom_provider,
      delete_custom_provider,
      update_webdav_auto_sync,
      update_cloud_sync_config,
      export_cloud_sync_config_qr,
      import_cloud_sync_config_uri,
      select_group_chat,
      create_group_chat,
      update_group_chat,
      delete_group_chat,
      prepare_group_routes,
      send_group_message,
      retry_group_message,
      resolve_group_approval,
      load_cached_media,
      load_chat_history,
      find_group_messages_by_content,
      save_cached_media_to_downloads,
      sync_group_message_reply,
      clear_group_messages,
      start_group_new_topic,
      update_group_knowledge,
      update_group_persona_config,
      revoke_group_persona_config,
      append_group_shared_context,
      upsert_external_agent,
      delete_external_agent,
      fetch_openai_models,
      check_desktop_control_permissions,
      open_desktop_permission_settings,
      update_computer_use_settings,
      stop_desktop_control,
      resolve_desktop_approval,
      get_local_mcp_status,
      update_local_mcp_server,
      upsert_mcp_server,
      delete_mcp_server,
      test_mcp_server,
      pick_local_attachment_files,
      update_group_workflow,
      stop_group_relay,
      reset_group_thread_binding,
      get_site_adapters,
      save_site_adapter_overrides,
      reset_site_adapter_overrides,
      check_for_updates,
      download_and_install_update,
      get_community_qr,
      window_control,
      open_external_url,
      export_sync_bundle,
      import_sync_bundle,
      start_lan_sync_share,
      start_relay_sync_share,
      stop_lan_sync_share,
      pull_lan_sync_share,
      scan_sync_qr_code,
      test_webdav_sync,
      push_webdav_sync,
      pull_webdav_sync,
      test_cloud_sync,
      push_cloud_sync,
      pull_cloud_sync,
      self_hosted_sync_auth,
      set_team_non_sensitive_sync,
      self_hosted_sync_list_devices,
      self_hosted_sync_revoke_device,
      self_hosted_sync_logout,
      self_hosted_sync_pull_events_now,
      account_auth,
      account_refresh_profile,
      account_list_devices,
      account_revoke_device,
      account_logout,
      get_browser_bridge_status,
      update_browser_bridge_config,
      open_browser_extension_dir,
      get_im_channel_statuses,
      save_im_channel,
      delete_im_channel,
      start_wechat_ilink_qr_login,
      poll_wechat_ilink_qr_login,
      save_team_template,
      delete_team_template,
      save_role_methods,
      set_work_order_approval_scope,
      upsert_approval_grant,
      revoke_approval_grant,
      handoff_approval_grant,
      complete_approval_grant,
      reconcile_review_reply_ledger_2130,
      create_work_order,
      set_work_order_status,
      save_prism_member,
      delete_prism_member,
      save_home_todo,
      delete_home_todo,
      reorder_home_todos,
      submit_prism_decision,
      export_decision_report,
      create_decision_lab,
      manage_decision_cycle,
      resolve_prism_decision,
      update_work_order,
      delete_work_order,
      save_activity_prefs,
      sync_prism_projects,
      sync_prism_ops_status,
      sync_prism_real_link_probe,
      save_project_card_prefs,
      update_group_task_card_status,
      save_tool_registry_entry,
      delete_tool_registry_entry,
      run_registry_tool,
      save_gateway_upstream,
      delete_gateway_upstream,
      get_local_gateway_status,
      update_local_gateway_config,
      test_local_gateway_pool,
      team_login,
      team_logout,
      team_save_user,
      team_delete_user,
      team_set_team_mode,
      team_export_audit,
      save_calendar_event,
      delete_calendar_event,
      export_full_backup,
      import_backup,
      export_error_log,
      send_system_notification,
      get_storage_usage,
      list_group_files,
      delete_group_file,
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      if matches!(event, tauri::RunEvent::Exit) {
        #[cfg(desktop)]
        if let Some(mgr) = app_handle.try_state::<Arc<SessionManager>>() {
          mgr.shutdown_local_services();
        }
        extensions::on_app_exit();
        singbox_sidecar::shutdown_all();
      }
      #[cfg(target_os = "macos")]
      if let tauri::RunEvent::Reopen {
        has_visible_windows: false,
        ..
      } = event
      {
        if let Some(win) = app_handle.get_window("main") {
          let _ = win.unminimize();
          let _ = win.show();
          let _ = win.set_focus();
        }
      }
      #[cfg(mobile)]
      if let tauri::RunEvent::Resumed = event {
        if let Some(mgr) = app_handle.try_state::<Arc<SessionManager>>() {
          mgr.trigger_cloud_pull_on_resume(app_handle, 60_000);
        }
      }
      #[cfg(all(not(target_os = "macos"), not(mobile)))]
      let _ = app_handle;
    });
}

#[cfg(test)]
mod h49_isolated_preview_tests {
  //! 0721M: Mac 独立本地测试——临时目录直调同一 Rust 后端逻辑,
  //! 证明隔离编排可达(不启动/不替换任何生产实例;虚构快照非实物)。

  fn temp_root(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
      "h49-iso-test-{}-{}",
      tag,
      std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  #[test]
  fn non_isolated_order_rejected() {
    let dir = temp_root("gate");
    let r = super::h49_isolated_preview_core(
      &dir, "wo-real-001", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    );
    assert!(r.is_err(), "非 h49-iso- 在用工单号必须拒绝");
    assert!(r.err().unwrap().contains("h49-iso-"));
  }

  #[test]
  fn fictional_order_walks_a_then_b_then_boundary() {
    let dir = temp_root("pipeline");
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-001", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    )
    .expect("虚构工单必须执行不报错");
    assert_eq!(r["orderId"], "h49-iso-001");
    // A: authority_query 对虚构快照核权——Granted 才 verified
    assert_eq!(r["stages"]["takeover"]["status"], "verified");
    assert_eq!(r["stages"]["takeover"]["contract"], "authority_query");
    assert_eq!(r["stages"]["takeover"]["snapshot"], "fictional");
    // B: 预演契约必须真实产出 items(无论 disposition 如何都透传)
    assert_eq!(r["stages"]["approval"]["contract"], "preview_review_reply_pipeline");
    assert!(r["stages"]["approval"]["items"].as_array().map_or(false, |a| !a.is_empty()));
    // 预览边界: runner 未注入必须 boundary 不伪造
    assert_eq!(r["stages"]["preview"]["status"], "boundary");
    assert_eq!(r["stages"]["preview"]["reason"], "no_runner_wired");
    // D: runner.json 缺席→outbox 未到达
    assert_eq!(r["stages"]["outbox"]["status"], "not_reached");
    // 终态: 未验证绝不成功——boundary 即 blocked,不核销
    assert_eq!(r["status"], "blocked");
  }

  #[test]
  fn seal_store_lives_in_isolated_root() {
    let dir = temp_root("sealroot");
    let _ = super::h49_isolated_preview_core(
      &dir, "h49-iso-002", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    );
    // runner 缺席=boundary: iso 根连建都不建(零副作用边界)
    // 若在别处创建,只在传入的临时根下——在用 app_data_dir 不被触碰
    let iso = dir.join("prism-h49-isolated");
    if iso.exists() {
      assert!(iso.starts_with(&dir), "隔离根必须在传入的临时根下");
    }
  }

  // ── 0918M: runner 真接通验收——同版入口至进程/回读/错误路径 ──

  fn write_runner_cfg(dir: &std::path::Path, body: serde_json::Value) {
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    std::fs::write(iso.join("runner.json"), serde_json::to_string_pretty(&body).unwrap()).unwrap();
  }

  #[test]
  fn runner_wired_full_chain_seals_and_enqueues() {
    let dir = temp_root("wired");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"checks\":{\"fcntl\":\"ok\",\"ledger\":\"ok\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    // 同版入口→进程: op granted+verified(rc0+证据非空)
    assert_eq!(r["stages"]["preview"]["status"], "verified");
    assert_eq!(r["stages"]["preview"]["ops"][0]["authority"], "granted");
    assert_eq!(r["stages"]["preview"]["ops"][0]["status"], "verified");
    assert!(r["stages"]["preview"]["ops"][0]["evidenceBytes"].as_u64().unwrap() > 0);
    // 实际可达才入队→queued_for_replay
    assert_eq!(r["stages"]["outbox"]["status"], "queued_for_replay");
    // 持久化确认后核销
    assert_eq!(r["stages"]["receipt"]["status"], "sealed");
    assert_eq!(r["status"], "queued_for_replay");
    // 重放判重: 同单再跑=already_sealed 不重复入队
    let r2 = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).unwrap();
    assert_eq!(r2["stages"]["receipt"]["status"], "already_sealed");
  }

  #[test]
  fn mixed_authority_denial_never_releases_batch() {
    let dir = temp_root("mixed");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"ok\"}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [
        {"name": "op_ok", "argv": [stub.to_str().unwrap()], "capability": "review",
         "executor": "h49-iso-executor", "generation": 1, "login_group": "h49-iso-login"},
        {"name": "op_stale", "argv": [stub.to_str().unwrap()], "capability": "collection",
         "executor": "h49-iso-executor", "generation": 9, "login_group": "h49-iso-login"},
      ],
      "outbox": null,
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-901", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).unwrap();
    let ops = r["stages"]["preview"]["ops"].as_array().unwrap();
    // 单项核权明细: granted 项真实执行 verified,denied 项 blocked 未执行
    assert_eq!(ops[0]["authority"], "granted");
    assert_eq!(ops[0]["status"], "verified");
    assert_eq!(ops[1]["authority"], "denied");
    assert_eq!(ops[1]["reason"], "generation_stale");
    assert_eq!(ops[1]["status"], "blocked");
    // 混合驳回不整批放行: preview blocked,不入队不核销
    assert_eq!(r["stages"]["preview"]["status"], "blocked");
    assert_eq!(r["status"], "blocked");
    assert!(r["stages"]["receipt"].is_null(), "驳回不得核销");
  }

  #[test]
  fn runner_rc_nonzero_and_missing_outbox_hold_blocked() {
    let dir = temp_root("errpath");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    let bad = iso.join("bad-runner.sh");
    std::fs::write(&bad, "#!/bin/sh\necho err >&2\nexit 3\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&bad, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{"name": "review_check", "argv": [bad.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login"}],
      "outbox": null,
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-902", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).unwrap();
    // 错误路径: rc=3→failed+stderrHead,preview blocked,不核销
    assert_eq!(r["stages"]["preview"]["ops"][0]["status"], "failed");
    assert_eq!(r["stages"]["preview"]["ops"][0]["rc"], 3);
    assert_eq!(r["stages"]["preview"]["status"], "blocked");
    assert!(r["stages"]["receipt"].is_null());

    // outbox 未接入保持阻断(全 verified 但 not_wired)
    let dir2 = temp_root("nooutbox");
    let iso2 = dir2.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso2).unwrap();
    let ok = iso2.join("ok-runner.sh");
    std::fs::write(&ok, "#!/bin/sh\necho '{\"status\":\"ok\"}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&ok, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir2, serde_json::json!({
      "ops": [{"name": "review_check", "argv": [ok.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login"}],
      "outbox": null,
    }));
    let r2 = super::h49_isolated_preview_core(
      &dir2, "h49-iso-903", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).unwrap();
    assert_eq!(r2["stages"]["preview"]["status"], "verified");
    assert_eq!(r2["stages"]["outbox"]["status"], "not_wired");
    assert_eq!(r2["status"], "blocked");
    assert!(r2["stages"]["receipt"].is_null(), "未接入队列不得核销");
  }

  // 真实 D CLI 接通(node 在 PATH 才跑——CLI 独测不算接通,此例证 rust→CLI 链路)
  #[test]
  fn real_d_cli_enqueue_through_core() {
    if std::process::Command::new("node").arg("--version").output().is_err() {
      eprintln!("skip: node not on PATH");
      return;
    }
    let dir = temp_root("realcli");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // 真 D CLI 路径(仓库内)+隔离队列配置
    let cli = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .parent().unwrap()
      .join("scripts/h49-exec-queue-cli.mjs");
    if !cli.exists() {
      eprintln!("skip: d cli not in tree");
      return;
    }
    let key_file = iso.join("queue.key");
    std::fs::write(&key_file, "h49-iso-test-key-0918M").unwrap();
    let queue_cfg = iso.join("queue.config.json");
    std::fs::write(&queue_cfg, serde_json::to_string_pretty(&serde_json::json!({
      "pendingFile": iso.join("pending.json").to_str().unwrap(),
      "storeFile": iso.join("platform-store.json").to_str().unwrap(),
      "keyFile": key_file.to_str().unwrap(),
      "isolated": true, "allowTestFixture": true,
      "authorizeMode": "allow-isolated",
    })).unwrap()).unwrap();
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"ok\"}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{"name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login"}],
      "outbox": {"cli_argv": ["node", cli.to_str().unwrap()], "config": queue_cfg.to_str().unwrap()},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-910", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("real cli path must run");
    // rust→真 D CLI: enqueue 真实返回 queued/duplicate→queued_for_replay
    assert_eq!(r["stages"]["outbox"]["status"], "queued_for_replay",
      "stages: {}", serde_json::to_string_pretty(&r["stages"]).unwrap());
    assert!(r["stages"]["outbox"]["businessKey"].as_str().unwrap().contains("E-h49-iso-910"));
    assert_eq!(r["stages"]["receipt"]["status"], "sealed");
    // pending.json 真实存在——待回传已持久化(非仅目录可写)
    assert!(iso.join("pending.json").exists(), "队列文件必须真实落盘");
    // 回读: 文件内容无明文(加密信封)
    let raw = std::fs::read_to_string(iso.join("pending.json")).unwrap();
    assert!(!raw.contains("E-h49-iso-910") && !raw.contains("虚构工单"),
      "待回传落盘不得含明文");
  }
  #[test]
  fn audit_user_mixed_ok_false() {
    let dir = temp_root("mixed_ok_false");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"ok\",\"ok\":false}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "mixed_ok_false",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

  #[test]
  fn audit_user_pending_true() {
    let dir = temp_root("pending_true");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"pending\",\"ok\":true}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "pending_true",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

  #[test]
  fn audit_user_check_failed() {
    let dir = temp_root("check_failed");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"ok\",\"checks\":{\"ledger\":\"failed\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "check_failed",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

  #[test]
  fn audit_user_enqueue_false() {
    let dir = temp_root("enqueue_false");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"checks\":{\"ledger\":\"ok\",\"fcntl\":\"ok\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":false,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "enqueue_false",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }


  #[test]
  fn audit_user_business_failure() {
    let dir = temp_root("qa0");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"status\":\"failed\",\"reason\":\"collection_incomplete\"}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "business_failure",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

  #[test]
  fn audit_user_unstructured_output() {
    let dir = temp_root("qa1");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho pending\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-900\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "unstructured_output",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

  #[test]
  fn audit_user_outbox_wrong_business_key() {
    let dir = temp_root("qa2");
    let iso = dir.join("prism-h49-isolated");
    std::fs::create_dir_all(&iso).unwrap();
    // stub runner: 输出只读证据文本(模拟 review_entry --check)
    let stub = iso.join("stub-runner.sh");
    std::fs::write(&stub, "#!/bin/sh\necho '{\"checks\":{\"fcntl\":\"ok\",\"ledger\":\"ok\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    // stub outbox CLI: 输出 queued JSON(模拟真实入队响应)
    let cli = iso.join("stub-cli.sh");
    std::fs::write(&cli, "#!/bin/sh\necho '{\"ok\":true,\"command\":\"enqueue\",\"result\":{\"status\":\"queued\",\"businessKey\":\"execution-event|E-h49-iso-OTHER\"}}'\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_runner_cfg(&dir, serde_json::json!({
      "ops": [{
        "name": "review_check", "argv": [stub.to_str().unwrap()],
        "capability": "review", "executor": "h49-iso-executor",
        "generation": 1, "login_group": "h49-iso-login",
      }],
      "outbox": {"cli_argv": [cli.to_str().unwrap()], "config": "/tmp/h49-iso-queue.config.json"},
    }));
    let r = super::h49_isolated_preview_core(
      &dir, "h49-iso-900", "store-fiction-a",
      Some("douyin-fiction"), "review", "review_preview",
    ).expect("wired runner must execute");
    let status = r["status"].as_str().unwrap_or("-");
    eprintln!("AUDIT {} status={} preview={} receipt={}", "outbox_wrong_business_key",status,r["stages"]["preview"]["status"],r["stages"]["receipt"]["status"]);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(status, "blocked", "异常结果必须阻断，不能核销");
  }

}

