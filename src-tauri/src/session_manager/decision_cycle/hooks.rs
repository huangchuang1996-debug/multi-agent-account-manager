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

fn roles(l: &InnerState) -> Result<Vec<GroupMemberRole>, String> {
  let mut result = vec![];
  for position in ["growth", "reviewer"] {
    let mut found = l
      .store
      .prism_members
      .iter()
      .filter(|p| p.position_id == position && p.account.as_ref().is_some_and(|a| a.provider_id.is_muse()));
    let p = found.next().ok_or("请先绑定研究增长与独立主审的 Muse 账号")?;
    if found.next().is_some() {
      return Err("同岗有多个 Muse，请先确认绑定".into());
    }
    result.push(GroupMemberRole {
      member: p.account.clone().unwrap(),
      role: format!("{} · {} [prism-role:{}]", p.name, p.title, p.position_id),
      cue_agent_uid: None,
      work_note: String::new(),
      work_note_updated_at_ms: 0,
    });
  }
  if result[0].member.uuid == result[1].member.uuid {
    return Err("测试需要两个独立账号".into());
  }
  Ok(result)
}

fn prepare(l: &mut InnerState) -> Result<ManagerSnapshot, String> {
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
  let roles = roles(l)?;
  let gid = Uuid::new_v4().to_string();
  let now = now_ms();
  let g:GroupChatRecord=serde_json::from_value(serde_json::json!({"id":gid,"name":format!("独立验收 · 收藏率复盘 · {}",&gid[..6]),"createdAtMs":now,"members":[roles[0].member,roles[1].member],"memberRoles":roles,"sharedContext":CONTEXT,"crossMemberContext":false,"allowRelayReturn":false})).map_err(|e|e.to_string())?;
  let record = Record {
    id: format!("lab-{gid}"),
    group_id: Some(gid),
    source_id: None,
    source_member: None,
    submitted_by: actor_username(l),
    created_at_ms: now,
    brief: crate::storage::DecisionBrief {
      area: "运营测试".into(),
      title: "独立验收 · 核对样例收藏率".into(),
      evidence: format!(
        "虚构样本（编号 / 曝光 / 收藏） · {}。对照基线 2.50%。",
        sample().replace('\n', "，")
      ),
      proposal: "研究增长去重并核算收藏率，折光检查凭证后立即交独立主审盲算，返回下一轮调优建议。".into(),
      impact: "仅本群两人各一次，不访问业务系统、不发布、不投放。".into(),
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
      prepare(&mut l)?
    };
    self.emit_snapshot(app, &snapshot);
    Ok(snapshot)
  }
}

pub(super) fn check_plan(l: &InnerState, idx: usize, r: &Record, p: &Plan) -> Result<(), String> {
  let g = &l.store.group_chats[idx];
  if r.id != format!("lab-{}", g.id) {
    if p.hours == 0 {
      return Err("业务项目须保留观察期".into());
    }
    return Ok(());
  }
  let pair = roles(l)?;
  if g.shared_context != CONTEXT
    || g.cross_member_context
    || p.hours != 0
    || p.metric != "收藏率"
    || p.baseline != "2.50%"
    || !p.analysis_only
    || g.members != [p.executor.clone(), p.reviewer.clone()]
    || p.executor != pair[0].member
    || p.reviewer != pair[1].member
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
        .is_some_and(|c| c.execution_id == d.reply || c.review_id == d.reply)
    })
    .ok_or("未找到对应的派单")?;
  let c = r.cycle.as_ref().unwrap();
  let idx = project(l, &c.plan)?;
  check_plan(l, idx, r, &c.plan)?;
  let (key, label, phase) = if c.execution_id == d.reply {
    (&c.plan.executor, &c.executor_label, Phase::Executing)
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

pub(super) fn instruction(review: bool) -> String {
  let form = if review {
    "请独立复算，结论写出较基线的百分点变化和局限，提出一个可量化的下一步小实验。只回复下面十二行：\n【复盘回执】\n指标：收藏率\n实测：<百分数>\n来源：<校验串>\n结论：<对比与局限>\n【待拍板】<具体实验标题>\n业务：运营测试\n依据：<样本依据>\n建议：<实验和评判标准>\n影响：<预期和风险>\n请决定：<具体问题>\n【结束】"
  } else {
    "只回复下面四行，不另提方案：\n【执行回执】\n基线：2.50%\n结果：<说明去重、缺失、零值和最终收藏率>\n凭证：<校验串>"
  };
  format!("独立测试。仅用下列虚构数据，心算，不调用工具、不转派、不接触真实业务。按编号去除重复，收藏缺失整行排除，零值保留。收藏率=有效总收藏÷有效总曝光，基线2.50%。\n编号 曝光 收藏\n{}\n校验串严格按以下四段拼接，用半角竖线分隔：有效编号按字母升序用英文逗号隔开|总曝光整数|总收藏整数|收藏率百分数。百分数保留两位小数并带%。将尖括号及内容替换为答案，每项一行，不要表格或代码块。\n{form}",sample())
}

pub(super) fn verify(c: &Cycle, block: &str, review: bool) -> Option<()> {
  let valid = ROWS
    .iter()
    .filter_map(|&(id, n, k)| Some((id, (n, k?))))
    .collect::<std::collections::BTreeMap<_, _>>();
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
  let rate = Some(100.0 * k as f64 / n as f64);
  if parts.next()? != ids
    || parts.next()?.replace(',', "").parse::<u32>().ok() != Some(n)
    || parts.next()?.parse::<u32>().ok() != Some(k)
    || percent(parts.next()?) != rate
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
  prepare(&mut l).unwrap();
  assert!(prepare(&mut l).is_err());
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
  let (_, d) = start(&mut l, &id, 0, p.clone(), String::new(), None).unwrap();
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
