import fs from 'node:fs';
import path from 'node:path';
import { app, clipboard, dialog, ipcMain } from 'electron';
import type { AgentIntegrationId, BridgeMode, MessageAttachment } from '../shared/types';
import type {
  CreateAgentProfileInput,
  CreateCampaignInput,
  CreateTemplateInput,
  CreateWebhookInput,
  SimulateIncomingInput,
  UpdateAgentProfileInput,
  UpdateSafetySettingsInput,
} from '../shared/schemas';
import type { IWhatsAgentService } from '../shared/service-interface';
import { generateAgentConfigs } from '../gateway';
import {
  detectAllAgentIntegrations,
  installAgentIntegration,
  restartClaudeDesktop,
  uninstallAgentIntegration,
  type AgentInstallerPaths,
} from './agent-installer';
import type { SidebarMode, WindowManager } from './window-manager';

export interface RegisterIpcOptions {
  service: IWhatsAgentService;
  windowManager: WindowManager;
  projectRoot?: string;
}

const IPC_CHANNELS = [
  'whatsagent:getSnapshot',
  'whatsagent:setBridgeMode',
  'whatsagent:updateSettings',
  'whatsagent:editApproval',
  'whatsagent:approveItem',
  'whatsagent:rejectItem',
  'whatsagent:approveAllPending',
  'whatsagent:approveCampaign',
  'whatsagent:pauseCampaign',
  'whatsagent:resumeCampaign',
  'whatsagent:cancelCampaign',
  'whatsagent:createManualCampaign',
  'whatsagent:pickAttachmentFile',
  'whatsagent:rotateMasterApiKey',
  'whatsagent:createTemplate',
  'whatsagent:deleteTemplate',
  'whatsagent:createAgentProfile',
  'whatsagent:updateAgentProfile',
  'whatsagent:deleteAgentProfile',
  'whatsagent:createWebhook',
  'whatsagent:toggleWebhook',
  'whatsagent:deleteWebhook',
  'whatsagent:simulateIncomingMessage',
  'whatsagent:openChat',
  'whatsagent:reloadWhatsApp',
  'whatsagent:setSidebarWidth',
  'whatsagent:getAgentConfigs',
  'whatsagent:getAgentIntegrations',
  'whatsagent:installAgentIntegration',
  'whatsagent:uninstallAgentIntegration',
  'whatsagent:pickAgentConfigPath',
  'whatsagent:restartClaudeDesktop',
  'whatsagent:copyToClipboard',
  'whatsagent:triggerDemoCampaign',
] as const;

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.zip': 'application/zip',
};

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_MIME[ext] || 'application/octet-stream';
}

