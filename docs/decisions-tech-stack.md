# 技术选型决策记录（Tech Stack Decisions）

- **日期**：2026-12-21
- **项目**：AI 订阅额度实时监控 × TODO 任务调度桌面应用
- **最终选定**：**方案 B — Electron 桌面应用 + 系统托盘常驻 + Node/TypeScript 本地核心 + React 19 + Vite + Tailwind CSS v4 + SQLite (`node:sqlite`)**

## 决策理由

1. **桌面形态诉求**：用户明确希望以独立桌面应用运行，具备类似 CC Switch 的系统托盘常驻、托盘额度速览、窗口置顶/迷你模式与关闭最小化到托盘体验。
2. **零额外工具链成本**：本机已就绪 `Node.js v26.13.0` 与 `npm 11.20.0`，未安装 Rust/Cargo/MSVC，选择 Electron 可避开 Tauri 的 Rust 工具链搭建与原生编译成本，同时借助现代 Node 内置 `node:sqlite` 避免 `better-sqlite3` 的 C++ 原生编译风险。
3. **数据源范围与可扩展性**：
   - 首版接入已在本机实测跑通的 4 大平台：
     1. Google AI Pro（Antigravity `agy.exe usage --json`）
     2. OpenAI Plus（Codex CLI `~/.codex/auth.json` → `chatgpt.com/backend-api/wham/usage`）
     3. OpenCode Go（`cc-switch.db` 只读 → `opencode.ai/zen/go/v1/usage`）
     4. VexlAPI / Sub2API（`cc-switch.db` 只读 → `sub2api.vexl.dpdns.org/v1/usage`）
   - 通过统一 `QuotaAdapter` 抽象接口与通用 `sub2api` / `custom_http` 适配器预留扩展能力，后续可直接在 UI 内或通过注册新适配器接入任意中转站或官方订阅。
4. **本地隐私与只读安全**：只读打开 `~/.cc-switch/cc-switch.db`，凭证仅留在主进程/本地服务端内存，永不下发至前端渲染进程。

---

## QuotaPulse 2.0 桌面外壳重构决策（2026-12-31）

- **最终选定**：**方案 B — 极薄 C# (.NET) 原生 WebView2 桌面壳 + 现有 Node/TypeScript 本地核心 + React 19 + Vite + SQLite (`node:sqlite`)**
- **原版本备份**：在同一 Git 仓库中通过 `v1-electron` 分支与 `v1.0-electron` 标签永久保留 Electron 版本，`main` 分支升级为 QuotaPulse 2.0。

### 决策理由

1. **显著降低性能与体积开销**：复用 Windows 系统内置 Edge WebView2 运行时，移除 ~120 MB 独立 Chromium 内核常驻开销；内置音乐/视频网页播放器改为按需创建第二个原生 `WebView2` 控件，停止播放即销毁释放内存。
2. **前后端逻辑 100% 零破坏复用**：保留现有 `shared/`、`server/`、`web/` 核心业务逻辑、SQLite 数据结构与 HTTP/SSE 协议，仅通过 WebView2 预注入脚本实现完整的 `window.desktopApi` 桥接协议。
3. **Windows 桌面能力与内嵌播放器零妥协**：微软官方 WebView2 SDK 原生支持独立持久化 Cookie、`CoreWebView2.IsMuted` 静音与 `CallDevToolsProtocolMethodAsync` 自动暗色网页模式，同时通过 Win32 原生能力实现托盘动态额度菜单、多屏 DPI 迷你置顶模式、无边框强置顶番茄钟弹窗与 Job Object 后端子进程防孤儿回收。
