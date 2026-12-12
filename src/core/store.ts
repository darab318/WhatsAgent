import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentProfile,
  ApprovalItem,
  AuditLogEntry,
  Campaign,
  IncomingMessageEvent,
  MessageTemplate,
  SafetySettings,
  WebhookSubscription,
} from '../shared/types';

export const DEFAULT_SAFETY_SETTINGS: SafetySettings = {
  requireApprovalForSingleMessages: true,
  requireApprovalForCampaigns: true,
  warnOnUnknownContacts: true,
  blockUnknownContacts: false,
  maxMessagesPerHour: 30,
  maxMessagesPerDay: 150,
  defaultMinDelayMs: 6000,
  defaultMaxDelayMs: 18000,
  maxAttachmentSizeMb: 16,
  trustedContacts: [],
  desktopNotifications: true,
  minimizeToTrayOnClose: true,
  theme: 'emerald',
};

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  sidebarMode?: 'collapsed' | 'normal' | 'wide';
}

export interface StoreData {
  settings: SafetySettings;
  apiKey: string;
  approvals: ApprovalItem[];
  campaigns: Campaign[];
  templates: MessageTemplate[];
  agentProfiles: AgentProfile[];
  webhooks: WebhookSubscription[];
  incomingMessages: IncomingMessageEvent[];
  auditLogs: AuditLogEntry[];
  sentTimestamps: number[];
  windowBounds?: WindowBounds;
}

const MAX_AUDIT_LOGS = 1000;
const MAX_INCOMING_MESSAGES = 200;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_WINDOW_MS = 25 * 60 * 60 * 1000;
const STORE_FILENAME = 'whatsagent-store.json';

