use super::*;

const CONTEXT: &str="[prism-auto-team-protocol v1]\n[prism-decision-lab:v1]\n独立验收。仅计算本轮虚构数据，禁止调用工具、转派、发布或访问真实业务。";
const ROWS: [(&str, u32, Option<u32>); 6] = [
  ("A", 1200, Some(36)),
  ("B", 800, Some(24)),
  ("B", 800, Some(24)),
  ("C", 400, Some(0)),
  ("D", 600, None),
  ("E", 1600, Some(60)),
];

fn sample() -> String {
  ROWS
    .iter()
    .map(|(id, n, k)| {
      format!(
        "{id} {n} {}",
        k.map(|v| v.to_string()).unwrap_or_else(|| "缺失".into())
      )
    })
    .collect::<Vec<_>>()
    .join("\n")
}

fn pair_context() -> String {
  format!("{CONTEXT}\n[prism-parallel-lab:v1]")
}

fn roles(l: &InnerState, parallel: bool) -> Result<Vec<GroupMemberRole>, String> {
  let mut result: Vec<GroupMemberRole> = vec![];
  for (seat, positions) in [
    ("05", &["growth"][..]),
    ("04", &["xhs", "visual"][..]),
    ("03", &["reviewer"][..]),
  ] {
    if !parallel && seat == "04" {
      continue;
    }
    let position = positions
      .iter()
      .find_map(|position| {
        let mut found = l.store.prism_members.iter().filter(|p| {
          p.position_id == *position
            && p.account.as_ref().is_some_and(|a| {
              a.provider_id.is_muse()
                && (!parallel
                  || SessionManager::find_group_member_account_locked(l, a)
                    .is_some_and(|acc| acc.alias.trim().split([' ', '·']).next() == Some(seat)))
            })
        });
        let first = found.next()?;
        Some(if found.next().is_some() {
          Err(format!("{seat} 同岗有多个绑定，请先核对"))
        } else {
          Ok(first)
        })
      })
      .ok_or_else(|| format!("请先核对 {seat} 对应的 Muse 岗位与账号别名"))??;
    let key = position.account.clone().unwrap();
    if result.iter().any(|r| r.member.uuid == key.uuid) {
      return Err("独立验收需要不同账号，不能重复派单".into());
    }
    result.push(GroupMemberRole {
      member: key,
      role: format!(
        "{} · {} [prism-role:{}]",
        position.name, position.title, position.position_id
      ),
      cue_agent_uid: None,
      work_note: String::new(),
      work_note_updated_at_ms: 0,
    });
  }
  Ok(result)
}

