import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentInstallResult,
  AgentIntegrationId,
  AgentIntegrationStatus,
  AgentProfile,
  AgentRestartResult,
  AppSnapshot,
  ApprovalItem,
  BridgeMode,
  BridgeStatus,
  Campaign,
  IncomingMessageEvent,
  MessageAttachment,
  MessageTemplate,
  SafetySettings,
  WebhookSubscription,
} from '../shared/types';
import type {
  CreateAgentProfileInput,
  CreateCampaignInput,
  CreateTemplateInput,
  CreateWebhookInput,
  SimulateIncomingInput,
  UpdateAgentProfileInput,
  UpdateSafetySettingsInput,
} from '../shared/schemas';
import type { AgentConfigBundle } from '../shared/service-interface';

export type SidebarMode = 'collapsed' | 'normal' | 'wide';

export interface DemoTriggerResult {
  campaign: Campaign;
  singleApproval: ApprovalItem;
  scheduledApproval?: ApprovalItem;
}

export interface WhatsAgentBridgeApi {
  getSnapshot: () => Promise<AppSnapshot>;
  onSnapshot: (listener: (snapshot: AppSnapshot) => void) => () => void;
  onFocusTab: (listener: (tab: string) => void) => () => void;
  setBridgeMode: (mode: BridgeMode) => Promise<BridgeStatus>;
  updateSettings: (patch: UpdateSafetySettingsInput) => Promise<SafetySettings>;
  editApproval: (
    id: string,
    message: string,
    scheduledFor?: string | null,
  ) => Promise<ApprovalItem>;
  approveItem: (id: string) => Promise<ApprovalItem>;
  rejectItem: (id: string, reason?: string) => Promise<ApprovalItem>;
  approveAllPending: () => Promise<ApprovalItem[]>;
  approveCampaign: (campaignId: string) => Promise<Campaign>;
  pauseCampaign: (campaignId: string) => Promise<Campaign>;
  resumeCampaign: (campaignId: string) => Promise<Campaign>;
  cancelCampaign: (campaignId: string) => Promise<Campaign>;
  createManualCampaign: (input: CreateCampaignInput) => Promise<Campaign>;
  pickAttachmentFile: () => Promise<MessageAttachment | null>;
  rotateMasterApiKey: () => Promise<string>;
  createTemplate: (input: CreateTemplateInput) => Promise<MessageTemplate>;
  deleteTemplate: (id: string) => Promise<void>;
  createAgentProfile: (input: CreateAgentProfileInput) => Promise<AgentProfile>;
  updateAgentProfile: (id: string, patch: UpdateAgentProfileInput) => Promise<AgentProfile>;
  deleteAgentProfile: (id: string) => Promise<void>;
  createWebhook: (input: CreateWebhookInput) => Promise<WebhookSubscription>;
  toggleWebhook: (id: string, enabled: boolean) => Promise<WebhookSubscription>;
  deleteWebhook: (id: string) => Promise<void>;
  simulateIncomingMessage: (input: SimulateIncomingInput) => Promise<IncomingMessageEvent>;
  openChat: (chatId: string) => Promise<void>;
  reloadWhatsApp: () => Promise<void>;
  setSidebarWidth: (widthOrMode: number | SidebarMode) => Promise<number>;
  getAgentConfigs: () => Promise<AgentConfigBundle>;
  getAgentIntegrations: () => Promise<AgentIntegrationStatus[]>;
  installAgentIntegration: (
    id: AgentIntegrationId,
    customConfigPath?: string,
  ) => Promise<AgentInstallResult>;
  pickAgentConfigPath: (id: AgentIntegrationId) => Promise<string | null>;
  uninstallAgentIntegration: (id: AgentIntegrationId) => Promise<AgentInstallResult>;
  restartClaudeDesktop: () => Promise<AgentRestartResult>;
  copyToClipboard: (text: string) => Promise<void>;
  triggerDemoCampaign: () => Promise<DemoTriggerResult>;
}

