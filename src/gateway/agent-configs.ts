import path from 'path';
import type { GatewayConfig } from '../shared/types';
import type { AgentConfigBundle } from '../shared/service-interface';

export function generateSkillMarkdown(config: GatewayConfig): string {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const mcpUrl = config.mcpUrl;
  const openApiUrl = config.openApiUrl;

  return `# WhatsAgent Skill Guide (SKILL.md)

You are connected to **WhatsAgent**, a local desktop WhatsApp gateway with built-in **Human-in-the-Loop (HITL) approvals**, **paced bulk campaigns**, **file attachments**, **scheduled delivery**, **reusable templates**, **incoming message polling & SSE events**, **scoped per-agent API keys**, **rate limits**, and **audit logging**.

## Connection Endpoints
- **MCP (Streamable HTTP):** \`${mcpUrl}\`
- **REST API Base URL:** \`${baseUrl}/api/v1\`
- **Real-time SSE Stream:** \`${baseUrl}/api/v1/events\`
- **OpenAPI 3.1 Spec:** \`${openApiUrl}\`
- **Authentication:** \`Authorization: Bearer <WHATSAGENT_API_KEY>\` (master key or scoped per-agent key)
- **Agent Identity Header (recommended when using master key):** \`X-Agent-Name: <your-agent-name>\`

## Permission Scopes
Each API key carries one of three scopes. Call \`whatsapp_get_agent_permissions\` (or \`GET /api/v1/agents/me\`) to verify your active scope and rate-limit budget:
- **\`read_only\`**: Can inspect status, chats, messages, contacts, incoming replies, templates, approvals, campaigns, and events. Cannot send, schedule, create campaigns, or mutate templates/webhooks.
- **\`draft_only\`**: Can queue messages and create campaigns for Human-in-the-Loop approval in WhatsAgent Desktop.
- **\`trusted_auto_send\`**: Can send/schedule directly when allowed by safety settings and rate limits.

## Safe Operating Protocol (Always Follow)
1. **Check status & permissions first:** Call \`whatsapp_get_status\` and \`whatsapp_get_agent_permissions\` to confirm WhatsApp is \`connected\` or \`demo_ready\`, check your scope, and review current rate-limit counters.
2. **Verify recipients before sending:** Use \`whatsapp_search_contacts\` or \`whatsapp_list_chats\` to resolve exact contact IDs / phone numbers before drafting messages. Never guess phone numbers.
3. **Single message vs. Bulk campaign:**
   - Use **\`whatsapp_send_message\`** (REST: \`POST /api/v1/messages/send\`, internally \`queue_message\`) for individual 1-to-1 messages.
   - Use **\`whatsapp_create_campaign\`** (REST: \`POST /api/v1/campaigns\`, internally \`create_campaign\`) whenever messaging **multiple recipients** (for example: messaging all parents about a school trip schedule, reminders, or event logistics). Campaigns personalize each message with \`{{name}}\` and custom \`{{variables}}\` and automatically pace sends with safe human-like delays.
4. **Attachments & Scheduling:**
   - Attach local files (PDFs, images, consent forms) via \`attachments: [{ filePath, filename?, mimeType?, caption? }]\` (up to 5 files, subject to \`maxAttachmentSizeMb\`).
   - Schedule delivery for a future time by passing an ISO-8601 timestamp in \`scheduledFor\` (e.g. \`"2026-05-01T08:00:00Z"\`).
5. **Track Replies & Real-Time Events:**
   - Poll recent replies from contacts/parents using \`whatsapp_get_incoming_messages\` (or \`GET /api/v1/messages/incoming?limit=30&since=<iso>\`).
   - Stream live updates over Server-Sent Events via \`GET /api/v1/events\` (\`message.received\`, \`approval.created\`, \`approval.updated\`, \`campaign.updated\`, \`connection.changed\`).
6. **Reuse Templates:**
   - Inspect saved templates with \`whatsapp_list_templates\` (\`GET /api/v1/templates\`) and save reusable message templates with \`whatsapp_create_template\` (\`POST /api/v1/templates\`).
7. **Respect Human-in-the-Loop (HITL) approval:**
   - When HITL approval is required, \`whatsapp_send_message\` returns \`status: "pending"\` and \`whatsapp_create_campaign\` returns \`status: "pending_approval"\`.
   - Inform the user clearly that the message or campaign is **queued for their review and approval** in the WhatsAgent desktop app.
   - **Never re-submit duplicates** while an approval or scheduled item is pending. Check progress using \`whatsapp_list_approvals\` or \`whatsapp_list_campaigns\`.
8. **Never spam:** Keep messages concise, relevant, personalized, and truthful. Respect unknown-contact warnings/blocks and hourly/daily rate limits.

## Available Tools (12 Universal MCP Tools + REST Equivalents)
| MCP Tool | REST Endpoint | Purpose |
| --- | --- | --- |
| \`whatsapp_get_status\` | \`GET /api/v1/status\` | Check connection state, safety rules, and rate limits |
| \`whatsapp_get_agent_permissions\` | \`GET /api/v1/agents/me\` | Inspect your agent identity, permission scope, and rate-limit budget |
| \`whatsapp_list_chats\` | \`GET /api/v1/chats\` | List recent chats and unread counts |
| \`whatsapp_get_messages\` | \`GET /api/v1/chats/:chatId/messages\` | Read recent messages in a chat |
| \`whatsapp_search_contacts\` | \`GET /api/v1/contacts/search?q=...\` | Search saved contacts and chats |
| \`whatsapp_get_incoming_messages\` | \`GET /api/v1/messages/incoming\` | Poll recent incoming WhatsApp replies (\`limit\`, \`since\`) |
| \`whatsapp_send_message\` | \`POST /api/v1/messages/send\` | Queue, schedule, or send a single message (supports \`attachments\` & \`scheduledFor\`) |
| \`whatsapp_create_campaign\` | \`POST /api/v1/campaigns\` | Create a paced bulk outreach campaign (supports \`attachments\` & \`scheduledFor\`) |
| \`whatsapp_list_approvals\` | \`GET /api/v1/approvals\` | Inspect pending/scheduled/approved/sent queue items |
| \`whatsapp_list_campaigns\` | \`GET /api/v1/campaigns\` | Inspect campaign status and delivery stats |
| \`whatsapp_list_templates\` | \`GET /api/v1/templates\` | List saved reusable message templates |
| \`whatsapp_create_template\` | \`POST /api/v1/templates\` | Save a reusable template with \`{{variable}}\` placeholders |

Additional REST-only endpoints: \`GET /api/v1/events\` (real-time SSE stream), \`DELETE /api/v1/templates/:id\`, \`GET/POST/DELETE /api/v1/webhooks\`, \`GET /api/v1/audit\`.

## Example: Bulk Parent Notification Campaign with Attachment & Scheduling
When asked to message multiple parents about a school trip:
1. Check permissions & status, then confirm recipients with \`whatsapp_search_contacts\`.
2. Optionally inspect \`whatsapp_list_templates\` for an existing school-trip template.
3. Call \`whatsapp_create_campaign\` with a clear campaign \`name\`, personalized \`template\`, \`recipients\` array, optional \`attachments\` (e.g. trip itinerary PDF), and optional \`scheduledFor\` ISO timestamp.
4. Tell the user the campaign ID, recipient count, and that they can review/edit/approve it inside WhatsAgent Desktop, then check replies later with \`whatsapp_get_incoming_messages\`.
`;
}

