use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

const API: &str = "https://api.zotero.org";
const MAX_PDF: usize = 25 * 1024 * 1024;
const MAX_JSON: usize = 4 * 1024 * 1024;
#[derive(Deserialize)]
pub struct ZoteroCloudRequest {
    action: String,
    api_key: String,
    #[serde(default)] user_id: String,
    #[serde(default)] collection: String,
    #[serde(default)] item_key: String,
    #[serde(default)] q: String,
    #[serde(default)] start: u32,
    #[serde(default)] file: String,
    #[serde(default)] filename: String,
    #[serde(default)] title: String,
    #[serde(default)] md5: String,
    #[serde(default)] write_token: String,
}

fn valid_key(s: &str) -> bool {
    s.len()==8 && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}
fn valid_storage(url:&reqwest::Url)->bool {
    if url.scheme()!="https" || !url.username().is_empty() || url.password().is_some() || url.port_or_known_default()!=Some(443) || url.fragment().is_some(){return false;}
    match url.host_str().unwrap_or("") {
        "zoterofilestorage.s3.amazonaws.com" | "zoterofilestorage.s3.us-east-1.amazonaws.com" => true,
        "s3.amazonaws.com" | "s3.us-east-1.amazonaws.com" => url.path().starts_with("/zoterofilestorage/"),
        _ => false,
    }
}
fn checked_pdf(bytes:&[u8])->bool{
    bytes.len()>10&&bytes.len()<=MAX_PDF&&bytes[..bytes.len().min(1024)].windows(5).any(|w|w==b"%PDF-")&&
    bytes[bytes.len().saturating_sub(4096)..].windows(5).any(|w|w==b"%%EOF")
}
fn error_code(code:u16)->String {
    match code {
        401|403=>"Zotero 授权或访问权限不足".into(),
        404=>"附件不存在或没有同步至 Zotero 文件存储".into(),
        413=>"Zotero 存储额度不足".into(),
        429=>"Zotero 请求过于频繁，请稍后重试".into(),
        _=>format!("Zotero 请求失败（HTTP {code}）")
    }
}
async fn bytes(response:reqwest::Response,limit:usize)->Result<Vec<u8>,String>{
    if let Some(n)=response.content_length(){if n>limit as u64{return Err("Zotero 文件超过本机大小限制".into());}}
    let mut stream=response.bytes_stream();let mut output=Vec::new();
    while let Some(part)=stream.next().await{
        let p=part.map_err(|_|"Zotero 文件读取失败".to_string())?;
        if output.len()+p.len()>limit{return Err("Zotero 文件超过本机大小限制".into());}
        output.extend_from_slice(&p);
    }
    Ok(output)
}
async fn parse(response:reqwest::Response)->Result<Value,String>{
    let status=response.status().as_u16();
    if !response.status().is_success(){return Err(error_code(status));}
    serde_json::from_slice(&bytes(response,MAX_JSON).await?).map_err(|_|"Zotero 返回无效数据".into())
}
fn request(client:&reqwest::Client,method:reqwest::Method,path:&str,key:&str)->reqwest::RequestBuilder{
    client.request(method,format!("{API}{path}")).header("Zotero-API-Version","3").header("Zotero-API-Key",key)
}
async fn verify(client:&reqwest::Client,key:&str)->Result<Value,String>{
    let response=request(client,reqwest::Method::GET,"/keys/current",key).send().await.map_err(|_|"无法连接 Zotero".to_string())?;
    let value=parse(response).await?;
    Ok(json!({"userID":value["userID"],"username":value["username"],"access":value["access"]}))
}
fn user_id(value:&Value)->String{
    value.as_str().map(str::to_owned).or_else(||value.as_u64().map(|n|n.to_string())).unwrap_or_default()
}
async fn download(client:&reqwest::Client,path:&str,key:&str)->Result<Value,String>{
    let mut response=request(client,reqwest::Method::GET,path,key).send().await.map_err(|_|"Zotero PDF 下载失败".to_string())?;
    if response.status().is_redirection(){
        let location=response.headers().get("Location").and_then(|h|h.to_str().ok()).ok_or("Zotero 附件地址无效".to_string())?;
        let url=reqwest::Url::parse(location).map_err(|_|"Zotero 附件地址无效".to_string())?;
        if !valid_storage(&url){return Err("附件未存于支持的 Zotero 官方文件存储".into());}
        // Deliberately use a fresh request without the API headers, no redirects.
        response=client.get(url).send().await.map_err(|_|"Zotero PDF 下载失败".to_string())?;
    }
    if response.status().as_u16()!=200{return Err(error_code(response.status().as_u16()));}
    let data=bytes(response,MAX_PDF).await?;
    if !checked_pdf(&data){return Err("Zotero 附件不是可用 PDF".into());}
    Ok(json!({"file":STANDARD.encode(data)}))
}

