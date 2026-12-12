#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { resolveClientConfig, WhatsAgentHttpError, WhatsAgentRestClient } from './client';

type FlagValue = string | boolean | string[];

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, FlagValue>;
}

function setFlag(flags: Record<string, FlagValue>, key: string, value: string | boolean): void {
  const existing = flags[key];
  if (existing === undefined) {
    flags[key] = value;
  } else if (Array.isArray(existing)) {
    if (typeof value === 'string') existing.push(value);
  } else if (typeof existing === 'string' && typeof value === 'string') {
    flags[key] = [existing, value];
  } else {
    flags[key] = value;
  }
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, FlagValue> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        setFlag(flags, token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          setFlag(flags, key, next);
          i += 1;
        } else {
          setFlag(flags, key, true);
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
  }

  const [command = 'help', ...rest] = positionals;
  return { command, positionals: rest, flags };
}

function getStringFlag(flags: Record<string, FlagValue>, key: string): string | undefined {
  const value = flags[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1];
  return undefined;
}

function getStringListFlag(flags: Record<string, FlagValue>, key: string): string[] {
  const value = flags[key];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value;
  return [];
}

function getIntFlag(flags: Record<string, FlagValue>, key: string): number | undefined {
  const value = getStringFlag(flags, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Flag --${key} must be an integer`);
  }
  return parsed;
}

function printHelp(): void {
  const helpText = `WhatsAgent CLI — Universal Shell Interface for AI Agents & Humans

Usage:
  whatsagent-cli <command> [args] [options]

Commands:
  status                                    Get WhatsApp bridge status, safety rules, and rate limits
  whoami                                    Inspect authenticated agent identity, permission scope, and rate limits
  chats [--limit N]                         List recent WhatsApp chats (default limit: 30)
  messages <chatId> [--limit N]             Fetch recent messages in a chat (default limit: 25)
  incoming [--limit N] [--since <iso>]      Poll recent incoming WhatsApp replies
  search <query> [--limit N]                Search contacts by name or phone number
  send <recipient> <message> [flags]        Queue, schedule, or send a single message
    --name <displayName>                    Optional display name for the approval queue
    --attach <filePath>                     Attach a local file (repeatable up to 5 files)
    --schedule <iso-datetime>               Schedule delivery for a future ISO-8601 time
  campaign <json-file | ->                  Create a bulk campaign from a JSON file (or "-" for stdin)
  approvals [--status STATUS]               List approval queue items
  campaigns                                 List messaging campaigns
  templates                                 List saved message templates
  skill                                     Print the WhatsAgent SKILL.md guide

Global Options:
  --url <url>                               WhatsAgent base URL (default: $WHATSAGENT_URL or http://127.0.0.1:47821)
  --api-key <key>                           API key (default: $WHATSAGENT_API_KEY or auto-discovered from store)
  --agent <name>                            Agent name recorded in audit logs (default: whatsagent-cli)
  -h, --help                                Show this help text
`;
  process.stdout.write(helpText);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));

  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const config = resolveClientConfig({
    baseUrl: getStringFlag(flags, 'url'),
    apiKey: getStringFlag(flags, 'api-key'),
    agentName: getStringFlag(flags, 'agent') || 'whatsagent-cli',
  });
  const client = new WhatsAgentRestClient(config);

  switch (command) {
    case 'status': {
      const result = await client.requestJson('GET', '/api/v1/status');
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'whoami': {
      const result = await client.getAgentMe();
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'chats': {
      const limit = getIntFlag(flags, 'limit');
      const result = await client.requestJson('GET', '/api/v1/chats', {
        query: { limit },
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'messages': {
      const chatId = positionals[0];
      if (!chatId) {
        throw new Error('Usage: whatsagent-cli messages <chatId> [--limit N]');
      }
      const limit = getIntFlag(flags, 'limit');
      const result = await client.requestJson(
        'GET',
        `/api/v1/chats/${encodeURIComponent(chatId)}/messages`,
        { query: { limit } },
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'incoming': {
      const limit = getIntFlag(flags, 'limit');
      const since = getStringFlag(flags, 'since');
      const result = await client.getIncomingMessages({ limit, since });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'search': {
      const query = positionals.join(' ').trim();
      if (!query) {
        throw new Error('Usage: whatsagent-cli search <query> [--limit N]');
      }
      const limit = getIntFlag(flags, 'limit');
      const result = await client.requestJson('GET', '/api/v1/contacts/search', {
        query: { q: query, limit },
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'send': {
      const [recipient, ...messageParts] = positionals;
      const message = messageParts.join(' ').trim();
      if (!recipient || !message) {
        throw new Error(
          'Usage: whatsagent-cli send <recipient> <message> [--name "Display Name"] [--attach <filePath>] [--schedule <iso>]',
        );
      }
      const recipientName = getStringFlag(flags, 'name');
      const scheduledFor = getStringFlag(flags, 'schedule');
      const attachPaths = getStringListFlag(flags, 'attach');
      const attachments =
        attachPaths.length > 0
          ? attachPaths.map((p) => {
              const resolvedPath = path.resolve(p);
              return {
                filePath: resolvedPath,
                filename: path.basename(resolvedPath),
              };
            })
          : undefined;

      const result = await client.sendMessage({
        recipient,
        message,
        recipientName,
        attachments,
        scheduledFor,
        agentName: config.agentName,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'campaign': {
      const filePath = positionals[0];
      if (!filePath) {
        throw new Error('Usage: whatsagent-cli campaign <json-file | ->');
      }
      const rawJson = filePath === '-' ? await readStdin() : fs.readFileSync(filePath, 'utf8');
      let payload: unknown;
      try {
        payload = JSON.parse(rawJson);
      } catch (err) {
        throw new Error(`Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Campaign JSON must be an object with "name", "template", and "recipients"');
      }
      const result = await client.createCampaign(payload as Record<string, unknown>);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'approvals': {
      const status = getStringFlag(flags, 'status');
      const result = await client.requestJson('GET', '/api/v1/approvals', {
        query: { status },
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'campaigns': {
      const result = await client.requestJson('GET', '/api/v1/campaigns');
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'templates': {
      const result = await client.listTemplates();
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'skill': {
      const markdown = await client.requestText('/skill.md');
      process.stdout.write(markdown.endsWith('\n') ? markdown : `${markdown}\n`);
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". Run "whatsagent-cli --help" for usage.`);
  }
}

main().catch((err) => {
  if (err instanceof WhatsAgentHttpError) {
    process.stderr.write(`Error (${err.statusCode}): ${err.message}\n`);
    if (err.payload && typeof err.payload === 'object') {
      process.stderr.write(`${JSON.stringify(err.payload, null, 2)}\n`);
    }
  } else {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  process.exitCode = 1;
});
