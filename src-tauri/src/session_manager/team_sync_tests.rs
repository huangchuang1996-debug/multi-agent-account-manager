use super::*;
use serde_json::{json, Value};
use std::time::Duration;
use crate::team_sync::{
  is_non_sensitive_payload, merge_seat_directory, seat_directory_event_authentic,
  sensitive_findings, SeatDirectoryEntry,
};


fn c02_envelope(seq: u64, event_id: &str) -> crate::self_hosted_sync::SelfHostedEventEnvelope {
  crate::self_hosted_sync::SelfHostedEventEnvelope {
    seq,
    event_id: event_id.to_string(),
    device_id: "peer-device".to_string(),
    kind: "remote_task_cancel".to_string(),
    entity_id: "entity".to_string(),
    ciphertext: "ciphertext".to_string(),
    created_at_ms: seq,
  }
}

#[test]
fn c02_event_batch_orders_generations_and_filters_replayed_sequences() {
  let ordered = prepare_self_hosted_event_batch(
    vec![c02_envelope(9, "e9"), c02_envelope(7, "e7"), c02_envelope(8, "e8")],
    7,
  );
  assert_eq!(
    ordered.iter().map(|env| env.seq).collect::<Vec<_>>(),
    vec![8, 9],
    "cursor 7 之后只按服务端序号正序应用 8、9"
  );
  assert!(prepare_self_hosted_event_batch(vec![c02_envelope(8, "e8")], 8).is_empty());
  let zero = prepare_self_hosted_event_batch(vec![c02_envelope(0, "legacy")], 99);
  assert_eq!(zero.len(), 1, "历史无序号事件保持原兼容路径");
}

#[test]
fn c02_stale_control_filter_preserves_ordinary_chat() {
  let ordinary = crate::self_hosted_sync::SyncEventPayload::GroupDelete {
    group_id: "g-content".to_string(),
    deleted_at_ms: 8,
  };
  let stale_cancel = crate::self_hosted_sync::SyncEventPayload::RemoteTaskCancel {
    target_device_id: "local-device".to_string(),
    provider_id: ProviderId::cue(),
    account_uuid: SEATS[0].1.to_string(),
    msg_id: "msg-stale".to_string(),
  };
  let fresh_cancel = crate::self_hosted_sync::SyncEventPayload::RemoteTaskCancel {
    target_device_id: "local-device".to_string(),
    provider_id: ProviderId::cue(),
    account_uuid: SEATS[0].1.to_string(),
    msg_id: "msg-fresh".to_string(),
  };
  let mut decoded = vec![(8, ordinary), (8, stale_cancel), (10, fresh_cancel)];
  retain_events_after_cursor_refresh(&mut decoded, 9);
  assert_eq!(decoded.len(), 2);
  assert!(matches!(
    &decoded[0].1,
    crate::self_hosted_sync::SyncEventPayload::GroupDelete { .. }
  ));
  assert_eq!(decoded[1].0, 10);
}

#[test]
fn c02_remote_cancel_supersedes_only_earlier_dispatch_generation() {
  let key = "muse:6b2db7c2-0000-4000-8000-000000000001:msg-1".to_string();
  let mut cancelled = std::collections::HashMap::new();
  cancelled.insert(key.clone(), 10u64);
  assert!(remote_dispatch_cancelled(&cancelled, &key, 9), "撤销后的旧代次不得执行");
  assert!(remote_dispatch_cancelled(&cancelled, &key, 10), "同序号按失败关闭处理");
  assert!(!remote_dispatch_cancelled(&cancelled, &key, 11), "撤销后的重试新代次仍可执行");
  assert!(!remote_dispatch_cancelled(&cancelled, "muse:other:msg-1", 9));
}