async fn upload_file(client:&reqwest::Client,prefix:&str,r:&ZoteroCloudRequest)->Result<Value,String>{
    if r.filename.is_empty()||r.filename.len()>180||!r.filename.to_lowercase().ends_with(".pdf")||
       r.filename.chars().any(|c|c.is_control()||c=='/'||c=='\\')||r.title.len()>500||
       r.md5.len()!=32||!r.md5.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||
       r.write_token.len()!=32||!r.write_token.bytes().all(|b|b.is_ascii_hexdigit())||
       r.file.len()>4*((MAX_PDF+2)/3) {return Err("无效的选中文件".into());}
    let data=STANDARD.decode(&r.file).map_err(|_|"无效 PDF".to_string())?;
    if !checked_pdf(&data){return Err("PDF 无效或超过 25 MiB".into());}
    let info=verify(client,&r.api_key).await?;
    if user_id(&info["userID"])!=r.user_id || info["access"]["user"]["write"]!=Value::Bool(true){
        return Err("当前 API Key 没有个人库写入权限".into());
    }
    let mut item=r.item_key.clone();
    if item.is_empty(){
        let mut attach=json!({"itemType":"attachment","linkMode":"imported_file","title":r.title,"contentType":"application/pdf",
            "filename":r.filename,"tags":[],"relations":{}});
        if !r.collection.is_empty(){attach["collections"]=json!([r.collection]);}
        let response=request(client,reqwest::Method::POST,&format!("{prefix}/items"),&r.api_key)
            .header("Zotero-Write-Token",&r.write_token).json(&json!([attach])).send().await.map_err(|_|"创建 Zotero 附件失败".to_string())?;
        let result=parse(response).await?;
        item=result["successful"]["0"]["key"].as_str().or_else(||result["success"]["0"].as_str()).unwrap_or("").to_string();
        if !valid_key(&item){return Err("Zotero 未创建 PDF 附件".into());}
    }else{
        // Retry only an exact matching, still-empty attachment. Never overwrite an existing file.
        let remote=parse(request(client,reqwest::Method::GET,&format!("{prefix}/items/{item}"),&r.api_key)
            .send().await.map_err(|_|"读取待上传附件失败".to_string())?).await?;
        let d=&remote["data"];
        if d["itemType"]!="attachment"||d["linkMode"]!="imported_file"||d["filename"]!=r.filename||d["title"]!=r.title {
            return Err("待上传 Zotero 附件与所选文件不匹配".into());
        }
        if d["md5"]==r.md5{return Ok(json!({"uploaded":true,"attachment":item}));}
        if !d["md5"].is_null()&&d["md5"]!=""{return Err("Zotero 附件已存在文件，未覆盖".into());}
    }
    // A created empty attachment is reported on failure so explicit retry can resume it.
    let result:Result<(),String>=async{
        let file_path=format!("{prefix}/items/{item}/file");
        let mtime=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis().to_string();
        let length=data.len().to_string();
        let auth=request(client,reqwest::Method::POST,&file_path,&r.api_key).header("If-None-Match","*")
            .form(&[("md5",r.md5.as_str()),("filename",r.filename.as_str()),("filesize",length.as_str()),("mtime",mtime.as_str())])
            .send().await.map_err(|_|"Zotero 申请上传失败".to_string())?;
        let authorization=parse(auth).await?;
        if authorization["exists"]==Value::Bool(true)||authorization["exists"]==json!(1){return Ok(());}
        let url=reqwest::Url::parse(authorization["url"].as_str().unwrap_or("")).map_err(|_|"Zotero 上传地址无效".to_string())?;
        if !valid_storage(&url){return Err("Zotero 上传目标不在官方文件存储".into());}
        let content_type=authorization["contentType"].as_str().unwrap_or("");
        let leading=authorization["prefix"].as_str().unwrap_or("");
        let trailing=authorization["suffix"].as_str().unwrap_or("");
        let upload_key=authorization["uploadKey"].as_str().unwrap_or("");
        if !content_type.starts_with("multipart/form-data;")||content_type.len()>512||content_type.chars().any(char::is_control)||
            leading.len()+trailing.len()>1024*1024||upload_key.is_empty()||upload_key.len()>512{return Err("Zotero 上传许可无效".into());}
        let mut payload=Vec::with_capacity(leading.len()+data.len()+trailing.len());
        payload.extend_from_slice(leading.as_bytes());payload.extend_from_slice(&data);payload.extend_from_slice(trailing.as_bytes());
        let uploaded=client.post(url).header("Content-Type",content_type).body(payload).send().await.map_err(|_|"Zotero 文件上传失败".to_string())?;
        if uploaded.status().as_u16()!=201{return Err(error_code(uploaded.status().as_u16()));}
        let registered=request(client,reqwest::Method::POST,&file_path,&r.api_key).header("If-None-Match","*")
            .form(&[("upload",upload_key)]).send().await.map_err(|_|"Zotero 文件登记失败".to_string())?;
        if registered.status().as_u16()!=204{return Err(error_code(registered.status().as_u16()));}
        Ok(())
    }.await;
    match result {
        Ok(())=>Ok(json!({"uploaded":true,"attachment":item})),
        Err(error)=>Ok(json!({"uploaded":false,"attachment":item,"error":error})),
    }
}

