# AI Anywhere

English | [简体中文](README.zh-CN.md)

**A self-hosted, end-to-end encrypted multi-agent workbench** for Desktop Web, Mobile Web, Browser Extension, and native Android (`0.8.3`). Access local **Codex**, **Antigravity (`agy acp`)**, **Claude Code**, **BotArk (`Muse` / `Dot` / `Cue`)**, and API model workers from anywhere without exposing your computer to the public internet. Relay & protocol baseline: **v0.4.5** ([Release notes](docs/release-0.4.5.md) · [Docs index](docs/README.md)).

[![Android Release](https://img.shields.io/badge/Android-v0.8.3%20(local.ai.anywhere)-0a84ff?style=flat-square)](mobile-android/README.md)
[![Relay Baseline](https://img.shields.io/badge/Relay-v0.4.5-30d158?style=flat-square)](docs/release-0.4.5.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

> [!IMPORTANT]
> This is an unofficial community project built on [gaotong132/codex-anywhere](https://github.com/gaotong132/codex-anywhere). It is not affiliated with or endorsed by OpenAI or Google.

<p align="center">
  <img src="docs/assets/readme-hero.png" alt="AI Anywhere workbench across mobile and desktop browsers for Codex, Antigravity, BotArk, and local project previews" width="100%">
</p>

---

## Highlights & Design

AI Anywhere shares one unified design system across **Desktop Web**, **Mobile Web**, **Browser Extension**, and **native Android (`AIAnywhere-0.8.3.apk`)**, refined around **Apple Human Interface Guidelines (HIG)** and **Liquid Glass** layering:

- **Clear Layer Hierarchy** — Translucent blurred chrome (`topbar`, popovers, floating activity strips, sheets, mobile drawer) cleanly separates navigation and controls from solid, high-contrast content bubbles and code surfaces, with automatic fallbacks for `prefers-reduced-transparency` and `prefers-contrast`.
- **Day & Night Appearances** — Seamless light (`#f2f2f7`) and dark (`#0b0b0d`) palettes synchronized across Web and Android, persisted locally per browser/device.
- **Mobile-First Ergonomics** — Safe-area inset support (`env(safe-area-inset-*)`), `16px` mobile inputs to prevent viewport zoom, bottom-sheet grabber handles, `touch-action: manipulation`, and pointer-guarded hover states.

---

## Supported Agents & Assistants

| Runtime / Channel | Integration | Key Capabilities |
| :--- | :--- | :--- |
| **OpenAI Codex** | `codex app-server` (`desktop` on Windows, `headless` on Linux/ECS) | Real session resume, steering, stopping, model/effort/Fast selection, approvals, Desktop account & Business workspace switching, quota readout |
| **Antigravity (`agy`)** | `agy acp` stdio JSON-RPC (`BRIDGE_AGENT=antigravity`) | Direct chats, native image inputs, Turbo (`full`) mode, automatic failure/worktree recovery reviews in shared project rooms |
| **Claude Code** | `--restricted` CLI (`v2.1.248+`) | Isolated per-project worker via `scripts/install-connector.ps1 -Agent claude-code` or `collaborationAgent: "claude-code"` |
| **BotArk (`Muse` / `Dot` / `Cue`)** | Native cloud host (`xjpvps`/relay) or Windows host + `build/botark-mcp/index.js` | Direct sidebar channels per bound account, team room `@` mentions, and local stdio MCP access (`list_assistants`, `ask_muse`, `ask_dot`, `ask_cue`) |
| **Model APIs** | Server-managed HTTPS channels | Claude, DeepSeek, Gemini, Qwen, LongCat, AMD Radeon Cloud, and custom OpenAI-compatible endpoints |

---

## Clients & Core Capabilities

### Web, Mobile Web & Browser Extension
- **Multi-Environment Direct Chat**: Switch seamlessly across online PC/Linux connectors and cloud BotArk channels; per-device session history, unread badges, drafts, context ring, and compaction markers.
- **Full Run Control**: Live streaming replies, tool purpose strip, editable & resendable turns, `request_user_input_async` question cards, and one-tap interactive approvals.
- **Model, Reasoning & Permissions**: Adjust model, reasoning effort slider, Fast/Priority mode, and per-task execution permissions (`ask`, `auto`, connector-gated `full` / Turbo).
- **Rich File Previews & 100 MB Transfers**: Chunked file uploads up to `100 MB`, `Ctrl+V` / `⌘+V` screenshot pasting, interactive turn diff viewer, syntax-highlighted source/Markdown, Mermaid diagrams, SVG/HTML live previews, and resumable downloads.
- **Chrome Extension (Experimental)**: Side-panel companion for page snapshots, screenshots, zoom, click/fill/scroll, and tab-following browser control ([extension/README.md](extension/README.md) · [docs/browser-agent.md](docs/browser-agent.md)).

### Native Android Client (`0.8.3`)
- Independent package ID **`local.ai.anywhere`** (`AI Anywhere`), coexisting cleanly alongside legacy `Codex Anywhere` (`local.codex.anywhere`) builds.
- Native capsule composer, iOS-inspired directional message bubbles, bottom-sheet controls (devices, sessions, models/effort, permissions, interactive approvals, team login, QR pairing, Codex accounts/quotas), foreground task notifications, and an interactive **Phone Shell** (including optional `su` and approved PC-to-phone execution via `scripts/phone-shell.mjs`).
- Full details & build steps: [mobile-android/README.md](mobile-android/README.md) · [GitHub APK Releases](https://github.com/wlnwl/codex-anywhere-android/releases/tag/android-v0.8.3).

### Shared Project Workspace (`/workspace`)
- **Multi-Agent Project Rooms**: Invite up to 4 enabled agents per post or mention inline (`@codex`, `@agy`, `@muse`, `@dot`, `@cue`) for back-and-forth collaboration under one thread.
- **Task Plans & Isolated Git Worktrees**: Auto-parse up to 16 steps (`#agent`, `[after: 1, 2]`), enforce path allowlists at handoff, track 256 KiB SHA-256 verified patches, run 3-way merges in integration tasks, and route failures to an enabled Antigravity reviewer.

---

## Architecture & Security

<p align="center">
  <img src="docs/assets/how-it-works.svg" alt="AI Anywhere architecture: mobile browser or Android client selects an outbound Codex or Antigravity connector through a self-hosted relay" width="100%">
</p>

```text
Phone / Browser ── WSS ──> Self-hosted Relay (127.0.0.1:3300 behind HTTPS/WSS)
                               ▲       ▲
Windows Connector ── outbound ─┘       └─ loopback/LAN ── Linux Connector / Cloud BotArk
       │                                                          │
       └── Codex Desktop / agy acp + local workspaces             └── Codex CLI / Claude Code / Muse · Dot · Cue
```

<p align="center">
  <img src="docs/assets/security-model.svg" alt="AI Anywhere security model: layered device authentication, self-hosted relay trust boundary, and execution on the selected node" width="100%">
</p>

| Layer | Protection |
| :--- | :--- |
| **Access Control** | Team username + password on first sign-in (`BRIDGE_REQUIRE_ACCOUNT=1`), followed by persistent Ed25519 device identity keys |
| **E2E Channel** | Authenticated X25519 key exchange + XChaCha20-Poly1305 encryption for direct chat, previews, and file chunks |
| **Execution Nodes** | Outbound connections only (no open ports on PCs); Windows secrets protected by DPAPI, Linux env files at `0600` |
| **Worktree & File Scope** | Root-bound file/image/Markdown reads, confirmed resumable downloads, and strict patch-path enforcement in team worktrees |

Read the complete threat model and operational guidance in [SECURITY.md](docs/SECURITY.md).

---

## Quick Start & Deployment

### 1. Deploy the Relay (Linux / ECS / VPS)
Requirements: Git, Docker Engine & Docker Compose v2 (or Node.js `>=22.12.0` + systemd behind Nginx/Caddy TLS).

```bash
git clone https://github.com/wlnwl/codex-anywhere-android.git
cd codex-anywhere-android
./scripts/relay.sh setup
./scripts/relay.sh init-owner admin
```

### 2. Connect Execution Nodes (Windows / Linux)
- **Windows (Codex / Antigravity / Claude Code)**: Run `scripts/install-connector.ps1` (supports `-Agent codex`, `-Agent antigravity`, `-Agent claude-code`) and approve the connector fingerprint with `./scripts/relay.sh approve` on the relay.
- **Linux 24/7 Worker**: Use `scripts/install-linux-connector.sh`.
- **BotArk (`Muse` / `Dot` / `Cue`)**: Follow [Cloud BotArk Setup](deploy/native-botark/README.md) or [Windows BotArk Guide](deploy/native-botark/windows.md).
- Full deployment reference: [docs/deployment.md](docs/deployment.md) · [Optional Dot bridge](docs/deployment.md#optional-connect-your-dot).

---

## Development & Build

Requirements: Node.js `>=22.12.0`; Android builds additionally require JDK 21 and Android SDK platform/build-tools 35.

```bash
npm ci
npm run check          # TypeScript (web/node/test/extension), unit tests & doc checks
npm run build          # Builds Web dist/ + Node build/
npm run test:extension # Builds & tests the Chrome extension
```

Build the native Android APK on Windows:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File mobile-android/build.ps1
```

More references: [CONTRIBUTING.md](docs/CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [BotArk Rooms Reference](https://github.com/qybaihe/botark/blob/main/docs/readme/README_zh.md) · [CodexHost Reference](https://github.com/BytePioneer-AI/codex-host)

---

## License

[MIT](LICENSE)
