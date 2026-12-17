use serde::Serialize;
use sha2::{Digest, Sha256};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

pub struct PendingOpenFiles(pub Mutex<Vec<String>>);
pub struct PendingOpenFolders(pub Mutex<Vec<String>>);
pub struct AllowedDropPaths(pub Mutex<HashSet<String>>);

pub struct LocalMdWatcherHandle {
    pub _watcher: RecommendedWatcher,
    pub _stop_tx: mpsc::Sender<()>,
}

pub struct LocalMdWatcherState(pub Mutex<Option<LocalMdWatcherHandle>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOpenFilePayload {
    pub file_name: String,
    pub ext: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMarkdownMeta {
    pub exists: bool,
    pub size: u64,
    pub sha256: String,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMarkdownWriteResult {
    pub ok: bool,
    pub sha256: String,
    pub size: u64,
}

const TEXT_SYNC_EXTS: &[&str] = &[
    "md", "markdown",
    "txt", "log", "csv",
    "json", "xml", "yaml", "yml", "ini", "toml", "properties", "conf", "cfg", "env",
    "java", "cs", "cpp", "cc", "cxx", "c", "h", "hpp",
    "cshtml", "razor", "html", "htm", "css", "scss", "less",
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue", "svelte",
    "py", "rs", "go", "rb", "php", "sql", "sh", "bash", "ps1",
];
const SUPPORTED_EXTS: &[&str] = &[
    "md", "markdown",
    "txt", "log", "csv",
    "json", "xml", "yaml", "yml", "ini", "toml", "properties", "conf", "cfg", "env",
    "java", "cs", "cpp", "cc", "cxx", "c", "h", "hpp",
    "cshtml", "razor", "html", "htm", "css", "scss", "less",
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue", "svelte",
    "py", "rs", "go", "rb", "php", "sql", "sh", "bash", "ps1",
    "docx", "doc", "xlsx", "xls", "pdf",
];
const BLOCKED_EXEC_EXTS: &[&str] = &[
    "exe", "dll", "msi", "bat", "cmd", "com", "scr", "vbs", "vbe", "jse",
    "wsf", "wsh", "lnk", "reg", "sys", "pif", "cpl", "msp",
];
const MAX_LOCAL_OPEN_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB
const MAX_LOCAL_MD_BYTES: u64 = 20 * 1024 * 1024; // 20 MB

static CUSTOM_FORMATS: OnceLock<RwLock<Vec<String>>> = OnceLock::new();
static WORKSPACE_ROOTS: OnceLock<RwLock<Vec<PathBuf>>> = OnceLock::new();

fn workspace_roots_config_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return Some(PathBuf::from(appdata).join("YunShuNotes").join("workspace_roots.json"));
        }
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        return Some(PathBuf::from(xdg).join("YunShuNotes").join("workspace_roots.json"));
    }
    if let Ok(home) = std::env::var("HOME") {
        return Some(PathBuf::from(home).join(".config").join("YunShuNotes").join("workspace_roots.json"));
    }
    None
}

fn load_persisted_workspace_roots() -> Vec<PathBuf> {
    let Some(cfg_path) = workspace_roots_config_path() else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(cfg_path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Vec<String>>(&raw) else {
        return Vec::new();
    };
    parsed
        .into_iter()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .map(|p| std::fs::canonicalize(&p).unwrap_or(p))
        .collect()
}

fn workspace_roots_store() -> &'static RwLock<Vec<PathBuf>> {
    WORKSPACE_ROOTS.get_or_init(|| RwLock::new(load_persisted_workspace_roots()))
}

/// 登记由用户主动选择、拖拽或命令行右键打开的本地目录到工作区白名单（防御 XSS 任意磁盘读写）
pub fn authorize_workspace_root(dir: &Path) {
    if !dir.is_dir() {
        return;
    }
    let canon = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let mut guard = match workspace_roots_store().write() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    if !guard.iter().any(|p| p == &canon) {
        guard.push(canon);
        if let Some(cfg_path) = workspace_roots_config_path() {
            if let Some(parent) = cfg_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let list: Vec<String> = guard.iter().map(|p| normalize_local_path(p)).collect();
            if let Ok(json) = serde_json::to_string_pretty(&list) {
                let _ = std::fs::write(cfg_path, json);
            }
        }
    }
}

fn ensure_path_in_workspace(target: &Path, allow_missing_leaf: bool) -> Result<(), String> {
    let canon = if allow_missing_leaf && !target.exists() {
        let parent = target.parent().ok_or_else(|| "无法解析目标父目录".to_string())?;
        let canon_parent = std::fs::canonicalize(parent).map_err(|_| "目标父目录不存在".to_string())?;
        let leaf = target.file_name().ok_or_else(|| "非法文件名".to_string())?;
        canon_parent.join(leaf)
    } else {
        std::fs::canonicalize(target).map_err(|_| format!("本地路径不存在：{}", target.display()))?
    };

    let guard = match workspace_roots_store().read() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let in_root = guard.iter().any(|root| canon.starts_with(root));
    if !in_root {
        return Err("安全限制：目标路径不在已授权的本地工作区目录内，请先通过「打开目录」选择该目录".to_string());
    }
    Ok(())
}

fn custom_formats_config_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return Some(PathBuf::from(appdata).join("YunShuNotes").join("custom_file_formats.json"));
        }
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        return Some(PathBuf::from(xdg).join("YunShuNotes").join("custom_file_formats.json"));
    }
    if let Ok(home) = std::env::var("HOME") {
        return Some(PathBuf::from(home).join(".config").join("YunShuNotes").join("custom_file_formats.json"));
    }
    None
}

pub fn normalize_custom_format(raw: &str) -> Option<String> {
    let clean = raw
        .trim()
        .trim_start_matches('*')
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 32 {
        return None;
    }
    if !clean.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+')) {
        return None;
    }
    if BLOCKED_EXEC_EXTS.contains(&clean.as_str()) {
        return None;
    }
    Some(clean)
}

fn load_persisted_custom_formats() -> Vec<String> {
    let Some(cfg_path) = custom_formats_config_path() else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(cfg_path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Vec<String>>(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in parsed {
        if let Some(clean) = normalize_custom_format(&item) {
            if !out.contains(&clean) {
                out.push(clean);
            }
        }
    }
    out
}

fn custom_formats_store() -> &'static RwLock<Vec<String>> {
    CUSTOM_FORMATS.get_or_init(|| RwLock::new(load_persisted_custom_formats()))
}

fn is_custom_format(key: &str) -> bool {
    let guard = match custom_formats_store().read() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.iter().any(|item| item == key)
}

/// 提取文件格式标识：常规文件取后缀（如 a.csproj -> csproj），点开头文件取去点名称（如 .gitignore -> gitignore），无后缀文件取文件名（如 Dockerfile -> dockerfile）
pub fn extract_file_format_key(path: &Path) -> Option<String> {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        let lower = ext.to_ascii_lowercase();
        if !lower.is_empty() {
            return Some(lower);
        }
    }
    let name = path.file_name()?.to_str()?;
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(stripped) = trimmed.strip_prefix('.') {
        if !stripped.is_empty() {
            return Some(stripped.to_ascii_lowercase());
        }
    }
    Some(trimmed.to_ascii_lowercase())
}

pub fn is_supported_extension(path: &Path) -> Option<String> {
    let key = extract_file_format_key(path)?;
    if SUPPORTED_EXTS.contains(&key.as_str()) || is_custom_format(&key) {
        Some(key)
    } else {
        None
    }
}

fn ensure_markdown_path(path: &Path) -> Result<(), String> {
    let key = extract_file_format_key(path).unwrap_or_default();
    if !TEXT_SYNC_EXTS.contains(&key.as_str()) && !is_custom_format(&key) {
        return Err(format!("安全限制：本地双向同步暂不支持 .{key} 文件，可在「设置 → 默认打开方式」中自定义添加"));
    }
    Ok(())
}

/// 同步前端自定义文件格式列表（如 .gitignore / .csproj / Dockerfile）至桌面端内存与本地配置文件
#[tauri::command]
pub fn set_custom_file_formats(formats: Vec<String>) -> Result<usize, String> {
    let mut cleaned: Vec<String> = Vec::new();
    for item in formats {
        if let Some(norm) = normalize_custom_format(&item) {
            if !cleaned.contains(&norm) {
                cleaned.push(norm);
            }
        }
    }
    let count = cleaned.len();
    {
        let mut guard = match custom_formats_store().write() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        *guard = cleaned.clone();
    }
    if let Some(cfg_path) = custom_formats_config_path() {
        if let Some(parent) = cfg_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&cleaned) {
            let _ = std::fs::write(cfg_path, json);
        }
    }
    Ok(count)
}

