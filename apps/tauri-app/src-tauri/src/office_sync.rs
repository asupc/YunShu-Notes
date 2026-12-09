use notify::{EventKind, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "android"))]
use tauri_plugin_opener::OpenerExt;

static ACTIVE_WATCHERS: OnceLock<Mutex<HashMap<String, Sender<()>>>> = OnceLock::new();

fn active_watchers() -> &'static Mutex<HashMap<String, Sender<()>>> {
    ACTIVE_WATCHERS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeStatusEvent {
    pub node_id: String,
    pub state: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresignResponse {
    already_exists: bool,
    storage_key: String,
    upload_url: Option<String>,
}

fn is_valid_node_id(node_id: &str) -> bool {
    !node_id.is_empty()
        && node_id.len() <= 64
        && node_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_bytes_and_sha256_with_retry(path: &Path) -> Result<(Vec<u8>, String), String> {
    for attempt in 0..5 {
        match fs::read(path) {
            Ok(bytes) => {
                let mut hasher = Sha256::new();
                hasher.update(&bytes);
                let hash = hex::encode(hasher.finalize());
                return Ok((bytes, hash));
            }
            Err(_) if attempt < 4 => {
                std::thread::sleep(Duration::from_millis(500));
            }
            Err(e) => return Err(format!("读取本地文件失败: {}", e)),
        }
    }
    Err("无法读取被占用的本地文件".to_string())
}

fn is_office_temp_file(name: &str) -> bool {
    name.starts_with("~$")
        || name.starts_with("~WRL")
        || name.ends_with(".tmp")
        || name.ends_with(".TMP")
}

#[tauri::command]
pub async fn open_office_node(
    app: AppHandle,
    node_id: String,
    file_name: String,
    download_url: String,
    sha256: String,
    base_version: i32,
    api_base: String,
    auth_token: String,
) -> Result<String, String> {
    if !is_valid_node_id(&node_id) {
        return Err("非法的文档节点 ID".to_string());
    }

    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("获取本地缓存目录失败: {}", e))?;
    let node_dir: PathBuf = cache_root.join("office_workspace").join(&node_id);
    fs::create_dir_all(&node_dir).map_err(|e| format!("创建节点缓存目录失败: {}", e))?;

    let safe_file_name = Path::new(&file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.docx")
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    let local_path = node_dir.join(&safe_file_name);

    let need_download = match read_bytes_and_sha256_with_retry(&local_path) {
        Ok((_, local_hash)) => local_hash != sha256,
        Err(_) => true,
    };

    if need_download {
        let resp = reqwest::get(&download_url)
            .await
            .map_err(|e| format!("下载文件失败: {}", e))?
            .error_for_status()
            .map_err(|e| format!("服务端拒绝下载或链接已过期: {}", e))?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取下载流失败: {}", e))?;
        fs::write(&local_path, &bytes).map_err(|e| format!("写入本地缓存失败: {}", e))?;
    }

    let path_str = local_path.to_string_lossy().to_string();

    // 桌面端通过 tauri-plugin-opener 直接唤起本机 Office；
    // Android 端由前端拿到本地缓存路径后调用原生 FileProvider + Intent 唤起 WPS / Office
    #[cfg(not(target_os = "android"))]
    {
        app.opener()
            .open_path(&path_str, None::<&str>)
            .map_err(|e| format!("唤起本机 Office 失败: {}", e))?;
    }

    let _ = app.emit(
        "office:status",
        OfficeStatusEvent {
            node_id: node_id.clone(),
            state: "editing_local".to_string(),
            message: "已调用本机 Office 打开，保存后将自动同步回云端".to_string(),
        },
    );

    // 替换旧监听线程（确保刷新后的 auth_token 与最新 base_version 生效，避免线程泄漏与 401/409）
    let (stop_tx, stop_rx) = channel::<()>();
    {
        let mut guard = match active_watchers().lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(old_stop) = guard.insert(node_id.clone(), stop_tx) {
            let _ = old_stop.send(());
        }
    }

    let watch_dir = node_dir.clone();
    let target_file = local_path.clone();
    let target_name = safe_file_name.clone();
    let app_clone = app.clone();
    let watched_node_id = node_id.clone();

    std::thread::spawn(move || {
        let (tx, rx) = channel();
        let Ok(mut watcher) = notify::recommended_watcher(tx) else {
            return;
        };
        if watcher
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .is_err()
        {
            return;
        }

        let http_client = reqwest::Client::new();
        let mut last_synced_hash = sha256;
        let mut current_version = base_version;
        let debounce = Duration::from_millis(900);
        let tick = Duration::from_millis(200);
        let mut pending_since: Option<Instant> = None;

        loop {
            match stop_rx.try_recv() {
                Ok(_) | Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
            }

            match rx.recv_timeout(tick) {
                Ok(Ok(event)) => {
                    let relevant = matches!(
                        event.kind,
                        EventKind::Modify(_) | EventKind::Create(_) | EventKind::Any
                    );
                    if relevant {
                        let matched = event.paths.iter().any(|p| {
                            let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
                                return false;
                            };
                            !is_office_temp_file(fname) && fname == target_name
                        });
                        if matched {
                            pending_since = Some(Instant::now());
                        }
                    }
                }
                Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }

            let Some(since) = pending_since else {
                continue;
            };
            if since.elapsed() < debounce {
                continue;
            }
            pending_since = None;

            // 单次读取并计算 SHA-256，消除哈希与上传字节不一致的 TOCTOU 竞态
            let Ok((bytes, new_hash)) = read_bytes_and_sha256_with_retry(&target_file) else {
                continue;
            };
            if new_hash == last_synced_hash {
                continue;
            }

            let _ = app_clone.emit(
                "office:status",
                OfficeStatusEvent {
                    node_id: watched_node_id.clone(),
                    state: "uploading".to_string(),
                    message: "检测到保存变更，正在自动上传新版本...".to_string(),
                },
            );

            let upload_result: Result<i32, String> = tauri::async_runtime::block_on(async {
                let lower_name = target_name.to_lowercase();
                let mime = if lower_name.ends_with(".xlsx") {
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                } else if lower_name.ends_with(".xls") {
                    "application/vnd.ms-excel"
                } else if lower_name.ends_with(".doc") {
                    "application/msword"
                } else if lower_name.ends_with(".pdf") {
                    "application/pdf"
                } else {
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                };

                let presign: PresignResponse = http_client
                    .post(format!("{}/api/v1/files/presign", api_base))
                    .bearer_auth(&auth_token)
                    .json(&serde_json::json!({
                        "nodeId": watched_node_id,
                        "fileName": target_name,
                        "fileSize": bytes.len(),
                        "sha256": new_hash,
                        "mimeType": mime
                    }))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?
                    .error_for_status()
                    .map_err(|e| format!("申请上传签名失败: {}", e))?
                    .json()
                    .await
                    .map_err(|e| e.to_string())?;

                if !presign.already_exists {
                    if let Some(url) = presign.upload_url {
                        http_client
                            .put(url)
                            .header("Content-Type", mime)
                            .body(bytes.clone())
                            .send()
                            .await
                            .map_err(|e| e.to_string())?
                            .error_for_status()
                            .map_err(|e| format!("上传文件内容失败: {}", e))?;
                    }
                }

                let commit_resp = http_client
                    .post(format!("{}/api/v1/files/commit", api_base))
                    .bearer_auth(&auth_token)
                    .json(&serde_json::json!({
                        "nodeId": watched_node_id,
                        "baseVersion": current_version,
                        "storageKey": presign.storage_key,
                        "fileName": target_name,
                        "mimeType": mime,
                        "fileSize": bytes.len(),
                        "sha256": new_hash,
                        "deviceName": if cfg!(target_os = "android") { "Android 端" } else { "Windows 桌面端" }
                    }))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;

                if commit_resp.status().as_u16() == 409 {
                    let _ = http_client
                        .post(format!("{}/api/v1/files/commit", api_base))
                        .bearer_auth(&auth_token)
                        .json(&serde_json::json!({
                            "nodeId": watched_node_id,
                            "baseVersion": current_version,
                            "storageKey": presign.storage_key,
                            "fileName": target_name,
                            "mimeType": mime,
                            "fileSize": bytes.len(),
                            "sha256": new_hash,
                            "deviceName": if cfg!(target_os = "android") { "Android 端（冲突副本）" } else { "Windows 桌面端（冲突副本）" },
                            "forceConflictCopy": true
                        }))
                        .send()
                        .await;
                    return Err("conflict".to_string());
                }

                commit_resp
                    .error_for_status()
                    .map_err(|e| format!("提交文件版本失败: {}", e))?;

                Ok(current_version + 1)
            });

            match upload_result {
                Ok(next_ver) => {
                    last_synced_hash = new_hash;
                    current_version = next_ver;
                    let _ = app_clone.emit(
                        "office:status",
                        OfficeStatusEvent {
                            node_id: watched_node_id.clone(),
                            state: "synced".to_string(),
                            message: format!("已自动同步至云端（v{}）", next_ver),
                        },
                    );
                }
                Err(code) if code == "conflict" => {
                    let _ = app_clone.emit(
                        "office:status",
                        OfficeStatusEvent {
                            node_id: watched_node_id.clone(),
                            state: "conflict".to_string(),
                            message: "检测到云端版本冲突，已自动为你创建冲突副本".to_string(),
                        },
                    );
                }
                Err(err) => {
                    let _ = app_clone.emit(
                        "office:status",
                        OfficeStatusEvent {
                            node_id: watched_node_id.clone(),
                            state: "error".to_string(),
                            message: format!("自动回传失败: {}", err),
                        },
                    );
                }
            }
        }
    });

    Ok(path_str)
}
