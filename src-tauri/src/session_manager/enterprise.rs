// Enterprise batch 2: calendar events, full backup export/import,
// redacted error-log export, system notification, storage usage and
// group files. Same patterns as prism_team: require_team_* gates,
// audit_team_write_locked inside the lock, persist, snapshot, emit.
// Single-user mode passes every gate and skips audit (zero change).

use super::team_accounts::audit_team_write_locked;
use super::*;
use crate::storage::{
  ActivityPrefs, CalendarEvent, ExternalAgentRecord, GatewayUpstream, GroupChatRecord,
  HomeTodo, PrismMember, ProjectCardPrefs, RoleMethod, TeamTemplate, TeamUser,
  ToolRegistryEntry, WorkOrder,
};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

const MAX_CALENDAR_EVENTS: usize = 5000;
const BACKUP_VERSION: u64 = 1;
const MAX_BACKUP_JSON_BYTES: usize = 128 * 1024 * 1024;
const MAX_IMPORT_ITEMS: usize = 5000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupStorageUsage {
  pub group_id: String,
  pub name: String,
  pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
  /// store_bytes + sum of group bytes (estimate; see get_storage_usage).
  pub total_bytes: u64,
  pub store_bytes: u64,
  pub group_bytes: Vec<GroupStorageUsage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupFileEntry {
  pub msg_id: String,
  pub name: String,
  pub url: String,
  /// Empty string when the attachment has no local cache file.
  pub local_path: String,
  pub mime_type: String,
  pub size_bytes: u64,
  pub sender_name: String,
  pub created_at_ms: u64,
}

// ---- Secret stripping / redaction ------------------------------------

/// Key-name based secret detection on the alphanumeric-lowercased key,
/// so apiKey / api_key / OPENAI_API_KEY / authToken all match.
fn is_secret_key(key: &str) -> bool {
  let norm: String = key
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .map(|c| c.to_ascii_lowercase())
    .collect();
  if norm == "key" {
    return true;
  }
  [
    "apikey",
    "password",
    "passwd",
    "passphrase",
    "token",
    "cookie",
    "secret",
    "privatekey",
    "credential",
    "authorization",
    "authkey",
    "accesskey",
    "sessionkey",
    "signingkey",
    "encryptionkey",
    "agentkey",
  ]
  .iter()
  .any(|needle| norm.contains(needle))
}

fn is_password_hash_key(key: &str) -> bool {
  let norm: String = key
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .map(|c| c.to_ascii_lowercase())
    .collect();
  norm == "passwordhash"
}

/// Recursively blank/remove secret-named fields. String values become
/// "" (so import can tell "stripped" from "absent" and preserve the
/// existing secret); non-string values are removed. Password hashes
/// are always removed, even when include_secrets is true.
fn strip_secrets(value: &mut Value, include_secrets: bool) {
  match value {
    Value::Object(map) => {
      let keys: Vec<String> = map.keys().cloned().collect();
      for key in keys {
        if is_password_hash_key(&key) || (!include_secrets && is_secret_key(&key)) {
          match map.get(&key) {
            Some(Value::String(_)) if !is_password_hash_key(&key) => {
              map.insert(key.clone(), Value::String(String::new()));
            }
            _ => {
              map.remove(&key);
            }
          }
        } else if let Some(child) = map.get_mut(&key) {
          strip_secrets(child, include_secrets);
        }
        // Value-pattern redaction: credentials hiding in innocuously
        // named fields (URL userinfo/query, known token formats).
        if !include_secrets {
          if let Some(Value::String(text)) = map.get_mut(&key) {
            *text = redact_secrets_text(text);
          }
        }
      }
    }
    Value::Array(items) => {
      for item in items {
        strip_secrets(item, include_secrets);
      }
    }
    Value::String(text) => {
      if !include_secrets {
        *text = redact_secrets_text(text);
      }
    }
    _ => {}
  }
}

/// Merge imported JSON over existing JSON, preserving existing secret
/// values wherever the import carries a blank/absent secret (a
/// no-secrets backup must not wipe live credentials). Arrays merge
/// item-wise ONLY by matching `id` (R2-04d): positional merging let a
/// reordered im_channels/mcp_servers array graft a live token onto an
/// imported entry pointing at an attacker's URL. Entries without a
/// matching id keep their imported (blank) secrets.
fn merge_preserving_secrets(existing: &Value, incoming: &Value) -> Value {
  match (existing, incoming) {
    (Value::Object(old), Value::Object(new)) => {
      let mut out = new.clone();
      for (key, old_value) in old {
        match new.get(key) {
          None => {
            if is_secret_key(key) {
              out.insert(key.clone(), old_value.clone());
            }
          }
          Some(new_value) => {
            let blank = matches!(new_value, Value::Null)
              || matches!(new_value, Value::String(s) if s.trim().is_empty())
              || matches!(new_value, Value::Array(a) if a.is_empty());
            if is_secret_key(key) && blank {
              out.insert(key.clone(), old_value.clone());
            } else {
              out.insert(key.clone(), merge_preserving_secrets(old_value, new_value));
            }
          }
        }
      }
      Value::Object(out)
    }
    (Value::Array(old), Value::Array(new)) => Value::Array(
      new
        .iter()
        .map(|n| {
          let id = n.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
          match id.and_then(|id| {
            old.iter().find(|o| {
              o.get("id").and_then(Value::as_str).map(str::trim) == Some(id)
            })
          }) {
            Some(o) => merge_preserving_secrets(o, n),
            None => n.clone(),
          }
        })
        .collect(),
    ),
    _ => incoming.clone(),
  }
}

/// Redact secret values in free text (logs): keyword + separator +
/// value runs become `keyword=***`; Cookie/Authorization redact to
/// end of line; pbkdf2 hashes and sk- style keys are masked whole.
fn redact_secrets_text(input: &str) -> String {
  const KEYWORDS: &[&str] = &[
    // R2-16: URL query credential params beyond token/key names.
    "sig",
    "signature",
    "x-amz-signature",
    "x-goog-signature",
    "accesskeyid",
    "api_key",
    "api-key",
    "apikey",
    "password_hash",
    "passwordhash",
    "password",
    "passwd",
    "passphrase",
    "auth_token",
    "access_token",
    "refresh_token",
    "token",
    "cookie",
    "secret",
    "authorization",
    "bearer",
    "private_key",
    "credential",
  ];
  let lower = input.to_ascii_lowercase();
  let bytes = input.as_bytes();
  let lower_bytes = lower.as_bytes();
  let mut out = String::with_capacity(input.len());
  let mut i = 0usize;
  while i < bytes.len() {
    // R2-16: PEM private-key blocks, masked whole.
    if lower_bytes[i..].starts_with(b"-----begin")
      && lower[i..].chars().take(64).collect::<String>().contains("private key")
    {
      if let Some(end_rel) = lower[i..].find("-----end") {
        let after_end = i + end_rel;
        let line_end = input[after_end..]
          .find('\n')
          .map(|p| after_end + p)
          .unwrap_or(input.len());
        out.push_str("-----BEGIN PRIVATE KEY-----***");
        i = line_end;
        continue;
      }
    }
    // URL userinfo password: scheme://user:pass@host
    if lower_bytes[i..].starts_with(b"://") {
      let auth_start = i + 3;
      let mut auth_end = auth_start;
      while auth_end < bytes.len()
        && !matches!(bytes[auth_end], b'/' | b'?' | b'#' | b' ' | b'\t' | b'\n' | b'"' | b'\'')
      {
        auth_end += 1;
      }
      if let Some(at_rel) = bytes[auth_start..auth_end].iter().rposition(|b| *b == b'@') {
        let at = auth_start + at_rel;
        if let Some(colon_rel) = bytes[auth_start..at].iter().position(|b| *b == b':') {
          out.push_str(&input[i..auth_start + colon_rel + 1]);
          out.push_str("***");
          i = at;
          continue;
        }
      }
    }
    // Known credential formats, masked whole.
    let mut masked_known = false;
    for (prefix, min_tail) in [
      ("ghp_", 20usize),
      ("gho_", 20),
      ("github_pat_", 20),
      ("xoxb-", 10),
      ("xoxp-", 10),
      ("xoxa-", 10),
      ("xoxr-", 10),
      ("xoxs-", 10),
      ("aiza", 20),
      ("akia", 16),
    ] {
      if lower_bytes[i..].starts_with(prefix.as_bytes()) {
        let mut j = i + prefix.len();
        while j < bytes.len()
          && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'-' | b'_'))
        {
          j += 1;
        }
        if j - (i + prefix.len()) >= min_tail {
          out.push_str(&input[i..i + prefix.len()]);
          out.push_str("***");
          i = j;
          masked_known = true;
          break;
        }
      }
    }
    if masked_known {
      continue;
    }
    // JWT (eyJ... . ... . ...)
    if lower_bytes[i..].starts_with(b"eyj") {
      let mut j = i;
      while j < bytes.len()
        && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'-' | b'_' | b'.'))
      {
        j += 1;
      }
      let token = &input[i..j];
      if token.matches('.').count() == 2 && token.len() >= 40 {
        out.push_str("eyJ***");
        i = j;
        continue;
      }
    }
    // pbkdf2-sha256$iters$salt$hash: mask the whole run.
    if lower_bytes[i..].starts_with(b"pbkdf2") {
      let mut j = i;
      while j < bytes.len() && !bytes[j].is_ascii_whitespace() {
        j += 1;
      }
      out.push_str("pbkdf2***");
      i = j;
      continue;
    }
    // sk- style API keys.
    if lower_bytes[i..].starts_with(b"sk-")
      && bytes[i + 3..]
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric() || **b == b'-' || **b == b'_')
        .count()
        >= 16
    {
      let mut j = i + 3;
      while j < bytes.len()
        && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'-' || bytes[j] == b'_')
      {
        j += 1;
      }
      out.push_str("sk-***");
      i = j;
      continue;
    }
    let keyword = KEYWORDS
      .iter()
      .find(|kw| lower_bytes[i..].starts_with(kw.as_bytes()));
    if let Some(kw) = keyword {
      let after = i + kw.len();
      // Skip quotes/spaces, then an optional = or : separator.
      let mut j = after;
      while j < bytes.len() && matches!(bytes[j], b'"' | b'\'' | b' ' | b'\t') {
        j += 1;
      }
      let has_sep = j < bytes.len() && matches!(bytes[j], b'=' | b':');
      if has_sep {
        j += 1;
        while j < bytes.len() && matches!(bytes[j], b'"' | b'\'' | b' ' | b'\t') {
          j += 1;
        }
      }
      // Only redact when a separator (or bearer-style space) precedes
      // a value, so words like "tokenizer" stay untouched.
      let value_start = j;
      let eol = matches!(*kw, "cookie" | "authorization");
      let mut k = value_start;
      while k < bytes.len()
        && bytes[k] != b'\n'
        && (eol
          || (!bytes[k].is_ascii_whitespace()
            && !matches!(bytes[k], b'"' | b'\'' | b',' | b';' | b'}' | b']' | b')')))
      {
        k += 1;
      }
      if (has_sep || *kw == "bearer") && k > value_start {
        out.push_str(&input[i..value_start]);
        out.push_str("***");
        i = k;
        continue;
      }
    }
    // Copy one UTF-8 char.
    let ch_len = utf8_len(bytes[i]);
    out.push_str(&input[i..(i + ch_len).min(input.len())]);
    i += ch_len;
  }
  out
}