fn normalize_newlines(raw: &str) -> String {
    raw.strip_prefix('\u{FEFF}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
}

fn sha256_hex_str(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "md" | "markdown" => "text/markdown",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "doc" => "application/msword",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "xls" => "application/vnd.ms-excel",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// 从启动命令行参数中收集所有存在且受支持的本地文件路径
pub fn collect_supported_file_args_from_strs(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in args.iter().skip(1) {
        if raw.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(raw);
        if candidate.is_file() && is_supported_extension(&candidate).is_some() {
            let text = normalize_local_path(&candidate);
            if !out.contains(&text) {
                out.push(text);
            }
        }
    }
    out
}

pub fn collect_supported_file_args() -> Vec<String> {
    let args: Vec<String> = std::env::args_os()
        .map(|s| s.to_string_lossy().to_string())
        .collect();
    collect_supported_file_args_from_strs(&args)
}

/// 从命令行参数中收集所有存在的本地目录路径（用于文件夹右键「使用云树笔记打开」）
pub fn collect_folder_args_from_strs(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in args.iter().skip(1) {
        if raw.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(raw);
        if candidate.is_dir() {
            authorize_workspace_root(&candidate);
            let text = normalize_local_path(&candidate);
            if !out.contains(&text) {
                out.push(text);
            }
        }
    }
    out
}

pub fn collect_folder_args() -> Vec<String> {
    let args: Vec<String> = std::env::args_os()
        .map(|s| s.to_string_lossy().to_string())
        .collect();
    collect_folder_args_from_strs(&args)
}

/// 取出启动时通过系统「打开方式」传入的待打开文件列表
#[tauri::command]
pub fn take_pending_open_files(state: State<'_, PendingOpenFiles>) -> Vec<String> {
    let mut guard = match state.0.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    std::mem::take(&mut *guard)
}

/// 取出启动或二次唤起时通过文件夹右键菜单传入的待打开目录列表
#[tauri::command]
pub fn take_pending_open_folders(state: State<'_, PendingOpenFolders>) -> Vec<String> {
    let mut guard = match state.0.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    std::mem::take(&mut *guard)
}

/// 安全读取由系统「打开方式」传入的本地文件（仅限白名单扩展名，上限 100 MB）
#[tauri::command]
pub fn read_local_open_file(path: String) -> Result<LocalOpenFilePayload, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err(format!("本地文件不存在：{path}"));
    }
    let ext = is_supported_extension(&file_path)
        .ok_or_else(|| "暂不支持该文件格式，可在「设置 → 默认打开方式」中自定义添加".to_string())?;
    let meta = std::fs::metadata(&file_path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_LOCAL_OPEN_FILE_BYTES {
        return Err("文件超过 100 MB 限制，请直接从网页端或文档区上传".to_string());
    }
    let bytes = std::fs::read(&file_path).map_err(|e| format!("读取本地文件失败：{e}"))?;
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文件")
        .to_string();

    Ok(LocalOpenFilePayload {
        file_name,
        mime_type: mime_for_ext(&ext).to_string(),
        ext,
        bytes,
    })
}


/// 规范化本地路径（去除 Windows \\?\ 前缀，并将 \\?\UNC\ 还原为标准 \\server\share）
pub fn normalize_local_path(p: &Path) -> String {
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let text = resolved.to_string_lossy().to_string();
    if let Some(unc_rest) = text
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| text.strip_prefix(r"\\?\unc\"))
    {
        return format!(r"\\{unc_rest}");
    }
    if let Some(stripped) = text.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    text
}

/// 仅允许读取由操作系统原生 DragDrop 事件登记过的本地文件（上限 100 MB）
#[tauri::command]
pub fn read_local_drop_file(
    path: String,
    allowed: State<'_, AllowedDropPaths>,
) -> Result<LocalOpenFilePayload, String> {
    let is_allowed = {
        let guard = match allowed.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.contains(&path)
    };
    if !is_allowed {
        return Err("拒绝读取未通过拖拽授权的本地文件".to_string());
    }
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err(format!("本地文件不存在：{path}"));
    }
    let meta = std::fs::metadata(&file_path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_LOCAL_OPEN_FILE_BYTES {
        return Err("单个文件超过 100 MB 限制".to_string());
    }
    let bytes = std::fs::read(&file_path).map_err(|e| format!("读取本地文件失败：{e}"))?;
    let ext = extract_file_format_key(&file_path).unwrap_or_default();
    let mime_type = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        _ => mime_for_ext(&ext),
    };
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文件")
        .to_string();

    Ok(LocalOpenFilePayload {
        file_name,
        ext,
        mime_type: mime_type.to_string(),
        bytes,
    })
}

/// 读取已关联本地 Markdown 文件的内容与规范化（LF）SHA-256 哈希
#[tauri::command]
pub fn read_local_markdown_meta(path: String) -> Result<LocalMarkdownMeta, String> {
    let file_path = PathBuf::from(&path);
    ensure_markdown_path(&file_path)?;
    if !file_path.is_file() {
        return Ok(LocalMarkdownMeta {
            exists: false,
            size: 0,
            sha256: String::new(),
            text: String::new(),
        });
    }
    let meta = std::fs::metadata(&file_path).map_err(|e| format!("读取本地文件信息失败：{e}"))?;
    if meta.len() > MAX_LOCAL_MD_BYTES {
        return Err("本地 Markdown 文件超过 20 MB，已跳过自动同步".to_string());
    }
    // 外部软件（VS Code / Typora / Notepad++ 等）保存瞬间可能短暂占用文件句柄，做短暂退避重试
    let mut last_err = None;
    let mut bytes_opt = None;
    for attempt in 0..4 {
        match std::fs::read(&file_path) {
            Ok(b) => {
                bytes_opt = Some(b);
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
        }
    }
    let bytes = bytes_opt.ok_or_else(|| {
        format!(
            "读取本地 Markdown 文件失败：{}",
            last_err.map(|e| e.to_string()).unwrap_or_else(|| "文件被占用".to_string())
        )
    })?;
    let raw_text = String::from_utf8_lossy(&bytes).to_string();
    let normalized = normalize_newlines(&raw_text);
    let sha256 = sha256_hex_str(&normalized);

    Ok(LocalMarkdownMeta {
        exists: true,
        size: meta.len(),
        sha256,
        text: normalized,
    })
}

/// 原子写回本地 Markdown 文件（仅限 .md / .markdown，先写临时文件再替换，防止中断损坏原文件）
#[tauri::command]
pub fn write_local_markdown_file(path: String, content: String) -> Result<LocalMarkdownWriteResult, String> {
    let file_path = PathBuf::from(&path);
    ensure_markdown_path(&file_path)?;
    if let Some(parent) = file_path.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
    }

    let normalized = normalize_newlines(&content);
    let sha256 = sha256_hex_str(&normalized);
    let bytes = normalized.as_bytes();
    if bytes.len() as u64 > MAX_LOCAL_MD_BYTES {
        return Err("内容超过 20 MB，拒绝写入本地文件".to_string());
    }

    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("note.md");
    let tmp_path = file_path.with_file_name(format!(".{file_name}.yunshu-tmp"));

    if std::fs::write(&tmp_path, bytes).is_ok() {
        if let Err(rename_err) = std::fs::rename(&tmp_path, &file_path) {
            // Windows / SMB 目标文件已存在时 rename 可能失败，回退为直接覆写后删临时文件
            std::fs::write(&file_path, bytes)
                .map_err(|e| format!("覆盖写入本地文件失败：{e}（rename: {rename_err}）"))?;
            let _ = std::fs::remove_file(&tmp_path);
        }
    } else {
        // 部分 SMB 共享禁止创建临时点文件，回退为直接写入目标文件
        std::fs::write(&file_path, bytes).map_err(|e| format!("写入本地文件失败：{e}"))?;
    }

    Ok(LocalMarkdownWriteResult {
        ok: true,
        sha256,
        size: bytes.len() as u64,
    })
}

/// 冲突时将 A 设备本地 Markdown 原样备份到同目录（原文件名.conflict-<suffix>.md）
#[tauri::command]
pub fn backup_local_markdown_conflict(path: String, suffix: String) -> Result<String, String> {
    let file_path = PathBuf::from(&path);
    ensure_markdown_path(&file_path)?;
    if !file_path.is_file() {
        return Err("本地原文件不存在，无法生成冲突备份".to_string());
    }
    let stem = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note");
    let ext = file_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("md");
    let safe_suffix: String = suffix
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    let final_suffix = if safe_suffix.is_empty() {
        "backup".to_string()
    } else {
        safe_suffix
    };
    let backup_path = file_path.with_file_name(format!("{stem}.conflict-{final_suffix}.{ext}"));
    std::fs::copy(&file_path, &backup_path).map_err(|e| format!("生成本地冲突备份失败：{e}"))?;
    Ok(backup_path.to_string_lossy().to_string())
}


/// 在系统文件管理器中打开已关联的本地 Markdown 所在目录并高亮选中该文件
#[tauri::command]
pub fn reveal_local_file_in_explorer(path: String) -> Result<(), String> {
    let file_path = PathBuf::from(&path);
    ensure_markdown_path(&file_path)?;

    let parent_dir = file_path
        .parent()
        .ok_or_else(|| "无法解析该文件的所在目录".to_string())?;
    if !file_path.is_file() && !parent_dir.exists() {
        return Err(format!("本地目录不存在：{}", parent_dir.display()));
    }

    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        if file_path.is_file() {
            Command::new("explorer")
                .arg(format!("/select,{}", file_path.to_string_lossy()))
                .spawn()
                .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        } else {
            Command::new("explorer")
                .arg(parent_dir)
                .spawn()
                .map_err(|e| format!("打开目录失败：{e}"))?;
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        if file_path.is_file() {
            Command::new("open")
                .args(["-R", &file_path.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("打开 Finder 失败：{e}"))?;
        } else {
            Command::new("open")
                .arg(parent_dir)
                .spawn()
                .map_err(|e| format!("打开目录失败：{e}"))?;
        }
        return Ok(());
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        use std::process::Command;
        Command::new("xdg-open")
            .arg(parent_dir)
            .spawn()
            .map_err(|e| format!("打开文件管理器失败：{e}"))?;
        return Ok(());
    }
}

/// 在 Windows 当前用户注册表（HKCU，无需管理员权限）中注册为 md/word/excel/pdf 打开方式与默认应用候选项
#[cfg(target_os = "windows")]
pub fn register_windows_file_associations_silent() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe_path = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => return,
    };
    let exe_str = exe_path.to_string_lossy().to_string();
    let open_cmd = format!("\"{exe_str}\" \"%1\"");
    let icon_val = format!("\"{exe_str}\",0");

    let run_reg = |args: &[&str]| {
        let _ = Command::new("reg")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    };

    // 若当前 exe 路径已注册过，跳过重复的 ProgID / 扩展名写入，但仍需补齐
    // 图标声明并通知 Shell 刷新——否则换 logo 后「默认应用」与文件图标停留在旧图。
    let existing = Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Classes\YunShuNotes.Document\shell\open\command",
            "/ve",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    if let Ok(out) = existing {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if stdout.contains(&exe_str) {
                // 仅当图标声明与期望值不一致时才重写并通知 Shell，
                // 避免每次启动都让资源管理器重载文件关联。
                if ensure_icon_registration(&exe_str, &run_reg) {
                    notify_shell_assoc_changed();
                }
                return;
            }
        }
    }

    // 1. 注册 ProgID 与打开命令
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\YunShuNotes.Document",
        "/ve",
        "/d",
        "云树笔记文档",
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\YunShuNotes.Document\DefaultIcon",
        "/ve",
        "/d",
        &icon_val,
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\YunShuNotes.Document\shell\open\command",
        "/ve",
        "/d",
        &open_cmd,
        "/f",
    ]);

    // 2. 注册 Windows「默认应用」能力声明（设置 → 应用 → 默认应用可见）
    run_reg(&[
        "add",
        r"HKCU\Software\YunShuNotes\Capabilities",
        "/v",
        "ApplicationName",
        "/d",
        "云树笔记",
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\YunShuNotes\Capabilities",
        "/v",
        "ApplicationDescription",
        "/d",
        "云树笔记 — 跨端无限层级笔记与 Office / PDF 文档管理",
        "/f",
    ]);
    // 「设置 → 默认应用」列表里显示的应用图标读取 ApplicationIcon；
    // 缺这个值时 Windows 会退回缓存中的旧图标或通用图标。
    run_reg(&[
        "add",
        r"HKCU\Software\YunShuNotes\Capabilities",
        "/v",
        "ApplicationIcon",
        "/d",
        &icon_val,
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\RegisteredApplications",
        "/v",
        "YunShuNotes",
        "/d",
        r"Software\YunShuNotes\Capabilities",
        "/f",
    ]);

    // 3. 为每种扩展名写入 OpenWithProgids 与 Capabilities\FileAssociations
    for ext in SUPPORTED_EXTS {
        let dot_ext = format!(".{ext}");
        let open_with_key = format!(r"HKCU\Software\Classes\{dot_ext}\OpenWithProgids");
        run_reg(&[
            "add",
            &open_with_key,
            "/v",
            "YunShuNotes.Document",
            "/t",
            "REG_NONE",
            "/f",
        ]);
        run_reg(&[
            "add",
            r"HKCU\Software\YunShuNotes\Capabilities\FileAssociations",
            "/v",
            &dot_ext,
            "/d",
            "YunShuNotes.Document",
            "/f",
        ]);
    }

    // 通知资源管理器关联已变更：否则它会继续用 iconcache 里的旧图标，
    // 表现为换了 logo 但任务栏 / 默认应用 / 文件图标仍是旧图。
    notify_shell_assoc_changed();
}

