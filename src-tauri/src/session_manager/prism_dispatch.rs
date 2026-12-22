use crate::storage::{AccountKey, PrismMember};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct GroupTargeting {
  pub member_numbers: Vec<String>,
  pub all_members: bool,
  pub device: Option<String>,
  pub target_clouds: Vec<String>,
}

impl GroupTargeting {
  pub(super) fn explicit_members(&self) -> bool {
    self.all_members || !self.member_numbers.is_empty()
  }
}

fn valid_member_number(raw: &str) -> bool {
  matches!(raw, "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09")
}

fn valid_target_cloud(raw: &str) -> bool {
  matches!(raw, "01" | "02" | "03" | "04" | "05" | "10" | "11")
}

fn number_at_start(text: &str, valid: fn(&str) -> bool) -> Option<(String, usize)> {
  let bytes = text.as_bytes();
  if bytes.len() < 2 || !bytes[0].is_ascii_digit() || !bytes[1].is_ascii_digit() {
    return None;
  }
  let raw = &text[..2];
  if !valid(raw) {
    return None;
  }
  if text[2..]
    .chars()
    .next()
    .is_some_and(|ch| ch.is_ascii_alphanumeric())
  {
    return None;
  }
  Some((raw.to_string(), 2))
}

fn consume_space_punct(text: &str) -> usize {
  let mut len = 0usize;
  while let Some(ch) = text[len..].chars().next() {
    if ch.is_whitespace() || matches!(ch, '、' | ',' | '，' | '/' | '+' | ':' | '：' | '#') {
      len += ch.len_utf8();
    } else {
      break;
    }
  }
  len
}

fn consume_number_separator(text: &str) -> usize {
  let mut len = consume_space_punct(text);
  for word in ["和", "与", "及"] {
    if text[len..].starts_with(word) {
      len += word.len();
      len += consume_space_punct(&text[len..]);
      break;
    }
  }
  len
}

fn number_list_at_start(text: &str, valid: fn(&str) -> bool) -> (Vec<String>, usize) {
  let Some((first, first_len)) = number_at_start(text, valid) else {
    return (Vec::new(), 0);
  };
  let mut numbers = vec![first];
  let mut pos = first_len;
  loop {
    let sep_len = consume_number_separator(&text[pos..]);
    if sep_len == 0 {
      break;
    }
    let next_pos = pos + sep_len;
    let Some((number, number_len)) = number_at_start(&text[next_pos..], valid) else {
      break;
    };
    if !numbers.contains(&number) {
      numbers.push(number);
    }
    pos = next_pos + number_len;
  }
  (numbers, pos)
}

fn cloud_action_pos(text: &str) -> Option<usize> {
  [
    "查看云电脑",
    "检查云电脑",
    "巡检云电脑",
    "查云电脑",
    "核云电脑",
    "看云电脑",
    "查看云",
    "检查云",
    "巡检云",
    "查云",
    "核云",
    "看云",
    "云电脑",
  ]
  .iter()
  .filter_map(|pattern| text.find(pattern))
  .min()
}

fn all_keyword_boundary(rest: &str) -> bool {
  if rest.is_empty() {
    return true;
  }
  if rest
    .chars()
    .next()
    .is_some_and(|ch| ch.is_whitespace() || matches!(ch, '、' | ',' | '，' | ':' | '：'))
  {
    return true;
  }
  let lower = rest.to_lowercase();
  cloud_action_pos(rest) == Some(0)
    || rest.starts_with('用')
    || rest.starts_with('使')
    || lower.starts_with("vm")
    || lower.starts_with("mac")
    || lower.starts_with("win")
    || rest.starts_with("手机")
    || rest.starts_with("本机")
}

fn all_prefix_len(text: &str) -> Option<usize> {
  for word in ["全体成员", "所有人", "全体", "大家", "各席", "每席", "各自"] {
    let Some(rest) = text.strip_prefix(word) else {
      continue;
    };
    if all_keyword_boundary(rest) {
      return Some(word.len() + consume_space_punct(rest));
    }
  }
  None
}

fn device_candidate(token: &str) -> Option<String> {
  let trimmed = token.trim_matches(|ch: char| {
    ch.is_whitespace()
      || matches!(
        ch,
        '、' | ',' | '，' | ';' | '；' | '(' | ')' | '（' | '）' | '[' | ']' | '【' | '】'
      )
  });
  if trimmed.is_empty() || trimmed.chars().count() > 32 {
    return None;
  }
  let lower = trimmed.to_lowercase();
  let ascii_device = lower
    .chars()
    .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    && (lower.starts_with("vm") || lower.starts_with("mac") || lower.starts_with("win"));
  if ascii_device || matches!(trimmed, "手机" | "本机" | "平板") {
    Some(trimmed.to_string())
  } else {
    None
  }
}

