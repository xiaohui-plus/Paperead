use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

const BASE: &str = "https://dav.jianguoyun.com/dav/";
const MAX_BINARY: usize = 4 * 1024 * 1024 + 64;
const MAX_BASE64: usize = 6 * 1024 * 1024;
const MAX_RAW_UPLOAD: usize = 32 * 1024 * 1024;
const MAX_UPLOAD_BASE64: usize = ((MAX_RAW_UPLOAD + 2) / 3) * 4;
const ACCOUNT_FOLDER: &str = "Paperead Library";

#[derive(Deserialize)]
pub struct NutstoreRequest {
    method: String,
    path: String,
    account: String,
    password: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    segments: Vec<String>,
    offset: Option<u64>,
    length: Option<u64>,
    #[serde(rename = "ifMatch")]
    if_match: Option<String>,
}
#[derive(Serialize)]
pub struct NutstoreResponse {
    status: u16,
    body: String,
    #[serde(rename = "range", skip_serializing_if = "Option::is_none")]
    byte_range: Option<String>,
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
fn browse_url(segments:&[String],folder:bool)->Result<reqwest::Url,String>{
    if segments.len()>32 || segments.first().is_some_and(|v|v.eq_ignore_ascii_case("Paperead-v1")) ||
        segments.iter().any(|v|v.is_empty()||v=="."||v==".."||v.len()>255||v.chars().any(|c|c.is_control()||c=='/'||c=='\\')||v.as_bytes().windows(3).any(|w|w[0]==b'%'&&w[1].is_ascii_hexdigit()&&w[2].is_ascii_hexdigit())) {
        return Err("无效的网盘路径".into());
    }
    let mut url=reqwest::Url::parse(BASE).map_err(|_|"无效的坚果云地址".to_string())?;
    if !segments.is_empty() {
        let mut parts=url.path_segments_mut().map_err(|_|"无效的网盘路径".to_string())?;
        parts.pop_if_empty();
        for segment in segments {parts.push(segment);}
        if folder {parts.push("");}
    }
    if url.as_str().len()>4096 {return Err("网盘路径过长".into());}
    Ok(url)
}
#[tauri::command]
pub async fn nutstore_request(request: NutstoreRequest) -> Result<NutstoreResponse,String> {
    let r=request;
    let listing=r.method=="LIST";
    let reading=r.method=="READ";
    let browse=listing||reading;
    let creating=r.method=="CREATE_LIBRARY";
    let publishing=r.method=="PUBLISH";
    let account_write=creating||publishing;
    if account_write && (r.segments.first().map(String::as_str)!=Some(ACCOUNT_FOLDER)||r.segments.len()!=(if creating{1}else{2})) {return Err("Invalid library path".into());}
    if publishing && !r.segments.last().is_some_and(|v| [".pdf",".md",".markdown"].iter().any(|ext|v.to_lowercase().ends_with(*ext))) {return Err("Unsupported original".into());}
    if (!browse&&!account_write&&!allowed(&r.method,&r.path)) || r.account.is_empty() || r.account.len()>254 || r.password.is_empty() || r.password.len()>256 || r.account.contains(':') || r.account.chars().chain(r.password.chars()).any(|c|c.is_control()) || r.body.len()>(if publishing{MAX_UPLOAD_BASE64}else{MAX_BASE64}) || (r.method!="PUT" && !publishing && !r.body.is_empty()) {
        return Err("无效的坚果云请求".into());
    }
    let url=if browse||account_write {browse_url(&r.segments,listing||creating)?}else{reqwest::Url::parse(&format!("{BASE}{}",r.path)).map_err(|_|"无效的网盘路径".to_string())?};
    let mut range_header=None;
    if reading {
        let file=r.segments.last().ok_or("无效的文献路径".to_string())?.to_lowercase();
        if ![".pdf",".md",".markdown"].iter().any(|ext|file.ends_with(*ext)){return Err("该文件不支持预览".into());}
        let offset=r.offset.ok_or("无效的读取范围".to_string())?;
        let length=r.length.ok_or("无效的读取范围".to_string())?;
        if length==0||length>4*1024*1024||offset.checked_add(length).map_or(true,|v|v>200*1024*1024){return Err("无效的读取范围".into());}
        range_header=Some(format!("bytes={offset}-{}",offset+length-1));
    }
    let mut body=STANDARD.decode(r.body).map_err(|_|"无效的加密文件".to_string())?;
    if body.len()>(if publishing{MAX_RAW_UPLOAD}else{MAX_BINARY}) || (publishing&&body.is_empty()) || (r.method=="PUT" && body.len()<29) {return Err("文件分块大小无效".into());}
    if publishing {
        let pdf=r.segments.last().is_some_and(|v|v.to_lowercase().ends_with(".pdf"));
        if (pdf&&!body[..body.len().min(1024)].windows(5).any(|w|w==b"%PDF-")) || (!pdf&&(body.len()>10*1024*1024||std::str::from_utf8(&body).map_or(true,|v|v.trim().is_empty()))) {return Err("Invalid original".into());}
    }
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(std::time::Duration::from_secs(10)).timeout(std::time::Duration::from_secs(if account_write{150}else{45})).build().map_err(|_|"无法连接坚果云".to_string())?;
    let actual=if listing{"PROPFIND"}else if reading{"GET"}else if creating{"MKCOL"}else if publishing{"PUT"}else{r.method.as_str()};
    let method=reqwest::Method::from_bytes(actual.as_bytes()).map_err(|_|"无效的请求".to_string())?;
    let mut builder=client.request(method,url).basic_auth(r.account,Some(r.password)).header("Accept-Encoding","identity");
    if listing {
        body=b"<?xml version=\"1.0\"?><propfind xmlns=\"DAV:\"><prop><resourcetype/><displayname/><getcontentlength/><getlastmodified/><getetag/></prop></propfind>".to_vec();
        builder=builder.header("Depth","1").header("Content-Type","application/xml");
    }else if reading {
        if let Some(range)=range_header {builder=builder.header("Range",range);}
        if let Some(tag)=r.if_match {
            if tag.len()>256||tag.len()<3||!tag.starts_with('"')||!tag.ends_with('"')||tag.chars().any(|c|c.is_control()) {return Err("无效的文件版本".into());}
            builder=builder.header("If-Match",tag);
        }
    }else if r.method=="PROPFIND" {
        body=b"<?xml version=\"1.0\"?><propfind xmlns=\"DAV:\"><prop><resourcetype/></prop></propfind>".to_vec();
        builder=builder.header("Depth","0").header("Content-Type","application/xml");
    }else if publishing {builder=builder.header("If-None-Match","*").header("Content-Type",if r.segments.last().is_some_and(|v|v.to_lowercase().ends_with(".pdf")){"application/pdf"}else{"text/markdown; charset=utf-8"});}else if r.method=="PUT" {builder=builder.header("Content-Type","application/octet-stream");}
    let response=builder.body(body).send().await.map_err(|_|"坚果云暂时无法连接".to_string())?;
    let status=response.status().as_u16();
    let byte_range=if reading {Some(response.headers().get("content-range").and_then(|v|v.to_str().ok()).unwrap_or("").to_string())}else{None};
    let mut data=Vec::new();
    if (listing&&status==207)||(reading&&(status==200||status==206))||(r.method=="GET"&&status==200) {
        let mut stream=response.bytes_stream();
        while let Some(chunk)=stream.next().await {
            let chunk=chunk.map_err(|_|"坚果云下载中断".to_string())?;
            if data.len().saturating_add(chunk.len())>MAX_BINARY {return Err("云端文件分块过大或不支持分段读取".into());}
            data.extend_from_slice(&chunk);
        }
    }
    Ok(NutstoreResponse{ status, body: STANDARD.encode(data), byte_range })
}
