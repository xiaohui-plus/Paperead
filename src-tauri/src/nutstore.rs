use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

const BASE: &str = "https://dav.jianguoyun.com/dav/";
const MAX_BINARY: usize = 4 * 1024 * 1024 + 64;
const MAX_BASE64: usize = 6 * 1024 * 1024;

#[derive(Deserialize)]
pub struct NutstoreRequest {
    method: String,
    path: String,
    account: String,
    password: String,
    #[serde(default)]
    body: String,
}
#[derive(Serialize)]
pub struct NutstoreResponse {
    status: u16,
    body: String,
}
fn hex_len(s: &str, n: usize) -> bool { s.len()==n && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn allowed(method: &str, path: &str) -> bool {
    if method=="PROPFIND" { return path.is_empty(); }
    if path.len()>180 || !path.starts_with("Paperead-v1/") {return false;}
    let parts: Vec<&str> = path.split('/').collect();
    if method=="MKCOL" {
        return match parts.as_slice() {
            ["Paperead-v1",""] => true,
            ["Paperead-v1",g,""] => hex_len(g,32),
            ["Paperead-v1",g,o,""] => hex_len(g,32) && hex_len(o,64),
            _ => false,
        };
    }
    if method!="GET" && method!="PUT" {return false;}
    match parts.as_slice() {
        ["Paperead-v1",g,o,f] => hex_len(g,32) && hex_len(o,64) &&
            (*f=="manifest.bin" || (f.len()==11 && f.starts_with("part") && f.ends_with(".bin") && f.as_bytes()[4..7].iter().all(|b| b.is_ascii_digit()))),
        _ => false,
    }
}
#[tauri::command]
pub async fn nutstore_request(request: NutstoreRequest) -> Result<NutstoreResponse,String> {
    let r=request;
    if !allowed(&r.method,&r.path) || r.account.is_empty() || r.account.len()>254 || r.password.is_empty() || r.password.len()>256 || r.account.contains(':') || r.account.chars().chain(r.password.chars()).any(|c|c.is_control()) || r.body.len()>MAX_BASE64 || (r.method!="PUT" && !r.body.is_empty()) {
        return Err("无效的坚果云请求".into());
    }
    let mut body=STANDARD.decode(r.body).map_err(|_|"无效的加密文件".to_string())?;
    if body.len()>MAX_BINARY || (r.method=="PUT" && body.len()<29) {return Err("文件分块大小无效".into());}
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(std::time::Duration::from_secs(10)).timeout(std::time::Duration::from_secs(45)).build().map_err(|_|"无法连接坚果云".to_string())?;
    let method=reqwest::Method::from_bytes(r.method.as_bytes()).map_err(|_|"无效的请求".to_string())?;
    let mut builder=client.request(method,format!("{BASE}{}",r.path)).basic_auth(r.account,Some(r.password));
    if r.method=="PROPFIND" {
        body=b"<?xml version=\"1.0\"?><propfind xmlns=\"DAV:\"><prop><resourcetype/></prop></propfind>".to_vec();
        builder=builder.header("Depth","0").header("Content-Type","application/xml");
    }else if r.method=="PUT" {builder=builder.header("Content-Type","application/octet-stream");}
    let response=builder.body(body).send().await.map_err(|_|"坚果云暂时无法连接".to_string())?;
    let status=response.status().as_u16();
    let mut data=Vec::new();
    if r.method=="GET" && status==200 {
        let mut stream=response.bytes_stream();
        while let Some(chunk)=stream.next().await {
            let chunk=chunk.map_err(|_|"坚果云下载中断".to_string())?;
            if data.len().saturating_add(chunk.len())>MAX_BINARY {return Err("云端文件分块过大".into());}
            data.extend_from_slice(&chunk);
        }
    }
    Ok(NutstoreResponse{ status, body: STANDARD.encode(data) })
}