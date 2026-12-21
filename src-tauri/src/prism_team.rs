// PRISM team backend (Top3+四项): role-method selection, work-order dedupe,
// default templates/methods/tools, tool-registry runner (CLI spawn + MCP via
// mcp_bridge), and the native local gateway HTTP service.
//
// Honest scope notes:
// - Gateway account pools only do config + account selection; actual
//   execution forwarding goes to enabled GatewayUpstream entries (OpenAI
//   compatible /chat/completions). Pool accounts are never executed here.
// - Gateway streaming is not implemented: requests are forwarded with
//   stream=false and a single JSON response is returned.
// - MCP tool runs reuse mcp_bridge (desktop only). Entry env/workdir do not
//   apply to MCP because McpServerConfig has no such fields.

use crate::storage::{
  AccountKey, AccountsStoreFile, GatewayRoutingStrategy, GatewayUpstream, LocalGatewayConfig,
  LocalGatewayPool, LocalGatewayPoolTestResult, LocalGatewayStatus, PrismMember, RoleMethod,
  TeamRoleSlot, TeamTemplate, ToolKind, ToolRegistryEntry, WorkOrderSourceKind,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

// ---------------------------------------------------------------------------
// Outbound URL policy (gateway upstreams / MCP HTTP / model fetch)
// Self-configured private or loopback endpoints (local models such as
// Ollama) are allowed — that is an explicit admin choice. Cloud
// metadata endpoints and link-local addresses are always refused, so
// a tampered/imported config cannot turn the forwarder into an SSRF
// oracle for instance credentials.
// ---------------------------------------------------------------------------

fn ip_is_blocked(ip: std::net::IpAddr) -> bool {
  use std::net::IpAddr;
  match ip {
    IpAddr::V4(v4) => {
      let o = v4.octets();
      // Link-local (includes 169.254.169.254 cloud metadata).
      o[0] == 169 && o[1] == 254
        // Alibaba Cloud metadata.
        || o == [100, 100, 100, 200]
        || v4.is_unspecified()
    }
    IpAddr::V6(v6) => {
      let seg = v6.segments();
      // fe80::/10 link-local.
      (seg[0] & 0xffc0) == 0xfe80
        // fd00:ec2::254 (AWS IMDS over IPv6).
        || seg == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254]
        || v6.is_unspecified()
        || v6
          .to_ipv4_mapped()
          .is_some_and(|v4| ip_is_blocked(IpAddr::V4(v4)))
    }
  }
}

fn ip_is_private_or_loopback(ip: std::net::IpAddr) -> bool {
  use std::net::IpAddr;
  match ip {
    IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
    IpAddr::V6(v6) => {
      v6.is_loopback()
        || (v6.segments()[0] & 0xfe00) == 0xfc00
        || (v6.segments()[0] & 0xffc0) == 0xfe80
    }
  }
}

fn host_is_blocked(host: &str) -> bool {
  let lower = host
    .trim()
    .trim_matches(['[', ']'])
    .trim_end_matches('.')
    .to_ascii_lowercase();
  if lower == "metadata.google.internal" || lower == "metadata" {
    return true;
  }
  lower
    .parse::<std::net::IpAddr>()
    .is_ok_and(ip_is_blocked)
}

/// Validate an admin-configured outbound URL. Returns Ok(true) when
/// the literal host is private/loopback (allowed, but callers may
/// surface it), Err for non-http(s), missing host, embedded
/// credentials, or blocked metadata/link-local targets.
pub fn validate_outbound_url(raw: &str) -> Result<bool, String> {
  let trimmed = raw.trim();
  let parsed = url::Url::parse(trimmed)
    .map_err(|_| "地址格式无效，需为完整的 http:// 或 https:// URL".to_string())?;
  if !matches!(parsed.scheme(), "http" | "https") {
    return Err("地址需以 http:// 或 https:// 开头".to_string());
  }
  if !parsed.username().is_empty() || parsed.password().is_some() {
    return Err("地址中不能内嵌用户名/密码，请使用单独的密钥字段".to_string());
  }
  let host = parsed
    .host_str()
    .filter(|h| !h.trim().is_empty())
    .ok_or_else(|| "地址缺少主机名".to_string())?;
  if host_is_blocked(host) {
    return Err("该地址指向云元数据/链路本地端点，已拒绝（SSRF 防护）".to_string());
  }
  Ok(host
    .trim_matches(['[', ']'])
    .parse::<std::net::IpAddr>()
    .is_ok_and(ip_is_private_or_loopback)
    || host.eq_ignore_ascii_case("localhost"))
}

/// Async pre-flight for an outbound request: literal-host policy plus
/// DNS resolution check, so a hostname resolving to a metadata /
/// link-local address is refused. (Residual DNS-rebinding TOCTOU
/// between this check and the HTTP client's own resolution remains;
/// redirect targets are separately policy-checked.)
pub async fn ensure_outbound_host_allowed(raw: &str) -> Result<(), String> {
  validate_outbound_url(raw)?;
  let parsed = url::Url::parse(raw.trim()).map_err(|_| "地址格式无效".to_string())?;
  let host = parsed.host_str().unwrap_or("").trim_matches(['[', ']']);
  if host.parse::<std::net::IpAddr>().is_ok() || host.eq_ignore_ascii_case("localhost") {
    return Ok(());
  }
  let port = parsed.port_or_known_default().unwrap_or(443);
  let addrs = tokio::net::lookup_host((host, port))
    .await
    .map_err(|e| format!("解析上游主机 {host} 失败: {e}"))?;
  for addr in addrs {
    if ip_is_blocked(addr.ip()) {
      return Err(format!(
        "上游主机 {host} 解析到云元数据/链路本地地址 {}，已拒绝（SSRF 防护）",
        addr.ip()
      ));
    }
  }
  Ok(())
}

/// R2-09: shared redirect policy for every outbound client. The
/// initial URL is admin-configured (private/loopback model endpoints
/// allowed), but a redirect may not move the request to a metadata /
/// link-local / private / loopback / localhost target, carry embedded
/// credentials, downgrade https->http to another host, or exceed 3
/// hops — unless it stays on the exact initial host.
pub fn outbound_redirect_policy(initial_url: &str) -> reqwest::redirect::Policy {
  let initial = url::Url::parse(initial_url.trim()).ok();
  let initial_host = initial
    .as_ref()
    .and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()));
  let initial_scheme = initial
    .as_ref()
    .map(|u| u.scheme().to_ascii_lowercase())
    .unwrap_or_default();
  reqwest::redirect::Policy::custom(move |attempt| {
    if attempt.previous().len() >= 3 {
      return attempt.stop();
    }
    let url = attempt.url();
    if !matches!(url.scheme(), "http" | "https")
      || !url.username().is_empty()
      || url.password().is_some()
    {
      return attempt.error("重定向目标不合规，已拒绝");
    }
    let host = url
      .host_str()
      .map(|h| h.trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase())
      .unwrap_or_default();
    if host.is_empty() || host_is_blocked(&host) {
      return attempt.error("重定向目标为云元数据/链路本地地址，已拒绝");
    }
    let same_host = initial_host.as_deref() == Some(host.as_str());
    if !same_host {
      let private = host == "localhost"
        || host
          .parse::<std::net::IpAddr>()
          .is_ok_and(ip_is_private_or_loopback);
      if private {
        return attempt.error("重定向到私网/环回地址，已拒绝");
      }
      if initial_scheme == "https" && url.scheme() == "http" {
        return attempt.error("重定向降级到 http，已拒绝");
      }
    }
    attempt.follow()
  })
}

fn constant_time_eq_str(a: &str, b: &str) -> bool {
  let (a, b) = (a.as_bytes(), b.as_bytes());
  if a.len() != b.len() {
    return false;
  }
  let mut diff = 0u8;
  for (x, y) in a.iter().zip(b.iter()) {
    diff |= x ^ y;
  }
  diff == 0
}