fn explicit_device_candidate(token: &str) -> Option<String> {
  let trimmed = token.trim_matches(|ch: char| {
    ch.is_whitespace()
      || matches!(
        ch,
        '、' | ',' | '，' | ';' | '；' | '(' | ')' | '（' | '）' | '[' | ']' | '【' | '】'
      )
  });
  if trimmed.is_empty()
    || trimmed.chars().count() > 32
    || trimmed.chars().all(|ch| ch.is_ascii_digit())
    || trimmed.starts_with("一下")
  {
    return None;
  }
  Some(trimmed.to_string())
}

fn parse_device_selector(text: &str) -> Option<String> {
  let end = cloud_action_pos(text).unwrap_or(text.len());
  let prefix = &text[..end];
  for marker in ["使用", "用", "在", "从"] {
    if let Some(pos) = prefix.rfind(marker) {
      let marker_at_boundary = pos == 0
        || prefix[..pos]
          .chars()
          .next_back()
          .is_some_and(|ch| ch.is_whitespace() || matches!(ch, '、' | ',' | '，' | ':' | '：'));
      if !marker_at_boundary {
        continue;
      }
      let after = prefix[pos + marker.len()..].trim_start();
      let token = after
        .split(|ch: char| {
          ch.is_whitespace() || matches!(ch, '、' | ',' | '，' | ';' | '；' | '/' | '+')
        })
        .next()
        .unwrap_or_default();
      if let Some(device) = explicit_device_candidate(token) {
        return Some(device);
      }
    }
  }
  prefix
    .split(|ch: char| {
      ch.is_whitespace() || matches!(ch, '、' | ',' | '，' | ';' | '；' | '/' | '+')
    })
    .find_map(device_candidate)
}

fn parse_target_clouds(text: &str) -> Vec<String> {
  let mut clouds = Vec::new();
  for (idx, ch) in text.char_indices() {
    if ch != '云' {
      continue;
    }
    let mut cursor = idx + ch.len_utf8();
    if text[cursor..].starts_with("电脑") {
      cursor += "电脑".len();
    }
    cursor += consume_space_punct(&text[cursor..]);
    let (numbers, _) = number_list_at_start(&text[cursor..], valid_target_cloud);
    for number in numbers {
      if !clouds.contains(&number) {
        clouds.push(number);
      }
    }
  }
  clouds
}

pub(super) fn parse_group_targeting(text: &str) -> GroupTargeting {
  let mut out = GroupTargeting::default();
  let trimmed = text.trim_start();
  let mut pos = 0usize;
  if let Some(all_len) = all_prefix_len(trimmed) {
    out.all_members = true;
    pos = all_len;
  } else {
    let (members, used) = number_list_at_start(trimmed, valid_member_number);
    if !members.is_empty() {
      out.member_numbers = members;
      pos = used + consume_space_punct(&trimmed[used..]);
    }
  }

  let rest = &trimmed[pos..];
  out.device = parse_device_selector(rest);
  out.target_clouds = parse_target_clouds(rest);
  out
}

pub(super) fn member_number(alias: &str) -> Option<String> {
  let trimmed = alias.trim();
  if let Some((number, _)) = number_at_start(trimmed, valid_member_number) {
    return Some(number);
  }
  let lower = trimmed.to_lowercase();
  for prefix in ["prism-m", "seat-m", "seat-", "seat ", "m", "席"] {
    let Some(rest) = lower.strip_prefix(prefix) else {
      continue;
    };
    if let Some((number, _)) = number_at_start(rest, valid_member_number) {
      return Some(number);
    }
  }
  None
}

fn normalize_device_text(raw: &str) -> String {
  raw
    .to_lowercase()
    .chars()
    .filter(|ch| ch.is_alphanumeric())
    .collect()
}

