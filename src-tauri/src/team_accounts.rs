// Team accounts （团队账号） pure logic: password hashing, permission
// decisions, audit appending and the snapshot DTOs shared with the
// frontend. Store mutation + command handling lives in
// session_manager::team_accounts; persistence types live in storage.
//
// Modes:
// - Single-user (default, team_mode_enabled = false): no login, the
//   local operator has full rights (Actor::SingleUser).
// - Team mode: writes are gated by the logged-in TeamUser's role.
//   Not logged in yet = read-only snapshot, every gated write denied.

use crate::storage::{now_ms, TeamAuditEntry, TeamRole, TeamUser};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use pbkdf2::pbkdf2_hmac;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

pub const MAX_TEAM_AUDIT_ENTRIES: usize = 1000;
pub const MAX_TEAM_USERS: usize = 200;
const PASSWORD_PBKDF2_ITERS: u32 = 200_000;
/// Upper bound accepted from a stored hash, so a tampered record cannot
/// make login burn unbounded CPU.
const MAX_ACCEPTED_PBKDF2_ITERS: u32 = 2_000_000;

// ---- Password hashing -------------------------------------------------
// Self-describing format: pbkdf2-sha256$<iters>$<salt b64url>$<hash b64url>

pub fn hash_team_password(password: &str) -> String {
  let mut salt = [0u8; 16];
  OsRng.fill_bytes(&mut salt);
  let mut out = [0u8; 32];
  pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, PASSWORD_PBKDF2_ITERS, &mut out);
  format!(
    "pbkdf2-sha256${PASSWORD_PBKDF2_ITERS}${}${}",
    URL_SAFE_NO_PAD.encode(salt),
    URL_SAFE_NO_PAD.encode(out)
  )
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

/// Verify against a stored hash. Empty/malformed hashes (including
/// server-managed shadow records) never verify locally.
pub fn verify_team_password(password: &str, encoded: &str) -> bool {
  let mut parts = encoded.split('$');
  let (Some(scheme), Some(iters_raw), Some(salt_raw), Some(hash_raw), None) = (
    parts.next(),
    parts.next(),
    parts.next(),
    parts.next(),
    parts.next(),
  ) else {
    return false;
  };
  if scheme != "pbkdf2-sha256" {
    return false;
  }
  let Ok(iters) = iters_raw.parse::<u32>() else {
    return false;
  };
  if iters == 0 || iters > MAX_ACCEPTED_PBKDF2_ITERS {
    return false;
  }
  let Ok(salt) = URL_SAFE_NO_PAD.decode(salt_raw) else {
    return false;
  };
  let Ok(expected) = URL_SAFE_NO_PAD.decode(hash_raw) else {
    return false;
  };
  if salt.is_empty() || expected.len() != 32 {
    return false;
  }
  let mut actual = [0u8; 32];
  pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, iters, &mut actual);
  constant_time_eq(&actual, &expected)
}

pub fn validate_team_username(raw: &str) -> Result<String, String> {
  let clean = raw.trim().to_ascii_lowercase();
  if clean.len() < 3 || clean.len() > 64 {
    return Err("用户名需为 3~64 个字符".to_string());
  }
  if !clean
    .bytes()
    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@'))
  {
    return Err("用户名仅支持字母、数字及 . _ - @".to_string());
  }
  Ok(clean)
}

pub fn validate_team_password(raw: &str) -> Result<(), String> {
  if raw.chars().count() < 10 || raw.len() > 256 {
    return Err("密码长度需在 10~256 个字符之间".to_string());
  }
  Ok(())
}

/// Sentinel shown instead of a configured secret in snapshots sent to
/// non-admin team actors. Config-save paths must treat it as "keep the
/// existing value" so a redacted form echo never overwrites a secret.
pub const SECRET_MASK: &str = "••••••••";

pub fn mask_secret(raw: &str) -> String {
  if raw.trim().is_empty() {
    String::new()
  } else {
    SECRET_MASK.to_string()
  }
}

pub fn is_secret_mask(raw: &str) -> bool {
  raw.trim() == SECRET_MASK
}