const api: WhatsAgentBridgeApi = {
  getSnapshot: () => ipcRenderer.invoke('whatsagent:getSnapshot'),
  onSnapshot: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot) => {
      listener(snapshot);
    };
    ipcRenderer.on('whatsagent:snapshot', handler);
    return () => {
      ipcRenderer.removeListener('whatsagent:snapshot', handler);
    };
  },
  onFocusTab: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, tab: string) => {
      listener(tab);
    };
    ipcRenderer.on('whatsagent:focus-tab', handler);
    return () => {
      ipcRenderer.removeListener('whatsagent:focus-tab', handler);
    };
  },
  setBridgeMode: (mode) => ipcRenderer.invoke('whatsagent:setBridgeMode', mode),
  updateSettings: (patch) => ipcRenderer.invoke('whatsagent:updateSettings', patch),
  editApproval: (id, message, scheduledFor) =>
    ipcRenderer.invoke('whatsagent:editApproval', id, message, scheduledFor),
  approveItem: (id) => ipcRenderer.invoke('whatsagent:approveItem', id),
  rejectItem: (id, reason) => ipcRenderer.invoke('whatsagent:rejectItem', id, reason),
  approveAllPending: () => ipcRenderer.invoke('whatsagent:approveAllPending'),
  approveCampaign: (campaignId) => ipcRenderer.invoke('whatsagent:approveCampaign', campaignId),
  pauseCampaign: (campaignId) => ipcRenderer.invoke('whatsagent:pauseCampaign', campaignId),
  resumeCampaign: (campaignId) => ipcRenderer.invoke('whatsagent:resumeCampaign', campaignId),
  cancelCampaign: (campaignId) => ipcRenderer.invoke('whatsagent:cancelCampaign', campaignId),
  createManualCampaign: (input) => ipcRenderer.invoke('whatsagent:createManualCampaign', input),
  pickAttachmentFile: () => ipcRenderer.invoke('whatsagent:pickAttachmentFile'),
  rotateMasterApiKey: () => ipcRenderer.invoke('whatsagent:rotateMasterApiKey'),
  createTemplate: (input) => ipcRenderer.invoke('whatsagent:createTemplate', input),
  deleteTemplate: (id) => ipcRenderer.invoke('whatsagent:deleteTemplate', id),
  createAgentProfile: (input) => ipcRenderer.invoke('whatsagent:createAgentProfile', input),
  updateAgentProfile: (id, patch) =>
    ipcRenderer.invoke('whatsagent:updateAgentProfile', id, patch),
  deleteAgentProfile: (id) => ipcRenderer.invoke('whatsagent:deleteAgentProfile', id),
  createWebhook: (input) => ipcRenderer.invoke('whatsagent:createWebhook', input),
  toggleWebhook: (id, enabled) => ipcRenderer.invoke('whatsagent:toggleWebhook', id, enabled),
  deleteWebhook: (id) => ipcRenderer.invoke('whatsagent:deleteWebhook', id),
  simulateIncomingMessage: (input) =>
    ipcRenderer.invoke('whatsagent:simulateIncomingMessage', input),
  openChat: (chatId) => ipcRenderer.invoke('whatsagent:openChat', chatId),
  reloadWhatsApp: () => ipcRenderer.invoke('whatsagent:reloadWhatsApp'),
  setSidebarWidth: (widthOrMode) =>
    ipcRenderer.invoke('whatsagent:setSidebarWidth', widthOrMode),
  getAgentConfigs: () => ipcRenderer.invoke('whatsagent:getAgentConfigs'),
  getAgentIntegrations: () => ipcRenderer.invoke('whatsagent:getAgentIntegrations'),
  installAgentIntegration: (id, customConfigPath) =>
    ipcRenderer.invoke('whatsagent:installAgentIntegration', id, customConfigPath),
  pickAgentConfigPath: (id) => ipcRenderer.invoke('whatsagent:pickAgentConfigPath', id),
  uninstallAgentIntegration: (id) =>
    ipcRenderer.invoke('whatsagent:uninstallAgentIntegration', id),
  restartClaudeDesktop: () => ipcRenderer.invoke('whatsagent:restartClaudeDesktop'),
  copyToClipboard: (text) => ipcRenderer.invoke('whatsagent:copyToClipboard', text),
  triggerDemoCampaign: () => ipcRenderer.invoke('whatsagent:triggerDemoCampaign'),
};

contextBridge.exposeInMainWorld('whatsagent', api);
