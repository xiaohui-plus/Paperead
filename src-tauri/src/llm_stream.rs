//! 手机端直连大模型。
//!
//! WebView 里 `fetch` 调厂商接口会被 CORS 拦（对方不返回 `Access-Control-*`），
//! 所以流式请求放在 Rust 里发，再把 SSE 增量通过 Tauri Channel 逐段推给前端，
//! 保持和服务端 `/api/papers/{id}/ask/stream` 一致的逐字体验。

use std::collections::HashSet;
use std::sync::Mutex;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

#[derive(Debug, Deserialize, Serialize)]
pub struct LlmMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    /// 前端生成的请求 id，用于中止。
    pub id: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub messages: Vec<LlmMessage>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LlmEvent {
    Delta { text: String },
    Done,
    Error { message: String },
}

/// 正在进行的请求 id；前端点「停止」时插入，流循环下次迭代就退出。
#[derive(Default)]
pub struct Cancels(Mutex<HashSet<String>>);

#[tauri::command]
pub async fn llm_cancel(id: String, cancels: State<'_, Cancels>) -> Result<(), String> {
    let mut set = cancels.0.lock().map_err(|error| error.to_string())?;
    set.insert(id);
    Ok(())
}

fn is_cancelled(cancels: &Cancels, id: &str) -> bool {
    cancels
        .0
        .lock()
        .map(|set| set.contains(id))
        .unwrap_or(false)
}

/// 请求结束时清掉占位，避免取消集合无限增长。
struct CancelGuard<'a> {
    cancels: &'a Cancels,
    id: String,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut set) = self.cancels.0.lock() {
            set.remove(&self.id);
        }
    }
}

/// 与 `paperead/llm.py` 保持一致：这些模型的 temperature 固定，显式传会报错。
fn fixed_temperature_model(model: &str) -> bool {
    let name = model.to_lowercase();
    name.starts_with("kimi-k3") || name.starts_with("kimi-k2.5")
}

/// OpenAI GPT-5 / GPT-6 及 o 系列推理模型：不支持自定义 temperature，
/// 输出上限要用 max_completion_tokens（旧参数会 400）。
fn reasoning_model(model: &str) -> bool {
    let name = model.rsplit('/').next().unwrap_or(model).to_lowercase();
    ["gpt-5", "gpt-6", "o1", "o3", "o4"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}

fn endpoint(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    }
}

const READING_MAX_MESSAGE_CHARS: usize = 240_000;
const READING_MAX_TOTAL_CHARS: usize = 260_000;
const READING_MAX_TOTAL_BYTES: usize = 1_048_576;

fn bounded_reading_messages(messages: &[LlmMessage]) -> bool {
    if messages.is_empty() || messages.len() > 12 || messages.last().map(|m| m.role.as_str()) != Some("user") {
        return false;
    }
    let mut chars = 0usize;
    let mut bytes = 0usize;
    for message in messages {
        if !matches!(message.role.as_str(), "system" | "user" | "assistant") || message.content.trim().is_empty() {
            return false;
        }
        let n = message.content.chars().count();
        if n > READING_MAX_MESSAGE_CHARS { return false; }
        chars = chars.saturating_add(n);
        bytes = bytes.saturating_add(message.content.len());
    }
    chars <= READING_MAX_TOTAL_CHARS && bytes <= READING_MAX_TOTAL_BYTES
}

