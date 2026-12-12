import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  AttachmentInput,
  CreateCampaignInput,
  CreateTemplateInput,
  QueueMessageInput,
} from '../shared/schemas';

export interface WhatsAgentClientConfig {
  baseUrl: string;
  apiKey: string;
  agentName: string;
}

interface DiscoveredStore {
  apiKey?: string;
  baseUrl?: string;
}

function getCandidateStorePaths(): string[] {
  const candidates: string[] = [];

  if (process.env.WHATSAGENT_STORE_PATH) {
    candidates.push(process.env.WHATSAGENT_STORE_PATH);
  }
  const fileNames = ['whatsagent-store.json', 'store.json'];

  if (process.env.WHATSAGENT_DATA_DIR) {
    for (const fileName of fileNames) {
      candidates.push(path.join(process.env.WHATSAGENT_DATA_DIR, fileName));
    }
  }

  const appNames = ['whatsagent', 'WhatsAgent'];

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    for (const appName of appNames) {
      for (const fileName of fileNames) {
        candidates.push(path.join(appData, appName, fileName));
      }
    }
  } else if (process.platform === 'darwin') {
    const appSupport = path.join(os.homedir(), 'Library', 'Application Support');
    for (const appName of appNames) {
      for (const fileName of fileNames) {
        candidates.push(path.join(appSupport, appName, fileName));
      }
    }
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    for (const appName of appNames) {
      for (const fileName of fileNames) {
        candidates.push(path.join(configHome, appName, fileName));
      }
    }
  }

  return candidates;
}

export function discoverLocalStoreConfig(): DiscoveredStore {
  for (const filePath of getCandidateStorePaths()) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const gateway =
        parsed.gateway && typeof parsed.gateway === 'object'
          ? (parsed.gateway as Record<string, unknown>)
          : undefined;

      const apiKey =
        (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) ||
        (typeof gateway?.apiKey === 'string' && gateway.apiKey.trim()) ||
        (typeof parsed.gatewayApiKey === 'string' && parsed.gatewayApiKey.trim()) ||
        undefined;

      let baseUrl: string | undefined;
      if (typeof gateway?.baseUrl === 'string' && gateway.baseUrl.trim()) {
        baseUrl = gateway.baseUrl.trim();
      } else if (typeof gateway?.host === 'string' && typeof gateway?.port === 'number' && gateway.port > 0) {
        baseUrl = `http://${gateway.host}:${gateway.port}`;
      }

      if (apiKey || baseUrl) {
        return { apiKey, baseUrl };
      }
    } catch {
      // Ignore unreadable or malformed candidate files and try next path.
    }
  }

  return {};
}

export function resolveClientConfig(options?: {
  baseUrl?: string;
  apiKey?: string;
  agentName?: string;
}): WhatsAgentClientConfig {
  const discovered = discoverLocalStoreConfig();
  const baseUrl = (
    options?.baseUrl ||
    process.env.WHATSAGENT_URL ||
    discovered.baseUrl ||
    'http://127.0.0.1:47821'
  ).replace(/\/+$/, '');

  const apiKey = (
    options?.apiKey ||
    process.env.WHATSAGENT_API_KEY ||
    discovered.apiKey ||
    ''
  ).trim();

  const agentName = (
    options?.agentName ||
    process.env.WHATSAGENT_AGENT_NAME ||
    'whatsagent-cli'
  ).trim();

  return { baseUrl, apiKey, agentName };
}

export class WhatsAgentHttpError extends Error {
  readonly statusCode: number;
  readonly payload: unknown;

  constructor(statusCode: number, message: string, payload?: unknown) {
    super(message);
    this.name = 'WhatsAgentHttpError';
    this.statusCode = statusCode;
    this.payload = payload;
  }
}

export interface SendMessageClientInput {
  recipient: string;
  recipientName?: string;
  message: string;
  attachments?: AttachmentInput[];
  scheduledFor?: string;
  agentName?: string;
}

export type CreateCampaignClientInput = Omit<CreateCampaignInput, 'agentName' | 'agentScope'> & {
  agentName?: string;
};

export class WhatsAgentRestClient {
  private readonly config: WhatsAgentClientConfig;

