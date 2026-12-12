fn main() {
    // tauri-build 只为 tauri.conf.json 与 capabilities 注册了 rerun-if-changed，
    // 不监听 bundle.icon 指向的图标文件：图标内容变了但路径没变时，
    // Windows 资源库（resource.lib）不会重新生成，链接进 exe 的仍是旧图标。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
