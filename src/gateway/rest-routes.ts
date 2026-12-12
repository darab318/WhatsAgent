import { Router, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import type { AuthPrincipal, IWhatsAgentService } from '../shared/service-interface';
import {
  CreateCampaignInputSchema,
  CreateTemplateInputSchema,
  CreateWebhookInputSchema,
  GetMessagesInputSchema,
  IsoDateTimeStringSchema,
  ListChatsInputSchema,
  QueueMessageInputSchema,
  SearchContactsInputSchema,
  SimulateIncomingInputSchema,
} from '../shared/schemas';
import type { ApprovalStatus } from '../shared/types';

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'scheduled',
  'approved',
  'sending',
  'sent',
  'rejected',
  'failed',
]);

function getFirstQueryString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function getParamString(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

function parseOptionalInt(value: unknown, fieldName: string): number | undefined {
  const raw = getFirstQueryString(value);
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw createHttpError(400, 'ValidationError', `Query parameter "${fieldName}" must be an integer`);
  }
  return parsed;
}

function getPrincipal(res: Response): AuthPrincipal | undefined {
  return (res.locals as { principal?: AuthPrincipal } | undefined)?.principal;
}

function resolveAgentName(req: Request, res: Response, fallback = 'rest-agent'): string {
  const principal = getPrincipal(res);
  if (principal && principal.type === 'agent' && principal.agentName.trim()) {
    return principal.agentName.trim().slice(0, 80);
  }

  const headerVal = req.header('x-agent-name')?.trim();
  if (headerVal) return headerVal.slice(0, 80);

  if (
    req.body &&
    typeof req.body === 'object' &&
    typeof (req.body as Record<string, unknown>).agentName === 'string'
  ) {
    const bodyName = ((req.body as Record<string, unknown>).agentName as string).trim();
    if (bodyName) return bodyName.slice(0, 80);
  }

  const queryVal = getFirstQueryString(req.query.agentName)?.trim();
  if (queryVal) return queryVal.slice(0, 80);

  return fallback;
}

function assertNotReadOnly(res: Response, actionDescription: string): void {
  const principal = getPrincipal(res);
  if (principal?.scope === 'read_only') {
    throw createHttpError(
      403,
      'PermissionDenied',
      `Permission denied: agent "${principal.agentName}" has "read_only" scope and cannot ${actionDescription}.`,
    );
  }
}

interface HttpErrorLike extends Error {
  statusCode?: number;
  code?: string;
}

function createHttpError(statusCode: number, code: string, message: string): HttpErrorLike {
  const err = new Error(message) as HttpErrorLike;
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'ValidationError',
      message: err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '),
      issues: err.issues,
    });
    return;
  }

  const errorObj = err as HttpErrorLike | undefined;
  const message = errorObj instanceof Error ? errorObj.message : 'Unexpected server error';
  const code = errorObj?.code;
  const explicitStatus = errorObj?.statusCode;

  if (explicitStatus === 400) {
    res.status(400).json({ error: code ?? 'BadRequest', message });
    return;
  }

  if (
    /attachment|file size|exceeds.*mb|max.*attachment|not a file|does not exist|invalid.*schedule|scheduledFor/i.test(
      message,
    )
  ) {
    res.status(400).json({ error: code ?? 'BadRequest', message });
    return;
  }

  if (/only.*demo mode|demo mode only|requires demo mode/i.test(message)) {
    res.status(400).json({ error: 'DemoModeRequired', message });
    return;
  }

  if (
    explicitStatus === 429 ||
    code === 'RATE_LIMIT_EXCEEDED' ||
    code === 'RATE_LIMIT' ||
    /rate.?limit|per hour|per day|too many messages|quota exceeded/i.test(message)
  ) {
    res.status(429).json({ error: 'RateLimitExceeded', message });
    return;
  }

  if (
    code === 'PermissionDenied' ||
    code === 'PERMISSION_DENIED' ||
    /permission denied|read_only|read-only|not permitted|insufficient.*scope/i.test(message)
  ) {
    res.status(403).json({ error: 'PermissionDenied', message });
    return;
  }

  if (
    explicitStatus === 403 ||
    code === 'UNKNOWN_CONTACT_BLOCKED' ||
    /unknown contact|blocked by safety|not in your contacts/i.test(message)
  ) {
    res.status(403).json({ error: 'UnknownContactBlocked', message });
    return;
  }

  if (explicitStatus === 404 || code === 'NOT_FOUND' || /not found/i.test(message)) {
    res.status(404).json({ error: 'NotFound', message });
    return;
  }

  res.status(500).json({ error: 'InternalError', message });
}

