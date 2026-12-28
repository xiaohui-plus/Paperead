#[cfg(desktop)]
mod desktop;

#[cfg(mobile)]
mod apk_updater;

#[cfg(mobile)]
mod llm_stream;

#[cfg(mobile)]
mod sync_background;
#[cfg(mobile)]
mod nutstore;
#[cfg(mobile)]
mod zotero_cloud;
#[cfg(mobile)]
mod shared_pdf;
#[cfg(mobile)]
mod annotated_export;

/// 桌面端：启动本机 sidecar、研究 agent 与更新器。
/// 安卓端：内置前端 + 用户配置的远程后端，不需要 sidecar。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    desktop::run_desktop();

    #[cfg(mobile)]
    {
        #[cfg(target_os = "ios")]
        sync_background::register_launch_handler();
        // 手机端只用 WebView 能力（文件选择走 <input type="file">），
        // 官方云账户授权使用系统浏览器，移动 ACL 仅允许固定官方 URL。
        // llm_stream 让前端在连不上后端时也能直连模型并保持流式输出。
        tauri::Builder::default()
            .plugin(tauri_plugin_barcode_scanner::init())
            .plugin(tauri_plugin_opener::Builder::default().open_js_links_on_click(false).build())
            .plugin(apk_updater::init())
            .plugin(sync_background::init())
            .plugin(shared_pdf::init())
            .plugin(annotated_export::init())
            .manage(llm_stream::Cancels::default())
            .invoke_handler(tauri::generate_handler![
                llm_stream::llm_stream,
                llm_stream::llm_cancel,
                apk_updater::check_apk_update,
                apk_updater::install_apk_update,
                apk_updater::get_apk_update_status,
                apk_updater::cancel_apk_update,
                apk_updater::open_apk_install_settings,
                sync_background::native_sync_background,
                nutstore::nutstore_request,
                zotero_cloud::zotero_cloud_request,
                shared_pdf::android_shared_pdf,
                annotated_export::android_annotated_export
            ])
            .run(tauri::generate_context!())
            .expect("failed to run Paperead mobile");
    }
}
