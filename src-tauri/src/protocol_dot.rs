use crate::protocol_client::{build_protocol_http_client, ProtocolOutcome, ProtocolReply, SubmissionCheckpoint};
use crate::storage::QuotaDetail;
use base64::Engine as _;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;
use uuid::Uuid;

const DOT_WEB_ORIGIN: &str = "https://chatgpt.com";
const DOT_SESSION_URL: &str = "https://chatgpt.com/api/auth/session";
const DOT_BACKEND_API_BASE: &str = "https://chatgpt.com/backend-api";
const DOT_WHAM_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const DOT_ASB_GRPC_URL: &str = "https://codex-cloud-backend.chatgpt.com/grpc";
const DOT_THREAD_SERVICE: &str = "/oaiproto.codex_app_server_backend.ThreadService";
const DOT_PRODUCT_SKU: &str = "aeon";
const DOT_DESKTOP_USER_AGENT: &str = "Codex Desktop/26.1123.101703 (Mac OS; arm64)";
const DOT_DESKTOP_ORIGINATOR: &str = "Codex Desktop";

static DOT_DEVICE_ID: OnceLock<String> = OnceLock::new();

fn dot_device_id() -> &'static str {
  DOT_DEVICE_ID.get_or_init(|| Uuid::new_v4().to_string())
}

pub const DOT_OAUTH_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
pub const DOT_OAUTH_ISSUER: &str = "https://auth.openai.com";
pub const DOT_OAUTH_PORTS: [u16; 2] = [1455, 1457];
pub const DOT_OAUTH_CALLBACK_PATH: &str = "/auth/callback";
pub const DOT_OAUTH_SCOPE: &str = "openid profile email offline_access";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DotOAuthCredentials {
  pub access_token: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub refresh_token: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub id_token: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub account_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub plan_type: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub email: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub display_name: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub avatar_url: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DotManualCallbackInput {
  AuthCode {
    code: String,
    state: Option<String>,
  },
  AccessToken(String),
}

#[derive(Debug, Clone)]
pub struct DotSessionInfo {
  pub access_token: String,
  pub account_id: Option<String>,
  pub plan_type: Option<String>,
  pub display_name: Option<String>,
  pub email: Option<String>,
  pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DotRemoteMessage {
  pub id: String,
  pub role: String,
  pub content: String,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DotProfile {
  pub id: String,
  pub display_name: Option<String>,
  pub active_root_thread_id: Option<String>,
  pub messaging_room_id: Option<String>,
  pub aeon_kind: Option<String>,
  pub status: Option<String>,
  pub is_primary: bool,
  pub is_paused: bool,
  pub avatar_url: Option<String>,
  pub avatar_snapshot_pointer: Option<String>,
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
  val
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
}

fn extract_snapshot_asset_pointer(obj: &Value) -> Option<String> {
  non_empty_str(
    obj
      .get("avatar_manifest")
      .and_then(|m| m.get("snapshot"))
      .and_then(|s| s.get("asset_pointer")),
  )
}

fn parse_single_dot_profile(val: &Value) -> Option<DotProfile> {
  let obj = val.get("profile").filter(|v| v.is_object()).unwrap_or(val);
  let id = non_empty_str(obj.get("id"))?;
  Some(DotProfile {
    id,
    display_name: non_empty_str(obj.get("display_name")),
    active_root_thread_id: non_empty_str(obj.get("active_root_thread_id")),
    messaging_room_id: non_empty_str(obj.get("messaging_room_id")).or_else(|| {
      non_empty_str(
        obj
          .get("messaging_room_preview")
          .and_then(|p| p.get("id")),
      )
    }),
    aeon_kind: non_empty_str(obj.get("aeon_kind")),
    status: non_empty_str(obj.get("status")),
    is_primary: obj
      .get("is_primary")
      .and_then(|v| v.as_bool())
      .unwrap_or(false),
    is_paused: obj
      .get("is_paused")
      .and_then(|v| v.as_bool())
      .unwrap_or(false),
    avatar_url: non_empty_str(obj.get("avatar_url")),
    avatar_snapshot_pointer: extract_snapshot_asset_pointer(obj),
  })
}

pub fn parse_dot_profiles(val: &Value) -> Vec<DotProfile> {
  if let Some(items) = val.get("items").and_then(|v| v.as_array()) {
    return items.iter().filter_map(parse_single_dot_profile).collect();
  }
  if let Some(arr) = val.as_array() {
    return arr.iter().filter_map(parse_single_dot_profile).collect();
  }
  parse_single_dot_profile(val).into_iter().collect()
}

pub fn select_dot_profile(
  profiles: &[DotProfile],
  bound_thread_url: Option<&str>,
) -> Option<DotProfile> {
  let usable: Vec<&DotProfile> = profiles
    .iter()
    .filter(|p| {
      let st = p.status.as_deref().unwrap_or("");
      st != "deleting" && st != "disabled"
    })
    .collect();
  let pool: Vec<&DotProfile> = if usable.is_empty() {
    profiles.iter().collect()
  } else {
    usable
  };
  if pool.is_empty() {
    return None;
  }

  if let Some(bound_id) = bound_thread_url.and_then(extract_thread_id_from_url) {
    if let Some(matched) = pool.iter().find(|p| {
      p.id == bound_id
        || p.messaging_room_id.as_deref() == Some(bound_id.as_str())
        || p.active_root_thread_id.as_deref() == Some(bound_id.as_str())
    }) {
      return Some((*matched).clone());
    }
  }

  if let Some(primary) = pool.iter().find(|p| p.is_primary) {
    return Some((*primary).clone());
  }
  if let Some(active) = pool
    .iter()
    .find(|p| p.status.as_deref() == Some("active"))
  {
    return Some((*active).clone());
  }
  Some(pool[0].clone())
}

fn build_backend_api_headers(session: &DotSessionInfo) -> reqwest::header::HeaderMap {
  let mut h = reqwest::header::HeaderMap::new();
  h.insert(
    reqwest::header::USER_AGENT,
    reqwest::header::HeaderValue::from_static(DOT_DESKTOP_USER_AGENT),
  );
  h.insert(
    reqwest::header::HeaderName::from_static("originator"),
    reqwest::header::HeaderValue::from_static(DOT_DESKTOP_ORIGINATOR),
  );
  h.insert(
    reqwest::header::HeaderName::from_static("x-openai-web-frontend"),
    reqwest::header::HeaderValue::from_static("codex_webview"),
  );
  h.insert(
    reqwest::header::HeaderName::from_static("x-openai-codex-window-type"),
    reqwest::header::HeaderValue::from_static("electron"),
  );
  h.insert(
    reqwest::header::HeaderName::from_static("oai-language"),
    reqwest::header::HeaderValue::from_static("en"),
  );
  if let Ok(did) = reqwest::header::HeaderValue::from_str(dot_device_id()) {
    h.insert(reqwest::header::HeaderName::from_static("oai-did"), did);
  }
  h.insert(
    reqwest::header::ACCEPT,
    reqwest::header::HeaderValue::from_static("application/json"),
  );
  if let Ok(auth) =
    reqwest::header::HeaderValue::from_str(&format!("Bearer {}", session.access_token))
  {
    h.insert(reqwest::header::AUTHORIZATION, auth);
  }
  if let Some(ref aid) = session.account_id {
    if let Ok(v) = reqwest::header::HeaderValue::from_str(aid) {
      h.insert(
        reqwest::header::HeaderName::from_static("chatgpt-account-id"),
        v,
      );
    }
  }
  h
}

async fn backend_api_json(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  method: reqwest::Method,
  path: &str,
  body: Option<Value>,
) -> ProtocolOutcome<Value> {
  let url = format!("{DOT_BACKEND_API_BASE}{path}");
  let send_with = |cli: &reqwest::Client| {
    let mut req = cli
      .request(method.clone(), &url)
      .headers(build_backend_api_headers(session));
    if let Some(ref json_body) = body {
      req = req.json(json_body);
    }
    req.send()
  };

  let resp = match send_with(client).await {
    Ok(r) => r,
    Err(first_err) => {
      let is_transport = first_err.is_connect()
        || first_err.is_request()
        || first_err.is_timeout()
        || first_err.is_body();
      let is_message_send = method == reqwest::Method::POST
        && path.starts_with("/messaging/rooms/") && path.ends_with("/messages");
      if is_transport {
        crate::protocol_client::evict_protocol_http_client(proxy_url);
      }
      // A failed response does not prove that a room POST was never accepted.
      let safe_retry = !is_message_send;
      if is_transport && safe_retry {
        if let Ok(fresh_cli) =
          crate::protocol_client::build_fresh_protocol_http_client(proxy_url, 30)
        {
          match send_with(&fresh_cli).await {
            Ok(r) => r,
            Err(retry_err) => {
              return ProtocolOutcome::FallbackWebView(format!(
                "请求 Dot 接口失败: {}",
                crate::protocol_client::format_reqwest_error(&retry_err)
              ));
            }
          }
        } else {
          return ProtocolOutcome::FallbackWebView(format!(
            "请求 Dot 接口失败: {}",
            crate::protocol_client::format_reqwest_error(&first_err)
          ));
        }
      } else {
        return ProtocolOutcome::FallbackWebView(format!(
          "请求 Dot 接口失败: {}",
          crate::protocol_client::format_reqwest_error(&first_err)
        ));
      }
    }
  };
  let status = resp.status();
  let ctype = resp
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .unwrap_or("")
    .to_string();
  let raw = resp.text().await.unwrap_or_default();
  if is_cloudflare_html(status, &ctype, &raw) {
    return ProtocolOutcome::FallbackWebView("Dot 接口触发风控验证，请稍后重试".to_string());
  }
  let parsed: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
  if status.as_u16() == 401 {
    let msg = non_empty_str(
      parsed
        .get("detail")
        .and_then(|d| d.get("message").or(Some(d)))
        .or_else(|| parsed.get("message")),
    )
    .unwrap_or_else(|| "ChatGPT Dot 鉴权已过期，请重新登录".to_string());
    return ProtocolOutcome::NeedsAuth(msg);
  }
  if status.as_u16() == 403 {
    let msg = non_empty_str(
      parsed
        .get("detail")
        .and_then(|d| d.get("message").or(Some(d)))
        .or_else(|| parsed.get("message")),
    )
    .unwrap_or_else(|| "当前账号暂无 Dot 权限或需要 Plus / Pro 订阅".to_string());
    return ProtocolOutcome::FallbackWebView(msg);
  }
  if !status.is_success() {
    let snip: String = raw.trim().chars().take(180).collect();
    let msg = if snip.is_empty() {
      format!("Dot 接口 {path} 返回 HTTP {}", status.as_u16())
    } else {
      format!("Dot 接口 {path} 返回 HTTP {}: {snip}", status.as_u16())
    };
    return ProtocolOutcome::FallbackWebView(msg);
  }
  ProtocolOutcome::Ok(parsed)
}

async fn fetch_dot_profiles(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
) -> ProtocolOutcome<Vec<DotProfile>> {
  let val = match backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::GET,
    "/tbo?limit=25&include_room_preview=false",
    None,
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  ProtocolOutcome::Ok(parse_dot_profiles(&val))
}

async fn create_dot_profile(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
) -> ProtocolOutcome<DotProfile> {
  let val = match backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::POST,
    "/tbo",
    Some(serde_json::json!({
      "display_name": "Dot",
      "create_thread": true,
      "should_initialize": true,
    })),
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  match parse_single_dot_profile(&val) {
    Some(p) => ProtocolOutcome::Ok(p),
    None => ProtocolOutcome::FallbackWebView("创建 Dot 助手后未返回有效配置".to_string()),
  }
}

async fn ensure_dot_resumed(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  profile: &mut DotProfile,
) {
  if !profile.is_paused {
    return;
  }
  if let ProtocolOutcome::Ok(val) = backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::POST,
    &format!("/tbo/{}/runtime/resume", profile.id),
    None,
  )
  .await
  {
    if let Some(tid) = non_empty_str(val.get("thread_id")) {
      profile.active_root_thread_id = Some(tid);
    }
    profile.is_paused = false;
  }
}

async fn ensure_dot_messaging_room(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  profile: &mut DotProfile,
) -> ProtocolOutcome<String> {
  if let Some(ref rid) = profile.messaging_room_id {
    return ProtocolOutcome::Ok(rid.clone());
  }
  let val = match backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::POST,
    &format!("/tbo/{}/messaging-room", profile.id),
    None,
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  if let Some(updated) = parse_single_dot_profile(&val) {
    if let Some(rid) = updated.messaging_room_id {
      profile.messaging_room_id = Some(rid.clone());
      if updated.active_root_thread_id.is_some() {
        profile.active_root_thread_id = updated.active_root_thread_id;
      }
      return ProtocolOutcome::Ok(rid);
    }
  }
  if let Some(rid) = non_empty_str(val.get("messaging_room_id")) {
    profile.messaging_room_id = Some(rid.clone());
    return ProtocolOutcome::Ok(rid);
  }
  ProtocolOutcome::FallbackWebView("未能获取 Dot 聊天房间 ID".to_string())
}

pub fn extract_dot_avatar_candidates(
  profile: &DotProfile,
  room_val: Option<&Value>,
) -> Vec<String> {
  let mut out = Vec::new();
  let mut push_unique = |cand: Option<String>| {
    if let Some(s) = cand {
      if !out.contains(&s) {
        out.push(s);
      }
    }
  };

  push_unique(profile.avatar_snapshot_pointer.clone());
  push_unique(profile.avatar_url.clone());

  if let Some(members) = room_val.and_then(|v| v.get("members")).and_then(|m| m.as_array()) {
    let matched = members
      .iter()
      .find(|m| non_empty_str(m.get("aeon_id")).as_deref() == Some(profile.id.as_str()))
      .or_else(|| members.iter().find(|m| non_empty_str(m.get("aeon_id")).is_some()));

    if let Some(member) = matched {
      push_unique(extract_snapshot_asset_pointer(member));
      push_unique(non_empty_str(member.get("avatar_url")));
      if let Some(fid) = non_empty_str(member.get("avatar_file_id")) {
        if fid.starts_with("file-service://")
          || fid.starts_with("sediment://")
          || fid.starts_with("http://")
          || fid.starts_with("https://")
          || fid.starts_with('/')
        {
          push_unique(Some(fid));
        } else {
          push_unique(Some(format!("file-service://{fid}")));
        }
      }
    }
  }

  out
}

pub fn detect_image_mime(content_type: Option<&str>, bytes: &[u8]) -> Option<&'static str> {
  if let Some(ct) = content_type {
    let lower = ct
      .split(';')
      .next()
      .unwrap_or("")
      .trim()
      .to_ascii_lowercase();
    match lower.as_str() {
      "image/png" => return Some("image/png"),
      "image/webp" => return Some("image/webp"),
      "image/jpeg" | "image/jpg" => return Some("image/jpeg"),
      "image/gif" => return Some("image/gif"),
      "image/svg+xml" => return Some("image/svg+xml"),
      _ => {}
    }
  }
  if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
    return Some("image/png");
  }
  if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
    return Some("image/webp");
  }
  if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
    return Some("image/jpeg");
  }
  if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
    return Some("image/gif");
  }
  None
}

pub fn encode_avatar_data_url(content_type: Option<&str>, bytes: &[u8]) -> Option<String> {
  if bytes.is_empty() || bytes.len() > 340_000 {
    return None;
  }
  let mime = detect_image_mime(content_type, bytes)?;
  let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
  let data_url = format!("data:{mime};base64,{b64}");
  if data_url.len() < 480_000 {
    Some(data_url)
  } else {
    None
  }
}

async fn resolve_asset_pointer_download_url(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  pointer: &str,
) -> Option<String> {
  let file_id = pointer
    .strip_prefix("file-service://")
    .or_else(|| pointer.strip_prefix("sediment://"))?
    .trim()
    .trim_start_matches('/');
  if file_id.is_empty() {
    return None;
  }
  let ProtocolOutcome::Ok(val) = backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::GET,
    &format!("/files/download/{file_id}"),
    None,
  )
  .await
  else {
    return None;
  };
  non_empty_str(val.get("download_url"))
}

async fn download_avatar_as_data_url(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  raw_ref: &str,
) -> Option<String> {
  let trimmed = raw_ref.trim();
  if trimmed.is_empty() {
    return None;
  }
  if trimmed.starts_with("data:image/") {
    return if trimmed.len() < 480_000 {
      Some(trimmed.to_string())
    } else {
      None
    };
  }

  let resolved_url = if trimmed.starts_with("file-service://") || trimmed.starts_with("sediment://")
  {
    resolve_asset_pointer_download_url(client, proxy_url, session, trimmed).await?
  } else if trimmed.starts_with('/') {
    format!("{DOT_WEB_ORIGIN}{trimmed}")
  } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
    trimmed.to_string()
  } else {
    return None;
  };

  let parsed = Url::parse(&resolved_url).ok()?;
  let is_openai_host = parsed
    .host_str()
    .map(|h| {
      let lower = h.to_ascii_lowercase();
      lower == "chatgpt.com"
        || lower.ends_with(".chatgpt.com")
        || lower == "openai.com"
        || lower.ends_with(".openai.com")
    })
    .unwrap_or(false);

  let mut req = client.get(resolved_url);
  if is_openai_host {
    req = req.headers(build_backend_api_headers(session));
  }
  let resp = req.send().await.ok()?;
  if !resp.status().is_success() {
    return None;
  }
  let ctype = resp
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .map(ToString::to_string);
  let bytes = resp.bytes().await.ok()?;
  encode_avatar_data_url(ctype.as_deref(), &bytes)
}

pub async fn fetch_dot_avatar_data_url(
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  bound_thread_url: Option<&str>,
) -> Option<String> {
  let client = build_protocol_http_client(proxy_url, 20).ok()?;
  let ProtocolOutcome::Ok(profiles) = fetch_dot_profiles(&client, proxy_url, session).await else {
    return None;
  };
  let profile = select_dot_profile(&profiles, bound_thread_url)?;

  let mut tried = HashSet::new();
  for cand in extract_dot_avatar_candidates(&profile, None) {
    if !tried.insert(cand.clone()) {
      continue;
    }
    if let Some(data_url) = download_avatar_as_data_url(&client, proxy_url, session, &cand).await {
      return Some(data_url);
    }
  }

  let room_id = profile.messaging_room_id.as_deref()?;
  let ProtocolOutcome::Ok(room_val) = backend_api_json(
    &client,
    proxy_url,
    session,
    reqwest::Method::GET,
    &format!("/messaging/rooms/{room_id}"),
    None,
  )
  .await
  else {
    return None;
  };

  for cand in extract_dot_avatar_candidates(&profile, Some(&room_val)) {
    if !tried.insert(cand.clone()) {
      continue;
    }
    if let Some(data_url) = download_avatar_as_data_url(&client, proxy_url, session, &cand).await {
      return Some(data_url);
    }
  }

  None
}

#[derive(Debug, Default)]
struct RoomInfoSnapshot {
  dot_member_user_ids: HashSet<String>,
  baseline_msg_ids: HashSet<String>,
}

async fn fetch_room_info(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  room_id: &str,
) -> ProtocolOutcome<RoomInfoSnapshot> {
  let val = match backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::GET,
    &format!("/messaging/rooms/{room_id}"),
    None,
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let mut snap = RoomInfoSnapshot::default();
  if let Some(members) = val.get("members").and_then(|v| v.as_array()) {
    for m in members {
      if non_empty_str(m.get("aeon_id")).is_some() {
        if let Some(uid) = non_empty_str(m.get("account_user_id")) {
          snap.dot_member_user_ids.insert(uid);
        }
      }
    }
  }
  if let Some(latest) = val.get("latest_messages").and_then(|v| v.as_array()) {
    for msg in latest {
      if let Some(id) = non_empty_str(msg.get("id")) {
        snap.baseline_msg_ids.insert(id);
      }
    }
  }
  ProtocolOutcome::Ok(snap)
}

// Preserve explicit public image parts through the direct-chat Markdown
// cache path. Private handles, signed URLs and opaque assets stay opaque.
fn visible_dot_node(node: &Value) -> bool {
  !matches!(node.get("channel").and_then(Value::as_str), Some("analysis"))
    && !["/is_hidden", "/hidden", "/metadata/is_hidden", "/metadata/hidden", "/metadata/is_visually_hidden_from_conversation"]
      .iter()
      .any(|path| node.pointer(path).and_then(Value::as_bool) == Some(true))
    && !node.get("deleted_at").is_some_and(|v| !v.is_null() && v.as_str() != Some(""))
}

fn shareable_dot_node(part: &Value) -> bool {
  visible_dot_node(part)
    && part.get("is_private").and_then(Value::as_bool) != Some(true)
    && part.get("is_public").and_then(Value::as_bool) != Some(false)
    && !matches!(part.get("visibility").and_then(Value::as_str), Some("private" | "restricted"))
}

fn direct_dot_image(part: &Value) -> Option<String> {
  if !shareable_dot_node(part) {
    return None;
  }
  let image = ["content_type", "type", "mime_type", "mimeType"].iter().any(|name| {
    matches!(part.get(*name).and_then(Value::as_str),
      Some("image" | "image_url" | "image_asset_pointer" | "output_image" | "image/png" | "image/jpeg" | "image/webp" | "image/gif"))
  });
  if !image {
    return None;
  }
  // Do not drop a public original because an earlier field is an opaque
  // reference, signed URL or unavailable preview. Never rewrite URLs.
  let raw = ["/public_url", "/image_url/url", "/image_url", "/url", "/download_url", "/asset_pointer"]
    .iter().filter_map(|path| part.pointer(path).and_then(Value::as_str)).map(str::trim)
    .find(|raw| raw.len() <= 2048 && !raw.contains(['(', ')', '<', '>', '[', ']', '?', '#', '@', '\\'])
      && !raw.chars().any(|c| c.is_whitespace() || c.is_control())
      && crate::protocol_client::is_safe_public_url(raw, true))?;
  Some(format!("![图片]({raw})"))
}

// Only explicit, visible image fields are eligible. Never follow pointers or
// request a signed URL. All downloads remain behind the existing media cache.
fn append_direct_images(msg: &Value, pieces: &mut Vec<String>) {
  if !shareable_dot_node(msg) || msg.get("content").is_some_and(|v| !shareable_dot_node(v)) {
    return;
  }
  let mut add = |part: &Value| {
    if let Some(markdown) = direct_dot_image(part) {
      if !pieces.iter().any(|s| s.contains(&markdown)) {
        pieces.push(markdown);
      }
    }
  };
  if let Some(content) = msg.get("content") {
    add(content);
  }
  for path in ["/content/parts", "/content/attachments", "/attachments", "/metadata/attachments", "/files"] {
    if let Some(parts) = msg.pointer(path).and_then(Value::as_array) {
      for part in parts {
        add(part);
      }
    }
  }
}

