import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentConfigTarget,
  AgentInstallResult,
  AgentIntegrationId,
  AgentIntegrationStatus,
  AgentRestartResult,
  GatewayConfig,
} from '../shared/types';
import type { IWhatsAgentService } from '../shared/service-interface';

const execFileAsync = promisify(execFile);

export interface AgentInstallerPaths {
  homeDir?: string;
  appDataDir?: string;
  localAppDataDir?: string;
  userDataDir: string;
  projectRoot: string;
  isPackaged: boolean;
  execPath: string;
  resourcesPath?: string;
  platform?: NodeJS.Platform;
}

interface IntegrationMeta {
  id: AgentIntegrationId;
  name: string;
  subtitle: string;
  profileName: string;
  recommended?: boolean;
  supportsAutoRestart?: boolean;
  restartHint: string;
}

const INTEGRATIONS: IntegrationMeta[] = [
  {
    id: 'claude-desktop',
    name: 'Claude Desktop / Cowork',
    subtitle: 'Talk to Claude naturally to read chats, draft replies, and queue parent updates.',
    profileName: 'Claude Cowork',
    recommended: true,
    supportsAutoRestart: true,
    restartHint:
      'Quit Claude completely from the system tray (right-click icon → Quit), then reopen Claude.',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    subtitle: 'Connect Cursor Composer & Agent mode to WhatsAgent via local MCP.',
    profileName: 'Cursor Agent',
    restartHint: 'Reload Cursor (or open Settings → MCP and click Refresh).',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    subtitle: 'Give Gemini CLI access to WhatsApp chats and approval-guarded messaging.',
    profileName: 'Gemini CLI',
    restartHint: 'Start a new Gemini CLI session to load the WhatsAgent tools.',
  },
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    subtitle: 'Register WhatsAgent as an MCP server inside your Codex configuration.',
    profileName: 'Codex CLI',
    restartHint: 'Start a new Codex session to pick up the WhatsAgent MCP server.',
  },
];

function getPlatform(paths: AgentInstallerPaths): NodeJS.Platform {
  return paths.platform ?? process.platform;
}

function getHomeDir(paths: AgentInstallerPaths): string {
  return paths.homeDir ?? os.homedir();
}

function getAppDataDir(paths: AgentInstallerPaths): string {
  if (paths.appDataDir) return paths.appDataDir;
  return process.env.APPDATA || path.join(getHomeDir(paths), 'AppData', 'Roaming');
}

function getLocalAppDataDir(paths: AgentInstallerPaths): string {
  if (paths.localAppDataDir) return paths.localAppDataDir;
  return process.env.LOCALAPPDATA || path.join(getHomeDir(paths), 'AppData', 'Local');
}

/**
 * Finds all Claude Desktop / Cowork config locations.
 * On Windows, Claude Desktop may read from:
 *  1. %LOCALAPPDATA%\Claude-Data\claude_*\claude_desktop_config.json (2026 MSIX / Cowork active data dir)
 *  2. %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\claude_desktop_config.json (MSIX LocalCache)
 *  3. %APPDATA%\Claude\claude_desktop_config.json (Standard Squirrel/NSIS installer)
 */
