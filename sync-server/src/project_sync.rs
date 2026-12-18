//! Project-only CAS stream. This is deliberately separate from the team-wide
//! account snapshot: a project sync never rewrites a chat, auth, or device.
use super::*;

fn identity(
  state: &AppState,
  headers: &HeaderMap,
  profile: &str,
) -> Result<AuthedDevice, Response> {
  let user = authenticate_request(state, headers, None)?;
  require_admin(&user)?;
  if profile.len() != 64 || !profile.bytes().all(|b| b.is_ascii_hexdigit()) {
    return Err(json_error(
      StatusCode::BAD_REQUEST,
      "bad_profile",
      "项目工作区无效",
    ));
  }
  Ok(user)
}
fn database_error() -> Response {
  json_error(
    StatusCode::INTERNAL_SERVER_ERROR,
    "project_db",
    "项目服务暂不可用",
  )
}
fn channel(user: &AuthedDevice, profile: &str) -> String {
  sha256_hex(format!("{}:{profile}", user.user_id).as_bytes())
}
pub(super) async fn read(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(profile): Path<String>,
) -> Result<Json<Value>, Response> {
  let user = identity(&state, &headers, &profile)?;
  let conn = state.db.lock().map_err(|_| database_error())?;
  let (revision, ciphertext): (i64, Option<String>) = conn
    .query_row(
      "SELECT revision,ciphertext FROM project_shelves WHERE user_id=?1 AND profile=?2",
      params![user.user_id, profile],
      |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|_| database_error())?
    .unwrap_or_default();
  Ok(Json(
    json!({"channel":channel(&user,&profile),"revision":revision,"ciphertext":ciphertext}),
  ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Upload {
  expected_revision: i64,
  channel: String,
  ciphertext: String,
}

pub(super) async fn write(
  State(state): State<Arc<AppState>>,
  headers: HeaderMap,
  Path(profile): Path<String>,
  Json(data): Json<Upload>,
) -> Result<Json<Value>, Response> {
  let user = identity(&state, &headers, &profile)?;
  let key = channel(&user, &profile);
  let rev = data.expected_revision;
  if !(0..9_007_199_254_740_991).contains(&rev) || data.channel != key {
    return Err(json_error(
      StatusCode::CONFLICT,
      "wrong_channel",
      "工作区或版本已改变，请重新同步",
    ));
  }
  if data.ciphertext.is_empty()
    || data.ciphertext.len() > state.config.max_snapshot_bytes.min(1024 * 1024)
  {
    return Err(json_error(
      StatusCode::PAYLOAD_TOO_LARGE,
      "bad_size",
      "项目同步数据超出限制",
    ));
  }
  let conn = state.db.lock().map_err(|_| database_error())?;
  // INSERT only for the initial version. A stale client cannot recreate a
  // deleted shelf by supplying a non-zero revision.
  let changed=if rev==0 {
    conn.execute("INSERT OR IGNORE INTO project_shelves(user_id,profile,revision,ciphertext) VALUES (?1,?2,1,?3)",
       params![user.user_id,profile,data.ciphertext])
  } else {
    conn.execute("UPDATE project_shelves SET revision=revision+1,ciphertext=?3 WHERE user_id=?1 AND profile=?2 AND revision=?4",
       params![user.user_id,profile,data.ciphertext,rev])
  }.map_err(|_|database_error())?;
  if changed != 1 {
    return Err(json_error(
      StatusCode::CONFLICT,
      "project_conflict",
      "另一台设备刚更新了项目，请重新同步",
    ));
  }
  Ok(Json(json!({"channel":key,"revision":rev+1})))
}