export function createRestRouter(service: IWhatsAgentService): Router {
  const router = Router();

  router.get('/status', async (_req: Request, res: Response) => {
    try {
      const [status, snapshot] = await Promise.all([
        service.getStatus(),
        service.getSnapshot(),
      ]);
      res.status(200).json({
        ...snapshot.bridge,
        ...status,
        safety: snapshot.settings,
        rateLimit: snapshot.rateLimit,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/agents/me', async (req: Request, res: Response) => {
    try {
      const principal = getPrincipal(res) ?? {
        type: 'master' as const,
        agentName: 'master',
        scope: 'draft_only' as const,
      };
      const snapshot = await service.getSnapshot();
      const agentName =
        principal.type === 'agent'
          ? principal.agentName
          : req.header('x-agent-name')?.trim() || principal.agentName;

      res.status(200).json({
        type: principal.type,
        agentName,
        ...(principal.profileId ? { profileId: principal.profileId } : {}),
        scope: principal.scope,
        permissions: {
          canRead: true,
          canDraft: principal.scope !== 'read_only',
          canAutoSend: principal.scope === 'trusted_auto_send',
          canMutateResources: principal.scope !== 'read_only',
        },
        rateLimit: snapshot.rateLimit,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/chats', async (req: Request, res: Response) => {
    try {
      const limit = parseOptionalInt(req.query.limit, 'limit');
      const parsed = ListChatsInputSchema.parse({
        ...(limit !== undefined ? { limit } : {}),
        agentName: resolveAgentName(req, res),
      });
      const chats = await service.listChats(parsed);
      res.status(200).json({ chats, count: chats.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/chats/:chatId/messages', async (req: Request, res: Response) => {
    try {
      const chatId = getParamString(req.params.chatId);
      const limit = parseOptionalInt(req.query.limit, 'limit');
      const parsed = GetMessagesInputSchema.parse({
        chatId,
        ...(limit !== undefined ? { limit } : {}),
        agentName: resolveAgentName(req, res),
      });
      const messages = await service.getMessages(parsed);
      res.status(200).json({ chatId: parsed.chatId, messages, count: messages.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/contacts/search', async (req: Request, res: Response) => {
    try {
      const query = getFirstQueryString(req.query.q) ?? getFirstQueryString(req.query.query) ?? '';
      const limit = parseOptionalInt(req.query.limit, 'limit');
      const parsed = SearchContactsInputSchema.parse({
        query,
        ...(limit !== undefined ? { limit } : {}),
        agentName: resolveAgentName(req, res),
      });
      const contacts = await service.searchContacts(parsed);
      res.status(200).json({ query: parsed.query, contacts, count: contacts.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/messages/incoming', (req: Request, res: Response) => {
    try {
      const limit = parseOptionalInt(req.query.limit, 'limit') ?? 30;
      if (limit < 1 || limit > 500) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Query parameter "limit" must be between 1 and 500',
        });
        return;
      }

      const sinceRaw = getFirstQueryString(req.query.since)?.trim();
      const since = sinceRaw ? IsoDateTimeStringSchema.parse(sinceRaw) : undefined;
      const messages = service.listIncomingMessages(limit, since);
      res.status(200).json({ messages, count: messages.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/messages/simulate-incoming', async (req: Request, res: Response) => {
    try {
      if (service.getBridgeMode() !== 'demo') {
        res.status(400).json({
          error: 'DemoModeRequired',
          message: 'Simulating incoming messages is only allowed in demo mode.',
        });
        return;
      }
      const parsed = SimulateIncomingInputSchema.parse(req.body ?? {});
      const incoming = await service.simulateIncomingMessage(parsed);
      res.status(201).json(incoming);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/messages/send', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'send or queue messages');
      const principal = getPrincipal(res);
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const parsed = QueueMessageInputSchema.parse({
        ...body,
        agentName: resolveAgentName(req, res),
        agentScope: principal?.scope,
      });
      const approval = await service.queueMessage(parsed);
      const requiresHumanApproval = approval.status === 'pending';
      const statusCode =
        approval.status === 'pending' || approval.status === 'scheduled' ? 202 : 200;
      res.status(statusCode).json({
        ...approval,
        requiresHumanApproval,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/campaigns', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'create campaigns');
      const principal = getPrincipal(res);
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const parsed = CreateCampaignInputSchema.parse({
        ...body,
        agentName: resolveAgentName(req, res),
        agentScope: principal?.scope,
      });
      const campaign = await service.createCampaign(parsed);
      const requiresHumanApproval = campaign.status === 'pending_approval';
      const statusCode =
        campaign.status === 'pending_approval' || campaign.status === 'scheduled' ? 202 : 201;
      res.status(statusCode).json({
        ...campaign,
        requiresHumanApproval,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/campaigns', (_req: Request, res: Response) => {
    try {
      const campaigns = service.listCampaigns();
      res.status(200).json({ campaigns, count: campaigns.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/campaigns/:id', (req: Request, res: Response) => {
    try {
      const id = getParamString(req.params.id);
      const campaign = service.listCampaigns().find((c) => c.id === id);
      if (!campaign) {
        res.status(404).json({ error: 'NotFound', message: `Campaign "${id}" not found` });
        return;
      }
      res.status(200).json(campaign);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/approvals', (req: Request, res: Response) => {
    try {
      const statusFilter = getFirstQueryString(req.query.status)?.trim();
      let approvals = service.listApprovals();
      if (statusFilter) {
        if (!VALID_APPROVAL_STATUSES.has(statusFilter as ApprovalStatus)) {
          res.status(400).json({
            error: 'ValidationError',
            message: `Invalid status filter "${statusFilter}". Expected one of: ${Array.from(VALID_APPROVAL_STATUSES).join(', ')}`,
          });
          return;
        }
        approvals = approvals.filter((item) => item.status === statusFilter);
      }
      res.status(200).json({ approvals, count: approvals.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/approvals/:id', (req: Request, res: Response) => {
    try {
      const id = getParamString(req.params.id);
      const approval = service.listApprovals().find((item) => item.id === id);
      if (!approval) {
        res.status(404).json({ error: 'NotFound', message: `Approval item "${id}" not found` });
        return;
      }
      res.status(200).json(approval);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/templates', (_req: Request, res: Response) => {
    try {
      const templates = service.listTemplates();
      res.status(200).json({ templates, count: templates.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/templates', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'create templates');
      const parsed = CreateTemplateInputSchema.parse(req.body ?? {});
      const template = await service.createTemplate(parsed, resolveAgentName(req, res));
      res.status(201).json(template);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.delete('/templates/:id', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'delete templates');
      const id = getParamString(req.params.id);
      await service.deleteTemplate(id, resolveAgentName(req, res));
      res.status(200).json({ deleted: true, id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/webhooks', (_req: Request, res: Response) => {
    try {
      const webhooks = service.listWebhooks();
      res.status(200).json({ webhooks, count: webhooks.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/webhooks', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'create webhooks');
      const parsed = CreateWebhookInputSchema.parse(req.body ?? {});
      const webhook = await service.createWebhook(parsed, resolveAgentName(req, res));
      res.status(201).json(webhook);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.delete('/webhooks/:id', async (req: Request, res: Response) => {
    try {
      assertNotReadOnly(res, 'delete webhooks');
      const id = getParamString(req.params.id);
      await service.deleteWebhook(id, resolveAgentName(req, res));
      res.status(200).json({ deleted: true, id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/events', (req: Request, res: Response) => {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    const unsubscribe = service.onRealtimeEvent((event) => {
      if (res.writableEnded) return;
      res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 20_000);
    heartbeat.unref?.();

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(heartbeat);
      unsubscribe();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  router.get('/audit', (req: Request, res: Response) => {
    try {
      const limit = parseOptionalInt(req.query.limit, 'limit') ?? 50;
      if (limit < 1 || limit > 500) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Query parameter "limit" must be between 1 and 500',
        });
        return;
      }
      const entries = service.listAuditLogs(limit);
      res.status(200).json({ entries, count: entries.length });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  return router;
}
