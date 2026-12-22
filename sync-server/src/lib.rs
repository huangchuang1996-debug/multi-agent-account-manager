mod project_sync;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path as StdPath, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc;
use tower_http::cors::{Any, CorsLayer};
use uuid::Uuid;

const PASSWORD_PBKDF2_ITERS: u32 = 200_000;
const MAX_EVENTS_BATCH: usize = 200;
// R2-11 quotas (per team scope).
const MAX_EVENTS_PER_TEAM: i64 = 200_000;
const MAX_EVENT_BYTES_PER_TEAM: i64 = 512 * 1024 * 1024;
const MAX_EVENTS_BATCH_BYTES: usize = 8 * 1024 * 1024;
const MAX_BLOBS_PER_TEAM: i64 = 20_000;
const MAX_BLOB_BYTES_PER_TEAM: i64 = 2 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RegisterMode {
  FirstOnly,
  True,
  False,
}

impl RegisterMode {
  pub fn parse(raw: &str) -> Self {
    match raw.trim().to_ascii_lowercase().as_str() {
      "true" | "1" | "yes" | "open" => Self::True,
      "false" | "0" | "no" | "closed" => Self::False,
      _ => Self::FirstOnly,
    }
  }
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
  pub data_dir: PathBuf,
  pub allow_register: RegisterMode,
  pub invite_code: Option<String>,
  pub max_snapshot_bytes: usize,
  pub max_blob_bytes: usize,
  /// R3-07: trust X-Forwarded-For from any peer (only safe when the
  /// server port is reachable exclusively through your reverse proxy,
  /// which must overwrite — not append — the header).
  pub trust_proxy: bool,
  /// R3-07: trust X-Forwarded-For only from these peer IPs/CIDRs
  /// (e.g. "127.0.0.1,172.16.0.0/12"). Takes precedence over
  /// `trust_proxy` when non-empty.
  pub trusted_proxies: Vec<String>,
}

impl ServerConfig {
  pub fn from_env() -> Self {
    let data_dir = std::env::var("DATA_DIR")
      .ok()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty())
      .map(PathBuf::from)
      .unwrap_or_else(|| PathBuf::from("./data"));
    let allow_register = std::env::var("ALLOW_REGISTER")
      .ok()
      .as_deref()
      .map(RegisterMode::parse)
      .unwrap_or(RegisterMode::FirstOnly);
    let invite_code = std::env::var("INVITE_CODE")
      .ok()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty());
    let max_snapshot_bytes = std::env::var("MAX_SNAPSHOT_BYTES")
      .ok()
      .and_then(|s| s.trim().parse::<usize>().ok())
      .filter(|&n| n >= 64 * 1024)
      .unwrap_or(16 * 1024 * 1024);
    let max_blob_bytes = std::env::var("MAX_BLOB_BYTES")
      .ok()
      .and_then(|s| s.trim().parse::<usize>().ok())
      .filter(|&n| n >= 64 * 1024)
      .unwrap_or(20 * 1024 * 1024);
    let trust_proxy = std::env::var("TRUST_PROXY")
      .map(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"))
      .unwrap_or(false);
    let trusted_proxies = std::env::var("TRUSTED_PROXIES")
      .map(|s| {
        s.split(',')
          .map(|p| p.trim().to_string())
          .filter(|p| !p.is_empty())
          .collect()
      })
      .unwrap_or_default();
    Self {
      data_dir,
      allow_register,
      invite_code,
      max_snapshot_bytes,
      max_blob_bytes,
      trust_proxy,
      trusted_proxies,
    }
  }
}

#[derive(Clone)]
enum WsOutbound {
  Text(String),
  Close,
}

#[derive(Clone)]
struct WsClientHandle {
  conn_id: u64,
  user_id: String,
  device_id: String,
  tx: mpsc::UnboundedSender<WsOutbound>,
}

pub struct AppState {
  db: Mutex<Connection>,
  blobs_dir: PathBuf,
  config: ServerConfig,
  ws_clients: Mutex<HashMap<String, Vec<WsClientHandle>>>,
  next_conn_id: AtomicU64,
  /// Failed auth attempts per key ("login:<user>" / "register:<user>"),
  /// timestamps in ms, for rate limiting. In-memory only.
  auth_failures: Mutex<HashMap<String, Vec<i64>>>,
}

impl AppState {
  pub fn new(config: ServerConfig) -> Result<Arc<Self>, String> {
    std::fs::create_dir_all(&config.data_dir)
      .map_err(|e| format!("failed to create data dir: {e}"))?;
    let blobs_dir = config.data_dir.join("blobs");
    std::fs::create_dir_all(&blobs_dir)
      .map_err(|e| format!("failed to create blobs dir: {e}"))?;
    let db_path = config.data_dir.join("sync.db");
    let conn =
      Connection::open(&db_path).map_err(|e| format!("failed to open sqlite db: {e}"))?;
    conn
      .busy_timeout(Duration::from_millis(5000))
      .map_err(|e| format!("failed to set busy_timeout: {e}"))?;
    conn
      .execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          created_at_ms INTEGER NOT NULL,
          role TEXT,
          team_id TEXT,
          disabled INTEGER NOT NULL DEFAULT 0,
          positions TEXT NOT NULL DEFAULT '[]'
        );

        CREATE TABLE IF NOT EXISTS devices (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          platform TEXT NOT NULL,
          token_hash TEXT UNIQUE NOT NULL,
          created_at_ms INTEGER NOT NULL,
          last_seen_ms INTEGER NOT NULL,
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);

        CREATE TABLE IF NOT EXISTS project_shelves (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          profile TEXT NOT NULL,
          revision INTEGER NOT NULL,
          ciphertext TEXT NOT NULL,
          PRIMARY KEY (user_id, profile)
        );

        CREATE TABLE IF NOT EXISTS snapshots (
          user_id TEXT PRIMARY KEY,
          revision INTEGER NOT NULL,
          payload TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          ciphertext TEXT NOT NULL,
          created_at_ms INTEGER NOT NULL,
          UNIQUE(user_id, event_id),
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_events_user_seq ON events(user_id, seq);

        CREATE TABLE IF NOT EXISTS blobs (
          user_id TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          created_at_ms INTEGER NOT NULL,
          PRIMARY KEY(user_id, sha256),
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        "#,
      )
      .map_err(|e| format!("failed to initialize sqlite schema: {e}"))?;

    // Team columns on pre-existing databases (additive, tolerant).
    // team_id is the founding admin's user id: snapshots/events/blobs
    // keep their FK to users(id) and legacy single-user data (stored
    // under the founder's id) becomes the team's shared data as-is.
    for (column, ddl) in [
      ("role", "ALTER TABLE users ADD COLUMN role TEXT"),
      ("team_id", "ALTER TABLE users ADD COLUMN team_id TEXT"),
      ("disabled", "ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0"),
      ("positions", "ALTER TABLE users ADD COLUMN positions TEXT NOT NULL DEFAULT '[]'"),
    ] {
      ensure_column(&conn, "users", column, ddl)
        .map_err(|e| format!("failed to migrate users.{column}: {e}"))?;
    }

    Ok(Arc::new(Self {
      db: Mutex::new(conn),
      blobs_dir,
      config,
      ws_clients: Mutex::new(HashMap::new()),
      next_conn_id: AtomicU64::new(1),
      auth_failures: Mutex::new(HashMap::new()),
    }))
  }

  /// Broadcast to every connection in a data scope (team_id, falling
  /// back to the founder/single user_id for legacy accounts).
  fn broadcast_user(&self, user_id: &str, exclude_device_id: Option<&str>, text: &str) {
    let targets: Vec<mpsc::UnboundedSender<WsOutbound>> = {
      let guard = match self.ws_clients.lock() {
        Ok(g) => g,
        Err(_) => return,
      };
      guard
        .get(user_id)
        .map(|list| {
          list
            .iter()
            .filter(|c| exclude_device_id != Some(c.device_id.as_str()))
            .map(|c| c.tx.clone())
            .collect()
        })
        .unwrap_or_default()
    };
    for tx in targets {
      let _ = tx.send(WsOutbound::Text(text.to_string()));
    }
  }

  fn disconnect_device(&self, user_id: &str, device_id: &str) {
    let targets: Vec<mpsc::UnboundedSender<WsOutbound>> = {
      let guard = match self.ws_clients.lock() {
        Ok(g) => g,
        Err(_) => return,
      };
      guard
        .values()
        .flat_map(|list| list.iter())
        .filter(|c| c.user_id == user_id && c.device_id == device_id)
        .map(|c| c.tx.clone())
        .collect()
    };
    for tx in targets {
      let _ = tx.send(WsOutbound::Close);
    }
  }
}

