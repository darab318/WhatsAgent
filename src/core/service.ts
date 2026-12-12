import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CreateAgentProfileInputSchema,
  CreateCampaignInputSchema,
  CreateTemplateInputSchema,
  CreateWebhookInputSchema,
  EditApprovalInputSchema,
  GetMessagesInputSchema,
  ListChatsInputSchema,
  QueueMessageInputSchema,
  SearchContactsInputSchema,
  SimulateIncomingInputSchema,
  UpdateAgentProfileInputSchema,
  UpdateSafetySettingsSchema,
  type AttachmentInput,
  type CreateAgentProfileInput,
  type CreateCampaignInput,
  type CreateTemplateInput,
  type CreateWebhookInput,
  type GetMessagesInput,
  type ListChatsInput,
  type QueueMessageInput,
  type SearchContactsInput,
  type SimulateIncomingInput,
  type UpdateAgentProfileInput,
  type UpdateSafetySettingsInput,
} from '../shared/schemas';
import type { AuthPrincipal, IWhatsAgentService } from '../shared/service-interface';
import type {
  AgentProfile,
  AppSnapshot,
  ApprovalItem,
  AuditActionType,
  AuditLogEntry,
  BridgeMode,
  BridgeStatus,
  Campaign,
  CampaignRecipient,
  ChatMessage,
  ChatSummary,
  ContactInfo,
  GatewayConfig,
  IncomingMessageEvent,
  MessageAttachment,
  MessageTemplate,
  RealtimeEvent,
  SafetySettings,
  WebhookEventType,
  WebhookSubscription,
  WhatsAppBridge,
} from '../shared/types';
import { AppStore } from './store';
import { WebhookDispatcher } from './webhook-dispatcher';

export interface WhatsAgentServiceOptions {
  store: AppStore;
  liveBridge: WhatsAppBridge;
  demoBridge: WhatsAppBridge;
  initialMode?: BridgeMode;
  initialGatewayConfig?: Partial<GatewayConfig>;
  schedulerIntervalMs?: number;
}

interface CancellableTimer {
  timer: ReturnType<typeof setTimeout>;
  cancel: () => void;
}

interface SimulatableBridge extends WhatsAppBridge {
  simulateIncomingMessage(sender: string, body: string): IncomingMessageEvent;
}

interface DisposableBridge extends WhatsAppBridge {
  dispose?(): void;
}

const DEFAULT_GATEWAY_HOST = '127.0.0.1';
const DEFAULT_GATEWAY_PORT = 47821;
const DEFAULT_SCHEDULER_INTERVAL_MS = 1000;
const MAX_PROCESSED_INCOMING_IDS = 500;
const UNKNOWN_CONTACT_WARNING =
  'Recipient is not a known contact or has no prior chat history.';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function stripNonDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function inferMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

function safeTokenEquals(provided: string, expected: string): boolean {
  const digestA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function buildGatewayUrls(host: string, port: number): {
  baseUrl: string;
  mcpUrl: string;
  openApiUrl: string;
} {
  const baseUrl = `http://${host}:${port}`;
  return {
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    openApiUrl: `${baseUrl}/openapi.json`,
  };
}

function renderTemplate(template: string, variables: Record<string, string>): string {
  const lowerLookup = new Map<string, string>();
  for (const [k, v] of Object.entries(variables)) {
    lowerLookup.set(k.toLowerCase(), v);
  }

  return template.replace(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}|\{\s*([a-zA-Z0-9_.-]+)\s*\}/g,
    (match, doubleKey: string | undefined, singleKey: string | undefined) => {
      const key = doubleKey ?? singleKey;
      if (!key) {
        return match;
      }
      if (Object.prototype.hasOwnProperty.call(variables, key)) {
        return variables[key];
      }
      const lowerVal = lowerLookup.get(key.toLowerCase());
      if (lowerVal !== undefined) {
        return lowerVal;
      }
      return match;
    }
  );
}

function extractTemplateVariables(body: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}|\{\s*([a-zA-Z0-9_.-]+)\s*\}/g;
  let match: RegExpExecArray | null = regex.exec(body);
  while (match !== null) {
    const key = match[1] ?? match[2];
    if (key && !seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
    match = regex.exec(body);
  }
  return found;
}

function isFutureTimestamp(iso?: string): boolean {
  if (!iso) {
    return false;
  }
  const ts = Date.parse(iso);
  return !Number.isNaN(ts) && ts > Date.now();
}

function isDueTimestamp(iso?: string): boolean {
  if (!iso) {
    return false;
  }
  const ts = Date.parse(iso);
  return !Number.isNaN(ts) && ts <= Date.now();
}

function computeCampaignStats(recipients: CampaignRecipient[]): Campaign['stats'] {
  let pending = 0;
  let scheduled = 0;
  let approved = 0;
  let sent = 0;
  let failed = 0;
  let rejected = 0;

  for (const r of recipients) {
    switch (r.status) {
      case 'pending':
        pending++;
        break;
      case 'scheduled':
        scheduled++;
        break;
      case 'approved':
      case 'sending':
        approved++;
        break;
      case 'sent':
        sent++;
        break;
      case 'failed':
        failed++;
        break;
      case 'rejected':
        rejected++;
        break;
    }
  }

  return {
    total: recipients.length,
    pending,
    scheduled,
    approved,
    sent,
    failed,
    rejected,
  };
}

function randomIntInclusive(min: number, max: number): number {
  const low = Math.max(0, Math.floor(min));
  const high = Math.max(low, Math.floor(max));
  if (low === high) {
    return low;
  }
  return low + Math.floor(Math.random() * (high - low + 1));
}

function isSimulatableBridge(bridge: WhatsAppBridge): bridge is SimulatableBridge {
  return typeof (bridge as Partial<SimulatableBridge>).simulateIncomingMessage === 'function';
}

export class WhatsAgentService implements IWhatsAgentService {
  private readonly store: AppStore;
  private readonly liveBridge: WhatsAppBridge;
  private readonly demoBridge: WhatsAppBridge;
  private readonly webhookDispatcher: WebhookDispatcher;
  private mode: BridgeMode;
  private gatewayConfig: GatewayConfig;
  private lastBridgeStatus: BridgeStatus | null = null;

  private readonly listeners = new Set<(snapshot: AppSnapshot) => void>();
  private readonly realtimeListeners = new Set<(event: RealtimeEvent) => void>();
  private readonly activeCampaignTimers = new Map<string, CancellableTimer>();
  private readonly runningCampaignIds = new Set<string>();
  private readonly processedIncomingIds = new Set<string>();
  private readonly inFlightIncoming = new Map<string, Promise<void>>();

  private bridgeIncomingUnsubscribe: (() => void) | null = null;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private schedulerBusy = false;
  private disposed = false;

  constructor(options: WhatsAgentServiceOptions) {
    this.store = options.store;
    this.liveBridge = options.liveBridge;
    this.demoBridge = options.demoBridge;
    this.mode = options.initialMode ?? 'whatsapp-web';

    const host = options.initialGatewayConfig?.host ?? DEFAULT_GATEWAY_HOST;
    const port = options.initialGatewayConfig?.port ?? DEFAULT_GATEWAY_PORT;
    const derivedUrls = buildGatewayUrls(host, port);

    this.gatewayConfig = {
      host,
      port,
      apiKey: options.initialGatewayConfig?.apiKey ?? this.store.getApiKey(),
      running: options.initialGatewayConfig?.running ?? false,
      baseUrl: options.initialGatewayConfig?.baseUrl ?? derivedUrls.baseUrl,
      mcpUrl: options.initialGatewayConfig?.mcpUrl ?? derivedUrls.mcpUrl,
      openApiUrl: options.initialGatewayConfig?.openApiUrl ?? derivedUrls.openApiUrl,
    };

    this.webhookDispatcher = new WebhookDispatcher({
      getWebhooks: () => this.store.getWebhooks(),
      onDeliveryResult: async (outcome) => {
        await this.store.updateWebhook(outcome.webhookId, (webhook) => ({
          ...webhook,
          lastTriggeredAt: outcome.lastTriggeredAt,
          lastStatus: outcome.lastStatus,
          lastError: outcome.lastError,
          deliveryCount: (webhook.deliveryCount ?? 0) + 1,
        }));
        this.emitSnapshot();
      },
    });

    this.attachActiveBridgeIncomingListener();

    const intervalMs = Math.max(
      100,
      options.schedulerIntervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS
    );
    this.schedulerTimer = setInterval(() => {
      void this.tickScheduler();
    }, intervalMs);
    this.schedulerTimer.unref?.();
  }

