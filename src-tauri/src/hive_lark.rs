// H41e 蜂巢实验室→真实飞书隔离存储桥（审计①）。
// 白名单化:仅record-upsert/record-list两操作,参数数组spawn不经shell——
// 不存在shell注入面。base/table/字段全部由前端传入但仅作数据,
// 操作面不可越出两操作。默认指向隔离测试base,生产base理论上也可传——
// 但蜂巢实验室默认关闭且面板默认内存适配器,三重默认保护。
use std::process::{Command, Stdio};

fn lark_cli_path() -> String {
  if let Ok(home) = std::env::var("HOME") {
    format!("{home}/Library/Application Support/PRISM-Feishu-42/lark-cli")
  } else {
    "lark-cli".to_string()
  }
}

// 参数合法性:base_token/table_id仅允许字母数字下划线——飞书token字符集事实约束,兼作注入纵深
fn token_ok(s: &str) -> bool {
  !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[tauri::command]
pub async fn hive_lark_write(
  base_token: String,
  table_id: String,
  fields_json: String,
  record_id: Option<String>,
) -> Result<String, String> {
  if !token_ok(&base_token) || !token_ok(&table_id) {
    return Err("base_token/table_id字符集不合法".into());
  }
  // fields_json须为合法JSON对象——解析校验,防拼接注入
  let v: serde_json::Value = serde_json::from_str(&fields_json).map_err(|e| format!("fields非JSON: {e}"))?;
  if !v.is_object() {
    return Err("fields须为JSON对象".into());
  }
  if fields_json.len() > 16 * 1024 {
    return Err("fields过大".into());
  }
  // record_id合法集同token约束(飞书rec开头字母数字)——有值才附加,upsert幂等更新
  if let Some(rid) = &record_id {
    if !token_ok(rid) {
      return Err("record_id字符集不合法".into());
    }
  }
  let out = tokio::task::spawn_blocking(move || {
    let mut args: Vec<String> = vec![
      "--profile".into(), "cli_aa69fa3d8eb85cf6".into(),
      "base".into(), "+record-upsert".into(),
      "--base-token".into(), base_token.clone(),
      "--table-id".into(), table_id.clone(),
      "--json".into(), fields_json.clone(),
    ];
    if let Some(rid) = &record_id {
      args.push("--record-id".into());
      args.push(rid.clone());
    }
    for a in ["--as", "user", "--format", "json"] { args.push(a.into()); }
    Command::new(lark_cli_path())
      .args(&args)
      .stdin(Stdio::null())
      .output()
  })
  .await
  .map_err(|e| format!("spawn_blocking失败: {e}"))?
  .map_err(|e| format!("lark-cli spawn失败: {e}"))?;
  if !out.status.success() {
    return Err(format!("lark-cli退出{}: {}", out.status, String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()));
  }
  String::from_utf8(out.stdout).map_err(|e| format!("stdout非UTF8: {e}"))
}

// ndjson行重塑:平铺行+json模式契约(fields二维对齐)——front零改动
// 返回(fields顺序, 行二维数组, record_id数组, 跳过的不可解析行数)
// H51Z2:字段取全部行键的并集(按首次出现序)——lark 省略空值键时首行缺列不再丢列;
// 不可解析/非对象行计数上报 skipped_lines,核验读口据此判读回不完整(不再静默吞行)。
fn reshape_ndjson(text: &str) -> (Vec<String>, Vec<Vec<serde_json::Value>>, Vec<String>, usize) {
  let mut objs: Vec<serde_json::Map<String, serde_json::Value>> = vec![];
  let mut skipped = 0usize;
  for line in text.lines() {
    let line = line.trim();
    if line.is_empty() { continue; }
    match serde_json::from_str::<serde_json::Value>(line) {
      Ok(serde_json::Value::Object(obj)) => objs.push(obj),
      _ => skipped += 1,
    }
  }
  let mut fields: Vec<String> = vec![];
  for obj in &objs {
    for k in obj.keys() {
      if k != "record_id" && !fields.iter().any(|f| f == k) { fields.push(k.clone()); }
    }
  }
  let mut rows: Vec<Vec<serde_json::Value>> = vec![];
  let mut ids: Vec<String> = vec![];
  for obj in &objs {
    ids.push(obj.get("record_id").and_then(|x| x.as_str()).unwrap_or("").to_string());
    rows.push(fields.iter().map(|f| obj.get(f).cloned().unwrap_or(serde_json::Value::Null)).collect());
  }
  (fields, rows, ids, skipped)
}

#[tauri::command]
pub async fn hive_lark_list(
  base_token: String,
  table_id: String,
  filter_json: Option<String>,
) -> Result<String, String> {
  if !token_ok(&base_token) || !token_ok(&table_id) {
    return Err("base_token/table_id字符集不合法".into());
  }
  if let Some(f) = &filter_json {
    let v: serde_json::Value = serde_json::from_str(f).map_err(|e| format!("filter非JSON: {e}"))?;
    if !v.is_object() {
      return Err("filter须为JSON对象".into());
    }
  }
  let out = tokio::task::spawn_blocking(move || {
    // 真机实证契约:json模式record-list仅首页100条且无翻页参数——必须--output ndjson(lark-cli内部自动翻页)
    // 输出安全校验仅允许cwd//tmp/~/files——用~/files跨平台确定可用
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).map_err(|_| "HOME/USERPROFILE均未设".to_string())?;
    let dir = format!("{home}/files");
    let _ = std::fs::create_dir_all(&dir);
    let fname = format!("{dir}/hivelark-list-{}-{}.ndjson", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let mut args: Vec<String> = vec![
      "--profile".into(), "cli_aa69fa3d8eb85cf6".into(),
      "base".into(), "+record-list".into(),
      "--base-token".into(), base_token.clone(),
      "--table-id".into(), table_id.clone(),
      "--output".into(), fname.clone(),
      "--format".into(), "ndjson".into(),
    ];
    if let Some(f) = &filter_json {
      args.push("--filter-json".into());
      args.push(f.clone());
    }
    for a in ["--as", "user"] { args.push(a.into()); }
    let out = Command::new(lark_cli_path())
      .args(&args)
      .stdin(Stdio::null())
      .output()
      .map_err(|e| format!("lark-cli spawn失败: {e}"))?;
    if !out.status.success() {
      let _ = std::fs::remove_file(&fname);
      return Err(format!("lark-cli退出{}: {}", out.status, String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()));
    }
    // H51Z2:读回文件失败不得伪装成空表 ok:true(会把读失败误报为缺行)。
    let text = std::fs::read_to_string(&fname);
    let _ = std::fs::remove_file(&fname);
    let _ = std::fs::remove_file(fname.replace(".ndjson", ".manifest.json"));
    let text = text.map_err(|e| format!("读回文件失败(lark-cli 已成功但输出不可读): {e}"))?;
    let (fields, rows, ids, skipped) = reshape_ndjson(&text);
    // 重塑为json模式原生契约——前端parseRows零改动
    let shaped = serde_json::json!({
      "ok": true,
      "data": {
        "fields": fields,
        "data": rows,
        "record_id_list": ids,
        "skipped_lines": skipped,
      }
    });
    Ok(shaped.to_string())
  })
  .await
  .map_err(|e| format!("spawn_blocking失败: {e}"))??;
  Ok(out)
}

#[cfg(test)]
mod tests {
  use super::{token_ok, reshape_ndjson};
  #[test]
  fn token_charset() {
    assert!(token_ok("ZTJobBRt5aT7uMsjYUucQwCBnbc"));
    assert!(token_ok("tblo9YA2MNwyqBLj"));
    assert!(!token_ok(""));
    assert!(!token_ok("abc;rm -rf"));
    assert!(!token_ok("abc def"));
    assert!(!token_ok(&"x".repeat(200)));
  }

  #[test]
  fn reshape_ndjson_rows_align_fields() {
    // 真机契约形态:平铺行,键并集定列,缺字段补null,坏行跳过但计数上报
    let text = concat!(
      "{\"record_id\":\"rec1\",\"话题编号\":\"k1\",\"内容JSON\":\"{\\\"a\\\":1}\",\"创建时间\":\"1\"}\n",
      "{\"record_id\":\"rec2\",\"话题编号\":\"k2\",\"内容JSON\":null,\"创建时间\":\"2\"}\n",
      "坏行不是json\n",
      "{\"record_id\":\"rec3\",\"话题编号\":\"k3\"}\n",
    );
    let (fields, rows, ids, skipped) = reshape_ndjson(text);
    // serde_json map不保插入序——本质性质是fields/rows/ids三者对齐+indexOf可定位,而非特定顺序
    assert_eq!(fields.len(), 3);
    assert_eq!(skipped, 1, "坏行须计数上报,不得静默吞掉");
    assert!(fields.contains(&"话题编号".to_string())&&fields.contains(&"内容JSON".to_string())&&fields.contains(&"创建时间".to_string()));
    assert_eq!(rows.len(), 3, "坏行须跳过");
    assert_eq!(ids, vec!["rec1", "rec2", "rec3"]);
    let ci = fields.iter().position(|f| f == "内容JSON").unwrap();
    assert!(rows[0][ci].as_str().unwrap().contains("\"a\":1"));
    assert!(rows[1][ci].is_null(), "null字段保持null不错位");
    assert!(rows[2][ci].is_null(), "缺字段补null保持对齐");
    assert_eq!(rows[2][fields.iter().position(|f| f=="话题编号").unwrap()].as_str().unwrap(), "k3");
  }

  #[test]
  fn reshape_ndjson_union_keys_when_first_row_omits_empty() {
    // H51Z2:lark 对空值省略键——首行缺「新增评价」时后续行该列不得丢失
    let text = concat!(
      "{\"record_id\":\"rec1\",\"门店\":\"a\",\"曝光人数\":1}\n",
      "{\"record_id\":\"rec2\",\"门店\":\"b\",\"曝光人数\":2,\"新增评价\":0}\n",
    );
    let (fields, rows, ids, skipped) = reshape_ndjson(text);
    assert_eq!(skipped, 0);
    assert_eq!(ids, vec!["rec1", "rec2"]);
    let ci = fields.iter().position(|f| f == "新增评价").expect("并集须含新增评价列");
    assert!(rows[0][ci].is_null(), "首行缺键补null");
    assert_eq!(rows[1][ci].as_i64(), Some(0), "零值保留");
  }

  #[tokio::test]
  async fn integration_real_lark_roundtrip() {
    // 真实集成:会向真实蜂巢话题表写测试行——H51Z2 起默认不跑,
    // 仅显式 PRISM_LARK_IT=1 且 lark-cli 存在时执行(基线测试不得产生真实写入)。
    if std::env::var("PRISM_LARK_IT").ok().as_deref() != Some("1") {
      eprintln!("未设 PRISM_LARK_IT=1——跳过真实写入集成测试");
      return;
    }
    if !std::path::Path::new(&super::lark_cli_path()).exists() {
      eprintln!("lark-cli不存在——跳过真实集成(开发环境依赖)");
      return;
    }
    let base = "ZTJobBRt5aT7uMsjYUucQwCBnbc".to_string();
    let table = "tblo9YA2MNwyqBLj".to_string();
    let out = super::hive_lark_list(base.clone(), table.clone(), None).await.expect("list须成功——真实lark-cli真实base");
    let v: serde_json::Value = serde_json::from_str(&out).unwrap();
    let rows = v["data"]["data"].as_array().expect("须含data.data数组").clone();
    let fields = v["data"]["fields"].as_array().expect("须含fields").clone();
    assert!(rows.len() >= 60, "hive话题表应不少于60行(实测{}行)——超100分页修复须能全拉", rows.len());
    assert!(fields.iter().any(|f| f.as_str() == Some("话题编号")), "fields须含话题编号");
    assert_eq!(v["data"]["record_id_list"].as_array().unwrap().len(), rows.len(), "record_id_list与行数对齐");
    // 写读回环
    let key = format!("rust-it-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() % 100000);
    let fj = serde_json::json!({"话题编号": key, "类型": "后台-decision", "内容JSON": "{\"revision\":1}"}).to_string();
    let w1 = super::hive_lark_write(base.clone(), table.clone(), fj.clone(), None).await.expect("write须成功");
    let wv: serde_json::Value = serde_json::from_str(&w1).unwrap();
    assert!(wv["ok"].as_bool().unwrap_or(false) || wv["data"].is_object(), "write须返回成功");
    let mut found = false;
    for _ in 0..3 {
      let filter = serde_json::json!({"conjunction":"and","conditions":[{"field_name":"话题编号","operator":"is","value":key}]}).to_string();
      let lo = super::hive_lark_list(base.clone(), table.clone(), Some(filter)).await.unwrap();
      let lv: serde_json::Value = serde_json::from_str(&lo).unwrap();
      if lv["data"]["data"].as_array().map(|a| !a.is_empty()).unwrap_or(false) { found = true; break; }
      tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
    assert!(found, "写入键须能list回读(filter路径)");
  }
}
