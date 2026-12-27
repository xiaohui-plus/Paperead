use tauri::{AppHandle, Manager, Runtime};
#[cfg(target_os = "android")]
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};

#[cfg(target_os = "android")]
pub struct Background<R: Runtime>(PluginHandle<R>);
#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("sync-background")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.paperead.desktop", "SyncBackgroundPlugin")?;
            app.manage(Background(handle));
            Ok(())
        }).build()
}

#[cfg(target_os = "ios")]
pub use tauri_plugin_sync_background::{init, Background, register_launch_handler};

#[tauri::command]
pub async fn native_sync_background(
    app: AppHandle<tauri::Wry>,
    payload: String,
) -> Result<serde_json::Value, String> {
    let state = app.state::<Background<tauri::Wry>>();
    state.0.run_mobile_plugin_async::<serde_json::Value>(
        "transact", serde_json::json!({ "payload": payload })
    ).await.map_err(|_| "native sync background unavailable".to_string())
}