/// 确保 DefaultIcon 与 Capabilities\ApplicationIcon 指向当前 exe 图标。
/// 返回 true 表示有值被改写（调用方据此决定是否通知 Shell 刷新）。
#[cfg(target_os = "windows")]
fn ensure_icon_registration(exe_str: &str, run_reg: impl Fn(&[&str])) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let expected = format!("\"{exe_str}\",0");

    // 读取注册表某个值当前的内容；键或值不存在时返回 None。
    // value 为 None 时查询键的默认值（/ve），否则查询具名值。
    let read_value = |key: &str, value: Option<&str>| -> Option<String> {
        let mut args = vec!["query", key];
        match value {
            Some(name) => args.extend(["/v", name]),
            None => args.push("/ve"),
        }
        let out = Command::new("reg")
            .args(&args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        // 形如 `    (Default)    REG_SZ    "C:\x\y.exe",0`
        text.lines()
            .find(|line| line.contains("REG_SZ"))
            .and_then(|line| line.split("REG_SZ").nth(1))
            .map(|s| s.trim().to_string())
    };

    let default_icon_key = r"HKCU\Software\Classes\YunShuNotes.Document\DefaultIcon";
    let mut changed = false;

    if read_value(default_icon_key, None).as_deref() != Some(expected.as_str()) {
        run_reg(&["add", default_icon_key, "/ve", "/d", &expected, "/f"]);
        changed = true;
    }
    if read_value(r"HKCU\Software\YunShuNotes\Capabilities", Some("ApplicationIcon"))
        .as_deref()
        != Some(expected.as_str())
    {
        run_reg(&[
            "add",
            r"HKCU\Software\YunShuNotes\Capabilities",
            "/v",
            "ApplicationIcon",
            "/d",
            &expected,
            "/f",
        ]);
        changed = true;
    }
    changed
}

