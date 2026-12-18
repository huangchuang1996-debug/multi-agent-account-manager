//! Decision requests are local business records. They are distinct from
//! tool approvals and never dispatch work or invoke an external service.
use super::*;
use crate::storage::{DecisionBrief, DecisionEntry, DecisionRecord, DecisionResult};
use super::team_accounts::{actor_username, audit_team_write_locked, locked_actor, session_user};

fn clean(field: &mut String, max: usize, required: bool) -> Result<(), String> {
  *field = field.trim().to_string();
  if required && field.is_empty() { return Err("请填写事项、分析依据、调优建议和需要拍板的问题".into()); }
  if field.chars().count() > max { return Err(format!("单项内容不能超过 {max} 字")); }
  Ok(())
}

fn validate(d: &mut DecisionBrief) -> Result<(), String> {
  clean(&mut d.title, 100, true)?;
  clean(&mut d.evidence, 1200, true)?;
  clean(&mut d.proposal, 1200, true)?;
  clean(&mut d.impact, 600, false)?;
  clean(&mut d.question, 400, true)?;
  clean(&mut d.area, 32, true)
}

fn parse(text: &str) -> Option<DecisionBrief> {
  // Only a complete, explicit proposal can surface. Ignore quoted examples,
  // tool output blocks, incomplete messages and unstructured speculation.
  if !text.contains("待拍板") || text.len() > 256_000 { return None; }
  let mut in_code = false;
  let mut d = DecisionBrief::default();
  let mut started = false;
  let mut ended = false;
  for line in text.lines() {
    let line = line.trim();
    if line.starts_with("```") || line.starts_with("~~~") { in_code = !in_code; continue; }
    if in_code || line.starts_with('>') { continue; }
    let line = line.trim_matches('*').trim();
    if let Some(title) = line.strip_prefix("【待拍板】") {
      if started { return None; }
      started = true;
      d.title = title.trim_start_matches(['：', ':', ' ']).to_owned();
      continue;
    }
    if !started { continue; }
    if ended { continue; }
    if line == "【结束】" { ended = true; continue; }
    let Some((key, value)) = line.split_once(['：', ':']) else { continue };
    let value = value.trim().trim_matches('*').trim();
    let field = match key.trim().trim_matches('*') {
      "事项" => &mut d.title,
      "业务" | "领域" => &mut d.area,
      "分析依据" | "依据" | "发现" => &mut d.evidence,
      "调优建议" | "建议" | "方案" => &mut d.proposal,
      "影响" | "收益与风险" | "影响与风险" => &mut d.impact,
      "请决定" | "需决策" | "待确认" | "请拍板" => &mut d.question,
      _ => continue,
    };
    if !field.is_empty() { return None; }
    *field = value.to_owned();
  }
  if !ended { return None; }
  if d.area.is_empty() { d.area = "项目调优".into(); }
  validate(&mut d).ok()?;
  Some(d)
}

fn new_record(brief: DecisionBrief, group_id: Option<String>, source_id: Option<String>, by: String) -> DecisionRecord {
  DecisionRecord {
    id: format!("decision-{}", Uuid::new_v4().simple()), source_member: None, cycle: None,
    brief, group_id, source_id, submitted_by: by,
    created_at_ms: now_ms(), history: Vec::new(),
  }
}

// Approval shortcuts only apply to a live, completed reply whose sole
// proposal still agrees with the original local decision record.
pub(super) fn matches_proposal(m: &GroupChatMessage, brief: &DecisionBrief) -> bool {
  m.role == "assistant" && m.status == GroupReplyStatus::Done
    && m.error.is_none() && m.pending_approval.is_none()
    && !m.content.contains("【执行回执】") && !m.content.contains("【复盘回执】")
    && parse(&m.content).as_ref() == Some(brief)
}

pub(super) fn from_reply(m: &GroupChatMessage, group: Option<&str>, source: &str) -> Option<DecisionRecord> {
  if m.role != "assistant" || m.status != GroupReplyStatus::Done || m.pending_approval.is_some()
    || m.error.is_some() || m.id.is_empty()
    || m.task.as_ref().is_some_and(|t| matches!(t.kind, GroupTaskKind::CommanderPlan))
  { return None; }
  let brief = parse(&m.content)?;
  let sender = if m.sender_name.trim().is_empty() { source } else { &m.sender_name };
  let mut record = new_record(brief, group.map(str::to_owned), Some(m.id.clone()), sender.chars().take(64).collect());
  if group.is_some() { record.source_member=m.sender.clone(); }
  Some(record)
}

fn is_open(r: &DecisionRecord) -> bool {
  matches!(r.history.last().map(|h| h.result), None | Some(DecisionResult::Reopen | DecisionResult::Hold))
}

fn duplicate(records: &[DecisionRecord], next: &DecisionRecord) -> bool {
  records.iter().any(|r| r.group_id == next.group_id && (
    (next.source_id.is_some() && r.source_id == next.source_id)
    || (is_open(r) && r.brief == next.brief && (r.group_id.is_some() || r.submitted_by == next.submitted_by))
  ))
}

// Called under the same lock and persisted in the same transaction as
// the final reply. An incomplete reply never creates a partial request.
pub(super) fn capture(locked: &mut InnerState, proposal: Option<DecisionRecord>) -> bool {
  let Some(record) = proposal else { return false; };
  if duplicate(&locked.store.decisions, &record) { return false; }
  locked.store.decisions.push(record);
  true
}

