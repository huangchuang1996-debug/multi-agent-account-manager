// H41e 蜂巢实验室→真实飞书隔离存储桥（审计①）。
// 白名单化:仅record-upsert/record-list两操作,参数数组spawn不经shell——
// 不存在shell注入面。base/table/字段全部由前端传入但仅作数据,
// 操作面不可越出两操作。默认指向隔离测试base,生产base理论上也可传——
// 但蜂巢实验室默认关闭且面板默认内存适配器,三重默认保护。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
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

const MOBILE_TASK_COMMAND_TYPE: &str = "实验室-移动任务指令";
const MOBILE_TASK_ACK_TYPE: &str = "实验室-移动任务回执";
const MOBILE_TASK_COMMAND_SCHEMA: &str = "prism-mobile-task-command-v1";
const MOBILE_TASK_ACK_SCHEMA: &str = "prism-mobile-task-ack-v1";
const MOBILE_TASK_COMMAND_ROW_PREFIX: &str = "mtc1_";
const MOBILE_TASK_ACK_ROW_PREFIX: &str = "mta1_";

fn canonical_json_string(value: &serde_json::Value) -> String {
  match value {
    serde_json::Value::Object(map) => {
      let mut keys: Vec<&String> = map.keys().collect();
      keys.sort();
      let inner = keys
        .into_iter()
        .map(|key| format!("{}:{}", serde_json::to_string(key).unwrap_or_else(|_| "\"\"".to_string()), canonical_json_string(map.get(key).unwrap_or(&serde_json::Value::Null))))
        .collect::<Vec<String>>()
        .join(",");
      format!("{{{inner}}}")
    }
    serde_json::Value::Array(items) => {
      format!("[{}]", items.iter().map(canonical_json_string).collect::<Vec<String>>().join(","))
    }
    _ => serde_json::to_string(value).unwrap_or_else(|_| "null".into()),
  }
}

fn json_has_null(value: &serde_json::Value) -> bool {
  match value {
    serde_json::Value::Null => true,
    serde_json::Value::Array(items) => items.iter().any(json_has_null),
    serde_json::Value::Object(map) => map.values().any(json_has_null),
    _ => false,
  }
}

fn json_object_keys_ok(map: &serde_json::Map<String, serde_json::Value>, allowed: &[&str]) -> bool {
  map.keys().all(|key| allowed.iter().any(|item| *item == key.as_str()))
}

fn json_id_field(map: &serde_json::Map<String, serde_json::Value>, key: &str) -> Result<String, String> {
  let value = map.get(key).and_then(|x| x.as_str()).ok_or_else(|| format!("{key}缺字符串"))?;
  if !id_token_ok(value) {
    return Err(format!("{key}字符集不合法"));
  }
  Ok(value.to_string())
}

fn json_optional_id_field(map: &serde_json::Map<String, serde_json::Value>, key: &str) -> Result<Option<String>, String> {
  let Some(raw) = map.get(key) else { return Ok(None) };
  let Some(value) = raw.as_str() else { return Err(format!("{key}须为字符串")) };
  if !id_token_ok(value) {
    return Err(format!("{key}字符集不合法"));
  }
  Ok(Some(value.to_string()))
}

fn json_u64_field(map: &serde_json::Map<String, serde_json::Value>, key: &str) -> Result<u64, String> {
  let value = map.get(key).and_then(|x| x.as_u64()).ok_or_else(|| format!("{key}须为正整数毫秒"))?;
  if value == 0 || value > 9_007_199_254_740_991 {
    return Err(format!("{key}超出跨端JSON安全整数范围"));
  }
  Ok(value)
}

fn validate_mobile_task_route(route: &serde_json::Value) -> Result<(), String> {
  let map = route.as_object().ok_or_else(|| "审批路由须为对象".to_string())?;
  if map.contains_key("inputText") || map.contains_key("password") || map.contains_key("secret") {
    return Err("审批路由不得携带口令输入或秘密".into());
  }
  let kind = map.get("kind").and_then(|x| x.as_str()).ok_or_else(|| "审批路由缺kind".to_string())?;
  match kind {
    "direct" => {
      if !json_object_keys_ok(map, &["kind", "providerId", "uuid", "msgId"]) {
        return Err("direct审批路由含未允许字段".into());
      }
      json_id_field(map, "providerId")?;
      json_id_field(map, "uuid")?;
      json_id_field(map, "msgId")?;
    }
    "group" => {
      if !json_object_keys_ok(map, &["kind", "groupId", "msgId"]) {
        return Err("group审批路由含未允许字段".into());
      }
      json_id_field(map, "groupId")?;
      json_id_field(map, "msgId")?;
    }
    "desktop" => {
      if !json_object_keys_ok(map, &["kind", "approvalId"]) {
        return Err("desktop审批路由含未允许字段".into());
      }
      if map.contains_key("approvalId") {
        json_optional_id_field(map, "approvalId")?;
      }
    }
    _ => return Err("审批路由kind不合法".into()),
  }
  Ok(())
}

fn validate_mobile_task_command_value(command: &serde_json::Value) -> Result<(), String> {
  if json_has_null(command) {
    return Err("移动任务指令不得携带null字段".into());
  }
  let map = command.as_object().ok_or_else(|| "移动任务指令须为对象".to_string())?;
  if !json_object_keys_ok(map, &[
    "schema", "commandId", "taskId", "action", "source", "ownerKey", "actorDeviceId", "targetDeviceId",
    "issuedAtMs", "expiresAtMs", "approvalId", "actionKey", "grantId", "decision", "route", "note",
  ]) {
    return Err("移动任务指令含未允许字段".into());
  }
  if map.get("schema").and_then(|x| x.as_str()) != Some(MOBILE_TASK_COMMAND_SCHEMA) {
    return Err("移动任务指令schema不符".into());
  }
  json_id_field(map, "commandId")?;
  json_id_field(map, "taskId")?;
  json_id_field(map, "actorDeviceId")?;
  json_id_field(map, "targetDeviceId")?;
  let action = map.get("action").and_then(|x| x.as_str()).ok_or_else(|| "移动任务指令缺action".to_string())?;
  if !matches!(action, "pause" | "resume" | "revoke" | "approve" | "reject") {
    return Err("移动任务指令action不合法".into());
  }
  let source = map.get("source").and_then(|x| x.as_str()).ok_or_else(|| "移动任务指令缺source".to_string())?;
  if !matches!(source, "mobile_native" | "feishu_mobile") {
    return Err("移动任务指令source不合法".into());
  }
  let issued = json_u64_field(map, "issuedAtMs")?;
  let expires = json_u64_field(map, "expiresAtMs")?;
  if expires <= issued {
    return Err("移动任务指令expiresAtMs必须晚于issuedAtMs".into());
  }
  json_optional_id_field(map, "ownerKey")?;
  json_optional_id_field(map, "approvalId")?;
  json_optional_id_field(map, "actionKey")?;
  json_optional_id_field(map, "grantId")?;
  if source == "feishu_mobile" && !map.contains_key("ownerKey") {
    return Err("飞书移动指令缺稳定owner归属，禁止自动执行".into());
  }
  if let Some(decision) = map.get("decision") {
    let decision = decision.as_str().ok_or_else(|| "decision须为字符串".to_string())?;
    if !bounded_text_ok(decision, 256) {
      return Err("decision为空、超长或含控制字符".into());
    }
  }
  if let Some(note) = map.get("note") {
    let note = note.as_str().ok_or_else(|| "note须为字符串".to_string())?;
    if !bounded_text_ok(note, 240) {
      return Err("note为空、超长或含控制字符".into());
    }
  }
  if let Some(route) = map.get("route") {
    validate_mobile_task_route(route)?;
  }
  match action {
    "approve" | "reject" => {
      if !map.contains_key("approvalId") || !map.contains_key("decision") || !map.contains_key("route") {
        return Err("审批指令缺approvalId、decision或安全路由".into());
      }
      let decision = map.get("decision").and_then(|x| x.as_str()).unwrap_or("");
      if source == "feishu_mobile" && decision.trim().eq_ignore_ascii_case("submit") {
        return Err("飞书不能替代iOS/Android原生交互式口令输入，submit审批必须在原生端完成".into());
      }
    }
    "revoke" => {
      if !map.contains_key("grantId") {
        return Err("撤销指令必须绑定显式授权号，不得按工单猜测最新授权".into());
      }
      if map.contains_key("approvalId") || map.contains_key("decision") || map.contains_key("route") {
        return Err("撤销指令不得携带审批决策路由".into());
      }
    }
    _ => {
      if map.contains_key("approvalId") || map.contains_key("decision") || map.contains_key("route") {
        return Err("暂停/恢复指令不得携带审批决策路由".into());
      }
    }
  }
  Ok(())
}

