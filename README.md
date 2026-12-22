# QuotaPulse — AI 订阅额度实时监控 × TODO 任务调度桌面端

一款基于 **Electron + Node.js (TypeScript) + React + SQLite** 的本地隐私优先桌面工具，用于实时监控多个 AI 订阅平台的剩余额度与刷新倒计时，并与 **TODO List** 深度联动，帮助你在合适的时间把额度分配到最匹配的任务上。

## 核心能力

- **4 大订阅平台实时监控（零重复配置）**：
  - **Google AI Pro (Antigravity)**：调用本机官方 `agy.exe usage --json`，同屏展示 Gemini 与 Claude/GPT 两组 5 小时 / 周剩余百分比与刷新倒计时。
  - **OpenAI Plus (Codex CLI)**：只读复用 `~/.codex/auth.json` 登录态，查询 `chatgpt.com/backend-api/wham/usage`，展示 5 小时与 7 天周窗口剩余与刷新倒计时。
  - **OpenCode Go**：只读复用 `~/.cc-switch/cc-switch.db` 配置，查询 `opencode.ai/zen/go/v1/usage`，展示 5 小时 / 周 / 月剩余与刷新时间。
  - **VexlAPI (Sub2API 月度订阅)**：只读复用 `~/.cc-switch/cc-switch.db` 配置，查询 `/v1/usage`，展示本周剩余余额（USD）、周刷新倒计时、月度到期时间以及近 7 天消耗与分模型统计。
- **可扩展接口**：内建统一 `QuotaAdapter` 抽象与「自定义平台管理」弹窗，随时可新增更多 Sub2API 中转站、OpenCode Go 兼容站点或通用 JSON HTTP 接口（支持自定义字段路径映射）。
- **TODO List × 额度智能推荐**：
  - 支持任务优先级（P0–P3）、预估消耗档位（轻 / 中 / 重）、任务类别与渠道绑定。
  - 纯本地规则引擎结合剩余余量、**「即将刷新优先消耗」**机会与各渠道当前排期负载，为每条待办实时推荐最佳执行渠道；若手动绑定的渠道额度紧张，会自动提示切换。
- **番茄钟 × 任务联动统计**：
  - 与 TODO List 深度联动：可在番茄钟面板选择任务，或在任意待办行一键点击「番茄」直接开启专注（待办任务自动流转为进行中）。
  - 持久化统计每个任务使用的番茄钟数量与累计专注分钟数，以及今日/历史专注汇总。
  - 自由调节工作与休息时长（默认 25 分钟工作 / 5 分钟休息，支持快捷预设与系统设置持久化），切 Tab 或迷你模式下持续计时，结束时播放提示音并发送桌面通知。
- **桌面常驻体验**：
  - 系统托盘图标 + 实时悬浮/右键菜单额度速览
  - 窗口置顶（Always-on-Top）与置顶迷你监控模式（Mini Mode）
  - 关闭窗口默认最小化到托盘，单实例防重复启动

## 安全与隐私边界

- 对 `~/.cc-switch/cc-switch.db` 始终使用 SQLite **只读模式**，绝不修改 CC Switch 数据。
- 所有 API Key / OAuth Token 仅在本地主进程内存中使用，永不下发到前端渲染层或写入日志。
- 内嵌服务仅监听 `127.0.0.1`，全部待办与自定义配置仅存于本地 `data/app.db`。

## 启动方式

```powershell
# 1. 构建全部工作区（shared / server / web / desktop）
npm run build

# 2. 启动 Electron 桌面应用（或直接双击根目录 start-desktop.bat）
npm run start:desktop
```

### 开发与测试命令

```powershell
# 类型检查
npm run typecheck

# 运行后端单元测试（适配器解析、推荐引擎、REST API）
npm test

# 独立启动本地后端服务（127.0.0.1:47890）
npm run dev:server

# 启动前端 Vite 热重载（127.0.0.1:5173）
npm run dev:web
```