const SEATS: [(&str, &str, &str); 8] = [
  ("muse", "6b2db7c2-0000-4000-8000-000000000001", "01 · 视频剪辑"),
  ("muse", "551ac721-0000-4000-8000-000000000002", "02 · 五店经营"),
  ("muse", "ea5010cf-0000-4000-8000-000000000003", "03 · 独立主审"),
  ("muse", "e29d565d-0000-4000-8000-000000000004", "04 · 图文封面"),
  ("muse", "cfd3c4e9-0000-4000-8000-000000000005", "05 · 竞品选题"),
  ("dot", "c6f38510-0000-4000-8000-000000000006", "dot"),
  ("muse", "38ff1e5f-0000-4000-8000-000000000007", "06 · 运营统筹"),
  ("muse", "60bd6d20-0000-4000-8000-000000000008", "Grok 01"),
];

fn temp_root(tag: &str) -> std::path::PathBuf {
  let root = std::env::temp_dir().join(format!("prism-team-sync-{tag}-{}", uuid::Uuid::new_v4()));
  std::fs::create_dir_all(&root).unwrap();
  root
}

fn seat_key(i: usize) -> Value {
  json!({"providerId": SEATS[i].0, "uuid": SEATS[i].1})
}

async fn seed_mac_like(mgr: &SessionManager) {
  let mut locked = mgr.inner.lock().await;
  let store = &mut locked.store;
  store.accounts = SEATS
    .iter()
    .map(|(p, u, a)| {
      serde_json::from_value(json!({
        "providerId": p, "uuid": u, "alias": a, "createdAtMs": 1, "authState": "authenticated",
        "proxyUrl": "http://user:SECRET-PROXY@10.0.0.1:8080", "proxyPoolId": "pool-1"
      }))
      .unwrap()
    })
    .collect();
  store.prism_members = vec![
    serde_json::from_value(json!({"id": "lead", "name": "林岚", "positionId": "director",
      "account": seat_key(6), "updatedAtMs": 50})).unwrap(),
    serde_json::from_value(json!({"id": "audit", "name": "沈砚", "positionId": "reviewer",
      "account": seat_key(2), "updatedAtMs": 50})).unwrap(),
    serde_json::from_value(json!({"id": "social", "name": "陆遥", "positionId": "growth",
      "account": seat_key(4), "updatedAtMs": 50})).unwrap(),
  ];
  store.group_chats = vec![
    serde_json::from_value(json!({"id": "g-content", "name": "内容与增长",
      "members": [seat_key(0), seat_key(4), seat_key(6)],
      "messages": [{"id": "m1", "role": "user", "content": "虚构选题：周末套餐", "status": "done",
        "createdAtMs": 10, "updatedAtMs": 10}]})).unwrap(),
    serde_json::from_value(json!({"id": "g-audit", "name": "独立验收 · 仅测试",
      "members": [seat_key(2), seat_key(1)]})).unwrap(),
  ];
  store.work_orders = vec![
    serde_json::from_value(json!({"id": "wo-1", "dedupeKey": "dk-1", "title": "虚构工单：竞品榜单复采",
      "position": "growth", "status": "in_progress", "updatedAtMs": 70})).unwrap(),
  ];
  store.decisions = vec![serde_json::from_value(json!({"id": "d-1", "submittedBy": "05",
    "createdAtMs": 5, "brief": {"title": "虚构拍板"},
    "history": [{"result": "adopt", "by": "主理人", "note": "", "atMs": 6}]})).unwrap()];
  store.external_agents = vec![serde_json::from_value(json!({"id": "ext-1", "kind": "openai_api",
    "name": "外部", "apiKey": "SECRET-API-KEY"})).unwrap()];
  store.cue_direct_chats = vec![serde_json::from_value(json!({"accountUuid": SEATS[6].1,
    "messages": [{"id": "dm1", "role": "user", "content": "SECRET-DM 06 主聊不得外传",
      "status": "done", "createdAtMs": 1, "updatedAtMs": 1}]})).unwrap()];
  store.proxy_pools = vec![serde_json::from_value(json!({"id": "pool-1", "name": "p",
    "proxies": ["http://u:SECRET-POOL@1.2.3.4:1"]})).unwrap()];
  store.settings.webdav.sync_device_id = "mac-dev-0001".to_string();
  store.settings.webdav.sync_non_sensitive_only = true;
}

