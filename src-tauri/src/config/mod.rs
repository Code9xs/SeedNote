use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const SERVICE_NAME: &str = "com.seednote.app";
const KEY_NAME: &str = "llm_api_key";

fn config_dir() -> Result<PathBuf, String> {
    dirs::config_dir()
        .map(|p| p.join("SeedNote"))
        .ok_or_else(|| "无法获取配置目录".to_string())
}

fn ensure_config_dir() -> Result<PathBuf, String> {
    let dir = config_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// 应用配置（含 LLM 与笔记根目录）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub notes_root: String,
    /// 多提供商配置（旧版单条 llm 会在 load 时迁移）
    #[serde(default)]
    pub llm_providers: Vec<LlmProviderEntry>,
    #[serde(default)]
    pub active_llm_id: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            notes_root: String::new(),
            llm_providers: Vec::new(),
            active_llm_id: String::new(),
        }
    }
}

/// 旧版单条 LLM 配置（用于反序列化迁移）
#[derive(Debug, Clone, Serialize, Deserialize)]
struct LlmConfigLegacy {
    pub provider: String,
    pub base_url: String,
    pub model: String,
}

/// 单个 LLM 提供商配置（不含 API Key，Key 按 id 存钥匙串）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmProviderEntry {
    pub id: String,
    /// 预设类型: openai | deepseek | gemini | custom
    pub preset: String,
    pub base_url: String,
    pub model: String,
}

/// 当前激活的 LLM 配置（用于运行时构建 provider）
#[derive(Debug, Clone)]
pub struct LlmConfig {
    pub base_url: String,
    pub model: String,
}

fn taxonomy_path() -> Result<PathBuf, String> {
    Ok(ensure_config_dir()?.join("taxonomy.json"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AppConfigRaw {
    #[serde(default)]
    notes_root: String,
    #[serde(default)]
    llm_providers: Vec<LlmProviderEntry>,
    #[serde(default)]
    active_llm_id: String,
    /// 旧版单条配置，load 时迁移到 llm_providers
    #[serde(default)]
    llm: Option<LlmConfigLegacy>,
}

impl AppConfig {
    pub fn config_path() -> Result<PathBuf, String> {
        Ok(ensure_config_dir()?.join("config.json"))
    }

    pub fn load() -> Result<Self, String> {
        let path = Self::config_path()?;
        if !path.exists() {
            return Ok(Self::default());
        }
        let s = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let raw: AppConfigRaw = serde_json::from_str(&s).map_err(|e| e.to_string())?;
        let mut app = Self {
            notes_root: raw.notes_root,
            llm_providers: raw.llm_providers,
            active_llm_id: raw.active_llm_id,
        };
        if app.llm_providers.is_empty() && raw.llm.is_some() {
            let leg = raw.llm.unwrap();
            let id = "default".to_string();
            app.llm_providers.push(LlmProviderEntry {
                id: id.clone(),
                preset: leg.provider,
                base_url: leg.base_url,
                model: leg.model,
            });
            app.active_llm_id = id;
        }
        Ok(app)
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_path()?;
        let s = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(&path, s).map_err(|e| e.to_string())
    }

    pub fn active_config(&self) -> Option<&LlmProviderEntry> {
        if self.active_llm_id.is_empty() {
            return self.llm_providers.first();
        }
        self.llm_providers.iter().find(|p| p.id == self.active_llm_id)
    }
}

/// 按提供商 id 读写 API Key（钥匙串 key 为 llm_api_key_{id}）
pub fn load_api_key_for_provider(provider_id: &str) -> Result<String, String> {
    let key = format!("{}_{}", KEY_NAME, provider_id);
    let keyring = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    let out = keyring.get_password().map_err(|e| e.to_string());
    if out.is_err() && provider_id == "default" {
        let fallback = keyring::Entry::new(SERVICE_NAME, KEY_NAME).map_err(|e| e.to_string())?;
        if let Ok(pw) = fallback.get_password() {
            return Ok(pw);
        }
    }
    out
}

pub fn save_api_key_for_provider(provider_id: &str, api_key: &str) -> Result<(), String> {
    let key = format!("{}_{}", KEY_NAME, provider_id);
    let keyring = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    keyring.set_password(api_key).map_err(|e| e.to_string())
}

pub fn delete_api_key_for_provider(provider_id: &str) -> Result<(), String> {
    let key = format!("{}_{}", KEY_NAME, provider_id);
    let keyring = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    keyring.delete_password().map_err(|e| e.to_string())
}

impl LlmConfig {
    pub fn load() -> Result<Self, String> {
        let app = AppConfig::load()?;
        let entry = app.active_config().ok_or_else(|| "未配置任何 LLM 提供商".to_string())?;
        Ok(Self {
            base_url: entry.base_url.clone(),
            model: entry.model.clone(),
        })
    }
}

/// 分类树 JSON 字符串的读写
pub fn load_taxonomy() -> Result<String, String> {
    let path = taxonomy_path()?;
    if !path.exists() {
        return Ok(default_taxonomy());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

pub fn save_taxonomy(json: &str) -> Result<(), String> {
    let path = taxonomy_path()?;
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

fn default_taxonomy() -> String {
    r#"{"name":"根","children":[{"name":"中间件","children":[{"name":"ES","children":[{"name":"运维命令"},{"name":"搭建与配置"}]}]},{"name":"未分类","children":[{"name":"其他"}]}]}"#.to_string()
}

/// 用户确认过的「摘要/关键词 -> 路径」规则，用于后续提取时优先推荐
fn rules_path() -> Result<PathBuf, String> {
    Ok(ensure_config_dir()?.join("extract_rules.json"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractRule {
    pub keywords: String,
    pub path: String,
}

pub fn load_extract_rules() -> Result<Vec<ExtractRule>, String> {
    let path = rules_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let s = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

pub fn save_extract_rule(rule: &ExtractRule) -> Result<(), String> {
    let mut rules = load_extract_rules().unwrap_or_default();
    rules.push(rule.clone());
    let path = rules_path()?;
    let s = serde_json::to_string_pretty(&rules).map_err(|e| e.to_string())?;
    std::fs::write(&path, s).map_err(|e| e.to_string())
}
