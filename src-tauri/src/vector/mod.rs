//! 向量索引与检索（可选）：笔记入库、语义检索
//! 当前为占位实现，后续可接入本地向量库（如 usearch、lance 等）

use serde::{Deserialize, Serialize};

/// 索引单条笔记（占位：未实现向量化）
pub fn index_note(_path: &str, _content: &str) -> Result<(), String> {
    Ok(())
}

/// 语义检索（占位：返回空）
pub fn search_notes(_query: &str, _limit: usize) -> Result<Vec<SearchHit>, String> {
    Ok(vec![])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub path: String,
    pub snippet: String,
    pub score: f32,
}