pub fn build_router(state: Arc<AppState>) -> Router {
  let max_body = state.config.max_blob_bytes.max(state.config.max_snapshot_bytes) + 1024 * 1024;
  let cors = CorsLayer::new()
    .allow_origin(Any)
    .allow_methods(Any)
    .allow_headers(Any);

  Router::new()
    .route("/health", get(health_handler))
    .route("/v1/auth/register", post(register_handler))
    .route("/v1/auth/login", post(login_handler))
    .route("/v1/auth/devices", get(list_devices_handler))
    .route("/v1/auth/devices/:device_id", delete(revoke_device_handler))
    .route("/v1/auth/logout", post(logout_handler))
    .route("/v1/projects/:profile", get(project_sync::read).put(project_sync::write))
    .route("/v1/snapshot", get(get_snapshot_handler).put(put_snapshot_handler))
    .route("/v1/events", get(get_events_handler).post(post_events_handler))
    .route("/v1/ws", get(ws_handler))
    .route(
      "/v1/team/members",
      post(create_team_member_handler).get(list_team_members_handler),
    )
    .route("/v1/team/cleanup", post(team_cleanup_handler))
    .route("/v1/team/members/:id/disable", post(disable_team_member_handler))
    .route(
      "/v1/team/members/:id/reset-password",
      post(reset_team_member_password_handler),
    )
    .route(
      "/v1/blobs/:sha256",
      get(get_blob_handler).put(put_blob_handler).head(head_blob_handler),
    )
    .layer(DefaultBodyLimit::max(max_body))
    .layer(cors)
    .with_state(state)
}

fn ensure_column(
  conn: &Connection,
  table: &str,
  column: &str,
  ddl: &str,
) -> rusqlite::Result<()> {
  let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
  let names: Vec<String> = stmt
    .query_map([], |r| r.get::<_, String>(1))?
    .flatten()
    .collect();
  if names.iter().any(|n| n == column) {
    return Ok(());
  }
  conn.execute_batch(ddl)
}

/// Normalize a stored role; legacy rows (NULL/empty) are the founding
/// single user, i.e. admin of their own team.
fn normalize_role(raw: Option<&str>) -> String {
  match raw.map(str::trim).unwrap_or("") {
    "member" => "member".to_string(),
    "readonly" => "readonly".to_string(),
    _ => "admin".to_string(),
  }
}

fn parse_positions(raw: &str) -> Vec<String> {
  serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

/// Position ids are client-defined （岗位表）; the server only sanitizes
/// shape so new positions need no server change.
fn sanitize_positions(raw: &[String]) -> Vec<String> {
  let mut out: Vec<String> = Vec::new();
  for item in raw {
    let clean = item.trim().to_ascii_lowercase();
    if !clean.is_empty()
      && clean.len() <= 32
      && clean
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
      && !out.contains(&clean)
    {
      out.push(clean);
    }
    if out.len() >= 20 {
      break;
    }
  }
  out
}

fn now_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn json_error(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
  (
    status,
    Json(json!({
      "error": code,
      "message": message.into(),
    })),
  )
    .into_response()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
  if a.len() != b.len() {
    return false;
  }
  let mut diff = 0u8;
  for (x, y) in a.iter().zip(b.iter()) {
    diff |= x ^ y;
  }
  diff == 0
}

fn sha256_hex(bytes: &[u8]) -> String {
  let digest = Sha256::digest(bytes);
  let mut hex = String::with_capacity(64);
  for b in digest {
    use std::fmt::Write as _;
    let _ = write!(&mut hex, "{b:02x}");
  }
  hex
}

fn hash_password(password: &str) -> String {
  let mut salt = [0u8; 16];
  OsRng.fill_bytes(&mut salt);
  let mut out = [0u8; 32];
  let _ = pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, PASSWORD_PBKDF2_ITERS, &mut out);
  format!("v1${}${}", URL_SAFE_NO_PAD.encode(salt), URL_SAFE_NO_PAD.encode(out))
}

fn verify_password(password: &str, encoded: &str) -> bool {
  let parts: Vec<&str> = encoded.split('$').collect();
  if parts.len() != 3 || parts[0] != "v1" {
    return false;
  }
  let Ok(salt) = URL_SAFE_NO_PAD.decode(parts[1]) else {
    return false;
  };
  let Ok(expected) = URL_SAFE_NO_PAD.decode(parts[2]) else {
    return false;
  };
  if expected.len() != 32 {
    return false;
  }
  let mut actual = [0u8; 32];
  let _ = pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, PASSWORD_PBKDF2_ITERS, &mut actual);
  constant_time_eq(&actual, &expected)
}

fn generate_access_token() -> String {
  let mut raw = [0u8; 32];
  OsRng.fill_bytes(&mut raw);
  URL_SAFE_NO_PAD.encode(raw)
}

fn normalize_username(raw: &str) -> Result<String, Response> {
  let clean = raw.trim().to_ascii_lowercase();
  if clean.len() < 3 || clean.len() > 64 {
    return Err(json_error(
      StatusCode::BAD_REQUEST,
      "invalid_username",
      "用户名需为 3~64 个字符",
    ));
  }
  if !clean
    .bytes()
    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@'))
  {
    return Err(json_error(
      StatusCode::BAD_REQUEST,
      "invalid_username",
      "用户名仅支持字母、数字及 . _ - @",
    ));
  }
  Ok(clean)
}

fn validate_password(raw: &str) -> Result<&str, Response> {
  if raw.chars().count() < 10 || raw.len() > 256 {
    return Err(json_error(
      StatusCode::BAD_REQUEST,
      "invalid_password",
      "密码长度需在 10~256 个字符之间",
    ));
  }
  Ok(raw)
}

const LOGIN_FAILURE_LIMIT: usize = 10;
const LOGIN_FAILURE_WINDOW_MS: i64 = 15 * 60 * 1000;
const REGISTER_FAILURE_LIMIT: usize = 5;
const REGISTER_FAILURE_WINDOW_MS: i64 = 60 * 60 * 1000;

fn auth_rate_limited(state: &AppState, key: &str, limit: usize, window_ms: i64) -> bool {
  let now = now_ms() as i64;
  let mut guard = match state.auth_failures.lock() {
    Ok(g) => g,
    Err(_) => return false,
  };
  // Bound memory: drop stale keys when the table grows large.
  if guard.len() > 10_000 {
    guard.retain(|_, stamps| stamps.iter().any(|t| now - *t < window_ms));
  }
  match guard.get_mut(key) {
    Some(stamps) => {
      stamps.retain(|t| now - *t < window_ms);
      stamps.len() >= limit
    }
    None => false,
  }
}

fn record_auth_failure(state: &AppState, key: &str) {
  if let Ok(mut guard) = state.auth_failures.lock() {
    // Bound memory: prune stale keys; refuse new keys past the cap
    // (existing keys still record, so active attackers stay limited).
    if guard.len() > 10_000 {
      let now = now_ms() as i64;
      guard.retain(|_, stamps| stamps.iter().any(|t| now - *t < 3_600_000));
      if guard.len() > 20_000 && !guard.contains_key(key) {
        return;
      }
    }
    let stamps = guard.entry(key.to_string()).or_default();
    stamps.push(now_ms() as i64);
    if stamps.len() > 200 {
      let excess = stamps.len() - 200;
      stamps.drain(..excess);
    }
  }
}

fn peer_ip(peer: &Option<ConnectInfo<std::net::SocketAddr>>) -> String {
  peer
    .as_ref()
    .map(|ConnectInfo(addr)| addr.ip().to_string())
    .unwrap_or_else(|| "unknown".to_string())
}

/// True when `ip` equals `entry` or falls inside the CIDR `entry`
/// ("172.16.0.0/12", "::1/128"). Unparseable entries never match.
fn ip_matches_trusted(ip: std::net::IpAddr, entry: &str) -> bool {
  let entry = entry.trim();
  if let Some((base, prefix)) = entry.split_once('/') {
    let (Ok(base_ip), Ok(prefix_len)) =
      (base.trim().parse::<std::net::IpAddr>(), prefix.trim().parse::<u32>())
    else {
      return false;
    };
    let (ip_bits, base_bits, max_bits): (u128, u128, u32) = match (ip, base_ip) {
      (std::net::IpAddr::V4(a), std::net::IpAddr::V4(b)) => {
        (u32::from(a) as u128, u32::from(b) as u128, 32)
      }
      (std::net::IpAddr::V6(a), std::net::IpAddr::V6(b)) => {
        (u128::from(a), u128::from(b), 128)
      }
      _ => return false,
    };
    if prefix_len > max_bits {
      return false;
    }
    if prefix_len == 0 {
      return true;
    }
    let shift = max_bits - prefix_len;
    (ip_bits >> shift) == (base_bits >> shift)
  } else {
    entry.parse::<std::net::IpAddr>().is_ok_and(|e| e == ip)
  }
}