export function registerIpcHandlers(options: RegisterIpcOptions): () => void {
  const { service, windowManager, projectRoot } = options;

  for (const channel of IPC_CHANNELS) {
    ipcMain.removeHandler(channel);
  }

  ipcMain.handle('whatsagent:getSnapshot', async () => {
    return service.getSnapshot();
  });

  ipcMain.handle('whatsagent:setBridgeMode', async (_event, mode: BridgeMode) => {
    if (mode !== 'whatsapp-web' && mode !== 'demo') {
      throw new Error(`Unsupported bridge mode: ${String(mode)}`);
    }
    return service.setBridgeMode(mode);
  });

  ipcMain.handle(
    'whatsagent:updateSettings',
    async (_event, patch: UpdateSafetySettingsInput) => {
      return service.updateSettings(patch, 'control-center');
    },
  );

  ipcMain.handle(
    'whatsagent:editApproval',
    async (_event, id: string, message: string, scheduledFor?: string | null) => {
      return service.editApproval(id, message, scheduledFor);
    },
  );

  ipcMain.handle('whatsagent:approveItem', async (_event, id: string) => {
    return service.approveItem(id);
  });

  ipcMain.handle('whatsagent:rejectItem', async (_event, id: string, reason?: string) => {
    return service.rejectItem(id, reason);
  });

  ipcMain.handle('whatsagent:approveAllPending', async () => {
    return service.approveAllPending();
  });

  ipcMain.handle('whatsagent:approveCampaign', async (_event, campaignId: string) => {
    return service.approveCampaign(campaignId);
  });

  ipcMain.handle('whatsagent:pauseCampaign', async (_event, campaignId: string) => {
    return service.pauseCampaign(campaignId);
  });

  ipcMain.handle('whatsagent:resumeCampaign', async (_event, campaignId: string) => {
    return service.resumeCampaign(campaignId);
  });

  ipcMain.handle('whatsagent:cancelCampaign', async (_event, campaignId: string) => {
    return service.cancelCampaign(campaignId);
  });

  ipcMain.handle(
    'whatsagent:createManualCampaign',
    async (_event, input: CreateCampaignInput) => {
      return service.createCampaign({
        ...input,
        agentName: input.agentName || 'control-center',
      });
    },
  );

  ipcMain.handle('whatsagent:pickAttachmentFile', async (): Promise<MessageAttachment | null> => {
    const win = windowManager.getWindow();
    const openOptions: Electron.OpenDialogOptions = {
      title: 'Select Attachment for WhatsApp',
      properties: ['openFile'],
      filters: [
        {
          name: 'Documents & Images',
          extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'doc', 'docx', 'xlsx', 'csv', 'txt'],
        },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
        { name: 'PDF Documents', extensions: ['pdf'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    };

    const result = win
      ? await dialog.showOpenDialog(win, openOptions)
      : await dialog.showOpenDialog(openOptions);

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const filePath = result.filePaths[0];
    const stat = await fs.promises.stat(filePath);
    const maxMb = service.getSettings().maxAttachmentSizeMb || 16;
    const maxBytes = maxMb * 1024 * 1024;
    if (stat.size > maxBytes) {
      throw new Error(
        `File exceeds maximum attachment size of ${maxMb} MB (${(stat.size / (1024 * 1024)).toFixed(1)} MB).`,
      );
    }

    return {
      filePath,
      filename: path.basename(filePath),
      mimeType: guessMimeType(filePath),
      sizeBytes: stat.size,
    };
  });

  ipcMain.handle('whatsagent:rotateMasterApiKey', async () => {
    return service.rotateMasterApiKey('control-center');
  });

  ipcMain.handle('whatsagent:createTemplate', async (_event, input: CreateTemplateInput) => {
    return service.createTemplate(input, 'control-center');
  });

  ipcMain.handle('whatsagent:deleteTemplate', async (_event, id: string) => {
    await service.deleteTemplate(id, 'control-center');
  });

  ipcMain.handle(
    'whatsagent:createAgentProfile',
    async (_event, input: CreateAgentProfileInput) => {
      return service.createAgentProfile(input, 'control-center');
    },
  );

  ipcMain.handle(
    'whatsagent:updateAgentProfile',
    async (_event, id: string, patch: UpdateAgentProfileInput) => {
      return service.updateAgentProfile(id, patch, 'control-center');
    },
  );

  ipcMain.handle('whatsagent:deleteAgentProfile', async (_event, id: string) => {
    await service.deleteAgentProfile(id, 'control-center');
  });

  ipcMain.handle('whatsagent:createWebhook', async (_event, input: CreateWebhookInput) => {
    return service.createWebhook(input, 'control-center');
  });

  ipcMain.handle(
    'whatsagent:toggleWebhook',
    async (_event, id: string, enabled: boolean) => {
      return service.toggleWebhook(id, enabled, 'control-center');
    },
  );

  ipcMain.handle('whatsagent:deleteWebhook', async (_event, id: string) => {
    await service.deleteWebhook(id, 'control-center');
  });

  ipcMain.handle(
    'whatsagent:simulateIncomingMessage',
    async (_event, input: SimulateIncomingInput) => {
      return service.simulateIncomingMessage(input);
    },
  );

  ipcMain.handle('whatsagent:openChat', async (_event, chatId: string) => {
    await service.openChatInWhatsApp(chatId);
  });

  ipcMain.handle('whatsagent:reloadWhatsApp', async () => {
    windowManager.reloadWhatsApp();
  });

  ipcMain.handle(
    'whatsagent:setSidebarWidth',
    async (_event, widthOrMode: number | SidebarMode) => {
      return windowManager.setSidebarWidth(widthOrMode);
    },
  );

  ipcMain.handle('whatsagent:getAgentConfigs', async () => {
    return generateAgentConfigs(service.getGatewayConfig(), projectRoot);
  });

  const buildInstallerPaths = (): AgentInstallerPaths => ({
    userDataDir: app.getPath('userData'),
    projectRoot: projectRoot ?? path.resolve(__dirname, '../..'),
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
  });

  ipcMain.handle('whatsagent:getAgentIntegrations', async () => {
    return detectAllAgentIntegrations(buildInstallerPaths());
  });

  ipcMain.handle(
    'whatsagent:installAgentIntegration',
    async (_event, id: AgentIntegrationId, customConfigPath?: string) => {
      return installAgentIntegration(id, service, buildInstallerPaths(), customConfigPath);
    },
  );

  ipcMain.handle(
    'whatsagent:pickAgentConfigPath',
    async (_event, id: AgentIntegrationId) => {
      const parentWindow = windowManager.getWindow() ?? undefined;
      const isToml = id === 'codex';
      const titleMap: Record<AgentIntegrationId, string> = {
        'claude-desktop': 'Select Claude Desktop config file (claude_desktop_config.json)',
        cursor: 'Select Cursor MCP config file (mcp.json)',
        'gemini-cli': 'Select Gemini CLI settings file (settings.json)',
        codex: 'Select Codex config file (config.toml)',
      };
      const dialogOpts: Electron.OpenDialogOptions = {
        title: titleMap[id] ?? 'Select AI config file',
        properties: ['openFile'],
        filters: isToml
          ? [
              { name: 'TOML Config', extensions: ['toml'] },
              { name: 'All Files', extensions: ['*'] },
            ]
          : [
              { name: 'JSON Config', extensions: ['json'] },
              { name: 'All Files', extensions: ['*'] },
            ],
      };
      const result = parentWindow
        ? await dialog.showOpenDialog(parentWindow, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    },
  );

  ipcMain.handle(
    'whatsagent:uninstallAgentIntegration',
    async (_event, id: AgentIntegrationId) => {
      return uninstallAgentIntegration(id, buildInstallerPaths());
    },
  );

  ipcMain.handle('whatsagent:restartClaudeDesktop', async () => {
    return restartClaudeDesktop();
  });

  ipcMain.handle('whatsagent:copyToClipboard', async (_event, text: string) => {
    clipboard.writeText(String(text ?? ''));
  });

  ipcMain.handle('whatsagent:triggerDemoCampaign', async () => {
    if (service.getBridgeMode() !== 'demo') {
      throw new Error('Switch to Demo Sandbox mode before running the sample demo task.');
    }

    const campaign = await service.createCampaign({
      name: 'Ice Skating Trip Parents — Saturday Reminder',
      agentName: 'claude-desktop',
      template:
        'Hi {{name}}! Quick reminder for Saturday’s Year 5 Ice Skating Trip at Alexandra Palace: {{student}}’s skate size is noted as {{skateSize}}. Please drop off at the school gate by 9:15 AM with warm gloves and thick socks!',
      minDelayMs: 1200,
      maxDelayMs: 2600,
      recipients: [
        {
          recipientId: '447700900111@c.us',
          phoneNumber: '+447700900111',
          name: 'Sarah Jenkins',
          variables: { student: 'Leo', skateSize: 'UK 2' },
        },
        {
          recipientId: '447700900222@c.us',
          phoneNumber: '+447700900222',
          name: 'David Chen',
          variables: { student: 'Maya', skateSize: 'UK 1' },
        },
        {
          recipientId: '447700900333@c.us',
          phoneNumber: '+447700900333',
          name: 'Priya Patel',
          variables: { student: 'Aarav', skateSize: 'UK 2.5' },
        },
        {
          recipientId: '447700900444@c.us',
          phoneNumber: '+447700900444',
          name: 'Marcus Okonkwo',
          variables: { student: 'Toby', skateSize: 'UK 3' },
        },
        {
          recipientId: '447700900555@c.us',
          phoneNumber: '+447700900555',
          name: 'Hannah Al-Mansoor',
          variables: { student: 'Zayd', skateSize: 'UK 2' },
        },
        {
          phoneNumber: '+447700900999',
          name: 'Claire Brooks (New Parent)',
          variables: { student: 'Oliver', skateSize: 'UK 1.5' },
        },
      ],
    });

    const singleApproval = await service.queueMessage({
      recipient: '447700900666@c.us',
      recipientName: 'Ms. Rebecca Thornton',
      message:
        'Hi Ms. Thornton — just confirming we have all 6 parent skate sizes collected for Saturday’s trip. Let me know if you need the full chaperone headcount before Friday noon!',
      agentName: 'claude-desktop',
    });

    const twoHoursLaterIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const scheduledApproval = await service.queueMessage({
      recipient: '447700900777@c.us',
      recipientName: 'Claire Gallagher',
      message:
        'Hi Claire! Following up on the PTA rink booking invoice — could you confirm the coach deposit receipt before we lock in final parent numbers?',
      scheduledFor: twoHoursLaterIso,
      agentName: 'claude-desktop',
    });

    return { campaign, singleApproval, scheduledApproval };
  });

  const unsubscribe = service.onChange((snapshot) => {
    windowManager.sendToPanel('whatsagent:snapshot', snapshot);
  });

  return () => {
    unsubscribe();
    for (const channel of IPC_CHANNELS) {
      ipcMain.removeHandler(channel);
    }
  };
}
