// Team account commands （团队账号）: login/logout, user administration,
// team-mode switch and audit export, plus the permission gates used by
// prism_team write paths. Pure logic (hashing/permissions/audit) lives
// in crate::team_accounts.
//
// Bootstrap rule (avoids the create-admin deadlock): in SINGLE-USER
// mode only, while there are no team users at all, the first created
// user is allowed without a session and is forced to admin. That lets
// the operator create the admin, then switch team mode on. Once team
// mode is enabled (local or server-backed) an unauthenticated local
// bootstrap is refused: with a team server configured the first admin
// must come from the server login, otherwise a passer-by could claim
// local admin while the server is unreachable (B-03).
//
// Server mode: when settings.team_server_url is set, team_login first
// verifies against POST /v1/auth/login on that server and builds the
// local session from the returned role/teamId, creating a shadow
// member record (empty password hash, server_managed) when needed.
// Only a transport-level failure falls back to local verification
// (audited); a reachable server rejecting credentials does not.

use super::*;
use crate::storage::{TeamRole, TeamUser};
use crate::team_accounts::{
  append_team_audit, clean_positions, hash_team_password, is_known_position, resolve_actor,
  validate_team_password, validate_team_username, verify_team_password, TeamActor,
  TeamUserInput, MAX_TEAM_USERS,
};

pub(super) fn session_user(locked: &InnerState) -> Option<&TeamUser> {
  let id = locked.current_team_user_id.as_deref()?;
  locked
    .store
    .team_users
    .iter()
    .find(|u| u.id == id && !u.disabled)
}

fn actor_of(locked: &InnerState) -> TeamActor {
  resolve_actor(
    locked.store.settings.team_mode_enabled,
    session_user(locked).map(|u| u.role),
  )
}

/// Locked-state actor checks shared by sibling modules (group_chat,
/// accounts_proxy, media_cache) that already hold the inner lock.
pub(crate) fn locked_actor(locked: &InnerState) -> TeamActor {
  actor_of(locked)
}

pub(crate) fn locked_actor_key(locked: &InnerState) -> String {
  match session_user(locked) {
    Some(user) => format!("team:{}", user.id),
    None if locked.store.settings.team_mode_enabled => "anonymous".to_string(),
    None => "local-operator".to_string(),
  }
}

pub(super) fn actor_username(locked: &InnerState) -> String {
  match session_user(locked) {
    Some(user) => user.username.clone(),
    None if locked.store.settings.team_mode_enabled => "anonymous".to_string(),
    None => "local-operator".to_string(),
  }
}

/// Append a success audit entry while the caller already holds the
/// lock (so it rides the caller's persist + snapshot). Returns false
/// in single-user mode, where write auditing is skipped entirely.
pub(crate) fn audit_team_write_locked(
  locked: &mut InnerState,
  action: &str,
  detail: &str,
) -> bool {
  if !locked.store.settings.team_mode_enabled {
    return false;
  }
  let username = actor_username(locked);
  // R2-14: collapse identical success entries within 5s so a member
  // spamming one write cannot evict older audit evidence.
  let now = now_ms();
  let duplicate = locked.store.team_audit.iter().rev().take(200).any(|e| {
    e.username == username
      && e.action == action
      && e.detail == detail.trim().chars().take(500).collect::<String>()
      && now.saturating_sub(e.ts_ms) < 5_000
  });
  if !duplicate {
    append_team_audit(&mut locked.store.team_audit, &username, action, detail);
  }
  true
}

/// Append a denial audit entry, collapsing repeats of the same
/// denial within a minute so a probing client cannot flood the
/// capped audit log and evict older evidence.
fn append_denied_audit(locked: &mut InnerState, username: &str, detail: &str) {
  // R2-14: aggregate repeats of the same (user, detail) denial within
  // a minute anywhere in the recent tail — alternating two denied
  // commands must not flood the capped audit log and evict evidence.
  let now = now_ms();
  let username: String = username.chars().take(64).collect();
  let duplicate = locked
    .store
    .team_audit
    .iter()
    .rev()
    .take(200)
    .any(|entry| {
      entry.action == "denied"
        && entry.username == username
        && entry.detail == detail
        && now.saturating_sub(entry.ts_ms) < 60_000
    });
  if duplicate {
    return;
  }
  append_team_audit(&mut locked.store.team_audit, &username, "denied", detail);
}

fn clean_project_ids(raw: &[String]) -> Vec<String> {
  let mut seen = HashSet::new();
  raw
    .iter()
    .map(|id| id.trim().to_string())
    .filter(|id| !id.is_empty() && seen.insert(id.clone()))
    .collect()
}