fn validate_mobile_task_ack_value(ack: &serde_json::Value) -> Result<(), String> {
  if json_has_null(ack) {
    return Err("移动任务回执不得携带null字段".into());
  }
  let map = ack.as_object().ok_or_else(|| "移动任务回执须为对象".to_string())?;
  if !json_object_keys_ok(map, &[
    "schema", "commandId", "commandFingerprint", "taskId", "action", "targetDeviceId", "outcome", "reason", "atMs", "readbackHash",
  ]) {
    return Err("移动任务回执含未允许字段".into());
  }
  if map.get("schema").and_then(|x| x.as_str()) != Some(MOBILE_TASK_ACK_SCHEMA) {
    return Err("移动任务回执schema不符".into());
  }
  json_id_field(map, "commandId")?;
  json_id_field(map, "taskId")?;
  json_id_field(map, "targetDeviceId")?;
  let fingerprint = map.get("commandFingerprint").and_then(|x| x.as_str()).ok_or_else(|| "回执缺commandFingerprint".to_string())?;
  if !fingerprint_ok(fingerprint) {
    return Err("commandFingerprint须为小写sha256十六进制".into());
  }
  let action = map.get("action").and_then(|x| x.as_str()).ok_or_else(|| "回执缺action".to_string())?;
  if !matches!(action, "pause" | "resume" | "revoke" | "approve" | "reject") {
    return Err("回执action不合法".into());
  }
  let outcome = map.get("outcome").and_then(|x| x.as_str()).ok_or_else(|| "回执缺outcome".to_string())?;
  if !matches!(outcome, "applied" | "already_processed" | "rejected" | "expired" | "stale_holder" | "conflict") {
    return Err("回执outcome不合法".into());
  }
  let reason = map.get("reason").and_then(|x| x.as_str()).ok_or_else(|| "回执缺reason".to_string())?;
  if !bounded_text_ok(reason, 240) {
    return Err("回执reason为空、超长或含控制字符".into());
  }
  json_u64_field(map, "atMs")?;
  if let Some(readback_hash) = map.get("readbackHash") {
    let readback_hash = readback_hash.as_str().ok_or_else(|| "readbackHash须为字符串".to_string())?;
    if !fingerprint_ok(readback_hash) {
      return Err("readbackHash须为小写sha256十六进制".into());
    }
  }
  Ok(())
}

fn validate_mobile_task_write_fields(value: &serde_json::Value, row_type: &str) -> Result<(), String> {
  let content = value
    .get("内容JSON")
    .and_then(|x| x.as_str())
    .ok_or_else(|| "移动任务行缺内容JSON字符串".to_string())?;
  let payload: serde_json::Value = serde_json::from_str(content)
    .map_err(|e| format!("移动任务行内容JSON不合法: {e}"))?;
  if canonical_json_string(&payload) != content {
    return Err("移动任务行内容JSON未按规范键序序列化".into());
  }
  let (prefix, status, at_ms) = if row_type == MOBILE_TASK_COMMAND_TYPE {
    validate_mobile_task_command_value(&payload)?;
    let map = payload.as_object().ok_or_else(|| "移动任务指令须为对象".to_string())?;
    (
      MOBILE_TASK_COMMAND_ROW_PREFIX,
      map.get("action").and_then(|x| x.as_str()).unwrap_or(""),
      map.get("issuedAtMs").and_then(|x| x.as_u64()).unwrap_or(0),
    )
  } else if row_type == MOBILE_TASK_ACK_TYPE {
    validate_mobile_task_ack_value(&payload)?;
    let map = payload.as_object().ok_or_else(|| "移动任务回执须为对象".to_string())?;
    (
      MOBILE_TASK_ACK_ROW_PREFIX,
      map.get("outcome").and_then(|x| x.as_str()).unwrap_or(""),
      map.get("atMs").and_then(|x| x.as_u64()).unwrap_or(0),
    )
  } else {
    return Err("移动任务行类型不合法".into());
  };
  let actual_key = value
    .get("话题编号")
    .and_then(|x| x.as_str())
    .ok_or_else(|| "移动任务行缺话题编号字符串".to_string())?;
  let expected_key = format!("{}{}", prefix, &sha256_hex(content)[..32]);
  if actual_key != expected_key {
    return Err("移动任务行话题编号与内容哈希不符".into());
  }
  if value.get("状态").and_then(|x| x.as_str()) != Some(status) {
    return Err("移动任务行状态与内容不符".into());
  }
  if value.get("创建时间").and_then(|x| x.as_str()) != Some(at_ms.to_string().as_str()) {
    return Err("移动任务行创建时间与内容时间不符".into());
  }
  Ok(())
}

fn validate_task_event_write_fields(value: &serde_json::Value) -> Result<(), String> {
  let row_type = value.get("类型").and_then(|x| x.as_str()).unwrap_or("");
  if row_type == MOBILE_TASK_COMMAND_TYPE || row_type == MOBILE_TASK_ACK_TYPE {
    return validate_mobile_task_write_fields(value, row_type);
  }
  if row_type != HIVE_TASK_EVENT_TYPE {
    return Ok(());
  }
  let content = value
    .get("内容JSON")
    .and_then(|x| x.as_str())
    .ok_or_else(|| "任务事件行缺内容JSON字符串".to_string())?;
  let event: HiveTaskEvent = serde_json::from_str(content)
    .map_err(|e| format!("任务事件行内容JSON不合法: {e}"))?;
  validate_task_event(&event)?;
  let actual_key = value
    .get("话题编号")
    .and_then(|x| x.as_str())
    .ok_or_else(|| "任务事件行缺话题编号字符串".to_string())?;
  if actual_key != task_event_row_key(&event)? {
    return Err("任务事件行话题编号与事件内容不符".into());
  }
  if value.get("状态").and_then(|x| x.as_str()) != Some(kind_name(event.kind)) {
    return Err("任务事件行状态与事件类型不符".into());
  }
  let expected_at_ms = event.at_ms.to_string();
  if value.get("创建时间").and_then(|x| x.as_str()) != Some(expected_at_ms.as_str()) {
    return Err("任务事件行创建时间与事件atMs不符".into());
  }
  Ok(())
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
  if fields_json.len() > 16 * 1024 {
    return Err("fields过大".into());
  }
  // fields_json须为合法JSON对象——解析校验,防拼接注入
  let v: serde_json::Value = serde_json::from_str(&fields_json).map_err(|e| format!("fields非JSON: {e}"))?;
  if !v.is_object() {
    return Err("fields须为JSON对象".into());
  }
  validate_task_event_write_fields(&v)?;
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
  local_task_events_json: Option<String>,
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
  if local_task_events_json.as_deref().map(|x| x.len()).unwrap_or(0) > 1024 * 1024 {
    return Err("本地任务事件输入过大".into());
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
    let mut shaped = serde_json::json!({
      "ok": true,
      "data": {
        "fields": fields,
        "data": rows,
        "record_id_list": ids,
        "skipped_lines": skipped,
      }
    });
    if let Some(local_events) = local_task_events_json.as_deref() {
      let task_events = build_task_event_list_projection(&shaped, local_events)?;
      let Some(data) = shaped.get_mut("data").and_then(|x| x.as_object_mut()) else {
        return Err("list输出data对象不完整".into());
      };
      data.insert("taskEvents".into(), task_events);
    }
    Ok(shaped.to_string())
  })
  .await
  .map_err(|e| format!("spawn_blocking失败: {e}"))??;
  Ok(out)
}


