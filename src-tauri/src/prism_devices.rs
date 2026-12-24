//! Desktop connectors. Inspecting availability never starts an agent, ADB or a model.
use crate::{require_manager_webview, SessionManager};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
  path::{Path, PathBuf},
  process::{Child, Command, Stdio},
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
  phone_observation: Option<PhoneObservation>,
  g07_projection: Option<G07ProjectionView>,
  host_name: Option<String>,
}

#[derive(Debug, Serialize)]
struct Phone {
  id: String,
  model: String,
  state: &'static str,
  #[serde(skip)]
  serial: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PhoneObservation {
  device_id: String,
  connected: bool,
  locked: Option<bool>,
  display_on: Option<bool>,
  foreground_package: Option<String>,
  foreground_kind: Option<String>,
  observed_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct G07ProjectionView {
  role: &'static str,
  device_id: String,
  running: bool,
  panel_off_method: Option<&'static str>,
  started_at_ms: Option<u64>,
  control_running: bool,
  // 只看（Lenovo）投映运行在远端主机，本机没有其进程观测通道；
  // 硬编码 true/false 都是伪造，None 显式表示未知。帧级观测在会话层处理。
  view_only_running: Option<bool>,
  viewer_control: bool,
  view_only_parameters: Vec<&'static str>,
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

fn now_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn host_name() -> Option<String> {
  std::env::var("COMPUTERNAME")
    .or_else(|_| std::env::var("HOSTNAME"))
    .ok()
    .map(|v| v.trim().to_string())
    .filter(|v| !v.is_empty() && v.len() <= 64 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)))
}

fn wait_child_output(mut child: Child, timeout: Duration, error: &'static str) -> Result<std::process::Output, String> {
  let started = Instant::now();
  loop {
    match child.try_wait() {
      Ok(Some(_)) => break,
      Ok(None) if started.elapsed() < timeout => std::thread::sleep(Duration::from_millis(50)),
      _ => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error.into());
      }
    }
  }
  child.wait_with_output().map_err(|_| error.into())
}

