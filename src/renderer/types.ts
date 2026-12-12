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

export type TabId = 'approvals' | 'campaigns' | 'inbox' | 'connect' | 'activity' | 'safety';

export const TAB_ORDER: TabId[] = [
  'approvals',
  'campaigns',
  'inbox',
  'connect',
  'activity',
  'safety',
];

export interface DemoTriggerResult {
  campaign: Campaign;
  singleApproval: ApprovalItem;
  scheduledApproval?: ApprovalItem;
}

export interface WhatsAgentApi {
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

declare global {
  interface Window {
    whatsagent?: WhatsAgentApi;
  }
}

export function formatTimeAgo(isoString?: string): string {
  if (!isoString) return '—';
  const date = new Date(isoString);
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatClock(isoString?: string): string {
  if (!isoString) return '—';
  return new Date(isoString).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatScheduledDateTime(isoString?: string): string {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function isoToLocalDateTimeInput(isoString?: string): string {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localDateTimeInputToIso(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

export function formatMsRange(minMs: number, maxMs: number): string {
  const minS = (minMs / 1000).toFixed(minMs % 1000 === 0 ? 0 : 1);
  const maxS = (maxMs / 1000).toFixed(maxMs % 1000 === 0 ? 0 : 1);
  return `${minS}s–${maxS}s`;
}
