//! Forward only the bounded Android PDF inbox operations to the native plugin.
//! No arbitrary provider URI/path is accepted at the JS/Rust boundary.
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, Runtime,
};
#[cfg(target_os = "android")]
use tauri::plugin::PluginHandle;

struct SharedPdf<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<R>,
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("shared-pdf")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                let handle = api.register_android_plugin("com.paperead.desktop", "SharedPdfPlugin")?;
                app.manage(SharedPdf { handle });
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = api;
                app.manage(SharedPdf::<R> { _marker: std::marker::PhantomData });
            }
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn android_shared_pdf(
    app: AppHandle<tauri::Wry>,
    operation: String,
    id: Option<String>,
    offset: Option<u64>,
    size: Option<u32>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        let id = id.unwrap_or_default();
        let offset = offset.unwrap_or_default();
        let size = size.unwrap_or_default();
        let valid_id = id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        match operation.as_str() {
            "list" | "clearErrors" if id.is_empty() && size == 0 && offset == 0 => (),
            "discard" if valid_id && size == 0 && offset == 0 => (),
            "read" if valid_id && size > 0 && size <= 256 * 1024 && offset <= 200 * 1024 * 1024 => (),
            _ => return Err("无效导入操作".into()),
        }
        app.state::<SharedPdf<tauri::Wry>>()
            .handle.run_mobile_plugin_async::<serde_json::Value>("inbox", serde_json::json!({
                "operation": operation, "id": id, "offset": offset, "size": size
            }))
            .await.map_err(|_| "共享文件暂时无法读取，请重试".to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, operation, id, offset, size);
        Err("当前平台不支持 Android 分享导入".into())
    }
}