/// Mask credentials embedded in a URL: userinfo password and common
/// secret query parameters. Non-URL strings pass through unchanged.
pub fn mask_url_credentials(raw: &str) -> String {
  let trimmed = raw.trim();
  let Some(scheme_end) = trimmed.find("://") else {
    return raw.to_string();
  };
  let authority_start = scheme_end + 3;
  let rest = &trimmed[authority_start..];
  let authority_len = rest
    .find(['/', '?', '#'])
    .unwrap_or(rest.len());
  let authority = &rest[..authority_len];
  let mut out = String::with_capacity(trimmed.len());
  out.push_str(&trimmed[..authority_start]);
  match authority.rfind('@') {
    Some(at) => {
      let userinfo = &authority[..at];
      match userinfo.find(':') {
        Some(colon) => {
          out.push_str(&userinfo[..colon]);
          out.push_str(":***");
        }
        None => out.push_str(userinfo),
      }
      out.push('@');
      out.push_str(&authority[at + 1..]);
    }
    None => out.push_str(authority),
  }
  let tail = &rest[authority_len..];
  // Mask secret-looking query values in the tail.
  let mut masked_tail = String::with_capacity(tail.len());
  let mut first = true;
  for part in tail.split('&') {
    if !first {
      masked_tail.push('&');
    }
    first = false;
    match part.split_once('=') {
      Some((key, _value)) => {
        let key_name = key
          .rsplit(['?', '#'])
          .next()
          .unwrap_or(key)
          .to_ascii_lowercase();
        if ["token", "key", "password", "passwd", "secret", "auth", "api_key", "apikey"]
          .iter()
          .any(|needle| key_name.contains(needle))
        {
          masked_tail.push_str(key);
          masked_tail.push_str("=***");
        } else {
          masked_tail.push_str(part);
        }
      }
      None => masked_tail.push_str(part),
    }
  }
  out.push_str(&masked_tail);
  out
}

// ---- Permission decisions (pure) ---------------------------------------

/// Who is acting right now, resolved from settings + session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TeamActor {
  /// Team mode off: local operator, full rights, no login.
  SingleUser,
  /// Team mode on but nobody logged in: snapshot readable, writes denied.
  Anonymous,
  /// Team mode on with a logged-in user of this role.
  Role(TeamRole),
}

pub fn resolve_actor(team_mode_enabled: bool, session_role: Option<TeamRole>) -> TeamActor {
  if !team_mode_enabled {
    TeamActor::SingleUser
  } else {
    match session_role {
      Some(role) => TeamActor::Role(role),
      None => TeamActor::Anonymous,
    }
  }
}

impl TeamActor {
  pub fn is_admin(self) -> bool {
    matches!(self, TeamActor::SingleUser | TeamActor::Role(TeamRole::Admin))
  }

  /// Admin-only surfaces: tool registry save/delete, gateway upstreams,
  /// local gateway config, team templates, role methods, team user admin.
  pub fn can_administer(self) -> bool {
    self.is_admin()
  }

  /// Ordinary team writes (work orders, task cards, running tools):
  /// admin + member; readonly and anonymous are denied.
  pub fn can_write(self) -> bool {
    matches!(
      self,
      TeamActor::SingleUser | TeamActor::Role(TeamRole::Admin) | TeamActor::Role(TeamRole::Member)
    )
  }

  pub fn describe(self) -> &'static str {
    match self {
      TeamActor::SingleUser => "单人模式",
      TeamActor::Anonymous => "团队模式未登录",
      TeamActor::Role(TeamRole::Admin) => "管理员",
      TeamActor::Role(TeamRole::Member) => "成员",
      TeamActor::Role(TeamRole::Readonly) => "只读成员",
    }
  }
}

/// Snapshot project filtering: a logged-in non-admin in team mode is
/// restricted to their projectIds (group-chat ids); anonymous (team
/// mode, nobody logged in) gets an EMPTY filter — never the full set.
/// Single-user and admin are unfiltered.
pub fn project_filter<'a>(
  team_mode_enabled: bool,
  session_user: Option<&'a TeamUser>,
) -> Option<&'a [String]> {
  if !team_mode_enabled {
    return None;
  }
  match session_user {
    Some(user) if user.role.is_admin() => None,
    Some(user) => Some(&user.project_ids),
    None => Some(&[]),
  }
}

// ---- Positions （岗位） ---------------------------------------------------
// Extensible preset table: append entries here as the team grows; ids
// are stable keys shared by TeamUser.positions, tool allowedPositions,
// work-order position and role_methods.role_id (method injection).

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPositionDef {
  pub id: &'static str,
  pub name: &'static str,
  /// Suggested tool-registry ids for this position.
  pub tools: &'static [&'static str],
  /// Work-order types this position typically takes.
  pub order_types: &'static [&'static str],
  /// May approve / close work orders (mark done).
  pub can_approve: bool,
  /// May dispatch work orders to other positions.
  pub can_dispatch: bool,
}