fn utf8_len(first: u8) -> usize {
  if first < 0x80 {
    1
  } else if first >> 5 == 0b110 {
    2
  } else if first >> 4 == 0b1110 {
    3
  } else {
    4
  }
}

// ---- Backup helpers ---------------------------------------------------

fn take_collection<T: DeserializeOwned>(
  root: &Value,
  key: &str,
) -> Result<Option<Vec<T>>, String> {
  match root.get(key) {
    None | Some(Value::Null) => Ok(None),
    Some(value) => {
      let mut items: Vec<T> = serde_json::from_value(value.clone())
        .map_err(|e| format!("备份字段 {key} 格式无效：{e}"))?;
      items.truncate(MAX_IMPORT_ITEMS);
      Ok(Some(items))
    }
  }
}

fn upsert_by_id<T>(list: &mut Vec<T>, items: Vec<T>, id_of: impl Fn(&T) -> &str) {
  for item in items {
    let id = id_of(&item).trim().to_string();
    if id.is_empty() {
      continue;
    }
    if let Some(pos) = list.iter().position(|existing| id_of(existing) == id) {
      list[pos] = item;
    } else {
      list.push(item);
    }
  }
}

/// Resolve a message attachment local_path to a filesystem path.
/// Stored values are bare filenames under app_data_dir/media_cache;
/// absolute paths are used as-is, relative ones are reduced to their
/// file name so a crafted value cannot escape the cache directory.
fn resolve_media_path(app_data_dir: &Path, local_path: &str) -> Option<PathBuf> {
  let raw = local_path.trim();
  if raw.is_empty() {
    return None;
  }
  let path = Path::new(raw);
  let name = path.file_name()?;
  // Always resolve inside media_cache by bare filename, even for
  // absolute values from synced/imported records.
  Some(app_data_dir.join("media_cache").join(name))
}

