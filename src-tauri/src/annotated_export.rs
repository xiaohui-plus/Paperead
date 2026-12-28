use tauri::{plugin::{Builder,TauriPlugin},AppHandle,Manager,Runtime};
#[cfg(target_os="android")]
use tauri::plugin::PluginHandle;

struct AnnotatedExport<R:Runtime>{
    #[cfg(target_os="android")] handle:PluginHandle<R>,
    #[cfg(not(target_os="android"))] _marker:std::marker::PhantomData<R>,
}
pub fn init<R:Runtime>()->TauriPlugin<R>{
    Builder::new("annotated-export").setup(|app,api|{
        #[cfg(target_os="android")]
        {let handle=api.register_android_plugin("com.paperead.desktop","AnnotatedExportPlugin")?;app.manage(AnnotatedExport{handle});}
        #[cfg(not(target_os="android"))]
        {let _=api;app.manage(AnnotatedExport::<R>{_marker:std::marker::PhantomData});}
        Ok(())
    }).build()
}
#[tauri::command]
pub async fn android_annotated_export(
    app:AppHandle<tauri::Wry>,operation:String,token:Option<String>,filename:Option<String>,
    size:Option<u64>,offset:Option<u64>,data:Option<String>,mode:Option<String>,
)->Result<serde_json::Value,String>{
    #[cfg(target_os="android")]
    {
        let token=token.unwrap_or_default();
        let filename=filename.unwrap_or_default();
        let size=size.unwrap_or_default();
        let offset=offset.unwrap_or_default();
        let data=data.unwrap_or_default();
        let mode=mode.unwrap_or_default();
        let max=200*1024*1024u64;
        let valid_token=token.len()==36&&token.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)||b==b'-');
        match operation.as_str(){
            "begin" if token.is_empty()&&filename.chars().count()<=160&&!filename.is_empty()&&size>0&&size<=max&&offset==0&&data.is_empty()&&mode.is_empty()=>(),
            "append" if valid_token&&filename.is_empty()&&size==0&&offset<max&&!data.is_empty()&&data.len()<=((256*1024+2)/3)*4&&mode.is_empty()=>(),
            "finish" if valid_token&&filename.is_empty()&&size==0&&offset==0&&data.is_empty()&&matches!(mode.as_str(),"save"|"share")=>(),
            "cancel" if valid_token&&filename.is_empty()&&size==0&&offset==0&&data.is_empty()&&mode.is_empty()=>(),
            _=>return Err("无效导出操作".into()),
        }
        app.state::<AnnotatedExport<tauri::Wry>>().handle.run_mobile_plugin_async::<serde_json::Value>(
            "execute",serde_json::json!({"operation":operation,"token":token,"filename":filename,"size":size,"offset":offset,"data":data,"mode":mode})
        ).await.map_err(|_|"无法完成 PDF 导出，请重试".into())
    }
    #[cfg(not(target_os="android"))]
    {let _=(app,operation,token,filename,size,offset,data,mode);Err("当前平台不支持原生导出".into())}
}