fn prepare(l: &mut InnerState, parallel: bool) -> Result<ManagerSnapshot, String> {
  if !locked_actor(l).can_administer() {
    return Err("需管理员身份".into());
  }
  if l.store.decisions.iter().any(|r| {
    r.id.starts_with("lab-")
      && r.cycle.as_ref().map_or_else(
        || {
          r.history
            .last()
            .is_none_or(|h| matches!(h.result, DecisionResult::Hold | DecisionResult::Reopen))
        },
        |c| !matches!(c.phase, Phase::Reviewed | Phase::Stopped),
      )
  }) {
    return Err("已有独立验收，请在待我拍板或执行跟踪里继续".into());
  }
  let roles = roles(l, parallel)?;
  let members = roles.iter().map(|r| &r.member).collect::<Vec<_>>();
  let context = if parallel {
    pair_context()
  } else {
    CONTEXT.to_owned()
  };
  let gid = Uuid::new_v4().to_string();
  let now = now_ms();
  let g:GroupChatRecord=serde_json::from_value(serde_json::json!({"id":gid,"name":format!("独立验收 · 收藏率复盘 · {}",&gid[..6]),"createdAtMs":now,"members":members,"memberRoles":roles,"sharedContext":context,"crossMemberContext":false,"allowRelayReturn":false})).map_err(|e|e.to_string())?;
  let record = Record {
    id: format!("lab-{gid}"),
    group_id: Some(gid),
    source_id: None,
    source_member: None,
    submitted_by: actor_username(l),
    created_at_ms: now,
    brief: crate::storage::DecisionBrief {
      area: "运营测试".into(),
      title: if parallel{"双人派单 · 收藏率与最佳图文"}else{"独立验收 · 核对样例收藏率"}.into(),
      evidence: format!(
        "虚构样本（编号 / 曝光 / 收藏） · {}。对照基线 2.50%。",
        sample().replace('\n', "，")
      ),
      proposal: if parallel{"05 去重核算整体收藏率，04 找出收藏率最高的图文。两份凭证通过后自动交 03 独立复算两项，并提出下一轮建议。"}else{"研究增长去重并核算收藏率，折光检查凭证后立即交独立主审盲算，返回下一轮调优建议。"}.into(),
      impact: if parallel{"仅本群三人各一次，不使用业务数据，不发布、不投放。"}else{"仅本群两人各一次，不访问业务系统、不发布、不投放。"}.into(),
      question: "是否启动本轮只读验收？".into(),
    },
    cycle: None,
    history: vec![],
  };
  let audit = l.store.team_audit.clone();
  l.store.group_chats.push(g);
  l.store.decisions.push(record);
  audit_team_write_locked(l, "create_decision_lab", "新建独立收藏率验收，待拍板");
  if let Err(e) = l.persist_metadata() {
    l.store.decisions.pop();
    l.store.group_chats.pop();
    l.store.team_audit = audit;
    return Err(e);
  }
  Ok(SessionManager::snapshot_from_locked(l))
}

impl SessionManager {
  pub async fn create_decision_lab(&self, app: &AppHandle) -> Result<ManagerSnapshot, String> {
    let snapshot = {
      let mut l = self.inner.lock().await;
      prepare(&mut l, true)?
    };
    self.emit_snapshot(app, &snapshot);
    Ok(snapshot)
  }
}

pub(super) fn check_plan(l: &InnerState, idx: usize, r: &Record, p: &Plan) -> Result<(), String> {
  let g = &l.store.group_chats[idx];
  if r.id != format!("lab-{}", g.id) {
    if g
      .shared_context
      .lines()
      .any(|line| line == "[prism-decision-lab:v1]")
      || l.store.decisions.iter().any(|d| d.id == format!("lab-{}", g.id))
    {
      return Err("验收群只接收预设只读样例，复盘建议仅供回看".into());
    }
    if p.hours == 0 {
      return Err("业务项目须保留观察期".into());
    }
    return Ok(());
  }
  let parallel = g.shared_context == pair_context();
  let pair = roles(l, parallel)?;
  if (!parallel && g.shared_context != CONTEXT)
    || g.allow_relay_return
    || r.group_id.as_ref() != Some(&g.id)
    || r.cycle.as_ref().is_some_and(|c| {
      c.lab_peer.is_some() != parallel
        || c.lab_peer.as_ref().is_some_and(|a| {
          a.key != pair[1].member
            || a.reply_id.is_empty()
            || a.reply_id == c.execution_id
            || a.reply_id == c.review_id
        })
    })
    || g.cross_member_context
    || p.hours != 0
    || p.metric != "收藏率"
    || p.baseline != "2.50%"
    || !p.analysis_only
    || !g.members.iter().eq(pair.iter().map(|item| &item.member))
    || p.executor != pair[0].member
    || p.reviewer != pair.last().unwrap().member
    || g.member_roles != pair
  {
    return Err("测试群、岗位或只读口径已变更，已停止派单".into());
  }
  Ok(())
}

