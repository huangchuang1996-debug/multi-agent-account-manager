use super::*;

fn plans() -> Value {
  json!({
    "projects":[{"id":"p","title":"两端验收","goal":"虚构样例","updated":1234,"archived":false,
                 "groups":["g1","g2"],"orders":["b","a"]}],
    "dependencies":[["b","a"]]
  })
}

#[test]
fn project_wire_format_refuses_extra_fields_and_cross_links() {
  let accepts = |v: Value| {
    serde_json::from_value::<Projects>(v)
      .map(|p| p.validate().is_ok())
      .unwrap_or(false)
  };
  assert!(accepts(plans()));
  for edges in [
    json!([["a", "a"]]),
    json!([["a", "b"], ["b", "a"]]),
    json!([["b", "other"]]),
  ] {
    let mut p = plans();
    p["dependencies"] = edges;
    assert!(!accepts(p));
  }
  let mut p = plans();
  p["projects"][0]["messages"] = json!([]);
  assert!(!accepts(p));
}

#[test]
fn project_wire_format_rejects_duplicate_active_claim_but_allows_dormant_copy() {
  let accepts = |v: Value| {
    serde_json::from_value::<Projects>(v)
      .map(|p| p.validate().is_ok())
      .unwrap_or(false)
  };
  let mut duplicate = plans();
  duplicate["projects"].as_array_mut().unwrap().push(json!({
    "id":"q","title":"另一端项目","goal":"虚构样例","updated":1235,"archived":false,
    "groups":["g3"],"orders":["a"]
  }));
  assert!(!accepts(duplicate));

  let mut dormant = plans();
  dormant["projects"].as_array_mut().unwrap().push(json!({
    "id":"z","title":"归档留存","goal":"虚构样例","updated":1235,"archived":true,
    "groups":["g4"],"orders":["a"]
  }));
  assert!(accepts(dormant));

  let parsed = serde_json::from_value::<Projects>(plans()).unwrap();
  assert!(parsed.validate().is_ok());
}

#[cfg(desktop)]
#[tokio::test]
#[ignore = "Supply isolated local Diehao server binary in PRISM_TEST_SYNC_BIN"]
async fn two_clients_real_server() {
  use std::process::{Child, Command, Stdio};
  struct Server(Child, std::path::PathBuf);
  impl Drop for Server {
    fn drop(&mut self) {
      let _ = self.0.kill();
      let _ = self.0.wait();
      let _ = std::fs::remove_dir_all(&self.1);
    }
  }
  let root = std::env::temp_dir().join(format!("prism-projects-{}", uuid::Uuid::new_v4()));
  let endpoint = std::net::TcpListener::bind("127.0.0.1:0")
    .unwrap()
    .local_addr()
    .unwrap();
  let url = format!("http://{endpoint}");
  let _guard = Server(
    Command::new(std::env::var_os("PRISM_TEST_SYNC_BIN").unwrap())
      .env("BIND_ADDR", endpoint.to_string())
      .env("ALLOW_REGISTER", "open")
      .env("DATA_DIR", &root)
      .stderr(Stdio::null())
      .spawn()
      .unwrap(),
    root,
  );
  let signup = reqwest::Client::builder().no_proxy().build().unwrap();
  for _ in 0..100 {
    if signup.get(format!("{url}/health")).send().await.is_ok() {
      break;
    }
    tokio::time::sleep(Duration::from_millis(30)).await;
  }
  let password = uuid::Uuid::new_v4().to_string();
  let key = uuid::Uuid::new_v4().to_string();
  let mut devices = vec![];
  for (op, device) in [("register", "macos"), ("login", "windows")] {
    let auth = signup
      .post(format!("{url}/v1/auth/{op}"))
      .json(&json!({
        "username":"regiontest", "password":password, "platform":device, "deviceName":device
      }))
      .send()
      .await
      .unwrap()
      .error_for_status()
      .unwrap()
      .json::<Value>()
      .await
      .unwrap();
    let cfg = WebDavConfig {
      provider: CloudSyncProvider::SelfHosted,
      url: url.clone(),
      auth_token: auth["accessToken"].as_str().unwrap().to_string(),
      sync_passphrase: key.clone(),
      sync_device_id: auth["deviceId"].as_str().unwrap().to_string(),
      ..Default::default()
    };
    devices.push(cfg);
  }
  let (a, b) = (&devices[0], &devices[1]);
  assert!(a.sync_device_id != b.sync_device_id);
  let owner = "single";
  let first = exchange(a, owner, None).await.unwrap();
  assert_eq!(first["revision"], 0);
  let put = |v: &Value, p: Value| {
    Some(Upload {
      revision: v["revision"].as_u64().unwrap(),
      channel: v["channel"].as_str().unwrap().into(),
      data: serde_json::from_value(p).unwrap(),
    })
  };
  let uploaded = exchange(a, owner, put(&first, plans())).await.unwrap();
  assert_eq!(uploaded["revision"], 1);
  assert!(exchange(b, owner, put(&first, plans()))
    .await
    .unwrap_err()
    .contains("另一台设备"));
  let second = exchange(b, owner, None).await.unwrap();
  assert_eq!(second["data"], plans());
  let mut changed = plans();
  changed["dependencies"] = json!([]);
  changed["projects"][0]["title"] = json!("乙端更正");
  exchange(b, owner, put(&second, changed.clone()))
    .await
    .unwrap();
  let final_state = exchange(a, owner, None).await.unwrap();
  assert_eq!(final_state["data"], changed);
  assert_eq!(final_state["revision"], 2);
  assert_eq!(
    exchange(a, "team:another", None).await.unwrap()["revision"],
    0
  );
  let mut invalid = b.clone();
  invalid.sync_passphrase = uuid::Uuid::new_v4().to_string();
  assert!(exchange(&invalid, owner, None).await.is_err());
  let snap = signup
    .get(format!("{url}/v1/snapshot"))
    .bearer_auth(&a.auth_token)
    .send()
    .await
    .unwrap()
    .json::<Value>()
    .await
    .unwrap();
  assert_eq!(snap["exists"], false);
}
