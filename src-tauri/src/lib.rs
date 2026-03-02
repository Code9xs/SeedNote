mod config;
mod extract;
mod llm;
mod notes;
mod vector;

use config::{load_api_key_for_provider, save_api_key_for_provider, delete_api_key_for_provider, AppConfig, LlmProviderEntry};
use llm::{LlmProvider, OpenAIProvider};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

struct AppState {
    provider: tokio::sync::RwLock<Option<Arc<dyn LlmProvider>>>,
}

fn build_provider(base_url: &str, model: &str, api_key: String) -> Result<Arc<dyn LlmProvider>, String> {
    if base_url.is_empty() || model.is_empty() {
        return Err("base_url 和 model 不能为空".to_string());
    }
    if api_key.is_empty() {
        return Err("API Key 未配置".to_string());
    }
    let p: Arc<dyn LlmProvider> = Arc::new(OpenAIProvider::new(
        base_url.to_string(),
        api_key,
        model.to_string(),
    ));
    Ok(p)
}

async fn get_or_init_provider(state: &State<'_, AppState>) -> Result<Arc<dyn LlmProvider>, String> {
    {
        let guard = state.provider.read().await;
        if let Some(p) = guard.as_ref() {
            return Ok(Arc::clone(p));
        }
    }
    let app = AppConfig::load()?;
    let active = app.active_config().ok_or_else(|| "请先在设置中添加并激活一个 LLM 提供商".to_string())?;
    let api_key = load_api_key_for_provider(&active.id)
        .map_err(|_| "请为当前激活的提供商配置 API Key".to_string())?;
    let provider = build_provider(&active.base_url, &active.model, api_key)?;
    *state.provider.write().await = Some(Arc::clone(&provider));
    Ok(provider)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LlmProviderPayload {
    pub id: String,
    pub preset: String,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LlmConfigPayload {
    pub providers: Vec<LlmProviderPayload>,
    #[serde(rename = "activeId")]
    pub active_id: String,
}

#[tauri::command]
fn get_llm_config() -> Result<LlmConfigPayload, String> {
    let app = AppConfig::load()?;
    let providers: Vec<LlmProviderPayload> = app
        .llm_providers
        .iter()
        .map(|p| LlmProviderPayload {
            id: p.id.clone(),
            preset: p.preset.clone(),
            base_url: p.base_url.clone(),
            model: p.model.clone(),
            has_api_key: load_api_key_for_provider(&p.id).is_ok(),
        })
        .collect();
    Ok(LlmConfigPayload {
        providers,
        active_id: app.active_llm_id,
    })
}

#[derive(Debug, Deserialize)]
pub struct SaveLlmProviderPayload {
    pub id: String,
    pub preset: String,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
    pub model: String,
}

#[tauri::command]
async fn save_llm_provider(payload: SaveLlmProviderPayload, state: State<'_, AppState>) -> Result<(), String> {
    if payload.base_url.trim().is_empty() || payload.model.trim().is_empty() {
        return Err("Base URL 和模型不能为空".to_string());
    }
    let mut app = AppConfig::load()?;
    let entry = LlmProviderEntry {
        id: payload.id.clone(),
        preset: payload.preset,
        base_url: payload.base_url.trim().to_string(),
        model: payload.model.trim().to_string(),
    };
    if let Some(p) = app.llm_providers.iter_mut().find(|p| p.id == payload.id) {
        *p = entry;
    } else {
        app.llm_providers.push(entry);
    }
    app.save()?;
    *state.provider.write().await = None;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct SetActiveLlmPayload {
    pub id: String,
}

#[tauri::command]
async fn set_active_llm(payload: SetActiveLlmPayload, state: State<'_, AppState>) -> Result<(), String> {
    let id = payload.id;
    let mut app = AppConfig::load()?;
    if !app.llm_providers.iter().any(|p| p.id == id) {
        return Err("未找到该提供商".to_string());
    }
    app.active_llm_id = id;
    app.save()?;
    *state.provider.write().await = None;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct SetLlmApiKeyPayload {
    #[serde(rename = "providerId")]
    pub provider_id: String,
    #[serde(rename = "apiKey")]
    pub api_key: String,
}

#[tauri::command]
fn set_llm_api_key(payload: SetLlmApiKeyPayload) -> Result<(), String> {
    if payload.api_key.is_empty() {
        delete_api_key_for_provider(&payload.provider_id).ok();
        return Ok(());
    }
    save_api_key_for_provider(&payload.provider_id, &payload.api_key)
}

#[derive(Debug, Deserialize)]
pub struct DeleteLlmProviderPayload {
    pub id: String,
}

#[tauri::command]
async fn delete_llm_provider(payload: DeleteLlmProviderPayload, state: State<'_, AppState>) -> Result<(), String> {
    let id = payload.id;
    let mut app = AppConfig::load()?;
    app.llm_providers.retain(|p| p.id != id);
    if app.active_llm_id == id {
        app.active_llm_id = app.llm_providers.first().map(|p| p.id.clone()).unwrap_or_default();
    }
    app.save()?;
    delete_api_key_for_provider(&id).ok();
    *state.provider.write().await = None;
    Ok(())
}

#[tauri::command]
async fn test_llm_connection(state: State<'_, AppState>) -> Result<(), String> {
    let provider = get_or_init_provider(&state).await?;
    provider.test_connection().await
}

#[derive(Debug, Deserialize)]
pub struct ChatPayload {
    pub messages: Vec<ChatMessagePayload>,
}

#[derive(Debug, Deserialize)]
pub struct ChatMessagePayload {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct ChatStreamPayload {
    pub messages: Vec<ChatMessagePayload>,
    pub message_id: String,
}

#[tauri::command]
async fn chat_stream(
    app: AppHandle,
    payload: ChatStreamPayload,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let provider = get_or_init_provider(&state).await?;
    let messages: Vec<llm::ChatMessage> = payload
        .messages
        .into_iter()
        .map(|m| llm::ChatMessage {
            role: m.role,
            content: m.content,
        })
        .collect();
    let message_id = payload.message_id;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<String, String>>(64);
    let provider = Arc::clone(&provider);
    tauri::async_runtime::spawn(async move {
        let _ = provider.chat_stream(messages, tx).await;
    });
    while let Some(r) = rx.recv().await {
        match r {
            Ok(content) => {
                let _ = app.emit("chat-stream-chunk", (message_id.clone(), content));
            }
            Err(e) => {
                let _ = app.emit("chat-stream-error", (message_id.clone(), e));
                break;
            }
        }
    }
    let _ = app.emit("chat-stream-done", &message_id);
    Ok(())
}

#[tauri::command]
fn get_notes_root() -> Result<String, String> {
    Ok(config::AppConfig::load()?.notes_root)
}

#[tauri::command]
fn set_notes_root(root: String) -> Result<(), String> {
    let mut app = config::AppConfig::load()?;
    app.notes_root = root.trim().to_string();
    app.save()
}

#[tauri::command]
fn list_note_tree() -> Result<Vec<notes::NoteNode>, String> {
    notes::list_tree()
}

#[tauri::command]
fn read_note(logical_path: String) -> Result<String, String> {
    notes::read_note(&logical_path)
}

#[tauri::command]
fn save_note(logical_path: String, content: String) -> Result<(), String> {
    notes::save_note(&logical_path, &content)
}

#[tauri::command]
fn append_to_note(logical_path: String, content: String) -> Result<(), String> {
    notes::write_note(&logical_path, &content)
}

#[tauri::command]
fn delete_note(logical_path: String) -> Result<(), String> {
    notes::delete_note(&logical_path)
}

#[tauri::command]
fn move_note(from_logical: String, to_dir_logical: String) -> Result<(), String> {
    notes::move_note(&from_logical, &to_dir_logical)
}

#[tauri::command]
fn create_note_dir(logical_dir: String) -> Result<(), String> {
    notes::create_note_dir(&logical_dir)
}

#[tauri::command]
fn create_note(logical_path: String) -> Result<(), String> {
    notes::create_note(&logical_path)
}

#[tauri::command]
fn delete_note_dir(logical_dir: String) -> Result<(), String> {
    notes::delete_note_dir(&logical_dir)
}

#[derive(Debug, Deserialize)]
pub struct ArchiveNotePayload {
    #[serde(rename = "logicalPath")]
    pub logical_path: String,
    #[serde(rename = "newContent")]
    pub new_content: String,
}

/// 归档 AI 生成的笔记：若文件已存在则智能合并，否则直接创建；不阻塞 UI，由前端展示「知识已归档」提示
#[tauri::command]
async fn archive_note(
    payload: ArchiveNotePayload,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = payload.logical_path.trim().to_string();
    let content = payload.new_content.trim().to_string();
    if path.is_empty() || content.is_empty() {
        return Err("路径与内容不能为空".to_string());
    }
    let provider = get_or_init_provider(&state).await?;
    let exists = notes::note_exists(&path).map_err(|e| e.to_string())?;
    if exists {
        let old = notes::read_note(&path).map_err(|e| e.to_string())?;
        let merged = extract::smart_merge(&old, &content, Arc::clone(&provider)).await?;
        notes::save_note(&path, &merged).map_err(|e| e.to_string())?;
    } else {
        let abs = notes::resolve_path(&path).map_err(|e| e.to_string())?;
        if let Some(parent) = abs.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&abs, &content).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_taxonomy() -> Result<String, String> {
    config::load_taxonomy()
}

#[tauri::command]
fn set_taxonomy(json: String) -> Result<(), String> {
    config::save_taxonomy(&json)
}

#[tauri::command]
fn save_extract_rule(keywords: String, path: String) -> Result<(), String> {
    config::save_extract_rule(&config::ExtractRule {
        keywords: keywords.trim().to_string(),
        path: path.trim().to_string(),
    })
}

#[derive(Debug, Deserialize)]
pub struct ExtractPayload {
    pub messages: Vec<ChatMessagePayload>,
    pub taxonomy_json: String,
}

#[tauri::command]
async fn extract_to_note(
    payload: ExtractPayload,
    state: State<'_, AppState>,
) -> Result<extract::ExtractResult, String> {
    let provider = get_or_init_provider(&state).await?;
    let messages: Vec<llm::ChatMessage> = payload
        .messages
        .into_iter()
        .map(|m| llm::ChatMessage {
            role: m.role,
            content: m.content,
        })
        .collect();
    let existing_paths = notes::list_leaf_paths().unwrap_or_default();
    let rules = config::load_extract_rules().unwrap_or_default();
    let rules_hint: String = rules
        .iter()
        .map(|r| format!("{} -> {}", r.keywords, r.path))
        .collect::<Vec<_>>()
        .join("\n");
    extract::extract(
        messages,
        &existing_paths,
        &rules_hint,
        Arc::clone(&provider),
    )
    .await
}

#[tauri::command]
async fn chat(payload: ChatPayload, state: State<'_, AppState>) -> Result<String, String> {
    let provider = get_or_init_provider(&state).await?;
    let messages: Vec<llm::ChatMessage> = payload
        .messages
        .into_iter()
        .map(|m| llm::ChatMessage {
            role: m.role,
            content: m.content,
        })
        .collect();
    if messages.is_empty() {
        return Err("消息不能为空".to_string());
    }
    provider.chat(messages).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            provider: tokio::sync::RwLock::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_llm_config,
            save_llm_provider,
            set_active_llm,
            set_llm_api_key,
            delete_llm_provider,
            test_llm_connection,
            chat,
            chat_stream,
            get_notes_root,
            set_notes_root,
            list_note_tree,
            read_note,
            save_note,
            append_to_note,
            delete_note,
            move_note,
            create_note_dir,
            create_note,
            delete_note_dir,
            archive_note,
            extract_to_note,
            get_taxonomy,
            set_taxonomy,
            save_extract_rule,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