/// 通知 Windows Shell 文件关联已变更，促使资源管理器重新读取图标。
#[cfg(target_os = "windows")]
fn notify_shell_assoc_changed() {
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    // SHCNF_IDLIST 时 dwItem1/dwItem2 传空指针即可；该调用无返回值。
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn notify_shell_assoc_changed() {}

#[cfg(not(target_os = "windows"))]
pub fn register_windows_file_associations_silent() {}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRelativeAssetPayload {
    pub base64: String,
    pub mime_type: String,
    pub file_name: String,
    pub resolved_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedDropMdFile {
    pub local_path: String,
    pub relative_dir: String,
    pub file_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedDropFolderPayload {
    pub root_name: String,
    pub files: Vec<ScannedDropMdFile>,
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn path_compare_key(p: &Path) -> String {
    let norm = normalize_local_path(p);
    #[cfg(target_os = "windows")]
    {
        norm.replace('/', "\\").to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        norm
    }
}

/// 监听所有已关联的本地双向同步文件，使用尾沿防抖（450ms）避免原子保存/临时文件替换丢事件，
/// 外部保存稳定后向前端派发 yunshu-local-md-changed 事件触发自动同步
#[tauri::command]
pub fn watch_local_markdown_files(
    app: AppHandle,
    state: State<LocalMdWatcherState>,
    paths: Vec<String>,
) -> Result<usize, String> {
    let mut target_map: HashMap<String, String> = HashMap::new();
    let mut parent_dirs: HashSet<PathBuf> = HashSet::new();

    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let pb = PathBuf::from(trimmed);
        if ensure_markdown_path(&pb).is_err() {
            continue;
        }
        if let Some(parent) = pb.parent() {
            if parent.exists() {
                parent_dirs.insert(parent.to_path_buf());
                target_map.insert(path_compare_key(&pb), trimmed.to_string());
            }
        }
    }

    let mut guard = match state.0.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };

    if target_map.is_empty() {
        *guard = None;
        return Ok(0);
    }

    let watched_count = target_map.len();
    let (ev_tx, ev_rx) = mpsc::channel::<(String, String)>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let app_handle = app.clone();

    // 独立尾沿防抖线程：同一文件在 450ms 内多次触发（如先清空再写入、或临时文件 rename 覆盖）
    // 仅在最后一次事件静默 450ms 后派发一次，确保读到外部软件完整落盘后的内容
    std::thread::spawn(move || {
        let debounce = Duration::from_millis(450);
        let tick = Duration::from_millis(120);
        let mut pending: HashMap<String, (String, Instant)> = HashMap::new();

        loop {
            match stop_rx.try_recv() {
                Ok(_) | Err(mpsc::TryRecvError::Disconnected) => break,
                Err(mpsc::TryRecvError::Empty) => {}
            }

            match ev_rx.recv_timeout(tick) {
                Ok((key, original_path)) => {
                    pending.insert(key, (original_path, Instant::now()));
                    while let Ok((k, orig)) = ev_rx.try_recv() {
                        pending.insert(k, (orig, Instant::now()));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }

            if pending.is_empty() {
                continue;
            }
            let now = Instant::now();
            let mut ready: Vec<(String, String)> = Vec::new();
            pending.retain(|k, (orig, ts)| {
                if now.duration_since(*ts) >= debounce {
                    ready.push((k.clone(), orig.clone()));
                    false
                } else {
                    true
                }
            });

            for (_, original_path) in ready {
                let payload = serde_json::json!({ "path": original_path });
                if let Ok(json) = serde_json::to_string(&payload) {
                    let js = format!(
                        "window.dispatchEvent(new CustomEvent('yunshu-local-md-changed', {{ detail: {json} }}));"
                    );
                    for (_, webview) in app_handle.webview_windows() {
                        let _ = webview.eval(&js);
                    }
                }
            }
        }
    });

    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        let Ok(event) = res else {
            return;
        };
        let is_write_like = matches!(
            event.kind,
            EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any
        );
        if !is_write_like {
            return;
        }
        for ev_path in event.paths {
            let key = path_compare_key(&ev_path);
            let Some(original_path) = target_map.get(&key) else {
                continue;
            };
            let _ = ev_tx.send((key, original_path.clone()));
        }
    })
    .map_err(|e| format!("创建本地文件监听器失败：{e}"))?;

    for dir in parent_dirs {
        let _ = watcher.watch(&dir, RecursiveMode::NonRecursive);
    }

    *guard = Some(LocalMdWatcherHandle {
        _watcher: watcher,
        _stop_tx: stop_tx,
    });
    Ok(watched_count)
}

/// 读取与本地 Markdown 同目录/相对路径下的本地图片，供桌面端预览或一键上传至云端
#[tauri::command]
pub fn read_local_relative_asset(
    md_path: String,
    rel_path: String,
) -> Result<LocalRelativeAssetPayload, String> {
    let md_pb = PathBuf::from(&md_path);
    ensure_markdown_path(&md_pb)?;
    let base_dir = md_pb
        .parent()
        .ok_or_else(|| "无法解析 Markdown 文件所在目录".to_string())?;

    let cleaned = rel_path
        .trim()
        .split('?')
        .next()
        .unwrap_or("")
        .split('#')
        .next()
        .unwrap_or("")
        .trim();
    if cleaned.is_empty() {
        return Err("相对路径为空".to_string());
    }

    let candidate = if Path::new(cleaned).is_absolute() {
        PathBuf::from(cleaned)
    } else {
        base_dir.join(cleaned)
    };

    if !candidate.exists() || !candidate.is_file() {
        return Err(format!("未找到本地图片：{}", candidate.display()));
    }

    let ext = candidate
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mime_type = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => return Err("仅支持读取常见图片格式的相对路径资源".to_string()),
    };

    let meta = std::fs::metadata(&candidate).map_err(|e| format!("读取图片元信息失败：{e}"))?;
    if meta.len() > MAX_LOCAL_MD_BYTES {
        return Err("本地图片超过 20MB 限制".to_string());
    }

    let bytes = std::fs::read(&candidate).map_err(|e| format!("读取本地图片失败：{e}"))?;
    let file_name = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image")
        .to_string();

    Ok(LocalRelativeAssetPayload {
        base64: encode_base64(&bytes),
        mime_type: mime_type.to_string(),
        file_name,
        resolved_path: normalize_local_path(&candidate),
    })
}

fn scan_dir_recursive(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<ScannedDropMdFile>,
) {
    const MAX_DEPTH: usize = 6;
    const MAX_FILES: usize = 120;
    if depth > MAX_DEPTH || out.len() >= MAX_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(current) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();

    for p in paths {
        if out.len() >= MAX_FILES {
            break;
        }
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
            continue;
        }
        if p.is_dir() {
            scan_dir_recursive(root, &p, depth + 1, out);
        } else if p.is_file() && ensure_markdown_path(&p).is_ok() {
            let rel_parent = p
                .parent()
                .and_then(|par| par.strip_prefix(root).ok())
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            out.push(ScannedDropMdFile {
                local_path: normalize_local_path(&p),
                relative_dir: rel_parent,
                file_name: name.to_string(),
            });
        }
    }
}

/// 递归扫描拖入的本地文件夹中的 Markdown 文件，并将它们加入拖拽白名单以便导入与双向同步
#[tauri::command]
pub fn scan_local_drop_folder(
    allowed: State<AllowedDropPaths>,
    dir_path: String,
) -> Result<ScannedDropFolderPayload, String> {
    let pb = PathBuf::from(&dir_path);
    let normalized = normalize_local_path(&pb);

    {
        let guard = match allowed.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if !guard.contains(&normalized) {
            return Err("安全限制：仅允许扫描通过拖拽传入的本地文件夹".to_string());
        }
    }

    if !pb.exists() || !pb.is_dir() {
        return Err("目标路径不是有效的本地文件夹".to_string());
    }

    let root_name = pb
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("导入目录")
        .to_string();

    let mut files = Vec::new();
    scan_dir_recursive(&pb, &pb, 0, &mut files);

    {
        let mut guard = match allowed.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        for f in &files {
            guard.insert(f.local_path.clone());
        }
    }

    Ok(ScannedDropFolderPayload { root_name, files })
}


/// 允许用户在设置页面按勾选的扩展名列表即时刷新 Windows 当前用户文件关联（HKCU，无需管理员权限）
#[tauri::command]
pub fn apply_windows_file_associations(extensions: Vec<String>) -> Result<usize, String> {
    let clean_exts: Vec<String> = extensions
        .into_iter()
        .filter_map(|e| {
            let lower = e.trim().trim_start_matches('*').trim_start_matches('.').to_ascii_lowercase();
            if SUPPORTED_EXTS.contains(&lower.as_str()) {
                Some(lower)
            } else {
                normalize_custom_format(&lower)
            }
        })
        .collect();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let exe_path = std::env::current_exe().map_err(|e| format!("获取程序路径失败：{e}"))?;
        let exe_str = exe_path.to_string_lossy().to_string();
        let open_cmd = format!("\"{exe_str}\" \"%1\"");
        let icon_val = format!("\"{exe_str}\",0");

        let run_reg = |args: &[&str]| {
            let _ = Command::new("reg")
                .args(args)
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        };

        run_reg(&["add", r"HKCU\Software\Classes\YunShuNotes.Document", "/ve", "/d", "云树笔记文档", "/f"]);
        run_reg(&["add", r"HKCU\Software\Classes\YunShuNotes.Document\DefaultIcon", "/ve", "/d", &icon_val, "/f"]);
        run_reg(&["add", r"HKCU\Software\Classes\YunShuNotes.Document\shell\open\command", "/ve", "/d", &open_cmd, "/f"]);
        run_reg(&["add", r"HKCU\Software\YunShuNotes\Capabilities", "/v", "ApplicationName", "/d", "云树笔记", "/f"]);
        run_reg(&["add", r"HKCU\Software\YunShuNotes\Capabilities", "/v", "ApplicationDescription", "/d", "云树笔记 — 跨端无限层级笔记、代码文本与 Office / PDF 文档管理", "/f"]);
        run_reg(&["add", r"HKCU\Software\YunShuNotes\Capabilities", "/v", "ApplicationIcon", "/d", &icon_val, "/f"]);
        run_reg(&["add", r"HKCU\Software\RegisteredApplications", "/v", "YunShuNotes", "/d", r"Software\YunShuNotes\Capabilities", "/f"]);

        for ext in &clean_exts {
            let dot_ext = format!(".{ext}");
            let open_with_key = format!(r"HKCU\Software\Classes\{dot_ext}\OpenWithProgids");
            run_reg(&["add", &open_with_key, "/v", "YunShuNotes.Document", "/t", "REG_NONE", "/f"]);
            run_reg(&["add", r"HKCU\Software\YunShuNotes\Capabilities\FileAssociations", "/v", &dot_ext, "/d", "YunShuNotes.Document", "/f"]);
        }
        // 用户手动「应用为默认」后立即让资源管理器重读图标。
        notify_shell_assoc_changed();
        return Ok(clean_exts.len());
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(clean_exts.len())
    }
}


