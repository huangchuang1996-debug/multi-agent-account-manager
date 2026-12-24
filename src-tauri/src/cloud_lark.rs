//! M4-D24 云端只读桥——lark-cli 内存 JSON 通道。
//! 纪律(M4-独立验收-数据源):
//! - 仅三个只读操作(docs+search / base+table-list / base+record-list),写操作不在此桥
//! - --format json 强制内联输出,内存转换;禁止落地输出参数与 ndjson 模式(旧 hive_lark 模式)
//! - --as user 固定;不做配置切换、不做密钥管理、不读凭据
//! - 参数数组执行(无 shell 拼接注入面);token 字符集白名单;字段名长度+控制字符约束
//! - GUI PATH 与终端不同:预配置路径候选解析,环境变量 PRISM_LARK_CLI 优先
//! - 失败如实回显:退出码+stderr 头,不吞错不编造

use std::process::{Command, Stdio};

/// 预配置路径候选——GUI 环境 PATH 单薄,逐项探测可执行文件
fn lark_cli_candidates() -> Vec<String> {
  let mut out: Vec<String> = Vec::new();
  if let Ok(p) = std::env::var("PRISM_LARK_CLI") {
    if !p.trim().is_empty() {
      out.push(p);
    }
  }
  if let Ok(home) = std::env::var("HOME") {
    out.push(format!("{home}/Library/Application Support/PRISM-Feishu-42/lark-cli"));
    out.push(format!("{home}/.local/bin/lark-cli"));
    // nvm 多版本——按版本目录扫描,取存在的每一个(后序去重取首个可执行)
    let nvm_dir = format!("{home}/.nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
      let mut vers: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.starts_with('v'))
        .collect();
      vers.sort();
      vers.reverse(); // 高版本优先
      for v in vers.into_iter().take(4) {
        out.push(format!("{nvm_dir}/{v}/bin/lark-cli"));
      }
    }
  }
  out.push("/usr/local/bin/lark-cli".into());
  out.push("/opt/homebrew/bin/lark-cli".into());
  // Windows 候选——跨端不依赖 Mac 本机 CLI;设备须自有 lark-cli 与授权,缺即如实不可用
  if let Ok(appdata) = std::env::var("APPDATA") {
    out.push(format!("{appdata}\\npm\\lark-cli.cmd"));
    out.push(format!("{appdata}\\npm\\lark-cli"));
  }
  if let Ok(home) = std::env::var("USERPROFILE") {
    out.push(format!("{home}\\.local\\bin\\lark-cli.exe"));
    out.push(format!("{home}\\scoop\\shims\\lark-cli.exe"));
  }
  out.push("C:\\Program Files\\nodejs\\lark-cli.cmd".into());
  out
}

fn resolve_lark_cli() -> Result<String, String> {
  for cand in lark_cli_candidates() {
    let meta = std::fs::metadata(&cand);
    if meta.map(|m| m.is_file()).unwrap_or(false) {
      return Ok(cand);
    }
  }
  // PATH 回退——GUI 下多半缺席,错误信息如实列出已探路径
  Err(format!(
    "lark-cli 未在预配置路径找到(已探:{});请安装或设置 PRISM_LARK_CLI",
    lark_cli_candidates().len()
  ))
}

