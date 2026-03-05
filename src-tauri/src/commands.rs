use crate::{AppState, config::{self, AppConfig, LlmProviderEntry, load_api_key_for_provider, save_api_key_for_provider, delete_api_key_for_provider}, extract, llm, notes, get_notes_root_cached, get_or_init_provider};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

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
pub fn get_llm_config() -> Result<LlmConfigPayload, String> {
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
pub async fn save_llm_provider(payload: SaveLlmProviderPayload, state: State<'_, AppState>) -> Result<(), String> {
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
pub async fn set_active_llm(payload: SetActiveLlmPayload, state: State<'_, AppState>) -> Result<(), String> {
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
pub async fn set_llm_api_key(payload: SetLlmApiKeyPayload, state: State<'_, AppState>) -> Result<(), String> {
    if payload.api_key.is_empty() {
        delete_api_key_for_provider(&payload.provider_id).ok();
    } else {
        save_api_key_for_provider(&payload.provider_id, &payload.api_key)?;
    }
    *state.provider.write().await = None;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct DeleteLlmProviderPayload {
    pub id: String,
}

#[tauri::command]
pub async fn delete_llm_provider(payload: DeleteLlmProviderPayload, state: State<'_, AppState>) -> Result<(), String> {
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
pub async fn test_llm_connection(state: State<'_, AppState>) -> Result<(), String> {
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
pub async fn chat_stream(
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
pub async fn chat(payload: ChatPayload, state: State<'_, AppState>) -> Result<String, String> {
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

#[tauri::command]
pub async fn get_notes_root(state: State<'_, AppState>) -> Result<String, String> {
    get_notes_root_cached(&state).await
}

#[tauri::command]
pub async fn set_notes_root(root: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut app = config::AppConfig::load()?;
    let new_root = root.trim().to_string();
    app.notes_root = new_root.clone();
    app.save()?;
    *state.notes_root.write().await = Some(new_root);
    Ok(())
}

#[tauri::command]
pub async fn list_note_tree(state: State<'_, AppState>) -> Result<Vec<notes::NoteNode>, String> {
    let root = get_notes_root_cached(&state).await?;
    notes::list_tree(&root)
}

#[derive(Debug, Deserialize)]
pub struct SearchNotesPayload {
    pub query: String,
    pub limit: Option<usize>,
}

#[tauri::command]
pub async fn search_notes(
    payload: SearchNotesPayload,
    state: State<'_, AppState>,
) -> Result<Vec<notes::NoteSearchHit>, String> {
    let root = get_notes_root_cached(&state).await?;
    let limit = payload.limit.unwrap_or(30).min(100);
    notes::search_notes(&root, &payload.query, limit)
}

#[tauri::command]
pub async fn read_note(logical_path: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = get_notes_root_cached(&state).await?;
    notes::read_note(&root, &logical_path)
}

#[tauri::command]
pub async fn save_note(logical_path: String, content: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::save_note(&root, &logical_path, &content)
}

#[tauri::command]
pub async fn append_to_note(logical_path: String, content: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::write_note(&root, &logical_path, &content)
}

#[tauri::command]
pub async fn delete_note(logical_path: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::delete_note(&root, &logical_path)
}

#[tauri::command]
pub async fn move_note(from_logical: String, to_dir_logical: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::move_note(&root, &from_logical, &to_dir_logical)
}

#[tauri::command]
pub async fn create_note_dir(logical_dir: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::create_note_dir(&root, &logical_dir)
}

#[tauri::command]
pub async fn create_note(logical_path: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::create_note(&root, &logical_path)
}

#[tauri::command]
pub async fn delete_note_dir(logical_dir: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = get_notes_root_cached(&state).await?;
    notes::delete_note_dir(&root, &logical_dir)
}

#[derive(Debug, Deserialize)]
pub struct ArchiveNotePayload {
    #[serde(rename = "logicalPath")]
    pub logical_path: String,
    #[serde(rename = "newContent")]
    pub new_content: String,
}

#[tauri::command]
pub async fn archive_note(
    payload: ArchiveNotePayload,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = payload.logical_path.trim().to_string();
    let content = payload.new_content.trim().to_string();
    if path.is_empty() || content.is_empty() {
        return Err("路径与内容不能为空".to_string());
    }
    let provider = get_or_init_provider(&state).await?;
    let root_dir = get_notes_root_cached(&state).await?;
    let exists = notes::note_exists(&root_dir, &path).map_err(|e| e.to_string())?;
    if exists {
        let old = notes::read_note(&root_dir, &path).map_err(|e| e.to_string())?;
        let merged = extract::smart_merge(&old, &content, Arc::clone(&provider)).await?;
        notes::save_note(&root_dir, &path, &merged).map_err(|e| e.to_string())?;
    } else {
        let abs = notes::resolve_path(&root_dir, &path).map_err(|e| e.to_string())?;
        if let Some(parent) = abs.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&abs, &content).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_taxonomy() -> Result<String, String> {
    config::load_taxonomy()
}

#[tauri::command]
pub fn set_taxonomy(json: String) -> Result<(), String> {
    config::save_taxonomy(&json)
}

#[tauri::command]
pub fn save_extract_rule(keywords: String, path: String) -> Result<(), String> {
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
pub async fn extract_to_note(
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
    let root_dir = get_notes_root_cached(&state).await?;
    let existing_paths = notes::list_leaf_paths(&root_dir).unwrap_or_default();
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