export function resolveClaudeConfigPaths(paths: AgentInstallerPaths): {
  primary: string;
  allTargets: AgentConfigTarget[];
  detected: boolean;
} {
  const plat = getPlatform(paths);
  const home = getHomeDir(paths);

  if (plat === 'win32') {
    const targets: AgentConfigTarget[] = [];
    const seen = new Set<string>();
    const addTarget = (label: string, targetPath: string) => {
      const key = targetPath.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      targets.push({ label, path: targetPath });
    };

    const localAppData = getLocalAppDataDir(paths);
    const appData = getAppDataDir(paths);
    let detected = false;

    // 1. Active 2026 Claude Desktop / Cowork folder: %LOCALAPPDATA%\Claude-Data\claude_*
    const claudeDataDir = path.join(localAppData, 'Claude-Data');
    try {
      if (fs.existsSync(claudeDataDir)) {
        const entries = fs.readdirSync(claudeDataDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && /^claude_/i.test(entry.name)) {
            detected = true;
            addTarget(
              'Claude Cowork (Claude-Data)',
              path.join(claudeDataDir, entry.name, 'claude_desktop_config.json'),
            );
          }
        }
      }
    } catch {
      // Ignore permission errors scanning Claude-Data
    }

    // 2. Microsoft Store MSIX LocalCache: %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude
    const packagesDir = path.join(localAppData, 'Packages');
    try {
      if (fs.existsSync(packagesDir)) {
        const entries = fs.readdirSync(packagesDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && /^Claude_/i.test(entry.name)) {
            detected = true;
            addTarget(
              'Microsoft Store (LocalCache)',
              path.join(
                packagesDir,
                entry.name,
                'LocalCache',
                'Roaming',
                'Claude',
                'claude_desktop_config.json',
              ),
            );
          }
        }
      }
    } catch {
      // Ignore permission errors scanning Packages dir
    }

    // 3. Standard installer: %APPDATA%\Claude\claude_desktop_config.json
    const standardDir = path.join(appData, 'Claude');
    const standardFile = path.join(standardDir, 'claude_desktop_config.json');
    const localClaudeDir = path.join(localAppData, 'AnthropicClaude');
    if (fs.existsSync(standardDir) || fs.existsSync(standardFile) || fs.existsSync(localClaudeDir)) {
      detected = true;
    }
    if (targets.length === 0 || fs.existsSync(standardDir) || fs.existsSync(standardFile)) {
      addTarget('Standard install (%APPDATA%)', standardFile);
    }

    const existingPrimary = targets.find((t) => fs.existsSync(t.path)) ?? targets[0];
    return { primary: existingPrimary.path, allTargets: targets, detected };
  }

  if (plat === 'darwin') {
    const dir = path.join(home, 'Library', 'Application Support', 'Claude');
    const file = path.join(dir, 'claude_desktop_config.json');
    const detected =
      fs.existsSync(dir) || fs.existsSync(file) || fs.existsSync('/Applications/Claude.app');
    return {
      primary: file,
      allTargets: [{ label: 'macOS Claude Desktop', path: file }],
      detected,
    };
  }

  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const dir = path.join(xdg, 'Claude');
  const file = path.join(dir, 'claude_desktop_config.json');
  const detected = fs.existsSync(dir) || fs.existsSync(file);
  return {
    primary: file,
    allTargets: [{ label: 'Linux Claude Desktop', path: file }],
    detected,
  };
}