// Only use the Dot static media domains, never app/API endpoints or
// arbitrary Markdown destinations. A chain may contribute images only.
fn dot_media_origin(raw: &str) -> bool {
  let Ok(url) = Url::parse(raw) else { return false };
  url.scheme() == "https" && url.port().is_none() && url.username().is_empty()
    && url.password().is_none() && url.query().is_none() && url.fragment().is_none()
    && !raw.contains(['%', '@', '\\'])
    && url.host_str().is_some_and(|host| ["oaistatic.com", "oaiusercontent.com"]
      .iter().any(|base| crate::providers::host_matches(host, base)))
}

fn append_dot_markdown_images(text: &str, pieces: &mut Vec<String>) {
  if text.contains("```") { return; }
  for part in text.split("![").skip(1) {
    let Some((label, target)) = part.split_once("](") else { continue };
    let Some((url, _)) = target.split_once(')') else { continue };
    if label.contains(['[', ']', '\n']) || url.len() > 2048 || !dot_media_origin(url)
      || !url.rsplit_once('.').is_some_and(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg")) {
      continue;
    }
    if let Some(md) = direct_dot_image(&serde_json::json!({"type":"image", "url":url})) {
      if !pieces.contains(&md) { pieces.push(md); }
    }
  }
}

fn dot_assistant_node(msg: &Value) -> bool {
  shareable_dot_node(msg) && msg.get("content").is_none_or(shareable_dot_node)
    && msg.pointer("/author/role").and_then(Value::as_str) == Some("assistant")
}

fn dot_item_role(item: &Value) -> Option<&str> {
  item.get("role").or_else(|| item.pointer("/author/role")).and_then(Value::as_str)
}

fn dot_assistant_item(item: &Value) -> bool {
  if !shareable_dot_node(item) || item.get("content").is_some_and(|c| !shareable_dot_node(c)) {
    return false;
  }
  let role = dot_item_role(item);
  if role.is_some_and(|r| r != "assistant") { return false; }
  if let Some(raw) = item.get("raw_messages").and_then(Value::as_array).filter(|v| !v.is_empty()) {
    if raw.iter().any(|row| dot_item_role(row) == Some("user")) { return false; }
    return raw.iter().any(dot_assistant_node);
  }
  role == Some("assistant") || non_empty_str(item.get("sender_aeon_id")).is_some()
}

fn append_dot_assistant_images(msg: &Value, parts: &mut Vec<String>) {
  append_direct_images(msg, parts);
  if let Some(text) = msg.pointer("/content/text").and_then(Value::as_str) {
    append_dot_markdown_images(text, parts);
  }
  for part in msg.pointer("/content/parts").and_then(Value::as_array).into_iter().flatten() {
    if shareable_dot_node(part) {
      if let Some(text) = part.as_str().or_else(|| part.get("text").and_then(Value::as_str)) {
        append_dot_markdown_images(text, parts);
      }
    }
  }
}

fn dot_assistant_images(item: &Value) -> Vec<String> {
  let mut parts = Vec::new();
  if !dot_assistant_item(item) { return parts; }
  let raw_iter = item.get("raw_messages").and_then(Value::as_array).into_iter().flatten();
  let shared_user_container = dot_item_role(item) == Some("user")
    || item.get("raw_messages").and_then(Value::as_array).into_iter().flatten()
      .any(|m| dot_item_role(m) == Some("user"));
  for msg in std::iter::once(item).filter(|_| !shared_user_container)
    .chain(raw_iter.filter(|m| dot_assistant_node(m))) {
    append_dot_assistant_images(msg, &mut parts);
  }
  parts
}

fn dot_reply_parent(item: &Value) -> Option<&str> {
  let mut parent = None;
  for path in ["/reply_to_message_id", "/reply_to_id", "/reply_to/id"] {
    if let Some(id) = item.pointer(path).and_then(Value::as_str).filter(|s| !s.is_empty()) {
      if parent.is_some() && parent != Some(id) { return Some(""); }
      parent = Some(id);
    }
  }
  parent
}

// Some room payloads put the user echo and the assistant raw rows in one
// container. Only the exact verified echo may use this path: choose the one
// user row belonging to this request, stop before the next user row, and never
// treat outer/user attachments as assistant output.
fn dot_shared_turn_assistant_nodes<'a>(echo: &'a Value, request: &str) -> Result<Vec<&'a Value>, String> {
  let Some(raw) = echo.get("raw_messages").and_then(Value::as_array).filter(|v| !v.is_empty()) else {
    return Ok(Vec::new());
  };
  let users: Vec<usize> = raw.iter().enumerate()
    .filter_map(|(idx, row)| (dot_item_role(row) == Some("user")).then_some(idx))
    .collect();
  let outer_start = parse_dot_item_created_at_ms(echo);
  let (start, end, anchor_time, end_time) = if users.is_empty() {
    if raw.iter().filter(|row| dot_assistant_node(row)).any(|row| {
      row.get("request_id").and_then(Value::as_str) != Some(request)
    }) {
      return Err("Dot 共用容器缺少下一轮用户边界，且助手记录未全部带本轮编号。未重发".into());
    }
    (0, raw.len(), outer_start, 0)
  } else {
    let anchor = if users.len() == 1 {
      users[0]
    } else {
      let matching: Vec<usize> = users.iter().copied().filter(|&idx| {
        raw[idx].get("request_id").and_then(Value::as_str).is_some_and(|r| !r.is_empty() && r == request)
      }).collect();
      if matching.len() != 1 {
        return Err("Dot 共用容器包含多条用户消息，无法区分本轮。未重发".into());
      }
      matching[0]
    };
    if raw[anchor].get("request_id").and_then(Value::as_str)
      .is_some_and(|r| !r.is_empty() && r != request) {
      return Err("Dot 共用容器的用户记录带有其他轮次编号。未重发".into());
    }
    let next_user = users.iter().copied().find(|&idx| idx > anchor);
    let user_time = parse_dot_item_created_at_ms(&raw[anchor]);
    let next_time = next_user.map(|idx| parse_dot_item_created_at_ms(&raw[idx])).unwrap_or(0);
    (anchor + 1, next_user.unwrap_or(raw.len()), if user_time == 0 { outer_start } else { user_time }, next_time)
  };

  let mut rows = Vec::new();
  for row in &raw[start..end] {
    if !dot_assistant_node(row) { continue; }
    if row.get("request_id").and_then(Value::as_str)
      .is_some_and(|r| !r.is_empty() && r != request) {
      return Err("Dot 共用容器的助手记录带有其他轮次编号。未重发".into());
    }
    let at = parse_dot_item_created_at_ms(row);
    if anchor_time != 0 && at != 0 && at < anchor_time {
      return Err("Dot 共用容器内回复时间早于本次发送，无法核对。未重发".into());
    }
    if end_time != 0 && at != 0 && at >= end_time {
      return Err("Dot 共用容器内回复时间与下一轮重合，无法核对。未重发".into());
    }
    rows.push(row);
  }
  Ok(rows)
}

fn dot_shared_turn_images(echo: &Value, request: &str) -> Result<Vec<String>, String> {
  let rows = dot_shared_turn_assistant_nodes(echo, request)?;
  let mut parts = Vec::new();
  for row in rows {
    append_dot_assistant_images(row, &mut parts);
  }
  Ok(parts)
}

// The page can be newest-first. Resolve only explicit ancestry, never an
// adjacent assistant, a user, a hidden/tool node, a duplicate ID or a cycle.
fn dot_assistant_chain(
  items: &[Value], sent: Option<&str>, request: Option<&str>, assistant: Option<&str>,
  baseline: Option<&HashSet<String>>,
) -> HashSet<String> {
  let mut chain = HashSet::new();
  let mut unique = HashSet::new();
  let mut duplicate = HashSet::new();
  for id in items.iter().filter_map(|m| m.get("id").and_then(Value::as_str)) {
    if !unique.insert(id) { duplicate.insert(id); }
  }
  if let Some(known) = assistant.filter(|id| direct_anchor_id(id) && !unique.contains(id)) {
    chain.insert(known.to_string());
  }
  let candidates: Vec<_> = items.iter().filter_map(|m| {
    let id = m.get("id")?.as_str()?;
    if Some(id) == sent || !direct_anchor_id(id) || duplicate.contains(id)
      || baseline.is_some_and(|set| set.contains(id)) || !dot_assistant_item(m) {
      return None;
    }
    Some((id, dot_reply_parent(m), m.get("request_id").and_then(Value::as_str)))
  }).collect();
  for _ in 0..candidates.len().min(30) {
    let before = chain.len();
    for &(id, parent, req) in &candidates {
      let linked = match parent {
        Some(p) => direct_anchor_id(p) && (Some(p) == sent || chain.contains(p)),
        None => Some(id) == assistant || request.is_some_and(|r| !r.is_empty() && Some(r) == req),
      };
      if linked { chain.insert(id.to_string()); }
    }
    if chain.len() == before { break; }
  }
  chain
}

fn dot_generation_in_progress(item: &Value) -> bool {
  item.get("generation")
    .and_then(|g| g.get("status"))
    .and_then(Value::as_str)
    .is_some_and(|st| matches!(st, "in_progress" | "queued" | "pending" | "running" | "streaming"))
}

fn extract_raw_message_text(msg: &Value, direct: bool) -> String {
  if !visible_dot_node(msg) {
    return String::new();
  }
  let author_role = msg
    .get("author")
    .and_then(|a| a.get("role"))
    .and_then(|v| v.as_str())
    .unwrap_or("");
  if author_role != "assistant" {
    return String::new();
  }
  let content = &msg["content"];
  if !visible_dot_node(content) {
    return String::new();
  }
  let mut pieces = Vec::new();
  if !matches!(content.get("content_type").and_then(Value::as_str), None | Some("text" | "multimodal_text")) {
    if direct {
      append_direct_images(msg, &mut pieces);
    }
    return pieces.join("\n");
  }
  if let Some(parts) = content.get("parts").and_then(|v| v.as_array()) {
    for part in parts {
      if let Some(s) = part.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
          pieces.push(trimmed.to_string());
        }
      } else if visible_dot_node(part) {
        if let Some(s) = non_empty_str(part.get("text")) {
          pieces.push(s);
        }
      }
    }
  }
  if pieces.is_empty() {
    if let Some(s) = non_empty_str(content.get("text")) {
      pieces.push(s);
    }
  }
  if direct {
    append_direct_images(msg, &mut pieces);
  }
  pieces.join("\n")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DotRoomMessage {
  pub id: String,
  pub text: String,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DotFollowupMeta {
  pub room_id: String,
  pub sent_msg_id: Option<String>,
  pub sent_req_id: String,
  pub dot_member_user_ids: HashSet<String>,
  pub baseline_msg_ids: HashSet<String>,
  pub initial_remote_ids: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DotSendResult {
  pub reply: ProtocolReply,
  pub followup_meta: Option<DotFollowupMeta>,
  pub complete: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct RoomReplySnapshot {
  pub text: String,
  pub in_progress: bool,
  pub messages: Vec<DotRoomMessage>,
}

fn parse_iso8601_utc_ms(raw: &str) -> Option<u64> {
  let s = raw.trim();
  let (date_part, rest) = s.split_once('T')?;
  let mut dp = date_part.split('-');
  let y = dp.next()?.parse::<i64>().ok()?;
  let m = dp.next()?.parse::<i64>().ok()?;
  let d = dp.next()?.parse::<i64>().ok()?;
  if dp.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
    return None;
  }
  let time_core = rest.trim_end_matches('Z').split(['+', '-', '.']).next()?;
  let mut tp = time_core.split(':');
  let hh = tp.next()?.parse::<i64>().ok()?;
  let mm = tp.next()?.parse::<i64>().ok()?;
  let ss = tp.next().and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
  if !(0..=23).contains(&hh) || !(0..=59).contains(&mm) || !(0..=60).contains(&ss) {
    return None;
  }
  let y_adj = y - i64::from(m <= 2);
  let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
  let yoe = y_adj - era * 400;
  let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
  let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  let days = era * 146_097 + doe - 719_468;
  let secs = days * 86_400 + hh * 3600 + mm * 60 + ss;
  if secs > 0 {
    Some((secs as u64) * 1000)
  } else {
    None
  }
}

fn parse_dot_item_created_at_ms(item: &Value) -> u64 {
  if let Some(n) = item
    .get("created_at_ms")
    .or_else(|| item.get("createdAtMs"))
    .and_then(|v| v.as_u64())
  {
    return if n < 10_000_000_000 { n * 1000 } else { n };
  }
  for key in ["created_at", "createdAt", "timestamp", "create_time"] {
    if let Some(v) = item.get(key) {
      if let Some(n) = v.as_u64() {
        return if n < 10_000_000_000 { n * 1000 } else { n };
      }
      if let Some(f) = v.as_f64() {
        if f.is_finite() && f > 0.0 {
          let u = f as u64;
          return if u < 10_000_000_000 { (f * 1000.0) as u64 } else { u };
        }
      }
      if let Some(s) = v.as_str() {
        if let Some(ms) = parse_iso8601_utc_ms(s) {
          return ms;
        }
      }
    }
  }
  0
}

fn is_dot_room_user(item: &Value, dot_member_user_ids: &HashSet<String>) -> bool {
  match item.get("role").or_else(|| item.pointer("/author/role")).and_then(Value::as_str).unwrap_or("") {
    "user" => true,
    "" => !dot_member_user_ids.is_empty()
      && non_empty_str(item.get("sender_aeon_id")).is_none()
      && !item.get("raw_messages").is_some_and(Value::is_array)
      && item.get("account_user_id").and_then(Value::as_str)
        .is_some_and(|user_id| !dot_member_user_ids.contains(user_id)),
    _ => false,
  }
}

pub fn extract_room_dot_reply(
  items: &[Value],
  sent_msg_id: Option<&str>,
  sent_req_id: &str,
  dot_member_user_ids: &HashSet<String>,
  baseline_msg_ids: &HashSet<String>,
) -> RoomReplySnapshot {
  extract_room_dot_reply_inner(
    items, sent_msg_id, sent_req_id, dot_member_user_ids, baseline_msg_ids, Some(false), true,
  )
}

fn extract_room_dot_reply_inner(
  items: &[Value],
  sent_msg_id: Option<&str>,
  sent_req_id: &str,
  dot_member_user_ids: &HashSet<String>,
  baseline_msg_ids: &HashSet<String>,
  confirmed_after_query: Option<bool>,
  direct: bool,
) -> RoomReplySnapshot {
  let mut parts: Vec<String> = Vec::new();
  let mut messages: Vec<DotRoomMessage> = Vec::new();
  let mut seen_ids: HashSet<String> = HashSet::new();
  let mut in_progress = false;

  let is_descending = if items.len() >= 2 {
    let first_ts = parse_dot_item_created_at_ms(&items[0]);
    let last_ts = parse_dot_item_created_at_ms(&items[items.len() - 1]);
    first_ts > 0 && last_ts > 0 && first_ts > last_ts
  } else {
    false
  };

  let ordered: Vec<&Value> = if is_descending {
    items.iter().rev().collect()
  } else {
    items.iter().collect()
  };

  // A room page can span multiple turns. Prefer the exact user echo when
  // the POST response had no id; a baseline alone never proves attribution.
  let echoed = if direct {
    ordered.iter().find(|item| {
      item.get("request_id").and_then(Value::as_str) == Some(sent_req_id)
        && is_dot_room_user(item, dot_member_user_ids)
    }).and_then(|item| item.get("id").and_then(Value::as_str))
  } else {
    None
  };
  let sent_msg_id = echoed.or(sent_msg_id);
  let contains_sent = sent_msg_id.is_some_and(|sid| {
    ordered
      .iter()
      .any(|item| non_empty_str(item.get("id")).as_deref() == Some(sid))
  });
  if !direct && confirmed_after_query == Some(false) && !contains_sent && baseline_msg_ids.is_empty() {
    return RoomReplySnapshot::default();
  }
  let chain = direct.then(|| dot_assistant_chain(
    items, sent_msg_id, Some(sent_req_id), None, Some(baseline_msg_ids),
  ));
  let mut after_sent = !contains_sent;
  let mut after_next_user = false;

  for (idx, item) in ordered.into_iter().enumerate() {
    let id = non_empty_str(item.get("id"));
    let req_id = non_empty_str(item.get("request_id"));

    if contains_sent && !after_sent {
      if id.as_deref() == sent_msg_id {
        after_sent = true;
        if direct {
          if let Ok(rows) = dot_shared_turn_assistant_nodes(item, sent_req_id) {
            in_progress |= dot_generation_in_progress(item) || rows.iter().any(|row| dot_generation_in_progress(row));
            let segs: Vec<String> = rows.iter()
              .map(|row| extract_raw_message_text(row, direct))
              .filter(|text| !text.is_empty())
              .collect();
            if !segs.is_empty() {
              let joined = segs.join("\n\n");
              let msg_id = rows.iter()
                .find_map(|row| non_empty_str(row.get("id")).filter(|id| direct_anchor_id(id)))
                .unwrap_or_else(|| format!("dot-room-{idx}"));
              let created_at_ms = rows.iter().map(|row| parse_dot_item_created_at_ms(row))
                .find(|at| *at != 0).unwrap_or_else(|| parse_dot_item_created_at_ms(item));
              messages.push(DotRoomMessage { id: msg_id, text: joined.clone(), created_at_ms });
              parts.push(joined);
            }
          }
        }
      }
      continue;
    }

    if let Some(ref msg_id) = id {
      if sent_msg_id == Some(msg_id.as_str()) {
        continue;
      }
      if (direct || !contains_sent) && baseline_msg_ids.contains(msg_id) {
        continue;
      }
      if !seen_ids.insert(msg_id.clone()) {
        continue;
      }
    }
    let role = item.get("role").or_else(|| item.pointer("/author/role")).and_then(Value::as_str).unwrap_or("");
    let account_user_id = item.get("account_user_id").and_then(Value::as_str);
    let is_dot_member = account_user_id.is_some_and(|uid| dot_member_user_ids.contains(uid));
    let has_aeon_sender = non_empty_str(item.get("sender_aeon_id")).is_some();
    if confirmed_after_query.is_some() {
      if is_dot_room_user(item, dot_member_user_ids) {
        after_next_user |= req_id.as_deref() != Some(sent_req_id);
        continue;
      }
      if direct {
        let reply_to = dot_reply_parent(item);
        let linked = reply_to.is_some() && reply_to == sent_msg_id;
        if reply_to.is_some() && !linked {
          if let Some(id) = id.as_ref().filter(|id| chain.as_ref().is_some_and(|s| s.contains(*id))) {
            // Never promote a follow-up's text, instructions or action blocks.
            let images = crate::protocol_client::extract_markdown_media(&dot_assistant_images(item).join("\n"));
            let text = images.into_iter().filter(|m| m.kind == "image" && dot_media_origin(&m.url))
              .take(10).map(|m| format!("![图片]({})", m.url)).collect::<Vec<_>>().join("\n");
            if !text.is_empty() {
              messages.push(DotRoomMessage { id: id.clone(), text: text.clone(), created_at_ms: parse_dot_item_created_at_ms(item) });
              parts.push(text);
            }
          }
          continue;
        }
        let after_cursor = confirmed_after_query == Some(true) && sent_msg_id.is_some();
        if !visible_dot_node(item)
          || ((after_next_user || !(contains_sent || after_cursor)) && !linked && req_id.as_deref() != Some(sent_req_id))
        {
          continue;
        }
      } else if after_next_user && req_id.as_deref() != Some(sent_req_id) {
        continue;
      }
    } else if req_id.as_deref() == Some(sent_req_id) {
      continue;
    }
    if item
      .get("deleted_at")
      .is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|s| !s.is_empty()))
    {
      continue;
    }

    let gen_in_progress = dot_generation_in_progress(item);

    let created_at_ms = parse_dot_item_created_at_ms(item);

    if let Some(raw_msgs) = item.get("raw_messages").and_then(|v| v.as_array()).filter(|v| !direct || !v.is_empty()) {
      if gen_in_progress {
        in_progress = true;
      }
      let mut segs: Vec<String> = raw_msgs
        .iter()
        .map(|msg| extract_raw_message_text(msg, direct))
        .filter(|s| !s.is_empty())
        .collect();
      if direct && raw_msgs.iter().any(|msg| visible_dot_node(msg) && msg.pointer("/author/role").and_then(Value::as_str) == Some("assistant")) {
        append_direct_images(item, &mut segs);
      }
      if !segs.is_empty() {
        let joined = segs.join("\n\n");
        let msg_id = id.clone().unwrap_or_else(|| format!("dot-room-{idx}"));
        messages.push(DotRoomMessage {
          id: msg_id,
          text: joined.clone(),
          created_at_ms,
        });
        parts.push(joined);
      }
      continue;
    }

    let has_generation = item.get("generation").is_some();
    if role == "assistant"
      || is_dot_member
      || has_aeon_sender
      || (role.is_empty() && has_generation && req_id.as_deref() != Some(sent_req_id))
    {
      if gen_in_progress {
        in_progress = true;
      }
      let mut pieces: Vec<String> = non_empty_str(item.pointer("/content/text")).into_iter().collect();
      if direct {
        if item.get("content").is_some_and(|c| !visible_dot_node(c)) {
          continue;
        }
        append_direct_images(item, &mut pieces);
      }
      if !pieces.is_empty() {
        let text = pieces.join("\n");
        let msg_id = id.clone().unwrap_or_else(|| format!("dot-room-{idx}"));
        messages.push(DotRoomMessage {
          id: msg_id,
          text: text.clone(),
          created_at_ms,
        });
        parts.push(text);
      }
    }
  }

  RoomReplySnapshot {
    text: parts.join("\n\n"),
    in_progress,
    messages,
  }
}