pub(super) fn validate_dispatch(l: &InnerState, d: &Delivery) -> Result<(), String> {
  let r = l
    .store
    .decisions
    .iter()
    .find(|r| {
      r.cycle
        .as_ref()
        .is_some_and(|c| c.execution_id == d.reply || c.review_id == d.reply || peer_turn(c, &d.reply))
    })
    .ok_or("未找到对应的派单")?;
  let c = r.cycle.as_ref().unwrap();
  let idx = project(l, &c.plan)?;
  check_plan(l, idx, r, &c.plan)?;
  let (key, label, phase) = if c.execution_id == d.reply {
    (&c.plan.executor, &c.executor_label, Phase::Executing)
  } else if peer_turn(c, &d.reply) {
    let a = c.lab_peer.as_ref().unwrap();
    (&a.key, &a.label, Phase::Executing)
  } else {
    (&c.plan.reviewer, &c.reviewer_label, Phase::Reviewing)
  };
  let messages = &l.store.group_chats[idx].messages;
  if c.actor != locked_actor_key(l)
    || c.phase != phase
    || dispatch_prompt(l, &d.group, &d.reply, &d.key, &d.user, &d.prompt)
      .flatten()
      .is_none()
    || c.plan.group_id != d.group
    || &d.key != key
    || &member(l, idx, key)? != label
    || !messages.iter().any(|m| {
      m.id == d.user
        && m.role == "user"
        && m.targets.as_slice() == std::slice::from_ref(key)
        && m.content == d.prompt
    })
    || !messages.iter().any(|m| {
      m.id == d.reply
        && m.role == "assistant"
        && m.status == GroupReplyStatus::Queued
        && m.sender.as_ref() == Some(key)
    })
  {
    return Err("派单授权、岗位或消息状态已变更，已停止发送".into());
  }
  Ok(())
}

pub(super) fn peer_turn(c: &Cycle, id: &str) -> bool {
  c.plan.hours == 0 && !id.is_empty() && c.lab_peer.as_ref().is_some_and(|p| p.reply_id == id)
}

pub(super) fn peer_job(
  l: &InnerState,
  idx: usize,
  plan: &Plan,
) -> Result<Option<(Delivery, crate::storage::DecisionLabPeer)>, String> {
  let g = &l.store.group_chats[idx];
  if plan.hours != 0 || g.shared_context != pair_context() {
    return Ok(None);
  }
  let key = g.members.get(1).ok_or("未找到第二执行人")?.clone();
  let peer = crate::storage::DecisionLabPeer {
    label: member(l, idx, &key)?,
    key: key.clone(),
    reply_id: Uuid::new_v4().to_string(),
  };
  let d = Delivery {
    group: g.id.clone(),
    key,
    reply: peer.reply_id.clone(),
    user: Uuid::new_v4().to_string(),
    blind: true,
    stage: "决策执行".into(),
    prompt: peer_instruction(),
  };
  Ok(Some((d, peer)))
}

pub(super) fn peer_instruction() -> String {
  format!("独立测试。只在本轮虚构图文中选出收藏率最高的一篇，不用工具，不转派，不接触真实业务。按编号去重，收藏缺失整行排除，零值保留。单篇收藏率=该篇收藏÷曝光。\n编号 曝光 收藏\n{}\n凭证只填最高的这一篇，百分数保留两位小数，带%。替换尖括号中的内容和括号，只回如下四行，不加表格或代码块。\n【执行回执】\n基线：2.50%\n结果：<最佳图文编号及其收藏率>\n凭证：<编号>|<曝光整数>|<收藏整数>|<单篇收藏率>",sample())
}

pub(super) fn instruction(review: bool, parallel: bool) -> String {
  let proof = if review && parallel {
    "来源严格填六段，用半角竖线分隔：有效编号按字母升序用英文逗号隔开|总曝光整数|总收藏整数|整体收藏率百分数|单篇收藏率最高的编号|该篇收藏率百分数。单篇收藏率=该编号收藏÷该编号曝光。实测只填整体收藏率。"
  } else {
    "校验串严格按以下四段拼接，用半角竖线分隔：有效编号按字母升序用英文逗号隔开|总曝光整数|总收藏整数|收藏率百分数。"
  };
  let form = if review {
    "请独立复算，结论写出较基线的百分点变化和局限，提出一个可量化的下一步小实验。只回复下面十二行：\n【复盘回执】\n指标：收藏率\n实测：<百分数>\n来源：<校验串>\n结论：<对比与局限>\n【待拍板】<具体实验标题>\n业务：运营测试\n依据：<样本依据>\n建议：<实验和评判标准>\n影响：<预期和风险>\n请决定：<具体问题>\n【结束】"
  } else {
    "只回复下面四行，不另提方案：\n【执行回执】\n基线：2.50%\n结果：<说明去重、缺失、零值和最终收藏率>\n凭证：<校验串>"
  };
  format!("独立测试。仅用下列虚构数据，心算，不调用工具、不转派、不接触真实业务。按编号去除重复，收藏缺失整行排除，零值保留。收藏率=有效总收藏÷有效总曝光，基线2.50%。\n编号 曝光 收藏\n{}\n{proof}百分数保留两位小数并带%。将尖括号及内容替换为答案，每项一行，不要表格或代码块。\n{form}",sample())
}

