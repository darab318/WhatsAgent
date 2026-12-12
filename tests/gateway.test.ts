import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WhatsAgentRestClient } from '../src/cli/client';
import { AppStore, DemoWhatsAppBridge, WhatsAgentService } from '../src/core';
import { GatewayServer, generateAgentConfigs } from '../src/gateway';
import type { GatewayConfig } from '../src/shared/types';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

describe('GatewayServer — Phase 2 Security, REST API, SSE, MCP Streamable HTTP & Agent Configs', () => {
  let store: AppStore;
  let service: WhatsAgentService;
  let server: GatewayServer;
  let gatewayConfig: GatewayConfig;
  let baseUrl: string;
  let apiKey: string;
  let tempDir: string;
  let samplePdfPath: string;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsagent-gw-test-'));
    samplePdfPath = path.join(tempDir, 'trip-itinerary.pdf');
    fs.writeFileSync(samplePdfPath, Buffer.from('%PDF-1.4\n%Trip Itinerary\n'));

    store = new AppStore(':memory:');
    apiKey = store.getApiKey();
    const demoBridge = new DemoWhatsAppBridge();

    service = new WhatsAgentService({
      store,
      liveBridge: demoBridge,
      demoBridge,
      initialMode: 'demo',
    });

    server = new GatewayServer({
      service,
      host: '127.0.0.1',
      port: 0,
      apiKey,
    });

    gatewayConfig = await server.start();
    baseUrl = gatewayConfig.baseUrl;
  });

  afterAll(async () => {
    await server.stop();
    service.dispose();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  async function mcpRpc(
    method: string,
    params: Record<string, unknown> = {},
    options?: { id?: number; token?: string | null; agentName?: string },
  ): Promise<{ status: number; body: JsonRpcResponse }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const token = options?.token === undefined ? apiKey : options.token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (options?.agentName) {
      headers['X-Agent-Name'] = options.agentName;
    }

    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: options?.id ?? 1,
        method,
        params,
      }),
    });

    const body = (await res.json()) as JsonRpcResponse;
    return { status: res.status, body };
  }

  const authHeaders = (agentName?: string, tokenOverride?: string): Record<string, string> => ({
    Authorization: `Bearer ${tokenOverride ?? apiKey}`,
    'Content-Type': 'application/json',
    ...(agentName ? { 'X-Agent-Name': agentName } : {}),
  });

  describe('Security & Localhost Hardening', () => {
    it('binds to 127.0.0.1 on an ephemeral port and updates service gateway config', () => {
      expect(gatewayConfig.host).toBe('127.0.0.1');
      expect(gatewayConfig.port).toBeGreaterThan(0);
      expect(gatewayConfig.running).toBe(true);
      expect(service.getGatewayConfig().baseUrl).toBe(baseUrl);
    });

    it('serves unauthenticated /health, /openapi.json (v0.2.0 with Phase 2 paths), and /skill.md without leaking API keys', async () => {
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { ok: boolean; service: string };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.service).toBe('whatsagent-gateway');

      const openApiRes = await fetch(`${baseUrl}/openapi.json`);
      expect(openApiRes.status).toBe(200);
      const spec = (await openApiRes.json()) as {
        openapi: string;
        info: { version: string };
        servers: Array<{ url: string }>;
        paths: Record<string, unknown>;
      };
      expect(spec.openapi).toBe('3.1.0');
      expect(spec.info.version).toBe('0.2.0');
      expect(spec.servers[0].url).toBe(baseUrl);
      expect(spec.paths['/api/v1/messages/send']).toBeDefined();
      expect(spec.paths['/api/v1/campaigns']).toBeDefined();
      expect(spec.paths['/api/v1/agents/me']).toBeDefined();
      expect(spec.paths['/api/v1/messages/incoming']).toBeDefined();
      expect(spec.paths['/api/v1/templates']).toBeDefined();
      expect(spec.paths['/api/v1/webhooks']).toBeDefined();
      expect(spec.paths['/api/v1/events']).toBeDefined();

      const skillRes = await fetch(`${baseUrl}/skill.md`);
      expect(skillRes.status).toBe(200);
      expect(skillRes.headers.get('content-type')).toContain('text/markdown');
      const skillText = await skillRes.text();
      expect(skillText).toContain('WhatsAgent Skill Guide');
      expect(skillText).toContain('whatsapp_create_campaign');
      expect(skillText).toContain('whatsapp_get_agent_permissions');
      expect(skillText).toContain(`${baseUrl}/mcp`);
      expect(skillText).not.toContain(apiKey);
    });

    it('returns 401 when Bearer token is missing or wrong on /api/v1/status and /mcp', async () => {
      const noAuthRest = await fetch(`${baseUrl}/api/v1/status`);
      expect(noAuthRest.status).toBe(401);

      const wrongAuthRest = await fetch(`${baseUrl}/api/v1/status`, {
        headers: { Authorization: 'Bearer wrong-secret-token' },
      });
      expect(wrongAuthRest.status).toBe(401);

      const noAuthMcp = await mcpRpc('initialize', {}, { token: null });
      expect(noAuthMcp.status).toBe(401);

      const wrongAuthMcp = await mcpRpc('initialize', {}, { token: 'definitely-wrong-key' });
      expect(wrongAuthMcp.status).toBe(401);
    });

    it('returns 403 when browser sends non-localhost Origin or DNS-rebound Host header', async () => {
      const evilOriginRes = await fetch(`${baseUrl}/api/v1/status`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Origin: 'https://evil.example',
        },
      });
      expect(evilOriginRes.status).toBe(403);
      const evilJson = (await evilOriginRes.json()) as { error: string };
      expect(evilJson.error).toBe('ForbiddenOrigin');

      const localOriginRes = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      expect(localOriginRes.status).toBe(200);
      expect(localOriginRes.headers.get('access-control-allow-origin')).toBe(
        'http://localhost:5173',
      );

      const rebindStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: gatewayConfig.port,
            path: '/health',
            method: 'GET',
            headers: { Host: 'evil.example' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(rebindStatus).toBe(403);
    });
  });

  describe('Universal REST API (/api/v1/*) & Phase 2 Endpoints', () => {
    it('serves status, chats, messages, contact search, templates, webhooks, and incoming messages', async () => {
      const statusRes = await fetch(`${baseUrl}/api/v1/status`, {
        headers: authHeaders('qa-status-agent'),
      });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        mode: string;
        state: string;
        safety: { requireApprovalForSingleMessages: boolean };
        rateLimit: { maxPerHour: number };
      };
      expect(statusJson.mode).toBe('demo');
      expect(statusJson.state).toBe('demo_ready');
      expect(statusJson.safety.requireApprovalForSingleMessages).toBe(true);
      expect(statusJson.rateLimit.maxPerHour).toBeGreaterThan(0);

      const chatsRes = await fetch(`${baseUrl}/api/v1/chats?limit=10`, {
        headers: authHeaders('qa-chats-agent'),
      });
      expect(chatsRes.status).toBe(200);
      const chatsJson = (await chatsRes.json()) as {
        chats: Array<{ id: string; name: string }>;
        count: number;
      };
      expect(chatsJson.count).toBeGreaterThanOrEqual(6);

      const firstChatId = chatsJson.chats[0].id;
      const msgsRes = await fetch(
        `${baseUrl}/api/v1/chats/${encodeURIComponent(firstChatId)}/messages?limit=5`,
        { headers: authHeaders('qa-msgs-agent') },
      );
      expect(msgsRes.status).toBe(200);
      const msgsJson = (await msgsRes.json()) as { messages: unknown[]; count: number };
      expect(msgsJson.count).toBeGreaterThan(0);

      const searchRes = await fetch(`${baseUrl}/api/v1/contacts/search?q=Sarah`, {
        headers: authHeaders('qa-search-agent'),
      });
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as {
        contacts: Array<{ id: string; name: string }>;
        count: number;
      };
      expect(searchJson.count).toBe(1);
      expect(searchJson.contacts[0].name).toBe('Sarah Jenkins');

      // Templates CRUD via REST
      const listTplRes = await fetch(`${baseUrl}/api/v1/templates`, {
        headers: authHeaders('qa-tpl-agent'),
      });
      expect(listTplRes.status).toBe(200);
      const listTplJson = (await listTplRes.json()) as { templates: unknown[]; count: number };
      expect(listTplJson.count).toBe(3);

      const createTplRes = await fetch(`${baseUrl}/api/v1/templates`, {
        method: 'POST',
        headers: authHeaders('qa-tpl-agent'),
        body: JSON.stringify({
          name: 'REST Coach Pickup',
          body: 'Hi {{name}}, coach arrives at {{gate}} at {{time}}.',
        }),
      });
      expect(createTplRes.status).toBe(201);
      const createdTpl = (await createTplRes.json()) as { id: string; variables: string[] };
      expect(createdTpl.variables).toEqual(['name', 'gate', 'time']);

      const delTplRes = await fetch(`${baseUrl}/api/v1/templates/${createdTpl.id}`, {
        method: 'DELETE',
        headers: authHeaders('qa-tpl-agent'),
      });
      expect(delTplRes.status).toBe(200);

      // Webhooks CRUD via REST
      const createHookRes = await fetch(`${baseUrl}/api/v1/webhooks`, {
        method: 'POST',
        headers: authHeaders('qa-hook-agent'),
        body: JSON.stringify({
          name: 'REST Hook',
          url: 'http://127.0.0.1:49999/noop',
          events: ['message.received'],
          secret: '12345678secret',
          enabled: false,
        }),
      });
      expect(createHookRes.status).toBe(201);
      const createdHook = (await createHookRes.json()) as { id: string };

      const listHooksRes = await fetch(`${baseUrl}/api/v1/webhooks`, {
        headers: authHeaders('qa-hook-agent'),
      });
      expect(listHooksRes.status).toBe(200);
      const hooksJson = (await listHooksRes.json()) as {
        webhooks: Array<{ id: string }>;
        count: number;
      };
      expect(hooksJson.webhooks.some((w) => w.id === createdHook.id)).toBe(true);

      const delHookRes = await fetch(`${baseUrl}/api/v1/webhooks/${createdHook.id}`, {
        method: 'DELETE',
        headers: authHeaders('qa-hook-agent'),
      });
      expect(delHookRes.status).toBe(200);

      // Incoming messages polling via REST
      const simRes = await fetch(`${baseUrl}/api/v1/messages/simulate-incoming`, {
        method: 'POST',
        headers: authHeaders('qa-incoming-agent'),
        body: JSON.stringify({
          sender: 'David Chen',
          body: 'Maya is excited for skating!',
        }),
      });
      expect(simRes.status).toBe(201);

      const incRes = await fetch(`${baseUrl}/api/v1/messages/incoming?limit=10`, {
        headers: authHeaders('qa-incoming-agent'),
      });
      expect(incRes.status).toBe(200);
      const incJson = (await incRes.json()) as {
        messages: Array<{ senderName: string; body: string }>;
        count: number;
      };
      expect(incJson.count).toBeGreaterThanOrEqual(1);
      expect(incJson.messages[0].senderName).toBe('David Chen');
      expect(incJson.messages[0].body).toBe('Maya is excited for skating!');
    });

    it('queues single messages and bulk campaigns via REST and records X-Agent-Name in approvals and audit logs', async () => {
      const sendRes = await fetch(`${baseUrl}/api/v1/messages/send`, {
        method: 'POST',
        headers: authHeaders('qa-rest-sender'),
        body: JSON.stringify({
          recipient: 'Sarah Jenkins',
          message: 'Hi Sarah, confirming 8:30 AM volunteer arrival.',
        }),
      });
      expect(sendRes.status).toBe(202);
      const sendJson = (await sendRes.json()) as {
        id: string;
        status: string;
        requiresHumanApproval: boolean;
        agentName: string;
      };
      expect(sendJson.status).toBe('pending');
      expect(sendJson.requiresHumanApproval).toBe(true);
      expect(sendJson.agentName).toBe('qa-rest-sender');

      const campaignRes = await fetch(`${baseUrl}/api/v1/campaigns`, {
        method: 'POST',
        headers: authHeaders('qa-campaign-planner'),
        body: JSON.stringify({
          name: 'REST Ice Skating Reminders',
          template: 'Hi {{name}}, please pack skates for {{student}}!',
          recipients: [
            {
              recipientId: '447700900222@c.us',
              name: 'David Chen',
              variables: { student: 'Maya' },
            },
            {
              phoneNumber: '+447700900333',
              name: 'Priya Patel',
              variables: { student: 'Aarav' },
            },
          ],
        }),
      });
      expect(campaignRes.status).toBe(202);
      const campaignJson = (await campaignRes.json()) as {
        id: string;
        status: string;
        requiresHumanApproval: boolean;
        agentName: string;
        recipients: Array<{ renderedMessage: string }>;
      };
      expect(campaignJson.status).toBe('pending_approval');
      expect(campaignJson.requiresHumanApproval).toBe(true);
      expect(campaignJson.agentName).toBe('qa-campaign-planner');
      expect(campaignJson.recipients[0].renderedMessage).toBe(
        'Hi David Chen, please pack skates for Maya!',
      );

      const approvalsRes = await fetch(`${baseUrl}/api/v1/approvals?status=pending`, {
        headers: authHeaders(),
      });
      expect(approvalsRes.status).toBe(200);
      const approvalsJson = (await approvalsRes.json()) as {
        approvals: Array<{ id: string; agentName: string }>;
        count: number;
      };
      expect(approvalsJson.count).toBeGreaterThanOrEqual(3);
      expect(approvalsJson.approvals.some((a) => a.id === sendJson.id)).toBe(true);

      const auditRes = await fetch(`${baseUrl}/api/v1/audit?limit=30`, {
        headers: authHeaders(),
      });
      expect(auditRes.status).toBe(200);
      const auditJson = (await auditRes.json()) as {
        entries: Array<{ action: string; agentName: string }>;
        count: number;
      };
      expect(
        auditJson.entries.some(
          (e) => e.action === 'queue_message' && e.agentName === 'qa-rest-sender',
        ),
      ).toBe(true);
      expect(
        auditJson.entries.some(
          (e) => e.action === 'create_campaign' && e.agentName === 'qa-campaign-planner',
        ),
      ).toBe(true);

      const singleCampaignRes = await fetch(`${baseUrl}/api/v1/campaigns/${campaignJson.id}`, {
        headers: authHeaders(),
      });
      expect(singleCampaignRes.status).toBe(200);

      const missingCampaignRes = await fetch(`${baseUrl}/api/v1/campaigns/cmp_nonexistent`, {
        headers: authHeaders(),
      });
      expect(missingCampaignRes.status).toBe(404);

      const badBodyRes = await fetch(`${baseUrl}/api/v1/messages/send`, {
        method: 'POST',
        headers: authHeaders('qa-validator'),
        body: '{ invalid json',
      });
      expect(badBodyRes.status).toBe(400);

      const client = new WhatsAgentRestClient({
        baseUrl,
        apiKey,
        agentName: 'whatsagent-cli-test',
      });
      const cliStatus = await client.requestJson<{ state: string }>('GET', '/api/v1/status');
      expect(cliStatus.state).toBe('demo_ready');
    });
  });

  describe('Real-Time Server-Sent Events (GET /api/v1/events)', () => {
    it('streams live message.received events over SSE when incoming messages arrive', async () => {
      const controller = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/v1/events`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });

      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
      expect(sseRes.body).toBeTruthy();

      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      try {
        // Read initial ': connected\n\n' comment
        const firstChunk = await reader.read();
        buffer += decoder.decode(firstChunk.value, { stream: true });
        expect(buffer).toContain(': connected');

        // Trigger incoming message via REST
        const simRes = await fetch(`${baseUrl}/api/v1/messages/simulate-incoming`, {
          method: 'POST',
          headers: authHeaders('sse-tester'),
          body: JSON.stringify({
            sender: 'Priya Patel',
            body: 'SSE live test reply from Priya!',
          }),
        });
        expect(simRes.status).toBe(201);

        // Read SSE frames until we receive event: message.received
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline && !buffer.includes('SSE live test reply from Priya!')) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
        }

        expect(buffer).toContain('event: message.received');
        expect(buffer).toContain('SSE live test reply from Priya!');
      } finally {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
    });
  });

  describe('MCP Streamable HTTP Endpoint (POST /mcp)', () => {
    it('completes JSON-RPC initialize and exposes all 12 whatsapp_* tools in tools/list', async () => {
      const initRes = await mcpRpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'qa-mcp-client', version: '1.0.0' },
      });

      expect(initRes.status).toBe(200);
      expect(initRes.body.error).toBeUndefined();
      expect((initRes.body.result?.serverInfo as { name?: string })?.name).toBe('whatsagent');

      const listRes = await mcpRpc('tools/list', {}, { id: 2 });
      expect(listRes.status).toBe(200);
      expect(listRes.body.error).toBeUndefined();

      const tools = (listRes.body.result?.tools as Array<{ name: string }>) ?? [];
      const toolNames = tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'whatsapp_create_campaign',
        'whatsapp_create_template',
        'whatsapp_get_agent_permissions',
        'whatsapp_get_incoming_messages',
        'whatsapp_get_messages',
        'whatsapp_get_status',
        'whatsapp_list_approvals',
        'whatsapp_list_campaigns',
        'whatsapp_list_chats',
        'whatsapp_list_templates',
        'whatsapp_search_contacts',
        'whatsapp_send_message',
      ]);
    });

    it('executes Phase 2 tools/call: incoming messages, templates, permissions, attachments & scheduling', async () => {
      // 1. whatsapp_get_agent_permissions
      const permsCall = await mcpRpc(
        'tools/call',
        { name: 'whatsapp_get_agent_permissions', arguments: {} },
        { id: 20, agentName: 'claude-code-mcp' },
      );
      expect(permsCall.status).toBe(200);
      const permsData = JSON.parse(
        (permsCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as { type: string; scope: string; permissions: { canRead: boolean; canDraft: boolean } };
      expect(permsData.type).toBe('master');
      expect(permsData.scope).toBe('trusted_auto_send');
      expect(permsData.permissions.canRead).toBe(true);
      expect(permsData.permissions.canDraft).toBe(true);

      // 2. whatsapp_get_incoming_messages
      const incCall = await mcpRpc(
        'tools/call',
        { name: 'whatsapp_get_incoming_messages', arguments: { limit: 10 } },
        { id: 21 },
      );
      expect(incCall.status).toBe(200);
      const incData = JSON.parse(
        (incCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as { messages: Array<{ body: string }>; count: number };
      expect(incData.count).toBeGreaterThanOrEqual(1);

      // 3. whatsapp_list_templates & whatsapp_create_template
      const tplListCall = await mcpRpc(
        'tools/call',
        { name: 'whatsapp_list_templates', arguments: {} },
        { id: 22 },
      );
      expect(tplListCall.status).toBe(200);
      const tplListData = JSON.parse(
        (tplListCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as { count: number };
      expect(tplListData.count).toBeGreaterThanOrEqual(3);

      const tplCreateCall = await mcpRpc(
        'tools/call',
        {
          name: 'whatsapp_create_template',
          arguments: {
            name: 'MCP Trip Packlist',
            body: 'Hi {{name}}, please pack {{gear}} for {{student}}!',
          },
        },
        { id: 23 },
      );
      expect(tplCreateCall.status).toBe(200);
      const tplCreateData = JSON.parse(
        (tplCreateCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as { id: string; variables: string[] };
      expect(tplCreateData.id).toMatch(/^tpl_/);
      expect(tplCreateData.variables).toEqual(['name', 'gear', 'student']);

      // 4. whatsapp_send_message with attachments + scheduledFor
      const futureIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const sendCall = await mcpRpc(
        'tools/call',
        {
          name: 'whatsapp_send_message',
          arguments: {
            recipient: '447700900444@c.us',
            recipientName: 'Marcus Okonkwo',
            message: 'Attached is the trip itinerary PDF!',
            attachments: [{ filePath: samplePdfPath, caption: 'Trip PDF' }],
            scheduledFor: futureIso,
            agentName: 'claude-code-mcp',
          },
        },
        { id: 24 },
      );
      expect(sendCall.status).toBe(200);
      const sendData = JSON.parse(
        (sendCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as {
        id: string;
        status: string;
        requiresHumanApproval: boolean;
        scheduledFor: string;
        approval: { attachments?: Array<{ filename: string; mimeType: string }> };
      };
      expect(sendData.status).toBe('pending');
      expect(sendData.requiresHumanApproval).toBe(true);
      expect(sendData.scheduledFor).toBe(futureIso);
      expect(sendData.approval.attachments?.[0].filename).toBe('trip-itinerary.pdf');
      expect(sendData.approval.attachments?.[0].mimeType).toBe('application/pdf');

      // 5. whatsapp_create_campaign
      const campaignCall = await mcpRpc(
        'tools/call',
        {
          name: 'whatsapp_create_campaign',
          arguments: {
            name: 'MCP Ice Skating Trip Parents',
            template: 'Hi {{name}}, confirming {{student}} is all set for Friday’s skating trip!',
            recipients: [
              {
                recipientId: '447700900111@c.us',
                name: 'Sarah Jenkins',
                variables: { student: 'Leo' },
              },
              {
                recipientId: '447700900555@c.us',
                name: 'Hannah Al-Mansoor',
                variables: { student: 'Zayd' },
              },
            ],
            minDelayMs: 1000,
            maxDelayMs: 2000,
            agentName: 'claude-code-mcp',
          },
        },
        { id: 25 },
      );
      expect(campaignCall.status).toBe(200);
      const campaignData = JSON.parse(
        (campaignCall.body.result?.content as Array<{ text: string }>)[0].text,
      ) as {
        status: string;
        stats: { total: number; pending: number };
      };
      expect(campaignData.status).toBe('pending_approval');
      expect(campaignData.stats.total).toBe(2);
    });

    it('rejects GET and DELETE /mcp with 405 in stateless mode', async () => {
      const getRes = await fetch(`${baseUrl}/mcp`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      expect(getRes.status).toBe(405);

      const delRes = await fetch(`${baseUrl}/mcp`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      expect(delRes.status).toBe(405);
    });
  });

  describe('Dynamic Per-Agent Auth & Live Master Key Rotation', () => {
    it('enforces read_only agent profile permissions across REST and MCP', async () => {
      const readOnly = await service.createAgentProfile({
        name: 'ReadOnly Auditor',
        scope: 'read_only',
      });

      // 200 on GET /api/v1/agents/me and GET /api/v1/chats
      const meRes = await fetch(`${baseUrl}/api/v1/agents/me`, {
        headers: authHeaders(undefined, readOnly.apiKey),
      });
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as {
        type: string;
        agentName: string;
        scope: string;
        permissions: { canRead: boolean; canDraft: boolean };
      };
      expect(meJson.type).toBe('agent');
      expect(meJson.agentName).toBe('ReadOnly Auditor');
      expect(meJson.scope).toBe('read_only');
      expect(meJson.permissions.canRead).toBe(true);
      expect(meJson.permissions.canDraft).toBe(false);

      const chatsRes = await fetch(`${baseUrl}/api/v1/chats`, {
        headers: authHeaders(undefined, readOnly.apiKey),
      });
      expect(chatsRes.status).toBe(200);

      // 403 on POST /api/v1/messages/send and POST /api/v1/templates
      const sendRes = await fetch(`${baseUrl}/api/v1/messages/send`, {
        method: 'POST',
        headers: authHeaders(undefined, readOnly.apiKey),
        body: JSON.stringify({
          recipient: 'Sarah Jenkins',
          message: 'Should be blocked',
        }),
      });
      expect(sendRes.status).toBe(403);

      const tplRes = await fetch(`${baseUrl}/api/v1/templates`, {
        method: 'POST',
        headers: authHeaders(undefined, readOnly.apiKey),
        body: JSON.stringify({
          name: 'Blocked Template',
          body: 'Blocked',
        }),
      });
      expect(tplRes.status).toBe(403);

      // MCP whatsapp_send_message returns permission-denied error result
      const mcpSend = await mcpRpc(
        'tools/call',
        {
          name: 'whatsapp_send_message',
          arguments: {
            recipient: 'Sarah Jenkins',
            message: 'Should be denied via MCP',
          },
        },
        { id: 30, token: readOnly.apiKey },
      );
      expect(mcpSend.status).toBe(200);
      expect(mcpSend.body.result?.isError).toBe(true);
      const mcpErrText = (mcpSend.body.result?.content as Array<{ text: string }>)[0].text;
      expect(mcpErrText).toMatch(/Permission denied|read_only/i);
    });

    it('rotates master API key live while GatewayServer is running (old key 401, new key 200)', async () => {
      const oldKey = apiKey;
      const newKey = await service.rotateMasterApiKey('qa-rotation');
      expect(newKey).not.toBe(oldKey);

      const oldRes = await fetch(`${baseUrl}/api/v1/status`, {
        headers: authHeaders(undefined, oldKey),
      });
      expect(oldRes.status).toBe(401);

      const newRes = await fetch(`${baseUrl}/api/v1/status`, {
        headers: authHeaders(undefined, newKey),
      });
      expect(newRes.status).toBe(200);

      // Ensure /skill.md still leaks neither key
      const skillRes = await fetch(`${baseUrl}/skill.md`);
      const skillText = await skillRes.text();
      expect(skillText).not.toContain(oldKey);
      expect(skillText).not.toContain(newKey);

      apiKey = newKey;
      gatewayConfig = server.getConfig();
    });
  });

  describe('generateAgentConfigs', () => {
    it('produces valid config snippets for Claude Desktop, Claude Code, Cursor, Gemini CLI, Codex, REST/curl, and SKILL.md', () => {
      const projectRoot = path.resolve(__dirname, '..');
      const liveConfig = server.getConfig();
      const bundle = generateAgentConfigs(liveConfig, projectRoot);

      const claudeDesktop = JSON.parse(bundle.claudeDesktopJson) as {
        mcpServers: {
          whatsagent: {
            command: string;
            args: string[];
            env: { WHATSAGENT_URL: string; WHATSAGENT_API_KEY: string };
          };
        };
      };
      expect(claudeDesktop.mcpServers.whatsagent.command).toBe('node');
      expect(claudeDesktop.mcpServers.whatsagent.args[0]).toBe(
        path.resolve(projectRoot, 'dist', 'cli', 'mcp-stdio.js'),
      );
      expect(claudeDesktop.mcpServers.whatsagent.env.WHATSAGENT_URL).toBe(baseUrl);
      expect(claudeDesktop.mcpServers.whatsagent.env.WHATSAGENT_API_KEY).toBe(liveConfig.apiKey);

      expect(bundle.claudeCodeCommand).toContain('claude mcp add --transport http whatsagent');
      expect(bundle.claudeCodeCommand).toContain(liveConfig.mcpUrl);
      expect(bundle.claudeCodeCommand).toContain(`Authorization: Bearer ${liveConfig.apiKey}`);

      const cursor = JSON.parse(bundle.cursorMcpJson) as {
        mcpServers: { whatsagent: { url: string; headers: { Authorization: string } } };
      };
      expect(cursor.mcpServers.whatsagent.url).toBe(liveConfig.mcpUrl);
      expect(cursor.mcpServers.whatsagent.headers.Authorization).toBe(
        `Bearer ${liveConfig.apiKey}`,
      );

      const gemini = JSON.parse(bundle.geminiCliJson) as {
        mcpServers: { whatsagent: { httpUrl: string; headers: { Authorization: string } } };
      };
      expect(gemini.mcpServers.whatsagent.httpUrl).toBe(liveConfig.mcpUrl);
      expect(gemini.mcpServers.whatsagent.headers.Authorization).toBe(
        `Bearer ${liveConfig.apiKey}`,
      );

      expect(bundle.codexToml).toContain('[mcp_servers.whatsagent]');
      expect(bundle.codexToml).toContain(`url = "${liveConfig.mcpUrl}"`);
      expect(bundle.codexToml).toContain(`Authorization = "Bearer ${liveConfig.apiKey}"`);

      expect(bundle.curlExample).toContain(`${baseUrl}/api/v1/status`);
      expect(bundle.curlExample).toContain(`${baseUrl}/api/v1/campaigns`);
      expect(bundle.curlExample).toContain(`Bearer ${liveConfig.apiKey}`);

      expect(bundle.skillMarkdown).toContain('# WhatsAgent Skill Guide (SKILL.md)');
      expect(bundle.skillMarkdown).toContain(liveConfig.mcpUrl);
      expect(bundle.skillMarkdown).toContain('whatsapp_get_agent_permissions');
      expect(bundle.skillMarkdown).not.toContain(liveConfig.apiKey);
    });
  });
});
