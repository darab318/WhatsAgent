# WhatsAgent (v0.2.0)

Cross-platform desktop wrapper for WhatsApp built for **any AI agent** — Claude Desktop / Cowork, Claude Code, Cursor, Gemini CLI, OpenAI Codex, ChatGPT, LangChain, CrewAI, n8n, or custom scripts.

WhatsAgent runs the real **WhatsApp Web** client inside a standalone Electron desktop window side-by-side with a modern **AI Control Center** featuring One-Click AI Connect, Human-in-the-Loop approvals, PDF/image attachments, scheduled sends, bulk campaign pacing, two-way incoming message streaming, per-agent permission scopes, templates, system tray integration, and 6 color themes.

---

## Key Features

### 1. Embedded WhatsApp Desktop App
- **Live WhatsApp Web (`WebContentsView`)**: Persistent `persist:whatsapp` session (scan QR once), OS-aware Chrome User-Agent parity, and `@wppconnect/wa-js@4.8.6` bridge with full WhatsApp `@lid` ↔ real phone number resolution.
- **Desktop Polish**: System tray with live pending-approval counter & quick pause, native OS desktop notifications when an AI queues a draft, persistent window bounds & sidebar width, minimize-to-tray on close, keyboard shortcuts (`Ctrl+1`–`Ctrl+6`, `Ctrl+B`, `Esc`), and **6 Color Themes** (*Emerald*, *Violet*, *Ocean*, *Coral*, *Amber*, *Daylight*).

### 2. One-Click AI Connect & Universal Gateway (`http://127.0.0.1:47821`)
- **One-Click Connect for Non-Technical Users**: Automatically detects and configures **Claude Desktop / Cowork** (Windows `Claude-Data`, Microsoft Store MSIX, standard `%APPDATA%`, macOS, Linux), **Cursor**, **Gemini CLI**, and **Codex**—with timestamped `.bak` backups, manual config file browsing, dedicated `draft_only` scoped keys, and a 1-click **Restart Claude** button.
- **Zero-Node.js Packaged MCP Bridge**: Bundles a self-contained `dist/cli/mcp-stdio.cjs` unpacked alongside `WhatsAgent.exe` (`ELECTRON_RUN_AS_NODE=1`) so it runs on work PCs even without Node.js installed.
- **Universal AI Interfaces**:
  - **MCP Streamable HTTP (`/mcp`)** & **MCP `stdio` (`whatsagent-mcp`)**: 12 `whatsapp_*` tools.
  - **REST API + OpenAPI 3.1 (`/api/v1/*`, `/openapi.json`)**: Ready for ChatGPT Custom Actions, Python/Node agents, LangChain, n8n, and `curl`.
  - **Real-Time Events (`GET /api/v1/events` SSE) & HMAC-SHA256 Signed Webhooks**: Two-way agent loops for incoming replies and approval/campaign updates.
  - **Shell CLI (`whatsagent-cli`) & `/skill.md`**.

### 3. Safety, Attachments, Scheduling & Bulk Campaigns
- **Human-in-the-Loop Approval Queue (ON by default)**: Review, edit text or schedule time, inspect attached files, and Approve or Reject every message before anything leaves WhatsApp.
- **PDF & Image Attachments**: AI agents can attach files via local `filePath` / `attachmentPath` or base64 `contentBase64` + `filename`, enforced by configurable max size limits.
- **Scheduled Sends & Bulk Campaigns**: Crash-resumable scheduler + paced bulk campaign runner with `{name}` / `{{variable}}` templates, CSV importer, deduplication, unknown-contact warnings, hourly/daily rate caps, and Pause/Resume/Cancel controls.
- **Per-Agent Scopes & Trusted Contacts**: Issue separate keys per agent (`read_only`, `draft_only`, `trusted_auto_send`), manage a Trusted Contacts allowlist, and rotate the master key live.

---

## Development & Packaging

```bash
# Install dependencies
npm install

# Typecheck & build (compiles main, preload, standalone mcp-stdio.cjs, and React UI)
npm run typecheck
npm run build

# Launch locally
npm start

# Run full automated test suite (41 unit & end-to-end tests; zero real WhatsApp messages sent)
npm test

# Package cross-platform installers
npm run package:win    # Windows NSIS installer + Portable .exe
npm run package:mac    # macOS DMG + ZIP
npm run package:linux  # Linux AppImage + .deb
```
