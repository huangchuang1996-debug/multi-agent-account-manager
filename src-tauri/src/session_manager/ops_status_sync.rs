use super::{team_accounts, SessionManager};
use crate::storage::{CloudSyncProvider, WebDavConfig};
use crate::sync_bundle::{decrypt_sync_event_json, encrypt_sync_event_json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::time::Duration;

const MAX_STATUS_FACTS: usize = 4096;
const MAX_STATUS_RECEIPTS: usize = 4096;
const MAX_SAFE_JS_INTEGER: u64 = 9_007_199_254_740_991;
const OPS_STATUS_PROFILE_SCOPE: &str = "prism-ops-status-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StatusFact {
  key: String,
  generation: u64,
  state: String,
  at: u64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  batch: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  executor: Option<String>,
  #[serde(rename = "submissionUnknown", default, skip_serializing_if = "Option::is_none")]
  submission_unknown: Option<bool>,
  #[serde(rename = "inFlight", default, skip_serializing_if = "Option::is_none")]
  in_flight: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReceiptFact {
  #[serde(rename = "receiptId")]
  receipt_id: String,
  #[serde(rename = "orderId", default, skip_serializing_if = "Option::is_none")]
  order_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  key: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  generation: Option<u64>,
  at: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StatusBoard {
  entries: Vec<StatusFact>,
  receipts: Vec<ReceiptFact>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
  revision: u64,
  channel: String,
  data: StatusBoard,
}

fn text_len(v: &str, max: usize) -> bool {
  !v.trim().is_empty() && v.chars().count() <= max
}

fn optional_text_len(v: &Option<String>, max: usize) -> bool {
  v.as_ref()
    .map_or(true, |value| text_len(value, max))
}

fn valid_key(key: &str) -> bool {
  let parts: Vec<&str> = key.split('|').collect();
  parts.len() == 3 && parts.iter().all(|part| text_len(part, 128))
}

impl StatusBoard {
  fn validate(&self) -> Result<(), String> {
    let invalid = || "采集状态格式、重复槽位或回执无效，已保留原数据".to_string();
    if self.entries.len() > MAX_STATUS_FACTS || self.receipts.len() > MAX_STATUS_RECEIPTS {
      return Err(invalid());
    }
    let mut slots = HashSet::new();
    for fact in &self.entries {
      if !valid_key(&fact.key)
        || fact.generation > MAX_SAFE_JS_INTEGER
        || fact.at > MAX_SAFE_JS_INTEGER
        || !text_len(&fact.state, 64)
        || !optional_text_len(&fact.batch, 256)
        || !optional_text_len(&fact.executor, 128)
        || !optional_text_len(&fact.in_flight, 256)
        || !slots.insert((&fact.key, fact.generation, fact.at))
      {
        return Err(invalid());
      }
    }
    let mut receipt_ids = HashSet::new();
    for receipt in &self.receipts {
      if !text_len(&receipt.receipt_id, 256)
        || !optional_text_len(&receipt.order_id, 256)
        || !optional_text_len(&receipt.key, 384)
        || receipt.key.as_deref().is_some_and(|key| !valid_key(key))
        || receipt.generation.is_some_and(|generation| generation > MAX_SAFE_JS_INTEGER)
        || receipt.at > MAX_SAFE_JS_INTEGER
        || !receipt_ids.insert(receipt.receipt_id.as_str())
      {
        return Err(invalid());
      }
    }
    Ok(())
  }
}

impl SessionManager {
  async fn ops_status_identity(&self, owner: &str) -> Result<(String, WebDavConfig), String> {
    let inner = self.inner.lock().await;
    let scope = if inner.store.settings.team_mode_enabled {
      format!("team:{}", team_accounts::actor_username(&inner))
    } else {
      "single".to_string()
    };
    if !team_accounts::locked_actor(&inner).can_administer() || owner != scope {
      return Err("管理员身份已变化，已停止采集状态同步".into());
    }
    Ok((
      team_accounts::locked_actor_key(&inner),
      inner.store.settings.webdav.clone(),
    ))
  }

  pub(crate) async fn sync_prism_ops_status(
    &self,
    owner: &str,
    upload: Option<Upload>,
  ) -> Result<Value, String> {
    let identity = self.ops_status_identity(owner).await?;
    let res = exchange(&identity.1, owner, upload).await?;
    let current = self.ops_status_identity(owner).await?;
    if current.0 != identity.0
      || current.1.provider != identity.1.provider
      || current.1.url != identity.1.url
      || current.1.auth_token != identity.1.auth_token
      || current.1.sync_passphrase != identity.1.sync_passphrase
    {
      return Err("工作区或同步账号已变更，未应用返回内容".into());
    }
    Ok(res)
  }
}

// The self-hosted 2.0 projects route is an opaque encrypted CAS document store:
// the server never sees plaintext or schema. Use a separate hashed profile scope
// so ops-status facts share the existing CAS transport without colliding with
// the project index or requiring credentials/chat/business payloads on the wire.
async fn exchange(
  cfg: &WebDavConfig,
  owner: &str,
  upload: Option<Upload>,
) -> Result<Value, String> {
  if cfg.provider != CloudSyncProvider::SelfHosted || cfg.auth_token.trim().is_empty() {
    return Err("请先在同步设置连接自建服务并使用管理员账号登录".into());
  }
  let base = crate::self_hosted_sync::normalize_self_hosted_url(&cfg.url)?;
  crate::sync_bundle::validate_existing_sync_passphrase(&cfg.sync_passphrase)?;
  let scoped_owner = format!("{OPS_STATUS_PROFILE_SCOPE}\0{owner}");
  let profile = format!("{:x}", Sha256::digest(scoped_owner.as_bytes()));
  let url = format!("{base}/v1/projects/{profile}");
  let client = crate::platform::new_reqwest_client_builder()
    .redirect(reqwest::redirect::Policy::none())
    .timeout(Duration::from_secs(20))
    .build()
    .map_err(|_| "初始化采集状态同步连接失败")?;
  let key = |channel: &str, revision: u64| format!("prism-ops-status-v1:{channel}:{revision}");
  let mut expected = None;
  let request = if let Some(v) = upload {
    if v.channel.len() != 64 || v.revision >= MAX_SAFE_JS_INTEGER {
      return Err("无效的同步工作区".into());
    }
    v.data.validate()?;
    let body = encrypt_sync_event_json(
      &v.data,
      &cfg.sync_passphrase,
      &key(&v.channel, v.revision + 1),
    )?;
    if body.len() > 1024 * 1024 {
      return Err("采集状态超过 1 MB，未同步".into());
    }
    expected = Some((v.channel.clone(), v.revision + 1));
    client
      .put(&url)
      .json(&json!({"channel":v.channel,"expectedRevision":v.revision,"ciphertext":body}))
  } else {
    client.get(&url)
  };
  let resp = request
    .bearer_auth(cfg.auth_token.trim())
    .send()
    .await
    .map_err(|_| "采集状态同步连接中断，请重新核对版本")?;
  match resp.status().as_u16() {
    200 => {}
    401 | 403 => return Err("请核对自建服务管理员登录".into()),
    404 | 405 => return Err("自建服务未启用 2.0 加密 CAS 同步存储，原数据保留".into()),
    409 => return Err("另一台设备已更新，请重新同步，未覆盖对方改动".into()),
    code => return Err(format!("采集状态同步失败（HTTP {code}）")),
  }
  let bad = "采集状态回执无效，未更新本机";
  let reply = resp.json::<Value>().await.map_err(|_| bad)?;
  let rev = reply["revision"]
    .as_u64()
    .filter(|r| *r <= MAX_SAFE_JS_INTEGER)
    .ok_or(bad)?;
  let ch = reply["channel"]
    .as_str()
    .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    .ok_or(bad)?;
  if let Some((wanted, version)) = expected {
    if wanted != ch || rev != version {
      return Err(bad.into());
    }
    return Ok(json!({"revision":rev,"channel":ch}));
  }
  let data = if rev == 0 && reply.get("ciphertext") == Some(&Value::Null) {
    StatusBoard {
      entries: vec![],
      receipts: vec![],
    }
  } else {
    let ct = reply["ciphertext"]
      .as_str()
      .filter(|s| s.len() <= 1024 * 1024)
      .ok_or(bad)?;
    let v: StatusBoard = decrypt_sync_event_json(ct, &cfg.sync_passphrase, &key(ch, rev))?;
    v.validate()?;
    v
  };
  Ok(json!({"revision":rev,"channel":ch,"data":data}))
}

#[cfg(test)]
#[path = "ops_status_sync_tests.rs"]
mod tests;
