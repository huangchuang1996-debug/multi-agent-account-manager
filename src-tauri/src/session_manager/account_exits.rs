use super::*;
use futures_util::{stream, StreamExt};
use std::net::IpAddr;

// Raw addresses and proxy URLs never cross IPC. Group numbers are local to one scan.
#[derive(serde::Serialize)]
pub(crate) struct ExitStatus {
  uuid: String,
  state: &'static str,
  group: usize,
  count: usize,
}

#[derive(Clone, Copy)]
enum Observation {
  Address(IpAddr),
  Failed,
  Unknown,
}

fn classify(rows: Vec<(String, Observation)>) -> Vec<ExitStatus> {
  let mut groups = std::collections::HashMap::new();
  let mut complete = true;
  let mut family = None;
  for (_, result) in &rows {
    if let Observation::Address(ip) = result {
      complete &= *family.get_or_insert(ip.is_ipv4()) == ip.is_ipv4();
      let number = groups.len() + 1;
      groups.entry(*ip).or_insert((number, 0)).1 += 1;
    } else {
      complete = false;
    }
  }
  rows
    .into_iter()
    .map(|(uuid, result)| {
      let (state, group, count) = match result {
        Observation::Address(ip) => {
          let (group, count) = groups[&ip];
          let state = if count > 1 {
            "shared"
          } else if complete {
            "unique"
          } else {
            "unknown"
          };
          (state, group, count)
        }
        Observation::Failed => ("failed", 0, 0),
        Observation::Unknown => ("unknown", 0, 0),
      };
      ExitStatus {
        uuid,
        state,
        group,
        count,
      }
    })
    .collect()
}

fn usable_address(ip: IpAddr) -> bool {
  if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
    return false;
  }
  match ip {
    IpAddr::V4(v4) => {
      !v4.is_private()
        && !v4.is_link_local()
        && !v4.is_documentation()
        && !matches!(
          v4.octets(),
          [0 | 240..=255, ..] | [100, 64..=127, ..] | [198, 18..=19, ..]
        )
    }
    IpAddr::V6(v6) => {
      (v6.segments()[0] & 0xe000) == 0x2000 && !matches!(v6.segments(), [0x2001, 0xdb8, ..])
    }
  }
}

async fn observe(raw: &str) -> Observation {
  if let Some((ip, _)) = platform::probe_proxy_exit_ip(raw).await {
    if let Ok(ip) = ip.parse::<IpAddr>() {
      let ip = ip.to_canonical();
      if usable_address(ip) {
        return Observation::Address(ip);
      }
    }
    return Observation::Unknown;
  }
  // An unavailable IP lookup alone is insufficient evidence of a broken route.
  match platform::test_proxy_node_latency(raw).await {
    Ok(test) if test.ok || test.status_code.is_some_and(|code| code != 407) => Observation::Unknown,
    _ => Observation::Failed,
  }
}

impl SessionManager {
  // Avoid exercising the live pool's failover/rotation state during a diagnostic.
  fn exit_route(store: &AccountsStoreFile, a: &AccountRecord) -> Result<String, Observation> {
    if a.uuid.trim().is_empty()
      || store
        .accounts
        .iter()
        .filter(|other| other.uuid.eq_ignore_ascii_case(&a.uuid))
        .nth(1)
        .is_some()
    {
      return Err(Observation::Unknown);
    }
    let url = if let Some(pool) = a.proxy_pool_id.as_deref() {
      let (_, nodes, index, pinned, rotating) = Self::resolve_account_pool_route_candidates(
        store,
        pool,
        &a.uuid,
        a.provider_id.as_str(),
        Some(&a.alias),
        a.proxy_session_nonce.as_deref(),
        a.proxy_pool_node_id.as_deref(),
        false,
      )
      .ok()
      .flatten()
      .ok_or(Observation::Failed)?;
      if !pinned && (rotating || nodes.len() > 1) {
        return Err(Observation::Unknown);
      }
      nodes[index].2.to_string()
    } else if a.proxy_via_relay
      && store.settings.relay_proxy.enabled
      && a
        .proxy_url
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
    {
      crate::singbox_sidecar::get_chained_account_proxy(&a.uuid)
        .ok_or(Observation::Failed)?
        .to_string()
    } else {
      Self::resolve_account_effective_proxy(store, a)
        .map_err(|_| Observation::Failed)?
        .map(|url| url.to_string())
        .unwrap_or_default()
    };
    if platform::proxy_url_has_rand_template(&url) {
      return Err(Observation::Unknown);
    }
    Ok(url)
  }

  pub(crate) async fn check_account_exits(&self) -> Vec<ExitStatus> {
    let routes = {
      let locked = self.inner.lock().await;
      locked
        .store
        .accounts
        .iter()
        .map(|a| (a.uuid.clone(), Self::exit_route(&locked.store, a)))
        .collect::<Vec<_>>()
    };
    let rows = stream::iter(routes)
      .map(|(uuid, route)| async move {
        let result = match route {
          Ok(raw) => observe(&raw).await,
          Err(status) => status,
        };
        (uuid, result)
      })
      .buffered(6)
      .collect()
      .await;
    classify(rows)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  fn ip(n: u8) -> Observation {
    Observation::Address(IpAddr::from([192, 0, 2, n]))
  }
  fn check(values: &[Observation]) -> Vec<ExitStatus> {
    classify(
      values
        .iter()
        .enumerate()
        .map(|(i, x)| (i.to_string(), *x))
        .collect(),
    )
  }
  #[test]
  fn shared_and_unique_without_exposing_ip() {
    let result = check(&[ip(1), ip(2), ip(1)]);
    assert_eq!(result[0].state, "shared");
    assert_eq!(result[2].count, 2);
    assert_eq!(result[2].group, result[0].group);
    assert_eq!(result[1].state, "unique");
    assert!(!serde_json::to_string(&result).unwrap().contains("192.0.2."));
  }
  #[test]
  fn incomplete_or_mixed_scans_never_claim_unique() {
    for missing in [
      Observation::Unknown,
      Observation::Failed,
      Observation::Address("2001:db8::1".parse().unwrap()),
    ] {
      let result = check(&[ip(1), missing, ip(2), ip(2)]);
      assert_eq!(result[0].state, "unknown");
      assert_eq!(result[2].state, "shared");
    }
    assert_eq!(check(&[Observation::Failed])[0].state, "failed");
  }
  #[test]
  fn reject_non_public_lookup_results() {
    for value in [
      "127.0.0.1",
      "10.0.0.1",
      "100.64.0.1",
      "192.0.2.99",
      "::1",
      "fe80::1",
      "fd00::1",
    ] {
      assert!(!usable_address(value.parse().unwrap()));
    }
  }
  #[tokio::test]
  async fn unavailable_proxy_does_not_fall_back_to_system() {
    assert!(matches!(observe("http://127.0.0.1:0").await, Observation::Failed));
  }
  #[tokio::test]
  #[ignore = "manual HTTPS check on the Mac, no account data"]
  async fn system_network_smoke() {
    let results = futures_util::future::join_all((0..6).map(|_| observe(""))).await;
    let rows = check(&results);
    assert!(rows.iter().all(|row| row.count == 6 && row.state == "shared"));
  }
}
