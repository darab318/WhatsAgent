# WhatsAgent

**WhatsAgent** is a WhatsApp desktop app for your computer that lets your AI assistant (like Claude, ChatGPT, or Gemini) help you read, write, and organize your WhatsApp messages.

Your normal WhatsApp sits on the left side of the window, and a simple AI Control Panel sits on the right. Connect your AI assistant in one click, let it draft individual replies or group updates, attach PDFs or photos, schedule messages for later, and reuse saved templates—all while **you review, edit, and approve every message before anything is sent**. Everything stays locally on your computer.

---

## Key Features

### 1. Your Real WhatsApp, Upgraded
- **Scan Once, Stay Signed In:** Uses your real WhatsApp account—just scan the QR code once like normal WhatsApp Web.
- **Built for Everyday Desktop Use:** Minimizes cleanly to your taskbar tray, pops up a desktop notification whenever an AI drafts a message for you to review, remembers your window layout, and lets you pick from **6 color themes** (*Emerald, Violet, Ocean, Coral, Amber, Daylight*).

### 2. One-Click AI Setup
- **Connect Claude in One Click:** Automatically finds Claude Desktop / Cowork on Windows, Mac, or Linux, backs up your existing settings safely, connects WhatsAgent, and even offers a **Restart Claude** button—no code or settings files to edit. You can also browse to a config folder manually if needed.
- **Works on Work PCs Out of the Box:** Everything needed is built into the app—no extra software (like Node.js) needs to be installed.
- **Works with Other AI Tools Too:** Also supports one-click setup for Cursor, Gemini CLI, and OpenAI Codex, plus a local API for ChatGPT, automation tools, and custom scripts.

### 3. Safety, Attachments, Scheduling & Bulk Messaging
- **You Approve Every Message (On by Default):** Every single text or bulk message waits in your **Approvals** queue so you can read it, edit the wording or send time, check attached files, and click **Approve** or **Reject** before anything goes out.
- **Send PDFs & Images Through Your AI:** Ask your AI to attach PDFs, documents, or photos directly to a message or bulk send (with configurable file-size limits).
- **Schedule Messages & Send Safely in Bulk:** Schedule texts for a later date/time, import recipient lists via CSV, personalize reusable templates (e.g. `{name}`), and send bulk updates at natural human-like intervals—with unknown-contact warnings, hourly/daily sending caps, and instant **Pause / Resume / Cancel** buttons.
- **Control What Each AI Is Allowed to Do:** Give different AI assistants their own access levels (**Read Only**, **Draft Only**, or **Trusted Auto-Send** for an approved list of contacts), and reset access keys anytime.

### 4. For Developers & Power Users
- Runs a localhost-only gateway (`http://127.0.0.1:47821`) protected by API keys, exposing **12 MCP tools** (Streamable HTTP `/mcp` and `stdio`), a **REST API + OpenAPI 3.1** (`/api/v1/*`, `/openapi.json`), **live incoming-message events** (SSE & HMAC-signed webhooks), and a command-line helper (`whatsagent-cli`).

---

## Development & Packaging

```bash
# Install dependencies
npm install

# Typecheck & build
npm run typecheck
npm run build

# Launch locally
npm start

# Run automated test suite (41 unit & end-to-end tests; zero real WhatsApp messages sent)
npm test

# Package cross-platform installers
npm run package:win    # Windows NSIS installer + Portable .exe
npm run package:mac    # macOS DMG + ZIP
npm run package:linux  # Linux AppImage + .deb
```
