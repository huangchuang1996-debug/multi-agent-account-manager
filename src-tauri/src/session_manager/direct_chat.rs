use super::*;

#[derive(Debug, Clone)]
pub(crate) enum ResolvedBrainTarget {
  Protocol {
    account: AccountRecord,
    proxy_url: Option<Url>,
    timezone: Option<String>,
  },
  External(ExternalAgentRecord),
}

enum DirectOutcomeData {
  Protocol {
    target_key: AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    cookie_header: String,
    outcome: crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply>,
  },
  External {
    external_agent: ExternalAgentRecord,
    result: Result<String, String>,
  },
}

fn local_brain_display_name() -> &'static str {
  if cfg!(mobile) {
    "本机内置大脑"
  } else {
    "内置大脑"
  }
}

// Keep only the direct turn's identifiers, never the room baseline, members
// or message contents. The per-topic event cursor moves with archived topics.
fn remember_dot_turn(
  chat: &mut CueDirectChatRecord, user: Option<&str>, reply: &str,
  meta: &crate::protocol_dot::DotFollowupMeta,
) {
  let (messages, cursor) = if chat.messages.iter().any(|m| m.id == reply) {
    (&mut chat.messages, &mut chat.last_remote_event_id)
  } else if let Some(t) = chat.archived_topics.iter_mut().find(|t| t.messages.iter().any(|m| m.id == reply)) {
    (&mut t.messages, &mut t.last_remote_event_id)
  } else {
    return;
  };
  let Some(pos) = messages.iter().position(|m| m.id == reply && m.role == "assistant") else { return };
  if meta.initial_remote_ids.len() == 1 {
    messages[pos].remote_id = Some(meta.initial_remote_ids[0].clone());
  }
  if pos > 0 && messages[pos - 1].role == "user" && Some(messages[pos - 1].id.as_str()) == user {
    messages[pos - 1].remote_id = meta.sent_msg_id.clone();
  }
  *cursor = serde_json::to_string(&(reply, &meta.room_id, &meta.sent_req_id)).ok();
}

fn direct_chat_message_mut<'a>(
  chat: &'a mut CueDirectChatRecord, msg_id: &str,
) -> Option<&'a mut GroupChatMessage> {
  if let Some(pos) = chat.messages.iter().position(|m| m.id == msg_id) {
    return chat.messages.get_mut(pos);
  }
  for topic in &mut chat.archived_topics {
    if let Some(pos) = topic.messages.iter().position(|m| m.id == msg_id) {
      return topic.messages.get_mut(pos);
    }
  }
  None
}

fn dot_image_lookup(
  chat: &CueDirectChatRecord, key: &AccountKey, msg_id: &str,
) -> Result<crate::protocol_dot::DirectImageLookup, String> {
  let missing = "无法定位 Dot 原消息，请到原话题查看。未重发";
  if !key.provider_id.is_dot() || chat.provider_id.as_ref() != Some(&key.provider_id)
    || chat.account_uuid != key.uuid {
    return Err(missing.into());
  }
  let located = if let Some(pos) = chat.messages.iter().position(|m| m.id == msg_id) {
    Some((&chat.messages, pos, chat.thread_url.clone(), chat.active_topic_id.clone(), chat.last_remote_event_id.as_deref()))
  } else {
    chat.archived_topics.iter().find_map(|topic| {
      topic.messages.iter().position(|m| m.id == msg_id).map(|pos| (
        &topic.messages, pos, topic.thread_url.clone(), Some(topic.id.clone()), topic.last_remote_event_id.as_deref(),
      ))
    })
  };
  let (messages, pos, thread, topic_id, event_cursor) = located.ok_or(missing)?;
  let msg = &messages[pos];
  if msg.role != "assistant" || msg.sender.as_ref() != Some(key)
    || !matches!(msg.status, GroupReplyStatus::Done | GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth) {
    return Err(missing.into());
  }
  if msg.media.iter().any(|m| m.kind == "image" && m.local_path.is_some()) {
    return Err("原消息已有本机图片，未重复取回".into());
  }
  let sent = pos.checked_sub(1).map(|i| &messages[i])
    .filter(|m| m.role == "user" && m.targets.as_slice() == std::slice::from_ref(key))
    .and_then(|m| m.remote_id.clone());
  let receipt = event_cursor
    .and_then(|raw| serde_json::from_str::<(String, String, String)>(raw).ok())
    .filter(|(id, _, _)| id == msg_id).map(|(_, room, request)| (room, request));
  let lookup = crate::protocol_dot::DirectImageLookup {
    topic: topic_id, thread: thread.ok_or(missing)?,
    sent, assistant: msg.remote_id.clone(), receipt,
  };
  lookup.cursor().ok_or(missing)?;
  Ok(lookup)
}