export function generateAgentConfigs(
  config: GatewayConfig,
  projectRoot?: string,
): AgentConfigBundle {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const stdioScriptPath = projectRoot
    ? path.resolve(projectRoot, 'dist', 'cli', 'mcp-stdio.js')
    : '<path-to-whatsagent>/dist/cli/mcp-stdio.js';

  const claudeDesktopJson = JSON.stringify(
    {
      mcpServers: {
        whatsagent: {
          command: 'node',
          args: [stdioScriptPath],
          env: {
            WHATSAGENT_URL: baseUrl,
            WHATSAGENT_API_KEY: config.apiKey,
          },
        },
      },
    },
    null,
    2,
  );

  const claudeCodeCommand = `claude mcp add --transport http whatsagent ${config.mcpUrl} --header "Authorization: Bearer ${config.apiKey}"`;

  const cursorMcpJson = JSON.stringify(
    {
      mcpServers: {
        whatsagent: {
          url: config.mcpUrl,
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
          },
        },
      },
    },
    null,
    2,
  );

  const geminiCliJson = JSON.stringify(
    {
      mcpServers: {
        whatsagent: {
          httpUrl: config.mcpUrl,
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
          },
        },
      },
    },
    null,
    2,
  );

  const codexToml = [
    '[mcp_servers.whatsagent]',
    `url = "${config.mcpUrl}"`,
    `http_headers = { Authorization = "Bearer ${config.apiKey}" }`,
  ].join('\n');

  const curlExample = [
    '# 1. Check WhatsAgent bridge status & agent permissions',
    `curl -s "${baseUrl}/api/v1/status" \\`,
    `  -H "Authorization: Bearer ${config.apiKey}" \\`,
    `  -H "X-Agent-Name: curl-agent"`,
    '',
    '# 2. Poll recent incoming WhatsApp replies',
    `curl -s "${baseUrl}/api/v1/messages/incoming?limit=20" \\`,
    `  -H "Authorization: Bearer ${config.apiKey}" \\`,
    `  -H "X-Agent-Name: curl-agent"`,
    '',
    '# 3. Create a paced parent notification campaign (queued for HITL approval)',
    `curl -s -X POST "${baseUrl}/api/v1/campaigns" \\`,
    `  -H "Authorization: Bearer ${config.apiKey}" \\`,
    `  -H "X-Agent-Name: curl-agent" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{`,
    `    "name": "School Trip Reminder",`,
    `    "template": "Hi {{name}}, reminder that {{student}} needs to arrive by {{time}} for the school trip!",`,
    `    "recipients": [`,
    `      { "name": "Sarah Miller", "phoneNumber": "+15550101001", "variables": { "student": "Leo", "time": "8:00 AM" } },`,
    `      { "name": "David Chen", "phoneNumber": "+15550101002", "variables": { "student": "Maya", "time": "8:00 AM" } }`,
    `    ]`,
    `  }'`,
  ].join('\n');

  return {
    claudeDesktopJson,
    claudeCodeCommand,
    cursorMcpJson,
    geminiCliJson,
    codexToml,
    curlExample,
    skillMarkdown: generateSkillMarkdown(config),
  };
}
