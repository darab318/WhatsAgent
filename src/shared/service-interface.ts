import type {
  AgentPermissionScope,
  AgentProfile,
  AppSnapshot,
  ApprovalItem,
  AuditLogEntry,
  BridgeMode,
  BridgeStatus,
  Campaign,
  ChatMessage,
  ChatSummary,
  ContactInfo,
  GatewayConfig,
  IncomingMessageEvent,
  MessageTemplate,
  RealtimeEvent,
  SafetySettings,
  WebhookSubscription,
} from './types';
import type {
  CreateAgentProfileInput,
  CreateCampaignInput,
  CreateTemplateInput,
  CreateWebhookInput,
  GetMessagesInput,
  ListChatsInput,
  QueueMessageInput,
  SearchContactsInput,
  SimulateIncomingInput,
  UpdateAgentProfileInput,
  UpdateSafetySettingsInput,
} from './schemas';

export interface AgentConfigBundle {
  claudeDesktopJson: string;
  claudeCodeCommand: string;
  cursorMcpJson: string;
  geminiCliJson: string;
  codexToml: string;
  curlExample: string;
  skillMarkdown: string;
}

export interface AuthPrincipal {
  type: 'master' | 'agent';
  agentName: string;
  profileId?: string;
  scope: AgentPermissionScope;
}

export interface IWhatsAgentService {
  getSnapshot(): Promise<AppSnapshot>;
  getStatus(): Promise<BridgeStatus>;
  getGatewayConfig(): GatewayConfig;
  setGatewayConfig(config: Partial<GatewayConfig>): void;
  getSettings(): SafetySettings;
  updateSettings(patch: UpdateSafetySettingsInput, actor?: string): Promise<SafetySettings>;

  setBridgeMode(mode: BridgeMode): Promise<BridgeStatus>;
  getBridgeMode(): BridgeMode;

  authenticateApiKey(token: string): AuthPrincipal | null;
  rotateMasterApiKey(actor?: string): Promise<string>;

  listChats(input: ListChatsInput): Promise<ChatSummary[]>;
  getMessages(input: GetMessagesInput): Promise<ChatMessage[]>;
  searchContacts(input: SearchContactsInput): Promise<ContactInfo[]>;
  listIncomingMessages(limit?: number, since?: string): IncomingMessageEvent[];
  simulateIncomingMessage(input: SimulateIncomingInput): Promise<IncomingMessageEvent>;

  queueMessage(input: QueueMessageInput): Promise<ApprovalItem>;
  createCampaign(input: CreateCampaignInput): Promise<Campaign>;

  listApprovals(): ApprovalItem[];
  editApproval(id: string, message: string, scheduledFor?: string | null): Promise<ApprovalItem>;
  approveItem(id: string): Promise<ApprovalItem>;
  rejectItem(id: string, reason?: string): Promise<ApprovalItem>;
  approveAllPending(): Promise<ApprovalItem[]>;

  listCampaigns(): Campaign[];
  approveCampaign(campaignId: string): Promise<Campaign>;
  pauseCampaign(campaignId: string): Promise<Campaign>;
  resumeCampaign(campaignId: string): Promise<Campaign>;
  cancelCampaign(campaignId: string): Promise<Campaign>;

  listTemplates(): MessageTemplate[];
  createTemplate(input: CreateTemplateInput, actor?: string): Promise<MessageTemplate>;
  deleteTemplate(id: string, actor?: string): Promise<void>;

  listAgentProfiles(): AgentProfile[];
  createAgentProfile(input: CreateAgentProfileInput, actor?: string): Promise<AgentProfile>;
  updateAgentProfile(
    id: string,
    patch: UpdateAgentProfileInput,
    actor?: string
  ): Promise<AgentProfile>;
  deleteAgentProfile(id: string, actor?: string): Promise<void>;

  listWebhooks(): WebhookSubscription[];
  createWebhook(input: CreateWebhookInput, actor?: string): Promise<WebhookSubscription>;
  toggleWebhook(id: string, enabled: boolean, actor?: string): Promise<WebhookSubscription>;
  deleteWebhook(id: string, actor?: string): Promise<void>;

  listAuditLogs(limit?: number): AuditLogEntry[];
  openChatInWhatsApp(chatId: string): Promise<void>;

  onChange(listener: (snapshot: AppSnapshot) => void): () => void;
  onRealtimeEvent(listener: (event: RealtimeEvent) => void): () => void;
  dispose(): void;
}
