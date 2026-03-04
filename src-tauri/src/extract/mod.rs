//! 对话提取：脱敏、分类建议、生成通用 Markdown 片段

use crate::llm::{ChatMessage, LlmProvider};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// 脱敏：移除 IP、私钥、业务域名等
pub fn desensitize(text: &str) -> String {
    use regex::Regex;
    use std::sync::OnceLock;

    static RE_IPV4: OnceLock<Regex> = OnceLock::new();
    static RE_PRIVATE_KEY: OnceLock<Regex> = OnceLock::new();
    static RE_API_KEY: OnceLock<Regex> = OnceLock::new();

    let re_ipv4 = RE_IPV4.get_or_init(|| Regex::new(r"\b(?:\d{1,3}\.){3}\d{1,3}\b").unwrap());
    let re_private_key = RE_PRIVATE_KEY.get_or_init(|| Regex::new(r"(?i)(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)[\s\S]*?(-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)").unwrap());
    let re_api_key = RE_API_KEY.get_or_init(|| Regex::new(r#"(?i)(api[_-]?key|apikey|secret)\s*[:=]\s*['"]?[\w-]{20,}['"]?"#).unwrap());

    let mut out = text.to_string();
    out = re_ipv4.replace_all(&out, "[IP]").to_string();
    out = re_private_key.replace_all(&out, "[PRIVATE_KEY]").to_string();
    out = re_api_key.replace_all(&out, "[API_KEY]").to_string();
    
    out
}

/// 提取结果：建议路径 + 通用 Markdown 内容
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractResult {
    /// 建议路径，如 "中间件/ES/运维命令"
    pub suggested_path: String,
    /// 提取的通用 Markdown 片段
    pub markdown: String,
}

/// 调用 LLM 做分类建议 + 生成 Markdown 片段
pub async fn extract(
    messages: Vec<ChatMessage>,
    existing_paths: &[String],
    rules_hint: &str,
    provider: Arc<dyn LlmProvider>,
) -> Result<ExtractResult, String> {
    let summary: String = messages
        .iter()
        .map(|m| format!("{}: {}", m.role, m.content))
        .collect::<Vec<_>>()
        .join("\n\n");
    let sanitized = desensitize(&summary);

    let paths_block = if existing_paths.is_empty() {
        "（当前笔记目录下暂无已有文件，请根据对话主题输出新分类路径。）".to_string()
    } else {
        format!(
            "当前笔记目录下已有以下文件路径（每行一个）：\n{}",
            existing_paths.join("\n")
        )
    };

    let system = format!(
        r#"你是一个笔记分类与摘要助手。

【分类规则】
{} 
请根据对话内容决定：若某条已有路径与本次内容最相关，则输出该路径（内容将追加到该文件）；否则输出一个新分类路径（用 / 分隔，2～3 层，如 操作系统/Linux/用户管理），将新建文件。若以下“用户历史规则”与当前对话相关，可优先采用其路径。

用户历史规则（关键词 -> 路径）：
{}

【内容提取规则】
笔记用于速查。保留与用户问题相关的要点、必要说明与示例；可包含多个方法或步骤，可适度详细。避免大段背景和重复啰嗦，不要包含 IP、私钥、具体业务名称。格式要求：内容必须以二级标题开头（## 简短标题），标题概括本段问题或主题，便于在笔记目录中查找；可按主题拆成多个 ## 小节，每节内可有多条要点或代码示例。"#,
        paths_block, rules_hint
    );

    let user = format!(
        "请对以下脱敏后的对话给出：\n第一行：仅一行，为建议路径（已有路径或新路径，用 / 分隔）。\n空一行后：结构清晰的 Markdown。要求：第一行必须是 ## 简短标题（概括用户问题，便于从目录查找），可包含多个要点或示例，避免冗长背景即可。\n\n---\n\n{}",
        sanitized
    );

    let response = provider
        .chat(vec![
            ChatMessage {
                role: "system".to_string(),
                content: system,
            },
            ChatMessage {
                role: "user".to_string(),
                content: user,
            },
        ])
        .await?;

    parse_extract_response(&response)
}

fn parse_extract_response(response: &str) -> Result<ExtractResult, String> {
    let mut suggested_path = String::new();
    let mut markdown = String::new();
    let mut seen_blank = false;
    for line in response.lines() {
        if !seen_blank {
            if line.trim().is_empty() {
                seen_blank = true;
                continue;
            }
            if suggested_path.is_empty() {
                suggested_path = line.trim().replace('\\', "/");
            }
            continue;
        }
        if !markdown.is_empty() {
            markdown.push('\n');
        }
        markdown.push_str(line);
    }
    if suggested_path.is_empty() {
        suggested_path = "未分类/其他".to_string();
    }
    Ok(ExtractResult {
        suggested_path,
        markdown: markdown.trim().to_string(),
    })
}

/// 智能合并：调用 LLM 将旧笔记内容与新内容合并，保留旧知识并按契合度插入新内容
pub async fn smart_merge(
    existing_content: &str,
    new_content: &str,
    provider: Arc<dyn LlmProvider>,
) -> Result<String, String> {
    let system = r#"你是笔记整理助手。请将「旧笔记内容」与「新内容」合并为一份 Markdown 文档。

规则：
1. 保留旧笔记中的全部已有知识，不要删减。
2. 新内容根据与原文各章节的契合度，插入到最合适的已有二级标题（##）下，或与相关段落合并；若与现有内容无直接关联，则在文末新增二级标题并写入。
3. 合并后保持单一 Markdown 结构：以二级标题（##）划分章节，同一主题只出现一次，避免重复。
4. 输出仅包含合并后的完整 Markdown，不要解释或前缀。"#.to_string();

    let user = format!(
        "【旧笔记内容】\n{}\n\n【新内容】\n{}\n\n请输出合并后的完整 Markdown：",
        existing_content.trim().is_empty().then(|| "(空)").unwrap_or(existing_content),
        new_content.trim()
    );

    let response = provider
        .chat(vec![
            ChatMessage {
                role: "system".to_string(),
                content: system,
            },
            ChatMessage {
                role: "user".to_string(),
                content: user,
            },
        ])
        .await?;

    let merged = response.trim().to_string();
    if merged.is_empty() {
        return Err("LLM 返回的合并结果为空".to_string());
    }
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_desensitize() {
        let s = "connect to 192.168.1.1 and use key abc123";
        assert!(desensitize(s).contains("[IP]"));
    }
}
