use super::provider::{ChatMessage, ChatRequest, ChatResponse};
use super::LlmProvider;
use futures_util::StreamExt;
use reqwest::Client;
use serde_json::Value;

pub struct OpenAIProvider {
    chat_url: String,
    api_key: String,
    model: String,
    client: Client,
}

impl OpenAIProvider {
    /// path: 如 "/v1/chat/completions"（OpenAI/DeepSeek）或 "/chat/completions"（智谱等）
    pub fn new(base_url: String, api_key: String, model: String, path: &str) -> Self {
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| Client::new());
        let base = base_url.trim_end_matches('/').to_string();
        let chat_url = if path.starts_with('/') {
            format!("{}{}", base, path)
        } else {
            format!("{}/{}", base, path)
        };
        Self {
            chat_url,
            api_key,
            model,
            client,
        }
    }

    fn url(&self) -> &str {
        &self.chat_url
    }
}

#[async_trait::async_trait]
impl LlmProvider for OpenAIProvider {
    async fn chat(&self, messages: Vec<ChatMessage>) -> Result<String, String> {
        let body = ChatRequest {
            model: self.model.clone(),
            messages,
            stream: Some(false),
        };
        let res = self
            .client
            .post(self.url())
            .header("Authorization", format!("Bearer {}", self.api_key))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !res.status().is_success() {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            return Err(format!("HTTP {}: {}", status, text));
        }

        let json: ChatResponse = res.json().await.map_err(|e| e.to_string())?;
        let content = json
            .choices
            .first()
            .map(|c| c.message.content.clone())
            .unwrap_or_default();
        Ok(content)
    }

    async fn chat_stream(
        &self,
        messages: Vec<ChatMessage>,
        tx: tokio::sync::mpsc::Sender<Result<String, String>>,
    ) -> Result<(), String> {
        let body = ChatRequest {
            model: self.model.clone(),
            messages,
            stream: Some(true),
        };
        let res = self
            .client
            .post(self.url())
            .header("Authorization", format!("Bearer {}", self.api_key))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !res.status().is_success() {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            let _ = tx.send(Err(format!("HTTP {}: {}", status, text))).await;
            return Ok(());
        }

        let mut stream = res.bytes_stream();
        let mut buf = Vec::<u8>::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| e.to_string())?;
            buf.extend_from_slice(&chunk);
            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = String::from_utf8_lossy(&line);
                let line = line.trim();
                if line.starts_with("data: ") {
                    let data = line.trim_start_matches("data: ");
                    if data == "[DONE]" {
                        drop(tx);
                        return Ok(());
                    }
                    if let Ok(v) = serde_json::from_str::<Value>(data) {
                        if let Some(content) = v
                            .get("choices")
                            .and_then(|c| c.get(0))
                            .and_then(|c| c.get("delta"))
                            .and_then(|d| d.get("content"))
                            .and_then(|c| c.as_str())
                        {
                            if !content.is_empty() && tx.send(Ok(content.to_string())).await.is_err() {
                                return Ok(());
                            }
                        }
                    }
                }
            }
        }
        drop(tx);
        Ok(())
    }

    async fn test_connection(&self) -> Result<(), String> {
        let messages = vec![ChatMessage {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        self.chat(messages).await.map(|_| ())
    }
}
