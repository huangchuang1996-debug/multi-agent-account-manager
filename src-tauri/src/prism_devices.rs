//! Desktop connectors. Inspecting availability never starts an agent, ADB or a model.
use crate::{require_manager_webview, SessionManager};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
  path::{Path, PathBuf},
  process::{Command, Stdio},
  sync::{Arc, LazyLock, Mutex},
  time::{Duration, Instant},
};

const IPHONE: &str = "/System/Applications/iPhone Mirroring.app";
const BINARIES: &[&str] = &[
  "adb",
  "scrcpy",
  "dreamina",
  "dreamina-canvas",
  "libtv",
  "lark-cli",
];

fn binary(name: &str) -> Option<PathBuf> {
  if !BINARIES.contains(&name) {
    return None;
  }
  let filename = format!("{name}{}", std::env::consts::EXE_SUFFIX);
  let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
  #[cfg(unix)]
  {
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    if let Some(home) = std::env::var_os("HOME") {
      let home = PathBuf::from(home);
      dirs.extend([
        home.join(".local/bin"),
        home.join("Library/Android/sdk/platform-tools"),
        home.join("Android/Sdk/platform-tools"),
      ]);
    }
  }
  #[cfg(windows)]
  if let Some(base) = std::env::var_os("LOCALAPPDATA") {
    dirs.push(PathBuf::from(base).join("Android/Sdk/platform-tools"));
  }
  dirs
    .into_iter()
    .filter(|p| p.is_absolute())
    .map(|p| p.join(&filename))
    .find(|p| {
      if !p.is_file() {
        return false;
      }
      #[cfg(unix)]
      {
        use std::os::unix::fs::PermissionsExt;
        p.metadata().is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
      }
      #[cfg(not(unix))]
      {
        true
      }
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeviceStatus {
  platform: &'static str,
  iphone: bool,
  grok: bool,
  binaries: Vec<&'static str>,
  phones: Option<Vec<Phone>>,
  template_paths: std::collections::BTreeMap<&'static str, PathBuf>,
  notice: String,
}

#[derive(Debug, Serialize)]
struct Phone {
  id: String,
  model: String,
  state: &'static str,
  #[serde(skip)]
  serial: String,
}

// Never return USB serial numbers or Wi-Fi addresses to JS, even as error text.
static SALT: LazyLock<uuid::Uuid> = LazyLock::new(uuid::Uuid::new_v4);

fn parse_phones(list: &str) -> Vec<Phone> {
  let mut result = Vec::new();
  for line in list
    .lines()
    .skip_while(|l| !l.starts_with("List of devices attached"))
    .skip(1)
  {
    let mut fields = line.split_whitespace();
    let (Some(serial), Some(status)) = (fields.next(), fields.next()) else {
      continue;
    };
    if serial.starts_with('-')
      || serial.len() > 255
      || !serial
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_-.:[]%".contains(&b))
    {
      continue;
    }
    let state = match status {
      "device" => "ready",
      "unauthorized" => "authorize",
      "offline" => "offline",
      _ => "other",
    };
    let mut hash = Sha256::new();
    hash.update(SALT.as_bytes());
    hash.update(serial.as_bytes());
    let id = format!("{:x}", hash.finalize());
    let model = fields
      .find_map(|s| s.strip_prefix("model:"))
      .filter(|s| {
        s.len() <= 64
          && s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
      })
      .unwrap_or("Android")
      .replace('_', " ");
    result.push(Phone {
      id,
      model,
      state,
      serial: serial.into(),
    });
  }
  result
}

fn process(bin: &Path) -> Command {
  let mut cmd = Command::new(bin);
  cmd
    .env_clear()
    .stdin(Stdio::null())
    .stderr(Stdio::null())
    .stdout(Stdio::null());
  for key in [
    "HOME",
    "USERPROFILE",
    "PATH",
    "SystemRoot",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "USER",
  ] {
    if let Some(v) = std::env::var_os(key) {
      cmd.env(key, v);
    }
  }
  cmd
}

fn scan(adb: &Path) -> Result<Vec<Phone>, String> {
  const ERROR: &str = "未能读取本机安卓设备，请检查平台工具和 USB 授权。";
  let mut child = process(adb)
    .args(["devices", "-l"])
    .stdout(Stdio::piped())
    .spawn()
    .map_err(|_| ERROR)?;
  let started = Instant::now();
  loop {
    match child.try_wait() {
      Ok(Some(_)) => break,
      Ok(None) if started.elapsed() < Duration::from_secs(8) => std::thread::sleep(Duration::from_millis(60)),
      _ => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(ERROR.into());
      }
    }
  }
  let output = child.wait_with_output().map_err(|_| ERROR)?;
  if !output.status.success() {
    return Err(ERROR.into());
  }
  let list = String::from_utf8_lossy(&output.stdout);
  if !list.contains("List of devices attached") {
    return Err(ERROR.into());
  }
  Ok(parse_phones(&list))
}

fn selected(phones: &[Phone], id: Option<&str>) -> Result<String, String> {
  let mut matches = phones.iter().filter(|p| Some(p.id.as_str()) == id);
  match (matches.next(), matches.next()) {
    (Some(phone), None) if phone.state == "ready" => Ok(phone.serial.clone()),
    _ => Err("这台设备已断开、未授权或标识冲突，请重新检测。".into()),
  }
}

static DEVICE_LEASES: LazyLock<Mutex<std::collections::BTreeMap<String, DeviceLease>>> =
  LazyLock::new(|| Mutex::new(std::collections::BTreeMap::new()));

fn local(action: &str, id: Option<&str>) -> Result<DeviceStatus, String> {
  local_with_holder(action, id, None)
}

fn local_with_holder(action: &str, id: Option<&str>, holder: Option<&str>) -> Result<DeviceStatus, String> {
  let mut status = DeviceStatus {
    platform: std::env::consts::OS,
    iphone: cfg!(target_os = "macos") && Path::new(IPHONE).is_dir(),
    grok: grok_config().is_some(),
    binaries: BINARIES.iter().copied().filter(|b| binary(b).is_some()).collect(),
    phones: None,
    template_paths: Default::default(),
    notice: String::new(),
  };
  match action {
    "claim" | "release" | "reclaim" => {
      let device_id = id.unwrap_or("").trim();
      let holder = holder.unwrap_or("").trim();
      if device_id.is_empty() || holder.is_empty() {
        return Err("设备或领取人缺失".into());
      }
      let mut leases = DEVICE_LEASES.lock().map_err(|_| "设备领取登记不可用。")?;
      let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
      if action == "claim" {
        match claim_device_lease(leases.get(device_id), device_id, device_id, holder, now, 30_000, true, false) {
          DeviceClaimResult::Granted(lease) => {
            leases.insert(device_id.to_string(), lease);
            status.notice = format!("已领取设备 {device_id}");
          }
          DeviceClaimResult::Rejected(reason) => return Err(reason.into()),
        }
      } else if action == "reclaim" {
        reclaim_device_lease(leases.get(device_id), now, device_id, true, false).map_err(|e| e.to_string())?;
        status.notice = "领取仍有效".into();
      } else {
        if leases.get(device_id).is_some_and(|lease| lease.holder != holder) {
          return Err("非持有人不能收回设备".into());
        }
        leases.remove(device_id);
        status.notice = format!("已收回设备 {device_id}");
      }
    }
    "status" => (),
    "templates" => {
      for name in ["dreamina-canvas", "lark-cli"] {
        if let Some(path) = binary(name).filter(|p| p.to_str().is_some()) {
          status.template_paths.insert(name, path);
        }
      }
    }
    "scan" | "mirror" => {
      let adb = binary("adb").ok_or("需要先安装安卓平台工具。")?;
      let phones = scan(&adb)?;
      if action == "mirror" {
        let serial = selected(&phones, id)?;
        let bin = binary("scrcpy").ok_or("需要先安装 scrcpy。")?;
        let mut child = process(&bin)
          .env("ADB", adb)
          .args(["-s", &serial, "--no-clipboard-autosync", "--no-audio"])
          .spawn()
          .map_err(|_| "无法启动安卓镜像。")?;
        std::thread::sleep(Duration::from_millis(400));
        if !matches!(child.try_wait(), Ok(None)) {
          return Err("镜像已退出，请检查设备授权和 scrcpy 版本。".into());
        }
        std::thread::spawn(move || {
          let _ = child.wait();
        });
        status.notice = "已启动镜像程序，请在窗口确认画面。关闭该窗口可结束操控。".into();
      }
      status.phones = Some(phones);
    }
    "iphone" if status.iphone => {
      let mut child = process(Path::new("/usr/bin/open"))
        .arg(IPHONE)
        .spawn()
        .map_err(|_| "无法打开 iPhone 镜像。")?;
      std::thread::spawn(move || {
        let _ = child.wait();
      });
      status.notice = "已请求打开 iPhone 镜像，请在系统窗口完成连接。".into();
    }
    _ => return Err("当前设备不支持此操作。".into()),
  }
  Ok(status)
}

fn official(raw: &str) -> bool {
  let Ok(u) = url::Url::parse(raw) else {
    return false;
  };
  let Some(host) = u.domain() else {
    return false;
  };
  u.scheme() == "https"
    && u.port().is_none()
    && u.username().is_empty()
    && u.password().is_none()
    && u.fragment().is_none()
    && u.path() != "/"
    && (host == "grok.com" || host.ends_with(".grok.com") || host == "x.ai" || host.ends_with(".x.ai"))
}

fn grok_config() -> Option<(String, String)> {
  let url = std::env::var("PRISM_GROK_BOT_WEBHOOK_URL").ok()?;
  let key = std::env::var("PRISM_GROK_BOT_WEBHOOK_KEY").ok()?;
  (official(&url) && !key.trim().is_empty()).then_some((url, key))
}

// One explicit submission, no automatic retries or transfer of chat history / account data.
async fn trigger(task: &str) -> Result<String, String> {
  let (url, key) = grok_config().ok_or("请先配置 Grok Bot 的官方例程地址及密钥。")?;
  let task = task.trim();
  if task.is_empty() || task.chars().count() > 2000 {
    return Err("请填写 1 至 2000 字的任务。".into());
  }
  let id = uuid::Uuid::new_v4().to_string();
  crate::prism_team::ensure_outbound_host_allowed(&url)
    .await
    .map_err(|_| "无法连接例程地址。")?;
  let client = reqwest::Client::builder()
    .redirect(reqwest::redirect::Policy::none())
    .retry(reqwest::retry::never())
    .timeout(Duration::from_secs(15))
    .build()
    .map_err(|_| "无法初始化安全连接。")?;
  let response = client
    .post(url)
    .bearer_auth(key)
    .json(&serde_json::json!({"task":task,"requestId":id}))
    .send()
    .await
    .map_err(|_| format!("提交状态未知，请先核对例程记录，避免重发。任务号 {id}"))?;
  if response.status().as_u16() == 200 {
    Ok(format!("例程已接收请求。请核对实际运行与结果。任务号 {id}"))
  } else {
    Err(format!(
      "例程返回 {}，请先核对记录。任务号 {id}",
      response.status().as_u16()
    ))
  }
}

#[tauri::command]
pub(crate) async fn prism_devices(
  mgr: tauri::State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  action: String,
  device: Option<String>,
  task: Option<String>,
) -> Result<DeviceStatus, String> {
  mgr.require_team_command("prism_devices").await?;
  require_manager_webview(&webview)?;
  let receipt = if action == "grok" {
    Some(trigger(task.as_deref().unwrap_or_default()).await?)
  } else {
    None
  };
  let mut status = tokio::task::spawn_blocking(move || {
    local_with_holder(
      if action == "grok" { "status" } else { &action },
      device.as_deref(),
      task.as_deref(),
    )
  })
  .await
  .map_err(|_| "设备操作中断。")??;
  if let Some(notice) = receipt {
    status.notice = notice;
  }
  Ok(status)
}

// E01 in-memory device lease. Claiming never starts ADB, mirroring or capture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceLease {
  pub device_id: String,
  pub serial: String,
  pub holder: String,
  pub claimed_at_ms: u64,
  pub expires_at_ms: u64,
  pub connected: bool,
  pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceClaimResult {
  Granted(DeviceLease),
  Rejected(&'static str),
}

pub fn claim_device_lease(
  current: Option<&DeviceLease>,
  device_id: &str,
  serial: &str,
  holder: &str,
  now_ms: u64,
  ttl_ms: u64,
  connected: bool,
  locked: bool,
) -> DeviceClaimResult {
  if device_id.trim().is_empty() || serial.trim().is_empty() || holder.trim().is_empty() {
    return DeviceClaimResult::Rejected("设备或领取人缺失");
  }
  if !connected {
    return DeviceClaimResult::Rejected("设备已拔线，不能领取");
  }
  if locked {
    return DeviceClaimResult::Rejected("设备锁屏，不能领取");
  }
  if ttl_ms == 0 {
    return DeviceClaimResult::Rejected("领取时限无效");
  }
  if let Some(lease) = current {
    if lease_still_valid(lease, now_ms, serial, connected, locked) && lease.holder != holder {
      return DeviceClaimResult::Rejected("双人争用仅一人得权");
    }
  }
  DeviceClaimResult::Granted(DeviceLease {
    device_id: device_id.into(),
    serial: serial.into(),
    holder: holder.into(),
    claimed_at_ms: now_ms,
    expires_at_ms: now_ms.saturating_add(ttl_ms),
    connected: true,
    locked: false,
  })
}

pub fn lease_still_valid(
  lease: &DeviceLease,
  now_ms: u64,
  serial: &str,
  connected: bool,
  locked: bool,
) -> bool {
  connected && lease.connected && !locked && !lease.locked && serial == lease.serial && now_ms < lease.expires_at_ms
}

pub fn reclaim_device_lease(
  lease: Option<&DeviceLease>,
  now_ms: u64,
  serial: &str,
  connected: bool,
  locked: bool,
) -> Result<(), &'static str> {
  let Some(lease) = lease else {
    return Ok(());
  };
  if !connected {
    return Err("拔线后领取失效");
  }
  if locked {
    return Err("锁屏后领取失效");
  }
  if serial != lease.serial {
    return Err("设备更换后领取失效");
  }
  if now_ms >= lease.expires_at_ms {
    return Err("超时后领取失效");
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn serial_is_private_and_authorization_is_rechecked() {
    let phones = parse_phones("List of devices attached\nprivate-serial device product:test model:Test_Phone\n192.0.2.1:5555 unauthorized\nexample offline\n--arg device\n");
    assert_eq!(phones.len(), 3);
    let json = serde_json::to_string(&phones).unwrap();
    assert!(!json.contains("private-serial") && !json.contains("192.0.2.1"));
    assert_eq!(selected(&phones, Some(&phones[0].id)).unwrap(), "private-serial");
    for id in [
      None,
      Some("private-serial"),
      Some(phones[1].id.as_str()),
      Some(phones[2].id.as_str()),
    ] {
      assert!(selected(&phones, id).is_err());
    }
    assert!(selected(
      &parse_phones("List of devices attached\nprivate-serial offline"),
      Some(&phones[0].id)
    )
    .is_err());
  }
  #[test]
  fn grok_https_only_and_no_foreign_hosts() {
    assert!(official("https://bot.grok.com/task"));
    for u in [
      "http://bot.grok.com/task",
      "https://grok.com.example.org/task",
      "https://example.org/task",
      "https://127.0.0.1/task",
      "https://u@grok.com/task",
      "https://x.ai/",
    ] {
      assert!(!official(u));
    }
    assert!(binary("../fake").is_none());
    assert!(local("unknown", None).is_err());
  }
  #[test]
  fn exclusive_claim_and_invalidating_events() {
    let first = claim_device_lease(None, "phone-a", "SER-A", "alice", 1_000, 5_000, true, false);
    let DeviceClaimResult::Granted(lease) = first else { panic!("first claim") };
    match claim_device_lease(Some(&lease), "phone-a", "SER-A", "bob", 1_100, 5_000, true, false) {
      DeviceClaimResult::Rejected(reason) => assert_eq!(reason, "双人争用仅一人得权"),
      DeviceClaimResult::Granted(_) => panic!("second holder must lose"),
    }
    assert_eq!(reclaim_device_lease(Some(&lease), 6_000, "SER-A", true, false), Err("超时后领取失效"));
    assert_eq!(reclaim_device_lease(Some(&lease), 1_100, "SER-A", false, false), Err("拔线后领取失效"));
    assert_eq!(reclaim_device_lease(Some(&lease), 1_100, "SER-A", true, true), Err("锁屏后领取失效"));
    assert_eq!(reclaim_device_lease(Some(&lease), 1_100, "SER-B", true, false), Err("设备更换后领取失效"));
  }
}