pub(super) fn verify(c: &Cycle, block: &str, review: bool, peer: bool) -> Option<()> {
  let valid = ROWS
    .iter()
    .filter_map(|&(id, n, k)| Some((id, (n, k?))))
    .collect::<std::collections::BTreeMap<_, _>>();
  let (&best, &(exposure, saves)) = valid
    .iter()
    .max_by(|(_, a), (_, b)| (a.1 * b.0).cmp(&(a.0 * b.1)))?;
  let (n, k) = valid.values().fold((0, 0), |(n, k), (x, y)| (n + x, k + y));
  let ids = valid.keys().copied().collect::<Vec<_>>().join(",");
  let proof = field(block, if review { "来源" } else { "凭证" })?
    .replace(['，', '、'], ",")
    .replace('｜', "|")
    .replace(char::is_whitespace, "");
  let mut parts = proof.trim_matches('`').split('|');
  let percent = |s: &str| {
    s.trim()
      .trim_end_matches(['。', ' '])
      .strip_suffix(['%', '％'])
      .and_then(|v| v.trim().parse::<f64>().ok())
  };
  let (ids, n, k) = if peer {
    (best.to_owned(), exposure, saves)
  } else {
    (ids, n, k)
  };
  let rate = Some(100.0 * k as f64 / n as f64);
  if parts.next()? != ids
    || parts.next()?.replace(',', "").parse::<u32>().ok() != Some(n)
    || parts.next()?.parse::<u32>().ok() != Some(k)
    || percent(parts.next()?) != rate
    || (review
      && c.lab_peer.is_some()
      && (parts.next()? != best || percent(parts.next()?) != Some(100.0 * saves as f64 / exposure as f64)))
    || parts.next().is_some()
  {
    return None;
  }
  if review {
    if c.next_id.is_empty() || percent(&field(block, "实测")?) != rate {
      return None;
    }
  } else if percent(&field(block, "基线")?) != Some(2.5) {
    return None;
  }
  Some(())
}

// A single successful response cannot release the reviewer. Re-read both original
// turns after restart, never submit another execution as part of recovery.
pub(super) fn progress_pair(l: &InnerState, c: &mut Cycle, now: u64) -> bool {
  let peer = c.lab_peer.as_ref().unwrap();
  let turns = [
    linked_turn(l, c, &c.execution_id),
    linked_turn(l, c, &peer.reply_id),
  ];
  let complete = |m: &GroupChatMessage| {
    m.status == GroupReplyStatus::Done && m.error.is_none() && m.pending_approval.is_none()
  };
  if turns.iter().any(|m| {
    m.is_some_and(|m| {
      !complete(m)
        && !matches!(
          m.status,
          GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth | GroupReplyStatus::Done
        )
    })
  }) && now.saturating_sub(c.updated_ms) < 24 * HOUR
  {
    return false;
  }
  let mut receipts = Vec::new();
  for (i, m) in turns.into_iter().enumerate() {
    let label = if i == 0 { &c.executor_label } else { &peer.label };
    let mut checked = c.clone();
    let Some(m) = m.filter(|m| complete(m)) else {
      c.phase = Phase::Blocked;
      c.problem = format!("{label} 未收到可核实的原始回执，已暂停复算，不会重复派单。");
      c.updated_ms = now;
      return true;
    };
    if parse_receipt(&mut checked, &m.content, now, false, i == 1).is_none() {
      c.phase = Phase::NeedsEvidence;
      c.problem = format!("{label} 的编号、曝光、收藏或百分比与样例不符，未交主审。请查看原群回执。");
      c.updated_ms = now;
      return true;
    }
    receipts.push(format!("{label}\n{}", checked.receipt));
  }
  c.receipt = receipts.join("\n\n");
  c.problem.clear();
  c.phase = Phase::Observing;
  c.updated_ms = now;
  c.due_ms = now;
  true
}