// ---------------------------------------------------------------------------
// Role / template / method / tool defaults
// ---------------------------------------------------------------------------

/// (roleId, name, title) — contract-fixed roster.
pub const ROLE_DEFS: &[(&str, &str, &str)] = &[
  ("lead", "林岚", "部门总监"),
  ("audit", "沈砚", "独立主审"),
  ("copy", "南乔", "策略文案"),
  ("social", "陆遥", "研究增长"),
  ("red", "阿禾", "小红书编辑"),
  ("visual", "许墨", "视觉设计"),
  ("film", "江屿", "影视导演"),
  ("edit", "苏弦", "剪辑声音"),
  ("product", "程一", "产品体验"),
  ("motion", "明川", "动效演示"),
];

fn role_slot(role_id: &str) -> TeamRoleSlot {
  let (_, name, title) = ROLE_DEFS
    .iter()
    .find(|(id, _, _)| *id == role_id)
    .copied()
    .unwrap_or((role_id, "", ""));
  TeamRoleSlot {
    role_id: role_id.to_string(),
    name: name.to_string(),
    title: title.to_string(),
  }
}

pub fn default_team_templates() -> Vec<TeamTemplate> {
  let groups: &[(&str, &str, &[&str])] = &[
    (
      "prism-team-director-office",
      "总监办公室",
      &["lead", "social", "copy", "visual", "product", "audit"],
    ),
    (
      "prism-team-content-growth",
      "内容与增长",
      &["lead", "social", "copy", "red", "visual", "audit"],
    ),
    (
      "prism-team-film",
      "影像制作",
      &["lead", "film", "edit", "copy", "visual", "audit"],
    ),
    (
      "prism-team-product-demo",
      "产品与演示",
      &["lead", "product", "motion", "visual", "copy", "audit"],
    ),
  ];
  groups
    .iter()
    .map(|(id, name, roles)| TeamTemplate {
      id: id.to_string(),
      name: name.to_string(),
      roles: roles.iter().map(|r| role_slot(r)).collect(),
      workflow_mode: "commander".to_string(),
      created_at_ms: 0,
      updated_at_ms: 0,
    })
    .collect()
}

const ROLE_METHODS_TSV: &str = include_str!("../assets/role-methods.tsv");

pub fn default_role_methods() -> Vec<RoleMethod> {
  ROLE_METHODS_TSV
    .lines()
    .filter_map(|line| {
      let mut parts = line.splitn(4, '\t');
      let role_id = parts.next()?.trim();
      let id = parts.next()?.trim();
      let name = parts.next()?.trim();
      let action = parts.next()?.trim();
      if role_id.is_empty() || id.is_empty() {
        return None;
      }
      Some(RoleMethod {
        role_id: role_id.to_string(),
        id: id.to_string(),
        name: name.to_string(),
        action: action.to_string(),
        enabled: true,
      })
    })
    .collect()
}

fn tool_entry(
  id: &str,
  name: &str,
  kind: ToolKind,
  command: &str,
  args: &[&str],
  timeout_secs: u64,
  enabled: bool,
  note: &str,
) -> ToolRegistryEntry {
  ToolRegistryEntry {
    id: id.to_string(),
    name: name.to_string(),
    kind,
    command: command.to_string(),
    args_template: args.iter().map(|a| a.to_string()).collect(),
    url: String::new(),
    workdir: None,
    env: BTreeMap::new(),
    timeout_secs,
    enabled,
    note: note.to_string(),
    allowed_positions: Vec::new(),
  }
}

pub fn default_tool_registry() -> Vec<ToolRegistryEntry> {
  vec![
    tool_entry(
      "dreamina-cli",
      "即梦 CLI (dreamina)",
      ToolKind::Cli,
      "dreamina",
      &["{{input}}"],
      900,
      false,
      "默认禁用，确认登录授权后在工具注册表手动启用。需先在终端完成 dreamina 登录授权；生成消耗会员/积分。参数按 dreamina --help 调整，{{input}} 为运行输入。",
    ),
    tool_entry(
      "dreamina-canvas-cli",
      "即梦全能画布 CLI (dreamina-canvas)",
      ToolKind::Cli,
      "dreamina-canvas",
      &["{{input}}"],
      900,
      false,
      "默认禁用，确认登录授权后在工具注册表手动启用。需先完成登录授权；生成消耗会员/积分。参数按 dreamina-canvas --help 调整，{{input}} 为运行输入。",
    ),
    tool_entry(
      "libtv-cli",
      "LibTV CLI (libtv)",
      ToolKind::Cli,
      "libtv",
      &["{{input}}"],
      900,
      false,
      "默认禁用，确认登录授权后在工具注册表手动启用。需先完成网页登录授权；生成消耗积分。参数按 libtv --help 调整，{{input}} 为运行输入。",
    ),
    tool_entry(
      "jianying-mcp",
      "剪映 MCP（占位）",
      ToolKind::McpStdio,
      "",
      &[],
      300,
      false,
      "待填命令/地址；本地只有草稿技能，无官方 MCP 配置。填好 command 后再启用。",
    ),
  ]
}

/// Seed defaults when a collection is empty (first run / pre-existing store
/// without these tables). Returns true when anything changed. Note: if the
/// user deletes every entry, defaults reappear on next launch — same
/// trade-off as the empty-check seeding used for prompt templates.
pub fn ensure_prism_defaults(store: &mut AccountsStoreFile) -> bool {
  let mut changed = false;
  if store.team_templates.is_empty() {
    store.team_templates = default_team_templates();
    changed = true;
  }
  if store.role_methods.is_empty() {
    store.role_methods = default_role_methods();
    changed = true;
  }
  if store.tool_registry.is_empty() {
    store.tool_registry = default_tool_registry();
    changed = true;
  }
  // Roster seeding is one-shot (seeded flag), unlike the empty-check
  // collections above: deleting every member must not resurrect them.
  if !store.prism_members_seeded {
    if store.prism_members.is_empty() {
      store.prism_members = default_prism_members();
    }
    store.prism_members_seeded = true;
    changed = true;
  }
  changed
}

/// R3-08: one-shot tightening of legacy defaults for TEAM mode.
/// `auto_approve` defaulting off and seeded CLI tools defaulting
/// disabled only ever applied to fresh installs; a store created
/// before those defaults kept `autoApprove=true` and enabled
/// dreamina/libtv entries (runnable by every member, since seeded
/// entries have no position restriction). When team mode is on (at
/// startup, or the moment it is switched on) and this migration has
/// not run yet, turn both off once and report what changed so the
/// admin sees a notice. Single-user mode is untouched — the lone
/// operator's convenience settings stay, and the flag stays unset so
/// enabling team mode later still tightens. After the migration an
/// admin may deliberately re-enable either; the flag prevents the
/// migration from fighting that choice on every launch.
/// Returns (store changed — the one-shot flag was set, admin notice).
pub fn apply_security_defaults_migration(
  store: &mut AccountsStoreFile,
) -> (bool, Option<String>) {
  if store.settings.security_defaults_migrated
    || !store.settings.team_mode_enabled
  {
    return (false, None);
  }
  store.settings.security_defaults_migrated = true;
  let mut tightened: Vec<String> = Vec::new();
  if store.settings.auto_approve {
    store.settings.auto_approve = false;
    tightened.push("自动批准已关闭".to_string());
  }
  // Only the seeded entries (id + stock command); an admin's own
  // tools, or a seeded id repurposed to another command, stay as-is.
  const SEEDED_CLI: [(&str, &str); 3] = [
    ("dreamina-cli", "dreamina"),
    ("dreamina-canvas-cli", "dreamina-canvas"),
    ("libtv-cli", "libtv"),
  ];
  for tool in &mut store.tool_registry {
    if tool.enabled
      && SEEDED_CLI
        .iter()
        .any(|(id, command)| tool.id == *id && tool.command.trim() == *command)
    {
      tool.enabled = false;
      tightened.push(format!("预置工具「{}」已禁用", tool.name));
    }
  }
  if tightened.is_empty() {
    (true, None)
  } else {
    (
      true,
      Some(format!(
        "团队模式安全迁移：{}。如需继续使用，请管理员在设置/工具注册表中手动重新开启（仅迁移一次，之后不再自动关闭）。",
        tightened.join("；")
      )),
    )
  }
}