  constructor(config: WhatsAgentClientConfig) {
    this.config = config;
  }

  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  async requestJson<T = unknown>(
    method: 'GET' | 'POST' | 'DELETE',
    endpointPath: string,
    options?: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
      agentName?: string;
      requireAuth?: boolean;
    },
  ): Promise<T> {
    const requireAuth = options?.requireAuth ?? true;
    if (requireAuth && !this.config.apiKey) {
      throw new Error(
        'Missing WHATSAGENT_API_KEY. Set the WHATSAGENT_API_KEY environment variable or start WhatsAgent Desktop so its local whatsagent-store.json can be auto-discovered.',
      );
    }

    const url = new URL(endpointPath, `${this.config.baseUrl}/`);
    if (options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Agent-Name': options?.agentName || this.config.agentName,
    };

    if (this.config.apiKey) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }

    let bodyText: string | undefined;
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      bodyText = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers,
        body: bodyText,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not connect to WhatsAgent at ${this.config.baseUrl}. Is the WhatsAgent desktop app running? (${reason})`,
      );
    }

    const rawText = await response.text();
    let parsed: unknown = rawText;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (!response.ok) {
      const errorMessage =
        parsed &&
        typeof parsed === 'object' &&
        'message' in parsed &&
        typeof (parsed as { message?: unknown }).message === 'string'
          ? (parsed as { message: string }).message
          : `WhatsAgent API returned HTTP ${response.status}`;
      throw new WhatsAgentHttpError(response.status, errorMessage, parsed);
    }

    return parsed as T;
  }

  async requestText(endpointPath: string): Promise<string> {
    const url = new URL(endpointPath, `${this.config.baseUrl}/`);
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.8',
          ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not connect to WhatsAgent at ${this.config.baseUrl}. Is the WhatsAgent desktop app running? (${reason})`,
      );
    }

    const text = await response.text();
    if (!response.ok) {
      throw new WhatsAgentHttpError(response.status, text || `HTTP ${response.status}`, text);
    }
    return text;
  }

  async sendMessage<T = Record<string, unknown>>(
    input: SendMessageClientInput | QueueMessageInput,
  ): Promise<T> {
    const agentName = input.agentName || this.config.agentName;
    const attachmentPath =
      'attachmentPath' in input && typeof input.attachmentPath === 'string'
        ? input.attachmentPath
        : undefined;
    return this.requestJson<T>('POST', '/api/v1/messages/send', {
      body: {
        recipient: input.recipient,
        message: input.message,
        ...(input.recipientName ? { recipientName: input.recipientName } : {}),
        ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
        ...(attachmentPath ? { attachmentPath } : {}),
        ...(input.scheduledFor ? { scheduledFor: input.scheduledFor } : {}),
        agentName,
      },
      agentName,
    });
  }

  async createCampaign<T = Record<string, unknown>>(
    input: CreateCampaignClientInput | Record<string, unknown>,
  ): Promise<T> {
    const record = input as Record<string, unknown>;
    const agentName =
      typeof record.agentName === 'string' && record.agentName.trim()
        ? record.agentName.trim()
        : this.config.agentName;
    return this.requestJson<T>('POST', '/api/v1/campaigns', {
      body: {
        ...record,
        agentName,
      },
      agentName,
    });
  }

  async getIncomingMessages<T = Record<string, unknown>>(options?: {
    limit?: number;
    since?: string;
    agentName?: string;
  }): Promise<T> {
    return this.requestJson<T>('GET', '/api/v1/messages/incoming', {
      query: {
        limit: options?.limit,
        since: options?.since,
      },
      agentName: options?.agentName,
    });
  }

  async listTemplates<T = Record<string, unknown>>(agentName?: string): Promise<T> {
    return this.requestJson<T>('GET', '/api/v1/templates', { agentName });
  }

  async createTemplate<T = Record<string, unknown>>(
    input: CreateTemplateInput,
    agentName?: string,
  ): Promise<T> {
    return this.requestJson<T>('POST', '/api/v1/templates', {
      body: input,
      agentName,
    });
  }

  async getAgentMe<T = Record<string, unknown>>(agentName?: string): Promise<T> {
    return this.requestJson<T>('GET', '/api/v1/agents/me', { agentName });
  }
}