#[tokio::test]
async fn non_sensitive_payload_carries_directory_workspace_and_no_credentials() {
  let root = temp_root("mac");
  let mac = SessionManager::new(root.clone());
  seed_mac_like(&mac).await;
  let payload = mac.build_non_sensitive_payload(false).await.unwrap();
  assert!(is_non_sensitive_payload(&payload));
  assert!(sensitive_findings(&payload).is_empty());
  assert_eq!(payload.seat_directory.len(), 8, "8 seats in directory");
  assert!(payload.seat_directory.iter().all(|e| e.host_device_id == "mac-dev-0001" && e.available));
  let s06 = payload.seat_directory.iter().find(|e| e.account.uuid == SEATS[6].1).unwrap();
  assert_eq!(s06.positions, vec!["director".to_string()]);
  let ws = payload.team_workspace.as_ref().unwrap();
  assert_eq!((ws.prism_members.len(), ws.work_orders.len(), ws.decisions.len()), (3, 1, 1));
  assert_eq!(payload.group_chats.len(), 2);
  let wire = serde_json::to_string(&payload).unwrap();
  assert!(!wire.contains("SECRET"), "non-sensitive payload leaked a secret");
  let encrypted = crate::sync_bundle::encrypt_sync_bundle(&payload, "h46-team-passphrase").unwrap();
  let round = crate::sync_bundle::decrypt_sync_bundle(&encrypted, "h46-team-passphrase").unwrap();
  assert!(is_non_sensitive_payload(&round) && round.seat_directory.len() == 8);
  let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn empty_end_first_merge_imports_directory_groups_workspace_without_accounts() {
  let (mac_root, win_root) = (temp_root("mac2"), temp_root("win2"));
  let mac = SessionManager::new(mac_root.clone());
  seed_mac_like(&mac).await;
  let payload = mac.build_non_sensitive_payload(false).await.unwrap();

  let win = SessionManager::new(win_root.clone());
  {
    let mut locked = win.inner.lock().await;
    locked.store.settings.webdav.sync_device_id = "win-dev-0002".to_string();
    locked.store.settings.webdav.sync_non_sensitive_only = true;
    let before_members = locked.store.prism_members.len();
    let (dir, ws) = SessionManager::merge_non_sensitive_sections(
      &mut locked,
      payload.seat_directory.clone(),
      payload.team_workspace.clone(),
    );
    assert_eq!(dir, 8);
    assert!(ws >= 5, "members/order/decision merged, got {ws}");
    let groups = SessionManager::merge_incoming_group_chats(&mut locked, payload.group_chats.clone());
    assert_eq!(groups, 2, "groups kept because members are known remote seats");
    assert!(locked.store.accounts.is_empty(), "no local account created on the empty end");
    assert!(locked.store.external_agents.is_empty() && locked.store.cue_direct_chats.is_empty());
    assert!(locked.store.proxy_pools.is_empty());
    let content = locked.store.group_chats.iter().find(|g| g.id == "g-content").unwrap();
    assert_eq!(content.members.len(), 3);
    assert_eq!(content.messages.len(), 1);
    assert!(locked.store.work_orders.iter().any(|o| o.id == "wo-1"));
    let lead = locked.store.prism_members.iter().find(|m| m.id == "lead").unwrap();
    assert_eq!(lead.account.as_ref().map(|k| k.uuid.as_str()), Some(SEATS[6].1));
    assert!(locked.store.prism_members.len() >= before_members);

    let replay = SessionManager::merge_non_sensitive_sections(
      &mut locked,
      payload.seat_directory.clone(),
      payload.team_workspace.clone(),
    );
    assert_eq!(replay, (0, 0), "replay is idempotent");
    assert_eq!(SessionManager::merge_incoming_group_chats(&mut locked, payload.group_chats.clone()), 0);
    assert_eq!(locked.store.group_chats.iter().find(|g| g.id == "g-content").unwrap().messages.len(), 1);
    assert_eq!(SessionManager::merge_non_sensitive_sections(&mut locked, Vec::new(), None), (0, 0));
  }
  let echo = win.build_non_sensitive_payload(false).await.unwrap();
  assert_eq!(echo.seat_directory.len(), 8, "empty end re-export keeps the source directory");
  assert!(echo.seat_directory.iter().all(|e| e.host_device_id == "mac-dev-0001"));
  assert!(sensitive_findings(&echo).is_empty());
  let _ = (std::fs::remove_dir_all(mac_root), std::fs::remove_dir_all(win_root));
}

#[cfg(desktop)]
#[tokio::test]
#[ignore = "Supply isolated local Diehao server binary in PRISM_TEST_SYNC_BIN"]
async fn two_ends_non_sensitive_real_server() {
  use std::process::{Child, Command, Stdio};
  struct Server(Child, std::path::PathBuf);
  impl Drop for Server {
    fn drop(&mut self) {
      let _ = self.0.kill();
      let _ = self.0.wait();
      let _ = std::fs::remove_dir_all(&self.1);
    }
  }
  let data = temp_root("srv");
  let endpoint = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
  let url = format!("http://{endpoint}");
  let _guard = Server(
    Command::new(std::env::var_os("PRISM_TEST_SYNC_BIN").unwrap())
      .env("BIND_ADDR", endpoint.to_string())
      .env("ALLOW_REGISTER", "first_only")
      .env("DATA_DIR", &data)
      .stderr(Stdio::null())
      .spawn()
      .unwrap(),
    data,
  );
  let http = reqwest::Client::builder().no_proxy().build().unwrap();
  for _ in 0..100 {
    if http.get(format!("{url}/health")).send().await.is_ok() {
      break;
    }
    tokio::time::sleep(Duration::from_millis(30)).await;
  }
  let key = "h46-team-passphrase".to_string();
  let admin_pw = uuid::Uuid::new_v4().to_string();
  let mac_auth: Value = http
    .post(format!("{url}/v1/auth/register"))
    .json(&json!({"username": "h46-mac-admin", "password": admin_pw, "platform": "macos", "deviceName": "mac"}))
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let mac_token = mac_auth["accessToken"].as_str().unwrap().to_string();
  let mac_device = mac_auth["deviceId"].as_str().unwrap().to_string();
  let member_pw = uuid::Uuid::new_v4().to_string();
  let member: Value = http
    .post(format!("{url}/v1/team/members"))
    .bearer_auth(&mac_token)
    .json(&json!({"username": "h46-win-operator", "password": member_pw, "positions": ["operator"]}))
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let win_auth: Value = http
    .post(format!("{url}/v1/auth/login"))
    .json(&json!({"username": "h46-win-operator", "password": member_pw, "platform": "windows", "deviceName": "win"}))
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let win_token = win_auth["accessToken"].as_str().unwrap().to_string();
  let win_device = win_auth["deviceId"].as_str().unwrap().to_string();

  let mac_root = temp_root("mac3");
  let mac = SessionManager::new(mac_root.clone());
  seed_mac_like(&mac).await;
  mac.inner.lock().await.store.settings.webdav.sync_device_id = mac_device.clone();
  let payload = mac.build_non_sensitive_payload(false).await.unwrap();
  let put: Value = http
    .put(format!("{url}/v1/snapshot"))
    .bearer_auth(&mac_token)
    .json(&json!({"payload": crate::sync_bundle::encrypt_sync_bundle(&payload, &key).unwrap(), "expectedRevision": 0}))
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let rev = put["revision"].as_u64().unwrap();

  let got: Value = http.get(format!("{url}/v1/snapshot")).bearer_auth(&win_token)
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let remote = crate::sync_bundle::decrypt_sync_bundle(got["payload"].as_str().unwrap(), &key).unwrap();
  assert!(sensitive_findings(&remote).is_empty() && is_non_sensitive_payload(&remote));
  let win_root = temp_root("win3");
  let win = SessionManager::new(win_root.clone());
  {
    let mut locked = win.inner.lock().await;
    locked.store.settings.webdav.sync_device_id = win_device.clone();
    locked.store.settings.webdav.sync_non_sensitive_only = true;
    let (dir, _) = SessionManager::merge_non_sensitive_sections(&mut locked, remote.seat_directory, remote.team_workspace);
    assert_eq!(dir, 8, "first merge on the empty Windows end");
    assert_eq!(SessionManager::merge_incoming_group_chats(&mut locked, remote.group_chats), 2);
    assert!(locked.store.accounts.is_empty());
  }

  let stale = http
    .put(format!("{url}/v1/snapshot"))
    .bearer_auth(&win_token)
    .json(&json!({"payload": crate::sync_bundle::encrypt_sync_bundle(&win.build_non_sensitive_payload(false).await.unwrap(), &key).unwrap(), "expectedRevision": 0}))
    .send().await.unwrap();
  assert_eq!(stale.status().as_u16(), 409, "stale empty end cannot overwrite the source snapshot");
  let still: Value = http.get(format!("{url}/v1/snapshot")).bearer_auth(&mac_token)
    .send().await.unwrap().json().await.unwrap();
  assert_eq!(still["revision"].as_u64().unwrap(), rev);

  let beat = crate::sync_bundle::encrypt_sync_event_json(
    &crate::self_hosted_sync::SyncEventPayload::SeatDirectoryUpsert {
      device_id: mac_device.clone(),
      seats: payload.seat_directory.clone(),
      updated_at_ms: now_ms() + 1,
    },
    &key,
    "diehao-self-hosted-v1",
  )
  .unwrap();
  for _ in 0..2 {
    let r: Value = http.post(format!("{url}/v1/events")).bearer_auth(&mac_token)
      .json(&json!({"events": [{"eventId": "h46-beat-1", "kind": "seat_directory_upsert", "entityId": mac_device, "ciphertext": beat}]}))
      .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    let _ = r;
  }
  let forged = crate::sync_bundle::encrypt_sync_event_json(
    &crate::self_hosted_sync::SyncEventPayload::SeatDirectoryUpsert {
      device_id: mac_device.clone(),
      seats: payload.seat_directory.clone(),
      updated_at_ms: now_ms() + 2,
    },
    &key,
    "diehao-self-hosted-v1",
  )
  .unwrap();
  http.post(format!("{url}/v1/events")).bearer_auth(&win_token)
    .json(&json!({"events": [{"eventId": "h46-forged-1", "kind": "seat_directory_upsert", "entityId": mac_device, "ciphertext": forged}]}))
    .send().await.unwrap().error_for_status().unwrap();
  let events: Value = http.get(format!("{url}/v1/events?since=0&limit=200")).bearer_auth(&win_token)
    .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
  let list = events["events"].as_array().unwrap();
  assert_eq!(list.iter().filter(|e| e["eventId"] == "h46-beat-1").count(), 1, "server dedupes replayed event id");
  let mut accepted = 0;
  let mut dir: Vec<SeatDirectoryEntry> = Vec::new();
  for env in list {
    let payload = crate::self_hosted_sync::decrypt_event_payload(env["ciphertext"].as_str().unwrap(), &key).unwrap();
    if let crate::self_hosted_sync::SyncEventPayload::SeatDirectoryUpsert { device_id, seats, .. } = payload {
      if seat_directory_event_authentic(&device_id, &seats, env["deviceId"].as_str().unwrap()) {
        accepted += 1;
        merge_seat_directory(&mut dir, seats, &win_device);
      }
    }
  }
  assert_eq!(accepted, 1, "forged heartbeat from the Windows device is rejected");
  assert_eq!(dir.len(), 8);

  let member_id = member["id"].as_str().unwrap();
  http.post(format!("{url}/v1/team/members/{member_id}/disable")).bearer_auth(&mac_token)
    .send().await.unwrap().error_for_status().unwrap();
  let revoked = http.get(format!("{url}/v1/snapshot")).bearer_auth(&win_token).send().await.unwrap();
  assert_eq!(revoked.status().as_u16(), 401, "disabled member loses access immediately");
  let _ = (std::fs::remove_dir_all(mac_root), std::fs::remove_dir_all(win_root));
}
