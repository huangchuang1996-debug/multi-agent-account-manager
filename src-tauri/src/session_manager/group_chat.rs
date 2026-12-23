use super::team_accounts::audit_team_write_locked;
use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum GroupReplyChainOutcome {
  Pending,
  Failed(String),
  Complete(String),
}

/// R3-10: truncate shared_context to `limit` chars without eating
/// the system region. The auto-team protocol block, paused/temp/
/// template marks and done marks live in the same string as user
/// knowledge; naive head/tail truncation dropped the protocol (lead
/// never sees how to recruit) or the done marks (replay window on
/// another device). System lines are partitioned out, user text is
/// truncated to the remaining budget (head for full replace, tail
/// for append), then the system region is re-attached. Oldest done
/// marks are dropped first when they alone would crowd out the rest
/// (the local processed-set still guards replays).
pub(super) fn truncate_shared_context(raw: &str, limit: usize, keep_tail: bool) -> String {
  let trimmed = raw.trim();
  if trimmed.chars().count() <= limit {
    return trimmed.to_string();
  }
  fn is_system_line(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("[prism-auto-team:paused]")
      || t.starts_with("[prism-temp:")
      || t.starts_with("[prism-template:")
      || t.starts_with("[prism-template]")
  }
  fn is_done_line(line: &str) -> bool {
    line.trim().starts_with("[prism-auto-team-done:")
  }
  fn is_protocol_header(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("[prism-auto-team-protocol") || t == "[自主开团协议]"
  }
  let lines: Vec<&str> = trimmed.lines().collect();
  let mut protocol_block: Option<String> = None;
  let mut system_lines: Vec<String> = Vec::new();
  let mut done_lines: Vec<String> = Vec::new();
  let mut user_lines: Vec<&str> = Vec::new();
  let mut i = 0;
  while i < lines.len() {
    let line = lines[i];
    if is_protocol_header(line) && protocol_block.is_none() {
      // Protocol block: header plus its following non-empty,
      // non-system lines (the v1 text is 7 lines; cap at 12).
      let mut block = vec![line.trim().to_string()];
      let mut j = i + 1;
      while j < lines.len()
        && block.len() <= 12
        && !lines[j].trim().is_empty()
        && !is_system_line(lines[j])
        && !is_done_line(lines[j])
        && !is_protocol_header(lines[j])
      {
        block.push(lines[j].trim().to_string());
        j += 1;
      }
      protocol_block = Some(block.join("\n"));
      i = j;
      continue;
    }
    if is_done_line(line) {
      done_lines.push(line.trim().to_string());
    } else if is_system_line(line) {
      system_lines.push(line.trim().to_string());
    } else {
      user_lines.push(line);
    }
    i += 1;
  }
  // Done marks get at most a quarter of the budget, newest kept.
  let done_budget = limit / 4;
  let mut done_chars: usize = done_lines.iter().map(|l| l.chars().count() + 1).sum();
  while done_chars > done_budget && !done_lines.is_empty() {
    let dropped = done_lines.remove(0);
    done_chars -= dropped.chars().count() + 1;
  }
  let mut system_parts: Vec<String> = Vec::new();
  if let Some(block) = protocol_block {
    system_parts.push(block);
  }
  system_parts.extend(system_lines);
  system_parts.extend(done_lines);
  let system_text = system_parts.join("\n");
  let system_chars = system_text.chars().count();
  if system_chars >= limit {
    // Pathological: system region alone overflows. Keep its head
    // (protocol first) rather than dropping it entirely.
    return system_text.chars().take(limit).collect();
  }
  let user_text = user_lines.join("\n");
  let user_text = user_text.trim();
  let separator = if system_text.is_empty() || user_text.is_empty() { 0 } else { 2 };
  let user_budget = limit - system_chars - separator;
  let truncated_user: String = if user_text.chars().count() <= user_budget {
    user_text.to_string()
  } else if keep_tail {
    let skip = user_text.chars().count() - user_budget;
    user_text.chars().skip(skip).collect::<String>().trim_start().to_string()
  } else {
    user_text.chars().take(user_budget).collect::<String>().trim_end().to_string()
  };
  match (truncated_user.is_empty(), system_text.is_empty()) {
    (true, _) => system_text,
    (_, true) => truncated_user,
    _ => format!("{truncated_user}\n\n{system_text}"),
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum GroupDesktopRouteIntent {
  Discussion,
  OwnVm,
  SpecifiedDevice,
  NeedsClarification,
}

pub(super) const GROUP_DESKTOP_CLARIFICATION_SECTION: &str = "[电脑目标待澄清]\n用户可能在请求电脑、虚拟机或云设备操作，但本轮没有明确目标设备。请先简短询问要使用本机、成员本人 VM，还是哪台已授权设备；目标明确前不要执行或声称已执行电脑操作，只输出澄清问题。";
pub(super) const GROUP_DESKTOP_UNAVAILABLE_SECTION: &str = "[电脑目标不可用]\n本轮明确指定电脑/设备操作，但当前成员通道没有可用的授权桌面控制目标。请先确认成员通道、目标设备与本轮授权；不要执行或声称已执行电脑操作。";

fn compact_desktop_route_text(raw: &str) -> String {
  raw.chars()
    .filter(|c| c.is_alphanumeric())
    .flat_map(|c| c.to_lowercase())
    .collect()
}

fn contains_ascii_word(text: &str, needle: &str) -> bool {
  text.match_indices(needle).any(|(start, _)| {
    let before = text[..start]
      .chars()
      .next_back()
      .is_none_or(|c| !c.is_ascii_alphanumeric());
    let after = text[start + needle.len()..]
      .chars()
      .next()
      .is_none_or(|c| !c.is_ascii_alphanumeric());
    before && after
  })
}

fn mentions_numbered_cloud_target(compact: &str) -> bool {
  if compact.contains("cloud") {
    return true;
  }
  let chars: Vec<char> = compact.chars().collect();
  chars.iter().enumerate().any(|(idx, c)| {
    *c == '云'
      && chars.get(idx + 1).is_some_and(|next| {
        (*next).is_ascii_digit()
          || matches!(*next, '零' | '一' | '二' | '两' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十')
      })
  })
}

fn mentions_numbered_device(compact: &str) -> bool {
  ["号电脑", "号主机", "号设备", "号机", "号vm"]
    .iter()
    .any(|word| compact.contains(word))
}

pub(super) fn classify_group_desktop_route_intent(
  question: &str,
  remote_hosts: &[(String, String, String)],
) -> GroupDesktopRouteIntent {
  let lower = question.trim().to_lowercase();
  if lower.is_empty() {
    return GroupDesktopRouteIntent::Discussion;
  }
  let compact = compact_desktop_route_text(&lower);
  if compact.is_empty() {
    return GroupDesktopRouteIntent::Discussion;
  }

  let cloud_target = mentions_numbered_cloud_target(&compact);
  let apple_platform = ["mac", "macos", "macbook", "imac"]
    .iter()
    .any(|word| contains_ascii_word(&lower, word))
    && !compact.contains("mac地址");
  let platform_mentioned = apple_platform
    || ["windows", "win", "win10", "win11", "linux", "ubuntu", "debian"]
      .iter()
      .any(|word| contains_ascii_word(&lower, word));
  let surface_mentioned = [
    "电脑", "计算机", "桌面", "屏幕", "显示器", "文件", "文件夹", "目录", "终端", "命令行", "控制台",
    "剪贴板", "窗口", "鼠标", "键盘", "浏览器", "网页", "应用", "软件", "虚拟机", "云机", "主机", "设备", "vm",
  ]
    .iter()
    .any(|word| compact.contains(word))
    || platform_mentioned;
  let direct_desktop_action = [
    "截图", "截屏", "点击", "双击", "右键", "拖动", "滚动", "滚屏", "输入文字", "敲键盘", "快捷键",
    "执行命令", "运行命令", "查看屏幕", "读取文件", "写入文件", "复制文件", "移动文件", "删除文件",
    "打开文件", "控制电脑", "操作电脑", "远程控制", "desktop",
  ]
    .iter()
    .any(|word| compact.contains(word));
  let lookup_action = [
    "查", "查看", "检查", "看", "看下", "看看", "打开", "登录", "登陆", "操作", "控制", "运行", "执行", "读取",
    "巡检", "核对", "处理", "访问", "进入",
  ]
    .iter()
    .any(|word| compact.contains(word));
  let has_action_intent = direct_desktop_action
    || ((surface_mentioned || cloud_target) && lookup_action);
  if !has_action_intent {
    return GroupDesktopRouteIntent::Discussion;
  }

  let own_vm = [
    "各自vm", "各自的vm", "自己vm", "自己的vm", "本人vm", "本席vm", "本席的vm", "本席位vm", "你的vm", "你们vm", "成员vm", "每台vm",
    "各自虚拟机", "各自的虚拟机", "自己的虚拟机", "本人虚拟机", "本席虚拟机", "你的虚拟机", "你们自己的虚拟机",
    "各自云机", "各自的云机", "自己云机", "自己的云机", "本人云机", "本席云机", "你的云机",
    "各自电脑", "各自的电脑", "自己电脑", "自己的电脑", "本人电脑", "本席电脑", "你的电脑", "你们自己的电脑",
    "用自己电脑", "用各自电脑", "用自己的电脑", "使用自己的电脑",
  ]
    .iter()
    .any(|word| compact.contains(word));
  if own_vm {
    return GroupDesktopRouteIntent::OwnVm;
  }

  let host_specified = remote_hosts.iter().any(|(id, name, _)| {
    let compact_id = compact_desktop_route_text(id);
    let compact_name = compact_desktop_route_text(name);
    (compact_id.chars().count() >= 4 && compact.contains(&compact_id))
      || (compact_name.chars().count() >= 2 && compact.contains(&compact_name))
  });
  let local_specified = ["本机", "这台电脑", "当前电脑", "本地电脑", "本地主机", "这台设备", "当前设备", "我的电脑", "用户电脑"]
    .iter()
    .any(|word| compact.contains(word));
  if host_specified || platform_mentioned || local_specified || mentions_numbered_device(&compact) {
    return GroupDesktopRouteIntent::SpecifiedDevice;
  }
  if cloud_target {
    return GroupDesktopRouteIntent::NeedsClarification;
  }
  GroupDesktopRouteIntent::NeedsClarification
}

impl SessionManager {
  pub(crate) fn normalize_group_member_key(raw: &AccountKey) -> Option<AccountKey> {
    if raw.provider_id.is_cue() {
      let (base, role) = parse_cue_role_uuid(&raw.uuid)?;
      let uuid = match role {
        Some(uid) => format_cue_role_uuid(&base, &uid),
        None => base,
      };
      Some(AccountKey {
        provider_id: raw.provider_id.clone(),
        uuid,
      })
    } else {
      normalize_uuid(&raw.uuid).map(|uuid| AccountKey {
        provider_id: raw.provider_id.clone(),
        uuid,
      })
    }
  }

  pub(super) fn is_group_continuation_question(clean_question: &str) -> bool {
    let trimmed = clean_question.trim();
    ["继续","接上","接着","刚才","上次","上一条","前面","再改","刚刚"].iter()
      .any(|word| trimmed.starts_with(word))
      || matches!(trimmed, "请看下" | "帮我看看" | "请看一下")
      || trimmed.contains("说的合理吗")
  }

  pub(super) fn validate_group_reply_target<'a>(
    group: &'a GroupChatRecord,
    reply_to_id: Option<&str>,
  ) -> Result<Option<&'a GroupChatMessage>, String> {
    let Some(raw) = reply_to_id.map(str::trim).filter(|s| !s.is_empty()) else {
      return Ok(None);
    };
    group
      .messages
      .iter()
      .find(|m| m.id == raw && !m.content.trim().is_empty())
      .map(Some)
      .ok_or_else(|| "引用的原消息已不存在或不在当前群聊，请重新选择引用".to_string())
  }

  fn resolve_quote_anchor<'a>(
    group: &'a GroupChatRecord,
    quoted: &'a GroupChatMessage,
  ) -> &'a GroupChatMessage {
    let mut anchor = quoted;
    let mut seen = HashSet::from([quoted.id.as_str()]);
    for _ in 0..32 {
      if anchor.role != "user" {
        break;
      }
      let Some(next_id) = anchor.reply_to_id.as_deref() else {
        break;
      };
      let Some(next) = group.messages.iter().find(|m| m.id == next_id) else {
        break;
      };
      if !seen.insert(next.id.as_str()) {
        break;
      }
      anchor = next;
    }
    anchor
  }

  pub(super) fn group_message_task_root(
    group: &GroupChatRecord,
    message: &GroupChatMessage,
  ) -> Option<String> {
    if message.role == "user" {
      return Some(message.id.clone());
    }
    if let Some(root) = message.task.as_ref().map(|task| task.user_msg_id.as_str()) {
      if group.messages.iter().any(|m| m.id == root && m.role == "user") {
        return Some(root.to_string());
      }
    }
    let pos = group.messages.iter().position(|m| m.id == message.id)?;
    group.messages[..pos]
      .iter()
      .rev()
      .find(|m| m.role == "user")
      .map(|m| m.id.clone())
  }

  fn resolve_task_chain_roots(
    group: &GroupChatRecord,
    message: &GroupChatMessage,
  ) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    let mut current = message;
    let mut seen_messages = HashSet::from([message.id.as_str()]);
    for _ in 0..32 {
      let Some(root_id) = Self::group_message_task_root(group, current) else {
        break;
      };
      if roots.iter().any(|existing| existing == &root_id) {
        break;
      }
      roots.push(root_id.clone());
      let Some(root_message) = group
        .messages
        .iter()
        .find(|m| m.id.as_str() == root_id.as_str() && m.role == "user")
      else {
        break;
      };
      let Some(next_id) = root_message.reply_to_id.as_deref() else {
        break;
      };
      let Some(next) = group.messages.iter().find(|m| m.id == next_id) else {
        break;
      };
      if !seen_messages.insert(next.id.as_str()) {
        break;
      }
      current = next;
    }
    roots
  }

  pub(super) fn resolve_quoted_task_root(
    group: &GroupChatRecord,
    user_message: &GroupChatMessage,
  ) -> Option<String> {
    let quoted_id = user_message.reply_to_id.as_deref()?;
    let quoted = group.messages.iter().find(|m| m.id == quoted_id)?;
    Self::resolve_task_chain_roots(group, quoted).last().cloned()
  }

  pub(super) fn resolve_quoted_continuation_targets(
    group: &GroupChatRecord,
    quoted: &GroupChatMessage,
    eligible_members: &[(AccountKey, String)],
  ) -> Result<Vec<AccountKey>, String> {
    let anchor = Self::resolve_quote_anchor(group, quoted);
    if anchor.role == "assistant" {
      let sender = anchor
        .sender
        .as_ref()
        .ok_or_else(|| "引用消息缺少原成员身份，已停止发送，避免误投".to_string())?;
      if let Some((key, _)) = eligible_members.iter().find(|(key, _)| key == sender) {
        return Ok(vec![key.clone()]);
      }
      return Err("引用的成员已离开群聊或当前不可用，已停止发送，避免误投".to_string());
    }
    if anchor.role == "user" {
      let mut keys: Vec<AccountKey> = Vec::new();
      for target in &anchor.targets {
        if keys.iter().any(|existing| existing == target) {
          continue;
        }
        if eligible_members.iter().any(|(key, _)| key == target) {
          keys.push(target.clone());
        }
      }
      if keys.is_empty() {
        return Err("引用原任务的成员已离开群聊或当前不可用，已停止发送，避免误投".to_string());
      }
      return Ok(keys);
    }
    Err("引用消息缺少可绑定的原任务成员，已停止发送，避免误投".to_string())
  }

  fn group_user_message_targets_member(message: &GroupChatMessage, member_key: &AccountKey) -> bool {
    message.targets.is_empty() || message.targets.iter().any(|key| key == member_key)
  }

  pub(super) fn select_continuation_root(
    group: &GroupChatRecord,
    user_msg_id: &str,
    member_key: &AccountKey,
  ) -> Option<String> {
    let root_pos = group.messages.iter().position(|m| m.id == user_msg_id && m.role == "user")?;
    let targeted_owned: Vec<&GroupChatMessage> = group.messages[..root_pos]
      .iter()
      .filter(|m| m.role == "user" && Self::group_user_message_targets_member(m, member_key))
      .collect();
    // A member newly pulled into the discussion has no previously targeted
    // user message; continuation words still refer to the recent discussion.
    // Fall back to all prior user chains with the same active/most-recent
    // disambiguation instead of dropping the context silently.
    let fallback: Vec<&GroupChatMessage>;
    let cross_fallback = group.cross_member_context;
    let targeted: &[&GroupChatMessage] = if targeted_owned.is_empty() && cross_fallback {
      fallback = group.messages[..root_pos]
        .iter()
        .filter(|m| m.role == "user")
        .collect();
      &fallback
    } else {
      &targeted_owned
    };
    if targeted.is_empty() {
      return None;
    }

    let mut inferred_root: Option<&str> = None;
    let mut active_roots: HashSet<String> = HashSet::new();
    for message in &group.messages {
      if message.role == "user" {
        inferred_root = Some(message.id.as_str());
        continue;
      }
      if message.role != "assistant"
        || !matches!(
          message.status,
          GroupReplyStatus::Queued
            | GroupReplyStatus::Sending
            | GroupReplyStatus::Streaming
            | GroupReplyStatus::WaitingApproval
        )
      {
        continue;
      }
      if let Some(root) = message
        .task
        .as_ref()
        .map(|task| task.user_msg_id.as_str())
        .or(inferred_root)
      {
        active_roots.insert(root.to_string());
      }
    }

    let active_targeted: Vec<&&GroupChatMessage> = targeted
      .iter()
      .filter(|message| active_roots.contains(&message.id))
      .collect();
    match active_targeted.len() {
      1 => Some(active_targeted[0].id.clone()),
      0 => targeted.last().map(|message| message.id.clone()),
      _ => None,
    }
  }

  pub(super) fn latest_active_group_task_root(group: &GroupChatRecord) -> Option<String> {
    group
      .messages
      .iter()
      .rev()
      .find(|message| {
        message.role == "assistant"
          && matches!(
            message.status,
            GroupReplyStatus::Queued
              | GroupReplyStatus::Sending
              | GroupReplyStatus::Streaming
              | GroupReplyStatus::WaitingApproval
          )
      })
      .and_then(|message| Self::group_message_task_root(group, message))
  }

  pub(super) fn group_task_stop_message_ids(
    group: &GroupChatRecord,
    root_user_msg_id: &str,
  ) -> Vec<String> {
    group
      .messages
      .iter()
      .filter(|message| {
        message.role == "assistant"
          && matches!(
            message.status,
            GroupReplyStatus::Queued
              | GroupReplyStatus::Sending
              | GroupReplyStatus::Streaming
              | GroupReplyStatus::WaitingApproval
          )
          && Self::group_message_task_root(group, message)
            .is_some_and(|root| root == root_user_msg_id)
      })
      .map(|message| message.id.clone())
      .collect()
  }

  pub(super) fn find_group_member_account_locked<'a>(
    locked: &'a InnerState,
    key: &AccountKey,
  ) -> Option<&'a AccountRecord> {
    let base = base_account_key(key);
    locked
      .store
      .accounts
      .iter()
      .find(|a| a.provider_id == base.provider_id && a.uuid == base.uuid)
  }

  pub(crate) fn resolve_member_alias_locked(locked: &InnerState, key: &AccountKey) -> Option<String> {
    if key.provider_id.is_external() {
      locked
        .store
        .external_agents
        .iter()
        .find(|e| e.account_key() == *key)
        .map(|e| e.name.clone())
    } else {
      let acc = Self::find_group_member_account_locked(locked, key)?;
      if let Some(role_uid) = cue_role_uid_from_key(key) {
        if let Some(prof) = acc.cue_agents.iter().find(|p| p.agent_uid == role_uid) {
          let role_name = prof.name.trim();
          if !role_name.is_empty() {
            return Some(format!("{}·{}", role_name, acc.alias.trim()));
          }
        }
      }
      Some(acc.alias.clone())
    }
  }

  pub(super) fn is_account_group_eligible(acc: &AccountRecord, now: u64) -> bool {
    resolve_provider(&acc.provider_id).is_some_and(|s| s.info.enabled)
      && acc.auth_state == AuthState::Authenticated
      && acc.cookie_expires_at_ms.is_none_or(|exp| exp > now)
  }

  /// H08-R4：成员资格变化时的配置保留纯函数（合并/同步/编辑三路共用）——
  /// 仅保留【此前已授权】且【成员仍在替换后群内】的配置；
  /// 被移出成员的配置随成员资格一并终止，重新加回不复活。
  pub(crate) fn retain_persona_configs_for_members(
    configs: Vec<GroupPersonaConfig>,
    members: &[AccountKey],
  ) -> Vec<GroupPersonaConfig> {
    configs
      .into_iter()
      .filter(|c| members.contains(&c.member))
      .collect()
  }

  pub(super) fn normalize_group_members(
    locked: &InnerState,
    raw_members: Vec<AccountKey>,
    allowed_existing: Option<&[AccountKey]>,
  ) -> Result<Vec<AccountKey>, String> {
    let now = now_ms();
    let mut members = Vec::new();
    for raw in raw_members {
      let Some(key) = Self::normalize_group_member_key(&raw) else {
        continue;
      };
      if members.contains(&key) {
        continue;
      }
      if key.provider_id.is_external() {
        let Some(agent) = locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == key)
        else {
          return Err("所选 API/CLI 成员不存在或已被移除".to_string());
        };
        // R2-03: a team member must not pull a LocalCli / computer-use
        // agent into a group they create or edit. Agents an admin
        // already placed (allowed_existing) may stay; triggering them
        // is separately gated at send/execution time.
        let already_member = allowed_existing.is_some_and(|ex| ex.contains(&key));
        if agent.is_execution_agent()
          && !already_member
          && !super::team_accounts::locked_actor(locked).is_admin()
        {
          return Err(format!(
            "成员不能把本地 CLI / 电脑操控智能体「{}」拉入群聊，请联系管理员添加",
            agent.name
          ));
        }
        members.push(key);
        continue;
      }
      let Some(acc) = Self::find_group_member_account_locked(locked, &key) else {
        return Err("所选账号不存在或已被移除".to_string());
      };
      if acc.auth_state == AuthState::LoggedOut {
        return Err(format!("账号「{}」已退出登录，不能加入群聊", acc.alias));
      }
      let already_member = allowed_existing.is_some_and(|ex| ex.contains(&key));
      if !already_member && !Self::is_account_group_eligible(acc, now) {
        return Err(format!(
          "账号「{}」尚未完成有效登录（或登录态已过期）",
          acc.alias
        ));
      }
      if let Some(role_uid) = cue_role_uid_from_key(&key) {
        if !already_member && !acc.cue_agents.iter().any(|p| p.agent_uid == role_uid) {
          return Err(format!("账号「{}」中未找到所选 Cue 角色", acc.alias));
        }
      }
      members.push(key);
    }

    if members.is_empty() {
      return Err("请至少选择 1 个可用成员".to_string());
    }
    if members.len() > MAX_GROUP_MEMBERS {
      return Err(format!("单个群聊最多支持 {} 个成员", MAX_GROUP_MEMBERS));
    }
    Ok(members)
  }

  pub(super) fn set_group_window_title(app: &AppHandle, group_name: Option<&str>) {
    #[cfg(desktop)]
    if let Some(main_win) = app.get_window("main") {
      let title = match group_name {
        Some(name) if !name.trim().is_empty() => format!("{APP_TITLE} · 群聊 · {}", name.trim()),
        _ => format!("{APP_TITLE} · 群聊"),
      };
      let _ = main_win.set_title(&title);
    }
    #[cfg(not(desktop))]
    let _ = (app, group_name);
  }

  pub(super) fn starts_with_ignore_case(haystack: &str, needle: &str) -> Option<usize> {
    let n_chars: Vec<char> = needle.chars().flat_map(|c| c.to_lowercase()).collect();
    if n_chars.is_empty() {
      return None;
    }
    let mut matched_idx = 0usize;
    for (byte_idx, ch) in haystack.char_indices() {
      for lc in ch.to_lowercase() {
        if matched_idx >= n_chars.len() || lc != n_chars[matched_idx] {
          return None;
        }
        matched_idx += 1;
      }
      if matched_idx == n_chars.len() {
        return Some(byte_idx + ch.len_utf8());
      }
    }
    None
  }

  pub(super) fn member_mention_provider_tag(provider_id: &ProviderId) -> &'static str {
    if provider_id.is_muse() {
      "Muse"
    } else if provider_id.is_hark() {
      "Hark"
    } else if provider_id.is_cue() {
      "Cue"
    } else if provider_id.is_xiaodou() {
      "小豆"
    } else if provider_id.is_dot() {
      "Dot"
    } else if provider_id.is_api() {
      "API"
    } else if provider_id.is_cli() {
      "CLI"
    } else {
      "AI"
    }
  }

  pub(super) fn build_member_mention_tokens(members: &[(AccountKey, String)]) -> Vec<(&AccountKey, String)> {
    let mut out = Vec::with_capacity(members.len() * 5);
    for (k, alias) in members {
      let trimmed = alias.trim();
      if trimmed.is_empty() {
        continue;
      }
      let tag = Self::member_mention_provider_tag(&k.provider_id);
      let short_id: String = k.uuid.chars().take(6).collect();
      if !short_id.is_empty() {
        out.push((k, format!("{trimmed}({tag}#{short_id})")));
        out.push((k, format!("{trimmed}#{short_id}")));
      }
      out.push((k, format!("{trimmed}({tag})")));
      out.push((k, format!("{tag}:{trimmed}")));
      out.push((k, trimmed.to_string()));
    }
    out.sort_by_key(|(_, token)| std::cmp::Reverse(token.chars().count()));
    out
  }

  pub(super) fn format_disambiguated_member_mention_token(
    member: &AccountKey,
    alias: &str,
    members: &[(AccountKey, String)],
  ) -> String {
    let trimmed = alias.trim();
    if trimmed.is_empty() {
      return member.uuid.chars().take(6).collect();
    }
    let alias_count = members
      .iter()
      .filter(|(_, a)| a.trim().eq_ignore_ascii_case(trimmed))
      .count();
    if alias_count <= 1 {
      return trimmed.to_string();
    }
    let tag = Self::member_mention_provider_tag(&member.provider_id);
    let same_provider_alias_count = members
      .iter()
      .filter(|(k, a)| {
        a.trim().eq_ignore_ascii_case(trimmed)
          && Self::member_mention_provider_tag(&k.provider_id) == tag
      })
      .count();
    if same_provider_alias_count <= 1 {
      format!("{trimmed}({tag})")
    } else {
      let short_id: String = member.uuid.chars().take(6).collect();
      format!("{trimmed}({tag}#{short_id})")
    }
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  // Role labels are local to a group. Resolve them before deciding whether
  // the commander is needed, and use the same names for the CLI/API guard.
  pub(super) fn group_mentions(
    content: &str,
    members: &[(AccountKey, String)],
    roles: &[GroupMemberRole],
  ) -> Result<(bool, Vec<AccountKey>), String> {
    if !content.contains('@') || roles.is_empty() {
      return Ok(Self::parse_at_mentions(content, members));
    }
    let mut names = members.to_vec();
    let mut ambiguous = Vec::new();
    for role in roles {
      let raw = role.role.trim();
      let plain = raw.strip_suffix("（临时）").unwrap_or(raw);
      let Some((label, id)) = plain.strip_suffix(']').and_then(|s| s.split_once(" [prism-role:")) else { continue };
      let Some((person, title)) = label.split_once(" · ") else { continue };
      if id.is_empty() || id.len() > 64 || !id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'_'))
        || label.contains(['[', ']', '\n']) || person.contains('·')
        || [person, title].iter().any(|v| v.trim().is_empty() || v.chars().count() > 64) {
        continue;
      }
      for name in [person.trim(), title.trim()] {
        if let Some((key, _)) = names.iter().find(|(_, alias)| alias.eq_ignore_ascii_case(name)) {
          if key != &role.member { ambiguous.push((role.member.clone(), name.to_string())); }
        } else {
          names.push((role.member.clone(), name.to_string()));
        }
      }
    }
    let (all, hits) = Self::parse_at_mentions(content, &names);
    if !all && !ambiguous.is_empty() && !Self::parse_at_mentions(content, &ambiguous).1.is_empty() {
      return Err("点名有重名，请从成员列表选择账号".to_owned());
    }
    if hits.iter().any(|k| !members.iter().any(|(m, _)| m == k)) {
      return Err("点名的岗位当前不可用，请检查成员绑定和登录状态".to_owned());
    }
    Ok((all, hits))
  }

  pub(super) fn parse_at_mentions(
    content: &str,
    members: &[(AccountKey, String)],
  ) -> (bool, Vec<AccountKey>) {
    let sorted_aliases = Self::build_member_mention_tokens(members);

    let mut mentioned = Vec::new();
    for (idx, ch) in content.char_indices() {
      if ch != '@' {
        continue;
      }
      if idx > 0
        && content[..idx]
          .chars()
          .next_back()
          .is_some_and(|prev| prev.is_ascii_alphanumeric())
      {
        continue;
      }
      let after = &content[idx + 1..];
      if let Some((open_ch, close_ch)) = after
        .chars()
        .next()
        .and_then(|c| match c {
          '「' => Some(('「', '」')),
          '『' => Some(('『', '』')),
          _ => None,
        })
      {
        let open_len = open_ch.len_utf8();
        if let Some(close_rel) = after[open_len..].find(close_ch) {
          let inner = &after[open_len..open_len + close_rel];
          if !inner.is_empty() && inner.chars().count() <= 80 && !inner.contains('\n') {
            if inner == "全体成员"
              || inner == "全体"
              || inner == "所有人"
              || inner.eq_ignore_ascii_case("all")
            {
              return (true, Vec::new());
            }
            for (key, alias) in &sorted_aliases {
              if inner.eq_ignore_ascii_case(alias) {
                if !mentioned.contains(*key) {
                  mentioned.push((*key).clone());
                }
                break;
              }
            }
            continue;
          }
        }
      }
      if after.starts_with("全体成员")
        || after.starts_with("全体")
        || after.starts_with("所有人")
      {
        return (true, Vec::new());
      }
      if let Some(end) = Self::starts_with_ignore_case(after, "all") {
        if !after[end..]
          .chars()
          .next()
          .is_some_and(|next| next.is_ascii_alphanumeric() || next == '_' || next == '-')
        {
          return (true, Vec::new());
        }
      }
      for (key, alias) in &sorted_aliases {
        if let Some(end) = Self::starts_with_ignore_case(after, alias) {
          let needs_ascii_boundary = alias
            .chars()
            .last()
            .is_some_and(|c| c.is_ascii_alphanumeric());
          if needs_ascii_boundary
            && after[end..]
              .chars()
              .next()
              .is_some_and(|next| next.is_ascii_alphanumeric())
          {
            continue;
          }
          if !mentioned.contains(*key) {
            mentioned.push((*key).clone());
          }
          break;
        }
      }
    }
    (false, mentioned)
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn strip_routing_mentions(content: &str, members: &[(AccountKey, String)]) -> String {
    let sorted_aliases: Vec<String> = Self::build_member_mention_tokens(members)
      .into_iter()
      .map(|(_, tok)| tok)
      .collect();

    let mut out = String::with_capacity(content.len());
    let mut cursor = 0usize;
    while cursor < content.len() {
      let rest = &content[cursor..];
      let Some(ch) = rest.chars().next() else {
        break;
      };
      if ch != '@' {
        out.push(ch);
        cursor += ch.len_utf8();
        continue;
      }
      let preceded_by_alnum = cursor > 0
        && content[..cursor]
          .chars()
          .next_back()
          .is_some_and(|prev| prev.is_ascii_alphanumeric());
      if preceded_by_alnum {
        out.push(ch);
        cursor += ch.len_utf8();
        continue;
      }

      let after = &content[cursor + 1..];
      let mut matched_len: Option<usize> = None;
      if let Some((open_ch, close_ch)) = after
        .chars()
        .next()
        .and_then(|c| match c {
          '「' => Some(('「', '」')),
          '『' => Some(('『', '』')),
          _ => None,
        })
      {
        let open_len = open_ch.len_utf8();
        if let Some(close_rel) = after[open_len..].find(close_ch) {
          let inner = &after[open_len..open_len + close_rel];
          if !inner.is_empty() && inner.chars().count() <= 80 && !inner.contains('\n') {
            let is_known = inner == "全体成员"
              || inner == "所有人"
              || inner == "全体"
              || inner.eq_ignore_ascii_case("all")
              || sorted_aliases.iter().any(|alias| inner.eq_ignore_ascii_case(alias));
            if is_known {
              matched_len = Some(open_len + close_rel + close_ch.len_utf8());
            }
          }
        }
      }
      if matched_len.is_none() {
        for kw in ["全体成员", "所有人", "全体"] {
          if after.starts_with(kw) {
            matched_len = Some(kw.len());
            break;
          }
        }
      }
      if matched_len.is_none() {
        if let Some(end) = Self::starts_with_ignore_case(after, "all") {
          if !after[end..]
            .chars()
            .next()
            .is_some_and(|next| next.is_ascii_alphanumeric() || next == '_' || next == '-')
          {
            matched_len = Some(end);
          }
        }
      }
      if matched_len.is_none() {
        for alias in &sorted_aliases {
          if let Some(end) = Self::starts_with_ignore_case(after, alias) {
            let needs_ascii_boundary = alias
              .chars()
              .last()
              .is_some_and(|c| c.is_ascii_alphanumeric());
            if needs_ascii_boundary
              && after[end..]
                .chars()
                .next()
                .is_some_and(|next| next.is_ascii_alphanumeric())
            {
              continue;
            }
            matched_len = Some(end);
            break;
          }
        }
      }

      if let Some(m_len) = matched_len {
        cursor += 1 + m_len;
        while let Some(sep) = content[cursor..].chars().next() {
          if sep == ' ' || sep == '\t' || sep == '、' {
            cursor += sep.len_utf8();
          } else {
            break;
          }
        }
      } else {
        out.push(ch);
        cursor += ch.len_utf8();
      }
    }

    let cleaned = out
      .trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, '，' | ',' | '、' | '：' | ':')
      })
      .trim()
      .to_string();
    if cleaned.is_empty() {
      content.trim().to_string()
    } else {
      cleaned
    }
  }

  pub(super) fn compute_group_knowledge_fingerprint(group: &GroupChatRecord, member: &AccountKey) -> u64 {
    use std::hash::{Hash, Hasher};

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    group.shared_context.hash(&mut hasher);
    for skill in &group.shared_skills {
      if skill.enabled {
        skill.id.hash(&mut hasher);
        skill.name.hash(&mut hasher);
        skill.content.hash(&mut hasher);
      }
    }
    if let Some(role_entry) = group.member_roles.iter().find(|r| &r.member == member) {
      role_entry.role.hash(&mut hasher);
      role_entry.work_note.hash(&mut hasher);
    }
    hasher.finish()
  }

  pub async fn select_group_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: Option<String>,
  ) -> Result<ManagerSnapshot, String> {
    if let Some(gid) = group_id.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
      self.require_team_project_access("打开群聊", gid, false).await?;
    }
    let next_seq = self.current_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (snap, group_name) = {
      let mut locked = self.inner.lock().await;
      let cleaned_id = group_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
      let resolved = match cleaned_id {
        Some(ref gid) => {
          let found = locked
            .store
            .group_chats
            .iter()
            .find(|g| &g.id == gid)
            .cloned()
            .ok_or_else(|| "未找到对应的群聊".to_string())?;
          Some(found)
        }
        // R2-06: None resolves to the first group the actor is
        // authorized for, never an arbitrary first group.
        None => {
          let actor = super::team_accounts::locked_actor(&locked);
          if actor.is_admin() {
            locked.store.group_chats.first().cloned()
          } else {
            let projects: Vec<String> = locked
              .current_team_user_id
              .as_deref()
              .and_then(|id| {
                locked
                  .store
                  .team_users
                  .iter()
                  .find(|u| u.id == id && !u.disabled)
              })
              .map(|u| u.project_ids.clone())
              .unwrap_or_default();
            locked
              .store
              .group_chats
              .iter()
              .find(|g| projects.iter().any(|p| p == &g.id))
              .cloned()
          }
        }
      };

      self.hide_foreground_slot(app, next_seq, &mut locked).await;
      locked.notice = None;
      locked.select_active_group(resolved.as_ref().map(|g| g.id.clone()));
      #[cfg(desktop)]
      Self::apply_desktop_layout_locked(app, &locked);
      (Self::snapshot_from_locked(&locked), resolved.map(|g| g.name))
    };

    Self::set_group_window_title(app, group_name.as_deref());
    Ok(snap)
  }

  pub async fn create_group_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    name: String,
    members: Vec<AccountKey>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("创建群聊").await?;
    let clean_name = name.trim();
    if clean_name.is_empty() {
      return Err("群聊名称不能为空".to_string());
    }
    if clean_name.chars().count() > 32 {
      return Err("群聊名称不能超过 32 个字".to_string());
    }

    let next_seq = self.current_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (snap, final_name) = {
      let mut locked = self.inner.lock().await;
      let valid_members = Self::normalize_group_members(&locked, members, None)?;
      let record = GroupChatRecord {
        id: Uuid::new_v4().hyphenated().to_string(),
        name: clean_name.to_string(),
        members: valid_members,
        created_at_ms: now_ms(),
        messages: Vec::new(),
        shared_context: String::new(),
        shared_skills: Vec::new(),
        member_roles: Vec::new(),
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: Vec::new(),
        cross_member_context: true,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        // H08-R3：新群从零开始，不继承任何来源的人设配置。
        persona_configs: Vec::new(),
      };
      let new_id = record.id.clone();
      let group_payload = Self::group_metadata_event_payload(&record);
      locked.store.group_chats.push(record);
      // The creator of a new group is authorized for it, otherwise
      // project filtering would hide their own group from them.
      if locked.store.settings.team_mode_enabled {
        if let Some(uid) = locked.current_team_user_id.clone() {
          if let Some(user) = locked.store.team_users.iter_mut().find(|u| u.id == uid) {
            if !user.role.is_admin() && !user.project_ids.contains(&new_id) {
              user.project_ids.push(new_id.clone());
            }
          }
        }
      }
      if let Err(err) = locked.persist_metadata() {
        locked.store.group_chats.pop();
        return Err(err);
      }
      self.mark_store_dirty();
      if audit_team_write_locked(
        &mut locked,
        "create_group_chat",
        &format!("创建群聊 {clean_name}（{new_id}）"),
      ) {
        let _ = locked.persist_metadata();
      }
      Self::spawn_self_hosted_event_push(
        app,
        &locked.store.settings.webdav,
        &self.self_hosted_rt,
        "group_upsert",
        new_id.clone(),
        group_payload,
      );

      self.hide_foreground_slot(app, next_seq, &mut locked).await;
      locked.select_active_group(Some(new_id));
      locked.notice = None;
      #[cfg(desktop)]
      Self::apply_desktop_layout_locked(app, &locked);
      (Self::snapshot_from_locked(&locked), clean_name.to_string())
    };

    Self::set_group_window_title(app, Some(&final_name));
    Ok(snap)
  }

  pub async fn update_group_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    name: String,
    members: Vec<AccountKey>,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("编辑群聊").await?;
    self.require_team_project_access("编辑群聊", &group_id, true).await?;
    let clean_name = name.trim();
    if clean_name.is_empty() {
      return Err("群聊名称不能为空".to_string());
    }
    if clean_name.chars().count() > 32 {
      return Err("群聊名称不能超过 32 个字".to_string());
    }

    let (snap, active_name) = {
      let mut locked = self.inner.lock().await;
      let idx = locked
        .store
        .group_chats
        .iter()
        .position(|g| g.id == group_id)
        .ok_or_else(|| "未找到对应的群聊".to_string())?;
      let existing_members = locked.store.group_chats[idx].members.clone();
      let valid_members =
        Self::normalize_group_members(&locked, members, Some(&existing_members))?;

      let prev_name = locked.store.group_chats[idx].name.clone();
      let prev_roles = locked.store.group_chats[idx].member_roles.clone();
      let prev_bindings = locked.store.group_chats[idx].thread_bindings.clone();
      let prev_commander = locked.store.group_chats[idx].commander.clone();
      let prev_persona_configs = locked.store.group_chats[idx].persona_configs.clone();
      locked.store.group_chats[idx].name = clean_name.to_string();
      locked.store.group_chats[idx].members = valid_members.clone();
      locked.store.group_chats[idx]
        .member_roles
        .retain(|mr| valid_members.contains(&mr.member));
      locked.store.group_chats[idx]
        .thread_bindings
        .retain(|tb| valid_members.contains(&tb.member));
      // H08-R3：成员被移出即失去其配置——跨成员变更不继承；
      // 重新加回从零开始，须所有者重新显式授权。
      let kept_configs = Self::retain_persona_configs_for_members(
        std::mem::take(&mut locked.store.group_chats[idx].persona_configs),
        &valid_members,
      );
      locked.store.group_chats[idx].persona_configs = kept_configs;
      if locked.store.group_chats[idx]
        .commander
        .as_ref()
        .is_some_and(|c| !valid_members.contains(c))
      {
        locked.store.group_chats[idx].commander = valid_members.first().cloned();
      }
      if let Err(err) = locked.persist_metadata() {
        locked.store.group_chats[idx].name = prev_name;
        locked.store.group_chats[idx].members = existing_members;
        locked.store.group_chats[idx].member_roles = prev_roles;
        locked.store.group_chats[idx].thread_bindings = prev_bindings;
        locked.store.group_chats[idx].commander = prev_commander;
        locked.store.group_chats[idx].persona_configs = prev_persona_configs;
        return Err(err);
      }

      #[cfg(desktop)]
      locked
        .group_context_synced
        .retain(|(gid, k), _| gid != &group_id || valid_members.contains(k));
      locked
        .group_member_context_ids
        .retain(|(gid, k), _| gid != &group_id || valid_members.contains(k));

      if audit_team_write_locked(
        &mut locked,
        "update_group_chat",
        &format!("编辑群聊 {clean_name}（{group_id}）"),
      ) {
        let _ = locked.persist_metadata();
      }
      Self::spawn_self_hosted_event_push(
        app,
        &locked.store.settings.webdav,
        &self.self_hosted_rt,
        "group_upsert",
        group_id.clone(),
        Self::group_metadata_event_payload(&locked.store.group_chats[idx]),
      );

      let is_active = locked.active_group_id.as_deref() == Some(group_id.as_str());
      (
        Self::snapshot_from_locked(&locked),
        if is_active {
          Some(clean_name.to_string())
        } else {
          None
        },
      )
    };

    if let Some(active_name) = active_name {
      Self::set_group_window_title(app, Some(&active_name));
    }
    Ok(snap)
  }

  pub async fn update_group_knowledge(
    &self,
    group_id: String,
    shared_context: String,
    shared_skills: Vec<GroupSharedSkill>,
    member_roles: Vec<GroupMemberRole>,
  ) -> Result<ManagerSnapshot, String> {
    // R3-10: keep the protocol/done system region when truncating.
    let clean_context: String = truncate_shared_context(&shared_context, 8000, false);
    self.require_team_project_access("编辑群知识", &group_id, true).await?;

    let mut clean_skills = Vec::new();
    let mut seen_ids = HashSet::new();
    for sk in shared_skills {
      let name: String = sk.name.trim().chars().take(40).collect();
      let content: String = sk.content.trim().chars().take(2000).collect();
      if name.is_empty() || content.is_empty() {
        continue;
      }
      if clean_skills.len() >= 30 {
        return Err("单个群聊最多支持 30 个共享技能".to_string());
      }
      let id = if sk.id.trim().is_empty() || seen_ids.contains(sk.id.trim()) {
        Uuid::new_v4().hyphenated().to_string()
      } else {
        sk.id.trim().to_string()
      };
      seen_ids.insert(id.clone());
      clean_skills.push(GroupSharedSkill {
        id,
        name,
        description: sk.description.trim().chars().take(120).collect(),
        content,
        enabled: sk.enabled,
      });
    }

    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    let members = locked.store.group_chats[idx].members.clone();

    let prev_ctx = locked.store.group_chats[idx].shared_context.clone();
    let prev_skills = locked.store.group_chats[idx].shared_skills.clone();
    let prev_roles = locked.store.group_chats[idx].member_roles.clone();

    let role_update_ts = now_ms();
    let mut clean_roles: Vec<GroupMemberRole> = Vec::new();
    for mr in member_roles {
      let Some(key) = Self::normalize_group_member_key(&mr.member) else {
        continue;
      };
      let role_str: String = mr.role.trim().chars().take(120).collect();
      let cue_agent_uid = mr
        .cue_agent_uid
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
      let work_note: String = mr.work_note.trim().chars().take(4000).collect();
      if (role_str.is_empty() && cue_agent_uid.is_none() && work_note.is_empty())
        || !members.contains(&key)
        || clean_roles.iter().any(|existing| existing.member == key)
      {
        continue;
      }
      let prev_entry = prev_roles.iter().find(|p| p.member == key);
      let work_note_updated_at_ms = if work_note.is_empty() {
        0
      } else if prev_entry.map(|p| p.work_note.as_str()) != Some(work_note.as_str()) {
        role_update_ts
      } else {
        prev_entry.map(|p| p.work_note_updated_at_ms).filter(|t| *t > 0).unwrap_or(role_update_ts)
      };
      clean_roles.push(GroupMemberRole {
        member: key,
        role: role_str,
        cue_agent_uid,
        work_note,
        work_note_updated_at_ms,
      });
    }
    let mut changed_cue_role_members: HashSet<(ProviderId, String)> = HashSet::new();
    for mr in &clean_roles {
      let prev_uid = prev_roles
        .iter()
        .find(|p| p.member == mr.member)
        .and_then(|p| p.cue_agent_uid.as_deref());
      if mr.cue_agent_uid.as_deref() != prev_uid {
        changed_cue_role_members.insert((mr.member.provider_id.clone(), mr.member.uuid.clone()));
      }
    }
    locked.store.group_chats[idx].shared_context = clean_context;
    locked.store.group_chats[idx].shared_skills = clean_skills;
    locked.store.group_chats[idx].member_roles = clean_roles;
    if !changed_cue_role_members.is_empty() {
      locked.store.group_chats[idx].thread_bindings.retain(|tb| {
        !changed_cue_role_members.contains(&(tb.member.provider_id.clone(), tb.member.uuid.clone()))
      });
    }
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].shared_context = prev_ctx;
      locked.store.group_chats[idx].shared_skills = prev_skills;
      locked.store.group_chats[idx].member_roles = prev_roles;
      return Err(err);
    }

    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);

    Ok(Self::snapshot_from_locked(&locked))
  }

  /// H08-R2：保存项目（群）级岗位人设配置——隔离存储、所有者授权、冲突显式拒绝。
  /// 硬规则：
  /// - member 必须仍在群内（matching group/member）；同群同成员至多一条配置（upsert）；
  /// - persona_id 只允许 1-64 位小写字母/数字/连字符；body 非空且不超过 6000 字符，
  ///   超限显式拒绝，绝不截断；
  /// - expected_body 是调用方编辑基准（空串=此前无配置），与现值不符即冲突，
  ///   绝不静默覆盖；
  /// - 本通道只写 persona_configs，不触碰 shared_context/member_roles/work_note，
  ///   不重启任何暂停排班，不改变任何权限。
  pub async fn update_group_persona_config(
    &self,
    group_id: String,
    member: AccountKey,
    persona_id: String,
    body: String,
    expected_body: String,
    expected_persona_id: String,
  ) -> Result<ManagerSnapshot, String> {
    self
      .require_team_project_access("配置项目岗位人设", &group_id, true)
      .await?;
    let persona_id = persona_id.trim().to_string();
    if persona_id.is_empty()
      || persona_id.chars().count() > 64
      || !persona_id
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
      return Err("人设 id 须为 1-64 位小写字母/数字/连字符".to_string());
    }
    let body_len = body.trim().chars().count();
    if body_len == 0 {
      return Err("人设正文不能为空；不再使用请撤销配置".to_string());
    }
    if body_len > 6000 {
      return Err(format!(
        "人设正文 {} 字符超出 6000 上限，显式拒绝而非截断",
        body_len
      ));
    }
    let Some(member) = Self::normalize_group_member_key(&member) else {
      return Err("成员账号键无效".to_string());
    };

    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    if !locked.store.group_chats[idx].members.iter().any(|m| *m == member) {
      return Err("该成员不在本项目群内，拒绝配置（matching group/member）".to_string());
    }
    let prev_configs = locked.store.group_chats[idx].persona_configs.clone();
    let current_entry = prev_configs.iter().find(|c| c.member == member);
    let current_body = current_entry.map(|c| c.body.clone()).unwrap_or_default();
    let current_persona_id = current_entry
      .map(|c| c.persona_id.clone())
      .unwrap_or_default();
    if current_body != expected_body || current_persona_id != expected_persona_id {
      return Err(
        "人设配置在编辑期间已被他处修改，拒绝静默覆盖；请重新打开最新内容再编辑".to_string(),
      );
    }

    let entry = GroupPersonaConfig {
      member: member.clone(),
      persona_id,
      body: body.trim().to_string(),
      updated_at_ms: now_ms(),
    };
    let mut next: Vec<GroupPersonaConfig> = prev_configs
      .iter()
      .filter(|c| c.member != member)
      .cloned()
      .collect();
    next.push(entry);
    locked.store.group_chats[idx].persona_configs = next;
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].persona_configs = prev_configs;
      return Err(err);
    }
    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);
    Ok(Self::snapshot_from_locked(&locked))
  }

  /// H08-R2：撤销项目岗位人设配置（显式删除，不作废标记、不留复活钩）。
  pub async fn revoke_group_persona_config(
    &self,
    group_id: String,
    member: AccountKey,
    expected_persona_id: String,
    expected_body: String,
  ) -> Result<ManagerSnapshot, String> {
    self
      .require_team_project_access("撤销项目岗位人设", &group_id, true)
      .await?;
    let Some(member) = Self::normalize_group_member_key(&member) else {
      return Err("成员账号键无效".to_string());
    };
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    let prev_configs = locked.store.group_chats[idx].persona_configs.clone();
    let Some(current) = prev_configs.iter().find(|c| c.member == member) else {
      return Err("该成员在本项目群内没有人设配置可撤销".to_string());
    };
    // H10 集成修复：撤销与保存同纪律——锁内原子比对调用方所见身份（persona_id+body），
    // 他处并发改写后过期撤销在此拒绝，绝不静默删除新内容。
    if current.body != expected_body || current.persona_id != expected_persona_id {
      return Err(
        "人设配置在编辑期间已被他处修改，拒绝静默撤销；请重新打开最新内容再操作".to_string(),
      );
    }
    locked.store.group_chats[idx].persona_configs = prev_configs
      .iter()
      .filter(|c| c.member != member)
      .cloned()
      .collect();
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].persona_configs = prev_configs;
      return Err(err);
    }
    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);
    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn append_group_shared_context(
    &self,
    group_id: String,
    snippet: String,
  ) -> Result<ManagerSnapshot, String> {
    let clean_snippet = snippet.trim();
    self.require_team_project_access("沉淀群共享上下文", &group_id, true).await?;
    if clean_snippet.is_empty() {
      return Err("沉淀内容不能为空".to_string());
    }

    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;

    let prev = locked.store.group_chats[idx].shared_context.clone();
    let combined = if prev.trim().is_empty() {
      clean_snippet.to_string()
    } else {
      format!("{}\n\n{}", prev.trim(), clean_snippet)
    };
    // R3-10: append keeps the newest user text but never truncates
    // away the protocol header/system marks at the head.
    let final_ctx: String = truncate_shared_context(&combined, 8000, true);

    locked.store.group_chats[idx].shared_context = final_ctx;
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].shared_context = prev;
      return Err(err);
    }

    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);

    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn delete_group_chat(
    &self,
    app: &AppHandle,
    group_id: String,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_write("删除群聊").await?;
    self.require_team_project_access("删除群聊", &group_id, true).await?;
    self.bump_group_stop_version(&group_id);
    let (snap, next_title, is_group_view, removed_msgs) = {
      let mut locked = self.inner.lock().await;
      let idx = locked
        .store
        .group_chats
        .iter()
        .position(|g| g.id == group_id)
        .ok_or_else(|| "未找到对应的群聊".to_string())?;
      let removed = locked.store.group_chats.remove(idx);
      if let Err(err) = locked.persist_metadata() {
        locked.store.group_chats.insert(idx, removed);
        return Err(err);
      }
      let removed_name = removed.name.clone();
      let removed_msgs = removed.messages;
      self.mark_store_dirty();
      if audit_team_write_locked(
        &mut locked,
        "delete_group_chat",
        &format!("删除群聊 {removed_name}（{group_id}）"),
      ) {
        let _ = locked.persist_metadata();
      }
      Self::spawn_self_hosted_event_push(
        app,
        &locked.store.settings.webdav,
        &self.self_hosted_rt,
        "group_delete",
        group_id.clone(),
        crate::self_hosted_sync::SyncEventPayload::GroupDelete {
          group_id: group_id.clone(),
          deleted_at_ms: now_ms(),
        },
      );
      #[cfg(desktop)]
      locked
        .group_context_synced
        .retain(|(gid, _), _| gid != &group_id);
      locked
        .group_member_context_ids
        .retain(|(gid, _), _| gid != &group_id);
      let was_active = locked.active_group_id.as_deref() == Some(group_id.as_str());
      if was_active {
        let next = locked.store.group_chats.first().map(|g| g.id.clone());
        locked.select_active_group(next);
      }
      let next_name = locked
        .active_group_id
        .as_ref()
        .and_then(|gid| locked.store.group_chats.iter().find(|g| &g.id == gid))
        .map(|g| g.name.clone());
      (Self::snapshot_from_locked(&locked), next_name, was_active, removed_msgs)
    };

    if let Ok(mut map) = self.group_webview_interactions.lock() {
      for m in &removed_msgs {
        if let Some(tx) = map.remove(&m.id) {
          let _ = tx.send(("deny".to_string(), None));
        }
      }
    }
    #[cfg(desktop)]
    for m in &removed_msgs {
      if let Some(ref ap) = m.pending_approval {
        if ap.provider == "desktop" {
          crate::desktop_tools::resolve_pending_desktop_approval(&ap.approval_id, "deny");
        }
      }
      let _ = crate::desktop_tools::take_group_followup_attachments(&m.id);
    }
    self.cancel_group_cue_watchers_for_group(&group_id);
    self.cancel_group_dot_watchers_for_group(&group_id);
    if is_group_view {
      Self::set_group_window_title(app, next_title.as_deref());
    }
    Ok(snap)
  }

  pub async fn get_computer_use_settings(&self) -> crate::storage::ComputerUseSettings {
    self.inner.lock().await.store.settings.computer_use.clone()
  }

  #[cfg(desktop)]
  pub async fn get_local_mcp_status(&self) -> crate::storage::LocalMcpStatus {
    let mut status = self.local_mcp.status();
    if !self.team_actor_is_admin().await {
      status.token = crate::team_accounts::mask_secret(&status.token);
    }
    status
  }

  #[cfg(desktop)]
  pub async fn update_local_mcp_server(
    self: &Arc<Self>,
    app: &AppHandle,
    enabled: bool,
    port: u16,
    regenerate_token: bool,
  ) -> Result<(ManagerSnapshot, crate::storage::LocalMcpStatus), String> {
    if port < 1024 {
      return Err("端口号须在 1024 ~ 65535 之间".to_string());
    }
    let (next_cfg, snap) = {
      let mut locked = self.inner.lock().await;
      let mut cfg = locked.store.settings.local_mcp.clone();
      cfg.enabled = enabled;
      cfg.port = port;
      if regenerate_token || cfg.token.trim().is_empty() {
        cfg.token = crate::browser_bridge::generate_bridge_token();
      }
      locked.store.settings.local_mcp = cfg.clone();
      locked.persist_metadata()?;
      self.mark_store_dirty();
      let snap = Self::snapshot_from_locked(&locked);
      (cfg, snap)
    };
    self.emit_snapshot(app, &snap);
    self
      .local_mcp
      .sync_with_config(Arc::clone(self), next_cfg)
      .await;
    Ok((snap, self.local_mcp.status()))
  }

  #[cfg(desktop)]
  pub fn shutdown_local_services(&self) {
    self.local_mcp.stop();
    self.local_gateway.stop();
  }

  #[cfg(desktop)]
  pub async fn upsert_mcp_server(
    self: &Arc<Self>,
    app: &AppHandle,
    mut cfg: crate::storage::McpServerConfig,
  ) -> Result<ManagerSnapshot, String> {
    cfg.id = cfg.id.trim().to_string();
    if cfg.id.is_empty() {
      cfg.id = Uuid::new_v4().hyphenated().to_string();
    }
    cfg.name = cfg.name.trim().to_string();
    if cfg.name.is_empty() {
      return Err("请填写 MCP 名称".to_string());
    }
    cfg.command = cfg.command.trim().to_string();
    cfg.url = cfg.url.trim().to_string();
    cfg.bearer_token = cfg.bearer_token.trim().to_string();
    cfg.args = cfg
      .args
      .into_iter()
      .map(|a| a.trim().to_string())
      .filter(|a| !a.is_empty())
      .collect();
    match cfg.transport {
      crate::storage::McpTransportKind::Stdio if cfg.command.is_empty() => {
        return Err("Stdio MCP 需要填写启动命令".to_string());
      }
      crate::storage::McpTransportKind::Http => {
        crate::prism_team::validate_outbound_url(&cfg.url)?;
      }
      _ => {}
    }
    let snap = {
      let mut locked = self.inner.lock().await;
      if crate::team_accounts::is_secret_mask(&cfg.bearer_token) {
        if let Some(existing) = locked
          .store
          .settings
          .mcp_servers
          .iter()
          .find(|s| s.id == cfg.id)
        {
          cfg.bearer_token = existing.bearer_token.clone();
        }
      }
      let list = &mut locked.store.settings.mcp_servers;
      if let Some(pos) = list.iter().position(|s| s.id == cfg.id) {
        list[pos] = cfg;
      } else {
        if list.len() >= 30 {
          return Err("最多添加 30 个 MCP 扩展".to_string());
        }
        list.push(cfg);
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  #[cfg(desktop)]
  pub async fn delete_mcp_server(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      locked.store.settings.mcp_servers.retain(|s| s.id != id);
      locked.persist_metadata()?;
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn update_computer_use_settings(
    self: &Arc<Self>,
    app: &AppHandle,
    mut next: crate::storage::ComputerUseSettings,
  ) -> Result<ManagerSnapshot, String> {
    next.max_steps = next.max_steps.clamp(0, 100);
    next.app_blocklist = next
      .app_blocklist
      .into_iter()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty())
      .take(100)
      .collect();
    next.app_allowlist = next
      .app_allowlist
      .into_iter()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty())
      .take(100)
      .collect();
    next.local_brain_agent_id = next.local_brain_agent_id.as_deref().and_then(normalize_uuid);
    next.local_brain_agent_keys =
      crate::storage::normalize_local_brain_agent_keys(&next.local_brain_agent_keys);

    let snap = {
      let mut locked = self.inner.lock().await;
      if !crate::extensions::is_remote_control_sync_allowed(&locked.store.settings.webdav.url) {
        next.allow_remote_control = false;
      }
      let prev = locked.store.settings.computer_use.clone();
      locked.store.settings.computer_use = next;
      if let Err(err) = locked.persist_metadata() {
        locked.store.settings.computer_use = prev;
        return Err(err);
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    self.push_local_host_presence(app).await;
    #[cfg(desktop)]
    self.sync_desktop_webview_bridge_to_open_views(app).await;
    Ok(snap)
  }

  pub async fn resolve_desktop_approval_by_id(
    self: &Arc<Self>,
    app: &AppHandle,
    approval_id: &str,
    decision: &str,
  ) -> Result<ManagerSnapshot, String> {
    let clean_decision = decision.trim().to_string();
    let delivered = crate::desktop_tools::resolve_pending_desktop_approval(approval_id, &clean_decision);
    let snap_opt = {
      let mut locked = self.inner.lock().await;
      let mut changed = false;
      for c in &mut locked.store.cue_direct_chats {
        for m in &mut c.messages {
          if m.pending_approval.as_ref().is_some_and(|a| a.approval_id == approval_id) {
            m.pending_approval = None;
            if delivered {
              m.status = GroupReplyStatus::Streaming;
              m.error = None;
            } else {
              m.status = GroupReplyStatus::Error;
              m.error = Some("该桌面审批会话已失效，请重新发起请求".to_string());
            }
            changed = true;
          }
        }
      }
      for g in &mut locked.store.group_chats {
        for m in &mut g.messages {
          if m.pending_approval.as_ref().is_some_and(|a| a.approval_id == approval_id) {
            m.pending_approval = None;
            if delivered {
              m.status = GroupReplyStatus::Streaming;
              m.error = None;
            } else {
              m.status = GroupReplyStatus::Error;
              m.error = Some("该桌面审批会话已失效，请重新发起请求".to_string());
            }
            changed = true;
          }
        }
      }
      if changed {
        locked.persist()?;
        Some(Self::snapshot_from_locked(&locked))
      } else {
        None
      }
    };
    if let Some(snap) = snap_opt {
      self.emit_snapshot(app, &snap);
    }
    Ok(self.get_snapshot().await)
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn upsert_external_agent(
    &self,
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
    let mut locked = self.inner.lock().await;
    let existing_pos = id
      .as_deref()
      .and_then(normalize_uuid)
      .and_then(|norm_id| locked.store.external_agents.iter().position(|e| e.id == norm_id));
    let created_at = existing_pos.map(|pos| locked.store.external_agents[pos].created_at_ms);

    let api_key = if crate::team_accounts::is_secret_mask(&api_key) {
      existing_pos
        .map(|pos| locked.store.external_agents[pos].api_key.clone())
        .unwrap_or_default()
    } else {
      api_key
    };
    let mut record = group_transport::normalize_external_agent_input(
      id.as_deref(),
      kind,
      &name,
      &base_url,
      &api_key,
      &model,
      &command,
      args,
      workdir.as_deref(),
      provider_preset.as_deref().unwrap_or(""),
      supports_vision.unwrap_or(false),
      enable_computer_use.unwrap_or(false),
      created_at,
    )?;
    if !record.base_url.trim().is_empty() {
      crate::prism_team::validate_outbound_url(&record.base_url)?;
    }

    let local_dev_id = locked.store.settings.webdav.ensure_device_id();
    let existing_remote = existing_pos.and_then(|pos| {
      let ex = &locked.store.external_agents[pos];
      if ex
        .host_device_id
        .as_deref()
        .is_some_and(|hid| hid != local_dev_id)
      {
        Some((ex.host_device_id.clone(), ex.host_device_name.clone()))
      } else {
        None
      }
    });
    if let Some((hid, hname)) = existing_remote {
      record.host_device_id = hid;
      record.host_device_name = hname;
    } else if record.requires_host_binding() {
      record.host_device_id = Some(local_dev_id);
      record.host_device_name = Some(crate::self_hosted_sync::default_device_name());
    } else {
      record.host_device_id = None;
      record.host_device_name = None;
    }

    let prev_agents = locked.store.external_agents.clone();
    let prev_groups = locked.store.group_chats.clone();
    if let Some(pos) = existing_pos {
      let old_key = locked.store.external_agents[pos].account_key();
      let new_key = record.account_key();
      locked.store.external_agents[pos] = record;
      if old_key != new_key {
        for group in &mut locked.store.group_chats {
          for m in &mut group.members {
            if *m == old_key {
              *m = new_key.clone();
            }
          }
          for mr in &mut group.member_roles {
            if mr.member == old_key {
              mr.member = new_key.clone();
            }
          }
          for tb in &mut group.thread_bindings {
            if tb.member == old_key {
              tb.member = new_key.clone();
            }
          }
        }
      }
    } else {
      locked.store.external_agents.push(record);
    }

    if let Err(err) = locked.persist_metadata() {
      locked.store.external_agents = prev_agents;
      locked.store.group_chats = prev_groups;
      return Err(err);
    }
    self.mark_store_dirty();

    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn delete_external_agent(&self, id: String) -> Result<ManagerSnapshot, String> {
    let norm_id = normalize_uuid(&id).ok_or_else(|| "外部成员 ID 格式非法".to_string())?;
    let mut locked = self.inner.lock().await;
    let pos = locked
      .store
      .external_agents
      .iter()
      .position(|e| e.id == norm_id)
      .ok_or_else(|| "未找到对应的外部成员".to_string())?;
    let removed_key = locked.store.external_agents[pos].account_key();
    let previous = locked.store.clone();

    locked.store.external_agents.remove(pos);
    locked.store.cue_direct_chats.retain(|c| {
      !(c.provider_id.as_ref() == Some(&removed_key.provider_id)
        && c.account_uuid == removed_key.uuid)
    });
    for group in &mut locked.store.group_chats {
      group.members.retain(|m| m != &removed_key);
      group.member_roles.retain(|mr| mr.member != removed_key);
      group.thread_bindings.retain(|tb| tb.member != removed_key);
      // H08-R3：账号离系统即撤销其在各群的人设配置，不残留可复活钩。
      group.persona_configs.retain(|c| c.member != removed_key);
    }

    if let Err(err) = locked.persist_metadata() {
      locked.store = previous;
      return Err(err);
    }
    if locked.active_slot.as_ref().is_some_and(|s| s.account_key == removed_key) {
      locked.active_slot = None;
    }

    #[cfg(desktop)]
    locked
      .group_context_synced
      .retain(|(_, k), _| k != &removed_key);

    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn update_group_workflow(
    &self,
    group_id: String,
    workflow_mode: GroupWorkflowMode,
    max_relay_hops: u8,
    commander: Option<AccountKey>,
    cross_member_context: Option<bool>,
    allow_relay_return: Option<bool>,
    max_revisits_per_member: Option<u8>,
  ) -> Result<ManagerSnapshot, String> {
    let clamped_hops = max_relay_hops.clamp(1, MAX_GROUP_RELAY_HOPS);
    self.require_team_project_access("编辑群工作流", &group_id, true).await?;
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    let prev_mode = locked.store.group_chats[idx].workflow_mode;
    let prev_hops = locked.store.group_chats[idx].max_relay_hops;
    let prev_commander = locked.store.group_chats[idx].commander.clone();
    let prev_cross = locked.store.group_chats[idx].cross_member_context;
    let prev_allow_return = locked.store.group_chats[idx].allow_relay_return;
    let prev_revisits = locked.store.group_chats[idx].max_revisits_per_member;

    let next_commander = if let Some(raw_cmd) = commander {
      Self::normalize_group_member_key(&raw_cmd)
        .filter(|k| locked.store.group_chats[idx].members.contains(k))
    } else if workflow_mode == GroupWorkflowMode::Commander {
      prev_commander
        .clone()
        .filter(|k| locked.store.group_chats[idx].members.contains(k))
        .or_else(|| locked.store.group_chats[idx].members.first().cloned())
    } else {
      prev_commander
        .clone()
        .filter(|k| locked.store.group_chats[idx].members.contains(k))
    };

    locked.store.group_chats[idx].workflow_mode = workflow_mode;
    locked.store.group_chats[idx].max_relay_hops = clamped_hops;
    locked.store.group_chats[idx].commander = next_commander;
    if let Some(cross) = cross_member_context {
      locked.store.group_chats[idx].cross_member_context = cross;
    }
    if let Some(allow_ret) = allow_relay_return {
      locked.store.group_chats[idx].allow_relay_return = allow_ret;
    }
    if let Some(revisits) = max_revisits_per_member {
      locked.store.group_chats[idx].max_revisits_per_member = revisits.clamp(1, 10);
    }

    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].workflow_mode = prev_mode;
      locked.store.group_chats[idx].max_relay_hops = prev_hops;
      locked.store.group_chats[idx].commander = prev_commander;
      locked.store.group_chats[idx].cross_member_context = prev_cross;
      locked.store.group_chats[idx].allow_relay_return = prev_allow_return;
      locked.store.group_chats[idx].max_revisits_per_member = prev_revisits;
      return Err(err);
    }
    self.mark_store_dirty();

    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn reset_group_thread_binding(
    &self,
    group_id: String,
    member: AccountKey,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_project_access("重置群线程绑定", &group_id, true).await?;
    let target_key = Self::normalize_group_member_key(&member)
      .ok_or_else(|| "成员标识格式非法".to_string())?;
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    let prev_bindings = locked.store.group_chats[idx].thread_bindings.clone();
    locked.store.group_chats[idx]
      .thread_bindings
      .retain(|tb| tb.member != target_key);
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].thread_bindings = prev_bindings;
      return Err(err);
    }
    locked
      .group_context_synced
      .remove(&(group_id.clone(), target_key.clone()));
    locked
      .group_member_context_ids
      .remove(&(group_id, target_key));
    Ok(Self::snapshot_from_locked(&locked))
  }

  pub async fn get_site_adapters(&self) -> SiteAdaptersSnapshot {
    let app_data_dir = {
      let locked = self.inner.lock().await;
      locked.app_data_dir.clone()
    };
    site_adapters::get_adapters_snapshot(&app_data_dir)
  }

  pub async fn save_site_adapter_overrides(
    &self,
    raw_json: String,
  ) -> Result<SiteAdaptersSnapshot, String> {
    let app_data_dir = {
      let locked = self.inner.lock().await;
      locked.app_data_dir.clone()
    };
    site_adapters::validate_and_save_overrides(&app_data_dir, &raw_json)
  }

  pub async fn reset_site_adapter_overrides(&self) -> Result<SiteAdaptersSnapshot, String> {
    let app_data_dir = {
      let locked = self.inner.lock().await;
      locked.app_data_dir.clone()
    };
    site_adapters::reset_overrides(&app_data_dir)
  }

  pub async fn clear_group_messages(
    &self,
    group_id: String,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_project_access("清空群消息", &group_id, true).await?;
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    let prev = std::mem::take(&mut locked.store.group_chats[idx].messages);
    if let Err(err) = locked.persist_metadata() {
      locked.store.group_chats[idx].messages = prev;
      return Err(err);
    }
    if let Ok(mut map) = self.group_webview_interactions.lock() {
      for m in &prev {
        map.remove(&m.id);
      }
    }
    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);
    let snap = Self::snapshot_from_locked(&locked);
    drop(locked);
    self.cancel_group_cue_watchers_for_group(&group_id);
    self.cancel_group_dot_watchers_for_group(&group_id);
    Ok(snap)
  }

  pub async fn start_group_new_topic(
    &self,
    group_id: String,
    keep_shared_context: bool,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_project_access("开启群新话题", &group_id, true).await?;
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or_else(|| "未找到对应的群聊".to_string())?;
    if locked.store.group_chats[idx].messages.iter().any(|m| {
      matches!(
        m.status,
        GroupReplyStatus::Queued
          | GroupReplyStatus::Sending
          | GroupReplyStatus::Streaming
          | GroupReplyStatus::WaitingApproval
      )
    }) {
      return Err("有成员正在回复或等待审批，请等待完成后再开启新话题".to_string());
    }
    let prev_msgs = std::mem::take(&mut locked.store.group_chats[idx].messages);
    let prev_bindings = std::mem::take(&mut locked.store.group_chats[idx].thread_bindings);
    let prev_ctx = locked.store.group_chats[idx].shared_context.clone();
    if !keep_shared_context {
      locked.store.group_chats[idx].shared_context.clear();
    }
    if let Err(err) = locked.persist_metadata() {
      let g = &mut locked.store.group_chats[idx];
      g.messages = prev_msgs;
      g.thread_bindings = prev_bindings;
      g.shared_context = prev_ctx;
      return Err(err);
    }
    if let Ok(mut map) = self.group_webview_interactions.lock() {
      for m in &prev_msgs {
        if let Some(tx) = map.remove(&m.id) {
          let _ = tx.send(("deny".to_string(), None));
        }
      }
    }
    self.cancel_group_cue_watchers_for_group(&group_id);
    self.cancel_group_dot_watchers_for_group(&group_id);
    locked
      .group_context_synced
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_member_context_ids
      .retain(|(gid, _), _| gid != &group_id);
    locked
      .group_channel_last_account
      .retain(|(gid, _), _| gid != &group_id);
    Ok(Self::snapshot_from_locked(&locked))
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn collect_group_eligible_members_locked(
    locked: &InnerState,
    g_idx: usize,
  ) -> Vec<(AccountKey, String)> {
    let mut eligible_members = Vec::new();
    for member in &locked.store.group_chats[g_idx].members {
      if member.provider_id.is_external() {
        if let Some(ext) = locked
          .store
          .external_agents
          .iter()
          .find(|e| &e.account_key() == member)
        {
          eligible_members.push((member.clone(), ext.name.clone()));
        }
      } else if let Some(acc) = Self::find_group_member_account_locked(locked, member) {
        let base_key = base_account_key(member);
        if acc.auth_state != AuthState::LoggedOut
          && resolve_provider(&acc.provider_id).is_some_and(|s| s.info.enabled)
          && !locked.account_page_errors.contains_key(&base_key)
        {
          let label = Self::resolve_member_alias_locked(locked, member)
            .unwrap_or_else(|| acc.alias.clone());
          eligible_members.push((member.clone(), label));
        }
      }
    }
    eligible_members
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn channel_display_label_locked(_locked: &InnerState, channel_pid: &ProviderId) -> String {
    if channel_pid.is_api() {
      return "OpenAI API".to_string();
    }
    if channel_pid.is_cli() {
      return "本地 CLI".to_string();
    }
    resolve_provider(channel_pid)
      .map(|s| s.info.short_name)
      .unwrap_or_else(|| channel_pid.as_str().to_string())
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn select_auto_channel_account_locked(
    locked: &InnerState,
    group_id: &str,
    channel_pid: &ProviderId,
    eligible_members: &[(AccountKey, String)],
    excluded: &[AccountKey],
    now: u64,
  ) -> Result<(AccountKey, String), String> {
    let channel_label = Self::channel_display_label_locked(locked, channel_pid);
    let channel_members: Vec<(AccountKey, String)> = eligible_members
      .iter()
      .filter(|(k, _)| &k.provider_id == channel_pid && !excluded.contains(k))
      .cloned()
      .collect();

    if channel_members.is_empty() {
      return Err(format!(
        "渠道「{channel_label}」下暂无可用且未登录失效的成员"
      ));
    }

    let group_messages = locked
      .store
      .group_chats
      .iter()
      .find(|g| g.id == group_id)
      .map(|g| g.messages.as_slice())
      .unwrap_or(&[]);

    #[derive(Clone)]
    struct Candidate {
      key: AccountKey,
      alias: String,
      quota: AccountQuotaEval,
      is_busy: bool,
      in_cooldown: bool,
      last_assigned: u64,
    }

    let mut usable: Vec<Candidate> = Vec::new();
    for (key, alias) in channel_members {
      let latest_msg = group_messages
        .iter()
        .rev()
        .find(|m| m.role == "assistant" && m.sender.as_ref() == Some(&key));
      if latest_msg.is_some_and(|m| m.status == GroupReplyStatus::NeedsAuth) {
        continue;
      }

      let quota = if key.provider_id.is_external() {
        AccountQuotaEval {
          depleted: false,
          sticky_ok: true,
          tier: 3,
          effective_used_pct: 50,
        }
      } else if let Some(acc) = Self::find_group_member_account_locked(locked, &key) {
        evaluate_account_quota(acc)
      } else {
        continue;
      };

      if quota.depleted {
        continue;
      }

      #[cfg(desktop)]
      let in_flight = locked
        .in_flight_group_members
        .get(&key)
        .copied()
        .unwrap_or(0)
        > 0;
      #[cfg(not(desktop))]
      let in_flight = false;

      let msg_busy = group_messages.iter().any(|m| {
        m.sender.as_ref() == Some(&key)
          && matches!(
            m.status,
            GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming
          )
      });
      let is_busy = in_flight || msg_busy;
      let in_cooldown = locked
        .account_cooldown_until_ms
        .get(&key)
        .is_some_and(|&until| until > now);
      let last_assigned = locked
        .account_last_assigned_ms
        .get(&key)
        .copied()
        .unwrap_or(0);

      usable.push(Candidate {
        key,
        alias,
        quota,
        is_busy,
        in_cooldown,
        last_assigned,
      });
    }

    if usable.is_empty() {
      return Err(format!(
        "渠道「{channel_label}」下所有账号额度已耗尽或待授权，请切换其他渠道或处理授权"
      ));
    }

    if let Some(last_key) = locked
      .group_channel_last_account
      .get(&(group_id.to_string(), channel_pid.clone()))
    {
      if let Some(sticky) = usable.iter().find(|c| &c.key == last_key) {
        if !sticky.is_busy && !sticky.in_cooldown && sticky.quota.sticky_ok {
          return Ok((sticky.key.clone(), sticky.alias.clone()));
        }
      }
    }

    usable.sort_by_key(|c| {
      (
        c.in_cooldown,
        c.is_busy,
        c.quota.tier,
        c.quota.effective_used_pct,
        c.last_assigned,
      )
    });
    let best = &usable[0];
    Ok((best.key.clone(), best.alias.clone()))
  }


  #[cfg_attr(not(desktop), allow(dead_code))]
  fn member_device_hint_locked(locked: &InnerState, member_key: &AccountKey) -> (String, String) {
    let base_key = base_account_key(member_key);
    if let Some(entry) = locked.remote_seat_directory.iter().find(|entry| {
      entry.account == *member_key || base_account_key(&entry.account) == base_key
    }) {
      return (entry.host_device_id.clone(), entry.host_device_name.clone());
    }
    if let Some(ext) = locked.store.external_agents.iter().find(|ext| {
      let key = ext.account_key();
      key == *member_key || base_account_key(&key) == base_key
    }) {
      return (
        ext.host_device_id.clone().unwrap_or_default(),
        ext.host_device_name.clone().unwrap_or_default(),
      );
    }
    (String::new(), String::new())
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn resolve_numbered_group_targets_locked(
    locked: &InnerState,
    member_numbers: &[String],
    device: Option<&str>,
    eligible_members: &[(AccountKey, String)],
  ) -> Result<Vec<(AccountKey, String)>, String> {
    let mut selected: Vec<(AccountKey, String)> = Vec::new();
    for number in member_numbers {
      let mut candidates: Vec<(AccountKey, String)> = eligible_members
        .iter()
        .filter(|(_, alias)| {
          prism_dispatch::member_number(alias).as_deref() == Some(number.as_str())
        })
        .cloned()
        .collect();
      if candidates.len() > 1 {
        if let Some(device) = device {
          let narrowed: Vec<(AccountKey, String)> = candidates
            .iter()
            .filter(|(key, alias)| {
              let (host_id, host_name) = Self::member_device_hint_locked(locked, key);
              prism_dispatch::device_matches(device, alias, &host_id, &host_name)
            })
            .cloned()
            .collect();
          if narrowed.is_empty() {
            return Err(format!("成员号 {number} 在设备 {device} 上当前不可用，请重新选择"));
          }
          candidates = narrowed;
        }
      }
      if candidates.is_empty() {
        return Err(format!("成员号 {number} 当前未登录或不可用，请重新选择"));
      }
      if candidates.len() > 1 {
        return Err(format!("成员号 {number} 对应多个可用设备，请补充指定设备"));
      }
      let (key, alias) = candidates[0].clone();
      if !selected.iter().any(|(existing, _)| existing == &key) {
        selected.push((key, alias));
      }
    }
    Ok(selected)
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn resolve_group_dispatch_targets_locked(
    locked: &mut InnerState,
    group_id: &str,
    trimmed_content: &str,
    eligible_members: &[(AccountKey, String)],
    target_members: Option<Vec<AccountKey>>,
    auto_channels: Option<Vec<String>>,
    now: u64,
  ) -> Result<Vec<(AccountKey, String, Option<ProviderId>)>, String> {
    let roles = locked.store.group_chats.iter().find(|g| g.id == group_id)
      .map(|g| g.member_roles.as_slice()).unwrap_or_default();
    let (mention_all, mentioned_keys) = Self::group_mentions(trimmed_content, eligible_members, roles)?;
    let targeting = prism_dispatch::parse_group_targeting(trimmed_content);
    if mention_all {
      return Ok(
        eligible_members
          .iter()
          .map(|(k, a)| (k.clone(), a.clone(), None))
          .collect(),
      );
    }
    if targeting.all_members {
      let mut numbered: Vec<(AccountKey, String)> = eligible_members
        .iter()
        .filter(|(_, alias)| prism_dispatch::member_number(alias).is_some())
        .cloned()
        .collect();
      numbered.sort_by_key(|(_, alias)| prism_dispatch::member_number(alias).unwrap_or_default());
      let mut seen_numbers: Vec<String> = Vec::new();
      numbered.retain(|(_, alias)| {
        let Some(number) = prism_dispatch::member_number(alias) else {
          return false;
        };
        if seen_numbers.contains(&number) {
          false
        } else {
          seen_numbers.push(number);
          true
        }
      });
      let pool = if numbered.is_empty() {
        eligible_members.to_vec()
      } else {
        numbered
      };
      return Ok(
        pool
          .into_iter()
          .map(|(k, a)| (k, a, None))
          .collect(),
      );
    }

    let requested_keys: Vec<AccountKey> = target_members
      .unwrap_or_default()
      .into_iter()
      .filter_map(|k| Self::normalize_group_member_key(&k))
      .collect();

    let has_inline_mentions = !mentioned_keys.is_empty();
    let has_numbered_targets = !targeting.member_numbers.is_empty();
    let mut explicit_targets: Vec<(AccountKey, String)> = Vec::new();
    if has_numbered_targets {
      explicit_targets = Self::resolve_numbered_group_targets_locked(
        locked,
        &targeting.member_numbers,
        targeting.device.as_deref(),
        eligible_members,
      )?;
    }
    if has_inline_mentions {
      for mk in mentioned_keys {
        if let Some(found) = eligible_members.iter().find(|(ek, _)| ek == &mk).cloned() {
          if !explicit_targets.iter().any(|(existing, _)| existing == &found.0) {
            explicit_targets.push(found);
          }
        }
      }
    } else if explicit_targets.is_empty() && !requested_keys.is_empty() {
      let mut seen = Vec::new();
      explicit_targets = requested_keys
        .iter()
        .filter_map(|rk| {
          if seen.contains(&rk) {
            return None;
          }
          let found = eligible_members.iter().find(|(ek, _)| ek == rk).cloned()?;
          seen.push(rk);
          Some(found)
        })
        .collect();
    }

    if (has_inline_mentions || has_numbered_targets) && explicit_targets.is_empty() {
      return Err("指定的 @成员当前未登录或不可用，请重新选择".to_string());
    }

    let mut parsed_channels: Vec<ProviderId> = Vec::new();
    for raw_ch in auto_channels.unwrap_or_default() {
      if let Some(pid) = ProviderId::parse(&raw_ch) {
        if !parsed_channels.contains(&pid) {
          parsed_channels.push(pid);
        }
      }
    }

    let explicit_providers: std::collections::HashSet<ProviderId> = explicit_targets
      .iter()
      .map(|(k, _)| k.provider_id.clone())
      .collect();

    let mut auto_targets: Vec<(AccountKey, String, Option<ProviderId>)> = Vec::new();
    let mut excluded: Vec<AccountKey> = explicit_targets.iter().map(|(k, _)| k.clone()).collect();
    for channel_pid in parsed_channels {
      if explicit_providers.contains(&channel_pid) {
        continue;
      }
      let (picked_key, picked_alias) = Self::select_auto_channel_account_locked(
        locked,
        group_id,
        &channel_pid,
        eligible_members,
        &excluded,
        now,
      )?;
      locked
        .account_last_assigned_ms
        .insert(picked_key.clone(), now);
      excluded.push(picked_key.clone());
      auto_targets.push((picked_key, picked_alias, Some(channel_pid)));
    }

    if explicit_targets.is_empty() && auto_targets.is_empty() {
      if !requested_keys.is_empty() {
        return Err("指定的 @成员当前未登录或不可用，请重新选择".to_string());
      }
      let group = locked
        .store
        .group_chats
        .iter()
        .find(|g| g.id == group_id);
      if let Some(group) = group.filter(|g| {
        matches!(g.workflow_mode, GroupWorkflowMode::Commander | GroupWorkflowMode::A2aRelay)
      }) {
        let preferred = (group.workflow_mode == GroupWorkflowMode::Commander)
          .then_some(group.commander.as_ref())
          .flatten();
        return Ok(preferred
          .and_then(|key| eligible_members.iter().find(|(member, _)| member == key))
          .or_else(|| eligible_members.first())
          .map(|(member, alias)| vec![(member.clone(), alias.clone(), None)])
          .unwrap_or_default());
      }
      return Ok(
        eligible_members
          .iter()
          .map(|(k, a)| (k.clone(), a.clone(), None))
          .collect(),
      );
    }

    let mut combined: Vec<(AccountKey, String, Option<ProviderId>)> = explicit_targets
      .into_iter()
      .map(|(k, a)| (k, a, None))
      .collect();
    combined.extend(auto_targets);
    Ok(combined)
  }

  pub async fn prepare_group_routes(
    &self, app: &AppHandle, group_id: String, targets: Vec<AccountKey>,
  ) -> Result<(), String> {
    use futures_util::stream::{self, StreamExt};
    self.require_team_write("准备群聊连接").await?;
    self.require_team_project_access("准备群聊连接", &group_id, true).await?;
    if targets.len() > 3 { return Ok(()); }
    let stop_ver = self.group_stop_version(&group_id);
    let routes = {
      let mut locked = self.inner.lock().await;
      if locked.active_group_id.as_deref() != Some(group_id.as_str()) || !locked.conflicts.is_empty() {
        return Ok(());
      }
      let Some(idx) = locked.store.group_chats.iter().position(|g| g.id == group_id) else {
        return Ok(());
      };
      let group = &locked.store.group_chats[idx];
      if !prism_dispatch::active(&group.shared_context) { return Ok(()); }
      let eligible = Self::collect_group_eligible_members_locked(&locked, idx);
      let targets = if targets.is_empty() && group.workflow_mode == GroupWorkflowMode::Commander {
        group.commander.clone().into_iter().collect()
      } else { targets };
      let now = now_ms();
      locked.group_route_warm_ms.retain(|_, at| now.saturating_sub(*at) < 30_000);
      let mut routes = Vec::new();
      for k in targets {
        if !k.provider_id.is_muse() || !eligible.iter().any(|(m, _)| *m == k) { continue; }
        let key = base_account_key(&k);
        if locked.in_flight_protocol_muse.contains_key(&key)
          || locked.group_route_warm_ms.contains_key(&key) { continue; }
        let Some(acc) = Self::find_group_member_account_locked(&locked, &key) else { continue };
        let Ok(proxy) = Self::resolve_account_effective_proxy(&locked.store, acc) else { continue };
        routes.push((key, proxy));
      }
      routes
    };
    stream::iter(routes).for_each_concurrent(3, |(key, proxy)| {
      let id = &group_id;
      async move {
        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
        let Ok(_permit) = SLOTS.try_acquire() else { return };
        // Background work must not monopolize the platform's login-state
        // reader. A real send still performs its full normal checks.
        let Ok(Ok(header)) = tokio::time::timeout(
          std::time::Duration::from_millis(800),
          self.read_protocol_cookie_header_for_key(app, &key),
        ).await else { return };
        if self.require_team_project_access("准备群聊连接", id, true).await.is_err() { return; }
        let prepare = {
          let mut locked = self.inner.lock().await;
          if locked.active_group_id.as_ref() != Some(id) || self.group_stop_version(id) != stop_ver
            || locked.in_flight_protocol_muse.contains_key(&key) || !locked.conflicts.is_empty()
            || locked.group_route_warm_ms.contains_key(&key)
            || !locked.store.group_chats.iter().any(|g|
              g.id == *id && prism_dispatch::active(&g.shared_context) && g.members.contains(&key)
            ) { return; }
          let Some(prepare) = crate::protocol_muse::prepare_muse_route(&key.uuid, id, proxy, header) else { return };
          locked.group_route_warm_ms.insert(key, now_ms());
          prepare
        };
        drop(_permit);
        prepare.await;
      }
    }).await;
    Ok(())
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn send_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    content: String,
    target_members: Option<Vec<AccountKey>>,
    auto_channels: Option<Vec<String>>,
    attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
    reply_to_id: Option<String>,
    template_id: Option<String>,
  ) -> Result<ManagerSnapshot, String> {
    // Command path only: internal callers (IM bridge) use
    // send_group_message_inner directly and are not team-gated.
    self.require_team_write("发送群消息").await?;
    self.require_team_project_access("发送群消息", &group_id, true).await?;
    let audit_group_id = group_id.clone();
    // R2-03: non-admin team members may not trigger execution agents.
    let restrict_exec_agents = !self.team_actor_is_admin().await;
    let (snap, _user_msg_id) = self
      .send_group_message_inner(app, group_id, content, target_members, auto_channels, None, attachments, reply_to_id, template_id, None, restrict_exec_agents)
      .await?;
    self
      .audit_team_write(
        "send_group_message",
        &format!("发送群消息 group={audit_group_id}"),
      )
      .await;
    Ok(snap)
  }

  #[allow(clippy::too_many_arguments)]
  pub(crate) async fn send_group_message_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    content: String,
    target_members: Option<Vec<AccountKey>>,
    auto_channels: Option<Vec<String>>,
    sender_name_override: Option<String>,
    attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
    reply_to_id: Option<String>,
    template_id: Option<String>,
    linked_task_card_id: Option<String>,
    restrict_exec_agents: bool,
  ) -> Result<(ManagerSnapshot, String), String> {
      let trimmed = content.trim().to_string();
      let atts = attachments.unwrap_or_default();
      if atts.len() > 6 {
        return Err("单次最多附加 6 个文件".to_string());
      }
      for att in &atts {
        if att.data_base64.trim().is_empty() && att.local_path.as_deref().is_some_and(|p| !p.trim().is_empty()) {
          continue;
        }
        if att.data_base64.len() > 70_000_000 {
          return Err(format!("文件「{}」体积超过 50MB 限制", att.name));
        }
      }
      if trimmed.is_empty() && atts.is_empty() {
        return Err("发送内容不能为空".to_string());
      }
      if trimmed.chars().count() > 60000 {
        return Err("单条群聊消息不能超过 60000 字".to_string());
      }
      let effective_raw_content = if trimmed.is_empty() {
        "请查看并处理我上传的附件。".to_string()
      } else {
        trimmed.clone()
      };
      let user_sender_label = sender_name_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("我")
        .to_string();

      let group_automation_allowed = crate::extensions::is_group_automation_available(app).await;
      let (snap, user_msg_id, workflow_mode, dispatch_jobs) = {
        let mut locked = self.inner.lock().await;
        if !locked.conflicts.is_empty() {
          return Err("存在 UUID 归属冲突，请先处理冲突后再发消息".to_string());
        }
        let g_idx = locked
          .store
          .group_chats
          .iter()
          .position(|g| g.id == group_id)
          .ok_or_else(|| "未找到对应的群聊".to_string())?;

        let all_eligible_members =
          Self::collect_group_eligible_members_locked(&locked, g_idx);
        let is_exec_key = |locked: &InnerState, key: &AccountKey| {
          locked
            .store
            .external_agents
            .iter()
            .any(|e| &e.account_key() == key && e.is_execution_agent())
        };
        if restrict_exec_agents {
          // Explicitly targeting an execution agent is an error, not
          // a silent drop; untargeted dispatch simply excludes them.
          let explicit_exec = target_members
            .as_ref()
            .is_some_and(|targets| targets.iter().any(|k| is_exec_key(&locked, k)))
            || auto_channels
              .as_ref()
              .is_some_and(|chs| chs.iter().any(|c| c.trim().eq_ignore_ascii_case("cli")));
          let (mention_all_pre, mentioned_pre) =
            Self::group_mentions(&trimmed, &all_eligible_members, &locked.store.group_chats[g_idx].member_roles)?;
          let _ = mention_all_pre;
          if explicit_exec
            || mentioned_pre.iter().any(|k| is_exec_key(&locked, k))
          {
            return Err(
              "成员不能触发本地 CLI / 电脑操控智能体，请联系管理员或改选普通成员"
                .to_string(),
            );
          }
        }
        let eligible_members: Vec<(AccountKey, String)> = if restrict_exec_agents {
          all_eligible_members
            .into_iter()
            .filter(|(k, _)| !is_exec_key(&locked, k))
            .collect()
        } else {
          all_eligible_members
        };
        if eligible_members.is_empty() {
          return Err("没有可接收消息的可用成员（请检查成员登录或配置状态）".to_string());
        }

        let ts = now_ms();
        let req_template_id = template_id
          .as_deref()
          .map(str::trim)
          .filter(|s| !s.is_empty());
        let active_template = if group_automation_allowed {
          if let Some(tid) = req_template_id {
            let found = locked.store.group_chats[g_idx]
              .relay_templates
              .iter()
              .find(|t| t.id == tid)
              .cloned()
              .ok_or_else(|| "未找到对应的接力模板".to_string())?;
            Some(found)
          } else {
            None
          }
        } else {
          None
        };
        let (mention_all, mentioned) = Self::group_mentions(&trimmed, &eligible_members, &locked.store.group_chats[g_idx].member_roles)?;
        let has_user_selected_route = target_members.as_ref().is_some_and(|v| !v.is_empty())
          || auto_channels.as_ref().is_some_and(|v| !v.is_empty())
          || mention_all
          || !mentioned.is_empty()
          || prism_dispatch::parse_group_targeting(&trimmed).explicit_members();
        let (valid_reply_to_id, quoted_continue_targets) = {
          let group = &locked.store.group_chats[g_idx];
          let quoted = Self::validate_group_reply_target(group, reply_to_id.as_deref())?;
          let intent_text = Self::strip_routing_mentions(&trimmed, &eligible_members);
          let targets = if active_template.is_none()
            && !has_user_selected_route
            && Self::is_group_continuation_question(&intent_text)
          {
            quoted
              .map(|quoted_message| {
                Self::resolve_quoted_continuation_targets(group, quoted_message, &eligible_members)
              })
              .transpose()?
              .unwrap_or_default()
          } else {
            Vec::new()
          };
          (quoted.map(|message| message.id.clone()), targets)
        };
        let has_explicit_targets = has_user_selected_route || !quoted_continue_targets.is_empty();
        let effective_target_members = if let Some(ref tpl) = active_template {
          let step0_member = tpl
            .steps
            .first()
            .map(|st| st.member.clone())
            .filter(|m| eligible_members.iter().any(|(em, _)| em == m))
            .ok_or_else(|| "接力模板第 1 步成员当前不可用或已离开群聊，请检查登录状态或更新模板".to_string())?;
          Some(vec![step0_member])
        } else if quoted_continue_targets.is_empty() {
          target_members
        } else {
          Some(quoted_continue_targets.clone())
        };
        let (resolved_targets, resolved_auto_channels) = if active_template.is_some() {
          (effective_target_members, None)
        } else {
          (effective_target_members, auto_channels)
        };
        let target_accounts = Self::resolve_group_dispatch_targets_locked(
          &mut locked,
          &group_id,
          &trimmed,
          &eligible_members,
          resolved_targets,
          resolved_auto_channels,
          ts,
        )?;

        let user_media = if atts.is_empty() {
          Vec::new()
        } else {
          let app_data_dir = locked.app_data_dir.clone();
          let actor_key = super::team_accounts::locked_actor_key(&locked);
          Self::cache_user_upload_attachments(
            &app_data_dir,
            &atts,
            Some((&mut locked.picked_attachment_paths, &actor_key)),
          )?
        };
        let workflow_mode = if active_template.is_some() || linked_task_card_id.is_some() {
          GroupWorkflowMode::A2aRelay
        } else {
          locked.store.group_chats[g_idx].workflow_mode
        };
        let user_id = Uuid::new_v4().hyphenated().to_string();
        let target_keys: Vec<AccountKey> =
          target_accounts.iter().map(|(k, _, _)| k.clone()).collect();
        let user_msg = GroupChatMessage {
          id: user_id.clone(),
          role: "user".to_string(),
          sender: None,
          sender_name: user_sender_label,
          content: trimmed.clone(),
          created_at_ms: ts,
          status: GroupReplyStatus::Done,
          targets: target_keys,
          error: None,
          stage_label: None,
          hop_depth: 0,
          auto_routed_channel: None,
          media: user_media,
          pending_approval: None,
          remote_id: None,
          note_actions: Vec::new(),
          reply_to_id: valid_reply_to_id,
          task: None,
        };
        let sync_user_msg = Self::sanitize_sync_message_for_event(&user_msg);
        locked.store.group_chats[g_idx].messages.push(user_msg);

        let total_targets = target_accounts.len();
        let starts_commander = workflow_mode == GroupWorkflowMode::Commander && !has_explicit_targets
          && !(atts.is_empty() && prism_dispatch::active(&locked.store.group_chats[g_idx].shared_context)
            && prism_dispatch::quick_question(&trimmed));
        let first_owner_pair = target_accounts
          .first()
          .map(|(k, alias, _)| (k.clone(), alias.clone()));
        let tpl_step0_hint = active_template.as_ref().and_then(|tpl| {
          let st = tpl.steps.first()?;
          let mut parts = Vec::new();
          parts.push(format!("按接力模板「{}」第 1/{} 步执行", tpl.name, tpl.steps.len()));
          if !st.stage_prompt.trim().is_empty() {
            parts.push(format!("要求：{}", st.stage_prompt.trim()));
          }
          if !st.expected_deliverable.trim().is_empty() {
            parts.push(format!("期望交付物：{}", st.expected_deliverable.trim()));
          }
          Some(parts.join("\n"))
        });
        let mut jobs = Vec::with_capacity(total_targets);
        for (offset, (member_key, alias, auto_ch)) in target_accounts.into_iter().enumerate() {
          let stage_label = if workflow_mode == GroupWorkflowMode::Review && total_targets >= 2 {
            if offset == 0 {
              Some("方案初稿".to_string())
            } else if offset + 1 == total_targets && total_targets >= 3 {
              Some("综合定稿".to_string())
            } else {
              Some("交叉评审".to_string())
            }
          } else if starts_commander {
            Some("指挥拆解".to_string())
          } else if let Some(ref tpl) = active_template {
            Some(format!("模板·{} 1/{}", tpl.name, tpl.steps.len()))
          } else {
            None
          };
          let reply_msg_id = Uuid::new_v4().hyphenated().to_string();
          let mut task_obj = GroupReplyTask::new(
            &user_id,
            &effective_raw_content,
            match workflow_mode {
              GroupWorkflowMode::Commander if starts_commander => GroupTaskKind::CommanderPlan,
              GroupWorkflowMode::A2aRelay => GroupTaskKind::A2aRelay,
              _ => GroupTaskKind::Reply,
            },
          );
          if workflow_mode == GroupWorkflowMode::A2aRelay && offset == 0 {
            task_obj.instruction = tpl_step0_hint.clone();
          }
          task_obj.task_card_id = linked_task_card_id.clone();
          locked.store.group_chats[g_idx].messages.push(GroupChatMessage {
            id: reply_msg_id.clone(),
            role: "assistant".to_string(),
            sender: Some(member_key.clone()),
            sender_name: alias,
            content: String::new(),
            created_at_ms: ts + (offset as u64) + 1,
            status: GroupReplyStatus::Queued,
            targets: Vec::new(),
            error: None,
            stage_label: stage_label.clone(),
            hop_depth: 0,
            auto_routed_channel: auto_ch.as_ref().map(|p| p.as_str().to_string()),
            media: Vec::new(),
            pending_approval: None,
            remote_id: None,
            note_actions: Vec::new(),
            reply_to_id: None,
            task: Some(Box::new(task_obj)),
          });
          jobs.push((offset, member_key, reply_msg_id, stage_label, auto_ch));
        }

        let created_auto_card = group_automation_allowed
          && workflow_mode == GroupWorkflowMode::A2aRelay
          && linked_task_card_id.is_none()
          && sender_name_override.as_deref() != Some("进度提醒");
        if created_auto_card {
          if locked.store.group_chats[g_idx].task_cards.len() >= 100 {
            locked.store.group_chats[g_idx].task_cards.remove(0);
          }
          let step_lbl = active_template
            .as_ref()
            .map(|tpl| format!("模板 1/{}", tpl.steps.len()))
            .unwrap_or_else(|| "A2A 初始处理".to_string());
          locked.store.group_chats[g_idx].task_cards.push(GroupTaskCard {
            id: Uuid::new_v4().hyphenated().to_string(),
            title: crate::extensions::clean_task_card_title(&effective_raw_content),
            status: GroupTaskCardStatus::InProgress,
            root_user_msg_id: Some(user_id.clone()),
            current_owner: first_owner_pair.as_ref().map(|p| p.0.clone()),
            current_owner_name: first_owner_pair
              .as_ref()
              .map(|p| p.1.clone())
              .unwrap_or_default(),
            step_label: step_lbl,
            hop_count: 0,
            template_id: active_template.as_ref().map(|t| t.id.clone()),
            template_step_index: active_template.as_ref().map(|_| 0),
            deliverables: Vec::new(),
            last_error: None,
            created_at_ms: ts,
            updated_at_ms: ts,
            last_nudged_at_ms: None,
            escalated_at_ms: None,
          });
        }

        if let Err(error) = locked.persist_metadata() {
          let messages = &mut locked.store.group_chats[g_idx].messages;
          messages.truncate(messages.len() - jobs.len() - 1);
          if created_auto_card {
            locked.store.group_chats[g_idx].task_cards.pop();
          }
          return Err(error);
        }
        Self::spawn_self_hosted_event_push_with_media(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          Some(locked.app_data_dir.clone()),
          "group_message_upsert",
          format!("{}:{}", group_id, sync_user_msg.id),
          crate::self_hosted_sync::SyncEventPayload::GroupMessageUpsert {
            group_id: group_id.clone(),
            message: sync_user_msg,
          },
        );
        (
          Self::snapshot_from_locked(&locked),
          user_id,
          workflow_mode,
          jobs,
        )
      };

      self.emit_snapshot(app, &snap);
      #[cfg(desktop)]
      crate::desktop_tools::reset_chat_desktop_session(&format!("group:{group_id}"));

      match workflow_mode {
        GroupWorkflowMode::Review if dispatch_jobs.len() >= 2 => {
          let mgr = Arc::clone(self);
          let app_handle = app.clone();
          let gid = group_id.clone();
          let uid = user_msg_id.clone();
          let raw_content = effective_raw_content.clone();
          tauri::async_runtime::spawn(async move {
            mgr
              .run_group_review_pipeline(app_handle, gid, uid, raw_content, dispatch_jobs)
              .await;
          });
        }
        GroupWorkflowMode::Commander if dispatch_jobs.len() == 1 && dispatch_jobs[0].3.as_deref() == Some("指挥拆解") => {
          let (_, cmd_key, cmd_msg_id, _, auto_ch) = dispatch_jobs.into_iter().next().unwrap();
          let mgr = Arc::clone(self);
          let app_handle = app.clone();
          let gid = group_id.clone();
          let uid = user_msg_id.clone();
          let raw_content = effective_raw_content.clone();
          tauri::async_runtime::spawn(async move {
            mgr
              .run_group_commander_pipeline(
                app_handle,
                gid,
                uid,
                raw_content,
                cmd_key,
                cmd_msg_id,
                auto_ch,
                None,
              )
              .await;
          });
        }
        GroupWorkflowMode::A2aRelay => {
          for (_, member_key, msg_id, _, _) in dispatch_jobs {
            let mgr = Arc::clone(self);
            let app_handle = app.clone();
            let gid = group_id.clone();
            let uid = user_msg_id.clone();
            let raw_content = effective_raw_content.clone();
            tauri::async_runtime::spawn(async move {
              mgr
                .run_group_a2a_chain(
                  app_handle,
                  gid,
                  member_key,
                  msg_id,
                  uid,
                  raw_content,
                  0,
                  None,
                )
                .await;
            });
          }
        }
        _ => {
          for (_, member_key, msg_id, stage_label, auto_ch) in dispatch_jobs {
            let mgr = Arc::clone(self);
            let app_handle = app.clone();
            let gid = group_id.clone();
            let uid = user_msg_id.clone();
            let raw_content = effective_raw_content.clone();
            tauri::async_runtime::spawn(async move {
              let _ = mgr
                .run_group_member_turn_with_failover(
                  &app_handle,
                  &gid,
                  &member_key,
                  &msg_id,
                  &uid,
                  &raw_content,
                  stage_label.as_deref(),
                  None,
                  None,
                  0,
                  auto_ch.as_ref(),
                )
                .await;
            });
          }
        }
      }

      Ok((snap, user_msg_id))
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn run_group_member_turn_with_failover(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member_key: &AccountKey,
    msg_id: &str,
    user_msg_id: &str,
    raw_user_content: &str,
    stage_instruction: Option<&str>,
    fallback_stage_instruction: Option<&str>,
    attachment: Option<&GroupAttachment>,
    hop_depth: u8,
    auto_channel: Option<&ProviderId>,
  ) -> Option<(AccountKey, String)> {
    let stop_ver = self.group_stop_version(group_id);
    let task_stop_ver = self.group_task_stop_version(group_id, user_msg_id);
    let prepared = {
      let mut locked = self.inner.lock().await;
      let message = locked.store.group_chats.iter_mut().find(|group| group.id == group_id)?
        .messages.iter_mut().find(|message| message.id == msg_id)?;
      let mut task = message.task.as_deref().cloned()
        .unwrap_or_else(|| GroupReplyTask::new(user_msg_id, raw_user_content, GroupTaskKind::Reply));
      let previous = message.task.clone();
      task.instruction = stage_instruction.map(str::to_owned);
      task.fallback_instruction = fallback_stage_instruction.map(str::to_owned);
      task.attachment = attachment.cloned();
      let receipt_target = format!("group:{group_id}");
      if let Some(binding) = task.receipt_binding.as_mut() {
        binding.rebind_for_dispatch(member_key, &receipt_target);
      } else {
        task.receipt_binding = Some(crate::storage::ChatReceiptBinding::new(
          &task.user_msg_id,
          member_key,
          &receipt_target,
          1,
          1,
        ));
      }
      if previous.as_deref() == Some(&task) {
        Ok(())
      } else {
        message.task = Some(Box::new(task));
        let result = locked.persist_message(msg_id);
        if result.is_err() {
          if let Some(message) = locked.store.group_chats.iter_mut().find(|group| group.id == group_id)
            .and_then(|group| group.messages.iter_mut().find(|message| message.id == msg_id))
          {
            message.task = previous;
          }
        }
        result
      }
    };
    if let Err(error) = prepared {
      self
        .update_group_message_state(app, group_id, msg_id, GroupReplyStatus::Error, None, Some(Some(error)), false)
        .await;
      return None;
    }

    if let Some(reply) = self
      .run_group_member_turn(
        app,
        group_id,
        member_key,
        msg_id,
        user_msg_id,
        raw_user_content,
        stage_instruction,
        fallback_stage_instruction,
        attachment,
        hop_depth,
      )
      .await
    {
      let mut locked = self.inner.lock().await;
      locked.group_channel_last_account.insert(
        (group_id.to_string(), member_key.provider_id.clone()),
        member_key.clone(),
      );
      locked.account_cooldown_until_ms.remove(member_key);
      return Some((member_key.clone(), reply));
    }

    let now = now_ms();
    let failover_snap = {
      let mut locked = self.inner.lock().await;
      locked
        .account_cooldown_until_ms
        .insert(member_key.clone(), now + AUTO_ROUTE_COOLDOWN_MS);
      if let Some(channel_pid) = auto_channel {
        let Some(g_idx) = locked
          .store
          .group_chats
          .iter()
          .position(|g| g.id == group_id)
        else {
          return None;
        };
        let can_failover = !self.group_or_task_stop_changed(group_id, user_msg_id, stop_ver, task_stop_ver)
          && locked.store.group_chats[g_idx]
            .messages
            .iter()
            .find(|m| m.id == msg_id)
            .is_some_and(|m| {
              matches!(m.status, GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth)
                && m.content.trim().is_empty()
                && m.error.as_deref() != Some("已手动停止接力")
                && !m.task.as_ref().is_some_and(|task| task.submission_unconfirmed)
            });
        if !can_failover {
          return None;
        }
        let eligible_members = Self::collect_group_eligible_members_locked(&locked, g_idx);
        let excluded = [member_key.clone()];
        let Ok((next_key, next_alias)) = Self::select_auto_channel_account_locked(
          &locked,
          group_id,
          channel_pid,
          &eligible_members,
          &excluded,
          now,
        ) else {
          return None;
        };

        locked
          .account_last_assigned_ms
          .insert(next_key.clone(), now);
        if let Some(m) = locked.store.group_chats[g_idx]
          .messages
          .iter_mut()
          .find(|m| m.id == msg_id)
        {
          m.sender = Some(next_key.clone());
          m.sender_name = next_alias;
          m.status = GroupReplyStatus::Queued;
          m.error = None;
          m.content.clear();
          let receipt_target = format!("group:{group_id}");
          if let Some(task) = m.task.as_mut() {
            if let Some(binding) = task.receipt_binding.as_mut() {
              binding.rebind_for_dispatch(&next_key, &receipt_target);
            } else {
              task.receipt_binding = Some(crate::storage::ChatReceiptBinding::new(
                &task.user_msg_id,
                &next_key,
                &receipt_target,
                1,
                1,
              ));
            }
          }
        }
        if let Some(um) = locked.store.group_chats[g_idx]
          .messages
          .iter_mut()
          .find(|m| m.id == user_msg_id && m.role == "user")
        {
          if let Some(slot) = um.targets.iter_mut().find(|t| *t == member_key) {
            *slot = next_key.clone();
          }
        }
        locked.persist_or_notify(MessageWrites::All);
        Some((next_key, Self::snapshot_from_locked(&locked)))
      } else {
        None
      }
    };

    if let Some((next_key, snap)) = failover_snap {
      self.emit_snapshot(app, &snap);
      if let Some(reply) = self
        .run_group_member_turn(
          app,
          group_id,
          &next_key,
          msg_id,
          user_msg_id,
          raw_user_content,
          stage_instruction,
          fallback_stage_instruction,
          attachment,
          hop_depth,
        )
        .await
      {
        let mut locked = self.inner.lock().await;
        locked.group_channel_last_account.insert(
          (group_id.to_string(), next_key.provider_id.clone()),
          next_key.clone(),
        );
        locked.account_cooldown_until_ms.remove(&next_key);
        return Some((next_key, reply));
      } else {
        let mut locked = self.inner.lock().await;
        locked
          .account_cooldown_until_ms
          .insert(next_key, now_ms() + AUTO_ROUTE_COOLDOWN_MS);
      }
    }

    None
  }

  pub(super) async fn store_group_submission(
    &self,
    group_id: &str,
    msg_id: &str,
    receipt: Option<crate::protocol_dot::DotFollowupMeta>,
    unconfirmed: bool,
    submitted_prompt: Option<&str>,
  ) -> Result<(), String> {
    self
      .store_group_submission_inner(group_id, msg_id, receipt, unconfirmed, submitted_prompt, None)
      .await
  }

  pub(super) async fn store_group_submission_for_receipt(
    &self,
    group_id: &str,
    msg_id: &str,
    receipt: Option<crate::protocol_dot::DotFollowupMeta>,
    unconfirmed: bool,
    submitted_prompt: Option<&str>,
    receipt_binding: &crate::storage::ChatReceiptBinding,
  ) -> Result<(), String> {
    self
      .store_group_submission_inner(
        group_id,
        msg_id,
        receipt,
        unconfirmed,
        submitted_prompt,
        Some(receipt_binding),
      )
      .await
  }

  async fn store_group_submission_inner(
    &self,
    group_id: &str,
    msg_id: &str,
    receipt: Option<crate::protocol_dot::DotFollowupMeta>,
    unconfirmed: bool,
    submitted_prompt: Option<&str>,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) -> Result<(), String> {
    let mut locked = self.inner.lock().await;
    let group_index = locked.store.group_chats.iter().position(|group| group.id == group_id)
      .ok_or_else(|| "未找到原任务".to_string())?;
    let message_index = locked.store.group_chats[group_index].messages.iter()
      .position(|message| message.id == msg_id)
      .ok_or_else(|| "未找到原任务".to_string())?;
    let message = &mut locked.store.group_chats[group_index].messages[message_index];
    // Stop may have been pressed while this member was waiting for a seat
    // or connecting. Keep cleanup and late delivery receipts available.
    if unconfirmed && receipt.is_none() && message.status == GroupReplyStatus::Error
      && message.error.as_deref() == Some("已手动停止接力")
    {
      return Err("已手动停止接力".into());
    }
    let task = message.task.as_mut()
      .ok_or_else(|| "未找到原任务".to_string())?;
    if let Some(incoming) = receipt_binding {
      let current = task.receipt_binding.as_ref();
      if !current.is_some_and(|current| incoming.can_update(current)) {
        return Err("回执尝试已过期，未覆盖新尝试".into());
      }
    }
    if task.submission_unconfirmed == unconfirmed && task.dot_receipt == receipt
      && task.submitted_prompt.as_deref() == submitted_prompt
    {
      return Ok(());
    }
    let previous = (
      std::mem::replace(&mut task.submission_unconfirmed, unconfirmed),
      std::mem::replace(&mut task.dot_receipt, receipt),
      std::mem::replace(&mut task.submitted_prompt, submitted_prompt.map(str::to_owned)),
    );
    if let Err(error) = locked.persist_message(msg_id) {
      if let Some(task) = locked.store.group_chats[group_index].messages[message_index].task.as_mut() {
        (task.submission_unconfirmed, task.dot_receipt, task.submitted_prompt) = previous;
      }
      return Err(error);
    }
    Ok(())
  }

  pub(super) fn group_reply_chain_outcome(
    group: &GroupChatRecord,
    message: &GroupChatMessage,
  ) -> GroupReplyChainOutcome {
    let mut replies = vec![message];
    let mut seen = HashSet::from([message.id.as_str()]);
    let mut next = 0;
    let mut failure: Option<String> = None;
    while let Some(reply) = replies.get(next).copied() {
      match reply.status {
        GroupReplyStatus::Queued
        | GroupReplyStatus::Sending
        | GroupReplyStatus::Streaming
        | GroupReplyStatus::WaitingApproval => return GroupReplyChainOutcome::Pending,
        GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth if failure.is_none() => {
          failure = Some(reply.error.clone().unwrap_or_else(|| {
            (if reply.status == GroupReplyStatus::NeedsAuth {
              "成员授权未完成"
            } else {
              "成员执行失败"
            })
            .to_string()
          }));
        }
        _ => {}
      }
      replies.extend(group.messages.iter().filter(|followup| {
        followup.role == "assistant"
          && followup.reply_to_id.as_deref() == Some(reply.id.as_str())
          && seen.insert(followup.id.as_str())
      }));
      next += 1;
    }
    if let Some(error) = failure {
      return GroupReplyChainOutcome::Failed(error);
    }
    GroupReplyChainOutcome::Complete(replies.into_iter()
      .filter(|reply| reply.status == GroupReplyStatus::Done && !reply.content.trim().is_empty())
      .map(|reply| reply.content.as_str())
      .collect::<Vec<_>>()
      .join("\n\n"))
  }

  fn completed_group_reply_text(group: &GroupChatRecord, message: &GroupChatMessage) -> Option<String> {
    match Self::group_reply_chain_outcome(group, message) {
      GroupReplyChainOutcome::Complete(text) => Some(text),
      GroupReplyChainOutcome::Pending | GroupReplyChainOutcome::Failed(_) => None,
    }
  }

  pub(super) fn commander_worker_results(
    group: &GroupChatRecord,
    user_msg_id: &str,
    round: u8,
  ) -> Result<Vec<(String, String, Result<String, String>)>, String> {
    let mut results = Vec::new();
    for message in &group.messages {
      let Some(task) = message.task.as_ref().filter(|task| {
        task.kind == GroupTaskKind::CommanderWorker && task.user_msg_id == user_msg_id
          && message.hop_depth == round
      }) else {
        continue;
      };
      let result = match Self::group_reply_chain_outcome(group, message) {
        GroupReplyChainOutcome::Pending => {
          return Err("本轮仍有成员在执行或待确认，请处理后再汇总".to_string());
        }
        GroupReplyChainOutcome::Failed(error) => Err(error),
        GroupReplyChainOutcome::Complete(text) => Ok(text),
      };
      let (slot, label) = task.worker_label.clone().unwrap_or_else(|| {
        (crate::group_orchestrator::slot_label(results.len()), message.sender_name.clone())
      });
      results.push((slot, label, result));
    }
    if results.is_empty() {
      return Err("找不到这一轮的成员结果".to_string());
    }
    Ok(results)
  }

  pub(super) async fn continue_group_commander(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let (task, member, text, round, snapshot) = {
      let locked = self.inner.lock().await;
      if !locked.conflicts.is_empty() {
        return Err("存在 UUID 归属冲突，请先处理冲突后再继续指挥".to_string());
      }
      let group = locked.store.group_chats.iter().find(|group| group.id == group_id)
        .ok_or_else(|| "未找到对应的群聊".to_string())?;
      let message = group.messages.iter().find(|message| message.id == msg_id)
        .ok_or_else(|| "未找到原任务".to_string())?;
      let (task, member) = message.task.as_deref().zip(message.sender.as_ref())
        .filter(|(task, _)| task.has_dispatch && message.status == GroupReplyStatus::Done)
        .ok_or_else(|| "该回复没有待执行的派单".to_string())?;
      let chain_text = match Self::group_reply_chain_outcome(group, message) {
        GroupReplyChainOutcome::Complete(text) => text,
        GroupReplyChainOutcome::Pending => {
          return Err("该回复仍有后续执行中，请等待终态后再继续指挥".to_string());
        }
        GroupReplyChainOutcome::Failed(error) => return Err(error),
      };
      let next_round = message.hop_depth + 1;
      let mut next_round_tasks = group.messages.iter().filter(|other| other.hop_depth == next_round)
        .filter_map(|other| other.task.as_deref())
        .filter(|other_task| other_task.user_msg_id == task.user_msg_id);
      if next_round_tasks.clone().any(|task| task.kind == GroupTaskKind::CommanderSummary) {
        return Err("下一轮已有汇总记录，请从该记录继续".to_string());
      }
      if next_round_tasks.any(|task| task.kind == GroupTaskKind::CommanderWorker) {
        Self::commander_worker_results(group, &task.user_msg_id, next_round)?;
      }
      (task.clone(), member.clone(), chain_text, message.hop_depth, Self::snapshot_from_locked(&locked))
    };
    let manager = Arc::clone(self);
    let app = app.clone();
    let group_id = group_id.to_string();
    let msg_id = msg_id.to_string();
    tauri::async_runtime::spawn(async move {
      manager.run_group_commander_pipeline(
        app, group_id, task.user_msg_id, task.prompt, member, msg_id, None, Some((text, round)),
      ).await;
    });
    Ok(snapshot)
  }

  pub(super) async fn resume_group_workflow_after_recovery(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
  ) {
    enum ResumeWorkflow {
      A2a {
        member: AccountKey,
        user_msg_id: String,
        prompt: String,
        hop_depth: u8,
        text: String,
      },
      Review {
        user_msg_id: String,
        prompt: String,
        completed: Vec<(String, String)>,
        remaining_jobs: Vec<(usize, AccountKey, String, Option<String>, Option<ProviderId>)>,
      },
      Commander,
      Hold,
    }
    let action = {
      let locked = self.inner.lock().await;
      if decision_cycle::owns_reply(&locked, group_id, msg_id) {
        return;
      }
      locked
        .store
        .group_chats
        .iter()
        .find(|group| group.id == group_id)
        .and_then(|group| {
          let message = group.messages.iter().find(|m| m.id == msg_id)?;
          if message.status != GroupReplyStatus::Done {
            return Some(ResumeWorkflow::Commander);
          }
          let task = message.task.as_ref()?;
          if task.kind == GroupTaskKind::A2aRelay {
            let text = match Self::group_reply_chain_outcome(group, message) {
              GroupReplyChainOutcome::Complete(text) => text,
              GroupReplyChainOutcome::Pending | GroupReplyChainOutcome::Failed(_) => {
                return Some(ResumeWorkflow::Hold);
              }
            };
            return Some(ResumeWorkflow::A2a {
              member: message.sender.clone()?,
              user_msg_id: task.user_msg_id.clone(),
              prompt: task.prompt.clone(),
              hop_depth: message.hop_depth,
              text,
            });
          }
          if task.kind == GroupTaskKind::Reply
            && Self::is_group_review_stage(message.stage_label.as_deref())
          {
            let user_msg_id = task.user_msg_id.clone();
            let prompt = task.prompt.clone();
            let mut completed: Vec<(String, String)> = Vec::new();
            let mut remaining_jobs = Vec::new();
            for (idx, m) in group.messages.iter().enumerate() {
              if m.role != "assistant" {
                continue;
              }
              let Some(t) = m.task.as_ref() else {
                continue;
              };
              if t.user_msg_id != user_msg_id
                || t.kind != GroupTaskKind::Reply
                || !Self::is_group_review_stage(m.stage_label.as_deref())
              {
                continue;
              }
              if m.status == GroupReplyStatus::Done {
                let Some(ref mk) = m.sender else {
                  continue;
                };
                let text = match Self::group_reply_chain_outcome(group, m) {
                  GroupReplyChainOutcome::Complete(text) => text,
                  GroupReplyChainOutcome::Pending | GroupReplyChainOutcome::Failed(_) => {
                    return Some(ResumeWorkflow::Hold);
                  }
                };
                let alias = Self::resolve_member_alias_locked(&locked, mk)
                  .unwrap_or_else(|| mk.uuid.chars().take(6).collect());
                completed.push((alias, text));
              } else if m.status == GroupReplyStatus::Queued {
                let Some(ref mk) = m.sender else {
                  continue;
                };
                remaining_jobs.push((
                  idx,
                  mk.clone(),
                  m.id.clone(),
                  m.stage_label.clone(),
                  m.auto_routed_channel
                    .as_deref()
                    .and_then(ProviderId::parse),
                ));
              }
            }
            return Some(ResumeWorkflow::Review {
              user_msg_id,
              prompt,
              completed,
              remaining_jobs,
            });
          }
          Some(ResumeWorkflow::Commander)
        })
    };
    match action {
      Some(ResumeWorkflow::A2a {
        member,
        user_msg_id,
        prompt,
        hop_depth,
        text,
      }) => {
        tauri::async_runtime::spawn(Arc::clone(self).run_group_a2a_chain(
          app.clone(),
          group_id.to_string(),
          member,
          msg_id.to_string(),
          user_msg_id,
          prompt,
          hop_depth,
          Some(text),
        ));
      }
      Some(ResumeWorkflow::Review {
        user_msg_id,
        prompt,
        completed,
        remaining_jobs,
      }) if !remaining_jobs.is_empty() => {
        tauri::async_runtime::spawn(Arc::clone(self).run_group_review_pipeline_from(
          app.clone(),
          group_id.to_string(),
          user_msg_id,
          prompt,
          completed,
          remaining_jobs,
        ));
      }
      Some(ResumeWorkflow::Hold) => {}
      _ => {
        let _ = self.continue_group_commander(app, group_id, msg_id).await;
      }
    }
  }

  async fn recover_unconfirmed_group_reply(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
  ) -> Result<Option<ManagerSnapshot>, String> {
    let recovery = {
      let locked = self.inner.lock().await;
      if !locked.conflicts.is_empty() {
        return Err("存在 UUID 归属冲突，请先处理冲突后再同步".to_string());
      }
      locked.store.group_chats.iter().find(|group| group.id == group_id)
        .and_then(|group| group.messages.iter().find(|message| message.id == msg_id))
        .filter(|message| matches!(message.status, GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth))
        .and_then(|message| {
          let task = message.task.as_deref().filter(|task| task.submission_unconfirmed)?;
          let member = message.sender.as_ref()?;
          Some((task.clone(), member.clone(), locked.app_data_dir.clone()))
        })
    };
    let Some((task, member, app_data_dir)) = recovery else {
      return Ok(None);
    };
    let Some(receipt) = task.dot_receipt.as_ref() else {
      return Err("原请求可能已提交，请先在原会话确认执行结果".to_string());
    };
    let base_key = base_account_key(&member);
    let proxy = {
      let locked = self.inner.lock().await;
      let account = Self::find_group_member_account_locked(&locked, &member)
        .ok_or_else(|| "找不到原任务账号".to_string())?;
      Self::resolve_account_effective_proxy(&locked.store, account)?
    };
    let cookie = self.read_protocol_cookie_header_for_key(app, &base_key).await.unwrap_or_default();
    let response = crate::protocol_dot::poll_room_dot_messages(
      &app_data_dir.join("profiles").join(&base_key.uuid), proxy.as_ref(), &cookie, receipt, true,
    ).await;
    let crate::protocol_client::ProtocolOutcome::Ok(response) = response else {
      return Err("暂时无法核对原请求，请稍后重试".to_string());
    };
    if response.in_progress || response.text.trim().is_empty()
      || (task.await_dispatch && !crate::group_orchestrator::has_complete_dispatch(&response.text))
    {
      return Err("原请求尚未返回完整结果，请稍后再同步".to_string());
    }
    let text = Self::clean_extracted_reply_text(&response.text);
    if text.trim().is_empty() {
      return Err("原请求尚未返回完整结果，请稍后再同步".to_string());
    }
    let hop_depth = {
      let mut locked = self.inner.lock().await;
      let message = locked.store.group_chats.iter_mut().find(|group| group.id == group_id)
        .and_then(|group| group.messages.iter_mut().find(|message| message.id == msg_id))
        .ok_or_else(|| "未找到原任务".to_string())?;
      if message.task.as_deref() != Some(&task)
        || !matches!(message.status, GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth)
      {
        return Ok(Some(Self::snapshot_from_locked(&locked)));
      }
      if response.messages.len() == 1 {
        message.remote_id = Some(response.messages[0].id.clone());
      }
      message.status = GroupReplyStatus::Streaming;
      message.hop_depth
    };
    self.update_group_message_state(
      app, group_id, msg_id, GroupReplyStatus::Done, Some(text), Some(None), true,
    ).await;
    if !task.await_dispatch {
      let mut receipt = receipt.clone();
      receipt.initial_remote_ids = response.messages.into_iter().map(|message| message.id).collect();
      let profile_dir = app_data_dir.join("profiles").join(&base_key.uuid);
      self.spawn_group_dot_followup_watcher(
        app, group_id.to_string(), member, base_key.uuid, msg_id.to_string(),
        task.user_msg_id, task.prompt, profile_dir, proxy, cookie, hop_depth, receipt,
      );
    }
    self.resume_group_workflow_after_recovery(app, group_id, msg_id).await;
    Ok(Some(self.get_snapshot().await))
  }

  pub async fn retry_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    msg_id: String,
    resume_commander: bool,
  ) -> Result<ManagerSnapshot, String> {
      self.require_team_project_access("重试群消息", &group_id, true).await?;
      if resume_commander {
        return self.continue_group_commander(app, &group_id, &msg_id).await;
      }
      if let Some(snapshot) = self.recover_unconfirmed_group_reply(app, &group_id, &msg_id).await? {
        return Ok(snapshot);
      }
      let (snap, member_key, task, hop_depth, auto_ch, run_msg_id) = {
        let mut locked = self.inner.lock().await;
        if !locked.conflicts.is_empty() {
          return Err("存在 UUID 归属冲突，请先处理冲突后再重试".to_string());
        }
        let g_idx = locked
          .store
          .group_chats
          .iter()
          .position(|g| g.id == group_id)
          .ok_or_else(|| "未找到对应的群聊".to_string())?;
        let msg_idx = locked.store.group_chats[g_idx]
          .messages
          .iter()
          .position(|m| m.id == msg_id && m.role == "assistant")
          .ok_or_else(|| "未找到可重试的回复消息".to_string())?;

        let target_msg = &locked.store.group_chats[g_idx].messages[msg_idx];
        // Recovery above may read an existing receipt. Never replay a decision via chat retry.
        if decision_cycle::owns_reply(&locked, &group_id, &msg_id) {
          return Err("决策任务不可直接重发，请在执行跟踪中只读核对原结果".into());
        }
        let summarize_again = target_msg.status == GroupReplyStatus::Done
          && target_msg.task.as_ref().is_some_and(|task| task.kind == GroupTaskKind::CommanderSummary);
        if !summarize_again && !matches!(
          target_msg.status,
          GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth
        ) {
          return Err("仅支持重试失败的任务或重新汇总".to_string());
        }
        if target_msg.task.as_ref().is_some_and(|task| task.submission_unconfirmed) {
          return Err("原请求可能已提交，请先在原会话确认执行结果".to_string());
        }
        let member_key = target_msg
          .sender
          .clone()
          .ok_or_else(|| "找不到该消息对应的成员".to_string())?;
        let hop_depth = target_msg.hop_depth;
        let auto_ch = target_msg
          .auto_routed_channel
          .as_deref()
          .and_then(ProviderId::parse);

        let member_available = if member_key.provider_id.is_external() {
          locked
            .store
            .external_agents
            .iter()
            .any(|e| e.account_key() == member_key)
        } else {
          Self::find_group_member_account_locked(&locked, &member_key).is_some_and(|acc| {
            acc.auth_state != AuthState::LoggedOut
              && resolve_provider(&acc.provider_id).is_some_and(|s| s.info.enabled)
          })
        };
        if !member_available {
          return Err("该成员当前未登录或配置不可用，请先检查成员状态".to_string());
        }

        let group = &locked.store.group_chats[g_idx];
        let mut task = if let Some(task) = target_msg.task.as_deref() {
          task.clone()
        } else {
          if target_msg.stage_label.is_some() || hop_depth > 0 {
            return Err("这条记录缺少原任务指令，请从原问题重新开始".to_string());
          }
          let parent = group.messages[..msg_idx].iter().rev().find(|message| message.role == "user")
            .filter(|message| message.targets.contains(&member_key))
            .ok_or_else(|| "找不到对应的原始提问消息，请重新发送".to_string())?;
          let prompt = if parent.content.trim().is_empty() {
            "请查看并处理我上传的附件。"
          } else {
            &parent.content
          };
          GroupReplyTask::new(&parent.id, prompt, GroupTaskKind::Reply)
        };
        let stage_label = target_msg.stage_label.as_deref();
        if task.instruction.is_none() && Self::is_group_review_stage(stage_label) {
          let mut earlier_stages = group.messages[..msg_idx].iter().filter(|message| {
            Self::is_group_review_stage(message.stage_label.as_deref())
              && message.task.as_ref().is_some_and(|earlier_task| earlier_task.user_msg_id == task.user_msg_id)
          }).peekable();
          if stage_label != Some("方案初稿") && !earlier_stages.peek().is_some_and(|draft| {
            draft.stage_label.as_deref() == Some("方案初稿")
          }) {
            return Err("请先完成前序评审阶段".to_string());
          }
          let mut completed = Vec::new();
          for earlier in earlier_stages {
            let text = Self::completed_group_reply_text(group, earlier)
              .filter(|text| earlier.status == GroupReplyStatus::Done && !text.is_empty())
              .ok_or_else(|| "请先完成前序评审阶段".to_string())?;
            completed.push((earlier.sender_name.clone(), text));
          }
          let (instruction, fallback, attachment) =
            Self::build_group_review_stage(&member_key, stage_label, &completed);
          task.instruction = Some(instruction);
          task.fallback_instruction = fallback;
          task.attachment = attachment;
        }
        if summarize_again {
          if group.messages.iter().any(|message| {
            message.hop_depth == hop_depth
              && matches!(message.status, GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming)
              && message.task.as_ref().is_some_and(|other| {
                other.kind == GroupTaskKind::CommanderSummary && other.user_msg_id == task.user_msg_id
              })
          }) {
            return Err("该轮已在重新汇总".to_string());
          }
          let results = Self::commander_worker_results(group, &task.user_msg_id, hop_depth)?;
          task.instruction = Some(crate::group_orchestrator::build_commander_synthesis_instruction(
            hop_depth, hop_depth, &task.prompt, &results, member_key.provider_id.is_hark(),
          ));
          task.await_dispatch = false;
          task.commander_round_limit = Some(hop_depth);
          task.has_dispatch = false;
        }

        let run_msg_id = if summarize_again {
          let mut message = target_msg.clone();
          message.id = Uuid::new_v4().hyphenated().to_string();
          message.created_at_ms = now_ms();
          message.content.clear();
          message.error = None;
          message.pending_approval = None;
          message.remote_id = None;
          message.media.clear();
          message.note_actions.clear();
          message.reply_to_id = Some(msg_id.clone());
          message.stage_label = Some(format!("重新汇总 · R{hop_depth}"));
          message.status = GroupReplyStatus::Queued;
          message.task = Some(Box::new(task.clone()));
          let summary_id = message.id.clone();
          locked.store.group_chats[g_idx].messages.push(message);
          if let Err(error) = locked.persist_metadata() {
            locked.store.group_chats[g_idx].messages.pop();
            return Err(error);
          }
          summary_id
        } else {
        let msg_mut = &mut locked.store.group_chats[g_idx].messages[msg_idx];
        let prev_status = msg_mut.status;
        let prev_content = std::mem::take(&mut msg_mut.content);
        let prev_error = msg_mut.error.take();
        let prev_approval = msg_mut.pending_approval.take();
        let prev_task = msg_mut.task.replace(Box::new(task.clone()));
        msg_mut.status = GroupReplyStatus::Queued;
        if let Err(err) = locked.persist() {
          let msg_revert = &mut locked.store.group_chats[g_idx].messages[msg_idx];
          msg_revert.status = prev_status;
          msg_revert.content = prev_content;
          msg_revert.error = prev_error;
          msg_revert.pending_approval = prev_approval;
          msg_revert.task = prev_task;
          return Err(err);
        }
        if let Ok(mut map) = self.group_webview_interactions.lock() {
          map.remove(&msg_id);
        }
        msg_id
        };

        (
          Self::snapshot_from_locked(&locked),
          member_key,
          task,
          hop_depth,
          auto_ch,
          run_msg_id,
        )
      };

      self.emit_snapshot(app, &snap);

      let mgr = Arc::clone(self);
      let app_handle = app.clone();
      let gid = group_id.clone();
      let mid = run_msg_id;
      tauri::async_runtime::spawn(async move {
        if task.kind == GroupTaskKind::CommanderPlan {
          mgr.run_group_commander_pipeline(
            app_handle, gid, task.user_msg_id, task.prompt, member_key, mid, auto_ch, None,
          ).await;
          return;
        }
        if task.kind == GroupTaskKind::A2aRelay {
          mgr.run_group_a2a_chain(
            app_handle, gid, member_key, mid, task.user_msg_id, task.prompt, hop_depth, None,
          ).await;
          return;
        }
        let reply = mgr
          .run_group_member_turn_with_failover(
            &app_handle,
            &gid,
            &member_key,
            &mid,
            &task.user_msg_id,
            &task.prompt,
            task.instruction.as_deref(),
            task.fallback_instruction.as_deref(),
            task.attachment.as_ref(),
            hop_depth,
            auto_ch.as_ref(),
          )
          .await;
        if reply.is_some() && task.kind == GroupTaskKind::CommanderSummary {
          let _ = mgr.continue_group_commander(&app_handle, &gid, &mid).await;
        }
      });

      Ok(snap)
  }

  pub async fn sync_group_message_reply(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    msg_id: String,
  ) -> Result<ManagerSnapshot, String> {
    self.require_team_project_access("同步群回复", &group_id, true).await?;
    let is_dot_reply = {
      let locked = self.inner.lock().await;
      locked.store.group_chats.iter().find(|group| group.id == group_id)
        .and_then(|group| group.messages.iter().find(|message| message.id == msg_id))
        .and_then(|message| message.sender.as_ref())
        .is_some_and(|member| member.provider_id.is_dot())
    };
    if is_dot_reply {
      return self.recover_unconfirmed_group_reply(app, &group_id, &msg_id).await?
        .ok_or_else(|| "当前消息没有待同步的 Dot 请求".to_string());
    }
    #[cfg(not(desktop))]
    {
      let _ = (app, group_id, msg_id);
      Err("群聊功能暂仅支持桌面端".to_string())
    }

    #[cfg(desktop)]
    {
      let (member_key, prompt, match_original, app_data_dir, previous_status, member_lock) = {
        let mut locked = self.inner.lock().await;
        if !locked.conflicts.is_empty() {
          return Err("存在 UUID 归属冲突，请先处理冲突后再同步".to_string());
        }
        let g_idx = locked
          .store
          .group_chats
          .iter()
          .position(|g| g.id == group_id)
          .ok_or_else(|| "未找到对应的群聊".to_string())?;
        let msg_idx = locked.store.group_chats[g_idx]
          .messages
          .iter()
          .position(|m| m.id == msg_id && m.role == "assistant")
          .ok_or_else(|| "未找到可同步的回复消息".to_string())?;

        let target_msg = &locked.store.group_chats[g_idx].messages[msg_idx];
        if matches!(
          target_msg.status,
          GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming
        ) {
          return Err("该消息仍在生成中，请稍候".to_string());
        }
        let member_key = target_msg
          .sender
          .clone()
          .ok_or_else(|| "找不到该消息对应的成员".to_string())?;
        if member_key.provider_id.is_external() {
          return Err("API/CLI 成员不支持从页面同步，请使用重试".to_string());
        }
        if member_key.provider_id.is_cue() {
          return Err("Cue 使用原生协议通道，请直接点击「重试」".to_string());
        }
        let member_available = Self::find_group_member_account_locked(&locked, &member_key).is_some_and(|acc| {
          acc.auth_state != AuthState::LoggedOut
            && resolve_provider(&acc.provider_id).is_some_and(|s| s.info.enabled)
        });
        if !member_available {
          return Err("该成员当前未登录或配置不可用，请先检查成员状态".to_string());
        }
        let match_original = target_msg.task.as_ref().is_some_and(|task| task.submission_unconfirmed);
        let prompt = if match_original {
          target_msg.task.as_ref().and_then(|task| task.submitted_prompt.clone())
            .ok_or_else(|| "原请求可能已提交，请先在原会话确认执行结果".to_string())?
        } else if let Some(task) = target_msg.task.as_ref() {
          task.prompt.clone()
        } else if member_key.provider_id.is_muse() {
          return Err("未能确认原请求，请前往原会话查看".to_string());
        } else {
          locked.store.group_chats[g_idx].messages[..msg_idx].iter().rev()
            .find(|m| m.role == "user" && !m.content.trim().is_empty())
            .map(|m| m.content.clone())
            .unwrap_or_default()
        };
        let previous_status = target_msg.status;
        let member_lock = Arc::clone(locked.group_member_locks.entry(base_account_key(&member_key)).or_default());
        (member_key, prompt, match_original, locked.app_data_dir.clone(), previous_status, member_lock)
      };

      let _member_guard = member_lock.try_lock()
        .map_err(|_| "该成员正在处理其他任务，请稍后再同步".to_string())?;
      let (wv, _) = self
        .ensure_group_member_webview_ready(app, &member_key)
        .await?;
      Self::wake_and_settle_group_webview(&wv).await;

      let host = wv
        .url()
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_ascii_lowercase()))
        .unwrap_or_default();
      let adapter = site_adapters::resolve_adapter_for_host(&app_data_dir, &host);
      let is_hark = host.contains("hark.com");

      let sync_js = build_group_sync_latest_js(&adapter, &prompt, match_original || member_key.provider_id.is_muse());
      let res = Self::eval_json_callback(&wv, &sync_js)
        .await
        .ok_or_else(|| "读取该账号页面内容超时，请前往原生页面确认后重试".to_string())?;
      let raw_text = res
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      let mut final_text = Self::clean_extracted_reply_text(&raw_text);
      if is_hark && !final_text.trim().is_empty() {
        final_text = self
          .extract_hark_expanded_card_if_needed(&wv, &final_text)
          .await;
        final_text = Self::clean_extracted_reply_text(&final_text);
      }
      if final_text.trim().is_empty() {
        let err_hint = res
          .get("error")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
          .unwrap_or("暂未从该账号原生页面读取到有效回复，请前往页面确认后再同步");
        return Err(err_hint.to_string());
      }

      {
        let mut locked = self.inner.lock().await;
        let g = locked
          .store
          .group_chats
          .iter_mut()
          .find(|g| g.id == group_id)
          .ok_or_else(|| "未找到对应的群聊".to_string())?;
        let m = g
          .messages
          .iter_mut()
          .find(|m| m.id == msg_id && m.role == "assistant")
          .ok_or_else(|| "未找到可同步的回复消息".to_string())?;
        if m.status != previous_status || m.sender.as_ref() != Some(&member_key)
          || (match_original && m.task.as_ref().and_then(|task| task.submitted_prompt.as_deref()) != Some(&prompt))
          || (!match_original && member_key.provider_id.is_muse() && m.task.as_ref().map(|task| &task.prompt) != Some(&prompt))
        {
          return Err("任务状态已更新，请刷新后再同步".to_string());
        }
        if previous_status != GroupReplyStatus::Done {
          m.status = GroupReplyStatus::Streaming;
        }
      }
      self.update_group_message_state(
        app, &group_id, &msg_id, GroupReplyStatus::Done, Some(final_text), Some(None), true,
      ).await;
      drop(_member_guard);
      if previous_status != GroupReplyStatus::Done {
        self.resume_group_workflow_after_recovery(app, &group_id, &msg_id).await;
      }
      Ok(self.get_snapshot().await)
    }
  }

  #[cfg(desktop)]
  pub(super) async fn eval_json_callback(webview: &tauri::Webview, js: &str) -> Option<serde_json::Value> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_cell = Arc::new(std::sync::Mutex::new(Some(tx)));
    let tx_inner = Arc::clone(&tx_cell);
    webview
      .eval_with_callback(js, move |raw| {
        if let Some(sender) = tx_inner.lock().unwrap().take() {
          let _ = sender.send(raw);
        }
      })
      .ok()?;
    let raw = tokio::time::timeout(std::time::Duration::from_millis(5000), rx)
      .await
      .ok()?
      .ok()?;
    if let Ok(inner_json) = serde_json::from_str::<String>(&raw) {
      if let Ok(val) = serde_json::from_str::<serde_json::Value>(&inner_json) {
        return Some(val);
      }
    }
    serde_json::from_str::<serde_json::Value>(&raw).ok()
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_group_message_approval_state(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
  ) -> bool {
    self
      .update_group_message_approval_state_inner(
        app,
        group_id,
        msg_id,
        status,
        content_opt,
        error_opt,
        pending_approval,
        persist,
        None,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_group_message_approval_state_for_receipt(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
    receipt_binding: &crate::storage::ChatReceiptBinding,
  ) -> bool {
    self
      .update_group_message_approval_state_inner(
        app,
        group_id,
        msg_id,
        status,
        content_opt,
        error_opt,
        pending_approval,
        persist,
        Some(receipt_binding),
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  async fn update_group_message_approval_state_inner(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) -> bool {
    let (snap_opt, notify_info) = {
      let mut locked = self.inner.lock().await;
      let Some(group_index) = locked.store.group_chats.iter().position(|group| group.id == group_id) else {
        return false;
      };
      let group = &locked.store.group_chats[group_index];
      let group_name = group.name.clone();
      let Some(message_index) = group.messages.iter().position(|message| message.id == msg_id) else {
        return false;
      };
      let message = &group.messages[message_index];
      let has_dispatch = status == GroupReplyStatus::Done && message.task.as_ref().is_some_and(|task| {
        matches!(task.kind, GroupTaskKind::CommanderPlan | GroupTaskKind::CommanderSummary)
          && message.hop_depth < task.commander_round_limit.unwrap_or(group.max_relay_hops.clamp(1, MAX_GROUP_RELAY_HOPS))
          && message.sender.as_ref().is_some_and(|commander| {
            let workers = Self::commander_workers(&locked, group_index, commander);
            matches!(crate::group_orchestrator::parse_commander_plan(
              content_opt.as_deref().unwrap_or(&message.content), &workers, commander,
            ), crate::group_orchestrator::CommanderPlan::Dispatch { .. })
          })
      });
      let m = &mut locked.store.group_chats[group_index].messages[message_index];
      if m.status == GroupReplyStatus::Error && m.error.as_deref() == Some("已手动停止接力") {
        return false;
      }
      if let Some(incoming) = receipt_binding {
        let current = m.task.as_ref().and_then(|task| task.receipt_binding.as_ref());
        if !current.is_some_and(|current| incoming.can_update(current)) {
          return false;
        }
      }
      let prev_status = m.status;
      let text_only = !persist && prev_status == GroupReplyStatus::Streaming && status == prev_status
        && !m.content.trim().is_empty() && content_opt.as_ref().is_some_and(|text| !text.trim().is_empty())
        && error_opt.is_none() && pending_approval.is_none() && m.note_actions.is_empty();
      let mut changed = prev_status != status;
      m.status = status;
      if let Some(content) = content_opt {
        if m.content != content {
          m.content = content;
          changed = true;
        }
      }
      if let Some(err) = error_opt {
        if m.error != err {
          m.error = err;
          changed = true;
        }
      }
      if let Some(ap_opt) = pending_approval {
        if m.pending_approval != ap_opt {
          m.pending_approval = ap_opt;
          changed = true;
        }
      }
      if status == GroupReplyStatus::Done {
        if let Some(task) = m.task.as_mut() {
          task.submission_unconfirmed = false;
          task.dot_receipt = None;
          task.submitted_prompt = None;
          task.has_dispatch = has_dispatch;
        }
      }
      if !changed && !persist {
        return true;
      }
      if text_only && Self::emit_stream_text(app, &format!("group:{group_id}"), msg_id, &m.content) {
        return true;
      }
      let has_content = !m.content.trim().is_empty() || !m.media.is_empty();
      let notify_info = if prev_status != GroupReplyStatus::WaitingApproval
        && status == GroupReplyStatus::WaitingApproval
        && m.role == "assistant"
      {
        let body = m
          .pending_approval
          .as_ref()
          .map(|a| a.summary.chars().take(120).collect::<String>())
          .filter(|s| !s.trim().is_empty())
          .unwrap_or_else(|| {
            self.notification_text(
              "需要授权或输入确认信息以继续",
              "Approval or additional information is required.",
            ).to_string()
          });
        let status = self.notification_text("（待确认）", " (approval required)");
        Some((format!("{group_name} · {}{status}", m.sender_name), body))
      } else if prev_status != GroupReplyStatus::Done
        && status == GroupReplyStatus::Done
        && m.role == "assistant"
        && has_content
      {
        let preview = Self::format_notification_preview(
          &m.content, !m.media.is_empty(), self.ui_english.load(Ordering::Relaxed),
        );
        Some((format!("{group_name} · {}", m.sender_name), preview))
      } else {
        None
      };
      let proposal = if persist { decisions::from_reply(m, Some(group_id), "群成员") } else { None };
      let group_sync_msg = if persist && status == GroupReplyStatus::Done {
        Some(Self::sanitize_sync_message_for_event(m))
      } else {
        None
      };
      if persist {
        // Cycle proposals are committed with the validated review, never from raw replies.
        let proposal = proposal.filter(|_| !decision_cycle::owns_reply(&locked, group_id, msg_id));
        let captured = decisions::capture(&mut locked, proposal);
        if let Err(error) = locked.persist_message(msg_id) {
          if captured { locked.store.decisions.pop(); }
          let message = &mut locked.store.group_chats[group_index].messages[message_index];
          message.status = GroupReplyStatus::Error;
          message.error = Some(error.clone());
          if let Some(task) = message.task.as_mut() {
            task.submission_unconfirmed |= status == GroupReplyStatus::Done;
          }
          locked.notice = Some(error);
          let snapshot = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snapshot);
          return false;
        }
        if let Some(sync_msg) = group_sync_msg {
          self.mark_store_dirty();
          Self::spawn_self_hosted_event_push_with_media(
            app,
            &locked.store.settings.webdav,
            &self.self_hosted_rt,
            Some(locked.app_data_dir.clone()),
            "group_message_upsert",
            format!("{}:{}", group_id, sync_msg.id),
            crate::self_hosted_sync::SyncEventPayload::GroupMessageUpsert {
              group_id: group_id.to_string(),
              message: sync_msg,
            },
          );
        }
      }
      (Some(Self::snapshot_from_locked(&locked)), notify_info)
    };

    if let Some(snap) = snap_opt {
      self.emit_snapshot(app, &snap);
      if let Some((title, body)) = notify_info {
        self
          .notify_ai_reply(
            app,
            "group",
            title,
            body,
            None,
            None,
            Some(group_id.to_string()),
          )
          .await;
      }
      true
    } else {
      false
    }
  }

  pub(super) async fn update_group_message_state(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    persist: bool,
  ) -> bool {
    let clear_ap = if matches!(status, GroupReplyStatus::Done | GroupReplyStatus::Error) {
      Some(None)
    } else {
      None
    };
    self
      .update_group_message_approval_state(
        app,
        group_id,
        msg_id,
        status,
        content_opt,
        error_opt,
        clear_ap,
        persist,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_group_message_state_for_receipt(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    persist: bool,
    receipt_binding: &crate::storage::ChatReceiptBinding,
  ) -> bool {
    let clear_ap = if matches!(status, GroupReplyStatus::Done | GroupReplyStatus::Error) {
      Some(None)
    } else {
      None
    };
    self
      .update_group_message_approval_state_for_receipt(
        app,
        group_id,
        msg_id,
        status,
        content_opt,
        error_opt,
        clear_ap,
        persist,
        receipt_binding,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_group_message_state_maybe_receipt(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    persist: bool,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) -> bool {
    if let Some(binding) = receipt_binding {
      self
        .update_group_message_state_for_receipt(
          app,
          group_id,
          msg_id,
          status,
          content_opt,
          error_opt,
          persist,
          binding,
        )
        .await
    } else {
      self
        .update_group_message_state(
          app,
          group_id,
          msg_id,
          status,
          content_opt,
          error_opt,
          persist,
        )
        .await
    }
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_group_message_approval_state_maybe_receipt(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content_opt: Option<String>,
    error_opt: Option<Option<String>>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) -> bool {
    if let Some(binding) = receipt_binding {
      self
        .update_group_message_approval_state_for_receipt(
          app,
          group_id,
          msg_id,
          status,
          content_opt,
          error_opt,
          pending_approval,
          persist,
          binding,
        )
        .await
    } else {
      self
        .update_group_message_approval_state(
          app,
          group_id,
          msg_id,
          status,
          content_opt,
          error_opt,
          pending_approval,
          persist,
        )
        .await
    }
  }

  #[cfg(desktop)]
  pub(super) async fn ensure_group_member_webview_ready(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
  ) -> Result<(tauri::Webview, u64), String> {
    let (account, pending_view) = {
      let locked = self.inner.lock().await;
      let account = Self::find_group_member_account_locked(&locked, key)
        .ok_or_else(|| "账号不存在或已被移除".to_string())?;
      if account.auth_state == AuthState::LoggedOut {
        return Err("该账号当前处于未登录状态，请先前往登录".to_string());
      }
      let pending_view = locked.warm_pool.get(key).map(|entry| {
        (entry.view_instance_id, entry.readiness.subscribe())
      });
      (account.clone(), pending_view)
    };

    let (view_id, mut readiness) = match pending_view {
      Some(view) => view,
      None => self.prewarm_desktop_account_with_limit(app, account, true).await?
        .ok_or_else(|| "未能启动该成员页面，请前往该账号页确认状态".to_string())?,
    };
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(50);
    loop {
      if readiness.borrow_and_update().clone()? {
        break;
      }
      tokio::time::timeout_at(deadline, readiness.changed()).await
        .map_err(|_| "成员页面加载超时，请切换至该账号页确认状态".to_string())?
        .map_err(|_| "该账号页面已关闭".to_string())?;
    }

    let mut locked = self.inner.lock().await;
    if Self::find_group_member_account_locked(&locked, key)
      .is_some_and(|account| account.auth_state == AuthState::LoggedOut)
    {
      return Err("该账号未登录或会话已失效，请前往原生页面重新登录".to_string());
    }
    let entry = locked.warm_pool.get_mut(key)
      .filter(|entry| entry.view_instance_id == view_id)
      .ok_or_else(|| "该账号页面已关闭".to_string())?;
    let webview = app.get_webview(&entry.webview_label)
      .ok_or_else(|| "该账号页面已关闭".to_string())?;
    entry.last_used_ms = now_ms();
    Ok((webview, view_id))
  }

  #[cfg(desktop)]
  pub(super) fn normalize_url_for_thread(url: &Url) -> String {
    let scheme = url.scheme().to_ascii_lowercase();
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path().trim_end_matches('/');
    match url.query() {
      Some(q) if !q.is_empty() => format!("{scheme}://{host}{path}?{q}"),
      _ => format!("{scheme}://{host}{path}"),
    }
  }

  #[cfg(desktop)]
  pub(super) async fn wait_webview_settled(wv: &tauri::Webview, max_ticks: usize) {
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    for _ in 0..max_ticks {
      #[cfg(target_os = "macos")]
      let loading = platform::is_macos_webview_loading(wv).await;
      #[cfg(not(target_os = "macos"))]
      let loading = false;
      if !loading {
        if let Some(val) = Self::eval_json_callback(wv, "document.readyState === 'complete'").await {
          if val.as_bool() == Some(true) {
            return;
          }
        }
      }
      tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
  }

  #[cfg(desktop)]
  pub(super) async fn prepare_group_member_thread(
    &self,
    group_id: &str,
    member_key: &AccountKey,
    wv: &tauri::Webview,
  ) {
    let Ok(cur_url) = wv.url() else {
      return;
    };
    let (app_data_dir, spec_opt, bound_url) = {
      let locked = self.inner.lock().await;
      let spec = resolve_provider(&member_key.provider_id);
      let group_opt = locked.store.group_chats.iter().find(|g| g.id == group_id);
      let bound = group_opt
        .and_then(|g| g.thread_bindings.iter().find(|tb| &tb.member == member_key))
        .map(|tb| tb.thread_url.clone())
        .or_else(|| {
          if !member_key.provider_id.is_cue() {
            return None;
          }
          let aid = group_opt
            .and_then(|g| g.member_roles.iter().find(|mr| &mr.member == member_key))
            .and_then(|mr| mr.cue_agent_uid.as_deref())?;
          locked
            .store
            .accounts
            .iter()
            .find(|a| a.provider_id == member_key.provider_id && a.uuid == member_key.uuid)
            .and_then(|a| a.cue_agents.iter().find(|p| p.agent_uid == aid))
            .map(|p| format!("https://cue.im/chat/{}", p.session_uid))
        });
      (locked.app_data_dir.clone(), spec, bound)
    };
    let Some(spec) = spec_opt else {
      return;
    };
    let cur_host = cur_url.host_str().unwrap_or("");
    let adapter = site_adapters::resolve_adapter_for_host(&app_data_dir, cur_host);
    if adapter.thread_url_patterns.is_empty() {
      return;
    }

    if let Some(bound_str) = bound_url {
      if let Ok(target_url) = Url::parse(&bound_str) {
        if matches!(
          classify_top_level_url(&spec, &target_url, false),
          NavigationDecision::AllowHttps
        ) && Self::normalize_url_for_thread(&target_url)
          != Self::normalize_url_for_thread(&cur_url)
        {
          if wv.navigate(target_url).is_ok() {
            Self::wait_webview_settled(wv, 24).await;
          }
        }
      }
      return;
    }

    let cur_str = cur_url.as_str();
    let on_existing_thread = adapter
      .thread_url_patterns
      .iter()
      .any(|p| !p.is_empty() && cur_str.contains(p));
    if !on_existing_thread {
      return;
    }

    if !adapter.new_chat_selectors.is_empty() {
      let click_js = build_new_chat_click_js(&adapter);
      if Self::eval_json_callback(wv, &click_js)
        .await
        .and_then(|v| v.get("clicked").and_then(|b| b.as_bool()))
        .unwrap_or(false)
      {
        Self::wait_webview_settled(wv, 14).await;
        return;
      }
    }

    if let Some(new_url) = adapter
      .new_chat_url
      .as_deref()
      .and_then(|s| Url::parse(s).ok())
    {
      if matches!(
        classify_top_level_url(&spec, &new_url, false),
        NavigationDecision::AllowHttps
      ) && Self::normalize_url_for_thread(&new_url)
        != Self::normalize_url_for_thread(&cur_url)
      {
        if wv.navigate(new_url).is_ok() {
          Self::wait_webview_settled(wv, 20).await;
        }
      }
    }
  }

  pub(super) async fn save_group_thread_url_binding(
    &self,
    app: &AppHandle,
    group_id: &str,
    member_key: &AccountKey,
    thread_url: String,
  ) {
    let Ok(parsed_url) = Url::parse(&thread_url) else {
      return;
    };
    let snap_opt = {
      let mut locked = self.inner.lock().await;
      let valid_url = resolve_provider(&member_key.provider_id).is_some_and(|spec| {
        matches!(
          classify_top_level_url(&spec, &parsed_url, false),
          NavigationDecision::AllowHttps
        )
      });
      if !valid_url {
        return;
      }
      let Some(g) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
      else {
        return;
      };
      if let Some(existing) = g
        .thread_bindings
        .iter_mut()
        .find(|tb| &tb.member == member_key)
      {
        if existing.thread_url == thread_url {
          return;
        }
        existing.thread_url = thread_url;
        existing.updated_at_ms = now_ms();
      } else {
        g.thread_bindings.push(GroupThreadBinding {
          member: member_key.clone(),
          thread_url,
          updated_at_ms: now_ms(),
        });
      }
      locked.persist_or_notify(MessageWrites::Unchanged);
      Some(Self::snapshot_from_locked(&locked))
    };

    if let Some(snap) = snap_opt {
      self.emit_snapshot(app, &snap);
    }
  }

  #[cfg(desktop)]
  pub(super) async fn persist_group_thread_binding(
    &self,
    app: &AppHandle,
    group_id: &str,
    member_key: &AccountKey,
    _pre_send_norm: Option<&str>,
    wv: &tauri::Webview,
    adapter: &SiteAdapterConfig,
  ) {
    if adapter.thread_url_patterns.is_empty() {
      return;
    }
    let Ok(cur_url) = wv.url() else {
      return;
    };
    let cur_str = cur_url.as_str().to_string();
    let matches_pat = adapter
      .thread_url_patterns
      .iter()
      .any(|p| !p.is_empty() && cur_str.contains(p));
    if !matches_pat {
      return;
    }

    self
      .save_group_thread_url_binding(app, group_id, member_key, cur_str)
      .await;
  }

  pub(super) async fn resolve_member_transport_locked(
    locked: &InnerState,
    key: &AccountKey,
  ) -> Result<ResolvedMemberTransport, String> {
    if key.provider_id.is_external() {
      let ext = locked
        .store
        .external_agents
        .iter()
        .find(|e| e.account_key() == *key)
        .cloned()
        .ok_or_else(|| "API/CLI 成员不存在或已被移除".to_string())?;
      return Ok(match ext.kind {
        ExternalAgentKind::OpenaiApi => ResolvedMemberTransport::OpenAiApi { agent: ext },
        ExternalAgentKind::LocalCli => ResolvedMemberTransport::LocalCli { agent: ext },
      });
    }
    Ok(ResolvedMemberTransport::WebView { key: key.clone() })
  }

  pub(super) fn format_safe_speaker_label(raw_speaker: &str, member: Option<&AccountKey>) -> String {
    let trimmed = raw_speaker.trim();
    if let Some((local, _)) = trimmed.split_once('@') {
      let clean_local = local.trim();
      if !clean_local.is_empty() {
        return clean_local.to_string();
      }
    } else if !trimmed.is_empty() {
      return trimmed.to_string();
    }
    member
      .and_then(|mk| resolve_provider(&mk.provider_id).map(|s| s.info.short_name))
      .unwrap_or_else(|| "成员".to_string())
  }

  #[cfg(test)]
  pub(super) fn sanitize_history_assistant_text(raw: &str) -> Option<String> {
    Self::sanitize_history_assistant_text_with_limit(raw, 240)
  }

  pub(super) fn sanitize_history_assistant_text_with_limit(raw: &str, max_chars: usize) -> Option<String> {
    let mut s = raw.trim();
    if s.is_empty() {
      return None;
    }
    for prefix in [
      "我不和其他账号的助手一起协作分工，但",
      "我不和其他账号的助手一起协作分工,",
      "我不和其他账号的助手一起协作分工。",
      "群聊里替某个账号发言我做不了，不过",
      "群聊里替某个账号发言我做不了，",
      "群聊里替某个账号发言我做不了。",
    ] {
      if let Some(rest) = s.strip_prefix(prefix) {
        s = rest.trim();
      }
    }
    if s.is_empty() {
      return None;
    }
    if s.contains("不能当别的应用里的群聊指挥官") || s.contains("群聊指挥官或背后的模型") {
      return None;
    }
    if s.contains("2项预定任务") && s.contains("查看所有预定任务") {
      return None;
    }
    let lines: Vec<&str> = s.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.is_empty() {
      return None;
    }
    if lines.len() <= 3 && s.chars().count() <= 80 {
      let all_transient = lines.iter().all(|l| {
        matches!(
          *l,
          "Muse"
            | "Hark"
            | "空闲中"
            | "已连接"
            | "连接中"
            | "正在连接"
            | "仍在发送中"
            | "发送中"
            | "努力工作中"
            | "工作中"
            | "努力思考中"
            | "正在思考"
            | "思考中"
            | "正在搜索"
            | "正在搜索网页"
            | "正在联网搜索"
            | "搜索中"
            | "检索中"
            | "正在检索"
            | "加载中"
            | "待命中"
            | "Researching channels"
        ) || l.starts_with("Searching for ")
          || l.starts_with("Researching ")
      });
      if all_transient {
        return None;
      }
    }
    Some(s.chars().take(max_chars).collect())
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) fn sanitize_shared_context_for_prompt(raw: &str) -> String {
    let mut out_lines: Vec<String> = Vec::new();
    let mut idx = 0usize;
    for line in raw.trim().lines() {
      let t = line.trim();
      if let Some(inner) = t
        .strip_prefix("[本轮结论汇总")
        .and_then(|s| s.strip_suffix(']'))
      {
        idx = 0;
        let topic = inner.trim_start_matches([' ', '·']).trim();
        out_lines.push(if topic.is_empty() {
          "已有结论".to_string()
        } else {
          format!("已有结论（议题：{topic}）")
        });
        continue;
      }
      if let Some(rest) = t.strip_prefix("- ") {
        if let Some(pos) = rest.find(": ") {
          if rest[..pos].contains('@') {
            idx += 1;
            out_lines.push(format!("- 观点{idx}: {}", &rest[pos + 2..]));
            continue;
          }
        }
      }
      out_lines.push(line.to_string());
    }
    out_lines.join("\n").chars().take(3000).collect()
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn clean_extracted_reply_text(raw: &str) -> String {
    const SPEAKERS: [&str; 6] = ["Gemini", "ChatGPT", "Claude", "DeepSeek", "Grok", "Kimi"];
    const VERBS: [&str; 3] = ["说", "said", "says"];

    let mut s = raw.trim();
    loop {
      let mut stripped = None;
      'outer: for sp in SPEAKERS {
        if let Some(after_sp) = Self::starts_with_ignore_case(s, sp).map(|len| &s[len..]) {
          let after_sp_ws = after_sp.trim_start_matches([' ', '\t']);
          for verb in VERBS {
            if let Some(v_len) = Self::starts_with_ignore_case(after_sp_ws, verb) {
              let tail = &after_sp_ws[v_len..];
              let tail_ws = tail.trim_start_matches([' ', '\t']);
              if tail_ws.is_empty() {
                return String::new();
              }
              if let Some(after_colon) = tail_ws
                .strip_prefix(':')
                .or_else(|| tail_ws.strip_prefix('：'))
              {
                stripped = Some(after_colon.trim_start());
                break 'outer;
              }
              if tail_ws.starts_with('\n') || tail_ws.starts_with('\r') {
                stripped = Some(tail_ws.trim_start());
                break 'outer;
              }
            }
          }
        }
      }
      match stripped {
        Some(next) => s = next,
        None => break,
      }
    }
    s.trim().to_string()
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub(super) fn adapt_question_for_hark(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for (pat, rep) in [
      ("群里的各位", "你"),
      ("群里各位", "你"),
      ("群里大家", "你"),
      ("各位好", "你好"),
      ("大家好", "你好"),
      ("请各位", "请你"),
      ("请大家", "请你"),
      ("各位成员", "你"),
      ("各位助手", "你"),
      ("你们分别", "请你"),
      ("你们各自", "请你"),
      ("你们几个", "你"),
      ("你们", "你"),
    ] {
      s = s.replace(pat, rep);
    }

    for action in [
      "觉得", "怎么", "看看", "看下", "看", "帮忙", "帮我", "帮", "来", "说说", "说下", "说",
      "回答", "回复", "回", "能否", "能", "可以", "一起", "各自", "都", "有", "给",
    ] {
      s = s.replace(&format!("各位{action}"), &format!("你{action}"));
      s = s.replace(&format!("大家{action}"), &format!("你{action}"));
    }

    for prefix in [
      "各位，",
      "各位,",
      "各位：",
      "各位:",
      "各位、",
      "各位 ",
      "大家，",
      "大家,",
      "大家：",
      "大家:",
      "大家、",
      "大家 ",
    ] {
      if let Some(rest) = s.strip_prefix(prefix) {
        let rest_trim = rest.trim();
        if !rest_trim.is_empty() {
          s = rest_trim.to_string();
          break;
        }
      }
    }

    let cleaned = s.trim().to_string();
    if cleaned.is_empty() {
      raw.trim().to_string()
    } else {
      cleaned
    }
  }

  pub(super) fn sanitize_shared_context_for_hark(raw: &str) -> String {
    let base = Self::sanitize_shared_context_for_prompt(raw);
    let mut out_lines: Vec<String> = Vec::new();
    for line in base.lines() {
      let t = line.trim();
      if t == "已有结论" {
        out_lines.push("背景要点：".to_string());
        continue;
      }
      if let Some(inner) = t
        .strip_prefix("已有结论（议题：")
        .and_then(|s| s.strip_suffix('）'))
      {
        out_lines.push(format!("背景要点（{inner}）："));
        continue;
      }
      if let Some(rest) = t.strip_prefix("- 观点") {
        if let Some(pos) = rest.find(": ") {
          if rest[..pos].chars().all(|c| c.is_ascii_digit()) {
            out_lines.push(format!("- {}", &rest[pos + 2..]));
            continue;
          }
        }
      }
      out_lines.push(line.to_string());
    }
    out_lines.join("\n").chars().take(3000).collect()
  }

  pub(super) async fn record_group_context_delivery(
    &self,
    group_id: &str,
    member_key: &AccountKey,
    msg_id: &str,
    view_instance_id: u64,
    fingerprint: u64,
    context_ids: Vec<String>,
  ) {
    let mut locked = self.inner.lock().await;
    let Some(group) = locked.store.group_chats.iter().find(|g| g.id == group_id) else {
      return;
    };
    if !group.messages.iter().any(|message| message.id == msg_id) {
      return;
    }
    let retained_ids: HashSet<String> = group.messages.iter().map(|message| message.id.clone()).collect();
    let key = (group_id.to_string(), member_key.clone());
    let previous_sync = locked.group_context_synced.insert(key.clone(), (view_instance_id, fingerprint));
    let delivered = locked.group_member_context_ids.entry(key).or_default();
    if previous_sync.is_none_or(|(previous_view_id, _)| previous_view_id != view_instance_id) {
      delivered.clear();
    }
    delivered.extend(context_ids);
    delivered.retain(|id| retained_ids.contains(id));
  }

  pub(super) async fn build_turn_prompt_for_member(
    &self,
    group_id: &str,
    member_key: &AccountKey,
    view_instance_id: u64,
    msg_id: &str,
    user_msg_id: &str,
    raw_user_content: &str,
    stage_instruction: Option<&str>,
    hop_depth: u8,
  ) -> Option<(String, String, String, u64, Vec<String>)> {
    let locked = self.inner.lock().await;
    let group = locked.store.group_chats.iter().find(|g| g.id == group_id)?;

    let fingerprint = Self::compute_group_knowledge_fingerprint(group, member_key);
    if group.shared_context.lines().any(|s|s=="[prism-decision-lab:v1]") {
      if let Some(sample) = decision_cycle::lab_prompt(&locked, group_id, msg_id, member_key) {
        return Some((String::new(), sample.clone(), sample, fingerprint, Vec::new()));
      }
    }
    if let Some(prompt) = decision_cycle::dispatch_prompt(&locked, group_id, msg_id, member_key, user_msg_id, raw_user_content) {
      let prompt = prompt?;
      return Some((String::new(), prompt.clone(), prompt, fingerprint, Vec::new()));
    }

    let synced_key = (group_id.to_string(), member_key.clone());
    let context_sync = locked.group_context_synced.get(&synced_key)
      .filter(|(synced_view_id, _)| *synced_view_id == view_instance_id);
    let needs_full_sync = member_key.provider_id.is_external()
      || context_sync.is_none_or(|(_, synced_fingerprint)| *synced_fingerprint != fingerprint);

    let member_pairs: Vec<(AccountKey, String)> = group
      .members
      .iter()
      .filter_map(|m| Self::resolve_member_alias_locked(&locked, m).map(|a| (m.clone(), a)))
      .collect();

    let is_hark = member_key.provider_id.is_hark();
    let stripped_question = Self::strip_routing_mentions(raw_user_content, &member_pairs);
    let desktop_eligible = !member_key.provider_id.is_external()
      && member_key.provider_id.allows_desktop_control();
    let (desktop_route_intent, desktop_target_available) = if !member_key.provider_id.is_external() {
      let remote_hosts = Self::collect_online_remote_control_hosts(&locked);
      let local_available = cfg!(desktop) && locked.store.settings.computer_use.enabled;
      (
        classify_group_desktop_route_intent(&stripped_question, &remote_hosts),
        local_available || !remote_hosts.is_empty(),
      )
    } else {
      (GroupDesktopRouteIntent::Discussion, false)
    };
    let clean_question = {
      #[cfg_attr(not(desktop), allow(unused_mut))]
      let mut q = if is_hark {
        Self::adapt_question_for_hark(&stripped_question)
      } else {
        stripped_question
      };
      #[cfg(desktop)]
      if let Some(note) = group
        .messages
        .iter()
        .find(|m| m.id == user_msg_id)
        .filter(|_| member_key.provider_id.allows_desktop_control())
        .and_then(|m| {
          Self::format_cached_attachment_paths(
            &locked.app_data_dir,
            &m.media,
            locked.store.settings.computer_use.enabled,
          )
        })
      {
        q = if q.trim().is_empty() {
          note
        } else {
          format!("{q}\n\n{note}")
        };
      }
      q
    };

    let member_role_rec = group.member_roles.iter().find(|r| &r.member == member_key);
    let my_role = member_role_rec
      .map(|r| r.role.trim())
      .filter(|r| !r.is_empty());
    let cue_agent_role_prompt = if member_key.provider_id.is_cue() {
      cue_role_uid_from_key(member_key)
        .or_else(|| member_role_rec.and_then(|r| r.cue_agent_uid.as_deref()))
        .and_then(|aid| {
          Self::find_group_member_account_locked(&locked, member_key)
            .and_then(|a| a.cue_agents.iter().find(|p| p.agent_uid == aid))
        })
        .and_then(|p| p.role_prompt.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
    } else {
      None
    };

    // H08-R2：项目岗位人设——所有者显式授权的受信配置，仅按执行成员精确匹配；
    // 原生 cue 角色设定在场时存而不注（尊重原生，不叠加双重角色指令）；
    // 笔记/标记/用户文本/导入数据永不进入此通道。
    let my_persona_config = group
      .persona_configs
      .iter()
      .find(|c| &c.member == member_key)
      .filter(|c| !c.body.trim().is_empty())
      .filter(|_| cue_agent_role_prompt.is_none());

    let enabled_skills: Vec<&GroupSharedSkill> =
      group.shared_skills.iter().filter(|s| s.enabled).collect();
    let prism_group = group.shared_context.lines().any(|l| l.trim() == "[prism-auto-team-protocol v1]");
    let background = if prism_group {
      prism_dispatch::background(&group.shared_context)
    } else { group.shared_context.clone() };
    let has_shared_ctx = !background.trim().is_empty();
    let stage_clean = stage_instruction.map(str::trim).filter(|s| !s.is_empty());

    let format_skill_lines = |max_chars: usize| -> Vec<String> {
      let mut skill_lines = Vec::new();
      let mut total_chars = 0usize;
      for sk in &enabled_skills {
        let line = format!("- 《{}》：{}", sk.name.trim(), sk.content.trim());
        let count = line.chars().count();
        if total_chars + count > max_chars {
          if skill_lines.is_empty() { skill_lines.push(line.chars().take(max_chars).collect()); }
          break;
        }
        total_chars += count;
        skill_lines.push(line);
      }
      skill_lines
    };

    let is_webview_parallel = !member_key.provider_id.is_external()
      && group.workflow_mode == GroupWorkflowMode::Parallel
      && stage_clean.is_none();
    let note_section = if locked.store.settings.ai_note_access_enabled
      && super::team_accounts::locked_actor(&locked).can_administer()
      && crate::context_guard::note_request(raw_user_content, true) {
      Some(note_agent::build_note_index_prompt(&locked.store.notes))
    } else {
      None
    };
    let desktop_section = if member_key.provider_id.is_external() {
      None
    } else {
      match desktop_route_intent {
        GroupDesktopRouteIntent::SpecifiedDevice => {
          if desktop_eligible {
            Self::build_context_desktop_prompt(&locked, msg_id)
              .or_else(|| Some(GROUP_DESKTOP_UNAVAILABLE_SECTION.to_string()))
          } else {
            Some(GROUP_DESKTOP_UNAVAILABLE_SECTION.to_string())
          }
        }
        GroupDesktopRouteIntent::NeedsClarification if desktop_target_available => {
          Some(GROUP_DESKTOP_CLARIFICATION_SECTION.to_string())
        }
        GroupDesktopRouteIntent::Discussion
        | GroupDesktopRouteIntent::OwnVm
        | GroupDesktopRouteIntent::NeedsClarification => None,
      }
    };

    let mut cutoff = group
      .messages
      .iter()
      .position(|m| m.id == msg_id)
      .unwrap_or(group.messages.len());
    if group.workflow_mode == GroupWorkflowMode::Review && stage_clean.is_some() {
      if let Some(user_pos) = group.messages.iter().position(|m| m.id == user_msg_id) {
        cutoff = cutoff.min(user_pos);
      }
    }

    let user_msg_opt = group.messages.iter().find(|m| m.id == user_msg_id && m.role == "user");
    // The transcript contains parallel work, prior tasks and removed members.
    // Context must belong to this turn, except for explicit quotes or follow-ups.
    let root_pos = group.messages.iter().position(|m| m.id == user_msg_id && m.role == "user");
    let continuing = stage_clean.is_none() && Self::is_group_continuation_question(&clean_question);
    let has_explicit_quote = user_msg_opt
      .and_then(|um| um.reply_to_id.as_deref())
      .is_some_and(|rid| !rid.trim().is_empty());
    let quoted_task_roots = user_msg_opt
      .and_then(|um| um.reply_to_id.as_deref())
      .and_then(|rid| group.messages.iter().find(|m| m.id == rid))
      .map(|quoted| Self::resolve_task_chain_roots(group, quoted))
      .unwrap_or_default();
    let quoted_task_root = quoted_task_roots.last().cloned();
    let continuation_root = if continuing {
      quoted_task_root.clone().or_else(|| {
        if has_explicit_quote {
          None
        } else {
          Self::select_continuation_root(group, user_msg_id, member_key)
        }
      })
    } else {
      None
    };
    // Old local rows may not have a task link. Infer their root once, without a
    // second scan for each historical message.
    let mut root = None;
    let mut eligible = HashSet::new();
    let mut scoped_roots: HashSet<String> = HashSet::new();
    scoped_roots.insert(user_msg_id.to_string());
    if continuing {
      for root_id in &quoted_task_roots {
        scoped_roots.insert(root_id.clone());
      }
    }
    if let Some(root_id) = continuation_root.as_ref() {
      scoped_roots.insert(root_id.clone());
    }
    for message in &group.messages[..cutoff] {
      if message.role=="user" { root=Some(message.id.as_str()); }
      let origin=message.task.as_ref().map(|t|t.user_msg_id.as_str()).or(root);
      if root_pos.is_some() && origin.is_some_and(|id| scoped_roots.contains(id))
        && (message.role=="user" || message.sender.as_ref().is_some_and(|key|group.members.contains(key)))
      {
        eligible.insert(message.id.as_str());
      }
    }
    let in_scope = |m: &GroupChatMessage| eligible.contains(m.id.as_str());
    let quoted_msg_opt = user_msg_opt
      .and_then(|um| um.reply_to_id.as_deref())
      .and_then(|rid| group.messages[..cutoff].iter().find(|m| m.id == rid));
    let quoted_block = quoted_msg_opt.and_then(|qm| {
      let text = if qm.role == "user" {
        let stripped = Self::strip_routing_mentions(&qm.content, &member_pairs);
        let trimmed = stripped.trim();
        if trimmed.is_empty() {
          None
        } else {
          Some(trimmed.chars().take(2000).collect::<String>())
        }
      } else {
        Self::sanitize_history_assistant_text_with_limit(&qm.content, 2000)
      }?;
      let speaker = if qm.role == "user" {
        "用户".to_string()
      } else {
        let raw_speaker = qm
          .sender
          .as_ref()
          .and_then(|sk| Self::resolve_member_alias_locked(&locked, sk))
          .unwrap_or_else(|| qm.sender_name.clone());
        Self::format_safe_speaker_label(&raw_speaker, qm.sender.as_ref())
      };
      Some(format!("引用内容（{speaker}）：\n{text}"))
    });

    let mut mentioned_blocks: Vec<String> = Vec::new();
    let mut mentioned_msg_ids: HashSet<String> = HashSet::new();
    if quoted_block.is_none() && group.cross_member_context && stage_clean.is_none() {
      let q_lower = clean_question.to_lowercase();
      let mut candidates: Vec<(&AccountKey, String)> = member_pairs
        .iter()
        .filter(|(mk, alias)| {
          base_account_key(mk) != base_account_key(member_key) && alias.trim().chars().count() >= 2
        })
        .map(|(mk, alias)| (mk, Self::format_safe_speaker_label(alias, Some(mk))))
        .collect();
      candidates.sort_by(|a, b| b.1.chars().count().cmp(&a.1.chars().count()));
      let mut seen_speakers: HashSet<AccountKey> = HashSet::new();
      for (mk, safe_alias) in candidates {
        if mentioned_blocks.len() >= 2 {
          break;
        }
        let base_mk = base_account_key(mk);
        if seen_speakers.contains(&base_mk) {
          continue;
        }
        let raw_alias_lower = member_pairs
          .iter()
          .find(|(k, _)| k == mk)
          .map(|(_, a)| a.trim().to_lowercase())
          .unwrap_or_default();
        let hit = q_lower.contains(&safe_alias.to_lowercase())
          || (!raw_alias_lower.is_empty() && raw_alias_lower.chars().count() >= 2 && q_lower.contains(&raw_alias_lower));
        if !hit {
          continue;
        }
        if let Some(latest) = group.messages[..cutoff]
          .iter()
          .rev()
          .find(|m| {
            in_scope(m) && m.role == "assistant"
              && m.id != msg_id
              && m.status == GroupReplyStatus::Done
              && m.sender.as_ref().is_some_and(|s| s == mk)
              && !m.content.trim().is_empty()
          })
        {
          if let Some(full_text) = Self::sanitize_history_assistant_text_with_limit(&latest.content, 2000) {
            seen_speakers.insert(base_mk);
            mentioned_msg_ids.insert(latest.id.clone());
            mentioned_blocks.push(if is_hark {
              format!("{safe_alias} 刚才的回复：\n{full_text}")
            } else {
              format!("[提及成员「{safe_alias}」的最近回复]\n{full_text}")
            });
          }
        }
      }
    }

    let delivered = context_sync.and_then(|_| locked.group_member_context_ids.get(&synced_key));
    let was_delivered = |message: &GroupChatMessage| {
      !member_key.provider_id.is_external() && delivered.is_some_and(|ids| ids.contains(&message.id))
    };
    let mut context_ids = mentioned_msg_ids.iter().cloned().collect::<Vec<_>>();
    if quoted_block.is_some() {
      context_ids.extend(quoted_msg_opt.map(|message| message.id.clone()));
    }

    let continuation_root_context = if continuing {
      continuation_root
        .as_deref()
        .filter(|root_id| *root_id != user_msg_id)
        .filter(|root_id| {
          group
            .messages
            .iter()
            .find(|m| &m.id == *root_id)
            .is_none_or(|m| !was_delivered(m))
        })
        .and_then(|root_id| {
          group
            .messages
            .iter()
            .find(|m| m.id == root_id && m.role == "user")
        })
        .filter(|root_msg| {
          quoted_msg_opt.is_none_or(|qm| qm.id.as_str() != root_msg.id.as_str())
        })
        .and_then(|root_msg| {
          let stripped = Self::strip_routing_mentions(&root_msg.content, &member_pairs);
          let snip: String = stripped.trim().chars().take(800).collect();
          if snip.is_empty() {
            None
          } else {
            Some((root_msg.id.clone(), format!("原任务提问：\n{snip}")))
          }
        })
    } else {
      None
    };

    let my_work_note = group
      .member_roles
      .iter()
      .find(|mr| mr.member == *member_key)
      .map(|mr| mr.work_note.trim())
      .filter(|s| !s.is_empty());

    // Only the recipient's bound role can supply a method. Never inherit
    // positions from the human dispatcher or a previous holder of the seat.
    let tag = my_role.and_then(crate::prism_team::parse_prism_role);
    let assigned = if prism_group {
      my_role.and_then(|label| prism_dispatch::assigned(&locked.store.prism_members, member_key, label))
    } else { None };
    let prism_role_ids: Vec<String> = assigned.map(|m| m.id.clone()).or_else(|| {
      tag.clone().filter(|id| locked.store.prism_members.iter()
        .any(|m| m.id == *id && m.account.as_ref() == Some(member_key)))
    }).into_iter().collect();
    // PRISM role-method injection: per-turn selection by the user's
    // message when the member role carries [prism-role:X] and the
    // setting is on. Appended in both sys_sections assemblies below,
    // regardless of full-sync state, so selection follows each query.
    // A roster member with methodEnabled=false opts out of injection.
    let method_section: Option<String> =
      if locked.store.settings.role_method_injection_enabled {
        let sections: Vec<String> = prism_role_ids
          .iter()
          .filter(|role_id| {
            !locked
              .store
              .prism_members
              .iter()
              .any(|m| &m.id == *role_id && !m.method_enabled)
          })
          .filter_map(|role_id| {
            crate::prism_team::method_section(
              &clean_question,
              role_id,
              &locked.store.role_methods,
              5,
            )
          })
          .collect();
        if sections.is_empty() {
          None
        } else {
          Some(sections.join("\n"))
        }
      } else {
        None
      };
    // Auto-team protocol for the director (lead / director position):
    // taught regardless of the method-injection setting; the frontend
    // parses [auto-team:…] / [recruit:…] / [dismiss-team] markers out
    // of the reply and executes them.
    let is_plan = group.messages.iter().find(|m| m.id == msg_id)
      .and_then(|m| m.task.as_ref()).is_some_and(|t| t.kind == GroupTaskKind::CommanderPlan);
    let can_recruit = if prism_group {
      prism_dispatch::active(&group.shared_context) && tag.as_deref() == Some("lead")
        && (is_plan || (stage_clean.is_none() && ["招募", "开团", "拉人"].iter().any(|w| clean_question.contains(w))))
    } else { prism_role_ids.iter().any(|id| id == "lead" || id == "director") };
    let auto_team_section: Option<String> = if can_recruit {
      Some(crate::prism_team::AUTO_TEAM_PROTOCOL.to_string())
    } else {
      None
    };

    let mut language_sections = Vec::new();
    let mut references = Vec::new();
    if prism_group {
      let project = group.name.lines().next().unwrap_or_default().chars().take(64).collect::<String>();
      let task = user_msg_id.chars().take(8).collect::<String>();
      let stage = if is_plan { "统筹" } else if stage_clean.is_some() { "按阶段要求交付" } else { "直接答复，不转派" };
      language_sections.push(format!("[项目 {project} · 任务 {task} · {stage}] {}", prism_dispatch::handbook("common").unwrap_or_default()));
      if let Some(person) = assigned {
        language_sections.push(format!("本轮身份：{}（{}）。", person.name, person.title));
        if let Some(guide) = prism_dispatch::handbook(&person.id) {
          if !guide.contains("prism-") || (person.method_enabled && locked.store.settings.role_method_injection_enabled) {
            language_sections.push(guide.to_string());
          }
        }
      }
    }
    if prism_group && !is_plan && !prism_dispatch::quick_question(&clean_question)
      && !group.messages.iter().find(|m| m.id == msg_id)
        .and_then(|m| m.task.as_ref()).is_some_and(|t| t.kind == GroupTaskKind::CommanderWorker)
    {
      if let Some(rule) = prism_dispatch::handbook("decision") {
        language_sections.push(rule.to_owned());
      }
    }
    if !self.ui_english.load(Ordering::Relaxed) && prism_group
    {
      language_sections.push(
        "任务标题、摘要、分工、进展、交接和回复默认使用简体中文。保留专名、文件名、代码和系统标记原文。用户另有语言要求时按要求交付。".to_string(),
      );
    }

    if is_webview_parallel {
      let mut sys_sections = language_sections;
      if needs_full_sync {
        if group.cross_member_context && group.members.len() > 1 {
          let mut seen_peers: HashSet<AccountKey> = HashSet::new();
          let mut peer_labels: Vec<String> = Vec::new();
          let target_base = base_account_key(member_key);
          for (mk, raw_alias) in &member_pairs {
            let bm = base_account_key(mk);
            if bm == target_base || !seen_peers.insert(bm) {
              continue;
            }
            peer_labels.push(Self::format_safe_speaker_label(raw_alias, Some(mk)));
            if peer_labels.len() >= 6 {
              break;
            }
          }
          if !peer_labels.is_empty() {
            let topic = group.name.trim();
            let peers_joined = peer_labels.join("、");
            if is_hark {
              sys_sections.push(format!(
                "当前为话题「{topic}」的多方讨论（其余参与方：{peers_joined}），请直接给出你的独立观点。"
              ));
            } else {
              sys_sections.push(format!(
                "[多方讨论背景] 讨论主题：{topic}；同组其他参与方：{peers_joined}（后续如有其他参与方回复会一并附带供参考）。"
              ));
            }
          }
        }
        if let Some(role) = my_role {
          sys_sections.push(format!("请侧重从「{role}」视角回答。"));
        }
        if let Some(wn) = my_work_note {
          references.push(crate::context_guard::reference("个人工作笔记", wn));
        }
        if let Some(ref cue_rp) = cue_agent_role_prompt {
          sys_sections.push(format!("[角色设定]\n{cue_rp}"));
        }
        if let Some(cfg) = my_persona_config {
          sys_sections.push(format!("[项目岗位人设 · {}]\n{}", cfg.persona_id, cfg.body.trim()));
        }
        if has_shared_ctx {
          let ctx_snip = if is_hark {
            Self::sanitize_shared_context_for_hark(&background)
          } else {
            Self::sanitize_shared_context_for_prompt(&background)
          };
          references.push(crate::context_guard::reference("参考背景", &ctx_snip));
        }
        if !enabled_skills.is_empty() {
          let skill_lines = format_skill_lines(4000);
          if !skill_lines.is_empty() {
            sys_sections.push(format!("回答要求：\n{}", skill_lines.join("\n")));
          }
        }
      }
      if let Some(ref ms) = method_section {
        sys_sections.push(ms.clone());
      }
      if let Some(ref ats) = auto_team_section {
        sys_sections.push(ats.clone());
      }
      if let Some(ref ns) = note_section {
        sys_sections.push(ns.clone());
      }
      if let Some(ref ds) = desktop_section {
        sys_sections.push(ds.clone());
      }

      let mut user_sections = references;
      if let Some(ref qb) = quoted_block {
        user_sections.push(crate::context_guard::reference("引用消息", qb));
      }
      if let Some((ref root_id, ref root_context)) = continuation_root_context {
        context_ids.push(root_id.clone());
        user_sections.push(crate::context_guard::reference("原任务定位", root_context));
      }
      if quoted_block.is_none() && group.cross_member_context {
        for mb in &mentioned_blocks {
          user_sections.push(crate::context_guard::reference("提及回复", mb));
        }
        let delta_lines = group.messages[..cutoff]
          .iter()
          .rev()
          .filter(|m| {
            in_scope(m) && m.id != user_msg_id
              && m.id != msg_id
              && !mentioned_msg_ids.contains(&m.id)
              && !was_delivered(m)
              && m.role == "assistant"
              && m.status == GroupReplyStatus::Done
              && !m.content.trim().is_empty()
              && m.sender.as_ref().is_some_and(|s| s != member_key)
          })
          .filter_map(|m| {
            let snip = Self::sanitize_history_assistant_text_with_limit(&m.content, 400)?;
            let raw_speaker = m
              .sender
              .as_ref()
              .and_then(|sk| Self::resolve_member_alias_locked(&locked, sk))
              .unwrap_or_else(|| m.sender_name.clone());
            let label = Self::format_safe_speaker_label(&raw_speaker, m.sender.as_ref());
            Some((&m.id, format!("- {label}: {snip}")))
          })
          .take(6)
          .collect::<Vec<_>>()
          .into_iter()
          .rev()
          .map(|(id, line)| {
            context_ids.push(id.clone());
            line
          })
          .collect::<Vec<_>>();
        if !delta_lines.is_empty() {
          let header = if is_hark {
            "群内其他成员最近回复："
          } else {
            "[其他成员增量回复]"
          };
          user_sections.push(crate::context_guard::reference(header, &delta_lines.join("\n")));
        }
      }

      if sys_sections.is_empty() && user_sections.is_empty() {
        return Some((
          String::new(),
          clean_question.clone(),
          clean_question,
          fingerprint,
          context_ids,
        ));
      }

      user_sections.push(clean_question.clone());
      sys_sections.push(crate::context_guard::BOUNDARY.to_string());
      let system_section = sys_sections.join("\n\n");
      let user_section = user_sections.join("\n\n");
      let full_prompt = if system_section.is_empty() {
        user_section.clone()
      } else {
        format!("{system_section}\n\n{user_section}")
      };
      return Some((system_section, user_section, full_prompt, fingerprint, context_ids));
    }

    let include_general_history = quoted_block.is_none() && (group.cross_member_context || stage_clean.is_some());
    let history_lines = if include_general_history {
      group.messages[..cutoff]
        .iter()
        .rev()
        .filter(|m| {
          in_scope(m) && m.id != user_msg_id
            && m.id != msg_id
            && !mentioned_msg_ids.contains(&m.id)
            && (stage_clean.is_some() || !was_delivered(m))
            && m.status == GroupReplyStatus::Done
            && !m.content.trim().is_empty()
        })
        .filter_map(|m| {
          if m.role == "user" {
            let q = Self::strip_routing_mentions(&m.content, &member_pairs);
            let snip: String = q.trim().chars().take(200).collect();
            if snip.is_empty() {
              None
            } else {
              Some((&m.id, format!("- 提问: {snip}")))
            }
          } else {
            let snip = Self::sanitize_history_assistant_text_with_limit(&m.content, 400)?;
            let raw_speaker = m
              .sender
              .as_ref()
              .and_then(|sk| Self::resolve_member_alias_locked(&locked, sk))
              .unwrap_or_else(|| m.sender_name.clone());
            let label = Self::format_safe_speaker_label(&raw_speaker, m.sender.as_ref());
            Some((&m.id, format!("- {label}: {snip}")))
          }
        })
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
    } else {
      Vec::new()
    };

    let current_msg_task = group
      .messages
      .iter()
      .find(|m| m.id == msg_id)
      .and_then(|m| m.task.as_ref());
    let is_a2a_task = current_msg_task.is_some_and(|t| t.kind == GroupTaskKind::A2aRelay);
    let task_card_id_opt = current_msg_task.and_then(|t| t.task_card_id.as_deref());
    let tpl_min_hops = group
      .task_cards
      .iter()
      .find(|c| {
        task_card_id_opt.is_some_and(|cid| c.id == cid)
          || c.root_user_msg_id.as_deref() == Some(user_msg_id)
      })
      .and_then(|c| c.template_id.as_deref())
      .and_then(|tid| group.relay_templates.iter().find(|t| t.id == tid))
      .map(|tpl| (tpl.steps.len().saturating_sub(1)) as u8)
      .unwrap_or(0);
    let effective_max_hops = group
      .max_relay_hops
      .clamp(1, MAX_GROUP_RELAY_HOPS)
      .max(tpl_min_hops)
      .min(MAX_GROUP_RELAY_HOPS);
    let is_a2a_active = (group.workflow_mode == GroupWorkflowMode::A2aRelay || is_a2a_task)
      && hop_depth < effective_max_hops;
    let is_commander_stage =
      group.workflow_mode == GroupWorkflowMode::Commander && stage_clean.is_some();

    let mut sys_sections = language_sections;
    if needs_full_sync {
      if let Some(role) = my_role {
        if is_commander_stage && is_hark {
          sys_sections.push(format!("请侧重从「{role}」视角处理。"));
        } else {
          sys_sections.push(format!(
            "[回答视角偏好]\n请重点从「{role}」视角进行分析与解答。"
          ));
        }
      }
      if let Some(wn) = my_work_note {
        references.push(crate::context_guard::reference("个人工作笔记", wn));
      }
      if let Some(ref cue_rp) = cue_agent_role_prompt {
        sys_sections.push(format!("[角色设定]\n{cue_rp}"));
      }
      if let Some(cfg) = my_persona_config {
        sys_sections.push(format!("[项目岗位人设 · {}]\n{}", cfg.persona_id, cfg.body.trim()));
      }
      if has_shared_ctx {
        let ctx_snip = if is_hark {
          Self::sanitize_shared_context_for_hark(&background)
        } else {
          Self::sanitize_shared_context_for_prompt(&background)
        };
        if is_commander_stage && is_hark {
          references.push(crate::context_guard::reference("参考背景", &ctx_snip));
        } else {
          references.push(crate::context_guard::reference("背景资料", &ctx_snip));
        }
      }
      if !enabled_skills.is_empty() {
        let skill_lines = format_skill_lines(4000);
        if !skill_lines.is_empty() {
          if is_commander_stage && is_hark {
            sys_sections.push(format!("输出要求：\n{}", skill_lines.join("\n")));
          } else {
            sys_sections.push(format!("[输出规范]\n{}", skill_lines.join("\n")));
          }
        }
      }
    } else if has_shared_ctx || !enabled_skills.is_empty() || my_role.is_some() || my_work_note.is_some() {
      sys_sections.push("（请继续遵循本会话已提供的背景资料与输出规范）".to_string());
    }
    if let Some(ms) = method_section {
      sys_sections.push(ms);
    }
    if let Some(ats) = auto_team_section {
      sys_sections.push(ats);
    }


    let include_note_section = !is_commander_stage || !(is_hark || hop_depth == 0);
    if include_note_section {
      if let Some(ns) = note_section {
        sys_sections.push(ns);
      }
      if let Some(ds) = desktop_section {
        sys_sections.push(ds);
      }
    }

    let mut user_sections = references;
    if let Some(ref qb) = quoted_block {
      user_sections.push(crate::context_guard::reference("引用消息", qb));
    }
    if let Some((ref root_id, ref root_context)) = continuation_root_context {
      context_ids.push(root_id.clone());
      user_sections.push(crate::context_guard::reference("原任务定位", root_context));
    }
    if quoted_block.is_none() {
      for mb in &mentioned_blocks {
        user_sections.push(crate::context_guard::reference("提及回复", mb));
      }
      if !history_lines.is_empty() && !is_commander_stage {
        let history = history_lines
          .into_iter()
          .map(|(id, line)| {
            context_ids.push(id.clone());
            line
          })
          .collect::<Vec<_>>()
          .join("\n");
        user_sections.push(crate::context_guard::reference("上文纪要", &history));
      }
    }

    if is_a2a_active {
      let other_names = group
        .members
        .iter()
        .filter(|m| *m != member_key)
        .filter_map(|m| {
          Self::resolve_member_alias_locked(&locked, m).map(|a| {
            format!(
              "@「{}」",
              Self::format_disambiguated_member_mention_token(m, &a, &member_pairs)
            )
          })
        })
        .collect::<Vec<_>>()
        .join("、");
      if !other_names.is_empty() {
        let instruction = format!(
          "如需接力或退回修改给其他成员，请在回答末尾原样附上完整 @标记（可选：{other_names}，同名成员需保留括号后缀）；若完成或交接且有产出文件/截图/链接，请另起一行标注 `交付物: 路径或链接`；重要：若仅为确认收到、等待结果或无新产出/新动作，严禁 @ 对方，也不要写「请回复@我」。"
        );
        user_sections.push(if is_hark { instruction } else { format!("[接力标记说明]\n{instruction}") });
      }
    }

    if !is_commander_stage {
      if let Some(stage_inst) = stage_clean {
        user_sections.push(format!("[阶段要求]\n{stage_inst}"));
      }
    }
    if is_commander_stage {
      if let Some(stage_inst) = stage_clean {
        user_sections.push(stage_inst.to_string());
      }
    } else {
      if sys_sections.is_empty() && user_sections.is_empty() {
        return Some((
          String::new(),
          clean_question.clone(),
          clean_question,
          fingerprint,
          context_ids,
        ));
      }

      user_sections.push(clean_question.clone());
    }

    sys_sections.push(crate::context_guard::BOUNDARY.to_string());
      let system_section = sys_sections.join("\n\n");
    let user_section = user_sections.join("\n\n");
    let full_prompt = if system_section.is_empty() {
      user_section.clone()
    } else {
      format!("{system_section}\n\n{user_section}")
    };
    Some((system_section, user_section, full_prompt, fingerprint, context_ids))
  }
}

#[cfg(test)]
mod group_desktop_route_tests {
  use super::*;
  #[cfg(desktop)]
  use crate::providers::ProviderId;
  #[cfg(desktop)]
  use crate::session_manager::SessionManager;
  #[cfg(desktop)]
  use crate::storage::{
    AccountKey, AccountRecord, AuthState, GroupChatMessage, GroupChatRecord, GroupReplyStatus,
    GroupWorkflowMode,
  };
  #[cfg(desktop)]
  use uuid::Uuid;

  #[cfg(desktop)]
  fn make_route_test_account(provider_id: ProviderId, uuid: &str, alias: &str) -> AccountRecord {
    AccountRecord {
      provider_id,
      uuid: uuid.to_string(),
      alias: alias.to_string(),
      created_at_ms: 1,
      auto_alias: false,
      proxy_url: None,
      proxy_via_relay: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: None,
      timezone: None,
      avatar_url: None,
      quota_text: None,
      quota_percent: None,
      quota_detail: None,
      auth_state: AuthState::Unknown,
      auth_updated_at_ms: 0,
      cookie_expires_at_ms: None,
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: Vec::new(),
      active_cue_agent_uid: None,
    }
  }

  #[test]
  fn desktop_route_intent_distinguishes_discussion_own_vm_device_and_clarification() {
    let remote_hosts = vec![
      (
        "dev-mac-02".to_string(),
        "五店机".to_string(),
        "macOS".to_string(),
      ),
      (
        "dev-win-01".to_string(),
        "客服 Windows".to_string(),
        "Windows".to_string(),
      ),
    ];

    assert_eq!(
      classify_group_desktop_route_intent("今天谁值班", &remote_hosts),
      GroupDesktopRouteIntent::Discussion
    );
    assert_eq!(
      classify_group_desktop_route_intent("请总结这份方案", &remote_hosts),
      GroupDesktopRouteIntent::Discussion
    );
    assert_eq!(
      classify_group_desktop_route_intent("各自 VM 查云 02", &remote_hosts),
      GroupDesktopRouteIntent::OwnVm
    );
    assert_eq!(
      classify_group_desktop_route_intent("用本席 VM 查云 02", &remote_hosts),
      GroupDesktopRouteIntent::OwnVm
    );
    assert_eq!(
      classify_group_desktop_route_intent("用五店机查云 02", &remote_hosts),
      GroupDesktopRouteIntent::SpecifiedDevice
    );
    assert_eq!(
      classify_group_desktop_route_intent("在 Mac 上打开云 02", &remote_hosts),
      GroupDesktopRouteIntent::SpecifiedDevice
    );
    assert_eq!(
      classify_group_desktop_route_intent("用 02 号电脑查云 02", &[]),
      GroupDesktopRouteIntent::SpecifiedDevice
    );
    assert_eq!(
      classify_group_desktop_route_intent("查一下云 02", &[]),
      GroupDesktopRouteIntent::NeedsClarification
    );
    assert_eq!(
      classify_group_desktop_route_intent("打开桌面上的文件", &[]),
      GroupDesktopRouteIntent::NeedsClarification
    );
    assert_eq!(
      classify_group_desktop_route_intent("打开桌面上的文件", &remote_hosts),
      GroupDesktopRouteIntent::NeedsClarification
    );
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn turn_prompt_gates_desktop_section_by_route_intent() {
    let temp_dir = std::env::temp_dir().join(format!("maam-group-desktop-route-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let mgr = SessionManager::new(temp_dir.clone());

    let uuid = "00000000-0000-4000-8000-00000000a101";
    let key = AccountKey {
      provider_id: ProviderId::muse(),
      uuid: uuid.to_string(),
    };
    let mut account = make_route_test_account(ProviderId::muse(), uuid, "Muse1");
    account.auth_state = AuthState::Authenticated;

    let group_id = "g-desktop-route".to_string();
    {
      let mut locked = mgr.inner.lock().await;
      locked.store.accounts = vec![account];
      locked.store.settings.computer_use.enabled = true;
      locked.store.group_chats.push(GroupChatRecord {
        id: group_id.clone(),
        name: "桌面路由测试群".to_string(),
        members: vec![key.clone()],
        created_at_ms: 1,
        messages: vec![
          GroupChatMessage {
            id: "u-desktop-route".to_string(),
            role: "user".to_string(),
            sender: None,
            sender_name: "我".to_string(),
            content: "今天谁值班".to_string(),
            created_at_ms: 1,
            status: GroupReplyStatus::Done,
            targets: vec![key.clone()],
            error: None,
            stage_label: None,
            hop_depth: 0,
            auto_routed_channel: None,
            media: Vec::new(),
            pending_approval: None,
            remote_id: None,
            note_actions: Vec::new(),
            reply_to_id: None,
            task: None,
          },
          GroupChatMessage {
            id: "a-desktop-route".to_string(),
            role: "assistant".to_string(),
            sender: Some(key.clone()),
            sender_name: "Muse1".to_string(),
            content: String::new(),
            created_at_ms: 2,
            status: GroupReplyStatus::Queued,
            targets: Vec::new(),
            error: None,
            stage_label: None,
            hop_depth: 0,
            auto_routed_channel: None,
            media: Vec::new(),
            pending_approval: None,
            remote_id: None,
            note_actions: Vec::new(),
            reply_to_id: None,
            task: None,
          },
        ],
        shared_context: String::new(),
        shared_skills: Vec::new(),
        member_roles: Vec::new(),
        workflow_mode: GroupWorkflowMode::Parallel,
        max_relay_hops: 2,
        commander: None,
        thread_bindings: Vec::new(),
        cross_member_context: false,
        allow_relay_return: true,
        max_revisits_per_member: 3,
        task_cards: Vec::new(),
        relay_templates: Vec::new(),
        automation: Default::default(),
        persona_configs: Vec::new(),
      });
    }

    for mode in [GroupWorkflowMode::Parallel, GroupWorkflowMode::Review] {
      {
        let mut locked = mgr.inner.lock().await;
        locked.store.group_chats[0].workflow_mode = mode;
        locked.group_context_synced.clear();
        locked.group_member_context_ids.clear();
      }

      let (sys, user, full, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &key,
          1,
          "a-desktop-route",
          "u-desktop-route",
          "今天谁值班",
          None,
          0,
        )
        .await
        .unwrap();
      assert_eq!(sys, "");
      assert_eq!(user, "今天谁值班");
      assert_eq!(full, "今天谁值班");

      let (sys, user, full, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &key,
          1,
          "a-desktop-route",
          "u-desktop-route",
          "各自 VM 查云 02",
          None,
          0,
        )
        .await
        .unwrap();
      assert_eq!(sys, "");
      assert_eq!(user, "各自 VM 查云 02");
      assert_eq!(full, "各自 VM 查云 02");
      assert!(!full.contains("[电脑控制协议]"));
      assert!(!full.contains("```diehao-desktop"));

      let (sys, _, _, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &key,
          1,
          "a-desktop-route",
          "u-desktop-route",
          "用 Mac 查云 02",
          None,
          0,
        )
        .await
        .unwrap();
      assert!(sys.contains("[电脑控制协议]"));

      let (sys, _, full, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &key,
          1,
          "a-desktop-route",
          "u-desktop-route",
          "查一下云 02",
          None,
          0,
        )
        .await
        .unwrap();
      assert!(sys.contains("[电脑目标待澄清]"));
      assert!(!sys.contains("[电脑控制协议]"));
      assert!(!full.contains("```diehao-desktop"));

      let (sys, _, full, _, _) = mgr
        .build_turn_prompt_for_member(
          &group_id,
          &key,
          1,
          "a-desktop-route",
          "u-desktop-route",
          "打开桌面上的文件",
          None,
          0,
        )
        .await
        .unwrap();
      assert!(sys.contains("[电脑目标待澄清]"));
      assert!(!sys.contains("[电脑控制协议]"));
      assert!(!full.contains("```diehao-desktop"));
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn assistant_msg(
    id: &str,
    status: GroupReplyStatus,
    content: &str,
    reply_to_id: Option<&str>,
  ) -> GroupChatMessage {
    GroupChatMessage {
      id: id.to_string(),
      role: "assistant".to_string(),
      sender: None,
      sender_name: "G7P".to_string(),
      content: content.to_string(),
      created_at_ms: 1,
      status,
      targets: Vec::new(),
      error: None,
      stage_label: None,
      hop_depth: 0,
      auto_routed_channel: None,
      media: Vec::new(),
      pending_approval: None,
      remote_id: None,
      note_actions: Vec::new(),
      reply_to_id: reply_to_id.map(str::to_string),
      task: None,
    }
  }

  fn group_with(messages: Vec<GroupChatMessage>) -> GroupChatRecord {
    GroupChatRecord {
      id: "g".to_string(),
      name: "completion-test".to_string(),
      members: Vec::new(),
      created_at_ms: 1,
      messages,
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 1,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 1,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      persona_configs: Vec::new(),
    }
  }

  fn commander_root() -> GroupChatMessage {
    let mut root = assistant_msg("root", GroupReplyStatus::Done, "收到", None);
    root.task = Some(Box::new(GroupReplyTask::new(
      "u",
      "run G7P",
      GroupTaskKind::CommanderWorker,
    )));
    root
  }

  #[test]
  fn g7p_ack_then_exit_failure_is_not_consumed_as_complete_text() {
    let mut failed = assistant_msg("follow", GroupReplyStatus::Error, "", Some("root"));
    failed.error = Some("本地 CLI 退出码 255".to_string());
    let group = group_with(vec![commander_root(), failed]);
    let root = group.messages.iter().find(|m| m.id == "root").unwrap();
    assert_eq!(
      SessionManager::group_reply_chain_outcome(&group, root),
      GroupReplyChainOutcome::Failed("本地 CLI 退出码 255".to_string())
    );
    assert_eq!(SessionManager::completed_group_reply_text(&group, root), None);
    let results = SessionManager::commander_worker_results(&group, "u", 0).unwrap();
    assert_eq!(results.len(), 1);
    match &results[0].2 {
      Err(error) => assert_eq!(error.as_str(), "本地 CLI 退出码 255"),
      Ok(_) => panic!("exit-255 chain must remain an error result"),
    }
  }

  #[test]
  fn complete_chain_aggregates_done_texts_for_commander() {
    let follow = assistant_msg("follow", GroupReplyStatus::Done, "终稿", Some("root"));
    let group = group_with(vec![commander_root(), follow]);
    let root = group.messages.iter().find(|m| m.id == "root").unwrap();
    assert_eq!(
      SessionManager::group_reply_chain_outcome(&group, root),
      GroupReplyChainOutcome::Complete("收到\n\n终稿".to_string())
    );
    let results = SessionManager::commander_worker_results(&group, "u", 0).unwrap();
    match &results[0].2 {
      Ok(text) => assert_eq!(text.as_str(), "收到\n\n终稿"),
      Err(_) => panic!("complete chain must remain a success result"),
    }
  }

  #[test]
  fn active_followup_keeps_chain_pending_instead_of_consuming_ack() {
    let follow = assistant_msg("follow", GroupReplyStatus::Streaming, "处理中", Some("root"));
    let group = group_with(vec![commander_root(), follow]);
    let root = group.messages.iter().find(|m| m.id == "root").unwrap();
    assert_eq!(
      SessionManager::group_reply_chain_outcome(&group, root),
      GroupReplyChainOutcome::Pending
    );
    assert!(SessionManager::commander_worker_results(&group, "u", 0).is_err());
  }
}