// ================== 本地目录工作区（VS Code 风格资源管理器） ==================

const IGNORED_DIR_NAMES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".vs",
    ".idea",
    "node_modules",
    "target",
    "dist",
    "build",
    "bin",
    "obj",
    "__pycache__",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
];

const KNOWN_BINARY_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "icns", "tiff", "psd",
    "mp3", "wav", "flac", "ogg", "mp4", "mkv", "avi", "mov", "webm",
    "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "jar", "war",
    "exe", "dll", "so", "dylib", "pdb", "lib", "a", "o", "class", "pyc", "wasm",
    "ttf", "otf", "woff", "woff2", "eot",
    "db", "sqlite", "sqlite3", "bin", "dat",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
];

const MAX_WORKSPACE_TEXT_BYTES: u64 = 10 * 1024 * 1024; // 10 MB

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub ext: String,
    pub is_text: bool,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorkspaceFilePayload {
    pub file_name: String,
    pub ext: String,
    pub content: String,
    pub file_size: u64,
}

fn sniff_is_text_file(path: &Path, ext: &str, size: u64) -> bool {
    if TEXT_SYNC_EXTS.contains(&ext) || is_custom_format(ext) {
        return true;
    }
    if KNOWN_BINARY_EXTS.contains(&ext) || size > MAX_WORKSPACE_TEXT_BYTES {
        return false;
    }
    if size == 0 {
        return true;
    }
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 512];
    let Ok(n) = f.read(&mut buf) else {
        return false;
    };
    !buf[..n].contains(&0)
}

/// 唤起系统原生文件夹选择框（无需额外重型依赖，Windows/macOS/Linux 通用）
#[tauri::command]
pub fn pick_local_folder() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let ps_script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '选择要在云树笔记中打开的本地目录'
$dlg.UseDescriptionForTitle = $true
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
}
"#;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("无法打开文件夹选择框：{e}"))?;
        let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(None);
        }
        let pb = PathBuf::from(&raw);
        if pb.is_dir() {
            authorize_workspace_root(&pb);
            return Ok(Some(normalize_local_path(&pb)));
        }
        return Ok(None);
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let out = Command::new("osascript")
            .args(["-e", r#"POSIX path of (choose folder with prompt "选择要在云树笔记中打开的本地目录")"#])
            .output()
            .map_err(|e| format!("无法打开文件夹选择框：{e}"))?;
        if !out.status.success() {
            return Ok(None);
        }
        let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(None);
        }
        let pb = PathBuf::from(&raw);
        if pb.is_dir() {
            authorize_workspace_root(&pb);
            return Ok(Some(normalize_local_path(&pb)));
        }
        return Ok(None);
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        use std::process::Command;
        if let Ok(out) = Command::new("zenity")
            .args(["--file-selection", "--directory", "--title=选择要在云树笔记中打开的本地目录"])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !raw.is_empty() {
                    let pb = PathBuf::from(&raw);
                    if pb.is_dir() {
                        authorize_workspace_root(&pb);
                        return Ok(Some(normalize_local_path(&pb)));
                    }
                }
            }
            return Ok(None);
        }
        Err("当前系统未检测到文件夹选择框工具（zenity）".to_string())
    }
}