#[cfg(test)]
#[tokio::test]
async fn isolated_round_validates_before_capture() {
  use super::super::tests::make_test_account;
  let dir = std::env::temp_dir().join(format!("lab-{}", Uuid::new_v4()));
  std::fs::create_dir(&dir).unwrap();
  let mgr = SessionManager::new(dir.clone());
  let mut l = mgr.inner.lock().await;
  for position in ["growth", "reviewer"] {
    let uuid = Uuid::new_v4().to_string();
    let mut a = make_test_account(ProviderId::muse(), &uuid, position);
    a.auth_state = AuthState::Authenticated;
    let k = AccountKey {
      provider_id: a.provider_id.clone(),
      uuid,
    };
    l.store.accounts.push(a);
    l.store.prism_members.push(
      serde_json::from_value(
        serde_json::json!({"id":position,"positionId":position,"name":position,"account":k}),
      )
      .unwrap(),
    );
  }
  prepare(&mut l, false).unwrap();
  assert!(prepare(&mut l, false).is_err());
  let id = l.store.decisions[0].id.clone();
  let g = &l.store.group_chats[0];
  assert!(g.messages.is_empty() && !g.cross_member_context);
  let p = Plan {
    group_id: g.id.clone(),
    executor: g.members[0].clone(),
    reviewer: g.members[1].clone(),
    metric: "收藏率".into(),
    baseline: "2.50%".into(),
    hours: 0,
    analysis_only: true,
  };
  let mut changed = p.clone();
  changed.analysis_only = false;
  assert!(start(&mut l, &id, 0, changed, String::new(), None).is_err());
  let (_, d, _) = start(&mut l, &id, 0, p.clone(), String::new(), None).unwrap();
  assert!(validate_dispatch(&l, &d).is_ok());
  l.store.group_chats[0].cross_member_context = true;
  assert!(validate_dispatch(&l, &d).is_err());
  l.store.group_chats[0].cross_member_context = false;
  let cycle = |l: &InnerState| l.store.decisions[0].cycle.clone().unwrap();
  let stamp = cycle(&l).updated_ms;
  let valid = "【执行回执】\n基线：2.50%\n结果：已去重并计算\n凭证：A,B,C,E|4000|120|3.00%";
  for wrong in [
    valid.replace("C,", ""),
    valid.replace("4000", "4600"),
    valid.replace("3.00%", "0%"),
  ] {
    assert!(receipt(&mut cycle(&l), &wrong, stamp, false).is_none());
  }
  let m = l.store.group_chats[0].messages.last_mut().unwrap();
  m.status = GroupReplyStatus::Done;
  m.content = valid.into();
  advance(&mut l, &id, "tick", stamp, stamp + 1).unwrap();
  let review = advance(&mut l, &id, "tick", stamp + 1, stamp + 2)
    .unwrap()
    .unwrap()
    .1
    .unwrap();
  assert_eq!(
    lab_prompt(&l, &review.group, &review.reply, &review.key).as_ref(),
    Some(&review.prompt)
  );
  assert!(review.blind && review.key == p.reviewer && !review.prompt.contains("4000"));
  assert!(validate_dispatch(&l, &d).is_err());
  assert!(validate_dispatch(&l, &review).is_ok());
  let ok="【复盘回执】\n指标：收藏率\n实测：3%\n来源：A,B,C,E|4000|120|3.00%\n结论：提升0.5个百分点，样本有限\n【待拍板】比较两版封面\n业务：运营测试\n依据：收藏率\n建议：对照实验\n影响：样本小\n请决定：是否继续\n【结束】";
  let m = l.store.group_chats[0].messages.last_mut().unwrap();
  m.status = GroupReplyStatus::Done;
  m.content = ok.replace("4000", "4800");
  let mut proposal = None;
  let mut c = cycle(&l);
  assert!(progress(&l, &mut c, stamp + 3, &mut proposal));
  assert!(proposal.is_none() && c.next_id.is_empty() && c.phase == Phase::NeedsEvidence);
  l.store.group_chats[0].messages.last_mut().unwrap().content = ok.into();
  advance(&mut l, &id, "tick", stamp + 2, stamp + 3).unwrap();
  assert_eq!(cycle(&l).phase, Phase::Reviewed);
  assert_eq!(cycle(&l).evidence, Evidence::SampleChecked);
  assert_eq!(l.store.decisions.len(), 2);
  assert_eq!(cycle(&l).next_id, l.store.decisions[1].id);
  assert!(l.store.decisions[1].history.is_empty());
  assert_eq!(l.store.group_chats[0].messages.len(), 4);
  drop(l);
  drop(mgr);
  std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(test)]