impl SessionManager {
  async fn team_snapshot(&self, app: &AppHandle) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      locked.persist_metadata()?;
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  /// Admin gate for prism_team write paths. Denials are audited.
  pub(crate) async fn require_team_admin(&self, action: &str) -> Result<(), String> {
    let mut locked = self.inner.lock().await;
    let actor = actor_of(&locked);
    if actor.can_administer() {
      return Ok(());
    }
    let username = actor_username(&locked);
    append_denied_audit(
      &mut locked,
      &username,
      &format!("{action}：{}无权执行（需管理员）", actor.describe()),
    );
    let _ = locked.persist_metadata();
    Err(denied_message(actor, action, "需管理员权限"))
  }

  /// Member-or-admin gate (readonly / anonymous denied). Audited.
  pub(crate) async fn require_team_write(&self, action: &str) -> Result<(), String> {
    let mut locked = self.inner.lock().await;
    let actor = actor_of(&locked);
    if actor.can_write() {
      return Ok(());
    }
    let username = actor_username(&locked);
    append_denied_audit(
      &mut locked,
      &username,
      &format!("{action}：{}无权执行（只读/未登录）", actor.describe()),
    );
    let _ = locked.persist_metadata();
    Err(denied_message(actor, action, "只读成员不可写"))
  }

