// PRISM team Manager methods (Top3+四项): team templates, role methods,
// work orders, tool registry, gateway upstreams and the native local
// gateway commands replacing plugin:pro. Pure logic lives in
// crate::prism_team; this file only owns store mutation + persistence,
// following the persist_metadata / snapshot_from_locked / emit pattern.

use super::team_accounts::audit_team_write_locked;
use super::*;
use crate::prism_team::ToolRunResult;
use crate::storage::{
  ActivityPrefs, GatewayUpstream, GroupTaskCardStatus, HomeTodo, LocalGatewayConfig,
  LocalGatewayPoolTestResult, LocalGatewayStatus, PrismMember, ProjectCardPrefs, RoleMethod,
  TeamTemplate, ToolRegistryEntry, WorkOrder, WorkOrderSourceKind, WorkOrderStatus,
};

const MAX_TEAM_TEMPLATES: usize = 100;
const MAX_ROLE_METHODS: usize = 1000;
const MAX_WORK_ORDERS: usize = 500;
const MAX_TOOL_REGISTRY: usize = 200;
const MAX_GATEWAY_UPSTREAMS: usize = 50;
const MAX_PRISM_MEMBERS: usize = 1000;
const MAX_HOME_TODOS: usize = 1000;
const MAX_PREF_IDS: usize = 500;

/// Trim, drop empties, dedupe (first wins), cap length — prefs id lists.
fn clean_pref_ids(raw: Vec<String>) -> Vec<String> {
  let mut seen: HashSet<String> = HashSet::new();
  let mut out: Vec<String> = Vec::new();
  for item in raw {
    let clean = item.trim().to_string();
    if clean.is_empty() || !seen.insert(clean.clone()) {
      continue;
    }
    out.push(clean);
    if out.len() >= MAX_PREF_IDS {
      break;
    }
  }
  out
}

impl SessionManager {
  /// Persist + snapshot funnel for prism writes. Also the audit
  /// funnel: every successful write through here records a team
  /// audit entry (team mode only; single-user mode skips audit).
  async fn prism_snapshot(
    &self,
    app: &AppHandle,
    action: &str,
    detail: &str,
  ) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      audit_team_write_locked(&mut locked, action, detail);
      locked.persist_metadata()?;
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn save_team_template(
    self: &Arc<Self>,
    app: &AppHandle,
    mut template: TeamTemplate,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("保存团队模板").await?;
    template.id = template.id.trim().to_string();
    if template.id.is_empty() {
      template.id = format!("team-{}", Uuid::new_v4().simple());
    }
    template.name = template.name.trim().to_string();
    if template.name.is_empty() {
      return Err("请填写团队模板名称".to_string());
    }
    if template.workflow_mode.trim().is_empty() {
      template.workflow_mode = "commander".to_string();
    }
    template.roles.retain(|r| !r.role_id.trim().is_empty());
    let now = now_ms();
    {
      let mut locked = self.inner.lock().await;
      let list = &mut locked.store.team_templates;
      if let Some(pos) = list.iter().position(|t| t.id == template.id) {
        template.created_at_ms = if list[pos].created_at_ms > 0 {
          list[pos].created_at_ms
        } else {
          now
        };
        template.updated_at_ms = now;
        list[pos] = template;
      } else {
        if list.len() >= MAX_TEAM_TEMPLATES {
          return Err(format!("团队模板最多 {MAX_TEAM_TEMPLATES} 个"));
        }
        if template.created_at_ms == 0 {
          template.created_at_ms = now;
        }
        template.updated_at_ms = now;
        list.push(template);
      }
    }
    self.prism_snapshot(app, "save_team_template", "保存团队模板").await
  }

  pub async fn delete_team_template(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("删除团队模板").await?;
    {
      let mut locked = self.inner.lock().await;
      locked.store.team_templates.retain(|t| t.id != id);
    }
    self.prism_snapshot(app, "delete_team_template", "删除团队模板").await
  }

