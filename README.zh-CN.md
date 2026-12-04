# AI Anywhere

[English](README.md) | 简体中文

**自托管、端到端加密的多 Agent 开发工作台**，覆盖桌面端网页、手机浏览器、Chrome 扩展与原生 Android 客户端（`0.8.3`）。无需将个人电脑暴露到公网，即可随时随地操控本机与云端的 **Codex**、**Antigravity（`agy acp`）**、**Claude Code**、**BotArk（`Muse` / `Dot` / `Cue`）** 及模型 API 节点。中继与协议基线：**v0.4.5**（[发布说明](docs/release-0.4.5.zh-CN.md) · [文档索引](docs/README.zh-CN.md)）。

[![Android Release](https://img.shields.io/badge/Android-v0.8.3%20(local.ai.anywhere)-0a84ff?style=flat-square)](mobile-android/README.md)
[![Relay Baseline](https://img.shields.io/badge/Relay-v0.4.5-30d158?style=flat-square)](docs/release-0.4.5.zh-CN.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

> [!IMPORTANT]
> 这是一个基于 [gaotong132/codex-anywhere](https://github.com/gaotong132/codex-anywhere) 的非官方社区项目，与 OpenAI 或 Google 无隶属关系，也未获得官方背书。

<p align="center">
  <img src="docs/assets/readme-hero.png" alt="AI Anywhere 跨桌面与手机端工作台：远程继续 Codex、Antigravity 与 BotArk 会话、预览源码文件与审批操作" width="100%">
</p>

---

## 设计与体验亮点

AI Anywhere 在**桌面网页、手机网页、Chrome 扩展与原生 Android（`AIAnywhere-0.8.3.apk`）**四端遵循一致的 **Apple Human Interface Guidelines（HIG）** 与 **Liquid Glass** 分层设计语言：

- **清晰的双层材质体系**：悬浮导航栏（`.topbar`）、弹窗菜单、运行状态条、底部交互面板与移动端抽屉采用高饱和透光模糊层；对话内容、消息气泡与代码阅读区保持高对比度实底，并完整适配 `prefers-reduced-transparency` 与 `prefers-contrast` 无障碍设置。
- **日间 / 夜间双主题**：日间（`#f2f2f7` / `#ffffff`）与夜间（`#0b0b0d` / `#1c1c1e`）配合 Apple 系统蓝强调色与标准语义状态色，网页与安卓端各自持久化保存。
- **移动端原生手感**：全安全区适配（`env(safe-area-inset-*)`）、`16px` 防缩放输入框、底滑面板抓手指示条（Grabber）、`touch-action: manipulation` 以及精细指针限定的悬停高亮，消除触屏粘滞与误触。

---

## 支持的 Agent 与助手生态

| 运行时 / 通道 | 接入方式 | 核心能力 |
| :--- | :--- | :--- |
| **OpenAI Codex** | `codex app-server`（Windows `desktop` 模式 / Linux `headless` 模式） | 恢复真实会话、运行中追加指令（Steer）、停止轮次、模型 / 思考强度 / Fast 切换、交互审批、桌面账号与团队工作区切换及额度查询 |
| **Antigravity (`agy`)** | `agy acp` stdio JSON-RPC（`BRIDGE_AGENT=antigravity`） | 直聊与原生图片输入、Turbo（`full`）批准模式、协作工作台失败任务与 worktree 自动复查重试 |
| **Claude Code** | `--restricted` CLI（`v2.1.248+`） | 通过 `scripts/install-connector.ps1 -Agent claude-code` 或 `collaborationAgent: "claude-code"` 接入 |
| **BotArk (`Muse` / `Dot` / `Cue`)** | 云端托管（如 `xjpvps`）或 Windows 原生版 + `build/botark-mcp/index.js` | 网页侧栏按绑定账号独立直聊、项目聊天室 `@` 协作、本机 Codex/agy stdio MCP 调用（`list_assistants` / `ask_muse` / `ask_dot` / `ask_cue`） |
| **模型 API 通道** | 服务端托管 HTTPS 通道 | 支持 Claude、DeepSeek、Gemini、通义千问、LongCat、AMD Radeon Cloud 及自定义 OpenAI 兼容接口 |

---

## 多端客户端与核心能力

### 网页端、手机网页与 Chrome 扩展
- **多设备环境切换与直聊**：在多个在线 PC / Linux 节点与云端 BotArk 助手之间快速切换；会话列表、未读标记、草稿、上下文用量环及压缩标记按设备独立隔离。
- **完整执行控制与实时反馈**：流式打字输出、工具用途浮条、消息编辑撤回重发、`request_user_input_async` 问题卡片、一键批准/拒绝命令与文件修改请求。
- **文件传输与丰富的本地预览**：支持最大 `100 MB` 分块上传、`Ctrl+V` / `⌘+V` 截图粘贴、轮次级代码 Diff 视图（含窄屏换行）、高亮源码与 Markdown、Mermaid 图表、SVG/HTML 预览与断点续传下载。
- **Chrome 浏览器控制扩展（实验性）**：侧栏伴随页面快照、截图、缩放、点击输入与新页签跟随（详见 [extension/README.zh-CN.md](extension/README.zh-CN.md) 与 [docs/browser-agent.zh-CN.md](docs/browser-agent.zh-CN.md)）。

### 原生 Android 客户端（`0.8.3`）
- 采用独立包名 **`local.ai.anywhere`**（应用名 **AI Anywhere**），可与旧版 `Codex Anywhere`（`local.codex.anywhere`）同机并存安装、独立登录团队账号。
- 原生胶囊输入栏、iOS 风格定向消息气泡、底部弹层体系（设备选择、会话抽屉与搜索、模型与思考强度、权限模式、交互审批、团队登录、扫码配对、Codex 账号与额度）、前台任务系统通知，以及支持可选 `su` 授权与电脑下发确认的 **手机 Shell**（`scripts/phone-shell.mjs`）。
- 完整配置与编译说明见 [mobile-android/README.md](mobile-android/README.md) · [GitHub APK 发布页](https://github.com/wlnwl/codex-anywhere-android/releases/tag/android-v0.8.3)。

### 协作工作台（`/workspace`）
- **多 Agent 共同聊天室**：单条发言可直接邀请最多 4 个已启用 Agent 协同讨论，或在正文行首通过 `@codex`、`@agy`、`@muse`、`@dot`、`@cue` 触发连续互评与接力。
- **任务拆解、依赖图与 Git Worktree 隔离**：自动识别最多 16 步计划与 `[依赖: 1, 2]`，交付时严格校验变更路径边界、支持 256 KiB SHA-256 补丁传递与三方集成合并，并可由 Antigravity 节点自动复查失败工作树。

---

## 架构与安全设计

<p align="center">
  <img src="docs/assets/how-it-works.svg" alt="AI Anywhere 架构：手机浏览器或 Android 客户端通过自托管中继选择主动出站的 Codex 或 Antigravity 连接器" width="100%">
</p>

```text
手机 / 浏览器 ── WSS ──> 自托管中继服务（127.0.0.1:3300 + HTTPS/WSS 反向代理）
                              ▲       ▲
Windows 连接器 ── 主动出站 ────┘       └─ 回环 / 隧道 ── Linux 节点 / 云端 BotArk
      │                                                       │
      └── Codex Desktop / agy acp + 本机项目                  └── Codex CLI / Claude Code / Muse · Dot · Cue
```

<p align="center">
  <img src="docs/assets/security-model.svg" alt="AI Anywhere 安全模型：多层设备认证、自托管中继信任边界与执行节点隔离" width="100%">
</p>

| 安全边界 | 当前防护机制 |
| :--- | :--- |
| **访问与身份** | 团队账号密码首次鉴权（`BRIDGE_REQUIRE_ACCOUNT=1`）+ 持久 Ed25519 设备身份密钥校验 |
| **端到端加密** | 浏览器 / App 与所选连接器之间采用经过身份验证的 X25519 密钥交换与 XChaCha20-Poly1305 加密 |
| **节点零暴露** | 所有 PC 与执行端仅主动建立出站连接；Windows 凭据由当前用户 DPAPI 加密，Linux 环境文件权限 `0600` |
| **路径与交付边界** | 工作目录受限的图片/代码/Markdown 读取、绑定单次设备与文件的断点续传，以及 worktree 越界补丁拒收 |

完整威胁模型与安全处置流程见 [SECURITY.zh-CN.md](docs/SECURITY.zh-CN.md)。

---

## 快速部署

### 1. 在 Linux ECS / VPS 启动中继
环境要求：Git、Docker Engine 与 Docker Compose v2（或 Node.js `>=22.12.0` + systemd 搭配 Nginx/Caddy TLS）。

```bash
git clone https://github.com/wlnwl/codex-anywhere-android.git
cd codex-anywhere-android
./scripts/relay.sh setup
./scripts/relay.sh init-owner admin
```

### 2. 接入执行节点（Windows / Linux / 云端 BotArk）
- **Windows 节点**：运行 `scripts/install-connector.ps1`（支持 `-Agent codex` / `antigravity` / `claude-code`），并在中继主机执行 `./scripts/relay.sh approve` 核对指纹批准。
- **Linux 7×24 节点**：使用 `scripts/install-linux-connector.sh`。
- **BotArk 助手（Muse / Dot / Cue）**：参考[云端 BotArk 部署指南](deploy/native-botark/README.md)或[Windows 原生版接入说明](deploy/native-botark/windows.md)。
- 详细部署与维护指南见 [docs/deployment.zh-CN.md](docs/deployment.zh-CN.md) · [可选接入你的 Dot](docs/deployment.zh-CN.md#可选接入你的-dot)。

---

## 本地开发与构建

基础要求：Node.js `>=22.12.0`；编译 Android 客户端另需 JDK 21 与 Android SDK platform/build-tools 35。

```bash
npm ci
npm run check          # TypeScript 类型检查（web/node/test/extension）、全量单测与文档校验
npm run build          # 编译 Web 前端 dist/ 与 Node 服务端/连接器 build/
npm run test:extension # 构建并测试 Chrome 扩展
```

在 Windows 上编译签名 Android APK：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File mobile-android/build.ps1
```

更多参考：[CONTRIBUTING.zh-CN.md](docs/CONTRIBUTING.zh-CN.md) · [更新日志](CHANGELOG.zh-CN.md) · [BotArk 协作室说明](https://github.com/qybaihe/botark/blob/main/docs/readme/README_zh.md) · [CodexHost](https://github.com/BytePioneer-AI/codex-host)

---

## 许可证

[MIT](LICENSE)
