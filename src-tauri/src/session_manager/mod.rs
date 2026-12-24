use crate::group_transport;
use crate::group_transport::ResolvedMemberTransport;
use crate::note_agent;
use crate::platform::{self, current_platform_name, ProxyTestResult};
use crate::providers::{
  all_provider_infos, classify_top_level_url, is_verified_callback_origin, resolve_provider,
  NavigationDecision, ProviderId, ProviderInfo, ProviderSpec,
};
#[cfg(desktop)]
use crate::site_adapters::SiteAdapterConfig;
use crate::site_adapters::{self, SiteAdaptersSnapshot};
use crate::storage::GroupChatMessage;
use crate::storage::GroupThreadBinding;
#[cfg(desktop)]
use crate::storage::DirectApprovalOption;
use crate::storage::{
  base_account_key, cue_role_uid_from_key, detect_conflicts, format_cue_role_uuid,
  load_or_migrate_store, normalize_idle_reclaim_mins, normalize_max_warm_desktop_views,
  normalize_reply_sound_preset, normalize_ui_zoom_percent, normalize_uuid, now_ms,
  parse_cue_role_uuid, AccountKey, AccountRecord, AccountStorage, AccountsStoreFile,
  AiNoteActionKind, AiNoteActionRecord, AiNoteActionStatus, AppSettings, ApprovalCallContext,
  AuthState, CloudSyncProvider, ConflictItem, CueDirectChatRecord, CustomProviderRecord,
  DirectApprovalRequest, DirectChatTopic, ExternalAgentKind, ExternalAgentRecord, GroupAttachment,
  GroupChatRecord, GroupMediaAttachment, GroupMemberRole, GroupPersonaConfig, GroupRelayTemplate,
  GroupRelayTemplateStep, GroupReplyStatus, GroupReplyTask, GroupSharedSkill, GroupTaskCard,
  GroupTaskCardStatus, GroupTaskKind, GroupWorkflowMode, MAX_GROUP_RELAY_HOPS, MessageWrites,
  NoteRecord, PromptTemplate, ProxyPool, QuotaDetail, SubscriptionNode, TaskDeliverable,
};
#[cfg_attr(not(desktop), allow(unused_imports))]
use serde::{Deserialize, Serialize};
#[cfg(desktop)]
use std::collections::VecDeque;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;
use url::Url;
use uuid::Uuid;

pub const APP_TITLE: &str = "折光";
const MAX_GROUP_MEMBERS: usize = 30;
const BROWSER_LOGIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);
const REVIEW_INLINE_CHAR_LIMIT: usize = 1200;
const REVIEW_FALLBACK_CHAR_LIMIT: usize = 4500;
#[cfg_attr(not(desktop), allow(dead_code))]
const AUTO_ROUTE_STICKY_MAX_USED_PCT: u8 = 85;
#[cfg_attr(not(desktop), allow(dead_code))]
const AUTO_ROUTE_COOLDOWN_MS: u64 = 120_000;
const LEFT_PANE_WIDTH: f64 = 340.0;
#[cfg_attr(not(desktop), allow(dead_code))]
const DESKTOP_WEBVIEW_TOP_OFFSET: f64 = 52.0;
#[cfg(desktop)]
const DESKTOP_RIGHT_DRAWER_WIDTH: f64 = 258.0;
#[cfg(desktop)]
const GROUP_MAX_CONCURRENT_WORKERS: usize = 6;
#[cfg(desktop)]
const MAX_CONCURRENT_PREWARMS: usize = 3;


#[cfg(desktop)]
mod desktop_load;
mod webview_scripts;
use webview_scripts::*;

mod accounts_proxy;
mod account_exits;
pub(crate) use account_exits::ExitStatus;
mod auth_providers;
mod bridges_im;
mod cloud_sync;
pub(crate) mod project_sync;
pub(crate) mod ops_status_sync;
pub(crate) mod real_link_probe;
mod direct_chat;
mod business_report;
mod ops_report;
pub(crate) mod ops_schedule;
pub(crate) mod model_center;
pub(crate) mod muse_own_api_takeover;
#[cfg(has_local_extensions)]
pub(crate) use direct_chat::ResolvedBrainTarget;
mod enterprise;
pub use enterprise::{GroupFileEntry, StorageUsage};
mod approval;
mod group_chat;
mod decisions;
mod decision_cycle;
mod prism_dispatch;
mod group_execution;
mod media_cache;
mod notes_desktop_tools;
mod prism_team;
mod team_accounts;
mod webview_lifecycle;

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPageError {
  pub provider_id: ProviderId,
  pub uuid: String,
  pub message: String,
}

#[cfg(desktop)]
#[cfg_attr(not(has_local_extensions), allow(dead_code))]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWebviewRectSpec {
  pub provider_id: String,
  pub uuid: String,
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagerSnapshot {
  pub platform: &'static str,
  pub providers: Vec<ProviderInfo>,
  pub accounts: Vec<AccountRecord>,
  pub selected_provider_id: ProviderId,
  pub active_account: Option<AccountKey>,
  pub switching_account: Option<AccountKey>,
  pub warm_accounts: Vec<AccountKey>,
  pub last_committed: Option<AccountKey>,
  pub pending_cleanup: Vec<AccountKey>,
  pub conflicts: Vec<ConflictItem>,
  pub notice: Option<String>,
  pub modal_active: bool,
  pub settings: AppSettings,
  pub global_shortcut_active: bool,
  pub global_shortcut_error: Option<String>,
  pub group_chats: Vec<GroupChatRecord>,
  pub history_starts: HashMap<String, usize>,
  pub active_group_id: Option<String>,
  pub external_agents: Vec<ExternalAgentRecord>,
  pub cue_direct_chats: Vec<CueDirectChatRecord>,
  pub proxy_pools: Vec<ProxyPool>,
  pub account_errors: Vec<AccountPageError>,
  pub cue_browser_waiting_uuid: Option<String>,
  pub hark_browser_waiting_uuid: Option<String>,
  #[serde(default)]
  pub dot_browser_waiting_uuid: Option<String>,
  #[serde(default)]
  pub dot_oauth_authorize_url: Option<String>,
  pub official_relay_url: Option<String>,
  pub official_server_url: Option<String>,
  #[serde(default)]
  pub protocol_capture_enabled: bool,
  #[serde(default)]
  pub custom_providers: Vec<CustomProviderRecord>,
  #[serde(default)]
  pub prompt_templates: Vec<PromptTemplate>,
  #[serde(default)]
  pub notes: Vec<NoteRecord>,
  #[serde(default)]
  pub self_hosted_sync_status: crate::self_hosted_sync::SelfHostedSyncStatus,
  #[serde(default)]
  pub local_device_id: String,
  #[serde(default)]
  pub local_device_name: String,
  #[serde(default)]
  pub remote_hosts: Vec<crate::storage::RemoteHostPresence>,
  #[serde(default)]
  pub remote_control_sync_allowed: bool,
  #[serde(default)]
  pub cloud_account: crate::storage::CloudAccountSnapshot,
  #[serde(default)]
  pub team_templates: Vec<crate::storage::TeamTemplate>,
  #[serde(default)]
  pub role_methods: Vec<crate::storage::RoleMethod>,
  #[serde(default)]
  pub work_orders: Vec<crate::storage::WorkOrder>,
  #[serde(default)]
  pub tool_registry: Vec<crate::storage::ToolRegistryEntry>,
  #[serde(default)]
  pub gateway_upstreams: Vec<crate::storage::GatewayUpstream>,
  /// Team accounts (never contains password hashes).
  #[serde(default)]
  pub team_users: Vec<crate::team_accounts::TeamUserSnapshot>,
  /// Current team session; null in single-user mode / before login.
  #[serde(default)]
  pub team_session: Option<crate::team_accounts::TeamSessionSnapshot>,
  #[serde(default)]
  pub team_audit: Vec<crate::storage::TeamAuditEntry>,
  /// Preset position table （岗位） for pickers / permission display.
  #[serde(default)]
  pub team_positions: Vec<crate::team_accounts::TeamPositionDef>,
  #[serde(default)]
  pub prism_members: Vec<crate::storage::PrismMember>,
  #[serde(default)]
  pub decisions: Vec<crate::storage::DecisionRecord>,
    #[serde(default)]
    pub approval_grants: Vec<crate::storage::ApprovalGrant>,
    #[serde(default)]
    pub approval_actions: Vec<crate::storage::ApprovalActionRecord>,
    #[serde(default)]
    pub approval_events: Vec<crate::storage::ApprovalEvent>,
  pub home_todos: Vec<crate::storage::HomeTodo>,
  #[serde(default)]
  pub calendar_events: Vec<crate::storage::CalendarEvent>,
  #[serde(default)]
  pub activity_prefs: crate::storage::ActivityPrefs,
  #[serde(default)]
  pub project_card_prefs: crate::storage::ProjectCardPrefs,
  /// H46 团队非敏感同步：远端执行端的席位目录与原执行端在线判定。
  #[serde(default)]
  pub team_seat_directory: Vec<crate::team_sync::TeamSeatView>,
  /// 经信封认证的远端登录证据事件收件箱(证据 JSON 数组;前端幂等合并后可持续截断)。
  #[serde(default)]
  pub seat_login_evidence_inbox: Vec<serde_json::Value>,
  #[serde(default)]
  pub team_non_sensitive_sync: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyPoolNodeTestResult {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub node_id: Option<String>,
  pub proxy: String,
  pub ok: bool,
  pub latency_ms: u64,
  pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProxyHealthResult {
  pub provider_id: ProviderId,
  pub uuid: String,
  pub configured: bool,
  pub ok: bool,
  pub latency_ms: Option<u64>,
  pub message: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub route_label: Option<String>,
}

#[cfg(desktop)]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadNoticeEvent {
  pub id: u64,
  pub filename: String,
  pub status: &'static str,
  pub error: Option<String>,
}

#[cfg(desktop)]
struct WarmDesktopEntry {
  account_key: AccountKey,
  view_instance_id: u64,
  webview_label: String,
  popup_label: Option<String>,
  paint_ready: bool,
  readiness: tokio::sync::watch::Sender<Result<bool, String>>,
  staged_painted: bool,
  navigation_reached: bool,
  load_gen: Arc<AtomicU64>,
  last_url: Option<Url>,
  captured_identity_hint: Option<String>,
  watcher_running: bool,
  probe_notify: Arc<tokio::sync::Notify>,
  last_used_ms: u64,
  alive_flag: Arc<AtomicBool>,
  suspended: Arc<AtomicBool>,
}

struct ActiveSessionSlot {
  account_key: AccountKey,
  view_instance_id: u64,
  #[cfg_attr(desktop, allow(dead_code))]
  switch_seq: u64,
  committed: bool,
}

#[cfg_attr(not(desktop), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AccountQuotaEval {
  depleted: bool,
  sticky_ok: bool,
  tier: u8,
  effective_used_pct: u8,
}

#[cfg_attr(not(desktop), allow(dead_code))]
fn is_quota_value_depleted(val: &str) -> bool {
  val.contains("用尽")
    || val.contains("耗尽")
    || val.contains("DEPLETED")
    || val.contains("剩余 0")
    || val.contains("剩余0")
}

#[cfg_attr(not(desktop), allow(dead_code))]
fn is_quota_value_low(val: &str) -> bool {
  val.contains("偏低") || val.contains("LOW")
}

#[cfg_attr(not(desktop), allow(dead_code))]
fn evaluate_account_quota(acc: &AccountRecord) -> AccountQuotaEval {
  if let Some(d) = &acc.quota_detail {
    let plan_used = d.plan_used_percent.map(|p| p.min(100));
    let plan_val = d.plan_value.as_str();
    let plan_depleted = plan_used.is_some_and(|p| p >= 100) || is_quota_value_depleted(plan_val);
    let plan_low = !plan_depleted
      && (plan_used.is_some_and(|p| p >= AUTO_ROUTE_STICKY_MAX_USED_PCT)
        || is_quota_value_low(plan_val));

    let has_extra = d.extra_label.is_some()
      || d.extra_value.is_some()
      || d.extra_used_percent.is_some();
    let extra_used = d.extra_used_percent.map(|p| p.min(100));
    let extra_val = d.extra_value.as_deref().unwrap_or("");
    let extra_depleted = has_extra
      && (extra_used.is_some_and(|p| p >= 100) || is_quota_value_depleted(extra_val));
    let extra_low = has_extra
      && !extra_depleted
      && (extra_used.is_some_and(|p| p >= AUTO_ROUTE_STICKY_MAX_USED_PCT)
        || is_quota_value_low(extra_val));
    let extra_is_cap = d.extra_label.as_deref().is_some_and(|lbl| {
      let lower = lbl.to_ascii_lowercase();
      lbl.contains('月')
        || lbl.contains('周')
        || lower.contains("monthly")
        || lower.contains("weekly")
    });

    if extra_is_cap {
      if plan_depleted || extra_depleted {
        return AccountQuotaEval {
          depleted: true,
          sticky_ok: false,
          tier: 4,
          effective_used_pct: 100,
        };
      }
      let effective_used_pct = plan_used.unwrap_or(0).max(extra_used.unwrap_or(0));
      let low = plan_low || extra_low;
      return AccountQuotaEval {
        depleted: false,
        sticky_ok: !low,
        tier: if low { 1 } else { 0 },
        effective_used_pct,
      };
    }

    if plan_depleted {
      if !has_extra || extra_depleted {
        return AccountQuotaEval {
          depleted: true,
          sticky_ok: false,
          tier: 4,
          effective_used_pct: 100,
        };
      }
      return AccountQuotaEval {
        depleted: false,
        sticky_ok: !extra_low,
        tier: if extra_low { 2 } else { 1 },
        effective_used_pct: extra_used.unwrap_or(if extra_low { 90 } else { 50 }),
      };
    }

    let sticky_ok = !plan_low;
    let effective_used_pct = plan_used.unwrap_or(if plan_low { 90 } else { 50 });
    return AccountQuotaEval {
      depleted: false,
      sticky_ok,
      tier: if plan_low { 1 } else { 0 },
      effective_used_pct,
    };
  }

  if let Some(rem) = acc.quota_percent {
    let used = 100u8.saturating_sub(rem.min(100));
    if used >= 100 || acc.quota_text.as_deref().is_some_and(is_quota_value_depleted) {
      return AccountQuotaEval {
        depleted: true,
        sticky_ok: false,
        tier: 4,
        effective_used_pct: 100,
      };
    }
    let low = used >= AUTO_ROUTE_STICKY_MAX_USED_PCT
      || acc.quota_text.as_deref().is_some_and(is_quota_value_low);
    return AccountQuotaEval {
      depleted: false,
      sticky_ok: !low,
      tier: if low { 1 } else { 0 },
      effective_used_pct: used,
    };
  }

  if let Some(txt) = acc.quota_text.as_deref() {
    if is_quota_value_depleted(txt) {
      return AccountQuotaEval {
        depleted: true,
        sticky_ok: false,
        tier: 4,
        effective_used_pct: 100,
      };
    }
    if is_quota_value_low(txt) {
      return AccountQuotaEval {
        depleted: false,
        sticky_ok: false,
        tier: 1,
        effective_used_pct: 90,
      };
    }
  }

  AccountQuotaEval {
    depleted: false,
    sticky_ok: true,
    tier: 3,
    effective_used_pct: 50,
  }
}

impl InnerState {
  fn select_active_group(&mut self, next: Option<String>) {
    if self.active_group_id != next {
      if let Some(id) = &self.active_group_id {
        crate::protocol_muse::discard_group_standby(id);
      }
      self.group_route_warm_ms.clear();
      self.active_group_id = next;
    }
  }

  pub(crate) fn persist(&mut self) -> Result<(), String> {
    self.storage.save(&mut self.store, MessageWrites::All)
  }

  pub(crate) fn persist_metadata(&mut self) -> Result<(), String> {
    self.storage.save(&mut self.store, MessageWrites::Unchanged)
  }

  fn persist_message(&mut self, id: &str) -> Result<(), String> {
    self.storage.save(&mut self.store, MessageWrites::Only(id))
  }

  fn persist_or_notify(&mut self, changes: MessageWrites<'_>) {
    if let Err(error) = self.storage.save(&mut self.store, changes) {
      self.notice = Some(error);
    }
  }
}

