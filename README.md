# SeedNote

对话驱动的笔记应用（Mac 桌面端）。左侧与 AI 对话，右侧为分类笔记；对话中的通用知识可经「整理到笔记」沉淀到本地 Markdown。

## 技术栈

- **前端**：React + TypeScript + Tailwind CSS + Vite
- **后端**：Tauri 2 (Rust)
- **编辑器**：笔记区当前为 textarea，可后续接入 Milkdown/Crepe 所见即所得

## 功能

1. **AI 对话**：配置 LLM（Base URL、API Key、模型）后与 AI 多轮对话
2. **可配置 LLM**：支持 OpenAI 及兼容接口；API Key 存系统钥匙串
3. **整理到笔记**：对话后点击「整理到笔记」→ 脱敏 + AI 建议分类与 Markdown 片段 → 用户确认路径与内容 → 追加写入对应笔记文件
4. **笔记存储**：笔记根目录可配置；分类对应目录结构，叶子为 `.md` 文件
5. **分类与规则**：内置默认分类树，用户确认的路径会沉淀为规则供后续提取参考

## 运行

需安装 [Rust](https://rustup.rs/) 与 [Node.js](https://nodejs.org/)。

```bash
npm install
npm run tauri dev
```

打包：

```bash
npm run tauri build
```

## 配置与数据

- 配置目录：`~/Library/Application Support/SeedNote`（Mac）
  - `config.json`：LLM、笔记根目录
  - `taxonomy.json`：分类树
  - `extract_rules.json`：用户确认的提取规则
- API Key：系统钥匙串（`com.seednote.app`）
- 笔记：存放在配置的「笔记根目录」下，按路径如 `中间件/ES/运维命令.md`

## 隐私与安全

- 整理到笔记前会对对话做脱敏（IP、私钥、API Key 等）
- 仅将业务无关的通用 Markdown 写入笔记