/// ROLE_DEFS role id -> team position id (team_accounts::TEAM_POSITIONS).
fn prism_member_position_id(role_id: &str) -> &'static str {
  match role_id {
    "lead" => "director",
    "audit" => "reviewer",
    "social" => "growth",
    "red" => "xhs",
    "copy" => "copy",
    "visual" => "visual",
    "film" => "film",
    "edit" => "edit",
    "product" => "product",
    "motion" => "motion",
    _ => "",
  }
}

/// Seed roster: one PrismMember per ROLE_DEFS entry, id = role id so
/// group member-role tags ([prism-role:lead]) and role_methods.role_id
/// line up with the roster entry.
pub fn default_prism_members() -> Vec<PrismMember> {
  ROLE_DEFS
    .iter()
    .map(|(role_id, name, title)| PrismMember {
      id: role_id.to_string(),
      name: name.to_string(),
      title: title.to_string(),
      position_id: prism_member_position_id(role_id).to_string(),
      avatar_char: name.chars().next().map(|c| c.to_string()).unwrap_or_default(),
      account: None,
      method_enabled: true,
      created_at_ms: 0,
      updated_at_ms: 0,
    })
    .collect()
}

/// Auto-team （智能体自主开团） protocol injected into the director
/// (lead) prompt at the group-chat assembly point. The frontend parses
/// these markers out of the director's reply and executes them; the
/// backend only teaches the syntax.
pub const AUTO_TEAM_PROTOCOL: &str = "[自主开团协议]\n\
  你是部门总监。遇到复杂任务（需要多岗位协作、单人难以高质量完成）时，你可以自主组建团队，在回复中输出标记招募成员智能体，前端会解析并执行：\n\
  - 开团：[auto-team:岗位id列表|任务摘要]，岗位id用英文逗号分隔、一次最多 8 位，可选 director,reviewer,copy,growth,xhs,visual,film,edit,product,motion,ops-executor（也可用角色 id lead,audit,social,red,ops）；例 [auto-team:copy,visual,reviewer|新品发布图文与审核]。\n\
  - 临时招募单个岗位：[recruit:岗位id|原因]；例 [recruit:film|需要补拍一条产品演示视频]。\n\
  - 任务完成或不再需要团队时建议解散：[dismiss-team]。\n\
  简单任务直接自己完成，不要为开团而开团；标记只在确有需要时输出，每个标记独占一行，不要把标记写进代码块或引用里。";

// ---------------------------------------------------------------------------
// Role-method selection (lexical + IDF, simplified port of the 折光 scorer)
// ---------------------------------------------------------------------------

/// Extract `X` from a member role string containing `[prism-role:X]`.
pub fn parse_prism_role(role: &str) -> Option<String> {
  let start = role.find("[prism-role:")? + "[prism-role:".len();
  let rest = &role[start..];
  let end = rest.find(']')?;
  let id = rest[..end].trim();
  if id.is_empty() || id.chars().count() > 64 {
    None
  } else {
    Some(id.to_string())
  }
}

fn tokenize(text: &str) -> Vec<String> {
  let lower = text.to_lowercase();
  let mut tokens: Vec<String> = Vec::new();
  let mut word = String::new();
  let mut cjk: Vec<char> = Vec::new();
  let flush_word = |word: &mut String, tokens: &mut Vec<String>| {
    if word.chars().count() >= 2 {
      tokens.push(std::mem::take(word));
    } else {
      word.clear();
    }
  };
  let flush_cjk = |cjk: &mut Vec<char>, tokens: &mut Vec<String>| {
    for ch in cjk.iter() {
      tokens.push(ch.to_string());
    }
    for pair in cjk.windows(2) {
      tokens.push(pair.iter().collect());
    }
    cjk.clear();
  };
  for ch in lower.chars() {
    if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
      flush_cjk(&mut cjk, &mut tokens);
      word.push(ch);
    } else if ('\u{4e00}'..='\u{9fff}').contains(&ch) {
      flush_word(&mut word, &mut tokens);
      cjk.push(ch);
    } else {
      flush_word(&mut word, &mut tokens);
      flush_cjk(&mut cjk, &mut tokens);
    }
  }
  flush_word(&mut word, &mut tokens);
  flush_cjk(&mut cjk, &mut tokens);
  tokens
}

/// Pick up to `limit` enabled methods for `role_id` ranked by lexical
/// overlap with `query` (IDF-weighted, name hits weigh 3x). When nothing
/// matches lexically, the first `limit` methods in stored order are
/// returned so the role still gets its standing methods.
pub fn select_methods(
  query: &str,
  role_id: &str,
  methods: &[RoleMethod],
  limit: usize,
) -> Vec<RoleMethod> {
  let docs: Vec<&RoleMethod> = methods
    .iter()
    .filter(|m| m.enabled && m.role_id == role_id)
    .collect();
  if docs.is_empty() || limit == 0 {
    return Vec::new();
  }
  let query_tokens: HashSet<String> = tokenize(query).into_iter().collect();
  if query_tokens.is_empty() {
    return docs.into_iter().take(limit).cloned().collect();
  }
  let name_tokens: Vec<HashSet<String>> = docs
    .iter()
    .map(|m| tokenize(&m.name).into_iter().collect())
    .collect();
  let doc_tokens: Vec<HashSet<String>> = docs
    .iter()
    .map(|m| {
      tokenize(&format!("{} {} {}", m.id, m.name, m.action))
        .into_iter()
        .collect()
    })
    .collect();
  let n = docs.len() as f64;
  let mut df: HashMap<&str, usize> = HashMap::new();
  for set in &doc_tokens {
    for tok in set {
      *df.entry(tok.as_str()).or_insert(0) += 1;
    }
  }
  let mut scored: Vec<(usize, f64)> = docs
    .iter()
    .enumerate()
    .map(|(idx, _)| {
      let mut score = 0.0f64;
      for tok in &query_tokens {
        if doc_tokens[idx].contains(tok) {
          let idf = ((n + 1.0) / (*df.get(tok.as_str()).unwrap_or(&0) as f64 + 1.0)).ln() + 1.0;
          let weight = if name_tokens[idx].contains(tok) { 3.0 } else { 1.0 };
          score += idf * weight;
        }
      }
      (idx, score)
    })
    .collect();
  scored.sort_by(|a, b| {
    b.1
      .partial_cmp(&a.1)
      .unwrap_or(std::cmp::Ordering::Equal)
      .then(a.0.cmp(&b.0))
  });
  if scored.first().is_some_and(|(_, s)| *s <= 0.0) {
    return docs.into_iter().take(limit).cloned().collect();
  }
  scored
    .into_iter()
    .take(limit)
    .map(|(idx, _)| docs[idx].clone())
    .collect()
}

/// Render the injection section appended to group-chat system prompts.
pub fn method_section(query: &str, role_id: &str, methods: &[RoleMethod], limit: usize) -> Option<String> {
  let picked = select_methods(query, role_id, methods, limit);
  if picked.is_empty() {
    return None;
  }
  let lines: Vec<String> = picked
    .iter()
    .map(|m| format!("- {}：{}", m.name.trim(), m.action.trim()))
    .collect();
  Some(format!("[岗位方法]\n{}", lines.join("\n")))
}

// ---------------------------------------------------------------------------
// Work-order dedupe
// ---------------------------------------------------------------------------