pub(crate) struct InnerState {
  storage: AccountStorage,
  pub(crate) app_data_dir: PathBuf,
  pub(crate) store: AccountsStoreFile,
  conflicts: Vec<ConflictItem>,
  selected_provider_id: ProviderId,
  active_slot: Option<ActiveSessionSlot>,
  last_active_per_provider: HashMap<ProviderId, AccountKey>,
  #[cfg(desktop)]
  warm_pool: HashMap<AccountKey, WarmDesktopEntry>,
  #[cfg(desktop)]
  prewarm_failed: HashSet<AccountKey>,
  #[cfg(desktop)]
  cookie_checked_at: HashMap<AccountKey, u64>,
  #[cfg(desktop)]
  in_flight_group_members: HashMap<AccountKey, usize>,
  in_flight_protocol_muse: HashMap<AccountKey, usize>,
  recent_muse_activity_ms: HashMap<AccountKey, u64>,
  group_route_warm_ms: HashMap<AccountKey, u64>,
  group_context_synced: HashMap<(String, AccountKey), (u64, u64)>,
  group_member_context_ids: HashMap<(String, AccountKey), HashSet<String>>,
  group_member_locks: HashMap<AccountKey, Arc<tokio::sync::Mutex<()>>>,
  group_commander_locks: HashMap<(String, String), std::sync::Weak<tokio::sync::Mutex<()>>>,
  #[cfg_attr(not(desktop), allow(dead_code))]
  group_channel_last_account: HashMap<(String, ProviderId), AccountKey>,
  #[cfg_attr(not(desktop), allow(dead_code))]
  account_last_assigned_ms: HashMap<AccountKey, u64>,
  #[cfg_attr(not(desktop), allow(dead_code))]
  account_cooldown_until_ms: HashMap<AccountKey, u64>,
  account_page_errors: HashMap<AccountKey, String>,
  cookie_identity_hints: HashMap<AccountKey, String>,
  recent_synced_cookie_keys: HashMap<AccountKey, u64>,
  cue_browser_waiting_uuid: Option<String>,
  hark_browser_waiting_uuid: Option<String>,
  dot_browser_waiting_uuid: Option<String>,
  dot_oauth_authorize_url: Option<String>,
  xiaodou_pending_clear: HashSet<AccountKey>,
  xiaodou_sms_pre_cookies: HashMap<String, Vec<platform::ImportedCookieSpec>>,
  pub(crate) notice: Option<String>,
  modal_active: bool,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_drawer_open: bool,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_left_pane_width: f64,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_top_offset: f64,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_right_inset: f64,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_bottom_inset: f64,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_css_zoom_x: f64,
  #[cfg_attr(not(desktop), allow(dead_code))]
  desktop_css_zoom_y: f64,
  #[cfg(desktop)]
  #[cfg_attr(not(has_local_extensions), allow(dead_code))]
  desktop_extra_webviews: Vec<(AccountKey, f64, f64, f64, f64)>,
  #[cfg(desktop)]
  #[cfg_attr(not(has_local_extensions), allow(dead_code))]
  desktop_extra_blocked: bool,
  global_shortcut_active: bool,
  global_shortcut_error: Option<String>,
  active_group_id: Option<String>,
  lan_sync_cancel: Option<tokio::sync::oneshot::Sender<()>>,
  active_relay_drop: Option<crate::sync_bundle::ActiveRelayDrop>,
  pending_open_urls: HashMap<AccountKey, String>,
  protocol_capture_enabled: bool,
  self_hosted_sync_status: crate::self_hosted_sync::SelfHostedSyncStatus,
  pub(crate) remote_hosts: HashMap<String, crate::storage::RemoteHostPresence>,
  pub(crate) remote_seat_directory: Vec<crate::team_sync::SeatDirectoryEntry>,
  /// 跨设备登录证据收件箱：仅经信封认证的远端证据事件落地此处,随快照暴露给前端台账合并。
  pub(crate) remote_seat_login_evidence: Vec<serde_json::Value>,
  last_direct_stream_push_ms: HashMap<String, u64>,
  /// Logged-in team user id (team mode only; None = single-user or
  /// not yet logged in). In-memory only: restart requires re-login.
  pub(crate) current_team_user_id: Option<String>,
  /// Device token from a successful team-server login, kept in memory
  /// only so an admin can mirror member creation to the server during
  /// this session. Never persisted, never exposed in the snapshot.
  pub(crate) current_team_server_token: Option<String>,
  /// R2-02: canonical paths the signed-in user explicitly chose via
  /// the native file picker, bound to the actor key with an expiry.
  /// Only these may be signed as local-path attachment markers; a
  /// forged empty-dataBase64 localPath in IPC is rejected. Consumed
  /// on use. In-memory only.
  pub(crate) picked_attachment_paths: HashMap<String, (String, u64)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMediaPayload {
  pub filename: String,
  pub mime_type: String,
  pub size_bytes: u64,
  pub data_base64: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub text_content: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProtocolCaptureResponse {
  pub filename: String,
  pub saved_path: Option<String>,
  pub app_data_path: String,
  pub download_id: Option<u64>,
  pub entry_count: usize,
  pub script_hint_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSyncBundleResponse {
  pub snapshot: ManagerSnapshot,
  pub summary: crate::sync_bundle::SyncImportSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportChatMarkdownResponse {
  pub filename: String,
  pub saved_path: Option<String>,
  pub download_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanQrResult {
  pub content: String,
  pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XiaodouQrStartResult {
  pub token: String,
  pub qr_data_url: String,
  pub expire_time: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XiaodouQrPollResult {
  pub status: String,
  pub message: Option<String>,
  pub snapshot: Option<ManagerSnapshot>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XiaodouSmsSendResponse {
  pub retry_after_secs: u64,
  pub message: String,
}

#[cfg(any(desktop, target_os = "android"))]
type CueLoginWaiter = tokio::sync::oneshot::Sender<Result<ManagerSnapshot, String>>;

#[cfg(any(desktop, target_os = "android"))]
struct PendingCueLogin {
  uuid: String,
  expires_at: std::time::Instant,
  waiter: CueLoginWaiter,
}

#[cfg(any(desktop, target_os = "android"))]
#[derive(Default)]
struct PendingCueLoginState {
  nonces: HashMap<String, PendingCueLogin>,
}

struct PendingHarkLogin {
  uuid: String,
  verifier: String,
  region: Option<String>,
  expires_at: std::time::Instant,
  #[cfg(any(desktop, target_os = "android"))]
  browser_url: String,
}

#[derive(Default)]
struct PendingHarkLoginState {
  nonces: HashMap<String, PendingHarkLogin>,
  #[cfg(mobile)]
  last_browser_open: Option<(String, u64)>,
}

impl PendingHarkLoginState {
  fn register(
    &mut self,
    uuid: &str,
    started: crate::protocol_hark::HarkSocialOAuthStart,
  ) -> (String, String) {
    let now = std::time::Instant::now();
    self.nonces.retain(|_, pending| pending.uuid != uuid && pending.expires_at > now);
    self.nonces.insert(
      started.pkce.nonce.clone(),
      PendingHarkLogin {
        uuid: uuid.to_string(),
        verifier: started.pkce.verifier,
        region: started.region,
        expires_at: now + BROWSER_LOGIN_TIMEOUT,
        #[cfg(any(desktop, target_os = "android"))]
        browser_url: started.browser_url.clone(),
      },
    );
    (started.pkce.nonce, started.browser_url)
  }

  #[cfg(any(desktop, target_os = "android"))]
  fn browser_url(&self, uuid: &str) -> Option<String> {
    let now = std::time::Instant::now();
    self.nonces.values()
      .find(|pending| pending.uuid == uuid && pending.expires_at > now)
      .map(|pending| pending.browser_url.clone())
  }
}

struct DotOAuthPending {
  uuid: String,
  state: String,
  code_verifier: String,
  redirect_uri: String,
  #[allow(dead_code)]
  auth_url: String,
  cancel_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

const MAX_PROTOCOL_AUTO_APPROVALS: usize = 24;

fn merge_protocol_reply_text(base: &str, incoming: &str) -> String {
  if base.trim().is_empty() {
    incoming.to_string()
  } else if incoming.trim().is_empty() {
    base.to_string()
  } else if incoming.starts_with(base) {
    incoming.to_string()
  } else {
    format!("{}\n\n{}", base.trim_end(), incoming)
  }
}

fn contains_ascii_word_phrase(haystack_lower: &str, phrase: &str) -> bool {
  let bytes = haystack_lower.as_bytes();
  let mut offset = 0usize;
  while let Some(pos) = haystack_lower[offset..].find(phrase) {
    let start = offset + pos;
    let end = start + phrase.len();
    let before_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
    let after_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
    if before_ok && after_ok {
      return true;
    }
    offset = start + 1;
  }
  false
}

fn is_dangerous_protocol_approval(approval: &DirectApprovalRequest) -> bool {
  if approval
    .options
    .iter()
    .any(|o| o.decision.trim_start().starts_with('{') || o.decision.contains("secretId"))
  {
    return true;
  }
  let hint = approval.display_hint.as_deref().unwrap_or("");
  let combined = format!("{} {}", approval.summary, hint);
  let cjk_terms = [
    "删除",
    "移除",
    "注销",
    "清空",
    "退出登录",
    "退出账户",
    "确认退出",
    "支付",
    "付款",
    "购买",
    "订阅",
    "充值",
    "转账",
    "密码",
    "更改邮箱",
    "停用",
    "封禁",
    "银行卡",
    "信用卡",
  ];
  if cjk_terms.iter().any(|t| combined.contains(t)) {
    return true;
  }
  let lower = combined.to_ascii_lowercase();
  let ascii_terms = [
    "delete",
    "remove",
    "logout",
    "log out",
    "sign out",
    "payment",
    "purchase",
    "billing",
    "checkout",
    "subscribe",
    "charge",
    "transfer",
    "password",
    "deactivate",
    "reset account",
    "cardfill",
    "card_fill",
    "credit card",
    "credential",
    "oauth_revoke",
    "account_delete",
    "rm -rf",
    "format_disk",
  ];
  ascii_terms
    .iter()
    .any(|t| contains_ascii_word_phrase(&lower, t))
}

pub(super) fn is_negative_approval_decision(raw: &str) -> bool {
  let clean = raw.trim();
  if clean.is_empty() {
    return false;
  }
  let low = clean.to_ascii_lowercase();
  low.contains("deny")
    || low.contains("reject")
    || low.contains("cancel")
    || low.contains("decline")
    || low.contains("block")
    || low.contains("refuse")
    || clean.contains("拒绝")
    || clean.contains("取消")
    || clean.contains("不允许")
    || clean.contains("不批准")
}

fn pick_protocol_auto_approve_decision(
  provider_id: &ProviderId,
  approval: &DirectApprovalRequest,
) -> Option<String> {
  if is_dangerous_protocol_approval(approval) {
    return None;
  }
  if !(provider_id.is_muse() || provider_id.is_hark()) {
    return None;
  }
  crate::approval_policy::single_use_decision(approval)
}

fn pick_muse_auto_approve_decision(approval: &DirectApprovalRequest) -> Option<String> {
  pick_protocol_auto_approve_decision(&ProviderId::muse(), approval)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn auto_resolve_protocol_approvals(
  provider_id: &ProviderId,
  proxy_url: Option<&Url>,
  cookie_header: &str,
  bound_thread_url: Option<&str>,
  auto_approve_flag: &AtomicBool,
  allow_auto_approve: bool,
  initial_outcome: crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
    scoped_approval: Option<(&SessionManager, &ApprovalCallContext)>,
) -> crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply> {
  if !allow_auto_approve || !(provider_id.is_muse() || provider_id.is_hark()) {
    return initial_outcome;
  }
  let mut base_text = String::new();
  let mut last_thread_url = bound_thread_url.map(ToString::to_string);
  let mut seen_ids = HashSet::new();
  let mut rounds = 0usize;
  let mut outcome = initial_outcome;

  while let crate::protocol_client::ProtocolOutcome::NeedsApproval {
    partial_text,
    thread_url,
    approval,
  } = outcome
  {
    base_text = merge_protocol_reply_text(&base_text, &partial_text);
    if let Some(u) = thread_url {
      last_thread_url = Some(u);
    }
    if !auto_approve_flag.load(Ordering::SeqCst)
      || rounds >= MAX_PROTOCOL_AUTO_APPROVALS
      || approval.approval_id.trim().is_empty()
      || !seen_ids.insert(approval.approval_id.clone())
    {
      return crate::protocol_client::ProtocolOutcome::NeedsApproval {
        partial_text: base_text,
        thread_url: last_thread_url,
        approval,
      };
    }
        let picked = if let Some((mgr, context)) = scoped_approval {
            if !provider_id.is_muse() {
                None
            } else {
                match mgr
                    .reserve_scoped_protocol_decision(context, &approval)
                    .await
                {
                    approval::ScopedApprovalAttempt::Allow {
                        decision,
                        action_key,
                    } => Some((decision, Some(action_key))),
                    approval::ScopedApprovalAttempt::Hold => None,
                }
            }
        } else {
            pick_protocol_auto_approve_decision(provider_id, &approval)
                .map(|decision| (decision, None))
        };
        let Some((decision, action_key)) = picked else {
      return crate::protocol_client::ProtocolOutcome::NeedsApproval {
        partial_text: base_text,
        thread_url: last_thread_url,
        approval,
      };
    };
    rounds += 1;
    eprintln!(
      "[protocol-auto-approve] {:?} round={} aid={} decision={}",
      provider_id, rounds, approval.approval_id, decision
    );

    let (step_tx, step_handle) = if let Some(ref outer_tx) = progress_tx {
      let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
      let outer = outer_tx.clone();
      let base_snapshot = base_text.clone();
      let handle = tauri::async_runtime::spawn(async move {
        while let Some(chunk) = rx.recv().await {
          let _ = outer.send(merge_protocol_reply_text(&base_snapshot, &chunk));
        }
      });
      (Some(tx), Some(handle))
    } else {
      (None, None)
    };

        // A controlled auto attempt was authorized at reserve time only.
        // Re-validate it right before the protocol submit: revocation,
        // completion, expiry or a cross-device terminal write in between must
        // pause this controlled action for recheck instead of sending an
        // unledgered decision.
        if let (Some((mgr, _)), Some(ref key)) = (scoped_approval, action_key.as_ref()) {
            let still_authorized = {
                let locked = mgr.inner.lock().await;
                crate::approval_policy::captured_attempt_still_authorized(
                    &locked.store.approval_actions,
                    &locked.store.approval_grants,
                    &locked.store.work_orders,
                    key,
                    now_ms(),
                )
            };
            if !still_authorized {
                return crate::protocol_client::ProtocolOutcome::NeedsApproval {
                    partial_text: base_text,
                    thread_url: last_thread_url,
                    approval,
                };
            }
        }

        let mut decision_report = None;
    let next_outcome = if provider_id.is_muse() {
            let (outcome, report) =
                crate::protocol_muse::resolve_approval_and_resume_in_session_reporting(
                    proxy_url,
                    cookie_header,
                    approval.conversation_id.as_deref(),
                    &approval.approval_id,
                    &decision,
                    approval.message_revision,
                    approval.allow_always_scope.as_deref(),
                    Some(&seen_ids),
                    step_tx,
                )
                .await;
            decision_report = report;
            outcome
    } else {
      let cid = approval
        .conversation_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(ToString::to_string)
        .or_else(|| {
          last_thread_url
            .as_deref()
            .and_then(crate::protocol_hark::parse_hark_cid_from_thread_url)
        })
        .unwrap_or_default();
      let did = approval.dispatch_id.as_deref().unwrap_or("");
      crate::protocol_hark::resolve_approval_and_resume(
        proxy_url,
        cookie_header,
        &cid,
        did,
        &approval.approval_id,
        &decision,
        step_tx,
      )
      .await
    };

        if let (Some((mgr, _)), Some(action_key)) = (scoped_approval, action_key) {
            let (status, note) = decision_report
                .as_ref()
                .map(|report| {
                    (
                        report.status,
                        report
                            .error
                            .clone()
                            .unwrap_or_else(|| format!("Muse 审批回执 HTTP {}", report.status)),
                    )
                })
                .unwrap_or_else(|| (0, "协议未返回可核验审批回执".to_string()));
            mgr.finalize_scoped_protocol_decision(
                &action_key,
                approval::approval_receipt_status(
                    status,
                    decision_report.as_ref().and_then(|r| r.error.as_deref()),
                ),
                status.min(u32::MAX as u64) as u32,
                &note,
            )
            .await;
        }
    if let Some(handle) = step_handle {
      let _ = handle.await;
    }
    outcome = next_outcome;
  }

  match outcome {
    crate::protocol_client::ProtocolOutcome::Ok(mut reply) => {
      reply.text = merge_protocol_reply_text(&base_text, &reply.text);
      if reply.thread_url.is_none() {
        reply.thread_url = last_thread_url;
      }
      crate::protocol_client::ProtocolOutcome::Ok(reply)
    }
    other => other,
  }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationClickTarget {
  pub kind: String,
  pub provider_id: Option<String>,
  pub account_uuid: Option<String>,
  pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReplyNotificationPayload {
  pub kind: String,
  pub title: String,
  pub body: String,
  pub provider_id: Option<String>,
  pub account_uuid: Option<String>,
  pub group_id: Option<String>,
  pub play_sound: bool,
  pub show_popup: bool,
  pub only_when_background: bool,
  pub window_focused: bool,
}

#[derive(Debug, Clone)]
struct RemoteToolExecResult {
  ok: bool,
  text: String,
  screenshot_jpeg_b64: Option<String>,
  outbound_file_name: Option<String>,
  outbound_file_blob_sha256: Option<String>,
  outbound_file_mime: Option<String>,
  outbound_file_size_bytes: Option<u64>,
}

pub struct SessionManager {
  current_seq: Arc<AtomicU64>,
  active_view_id: Arc<AtomicU64>,
  #[cfg(desktop)]
  visible_extra_view_ids: Arc<std::sync::Mutex<HashSet<u64>>>,
  view_counter: AtomicU64,
  pending_auth_scan: tokio::sync::Mutex<()>,
  last_sync_timestamp: AtomicU64,
  minimize_to_tray: AtomicBool,
  pub(crate) auto_approve: AtomicBool,
  ui_zoom_percent: AtomicU16,
  protocol_capture: AtomicBool,
  main_window_focused: AtomicBool,
  ui_english: AtomicBool,
  notification_seq: std::sync::atomic::AtomicI32,
  notification_targets: std::sync::Mutex<HashMap<i32, NotificationClickTarget>>,
  alerted_account_states: std::sync::Mutex<HashSet<(AccountKey, String)>>,
  store_mutation_version: AtomicU64,
  last_pushed_mutation_version: AtomicU64,
  auth_sync_push_seq: AtomicU64,
  last_resume_pull_ms: AtomicU64,
  webdav_sync_lock: tokio::sync::Mutex<()>,
  #[cfg(desktop)]
  download_counter: AtomicU64,
  #[cfg(desktop)]
  recent_downloads: std::sync::Mutex<HashMap<u64, PathBuf>>,
  #[cfg(desktop)]
  download_directory: std::sync::RwLock<Option<PathBuf>>,
  #[cfg(desktop)]
  group_worker_semaphore: Arc<tokio::sync::Semaphore>,
  #[cfg(windows)]
  windows_cookie_read_semaphore: Arc<tokio::sync::Semaphore>,
  protocol_cookie_read_lock: tokio::sync::Mutex<()>,
  windows_protocol_cookie_cache: std::sync::Mutex<HashMap<AccountKey, (String, u64)>>,
  #[cfg(any(desktop, target_os = "android"))]
  cue_login_state: std::sync::Mutex<PendingCueLoginState>,
  hark_login_state: std::sync::Mutex<PendingHarkLoginState>,
  dot_oauth_pending: std::sync::Mutex<Option<DotOAuthPending>>,
  direct_inflight_cancels:
    std::sync::Mutex<HashMap<(ProviderId, String, String), tokio::sync::oneshot::Sender<()>>>,
  cue_listeners: std::sync::Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
  pub(crate) cue_account_turn_locks: std::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
  group_cue_watchers: std::sync::Mutex<HashMap<String, (String, String, tokio::sync::watch::Sender<bool>)>>,
  dot_followup_watchers: std::sync::Mutex<HashMap<String, (String, String, tokio::sync::watch::Sender<bool>)>>,
  group_webview_interactions:
    std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<(String, Option<String>)>>>,
  remote_tool_waiters:
    std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<RemoteToolExecResult>>>,
  #[cfg(desktop)]
  browser_bridge: Arc<crate::browser_bridge::BrowserBridgeRuntime>,
  #[cfg(desktop)]
  local_mcp: Arc<crate::mcp_bridge::LocalMcpServerRuntime>,
  #[cfg(desktop)]
  #[cfg_attr(not(has_local_extensions), allow(dead_code))]
  pub(crate) im_channels: Arc<crate::im_channel::ImChannelRuntime>,
  self_hosted_rt: Arc<crate::self_hosted_sync::SelfHostedRealtimeRuntime>,
  pub(crate) local_gateway: Arc<crate::prism_team::LocalGatewayRuntime>,
  group_stop_versions: std::sync::Mutex<HashMap<String, u64>>,
  group_task_stop_versions: std::sync::Mutex<HashMap<(String, String), u64>>,
  pub(crate) inner: Mutex<InnerState>,
}

// The page already watches approval controls. Avoid rebuilding an auxiliary
// network connection every 2.5 s when there is no outstanding work.
#[derive(Default)]
struct ApprovalPoll {
  next_ms: u64,
  failures: u8,
}

impl ApprovalPoll {
  fn due(&self, now: u64, busy: bool) -> bool {
    now >= self.next_ms || (busy && self.failures == 0)
  }

  fn record(&mut self, now: u64, ok: bool, active: bool) {
    self.failures = if ok { 0 } else { (self.failures + 1).min(4) };
    let delay = if !ok {
      (2500u64 << self.failures).min(30_000)
    } else if active {
      0
    } else {
      15_000
    };
    self.next_ms = now.saturating_add(delay);
  }
}

impl SessionManager {
  pub fn new(app_data_dir: PathBuf) -> Self {
    // R3-03: let the sensitive-path check exempt exactly our own
    // media_cache subtree (canonical prefix), nothing else in app data.
    crate::desktop_tools::register_own_media_cache_root(&app_data_dir);
    let mut loaded = load_or_migrate_store(&app_data_dir.join("accounts.json"));
    let mut startup_store_dirty = crate::prism_team::ensure_prism_defaults(&mut loaded.store);
    // R3-08: legacy auto_approve / seeded-CLI defaults tighten once
    // for team-mode stores, with a visible startup notice.
    let (migration_changed, migration_notice) =
      crate::prism_team::apply_security_defaults_migration(&mut loaded.store);
    if migration_changed {
      startup_store_dirty = true;
    }
    if let Some(migration_notice) = migration_notice {
      loaded.startup_notice = Some(match loaded.startup_notice.take() {
        Some(existing) => format!("{existing}；{migration_notice}"),
        None => migration_notice,
      });
    }
    let prev_device_id = loaded.store.settings.webdav.sync_device_id.clone();
    let _local_device_id = loaded.store.settings.webdav.ensure_device_id();
    if loaded.store.settings.webdav.sync_device_id != prev_device_id {
      startup_store_dirty = true;
    }
    #[cfg(desktop)]
    {
      let local_device_name = crate::self_hosted_sync::default_device_name();
      for ext in &mut loaded.store.external_agents {
        if ext.requires_host_binding() && ext.host_device_id.is_none() {
          ext.host_device_id = Some(_local_device_id.clone());
          ext.host_device_name = Some(local_device_name.clone());
          startup_store_dirty = true;
        }
      }
    }
    crate::providers::sync_custom_providers(&loaded.store.custom_providers);
    for acc in &mut loaded.store.accounts {
      if acc.provider_id.is_dot() && !acc.lightweight_chat {
        acc.lightweight_chat = true;
        startup_store_dirty = true;
      }
      if acc.provider_id.is_custom() {
        let needs_fix = acc.auth_state != AuthState::Authenticated
          || acc.cookie_expires_at_ms.is_some()
          || acc.cookie_session_only
          || (acc.auto_alias && acc.alias == "待登录账号");
        if needs_fix {
          acc.auth_state = AuthState::Authenticated;
          acc.cookie_expires_at_ms = None;
          acc.cookie_session_only = false;
          if acc.auto_alias && acc.alias == "待登录账号" {
            acc.alias = resolve_provider(&acc.provider_id)
              .map(|s| s.info.short_name)
              .filter(|s| !s.trim().is_empty())
              .unwrap_or_else(|| "自定义账号".to_string());
            acc.auto_alias = false;
          }
          startup_store_dirty = true;
        }
      }
    }
    if startup_store_dirty && loaded.storage.error().is_none() {
      if let Err(error) = loaded.storage.save(&mut loaded.store, MessageWrites::Unchanged) {
        loaded.startup_notice = Some(error);
      }
    }
    let initial_minimize = loaded.store.settings.minimize_to_tray;
    let initial_auto_approve = loaded.store.settings.auto_approve;
    let initial_ui_zoom = normalize_ui_zoom_percent(loaded.store.settings.ui_zoom_percent);
    let initial_provider = loaded
      .store
      .last_committed
      .as_ref()
      .map(|k| k.provider_id.clone())
      .filter(|pid| {
        resolve_provider(pid).is_some_and(|spec| spec.info.enabled)
      })
      .unwrap_or_else(ProviderId::muse);
    #[cfg(desktop)]
    let initial_bridge_cfg = loaded.store.settings.browser_bridge.clone();
    #[cfg(desktop)]
    let browser_bridge =
      crate::browser_bridge::BrowserBridgeRuntime::new(app_data_dir.clone(), initial_bridge_cfg);
    #[cfg(desktop)]
    let local_mcp =
      crate::mcp_bridge::LocalMcpServerRuntime::new(loaded.store.settings.local_mcp.clone());
    #[cfg(desktop)]
    let im_channels = crate::im_channel::ImChannelRuntime::new();
    let self_hosted_rt = crate::self_hosted_sync::SelfHostedRealtimeRuntime::new();
    let local_gateway = crate::prism_team::LocalGatewayRuntime::new(
      loaded.store.settings.local_gateway.clone(),
      loaded.store.gateway_upstreams.clone(),
    );

    Self {
      current_seq: Arc::new(AtomicU64::new(1)),
      active_view_id: Arc::new(AtomicU64::new(0)),
      #[cfg(desktop)]
      visible_extra_view_ids: Arc::new(std::sync::Mutex::new(HashSet::new())),
      view_counter: AtomicU64::new(1),
      pending_auth_scan: tokio::sync::Mutex::new(()),
      last_sync_timestamp: AtomicU64::new(0),
      minimize_to_tray: AtomicBool::new(initial_minimize),
      auto_approve: AtomicBool::new(initial_auto_approve),
      ui_zoom_percent: AtomicU16::new(initial_ui_zoom),
      protocol_capture: AtomicBool::new(false),
      main_window_focused: AtomicBool::new(true),
      ui_english: AtomicBool::new(false),
      notification_seq: std::sync::atomic::AtomicI32::new(100),
      notification_targets: std::sync::Mutex::new(HashMap::new()),
      alerted_account_states: std::sync::Mutex::new(HashSet::new()),
      store_mutation_version: AtomicU64::new(0),
      last_pushed_mutation_version: AtomicU64::new(0),
      auth_sync_push_seq: AtomicU64::new(0),
      last_resume_pull_ms: AtomicU64::new(0),
      webdav_sync_lock: tokio::sync::Mutex::new(()),
      #[cfg(desktop)]
      download_counter: AtomicU64::new(1),
      #[cfg(desktop)]
      recent_downloads: std::sync::Mutex::new(HashMap::new()),
      #[cfg(desktop)]
      download_directory: std::sync::RwLock::new(loaded.store.settings.download_directory.clone()),
      #[cfg(desktop)]
      group_worker_semaphore: Arc::new(tokio::sync::Semaphore::new(GROUP_MAX_CONCURRENT_WORKERS)),
      #[cfg(windows)]
      windows_cookie_read_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
      protocol_cookie_read_lock: tokio::sync::Mutex::new(()),
      windows_protocol_cookie_cache: std::sync::Mutex::new(HashMap::new()),
      #[cfg(any(desktop, target_os = "android"))]
      cue_login_state: std::sync::Mutex::new(PendingCueLoginState::default()),
      hark_login_state: std::sync::Mutex::new(PendingHarkLoginState::default()),
      dot_oauth_pending: std::sync::Mutex::new(None),
      direct_inflight_cancels: std::sync::Mutex::new(HashMap::new()),
      cue_listeners: std::sync::Mutex::new(HashMap::new()),
      cue_account_turn_locks: std::sync::Mutex::new(HashMap::new()),
      group_cue_watchers: std::sync::Mutex::new(HashMap::new()),
      dot_followup_watchers: std::sync::Mutex::new(HashMap::new()),
      group_webview_interactions: std::sync::Mutex::new(HashMap::new()),
      remote_tool_waiters: std::sync::Mutex::new(HashMap::new()),
      #[cfg(desktop)]
      browser_bridge,
      #[cfg(desktop)]
      local_mcp,
      #[cfg(desktop)]
      im_channels,
      self_hosted_rt,
      local_gateway,
      group_stop_versions: std::sync::Mutex::new(HashMap::new()),
      group_task_stop_versions: std::sync::Mutex::new(HashMap::new()),
      inner: Mutex::new(InnerState {
        storage: loaded.storage,
        app_data_dir,
        store: loaded.store,
        conflicts: loaded.conflicts,
        selected_provider_id: initial_provider,
        active_slot: None,
        last_active_per_provider: HashMap::new(),
        #[cfg(desktop)]
        warm_pool: HashMap::new(),
        #[cfg(desktop)]
        prewarm_failed: HashSet::new(),
        #[cfg(desktop)]
        cookie_checked_at: HashMap::new(),
        #[cfg(desktop)]
        in_flight_group_members: HashMap::new(),
        in_flight_protocol_muse: HashMap::new(),
        recent_muse_activity_ms: HashMap::new(),
        group_route_warm_ms: HashMap::new(),
        group_context_synced: HashMap::new(),
        group_member_context_ids: HashMap::new(),
        group_member_locks: HashMap::new(),
        group_commander_locks: HashMap::new(),
        group_channel_last_account: HashMap::new(),
        account_last_assigned_ms: HashMap::new(),
        account_cooldown_until_ms: HashMap::new(),
        account_page_errors: HashMap::new(),
        cookie_identity_hints: HashMap::new(),
        recent_synced_cookie_keys: HashMap::new(),
        cue_browser_waiting_uuid: None,
        hark_browser_waiting_uuid: None,
        dot_browser_waiting_uuid: None,
        dot_oauth_authorize_url: None,
        xiaodou_pending_clear: HashSet::new(),
        xiaodou_sms_pre_cookies: HashMap::new(),
        notice: loaded.startup_notice,
        modal_active: false,
        desktop_drawer_open: false,
        desktop_left_pane_width: LEFT_PANE_WIDTH,
        desktop_top_offset: DESKTOP_WEBVIEW_TOP_OFFSET,
        desktop_right_inset: 0.0,
        desktop_bottom_inset: 0.0,
        desktop_css_zoom_x: 1.0,
        desktop_css_zoom_y: 1.0,
        #[cfg(desktop)]
        desktop_extra_webviews: Vec::new(),
        #[cfg(desktop)]
        desktop_extra_blocked: false,
        global_shortcut_active: false,
        global_shortcut_error: None,
        active_group_id: None,
        lan_sync_cancel: None,
        active_relay_drop: None,
        pending_open_urls: HashMap::new(),
        protocol_capture_enabled: false,
        self_hosted_sync_status: Default::default(),
        remote_hosts: HashMap::new(),
        remote_seat_directory: Vec::new(),
        remote_seat_login_evidence: Vec::new(),
        last_direct_stream_push_ms: HashMap::new(),
        current_team_user_id: None,
        current_team_server_token: None,
        picked_attachment_paths: HashMap::new(),
      }),
    }
  }

  pub(super) fn group_stop_version(&self, group_id: &str) -> u64 {
    self
      .group_stop_versions
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .get(group_id)
      .copied()
      .unwrap_or(0)
  }

  pub(super) fn bump_group_stop_version(&self, group_id: &str) -> u64 {
    let mut map = self
      .group_stop_versions
      .lock()
      .unwrap_or_else(|e| e.into_inner());
    let next = map.get(group_id).copied().unwrap_or(0).saturating_add(1);
    map.insert(group_id.to_string(), next);
    next
  }

  pub(super) fn group_task_stop_version(&self, group_id: &str, user_msg_id: &str) -> u64 {
    self
      .group_task_stop_versions
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .get(&(group_id.to_string(), user_msg_id.to_string()))
      .copied()
      .unwrap_or(0)
  }

  pub(super) fn bump_group_task_stop_version(&self, group_id: &str, user_msg_id: &str) -> u64 {
    let key = (group_id.to_string(), user_msg_id.to_string());
    let mut map = self
      .group_task_stop_versions
      .lock()
      .unwrap_or_else(|e| e.into_inner());
    let next = map.get(&key).copied().unwrap_or(0).saturating_add(1);
    map.insert(key, next);
    next
  }

  pub(super) fn group_or_task_stop_changed(
    &self,
    group_id: &str,
    user_msg_id: &str,
    group_version: u64,
    task_version: u64,
  ) -> bool {
    self.group_stop_version(group_id) != group_version
      || self.group_task_stop_version(group_id, user_msg_id) != task_version
  }

  pub(crate) async fn lock_muse_turn(&self, key: &AccountKey) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    if !key.provider_id.is_muse() {
      return None;
    }
    let lock = {
      let mut locked = self.inner.lock().await;
      Arc::clone(locked.group_member_locks.entry(base_account_key(key)).or_default())
    };
    Some(lock.lock_owned().await)
  }

  async fn send_muse_protocol_with_tracking(
    &self,
    key: &AccountKey,
    proxy_url: Option<&Url>,
    cookie_header: &str,
    prompt: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
    progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
    checkpoint: Option<crate::protocol_client::SubmissionCheckpoint<'_, bool>>,
  ) -> crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply> {
    let base_key = base_account_key(key);
    {
      let mut locked = self.inner.lock().await;
      *locked
        .in_flight_protocol_muse
        .entry(base_key.clone())
        .or_insert(0) += 1;
      locked.recent_muse_activity_ms.insert(base_key.clone(), now_ms());
    }
    let muse_auto = crate::protocol_muse::MuseInlineAutoApprove {
      enabled: &self.auto_approve,
      max_rounds: MAX_PROTOCOL_AUTO_APPROVALS,
      pick_decision: &pick_muse_auto_approve_decision,
        };
        let suppress_scoped_inline = {
            let locked = self.inner.lock().await;
            approval::account_has_scoped_work_locked(&locked, key)
    };
    let res = crate::protocol_muse::send_and_stream_reply_with_auto_approve(
      proxy_url,
      cookie_header,
      prompt,
      attachments,
      progress_tx,
            (!suppress_scoped_inline).then_some(&muse_auto),
      checkpoint,
    )
    .await;
    let mut locked = self.inner.lock().await;
    if let Some(cnt) = locked.in_flight_protocol_muse.get_mut(&base_key) {
      *cnt = cnt.saturating_sub(1);
      if *cnt == 0 {
        locked.in_flight_protocol_muse.remove(&base_key);
      }
    }
    let now = now_ms();
    locked.recent_muse_activity_ms.insert(base_key, now);
    locked
      .recent_muse_activity_ms
      .retain(|_, ts| now.saturating_sub(*ts) <= 300_000);
    res
  }

  #[allow(clippy::too_many_arguments)]
  pub(crate) async fn send_muse_side_chat_with_tracking(
    &self,
    key: &AccountKey,
    title: &str,
    proxy_url: Option<&Url>,
    cookie_header: &str,
    prompt: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
    progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
    checkpoint: Option<crate::protocol_client::SubmissionCheckpoint<'_, bool>>,
  ) -> crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply> {
    let base_key = base_account_key(key);
    {
      let mut locked = self.inner.lock().await;
      locked.group_route_warm_ms.remove(&base_key);
      *locked
        .in_flight_protocol_muse
        .entry(base_key.clone())
        .or_insert(0) += 1;
      locked.recent_muse_activity_ms.insert(base_key.clone(), now_ms());
    }
    let muse_auto = crate::protocol_muse::MuseInlineAutoApprove {
      enabled: &self.auto_approve,
      max_rounds: MAX_PROTOCOL_AUTO_APPROVALS,
      pick_decision: &pick_muse_auto_approve_decision,
    };
    let scheduled_report = business_report::is_daily(prompt) || ops_schedule::is_ops_prompt(prompt);
        let suppress_scoped_inline = {
            let locked = self.inner.lock().await;
            approval::account_has_scoped_work_locked(&locked, key)
        };
    let res = crate::protocol_muse::send_side_chat_stream_reply(
      &key.uuid,
      title,
      proxy_url,
      cookie_header,
      prompt,
      attachments,
      progress_tx,
            (!scheduled_report && !suppress_scoped_inline).then_some(&muse_auto),
      checkpoint,
      scheduled_report,
    )
    .await;
    let mut locked = self.inner.lock().await;
    if let Some(cnt) = locked.in_flight_protocol_muse.get_mut(&base_key) {
      *cnt = cnt.saturating_sub(1);
      if *cnt == 0 {
        locked.in_flight_protocol_muse.remove(&base_key);
      }
    }
    let now = now_ms();
    locked.recent_muse_activity_ms.insert(base_key, now);
    locked
      .recent_muse_activity_ms
      .retain(|_, ts| now.saturating_sub(*ts) <= 300_000);
    res
  }

  fn release_waiting_approval_trigger_for_retry(
      triggered: &std::sync::Mutex<HashSet<(String, String)>>,
      counts: &std::sync::Mutex<HashMap<String, usize>>,
      message_id: &str,
      approval_id: &str,
  ) {
      if let Ok(mut trig) = triggered.lock() {
          trig.remove(&(message_id.to_string(), approval_id.to_string()));
      }
      if let Ok(mut cnts) = counts.lock() {
          if let Some(used) = cnts.get_mut(message_id) {
              *used = used.saturating_sub(1);
              if *used == 0 {
                  cnts.remove(message_id);
              }
          }
      }
  }

  fn start_webview_auto_approve_watcher(self: &Arc<Self>, app: AppHandle) {
      let mgr = Arc::clone(self);
      tauri::async_runtime::spawn(async move {
          let triggered_waiting: Arc<std::sync::Mutex<HashSet<(String, String)>>> =
              Arc::new(std::sync::Mutex::new(HashSet::new()));
          let msg_auto_counts: Arc<std::sync::Mutex<HashMap<String, usize>>> =
              Arc::new(std::sync::Mutex::new(HashMap::new()));
          let mut polls: HashMap<AccountKey, ApprovalPoll> = HashMap::new();
          loop {
              if !mgr.auto_approve.load(Ordering::SeqCst) {
                  polls.clear();
                  if let Ok(mut g) = triggered_waiting.lock() {
                      g.clear();
                  }
                  if let Ok(mut c) = msg_auto_counts.lock() {
                      c.clear();
                  }
                  tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                  continue;
              }
              if let Ok(mut g) = triggered_waiting.lock() {
                  if g.len() > 256 {
                      g.clear();
                  }
              }
              if let Ok(mut c) = msg_auto_counts.lock() {
                  if c.len() > 256 {
                      c.clear();
                  }
              }
              let now = now_ms();
              let (
                  targets,
                  pending_group_approvals,
                  pending_direct_approvals,
                  resolving_muse_accounts,
              ) = {
                  let locked = mgr.inner.lock().await;
                  let mut seen = HashSet::new();
                  let mut out: Vec<(AccountKey, Option<Url>)> = Vec::new();
                  let mut group_ap: Vec<(
                      String,
                      String,
                      String,
                      Option<String>,
                      Option<ApprovalCallContext>,
                  )> = Vec::new();
                  let mut direct_ap: Vec<(
                      ProviderId,
                      String,
                      String,
                      String,
                      Option<String>,
                      Option<ApprovalCallContext>,
                  )> = Vec::new();
                  let mut resolving_muse: HashSet<AccountKey> = HashSet::new();

                  let mut push_muse_target = |key: &AccountKey, require_webview: bool| {
                      let base = base_account_key(key);
                      if !base.provider_id.is_muse() || !seen.insert(base.clone()) {
                          return;
                      }
                      #[cfg(desktop)]
                      if require_webview && !locked.warm_pool.contains_key(&base) {
                          return;
                      }
                      if let Some(acc) = locked.store.accounts.iter().find(|a| {
                          a.provider_id == base.provider_id
                              && a.uuid == base.uuid
                              && a.auth_state == AuthState::Authenticated
                      }) {
                          if require_webview && acc.lightweight_chat {
                              return;
                          }
                          if let Ok(proxy) =
                              Self::resolve_account_effective_proxy(&locked.store, acc)
                          {
                              out.push((base, proxy));
                          }
                      }
                  };

                  if let Some(ref slot) = locked.active_slot {
                      #[cfg(mobile)]
                      let webview_open = slot.view_instance_id > 0;
                      #[cfg(desktop)]
                      let webview_open = true;
                      if webview_open {
                          push_muse_target(&slot.account_key, true);
                      }
                  }
                  #[cfg(desktop)]
                  for k in locked.in_flight_group_members.keys() {
                      push_muse_target(k, true);
                  }
                  for k in locked.in_flight_protocol_muse.keys() {
                      push_muse_target(k, false);
                  }
                  for (k, ts) in &locked.recent_muse_activity_ms {
                      if now.saturating_sub(*ts) <= 300_000 {
                          push_muse_target(k, false);
                      }
                  }
                  let can_trigger_msg = |mid: &str, aid: &str| -> bool {
                      let mut trig = triggered_waiting.lock().unwrap_or_else(|e| e.into_inner());
                      let mut cnts = msg_auto_counts.lock().unwrap_or_else(|e| e.into_inner());
                      let used = cnts.get(mid).copied().unwrap_or(0);
                      if used >= MAX_PROTOCOL_AUTO_APPROVALS {
                          return false;
                      }
                      if trig.insert((mid.to_string(), aid.to_string())) {
                          cnts.insert(mid.to_string(), used + 1);
                          true
                      } else {
                          false
                      }
                  };
                  for g in &locked.store.group_chats {
                      for (msg_index, m) in g.messages.iter().enumerate() {
                          if m.status != GroupReplyStatus::WaitingApproval {
                              continue;
                          }
                          let (Some(sender_key), Some(ap)) =
                              (m.sender.as_ref(), m.pending_approval.as_ref())
                          else {
                              continue;
                          };
                          let ap_prov = ap.provider.trim();
                          if ap_prov != "muse" && ap_prov != "hark" {
                              continue;
                          }
                          if sender_key.provider_id.is_muse() && ap_prov == "muse" {
                              resolving_muse.insert(base_account_key(sender_key));
                          }
                          if sender_key.provider_id.is_muse() || sender_key.provider_id.is_hark()
                          {
                              let user_msg_id = m
                                  .task
                                  .as_ref()
                                  .map(|task| task.user_msg_id.clone())
                                  .filter(|id| !id.is_empty())
                                  .or_else(|| {
                                      g.messages[..msg_index]
                                          .iter()
                                          .rev()
                                          .find(|msg| msg.role == "user")
                                          .map(|msg| msg.id.clone())
                                  })
                                  .unwrap_or_default();
                              let context =
                                  approval::approval_context_for_group_message_locked(
                                      &locked,
                                      &g.id,
                                      sender_key,
                                      &m.id,
                                      &user_msg_id,
                                  )
                                  .or_else(|| {
                                      approval::hold_context_if_scoped_work_locked(
                                          &locked, sender_key,
                                      )
                                  });
                              let decision =
                                  pick_protocol_auto_approve_decision(&sender_key.provider_id, ap);
                              // Scoped work must reach the evaluator even when no
                              // safe single-use option exists, so permanent-only or
                              // merged-supplement requests leave an audit event.
                              if (decision.is_some() || context.is_some())
                                  && can_trigger_msg(&m.id, &ap.approval_id)
                              {
                                  group_ap.push((
                                      g.id.clone(),
                                      m.id.clone(),
                                      ap.approval_id.clone(),
                                      decision,
                                      context,
                                  ));
                              }
                          }
                      }
                  }
                  for c in &locked.store.cue_direct_chats {
                      let pid = c.provider_id.clone().unwrap_or_else(ProviderId::cue);
                      for m in &c.messages {
                          if m.status != GroupReplyStatus::WaitingApproval {
                              continue;
                          }
                          let Some(ap) = m.pending_approval.as_ref() else {
                              continue;
                          };
                          let ap_prov = ap.provider.trim();
                          if ap_prov != "muse" && ap_prov != "hark" {
                              continue;
                          }
                          let k = AccountKey {
                              provider_id: pid.clone(),
                              uuid: c.account_uuid.clone(),
                          };
                          if pid.is_muse() && ap_prov == "muse" {
                              resolving_muse.insert(base_account_key(&k));
                          }
                          if pid.is_muse() || pid.is_hark() {
                              let context =
                                  approval::approval_context_for_direct_assistant_locked(
                                      &locked, &k, &m.id,
                                  )
                                  .or_else(|| {
                                      approval::hold_context_if_scoped_work_locked(
                                          &locked, &k,
                                      )
                                  });
                              let decision =
                                  pick_protocol_auto_approve_decision(&pid, ap);
                              if (decision.is_some() || context.is_some())
                                  && can_trigger_msg(&m.id, &ap.approval_id)
                              {
                                  direct_ap.push((
                                      pid.clone(),
                                      c.account_uuid.clone(),
                                      m.id.clone(),
                                      ap.approval_id.clone(),
                                      decision,
                                      context,
                                  ));
                              }
                          }
                      }
                  }
                  (out, group_ap, direct_ap, resolving_muse)
              };

              for (gid, mid, aid, decision, context) in pending_group_approvals {
                  let mgr_g = Arc::clone(&mgr);
                  let app_g = app.clone();
                  let trig_g = Arc::clone(&triggered_waiting);
                  let counts_g = Arc::clone(&msg_auto_counts);
                  tauri::async_runtime::spawn(async move {
                      let (scoped_decision, scoped_attempt_key) = if let Some(context) = context {
                          if !context.account.as_ref().is_some_and(|account| account.provider_id.is_muse()) {
                              return;
                          }
                          let request = {
                              let locked = mgr_g.inner.lock().await;
                              locked
                                  .store
                                  .group_chats
                                  .iter()
                                  .find(|g| g.id == gid)
                                  .and_then(|g| g.messages.iter().find(|m| m.id == mid))
                                  .and_then(|m| m.pending_approval.clone())
                          };
                          let Some(request) = request else {
                              return;
                          };
                          match mgr_g
                              .reserve_scoped_protocol_decision(&context, &request)
                              .await
                          {
                              approval::ScopedApprovalAttempt::Allow {
                                  decision,
                                  action_key,
                              } => (decision, Some(action_key)),
                              approval::ScopedApprovalAttempt::Hold => {
                                  let retryable_reserved = {
                                      let locked = mgr_g.inner.lock().await;
                                      locked.store.approval_actions.iter().any(|action| {
                                          action.approval_id == request.approval_id
                                              && action.work_order_id == context.work_order_id
                                              && action.status
                                                  == crate::storage::ApprovalActionStatus::Reserved
                                      })
                                  };
                                  if retryable_reserved {
                                      Self::release_waiting_approval_trigger_for_retry(
                                          &trig_g,
                                          &counts_g,
                                          &mid,
                                          &aid,
                                      );
                                  }
                                  return;
                              }
                          }
                      } else {
                          let Some(decision) = decision else {
                              return;
                          };
                          (decision, None)
                      };
                      if mgr_g
                          .resolve_group_approval(
                              &app_g,
                              gid,
                              mid.clone(),
                              scoped_decision,
                              None,
                              scoped_attempt_key,
                          )
                          .await
                          .is_err()
                      {
                          if let Ok(mut trig) = trig_g.lock() {
                              trig.remove(&(mid, aid));
                          }
                      }
                  });
              }
              for (pid, uuid, mid, aid, decision, context) in pending_direct_approvals {
                  let mgr_d = Arc::clone(&mgr);
                  let app_d = app.clone();
                  let trig_d = Arc::clone(&triggered_waiting);
                  let counts_d = Arc::clone(&msg_auto_counts);
                  tauri::async_runtime::spawn(async move {
                      let (scoped_decision, scoped_attempt_key) = if let Some(context) = context {
                          if !pid.is_muse() {
                              return;
                          }
                          let request = {
                              let locked = mgr_d.inner.lock().await;
                              locked
                                  .store
                                  .cue_direct_chats
                                  .iter()
                                  .find(|c| {
                                      c.provider_id
                                          .as_ref()
                                          .map_or_else(ProviderId::cue, |provider| provider.clone())
                                          == pid
                                          && c.account_uuid.eq_ignore_ascii_case(&uuid)
                                  })
                                  .and_then(|c| c.messages.iter().find(|m| m.id == mid))
                                  .and_then(|m| m.pending_approval.clone())
                          };
                          let Some(request) = request else {
                              return;
                          };
                          match mgr_d
                              .reserve_scoped_protocol_decision(&context, &request)
                              .await
                          {
                              approval::ScopedApprovalAttempt::Allow {
                                  decision,
                                  action_key,
                              } => (decision, Some(action_key)),
                              approval::ScopedApprovalAttempt::Hold => {
                                  let retryable_reserved = {
                                      let locked = mgr_d.inner.lock().await;
                                      locked.store.approval_actions.iter().any(|action| {
                                          action.approval_id == request.approval_id
                                              && action.work_order_id == context.work_order_id
                                              && action.status
                                                  == crate::storage::ApprovalActionStatus::Reserved
                                      })
                                  };
                                  if retryable_reserved {
                                      Self::release_waiting_approval_trigger_for_retry(
                                          &trig_d,
                                          &counts_d,
                                          &mid,
                                          &aid,
                                      );
                                  }
                                  return;
                              }
                          }
                      } else {
                          let Some(decision) = decision else {
                              return;
                          };
                          (decision, None)
                      };
                      if mgr_d
                          .resolve_direct_approval(
                              &app_d,
                              pid.as_str(),
                              &uuid,
                              &mid,
                              &scoped_decision,
                              scoped_attempt_key,
                          )
                          .await
                          .is_err()
                      {
                          if let Ok(mut trig) = trig_d.lock() {
                              trig.remove(&(mid, aid));
                          }
                      }
                  });
              }

              let targets: Vec<(AccountKey, Option<Url>)> = targets
                  .into_iter()
                  .filter(|(k, _)| !resolving_muse_accounts.contains(k))
                  .collect();
              if targets.is_empty() {
                  tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                  continue;
              }
              polls.retain(|k, _| targets.iter().any(|(key, _)| key == k));
              for (key, proxy_url) in targets {
                  #[cfg(desktop)]
                  let (busy, page) = {
                      let locked = mgr.inner.lock().await;
                      let busy = locked.in_flight_protocol_muse.contains_key(&key)
                          || locked
                              .in_flight_group_members
                              .keys()
                              .any(|k| base_account_key(k) == key);
                      let page = locked
                          .warm_pool
                          .get(&key)
                          .filter(|e| e.paint_ready && !e.suspended.load(Ordering::SeqCst))
                          .map(|e| e.webview_label.clone());
                      (busy, page)
                  };
                  let poll = polls.entry(key.clone()).or_default();
                  #[cfg(desktop)]
                  let mut active = busy;
                  #[cfg(desktop)]
                  if !active && poll.failures == 0 {
                      if let Some(wv) = page.and_then(|label| app.get_webview(&label)) {
                          // Read only a boolean. A pending web send keeps the original cadence.
                          active = tokio::time::timeout(
                              std::time::Duration::from_millis(250),
                              Self::eval_json_callback(
                                  &wv,
                                  "Boolean(window.__maamWebReplyTracker?.pending)",
                              ),
                          )
                          .await
                          .ok()
                          .flatten()
                          .and_then(|v| v.as_bool())
                          .unwrap_or(false);
                      }
                  }
                  #[cfg(mobile)]
                  let active = true;
                  if !poll.due(now_ms(), active) {
                      continue;
                  }
                  let cookie_header = mgr
                      .read_protocol_cookie_header_for_key(&app, &key)
                      .await
                      .unwrap_or_default();
                  if cookie_header.trim().is_empty() {
                      poll.record(now_ms(), true, false);
                      continue;
                  }
                  let scoped_context = {
                      let locked = mgr.inner.lock().await;
                      approval::approval_context_for_account_locked(&locked, &key)
                          .or_else(|| approval::hold_context_if_scoped_work_locked(&locked, &key))
                  };
                  let result = if let Some(context) = scoped_context {
                      let choose_mgr = Arc::clone(&mgr);
                      let choose_context = context.clone();
                      let polled = crate::protocol_muse::poll_and_decide_pending_approvals_with(
                          proxy_url.as_ref(),
                          &cookie_header,
                          move |request| {
                              let mgr_for_choice = Arc::clone(&choose_mgr);
                              let context_for_choice = choose_context.clone();
                              async move {
                                  match mgr_for_choice
                                      .reserve_scoped_protocol_decision(
                                          &context_for_choice,
                                          &request,
                                      )
                                      .await
                                  {
                                      approval::ScopedApprovalAttempt::Allow {
                                          decision,
                                          action_key,
                                      } => Some(crate::protocol_muse::MuseAutoApprovalChoice {
                                          decision,
                                          tracking_key: Some(action_key),
                                      }),
                                      approval::ScopedApprovalAttempt::Hold => None,
                                  }
                              }
                          },
                      )
                      .await;
                      match polled {
                          Ok(resolutions) => {
                              for resolution in &resolutions {
                                  if let Some(action_key) = resolution.tracking_key.as_deref() {
                                      let note = resolution.error.clone().unwrap_or_else(|| {
                                          format!("Muse 轮询审批回执 HTTP {}", resolution.status)
                                      });
                                      mgr.finalize_scoped_protocol_decision(
                                          action_key,
                                          approval::approval_receipt_status(
                                              resolution.status,
                                              resolution.error.as_deref(),
                                          ),
                                          resolution.status.min(u32::MAX as u64) as u32,
                                          &note,
                                      )
                                      .await;
                                  }
                              }
                              Ok(resolutions
                                  .iter()
                                  .filter(|r| (200..300).contains(&r.status))
                                  .count())
                          }
                          Err(error) => Err(error),
                      }
                  } else {
                      crate::protocol_muse::poll_and_decide_pending_approvals(
                          proxy_url.as_ref(),
                          &cookie_header,
                          pick_muse_auto_approve_decision,
                      )
                      .await
                  };
                  poll.record(
                      now_ms(),
                      result.is_ok(),
                      active || matches!(result, Ok(n) if n > 0),
                  );
              }
              tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
          }
      });
  }
  #[cfg(desktop)]
  fn start_webview_reply_notify_watcher(self: &Arc<Self>, app: AppHandle) {
    let mgr = Arc::clone(self);
    let pop_js = r#"(() => {
  try {
    if (typeof window.__maamPopWebReply !== 'function') return 'null';
    return JSON.stringify(window.__maamPopWebReply());
  } catch (_) {
    return 'null';
  }
})()"#;
    tauri::async_runtime::spawn(async move {
      let mut tick_idx: u64 = 0;
      loop {
        let notify_enabled = {
          let locked = mgr.inner.lock().await;
          let s = &locked.store.settings;
          s.reply_notification_enabled || s.reply_sound_enabled
        };
        if !notify_enabled {
          tokio::time::sleep(std::time::Duration::from_secs(3)).await;
          continue;
        }

        let targets: Vec<(AccountKey, String, String, String)> = {
          let now = now_ms();
          let slow_tick = tick_idx % 6 == 0;
          let locked = mgr.inner.lock().await;
          let mut out = Vec::new();
          for (key, entry) in &locked.warm_pool {
            if !entry.paint_ready || entry.suspended.load(Ordering::SeqCst) {
              continue;
            }
            if locked.in_flight_group_members.keys().any(|k| base_account_key(k) == *key) {
              continue;
            }
            let is_visible = locked
              .active_slot
              .as_ref()
              .is_some_and(|s| &s.account_key == key)
              || (!locked.desktop_extra_blocked
                && locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == key));
            if !is_visible && now.saturating_sub(entry.last_used_ms) > 5 * 60_000 && !slow_tick {
              continue;
            }
            let Some(acc) = locked
              .store
              .accounts
              .iter()
              .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
            else {
              continue;
            };
            if acc.lightweight_chat {
              continue;
            }
            let short_name = resolve_provider(&key.provider_id)
              .map(|spec| spec.info.short_name)
              .unwrap_or_else(|| key.provider_id.as_str().to_string());
            out.push((
              key.clone(),
              entry.webview_label.clone(),
              short_name,
              acc.alias.clone(),
            ));
          }
          out
        };

        if !targets.is_empty() {
          for (key, label, short_name, alias) in targets {
            let Some(wv) = app.get_webview(&label) else {
              continue;
            };
            let Some(val) = Self::eval_json_callback(&wv, pop_js).await else {
              continue;
            };
            let seq = val.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
            if seq == 0 {
              continue;
            }
            let snippet = val
              .get("snippet")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .unwrap_or_else(|| mgr.notification_text("网页会话收到新回复", "New reply in the web session"))
              .to_string();
            mgr
              .notify_ai_reply(
                &app,
                "direct",
                format!("{short_name} · {alias}"),
                snippet,
                Some(key.provider_id.as_str().to_string()),
                Some(key.uuid.clone()),
                None,
              )
              .await;
          }
        }

        tick_idx = tick_idx.wrapping_add(1);
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
      }
    });
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub fn minimize_to_tray_enabled(&self) -> bool {
    self.minimize_to_tray.load(Ordering::SeqCst)
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub fn set_main_window_focused(&self, focused: bool) {
    self.main_window_focused.store(focused, Ordering::SeqCst);
  }

  pub fn set_ui_language(&self, english: bool) {
    self.ui_english.store(english, Ordering::Relaxed);
  }

  fn notification_text<'a>(&self, chinese: &'a str, english: &'a str) -> &'a str {
    if self.ui_english.load(Ordering::Relaxed) { english } else { chinese }
  }

  #[cfg_attr(not(has_local_extensions), allow(dead_code))]
  pub(crate) fn format_notification_preview(content: &str, has_media: bool, english: bool) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
      return match (has_media, english) {
        (true, true) => "[Image or attachment received]",
        (false, true) => "New reply received",
        (true, false) => "[收到图片/附件回复]",
        (false, false) => "收到新回复",
      }.to_string();
    }
    let mut chars = trimmed.chars();
    let head: String = chars.by_ref().take(80).collect();
    if chars.next().is_some() {
      format!("{head}…")
    } else {
      head
    }
  }

  pub fn take_notification_target(&self, id: i32) -> Option<NotificationClickTarget> {
    self
      .notification_targets
      .lock()
      .ok()
      .and_then(|mut map| map.remove(&id))
  }

  pub(crate) fn mark_store_dirty(&self) {
    self.store_mutation_version.fetch_add(1, Ordering::SeqCst);
  }

  fn send_system_notification(app: &AppHandle, notif_id: i32, title: &str, body: &str) {
    use tauri_plugin_notification::{NotificationExt, PermissionState};
    let notif = app.notification();
    let mut perm = notif.permission_state().unwrap_or(PermissionState::Denied);
    if matches!(perm, PermissionState::Prompt | PermissionState::PromptWithRationale) {
      perm = notif.request_permission().unwrap_or(PermissionState::Denied);
    }
    if perm == PermissionState::Granted {
      let _ = notif.builder().id(notif_id).title(title).body(body).show();
    }
  }

  #[allow(clippy::too_many_arguments)]
  pub(crate) async fn notify_ai_reply(
    &self,
    app: &AppHandle,
    kind: &str,
    title: String,
    body: String,
    provider_id: Option<String>,
    account_uuid: Option<String>,
    group_id: Option<String>,
  ) {
    let (show_popup, play_sound, only_when_background, is_same_chat) = {
      let locked = self.inner.lock().await;
      let settings = &locked.store.settings;
      let same_chat = match kind {
        "direct" => {
          locked.active_group_id.is_none()
            && locked.active_slot.as_ref().is_some_and(|slot| {
              Some(slot.account_key.provider_id.as_str()) == provider_id.as_deref()
                && Some(slot.account_key.uuid.as_str()) == account_uuid.as_deref()
            })
        }
        "group" => {
          locked.active_group_id.is_some()
            && locked.active_group_id.as_deref() == group_id.as_deref()
        }
        _ => false,
      };
      (
        settings.reply_notification_enabled,
        settings.reply_sound_enabled,
        settings.notify_only_when_background,
        same_chat,
      )
    };

    if !show_popup && !play_sound {
      return;
    }
    if only_when_background
      && cfg!(desktop)
      && self.main_window_focused.load(Ordering::SeqCst)
      && is_same_chat
    {
      return;
    }

    #[cfg(desktop)]
    let window_focused = self.main_window_focused.load(Ordering::SeqCst);
    #[cfg(not(desktop))]
    let window_focused = false;

    let payload = AiReplyNotificationPayload {
      kind: kind.to_string(),
      title: title.clone(),
      body: body.clone(),
      provider_id: provider_id.clone(),
      account_uuid: account_uuid.clone(),
      group_id: group_id.clone(),
      play_sound,
      show_popup,
      only_when_background,
      window_focused,
    };
    let _ = app.emit("ai-reply-notify", &payload);

    if show_popup {
      let notif_id = self.notification_seq.fetch_add(1, Ordering::SeqCst);
      if let Ok(mut map) = self.notification_targets.lock() {
        if map.len() > 100 {
          if let Some(oldest_key) = map.keys().min().copied() {
            map.remove(&oldest_key);
          }
        }
        map.insert(
          notif_id,
          NotificationClickTarget {
            kind: kind.to_string(),
            provider_id,
            account_uuid,
            group_id,
          },
        );
      }
      let app_h = app.clone();
      let title_owned = title;
      let body_owned = body;
      let _ = tokio::task::spawn_blocking(move || {
        Self::send_system_notification(&app_h, notif_id, &title_owned, &body_owned);
      });
    }
  }

  fn clear_account_health_alert(&self, key: &AccountKey, alert_kind: &str) {
    if let Ok(mut set) = self.alerted_account_states.lock() {
      set.remove(&(key.clone(), alert_kind.to_string()));
    }
  }

  async fn maybe_emit_account_health_alert(
    &self,
    app: &AppHandle,
    key: &AccountKey,
    alias: &str,
    provider_label: &str,
    alert_kind: &str,
    message: &str,
  ) {
    let inserted = self
      .alerted_account_states
      .lock()
      .map(|mut set| set.insert((key.clone(), alert_kind.to_string())))
      .unwrap_or(false);
    if !inserted {
      return;
    }
    self
      .notify_ai_reply(
        app,
        "alert",
        format!("{provider_label} · {alias}"),
        message.to_string(),
        Some(key.provider_id.as_str().to_string()),
        Some(key.uuid.clone()),
        None,
      )
      .await;
  }

  async fn check_and_alert_account_health(&self, app: &AppHandle, key: &AccountKey) {
    if key.provider_id.is_custom() {
      return;
    }
    let acc_opt = {
      let locked = self.inner.lock().await;
      locked
        .store
        .accounts
        .iter()
        .find(|a| &a.provider_id == &key.provider_id && a.uuid == key.uuid)
        .cloned()
    };
    let Some(acc) = acc_opt else {
      return;
    };
    let provider_label = resolve_provider(&acc.provider_id)
      .map(|s| s.info.short_name)
      .unwrap_or_else(|| acc.provider_id.as_str().to_string());

    if acc.auth_state == AuthState::LoggedOut {
      self
        .maybe_emit_account_health_alert(
          app,
          key,
          &acc.alias,
          &provider_label,
          "logged_out",
          self.notification_text(
            "登录态已失效，请在看板中重新登录或切换其他可用账号",
            "Your session has expired. Sign in again or switch to another account.",
          ),
        )
        .await;
      return;
    }
    self.clear_account_health_alert(key, "logged_out");

    let eval = evaluate_account_quota(&acc);
    if eval.depleted {
      self
        .maybe_emit_account_health_alert(
          app,
          key,
          &acc.alias,
          &provider_label,
          "quota_depleted",
          self.notification_text(
            "当前账号额度已耗尽，建议在看板中一键切换到其他可用账号",
            "This account has reached its usage limit. Switch to another account.",
          ),
        )
        .await;
    } else {
      self.clear_account_health_alert(key, "quota_depleted");
    }

    let now = now_ms();
    if let Some(exp) = acc.cookie_expires_at_ms {
      if exp <= now || exp.saturating_sub(now) <= 24 * 3600 * 1000 {
        let msg = if exp <= now {
          self.notification_text(
            "Cookie 已过期，请及时刷新或重新登录",
            "Your cookies have expired. Refresh or sign in again.",
          )
        } else {
          self.notification_text(
            "Cookie 将在 24 小时内过期，建议提前续签",
            "Your cookies expire within 24 hours.",
          )
        };
        self
          .maybe_emit_account_health_alert(
            app,
            key,
            &acc.alias,
            &provider_label,
            "cookie_expiring",
            msg,
          )
          .await;
      } else {
        self.clear_account_health_alert(key, "cookie_expiring");
      }
    }
  }

  pub async fn test_reply_notification(
    &self,
    app: &AppHandle,
    enable_popup: bool,
    enable_sound: bool,
  ) -> Result<(), String> {
    if !enable_popup && !enable_sound {
      return Err(self.notification_text(
        "请至少开启「系统弹窗通知」或「提示音」中的一项",
        "Enable system notifications or a notification sound.",
      ).to_string());
    }
    let title = self.notification_text("叠号 · 通知测试", "叠号 · Test notification");
    let body = self.notification_text("AI 回复通知已启用", "AI reply notifications are enabled.");
    let permission_error = self.notification_text(
      "系统通知权限未授予，请在系统设置中允许「叠号」发送通知",
      "Allow notifications for 叠号 in your system settings.",
    );
    let send_error = self.notification_text("发送测试通知失败", "Failed to send test notification");
    let task_error = self.notification_text("通知任务异常", "Notification task failed");
    let payload = AiReplyNotificationPayload {
      kind: "test".to_string(),
      title: title.to_string(),
      body: body.to_string(),
      provider_id: None,
      account_uuid: None,
      group_id: None,
      play_sound: enable_sound,
      show_popup: enable_popup,
      only_when_background: false,
      window_focused: true,
    };
    let _ = app.emit("ai-reply-notify", &payload);

    if enable_popup {
      let app_h = app.clone();
      tokio::task::spawn_blocking(move || -> Result<(), String> {
        use tauri_plugin_notification::{NotificationExt, PermissionState};
        let notif = app_h.notification();
        let mut perm = notif.permission_state().unwrap_or(PermissionState::Denied);
        if matches!(perm, PermissionState::Prompt | PermissionState::PromptWithRationale) {
          perm = notif.request_permission().unwrap_or(PermissionState::Denied);
        }
        if perm != PermissionState::Granted {
          return Err(permission_error.to_string());
        }
        notif
          .builder()
          .title(title)
          .body(body)
          .show()
          .map_err(|e| format!("{send_error}: {e}"))
      })
      .await
      .map_err(|e| format!("{task_error}: {e}"))??;
    }
    Ok(())
  }

  #[cfg(desktop)]
  pub fn toggle_main_window(app: &AppHandle) {
    let Some(win) = app.get_window("main") else {
      return;
    };
    let visible = win.is_visible().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    if visible && focused {
      let _ = win.hide();
    } else {
      let _ = win.unminimize();
      let _ = win.show();
      let _ = win.set_focus();
    }
  }

  #[cfg(desktop)]
  pub(crate) fn register_desktop_stop_shortcut(app: &AppHandle) {
    use tauri::Emitter;
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    let gs = app.global_shortcut();
    let _ = gs.on_shortcut("CommandOrControl+Shift+Escape", |app_cb, _hotkey, event| {
      if event.state == ShortcutState::Pressed {
        crate::desktop_tools::trigger_emergency_stop();
        let _ = app_cb.emit(
          "desktop-control-progress",
          crate::desktop_tools::DesktopControlProgress {
            active: false,
            step: 0,
            max_steps: 0,
            action: "已触发急停".to_string(),
            target_name: String::new(),
          },
        );
      }
    });
  }

  #[cfg(desktop)]
  async fn apply_global_shortcut_on(app: &AppHandle, shortcut: &str) -> Result<bool, String> {
    let trimmed = shortcut.trim().to_string();
    let app_handle = app.clone();
    tokio::task::spawn_blocking(move || {
      use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

      let gs = app_handle.global_shortcut();
      let _ = gs.unregister_all();
      Self::register_desktop_stop_shortcut(&app_handle);
      if trimmed.is_empty() {
        return Ok(false);
      }
      gs.on_shortcut(trimmed.as_str(), move |app_cb, _hotkey, event| {
        if event.state == ShortcutState::Pressed {
          Self::toggle_main_window(app_cb);
        }
      })
      .map_err(|e| format!("快捷键格式无效或已被其他应用占用: {e}"))?;
      Ok(true)
    })
    .await
    .map_err(|e| format!("应用全局快捷键中断: {e}"))?
  }

  pub(crate) fn snapshot_from_locked(locked: &InnerState) -> ManagerSnapshot {
    let (active_account, switching_account) = match &locked.active_slot {
      Some(slot) if slot.committed => (Some(slot.account_key.clone()), None),
      Some(slot) => (None, Some(slot.account_key.clone())),
      None => (None, None),
    };

    #[cfg(desktop)]
    let warm_accounts = locked
      .warm_pool
      .values()
      .filter(|e| e.paint_ready)
      .map(|e| e.account_key.clone())
      .collect::<Vec<_>>();

    #[cfg(not(desktop))]
    let warm_accounts = Vec::new();

    let mut providers = all_provider_infos();
    if !locked.store.settings.provider_order.is_empty() {
      let rank: HashMap<&str, usize> = locked
        .store
        .settings
        .provider_order
        .iter()
        .enumerate()
        .map(|(idx, id)| (id.as_str(), idx))
        .collect();
      providers.sort_by_key(|p| rank.get(p.id.as_str()).copied().unwrap_or(usize::MAX));
    }
    let account_errors = locked
      .account_page_errors
      .iter()
      .map(|(k, msg)| AccountPageError {
        provider_id: k.provider_id.clone(),
        uuid: k.uuid.clone(),
        message: msg.clone(),
      })
      .collect::<Vec<_>>();

    // Team mode project filtering: a logged-in non-admin only sees
    // group chats / work orders whose group id is in their projectIds.
    let team_session_user = if locked.store.settings.team_mode_enabled {
      locked.current_team_user_id.as_deref().and_then(|id| {
        locked
          .store
          .team_users
          .iter()
          .find(|u| u.id == id && !u.disabled)
      })
    } else {
      None
    };
    let project_filter = crate::team_accounts::project_filter(
      locked.store.settings.team_mode_enabled,
      team_session_user,
    );
    let group_chats: Vec<GroupChatRecord> = match project_filter {
      Some(projects) => locked
        .store
        .group_chats
        .iter()
        .filter(|g| projects.iter().any(|p| p == &g.id))
        .cloned()
        .collect(),
      None => locked.store.group_chats.clone(),
    };
    let work_orders: Vec<crate::storage::WorkOrder> = match project_filter {
      Some(projects) => locked
        .store
        .work_orders
        .iter()
        .filter(|o| {
          o.group_id
            .as_deref()
            .is_some_and(|gid| projects.iter().any(|p| p == gid))
        })
        .cloned()
        .collect(),
      None => locked.store.work_orders.clone(),
    };
    let active_group_id = match (&locked.active_group_id, project_filter) {
      (Some(id), Some(projects)) if !projects.iter().any(|p| p == id) => None,
      (other, _) => other.clone(),
    };

    // ---- Team-mode snapshot redaction (B-01) ----
    // Single-user and team admin keep the full snapshot (local
    // convenience). A logged-in non-admin gets working data with every
    // credential masked and execution configs blanked; anonymous
    // (team mode, not logged in) gets only the login shell.
    let team_mode = locked.store.settings.team_mode_enabled;
    let is_team_admin = team_session_user.is_some_and(|u| u.role.is_admin());
    let anonymous = team_mode && team_session_user.is_none();
    let restricted = team_mode && !is_team_admin;
    let mut settings = locked.store.settings.clone();
    let mut accounts = locked.store.accounts.clone();
    let mut external_agents = locked.store.external_agents.clone();
    let mut proxy_pools = locked.store.proxy_pools.clone();
    let mut tool_registry = locked.store.tool_registry.clone();
    let mut gateway_upstreams = locked.store.gateway_upstreams.clone();
    let mut cloud_account = locked
      .store
      .cloud_account
      .to_snapshot(crate::self_hosted_sync::official_server_url().as_deref());
    if restricted {
      use crate::team_accounts::{mask_secret, mask_url_credentials};
      settings.webdav.password = mask_secret(&settings.webdav.password);
      settings.webdav.auth_token = mask_secret(&settings.webdav.auth_token);
      settings.webdav.sync_passphrase = mask_secret(&settings.webdav.sync_passphrase);
      settings.webdav.url = mask_url_credentials(&settings.webdav.url);
      settings.browser_bridge.token = mask_secret(&settings.browser_bridge.token);
      settings.local_mcp.token = mask_secret(&settings.local_mcp.token);
      settings.local_gateway.api_key = mask_secret(&settings.local_gateway.api_key);
      if let Some(manual) = settings.relay_proxy.manual_url.take() {
        settings.relay_proxy.manual_url = Some(mask_url_credentials(&manual));
      }
      for channel in &mut settings.im_channels {
        channel.wechat_bot_token = mask_secret(&channel.wechat_bot_token);
        channel.qq_client_secret = mask_secret(&channel.qq_client_secret);
        channel.wechat_updates_buf.clear();
      }
      for server in &mut settings.mcp_servers {
        server.bearer_token = mask_secret(&server.bearer_token);
        server.command.clear();
        server.args.clear();
        server.url = mask_url_credentials(&server.url);
      }
      for account in &mut accounts {
        if let Some(proxy) = account.proxy_url.take() {
          account.proxy_url = Some(mask_url_credentials(&proxy));
        }
        account.proxy_session_nonce = None;
      }
      for agent in &mut external_agents {
        agent.api_key = mask_secret(&agent.api_key);
        agent.command.clear();
        agent.args.clear();
        agent.workdir = None;
        agent.base_url = mask_url_credentials(&agent.base_url);
      }
      for pool in &mut proxy_pools {
        pool.proxies = pool.proxies.iter().map(|p| mask_url_credentials(p)).collect();
        if let Some(sub) = pool.subscription_url.take() {
          pool.subscription_url = Some(mask_url_credentials(&sub));
        }
        for node in &mut pool.subscription_nodes {
          // Outbound JSON carries node credentials (uuid/password).
          node.outbound = serde_json::Value::Null;
        }
      }
      for tool in &mut tool_registry {
        for value in tool.env.values_mut() {
          *value = mask_secret(value);
        }
        tool.command.clear();
        tool.args_template.clear();
        tool.workdir = None;
        tool.url = mask_url_credentials(&tool.url);
      }
      for upstream in &mut gateway_upstreams {
        upstream.api_key = mask_secret(&upstream.api_key);
        upstream.base_url = mask_url_credentials(&upstream.base_url);
      }
      // R2-05: restricted members do not need sync identity, IM
      // allowlists/bindings, local paths, or endpoint hosts.
      settings.webdav.username.clear();
      settings.webdav.gist_id.clear();
      settings.webdav.slot_id.clear();
      settings.webdav.sync_device_id.clear();
      settings.download_directory = None;
      settings.translation_muse_uuids.clear();
      settings.reply_sound_custom_data_url = None;
      settings.reply_sound_custom_name = None;
      for channel in &mut settings.im_channels {
        channel.allowed_senders.clear();
        channel.target_group_id = None;
        channel.target_account = None;
      }
      for agent in &mut external_agents {
        agent.base_url.clear();
      }
      for tool in &mut tool_registry {
        tool.url.clear();
        tool.env.clear();
      }
      for upstream in &mut gateway_upstreams {
        upstream.base_url.clear();
      }
      for server in &mut settings.mcp_servers {
        server.url.clear();
      }
    }
    if anonymous {
      // R2-05: anonymous gets a settings skeleton only — team mode +
      // server URL + innocuous UI prefs. No IM/MCP/gateway/computer-
      // use/download/translation/reply-sound details.
      let mut skeleton = crate::storage::AppSettings::default();
      skeleton.team_mode_enabled = settings.team_mode_enabled;
      skeleton.team_server_url = settings.team_server_url.clone();
      skeleton.provider_order = settings.provider_order.clone();
      skeleton.ui_zoom_percent = settings.ui_zoom_percent;
      skeleton.minimize_to_tray = settings.minimize_to_tray;
      settings = skeleton;
      accounts.clear();
      external_agents.clear();
      proxy_pools.clear();
      tool_registry.clear();
      gateway_upstreams.clear();
      cloud_account.logged_in = false;
      cloud_account.user_id.clear();
      cloud_account.username.clear();
      cloud_account.device_id.clear();
      cloud_account.plan.clear();
    }
    let team_users: Vec<crate::team_accounts::TeamUserSnapshot> = if !restricted {
      locked
        .store
        .team_users
        .iter()
        .map(crate::team_accounts::TeamUserSnapshot::from)
        .collect()
    } else if let Some(user) = team_session_user {
      vec![crate::team_accounts::TeamUserSnapshot::from(user)]
    } else {
      Vec::new()
    };
    let team_audit = if restricted {
      Vec::new()
    } else {
      locked.store.team_audit.clone()
    };
    let visible_group_ids: HashSet<&str> =
      group_chats.iter().map(|g| g.id.as_str()).collect();
    let approval_grants: Vec<crate::storage::ApprovalGrant> = if anonymous {
      Vec::new()
    } else {
      locked
        .store
        .approval_grants
        .iter()
        .filter(|grant| {
          project_filter.is_none_or(|ids| {
            grant.group_id.as_ref().is_some_and(|id| ids.contains(id))
          })
        })
        .cloned()
        .collect()
    };
    let visible_approval_ids: HashSet<String> = approval_grants
      .iter()
      .map(|grant| grant.id.clone())
      .collect();
    let approval_actions: Vec<crate::storage::ApprovalActionRecord> = if anonymous {
      Vec::new()
    } else {
      locked
        .store
        .approval_actions
        .iter()
        .filter(|action| visible_approval_ids.contains(&action.grant_id))
        .cloned()
        .collect()
    };
    let approval_events: Vec<crate::storage::ApprovalEvent> = if anonymous {
      Vec::new()
    } else {
      locked
        .store
        .approval_events
        .iter()
        .filter(|event| {
          event.grant_id.is_empty() || visible_approval_ids.contains(&event.grant_id)
        })
        .cloned()
        .collect()
    };
    let history_starts: HashMap<String, usize> = locked
      .storage
      .history_starts()
      .into_iter()
      .filter(|(gid, _)| !restricted || visible_group_ids.contains(gid.as_str()))
      .collect();

    ManagerSnapshot {
      platform: current_platform_name(),
      providers,
      accounts,
      selected_provider_id: locked.selected_provider_id.clone(),
      active_account: if anonymous { None } else { active_account },
      switching_account: if anonymous { None } else { switching_account },
      warm_accounts: if anonymous { Vec::new() } else { warm_accounts },
      last_committed: if anonymous { None } else { locked.store.last_committed.clone() },
      pending_cleanup: if anonymous { Vec::new() } else { locked.store.pending_cleanup.clone() },
      conflicts: if anonymous { Vec::new() } else { locked.conflicts.clone() },
      notice: if anonymous { None } else { locked.notice.clone() },
      modal_active: locked.modal_active,
      settings,
      global_shortcut_active: locked.global_shortcut_active,
      global_shortcut_error: locked.global_shortcut_error.clone(),
      group_chats,
      history_starts,
      active_group_id,
      external_agents,
      cue_direct_chats: if anonymous { Vec::new() } else { locked.store.cue_direct_chats.clone() },
      proxy_pools,
      account_errors: if anonymous { Vec::new() } else { account_errors },
      cue_browser_waiting_uuid: if anonymous { None } else { locked.cue_browser_waiting_uuid.clone() },
      hark_browser_waiting_uuid: if anonymous { None } else { locked.hark_browser_waiting_uuid.clone() },
      dot_browser_waiting_uuid: if anonymous { None } else { locked.dot_browser_waiting_uuid.clone() },
      dot_oauth_authorize_url: if anonymous { None } else { locked.dot_oauth_authorize_url.clone() },
      official_relay_url: crate::sync_bundle::official_relay_url(),
      official_server_url: crate::self_hosted_sync::official_server_url(),
      protocol_capture_enabled: locked.protocol_capture_enabled,
      custom_providers: if anonymous { Vec::new() } else { locked.store.custom_providers.clone() },
      prompt_templates: if anonymous { Vec::new() } else { locked.store.prompt_templates.clone() },
      notes: if anonymous { Vec::new() } else { locked.store.notes.clone() },
      self_hosted_sync_status: if anonymous {
        Default::default()
      } else {
        locked.self_hosted_sync_status.clone()
      },
      local_device_id: if restricted {
        String::new()
      } else {
        locked.store.settings.webdav.sync_device_id.clone()
      },
      local_device_name: crate::self_hosted_sync::default_device_name(),
      remote_control_sync_allowed: crate::extensions::is_remote_control_sync_allowed(
        &locked.store.settings.webdav.url,
      ),
      cloud_account,
      team_templates: if anonymous { Vec::new() } else { locked.store.team_templates.clone() },
      role_methods: if anonymous { Vec::new() } else { locked.store.role_methods.clone() },
      work_orders,
      tool_registry,
      gateway_upstreams,
      team_users,
      team_session: team_session_user.map(crate::team_accounts::TeamSessionSnapshot::from),
      team_audit,
      team_positions: crate::team_accounts::team_positions(),
      prism_members: if anonymous { Vec::new() } else { locked.store.prism_members.clone() },
      decisions: locked.store.decisions.iter().filter(|r| {
        project_filter.is_none_or(|ids| r.group_id.as_ref().is_some_and(|id| ids.contains(id)))
      }).cloned().collect(),
      approval_grants,
      approval_actions,
      approval_events,
      home_todos: if anonymous {
        Vec::new()
      } else if restricted {
        let positions: Vec<String> = team_session_user
          .map(|u| u.positions.clone())
          .unwrap_or_default();
        locked
          .store
          .home_todos
          .iter()
          .filter(|t| t.position_id.trim().is_empty() || positions.contains(&t.position_id))
          .cloned()
          .collect()
      } else {
        locked.store.home_todos.clone()
      },
      calendar_events: if anonymous {
        Vec::new()
      } else if restricted {
        let positions: Vec<String> = team_session_user
          .map(|u| u.positions.clone())
          .unwrap_or_default();
        locked
          .store
          .calendar_events
          .iter()
          .filter(|e| e.position_id.trim().is_empty() || positions.contains(&e.position_id))
          .cloned()
          .collect()
      } else {
        locked.store.calendar_events.clone()
      },
      activity_prefs: if anonymous {
        Default::default()
      } else {
        locked.store.activity_prefs.clone()
      },
      project_card_prefs: if anonymous {
        Default::default()
      } else {
        locked.store.project_card_prefs.clone()
      },
      remote_hosts: if !anonymous && crate::extensions::is_remote_control_sync_allowed(
        &locked.store.settings.webdav.url,
      ) {
        locked.remote_hosts.values().cloned().collect()
      } else {
        Vec::new()
      },
      team_seat_directory: if anonymous {
        Vec::new()
      } else {
        crate::team_sync::seat_views(&locked.remote_seat_directory, now_ms())
      },
      seat_login_evidence_inbox: if anonymous {
        Vec::new()
      } else {
        locked.remote_seat_login_evidence.clone()
      },
      team_non_sensitive_sync: locked.store.settings.webdav.sync_non_sensitive_only,
    }
  }

  fn resolve_account_pool_route_candidates(
    store: &AccountsStoreFile,
    pool_id: &str,
    account_uuid: &str,
    provider_id: &str,
    alias: Option<&str>,
    session_nonce: Option<&str>,
    preferred_node_id: Option<&str>,
    expand_rand: bool,
  ) -> Result<Option<(String, Vec<(String, String, Url)>, usize, bool, bool)>, String> {
    let Some(pool) = store.proxy_pools.iter().find(|p| p.id == pool_id) else {
      return Ok(None);
    };
    let sb_nodes = crate::singbox_sidecar::get_pool_local_nodes(&pool.id);
    let mut candidates: Vec<(String, String, Url)> =
      Vec::with_capacity(pool.proxies.len() + sb_nodes.len());
    for raw in &pool.proxies {
      let resolved = platform::resolve_proxy_url_template_with_session(
        raw,
        provider_id,
        account_uuid,
        alias,
        session_nonce,
        expand_rand,
      );
      if let Some(url) = platform::parse_account_proxy(&resolved)? {
        candidates.push((format!("manual:{raw}"), raw.clone(), url));
      }
    }
    for n in sb_nodes {
      #[cfg(mobile)]
      if !pool.subscription_nodes.iter().any(|node| node.enabled && node.id == n.node_id) {
        continue;
      }
      #[cfg(mobile)]
      let proxy_url = if expand_rand {
        n.url
      } else {
        let port = n.url.port().ok_or_else(|| "订阅节点缺少本地端口".to_string())?;
        Url::parse(&format!("socks5h://127.0.0.1:{port}")).map_err(|error| error.to_string())?
      };
      #[cfg(desktop)]
      let proxy_url = n.url;
      candidates.push((n.node_id, n.name, proxy_url));
    }
    if let Some(preferred) = preferred_node_id
      .map(str::trim)
      .filter(|id| !id.is_empty())
    {
      candidates.retain(|(id, _, _)| id == preferred);
    }
    if candidates.is_empty() {
      return Ok(None);
    }
    let clean_pref = preferred_node_id.map(str::trim).filter(|s| !s.is_empty());
    let (active_idx, pinned) = match clean_pref.and_then(|pref| {
      candidates.iter().position(|(id, _, _)| id == pref)
    }) {
      Some(idx) => (idx, true),
      None => (
        crate::proxy_bridge::hash_pool_node_index(account_uuid, candidates.len()),
        false,
      ),
    };
    Ok(Some((
      pool.name.clone(),
      candidates,
      active_idx,
      pinned,
      pool.dynamic_rotating,
    )))
  }

  #[allow(dead_code)]
  pub async fn app_data_dir(&self) -> PathBuf {
    self.inner.lock().await.app_data_dir.clone()
  }

  #[cfg(desktop)]
  #[allow(dead_code)]
  pub async fn resolve_external_proxy_url(
    &self,
    scope_id: &str,
    platform_tag: &str,
    label: Option<&str>,
    proxy_pool_id: Option<&str>,
    proxy_url: Option<&str>,
  ) -> Result<Option<Url>, String> {
    let locked = self.inner.lock().await;
    if let Some(pool_id) = proxy_pool_id.map(str::trim).filter(|s| !s.is_empty()) {
      if let Some((_, candidates, active_idx, pinned, dynamic_rotating)) =
        Self::resolve_account_pool_route_candidates(
          &locked.store,
          pool_id,
          scope_id,
          platform_tag,
          label,
          None,
          None,
          false,
        )?
      {
        let urls = candidates.into_iter().map(|(_, _, u)| u).collect();
        let preferred_idx = if pinned { Some(active_idx) } else { None };
        let local_url = crate::proxy_bridge::resolve_pool_http_proxy(
          scope_id,
          pool_id,
          urls,
          preferred_idx,
          dynamic_rotating,
        )?;
        return Ok(Some(local_url));
      }
      return Err("绑定的代理池没有可用节点".to_string());
    }
    if let Some(raw_proxy) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
      let expanded = platform::resolve_proxy_url_template_with_session(
        raw_proxy,
        platform_tag,
        scope_id,
        label,
        None,
        false,
      );
      return platform::parse_account_proxy(&expanded);
    }
    Ok(None)
  }

  pub(crate) fn resolve_account_effective_proxy(
    store: &AccountsStoreFile,
    account: &AccountRecord,
  ) -> Result<Option<Url>, String> {
    // WKWebsiteDataStore is keyed by UUID alone, even across providers.
    // Refuse ambiguous imported profiles without rewriting either login.
    if store.accounts.iter().filter(|a| a.uuid.eq_ignore_ascii_case(&account.uuid)).nth(1).is_some() {
      return Err("网页资料标识重复，已停止加载以免串号。请检查账号导入记录。".to_string());
    }
    if let Some(pool_id) = account.proxy_pool_id.as_deref() {
      if let Some((_, candidates, active_idx, pinned, dynamic_rotating)) =
        Self::resolve_account_pool_route_candidates(
          store,
          pool_id,
          &account.uuid,
          account.provider_id.as_str(),
          Some(&account.alias),
          account.proxy_session_nonce.as_deref(),
          account.proxy_pool_node_id.as_deref(),
          false,
        )?
      {
        let urls = candidates.into_iter().map(|(_, _, u)| u).collect();
        let preferred_idx = if pinned { Some(active_idx) } else { None };
        let local_url = crate::proxy_bridge::resolve_pool_http_proxy(
          &account.uuid,
          pool_id,
          urls,
          preferred_idx,
          dynamic_rotating,
        )?;
        return Ok(Some(local_url));
      }
      return Err("绑定的代理池或指定节点不可用，已阻止直连".to_string());
    }
    let resolved_single = platform::resolve_proxy_url_template_with_session(
      account.proxy_url.as_deref().unwrap_or_default(),
      account.provider_id.as_str(),
      &account.uuid,
      Some(&account.alias),
      account.proxy_session_nonce.as_deref(),
      false,
    );
    if account.proxy_pool_id.is_none()
      && account.proxy_via_relay
      && !resolved_single.trim().is_empty()
      && store.settings.relay_proxy.enabled
    {
      if let Some(chained) = crate::singbox_sidecar::get_chained_account_proxy(&account.uuid) {
        let local_url = crate::proxy_bridge::resolve_pool_http_proxy(
          &account.uuid,
          "__relay_chain__",
          vec![chained],
          Some(0),
          false,
        )?;
        return Ok(Some(local_url));
      }
      #[cfg(any(desktop, mobile))]
      if crate::singbox_sidecar::resolve_relay_outbound(
        &store.settings.relay_proxy,
        &store.proxy_pools,
      )
      .is_some()
      {
        return Err("中转链式代理未就绪，已阻止绕过中转直连".to_string());
      }
    }
    platform::parse_account_proxy(&resolved_single)
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  fn sync_bound_pool_routes(store: &AccountsStoreFile, pool_id: &str) {
    #[cfg(desktop)]
    {
      let Some(pool) = store.proxy_pools.iter().find(|p| p.id == pool_id) else {
        return;
      };
      let mut has_template = false;
      let mut parsed: Vec<Url> = Vec::new();
      for p in &pool.proxies {
        if platform::proxy_url_has_account_template(p) {
          has_template = true;
        }
        if let Ok(Some(u)) = platform::parse_account_proxy(p) {
          parsed.push(u);
        }
      }
      parsed.extend(crate::singbox_sidecar::get_pool_local_proxies(&pool.id));
      if !has_template && !parsed.is_empty() {
        crate::proxy_bridge::sync_pool_routes(&pool.id, &parsed, pool.dynamic_rotating);
      }
    }
    for acc in store
      .accounts
      .iter()
      .filter(|a| a.proxy_pool_id.as_deref() == Some(pool_id))
    {
      if let Ok(Some((_, candidates, active_idx, pinned, dynamic_rotating))) =
        Self::resolve_account_pool_route_candidates(
          store,
          pool_id,
          &acc.uuid,
          acc.provider_id.as_str(),
          Some(&acc.alias),
          acc.proxy_session_nonce.as_deref(),
          acc.proxy_pool_node_id.as_deref(),
          false,
        )
      {
        let urls = candidates.into_iter().map(|(_, _, u)| u).collect();
        let preferred_idx = if pinned { Some(active_idx) } else { None };
        crate::proxy_bridge::update_account_pool_route_if_present(
          &acc.uuid,
          pool_id,
          urls,
          preferred_idx,
          dynamic_rotating,
        );
      } else {
        crate::proxy_bridge::update_account_pool_route_if_present(
          &acc.uuid, pool_id, Vec::new(), None, false,
        );
      }
    }
  }

  fn expand_proxy_pool_entries(raw_lines: &[String]) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in raw_lines {
      let trimmed = raw.trim();
      if trimmed.is_empty() || trimmed.starts_with('#') {
        continue;
      }
      if let Some((prefix, range_part)) = trimmed.rsplit_once(':') {
        let range_clean = range_part.trim_end_matches('/');
        if let Some((start_s, end_s)) = range_clean.split_once('-') {
          if !start_s.is_empty()
            && !end_s.is_empty()
            && start_s.bytes().all(|b| b.is_ascii_digit())
            && end_s.bytes().all(|b| b.is_ascii_digit())
          {
            let start_p: u16 = start_s.parse().map_err(|_| format!("端口范围无效: {trimmed}"))?;
            let end_p: u16 = end_s.parse().map_err(|_| format!("端口范围无效: {trimmed}"))?;
            if start_p == 0 || end_p < start_p || end_p - start_p > 100 {
              return Err(format!("端口范围无效或跨度过大(最多100个): {trimmed}"));
            }
            for port in start_p..=end_p {
              let candidate = format!("{prefix}:{port}");
              let parsed = platform::parse_account_proxy(&candidate)?
                .ok_or_else(|| format!("代理地址无效: {candidate}"))?;
              let normalized = platform::format_account_proxy(&parsed);
              if seen.insert(normalized.clone()) {
                out.push(normalized);
              }
            }
            continue;
          }
        }
      }
      let parsed = platform::parse_account_proxy(trimmed)?
        .ok_or_else(|| format!("代理地址无效: {trimmed}"))?;
      let normalized = platform::format_account_proxy(&parsed);
      if seen.insert(normalized.clone()) {
        out.push(normalized);
      }
    }
    if out.is_empty() {
      return Err("请至少输入一条有效代理地址".to_string());
    }
    Ok(out)
  }

  fn sync_chained_account_routes(store: &AccountsStoreFile) {
    for acc in &store.accounts {
      if acc.proxy_pool_id.is_none() && acc.proxy_via_relay {
        let urls: Vec<Url> = if store.settings.relay_proxy.enabled {
          crate::singbox_sidecar::get_chained_account_proxy(&acc.uuid)
            .into_iter()
            .collect()
        } else {
          Vec::new()
        };
        crate::proxy_bridge::update_account_pool_route_if_present(
          &acc.uuid,
          "__relay_chain__",
          urls,
          Some(0),
          false,
        );
      }
    }
  }

  pub(crate) async fn sync_singbox_runtime(&self, app: &AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
      let (pools, relay_proxy, accounts) = {
        let locked = self.inner.lock().await;
        (
          locked.store.proxy_pools.clone(),
          locked.store.settings.relay_proxy.clone(),
          locked.store.accounts.clone(),
        )
      };
      crate::singbox_sidecar::sync_runtime(app, &pools, &relay_proxy, &accounts).await?;
      let store_snapshot = {
        let locked = self.inner.lock().await;
        locked.store.clone()
      };
      for pool in &pools {
        Self::sync_bound_pool_routes(&store_snapshot, &pool.id);
      }
      Self::sync_chained_account_routes(&store_snapshot);
    }
    #[cfg(mobile)]
    {
      let _ = app;
      static SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
      let _sync_guard = SYNC_LOCK.lock().await;
      let (pools, relay_proxy, accounts) = {
        let locked = self.inner.lock().await;
        (
          locked.store.proxy_pools.clone(),
          locked.store.settings.relay_proxy.clone(),
          locked.store.accounts.clone(),
        )
      };
      let result = crate::singbox_sidecar::sync_runtime(&pools, &relay_proxy, &accounts).await;
      let locked = self.inner.lock().await;
      for pool in &locked.store.proxy_pools {
        Self::sync_bound_pool_routes(&locked.store, &pool.id);
      }
      Self::sync_chained_account_routes(&locked.store);
      for account in &locked.store.accounts {
        if account.proxy_pool_id.as_ref().is_none_or(|pool_id| {
          !locked.store.proxy_pools.iter().any(|pool| &pool.id == pool_id)
        }) && !account.proxy_via_relay
        {
          crate::proxy_bridge::update_account_pool_route_if_present(
            &account.uuid, "", Vec::new(), None, false,
          );
        }
      }
      result?;
    }
    Ok(())
  }

  pub(crate) fn emit_snapshot(&self, app: &AppHandle, snap: &ManagerSnapshot) {
    let _ = app.emit("manager-state-changed", snap);
  }

  fn emit_stream_text(app: &AppHandle, key: &str, id: &str, content: &str) -> bool {
    app.emit_to("manager", "manager-stream-text", (key, id, content)).is_ok()
  }

  pub async fn get_snapshot(&self) -> ManagerSnapshot {
    let mut locked = self.inner.lock().await;
    locked.self_hosted_sync_status = self.self_hosted_rt.status();
    Self::snapshot_from_locked(&locked)
  }

  pub(crate) async fn emit_current_snapshot(&self, app: &AppHandle) {
    let snap = self.get_snapshot().await;
    self.emit_snapshot(app, &snap);
  }

  pub async fn storage_error(&self) -> Option<String> {
    self.inner.lock().await.storage.error().map(str::to_owned)
  }

  /// 1134:按群+内容针全史准确查询——审批信封稳定请求号核对专用通道;
  /// 与 load_chat_history 同一项目访问闸门,不得跨群查询
  pub async fn find_group_messages_by_content(
    &self, group_id: &str, needle: String,
  ) -> Result<Vec<(String, usize, String)>, String> {
    self
      .require_team_project_access("查询群聊消息内容", group_id, false)
      .await?;
    let directory = self.app_data_dir().await;
    let owner = format!("group:{group_id}");
    tokio::task::spawn_blocking(move || AccountStorage::find_message_ids_by_content(&directory, &owner, &needle))
      .await.map_err(|error| format!("查询群聊消息失败：{error}"))?
  }

  pub async fn load_chat_history(&self, owner: String, before: usize) -> Result<Vec<GroupChatMessage>, String> {
    if let Some(group_id) = owner.strip_prefix("group:") {
      self
        .require_team_project_access("读取群聊历史", group_id, false)
        .await?;
    }
    let directory = self.app_data_dir().await;
    tokio::task::spawn_blocking(move || AccountStorage::history(&directory, &owner, before))
      .await.map_err(|error| format!("读取历史消息失败：{error}"))?
  }

  pub async fn run_startup_tasks(self: &Arc<Self>, app: &AppHandle) {
    if self.storage_error().await.is_some() {
      return;
    }
    #[cfg(desktop)]
    {
      let initial_shortcut = {
        let locked = self.inner.lock().await;
        locked.store.settings.global_shortcut.clone()
      };
      let shortcut_res = Self::apply_global_shortcut_on(app, &initial_shortcut).await;
      let mut locked = self.inner.lock().await;
      match shortcut_res {
        Ok(active) => {
          locked.global_shortcut_active = active;
          locked.global_shortcut_error = None;
        }
        Err(err) => {
          locked.global_shortcut_active = false;
          locked.global_shortcut_error = Some(err);
        }
      }
      drop(locked);
      if let Err(err) = self.sync_singbox_runtime(app).await {
        let mut locked = self.inner.lock().await;
        locked.notice = Some(err);
      }
      #[cfg(any(target_os = "macos", windows))]
      {
        let mgr_cue = Arc::clone(self);
        let app_cue = app.clone();
        tauri::async_runtime::spawn(async move {
          let _ = mgr_cue.ensure_cue_listener(&app_cue).await;
        });
      }
      {
        let bridge_cfg = {
          let locked = self.inner.lock().await;
          locked.store.settings.browser_bridge.clone()
        };
        if bridge_cfg.enabled {
          self
            .browser_bridge
            .sync_with_config(Arc::clone(self), app.clone(), bridge_cfg)
            .await;
        }
      }
      {
        let local_mcp_cfg = {
          let locked = self.inner.lock().await;
          locked.store.settings.local_mcp.clone()
        };
        if local_mcp_cfg.enabled {
          self
            .local_mcp
            .sync_with_config(Arc::clone(self), local_mcp_cfg)
            .await;
        }
      }
      {
        let (gateway_cfg, gateway_upstreams) = {
          let locked = self.inner.lock().await;
          (
            locked.store.settings.local_gateway.clone(),
            locked.store.gateway_upstreams.clone(),
          )
        };
        if gateway_cfg.enabled {
          self.local_gateway.sync(gateway_cfg, gateway_upstreams).await;
        }
      }
      {
        let im_cfgs = {
          let locked = self.inner.lock().await;
          locked.store.settings.im_channels.clone()
        };
        if im_cfgs.iter().any(|c| c.enabled) {
          self
            .im_channels
            .sync_channels(Arc::clone(self), app.clone(), im_cfgs);
        }
      }
      self.start_webview_reply_notify_watcher(app.clone());
    }

    #[cfg(mobile)]
    {
      let fallback_dev_id = {
        let mut locked = self.inner.lock().await;
        locked.store.settings.webdav.ensure_device_id()
      };
      let (stable_id, _) =
        crate::self_hosted_sync::resolve_stable_device_identity(app, &fallback_dev_id).await;
      {
        let mut locked = self.inner.lock().await;
        if locked.store.settings.webdav.sync_device_id != stable_id {
          locked.store.settings.webdav.sync_device_id = stable_id;
          locked.persist_or_notify(MessageWrites::Unchanged);
        }
      }
      if let Err(err) = self.sync_singbox_runtime(app).await {
        self.inner.lock().await.notice = Some(err);
      }
      let mgr = Arc::clone(self);
      let app_clone = app.clone();
      let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(raw_json) = body {
          if let Ok(evt) =
            serde_json::from_str::<crate::platform::mobile::MobileSessionEvent>(&raw_json)
          {
            let mgr_inner = Arc::clone(&mgr);
            let app_inner = app_clone.clone();
            tauri::async_runtime::spawn(async move {
              mgr_inner.handle_mobile_event(&app_inner, evt).await;
            });
          }
        }
        Ok(())
      });
      let _ = crate::platform::mobile::subscribe_events(app, channel).await;
    }

    #[cfg(desktop)]
    self.start_decision_scheduler(app);
    self.start_webview_auto_approve_watcher(app.clone());
    crate::extensions::start_pro_background_services(app.clone(), Arc::clone(self)).await;
    self.retry_pending_cleanups(app).await;
    {
      let webdav_cfg = {
        let locked = self.inner.lock().await;
        locked.store.settings.webdav.clone()
      };
      self
        .self_hosted_rt
        .sync_with_config(Arc::clone(self), app.clone(), webdav_cfg);
      // 启动即触发一次云端自动拉取：实时通道只推增量事件，初始整包
      // 不拉会导致多端启动后状态滞后直到手动同步。内部含 auto_sync_enabled/
      // 口令长度/auto_pull_on_startup/冲突守卫，不满足时静默返回。
      {
        let mgr_pull = Arc::clone(self);
        let app_pull = app.clone();
        tauri::async_runtime::spawn(async move {
          mgr_pull.run_cloud_auto_pull(&app_pull, true).await;
        });
      }
      self.emit_current_snapshot(app).await;
    }

    let mgr_sh_dirty = Arc::clone(self);
    let app_sh_dirty = app.clone();
    tauri::async_runtime::spawn(async move {
      let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(3));
      interval.tick().await;
      loop {
        interval.tick().await;
        let cur_ver = mgr_sh_dirty.store_mutation_version.load(Ordering::SeqCst);
        let pushed_ver = mgr_sh_dirty
          .last_pushed_mutation_version
          .load(Ordering::SeqCst);
        if cur_ver == 0 || cur_ver == pushed_ver {
          continue;
        }
        let sh_ready = {
          let locked = mgr_sh_dirty.inner.lock().await;
          let w = &locked.store.settings.webdav;
          locked.conflicts.is_empty()
            && w.provider == CloudSyncProvider::SelfHosted
            && w.auto_sync_enabled
            && w.sync_realtime_enabled
            && !w.url.trim().is_empty()
            && !w.auth_token.trim().is_empty()
            && w.sync_passphrase.trim().chars().count() >= 4
        };
        if !sh_ready {
          continue;
        }
        tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;
        mgr_sh_dirty.run_cloud_auto_push(&app_sh_dirty, true).await;
      }
    });

    let mgr_periodic = Arc::clone(self);
    let app_periodic = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;
      mgr_periodic
        .run_cloud_auto_pull(&app_periodic, true)
        .await;
      #[cfg(desktop)]
      mgr_periodic.schedule_pending_auth_scan(&app_periodic);
      let lw_keys: Vec<AccountKey> = {
        let locked = mgr_periodic.inner.lock().await;
        locked
          .store
          .accounts
          .iter()
          .filter(|a| {
            a.auth_state == AuthState::Authenticated
              && (a.provider_id.is_cue()
                || ((a.provider_id.is_xiaodou() || a.provider_id.is_dot()) && a.lightweight_chat))
          })
          .map(|a| AccountKey {
            provider_id: a.provider_id.clone(),
            uuid: a.uuid.clone(),
          })
          .collect()
      };
      for key in lw_keys {
        if key.provider_id.is_cue() {
          let _ = mgr_periodic.refresh_cue_account_status(&app_periodic, &key.uuid).await;
        } else {
          let _ = mgr_periodic
            .refresh_lightweight_account_status(&app_periodic, key, false)
            .await;
        }
      }

      let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(60));
      interval.tick().await;
      loop {
        interval.tick().await;
        let interval_mins = {
          let locked = mgr_periodic.inner.lock().await;
          locked.store.settings.silent_sync_interval_mins
        };
        if interval_mins > 0 {
          mgr_periodic.trigger_silent_sync(&app_periodic, false).await;
        }
        mgr_periodic
          .run_cloud_auto_push(&app_periodic, false)
          .await;
      }
    });

    #[cfg(desktop)]
    {
      let mgr_reclaim = Arc::clone(self);
      let app_reclaim = app.clone();
      tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(30));
        interval.tick().await;
        loop {
          interval.tick().await;
          mgr_reclaim.reclaim_idle_desktop_webviews(&app_reclaim).await;
        }
      });
    }

    let candidate = {
      let mut locked = self.inner.lock().await;
      if !locked.conflicts.is_empty() || locked.notice.is_some() {
        None
      } else if let Some(key) = locked.store.last_committed.clone() {
        let in_cleanup = locked.store.pending_cleanup.contains(&key);
        let exists = locked
          .store
          .accounts
          .iter()
          .any(|a| a.provider_id == key.provider_id && a.uuid == key.uuid);
        let enabled = resolve_provider(&key.provider_id)
          .is_some_and(|spec| spec.info.enabled);
        if in_cleanup || !exists {
          locked.store.last_committed = None;
          locked.persist_or_notify(MessageWrites::Unchanged);
          locked.notice = Some("上次记录的账号键不存在或已清理，已回到管理页".to_string());
          None
        } else if !enabled {
          None
        } else {
          locked.selected_provider_id = key.provider_id.clone();
          Some(key)
        }
      } else {
        None
      }
    };

    #[cfg(mobile)]
    let candidate: Option<AccountKey> = {
      let _ = candidate;
      None
    };

    let had_startup_candidate = candidate.is_some();
    if let Some(key) = candidate {
      let _ = self.switch_account_internal(app, key, true).await;
    } else {
      let snap = self.get_snapshot().await;
      self.emit_snapshot(app, &snap);
    }

    let mgr_prewarm = Arc::clone(self);
    let app_prewarm = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(std::time::Duration::from_millis(600)).await;
      mgr_prewarm.prewarm_next_cold_account(&app_prewarm).await;
      if !had_startup_candidate {
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        mgr_prewarm.prewarm_next_cold_account(&app_prewarm).await;
      }
    });
  }

  async fn retry_pending_cleanups(&self, app: &AppHandle) {
    let keys = {
      let locked = self.inner.lock().await;
      locked.store.pending_cleanup.clone()
    };
    if keys.is_empty() {
      return;
    }

    for key in keys {
      let deleted = self.delete_profile_for_key(app, &key.uuid).await;
      if deleted.is_ok() {
        let mut locked = self.inner.lock().await;
        locked.store.pending_cleanup.retain(|k| k != &key);
        locked.persist_or_notify(MessageWrites::Unchanged);
      }
    }
  }

  async fn delete_profile_for_key(&self, app: &AppHandle, uuid_str: &str) -> Result<(), String> {
    #[cfg(desktop)]
    {
      let app_data_dir = {
        let locked = self.inner.lock().await;
        locked.app_data_dir.clone()
      };
      platform::delete_desktop_profile(app, &app_data_dir, uuid_str).await
    }
    #[cfg(mobile)]
    {
      crate::platform::mobile::delete_profile(app, uuid_str).await
    }
    #[cfg(all(not(desktop), not(mobile)))]
    {
      let _ = (app, uuid_str);
      Ok(())
    }
  }

  #[cfg(desktop)]
  fn close_warm_entry(app: &AppHandle, entry: WarmDesktopEntry) {
    entry.alive_flag.store(false, Ordering::SeqCst);
    if entry.readiness.borrow().is_ok() {
      let _ = entry.readiness.send_replace(Err("该账号页面已关闭".to_string()));
    }
    entry.probe_notify.notify_one();
    if let Some(popup_label) = entry.popup_label {
      if let Some(popup_win) = app.get_webview_window(&popup_label) {
        let _ = popup_win.close();
      }
    }
    if let Some(wv) = app.get_webview(&entry.webview_label) {
      let _ = wv.hide();
      let _ = wv.close();
    }
  }

  #[cfg(desktop)]
  fn group_needs_auth_members(locked: &InnerState) -> HashSet<AccountKey> {
    locked
      .active_group_id
      .as_ref()
      .and_then(|gid| locked.store.group_chats.iter().find(|g| &g.id == gid))
      .map(|g| {
        g.messages
          .iter()
          .filter(|m| m.status == GroupReplyStatus::NeedsAuth)
          .filter_map(|m| m.sender.clone())
          .collect()
      })
      .unwrap_or_default()
  }

  #[cfg(desktop)]
  fn normalized_proxy_group(store: &AccountsStoreFile, account: &AccountRecord) -> (ProviderId, String) {
    if let Some(pool_id) = account.proxy_pool_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
      if let Some(pool) = store.proxy_pools.iter().find(|p| p.id == pool_id) {
        let has_template = pool
          .proxies
          .iter()
          .any(|p| platform::proxy_url_has_account_template(p));
        if pool.dynamic_rotating || has_template {
          return (account.provider_id.clone(), format!("dynamic:{}", account.uuid));
        }
        let node_key = account
          .proxy_pool_node_id
          .as_deref()
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .map(|s| format!("node:{s}"))
          .unwrap_or_else(|| {
            let total = pool.proxies.len() + pool.subscription_nodes.iter().filter(|n| n.enabled).count();
            if total <= 1 {
              "single".to_string()
            } else {
              format!("slot:{}", crate::proxy_bridge::hash_pool_node_index(&account.uuid, total))
            }
          });
        return (account.provider_id.clone(), format!("pool:{pool_id}:{node_key}"));
      }
    }
    let raw_proxy = account
      .proxy_url
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .unwrap_or("");
    if raw_proxy.is_empty() {
      return (account.provider_id.clone(), String::new());
    }
    if platform::proxy_url_has_rand_template(raw_proxy) {
      return (account.provider_id.clone(), format!("dynamic:{}", account.uuid));
    }
    let resolved = platform::resolve_proxy_url_template_with_session(
      raw_proxy,
      account.provider_id.as_str(),
      &account.uuid,
      Some(&account.alias),
      account.proxy_session_nonce.as_deref(),
      false,
    )
    .to_ascii_lowercase();
    (account.provider_id.clone(), resolved)
  }

  #[cfg(desktop)]
  fn proxy_group_for_key(locked: &InnerState, key: &AccountKey) -> (ProviderId, String) {
    locked
      .store
      .accounts
      .iter()
      .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
      .map(|a| Self::normalized_proxy_group(&locked.store, a))
      .unwrap_or_else(|| (key.provider_id.clone(), String::new()))
  }

  #[cfg(desktop)]
  fn has_warm_proxy_conflict(locked: &InnerState, key: &AccountKey) -> bool {
    let target_group = Self::proxy_group_for_key(locked, key);
    if let Some(slot) = &locked.active_slot {
      if slot.account_key != *key && Self::proxy_group_for_key(locked, &slot.account_key) == target_group {
        return true;
      }
    }
    locked
      .warm_pool
      .keys()
      .any(|k| *k != *key && Self::proxy_group_for_key(locked, k) == target_group)
  }

  #[cfg(desktop)]
  fn evict_same_proxy_group_warm_entries(
    app: &AppHandle,
    locked: &mut InnerState,
    keep_key: &AccountKey,
  ) {
    let target_group = Self::proxy_group_for_key(locked, keep_key);
    let needs_auth_members = Self::group_needs_auth_members(locked);
    let victims: Vec<AccountKey> = locked
      .warm_pool
      .keys()
      .filter(|k| {
        *k != keep_key
          && Self::proxy_group_for_key(locked, k) == target_group
          && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
          && locked.in_flight_group_members.get(*k).copied().unwrap_or(0) == 0
          && !needs_auth_members.contains(*k)
      })
      .cloned()
      .collect();
    for victim in victims {
      if let Some(entry) = locked.warm_pool.remove(&victim) {
        Self::close_warm_entry(app, entry);
      }
    }
  }

  #[cfg(desktop)]
  fn evict_warm_pool_if_needed(
    app: &AppHandle,
    locked: &mut InnerState,
    protect: Option<&AccountKey>,
    max_len: usize,
  ) {
    let needs_auth_members = Self::group_needs_auth_members(locked);

    while locked.warm_pool.len() > max_len {
      let victim_key = locked
        .warm_pool
        .iter()
        .filter(|(k, _)| {
          Some(*k) != protect
            && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
            && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == *k)
            && locked.in_flight_group_members.get(*k).copied().unwrap_or(0) == 0
            && !needs_auth_members.contains(*k)
        })
        .min_by_key(|(_, entry)| (entry.last_used_ms, entry.view_instance_id))
        .map(|(k, _)| k.clone());
      let Some(victim) = victim_key else {
        break;
      };
      if let Some(entry) = locked.warm_pool.remove(&victim) {
        Self::close_warm_entry(app, entry);
      }
    }
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  fn effective_max_warm_views(settings: &AppSettings) -> usize {
    normalize_max_warm_desktop_views(settings.max_warm_desktop_views) as usize
  }

  #[cfg(desktop)]
  async fn reclaim_idle_desktop_webviews(&self, app: &AppHandle) {
    let now = now_ms();
    let snap_opt = {
      let mut locked = self.inner.lock().await;
      let needs_auth_members = Self::group_needs_auth_members(&locked);
      let idle_reclaim_mins = locked.store.settings.idle_reclaim_mins;
      let max_warm = Self::effective_max_warm_views(&locked.store.settings);
      let isolate_same_proxy = locked.store.settings.isolate_same_proxy_keep_alive;
      let mut closed_any = false;

      // Do not reclaim any previously used view here. It may hold a draft,
      // a running job, a popup or an approval awaiting the operator.
      #[cfg(target_os = "macos")]
      if desktop_load::memory_pressure() {
        let unused: Vec<_> = locked.warm_pool.iter()
          .filter(|(k, e)| {
            e.last_used_ms == 0 && e.paint_ready && e.popup_label.is_none()
              && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
              && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == *k)
              && !locked.in_flight_group_members.keys().any(|m| base_account_key(m) == **k)
              && !locked.in_flight_protocol_muse.contains_key(*k)
              && !needs_auth_members.contains(*k)
          })
          .map(|(k, _)| k.clone()).collect();
        for k in unused {
          if let Some(entry) = locked.warm_pool.remove(&k) {
            Self::close_warm_entry(app, entry);
            closed_any = true;
          }
        }
      }

      if isolate_same_proxy {
        let mut all_entries: Vec<(AccountKey, u64)> = locked
          .warm_pool
          .iter()
          .filter(|(k, entry)| {
            entry.paint_ready
              && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
              && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == *k)
              && locked.in_flight_group_members.get(*k).copied().unwrap_or(0) == 0
              && !needs_auth_members.contains(*k)
          })
          .map(|(k, entry)| (k.clone(), entry.last_used_ms))
          .collect();
        all_entries.sort_by_key(|(_, last_used)| *last_used);
        let mut group_counts: HashMap<(ProviderId, String), usize> = HashMap::new();
        for k in locked.warm_pool.keys() {
          *group_counts
            .entry(Self::proxy_group_for_key(&locked, k))
            .or_insert(0) += 1;
        }
        if let Some(slot) = &locked.active_slot {
          if !locked.warm_pool.contains_key(&slot.account_key) {
            *group_counts
              .entry(Self::proxy_group_for_key(&locked, &slot.account_key))
              .or_insert(0) += 1;
          }
        }
        let mut duplicate_victims: Vec<AccountKey> = Vec::new();
        for (victim, _) in &all_entries {
          let group = Self::proxy_group_for_key(&locked, victim);
          if group_counts.get(&group).copied().unwrap_or(0) > 1 {
            duplicate_victims.push(victim.clone());
            if let Some(cnt) = group_counts.get_mut(&group) {
              *cnt = cnt.saturating_sub(1);
            }
          }
        }
        for victim in duplicate_victims {
          if let Some(entry) = locked.warm_pool.remove(&victim) {
            Self::close_warm_entry(app, entry);
            closed_any = true;
          }
        }
      }

      if idle_reclaim_mins > 0 {
        let idle_ms = (idle_reclaim_mins as u64) * 60_000;
        let mut candidates: Vec<(AccountKey, u64)> = locked
          .warm_pool
          .iter()
          .filter(|(k, entry)| {
            entry.paint_ready
              && entry.last_used_ms > 0
              && now.saturating_sub(entry.last_used_ms) >= idle_ms
              && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
              && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == *k)
              && locked.in_flight_group_members.get(*k).copied().unwrap_or(0) == 0
              && !needs_auth_members.contains(*k)
          })
          .map(|(k, entry)| (k.clone(), entry.last_used_ms))
          .collect();
        candidates.sort_by_key(|(_, last_used)| *last_used);
        let keep_recent = (max_warm / 2).clamp(2, 6).min(locked.warm_pool.len());
        for (victim, _) in candidates {
          if locked.warm_pool.len() <= keep_recent {
            break;
          }
          if let Some(entry) = locked.warm_pool.remove(&victim) {
            Self::close_warm_entry(app, entry);
            closed_any = true;
          }
        }
      }

      if closed_any {
        Some(Self::snapshot_from_locked(&locked))
      } else {
        None
      }
    };

    if let Some(snap) = snap_opt {
      self.emit_snapshot(app, &snap);
    }

    #[cfg(windows)]
    {
      let suspend_candidates: Vec<(AccountKey, String, u64, Arc<AtomicBool>)> = {
        let locked = self.inner.lock().await;
        let needs_auth_members = Self::group_needs_auth_members(&locked);
        locked
          .warm_pool
          .iter()
          .filter(|(k, entry)| {
            !entry.suspended.load(Ordering::SeqCst)
              && entry.paint_ready
              && entry.popup_label.is_none()
              && entry.last_used_ms > 0
              && now.saturating_sub(entry.last_used_ms) >= 180_000
              && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(*k)
              && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == *k)
              && locked.in_flight_group_members.get(*k).copied().unwrap_or(0) == 0
              && !needs_auth_members.contains(*k)
          })
          .map(|(k, entry)| {
            (
              k.clone(),
              entry.webview_label.clone(),
              entry.view_instance_id,
              Arc::clone(&entry.suspended),
            )
          })
          .collect()
      };

      let busy_check_js = r#"(() => {
  try {
    const busy = Boolean(
      (window.__maamWebReplyTracker && window.__maamWebReplyTracker.pending) ||
      (window.__maamGroupJobs && Object.keys(window.__maamGroupJobs).length > 0)
    );
    return JSON.stringify({ busy });
  } catch (_) {
    return '{"busy":false}';
  }
})()"#;

      for (key, wv_label, vid, suspended_flag) in suspend_candidates {
        let Some(wv) = app.get_webview(&wv_label) else {
          continue;
        };
        if let Some(val) = Self::eval_json_callback(&wv, busy_check_js).await {
          if val.get("busy").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
          }
        }
        let still_idle = {
          let locked = self.inner.lock().await;
          locked.warm_pool.get(&key).is_some_and(|entry| {
            entry.view_instance_id == vid
              && !entry.suspended.load(Ordering::SeqCst)
              && entry.popup_label.is_none()
              && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(&key)
              && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == &key)
              && locked.in_flight_group_members.get(&key).copied().unwrap_or(0) == 0
          })
        };
        if !still_idle {
          continue;
        }
        let _ = wv.hide();
        if platform::try_suspend_windows_webview(&wv).await {
          let switched_back = {
            let locked = self.inner.lock().await;
            !locked.warm_pool.get(&key).is_some_and(|entry| {
              entry.view_instance_id == vid
                && entry.popup_label.is_none()
                && locked.active_slot.as_ref().map(|s| &s.account_key) != Some(&key)
                && !locked.desktop_extra_webviews.iter().any(|(ek, ..)| ek == &key)
                && locked.in_flight_group_members.get(&key).copied().unwrap_or(0) == 0
            })
          };
          if switched_back {
            platform::resume_windows_webview(&wv);
          } else {
            suspended_flag.store(true, Ordering::SeqCst);
          }
        }
      }
    }
  }

  async fn hide_foreground_slot(&self, app: &AppHandle, next_seq: u64, locked: &mut InnerState) {
    self.active_view_id.store(0, Ordering::SeqCst);
    if let Some(old_slot) = locked.active_slot.take() {
      #[cfg(desktop)]
      {
        let _ = next_seq;
        if let Some(entry) = locked.warm_pool.get_mut(&old_slot.account_key) {
          if let Some(popup_label) = entry.popup_label.take() {
            if let Some(popup_win) = app.get_webview_window(&popup_label) {
              let _ = popup_win.close();
            }
          }
          if let Some(wv) = app.get_webview(&entry.webview_label) {
            let _ = wv.hide();
          }
        }
      }
      #[cfg(mobile)]
      {
        let _ = old_slot;
        let _ = crate::platform::mobile::close_active_session(app, next_seq).await;
      }
    }
    #[cfg(desktop)]
    {
      if let Some(main_win) = app.get_window("main") {
        let _ = main_win.set_title(APP_TITLE);
      }
      Self::apply_desktop_layout_locked(app, locked);
    }
  }

  #[cfg(desktop)]
  fn set_right_webview_input_frozen(webview: &tauri::Webview, frozen: bool) {
    #[cfg(windows)]
    {
      let _ = webview.with_webview(move |pwv| unsafe {
        let mut hwnd = windows::Win32::Foundation::HWND::default();
        if pwv.controller().ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
          let _ = windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow(hwnd, !frozen);
        }
      });
    }

    if frozen {
      let _ = webview.eval(
        r#"(() => {
          try {
            document.documentElement.inert = true;
            document.activeElement?.blur?.();
            if (!document.getElementById('__mgr_freeze_shield__')) {
              const s = document.createElement('div');
              s.id = '__mgr_freeze_shield__';
              s.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:transparent;cursor:not-allowed;';
              for (const ev of ['mousedown','mouseup','click','keydown','keyup','keypress','focusin','wheel','touchstart']) {
                s.addEventListener(ev, (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
              }
              document.documentElement.appendChild(s);
            }
          } catch (_) {}
        })()"#,
      );
    } else {
      let _ = webview.eval(
        r#"(() => {
          try {
            document.documentElement.inert = false;
            document.getElementById('__mgr_freeze_shield__')?.remove();
          } catch (_) {}
        })()"#,
      );
    }
  }

  #[cfg(desktop)]
  pub(super) fn is_view_visible_for_popup(
    active_view_id: &AtomicU64,
    visible_extra_view_ids: &std::sync::Mutex<HashSet<u64>>,
    view_instance_id: u64,
  ) -> bool {
    active_view_id.load(Ordering::SeqCst) == view_instance_id
      || visible_extra_view_ids
        .lock()
        .map(|set| set.contains(&view_instance_id))
        .unwrap_or(false)
  }

  #[cfg(desktop)]
  fn sync_visible_extra_view_ids(&self, locked: &InnerState) {
    let mut set = self.visible_extra_view_ids.lock().unwrap();
    set.clear();
    if !locked.desktop_extra_blocked {
      for (key, ..) in &locked.desktop_extra_webviews {
        if let Some(entry) = locked.warm_pool.get(key) {
          set.insert(entry.view_instance_id);
        }
      }
    }
  }

  #[cfg(desktop)]
  fn resume_warm_entry_if_needed(
    app: &AppHandle,
    entry: &WarmDesktopEntry,
    auto_approve: bool,
  ) {
    if !entry.suspended.swap(false, Ordering::SeqCst) {
      return;
    }
    if let Some(wv) = app.get_webview(&entry.webview_label) {
      #[cfg(windows)]
      platform::resume_windows_webview(&wv);
      let sync_js = format!(
        "(() => {{ try {{ window.__maamAutoApprove = {}; if (typeof window.__maamSyncAutoApproveWatcher === 'function') window.__maamSyncAutoApproveWatcher(); if (window.__maamAutoApprove && typeof window.__maamScanAutoApprove === 'function') window.__maamScanAutoApprove(); }} catch (_) {{}} }})()",
        if auto_approve { "true" } else { "false" }
      );
      let _ = wv.eval(&sync_js);
    }
    entry.probe_notify.notify_one();
  }

  #[cfg(desktop)]
  fn apply_desktop_layout_locked(app: &AppHandle, locked: &InnerState) {
    let Some(main_win) = app.get_window("main") else {
      return;
    };
    if main_win.is_minimized().unwrap_or(false) {
      return;
    }
    let Ok(phys_size) = main_win.inner_size() else {
      return;
    };
    if phys_size.width == 0 || phys_size.height == 0 {
      return;
    }
    let Ok(scale) = main_win.scale_factor() else {
      return;
    };
    let (win_w, win_h) = (
      (phys_size.width as f64) / scale,
      (phys_size.height as f64) / scale,
    );

    let zoom_x = locked.desktop_css_zoom_x.clamp(0.5, 3.0);
    let zoom_y = locked.desktop_css_zoom_y.clamp(0.5, 3.0);
    let left_pane_w = (locked.desktop_left_pane_width * zoom_x).clamp(0.0, (win_w - 240.0).max(0.0));
    let top_offset_w = (locked.desktop_top_offset * zoom_y).clamp(0.0, (win_h - 120.0).max(0.0));
    let left_phys = ((left_pane_w * scale).round().max(0.0) as u32).min(phys_size.width);
    let top_phys = ((top_offset_w * scale).round().max(0.0) as u32).min(phys_size.height);
    let right_inset_phys = ((locked.desktop_right_inset * zoom_x * scale).round().max(0.0) as u32)
      .min(phys_size.width.saturating_sub(left_phys));
    let bottom_inset_phys = ((locked.desktop_bottom_inset * zoom_y * scale).round().max(0.0) as u32)
      .min(phys_size.height.saturating_sub(top_phys));
    let drawer_w = DESKTOP_RIGHT_DRAWER_WIDTH * zoom_x;
    let right_inset_logical = locked.desktop_right_inset * zoom_x;
    let drawer_open = locked.desktop_drawer_open && (win_w - left_pane_w - right_inset_logical) >= 605.0;
    let drawer_phys = if drawer_open {
      ((drawer_w * scale).round().max(0.0) as u32)
        .min(phys_size.width.saturating_sub(left_phys).saturating_sub(right_inset_phys))
    } else {
      0
    };
    let right_phys = phys_size
      .width
      .saturating_sub(left_phys)
      .saturating_sub(drawer_phys)
      .saturating_sub(right_inset_phys);
    let wv_height_phys = phys_size
      .height
      .saturating_sub(top_phys)
      .saturating_sub(bottom_inset_phys);

    let active_committed_label = locked.active_slot.as_ref().and_then(|slot| {
      let hiding_native_stage = slot.account_key.provider_id.is_external()
        || locked
          .store
          .accounts
          .iter()
          .find(|a| a.provider_id == slot.account_key.provider_id && a.uuid == slot.account_key.uuid)
          .is_some_and(Self::uses_native_direct_stage);
      let hiding_browser_wait = hiding_native_stage
        || (slot.account_key.provider_id.is_cue()
          && locked.cue_browser_waiting_uuid.as_deref() == Some(slot.account_key.uuid.as_str()))
        || (slot.account_key.provider_id.is_hark()
          && locked.hark_browser_waiting_uuid.as_deref() == Some(slot.account_key.uuid.as_str()));
      if slot.committed && !hiding_browser_wait {
        locked
          .warm_pool
          .get(&slot.account_key)
          .map(|e| e.webview_label.clone())
      } else {
        None
      }
    });

    let active_loading_label = locked.active_slot.as_ref().and_then(|slot| {
      if !slot.committed {
        locked
          .warm_pool
          .get(&slot.account_key)
          .map(|e| e.webview_label.clone())
      } else {
        None
      }
    });

    let stage_loading_behind = cfg!(target_os = "macos")
      && active_committed_label.is_none()
      && active_loading_label.is_some()
      && right_phys > 1
      && wv_height_phys > 1;
    let group_work_behind = cfg!(target_os = "macos")
      && active_committed_label.is_none()
      && right_phys > 1
      && wv_height_phys > 1;
    let group_work_offscreen_win = cfg!(windows)
      && right_phys > 1
      && wv_height_phys > 1;

    let mut extra_rects: HashMap<AccountKey, (i32, i32, u32, u32)> = HashMap::new();
    if !locked.desktop_extra_blocked {
      for (key, lx, ly, lw, lh) in &locked.desktop_extra_webviews {
        if !lw.is_finite() || !lh.is_finite() || !lx.is_finite() || !ly.is_finite() {
          continue;
        }
        let px = ((*lx * zoom_x) * scale).round().max(0.0) as u32;
        let py = ((*ly * zoom_y) * scale).round().max(0.0) as u32;
        if px >= phys_size.width || py >= phys_size.height {
          continue;
        }
        let pw = (((*lw * zoom_x) * scale).round().max(0.0) as u32)
          .min(phys_size.width.saturating_sub(px));
        let ph = (((*lh * zoom_y) * scale).round().max(0.0) as u32)
          .min(phys_size.height.saturating_sub(py));
        if pw > 1 && ph > 1 {
          extra_rects.insert(key.clone(), (px as i32, py as i32, pw, ph));
        }
      }
    }

    if let Some(mgr_wv) = app.get_webview("manager") {
      let _ = mgr_wv.set_bounds(tauri::Rect {
        position: tauri::PhysicalPosition::new(0, 0).into(),
        size: tauri::PhysicalSize::new(phys_size.width, phys_size.height).into(),
      });
    }

    let auto_approve = locked.store.settings.auto_approve;
    for entry in locked.warm_pool.values() {
      let keep_visible = Some(&entry.webview_label) == active_committed_label.as_ref()
        || (stage_loading_behind && Some(&entry.webview_label) == active_loading_label.as_ref())
        || extra_rects.contains_key(&entry.account_key);
      let keep_group_behind =
        group_work_behind && locked.in_flight_group_members.contains_key(&entry.account_key);
      let keep_group_offscreen_win = !keep_visible
        && group_work_offscreen_win
        && locked.in_flight_group_members.contains_key(&entry.account_key);
      if keep_group_behind {
        Self::resume_warm_entry_if_needed(app, entry, auto_approve);
        if let Some(wv) = app.get_webview(&entry.webview_label) {
          let _ = wv.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(left_phys as i32, top_phys as i32).into(),
            size: tauri::PhysicalSize::new(right_phys, wv_height_phys).into(),
          });
          let _ = wv.show();
        }
      } else if keep_group_offscreen_win {
        Self::resume_warm_entry_if_needed(app, entry, auto_approve);
        if let Some(wv) = app.get_webview(&entry.webview_label) {
          let offscreen_x = (phys_size.width.max(3000) + 1200) as i32;
          let park_w = right_phys.max(800);
          let park_h = wv_height_phys.max(600);
          let _ = wv.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(offscreen_x, top_phys as i32).into(),
            size: tauri::PhysicalSize::new(park_w, park_h).into(),
          });
          let _ = wv.show();
        }
      } else if !keep_visible {
        if let Some(wv) = app.get_webview(&entry.webview_label) {
          let _ = wv.hide();
        }
      }
    }

    #[cfg(target_os = "macos")]
    if group_work_behind {
      if let Some(mgr_wv) = app.get_webview("manager") {
        platform::raise_macos_webview_to_front(&mgr_wv);
      }
    }

    let has_active_committed = active_committed_label.is_some();
    if let Some(active_label) = active_committed_label {
      let active_in_extra = locked
        .active_slot
        .as_ref()
        .is_some_and(|s| extra_rects.contains_key(&s.account_key));
      if !active_in_extra {
        if let Some(acc_wv) = app.get_webview(&active_label) {
          if locked.modal_active || right_phys <= 1 || wv_height_phys <= 1 {
            let _ = acc_wv.hide();
            Self::set_right_webview_input_frozen(&acc_wv, locked.modal_active);
            if locked.modal_active && extra_rects.is_empty() {
              if let Some(mgr_wv) = app.get_webview("manager") {
                platform::raise_desktop_webview_to_front(&mgr_wv);
                let _ = mgr_wv.set_focus();
              }
            }
          } else {
            if let Some(entry) = locked
              .active_slot
              .as_ref()
              .and_then(|s| locked.warm_pool.get(&s.account_key))
            {
              Self::resume_warm_entry_if_needed(app, entry, auto_approve);
            }
            let _ = acc_wv.set_bounds(tauri::Rect {
              position: tauri::PhysicalPosition::new(left_phys as i32, top_phys as i32).into(),
              size: tauri::PhysicalSize::new(right_phys, wv_height_phys).into(),
            });
            #[cfg(target_os = "macos")]
            platform::apply_macos_webview_bottom_corners(&acc_wv, 19.0);
            let _ = acc_wv.show();
            platform::raise_desktop_webview_to_front(&acc_wv);
            Self::set_right_webview_input_frozen(&acc_wv, false);
          }
        }
      }
    } else if extra_rects.is_empty() {
      if let Some(mgr_wv) = app.get_webview("manager") {
        platform::raise_desktop_webview_to_front(&mgr_wv);
        #[cfg(target_os = "macos")]
        {
          if let Some(loading_label) =
            active_loading_label.filter(|_| right_phys > 1 && wv_height_phys > 1)
          {
            if let Some(loading_wv) = app.get_webview(&loading_label) {
              let _ = loading_wv.set_bounds(tauri::Rect {
                position: tauri::PhysicalPosition::new(left_phys as i32, top_phys as i32).into(),
                size: tauri::PhysicalSize::new(right_phys, wv_height_phys).into(),
              });
              platform::apply_macos_webview_bottom_corners(&loading_wv, 19.0);
              let _ = loading_wv.show();
              platform::raise_desktop_webview_to_front(&mgr_wv);
            }
          }
        }
      }
    }

    for (key, (px, py, pw, ph)) in &extra_rects {
      if let Some(entry) = locked.warm_pool.get(key) {
        Self::resume_warm_entry_if_needed(app, entry, auto_approve);
        if let Some(wv) = app.get_webview(&entry.webview_label) {
          let _ = wv.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(*px, *py).into(),
            size: tauri::PhysicalSize::new(*pw, *ph).into(),
          });
          #[cfg(target_os = "macos")]
          platform::apply_macos_webview_bottom_corners(&wv, 14.0);
          let _ = wv.show();
          platform::raise_desktop_webview_to_front(&wv);
          Self::set_right_webview_input_frozen(&wv, false);
        }
      }
    }
    if locked.desktop_extra_blocked {
      for (key, ..) in &locked.desktop_extra_webviews {
        if let Some(entry) = locked.warm_pool.get(key) {
          if let Some(wv) = app.get_webview(&entry.webview_label) {
            let _ = wv.hide();
          }
        }
      }
      if extra_rects.is_empty() && (!has_active_committed || locked.modal_active) {
        if let Some(mgr_wv) = app.get_webview("manager") {
          platform::raise_desktop_webview_to_front(&mgr_wv);
          let _ = mgr_wv.set_focus();
        }
      }
    }
  }

  #[cfg(desktop)]
  pub async fn recompute_desktop_bounds(&self, app: &AppHandle) {
    let locked = self.inner.lock().await;
    Self::apply_desktop_layout_locked(app, &locked);
  }
}

#[cfg(desktop)]
struct DesktopProbeResult {
  is_auth: bool,
  logged_out: bool,
  stale_session: bool,
  page_error: String,
  page_diag: String,
  typed: String,
  email: String,
  display_name: String,
  avatar: String,
  quota_text: String,
  quota_pct: Option<u8>,
  quota_detail: Option<QuotaDetail>,
  pending_hotkey: Option<u8>,
  muse_delivery: u8,
}