/// 懒加载读取本地目录的直接子项（目录在前、文件在后，自动跳过 .git/node_modules 等噪声目录）
#[tauri::command]
pub fn list_local_dir_entries(dir_path: String) -> Result<Vec<LocalDirEntry>, String> {
    let pb = PathBuf::from(&dir_path);
    if !pb.exists() || !pb.is_dir() {
        return Err(format!("本地目录不存在：{dir_path}"));
    }
    ensure_path_in_workspace(&pb, false)?;
    let read_dir = std::fs::read_dir(&pb).map_err(|e| format!("读取目录失败：{e}"))?;
    let mut entries: Vec<LocalDirEntry> = Vec::new();
    for item in read_dir.flatten() {
        let p = item.path();
        let name = match p.file_name().and_then(|n| n.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        let meta = match std::fs::metadata(&p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        if is_dir && IGNORED_DIR_NAMES.contains(&name.as_str()) {
            continue;
        }
        let size = if is_dir { 0 } else { meta.len() };
        let ext = if is_dir {
            String::new()
        } else {
            extract_file_format_key(&p).unwrap_or_default()
        };
        let is_text = if is_dir {
            false
        } else {
            sniff_is_text_file(&p, &ext, size)
        };
        entries.push(LocalDirEntry {
            name,
            path: normalize_local_path(&p),
            is_dir,
            ext,
            is_text,
            size,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    Ok(entries)
}

/// 读取本地目录中的任意纯文本/代码文件（不限于内置后缀列表，自动识别非二进制文本）
#[tauri::command]
pub fn read_local_workspace_text_file(path: String) -> Result<LocalWorkspaceFilePayload, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err(format!("本地文件不存在：{path}"));
    }
    ensure_path_in_workspace(&file_path, false)?;
    let meta = std::fs::metadata(&file_path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_WORKSPACE_TEXT_BYTES {
        return Err("文件超过 10 MB，暂不支持直接以文本模式编辑".to_string());
    }
    let bytes = std::fs::read(&file_path).map_err(|e| format!("读取本地文件失败：{e}"))?;
    let sample_len = bytes.len().min(8192);
    if bytes[..sample_len].contains(&0) {
        return Err("检测到二进制文件内容，暂不支持以文本编辑器打开".to_string());
    }
    let raw_text = String::from_utf8_lossy(&bytes).to_string();
    let content = normalize_newlines(&raw_text);
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文件")
        .to_string();
    let ext = extract_file_format_key(&file_path).unwrap_or_default();
    Ok(LocalWorkspaceFilePayload {
        file_name,
        ext,
        content,
        file_size: meta.len(),
    })
}

/// 原子写回本地目录中的任意文本文件（先写临时文件再替换，防止中断损坏原文件）
#[tauri::command]
pub fn write_local_workspace_text_file(path: String, content: String) -> Result<LocalMarkdownWriteResult, String> {
    let file_path = PathBuf::from(&path);
    ensure_path_in_workspace(&file_path, true)?;
    if let Some(parent) = file_path.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
    }
    let normalized = normalize_newlines(&content);
    let sha256 = sha256_hex_str(&normalized);
    let bytes = normalized.as_bytes();
    if bytes.len() as u64 > MAX_LOCAL_MD_BYTES {
        return Err("内容超过 20 MB，拒绝写入本地文件".to_string());
    }
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file.txt");
    let tmp_path = file_path.with_file_name(format!(".{file_name}.yunshu-tmp"));
    if std::fs::write(&tmp_path, bytes).is_ok() {
        if let Err(rename_err) = std::fs::rename(&tmp_path, &file_path) {
            std::fs::write(&file_path, bytes)
                .map_err(|e| format!("覆盖写入本地文件失败：{e}（rename: {rename_err}）"))?;
            let _ = std::fs::remove_file(&tmp_path);
        }
    } else {
        std::fs::write(&file_path, bytes).map_err(|e| format!("写入本地文件失败：{e}"))?;
    }
    Ok(LocalMarkdownWriteResult {
        ok: true,
        sha256,
        size: bytes.len() as u64,
    })
}

/// 在本地工作区目录中新建文件或子目录
#[tauri::command]
pub fn create_local_workspace_entry(
    parent_dir: String,
    name: String,
    is_dir: bool,
) -> Result<LocalDirEntry, String> {
    let clean_name = name.trim();
    if clean_name.is_empty()
        || clean_name == "."
        || clean_name == ".."
        || clean_name.contains('/')
        || clean_name.contains('\\')
    {
        return Err("名称不合法，不能包含路径分隔符".to_string());
    }
    let parent = PathBuf::from(&parent_dir);
    if !parent.exists() || !parent.is_dir() {
        return Err("父目录不存在".to_string());
    }
    ensure_path_in_workspace(&parent, false)?;
    let target = parent.join(clean_name);
    if target.exists() {
        return Err(format!("「{clean_name}」已存在"));
    }
    if is_dir {
        std::fs::create_dir(&target).map_err(|e| format!("创建文件夹失败：{e}"))?;
    } else {
        std::fs::write(&target, b"").map_err(|e| format!("创建文件失败：{e}"))?;
    }
    let ext = if is_dir {
        String::new()
    } else {
        extract_file_format_key(&target).unwrap_or_default()
    };
    Ok(LocalDirEntry {
        name: clean_name.to_string(),
        path: normalize_local_path(&target),
        is_dir,
        ext,
        is_text: !is_dir,
        size: 0,
    })
}

/// 使用操作系统默认关联软件打开本地文件（用于 YunShu-Notes 暂不支持编辑/预览的二进制或办公格式）
#[tauri::command]
pub fn open_local_file_with_system_default(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = PathBuf::from(&path);
    if !target.exists() || !target.is_file() {
        return Err(format!("本地文件不存在：{path}"));
    }
    ensure_path_in_workspace(&target, false)?;
    app.opener()
        .open_path(target.to_string_lossy().as_ref(), None::<&str>)
        .map_err(|e| format!("使用本地软件打开失败：{e}"))?;
    Ok(())
}

/// 在系统文件管理器中打开任意本地文件或目录
#[tauri::command]
pub fn reveal_local_path_in_explorer(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("本地路径不存在：{path}"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        if target.is_file() {
            Command::new("explorer")
                .arg(format!("/select,{}", target.to_string_lossy()))
                .spawn()
                .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        } else {
            Command::new("explorer")
                .arg(&target)
                .spawn()
                .map_err(|e| format!("打开目录失败：{e}"))?;
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        if target.is_file() {
            Command::new("open")
                .args(["-R", &target.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("打开 Finder 失败：{e}"))?;
        } else {
            Command::new("open")
                .arg(&target)
                .spawn()
                .map_err(|e| format!("打开目录失败：{e}"))?;
        }
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        use std::process::Command;
        let open_target = if target.is_dir() {
            target
        } else {
            target.parent().unwrap_or(&target).to_path_buf()
        };
        Command::new("xdg-open")
            .arg(open_target)
            .spawn()
            .map_err(|e| format!("打开文件管理器失败：{e}"))?;
        return Ok(());
    }
}


// ================== Windows 文件夹右键菜单注入、检测与修复 ==================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderContextMenuStatus {
    pub supported: bool,
    pub directory_menu_exists: bool,
    pub background_menu_exists: bool,
    pub command_matches: bool,
    pub exe_path: String,
    pub detail: String,
}

#[cfg(target_os = "windows")]
fn query_reg_default_value(key: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let out = Command::new("reg")
        .args(["query", key, "/ve"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(target_os = "windows")]
fn inspect_windows_folder_context_menu() -> FolderContextMenuStatus {
    let exe_str = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let dir_out = query_reg_default_value(r"HKCU\Software\Classes\Directory\shell\YunShuNotes\command");
    let bg_out = query_reg_default_value(r"HKCU\Software\Classes\Directory\Background\shell\YunShuNotes\command");

    let directory_menu_exists = dir_out.is_some();
    let background_menu_exists = bg_out.is_some();
    let exe_lower = exe_str.to_ascii_lowercase();
    let dir_match = dir_out
        .as_ref()
        .map(|s| !exe_lower.is_empty() && s.to_ascii_lowercase().contains(&exe_lower))
        .unwrap_or(false);
    let bg_match = bg_out
        .as_ref()
        .map(|s| !exe_lower.is_empty() && s.to_ascii_lowercase().contains(&exe_lower))
        .unwrap_or(false);
    let command_matches = directory_menu_exists && background_menu_exists && dir_match && bg_match;

    let detail = if command_matches {
        "文件夹与目录空白处右键菜单已注册且程序路径有效".to_string()
    } else if !directory_menu_exists && !background_menu_exists {
        "尚未注册文件夹右键菜单，点击「一键修复」即可注入".to_string()
    } else if !directory_menu_exists || !background_menu_exists {
        "文件夹右键菜单注册不完整（缺少目录或空白处入口），建议点击「一键修复」".to_string()
    } else {
        "已检测到右键菜单，但指向的程序路径与当前客户端不一致，建议点击「一键修复」".to_string()
    };

    FolderContextMenuStatus {
        supported: true,
        directory_menu_exists,
        background_menu_exists,
        command_matches,
        exe_path: exe_str,
        detail,
    }
}

#[cfg(target_os = "windows")]
fn write_windows_folder_context_menu() -> Result<FolderContextMenuStatus, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe_path = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败：{e}"))?;
    let exe_str = exe_path.to_string_lossy().to_string();
    let icon_val = format!("\"{exe_str}\",0");
    let dir_cmd = format!("\"{exe_str}\" \"%1\"");
    let bg_cmd = format!("\"{exe_str}\" \"%V\"");

    let run_reg = |args: &[&str]| -> Result<(), String> {
        let out = Command::new("reg")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("执行 reg 命令失败：{e}"))?;
        if !out.status.success() {
            return Err(format!(
                "写入注册表失败：{}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        Ok(())
    };

    // 1. 文件夹本身右键菜单（HKCU\Software\Classes\Directory\shell\YunShuNotes）
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\shell\YunShuNotes",
        "/ve",
        "/d",
        "使用 云树笔记 打开",
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\shell\YunShuNotes",
        "/v",
        "Icon",
        "/d",
        &icon_val,
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\shell\YunShuNotes\command",
        "/ve",
        "/d",
        &dir_cmd,
        "/f",
    ])?;

    // 2. 文件夹内部空白处右键菜单（HKCU\Software\Classes\Directory\Background\shell\YunShuNotes）
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\Background\shell\YunShuNotes",
        "/ve",
        "/d",
        "使用 云树笔记 打开此目录",
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\Background\shell\YunShuNotes",
        "/v",
        "Icon",
        "/d",
        &icon_val,
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\Directory\Background\shell\YunShuNotes\command",
        "/ve",
        "/d",
        &bg_cmd,
        "/f",
    ])?;

    Ok(inspect_windows_folder_context_menu())
}

#[cfg(target_os = "windows")]
pub fn register_windows_folder_context_menu_silent() {
    let status = inspect_windows_folder_context_menu();
    if !status.command_matches {
        let _ = write_windows_folder_context_menu();
    }
}

#[cfg(not(target_os = "windows"))]
pub fn register_windows_folder_context_menu_silent() {}

#[tauri::command]
pub fn check_windows_folder_context_menu() -> FolderContextMenuStatus {
    #[cfg(target_os = "windows")]
    {
        inspect_windows_folder_context_menu()
    }
    #[cfg(not(target_os = "windows"))]
    {
        FolderContextMenuStatus {
            supported: false,
            directory_menu_exists: false,
            background_menu_exists: false,
            command_matches: false,
            exe_path: String::new(),
            detail: "文件夹右键菜单检测与修复仅支持 Windows 桌面端".to_string(),
        }
    }
}

#[tauri::command]
pub fn repair_windows_folder_context_menu() -> Result<FolderContextMenuStatus, String> {
    #[cfg(target_os = "windows")]
    {
        write_windows_folder_context_menu()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("仅 Windows 桌面端支持注入文件夹右键菜单".to_string())
    }
}


/// 重命名本地工作区内的文件或子目录
#[tauri::command]
pub fn rename_local_workspace_entry(path: String, new_name: String) -> Result<LocalDirEntry, String> {
    let clean_name = new_name.trim();
    if clean_name.is_empty()
        || clean_name == "."
        || clean_name == ".."
        || clean_name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err("名称不合法，不能包含路径分隔符或特殊字符".to_string());
    }

    let src = PathBuf::from(&path);
    if !src.exists() {
        return Err(format!("目标文件或目录不存在：{path}"));
    }
    ensure_path_in_workspace(&src, false)?;

    let parent = src
        .parent()
        .ok_or_else(|| "无法解析目标父目录".to_string())?;
    if ensure_path_in_workspace(parent, false).is_err() {
        return Err("暂不支持直接重命名已挂载的根目录，请重命名其内部文件或子目录".to_string());
    }

    let target = parent.join(clean_name);
    let same_exact = src
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n == clean_name)
        .unwrap_or(false);

    if !same_exact {
        if target.exists() {
            let same_canonical = match (std::fs::canonicalize(&src), std::fs::canonicalize(&target)) {
                (Ok(a), Ok(b)) => a == b,
                _ => false,
            };
            if !same_canonical {
                return Err(format!("「{clean_name}」已存在"));
            }
        }
        std::fs::rename(&src, &target).map_err(|e| format!("重命名失败：{e}"))?;
    }

    let final_path = if same_exact { src } else { target };
    let is_dir = final_path.is_dir();
    let size = if is_dir {
        0
    } else {
        std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0)
    };
    let ext = if is_dir {
        String::new()
    } else {
        extract_file_format_key(&final_path).unwrap_or_default()
    };
    let is_text = if is_dir {
        false
    } else {
        sniff_is_text_file(&final_path, &ext, size)
    };

    Ok(LocalDirEntry {
        name: clean_name.to_string(),
        path: normalize_local_path(&final_path),
        is_dir,
        ext,
        is_text,
        size,
    })
}