/// R3-07: rate-limit key IP. Behind the recommended HTTPS reverse
/// proxy every client shares the proxy's TCP peer IP, so one member's
/// failed logins locked out the whole team. When the peer is a
/// configured trusted proxy (TRUSTED_PROXIES list, or TRUST_PROXY=true
/// for proxy-only deployments), take the first X-Forwarded-For entry
/// instead. Untrusted peers cannot spoof the header.
fn client_ip(
  config: &ServerConfig,
  headers: &HeaderMap,
  peer: &Option<ConnectInfo<std::net::SocketAddr>>,
) -> String {
  let peer_addr = peer.as_ref().map(|ConnectInfo(addr)| addr.ip());
  let trusted = match peer_addr {
    Some(ip) if !config.trusted_proxies.is_empty() => config
      .trusted_proxies
      .iter()
      .any(|entry| ip_matches_trusted(ip, entry)),
    Some(_) => config.trust_proxy,
    None => false,
  };
  if trusted {
    if let Some(forwarded) = headers
      .get("x-forwarded-for")
      .and_then(|v| v.to_str().ok())
    {
      for part in forwarded.split(',') {
        if let Ok(ip) = part.trim().parse::<std::net::IpAddr>() {
          return ip.to_string();
        }
      }
    }
  }
  peer_ip(peer)
}

fn clear_auth_failures(state: &AppState, key: &str) {
  if let Ok(mut guard) = state.auth_failures.lock() {
    guard.remove(key);
  }
}

fn rate_limited_response() -> Response {
  json_error(
    StatusCode::TOO_MANY_REQUESTS,
    "rate_limited",
    "尝试次数过多，请稍后再试",
  )
}

fn extract_bearer_token(headers: &HeaderMap, query_token: Option<&str>) -> Option<String> {
  if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
    let trimmed = auth.trim();
    if let Some(rest) = trimmed.strip_prefix("Bearer ").or_else(|| trimmed.strip_prefix("bearer ")) {
      let tok = rest.trim();
      if !tok.is_empty() {
        return Some(tok.to_string());
      }
    }
  }
  query_token
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
}

struct AuthedDevice {
  user_id: String,
  username: String,
  device_id: String,
  role: String,
  team_id: String,
  positions: Vec<String>,
}

impl AuthedDevice {
  /// Data scope for snapshots/events/blobs/ws: the team id, falling
  /// back to the user id for legacy single-user accounts.
  fn scope(&self) -> &str {
    if self.team_id.trim().is_empty() {
      &self.user_id
    } else {
      &self.team_id
    }
  }

  fn is_admin(&self) -> bool {
    self.role == "admin"
  }
}

fn require_admin(authed: &AuthedDevice) -> Result<(), Response> {
  if authed.is_admin() {
    Ok(())
  } else {
    Err(json_error(
      StatusCode::FORBIDDEN,
      "admin_required",
      "仅团队管理员可执行此操作",
    ))
  }
}

fn require_write(authed: &AuthedDevice) -> Result<(), Response> {
  if authed.role == "readonly" {
    Err(json_error(
      StatusCode::FORBIDDEN,
      "readonly",
      "只读成员不可写入同步数据",
    ))
  } else {
    Ok(())
  }
}

