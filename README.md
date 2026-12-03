# AI Anywhere

English | [简体中文](README.zh-CN.md)

AI Anywhere builds on the MIT-licensed Codex Anywhere upstream project ([Upstream project](https://github.com/gaotong132/codex-anywhere)), adding **Antigravity (`agy acp`)** backend support alongside **Codex**, a standalone **AI Anywhere Android `0.8.3`** app (`local.ai.anywhere`), and Codex account controls. The upstream Web and relay documentation below corresponds to v0.4.5.

[Android setup and build (`AIAnywhere-0.8.3.apk`)](mobile-android/README.md) · [GitHub APK Releases](https://github.com/wlnwl/codex-anywhere-android/releases/tag/android-v0.8.3) · [Deployment guide](docs/deployment.md)

Documentation for **v0.4.5 (2026-10-22)** · [Release and upgrade](docs/release-0.4.5.md) · [Documentation index](docs/README.md)

[![CI](https://github.com/gaotong132/codex-anywhere/actions/workflows/ci.yml/badge.svg)](https://github.com/gaotong132/codex-anywhere/actions/workflows/ci.yml)
[![CodeQL](https://github.com/gaotong132/codex-anywhere/actions/workflows/codeql.yml/badge.svg)](https://github.com/gaotong132/codex-anywhere/actions/workflows/codeql.yml)
[![Version](https://img.shields.io/github/v/tag/gaotong132/codex-anywhere?sort=semver)](https://github.com/gaotong132/codex-anywhere/tags)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

<p align="center">
  <img src="docs/assets/readme-hero.png" alt="AI Anywhere lets a mobile browser follow Codex and Antigravity work, preview linked source files, and continue sessions running on your own computer" width="100%">
</p>

AI Anywhere is a self-hosted development platform for Codex and Antigravity (`agy acp`). Paired browsers can share a project board and assign development and review tasks to agents on different machines.
Follow work from a phone, continue a task, send images, preview linked source files, and bring generated
files back without exposing a personal computer to the public internet. Agent runtimes and project files remain on
the selected connector node; a small relay you control provides the remote meeting point.

One relay serves one trusted development team. Members can operate its approved connectors and access their chat sessions and shared projects. Direct chat history stays on the execution nodes.

### Team accounts and devices

New installations created with `scripts/relay.sh setup` enable team accounts. For an existing deployment, set `BRIDGE_REQUIRE_ACCOUNT=1` in the relay environment and restart. On the relay host, run `./scripts/relay.sh init-owner admin` to create the first owner and display its initial password. The owner creates members and can disable an account or revoke a device. On a new browser or phone, open the relay URL and sign in with the team username and password. The first successful sign-in registers that device. Use a password of at least 12 characters and HTTPS/WSS for remote access. The relay remembers the account through the controller's signed device identity.

### Shared project rooms

Use **Publish task** in the shared room to submit a goal, constraints and acceptance criteria. A project agent proposes the steps, assignees, permitted paths, dependencies, deliverables and an independent reviewer. The publisher confirms that revision once before execution starts. The original post shows claims, blockers, delivered patches, observed test exit codes and the review. Steps that edit overlapping paths run in sequence. Codex works in an isolated Git worktree. At handoff the connector checks the actual changed paths and rejects the entire patch if any change falls outside the approved files or directories.

Open **Team workspace** in the sidebar to visit `/workspace` in a separate page. Select a project to share its link with signed-in teammates. Post to the room or invite up to four enabled agents to reply to a message. Each project retains up to 120 recent member posts and their replies within its room storage limit.

Type `@` in the composer to pick a project member. For example, `@codex Draft a release plan` invites Codex. Codex can ask a teammate to continue by writing `@agy Review the plan above` on a new line in its reply. The reviewer can return its findings by writing `@codex Summarize my review` on a new line. The review and Codex’s follow-up both appear under the original message. Choose a specific device from the suggestions when names overlap.

Use **Create task** beside a message or reply to choose its assignee and permissions before queuing it. Plan diagrams show workers and prerequisites. Chat messages support highlighted code, Mermaid diagrams and SVG previews. Open **View code changes** on a completed task to inspect its published Git worktree diff. Select search-capable workers and enable **Allow web search** when an assignment needs online sources. The shared room and manual invitations draw on [BotArk’s multi-agent rooms](https://github.com/qybaihe/botark/blob/main/docs/readme/README_zh.md).

### Connect Muse, Dot and Cue

Sign in to the web app and select a project’s Muse, Dot or Cue beside agy and codex in the sidebar to chat directly. Each linked Dot account has its own entry. Returning to an assistant shows your AI Anywhere account’s messages and replies for that channel. Messages go to the conversation bound in BotArk, where members using the same binding may share upstream context.

Codex and agy on Windows can also use these assistants directly through the local BotArk MCP server. Build the Node application, then register a stdio server named **botark** with the absolute paths to Node and `build/botark-mcp/index.js`. The client can call `list_assistants` and then `ask_muse`, `ask_dot` or `ask_cue` with the selected bot and account IDs. The server reads the Windows native host token file locally.

To use assistants on a Windows PC, install the Windows native BotArk build. In **Team workspace → Muse / Dot / Cue**, select the computer name, load its assistants and add the intended account to your project. Windows and cloud accounts can coexist. Jobs for the Windows device run while that PC and BotArk are online. [Windows setup and switching](deploy/native-botark/windows.md)

For an independent cloud worker, install BotArk on the relay server and sign in to Muse and Dot in its private login window. In **Team workspace → Connect another agent → Muse / Dot / Cue**, select the cloud assistant and add its account to the project. Members can invite it to the room or assign it tasks after closing their own computers. AI Anywhere uses BotArk v0.18.0’s native adapters and waits for the text returned by the selected account for that request. [Cloud setup and login](deploy/native-botark/README.md)

Desktop installations can still pair through **BotArk Desktop → Mobile Sync** using `BRIDGE_BOTARK_URL` (default `http://127.0.0.1:19472`). When changing to cloud mode, import each account from the cloud installation. Previous project memberships and task history are preserved under their original channel IDs. An existing dots-bridge subscription is available through **Model API → ChatGPT Dot · dots-bridge**. [BotArk](https://github.com/qybaihe/botark)

### Automatic plans, claims and Git worktrees

In **Team workspace → New task → Detect tasks and dependencies**, enter one step per line. The preview identifies independent steps, overlapping paths, sequential instructions, and review or verification barriers. Set explicit prerequisites with step numbers, for example:

```text
1. #codex edit src/login.ts
2. #antigravity update docs/login.md
3. Verify sign-in [after: 1, 2]
```

Each plan supports up to 16 steps. An idle enabled native worker can claim an unassigned step. Select a worker or use a leading `#agent`, `#[display name]` or `#[route ID]` to delegate explicitly. Resolve ambiguous names with a unique route. Check inferred prerequisites in the preview and add explicit dependencies across modules. An optional integration task waits for all steps and receives their handoffs.

Set Git projects to their repository root. Auto mode creates a separate branch and worktree for each attempt in a committed repository and uses the configured directory for a non-Git project. Required mode stops if isolation is unavailable. Each repository pins its own baseline commit. Use the same base revision across machines. Local uncommitted changes stay in the original checkout. The task card shows its worktree, branch and base. Retries retain earlier worktrees. Git patches up to 16 KiB appear inline when they fit in the result. The relay stores larger patches up to 256 KiB separately and verifies their SHA-256 before handing them to dependent native workers. Each worker applies its prerequisites in order before starting. When verified prerequisites overlap, a native integration task with write access can use a three-way merge in its own worktree. The worker checks that the agent resolved the conflicted files before publishing the integrated tree for downstream tasks. Other conflicting patches, a different baseline or a patch over 256 KiB stop the task for review. Its worktree stays on the worker.

Choose an enabled Antigravity node in the project's review setting to send failed tasks to agy, including existing failures. The reviewer reads the failure and verifies the retained worktree when available. A retry decision queues the original task once. Its worker restores the reviewed changes in a fresh worktree. Dependent tasks wait for successful completion. Open the review card for agy’s findings when recovery is blocked.

A worker administrator can set `defaultPermissionMode` for new chats and `collaborationPermissionMode` for collaborative tasks in that worker’s `connector.json`. Supported values are `ask`, `auto`, and `full`. Full access also requires `allowFullAccess: true` and a connector restart. New plans use each worker’s default. Select **Ask for approval** for a plan that needs manual authorization. Antigravity displays its full approval mode as Turbo.

### Add an agent channel

- **Workers on another computer.** Open **Connect another agent → Local agent** below the sidebar’s device selector. Choose Claude Code, Codex or Antigravity and run the displayed PowerShell commands on the worker. Enter the project folder and the relay connector token from your administrator. The team owner can refresh requests, match the SHA-256 fingerprint shown on the worker, and approve the connector. Choose a project and enter the worker’s allowed directory to join. Already approved connectors can join directly.
- **API agents.** As the team owner, choose **Connect another agent → Model API**. Select Claude, DeepSeek, Gemini, Qwen, LongCat, AMD Radeon Cloud or an OpenAI-compatible endpoint, then enter the model ID and key. Select a project to save and join in one step. Existing channels can join additional projects. Gemini uses the Google AI Developer API and the default Qwen endpoint uses the Beijing region. Allow other trusted HTTPS origins with `BRIDGE_AGENT_API_ORIGINS`. Testing sends a billable provider request. Explicitly assigned API agents receive the selected files, project context and prerequisite results. A native integrator can apply and verify their suggested patches.
- **Local Claude Code.** Install and sign into a Claude Code CLI supporting `--restricted` (v2.1.248 or later) on the worker. Windows can install a dedicated connector with `scripts/install-connector.ps1 -Agent claude-code`. Alternatively, set `"collaborationAgent": "claude-code"` in an existing connector's configuration, optionally specify `claudeBin`, allow the project directory and restart the connector. Read-only tasks can inspect local files. Allowing workspace edits enables file changes.
- **Multiple devices.** Each native connector reports its runtime to the board. A project can enable workers on several computers, separate connectors on one host, and explicitly assigned API channels. The relay owner manages API credentials; local CLI authentication stays on the worker.

The leading agent mentions, delegation display and retained worktree metadata draw on CodexHost. [CodexHost](https://github.com/BytePioneer-AI/codex-host) · [Delegation worktrees](https://github.com/BytePioneer-AI/codex-host/blob/7dc905127e42a4764d7d2ffdcfef95129c55b8ab/packages/host-runtime/src/delegation-worktree.ts)

### Hand work between two agents

1. Start and approve a connector on each computer. On Windows set `"collaborationRoots": ["D:\\work\\my-project"]` in each connector's `connector.json`. On Linux set `BRIDGE_COLLAB_ROOTS=/srv/work/my-project`. Use existing directories within the connector's allowed roots and restart it. Each machine can use its own path.
2. Sign in and open the team workspace in a browser and create a project with a shared goal. Configure each worker's local directory and enable automatic claims.
3. Assign an implementation task to Codex. Assign a review to Antigravity and select the implementation under **Wait for task**. After implementation completes, the reviewer receives its result. Independent tasks can run in parallel. Leaving a task unassigned lets the next eligible worker claim it.
4. Upload UTF-8 source files, notes or patches to the project. Select the files each task needs. A file can hold up to 32 KiB, with 64 KiB total per task. Agents share their results and small patches when the runtime supplies them. Each machine uses its own checkout. Include the repository, branch and commit in the project context when workers need the same revision.

The relay stores shared project context, worker paths, tasks, results and uploaded files. In team account mode, signed-in members can view them. Individual chat and file previews use the existing encrypted device channel. The board records interruptions for the configured reviewer or a manual retry.

> [!IMPORTANT]
> This is an unofficial community project. It is not affiliated with or endorsed by OpenAI.

## Day and night modes

Open **More actions → Appearance** on Android, or use the sun and moon switch at the upper right of the Web page. Theme settings are saved separately on each device or browser.

## Android and Web account controls

- **Connect Android to your relay.** Enter your HTTPS relay address and sign in with your team username and password. [Relay setup](docs/deployment.md)
- **Open the account panel.** Select your computer, then tap **More actions → Account** on Android or click the standalone **Account** button in the upper-right corner of Web. The panel lists the accounts and workspaces available on that computer and shows the subscription of the selected workspace when Codex reports it.
- **Switch workspaces or sign in.** To switch between a Personal workspace and a Business workspace under the same sign-in, select the workspace and confirm the change. For another account, choose **Sign in to another account**, then enter the device code on the official OpenAI sign-in page. Codex on the computer manages the resulting credentials.
- **Apply the selection in Codex Desktop.** When prompted, choose **Restart Codex** and confirm. The connector supports automatic restart for the current user's packaged Windows Codex app. Restarting interrupts active desktop tasks. The panel shows completion only after the old process exits and a new one starts. If automatic restart is unavailable, quit and reopen Codex on the computer.

Account management requires the connector from this repository and a Codex version that supports the account and device-code APIs.

AI Anywhere `0.8.3` uses the independent Android package ID `local.ai.anywhere` (`AI Anywhere` / `AIAnywhere-0.8.3.apk`), so it installs alongside older `Codex Anywhere` (`local.codex.anywhere`) builds without overwriting them and signs in to your team independently.

## What it does

- **Send work to your Dot** — use a separate Web view on a configured connector to send text and receive progress and a final reply from your existing ChatGPT Dot. [Set up the optional Dot integration](docs/deployment.md#optional-connect-your-dot).
- **Run sessions concurrently** — different ECS sessions can work at the same time, with independent messages,
  question answers, approvals and stopping. Each session keeps one active turn; text sent during that turn steers it.
- **Switch execution environments** — connect multiple computers and ECS nodes with unique persistent device IDs and editable names.
  Up to two online nodes use direct buttons, even when more devices are registered; additional offline nodes remain accessible in an expandable section. More than two online nodes use a selector. The sidebar stays open until you choose a session. Sessions, unread state,
  recent workspaces, attachments and requests stay scoped to the selected machine.
- **Continue real sessions** — browse, rename and resume existing Codex sessions, or start a task in a local
  project. Archive idle PC sessions from the title bar and restore them in Codex Desktop; history and project files stay intact. Edit and resend sent user messages by reverting their turn and later conversation, keeping original attachments; executed file changes are not undone. Markdown history opens at the latest page and loads older entries as you browse upward, preserving your position.
- **Follow task progress** — see running status, unread updates, progress, plans, tool purpose and elapsed time.
  Completed turns retain action summaries, configuration changes and failure or cancellation reasons; automation reports
  keep their full body while redundant notifications and internal fields stay out of the display.
- **Android task notifications** — opt in for notifications when a task completes, fails, or waits for approval or input.
  Tap a notification to return to the chat. Alerts hide chat text, commands and paths and are delivered over the existing
  encrypted connection while the app is online. The app does not receive offline push notifications.
- **Keep sending when Windows native input is missing** — compatible older chats can use the normal Send button,
  including Web attachments. The connector verifies that the chat is idle and can acquire its writer before continuing the same
  conversation through app-server. If the desktop still owns the chat, the draft is retained.
- **Add instructions during a run** — steer active tasks with text; existing Windows sessions use native Desktop user input without an inter-chat forwarding label
  when supported. Stop connector-owned turns or confirmed Desktop turns from Web; messages are sent directly without a Web queue.
  The existing detail line above the composer briefly confirms delivery after Codex on the selected computer or ECS accepts the message.
  The next activity replaces it; otherwise it disappears after five seconds.
  This confirms receipt, not task completion; the execution node must stay running. Pending or uncertain delivery never shows a success confirmation.
- **Choose models and permissions** — select the model, reasoning effort, fast mode and approval mode, including
  GPT-6 Astra, Max and Ultra when offered by the selected node. Headless nodes support user approval, Codex auto-review
  and explicitly enabled full access; settings and new-task defaults stay scoped to each environment.
  Desktop model, reasoning and Fast choices are read and updated through the native owner, and live changes sync back to Web.
  If a large conversation's full state is unavailable, native model and reasoning settings remain visible in read-only mode; unconfirmed Fast settings are not overwritten. Failed model reads offer a retry instead of showing automatic defaults.
  Existing Desktop tasks read and update permissions through the native owner while idle. Changes apply only to that chat; custom configurations are identified explicitly, and full access remains gated by the connector.
  Before Desktop takes ownership of a new chat, Web reads saved permissions and can update them while idle, without navigating the computer. Saving briefly loads and releases the task, verifies persistence, and rejects conflicting changes; ordinary reads add no polling.
  Choose permissions before creating a chat; the first message uses that selection, which is remembered per device only when submitted.
- **Answer task questions** — choose suggested answers or enter your own in question cards, including those from
  `request_user_input_async`. Answered state syncs with Desktop and full exchanges remain expandable; answering preserves
  the chat draft, and preselected options are never submitted automatically.
- **Handle task approvals** — approve once or reject connector-owned requests and supported Desktop command, file and permission requests from Web. Decisions are bound to the current request and owner; expired requests cannot approve later actions. Unsupported requests remain on Desktop.
- **Upload files and paste screenshots** — use “+” in chat or a new task to attach one file per message.
  General files (including ZIP, PDF, Office documents and binaries) support up to 100 MB, chunked transfer with progress,
  unchanged bytes on the selected execution node, and persistent message links. PNG, JPEG and WebP retain image processing,
  previews and Ctrl+V / ⌘+V screenshot pasting. Existing Desktop sessions receive native image inputs. Uploading never executes a file; temporary attachments older than 24 hours
  may be cleaned up by later uploads.
- **Preview images and local files** — enlarge sent or generated images and open linked Markdown, source, config,
  logs and SVG with syntax highlighting, Mermaid diagrams and isolated visualizations. HTML offers page/source views,
  lazy local images and relative file navigation. Historical generated images
  can be recovered from the selected node while their original files remain available.
- **Review code changes by turn** — open a completed turn's Diff on demand, with file boundaries, old and new line
  numbers and optional wrapping on narrow screens. Oversized content is marked as truncated; unavailable historical
  diffs never fall back to unrelated changes in the current working tree.
- **Track context usage** — the status ring shows context usage and token details reported by Codex. Timeline markers
  retain compaction progress, elapsed time and completion, with before/after usage when available for longer tasks.
- **Bring results back** — copy replies and download files from the selected node after confirmation, including from
  previews. Downloads try to keep the screen awake; interrupted foreground transfers pause safely and resume when
  the approved browser reconnects.
- **Authorize browser actions (experimental add-on)** — an optional extension shares chat and the current task in its
  side panel. Pair once, then authorize pages for snapshots, screenshots, zoom, clicks, input, scrolling and navigation,
  with new-tab following. Disabled by default; see the [extension instructions](extension/README.md) and
  [development plan](docs/browser-agent.md) for setup and limitations.
- **Recover from disconnections** — browser, Relay and connectors reconnect and resynchronize without duplicating
  accepted messages, so you can keep following the original task after a network change.
- **Approve every endpoint** — team members sign in with a username and password, then reconnect with persistent device keys;
  connectors also require a secret and explicit owner approval. Application traffic between browser and connector is
  end-to-end encrypted, and personal computers make outbound connections only.

## Architecture

<p align="center">
  <img src="docs/assets/how-it-works.svg" alt="AI Anywhere architecture: a mobile browser or Android client selects an outbound Codex or Antigravity connector through a self-hosted relay" width="100%">
</p>

```text
phone / browser ── WS or WSS ──> your ECS/VPS relay
                                      ▲       ▲
Windows connector ── outbound WSS ────┘       └── loopback WS ── ECS connector
        │                                                        │
        └── Codex Desktop / app-server + local projects          └── Codex CLI app-server + ECS workspaces
```

Every connector has a stable route and connects outward to the relay. Direct chat, previews and file chunks use an authenticated end-to-end encrypted channel to the selected connector. The team workspace uses authenticated relay requests so the relay can store shared projects and coordinate the work queue.

Each connector starts its own Codex app-server. A Windows connector uses `desktop` mode: existing Desktop
sessions keep Desktop ownership, subscribe to bounded live operational state, and read history through paginated adaptive polling. A Linux/ECS connector uses `headless`
mode and owns new and resumed sessions through its app-server, so work can continue without a desktop
login. Connector-owned runs support native events, steering, stopping, Web approvals, and per-task
permission modes. Desktop activity is optional status enrichment: session listing returns from app-server
data immediately, then pushes changed Desktop statuses as soon as the background batch completes.
Browsers share at most one batch per six seconds, covering the latest 50 tasks plus pinned tasks;
the 15-second cache and revision checks prevent stale responses from overriding newer status.
No per-task history reads are needed, and an unavailable Desktop bridge cannot hold up startup.
Desktop snapshot streams use a separate IPC connection from message delivery and model settings;
oversized snapshots cannot close the command connection. Concurrent snapshot reads are coalesced,
failed reads back off for 30 seconds, and incremental patches copy only changed branches.
Current model/effort reads do not wait for full conversation snapshots. Model catalogs refresh in the
background when cached; concurrent catalog, owner and session-list reads share work. On reconnect or
resume, Web cancels obsolete model requests and retries a transient read once with bounded deadlines.
Native frames are assembled without repeatedly copying partial payloads. Authenticated
`connector.diagnostics` returns bounded operation timings and error categories, without message content or credentials.
Codex connectors run `codex app-server`; Antigravity connectors (`BRIDGE_AGENT=antigravity`) communicate over `agy acp` stdio JSON-RPC.

## Security at a glance

<p align="center">
  <img src="docs/assets/security-model.svg" alt="AI Anywhere security model: layered device authentication, a self-hosted relay trust boundary, and execution and files on the selected node" width="100%">
</p>

| Boundary | Current protection |
| --- | --- |
| Browser access | Team username and password on first sign-in, followed by the registered Ed25519 device identity |
| Application traffic | Authenticated X25519 exchange and XChaCha20-Poly1305 encryption between browser and connector |
| Execution nodes | Outbound connections only; Windows credentials use current-user DPAPI, while the Linux service keeps a mode-0600 environment file and device identity |
| Files | Root-bound image and bounded text/code/Markdown previews, confirmed resumable downloads bound to one approved device and file, and sandboxed visualizations |
| Relay | Loopback-bound reference service, reduced container privileges, bounded logs, and private device trust/activity records |

The relay is still trusted infrastructure: it serves Web code, manages device trust, and can observe routing
metadata, timing, and ciphertext size. A compromised relay, browser profile, or connector computer is not
made harmless by end-to-end encryption. Direct `ws://` keeps application frames encrypted but does not
protect Web delivery, pairing, or metadata. Prefer WSS, a VPN, or a secure tunnel on untrusted networks.

Read the honest threat model and incident steps in the [security policy](docs/SECURITY.md).

## Deploy

You need:

- a reachable Linux ECS/VPS with Git, Docker Engine, and Docker Compose v2; add Node.js 22.12+ and an
  authenticated Codex CLI when the same host should also run a 7×24 connector;
- a Windows computer with Codex Desktop/CLI, Node.js 22.12+, Git, and PowerShell;
- a browser-reachable entry point. A domain, certificate, and reverse proxy are optional; WSS is
  recommended over public or untrusted networks.

Start the relay:

```bash
git clone https://github.com/wlnwl/codex-anywhere-android.git
cd codex-anywhere-android
./scripts/relay.sh setup
```

Install one or more connectors and approve each with `./scripts/relay.sh approve`. Run `./scripts/relay.sh init-owner admin` on the relay host, then use the account to sign in at the public HTTPS address. The [deployment guide](docs/deployment.md) covers both the
Windows/Desktop and Linux/ECS headless modes, environment switching, and maintenance commands.

The reference service binds to `127.0.0.1:3300`; do not expose that port directly to the public internet.
The address is useful only for same-computer development unless an ingress, VPN, or tunnel provides the
remote entry point.

## Develop

Requirements: Node.js 22.12+ and an authenticated Codex CLI.

```bash
npm ci
npm run check
npm run build
```

Application source and tests use strict TypeScript. The generated JavaScript in `build/` and bundled Web
assets in `dist/` are build output and are not committed. See [Contributing](docs/CONTRIBUTING.md) for the
repository map and protocol rules. Release highlights are recorded in the [changelog](CHANGELOG.md).

## Community

Share setups and ideas in [GitHub Discussions](https://github.com/gaotong132/codex-anywhere/discussions),
or report reproducible problems through [Issues](https://github.com/gaotong132/codex-anywhere/issues).
Please report security concerns privately through the [security policy](docs/SECURITY.md).

## License

[MIT](LICENSE)