#[tauri::command]
pub async fn llm_stream(
    request: LlmRequest,
    on_event: Channel<LlmEvent>,
    cancels: State<'_, Cancels>,
) -> Result<(), String> {
    if !bounded_reading_messages(&request.messages) || request.max_tokens.is_some_and(|n| n == 0 || n > 8000) {
        return Err("阅读 AI 内容或输出额度超出安全传输上限。".into());
    }
    if request.model.trim().is_empty() {
        return Err("模型名不能为空".into());
    }
    let key = request.api_key.trim();
    if key.starts_with("stored:model:") || key.starts_with("env:") {
        return Err("电脑端密钥引用不能直接用于手机模型。请连接电脑或填写本机 API Key。".into());
    }
    let parsed = reqwest::Url::parse(&request.base_url)
        .map_err(|_| "模型接口地址无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty()
        || parsed.password().is_some() {
        return Err("模型接口地址必须是有效的 HTTP(S) 地址".into());
    }
    let _guard = CancelGuard {
        cancels: &cancels,
        id: request.id.clone(),
    };

    let mut body = serde_json::json!({
        "model": request.model,
        "messages": request.messages,
        "stream": true,
    });
    let is_reasoning = reasoning_model(&request.model);
    if !is_reasoning && !fixed_temperature_model(&request.model) {
        body["temperature"] = serde_json::json!(request.temperature.unwrap_or(0.25));
    }
    if let Some(max_tokens) = request.max_tokens {
        if is_reasoning {
            body["max_completion_tokens"] = serde_json::json!(max_tokens);
        } else {
            body["max_tokens"] = serde_json::json!(max_tokens);
        }
    }

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|error| format!("初始化网络失败：{error}"))?;

    let mut builder = client
        .post(endpoint(&request.base_url))
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .json(&body);
    if !request.api_key.trim().is_empty() {
        builder = builder.header("Authorization", format!("Bearer {}", request.api_key.trim()));
    }

    let response = builder.send().await.map_err(|error| {
        let message = if error.is_connect() {
            format!("无法连接模型服务：{error}")
        } else if error.is_timeout() {
            "连接模型服务超时".to_string()
        } else {
            format!("请求模型失败：{error}")
        };
        let _ = on_event.send(LlmEvent::Error {
            message: message.clone(),
        });
        message
    })?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let message = match status {
            401 | 403 => "模型认证失败，请检查 API Key、接口地址及权限。".to_string(),
            400 => "模型拒绝了请求，请检查上下文容量或模型配置。".to_string(),
            413 => "模型请求超过服务允许的上下文或消息大小。".to_string(),
            402 => "模型账户额度不足，请检查余额。".to_string(),
            429 => "模型服务限流，请稍后重试。".to_string(),
            _ => format!("模型请求失败（HTTP {status}），请检查模型配置与网络。"),
        };
        let _ = on_event.send(LlmEvent::Error {
            message: message.clone(),
        });
        return Err(message);
    }

    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::with_capacity(8192);

    while let Some(chunk) = stream.next().await {
        if is_cancelled(&cancels, &request.id) {
            break;
        }
        let chunk = match chunk {
            Ok(bytes) => bytes,
            Err(error) => {
                let message = format!("读取模型流失败：{error}");
                let _ = on_event.send(LlmEvent::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
        };
        buffer.extend_from_slice(&chunk);

        // SSE 以换行分帧；多字节 UTF-8 字符不会包含 0x0A，按行切分是安全的。
        while let Some(pos) = buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = buffer.drain(..=pos).collect();
            let text = String::from_utf8_lossy(&line);
            let text = text.trim();
            let Some(payload) = text.strip_prefix("data:") else {
                continue;
            };
            let payload = payload.trim();
            if payload.is_empty() {
                continue;
            }
            if payload == "[DONE]" {
                let _ = on_event.send(LlmEvent::Done);
                return Ok(());
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
                continue;
            };
            if let Some(message) = value.get("error").and_then(|error| error.get("message")) {
                let message = format!("模型返回错误：{message}");
                let _ = on_event.send(LlmEvent::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
            if let Some(delta) = value
                .get("choices")
                .and_then(|choices| choices.get(0))
                .and_then(|choice| choice.get("delta"))
                .and_then(|delta| delta.get("content"))
                .and_then(|content| content.as_str())
            {
                if !delta.is_empty() && on_event.send(LlmEvent::Delta { text: delta.to_string() }).is_err() {
                    // 前端已经销毁（切走页面），停止拉流。
                    return Ok(());
                }
            }
        }
    }

    let _ = on_event.send(LlmEvent::Done);
    Ok(())
}

#[cfg(test)]
mod reading_bounds_tests {
    use super::*;
    fn message(role: &str, text: String) -> LlmMessage { LlmMessage { role: role.into(), content: text } }
    #[test]
    fn admits_typical_full_paper_and_rejects_unbounded_context() {
        assert!(bounded_reading_messages(&[message("system", "Answer the question".into()), message("user", "a".repeat(60_000))]));
        assert!(!bounded_reading_messages(&[message("user", "a".repeat(240_001))]));
        assert!(!bounded_reading_messages(&[message("system", "a".repeat(30_000)), message("user", "a".repeat(240_000))]));
        assert!(!bounded_reading_messages(&[message("tool", "bad".into()), message("user", "q".into())]));
        assert!(bounded_reading_messages(&[message("user", "𝑄".repeat(60_000))]));
    }
}
