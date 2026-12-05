use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

pub struct PendingOpenFiles(pub Mutex<Vec<String>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOpenFilePayload {
    pub file_name: String,
    pub ext: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

const SUPPORTED_EXTS: &[&str] = &["md", "markdown", "docx", "doc", "xlsx", "xls", "pdf"];
const MAX_LOCAL_OPEN_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB

pub fn is_supported_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if SUPPORTED_EXTS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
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