pub fn work_order_dedupe_key(
  source_kind: WorkOrderSourceKind,
  group_id: Option<&str>,
  account: Option<&AccountKey>,
  content: &str,
) -> String {
  let source = match source_kind {
    WorkOrderSourceKind::Group => "group",
    WorkOrderSourceKind::Direct => "direct",
  };
  let scope = match (group_id, account) {
    (Some(gid), _) if !gid.trim().is_empty() => format!("group:{}", gid.trim()),
    (_, Some(key)) => format!("account:{}:{}", key.provider_id.as_str(), key.uuid),
    _ => "none".to_string(),
  };
  let material = format!("{source}\n{scope}\n{}", content.trim());
  let digest = Sha256::digest(material.as_bytes());
  digest.iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------------------
// Tool registry runner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRunResult {
  pub ok: bool,
  pub output: String,
  pub error: Option<String>,
}

impl ToolRunResult {
  fn fail(error: impl Into<String>) -> Self {
    Self {
      ok: false,
      output: String::new(),
      error: Some(error.into()),
    }
  }
}

const TOOL_OUTPUT_CHAR_LIMIT: usize = 200_000;

fn truncate_output(text: String) -> String {
  if text.chars().count() <= TOOL_OUTPUT_CHAR_LIMIT {
    return text;
  }
  let kept: String = text.chars().take(TOOL_OUTPUT_CHAR_LIMIT).collect();
  format!("{kept}\n…[输出已截断]")
}

/// R2-13: global cap on concurrent registry tool runs (CLI + MCP).
static REGISTRY_TOOL_ACTIVE: AtomicUsize = AtomicUsize::new(0);
const REGISTRY_TOOL_MAX_CONCURRENT: usize = 4;

pub async fn run_registry_tool(entry: &ToolRegistryEntry, input: &str) -> ToolRunResult {
  if !entry.enabled {
    return ToolRunResult::fail(format!("工具「{}」未启用，请先在工具注册表中启用", entry.name));
  }
  if REGISTRY_TOOL_ACTIVE.fetch_add(1, Ordering::SeqCst) >= REGISTRY_TOOL_MAX_CONCURRENT {
    REGISTRY_TOOL_ACTIVE.fetch_sub(1, Ordering::SeqCst);
    return ToolRunResult::fail("工具并发已达上限（4），请等当前任务结束后再试");
  }
  struct ActiveGuard;
  impl Drop for ActiveGuard {
    fn drop(&mut self) {
      REGISTRY_TOOL_ACTIVE.fetch_sub(1, Ordering::SeqCst);
    }
  }
  let _guard = ActiveGuard;
  match entry.kind {
    ToolKind::Cli => run_cli_tool(entry, input).await,
    ToolKind::McpStdio | ToolKind::McpHttp => run_mcp_tool(entry, input).await,
  }
}

async fn run_cli_tool(entry: &ToolRegistryEntry, input: &str) -> ToolRunResult {
  let command = entry.command.trim().to_string();
  if command.is_empty() {
    return ToolRunResult::fail(format!("工具「{}」未填写命令，无法运行", entry.name));
  }
  let args: Vec<String> = entry
    .args_template
    .iter()
    .map(|a| a.replace("{{input}}", input))
    .collect();
  let env: Vec<(String, String)> = entry.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
  let workdir = entry
    .workdir
    .as_deref()
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(str::to_string);
  let timeout = Duration::from_secs(entry.timeout_secs.clamp(1, 3600));
  let joined = tokio::task::spawn_blocking(move || {
    run_cli_blocking(&command, &args, &env, workdir.as_deref(), timeout)
  })
  .await;
  match joined {
    Ok(result) => result,
    Err(err) => ToolRunResult::fail(format!("工具运行任务异常: {err}")),
  }
}

/// R3-13: dangerous tool-env keys, mirroring the frontend blacklist
/// (prism-team.ts DANGEROUS_ENV_EXACT/PREFIX) so saving an entry via
/// direct IPC or importing a backup cannot smuggle loader/interpreter
/// hijack variables past the UI check. Enforced both when an entry
/// is saved and again at execution time.
pub fn dangerous_tool_env_key(key: &str) -> bool {
  let valid_name = !key.is_empty()
    && key
      .chars()
      .next()
      .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
    && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
  if !valid_name {
    return true;
  }
  let upper = key.to_ascii_uppercase();
  const EXACT: &[&str] = &[
    "PATH", "PATHEXT", "COMSPEC", "SYSTEMROOT", "WINDIR", "HOME",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "SHELL",
    "ENV", "BASH_ENV", "ZDOTDIR", "NODE_OPTIONS", "NODE_PATH",
    "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME", "RUBYOPT", "RUBYLIB",
    "PERL5OPT", "PERL5LIB", "PERL5DB", "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "CLASSPATH", "GIT_SSH",
    "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER",
    "SUDO_ASKPASS", "SSH_ASKPASS", "OPENSSL_CONF", "OPENSSL_ENGINES",
    "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ASAR", "DOTNET_STARTUP_HOOKS",
    "GLIBC_TUNABLES", "HOSTALIASES", "RESOLV_HOST_CONF", "IFS",
    "PSMODULEPATH", "POWERSHELL_TELEMETRY_OPTOUT", "CHROME_FLAGS",
    "GNOME_DESKTOP_SESSION_ID",
  ];
  const PREFIX: &[&str] = &[
    "LD_", "DYLD_", "_LD_", "CORECLR_", "ASPNETCORE_", "DOTNET_",
    "MALLOC_", "POWERSHELL_", "GIT_CONFIG", "NPM_CONFIG_", "BASH_FUNC_",
  ];
  EXACT.contains(&upper.as_str())
    || PREFIX.iter().any(|pre| upper.starts_with(pre))
}