#[tauri::command]
pub async fn zotero_cloud_request(request:ZoteroCloudRequest)->Result<Value,String>{
    let r=request;
    if r.api_key.is_empty()||r.api_key.len()>128||r.api_key.chars().any(|c|c.is_control()||c.is_whitespace())||
       r.q.len()>600||r.start>100000||(!r.collection.is_empty()&&!valid_key(&r.collection))||
       (!r.item_key.is_empty()&&!valid_key(&r.item_key))||(!r.file.is_empty()&&r.action!="upload"){
        return Err("无效 Zotero 请求".into());
    }
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(120)).build().map_err(|_|"无法初始化 Zotero 连接".to_string())?;
    if r.action=="verify"{return verify(&client,&r.api_key).await;}
    if r.user_id.is_empty()||r.user_id.len()>20||!r.user_id.bytes().all(|b|b.is_ascii_digit()){return Err("无效 Zotero 用户 ID".into());}
    let prefix=format!("/users/{}",r.user_id);
    if r.action=="upload"{return upload_file(&client,&prefix,&r).await;}
    if r.action=="file"&&valid_key(&r.item_key){return download(&client,&format!("{prefix}/items/{}/file",r.item_key),&r.api_key).await;}
    let path=match r.action.as_str(){
        "collections"=>format!("{prefix}/collections"),
        "items"=>if r.collection.is_empty(){format!("{prefix}/items/top")}else{format!("{prefix}/collections/{}/items/top",r.collection)},
        "children" if valid_key(&r.item_key)=>format!("{prefix}/items/{}/children",r.item_key),
        "item" if valid_key(&r.item_key)=>format!("{prefix}/items/{}",r.item_key),
        _=>return Err("不支持的 Zotero 操作".into()),
    };
    let mut req=request_builder(&client,&path,&r.api_key);
    if r.action=="items" || r.action=="collections" || r.action=="children"{
        req=req.query(&[("limit","50"),("start",&r.start.to_string()),("format","json")]);
        if r.action=="items"&&!r.q.is_empty(){req=req.query(&[("q",r.q.as_str())]);}
    }
    let response=req.send().await.map_err(|_|"Zotero 云端请求失败".to_string())?;
    let total=response.headers().get("Total-Results").and_then(|v|v.to_str().ok()).and_then(|v|v.parse::<u32>().ok());
    let body=parse(response).await?;
    Ok(json!({"data":body,"total":total}))
}
fn request_builder(client:&reqwest::Client,path:&str,key:&str)->reqwest::RequestBuilder{
    request(client,reqwest::Method::GET,path,key)
}
