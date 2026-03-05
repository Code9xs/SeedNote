use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 笔记树节点：目录或文件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NoteNode {
    Dir { name: String, children: Vec<NoteNode> },
    File { name: String, path: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSearchHit {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub score: f32,
    pub matched_term: String,
    pub matched_index: usize,
    pub matched_occurrence: usize,
}

pub fn parse_notes_root(root: &str) -> Result<PathBuf, String> {
    if root.is_empty() {
        return Err("笔记根目录未配置".to_string());
    }
    let path = PathBuf::from(root);
    if !path.is_absolute() {
        return Err("笔记根目录必须是绝对路径".to_string());
    }
    Ok(path)
}

/// 将逻辑路径（如 "中间件/ES/运维命令"）转为绝对文件路径（*.md）
pub fn resolve_path(root_dir: &str, logical: &str) -> Result<PathBuf, String> {
    let root = parse_notes_root(root_dir)?;
    let trimmed = logical.trim().trim_end_matches(".md");
    if trimmed.is_empty() || trimmed.contains("..") {
        return Err("路径不能为空或包含 ..".to_string());
    }
    let path = root.join(trimmed).with_extension("md");
    if path.strip_prefix(&root).is_err() {
        return Err("路径不能超出笔记根目录".to_string());
    }
    Ok(path)
}

/// 列出笔记树
pub fn list_tree(root_dir: &str) -> Result<Vec<NoteNode>, String> {
    let root = parse_notes_root(root_dir)?;
    if !root.exists() {
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        return Ok(vec![]);
    }
    walk_dir(&root, &root)
}

/// 列出所有叶子笔记的逻辑路径（供提取时提交给 LLM）
pub fn list_leaf_paths(root_dir: &str) -> Result<Vec<String>, String> {
    let tree = list_tree(root_dir)?;
    let mut paths = Vec::new();
    collect_leaf_paths(&tree, &mut paths);
    paths.sort();
    Ok(paths)
}

pub fn search_notes(root_dir: &str, query: &str, limit: usize) -> Result<Vec<NoteSearchHit>, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() || limit == 0 {
        return Ok(vec![]);
    }
    let terms: Vec<&str> = q.split_whitespace().filter(|t| !t.is_empty()).collect();
    if terms.is_empty() {
        return Ok(vec![]);
    }

    let mut hits: Vec<NoteSearchHit> = Vec::new();
    let paths = list_leaf_paths(root_dir)?;
    for path in paths {
        let content = read_note(root_dir, &path)?;
        let title = path
            .rsplit('/')
            .next()
            .map(|s| s.to_string())
            .unwrap_or_else(|| path.clone());
        let path_lc = path.to_lowercase();
        let title_lc = title.to_lowercase();
        let content_lc = content.to_lowercase();

        let mut score = 0.0_f32;
        let mut best_match: Option<(String, usize, f32)> = None;
        for term in &terms {
            let path_hits = count_occurrences(&path_lc, term) as f32;
            let title_hits = count_occurrences(&title_lc, term) as f32;
            let body_hits = count_occurrences(&content_lc, term) as f32;
            score += path_hits * 8.0;
            score += title_hits * 6.0;
            score += body_hits * 1.0;
            if let Some(idx) = content_lc.find(term) {
                let specificity = term.len() as f32 + body_hits;
                match &best_match {
                    Some((_, _, best_score)) if *best_score >= specificity => {}
                    _ => {
                        best_match = Some(((*term).to_string(), idx, specificity));
                    }
                }
            }
        }
        if score <= 0.0 {
            continue;
        }
        let (matched_term, matched_index) = match best_match {
            Some((t, i, _)) => (t, i),
            None => {
                let fallback = terms[0].to_string();
                let idx = content_lc.find(&fallback).unwrap_or(0);
                (fallback, idx)
            }
        };
        let matched_occurrence = count_occurrences_in_prefix(&content_lc, &matched_term, matched_index);
        let snippet = build_snippet(&content, &content_lc, &terms);
        hits.push(NoteSearchHit {
            path,
            title,
            snippet,
            score,
            matched_term,
            matched_index,
            matched_occurrence,
        });
    }

    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.path.cmp(&b.path))
    });
    hits.truncate(limit);
    Ok(hits)
}

fn count_occurrences(haystack: &str, needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let mut count = 0;
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        count += 1;
        start += pos + needle.len();
    }
    count
}

fn build_snippet(content: &str, content_lc: &str, terms: &[&str]) -> String {
    let first_idx = terms.iter().filter_map(|t| content_lc.find(t)).min();
    let raw = match first_idx {
        Some(i) => slice_around(content, i, 80, 140),
        None => content.chars().take(140).collect(),
    };
    raw.lines().map(str::trim).collect::<Vec<_>>().join(" ")
}

fn count_occurrences_in_prefix(haystack: &str, needle: &str, end_exclusive: usize) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let end = end_exclusive.min(haystack.len());
    let mut count = 0;
    let mut start = 0;
    while start < end {
        let rem = &haystack[start..end];
        if let Some(pos) = rem.find(needle) {
            count += 1;
            start += pos + needle.len();
        } else {
            break;
        }
    }
    count
}