  /// Central IPC command gate (B-02). Every Tauri command wrapper in
  /// lib.rs calls this first. Single-user mode always passes; in team
  /// mode anonymous is limited to the login/UI shell, readonly to
  /// read-level commands, members to write-level, and everything not
  /// explicitly classified defaults to admin (fail closed for new
  /// commands). Project-scoped checks are separate
  /// (require_team_project_access) because they need the group id.
  pub(crate) async fn require_team_command(&self, command: &str) -> Result<(), String> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Level {
      Anonymous,
      Read,
      Write,
      Admin,
    }
    let level = match command {
      // Login screen + pure UI shell: no data, no state beyond prefs.
      "get_manager_state"
      | "team_login"
      | "team_logout"
      // R3-04: handler enforces admin-or-recovery (zero users + no
      // server session may close a mistakenly enabled team mode);
      // the central gate must let the anonymous login screen reach it.
      | "team_set_team_mode"
      | "set_modal_active"
      | "set_ui_zoom"
      | "set_desktop_drawer_open"
      | "set_desktop_left_pane_width"
      | "set_app_theme"
      | "set_app_language"
      | "dismiss_notice"
      | "open_external_url"
      | "open_official_site"
      | "check_for_updates"
      | "get_community_qr"
      | "window_control" => Level::Anonymous,
      // Logged-in read surfaces (readonly allowed; secrets are masked
      // in the payloads, project scope checked in the handlers).
      "load_chat_history"
      | "load_cached_media"
      | "get_browser_bridge_status"
      | "get_local_mcp_status"
      | "get_im_channel_statuses"
      | "get_site_adapters"
      | "get_local_gateway_status"
      | "list_group_files"
      | "get_storage_usage"
      | "select_group_chat"
      // R2-01: selecting a provider can restore a warm logged-in
      // account webview; never anonymous. Warm restore itself
      // additionally requires a write-capable actor (accounts_proxy).
      | "select_provider"
      | "check_desktop_control_permissions"
      // H49-B: read-only 21:30 review-reply reconcile; no writes, no sends.
      | "reconcile_review_reply_ledger_2130" => Level::Read,
      // Ordinary member writes. Group-scoped ones additionally pass
      // require_team_project_access in their handlers.
      "muse_own_api_takeover_preview"
      | "muse_own_api_takeover_grant"
      | "muse_own_api_takeover_execute"
      | "muse_own_api_takeover_cancel"
      | "send_direct_message"
      | "clear_direct_chat"
      | "cancel_direct_message"
      | "retry_direct_message"
      | "import_dot_original_image"
      | "send_cue_direct_message"
      | "clear_cue_direct_chat"
      | "switch_direct_chat_topic"
      | "delete_direct_chat_topic"
      | "export_chat_markdown"
      | "switch_account"
      | "prewarm_account"
      | "reload_account"
      | "trigger_quota_sync"
      | "refresh_cue_account_status"
      | "sync_cue_agents"
      | "select_cue_agent"
      | "reorder_group_chats"
      | "reorder_providers"
      | "reveal_downloaded_file"
      | "pick_local_attachment_files"
      | "pick_download_directory"
      | "save_cached_media_to_downloads"
      | "sync_group_message_reply"
      | "create_group_chat"
      | "update_group_chat"
      | "delete_group_chat"
      | "prepare_group_routes"
      | "send_group_message"
      | "retry_group_message"
      | "clear_group_messages"
      | "start_group_new_topic"
      | "update_group_knowledge"
      | "append_group_shared_context"
      | "update_group_workflow"
      | "stop_group_relay"
      | "reset_group_thread_binding"
      | "stop_desktop_control"
      | "save_prompt_template"
      | "delete_prompt_template"
      | "upsert_note"
      | "delete_note"
      | "export_note_markdown"
      | "resolve_ai_note_action"
      | "undo_ai_note_action"
      | "translate_text"
      | "test_reply_notification"
      | "update_app_settings"
      | "create_work_order"
      | "set_work_order_status"
      | "update_work_order"
      | "delete_work_order"
      | "submit_prism_decision"
      | "save_home_todo"
      | "delete_home_todo"
      | "reorder_home_todos"
      | "save_activity_prefs"
      | "save_project_card_prefs"
      | "update_group_task_card_status"
      | "run_registry_tool"
      | "save_calendar_event"
      | "delete_calendar_event"
      | "export_full_backup"
      | "send_system_notification"
      | "delete_group_file" => Level::Write,
      // Accounts/cookies, sync destinations & commands, MCP/LocalCli
      // creation & execution config, computer-use approval, settings
      // surfaces, backup import, team administration, and anything
      // unclassified.
      _ => Level::Admin,
    };
    match level {
      Level::Anonymous => Ok(()),
      Level::Admin => self.require_team_admin(command).await,
      Level::Write => self.require_team_write(command).await,
      Level::Read => {
        let mut locked = self.inner.lock().await;
        let actor = actor_of(&locked);
        if actor == TeamActor::Anonymous {
          let username = actor_username(&locked);
          append_denied_audit(
            &mut locked,
            &username,
            &format!("{command}：团队模式未登录无权执行（需先登录）"),
          );
          let _ = locked.persist_metadata();
          return Err(denied_message(actor, command, "需先登录"));
        }
        Ok(())
      }
    }
  }

  /// Project-scope gate for group-scoped commands: single-user/admin
  /// pass; a logged-in non-admin must have the group id in their
  /// projectIds; anonymous always denied in team mode. `write`
  /// additionally requires a write-capable role.
  pub(crate) async fn require_team_project_access(
    &self,
    action: &str,
    group_id: &str,
    write: bool,
  ) -> Result<(), String> {
    let mut locked = self.inner.lock().await;
    if !locked.store.settings.team_mode_enabled {
      return Ok(());
    }
    let actor = actor_of(&locked);
    let allowed = match session_user(&locked) {
      Some(user) if user.role.is_admin() => true,
      Some(user) => {
        (!write || actor.can_write())
          && user.project_ids.iter().any(|p| p == group_id)
      }
      None => false,
    };
    if allowed {
      return Ok(());
    }
    let username = actor_username(&locked);
    append_denied_audit(
      &mut locked,
      &username,
      &format!("{action}：{}无权访问该项目群聊", actor.describe()),
    );
    let _ = locked.persist_metadata();
    Err(denied_message(actor, action, "不在授权项目范围内"))
  }

  /// Whether desktop tools may run for the current actor (team-mode
  /// readonly/anonymous may not drive the computer at all).
  pub(crate) async fn team_actor_can_write(&self) -> bool {
    let locked = self.inner.lock().await;
    actor_of(&locked).can_write()
  }

  /// Project scope for bulk reads/exports: None = unrestricted
  /// (single-user/admin), Some(ids) = only these group ids
  /// (non-admin; empty for anonymous in team mode).
  pub(crate) async fn team_project_scope(&self) -> Option<Vec<String>> {
    let locked = self.inner.lock().await;
    if !locked.store.settings.team_mode_enabled {
      return None;
    }
    match session_user(&locked) {
      Some(user) if user.role.is_admin() => None,
      Some(user) => Some(user.project_ids.clone()),
      None => Some(Vec::new()),
    }
  }

  pub(crate) async fn team_actor_is_admin(&self) -> bool {
    let locked = self.inner.lock().await;
    actor_of(&locked).can_administer()
  }

  /// Current actor + positions + username, for position checks in
  /// prism_team (tool run / work orders).
  pub(crate) async fn team_actor_context(&self) -> (TeamActor, Vec<String>, String) {
    let locked = self.inner.lock().await;
    let positions = session_user(&locked)
      .map(|u| u.positions.clone())
      .unwrap_or_default();
    (actor_of(&locked), positions, actor_username(&locked))
  }

  pub(crate) async fn audit_team_denied(&self, username: &str, detail: &str) {
    self.audit_team_event(username, "denied", detail).await;
  }

  /// Success audit for write operations. Team mode only: in
  /// single-user mode this is a no-op (zero behaviour change, no
  /// audit growth). Persists immediately; failures are swallowed so
  /// auditing never fails the operation it records.
  pub(crate) async fn audit_team_write(&self, action: &str, detail: &str) {
    let mut locked = self.inner.lock().await;
    if audit_team_write_locked(&mut locked, action, detail) {
      let _ = locked.persist_metadata();
      self.mark_store_dirty();
    }
  }

  pub async fn team_login(
    self: &Arc<Self>,
    app: &AppHandle,
    username: String,
    password: String,
  ) -> Result<ManagerSnapshot, String> {
    let clean_username = username.trim().to_ascii_lowercase();
    if clean_username.is_empty() || password.is_empty() {
      return Err("请填写用户名和密码".to_string());
    }
    let (team_mode, server_url, device_id) = {
      let locked = self.inner.lock().await;
      (
        locked.store.settings.team_mode_enabled,
        locked.store.settings.team_server_url.trim().to_string(),
        locked.store.settings.webdav.sync_device_id.clone(),
      )
    };
    if !team_mode {
      return Err(
        "当前为单人模式，无需登录；如需团队账号，请先在设置中开启团队模式".to_string(),
      );
    }

    // Server-first when a team server is configured.
    let mut fallback_note: Option<String> = None;
    if !server_url.is_empty() {
      let device = if device_id.trim().is_empty() {
        None
      } else {
        Some(device_id.as_str())
      };
      match crate::self_hosted_sync::auth_login_classified(
        app,
        &server_url,
        &clean_username,
        &password,
        device,
      )
      .await
      {
        Ok((_clean_base, auth)) => {
          return self.finish_server_team_login(app, auth).await;
        }
        Err(failure) if !failure.unreachable => {
          self
            .audit_team_event(
              &clean_username,
              "login_failed",
              &format!("团队服务器拒绝登录：{}", failure.message),
            )
            .await;
          return Err(failure.message);
        }
        Err(failure) => {
          fallback_note = Some(format!(
            "团队服务器不可达（{}），回退本地账号校验",
            failure.message
          ));
        }
      }
    }

    // Local verification (hash check outside the lock).
    let candidate = {
      let locked = self.inner.lock().await;
      locked
        .store
        .team_users
        .iter()
        .find(|u| u.username == clean_username)
        .cloned()
    };
    let Some(candidate) = candidate else {
      self
        .audit_team_event(
          &clean_username,
          "login_failed",
          fallback_note.as_deref().unwrap_or("本地账号不存在"),
        )
        .await;
      return Err("用户名或密码错误".to_string());
    };
    if candidate.disabled {
      self
        .audit_team_event(&clean_username, "login_failed", "账号已被停用")
        .await;
      return Err("该账号已被停用，请联系管理员".to_string());
    }
    if candidate.server_managed && !server_url.is_empty() {
      // Server-managed accounts never fall back to a stale local hash:
      // the server may have disabled/demoted them while unreachable.
      self
        .audit_team_event(
          &clean_username,
          "login_failed",
          fallback_note
            .as_deref()
            .unwrap_or("服务器托管账号不允许本地回退登录"),
        )
        .await;
      return Err(
        "该账号由团队服务器托管，服务器不可达时不允许本地回退登录；请确认团队服务器可达后重试"
          .to_string(),
      );
    }
    if candidate.password_hash.trim().is_empty() {
      // Server-managed shadow with no local hash: nothing to verify
      // against locally (server unreachable or not configured).
      self
        .audit_team_event(
          &clean_username,
          "login_failed",
          fallback_note
            .as_deref()
            .unwrap_or("服务器托管账号无本地密码，无法本地校验"),
        )
        .await;
      return Err(
        "该账号由团队服务器托管，本地无密码可校验；请确认团队服务器可达后重试".to_string(),
      );
    }
    if !verify_team_password(&password, &candidate.password_hash) {
      self
        .audit_team_event(
          &clean_username,
          "login_failed",
          fallback_note.as_deref().unwrap_or("本地密码错误"),
        )
        .await;
      return Err("用户名或密码错误".to_string());
    }
    {
      let mut locked = self.inner.lock().await;
      let Some(user) = locked
        .store
        .team_users
        .iter_mut()
        .find(|u| u.id == candidate.id && !u.disabled)
      else {
        return Err("该账号已被停用，请联系管理员".to_string());
      };
      user.last_login_at_ms = Some(now_ms());
      let username = user.username.clone();
      // R3-05: switching accounts without logging out first must not
      // hand the previous user's warm/foreground webviews to the new
      // session — same cleanup as logout.
      self.clear_team_session_surfaces(app, &mut locked).await;
      locked.current_team_user_id = Some(candidate.id.clone());
      locked.current_team_server_token = None;
      let detail = fallback_note.unwrap_or_else(|| "本地账号登录".to_string());
      append_team_audit(&mut locked.store.team_audit, &username, "login", &detail);
      if let Err(err) = locked.persist_metadata() {
        locked.current_team_user_id = None;
        return Err(err);
      }
      self.mark_store_dirty();
    }
    self.team_snapshot(app).await
  }

  async fn finish_server_team_login(
    self: &Arc<Self>,
    app: &AppHandle,
    auth: crate::self_hosted_sync::SelfHostedAuthResult,
  ) -> Result<ManagerSnapshot, String> {
    // Older servers report no role/teamId: default to member (least
    // privilege) rather than guessing admin.
    let role = TeamRole::parse(&auth.role).unwrap_or(TeamRole::Member);
    let username = auth.username.trim().to_ascii_lowercase();
    {
      let mut locked = self.inner.lock().await;
      let now = now_ms();
      let existing_pos = locked
        .store
        .team_users
        .iter()
        .position(|u| u.username == username);
      let user_id = match existing_pos {
        Some(pos) => {
          let user = &mut locked.store.team_users[pos];
          user.role = role;
          // A team-aware server (reports a role) is authoritative for
          // positions, including revoking all of them; only legacy
          // servers that report no role keep local positions.
          if !auth.role.trim().is_empty() {
            user.positions = clean_positions(&auth.positions);
          }
          user.server_managed = true;
          user.server_team_id = auth.team_id.clone();
          // The server just accepted this login, so it is not disabled
          // there; clear any stale local disable flag. Local password
          // hash (if any) and projectIds are preserved.
          user.disabled = false;
          user.last_login_at_ms = Some(now);
          if user.display_name.trim().is_empty() {
            user.display_name = username.clone();
          }
          user.id.clone()
        }
        None => {
          let id = format!("team-user-{}", Uuid::new_v4().simple());
          locked.store.team_users.push(TeamUser {
            id: id.clone(),
            username: username.clone(),
            display_name: username.clone(),
            role,
            password_hash: String::new(),
            disabled: false,
            project_ids: Vec::new(),
            positions: clean_positions(&auth.positions),
            created_at_ms: now,
            last_login_at_ms: Some(now),
            server_managed: true,
            server_team_id: auth.team_id.clone(),
          });
          id
        }
      };
      // R3-05: same warm/foreground/picker cleanup as logout, so a
      // direct account switch cannot inherit the previous session's
      // logged-in account webviews.
      self.clear_team_session_surfaces(app, &mut locked).await;
      locked.current_team_user_id = Some(user_id);
      locked.current_team_server_token = Some(auth.access_token.clone());
      let detail = if auth.team_id.trim().is_empty() {
        format!("团队服务器登录，角色 {}", role.as_str())
      } else {
        format!(
          "团队服务器登录，角色 {}，teamId {}",
          role.as_str(),
          auth.team_id.trim()
        )
      };
      append_team_audit(&mut locked.store.team_audit, &username, "login", &detail);
      if let Err(err) = locked.persist_metadata() {
        locked.current_team_user_id = None;
        locked.current_team_server_token = None;
        return Err(err);
      }
      self.mark_store_dirty();
    }
    self.team_snapshot(app).await
  }

  async fn audit_team_event(&self, username: &str, action: &str, detail: &str) {
    let mut locked = self.inner.lock().await;
    // R2-14: login-failure flooding must not evict audit evidence.
    if action == "login_failed" {
      let now = now_ms();
      let clean_user: String = username.trim().chars().take(64).collect();
      let duplicate = locked.store.team_audit.iter().rev().take(200).any(|e| {
        e.action == "login_failed"
          && e.username == clean_user
          && now.saturating_sub(e.ts_ms) < 60_000
      });
      if duplicate {
        return;
      }
    }
    append_team_audit(&mut locked.store.team_audit, username, action, detail);
    let _ = locked.persist_metadata();
    self.mark_store_dirty();
  }

  /// R2-01/R3-05: drop every surface bound to the previous team
  /// session — picker registry, foreground slot, warm pool — so the
  /// next actor (after logout OR a direct login switch) cannot
  /// warm-restore the previous user's logged-in account webviews.
  async fn clear_team_session_surfaces(
    self: &Arc<Self>,
    app: &AppHandle,
    locked: &mut InnerState,
  ) {
    locked.picked_attachment_paths.clear();
    let next_seq = self.current_seq.fetch_add(1, Ordering::SeqCst) + 1;
    self.hide_foreground_slot(app, next_seq, locked).await;
    #[cfg(desktop)]
    {
      locked.last_active_per_provider.clear();
      let warm: Vec<_> = locked.warm_pool.drain().map(|(_, e)| e).collect();
      for entry in warm {
        Self::close_warm_entry(app, entry);
      }
      locked.prewarm_failed.clear();
    }
  }

  pub async fn team_logout(
    self: &Arc<Self>,
    app: &AppHandle,
  ) -> Result<ManagerSnapshot, String> {
    {
      let mut locked = self.inner.lock().await;
      if locked.current_team_user_id.is_some() {
        let username = actor_username(&locked);
        locked.current_team_user_id = None;
        locked.current_team_server_token = None;
        self.clear_team_session_surfaces(app, &mut locked).await;
        append_team_audit(&mut locked.store.team_audit, &username, "logout", "退出登录");
        locked.persist_metadata()?;
        self.mark_store_dirty();
      }
    }
    self.team_snapshot(app).await
  }

  pub async fn team_save_user(
    self: &Arc<Self>,
    app: &AppHandle,
    input: TeamUserInput,
  ) -> Result<ManagerSnapshot, String> {
    let username = validate_team_username(&input.username)?;
    let display_name = {
      let clean = input.display_name.trim().to_string();
      if clean.is_empty() {
        username.clone()
      } else {
        clean.chars().take(64).collect()
      }
    };
    let project_ids = clean_project_ids(&input.project_ids);
    let positions = clean_positions(&input.positions);
    let unknown_positions: Vec<String> = input
      .positions
      .iter()
      .map(|p| p.trim().to_ascii_lowercase())
      .filter(|p| !p.is_empty() && !is_known_position(p))
      .collect();
    if !unknown_positions.is_empty() {
      return Err(format!("未知岗位：{}", unknown_positions.join("、")));
    }
    let input_id = input.id.trim().to_string();
    let has_password = !input.password.is_empty();
    if has_password {
      validate_team_password(&input.password)?;
    }
    // Hash outside the lock (PBKDF2 is deliberately slow).
    let new_hash = if has_password {
      Some(hash_team_password(&input.password))
    } else {
      None
    };

    // Mirror job decided under the lock, executed after local persist.
    struct MirrorJob {
      server_url: String,
      token: Option<String>,
      username: String,
      password: String,
      role: TeamRole,
      positions: Vec<String>,
      is_create: bool,
      needs_server_sync_note: bool,
    }
    let mirror: Option<MirrorJob>;
    {
      let mut locked = self.inner.lock().await;
      let bootstrap = locked.store.team_users.is_empty()
        && !locked.store.settings.team_mode_enabled;
      let actor = actor_of(&locked);
      if !bootstrap && !actor.can_administer() {
        let operator = actor_username(&locked);
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "denied",
          &format!("保存团队用户 {username}：{}无权执行（需管理员）", actor.describe()),
        );
        let _ = locked.persist_metadata();
        return Err(denied_message(actor, "保存团队用户", "需管理员权限"));
      }
      let operator = actor_username(&locked);
      let existing_pos = if input_id.is_empty() {
        None
      } else {
        locked.store.team_users.iter().position(|u| u.id == input_id)
      };
      if !input_id.is_empty() && existing_pos.is_none() {
        return Err("要编辑的团队用户不存在（可能已被删除）".to_string());
      }
      if locked.store.team_users.iter().any(|u| {
        u.username == username && Some(u.id.as_str()) != existing_pos.map(|p| locked.store.team_users[p].id.as_str())
      }) {
        return Err(format!("用户名 {username} 已存在"));
      }

      let role = if bootstrap { TeamRole::Admin } else { input.role };
      let disabled = if bootstrap { false } else { input.disabled };
      // First (bootstrap admin) user defaults to the director post.
      let positions = if bootstrap && positions.is_empty() {
        vec!["director".to_string()]
      } else {
        positions.clone()
      };
      let now = now_ms();
      let (is_create, password_changed, disabled_toggled, positions_changed_from) =
        match existing_pos {
        Some(pos) => {
          // Last-enabled-admin guard.
          let target = &locked.store.team_users[pos];
          let loses_admin = target.role.is_admin()
            && !target.disabled
            && (!role.is_admin() || disabled);
          if loses_admin {
            let other_admins = locked
              .store
              .team_users
              .iter()
              .filter(|u| u.id != target.id && u.role.is_admin() && !u.disabled)
              .count();
            if other_admins == 0 {
              return Err("至少保留一名启用的管理员，不能降级或停用最后一名管理员".to_string());
            }
          }
          let was_disabled = target.disabled;
          let old_positions = target.positions.clone();
          let user = &mut locked.store.team_users[pos];
          user.username = username.clone();
          user.display_name = display_name.clone();
          user.role = role;
          user.disabled = disabled;
          user.project_ids = project_ids.clone();
          user.positions = positions.clone();
          let password_changed = new_hash.is_some();
          if let Some(hash) = new_hash.clone() {
            user.password_hash = hash;
          }
          (
            false,
            password_changed,
            was_disabled != disabled,
            (old_positions != positions).then_some(old_positions),
          )
        }
        None => {
          if !has_password {
            return Err("新建团队用户必须设置密码".to_string());
          }
          if locked.store.team_users.len() >= MAX_TEAM_USERS {
            return Err(format!("团队用户最多 {MAX_TEAM_USERS} 个"));
          }
          locked.store.team_users.push(TeamUser {
            id: format!("team-user-{}", Uuid::new_v4().simple()),
            username: username.clone(),
            display_name: display_name.clone(),
            role,
            password_hash: new_hash.clone().unwrap_or_default(),
            disabled,
            project_ids: project_ids.clone(),
            positions: positions.clone(),
            created_at_ms: now,
            last_login_at_ms: None,
            server_managed: false,
            server_team_id: String::new(),
          });
          (true, false, false, None)
        }
      };

      if is_create {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "user_created",
          &format!(
            "创建用户 {username}（{}，岗位 {}）{}",
            role.as_str(),
            if positions.is_empty() { "无".to_string() } else { positions.join("、") },
            if bootstrap { "，首个用户强制管理员" } else { "" }
          ),
        );
      } else {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "user_updated",
          &format!("更新用户 {username}（{}）", role.as_str()),
        );
        if password_changed {
          append_team_audit(
            &mut locked.store.team_audit,
            &operator,
            "password_reset",
            &format!("重置用户 {username} 的密码"),
          );
        }
        if let Some(old_positions) = &positions_changed_from {
          append_team_audit(
            &mut locked.store.team_audit,
            &operator,
            "positions_changed",
            &format!(
              "用户 {username} 岗位变更：{} → {}",
              if old_positions.is_empty() { "无".to_string() } else { old_positions.join("、") },
              if positions.is_empty() { "无".to_string() } else { positions.join("、") }
            ),
          );
        }
        if disabled_toggled {
          append_team_audit(
            &mut locked.store.team_audit,
            &operator,
            if disabled { "user_disabled" } else { "user_enabled" },
            &format!("{}用户 {username}", if disabled { "停用" } else { "启用" }),
          );
        }
      }

      let server_url = locked.store.settings.team_server_url.trim().to_string();
      mirror = if server_url.is_empty() {
        None
      } else {
        // Admin device token: this session's team-server login token,
        // else an existing cloud-account session for the same server.
        // Never fabricate one.
        let token = locked
          .current_team_server_token
          .clone()
          .filter(|t| !t.trim().is_empty())
          .or_else(|| {
            let cloud = &locked.store.cloud_account;
            if cloud.is_logged_in()
              && crate::self_hosted_sync::same_server_origin(&cloud.server_url, &server_url)
            {
              Some(cloud.access_token.clone())
            } else {
              None
            }
          });
        Some(MirrorJob {
          server_url,
          token,
          username: username.clone(),
          password: input.password.clone(),
          role,
          positions: positions.clone(),
          is_create,
          needs_server_sync_note: !is_create && (password_changed || disabled_toggled),
        })
      };
      locked.persist_metadata()?;
      self.mark_store_dirty();
    }

    if let Some(job) = mirror {
      if job.is_create && !job.password.is_empty() {
        match job.token {
          Some(token) => {
            match crate::self_hosted_sync::create_team_member_on_server(
              app,
              &job.server_url,
              &token,
              &job.username,
              &job.password,
              job.role.as_str(),
              &job.positions,
            )
            .await
            {
              Ok(()) => {
                self
                  .audit_team_event(
                    &job.username,
                    "user_synced_to_server",
                    "已同步创建到团队服务器",
                  )
                  .await;
              }
              Err(err) => {
                self
                  .audit_team_event(
                    &job.username,
                    "user_sync_pending",
                    &format!("同步到团队服务器失败，仅落本地，待同步：{err}"),
                  )
                  .await;
              }
            }
          }
          None => {
            self
              .audit_team_event(
                &job.username,
                "user_sync_pending",
                "无管理员服务器令牌（未以管理员登录团队服务器），仅落本地，待同步",
              )
              .await;
          }
        }
      } else if job.needs_server_sync_note {
        self
          .audit_team_event(
            &job.username,
            "user_sync_pending",
            "本地密码/停用状态已生效，团队服务器端尚未同步（待同步）",
          )
          .await;
      }
    }
    self.team_snapshot(app).await
  }

  pub async fn team_delete_user(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let clean_id = id.trim();
    {
      let mut locked = self.inner.lock().await;
      let actor = actor_of(&locked);
      if !actor.can_administer() {
        let operator = actor_username(&locked);
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "denied",
          &format!("删除团队用户：{}无权执行（需管理员）", actor.describe()),
        );
        let _ = locked.persist_metadata();
        return Err(denied_message(actor, "删除团队用户", "需管理员权限"));
      }
      let Some(pos) = locked.store.team_users.iter().position(|u| u.id == clean_id) else {
        return Err("要删除的团队用户不存在（可能已被删除）".to_string());
      };
      if locked.current_team_user_id.as_deref() == Some(clean_id) {
        return Err("不能删除当前登录的账号".to_string());
      }
      let target = locked.store.team_users[pos].clone();
      if target.role.is_admin() && !target.disabled {
        let other_admins = locked
          .store
          .team_users
          .iter()
          .filter(|u| u.id != target.id && u.role.is_admin() && !u.disabled)
          .count();
        if other_admins == 0 {
          return Err("至少保留一名启用的管理员，不能删除最后一名管理员".to_string());
        }
      }
      locked.store.team_users.remove(pos);
      let operator = actor_username(&locked);
      append_team_audit(
        &mut locked.store.team_audit,
        &operator,
        "user_deleted",
        &format!("删除用户 {}（{}）", target.username, target.role.as_str()),
      );
      if !locked.store.settings.team_server_url.trim().is_empty() && target.server_managed {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "user_sync_pending",
          &format!(
            "用户 {} 为服务器托管，本地记录已删除，团队服务器端账号未删除（待同步）",
            target.username
          ),
        );
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
    }
    self.team_snapshot(app).await
  }

  pub async fn team_set_team_mode(
    self: &Arc<Self>,
    app: &AppHandle,
    enabled: bool,
    server_url: String,
  ) -> Result<ManagerSnapshot, String> {
    let clean_url = if server_url.trim().is_empty() {
      String::new()
    } else {
      crate::self_hosted_sync::normalize_self_hosted_url(server_url.trim())?
    };
    // R3-04 (prevention): enabling team mode with zero local users
    // against a server URL used to lock the operator out when the URL
    // was wrong/unreachable (anonymous actor, bootstrap refused, no
    // way back in the UI). Verify the server answers /health before
    // committing to that state; a local admin account remains the
    // offline-safe alternative.
    if enabled && !clean_url.is_empty() {
      let needs_probe = {
        let locked = self.inner.lock().await;
        !locked.store.settings.team_mode_enabled
          && locked.store.team_users.is_empty()
          && locked.current_team_user_id.is_none()
      };
      if needs_probe {
        crate::self_hosted_sync::test_connection(app, &clean_url, "")
          .await
          .map_err(|err| {
            format!(
              "团队服务器不可达，未开启团队模式（{err}）。请核对服务器地址，或先在本机创建第一个管理员账号再开启。"
            )
          })?;
      }
    }
    {
      let mut locked = self.inner.lock().await;
      let actor = actor_of(&locked);
      // R3-04 (recovery): team mode on, zero local users, and no
      // server session ever established — nobody can log in and the
      // machine is locked out of its own data. Allow closing team
      // mode from the login screen in exactly that state. Once any
      // user exists (local or a server shadow from a real login) the
      // admin gate applies as before, so this cannot be used to
      // bypass a configured team.
      let recovery_disable = !enabled
        && locked.store.settings.team_mode_enabled
        && locked.store.team_users.is_empty()
        && locked.current_team_user_id.is_none()
        && locked
          .current_team_server_token
          .as_deref()
          .is_none_or(|t| t.trim().is_empty());
      if !actor.can_administer() && !recovery_disable {
        let operator = actor_username(&locked);
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "denied",
          &format!(
            "{}团队模式：{}无权执行（需管理员）",
            if enabled { "开启" } else { "关闭" },
            actor.describe()
          ),
        );
        let _ = locked.persist_metadata();
        return Err(denied_message(actor, "切换团队模式", "需管理员权限"));
      }
      if enabled
        && locked.store.team_users.is_empty()
        && clean_url.is_empty()
      {
        return Err(
          "开启团队模式前请先创建第一个管理员账号（设置→团队账号），或填写团队服务器地址"
            .to_string(),
        );
      }
      let operator = actor_username(&locked);
      let was_enabled = locked.store.settings.team_mode_enabled;
      locked.store.settings.team_mode_enabled = enabled;
      locked.store.settings.team_server_url = clean_url.clone();
      if !enabled {
        locked.current_team_user_id = None;
        locked.current_team_server_token = None;
      }
      // R3-08: switching team mode on is the other migration trigger
      // (single-user convenience settings tighten once, with notice).
      let mut migration_notice: Option<String> = None;
      if enabled {
        let (_, notice) =
          crate::prism_team::apply_security_defaults_migration(&mut locked.store);
        migration_notice = notice;
        self
          .auto_approve
          .store(locked.store.settings.auto_approve, Ordering::SeqCst);
      }
      if recovery_disable {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "team_mode_recovery_disabled",
          "零用户且无服务器会话，登录页恢复关闭团队模式",
        );
      } else if was_enabled != enabled || enabled {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          if enabled { "team_mode_enabled" } else { "team_mode_disabled" },
          &if clean_url.is_empty() {
            "本地团队账号".to_string()
          } else {
            format!("团队服务器 {clean_url}")
          },
        );
      }
      if let Some(notice) = &migration_notice {
        append_team_audit(
          &mut locked.store.team_audit,
          &operator,
          "security_defaults_migration",
          notice,
        );
        locked.notice = Some(notice.clone());
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
    }
    self.team_snapshot(app).await
  }

  pub async fn team_export_audit(&self) -> Result<String, String> {
    let locked = self.inner.lock().await;
    let actor = actor_of(&locked);
    if !actor.can_administer() {
      return Err(denied_message(actor, "导出审计日志", "需管理员权限"));
    }
    serde_json::to_string_pretty(&locked.store.team_audit)
      .map_err(|e| format!("序列化审计日志失败：{e}"))
  }
}

fn denied_message(actor: TeamActor, action: &str, requirement: &str) -> String {
  match actor {
    TeamActor::Anonymous => format!("团队模式下请先登录后再执行「{action}」"),
    _ => format!("当前为{}，无权执行「{action}」（{requirement}）", actor.describe()),
  }
}