  /// Whole-table save (locally editable role methods).
  pub async fn save_role_methods(
    self: &Arc<Self>,
    app: &AppHandle,
    methods: Vec<RoleMethod>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("保存岗位方法").await?;
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut cleaned: Vec<RoleMethod> = Vec::new();
    for mut method in methods {
      method.role_id = method.role_id.trim().to_string();
      method.id = method.id.trim().to_string();
      if method.role_id.is_empty() || method.id.is_empty() {
        continue;
      }
      if !seen.insert((method.role_id.clone(), method.id.clone())) {
        continue;
      }
      cleaned.push(method);
      if cleaned.len() >= MAX_ROLE_METHODS {
        break;
      }
    }
    {
      let mut locked = self.inner.lock().await;
      locked.store.role_methods = cleaned;
    }
    self.prism_snapshot(app, "save_role_methods", "保存岗位方法").await
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn create_work_order(
    self: &Arc<Self>,
    app: &AppHandle,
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
    self.require_team_write("创建工单").await?;
    if let Some(plan) = &schedule { plan.validate()?; }
    if let Some(gid) = group_id.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
      self.require_team_project_access("创建工单", gid, true).await?;
    }
    let position = position
      .map(|p| p.trim().to_ascii_lowercase())
      .filter(|p| !p.is_empty());
    if let Some(required) = position.as_deref() {
      if !crate::team_accounts::is_known_position(required) {
        return Err(format!("未知岗位：{required}"));
      }
      // Dispatching to a position needs can_dispatch (director/admin),
      // unless the member assigns it to their own position.
      let (actor, positions, username) = self.team_actor_context().await;
      if !crate::team_accounts::can_dispatch(actor, &positions)
        && !crate::team_accounts::has_position(&positions, required)
      {
        self
          .audit_team_denied(
            &username,
            &format!("创建工单派单给岗位 {required}：无派单权限且非本人岗位"),
          )
          .await;
        return Err(format!(
          "无派单权限，不能把工单派给岗位 {required}（需部门总监/管理员，或派给本人岗位）"
        ));
      }
    }
    let dedupe_key = crate::prism_team::work_order_dedupe_key(
      source_kind,
      group_id.as_deref(),
      account.as_ref(),
      &content,
    );
    let now = now_ms();
    let (_, _, creator_username) = self.team_actor_context().await;
    {
      let mut locked = self.inner.lock().await;
      // Dedupe: reuse an active order with the same key instead of
      // creating a duplicate (double-send / retry safe).
      if let Some(existing) = locked
        .store
        .work_orders
        .iter_mut()
        .find(|o| o.dedupe_key == dedupe_key && o.status.is_active())
      {
        if schedule.is_some() {
          return Err("项目中已有相同内容的未完成任务，请编辑原任务或修改标题".into());
        }
        existing.updated_at_ms = now;
        if existing.root_msg_id.is_none() {
          existing.root_msg_id = root_msg_id.clone();
        }
        if existing.position.is_none() {
          existing.position = position.clone();
        }
        if existing.work_epoch.is_empty() {
          existing.work_epoch = existing.root_msg_id.clone().unwrap_or_default();
        }
      } else {
        let title = {
          let trimmed = title.trim();
          if trimmed.is_empty() {
            content.trim().chars().take(60).collect::<String>()
          } else {
            trimmed.chars().take(200).collect::<String>()
          }
        };
        let root_msg_id = root_msg_id.filter(|r| !r.trim().is_empty());
        let work_epoch = root_msg_id.clone().unwrap_or_default();
        locked.store.work_orders.push(WorkOrder {
          schedule,
          id: format!("wo-{}", Uuid::new_v4().simple()),
          dedupe_key,
          title,
          content,
          source_kind,
          group_id: group_id.filter(|g| !g.trim().is_empty()),
          account,
          status: WorkOrderStatus::Pending,
          workflow_mode: workflow_mode.filter(|w| !w.trim().is_empty()),
          root_msg_id,
          position: position.clone(),
          created_by: Some(creator_username.clone()).filter(|u| !u.trim().is_empty()),
                    decision_id: String::new(),
                    rule_version: String::new(),
                    store_id: String::new(),
                    platform: String::new(),
                    work_epoch,
          last_error: None,
          created_at_ms: now,
          updated_at_ms: now,
        });
        // Prune oldest finished orders beyond the cap; active ones stay.
        while locked.store.work_orders.len() > MAX_WORK_ORDERS {
          match locked
            .store
            .work_orders
            .iter()
            .position(|o| !o.status.is_active())
          {
            Some(pos) => {
              locked.store.work_orders.remove(pos);
            }
            None => break,
          }
        }
      }
    }
    self.prism_snapshot(app, "create_work_order", "创建工单").await
  }