fn authenticate_request(state: &AppState, headers: &HeaderMap, query_token: Option<&str>) -> Result<AuthedDevice, Response> {
  let Some(token) = extract_bearer_token(headers, query_token) else {
    return Err(json_error(
      StatusCode::UNAUTHORIZED,
      "missing_token",
      "缺少访问令牌",
    ));
  };
  let token_hash = sha256_hex(token.as_bytes());
  let conn = state.db.lock().map_err(|_| {
    json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务内部繁忙")
  })?;
  let row: Option<(String, String, String, Option<String>, Option<String>, i64, String)> = conn
    .query_row(
      r#"
      SELECT d.id, d.user_id, u.username, u.role, u.team_id,
             COALESCE(u.disabled, 0), COALESCE(u.positions, '[]')
      FROM devices d
      JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ?1
      "#,
      params![token_hash],
      |r| {
        Ok((
          r.get(0)?,
          r.get(1)?,
          r.get(2)?,
          r.get(3)?,
          r.get(4)?,
          r.get(5)?,
          r.get(6)?,
        ))
      },
    )
    .optional()
    .map_err(|_| json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_error", "数据库读取失败"))?;
  let Some((device_id, user_id, username, role, team_id, disabled, positions)) = row else {
    return Err(json_error(
      StatusCode::UNAUTHORIZED,
      "invalid_token",
      "登录令牌已失效或设备已被下线",
    ));
  };
  if disabled != 0 {
    return Err(json_error(
      StatusCode::FORBIDDEN,
      "account_disabled",
      "该账号已被管理员停用",
    ));
  }
  let _ = conn.execute(
    "UPDATE devices SET last_seen_ms = ?1 WHERE id = ?2",
    params![now_ms() as i64, device_id],
  );
  Ok(AuthedDevice {
    user_id,
    username,
    device_id,
    role: normalize_role(role.as_deref()),
    team_id: team_id.unwrap_or_default(),
    positions: parse_positions(&positions),
  })
}

fn normalize_requested_device_id(raw: Option<&str>) -> Option<String> {
  let clean = raw.map(str::trim).unwrap_or("");
  if (8..=64).contains(&clean.len())
    && clean
      .bytes()
      .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
  {
    Some(clean.to_string())
  } else {
    None
  }
}

fn active_device_ids_for_user(state: &AppState, user_id: &str) -> HashSet<String> {
  state
    .ws_clients
    .lock()
    .map(|clients| {
      clients
        .values()
        .flat_map(|list| list.iter())
        .filter(|c| c.user_id == user_id)
        .map(|c| c.device_id.clone())
        .collect()
    })
    .unwrap_or_default()
}

fn upsert_device_session(
  conn: &Connection,
  active_device_ids: &HashSet<String>,
  user_id: &str,
  device_name: Option<&str>,
  platform: Option<&str>,
  requested_device_id: Option<&str>,
) -> Result<(String, String), rusqlite::Error> {
  let token = generate_access_token();
  let token_hash = sha256_hex(token.as_bytes());
  let clean_name = device_name
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .unwrap_or("Diehao Client")
    .chars()
    .take(80)
    .collect::<String>();
  let clean_platform = platform
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .unwrap_or("unknown")
    .chars()
    .take(32)
    .collect::<String>();
  let ts = now_ms() as i64;
  let req_id = normalize_requested_device_id(requested_device_id);

  if let Some(ref existing_id) = req_id {
    let updated = conn.execute(
      "UPDATE devices SET name = ?1, platform = ?2, token_hash = ?3, last_seen_ms = ?4 WHERE id = ?5 AND user_id = ?6",
      params![clean_name, clean_platform, token_hash, ts, existing_id, user_id],
    )?;
    if updated > 0 {
      return Ok((existing_id.clone(), token));
    }
  }

  let stale_cutoff = ts - 7 * 86_400_000;
  let same_kind_ids: Vec<String> = {
    let mut stmt = conn.prepare(
      "SELECT id FROM devices WHERE user_id = ?1 AND name = ?2 AND platform = ?3 AND last_seen_ms < ?4",
    )?;
    let rows = stmt.query_map(
      params![user_id, clean_name, clean_platform, stale_cutoff],
      |r| r.get(0),
    )?;
    rows.flatten().collect()
  };
  for stale_id in same_kind_ids {
    if !active_device_ids.contains(&stale_id) {
      let _ = conn.execute(
        "DELETE FROM devices WHERE id = ?1 AND user_id = ?2",
        params![stale_id, user_id],
      );
    }
  }

  let device_id = match req_id {
    Some(id) => {
      let occupied: Option<String> = conn
        .query_row("SELECT id FROM devices WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
      if occupied.is_none() {
        id
      } else {
        Uuid::new_v4().to_string()
      }
    }
    None => Uuid::new_v4().to_string(),
  };

  conn.execute(
    "INSERT INTO devices (id, user_id, name, platform, token_hash, created_at_ms, last_seen_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    params![device_id, user_id, clean_name, clean_platform, token_hash, ts, ts],
  )?;
  Ok((device_id, token))
}

async fn health_handler(State(state): State<Arc<AppState>>) -> Response {
  let has_users = state
    .db
    .lock()
    .ok()
    .and_then(|c| c.query_row("SELECT EXISTS(SELECT 1 FROM users LIMIT 1)", [], |r| r.get::<_, i64>(0)).ok())
    .map(|v| v != 0)
    .unwrap_or(false);
  let registration_open = match state.config.allow_register {
    RegisterMode::True => true,
    RegisterMode::False => false,
    RegisterMode::FirstOnly => !has_users,
  };
  Json(json!({
    "ok": true,
    "version": env!("CARGO_PKG_VERSION"),
    "allowRegister": state.config.allow_register,
    "registrationOpen": registration_open,
    "hasUsers": has_users,
    "requiresInviteCode": state.config.invite_code.is_some(),
  }))
  .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterReq {
  username: String,
  password: String,
  device_id: Option<String>,
  device_name: Option<String>,
  platform: Option<String>,
  invite_code: Option<String>,
}

async fn register_handler(
  State(state): State<Arc<AppState>>,
  peer: Option<ConnectInfo<std::net::SocketAddr>>,
  headers: HeaderMap,
  Json(req): Json<RegisterReq>,
) -> Response {
  let username = match normalize_username(&req.username) {
    Ok(u) => u,
    Err(resp) => return resp,
  };
  // R2-11: limit by IP as well as IP+username, so rotating usernames
  // cannot brute-force the invite code.
  let ip = client_ip(&state.config, &headers, &peer);
  let register_key = format!("register:{ip}:{username}");
  let register_ip_key = format!("register-ip:{ip}");
  if auth_rate_limited(
    &state,
    &register_key,
    REGISTER_FAILURE_LIMIT,
    REGISTER_FAILURE_WINDOW_MS,
  ) || auth_rate_limited(
    &state,
    &register_ip_key,
    REGISTER_FAILURE_LIMIT,
    REGISTER_FAILURE_WINDOW_MS,
  ) {
    return rate_limited_response();
  }
  let password = match validate_password(&req.password) {
    Ok(p) => p.to_string(),
    Err(resp) => return resp,
  };
  if let Some(expected_invite) = &state.config.invite_code {
    let provided = req.invite_code.as_deref().unwrap_or("").trim();
    if !constant_time_eq(provided.as_bytes(), expected_invite.as_bytes()) {
      record_auth_failure(&state, &register_key);
      record_auth_failure(&state, &register_ip_key);
      return json_error(StatusCode::FORBIDDEN, "invalid_invite_code", "注册邀请码无效");
    }
  }

  let pwd_hash = hash_password(&password);
  let mut conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let tx = match conn.transaction() {
    Ok(t) => t,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_tx", "事务开启失败"),
  };
  let user_count: i64 = tx
    .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
    .unwrap_or(0);
  match state.config.allow_register {
    RegisterMode::False => {
      return json_error(StatusCode::FORBIDDEN, "register_disabled", "服务端已关闭注册");
    }
    RegisterMode::FirstOnly if user_count > 0 => {
      return json_error(
        StatusCode::FORBIDDEN,
        "register_locked",
        "已存在管理员账号，服务端已自动关闭公开注册",
      );
    }
    _ => {}
  }

  let exists: i64 = tx
    .query_row(
      "SELECT COUNT(*) FROM users WHERE username = ?1",
      params![username],
      |r| r.get(0),
    )
    .unwrap_or(0);
  if exists > 0 {
    return json_error(StatusCode::CONFLICT, "username_taken", "用户名已存在");
  }

  let user_id = Uuid::new_v4().to_string();
  // The registrant founds a new team and is its admin. team_id is the
  // founder's user id (see AppState::new migration note).
  let team_id = user_id.clone();
  let ts = now_ms() as i64;
  if tx
    .execute(
      "INSERT INTO users (id, username, password_hash, created_at_ms, role, team_id, disabled, positions) VALUES (?1, ?2, ?3, ?4, 'admin', ?5, 0, '[]')",
      params![user_id, username, pwd_hash, ts, team_id],
    )
    .is_err()
  {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_insert", "创建用户失败");
  }
  let empty_active = HashSet::new();
  let Ok((device_id, token)) = upsert_device_session(
    &tx,
    &empty_active,
    &user_id,
    req.device_name.as_deref(),
    req.platform.as_deref(),
    req.device_id.as_deref(),
  ) else {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_device", "签发设备令牌失败");
  };
  if tx.commit().is_err() {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_commit", "提交失败");
  }
  // R3-07: successful registration clears its failure buckets too.
  clear_auth_failures(&state, &register_key);
  clear_auth_failures(&state, &register_ip_key);

  Json(json!({
    "userId": user_id,
    "username": username,
    "deviceId": device_id,
    "accessToken": token,
    "role": "admin",
    "teamId": team_id,
    "positions": Vec::<String>::new(),
  }))
  .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginReq {
  username: String,
  password: String,
  device_id: Option<String>,
  device_name: Option<String>,
  platform: Option<String>,
}

async fn login_handler(
  State(state): State<Arc<AppState>>,
  peer: Option<ConnectInfo<std::net::SocketAddr>>,
  headers: HeaderMap,
  Json(req): Json<LoginReq>,
) -> Response {
  let username = match normalize_username(&req.username) {
    Ok(u) => u,
    Err(resp) => return resp,
  };
  // R2-11: IP+username is the primary limit (10/15min); per-IP caps
  // credential stuffing across accounts; a high username-only backstop
  // (100/15min) slows distributed guessing without letting one
  // attacker trivially lock the victim out.
  let ip = client_ip(&state.config, &headers, &peer);
  let login_key = format!("login:{ip}:{username}");
  let login_ip_key = format!("login-ip:{ip}");
  let login_user_key = format!("login-user:{username}");
  if auth_rate_limited(
    &state,
    &login_key,
    LOGIN_FAILURE_LIMIT,
    LOGIN_FAILURE_WINDOW_MS,
  ) || auth_rate_limited(&state, &login_ip_key, 50, LOGIN_FAILURE_WINDOW_MS)
    || auth_rate_limited(&state, &login_user_key, 100, LOGIN_FAILURE_WINDOW_MS)
  {
    return rate_limited_response();
  }
  let record_login_failure = |state: &AppState| {
    record_auth_failure(state, &login_key);
    record_auth_failure(state, &login_ip_key);
    record_auth_failure(state, &login_user_key);
  };
  // Fetch the row, then verify the (deliberately slow) password hash
  // WITHOUT holding the global DB lock, so a login flood cannot
  // block every other request.
  let row: Option<(String, String, Option<String>, Option<String>, i64, String)> = {
    let conn = match state.db.lock() {
      Ok(c) => c,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
    };
    conn
      .query_row(
        "SELECT id, password_hash, role, team_id, COALESCE(disabled, 0), COALESCE(positions, '[]') FROM users WHERE username = ?1",
        params![username],
        |r| {
          Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
          ))
        },
      )
      .optional()
      .ok()
      .flatten()
  };
  let Some((user_id, pwd_hash, role, team_id, disabled, positions)) = row else {
    record_login_failure(&state);
    // Burn comparable time for unknown users to blunt enumeration.
    let _ = verify_password(&req.password, "v1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    return json_error(StatusCode::UNAUTHORIZED, "invalid_credentials", "用户名或密码错误");
  };
  if !verify_password(&req.password, &pwd_hash) {
    record_login_failure(&state);
    return json_error(StatusCode::UNAUTHORIZED, "invalid_credentials", "用户名或密码错误");
  }
  if disabled != 0 {
    // R2-11: same response as a wrong password — no correctness oracle.
    record_login_failure(&state);
    return json_error(StatusCode::UNAUTHORIZED, "invalid_credentials", "用户名或密码错误");
  }
  // R3-07: a successful login clears every failure bucket for this
  // client, including the per-IP one — otherwise a shared NAT/proxy
  // IP stays one typo away from locking out the whole team.
  clear_auth_failures(&state, &login_key);
  clear_auth_failures(&state, &login_ip_key);
  clear_auth_failures(&state, &login_user_key);
  let role = normalize_role(role.as_deref());
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  // The password may have been reset while we verified outside the
  // lock; refuse if the stored hash no longer matches what we checked.
  let current_hash: Option<String> = conn
    .query_row(
      "SELECT password_hash FROM users WHERE id = ?1",
      params![user_id],
      |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten();
  if current_hash.as_deref() != Some(pwd_hash.as_str()) {
    return json_error(StatusCode::UNAUTHORIZED, "invalid_credentials", "用户名或密码错误");
  }
  // Legacy single-user rows get their team backfilled on login: they
  // found (and admin) a team whose id is their own user id, so all
  // previously synced data stays in scope unchanged.
  let team_id = match team_id.filter(|t| !t.trim().is_empty()) {
    Some(existing) => existing,
    None => {
      let _ = conn.execute(
        "UPDATE users SET team_id = id, role = COALESCE(NULLIF(TRIM(role), ''), 'admin') WHERE id = ?1",
        params![user_id],
      );
      user_id.clone()
    }
  };
  let positions = parse_positions(&positions);
  let active_ids = active_device_ids_for_user(&state, &user_id);
  let Ok((device_id, token)) = upsert_device_session(
    &conn,
    &active_ids,
    &user_id,
    req.device_name.as_deref(),
    req.platform.as_deref(),
    req.device_id.as_deref(),
  ) else {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_device", "签发设备令牌失败");
  };
  Json(json!({
    "userId": user_id,
    "username": username,
    "deviceId": device_id,
    "accessToken": token,
    "role": role,
    "teamId": team_id,
    "positions": positions,
  }))
  .into_response()
}

async fn list_devices_handler(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let mut stmt = match conn.prepare(
    "SELECT id, name, platform, created_at_ms, last_seen_ms FROM devices WHERE user_id = ?1 ORDER BY last_seen_ms DESC",
  ) {
    Ok(s) => s,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "查询失败"),
  };
  let rows = stmt.query_map(params![authed.user_id], |r| {
    let id: String = r.get(0)?;
    let name: String = r.get(1)?;
    let platform: String = r.get(2)?;
    let created_at_ms: i64 = r.get(3)?;
    let last_seen_ms: i64 = r.get(4)?;
    Ok(json!({
      "deviceId": id,
      "deviceName": name,
      "platform": platform,
      "createdAtMs": created_at_ms,
      "lastSeenMs": last_seen_ms,
      "current": id == authed.device_id,
    }))
  });
  let Ok(mapped) = rows else {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "查询设备失败");
  };
  let devices: Vec<Value> = mapped.flatten().collect();
  Json(json!({
    "username": authed.username,
    "role": authed.role,
    "teamId": authed.scope(),
    "positions": authed.positions,
    "devices": devices,
  }))
  .into_response()
}

async fn revoke_device_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(device_id): Path<String>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let clean_target = device_id.trim().to_string();
  let changed = {
    let conn = match state.db.lock() {
      Ok(c) => c,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
    };
    conn
      .execute(
        "DELETE FROM devices WHERE id = ?1 AND user_id = ?2",
        params![clean_target, authed.user_id],
      )
      .unwrap_or(0)
  };
  if changed == 0 {
    return json_error(StatusCode::NOT_FOUND, "device_not_found", "未找到目标设备");
  }
  state.disconnect_device(&authed.user_id, &clean_target);
  Json(json!({ "ok": true, "revokedDeviceId": clean_target })).into_response()
}

async fn logout_handler(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Ok(conn) = state.db.lock() {
    let _ = conn.execute(
      "DELETE FROM devices WHERE id = ?1 AND user_id = ?2",
      params![authed.device_id, authed.user_id],
    );
  }
  state.disconnect_device(&authed.user_id, &authed.device_id);
  Json(json!({ "ok": true })).into_response()
}

async fn get_snapshot_handler(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let row: Option<(i64, String, i64)> = conn
    .query_row(
      "SELECT revision, payload, updated_at_ms FROM snapshots WHERE user_id = ?1",
      params![authed.scope()],
      |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .ok()
    .flatten();
  match row {
    Some((revision, payload, updated_at_ms)) => Json(json!({
      "exists": true,
      "revision": revision,
      "updatedAtMs": updated_at_ms,
      "sizeBytes": payload.len(),
      "payload": payload,
    }))
    .into_response(),
    None => Json(json!({
      "exists": false,
      "revision": 0,
      "updatedAtMs": 0,
      "sizeBytes": 0,
      "payload": "",
    }))
    .into_response(),
  }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutSnapshotReq {
  payload: String,
  expected_revision: Option<i64>,
}

async fn put_snapshot_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Json(req): Json<PutSnapshotReq>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_write(&authed) {
    return resp;
  }
  let clean_payload = req.payload.trim().to_string();
  if clean_payload.is_empty() {
    return json_error(StatusCode::BAD_REQUEST, "empty_payload", "快照密文不能为空");
  }
  if clean_payload.len() > state.config.max_snapshot_bytes {
    return json_error(
      StatusCode::PAYLOAD_TOO_LARGE,
      "payload_too_large",
      "快照体积超出服务端限制",
    );
  }

  let (new_revision, updated_at_ms) = {
    let mut conn = match state.db.lock() {
      Ok(c) => c,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
    };
    let tx = match conn.transaction() {
      Ok(t) => t,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_tx", "事务开启失败"),
    };
    let current_rev: i64 = tx
      .query_row(
        "SELECT revision FROM snapshots WHERE user_id = ?1",
        params![authed.scope()],
        |r| r.get(0),
      )
      .optional()
      .ok()
      .flatten()
      .unwrap_or(0);
    // R2-11: expectedRevision is mandatory; blind overwrite of a
    // newer snapshot is refused.
    let Some(exp) = req.expected_revision else {
      return (
        StatusCode::CONFLICT,
        Json(json!({
          "error": "expected_revision_required",
          "message": "上传快照必须携带 expectedRevision，请先拉取云端版本后重试",
          "currentRevision": current_rev,
        })),
      )
        .into_response();
    };
    {
      if exp != current_rev {
        return (
          StatusCode::CONFLICT,
          Json(json!({
            "error": "revision_conflict",
            "message": "云端快照已被其他设备更新，请先拉取合并后重试",
            "currentRevision": current_rev,
          })),
        )
          .into_response();
      }
    }
    let next_rev = current_rev + 1;
    let ts = now_ms() as i64;
    if tx
      .execute(
        r#"
        INSERT INTO snapshots (user_id, revision, payload, updated_at_ms)
        VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(user_id) DO UPDATE SET
          revision = excluded.revision,
          payload = excluded.payload,
          updated_at_ms = excluded.updated_at_ms
        "#,
        params![authed.scope(), next_rev, clean_payload, ts],
      )
      .is_err()
    {
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_write", "写入快照失败");
    }
    if tx.commit().is_err() {
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_commit", "提交失败");
    }
    (next_rev, ts)
  };

  let notify = json!({
    "type": "snapshot_updated",
    "revision": new_revision,
    "updatedAtMs": updated_at_ms,
    "sourceDeviceId": authed.device_id,
  })
  .to_string();
  state.broadcast_user(authed.scope(), Some(&authed.device_id), &notify);

  Json(json!({
    "ok": true,
    "revision": new_revision,
    "updatedAtMs": updated_at_ms,
    "sizeBytes": clean_payload.len(),
  }))
  .into_response()
}

/// R3-06: rolling eviction of the oldest events in a scope until
/// `excess_count` rows and `excess_bytes` ciphertext bytes are freed.
/// Events are an incremental log beside the snapshot; evicting the
/// oldest keeps sync alive at the quota cap instead of failing every
/// push with 413 forever (there was previously no cleanup path at
/// all). Returns rows deleted.
fn evict_oldest_events(
  conn: &Connection,
  scope: &str,
  excess_count: i64,
  excess_bytes: i64,
) -> i64 {
  if excess_count <= 0 && excess_bytes <= 0 {
    return 0;
  }
  let mut threshold_seq: Option<i64> = None;
  {
    let Ok(mut stmt) = conn.prepare(
      "SELECT seq, LENGTH(ciphertext) FROM events WHERE user_id = ?1 ORDER BY seq ASC",
    ) else {
      return 0;
    };
    let Ok(mut rows) = stmt.query(params![scope]) else {
      return 0;
    };
    let (mut freed_count, mut freed_bytes) = (0i64, 0i64);
    while let Ok(Some(row)) = rows.next() {
      let Ok(seq) = row.get::<_, i64>(0) else { break };
      let len = row.get::<_, i64>(1).unwrap_or(0);
      threshold_seq = Some(seq);
      freed_count += 1;
      freed_bytes += len;
      if freed_count >= excess_count && freed_bytes >= excess_bytes {
        break;
      }
    }
  }
  match threshold_seq {
    Some(seq) => conn
      .execute(
        "DELETE FROM events WHERE user_id = ?1 AND seq <= ?2",
        params![scope, seq],
      )
      .map(|n| n as i64)
      .unwrap_or(0),
    None => 0,
  }
}

/// R3-06: rolling eviction of the oldest blobs in a scope; returns
/// the deleted sha256 list so the caller can remove the files.
fn evict_oldest_blobs(
  conn: &Connection,
  scope: &str,
  excess_count: i64,
  excess_bytes: i64,
) -> Vec<String> {
  if excess_count <= 0 && excess_bytes <= 0 {
    return Vec::new();
  }
  let mut doomed: Vec<String> = Vec::new();
  {
    let Ok(mut stmt) = conn.prepare(
      "SELECT sha256, size_bytes FROM blobs WHERE user_id = ?1 ORDER BY created_at_ms ASC, sha256 ASC",
    ) else {
      return Vec::new();
    };
    let Ok(mut rows) = stmt.query(params![scope]) else {
      return Vec::new();
    };
    let (mut freed_count, mut freed_bytes) = (0i64, 0i64);
    while let Ok(Some(row)) = rows.next() {
      let Ok(sha) = row.get::<_, String>(0) else { break };
      let size = row.get::<_, i64>(1).unwrap_or(0);
      doomed.push(sha);
      freed_count += 1;
      freed_bytes += size;
      if freed_count >= excess_count && freed_bytes >= excess_bytes {
        break;
      }
    }
  }
  let mut deleted = Vec::new();
  for sha in doomed {
    if conn
      .execute(
        "DELETE FROM blobs WHERE user_id = ?1 AND sha256 = ?2",
        params![scope, sha],
      )
      .map(|n| n > 0)
      .unwrap_or(false)
    {
      deleted.push(sha);
    }
  }
  deleted
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PostEventsReq {
  events: Vec<IncomingEventItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IncomingEventItem {
  event_id: String,
  kind: String,
  entity_id: String,
  ciphertext: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredEventDto {
  seq: i64,
  event_id: String,
  device_id: String,
  kind: String,
  entity_id: String,
  ciphertext: String,
  created_at_ms: i64,
}

async fn post_events_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Json(req): Json<PostEventsReq>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_write(&authed) {
    return resp;
  }
  if req.events.is_empty() {
    return json_error(StatusCode::BAD_REQUEST, "empty_events", "事件列表不能为空");
  }
  if req.events.len() > MAX_EVENTS_BATCH {
    return json_error(
      StatusCode::BAD_REQUEST,
      "too_many_events",
      "单次最多提交 200 条增量事件",
    );
  }
  let batch_bytes: usize = req.events.iter().map(|e| e.ciphertext.len()).sum();
  if batch_bytes > MAX_EVENTS_BATCH_BYTES {
    return json_error(
      StatusCode::PAYLOAD_TOO_LARGE,
      "events_too_large",
      "单批事件总大小超出限制",
    );
  }
  for ev in &req.events {
    let clean_kind = ev.kind.trim().to_ascii_lowercase();
    if clean_kind.starts_with("remote_") && clean_kind != "remote_task_cancel" {
      return json_error(
        StatusCode::FORBIDDEN,
        "remote_control_unsupported",
        "自建同步服务仅支持同步账号、Cookie、代理池、聊天记录和远程任务撤回，不支持远程指令控制电脑",
      );
    }
    if ev.event_id.trim().is_empty()
      || ev.event_id.len() > 128
      || ev.kind.trim().is_empty()
      || ev.kind.len() > 64
      || ev.entity_id.trim().is_empty()
      || ev.entity_id.len() > 192
      || ev.ciphertext.trim().is_empty()
      || ev.ciphertext.len() > 2 * 1024 * 1024
    {
      return json_error(StatusCode::BAD_REQUEST, "invalid_event", "事件字段无效或超出大小限制");
    }
  }

  let (inserted_events, latest_seq) = {
    let mut conn = match state.db.lock() {
      Ok(c) => c,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
    };
    let tx = match conn.transaction() {
      Ok(t) => t,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_tx", "事务开启失败"),
    };
    // R3-06: quota counts only genuinely new events. Idempotent
    // retries (same event_id re-pushed after a timeout) insert
    // nothing and must not consume quota or be rejected at the cap.
    let mut seen_ids: HashSet<&str> = HashSet::new();
    let (mut new_count, mut new_bytes) = (0i64, 0i64);
    for ev in &req.events {
      let clean_id = ev.event_id.trim();
      if !seen_ids.insert(clean_id) {
        continue;
      }
      let exists: i64 = tx
        .query_row(
          "SELECT EXISTS(SELECT 1 FROM events WHERE user_id = ?1 AND event_id = ?2)",
          params![authed.scope(), clean_id],
          |r| r.get(0),
        )
        .unwrap_or(0);
      if exists == 0 {
        new_count += 1;
        new_bytes += ev.ciphertext.trim().len() as i64;
      }
    }
    let (event_count, event_bytes): (i64, i64) = tx
      .query_row(
        "SELECT COUNT(*), COALESCE(SUM(LENGTH(ciphertext)), 0) FROM events WHERE user_id = ?1",
        params![authed.scope()],
        |r| Ok((r.get(0)?, r.get(1)?)),
      )
      .unwrap_or((0, 0));
    // R3-06: at the cap, evict the oldest events to make room
    // (rolling retention) instead of 413-ing every push forever.
    // Admins can also trim proactively via POST /v1/team/cleanup.
    evict_oldest_events(
      &tx,
      authed.scope(),
      event_count + new_count - MAX_EVENTS_PER_TEAM,
      event_bytes + new_bytes - MAX_EVENT_BYTES_PER_TEAM,
    );
    let ts = now_ms() as i64;
    let mut inserted = Vec::new();
    for ev in &req.events {
      let clean_id = ev.event_id.trim();
      let clean_kind = ev.kind.trim();
      let clean_entity = ev.entity_id.trim();
      let clean_ct = ev.ciphertext.trim();
      let changes = tx
        .execute(
          "INSERT OR IGNORE INTO events (user_id, event_id, device_id, kind, entity_id, ciphertext, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
          params![authed.scope(), clean_id, authed.device_id, clean_kind, clean_entity, clean_ct, ts],
        )
        .unwrap_or(0);
      if changes > 0 {
        let seq = tx.last_insert_rowid();
        inserted.push(StoredEventDto {
          seq,
          event_id: clean_id.to_string(),
          device_id: authed.device_id.clone(),
          kind: clean_kind.to_string(),
          entity_id: clean_entity.to_string(),
          ciphertext: clean_ct.to_string(),
          created_at_ms: ts,
        });
      }
    }
    let latest_seq: i64 = tx
      .query_row(
        "SELECT COALESCE(MAX(seq), 0) FROM events WHERE user_id = ?1",
        params![authed.scope()],
        |r| r.get(0),
      )
      .unwrap_or(0);
    if tx.commit().is_err() {
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_commit", "提交事件失败");
    }
    (inserted, latest_seq)
  };

  let accepted = inserted_events.len();
  if !inserted_events.is_empty() {
    let push_msg = json!({
      "type": "events",
      "latestSeq": latest_seq,
      "sourceDeviceId": authed.device_id,
      "events": inserted_events,
    })
    .to_string();
    state.broadcast_user(authed.scope(), Some(&authed.device_id), &push_msg);
  }

  Json(json!({
    "accepted": accepted,
    "latestSeq": latest_seq,
  }))
  .into_response()
}

#[derive(Deserialize)]
struct EventsQuery {
  since: Option<i64>,
  limit: Option<usize>,
}

async fn get_events_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Query(query): Query<EventsQuery>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let since = query.since.unwrap_or(0).max(0);
  let limit = query.limit.unwrap_or(100).clamp(1, 200);
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let latest_seq: i64 = conn
    .query_row(
      "SELECT COALESCE(MAX(seq), 0) FROM events WHERE user_id = ?1",
      params![authed.scope()],
      |r| r.get(0),
    )
    .unwrap_or(0);
  let mut stmt = match conn.prepare(
    "SELECT seq, event_id, device_id, kind, entity_id, ciphertext, created_at_ms FROM events WHERE user_id = ?1 AND seq > ?2 AND (LOWER(TRIM(kind)) NOT LIKE 'remote_%' OR LOWER(TRIM(kind)) = 'remote_task_cancel') ORDER BY seq ASC LIMIT ?3",
  ) {
    Ok(s) => s,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "查询失败"),
  };
  let rows = stmt.query_map(
    params![authed.scope(), since, (limit + 1) as i64],
    |r| {
      Ok(StoredEventDto {
        seq: r.get(0)?,
        event_id: r.get(1)?,
        device_id: r.get(2)?,
        kind: r.get(3)?,
        entity_id: r.get(4)?,
        ciphertext: r.get(5)?,
        created_at_ms: r.get(6)?,
      })
    },
  );
  let Ok(mapped) = rows else {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "读取事件失败");
  };
  let mut events: Vec<StoredEventDto> = mapped.flatten().collect();
  let has_more = events.len() > limit;
  if has_more {
    events.truncate(limit);
  }
  Json(json!({
    "latestSeq": latest_seq,
    "hasMore": has_more,
    "events": events,
  }))
  .into_response()
}

#[derive(Deserialize)]
struct WsQuery {
  token: Option<String>,
}

async fn ws_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Query(query): Query<WsQuery>,
  ws: WebSocketUpgrade,
) -> Response {
  let authed = match authenticate_request(&state, &headers, query.token.as_deref()) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  ws.on_upgrade(move |socket| handle_ws_socket(state, authed, socket))
}