function generateApiKey(): string {
  return crypto.randomBytes(32).toString('hex');
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function createDefaultTemplates(): MessageTemplate[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'tpl_trip_reminder',
      name: 'Trip Reminder',
      description:
        'Remind parents about an upcoming school trip, departure time, and essentials to pack.',
      body: 'Hi {{name}}, friendly reminder that the {{trip_name}} is on {{date}}. Please arrive by {{time}} and remember to pack {{items}}.',
      variables: ['name', 'trip_name', 'date', 'time', 'items'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'tpl_permission_slip',
      name: 'Permission Slip Follow-up',
      description:
        'Follow up with parents whose signed consent form or payment is still outstanding.',
      body: 'Hi {{name}}, we still need {{child_name}}\'s signed permission slip for the {{event_name}} by {{deadline}}. Let us know if you need another copy!',
      variables: ['name', 'child_name', 'event_name', 'deadline'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'tpl_schedule_change',
      name: 'Schedule Change Alert',
      description: 'Notify parents or group members quickly about a time or venue update.',
      body: 'Hi {{name}}, quick update regarding {{event_name}}: {{change_details}}. Please reply to confirm you saw this message.',
      variables: ['name', 'event_name', 'change_details'],
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function createInitialData(): StoreData {
  return {
    settings: clone(DEFAULT_SAFETY_SETTINGS),
    apiKey: generateApiKey(),
    approvals: [],
    campaigns: [],
    templates: createDefaultTemplates(),
    agentProfiles: [],
    webhooks: [],
    incomingMessages: [],
    auditLogs: [],
    sentTimestamps: [],
  };
}

function normalizeCampaignRecord(raw: Campaign): Campaign {
  const stats = raw.stats ?? {
    total: raw.recipients?.length ?? 0,
    pending: 0,
    scheduled: 0,
    approved: 0,
    sent: 0,
    failed: 0,
    rejected: 0,
  };
  return {
    ...raw,
    stats: {
      total: Number(stats.total ?? 0),
      pending: Number(stats.pending ?? 0),
      scheduled: Number(stats.scheduled ?? 0),
      approved: Number(stats.approved ?? 0),
      sent: Number(stats.sent ?? 0),
      failed: Number(stats.failed ?? 0),
      rejected: Number(stats.rejected ?? 0),
    },
  };
}

function normalizeWindowBounds(raw: unknown): WindowBounds | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Partial<WindowBounds>;
  if (
    typeof obj.width !== 'number' ||
    !Number.isFinite(obj.width) ||
    typeof obj.height !== 'number' ||
    !Number.isFinite(obj.height)
  ) {
    return undefined;
  }
  const sidebarMode =
    obj.sidebarMode === 'collapsed' ||
    obj.sidebarMode === 'normal' ||
    obj.sidebarMode === 'wide'
      ? obj.sidebarMode
      : undefined;

  return {
    x: typeof obj.x === 'number' && Number.isFinite(obj.x) ? obj.x : undefined,
    y: typeof obj.y === 'number' && Number.isFinite(obj.y) ? obj.y : undefined,
    width: obj.width,
    height: obj.height,
    sidebarMode,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function atomicRenameWithRetry(
  srcPath: string,
  destPath: string,
  maxAttempts = 4
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await fs.promises.rename(srcPath, destPath);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      await sleep(25 * attempt);
    }
  }
  throw lastError;
}

export class AppStore {
  private readonly isMemory: boolean;
  private readonly filePath: string | null;
  private data: StoreData;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.isMemory = dataDir === ':memory:';
    if (this.isMemory) {
      this.filePath = null;
      this.data = createInitialData();
      return;
    }

    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, STORE_FILENAME);
    this.data = this.loadFromDisk(this.filePath);
  }

  private loadFromDisk(filePath: string): StoreData {
    if (!fs.existsSync(filePath)) {
      const initial = createInitialData();
      this.writeSyncInitial(filePath, initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData> | null;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Store file did not contain a valid JSON object');
      }

      const parsedSettings: Partial<SafetySettings> =
        parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};

      const mergedSettings: SafetySettings = {
        ...clone(DEFAULT_SAFETY_SETTINGS),
        ...parsedSettings,
        trustedContacts: Array.isArray(parsedSettings.trustedContacts)
          ? parsedSettings.trustedContacts.filter(
              (c): c is string => typeof c === 'string' && c.trim().length > 0
            )
          : [],
      };
      if (mergedSettings.defaultMaxDelayMs < mergedSettings.defaultMinDelayMs) {
        mergedSettings.defaultMaxDelayMs = mergedSettings.defaultMinDelayMs;
      }

      const hydrated: StoreData = {
        settings: mergedSettings,
        apiKey:
          typeof parsed.apiKey === 'string' && parsed.apiKey.trim().length > 0
            ? parsed.apiKey
            : generateApiKey(),
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        campaigns: Array.isArray(parsed.campaigns)
          ? parsed.campaigns.map((c) => normalizeCampaignRecord(c))
          : [],
        templates: Array.isArray(parsed.templates)
          ? parsed.templates
          : createDefaultTemplates(),
        agentProfiles: Array.isArray(parsed.agentProfiles) ? parsed.agentProfiles : [],
        webhooks: Array.isArray(parsed.webhooks) ? parsed.webhooks : [],
        incomingMessages: Array.isArray(parsed.incomingMessages)
          ? parsed.incomingMessages.slice(0, MAX_INCOMING_MESSAGES)
          : [],
        auditLogs: Array.isArray(parsed.auditLogs)
          ? parsed.auditLogs.slice(0, MAX_AUDIT_LOGS)
          : [],
        sentTimestamps: Array.isArray(parsed.sentTimestamps)
          ? parsed.sentTimestamps.filter(
              (ts): ts is number => typeof ts === 'number' && Number.isFinite(ts)
            )
          : [],
        windowBounds: normalizeWindowBounds(parsed.windowBounds),
      };

      const needsUpgradePersist =
        !parsed.apiKey ||
        !Array.isArray(parsed.templates) ||
        !Array.isArray(parsed.agentProfiles) ||
        !Array.isArray(parsed.webhooks) ||
        !Array.isArray(parsed.incomingMessages);

      if (needsUpgradePersist) {
        this.writeSyncInitial(filePath, hydrated);
      }

      return hydrated;
    } catch {
      try {
        const backupPath = `${filePath}.corrupt.${Date.now()}`;
        fs.renameSync(filePath, backupPath);
      } catch {
        // Ignore backup failure and reinitialize cleanly.
      }
      const initial = createInitialData();
      this.writeSyncInitial(filePath, initial);
      return initial;
    }
  }

  private writeSyncInitial(filePath: string, data: StoreData): void {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const serialized = JSON.stringify(data, null, 2);
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore cleanup failure.
      }
      fs.writeFileSync(filePath, serialized, { encoding: 'utf8', mode: 0o600 });
    }
  }

  private persist(): Promise<void> {
    if (this.isMemory || !this.filePath) {
      return Promise.resolve();
    }

    const targetPath = this.filePath;
    const nextWrite = this.writeChain
      .catch(() => {
        // Keep the chain alive even if an earlier write failed.
      })
      .then(async () => {
        const payload = JSON.stringify(this.data, null, 2);
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        try {
          await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
          await atomicRenameWithRetry(tmpPath, targetPath);
        } catch (err) {
          try {
            await fs.promises.unlink(tmpPath);
          } catch {
            // Ignore cleanup failure.
          }
          throw err;
        }
      });

    this.writeChain = nextWrite;
    return nextWrite;
  }

  flush(): Promise<void> {
    return this.writeChain;
  }

  getFilePath(): string | null {
    return this.filePath;
  }

  getApiKey(): string {
    return this.data.apiKey;
  }

  async rotateApiKey(): Promise<string> {
    this.data.apiKey = generateApiKey();
    await this.persist();
    return this.data.apiKey;
  }

  async regenerateApiKey(): Promise<string> {
    return this.rotateApiKey();
  }

  getSettings(): SafetySettings {
    return clone(this.data.settings);
  }

  async updateSettings(patch: Partial<SafetySettings>): Promise<SafetySettings> {
    const merged: SafetySettings = {
      ...this.data.settings,
      ...patch,
    };
    if (merged.defaultMaxDelayMs < merged.defaultMinDelayMs) {
      merged.defaultMaxDelayMs = merged.defaultMinDelayMs;
    }
    this.data.settings = merged;
    await this.persist();
    return clone(this.data.settings);
  }

  getApprovals(): ApprovalItem[] {
    return clone(this.data.approvals);
  }

  getApproval(id: string): ApprovalItem | undefined {
    const found = this.data.approvals.find((item) => item.id === id);
    return found ? clone(found) : undefined;
  }

  async addApproval(item: ApprovalItem): Promise<ApprovalItem> {
    const copy = clone(item);
    this.data.approvals.unshift(copy);
    await this.persist();
    return clone(copy);
  }

  async updateApproval(
    id: string,
    updater: (item: ApprovalItem) => ApprovalItem
  ): Promise<ApprovalItem | undefined> {
    const index = this.data.approvals.findIndex((item) => item.id === id);
    if (index === -1) {
      return undefined;
    }
    const updated = clone(updater(clone(this.data.approvals[index])));
    this.data.approvals[index] = updated;
    await this.persist();
    return clone(updated);
  }

  getCampaigns(): Campaign[] {
    return clone(this.data.campaigns);
  }

  getCampaign(id: string): Campaign | undefined {
    const found = this.data.campaigns.find((campaign) => campaign.id === id);
    return found ? clone(found) : undefined;
  }

  async addCampaign(campaign: Campaign): Promise<Campaign> {
    const copy = clone(campaign);
    this.data.campaigns.unshift(copy);
    await this.persist();
    return clone(copy);
  }

  async updateCampaign(
    id: string,
    updater: (campaign: Campaign) => Campaign
  ): Promise<Campaign | undefined> {
    const index = this.data.campaigns.findIndex((campaign) => campaign.id === id);
    if (index === -1) {
      return undefined;
    }
    const updated = clone(updater(clone(this.data.campaigns[index])));
    this.data.campaigns[index] = updated;
    await this.persist();
    return clone(updated);
  }

  getTemplates(): MessageTemplate[] {
    return clone(this.data.templates);
  }

  getTemplate(id: string): MessageTemplate | undefined {
    const found = this.data.templates.find((t) => t.id === id);
    return found ? clone(found) : undefined;
  }

  async addTemplate(template: MessageTemplate): Promise<MessageTemplate> {
    const copy = clone(template);
    this.data.templates.unshift(copy);
    await this.persist();
    return clone(copy);
  }

  async deleteTemplate(id: string): Promise<boolean> {
    const index = this.data.templates.findIndex((t) => t.id === id);
    if (index === -1) {
      return false;
    }
    this.data.templates.splice(index, 1);
    await this.persist();
    return true;
  }

  getAgentProfiles(): AgentProfile[] {
    return clone(this.data.agentProfiles);
  }

  getAgentProfile(id: string): AgentProfile | undefined {
    const found = this.data.agentProfiles.find((p) => p.id === id);
    return found ? clone(found) : undefined;
  }

  async addAgentProfile(profile: AgentProfile): Promise<AgentProfile> {
    const copy = clone(profile);
    this.data.agentProfiles.unshift(copy);
    await this.persist();
    return clone(copy);
  }

  async updateAgentProfile(
    id: string,
    updater: (profile: AgentProfile) => AgentProfile
  ): Promise<AgentProfile | undefined> {
    const index = this.data.agentProfiles.findIndex((p) => p.id === id);
    if (index === -1) {
      return undefined;
    }
    const updated = clone(updater(clone(this.data.agentProfiles[index])));
    this.data.agentProfiles[index] = updated;
    await this.persist();
    return clone(updated);
  }

  async deleteAgentProfile(id: string): Promise<boolean> {
    const index = this.data.agentProfiles.findIndex((p) => p.id === id);
    if (index === -1) {
      return false;
    }
    this.data.agentProfiles.splice(index, 1);
    await this.persist();
    return true;
  }

  recordAgentProfileUsage(id: string, usedAtIso: string): void {
    const index = this.data.agentProfiles.findIndex((p) => p.id === id);
    if (index === -1) {
      return;
    }
    const current = this.data.agentProfiles[index];
    this.data.agentProfiles[index] = {
      ...current,
      lastUsedAt: usedAtIso,
      requestCount: (current.requestCount ?? 0) + 1,
    };
    void this.persist().catch(() => {
      // Background usage persistence errors should not break request authentication.
    });
  }

  getWebhooks(): WebhookSubscription[] {
    return clone(this.data.webhooks);
  }

  getWebhook(id: string): WebhookSubscription | undefined {
    const found = this.data.webhooks.find((w) => w.id === id);
    return found ? clone(found) : undefined;
  }

  async addWebhook(webhook: WebhookSubscription): Promise<WebhookSubscription> {
    const copy = clone(webhook);
    this.data.webhooks.unshift(copy);
    await this.persist();
    return clone(copy);
  }

  async updateWebhook(
    id: string,
    updater: (webhook: WebhookSubscription) => WebhookSubscription
  ): Promise<WebhookSubscription | undefined> {
    const index = this.data.webhooks.findIndex((w) => w.id === id);
    if (index === -1) {
      return undefined;
    }
    const updated = clone(updater(clone(this.data.webhooks[index])));
    this.data.webhooks[index] = updated;
    await this.persist();
    return clone(updated);
  }

  async deleteWebhook(id: string): Promise<boolean> {
    const index = this.data.webhooks.findIndex((w) => w.id === id);
    if (index === -1) {
      return false;
    }
    this.data.webhooks.splice(index, 1);
    await this.persist();
    return true;
  }

  getIncomingMessages(limit = 50, since?: string): IncomingMessageEvent[] {
    const clamped = Math.max(1, Math.min(MAX_INCOMING_MESSAGES, Math.floor(limit)));
    let items = this.data.incomingMessages;
    if (since) {
      const sinceMs = Date.parse(since);
      if (!Number.isNaN(sinceMs)) {
        items = items.filter((m) => Date.parse(m.timestamp) > sinceMs);
      }
    }
    return clone(items.slice(0, clamped));
  }

  async addIncomingMessage(event: IncomingMessageEvent): Promise<IncomingMessageEvent> {
    const copy = clone(event);
    this.data.incomingMessages.unshift(copy);
    if (this.data.incomingMessages.length > MAX_INCOMING_MESSAGES) {
      this.data.incomingMessages.length = MAX_INCOMING_MESSAGES;
    }
    await this.persist();
    return clone(copy);
  }

  getAuditLogs(limit = 100): AuditLogEntry[] {
    const clamped = Math.max(1, Math.min(MAX_AUDIT_LOGS, Math.floor(limit)));
    return clone(this.data.auditLogs.slice(0, clamped));
  }

  async addAuditLog(entry: AuditLogEntry): Promise<AuditLogEntry> {
    const copy = clone(entry);
    this.data.auditLogs.unshift(copy);
    if (this.data.auditLogs.length > MAX_AUDIT_LOGS) {
      this.data.auditLogs.length = MAX_AUDIT_LOGS;
    }
    await this.persist();
    return clone(copy);
  }

  async recordSentTimestamp(timestampMs: number = Date.now()): Promise<void> {
    const cutoff = timestampMs - RETENTION_WINDOW_MS;
    this.data.sentTimestamps = this.data.sentTimestamps.filter((ts) => ts >= cutoff);
    this.data.sentTimestamps.push(timestampMs);
    await this.persist();
  }

  getRateLimitCounts(nowMs: number = Date.now()): {
    sentLastHour: number;
    sentLastDay: number;
  } {
    const hourCutoff = nowMs - ONE_HOUR_MS;
    const dayCutoff = nowMs - ONE_DAY_MS;
    let sentLastHour = 0;
    let sentLastDay = 0;
    for (const ts of this.data.sentTimestamps) {
      if (ts >= dayCutoff) {
        sentLastDay++;
        if (ts >= hourCutoff) {
          sentLastHour++;
        }
      }
    }
    return { sentLastHour, sentLastDay };
  }

  getWindowBounds(): WindowBounds | undefined {
    return this.data.windowBounds ? clone(this.data.windowBounds) : undefined;
  }

  async setWindowBounds(bounds: WindowBounds): Promise<WindowBounds> {
    const normalized = normalizeWindowBounds(bounds);
    if (!normalized) {
      throw new Error('Window bounds must include valid numeric width and height.');
    }
    this.data.windowBounds = normalized;
    await this.persist();
    return clone(normalized);
  }
}