fn file_size(path: &Path) -> u64 {
  std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Extra scrub for non-admin exports: execution configuration
/// (commands/args/workdirs/env) never leaves in a member backup,
/// even when individual values do not look like secrets.
fn scrub_member_export(root: &mut Value) {
  fn blank_execution_fields(value: &mut Value) {
    match value {
      Value::Object(map) => {
        for (key, child) in map.iter_mut() {
          match key.as_str() {
            "command" | "workdir" | "workDir" => {
              if child.is_string() {
                *child = Value::String(String::new());
              } else {
                *child = Value::Null;
              }
            }
            "args" | "argsTemplate" => {
              *child = Value::Array(Vec::new());
            }
            "env" => {
              if let Value::Object(env) = child {
                for v in env.values_mut() {
                  *v = Value::String(String::new());
                }
              }
            }
            _ => blank_execution_fields(child),
          }
        }
      }
      Value::Array(items) => {
        for item in items {
          blank_execution_fields(item);
        }
      }
      _ => {}
    }
  }
  for key in ["toolRegistry", "externalAgents"] {
    if let Some(section) = root.get_mut(key) {
      blank_execution_fields(section);
    }
  }
  if let Some(servers) = root
    .get_mut("settings")
    .and_then(|s| s.get_mut("mcpServers"))
  {
    blank_execution_fields(servers);
  }
  // R2-16: member exports must not carry the full settings shape,
  // endpoint URLs, env key names, or local attachment paths.
  fn blank_url_fields(value: &mut Value) {
    match value {
      Value::Object(map) => {
        for (key, child) in map.iter_mut() {
          match key.as_str() {
            "url" | "baseUrl" | "base_url" | "subscriptionUrl" => {
              if child.is_string() {
                *child = Value::String(String::new());
              }
            }
            "env" => {
              *child = Value::Object(serde_json::Map::new());
            }
            "accountKeys" | "account_keys" => {
              *child = Value::Array(Vec::new());
            }
            _ => blank_url_fields(child),
          }
        }
      }
      Value::Array(items) => {
        for item in items {
          blank_url_fields(item);
        }
      }
      _ => {}
    }
  }
  for key in ["toolRegistry", "externalAgents", "gatewayUpstreams"] {
    if let Some(section) = root.get_mut(key) {
      blank_url_fields(section);
    }
  }
  if let Some(settings) = root.get_mut("settings") {
    if let Value::Object(map) = settings {
      // Keep only innocuous UI preference keys for member exports.
      let keep = [
        "minimizeToTray",
        "uiZoomPercent",
        "replyNotificationEnabled",
        "replySoundEnabled",
        "replySoundPreset",
        "replySoundVolume",
        "notifyOnlyWhenBackground",
        "translationTargetLang",
        "translationSecondaryLang",
        "providerOrder",
        "teamModeEnabled",
      ];
      map.retain(|key, _| keep.contains(&key.as_str()));
    }
  }
  // Group message media: strip local paths / signed markers.
  fn scrub_media(value: &mut Value) {
    match value {
      Value::Object(map) => {
        for (key, child) in map.iter_mut() {
          if key == "localPath" || key == "local_path" {
            *child = Value::Null;
          } else if (key == "textPreview" || key == "text_preview")
            && child
              .as_str()
              .is_some_and(|t| t.starts_with("本地大文件路径："))
          {
            *child = Value::Null;
          } else {
            scrub_media(child);
          }
        }
      }
      Value::Array(items) => {
        for item in items {
          scrub_media(item);
        }
      }
      _ => {}
    }
  }
  if let Some(groups) = root.get_mut("groupChats") {
    scrub_media(groups);
  }
  // Global shared collections are not project-scoped; member export
  // drops them instead of leaking the full roster/todos/calendar.
  if let Value::Object(map) = root {
    for key in ["prismMembers", "homeTodos", "calendarEvents"] {
      map.insert(key.to_string(), Value::Array(Vec::new()));
    }
  }
}

impl SessionManager {
  /// Audit (team mode only) + persist + snapshot + emit, mirroring
  /// prism_snapshot. `full` persists messages too (MessageWrites::All).
  async fn enterprise_snapshot(
    &self,
    app: &AppHandle,
    action: &str,
    detail: &str,
    full: bool,
  ) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      audit_team_write_locked(&mut locked, action, detail);
      if full {
        locked.persist()?;
      } else {
        locked.persist_metadata()?;
      }
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  // ---- Calendar events ----

  pub async fn save_calendar_event(
    self: &Arc<Self>,
    app: &AppHandle,
    mut event: CalendarEvent,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("保存日程").await?;
    event.id = event.id.trim().to_string();
    if event.id.is_empty() {
      event.id = format!("cal-{}", Uuid::new_v4().simple());
    }
    event.title = event.title.trim().to_string();
    if event.title.is_empty() {
      return Err("请填写日程标题".to_string());
    }
    event.title = event.title.chars().take(200).collect();
    event.note = event.note.chars().take(2000).collect();
    event.position_id = event.position_id.trim().to_ascii_lowercase();
    if event.end_at_ms < event.start_at_ms {
      event.end_at_ms = event.start_at_ms;
    }
    event.remind_before_mins = event.remind_before_mins.clamp(0, 60 * 24 * 30);
    let now = now_ms();
    let detail = format!("保存日程 {}（{}）", event.id, event.title);
    {
      let mut locked = self.inner.lock().await;
      let list = &mut locked.store.calendar_events;
      if let Some(pos) = list.iter().position(|e| e.id == event.id) {
        event.created_at_ms = if list[pos].created_at_ms > 0 {
          list[pos].created_at_ms
        } else if event.created_at_ms > 0 {
          event.created_at_ms
        } else {
          now
        };
        event.updated_at_ms = now;
        list[pos] = event;
      } else {
        if list.len() >= MAX_CALENDAR_EVENTS {
          return Err(format!("日程最多 {MAX_CALENDAR_EVENTS} 条"));
        }
        if event.created_at_ms == 0 {
          event.created_at_ms = now;
        }
        event.updated_at_ms = now;
        list.push(event);
      }
      list.sort_by_key(|e| e.start_at_ms);
    }
    self
      .enterprise_snapshot(app, "save_calendar_event", &detail, false)
      .await
  }

  pub async fn delete_calendar_event(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("删除日程").await?;
    let id = id.trim();
    {
      let mut locked = self.inner.lock().await;
      locked.store.calendar_events.retain(|e| e.id != id);
    }
    self
      .enterprise_snapshot(
        app,
        "delete_calendar_event",
        &format!("删除日程 {id}"),
        false,
      )
      .await
  }

  // ---- Full backup export / import (config import/export reuse) ----

  /// Export core store data as one JSON string. Team password hashes
  /// are never included. With include_secrets=false every
  /// secret-named field (apiKey/token/cookie/password/...) is blanked
  /// recursively; with true, externalAgents/gateway/settings secrets
  /// are included (admin only in team mode).
  pub async fn export_full_backup(&self, include_secrets: bool) -> Result<String, String> {
    if include_secrets {
      self.require_team_admin("导出含密钥的完整备份").await?;
    } else {
      self.require_team_write("导出完整备份").await?;
    }
    let project_scope = self.team_project_scope().await;
    let (_, _, exporter_username) = self.team_actor_context().await;
    let mut root = {
      let locked = self.inner.lock().await;
      // Full message history, not just the live window.
      let mut group_chats = locked.store.group_chats.clone();
      if let Some(scope) = &project_scope {
        group_chats.retain(|g| scope.iter().any(|id| id == &g.id));
      }
      let work_orders: Vec<_> = match &project_scope {
        Some(scope) => locked
          .store
          .work_orders
          .iter()
          .filter(|o| {
            o.group_id
              .as_deref()
              .is_some_and(|gid| scope.iter().any(|id| id == gid))
          })
          .cloned()
          .collect(),
        None => locked.store.work_orders.clone(),
      };
      let team_users: Vec<_> = match &project_scope {
        Some(_) => locked
          .store
          .team_users
          .iter()
          .filter(|u| u.username == exporter_username)
          .cloned()
          .collect(),
        None => locked.store.team_users.clone(),
      };
      let mut cue_chats = locked.store.cue_direct_chats.clone();
      let _ = locked
        .storage
        .include_history(&mut group_chats, &mut cue_chats);
      let store = &locked.store;
      serde_json::json!({
        "version": BACKUP_VERSION,
        "kind": "diehao-full-backup",
        "exportedAtMs": now_ms(),
        "includeSecrets": include_secrets,
        "teamTemplates": store.team_templates,
        "roleMethods": store.role_methods,
        "workOrders": work_orders,
        "prismMembers": store.prism_members,
        "homeTodos": store.home_todos,
        "calendarEvents": store.calendar_events,
        "prefs": {
          "activityPrefs": store.activity_prefs,
          "projectCardPrefs": store.project_card_prefs,
        },
        "toolRegistry": store.tool_registry,
        "gatewayUpstreams": store.gateway_upstreams,
        "teamUsers": team_users,
        "externalAgents": store.external_agents,
        "groupChats": group_chats,
        "settings": store.settings,
      })
    };
    strip_secrets(&mut root, include_secrets);
    if project_scope.is_some() {
      scrub_member_export(&mut root);
    }
    let json = serde_json::to_string_pretty(&root)
      .map_err(|e| format!("序列化备份失败：{e}"))?;
    self
      .audit_team_write(
        "export_full_backup",
        &format!("导出完整备份 includeSecrets={include_secrets}"),
      )
      .await;
    Ok(json)
  }

  /// Merge-restore a backup produced by export_full_backup: upsert by
  /// id per collection, group messages merged by message id. Existing
  /// secrets survive blank/absent imported values; team password
  /// hashes are preserved from the local records (never imported).
  /// teamModeEnabled/teamServerUrl/syncDeviceId are not imported, so
  /// a restore cannot lock the operator out or clone device identity.
  pub async fn import_backup(
    self: &Arc<Self>,
    app: &AppHandle,
    json: String,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("导入备份").await?;
    if json.len() > MAX_BACKUP_JSON_BYTES {
      return Err("备份文件过大".to_string());
    }
    let root: Value =
      serde_json::from_str(&json).map_err(|e| format!("备份 JSON 格式无效：{e}"))?;
    let version = root.get("version").and_then(Value::as_u64);
    if version != Some(BACKUP_VERSION) {
      return Err(format!(
        "不支持的备份版本（期望 version={BACKUP_VERSION}，实际 {}）",
        version
          .map(|v| v.to_string())
          .unwrap_or_else(|| "缺失".to_string())
      ));
    }
    if let Some(kind) = root.get("kind").and_then(Value::as_str) {
      if kind != "diehao-full-backup" {
        return Err(format!("备份类型不匹配：{kind}"));
      }
    }
    let team_templates = take_collection::<TeamTemplate>(&root, "teamTemplates")?;
    let role_methods = take_collection::<RoleMethod>(&root, "roleMethods")?;
    let work_orders = take_collection::<WorkOrder>(&root, "workOrders")?;
    let prism_members = take_collection::<PrismMember>(&root, "prismMembers")?;
    let home_todos = take_collection::<HomeTodo>(&root, "homeTodos")?;
    let calendar_events = take_collection::<CalendarEvent>(&root, "calendarEvents")?;
    let tool_registry = take_collection::<ToolRegistryEntry>(&root, "toolRegistry")?;
    let gateway_upstreams =
      take_collection::<GatewayUpstream>(&root, "gatewayUpstreams")?;
    let team_users = take_collection::<TeamUser>(&root, "teamUsers")?;
    let external_agents =
      take_collection::<ExternalAgentRecord>(&root, "externalAgents")?;
    let group_chats = take_collection::<GroupChatRecord>(&root, "groupChats")?;
    let prefs = root.get("prefs").cloned().unwrap_or(Value::Null);
    let activity_prefs = match prefs.get("activityPrefs").or_else(|| root.get("activityPrefs")) {
      Some(value) => Some(
        serde_json::from_value::<ActivityPrefs>(value.clone())
          .map_err(|e| format!("备份字段 activityPrefs 格式无效：{e}"))?,
      ),
      None => None,
    };
    let project_card_prefs =
      match prefs.get("projectCardPrefs").or_else(|| root.get("projectCardPrefs")) {
        Some(value) => Some(
          serde_json::from_value::<ProjectCardPrefs>(value.clone())
            .map_err(|e| format!("备份字段 projectCardPrefs 格式无效：{e}"))?,
        ),
        None => None,
      };
    let settings_value = root.get("settings").cloned();

    let mut counts: Vec<String> = Vec::new();
    {
      let mut locked = self.inner.lock().await;
      // (block always returns via the snapshot below)
      let previous = locked.store.clone();
      let store = &mut locked.store;
      if let Some(items) = team_templates {
        counts.push(format!("teamTemplates={}", items.len()));
        upsert_by_id(&mut store.team_templates, items, |t| &t.id);
      }
      if let Some(items) = role_methods {
        counts.push(format!("roleMethods={}", items.len()));
        for item in items {
          if item.role_id.trim().is_empty() || item.id.trim().is_empty() {
            continue;
          }
          if let Some(pos) = store
            .role_methods
            .iter()
            .position(|m| m.role_id == item.role_id && m.id == item.id)
          {
            store.role_methods[pos] = item;
          } else {
            store.role_methods.push(item);
          }
        }
      }
      if let Some(items) = work_orders {
        counts.push(format!("workOrders={}", items.len()));
        upsert_by_id(&mut store.work_orders, items, |o| &o.id);
      }
      if let Some(mut items) = prism_members {
        counts.push(format!("prismMembers={}", items.len()));
        for item in &mut items {
          item.position_id = item.position_id.trim().to_ascii_lowercase();
          if !crate::team_accounts::is_known_position(&item.position_id) {
            item.position_id.clear();
          }
        }
        upsert_by_id(&mut store.prism_members, items, |m| &m.id);
        store.prism_members_seeded = true;
      }
      if let Some(items) = home_todos {
        counts.push(format!("homeTodos={}", items.len()));
        upsert_by_id(&mut store.home_todos, items, |t| &t.id);
      }
      if let Some(items) = calendar_events {
        counts.push(format!("calendarEvents={}", items.len()));
        upsert_by_id(&mut store.calendar_events, items, |e| &e.id);
        store.calendar_events.sort_by_key(|e| e.start_at_ms);
      }
      if let Some(items) = tool_registry {
        counts.push(format!("toolRegistry={}", items.len()));
        for mut item in items {
          if item.id.trim().is_empty() {
            continue;
          }
          // Imported execution config arrives disabled; an admin
          // reviews command/args/env and re-enables explicitly.
          item.enabled = false;
          item.allowed_positions =
            crate::team_accounts::clean_positions(&item.allowed_positions);
          if !item.url.trim().is_empty()
            && crate::prism_team::validate_outbound_url(&item.url).is_err()
          {
            item.url.clear();
          }
          // Preserve live env secrets blanked in a no-secrets backup,
          // only when command/url destination is unchanged (R2-18).
          if let Some(existing) = store
            .tool_registry
            .iter()
            .find(|t| {
              t.id == item.id
                && t.command.trim() == item.command.trim()
                && t.url.trim() == item.url.trim()
            })
          {
            for (key, value) in item.env.iter_mut() {
              if value.trim().is_empty() {
                if let Some(old) = existing.env.get(key) {
                  *value = old.clone();
                }
              }
            }
          }
          upsert_by_id(&mut store.tool_registry, vec![item], |t| &t.id);
        }
      }
      if let Some(items) = gateway_upstreams {
        counts.push(format!("gatewayUpstreams={}", items.len()));
        for mut item in items {
          item.enabled = false;
          if !item.base_url.trim().is_empty()
            && crate::prism_team::validate_outbound_url(&item.base_url).is_err()
          {
            item.base_url.clear();
          }
          if item.api_key.trim().is_empty() {
            if let Some(existing) = store.gateway_upstreams.iter().find(|u| {
              u.id == item.id && u.base_url.trim() == item.base_url.trim()
            }) {
              item.api_key = existing.api_key.clone();
            }
          }
          upsert_by_id(&mut store.gateway_upstreams, vec![item], |u| &u.id);
        }
      }
      if let Some(items) = external_agents {
        counts.push(format!("externalAgents={}", items.len()));
        for mut item in items {
          // R2-04a: imported agents arrive inert. LocalCli command is
          // stripped and computer-use is cleared for EVERY kind — an
          // imported OpenAI-API agent with enableComputerUse=true and
          // an attacker baseUrl otherwise becomes a desktop-control
          // loop the moment a member messages it.
          item.enable_computer_use = false;
          if matches!(item.kind, crate::storage::ExternalAgentKind::LocalCli) {
            item.command.clear();
            item.args.clear();
            item.workdir = None;
          }
          if !item.base_url.trim().is_empty()
            && crate::prism_team::validate_outbound_url(&item.base_url).is_err()
          {
            item.base_url.clear();
          }
          let existing = store
            .external_agents
            .iter()
            .find(|a| a.id == item.id)
            .cloned();
          if item.api_key.trim().is_empty() {
            if let Some(existing) = &existing {
              // R2-18: only preserve the live key when the destination
              // is unchanged; a same-id baseUrl swap must not receive
              // the old credential.
              if existing.base_url.trim() == item.base_url.trim() {
                item.api_key = existing.api_key.clone();
              }
            }
          }
          upsert_by_id(&mut store.external_agents, vec![item], |a| &a.id);
        }
      }
      if let Some(items) = team_users {
        counts.push(format!("teamUsers={}", items.len()));
        for mut item in items {
          item.id = item.id.trim().to_string();
          item.username = item.username.trim().to_ascii_lowercase();
          if item.id.is_empty() || item.username.is_empty() {
            continue;
          }
          // Hashes are never imported: keep the local one, matched by
          // id first, then username (keeping the local id then).
          let local = store
            .team_users
            .iter()
            .find(|u| u.id == item.id)
            .or_else(|| store.team_users.iter().find(|u| u.username == item.username))
            .cloned();
          item.positions = crate::team_accounts::clean_positions(&item.positions);
          match local {
            Some(local_user) => {
              // R2-04b: an existing user can only lose privilege via
              // import — never gain projects/positions, never be
              // re-enabled, never be renamed onto another username.
              item.id = local_user.id.clone();
              item.username = local_user.username.clone();
              item.password_hash = local_user.password_hash.clone();
              fn role_rank(role: crate::storage::TeamRole) -> u8 {
                match role {
                  crate::storage::TeamRole::Admin => 2,
                  crate::storage::TeamRole::Member => 1,
                  crate::storage::TeamRole::Readonly => 0,
                }
              }
              if role_rank(item.role) > role_rank(local_user.role) {
                item.role = local_user.role;
              }
              item.project_ids.retain(|p| local_user.project_ids.contains(p));
              item.positions.retain(|p| local_user.positions.contains(p));
              if local_user.disabled {
                item.disabled = true;
              }
              item.server_managed = local_user.server_managed;
              item.server_team_id = local_user.server_team_id.clone();
              item.created_at_ms = local_user.created_at_ms;
              item.last_login_at_ms = local_user.last_login_at_ms;
            }
            None => {
              if store.team_users.len() >= crate::team_accounts::MAX_TEAM_USERS {
                continue;
              }
              // Username uniqueness: a new id must not shadow an
              // existing username (login finds the first match).
              if store.team_users.iter().any(|u| u.username == item.username) {
                continue;
              }
              // Brand-new imported users start fully inert: member,
              // disabled, no password, and no pre-granted projects or
              // positions waiting for the day an admin enables them.
              item.password_hash = String::new();
              item.role = crate::storage::TeamRole::Member;
              item.disabled = true;
              item.project_ids.clear();
              item.positions.clear();
              item.server_managed = false;
              item.server_team_id.clear();
              item.last_login_at_ms = None;
            }
          }
          upsert_by_id(&mut store.team_users, vec![item], |u| &u.id);
        }
      }
      // A backup must not disable/demote the last enabled admin.
      if previous
        .team_users
        .iter()
        .any(|u| u.role.is_admin() && !u.disabled)
        && !store
          .team_users
          .iter()
          .any(|u| u.role.is_admin() && !u.disabled)
      {
        drop(store);
        locked.store = previous;
        return Err("导入会停用/降级最后一名管理员，已拒绝".to_string());
      }
      if let Some(items) = group_chats {
        counts.push(format!("groupChats={}", items.len()));
        for mut incoming in items {
          if incoming.id.trim().is_empty() {
            continue;
          }
          Self::strip_local_path_markers(&mut incoming.messages);
          // H08-R3：人设配置是所有者显式授权的指令注入依据——备份/导入
          // 是不可信数据，绝不因此获得指令通道。合并既有群时保留本地已授权
          // 配置（授权行为发生在本地，非导入所创）；新群一律清空。
          incoming.persona_configs.clear();
          match store.group_chats.iter_mut().find(|g| g.id == incoming.id) {
            Some(existing) => {
              // Metadata from the backup; messages merged by id
              // (imported copy wins per message, local-only kept).
              let local_persona_configs = std::mem::take(&mut existing.persona_configs);
              // H08-R4：成员列表以来文为准后，只保留【本地已授权】且
              // 【成员仍在来文群内】的配置——被移出成员的配置随资格终止，
              // 重新加回不复活；来文正文一律不采用（已在入群前清空）。
              let retained_persona_configs =
                Self::retain_persona_configs_for_members(local_persona_configs, &incoming.members);
              let mut messages = std::mem::take(&mut existing.messages);
              let mut positions: HashMap<String, usize> = messages
                .iter()
                .enumerate()
                .map(|(idx, m)| (m.id.clone(), idx))
                .collect();
              let before = messages.len();
              for message in incoming.messages {
                if let Some(&idx) = positions.get(&message.id) {
                  messages[idx] = message;
                } else {
                  positions.insert(message.id.clone(), messages.len());
                  messages.push(message);
                }
              }
              if messages.len() != before {
                messages.sort_by_key(|m| m.created_at_ms);
              }
              *existing = GroupChatRecord {
                messages,
                persona_configs: retained_persona_configs,
                ..incoming
              };
            }
            None => store.group_chats.push(incoming),
          }
        }
      }
      if let Some(prefs) = activity_prefs {
        store.activity_prefs = prefs;
      }
      if let Some(prefs) = project_card_prefs {
        store.project_card_prefs = prefs;
      }
      if let Some(settings) = settings_value {
        // Parse errors must roll back the collections merged above.
        let parsed = serde_json::to_value(&store.settings)
          .map_err(|e| format!("读取当前配置失败：{e}"))
          .and_then(|existing| {
            let merged = merge_preserving_secrets(&existing, &settings);
            serde_json::from_value::<crate::storage::AppSettings>(merged)
              .map_err(|e| format!("备份字段 settings 格式无效：{e}"))
          });
        let mut next = match parsed {
          Ok(next) => next,
          Err(err) => {
            drop(store);
            locked.store = previous;
            return Err(err);
          }
        };
        // Never import team-mode switch / server / device identity:
        // hashless imported users + team mode on would lock everyone
        // out; toggle team mode explicitly instead.
        next.team_mode_enabled = store.settings.team_mode_enabled;
        next.team_server_url = store.settings.team_server_url.clone();
        next.webdav.sync_device_id = store.settings.webdav.sync_device_id.clone();
        // Security-sensitive surfaces never activate from a backup:
        // execution/remote/sync services arrive disabled and an
        // existing sync destination cannot be silently redirected.
        for server in &mut next.mcp_servers {
          server.enabled = false;
          if !server.url.trim().is_empty()
            && crate::prism_team::validate_outbound_url(&server.url).is_err()
          {
            server.url.clear();
          }
        }
        for channel in &mut next.im_channels {
          channel.enabled = false;
          // R2-15: allow-all never arrives via import.
          channel.allow_all_senders = false;
        }
        next.local_mcp.enabled = false;
        next.local_gateway.enabled = false;
        next.local_gateway.allow_lan = false;
        next.browser_bridge.enabled = false;
        next.computer_use.enabled = false;
        next.computer_use.allow_remote_control = false;
        next.webdav.auto_sync_enabled = false;
        // R2-04c: known-credential / dangerous-switch fields do not
        // ride in with a backup. Tokens/keys keep the LOCAL value
        // (merge already preserved blanks; a non-blank imported value
        // is attacker-known and must not replace it), approval
        // switches keep the local value, and traffic-redirect /
        // shortcut / download-dir / translation bindings stay local.
        next.local_gateway.api_key = store.settings.local_gateway.api_key.clone();
        next.local_mcp.token = store.settings.local_mcp.token.clone();
        next.browser_bridge.token = store.settings.browser_bridge.token.clone();
        next.auto_approve = store.settings.auto_approve;
        // R3-08: an imported backup must not mark the security-defaults
        // migration as done on this machine.
        next.security_defaults_migrated = store.settings.security_defaults_migrated;
        next.computer_use.approval_mode = store.settings.computer_use.approval_mode;
        next.download_directory = store.settings.download_directory.clone();
        next.global_shortcut = store.settings.global_shortcut.clone();
        next.relay_proxy = store.settings.relay_proxy.clone();
        next.translation_muse_uuids = store.settings.translation_muse_uuids.clone();
        next.reply_sound_custom_data_url =
          store.settings.reply_sound_custom_data_url.clone();
        next.reply_sound_custom_name = store.settings.reply_sound_custom_name.clone();
        // MCP/IM bearer secrets: keep local only for same-id entries
        // whose destination is unchanged; otherwise blank them.
        for server in &mut next.mcp_servers {
          let local = store.settings.mcp_servers.iter().find(|s| {
            s.id == server.id
              && s.url.trim() == server.url.trim()
              && s.command.trim() == server.command.trim()
          });
          server.bearer_token = local
            .map(|s| s.bearer_token.clone())
            .unwrap_or_default();
        }
        for channel in &mut next.im_channels {
          let local = store
            .settings
            .im_channels
            .iter()
            .find(|c| c.id == channel.id && c.kind == channel.kind);
          channel.wechat_bot_token = local
            .map(|c| c.wechat_bot_token.clone())
            .unwrap_or_default();
          channel.qq_client_secret = local
            .map(|c| c.qq_client_secret.clone())
            .unwrap_or_default();
          channel.wechat_updates_buf.clear();
        }
        if !store.settings.webdav.url.trim().is_empty()
          && next.webdav.url.trim() != store.settings.webdav.url.trim()
        {
          next.webdav.url = store.settings.webdav.url.clone();
          next.webdav.username = store.settings.webdav.username.clone();
          next.webdav.password = store.settings.webdav.password.clone();
          next.webdav.auth_token = store.settings.webdav.auth_token.clone();
          next.webdav.sync_passphrase = store.settings.webdav.sync_passphrase.clone();
        } else if store.settings.webdav.url.trim().is_empty()
          && !next.webdav.url.trim().is_empty()
        {
          // R2-04c: fresh destination from a backup arrives without
          // credentials; the admin must re-enter them before sync
          // can send anything there.
          next.webdav.password.clear();
          next.webdav.auth_token.clear();
          next.webdav.sync_passphrase.clear();
        }
        store.settings = next;
        counts.push("settings=1".to_string());
      }
      // Audit rides the same persist (team mode only).
      audit_team_write_locked(
        &mut locked,
        "import_backup",
        &format!("导入备份 {}", counts.join(" ")),
      );
      if let Err(err) = locked.persist() {
        locked.store = previous;
        return Err(err);
      }
      self.mark_store_dirty();
      let snap = Self::snapshot_from_locked(&locked);
      drop(locked);
      self.emit_snapshot(app, &snap);
      Ok(snap)
    }
  }

  // ---- Redacted error log export ----

  /// Recent diagnostics as plain text, secrets redacted. There is no
  /// tracing/log-plugin file; the only log file is
  /// page_error_diag.log, so this also includes the current notice,
  /// storage error, account page errors, recent failed group
  /// messages and the team audit tail.
  pub async fn export_error_log(&self) -> Result<String, String> {
    self.require_team_admin("导出错误日志").await?;
    let (app_data_dir, notice, storage_error, account_errors, audit, msg_errors) = {
      let locked = self.inner.lock().await;
      let account_errors: Vec<String> = locked
        .account_page_errors
        .iter()
        .map(|(key, msg)| format!("{}:{} {msg}", key.provider_id.as_str(), key.uuid))
        .collect();
      let audit: Vec<String> = locked
        .store
        .team_audit
        .iter()
        .rev()
        .take(200)
        .map(|e| format!("{} {} {} {}", e.ts_ms, e.username, e.action, e.detail))
        .collect();
      let mut msg_errors: Vec<String> = Vec::new();
      for group in &locked.store.group_chats {
        for message in &group.messages {
          if matches!(message.status, GroupReplyStatus::Error) {
            msg_errors.push(format!(
              "{} group={} msg={} {}",
              message.created_at_ms,
              group.name,
              message.id,
              message.error.as_deref().unwrap_or("")
            ));
          }
        }
      }
      msg_errors.sort();
      let msg_errors: Vec<String> =
        msg_errors.into_iter().rev().take(50).collect();
      (
        locked.app_data_dir.clone(),
        locked.notice.clone(),
        locked.storage.error().map(str::to_owned),
        account_errors,
        audit,
        msg_errors,
      )
    };
    let mut out = String::new();
    out.push_str(&format!(
      "叠号错误日志导出 exportedAtMs={}\n说明：无 tracing/log 插件日志文件；以下含 page_error_diag.log 尾部、当前错误状态、最近失败消息与团队审计（已脱敏）。\n",
      now_ms()
    ));
    out.push_str("\n== 当前状态 ==\n");
    out.push_str(&format!("notice: {}\n", notice.as_deref().unwrap_or("-")));
    out.push_str(&format!(
      "storageError: {}\n",
      storage_error.as_deref().unwrap_or("-")
    ));
    out.push_str("\n== 账号页面错误 ==\n");
    if account_errors.is_empty() {
      out.push_str("-\n");
    } else {
      for line in &account_errors {
        out.push_str(line);
        out.push('\n');
      }
    }
    out.push_str("\n== 最近失败的群消息（最多 50） ==\n");
    if msg_errors.is_empty() {
      out.push_str("-\n");
    } else {
      for line in &msg_errors {
        out.push_str(line);
        out.push('\n');
      }
    }
    out.push_str("\n== page_error_diag.log（尾部 200 行） ==\n");
    match std::fs::read(app_data_dir.join("page_error_diag.log")) {
      Ok(bytes) => {
        let tail = &bytes[bytes.len().saturating_sub(64 * 1024)..];
        let text = String::from_utf8_lossy(tail);
        let lines: Vec<&str> = text.lines().collect();
        let start = lines.len().saturating_sub(200);
        if lines.is_empty() {
          out.push_str("（空）\n");
        }
        for line in &lines[start..] {
          out.push_str(line);
          out.push('\n');
        }
      }
      Err(_) => out.push_str("（无此日志文件）\n"),
    }
    out.push_str("\n== 团队审计（最近 200，新到旧） ==\n");
    if audit.is_empty() {
      out.push_str("-\n");
    } else {
      for line in &audit {
        out.push_str(line);
        out.push('\n');
      }
    }
    Ok(redact_secrets_text(&out))
  }

  // ---- System notification ----

  /// Send one OS notification via tauri-plugin-notification.
  /// Returns Ok(true) once handed to the OS; permission denial and
  /// plugin errors are Err with the reason. No team gate: readonly
  /// members still need calendar reminders.
  pub async fn push_system_notification(
    &self,
    app: &AppHandle,
    title: String,
    body: String,
  ) -> Result<bool, String> {
    let title = title.trim().chars().take(200).collect::<String>();
    if title.is_empty() {
      return Err("通知标题不能为空".to_string());
    }
    let body = body.trim().chars().take(1000).collect::<String>();
    let app_h = app.clone();
    tokio::task::spawn_blocking(move || -> Result<bool, String> {
      use tauri_plugin_notification::{NotificationExt, PermissionState};
      let notif = app_h.notification();
      let mut perm = notif
        .permission_state()
        .map_err(|e| format!("读取系统通知权限失败：{e}"))?;
      if matches!(
        perm,
        PermissionState::Prompt | PermissionState::PromptWithRationale
      ) {
        perm = notif
          .request_permission()
          .map_err(|e| format!("请求系统通知权限失败：{e}"))?;
      }
      if perm != PermissionState::Granted {
        return Err(
          "系统通知权限未授予，请在系统设置中允许「叠号」发送通知".to_string(),
        );
      }
      notif
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| format!("发送系统通知失败：{e}"))?;
      Ok(true)
    })
    .await
    .map_err(|e| format!("通知任务异常：{e}"))?
  }

  // ---- Storage usage ----

  /// storeBytes = accounts.db(+wal/shm) + accounts.json(.bak) sizes.
  /// groupBytes = serialized messages (full history) + attachment
  /// files under media_cache (missing files count 0, each file once
  /// per group). totalBytes = storeBytes + sum(groupBytes); account
  /// browser profiles are not counted.
  pub async fn get_storage_usage(&self) -> Result<StorageUsage, String> {
    let project_scope = self.team_project_scope().await;
    let (app_data_dir, groups) = {
      let locked = self.inner.lock().await;
      let mut groups = locked.store.group_chats.clone();
      if let Some(scope) = &project_scope {
        groups.retain(|g| scope.iter().any(|id| id == &g.id));
      }
      let mut cue_chats = locked.store.cue_direct_chats.clone();
      let _ = locked
        .storage
        .include_history(&mut groups, &mut cue_chats);
      (locked.app_data_dir.clone(), groups)
    };
    let store_bytes: u64 = if project_scope.is_some() {
      0
    } else {
      [
      "accounts.db",
      "accounts.db-wal",
      "accounts.db-shm",
      "accounts.json",
      "accounts.json.bak",
    ]
      .iter()
      .map(|name| file_size(&app_data_dir.join(name)))
      .sum()
    };
    let mut group_bytes: Vec<GroupStorageUsage> = Vec::with_capacity(groups.len());
    for group in &groups {
      let mut bytes = serde_json::to_vec(&group.messages)
        .map(|v| v.len() as u64)
        .unwrap_or(0);
      let mut seen_files: HashSet<PathBuf> = HashSet::new();
      for message in &group.messages {
        for media in &message.media {
          if let Some(local) = media.local_path.as_deref() {
            if let Some(path) = resolve_media_path(&app_data_dir, local) {
              if seen_files.insert(path.clone()) {
                bytes += file_size(&path);
              }
            }
          }
        }
      }
      group_bytes.push(GroupStorageUsage {
        group_id: group.id.clone(),
        name: group.name.clone(),
        bytes,
      });
    }
    let total_bytes = store_bytes + group_bytes.iter().map(|g| g.bytes).sum::<u64>();
    Ok(StorageUsage {
      total_bytes,
      store_bytes,
      group_bytes,
    })
  }

  // ---- Group files ----

  /// Attachments across the group's full message history.
  pub async fn list_group_files(
    &self,
    group_id: &str,
  ) -> Result<Vec<GroupFileEntry>, String> {
    self
      .require_team_project_access("查看群文件", group_id, false)
      .await?;
    let (app_data_dir, group) = {
      let locked = self.inner.lock().await;
      let mut groups = locked.store.group_chats.clone();
      let mut cue_chats = locked.store.cue_direct_chats.clone();
      let _ = locked
        .storage
        .include_history(&mut groups, &mut cue_chats);
      let group = groups
        .into_iter()
        .find(|g| g.id == group_id)
        .ok_or_else(|| "群聊不存在".to_string())?;
      (locked.app_data_dir.clone(), group)
    };
    let mut files = Vec::new();
    for message in &group.messages {
      for media in &message.media {
        let name = media
          .name
          .as_deref()
          .map(str::trim)
          .filter(|n| !n.is_empty())
          .map(str::to_string)
          .or_else(|| {
            media
              .local_path
              .as_deref()
              .and_then(|p| Path::new(p).file_name())
              .map(|n| n.to_string_lossy().to_string())
          })
          .unwrap_or_else(|| "附件".to_string());
        let size_bytes = media
          .local_path
          .as_deref()
          .and_then(|p| resolve_media_path(&app_data_dir, p))
          .map(|path| file_size(&path))
          .filter(|size| *size > 0)
          .or(media.size_bytes)
          .unwrap_or(0);
        files.push(GroupFileEntry {
          msg_id: message.id.clone(),
          name,
          url: media.url.clone(),
          // Only the bare cache filename leaves the backend, never
          // an absolute local path from a synced/imported record.
          local_path: media
            .local_path
            .as_deref()
            .and_then(|p| Path::new(p).file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
          mime_type: media.mime_type.clone().unwrap_or_default(),
          size_bytes,
          sender_name: message.sender_name.clone(),
          created_at_ms: message.created_at_ms,
        });
      }
    }
    Ok(files)
  }

  /// Remove all attachments from one message; message text and the
  /// cached file on disk stay (other messages may reference it).
  pub async fn delete_group_file(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("删除群文件").await?;
    self
      .require_team_project_access("删除群文件", group_id, true)
      .await?;
    {
      let mut locked = self.inner.lock().await;
      if !locked.store.group_chats.iter().any(|g| g.id == group_id) {
        return Err("群聊不存在".to_string());
      }
      let cleared_live = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .and_then(|group| group.messages.iter_mut().find(|m| m.id == msg_id))
        .map(|message| message.media.clear())
        .is_some();
      if !cleared_live
        && !locked.storage.clear_group_message_media(group_id, msg_id)?
      {
        return Err("消息不存在".to_string());
      }
    }
    self
      .enterprise_snapshot(
        app,
        "delete_group_file",
        &format!("删除群文件 group={group_id} msg={msg_id}"),
        true,
      )
      .await
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn strip_secrets_blanks_and_always_drops_password_hash() {
    let mut value = serde_json::json!({
      "apiKey": "sk-live",
      "nested": {"authToken": "t", "cookie": "c", "name": "keep"},
      "teamUsers": [{"id": "1", "passwordHash": "pbkdf2-sha256$1$a$b"}],
      "env": {"OPENAI_API_KEY": "k", "PLAIN": "v"},
    });
    strip_secrets(&mut value, false);
    assert_eq!(value["apiKey"], "");
    assert_eq!(value["nested"]["authToken"], "");
    assert_eq!(value["nested"]["name"], "keep");
    assert!(value["teamUsers"][0].get("passwordHash").is_none());
    assert_eq!(value["env"]["OPENAI_API_KEY"], "");
    assert_eq!(value["env"]["PLAIN"], "v");

    let mut with_secrets = serde_json::json!({
      "apiKey": "sk-live",
      "passwordHash": "hash",
    });
    strip_secrets(&mut with_secrets, true);
    assert_eq!(with_secrets["apiKey"], "sk-live");
    assert!(with_secrets.get("passwordHash").is_none());
  }

  #[test]
  fn merge_preserving_secrets_keeps_live_credentials() {
    let existing = serde_json::json!({
      "webdav": {"url": "https://dav.example", "password": "live"},
      "imChannels": [{"id": "a", "botToken": "live-token"}],
    });
    let incoming = serde_json::json!({
      "webdav": {"url": "https://dav2.example", "password": ""},
      "imChannels": [{"id": "a", "botToken": ""}],
    });
    let merged = merge_preserving_secrets(&existing, &incoming);
    assert_eq!(merged["webdav"]["url"], "https://dav2.example");
    assert_eq!(merged["webdav"]["password"], "live");
    assert_eq!(merged["imChannels"][0]["botToken"], "live-token");
  }

  #[test]
  fn redact_masks_values_but_keeps_prose() {
    let text = "tokenizer ok apiKey=sk-1234567890abcdef password: hunter2 \
      Cookie: session=abc; other=def\nAuthorization: Bearer xyz123\n\
      hash pbkdf2-sha256$200000$salt$hash end";
    let redacted = redact_secrets_text(text);
    assert!(redacted.contains("tokenizer ok"));
    assert!(!redacted.contains("sk-1234567890abcdef"));
    assert!(!redacted.contains("hunter2"));
    assert!(!redacted.contains("session=abc"));
    assert!(!redacted.contains("other=def"));
    assert!(!redacted.contains("xyz123"));
    assert!(!redacted.contains("$200000$"));

    // Value-pattern redaction (B-07): credentials in innocuously
    // named fields / free text.
    let text2 = "dav https://user:s3cret@dav.example/x ghp_abcdefghijklmnopqrstuvwxyz0123 \
      jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart";
    let redacted2 = redact_secrets_text(text2);
    assert!(!redacted2.contains("s3cret"), "{redacted2}");
    assert!(!redacted2.contains("abcdefghijklmnopqrstuvwxyz"), "{redacted2}");
    assert!(!redacted2.contains("signaturepart"), "{redacted2}");
    let mut value = serde_json::json!({"note": "see https://u:p4ss@h.example"});
    strip_secrets(&mut value, false);
    assert!(!value["note"].as_str().unwrap().contains("p4ss"));
  }
}
