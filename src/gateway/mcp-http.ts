import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthPrincipal, IWhatsAgentService } from '../shared/service-interface';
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
import {
  createMcpServer,
  createStreamableHttpTransport,
  type McpCallToolResult,
  type McpServerLike,
} from './mcp-sdk';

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

export function buildWhatsAgentMcpServer(
  service: IWhatsAgentService,
  defaultAgentName = 'mcp-agent',
  principal?: AuthPrincipal,
): McpServerLike {
  const server = createMcpServer({
    name: 'whatsagent',
    version: '0.2.0',
  });

  const resolveAgentName = (argAgentName?: string): string => {
    if (principal && principal.type === 'agent' && principal.agentName.trim()) {
      return principal.agentName.trim();
    }
    return argAgentName?.trim() || defaultAgentName;
  };

  const assertCanMutate = (actionDescription: string): void => {
    if (principal?.scope === 'read_only') {
      throw new Error(
        `Permission denied: agent "${principal.agentName}" has "read_only" scope and cannot ${actionDescription}.`,
      );
    }
  };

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
    async () => {
      try {
        const [status, snapshot] = await Promise.all([
          service.getStatus(),
          service.getSnapshot(),
        ]);
        return okResult({
          ...snapshot.bridge,
          ...status,
          safety: snapshot.settings,
          rateLimit: snapshot.rateLimit,
        });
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
          agentName: resolveAgentName(args.agentName),
        });
        const chats = await service.listChats(parsed);
        return okResult({ chats, count: chats.length });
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
          agentName: resolveAgentName(args.agentName),
        });
        const messages = await service.getMessages(parsed);
        return okResult({ chatId: parsed.chatId, messages, count: messages.length });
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
          agentName: resolveAgentName(args.agentName),
        });
        const contacts = await service.searchContacts(parsed);
        return okResult({ query: parsed.query, contacts, count: contacts.length });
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
        assertCanMutate('send or queue messages');
        const parsed = QueueMessageInputSchema.parse({
          recipient: args.recipient,
          recipientName: args.recipientName,
          message: args.message,
          attachments: args.attachments,
          attachmentPath: args.attachmentPath,
          scheduledFor: args.scheduledFor,
          agentName: resolveAgentName(args.agentName),
          agentScope: principal?.scope,
        });
        const item = await service.queueMessage(parsed);
        const requiresHumanApproval = item.status === 'pending';
        return okResult({
          id: item.id,
          status: item.status,
          requiresHumanApproval,
          scheduledFor: item.scheduledFor,
          note: requiresHumanApproval
            ? 'Message queued for Human-in-the-Loop approval in the WhatsAgent desktop app. Do not re-submit; ask the user to review and approve it.'
            : item.status === 'scheduled'
              ? `Message is scheduled for delivery at ${item.scheduledFor}.`
              : item.status === 'sent'
                ? 'Message was sent via WhatsApp.'
                : `Message status is "${item.status}".`,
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
        assertCanMutate('create campaigns');
        const parsed = CreateCampaignInputSchema.parse({
          name: args.name,
          template: args.template,
          recipients: args.recipients,
          attachments: args.attachments,
          scheduledFor: args.scheduledFor,
          minDelayMs: args.minDelayMs,
          maxDelayMs: args.maxDelayMs,
          agentName: resolveAgentName(args.agentName),
          agentScope: principal?.scope,
        });
        const campaign = await service.createCampaign(parsed);
        const requiresHumanApproval = campaign.status === 'pending_approval';
        return okResult({
          id: campaign.id,
          name: campaign.name,
          status: campaign.status,
          requiresHumanApproval,
          scheduledFor: campaign.scheduledFor,
          stats: campaign.stats,
          note: requiresHumanApproval
            ? 'Campaign created and waiting for Human-in-the-Loop approval in the WhatsAgent desktop app. Inform the user so they can review, edit, and approve the batch.'
            : campaign.status === 'scheduled'
              ? `Campaign scheduled to start at ${campaign.scheduledFor}.`
              : `Campaign created with status "${campaign.status}".`,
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
        let approvals = service.listApprovals();
        if (args.status) {
          approvals = approvals.filter((item) => item.status === args.status);
        }
        return okResult({ approvals, count: approvals.length });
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
        let campaigns = service.listCampaigns();
        if (args.status) {
          campaigns = campaigns.filter((c) => c.status === args.status);
        }
        return okResult({ campaigns, count: campaigns.length });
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
        const messages = service.listIncomingMessages(args.limit ?? 30, args.since);
        return okResult({ messages, count: messages.length });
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
        const templates = service.listTemplates();
        return okResult({ templates, count: templates.length });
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
        assertCanMutate('create templates');
        const parsed = CreateTemplateInputSchema.parse({
          name: args.name,
          description: args.description,
          body: args.body,
        });
        const template = await service.createTemplate(parsed, resolveAgentName());
        return okResult(template);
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
        const snapshot = await service.getSnapshot();
        const effectivePrincipal: AuthPrincipal = principal ?? {
          type: 'master',
          agentName: defaultAgentName,
          scope: 'draft_only',
        };
        const scope = effectivePrincipal.scope;
        return okResult({
          type: effectivePrincipal.type,
          agentName:
            effectivePrincipal.type === 'agent' ? effectivePrincipal.agentName : defaultAgentName,
          ...(effectivePrincipal.profileId ? { profileId: effectivePrincipal.profileId } : {}),
          scope,
          permissions: {
            canRead: true,
            canDraft: scope !== 'read_only',
            canAutoSend: scope === 'trusted_auto_send',
            canMutateResources: scope !== 'read_only',
          },
          rateLimit: snapshot.rateLimit,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}

export function registerMcpEndpoint(app: Express, service: IWhatsAgentService): void {
  app.post('/mcp', async (req: Request, res: Response) => {
    const principal = (res.locals as { principal?: AuthPrincipal } | undefined)?.principal;
    const defaultAgentName =
      principal?.type === 'agent'
        ? principal.agentName
        : req.header('x-agent-name')?.trim() || 'mcp-http-agent';

    const server = buildWhatsAgentMcpServer(service, defaultAgentName, principal);
    const transport = createStreamableHttpTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close?.().catch(() => {});
      void server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  });

  app.get('/mcp', (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. WhatsAgent MCP endpoint operates in stateless POST mode.',
      },
      id: null,
    });
  });

  app.delete('/mcp', (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. WhatsAgent MCP endpoint operates in stateless mode.',
      },
      id: null,
    });
  });
}