  pub async fn set_work_order_status(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
    status: WorkOrderStatus,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("更新工单状态").await?;
    if id.starts_with("cycle-") { return Err("请在工作台的执行跟踪中操作".into()); }
    let (actor, positions, username) = self.team_actor_context().await;
    let (order_position, order_created_by, order_group_id) = {
      let locked = self.inner.lock().await;
      match locked.store.work_orders.iter().find(|o| o.id == id) {
        Some(order) => (
          order.position.clone(),
          order.created_by.clone(),
          order.group_id.clone(),
        ),
        None => return Err("工单不存在（可能已被清理）".to_string()),
      }
    };
    if let Some(gid) = order_group_id.as_deref().filter(|g| !g.trim().is_empty()) {
      self.require_team_project_access("更新工单状态", gid, true).await?;
    }
    // SoD (super-ops approval_sod self_approval): creator cannot
    // approve their own order; admin/single-user exempt.
    if status == WorkOrderStatus::Done
      && !actor.is_admin()
      && order_created_by.as_deref() == Some(username.as_str())
      && !username.trim().is_empty()
    {
      self
        .audit_team_denied(&username, "审结自己创建的工单：SoD 自审禁止")
        .await;
      return Err("不能审结自己创建的工单（职责分离），请交独立主审/部门总监".to_string());
    }
    if !crate::team_accounts::position_matches(actor, &positions, order_position.as_deref()) {
      self
        .audit_team_denied(
          &username,
          &format!(
            "更新工单状态：工单岗位 {} 与本人岗位不匹配",
            order_position.as_deref().unwrap_or("")
          ),
        )
        .await;
      return Err(format!(
        "该工单属于岗位 {}，本人岗位不匹配，不能接单/改状态（管理员/部门总监豁免）",
        order_position.as_deref().unwrap_or("")
      ));
    }
    if status == WorkOrderStatus::Done
      && !crate::team_accounts::can_approve(actor, &positions)
    {
      // No pending-review status in the state machine yet: members may
      // advance an order but only reviewer/director (or admin) close it.
      self
        .audit_team_denied(
          &username,
          "更新工单状态为 done：普通成员不可审结（状态机暂无待审状态），需 reviewer/director 审结",
        )
        .await;
      return Err(
        "普通成员不能把工单标为完成（审结需独立主审/部门总监或管理员）；请推进后交审".to_string(),
      );
    }
    {
      let mut locked = self.inner.lock().await;
      let Some(order) = locked.store.work_orders.iter_mut().find(|o| o.id == id) else {
        return Err("工单不存在（可能已被清理）".to_string());
      };
      order.status = status;
      order.updated_at_ms = now_ms();
      if status != WorkOrderStatus::Failed {
        order.last_error = None;
      }
    }
    self.prism_snapshot(app, "set_work_order_status", "更新工单状态").await
  }

  /// Native replacement for plugin:pro|update_group_task_card_status.
  /// Frontend call shape: { groupId, cardId, status, owner }.
  pub async fn update_group_task_card_status(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    card_id: &str,
    status: GroupTaskCardStatus,
    owner: Option<AccountKey>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("更新任务卡状态").await?;
    self.require_team_project_access("更新任务卡状态", group_id, true).await?;
    {
      let mut locked = self.inner.lock().await;
      let Some(group) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
      else {
        return Err("群聊不存在".to_string());
      };
      let Some(card) = group.task_cards.iter_mut().find(|c| c.id == card_id) else {
        return Err("任务卡不存在".to_string());
      };
      card.status = status;
      if let Some(owner_key) = owner {
        card.current_owner = Some(owner_key);
      }
      card.updated_at_ms = now_ms();
    }
    self.prism_snapshot(app, "update_group_task_card_status", "更新任务卡状态").await
  }

  pub async fn save_tool_registry_entry(
    self: &Arc<Self>,
    app: &AppHandle,
    mut entry: ToolRegistryEntry,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("保存工具注册表").await?;
    entry.id = entry.id.trim().to_string();
    if entry.id.is_empty() {
      entry.id = format!("tool-{}", Uuid::new_v4().simple());
    }
    entry.name = entry.name.trim().to_string();
    if entry.name.is_empty() {
      return Err("请填写工具名称".to_string());
    }
    entry.command = entry.command.trim().to_string();
    entry.url = entry.url.trim().to_string();
    entry.timeout_secs = entry.timeout_secs.clamp(1, 3600);
    entry.workdir = entry
      .workdir
      .map(|w| w.trim().to_string())
      .filter(|w| !w.is_empty());
    entry.allowed_positions = crate::team_accounts::clean_positions(&entry.allowed_positions);
    // R3-13: backend env blacklist aligned with the frontend — direct
    // IPC / imported entries cannot store loader-hijack variables.
    let dangerous_env: Vec<&str> = entry
      .env
      .keys()
      .filter(|k| crate::prism_team::dangerous_tool_env_key(k))
      .map(String::as_str)
      .collect();
    if !dangerous_env.is_empty() {
      return Err(format!(
        "工具环境变量包含危险键（{}），已拒绝保存",
        dangerous_env.join("、")
      ));
    }
    if !entry.url.is_empty() {
      crate::prism_team::validate_outbound_url(&entry.url)?;
    }
    {
      let mut locked = self.inner.lock().await;
      // Masked env values echoed from a redacted snapshot keep the
      // live secret instead of overwriting it with the mask.
      if let Some(existing) = locked.store.tool_registry.iter().find(|t| t.id == entry.id) {
        for (key, value) in entry.env.iter_mut() {
          if crate::team_accounts::is_secret_mask(value) {
            if let Some(old) = existing.env.get(key) {
              *value = old.clone();
            }
          }
        }
      }
      let list = &mut locked.store.tool_registry;
      if let Some(pos) = list.iter().position(|t| t.id == entry.id) {
        list[pos] = entry;
      } else {
        if list.len() >= MAX_TOOL_REGISTRY {
          return Err(format!("工具注册表最多 {MAX_TOOL_REGISTRY} 条"));
        }
        list.push(entry);
      }
    }
    self.prism_snapshot(app, "save_tool_registry_entry", "保存工具注册表条目").await
  }

