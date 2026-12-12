import type { IncomingMessage, ServerResponse } from 'http';
import type { ZodRawShape, z } from 'zod';

export interface McpToolTextContent {
  type: 'text';
  text: string;
}

export interface McpCallToolResult {
  content: McpToolTextContent[];
  isError?: boolean;
}

export interface McpTransportLike {
  close?: () => Promise<void>;
}

export interface McpStreamableHttpTransportOptions {
  sessionIdGenerator: (() => string) | undefined;
  enableJsonResponse?: boolean;
}

export interface McpStreamableHttpTransportLike extends McpTransportLike {
  handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    parsedBody?: unknown,
  ): Promise<void>;
}

export interface McpServerInfo {
  name: string;
  version: string;
}

export interface McpServerLike {
  tool<Args extends ZodRawShape>(
    name: string,
    description: string,
    paramsSchema: Args,
    cb: (args: z.infer<z.ZodObject<Args>>) => Promise<McpCallToolResult> | McpCallToolResult,
  ): unknown;
  connect(transport: McpTransportLike): Promise<void>;
  close(): Promise<void>;
}

interface McpServerModule {
  McpServer: new (serverInfo: McpServerInfo) => McpServerLike;
}

interface StreamableHttpModule {
  StreamableHTTPServerTransport: new (
    options: McpStreamableHttpTransportOptions,
  ) => McpStreamableHttpTransportLike;
}

interface StdioModule {
  StdioServerTransport: new () => McpTransportLike;
}

/**
 * Loads @modelcontextprotocol/sdk subpath exports at runtime via Node's CJS resolver.
 * Using require() here keeps compilation clean under TypeScript's "moduleResolution": "Node"
 * while still honoring the package's Node.js "exports" map at runtime.
 */
export function createMcpServer(serverInfo: McpServerInfo): McpServerLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('@modelcontextprotocol/sdk/server/mcp.js') as McpServerModule;
  return new mod.McpServer(serverInfo);
}

export function createStreamableHttpTransport(
  options: McpStreamableHttpTransportOptions,
): McpStreamableHttpTransportLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('@modelcontextprotocol/sdk/server/streamableHttp.js') as StreamableHttpModule;
  return new mod.StreamableHTTPServerTransport(options);
}

export function createStdioTransport(): McpTransportLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('@modelcontextprotocol/sdk/server/stdio.js') as StdioModule;
  return new mod.StdioServerTransport();
}