async fn handle_ws_socket(state: Arc<AppState>, authed: AuthedDevice, socket: WebSocket) {
  let conn_id = state.next_conn_id.fetch_add(1, Ordering::SeqCst);
  let (tx, mut rx) = mpsc::unbounded_channel::<WsOutbound>();
  let scope = authed.scope().to_string();

  if let Ok(mut clients) = state.ws_clients.lock() {
    clients.entry(scope.clone()).or_default().push(WsClientHandle {
      conn_id,
      user_id: authed.user_id.clone(),
      device_id: authed.device_id.clone(),
      tx: tx.clone(),
    });
  }

  let (latest_seq, snapshot_revision) = state
    .db
    .lock()
    .ok()
    .map(|conn| {
      let seq: i64 = conn
        .query_row(
          "SELECT COALESCE(MAX(seq), 0) FROM events WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0);
      let rev: i64 = conn
        .query_row(
          "SELECT revision FROM snapshots WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(0);
      (seq, rev)
    })
    .unwrap_or((0, 0));

  let welcome = json!({
    "type": "welcome",
    "deviceId": authed.device_id,
    "latestSeq": latest_seq,
    "snapshotRevision": snapshot_revision,
  })
  .to_string();
  let _ = tx.send(WsOutbound::Text(welcome));

  let (mut ws_tx, mut ws_rx) = socket.split();
  let write_task = tokio::spawn(async move {
    while let Some(item) = rx.recv().await {
      match item {
        WsOutbound::Text(txt) => {
          if ws_tx.send(Message::Text(txt)).await.is_err() {
            break;
          }
        }
        WsOutbound::Close => {
          let _ = ws_tx.send(Message::Close(None)).await;
          break;
        }
      }
    }
  });

  while let Some(Ok(msg)) = ws_rx.next().await {
    match msg {
      Message::Text(txt) => {
        if let Ok(val) = serde_json::from_str::<Value>(&txt) {
          if val.get("type").and_then(|v| v.as_str()) == Some("ping") {
            let pong = json!({ "type": "pong", "ts": now_ms() }).to_string();
            let _ = tx.send(WsOutbound::Text(pong));
          }
        }
      }
      Message::Ping(data) => {
        let _ = data;
      }
      Message::Close(_) => break,
      _ => {}
    }
  }

  write_task.abort();
  if let Ok(mut clients) = state.ws_clients.lock() {
    if let Some(list) = clients.get_mut(&scope) {
      list.retain(|c| c.conn_id != conn_id);
      if list.is_empty() {
        clients.remove(&scope);
      }
    }
  }
}

fn validate_blob_sha256(raw: &str) -> Result<String, Response> {
  let clean = raw.trim().to_ascii_lowercase();
  if clean.len() != 64 || !clean.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
    return Err(json_error(
      StatusCode::BAD_REQUEST,
      "invalid_sha256",
      "Blob 标识必须为 64 位小写十六进制 SHA-256",
    ));
  }
  Ok(clean)
}

fn blob_path_for(blobs_dir: &StdPath, user_id: &str, sha256: &str) -> PathBuf {
  let safe_user = user_id
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    .collect::<String>();
  blobs_dir.join(safe_user).join(sha256)
}

async fn head_blob_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(sha256): Path<String>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let hash = match validate_blob_sha256(&sha256) {
    Ok(h) => h,
    Err(resp) => return resp,
  };
  let path = blob_path_for(&state.blobs_dir, authed.scope(), &hash);
  if path.exists() {
    StatusCode::OK.into_response()
  } else {
    StatusCode::NOT_FOUND.into_response()
  }
}