  private get activeBridge(): WhatsAppBridge {
    return this.mode === 'demo' ? this.demoBridge : this.liveBridge;
  }

  private attachActiveBridgeIncomingListener(): void {
    if (this.bridgeIncomingUnsubscribe) {
      this.bridgeIncomingUnsubscribe();
      this.bridgeIncomingUnsubscribe = null;
    }

    const bridge = this.activeBridge;
    if (typeof bridge.onIncomingMessage === 'function') {
      this.bridgeIncomingUnsubscribe = bridge.onIncomingMessage((event) => {
        void this.handleIncomingMessage(event).catch(() => {
          // Incoming message handler errors must never crash the bridge loop.
        });
      });
    }
  }

  private async handleIncomingMessage(event: IncomingMessageEvent): Promise<void> {
    if (this.disposed || !event || !event.id) {
      return;
    }
    const existingInFlight = this.inFlightIncoming.get(event.id);
    if (existingInFlight) {
      return existingInFlight;
    }
    if (this.processedIncomingIds.has(event.id)) {
      return;
    }
    this.processedIncomingIds.add(event.id);
    if (this.processedIncomingIds.size > MAX_PROCESSED_INCOMING_IDS) {
      const oldest = this.processedIncomingIds.values().next().value;
      if (oldest !== undefined) {
        this.processedIncomingIds.delete(oldest);
      }
    }

    const work = (async () => {
      await this.store.addIncomingMessage(event);
      await this.logAudit(
        'incoming_message',
        'whatsapp',
        `Received message from ${event.senderName}: ${event.body.slice(0, 120)}`,
        'ok',
        {
          messageId: event.id,
          chatId: event.chatId,
          senderId: event.senderId,
          senderName: event.senderName,
          isGroup: event.isGroup,
        }
      );
      this.emitRealtimeEvent('message.received', {
        message: event,
        ...event,
      });
      this.emitSnapshot();
    })().finally(() => {
      this.inFlightIncoming.delete(event.id);
    });

    this.inFlightIncoming.set(event.id, work);
    return work;
  }