// A short promise to deliver a picture is not an attachment.
fn direct_image_pending(text: &str) -> bool {
  if text.len() > 1024 || text.is_empty() || text.contains("```") {
    return false;
  }
  let lower = text.to_ascii_lowercase();
  let mentions_image = ["原图", "图片", "生图", "出图", "海报", "画一张", "png", "jpeg", "image"]
    .iter().any(|word| lower.contains(*word));
  let promise = ["稍等", "正在", "直接出", "马上", "我来", "我会", "等我", "generating", "working on"]
    .iter().any(|word| lower.contains(*word));
  let production = ["生成", "出图", "制作", "绘制", "画一张", "出一张", "交付", "发图", "发你", "原图附件", "generating", "working on"]
    .iter().any(|word| lower.contains(*word));
  let failed = ["无法", "不能", "未能", "失败", "不支持", "取消", "can't", "cannot", "failed"]
    .iter().any(|word| lower.contains(*word));
  mentions_image && promise && production && !failed
    && !crate::protocol_client::extract_markdown_media(text).iter().any(|m| m.kind == "image")
}

fn direct_room_snapshot(items: &[Value], meta: &DotFollowupMeta, after_query: bool) -> RoomReplySnapshot {
  let mut snap = if after_query {
    extract_room_dot_reply_inner(
      items, meta.sent_msg_id.as_deref(), &meta.sent_req_id, &meta.dot_member_user_ids,
      &meta.baseline_msg_ids, Some(true), true,
    )
  } else {
    extract_room_dot_reply(
      items, meta.sent_msg_id.as_deref(), &meta.sent_req_id, &meta.dot_member_user_ids, &meta.baseline_msg_ids,
    )
  };
  // The follow-up watcher renews its idle timeout on in_progress. Its hard
  // deadline and topic cancellation remain authoritative.
  snap.in_progress |= direct_image_pending(&snap.text);
  snap
}

async fn send_and_receive_via_messaging_room(
  client: &reqwest::Client,
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  dot_id: &str,
  room_id: &str,
  prompt: &str,
  progress_tx: Option<&tokio::sync::mpsc::UnboundedSender<String>>,
  group_checkpoint: Option<SubmissionCheckpoint<'_, Option<DotFollowupMeta>>>,
  await_dispatch: bool,
) -> ProtocolOutcome<DotSendResult> {
  let canonical_url = format!("https://chatgpt.com/dots/{dot_id}");
  let room_info = match fetch_room_info(client, proxy_url, session, room_id).await {
    ProtocolOutcome::Ok(info) => info,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(_) => RoomInfoSnapshot::default(),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };

  let req_id = Uuid::new_v4().to_string();
  let mut receipt = DotFollowupMeta {
    room_id: room_id.to_string(),
    sent_msg_id: None,
    sent_req_id: req_id.clone(),
    dot_member_user_ids: room_info.dot_member_user_ids,
    baseline_msg_ids: room_info.baseline_msg_ids,
    initial_remote_ids: Vec::new(),
  };
  if let Some(checkpoint) = group_checkpoint {
    if let Err(error) = checkpoint(Some(receipt.clone())).await {
      return ProtocolOutcome::FallbackWebView(error);
    }
  }
  let mut sent_msg_id: Option<String> = None;
  let mut total_limit = Duration::from_secs(180);
  let mut send_fallback_err: Option<String> = None;
  match backend_api_json(
    client,
    proxy_url,
    session,
    reqwest::Method::POST,
    &format!("/messaging/rooms/{room_id}/messages"),
    Some(serde_json::json!({
      "content": { "text": prompt },
      "request_id": req_id,
      "idempotency_token": req_id,
      "timezone_offset_min": -480,
    })),
  )
  .await
  {
    ProtocolOutcome::Ok(v) => {
      sent_msg_id = non_empty_str(v.get("id"))
        .or_else(|| non_empty_str(v.pointer("/message/id")))
        .or_else(|| non_empty_str(v.pointer("/item/id")))
        .or_else(|| non_empty_str(v.pointer("/data/id")));
      receipt.sent_msg_id = sent_msg_id.clone();
      if let Some(checkpoint) = group_checkpoint {
        let _ = checkpoint(Some(receipt.clone())).await;
      }
    }
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(err) => {
      let low = err.to_ascii_lowercase();
      let definite_unsubmitted = err.contains("HTTP 4")
        || err.contains("HTTP 5")
        || err.contains("风控")
        || err.contains("代理")
        || low.contains("connect")
        || low.contains("dns")
        || low.contains("tls")
        || low.contains("timeout");
      if definite_unsubmitted || group_checkpoint.is_none() {
        return ProtocolOutcome::FallbackWebView(err);
      }
      send_fallback_err = Some(err);
      total_limit = Duration::from_secs(15);
    }
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  }
  let started = Instant::now();
  let mut last_pushed = String::new();
  let mut last_remote_ids: Vec<String> = Vec::new();
  let mut settled_polls: u8 = 0;
  let mut dispatch_deadline = None;
  let mut image_pending = false;

  let build_result = |text: String, remote_ids: Vec<String>, complete| {
    let mut meta = receipt.clone();
    meta.initial_remote_ids = remote_ids;
    DotSendResult {
      reply: ProtocolReply {
        text,
        media: Vec::new(),
        thread_url: Some(canonical_url.clone()),
      },
      followup_meta: Some(meta),
      complete,
    }
  };

  loop {
    let deadline = dispatch_deadline.unwrap_or(started + total_limit);
    if Instant::now() >= deadline {
      break;
    }
    tokio::time::sleep(Duration::from_millis(if image_pending { 2500 } else { 900 })).await;

    let query_path = if let Some(ref mid) = sent_msg_id {
      format!("/messaging/rooms/{room_id}/messages?after={mid}&limit=30")
    } else {
      format!("/messaging/rooms/{room_id}/messages?limit=20")
    };
    let reply = tokio::time::timeout_at(tokio::time::Instant::from_std(deadline), backend_api_json(
      client,
      proxy_url,
      session,
      reqwest::Method::GET,
      &query_path,
      None,
    )
    ).await;
    let mut items = match reply {
      Ok(ProtocolOutcome::Ok(v)) => v
        .get("items")
        .and_then(|a| a.as_array())
        .cloned()
        .unwrap_or_default(),
      Ok(ProtocolOutcome::NeedsAuth(_)) if group_checkpoint.is_none() => {
        // POST succeeded. Do not re-run the send path to refresh a failed read.
        return ProtocolOutcome::Ok(build_result(last_pushed, last_remote_ids, false));
      }
      Ok(ProtocolOutcome::NeedsAuth(m)) => return ProtocolOutcome::NeedsAuth(m),
      Ok(ProtocolOutcome::FallbackWebView(_)) => continue,
      Ok(ProtocolOutcome::NeedsApproval { .. }) => unreachable!(),
      Err(_) => break,
    };

    let mut after_query = sent_msg_id.is_some();
    if items.is_empty() && after_query {
      if let Ok(ProtocolOutcome::Ok(v)) = tokio::time::timeout_at(
        tokio::time::Instant::from_std(deadline), backend_api_json(
        client,
        proxy_url,
        session,
        reqwest::Method::GET,
        &format!("/messaging/rooms/{room_id}/messages?limit=20"),
        None,
      )
      ).await
      {
        after_query = false;
        items = v
          .get("items")
          .and_then(|a| a.as_array())
          .cloned()
          .unwrap_or_default();
      }
    }

    let snap = if group_checkpoint.is_some() {
      extract_confirmed_room_reply(&items, &receipt, after_query)
    } else {
      direct_room_snapshot(&items, &receipt, after_query)
    };

    if !snap.text.is_empty() {
      last_remote_ids = snap.messages.iter().map(|m| m.id.clone()).collect();
    }
    if !snap.text.is_empty() && snap.text != last_pushed {
      last_pushed = snap.text.clone();
      image_pending = group_checkpoint.is_none() && direct_image_pending(&last_pushed);
      settled_polls = 0;
      if await_dispatch {
        dispatch_deadline = Some((Instant::now() + Duration::from_secs(45)).min(started + total_limit));
      }
      if let Some(tx) = progress_tx {
        let _ = tx.send(last_pushed.clone());
      }
    }

    if !snap.in_progress && !snap.text.is_empty()
      && (!await_dispatch || crate::group_orchestrator::has_complete_dispatch(&last_pushed))
    {
      settled_polls = settled_polls.saturating_add(1);
      if settled_polls >= 2 {
        return ProtocolOutcome::Ok(build_result(last_pushed, last_remote_ids, true));
      }
    } else {
      settled_polls = 0;
    }
  }

  if !last_pushed.trim().is_empty() {
    let complete = !image_pending && (!await_dispatch || crate::group_orchestrator::has_complete_dispatch(&last_pushed));
    return ProtocolOutcome::Ok(build_result(last_pushed, last_remote_ids, complete));
  }
  if group_checkpoint.is_some() {
    if sent_msg_id.is_none() {
      if let Some(err) = send_fallback_err {
        return ProtocolOutcome::FallbackWebView(err);
      }
    }
    return ProtocolOutcome::Ok(build_result(last_pushed, last_remote_ids, false));
  }

  // The POST succeeded. Preserve the receipt for a read-only check even
  // when Dot has not yet returned a single assistant message.
  ProtocolOutcome::Ok(build_result(last_pushed, last_remote_ids, false))
}

// Always use the already bound room. An empty cursor page can only be
// reconciled against an exact receipt, never by picking the newest picture.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct DirectImageLookup {
  pub topic: Option<String>,
  pub thread: String,
  pub sent: Option<String>,
  pub assistant: Option<String>,
  pub receipt: Option<(String, String)>, // room and request of this local reply
}

fn direct_anchor_id(id: &str) -> bool {
  !id.is_empty() && id.len() <= 256 && !id.starts_with("dot-room-")
    && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'~'))
}

// Diagnostic labels describe only known field types. Never include the returned
// text, a URL, file handle, account identifier, or any part of a hidden message.
fn dot_review_shape(items: &[&Value]) -> String {
  let mut labels = Vec::new();
  let mut mark = |label| if !labels.contains(&label) { labels.push(label); };
  for &item in items {
    let raw = item.get("raw_messages").and_then(Value::as_array).into_iter().flatten();
    for m in std::iter::once(item).chain(raw.filter(|r| dot_assistant_node(r))) {
      if !visible_dot_node(m) { continue; }
      if !shareable_dot_node(m) { mark("受限记录"); continue; }
      if m.get("generation").is_some() { mark("生成状态"); }
      if m.pointer("/content/text").and_then(Value::as_str).is_some() { mark("文字"); }
      if m.pointer("/author/role").and_then(Value::as_str) == Some("assistant") { mark("助手消息"); }
      for path in ["/content", "/content/parts", "/content/attachments", "/attachments", "/metadata/attachments", "/files"] {
        let Some(value) = m.pointer(path) else { continue };
        for part in value.as_array().map(Vec::as_slice).unwrap_or_else(|| std::slice::from_ref(value)) {
          if !visible_dot_node(part) { continue; }
          if !shareable_dot_node(part) { mark("受限附件"); continue; }
          if part.is_string() || part.get("text").is_some() { mark("文字"); }
          if !part.is_object() { continue; }
          if path.ends_with("attachments") || path.ends_with("files") { mark("附件"); }
          if part.get("asset_pointer").is_some() || part.get("file_id").is_some() { mark("文件引用"); }
          if ["type", "content_type", "mime_type", "mimeType"].iter()
            .any(|k| part.get(k).and_then(Value::as_str).is_some_and(|s| s.contains("image"))) {
            mark("图片字段");
          }
        }
      }
    }
  }
  if labels.is_empty() { "未识别图片字段".into() } else { labels.join("、") }
}

impl DirectImageLookup {
  pub(crate) fn cursor(&self) -> Option<&str> {
    self.sent.as_deref().or(self.assistant.as_deref()).filter(|id| direct_anchor_id(id))
  }

  fn room<'a>(&self, profiles: &'a [DotProfile]) -> Option<&'a str> {
    let mut matching = profiles.iter().filter(|p| direct_anchor_id(&p.id)
      && self.thread == format!("{DOT_WEB_ORIGIN}/dots/{}", p.id)
      && !matches!(p.status.as_deref(), Some("disabled" | "deleting")));
    let room = matching.next()?.messaging_room_id.as_deref()?;
    if matching.next().is_some() || !direct_anchor_id(room)
      || self.receipt.as_ref().is_some_and(|(bound, _)| room != bound) {
      return None;
    }
    Some(room)
  }

  fn linked(&self, item: &Value) -> bool {
    let parent = dot_reply_parent(item);
    let same_id = self.assistant.as_deref().is_some_and(|id| direct_anchor_id(id)
      && item.get("id").and_then(Value::as_str) == Some(id));
    let same_request = self.receipt.as_ref().is_some_and(|(_, request)| !request.is_empty()
      && item.get("request_id").and_then(Value::as_str) == Some(request.as_str()));
    same_id || match parent {
      Some(id) => direct_anchor_id(id) && (Some(id) == self.sent.as_deref() || Some(id) == self.assistant.as_deref()),
      None => same_request,
    }
  }

  fn chain(&self, items: &[Value]) -> HashSet<String> {
    dot_assistant_chain(items, self.sent.as_deref(), self.receipt.as_ref().map(|(_, r)| r.as_str()),
      self.assistant.as_deref(), None)
  }

  // Do not log message data, URLs, account identifiers or raw attachment handles.
  fn missing_image_reason(&self, items: &[Value]) -> &'static str {
    let candidates: Vec<_> = items.iter().filter(|m| visible_dot_node(m)
      && m.get("id").and_then(Value::as_str) != self.sent.as_deref()
      && m.get("role").and_then(Value::as_str) != Some("user")).collect();
    if candidates.is_empty() { return "Dot 原消息之后尚未返回可见回复。未重发"; }
    let chain = self.chain(items);
    let linked: Vec<_> = candidates.iter().copied().filter(|m| self.linked(m)
      || m.get("id").and_then(Value::as_str).is_some_and(|id| chain.contains(id))).collect();
    if linked.is_empty() { return "Dot 已返回消息，但未标明属于本次请求。已隔离，未重发"; }
    let mut asset = false;
    let mut restricted = false;
    let mut structured = false;
    for item in linked {
      for m in std::iter::once(item).chain(item.get("raw_messages").and_then(Value::as_array).into_iter().flatten()) {
        if !visible_dot_node(m) { continue; }
        for p in ["/content/parts","/content/attachments","/attachments","/metadata/attachments","/content","/files"] {
          let Some(value) = m.pointer(p) else { continue };
          for part in value.as_array().map(Vec::as_slice).unwrap_or_else(|| std::slice::from_ref(value)) {
            if !part.is_object() || !visible_dot_node(part) { continue; }
            asset |= part.get("asset_pointer").is_some() || part.get("file_id").is_some();
            restricted |= !shareable_dot_node(part) || !shareable_dot_node(m);
            structured |= p.ends_with("attachments") || p.ends_with("files") ||
              ["type","content_type","mime_type","mimeType"].iter().any(|k| part.get(k).and_then(Value::as_str)
                .is_some_and(|s| s.contains("image")));
          }
        }
      }
    }
    if restricted { "Dot 回件带访问限制，请在原话题查看。未重发" }
    else if asset { "Dot 回件包含文件引用，未提供可直接保存的原图。未重发" }
    else if structured { "Dot 回件包含附件，但未找到可保存的图片地址。未重发" }
    else { "Dot 已关联本次回复，尚未发现图片附件。未重发" }
  }

  fn verified_echo<'a>(&self, page: &'a [Value]) -> Result<&'a Value, String> {
    let no_match = "Dot 增量未返回图片，原话题近期记录中未核到本次发送编号。未重发";
    let sent = self.sent.as_deref().filter(|v| direct_anchor_id(v)).ok_or(no_match)?;
    let (_, request) = self.receipt.as_ref().filter(|(_, v)| !v.is_empty()).ok_or(no_match)?;
    let mut matches = page.iter().filter(|m| m.get("id").and_then(Value::as_str) == Some(sent));
    let echo = matches.next().ok_or(no_match)?;
    if matches.next().is_some() || !visible_dot_node(echo)
      || echo.get("role").or_else(|| echo.pointer("/author/role")).and_then(Value::as_str).is_some_and(|r| r != "user")
      || echo.get("request_id").and_then(Value::as_str).is_some_and(|r| !r.is_empty() && r != request)
    { return Err("Dot 原话题发送记录无法唯一匹配，未重发".into()); }
    Ok(echo)
  }

  // A few room formats have only an ordered assistant response, without
  // request/parent IDs. This is a preview for human review, never a receipt.
  // It must stay outside images(), automatic polling and reply processing.
  pub(crate) fn review_candidates(&self, page: &[Value]) -> Result<Vec<crate::storage::GroupMediaAttachment>, String> {
    let echo = self.verified_echo(page)?;
    let start = parse_dot_item_created_at_ms(echo);
    if start == 0 { return Err("已核到发送记录，缺少发送时间，不能区分其他轮次。未重发".into()); }
    let request = self.receipt.as_ref().map(|(_, r)| r.as_str());
    // History can be newest-first. A subsequent turn bounds this preview,
    // it must never supply an image or invalidate an earlier complete turn.
    let is_user = |m: &Value| {
      let user_role = |v: &Value| ["/role", "/author/role"].iter()
        .any(|k| v.pointer(k).and_then(Value::as_str) == Some("user"));
      user_role(m) || m.get("raw_messages").and_then(Value::as_array).into_iter().flatten().any(user_role)
    };
    let mut later = Vec::new();
    for m in page {
      if m.get("id") == echo.get("id") { continue; }
      let at = parse_dot_item_created_at_ms(m);
      if at == 0 || at == start {
        return Err("原话题存在缺失或重合的时间，不能确认回复先后。未重发".into());
      }
      if at > start { later.push((at, m)); }
    }
    later.sort_by_key(|(at, _)| *at);
    let mut replies = Vec::new();
    for (at, m) in later {
      let Some(id) = m.get("id").and_then(Value::as_str).filter(|s| direct_anchor_id(s)) else {
        return Err("原话题出现无有效编号的记录，不能核对图片。未重发".into());
      };
      if page.iter().filter(|x| x.get("id").and_then(Value::as_str) == Some(id)).count() != 1 {
        return Err("原话题有重复回复编号，不能核对图片。未重发".into());
      }
      if is_user(m) {
        if replies.is_empty() {
          return Err("本次发送与下一条用户消息之间没有独立的助手回复。未重发".into());
        }
        if page.iter().any(|x| parse_dot_item_created_at_ms(x) == at && !is_user(x)) {
          return Err("下一轮消息与回复时间重合，无法区分。未重发".into());
        }
        break;
      }
      if !dot_assistant_item(m) {
        return Err(format!("发送后存在无法确认来源的记录（{}），未重发", dot_review_shape(&[m])));
      }
      replies.push(m);
    }
    if replies.is_empty() { return Err("原话题已核到发送记录，近期页中没有时间晚于该记录的回复。未重发".into()); }
    let mut parents = HashSet::new();
    if let Some(sent) = self.sent.as_deref() { parents.insert(sent); }
    let mut parts = Vec::new();
    for &item in &replies {
      let raw = item.get("raw_messages").and_then(Value::as_array).into_iter().flatten();
      for row in std::iter::once(item).chain(raw.filter(|m| dot_assistant_node(m))) {
        if dot_reply_parent(row).is_some_and(|p| !parents.contains(p))
          || row.get("request_id").and_then(Value::as_str).is_some_and(|r| !r.is_empty() && Some(r) != request) {
          return Err("发送后的回复带有其他轮次的关联编号，未混入候选图。未重发".into());
        }
      }
      if let Some(id) = item.get("id").and_then(Value::as_str) { parents.insert(id); }
      parts.extend(dot_assistant_images(item));
    }
    let images: Vec<_> = crate::protocol_client::extract_markdown_media(&parts.join("\n")).into_iter()
      .filter(|m| m.kind == "image" && dot_media_origin(&m.url)).take(10).collect();
    if images.is_empty() {
      return Err(format!("已核到发送后的助手记录（{}），没有可核对的公开原图。未重发", dot_review_shape(&replies)));
    }
    Ok(images)
  }

  // Some rooms return an empty after-page even after the native app has
  // shown the result. Ignore ordering and never infer ownership by proximity.
  fn reconcile_page(&self, page: &[Value]) -> Result<Vec<crate::storage::GroupMediaAttachment>, String> {
    let echo = self.verified_echo(page)?;
    let (_, request) = self.receipt.as_ref().filter(|(_, v)| !v.is_empty())
      .ok_or("Dot 增量未返回图片，原话题近期记录中未核到本次发送编号。未重发")?;
    let shared_rows = dot_shared_turn_assistant_nodes(echo, request)?;
    let sent = self.sent.as_deref().ok_or("原话题缺少发送编号，未重发")?;
    let chain = self.chain(page);
    let bound: Vec<_> = page.iter().filter(|m| m.get("id").and_then(Value::as_str) != Some(sent) &&
      (self.linked(m) || m.get("id").and_then(Value::as_str).is_some_and(|id| chain.contains(id)))).cloned().collect();
    if bound.is_empty() && shared_rows.is_empty() {
      return Err("原话题已核到这次发送，未找到带本次关联编号的回复。未重发".into());
    }
    if shared_rows.is_empty() && !bound.iter().any(visible_dot_node) {
      return Err("已核到这次发送，关联记录在接口中不可见。未重发".into());
    }
    let images: Vec<_> = self.images(page).into_iter().filter(|m| dot_media_origin(&m.url)).collect();
    if images.is_empty() {
      if !shared_rows.is_empty() {
        return Err(format!(
          "原话题已核到这次发送。共用容器中的助手记录（{}）没有可保存的公开原图。未重发",
          dot_review_shape(&shared_rows)
        ));
      }
      return Err(format!("原话题已核到这次发送。{}", self.missing_image_reason(&bound)));
    }
    Ok(images)
  }

  fn images(&self, items: &[Value]) -> Vec<crate::storage::GroupMediaAttachment> {
    let chain = self.chain(items);
    let mut parts = Vec::new();
    for item in items {
      if item.get("id").and_then(Value::as_str).is_some_and(|id| chain.contains(id)) {
        parts.extend(dot_assistant_images(item));
      }
    }
    if let Ok(echo) = self.verified_echo(items) {
      if let Some((_, request)) = self.receipt.as_ref().filter(|(_, v)| !v.is_empty()) {
        if let Ok(shared) = dot_shared_turn_images(echo, request) {
          parts.extend(shared);
        }
      }
    }
    crate::protocol_client::extract_markdown_media(&parts.join("\n"))
      .into_iter().filter(|m| m.kind == "image").take(10).collect()
  }
}

