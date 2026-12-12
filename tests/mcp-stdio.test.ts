import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppStore, DemoWhatsAppBridge, WhatsAgentService } from '../src/core';
import { GatewayServer } from '../src/gateway';
import type { GatewayConfig } from '../src/shared/types';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = path.resolve(__dirname, '..');
const MCP_STDIO_SCRIPT = path.join(PROJECT_ROOT, 'dist', 'cli', 'mcp-stdio.js');
const CLI_SCRIPT = path.join(PROJECT_ROOT, 'dist', 'cli', 'cli.js');

interface JsonRpcMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

class StdioMcpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    number,
    { resolve: (msg: JsonRpcMessage) => void; reject: (err: Error) => void }
  >();
  private buffer = '';
  private stderrOutput = '';
  private nextId = 1;

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [MCP_STDIO_SCRIPT], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let newlineIdx = this.buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.buffer.slice(0, newlineIdx).trim();
        this.buffer = this.buffer.slice(newlineIdx + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as JsonRpcMessage;
            if (typeof parsed.id === 'number') {
              const waiter = this.pending.get(parsed.id);
              if (waiter) {
                this.pending.delete(parsed.id);
                waiter.resolve(parsed);
              }
            }
          } catch {
            // Ignore non-JSON lines if any
          }
        }
        newlineIdx = this.buffer.indexOf('\n');
      }
    });

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrOutput += chunk;
    });

    this.child.on('exit', (code) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(
          new Error(`mcp-stdio exited early (code ${String(code)}): ${this.stderrOutput}`),
        );
      }
      this.pending.clear();
    });
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 8_000): Promise<JsonRpcMessage> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for MCP stdio response to "${method}". stderr: ${this.stderrOutput}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.killed) {
      return;
    }
    const exitPromise = new Promise<void>((resolve) => {
      this.child.once('exit', () => resolve());
    });
    this.child.stdin.end();
    this.child.kill();
    await Promise.race([
      exitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }
}

describe('Real Compiled MCP Stdio Bridge & CLI End-to-End', () => {
  let service: WhatsAgentService;
  let server: GatewayServer;
  let config: GatewayConfig;

  beforeAll(async () => {
    const store = new AppStore(':memory:');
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
      apiKey: store.getApiKey(),
    });

    config = await server.start();
    await service.simulateIncomingMessage({
      sender: 'Sarah Jenkins',
      body: 'Stdio/CLI incoming check-in!',
    });
  });

  afterAll(async () => {
    await server.stop();
    service.dispose();
  });

  it('spawns dist/cli/mcp-stdio.js and completes initialize + tools/list with all 12 whatsapp_* tools', async () => {
    const client = new StdioMcpClient({
      WHATSAGENT_URL: config.baseUrl,
      WHATSAGENT_API_KEY: config.apiKey,
      WHATSAGENT_AGENT_NAME: 'qa-stdio-agent',
    });

    try {
      const initRes = await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'qa-stdio-harness', version: '1.0.0' },
      });
      expect(initRes.error).toBeUndefined();
      expect((initRes.result?.serverInfo as { name?: string })?.name).toBe('whatsagent');

      client.notify('notifications/initialized', {});

      const listRes = await client.request('tools/list', {});
      expect(listRes.error).toBeUndefined();
      const tools = (listRes.result?.tools as Array<{ name: string }>) ?? [];
      expect(tools.map((t) => t.name).sort()).toEqual([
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
    } finally {
      await client.close();
    }
  });

  it('executes tools/call on dist/cli/mcp-stdio.js for whatsapp_get_agent_permissions and whatsapp_list_templates', async () => {
    const client = new StdioMcpClient({
      WHATSAGENT_URL: config.baseUrl,
      WHATSAGENT_API_KEY: config.apiKey,
      WHATSAGENT_AGENT_NAME: 'qa-stdio-agent',
    });

    try {
      await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'qa-stdio-harness', version: '1.0.0' },
      });
      client.notify('notifications/initialized', {});

      const permsRes = await client.request('tools/call', {
        name: 'whatsapp_get_agent_permissions',
        arguments: {},
      });
      expect(permsRes.error).toBeUndefined();
      expect(permsRes.result?.isError).not.toBe(true);
      const permsJson = JSON.parse(
        (permsRes.result?.content as Array<{ text: string }>)[0].text,
      ) as { type: string; scope: string; permissions: { canRead: boolean; canDraft: boolean } };
      expect(permsJson.type).toBe('master');
      expect(permsJson.permissions.canRead).toBe(true);
      expect(permsJson.permissions.canDraft).toBe(true);

      const tplRes = await client.request('tools/call', {
        name: 'whatsapp_list_templates',
        arguments: {},
      });
      expect(tplRes.error).toBeUndefined();
      expect(tplRes.result?.isError).not.toBe(true);
      const tplJson = JSON.parse(
        (tplRes.result?.content as Array<{ text: string }>)[0].text,
      ) as { templates: unknown[]; count: number };
      expect(tplJson.count).toBeGreaterThanOrEqual(3);
    } finally {
      await client.close();
    }
  });

  it('runs dist/cli/cli.js commands (whoami, templates, incoming, send --schedule) with exit code 0 and valid JSON', async () => {
    const baseEnv = {
      ...process.env,
      WHATSAGENT_URL: config.baseUrl,
      WHATSAGENT_API_KEY: config.apiKey,
      WHATSAGENT_AGENT_NAME: 'qa-cli-runner',
    };

    const helpRun = await execFileAsync(process.execPath, [CLI_SCRIPT, '--help'], {
      env: baseEnv,
    });
    expect(helpRun.stdout).toContain('WhatsAgent CLI');
    expect(helpRun.stdout).toContain('whoami');

    const whoamiRun = await execFileAsync(process.execPath, [CLI_SCRIPT, 'whoami'], {
      env: baseEnv,
    });
    const whoamiJson = JSON.parse(whoamiRun.stdout) as { type: string; scope: string };
    expect(whoamiJson.type).toBe('master');
    expect(whoamiJson.scope).toBe('trusted_auto_send');

    const templatesRun = await execFileAsync(process.execPath, [CLI_SCRIPT, 'templates'], {
      env: baseEnv,
    });
    const templatesJson = JSON.parse(templatesRun.stdout) as { templates: unknown[]; count: number };
    expect(templatesJson.count).toBeGreaterThanOrEqual(3);

    const incomingRun = await execFileAsync(process.execPath, [CLI_SCRIPT, 'incoming'], {
      env: baseEnv,
    });
    const incomingJson = JSON.parse(incomingRun.stdout) as {
      messages: Array<{ senderName: string; body: string }>;
      count: number;
    };
    expect(incomingJson.count).toBeGreaterThanOrEqual(1);
    expect(incomingJson.messages[0].body).toBe('Stdio/CLI incoming check-in!');

    const scheduleIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const sendRun = await execFileAsync(
      process.execPath,
      [CLI_SCRIPT, 'send', 'Sarah Jenkins', 'Test', '--schedule', scheduleIso],
      { env: baseEnv },
    );
    const sendJson = JSON.parse(sendRun.stdout) as {
      id: string;
      status: string;
      scheduledFor: string;
      recipientName: string;
      message: string;
    };
    expect(sendJson.id).toMatch(/^apr_/);
    expect(sendJson.status).toBe('pending');
    expect(sendJson.scheduledFor).toBe(scheduleIso);
    expect(sendJson.recipientName).toBe('Sarah Jenkins');
    expect(sendJson.message).toBe('Test');
  });
});