  private async logAudit(
    action: AuditActionType,
    agentName: string,
    summary: string,
    status: 'ok' | 'warning' | 'error' = 'ok',
    details?: Record<string, unknown>
  ): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      id: makeId('aud'),
      timestamp: new Date().toISOString(),
      agentName: agentName || 'system',
      action,
      summary,
      details,
      status,
    };
    return this.store.addAuditLog(entry);
  }

  private emitRealtimeEvent(
    type: WebhookEventType,
    payload: Record<string, unknown>
  ): void {
    if (this.disposed) {
      return;
    }

    const event: RealtimeEvent = {
      id: makeId('evt'),
      type,
      timestamp: new Date().toISOString(),
      payload,
    };

    for (const listener of Array.from(this.realtimeListeners)) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }

    this.webhookDispatcher.dispatch(event);
  }

  private buildSnapshotWithBridge(bridge: BridgeStatus): AppSnapshot {
    const settings = this.store.getSettings();
    const counts = this.store.getRateLimitCounts();
    return {
      bridge,
      gateway: { ...this.gatewayConfig },
      settings,
      approvals: this.store.getApprovals(),
      campaigns: this.store.getCampaigns(),
      templates: this.store.getTemplates(),
      agentProfiles: this.store.getAgentProfiles(),
      webhooks: this.store.getWebhooks(),
      incomingMessages: this.store.getIncomingMessages(50),
      auditLogs: this.store.getAuditLogs(100),
      rateLimit: {
        sentLastHour: counts.sentLastHour,
        sentLastDay: counts.sentLastDay,
        maxPerHour: settings.maxMessagesPerHour,
        maxPerDay: settings.maxMessagesPerDay,
      },
    };
  }

  private emitSnapshot(bridgeOverride?: BridgeStatus): void {
    if (this.disposed || this.listeners.size === 0) {
      return;
    }

    const deliver = (bridge: BridgeStatus): void => {
      if (this.disposed) {
        return;
      }
      const snapshot = this.buildSnapshotWithBridge(bridge);
      for (const listener of Array.from(this.listeners)) {
        try {
          listener(snapshot);
        } catch {
          // Never allow one failing subscriber to interrupt the core engine.
        }
      }
    };

    if (bridgeOverride) {
      this.lastBridgeStatus = bridgeOverride;
      deliver(bridgeOverride);
      return;
    }

    if (this.lastBridgeStatus && this.lastBridgeStatus.mode === this.mode) {
      deliver(this.lastBridgeStatus);
      return;
    }

    void this.getStatus()
      .then((status) => deliver(status))
      .catch(() => {
        deliver({
          mode: this.mode,
          state: 'error',
          waJsLoaded: false,
          updatedAt: new Date().toISOString(),
        });
      });
  }

  private isTrustedRecipient(recipientId: string, phoneNumber?: string): boolean {
    const trusted = this.store.getSettings().trustedContacts ?? [];
    if (trusted.length === 0) {
      return false;
    }
    const lowerRecipientId = recipientId.toLowerCase();
    const recipientDigits = stripNonDigits(phoneNumber ?? recipientId.split('@')[0] ?? '');

    for (const entry of trusted) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase() === lowerRecipientId) {
        return true;
      }
      const entryDigits = stripNonDigits(trimmed);
      if (recipientDigits.length >= 6 && entryDigits.length >= 6 && entryDigits === recipientDigits) {
        return true;
      }
    }
    return false;
  }

  private async validateAttachments(
    inputs?: AttachmentInput[],
    shorthandPath?: string
  ): Promise<MessageAttachment[] | undefined> {
    const merged: AttachmentInput[] = [...(inputs ?? [])];
    if (shorthandPath && shorthandPath.trim()) {
      merged.push({ filePath: shorthandPath.trim() });
    }
    if (merged.length === 0) {
      return undefined;
    }

    const settings = this.store.getSettings();
    const maxBytes = settings.maxAttachmentSizeMb * 1024 * 1024;
    const resolved: MessageAttachment[] = [];

    for (const att of merged) {
      if (att.contentBase64) {
        const rawB64 = att.contentBase64.replace(/^data:[^;]+;base64,/i, '').trim();
        const buf = Buffer.from(rawB64, 'base64');
        if (buf.length === 0) {
          throw new Error('Base64 attachment content is empty or invalid.');
        }
        const safeName = path
          .basename(att.filename?.trim() || 'attachment.bin')
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        if (buf.length > maxBytes) {
          const sizeMb = (buf.length / (1024 * 1024)).toFixed(2);
          throw new Error(
            `Attachment "${safeName}" (${sizeMb} MB) exceeds maximum allowed size of ${settings.maxAttachmentSizeMb} MB.`
          );
        }
        const attachDir = path.join(os.tmpdir(), 'whatsagent-attachments');
        await fs.promises.mkdir(attachDir, { recursive: true });
        const savedPath = path.join(attachDir, `${makeId('att')}-${safeName}`);
        await fs.promises.writeFile(savedPath, buf);
        const mimeType = att.mimeType?.trim() || inferMimeType(safeName);
        resolved.push({
          filePath: savedPath,
          filename: safeName,
          mimeType,
          sizeBytes: buf.length,
          caption: att.caption,
        });
        continue;
      }

      if (!att.filePath) {
        throw new Error('Attachment must include either filePath or contentBase64 + filename.');
      }

      const resolvedPath = path.resolve(att.filePath);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(resolvedPath);
      } catch {
        throw new Error(`Attachment file not found: "${att.filePath}"`);
      }

      if (!stat.isFile()) {
        throw new Error(`Attachment path is not a regular file: "${att.filePath}"`);
      }

      const filename = att.filename?.trim() || path.basename(resolvedPath);
      if (stat.size > maxBytes) {
        const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
        throw new Error(
          `Attachment "${filename}" (${sizeMb} MB) exceeds maximum allowed size of ${settings.maxAttachmentSizeMb} MB.`
        );
      }

      const mimeType = att.mimeType?.trim() || inferMimeType(filename);
      resolved.push({
        filePath: resolvedPath,
        filename,
        mimeType,
        sizeBytes: stat.size,
        caption: att.caption,
      });
    }

    return resolved;
  }

  private checkRateLimit(): {
    allowed: boolean;
    reason?: string;
    sentLastHour: number;
    sentLastDay: number;
    maxPerHour: number;
    maxPerDay: number;
  } {
    const settings = this.store.getSettings();
    const { sentLastHour, sentLastDay } = this.store.getRateLimitCounts();

    if (sentLastHour >= settings.maxMessagesPerHour) {
      return {
        allowed: false,
        reason: `Hourly rate limit reached (${sentLastHour}/${settings.maxMessagesPerHour} messages sent in the last hour).`,
        sentLastHour,
        sentLastDay,
        maxPerHour: settings.maxMessagesPerHour,
        maxPerDay: settings.maxMessagesPerDay,
      };
    }

    if (sentLastDay >= settings.maxMessagesPerDay) {
      return {
        allowed: false,
        reason: `Daily rate limit reached (${sentLastDay}/${settings.maxMessagesPerDay} messages sent in the last 24 hours).`,
        sentLastHour,
        sentLastDay,
        maxPerHour: settings.maxMessagesPerHour,
        maxPerDay: settings.maxMessagesPerDay,
      };
    }

    return {
      allowed: true,
      sentLastHour,
      sentLastDay,
      maxPerHour: settings.maxMessagesPerHour,
      maxPerDay: settings.maxMessagesPerDay,
    };
  }

  private clearCampaignTimer(campaignId: string): void {
    const active = this.activeCampaignTimers.get(campaignId);
    if (active) {
      clearTimeout(active.timer);
      this.activeCampaignTimers.delete(campaignId);
      active.cancel();
    }
  }

  private sleepForCampaign(campaignId: string, ms: number): Promise<boolean> {
    if (ms <= 0) {
      return Promise.resolve(!this.disposed);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (completedNaturally: boolean): void => {
        if (settled) return;
        settled = true;
        this.activeCampaignTimers.delete(campaignId);
        resolve(completedNaturally);
      };

      const timer = setTimeout(() => finish(true), ms);
      this.activeCampaignTimers.set(campaignId, {
        timer,
        cancel: () => finish(false),
      });
    });
  }

  private async tickScheduler(): Promise<void> {
    if (this.disposed || this.schedulerBusy) {
      return;
    }

    this.schedulerBusy = true;
    try {
      const approvals = this.store.getApprovals();
      for (const item of approvals) {
        if (this.disposed) return;
        if (
          item.type === 'single_message' &&
          item.status === 'scheduled' &&
          isDueTimestamp(item.scheduledFor)
        ) {
          await this.dispatchApprovalItem(item.id, item.agentName);
        }
      }

      const campaigns = this.store.getCampaigns();
      for (const campaign of campaigns) {
        if (this.disposed) return;
        if (campaign.status === 'scheduled' && isDueTimestamp(campaign.scheduledFor)) {
          await this.activateScheduledCampaign(campaign.id);
        }
      }
    } catch {
      // Never allow background scheduler exceptions to crash the process.
    } finally {
      this.schedulerBusy = false;
    }
  }

  private async activateScheduledCampaign(campaignId: string): Promise<void> {
    const existing = this.store.getCampaign(campaignId);
    if (!existing || existing.status !== 'scheduled') {
      return;
    }

    const now = new Date().toISOString();
    for (const recipient of existing.recipients) {
      if (recipient.status === 'scheduled' || recipient.status === 'pending') {
        await this.store.updateApproval(recipient.approvalId, (item) =>
          item.status === 'scheduled' || item.status === 'pending'
            ? { ...item, status: 'approved', updatedAt: now }
            : item
        );
      }
    }

    const updated = await this.store.updateCampaign(campaignId, (campaign) => {
      const nextRecipients = campaign.recipients.map((r) =>
        r.status === 'scheduled' || r.status === 'pending'
          ? { ...r, status: 'approved' as const }
          : r
      );
      return {
        ...campaign,
        status: 'running',
        recipients: nextRecipients,
        stats: computeCampaignStats(nextRecipients),
        updatedAt: now,
      };
    });

    if (!updated) {
      return;
    }

    await this.logAudit(
      'campaign_started',
      updated.agentName,
      `Scheduled campaign "${updated.name}" is now due and started (${updated.stats.approved} queued to send)`,
      'ok',
      { campaignId: updated.id, stats: updated.stats }
    );
    this.emitRealtimeEvent('campaign.updated', { campaign: updated });
    this.emitSnapshot();
    this.startCampaignLoop(campaignId);
  }

  private async syncCampaignRecipientFromApproval(approval: ApprovalItem): Promise<void> {
    if (!approval.campaignId) {
      return;
    }

    const transitionState: { finished?: Campaign; updated?: Campaign } = {};

    await this.store.updateCampaign(approval.campaignId, (campaign) => {
      const updatedRecipients = campaign.recipients.map((r) => {
        if (r.approvalId !== approval.id) {
          return r;
        }
        return {
          ...r,
          renderedMessage: approval.message,
          status: approval.status,
          sentAt: approval.sentAt,
          error: approval.error,
        };
      });

      const stats = computeCampaignStats(updatedRecipients);
      let nextStatus = campaign.status;
      let completedAt = campaign.completedAt;

      if (
        (campaign.status === 'running' ||
          campaign.status === 'pending_approval' ||
          campaign.status === 'scheduled') &&
        stats.pending === 0 &&
        stats.scheduled === 0 &&
        stats.approved === 0
      ) {
        if (stats.sent === 0 && stats.failed > 0) {
          nextStatus = 'failed';
        } else if (stats.sent === 0 && stats.rejected === stats.total && stats.total > 0) {
          nextStatus = 'cancelled';
        } else {
          nextStatus = 'completed';
        }
        completedAt = new Date().toISOString();
      }

      const nextCampaign: Campaign = {
        ...campaign,
        recipients: updatedRecipients,
        stats,
        status: nextStatus,
        completedAt,
        updatedAt: new Date().toISOString(),
      };

      transitionState.updated = nextCampaign;
      if (
        nextStatus !== campaign.status &&
        (nextStatus === 'completed' || nextStatus === 'failed')
      ) {
        transitionState.finished = nextCampaign;
      }

      return nextCampaign;
    });

    if (transitionState.finished) {
      const finished = transitionState.finished;
      await this.logAudit(
        'campaign_completed',
        finished.agentName,
        `Campaign "${finished.name}" finished (${finished.stats.sent} sent, ${finished.stats.failed} failed, ${finished.stats.rejected} rejected)`,
        finished.stats.failed > 0 ? 'warning' : 'ok',
        { campaignId: finished.id, stats: finished.stats }
      );
    }

    if (transitionState.updated) {
      this.emitRealtimeEvent('campaign.updated', { campaign: transitionState.updated });
    }
  }

  private async dispatchApprovalItem(
    approvalId: string,
    actor: string
  ): Promise<ApprovalItem> {
    const existing = this.store.getApproval(approvalId);
    if (!existing) {
      throw new Error(`Approval item "${approvalId}" not found.`);
    }

    const rateCheck = this.checkRateLimit();
    if (!rateCheck.allowed) {
      const failed = await this.store.updateApproval(approvalId, (item) => ({
        ...item,
        status: 'failed',
        error: rateCheck.reason,
        updatedAt: new Date().toISOString(),
      }));
      if (!failed) {
        throw new Error(`Approval item "${approvalId}" disappeared during dispatch.`);
      }
      await this.syncCampaignRecipientFromApproval(failed);
      await this.logAudit(
        'send_failed',
        actor,
        `Rate limit blocked message to ${failed.recipientName}`,
        'warning',
        {
          approvalId: failed.id,
          recipientId: failed.recipientId,
          reason: rateCheck.reason,
        }
      );
      this.emitRealtimeEvent('approval.updated', { approval: failed });
      this.emitSnapshot();
      return failed;
    }

    const sending = await this.store.updateApproval(approvalId, (item) => ({
      ...item,
      status: 'sending',
      error: undefined,
      updatedAt: new Date().toISOString(),
    }));
    if (!sending) {
      throw new Error(`Approval item "${approvalId}" not found.`);
    }
    await this.syncCampaignRecipientFromApproval(sending);
    this.emitRealtimeEvent('approval.updated', { approval: sending });
    this.emitSnapshot();

    try {
      const result = await this.activeBridge.sendMessage(
        sending.recipientId,
        sending.message,
        sending.attachments
      );
      await this.store.recordSentTimestamp(Date.now());

      const sent = await this.store.updateApproval(approvalId, (item) => ({
        ...item,
        status: 'sent',
        sentAt: result.timestamp,
        whatsappMessageId: result.whatsappMessageId,
        error: undefined,
        updatedAt: new Date().toISOString(),
      }));
      if (!sent) {
        throw new Error(`Approval item "${approvalId}" disappeared after send.`);
      }

      await this.syncCampaignRecipientFromApproval(sent);
      await this.logAudit(
        'send_message',
        actor,
        `Sent message to ${sent.recipientName} (${sent.recipientId})${
          sent.attachments?.length ? ` with ${sent.attachments.length} attachment(s)` : ''
        }`,
        'ok',
        {
          approvalId: sent.id,
          campaignId: sent.campaignId,
          recipientId: sent.recipientId,
          whatsappMessageId: sent.whatsappMessageId,
          attachmentCount: sent.attachments?.length ?? 0,
        }
      );
      this.emitRealtimeEvent('approval.updated', { approval: sent });
      this.emitSnapshot();
      return sent;
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      const failed = await this.store.updateApproval(approvalId, (item) => ({
        ...item,
        status: 'failed',
        error: errorMessage,
        updatedAt: new Date().toISOString(),
      }));
      if (!failed) {
        throw new Error(`Approval item "${approvalId}" disappeared after failed send.`);
      }

      await this.syncCampaignRecipientFromApproval(failed);
      await this.logAudit(
        'send_failed',
        actor,
        `Failed to send message to ${failed.recipientName}: ${errorMessage}`,
        'error',
        {
          approvalId: failed.id,
          campaignId: failed.campaignId,
          recipientId: failed.recipientId,
          error: errorMessage,
        }
      );
      this.emitRealtimeEvent('approval.updated', { approval: failed });
      this.emitSnapshot();
      return failed;
    }
  }

  private startCampaignLoop(campaignId: string): void {
    if (this.disposed || this.runningCampaignIds.has(campaignId)) {
      return;
    }

    this.runningCampaignIds.add(campaignId);
    void this.runCampaignLoop(campaignId).finally(() => {
      this.runningCampaignIds.delete(campaignId);
      this.clearCampaignTimer(campaignId);
    });
  }

  private async runCampaignLoop(campaignId: string): Promise<void> {
    while (!this.disposed) {
      const campaign = this.store.getCampaign(campaignId);
      if (!campaign || campaign.status !== 'running') {
        return;
      }

      const nextRecipient = campaign.recipients.find((r) => r.status === 'approved');
      if (!nextRecipient) {
        const stats = computeCampaignStats(campaign.recipients);
        const finalStatus =
          stats.sent === 0 && stats.failed > 0 ? 'failed' : 'completed';

        const finished = await this.store.updateCampaign(campaignId, (c) => ({
          ...c,
          status: finalStatus,
          stats: computeCampaignStats(c.recipients),
          completedAt: c.completedAt ?? new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));

        if (finished) {
          await this.logAudit(
            'campaign_completed',
            finished.agentName,
            `Campaign "${finished.name}" finished (${finished.stats.sent} sent, ${finished.stats.failed} failed, ${finished.stats.rejected} rejected)`,
            finished.stats.failed > 0 ? 'warning' : 'ok',
            { campaignId: finished.id, stats: finished.stats }
          );
          this.emitRealtimeEvent('campaign.updated', { campaign: finished });
          this.emitSnapshot();
        }
        return;
      }

      const rateCheck = this.checkRateLimit();
      if (!rateCheck.allowed) {
        const paused = await this.store.updateCampaign(campaignId, (c) => ({
          ...c,
          status: 'paused',
          updatedAt: new Date().toISOString(),
        }));
        await this.logAudit(
          'campaign_paused',
          campaign.agentName,
          `Campaign "${campaign.name}" automatically paused: ${rateCheck.reason}`,
          'warning',
          { campaignId, reason: rateCheck.reason }
        );
        if (paused) {
          this.emitRealtimeEvent('campaign.updated', { campaign: paused });
        }
        this.emitSnapshot();
        return;
      }

      await this.dispatchApprovalItem(nextRecipient.approvalId, campaign.agentName);

      if (this.disposed) {
        return;
      }

      const refreshed = this.store.getCampaign(campaignId);
      if (!refreshed || refreshed.status !== 'running') {
        return;
      }

      const hasMore = refreshed.recipients.some((r) => r.status === 'approved');
      if (!hasMore) {
        if (refreshed.status === 'running') {
          continue;
        }
        return;
      }

      const delayMs = randomIntInclusive(refreshed.minDelayMs, refreshed.maxDelayMs);
      const completedSleep = await this.sleepForCampaign(campaignId, delayMs);
      if (!completedSleep) {
        return;
      }
    }
  }

  async getSnapshot(): Promise<AppSnapshot> {
    const bridge = await this.getStatus();
    return this.buildSnapshotWithBridge(bridge);
  }

  async getStatus(): Promise<BridgeStatus> {
    const previous = this.lastBridgeStatus;
    const status = await this.activeBridge.getStatus();
    this.lastBridgeStatus = status;

    if (
      previous &&
      (previous.state !== status.state || previous.mode !== status.mode)
    ) {
      this.emitRealtimeEvent('connection.changed', {
        previousState: previous.state,
        previousMode: previous.mode,
        bridge: status,
      });
    }

    return status;
  }

  getGatewayConfig(): GatewayConfig {
    return { ...this.gatewayConfig };
  }

  setGatewayConfig(config: Partial<GatewayConfig>): void {
    const host = config.host ?? this.gatewayConfig.host;
    const port = config.port ?? this.gatewayConfig.port;
    const hostOrPortChanged =
      host !== this.gatewayConfig.host || port !== this.gatewayConfig.port;
    const derivedUrls = buildGatewayUrls(host, port);

    this.gatewayConfig = {
      ...this.gatewayConfig,
      ...config,
      host,
      port,
      baseUrl:
        config.baseUrl ?? (hostOrPortChanged ? derivedUrls.baseUrl : this.gatewayConfig.baseUrl),
      mcpUrl:
        config.mcpUrl ?? (hostOrPortChanged ? derivedUrls.mcpUrl : this.gatewayConfig.mcpUrl),
      openApiUrl:
        config.openApiUrl ??
        (hostOrPortChanged ? derivedUrls.openApiUrl : this.gatewayConfig.openApiUrl),
    };

    this.emitSnapshot();
  }

  getSettings(): SafetySettings {
    return this.store.getSettings();
  }

  async updateSettings(
    patch: UpdateSafetySettingsInput,
    actor = 'user'
  ): Promise<SafetySettings> {
    const parsed = UpdateSafetySettingsSchema.parse(patch);
    const updated = await this.store.updateSettings(parsed);
    await this.logAudit(
      'settings_updated',
      actor,
      'Safety settings updated',
      'ok',
      { patch: parsed }
    );
    this.emitSnapshot();
    return updated;
  }

  async setBridgeMode(mode: BridgeMode): Promise<BridgeStatus> {
    this.mode = mode;
    this.attachActiveBridgeIncomingListener();
    const status = await this.getStatus();
    await this.logAudit(
      'status_check',
      'user',
      `Switched bridge mode to "${mode}" (state: ${status.state})`,
      status.state === 'error' ? 'error' : 'ok',
      { mode, state: status.state }
    );
    this.emitSnapshot(status);
    return status;
  }

  getBridgeMode(): BridgeMode {
    return this.mode;
  }

  authenticateApiKey(token: string): AuthPrincipal | null {
    if (!token || typeof token !== 'string') {
      return null;
    }

    const trimmed = token.trim();
    if (!trimmed) {
      return null;
    }

    const masterKey = this.store.getApiKey();
    if (safeTokenEquals(trimmed, masterKey)) {
      return {
        type: 'master',
        agentName: 'master',
        scope: 'trusted_auto_send',
      };
    }

    const profiles = this.store.getAgentProfiles();
    for (const profile of profiles) {
      if (!profile.enabled) {
        continue;
      }
      if (safeTokenEquals(trimmed, profile.apiKey)) {
        this.store.recordAgentProfileUsage(profile.id, new Date().toISOString());
        return {
          type: 'agent',
          agentName: profile.name,
          profileId: profile.id,
          scope: profile.scope,
        };
      }
    }

    return null;
  }

  async rotateMasterApiKey(actor = 'user'): Promise<string> {
    const newKey = await this.store.rotateApiKey();
    this.gatewayConfig = {
      ...this.gatewayConfig,
      apiKey: newKey,
    };
    await this.logAudit(
      'api_key_rotated',
      actor,
      'Rotated master API key',
      'warning'
    );
    this.emitSnapshot();
    return newKey;
  }

  async listChats(input: ListChatsInput): Promise<ChatSummary[]> {
    const parsed = ListChatsInputSchema.parse(input);
    try {
      const chats = await this.activeBridge.listChats(parsed.limit);
      await this.logAudit(
        'list_chats',
        parsed.agentName,
        `Listed ${chats.length} chat(s)`,
        'ok',
        { limit: parsed.limit, count: chats.length }
      );
      this.emitSnapshot();
      return chats;
    } catch (err) {
      await this.logAudit(
        'list_chats',
        parsed.agentName,
        `Failed to list chats: ${getErrorMessage(err)}`,
        'error',
        { limit: parsed.limit }
      );
      this.emitSnapshot();
      throw err;
    }
  }

  async getMessages(input: GetMessagesInput): Promise<ChatMessage[]> {
    const parsed = GetMessagesInputSchema.parse(input);
    try {
      const messages = await this.activeBridge.getMessages(parsed.chatId, parsed.limit);
      await this.logAudit(
        'get_messages',
        parsed.agentName,
        `Read ${messages.length} message(s) from ${parsed.chatId}`,
        'ok',
        { chatId: parsed.chatId, limit: parsed.limit, count: messages.length }
      );
      this.emitSnapshot();
      return messages;
    } catch (err) {
      await this.logAudit(
        'get_messages',
        parsed.agentName,
        `Failed to read messages from ${parsed.chatId}: ${getErrorMessage(err)}`,
        'error',
        { chatId: parsed.chatId, limit: parsed.limit }
      );
      this.emitSnapshot();
      throw err;
    }
  }

  async searchContacts(input: SearchContactsInput): Promise<ContactInfo[]> {
    const parsed = SearchContactsInputSchema.parse(input);
    try {
      const contacts = await this.activeBridge.searchContacts(parsed.query, parsed.limit);
      await this.logAudit(
        'search_contacts',
        parsed.agentName,
        `Searched contacts for "${parsed.query}" (${contacts.length} result(s))`,
        'ok',
        { query: parsed.query, limit: parsed.limit, count: contacts.length }
      );
      this.emitSnapshot();
      return contacts;
    } catch (err) {
      await this.logAudit(
        'search_contacts',
        parsed.agentName,
        `Contact search failed for "${parsed.query}": ${getErrorMessage(err)}`,
        'error',
        { query: parsed.query }
      );
      this.emitSnapshot();
      throw err;
    }
  }

  listIncomingMessages(limit = 50, since?: string): IncomingMessageEvent[] {
    return this.store.getIncomingMessages(limit, since);
  }

  async simulateIncomingMessage(
    input: SimulateIncomingInput
  ): Promise<IncomingMessageEvent> {
    const parsed = SimulateIncomingInputSchema.parse(input);
    if (this.mode !== 'demo') {
      throw new Error(
        'simulateIncomingMessage is only available when WhatsAgent is running in Demo Mode.'
      );
    }

    if (!isSimulatableBridge(this.demoBridge)) {
      throw new Error('Demo bridge does not support simulateIncomingMessage.');
    }

    const event = this.demoBridge.simulateIncomingMessage(parsed.sender, parsed.body);
    await this.handleIncomingMessage(event);
    return event;
  }

  async queueMessage(input: QueueMessageInput): Promise<ApprovalItem> {
    const parsed = QueueMessageInputSchema.parse(input);
    if (parsed.agentScope === 'read_only') {
      throw new Error('Permission denied: agent has read_only scope');
    }

    const settings = this.store.getSettings();
    const attachments = await this.validateAttachments(parsed.attachments, parsed.attachmentPath);
    const resolved = await this.activeBridge.resolveRecipient(parsed.recipient);
    const warnings: string[] = [];

    if (!resolved.isKnownContact) {
      if (settings.blockUnknownContacts) {
        const blockMessage = `Blocked message to unknown contact "${parsed.recipientName ?? resolved.name}" (${resolved.recipientId}) because blockUnknownContacts is enabled.`;
        await this.logAudit('queue_message', parsed.agentName, blockMessage, 'error', {
          recipientId: resolved.recipientId,
          isKnownContact: false,
        });
        this.emitSnapshot();
        throw new Error(blockMessage);
      }

      if (settings.warnOnUnknownContacts) {
        warnings.push(UNKNOWN_CONTACT_WARNING);
      }
    }

    const isTrusted = this.isTrustedRecipient(resolved.recipientId, resolved.phoneNumber);
    let canAutoApprove: boolean;
    if (parsed.agentScope === 'draft_only') {
      canAutoApprove = false;
    } else if (parsed.agentScope === 'trusted_auto_send') {
      canAutoApprove = isTrusted || !settings.requireApprovalForSingleMessages;
    } else {
      canAutoApprove = isTrusted || !settings.requireApprovalForSingleMessages;
    }

    const now = new Date().toISOString();
    const item: ApprovalItem = {
      id: makeId('apr'),
      type: 'single_message',
      agentName: parsed.agentName,
      recipientId: resolved.recipientId,
      recipientName: parsed.recipientName ?? resolved.name,
      recipientPhone: resolved.phoneNumber,
      message: parsed.message,
      attachments,
      scheduledFor: parsed.scheduledFor,
      isKnownContact: resolved.isKnownContact,
      warnings,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    await this.store.addApproval(item);
    await this.logAudit(
      'queue_message',
      parsed.agentName,
      `Queued message to ${item.recipientName} (${item.recipientId})${
        item.scheduledFor ? ` [scheduled: ${item.scheduledFor}]` : ''
      }`,
      warnings.length > 0 ? 'warning' : 'ok',
      {
        approvalId: item.id,
        recipientId: item.recipientId,
        isKnownContact: item.isKnownContact,
        isTrustedContact: isTrusted,
        warnings: item.warnings,
        attachmentCount: attachments?.length ?? 0,
        scheduledFor: item.scheduledFor,
        requiresApproval: !canAutoApprove,
      }
    );
    this.emitRealtimeEvent('approval.created', { approval: item });
    this.emitSnapshot();

    if (canAutoApprove) {
      if (isFutureTimestamp(item.scheduledFor)) {
        const scheduled = await this.store.updateApproval(item.id, (current) => ({
          ...current,
          status: 'scheduled',
          updatedAt: new Date().toISOString(),
        }));
        if (scheduled) {
          this.emitRealtimeEvent('approval.updated', { approval: scheduled });
          this.emitSnapshot();
          return scheduled;
        }
      }
      return this.dispatchApprovalItem(item.id, parsed.agentName);
    }

    return item;
  }

  async createCampaign(input: CreateCampaignInput): Promise<Campaign> {
    const parsed = CreateCampaignInputSchema.parse(input);
    if (parsed.agentScope === 'read_only') {
      throw new Error('Permission denied: agent has read_only scope');
    }

    const settings = this.store.getSettings();
    const attachments = await this.validateAttachments(parsed.attachments, parsed.attachmentPath);

    const minDelayMs = parsed.minDelayMs ?? settings.defaultMinDelayMs;
    const maxDelayMs = Math.max(minDelayMs, parsed.maxDelayMs ?? settings.defaultMaxDelayMs);

    interface PreparedRecipient {
      recipientId: string;
      name: string;
      phoneNumber?: string;
      renderedMessage: string;
      isKnownContact: boolean;
      warnings: string[];
    }

    const prepared: PreparedRecipient[] = [];
    const seenRecipientIds = new Set<string>();
    let duplicateCount = 0;

    for (const r of parsed.recipients) {
      const identifier = (r.recipientId || r.phoneNumber || '').trim();
      const resolved = await this.activeBridge.resolveRecipient(identifier);

      if (seenRecipientIds.has(resolved.recipientId)) {
        duplicateCount++;
        continue;
      }
      seenRecipientIds.add(resolved.recipientId);

      const warnings: string[] = [];
      if (!resolved.isKnownContact) {
        if (settings.blockUnknownContacts) {
          const blockMessage = `Campaign "${parsed.name}" blocked: "${r.name || resolved.name}" (${resolved.recipientId}) is not a known contact and blockUnknownContacts is enabled.`;
          await this.logAudit('create_campaign', parsed.agentName, blockMessage, 'error', {
            campaignName: parsed.name,
            recipientId: resolved.recipientId,
          });
          this.emitSnapshot();
          throw new Error(blockMessage);
        }

        if (settings.warnOnUnknownContacts) {
          warnings.push(UNKNOWN_CONTACT_WARNING);
        }
      }

      const displayName = r.name.trim() || resolved.name;
      const variables: Record<string, string> = {
        name: displayName,
        phone: resolved.phoneNumber ?? r.phoneNumber ?? '',
        ...(r.variables ?? {}),
      };
      const renderedMessage = renderTemplate(parsed.template, variables);

      prepared.push({
        recipientId: resolved.recipientId,
        name: displayName,
        phoneNumber: resolved.phoneNumber ?? r.phoneNumber,
        renderedMessage,
        isKnownContact: resolved.isKnownContact,
        warnings,
      });
    }

    if (prepared.length === 0) {
      throw new Error('Campaign must contain at least one valid unique recipient.');
    }

    const now = new Date().toISOString();
    const campaignId = makeId('cmp');
    const recipients: CampaignRecipient[] = [];
    const approvalsToCreate: ApprovalItem[] = [];

    for (const entry of prepared) {
      const approvalId = makeId('apr');
      const approval: ApprovalItem = {
        id: approvalId,
        type: 'campaign_message',
        campaignId,
        agentName: parsed.agentName,
        recipientId: entry.recipientId,
        recipientName: entry.name,
        recipientPhone: entry.phoneNumber,
        message: entry.renderedMessage,
        attachments,
        scheduledFor: parsed.scheduledFor,
        isKnownContact: entry.isKnownContact,
        warnings: entry.warnings,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      approvalsToCreate.push(approval);

      recipients.push({
        id: makeId('rcp'),
        approvalId,
        recipientId: entry.recipientId,
        name: entry.name,
        phoneNumber: entry.phoneNumber,
        renderedMessage: entry.renderedMessage,
        isKnownContact: entry.isKnownContact,
        warnings: entry.warnings,
        status: 'pending',
      });
    }

    for (let i = approvalsToCreate.length - 1; i >= 0; i--) {
      await this.store.addApproval(approvalsToCreate[i]);
    }

    const campaign: Campaign = {
      id: campaignId,
      name: parsed.name,
      agentName: parsed.agentName,
      template: parsed.template,
      attachments,
      scheduledFor: parsed.scheduledFor,
      status: 'pending_approval',
      recipients,
      minDelayMs,
      maxDelayMs,
      createdAt: now,
      updatedAt: now,
      stats: computeCampaignStats(recipients),
    };

    await this.store.addCampaign(campaign);

    const unknownCount = recipients.filter((r) => !r.isKnownContact).length;
    await this.logAudit(
      'create_campaign',
      parsed.agentName,
      `Created campaign "${campaign.name}" with ${recipients.length} unique recipient(s)${
        duplicateCount > 0 ? ` (${duplicateCount} duplicate(s) skipped)` : ''
      }`,
      unknownCount > 0 ? 'warning' : 'ok',
      {
        campaignId: campaign.id,
        recipientCount: recipients.length,
        duplicateCount,
        unknownCount,
        attachmentCount: attachments?.length ?? 0,
        scheduledFor: campaign.scheduledFor,
        minDelayMs,
        maxDelayMs,
      }
    );

    for (const approval of approvalsToCreate) {
      this.emitRealtimeEvent('approval.created', { approval });
    }
    this.emitRealtimeEvent('campaign.updated', { campaign });
    this.emitSnapshot();

    const canAutoApproveCampaign =
      parsed.agentScope !== 'draft_only' && !settings.requireApprovalForCampaigns;

    if (canAutoApproveCampaign) {
      return this.approveCampaign(campaign.id);
    }

    return campaign;
  }

  listApprovals(): ApprovalItem[] {
    return this.store.getApprovals();
  }

  async editApproval(
    id: string,
    message: string,
    scheduledFor?: string | null
  ): Promise<ApprovalItem> {
    const parsed = EditApprovalInputSchema.parse({ message, scheduledFor });
    const existing = this.store.getApproval(id);
    if (!existing) {
      throw new Error(`Approval item "${id}" not found.`);
    }

    if (
      existing.status !== 'pending' &&
      existing.status !== 'scheduled' &&
      existing.status !== 'approved'
    ) {
      throw new Error(
        `Cannot edit approval "${id}" while status is "${existing.status}".`
      );
    }

    const updated = await this.store.updateApproval(id, (item) => {
      let nextScheduledFor = item.scheduledFor;
      let nextStatus = item.status;

      if (parsed.scheduledFor === null) {
        nextScheduledFor = undefined;
        if (nextStatus === 'scheduled') {
          nextStatus = 'pending';
        }
      } else if (typeof parsed.scheduledFor === 'string') {
        nextScheduledFor = parsed.scheduledFor;
      }

      return {
        ...item,
        message: parsed.message,
        scheduledFor: nextScheduledFor,
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      };
    });

    if (!updated) {
      throw new Error(`Approval item "${id}" not found.`);
    }

    await this.syncCampaignRecipientFromApproval(updated);
    this.emitRealtimeEvent('approval.updated', { approval: updated });
    this.emitSnapshot();
    return updated;
  }

  async approveItem(id: string): Promise<ApprovalItem> {
    const existing = this.store.getApproval(id);
    if (!existing) {
      throw new Error(`Approval item "${id}" not found.`);
    }

    if (
      existing.status === 'sent' ||
      existing.status === 'sending' ||
      existing.status === 'rejected'
    ) {
      throw new Error(
        `Cannot approve item "${id}" because its status is "${existing.status}".`
      );
    }

    if (existing.status === 'pending' && isFutureTimestamp(existing.scheduledFor)) {
      const scheduled = await this.store.updateApproval(id, (item) => ({
        ...item,
        status: 'scheduled',
        error: undefined,
        updatedAt: new Date().toISOString(),
      }));
      if (!scheduled) {
        throw new Error(`Approval item "${id}" not found.`);
      }
      await this.syncCampaignRecipientFromApproval(scheduled);
      await this.logAudit(
        'approve_item',
        'user',
        `Approved and scheduled message to ${scheduled.recipientName} for ${scheduled.scheduledFor}`,
        'ok',
        {
          approvalId: scheduled.id,
          campaignId: scheduled.campaignId,
          scheduledFor: scheduled.scheduledFor,
        }
      );
      this.emitRealtimeEvent('approval.updated', { approval: scheduled });
      this.emitSnapshot();
      return scheduled;
    }

    await this.store.updateApproval(id, (item) => ({
      ...item,
      status: 'approved',
      error: undefined,
      updatedAt: new Date().toISOString(),
    }));

    await this.logAudit(
      'approve_item',
      'user',
      `Approved message to ${existing.recipientName} (${existing.recipientId})`,
      'ok',
      { approvalId: existing.id, campaignId: existing.campaignId }
    );

    return this.dispatchApprovalItem(id, 'user');
  }

  async rejectItem(id: string, reason?: string): Promise<ApprovalItem> {
    const existing = this.store.getApproval(id);
    if (!existing) {
      throw new Error(`Approval item "${id}" not found.`);
    }

    if (existing.status === 'sent' || existing.status === 'sending') {
      throw new Error(
        `Cannot reject item "${id}" because its status is "${existing.status}".`
      );
    }

    const rejected = await this.store.updateApproval(id, (item) => ({
      ...item,
      status: 'rejected',
      error: reason?.trim() ? reason.trim() : item.error,
      updatedAt: new Date().toISOString(),
    }));

    if (!rejected) {
      throw new Error(`Approval item "${id}" not found.`);
    }

    await this.syncCampaignRecipientFromApproval(rejected);
    await this.logAudit(
      'reject_item',
      'user',
      `Rejected message to ${rejected.recipientName}${reason ? `: ${reason}` : ''}`,
      'ok',
      { approvalId: rejected.id, campaignId: rejected.campaignId, reason }
    );
    this.emitRealtimeEvent('approval.updated', { approval: rejected });
    this.emitSnapshot();
    return rejected;
  }

  async approveAllPending(): Promise<ApprovalItem[]> {
    const pendingItems = this.store
      .getApprovals()
      .filter((item) => item.status === 'pending')
      .reverse();

    const results: ApprovalItem[] = [];
    for (const item of pendingItems) {
      if (this.disposed) {
        break;
      }
      const current = this.store.getApproval(item.id);
      if (!current || current.status !== 'pending') {
        continue;
      }
      const processed = await this.approveItem(item.id);
      results.push(processed);
    }
    return results;
  }

  listCampaigns(): Campaign[] {
    return this.store.getCampaigns();
  }

  async approveCampaign(campaignId: string): Promise<Campaign> {
    const existing = this.store.getCampaign(campaignId);
    if (!existing) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    if (existing.status === 'completed' || existing.status === 'cancelled') {
      throw new Error(
        `Cannot approve campaign "${campaignId}" because it is "${existing.status}".`
      );
    }

    const now = new Date().toISOString();

    if (existing.status === 'pending_approval' && isFutureTimestamp(existing.scheduledFor)) {
      for (const recipient of existing.recipients) {
        if (recipient.status === 'pending') {
          await this.store.updateApproval(recipient.approvalId, (item) =>
            item.status === 'pending'
              ? { ...item, status: 'scheduled', updatedAt: now }
              : item
          );
        }
      }

      const scheduled = await this.store.updateCampaign(campaignId, (campaign) => {
        const nextRecipients = campaign.recipients.map((r) =>
          r.status === 'pending' ? { ...r, status: 'scheduled' as const } : r
        );
        return {
          ...campaign,
          status: 'scheduled',
          recipients: nextRecipients,
          stats: computeCampaignStats(nextRecipients),
          updatedAt: now,
        };
      });

      if (!scheduled) {
        throw new Error(`Campaign "${campaignId}" not found.`);
      }

      await this.logAudit(
        'campaign_scheduled',
        'user',
        `Approved and scheduled campaign "${scheduled.name}" for ${scheduled.scheduledFor}`,
        'ok',
        {
          campaignId: scheduled.id,
          scheduledFor: scheduled.scheduledFor,
          stats: scheduled.stats,
        }
      );
      this.emitRealtimeEvent('campaign.updated', { campaign: scheduled });
      this.emitSnapshot();
      return scheduled;
    }

    for (const recipient of existing.recipients) {
      if (recipient.status === 'pending' || recipient.status === 'scheduled') {
        await this.store.updateApproval(recipient.approvalId, (item) =>
          item.status === 'pending' || item.status === 'scheduled'
            ? { ...item, status: 'approved', updatedAt: now }
            : item
        );
      }
    }

    const updated = await this.store.updateCampaign(campaignId, (campaign) => {
      const nextRecipients = campaign.recipients.map((r) =>
        r.status === 'pending' || r.status === 'scheduled'
          ? { ...r, status: 'approved' as const }
          : r
      );
      return {
        ...campaign,
        status: 'running',
        recipients: nextRecipients,
        stats: computeCampaignStats(nextRecipients),
        updatedAt: now,
      };
    });

    if (!updated) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    await this.logAudit(
      'campaign_started',
      'user',
      `Approved and started campaign "${updated.name}" (${updated.stats.approved} queued to send)`,
      'ok',
      { campaignId: updated.id, stats: updated.stats }
    );
    this.emitRealtimeEvent('campaign.updated', { campaign: updated });
    this.emitSnapshot();

    this.startCampaignLoop(campaignId);
    return updated;
  }

  async pauseCampaign(campaignId: string): Promise<Campaign> {
    const existing = this.store.getCampaign(campaignId);
    if (!existing) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    if (existing.status === 'completed' || existing.status === 'cancelled') {
      throw new Error(
        `Cannot pause campaign "${campaignId}" because it is "${existing.status}".`
      );
    }

    this.clearCampaignTimer(campaignId);

    const updated = await this.store.updateCampaign(campaignId, (campaign) => ({
      ...campaign,
      status: 'paused',
      updatedAt: new Date().toISOString(),
    }));

    if (!updated) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    await this.logAudit(
      'campaign_paused',
      'user',
      `Paused campaign "${updated.name}"`,
      'ok',
      { campaignId: updated.id, stats: updated.stats }
    );
    this.emitRealtimeEvent('campaign.updated', { campaign: updated });
    this.emitSnapshot();
    return updated;
  }

  async resumeCampaign(campaignId: string): Promise<Campaign> {
    const existing = this.store.getCampaign(campaignId);
    if (!existing) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    if (existing.status === 'running') {
      this.startCampaignLoop(campaignId);
      return existing;
    }

    if (existing.status !== 'paused') {
      throw new Error(
        `Cannot resume campaign "${campaignId}" from status "${existing.status}".`
      );
    }

    const updated = await this.store.updateCampaign(campaignId, (campaign) => ({
      ...campaign,
      status: 'running',
      updatedAt: new Date().toISOString(),
    }));

    if (!updated) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    await this.logAudit(
      'campaign_started',
      'user',
      `Resumed campaign "${updated.name}" (${updated.stats.approved} remaining)`,
      'ok',
      { campaignId: updated.id, stats: updated.stats }
    );
    this.emitRealtimeEvent('campaign.updated', { campaign: updated });
    this.emitSnapshot();

    this.startCampaignLoop(campaignId);
    return updated;
  }

  async cancelCampaign(campaignId: string): Promise<Campaign> {
    const existing = this.store.getCampaign(campaignId);
    if (!existing) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    if (existing.status === 'completed' || existing.status === 'cancelled') {
      return existing;
    }

    this.clearCampaignTimer(campaignId);
    const now = new Date().toISOString();

    for (const recipient of existing.recipients) {
      if (
        recipient.status === 'pending' ||
        recipient.status === 'scheduled' ||
        recipient.status === 'approved'
      ) {
        await this.store.updateApproval(recipient.approvalId, (item) =>
          item.status === 'pending' ||
          item.status === 'scheduled' ||
          item.status === 'approved'
            ? {
                ...item,
                status: 'rejected',
                error: 'Campaign cancelled',
                updatedAt: now,
              }
            : item
        );
      }
    }

    const updated = await this.store.updateCampaign(campaignId, (campaign) => {
      const nextRecipients = campaign.recipients.map((r) =>
        r.status === 'pending' || r.status === 'scheduled' || r.status === 'approved'
          ? { ...r, status: 'rejected' as const, error: 'Campaign cancelled' }
          : r
      );
      return {
        ...campaign,
        status: 'cancelled',
        recipients: nextRecipients,
        stats: computeCampaignStats(nextRecipients),
        completedAt: now,
        updatedAt: now,
      };
    });

    if (!updated) {
      throw new Error(`Campaign "${campaignId}" not found.`);
    }

    await this.logAudit(
      'campaign_cancelled',
      'user',
      `Cancelled campaign "${updated.name}"`,
      'warning',
      { campaignId: updated.id, stats: updated.stats }
    );
    this.emitRealtimeEvent('campaign.updated', { campaign: updated });
    this.emitSnapshot();
    return updated;
  }

  listTemplates(): MessageTemplate[] {
    return this.store.getTemplates();
  }

  async createTemplate(
    input: CreateTemplateInput,
    actor = 'user'
  ): Promise<MessageTemplate> {
    const parsed = CreateTemplateInputSchema.parse(input);
    const now = new Date().toISOString();
    const template: MessageTemplate = {
      id: makeId('tpl'),
      name: parsed.name.trim(),
      description: parsed.description?.trim() || undefined,
      body: parsed.body,
      variables: extractTemplateVariables(parsed.body),
      createdAt: now,
      updatedAt: now,
    };

    await this.store.addTemplate(template);
    await this.logAudit(
      'template_created',
      actor,
      `Created template "${template.name}"`,
      'ok',
      { templateId: template.id, variables: template.variables }
    );
    this.emitSnapshot();
    return template;
  }

  async deleteTemplate(id: string, actor = 'user'): Promise<void> {
    const existing = this.store.getTemplate(id);
    if (!existing) {
      throw new Error(`Template "${id}" not found.`);
    }
    await this.store.deleteTemplate(id);
    await this.logAudit(
      'template_deleted',
      actor,
      `Deleted template "${existing.name}"`,
      'ok',
      { templateId: id }
    );
    this.emitSnapshot();
  }

  listAgentProfiles(): AgentProfile[] {
    return this.store.getAgentProfiles();
  }

  async createAgentProfile(
    input: CreateAgentProfileInput,
    actor = 'user'
  ): Promise<AgentProfile> {
    const parsed = CreateAgentProfileInputSchema.parse(input);
    const now = new Date().toISOString();
    const profile: AgentProfile = {
      id: makeId('agt'),
      name: parsed.name.trim(),
      description: parsed.description?.trim() || undefined,
      apiKey: `wa_agent_${crypto.randomBytes(24).toString('hex')}`,
      scope: parsed.scope,
      enabled: true,
      createdAt: now,
      requestCount: 0,
    };

    await this.store.addAgentProfile(profile);
    await this.logAudit(
      'agent_profile_updated',
      actor,
      `Created agent profile "${profile.name}" (scope: ${profile.scope})`,
      'ok',
      { profileId: profile.id, scope: profile.scope }
    );
    this.emitSnapshot();
    return profile;
  }

  async updateAgentProfile(
    id: string,
    patch: UpdateAgentProfileInput,
    actor = 'user'
  ): Promise<AgentProfile> {
    const parsed = UpdateAgentProfileInputSchema.parse(patch);
    const updated = await this.store.updateAgentProfile(id, (profile) => ({
      ...profile,
      name: parsed.name !== undefined ? parsed.name.trim() : profile.name,
      description:
        parsed.description !== undefined
          ? parsed.description.trim() || undefined
          : profile.description,
      scope: parsed.scope ?? profile.scope,
      enabled: parsed.enabled ?? profile.enabled,
    }));

    if (!updated) {
      throw new Error(`Agent profile "${id}" not found.`);
    }

    await this.logAudit(
      'agent_profile_updated',
      actor,
      `Updated agent profile "${updated.name}" (scope: ${updated.scope}, enabled: ${updated.enabled})`,
      'ok',
      { profileId: updated.id, patch: parsed }
    );
    this.emitSnapshot();
    return updated;
  }

  async deleteAgentProfile(id: string, actor = 'user'): Promise<void> {
    const existing = this.store.getAgentProfile(id);
    if (!existing) {
      throw new Error(`Agent profile "${id}" not found.`);
    }
    await this.store.deleteAgentProfile(id);
    await this.logAudit(
      'agent_profile_updated',
      actor,
      `Deleted agent profile "${existing.name}"`,
      'warning',
      { profileId: id }
    );
    this.emitSnapshot();
  }

  listWebhooks(): WebhookSubscription[] {
    return this.store.getWebhooks();
  }

  async createWebhook(
    input: CreateWebhookInput,
    actor = 'user'
  ): Promise<WebhookSubscription> {
    const parsed = CreateWebhookInputSchema.parse(input);
    const webhook: WebhookSubscription = {
      id: makeId('whk'),
      name: parsed.name.trim(),
      url: parsed.url.trim(),
      events: Array.from(new Set(parsed.events)),
      secret: parsed.secret,
      enabled: parsed.enabled,
      createdAt: new Date().toISOString(),
      deliveryCount: 0,
    };

    await this.store.addWebhook(webhook);
    await this.logAudit(
      'webhook_updated',
      actor,
      `Created webhook "${webhook.name}" (${webhook.url})`,
      'ok',
      { webhookId: webhook.id, events: webhook.events }
    );
    this.emitSnapshot();
    return webhook;
  }

  async toggleWebhook(
    id: string,
    enabled: boolean,
    actor = 'user'
  ): Promise<WebhookSubscription> {
    const updated = await this.store.updateWebhook(id, (webhook) => ({
      ...webhook,
      enabled: Boolean(enabled),
    }));

    if (!updated) {
      throw new Error(`Webhook "${id}" not found.`);
    }

    await this.logAudit(
      'webhook_updated',
      actor,
      `${updated.enabled ? 'Enabled' : 'Disabled'} webhook "${updated.name}"`,
      'ok',
      { webhookId: updated.id, enabled: updated.enabled }
    );
    this.emitSnapshot();
    return updated;
  }

  async deleteWebhook(id: string, actor = 'user'): Promise<void> {
    const existing = this.store.getWebhook(id);
    if (!existing) {
      throw new Error(`Webhook "${id}" not found.`);
    }
    await this.store.deleteWebhook(id);
    await this.logAudit(
      'webhook_updated',
      actor,
      `Deleted webhook "${existing.name}"`,
      'ok',
      { webhookId: id }
    );
    this.emitSnapshot();
  }

  listAuditLogs(limit = 100): AuditLogEntry[] {
    return this.store.getAuditLogs(limit);
  }

  async openChatInWhatsApp(chatId: string): Promise<void> {
    if (typeof this.activeBridge.openChat === 'function') {
      await this.activeBridge.openChat(chatId);
    }
  }

  onChange(listener: (snapshot: AppSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onRealtimeEvent(listener: (event: RealtimeEvent) => void): () => void {
    this.realtimeListeners.add(listener);
    return () => {
      this.realtimeListeners.delete(listener);
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.bridgeIncomingUnsubscribe) {
      this.bridgeIncomingUnsubscribe();
      this.bridgeIncomingUnsubscribe = null;
    }
    for (const campaignId of Array.from(this.activeCampaignTimers.keys())) {
      this.clearCampaignTimer(campaignId);
    }
    this.webhookDispatcher.dispose();
    (this.liveBridge as DisposableBridge).dispose?.();
    this.listeners.clear();
    this.realtimeListeners.clear();
  }
}
