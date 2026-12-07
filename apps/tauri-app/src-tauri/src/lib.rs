mod file_assoc;
mod office_sync;
mod onepkg;

use std::sync::Mutex;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_files = file_assoc::collect_supported_file_args();

    tauri::Builder::default()
        .manage(file_assoc::PendingOpenFiles(Mutex::new(initial_files)))
        .setup(|_app| {
            // Windows 启动时确保当前用户级文件关联（md/docx/doc/xlsx/xls/pdf）已注册
            std::thread::spawn(|| {
                file_assoc::register_windows_file_associations_silent();
            });
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            office_sync::open_office_node,
            onepkg::parse_onepkg_file,
            file_assoc::take_pending_open_files,
            file_assoc::read_local_open_file,
            file_assoc::read_local_markdown_meta,
            file_assoc::write_local_markdown_file,
            file_assoc::backup_local_markdown_conflict
        ])
        .run(tauri::generate_context!())
        .expect("启动云树笔记桌面端时发生异常");
}
