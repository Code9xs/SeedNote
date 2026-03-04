# SeedNote 打包与发布指南

## 环境要求

- **Node.js** 18+
- **Rust**（安装见 [rustup](https://rustup.rs/)）
- **平台相关**：
  - **macOS**：Xcode Command Line Tools（`xcode-select --install`）
  - **Windows**：Visual Studio Build Tools 或 VS 含 C++ 工作负载、WebView2
  - **Linux**：`libwebkit2gtk-4.1-dev`、`libgtk-3-dev` 等（见 [Tauri 文档](https://v2.tauri.app/start/install/)）

## 一、打包前准备

### 1. 安装依赖

```bash
npm install
```

### 2. 生成应用图标（推荐）

若打包时报错缺少图标，或希望安装包/应用使用自己的图标，请准备一张 **1024×1024** 的 PNG，在项目根目录执行：

```bash
npm run tauri icon path/to/your-icon-1024x1024.png
```

会在 `src-tauri/icons/` 下生成各平台所需尺寸。生成后需在 `src-tauri/tauri.conf.json` 的 `bundle.icon` 中填入（或取消注释）图标路径，例如：

```json
"icon": [
  "icons/32x32.png",
  "icons/128x128.png",
  "icons/128x128@2x.png",
  "icons/icon.icns",
  "icons/icon.ico"
]
```

### 3. 版本号（可选）

- 应用版本以 `src-tauri/tauri.conf.json` 里的 `version` 为准（如 `"0.1.0"`）。
- 需要发布新版本时，改该字段即可，无需改 `package.json`。

## 二、本地打包

在项目根目录执行：

```bash
npm run tauri build
```

会依次：

1. 执行 `npm run build`（TypeScript 编译 + Vite 打包前端）
2. 编译 Rust 后端（release）
3. 根据当前系统生成可分发产物

### 产物位置

- 目录：`src-tauri/target/release/bundle/`
- 常见格式：
  - **macOS**：`dmg/`（安装盘）、`macos/`（.app）
  - **Windows**：`msi/`、`nsis/`（安装包）
  - **Linux**：`deb/`、`appimage/` 等（视 `bundle.targets` 配置）

只构建、不打包安装器（例如只生成可执行文件）：

```bash
npm run tauri build -- --no-bundle
```

在 CI 或脚本中打包时若遇到 `--ci` 相关报错，可显式指定：

```bash
npx tauri build --ci false
```

## 三、分平台发布要点

### macOS

- **直接分发 .app / DMG**：建议做 **代码签名 + 公证**，否则用户会看到“未识别的开发者”。
- 签名与公证需 Apple 开发者账号与证书，步骤见 [Tauri - macOS 签名与公证](https://v2.tauri.app/distribute/sign/macos/)。

### Windows

- 安装包会依赖 **WebView2**，多数 Win10/11 已预装。
- 若需“官方”体验或上架商店，可做代码签名，见 [Tauri - Windows 签名](https://v2.tauri.app/distribute/sign/windows/)。

### Linux

- 常见格式：**.deb**、**AppImage** 等，按发行版选择即可。
- 若提供 .deb，用户需安装对应依赖（如 WebKitGTK），可在文档中说明。

## 四、发布检查清单

- [ ] 在 `tauri.conf.json` 中改好 `version`、`identifier`、`productName`
- [ ] 已运行 `tauri icon` 生成 `src-tauri/icons/` 且 `bundle.icon` 配置正确
- [ ] 本地执行 `npm run tauri build` 无报错，且能安装/运行生成的应用
- [ ] （可选）macOS/Windows 配置签名与公证后再对外分发

完成以上步骤后，把 `src-tauri/target/release/bundle/` 下对应平台的安装包或 .app 提供给用户即可完成发布。