fn run_cli_blocking(
  command: &str,
  args: &[String],
  env: &[(String, String)],
  workdir: Option<&str>,
  timeout: Duration,
) -> ToolRunResult {
  use std::io::Read;
  use std::process::{Command, Stdio};
  let mut cmd = Command::new(command);
  cmd
    .args(args)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
  // Do not inherit the app process environment: it may carry secrets
  // the tool has no business seeing. Only a small allowlist needed
  // for ordinary CLI operation passes through, plus the entry's own
  // explicitly configured env.
  cmd.env_clear();
  for key in [
    "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR",
    "SHELL", "SystemRoot", "PATHEXT", "APPDATA", "LOCALAPPDATA",
    "USERPROFILE", "TEMP", "TMP",
  ] {
    if let Some(value) = std::env::var_os(key) {
      cmd.env(key, value);
    }
  }
  for (k, v) in env {
    // R2-13/R3-13: entry env must not hijack the loader/interpreter
    // (full frontend-aligned blacklist, not just the original nine).
    if dangerous_tool_env_key(k) {
      continue;
    }
    cmd.env(k, v);
  }
  // R2-13: own process group so timeout kills grandchildren too.
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
  }
  if let Some(dir) = workdir {
    cmd.current_dir(dir);
  }
  let mut child = match cmd.spawn() {
    Ok(child) => child,
    Err(err) => {
      return ToolRunResult::fail(format!(
        "启动命令「{command}」失败: {err}（请确认已安装且在 PATH 中，或填写绝对路径）"
      ));
    }
  };
  // Drain pipes on side threads so a chatty child cannot deadlock on a
  // full pipe buffer while we poll for exit / timeout.
  let (out_tx, out_rx) = std::sync::mpsc::channel::<Vec<u8>>();
  let mut out_pipe = child.stdout.take();
  let _out_thread = std::thread::spawn(move || {
    let mut buf = Vec::new();
    if let Some(pipe) = out_pipe.as_mut() {
      // Bounded read: a chatty tool cannot exhaust memory; excess is
      // drained and discarded so the child never blocks on the pipe.
      let _ = pipe.by_ref().take(1024 * 1024).read_to_end(&mut buf);
      let mut sink = [0u8; 8192];
      loop {
        match pipe.read(&mut sink) {
          Ok(0) | Err(_) => break,
          Ok(_) => {}
        }
      }
    }
    let _ = out_tx.send(buf);
  });
  let (err_tx, err_rx) = std::sync::mpsc::channel::<Vec<u8>>();
  let mut err_pipe = child.stderr.take();
  let _err_thread = std::thread::spawn(move || {
    let mut buf = Vec::new();
    if let Some(pipe) = err_pipe.as_mut() {
      let _ = pipe.by_ref().take(1024 * 1024).read_to_end(&mut buf);
      let mut sink = [0u8; 8192];
      loop {
        match pipe.read(&mut sink) {
          Ok(0) | Err(_) => break,
          Ok(_) => {}
        }
      }
    }
    let _ = err_tx.send(buf);
  });
  let child_pid = child.id();
  let deadline = std::time::Instant::now() + timeout;
  let status = loop {
    match child.try_wait() {
      Ok(Some(status)) => break Some(status),
      Ok(None) => {
        if std::time::Instant::now() >= deadline {
          // Kill the whole process group first (grandchildren inherit
          // the pipes and would otherwise hold the readers forever).
          #[cfg(unix)]
          {
            let _ = std::process::Command::new("/bin/kill")
              .args(["-KILL", &format!("-{child_pid}")])
              .stdout(Stdio::null())
              .stderr(Stdio::null())
              .status();
          }
          let _ = child.kill();
          let _ = child.wait();
          break None;
        }
        std::thread::sleep(Duration::from_millis(50));
      }
      Err(err) => {
        return ToolRunResult::fail(format!("等待命令「{command}」结束失败: {err}"));
      }
    }
  };
  // Bounded wait: a grandchild that escaped the group (setsid) and
  // holds a pipe must not block the runner forever.
  let stdout = String::from_utf8_lossy(
    &out_rx
      .recv_timeout(Duration::from_secs(2))
      .unwrap_or_default(),
  )
  .into_owned();
  let stderr = String::from_utf8_lossy(
    &err_rx
      .recv_timeout(Duration::from_secs(2))
      .unwrap_or_default(),
  )
  .into_owned();
  let mut output = stdout;
  if !stderr.trim().is_empty() {
    if !output.is_empty() && !output.ends_with('\n') {
      output.push('\n');
    }
    output.push_str("[stderr]\n");
    output.push_str(&stderr);
  }
  match status {
    None => ToolRunResult {
      ok: false,
      output: truncate_output(output),
      error: Some(format!("命令超时（{} 秒），已终止", timeout.as_secs())),
    },
    Some(status) if status.success() => ToolRunResult {
      ok: true,
      output: truncate_output(output),
      error: None,
    },
    Some(status) => ToolRunResult {
      ok: false,
      output: truncate_output(output),
      error: Some(match status.code() {
        Some(code) => format!("命令退出码 {code}"),
        None => "命令被信号终止".to_string(),
      }),
    },
  }
}

#[cfg(desktop)]
async fn run_mcp_tool(entry: &ToolRegistryEntry, input: &str) -> ToolRunResult {
  use crate::mcp_bridge::{list_server_tools, DiscoveredMcpBinding, McpClientPool};
  use crate::storage::{McpServerConfig, McpTransportKind};
  let transport = match entry.kind {
    ToolKind::McpHttp => McpTransportKind::Http,
    _ => McpTransportKind::Stdio,
  };
  if transport == McpTransportKind::Stdio && entry.command.trim().is_empty() {
    return ToolRunResult::fail(format!(
      "工具「{}」未填写 MCP 启动命令，无法运行（占位条目需先补命令）",
      entry.name
    ));
  }
  if transport == McpTransportKind::Http && entry.url.trim().is_empty() {
    return ToolRunResult::fail(format!("工具「{}」未填写 MCP HTTP 地址，无法运行", entry.name));
  }
  let cfg = McpServerConfig {
    id: entry.id.clone(),
    name: entry.name.clone(),
    enabled: true,
    transport,
    command: entry.command.trim().to_string(),
    args: entry.args_template.clone(),
    url: entry.url.trim().to_string(),
    bearer_token: entry
      .env
      .get("BEARER_TOKEN")
      .cloned()
      .unwrap_or_default(),
  };
  let timeout = Duration::from_secs(entry.timeout_secs.clamp(1, 3600));
  let trimmed = input.trim();
  // Input convention: empty = list tools; JSON {"tool": "...", "arguments": {...}}
  // = call that tool. Anything else is an explicit error, never a guess.
  let call: Option<(String, Value)> = if trimmed.is_empty() {
    None
  } else {
    match serde_json::from_str::<Value>(trimmed) {
      Ok(v) => match v.get("tool").and_then(|t| t.as_str()) {
        Some(tool) if !tool.trim().is_empty() => Some((
          tool.trim().to_string(),
          v.get("arguments").cloned().unwrap_or_else(|| json!({})),
        )),
        _ => {
          return ToolRunResult::fail(
            "MCP 工具输入格式：留空=列出工具；或 JSON {\"tool\":\"工具名\",\"arguments\":{...}} 调用指定工具",
          );
        }
      },
      Err(_) => {
        return ToolRunResult::fail(
          "MCP 工具输入格式：留空=列出工具；或 JSON {\"tool\":\"工具名\",\"arguments\":{...}} 调用指定工具",
        );
      }
    }
  };
  let fut = async {
    match call {
      None => list_server_tools(&cfg).await.map(|tools| {
        if tools.is_empty() {
          "（该 MCP 服务未暴露工具）".to_string()
        } else {
          tools
            .iter()
            .map(|t| {
              if t.description.trim().is_empty() {
                format!("- {}", t.name)
              } else {
                format!("- {}：{}", t.name, t.description.trim())
              }
            })
            .collect::<Vec<_>>()
            .join("\n")
        }
      }),
      Some((tool, arguments)) => {
        let pool = McpClientPool::new();
        let binding = DiscoveredMcpBinding {
          server: cfg.clone(),
          remote_name: tool,
        };
        pool.call_tool(&binding, arguments).await
      }
    }
  };
  match tokio::time::timeout(timeout, fut).await {
    Ok(Ok(output)) => ToolRunResult {
      ok: true,
      output: truncate_output(output),
      error: None,
    },
    Ok(Err(err)) => ToolRunResult::fail(err),
    Err(_) => ToolRunResult::fail(format!("MCP 工具超时（{} 秒）", timeout.as_secs())),
  }
}

#[cfg(not(desktop))]
async fn run_mcp_tool(entry: &ToolRegistryEntry, _input: &str) -> ToolRunResult {
  ToolRunResult::fail(format!(
    "工具「{}」是 MCP 类型，仅桌面端可运行（移动端无 mcp_bridge）",
    entry.name
  ))
}

// ---------------------------------------------------------------------------
// Local gateway: config/pool selection + upstream forwarding HTTP service
// ---------------------------------------------------------------------------

struct GatewayShared {
  config: LocalGatewayConfig,
  upstreams: Vec<GatewayUpstream>,
}

pub struct LocalGatewayRuntime {
  shared: Arc<StdMutex<GatewayShared>>,
  running: AtomicBool,
  last_error: StdMutex<Option<String>>,
  total_requests: AtomicU64,
  active_requests: AtomicUsize,
  active_connections: AtomicUsize,
  auth_failures: StdMutex<HashMap<std::net::IpAddr, (u32, std::time::Instant)>>,
  pool_cursor: AtomicUsize,
  stop: StdMutex<Option<tokio::sync::oneshot::Sender<()>>>,
  handle: tokio::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
  lifecycle: tokio::sync::Mutex<()>,
}