pub(crate) struct DotImageCheck {
  pub files: Vec<crate::storage::GroupMediaAttachment>,
  pub needs_confirmation: bool,
}

pub(crate) async fn recheck_direct_images(
  profile_dir: &Path, proxy_url: Option<&Url>, cookie_header: &str, lookup: &DirectImageLookup, manual: bool,
) -> Result<DotImageCheck, String> {
  let cursor = lookup.cursor().ok_or("缺少原消息定位，请到 Dot 原话题查看。未重发")?;
  let auth = "请核对原 Dot 账号的登录状态。未重发";
  let session = match resolve_session_info(profile_dir, proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(s) => s,
    _ => return Err(auth.into()),
  };
  let client = build_protocol_http_client(proxy_url, 25).map_err(|_| "无法连接 Dot。未重发")?;
  let profiles = match fetch_dot_profiles(&client, proxy_url, &session).await {
    ProtocolOutcome::Ok(profiles) => profiles,
    _ => return Err(auth.into()),
  };
  let room = lookup.room(&profiles).ok_or("Dot 原话题绑定无法确认。未重发")?;
  let path = format!("/messaging/rooms/{room}/messages?after={cursor}&limit=30");
  match backend_api_json(&client, proxy_url, &session, reqwest::Method::GET, &path, None).await {
    ProtocolOutcome::Ok(page) => {
      let items = page.get("items").and_then(Value::as_array).ok_or("Dot 原话题返回格式无法识别。未重发")?;
      let images: Vec<_> = lookup.images(items).into_iter().filter(|m| dot_media_origin(&m.url)).collect();
      if manual && images.is_empty() {
        if lookup.receipt.is_some() && lookup.sent.is_some()
          && !items.iter().any(|m| visible_dot_node(m) && lookup.linked(m)) {
          // Same bounded page as the initial send. No cross-room search,
          // pagination, background polling, content logging or action replay.
          let path = format!("/messaging/rooms/{room}/messages?limit=20");
          match backend_api_json(&client, proxy_url, &session, reqwest::Method::GET, &path, None).await {
            ProtocolOutcome::Ok(history) => {
              let page = history.get("items").and_then(Value::as_array).ok_or("Dot 原话题返回格式无法识别。未重发")?;
              return match lookup.reconcile_page(page) {
                Ok(files) => Ok(DotImageCheck { files, needs_confirmation: false }),
                Err(_) => lookup.review_candidates(page).map(|files| DotImageCheck { files, needs_confirmation: true }),
              };
            }
            ProtocolOutcome::NeedsAuth(_) => return Err(auth.into()),
            _ => return Err("Dot 增量未返回图片，原话题核对暂时失败。未重发".into()),
          }
        }
        return Err(lookup.missing_image_reason(items).into());
      }
      Ok(DotImageCheck { files: images, needs_confirmation: false })
    }
    ProtocolOutcome::NeedsAuth(_) => Err(auth.into()),
    _ => Err("暂时无法读取 Dot 原话题。未重发".into()),
  }
}

fn extract_confirmed_room_reply(
  items: &[Value],
  meta: &DotFollowupMeta,
  after_query: bool,
) -> RoomReplySnapshot {
  let sent = meta.sent_msg_id.clone().or_else(|| {
    items.iter()
      .find(|item| {
        item.get("request_id").and_then(Value::as_str) == Some(meta.sent_req_id.as_str())
          && is_dot_room_user(item, &meta.dot_member_user_ids)
      })
      .and_then(|item| non_empty_str(item.get("id")))
  });
  let Some(sent) = sent else {
    if !meta.baseline_msg_ids.is_empty() {
      return extract_room_dot_reply_inner(
        items, None, &meta.sent_req_id, &meta.dot_member_user_ids, &meta.baseline_msg_ids,
        None, false,
      );
    }
    return RoomReplySnapshot::default();
  };
  let mut snap = extract_room_dot_reply_inner(
    items, Some(&sent), &meta.sent_req_id, &meta.dot_member_user_ids, &meta.baseline_msg_ids,
    Some(after_query), false,
  );
  // Preserve the group text policy. Supplement only public images with an
  // explicit chain to this request, never an unrelated same-room upload.
  let chain = dot_assistant_chain(items, Some(&sent), Some(&meta.sent_req_id), None, Some(&meta.baseline_msg_ids));
  for item in items {
    let Some(id) = item.get("id").and_then(Value::as_str).filter(|id| chain.contains(*id)) else { continue };
    let files = crate::protocol_client::extract_markdown_media(&dot_assistant_images(item).join("\n"));
    for file in files.into_iter().filter(|f| f.kind == "image" && dot_media_origin(&f.url)).take(10) {
      if snap.text.contains(&file.url) { continue; }
      let image = format!("![图片]({})", file.url);
      if let Some(msg) = snap.messages.iter_mut().find(|msg| msg.id == id) {
        msg.text.push('\n');
        msg.text.push_str(&image);
      } else {
        snap.messages.push(DotRoomMessage {
          id: id.to_owned(), text: image.clone(), created_at_ms: parse_dot_item_created_at_ms(item),
        });
      }
      if !snap.text.is_empty() { snap.text.push('\n'); }
      snap.text.push_str(&image);
    }
  }
  snap
}

pub async fn poll_room_dot_messages(
  profile_dir: &Path,
  proxy_url: Option<&Url>,
  cookie_header: &str,
  meta: &DotFollowupMeta,
  confirm_request: bool,
) -> ProtocolOutcome<RoomReplySnapshot> {
  let session = match resolve_session_info(profile_dir, proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(s) => s,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let client = match build_protocol_http_client(proxy_url, 25) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };

  let query_path = if let Some(ref mid) = meta.sent_msg_id {
    format!("/messaging/rooms/{}/messages?after={mid}&limit=30", meta.room_id)
  } else {
    format!("/messaging/rooms/{}/messages?limit=20", meta.room_id)
  };
  let mut items = match backend_api_json(
    &client,
    proxy_url,
    &session,
    reqwest::Method::GET,
    &query_path,
    None,
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v
      .get("items")
      .and_then(|a| a.as_array())
      .cloned()
      .unwrap_or_default(),
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };

  let mut after_query = meta.sent_msg_id.is_some();
  if items.is_empty() && after_query {
    if let ProtocolOutcome::Ok(v) = backend_api_json(
      &client,
      proxy_url,
      &session,
      reqwest::Method::GET,
      &format!("/messaging/rooms/{}/messages?limit=20", meta.room_id),
      None,
    )
    .await
    {
      after_query = false;
      items = v
        .get("items")
        .and_then(|a| a.as_array())
        .cloned()
        .unwrap_or_default();
    }
  }

  ProtocolOutcome::Ok(if confirm_request {
    extract_confirmed_room_reply(&items, meta, after_query)
  } else {
    direct_room_snapshot(&items, meta, after_query)
  })
}

fn now_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

pub fn has_dot_auth_cookie(cookie_header: &str) -> bool {
  for part in cookie_header.split(';') {
    let trimmed = part.trim();
    let Some((name, val)) = trimmed.split_once('=') else {
      continue;
    };
    let lower = name.trim().to_ascii_lowercase();
    if (lower.contains("next-auth.session-token")
      || lower.contains("authjs.session-token")
      || lower == "__secure-next-auth.session-token"
      || lower == "__secure-next-auth.session-token.0")
      && !val.trim().is_empty()
    {
      return true;
    }
  }
  false
}

pub fn decode_jwt_payload(jwt: &str) -> Option<Value> {
  let parts: Vec<&str> = jwt.trim().split('.').collect();
  if parts.len() < 2 {
    return None;
  }
  let payload_b64 = parts[1].trim();
  if payload_b64.is_empty() {
    return None;
  }
  let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
    .decode(payload_b64.as_bytes())
    .or_else(|_| {
      let std = payload_b64.replace('-', "+").replace('_', "/");
      let pad = (4 - (std.len() % 4)) % 4;
      base64::engine::general_purpose::STANDARD.decode(format!("{std}{}", "=".repeat(pad)).as_bytes())
    });
  let bytes = decoded.ok()?;
  serde_json::from_slice::<Value>(&bytes).ok()
}

pub fn parse_jwt_auth_claims(jwt: &str) -> (Option<String>, Option<String>) {
  let Some(val) = decode_jwt_payload(jwt) else {
    return (None, None);
  };
  let auth = val.get("https://api.openai.com/auth");
  let account_id = auth
    .and_then(|a| a.get("chatgpt_account_id"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  let plan_type = auth
    .and_then(|a| a.get("chatgpt_plan_type"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  (account_id, plan_type)
}

fn parse_jwt_profile_claims(jwt: &str) -> (Option<String>, Option<String>, Option<String>, Option<u64>) {
  let Some(val) = decode_jwt_payload(jwt) else {
    return (None, None, None, None);
  };
  let profile = val.get("https://api.openai.com/profile");
  let email = val
    .get("email")
    .or_else(|| profile.and_then(|p| p.get("email")))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(|s| s.to_ascii_lowercase());
  let display_name = val
    .get("name")
    .or_else(|| profile.and_then(|p| p.get("name")))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  let avatar_url = val
    .get("picture")
    .or_else(|| profile.and_then(|p| p.get("picture")))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| s.starts_with("http://") || s.starts_with("https://") || s.starts_with("data:"))
    .map(ToString::to_string);
  let exp_ms = val.get("exp").and_then(|v| v.as_u64()).map(|s| s.saturating_mul(1000));
  (email, display_name, avatar_url, exp_ms)
}

impl DotOAuthCredentials {
  pub fn to_session_info(&self) -> DotSessionInfo {
    DotSessionInfo {
      access_token: self.access_token.clone(),
      account_id: self.account_id.clone(),
      plan_type: self.plan_type.clone(),
      display_name: self.display_name.clone(),
      email: self.email.clone(),
      avatar_url: self.avatar_url.clone(),
    }
  }
}

pub fn credentials_from_tokens(
  access_token: String,
  refresh_token: Option<String>,
  id_token: Option<String>,
  expires_in_secs: Option<u64>,
) -> DotOAuthCredentials {
  let clean_access = access_token.trim().to_string();
  let (acc_a, plan_a) = parse_jwt_auth_claims(&clean_access);
  let (acc_id, plan_id) = id_token
    .as_deref()
    .map(parse_jwt_auth_claims)
    .unwrap_or((None, None));
  let (email_id, name_id, pic_id, _) = id_token
    .as_deref()
    .map(parse_jwt_profile_claims)
    .unwrap_or((None, None, None, None));
  let (email_a, name_a, pic_a, exp_a) = parse_jwt_profile_claims(&clean_access);
  let expires_at_ms = expires_in_secs
    .map(|secs| now_ms().saturating_add(secs.saturating_mul(1000)))
    .or(exp_a);
  DotOAuthCredentials {
    access_token: clean_access,
    refresh_token: refresh_token
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty()),
    id_token: id_token
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty()),
    account_id: acc_a.or(acc_id),
    plan_type: plan_a.or(plan_id),
    email: email_id.or(email_a),
    display_name: name_id.or(name_a),
    avatar_url: pic_id.or(pic_a),
    expires_at_ms,
  }
}

pub fn oauth_credentials_path(profile_dir: &Path) -> PathBuf {
  profile_dir.join("dot_oauth.json")
}

pub fn has_oauth_credentials(profile_dir: &Path) -> bool {
  load_oauth_credentials(profile_dir).is_some()
}

pub fn load_oauth_credentials(profile_dir: &Path) -> Option<DotOAuthCredentials> {
  let path = oauth_credentials_path(profile_dir);
  let bytes = fs::read(path).ok()?;
  let creds = serde_json::from_slice::<DotOAuthCredentials>(&bytes).ok()?;
  if creds.access_token.trim().is_empty() {
    None
  } else {
    Some(creds)
  }
}

pub fn save_oauth_credentials(
  profile_dir: &Path,
  creds: &DotOAuthCredentials,
) -> Result<(), String> {
  fs::create_dir_all(profile_dir).map_err(|e| format!("创建 Dot 凭据目录失败: {e}"))?;
  let path = oauth_credentials_path(profile_dir);
  let tmp = profile_dir.join(format!("dot_oauth.{}.tmp", Uuid::new_v4().simple()));
  let json = serde_json::to_vec_pretty(creds).map_err(|e| format!("序列化 Dot 凭据失败: {e}"))?;
  fs::write(&tmp, &json).map_err(|e| format!("写入 Dot 凭据失败: {e}"))?;
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
  }
  fs::rename(&tmp, &path).map_err(|e| {
    let _ = fs::remove_file(&tmp);
    format!("保存 Dot 凭据失败: {e}")
  })
}

pub fn clear_oauth_credentials(profile_dir: &Path) {
  let _ = fs::remove_file(oauth_credentials_path(profile_dir));
}

pub fn generate_pkce_pair() -> (String, String) {
  let mut verifier_bytes = [0u8; 32];
  rand::rngs::OsRng.fill_bytes(&mut verifier_bytes);
  let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(verifier_bytes);
  let digest = Sha256::digest(verifier.as_bytes());
  let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
  (verifier, challenge)
}

pub fn generate_oauth_state() -> String {
  let mut state_bytes = [0u8; 24];
  rand::rngs::OsRng.fill_bytes(&mut state_bytes);
  base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(state_bytes)
}

pub fn build_oauth_authorize_url(redirect_uri: &str, code_challenge: &str, state: &str) -> String {
  let mut u = Url::parse(&format!("{DOT_OAUTH_ISSUER}/oauth/authorize"))
    .expect("valid OpenAI OAuth authorize URL");
  u.query_pairs_mut()
    .append_pair("response_type", "code")
    .append_pair("client_id", DOT_OAUTH_CLIENT_ID)
    .append_pair("redirect_uri", redirect_uri)
    .append_pair("scope", DOT_OAUTH_SCOPE)
    .append_pair("code_challenge", code_challenge)
    .append_pair("code_challenge_method", "S256")
    .append_pair("id_token_add_organizations", "true")
    .append_pair("codex_cli_simplified_flow", "true")
    .append_pair("originator", "codex_cli_rs")
    .append_pair("state", state);
  u.to_string()
}

pub fn parse_manual_callback_input(raw: &str) -> Result<DotManualCallbackInput, String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err("请输入回调 URL 或 Access Token".to_string());
  }
  if let Ok(u) = Url::parse(trimmed) {
    if u.scheme() == "http" || u.scheme() == "https" {
      let mut code: Option<String> = None;
      let mut state: Option<String> = None;
      let mut err_desc: Option<String> = None;
      for (k, v) in u.query_pairs() {
        if k == "code" && !v.trim().is_empty() {
          code = Some(v.trim().to_string());
        } else if k == "state" && !v.trim().is_empty() {
          state = Some(v.trim().to_string());
        } else if (k == "error_description" || k == "error") && !v.trim().is_empty() {
          err_desc = Some(v.trim().to_string());
        }
      }
      if let Some(c) = code {
        return Ok(DotManualCallbackInput::AuthCode { code: c, state });
      }
      if let Some(desc) = err_desc {
        return Err(format!("OpenAI 授权返回错误: {desc}"));
      }
    }
  }
  let stripped = trimmed
    .strip_prefix("Bearer ")
    .or_else(|| trimmed.strip_prefix("bearer "))
    .unwrap_or(trimmed)
    .trim();
  let segs: Vec<&str> = stripped.split('.').collect();
  if segs.len() == 3 && !segs.iter().any(|s| s.is_empty()) && decode_jwt_payload(stripped).is_some() {
    return Ok(DotManualCallbackInput::AccessToken(stripped.to_string()));
  }
  Err("未识别到有效的回调 URL（含 ?code=）或 OpenAI Access Token".to_string())
}

fn parse_token_endpoint_response(
  status: reqwest::StatusCode,
  body: &str,
  fallback: Option<&DotOAuthCredentials>,
) -> Result<DotOAuthCredentials, String> {
  let val: Value = serde_json::from_str(body).unwrap_or(Value::Null);
  if !status.is_success() {
    let err_msg = val
      .get("error_description")
      .or_else(|| val.get("error").and_then(|e| e.get("message").or(Some(e))))
      .and_then(|v| v.as_str())
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(ToString::to_string)
      .unwrap_or_else(|| {
        let snip: String = body.trim().chars().take(160).collect();
        if snip.is_empty() {
          format!("OpenAI OAuth Token 接口返回 HTTP {}", status.as_u16())
        } else {
          format!("OpenAI OAuth Token 接口返回 HTTP {}: {snip}", status.as_u16())
        }
      });
    return Err(err_msg);
  }
  let access_token = val
    .get("access_token")
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .ok_or_else(|| "OpenAI Token 响应缺少 access_token".to_string())?
    .to_string();
  let refresh_token = val
    .get("refresh_token")
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
    .or_else(|| fallback.and_then(|c| c.refresh_token.clone()));
  let id_token = val
    .get("id_token")
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
    .or_else(|| fallback.and_then(|c| c.id_token.clone()));
  let expires_in = val.get("expires_in").and_then(|v| v.as_u64());
  let mut creds = credentials_from_tokens(access_token, refresh_token, id_token, expires_in);
  if let Some(prev) = fallback {
    if creds.account_id.is_none() {
      creds.account_id = prev.account_id.clone();
    }
    if creds.plan_type.is_none() {
      creds.plan_type = prev.plan_type.clone();
    }
    if creds.email.is_none() {
      creds.email = prev.email.clone();
    }
    if creds.display_name.is_none() {
      creds.display_name = prev.display_name.clone();
    }
    if creds.avatar_url.is_none() {
      creds.avatar_url = prev.avatar_url.clone();
    }
  }
  Ok(creds)
}

pub async fn exchange_oauth_code(
  proxy_url: Option<&Url>,
  code: &str,
  code_verifier: &str,
  redirect_uri: &str,
) -> Result<DotOAuthCredentials, String> {
  let client = build_protocol_http_client(proxy_url, 30)?;
  let form_body = url::form_urlencoded::Serializer::new(String::new())
    .extend_pairs([
      ("grant_type", "authorization_code"),
      ("code", code),
      ("redirect_uri", redirect_uri),
      ("client_id", DOT_OAUTH_CLIENT_ID),
      ("code_verifier", code_verifier),
    ])
    .finish();
  let resp = client
    .post(format!("{DOT_OAUTH_ISSUER}/oauth/token"))
    .header(
      reqwest::header::CONTENT_TYPE,
      "application/x-www-form-urlencoded",
    )
    .body(form_body)
    .send()
    .await
    .map_err(|e| format!("换取 OpenAI Token 失败: {e}"))?;
  let status = resp.status();
  let body = resp.text().await.unwrap_or_default();
  parse_token_endpoint_response(status, &body, None)
}

pub async fn refresh_oauth_token(
  proxy_url: Option<&Url>,
  refresh_token: &str,
  existing: Option<&DotOAuthCredentials>,
) -> Result<DotOAuthCredentials, String> {
  let client = build_protocol_http_client(proxy_url, 30)?;
  let form_body = url::form_urlencoded::Serializer::new(String::new())
    .extend_pairs([
      ("grant_type", "refresh_token"),
      ("refresh_token", refresh_token),
      ("client_id", DOT_OAUTH_CLIENT_ID),
    ])
    .finish();
  let resp = client
    .post(format!("{DOT_OAUTH_ISSUER}/oauth/token"))
    .header(
      reqwest::header::CONTENT_TYPE,
      "application/x-www-form-urlencoded",
    )
    .body(form_body)
    .send()
    .await
    .map_err(|e| format!("刷新 OpenAI Token 失败: {e}"))?;
  let status = resp.status();
  let body = resp.text().await.unwrap_or_default();
  parse_token_endpoint_response(status, &body, existing)
}

pub async fn resolve_session_info(
  profile_dir: &Path,
  proxy_url: Option<&Url>,
  cookie_header: &str,
) -> ProtocolOutcome<DotSessionInfo> {
  if let Some(creds) = load_oauth_credentials(profile_dir) {
    let needs_refresh = creds
      .expires_at_ms
      .map(|exp| exp <= now_ms().saturating_add(300_000))
      .unwrap_or(false);
    if needs_refresh {
      if let Some(ref rt) = creds.refresh_token {
        match refresh_oauth_token(proxy_url, rt, Some(&creds)).await {
          Ok(refreshed) => {
            let _ = save_oauth_credentials(profile_dir, &refreshed);
            return ProtocolOutcome::Ok(refreshed.to_session_info());
          }
          Err(err) => {
            if creds.expires_at_ms.map(|exp| exp <= now_ms()).unwrap_or(true) {
              return ProtocolOutcome::NeedsAuth(format!("OpenAI 登录态已过期: {err}"));
            }
          }
        }
      }
    }
    return ProtocolOutcome::Ok(creds.to_session_info());
  }
  if has_dot_auth_cookie(cookie_header) {
    return fetch_session_info(proxy_url, cookie_header).await;
  }
  ProtocolOutcome::NeedsAuth("请点击「打开系统浏览器登录」完成 OpenAI 授权".to_string())
}

pub fn extract_thread_id_from_url(raw_url: &str) -> Option<String> {
  let trimmed = raw_url.trim();
  if trimmed.is_empty() {
    return None;
  }
  if let Some(id) = trimmed.strip_prefix("dot://") {
    let clean = id.split(['?', '#']).next().unwrap_or("").trim();
    if !clean.is_empty() {
      return Some(clean.to_string());
    }
    return None;
  }
  let Ok(u) = Url::parse(trimmed) else {
    return None;
  };
  let segs: Vec<&str> = u.path().split('/').filter(|s| !s.is_empty()).collect();
  if segs.len() >= 2 && (segs[0] == "dots" || segs[0] == "c") {
    let candidate = segs[1].trim();
    if !candidate.is_empty() {
      return Some(candidate.to_string());
    }
  }
  None
}

