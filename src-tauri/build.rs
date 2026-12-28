fn main() {
    // Never stage or compile feedback credentials into the distributed application.
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "install_update",
            "install_prepared_update",
            "get_update_status",
            "check_desktop_update",
            "restart_app",
            "save_pdf_file",
            "save_translated_pdf",
            "browser_extension_setup",
            "open_browser_extensions",
            "open_extension_folder",
            "llm_stream",
            "llm_cancel",
            "check_apk_update",
            "install_apk_update",
            "get_apk_update_status",
            "cancel_apk_update",
            "open_apk_install_settings",
            "native_sync_background",
            "nutstore_request",
            "zotero_cloud_request",
            "android_shared_pdf",
            "android_annotated_export",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}