  pub async fn delete_tool_registry_entry(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("删除工具注册表条目").await?;
    {
      let mut locked = self.inner.lock().await;
      locked.store.tool_registry.retain(|t| t.id != id);
    }
    self.prism_snapshot(app, "delete_tool_registry_entry", "删除工具注册表条目").await
  }

  pub async fn run_registry_tool(&self, id: &str, input: &str) -> ToolRunResult {
    if let Err(err) = self.require_team_write("运行注册工具").await {
      return ToolRunResult {
        ok: false,
        output: String::new(),
        error: Some(err),
      };
    }
    let entry = {
      let locked = self.inner.lock().await;
      locked
        .store
        .tool_registry
        .iter()
        .find(|t| t.id == id)
        .cloned()
    };
    match entry {
      Some(entry) => {
        let (actor, positions, username) = self.team_actor_context().await;
        if !crate::team_accounts::tool_position_allowed(
          actor,
          &positions,
          &entry.allowed_positions,
        ) {
          self
            .audit_team_denied(
              &username,
              &format!(
                "运行注册工具 {}：岗位不匹配（允许 {}）",
                entry.id,
                entry.allowed_positions.join("、")
              ),
            )
            .await;
          return ToolRunResult {
            ok: false,
            output: String::new(),
            error: Some(format!(
              "该工具仅限岗位 {} 使用，本人岗位不匹配",
              entry.allowed_positions.join("、")
            )),
          };
        }
        let result = crate::prism_team::run_registry_tool(&entry, input).await;
        self
          .audit_team_write(
            "run_registry_tool",
            &format!(
              "运行注册工具 {} {}",
              entry.id,
              if result.ok { "成功" } else { "失败" }
            ),
          )
          .await;
        result
      }
      None => ToolRunResult {
        ok: false,
        output: String::new(),
        error: Some("工具不存在（可能已被删除）".to_string()),
      },
    }
  }


  // ---- PRISM roster / home todos / work-order edit / UI prefs ----
  // All write-gated by require_team_write: readonly and anonymous
  // (team mode, not logged in) are denied + audited; single-user mode
  // and logged-in admin/member pass.

  pub async fn save_prism_member(
    self: &Arc<Self>,
    app: &AppHandle,
    mut member: PrismMember,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("保存成员").await?;
    member.id = member.id.trim().to_string();
    if member.id.is_empty() {
      member.id = format!("prism-member-{}", Uuid::new_v4().simple());
    }
    member.name = member.name.trim().to_string();
    if member.name.is_empty() {
      return Err("请填写成员姓名".to_string());
    }
    member.title = member.title.trim().to_string();
    member.position_id = member.position_id.trim().to_ascii_lowercase();
    if !member.position_id.is_empty()
      && !crate::team_accounts::is_known_position(&member.position_id)
    {
      return Err(format!("未知岗位：{}", member.position_id));
    }
    member.avatar_char = member.avatar_char.trim().chars().take(8).collect();
    if member.avatar_char.is_empty() {
      member.avatar_char = member
        .name
        .chars()
        .next()
        .map(|c| c.to_string())
        .unwrap_or_default();
    }
    if let Some(account) = member.account.as_mut() {
      account.uuid = account.uuid.trim().to_string();
      if account.uuid.is_empty() {
        member.account = None;
      }
    }
    let now = now_ms();
    {
      let mut locked = self.inner.lock().await;
      // Saving a member also settles the seed flag: a roster built by
      // hand before first seeding must not gain the defaults later.
      locked.store.prism_members_seeded = true;
      let list = &mut locked.store.prism_members;
      if let Some(pos) = list.iter().position(|m| m.id == member.id) {
        member.created_at_ms = if list[pos].created_at_ms > 0 {
          list[pos].created_at_ms
        } else if member.created_at_ms > 0 {
          member.created_at_ms
        } else {
          now
        };
        member.updated_at_ms = now;
        list[pos] = member;
      } else {
        if list.len() >= MAX_PRISM_MEMBERS {
          return Err(format!("成员最多 {MAX_PRISM_MEMBERS} 个"));
        }
        if member.created_at_ms == 0 {
          member.created_at_ms = now;
        }
        member.updated_at_ms = now;
        list.push(member);
      }
    }
    self.prism_snapshot(app, "save_prism_member", "保存成员").await
  }