pub(super) fn decide(record: &mut DecisionRecord, revision: usize, result: DecisionResult, mut note: String, by: String) -> Result<(), String> {
  if revision != record.history.len() { return Err("决定已更新，请刷新后再操作".into()); }
  if !is_open(record) && result != DecisionResult::Reopen { return Err("请先重新打开该事项".into()); }
  if result == DecisionResult::Revise && note.trim().is_empty() { return Err("请说明需要补充什么".into()); }
  clean(&mut note, 500, false)?;
  record.history.push(DecisionEntry { result, note, by, at_ms: now_ms() });
  Ok(())
}

impl SessionManager {
  pub async fn submit_prism_decision(&self, app: &AppHandle, group_id: Option<String>, mut brief: DecisionBrief) -> Result<ManagerSnapshot,String> {
    validate(&mut brief)?;
    let snap = {
      let mut locked = self.inner.lock().await;
      let actor = locked_actor(&locked);
      if !actor.can_write() { return Err("当前账号不能提报".into()); }
      if let Some(id) = group_id.as_deref() {
        if !locked.store.group_chats.iter().any(|g| g.id == id)
          || (!actor.can_administer() && !session_user(&locked).is_some_and(|u| u.project_ids.iter().any(|p| p == id)))
        { return Err("项目不可用或无权访问".into()); }
      } else if !actor.can_administer() { return Err("请选择已授权项目".into()); }
      let record = new_record(brief,group_id,None,actor_username(&locked));
      if duplicate(&locked.store.decisions,&record) { return Err("已有相同的待拍板事项".into()); }
      let before = locked.store.team_audit.clone();
      audit_team_write_locked(&mut locked,"submit_prism_decision",&format!("提报事项 {}", record.id));
      locked.store.decisions.push(record);
      if let Err(e) = locked.persist_metadata() {
        locked.store.decisions.pop();
        locked.store.team_audit = before;
        return Err(e);
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app,&snap);
    Ok(snap)
  }

  pub async fn resolve_prism_decision(
    self: &Arc<Self>, app: &AppHandle, id: String, revision: usize, result: DecisionResult, note: String,
    plan: Option<crate::storage::DecisionPlan>,
  ) -> Result<ManagerSnapshot,String> {
    if result == DecisionResult::Adopt {
      return self.start_cycle(app, &id, revision, plan.ok_or("请选择执行成员和复盘安排")?, note, None).await;
    }
    let snap = {
      let mut locked = self.inner.lock().await;
      if !locked_actor(&locked).can_administer() { return Err("仅主理人或管理员可以拍板".into()); }
      let by = actor_username(&locked);
      let index = locked.store.decisions.iter().position(|r| r.id == id).ok_or("未找到待拍板事项")?;
      if locked.store.decisions[index].cycle.is_some() {
        return Err("已派单的决定不能重复提交。请在执行跟踪中管理。".into());
      }
      decide(&mut locked.store.decisions[index],revision,result,note,by)?;
      let before = locked.store.team_audit.clone();
      audit_team_write_locked(&mut locked,"resolve_prism_decision",&format!("记录决定 {id} 第 {} 次",revision+1));
      if let Err(e) = locked.persist_metadata() {
        locked.store.decisions[index].history.pop();
        locked.store.team_audit = before;
        return Err(e);
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app,&snap);
    Ok(snap)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  const REPORT: &str = "【待拍板】调整时间\n业务：运营\n依据：午间排队增加\n建议：错峰半小时\n影响：需调整排班\n请决定：是否试行一天？\n【结束】";

  #[test]
  fn only_completed_explicit_assistant_reports_are_proposals() {
    assert!(parse(&format!("```text\n{REPORT}\n```")).is_none());
    assert!(parse(REPORT.trim_end_matches("【结束】")).is_none());
    assert!(parse(&format!("{REPORT}\n{REPORT}")).is_none());
    assert!(parse(&format!("~~~\n{REPORT}\n~~~")).is_none());
    assert!(parse("【待拍板】调整时间\n建议：错峰").is_none());
    let mut m: GroupChatMessage = serde_json::from_value(serde_json::json!({"id":"1","role":"assistant","content":REPORT})).unwrap();
    m.status = GroupReplyStatus::Streaming;
    assert!(from_reply(&m,Some("g"),"").is_none());
    m.status = GroupReplyStatus::Done;
    let a = from_reply(&m,Some("g"),"").unwrap();
    assert!(duplicate(std::slice::from_ref(&a),&a));
    assert!(!duplicate(&[a], &from_reply(&m,Some("other"),"").unwrap()));
    m.role = "user".into();
    assert!(from_reply(&m,None,"").is_none());
  }

  #[test]
  fn decisions_require_revision_and_return_reason_and_do_not_authorize_execution() {
    let mut r = new_record(parse(REPORT).unwrap(),None,None,"demo".into());
    assert!(decide(&mut r,0,DecisionResult::Revise,"".into(),"owner".into()).is_err());
    decide(&mut r,0,DecisionResult::Hold,"".into(),"owner".into()).unwrap();
    assert!(is_open(&r));
    assert!(decide(&mut r,0,DecisionResult::Adopt,"".into(),"owner".into()).is_err());
    decide(&mut r,1,DecisionResult::Adopt,"".into(),"owner".into()).unwrap();
    assert!(!is_open(&r));
    assert!(decide(&mut r,2,DecisionResult::Reject,"".into(),"owner".into()).is_err());
    decide(&mut r,2,DecisionResult::Reopen,"补材料".into(),"owner".into()).unwrap();
    assert!(is_open(&r));
    assert_eq!(r.history.len(),3);
  }
}
