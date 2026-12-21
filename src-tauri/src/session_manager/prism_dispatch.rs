use crate::storage::{AccountKey, PrismMember};

pub(super) fn active(context: &str) -> bool {
  context.lines().any(|l| l.trim() == "[prism-auto-team-protocol v1]")
    && !context.lines().any(|l| l.trim().starts_with("[prism-auto-team:paused]"))
}

// Remove only the exact built-in recruitment boilerplate from the prompt.
// Never truncate custom project notes or change stored context.
pub(super) fn background(context: &str) -> String {
  context.replace(include_str!("../../prism/recruitment.txt").trim(), "")
    .lines().filter(|line| {
      let t = line.trim();
      t != "[prism-auto-team-protocol v1]" && !t.starts_with("[prism-auto-team-done:")
    }).collect::<Vec<_>>().join("\n")
}

pub(super) fn quick_question(text: &str) -> bool {
  let q = text.trim().trim_end_matches(['？', '?', '。', '！', '!']);
  if q.is_empty() || q.chars().count() > 80 || q.contains(['\n','@'])
    || ["分工","协作","一起","汇总","派给","复核","开团","并行","分别","交给","招募","评审","所有人","大家"]
      .iter().any(|w| q.contains(w)) { return false; }
  matches!(q, "你好" | "在吗" | "收到" | "谢谢" | "进度" | "进度如何" | "进度怎么样" | "到哪了" | "现在什么情况" | "状态" | "完成了吗")
    || ["直接回答", "只回复", "只回答", "只需回复", "请直接回答", "请只回复", "请只回答"]
      .iter().any(|w| q.starts_with(w))
    || (q.chars().any(|c| c.is_ascii_digit()) &&
        q.chars().all(|c| c.is_ascii_digit() || "+-*/×÷=(). 加减乘除等于多少".contains(c)))
}

// An account may have several jobs. A commander tag is a scheduling duty,
// not a substitute for the person's professional method library.
pub(super) fn assigned<'a>(members: &'a [PrismMember], key: &AccountKey, label: &str) -> Option<&'a PrismMember> {
  let name = label.split(['·', '[']).next()?.trim();
  let mut hits = members.iter().filter(|m| !name.is_empty() && m.name.trim() == name && m.account.as_ref() == Some(key));
  let first = hits.next()?;
  hits.next().is_none().then_some(first)
}

pub(super) fn handbook(id: &str) -> Option<&'static str> {
  include_str!("../../prism/AGENTS.md").split("\n## ").skip(1)
    .filter_map(|part| part.split_once('\n'))
    .find(|(role, _)| *role == id).map(|(_, body)| body.trim())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn quick_questions_exclude_collaborative_requests() {
    for q in ["进度怎么样？","请只回复 8+9 的结果。","12乘6等于多少？","你好"] { assert!(quick_question(q)); }
    for q in ["只回复各岗位分别的进度","帮我做个短视频","请复核","汇总进度","@沈砚 你好",""] { assert!(!quick_question(q)); }
  }

  #[test]
  fn no_project_notes_lost_or_recruitment_instructions_replayed() {
    let text = format!("目标甲\n{}\n目标乙", include_str!("../../prism/recruitment.txt"));
    assert!(active(&text));
    assert!(!active(&format!("{text}\n[prism-auto-team:paused]")));
    assert_eq!(background(&text).split_whitespace().collect::<Vec<_>>(), ["目标甲", "目标乙"]);
    assert_eq!(background("[prism-auto-team-protocol v1]\n自定义限制"), "自定义限制");
  }

  #[test]
  fn job_requires_both_name_and_account_and_is_unique() {
    let mut members = crate::prism_team::default_prism_members();
    let key = AccountKey { provider_id: crate::providers::ProviderId::muse(), uuid: "sample".into() };
    for member in &mut members { member.account = Some(key.clone()); }
    let tag = "江屿 · 视频导演 [prism-role:lead]";
    assert_eq!(assigned(&members,&key,tag).unwrap().id, "film");
    assert!(assigned(&members, &AccountKey { uuid: "other".into(), ..key.clone() },tag).is_none());
    members.push(assigned(&members,&key,tag).unwrap().clone());
    assert!(assigned(&members,&key,tag).is_none());
    for id in members.iter().map(|m| m.id.as_str()).chain(["common","merchant-ops","strategy-dot","research-grok"]) {
      assert!(!handbook(id).unwrap().is_empty());
    }
    assert!(!handbook("audit").unwrap().contains("prism-m05"));
  }
}
