import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppStore, DemoWhatsAppBridge, WhatsAgentService } from '../src/core';
import {
  detectAllAgentIntegrations,
  installAgentIntegration,
  uninstallAgentIntegration,
  type AgentInstallerPaths,
} from '../src/main/agent-installer';

describe('1-Click Agent Auto-Installer (Claude Cowork, Cursor, Gemini, Codex)', () => {
  let tmpDir: string;
  let service: WhatsAgentService;
  let installerPaths: AgentInstallerPaths;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsagent-installer-test-'));
    const store = new AppStore(':memory:');
    const demo = new DemoWhatsAppBridge();
    service = new WhatsAgentService({
      store,
      liveBridge: demo,
      demoBridge: demo,
      initialMode: 'demo',
      initialGatewayConfig: {
        host: '127.0.0.1',
        port: 47821,
        apiKey: store.getApiKey(),
        running: true,
        baseUrl: 'http://127.0.0.1:47821',
        mcpUrl: 'http://127.0.0.1:47821/mcp',
        openApiUrl: 'http://127.0.0.1:47821/openapi.json',
      },
    });

    const fakeResources = path.join(tmpDir, 'resources');
    const fakeScript = path.join(fakeResources, 'app.asar.unpacked', 'dist', 'cli', 'mcp-stdio.cjs');
    fs.mkdirSync(path.dirname(fakeScript), { recursive: true });
    fs.writeFileSync(fakeScript, '// bundled mcp stdio stub\n', 'utf8');

    installerPaths = {
      homeDir: path.join(tmpDir, 'home'),
      appDataDir: path.join(tmpDir, 'AppData', 'Roaming'),
      localAppDataDir: path.join(tmpDir, 'AppData', 'Local'),
      userDataDir: path.join(tmpDir, 'userData'),
      projectRoot: tmpDir,
      isPackaged: true,
      execPath: 'C:\\Program Files\\WhatsAgent\\WhatsAgent.exe',
      resourcesPath: fakeResources,
      platform: 'win32',
    };
  });

  afterEach(() => {
    service.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('installs Claude Cowork safely, preserves existing servers, creates backup, and uses ELECTRON_RUN_AS_NODE=1', async () => {
    const claudeDir = path.join(installerPaths.appDataDir!, 'Claude');
    const claudeConfigPath = path.join(claudeDir, 'claude_desktop_config.json');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      claudeConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            existingServer: { command: 'node', args: ['other.js'] },
          },
          theme: 'dark',
        },
        null,
        2,
      ),
      'utf8',
    );

    const before = detectAllAgentIntegrations(installerPaths);
    const claudeBefore = before.find((i) => i.id === 'claude-desktop')!;
    expect(claudeBefore.detected).toBe(true);
    expect(claudeBefore.configured).toBe(false);

    const res = await installAgentIntegration('claude-desktop', service, installerPaths);
    expect(res.configured).toBe(true);
    expect(res.agentProfileName).toBe('Claude Cowork');

    // Verify dedicated draft_only profile was created (not exposing master key)
    const profiles = service.listAgentProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].name).toBe('Claude Cowork');
    expect(profiles[0].scope).toBe('draft_only');

    // Verify timestamped backup exists (and contains no API key in filename)
    const claudeFiles = fs.readdirSync(claudeDir);
    const backups = claudeFiles.filter((f) => f.endsWith('.bak'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(backups[0]).not.toContain(profiles[0].apiKey);

    // Verify merged config preserves existingServer and theme, and uses ELECTRON_RUN_AS_NODE=1
    const written = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    expect(written.theme).toBe('dark');
    expect(written.mcpServers.existingServer).toEqual({ command: 'node', args: ['other.js'] });
    expect(written.mcpServers.whatsagent.command).toBe('C:\\Program Files\\WhatsAgent\\WhatsAgent.exe');
    expect(written.mcpServers.whatsagent.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(written.mcpServers.whatsagent.env.WHATSAGENT_API_KEY).toBe(profiles[0].apiKey);
    expect(written.mcpServers.whatsagent.env.WHATSAGENT_URL).toBe('http://127.0.0.1:47821');
    // Script copied to stable userData/bin/mcp-stdio.cjs
    expect(fs.existsSync(written.mcpServers.whatsagent.args[0])).toBe(true);

    // Detection now shows configured
    const after = detectAllAgentIntegrations(installerPaths);
    expect(after.find((i) => i.id === 'claude-desktop')!.configured).toBe(true);

    // Idempotent repeat install reuses same profile without duplicating
    const res2 = await installAgentIntegration('claude-desktop', service, installerPaths);
    expect(res2.configured).toBe(true);
    expect(service.listAgentProfiles()).toHaveLength(1);

    // Clean uninstall removes ONLY whatsagent
    await uninstallAgentIntegration('claude-desktop', installerPaths);
    const cleaned = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    expect(cleaned.mcpServers.whatsagent).toBeUndefined();
    expect(cleaned.mcpServers.existingServer).toEqual({ command: 'node', args: ['other.js'] });
  });

  it('writes to Claude-Data, MSIX Packages LocalCache, and standard APPDATA together and refuses invalid JSON', async () => {
    const claudeDataProfileDir = path.join(
      installerPaths.localAppDataDir!,
      'Claude-Data',
      'claude_abc123',
    );
    const msixPkgDir = path.join(installerPaths.localAppDataDir!, 'Packages', 'Claude_abc123');
    const stdDir = path.join(installerPaths.appDataDir!, 'Claude');
    fs.mkdirSync(claudeDataProfileDir, { recursive: true });
    fs.mkdirSync(msixPkgDir, { recursive: true });
    fs.mkdirSync(stdDir, { recursive: true });

    const claudeDataCfg = path.join(claudeDataProfileDir, 'claude_desktop_config.json');
    const msixCfg = path.join(
      msixPkgDir,
      'LocalCache',
      'Roaming',
      'Claude',
      'claude_desktop_config.json',
    );
    const stdCfg = path.join(stdDir, 'claude_desktop_config.json');

    // Seed existing server in Claude-Data config
    fs.writeFileSync(
      claudeDataCfg,
      JSON.stringify({ mcpServers: { memory: { command: 'npx', args: ['mem'] } } }),
      'utf8',
    );

    const res = await installAgentIntegration('claude-desktop', service, installerPaths);
    expect(res.writtenTargets?.map((t) => t.path)).toEqual(
      expect.arrayContaining([claudeDataCfg, msixCfg, stdCfg]),
    );

    // Verify all 3 files have whatsagent and Claude-Data preserved existing 'memory' server
    const cdJson = JSON.parse(fs.readFileSync(claudeDataCfg, 'utf8'));
    expect(cdJson.mcpServers.memory).toEqual({ command: 'npx', args: ['mem'] });
    expect(cdJson.mcpServers.whatsagent).toBeDefined();
    expect(JSON.parse(fs.readFileSync(msixCfg, 'utf8')).mcpServers.whatsagent).toBeDefined();
    expect(JSON.parse(fs.readFileSync(stdCfg, 'utf8')).mcpServers.whatsagent).toBeDefined();

    // Disconnect removes from all 3 locations
    await uninstallAgentIntegration('claude-desktop', installerPaths);
    expect(JSON.parse(fs.readFileSync(claudeDataCfg, 'utf8')).mcpServers.whatsagent).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(msixCfg, 'utf8')).mcpServers.whatsagent).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(stdCfg, 'utf8')).mcpServers.whatsagent).toBeUndefined();

    // Corrupt JSON must be refused with clear error naming the file path, without modifying anything
    fs.writeFileSync(claudeDataCfg, '{ broken json', 'utf8');
    await expect(
      installAgentIntegration('claude-desktop', service, installerPaths),
    ).rejects.toThrow(claudeDataCfg);
    expect(fs.readFileSync(claudeDataCfg, 'utf8')).toBe('{ broken json');
  });

  it('installs and uninstalls Cursor, Gemini CLI, and Codex configs cleanly', async () => {
    await installAgentIntegration('cursor', service, installerPaths);
    await installAgentIntegration('gemini-cli', service, installerPaths);
    await installAgentIntegration('codex', service, installerPaths);

    const status = detectAllAgentIntegrations(installerPaths);
    expect(status.find((i) => i.id === 'cursor')!.configured).toBe(true);
    expect(status.find((i) => i.id === 'gemini-cli')!.configured).toBe(true);
    expect(status.find((i) => i.id === 'codex')!.configured).toBe(true);

    await uninstallAgentIntegration('cursor', installerPaths);
    await uninstallAgentIntegration('gemini-cli', installerPaths);
    await uninstallAgentIntegration('codex', installerPaths);

    const after = detectAllAgentIntegrations(installerPaths);
    expect(after.find((i) => i.id === 'cursor')!.configured).toBe(false);
    expect(after.find((i) => i.id === 'gemini-cli')!.configured).toBe(false);
    expect(after.find((i) => i.id === 'codex')!.configured).toBe(false);
  });

  it('supports manually pointing to a custom Claude config file or folder, and base64 PDF attachments', async () => {
    const customDir = path.join(tmpDir, 'CustomWorkClaude');
    fs.mkdirSync(customDir, { recursive: true });

    // Pointing at a folder writes claude_desktop_config.json inside it
    const res = await installAgentIntegration('claude-desktop', service, installerPaths, customDir);
    const expectedPath = path.join(customDir, 'claude_desktop_config.json');
    expect(res.configPath).toBe(expectedPath);
    expect(JSON.parse(fs.readFileSync(expectedPath, 'utf8')).mcpServers.whatsagent).toBeDefined();

    // Verify AI can queue a PDF attachment directly via contentBase64
    const pdfBytes = Buffer.from('%PDF-1.4\n% WhatsAgent test permission slip\n', 'utf8');
    const approval = await service.queueMessage({
      recipient: '+447700900111',
      message: 'Please find the permission slip attached.',
      attachments: [
        {
          contentBase64: pdfBytes.toString('base64'),
          filename: 'ice-skating-slip.pdf',
          mimeType: 'application/pdf',
        },
      ],
      agentName: 'Claude Cowork',
    });
    expect(approval.status).toBe('pending');
    expect(approval.attachments).toHaveLength(1);
    expect(approval.attachments![0].filename).toBe('ice-skating-slip.pdf');
    expect(approval.attachments![0].mimeType).toBe('application/pdf');
    expect(fs.existsSync(approval.attachments![0].filePath)).toBe(true);
  });
});