async fn put_blob_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(sha256): Path<String>,
  body: Bytes,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_write(&authed) {
    return resp;
  }
  let hash = match validate_blob_sha256(&sha256) {
    Ok(h) => h,
    Err(resp) => return resp,
  };
  if body.is_empty() {
    return json_error(StatusCode::BAD_REQUEST, "empty_blob", "Blob 内容不能为空");
  }
  if body.len() > state.config.max_blob_bytes {
    return json_error(StatusCode::PAYLOAD_TOO_LARGE, "blob_too_large", "Blob 超出体积限制");
  }
  let actual = sha256_hex(&body);
  if actual != hash {
    return json_error(StatusCode::BAD_REQUEST, "sha256_mismatch", "内容 SHA-256 与路径不一致");
  }
  let path = blob_path_for(&state.blobs_dir, authed.scope(), &hash);
  if !path.exists() {
    // R3-06: per-team blob quota with rolling eviction of the oldest
    // blobs (rows + files) instead of a permanent 413 at the cap.
    // Re-putting an existing blob never reaches here (path exists),
    // so idempotent retries consume no quota.
    let evicted = if let Ok(conn) = state.db.lock() {
      let (blob_count, blob_bytes): (i64, i64) = conn
        .query_row(
          "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM blobs WHERE user_id = ?1",
          params![authed.scope()],
          |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));
      evict_oldest_blobs(
        &conn,
        authed.scope(),
        blob_count + 1 - MAX_BLOBS_PER_TEAM,
        blob_bytes + body.len() as i64 - MAX_BLOB_BYTES_PER_TEAM,
      )
    } else {
      Vec::new()
    };
    for sha in evicted {
      let _ = tokio::fs::remove_file(blob_path_for(&state.blobs_dir, authed.scope(), &sha)).await;
    }
  }
  if let Some(parent) = path.parent() {
    if tokio::fs::create_dir_all(parent).await.is_err() {
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "fs_mkdir", "创建 Blob 目录失败");
    }
  }
  if !path.exists() {
    let tmp = path.with_extension(format!("tmp.{}", Uuid::new_v4().simple()));
    if tokio::fs::write(&tmp, &body).await.is_err() {
      let _ = tokio::fs::remove_file(&tmp).await;
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "fs_write", "写入 Blob 失败");
    }
    if tokio::fs::rename(&tmp, &path).await.is_err() {
      let _ = tokio::fs::remove_file(&tmp).await;
      return json_error(StatusCode::INTERNAL_SERVER_ERROR, "fs_rename", "保存 Blob 失败");
    }
  }
  if let Ok(conn) = state.db.lock() {
    let _ = conn.execute(
      "INSERT OR IGNORE INTO blobs (user_id, sha256, size_bytes, created_at_ms) VALUES (?1, ?2, ?3, ?4)",
      params![authed.scope(), hash, body.len() as i64, now_ms() as i64],
    );
  }
  Json(json!({ "ok": true, "sha256": hash, "sizeBytes": body.len() })).into_response()
}

