# AI Anywhere

[English](README.md) | 简体中文

AI Anywhere 基于 MIT 许可的 Codex Anywhere 上游项目（[查看上游项目](https://github.com/gaotong132/codex-anywhere)），现已同时支持 **Codex** 与 **Antigravity（`agy acp`）**，提供独立的 **AI Anywhere Android `0.8.3`** 客户端（包名 `local.ai.anywhere`）及网页端／Android Codex 账号管理。下文部分核心特性与中继文档沿用上游 v0.4.5 基线。

[安卓版配置、新功能与构建说明（`AIAnywhere-0.8.3.apk`）](mobile-android/README.md) · [GitHub APK 下载](https://github.com/wlnwl/codex-anywhere-android/releases/tag/android-v0.8.3) · [部署指南](docs/deployment.zh-CN.md)

文档对应 **v0.4.5（2026-10-22）** · [发布与升级](docs/release-0.4.5.zh-CN.md) · [文档索引](docs/README.zh-CN.md)

[![CI](https://github.com/gaotong132/codex-anywhere/actions/workflows/ci.yml/badge.svg)](https://github.com/gaotong132/codex-anywhere/actions/workflows/ci.yml)
[![CodeQL](https://github.com/gaotong132/codex-anywhere/actions/workflows/codeql.yml/badge.svg)](https://github.com/gaotong132/codex-anywhere/actions/workflows/codeql.yml)
[![Version](https://img.shields.io/github/v/tag/gaotong132/codex-anywhere?sort=semver)](https://github.com/gaotong132/codex-anywhere/tags)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

<p align="center">
  <img src="docs/assets/readme-hero.png" alt="AI Anywhere 可以通过手机浏览器或 Android 客户端跟进 Codex 与 Antigravity 任务、预览源文件并继续本地会话" width="100%">
</p>

AI Anywhere 是一个自托管的多 Agent 开发平台。登录后可以在网页协作工作台上共享任务，把开发和审查分给不同机器上的 Codex 或 Antigravity。你也可以在手机上跟进任务、继续
会话、发送图片、预览回复中链接的源文件并取回生成文件，同时不需要把个人电脑暴露到公网。Agent 运行时与
项目文件留在当前选择的执行节点上，由你控制的小型转发服务提供远程会合点。

每个中继服务一个受信任的开发团队。团队成员可以使用获批的执行设备、访问这些设备的会话和工作台项目。直接聊天历史保存在执行节点上。

### 账号登录与多设备

新建中继时，`scripts/relay.sh setup` 会启用团队账号。已有部署可在中继环境中设置 `BRIDGE_REQUIRE_ACCOUNT=1` 后重启。在中继主机运行 `./scripts/relay.sh init-owner admin` 创建首个管理员，终端会显示初始密码。管理员可以创建成员。新浏览器或手机打开中继地址后，直接输入团队账号和密码即可登录。密码至少 12 个字符。使用 HTTPS/WSS 对外提供服务。

首次成功登录会自动登记本机的设备密钥。管理员可以查看成员和设备、禁用成员或撤销遗失设备。退出登录后当前设备需重新输入密码，被撤销的设备会断开，再次使用时需要重新验证账号密码。团队账号用于访问 AI Anywhere；Codex 和 Antigravity 的模型账号分别由执行节点管理。

### 项目聊天室与任务分配

要把一个目标交给团队执行，在「共同聊天室」点击「发布任务」，填写目标、限制和验收条件。工作台会从项目已启用的成员中选择规划助手，并把分工放回这条发布消息下面。确认前可以查看每步负责人、允许修改的文件、交付物、依赖和独立复查员。「确认方案并开工」只批准眼前这一版方案。

确认后，节点按依赖认领工作。改动范围重叠的步骤顺序执行。Codex 在独立的 Git 工作树里修改文件，连接器在交付时逐项检查实际改动路径。如果有改动越过已批准的文件或目录，整个补丁会被拒收。原消息下可以查看认领状态、节点离线或 Git 基线不符等卡点、已交付的补丁、连接器记录的测试退出码和独立复查意见。

在侧栏打开「协作工作台」会进入独立的 `/workspace` 页面。选择项目后，可以把网址发给同一团队的成员。登录后，大家能看到该项目的讨论。选择一个或多个已启用的 Agent 再发言，会邀请它们在消息下回复，每次最多四个。普通发言直接分享给团队成员。中继每个项目最多保留最近 120 条成员发言和对应回复，实际保留量还受房间容量限制。

在输入框键入 `@` 可选择项目成员。例如，发送 `@codex 请给出方案` 会邀请 Codex 回答。Codex 可以在回复里另起一行写 `@agy 请复核上面的方案`。agy 可以直接回复，也可以另起一行写 `@codex 已完成复核，请汇总`，让 Codex 收到复核结果后再作答。整个过程显示在同一条消息下面。成员同名时，从候选列表选具体设备。

在消息或回复旁点击「分配为任务」，核对执行节点、权限和内容后提交。计划中的依赖图会展示每步负责人和前置步骤。聊天室支持代码高亮、SVG 和 Mermaid 图表。已交付 Git worktree 补丁的任务可展开「查看代码改动」，按文件查看增删行。需要查资料时，选择支持搜索的节点并勾选「联网搜索」。独立房间和点名讨论参考了 [BotArk 的多 Agent 协作室](https://github.com/qybaihe/botark/blob/main/docs/readme/README_zh.md)。

### 接入 Muse、Dot 和 Cue

登录网页版后，在左侧 agy、codex 旁点选已加入项目的 Muse、Dot 或 Cue 即可直聊。两个 Dot 账号各有自己的入口。切换助手再切回来，可以继续查看当前 AI Anywhere 账号在该入口的消息和回复。发送的文字会进入所选助手在 BotArk 绑定的会话，使用同一绑定的成员可能共享上游对话上下文。

本机 Codex 和 agy 也可以直接调用这些助手。构建 Node 服务后，在两个客户端中注册名为 **botark** 的 stdio MCP 服务，命令和参数分别填写 Node 与 `build/botark-mcp/index.js` 的绝对路径。客户端通过 `list_assistants` 查看助手和账号，再用 `ask_muse`、`ask_dot` 或 `ask_cue` 向选中的账号提问。服务从本机原生版 BotArk 的令牌文件读取授权。

要使用这台电脑上已登录的 Muse、Dot 和 Cue，可安装 Windows 原生版 BotArk。在「协作工作台 → Muse / Dot / Cue」选电脑名，读取助手并将指定账号加入项目。Windows 和云端账号可以同时使用，聊天和任务会交给绑定的那台设备。分配给 Windows 的任务需要电脑开机并运行 BotArk。[Windows 原生版安装和切换](deploy/native-botark/windows.md)

要让助手在个人电脑关机后继续运行，可在中继服务器上部署 BotArk，通过云端的私有登录窗口分别登录 Muse 和 Dot。团队管理员在「协作工作台 → 连接其他 Agent → Muse / Dot / Cue」选择云端账号并加入项目，成员就可以在聊天室邀请它，或把任务分配给它。AI Anywhere 调用 BotArk v0.18.0 的原生适配器，收到该账号本轮的文字回复后才完成任务。[云端部署与登录说明](deploy/native-botark/README.md)

已有桌面部署可以通过 BotArk「移动同步」配对，连接地址由 `BRIDGE_BOTARK_URL` 指定，默认为 `http://127.0.0.1:19472`。切换到云端模式时，请从云端重新选择账号。旧通道保留原来的项目关系与任务记录。已有 dots-bridge 订阅也可以在「模型 API → ChatGPT Dot · dots-bridge」接入。[BotArk 项目说明](https://github.com/qybaihe/botark/blob/main/docs/readme/README_zh.md)

### 自动认领、任务依赖与 Git worktree

在「协作工作台 → 新任务 → 自动识别任务与依赖」每行写一个步骤。预览会列出可同时领取的步骤、重叠文件和前置依赖。每份计划最多 16 步。比如：

```text
1. #codex 修改 src/login.ts
2. #antigravity 更新 docs/login.md
3. 验证登录 [依赖: 1, 2]
```

不指定 Agent 时，由启用该项目的空闲本地节点认领。可以用下拉框、`#Agent`、`#[通道名称]` 或 `#[完整路由 ID]` 指派给某个节点。同名时选择具体通道。审查、验证、连续操作和显式提及的重叠路径会影响依赖关系。跨模块的隐含依赖可以在预览中检查，再用步骤编号补充。全部步骤完成后，可交给指定节点集成。

Git 项目请配置到仓库根目录。「自动」在有提交的 Git 仓库中为每次认领创建独立分支和 worktree，普通目录仍可运行；「必须使用」会在无法隔离时停下。节点从该仓库固定的基线提交开始，原工作区中未提交的文件继续留在原处。不同机器应先检出同一提交。任务卡显示设备、工作目录、分支和基线。失败后重试会另建工作树。16 KiB 以内且能放入任务结果的 Git 补丁会随结果显示。较大的补丁由中继单独保存，上限为 256 KiB。中继核对 SHA-256 后，再交给有依赖关系的原生节点。节点在启动前按顺序应用补丁。同一文件改动重叠时，有写权限的原生集成任务可在独立工作树中做三方合并。执行节点会列出冲突文件，检查解决结果，再把合并后的改动交给后续任务。普通任务遇到补丁冲突、基线不同或超出交接上限时会停下供检查，工作树保留在执行设备上。

在项目的复查设置中选一个已启用的 agy 节点，即可把当前和以后的失败任务交给它。agy 会读取失败原因，并核对已登记的工作树。它判断可以继续时，原任务会自动重新排队一次，有保留改动的任务会回到原节点，在新工作树中恢复改动。后续步骤等原任务完成后继续。无法恢复时，复查卡会显示原因。

节点管理员可以在各设备的 `connector.json` 设置 `defaultPermissionMode`（新直聊）和 `collaborationPermissionMode`（工作台）。可选值为 `ask`、`auto` 和 `full`。使用 `full` 还需在该节点设置 `allowFullAccess: true` 并重启连接器。工作台新计划默认使用各自的节点权限；如需人工确认，可为该计划选「请求批准」。Antigravity 的完全批准模式在界面显示为 Turbo。

### 添加 Claude、DeepSeek 或自定义 Agent

- **其他电脑的本地 Agent**。打开网页侧栏节点下方的「连接其他 Agent → 本地 Agent」。在执行电脑选用 Claude Code、Codex 或 Antigravity，按页面给出的 PowerShell 命令启动连接器，输入项目目录和管理员提供的连接器令牌。管理员刷新申请，核对执行电脑上的 SHA-256 指纹后批准。选择共享项目和该设备，填写同一绝对路径即可加入。已批准的设备可以直接加入项目。
- **API 通道**。管理员打开「连接其他 Agent → 模型 API」，选择 Claude、DeepSeek、Gemini、通义千问、LongCat、AMD Radeon Cloud 或 OpenAI 兼容接口，填写模型 ID 和 API Key。选择共享项目后，点击「保存并加入」即可指派任务。已保存的通道可以加入多个项目。Gemini 使用 Google AI Developer API，千问预设使用百炼北京区域，其他区域的网关需在中继的 `BRIDGE_AGENT_API_ORIGINS` 配置允许的 HTTPS 来源。「测试模型」会向供应商发送一次可计费请求。API Agent 接收项目上下文、所选文件和依赖结果，可以提供分析和建议补丁，需要写入仓库时请指派本地节点。
- **本地 Claude Code**。在执行设备安装并登录支持 `--restricted` 的 Claude Code（v2.1.248 或更高版本）。Windows 可以用 `scripts/install-connector.ps1 -Agent claude-code` 建立独立连接器，也可在已有连接器的 `connector.json` 设置 `"collaborationAgent": "claude-code"`，按需指定 `claudeBin`。填写允许的项目目录、重启连接器，并在工作台启用该节点。任务可使用工作目录内的读取工具，允许自动编辑后可写文件。
- **多设备**。每个原生连接器报告实际运行时。项目可以同时启用不同电脑、同一电脑上的独立连接器和多个 API 通道。管理员在中继管理 API 密钥，本地 CLI 的登录由执行设备管理。

行首委派、按任务展示结果和保留工作树元数据的设计参考了 CodexHost。[CodexHost](https://github.com/BytePioneer-AI/codex-host) · [委派 worktree 实现](https://github.com/BytePioneer-AI/codex-host/blob/7dc905127e42a4764d7d2ffdcfef95129c55b8ab/packages/host-runtime/src/delegation-worktree.ts)

### 用两台设备接力开发

1. 在两台机器上分别启动并批准连接器。Windows 在各自的 `connector.json` 里设置 `"collaborationRoots": ["D:\\work\\my-project"]`，Linux 使用 `BRIDGE_COLLAB_ROOTS=/srv/work/my-project`。填写真实存在且在连接器 `allowedRoots` 中的项目目录，然后重启连接器。每台设备可以使用不同路径。
2. 在浏览器登录并打开「协作工作台」，创建项目，写下共同目标。在项目中为参与设备填写本地目录并开启「空闲时自动领取下一项任务」。
3. 创建「实现功能」，指定 Codex。再创建「审查改动」，指定 Antigravity，并在「等待任务」选择「实现功能」。第二项会在第一项完成后自动领取并收到前置结果。独立任务可以并行，未指定设备的任务由符合条件的空闲节点领取。
4. 在项目里上传要共用的 UTF-8 源文件、说明或补丁，创建任务时勾选需要的文件。每个文件最多 32 KiB，每项任务最多附加 64 KiB。源码库由各设备自行检出；任务会传递结果和运行时可提供的小补丁。需要跨设备检出同一版本时，在项目说明里记录仓库、分支和提交。

项目说明、设备工作目录、任务、结果及显式上传的文件会保存在自托管中继上。普通聊天和文件预览继续使用设备间的加密通道。点开任务可以查看执行节点、状态和结果。执行中断后，已配置的 agy 会接手复查。使用手动检查的项目可在核对原设备的改动后点击「已检查，重新排队」。

> [!IMPORTANT]
> 这是一个非官方社区项目，与 OpenAI 无隶属关系，也未得到 OpenAI 的认可或背书。

## 日间与夜间模式

在安卓版打开「更多操作 → 外观」，或点击网页版右上角的太阳／月亮开关。各端会在本地记住配色。

## Android 与网页端账号管理

- **连接自托管中继。** 安装 APK 后填写 HTTPS 中继地址，输入团队用户名和密码即可登录。[中继部署指南](docs/deployment.zh-CN.md)
- **打开账号面板。** 选择要操作的电脑后，点 Android 顶部的「更多操作 → 账号」，或点网页版右上角独立的「账号」按钮。面板显示该电脑可用的账号和工作区，并读取 Codex 报告的当前工作区订阅。
- **切换工作区或登录其他账号。** 同一账号下的个人工作区和 Business 工作区可以直接选择并确认。使用其他账号时，点「登录其他账号」，在 OpenAI 官方登录页面输入设备码。登录凭据由电脑上的 Codex 管理。
- **让 Codex 桌面端应用选择。** 收到提示后点「重启 Codex」并确认。自动重启支持当前用户安装的 Windows 打包版 Codex，重启会中断正在运行的桌面任务。面板确认旧进程退出、新进程启动后才显示完成。自动重启不可用时，可以在电脑上手动退出并重新打开 Codex。

账号管理需要使用本仓库的连接器，以及支持账号和设备码接口的 Codex 版本。

`0.7.0` 起 Android 客户端采用独立包名 `local.ai.anywhere`（应用名称 **AI Anywhere**，产物 `AIAnywhere-0.8.3.apk`），可与原版 **Codex Anywhere**（`local.codex.anywhere`）在同一部手机并存安装，首次打开后即可使用团队账号登录。

## 功能与亮点

- **把任务交给 Dot**：在已配置的连接器上，通过独立的网页入口向已有的 ChatGPT Dot 发送文字，查看进度和最终答复。[Dot 接入方法](docs/deployment.zh-CN.md#可选接入你的-dot)。
- **切换执行环境**：支持多台电脑和 ECS 节点，新设备自动生成并保存唯一 ID，名称可在侧边栏修改；在线设备不超过两台时直接显示切换按钮，不受已登记设备总数影响，额外的离线设备可展开查看；超过两台在线时使用下拉选择。切换后侧栏保持展开，选定会话再收起。会话、未读状态、最近工作目录、
  附件和请求按环境隔离，操作始终发送到当前选择的机器。
- **继续真实会话**：浏览、重命名和继续已有 Codex 会话，也可以在本机项目中新建任务。PC 空闲会话可从标题栏归档，
  在 Codex 客户端恢复；保留聊天记录和项目文件。已发送的用户消息可编辑后撤回并重发，原附件保留；只撤回对话，不撤销已执行的文件修改。历史支持 Markdown，长会话先显示最新内容，向上浏览时加载更早记录，并保持阅读位置。
- **并行处理任务**：ECS 上不同会话可同时执行；切换会话后可以独立发送消息、回答选项、审批或停止当前会话。
  同一会话仍按轮次顺序执行，运行中发送的文字追加到当前轮次。
- **跟随任务进展**：查看运行状态、未读提醒、进度、计划、工具用途和执行耗时。已完成轮次保留操作汇总、
  配置变化及失败或中止原因；自动任务报告保留完整正文，并过滤重复通知与内部字段。
- **安卓任务通知**：开启后，任务完成、失败、等待审批或等待输入时可收到系统通知，点击回到对应会话。
  通知不显示会话正文、命令和路径；通过现有加密连接发送，App 断线后没有离线推送。
- **旧会话继续发送**：Windows 原生输入通道缺失时，符合条件的旧会话可用普通「发送」继续聊天，网页版可带附件。
  连接器先确认会话空闲并取得写入权，再通过 app-server 继续同一会话。桌面仍占用时会保留草稿。
- **随时补充指令**：向运行中的任务追加文字，已有 Windows 会话复用桌面原生用户输入，空闲时开始新轮次、运行中追加，不再显示另一聊天转发。
  连接器持有的轮次和已确认身份的 Desktop 轮次可在 Web 停止；消息直接发送，无需维护 Web 消息队列。
  电脑端或 ECS 的 Codex 确认接收后，输入框上方状态框的下方详情行临时显示“上一条消息已送达”，下一次执行状态更新会替换它；没有后续更新则在 5 秒后消失。这表示消息已接收，不表示任务已完成；执行端仍需保持运行。等待回执或投递结果不确定时不会显示成功提示。
- **配置模型与权限**：选择模型、思考强度、快速模式和审批模式，包括所选节点提供的 GPT-6 Astra、Max 和 Ultra。
  无头节点支持“请求批准”“帮我批准”，以及由节点显式开放的“完全访问权限”；设置和新任务默认值按环境保存。
  Desktop 的模型、思考强度和 Fast 通过原生 owner 读取与更新，桌面修改也会实时同步到 Web。
  超大会话完整状态不可用时，仍只读显示原生模型与思考强度，不覆盖未确认的 Fast 设置；模型读取失败提供重试入口，不再误显示自动默认值。
  已有电脑端会话可在空闲时通过原生通道读取和修改权限，仅影响当前会话；自定义配置如实标识，完全访问仍受执行节点开关限制。
  新会话尚未被桌面接管时，Web 可读取已保存的权限，并在空闲时直接修改，不影响电脑当前页面。仅保存时临时加载、确认落盘并释放，检测并发修改；日常读取不增加轮询。
  新建窗口可配置访问权限，第一条消息即生效；点击“创建并发送”后记住该设备的选择，取消不会改动现有会话。
- **回答任务提问**：通过问题卡片选择建议答案或填写自己的回答，支持 `request_user_input_async`。
  已回答状态与 Desktop 同步，完整问答可展开查看；回答不会清空聊天草稿，预选答案也不会自动提交。
- **处理任务审批**：在 Web 批准一次或拒绝连接器审批，以及受支持的 Desktop 命令、文件和权限审批。决定绑定当前请求与 owner，过期请求不能批准后续操作；未支持的请求仍在电脑端处理。
- **上传文件与粘贴截图**：在聊天框或新任务中通过“＋”选择文件，每条消息支持一个附件。
  通用文件（如 ZIP、PDF、Office 文档和二进制文件）最大 100 MB，分块传输、原样保存到所选执行端，显示上传进度并在会话中保留文件链接。
  PNG、JPEG、WebP 保留发送前预览和图片处理，也支持 Ctrl+V / ⌘+V 粘贴截图；已有 Desktop 会话以原生图片输入接收。上传文件不会自动执行，临时附件超过 24 小时后可在后续上传时清理。
- **预览图片与本机文件**：放大查看发送或生成的图片，直接打开回复中的 Markdown、源码、配置、日志和 SVG，
  支持语法着色、Mermaid 图表及隔离可视化；HTML 可切换网页与源码，按需加载本机图片并打开相对文件链接。
  历史生成图片可从所选节点恢复预览，前提是原图仍在。
- **查看轮次代码变更**：点击文件变更统计，按需查看该轮 Codex 产生的 Diff，包括文件边界、新旧行号和窄屏换行。
  超大内容明确标记截断，无法恢复的旧轮次不会混入当前工作区的其他修改。
- **掌握上下文用量**：状态环展示 Codex 提供的上下文用量和 Token 明细。时间线保留压缩过程、等待耗时与完成状态，
  并在可用时显示压缩前后用量，方便跟进长任务。
- **取回生成结果**：复制回复，在确认后下载当前节点上的文件；预览中也可直接进入下载。
  下载会尝试保持屏幕常亮，前台传输中断后可安全暂停，并在已批准的浏览器重连后续传。
- **授权浏览器操作（实验性附加特性）**：可选插件在侧栏复用聊天与当前任务，完成一次配对后单独授权页面，
  支持快照、截图、缩放、点击、输入、滚动和打开链接，并跟随新页签。默认关闭，安装和限制见
  [扩展使用说明](extension/README.zh-CN.md)与[开发方案](docs/browser-agent.zh-CN.md)。
- **断线自动恢复**：浏览器、Relay 和连接器自动重连并重新同步，避免重复发送已接收的消息。
  切换网络后可以继续跟进原任务。
- **确认每个端点**：浏览器首次验证团队账号密码，之后使用持久设备密钥；连接器还需密钥和所有者明确批准。
  浏览器与连接器之间的应用流量经过端到端加密，个人电脑只建立出站连接。

## 架构

<p align="center">
  <img src="docs/assets/how-it-works.svg" alt="AI Anywhere 架构：手机浏览器或 Android 客户端通过自托管转发服务选择主动出站的 Codex 或 Antigravity 连接器" width="100%">
</p>

```text
手机 / 浏览器 ── WS 或 WSS ──> 你的 ECS/VPS 转发服务
                                      ▲       ▲
Windows 连接器 ── 主动出站 WSS ───────┘       └── 回环 WS ── ECS 连接器
      │                                                       │
      └── Codex Desktop / app-server 与本机项目               └── Codex CLI app-server 与 ECS 工作区
```

每个连接器都有稳定的路由，并主动连接转发服务。直接聊天时，浏览器向选中的连接器建立端到端加密通道，在其中传输消息、预览和文件分块。协作工作台使用已认证的中继连接，由中继保存共享项目并协调队列。

每个连接器都会启动自己的 Codex app-server。Windows 连接器使用 `desktop` 模式：已有 Desktop 会话
保留桌面所有权，订阅有界实时运行状态，历史仍按页自适应轮询。Linux/ECS 连接器使用 `headless` 模式，由 app-server 管理新建
和恢复的会话，因此无需桌面登录也能持续工作。连接器持有的轮次支持原生事件、追加指令、停止、Web
审批和按会话配置权限。Desktop 活动状态属于可选补全：会话列表先直接返回 app-server 数据，后台批量查询完成后立即推送变化。
多个浏览器共享查询，每 6 秒最多发起一次，覆盖最近 50 个会话及置顶会话；缓存保留 15 秒，并用版本检查防止旧响应覆盖新状态。
无需逐个读取会话历史，Desktop 桥不可用或响应慢也不会阻塞启动。
桌面状态流与消息发送、模型设置使用独立 IPC 连接，超大快照不会断开控制连接；并发快照请求合并，读取失败后退避 30 秒，增量更新只复制修改过的分支。
当前模型和思考强度优先使用轻量读取，不等待完整会话快照；已有模型目录缓存可在后台刷新，模型目录、桌面归属和会话列表的并发读取会合并。Web 重连或恢复时取消过期模型请求，瞬时失败只自动重试一次，并限制等待时间。原生帧按段填充，避免反复复制大块数据。已认证客户端可通过 `connector.diagnostics` 查看有界操作耗时和错误分类，不包含消息内容或凭证。
Codex 节点通过 `codex app-server` 运行；Antigravity 节点（`BRIDGE_AGENT=antigravity`）通过 `agy acp` stdio JSON-RPC 运行。

## 安全概览

<p align="center">
  <img src="docs/assets/security-model.svg" alt="AI Anywhere 安全设计：多层设备认证、自托管转发服务信任边界，以及留在当前执行节点的 Agent 和文件" width="100%">
</p>

| 边界 | 当前防护 |
| --- | --- |
| 浏览器访问 | 首次验证团队账号密码，之后使用已登记的 Ed25519 设备身份 |
| 应用流量 | 浏览器和连接器之间使用经过身份验证的 X25519 交换与 XChaCha20-Poly1305 加密 |
| 执行节点 | 只建立出站连接；Windows 凭据使用当前用户 DPAPI，Linux 服务使用权限为 0600 的环境文件和设备身份 |
| 文件 | 受根目录限制的图片和有界文本/代码/Markdown 预览、绑定已批准设备和单个文件的可续传下载，以及隔离可视化 |
| 转发服务 | 参考服务只监听回环地址，容器降权运行，私有保存设备信任及连接活跃记录，并限制日志大小 |

转发服务仍是可信基础设施：它负责提供 Web 代码和管理设备信任，也能观察路由元数据、时间和密文
大小。端到端加密不能消除转发主机、浏览器配置或连接器电脑失陷后的风险。直接使用 `ws://` 时，应用
帧仍会加密，但 Web 分发、配对和元数据不受保护；经过不可信网络时优先使用 WSS、VPN 或安全隧道。

完整威胁边界和泄露处理方式参见[安全策略](docs/SECURITY.zh-CN.md)。

## 部署

你需要：

- 一台可访问的 Linux ECS/VPS，安装 Git、Docker Engine 和 Docker Compose v2；如果它还要作为 7×24
  执行节点，则需要 Node.js 22.12+ 和已登录的 Codex CLI；
- 一台运行 Codex Desktop/CLI 的 Windows 电脑，安装 Node.js 22.12+、Git 和 PowerShell；
- 一个浏览器可以访问的入口。域名、证书和反向代理可选；经过公网或不可信网络时推荐 WSS。

启动转发服务：

```bash
git clone https://github.com/wlnwl/codex-anywhere-android.git
cd codex-anywhere-android
./scripts/relay.sh setup
```

随后安装连接器，用 `./scripts/relay.sh approve` 逐个批准。在中继主机运行 `./scripts/relay.sh init-owner admin`，即可在公网 HTTPS 地址使用账号密码登录。[部署指南](docs/deployment.zh-CN.md)包含
Windows/Desktop、Linux/ECS 无头模式、环境切换和日常维护命令。

参考服务只监听 `127.0.0.1:3300`，不要直接把该端口暴露到公网。除非由入口代理、VPN 或隧道提供
远程入口，否则它只适合同一台电脑上的开发调试。

## 开发

要求：Node.js 22.12+，以及已完成登录认证的 Codex CLI。

```bash
npm ci
npm run check
npm run build
```

应用源码和测试统一使用严格 TypeScript。`build/` 中的 JavaScript 和 `dist/` 中的 Web 资源属于构建
产物，不进入仓库。仓库结构和协议约束参见[贡献指南](docs/CONTRIBUTING.zh-CN.md)，版本重点参见
[更新日志](CHANGELOG.zh-CN.md)。

## 社区

欢迎在 [GitHub Discussions](https://github.com/gaotong132/codex-anywhere/discussions) 分享部署经验和想法，
可复现的问题请提交到 [Issues](https://github.com/gaotong132/codex-anywhere/issues)。安全问题请按照
[安全说明](docs/SECURITY.zh-CN.md)私下报告。

## 许可证

[MIT](LICENSE)