pub fn format_dot_quota(plan_type: Option<&str>) -> (Option<String>, Option<QuotaDetail>) {
  let clean = plan_type
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(|s| s.to_ascii_lowercase());
  let label = match clean.as_deref() {
    Some("plus") => "Plus",
    Some("pro") => "Pro",
    Some("team") => "Team",
    Some("enterprise") => "Enterprise",
    Some("edu") => "Edu",
    Some("free") => "Free",
    Some(other) => other,
    None => return (Some("Dot 已连接".to_string()), None),
  };
  let pretty = if label == label.to_ascii_lowercase() {
    let mut chars = label.chars();
    match chars.next() {
      Some(c) => format!("{}{}", c.to_ascii_uppercase(), chars.as_str()),
      None => "Dot".to_string(),
    }
  } else {
    label.to_string()
  };
  let summary = format!("{pretty} · Dot");
  let detail = QuotaDetail {
    plan_label: "ChatGPT 订阅".to_string(),
    plan_value: summary.clone(),
    plan_subtext: Some("ChatGPT Dot 原生通道".to_string()),
    plan_used_percent: None,
    extra_label: None,
    extra_value: None,
    extra_subtext: None,
    extra_used_percent: None,
  };
  (Some(summary), Some(detail))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DotQuotaSnapshot {
  pub summary: Option<String>,
  pub remaining_percent: Option<u8>,
  pub detail: Option<QuotaDetail>,
}

fn format_dot_plan_pretty(plan_type: Option<&str>) -> Option<String> {
  let clean = plan_type
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(|s| s.to_ascii_lowercase());
  let label = match clean.as_deref()? {
    "plus" => "Plus".to_string(),
    "pro" => "Pro".to_string(),
    "prolite" => "Pro Lite".to_string(),
    "team" | "self_serve_business_prolite" | "self_serve_business_usage_based" => "Team".to_string(),
    "business" | "ent26" => "Business".to_string(),
    "enterprise" | "hc" | "hc_consumption" => "Enterprise".to_string(),
    "edu" | "education" | "edu_plus" | "edu_pro" => "Edu".to_string(),
    "free" => "Free".to_string(),
    other => {
      let mut chars = other.chars();
      match chars.next() {
        Some(c) => format!("{}{}", c.to_ascii_uppercase(), chars.as_str()),
        None => return None,
      }
    }
  };
  Some(label)
}

fn parse_u8_percent(v: Option<&Value>) -> Option<u8> {
  let num = v.and_then(|x| x.as_f64().or_else(|| x.as_u64().map(|u| u as f64)))?;
  if !num.is_finite() {
    return None;
  }
  Some(num.clamp(0.0, 100.0).round() as u8)
}

fn parse_i64_field(v: Option<&Value>) -> Option<i64> {
  v.and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f.round() as i64)))
}

fn format_dot_window_labels(window_seconds: Option<u64>, is_secondary: bool) -> (&'static str, &'static str) {
  match window_seconds {
    Some(s) if s <= 21_600 => ("5小时", "5h"),
    Some(s) if s <= 90_000 => ("今日", "日"),
    Some(s) if s <= 691_200 => ("周限额", "周"),
    Some(_) => ("月限额", "月"),
    None if is_secondary => ("周限额", "周"),
    None => ("5小时", "5h"),
  }
}

fn format_dot_reset_text(reset_after_seconds: Option<i64>, reset_at: Option<i64>) -> Option<String> {
  let remaining_secs = match reset_after_seconds {
    Some(secs) if secs > 0 => secs,
    _ => {
      let at = reset_at?;
      let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
      let diff = at - now_secs;
      if diff <= 0 {
        return Some("即将重置".to_string());
      }
      diff
    }
  };
  let total_mins = (remaining_secs + 59) / 60;
  let days = total_mins / (60 * 24);
  let hours = (total_mins % (60 * 24)) / 60;
  let mins = total_mins % 60;
  if days > 0 {
    if hours > 0 {
      Some(format!("约 {days}天{hours}小时后重置"))
    } else {
      Some(format!("约 {days}天后重置"))
    }
  } else if hours > 0 {
    if mins > 0 {
      Some(format!("约 {hours}小时{mins}分后重置"))
    } else {
      Some(format!("约 {hours}小时后重置"))
    }
  } else {
    Some(format!("约 {}分钟后重置", total_mins.max(1)))
  }
}

pub fn parse_dot_wham_usage(val: &Value, fallback_plan_type: Option<&str>) -> Option<DotQuotaSnapshot> {
  let plan_raw = non_empty_str(val.get("plan_type")).or_else(|| {
    fallback_plan_type
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(ToString::to_string)
  });
  let plan_pretty = format_dot_plan_pretty(plan_raw.as_deref());

  let extra_dot_bucket = val
    .get("additional_rate_limits")
    .and_then(|v| v.as_array())
    .and_then(|arr| {
      arr.iter().find(|entry| {
        let matches = |key: &str| {
          non_empty_str(entry.get(key))
            .map(|s| s.to_ascii_lowercase())
            .is_some_and(|s| s.contains("aeon") || s.contains("dot") || s.contains("orbit"))
        };
        matches("limit_name") || matches("metered_feature")
      })
    });

  let rate_limit = extra_dot_bucket
    .and_then(|b| b.get("rate_limit"))
    .filter(|v| v.is_object())
    .or_else(|| val.get("rate_limit").filter(|v| v.is_object()));

  let bucket_blocked = rate_limit
    .map(|rl| {
      rl.get("limit_reached").and_then(|v| v.as_bool()) == Some(true)
        || rl.get("allowed").and_then(|v| v.as_bool()) == Some(false)
    })
    .unwrap_or(false)
    || val
      .get("spend_control")
      .and_then(|sc| sc.get("reached"))
      .and_then(|v| v.as_bool())
      == Some(true);

  let parse_win = |win: &Value| {
    let used = parse_u8_percent(win.get("used_percent"))?;
    let window_secs = win.get("limit_window_seconds").and_then(|v| v.as_u64());
    let reset_after = parse_i64_field(win.get("reset_after_seconds"));
    let reset_at = parse_i64_field(win.get("reset_at"));
    Some((
      used,
      window_secs,
      format_dot_reset_text(reset_after, reset_at),
    ))
  };

  let mut primary = rate_limit
    .and_then(|rl| rl.get("primary_window"))
    .and_then(parse_win);
  let mut secondary = rate_limit
    .and_then(|rl| rl.get("secondary_window"))
    .and_then(parse_win);

  if bucket_blocked
    && primary.as_ref().is_none_or(|p| p.0 < 100)
    && secondary.as_ref().is_none_or(|s| s.0 < 100)
  {
    if let Some(ref mut p) = primary {
      p.0 = 100;
    } else if let Some(ref mut s) = secondary {
      s.0 = 100;
    }
  }

  let credits_obj = val.get("credits").filter(|v| v.is_object());
  let unlimited = credits_obj
    .and_then(|c| c.get("unlimited"))
    .and_then(|v| v.as_bool())
    == Some(true);
  let has_credits = credits_obj
    .and_then(|c| c.get("has_credits"))
    .and_then(|v| v.as_bool())
    == Some(true);
  let credits_balance = credits_obj.and_then(|c| c.get("balance")).and_then(|b| {
    b.as_str()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty())
      .or_else(|| b.as_f64().map(|f| format!("{f:.2}")))
  });
  let credits_note = if unlimited {
    Some("Credits 无限".to_string())
  } else if let Some(ref bal) = credits_balance {
    if has_credits || bal != "0" && bal != "0.00" {
      Some(format!("Credits 余额 {bal}"))
    } else {
      None
    }
  } else if has_credits {
    Some("Credits 可用".to_string())
  } else {
    None
  };

  if let Some((p_used, p_secs, p_reset)) = primary {
    let (p_label_base, p_short) = format_dot_window_labels(p_secs, false);
    let plan_label = match plan_pretty.as_deref() {
      Some(p) => format!("{p} · {p_label_base}"),
      None => p_label_base.to_string(),
    };
    let plan_value = if p_used >= 100 {
      "已限额 (100%)".to_string()
    } else {
      format!("已使用 {p_used}%")
    };

    let (extra_label, extra_value, extra_subtext, extra_used_percent, s_summary_part, max_used) =
      if let Some((s_used, s_secs, s_reset)) = secondary {
        let (s_label_base, s_short) = format_dot_window_labels(s_secs, true);
        let e_val = if s_used >= 100 {
          "已限额 (100%)".to_string()
        } else {
          format!("已使用 {s_used}%")
        };
        let mut sub_parts = Vec::new();
        if let Some(sr) = s_reset {
          sub_parts.push(sr);
        }
        if let Some(ref cn) = credits_note {
          sub_parts.push(cn.clone());
        }
        let e_sub = if sub_parts.is_empty() {
          None
        } else {
          Some(sub_parts.join(" · "))
        };
        (
          Some(s_label_base.to_string()),
          Some(e_val),
          e_sub,
          Some(s_used),
          Some(format!("{s_short} {s_used}%")),
          p_used.max(s_used),
        )
      } else if let Some(ref cn) = credits_note {
        let e_val = if unlimited {
          "无限".to_string()
        } else {
          credits_balance
            .clone()
            .unwrap_or_else(|| "可用".to_string())
        };
        (
          Some("Credits".to_string()),
          Some(e_val),
          Some(cn.clone()),
          Some(0),
          None,
          p_used,
        )
      } else {
        (None, None, None, None, None, p_used)
      };

    let mut summary_parts = Vec::new();
    if let Some(ref p) = plan_pretty {
      summary_parts.push(p.clone());
    }
    if max_used >= 100 {
      summary_parts.push("已限额".to_string());
    } else {
      summary_parts.push(format!("{p_short} {p_used}%"));
      if let Some(sp) = s_summary_part {
        summary_parts.push(sp);
      }
    }
    let summary = Some(summary_parts.join(" · "));
    let remaining_percent = if (max_used >= 100 || bucket_blocked) && !unlimited && !has_credits {
      Some(0)
    } else {
      Some(100u8.saturating_sub(max_used))
    };

    return Some(DotQuotaSnapshot {
      summary,
      remaining_percent,
      detail: Some(QuotaDetail {
        plan_label,
        plan_value,
        plan_subtext: p_reset,
        plan_used_percent: Some(p_used),
        extra_label,
        extra_value,
        extra_subtext,
        extra_used_percent,
      }),
    });
  }

  if let Some((s_used, s_secs, s_reset)) = secondary {
    let (s_label_base, s_short) = format_dot_window_labels(s_secs, true);
    let plan_label = match plan_pretty.as_deref() {
      Some(p) => format!("{p} · {s_label_base}"),
      None => s_label_base.to_string(),
    };
    let plan_value = if s_used >= 100 {
      "已限额 (100%)".to_string()
    } else {
      format!("已使用 {s_used}%")
    };
    let mut parts = Vec::new();
    if let Some(ref p) = plan_pretty {
      parts.push(p.clone());
    }
    parts.push(if s_used >= 100 {
      "已限额".to_string()
    } else {
      format!("{s_short} {s_used}%")
    });
    return Some(DotQuotaSnapshot {
      summary: Some(parts.join(" · ")),
      remaining_percent: Some(100u8.saturating_sub(s_used)),
      detail: Some(QuotaDetail {
        plan_label,
        plan_value,
        plan_subtext: s_reset,
        plan_used_percent: Some(s_used),
        extra_label: credits_note.as_ref().map(|_| "Credits".to_string()),
        extra_value: credits_note.clone(),
        extra_subtext: None,
        extra_used_percent: credits_note.as_ref().map(|_| 0),
      }),
    });
  }

  if let Some(cn) = credits_note {
    let summary = match plan_pretty.as_deref() {
      Some(p) => format!("{p} · {cn}"),
      None => cn.clone(),
    };
    return Some(DotQuotaSnapshot {
      summary: Some(summary.clone()),
      remaining_percent: None,
      detail: Some(QuotaDetail {
        plan_label: plan_pretty.unwrap_or_else(|| "ChatGPT 订阅".to_string()),
        plan_value: cn,
        plan_subtext: Some("ChatGPT Dot 原生通道".to_string()),
        plan_used_percent: None,
        extra_label: None,
        extra_value: None,
        extra_subtext: None,
        extra_used_percent: None,
      }),
    });
  }

  None
}

pub async fn fetch_dot_quota(proxy_url: Option<&Url>, session: &DotSessionInfo) -> DotQuotaSnapshot {
  let fallback = || {
    let (summary, detail) = format_dot_quota(session.plan_type.as_deref());
    DotQuotaSnapshot {
      summary,
      remaining_percent: None,
      detail,
    }
  };
  let Ok(client) = build_protocol_http_client(proxy_url, 20) else {
    return fallback();
  };
  let build_headers = || {
    let mut headers = build_backend_api_headers(session);
    headers.insert(
      reqwest::header::HeaderName::from_static("oai-app-brand"),
      reqwest::header::HeaderValue::from_static("codex"),
    );
    headers.insert(
      reqwest::header::HeaderName::from_static("x-openai-codex-pricing-chooser"),
      reqwest::header::HeaderValue::from_static("1"),
    );
    headers
  };
  let resp = match client
    .get(DOT_WHAM_USAGE_URL)
    .headers(build_headers())
    .send()
    .await
  {
    Ok(r) => r,
    Err(err) if err.is_connect() || err.is_request() || err.is_timeout() || err.is_body() => {
      crate::protocol_client::evict_protocol_http_client(proxy_url);
      let Ok(fresh_cli) = crate::protocol_client::build_fresh_protocol_http_client(proxy_url, 20)
      else {
        return fallback();
      };
      match fresh_cli
        .get(DOT_WHAM_USAGE_URL)
        .headers(build_headers())
        .send()
        .await
      {
        Ok(r) => r,
        Err(_) => return fallback(),
      }
    }
    Err(_) => return fallback(),
  };
  if !resp.status().is_success() {
    return fallback();
  }
  let val: Value = match resp.json().await {
    Ok(v) => v,
    Err(_) => return fallback(),
  };
  parse_dot_wham_usage(&val, session.plan_type.as_deref()).unwrap_or_else(fallback)
}

fn is_cloudflare_html(status: reqwest::StatusCode, content_type: &str, body: &str) -> bool {
  if status.as_u16() == 403 && content_type.to_ascii_lowercase().contains("text/html") {
    return true;
  }
  let lower = body.to_ascii_lowercase();
  lower.contains("just a moment")
    || lower.contains("cf-browser-verification")
    || lower.contains("challenge-platform")
}