  pub async fn delete_prism_member(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("删除成员").await?;
    let id = id.trim();
    {
      let mut locked = self.inner.lock().await;
      locked.store.prism_members.retain(|m| m.id != id);
      locked.store.prism_members_seeded = true;
      // Roster-only delete: group history/messages stay untouched.
      // Member-role entries tagged [prism-role:<id>] keep their tag
      // (method injection / history attribution unchanged) and only
      // gain a （已移除） suffix so the UI can show the member is gone.
      let tag = format!("[prism-role:{id}]");
      for group in &mut locked.store.group_chats {
        for member_role in &mut group.member_roles {
          if member_role.role.contains(&tag)
            && !member_role.role.trim_end().ends_with("（已移除）")
          {
            member_role.role = format!("{}（已移除）", member_role.role.trim_end());
          }
        }
      }
    }
    self.prism_snapshot(app, "delete_prism_member", "删除成员").await
  }

  pub async fn save_home_todo(
    self: &Arc<Self>,
    app: &AppHandle,
    mut todo: HomeTodo,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("保存待办").await?;
    crate::storage::TaskSchedule {
      start_at_ms: todo.start_at_ms, due_at_ms: todo.due_at_ms, priority: todo.priority,
    }.validate()?;
    todo.id = todo.id.trim().to_string();
    if todo.id.is_empty() {
      todo.id = format!("home-todo-{}", Uuid::new_v4().simple());
    }
    todo.title = todo.title.trim().to_string();
    if todo.title.is_empty() {
      return Err("请填写待办标题".to_string());
    }
    todo.position_id = todo.position_id.trim().to_ascii_lowercase();
    let now = now_ms();
    {
      let mut locked = self.inner.lock().await;
      let list = &mut locked.store.home_todos;
      if let Some(pos) = list.iter().position(|t| t.id == todo.id) {
        // sortOrder 0 means "unset" (serde default): a partial edit
        // that omits it must not yank the todo to the top. Moving to
        // the top goes through reorder_home_todos.
        if todo.sort_order == 0 && list[pos].sort_order != 0 {
          todo.sort_order = list[pos].sort_order;
        }
        todo.created_at_ms = if list[pos].created_at_ms > 0 {
          list[pos].created_at_ms
        } else if todo.created_at_ms > 0 {
          todo.created_at_ms
        } else {
          now
        };
        todo.updated_at_ms = now;
        list[pos] = todo;
      } else {
        if list.len() >= MAX_HOME_TODOS {
          return Err(format!("待办最多 {MAX_HOME_TODOS} 条"));
        }
        if todo.sort_order == 0 && !list.is_empty() {
          todo.sort_order = list.iter().map(|t| t.sort_order).max().unwrap_or(0) + 1;
        }
        if todo.created_at_ms == 0 {
          todo.created_at_ms = now;
        }
        todo.updated_at_ms = now;
        list.push(todo);
      }
    }
    self.prism_snapshot(app, "save_home_todo", "保存待办").await
  }

  pub async fn delete_home_todo(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("删除待办").await?;
    {
      let mut locked = self.inner.lock().await;
      locked.store.home_todos.retain(|t| t.id != id);
    }
    self.prism_snapshot(app, "delete_home_todo", "删除待办").await
  }