const SEARCH_EXTRA_IGNORED_DIRS: &[&str] = &[
    ".venv",
    "venv",
    "TestResults",
    "coverage",
    ".gradle",
    ".parcel-cache",
    ".svelte-kit",
];

const SKIP_CONTENT_FILENAMES: &[&str] = &[
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "cargo.lock",
    "composer.lock",
    "poetry.lock",
    "packages.lock.json",
];

static ACTIVE_SEARCH_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSearchMatchLine {
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSearchFileHit {
    pub name: String,
    pub path: String,
    pub root_path: String,
    pub relative_path: String,
    pub ext: String,
    pub is_text: bool,
    pub size: u64,
    pub name_matched: bool,
    pub content_match_count: usize,
    pub snippets: Vec<LocalSearchMatchLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorkspaceSearchResponse {
    pub hits: Vec<LocalSearchFileHit>,
    pub scanned_files: usize,
    pub truncated: bool,
}

fn should_skip_content_file(name: &str, ext: &str) -> bool {
    if ext == "map" {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".min.js") || lower.ends_with(".min.css") || lower.ends_with(".d.ts.map") {
        return true;
    }
    SKIP_CONTENT_FILENAMES.contains(&lower.as_str())
}

#[inline]
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    let nlen = needle.len();
    if nlen == 0 {
        return Some(0);
    }
    if nlen > haystack.len() {
        return None;
    }
    let first = needle[0];
    let last = needle[nlen - 1];
    let limit = haystack.len() - nlen;
    let mut pos = 0usize;
    while pos <= limit {
        let rel = haystack[pos..=limit].iter().position(|&b| b == first)?;
        let idx = pos + rel;
        if haystack[idx + nlen - 1] == last && haystack[idx..idx + nlen] == *needle {
            return Some(idx);
        }
        pos = idx + 1;
    }
    None
}

fn build_search_snippet(line: &str, needle: &str, case_sensitive: bool) -> String {
    let trimmed = line.trim();
    let total_chars = trimmed.chars().count();
    if total_chars <= 140 {
        return trimmed.to_string();
    }
    let match_char_idx = if case_sensitive {
        trimmed
            .find(needle)
            .map(|b| trimmed[..b].chars().count())
            .unwrap_or(0)
    } else {
        let lower = trimmed.to_lowercase();
        lower
            .find(needle)
            .map(|b| lower[..b].chars().count())
            .unwrap_or(0)
    };
    let start = match_char_idx.saturating_sub(36);
    let end = (start + 132).min(total_chars);
    let body: String = trimmed.chars().skip(start).take(end - start).collect();
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < total_chars { "…" } else { "" };
    format!("{prefix}{body}{suffix}")
}

fn scan_bytes_for_matches(
    raw: &[u8],
    haystack: &[u8],
    needle_bytes: &[u8],
    needle_str: &str,
    case_sensitive: bool,
    max_snippets: usize,
) -> (usize, Vec<LocalSearchMatchLine>) {
    let Some(first_match) = find_subslice(haystack, needle_bytes) else {
        return (0, Vec::new());
    };

    let mut count = 0usize;
    let mut snippets = Vec::with_capacity(max_snippets);
    let mut line_no = 1usize;
    let mut counted_until = 0usize;
    let mut search_from = first_match;

    while let Some(rel) = find_subslice(&haystack[search_from..], needle_bytes) {
        let match_pos = search_from + rel;
        let line_start = haystack[..match_pos]
            .iter()
            .rposition(|&b| b == b'\n')
            .map(|i| i + 1)
            .unwrap_or(0);
        let line_end = haystack[match_pos..]
            .iter()
            .position(|&b| b == b'\n')
            .map(|i| match_pos + i)
            .unwrap_or(haystack.len());

        line_no += haystack[counted_until..line_start]
            .iter()
            .filter(|&&b| b == b'\n')
            .count();
        counted_until = line_start;
        count += 1;

        if snippets.len() < max_snippets {
            let raw_slice = if line_end > line_start && raw[line_end - 1] == b'\r' {
                &raw[line_start..line_end - 1]
            } else {
                &raw[line_start..line_end]
            };
            let line_text = String::from_utf8_lossy(raw_slice);
            snippets.push(LocalSearchMatchLine {
                line: line_no,
                text: build_search_snippet(&line_text, needle_str, case_sensitive),
            });
        }

        if line_end >= haystack.len() {
            break;
        }
        search_from = line_end + 1;
    }

    (count, snippets)
}

/// 递归并行搜索已挂载本地目录中的文件名与文本内容，直接返回匹配文件及内容片段
#[tauri::command]
pub async fn search_local_workspace(
    roots: Vec<String>,
    query: String,
    case_sensitive: Option<bool>,
    max_results: Option<usize>,
    search_filename: Option<bool>,
    search_content: Option<bool>,
) -> Result<LocalWorkspaceSearchResponse, String> {
    use std::io::Read;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    let do_name = search_filename.unwrap_or(true);
    let do_content = search_content.unwrap_or(true);
    let q = query.trim().to_string();
    if q.is_empty() || roots.is_empty() || (!do_name && !do_content) {
        return Ok(LocalWorkspaceSearchResponse {
            hits: Vec::new(),
            scanned_files: 0,
            truncated: false,
        });
    }
    let cs = case_sensitive.unwrap_or(false);
    let limit = max_results.unwrap_or(120).clamp(1, 300);
    let my_gen = ACTIVE_SEARCH_GEN.fetch_add(1, Ordering::AcqRel) + 1;

    tauri::async_runtime::spawn_blocking(move || {
        const MAX_DEPTH: usize = 12;
        const MAX_SCANNED_FILES: usize = 20_000;
        const MAX_CONTENT_SEARCH_BYTES: u64 = 1024 * 1024; // 1 MB
        const MAX_SNIPPETS_PER_FILE: usize = 3;

        struct RootInfo {
            root_pb: PathBuf,
            norm_root: String,
        }
        struct CandidateFile {
            root_idx: usize,
            path: PathBuf,
            name: String,
            ext: String,
            size: u64,
            is_known_text: bool,
            is_known_bin: bool,
        }

        let mut valid_roots: Vec<RootInfo> = Vec::new();
        for root_str in roots {
            let root_pb = PathBuf::from(&root_str);
            if !root_pb.exists() || !root_pb.is_dir() {
                continue;
            }
            if ensure_path_in_workspace(&root_pb, false).is_err() {
                continue;
            }
            let norm_root = normalize_local_path(&root_pb);
            valid_roots.push(RootInfo { root_pb, norm_root });
        }

        if valid_roots.is_empty() {
            return LocalWorkspaceSearchResponse {
                hits: Vec::new(),
                scanned_files: 0,
                truncated: false,
            };
        }

        // Phase 1: 快速收集候选文件（使用 DirEntry::file_type / metadata 避免 Windows 上额外的 stat 系统调用）
        let mut candidates: Vec<CandidateFile> = Vec::with_capacity(1024);
        let mut truncated = false;

        'walk: for (root_idx, root_info) in valid_roots.iter().enumerate() {
            let mut stack: Vec<(PathBuf, usize)> = vec![(root_info.root_pb.clone(), 0)];
            while let Some((dir_pb, depth)) = stack.pop() {
                if ACTIVE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen {
                    return LocalWorkspaceSearchResponse {
                        hits: Vec::new(),
                        scanned_files: candidates.len(),
                        truncated: false,
                    };
                }
                if depth > MAX_DEPTH {
                    continue;
                }
                let read_dir = match std::fs::read_dir(&dir_pb) {
                    Ok(rd) => rd,
                    Err(_) => continue,
                };
                for item in read_dir.flatten() {
                    let ft = match item.file_type() {
                        Ok(ft) => ft,
                        Err(_) => continue,
                    };
                    if ft.is_symlink() {
                        continue;
                    }
                    let os_name = item.file_name();
                    let Some(name_str) = os_name.to_str() else {
                        continue;
                    };
                    if name_str.is_empty() {
                        continue;
                    }
                    if ft.is_dir() {
                        if IGNORED_DIR_NAMES.contains(&name_str)
                            || SEARCH_EXTRA_IGNORED_DIRS.contains(&name_str)
                        {
                            continue;
                        }
                        if depth + 1 <= MAX_DEPTH {
                            stack.push((item.path(), depth + 1));
                        }
                        continue;
                    }
                    if !ft.is_file() {
                        continue;
                    }

                    let p = item.path();
                    let size = item.metadata().map(|m| m.len()).unwrap_or(0);
                    let ext = extract_file_format_key(&p).unwrap_or_default();
                    let is_known_text =
                        TEXT_SYNC_EXTS.contains(&ext.as_str()) || is_custom_format(&ext);
                    let is_known_bin = !is_known_text && KNOWN_BINARY_EXTS.contains(&ext.as_str());

                    candidates.push(CandidateFile {
                        root_idx,
                        path: p,
                        name: name_str.to_string(),
                        ext,
                        size,
                        is_known_text,
                        is_known_bin,
                    });

                    if candidates.len() >= MAX_SCANNED_FILES {
                        truncated = true;
                        break 'walk;
                    }
                }
            }
        }

        let scanned_files = candidates.len();
        if scanned_files == 0 || ACTIVE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen {
            return LocalWorkspaceSearchResponse {
                hits: Vec::new(),
                scanned_files,
                truncated,
            };
        }

        // Phase 2: 多线程并行检索（每线程复用读写缓冲区 + 无分配字节预扫描 + 命中上限提前终止）
        let needle_str = if cs { q.clone() } else { q.to_lowercase() };
        let has_non_ascii_cased = !cs
            && q.chars()
                .any(|c| !c.is_ascii() && (c.is_uppercase() || c.is_lowercase()));
        let needs_ascii_fold = !cs && !has_non_ascii_cased && q.bytes().any(|b| b.is_ascii_alphabetic());
        let needle_bytes = needle_str.as_bytes();

        let next_idx = AtomicUsize::new(0);
        let hit_count = AtomicUsize::new(0);
        let limit_reached = AtomicBool::new(false);
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4)
            .min(scanned_files.max(1));

        let all_hits_mutex: Mutex<Vec<LocalSearchFileHit>> = Mutex::new(Vec::new());

        std::thread::scope(|scope| {
            let candidates_ref = &candidates;
            let roots_ref = &valid_roots;
            let needle_str_ref = &needle_str;
            let next_idx_ref = &next_idx;
            let hit_count_ref = &hit_count;
            let limit_reached_ref = &limit_reached;
            let all_hits_ref = &all_hits_mutex;

            for _ in 0..worker_count {
                scope.spawn(move || {
                    let mut raw_buf: Vec<u8> = Vec::with_capacity(64 * 1024);
                    let mut lower_buf: Vec<u8> = Vec::new();
                    let mut local_hits: Vec<LocalSearchFileHit> = Vec::new();

                    loop {
                        if limit_reached_ref.load(Ordering::Relaxed)
                            || ACTIVE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen
                        {
                            break;
                        }
                        let start = next_idx_ref.fetch_add(32, Ordering::Relaxed);
                        if start >= candidates_ref.len() {
                            break;
                        }
                        let end = (start + 32).min(candidates_ref.len());

                        for cand in &candidates_ref[start..end] {
                            if limit_reached_ref.load(Ordering::Relaxed)
                                || ACTIVE_SEARCH_GEN.load(Ordering::Relaxed) != my_gen
                            {
                                break;
                            }

                            let name_matched = if !do_name {
                                false
                            } else if cs {
                                cand.name.contains(needle_str_ref.as_str())
                            } else {
                                cand.name.to_lowercase().contains(needle_str_ref.as_str())
                            };

                            let mut is_text = cand.is_known_text;
                            let mut content_match_count = 0usize;
                            let mut snippets: Vec<LocalSearchMatchLine> = Vec::new();

                            let can_read_content = do_content
                                && !cand.is_known_bin
                                && cand.size > 0
                                && cand.size <= MAX_CONTENT_SEARCH_BYTES
                                && !should_skip_content_file(&cand.name, &cand.ext);

                            if can_read_content {
                                raw_buf.clear();
                                if let Ok(mut f) = std::fs::File::open(&cand.path) {
                                    if f.read_to_end(&mut raw_buf).is_ok() && !raw_buf.is_empty() {
                                        let sample_len = raw_buf.len().min(4096);
                                        if !raw_buf[..sample_len].contains(&0) {
                                            is_text = true;
                                            if !has_non_ascii_cased {
                                                let hay: &[u8] = if needs_ascii_fold {
                                                    lower_buf.clear();
                                                    lower_buf.extend_from_slice(&raw_buf);
                                                    for b in &mut lower_buf {
                                                        *b = b.to_ascii_lowercase();
                                                    }
                                                    &lower_buf
                                                } else {
                                                    &raw_buf
                                                };
                                                let (cnt, snips) = scan_bytes_for_matches(
                                                    &raw_buf,
                                                    hay,
                                                    needle_bytes,
                                                    needle_str_ref,
                                                    cs,
                                                    MAX_SNIPPETS_PER_FILE,
                                                );
                                                content_match_count = cnt;
                                                snippets = snips;
                                            } else {
                                                let text = String::from_utf8_lossy(&raw_buf);
                                                let lower_all = text.to_lowercase();
                                                if lower_all.contains(needle_str_ref.as_str()) {
                                                    for (idx, raw_line) in text.lines().enumerate() {
                                                        if raw_line
                                                            .to_lowercase()
                                                            .contains(needle_str_ref.as_str())
                                                        {
                                                            content_match_count += 1;
                                                            if snippets.len() < MAX_SNIPPETS_PER_FILE {
                                                                snippets.push(LocalSearchMatchLine {
                                                                    line: idx + 1,
                                                                    text: build_search_snippet(
                                                                        raw_line,
                                                                        needle_str_ref,
                                                                        false,
                                                                    ),
                                                                });
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            } else if !cand.is_known_bin && cand.size == 0 {
                                is_text = true;
                            }

                            if name_matched || content_match_count > 0 {
                                if !is_text && !cand.is_known_bin && !can_read_content {
                                    is_text = sniff_is_text_file(&cand.path, &cand.ext, cand.size);
                                }
                                let root_info = &roots_ref[cand.root_idx];
                                let rel = cand
                                    .path
                                    .strip_prefix(&root_info.root_pb)
                                    .ok()
                                    .map(|r| r.to_string_lossy().replace('\\', "/"))
                                    .unwrap_or_else(|| cand.name.clone());
                                local_hits.push(LocalSearchFileHit {
                                    name: cand.name.clone(),
                                    path: normalize_local_path(&cand.path),
                                    root_path: root_info.norm_root.clone(),
                                    relative_path: rel,
                                    ext: cand.ext.clone(),
                                    is_text,
                                    size: cand.size,
                                    name_matched,
                                    content_match_count,
                                    snippets,
                                });
                                let prev = hit_count_ref.fetch_add(1, Ordering::Relaxed);
                                if prev + 1 >= limit {
                                    limit_reached_ref.store(true, Ordering::Relaxed);
                                    break;
                                }
                            }
                        }
                    }

                    if !local_hits.is_empty() {
                        if let Ok(mut guard) = all_hits_ref.lock() {
                            guard.extend(local_hits);
                        }
                    }
                });
            }
        });

        let mut all_hits = all_hits_mutex.into_inner().unwrap_or_default();
        if limit_reached.load(Ordering::Relaxed) {
            truncated = true;
        }

        all_hits.sort_by(|a, b| {
            let score_a: u8 = if a.name_matched && a.content_match_count > 0 {
                3
            } else if a.name_matched {
                2
            } else {
                1
            };
            let score_b: u8 = if b.name_matched && b.content_match_count > 0 {
                3
            } else if b.name_matched {
                2
            } else {
                1
            };
            score_b
                .cmp(&score_a)
                .then_with(|| b.content_match_count.cmp(&a.content_match_count))
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        all_hits.truncate(limit);

        LocalWorkspaceSearchResponse {
            hits: all_hits,
            scanned_files,
            truncated,
        }
    })
    .await
    .map_err(|e| format!("本地搜索任务异常：{e}"))
}