fn slice_around(s: &str, center: usize, left: usize, right: usize) -> String {
    let mut start = center.saturating_sub(left);
    while start > 0 && !s.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = center.saturating_add(right).min(s.len());
    while end < s.len() && !s.is_char_boundary(end) {
        end += 1;
    }
    s[start..end].to_string()
}

fn collect_leaf_paths(nodes: &[NoteNode], out: &mut Vec<String>) {
    for node in nodes {
        match node {
            NoteNode::Dir { children, .. } => collect_leaf_paths(children, out),
            NoteNode::File { path, .. } => out.push(path.clone()),
        }
    }
}

fn walk_dir(root: &Path, current: &Path) -> Result<Vec<NoteNode>, String> {
    let mut nodes = Vec::new();
    let read_dir = std::fs::read_dir(current).map_err(|e| e.to_string())?;
    let mut entries: Vec<_> = read_dir.filter_map(|e| e.ok()).collect();
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    for entry in entries {
        let path = entry.path();
        let name = entry
            .file_name()
            .to_string_lossy()
            .to_string();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            let children = walk_dir(root, &path)?;
            nodes.push(NoteNode::Dir { name, children });
        } else if path.extension().map_or(false, |e| e == "md") {
            let rel = path.strip_prefix(root).map_err(|e| e.to_string())?;
            let path_str = rel.with_extension("").to_string_lossy().to_string();
            nodes.push(NoteNode::File { name, path: path_str });
        }
    }
    Ok(nodes)
}

/// 判断笔记文件是否已存在（用于智能合并前检查）
pub fn note_exists(root_dir: &str, logical_path: &str) -> Result<bool, String> {
    let path = resolve_path(root_dir, logical_path)?;
    Ok(path.exists())
}

/// 读取笔记内容
pub fn read_note(root_dir: &str, logical_path: &str) -> Result<String, String> {
    let path = resolve_path(root_dir, logical_path)?;
    if !path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// 覆盖写入笔记（编辑器保存用）
pub fn save_note(root_dir: &str, logical_path: &str, content: &str) -> Result<(), String> {
    let path = resolve_path(root_dir, logical_path)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

/// 追加写入笔记（整理到笔记用：若文件存在则在末尾追加）
pub fn write_note(root_dir: &str, logical_path: &str, content: &str) -> Result<(), String> {
    let path = resolve_path(root_dir, logical_path)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let to_write = if path.exists() {
        let existing = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        if existing.trim().is_empty() {
            content.to_string()
        } else {
            format!("{}\n\n\n---\n\n\n{}", existing.trim_end(), content.trim())
        }
    } else {
        content.trim().to_string()
    };
    std::fs::write(&path, to_write).map_err(|e| e.to_string())
}

/// 删除笔记文件
pub fn delete_note(root_dir: &str, logical_path: &str) -> Result<(), String> {
    let path = resolve_path(root_dir, logical_path)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 将笔记移动到目标目录（逻辑路径：目标目录，如 "操作系统/Linux"）
pub fn move_note(root_dir: &str, from_logical: &str, to_dir_logical: &str) -> Result<(), String> {
    let from_path = resolve_path(root_dir, from_logical)?;
    if !from_path.exists() {
        return Err("源文件不存在".to_string());
    }
    let file_name = from_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无效文件名".to_string())?;
    let to_dir_trimmed = to_dir_logical.trim().trim_end_matches('/');
    let new_logical = if to_dir_trimmed.is_empty() {
        file_name.to_string()
    } else {
        format!("{}/{}", to_dir_trimmed, file_name)
    };
    let content = std::fs::read_to_string(&from_path).map_err(|e| e.to_string())?;
    save_note(root_dir, &new_logical, &content)?;
    std::fs::remove_file(&from_path).map_err(|e| e.to_string())?;
    Ok(())
}

/// 创建笔记目录（逻辑路径，如 "新分类/子分类"）
pub fn create_note_dir(root_dir: &str, logical_dir: &str) -> Result<(), String> {
    let root = parse_notes_root(root_dir)?;
    let trimmed = logical_dir.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.contains("..") {
        return Err("目录路径不能为空或包含 ..".to_string());
    }
    let path = root.join(trimmed);
    if path.strip_prefix(&root).is_err() {
        return Err("路径不能超出笔记根目录".to_string());
    }
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(())
}

/// 新建空白笔记（逻辑路径，如 "新分类/新笔记"）
pub fn create_note(root_dir: &str, logical_path: &str) -> Result<(), String> {
    save_note(root_dir, logical_path, "")
}

/// 删除空目录（仅当目录为空时删除）
pub fn delete_note_dir(root_dir: &str, logical_dir: &str) -> Result<(), String> {
    let root = parse_notes_root(root_dir)?;
    let trimmed = logical_dir.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.contains("..") {
        return Err("目录路径不能为空或包含 ..".to_string());
    }
    let path = root.join(trimmed);
    if path.strip_prefix(&root).is_err() {
        return Err("路径不能超出笔记根目录".to_string());
    }
    if !path.is_dir() {
        return Err("不是目录".to_string());
    }
    let mut entries = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
    if entries.next().is_some() {
        return Err("目录非空，无法删除".to_string());
    }
    std::fs::remove_dir(&path).map_err(|e| e.to_string())?;
    Ok(())
}
