use crate::session_manager::SessionManager;
use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

fn read(dir: &Path, file: &str, schema: &str) -> Option<Value> {
    let path = dir.join(file);
    if dir.is_symlink() || path.is_symlink() || !path.is_file() {
        return None;
    }
    let mut raw = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(2_000_001)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() > 2_000_000 {
        return None;
    }
    let mut data: Value = serde_json::from_slice(&raw).ok()?;
    if data["schema"] != schema || data["cards"].as_array()?.len() > 1500 {
        return None;
    }
    data.as_object_mut()?.retain(|k, _| {
        matches!(
            k.as_str(),
            "schema" | "date" | "cards" | "layers" | "relations"
        )
    });
    Some(data)
}

// Only the two agreed, fixed data files. Never import scripts, HTML or arbitrary paths.
#[tauri::command]
pub async fn prism_read_libraries(
    app: AppHandle,
    webview: tauri::Webview,
    mgr: State<'_, Arc<SessionManager>>,
) -> Result<Value, String> {
    crate::require_manager_webview(&webview)?;
    mgr.require_team_admin("读取本机折光知识卡").await?;
    let local = app
        .path()
        .app_data_dir()
        .ok()
        .map(|p| p.join("prism-local-library"));
    let result = tauri::async_runtime::spawn_blocking(move || {
        let offline = local
            .as_ref()
            .and_then(|p| read(p, "offline-v1.json", "zheguang-offline/v1"));
        let codex = local.and_then(|p| read(&p, "codex-v1.json", "prism-codex/v1"));
        serde_json::json!({"offline":offline,"codex":codex})
    })
    .await
    .map_err(|_| "知识卡读取失败".to_string())?;
    mgr.require_team_admin("读取本机折光知识卡").await?;
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_schema_and_size_only() {
        let root = std::env::temp_dir().join(format!("p2-kb-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let file = root.join("test.json");
        std::fs::write(&file, br#"{"schema":"demo","cards":[],"other":1}"#).unwrap();
        assert!(read(&root, "test.json", "demo")
            .unwrap()
            .get("other")
            .is_none());
        assert!(read(&root, "test.json", "wrong").is_none());
        std::fs::write(&file, vec![b' '; 2_000_001]).unwrap();
        assert!(read(&root, "test.json", "demo").is_none());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