fn adb_shell_capture(adb: &Path, serial: &str, args: &[&str]) -> Result<String, String> {
  const ERROR: &str = "未能读取已授权安卓系统状态。";
  let mut command = process(adb);
  command.arg("-s").arg(serial).arg("shell");
  for arg in args {
    command.arg(arg);
  }
  let child = command
    .stdout(Stdio::piped())
    .spawn()
    .map_err(|_| ERROR)?;
  let output = wait_child_output(child, Duration::from_secs(5), ERROR)?;
  if !output.status.success() {
    return Err(ERROR.into());
  }
  Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn parse_on_off(text: &str) -> Option<bool> {
  for line in text.lines() {
    let lower = line.trim().to_ascii_lowercase();
    for key in ["mscreenstate=", "display state=", "display_power_state="] {
      if let Some(pos) = lower.find(key) {
        let tail = lower[pos + key.len()..].trim_start();
        if tail.starts_with("on") {
          return Some(true);
        }
        if tail.starts_with("off") || tail.starts_with("doze") {
          return Some(false);
        }
      }
    }
  }
  None
}

fn parse_lock_state(text: &str) -> Option<bool> {
  let mut authoritative_false = false;
  for line in text.lines() {
    let lower = line.to_ascii_lowercase();
    if lower.contains("mdreaminglockscreen=true") {
      return Some(true);
    }
    for key in ["mshowinglockscreen=", "keyguardshowing=", "mkeyguardshowing="] {
      if let Some(pos) = lower.find(key) {
        let tail = lower[pos + key.len()..].trim_start();
        if tail.starts_with("true") {
          return Some(true);
        }
        if tail.starts_with("false") {
          authoritative_false = true;
        }
      }
    }
  }
  authoritative_false.then_some(false)
}

fn valid_package(package: &str) -> bool {
  package.len() >= 3
    && package.len() <= 128
    && package.contains('.')
    && package.bytes().all(|b| b.is_ascii_alphanumeric() || b"._".contains(&b))
}

fn package_before_slash(text: &str) -> Option<String> {
  for token in text.split(|c: char| c.is_whitespace() || c == '{' || c == '}' || c == '(' || c == ')') {
    let Some((raw, _)) = token.split_once('/') else {
      continue;
    };
    let package = raw.rsplit(|c| c == '=' || c == ':' || c == ',').next().unwrap_or(raw);
    if valid_package(package) {
      return Some(package.to_string());
    }
  }
  None
}

fn parse_foreground_package(text: &str) -> Option<String> {
  text
    .lines()
    .filter(|line| line.contains("mCurrentFocus") || line.contains("topResumedActivity") || line.contains("mResumedActivity"))
    .find_map(package_before_slash)
}

fn launcher_package(adb: &Path, serial: &str) -> Option<String> {
  let output = adb_shell_capture(
    adb,
    serial,
    [
      "cmd",
      "package",
      "resolve-activity",
      "--brief",
      "-a",
      "android.intent.action.MAIN",
      "-c",
      "android.intent.category.HOME",
    ]
    .as_slice(),
  )
  .ok()?;
  output.lines().rev().find_map(package_before_slash)
}

fn observe_phone(adb: &Path, serial: &str, device_id: &str) -> PhoneObservation {
  let window = adb_shell_capture(adb, serial, ["dumpsys", "window"].as_slice()).ok();
  let display = adb_shell_capture(adb, serial, ["dumpsys", "display"].as_slice()).ok();
  let activity = adb_shell_capture(adb, serial, ["dumpsys", "activity", "activities"].as_slice()).ok();
  let foreground_package = activity.as_deref().and_then(parse_foreground_package);
  let home = launcher_package(adb, serial);
  let foreground_kind = foreground_package.as_deref().map(|package| {
    if Some(package) == home.as_deref() {
      "launcher".to_string()
    } else if G07_PUBLIC_PACKAGES.contains(&package) {
      "public-business".to_string()
    } else {
      "other".to_string()
    }
  });
  PhoneObservation {
    device_id: device_id.to_string(),
    connected: window.is_some() || display.is_some() || activity.is_some(),
    locked: window.as_deref().and_then(parse_lock_state),
    display_on: display.as_deref().and_then(parse_on_off),
    foreground_package,
    foreground_kind,
    observed_at_ms: now_ms(),
  }
}

fn is_huawei_mate50_rs(model: &str) -> bool {
  let normalized: String = model
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .map(|c| c.to_ascii_lowercase())
    .collect();
  if !normalized.contains("mate50rs") {
    return false;
  }
  let rest = normalized.replacen("mate50rs", "", 1);
  matches!(
    rest.as_str(),
    "" | "huawei" | "porsche" | "porschedesign" | "huaweiporsche" | "huaweiporschedesign" | "porschehuawei" | "porschedesignhuawei"
  )
}

const G07_PUBLIC_PACKAGES: &[&str] = &[
  "com.dianping.v1",
  "com.sankuai.meituan",
  "com.ss.android.ugc.aweme",
  "com.xingin.xhs",
];
const G07_SCRCPY_PANEL_OFF: &[&str] = &["--turn-screen-off", "--no-power-on"];
const G07_SCRCPY_VIEW_ONLY: &[&str] = &["--no-control"];

struct G07ProjectionProcess {
  child: Child,
  started_at_ms: u64,
}

static G07_PROJECTIONS: LazyLock<Mutex<std::collections::BTreeMap<String, G07ProjectionProcess>>> =
  LazyLock::new(|| Mutex::new(std::collections::BTreeMap::new()));

fn g07_projection_running(child: &mut Child) -> bool {
  matches!(child.try_wait(), Ok(None))
}

fn g07_projection_model(device_id: &str, running: bool, started_at_ms: Option<u64>) -> G07ProjectionView {
  G07ProjectionView {
    role: "084-controller",
    device_id: device_id.to_string(),
    running,
    panel_off_method: running.then_some("scrcpy-turn-screen-off"),
    started_at_ms,
    control_running: running,
    // C24-G01: keep None. Dual-end frames are bound in the session layer from
    // the authorized observation source; local controller process is not proof.
    view_only_running: None,
    viewer_control: false,
    view_only_parameters: G07_SCRCPY_VIEW_ONLY.to_vec(),
  }
}

fn g07_projection_view(device_id: &str) -> Option<G07ProjectionView> {
  let key = format!("{device_id}:controller");
  let mut projections = G07_PROJECTIONS.lock().ok()?;
  let mut remove_dead = false;
  let mut running = false;
  let mut started_at_ms = None;
  if let Some(entry) = projections.get_mut(&key) {
    running = g07_projection_running(&mut entry.child);
    started_at_ms = running.then_some(entry.started_at_ms);
    remove_dead = !running;
  }
  if remove_dead {
    projections.remove(&key);
  }
  running.then(|| g07_projection_model(device_id, true, started_at_ms))
}

fn stop_g07_projections(device_id: &str) -> Result<bool, String> {
  let prefix = format!("{device_id}:");
  let mut projections = G07_PROJECTIONS.lock().map_err(|_| "本任务投映登记不可用。")?;
  let keys: Vec<String> = projections.keys().filter(|key| key.starts_with(&prefix)).cloned().collect();
  let mut stopped = false;
  for key in keys {
    if let Some(mut entry) = projections.remove(&key) {
      let _ = entry.child.kill();
      let _ = entry.child.wait();
      stopped = true;
    }
  }
  Ok(stopped)
}

fn spawn_g07_controller(scrcpy: &Path, adb: &Path, serial: &str) -> Result<Child, String> {
  let mut command = process(scrcpy);
  command
    .env("ADB", adb)
    .arg("-s")
    .arg(serial)
    .arg("--no-clipboard-autosync")
    .arg("--no-audio")
    .arg("--window-title")
    .arg("Prism G07 084 controlled");
  for arg in G07_SCRCPY_PANEL_OFF {
    command.arg(arg);
  }
  let mut child = command.spawn().map_err(|_| "无法启动 G07 单控黑屏投映。")?;
  std::thread::sleep(Duration::from_millis(400));
  if !g07_projection_running(&mut child) {
    return Err("G07 投映已退出，请检查设备授权和 scrcpy 版本。".into());
  }
  Ok(child)
}

fn start_g07_projection(scrcpy: &Path, adb: &Path, serial: &str, device_id: &str) -> Result<G07ProjectionView, String> {
  let key = format!("{device_id}:controller");
  let mut projections = G07_PROJECTIONS.lock().map_err(|_| "本任务投映登记不可用。")?;
  if let Some(entry) = projections.get_mut(&key) {
    if g07_projection_running(&mut entry.child) {
      return Ok(g07_projection_model(device_id, true, Some(entry.started_at_ms)));
    }
    projections.remove(&key);
  }
  let child = spawn_g07_controller(scrcpy, adb, serial)?;
  let started_at_ms = now_ms();
  projections.insert(key, G07ProjectionProcess { child, started_at_ms });
  Ok(g07_projection_model(device_id, true, Some(started_at_ms)))
}

fn observed_claim_facts(device_id: &str, holder: &str) -> Result<(bool, bool, String), String> {
  if holder != "05" {
    return Ok((true, false, device_id.to_string()));
  }
  let adb = binary("adb").ok_or("需要先安装安卓平台工具。")?;
  let phones = scan(&adb)?;
  let phone = phones
    .iter()
    .find(|phone| phone.id == device_id && phone.state == "ready")
    .ok_or("这台设备已断开、未授权或标识冲突，请重新检测。")?;
  if !is_huawei_mate50_rs(&phone.model) {
    return Err("设备不是华为 Mate50 RS，05 不得领取".into());
  }
  let observation = observe_phone(&adb, &phone.serial, device_id);
  Ok((
    observation.connected,
    observation.locked != Some(false),
    phone.serial.clone(),
  ))
}

fn lease_valid_for(device_id: &str, holder: &str) -> bool {
  let Ok(leases) = DEVICE_LEASES.lock() else {
    return false;
  };
  leases
    .get(device_id)
    .is_some_and(|lease| lease.holder == holder && now_ms() < lease.expires_at_ms && lease.connected && !lease.locked)
}

fn public_business_package(package: Option<&str>) -> bool {
  package.is_some_and(|package| G07_PUBLIC_PACKAGES.contains(&package))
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
    phone_observation: None,
    g07_projection: None,
    host_name: host_name(),
  };
  match action {
    "claim" | "release" | "reclaim" => {
      let device_id = id.unwrap_or("").trim();
      let holder = holder.unwrap_or("").trim();
      if device_id.is_empty() || holder.is_empty() {
        return Err("设备或领取人缺失".into());
      }
      let mut leases = DEVICE_LEASES.lock().map_err(|_| "设备领取登记不可用。")?;
      let now = now_ms();
      if action == "claim" {
        let (connected, locked, serial) = observed_claim_facts(device_id, holder)?;
        match claim_device_lease(leases.get(device_id), device_id, &serial, holder, now, 30_000, connected, locked) {
          DeviceClaimResult::Granted(lease) => {
            leases.insert(device_id.to_string(), lease);
            status.notice = format!("已领取设备 {device_id}");
          }
          DeviceClaimResult::Rejected(reason) => return Err(reason.into()),
        }
      } else if action == "reclaim" {
        let (connected, locked, serial) = observed_claim_facts(device_id, holder)?;
        reclaim_device_lease(leases.get(device_id), now, &serial, connected, locked).map_err(|e| e.to_string())?;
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
    "g07-observe" => {
      let device_id = id.unwrap_or("").trim();
      if device_id.is_empty() {
        return Err("缺少设备标识，不能读取 G07 系统观测。".into());
      }
      let adb = binary("adb").ok_or("需要先安装安卓平台工具。")?;
      let phones = scan(&adb)?;
      let serial = selected(&phones, id)?;
      status.phone_observation = Some(observe_phone(&adb, &serial, device_id));
      status.g07_projection = g07_projection_view(device_id);
      status.phones = Some(phones);
      status.notice = "已读取本机授权系统观测；未解锁、未唤醒、未传输画面。".into();
    }
    "g07-stop-projection" => {
      let device_id = id.unwrap_or("").trim();
      if device_id.is_empty() {
        return Err("缺少设备标识，不能收起本任务投映。".into());
      }
      let stopped = stop_g07_projections(device_id)?;
      status.g07_projection = g07_projection_view(device_id);
      if let Some(adb) = binary("adb") {
        if let Ok(phones) = scan(&adb) {
          status.phones = Some(phones);
        }
      }
      status.notice = if stopped {
        "已收起本任务自己的投映并停控；未触碰其他工作窗口。".into()
      } else {
        "本任务没有仍在运行的投映；不补发控制动作。".into()
      };
    }
    "g07-wrap-home" => {
      let device_id = id.unwrap_or("").trim();
      if device_id.is_empty() {
        return Err("缺少设备标识，不能安全收尾。".into());
      }
      stop_g07_projections(device_id)?;
      let adb = binary("adb").ok_or("需要先安装安卓平台工具。")?;
      let phones = scan(&adb)?;
      let serial = selected(&phones, id)?;
      if serial.contains(':') {
        return Err("网络连接设备不得用于 G07 收尾；仅允许本机直连授权设备。".into());
      }
      if !lease_valid_for(device_id, holder.unwrap_or("")) {
        return Err("05 领取已失效或持有人不符，禁止迟到 Home 或继续占用。".into());
      }
      let before = observe_phone(&adb, &serial, device_id);
      if !before.connected {
        return Err("收尾前设备连接未确认，禁止迟到操作。".into());
      }
      if before.locked != Some(false) {
        return Err("锁屏或锁屏状态未知，禁止绕过锁屏收尾。".into());
      }
      if before.display_on != Some(false) {
        return Err("物理面板未确认熄灭，禁止把收尾当作安全黑屏状态。".into());
      }
      if !public_business_package(before.foreground_package.as_deref()) {
        return Err("前台不是已授权公开业务页，禁止抢操作回桌面。".into());
      }
      adb_shell_capture(&adb, &serial, ["input", "keyevent", "KEYCODE_HOME"].as_slice())
        .map_err(|_| "Home 动作未确认执行，未记为安全收尾。")?;
      std::thread::sleep(Duration::from_millis(700));
      let after = observe_phone(&adb, &serial, device_id);
      let launcher = after.foreground_kind.as_deref() == Some("launcher");
      status.phone_observation = Some(after.clone());
      status.g07_projection = None;
      if !launcher {
        return Err("已停止本任务画面传输，但 Home 后未回读到系统桌面；未记为收尾成功。".into());
      }
      if after.display_on != Some(false) {
        return Err("已回读系统桌面，但物理面板未保持熄灭或状态未知；未记为安全收尾。".into());
      }
      status.notice = "已先停止本任务画面传输，再回系统桌面并完成回读；桌面未向两端传输。".into();
    }
    "scan" | "mirror" => {
      let adb = binary("adb").ok_or("需要先安装安卓平台工具。")?;
      let phones = scan(&adb)?;
      if action == "mirror" {
        let device_id = id.unwrap_or("").trim();
        let model = phones
          .iter()
          .find(|phone| Some(phone.id.as_str()) == id)
          .map(|phone| phone.model.clone())
          .unwrap_or_default();
        let serial = selected(&phones, id)?;
        let bin = binary("scrcpy").ok_or("需要先安装 scrcpy。")?;
        if is_huawei_mate50_rs(&model) {
          if holder != Some("05") || !lease_valid_for(device_id, "05") {
            return Err("Mate50 RS 仅在 05 有效领取后可启动 G07 单控黑屏投映。".into());
          }
          if serial.contains(':') {
            return Err("网络连接设备不得用于 G07 采集；仅允许本机直连授权设备。".into());
          }
          let before = observe_phone(&adb, &serial, device_id);
          if !before.connected {
            return Err("启动前设备连接未确认。".into());
          }
          if before.locked != Some(false) {
            return Err("锁屏或锁屏状态未知，禁止启动黑屏采集投映。".into());
          }
          if !public_business_package(before.foreground_package.as_deref()) {
            return Err("前台不是已授权公开业务页，禁止启动采集投映。".into());
          }
          let projection = start_g07_projection(&bin, &adb, &serial, device_id)?;
          std::thread::sleep(Duration::from_millis(500));
          let after = observe_phone(&adb, &serial, device_id);
          if after.display_on != Some(false) {
            let _ = stop_g07_projections(device_id);
            return Err("物理面板未确认熄灭，已撤画面停控；不用亮度、遮罩或黑帧替代。".into());
          }
          status.phone_observation = Some(after);
          status.g07_projection = Some(projection);
          status.notice = "已按官方参数启动 084 单控黑屏投映；可信双端必须由获准系统观测另行证明，未把本机实例冒充双端。".into();
        } else {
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
