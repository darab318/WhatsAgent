#!/usr/bin/env node
import { z } from 'zod';
import {
  createMcpServer,
  createStdioTransport,
  type McpCallToolResult,
} from '../gateway/mcp-sdk';
import {
  AttachmentInputSchema,
  CreateCampaignInputSchema,
  CreateTemplateInputSchema,
  GetMessagesInputSchema,
  IsoDateTimeStringSchema,
  ListChatsInputSchema,
  QueueMessageInputSchema,
  SearchContactsInputSchema,
} from '../shared/schemas';
import { resolveClientConfig, WhatsAgentRestClient } from './client';

function okResult(payload: unknown): McpCallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown): McpCallToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

async function main(): Promise<void> {
  const config = resolveClientConfig({
    agentName: process.env.WHATSAGENT_AGENT_NAME || 'mcp-stdio-agent',
  });
  const client = new WhatsAgentRestClient(config);

  const server = createMcpServer({
    name: 'whatsagent',
    version: '0.2.0',
  });

  server.tool(
    'whatsapp_get_status',
    'Get WhatsApp bridge connection status, Human-in-the-Loop safety policy, and current rate-limit counters.',
    {
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const result = await client.requestJson('GET', '/api/v1/status', {
          agentName: args.agentName,
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_list_chats',
    'List recent WhatsApp chats with unread counts, last message previews, and known-contact status.',
    {
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('Maximum number of chats to return (default 30)'),
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const parsed = ListChatsInputSchema.parse({
          limit: args.limit,
          agentName: args.agentName ?? config.agentName,
        });
        const result = await client.requestJson('GET', '/api/v1/chats', {
          query: { limit: parsed.limit },
          agentName: parsed.agentName,
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_get_messages',
    'Read recent messages from a specific WhatsApp chat by chatId.',
    {
      chatId: z.string().min(1).describe('WhatsApp chat ID (e.g. 15551234567@c.us or group ID)'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('Maximum number of messages to return (default 25)'),
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const parsed = GetMessagesInputSchema.parse({
          chatId: args.chatId,
          limit: args.limit,
          agentName: args.agentName ?? config.agentName,
        });
        const result = await client.requestJson(
          'GET',
          `/api/v1/chats/${encodeURIComponent(parsed.chatId)}/messages`,
          {
            query: { limit: parsed.limit },
            agentName: parsed.agentName,
          },
        );
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_search_contacts',
    'Search WhatsApp contacts and existing chats by name or phone number before sending messages.',
    {
      query: z.string().min(1).describe('Search query (name, push name, or phone number)'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of contacts to return (default 20)'),
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const parsed = SearchContactsInputSchema.parse({
          query: args.query,
          limit: args.limit,
          agentName: args.agentName ?? config.agentName,
        });
        const result = await client.requestJson('GET', '/api/v1/contacts/search', {
          query: { q: parsed.query, limit: parsed.limit },
          agentName: parsed.agentName,
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_send_message',
    'Queue, schedule, or send a single WhatsApp message with optional PDF, image, or document attachments (pass either a local filePath or base64 contentBase64 + filename). Respects Human-in-the-Loop approval settings and agent permission scope.',
    {
      recipient: z
        .string()
        .min(1)
        .describe('Phone number, contact name, or WhatsApp chatId'),
      recipientName: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe('Optional human-readable recipient name for the approval queue'),
      message: z.string().min(1).max(4096).describe('Text message body (also used as caption for the first attachment)'),
      attachments: z
        .array(AttachmentInputSchema)
        .max(5)
        .optional()
        .describe('Optional PDF/image/document attachments. Each item takes either { filePath } on this PC, or { contentBase64, filename, mimeType? }, plus optional caption.'),
      attachmentPath: z
        .string()
        .min(1)
        .optional()
        .describe('Shorthand local path to attach a single PDF, image, or document'),
      scheduledFor: IsoDateTimeStringSchema.optional().describe(
        'Optional ISO-8601 timestamp to schedule delivery for a future time',
      ),
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const parsed = QueueMessageInputSchema.parse({
          recipient: args.recipient,
          recipientName: args.recipientName,
          message: args.message,
          attachments: args.attachments,
          attachmentPath: args.attachmentPath,
          scheduledFor: args.scheduledFor,
          agentName: args.agentName ?? config.agentName,
        });
        const item = await client.sendMessage<Record<string, unknown>>(parsed);
        const status = typeof item.status === 'string' ? item.status : 'unknown';
        const requiresHumanApproval = status === 'pending';
        return okResult({
          id: item.id,
          status,
          requiresHumanApproval,
          scheduledFor: item.scheduledFor,
          note: requiresHumanApproval
            ? 'Message queued for Human-in-the-Loop approval in the WhatsAgent desktop app. Do not re-submit; ask the user to review and approve it.'
            : status === 'scheduled'
              ? `Message is scheduled for delivery at ${String(item.scheduledFor ?? '')}.`
              : status === 'sent'
                ? 'Message was sent via WhatsApp.'
                : `Message status is "${status}".`,
          approval: item,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_create_campaign',
    'Create a bulk paced messaging campaign (for example, messaging all parents about a school trip) with {{name}} and custom {{variable}} template personalization, optional file attachments, optional scheduling, and Human-in-the-Loop approval.',
    {
      name: z.string().min(1).max(140).describe('Descriptive campaign name'),
      template: z
        .string()
        .min(1)
        .max(4096)
        .describe('Message template supporting {{name}} and custom {{variable}} placeholders'),
      recipients: z
        .array(
          z.object({
            recipientId: z
              .string()
              .min(1)
              .optional()
              .describe('WhatsApp chatId (provide recipientId or phoneNumber)'),
            phoneNumber: z
              .string()
              .min(3)
              .optional()
              .describe('Phone number (provide phoneNumber or recipientId)'),
            name: z.string().min(1).max(120).describe('Recipient display name'),
            variables: z
              .record(z.string(), z.string())
              .optional()
              .describe('Key-value placeholder variables for this recipient'),
          }),
        )
        .min(1)
        .max(250)
        .describe('Campaign recipient list'),
      attachments: z
        .array(AttachmentInputSchema)
        .max(5)
        .optional()
        .describe('Optional local file attachments sent with each campaign message'),
      scheduledFor: IsoDateTimeStringSchema.optional().describe(
        'Optional ISO-8601 timestamp to schedule campaign start for a future time',
      ),
      minDelayMs: z
        .number()
        .int()
        .min(200)
        .max(120000)
        .optional()
        .describe('Optional minimum delay between messages in milliseconds'),
      maxDelayMs: z
        .number()
        .int()
        .min(200)
        .max(300000)
        .optional()
        .describe('Optional maximum delay between messages in milliseconds'),
      agentName: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Optional agent identifier for audit logs'),
    },
    async (args) => {
      try {
        const parsed = CreateCampaignInputSchema.parse({
          name: args.name,
          template: args.template,
          recipients: args.recipients,
          attachments: args.attachments,
          scheduledFor: args.scheduledFor,
          minDelayMs: args.minDelayMs,
          maxDelayMs: args.maxDelayMs,
          agentName: args.agentName ?? config.agentName,
        });
        const campaign = await client.createCampaign<Record<string, unknown>>(parsed);
        const status = typeof campaign.status === 'string' ? campaign.status : 'unknown';
        const requiresHumanApproval = status === 'pending_approval';
        return okResult({
          id: campaign.id,
          name: campaign.name,
          status,
          requiresHumanApproval,
          scheduledFor: campaign.scheduledFor,
          stats: campaign.stats,
          note: requiresHumanApproval
            ? 'Campaign created and waiting for Human-in-the-Loop approval in the WhatsAgent desktop app. Inform the user so they can review, edit, and approve the batch.'
            : status === 'scheduled'
              ? `Campaign scheduled to start at ${String(campaign.scheduledFor ?? '')}.`
              : `Campaign created with status "${status}".`,
          campaign,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_list_approvals',
    'List Human-in-the-Loop approval queue items (pending, scheduled, approved, sending, sent, rejected, or failed).',
    {
      status: z
        .enum(['pending', 'scheduled', 'approved', 'sending', 'sent', 'rejected', 'failed'])
        .optional()
        .describe('Optional status filter'),
    },
    async (args) => {
      try {
        const result = await client.requestJson('GET', '/api/v1/approvals', {
          query: { status: args.status },
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_list_campaigns',
    'List bulk messaging campaigns with their status and delivery progress stats.',
    {
      status: z
        .enum(['pending_approval', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'failed'])
        .optional()
        .describe('Optional campaign status filter'),
    },
    async (args) => {
      try {
        const result = await client.requestJson<{
          campaigns?: Array<Record<string, unknown>>;
          count?: number;
        }>('GET', '/api/v1/campaigns');
        if (args.status && Array.isArray(result.campaigns)) {
          const filtered = result.campaigns.filter((c) => c.status === args.status);
          return okResult({ campaigns: filtered, count: filtered.length });
        }
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_get_incoming_messages',
    'Fetch recent incoming WhatsApp replies from contacts and parents, optionally filtered by an ISO-8601 timestamp.',
    {
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe('Maximum number of incoming messages to return (default 30)'),
      since: IsoDateTimeStringSchema.optional().describe(
        'Optional ISO-8601 timestamp; only returns messages received after this time',
      ),
    },
    async (args) => {
      try {
        const result = await client.getIncomingMessages({
          limit: args.limit ?? 30,
          since: args.since,
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_list_templates',
    'List saved reusable WhatsApp message templates and their {{variable}} placeholders.',
    {},
    async () => {
      try {
        const result = await client.listTemplates();
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_create_template',
    'Save a reusable WhatsApp message template with optional {{variable}} placeholders.',
    {
      name: z.string().min(1).max(120).describe('Template name'),
      description: z.string().max(300).optional().describe('Optional template description'),
      body: z
        .string()
        .min(1)
        .max(4096)
        .describe('Template body supporting {{name}} and custom {{variable}} placeholders'),
    },
    async (args) => {
      try {
        const parsed = CreateTemplateInputSchema.parse({
          name: args.name,
          description: args.description,
          body: args.body,
        });
        const result = await client.createTemplate(parsed);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    'whatsapp_get_agent_permissions',
    'Inspect the authenticated agent identity, permission scope (read_only, draft_only, or trusted_auto_send), and current rate-limit budget.',
    {},
    async () => {
      try {
        const result = await client.getAgentMe();
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  const transport = createStdioTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(
    `[whatsagent-mcp] Fatal error: ${err instanceof Error ? err.stack || err.message : String(err)}\n`,
  );
  process.exit(1);
});
