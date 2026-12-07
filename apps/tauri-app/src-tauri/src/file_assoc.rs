use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

pub struct PendingOpenFiles(pub Mutex<Vec<String>>);
pub struct AllowedDropPaths(pub Mutex<HashSet<String>>);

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

const SUPPORTED_EXTS: &[&str] = &["md", "markdown", "docx", "doc", "xlsx", "xls", "pdf"];
const MAX_LOCAL_OPEN_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB
const MAX_LOCAL_MD_BYTES: u64 = 20 * 1024 * 1024; // 20 MB

pub fn is_supported_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if SUPPORTED_EXTS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

fn ensure_markdown_path(path: &Path) -> Result<(), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "md" && ext != "markdown" {
        return Err("安全限制：本地双向同步仅支持 .md / .markdown 文件".to_string());
    }
    Ok(())
}

fn normalize_newlines(raw: &str) -> String {
    raw.replace("\r\n", "\n").replace('\r', "\n")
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
pub fn collect_supported_file_args() -> Vec<String> {
    let mut out = Vec::new();
    for raw in std::env::args_os().skip(1) {
        let s = raw.to_string_lossy();
        if s.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(&raw);
        if candidate.is_file() && is_supported_extension(&candidate).is_some() {
            let resolved = std::fs::canonicalize(&candidate).unwrap_or(candidate);
            let mut text = resolved.to_string_lossy().to_string();
            // 去除 Windows canonicalize 产生的 \\?\ 前缀，便于展示与兼容
            if let Some(stripped) = text.strip_prefix(r"\\?\") {
                text = stripped.to_string();
            }
            if !out.contains(&text) {
                out.push(text);
            }
        }
    }
    out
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

/// 安全读取由系统「打开方式」传入的本地文件（仅限白名单扩展名，上限 100 MB）
#[tauri::command]
pub fn read_local_open_file(path: String) -> Result<LocalOpenFilePayload, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err(format!("本地文件不存在：{path}"));
    }
    let ext = is_supported_extension(&file_path)
        .ok_or_else(|| "不支持的文件格式，仅支持 Markdown、Word、Excel、PDF".to_string())?;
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


/// 规范化本地路径（去除 Windows \\?\ 前缀）
pub fn normalize_local_path(p: &Path) -> String {
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let mut text = resolved.to_string_lossy().to_string();
    if let Some(stripped) = text.strip_prefix(r"\\?\") {
        text = stripped.to_string();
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
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|v| v.to_ascii_lowercase())
        .unwrap_or_default();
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
    let bytes = std::fs::read(&file_path).map_err(|e| format!("读取本地 Markdown 文件失败：{e}"))?;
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

    std::fs::write(&tmp_path, bytes).map_err(|e| format!("写入本地临时文件失败：{e}"))?;
    if let Err(rename_err) = std::fs::rename(&tmp_path, &file_path) {
        // Windows 目标文件已存在时 rename 可能失败，回退为直接覆写后删临时文件
        std::fs::write(&file_path, bytes)
            .map_err(|e| format!("覆盖写入本地文件失败：{e}（rename: {rename_err}）"))?;
        let _ = std::fs::remove_file(&tmp_path);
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

    // 若当前 exe 路径已注册过，直接跳过避免重复写注册表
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
}

#[cfg(not(target_os = "windows"))]
pub fn register_windows_file_associations_silent() {}