impl LocalGatewayRuntime {
  pub fn new(config: LocalGatewayConfig, upstreams: Vec<GatewayUpstream>) -> Arc<Self> {
    Arc::new(Self {
      shared: Arc::new(StdMutex::new(GatewayShared { config, upstreams })),
      running: AtomicBool::new(false),
      last_error: StdMutex::new(None),
      total_requests: AtomicU64::new(0),
      active_requests: AtomicUsize::new(0),
      active_connections: AtomicUsize::new(0),
      auth_failures: StdMutex::new(HashMap::new()),
      pool_cursor: AtomicUsize::new(0),
      stop: StdMutex::new(None),
      handle: tokio::sync::Mutex::new(None),
      lifecycle: tokio::sync::Mutex::new(()),
    })
  }

  fn shared_snapshot(&self) -> (LocalGatewayConfig, Vec<GatewayUpstream>) {
    match self.shared.lock() {
      Ok(guard) => (guard.config.clone(), guard.upstreams.clone()),
      Err(poisoned) => {
        let guard = poisoned.into_inner();
        (guard.config.clone(), guard.upstreams.clone())
      }
    }
  }

  pub fn status(&self) -> LocalGatewayStatus {
    let (config, _upstreams) = self.shared_snapshot();
    let port = if config.port >= 1024 {
      config.port
    } else {
      crate::storage::default_local_gateway_port()
    };
    LocalGatewayStatus {
      supported: true,
      enabled: config.enabled,
      running: self.running.load(Ordering::SeqCst),
      port,
      allow_lan: config.allow_lan,
      api_key: config.api_key.clone(),
      base_url: format!("http://127.0.0.1:{port}/v1"),
      // LAN URL enumeration is not implemented; base_url stays loopback.
      lan_urls: Vec::new(),
      active_pools: config.pools.iter().filter(|p| p.enabled).count(),
      total_requests: self.total_requests.load(Ordering::SeqCst),
      last_error: self.last_error.lock().ok().and_then(|g| g.clone()),
    }
  }

  pub fn stop(&self) {
    if let Ok(mut guard) = self.stop.lock() {
      if let Some(tx) = guard.take() {
        let _ = tx.send(());
      }
    }
    self.running.store(false, Ordering::SeqCst);
  }

  /// Replace config/upstreams and (re)start the listener when enabled.
  pub async fn sync(self: &Arc<Self>, config: LocalGatewayConfig, upstreams: Vec<GatewayUpstream>) {
    let _guard = self.lifecycle.lock().await;
    self.stop();
    if let Some(prev) = self.handle.lock().await.take() {
      let _ = tokio::time::timeout(Duration::from_millis(600), prev).await;
    }
    if let Ok(mut guard) = self.shared.lock() {
      guard.config = config.clone();
      guard.upstreams = upstreams;
    }
    if let Ok(mut err) = self.last_error.lock() {
      *err = None;
    }
    if !config.enabled {
      return;
    }
    let port = if config.port >= 1024 {
      config.port
    } else {
      crate::storage::default_local_gateway_port()
    };
    // LAN binding requires a non-empty API key. A config that arrives
    // here with allow_lan + empty key (import/restore/hand-edited
    // store) is downgraded to loopback instead of serving the LAN
    // unauthenticated.
    // R2-10: LAN requires a strong key (>=16 chars), not just any key.
    let lan_without_key =
      config.allow_lan && config.api_key.trim().chars().count() < 16;
    if lan_without_key {
      if let Ok(mut err) = self.last_error.lock() {
        *err = Some(
          "已开启局域网访问但网关 API Key 为空或过弱（需至少 16 位），已降级为仅本机访问；请设置强 Key 后重新启用"
            .to_string(),
        );
      }
    }
    let host = if config.allow_lan && !lan_without_key {
      "0.0.0.0"
    } else {
      "127.0.0.1"
    };
    let bind_addr = format!("{host}:{port}");
    let listener = match TcpListener::bind(&bind_addr).await {
      Ok(listener) => listener,
      Err(err) => {
        if let Ok(mut guard) = self.last_error.lock() {
          *guard = Some(format!("绑定本地网关端口 {bind_addr} 失败: {err}"));
        }
        return;
      }
    };
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    if let Ok(mut guard) = self.stop.lock() {
      *guard = Some(stop_tx);
    }
    self.running.store(true, Ordering::SeqCst);
    let runtime = Arc::clone(self);
    let handle = tauri::async_runtime::spawn(async move {
      loop {
        tokio::select! {
          _ = &mut stop_rx => break,
          accepted = listener.accept() => {
            match accepted {
              Ok((stream, peer)) => {
                // R2-10: cap unauthenticated connection flood.
                if runtime.active_connections.fetch_add(1, Ordering::SeqCst) >= 64 {
                  runtime.active_connections.fetch_sub(1, Ordering::SeqCst);
                  drop(stream);
                  continue;
                }
                let rt = Arc::clone(&runtime);
                tauri::async_runtime::spawn(async move {
                  handle_gateway_http(stream, peer, Arc::clone(&rt)).await;
                  rt.active_connections.fetch_sub(1, Ordering::SeqCst);
                });
              }
              Err(err) => {
                if let Ok(mut guard) = runtime.last_error.lock() {
                  *guard = Some(format!("网关接收连接失败: {err}"));
                }
                break;
              }
            }
          }
        }
      }
      runtime.running.store(false, Ordering::SeqCst);
    });
    *self.handle.lock().await = Some(handle);
  }

  /// Pool account selection only (round-robin rotates, failover takes the
  /// first). Execution never runs on pool accounts; forwarding uses
  /// upstreams. Returns the selected account key string.
  pub fn pick_pool_account(&self, pool: &LocalGatewayPool) -> Option<String> {
    let keys: Vec<&String> = pool
      .account_keys
      .iter()
      .filter(|k| !k.trim().is_empty())
      .collect();
    if keys.is_empty() {
      return None;
    }
    let idx = match pool.strategy {
      GatewayRoutingStrategy::RoundRobin => {
        self.pool_cursor.fetch_add(1, Ordering::SeqCst) % keys.len()
      }
      GatewayRoutingStrategy::Failover => 0,
    };
    Some(keys[idx].clone())
  }

  /// Test a pool: select an account (selection logic only), then verify the
  /// execution path by sending a minimal chat completion through an enabled
  /// upstream. Without an enabled upstream this honestly reports failure.
  pub async fn test_pool(&self, pool_id: &str) -> LocalGatewayPoolTestResult {
    let started = std::time::Instant::now();
    let (config, upstreams) = self.shared_snapshot();
    let Some(pool) = config.pools.iter().find(|p| p.id == pool_id) else {
      return LocalGatewayPoolTestResult {
        ok: false,
        account_label: None,
        reply_preview: None,
        latency_ms: 0,
        error: Some("账号池不存在（可能已被删除）".to_string()),
      };
    };
    let account_label = self.pick_pool_account(pool);
    if account_label.is_none() {
      return LocalGatewayPoolTestResult {
        ok: false,
        account_label: None,
        reply_preview: None,
        latency_ms: started.elapsed().as_millis() as u64,
        error: Some("账号池未勾选任何账号，无法选号".to_string()),
      };
    }
    let Some(upstream) = upstreams.iter().find(|u| u.enabled && !u.base_url.trim().is_empty())
    else {
      return LocalGatewayPoolTestResult {
        ok: false,
        account_label,
        reply_preview: None,
        latency_ms: started.elapsed().as_millis() as u64,
        error: Some(
          "已选号，但执行转发走上游：当前没有启用的网关上游，请先在网关设置中添加上游（baseUrl + modelMap）"
            .to_string(),
        ),
      };
    };
    let upstream_model = upstream
      .model_map
      .get(&pool.model_alias)
      .cloned()
      .or_else(|| upstream.model_map.values().next().cloned())
      .unwrap_or_else(|| pool.model_alias.clone());
    let body = json!({
      "model": upstream_model,
      "stream": false,
      "messages": [{ "role": "user", "content": "你好，请简短回复 OK" }],
    });
    match forward_chat_completion(upstream, body).await {
      Ok((status, text)) => {
        let preview = extract_reply_preview(&text);
        LocalGatewayPoolTestResult {
          ok: (200..300).contains(&status),
          account_label,
          reply_preview: preview,
          latency_ms: started.elapsed().as_millis() as u64,
          error: if (200..300).contains(&status) {
            None
          } else {
            Some(format!("上游返回 HTTP {status}：{}", preview_text(&text, 200)))
          },
        }
      }
      Err(err) => LocalGatewayPoolTestResult {
        ok: false,
        account_label,
        reply_preview: None,
        latency_ms: started.elapsed().as_millis() as u64,
        error: Some(err),
      },
    }
  }
}

