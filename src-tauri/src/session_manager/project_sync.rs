use super::{team_accounts, SessionManager};
use crate::storage::{CloudSyncProvider, WebDavConfig};
use crate::sync_bundle::{decrypt_sync_event_json, encrypt_sync_event_json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Project {
  id: String,
  title: String,
  goal: String,
  groups: Vec<String>,
  orders: Vec<String>,
  updated: u64,
  archived: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Projects {
  projects: Vec<Project>,
  dependencies: Vec<(String, String)>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
  revision: u64,
  channel: String,
  data: Projects,
}

impl Projects {
  fn validate(&self) -> Result<(), String> {
    let invalid = || "项目格式、归属或依赖关系无效，已保留原数据".to_string();
    let valid_id = |v: &String| !v.trim().is_empty() && v.len() <= 256;
    let mut ids = HashSet::new();
    let mut membership = HashMap::new();
    for p in &self.projects {
      if !valid_id(&p.id)
        || !ids.insert(&p.id)
        || p.title.trim().is_empty()
        || p.title.chars().count() > 60
        || p.goal.chars().count() > 180
        || !p.groups.iter().chain(&p.orders).all(valid_id)
      {
        return Err(invalid());
      }
      if !p.archived {
        for id in &p.orders {
          if membership.insert(id, &p.id).is_some() {
            return Err("同一工单被多个在用项目领取，已保留原数据".to_string());
          }
        }
      }
    }
    let mut links = HashMap::new();
    for (a, b) in &self.dependencies {
      if !membership.contains_key(a)
        || membership.get(a) != membership.get(b)
        || links.insert(a, b).is_some()
      {
        return Err(invalid());
      }
    }
    let mut verified = HashSet::new();
    for start in links.keys() {
      let mut seen = HashSet::new();
      let mut next = *start;
      while let Some(parent) = links.get(next) {
        if verified.contains(next) {
          break;
        }
        if !seen.insert(next) {
          return Err(invalid());
        }
        next = *parent;
      }
      verified.extend(seen);
    }
    Ok(())
  }
}

impl SessionManager {
  async fn project_identity(&self, owner: &str) -> Result<(String, WebDavConfig), String> {
    let inner = self.inner.lock().await;
    let scope = if inner.store.settings.team_mode_enabled {
      format!("team:{}", team_accounts::actor_username(&inner))
    } else {
      "single".to_string()
    };
    if !team_accounts::locked_actor(&inner).can_administer() || owner != scope {
      return Err("管理员身份已变化，已停止项目同步".into());
    }
    Ok((
      team_accounts::locked_actor_key(&inner),
      inner.store.settings.webdav.clone(),
    ))
  }

  pub(crate) async fn sync_prism_projects(
    &self,
    owner: &str,
    upload: Option<Upload>,
  ) -> Result<Value, String> {
    let identity = self.project_identity(owner).await?;
    let res = exchange(&identity.1, owner, upload).await?;
    let current = self.project_identity(owner).await?;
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

// Only allow project descriptors and opaque group/order references. Never
// send an AccountsStoreFile, chat transcript, local maintenance or draft.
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
  let profile = format!("{:x}", Sha256::digest(owner.as_bytes()));
  let url = format!("{base}/v1/projects/{profile}");
  let client = crate::platform::new_reqwest_client_builder()
    .redirect(reqwest::redirect::Policy::none())
    .timeout(Duration::from_secs(20))
    .build()
    .map_err(|_| "初始化项目同步连接失败")?;
  let key = |channel: &str, revision: u64| format!("prism-projects-v1:{channel}:{revision}");
  let mut expected = None;
  let request = if let Some(v) = upload {
    if v.channel.len() != 64 || v.revision >= 9_007_199_254_740_991 {
      return Err("无效的同步工作区".into());
    }
    v.data.validate()?;
    let body = encrypt_sync_event_json(
      &v.data,
      &cfg.sync_passphrase,
      &key(&v.channel, v.revision + 1),
    )?;
    if body.len() > 1024 * 1024 {
      return Err("项目索引超过 1 MB，未同步".into());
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
    .map_err(|_| "项目同步连接中断，请重新核对版本")?;
  match resp.status().as_u16() {
    200 => {}
    401 | 403 => return Err("请核对自建服务管理员登录".into()),
    404 | 405 => return Err("自建服务未启用 2.0 项目同步，原数据保留".into()),
    409 => return Err("另一台设备已更新，请重新同步，未覆盖对方改动".into()),
    code => return Err(format!("项目同步失败（HTTP {code}）")),
  }
  let bad = "项目回执无效，未更新本机";
  let reply = resp.json::<Value>().await.map_err(|_| bad)?;
  let rev = reply["revision"]
    .as_u64()
    .filter(|r| *r <= 9_007_199_254_740_991)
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
    Projects {
      projects: vec![],
      dependencies: vec![],
    }
  } else {
    let ct = reply["ciphertext"]
      .as_str()
      .filter(|s| s.len() <= 1024 * 1024)
      .ok_or(bad)?;
    let v: Projects = decrypt_sync_event_json(ct, &cfg.sync_passphrase, &key(ch, rev))?;
    v.validate()?;
    v
  };
  Ok(json!({"revision":rev,"channel":ch,"data":data}))
}

#[cfg(test)]
#[path = "project_sync_tests.rs"]
mod tests;