export function resolveConfigLocation(
  id: AgentIntegrationId,
  paths: AgentInstallerPaths,
): { primary: string; allTargets: AgentConfigTarget[]; detected: boolean } {
  const home = getHomeDir(paths);

  switch (id) {
    case 'claude-desktop':
      return resolveClaudeConfigPaths(paths);
    case 'cursor': {
      const dir = path.join(home, '.cursor');
      const file = path.join(dir, 'mcp.json');
      return {
        primary: file,
        allTargets: [{ label: 'Cursor MCP Config', path: file }],
        detected: fs.existsSync(dir) || fs.existsSync(file),
      };
    }
    case 'gemini-cli': {
      const dir = path.join(home, '.gemini');
      const file = path.join(dir, 'settings.json');
      return {
        primary: file,
        allTargets: [{ label: 'Gemini CLI Settings', path: file }],
        detected: fs.existsSync(dir) || fs.existsSync(file),
      };
    }
    case 'codex': {
      const dir = path.join(home, '.codex');
      const file = path.join(dir, 'config.toml');
      return {
        primary: file,
        allTargets: [{ label: 'Codex Config', path: file }],
        detected: fs.existsSync(dir) || fs.existsSync(file),
      };
    }
  }
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${filePath}: ${detail}. Fix this file before connecting.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${filePath}.`);
  }
  return parsed as Record<string, unknown>;
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  // Create a timestamped safety backup before modifying an existing config file
  if (fs.existsSync(filePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = `${filePath}.${stamp}.bak`;
    try {
      fs.copyFileSync(filePath, backupPath);
    } catch {
      // Non-fatal backup error
    }
  }

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Windows fallback if file is temporarily locked by another reader
    fs.copyFileSync(tmpPath, filePath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function isJsonConfigConfigured(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const obj = readJsonObjectSafe(filePath);
    const servers = obj.mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return false;
    return Boolean((servers as Record<string, unknown>).whatsagent);
  } catch {
    return false;
  }
}

function isTomlConfigConfigured(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    return /^\s*\[mcp_servers\.whatsagent\]\s*$/m.test(raw);
  } catch {
    return false;
  }
}

function findSystemNodeBinary(plat: NodeJS.Platform): string | null {
  try {
    if (plat === 'win32') {
      const out = execFileSync('where.exe', ['node'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      const first = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && fs.existsSync(line));
      return first ?? null;
    }
    const out = execFileSync('which', ['node'], { encoding: 'utf8', timeout: 3000 });
    const first = out.trim().split(/\r?\n/)[0]?.trim();
    return first && fs.existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the bundled self-contained mcp-stdio.cjs script and copies it to a
 * permanent location under userData/bin/mcp-stdio.cjs so external apps (like
 * Claude Desktop) always have a stable, zero-Node-dependency script path.
 */
export function resolveStdioLaunchCommand(paths: AgentInstallerPaths): {
  command: string;
  args: string[];
  extraEnv: Record<string, string>;
} {
  const candidateScripts: string[] = [];

  if (paths.isPackaged && paths.resourcesPath) {
    candidateScripts.push(
      path.join(paths.resourcesPath, 'app.asar.unpacked', 'dist', 'cli', 'mcp-stdio.cjs'),
    );
  }
  candidateScripts.push(
    path.join(paths.projectRoot, 'dist', 'cli', 'mcp-stdio.cjs'),
    path.join(paths.projectRoot, 'dist', 'cli', 'mcp-stdio.js'),
  );

  const sourceScript = candidateScripts.find((p) => fs.existsSync(p)) ?? candidateScripts[0];

  let stableScriptPath = sourceScript;
  if (sourceScript.endsWith('.cjs') && fs.existsSync(sourceScript)) {
    try {
      const binDir = path.join(paths.userDataDir, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const targetScript = path.join(binDir, 'mcp-stdio.cjs');
      fs.copyFileSync(sourceScript, targetScript);
      stableScriptPath = targetScript;
    } catch {
      // Fall back to sourceScript directly if copy fails
    }
  }

  // Determine runtime binary:
  // - If packaged AND not running from a temporary portable extraction folder, use
  //   WhatsAgent's own bundled Electron executable with ELECTRON_RUN_AS_NODE=1 so
  //   computers without Node.js installed work seamlessly!
  const tmpDir = os.tmpdir().toLowerCase();
  const execLower = paths.execPath.toLowerCase();
  const runningFromTemp = tmpDir.length > 0 && execLower.startsWith(tmpDir);

  if (paths.isPackaged && !runningFromTemp) {
    return {
      command: paths.execPath,
      args: [stableScriptPath],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  // Dev mode or portable temp extraction: prefer absolute system node path if installed;
  // otherwise use bundled WhatsAgent.exe with ELECTRON_RUN_AS_NODE=1 so work PCs without
  // Node.js still work seamlessly while WhatsAgent is running!
  const systemNode = findSystemNodeBinary(getPlatform(paths));
  if (systemNode) {
    return {
      command: systemNode,
      args: [stableScriptPath],
      extraEnv: {},
    };
  }

  if (paths.isPackaged) {
    return {
      command: paths.execPath,
      args: [stableScriptPath],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  return {
    command: 'node',
    args: [stableScriptPath],
    extraEnv: {},
  };
}

export function detectAllAgentIntegrations(
  paths: AgentInstallerPaths,
): AgentIntegrationStatus[] {
  return INTEGRATIONS.map((meta) => {
    const loc = resolveConfigLocation(meta.id, paths);
    const targets: AgentConfigTarget[] = loc.allTargets.map((target) => ({
      label: target.label,
      path: target.path,
      configured:
        meta.id === 'codex'
          ? isTomlConfigConfigured(target.path)
          : isJsonConfigConfigured(target.path),
    }));
    // Consider configured only if all detected targets (or at least primary when none exist) have the entry
    const configured = targets.length > 0 && targets.every((t) => t.configured);

    return {
      id: meta.id,
      name: meta.name,
      subtitle: meta.subtitle,
      recommended: meta.recommended,
      detected: loc.detected,
      configured,
      configPath: loc.primary,
      targets,
      restartHint: meta.restartHint,
      supportsAutoRestart: meta.supportsAutoRestart,
    };
  });
}

async function ensureScopedAgentProfile(
  service: IWhatsAgentService,
  profileName: string,
): Promise<{ name: string; apiKey: string }> {
  const existing = service
    .listAgentProfiles()
    .find((p) => p.name.toLowerCase() === profileName.toLowerCase());

  if (existing) {
    if (!existing.enabled) {
      await service.updateAgentProfile(existing.id, { enabled: true }, 'ui-quick-connect');
    }
    return { name: existing.name, apiKey: existing.apiKey };
  }

  const created = await service.createAgentProfile(
    {
      name: profileName,
      description: `Auto-connected via WhatsAgent 1-Click Connect`,
      scope: 'draft_only',
    },
    'ui-quick-connect',
  );
  return { name: created.name, apiKey: created.apiKey };
}

function upsertTomlWhatsAgentBlock(existingContent: string, mcpUrl: string, apiKey: string): string {
  const block = [
    '[mcp_servers.whatsagent]',
    `url = "${mcpUrl}"`,
    `bearer_token_env_var = "WHATSAGENT_API_KEY"`,
    `# Direct header auth for immediate use:`,
    `http_headers = { Authorization = "Bearer ${apiKey}" }`,
  ].join('\n');

  const sectionRegex =
    /(?:^|\r?\n)\[mcp_servers\.whatsagent\][\s\S]*?(?=(?:\r?\n\[[^\]]+\])|$)/m;

  if (sectionRegex.test(existingContent)) {
    return existingContent.replace(sectionRegex, `\n${block}`).trimStart() + '\n';
  }

  const trimmed = existingContent.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