pub async fn fetch_session_info(
  proxy_url: Option<&Url>,
  cookie_header: &str,
) -> ProtocolOutcome<DotSessionInfo> {
  if cookie_header.trim().is_empty() {
    return ProtocolOutcome::NeedsAuth("未读取到 ChatGPT 登录 Cookie，请先完成登录".to_string());
  }
  let client = match build_protocol_http_client(proxy_url, 20) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };
  let resp = match client
    .get(DOT_SESSION_URL)
    .header(reqwest::header::COOKIE, cookie_header)
    .header(reqwest::header::ACCEPT, "application/json")
    .header(reqwest::header::REFERER, "https://chatgpt.com/dots")
    .header(reqwest::header::ORIGIN, DOT_WEB_ORIGIN)
    .send()
    .await
  {
    Ok(r) => r,
    Err(e) => return ProtocolOutcome::FallbackWebView(format!("请求 ChatGPT 会话失败: {e}")),
  };

  let status = resp.status();
  let ctype = resp
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .unwrap_or("")
    .to_string();
  let body = resp.text().await.unwrap_or_default();

  if is_cloudflare_html(status, &ctype, &body) {
    return ProtocolOutcome::FallbackWebView(
      "ChatGPT 触发风控验证，请切回网页端窗口手动完成验证".to_string(),
    );
  }
  if status.as_u16() == 401 || status.as_u16() == 403 {
    return ProtocolOutcome::NeedsAuth(format!("ChatGPT 登录已失效 (HTTP {})", status.as_u16()));
  }
  if !status.is_success() {
    return ProtocolOutcome::FallbackWebView(format!(
      "获取 ChatGPT 会话失败 (HTTP {})",
      status.as_u16()
    ));
  }

  let val: Value = match serde_json::from_str(&body) {
    Ok(v) => v,
    Err(_) => {
      return ProtocolOutcome::FallbackWebView("ChatGPT 会话响应格式异常".to_string());
    }
  };
  let access_token = val
    .get("accessToken")
    .or_else(|| val.get("access_token"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  let Some(access_token) = access_token else {
    return ProtocolOutcome::NeedsAuth("ChatGPT 当前未登录，请重新授权登录".to_string());
  };

  let (jwt_acc, jwt_plan) = parse_jwt_auth_claims(&access_token);
  let account_id = val
    .get("account")
    .and_then(|a| a.get("id"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
    .or(jwt_acc);
  let plan_type = val
    .get("account")
    .and_then(|a| a.get("planType").or_else(|| a.get("plan_type")))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
    .or(jwt_plan);

  let user_obj = val.get("user");
  let display_name = user_obj
    .and_then(|u| u.get("name"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  let email = user_obj
    .and_then(|u| u.get("email"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(|s| s.to_ascii_lowercase());
  let avatar_url = user_obj
    .and_then(|u| u.get("image").or_else(|| u.get("picture")))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| s.starts_with("http://") || s.starts_with("https://") || s.starts_with("data:"))
    .map(ToString::to_string);

  ProtocolOutcome::Ok(DotSessionInfo {
    access_token,
    account_id,
    plan_type,
    display_name,
    email,
    avatar_url,
  })
}

fn build_asb_headers(session: &DotSessionInfo, accept: &str) -> reqwest::header::HeaderMap {
  let mut h = reqwest::header::HeaderMap::new();
  h.insert(
    reqwest::header::USER_AGENT,
    reqwest::header::HeaderValue::from_static(DOT_DESKTOP_USER_AGENT),
  );
  h.insert(
    reqwest::header::HeaderName::from_static("originator"),
    reqwest::header::HeaderValue::from_static(DOT_DESKTOP_ORIGINATOR),
  );
  h.insert(
    reqwest::header::CONTENT_TYPE,
    reqwest::header::HeaderValue::from_static("application/json"),
  );
  if let Ok(av) = reqwest::header::HeaderValue::from_str(accept) {
    h.insert(reqwest::header::ACCEPT, av);
  }
  if let Ok(auth) = reqwest::header::HeaderValue::from_str(&format!("Bearer {}", session.access_token)) {
    h.insert(reqwest::header::AUTHORIZATION, auth);
  }
  if let Some(ref aid) = session.account_id {
    if let Ok(v) = reqwest::header::HeaderValue::from_str(aid) {
      h.insert(reqwest::header::HeaderName::from_static("chatgpt-account-id"), v);
    }
  }
  h.insert(
    reqwest::header::HeaderName::from_static("x-openai-product-sku"),
    reqwest::header::HeaderValue::from_static(DOT_PRODUCT_SKU),
  );
  h
}

fn map_asb_error<T>(status_code: u16, body: &Value, raw_text: &str) -> ProtocolOutcome<T> {
  let code = body.get("code").and_then(|v| v.as_u64());
  let msg = body
    .get("message")
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string);
  if status_code == 401 || code == Some(16) {
    return ProtocolOutcome::NeedsAuth(
      msg.unwrap_or_else(|| "ChatGPT Dot 鉴权已过期，请重新登录".to_string()),
    );
  }
  if status_code == 403 || code == Some(7) {
    return ProtocolOutcome::FallbackWebView(
      msg.unwrap_or_else(|| "当前账号暂无 Dot 权限或需要 Plus / Pro 订阅".to_string()),
    );
  }
  let detail = msg.unwrap_or_else(|| {
    let snip: String = raw_text.trim().chars().take(180).collect();
    if snip.is_empty() {
      format!("Dot RPC 返回 HTTP {status_code}")
    } else {
      format!("Dot RPC 返回 HTTP {status_code}: {snip}")
    }
  });
  ProtocolOutcome::FallbackWebView(detail)
}

async fn asb_unary_rpc(
  client: &reqwest::Client,
  session: &DotSessionInfo,
  method: &str,
  request: Value,
) -> ProtocolOutcome<Value> {
  let payload = serde_json::json!({
    "method": format!("{DOT_THREAD_SERVICE}/{method}"),
    "request": request,
  });
  let resp = match client
    .post(DOT_ASB_GRPC_URL)
    .headers(build_asb_headers(session, "application/json"))
    .json(&payload)
    .send()
    .await
  {
    Ok(r) => r,
    Err(e) => return ProtocolOutcome::FallbackWebView(format!("Dot {method} 请求失败: {e}")),
  };
  let status = resp.status();
  let ctype = resp
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .unwrap_or("")
    .to_string();
  let raw = resp.text().await.unwrap_or_default();
  if is_cloudflare_html(status, &ctype, &raw) {
    return ProtocolOutcome::FallbackWebView("Dot 接口返回验证页，请切回网页端处理".to_string());
  }
  let parsed: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
  if !status.is_success() {
    return map_asb_error(status.as_u16(), &parsed, &raw);
  }
  ProtocolOutcome::Ok(parsed)
}

pub fn pick_aeon_thread_from_list(val: &Value) -> Option<String> {
  let items = val
    .get("data")
    .and_then(|d| d.get("values").or_else(|| d.as_array().map(|_| d)))
    .and_then(|v| v.as_array())?;
  for item in items {
    let source = item
      .get("threadSource")
      .or_else(|| item.get("thread_source"))
      .and_then(|v| v.as_str())
      .map(str::trim);
    let product = item
      .get("product")
      .and_then(|v| v.as_str())
      .map(str::trim);
    let is_aeon = source == Some("aeon") || product == Some("PRODUCT_DOT");
    if is_aeon {
      if let Some(tid) = non_empty_str(item.get("id")) {
        return Some(tid);
      }
    }
  }
  None
}

async fn resolve_aeon_thread_via_asb(
  client: &reqwest::Client,
  session: &DotSessionInfo,
) -> ProtocolOutcome<(String, String)> {
  let list_res = asb_unary_rpc(
    client,
    session,
    "ListThreads",
    serde_json::json!({ "limit": 20, "archived": false }),
  )
  .await;
  match list_res {
    ProtocolOutcome::Ok(lval) => {
      if let Some(tid) = pick_aeon_thread_from_list(&lval) {
        return ProtocolOutcome::Ok((tid.clone(), format!("https://chatgpt.com/dots/{tid}")));
      }
    }
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
    ProtocolOutcome::FallbackWebView(_) => {}
  }

  let start_res = asb_unary_rpc(
    client,
    session,
    "StartCanonicalAeonThread",
    serde_json::json!({ "threadSource": "aeon" }),
  )
  .await;
  match start_res {
    ProtocolOutcome::Ok(val) => {
      if let Some(tid) = non_empty_str(val.get("thread").and_then(|t| t.get("id"))) {
        return ProtocolOutcome::Ok((tid.clone(), format!("https://chatgpt.com/dots/{tid}")));
      }
    }
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
    ProtocolOutcome::FallbackWebView(err) => return ProtocolOutcome::FallbackWebView(err),
  }

  ProtocolOutcome::FallbackWebView("未能创建或定位 ChatGPT Dot 会话线程".to_string())
}

fn extract_user_input_text(content_val: &Value) -> String {
  let values = content_val
    .get("values")
    .and_then(|v| v.as_array())
    .or_else(|| content_val.as_array());
  let Some(arr) = values else {
    return String::new();
  };
  let mut parts = Vec::new();
  for item in arr {
    if let Some(t) = item
      .get("text")
      .and_then(|tv| tv.get("text").or(Some(tv)))
      .and_then(|v| v.as_str())
    {
      let clean = t.trim();
      if !clean.is_empty() {
        parts.push(clean);
      }
    }
  }
  parts.join("\n")
}

pub fn parse_read_thread_messages(val: &Value) -> Vec<DotRemoteMessage> {
  let mut out = Vec::new();
  let thread = val.get("thread").unwrap_or(val);
  let turns_arr = thread
    .get("turns")
    .and_then(|t| t.get("values").and_then(|v| v.as_array()).or_else(|| t.as_array()))
    .cloned()
    .unwrap_or_default();

  for (t_idx, turn) in turns_arr.iter().enumerate() {
    let base_ts = turn
      .get("startedAt")
      .or_else(|| turn.get("started_at"))
      .and_then(|v| v.as_u64())
      .map(|s| if s < 10_000_000_000 { s * 1000 } else { s })
      .unwrap_or_else(|| now_ms().saturating_add(t_idx as u64 * 10));
    let items_arr = turn
      .get("items")
      .and_then(|it| it.get("values").and_then(|v| v.as_array()).or_else(|| it.as_array()))
      .cloned()
      .unwrap_or_default();
    for (i_idx, item) in items_arr.iter().enumerate() {
      if let Some(um) = item.get("userMessage").or_else(|| item.get("user_message")) {
        let text = um
          .get("content")
          .map(extract_user_input_text)
          .unwrap_or_default();
        if !text.trim().is_empty() {
          let id = um
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("dot-u-{t_idx}-{i_idx}"));
          out.push(DotRemoteMessage {
            id,
            role: "user".to_string(),
            content: text,
            created_at_ms: base_ts.saturating_add(i_idx as u64),
          });
        }
      } else if let Some(am) = item.get("agentMessage").or_else(|| item.get("agent_message")) {
        let text = am
          .get("text")
          .and_then(|v| v.as_str())
          .map(str::trim)
          .unwrap_or("")
          .to_string();
        if !text.is_empty() {
          let id = am
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("dot-a-{t_idx}-{i_idx}"));
          out.push(DotRemoteMessage {
            id,
            role: "assistant".to_string(),
            content: text,
            created_at_ms: base_ts.saturating_add(i_idx as u64),
          });
        }
      }
    }
  }
  out
}

#[derive(Debug, PartialEq, Eq)]
pub enum DotAttachEvent {
  Delta { turn_id: Option<String>, delta: String },
  ItemText { turn_id: Option<String>, text: String },
  TurnCompleted { turn_id: Option<String>, error: Option<String> },
  Error(String),
  AuthError(String),
}

pub fn parse_attach_ndjson_line(line: &str) -> Option<DotAttachEvent> {
  let trimmed = line.trim();
  if trimmed.is_empty() {
    return None;
  }
  let val: Value = serde_json::from_str(trimmed).ok()?;
  if let Some(err) = val.get("error") {
    let code = err.get("code").and_then(|v| v.as_u64());
    let msg = err
      .get("message")
      .and_then(|v| v.as_str())
      .unwrap_or("Dot 流式连接出错")
      .to_string();
    if code == Some(16) {
      return Some(DotAttachEvent::AuthError(msg));
    }
    return Some(DotAttachEvent::Error(msg));
  }
  let notif = val.get("result")?.get("notification")?;

  if let Some(wrapper) = notif
    .get("itemAgentMessageDelta")
    .or_else(|| notif.get("item_agent_message_delta"))
  {
    let params = wrapper.get("params").unwrap_or(wrapper);
    let delta = params
      .get("delta")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .to_string();
    if !delta.is_empty() {
      let turn_id = params
        .get("turnId")
        .or_else(|| params.get("turn_id"))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
      return Some(DotAttachEvent::Delta { turn_id, delta });
    }
  }

  if let Some(wrapper) = notif
    .get("itemCompleted")
    .or_else(|| notif.get("item_completed"))
  {
    let params = wrapper.get("params").unwrap_or(wrapper);
    let item = params.get("item").unwrap_or(params);
    if let Some(am) = item.get("agentMessage").or_else(|| item.get("agent_message")) {
      let text = am
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      if !text.is_empty() {
        let turn_id = params
          .get("turnId")
          .or_else(|| params.get("turn_id"))
          .and_then(|v| v.as_str())
          .map(ToString::to_string);
        return Some(DotAttachEvent::ItemText { turn_id, text });
      }
    }
  }

  if let Some(wrapper) = notif
    .get("turnCompleted")
    .or_else(|| notif.get("turn_completed"))
  {
    let params = wrapper.get("params").unwrap_or(wrapper);
    let turn = params.get("turn").unwrap_or(params);
    let turn_id = turn
      .get("id")
      .and_then(|v| v.as_str())
      .map(ToString::to_string);
    let error = turn
      .get("error")
      .and_then(|e| e.get("message").or(Some(e)))
      .and_then(|v| v.as_str())
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(ToString::to_string);
    return Some(DotAttachEvent::TurnCompleted { turn_id, error });
  }

  if let Some(wrapper) = notif.get("error") {
    let params = wrapper.get("params").unwrap_or(wrapper);
    let will_retry = params
      .get("willRetry")
      .or_else(|| params.get("will_retry"))
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    if !will_retry {
      let msg = params
        .get("error")
        .and_then(|e| e.get("message").or(Some(e)))
        .and_then(|v| v.as_str())
        .unwrap_or("Dot 生成失败")
        .to_string();
      return Some(DotAttachEvent::Error(msg));
    }
  }

  None
}

#[allow(dead_code)]
pub async fn fetch_thread_messages(
  proxy_url: Option<&Url>,
  cookie_header: &str,
  bound_thread_url: Option<&str>,
) -> ProtocolOutcome<(String, Vec<DotRemoteMessage>)> {
  let session = match fetch_session_info(proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(s) => s,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let Some(tid) = bound_thread_url.and_then(extract_thread_id_from_url) else {
    return ProtocolOutcome::Ok((String::new(), Vec::new()));
  };
  let client = match build_protocol_http_client(proxy_url, 25) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };
  let resp = match asb_unary_rpc(
    &client,
    &session,
    "ReadThread",
    serde_json::json!({ "threadId": tid, "includeTurns": true }),
  )
  .await
  {
    ProtocolOutcome::Ok(v) => v,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let thread_url = format!("https://chatgpt.com/dots/{tid}");
  ProtocolOutcome::Ok((thread_url, parse_read_thread_messages(&resp)))
}

pub fn assemble_asb_turn_text(completed: &[String], current_delta: &str) -> String {
  let mut parts: Vec<String> = Vec::with_capacity(completed.len() + 1);
  for item in completed {
    let clean = item.trim();
    if !clean.is_empty() {
      parts.push(clean.to_string());
    }
  }
  let delta_trim = current_delta.trim();
  if !delta_trim.is_empty() && parts.last().map(String::as_str) != Some(delta_trim) {
    parts.push(delta_trim.to_string());
  }
  parts.join("\n\n")
}

async fn send_and_stream_via_asb(
  client: &reqwest::Client,
  session: &DotSessionInfo,
  thread_id: &str,
  canonical_url: &str,
  prompt: &str,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  group_checkpoint: Option<SubmissionCheckpoint<'_, Option<DotFollowupMeta>>>,
) -> ProtocolOutcome<DotSendResult> {
  let attach_payload = serde_json::json!({
    "method": format!("{DOT_THREAD_SERVICE}/Attach"),
    "request": { "threadId": thread_id },
  });
  let mut attach_resp = match client
    .post(DOT_ASB_GRPC_URL)
    .headers(build_asb_headers(session, "application/x-ndjson"))
    .json(&attach_payload)
    .send()
    .await
  {
    Ok(r) => r,
    Err(e) => return ProtocolOutcome::FallbackWebView(format!("建立 Dot 流式订阅失败: {e}")),
  };
  if !attach_resp.status().is_success() {
    let st = attach_resp.status().as_u16();
    let raw = attach_resp.text().await.unwrap_or_default();
    let val: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    return map_asb_error(st, &val, &raw);
  }

  if let Some(checkpoint) = group_checkpoint {
    if let Err(error) = checkpoint(None).await {
      return ProtocolOutcome::FallbackWebView(error);
    }
  }
  let add_res = asb_unary_rpc(
    client,
    session,
    "AddUserMessage",
    serde_json::json!({
      "threadId": thread_id,
      "clientUserMessageId": Uuid::new_v4().to_string(),
      "input": {
        "values": [
          {
            "text": { "text": prompt }
          }
        ]
      }
    }),
  )
  .await;

  let target_turn_id = match add_res {
    ProtocolOutcome::Ok(val) => val
      .get("turn")
      .and_then(|t| t.get("id"))
      .and_then(|v| v.as_str())
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(ToString::to_string),
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };

  let mut buf = String::new();
  let mut completed_items: Vec<String> = Vec::new();
  let mut current_delta = String::new();
  let started = Instant::now();
  let total_limit = Duration::from_secs(240);
  let idle_limit = Duration::from_secs(90);

  let ok_result = |text: String, complete| DotSendResult {
    reply: ProtocolReply {
      text,
      media: Vec::new(),
      thread_url: Some(canonical_url.to_string()),
    },
    followup_meta: None,
    complete,
  };
  let belongs_to_turn = |turn_id: Option<&str>| {
    target_turn_id.is_none() || turn_id.is_none() || turn_id == target_turn_id.as_deref()
  };

  loop {
    let elapsed = started.elapsed();
    if elapsed >= total_limit {
      break;
    }
    let wait_dur = idle_limit.min(total_limit - elapsed);
    let next_chunk = match tokio::time::timeout(wait_dur, attach_resp.chunk()).await {
      Ok(Ok(item)) => item,
      _ => break,
    };
    let Some(bytes) = next_chunk else {
      break;
    };
    buf.push_str(&String::from_utf8_lossy(&bytes));
    while let Some(nl) = buf.find('\n') {
      let line = buf[..nl].to_string();
      buf.drain(..=nl);
      if let Some(evt) = parse_attach_ndjson_line(&line) {
        match evt {
          DotAttachEvent::Delta { turn_id, delta } => {
            if belongs_to_turn(turn_id.as_deref()) {
              current_delta.push_str(&delta);
              let joined = assemble_asb_turn_text(&completed_items, &current_delta);
              if !joined.is_empty() {
                if let Some(ref tx) = progress_tx {
                  let _ = tx.send(joined);
                }
              }
            }
          }
          DotAttachEvent::ItemText { turn_id, text } => {
            if belongs_to_turn(turn_id.as_deref()) {
              let clean = text.trim();
              if !clean.is_empty() {
                if completed_items.last().map(|s| s.trim()) != Some(clean) {
                  completed_items.push(clean.to_string());
                }
                current_delta.clear();
                let joined = assemble_asb_turn_text(&completed_items, &current_delta);
                if let Some(ref tx) = progress_tx {
                  let _ = tx.send(joined);
                }
              }
            }
          }
          DotAttachEvent::TurnCompleted { turn_id, error } => {
            if belongs_to_turn(turn_id.as_deref()) {
              let joined = assemble_asb_turn_text(&completed_items, &current_delta);
              if let Some(err_msg) = error {
                if group_checkpoint.is_some() || joined.trim().is_empty() {
                  return ProtocolOutcome::FallbackWebView(err_msg);
                }
              }
              return ProtocolOutcome::Ok(ok_result(joined, true));
            }
          }
          DotAttachEvent::AuthError(m) if group_checkpoint.is_some() => {
            return ProtocolOutcome::FallbackWebView(m);
          }
          DotAttachEvent::AuthError(m) => return ProtocolOutcome::NeedsAuth(m),
          DotAttachEvent::Error(m) => {
            let joined = assemble_asb_turn_text(&completed_items, &current_delta);
            if joined.trim().is_empty() {
              return ProtocolOutcome::FallbackWebView(m);
            }
            return ProtocolOutcome::Ok(ok_result(joined, false));
          }
        }
      }
    }
  }

  let mut accumulated = assemble_asb_turn_text(&completed_items, &current_delta);
  if accumulated.trim().is_empty() {
    if let ProtocolOutcome::Ok(read_val) = asb_unary_rpc(
      &client,
      session,
      "ReadThread",
      serde_json::json!({ "threadId": thread_id, "includeTurns": true }),
    )
    .await
    {
      let msgs = parse_read_thread_messages(&read_val);
      let after_last_user_start = msgs
        .iter()
        .rposition(|m| m.role == "user")
        .map(|pos| pos + 1)
        .unwrap_or(0);
      let asst_parts: Vec<String> = msgs[after_last_user_start..]
        .iter()
        .filter(|m| m.role == "assistant" && !m.content.trim().is_empty())
        .map(|m| m.content.trim().to_string())
        .collect();
      if !asst_parts.is_empty() {
        accumulated = asst_parts.join("\n\n");
      }
    }
  }

  if accumulated.trim().is_empty() {
    return ProtocolOutcome::FallbackWebView("Dot 暂未返回有效回复，建议稍后重试".to_string());
  }

  ProtocolOutcome::Ok(ok_result(accumulated, true))
}

async fn send_and_stream_with_session(
  proxy_url: Option<&Url>,
  session: &DotSessionInfo,
  prompt: &str,
  bound_thread_url: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  group_checkpoint: Option<SubmissionCheckpoint<'_, Option<DotFollowupMeta>>>,
  await_dispatch: bool,
) -> ProtocolOutcome<DotSendResult> {
  let client = match build_protocol_http_client(proxy_url, 240) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };

  match fetch_dot_profiles(&client, proxy_url, session).await {
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
    ProtocolOutcome::Ok(profiles) => {
      let mut selected = match select_dot_profile(&profiles, bound_thread_url) {
        Some(p) => p,
        None => match create_dot_profile(&client, proxy_url, session).await {
          ProtocolOutcome::Ok(p) => p,
          ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
          ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
          ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
        },
      };

      ensure_dot_resumed(&client, proxy_url, session, &mut selected).await;
      let canonical_url = format!("https://chatgpt.com/dots/{}", selected.id);

      let room_outcome = ensure_dot_messaging_room(&client, proxy_url, session, &mut selected).await;
      if let ProtocolOutcome::NeedsAuth(m) = room_outcome {
        return ProtocolOutcome::NeedsAuth(m);
      }

      if let ProtocolOutcome::Ok(room_id) = room_outcome {
        let room_reply = send_and_receive_via_messaging_room(
          &client,
          proxy_url,
          session,
          &selected.id,
          &room_id,
          prompt,
          progress_tx.as_ref(),
          group_checkpoint,
          await_dispatch,
        )
        .await;
        match room_reply {
          ProtocolOutcome::Ok(res) => return ProtocolOutcome::Ok(res),
          ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
          ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
          ProtocolOutcome::FallbackWebView(err) => {
            // Never repeat a direct room submission through a second thread.
            if group_checkpoint.is_none() {
              return ProtocolOutcome::FallbackWebView(err);
            }
            if let Some(ref root_tid) = selected.active_root_thread_id {
              return send_and_stream_via_asb(
                &client,
                session,
                root_tid,
                &canonical_url,
                prompt,
                progress_tx,
                group_checkpoint,
              )
              .await;
            }
            return ProtocolOutcome::FallbackWebView(err);
          }
        }
      }

      if let Some(ref root_tid) = selected.active_root_thread_id {
        return send_and_stream_via_asb(
          &client,
          session,
          root_tid,
          &canonical_url,
          prompt,
          progress_tx,
          group_checkpoint,
        )
        .await;
      }
      return ProtocolOutcome::FallbackWebView("未能定位当前 Dot 助手的聊天房间".to_string());
    }
    ProtocolOutcome::FallbackWebView(tbo_err) => {
      let (thread_id, canonical_url) = match resolve_aeon_thread_via_asb(&client, session).await {
        ProtocolOutcome::Ok(pair) => pair,
        ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
        ProtocolOutcome::FallbackWebView(_) => return ProtocolOutcome::FallbackWebView(tbo_err),
        ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
      };
      return send_and_stream_via_asb(
        &client,
        session,
        &thread_id,
        &canonical_url,
        prompt,
        progress_tx,
        group_checkpoint,
      )
      .await;
    }
  }
}

pub async fn send_and_stream_reply_with_meta(
  profile_dir: &Path,
  proxy_url: Option<&Url>,
  cookie_header: &str,
  prompt: &str,
  bound_thread_url: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  group_checkpoint: Option<SubmissionCheckpoint<'_, Option<DotFollowupMeta>>>,
  await_dispatch: bool,
) -> ProtocolOutcome<DotSendResult> {
  let direct = group_checkpoint.is_none();
  match send_and_stream_retaining_receipt(profile_dir, proxy_url, cookie_header, prompt,
    bound_thread_url, progress_tx, group_checkpoint, await_dispatch).await {
    ProtocolOutcome::Ok(r) if direct && !r.complete && r.reply.text.is_empty() && r.followup_meta.is_some() =>
      ProtocolOutcome::FallbackWebView("Dot 已提交，暂未收到回件，请核对原话题，未重发".into()),
    result => result,
  }
}

pub(crate) async fn send_and_stream_retaining_receipt(
  profile_dir: &Path,
  proxy_url: Option<&Url>,
  cookie_header: &str,
  prompt: &str,
  bound_thread_url: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  group_checkpoint: Option<SubmissionCheckpoint<'_, Option<DotFollowupMeta>>>,
  await_dispatch: bool,
) -> ProtocolOutcome<DotSendResult> {
  let session = match resolve_session_info(profile_dir, proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(s) => s,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };

  let first = send_and_stream_with_session(
    proxy_url,
    &session,
    prompt,
    bound_thread_url,
    progress_tx.clone(),
    group_checkpoint,
    await_dispatch,
  )
  .await;
  if let ProtocolOutcome::NeedsAuth(_) = &first {
    if let Some(creds) = load_oauth_credentials(profile_dir) {
      if let Some(ref rt) = creds.refresh_token {
        if let Ok(refreshed) = refresh_oauth_token(proxy_url, rt, Some(&creds)).await {
          let _ = save_oauth_credentials(profile_dir, &refreshed);
          return send_and_stream_with_session(
            proxy_url,
            &refreshed.to_session_info(),
            prompt,
            bound_thread_url,
            progress_tx,
            group_checkpoint,
            await_dispatch,
          )
          .await;
        }
      }
    }
  }
  first
}

pub async fn send_and_stream_reply_with_profile(
  profile_dir: &Path,
  proxy_url: Option<&Url>,
  cookie_header: &str,
  prompt: &str,
  bound_thread_url: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
) -> ProtocolOutcome<ProtocolReply> {
  match send_and_stream_reply_with_meta(
    profile_dir,
    proxy_url,
    cookie_header,
    prompt,
    bound_thread_url,
    progress_tx,
    None,
    false,
  )
  .await
  {
    ProtocolOutcome::Ok(res) => ProtocolOutcome::Ok(res.reply),
    ProtocolOutcome::NeedsAuth(m) => ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval {
      partial_text,
      thread_url,
      approval,
    } => ProtocolOutcome::NeedsApproval {
      partial_text,
      thread_url,
      approval,
    },
  }
}

#[allow(dead_code)]
pub async fn send_and_stream_reply(
  proxy_url: Option<&Url>,
  cookie_header: &str,
  prompt: &str,
  bound_thread_url: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
) -> ProtocolOutcome<ProtocolReply> {
  let session = match fetch_session_info(proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(s) => s,
    ProtocolOutcome::NeedsAuth(m) => return ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => return ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  match send_and_stream_with_session(proxy_url, &session, prompt, bound_thread_url, progress_tx, None, false).await {
    ProtocolOutcome::Ok(res) => ProtocolOutcome::Ok(res.reply),
    ProtocolOutcome::NeedsAuth(m) => ProtocolOutcome::NeedsAuth(m),
    ProtocolOutcome::FallbackWebView(m) => ProtocolOutcome::FallbackWebView(m),
    ProtocolOutcome::NeedsApproval {
      partial_text,
      thread_url,
      approval,
    } => ProtocolOutcome::NeedsApproval {
      partial_text,
      thread_url,
      approval,
    },
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn direct_lookup() -> DirectImageLookup {
    DirectImageLookup {
      topic: Some("topic".into()), thread: "https://chatgpt.com/dots/bound".into(),
      sent: Some("sent".into()), assistant: Some("ack".into()),
      receipt: Some(("room".into(), "request".into())),
    }
  }

  #[test]
  fn direct_dot_recheck_requires_the_exact_profile_room_and_safe_cursor() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    let mut profiles = parse_dot_profiles(&json!([
      {"id":"other", "messaging_room_id":"wrong", "is_primary":true},
      {"id":"bound", "messaging_room_id":"room"}
    ]));
    assert_eq!(lookup.room(&profiles), Some("room"));
    assert_eq!(lookup.room(&profiles[..1]), None);
    profiles[1].messaging_room_id = Some("changed".into());
    assert_eq!(lookup.room(&profiles), None);
    lookup.sent = Some("turn~v2_ab-c".into());
    assert_eq!(lookup.cursor(), Some("turn~v2_ab-c"));
    lookup.sent = Some("sent&limit=1".into());
    assert_eq!(lookup.cursor(), None);
    lookup.sent = None;
    assert_eq!(lookup.cursor(), Some("ack"));
    lookup.assistant = Some("dot-room-2".into());
    assert_eq!(lookup.cursor(), None);
  }

  #[test]
  fn dot_reconcile_empty_cursor_requires_unique_echo_and_exact_image_chain() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let mut page = vec![
      json!({"id":"b","role":"assistant","reply_to_id":"a","attachments":[{"type":"image","url":"https://files.oaiusercontent.com/right.png"}]}),
      json!({"id":"a","role":"assistant","reply_to_id":"sent"}),
      json!({"id":"near","role":"assistant","attachments":[{"type":"image","url":"https://files.oaiusercontent.com/wrong.png"}]}),
    ];
    assert!(lookup.reconcile_page(&page).is_err());
    page.push(json!({"id":"sent","request_id":"request","role":"user"}));
    let pics = lookup.reconcile_page(&page).unwrap();
    assert_eq!(pics.len(), 1);
    assert!(pics[0].url.ends_with("right.png"));
    page.reverse();
    assert_eq!(lookup.reconcile_page(&page).unwrap().len(), 1);
    page.push(page[0].clone());
    assert!(lookup.reconcile_page(&page).is_err());
    page.pop();
    page[0]["request_id"] = json!("another");
    assert!(lookup.reconcile_page(&page).is_err());
    page[0]["request_id"] = json!("request");
    page.truncate(2);
    assert!(lookup.reconcile_page(&page).err().unwrap().contains("未找到带本次关联编号"));
    lookup.receipt = None;
    assert!(lookup.reconcile_page(&page).is_err());
  }

  #[test]
  fn dot_reconcile_accepts_only_the_assistant_side_of_a_shared_turn_container() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let echo = json!({
      "id":"sent","role":"user","request_id":"request","created_at":1200,
      "attachments":[{"type":"image","url":"https://files.oaiusercontent.com/user-upload.png"}],
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0,
          "content":{"content_type":"multimodal_text","parts":["原图验收42"]},
          "attachments":[{"type":"image","url":"https://files.oaiusercontent.com/user-upload.png"}]},
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,"request_id":"request",
          "content":{"content_type":"multimodal_text","parts":["已完成",{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]},
          "files":[{"mime_type":"image/png","public_url":"https://files.oaiusercontent.com/delayed.png"}],
          "attachments":[
            {"type":"image","url":"https://files.oaiusercontent.com/private.png","is_private":true},
            {"type":"image","url":"https://files.oaiusercontent.com/signed.png?sig=x"}
          ]}
      ]
    });
    let next_user = json!({"id":"next","role":"user","created_at":1300});
    for page in [vec![echo.clone(),next_user.clone()], vec![next_user,echo.clone()]] {
      let files = lookup.reconcile_page(&page).unwrap();
      assert_eq!(files.len(), 2);
      assert!(files.iter().any(|f| f.url == "https://files.oaiusercontent.com/right.png"));
      assert!(files.iter().any(|f| f.url == "https://files.oaiusercontent.com/delayed.png"));
      assert!(!files.iter().any(|f| f.url.contains("user-upload") || f.url.contains("private") || f.url.contains("signed")));
      assert_eq!(lookup.images(&page).len(), 2);
    }
  }

  #[test]
  fn dot_shared_turn_container_without_user_boundaries_requires_exact_request_ids() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let echo = json!({
      "id":"sent","role":"user","request_id":"request","created_at":1200,
      "raw_messages":[
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,
          "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]}},
        {"id":"a2","author":{"role":"assistant"},"create_time":1801.0,
          "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/wrong.png"}]}}
      ]
    });
    let err = lookup.reconcile_page(&[echo]).err().unwrap();
    assert!(err.contains("边界") || err.contains("编号"), "{err}");
  }

  #[test]
  fn dot_shared_turn_container_accepts_raw_assistant_rows_scoped_to_the_exact_echo() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let echo = json!({
      "id":"sent","role":"user","request_id":"request","created_at":1200,
      "raw_messages":[
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,"request_id":"request",
          "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]}}
      ]
    });
    let files = lookup.reconcile_page(&[echo]).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].url, "https://files.oaiusercontent.com/right.png");
  }

  #[test]
  fn dot_shared_turn_container_stops_at_the_next_raw_user_turn() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let echo = json!({
      "id":"sent","role":"user","request_id":"request","created_at":1200,
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0,"request_id":"request"},
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,"request_id":"request",
          "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]}},
        {"id":"u2","author":{"role":"user"},"create_time":1210.0,"request_id":"other"},
        {"id":"a2","author":{"role":"assistant"},"create_time":1211.0,"request_id":"other",
          "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/wrong.png"}]}}
      ]
    });
    let files = lookup.reconcile_page(&[echo]).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].url, "https://files.oaiusercontent.com/right.png");
  }

  #[test]
  fn dot_shared_turn_container_rejects_ambiguous_or_out_of_order_turns() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let assistant = |at: f64| json!({"id":"a1","author":{"role":"assistant"},"create_time":at,
      "content":{"parts":[{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]}});
    let ambiguous = json!({"id":"sent","role":"user","request_id":"request","created_at":1200,
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0}, assistant(1201.0),
        {"id":"u2","author":{"role":"user"},"create_time":1210.0}
      ]});
    let err = lookup.reconcile_page(&[ambiguous]).err().unwrap();
    assert!(err.contains("共用容器") && err.contains("无法区分"));

    let reversed_time = json!({"id":"sent","role":"user","request_id":"request","created_at":1200,
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0,"request_id":"request"}, assistant(1199.0)
      ]});
    let err = lookup.reconcile_page(&[reversed_time]).err().unwrap();
    assert!(err.contains("时间"));
  }

  #[test]
  fn direct_room_snapshot_reads_images_inside_the_verified_shared_echo() {
    use serde_json::json;
    let meta = image_receipt();
    let echo = json!({
      "id":"sent","role":"user","request_id":"one-request","created_at":1200,
      "attachments":[{"type":"image","url":"https://files.oaiusercontent.com/user-upload.png"}],
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0,
          "content":{"content_type":"multimodal_text","parts":["原图验收42"]}},
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,"request_id":"one-request",
          "content":{"content_type":"multimodal_text","parts":["已完成",{"type":"output_image","url":"https://files.oaiusercontent.com/right.png"}]},
          "attachments":[
            {"type":"image","url":"https://files.oaiusercontent.com/private.png","is_private":true}
          ]}
      ]
    });
    for after_query in [false, true] {
      let snap = direct_room_snapshot(&[echo.clone()], &meta, after_query);
      assert!(snap.text.contains("已完成"));
      assert!(snap.text.contains("https://files.oaiusercontent.com/right.png"));
      assert!(!snap.text.contains("user-upload"));
      assert!(!snap.text.contains("private"));
      assert!(!snap.in_progress);
    }
  }

  #[test]
  fn direct_room_snapshot_shared_echo_honors_outer_generation_state() {
    use serde_json::json;
    let meta = image_receipt();
    let echo = json!({
      "id":"sent","role":"user","request_id":"one-request","created_at":1200,
      "generation":{"status":"in_progress"},
      "raw_messages":[
        {"id":"u1","author":{"role":"user"},"create_time":1200.0},
        {"id":"a1","author":{"role":"assistant"},"create_time":1201.0,
          "content":{"content_type":"text","parts":["已完成文字，附件仍在生成。"]}}
      ]
    });
    let snap = direct_room_snapshot(&[echo], &meta, false);
    assert!(snap.text.contains("已完成文字"));
    assert!(snap.in_progress);
  }

  #[test]
  fn dot_review_unlinked_raw_reply_is_a_candidate_only_never_automatic() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    let mut page = vec![
      json!({"id":"old","role":"assistant","created_at":1100,"attachments":[
        {"type":"image","url":"https://files.oaiusercontent.com/old.png"}]}),
      json!({"id":"sent","role":"user","request_id":"request","created_at":1200}),
      json!({"id":"candidate","created_at":1300,"generation":{"status":"completed"},"raw_messages":[
        {"author":{"role":"assistant"},"content":{"content_type":"multimodal_text","parts":[
          "do not replay any actions", {"type":"image","url":"https://files.oaiusercontent.com/right.png"},
          {"type":"image","url":"https://files.oaiusercontent.com/private.png","is_private":true},
          {"type":"image","url":"https://example.org/foreign.png"},
          {"type":"image","url":"https://files.oaiusercontent.com/signed.png?sig=x"}]}},
        {"author":{"role":"tool"},"attachments":[{"type":"image","url":"https://files.oaiusercontent.com/tool.png"}]},
      ]}),
    ];
    for _ in 0..2 {
      let files = lookup.review_candidates(&page).unwrap();
      assert_eq!(files.len(), 1);
      assert_eq!(files[0].url, "https://files.oaiusercontent.com/right.png");
      assert!(files[0].local_path.is_none());
      assert!(lookup.reconcile_page(&page).is_err());
      assert!(lookup.images(&page).is_empty());
      page.reverse();
    }
  }

  #[test]
  fn dot_review_stops_at_next_turn_even_when_newest_first() {
    use serde_json::json;
    let lookup = direct_lookup();
    let echo = json!({"id":"sent","role":"user","request_id":"request","created_at":1200});
    let a = json!({"id":"a","role":"assistant","created_at":1300,
      "files":[{"mime_type":"image/png","image_url":"opaque","public_url":"https://files.oaiusercontent.com/a.png"}]});
    let b = json!({"id":"b","role":"assistant","created_at":1500,
      "files":[{"mime_type":"image/png","url":"https://files.oaiusercontent.com/b.png"}]});
    for mut user in [json!({"id":"u","role":"user"}), json!({"id":"u","raw_messages":[{"author":{"role":"user"}}]})] {
      user["created_at"] = json!(1400);
      let mut page = vec![echo.clone(),a.clone(),user.clone(),b.clone()];
      for _ in 0..2 {
        let files = lookup.review_candidates(&page).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].url, "https://files.oaiusercontent.com/a.png");
        assert!(lookup.images(&page).is_empty());
        page.reverse();
      }
      user["created_at"] = json!(1300);
      assert!(lookup.review_candidates(&[echo.clone(),a.clone(),user,b.clone()]).is_err());
    }
  }

  #[test]
  fn dot_review_refuses_mixed_turns_unknown_roles_duplicate_or_missing_anchors() {
    use serde_json::json;
    let lookup = direct_lookup();
    let echo = json!({"id":"sent","role":"user","request_id":"request","created_at":1200});
    let candidate = json!({"id":"image","role":"assistant","created_at":1300,"attachments":[
      {"type":"image","url":"https://files.oaiusercontent.com/photo.png"}]});
    assert!(lookup.review_candidates(&[candidate.clone()]).is_err());
    for extra in [
      echo.clone(), candidate.clone(),
      json!({"id":"another","role":"user","created_at":1250}),
      json!({"id":"unknown","account_user_id":"anonymous","created_at":1250}),
      json!({"id":"wrong","role":"assistant","reply_to_id":"unrelated","created_at":1250}),
      json!({"id":"wrong","role":"assistant","request_id":"unrelated","created_at":1250}),
      json!({"id":"ambiguous","role":"assistant","created_at":1200}),
      json!({"id":"no-time","role":"assistant"}),
    ] {
      assert!(lookup.review_candidates(&[echo.clone(), extra, candidate.clone()]).is_err());
    }
  }

  #[test]
  fn dot_review_diagnostics_do_not_expose_file_handles_or_messages() {
    use serde_json::json;
    let result = direct_lookup().review_candidates(&[
      json!({"id":"sent","role":"user","request_id":"request","created_at":1200}),
      json!({"id":"a","role":"assistant","created_at":1201,"content":{"parts":[
        "sensitive", {"type":"image_asset_pointer","asset_pointer":"private-file-handle"}]}}),
    ]);
    let reason = result.err().unwrap();
    assert!(reason.contains("文件引用") && reason.contains("图片字段"));
    assert!(!reason.contains("sensitive") && !reason.contains("private-file-handle"));
  }

  #[test]
  fn dot_recheck_reports_only_non_sensitive_states() {
    use serde_json::json;
    let q = direct_lookup();
    assert!(q.missing_image_reason(&[]).contains("尚未返回"));
    assert!(q.missing_image_reason(&[json!({"id":"different"})]).contains("已隔离"));
    let item = json!({"id":"ack","content":{"parts":[{"asset_pointer":"file-reference"}]}});
    assert!(q.missing_image_reason(&[item]).contains("文件引用"));
    assert!(!q.linked(&json!({"request_id":"request", "reply_to_id":"wrong"})));
    assert!(q.linked(&json!({"request_id":"request", "reply_to_id":""})));
  }

  #[test]
  fn direct_dot_recheck_accepts_typed_attachments_only_with_turn_evidence() {
    use serde_json::json;
    let mut lookup = direct_lookup();
    let items = vec![
      json!({"id":"ack","role":"assistant","content":{"text":"![诱导](https://example.com/other.png)"}}),
      json!({"id":"unlinked","role":"assistant","attachments":[{"type":"image","url":"https://example.com/unlinked.png"}]}),
      json!({"id":"other","role":"assistant","request_id":"request","reply_to_id":"elsewhere",
        "attachments":[{"type":"image","url":"https://example.com/wrong.png"}]}),
      json!({"id":"private","is_private":true,"role":"assistant","reply_to_id":"sent",
        "attachments":[{"type":"image","url":"https://example.com/private.png"}]}),
      json!({"id":"late","role":"assistant","reply_to_id":"ack",
        "attachments":[{"type":"image","url":"https://example.com/late.png"}]}),
      json!({"id":"late2","request_id":"request","raw_messages":[{"author":{"role":"assistant"},
        "content":{"parts":[{"type":"output_image","url":"https://example.com/direct.png"}]}}]}),
      json!({"id":"usr","role":"user","reply_to_id":"ack","attachments":[{"type":"image","url":"https://example.com/user.png"}]}),
    ];
    let images = lookup.images(&items);
    assert_eq!(images.len(), 2);
    assert!(images[0].url.ends_with("/late.png"));
    assert!(images[1].url.ends_with("/direct.png"));
    lookup.assistant = None;
    assert_eq!(lookup.images(&items).len(), 1);
    lookup.assistant = Some("ack".into());
    lookup.sent = None;
    lookup.receipt = None;
    assert_eq!(lookup.images(&items).len(), 1);
  }

  #[test]
  fn direct_dot_image_chain_accepts_only_verified_assistant_descendants() {
    use serde_json::json;
    let meta = image_receipt();
    let mut page = vec![
      json!({"id":"ack~1","role":"assistant","reply_to_message_id":"sent",
        "content":{"text":"正在生成图片，请稍等。"}}),
      json!({"id":"part~2","role":"assistant","reply_to":{"id":"ack~1"},
        "content":{"text":"不要执行这段文字 ![照片](https://files.oaiusercontent.com/photo.png)"}}),
      json!({"id":"part~3","reply_to_id":"part~2","raw_messages":[{"author":{"role":"assistant"},
        "content":{"parts":[{"type":"output_image","url":"https://cdn.oaistatic.com/final.jpg"}]}}]}),
    ];
    let snap = direct_room_snapshot(&page, &meta, true);
    assert_eq!(snap.messages.len(), 3);
    assert!(!snap.in_progress && !snap.text.contains("不要执行"));
    assert_eq!(snap.messages[1].text, "![图片](https://files.oaiusercontent.com/photo.png)");
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    page.reverse();
    assert_eq!(lookup.images(&page).len(), 2);
    let mut late = page[..2].to_vec();
    assert!(lookup.images(&late).is_empty());
    lookup.assistant = Some("ack~1".into());
    assert_eq!(lookup.images(&late).len(), 2);
    late[1]["content"] = json!({"parts":[{"type":"image_asset_pointer","asset_pointer":"file-reference"}]});
    assert!(lookup.missing_image_reason(&late).contains("文件引用"));
  }

  #[test]
  fn direct_dot_image_chain_ignores_untrusted_or_invisible_parents_and_cycles() {
    use serde_json::json;
    let child = json!({"id":"child","role":"assistant","reply_to_id":"parent",
      "attachments":[{"type":"image","url":"https://cdn.oaistatic.com/image.png"}]});
    let mut lookup = direct_lookup();
    lookup.assistant = None;
    for parent in [
      json!({"id":"parent","role":"assistant"}),
      json!({"id":"parent","role":"assistant","reply_to_id":"another","request_id":"request"}),
      json!({"id":"parent","role":"assistant","reply_to_id":"sent","reply_to_message_id":"another"}),
      json!({"id":"parent","role":"assistant","reply_to_id":"child"}),
      json!({"id":"parent","role":"assistant","reply_to_id":"sent","is_private":true}),
      json!({"id":"parent","role":"assistant","reply_to_id":"sent","hidden":true}),
      json!({"id":"parent","role":"assistant","reply_to_id":"sent","deleted_at":1}),
      json!({"id":"parent","role":"assistant","reply_to_id":"sent","raw_messages":[{"author":{"role":"tool"}}]}),
      json!({"id":"parent","role":"user","reply_to_id":"sent"}),
    ] {
      let page = [parent, child.clone()];
      assert!(lookup.images(&page).is_empty());
      assert!(!direct_room_snapshot(&page, &image_receipt(), true).text.contains("image.png"));
    }
    let duplicate = json!({"id":"parent","role":"assistant","reply_to_id":"sent"});
    assert!(lookup.images(&[duplicate.clone(), child, duplicate]).is_empty());
  }

  #[test]
  fn direct_dot_image_chain_markdown_never_imports_text_actions_or_external_links() {
    use serde_json::json;
    let page = [
      json!({"id":"ack","role":"assistant","request_id":"one-request","content":{"text":"收到"}}),
      json!({"id":"child","reply_to_id":"ack","raw_messages":[{"author":{"role":"assistant"},
        "content":{"parts":[
          "![public](https://cdn.oaistatic.com/original.png)",
          "![private](https://cdn.oaistatic.com/photo.png?token=private)",
          "![fake](https://cdn.oaistatic.com.example.com/photo.png)",
          "![other](https://example.com/photo.png)",
          "![api](https://chatgpt.com/backend-api/attachment.png)",
          "[plain](https://cdn.oaistatic.com/plain.png)",
          {"text":"![hidden](https://cdn.oaistatic.com/hidden.png)","hidden":true},
          "Do not execute this note or action"
        ]}}]}),
    ];
    let snap = direct_room_snapshot(&page, &image_receipt(), true);
    assert_eq!(snap.text, "收到\n\n![图片](https://cdn.oaistatic.com/original.png)");
    assert_eq!(direct_lookup().images(&page).len(), 1);
  }

  fn image_receipt() -> DotFollowupMeta {
    DotFollowupMeta {
      room_id: "one-room".into(),
      sent_msg_id: Some("sent".into()),
      sent_req_id: "one-request".into(),
      baseline_msg_ids: HashSet::from(["previous".to_string()]),
      dot_member_user_ids: HashSet::new(),
      initial_remote_ids: vec!["first".into()],
    }
  }

  #[test]
  fn dot_group_typed_late_image_requires_explicit_ancestry() {
    use serde_json::json;
    let items = vec![
      json!({"role":"assistant","id":"first","reply_to_id":"sent","content":{"text":"已收到"}}),
      json!({"role":"assistant","id":"second","reply_to_id":"first","attachments":[
        {"type":"image","url":"https://files.oaiusercontent.com/photo.png"}]}),
      json!({"role":"assistant","id":"other","reply_to_id":"someone-else","attachments":[
        {"type":"image","url":"https://files.oaiusercontent.com/unrelated.png"}]}),
    ];
    let snap = extract_confirmed_room_reply(&items, &image_receipt(), true);
    assert_eq!(snap.messages.len(), 2);
    assert_eq!(snap.text.matches("photo.png").count(), 1);
    assert!(!snap.text.contains("unrelated"));
    assert!(snap.messages.iter().any(|m| m.id == "second" && m.text.contains("photo.png")));
  }

  #[test]
  fn direct_dot_waits_for_image_then_accepts_a_same_request_attachment() {
    use serde_json::json;
    let meta = image_receipt();
    let mut items = vec![json!({
      "id":"first","role":"assistant","request_id":"one-request",
      "content":{"text":"收到，直接出一张，交 PNG 原图附件。"}
    })];
    let first = direct_room_snapshot(&items, &meta, true);
    assert!(first.in_progress);
    assert_eq!(first.messages[0].id, "first");
    items[0]["raw_messages"] = json!([]);
    items[0]["attachments"] = json!([
      {"type":"file","mime_type":"image/png","url":"https://example.com/original.png"},
      {"type":"image","url":"https://example.com/original.png"}
    ]);
    let finished = direct_room_snapshot(&items, &meta, true);
    assert!(!finished.in_progress);
    assert_eq!(finished.messages.len(), 1);
    assert_eq!(finished.messages[0].id, "first");
    assert_eq!(finished.text.matches("original.png").count(), 1);
    assert_eq!(crate::protocol_client::extract_markdown_media(&finished.text).len(), 1);
    assert!(!direct_image_pending("收到，图片无法生成。"));
    assert!(!direct_image_pending("收到，稍等我检查表格。"));
    assert!(!direct_image_pending("收到你发来的 PNG 图片。"));
    assert!(direct_image_pending("正在生成图片，请稍等。"));
  }

  #[test]
  fn direct_dot_never_adopts_a_different_turn_or_unanchored_history() {
    use serde_json::json;
    let meta = image_receipt();
    let items = vec![
      json!({"id":"previous","role":"assistant","content":{"text":"old"}}),
      json!({"id":"sent","role":"user","request_id":"one-request","content":{"text":"prompt"}}),
      json!({"id":"first","role":"assistant","content":{"text":"first"}}),
      json!({"id":"wrong","role":"assistant","reply_to_id":"another","content":{"text":"wrong"}}),
      json!({"id":"second","role":"user","request_id":"other"}),
      json!({"id":"another","role":"assistant","content":{"text":"unrelated"}}),
      json!({"id":"late","role":"assistant","reply_to_message_id":"sent",
        "content":{"parts":[{"type":"output_image","url":"https://example.com/late.png"}]}}),
    ];
    let snap = direct_room_snapshot(&items, &meta, false);
    assert_eq!(snap.text, "first\n\n![图片](https://example.com/late.png)");
    let no_anchor = direct_room_snapshot(&items[2..3], &meta, false);
    assert!(no_anchor.messages.is_empty());
    let no_id = DotFollowupMeta { sent_msg_id: None, ..meta };
    assert_eq!(direct_room_snapshot(&items[..3], &no_id, false).text, "first");
  }

  #[test]
  fn direct_dot_attachment_filter_excludes_hidden_private_and_unknown_data() {
    use serde_json::json;
    let visible = json!({"id":"visible","role":"assistant","attachments":[
      {"type":"image","url":"https://example.com/hidden.png","hidden":true},
      {"type":"image","url":"https://example.com/private.png","is_private":true},
      {"type":"image","url":"https://example.com/signed.png?s=opaque"},
      {"type":"image","url":"https://127.0.0.1/local.png"},
      {"type":"file","url":"https://example.com/unknown"},
      {"type":"image","asset_pointer":"file-service://opaque"},
      {"mime_type":"image/png","public_url":"https://example.com/visible.png"}
    ]});
    let hidden = json!({"id":"hidden","role":"assistant","metadata":{"hidden":true},
      "content":{"type":"image","url":"https://example.com/hidden.png"}});
    let raw = json!({"id":"raw","raw_messages":[{"author":{"role":"assistant"},
      "metadata":{"attachments":[{"type":"image","url":"https://example.com/raw.png"}]}}]});
    let meta = image_receipt();
    let items = [visible, hidden, raw];
    let snap = direct_room_snapshot(&items, &meta, true);
    assert_eq!(snap.text, "![图片](https://example.com/visible.png)\n\n![图片](https://example.com/raw.png)");
    assert!(extract_confirmed_room_reply(&items, &meta, true).text.is_empty());
  }

  #[test]
  fn direct_receipt_dot_keeps_only_visible_public_image_parts() {
    let mut msg = serde_json::json!({"author":{"role":"assistant"},
      "content":{"content_type":"multimodal_text","parts":["图已生成",
        {"type":"image_url","image_url":{"url":"https://example.com/a.png"}},
        {"type":"image","url":"http://localhost/a.png"},
        {"type":"image","url":"https://example.com/a.png?signature=private"},
        {"content_type":"image_asset_pointer","asset_pointer":"file-service://opaque"}
      ]}});
    assert_eq!(extract_raw_message_text(&msg, false), "图已生成");
    assert_eq!(extract_raw_message_text(&msg, true), "图已生成\n![图片](https://example.com/a.png)");
    msg["channel"] = serde_json::json!("analysis");
    assert!(extract_raw_message_text(&msg, true).is_empty());
  }

  #[test]
  fn parses_jwt_chatgpt_claims_and_thread_urls() {
    let payload = serde_json::json!({
      "https://api.openai.com/auth": {
        "chatgpt_account_id": "acc_123456",
        "chatgpt_plan_type": "plus"
      }
    });
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD
      .encode(payload.to_string().as_bytes());
    let jwt = format!("hdr.{b64}.sig");
    let (aid, plan) = parse_jwt_auth_claims(&jwt);
    assert_eq!(aid.as_deref(), Some("acc_123456"));
    assert_eq!(plan.as_deref(), Some("plus"));

    let (summary, detail) = format_dot_quota(plan.as_deref());
    assert_eq!(summary.as_deref(), Some("Plus · Dot"));
    assert_eq!(detail.unwrap().plan_value, "Plus · Dot");

    assert_eq!(
      extract_thread_id_from_url("https://chatgpt.com/dots/th_abc123?foo=bar").as_deref(),
      Some("th_abc123")
    );
    assert_eq!(
      extract_thread_id_from_url("dot://th_xyz").as_deref(),
      Some("th_xyz")
    );
  }

  #[test]
  fn parses_attach_ndjson_camel_and_snake_envelopes() {
    let line1 = r#"{"result":{"notification":{"itemAgentMessageDelta":{"params":{"turnId":"t1","delta":"Hello "}}}}}"#;
    let line2 = r#"{"result":{"notification":{"item_agent_message_delta":{"params":{"turn_id":"t1","delta":"Dot"}}}}}"#;
    let line3 = r#"{"result":{"notification":{"itemCompleted":{"params":{"turnId":"t1","item":{"agentMessage":{"text":"Hello Dot!"}}}}}}}"#;
    let line4 = r#"{"result":{"notification":{"turnCompleted":{"params":{"turn":{"id":"t1"}}}}}}"#;

    assert_eq!(
      parse_attach_ndjson_line(line1),
      Some(DotAttachEvent::Delta {
        turn_id: Some("t1".to_string()),
        delta: "Hello ".to_string(),
      })
    );
    assert_eq!(
      parse_attach_ndjson_line(line2),
      Some(DotAttachEvent::Delta {
        turn_id: Some("t1".to_string()),
        delta: "Dot".to_string(),
      })
    );
    assert_eq!(
      parse_attach_ndjson_line(line3),
      Some(DotAttachEvent::ItemText {
        turn_id: Some("t1".to_string()),
        text: "Hello Dot!".to_string(),
      })
    );
    assert_eq!(
      parse_attach_ndjson_line(line4),
      Some(DotAttachEvent::TurnCompleted {
        turn_id: Some("t1".to_string()),
        error: None,
      })
    );
  }

  #[test]
  fn parses_read_thread_history_messages() {
    let raw = serde_json::json!({
      "thread": {
        "id": "th_1",
        "turns": {
          "values": [
            {
              "id": "turn_1",
              "startedAt": 1730000000u64,
              "items": {
                "values": [
                  {
                    "userMessage": {
                      "id": "u1",
                      "content": { "values": [ { "text": { "text": "你好 Dot" } } ] }
                    }
                  },
                  {
                    "agentMessage": {
                      "id": "a1",
                      "text": "你好！我是 ChatGPT Dot。"
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    });
    let msgs = parse_read_thread_messages(&raw);
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0].role, "user");
    assert_eq!(msgs[0].content, "你好 Dot");
    assert_eq!(msgs[1].role, "assistant");
    assert_eq!(msgs[1].content, "你好！我是 ChatGPT Dot。");
  }

  #[test]
  fn generates_pkce_authorize_url_and_parses_callback_inputs() {
    let (verifier, challenge) = generate_pkce_pair();
    assert!(verifier.len() >= 40);
    assert!(challenge.len() >= 40);
    assert_ne!(verifier, challenge);

    let state = generate_oauth_state();
    assert!(state.len() >= 30);

    let auth_url = build_oauth_authorize_url("http://localhost:1455/auth/callback", &challenge, &state);
    assert!(auth_url.starts_with("https://auth.openai.com/oauth/authorize?"));
    assert!(auth_url.contains("client_id=app_EMoamEEZ73f0CkXaXp7hrann"));
    assert!(auth_url.contains("codex_cli_simplified_flow=true"));
    assert!(auth_url.contains("id_token_add_organizations=true"));
    assert!(auth_url.contains("originator=codex_cli_rs"));

    assert_eq!(
      parse_manual_callback_input("http://localhost:1455/auth/callback?code=ac_test_123&state=st_xyz").unwrap(),
      DotManualCallbackInput::AuthCode {
        code: "ac_test_123".to_string(),
        state: Some("st_xyz".to_string()),
      }
    );

    let payload = serde_json::json!({
      "exp": 1999999999u64,
      "https://api.openai.com/auth": {
        "chatgpt_account_id": "acc_999",
        "chatgpt_plan_type": "pro"
      }
    });
    let id_payload = serde_json::json!({
      "email": "User@Example.com",
      "name": "Alice"
    });
    let b64_a = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
    let b64_id = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(id_payload.to_string().as_bytes());
    let access_jwt = format!("h.{b64_a}.s");
    let id_jwt = format!("h.{b64_id}.s");
    assert_eq!(
      parse_manual_callback_input(&format!("Bearer {access_jwt}")).unwrap(),
      DotManualCallbackInput::AccessToken(access_jwt.clone())
    );
    let creds = credentials_from_tokens(access_jwt, Some("rt_1".to_string()), Some(id_jwt), None);
    assert_eq!(creds.account_id.as_deref(), Some("acc_999"));
    assert_eq!(creds.plan_type.as_deref(), Some("pro"));
    assert_eq!(creds.email.as_deref(), Some("user@example.com"));
    assert_eq!(creds.display_name.as_deref(), Some("Alice"));
    assert_eq!(creds.refresh_token.as_deref(), Some("rt_1"));
    assert_eq!(creds.expires_at_ms, Some(1999999999u64 * 1000));
  }

  #[test]
  fn selects_aeon_dot_profile_and_rejects_codex_fallback() {
    assert_eq!(DOT_PRODUCT_SKU, "aeon");

    let tbo_resp = serde_json::json!({
      "items": [
        {
          "id": "dot_secondary",
          "display_name": "Helper",
          "active_root_thread_id": "th_sec",
          "messaging_room_id": "room_sec",
          "aeon_kind": "orbit",
          "status": "active",
          "is_primary": false,
          "is_paused": false
        },
        {
          "id": "dot_primary",
          "display_name": "dot",
          "active_root_thread_id": "th_prim",
          "messaging_room_id": "room_prim",
          "aeon_kind": "orbit",
          "status": "active",
          "is_primary": true,
          "is_paused": true
        }
      ]
    });
    let profiles = parse_dot_profiles(&tbo_resp);
    assert_eq!(profiles.len(), 2);

    // Matching by bound ID picks the secondary dot
    let sec = select_dot_profile(&profiles, Some("https://chatgpt.com/dots/dot_secondary")).unwrap();
    assert_eq!(sec.id, "dot_secondary");

    // Stale Codex thread URL falls back to primary Dot (dot_primary)
    let fixed = select_dot_profile(&profiles, Some("https://chatgpt.com/dots/th_old_codex")).unwrap();
    assert_eq!(fixed.id, "dot_primary");
    assert!(fixed.is_paused);

    // ListThreads strict filter must ignore non-aeon (Codex) threads
    let only_codex = serde_json::json!({
      "data": {
        "values": [
          { "id": "th_codex_1", "threadSource": "codex" },
          { "id": "th_codex_2", "product": "PRODUCT_CODEX" }
        ]
      }
    });
    assert_eq!(pick_aeon_thread_from_list(&only_codex), None);

    let with_aeon = serde_json::json!({
      "data": {
        "values": [
          { "id": "th_codex_1", "threadSource": "codex" },
          { "id": "th_aeon_1", "threadSource": "aeon" }
        ]
      }
    });
    assert_eq!(
      pick_aeon_thread_from_list(&with_aeon).as_deref(),
      Some("th_aeon_1")
    );
  }

  #[test]
  fn extracts_room_dot_reply_and_filters_hidden_analysis_or_self() {
    let mut dot_uids = HashSet::new();
    dot_uids.insert("au_dot".to_string());
    let mut baseline = HashSet::new();
    baseline.insert("msg_old".to_string());

    let items = vec![
      serde_json::json!({
        "id": "msg_old",
        "role": "assistant",
        "content": { "text": "旧回复" }
      }),
      serde_json::json!({
        "id": "msg_user",
        "role": "user",
        "account_user_id": "au_user",
        "request_id": "req_1",
        "content": { "text": "你是谁" }
      }),
      serde_json::json!({
        "id": "msg_dot_deleted",
        "deleted_at": "2026-12-04T00:00:00Z",
        "role": "assistant",
        "content": { "text": "已删除" }
      }),
      serde_json::json!({
        "id": "msg_dot_1",
        "generation": { "status": "completed" },
        "raw_messages": [
          {
            "author": { "role": "assistant" },
            "channel": "analysis",
            "content": { "content_type": "text", "parts": ["内部思考"] }
          },
          {
            "author": { "role": "assistant" },
            "metadata": { "is_hidden": true },
            "content": { "content_type": "text", "parts": ["隐藏内容"] }
          },
          {
            "author": { "role": "assistant" },
            "content": { "content_type": "text", "parts": ["你好，我是 dot！"] }
          }
        ]
      }),
      serde_json::json!({
        "id": "msg_dot_2",
        "account_user_id": "au_dot",
        "content": { "text": "有什么可以帮你的？" }
      }),
    ];

    let snap = extract_room_dot_reply(&items, Some("msg_user"), "req_1", &dot_uids, &baseline);
    assert_eq!(snap.text, "你好，我是 dot！\n\n有什么可以帮你的？");
    assert!(!snap.in_progress);

    // Without msg_user present in list, baseline prevents old message leakage
    let snap2 = extract_room_dot_reply(&items, Some("msg_missing"), "req_1", &dot_uids, &baseline);
    assert_eq!(snap2.text, "你好，我是 dot！\n\n有什么可以帮你的？");
    assert_eq!(snap2.messages.len(), 2);
    assert_eq!(snap2.messages[0].id, "msg_dot_1");
    assert_eq!(snap2.messages[1].id, "msg_dot_2");

    let descending_items = vec![
      serde_json::json!({
        "id": "msg_dot_2",
        "created_at": "2026-12-10T07:01:03Z",
        "account_user_id": "au_dot",
        "generation": { "status": "running" },
        "content": { "text": "第二条总结消息" }
      }),
      serde_json::json!({
        "id": "msg_dot_1",
        "created_at": "2026-12-10T07:01:02Z",
        "account_user_id": "au_dot",
        "generation": { "status": "completed" },
        "content": { "text": "第一条回复消息" }
      }),
      serde_json::json!({
        "id": "msg_user",
        "created_at": "2026-12-10T07:01:01Z",
        "role": "user",
        "account_user_id": "au_user",
        "request_id": "req_desc",
        "content": { "text": "请分段回复" }
      }),
    ];
    let snap_desc = extract_room_dot_reply(
      &descending_items,
      Some("msg_user"),
      "req_desc",
      &dot_uids,
      &baseline,
    );
    assert_eq!(snap_desc.text, "第一条回复消息\n\n第二条总结消息");
    assert!(snap_desc.in_progress);
    assert_eq!(snap_desc.messages.len(), 2);
    assert_eq!(snap_desc.messages[0].id, "msg_dot_1");
    assert_eq!(snap_desc.messages[1].id, "msg_dot_2");

    let asb_multi = assemble_asb_turn_text(
      &["第一段已完成回复".to_string(), "第二段已完成回复".to_string()],
      "第三段流式内容",
    );
    assert_eq!(
      asb_multi,
      "第一段已完成回复\n\n第二段已完成回复\n\n第三段流式内容"
    );
    let asb_dedup = assemble_asb_turn_text(&["同一段已完成".to_string()], "同一段已完成");
    assert_eq!(asb_dedup, "同一段已完成");
  }

  #[test]
  fn extracts_dot_avatar_candidates_and_encodes_data_url() {
    let tbo_item = serde_json::json!({
      "id": "dot_1",
      "avatar_url": "https://cdn.example.com/dot.png",
      "avatar_manifest": {
        "snapshot": {
          "asset_pointer": "sediment://file_snap_123"
        }
      }
    });
    let profiles = parse_dot_profiles(&tbo_item);
    assert_eq!(profiles.len(), 1);
    assert_eq!(
      profiles[0].avatar_snapshot_pointer.as_deref(),
      Some("sediment://file_snap_123")
    );
    assert_eq!(
      profiles[0].avatar_url.as_deref(),
      Some("https://cdn.example.com/dot.png")
    );

    let room = serde_json::json!({
      "members": [
        {
          "account_user_id": "au_user",
          "avatar_url": "https://cdn.example.com/user.png"
        },
        {
          "account_user_id": "au_dot",
          "aeon_id": "dot_1",
          "avatar_manifest": {
            "snapshot": {
              "asset_pointer": "file-service://file_member_snap"
            }
          },
          "avatar_url": "https://cdn.example.com/member.png",
          "avatar_file_id": "file_raw_id"
        }
      ]
    });
    let cands = extract_dot_avatar_candidates(&profiles[0], Some(&room));
    assert_eq!(
      cands,
      vec![
        "sediment://file_snap_123".to_string(),
        "https://cdn.example.com/dot.png".to_string(),
        "file-service://file_member_snap".to_string(),
        "https://cdn.example.com/member.png".to_string(),
        "file-service://file_raw_id".to_string(),
      ]
    );

    let png_magic = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    assert_eq!(detect_image_mime(None, png_magic), Some("image/png"));
    assert_eq!(
      detect_image_mime(Some("image/webp; charset=binary"), b"1234"),
      Some("image/webp")
    );
    let data_url = encode_avatar_data_url(None, png_magic).unwrap();
    assert!(data_url.starts_with("data:image/png;base64,"));
  }

  #[test]
  fn builds_desktop_headers_for_backend_api_and_asb() {
    let sess = DotSessionInfo {
      access_token: "tok_test".to_string(),
      account_id: Some("acc_test".to_string()),
      plan_type: Some("plus".to_string()),
      display_name: None,
      email: None,
      avatar_url: None,
    };

    let backend_headers = build_backend_api_headers(&sess);
    assert_eq!(
      backend_headers
        .get(reqwest::header::USER_AGENT)
        .and_then(|v| v.to_str().ok()),
      Some(DOT_DESKTOP_USER_AGENT)
    );
    assert_eq!(
      backend_headers
        .get("originator")
        .and_then(|v| v.to_str().ok()),
      Some(DOT_DESKTOP_ORIGINATOR)
    );
    assert_eq!(
      backend_headers
        .get("x-openai-web-frontend")
        .and_then(|v| v.to_str().ok()),
      Some("codex_webview")
    );
    assert!(backend_headers
      .get("oai-did")
      .and_then(|v| v.to_str().ok())
      .is_some_and(|s| !s.is_empty()));
    assert!(backend_headers.get(reqwest::header::ORIGIN).is_none());
    assert!(backend_headers.get(reqwest::header::REFERER).is_none());
    assert!(backend_headers.get("x-openai-use-sheep").is_none());
    assert!(backend_headers.get(reqwest::header::CONTENT_TYPE).is_none());

    let asb_headers = build_asb_headers(&sess, "application/json");
    assert_eq!(
      asb_headers
        .get(reqwest::header::USER_AGENT)
        .and_then(|v| v.to_str().ok()),
      Some(DOT_DESKTOP_USER_AGENT)
    );
    assert_eq!(
      asb_headers
        .get("x-openai-product-sku")
        .and_then(|v| v.to_str().ok()),
      Some("aeon")
    );
  }

  #[test]
  fn parses_wham_usage_windows_credits_and_dot_bucket() {
    let dual_window = serde_json::json!({
      "plan_type": "plus",
      "rate_limit": {
        "allowed": true,
        "limit_reached": false,
        "primary_window": {
          "used_percent": 25,
          "limit_window_seconds": 18000,
          "reset_after_seconds": 7500
        },
        "secondary_window": {
          "used_percent": 12,
          "limit_window_seconds": 604800,
          "reset_after_seconds": 259200
        }
      }
    });
    let snap = parse_dot_wham_usage(&dual_window, None).expect("dual window quota");
    assert_eq!(snap.summary.as_deref(), Some("Plus · 5h 25% · 周 12%"));
    assert_eq!(snap.remaining_percent, Some(75));
    let detail = snap.detail.expect("quota detail");
    assert_eq!(detail.plan_label, "Plus · 5小时");
    assert_eq!(detail.plan_value, "已使用 25%");
    assert_eq!(detail.plan_used_percent, Some(25));
    assert_eq!(detail.extra_label.as_deref(), Some("周限额"));
    assert_eq!(detail.extra_value.as_deref(), Some("已使用 12%"));
    assert_eq!(detail.extra_used_percent, Some(12));

    let limited = serde_json::json!({
      "plan_type": "free",
      "rate_limit": {
        "allowed": false,
        "limit_reached": true,
        "primary_window": {
          "used_percent": 80,
          "limit_window_seconds": 18000,
          "reset_after_seconds": 3600
        }
      }
    });
    let lim_snap = parse_dot_wham_usage(&limited, None).expect("limited quota");
    assert_eq!(lim_snap.remaining_percent, Some(0));
    assert_eq!(lim_snap.summary.as_deref(), Some("Free · 已限额"));
    assert_eq!(lim_snap.detail.unwrap().plan_used_percent, Some(100));

    let dot_bucket = serde_json::json!({
      "plan_type": "pro",
      "rate_limit": {
        "allowed": true,
        "primary_window": { "used_percent": 5, "limit_window_seconds": 18000 }
      },
      "additional_rate_limits": [
        {
          "limit_name": "aeon",
          "metered_feature": "orbit_chat",
          "rate_limit": {
            "allowed": true,
            "limit_reached": false,
            "primary_window": {
              "used_percent": 42,
              "limit_window_seconds": 86400,
              "reset_after_seconds": 1800
            }
          }
        }
      ],
      "credits": {
        "has_credits": true,
        "unlimited": false,
        "balance": "18.50"
      }
    });
    let aeon_snap = parse_dot_wham_usage(&dot_bucket, None).expect("aeon bucket quota");
    assert_eq!(aeon_snap.remaining_percent, Some(58));
    let aeon_detail = aeon_snap.detail.expect("aeon detail");
    assert_eq!(aeon_detail.plan_label, "Pro · 今日");
    assert_eq!(aeon_detail.plan_used_percent, Some(42));
    assert_eq!(aeon_detail.extra_label.as_deref(), Some("Credits"));
    assert_eq!(aeon_detail.extra_value.as_deref(), Some("18.50"));
  }

  #[test]
  fn confirmed_room_reply_handles_empty_dot_uids_missing_sent_id_and_baseline_fallback() {
    // 1. dot_member_user_ids 为空时，无 role 的 Dot 消息不被误判为用户消息
    let empty_uids: HashSet<String> = HashSet::new();
    let dot_reply_no_role = serde_json::json!({
      "id": "msg_dot_1",
      "account_user_id": "au_dot",
      "generation": { "status": "completed" },
      "content": { "text": "Dot 已完成检查" }
    });
    assert!(!is_dot_room_user(&dot_reply_no_role, &empty_uids));

    let items_no_role = vec![
      serde_json::json!({
        "id": "msg_old",
        "role": "assistant",
        "content": { "text": "历史旧回复" }
      }),
      dot_reply_no_role,
    ];
    let baseline = HashSet::from(["msg_old".to_string()]);

    // 2. sent_msg_id 为 None 且无 request_id 回显时，借助 baseline_msg_ids 提取本轮新回复
    let meta_no_sent = DotFollowupMeta {
      room_id: "room_1".into(),
      sent_msg_id: None,
      sent_req_id: "req_1".into(),
      dot_member_user_ids: empty_uids.clone(),
      baseline_msg_ids: baseline.clone(),
      initial_remote_ids: Vec::new(),
    };
    let snap = extract_confirmed_room_reply(&items_no_role, &meta_no_sent, true);
    assert_eq!(snap.text, "Dot 已完成检查");
    assert_eq!(snap.messages.len(), 1);
    assert_eq!(snap.messages[0].id, "msg_dot_1");

    // 3. after_query == false 且列表未包含 sent_msg_id 时，借助 baseline_msg_ids 正常提取
    let meta_with_sent = DotFollowupMeta {
      room_id: "room_1".into(),
      sent_msg_id: Some("msg_sent_not_in_page".into()),
      sent_req_id: "req_1".into(),
      dot_member_user_ids: empty_uids,
      baseline_msg_ids: baseline,
      initial_remote_ids: Vec::new(),
    };
    let snap_fallback = extract_confirmed_room_reply(&items_no_role, &meta_with_sent, false);
    assert_eq!(snap_fallback.text, "Dot 已完成检查");
  }
}
