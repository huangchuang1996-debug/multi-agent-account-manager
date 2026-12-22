use super::{team_accounts, SessionManager};
use crate::storage::{CloudSyncProvider, WebDavConfig};
use crate::sync_bundle::{decrypt_sync_event_json, encrypt_sync_event_json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::time::Duration;

const MAX_SAFE_JS_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_PROBE_SESSIONS: usize = 20;
const MAX_PROBE_OBSERVATIONS: usize = 64;
const REAL_LINK_PROFILE_SCOPE: &str = "prism-real-link-probe-v2";
const REAL_LINK_PROBE_SCHEMA: &str = "prism-real-link-probe-v2";
const REAL_LINK_PROBE_STORE_ID: &str = "isolated-real-link-probe";

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeCategory {
  count: u64,
  newest_at_ms: u64,
  digest: String,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeCategories {
  task: ProbeCategory,
  message_receipt: ProbeCategory,
  approval: ProbeCategory,
  file_index: ProbeCategory,
  member_status: ProbeCategory,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeObservation {
  device_id: String,
  endpoint: String,
  generation: u64,
  first_seen_at_ms: u64,
  latency_ms: u64,
  categories: ProbeCategories,
}

#[derive(Deserialize, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ProbeSessionState {
  Open,
  Claimed,
  Revoked,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeFact {
  device_id: String,
  at_ms: u64,
  generation: u64,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeSession {
  session_id: String,
  task_id: String,
  store_id: String,
  generation: u64,
  state: ProbeSessionState,
  created_by_device_id: String,
  created_at_ms: u64,
  updated_at_ms: u64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  claim: Option<ProbeFact>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  revoke: Option<ProbeFact>,
  observations: Vec<ProbeObservation>,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RealLinkProbeBoard {
  schema: String,
  updated_at_ms: u64,
  sessions: Vec<ProbeSession>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
  revision: u64,
  channel: String,
  data: RealLinkProbeBoard,
}

fn valid_id(value: &str, min: usize, max: usize) -> bool {
  let len = value.len();
  len >= min
    && len <= max
    && value
      .bytes()
      .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_digest(value: &str) -> bool {
  (16..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_endpoint(value: &str) -> bool {
  matches!(value, "macos" | "windows" | "iosNative" | "androidNative" | "feishu")
}

fn valid_ms(value: u64) -> bool {
  value <= MAX_SAFE_JS_INTEGER
}

impl ProbeCategory {
  fn validate(&self) -> bool {
    self.count <= 1_000_000 && valid_ms(self.newest_at_ms) && valid_digest(&self.digest)
  }
}

impl ProbeCategories {
  fn validate(&self) -> bool {
    self.task.validate()
      && self.message_receipt.validate()
      && self.approval.validate()
      && self.file_index.validate()
      && self.member_status.validate()
  }
}

impl ProbeFact {
  fn validate(&self) -> bool {
    valid_id(&self.device_id, 3, 128)
      && valid_ms(self.at_ms)
      && self.at_ms > 0
      && self.generation > 0
      && valid_ms(self.generation)
  }
}

impl ProbeSession {
  fn validate(&self) -> Result<(), String> {
    let invalid = || "联测会话格式、代次或状态无效，已保留原数据".to_string();
    if !valid_id(&self.session_id, 6, 128)
      || !valid_id(&self.task_id, 6, 133)
      || self.store_id != REAL_LINK_PROBE_STORE_ID
      || self.generation == 0
      || !valid_ms(self.generation)
      || !valid_id(&self.created_by_device_id, 3, 128)
      || self.created_at_ms == 0
      || self.updated_at_ms == 0
      || !valid_ms(self.created_at_ms)
      || !valid_ms(self.updated_at_ms)
      || self.observations.len() > MAX_PROBE_OBSERVATIONS
    {
      return Err(invalid());
    }
    match self.state {
      ProbeSessionState::Open if self.claim.is_some() => return Err(invalid()),
      ProbeSessionState::Claimed if self.claim.is_none() => return Err(invalid()),
      ProbeSessionState::Revoked if self.revoke.is_none() => return Err(invalid()),
      _ => {}
    }
    if self.claim.as_ref().is_some_and(|fact| !fact.validate())
      || self.revoke.as_ref().is_some_and(|fact| !fact.validate())
    {
      return Err(invalid());
    }
    let mut observations = HashSet::new();
    for observation in &self.observations {
      if !valid_id(&observation.device_id, 3, 128)
        || !valid_endpoint(&observation.endpoint)
        || observation.generation == 0
        || !valid_ms(observation.generation)
        || observation.first_seen_at_ms == 0
        || !valid_ms(observation.first_seen_at_ms)
        || !valid_ms(observation.latency_ms)
        || !observation.categories.validate()
        || !observations.insert((observation.device_id.as_str(), observation.generation))
      {
        return Err(invalid());
      }
    }
    Ok(())
  }
}

impl RealLinkProbeBoard {
  fn validate(&self) -> Result<(), String> {
    let invalid = || "联测板格式、重复会话或隔离范围无效，已保留原数据".to_string();
    if self.schema != REAL_LINK_PROBE_SCHEMA
      || !valid_ms(self.updated_at_ms)
      || self.sessions.len() > MAX_PROBE_SESSIONS
    {
      return Err(invalid());
    }
    let mut ids = HashSet::new();
    for session in &self.sessions {
      session.validate().map_err(|_| invalid())?;
      if !ids.insert(session.session_id.as_str()) {
        return Err(invalid());
      }
    }
    Ok(())
  }
}

impl SessionManager {
  async fn real_link_probe_identity(&self, owner: &str) -> Result<(String, WebDavConfig), String> {
    let inner = self.inner.lock().await;
    let scope = if inner.store.settings.team_mode_enabled {
      format!("team:{}", team_accounts::actor_username(&inner))
    } else {
      "single".to_string()
    };
    if !team_accounts::locked_actor(&inner).can_administer() || owner != scope {
      return Err("管理员身份已变化，已停止多端实链联测".into());
    }
    Ok((
      team_accounts::locked_actor_key(&inner),
      inner.store.settings.webdav.clone(),
    ))
  }

  pub(crate) async fn sync_prism_real_link_probe(
    &self,
    owner: &str,
    upload: Option<Upload>,
  ) -> Result<Value, String> {
    let identity = self.real_link_probe_identity(owner).await?;
    let res = exchange(&identity.1, owner, upload).await?;
    let current = self.real_link_probe_identity(owner).await?;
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

// This lane uses the same opaque encrypted CAS shelf as project/ops-status sync,
// but with a separate profile namespace. The server stores ciphertext only and
// cannot inspect the probe schema; the desktop schema above is the fail-closed
// boundary that prevents free text, credentials, or real store data entering it.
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
  let scoped_owner = format!("{REAL_LINK_PROFILE_SCOPE}\0{owner}");
  let profile = format!("{:x}", Sha256::digest(scoped_owner.as_bytes()));
  let url = format!("{base}/v1/projects/{profile}");
  let client = crate::platform::new_reqwest_client_builder()
    .redirect(reqwest::redirect::Policy::none())
    .timeout(Duration::from_secs(20))
    .build()
    .map_err(|_| "初始化多端实链联测连接失败")?;
  let key = |channel: &str, revision: u64| format!("prism-real-link-probe-v2:{channel}:{revision}");
  let mut expected = None;
  let request = if let Some(v) = upload {
    if v.channel.len() != 64 || v.revision >= MAX_SAFE_JS_INTEGER {
      return Err("无效的联测工作区".into());
    }
    v.data.validate()?;
    let body = encrypt_sync_event_json(
      &v.data,
      &cfg.sync_passphrase,
      &key(&v.channel, v.revision + 1),
    )?;
    if body.len() > 1024 * 1024 {
      return Err("多端实链联测数据超过 1 MB，未同步".into());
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
    .map_err(|_| "多端实链联测连接中断，请重新核对版本")?;
  match resp.status().as_u16() {
    200 => {}
    401 | 403 => return Err("请核对自建服务管理员登录".into()),
    404 | 405 => return Err("自建服务未启用 2.0 加密 CAS 同步存储，原数据保留".into()),
    409 => return Err("另一台设备已更新，请重新同步，未覆盖对方改动".into()),
    code => return Err(format!("多端实链联测同步失败（HTTP {code}）")),
  }
  let bad = "多端实链联测回执无效，未更新本机";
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
    RealLinkProbeBoard {
      schema: REAL_LINK_PROBE_SCHEMA.to_string(),
      updated_at_ms: 0,
      sessions: vec![],
    }
  } else {
    let ct = reply["ciphertext"]
      .as_str()
      .filter(|s| s.len() <= 1024 * 1024)
      .ok_or(bad)?;
    let v: RealLinkProbeBoard = decrypt_sync_event_json(ct, &cfg.sync_passphrase, &key(ch, rev))?;
    v.validate()?;
    v
  };
  Ok(json!({"revision":rev,"channel":ch,"data":data}))
}
