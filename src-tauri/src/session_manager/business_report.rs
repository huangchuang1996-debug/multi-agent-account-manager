//! Local, explicitly enrolled 01 topic. No arbitrary prompts, switching, tools or retry.
use super::*;
use serde_json::{json, Value};

pub(super) const PROMPT:&str="五店日报接入 V1\n请仅用你已有飞书只读权限查询北京时间昨日五店非财务日报。只查运营指标，不读财务、顾客明细，不写表、不发消息、不新建定时任务。仅回纯文本，首行五店日报回执 V1，后每行9列英文逗号分隔，依次是门店,平台,业务日期YYYY-MM-DD,取数时间YYYY-MM-DDTHH:mm:ss+08:00,口径,作品编号,有效曝光,收藏次数,评论次数。门店限苏杭汇、江南公社、海屿季、芝小官、PARTYKING，平台限抖音来客、美团经营宝、抖音、小红书，PARTYKING不含美团。口径填门店或作品，门店口径作品编号留空。指标非负整数，缺失留空，不能编造。不加表头、不加代码块。没有可用数据则只回复原因。";
const ALIAS: &str = "01 · 视频剪辑 Kevi";
const DAY: u64 = 86400000;
fn date(ms: u64) -> u64 {
  ms.saturating_add(8 * 3600000) / DAY
}
fn due(ms: u64, last: u64) -> bool {
  date(ms) > last && (ms + 8 * 3600000) % DAY >= 570 * 60000
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Enrollment {
  account: String,
  topic: String,
  first: String,
  last: u64,
}

fn persist(path: &std::path::Path, cfg: &Enrollment) -> Result<(), String> {
  use std::io::Write;
  let tmp = path.with_extension(format!("tmp-{}", Uuid::new_v4()));
  let mut f = std::fs::OpenOptions::new()
    .create_new(true)
    .write(true)
    .open(&tmp)
    .map_err(|_| "无法创建日报登记")?;
  let data = serde_json::to_vec(cfg).map_err(|_| "无法生成日报登记")?;
  f.write_all(&data)
    .and_then(|_| f.sync_all())
    .map_err(|_| "无法保存日报登记")?;
  drop(f);
  std::fs::rename(&tmp, path).map_err(|_| "无法更新日报登记".to_string())
}

fn choose<'a>(chat: &'a mut CueDirectChatRecord, id: &str) -> Option<&'a mut Vec<GroupChatMessage>> {
  if !id.starts_with("topic-") {
    return None;
  }
  let active = chat.active_topic_id.as_deref() == Some(id);
  let count = chat.archived_topics.iter().filter(|t| t.id == id).count();
  if count + usize::from(active) != 1 {
    return None;
  }
  if active {
    Some(&mut chat.messages)
  } else {
    chat
      .archived_topics
      .iter_mut()
      .find(|t| t.id == id)
      .map(|t| &mut t.messages)
  }
}
fn valid_turns(ms: &[GroupChatMessage], key: &AccountKey, first: &str) -> bool {
  !ms.is_empty()
    && !first.is_empty()
    && ms[0].id == first
    && ms.len() % 2 == 0
    && ms.chunks_exact(2).all(|pair| {
      let (q, a) = (&pair[0], &pair[1]);
      q.role == "user"
        && q.sender.is_none()
        && q.targets.as_slice() == std::slice::from_ref(key)
        && q.content.lines().next() == Some("五店日报接入 V1")
        && q.reply_to_id.is_none()
        && a.role == "assistant"
        && a.sender.as_ref() == Some(key)
        && a.reply_to_id.as_ref().is_none_or(|id| id == &q.id)
        && pair.iter().all(|m| {
          m.status == GroupReplyStatus::Done
            && m.media.is_empty()
            && m.auto_routed_channel.is_none()
            && m.error.is_none()
            && m.pending_approval.is_none()
        })
    })
}
fn message_pair(key: &AccountKey, now: u64) -> (GroupChatMessage, GroupChatMessage) {
  let q = GroupChatMessage {
    id: Uuid::new_v4().to_string(),
    role: "user".into(),
    sender: None,
    sender_name: "我".into(),
    content: PROMPT.into(),
    created_at_ms: now,
    status: GroupReplyStatus::Done,
    targets: vec![key.clone()],
    error: None,
    stage_label: None,
    hop_depth: 0,
    auto_routed_channel: None,
    media: vec![],
    pending_approval: None,
    remote_id: None,
    note_actions: vec![],
    reply_to_id: None,
    task: None,
  };
  let a = GroupChatMessage {
    id: Uuid::new_v4().to_string(),
    role: "assistant".into(),
    sender: Some(key.clone()),
    sender_name: ALIAS.into(),
    content: String::new(),
    created_at_ms: now + 1,
    status: GroupReplyStatus::Sending,
    targets: vec![],
    reply_to_id: Some(q.id.clone()),
    ..q.clone()
  };
  (q, a)
}

