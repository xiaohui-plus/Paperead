#![cfg(target_os = "ios")]
use tauri::{Manager, Runtime, plugin::{Builder,TauriPlugin,PluginHandle}};

tauri::ios_plugin_binding!(init_plugin_sync_background);

extern "C" {
    fn paperead_register_sync_background();
}

pub fn register_launch_handler() {
    unsafe { paperead_register_sync_background() };
}

pub struct Background<R: Runtime>(pub PluginHandle<R>);
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("sync-background")
        .setup(|app, api| {
            let handle = api.register_ios_plugin(init_plugin_sync_background)?;
            app.manage(Background(handle));
            Ok(())
        }).build()
}