function removeTomlWhatsAgentBlock(existingContent: string): string {
  const sectionRegex =
    /(?:^|\r?\n)\[mcp_servers\.whatsagent\][\s\S]*?(?=(?:\r?\n\[[^\]]+\])|$)/m;
  return existingContent.replace(sectionRegex, '').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function normalizeCustomConfigPath(id: AgentIntegrationId, chosenPath: string): string {
  const trimmed = chosenPath.trim();
  if (!trimmed) {
    throw new Error('Custom config path cannot be empty.');
  }
  const resolved = path.resolve(trimmed);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      switch (id) {
        case 'claude-desktop':
          return path.join(resolved, 'claude_desktop_config.json');
        case 'cursor':
          return path.join(resolved, 'mcp.json');
        case 'gemini-cli':
          return path.join(resolved, 'settings.json');
        case 'codex':
          return path.join(resolved, 'config.toml');
      }
    }
  } catch {
    // Fall through to treat as file path
  }
  return resolved;
}

export async function installAgentIntegration(
  id: AgentIntegrationId,
  service: IWhatsAgentService,
  paths: AgentInstallerPaths,
  customConfigPath?: string,
): Promise<AgentInstallResult> {
  const meta = INTEGRATIONS.find((item) => item.id === id);
  if (!meta) {
    throw new Error(`Unknown integration "${id}"`);
  }

  const gateway: GatewayConfig = service.getGatewayConfig();
  const loc = resolveConfigLocation(id, paths);
  const profile = await ensureScopedAgentProfile(service, meta.profileName);

  const targetsToWrite: AgentConfigTarget[] = customConfigPath?.trim()
    ? [
        {
          label: 'Custom location',
          path: normalizeCustomConfigPath(id, customConfigPath),
        },
      ]
    : loc.allTargets;

  const writtenTargets: AgentConfigTarget[] = [];

  if (id === 'claude-desktop') {
    const launch = resolveStdioLaunchCommand(paths);
    const serverEntry = {
      command: launch.command,
      args: launch.args,
      env: {
        ...launch.extraEnv,
        WHATSAGENT_URL: gateway.baseUrl,
        WHATSAGENT_API_KEY: profile.apiKey,
        WHATSAGENT_AGENT_NAME: profile.name,
      },
    };

    // Validate every target's existing JSON before writing any file
    const parsedTargets = targetsToWrite.map((target) => ({
      target,
      obj: readJsonObjectSafe(target.path),
    }));

    for (const { target, obj } of parsedTargets) {
      const existingServers =
        obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
          ? { ...(obj.mcpServers as Record<string, unknown>) }
          : {};
      existingServers.whatsagent = serverEntry;
      obj.mcpServers = existingServers;
      writeFileAtomically(target.path, `${JSON.stringify(obj, null, 2)}\n`);
      writtenTargets.push({ label: target.label, path: target.path, configured: true });
    }
  } else if (id === 'cursor') {
    const target = targetsToWrite[0];
    const obj = readJsonObjectSafe(target.path);
    const existingServers =
      obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
        ? { ...(obj.mcpServers as Record<string, unknown>) }
        : {};
    existingServers.whatsagent = {
      url: gateway.mcpUrl,
      headers: {
        Authorization: `Bearer ${profile.apiKey}`,
      },
    };
    obj.mcpServers = existingServers;
    writeFileAtomically(target.path, `${JSON.stringify(obj, null, 2)}\n`);
    writtenTargets.push({ label: target.label, path: target.path, configured: true });
  } else if (id === 'gemini-cli') {
    const target = targetsToWrite[0];
    const obj = readJsonObjectSafe(target.path);
    const existingServers =
      obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
        ? { ...(obj.mcpServers as Record<string, unknown>) }
        : {};
    existingServers.whatsagent = {
      httpUrl: gateway.mcpUrl,
      headers: {
        Authorization: `Bearer ${profile.apiKey}`,
      },
    };
    obj.mcpServers = existingServers;
    writeFileAtomically(target.path, `${JSON.stringify(obj, null, 2)}\n`);
    writtenTargets.push({ label: target.label, path: target.path, configured: true });
  } else if (id === 'codex') {
    const target = targetsToWrite[0];
    const existing = fs.existsSync(target.path) ? fs.readFileSync(target.path, 'utf8') : '';
    const updated = upsertTomlWhatsAgentBlock(existing, gateway.mcpUrl, profile.apiKey);
    writeFileAtomically(target.path, updated);
    writtenTargets.push({ label: target.label, path: target.path, configured: true });
  }

  return {
    id,
    configured: true,
    configPath: writtenTargets[0]?.path ?? loc.primary,
    writtenTargets,
    agentProfileName: profile.name,
    message: `Connected ${meta.name} (${writtenTargets.map((t) => t.label).join(', ')}) with "${profile.name}" Draft-Only safety.`,
    restartHint: meta.restartHint,
  };
}

