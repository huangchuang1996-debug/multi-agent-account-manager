use diehao_sync_server::{build_router, AppState, RegisterMode, ServerConfig};
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use uuid::Uuid;

fn temp_data_dir(tag: &str) -> PathBuf {
  std::env::temp_dir().join(format!("diehao-sync-test-{tag}-{}", Uuid::new_v4().simple()))
}

async fn spawn_test_server(mode: RegisterMode, invite: Option<&str>) -> (String, PathBuf) {
  let dir = temp_data_dir("srv");
  let cfg = ServerConfig {
    data_dir: dir.clone(),
    allow_register: mode,
    invite_code: invite.map(ToString::to_string),
    max_snapshot_bytes: 2 * 1024 * 1024,
    max_blob_bytes: 2 * 1024 * 1024,
    trust_proxy: false,
    trusted_proxies: Vec::new(),
  };
  let state = AppState::new(cfg).expect("init state");
  let app = build_router(state);
  let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
  let addr = listener.local_addr().expect("addr");
  tokio::spawn(async move {
    let _ = axum::serve(listener, app).await;
  });
  (format!("http://{addr}"), dir)
}

#[tokio::test]
async fn first_only_lock_login_devices_snapshot_events_ws_and_blobs() {
  let (base, dir) = spawn_test_server(RegisterMode::FirstOnly, None).await;
  let http = reqwest::Client::new();

  let h1: Value = http
    .get(format!("{base}/health"))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(h1["ok"], json!(true));
  assert_eq!(h1["hasUsers"], json!(false));
  assert_eq!(h1["registrationOpen"], json!(true));

  let r1 = http
    .post(format!("{base}/v1/auth/register"))
    .json(&json!({
      "username": "Alice",
      "password": "secret1234",
      "deviceName": "MacBook",
      "platform": "macos"
    }))
    .send()
    .await
    .unwrap();
  assert_eq!(r1.status().as_u16(), 200);
  let r1_json: Value = r1.json().await.unwrap();
  let tok1 = r1_json["accessToken"].as_str().unwrap().to_string();
  let dev1 = r1_json["deviceId"].as_str().unwrap().to_string();

  let r2 = http
    .post(format!("{base}/v1/auth/register"))
    .json(&json!({
      "username": "bob",
      "password": "secret1234"
    }))
    .send()
    .await
    .unwrap();
  assert_eq!(r2.status().as_u16(), 403);

  let l2 = http
    .post(format!("{base}/v1/auth/login"))
    .json(&json!({
      "username": "alice",
      "password": "secret1234",
      "deviceName": "iPhone",
      "platform": "ios"
    }))
    .send()
    .await
    .unwrap();
  assert_eq!(l2.status().as_u16(), 200);
  let l2_json: Value = l2.json().await.unwrap();
  let tok2 = l2_json["accessToken"].as_str().unwrap().to_string();
  let dev2 = l2_json["deviceId"].as_str().unwrap().to_string();
  assert_ne!(dev1, dev2);

  let devs: Value = http
    .get(format!("{base}/v1/auth/devices"))
    .bearer_auth(&tok1)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(devs["devices"].as_array().unwrap().len(), 2);

  let snap1 = http
    .put(format!("{base}/v1/snapshot"))
    .bearer_auth(&tok1)
    .json(&json!({ "payload": "enc-snap-1", "expectedRevision": 0 }))
    .send()
    .await
    .unwrap();
  assert_eq!(snap1.status().as_u16(), 200);
  let snap1_json: Value = snap1.json().await.unwrap();
  assert_eq!(snap1_json["revision"], json!(1));

  let snap_conflict = http
    .put(format!("{base}/v1/snapshot"))
    .bearer_auth(&tok2)
    .json(&json!({ "payload": "enc-snap-stale", "expectedRevision": 0 }))
    .send()
    .await
    .unwrap();
  assert_eq!(snap_conflict.status().as_u16(), 409);

  let snap_get: Value = http
    .get(format!("{base}/v1/snapshot"))
    .bearer_auth(&tok2)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(snap_get["payload"], json!("enc-snap-1"));

  let ws_url = format!("{}/v1/ws", base.replacen("http://", "ws://", 1));
  let mut req = ws_url.into_client_request().unwrap();
  req.headers_mut().insert(
    "Authorization",
    HeaderValue::from_str(&format!("Bearer {tok2}")).unwrap(),
  );
  let (mut ws2, _) = tokio_tungstenite::connect_async(req).await.unwrap();
  let welcome_raw = ws2.next().await.unwrap().unwrap().into_text().unwrap();
  let welcome: Value = serde_json::from_str(&welcome_raw).unwrap();
  assert_eq!(welcome["type"], json!("welcome"));
  assert_eq!(welcome["snapshotRevision"], json!(1));

  let post_ev = http
    .post(format!("{base}/v1/events"))
    .bearer_auth(&tok1)
    .json(&json!({
      "events": [
        { "eventId": "ev-1", "kind": "group_message_upsert", "entityId": "grp-1", "ciphertext": "ct-1" },
        { "eventId": "ev-1", "kind": "group_message_upsert", "entityId": "grp-1", "ciphertext": "ct-1" }
      ]
    }))
    .send()
    .await
    .unwrap();
  assert_eq!(post_ev.status().as_u16(), 200);
  let post_ev_json: Value = post_ev.json().await.unwrap();
  assert_eq!(post_ev_json["accepted"], json!(1));
  assert_eq!(post_ev_json["latestSeq"], json!(1));

  let ev_ws_raw = ws2.next().await.unwrap().unwrap().into_text().unwrap();
  let ev_ws: Value = serde_json::from_str(&ev_ws_raw).unwrap();
  assert_eq!(ev_ws["type"], json!("events"));
  assert_eq!(ev_ws["events"][0]["eventId"], json!("ev-1"));

  let pull_ev: Value = http
    .get(format!("{base}/v1/events?since=0&limit=50"))
    .bearer_auth(&tok2)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(pull_ev["events"].as_array().unwrap().len(), 1);

  let blob_data = b"encrypted-image-bytes-demo".to_vec();
  let blob_hash = format!("{:x}", Sha256::digest(&blob_data));
  let put_blob = http
    .put(format!("{base}/v1/blobs/{blob_hash}"))
    .bearer_auth(&tok1)
    .body(blob_data.clone())
    .send()
    .await
    .unwrap();
  assert_eq!(put_blob.status().as_u16(), 200);
  let got_blob = http
    .get(format!("{base}/v1/blobs/{blob_hash}"))
    .bearer_auth(&tok2)
    .send()
    .await
    .unwrap()
    .bytes()
    .await
    .unwrap();
  assert_eq!(got_blob.as_ref(), blob_data.as_slice());

  let revoke = http
    .delete(format!("{base}/v1/auth/devices/{dev2}"))
    .bearer_auth(&tok1)
    .send()
    .await
    .unwrap();
  assert_eq!(revoke.status().as_u16(), 200);
  let devs_after = http
    .get(format!("{base}/v1/auth/devices"))
    .bearer_auth(&tok2)
    .send()
    .await
    .unwrap();
  assert_eq!(devs_after.status().as_u16(), 401);

  let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn login_dedups_same_device_id_and_stale_offline_same_platform() {
  let (base, dir) = spawn_test_server(RegisterMode::FirstOnly, None).await;
  let http = reqwest::Client::new();

  let reg: Value = http
    .post(format!("{base}/v1/auth/register"))
    .json(&json!({
      "username": "alice",
      "password": "secret1234",
      "deviceId": "dev-mac-fixed-1",
      "deviceName": "Diehao macOS",
      "platform": "macos"
    }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(reg["deviceId"], json!("dev-mac-fixed-1"));
  let mac_tok = reg["accessToken"].as_str().unwrap().to_string();

  let l_same: Value = http
    .post(format!("{base}/v1/auth/login"))
    .json(&json!({
      "username": "alice",
      "password": "secret1234",
      "deviceId": "dev-mac-fixed-1",
      "deviceName": "Diehao macOS",
      "platform": "macos"
    }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(l_same["deviceId"], json!("dev-mac-fixed-1"));
  let mac_tok_2 = l_same["accessToken"].as_str().unwrap().to_string();
  assert_ne!(mac_tok, mac_tok_2);

  let a1: Value = http
    .post(format!("{base}/v1/auth/login"))
    .json(&json!({
      "username": "alice",
      "password": "secret1234",
      "deviceName": "Diehao Android",
      "platform": "android"
    }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  let a2: Value = http
    .post(format!("{base}/v1/auth/login"))
    .json(&json!({
      "username": "alice",
      "password": "secret1234",
      "deviceName": "Diehao Android",
      "platform": "android"
    }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_ne!(a1["deviceId"], a2["deviceId"]);

  let devs: Value = http
    .get(format!("{base}/v1/auth/devices"))
    .bearer_auth(&mac_tok_2)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(devs["devices"].as_array().unwrap().len(), 3);

  let blocked_remote_resp = http
    .post(format!("{base}/v1/events"))
    .bearer_auth(&mac_tok_2)
    .json(&json!({
      "events": [{
        "eventId": "ev_remote_block_1",
        "kind": "remote_tool_call",
        "entityId": "c1",
        "ciphertext": "cipher"
      }]
    }))
    .send()
    .await
    .unwrap();
  assert_eq!(blocked_remote_resp.status(), reqwest::StatusCode::FORBIDDEN);
  let blocked_body: Value = blocked_remote_resp.json().await.unwrap();
  assert_eq!(blocked_body["error"], json!("remote_control_unsupported"));

  let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn idempotent_event_retry_and_admin_cleanup() {
  // R3-06: re-pushing existing events is a no-op success, and the
  // admin cleanup endpoint trims the log to the retained tail.
  let (base, dir) = spawn_test_server(RegisterMode::FirstOnly, None).await;
  let http = reqwest::Client::new();
  let reg: Value = http
    .post(format!("{base}/v1/auth/register"))
    .json(&json!({ "username": "admin", "password": "secret1234" }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  let tok = reg["accessToken"].as_str().unwrap().to_string();
  let batch = json!({
    "events": [
      { "eventId": "ev-a", "kind": "group_upsert", "entityId": "g1", "ciphertext": "ct-a" },
      { "eventId": "ev-b", "kind": "group_upsert", "entityId": "g1", "ciphertext": "ct-b" },
      { "eventId": "ev-c", "kind": "group_upsert", "entityId": "g1", "ciphertext": "ct-c" }
    ]
  });
  let first: Value = http
    .post(format!("{base}/v1/events"))
    .bearer_auth(&tok)
    .json(&batch)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(first["accepted"], json!(3));
  // Idempotent retry of the identical batch: accepted 0, still 200.
  let retry = http
    .post(format!("{base}/v1/events"))
    .bearer_auth(&tok)
    .json(&batch)
    .send()
    .await
    .unwrap();
  assert_eq!(retry.status().as_u16(), 200);
  let retry_json: Value = retry.json().await.unwrap();
  assert_eq!(retry_json["accepted"], json!(0));
  // Cleanup retaining only the newest event.
  let cleanup: Value = http
    .post(format!("{base}/v1/team/cleanup"))
    .bearer_auth(&tok)
    .json(&json!({ "retainEvents": 1, "retainBlobs": 0 }))
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(cleanup["deletedEvents"], json!(2));
  assert_eq!(cleanup["remainingEvents"], json!(1));
  let pull: Value = http
    .get(format!("{base}/v1/events?since=0&limit=50"))
    .bearer_auth(&tok)
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  let events = pull["events"].as_array().unwrap();
  assert_eq!(events.len(), 1);
  assert_eq!(events[0]["eventId"], json!("ev-c"));
  let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn project_shelf_is_admin_personal_and_compare_and_swap() {
  let (base,dir)=spawn_test_server(RegisterMode::FirstOnly,None).await;
  let client=reqwest::Client::new();
  let password=Uuid::new_v4().to_string();
  let path=format!("{base}/v1/projects/{}", "a".repeat(64));
  assert_eq!(client.get(&path).send().await.unwrap().status(),401);
  let root:Value=client.post(format!("{base}/v1/auth/register"))
    .json(&json!({"username":"lead","password":password,"platform":"macos"}))
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let token=root["accessToken"].as_str().unwrap();
  let empty:Value=client.get(&path).bearer_auth(token)
    .send().await.unwrap().json().await.unwrap();
  let upload=json!({"expectedRevision":0,"ciphertext":"encrypted-test-vector","channel":empty["channel"]});
  let write=||client.put(&path).bearer_auth(token).json(&upload).send();
  let (first,second)=tokio::join!(write(),write());
  let mut codes=[first.unwrap().status().as_u16(),second.unwrap().status().as_u16()];
  codes.sort();
  assert_eq!(codes,[200,409]);
  for role in ["readonly","member","admin"]{
    let account=json!({"username":format!("other{role}"),"password":password});
    let mut member=account.clone();member["role"]=json!(role);
    client.post(format!("{base}/v1/team/members")).bearer_auth(token).json(&member)
      .send().await.unwrap().error_for_status().unwrap();
    let login:Value=client.post(format!("{base}/v1/auth/login")).json(&account)
      .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    let other=login["accessToken"].as_str().unwrap();
    let resp=client.get(&path).bearer_auth(other).send().await.unwrap();
    if role=="admin"{
      let separate=resp.error_for_status().unwrap().json::<Value>().await.unwrap();
      assert_eq!(separate["revision"],0);
      assert!(separate["ciphertext"].is_null());
      assert_ne!(separate["channel"],empty["channel"]);
    }else{
      assert_eq!(resp.status().as_u16(),403);
      assert_eq!(client.put(&path).bearer_auth(other).json(&upload).send().await.unwrap().status(),403);
    }
  }
  let latest:Value=client.get(&path).bearer_auth(token).send().await.unwrap().json().await.unwrap();
  assert_eq!(latest["revision"],1);
  assert_eq!(latest["ciphertext"],upload["ciphertext"]);
  let _=std::fs::remove_dir_all(dir);
}
