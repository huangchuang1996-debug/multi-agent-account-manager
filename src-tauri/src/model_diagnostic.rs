//! Translate service signals, never echo a response body (it may include user data).
use serde_json::Value;

pub(crate) fn describe(status: u16, data: &Value) -> String {
  let e = data.get("error").unwrap_or(data);
  let code = [e.get("code"), e.get("type"), data.get("code")]
    .into_iter().flatten().filter_map(Value::as_str)
    .map(|c| c.to_ascii_lowercase())
    .find(|c| matches!(c.as_str(),
      "insufficient_quota" | "insufficient_balance" | "billing_hard_limit_reached" |
      "quota_exceeded" | "balance_not_enough" | "insufficient_credits" |
      "invalid_api_key" | "authentication_error" | "rate_limit_exceeded" |
      "rate_limit_error" | "model_not_found" | "context_length_exceeded" |
      "permission_denied" | "invalid_request_error" | "content_policy_violation"))
    .unwrap_or_default();
  let hint = match code.as_str() {
    "insufficient_quota" | "quota_exceeded" | "billing_hard_limit_reached" =>
      "服务商报告额度或用量上限，请核对项目额度与重置时间",
    "insufficient_balance" | "balance_not_enough" | "insufficient_credits" =>
      "服务商报告余额不足，请核对计费账户或切换已有模型",
    "invalid_api_key" | "authentication_error" => "认证未通过，请在连接中心核对密钥与服务地址",
    "rate_limit_error" | "rate_limit_exceeded" => "请求频率受限，请稍后再试",
    "model_not_found" => "找不到该模型，请核对模型名称和访问权限",
    "context_length_exceeded" => "输入过长，请缩短材料或分批提交",
    "permission_denied" => "该项目没有相应权限，请核对模型授权",
    "content_policy_violation" => "服务商未接受本次内容，请检查提交材料",
    _ => match status {
      401 => "认证未通过，请核对密钥与服务地址",
      402 => "服务商要求核对计费状态，请检查余额或项目额度",
      403 => "访问被拒绝，请核对项目与模型权限",
      404 => "未找到模型或接口，请核对服务地址和模型名称",
      408 | 504 => "服务请求超时，先查已有结果，避免重复调用",
      413 => "提交内容过大，请分批发送",
      429 => "服务商限制了请求，请核对频率和额度，具体原因未返回",
      500..=599 => "模型服务暂时异常，请先查看已有结果",
      400 | 422 => "服务商未接受请求参数，请核对模型支持的输入形式",
      _ => "模型服务未接受本次请求，请核对连接设置",
    }
  };
  let label = if (200..=299).contains(&status) { "模型服务错误".to_string() } else {format!("模型返回 HTTP {status}")};
  let detail = if code.is_empty() {String::new()} else {format!(" · {code}")};
  format!("{label}{detail}，{hint}")
}

pub(crate) async fn failure(mut res: reqwest::Response) -> String {
  let status=res.status().as_u16();
  let mut raw=Vec::new();
  while let Ok(Some(chunk))=res.chunk().await {
    if raw.len()+chunk.len()>65_536 {return describe(status,&Value::Null);}
    raw.extend_from_slice(&chunk);
  }
  describe(status,&serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;
  #[test] fn never_confuses_auth_with_quota() {
    let msg=describe(401,&json!({"error":{"message":"private-value","code":"private-code"}}));
    assert!(msg.contains("HTTP 401") && msg.contains("认证") && !msg.contains("private") && !msg.contains("余额"));
    assert!(describe(403,&Value::Null).contains("权限"));
    assert!(describe(402,&Value::Null).contains("计费"));
    assert!(describe(429,&Value::Null).contains("具体原因未返回"));
    assert!(describe(503,&Value::Null).contains("服务暂时异常"));
  }
  #[test] fn only_recognized_service_signals() {
    for (status,code,hint) in [(429,"insufficient_quota","额度"),(429,"rate_limit_exceeded","频率"),(200,"insufficient_balance","余额"),(400,"context_length_exceeded","过长")] {
      let msg=describe(status,&json!({"error":{"type":code,"message":"private-value"}}));
      assert!(msg.contains(hint) && msg.contains(code) && !msg.contains("private"));
    }
  }
}
