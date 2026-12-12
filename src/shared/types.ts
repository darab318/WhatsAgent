export type BridgeMode = 'whatsapp-web' | 'demo';

export type ConnectionState =
  | 'initializing'
  | 'waiting_for_qr'
  | 'connected'
  | 'disconnected'
  | 'demo_ready'
  | 'error';

export interface BridgeStatus {
  mode: BridgeMode;
  state: ConnectionState;
  accountName?: string;
  phoneNumber?: string;
  waJsLoaded: boolean;
  lastError?: string;
  updatedAt: string;
}

export interface ChatSummary {
  id: string;
  name: string;
  phoneNumber?: string;
  isGroup: boolean;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageTimestamp?: string;
  isKnownContact: boolean;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  fromMe: boolean;
  senderName?: string;
  body: string;
  timestamp: string;
  type: 'text' | 'image' | 'document' | 'audio' | 'video' | 'other';
  attachmentFilename?: string;
}

export interface ContactInfo {
  id: string;
  name: string;
  pushName?: string;
  phoneNumber: string;
  isMyContact: boolean;
  hasExistingChat: boolean;
}

export interface MessageAttachment {
  filePath: string;
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  caption?: string;
}

export type ApprovalStatus =
  | 'pending'
  | 'scheduled'
  | 'approved'
  | 'sending'
  | 'sent'
  | 'rejected'
  | 'failed';

export interface ApprovalItem {
  id: string;
  type: 'single_message' | 'campaign_message';
  campaignId?: string;
  agentName: string;
  recipientId: string;
  recipientName: string;
  recipientPhone?: string;
  message: string;
  attachments?: MessageAttachment[];
  scheduledFor?: string;
  isKnownContact: boolean;
  warnings: string[];
  status: ApprovalStatus;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  error?: string;
  whatsappMessageId?: string;
}

export type CampaignStatus =
  | 'pending_approval'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface CampaignRecipientInput {
  recipientId?: string;
  phoneNumber?: string;
  name: string;
  variables?: Record<string, string>;
}

export interface CampaignRecipient {
  id: string;
  approvalId: string;
  recipientId: string;
  name: string;
  phoneNumber?: string;
  renderedMessage: string;
  isKnownContact: boolean;
  warnings: string[];
  status: ApprovalStatus;
  sentAt?: string;
  error?: string;
}

export interface Campaign {
  id: string;
  name: string;
  agentName: string;
  template: string;
  attachments?: MessageAttachment[];
  scheduledFor?: string;
  status: CampaignStatus;
  recipients: CampaignRecipient[];
  minDelayMs: number;
  maxDelayMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  stats: {
    total: number;
    pending: number;
    scheduled: number;
    approved: number;
    sent: number;
    failed: number;
    rejected: number;
  };
}

export interface MessageTemplate {
  id: string;
  name: string;
  description?: string;
  body: string;
  variables: string[];
  createdAt: string;
  updatedAt: string;
}

export type AgentPermissionScope = 'read_only' | 'draft_only' | 'trusted_auto_send';

export interface AgentProfile {
  id: string;
  name: string;
  description?: string;
  apiKey: string;
  scope: AgentPermissionScope;
  enabled: boolean;
  createdAt: string;
  lastUsedAt?: string;
  requestCount: number;
}

export type WebhookEventType =
  | 'message.received'
  | 'approval.created'
  | 'approval.updated'
  | 'campaign.updated'
  | 'connection.changed';

export interface WebhookSubscription {
  id: string;
  name: string;
  url: string;
  events: WebhookEventType[];
  secret?: string;
  enabled: boolean;
  createdAt: string;
  lastTriggeredAt?: string;
  lastStatus?: number;
  lastError?: string;
  deliveryCount: number;
}

export interface IncomingMessageEvent {
  id: string;
  chatId: string;
  senderId: string;
  senderName: string;
  phoneNumber?: string;
  body: string;
  timestamp: string;
  isGroup: boolean;
  type: ChatMessage['type'];
}