  pub async fn reorder_home_todos(
    self: &Arc<Self>,
    app: &AppHandle,
    ids: Vec<String>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("重排待办").await?;
    let mut seen: HashSet<String> = HashSet::new();
    let ordered: Vec<String> = ids
      .into_iter()
      .map(|id| id.trim().to_string())
      .filter(|id| !id.is_empty() && seen.insert(id.clone()))
      .collect();
    {
      let mut locked = self.inner.lock().await;
      let list = &mut locked.store.home_todos;
      let mut next = ordered.len() as i64;
      // Unlisted todos keep their relative order after the listed ones.
      let mut unlisted: Vec<(i64, String)> = list
        .iter()
        .filter(|t| !seen.contains(&t.id))
        .map(|t| (t.sort_order, t.id.clone()))
        .collect();
      unlisted.sort();
      let unlisted_ids: Vec<String> = unlisted.into_iter().map(|(_, id)| id).collect();
      for todo in list.iter_mut() {
        if let Some(pos) = ordered.iter().position(|id| id == &todo.id) {
          todo.sort_order = pos as i64;
        }
      }
      for id in &unlisted_ids {
        if let Some(todo) = list.iter_mut().find(|t| &t.id == id) {
          todo.sort_order = next;
          next += 1;
        }
      }
    }
    self.prism_snapshot(app, "reorder_home_todos", "重排待办").await
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn update_work_order(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
    title: Option<String>,
    content: Option<String>,
    position: Option<String>,
    status: Option<WorkOrderStatus>,
    schedule: Option<crate::storage::TaskSchedule>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("编辑工单").await?;
    if id.starts_with("cycle-") { return Err("请在工作台的执行跟踪中操作".into()); }
    if let Some(plan) = &schedule { plan.validate()?; }
    {
      let (actor, positions, username) = self.team_actor_context().await;
      let (order_group_id, order_position, order_created_by) = {
        let locked = self.inner.lock().await;
        match locked.store.work_orders.iter().find(|o| o.id == id) {
          Some(order) => (
            order.group_id.clone(),
            order.position.clone(),
            order.created_by.clone(),
          ),
          None => return Err("工单不存在（可能已被清理）".to_string()),
        }
      };
      if let Some(gid) = order_group_id.as_deref().filter(|g| !g.trim().is_empty()) {
        self.require_team_project_access("编辑工单", gid, true).await?;
      }
      let is_creator = order_created_by.as_deref() == Some(username.as_str())
        && !username.trim().is_empty();
      if !actor.is_admin()
        && !is_creator
        && !crate::team_accounts::position_matches(actor, &positions, order_position.as_deref())
      {
        return Err("该工单不属于本人岗位/创建人，不能编辑（管理员/部门总监豁免）".to_string());
      }
      // Reassigning or clearing the position is dispatch: director,
      // admin, or assigning to one's own position only.
      if let Some(raw_position) = position.as_deref() {
        let clean = raw_position.trim().to_ascii_lowercase();
        let allowed = actor.is_admin()
          || crate::team_accounts::can_dispatch(actor, &positions)
          || (!clean.is_empty() && crate::team_accounts::has_position(&positions, &clean));
        if !allowed {
          return Err("无派单权限，不能改派/清空工单岗位".to_string());
        }
      }
    }
    // Some("") clears the position; Some(known) assigns; unknown errors.
    let position = match position {
      Some(raw) => {
        let clean = raw.trim().to_ascii_lowercase();
        if clean.is_empty() {
          Some(None)
        } else if crate::team_accounts::is_known_position(&clean) {
          Some(Some(clean))
        } else {
          return Err(format!("未知岗位：{clean}"));
        }
      }
      None => None,
    };
    if let Some(new_status) = status {
      if new_status == WorkOrderStatus::Done {
        // Closing an order here must not bypass the approval gates in
        // set_work_order_status (SoD + reviewer/director approval).
        let (actor, positions, username) = self.team_actor_context().await;
        let (current_status, created_by) = {
          let locked = self.inner.lock().await;
          match locked.store.work_orders.iter().find(|o| o.id == id) {
            Some(order) => (order.status, order.created_by.clone()),
            None => return Err("工单不存在（可能已被清理）".to_string()),
          }
        };
        if current_status != WorkOrderStatus::Done {
          if !actor.is_admin()
            && created_by.as_deref() == Some(username.as_str())
            && !username.trim().is_empty()
          {
            self
              .audit_team_denied(&username, "编辑工单审结自己创建的工单：SoD 自审禁止")
              .await;
            return Err("不能审结自己创建的工单（职责分离），请交独立主审/部门总监".to_string());
          }
          if !crate::team_accounts::can_approve(actor, &positions) {
            self
              .audit_team_denied(
                &username,
                "编辑工单状态为 done：普通成员不可审结，需 reviewer/director 审结",
              )
              .await;
            return Err(
              "普通成员不能把工单标为完成（审结需独立主审/部门总监或管理员）；请推进后交审"
                .to_string(),
            );
          }
        }
      }
    }
    {
      let mut locked = self.inner.lock().await;
      let Some(order) = locked.store.work_orders.iter_mut().find(|o| o.id == id) else {
        return Err("工单不存在（可能已被清理）".to_string());
      };
      if let Some(plan) = schedule { order.schedule = Some(plan); }
      if let Some(title) = title {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
          order.title = trimmed.chars().take(200).collect();
        }
      }
      if let Some(content) = content {
        order.content = content;
      }
      if let Some(position) = position {
        order.position = position;
      }
      if let Some(status) = status {
        order.status = status;
        if status != WorkOrderStatus::Failed {
          order.last_error = None;
        }
      }
      order.updated_at_ms = now_ms();
    }
    self.prism_snapshot(app, "update_work_order", "编辑工单").await
  }