fn preview_text(text: &str, limit: usize) -> String {
  text.chars().take(limit).collect()
}

fn extract_reply_preview(body: &str) -> Option<String> {
  let value: Value = serde_json::from_str(body).ok()?;
  let content = value
    .get("choices")?
    .as_array()?
    .first()?
    .get("message")?
    .get("content")?
    .as_str()?;
  Some(preview_text(content.trim(), 200))
}

async fn forward_chat_completion(
  upstream: &GatewayUpstream,
  body: Value,
) -> Result<(u16, String), String> {
  let base = upstream.base_url.trim().trim_end_matches('/');
  let url = format!("{base}/chat/completions");
  ensure_outbound_host_allowed(&url).await?;
  let client = crate::platform::new_reqwest_client_builder()
    .connect_timeout(Duration::from_secs(10))
    .timeout(Duration::from_secs(180))
    .redirect(outbound_redirect_policy(&url))
    .build()
    .map_err(|e| format!("初始化上游客户端失败: {e}"))?;
  let mut req = client.post(&url).json(&body);
  if !upstream.api_key.trim().is_empty() {
    req = req.bearer_auth(upstream.api_key.trim());
  }
  let resp = req
    .send()
    .await
    .map_err(|e| format!("转发到上游「{}」失败: {e}", upstream.name))?;
  let status = resp.status().as_u16();
  // Bounded body read: a hostile/broken upstream cannot exhaust
  // memory with an unbounded response.
  const MAX_UPSTREAM_BODY: usize = 8 * 1024 * 1024;
  let mut resp = resp;
  let mut body: Vec<u8> = Vec::new();
  loop {
    match resp.chunk().await {
      Ok(Some(chunk)) => {
        if body.len() + chunk.len() > MAX_UPSTREAM_BODY {
          return Err(format!(
            "上游「{}」响应超过 {}MB 上限，已中止",
            upstream.name,
            MAX_UPSTREAM_BODY / (1024 * 1024)
          ));
        }
        body.extend_from_slice(&chunk);
      }
      Ok(None) => break,
      Err(e) => {
        return Err(format!("读取上游「{}」响应失败: {e}", upstream.name));
      }
    }
  }
  Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// Resolve a requested model to (upstream, upstream model). Pool aliases
/// select an account first (selection only), then forward via upstream.
fn resolve_gateway_route<'a>(
  runtime: &LocalGatewayRuntime,
  config: &'a LocalGatewayConfig,
  upstreams: &'a [GatewayUpstream],
  model: &str,
) -> Result<(&'a GatewayUpstream, String), (u16, String)> {
  let enabled: Vec<&GatewayUpstream> = upstreams
    .iter()
    .filter(|u| u.enabled && !u.base_url.trim().is_empty())
    .collect();
  // Direct modelMap hit on any enabled upstream.
  for &upstream in &enabled {
    if let Some(mapped) = upstream.model_map.get(model) {
      return Ok((upstream, mapped.clone()));
    }
  }
  // Pool alias: pick account (selection logic), forward via first upstream.
  if let Some(pool) = config
    .pools
    .iter()
    .find(|p| p.enabled && p.model_alias == model)
  {
    let _selected_account = runtime.pick_pool_account(pool);
    return match enabled.first() {
      Some(&upstream) => {
        let mapped = upstream
          .model_map
          .values()
          .next()
          .cloned()
          .unwrap_or_else(|| model.to_string());
        Ok((upstream, mapped))
      }
      None => Err((
        502,
        "账号池已选号，但执行转发走上游：当前没有启用的网关上游".to_string(),
      )),
    };
  }
  // Unmapped model with an upstream that has no modelMap: pass through.
  if let Some(&upstream) = enabled.iter().find(|u| u.model_map.is_empty()) {
    return Ok((upstream, model.to_string()));
  }
  if enabled.is_empty() {
    return Err((502, "没有启用的网关上游，无法转发".to_string()));
  }
  Err((404, format!("模型「{model}」未在任何启用上游的 modelMap 或账号池别名中配置")))
}