async fn get_blob_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(sha256): Path<String>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  let hash = match validate_blob_sha256(&sha256) {
    Ok(h) => h,
    Err(resp) => return resp,
  };
  let path = blob_path_for(&state.blobs_dir, authed.scope(), &hash);
  let Ok(bytes) = tokio::fs::read(&path).await else {
    return json_error(StatusCode::NOT_FOUND, "blob_not_found", "未找到目标 Blob");
  };
  ([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CleanupReq {
  /// Keep only the most recent N events (default 50_000).
  retain_events: Option<i64>,
  /// Keep only the most recent N blobs (default 5_000).
  retain_blobs: Option<i64>,
}

/// R3-06: admin cleanup — trim the team's event log / blob store to
/// the most recent N entries. Complements the automatic rolling
/// eviction at the hard quota caps with a controlled, auditable
/// (response counts) way to reclaim space before hitting them.
async fn team_cleanup_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  body: Option<Json<CleanupReq>>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_admin(&authed) {
    return resp;
  }
  let req = body.map(|Json(r)| r);
  let retain_events = req
    .as_ref()
    .and_then(|r| r.retain_events)
    .unwrap_or(50_000)
    .clamp(0, MAX_EVENTS_PER_TEAM);
  let retain_blobs = req
    .as_ref()
    .and_then(|r| r.retain_blobs)
    .unwrap_or(5_000)
    .clamp(0, MAX_BLOBS_PER_TEAM);
  let (deleted_events, deleted_blobs, remaining) = {
    let conn = match state.db.lock() {
      Ok(c) => c,
      Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
    };
    let (event_count, blob_count): (i64, i64) = (
      conn
        .query_row(
          "SELECT COUNT(*) FROM events WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
      conn
        .query_row(
          "SELECT COUNT(*) FROM blobs WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
    );
    let deleted_events =
      evict_oldest_events(&conn, authed.scope(), event_count - retain_events, 0);
    let deleted_blobs =
      evict_oldest_blobs(&conn, authed.scope(), blob_count - retain_blobs, 0);
    let remaining: (i64, i64, i64, i64) = (
      conn
        .query_row(
          "SELECT COUNT(*) FROM events WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
      conn
        .query_row(
          "SELECT COALESCE(SUM(LENGTH(ciphertext)), 0) FROM events WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
      conn
        .query_row(
          "SELECT COUNT(*) FROM blobs WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
      conn
        .query_row(
          "SELECT COALESCE(SUM(size_bytes), 0) FROM blobs WHERE user_id = ?1",
          params![authed.scope()],
          |r| r.get(0),
        )
        .unwrap_or(0),
    );
    (deleted_events, deleted_blobs, remaining)
  };
  for sha in &deleted_blobs {
    let _ = tokio::fs::remove_file(blob_path_for(&state.blobs_dir, authed.scope(), sha)).await;
  }
  Json(json!({
    "ok": true,
    "deletedEvents": deleted_events,
    "deletedBlobs": deleted_blobs.len(),
    "remainingEvents": remaining.0,
    "remainingEventBytes": remaining.1,
    "remainingBlobs": remaining.2,
    "remainingBlobBytes": remaining.3,
  }))
  .into_response()
}

// ---- Team members （团队成员管理，仅管理员） ----

fn member_json(
  id: &str,
  username: &str,
  role: &str,
  team_id: &str,
  disabled: bool,
  positions: &[String],
  created_at_ms: i64,
) -> Value {
  json!({
    "id": id,
    "username": username,
    "role": role,
    "teamId": team_id,
    "disabled": disabled,
    "positions": positions,
    "createdAtMs": created_at_ms,
  })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTeamMemberReq {
  username: String,
  password: String,
  #[serde(default)]
  role: Option<String>,
  #[serde(default)]
  positions: Vec<String>,
}

async fn create_team_member_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Json(req): Json<CreateTeamMemberReq>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_admin(&authed) {
    return resp;
  }
  let username = match normalize_username(&req.username) {
    Ok(u) => u,
    Err(resp) => return resp,
  };
  let password = match validate_password(&req.password) {
    Ok(p) => p.to_string(),
    Err(resp) => return resp,
  };
  let role = match req.role.as_deref().map(str::trim).unwrap_or("member") {
    "admin" => "admin",
    "member" => "member",
    "readonly" => "readonly",
    _ => {
      return json_error(
        StatusCode::BAD_REQUEST,
        "invalid_role",
        "role 需为 admin / member / readonly",
      )
    }
  };
  let positions = sanitize_positions(&req.positions);
  let positions_json = serde_json::to_string(&positions).unwrap_or_else(|_| "[]".to_string());
  let pwd_hash = hash_password(&password);
  let team_id = authed.scope().to_string();
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let exists: i64 = conn
    .query_row(
      "SELECT COUNT(*) FROM users WHERE username = ?1",
      params![username],
      |r| r.get(0),
    )
    .unwrap_or(0);
  if exists > 0 {
    return json_error(StatusCode::CONFLICT, "username_taken", "用户名已存在");
  }
  let user_id = Uuid::new_v4().to_string();
  let ts = now_ms() as i64;
  if conn
    .execute(
      "INSERT INTO users (id, username, password_hash, created_at_ms, role, team_id, disabled, positions) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
      params![user_id, username, pwd_hash, ts, role, team_id, positions_json],
    )
    .is_err()
  {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_insert", "创建成员失败");
  }
  Json(member_json(
    &user_id,
    &username,
    role,
    &team_id,
    false,
    &positions,
    ts,
  ))
  .into_response()
}

async fn list_team_members_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_admin(&authed) {
    return resp;
  }
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  // Founder row may still have team_id NULL on legacy DBs until login
  // backfill; include it via id = scope.
  let mut stmt = match conn.prepare(
    "SELECT id, username, role, COALESCE(disabled, 0), COALESCE(positions, '[]'), created_at_ms \
     FROM users WHERE team_id = ?1 OR id = ?1 ORDER BY created_at_ms ASC",
  ) {
    Ok(s) => s,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "查询失败"),
  };
  let scope = authed.scope().to_string();
  let rows = stmt.query_map(params![scope], |r| {
    let id: String = r.get(0)?;
    let username: String = r.get(1)?;
    let role: Option<String> = r.get(2)?;
    let disabled: i64 = r.get(3)?;
    let positions: String = r.get(4)?;
    let created_at_ms: i64 = r.get(5)?;
    Ok(member_json(
      &id,
      &username,
      &normalize_role(role.as_deref()),
      &scope,
      disabled != 0,
      &parse_positions(&positions),
      created_at_ms,
    ))
  });
  let Ok(mapped) = rows else {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_query", "查询成员失败");
  };
  let members: Vec<Value> = mapped.flatten().collect();
  Json(json!({ "teamId": scope, "members": members })).into_response()
}

/// Load a team member row for admin actions; None = not in this team.
fn load_team_member(
  conn: &Connection,
  scope: &str,
  member_id: &str,
) -> Option<(String, String, String, bool)> {
  conn
    .query_row(
      "SELECT id, username, role, COALESCE(disabled, 0) FROM users \
       WHERE id = ?1 AND (team_id = ?2 OR id = ?2)",
      params![member_id, scope],
      |r| {
        let role: Option<String> = r.get(2)?;
        Ok((
          r.get::<_, String>(0)?,
          r.get::<_, String>(1)?,
          normalize_role(role.as_deref()),
          r.get::<_, i64>(3)? != 0,
        ))
      },
    )
    .optional()
    .ok()
    .flatten()
}

fn disconnect_user_devices(state: &AppState, conn: &Connection, user_id: &str) {
  let device_ids: Vec<String> = conn
    .prepare("SELECT id FROM devices WHERE user_id = ?1")
    .and_then(|mut stmt| {
      let rows = stmt.query_map(params![user_id], |r| r.get::<_, String>(0))?;
      Ok(rows.flatten().collect())
    })
    .unwrap_or_default();
  let _ = conn.execute("DELETE FROM devices WHERE user_id = ?1", params![user_id]);
  for device_id in device_ids {
    state.disconnect_device(user_id, &device_id);
  }
}

async fn disable_team_member_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(member_id): Path<String>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_admin(&authed) {
    return resp;
  }
  if member_id.trim() == authed.user_id {
    return json_error(StatusCode::BAD_REQUEST, "cannot_disable_self", "不能停用自己的账号");
  }
  let scope = authed.scope().to_string();
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let Some((target_id, username, role, _disabled)) =
    load_team_member(&conn, &scope, member_id.trim())
  else {
    return json_error(StatusCode::NOT_FOUND, "member_not_found", "未找到该团队成员");
  };
  if role == "admin" {
    let other_admins: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM users WHERE (team_id = ?1 OR id = ?1) AND id != ?2 \
         AND COALESCE(NULLIF(TRIM(role), ''), 'admin') = 'admin' AND COALESCE(disabled, 0) = 0",
        params![scope, target_id],
        |r| r.get(0),
      )
      .unwrap_or(0);
    if other_admins == 0 {
      return json_error(
        StatusCode::BAD_REQUEST,
        "last_admin",
        "至少保留一名启用的管理员",
      );
    }
  }
  if conn
    .execute(
      "UPDATE users SET disabled = 1 WHERE id = ?1",
      params![target_id],
    )
    .is_err()
  {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_write", "停用成员失败");
  }
  disconnect_user_devices(&state, &conn, &target_id);
  Json(json!({ "ok": true, "id": target_id, "username": username, "disabled": true }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetTeamMemberPasswordReq {
  password: String,
}

async fn reset_team_member_password_handler(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(member_id): Path<String>,
  Json(req): Json<ResetTeamMemberPasswordReq>,
) -> Response {
  let authed = match authenticate_request(&state, &headers, None) {
    Ok(a) => a,
    Err(resp) => return resp,
  };
  if let Err(resp) = require_admin(&authed) {
    return resp;
  }
  let password = match validate_password(&req.password) {
    Ok(p) => p.to_string(),
    Err(resp) => return resp,
  };
  let scope = authed.scope().to_string();
  let conn = match state.db.lock() {
    Ok(c) => c,
    Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_lock", "服务繁忙"),
  };
  let Some((target_id, username, _role, _disabled)) =
    load_team_member(&conn, &scope, member_id.trim())
  else {
    return json_error(StatusCode::NOT_FOUND, "member_not_found", "未找到该团队成员");
  };
  let pwd_hash = hash_password(&password);
  if conn
    .execute(
      "UPDATE users SET password_hash = ?1 WHERE id = ?2",
      params![pwd_hash, target_id],
    )
    .is_err()
  {
    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "db_write", "重置密码失败");
  }
  // Force re-login everywhere with the new password.
  disconnect_user_devices(&state, &conn, &target_id);
  Json(json!({ "ok": true, "id": target_id, "username": username })).into_response()
}
