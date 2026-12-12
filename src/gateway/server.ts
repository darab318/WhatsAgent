import crypto from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { GatewayConfig } from '../shared/types';
import type { AuthPrincipal, IWhatsAgentService } from '../shared/service-interface';
import { generateSkillMarkdown } from './agent-configs';
import { registerMcpEndpoint } from './mcp-http';
import { buildOpenApiSpec } from './openapi';
import { createRestRouter } from './rest-routes';

export interface GatewayServerOptions {
  service: IWhatsAgentService;
  host?: string;
  port?: number;
  apiKey: string;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 47821;
const ALLOWED_LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLocalhostOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return ALLOWED_LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isLocalhostHostHeader(hostHeader: string): boolean {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return false;

  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket === -1) return false;
    const hostPart = trimmed.slice(0, endBracket + 1);
    return ALLOWED_LOCAL_HOSTNAMES.has(hostPart);
  }

  const hostPart = trimmed.split(':')[0];
  return ALLOWED_LOCAL_HOSTNAMES.has(hostPart);
}

function timingSafeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function buildGatewayConfig(
  host: string,
  port: number,
  apiKey: string,
  running: boolean,
): GatewayConfig {
  const baseUrl = `http://${host}:${port}`;
  return {
    host,
    port,
    apiKey,
    running,
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    openApiUrl: `${baseUrl}/openapi.json`,
  };
}

export class GatewayServer {
  private readonly service: IWhatsAgentService;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly initialApiKey: string;
  private readonly app: Express;
  private httpServer: http.Server | null = null;
  private config: GatewayConfig;

  constructor(options: GatewayServerOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new Error('GatewayServer requires a non-empty apiKey');
    }

    this.service = options.service;
    this.host = options.host?.trim() || DEFAULT_HOST;
    this.requestedPort = options.port ?? DEFAULT_PORT;
    this.initialApiKey = options.apiKey.trim();
    this.config = buildGatewayConfig(this.host, this.requestedPort, this.initialApiKey, false);

    this.app = express();
    this.app.disable('x-powered-by');
    this.configureRoutes();
  }

  private authenticateBearerToken(token: string): AuthPrincipal | null {
    if (!token) {
      return null;
    }

    if (typeof this.service.authenticateApiKey === 'function') {
      return this.service.authenticateApiKey(token);
    }

    // Fallback for lightweight mocks that do not implement authenticateApiKey
    const activeKey = this.getConfig().apiKey;
    if (activeKey && timingSafeEquals(token, activeKey)) {
      return {
        type: 'master',
        agentName: 'master',
        scope: 'draft_only',
      };
    }

    return null;
  }

  private configureRoutes(): void {
    // 1. Strict localhost Origin & Host validation (mitigates DNS rebinding & cross-site browser requests)
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const hostHeader = req.header('host');
      if (hostHeader && !isLocalhostHostHeader(hostHeader)) {
        res.status(403).json({
          error: 'ForbiddenHost',
          message: 'Requests must target a localhost address (127.0.0.1 or localhost).',
        });
        return;
      }

      const origin = req.header('origin');
      if (origin !== undefined && origin !== '') {
        if (!isLocalhostOrigin(origin)) {
          res.status(403).json({
            error: 'ForbiddenOrigin',
            message: 'Browser requests from non-localhost origins are blocked.',
          });
          return;
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, X-Agent-Name, Accept, Mcp-Session-Id',
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }

      next();
    });

    this.app.use(express.json({ limit: '25mb' }));

    // 2. Public local discovery & health endpoints (no Bearer token required; no secrets leaked)
    this.app.get('/health', (_req: Request, res: Response) => {
      res.status(200).json({
        ok: true,
        service: 'whatsagent-gateway',
        timestamp: new Date().toISOString(),
      });
    });

    this.app.get('/openapi.json', (_req: Request, res: Response) => {
      res.status(200).json(buildOpenApiSpec(this.getConfig().baseUrl));
    });

    this.app.get('/skill.md', (_req: Request, res: Response) => {
      res.status(200).type('text/markdown; charset=utf-8').send(generateSkillMarkdown(this.getConfig()));
    });

    // 3. Dynamic multi-agent Bearer API key authentication middleware for /api/v1/* and /mcp
    const requireBearerAuth = (req: Request, res: Response, next: NextFunction): void => {
      const authHeader = req.header('authorization') ?? '';
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      const providedToken = match?.[1]?.trim() ?? '';

      const principal = this.authenticateBearerToken(providedToken);
      if (!principal) {
        res.status(401).json({
          error: 'Unauthorized',
          message: 'Missing or invalid Bearer API key.',
        });
        return;
      }

      res.locals.principal = principal;
      next();
    };

    this.app.use('/api/v1', requireBearerAuth, createRestRouter(this.service));
    this.app.use('/mcp', requireBearerAuth);
    registerMcpEndpoint(this.app, this.service);

    // 4. Clean JSON error handling for malformed request bodies
    this.app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
      if (
        err &&
        typeof err === 'object' &&
        ('status' in err || 'type' in err) &&
        ((err as { status?: number }).status === 400 ||
          (err as { type?: string }).type === 'entity.parse.failed')
      ) {
        res.status(400).json({
          error: 'InvalidJson',
          message: 'Request body must be valid JSON.',
        });
        return;
      }
      next(err);
    });
  }

  async start(): Promise<GatewayConfig> {
    if (this.httpServer) {
      return this.getConfig();
    }

    const server = http.createServer(this.app);

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.requestedPort, this.host);
    });

    const address = server.address() as AddressInfo | null;
    const boundPort = address?.port ?? this.requestedPort;
    const liveKey = this.service.getGatewayConfig?.()?.apiKey?.trim() || this.initialApiKey;

    this.httpServer = server;
    this.config = buildGatewayConfig(this.host, boundPort, liveKey, true);
    this.service.setGatewayConfig(this.config);

    return this.getConfig();
  }

  async stop(): Promise<void> {
    const server = this.httpServer;
    this.httpServer = null;

    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }

    const currentApiKey = this.service.getGatewayConfig?.()?.apiKey?.trim() || this.config.apiKey;
    this.config = buildGatewayConfig(this.host, this.config.port, currentApiKey, false);
    this.service.setGatewayConfig(this.config);
  }

  getApp(): Express {
    return this.app;
  }

  getConfig(): GatewayConfig {
    const liveGateway = this.service.getGatewayConfig?.();
    const currentApiKey = liveGateway?.apiKey?.trim() || this.config.apiKey;
    return {
      ...this.config,
      apiKey: currentApiKey,
    };
  }
}