export interface RealtimeEvent {
  id: string;
  type: WebhookEventType;
  timestamp: string;
  payload: Record<string, unknown>;
}

export type AuditActionType =
  | 'status_check'
  | 'list_chats'
  | 'get_messages'
  | 'search_contacts'
  | 'incoming_message'
  | 'queue_message'
  | 'create_campaign'
  | 'approve_item'
  | 'reject_item'
  | 'send_message'
  | 'send_failed'
  | 'campaign_started'
  | 'campaign_scheduled'
  | 'campaign_paused'
  | 'campaign_cancelled'
  | 'campaign_completed'
  | 'template_created'
  | 'template_deleted'
  | 'agent_profile_updated'
  | 'api_key_rotated'
  | 'webhook_updated'
  | 'settings_updated';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  agentName: string;
  action: AuditActionType;
  summary: string;
  details?: Record<string, unknown>;
  status: 'ok' | 'warning' | 'error';
}

export type AppThemeId = 'emerald' | 'violet' | 'ocean' | 'coral' | 'amber' | 'light';

export interface SafetySettings {
  requireApprovalForSingleMessages: boolean;
  requireApprovalForCampaigns: boolean;
  warnOnUnknownContacts: boolean;
  blockUnknownContacts: boolean;
  maxMessagesPerHour: number;
  maxMessagesPerDay: number;
  defaultMinDelayMs: number;
  defaultMaxDelayMs: number;
  maxAttachmentSizeMb: number;
  trustedContacts: string[];
  desktopNotifications: boolean;
  minimizeToTrayOnClose: boolean;
  theme: AppThemeId;
}

export type AgentIntegrationId = 'claude-desktop' | 'cursor' | 'gemini-cli' | 'codex';

export interface AgentConfigTarget {
  label: string;
  path: string;
  configured?: boolean;
}

export interface AgentIntegrationStatus {
  id: AgentIntegrationId;
  name: string;
  subtitle: string;
  recommended?: boolean;
  detected: boolean;
  configured: boolean;
  configPath: string;
  targets?: AgentConfigTarget[];
  restartHint: string;
  supportsAutoRestart?: boolean;
}

export interface AgentInstallResult {
  id: AgentIntegrationId;
  configured: boolean;
  configPath: string;
  writtenTargets?: AgentConfigTarget[];
  agentProfileName?: string;
  message: string;
  restartHint: string;
}

export interface AgentRestartResult {
  restarted: boolean;
  message: string;
}

export interface GatewayConfig {
  host: string;
  port: number;
  apiKey: string;
  running: boolean;
  baseUrl: string;
  mcpUrl: string;
  openApiUrl: string;
}

export interface AppSnapshot {
  bridge: BridgeStatus;
  gateway: GatewayConfig;
  settings: SafetySettings;
  approvals: ApprovalItem[];
  campaigns: Campaign[];
  templates: MessageTemplate[];
  agentProfiles: AgentProfile[];
  webhooks: WebhookSubscription[];
  incomingMessages: IncomingMessageEvent[];
  auditLogs: AuditLogEntry[];
  rateLimit: {
    sentLastHour: number;
    sentLastDay: number;
    maxPerHour: number;
    maxPerDay: number;
  };
}

export interface SendMessageResult {
  whatsappMessageId: string;
  timestamp: string;
}

export interface WhatsAppBridge {
  readonly mode: BridgeMode;
  getStatus(): Promise<BridgeStatus>;
  listChats(limit?: number): Promise<ChatSummary[]>;
  getMessages(chatId: string, limit?: number): Promise<ChatMessage[]>;
  searchContacts(query: string, limit?: number): Promise<ContactInfo[]>;
  resolveRecipient(identifier: string): Promise<{
    recipientId: string;
    name: string;
    phoneNumber?: string;
    isKnownContact: boolean;
  }>;
  sendMessage(
    recipientId: string,
    text: string,
    attachments?: MessageAttachment[]
  ): Promise<SendMessageResult>;
  openChat?(chatId: string): Promise<void>;
  onIncomingMessage?(listener: (event: IncomingMessageEvent) => void): () => void;
}