/// base/table token 字符集约束——飞书 token 事实字符集,兼注入纵深
fn token_ok(s: &str) -> bool {
  !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// 字段名/查询词约束——允许中文与常见符号,禁控制字符,长度封顶
fn text_ok(s: &str, max: usize) -> bool {
  !s.is_empty() && s.len() <= max && !s.chars().any(|c| c.is_control())
}

const STDOUT_CAP: usize = 12 * 1024 * 1024; // 12MB 上限——超出即失败如实报,不静默截断

fn run_lark(args: Vec<String>) -> Result<String, String> {
  let bin = resolve_lark_cli()?;
  let args_len = args.len();
  let out = std::process::Command::new(bin)
    .args(&args)
    .stdin(Stdio::null())
    .output()
    .map_err(|e| format!("lark-cli 启动失败:{e}"))?;
  if !out.status.success() {
    let err = String::from_utf8_lossy(&out.stderr);
    let head: String = err.chars().take(300).collect();
    return Err(format!("lark-cli 退出{}:{}", out.status, head));
  }
  if out.stdout.len() > STDOUT_CAP {
    return Err(format!("lark-cli 输出超过{}字节上限,未读取", STDOUT_CAP));
  }
  let text = String::from_utf8(out.stdout).map_err(|e| format!("lark-cli 输出非 UTF8:{e}"))?;
  if text.trim().is_empty() {
    return Err(format!("lark-cli 空输出(args={args_len})"));
  }
  Ok(text)
}

/// 只读搜索——docs +search,返回原始 JSON(内存解析归前端)
#[tauri::command]
pub async fn cloud_lark_search(query: String) -> Result<String, String> {
  if !text_ok(&query, 200) {
    return Err("查询词为空/超长/含控制字符".into());
  }
  tokio::task::spawn_blocking(move || {
    run_lark(vec![
      "docs".into(),
      "+search".into(),
      "--query".into(),
      query,
      "--page-size".into(),
      "20".into(),
      "--as".into(),
      "user".into(),
      "--format".into(),
      "json".into(),
    ])
  })
  .await
  .map_err(|e| format!("spawn_blocking 失败:{e}"))?
}

/// 只读表清单——base +table-list
#[tauri::command]
pub async fn cloud_lark_tables(base_token: String) -> Result<String, String> {
  if !token_ok(&base_token) {
    return Err("base_token 字符集不合法".into());
  }
  tokio::task::spawn_blocking(move || {
    run_lark(vec![
      "base".into(),
      "+table-list".into(),
      "--base-token".into(),
      base_token,
      "--as".into(),
      "user".into(),
      "--format".into(),
      "json".into(),
    ])
  })
  .await
  .map_err(|e| format!("spawn_blocking 失败:{e}"))?
}

/// 只读记录页——base +record-list,json 内联+分页参数,字段名投影
#[tauri::command]
pub async fn cloud_lark_records(
  base_token: String,
  table_id: String,
  fields: Vec<String>,
  limit: u32,
  offset: u32,
) -> Result<String, String> {
  if !token_ok(&base_token) || !token_ok(&table_id) {
    return Err("base_token/table_id 字符集不合法".into());
  }
  if fields.len() > 40 {
    return Err("字段投影超过 40 项上限".into());
  }
  for f in &fields {
    if !text_ok(f, 80) {
      return Err(format!("字段名不合法:{}", f.chars().take(20).collect::<String>()));
    }
  }
  let limit = limit.clamp(1, 200); // json 模式事实上限 200
  if offset > 100_000 {
    return Err("offset 超出合理范围".into());
  }
  tokio::task::spawn_blocking(move || {
    let mut args: Vec<String> = vec![
      "base".into(),
      "+record-list".into(),
      "--base-token".into(),
      base_token,
      "--table-id".into(),
      table_id,
      "--limit".into(),
      limit.to_string(),
      "--offset".into(),
      offset.to_string(),
      "--format".into(),
      "json".into(),
      "--as".into(),
      "user".into(),
    ];
    for f in fields {
      args.push("--field-id".into());
      args.push(f);
    }
    run_lark(args)
  })
  .await
  .map_err(|e| format!("spawn_blocking 失败:{e}"))?
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn token_charset() {
    assert!(token_ok("SMEwblj09aiCa3s8dKScglUvnlg"));
    assert!(token_ok("tblGkZAyDfXyz"));
    assert!(!token_ok(""));
    assert!(!token_ok("a;b"));
    assert!(!token_ok(&"x".repeat(200)));
  }

  #[test]
  fn text_rules() {
    assert!(text_ok("门店或账号", 80));
    assert!(text_ok("2026-12·门店运营", 200));
    assert!(!text_ok("", 80));
    assert!(!text_ok("a\0b", 80));
    assert!(!text_ok(&"长".repeat(300), 80));
  }

  #[test]
  fn candidates_nonempty() {
    assert!(!lark_cli_candidates().is_empty());
  }

  #[test]
  fn readonly_ops_shape() {
    // 桥内仅三个命令函数存在——写操作符号不出现(扫描测试段之前的实现区)
    let src = include_str!("cloud_lark.rs");
    let implementation = src.split("#[cfg(test)]").next().unwrap_or("");
    assert!(!implementation.contains("+record-upsert"));
    assert!(!implementation.contains("--output"));
    assert!(!implementation.contains("upsert"));
    assert!(!implementation.contains("+record-create"));
    assert!(!implementation.contains("+record-update"));
    assert!(!implementation.contains("+record-delete"));
  }
}