fn select_report(chat: &CueDirectChatRecord) -> Result<(String, String), String> {
  let marker = |ms: &[GroupChatMessage]| {
    ms.first()
      .filter(|m| m.role == "user" && m.content.lines().next() == Some("五店日报接入 V1"))
      .map(|m| m.id.clone())
  };
  if let Some(id) = marker(&chat.messages) {
    return chat
      .active_topic_id
      .as_ref()
      .filter(|t| t.starts_with("topic-"))
      .map(|t| (t.clone(), id))
      .ok_or_else(|| "首次日报需先在 01 新建下一话题以归档，再启用".into());
  }
  let mut candidates = chat
    .archived_topics
    .iter()
    .filter_map(|t| marker(&t.messages).map(|first| (t.id.clone(), first)));
  let route = candidates.next().ok_or("需先在 01 独立旁聊发起日报接入")?;
  if candidates.next().is_some() {
    return Err("存在多份日报话题，请先在 01 打开目标日报再启用".into());
  }
  Ok(route)
}

impl SessionManager {
  pub(crate) async fn business_report(self: &Arc<Self>, app: &AppHandle, action: &str) -> Result<Value, String> {
    if !cfg!(desktop) {
      return Err("仅桌面端支持定时接收".into());
    }
    let mut locked = self.inner.lock().await;
    if locked.store.settings.team_mode_enabled {
      return Err("请在本机个人模式管理日报".into());
    }
    let path = locked.app_data_dir.join("prism-store-reports-v1.json");
    let status = |enabled: bool, summary: &str| Ok::<_, String>(json!({"enabled":enabled,"summary":summary}));
    if action == "disable" {
      match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err("关闭日报失败".into()),
        _ => return status(false, "定时取数已关闭"),
      }
    }
    let mut cfg: Option<Enrollment> = match std::fs::read(&path) {
      Ok(v) => Some(serde_json::from_slice(&v).map_err(|_| "日报登记异常，请关闭后重新绑定")?),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
      Err(_) => return Err("无法读取日报登记".into()),
    };
    if !matches!(action, "enable" | "tick" | "status") {
      return Err("不支持的操作".into());
    }
    if cfg.is_none() && action != "enable" {
      return status(false, "尚未启用定时取数");
    }
    let enabled = cfg.is_some();
    let now = now_ms();
    let mut matches = locked
      .store
      .accounts
      .iter()
      .filter(|a| a.provider_id.is_muse() && a.alias == ALIAS);
    let Some(acc) = matches.next().cloned() else {
      return status(enabled, "暂停 · 请核对 01 席位");
    };
    if matches.next().is_some()
      || cfg.as_ref().is_some_and(|c| c.account != acc.uuid)
      || acc.auth_state != AuthState::Authenticated
    {
      return status(enabled, "暂停 · 请核对 01 绑定和登录状态");
    }
    let key = AccountKey {
      provider_id: acc.provider_id.clone(),
      uuid: acc.uuid.clone(),
    };
    let busy = locked.in_flight_protocol_muse.get(&key).copied().unwrap_or(0) > 0
      || locked
        .group_member_locks
        .get(&key)
        .is_some_and(|l| l.try_lock().is_err());
    let mut chats = locked
      .store
      .cue_direct_chats
      .iter_mut()
      .filter(|c| c.provider_id.as_ref().is_some_and(|p| p.is_muse()) && c.account_uuid == key.uuid);
    let Some(chat) = chats.next() else {
      return status(enabled, "请先在 01 独立旁聊发起日报接入");
    };
    if chats.next().is_some() {
      return status(enabled, "暂停 · 多个 01 会话待核对");
    }
    if cfg.is_none() {
      let (topic, first) = match select_report(chat) {
        Ok(route) => route,
        Err(e) => return status(false, &e),
      };
      cfg = Some(Enrollment {
        account: key.uuid.clone(),
        topic,
        first,
        last: date(now),
      });
    }
    let mut c = cfg.unwrap();
    let Some(messages) = choose(chat, &c.topic) else {
      return status(enabled, "暂停 · 只接受已绑定的 01 独立旁聊");
    };
    if !valid_turns(messages, &key, &c.first) {
      return status(enabled, "暂停 · 请核对 01 日报旁聊的首条指令、消息与送达状态");
    }
    if !enabled {
      persist(&path, &c)?;
      return status(true, "已绑定专属日报旁聊，从明日 09:30 起取数");
    }
    if action != "tick" || !due(now, c.last) {
      return status(true, "已启用 · 每日北京时间 09:30 查前一日");
    }
    if busy
      || chat
        .messages
        .iter()
        .chain(chat.archived_topics.iter().flat_map(|t| &t.messages))
        .any(|m| {
          matches!(
            m.status,
            GroupReplyStatus::Queued
              | GroupReplyStatus::Streaming
              | GroupReplyStatus::Sending
              | GroupReplyStatus::WaitingApproval
          )
        })
    {
      return status(true, "01 忙碌 · 空闲后再检查");
    }
    let Some(messages) = choose(chat, &c.topic) else {
      return Err("原话题不可用".into());
    };
    if messages
      .iter()
      .any(|m| m.role == "user" && date(m.created_at_ms) >= date(now))
    {
      c.last = date(now);
      persist(&path, &c)?;
      return status(true, "今日已有取数请求，未重复发出");
    }
    let proxy = Self::resolve_account_effective_proxy(&locked.store, &acc)?;
    let (q, a) = message_pair(&key, now);
    let ids = (q.id.clone(), a.id.clone());
    // Claim before queuing. After a crash or ambiguous outcome never replay the same day.
    c.last = date(now);
    persist(&path, &c)?;
    let room = locked
      .store
      .cue_direct_chats
      .iter_mut()
      .find(|v| v.provider_id.as_ref() == Some(&key.provider_id) && v.account_uuid == key.uuid)
      .unwrap();
    let messages = choose(room, &c.topic).ok_or("日报话题不可用")?;
    messages.extend([q, a]);
    locked.persist_metadata()?;
    let snap = Self::snapshot_from_locked(&locked);
    drop(locked);
    self.emit_snapshot(app, &snap);
    self.dispatch_direct_turn(
      app,
      key,
      proxy,
      acc.timezone,
      None,
      PROMPT.into(),
      vec![],
      None,
      None,
      None,
      Some(ids.0),
      ids.1,
      false,
    );
    status(true, "今日已提交到本机，等待独立回执")
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn local_daily_slot_and_once_per_date() {
    let at = DAY * 70 + 90 * 60000;
    assert!(!due(at - 1, 69));
    assert!(due(at, 69));
    assert!(!due(at, 70));
    assert!(!due(at + DAY, 72));
    assert!(due(at + DAY * 3, 70));
    assert!(!due(at + 15 * 3600000, 70));
  }
  fn key() -> AccountKey {
    AccountKey {
      provider_id: ProviderId::muse(),
      uuid: Uuid::new_v4().to_string(),
    }
  }
  #[test]
  fn requires_unique_dedicated_archive_and_keeps_active_video_topic() {
    let k = key();
    let (q, mut a) = message_pair(&k, 100);
    a.status = GroupReplyStatus::Done;
    let mut chat: CueDirectChatRecord = serde_json::from_value(json!({"accountUuid":k.uuid,"messages":[q,a]})).unwrap();
    assert!(select_report(&chat).is_err());
    chat.archived_topics.push(DirectChatTopic {
      id: "topic-daily".into(),
      title: "日报".into(),
      thread_url: None,
      last_remote_event_id: None,
      updated_at_ms: 1,
      messages: std::mem::take(&mut chat.messages),
    });
    chat.active_topic_id = Some("topic-video".into());
    let mut video = q.clone();
    video.content = "继续剪辑".into();
    chat.messages.push(video);
    let (id, first) = select_report(&chat).unwrap();
    assert_eq!(id, "topic-daily");
    let ms = choose(&mut chat, &id).unwrap();
    assert!(valid_turns(ms, &k, &first));
    assert!(!valid_turns(ms, &key(), &first));
    assert!(!valid_turns(ms, &k, "another"));
    ms.push(q);
    assert!(!valid_turns(ms, &k, &first));
    a.status = GroupReplyStatus::Sending;
    ms.push(a);
    assert!(!valid_turns(ms, &k, &first));
    assert_eq!(chat.messages.len(), 1);
    assert_eq!(chat.messages[0].content, "继续剪辑");
    chat.archived_topics.push(chat.archived_topics[0].clone());
    assert!(select_report(&chat).is_err());
    assert!(choose(&mut chat, &id).is_none());
  }
  #[test]
  fn durable_claim_survives_restart_and_does_not_duplicate() {
    let path = std::env::temp_dir().join(format!("prism-report-test-{}.json", Uuid::new_v4()));
    let cfg = Enrollment {
      account: key().uuid,
      topic: "topic-test".into(),
      first: Uuid::new_v4().to_string(),
      last: 70,
    };
    persist(&path, &cfg).unwrap();
    let restored: Enrollment = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    std::fs::remove_file(path).unwrap();
    assert_eq!(restored.first, cfg.first);
    assert!(!due(DAY * 70 + 2 * 3600000, restored.last));
  }
}