pub(super) fn device_matches(selector: &str, alias: &str, host_id: &str, host_name: &str) -> bool {
  let selector = normalize_device_text(selector);
  if selector.is_empty() {
    return false;
  }
  let haystack = normalize_device_text(&format!("{alias} {host_id} {host_name}"));
  if haystack.contains(&selector) {
    return true;
  }
  if selector == "vm" {
    return haystack.contains("vm") || haystack.contains("virtual") || haystack.contains("虚拟机");
  }
  if selector == "mac" {
    return haystack.contains("mac") || haystack.contains("macos") || haystack.contains("苹果");
  }
  if selector == "win" || selector == "windows" {
    return haystack.contains("win") || haystack.contains("windows");
  }
  if selector == "手机" {
    return haystack.contains("手机")
      || haystack.contains("phone")
      || haystack.contains("mobile")
      || haystack.contains("android")
      || haystack.contains("ios");
  }
  false
}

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
  fn cloud_targeting_keeps_member_device_and_cloud_separate() {
    let spec = parse_group_targeting("02 查云 04");
    assert_eq!(spec.member_numbers, vec!["02".to_string()]);
    assert!(!spec.all_members);
    assert_eq!(spec.device, None);
    assert_eq!(spec.target_clouds, vec!["04".to_string()]);

    let same_number = parse_group_targeting("02 查云 02");
    assert_eq!(same_number.member_numbers, vec!["02".to_string()]);
    assert_eq!(same_number.target_clouds, vec!["02".to_string()]);

    let no_member = parse_group_targeting("查云 02");
    assert!(no_member.member_numbers.is_empty());
    assert_eq!(no_member.target_clouds, vec!["02".to_string()]);

    let with_device = parse_group_targeting("02 用 Mac 查云 04");
    assert_eq!(with_device.member_numbers, vec!["02".to_string()]);
    assert_eq!(with_device.device.as_deref(), Some("Mac"));
    assert_eq!(with_device.target_clouds, vec!["04".to_string()]);

    let chinese_device = parse_group_targeting("02 用五店机查云 04");
    assert_eq!(chinese_device.member_numbers, vec!["02".to_string()]);
    assert_eq!(chinese_device.device.as_deref(), Some("五店机"));
    assert_eq!(chinese_device.target_clouds, vec!["04".to_string()]);
  }

  #[test]
  fn cloud_targeting_handles_everyone_and_one_shot_multi_select() {
    let everyone = parse_group_targeting("大家查云 02");
    assert!(everyone.all_members);
    assert!(everyone.member_numbers.is_empty());
    assert_eq!(everyone.target_clouds, vec!["02".to_string()]);

    let own_vm = parse_group_targeting("各自 VM 查云 02");
    assert!(own_vm.all_members);
    assert_eq!(own_vm.device.as_deref(), Some("VM"));
    assert_eq!(own_vm.target_clouds, vec!["02".to_string()]);

    let multi = parse_group_targeting("02、03 查云 04");
    assert_eq!(multi.member_numbers, vec!["02".to_string(), "03".to_string()]);
    assert_eq!(multi.target_clouds, vec!["04".to_string()]);

    let next_round = parse_group_targeting("查云 04");
    assert!(next_round.member_numbers.is_empty());
    assert!(!next_round.all_members);

    let plain_chat = parse_group_targeting("02 今天谁值班");
    assert_eq!(plain_chat.member_numbers, vec!["02".to_string()]);
    assert!(plain_chat.target_clouds.is_empty());

    let unaddressed_chat = parse_group_targeting("今天谁值班");
    assert!(unaddressed_chat.member_numbers.is_empty());
    assert!(!unaddressed_chat.all_members);
    assert!(unaddressed_chat.target_clouds.is_empty());

    let embedded_marker = parse_group_targeting("02 现在值班查云 04");
    assert_eq!(embedded_marker.member_numbers, vec!["02".to_string()]);
    assert_eq!(embedded_marker.device, None);
    assert_eq!(embedded_marker.target_clouds, vec!["04".to_string()]);

    let invalid_cloud = parse_group_targeting("02 查云 09");
    assert_eq!(invalid_cloud.member_numbers, vec!["02".to_string()]);
    assert!(invalid_cloud.target_clouds.is_empty());
  }

  #[test]
  fn member_numbers_and_device_matching_do_not_reuse_target_clouds() {
    assert_eq!(member_number("02 · 门店经营主责").as_deref(), Some("02"));
    assert_eq!(member_number("prism-m02").as_deref(), Some("02"));
    assert_eq!(member_number("Dot"), None);
    assert!(device_matches("Mac", "02 · 门店", "mac-dev-0001", "Mac 主机"));
    assert!(device_matches("vm02", "02 · 门店", "vm-02", "二号虚拟机"));
    assert!(device_matches("五店机", "02 · 门店", "shop-five", "五店机"));
    assert!(!device_matches("Mac", "02 · 门店", "win-dev-0001", "Windows 主机"));
  }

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