async fn handle_gateway_http(
  mut stream: TcpStream,
  peer: std::net::SocketAddr,
  runtime: Arc<LocalGatewayRuntime>,
) {
  let (req_line, headers, body) = match read_http_request(&mut stream).await {
    Ok(parts) => parts,
    Err(_) => return,
  };
  let (config, upstreams) = runtime.shared_snapshot();
  let mut parts = req_line.split_whitespace();
  let method = parts.next().unwrap_or("");
  let raw_path = parts.next().unwrap_or("/");
  let path = raw_path.split('?').next().unwrap_or("/");

  // R2-10: per-IP auth-failure lockout (10 failures / 5 min).
  let locked_out = {
    let now = std::time::Instant::now();
    if let Ok(mut failures) = runtime.auth_failures.lock() {
      failures.retain(|_, (_, at)| now.duration_since(*at) < Duration::from_secs(300));
      if failures.len() > 4096 {
        failures.clear();
      }
      failures.get(&peer.ip()).is_some_and(|(count, _)| *count >= 10)
    } else {
      false
    }
  };
  if locked_out {
    let _ = write_http_json(
      &mut stream,
      429,
      &json!({ "error": { "message": "too many authentication failures", "type": "rate_limit_error" } }),
    )
    .await;
    return;
  }
  if config.allow_lan && config.api_key.trim().chars().count() < 16 {
    // Defense in depth (sync() already downgrades the bind): never
    // serve a LAN-configured gateway without a key.
    let _ = write_http_json(
      &mut stream,
      401,
      &json!({ "error": { "message": "gateway api key not configured", "type": "invalid_request_error" } }),
    )
    .await;
    return;
  }
  if !config.api_key.trim().is_empty() {
    let presented = headers
      .get("authorization")
      .map(String::as_str)
      .unwrap_or("")
      .strip_prefix("Bearer ")
      .or_else(|| {
        headers
          .get("authorization")
          .map(String::as_str)
          .unwrap_or("")
          .strip_prefix("bearer ")
      })
      .map(str::trim)
      .unwrap_or("");
    if !constant_time_eq_str(presented, config.api_key.trim()) {
      if let Ok(mut failures) = runtime.auth_failures.lock() {
        let entry = failures
          .entry(peer.ip())
          .or_insert((0, std::time::Instant::now()));
        entry.0 += 1;
        entry.1 = std::time::Instant::now();
      }
      let _ = write_http_json(
        &mut stream,
        401,
        &json!({ "error": { "message": "unauthorized", "type": "invalid_request_error" } }),
      )
      .await;
      return;
    }
    // R3-11: successful auth clears this IP's failure count, so a
    // shared NAT address is not left one typo from a 5-minute lockout.
    if let Ok(mut failures) = runtime.auth_failures.lock() {
      failures.remove(&peer.ip());
    }
  }

  match (method, path) {
    ("GET", "/") | ("GET", "/health") | ("GET", "/v1") => {
      let _ = write_http_json(
        &mut stream,
        200,
        &json!({ "ok": true, "server": "diehao-local-gateway" }),
      )
      .await;
    }
    ("GET", "/v1/models") => {
      let mut data: Vec<Value> = Vec::new();
      for upstream in upstreams.iter().filter(|u| u.enabled) {
        for alias in upstream.model_map.keys() {
          data.push(json!({
            "id": alias,
            "object": "model",
            "owned_by": if upstream.name.trim().is_empty() { "upstream" } else { upstream.name.trim() },
          }));
        }
      }
      for pool in config.pools.iter().filter(|p| p.enabled) {
        if !pool.model_alias.trim().is_empty()
          && !data.iter().any(|m| m.get("id").and_then(|v| v.as_str()) == Some(pool.model_alias.as_str()))
        {
          data.push(json!({
            "id": pool.model_alias,
            "object": "model",
            "owned_by": "local-pool",
          }));
        }
      }
      let _ = write_http_json(&mut stream, 200, &json!({ "object": "list", "data": data })).await;
    }
    ("POST", "/v1/chat/completions") => {
      const MAX_CONCURRENT: usize = 32;
      struct ActiveGuard(Arc<LocalGatewayRuntime>);
      impl Drop for ActiveGuard {
        fn drop(&mut self) {
          self.0.active_requests.fetch_sub(1, Ordering::SeqCst);
        }
      }
      if runtime.active_requests.fetch_add(1, Ordering::SeqCst) >= MAX_CONCURRENT {
        runtime.active_requests.fetch_sub(1, Ordering::SeqCst);
        let _ = write_http_json(
          &mut stream,
          429,
          &json!({ "error": { "message": "too many concurrent requests", "type": "rate_limit_error" } }),
        )
        .await;
        return;
      }
      let _active_guard = ActiveGuard(Arc::clone(&runtime));
      runtime.total_requests.fetch_add(1, Ordering::SeqCst);
      let mut payload: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(err) => {
          let _ = write_http_json(
            &mut stream,
            400,
            &json!({ "error": { "message": format!("请求 JSON 无效: {err}"), "type": "invalid_request_error" } }),
          )
          .await;
          return;
        }
      };
      let model = payload
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
      if model.is_empty() {
        let _ = write_http_json(
          &mut stream,
          400,
          &json!({ "error": { "message": "缺少 model", "type": "invalid_request_error" } }),
        )
        .await;
        return;
      }
      let (upstream, upstream_model) =
        match resolve_gateway_route(&runtime, &config, &upstreams, &model) {
          Ok(route) => route,
          Err((status, message)) => {
            let _ = write_http_json(
              &mut stream,
              status,
              &json!({ "error": { "message": message, "type": "gateway_error" } }),
            )
            .await;
            return;
          }
        };
      if let Some(obj) = payload.as_object_mut() {
        obj.insert("model".to_string(), json!(upstream_model));
        // Streaming is not implemented; always ask upstream for one JSON body.
        obj.insert("stream".to_string(), json!(false));
      }
      match forward_chat_completion(upstream, payload).await {
        Ok((status, text)) => {
          let _ = write_http_raw(&mut stream, status, &text).await;
        }
        Err(err) => {
          let _ = write_http_json(
            &mut stream,
            502,
            &json!({ "error": { "message": err, "type": "gateway_error" } }),
          )
          .await;
        }
      }
    }
    _ => {
      let _ = write_http_json(
        &mut stream,
        404,
        &json!({ "error": { "message": "not found（支持 GET /v1/models、POST /v1/chat/completions）", "type": "invalid_request_error" } }),
      )
      .await;
    }
  }
}

fn status_text(status: u16) -> String {
  let reason = match status {
    200 => "OK",
    400 => "Bad Request",
    401 => "Unauthorized",
    403 => "Forbidden",
    404 => "Not Found",
    429 => "Too Many Requests",
    500 => "Internal Server Error",
    502 => "Bad Gateway",
    503 => "Service Unavailable",
    _ => "Status",
  };
  format!("{status} {reason}")
}

async fn write_http_raw(stream: &mut TcpStream, status: u16, body: &str) -> Result<(), std::io::Error> {
  let header = format!(
    "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
    status_text(status),
    body.len()
  );
  stream.write_all(header.as_bytes()).await?;
  stream.write_all(body.as_bytes()).await?;
  stream.flush().await
}

async fn write_http_json(
  stream: &mut TcpStream,
  status: u16,
  value: &Value,
) -> Result<(), std::io::Error> {
  write_http_raw(stream, status, &value.to_string()).await
}

/// Minimal HTTP/1.1 request reader (content-length + chunked), modeled on
/// mcp_bridge::read_http_request.
async fn read_http_request(
  stream: &mut TcpStream,
) -> Result<(String, HashMap<String, String>, Vec<u8>), String> {
  let mut buf = Vec::with_capacity(4096);
  let mut tmp = [0u8; 2048];
  let header_end = loop {
    if buf.len() > 262_144 {
      return Err("HTTP 请求头过大".to_string());
    }
    let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
      .await
      .map_err(|_| "读取 HTTP 请求超时".to_string())?
      .map_err(|e| e.to_string())?;
    if n == 0 {
      return Err("连接已关闭".to_string());
    }
    buf.extend_from_slice(&tmp[..n]);
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
      break pos;
    }
  };
  let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
  let mut lines = head_str.lines();
  let req_line = lines.next().unwrap_or("").to_string();
  let mut headers = HashMap::new();
  for line in lines {
    if let Some((k, v)) = line.split_once(':') {
      headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
    }
  }
  let is_chunked = headers
    .get("transfer-encoding")
    .map(|v| {
      v.split(',')
        .any(|part| part.trim().eq_ignore_ascii_case("chunked"))
    })
    .unwrap_or(false);
  if is_chunked {
    let mut raw = buf[header_end + 4..].to_vec();
    let mut decoded = Vec::new();
    let mut pos = 0usize;
    loop {
      while raw[pos..].windows(2).position(|w| w == b"\r\n").is_none() {
        if raw.len() > 4 * 1024 * 1024 + 65_536 {
          return Err("请求体过大".to_string());
        }
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
          .await
          .map_err(|_| "读取 HTTP 请求体超时".to_string())?
          .map_err(|e| e.to_string())?;
        if n == 0 {
          return Err("分块请求体未完整结束".to_string());
        }
        raw.extend_from_slice(&tmp[..n]);
      }
      let line_rel = raw[pos..].windows(2).position(|w| w == b"\r\n").unwrap();
      let size_line = String::from_utf8_lossy(&raw[pos..pos + line_rel]);
      let size_hex = size_line.split(';').next().unwrap_or("").trim();
      let chunk_len =
        usize::from_str_radix(size_hex, 16).map_err(|_| "无效的 chunked 长度".to_string())?;
      pos += line_rel + 2;
      if chunk_len == 0 {
        break;
      }
      if decoded.len().saturating_add(chunk_len) > 4 * 1024 * 1024 {
        return Err("请求体过大".to_string());
      }
      while raw.len() < pos + chunk_len + 2 {
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
          .await
          .map_err(|_| "读取 HTTP 请求体超时".to_string())?
          .map_err(|e| e.to_string())?;
        if n == 0 {
          return Err("分块请求体被提前关闭".to_string());
        }
        raw.extend_from_slice(&tmp[..n]);
      }
      decoded.extend_from_slice(&raw[pos..pos + chunk_len]);
      pos += chunk_len + 2;
    }
    return Ok((req_line, headers, decoded));
  }
  let content_len: usize = headers
    .get("content-length")
    .and_then(|v| v.parse().ok())
    .unwrap_or(0);
  if content_len > 4 * 1024 * 1024 {
    return Err("请求体过大".to_string());
  }
  let mut body = buf[header_end + 4..].to_vec();
  while body.len() < content_len {
    let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
      .await
      .map_err(|_| "读取 HTTP 请求体超时".to_string())?
      .map_err(|e| e.to_string())?;
    if n == 0 {
      break;
    }
    body.extend_from_slice(&tmp[..n]);
  }
  body.truncate(content_len);
  Ok((req_line, headers, body))
}
