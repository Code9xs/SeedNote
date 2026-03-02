use serde::{Deserialize, Serialize};

/// 单条消息（OpenAI 风格）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String, // "system" | "user" | "assistant"
    pub content: String,
}

/// 聊天请求（非流式）
#[derive(Debug, Clone, Serialize)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<bool>,
}

/// 聊天响应（非流式）
#[derive(Debug, Deserialize)]
pub struct ChatResponse {
    pub choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
pub struct ChatChoice {
    pub message: ChatMessage,
    #[serde(default)]
    pub finish_reason: Option<String>,
}

/// LLM 提供商 trait：统一对话与后续提取的调用接口
#[async_trait::async_trait]
pub trait LlmProvider: Send + Sync {
    /// 发送聊天请求，返回完整回复（非流式）
    async fn chat(&self, messages: Vec<ChatMessage>) -> Result<String, String>;

    /// 流式聊天：每收到一段 content delta 就通过 tx 发送 Ok(content)，结束时 drop(tx)；出错时发送 Err(e)
    async fn chat_stream(
        &self,
        messages: Vec<ChatMessage>,
        tx: tokio::sync::mpsc::Sender<Result<String, String>>,
    ) -> Result<(), String>;

    /// 测试连接：发一条极短请求看是否可达
    async fn test_connection(&self) -> Result<(), String>;
}
