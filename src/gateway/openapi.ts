export function buildOpenApiSpec(baseUrl: string): Record<string, unknown> {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');

  const agentNameHeaderParam = {
    name: 'X-Agent-Name',
    in: 'header',
    required: false,
    description:
      'Identifier of the calling AI agent for audit logs and approval queues (used when authenticating with the master key; overridden by profile name for per-agent API keys).',
    schema: {
      type: 'string',
      maxLength: 80,
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'WhatsAgent Universal AI Gateway API',
      version: '0.2.0',
      description:
        'Localhost-only REST API for safely interacting with WhatsApp via WhatsAgent. Supports multi-agent scoped API keys, contact discovery, chat reading, incoming message polling, real-time SSE events, file attachments, scheduled delivery, reusable templates, webhooks, single-message queueing, and paced bulk messaging campaigns with Human-in-the-Loop (HITL) approvals and rate limits.',
    },
    servers: [
      {
        url: normalizedBaseUrl,
        description: 'Local WhatsAgent Desktop Gateway (127.0.0.1)',
      },
    ],
    security: [{ BearerAuth: [] }],
    tags: [
      { name: 'System', description: 'Gateway health, WhatsApp bridge status, and agent identity' },
      { name: 'Chats & Contacts', description: 'Read-only chat, message, incoming reply, and contact discovery' },
      { name: 'Messaging', description: 'Single messages and paced bulk campaigns (supports attachments, scheduling, and HITL approval)' },
      { name: 'Templates & Webhooks', description: 'Reusable message templates, webhooks, and real-time SSE event stream' },
      { name: 'Governance', description: 'Human-in-the-Loop approval tracking and audit logs' },
    ],
    paths: {
      '/health': {
        get: {
          tags: ['System'],
          operationId: 'getHealth',
          summary: 'Gateway health check',
          description: 'Unauthenticated liveness probe for the local WhatsAgent gateway.',
          security: [],
          responses: {
            '200': {
              description: 'Gateway is healthy',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      service: { type: 'string' },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                    required: ['ok', 'service', 'timestamp'],
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/status': {
        get: {
          tags: ['System'],
          operationId: 'getWhatsAppStatus',
          summary: 'Get WhatsApp bridge status, safety policy, and rate limits',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'Current bridge connection status, safety settings, and rate-limit counters',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/StatusResponse' },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/agents/me': {
        get: {
          tags: ['System'],
          operationId: 'getAgentMe',
          summary: 'Inspect authenticated agent identity, permission scope, and rate-limit budget',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'Authenticated agent profile details and permissions',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/AgentIdentityResponse' },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/chats': {
        get: {
          tags: ['Chats & Contacts'],
          operationId: 'listChats',
          summary: 'List recent WhatsApp chats',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'limit',
              in: 'query',
              required: false,
              description: 'Maximum number of chats to return (1-200).',
              schema: { type: 'integer', minimum: 1, maximum: 200, default: 30 },
            },
            {
              name: 'agentName',
              in: 'query',
              required: false,
              description: 'Fallback agent identifier if X-Agent-Name header is not set.',
              schema: { type: 'string', maxLength: 80 },
            },
          ],
          responses: {
            '200': {
              description: 'List of recent chats',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      chats: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/ChatSummary' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['chats', 'count'],
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/chats/{chatId}/messages': {
        get: {
          tags: ['Chats & Contacts'],
          operationId: 'getChatMessages',
          summary: 'Fetch recent messages from a specific chat',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'chatId',
              in: 'path',
              required: true,
              description: 'WhatsApp chat ID (e.g. 15551234567@c.us or group ID).',
              schema: { type: 'string', minLength: 1 },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              description: 'Maximum number of messages to return (1-200).',
              schema: { type: 'integer', minimum: 1, maximum: 200, default: 25 },
            },
            {
              name: 'agentName',
              in: 'query',
              required: false,
              schema: { type: 'string', maxLength: 80 },
            },
          ],
          responses: {
            '200': {
              description: 'Recent messages in the chat',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      chatId: { type: 'string' },
                      messages: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/ChatMessage' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['chatId', 'messages', 'count'],
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/contacts/search': {
        get: {
          tags: ['Chats & Contacts'],
          operationId: 'searchContacts',
          summary: 'Search contacts by name or phone number',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'q',
              in: 'query',
              required: true,
              description: 'Search query (name, push name, or phone number fragment).',
              schema: { type: 'string', minLength: 1 },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            },
            {
              name: 'agentName',
              in: 'query',
              required: false,
              schema: { type: 'string', maxLength: 80 },
            },
          ],
          responses: {
            '200': {
              description: 'Matching contacts',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      query: { type: 'string' },
                      contacts: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/ContactInfo' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['query', 'contacts', 'count'],
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/messages/incoming': {
        get: {
          tags: ['Chats & Contacts'],
          operationId: 'listIncomingMessages',
          summary: 'Poll recent incoming WhatsApp messages/replies',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 500, default: 30 },
            },
            {
              name: 'since',
              in: 'query',
              required: false,
              description: 'Optional ISO-8601 timestamp; only returns messages received after this time.',
              schema: { type: 'string', format: 'date-time' },
            },
          ],
          responses: {
            '200': {
              description: 'Recent incoming messages',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      messages: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/IncomingMessageEvent' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['messages', 'count'],
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/messages/simulate-incoming': {
        post: {
          tags: ['Chats & Contacts'],
          operationId: 'simulateIncomingMessage',
          summary: 'Simulate an incoming WhatsApp reply (Demo mode only)',
          description: 'Injects a synthetic incoming WhatsApp reply for local testing in demo mode. Returns 400 in live mode.',
          parameters: [agentNameHeaderParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SimulateIncomingInput' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Simulated incoming message created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/IncomingMessageEvent' },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/messages/send': {
        post: {
          tags: ['Messaging'],
          operationId: 'sendMessage',
          summary: 'Queue, schedule, or send a single WhatsApp message',
          description:
            'Queues a message for Human-in-the-Loop approval (HTTP 202, status "pending"), schedules it for a future time (HTTP 202, status "scheduled"), or sends immediately when permitted by settings and agent scope (HTTP 200, status "sent"). Supports optional file attachments and scheduledFor timestamps.',
          parameters: [agentNameHeaderParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QueueMessageInput' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Message sent immediately',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApprovalItemResponse' },
                },
              },
            },
            '202': {
              description: 'Message queued for HITL approval or scheduled for future delivery',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApprovalItemResponse' },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/api/v1/campaigns': {
        get: {
          tags: ['Messaging'],
          operationId: 'listCampaigns',
          summary: 'List all messaging campaigns',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'List of campaigns',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      campaigns: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Campaign' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['campaigns', 'count'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
        post: {
          tags: ['Messaging'],
          operationId: 'createCampaign',
          summary: 'Create a paced bulk messaging campaign',
          description:
            'Creates a personalized, rate-limited bulk outreach campaign (e.g. notifying parents about a school trip). Supports {{name}} and custom {{variable}} placeholders, optional file attachments, and optional scheduledFor start time.',
          parameters: [agentNameHeaderParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateCampaignInput' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Campaign created and started',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CampaignResponse' },
                },
              },
            },
            '202': {
              description: 'Campaign created and waiting for HITL approval or scheduled start',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CampaignResponse' },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/api/v1/campaigns/{id}': {
        get: {
          tags: ['Messaging'],
          operationId: 'getCampaign',
          summary: 'Get a single campaign by ID',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Campaign details and delivery stats',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Campaign' },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/events': {
        get: {
          tags: ['Templates & Webhooks'],
          operationId: 'streamRealtimeEvents',
          summary: 'Real-time Server-Sent Events (SSE) stream',
          description:
            'Streams real-time WhatsAgent events (message.received, approval.created, approval.updated, campaign.updated, connection.changed) as text/event-stream with 20-second keepalive heartbeats.',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'Server-Sent Events stream',
              content: {
                'text/event-stream': {
                  schema: { type: 'string' },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/templates': {
        get: {
          tags: ['Templates & Webhooks'],
          operationId: 'listTemplates',
          summary: 'List saved message templates',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'Saved templates',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      templates: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/MessageTemplate' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['templates', 'count'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
        post: {
          tags: ['Templates & Webhooks'],
          operationId: 'createTemplate',
          summary: 'Create a reusable message template',
          parameters: [agentNameHeaderParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateTemplateInput' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Template created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/MessageTemplate' },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/api/v1/templates/{id}': {
        delete: {
          tags: ['Templates & Webhooks'],
          operationId: 'deleteTemplate',
          summary: 'Delete a saved message template',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Template deleted',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      deleted: { type: 'boolean' },
                      id: { type: 'string' },
                    },
                    required: ['deleted', 'id'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/webhooks': {
        get: {
          tags: ['Templates & Webhooks'],
          operationId: 'listWebhooks',
          summary: 'List configured outbound webhooks',
          parameters: [agentNameHeaderParam],
          responses: {
            '200': {
              description: 'Webhook subscriptions',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      webhooks: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/WebhookSubscription' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['webhooks', 'count'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
        post: {
          tags: ['Templates & Webhooks'],
          operationId: 'createWebhook',
          summary: 'Register an outbound webhook subscription',
          parameters: [agentNameHeaderParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateWebhookInput' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Webhook created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/WebhookSubscription' },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/api/v1/webhooks/{id}': {
        delete: {
          tags: ['Templates & Webhooks'],
          operationId: 'deleteWebhook',
          summary: 'Delete an outbound webhook subscription',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Webhook deleted',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      deleted: { type: 'boolean' },
                      id: { type: 'string' },
                    },
                    required: ['deleted', 'id'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/approvals': {
        get: {
          tags: ['Governance'],
          operationId: 'listApprovals',
          summary: 'List message approval queue items',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'status',
              in: 'query',
              required: false,
              description: 'Optional status filter.',
              schema: {
                type: 'string',
                enum: ['pending', 'scheduled', 'approved', 'sending', 'sent', 'rejected', 'failed'],
              },
            },
          ],
          responses: {
            '200': {
              description: 'Approval items',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      approvals: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/ApprovalItem' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['approvals', 'count'],
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/approvals/{id}': {
        get: {
          tags: ['Governance'],
          operationId: 'getApproval',
          summary: 'Get a single approval item by ID',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Approval item details',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApprovalItem' },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/audit': {
        get: {
          tags: ['Governance'],
          operationId: 'listAuditLogs',
          summary: 'List recent audit log entries',
          parameters: [
            agentNameHeaderParam,
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 500, default: 50 },
            },
          ],
          responses: {
            '200': {
              description: 'Audit log entries',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      entries: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/AuditLogEntry' },
                      },
                      count: { type: 'integer' },
                    },
                    required: ['entries', 'count'],
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Local WhatsAgent Master API key or per-agent scoped API key configured in WhatsAgent Desktop.',
        },
      },
      responses: {
        BadRequest: {
          description: 'Validation, attachment, demo-mode, or malformed input error',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        Unauthorized: {
          description: 'Missing or invalid Bearer API key',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        Forbidden: {
          description:
            'Blocked by agent permission scope (e.g. read_only), unknown-contact policy, or disallowed origin',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        NotFound: {
          description: 'Requested resource was not found',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        TooManyRequests: {
          description: 'Hourly or daily messaging rate limit exceeded',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            message: { type: 'string' },
            issues: {
              type: 'array',
              items: { type: 'object' },
            },
          },
          required: ['error', 'message'],
        },
        AttachmentInput: {
          type: 'object',
          properties: {
            filePath: { type: 'string', minLength: 1, description: 'Local path to file to attach.' },
            filename: { type: 'string', minLength: 1, maxLength: 255 },
            mimeType: { type: 'string', minLength: 3, maxLength: 120 },
            caption: { type: 'string', maxLength: 1024 },
          },
          required: ['filePath'],
        },
        MessageAttachment: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
            filename: { type: 'string' },
            mimeType: { type: 'string' },
            sizeBytes: { type: 'integer' },
            caption: { type: 'string' },
          },
          required: ['filePath', 'filename', 'mimeType'],
        },
        SafetySettings: {
          type: 'object',
          properties: {
            requireApprovalForSingleMessages: { type: 'boolean' },
            requireApprovalForCampaigns: { type: 'boolean' },
            warnOnUnknownContacts: { type: 'boolean' },
            blockUnknownContacts: { type: 'boolean' },
            maxMessagesPerHour: { type: 'integer' },
            maxMessagesPerDay: { type: 'integer' },
            defaultMinDelayMs: { type: 'integer' },
            defaultMaxDelayMs: { type: 'integer' },
            maxAttachmentSizeMb: { type: 'integer' },
            trustedContacts: { type: 'array', items: { type: 'string' } },
            desktopNotifications: { type: 'boolean' },
            minimizeToTrayOnClose: { type: 'boolean' },
          },
        },
        RateLimitStatus: {
          type: 'object',
          properties: {
            sentLastHour: { type: 'integer' },
            sentLastDay: { type: 'integer' },
            maxPerHour: { type: 'integer' },
            maxPerDay: { type: 'integer' },
          },
          required: ['sentLastHour', 'sentLastDay', 'maxPerHour', 'maxPerDay'],
        },
        StatusResponse: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['whatsapp-web', 'demo'] },
            state: {
              type: 'string',
              enum: ['initializing', 'waiting_for_qr', 'connected', 'disconnected', 'demo_ready', 'error'],
            },
            accountName: { type: 'string' },
            phoneNumber: { type: 'string' },
            waJsLoaded: { type: 'boolean' },
            lastError: { type: 'string' },
            updatedAt: { type: 'string', format: 'date-time' },
            safety: { $ref: '#/components/schemas/SafetySettings' },
            rateLimit: { $ref: '#/components/schemas/RateLimitStatus' },
          },
          required: ['mode', 'state', 'waJsLoaded', 'updatedAt'],
        },
        AgentIdentityResponse: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['master', 'agent'] },
            agentName: { type: 'string' },
            profileId: { type: 'string' },
            scope: { type: 'string', enum: ['read_only', 'draft_only', 'trusted_auto_send'] },
            permissions: {
              type: 'object',
              properties: {
                canRead: { type: 'boolean' },
                canDraft: { type: 'boolean' },
                canAutoSend: { type: 'boolean' },
                canMutateResources: { type: 'boolean' },
              },
              required: ['canRead', 'canDraft', 'canAutoSend', 'canMutateResources'],
            },
            rateLimit: { $ref: '#/components/schemas/RateLimitStatus' },
          },
          required: ['type', 'agentName', 'scope', 'permissions', 'rateLimit'],
        },
        ChatSummary: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            phoneNumber: { type: 'string' },
            isGroup: { type: 'boolean' },
            unreadCount: { type: 'integer' },
            lastMessagePreview: { type: 'string' },
            lastMessageTimestamp: { type: 'string', format: 'date-time' },
            isKnownContact: { type: 'boolean' },
          },
          required: ['id', 'name', 'isGroup', 'unreadCount', 'isKnownContact'],
        },
        ChatMessage: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            chatId: { type: 'string' },
            fromMe: { type: 'boolean' },
            senderName: { type: 'string' },
            body: { type: 'string' },
            timestamp: { type: 'string', format: 'date-time' },
            type: { type: 'string', enum: ['text', 'image', 'document', 'audio', 'video', 'other'] },
            attachmentFilename: { type: 'string' },
          },
          required: ['id', 'chatId', 'fromMe', 'body', 'timestamp', 'type'],
        },
        IncomingMessageEvent: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            chatId: { type: 'string' },
            senderId: { type: 'string' },
            senderName: { type: 'string' },
            phoneNumber: { type: 'string' },
            body: { type: 'string' },
            timestamp: { type: 'string', format: 'date-time' },
            isGroup: { type: 'boolean' },
            type: { type: 'string', enum: ['text', 'image', 'document', 'audio', 'video', 'other'] },
          },
          required: ['id', 'chatId', 'senderId', 'senderName', 'body', 'timestamp', 'isGroup', 'type'],
        },
        SimulateIncomingInput: {
          type: 'object',
          properties: {
            sender: { type: 'string', minLength: 1 },
            body: { type: 'string', minLength: 1, maxLength: 4096 },
          },
          required: ['sender', 'body'],
        },
        ContactInfo: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            pushName: { type: 'string' },
            phoneNumber: { type: 'string' },
            isMyContact: { type: 'boolean' },
            hasExistingChat: { type: 'boolean' },
          },
          required: ['id', 'name', 'phoneNumber', 'isMyContact', 'hasExistingChat'],
        },
        QueueMessageInput: {
          type: 'object',
          properties: {
            recipient: {
              type: 'string',
              minLength: 1,
              description: 'Phone number (E.164 or digits), contact name, or WhatsApp chatId.',
            },
            recipientName: {
              type: 'string',
              minLength: 1,
              maxLength: 120,
              description: 'Optional display name for the approval queue.',
            },
            message: {
              type: 'string',
              minLength: 1,
              maxLength: 4096,
              description: 'Text message body to send.',
            },
            attachments: {
              type: 'array',
              maxItems: 5,
              items: { $ref: '#/components/schemas/AttachmentInput' },
              description: 'Optional local file attachments (up to 5 files).',
            },
            scheduledFor: {
              type: 'string',
              format: 'date-time',
              description: 'Optional ISO-8601 timestamp to schedule delivery.',
            },
            agentName: {
              type: 'string',
              minLength: 1,
              maxLength: 80,
              description: 'Calling agent name (used with master key if X-Agent-Name header is not set).',
            },
          },
          required: ['recipient', 'message'],
        },
        ApprovalItem: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['single_message', 'campaign_message'] },
            campaignId: { type: 'string' },
            agentName: { type: 'string' },
            recipientId: { type: 'string' },
            recipientName: { type: 'string' },
            recipientPhone: { type: 'string' },
            message: { type: 'string' },
            attachments: {
              type: 'array',
              items: { $ref: '#/components/schemas/MessageAttachment' },
            },
            scheduledFor: { type: 'string', format: 'date-time' },
            isKnownContact: { type: 'boolean' },
            warnings: { type: 'array', items: { type: 'string' } },
            status: {
              type: 'string',
              enum: ['pending', 'scheduled', 'approved', 'sending', 'sent', 'rejected', 'failed'],
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            sentAt: { type: 'string', format: 'date-time' },
            error: { type: 'string' },
            whatsappMessageId: { type: 'string' },
          },
          required: [
            'id',
            'type',
            'agentName',
            'recipientId',
            'recipientName',
            'message',
            'isKnownContact',
            'warnings',
            'status',
            'createdAt',
            'updatedAt',
          ],
        },
        ApprovalItemResponse: {
          allOf: [
            { $ref: '#/components/schemas/ApprovalItem' },
            {
              type: 'object',
              properties: {
                requiresHumanApproval: { type: 'boolean' },
              },
              required: ['requiresHumanApproval'],
            },
          ],
        },
        CampaignRecipientInput: {
          type: 'object',
          properties: {
            recipientId: { type: 'string', description: 'WhatsApp chatId (required if phoneNumber omitted).' },
            phoneNumber: { type: 'string', description: 'Phone number (required if recipientId omitted).' },
            name: { type: 'string', minLength: 1, maxLength: 120 },
            variables: {
              type: 'object',
              additionalProperties: { type: 'string' },
              description: 'Template placeholder values for {{key}} substitution.',
            },
          },
          required: ['name'],
        },
        CreateCampaignInput: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 140 },
            template: {
              type: 'string',
              minLength: 1,
              maxLength: 4096,
              description: 'Message template with optional {{name}} and {{variable}} placeholders.',
            },
            recipients: {
              type: 'array',
              minItems: 1,
              maxItems: 250,
              items: { $ref: '#/components/schemas/CampaignRecipientInput' },
            },
            attachments: {
              type: 'array',
              maxItems: 5,
              items: { $ref: '#/components/schemas/AttachmentInput' },
            },
            scheduledFor: {
              type: 'string',
              format: 'date-time',
              description: 'Optional ISO-8601 timestamp to schedule campaign start.',
            },
            minDelayMs: { type: 'integer', minimum: 200, maximum: 120000 },
            maxDelayMs: { type: 'integer', minimum: 200, maximum: 300000 },
            agentName: { type: 'string', minLength: 1, maxLength: 80 },
          },
          required: ['name', 'template', 'recipients'],
        },
        CampaignRecipient: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            approvalId: { type: 'string' },
            recipientId: { type: 'string' },
            name: { type: 'string' },
            phoneNumber: { type: 'string' },
            renderedMessage: { type: 'string' },
            isKnownContact: { type: 'boolean' },
            warnings: { type: 'array', items: { type: 'string' } },
            status: {
              type: 'string',
              enum: ['pending', 'scheduled', 'approved', 'sending', 'sent', 'rejected', 'failed'],
            },
            sentAt: { type: 'string', format: 'date-time' },
            error: { type: 'string' },
          },
          required: ['id', 'approvalId', 'recipientId', 'name', 'renderedMessage', 'isKnownContact', 'warnings', 'status'],
        },
        Campaign: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            agentName: { type: 'string' },
            template: { type: 'string' },
            attachments: {
              type: 'array',
              items: { $ref: '#/components/schemas/MessageAttachment' },
            },
            scheduledFor: { type: 'string', format: 'date-time' },
            status: {
              type: 'string',
              enum: ['pending_approval', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'failed'],
            },
            recipients: {
              type: 'array',
              items: { $ref: '#/components/schemas/CampaignRecipient' },
            },
            minDelayMs: { type: 'integer' },
            maxDelayMs: { type: 'integer' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            completedAt: { type: 'string', format: 'date-time' },
            stats: {
              type: 'object',
              properties: {
                total: { type: 'integer' },
                pending: { type: 'integer' },
                scheduled: { type: 'integer' },
                approved: { type: 'integer' },
                sent: { type: 'integer' },
                failed: { type: 'integer' },
                rejected: { type: 'integer' },
              },
              required: ['total', 'pending', 'scheduled', 'approved', 'sent', 'failed', 'rejected'],
            },
          },
          required: ['id', 'name', 'agentName', 'template', 'status', 'recipients', 'minDelayMs', 'maxDelayMs', 'createdAt', 'updatedAt', 'stats'],
        },
        CampaignResponse: {
          allOf: [
            { $ref: '#/components/schemas/Campaign' },
            {
              type: 'object',
              properties: {
                requiresHumanApproval: { type: 'boolean' },
              },
              required: ['requiresHumanApproval'],
            },
          ],
        },
        MessageTemplate: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            body: { type: 'string' },
            variables: { type: 'array', items: { type: 'string' } },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'name', 'body', 'variables', 'createdAt', 'updatedAt'],
        },
        CreateTemplateInput: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            description: { type: 'string', maxLength: 300 },
            body: { type: 'string', minLength: 1, maxLength: 4096 },
          },
          required: ['name', 'body'],
        },
        WebhookSubscription: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            url: { type: 'string', format: 'uri' },
            events: {
              type: 'array',
              items: {
                type: 'string',
                enum: [
                  'message.received',
                  'approval.created',
                  'approval.updated',
                  'campaign.updated',
                  'connection.changed',
                ],
              },
            },
            secret: { type: 'string' },
            enabled: { type: 'boolean' },
            createdAt: { type: 'string', format: 'date-time' },
            lastTriggeredAt: { type: 'string', format: 'date-time' },
            lastStatus: { type: 'integer' },
            lastError: { type: 'string' },
            deliveryCount: { type: 'integer' },
          },
          required: ['id', 'name', 'url', 'events', 'enabled', 'createdAt', 'deliveryCount'],
        },
        CreateWebhookInput: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100 },
            url: { type: 'string', format: 'uri' },
            events: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'string',
                enum: [
                  'message.received',
                  'approval.created',
                  'approval.updated',
                  'campaign.updated',
                  'connection.changed',
                ],
              },
            },
            secret: { type: 'string', minLength: 8, maxLength: 256 },
            enabled: { type: 'boolean', default: true },
          },
          required: ['name', 'url', 'events'],
        },
        AuditLogEntry: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            timestamp: { type: 'string', format: 'date-time' },
            agentName: { type: 'string' },
            action: { type: 'string' },
            summary: { type: 'string' },
            details: { type: 'object', additionalProperties: true },
            status: { type: 'string', enum: ['ok', 'warning', 'error'] },
          },
          required: ['id', 'timestamp', 'agentName', 'action', 'summary', 'status'],
        },
      },
    },
  };
}