export async function uninstallAgentIntegration(
  id: AgentIntegrationId,
  paths: AgentInstallerPaths,
): Promise<AgentInstallResult> {
  const meta = INTEGRATIONS.find((item) => item.id === id);
  if (!meta) {
    throw new Error(`Unknown integration "${id}"`);
  }

  const loc = resolveConfigLocation(id, paths);

  if (id === 'codex') {
    if (fs.existsSync(loc.primary)) {
      const existing = fs.readFileSync(loc.primary, 'utf8');
      writeFileAtomically(loc.primary, removeTomlWhatsAgentBlock(existing));
    }
  } else {
    for (const target of loc.allTargets) {
      if (!fs.existsSync(target.path)) continue;
      const obj = readJsonObjectSafe(target.path);
      if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
        const servers = { ...(obj.mcpServers as Record<string, unknown>) };
        delete servers.whatsagent;
        obj.mcpServers = servers;
        writeFileAtomically(target.path, `${JSON.stringify(obj, null, 2)}\n`);
      }
    }
  }

  return {
    id,
    configured: false,
    configPath: loc.primary,
    message: `Disconnected WhatsAgent from ${meta.name}.`,
    restartHint: meta.restartHint,
  };
}

/**
 * Attempts a friendly 1-click restart of Claude Desktop on Windows/macOS so
 * non-technical users don't have to hunt for the system tray icon.
 */
export async function restartClaudeDesktop(): Promise<AgentRestartResult> {
  try {
    if (process.platform === 'win32') {
      // Find Claude executable path if running, or standard Squirrel install path
      const script = `
        $proc = Get-Process -Name 'Claude' -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
        $exePath = if ($proc) { $proc.Path } else { $null }
        if (-not $exePath) {
          $candidate = Join-Path $env:LOCALAPPDATA 'AnthropicClaude\\Claude.exe'
          if (Test-Path $candidate) { $exePath = $candidate }
        }
        Stop-Process -Name 'Claude' -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 1200
        if ($exePath -and (Test-Path $exePath)) {
          Start-Process -FilePath $exePath
          Write-Output "RESTARTED:$exePath"
        } else {
          $pkg = Get-AppxPackage -Name '*Claude*' -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($pkg) {
            Start-Process ("shell:AppsFolder\\" + $pkg.PackageFamilyName + "!Claude")
            Write-Output "RESTARTED:MSIX"
          } else {
            Write-Output "STOPPED_ONLY"
          }
        }
      `;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 12_000 },
      );
      if (stdout.includes('RESTARTED:')) {
        return {
          restarted: true,
          message: 'Claude Desktop restarted! Open your chat and WhatsAgent tools will be ready.',
        };
      }
      return {
        restarted: false,
        message: 'Closed Claude Desktop. Please click the Claude app icon to reopen it.',
      };
    }

    if (process.platform === 'darwin') {
      await execFileAsync('osascript', ['-e', 'tell application "Claude" to quit']).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await execFileAsync('open', ['-a', 'Claude']);
      return {
        restarted: true,
        message: 'Claude Desktop restarted! WhatsAgent tools are now active.',
      };
    }

    return {
      restarted: false,
      message: 'Please quit and reopen Claude Desktop to activate WhatsAgent.',
    };
  } catch {
    return {
      restarted: false,
      message:
        'Saved! Please right-click Claude in your system tray → Quit, then reopen Claude.',
    };
  }
}