const HIVE_TASK_EVENT_SCHEMA: &str = "hive-task-events-v1";
const HIVE_TASK_EVENT_TYPE: &str = "实验室-任务事件";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HiveTaskLane {
  Real,
  Simulated,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HiveTaskEventKind {
  Pause,
  Resume,
  Revoke,
  Receipt,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HiveTaskLifecycle {
  Active,
  Paused,
  Revoked,
  Conflict,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HiveTaskReceiptState {
  NoReceipt,
  Receipted,
  Conflict,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HiveTaskEvent {
  pub event_id: String,
  pub task_id: String,
  pub kind: HiveTaskEventKind,
  pub lane: HiveTaskLane,
  pub device_id: String,
  pub generation: u64,
  pub at_ms: u64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub receipt_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub outcome: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub evidence_ref: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HiveTaskEventConflict {
  pub lane: HiveTaskLane,
  pub event_id: String,
  pub fingerprints: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HiveTaskEventBoard {
  pub schema: String,
  #[serde(default)]
  pub events: Vec<HiveTaskEvent>,
  #[serde(default)]
  pub conflicts: Vec<HiveTaskEventConflict>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiveTaskEventApplyOutcome {
  pub duplicate: bool,
  pub conflicted: bool,
  pub canonical: bool,
  pub fingerprint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiveTaskProjection {
  pub task_id: String,
  pub lane: HiveTaskLane,
  pub generation: u64,
  pub lifecycle: HiveTaskLifecycle,
  pub receipt_state: HiveTaskReceiptState,
  pub applied_event_count: usize,
  pub stale_event_count: usize,
  pub pause_count: usize,
  pub resume_count: usize,
  pub revoke_count: usize,
  pub receipt_event_count: usize,
  pub receipt_count: usize,
  pub duplicate_receipt_count: usize,
  pub receipt_ids: Vec<String>,
  pub devices: Vec<String>,
  pub last_event_at_ms: u64,
  pub conflict_event_ids: Vec<String>,
  pub conflict_receipt_ids: Vec<String>,
  pub ledger_fingerprint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiveTaskEventRows {
  pub board: HiveTaskEventBoard,
  pub scanned_rows: usize,
  pub skipped_non_event_rows: usize,
  pub input_event_rows: usize,
  pub collapsed_rows: usize,
}

pub fn empty_task_event_board() -> HiveTaskEventBoard {
  HiveTaskEventBoard {
    schema: HIVE_TASK_EVENT_SCHEMA.to_string(),
    events: Vec::new(),
    conflicts: Vec::new(),
  }
}

fn lane_name(lane: HiveTaskLane) -> &'static str {
  match lane {
    HiveTaskLane::Real => "real",
    HiveTaskLane::Simulated => "simulated",
  }
}

fn lane_rank(lane: HiveTaskLane) -> u8 {
  match lane {
    HiveTaskLane::Real => 0,
    HiveTaskLane::Simulated => 1,
  }
}

fn kind_name(kind: HiveTaskEventKind) -> &'static str {
  match kind {
    HiveTaskEventKind::Pause => "pause",
    HiveTaskEventKind::Resume => "resume",
    HiveTaskEventKind::Revoke => "revoke",
    HiveTaskEventKind::Receipt => "receipt",
  }
}

fn id_token_ok(s: &str) -> bool {
  !s.is_empty()
    && s.len() <= 128
    && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
}

fn outcome_ok(s: &str) -> bool {
  !s.is_empty()
    && s.len() <= 64
    && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
}

fn bounded_text_ok(s: &str, max_chars: usize) -> bool {
  !s.is_empty() && s.chars().count() <= max_chars && !s.chars().any(|c| c.is_control())
}

fn fingerprint_ok(s: &str) -> bool {
  s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn validate_task_event(event: &HiveTaskEvent) -> Result<(), String> {
  if !id_token_ok(&event.event_id) {
    return Err("eventId字符集不合法".into());
  }
  if !id_token_ok(&event.task_id) {
    return Err("taskId字符集不合法".into());
  }
  if !id_token_ok(&event.device_id) {
    return Err("deviceId字符集不合法".into());
  }
  if event.generation > 9_007_199_254_740_991 {
    return Err("generation超出跨端JSON安全整数范围".into());
  }
  if event.at_ms == 0 || event.at_ms > 9_007_199_254_740_991 {
    return Err("atMs须为正毫秒时间且不超出跨端JSON安全整数范围".into());
  }
  match event.kind {
    HiveTaskEventKind::Receipt => {
      let Some(receipt_id) = &event.receipt_id else {
        return Err("receipt事件缺receiptId".into());
      };
      if !id_token_ok(receipt_id) {
        return Err("receiptId字符集不合法".into());
      }
    }
    _ => {
      if event.receipt_id.is_some() {
        return Err("非receipt事件不得携带receiptId".into());
      }
    }
  }
  if let Some(outcome) = &event.outcome {
    if !outcome_ok(outcome) {
      return Err("outcome字符集不合法".into());
    }
  }
  if let Some(evidence_ref) = &event.evidence_ref {
    if !bounded_text_ok(evidence_ref, 512) {
      return Err("evidenceRef为空、超长或含控制字符".into());
    }
  }
  if let Some(note) = &event.note {
    if !bounded_text_ok(note, 300) {
      return Err("note为空、超长或含控制字符".into());
    }
  }
  Ok(())
}

fn sha256_hex(text: &str) -> String {
  const HEX: &[u8; 16] = b"0123456789abcdef";
  let digest = Sha256::digest(text.as_bytes());
  let mut out = String::with_capacity(digest.len() * 2);
  for byte in digest.iter() {
    let value = *byte;
    out.push(HEX[(value >> 4) as usize] as char);
    out.push(HEX[(value & 0x0f) as usize] as char);
  }
  out
}

fn canonical_task_event_json(event: &HiveTaskEvent) -> Result<String, String> {
  serde_json::to_string(event).map_err(|e| format!("事件序列化失败: {e}"))
}

fn task_event_fingerprint(event: &HiveTaskEvent) -> Result<String, String> {
  Ok(sha256_hex(&canonical_task_event_json(event)?))
}

fn task_event_identity(lane: HiveTaskLane, event_id: &str) -> String {
  format!("{}|{}", lane_name(lane), event_id)
}

fn sort_task_events(events: &mut [HiveTaskEvent]) {
  events.sort_by(|a, b| {
    lane_rank(a.lane)
      .cmp(&lane_rank(b.lane))
      .then_with(|| a.task_id.cmp(&b.task_id))
      .then_with(|| a.generation.cmp(&b.generation))
      .then_with(|| a.at_ms.cmp(&b.at_ms))
      .then_with(|| a.event_id.cmp(&b.event_id))
  });
}

fn normalize_board_parts(
  events: Vec<HiveTaskEvent>,
  conflicts: Vec<HiveTaskEventConflict>,
) -> Result<HiveTaskEventBoard, String> {
  let mut variants: BTreeMap<String, BTreeMap<String, HiveTaskEvent>> = BTreeMap::new();
  let mut identities: BTreeMap<String, (HiveTaskLane, String)> = BTreeMap::new();
  for event in events {
    validate_task_event(&event)?;
    let fingerprint = task_event_fingerprint(&event)?;
    let key = task_event_identity(event.lane, &event.event_id);
    identities.insert(key.clone(), (event.lane, event.event_id.clone()));
    variants.entry(key).or_default().insert(fingerprint, event);
  }

  let mut conflict_prints: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
  for conflict in conflicts {
    if !id_token_ok(&conflict.event_id) {
      return Err("冲突记录eventId字符集不合法".into());
    }
    if conflict.fingerprints.is_empty() {
      return Err("冲突记录缺指纹".into());
    }
    let key = task_event_identity(conflict.lane, &conflict.event_id);
    if !variants.contains_key(&key) {
      return Err(format!("冲突记录{}缺对应事件", conflict.event_id));
    }
    let entry = conflict_prints.entry(key).or_default();
    for fingerprint in conflict.fingerprints {
      if !fingerprint_ok(&fingerprint) {
        return Err("冲突记录指纹格式不合法".into());
      }
      entry.insert(fingerprint);
    }
  }

  let mut normalized_events = Vec::new();
  let mut normalized_conflicts = Vec::new();
  for (key, variants_for_key) in variants {
    let Some((lane, event_id)) = identities.remove(&key) else {
      return Err("事件身份索引不完整".into());
    };
    let mut fingerprints = conflict_prints.remove(&key).unwrap_or_default();
    for fingerprint in variants_for_key.keys() {
      fingerprints.insert(fingerprint.clone());
    }
    let Some(canonical_fingerprint) = variants_for_key.keys().next().cloned() else {
      return Err("事件指纹为空".into());
    };
    let Some(event) = variants_for_key.get(&canonical_fingerprint) else {
      return Err(format!("事件{event_id}的冲突证据与规范事件不一致"));
    };
    normalized_events.push(HiveTaskEvent::clone(event));
    if fingerprints.len() > 1 {
      normalized_conflicts.push(HiveTaskEventConflict {
        lane,
        event_id,
        fingerprints: fingerprints.into_iter().collect(),
      });
    }
  }
  sort_task_events(&mut normalized_events);
  normalized_conflicts.sort_by(|a, b| {
    lane_rank(a.lane)
      .cmp(&lane_rank(b.lane))
      .then_with(|| a.event_id.cmp(&b.event_id))
  });
  Ok(HiveTaskEventBoard {
    schema: HIVE_TASK_EVENT_SCHEMA.to_string(),
    events: normalized_events,
    conflicts: normalized_conflicts,
  })
}

pub fn normalize_task_events(events: Vec<HiveTaskEvent>) -> Result<HiveTaskEventBoard, String> {
  normalize_board_parts(events, Vec::new())
}

pub fn merge_task_event_boards(
  left: &HiveTaskEventBoard,
  right: &HiveTaskEventBoard,
) -> Result<HiveTaskEventBoard, String> {
  let mut events = left.events.clone();
  events.extend(right.events.iter().cloned());
  let mut conflicts = left.conflicts.clone();
  conflicts.extend(right.conflicts.iter().cloned());
  normalize_board_parts(events, conflicts)
}

pub fn apply_task_event(
  board: &HiveTaskEventBoard,
  event: HiveTaskEvent,
) -> Result<(HiveTaskEventBoard, HiveTaskEventApplyOutcome), String> {
  validate_task_event(&event)?;
  let applied_event = event.clone();
  let fingerprint = task_event_fingerprint(&event)?;
  let duplicate = board.events.iter().any(|e| {
    e.lane == event.lane && e.event_id == event.event_id && e == &event
  }) || board.conflicts.iter().any(|c| {
    c.lane == event.lane
      && c.event_id == event.event_id
      && c.fingerprints.iter().any(|fp| fp == &fingerprint)
  });
  let mut events = board.events.clone();
  events.push(event);
  let merged = normalize_board_parts(events, board.conflicts.clone())?;
  let canonical = merged.events.iter().any(|e| {
    e.lane == applied_event.lane && e.event_id == applied_event.event_id && e == &applied_event
  });
  let conflicted = merged.conflicts.iter().any(|c| {
    c.lane == applied_event.lane && c.event_id == applied_event.event_id
  });
  Ok((
    merged,
    HiveTaskEventApplyOutcome {
      duplicate,
      conflicted,
      canonical,
      fingerprint,
    },
  ))
}

pub fn project_task_events(board: &HiveTaskEventBoard) -> Result<Vec<HiveTaskProjection>, String> {
  let mut groups: BTreeMap<(HiveTaskLane, String), Vec<&HiveTaskEvent>> = BTreeMap::new();
  for event in &board.events {
    groups
      .entry((event.lane, event.task_id.clone()))
      .or_default()
      .push(event);
  }
  let mut projections = Vec::new();
  for ((lane, task_id), events) in groups {
    let generation = events.iter().map(|e| e.generation).max().unwrap_or(0);
    let current: Vec<&HiveTaskEvent> = events
      .iter()
      .copied()
      .filter(|e| e.generation == generation)
      .collect();
    let stale_event_count = events.len().saturating_sub(current.len());
    let mut conflict_event_ids: Vec<String> = board
      .conflicts
      .iter()
      .filter(|c| c.lane == lane && current.iter().any(|e| e.event_id == c.event_id))
      .map(|c| c.event_id.clone())
      .collect();
    conflict_event_ids.sort();
    conflict_event_ids.dedup();
    let conflicted = !conflict_event_ids.is_empty();
    let pause_count = current.iter().filter(|e| e.kind == HiveTaskEventKind::Pause).count();
    let resume_count = current.iter().filter(|e| e.kind == HiveTaskEventKind::Resume).count();
    let revoke_count = current.iter().filter(|e| e.kind == HiveTaskEventKind::Revoke).count();
    let latest_pause = current
      .iter()
      .filter(|e| e.kind == HiveTaskEventKind::Pause)
      .map(|e| e.at_ms)
      .max();
    let latest_resume = current
      .iter()
      .filter(|e| e.kind == HiveTaskEventKind::Resume)
      .map(|e| e.at_ms)
      .max();
    let pause_wins = match (latest_pause, latest_resume) {
      (Some(pause_at), Some(resume_at)) => pause_at >= resume_at,
      (Some(_), None) => true,
      _ => false,
    };
    let lifecycle = if conflicted {
      HiveTaskLifecycle::Conflict
    } else if revoke_count > 0 {
      HiveTaskLifecycle::Revoked
    } else if pause_wins {
      HiveTaskLifecycle::Paused
    } else {
      HiveTaskLifecycle::Active
    };
    let receipt_events: Vec<&HiveTaskEvent> = current
      .iter()
      .copied()
      .filter(|e| e.kind == HiveTaskEventKind::Receipt)
      .collect();
    let mut receipt_id_set = BTreeSet::new();
    let mut receipt_contents: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for event in &receipt_events {
      if let Some(receipt_id) = &event.receipt_id {
        receipt_id_set.insert(receipt_id.clone());
        let outcome = event.outcome.as_deref().unwrap_or("");
        let evidence = event.evidence_ref.as_deref().unwrap_or("");
        let content = format!("{}:{}|{}:{}", outcome.len(), outcome, evidence.len(), evidence);
        receipt_contents.entry(receipt_id.clone()).or_default().insert(content);
      }
    }
    let conflict_receipt_ids: Vec<String> = receipt_contents
      .iter()
      .filter(|(_, contents)| contents.len() > 1)
      .map(|(receipt_id, _)| receipt_id.clone())
      .collect();
    let receipt_conflict = !conflict_receipt_ids.is_empty();
    let receipt_count = receipt_id_set.len();
    let receipt_state = if conflicted || receipt_conflict {
      HiveTaskReceiptState::Conflict
    } else if receipt_count > 0 {
      HiveTaskReceiptState::Receipted
    } else {
      HiveTaskReceiptState::NoReceipt
    };
    let mut devices = BTreeSet::new();
    let mut canonical_events = Vec::new();
    let mut last_event_at_ms = 0u64;
    for event in &current {
      devices.insert(event.device_id.clone());
      canonical_events.push(canonical_task_event_json(*event)?);
      last_event_at_ms = last_event_at_ms.max(event.at_ms);
    }
    canonical_events.sort();
    projections.push(HiveTaskProjection {
      task_id,
      lane,
      generation,
      lifecycle,
      receipt_state,
      applied_event_count: current.len(),
      stale_event_count,
      pause_count,
      resume_count,
      revoke_count,
      receipt_event_count: receipt_events.len(),
      receipt_count,
      duplicate_receipt_count: receipt_events.len().saturating_sub(receipt_count),
      receipt_ids: receipt_id_set.into_iter().collect(),
      devices: devices.into_iter().collect(),
      last_event_at_ms,
      conflict_event_ids,
      conflict_receipt_ids,
      ledger_fingerprint: sha256_hex(&canonical_events.join("\n")),
    });
  }
  Ok(projections)
}

fn parse_task_event_board(input: &str) -> Result<HiveTaskEventBoard, String> {
  let trimmed = input.trim();
  if trimmed.is_empty() {
    return Ok(empty_task_event_board());
  }
  let value: serde_json::Value = serde_json::from_str(trimmed).map_err(|e| format!("任务事件板非JSON: {e}"))?;
  if value.is_array() {
    let events: Vec<HiveTaskEvent> = serde_json::from_value(value).map_err(|e| format!("任务事件数组不合法: {e}"))?;
    return normalize_task_events(events);
  }
  let board: HiveTaskEventBoard = serde_json::from_value(value).map_err(|e| format!("任务事件板结构不合法: {e}"))?;
  if board.schema != HIVE_TASK_EVENT_SCHEMA {
    return Err("任务事件板schema不符".into());
  }
  normalize_board_parts(board.events, board.conflicts)
}

fn parse_task_events_input(input: &str) -> Result<Vec<HiveTaskEvent>, String> {
  let value: serde_json::Value = serde_json::from_str(input.trim()).map_err(|e| format!("任务事件非JSON: {e}"))?;
  if value.is_array() {
    return serde_json::from_value(value).map_err(|e| format!("任务事件数组不合法: {e}"));
  }
  if value.is_object() {
    let event: HiveTaskEvent = serde_json::from_value(value).map_err(|e| format!("任务事件结构不合法: {e}"))?;
    return Ok(vec![event]);
  }
  Err("任务事件须为对象或数组".into())
}

fn parse_task_event_upload_events(input: &str) -> Result<Vec<HiveTaskEvent>, String> {
  let trimmed = input.trim();
  if trimmed.is_empty() {
    return Ok(Vec::new());
  }
  let value: serde_json::Value = serde_json::from_str(trimmed).map_err(|e| format!("任务事件上传输入非JSON: {e}"))?;
  if value.is_array() {
    return serde_json::from_value(value).map_err(|e| format!("任务事件数组不合法: {e}"));
  }
  if value.is_object() {
    if value.get("schema").and_then(|x| x.as_str()) == Some(HIVE_TASK_EVENT_SCHEMA) {
      let board: HiveTaskEventBoard = serde_json::from_value(value).map_err(|e| format!("任务事件板结构不合法: {e}"))?;
      if !board.conflicts.is_empty() {
        return Err("任务事件板含冲突，归一化板无法重建各方原文；须上传原始事件数组且不得只传一方".into());
      }
      return Ok(board.events);
    }
    let event: HiveTaskEvent = serde_json::from_value(value).map_err(|e| format!("任务事件结构不合法: {e}"))?;
    return Ok(vec![event]);
  }
  Err("任务事件上传输入须为对象或数组".into())
}

fn unique_task_event_uploads(events: Vec<HiveTaskEvent>) -> Result<Vec<(HiveTaskEvent, String)>, String> {
  let mut unique: BTreeMap<String, HiveTaskEvent> = BTreeMap::new();
  for event in events {
    validate_task_event(&event)?;
    let fingerprint = task_event_fingerprint(&event)?;
    unique.entry(fingerprint).or_insert(event);
  }
  Ok(unique.into_iter().map(|(fingerprint, event)| (event, fingerprint)).collect())
}

pub fn task_event_row_key(event: &HiveTaskEvent) -> Result<String, String> {
  validate_task_event(event)?;
  let lane_code = match event.lane {
    HiveTaskLane::Real => "r",
    HiveTaskLane::Simulated => "s",
  };
  let digest = sha256_hex(&format!(
    "{}|{}|{}",
    lane_name(event.lane),
    event.task_id,
    event.event_id
  ));
  Ok(format!("tev1_{}_{}", lane_code, &digest[..32]))
}

fn encode_task_event_row(event: &HiveTaskEvent) -> Result<serde_json::Value, String> {
  validate_task_event(event)?;
  Ok(serde_json::json!({
    "话题编号": task_event_row_key(event)?,
    "类型": HIVE_TASK_EVENT_TYPE,
    "状态": kind_name(event.kind),
    "创建时间": event.at_ms.to_string(),
    "内容JSON": canonical_task_event_json(event)?,
  }))
}

pub fn decode_task_event_rows(list_json: &str) -> Result<HiveTaskEventRows, String> {
  let value: serde_json::Value = serde_json::from_str(list_json).map_err(|e| format!("list输出非JSON: {e}"))?;
  let data = value
    .get("data")
    .and_then(|x| x.as_object())
    .ok_or_else(|| "list输出缺data对象".to_string())?;
  if data.get("skipped_lines").and_then(|x| x.as_u64()).unwrap_or(0) > 0 {
    return Err("list输出含不可解析行，停止按不完整远端同步".into());
  }
  let fields_value = data
    .get("fields")
    .and_then(|x| x.as_array())
    .ok_or_else(|| "list输出缺fields数组".to_string())?;
  let mut fields = Vec::new();
  for field in fields_value {
    fields.push(
      field
        .as_str()
        .ok_or_else(|| "list输出fields含非字符串".to_string())?,
    );
  }
  let rows = data
    .get("data")
    .and_then(|x| x.as_array())
    .ok_or_else(|| "list输出缺data.data数组".to_string())?;
  let scanned_rows = rows.len();
  let Some(type_index) = fields.iter().position(|f| *f == "类型") else {
    return Ok(HiveTaskEventRows {
      board: empty_task_event_board(),
      scanned_rows,
      skipped_non_event_rows: scanned_rows,
      input_event_rows: 0,
      collapsed_rows: 0,
    });
  };
  let content_index = fields
    .iter()
    .position(|f| *f == "内容JSON")
    .ok_or_else(|| "list输出缺内容JSON列".to_string())?;
  let key_index = fields
    .iter()
    .position(|f| *f == "话题编号")
    .ok_or_else(|| "list输出缺话题编号列".to_string())?;
  let status_index = fields.iter().position(|f| *f == "状态");
  let created_index = fields.iter().position(|f| *f == "创建时间");
  let mut raw_events = Vec::new();
  let mut skipped_non_event_rows = 0usize;
  let mut input_event_rows = 0usize;
  for (row_index, row) in rows.iter().enumerate() {
    let cells = row
      .as_array()
      .ok_or_else(|| format!("list第{}行不是数组", row_index + 1))?;
    let cell = |index: usize| cells.get(index).and_then(|x| x.as_str());
    if cell(type_index) != Some(HIVE_TASK_EVENT_TYPE) {
      skipped_non_event_rows += 1;
      continue;
    }
    input_event_rows += 1;
    let content = cell(content_index).ok_or_else(|| format!("list第{}行内容JSON不是字符串", row_index + 1))?;
    let event: HiveTaskEvent = serde_json::from_str(content)
      .map_err(|e| format!("list第{}行任务事件JSON不合法: {e}", row_index + 1))?;
    validate_task_event(&event)?;
    let expected_key = task_event_row_key(&event)?;
    let actual_key = cell(key_index).ok_or_else(|| format!("list第{}行话题编号不是字符串", row_index + 1))?;
    if actual_key != expected_key {
      return Err(format!("list第{}行话题编号与事件内容不符", row_index + 1));
    }
    let status_index = status_index.ok_or_else(|| format!("list第{}行缺状态列", row_index + 1))?;
    if cell(status_index) != Some(kind_name(event.kind)) {
      return Err(format!("list第{}行状态与事件类型不符", row_index + 1));
    }
    let created_index = created_index.ok_or_else(|| format!("list第{}行缺创建时间列", row_index + 1))?;
    let expected_at_ms = event.at_ms.to_string();
    if cell(created_index) != Some(expected_at_ms.as_str()) {
      return Err(format!("list第{}行创建时间与事件atMs不符", row_index + 1));
    }
    raw_events.push(event);
  }
  let board = normalize_task_events(raw_events)?;
  let collapsed_rows = input_event_rows.saturating_sub(board.events.len());
  Ok(HiveTaskEventRows {
    board,
    scanned_rows,
    skipped_non_event_rows,
    input_event_rows,
    collapsed_rows,
  })
}

fn board_content_fingerprints(board: &HiveTaskEventBoard) -> Result<BTreeSet<String>, String> {
  let mut fingerprints = BTreeSet::new();
  for event in &board.events {
    fingerprints.insert(task_event_fingerprint(event)?);
  }
  for conflict in &board.conflicts {
    for fingerprint in &conflict.fingerprints {
      fingerprints.insert(fingerprint.clone());
    }
  }
  Ok(fingerprints)
}

fn build_task_event_list_projection(
  shaped_list: &serde_json::Value,
  local_events_json: &str,
) -> Result<serde_json::Value, String> {
  let list_text = shaped_list.to_string();
  let remote = decode_task_event_rows(&list_text)?;
  let local_events = parse_task_events_input(local_events_json)?;
  let local = normalize_task_events(local_events)?;
  let merged = merge_task_event_boards(&local, &remote.board)?;
  let projection = project_task_events(&merged)?;
  let remote_keys: BTreeSet<String> = remote
    .board
    .events
    .iter()
    .map(|event| task_event_identity(event.lane, &event.event_id))
    .collect();
  let remote_fingerprints = board_content_fingerprints(&remote.board)?;
  let offline_events = local
    .events
    .iter()
    .filter(|event| !remote_keys.contains(&task_event_identity(event.lane, &event.event_id)))
    .count();
  let real_events = merged.events.iter().filter(|event| event.lane == HiveTaskLane::Real).count();
  let simulated_events = merged
    .events
    .iter()
    .filter(|event| event.lane == HiveTaskLane::Simulated)
    .count();
  let conflict_count = merged.conflicts.len();
  let remote_events = remote.board.events.len();
  let local_event_count = local.events.len();
  let input_event_rows = remote.input_event_rows;
  let collapsed_remote_rows = remote.collapsed_rows;
  Ok(serde_json::json!({
    "schema": HIVE_TASK_EVENT_SCHEMA,
    "board": merged,
    "projection": projection,
    "remoteEventKeys": remote_keys.into_iter().collect::<Vec<String>>(),
    "remoteEventFingerprints": remote_fingerprints.into_iter().collect::<Vec<String>>(),
    "remoteEvents": remote_events,
    "localEvents": local_event_count,
    "offlineEvents": offline_events,
    "inputEventRows": input_event_rows,
    "collapsedRemoteRows": collapsed_remote_rows,
    "realEvents": real_events,
    "simulatedEvents": simulated_events,
    "conflictCount": conflict_count,
  }))
}

#[tauri::command]
pub async fn hive_lark_task_event_apply(board_json: String, events_json: String) -> Result<String, String> {
  let mut board = parse_task_event_board(&board_json)?;
  let events = parse_task_events_input(&events_json)?;
  let input_count = events.len();
  let mut duplicate_count = 0usize;
  let mut conflict_count = 0usize;
  for event in events {
    let (next, outcome) = apply_task_event(&board, event)?;
    if outcome.duplicate {
      duplicate_count += 1;
    }
    if outcome.conflicted {
      conflict_count += 1;
    }
    board = next;
  }
  let projection = project_task_events(&board)?;
  Ok(serde_json::json!({
    "ok": true,
    "board": board,
    "projection": projection,
    "inputEvents": input_count,
    "duplicateEvents": duplicate_count,
    "conflictEvents": conflict_count,
  })
  .to_string())
}

#[tauri::command]
pub async fn hive_lark_task_event_merge(
  local_board_json: String,
  remote_board_json: String,
) -> Result<String, String> {
  let local = parse_task_event_board(&local_board_json)?;
  let remote = parse_task_event_board(&remote_board_json)?;
  let board = merge_task_event_boards(&local, &remote)?;
  let projection = project_task_events(&board)?;
  let conflict_count = board.conflicts.len();
  Ok(serde_json::json!({
    "ok": true,
    "board": board,
    "projection": projection,
    "conflicts": conflict_count,
  })
  .to_string())
}

#[tauri::command]
pub async fn hive_lark_task_event_project(board_json: String) -> Result<String, String> {
  let board = parse_task_event_board(&board_json)?;
  let projection = project_task_events(&board)?;
  let conflict_count = board.conflicts.len();
  Ok(serde_json::json!({
    "ok": true,
    "projection": projection,
    "conflicts": conflict_count,
  })
  .to_string())
}

#[tauri::command]
pub async fn hive_lark_task_event_sync(
  base_token: String,
  table_id: String,
  local_board_json: String,
) -> Result<String, String> {
  if !token_ok(&base_token) || !token_ok(&table_id) {
    return Err("base_token/table_id字符集不合法".into());
  }
  let local = parse_task_event_board(&local_board_json)?;
  let upload_events = unique_task_event_uploads(parse_task_event_upload_events(&local_board_json)?)?;
  let filter = serde_json::json!({
    "conjunction": "and",
    "conditions": [{
      "field_name": "类型",
      "operator": "is",
      "value": HIVE_TASK_EVENT_TYPE,
    }],
  })
  .to_string();
  let before_text = hive_lark_list(base_token.clone(), table_id.clone(), Some(filter.clone()), None).await?;
  let before = decode_task_event_rows(&before_text)?;
  let before_fingerprints = board_content_fingerprints(&before.board)?;
  let mut to_upload = Vec::new();
  for (event, fingerprint) in &upload_events {
    if !before_fingerprints.contains(fingerprint) {
      to_upload.push(event.clone());
    }
  }
  let mut uploaded = 0usize;
  for event in to_upload {
    let fields = encode_task_event_row(&event)?.to_string();
    hive_lark_write(base_token.clone(), table_id.clone(), fields, None)
      .await
      .map_err(|e| format!("事件{}写入失败(本批已成功{}条，未盲目重发): {}", event.event_id, uploaded, e))?;
    uploaded += 1;
  }
  let after_text = hive_lark_list(base_token, table_id, Some(filter), None).await?;
  let after = decode_task_event_rows(&after_text)?;
  let final_board = merge_task_event_boards(&local, &after.board)?;
  let projection = project_task_events(&final_board)?;
  let after_fingerprints = board_content_fingerprints(&after.board)?;
  let mut missing = Vec::new();
  for (event, fingerprint) in &upload_events {
    if !after_fingerprints.contains(fingerprint) {
      missing.push(task_event_identity(event.lane, &event.event_id));
    }
  }
  if !missing.is_empty() {
    return Err(format!("任务事件写入后回读缺事件{}，状态待核且不得重发", missing.join(",")));
  }
  let mut already_remote = 0usize;
  for (_, fingerprint) in &upload_events {
    if before_fingerprints.contains(fingerprint) {
      already_remote += 1;
    }
  }
  let real_events = final_board
    .events
    .iter()
    .filter(|e| e.lane == HiveTaskLane::Real)
    .count();
  let simulated_events = final_board
    .events
    .iter()
    .filter(|e| e.lane == HiveTaskLane::Simulated)
    .count();
  let conflict_count = final_board.conflicts.len();
  let status = if conflict_count == 0 { "synced" } else { "conflict" };
  let remote_events = after.board.events.len();
  let collapsed_remote_rows = after.collapsed_rows;
  Ok(serde_json::json!({
    "ok": true,
    "status": status,
    "board": final_board,
    "projection": projection,
    "uploaded": uploaded,
    "alreadyRemote": already_remote,
    "remoteEvents": remote_events,
    "collapsedRemoteRows": collapsed_remote_rows,
    "realEvents": real_events,
    "simulatedEvents": simulated_events,
    "conflicts": conflict_count,
  })
  .to_string())
}

#[cfg(test)]
mod tests {
  use super::*;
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


  fn task_event(
    event_id: &str,
    kind: HiveTaskEventKind,
    lane: HiveTaskLane,
    device: &str,
    generation: u64,
    at: u64,
  ) -> HiveTaskEvent {
    HiveTaskEvent {
      event_id: event_id.into(),
      task_id: "task-c04".into(),
      kind,
      lane,
      device_id: device.into(),
      generation,
      at_ms: at,
      receipt_id: None,
      outcome: None,
      evidence_ref: None,
      note: None,
    }
  }

  fn receipt_event(
    event_id: &str,
    lane: HiveTaskLane,
    device: &str,
    generation: u64,
    at: u64,
    receipt_id: &str,
  ) -> HiveTaskEvent {
    let mut event = task_event(event_id, HiveTaskEventKind::Receipt, lane, device, generation, at);
    event.receipt_id = Some(receipt_id.into());
    event.outcome = Some("readback".into());
    event.evidence_ref = Some("evidence/c04".into());
    event
  }

  #[test]
  fn duplicate_event_applies_once() {
    let event = task_event("evt-pause-1", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let board = empty_task_event_board();
    let (board, first) = apply_task_event(&board, event.clone()).unwrap();
    assert!(!first.duplicate);
    let (board, second) = apply_task_event(&board, event).unwrap();
    assert!(second.duplicate);
    assert_eq!(board.events.len(), 1);
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection.len(), 1);
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Paused);
    assert_eq!(projection[0].applied_event_count, 1);
  }

  #[test]
  fn conflicting_duplicate_event_fails_closed() {
    let first_event = task_event("evt-pause-conflict", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut second_event = first_event.clone();
    second_event.at_ms = 101;
    second_event.note = Some("另一条同号事件".into());
    let board = normalize_task_events(vec![first_event]).unwrap();
    let (board, outcome) = apply_task_event(&board, second_event).unwrap();
    assert!(outcome.conflicted);
    assert_eq!(board.events.len(), 1);
    assert_eq!(board.conflicts.len(), 1);
    assert_eq!(board.conflicts[0].fingerprints.len(), 2);
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Conflict);
    assert_eq!(projection[0].receipt_state, HiveTaskReceiptState::Conflict);
    assert_eq!(projection[0].conflict_event_ids, vec!["evt-pause-conflict"]);
  }


  #[test]
  fn conflicted_board_roundtrip_preserves_conflict_projection() {
    let first_event = task_event("evt-conflict-roundtrip", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut second_event = first_event.clone();
    second_event.device_id = "phone".into();
    second_event.at_ms = 101;
    let board = normalize_task_events(vec![first_event, second_event]).unwrap();
    assert_eq!(board.conflicts.len(), 1);
    let encoded = serde_json::to_string(&board).unwrap();
    let decoded = parse_task_event_board(&encoded).unwrap();
    assert_eq!(decoded, board);
    let projection = project_task_events(&decoded).unwrap();
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Conflict);
    assert_eq!(projection[0].conflict_event_ids, vec!["evt-conflict-roundtrip"]);
  }

  #[test]
  fn receipt_id_dedupes_retry_events() {
    let first = receipt_event("evt-receipt-1", HiveTaskLane::Real, "mac", 3, 100, "rcp-1");
    let second = receipt_event("evt-receipt-2", HiveTaskLane::Real, "phone", 3, 101, "rcp-1");
    let board = normalize_task_events(vec![first, second]).unwrap();
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection[0].receipt_state, HiveTaskReceiptState::Receipted);
    assert_eq!(projection[0].receipt_event_count, 2);
    assert_eq!(projection[0].receipt_count, 1);
    assert_eq!(projection[0].duplicate_receipt_count, 1);
    assert_eq!(projection[0].receipt_ids, vec!["rcp-1"]);
  }


  #[test]
  fn same_receipt_id_with_different_outcome_conflicts() {
    let first = receipt_event("evt-receipt-mismatch-1", HiveTaskLane::Real, "mac", 3, 100, "rcp-mismatch");
    let mut second = receipt_event("evt-receipt-mismatch-2", HiveTaskLane::Real, "phone", 3, 101, "rcp-mismatch");
    second.outcome = Some("failed".into());
    let board = normalize_task_events(vec![first, second]).unwrap();
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection[0].receipt_state, HiveTaskReceiptState::Conflict);
    assert_eq!(projection[0].conflict_receipt_ids, vec!["rcp-mismatch"]);
    assert_eq!(projection[0].receipt_count, 1);
  }

  #[test]
  fn revoke_wins_and_offline_merge_is_deterministic() {
    let mac_pause = task_event("evt-mac-pause", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let phone_resume = task_event("evt-phone-resume", HiveTaskEventKind::Resume, HiveTaskLane::Real, "phone", 3, 110);
    let phone_revoke = task_event("evt-phone-revoke", HiveTaskEventKind::Revoke, HiveTaskLane::Real, "phone", 3, 120);
    let phone_receipt = receipt_event("evt-phone-receipt", HiveTaskLane::Real, "phone", 3, 121, "rcp-offline-1");
    let late_resume = task_event("evt-phone-resume-late", HiveTaskEventKind::Resume, HiveTaskLane::Real, "phone", 3, 130);
    let local = normalize_task_events(vec![mac_pause]).unwrap();
    let remote = normalize_task_events(vec![phone_resume, phone_revoke, phone_receipt, late_resume]).unwrap();
    let forward = merge_task_event_boards(&local, &remote).unwrap();
    let reverse = merge_task_event_boards(&remote, &local).unwrap();
    assert_eq!(serde_json::to_string(&forward).unwrap(), serde_json::to_string(&reverse).unwrap());
    let projection = project_task_events(&forward).unwrap();
    assert_eq!(projection.len(), 1);
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Revoked);
    assert_eq!(projection[0].receipt_state, HiveTaskReceiptState::Receipted);
    assert_eq!(projection[0].devices, vec!["mac", "phone"]);
    assert_eq!(projection[0].receipt_ids, vec!["rcp-offline-1"]);
  }

  #[test]
  fn simulated_and_real_lanes_stay_separate() {
    let simulated_pause = task_event("evt-shared", HiveTaskEventKind::Pause, HiveTaskLane::Simulated, "mac", 3, 100);
    let real_receipt = receipt_event("evt-shared", HiveTaskLane::Real, "phone", 3, 100, "rcp-real-1");
    let board = normalize_task_events(vec![simulated_pause, real_receipt]).unwrap();
    assert_eq!(board.conflicts.len(), 0);
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection.len(), 2);
    let real = projection.iter().find(|p| p.lane == HiveTaskLane::Real).unwrap();
    let simulated = projection.iter().find(|p| p.lane == HiveTaskLane::Simulated).unwrap();
    assert_eq!(real.lifecycle, HiveTaskLifecycle::Active);
    assert_eq!(real.receipt_state, HiveTaskReceiptState::Receipted);
    assert_eq!(simulated.lifecycle, HiveTaskLifecycle::Paused);
    assert_eq!(simulated.receipt_state, HiveTaskReceiptState::NoReceipt);
  }

  #[test]
  fn stale_generation_does_not_control_current_projection() {
    let old_pause = task_event("evt-old-pause", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 1, 200);
    let new_resume = task_event("evt-new-resume", HiveTaskEventKind::Resume, HiveTaskLane::Real, "mac", 2, 50);
    let board = normalize_task_events(vec![old_pause, new_resume]).unwrap();
    let projection = project_task_events(&board).unwrap();
    assert_eq!(projection[0].generation, 2);
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Active);
    assert_eq!(projection[0].stale_event_count, 1);
  }

  #[test]
  fn conflicting_event_merge_is_orientation_independent() {
    let first = task_event("evt-conflict-orientation", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut second = first.clone();
    second.device_id = "phone".into();
    second.at_ms = 101;
    let left = normalize_task_events(vec![first]).unwrap();
    let right = normalize_task_events(vec![second]).unwrap();
    let forward = merge_task_event_boards(&left, &right).unwrap();
    let reverse = merge_task_event_boards(&right, &left).unwrap();
    assert_eq!(serde_json::to_string(&forward).unwrap(), serde_json::to_string(&reverse).unwrap());
    assert_eq!(forward.conflicts.len(), 1);
    assert_eq!(forward.conflicts[0].fingerprints.len(), 2);
  }

  #[test]
  fn task_event_validation_rejects_bad_facts() {
    let mut missing_receipt = receipt_event("evt-receipt-bad", HiveTaskLane::Real, "mac", 3, 100, "rcp-1");
    missing_receipt.receipt_id = None;
    assert!(validate_task_event(&missing_receipt).is_err());
    let mut lifecycle_with_receipt = task_event("evt-pause-bad", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    lifecycle_with_receipt.receipt_id = Some("rcp-not-allowed".into());
    assert!(validate_task_event(&lifecycle_with_receipt).is_err());
    let mut bad_id = task_event("bad id", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    assert!(validate_task_event(&bad_id).is_err());
    bad_id = task_event("evt-control-note", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    bad_id.note = Some("含\n控制字符".into());
    assert!(validate_task_event(&bad_id).is_err());
    let mut bad_generation = task_event("evt-generation-too-large", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 9_007_199_254_740_992, 100);
    assert!(validate_task_event(&bad_generation).is_err());
    bad_generation.generation = 3;
    bad_generation.at_ms = 9_007_199_254_740_992;
    assert!(validate_task_event(&bad_generation).is_err());
  }


  #[test]
  fn resume_after_pause_is_deterministic_across_devices() {
    let mac_pause = task_event("evt-resume-mac-pause", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 4, 200);
    let phone_resume = task_event("evt-resume-phone", HiveTaskEventKind::Resume, HiveTaskLane::Real, "phone", 4, 210);
    let local = normalize_task_events(vec![mac_pause]).unwrap();
    let remote = normalize_task_events(vec![phone_resume]).unwrap();
    let forward = merge_task_event_boards(&local, &remote).unwrap();
    let reverse = merge_task_event_boards(&remote, &local).unwrap();
    assert_eq!(serde_json::to_string(&forward).unwrap(), serde_json::to_string(&reverse).unwrap());
    let projection = project_task_events(&forward).unwrap();
    assert_eq!(projection[0].lifecycle, HiveTaskLifecycle::Active);
    assert_eq!(projection[0].pause_count, 1);
    assert_eq!(projection[0].resume_count, 1);
    assert_eq!(projection[0].devices, vec!["mac", "phone"]);
  }

  #[test]
  fn task_event_row_decode_rejects_key_mismatch_and_incomplete_read() {
    let event = receipt_event("evt-row-negative", HiveTaskLane::Real, "mac", 3, 100, "rcp-row-negative");
    let row = encode_task_event_row(&event).unwrap();
    let make_list = |key: serde_json::Value, skipped: u64| {
      serde_json::json!({
        "ok": true,
        "data": {
          "fields": ["话题编号", "类型", "状态", "创建时间", "内容JSON"],
          "data": [[key, row["类型"].clone(), row["状态"].clone(), row["创建时间"].clone(), row["内容JSON"].clone()]],
          "record_id_list": ["rec1"],
          "skipped_lines": skipped,
        }
      })
      .to_string()
    };
    assert!(decode_task_event_rows(&make_list(serde_json::json!("wrong-key"), 0)).is_err());
    assert!(decode_task_event_rows(&make_list(row["话题编号"].clone(), 1)).is_err());
    let mut bad_meta = row.clone();
    bad_meta["状态"] = serde_json::json!("pause");
    let bad_meta_list = serde_json::json!({
      "ok": true,
      "data": {
        "fields": ["话题编号", "类型", "状态", "创建时间", "内容JSON"],
        "data": [[bad_meta["话题编号"].clone(), bad_meta["类型"].clone(), bad_meta["状态"].clone(), bad_meta["创建时间"].clone(), bad_meta["内容JSON"].clone()]],
        "record_id_list": ["rec1"],
        "skipped_lines": 0,
      }
    })
    .to_string();
    assert!(decode_task_event_rows(&bad_meta_list).is_err());
  }

  #[test]
  fn task_event_sync_upload_facts_keep_conflict_variants() {
    let first = task_event("evt-upload-conflict", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut second = first.clone();
    second.device_id = "phone".into();
    second.at_ms = 101;
    let raw = serde_json::to_string(&vec![first.clone(), first.clone(), second]).unwrap();
    let uploads = unique_task_event_uploads(parse_task_event_upload_events(&raw).unwrap()).unwrap();
    assert_eq!(uploads.len(), 2, "精确重复只一条，同号异内容两个变体都必须保留上传");
    let identities: BTreeSet<String> = uploads.iter().map(|(event, _)| task_event_identity(event.lane, &event.event_id)).collect();
    assert_eq!(identities.len(), 1);
    let fingerprints: BTreeSet<String> = uploads.iter().map(|(_, fingerprint)| fingerprint.clone()).collect();
    assert_eq!(fingerprints.len(), 2);
  }

  #[test]
  fn task_event_sync_upload_board_with_conflicts_fails_closed() {
    let first = task_event("evt-upload-board-conflict", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut second = first.clone();
    second.device_id = "phone".into();
    second.at_ms = 101;
    let board = normalize_task_events(vec![first, second]).unwrap();
    assert_eq!(board.conflicts.len(), 1);
    let raw = serde_json::to_string(&board).unwrap();
    assert!(parse_task_event_upload_events(&raw).is_err(), "归一化冲突板不得静默只上传 canonical 一方");
  }

  #[test]
  fn task_event_row_codec_roundtrip_and_skips_non_event_rows() {
    let event = receipt_event("evt-row-receipt", HiveTaskLane::Real, "mac", 3, 100, "rcp-row-1");
    let row = encode_task_event_row(&event).unwrap();
    assert_eq!(row["类型"].as_str(), Some(HIVE_TASK_EVENT_TYPE));
    assert_eq!(row["状态"].as_str(), Some("receipt"));
    let list = serde_json::json!({
      "ok": true,
      "data": {
        "fields": ["话题编号", "类型", "状态", "创建时间", "内容JSON"],
        "data": [
          ["daily-key", "实验室-日报", "已同步", "1", "{}"],
          [row["话题编号"].clone(), row["类型"].clone(), row["状态"].clone(), row["创建时间"].clone(), row["内容JSON"].clone()],
        ],
        "record_id_list": ["rec0", "rec1"],
        "skipped_lines": 0,
      }
    })
    .to_string();
    let decoded = decode_task_event_rows(&list).unwrap();
    assert_eq!(decoded.scanned_rows, 2);
    assert_eq!(decoded.skipped_non_event_rows, 1);
    assert_eq!(decoded.input_event_rows, 1);
    assert_eq!(decoded.collapsed_rows, 0);
    assert_eq!(decoded.board.events, vec![event]);
  }

  fn shaped_task_event_list(events: &[HiveTaskEvent]) -> serde_json::Value {
    let rows: Vec<Vec<serde_json::Value>> = events
      .iter()
      .map(|event| {
        let row = encode_task_event_row(event).unwrap();
        vec![
          row["话题编号"].clone(),
          row["类型"].clone(),
          row["状态"].clone(),
          row["创建时间"].clone(),
          row["内容JSON"].clone(),
        ]
      })
      .collect();
    serde_json::json!({
      "ok": true,
      "data": {
        "fields": ["话题编号", "类型", "状态", "创建时间", "内容JSON"],
        "data": rows,
        "record_id_list": events.iter().enumerate().map(|(index, _)| format!("rec{}", index + 1)).collect::<Vec<String>>(),
        "skipped_lines": 0,
      }
    })
  }

  #[test]
  fn task_event_write_validation_accepts_canonical_row() {
    let event = receipt_event("evt-write-valid", HiveTaskLane::Real, "mac", 3, 100, "rcp-write-valid");
    let row = encode_task_event_row(&event).unwrap();
    validate_task_event_write_fields(&row).unwrap();
    let non_event = serde_json::json!({
      "话题编号": "daily-key",
      "类型": "实验室-日报",
      "状态": "已同步",
      "创建时间": "1",
      "内容JSON": "{}"
    });
    validate_task_event_write_fields(&non_event).unwrap();
  }

  #[test]
  fn task_event_write_validation_rejects_inconsistent_row() {
    let event = receipt_event("evt-write-negative", HiveTaskLane::Real, "mac", 3, 100, "rcp-write-negative");
    let row = encode_task_event_row(&event).unwrap();
    let mut bad_key = row.clone();
    bad_key["话题编号"] = serde_json::json!("tev1_r_wrong");
    assert!(validate_task_event_write_fields(&bad_key).is_err());
    let mut bad_status = row.clone();
    bad_status["状态"] = serde_json::json!("pause");
    assert!(validate_task_event_write_fields(&bad_status).is_err());
    let mut bad_time = row.clone();
    bad_time["创建时间"] = serde_json::json!("101");
    assert!(validate_task_event_write_fields(&bad_time).is_err());
    let mut bad_content = row.clone();
    bad_content["内容JSON"] = serde_json::json!("{}");
    assert!(validate_task_event_write_fields(&bad_content).is_err());
  }

  #[test]
  fn list_projection_merges_offline_pause_remote_revoke_and_receipt_on_same_task() {
    let local_pause = task_event("evt-c04-local-pause", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let remote_revoke = task_event("evt-c04-remote-revoke", HiveTaskEventKind::Revoke, HiveTaskLane::Real, "phone", 3, 120);
    let remote_receipt = receipt_event("evt-c04-remote-receipt", HiveTaskLane::Real, "phone", 3, 121, "rcp-c04-same-task");
    let shaped = shaped_task_event_list(&[remote_revoke, remote_receipt]);
    let local_json = serde_json::to_string(&vec![local_pause]).unwrap();
    let meta = build_task_event_list_projection(&shaped, &local_json).unwrap();
    assert_eq!(meta["remoteEvents"].as_u64(), Some(2));
    assert_eq!(meta["localEvents"].as_u64(), Some(1));
    assert_eq!(meta["offlineEvents"].as_u64(), Some(1));
    assert_eq!(meta["conflictCount"].as_u64(), Some(0));
    let keys = meta["remoteEventKeys"].as_array().unwrap();
    assert!(keys.iter().any(|key| key.as_str() == Some("real|evt-c04-remote-revoke")));
    assert!(!keys.iter().any(|key| key.as_str() == Some("real|evt-c04-local-pause")));
    assert_eq!(meta["remoteEventFingerprints"].as_array().map(|items| items.len()), Some(2));
    let projection = meta["projection"].as_array().unwrap();
    assert_eq!(projection.len(), 1);
    assert_eq!(projection[0]["taskId"].as_str(), Some("task-c04"));
    assert_eq!(projection[0]["lifecycle"].as_str(), Some("revoked"));
    assert_eq!(projection[0]["receiptState"].as_str(), Some("receipted"));
    assert_eq!(projection[0]["receiptIds"].as_array().unwrap()[0].as_str(), Some("rcp-c04-same-task"));
    let devices = projection[0]["devices"].as_array().unwrap();
    assert!(devices.iter().any(|device| device.as_str() == Some("mac")));
    assert!(devices.iter().any(|device| device.as_str() == Some("phone")));
  }

  #[test]
  fn list_projection_fail_closed_on_offline_remote_conflict_and_bad_local_fact() {
    let mut local_pause = task_event("evt-c04-conflicting-pause", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut remote_pause = local_pause.clone();
    remote_pause.device_id = "phone".into();
    remote_pause.at_ms = 101;
    let shaped = shaped_task_event_list(&[remote_pause]);
    let local_json = serde_json::to_string(&vec![local_pause.clone()]).unwrap();
    let meta = build_task_event_list_projection(&shaped, &local_json).unwrap();
    assert_eq!(meta["conflictCount"].as_u64(), Some(1));
    assert_eq!(meta["projection"][0]["lifecycle"].as_str(), Some("conflict"));

    local_pause.kind = HiveTaskEventKind::Receipt;
    let bad_json = serde_json::to_string(&vec![local_pause]).unwrap();
    assert!(build_task_event_list_projection(&shaped, &bad_json).is_err());
  }

  #[test]
  fn list_projection_remote_fingerprints_keep_conflict_variants() {
    let mac = task_event("evt-c04-remote-conflict", HiveTaskEventKind::Pause, HiveTaskLane::Real, "mac", 3, 100);
    let mut phone = mac.clone();
    phone.device_id = "phone".into();
    phone.at_ms = 101;
    let shaped = shaped_task_event_list(&[mac, phone]);
    let meta = build_task_event_list_projection(&shaped, "[]").unwrap();
    assert_eq!(meta["inputEventRows"].as_u64(), Some(2));
    assert_eq!(meta["collapsedRemoteRows"].as_u64(), Some(1));
    assert_eq!(meta["conflictCount"].as_u64(), Some(1));
    assert_eq!(meta["remoteEvents"].as_u64(), Some(1), "投影板只保留canonical事件");
    assert_eq!(
      meta["remoteEventFingerprints"].as_array().map(|items| items.len()),
      Some(2),
      "同号异内容两种远端变体都必须暴露内容指纹，前端才不会误判已同步"
    );
    assert_eq!(meta["projection"][0]["lifecycle"].as_str(), Some("conflict"));
  }

  fn mobile_task_row(row_type: &str, status: &str, at_ms: u64, content: &str, prefix: &str) -> serde_json::Value {
    serde_json::json!({
      "话题编号": format!("{}{}", prefix, &super::sha256_hex(content)[..32]),
      "类型": row_type,
      "状态": status,
      "创建时间": at_ms.to_string(),
      "内容JSON": content,
    })
  }

  const MOBILE_COMMAND_JSON: &str = r#"{"action":"pause","actorDeviceId":"feishu-mobile","commandId":"cmd-1","expiresAtMs":2000,"issuedAtMs":1000,"ownerKey":"local:mac","schema":"prism-mobile-task-command-v1","source":"feishu_mobile","targetDeviceId":"mac","taskId":"wo1"}"#;
  const MOBILE_ACK_JSON: &str = r#"{"action":"pause","atMs":1100,"commandFingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","commandId":"cmd-1","outcome":"applied","readbackHash":"abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789","reason":"执行并经独立读回核验","schema":"prism-mobile-task-ack-v1","targetDeviceId":"mac","taskId":"wo1"}"#;

  #[test]
  fn mobile_task_write_validation_accepts_canonical_command_and_ack_rows() {
    let command_row = mobile_task_row(
      super::MOBILE_TASK_COMMAND_TYPE,
      "pause",
      1000,
      MOBILE_COMMAND_JSON,
      super::MOBILE_TASK_COMMAND_ROW_PREFIX,
    );
    validate_task_event_write_fields(&command_row).unwrap();
    let ack_row = mobile_task_row(
      super::MOBILE_TASK_ACK_TYPE,
      "applied",
      1100,
      MOBILE_ACK_JSON,
      super::MOBILE_TASK_ACK_ROW_PREFIX,
    );
    validate_task_event_write_fields(&ack_row).unwrap();
  }

  #[test]
  fn mobile_task_write_validation_rejects_tampered_key_status_time_and_json() {
    let row = mobile_task_row(
      super::MOBILE_TASK_COMMAND_TYPE,
      "pause",
      1000,
      MOBILE_COMMAND_JSON,
      super::MOBILE_TASK_COMMAND_ROW_PREFIX,
    );
    let mut bad_key = row.clone();
    bad_key["话题编号"] = serde_json::json!("mtc1_wrong");
    assert!(validate_task_event_write_fields(&bad_key).is_err());
    let mut bad_status = row.clone();
    bad_status["状态"] = serde_json::json!("resume");
    assert!(validate_task_event_write_fields(&bad_status).is_err());
    let mut bad_time = row.clone();
    bad_time["创建时间"] = serde_json::json!("1001");
    assert!(validate_task_event_write_fields(&bad_time).is_err());
    let mut bad_content = row.clone();
    bad_content["内容JSON"] = serde_json::json!("{}");
    assert!(validate_task_event_write_fields(&bad_content).is_err());
  }

  #[test]
  fn mobile_task_write_validation_rejects_sensitive_route_and_invalid_ack() {
    let sensitive = r#"{"action":"approve","actorDeviceId":"feishu-mobile","commandId":"cmd-secret","decision":"allow_once","expiresAtMs":2000,"issuedAtMs":1000,"ownerKey":"local:mac","route":{"groupId":"g1","inputText":"口令","kind":"group","msgId":"m1"},"schema":"prism-mobile-task-command-v1","source":"feishu_mobile","targetDeviceId":"mac","taskId":"wo1"}"#;
    let row = mobile_task_row(
      super::MOBILE_TASK_COMMAND_TYPE,
      "approve",
      1000,
      sensitive,
      super::MOBILE_TASK_COMMAND_ROW_PREFIX,
    );
    assert!(validate_task_event_write_fields(&row).is_err());

    let unbound = MOBILE_COMMAND_JSON.replace("\"ownerKey\":\"local:mac\",", "");
    let unbound_row = mobile_task_row(
      super::MOBILE_TASK_COMMAND_TYPE,
      "pause",
      1000,
      &unbound,
      super::MOBILE_TASK_COMMAND_ROW_PREFIX,
    );
    assert!(validate_task_event_write_fields(&unbound_row).is_err());

    let guessed_revoke = MOBILE_COMMAND_JSON.replace("\"action\":\"pause\"", "\"action\":\"revoke\"");
    let guessed_revoke_row = mobile_task_row(
      super::MOBILE_TASK_COMMAND_TYPE,
      "revoke",
      1000,
      &guessed_revoke,
      super::MOBILE_TASK_COMMAND_ROW_PREFIX,
    );
    assert!(validate_task_event_write_fields(&guessed_revoke_row).is_err());

    let bad_ack = MOBILE_ACK_JSON.replace("already", "x").replace("applied", "done");
    let ack_row = mobile_task_row(
      super::MOBILE_TASK_ACK_TYPE,
      "done",
      1100,
      &bad_ack,
      super::MOBILE_TASK_ACK_ROW_PREFIX,
    );
    assert!(validate_task_event_write_fields(&ack_row).is_err());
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
    let out = super::hive_lark_list(base.clone(), table.clone(), None, None).await.expect("list须成功——真实lark-cli真实base");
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
      let lo = super::hive_lark_list(base.clone(), table.clone(), Some(filter), None).await.unwrap();
      let lv: serde_json::Value = serde_json::from_str(&lo).unwrap();
      if lv["data"]["data"].as_array().map(|a| !a.is_empty()).unwrap_or(false) { found = true; break; }
      tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
    assert!(found, "写入键须能list回读(filter路径)");
  }
}
