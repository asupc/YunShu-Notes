mod file_assoc;
mod office_sync;
mod onepkg;

use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{DragDropEvent, Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_files = file_assoc::collect_supported_file_args();
    let initial_folders = file_assoc::collect_folder_args();

    let builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        // 将二次启动传入的文件与文件夹路径转发给已有主实例并立即通知前端打开
        let new_files = file_assoc::collect_supported_file_args_from_strs(&args);
        if !new_files.is_empty() {
            if let Some(pending) = app.try_state::<file_assoc::PendingOpenFiles>() {
                let mut guard = match pending.0.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                for f in new_files {
                    if !guard.contains(&f) {
                        guard.push(f);
                    }
                }
            }
        }
        let new_folders = file_assoc::collect_folder_args_from_strs(&args);
        if !new_folders.is_empty() {
            if let Some(pending) = app.try_state::<file_assoc::PendingOpenFolders>() {
                let mut guard = match pending.0.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                for d in new_folders {
                    if !guard.contains(&d) {
                        guard.push(d);
                    }
                }
            }
        }
        // 唤起并聚焦已有主窗口，确保任何时候只存在一个进程
        if let Some(win) = app.get_webview_window("main").or_else(|| app.webview_windows().values().next().cloned()) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            let _ = win.eval("window.dispatchEvent(new Event('yunshu-pending-open-files'));");
        }
    }));

    builder
        .manage(file_assoc::PendingOpenFiles(Mutex::new(initial_files)))
        .manage(file_assoc::PendingOpenFolders(Mutex::new(initial_folders)))
        .manage(file_assoc::AllowedDropPaths(Mutex::new(HashSet::new())))
        .manage(file_assoc::LocalMdWatcherState(Mutex::new(None)))
        .setup(|_app| {
            // Windows 启动时静默确保当前用户级文件关联与文件夹右键菜单已注册
            std::thread::spawn(|| {
                file_assoc::register_windows_file_associations_silent();
                file_assoc::register_windows_folder_context_menu_silent();
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event {
                let mut normalized_paths = Vec::new();
                let mut normalized_dirs = Vec::new();
                for p in paths {
                    if p.is_file() {
                        normalized_paths.push(file_assoc::normalize_local_path(p));
                    } else if p.is_dir() {
                        file_assoc::authorize_workspace_root(p);
                        normalized_dirs.push(file_assoc::normalize_local_path(p));
                    }
                }
                if !normalized_paths.is_empty() || !normalized_dirs.is_empty() {
                    if let Some(allowed) = window.try_state::<file_assoc::AllowedDropPaths>() {
                        let mut guard = match allowed.0.lock() {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        for p in &normalized_paths {
                            guard.insert(p.clone());
                        }
                        for d in &normalized_dirs {
                            guard.insert(d.clone());
                        }
                    }
                    let payload = serde_json::json!({
                        "paths": normalized_paths,
                        "dirPaths": normalized_dirs,
                        "x": position.x,
                        "y": position.y,
                    });
                    if let Ok(json) = serde_json::to_string(&payload) {
                        let js = format!(
                            "window.dispatchEvent(new CustomEvent('yunshu-native-file-drop', {{ detail: {json} }}));"
                        );
                        if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                            let _ = webview.eval(&js);
                        }
                    }
                }
            }
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            office_sync::open_office_node,
            onepkg::parse_onepkg_file,
            file_assoc::take_pending_open_files,
            file_assoc::take_pending_open_folders,
            file_assoc::check_windows_folder_context_menu,
            file_assoc::repair_windows_folder_context_menu,
            file_assoc::read_local_open_file,
            file_assoc::read_local_drop_file,
            file_assoc::read_local_markdown_meta,
            file_assoc::write_local_markdown_file,
            file_assoc::backup_local_markdown_conflict,
            file_assoc::reveal_local_file_in_explorer,
            file_assoc::watch_local_markdown_files,
            file_assoc::read_local_relative_asset,
            file_assoc::scan_local_drop_folder,
            file_assoc::apply_windows_file_associations,
            file_assoc::set_custom_file_formats,
            file_assoc::pick_local_folder,
            file_assoc::list_local_dir_entries,
            file_assoc::read_local_workspace_text_file,
            file_assoc::write_local_workspace_text_file,
            file_assoc::create_local_workspace_entry,
            file_assoc::reveal_local_path_in_explorer,
            file_assoc::open_local_file_with_system_default,
            file_assoc::search_local_workspace,
            file_assoc::rename_local_workspace_entry
        ])
        .run(tauri::generate_context!())
        .expect("启动云树笔记桌面端时发生异常");
}