pub const TEAM_POSITIONS: &[TeamPositionDef] = &[
  TeamPositionDef {
    id: "director",
    name: "部门总监",
    tools: &[],
    order_types: &["dispatch", "approval"],
    can_approve: true,
    can_dispatch: true,
  },
  TeamPositionDef {
    id: "reviewer",
    name: "独立主审",
    tools: &[],
    order_types: &["review"],
    can_approve: true,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "copy",
    name: "策略文案",
    tools: &[],
    order_types: &["copywriting"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "growth",
    name: "研究增长",
    tools: &[],
    order_types: &["research", "growth"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "xhs",
    name: "小红书编辑",
    tools: &["dreamina-cli"],
    order_types: &["xiaohongshu"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "visual",
    name: "视觉设计",
    tools: &["dreamina-cli", "dreamina-canvas-cli"],
    order_types: &["visual", "image"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "film",
    name: "影视导演",
    tools: &["dreamina-canvas-cli", "libtv-cli"],
    order_types: &["film", "video"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "edit",
    name: "剪辑与声音",
    tools: &["jianying-mcp", "libtv-cli"],
    order_types: &["editing", "audio"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "product",
    name: "产品体验",
    tools: &[],
    order_types: &["product", "ux"],
    can_approve: false,
    can_dispatch: false,
  },
  // 运营执行：借 super-ops-platform operator/editor 合并（采集运行/
  // 发布执行/评价回复/排程），无发布审批权，发布须总监/管理员批。
  TeamPositionDef {
    id: "ops-executor",
    name: "运营执行",
    tools: &[],
    order_types: &["collect", "publish", "reply", "schedule"],
    can_approve: false,
    can_dispatch: false,
  },
  TeamPositionDef {
    id: "motion",
    name: "动效演示",
    tools: &["libtv-cli", "dreamina-canvas-cli"],
    order_types: &["motion", "demo"],
    can_approve: false,
    can_dispatch: false,
  },
];

pub fn team_positions() -> Vec<TeamPositionDef> {
  TEAM_POSITIONS.to_vec()
}

pub fn is_known_position(id: &str) -> bool {
  TEAM_POSITIONS.iter().any(|p| p.id == id)
}

pub fn position_def(id: &str) -> Option<&'static TeamPositionDef> {
  TEAM_POSITIONS.iter().find(|p| p.id == id)
}

/// Trim/lowercase/dedupe and keep only known position ids.
pub fn clean_positions(raw: &[String]) -> Vec<String> {
  let mut out: Vec<String> = Vec::new();
  for item in raw {
    let clean = item.trim().to_ascii_lowercase();
    if is_known_position(&clean) && !out.contains(&clean) {
      out.push(clean);
    }
  }
  out
}

pub fn has_position(positions: &[String], id: &str) -> bool {
  positions.iter().any(|p| p == id)
}

/// May mark a work order done （审结）: single-user/admin always, else a
/// position with can_approve (director/reviewer). Ordinary members can
/// only advance an order; there is no pending-review status yet.
pub fn can_approve(actor: TeamActor, positions: &[String]) -> bool {
  actor.is_admin()
    || positions
      .iter()
      .any(|id| position_def(id).is_some_and(|def| def.can_approve))
}

/// May dispatch a work order to another position.
pub fn can_dispatch(actor: TeamActor, positions: &[String]) -> bool {
  actor.is_admin()
    || positions
      .iter()
      .any(|id| position_def(id).is_some_and(|def| def.can_dispatch))
}

/// Work-order position match: unassigned orders are open to any writer;
/// assigned orders need the matching position, with admin/single-user
/// and director exempt.
pub fn position_matches(
  actor: TeamActor,
  positions: &[String],
  required: Option<&str>,
) -> bool {
  match required.map(str::trim).filter(|s| !s.is_empty()) {
    None => true,
    Some(required) => {
      actor.is_admin()
        || has_position(positions, "director")
        || has_position(positions, required)
    }
  }
}

/// Tool run position check: empty allowed list = all members; admin /
/// single-user exempt; otherwise any overlap passes.
pub fn tool_position_allowed(
  actor: TeamActor,
  positions: &[String],
  allowed_positions: &[String],
) -> bool {
  allowed_positions.is_empty()
    || actor.is_admin()
    || allowed_positions
      .iter()
      .any(|allowed| has_position(positions, allowed))
}

// ---- Audit --------------------------------------------------------------

pub fn append_team_audit(
  audit: &mut Vec<TeamAuditEntry>,
  username: &str,
  action: &str,
  detail: &str,
) {
  audit.push(TeamAuditEntry {
    id: format!("audit-{}", Uuid::new_v4().simple()),
    ts_ms: now_ms(),
    username: username.trim().chars().take(64).collect(),
    action: action.trim().chars().take(64).collect(),
    detail: detail.trim().chars().take(500).collect(),
  });
  if audit.len() > MAX_TEAM_AUDIT_ENTRIES {
    let excess = audit.len() - MAX_TEAM_AUDIT_ENTRIES;
    audit.drain(..excess);
  }
}

// ---- Snapshot DTOs (contract-fixed camelCase; never carry hashes) ------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamUserSnapshot {
  pub id: String,
  pub username: String,
  pub display_name: String,
  pub role: TeamRole,
  pub disabled: bool,
  pub project_ids: Vec<String>,
  pub positions: Vec<String>,
  pub created_at_ms: u64,
  /// 0 = never logged in.
  pub last_login_at_ms: u64,
}

impl From<&TeamUser> for TeamUserSnapshot {
  fn from(user: &TeamUser) -> Self {
    Self {
      id: user.id.clone(),
      username: user.username.clone(),
      display_name: user.display_name.clone(),
      role: user.role,
      disabled: user.disabled,
      project_ids: user.project_ids.clone(),
      positions: user.positions.clone(),
      created_at_ms: user.created_at_ms,
      last_login_at_ms: user.last_login_at_ms.unwrap_or(0),
    }
  }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSessionSnapshot {
  pub username: String,
  pub display_name: String,
  pub role: TeamRole,
  pub project_ids: Vec<String>,
  pub positions: Vec<String>,
  pub server_team_id: String,
}

impl From<&TeamUser> for TeamSessionSnapshot {
  fn from(user: &TeamUser) -> Self {
    Self {
      username: user.username.clone(),
      display_name: user.display_name.clone(),
      role: user.role,
      project_ids: user.project_ids.clone(),
      positions: user.positions.clone(),
      server_team_id: user.server_team_id.clone(),
    }
  }
}

/// team_save_user input. Empty id = create; empty password on update =
/// keep the existing hash; password is required when creating a local
/// (non-server-managed) user.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamUserInput {
  #[serde(default)]
  pub id: String,
  #[serde(default)]
  pub username: String,
  #[serde(default)]
  pub display_name: String,
  #[serde(default)]
  pub role: TeamRole,
  #[serde(default)]
  pub password: String,
  #[serde(default)]
  pub disabled: bool,
  #[serde(default)]
  pub project_ids: Vec<String>,
  #[serde(default)]
  pub positions: Vec<String>,
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn password_hash_roundtrip_and_rejects_wrong() {
    let hash = hash_team_password("correct horse");
    assert!(hash.starts_with("pbkdf2-sha256$200000$"));
    assert!(verify_team_password("correct horse", &hash));
    assert!(!verify_team_password("wrong horse", &hash));
    assert!(!verify_team_password("correct horse", ""));
    assert!(!verify_team_password("correct horse", "pbkdf2-sha256$99999999$AA$AA"));
    assert!(!verify_team_password("correct horse", "v1$AA$AA"));
  }

  #[test]
  fn actor_permissions() {
    assert!(resolve_actor(false, None).can_administer());
    assert!(resolve_actor(false, None).can_write());
    assert!(!resolve_actor(true, None).can_administer());
    assert!(!resolve_actor(true, None).can_write());
    assert!(resolve_actor(true, Some(TeamRole::Admin)).can_administer());
    assert!(!resolve_actor(true, Some(TeamRole::Member)).can_administer());
    assert!(resolve_actor(true, Some(TeamRole::Member)).can_write());
    assert!(!resolve_actor(true, Some(TeamRole::Readonly)).can_write());
  }

  #[test]
  fn anonymous_project_filter_is_empty_not_unfiltered() {
    assert_eq!(project_filter(true, None), Some(&[][..]));
    assert_eq!(project_filter(false, None), None);
  }

  #[test]
  fn url_credentials_are_masked() {
    assert_eq!(
      mask_url_credentials("https://user:p%40ss@dav.example/path?token=abc&x=1"),
      "https://user:***@dav.example/path?token=***&x=1"
    );
    assert_eq!(mask_url_credentials("not a url"), "not a url");
    assert_eq!(mask_secret("sk-live"), SECRET_MASK);
    assert_eq!(mask_secret(""), "");
  }

  #[test]
  fn audit_is_capped() {
    let mut audit = Vec::new();
    for i in 0..(MAX_TEAM_AUDIT_ENTRIES + 5) {
      append_team_audit(&mut audit, "admin", "test", &i.to_string());
    }
    assert_eq!(audit.len(), MAX_TEAM_AUDIT_ENTRIES);
    assert_eq!(audit[0].detail, "5");
  }
}