  pub async fn delete_work_order(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("删除工单").await?;
    if id.starts_with("cycle-") { return Err("请在工作台的执行跟踪中操作".into()); }
    {
      let (actor, positions, username) = self.team_actor_context().await;
      let order = {
        let locked = self.inner.lock().await;
        locked.store.work_orders.iter().find(|o| o.id == id).cloned()
      };
      if let Some(order) = order {
        if let Some(gid) = order.group_id.as_deref().filter(|g| !g.trim().is_empty()) {
          self.require_team_project_access("删除工单", gid, true).await?;
        }
        let is_creator = order.created_by.as_deref() == Some(username.as_str())
          && !username.trim().is_empty();
        if !actor.is_admin()
          && !is_creator
          && !crate::team_accounts::position_matches(actor, &positions, order.position.as_deref())
        {
          return Err("该工单不属于本人岗位/创建人，不能删除（管理员/部门总监豁免）".to_string());
        }
      }
      let mut locked = self.inner.lock().await;
      locked.store.work_orders.retain(|o| o.id != id);
    }
    self.prism_snapshot(app, "delete_work_order", "删除工单").await
  }

  pub async fn save_activity_prefs(
    self: &Arc<Self>,
    app: &AppHandle,
    prefs: ActivityPrefs,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("保存动态偏好").await?;
    let prefs = ActivityPrefs {
      hidden_ids: clean_pref_ids(prefs.hidden_ids),
      pinned_ids: clean_pref_ids(prefs.pinned_ids),
      cleared_before_ms: prefs.cleared_before_ms,
    };
    {
      let mut locked = self.inner.lock().await;
      locked.store.activity_prefs = prefs;
    }
    self.prism_snapshot(app, "save_activity_prefs", "保存动态偏好").await
  }

  pub async fn save_project_card_prefs(
    self: &Arc<Self>,
    app: &AppHandle,
    prefs: ProjectCardPrefs,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("保存项目卡偏好").await?;
    let mut custom_names = std::collections::BTreeMap::new();
    for (key, value) in prefs.custom_names {
      let key = key.trim().to_string();
      if key.is_empty() || custom_names.contains_key(&key) {
        continue;
      }
      custom_names.insert(key, value);
      if custom_names.len() >= MAX_PREF_IDS {
        break;
      }
    }
    let prefs = ProjectCardPrefs {
      hidden_group_ids: clean_pref_ids(prefs.hidden_group_ids),
      custom_names,
      order: clean_pref_ids(prefs.order),
    };
    {
      let mut locked = self.inner.lock().await;
      locked.store.project_card_prefs = prefs;
    }
    self.prism_snapshot(app, "save_project_card_prefs", "保存项目卡偏好").await
  }

  async fn sync_gateway_runtime(&self) {
    let (config, upstreams) = {
      let locked = self.inner.lock().await;
      (
        locked.store.settings.local_gateway.clone(),
        locked.store.gateway_upstreams.clone(),
      )
    };
    self.local_gateway.sync(config, upstreams).await;
  }

  pub async fn save_gateway_upstream(
    self: &Arc<Self>,
    app: &AppHandle,
    mut upstream: GatewayUpstream,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("保存网关上游").await?;
    upstream.id = upstream.id.trim().to_string();
    if upstream.id.is_empty() {
      upstream.id = format!("upstream-{}", Uuid::new_v4().simple());
    }
    upstream.name = upstream.name.trim().to_string();
    if upstream.name.is_empty() {
      upstream.name = upstream.id.clone();
    }
    upstream.base_url = upstream.base_url.trim().trim_end_matches('/').to_string();
    if !upstream.base_url.is_empty() {
      // Self-configured private/loopback upstreams (local models) are
      // allowed; cloud metadata / link-local targets are not.
      crate::prism_team::validate_outbound_url(&upstream.base_url)?;
    }
    upstream.model_map = upstream
      .model_map
      .into_iter()
      .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
      .filter(|(k, v)| !k.is_empty() && !v.is_empty())
      .collect();
    {
      let mut locked = self.inner.lock().await;
      if crate::team_accounts::is_secret_mask(&upstream.api_key) {
        if let Some(existing) = locked
          .store
          .gateway_upstreams
          .iter()
          .find(|u| u.id == upstream.id)
        {
          upstream.api_key = existing.api_key.clone();
        }
      }
      let list = &mut locked.store.gateway_upstreams;
      if let Some(pos) = list.iter().position(|u| u.id == upstream.id) {
        list[pos] = upstream;
      } else {
        if list.len() >= MAX_GATEWAY_UPSTREAMS {
          return Err(format!("网关上游最多 {MAX_GATEWAY_UPSTREAMS} 个"));
        }
        list.push(upstream);
      }
    }
    let snap = self.prism_snapshot(app, "save_gateway_upstream", "保存网关上游").await?;
    self.sync_gateway_runtime().await;
    Ok(snap)
  }