#[tokio::test]
async fn parallel_lab_requires_two_distinct_receipts_and_one_blind_review() {
  use super::super::tests::make_test_account;
  let dir = std::env::temp_dir().join(format!("lab-pair-{}", Uuid::new_v4()));
  std::fs::create_dir(&dir).unwrap();
  let mgr = SessionManager::new(dir.clone());
  let mut l = mgr.inner.lock().await;
  l.store.prism_members.clear();
  l.store.accounts.clear();
  for (position, alias) in [
    ("growth", "05 · 竞品选题"),
    ("xhs", "04 · 图文封面"),
    ("reviewer", "03 · 独立主审"),
    ("director", "06 · 统筹"),
  ] {
    let uuid = Uuid::new_v4().to_string();
    let mut a = make_test_account(ProviderId::muse(), &uuid, alias);
    a.auth_state = AuthState::Authenticated;
    let k = AccountKey {
      provider_id: a.provider_id.clone(),
      uuid,
    };
    l.store.accounts.push(a);
    l.store.prism_members.push(
      serde_json::from_value(
        serde_json::json!({"id":position,"positionId":position,"name":position,"account":k}),
      )
      .unwrap(),
    );
  }
  let spare = l.store.prism_members[3].account.clone();
  let original = std::mem::replace(&mut l.store.prism_members[1].account, spare);
  assert!(prepare(&mut l, true).is_err());
  l.store.prism_members[1].account = original;
  prepare(&mut l, true).unwrap();
  assert!(prepare(&mut l, true).is_err());
  let id = l.store.decisions[0].id.clone();
  let g = &l.store.group_chats[0];
  assert_eq!(g.members.len(), 3);
  assert!(g.messages.is_empty());
  let plan = Plan {
    group_id: g.id.clone(),
    executor: g.members[0].clone(),
    reviewer: g.members[2].clone(),
    metric: "收藏率".into(),
    baseline: "2.50%".into(),
    hours: 0,
    analysis_only: true,
  };
  let mut wrong = plan.clone();
  wrong.reviewer = g.members[1].clone();
  assert!(start(&mut l, &id, 0, wrong, String::new(), None).is_err());
  l.store.accounts[1].auth_state = AuthState::LoggedOut;
  assert!(start(&mut l, &id, 0, plan.clone(), String::new(), None).is_err());
  assert!(l.store.group_chats[0].messages.is_empty());
  l.store.accounts[1].auth_state = AuthState::Authenticated;
  let (_, a, b) = start(&mut l, &id, 0, plan.clone(), String::new(), None).unwrap();
  let b = b.unwrap();
  assert!(start(&mut l, &id, 0, plan.clone(), String::new(), None).is_err());
  assert_eq!(l.store.group_chats[0].messages.len(), 4);
  assert_ne!(a.key, b.key);
  assert_ne!(a.prompt, b.prompt);
  assert_eq!(b.key, l.store.group_chats[0].members[1]);
  for d in [&a, &b] {
    assert!(validate_dispatch(&l, d).is_ok());
    assert!(receipt_only(&l, &d.group, &d.reply));
    assert_eq!(
      lab_prompt(&l, &d.group, &d.reply, &d.key).as_ref(),
      Some(&d.prompt)
    );
    assert!(lab_prompt(&l, &d.group, &d.reply, &plan.reviewer).is_none());
  }
  let current = |l: &InnerState| l.store.decisions[0].cycle.clone().unwrap();
  let stamp = current(&l).updated_ms;
  let set = |l: &mut InnerState, id: &str, text: &str| {
    let m = l.store.group_chats[0]
      .messages
      .iter_mut()
      .find(|m| m.id == id)
      .unwrap();
    m.status = GroupReplyStatus::Done;
    m.content = text.into();
  };
  let highest = "【执行回执】\n基线：2.50%\n结果：E 的收藏率最高\n凭证：E|1600|60|3.75%";
  set(&mut l, &b.reply, highest);
  assert!(advance(&mut l, &id, "tick", stamp, stamp + 1).unwrap().is_none());
  assert!(validate_dispatch(&l, &b).is_err());
  set(
    &mut l,
    &a.reply,
    "【执行回执】\n基线：2.50%\n结果：已去重并计算\n凭证：A,B,C,E|4000|120|3.00%",
  );
  set(&mut l, &b.reply, &highest.replace("E|", "C|"));
  let mut failed = current(&l);
  assert!(progress_pair(&l, &mut failed, stamp + 1));
  assert_eq!(failed.phase, Phase::NeedsEvidence);
  set(&mut l, &b.reply, highest);
  advance(&mut l, &id, "tick", stamp, stamp + 1).unwrap();
  let c = current(&l);
  assert!(c.receipt.contains("3.00%") && c.receipt.contains("3.75%"));
  assert_eq!(c.due_ms, stamp + 1);
  let review = advance(&mut l, &id, "tick", stamp + 1, stamp + 2)
    .unwrap()
    .unwrap()
    .1
    .unwrap();
  assert_eq!(review.key, plan.reviewer);
  assert!(review.blind && !review.prompt.contains("4000") && !review.prompt.contains("3.75"));
  assert!(validate_dispatch(&l, &review).is_ok());
  assert!(advance(&mut l, &id, "tick", stamp + 1, stamp + 2).is_err());
  let ok="【复盘回执】\n指标：收藏率\n实测：3%\n来源：A,B,C,E|4000|120|3.00%|E|3.75%\n结论：提升0.5个百分点，样本有限\n【待拍板】分组比较\n业务：运营测试\n依据：收藏率\n建议：对照实验\n影响：样本小\n请决定：是否继续\n【结束】";
  set(&mut l, &review.reply, &ok.replace("|E|3.75%", ""));
  let mut c = current(&l);
  let mut next = None;
  assert!(progress(&l, &mut c, stamp + 3, &mut next));
  assert!(next.is_none() && c.phase == Phase::NeedsEvidence);
  set(&mut l, &review.reply, ok);
  advance(&mut l, &id, "tick", stamp + 2, stamp + 3).unwrap();
  assert_eq!(current(&l).phase, Phase::Reviewed);
  assert_eq!(current(&l).evidence, Evidence::SampleChecked);
  let next_id = current(&l).next_id;
  let mut unsafe_plan = plan.clone();
  unsafe_plan.hours = 24;
  assert!(start(&mut l, &next_id, 0, unsafe_plan, String::new(), None).is_err());
  assert_eq!(l.store.group_chats[0].messages.len(), 6);
  assert_eq!(l.store.decisions.len(), 2);
  drop(l);
  drop(mgr);
  let restored = SessionManager::new(dir.clone());
  let l = restored.inner.lock().await;
  assert_eq!(current(&l).lab_peer.unwrap().reply_id, b.reply);
  assert_eq!(current(&l).phase, Phase::Reviewed);
  assert_eq!(l.store.group_chats[0].messages.len(), 6);
  drop(l);
  drop(restored);
  std::fs::remove_dir_all(dir).unwrap();
}