fn cached_dot_image(dir: &Path, file: &GroupMediaAttachment) -> bool {
  let Some(name) = file.local_path.as_deref() else { return false };
  if file.kind != "image" || Path::new(name).file_name().and_then(|s| s.to_str()) != Some(name) {
    return false;
  }
  // A successful HTTP response can be an HTML login page, even at a PNG URL.
  let path = dir.join("media_cache").join(name);
  if !path.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() <= 10 * 1024 * 1024) {
    return false;
  }
  let Ok(bytes) = std::fs::read(path) else { return false };
  #[cfg(desktop)]
  {
    let Ok(reader) = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format() else {
      return false;
    };
    if !matches!(reader.format(), Some(image::ImageFormat::Png | image::ImageFormat::Jpeg)) {
      return false;
    }
    let Ok((w, h)) = reader.into_dimensions() else { return false };
    w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 32_000_000 && image::load_from_memory(&bytes).is_ok()
  }
  #[cfg(not(desktop))]
  {
    bytes.len() > 32 && (bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.starts_with(&[0xff, 0xd8, 0xff]))
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DirectDesktopDecision {
  include_tools: bool,
  reset_session: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirectDesktopTurnKind {
  NewUser,
  Retry,
  ToolFollowup,
}

fn normalize_direct_desktop_text(raw: &str) -> String {
  raw
    .chars()
    .filter(|c| !c.is_whitespace())
    .flat_map(|c| c.to_lowercase())
    .collect()
}

fn direct_desktop_term_present(text: &str, term: &str) -> bool {
  if term.is_empty() {
    return false;
  }
  if !term.chars().all(|c| c.is_ascii_alphanumeric()) {
    return text.contains(term);
  }
  text.match_indices(term).any(|(idx, _)| {
    let before = text[..idx].chars().last();
    let after = text[idx + term.len()..].chars().next();
    before.is_none_or(|c| !c.is_ascii_alphanumeric())
      && after.is_none_or(|c| !c.is_ascii_alphanumeric())
  })
}

fn any_direct_desktop_term(text: &str, terms: &[&str]) -> bool {
  terms.iter().any(|term| direct_desktop_term_present(text, term))
}

fn direct_desktop_host_mentioned(text: &str, hosts: &[(String, String, String)]) -> bool {
  hosts.iter().any(|(device_id, device_name, _)| {
    [device_id, device_name].iter().any(|raw| {
      let normalized = normalize_direct_desktop_text((*raw).as_str());
      normalized.chars().count() >= 2 && direct_desktop_term_present(text, &normalized)
    })
  })
}

fn direct_desktop_text_intent(raw: &str, hosts: &[(String, String, String)]) -> bool {
  let text = normalize_direct_desktop_text(raw);
  if text.is_empty() {
    return false;
  }
  let vm_delegation = any_direct_desktop_term(&text, &["vm", "虚拟机", "云机"])
    && any_direct_desktop_term(&text, &["各自", "成员", "大家", "分别", "各个"]);
  if vm_delegation {
    return false;
  }
  let explicit_request = any_direct_desktop_term(&text, &[
    "帮我", "替我", "帮忙", "请帮", "请你", "麻烦", "直接", "现在", "马上", "立即", "给我",
  ]);
  let informational = any_direct_desktop_term(&text, &[
    "怎么", "如何", "什么是", "为什么", "教程", "教我", "介绍", "解释", "讲讲", "说说",
    "科普", "原理", "区别", "哪个好", "哪个更",
  ]);
  let question_form = informational || any_direct_desktop_term(&text, &[
    "?", "？", "吗", "么", "呢", "会不会", "能不能", "能否", "是不是", "是否", "哪些",
    "哪里", "谁", "什么", "为何", "是什么",
  ]);
  if question_form && !explicit_request {
    return false;
  }
  if any_direct_desktop_term(&text, &[
    "电脑控制", "控制电脑", "操作电脑", "电脑操控", "操控电脑", "远程控制", "控制远程电脑",
    "操作远程电脑", "远程桌面控制", "桌面控制", "控制桌面", "操作桌面", "操作本机", "控制本机",
    "本机操作", "操作主机", "控制主机",
  ]) {
    return true;
  }
  let device = any_direct_desktop_term(&text, &[
    "电脑", "计算机", "本机", "桌面", "屏幕", "主机",
    "mac", "macbook", "macos", "windows", "win", "linux", "设备",
  ]);
  let action = any_direct_desktop_term(&text, &[
    "查", "打开", "启动", "关闭", "退出", "点击", "输入", "粘贴", "复制", "读取", "查看", "检查",
    "列出", "新建", "创建", "保存", "写入", "修改", "删除", "移动", "下载", "上传", "发送",
    "发到", "运行", "执行", "安装", "搜索", "浏览", "访问", "登录", "切换", "拖动", "滚动",
    "回传", "控制", "操作", "截图", "截屏", "录屏", "抓屏", "截取", "拍摄", "排查", "抓取",
  ]);
  if device && action {
    return true;
  }
  let gui_object = any_direct_desktop_term(&text, &[
    "微信", "浏览器", "应用", "app", "终端", "命令行", "shell", "窗口", "剪贴板", "鼠标",
    "键盘", "文件管理器", "访达", "资源管理器", "网页", "chrome", "safari", "edge",
  ]);
  let gui_action = any_direct_desktop_term(&text, &[
    "打开", "启动", "点击", "输入", "粘贴", "复制", "运行", "执行", "拖动", "滚动", "切换",
    "关闭", "登录", "查看", "检查", "搜索", "浏览", "访问", "发送", "发到",
  ]);
  if gui_object && gui_action {
    return true;
  }
  if direct_desktop_host_mentioned(&text, hosts) && any_direct_desktop_term(&text, &[
    "查", "查看", "查询", "检查", "看", "看下", "看看", "操作", "控制", "登录", "登陆",
    "打开", "连接", "进入", "访问", "执行", "运行", "读取", "巡检", "核对", "处理", "截图", "截屏",
  ]) {
    return true;
  }
  let capture = any_direct_desktop_term(&text, &["截图", "截屏", "录屏", "抓屏"]);
  let capture_imperative = text.starts_with("截图") || text.starts_with("截屏")
    || text.starts_with("录屏") || text.starts_with("抓屏")
    || text.starts_with("请截图") || text.starts_with("请截屏")
    || text.starts_with("请录屏") || text.starts_with("请抓屏");
  capture && (explicit_request || capture_imperative)
}

fn direct_desktop_tool_followup(prompt: &str) -> bool {
  prompt.contains("[本机桌面控制执行结果]") || prompt.contains("[远程电脑执行结果]")
}

fn direct_desktop_turn_decision(
  user_text: &str,
  remote_hosts: &[(String, String, String)],
  turn_kind: DirectDesktopTurnKind,
) -> DirectDesktopDecision {
  DirectDesktopDecision {
    include_tools: turn_kind == DirectDesktopTurnKind::ToolFollowup
      || direct_desktop_text_intent(user_text, remote_hosts),
    reset_session: turn_kind == DirectDesktopTurnKind::NewUser,
  }
}

impl SessionManager {
  fn is_local_usable_external_agent(store: &AccountsStoreFile, ext: &ExternalAgentRecord) -> bool {
    if cfg!(not(desktop)) && ext.kind == ExternalAgentKind::LocalCli {
      return false;
    }
    let local_dev_id = store.settings.webdav.sync_device_id.trim();
    if let Some(hid) = ext.host_device_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
      if !local_dev_id.is_empty() && hid != local_dev_id {
        return false;
      }
      if local_dev_id.is_empty() && cfg!(mobile) {
        return false;
      }
    }
    true
  }

  fn resolve_protocol_brain_target(
    store: &AccountsStoreFile,
    raw_pid: &str,
    raw_uuid: &str,
  ) -> Option<ResolvedBrainTarget> {
    let pid = ProviderId::parse(raw_pid)?;
    let norm_uuid = normalize_uuid(raw_uuid)?;
    let acc = store.accounts.iter().find(|a| {
      a.provider_id == pid && a.uuid == norm_uuid && a.auth_state != AuthState::LoggedOut
    })?;
    let proxy_url = Self::resolve_account_effective_proxy(store, acc).ok()?;
    let timezone = acc.timezone.clone().or_else(|| {
      acc.proxy_pool_id.as_deref().and_then(|pool_id| {
        store
          .proxy_pools
          .iter()
          .find(|p| p.id == pool_id)
          .and_then(|p| p.timezone.clone())
      })
    });
    Some(ResolvedBrainTarget::Protocol {
      account: acc.clone(),
      proxy_url,
      timezone,
    })
  }

  pub(crate) fn resolve_local_brain_targets(store: &AccountsStoreFile) -> Vec<ResolvedBrainTarget> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in &store.settings.computer_use.local_brain_agent_keys {
      let Some((prefix, id)) = raw.split_once(':') else {
        continue;
      };
      let prefix = prefix.trim();
      let id = id.trim();
      if id.is_empty() {
        continue;
      }
      if matches!(prefix, "api" | "cli") {
        if let Some(ext) = store.external_agents.iter().find(|e| e.id == id) {
          if Self::is_local_usable_external_agent(store, ext) && seen.insert(format!("ext:{}", ext.id)) {
            out.push(ResolvedBrainTarget::External(ext.clone()));
          }
        }
      } else if let Some(target) = Self::resolve_protocol_brain_target(store, prefix, id) {
        if let ResolvedBrainTarget::Protocol { ref account, .. } = target {
          let dedup = format!("{}:{}", account.provider_id.as_str(), account.uuid);
          if seen.insert(dedup) {
            out.push(target);
          }
        }
      }
    }
    let fallback_ids = [
      store.settings.computer_use.local_brain_agent_id.as_deref(),
      Some(crate::storage::local_brain_channel_uuid()),
    ];
    for bid_opt in fallback_ids {
      let Some(bid) = bid_opt else {
        continue;
      };
      if let Some(ext) = store.external_agents.iter().find(|e| e.id == bid) {
        if Self::is_local_usable_external_agent(store, ext) && seen.insert(format!("ext:{}", ext.id)) {
          out.push(ResolvedBrainTarget::External(ext.clone()));
        }
      }
    }
    out
  }

  fn prepare_direct_external_or_brain_send(
    locked: &InnerState,
    key: &AccountKey,
  ) -> Result<(String, Option<ExternalAgentRecord>, Option<String>, Vec<ResolvedBrainTarget>), String> {
    let ext_opt = locked
      .store
      .external_agents
      .iter()
      .find(|e| e.account_key() == *key)
      .cloned();
    if crate::storage::is_local_brain_channel_key(key) {
      let brain_targets = Self::resolve_local_brain_targets(&locked.store);
      let alias = ext_opt
        .as_ref()
        .map(|e| e.name.clone())
        .unwrap_or_else(|| local_brain_display_name().to_string());
      if brain_targets.len() == 1 {
        if let ResolvedBrainTarget::External(single_ext) = &brain_targets[0] {
          let target_dev = Self::resolve_remote_target_for_external(locked, single_ext);
          return Ok((alias, Some(single_ext.clone()), target_dev, Vec::new()));
        }
      }
      if !brain_targets.is_empty() {
        return Ok((alias, None, None, brain_targets));
      }
      if let Some(ext) = ext_opt {
        let target_dev = Self::resolve_remote_target_for_external(locked, &ext);
        return Ok((alias, Some(ext), target_dev, Vec::new()));
      }
      return Err("请先配置内置大脑模型或选择已登录的 Agent 账号".to_string());
    }
    let ext = ext_opt.ok_or_else(|| "未找到对应的 API / CLI 成员配置".to_string())?;
    let target_dev = Self::resolve_remote_target_for_external(locked, &ext);
    Ok((ext.name.clone(), Some(ext), target_dev, Vec::new()))
  }

  #[cfg(desktop)]
  #[cfg_attr(not(has_local_extensions), allow(dead_code))]
  #[allow(clippy::too_many_arguments)]
  pub(crate) async fn run_gateway_protocol_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    target_key: &AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    prompt: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
    progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  ) -> crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply> {
    let dot_profile_dir = {
      let locked = self.inner.lock().await;
      locked.app_data_dir.join("profiles").join(&target_key.uuid)
    };
    let cookie_header = match self.read_protocol_cookie_header_for_key(app, target_key).await {
      Ok(c) => c,
      Err(hint) => {
        if target_key.provider_id.is_dot()
          && crate::protocol_dot::has_oauth_credentials(&dot_profile_dir)
        {
          String::new()
        } else {
          return crate::protocol_client::ProtocolOutcome::NeedsAuth(hint);
        }
      }
    };
    let has_dot_auth = target_key.provider_id.is_dot()
      && (crate::protocol_dot::has_oauth_credentials(&dot_profile_dir)
        || crate::protocol_dot::has_dot_auth_cookie(&cookie_header));
    if cookie_header.trim().is_empty() && !has_dot_auth {
      return crate::protocol_client::ProtocolOutcome::NeedsAuth(
        "未检测到该账号的有效登录状态，请先完成登录".to_string(),
      );
    }

    let _muse_turn = self.lock_muse_turn(target_key).await;
    let initial_outcome = if target_key.provider_id.is_hark() {
      crate::protocol_hark::send_and_poll_reply(
        proxy_url.as_ref(),
        &cookie_header,
        timezone.as_deref(),
        prompt,
        attachments,
        None,
        progress_tx.clone(),
        None,
      )
      .await
    } else if target_key.provider_id.is_muse() {
      self
        .send_muse_side_chat_with_tracking(
          target_key,
          "叠号网关旁聊",
          proxy_url.as_ref(),
          &cookie_header,
          prompt,
          attachments,
          progress_tx.clone(),
          None,
        )
        .await
    } else if target_key.provider_id.is_cue() {
      crate::protocol_cue::send_and_stream_reply(
        proxy_url.as_ref(),
        &cookie_header,
        timezone.as_deref(),
        prompt,
        None,
        progress_tx.clone(),
      )
      .await
    } else if target_key.provider_id.is_xiaodou() {
      crate::protocol_xiaodou::send_and_stream_reply(
        proxy_url.as_ref(),
        &cookie_header,
        prompt,
        true,
        progress_tx.clone(),
        None,
      )
      .await
    } else if target_key.provider_id.is_dot() {
      match crate::protocol_dot::send_and_stream_reply_with_meta(
        &dot_profile_dir,
        proxy_url.as_ref(),
        &cookie_header,
        prompt,
        None,
        progress_tx.clone(),
        None,
        false,
      )
      .await
      {
        crate::protocol_client::ProtocolOutcome::Ok(res) => {
          crate::protocol_client::ProtocolOutcome::Ok(res.reply)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(m) => {
          crate::protocol_client::ProtocolOutcome::NeedsAuth(m)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(m) => {
          crate::protocol_client::ProtocolOutcome::FallbackWebView(m)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        } => crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        },
      }
    } else {
      crate::protocol_client::ProtocolOutcome::FallbackWebView(
        "本地网关仅支持协议账号（Muse / Hark / Cue / 小豆 / Dot）".to_string(),
      )
    };

    let scoped_approval_context = {
      let locked = self.inner.lock().await;
      super::approval::hold_context_if_scoped_work_locked(&locked, target_key)
    };
    let outcome = auto_resolve_protocol_approvals(
      &target_key.provider_id,
      proxy_url.as_ref(),
      &cookie_header,
      None,
      &self.auto_approve,
      true,
      initial_outcome,
      progress_tx,
      scoped_approval_context
        .as_ref()
        .map(|context| (self.as_ref(), context)),
    )
    .await;
    if matches!(outcome, crate::protocol_client::ProtocolOutcome::NeedsAuth(_)) {
      self.invalidate_windows_protocol_cookie_cache(&base_account_key(target_key));
    }
    outcome
  }
  pub(super) fn uses_native_direct_stage(acc: &AccountRecord) -> bool {
    acc.provider_id.is_cue()
      || acc.provider_id.is_dot()
      || (acc.provider_id.is_xiaodou() && (!cfg!(desktop) || acc.lightweight_chat))
      || (acc.auth_state == AuthState::Authenticated
        && (acc.provider_id.is_hark() || acc.provider_id.is_muse())
        && acc.lightweight_chat)
  }

  pub(crate) async fn read_protocol_cookie_header_for_key(
    &self,
    app: &AppHandle,
    key: &AccountKey,
  ) -> Result<String, String> {
    if key.provider_id.is_cue() {
      return self.read_cue_cookie_header_for_key(app, key).await;
    }
    if key.provider_id.is_xiaodou() {
      return self.read_xiaodou_cookie_header_for_key(app, key).await;
    }
    let spec = resolve_provider(&key.provider_id).ok_or_else(|| "未找到对应的服务配置".to_string())?;
    #[cfg(target_os = "macos")]
    {
      let url = Url::parse(&spec.info.entry_url).map_err(|_| "服务入口地址无效".to_string())?;
      let parsed_uuid = Uuid::parse_str(&key.uuid).map_err(|_| "无效的账号 UUID".to_string())?;
      let _guard = self.protocol_cookie_read_lock.lock().await;
      let mut res = platform::read_macos_cookies_for_url(app, parsed_uuid, url.clone())
        .await
        .map(|(header, _)| header);
      if res.as_ref().map_or(true, |h| h.trim().is_empty()) {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        res = platform::read_macos_cookies_for_url(app, parsed_uuid, url)
          .await
          .map(|(header, _)| header);
      }
      if let Ok(ref header) = res {
        if !header.trim().is_empty() {
          if let Ok(mut cache) = self.windows_protocol_cookie_cache.lock() {
            cache.insert(key.clone(), (header.clone(), now_ms()));
          }
          return Ok(header.clone());
        }
      }
      let now = now_ms();
      if let Ok(cache) = self.windows_protocol_cookie_cache.lock() {
        if let Some((cached, ts)) = cache.get(key) {
          if now.saturating_sub(*ts) < 600_000 && !cached.trim().is_empty() {
            return Ok(cached.clone());
          }
        }
      }
      return res;
    }
    #[cfg(windows)]
    {
      let _ = &self.protocol_cookie_read_lock;
      let url = Url::parse(&spec.info.entry_url).map_err(|_| "服务入口地址无效".to_string())?;
      let in_warm_pool = {
        let locked = self.inner.lock().await;
        locked.warm_pool.contains_key(key)
      };
      if !in_warm_pool {
        let now = now_ms();
        if let Ok(cache) = self.windows_protocol_cookie_cache.lock() {
          if let Some((header, ts)) = cache.get(key) {
            if now.saturating_sub(*ts) < 300_000 && !header.trim().is_empty() {
              return Ok(header.clone());
            }
          }
        }
      }
      let mut res = self
        .read_windows_cookies_for_url(app, key, url.clone())
        .await
        .map(|(header, _)| header);
      if res.as_ref().map_or(true, |h| h.trim().is_empty()) {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        res = self
          .read_windows_cookies_for_url(app, key, url)
          .await
          .map(|(header, _)| header);
      }
      if let Ok(ref header) = res {
        if !header.trim().is_empty() {
          if let Ok(mut cache) = self.windows_protocol_cookie_cache.lock() {
            cache.insert(key.clone(), (header.clone(), now_ms()));
          }
          return Ok(header.clone());
        }
      }
      let now = now_ms();
      if let Ok(cache) = self.windows_protocol_cookie_cache.lock() {
        if let Some((cached, ts)) = cache.get(key) {
          if now.saturating_sub(*ts) < 600_000 && !cached.trim().is_empty() {
            return Ok(cached.clone());
          }
        }
      }
      return res;
    }
    #[cfg(mobile)]
    {
      let urls = Self::collect_provider_cookie_urls(&spec)
        .into_iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>();
      let _guard = self.protocol_cookie_read_lock.lock().await;
      let mut res = platform::mobile::export_profile_cookies(
        app,
        &key.uuid,
        spec.cookie_hosts(),
        urls.clone(),
      )
      .await
      .map(|specs| {
        specs
          .into_iter()
          .filter(|c| !c.name.trim().is_empty())
          .map(|c| format!("{}={}", c.name.trim(), c.value))
          .collect::<Vec<_>>()
          .join("; ")
      });
      if res.as_ref().map_or(true, |h| h.trim().is_empty()) {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        res = platform::mobile::export_profile_cookies(
          app,
          &key.uuid,
          spec.cookie_hosts(),
          urls,
        )
        .await
        .map(|specs| {
          specs
            .into_iter()
            .filter(|c| !c.name.trim().is_empty())
            .map(|c| format!("{}={}", c.name.trim(), c.value))
            .collect::<Vec<_>>()
            .join("; ")
        });
      }
      if let Ok(ref header) = res {
        if !header.trim().is_empty() {
          if let Ok(mut cache) = self.windows_protocol_cookie_cache.lock() {
            cache.insert(key.clone(), (header.clone(), now_ms()));
          }
          return Ok(header.clone());
        }
      }
      let now = now_ms();
      if let Ok(cache) = self.windows_protocol_cookie_cache.lock() {
        if let Some((cached, ts)) = cache.get(key) {
          if now.saturating_sub(*ts) < 600_000 && !cached.trim().is_empty() {
            return Ok(cached.clone());
          }
        }
      }
      return res;
    }
    #[cfg(not(any(target_os = "macos", windows, mobile)))]
    {
      let _ = (app, spec, &self.protocol_cookie_read_lock, &self.windows_protocol_cookie_cache);
      Err("当前平台暂不支持协议 Cookie 读取".to_string())
    }
  }

  pub(super) fn is_direct_thread_url(provider_id: &ProviderId, raw_url: &str) -> bool {
    let Ok(u) = Url::parse(raw_url.trim()) else {
      return false;
    };
    if u.scheme() != "https" {
      return false;
    }
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let path = u.path();
    if provider_id.is_hark() {
      return (host == "app.hark.com" || host.ends_with(".hark.com"))
        && path.starts_with("/chat/")
        && path.len() > 6;
    }
    if provider_id.is_muse() {
      return (host == "muse.ai" || host.ends_with(".muse.ai"))
        && ((path.starts_with("/c/") && path.len() > 3)
          || (path.starts_with("/chat/") && path.len() > 6)
          || (path.starts_with("/hatch/") && path.len() > 7));
    }
    if provider_id.is_cue() {
      return (host == "cue.im"
        || host.ends_with(".cue.im")
        || host == "manus.im"
        || host.ends_with(".manus.im"))
        && ((path.starts_with("/app/") && path.len() > 5)
          || (path.starts_with("/task/") && path.len() > 6)
          || (path.starts_with("/chat/") && path.len() > 6));
    }
    if provider_id.is_xiaodou() {
      return (host == "doubao.com" || host.ends_with(".doubao.com"))
        && path.starts_with("/chat/")
        && path.len() > 6;
    }
    if provider_id.is_dot() {
      return (host == "chatgpt.com" || host.ends_with(".chatgpt.com"))
        && ((path.starts_with("/dots/") && path.len() > 6)
          || (path.starts_with("/c/") && path.len() > 3));
    }
    false
  }

  fn decide_direct_desktop_turn(
    locked: &InnerState,
    user_text: &str,
    turn_kind: DirectDesktopTurnKind,
  ) -> DirectDesktopDecision {
    let remote_hosts = Self::collect_online_remote_control_hosts(locked);
    direct_desktop_turn_decision(user_text, &remote_hosts, turn_kind)
  }

  pub(super) fn build_muse_direct_prompt(messages: &[GroupChatMessage], latest_user_content: &str) -> Option<String> {
    let history: Vec<String> = messages
      .iter()
      .rev()
      .filter(|m| m.status == GroupReplyStatus::Done && !m.content.trim().is_empty())
      .take(6)
      .collect::<Vec<_>>()
      .into_iter()
      .rev()
      .map(|m| {
        let speaker = if m.role == "user" { "用户" } else { "助手" };
        let snippet = m.content.trim().chars().take(600).collect::<String>();
        format!("{}: {}", speaker, crate::context_guard::data(&snippet))
      })
      .collect();
    if history.is_empty() {
      None
    } else {
      Some(format!(
        "{}\n【同话题近期参考】\n{}\n\n用户最新问题：{}",
        crate::context_guard::BOUNDARY,
        history.join("\n"),
        latest_user_content
      ))
    }
  }

  pub async fn refresh_lightweight_account_status(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    emit_notice: bool,
  ) -> Result<ManagerSnapshot, String> {
    self.refresh_status_inner(app, key, emit_notice, false).await
  }

  // Recheck imported accounts without activating a tab, reading a thread or pushing auth.
  #[cfg(desktop)]
  pub(super) fn schedule_pending_auth_scan(self: &Arc<Self>, app: &AppHandle) {
    let mgr = Arc::clone(self);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let Ok(_guard) = mgr.pending_auth_scan.try_lock() else { return };
      let (keys, dir) = {
        let locked = mgr.inner.lock().await;
        if !team_accounts::locked_actor(&locked).is_admin() { return; }
        let keys = locked.store.accounts.iter().enumerate().filter(|(_, a)| Self::pending_candidate(a))
          .map(|(i,a)| (i, AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() }))
          .collect::<Vec<_>>();
        (keys, locked.app_data_dir.clone())
      };
      // Only numeric slots and bounded categories. Never persist provider responses.
      let mut results = Vec::new();
      for (i,key) in keys {
        let result = tokio::time::timeout(std::time::Duration::from_secs(35),
          mgr.refresh_status_inner(&app, key.clone(), false, true)).await;
        let status = match &result {
          Err(_) => "timeout",
          Ok(Err(reason)) => match reason.as_str() {
            "未取得设备授权" => "device_auth_required",
            "登录已失效" => "login_required",
            "请求受限" => "rate_limit",
            "未识别平台回执" => "unrecognized",
            "平台未确认" => "unconfirmed",
            "账号正在使用或状态已改变" => "skipped",
            _ => "check_error",
          },
          Ok(Ok(_)) => "confirmed",
        };
        results.push(format!("{} {} {}", now_ms(), i+1, status));
        let _ = std::fs::write(dir.join("last-login-check.txt"), results.join("\n"));
      }
    });
  }

  pub(super) fn pending_candidate(a: &AccountRecord) -> bool {
    a.auth_state == AuthState::Unknown && a.auth_updated_at_ms > 0
      && (a.provider_id.is_muse() || (a.provider_id.is_dot() && a.lightweight_chat))
  }

  async fn confirm_pending(&self, app: &AppHandle, key: &AccountKey, revision: (u64, u64))
      -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      if !team_accounts::locked_actor(&locked).is_admin() { return Err("身份已改变".into()); }
      let i = locked.store.accounts.iter().position(|a| a.provider_id == key.provider_id &&
        a.uuid == key.uuid && Self::pending_candidate(a) && (a.created_at_ms, a.auth_updated_at_ms) == revision)
        .ok_or_else(|| "账号状态已改变".to_string())?;
      let a = &mut locked.store.accounts[i];
      a.auth_state = AuthState::Authenticated;
      a.auth_updated_at_ms = now_ms();
      if locked.persist_metadata().is_err() {
        let a = &mut locked.store.accounts[i];
        a.auth_state = AuthState::Unknown;
        a.auth_updated_at_ms = revision.1;
        return Err("无法保存核验状态".into());
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  async fn refresh_status_inner(
    self: &Arc<Self>, app: &AppHandle, key: AccountKey, emit_notice: bool, pending: bool,
  ) -> Result<ManagerSnapshot, String> {
    let (proxy_url, profile_dir, bound_thread_url, revision) = {
      let locked = self.inner.lock().await;
      let acc = locked
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
        .ok_or_else(|| "未找到对应的账号记录".to_string())?
        .clone();
      if pending && (!Self::pending_candidate(&acc) || !team_accounts::locked_actor(&locked).is_admin()
        || locked.active_slot.as_ref().is_some_and(|s| s.account_key == key)
        || locked.in_flight_protocol_muse.contains_key(&key)) {
        return Err("账号正在使用或状态已改变".into());
      }
      let bound_thread_url = if pending { None } else { locked
        .store
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
            && c.account_uuid == key.uuid
        })
        .and_then(|c| c.thread_url.clone()) };
      (
        Self::resolve_account_effective_proxy(&locked.store, &acc)?,
        locked.app_data_dir.join("profiles").join(&key.uuid),
        bound_thread_url, (acc.created_at_ms, acc.auth_updated_at_ms),
      )
    };
    let cookie_header = self
      .read_protocol_cookie_header_for_key(app, &key)
      .await
      .unwrap_or_default();

    if key.provider_id.is_hark() {
      match crate::protocol_hark::fetch_account_status(proxy_url.as_ref(), &cookie_header).await {
        crate::protocol_client::ProtocolOutcome::Ok(st) => {
          let resolved_id = st.email.or(st.name);
          let _ = self
            .apply_detected_metadata(
              app,
              key.clone(),
              0,
              resolved_id,
              None,
              None,
              st.quota_text,
              st.quota_percent,
              st.quota_detail,
            )
            .await;
          #[cfg(target_os = "macos")]
          self.refresh_account_cookie_expiry(app, key.clone(), emit_notice).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some("已同步 Hark 轻量协议状态与额度".to_string());
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          self.apply_logged_out_state(app, key, 0).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(msg);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(err) => {
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(err);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } => Ok(self.get_snapshot().await),
      }
    } else if key.provider_id.is_muse() {
      match crate::protocol_muse::fetch_account_status(proxy_url.as_ref(), &cookie_header).await {
        crate::protocol_client::ProtocolOutcome::Ok(st) => {
          if pending {
            return self.confirm_pending(app, &key, revision).await;
          }
          let _ = self
            .apply_detected_metadata(
              app,
              key.clone(),
              0,
              None,
              None,
              None,
              st.quota_text,
              st.quota_percent,
              st.quota_detail,
            )
            .await;
          #[cfg(target_os = "macos")]
          self.refresh_account_cookie_expiry(app, key.clone(), emit_notice).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some("已同步 Muse 轻量协议状态与额度".to_string());
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          if pending {
            return Err(if msg.starts_with("缺少") { "未取得设备授权" }
              else if msg.contains("过期") { "登录已失效" } else { "未识别平台回执" }.into());
          }
          self.apply_logged_out_state(app, key, 0).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(msg);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(err) => {
          if pending {
            return Err(if err.contains("429") { "请求受限" } else { "平台未确认" }.into());
          }
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(err);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } if pending => Err("平台未确认".into()),
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } => Ok(self.get_snapshot().await),
      }
    } else if key.provider_id.is_xiaodou() {
      match crate::protocol_xiaodou::fetch_account_status(proxy_url.as_ref(), &cookie_header).await {
        crate::protocol_client::ProtocolOutcome::Ok(st) => {
          let resolved_id = st.name.or(st.mobile);
          let _ = self
            .apply_detected_metadata(
              app,
              key.clone(),
              0,
              resolved_id,
              None,
              st.avatar_url,
              st.quota_text,
              st.quota_percent,
              st.quota_detail,
            )
            .await;
          #[cfg(target_os = "macos")]
          self.refresh_account_cookie_expiry(app, key.clone(), emit_notice).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some("已同步小豆协议状态与额度".to_string());
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          self.apply_logged_out_state(app, key, 0).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(msg);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(err) => {
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(err);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } => Ok(self.get_snapshot().await),
      }
    } else if key.provider_id.is_dot() {
      match crate::protocol_dot::resolve_session_info(
        &profile_dir,
        proxy_url.as_ref(),
        &cookie_header,
      )
      .await
      {
        crate::protocol_client::ProtocolOutcome::Ok(st) => {
          if pending {
            // Cached profile metadata is not evidence of a live login.
            let live = crate::protocol_dot::fetch_dot_quota(proxy_url.as_ref(), &st).await;
            if live.remaining_percent.is_none() { return Err("尚未收到在线额度回执".into()); }
            return self.confirm_pending(app, &key, revision).await;
          }
          let (dot_avatar, dot_quota) = tokio::join!(
            crate::protocol_dot::fetch_dot_avatar_data_url(
              proxy_url.as_ref(),
              &st,
              bound_thread_url.as_deref(),
            ),
            crate::protocol_dot::fetch_dot_quota(proxy_url.as_ref(), &st),
          );
          let resolved_id = st.email.or(st.display_name);
          let _ = self
            .apply_detected_metadata(
              app,
              key.clone(),
              0,
              resolved_id,
              None,
              dot_avatar.or(st.avatar_url),
              dot_quota.summary,
              dot_quota.remaining_percent,
              dot_quota.detail,
            )
            .await;
          #[cfg(target_os = "macos")]
          self.refresh_account_cookie_expiry(app, key.clone(), emit_notice).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some("已同步 ChatGPT Dot 协议状态与额度信息".to_string());
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          if pending { return Err("登录尚未确认".into()); }
          self.apply_logged_out_state(app, key, 0).await;
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(msg);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(err) => {
          if pending { return Err("平台未确认".into()); }
          let mut locked = self.inner.lock().await;
          if emit_notice {
            locked.notice = Some(err);
          }
          let snap = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snap);
          Ok(snap)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } if pending => Err("平台未确认".into()),
        crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } => Ok(self.get_snapshot().await),
      }
    } else {
      self.refresh_cue_account_status(app, &key.uuid).await
    }
  }

  pub async fn set_account_lightweight_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    enabled: bool,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    if !provider_id.is_hark() && !provider_id.is_muse() && !provider_id.is_xiaodou() && !provider_id.is_dot() {
      return Err("仅 Hark、Muse 与小豆账号支持切换模式".to_string());
    }
    if provider_id.is_dot() && !enabled {
      return Err("Dot 仅支持原生协议模式".to_string());
    }
    if provider_id.is_xiaodou() && !enabled && !cfg!(desktop) {
      return Err("小豆网页模式仅支持桌面端".to_string());
    }
    let key = AccountKey {
      provider_id: provider_id.clone(),
      uuid: uuid.clone(),
    };
    let (is_active, is_authed, snap) = {
      let mut locked = self.inner.lock().await;
      let idx = locked
        .store
        .accounts
        .iter()
        .position(|a| a.provider_id == provider_id && a.uuid == uuid)
        .ok_or_else(|| "未找到对应的账号记录".to_string())?;
      let changed = locked.store.accounts[idx].lightweight_chat != enabled;
      let mut store_dirty = false;
      if changed {
        locked.store.accounts[idx].lightweight_chat = enabled;
        store_dirty = true;
      }
      let is_active = locked
        .active_slot
        .as_ref()
        .is_some_and(|s| s.account_key == key);
      let is_authed = locked.store.accounts[idx].auth_state == AuthState::Authenticated;
      let alias = locked.store.accounts[idx].alias.clone();
      if enabled {
        #[cfg(desktop)]
        {
          if let Some(entry) = locked.warm_pool.remove(&key) {
            if let Some(wv) = app.get_webview(&entry.webview_label) {
              if let Ok(cur_url) = wv.url() {
                if Self::is_direct_thread_url(&provider_id, cur_url.as_str()) {
                  let url_str = cur_url.to_string();
                  if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
                    c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &provider_id
                      && c.account_uuid == uuid
                  }) {
                    if chat.thread_url.as_deref() != Some(url_str.as_str()) {
                      chat.thread_url = Some(url_str);
                      store_dirty = true;
                    }
                  } else {
                    locked.store.cue_direct_chats.push(CueDirectChatRecord {
                      provider_id: Some(provider_id.clone()),
                      account_uuid: uuid.clone(),
                      thread_url: Some(url_str),
                      last_remote_event_id: None,
                      active_topic_id: None,
                      active_topic_title: None,
                      archived_topics: Vec::new(),
                      messages: Vec::new(),
                    });
                    store_dirty = true;
                  }
                }
              }
            }
            Self::close_warm_entry(app, entry);
          }
          if is_active {
            Self::apply_desktop_layout_locked(app, &locked);
          }
        }
        locked.pending_open_urls.remove(&key);
        if changed {
          locked.notice = Some(format!("已为「{}」开启原生轻量单聊，已释放网页视图", alias));
        }
      } else {
        if provider_id.is_dot() && locked.dot_browser_waiting_uuid.as_deref() == Some(uuid.as_str()) {
          locked.dot_browser_waiting_uuid = None;
          locked.dot_oauth_authorize_url = None;
        }
        if let Some(thread_url) = locked
          .store
          .cue_direct_chats
          .iter()
          .find(|c| {
            c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &provider_id
              && c.account_uuid == uuid
          })
          .and_then(|c| c.thread_url.clone())
          .filter(|tu| Self::is_direct_thread_url(&provider_id, tu))
        {
          locked.pending_open_urls.insert(key.clone(), thread_url);
        }
        if changed {
          locked.notice = Some(format!("已将「{}」切换回网页端模式", alias));
        }
      }
      if store_dirty {
        locked.persist_metadata()?;
      }
      let snap = Self::snapshot_from_locked(&locked);
      (is_active, is_authed, snap)
    };
    if provider_id.is_dot() && !enabled {
      self.cancel_pending_dot_oauth_for_uuid(&uuid);
    }
    self.emit_snapshot(app, &snap);
    if !enabled && is_active {
      return self.switch_account_internal(app, key, true).await;
    }
    if enabled && (!is_authed || provider_id.is_dot() || provider_id.is_xiaodou()) {
      let _ = self.refresh_lightweight_account_status(app, key, false).await;
      return Ok(self.get_snapshot().await);
    }
    Ok(snap)
  }

  pub async fn batch_set_lightweight_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    enabled: bool,
  ) -> Result<ManagerSnapshot, String> {
    let (changed_count, need_switch_key, snap) = {
      let mut locked = self.inner.lock().await;
      let mut target_keys: Vec<(ProviderId, String)> = Vec::new();
      let mut changed_count = 0usize;
      for acc in &mut locked.store.accounts {
        if !acc.provider_id.is_muse() && !acc.provider_id.is_hark() {
          continue;
        }
        target_keys.push((acc.provider_id.clone(), acc.uuid.clone()));
        if acc.lightweight_chat != enabled {
          acc.lightweight_chat = enabled;
          changed_count += 1;
        }
      }
      if enabled {
        for (provider_id, uuid) in &target_keys {
          let key = AccountKey {
            provider_id: provider_id.clone(),
            uuid: uuid.clone(),
          };
          locked.pending_open_urls.remove(&key);
          #[cfg(desktop)]
          if let Some(entry) = locked.warm_pool.remove(&key) {
            if let Some(wv) = app.get_webview(&entry.webview_label) {
              if let Ok(cur_url) = wv.url() {
                if Self::is_direct_thread_url(provider_id, cur_url.as_str()) {
                  let url_str = cur_url.to_string();
                  if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
                    c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == provider_id
                      && c.account_uuid == *uuid
                  }) {
                    chat.thread_url = Some(url_str);
                  } else {
                    locked.store.cue_direct_chats.push(CueDirectChatRecord {
                      provider_id: Some(provider_id.clone()),
                      account_uuid: uuid.clone(),
                      thread_url: Some(url_str),
                      last_remote_event_id: None,
                      active_topic_id: None,
                      active_topic_title: None,
                      archived_topics: Vec::new(),
                      messages: Vec::new(),
                    });
                  }
                }
              }
            }
            Self::close_warm_entry(app, entry);
          }
        }
        #[cfg(desktop)]
        Self::apply_desktop_layout_locked(app, &locked);
      } else {
        for (provider_id, uuid) in &target_keys {
          let key = AccountKey {
            provider_id: provider_id.clone(),
            uuid: uuid.clone(),
          };
          if let Some(thread_url) = locked
            .store
            .cue_direct_chats
            .iter()
            .find(|c| {
              c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == provider_id
                && c.account_uuid == *uuid
            })
            .and_then(|c| c.thread_url.clone())
            .filter(|tu| Self::is_direct_thread_url(provider_id, tu))
          {
            locked.pending_open_urls.insert(key, thread_url);
          }
        }
      }
      if changed_count > 0 {
        locked.notice = Some(if enabled {
          format!("已将 {changed_count} 个账号切换为原生轻量模式")
        } else {
          format!("已将 {changed_count} 个账号切回网页端模式")
        });
        locked.persist_metadata()?;
        self.mark_store_dirty();
      } else {
        locked.notice = Some("当前没有需要切换的账号".to_string());
      }
      let need_switch_key = if !enabled {
        locked
          .active_slot
          .as_ref()
          .map(|s| s.account_key.clone())
          .filter(|k| k.provider_id.is_muse() || k.provider_id.is_hark())
      } else {
        None
      };
      (changed_count, need_switch_key, Self::snapshot_from_locked(&locked))
    };
    self.emit_snapshot(app, &snap);
    if let Some(active_key) = need_switch_key {
      if changed_count > 0 {
        return self.switch_account_internal(app, active_key, true).await;
      }
    }
    Ok(snap)
  }

  async fn direct_receipt_still_current(
    &self,
    key: &AccountKey,
    msg_id: &str,
    incoming: Option<&crate::storage::ChatReceiptBinding>,
  ) -> bool {
    let Some(incoming) = incoming else {
      return true;
    };
    let locked = self.inner.lock().await;
    let current = locked
      .store
      .cue_direct_chats
      .iter()
      .find(|chat| {
        chat.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
          && chat.account_uuid == key.uuid
      })
      .and_then(|chat| {
        chat
          .messages
          .iter()
          .find(|message| message.id == msg_id)
          .or_else(|| {
            chat.archived_topics.iter().find_map(|topic| {
              topic.messages.iter().find(|message| message.id == msg_id)
            })
          })
      })
      .and_then(|message| message.task.as_ref().and_then(|task| task.receipt_binding.as_ref()));
    current.is_some_and(|current| incoming.can_update(current))
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_direct_reply(
    self: &Arc<Self>,
    app: &AppHandle,
    provider_id: &ProviderId,
    account_uuid: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content: Option<String>,
    error: Option<Option<String>>,
    media: Option<Vec<GroupMediaAttachment>>,
    thread_url: Option<String>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
  ) {
    self
      .update_direct_reply_inner(
        app,
        provider_id,
        account_uuid,
        msg_id,
        status,
        content,
        error,
        media,
        thread_url,
        pending_approval,
        persist,
        None,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn update_direct_reply_for_receipt(
    self: &Arc<Self>,
    app: &AppHandle,
    provider_id: &ProviderId,
    account_uuid: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content: Option<String>,
    error: Option<Option<String>>,
    media: Option<Vec<GroupMediaAttachment>>,
    thread_url: Option<String>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) {
    self
      .update_direct_reply_inner(
        app,
        provider_id,
        account_uuid,
        msg_id,
        status,
        content,
        error,
        media,
        thread_url,
        pending_approval,
        persist,
        receipt_binding,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  async fn update_direct_reply_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    provider_id: &ProviderId,
    account_uuid: &str,
    msg_id: &str,
    status: GroupReplyStatus,
    content: Option<String>,
    error: Option<Option<String>>,
    media: Option<Vec<GroupMediaAttachment>>,
    thread_url: Option<String>,
    pending_approval: Option<Option<DirectApprovalRequest>>,
    persist: bool,
    receipt_binding: Option<&crate::storage::ChatReceiptBinding>,
  ) {
    let (snap, notify_info) = {
      let mut locked = self.inner.lock().await;
      let display_alias = locked
        .store
        .accounts
        .iter()
        .find(|a| &a.provider_id == provider_id && a.uuid == account_uuid)
        .map(|a| a.alias.clone())
        .or_else(|| {
          locked
            .store
            .external_agents
            .iter()
            .find(|e| provider_id.is_external() && e.id == account_uuid)
            .map(|e| e.name.clone())
        })
        .unwrap_or_else(|| {
          if crate::storage::is_local_brain_channel_key(&AccountKey {
            provider_id: provider_id.clone(),
            uuid: account_uuid.to_string(),
          }) {
            local_brain_display_name().to_string()
          } else {
            account_uuid.chars().take(6).collect()
          }
        });
      let provider_label = resolve_provider(provider_id)
        .map(|s| s.info.short_name)
        .unwrap_or_else(|| {
          if provider_id.is_external() {
            "外部 Agent".to_string()
          } else {
            provider_id.as_str().to_string()
          }
        });
      let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
        c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == provider_id
          && c.account_uuid == account_uuid
      }) else {
        return;
      };
      let new_thread_url = thread_url.filter(|s| !s.trim().is_empty());
      let crate::storage::CueDirectChatRecord {
        messages: active_messages,
        archived_topics,
        thread_url: active_thread_url,
        ..
      } = chat;
      let (msg, owner_thread_url): (&mut GroupChatMessage, &mut Option<String>) =
        if active_messages.iter().any(|m| m.id == msg_id) {
          let Some(m) = active_messages.iter_mut().find(|m| m.id == msg_id) else {
            return;
          };
          (m, active_thread_url)
        } else {
          let Some(topic) = archived_topics
            .iter_mut()
            .find(|t| t.messages.iter().any(|m| m.id == msg_id))
          else {
            return;
          };
          let crate::storage::DirectChatTopic {
            messages: topic_messages,
            thread_url: topic_thread_url,
            ..
          } = topic;
          let Some(m) = topic_messages.iter_mut().find(|m| m.id == msg_id) else {
            return;
          };
          (m, topic_thread_url)
        };
      if let Some(incoming) = receipt_binding {
        let current = msg.task.as_ref().and_then(|task| task.receipt_binding.as_ref());
        if !current.is_some_and(|current| incoming.can_update(current)) {
          return;
        }
      }
      let text_only = !persist && msg.status == GroupReplyStatus::Streaming && status == msg.status
        && !msg.content.trim().is_empty() && content.as_ref().is_some_and(|text| !text.trim().is_empty())
        && error.is_none() && media.is_none() && pending_approval.is_none()
        && new_thread_url.is_none() && msg.note_actions.is_empty();
      if let Some(tu) = new_thread_url {
        *owner_thread_url = Some(tu);
      }
      let prev_status = msg.status;
      msg.status = status;
      msg.stage_label = match status {
        GroupReplyStatus::Sending => Some("思考中…".to_string()),
        GroupReplyStatus::Streaming => Some("输入中…".to_string()),
        GroupReplyStatus::WaitingApproval => Some("等待授权…".to_string()),
        _ => None,
      };
      if let Some(txt) = content {
        msg.content = txt;
      }
      if let Some(err_opt) = error {
        msg.error = err_opt;
      }
      if let Some(items) = media {
        msg.media = items;
      }
      if let Some(ap_opt) = pending_approval {
        msg.pending_approval = ap_opt;
      }
      let has_content = !msg.content.trim().is_empty() || !msg.media.is_empty();
      let notify_info = if prev_status != GroupReplyStatus::Done
        && status == GroupReplyStatus::Done
        && msg.role == "assistant"
        && has_content
      {
        let preview = Self::format_notification_preview(
          &msg.content, !msg.media.is_empty(), self.ui_english.load(Ordering::Relaxed),
        );
        Some((format!("{provider_label} · {display_alias}"), preview))
      } else {
        None
      };
      let proposal = if persist { decisions::from_reply(msg, None, &display_alias) } else { None };
      let msg_id_copy = msg.id.clone();
      let stream_text = text_only.then(|| msg.content.clone());
      let thread_url_copy = owner_thread_url.clone();
      let need_snapshot_for_terminal = persist
        && matches!(
          status,
          GroupReplyStatus::Done
            | GroupReplyStatus::Error
            | GroupReplyStatus::NeedsAuth
            | GroupReplyStatus::WaitingApproval
        );
      let sync_candidate = if need_snapshot_for_terminal || status == GroupReplyStatus::Streaming {
        Some(Self::sanitize_sync_message_for_event(msg))
      } else {
        None
      };
      let direct_sync_item = if need_snapshot_for_terminal {
        locked.last_direct_stream_push_ms.remove(&msg_id_copy);
        sync_candidate.map(|m| (m, thread_url_copy, true))
      } else if status == GroupReplyStatus::Streaming
        && locked.store.settings.webdav.provider == CloudSyncProvider::SelfHosted
        && locked.store.settings.webdav.auto_sync_enabled
        && locked.store.settings.webdav.sync_realtime_enabled
        && locked.store.settings.computer_use.allow_remote_control
        && crate::extensions::is_remote_control_sync_allowed(&locked.store.settings.webdav.url)
      {
        let now = now_ms();
        let last_ts = locked
          .last_direct_stream_push_ms
          .get(&msg_id_copy)
          .copied()
          .unwrap_or(0);
        if prev_status != GroupReplyStatus::Streaming || now.saturating_sub(last_ts) >= 1500 {
          if let Some(m) = sync_candidate {
            locked.last_direct_stream_push_ms.insert(msg_id_copy, now);
            Some((m, thread_url_copy, false))
          } else {
            None
          }
        } else {
          None
        }
      } else {
        None
      };
      if persist {
        let captured = decisions::capture(&mut locked, proposal);
        if let Err(error) = locked.persist_message(msg_id) {
          if captured { locked.store.decisions.pop(); }
          let target = format!("{}:{account_uuid}", provider_id.as_str());
          if let Some(message) = Self::find_message_mut_locked(&mut locked.store, "direct", &target, msg_id) {
            message.status = GroupReplyStatus::Error;
            message.error = Some(error.clone());
          }
          locked.notice = Some(error);
          let snapshot = Self::snapshot_from_locked(&locked);
          drop(locked);
          self.emit_snapshot(app, &snapshot);
          return;
        }
      }
      if let Some((sync_msg, tid, with_media)) = direct_sync_item {
        if persist {
          self.mark_store_dirty();
        }
        let media_dir = if with_media {
          Some(locked.app_data_dir.clone())
        } else {
          None
        };
        Self::spawn_self_hosted_event_push_with_media(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          media_dir,
          "direct_message_upsert",
          format!("{}:{}:{}", provider_id.as_str(), account_uuid, sync_msg.id),
          crate::self_hosted_sync::SyncEventPayload::DirectMessageUpsert {
            provider_id: provider_id.clone(),
            account_uuid: account_uuid.to_string(),
            thread_url: tid,
            message: sync_msg,
          },
        );
      }
      if let Some(text) = stream_text {
        let key = format!("direct:{}:{account_uuid}", provider_id.as_str());
        if Self::emit_stream_text(app, &key, msg_id, &text) {
          return;
        }
      }
      (Self::snapshot_from_locked(&locked), notify_info)
    };
    self.emit_snapshot(app, &snap);
    if let Some((title, body)) = notify_info {
      self
        .notify_ai_reply(
          app,
          "direct",
          title,
          body,
          Some(provider_id.as_str().to_string()),
          Some(account_uuid.to_string()),
          None,
        )
        .await;
    }
  }

  pub async fn send_cue_direct_message(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_uuid: &str,
    raw_content: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.send_direct_message(app, "cue", raw_uuid, raw_content, None, None).await
  }

  pub async fn send_direct_message(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    raw_content: &str,
    attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
    knowledge_context: Option<String>,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    if !provider_id.is_cue()
      && !provider_id.is_hark()
      && !provider_id.is_muse()
      && !provider_id.is_xiaodou()
      && !provider_id.is_dot()
      && !provider_id.is_external()
    {
      return Err("该服务暂不支持原生协议单聊".to_string());
    }
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let content = raw_content.trim().chars().take(60000).collect::<String>();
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
    if content.is_empty() && atts.is_empty() {
      return Err("请输入要发送的消息内容".to_string());
    }

    let key = AccountKey {
      provider_id: provider_id.clone(),
      uuid: uuid.clone(),
    };
    if provider_id.is_external() {
      // R2-03: non-admin team members may not trigger LocalCli /
      // computer-use agents in direct chat either.
      if !self.team_actor_is_admin().await {
        let is_exec = {
          let locked = self.inner.lock().await;
          locked
            .store
            .external_agents
            .iter()
            .any(|e| e.account_key() == key && e.is_execution_agent())
        };
        if is_exec {
          return Err(
            "成员不能触发本地 CLI / 电脑操控智能体，请联系管理员".to_string(),
          );
        }
      }
      let pre_remote_sync = {
        let locked = self.inner.lock().await;
        locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == key)
          .and_then(|ext| Self::resolve_remote_target_for_external(&locked, ext))
          .map(|_| locked.store.settings.webdav.url.clone())
      };
      if let Some(sync_url) = pre_remote_sync {
        crate::extensions::verify_remote_control_sync_access(app, &sync_url).await?;
      }
    }
    let (remote_target_device_id, proxy_url, timezone, external_agent, brain_targets, bound_thread_url, last_remote_event_id, context_prompt, user_msg_id, assistant_msg_id, snap) = {
      let mut locked = self.inner.lock().await;
      let (alias, proxy_url, timezone, external_agent, brain_targets, active_cue_agent, remote_target_dev) = if provider_id.is_external() {
        let (alias, ext_opt, target_dev, brain_targets) =
          Self::prepare_direct_external_or_brain_send(&locked, &key)?;
        if let Some(ref target_id) = target_dev {
          let w = &locked.store.settings.webdav;
          if w.provider != CloudSyncProvider::SelfHosted
            || !w.auto_sync_enabled
            || w.auth_token.trim().is_empty()
            || !locked.self_hosted_sync_status.connected
          {
            return Err("请先登录并连接自建实时同步，再向远程电脑发送指令".to_string());
          }
          if !crate::extensions::is_remote_control_sync_allowed(&w.url) {
            return Err("自建同步服务不支持远程指令控制电脑，请使用官方 Pro 同步服务".to_string());
          }
          let now_check = now_ms();
          let Some(host) = locked.remote_hosts.get(target_id) else {
            return Err("目标电脑当前离线，请确认电脑端叠号已启动并连接同步".to_string());
          };
          if now_check.saturating_sub(host.last_seen_ms) > 120_000 {
            return Err("目标电脑心跳已超时，请确认电脑端叠号保持运行".to_string());
          }
          if !host.remote_control_enabled {
            return Err("目标电脑尚未在设置中开启「允许远程控制」".to_string());
          }
          if atts.iter().any(|a| {
            a.local_path
              .as_deref()
              .is_some_and(|p| !p.trim().is_empty())
          }) {
            return Err("远程控电脑任务暂不支持纯本地路径附件，请重新选择 50MB 以内的文件发送".to_string());
          }
          let total_b64: usize = atts.iter().map(|a| a.data_base64.len()).sum();
          if total_b64 > 1_200_000 {
            return Err("远程控电脑单次附件请控制在 900KB 以内".to_string());
          }
        }
        (alias, None, None, ext_opt, brain_targets, None, target_dev)
      } else {
        let spec = resolve_provider(&provider_id)
          .ok_or_else(|| "未找到对应的服务配置".to_string())?;
        let acc = locked
          .store
          .accounts
          .iter()
          .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
          .ok_or_else(|| format!("未找到对应的 {} 账号", spec.info.short_name))?
          .clone();
        if acc.auth_state != AuthState::Authenticated {
          return Err(format!("请先完成该 {} 账号的登录授权", spec.info.short_name));
        }
        let proxy_url = Self::resolve_account_effective_proxy(&locked.store, &acc)?;
        let timezone = acc.timezone.clone().or_else(|| {
          acc.proxy_pool_id.as_deref().and_then(|pid| {
            locked
              .store
              .proxy_pools
              .iter()
              .find(|p| p.id == pid)
              .and_then(|p| p.timezone.clone())
          })
        });
        let cue_prof = if key.provider_id.is_cue() {
          acc.active_cue_agent_uid
            .as_deref()
            .and_then(|aid| acc.cue_agents.iter().find(|p| p.agent_uid == aid))
            .or_else(|| acc.cue_agents.first())
            .cloned()
        } else {
          None
        };
        (acc.alias, proxy_url, timezone, None, Vec::new(), cue_prof, None)
      };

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
      #[cfg(desktop)]
      let cached_attach_note = if key.provider_id.allows_desktop_control() && !user_media.is_empty() {
        Self::format_cached_attachment_paths(
          &locked.app_data_dir,
          &user_media,
          locked.store.settings.computer_use.enabled,
        )
      } else {
        None
      };
      let now = now_ms();
      let user_msg_id = Uuid::new_v4().hyphenated().to_string();
      let user_msg = GroupChatMessage {
        id: user_msg_id.clone(),
        role: "user".to_string(),
        sender: None,
        sender_name: "我".to_string(),
        content: content.clone(),
        created_at_ms: now,
        status: GroupReplyStatus::Done,
        targets: vec![key.clone()],
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: user_media,
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      };
      let assistant_id = Uuid::new_v4().hyphenated().to_string();
      let assistant_msg = GroupChatMessage {
        id: assistant_id.clone(),
        role: "assistant".to_string(),
        sender: Some(key.clone()),
        sender_name: alias,
        content: String::new(),
        created_at_ms: now.saturating_add(1),
        status: GroupReplyStatus::Sending,
        targets: Vec::new(),
        error: None,
        stage_label: Some(if remote_target_dev.is_some() {
          "已发送至远程电脑执行…".to_string()
        } else {
          "思考中…".to_string()
        }),
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      };

      let pos = locked
        .store
        .cue_direct_chats
        .iter()
        .position(|c| {
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
            && c.account_uuid == uuid
        })
        .unwrap_or_else(|| {
          locked.store.cue_direct_chats.push(CueDirectChatRecord {
            provider_id: if key.provider_id.is_cue() {
              None
            } else {
              Some(key.provider_id.clone())
            },
            account_uuid: uuid.clone(),
            thread_url: None,
            last_remote_event_id: None,
            active_topic_id: None,
            active_topic_title: None,
            archived_topics: Vec::new(),
            messages: Vec::new(),
          });
          locked.store.cue_direct_chats.len() - 1
        });
      if key.provider_id.is_cue() {
        if let Some(ref prof) = active_cue_agent {
          let chat_ref = &mut locked.store.cue_direct_chats[pos];
          let role_topic_id = format!("cue-agent-{}", prof.agent_uid);
          let topic_mismatch = chat_ref
            .active_topic_id
            .as_deref()
            .is_some_and(|id| id.starts_with("cue-agent-") && id != role_topic_id);
          if topic_mismatch {
            Self::bind_cue_chat_to_role(chat_ref, prof);
          }
          if chat_ref.thread_url.is_none() && !prof.session_uid.is_empty() {
            chat_ref.thread_url = Some(format!("https://cue.im/chat/{}", prof.session_uid));
          }
          if chat_ref.active_topic_id.is_none() {
            chat_ref.active_topic_id = Some(format!("cue-agent-{}", prof.agent_uid));
            chat_ref.active_topic_title = Some(prof.name.clone());
          }
        }
      }
      let bound_thread = locked.store.cue_direct_chats[pos].thread_url.clone();
      let last_remote_event_id = locked.store.cue_direct_chats[pos].last_remote_event_id.clone();
      let mut ctx_prompt = if key.provider_id.is_muse() || key.provider_id.is_external() {
        let base_p = if content.is_empty() && !atts.is_empty() {
          "请查看并处理我上传的附件。"
        } else {
          content.as_str()
        };
        Self::build_muse_direct_prompt(&locked.store.cue_direct_chats[pos].messages, base_p)
          .or_else(|| {
            if content.is_empty() && !atts.is_empty() {
              Some(base_p.to_string())
            } else {
              None
            }
          })
      } else if key.provider_id.is_cue() {
        active_cue_agent
          .as_ref()
          .and_then(|prof| Self::format_cue_role_prompt(prof, &content))
      } else {
        None
      };
      // Retrieved snippets belong to this turn only. Do not persist them in
      // messages or forward them to a remote device or fallback account.
      let director_id = locked.store.settings.computer_use.local_brain_agent_id.as_deref()
        .filter(|s| !s.is_empty()).unwrap_or_else(|| crate::storage::local_brain_channel_uuid());
      let local_director = key.provider_id.as_str() == "api" && key.uuid == director_id
        && remote_target_dev.is_none() && brain_targets.is_empty()
        && external_agent.as_ref().is_some_and(|e| e.id == key.uuid)
        && super::team_accounts::locked_actor(&locked).can_administer();
      if local_director {
        if let Some(context) = knowledge_context.filter(|v| !v.is_empty()) {
          let snippets = crate::context_guard::reference("本轮知识检索", &context.chars().take(3000).collect::<String>());
          let user = ctx_prompt.take().unwrap_or_else(|| content.clone());
          ctx_prompt = Some(format!("{}\n{snippets}\n\n【当前问题】\n{user}", crate::context_guard::BOUNDARY));
        }
      } else if locked.store.settings.ai_note_access_enabled
        && remote_target_dev.is_none() && brain_targets.is_empty()
        && super::team_accounts::locked_actor(&locked).can_administer()
        && crate::context_guard::note_request(&content, false) {
        let note_prefix = note_agent::build_note_index_prompt(&locked.store.notes);
        let base_user = ctx_prompt.take().unwrap_or_else(|| {
          if content.is_empty() && !atts.is_empty() {
            "请查看并处理我上传的附件。".to_string()
          } else {
            content.clone()
          }
        });
        ctx_prompt = Some(format!("{note_prefix}\n\n{base_user}"));
      }
      if !key.provider_id.is_external() && key.provider_id.allows_desktop_control() {
        let chat_key = format!("direct:{}:{}", key.provider_id.as_str(), uuid);
        let desktop_decision = Self::decide_direct_desktop_turn(&locked, &content, DirectDesktopTurnKind::NewUser);
        if desktop_decision.reset_session {
          crate::desktop_tools::reset_chat_desktop_session(&chat_key);
        }
        if desktop_decision.include_tools {
          if let Some(cu_prefix) = Self::build_context_desktop_prompt(&locked, &assistant_id) {
            let base_user = ctx_prompt.take().unwrap_or_else(|| {
              if content.is_empty() && !atts.is_empty() {
                "请查看并处理我上传的附件。".to_string()
              } else {
                content.clone()
              }
            });
            ctx_prompt = Some(format!("{cu_prefix}\n\n{base_user}"));
          }
        }
      }
      #[cfg(desktop)]
      if let Some(ref attach_note) = cached_attach_note {
        let base_user = ctx_prompt.take().unwrap_or_else(|| {
          if content.is_empty() && !atts.is_empty() {
            "请查看并处理我上传的附件。".to_string()
          } else {
            content.clone()
          }
        });
        ctx_prompt = Some(format!("{base_user}\n\n{attach_note}"));
      }
      let sync_user_msg = Self::sanitize_sync_message_for_event(&user_msg);
      let msgs = &mut locked.store.cue_direct_chats[pos].messages;
      msgs.push(user_msg);
      msgs.push(assistant_msg);
      if let Err(error) = locked.persist_metadata() {
        let messages = &mut locked.store.cue_direct_chats[pos].messages;
        messages.truncate(messages.len() - 2);
        return Err(error);
      }
      if let Some(ref target_dev_id) = remote_target_dev {
        let local_dev_id = locked.store.settings.webdav.sync_device_id.clone();
        Self::spawn_self_hosted_event_push(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          "remote_task_dispatch",
          format!("{}:{}:{}", target_dev_id, key.provider_id.as_str(), assistant_id),
          crate::self_hosted_sync::SyncEventPayload::RemoteTaskDispatch {
            target_device_id: target_dev_id.clone(),
            source_device_id: local_dev_id,
            provider_id: key.provider_id.clone(),
            account_uuid: uuid.clone(),
            user_msg_id: user_msg_id.clone(),
            assistant_msg_id: assistant_id.clone(),
            content: content.clone(),
            attachments: atts.clone(),
            created_at_ms: now,
          },
        );
      } else {
        Self::spawn_self_hosted_event_push_with_media(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          Some(locked.app_data_dir.clone()),
          "direct_message_upsert",
          format!("{}:{}:{}", key.provider_id.as_str(), uuid, sync_user_msg.id),
          crate::self_hosted_sync::SyncEventPayload::DirectMessageUpsert {
            provider_id: key.provider_id.clone(),
            account_uuid: uuid.clone(),
            thread_url: bound_thread.clone(),
            message: sync_user_msg,
          },
        );
      }
      let snap = Self::snapshot_from_locked(&locked);
      (remote_target_dev, proxy_url, timezone, external_agent, brain_targets, bound_thread, last_remote_event_id, ctx_prompt, user_msg_id, assistant_id, snap)
    };
    if key.provider_id.is_cue() {
      self.cancel_group_cue_watcher_for_account(&key.uuid);
    } else if key.provider_id.is_dot() {
      self.cancel_dot_watchers_for_account(&key.uuid);
    }
    self.emit_snapshot(app, &snap);
    if remote_target_device_id.is_none() {
      self.dispatch_direct_turn_with_brain_targets(
        app,
        key,
        proxy_url,
        timezone,
        external_agent,
        brain_targets,
        content,
        atts,
        bound_thread_url,
        last_remote_event_id,
        context_prompt,
        Some(user_msg_id),
        assistant_msg_id,
        true,
        None,
      );
    }

    Ok(snap)
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) fn dispatch_direct_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    external_agent: Option<ExternalAgentRecord>,
    content: String,
    attachments: Vec<crate::protocol_client::DirectUploadAttachment>,
    bound_thread_url: Option<String>,
    last_remote_event_id: Option<String>,
    context_prompt: Option<String>,
    user_msg_id: Option<String>,
    assistant_msg_id: String,
    allow_read_followup: bool,
  ) {
    self.dispatch_direct_turn_with_brain_targets(
      app,
      key,
      proxy_url,
      timezone,
      external_agent,
      Vec::new(),
      content,
      attachments,
      bound_thread_url,
      last_remote_event_id,
      context_prompt,
      user_msg_id,
      assistant_msg_id,
      allow_read_followup,
      None,
    );
  }

  #[allow(clippy::too_many_arguments)]
  async fn execute_external_target_once(
    mgr: &Arc<Self>,
    #[cfg_attr(not(desktop), allow(unused_variables))] app_handle: &AppHandle,
    #[cfg_attr(not(desktop), allow(unused_variables))] channel_key: &AccountKey,
    #[cfg_attr(not(desktop), allow(unused_variables))] assistant_msg_id: &str,
    ext: &ExternalAgentRecord,
    prompt_to_send: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
    prog_tx: tokio::sync::mpsc::UnboundedSender<String>,
  ) -> Result<String, String> {
    #[cfg_attr(not(desktop), allow(unused_variables))]
    let (cu_settings, mcp_servers) = {
      let guard = mgr.inner.lock().await;
      (
        guard.store.settings.computer_use.clone(),
        guard.store.settings.mcp_servers.clone(),
      )
    };
    match ext.kind {
      ExternalAgentKind::OpenaiApi => {
        #[cfg(desktop)]
        {
          let include_desktop_tools = ext.enable_computer_use && cu_settings.enabled;
          let has_enabled_mcp = mcp_servers.iter().any(|s| s.enabled);
          if include_desktop_tools || has_enabled_mcp {
            let app_prog_ev = app_handle.clone();
            let ext_name_ev = ext.name.clone();
            let prog_tx_loop = prog_tx.clone();
            let mgr_ap = Arc::clone(mgr);
            let app_ap = app_handle.clone();
            let pid_ap = channel_key.provider_id.clone();
            let uuid_ap = channel_key.uuid.clone();
            let mid_ap = assistant_msg_id.to_string();
            let loop_sys = if include_desktop_tools {
              "你是运行在多智能体管理台中的直连单聊助手，可使用桌面工具协助用户操作电脑，并用清晰结构化的中文回复结果。"
            } else {
              "你是运行在多智能体管理台中的直连单聊助手，可直接调用已接入的 MCP 扩展工具协助用户完成任务，并用清晰结构化的中文回复结果。"
            };
            let loop_res = crate::group_transport::execute_openai_computer_use_loop(
              ext,
              loop_sys,
              prompt_to_send,
              attachments,
              &cu_settings,
              &mcp_servers,
              include_desktop_tools,
              move |step, max_steps, action, partial| {
                let _ = tauri::Emitter::emit(
                  &app_prog_ev,
                  "desktop-control-progress",
                  crate::desktop_tools::DesktopControlProgress {
                    active: true,
                    step,
                    max_steps,
                    action,
                    target_name: ext_name_ev.clone(),
                  },
                );
                if !partial.trim().is_empty() {
                  let _ = prog_tx_loop.send(partial);
                }
              },
              move |req| {
                let mgr_in = Arc::clone(&mgr_ap);
                let app_in = app_ap.clone();
                let pid_in = pid_ap.clone();
                let uuid_in = uuid_ap.clone();
                let mid_in = mid_ap.clone();
                Box::pin(async move {
                  let rx = crate::desktop_tools::register_approval_waiter(
                    req.approval_id.clone(),
                  );
                  mgr_in
                    .update_direct_reply(
                      &app_in,
                      &pid_in,
                      &uuid_in,
                      &mid_in,
                      GroupReplyStatus::WaitingApproval,
                      None,
                      Some(None),
                      None,
                      None,
                      Some(Some(req)),
                      true,
                    )
                    .await;
                  Ok(rx.await.unwrap_or_else(|_| "deny".to_string()))
                })
              },
            )
            .await;
            let _ = tauri::Emitter::emit(
              app_handle,
              "desktop-control-progress",
              crate::desktop_tools::DesktopControlProgress {
                active: false,
                step: 0,
                max_steps: 0,
                action: String::new(),
                target_name: String::new(),
              },
            );
            return loop_res;
          }
        }
        #[cfg(not(desktop))]
        let _ = (&cu_settings, &mcp_servers);
        crate::group_transport::execute_openai_api_turn_with_attachments(
          ext,
          "你是运行在多智能体管理台中的直连单聊助手，请使用清晰结构化的中文或用户语言直接回复。",
          prompt_to_send,
          attachments,
          move |partial| {
            let _ = prog_tx.send(partial);
          },
        )
        .await
      }
      ExternalAgentKind::LocalCli => {
        #[cfg(desktop)]
        {
          let cli_prompt = if let Some(doc_block) =
            crate::doc_extract::format_extracted_documents_block(attachments)
          {
            if prompt_to_send.trim().is_empty() {
              doc_block
            } else {
              format!("{prompt_to_send}\n\n{doc_block}")
            }
          } else {
            prompt_to_send.to_string()
          };
          crate::group_transport::execute_local_cli_turn(ext, &cli_prompt, move |partial| {
            let _ = prog_tx.send(partial);
          })
          .await
        }
        #[cfg(not(desktop))]
        {
          let _ = &prog_tx;
          Err("移动端暂不支持执行本地 CLI 成员".to_string())
        }
      }
    }
  }

  #[allow(clippy::too_many_arguments)]
  async fn execute_protocol_target_once(
    mgr: &Arc<Self>,
    app_handle: &AppHandle,
    target_key: &AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    prompt_to_send: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
    bound_thread_url: Option<&str>,
    last_remote_event_id: Option<&str>,
    muse_side_title: &str,
    prog_tx: tokio::sync::mpsc::UnboundedSender<String>,
    approval_root_msg_id: Option<&str>,
  ) -> DirectOutcomeData {
    let dot_profile_dir = {
      let locked = mgr.inner.lock().await;
      locked.app_data_dir.join("profiles").join(&target_key.uuid)
    };
    let cookie_header = match mgr
      .read_protocol_cookie_header_for_key(app_handle, target_key)
      .await
    {
      Ok(c) => c,
      Err(hint) => {
        if target_key.provider_id.is_dot()
          && crate::protocol_dot::has_oauth_credentials(&dot_profile_dir)
        {
          String::new()
        } else {
          return DirectOutcomeData::Protocol {
            target_key: target_key.clone(),
            proxy_url,
            timezone,
            cookie_header: String::new(),
            outcome: crate::protocol_client::ProtocolOutcome::NeedsAuth(hint),
          };
        }
      }
    };
    let has_dot_auth = target_key.provider_id.is_dot()
      && (crate::protocol_dot::has_oauth_credentials(&dot_profile_dir)
        || crate::protocol_dot::has_dot_auth_cookie(&cookie_header));
    if cookie_header.trim().is_empty() && !has_dot_auth {
      return DirectOutcomeData::Protocol {
        target_key: target_key.clone(),
        proxy_url,
        timezone,
        cookie_header: String::new(),
        outcome: crate::protocol_client::ProtocolOutcome::NeedsAuth(
          "未检测到该账号的有效登录状态，请先完成登录".to_string(),
        ),
      };
    }

    let doc_block_opt = crate::doc_extract::format_extracted_documents_block(attachments);
    let effective_prompt_owned: String;
    let prompt_for_proto: &str = if let Some(doc_block) = doc_block_opt {
      effective_prompt_owned = if prompt_to_send.trim().is_empty() {
        doc_block
      } else {
        format!("{prompt_to_send}\n\n{doc_block}")
      };
      &effective_prompt_owned
    } else {
      prompt_to_send
    };

    let _muse_turn = mgr.lock_muse_turn(target_key).await;
    let initial_outcome = if target_key.provider_id.is_hark() {
      crate::protocol_hark::send_and_poll_reply(
        proxy_url.as_ref(),
        &cookie_header,
        timezone.as_deref(),
        prompt_for_proto,
        attachments,
        bound_thread_url,
        Some(prog_tx.clone()),
        None,
      )
      .await
    } else if target_key.provider_id.is_muse() {
      mgr.send_muse_side_chat_with_tracking(
        target_key, muse_side_title, proxy_url.as_ref(), &cookie_header,
        prompt_for_proto, attachments, Some(prog_tx.clone()), None,
      ).await
    } else if target_key.provider_id.is_xiaodou() {
      let clear_ctx = {
        let mut locked = mgr.inner.lock().await;
        locked.xiaodou_pending_clear.remove(target_key)
      };
      crate::protocol_xiaodou::send_and_stream_reply(
        proxy_url.as_ref(),
        &cookie_header,
        prompt_for_proto,
        clear_ctx,
        Some(prog_tx.clone()),
        None,
      )
      .await
    } else if target_key.provider_id.is_dot() {
      match crate::protocol_dot::send_and_stream_reply_with_meta(
        &dot_profile_dir,
        proxy_url.as_ref(),
        &cookie_header,
        prompt_for_proto,
        bound_thread_url,
        Some(prog_tx.clone()),
        None,
        false,
      )
      .await
      {
        crate::protocol_client::ProtocolOutcome::Ok(res) => {
          crate::protocol_client::ProtocolOutcome::Ok(res.reply)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(m) => {
          crate::protocol_client::ProtocolOutcome::NeedsAuth(m)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(m) => {
          crate::protocol_client::ProtocolOutcome::FallbackWebView(m)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        } => crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        },
      }
    } else {
      match crate::protocol_cue::send_and_stream_reply_with_meta(
        proxy_url.as_ref(),
        &cookie_header,
        timezone.as_deref(),
        prompt_for_proto,
        bound_thread_url,
        last_remote_event_id,
        Some(prog_tx.clone()),
        None,
      )
      .await
      {
        crate::protocol_client::ProtocolOutcome::Ok(res) => {
          crate::protocol_client::ProtocolOutcome::Ok(res.reply)
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(m) => {
          crate::protocol_client::ProtocolOutcome::NeedsAuth(m)
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(m) => {
          crate::protocol_client::ProtocolOutcome::FallbackWebView(m)
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        } => crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        },
      }
    };
    let scoped_approval_context = {
      let locked = mgr.inner.lock().await;
      approval_root_msg_id
        .and_then(|msg_id| {
          super::approval::approval_context_for_direct_message_locked(&locked, target_key, msg_id)
        })
        .or_else(|| super::approval::hold_context_if_scoped_work_locked(&locked, target_key))
    };
    let outcome = auto_resolve_protocol_approvals(
      &target_key.provider_id,
      proxy_url.as_ref(),
      &cookie_header,
      bound_thread_url,
      &mgr.auto_approve,
      true,
      initial_outcome,
      Some(prog_tx),
      scoped_approval_context
        .as_ref()
        .map(|context| (mgr.as_ref(), context)),
    )
    .await;
    DirectOutcomeData::Protocol {
      target_key: target_key.clone(),
      proxy_url,
      timezone,
      cookie_header,
      outcome,
    }
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) fn dispatch_direct_turn_with_brain_targets(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    external_agent: Option<ExternalAgentRecord>,
    brain_targets: Vec<ResolvedBrainTarget>,
    content: String,
    attachments: Vec<crate::protocol_client::DirectUploadAttachment>,
    bound_thread_url: Option<String>,
    last_remote_event_id: Option<String>,
    context_prompt: Option<String>,
    user_msg_id: Option<String>,
    assistant_msg_id: String,
    allow_read_followup: bool,
    daily_origin: Option<(String, u64)>,
  ) {
    self.dispatch_direct_turn_with_brain_targets_inner(
      app,
      key,
      proxy_url,
      timezone,
      external_agent,
      brain_targets,
      content,
      attachments,
      bound_thread_url,
      last_remote_event_id,
      context_prompt,
      user_msg_id,
      assistant_msg_id,
      allow_read_followup,
      daily_origin,
      false,
    );
  }

  #[allow(clippy::too_many_arguments)]
  fn dispatch_direct_turn_with_brain_targets_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    proxy_url: Option<Url>,
    timezone: Option<String>,
    external_agent: Option<ExternalAgentRecord>,
    brain_targets: Vec<ResolvedBrainTarget>,
    content: String,
    attachments: Vec<crate::protocol_client::DirectUploadAttachment>,
    bound_thread_url: Option<String>,
    last_remote_event_id: Option<String>,
    context_prompt: Option<String>,
    user_msg_id: Option<String>,
    assistant_msg_id: String,
    allow_read_followup: bool,
    daily_origin: Option<(String, u64)>,
    direct_desktop_retry: bool,
  ) {
    let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel::<()>();
    {
      if let Ok(mut map) = self.direct_inflight_cancels.lock() {
        map.insert((key.provider_id.clone(), key.uuid.clone(), assistant_msg_id.clone()), cancel_tx);
      }
    }

    let mgr = Arc::clone(self);
    let app_handle = app.clone();
    let orig_content = content.clone();
    let daily = key.provider_id.is_muse() && business_report::is_daily(&content) && context_prompt.is_none();
    let ops_prompt = key.provider_id.is_muse() && super::ops_schedule::is_ops_prompt(&content);
    let identity_prompt = key.provider_id.is_muse() && business_report::is_identity_request(&content);
    let daily_started = daily_origin.as_ref().map(|(_, at)| *at).unwrap_or_else(now_ms);
    tauri::async_runtime::spawn(async move {
      let cancel_key = (key.provider_id.clone(), key.uuid.clone(), assistant_msg_id.clone());
      let receipt_binding = {
        let locked = mgr.inner.lock().await;
        locked
          .store
          .cue_direct_chats
          .iter()
          .find(|chat| {
            chat.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
              && chat.account_uuid == key.uuid
          })
          .and_then(|chat| {
            chat
              .messages
              .iter()
              .find(|message| message.id == assistant_msg_id)
              .or_else(|| {
                chat.archived_topics.iter().find_map(|topic| {
                  topic.messages.iter().find(|message| message.id == assistant_msg_id)
                })
              })
          })
          .and_then(|message| message.task.as_ref().and_then(|task| task.receipt_binding.clone()))
      };
      let resolved_targets = if !brain_targets.is_empty() {
        brain_targets
      } else if external_agent.is_none() && crate::storage::is_local_brain_channel_key(&key) {
        let locked = mgr.inner.lock().await;
        Self::resolve_local_brain_targets(&locked.store)
      } else {
        Vec::new()
      };

      let muse_side_title = if key.provider_id.is_muse() || !resolved_targets.is_empty() {
        let locked = mgr.inner.lock().await;
        let first = locked.store.cue_direct_chats.iter().find(|c|
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id && c.account_uuid == key.uuid
        ).and_then(|c| {
          if c.messages.iter().any(|m|m.id==assistant_msg_id) {
            c.messages.first()
          } else {
            c.archived_topics.iter().find(|t|t.messages.iter().any(|m|m.id==assistant_msg_id))
              .and_then(|t|t.messages.first())
          }
        });
        let topic = daily_origin.as_ref().filter(|_| daily).map(|(id, _)| id.as_str())
          .or_else(|| first.map(|m| m.id.as_str())).unwrap_or(&assistant_msg_id);
        let scope = if key.provider_id.is_muse() { "折光单聊" } else { crate::protocol_muse::BRAIN_SIDE_CHAT_TITLE };
        format!("{scope} · {topic}")
      } else { String::new() };
      if !resolved_targets.is_empty() {
        let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let mgr_prog = Arc::clone(&mgr);
        let app_prog = app_handle.clone();
        let pid_prog = key.provider_id.clone();
        let uuid_prog = key.uuid.clone();
        let mid_prog = assistant_msg_id.clone();
        let fwd_handle = tauri::async_runtime::spawn(async move {
          let mut last_emit = std::time::Instant::now()
            .checked_sub(std::time::Duration::from_secs(1))
            .unwrap_or_else(std::time::Instant::now);
          let mut latest_text: Option<String> = None;
          while let Some(partial) = prog_rx.recv().await {
            latest_text = Some(partial);
            if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
              if let Some(txt) = latest_text.take() {
                last_emit = std::time::Instant::now();
                mgr_prog
                  .update_direct_reply(
                    &app_prog,
                    &pid_prog,
                    &uuid_prog,
                    &mid_prog,
                    GroupReplyStatus::Streaming,
                    Some(txt),
                    None,
                    None,
                    None,
                    None,
                    false,
                  )
                  .await;
              }
            }
          }
          if let Some(txt) = latest_text {
            mgr_prog
              .update_direct_reply(
                &app_prog,
                &pid_prog,
                &uuid_prog,
                &mid_prog,
                GroupReplyStatus::Streaming,
                Some(txt),
                None,
                None,
                None,
                None,
                false,
              )
              .await;
          }
        });

        let base_prompt = context_prompt.clone().unwrap_or_else(|| content.clone());
        let turn_kind = if user_msg_id.is_none() && direct_desktop_tool_followup(&base_prompt) {
          DirectDesktopTurnKind::ToolFollowup
        } else if direct_desktop_retry {
          DirectDesktopTurnKind::Retry
        } else {
          DirectDesktopTurnKind::NewUser
        };
        let (desktop_decision, cu_prefix_for_proto) = {
          let locked = mgr.inner.lock().await;
          let decision = Self::decide_direct_desktop_turn(&locked, &content, turn_kind);
          let prefix = if decision.include_tools {
            Self::build_context_desktop_prompt(&locked, &assistant_msg_id)
          } else {
            None
          };
          (decision, prefix)
        };
        let brain_chat_key = format!("direct:{}:{}", key.provider_id.as_str(), key.uuid);
        if desktop_decision.reset_session {
          crate::desktop_tools::reset_chat_desktop_session(&brain_chat_key);
        }
        let mut final_data: Option<DirectOutcomeData> = None;
        let total_targets = resolved_targets.len();
        let outcome_opt = tokio::select! {
          _ = &mut cancel_rx => {
            crate::desktop_tools::trigger_emergency_stop();
            None
          }
          res = async {
            for (idx, target) in resolved_targets.into_iter().enumerate() {
              let has_next = idx + 1 < total_targets;
              let attempt_data = match target {
                ResolvedBrainTarget::External(ext) => {
                  let r = Self::execute_external_target_once(
                    &mgr,
                    &app_handle,
                    &key,
                    &assistant_msg_id,
                    &ext,
                    &base_prompt,
                    &attachments,
                    prog_tx.clone(),
                  )
                  .await;
                  DirectOutcomeData::External {
                    external_agent: ext,
                    result: r,
                  }
                }
                ResolvedBrainTarget::Protocol {
                  account,
                  proxy_url: t_proxy,
                  timezone: t_tz,
                } => {
                  let t_key = AccountKey {
                    provider_id: account.provider_id.clone(),
                    uuid: account.uuid.clone(),
                  };
                  let proto_prompt = if let Some(prefix) = cu_prefix_for_proto.as_ref()
                    .filter(|_| t_key.provider_id.allows_desktop_control())
                  {
                    if base_prompt.contains(prefix.as_str()) {
                      base_prompt.clone()
                    } else {
                      format!("{prefix}\n\n{base_prompt}")
                    }
                  } else {
                    base_prompt.clone()
                  };
                  let use_bound = if t_key.provider_id.is_hark()
                    || t_key.provider_id.is_cue()
                    || t_key.provider_id.is_dot()
                  {
                    bound_thread_url.as_deref()
                  } else {
                    None
                  };
                  Self::execute_protocol_target_once(
                    &mgr,
                    &app_handle,
                    &t_key,
                    t_proxy,
                    t_tz,
                    &proto_prompt,
                    &attachments,
                    use_bound,
                    None,
                    &muse_side_title,
                    prog_tx.clone(),
                    user_msg_id.as_deref(),
                  )
                  .await
                }
              };

              let retry_next = match &attempt_data {
                DirectOutcomeData::External { result: Ok(_), .. } => false,
                DirectOutcomeData::External { result: Err(_), .. } => has_next,
                DirectOutcomeData::Protocol { outcome, .. } => match outcome {
                  crate::protocol_client::ProtocolOutcome::Ok(_)
                  | crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } => false,
                  crate::protocol_client::ProtocolOutcome::NeedsAuth(_)
                  | crate::protocol_client::ProtocolOutcome::FallbackWebView(_) => has_next,
                },
              };
              final_data = Some(attempt_data);
              if !retry_next {
                break;
              }
            }
            final_data
          } => res,
        };
        drop(prog_tx);
        if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
          map.remove(&cancel_key);
        }
        let Some(chosen) = outcome_opt else {
          fwd_handle.abort();
          let _ = mgr.finalize_cancelled_direct_reply(&app_handle, &key, &assistant_msg_id).await;
          return;
        };
        let _ = fwd_handle.await;

        match chosen {
          DirectOutcomeData::External { external_agent: ext, result } => {
            match result {
              Ok(final_text) => {
                let (clean_text, media) = mgr
                  .process_reply_text_and_media(
                    final_text,
                    Vec::new(),
                    &key.provider_id,
                    None,
                    "",
                  )
                  .await;
                let final_reply_copy = clean_text.clone();
                mgr
                  .update_direct_reply(
                    &app_handle,
                    &key.provider_id,
                    &key.uuid,
                    &assistant_msg_id,
                    GroupReplyStatus::Done,
                    Some(clean_text),
                    Some(None),
                    if media.is_empty() { None } else { Some(media) },
                    None,
                    Some(None),
                    true,
                  )
                  .await;
                mgr
                  .handle_direct_reply_note_actions(
                    &app_handle,
                    &key,
                    &None,
                    &None,
                    &Some(ext),
                    &orig_content,
                    &assistant_msg_id,
                    &final_reply_copy,
                    allow_read_followup,
                  )
                  .await;
              }
              Err(err) => {
                mgr
                  .update_direct_reply(
                    &app_handle,
                    &key.provider_id,
                    &key.uuid,
                    &assistant_msg_id,
                    GroupReplyStatus::Error,
                    None,
                    Some(Some(err)),
                    None,
                    None,
                    Some(None),
                    true,
                  )
                  .await;
              }
            }
          }
          DirectOutcomeData::Protocol {
            target_key,
            proxy_url: t_proxy,
            timezone: t_tz,
            cookie_header,
            outcome,
            ..
          } => match outcome {
            crate::protocol_client::ProtocolOutcome::Ok(mut reply) => {
              let (clean_text, cached_media) = mgr
                .process_reply_text_and_media(
                  std::mem::take(&mut reply.text),
                  reply.media,
                  &target_key.provider_id,
                  t_proxy.as_ref(),
                  &cookie_header,
                )
                .await;
              reply.text = clean_text;
              let media = if cached_media.is_empty() {
                None
              } else {
                Some(cached_media)
              };
              let final_reply_copy = reply.text.clone();
              mgr
                .update_direct_reply(
                  &app_handle,
                  &key.provider_id,
                  &key.uuid,
                  &assistant_msg_id,
                  GroupReplyStatus::Done,
                  Some(reply.text),
                  Some(None),
                  media,
                  reply.thread_url,
                  Some(None),
                  true,
                )
                .await;
              // The local director's channel key can differ from the answering account.
              let has_desktop_actions =
                !crate::desktop_tools::parse_desktop_action_blocks(&target_key.provider_id, &final_reply_copy).is_empty();
              mgr
                .handle_direct_reply_note_actions(
                  &app_handle,
                  &key,
                  &t_proxy,
                  &t_tz,
                  &None,
                  &orig_content,
                  &assistant_msg_id,
                  &final_reply_copy,
                  allow_read_followup && !has_desktop_actions,
                )
                .await;
              if has_desktop_actions {
                mgr
                  .handle_direct_reply_desktop_actions(
                    &app_handle,
                    &key,
                    &t_proxy,
                    &t_tz,
                    &orig_content,
                    &assistant_msg_id,
                    &final_reply_copy,
                  )
                  .await;
              }
            }
            crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
              mgr.invalidate_windows_protocol_cookie_cache(&base_account_key(&target_key));
              mgr
                .update_direct_reply(
                  &app_handle,
                  &key.provider_id,
                  &key.uuid,
                  &assistant_msg_id,
                  GroupReplyStatus::NeedsAuth,
                  None,
                  Some(Some(msg)),
                  None,
                  None,
                  Some(None),
                  true,
                )
                .await;
            }
            crate::protocol_client::ProtocolOutcome::NeedsApproval {
              partial_text,
              thread_url,
              approval,
            } => {
              let partial_opt = if partial_text.trim().is_empty() {
                None
              } else {
                Some(partial_text)
              };
              mgr
                .update_direct_reply(
                  &app_handle,
                  &key.provider_id,
                  &key.uuid,
                  &assistant_msg_id,
                  GroupReplyStatus::WaitingApproval,
                  partial_opt,
                  Some(None),
                  None,
                  thread_url,
                  Some(Some(approval)),
                  true,
                )
                .await;
            }
            crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) => {
              mgr
                .update_direct_reply(
                  &app_handle,
                  &key.provider_id,
                  &key.uuid,
                  &assistant_msg_id,
                  GroupReplyStatus::Error,
                  None,
                  Some(Some(msg)),
                  None,
                  None,
                  Some(None),
                  true,
                )
                .await;
            }
          },
        }
        return;
      }

      if let Some(ext) = external_agent {
        let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let mgr_prog = Arc::clone(&mgr);
        let app_prog = app_handle.clone();
        let pid_prog = key.provider_id.clone();
        let uuid_prog = key.uuid.clone();
        let mid_prog = assistant_msg_id.clone();
        let fwd_handle = tauri::async_runtime::spawn(async move {
          while let Some(partial) = prog_rx.recv().await {
            mgr_prog
              .update_direct_reply(
                &app_prog,
                &pid_prog,
                &uuid_prog,
                &mid_prog,
                GroupReplyStatus::Streaming,
                Some(partial),
                None,
                None,
                None,
                None,
                false,
              )
              .await;
          }
        });

        let prompt_to_send = context_prompt.unwrap_or(content);
        let ext_res = tokio::select! {
          _ = &mut cancel_rx => {
            crate::desktop_tools::trigger_emergency_stop();
            None
          }
          res = Self::execute_external_target_once(
            &mgr,
            &app_handle,
            &key,
            &assistant_msg_id,
            &ext,
            &prompt_to_send,
            &attachments,
            prog_tx.clone(),
          ) => Some(res),
        };
        drop(prog_tx);
        if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
          map.remove(&cancel_key);
        }
        if ext_res.is_none() {
          fwd_handle.abort();
          let _ = mgr.finalize_cancelled_direct_reply(&app_handle, &key, &assistant_msg_id).await;
          return;
        }
        let _ = fwd_handle.await;
        match ext_res.unwrap() {
          Ok(final_text) => {
            let (clean_text, media) = mgr
              .process_reply_text_and_media(
                final_text,
                Vec::new(),
                &key.provider_id,
                proxy_url.as_ref(),
                "",
              )
              .await;
            let final_reply_copy = clean_text.clone();
            mgr
              .update_direct_reply(
                &app_handle,
                &key.provider_id,
                &key.uuid,
                &assistant_msg_id,
                GroupReplyStatus::Done,
                Some(clean_text),
                Some(None),
                if media.is_empty() { None } else { Some(media) },
                None,
                Some(None),
                true,
              )
              .await;
            mgr
              .handle_direct_reply_note_actions(
                &app_handle,
                &key,
                &proxy_url,
                &timezone,
                &Some(ext),
                &orig_content,
                &assistant_msg_id,
                &final_reply_copy,
                allow_read_followup,
              )
              .await;
          }
          Err(err_msg) => {
            mgr
              .update_direct_reply(
                &app_handle,
                &key.provider_id,
                &key.uuid,
                &assistant_msg_id,
                GroupReplyStatus::Error,
                None,
                Some(Some(err_msg)),
                None,
                None,
                Some(None),
                true,
              )
              .await;
          }
        }
        return;
      }

      let dot_profile_dir = {
        let locked = mgr.inner.lock().await;
        locked.app_data_dir.join("profiles").join(&key.uuid)
      };
      let cookie_header = mgr
        .read_protocol_cookie_header_for_key(&app_handle, &key)
        .await
        .unwrap_or_default();
      let has_dot_auth = key.provider_id.is_dot()
        && (crate::protocol_dot::has_oauth_credentials(&dot_profile_dir)
          || crate::protocol_dot::has_dot_auth_cookie(&cookie_header));
      let missing_auth = if key.provider_id.is_dot() {
        !has_dot_auth
      } else {
        cookie_header.trim().is_empty()
          || (key.provider_id.is_cue()
            && crate::protocol_cue::extract_cue_token(&cookie_header).is_none())
          || (key.provider_id.is_xiaodou()
            && crate::protocol_xiaodou::extract_xiaodou_session(&cookie_header).is_none())
      };
      if missing_auth {
        if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
          map.remove(&cancel_key);
        }
        let hint = if key.provider_id.is_cue() {
          "缺少 Cue 登录凭据，请重新授权".to_string()
        } else if key.provider_id.is_dot() {
          "请点击「打开系统浏览器登录」完成 OpenAI 授权".to_string()
        } else if key.provider_id.is_xiaodou() {
          "缺少小豆（豆包）登录 Cookie，请切回网页登录或导入 Cookie".to_string()
        } else {
          "未读取到登录 Cookie，请切回网页端刷新或重新登录".to_string()
        };
        mgr
          .update_direct_reply(
            &app_handle,
            &key.provider_id,
            &key.uuid,
            &assistant_msg_id,
            GroupReplyStatus::NeedsAuth,
            None,
            Some(Some(hint)),
            None,
            None,
            Some(None),
            true,
          )
          .await;
        return;
      }

      let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
      let mgr_prog = Arc::clone(&mgr);
      let app_prog = app_handle.clone();
      let pid_prog = key.provider_id.clone();
      let uuid_prog = key.uuid.clone();
      let mid_prog = assistant_msg_id.clone();
      let fwd_handle = tauri::async_runtime::spawn(async move {
        let mut last_emit = std::time::Instant::now()
          .checked_sub(std::time::Duration::from_secs(1))
          .unwrap_or_else(std::time::Instant::now);
        let mut latest_text: Option<String> = None;
        while let Some(partial) = prog_rx.recv().await {
          latest_text = Some(partial);
          if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
            if let Some(txt) = latest_text.take() {
              last_emit = std::time::Instant::now();
              mgr_prog
                .update_direct_reply(
                  &app_prog,
                  &pid_prog,
                  &uuid_prog,
                  &mid_prog,
                  GroupReplyStatus::Streaming,
                  Some(txt),
                  None,
                  None,
                  None,
                  None,
                  false,
                )
                .await;
            }
          }
        }
        if let Some(txt) = latest_text {
          mgr_prog
            .update_direct_reply(
              &app_prog,
              &pid_prog,
              &uuid_prog,
              &mid_prog,
              GroupReplyStatus::Streaming,
              Some(txt),
              None,
              None,
              None,
              None,
              false,
            )
            .await;
        }
      });

      let mut cue_meta: Option<(Option<String>, Option<String>, Option<String>)> = None;
      let mut dot_pending = false;
      let mut dot_followup_meta: Option<crate::protocol_dot::DotFollowupMeta> = None;
      let outcome_opt = tokio::select! {
        _ = &mut cancel_rx => None,
        res = async {
          let _muse_turn = mgr.lock_muse_turn(&key).await;
          let initial_outcome = if key.provider_id.is_hark() {
            let hark_prompt = context_prompt.as_deref().unwrap_or(&content);
            crate::protocol_hark::send_and_poll_reply(
              proxy_url.as_ref(),
              &cookie_header,
              timezone.as_deref(),
              hark_prompt,
              &attachments,
              bound_thread_url.as_deref(),
              Some(prog_tx.clone()),
              None,
            )
            .await
          } else if key.provider_id.is_muse() {
            let prompt_to_send = context_prompt.as_deref().unwrap_or(&content);
            super::muse_own_api_takeover::note_muse_submit_attempt(
              &assistant_msg_id,
              &key.uuid,
              &orig_content,
            );
            mgr
              .send_muse_side_chat_with_tracking(
                &key,
                &muse_side_title,
                proxy_url.as_ref(),
                &cookie_header,
                prompt_to_send,
                &attachments,
                // Do not expose provisional rows before checking the 02 receipt.
                ((!daily || content == business_report::PROMPT) && !ops_prompt).then(|| prog_tx.clone()),
                None,
              )
              .await
          } else if key.provider_id.is_xiaodou() {
            let clear_ctx = {
              let mut locked = mgr.inner.lock().await;
              locked.xiaodou_pending_clear.remove(&key)
            };
            let xd_prompt = context_prompt.as_deref().unwrap_or(&content);
            crate::protocol_xiaodou::send_and_stream_reply(
              proxy_url.as_ref(),
              &cookie_header,
              xd_prompt,
              clear_ctx,
              Some(prog_tx.clone()),
              None,
            )
            .await
          } else if key.provider_id.is_dot() {
            let dot_prompt = context_prompt.as_deref().unwrap_or(&content);
            match crate::protocol_dot::send_and_stream_retaining_receipt(
              &dot_profile_dir,
              proxy_url.as_ref(),
              &cookie_header,
              dot_prompt,
              bound_thread_url.as_deref(),
              Some(prog_tx.clone()),
              None,
              false,
            )
            .await
            {
              crate::protocol_client::ProtocolOutcome::Ok(res) => {
                dot_pending = !res.complete && res.followup_meta.is_some();
                dot_followup_meta = res.followup_meta;
                crate::protocol_client::ProtocolOutcome::Ok(res.reply)
              }
              crate::protocol_client::ProtocolOutcome::NeedsAuth(m) => {
                crate::protocol_client::ProtocolOutcome::NeedsAuth(m)
              }
              crate::protocol_client::ProtocolOutcome::FallbackWebView(m) => {
                crate::protocol_client::ProtocolOutcome::FallbackWebView(m)
              }
              crate::protocol_client::ProtocolOutcome::NeedsApproval {
                partial_text,
                thread_url,
                approval,
              } => crate::protocol_client::ProtocolOutcome::NeedsApproval {
                partial_text,
                thread_url,
                approval,
              },
            }
          } else {
            let cue_prompt = context_prompt.as_deref().unwrap_or(&content);
            match crate::protocol_cue::send_and_stream_reply_with_meta(
              proxy_url.as_ref(),
              &cookie_header,
              timezone.as_deref(),
              cue_prompt,
              bound_thread_url.as_deref(),
              last_remote_event_id.as_deref(),
              Some(prog_tx.clone()),
              None,
            )
            .await
            {
              crate::protocol_client::ProtocolOutcome::Ok(res) => {
                cue_meta = Some((res.last_event_id, res.user_remote_id, res.assistant_remote_id));
                crate::protocol_client::ProtocolOutcome::Ok(res.reply)
              }
              crate::protocol_client::ProtocolOutcome::NeedsAuth(m) => {
                crate::protocol_client::ProtocolOutcome::NeedsAuth(m)
              }
              crate::protocol_client::ProtocolOutcome::FallbackWebView(m) => {
                crate::protocol_client::ProtocolOutcome::FallbackWebView(m)
              }
              crate::protocol_client::ProtocolOutcome::NeedsApproval {
                partial_text,
                thread_url,
                approval,
              } => crate::protocol_client::ProtocolOutcome::NeedsApproval {
                partial_text,
                thread_url,
                approval,
              },
            }
          };
          if daily || ops_prompt { return initial_outcome; }
          let scoped_approval_context = {
            let locked = mgr.inner.lock().await;
            user_msg_id
              .as_deref()
              .and_then(|msg_id| {
                super::approval::approval_context_for_direct_message_locked(&locked, &key, msg_id)
              })
              .or_else(|| super::approval::hold_context_if_scoped_work_locked(&locked, &key))
          };
          auto_resolve_protocol_approvals(
            &key.provider_id,
            proxy_url.as_ref(),
            &cookie_header,
            bound_thread_url.as_deref(),
            &mgr.auto_approve,
            true,
            initial_outcome,
            Some(prog_tx),
            scoped_approval_context
              .as_ref()
              .map(|context| (mgr.as_ref(), context)),
          )
          .await
        } => Some(res),
      };

      if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
        map.remove(&cancel_key);
      }
      if outcome_opt.is_none() {
        fwd_handle.abort();
        let _ = mgr.finalize_cancelled_direct_reply(&app_handle, &key, &assistant_msg_id).await;
        return;
      }
      let _ = fwd_handle.await;

      if daily {
        // Daily ingestion never follows model-supplied actions, downloads or approvals.
        let (status,text,error) = match outcome_opt.unwrap() {
          crate::protocol_client::ProtocolOutcome::Ok(reply) if reply.media.is_empty() && reply.text.len()<=64000 =>
            match business_report::checked_daily_text(&orig_content, reply.text, daily_started, now_ms()) {
              Ok(text) => (GroupReplyStatus::Done, text, None),
              Err(reason) => (GroupReplyStatus::Error, String::new(), Some(reason)),
            },
          _ => (GroupReplyStatus::Error,String::new(),Some("日报未确认，请检查对应日报旁聊，不会自动补发".to_string())),
        };
        mgr.update_direct_reply(&app_handle,&key.provider_id,&key.uuid,&assistant_msg_id,
          status,Some(text),Some(error),None,None,Some(None),true).await;
        return;
      }
      if ops_prompt {
        if !mgr
          .direct_receipt_still_current(&key, &assistant_msg_id, receipt_binding.as_ref())
          .await
        {
          return;
        }
        // Six-store inspection is a read-only receipt channel. Do not auto-approve,
        // download media, execute action blocks or run read-followup tools locally.
        let (status, text, error) = match outcome_opt.unwrap() {
          crate::protocol_client::ProtocolOutcome::Ok(reply) if reply.media.is_empty() && reply.text.len() <= 64000 =>
            (GroupReplyStatus::Done, reply.text, None),
          crate::protocol_client::ProtocolOutcome::Ok(_) =>
            (GroupReplyStatus::Error, String::new(), Some("巡检未确认：回执含附件或超长，未入账".to_string())),
          crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) =>
            (GroupReplyStatus::NeedsAuth, String::new(), Some(msg)),
          crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } =>
            (GroupReplyStatus::Error, String::new(), Some("巡检未确认：遇需批准事项，已按只读边界停止".to_string())),
          crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) =>
            (GroupReplyStatus::Error, String::new(), Some(msg)),
        };
        mgr.update_direct_reply_for_receipt(&app_handle, &key.provider_id, &key.uuid, &assistant_msg_id,
          status, Some(text), Some(error), None, None, Some(None), true, receipt_binding.as_ref()).await;
        return;
      }
      if identity_prompt {
        // Identity review is a read-only receipt channel, same boundary as the
        // inspection path: no auto-approve, no media, no action blocks, no
        // read-followup. Receipt validation itself happens at read time in
        // business_report so a malformed reply can never execute anything here.
        let (status, text, error) = match outcome_opt.unwrap() {
          crate::protocol_client::ProtocolOutcome::Ok(reply) if reply.media.is_empty() && reply.text.len() <= 64000 =>
            (GroupReplyStatus::Done, reply.text, None),
          crate::protocol_client::ProtocolOutcome::Ok(_) =>
            (GroupReplyStatus::Error, String::new(), Some("身份核验未确认：回执含附件或超长，未入账".to_string())),
          crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) =>
            (GroupReplyStatus::NeedsAuth, String::new(), Some(msg)),
          crate::protocol_client::ProtocolOutcome::NeedsApproval { .. } =>
            (GroupReplyStatus::Error, String::new(), Some("身份核验未确认：遇需批准事项，已按只读边界停止".to_string())),
          crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) =>
            (GroupReplyStatus::Error, String::new(), Some(msg)),
        };
        mgr.update_direct_reply(&app_handle, &key.provider_id, &key.uuid, &assistant_msg_id,
          status, Some(text), Some(error), None, None, Some(None), true).await;
        return;
      }
      match outcome_opt.unwrap() {
        crate::protocol_client::ProtocolOutcome::Ok(mut reply) => {
          let (clean_text, cached_media) = mgr
            .process_reply_text_and_media(
              std::mem::take(&mut reply.text),
              reply.media,
              &key.provider_id,
              proxy_url.as_ref(),
              &cookie_header,
            )
            .await;
          reply.text = clean_text;
          let media = if cached_media.is_empty() {
            None
          } else {
            Some(cached_media)
          };
          if let Some((last_ev_id, user_rid, asst_rid)) = cue_meta {
            let mut locked = mgr.inner.lock().await;
            if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
              c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
                && c.account_uuid == key.uuid
            }) {
              let in_active_topic = chat.messages.iter().any(|m| m.id == assistant_msg_id);
              if let Some(eid) = last_ev_id {
                if in_active_topic {
                  chat.last_remote_event_id = Some(eid);
                } else if let Some(topic) = chat
                  .archived_topics
                  .iter_mut()
                  .find(|t| t.messages.iter().any(|m| m.id == assistant_msg_id))
                {
                  topic.last_remote_event_id = Some(eid);
                }
              }
              if let Some(ref urid) = user_rid {
                if let Some(uid) = user_msg_id.as_deref() {
                  if let Some(um) = chat.messages.iter_mut().find(|m| m.id == uid) {
                    um.remote_id = Some(urid.clone());
                  } else {
                    for topic in &mut chat.archived_topics {
                      if let Some(um) = topic.messages.iter_mut().find(|m| m.id == uid) {
                        um.remote_id = Some(urid.clone());
                        break;
                      }
                    }
                  }
                }
              }
              if let Some(rid) = asst_rid {
                if let Some(m) = chat.messages.iter_mut().find(|m| m.id == assistant_msg_id) {
                  m.remote_id = Some(rid);
                } else {
                  for topic in &mut chat.archived_topics {
                    if let Some(m) = topic.messages.iter_mut().find(|m| m.id == assistant_msg_id) {
                      m.remote_id = Some(rid);
                      break;
                    }
                  }
                }
              }
            }
          }
          if let Some(ref dmeta) = dot_followup_meta {
            let mut locked = mgr.inner.lock().await;
            if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
              c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid
            }) {
              remember_dot_turn(chat, user_msg_id.as_deref(), &assistant_msg_id, dmeta);
              // update_direct_reply persists only the assistant row.
              if let Some(id) = user_msg_id.as_deref().filter(|_| dmeta.sent_msg_id.is_some()) {
                locked.persist_or_notify(MessageWrites::Only(id));
              }
            }
          }
          let pending_error = dot_pending.then(|| if reply.text.trim().is_empty() {
            "Dot 已提交，暂未收到回件。只查原话题，不会重发".to_string()
          } else {
            "Dot 已回复文字，原图尚未确认。只查原话题，不会重发".to_string()
          });
          let final_reply_copy = reply.text.clone();
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &assistant_msg_id,
              if dot_pending { GroupReplyStatus::Error } else { GroupReplyStatus::Done },
              Some(reply.text),
              Some(pending_error),
              media,
              reply.thread_url,
              Some(None),
              true,
            )
            .await;
          let has_desktop_actions =
            !crate::desktop_tools::parse_desktop_action_blocks(&key.provider_id, &final_reply_copy).is_empty();
          if let Some(dmeta) = dot_followup_meta {
            if !has_desktop_actions {
              mgr.spawn_direct_dot_followup_watcher(
                &app_handle,
                key.clone(),
                assistant_msg_id.clone(),
                dot_profile_dir.clone(),
                proxy_url.clone(),
                cookie_header.clone(),
                timezone.clone(),
                orig_content.clone(),
                dmeta,
                dot_pending,
              );
            }
          }
          if dot_pending { return; }
          mgr
            .handle_direct_reply_note_actions(
              &app_handle,
              &key,
              &proxy_url,
              &timezone,
              &None,
              &orig_content,
              &assistant_msg_id,
              &final_reply_copy,
              allow_read_followup && !has_desktop_actions,
            )
            .await;
          mgr
            .handle_direct_reply_desktop_actions(
              &app_handle,
              &key,
              &proxy_url,
              &timezone,
              &orig_content,
              &assistant_msg_id,
              &final_reply_copy,
            )
            .await;
          let mgr_q = Arc::clone(&mgr);
          let app_q = app_handle.clone();
          let key_q = key.clone();
          tauri::async_runtime::spawn(async move {
            if key_q.provider_id.is_cue() {
              let _ = mgr_q.refresh_cue_account_status(&app_q, &key_q.uuid).await;
            } else {
              let _ = mgr_q.refresh_lightweight_account_status(&app_q, key_q, false).await;
            }
          });
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          mgr.invalidate_windows_protocol_cookie_cache(&base_account_key(&key));
          if key.provider_id.is_cue() {
            mgr.stop_cue_realtime_listener(&key.uuid);
          }
          let prompt = if key.provider_id.is_muse() {
            super::muse_own_api_takeover::prompt_after_muse_failure(&assistant_msg_id, &msg)
          } else {
            msg
          };
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &assistant_msg_id,
              GroupReplyStatus::NeedsAuth,
              None,
              Some(Some(prompt)),
              None,
              None,
              Some(None),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval,
        } => {
          let partial_opt = if partial_text.trim().is_empty() {
            None
          } else {
            Some(partial_text)
          };
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &assistant_msg_id,
              GroupReplyStatus::WaitingApproval,
              partial_opt,
              Some(None),
              None,
              thread_url,
              Some(Some(approval)),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) => {
          if key.provider_id.is_muse() {
            super::muse_own_api_takeover::mark_unconfirmed(&assistant_msg_id);
          }
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &assistant_msg_id,
              GroupReplyStatus::Error,
              None,
              Some(Some(msg)),
              None,
              None,
              Some(None),
              true,
            )
            .await;
          if key.provider_id.is_cue() {
            let is_custom = {
              let locked = mgr.inner.lock().await;
              locked
                .store
                .accounts
                .iter()
                .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
                .is_some_and(Self::is_active_cue_role_custom)
            };
            if !is_custom {
              mgr.sync_cue_direct_messages(&app_handle, &key.uuid).await;
              mgr.ensure_cue_realtime_listener(&app_handle, key.uuid.clone());
            }
          }
        }
      }
    });
  }

  pub(super) async fn finalize_cancelled_direct_reply(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    msg_id: &str,
  ) -> ManagerSnapshot {
    let snap = {
      let mut locked = self.inner.lock().await;
      let mut sync_cancel_msg: Option<(crate::storage::GroupChatMessage, Option<String>)> = None;
      if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
        c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
          && c.account_uuid == key.uuid
      }) {
        if let Some(msg) = chat.messages.iter_mut().find(|m| m.id == msg_id) {
          if matches!(
            msg.status,
            GroupReplyStatus::Queued
              | GroupReplyStatus::Sending
              | GroupReplyStatus::Streaming
              | GroupReplyStatus::WaitingApproval
          ) {
            msg.stage_label = None;
            msg.pending_approval = None;
            if msg.content.trim().is_empty() {
              msg.status = GroupReplyStatus::Error;
              msg.error = Some("已手动停止生成".to_string());
            } else {
              msg.status = GroupReplyStatus::Done;
              msg.error = None;
            }
            sync_cancel_msg = Some((
              Self::sanitize_sync_message_for_event(msg),
              chat.thread_url.clone(),
            ));
          }
        }
      }
      if let Some((sync_msg, tid)) = sync_cancel_msg {
        locked.last_direct_stream_push_ms.remove(&sync_msg.id);
        locked.persist_or_notify(MessageWrites::Only(msg_id));
        Self::spawn_self_hosted_event_push_with_media(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          Some(locked.app_data_dir.clone()),
          "direct_message_upsert",
          format!("{}:{}:{}", key.provider_id.as_str(), key.uuid, sync_msg.id),
          crate::self_hosted_sync::SyncEventPayload::DirectMessageUpsert {
            provider_id: key.provider_id.clone(),
            account_uuid: key.uuid.clone(),
            thread_url: tid,
            message: sync_msg,
          },
        );
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    snap
  }

  pub async fn cancel_direct_message(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    msg_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let key = AccountKey {
      provider_id: provider_id.clone(),
      uuid: uuid.clone(),
    };
    if let Ok(mut map) = self.direct_inflight_cancels.lock() {
      if let Some(tx) = map.remove(&(provider_id.clone(), uuid.clone(), msg_id.to_string())) {
        let _ = tx.send(());
      }
    }
    if provider_id.is_muse() {
      super::muse_own_api_takeover::cancel_request(msg_id);
    }
    if provider_id.is_external() {
      let remote_cancel = {
        let locked = self.inner.lock().await;
        locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == key)
          .and_then(|e| Self::resolve_remote_target_for_external(&locked, e))
          .map(|target_device_id| (target_device_id, locked.store.settings.webdav.clone()))
      };
      if let Some((target_device_id, webdav)) = remote_cancel {
        crate::extensions::verify_remote_control_sync_access(app, &webdav.url).await?;
        Self::spawn_self_hosted_event_push(
          app,
          &webdav,
          &self.self_hosted_rt,
          "remote_task_cancel",
          format!("{}:{}:{}", target_device_id, provider_id.as_str(), msg_id),
          crate::self_hosted_sync::SyncEventPayload::RemoteTaskCancel {
            target_device_id,
            provider_id,
            account_uuid: uuid,
            msg_id: msg_id.to_string(),
          },
        );
      }
    }
    Ok(self.finalize_cancelled_direct_reply(app, &key, msg_id).await)
  }

  pub(super) async fn cache_manual_dot_original(
    app_data_dir: &Path, file_name: &str, mime_type: &str, data_base64: &str,
  ) -> Result<GroupMediaAttachment, String> {
    use base64::Engine as _;
    use sha2::{Digest, Sha256};
    let clean_name = file_name.trim();
    if clean_name.is_empty() || clean_name.chars().count() > 120 ||
      clean_name.chars().any(|c| c.is_control() || c == '/' || c == '\\') {
      return Err("文件名不符合手动补入要求".into());
    }
    let ext = match mime_type {
      "image/png" => "png",
      "image/jpeg" => "jpg",
      _ => return Err("手动补入仅接受 PNG 或 JPEG 原图".into()),
    };
    let actual_ext = clean_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if actual_ext != ext && !(ext == "jpg" && actual_ext == "jpeg") {
      return Err("文件扩展名与图片类型不一致".into());
    }
    let encoded = data_base64.trim();
    if encoded.len() > 14 * 1024 * 1024 {
      return Err("手动补入图片需为 10MB 以内的非空文件".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded)
      .map_err(|_| "图片内容不是有效 Base64".to_string())?;
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
      return Err("手动补入图片需为 10MB 以内的非空文件".into());
    }
    #[cfg(desktop)]
    {
      let reader = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format()
        .map_err(|_| "无法识别图片格式".to_string())?;
      let expected = if ext == "png" { image::ImageFormat::Png } else { image::ImageFormat::Jpeg };
      if reader.format() != Some(expected) {
        return Err("文件字节与声明的 PNG 或 JPEG 类型不一致".into());
      }
      let (w, h) = reader.into_dimensions().map_err(|_| "无法读取图片尺寸".to_string())?;
      if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 32_000_000 || image::load_from_memory(&bytes).is_err() {
        return Err("图片损坏或尺寸超出本机验收上限".into());
      }
    }
    #[cfg(not(desktop))]
    {
      return Err("当前平台暂不支持手动补入原图".into());
    }
    let cache_dir = app_data_dir.join("media_cache");
    std::fs::create_dir_all(&cache_dir).map_err(|_| "无法准备本机图片缓存目录".to_string())?;
    let cache_name = format!("{}.{}", Uuid::new_v4().simple(), ext);
    let cache_path = cache_dir.join(&cache_name);
    if let Err(_) = std::fs::write(&cache_path, &bytes) {
      let _ = std::fs::remove_file(&cache_path);
      return Err("本机图片写入失败，未补入".into());
    }
    let file = GroupMediaAttachment {
      kind: "image".into(),
      url: String::new(),
      mime_type: Some(mime_type.into()),
      name: Some(clean_name.into()),
      local_path: Some(cache_name),
      text_preview: None,
      size_bytes: Some(bytes.len() as u64),
      sync_blob_sha256: None,
      provenance: Some("manual-user-file".into()),
      content_sha256: Some(format!("{:x}", Sha256::digest(&bytes))),
    };
    if !cached_dot_image(app_data_dir, &file) {
      let _ = std::fs::remove_file(&cache_path);
      return Err("图片未通过本机格式、尺寸和可解码性复核，未补入".into());
    }
    Ok(file)
  }

  pub async fn import_dot_original_image(
    self: &Arc<Self>, app: &AppHandle, raw_provider: &str, raw_uuid: &str, msg_id: &str,
    file_name: &str, mime_type: &str, data_base64: &str,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    if !provider_id.is_dot() { return Err("手动补入原图仅适用于 Dot 单聊".into()); }
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let key = AccountKey { provider_id, uuid };
    let changed = "Dot 席位或原话题已变更，未写入手动补入图片";
    let matches_chat = |c: &CueDirectChatRecord|
      c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid;
    let (lookup, dir) = {
      let locked = self.inner.lock().await;
      let chat = locked.store.cue_direct_chats.iter().find(|c| matches_chat(c)).ok_or(changed)?;
      let lookup = dot_image_lookup(chat, &key, msg_id)?;
      if !locked.store.accounts.iter().any(|a| a.provider_id == key.provider_id &&
        a.uuid == key.uuid && a.auth_state == AuthState::Authenticated) {
        return Err("Dot 登录状态不可用，未写入手动补入图片".into());
      }
      (lookup, locked.app_data_dir.clone())
    };
    let file = Self::cache_manual_dot_original(&dir, file_name, mime_type, data_base64).await?;
    let cache_name = file.local_path.clone();
    let snapshot = {
      let mut locked = self.inner.lock().await;
      let chat = match locked.store.cue_direct_chats.iter_mut().find(|c| matches_chat(c)) {
        Some(chat) => chat,
        None => {
          if let Some(name) = cache_name.as_deref() {
            let _ = std::fs::remove_file(dir.join("media_cache").join(name));
          }
          return Err(changed.into());
        }
      };
      let current_lookup = match dot_image_lookup(chat, &key, msg_id) {
        Ok(current) => current,
        Err(error) => {
          if let Some(name) = cache_name.as_deref() {
            let _ = std::fs::remove_file(dir.join("media_cache").join(name));
          }
          return Err(error);
        }
      };
      if current_lookup != lookup {
        if let Some(name) = cache_name.as_deref() {
          let _ = std::fs::remove_file(dir.join("media_cache").join(name));
        }
        return Err(changed.into());
      }
      let msg = match direct_chat_message_mut(chat, msg_id) {
        Some(msg) => msg,
        None => {
          if let Some(name) = cache_name.as_deref() {
            let _ = std::fs::remove_file(dir.join("media_cache").join(name));
          }
          return Err(changed.into());
        }
      };
      let previous = msg.clone();
      if !super::media_cache::merge_dot_followup_media(&mut msg.media, vec![file]) {
        if let Some(name) = cache_name.as_deref() {
          let _ = std::fs::remove_file(dir.join("media_cache").join(name));
        }
        return Err("同一张图片已在原消息中，未重复补入".into());
      }
      msg.status = GroupReplyStatus::Done;
      msg.error = None;
      msg.stage_label = None;
      if let Err(error) = locked.persist_message(msg_id) {
        if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| matches_chat(c)) {
          if let Some(msg) = direct_chat_message_mut(chat, msg_id) {
            *msg = previous;
          }
        }
        if let Some(name) = cache_name.as_deref() {
          let _ = std::fs::remove_file(dir.join("media_cache").join(name));
        }
        return Err(error);
      }
      self.mark_store_dirty();
      locked.notice = Some("已手动补入用户选择的本地原图，未重发".into());
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snapshot);
    Ok(snapshot)
  }

  pub(super) async fn recheck_dot_image(
    self: &Arc<Self>, app: &AppHandle, key: &AccountKey, msg_id: &str, watcher_session: Option<&str>,
  ) -> Result<Option<ManagerSnapshot>, String> {
    let changed = "Dot 席位或原话题已变更，未写入或重发";
    let matches_chat = |c: &CueDirectChatRecord|
      c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid;
    let matches_account = |a: &AccountRecord| a.provider_id == key.provider_id
      && a.uuid == key.uuid && a.auth_state == AuthState::Authenticated;
    let (lookup, dir, proxy) = {
      let locked = self.inner.lock().await;
      let chat = locked.store.cue_direct_chats.iter().find(|c| matches_chat(c)).ok_or(changed)?;
      let lookup = dot_image_lookup(chat, key, msg_id)?;
      let acc = locked.store.accounts.iter().find(|a| matches_account(a)).ok_or(changed)?;
      (lookup, locked.app_data_dir.clone(), Self::resolve_account_effective_proxy(&locked.store, acc)?)
    };
    let profile = dir.join("profiles").join(&key.uuid);
    let current;
    let session = if let Some(session) = watcher_session {
      session
    } else {
      current = self.read_protocol_cookie_header_for_key(app, key).await.unwrap_or_default();
      &current
    };
    let check = crate::protocol_dot::recheck_direct_images(&profile, proxy.as_ref(), session, &lookup, watcher_session.is_none()).await?;
    let images = check.files;
    if images.is_empty() { return Ok(None); }
    if check.needs_confirmation {
      if watcher_session.is_some() { return Ok(None); }
      #[cfg(any(target_os = "android", target_os = "ios"))]
      {
        // mobile: no system dialog plugin — conservative skip, never auto-save unconfirmed images
        return Ok(None);
      }
      #[cfg(not(any(target_os = "android", target_os = "ios")))]
      {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let (tx,rx) = tokio::sync::oneshot::channel();
        app.dialog().message(format!(
          "这条请求之后，原话题出现了 {} 张图片，但缺少回复编号。请先对照手机小鲸的同一条消息。只有确认这些图片均属于本轮时才保存到本机。不会重新生成。", images.len()
        )).title("是否将候选图归入这条回复？")
          .buttons(MessageDialogButtons::OkCancelCustom("确认属于本轮".into(), "取消".into()))
          .show(move |ok| { let _ = tx.send(ok); });
        if !rx.await.unwrap_or(false) { return Err("已取消，未保存或重发".into()); }
        let locked = self.inner.lock().await;
        let chat = locked.store.cue_direct_chats.iter().find(|c| matches_chat(c)).ok_or(changed)?;
        if dot_image_lookup(chat, key, msg_id)? != lookup || !locked.store.accounts.iter().any(matches_account) {
          return Err(changed.into());
        }
      }
    }
    // Only typed public image parts, no chat credentials, text actions or cloud push.
    let mut files = Self::cache_group_media_attachments(&dir, &key.provider_id, proxy.as_ref(), "", images).await;
    files = tokio::task::spawn_blocking(move || {
      files.retain(|m| cached_dot_image(&dir, m));
      files
    }).await.map_err(|_| "本机图像检查未完成。未重发")?;
    if files.is_empty() {
      return Err("已找到图片，但未能确认可用的 PNG 或 JPEG 文件。未重发".into());
    }
    let snapshot = {
      let mut locked = self.inner.lock().await;
      if !locked.store.accounts.iter().any(matches_account) { return Err(changed.into()); }
      let chat = locked.store.cue_direct_chats.iter_mut().find(|c| matches_chat(c)).ok_or(changed)?;
      if dot_image_lookup(chat, key, msg_id)? != lookup { return Err(changed.into()); }
      let msg = direct_chat_message_mut(chat, msg_id).ok_or(changed)?;
      let previous = msg.clone();
      if !super::media_cache::merge_dot_followup_media(&mut msg.media, files) {
        return Err("原消息未能添加新图片，未重发".into());
      }
      msg.status = GroupReplyStatus::Done;
      msg.error = None;
      msg.stage_label = None;
      if let Err(error) = locked.persist_message(msg_id) {
        if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| matches_chat(c)) {
          if let Some(msg) = direct_chat_message_mut(chat, msg_id) {
            *msg = previous;
          }
        }
        return Err(error);
      }
      self.mark_store_dirty();
      locked.notice = Some("已取回 Dot 原话题图片，未重发".into());
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snapshot);
    Ok(Some(snapshot))
  }

  pub async fn retry_direct_message(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    msg_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    if !provider_id.is_cue()
      && !provider_id.is_hark()
      && !provider_id.is_muse()
      && !provider_id.is_xiaodou()
      && !provider_id.is_dot()
      && !provider_id.is_external()
    {
      return Err("该服务暂不支持原生协议单聊".to_string());
    }
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let key = AccountKey {
      provider_id: provider_id.clone(),
      uuid: uuid.clone(),
    };
    if provider_id.is_dot() {
      return self.recheck_dot_image(app, &key, msg_id, None).await?
        .ok_or_else(|| "尚无可确认属于本条消息的公开原图，请到 Dot 原话题查看。未重发".into());
    }
    if provider_id.is_external() {
      let pre_remote_sync = {
        let locked = self.inner.lock().await;
        locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == key)
          .and_then(|ext| Self::resolve_remote_target_for_external(&locked, ext))
          .map(|_| locked.store.settings.webdav.url.clone())
      };
      if let Some(sync_url) = pre_remote_sync {
        crate::extensions::verify_remote_control_sync_access(app, &sync_url).await?;
      }
    }
    let (remote_target_device_id, proxy_url, timezone, external_agent, brain_targets, content, retry_atts, bound_thread_url, last_remote_event_id, context_prompt, retry_user_id, snap) = {
      let mut locked = self.inner.lock().await;
      let (proxy_url, timezone, external_agent, brain_targets, remote_target_dev) = if provider_id.is_external() {
        let (_alias, ext_opt, target_dev, brain_targets) =
          Self::prepare_direct_external_or_brain_send(&locked, &key)?;
        if let Some(ref target_id) = target_dev {
          let w = &locked.store.settings.webdav;
          if w.provider != CloudSyncProvider::SelfHosted
            || !w.auto_sync_enabled
            || w.auth_token.trim().is_empty()
            || !locked.self_hosted_sync_status.connected
          {
            return Err("请先登录并连接自建实时同步，再向远程电脑发送指令".to_string());
          }
          if !crate::extensions::is_remote_control_sync_allowed(&w.url) {
            return Err("自建同步服务不支持远程指令控制电脑，请使用官方 Pro 同步服务".to_string());
          }
          let now_check = now_ms();
          let Some(host) = locked.remote_hosts.get(target_id) else {
            return Err("目标电脑当前离线，请确认电脑端叠号已启动并连接同步".to_string());
          };
          if now_check.saturating_sub(host.last_seen_ms) > 120_000 {
            return Err("目标电脑心跳已超时，请确认电脑端叠号保持运行".to_string());
          }
          if !host.remote_control_enabled {
            return Err("目标电脑尚未在设置中开启「允许远程控制」".to_string());
          }
        }
        (None, None, ext_opt, brain_targets, target_dev)
      } else {
        let spec = resolve_provider(&provider_id)
          .ok_or_else(|| "未找到对应的服务配置".to_string())?;
        let acc = locked
          .store
          .accounts
          .iter()
          .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
          .ok_or_else(|| format!("未找到对应的 {} 账号", spec.info.short_name))?
          .clone();
        if acc.auth_state != AuthState::Authenticated {
          return Err(format!("请先完成该 {} 账号的登录授权", spec.info.short_name));
        }
        let proxy_url = Self::resolve_account_effective_proxy(&locked.store, &acc)?;
        let timezone = acc.timezone.clone().or_else(|| {
          acc.proxy_pool_id.as_deref().and_then(|pid| {
            locked
              .store
              .proxy_pools
              .iter()
              .find(|p| p.id == pid)
              .and_then(|p| p.timezone.clone())
          })
        });
        (proxy_url, timezone, None, Vec::new(), None)
      };
      let cue_role_prof = if key.provider_id.is_cue() {
        locked
          .store
          .accounts
          .iter()
          .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
          .and_then(|acc| {
            acc
              .active_cue_agent_uid
              .as_deref()
              .and_then(|aid| acc.cue_agents.iter().find(|p| p.agent_uid == aid))
              .or_else(|| acc.cue_agents.first())
              .cloned()
          })
      } else {
        None
      };
      let pos = locked
        .store
        .cue_direct_chats
        .iter()
        .position(|c| {
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
            && c.account_uuid == uuid
        })
        .ok_or_else(|| "未找到对应的单聊会话记录".to_string())?;
      let msg_idx = locked.store.cue_direct_chats[pos]
        .messages
        .iter()
        .position(|m| m.id == msg_id && m.role == "assistant")
        .ok_or_else(|| "未找到可重试的回复消息".to_string())?;
      if !matches!(
        locked.store.cue_direct_chats[pos].messages[msg_idx].status,
        GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth
      ) {
        return Err("仅支持对失败或待授权的消息点击重试".to_string());
      }
      let (user_idx, user_msg) = locked.store.cue_direct_chats[pos].messages[..msg_idx]
        .iter().enumerate()
        .rev()
        .find(|(_, m)| m.role == "user")
        .ok_or_else(|| "找不到该回复对应的用户消息".to_string())?;
      let retry_user_id = user_msg.id.clone();
      let retry_user_media = user_msg.media.clone();
      let retry_atts: Vec<crate::protocol_client::DirectUploadAttachment> =
        Self::load_cached_attachments_from_media(&locked.app_data_dir, &retry_user_media)
          .into_iter()
          .map(|(att, _)| att)
          .collect();
      let prompt = user_msg.content.trim().chars().take(60000).collect::<String>();
      if prompt.is_empty() && retry_atts.is_empty() {
        return Err("纯附件消息缓存已失效，请重新选择附件发送".to_string());
      }
      #[cfg(desktop)]
      let retry_cached_attach_note = if key.provider_id.allows_desktop_control() && !retry_user_media.is_empty() {
        Self::format_cached_attachment_paths(
          &locked.app_data_dir,
          &retry_user_media,
          locked.store.settings.computer_use.enabled,
        )
      } else {
        None
      };
      let mut ctx_prompt = if key.provider_id.is_muse() || key.provider_id.is_external() {
        let base_p = if prompt.is_empty() && !retry_atts.is_empty() {
          "请查看并处理我上传的附件。"
        } else {
          prompt.as_str()
        };
        Self::build_muse_direct_prompt(&locked.store.cue_direct_chats[pos].messages[..user_idx], base_p)
          .or_else(|| {
            if prompt.is_empty() && !retry_atts.is_empty() {
              Some(base_p.to_string())
            } else {
              None
            }
          })
      } else if key.provider_id.is_cue() {
        cue_role_prof
          .as_ref()
          .and_then(|prof| Self::format_cue_role_prompt(prof, &prompt))
      } else {
        None
      };
      if locked.store.settings.ai_note_access_enabled
        && remote_target_dev.is_none() && brain_targets.is_empty()
        && super::team_accounts::locked_actor(&locked).can_administer()
        && crate::context_guard::note_request(&prompt, false) {
        let note_prefix = note_agent::build_note_index_prompt(&locked.store.notes);
        let base_user = ctx_prompt.take().unwrap_or_else(|| {
          if prompt.is_empty() && !retry_atts.is_empty() {
            "请查看并处理我上传的附件。".to_string()
          } else {
            prompt.clone()
          }
        });
        ctx_prompt = Some(format!("{note_prefix}\n\n{base_user}"));
      }
      if !key.provider_id.is_external() && key.provider_id.allows_desktop_control() {
        let chat_key = format!("direct:{}:{}", key.provider_id.as_str(), uuid);
        let desktop_decision = Self::decide_direct_desktop_turn(&locked, &prompt, DirectDesktopTurnKind::Retry);
        if desktop_decision.reset_session {
          crate::desktop_tools::reset_chat_desktop_session(&chat_key);
        }
        if desktop_decision.include_tools {
          if let Some(cu_prefix) = Self::build_context_desktop_prompt(&locked, msg_id) {
            let base_user = ctx_prompt.take().unwrap_or_else(|| {
              if prompt.is_empty() && !retry_atts.is_empty() {
                "请查看并处理我上传的附件。".to_string()
              } else {
                prompt.clone()
              }
            });
            ctx_prompt = Some(format!("{cu_prefix}\n\n{base_user}"));
          }
        }
      }
      #[cfg(desktop)]
      if let Some(ref attach_note) = retry_cached_attach_note {
        let base_user = ctx_prompt.take().unwrap_or_else(|| {
          if prompt.is_empty() && !retry_atts.is_empty() {
            "请查看并处理我上传的附件。".to_string()
          } else {
            prompt.clone()
          }
        });
        ctx_prompt = Some(format!("{base_user}\n\n{attach_note}"));
      }
      if remote_target_dev.is_some() {
        if retry_atts.iter().any(|a| a.data_base64.trim().is_empty()) {
          return Err("远程控电脑任务暂不支持纯本地路径附件，请重新选择 50MB 以内的文件发送".to_string());
        }
        let total_b64: usize = retry_atts.iter().map(|a| a.data_base64.len()).sum();
        if total_b64 > 1_200_000 {
          return Err("远程控电脑单次附件请控制在 900KB 以内".to_string());
        }
      }
      let bound_thread = locked.store.cue_direct_chats[pos].thread_url.clone();
      let last_remote_event_id = locked.store.cue_direct_chats[pos].last_remote_event_id.clone();
      let target_msg = &mut locked.store.cue_direct_chats[pos].messages[msg_idx];
      if key.provider_id.is_muse() && super::ops_schedule::is_ops_prompt(&prompt) {
        if let Some(binding) = target_msg
          .task
          .as_mut()
          .and_then(|task| task.receipt_binding.as_mut())
        {
          binding.advance_attempt();
        }
      }
      target_msg.status = GroupReplyStatus::Sending;
      target_msg.content.clear();
      target_msg.error = None;
      target_msg.stage_label = Some("思考中…".to_string());
      target_msg.media.clear();
      target_msg.pending_approval = None;
      locked.persist()?;
      if let Some(ref target_dev_id) = remote_target_dev {
        let local_dev_id = locked.store.settings.webdav.sync_device_id.clone();
        Self::spawn_self_hosted_event_push(
          app,
          &locked.store.settings.webdav,
          &self.self_hosted_rt,
          "remote_task_dispatch",
          format!("{}:{}:{}", target_dev_id, key.provider_id.as_str(), msg_id),
          crate::self_hosted_sync::SyncEventPayload::RemoteTaskDispatch {
            target_device_id: target_dev_id.clone(),
            source_device_id: local_dev_id,
            provider_id: key.provider_id.clone(),
            account_uuid: uuid.clone(),
            user_msg_id: retry_user_id.clone(),
            assistant_msg_id: msg_id.to_string(),
            content: prompt.clone(),
            attachments: retry_atts
              .iter()
              .map(|a| crate::protocol_client::DirectUploadAttachment {
                local_path: None,
                ..a.clone()
              })
              .collect(),
            created_at_ms: now_ms(),
          },
        );
      }
      let snap = Self::snapshot_from_locked(&locked);
      (remote_target_dev, proxy_url, timezone, external_agent, brain_targets, prompt, retry_atts, bound_thread, last_remote_event_id, ctx_prompt, retry_user_id, snap)
    };
    if key.provider_id.is_cue() {
      self.cancel_group_cue_watcher_for_account(&key.uuid);
    } else if key.provider_id.is_dot() {
      self.cancel_dot_watchers_for_account(&key.uuid);
    }
    self.emit_snapshot(app, &snap);
    if remote_target_device_id.is_none() {
      self.dispatch_direct_turn_with_brain_targets_inner(
        app,
        key,
        proxy_url,
        timezone,
        external_agent,
        brain_targets,
        content,
        retry_atts,
        bound_thread_url,
        last_remote_event_id,
        context_prompt,
        Some(retry_user_id),
        msg_id.to_string(),
        true,
        None,
        true,
      );
    }
    Ok(snap)
  }

  pub async fn resolve_direct_approval(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    msg_id: &str,
    decision: &str,
    scoped_attempt_key: Option<String>,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let clean_decision = decision.trim().to_string();
    if clean_decision.is_empty() {
      return Err("审批决策参数不能为空".to_string());
    }
    // Controlled auto attempts carry the reserved action key captured at
    // reserve time. Re-validate it before anything is submitted: revocation,
    // completion, expiry or a cross-device terminal write since the reserve
    // pauses this controlled action for recheck. Manual clicks pass None and
    // keep the original unmanaged flow.
    if let Some(ref attempt_key) = scoped_attempt_key {
      let still_authorized = {
        let locked = self.inner.lock().await;
        crate::approval_policy::captured_attempt_still_authorized(
          &locked.store.approval_actions,
          &locked.store.approval_grants,
          &locked.store.work_orders,
          attempt_key,
          now_ms(),
        )
      };
      if !still_authorized {
        return Err("受控自动审批授权已在途中失效，暂停该自动动作待回查".to_string());
      }
    }
    let key = AccountKey {
      provider_id: provider_id.clone(),
      uuid: uuid.clone(),
    };

    let precheck_remote = if provider_id.is_external() {
      let locked = self.inner.lock().await;
      locked
        .store
        .external_agents
        .iter()
        .find(|e| e.account_key() == key)
        .and_then(|e| Self::resolve_remote_target_for_external(&locked, e))
        .map(|_| locked.store.settings.webdav.url.clone())
    } else {
      None
    };
    if let Some(sync_url) = precheck_remote {
      crate::extensions::verify_remote_control_sync_access(app, &sync_url).await?;
    }

    let (is_desktop_approval, desktop_approval_id, desktop_snap_opt, remote_target_opt) = {
      let mut locked = self.inner.lock().await;
      let remote_target = if provider_id.is_external() {
        locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == key)
          .and_then(|e| Self::resolve_remote_target_for_external(&locked, e))
      } else {
        None
      };
      let mut out_res = (false, None, None, None);
      if let Some(pos) = locked.store.cue_direct_chats.iter().position(|c| {
        c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
          && c.account_uuid == uuid
      }) {
        let found_in_active = locked.store.cue_direct_chats[pos]
          .messages
          .iter()
          .position(|m| m.id == msg_id && m.role == "assistant")
          .map(|i| (None, i));
        let found_loc = found_in_active.or_else(|| {
          for (ti, t) in locked.store.cue_direct_chats[pos].archived_topics.iter().enumerate() {
            if let Some(mi) = t.messages.iter().position(|m| m.id == msg_id && m.role == "assistant") {
              return Some((Some(ti), mi));
            }
          }
          None
        });
        if let Some((topic_opt, mi)) = found_loc {
          let is_desktop = {
            let chat = &locked.store.cue_direct_chats[pos];
            let m = match topic_opt {
              Some(ti) => &chat.archived_topics[ti].messages[mi],
              None => &chat.messages[mi],
            };
            m.pending_approval.as_ref().is_some_and(|ap| ap.provider == "desktop")
          };
          if is_desktop {
            let (ap_id, prev_ap, prev_status, prev_error, prev_stage, resolved_locally) = {
              let chat = &mut locked.store.cue_direct_chats[pos];
              let msg_mut = match topic_opt {
                Some(ti) => &mut chat.archived_topics[ti].messages[mi],
                None => &mut chat.messages[mi],
              };
              let ap_id = msg_mut
                .pending_approval
                .as_ref()
                .map(|ap| ap.approval_id.clone())
                .unwrap_or_default();
              let resolved_locally = if remote_target.is_some() {
                true
              } else {
                crate::desktop_tools::resolve_pending_desktop_approval(&ap_id, &clean_decision)
              };
              let prev_ap = msg_mut.pending_approval.take();
              let prev_status = msg_mut.status;
              let prev_error = msg_mut.error.clone();
              let prev_stage = msg_mut.stage_label.clone();
              if resolved_locally {
                msg_mut.status = GroupReplyStatus::Streaming;
                msg_mut.error = None;
                msg_mut.stage_label = Some(if is_negative_approval_decision(&clean_decision) {
                  "已拒绝，继续处理…".to_string()
                } else {
                  "已授权，继续执行…".to_string()
                });
              } else {
                msg_mut.status = GroupReplyStatus::Error;
                msg_mut.error = Some("该桌面审批会话已失效，请重新发起请求".to_string());
              }
              (ap_id, prev_ap, prev_status, prev_error, prev_stage, resolved_locally)
            };
            if let Err(err) = locked.persist() {
              let chat = &mut locked.store.cue_direct_chats[pos];
              let msg_mut = match topic_opt {
                Some(ti) => &mut chat.archived_topics[ti].messages[mi],
                None => &mut chat.messages[mi],
              };
              msg_mut.pending_approval = prev_ap;
              msg_mut.status = prev_status;
              msg_mut.error = prev_error;
              msg_mut.stage_label = prev_stage;
              return Err(err);
            }
            if resolved_locally {
              if let Some(ref target_device_id) = remote_target {
                Self::spawn_self_hosted_event_push(
                  app,
                  &locked.store.settings.webdav,
                  &self.self_hosted_rt,
                  "remote_approval_decision",
                  format!("{}:{}:{}", target_device_id, ap_id, clean_decision),
                  crate::self_hosted_sync::SyncEventPayload::RemoteApprovalDecision {
                    target_device_id: target_device_id.clone(),
                    provider_id: key.provider_id.clone(),
                    account_uuid: uuid.clone(),
                    msg_id: msg_id.to_string(),
                    approval_id: ap_id.clone(),
                    decision: clean_decision.clone(),
                  },
                );
              }
            }
            let snap = Self::snapshot_from_locked(&locked);
            out_res = (true, Some(ap_id), Some(snap), remote_target);
          }
        }
      }
      out_res
    };
    if is_desktop_approval {
      if let Some(snap) = desktop_snap_opt {
        self.emit_snapshot(app, &snap);
      }
      let _ = (desktop_approval_id, remote_target_opt);
      return Ok(self.get_snapshot().await);
    }

    let (proxy_url, timezone, orig_content, bound_thread_url, approval, base_text, snap) = {
      let mut locked = self.inner.lock().await;
      let spec = resolve_provider(&provider_id)
        .ok_or_else(|| "未找到对应的服务配置".to_string())?;
      let acc = locked
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
        .ok_or_else(|| format!("未找到对应的 {} 账号", spec.info.short_name))?
        .clone();
      if acc.auth_state != AuthState::Authenticated {
        return Err(format!("请先完成该 {} 账号的登录授权", spec.info.short_name));
      }
      let proxy_url = Self::resolve_account_effective_proxy(&locked.store, &acc)?;
      let timezone = acc.timezone.clone();
      let pos = locked
        .store
        .cue_direct_chats
        .iter()
        .position(|c| {
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id
            && c.account_uuid == uuid
        })
        .ok_or_else(|| "未找到对应的单聊会话记录".to_string())?;
      let bound_thread = locked.store.cue_direct_chats[pos].thread_url.clone();
      let msg_idx = locked.store.cue_direct_chats[pos]
        .messages
        .iter()
        .position(|m| m.id == msg_id && m.role == "assistant")
        .ok_or_else(|| "未找到对应的授权消息".to_string())?;
      let orig_content = locked.store.cue_direct_chats[pos]
        .messages[..msg_idx]
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.clone())
        .unwrap_or_default();
      let approval = locked.store.cue_direct_chats[pos].messages[msg_idx]
        .pending_approval
        .take()
        .ok_or_else(|| "当前消息没有待处理的授权请求".to_string())?;
      let base_text = locked.store.cue_direct_chats[pos].messages[msg_idx]
        .content
        .clone();
      let msg_mut = &mut locked.store.cue_direct_chats[pos].messages[msg_idx];
      msg_mut.status = GroupReplyStatus::Streaming;
      msg_mut.error = None;
      msg_mut.stage_label = Some(if clean_decision.to_ascii_lowercase().contains("deny") {
        "已拒绝，等待回复…".to_string()
      } else {
        "已授权，继续执行…".to_string()
      });
      locked.persist()?;
      let snap = Self::snapshot_from_locked(&locked);
      (proxy_url, timezone, orig_content, bound_thread, approval, base_text, snap)
    };
    self.emit_snapshot(app, &snap);

    let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel::<()>();
    {
      if let Ok(mut map) = self.direct_inflight_cancels.lock() {
        map.insert((key.provider_id.clone(), key.uuid.clone(), msg_id.to_string()), cancel_tx);
      }
    }

    let mgr = Arc::clone(self);
    let app_handle = app.clone();
    let mid = msg_id.to_string();
    tauri::async_runtime::spawn(async move {
      let cancel_key = (key.provider_id.clone(), key.uuid.clone(), mid.clone());
      let cookie_header = mgr
        .read_protocol_cookie_header_for_key(&app_handle, &key)
        .await
        .unwrap_or_default();
      if cookie_header.trim().is_empty() {
        if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
          map.remove(&cancel_key);
        }
        mgr
          .update_direct_reply(
            &app_handle,
            &key.provider_id,
            &key.uuid,
            &mid,
            GroupReplyStatus::NeedsAuth,
            None,
            Some(Some("未读取到登录 Cookie，请切回网页端刷新或重新登录".to_string())),
            None,
            None,
            Some(None),
            true,
          )
          .await;
        return;
      }

      let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
      let mgr_prog = Arc::clone(&mgr);
      let app_prog = app_handle.clone();
      let pid_prog = key.provider_id.clone();
      let uuid_prog = key.uuid.clone();
      let mid_prog = mid.clone();
      let base_prog = base_text.clone();
      let fwd_handle = tauri::async_runtime::spawn(async move {
        let mut last_emit = std::time::Instant::now()
          .checked_sub(std::time::Duration::from_secs(1))
          .unwrap_or_else(std::time::Instant::now);
        let mut latest_text: Option<String> = None;
        while let Some(partial) = prog_rx.recv().await {
          let merged = merge_protocol_reply_text(&base_prog, &partial);
          latest_text = Some(merged);
          if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
            if let Some(txt) = latest_text.take() {
              last_emit = std::time::Instant::now();
              mgr_prog
                .update_direct_reply(
                  &app_prog,
                  &pid_prog,
                  &uuid_prog,
                  &mid_prog,
                  GroupReplyStatus::Streaming,
                  Some(txt),
                  None,
                  None,
                  None,
                  None,
                  false,
                )
                .await;
            }
          }
        }
        if let Some(txt) = latest_text {
          mgr_prog
            .update_direct_reply(
              &app_prog,
              &pid_prog,
              &uuid_prog,
              &mid_prog,
              GroupReplyStatus::Streaming,
              Some(txt),
              None,
              None,
              None,
              None,
              false,
            )
            .await;
        }
      });

      let outcome_opt = tokio::select! {
        _ = &mut cancel_rx => None,
        res = async {
          let _muse_turn = mgr.lock_muse_turn(&key).await;
          let scoped_approval_context = {
            let locked = mgr.inner.lock().await;
            super::approval::approval_context_for_direct_assistant_locked(&locked, &key, &mid)
              .or_else(|| super::approval::hold_context_if_scoped_work_locked(&locked, &key))
          };
          let initial_outcome = if key.provider_id.is_hark() {
            let cid = approval
              .conversation_id
              .as_deref()
              .filter(|s| !s.trim().is_empty())
              .map(ToString::to_string)
              .or_else(|| bound_thread_url.as_deref().and_then(crate::protocol_hark::parse_hark_cid_from_thread_url))
              .unwrap_or_default();
            let did = approval.dispatch_id.as_deref().unwrap_or("");
            crate::protocol_hark::resolve_approval_and_resume(
              proxy_url.as_ref(),
              &cookie_header,
              &cid,
              did,
              &approval.approval_id,
              &clean_decision,
              Some(prog_tx.clone()),
            )
            .await
          } else if key.provider_id.is_muse() {
            // Re-check inside the spawned task as well: the entry gate ran
            // before the cookie read, so a revocation landing during that
            // await is caught here and surfaces as a still-pending outcome
            // which puts the message back to WaitingApproval for recheck.
            let attempt_still_authorized =
              if let Some(ref attempt_key) = scoped_attempt_key {
                let locked = mgr.inner.lock().await;
                crate::approval_policy::captured_attempt_still_authorized(
                  &locked.store.approval_actions,
                  &locked.store.approval_grants,
                  &locked.store.work_orders,
                  attempt_key,
                  now_ms(),
                )
              } else {
                true
              };
            let scoped_action_key = if !attempt_still_authorized {
              None
            } else if let Some(ref attempt_key) = scoped_attempt_key {
              Some(attempt_key.clone())
            } else if let Some(context) = scoped_approval_context.as_ref() {
              let locked = mgr.inner.lock().await;
              crate::approval_policy::pending_reserved_action_key(
                &locked.store.approval_actions,
                &locked.store.approval_grants,
                &approval.approval_id,
                &context.work_order_id,
              )
            } else {
              None
            };
            if !attempt_still_authorized {
              crate::protocol_client::ProtocolOutcome::NeedsApproval {
                partial_text: String::new(),
                thread_url: None,
                approval: approval.clone(),
              }
            } else {
            let (outcome, report) =
              crate::protocol_muse::resolve_approval_and_resume_in_session_reporting(
                proxy_url.as_ref(),
                &cookie_header,
                approval.conversation_id.as_deref(),
                &approval.approval_id,
                &clean_decision,
                approval.message_revision,
                approval.allow_always_scope.as_deref(),
                None,
                Some(prog_tx.clone()),
              )
              .await;
            if let (Some(action_key), Some(report)) = (scoped_action_key, report) {
              let note = report
                .error
                .clone()
                .unwrap_or_else(|| format!("Muse 审批回执 HTTP {}", report.status));
              mgr.finalize_scoped_protocol_decision(
                &action_key,
                super::approval::approval_receipt_status(
                  report.status,
                  report.error.as_deref(),
                ),
                report.status.min(u32::MAX as u64) as u32,
                &note,
              )
              .await;
            }
            outcome
            }
          } else {
            crate::protocol_client::ProtocolOutcome::FallbackWebView("该服务暂不支持原地授权确认".to_string())
          };
          auto_resolve_protocol_approvals(
            &key.provider_id,
            proxy_url.as_ref(),
            &cookie_header,
            bound_thread_url.as_deref(),
            &mgr.auto_approve,
            !is_negative_approval_decision(&clean_decision),
            initial_outcome,
            Some(prog_tx),
            scoped_approval_context
              .as_ref()
              .map(|context| (mgr.as_ref(), context)),
          )
          .await
        } => Some(res),
      };

      if let Ok(mut map) = mgr.direct_inflight_cancels.lock() {
        map.remove(&cancel_key);
      }
      if outcome_opt.is_none() {
        fwd_handle.abort();
        let _ = mgr.finalize_cancelled_direct_reply(&app_handle, &key, &mid).await;
        return;
      }
      let _ = fwd_handle.await;

      match outcome_opt.unwrap() {
        crate::protocol_client::ProtocolOutcome::Ok(reply) => {
          let final_text = merge_protocol_reply_text(&base_text, &reply.text);
          let media = if reply.media.is_empty() {
            None
          } else {
            Some(reply.media)
          };
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &mid,
              GroupReplyStatus::Done,
              Some(final_text.clone()),
              Some(None),
              media,
              reply.thread_url,
              Some(None),
              true,
            )
            .await;
          let has_desktop_actions =
            !crate::desktop_tools::parse_desktop_action_blocks(&key.provider_id, &final_text).is_empty();
          mgr
            .handle_direct_reply_note_actions(
              &app_handle,
              &key,
              &proxy_url,
              &timezone,
              &None,
              &orig_content,
              &mid,
              &final_text,
              !has_desktop_actions,
            )
            .await;
          mgr
            .handle_direct_reply_desktop_actions(
              &app_handle,
              &key,
              &proxy_url,
              &timezone,
              &orig_content,
              &mid,
              &final_text,
            )
            .await;
          let mgr_q = Arc::clone(&mgr);
          let app_q = app_handle.clone();
          let key_q = key.clone();
          tauri::async_runtime::spawn(async move {
            let _ = mgr_q.refresh_lightweight_account_status(&app_q, key_q, false).await;
          });
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          mgr.invalidate_windows_protocol_cookie_cache(&base_account_key(&key));
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &mid,
              GroupReplyStatus::NeedsAuth,
              None,
              Some(Some(msg)),
              None,
              None,
              Some(None),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval: next_ap,
        } => {
          let merged = merge_protocol_reply_text(&base_text, &partial_text);
          let partial_opt = if merged.trim().is_empty() {
            None
          } else {
            Some(merged)
          };
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &mid,
              GroupReplyStatus::WaitingApproval,
              partial_opt,
              Some(None),
              None,
              thread_url,
              Some(Some(next_ap)),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) => {
          mgr
            .update_direct_reply(
              &app_handle,
              &key.provider_id,
              &key.uuid,
              &mid,
              GroupReplyStatus::Error,
              None,
              Some(Some(msg)),
              None,
              None,
              Some(None),
              true,
            )
            .await;
        }
      }
    });

    Ok(snap)
  }

  pub async fn resolve_group_approval(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    msg_id: String,
    decision: String,
    input_text: Option<String>,
    scoped_attempt_key: Option<String>,
  ) -> Result<ManagerSnapshot, String> {
    let clean_decision = decision.trim().to_string();
    if clean_decision.is_empty() {
      return Err("审批决策参数不能为空".to_string());
    }
    if let Some(ref attempt_key) = scoped_attempt_key {
      let still_authorized = {
        let locked = self.inner.lock().await;
        crate::approval_policy::captured_attempt_still_authorized(
          &locked.store.approval_actions,
          &locked.store.approval_grants,
          &locked.store.work_orders,
          attempt_key,
          now_ms(),
        )
      };
      if !still_authorized {
        return Err("受控自动审批授权已在途中失效，暂停该自动动作待回查".to_string());
      }
    }

    let (
      approval,
      member_key,
      base_text,
      bound_thread_url,
      proxy_url,
      app_data_dir,
      msg_hop_depth,
      last_user_msg_id,
      last_user_content,
      snap,
            scoped_context,
    ) = {
      let mut locked = self.inner.lock().await;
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
        .ok_or_else(|| "未找到对应的群聊消息".to_string())?;
      let msg_hop_depth = locked.store.group_chats[g_idx].messages[msg_idx].hop_depth;
      let group = &locked.store.group_chats[g_idx];
      let (last_user_msg_id, last_user_content) = group.messages[msg_idx].task.as_ref()
        .map(|task| (task.user_msg_id.clone(), task.prompt.clone()))
        .or_else(|| group.messages[..msg_idx].iter().rev().find(|m| m.role == "user")
          .map(|m| (m.id.clone(), m.content.clone())))
        .unwrap_or_default();
      let pending_ref = locked.store.group_chats[g_idx].messages[msg_idx]
        .pending_approval
        .as_ref()
        .ok_or_else(|| "当前消息没有待处理的交互或授权请求".to_string())?;
      let member_key = locked.store.group_chats[g_idx].messages[msg_idx]
        .sender
        .clone()
        .ok_or_else(|| "找不到该消息对应的成员".to_string())?;
      let is_webview_bridge =
        pending_ref.provider == "webview_input" || pending_ref.provider == "webview_click";
      let is_desktop_control = pending_ref.provider == "desktop";
      let proxy_url = if is_webview_bridge || is_desktop_control {
        None
      } else {
        let acc = Self::find_group_member_account_locked(&locked, &member_key)
          .ok_or_else(|| "未找到该成员对应的账号记录".to_string())?
          .clone();
        if acc.auth_state != AuthState::Authenticated {
          return Err("请先完成该账号的登录授权".to_string());
        }
        Self::resolve_account_effective_proxy(&locked.store, &acc)?
      };
      if locked.store.group_chats[g_idx].messages[msg_idx]
        .pending_approval
        .as_ref()
        .is_some_and(|ap| ap.provider == "desktop")
      {
        let (prev_ap, prev_status, prev_error) = {
          let ap_id = locked.store.group_chats[g_idx].messages[msg_idx]
            .pending_approval
            .as_ref()
            .map(|ap| ap.approval_id.clone())
            .unwrap_or_default();
          let resolved_desktop = crate::desktop_tools::resolve_pending_desktop_approval(&ap_id, &clean_decision);
          let msg_mut = &mut locked.store.group_chats[g_idx].messages[msg_idx];
          let prev_ap = msg_mut.pending_approval.take();
          let prev_status = msg_mut.status;
          let prev_error = msg_mut.error.clone();
          if resolved_desktop {
            msg_mut.status = GroupReplyStatus::Streaming;
            msg_mut.error = None;
          } else {
            msg_mut.status = GroupReplyStatus::Error;
            msg_mut.error = Some("该桌面审批会话已失效，请重新发起请求".to_string());
          }
          (prev_ap, prev_status, prev_error)
        };
        if let Err(err) = locked.persist() {
          let msg_mut = &mut locked.store.group_chats[g_idx].messages[msg_idx];
          msg_mut.pending_approval = prev_ap;
          msg_mut.status = prev_status;
          msg_mut.error = prev_error;
          return Err(err);
        }
        let snap = Self::snapshot_from_locked(&locked);
        drop(locked);
        self.emit_snapshot(app, &snap);
        return Ok(snap);
      }

      let prev_ap = locked.store.group_chats[g_idx].messages[msg_idx].pending_approval.take();
      let approval = prev_ap
        .clone()
        .ok_or_else(|| "当前消息没有待处理的交互或授权请求".to_string())?;
      let base_text = locked.store.group_chats[g_idx].messages[msg_idx]
        .content
        .clone();
      let bound_thread = locked.store.group_chats[g_idx]
        .thread_bindings
        .iter()
        .find(|tb| tb.member == member_key)
        .map(|tb| tb.thread_url.clone());

      let (prev_status, prev_error) = {
        let msg_mut = &mut locked.store.group_chats[g_idx].messages[msg_idx];
        let prev_status = msg_mut.status;
        let prev_error = msg_mut.error.clone();
        msg_mut.status = GroupReplyStatus::Streaming;
        msg_mut.error = None;
        (prev_status, prev_error)
      };
      if let Err(err) = locked.persist() {
        let msg_mut = &mut locked.store.group_chats[g_idx].messages[msg_idx];
        msg_mut.pending_approval = prev_ap;
        msg_mut.status = prev_status;
        msg_mut.error = prev_error;
        return Err(err);
      }
      let scoped_context = super::approval::approval_context_for_group_message_locked(
        &locked,
        &group_id,
        &member_key,
        &msg_id,
        &last_user_msg_id,
      )
      .or_else(|| super::approval::hold_context_if_scoped_work_locked(&locked, &member_key));
      let snap = Self::snapshot_from_locked(&locked);
      (
        approval,
        member_key,
        base_text,
        bound_thread,
        proxy_url,
        locked.app_data_dir.clone(),
        msg_hop_depth,
        last_user_msg_id,
        last_user_content,
        snap,
                scoped_context,
      )
    };
    self.emit_snapshot(app, &snap);

    if approval.provider == "webview_input" || approval.provider == "webview_click" {
      let sender_opt = self
        .group_webview_interactions
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&msg_id));
      let Some(tx) = sender_opt else {
        let err_msg = "交互会话已失效，请点击重试或切回网页端处理".to_string();
        self
          .update_group_message_state(
            app,
            &group_id,
            &msg_id,
            GroupReplyStatus::Error,
            None,
            Some(Some(err_msg.clone())),
            true,
          )
          .await;
        return Err(err_msg);
      };
      let _ = tx.send((clean_decision, input_text));
      return Ok(self.get_snapshot().await);
    }

    if approval.provider == "desktop" {
      crate::desktop_tools::resolve_pending_desktop_approval(
        &approval.approval_id,
        &clean_decision,
      );
      return Ok(self.get_snapshot().await);
    }

    let mgr = Arc::clone(self);
    let app_handle = app.clone();
    let gid = group_id.clone();
    let mid = msg_id.clone();
    tauri::async_runtime::spawn(async move {
      let base_key = base_account_key(&member_key);
      let cookie_header = mgr
        .read_protocol_cookie_header_for_key(&app_handle, &base_key)
        .await
        .unwrap_or_default();
      if cookie_header.trim().is_empty() {
        mgr
          .update_group_message_state(
            &app_handle,
            &gid,
            &mid,
            GroupReplyStatus::NeedsAuth,
            None,
            Some(Some("未读取到登录 Cookie，请切回网页端刷新或重新登录".to_string())),
            true,
          )
          .await;
        return;
      }

      let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
      let mgr_prog = Arc::clone(&mgr);
      let app_prog = app_handle.clone();
      let gid_prog = gid.clone();
      let mid_prog = mid.clone();
      let base_prog = base_text.clone();
      let fwd_handle = tauri::async_runtime::spawn(async move {
        let mut last_emit = std::time::Instant::now()
          .checked_sub(std::time::Duration::from_secs(1))
          .unwrap_or_else(std::time::Instant::now);
        let mut latest_text: Option<String> = None;
        while let Some(partial) = prog_rx.recv().await {
          latest_text = Some(merge_protocol_reply_text(&base_prog, &partial));
          if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
            if let Some(txt) = latest_text.take() {
              last_emit = std::time::Instant::now();
              let _ = mgr_prog
                .update_group_message_state(
                  &app_prog,
                  &gid_prog,
                  &mid_prog,
                  GroupReplyStatus::Streaming,
                  Some(txt),
                  None,
                  false,
                )
                .await;
            }
          }
        }
        if let Some(txt) = latest_text {
          let _ = mgr_prog
            .update_group_message_state(
              &app_prog,
              &gid_prog,
              &mid_prog,
              GroupReplyStatus::Streaming,
              Some(txt),
              None,
              false,
            )
            .await;
        }
      });

      let member_lock = {
        let mut locked = mgr.inner.lock().await;
        Arc::clone(
          locked
            .group_member_locks
            .entry(base_account_key(&member_key))
            .or_default(),
        )
      };
      let _member_guard = member_lock.lock_owned().await;
      let initial_outcome = if member_key.provider_id.is_hark() {
        let cid = approval
          .conversation_id
          .as_deref()
          .filter(|s| !s.trim().is_empty())
          .map(ToString::to_string)
          .or_else(|| bound_thread_url.as_deref().and_then(crate::protocol_hark::parse_hark_cid_from_thread_url))
          .unwrap_or_default();
        let did = approval.dispatch_id.as_deref().unwrap_or("");
        crate::protocol_hark::resolve_approval_and_resume(
          proxy_url.as_ref(),
          &cookie_header,
          &cid,
          did,
          &approval.approval_id,
          &clean_decision,
          Some(prog_tx.clone()),
        )
        .await
      } else if member_key.provider_id.is_muse() {
                let attempt_still_authorized =
                    if let Some(ref attempt_key) = scoped_attempt_key {
                        let locked = mgr.inner.lock().await;
                        crate::approval_policy::captured_attempt_still_authorized(
                            &locked.store.approval_actions,
                            &locked.store.approval_grants,
                            &locked.store.work_orders,
                            attempt_key,
                            now_ms(),
                        )
                    } else {
                        true
                    };
                if !attempt_still_authorized {
                    crate::protocol_client::ProtocolOutcome::NeedsApproval {
                        partial_text: String::new(),
                        thread_url: None,
                        approval: approval.clone(),
                    }
                } else {
                let scoped_action_key = if let Some(ref attempt_key) = scoped_attempt_key {
                    Some(attempt_key.clone())
                } else if let Some(context) = scoped_context.as_ref() {
                    let locked = mgr.inner.lock().await;
                    crate::approval_policy::pending_reserved_action_key(
                        &locked.store.approval_actions,
                        &locked.store.approval_grants,
                        &approval.approval_id,
                        &context.work_order_id,
                    )
                } else {
                    None
                };
                let (outcome, report) =
                    crate::protocol_muse::resolve_approval_and_resume_in_session_reporting(
                        proxy_url.as_ref(),
                        &cookie_header,
                        approval.conversation_id.as_deref(),
                        &approval.approval_id,
                        &clean_decision,
                        approval.message_revision,
                        approval.allow_always_scope.as_deref(),
                        None,
                        Some(prog_tx.clone()),
                    )
                    .await;
                if let (Some(action_key), Some(report)) = (scoped_action_key, report) {
                    let note = report
                        .error
                        .clone()
                        .unwrap_or_else(|| format!("Muse 审批回执 HTTP {}", report.status));
                    mgr.finalize_scoped_protocol_decision(
                        &action_key,
                        super::approval::approval_receipt_status(
                            report.status,
                            report.error.as_deref(),
                        ),
                        report.status.min(u32::MAX as u64) as u32,
                        &note,
                    )
                    .await;
                }
                outcome
                }
      } else {
        crate::protocol_client::ProtocolOutcome::FallbackWebView("该服务暂不支持原地授权确认".to_string())
      };

      let outcome = auto_resolve_protocol_approvals(
        &member_key.provider_id,
        proxy_url.as_ref(),
        &cookie_header,
        bound_thread_url.as_deref(),
        &mgr.auto_approve,
        !is_negative_approval_decision(&clean_decision),
        initial_outcome,
        Some(prog_tx),
                scoped_context
                    .as_ref()
                    .map(|context| (mgr.as_ref(), context)),
      )
      .await;
      drop(_member_guard);
      let _ = fwd_handle.await;

      match outcome {
        crate::protocol_client::ProtocolOutcome::Ok(reply) => {
          if let Some(new_thread) = reply.thread_url {
            mgr
              .save_group_thread_url_binding(&app_handle, &gid, &member_key, new_thread)
              .await;
          }
          if !reply.media.is_empty() {
            let cached = Self::cache_group_media_attachments(
              &app_data_dir,
              &member_key.provider_id,
              proxy_url.as_ref(),
              &cookie_header,
              reply.media,
            )
            .await;
            mgr
              .update_group_message_media(&app_handle, &gid, &mid, cached)
              .await;
          }
          let final_text = merge_protocol_reply_text(&base_text, &reply.text);
          let updated_done = mgr
            .update_group_message_state(
              &app_handle,
              &gid,
              &mid,
              GroupReplyStatus::Done,
              Some(final_text.clone()),
              Some(None),
              true,
            )
            .await;
          if !updated_done {
            return;
          }
          let mut workflow_resume_mid = mid.clone();
          if !member_key.provider_id.is_external() {
            if let Some((followup_prompt, followup_atts, aborted)) = mgr
              .process_desktop_actions_for_group(&app_handle, &gid, &member_key, &mid, &final_text)
              .await
            {
              if aborted {
                let combined = format!("{final_text}\n\n---\n{followup_prompt}");
                let _ = mgr
                  .update_group_message_state(
                    &app_handle,
                    &gid,
                    &mid,
                    GroupReplyStatus::Done,
                    Some(combined),
                    Some(None),
                    true,
                  )
                  .await;
              } else if let Some(followup_msg_id) = mgr
                .append_group_desktop_followup_message(
                  &app_handle,
                  &gid,
                  &mid,
                  &member_key,
                  msg_hop_depth,
                  "已执行桌面操作，等待继续…",
                )
                .await
              {
                crate::desktop_tools::push_group_followup_attachments(
                  followup_msg_id.clone(),
                  followup_atts,
                );
                let _ = Box::pin(mgr.run_group_member_turn_inner(
                  &app_handle,
                  &gid,
                  &member_key,
                  &followup_msg_id,
                  &last_user_msg_id,
                  &last_user_content,
                  Some(followup_prompt.as_str()),
                  None,
                  None,
                  msg_hop_depth,
                  false,
                ))
                .await;
                workflow_resume_mid = followup_msg_id;
              }
            }
          }
          mgr.resume_group_workflow_after_recovery(&app_handle, &gid, &workflow_resume_mid).await;
        }
        crate::protocol_client::ProtocolOutcome::NeedsAuth(msg) => {
          mgr.invalidate_windows_protocol_cookie_cache(&base_account_key(&member_key));
          mgr
            .update_group_message_state(
              &app_handle,
              &gid,
              &mid,
              GroupReplyStatus::NeedsAuth,
              None,
              Some(Some(msg)),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::NeedsApproval {
          partial_text,
          thread_url,
          approval: next_ap,
        } => {
          if let Some(new_thread) = thread_url {
            mgr
              .save_group_thread_url_binding(&app_handle, &gid, &member_key, new_thread)
              .await;
          }
          let merged = merge_protocol_reply_text(&base_text, &partial_text);
          let partial_opt = if merged.trim().is_empty() {
            None
          } else {
            Some(merged)
          };
          mgr
            .update_group_message_approval_state(
              &app_handle,
              &gid,
              &mid,
              GroupReplyStatus::WaitingApproval,
              partial_opt,
              Some(None),
              Some(Some(next_ap)),
              true,
            )
            .await;
        }
        crate::protocol_client::ProtocolOutcome::FallbackWebView(msg) => {
          mgr
            .update_group_message_state(
              &app_handle,
              &gid,
              &mid,
              GroupReplyStatus::Error,
              None,
              Some(Some(msg)),
              true,
            )
            .await;
        }
      }
    });

    Ok(snap)
  }

  pub async fn clear_cue_direct_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_uuid: &str,
  ) -> Result<ManagerSnapshot, String> {
    self.clear_direct_chat(app, "cue", raw_uuid, false).await
  }

  pub(super) fn build_topic_title_from_messages(messages: &[crate::storage::GroupChatMessage]) -> String {
    let first_user = messages
      .iter()
      .find(|m| m.role == "user" && !m.content.trim().is_empty())
      .or_else(|| messages.iter().find(|m| !m.content.trim().is_empty()))
      .map(|m| m.content.split_whitespace().collect::<Vec<_>>().join(" "));
    match first_user {
      Some(txt) if !txt.trim().is_empty() => {
        let mut chars = txt.trim().chars();
        let head: String = chars.by_ref().take(24).collect();
        if chars.next().is_some() {
          format!("{head}…")
        } else {
          head
        }
      }
      _ => "历史话题".to_string(),
    }
  }

  pub(super) fn bind_cue_chat_to_role(chat: &mut CueDirectChatRecord, prof: &crate::storage::CueAgentProfile) {
    let target_topic_id = format!("cue-agent-{}", prof.agent_uid);
    if chat.active_topic_id.as_deref() != Some(target_topic_id.as_str()) {
      Self::archive_current_direct_topic(chat);
      if let Some(pos) = chat.archived_topics.iter().position(|t| t.id == target_topic_id) {
        let restored = chat.archived_topics.remove(pos);
        chat.active_topic_id = Some(restored.id);
        chat.active_topic_title = Some(prof.name.clone());
        chat.thread_url = restored
          .thread_url
          .or_else(|| Some(format!("https://cue.im/chat/{}", prof.session_uid)));
        chat.last_remote_event_id = restored.last_remote_event_id;
        chat.messages = restored.messages;
      } else {
        chat.active_topic_id = Some(target_topic_id);
        chat.active_topic_title = Some(prof.name.clone());
        chat.thread_url = Some(format!("https://cue.im/chat/{}", prof.session_uid));
        chat.last_remote_event_id = None;
        chat.messages.clear();
      }
    } else if chat.thread_url.is_none() {
      chat.thread_url = Some(format!("https://cue.im/chat/{}", prof.session_uid));
    }
  }

  pub(super) fn archive_current_direct_topic(chat: &mut CueDirectChatRecord) {
    if chat.messages.is_empty() {
      return;
    }
    let topic_id = chat
      .active_topic_id
      .take()
      .filter(|s| !s.trim().is_empty())
      .unwrap_or_else(|| format!("topic-{}", Uuid::new_v4().simple()));
    let title = chat
      .active_topic_title
      .take()
      .filter(|s| !s.trim().is_empty())
      .unwrap_or_else(|| Self::build_topic_title_from_messages(&chat.messages));
    let archived = DirectChatTopic {
      id: topic_id.clone(),
      title,
      thread_url: chat.thread_url.take(),
      last_remote_event_id: chat.last_remote_event_id.take(),
      updated_at_ms: now_ms(),
      messages: std::mem::take(&mut chat.messages),
    };
    chat.archived_topics.retain(|t| t.id != topic_id);
    chat.archived_topics.insert(0, archived);
    business_report::trim_archives(chat);
  }

  pub async fn clear_direct_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    muse_side: bool,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    if provider_id.is_cue() {
      self.stop_cue_realtime_listener(&uuid);
    }
    if provider_id.is_dot() {
      self.cancel_dot_watcher(&format!("direct:{uuid}"));
    }
    let snap = {
      let mut locked = self.inner.lock().await;
      // Enter a fresh protocol topic without inspecting or importing a browser URL.
      if muse_side {
        if !provider_id.is_muse() {
          return Err("请选择已登录的 Muse".into());
        }
        if locked.store.cue_direct_chats.iter().any(|chat| {
          chat.provider_id.as_ref() == Some(&provider_id) && chat.account_uuid == uuid &&
            chat.messages.iter().any(|m| matches!(m.status, GroupReplyStatus::Queued |
              GroupReplyStatus::Sending | GroupReplyStatus::Streaming | GroupReplyStatus::WaitingApproval))
        }) {
          return Err("该席位仍在处理消息，请稍后再开旁聊".into());
        }
        let account = locked.store.accounts.iter_mut().find(|a|
          a.provider_id == provider_id && a.uuid == uuid && a.auth_state == AuthState::Authenticated
        ).ok_or_else(|| "席位已变更，请核对登录".to_string())?;
        account.lightweight_chat = true;
        locked.pending_open_urls.remove(&AccountKey { provider_id: provider_id.clone(), uuid: uuid.clone() });
      }
      let display_label = if provider_id.is_external() {
        locked
          .store
          .external_agents
          .iter()
          .find(|e| e.account_key() == AccountKey { provider_id: provider_id.clone(), uuid: uuid.clone() })
          .map(|e| e.name.clone())
          .unwrap_or_else(|| {
            if crate::storage::is_local_brain_channel_key(&AccountKey {
              provider_id: provider_id.clone(),
              uuid: uuid.clone(),
            }) {
              local_brain_display_name().to_string()
            } else {
              "API / CLI".to_string()
            }
          })
      } else {
        resolve_provider(&provider_id)
          .ok_or_else(|| "未找到对应的服务配置".to_string())?
          .info
          .short_name
      };
      if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
        c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &provider_id
          && c.account_uuid == uuid
      }) {
        Self::archive_current_direct_topic(chat);
        chat.active_topic_id = Some(format!("topic-{}", Uuid::new_v4().simple()));
        chat.active_topic_title = None;
        chat.thread_url = None;
        chat.last_remote_event_id = None;
        chat.messages.clear();
      }
      if provider_id.is_xiaodou() {
        locked.xiaodou_pending_clear.insert(AccountKey {
          provider_id: provider_id.clone(),
          uuid: uuid.clone(),
        });
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
      locked.notice = Some(format!("已归档并开启新的 {} 对话", display_label));
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn switch_direct_chat_topic(
    self: &Arc<Self>,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    topic_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    if provider_id.is_cue() {
      self.stop_cue_realtime_listener(&uuid);
    }
    if provider_id.is_dot() {
      self.cancel_dot_watcher(&format!("direct:{uuid}"));
    }
    let snap = {
      let mut locked = self.inner.lock().await;
      let chat = locked
        .store
        .cue_direct_chats
        .iter_mut()
        .find(|c| {
          c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &provider_id
            && c.account_uuid == uuid
        })
        .ok_or_else(|| "未找到对应的直聊记录".to_string())?;
      let pos = chat
        .archived_topics
        .iter()
        .position(|t| t.id == topic_id)
        .ok_or_else(|| "未找到目标历史话题".to_string())?;
      let target = chat.archived_topics.remove(pos);
      Self::archive_current_direct_topic(chat);
      let switched_title = target.title.clone();
      let role_agent_uid = target.id.strip_prefix("cue-agent-").map(str::to_string);
      chat.active_topic_id = Some(target.id);
      chat.active_topic_title = Some(target.title);
      chat.thread_url = target.thread_url;
      chat.last_remote_event_id = target.last_remote_event_id;
      chat.messages = target.messages;
      if provider_id.is_cue() {
        if let Some(agent_uid) = role_agent_uid {
          if let Some(acc) = locked
            .store
            .accounts
            .iter_mut()
            .find(|a| a.provider_id.is_cue() && a.uuid == uuid)
          {
            if acc.cue_agents.iter().any(|p| p.agent_uid == agent_uid) {
              acc.active_cue_agent_uid = Some(agent_uid);
            }
          }
        }
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
      locked.notice = Some(format!("已切换到话题：{}", switched_title));
      Self::snapshot_from_locked(&locked)
    };
    if provider_id.is_cue() {
      self.ensure_cue_realtime_listener(app, uuid);
    }
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn delete_direct_chat_topic(
    &self,
    app: &AppHandle,
    raw_provider: &str,
    raw_uuid: &str,
    topic_id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let provider_id = ProviderId::parse(raw_provider).ok_or_else(|| "无效的服务标识".to_string())?;
    let uuid = normalize_uuid(raw_uuid).ok_or_else(|| "无效的账号 UUID".to_string())?;
    let snap = {
      let mut locked = self.inner.lock().await;
      if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| {
        c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &provider_id
          && c.account_uuid == uuid
      }) {
        if topic_id == "__current__" {
          chat.messages.clear();
          chat.thread_url = None;
          chat.last_remote_event_id = None;
          chat.active_topic_id = None;
          chat.active_topic_title = None;
        } else {
          chat.archived_topics.retain(|t| t.id != topic_id);
        }
        locked.persist_metadata()?;
        self.mark_store_dirty();
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn save_prompt_template(
    &self,
    app: &AppHandle,
    id: Option<&str>,
    raw_shortcut: &str,
    raw_title: &str,
    raw_content: &str,
  ) -> Result<ManagerSnapshot, String> {
    let shortcut = raw_shortcut
      .trim()
      .trim_start_matches('/')
      .chars()
      .filter(|c| !c.is_whitespace())
      .take(24)
      .collect::<String>()
      .to_ascii_lowercase();
    let title = raw_title.trim().chars().take(40).collect::<String>();
    let content = raw_content.trim().chars().take(4000).collect::<String>();
    if shortcut.is_empty() {
      return Err("快捷命令不能为空".to_string());
    }
    if title.is_empty() {
      return Err("模板名称不能为空".to_string());
    }
    if content.is_empty() {
      return Err("模板内容不能为空".to_string());
    }
    let clean_id = id.map(str::trim).filter(|s| !s.is_empty());
    let snap = {
      let mut locked = self.inner.lock().await;
      if locked.store.prompt_templates.iter().any(|t| {
        t.shortcut.eq_ignore_ascii_case(&shortcut) && clean_id.is_none_or(|cid| t.id != cid)
      }) {
        return Err(format!("快捷指令 /{shortcut} 已存在"));
      }
      if let Some(target_id) = clean_id {
        if let Some(existing) = locked
          .store
          .prompt_templates
          .iter_mut()
          .find(|t| t.id == target_id)
        {
          existing.shortcut = shortcut;
          existing.title = title;
          existing.content = content;
        } else {
          locked.store.prompt_templates.push(PromptTemplate {
            id: target_id.to_string(),
            shortcut,
            title,
            content,
          });
        }
      } else {
        locked.store.prompt_templates.push(PromptTemplate {
          id: format!("tpl-{}", Uuid::new_v4().simple()),
          shortcut,
          title,
          content,
        });
      }
      locked.persist_metadata()?;
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub async fn delete_prompt_template(
    &self,
    app: &AppHandle,
    id: &str,
  ) -> Result<ManagerSnapshot, String> {
    let clean_id = id.trim();
    let snap = {
      let mut locked = self.inner.lock().await;
      let before = locked.store.prompt_templates.len();
      locked.store.prompt_templates.retain(|t| t.id != clean_id);
      if locked.store.prompt_templates.len() != before {
        locked.persist_metadata()?;
        self.mark_store_dirty();
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }
}

#[cfg(test)]
mod direct_desktop_decision_tests {
  use super::*;

  fn hosts() -> Vec<(String, String, String)> {
    vec![("cloud-02-id".to_string(), "云 02".to_string(), "Windows".to_string())]
  }

  #[test]
  fn explicit_desktop_request_includes_tools_and_resets_turn() {
    let decision = direct_desktop_turn_decision("请打开电脑上的微信并截图", &hosts(), DirectDesktopTurnKind::NewUser);
    assert!(decision.include_tools);
    assert!(decision.reset_session);
  }

  #[test]
  fn named_host_or_gui_request_includes_tools() {
    for text in ["请在云 02 上截图", "用云 02 查一下", "把这张图发到微信"] {
      let decision = direct_desktop_turn_decision(text, &hosts(), DirectDesktopTurnKind::NewUser);
      assert!(decision.include_tools, "{text}");
      assert!(decision.reset_session, "{text}");
    }
  }

  #[test]
  fn casual_chat_and_desktop_discussion_do_not_include_tools_but_reset() {
    for text in [
      "今天谁值班",
      "给我讲个笑话",
      "各自 VM 查云 02",
      "帮我写一篇微信软文",
      "怎么在电脑上截图",
      "Mac 和 Windows 哪个更适合办公",
      "远程电脑多少钱",
      "远程控制安全吗",
    ] {
      let decision = direct_desktop_turn_decision(text, &hosts(), DirectDesktopTurnKind::NewUser);
      assert!(!decision.include_tools, "{text}");
      assert!(decision.reset_session, "{text}");
    }
  }

  #[test]
  fn capture_request_needs_imperative_context() {
    assert!(direct_desktop_turn_decision("帮我截图", &hosts(), DirectDesktopTurnKind::NewUser).include_tools);
    assert!(direct_desktop_turn_decision("请截图", &hosts(), DirectDesktopTurnKind::NewUser).include_tools);
    assert!(!direct_desktop_turn_decision("这张截图很好看", &hosts(), DirectDesktopTurnKind::NewUser).include_tools);
  }

  #[test]
  fn retrying_same_turn_preserves_scoped_session_but_rechecks_intent() {
    let desktop_retry = direct_desktop_turn_decision(
      "请打开电脑上的微信并截图",
      &hosts(),
      DirectDesktopTurnKind::Retry,
    );
    assert!(desktop_retry.include_tools);
    assert!(!desktop_retry.reset_session);
    let casual_retry = direct_desktop_turn_decision("今天谁值班", &hosts(), DirectDesktopTurnKind::Retry);
    assert!(!casual_retry.include_tools);
    assert!(!casual_retry.reset_session);
  }

  #[test]
  fn desktop_tool_followup_keeps_tools_and_preserves_scoped_session() {
    assert!(direct_desktop_tool_followup("前缀\n[本机桌面控制执行结果]\n工具输出"));
    assert!(direct_desktop_tool_followup("[远程电脑执行结果]\n工具输出"));
    assert!(!direct_desktop_tool_followup("普通回复"));
    let decision = direct_desktop_turn_decision("现在闲聊", &hosts(), DirectDesktopTurnKind::ToolFollowup);
    assert!(decision.include_tools);
    assert!(!decision.reset_session);
  }
}

#[cfg(test)]
mod dot_direct_tests {
  use super::*;
  use serde_json::json;

  fn conversation() -> (AccountKey, CueDirectChatRecord) {
    let key = AccountKey { provider_id: ProviderId::dot(), uuid: "only".into() };
    let chat = serde_json::from_value(json!({
      "providerId":"dot", "accountUuid":"only","activeTopicId":"one",
      "threadUrl":"https://chatgpt.com/dots/bound",
      "messages":[{"id":"u","role":"user","targets":[key]},
                  {"id":"a","role":"assistant","sender":key,"status":"error"}]
    })).unwrap();
    (key, chat)
  }

  #[test]
  fn dot_direct_preserves_timeout_and_rechecks_only_its_account_and_topic() {
    let (mut key, mut chat) = conversation();
    assert!(dot_image_lookup(&chat, &key, "a").is_err());
    let receipt = crate::protocol_dot::DotFollowupMeta {
      room_id: "room".into(), sent_msg_id: Some("sent".into()), sent_req_id: "request".into(),
      baseline_msg_ids: HashSet::from(["skip-baseline".to_string()]),
      dot_member_user_ids: HashSet::from(["skip-member".to_string()]), initial_remote_ids: vec![],
    };
    remember_dot_turn(&mut chat, Some("u"), "a", &receipt);
    let json = serde_json::to_string(&chat).unwrap();
    assert!(!json.contains("skip-"));
    let mut restored: CueDirectChatRecord = serde_json::from_str(&json).unwrap();
    let original = dot_image_lookup(&restored, &key, "a").unwrap();
    assert_eq!(original.cursor(), Some("sent"));
    assert_eq!(original.receipt.as_ref().unwrap().1, "request");
    restored.active_topic_id = Some("two".into());
    assert!(original != dot_image_lookup(&restored, &key, "a").unwrap());
    key.uuid = "other".into();
    assert!(dot_image_lookup(&restored, &key, "a").is_err());
    key.uuid = "only".into();
    restored.messages[1].status = GroupReplyStatus::Streaming;
    assert!(dot_image_lookup(&restored, &key, "a").is_err());
    restored.messages[1].status = GroupReplyStatus::Done;
    restored.messages[1].remote_id = Some("ack".into());
    restored.messages[0].remote_id = None;
    restored.last_remote_event_id = None;
    assert_eq!(dot_image_lookup(&restored, &key, "a").unwrap().cursor(), Some("ack"));
  }

  #[test]
  fn dot_direct_lookup_follows_the_archived_topic_without_mixing_the_active_thread() {
    let (key, mut chat) = conversation();
    let receipt = crate::protocol_dot::DotFollowupMeta {
      room_id: "room".into(), sent_msg_id: Some("sent".into()), sent_req_id: "request".into(),
      baseline_msg_ids: HashSet::new(), dot_member_user_ids: HashSet::new(), initial_remote_ids: vec![],
    };
    remember_dot_turn(&mut chat, Some("u"), "a", &receipt);
    SessionManager::archive_current_direct_topic(&mut chat);
    chat.active_topic_id = Some("two".into());
    chat.thread_url = Some("https://chatgpt.com/dots/other".into());

    let lookup = dot_image_lookup(&chat, &key, "a").unwrap();
    assert_eq!(lookup.topic.as_deref(), Some("one"));
    assert_eq!(lookup.thread, "https://chatgpt.com/dots/bound");
    assert_eq!(lookup.cursor(), Some("sent"));
    assert_eq!(lookup.receipt.as_ref().unwrap().1, "request");
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn dot_original_cache_roundtrip_preserves_bytes_format_dimensions_and_reopen() {
    use base64::Engine as _;
    let root = std::env::temp_dir().join(format!("dot-roundtrip-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let source = root.join("source.png");
    image::RgbImage::new(2, 1).save(&source).unwrap();
    let bytes = std::fs::read(&source).unwrap();
    let data_url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes));
    let attachment: GroupMediaAttachment = serde_json::from_value(json!({
      "kind":"image","url":data_url,"mimeType":"image/png","name":"original.png"
    })).unwrap();

    let cached = SessionManager::cache_group_media_attachments(
      &root, &ProviderId::dot(), None, "", vec![attachment],
    ).await;
    assert_eq!(cached.len(), 1);
    let file = &cached[0];
    let name = file.local_path.as_deref().unwrap();
    assert_eq!(file.size_bytes, Some(bytes.len() as u64));
    assert_eq!(file.mime_type.as_deref(), Some("image/png"));
    assert_eq!(name.rsplit('.').next(), Some("png"));
    let cached_path = root.join("media_cache").join(name);
    assert_eq!(std::fs::read(&cached_path).unwrap(), bytes);
    assert_eq!(image::image_dimensions(&cached_path).unwrap(), (2, 1));
    assert!(cached_dot_image(&root, file));
    let reread = std::fs::read(&cached_path).unwrap();
    assert_eq!(reread, bytes);
    assert!(image::load_from_memory(&reread).is_ok());
    assert!(cached_dot_image(&root, file));
    std::fs::remove_dir_all(root).unwrap();
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn dot_interrupted_download_never_counts_as_cached_and_recovers_on_recache() {
    // 下载中断重开语义：完整文件被截断（模拟中断后的半成品落到最终名）、
    // 或只剩 .dl- 孤儿临时文件时，cached_dot_image 都必须判否，促使重新下载；
    // 重新缓存完整文件后恢复可用。
    let root = std::env::temp_dir().join(format!("dot-interrupt-{}", Uuid::new_v4()));
    std::fs::create_dir_all(root.join("media_cache")).unwrap();
    let source = root.join("source.png");
    image::RgbImage::new(2, 1).save(&source).unwrap();
    let bytes = std::fs::read(&source).unwrap();
    let file: GroupMediaAttachment = serde_json::from_value(json!({
      "kind":"image","url":"https://example.com/x.png","mimeType":"image/png","name":"cut.png","localPath":"cut.png"
    })).unwrap();
    // 情况一：最终名存在但内容截断
    let final_path = root.join("media_cache").join("cut.png");
    std::fs::write(&final_path, &bytes[..bytes.len()/2]).unwrap();
    assert!(!cached_dot_image(&root, &file));
    // 情况二：只剩 .dl- 孤儿临时文件、最终名缺失
    std::fs::remove_file(&final_path).unwrap();
    std::fs::write(root.join("media_cache").join("cut.png.dl-abcdef"), &bytes).unwrap();
    assert!(!cached_dot_image(&root, &file));
    // 重新缓存完整文件后恢复
    std::fs::write(&final_path, &bytes).unwrap();
    assert!(cached_dot_image(&root, &file));
    std::fs::remove_dir_all(root).unwrap();
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn dot_manual_original_cache_marks_user_file_and_rejects_bad_bytes_without_partial_file() {
    use base64::Engine as _;
    let root = std::env::temp_dir().join(format!("dot-manual-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let source = root.join("source.png");
    image::RgbImage::new(3, 2).save(&source).unwrap();
    let bytes = std::fs::read(&source).unwrap();
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let file = SessionManager::cache_manual_dot_original(&root, "验收 原图.png", "image/png", &encoded).await.unwrap();
    assert_eq!(file.provenance.as_deref(), Some("manual-user-file"));
    assert_eq!(file.content_sha256.as_deref().map(str::len), Some(64));
    assert_eq!(file.size_bytes, Some(bytes.len() as u64));
    assert!(cached_dot_image(&root, &file));
    let mut existing = vec![file.clone()];
    assert!(!super::media_cache::merge_dot_followup_media(&mut existing, vec![file.clone()]));
    assert_eq!(existing.len(), 1);
    let before = std::fs::read_dir(root.join("media_cache")).unwrap().count();
    assert!(SessionManager::cache_manual_dot_original(&root, "fake.png", "image/png", "aHRtbD0").await.is_err());
    assert!(SessionManager::cache_manual_dot_original(&root, "fake.txt", "text/plain", &encoded).await.is_err());
    let after = std::fs::read_dir(root.join("media_cache")).unwrap().count();
    assert_eq!(before, after);
    std::fs::remove_dir_all(root).unwrap();
  }

  #[cfg(desktop)]
  #[test]
  fn dot_direct_rejects_html_and_off_cache_paths() {
    let root = std::env::temp_dir().join(format!("dot-test-{}", Uuid::new_v4()));
    let dir = root.join("media_cache");
    std::fs::create_dir_all(&dir).unwrap();
    let mut file: GroupMediaAttachment = serde_json::from_value(json!({
      "kind":"image","url":"https://example.com/a.png","localPath":"a.png"
    })).unwrap();
    std::fs::write(dir.join("a.png"), b"<html>login instead of image</html>").unwrap();
    assert!(!cached_dot_image(&root, &file));
    std::fs::write(dir.join("a.png"), b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR").unwrap();
    assert!(!cached_dot_image(&root, &file));
    image::RgbImage::new(1, 1).save(dir.join("a.png")).unwrap();
    assert!(cached_dot_image(&root, &file));
    file.local_path = Some("../media_cache/a.png".into());
    assert!(!cached_dot_image(&root, &file));
    std::fs::remove_dir_all(root).unwrap();
  }
}