  pub async fn delete_gateway_upstream(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_admin("删除网关上游").await?;
    {
      let mut locked = self.inner.lock().await;
      locked.store.gateway_upstreams.retain(|u| u.id != id);
    }
    let snap = self.prism_snapshot(app, "delete_gateway_upstream", "删除网关上游").await?;
    self.sync_gateway_runtime().await;
    Ok(snap)
  }

  // ---- Native local gateway (plugin:pro replacement) ----
  // Frontend call shapes (src/main.ts):
  //   get_local_gateway_status {} -> LocalGatewayStatus
  //   update_local_gateway_config { config, regenerateKey } -> LocalGatewayStatus
  //   test_local_gateway_pool { poolId } -> LocalGatewayPoolTestResult

  pub async fn get_local_gateway_status(&self) -> LocalGatewayStatus {
    let mut status = self.local_gateway.status();
    if !self.team_actor_is_admin().await {
      status.api_key = crate::team_accounts::mask_secret(&status.api_key);
    }
    status
  }

  pub async fn update_local_gateway_config(
    self: &Arc<Self>,
    app: &AppHandle,
    mut config: LocalGatewayConfig,
    mut regenerate_key: bool,
  ) -> Result<LocalGatewayStatus, String> {
    self.require_team_admin("更新本地网关配置").await?;
    if config.port < 1024 {
      config.port = crate::storage::default_local_gateway_port();
    }
    // Dedupe pool ids (first wins) so persistence cannot fail on repeats.
    let mut seen_pools: HashSet<String> = HashSet::new();
    config.pools.retain(|pool| {
      !pool.id.trim().is_empty() && seen_pools.insert(pool.id.clone())
    });
    for pool in &mut config.pools {
      pool.account_keys.retain(|k| !k.trim().is_empty());
    }
    if crate::team_accounts::is_secret_mask(&config.api_key) {
      let locked = self.inner.lock().await;
      config.api_key = locked.store.settings.local_gateway.api_key.clone();
    }
    if config.allow_lan && config.api_key.trim().chars().count() < 16 && !regenerate_key {
      // R2-10: LAN binding must never run with an empty/weak key;
      // generate a strong one below instead.
      regenerate_key = true;
    }
    if regenerate_key || config.api_key.trim().is_empty() {
      config.api_key = format!(
        "sk-{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
      );
    }
    {
      let mut locked = self.inner.lock().await;
      locked.store.settings.local_gateway = config;
      locked.persist_metadata()?;
      self.mark_store_dirty();
    }
    self.sync_gateway_runtime().await;
    self
      .audit_team_write("update_local_gateway_config", "更新本地网关配置")
      .await;
    let snap = self.get_snapshot().await;
    self.emit_snapshot(app, &snap);
    Ok(self.local_gateway.status())
  }

  pub async fn test_local_gateway_pool(&self, pool_id: &str) -> LocalGatewayPoolTestResult {
    if let Err(err) = self.require_team_admin("测试本地网关").await {
      return LocalGatewayPoolTestResult {
        ok: false,
        account_label: None,
        reply_preview: None,
        latency_ms: 0,
        error: Some(err),
      };
    }
    // Make sure the runtime sees the latest stored pools/upstreams even if
    // the gateway was never enabled this session.
    let (config, upstreams) = {
      let locked = self.inner.lock().await;
      (
        locked.store.settings.local_gateway.clone(),
        locked.store.gateway_upstreams.clone(),
      )
    };
    // Selection/test works while the HTTP service is off too: sync()
    // with enabled=false only refreshes shared state, no listener.
    self.local_gateway.sync(config, upstreams).await;
    self.local_gateway.test_pool(pool_id).await
  }
}
