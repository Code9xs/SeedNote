mod config;
mod extract;
mod llm;
mod notes;
mod vector;
pub mod commands;

use config::{load_api_key_for_provider, save_api_key_for_provider, delete_api_key_for_provider, AppConfig, LlmProviderEntry};
use llm::{LlmProvider, OpenAIProvider};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

pub(crate) struct AppState {
    pub(crate) provider: tokio::sync::RwLock<Option<Arc<dyn LlmProvider>>>,
    pub(crate) notes_root: tokio::sync::RwLock<Option<String>>,
}

pub(crate) async fn get_notes_root_cached(state: &State<'_, AppState>) -> Result<String, String> {
    {
        let guard = state.notes_root.read().await;
        if let Some(r) = guard.as_ref() {
            return Ok(r.clone());
        }
    }
    let app = AppConfig::load()?;
    let root = app.notes_root;
    *state.notes_root.write().await = Some(root.clone());
    Ok(root)
}

fn build_provider(entry: &LlmProviderEntry, api_key: String) -> Result<Arc<dyn LlmProvider>, String> {
    if entry.base_url.is_empty() || entry.model.is_empty() {
        return Err("base_url 和 model 不能为空".to_string());
    }
    if api_key.is_empty() {
        return Err("API Key 未配置".to_string());
    }
    let path = match entry.preset.as_str() {
        "zhipu" => "/chat/completions",
        _ => "/v1/chat/completions",
    };
    let p: Arc<dyn LlmProvider> = Arc::new(OpenAIProvider::new(
        entry.base_url.clone(),
        api_key,
        entry.model.clone(),
        path,
    ));
    Ok(p)
}

pub(crate) async fn get_or_init_provider(state: &State<'_, AppState>) -> Result<Arc<dyn LlmProvider>, String> {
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
    let provider = build_provider(active, api_key)?;
    *state.provider.write().await = Some(Arc::clone(&provider));
    Ok(provider)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            provider: tokio::sync::RwLock::new(None),
            notes_root: tokio::sync::RwLock::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_llm_config,
            commands::save_llm_provider,
            commands::set_active_llm,
            commands::set_llm_api_key,
            commands::delete_llm_provider,
            commands::test_llm_connection,
            commands::chat,
            commands::chat_stream,
            commands::get_notes_root,
            commands::set_notes_root,
            commands::list_note_tree,
            commands::search_notes,
            commands::read_note,
            commands::save_note,
            commands::append_to_note,
            commands::delete_note,
            commands::move_note,
            commands::create_note_dir,
            commands::create_note,
            commands::delete_note_dir,
            commands::archive_note,
            commands::extract_to_note,
            commands::get_taxonomy,
            commands::set_taxonomy,
            commands::save_extract_rule,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
