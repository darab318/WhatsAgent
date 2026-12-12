import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AppStore,
  DEFAULT_SAFETY_SETTINGS,
  DemoWhatsAppBridge,
  WebhookDispatcher,
  WhatsAgentService,
} from '../src/core';
import type { ApprovalItem, AppSnapshot, Campaign, RealtimeEvent } from '../src/shared/types';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsagent-test-'));
  tempDirs.push(dir);
  return dir;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8_000,
  intervalMs = 30,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition was not satisfied within ${timeoutMs}ms`);
}

function createService(schedulerIntervalMs = 200): {
  service: WhatsAgentService;
  demoBridge: DemoWhatsAppBridge;
  store: AppStore;
} {
  const store = new AppStore(':memory:');
  const demoBridge = new DemoWhatsAppBridge();
  const service = new WhatsAgentService({
    store,
    liveBridge: demoBridge,
    demoBridge,
    initialMode: 'demo',
    schedulerIntervalMs,
  });
  return { service, demoBridge, store };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AppStore', () => {
  it('persists data atomically to disk and re-hydrates accurately in a new instance', async () => {
    const dir = createTempDir();
    const store1 = new AppStore(dir);

    const filePath = store1.getFilePath();
    expect(filePath).toBe(path.join(dir, 'whatsagent-store.json'));
    expect(fs.existsSync(filePath!)).toBe(true);

    const originalApiKey = store1.getApiKey();
    expect(originalApiKey).toMatch(/^[a-f0-9]{64}$/);

    await store1.updateSettings({
      requireApprovalForSingleMessages: false,
      maxMessagesPerHour: 12,
      defaultMinDelayMs: 4000,
      defaultMaxDelayMs: 2000, // Should clamp to >= defaultMinDelayMs
    });

    const approval: ApprovalItem = {
      id: 'apr_persist_001',
      type: 'single_message',
      agentName: 'claude-desktop',
      recipientId: '447700900111@c.us',
      recipientName: 'Sarah Jenkins',
      recipientPhone: '+447700900111',
      message: 'Remember thick socks for Friday!',
      isKnownContact: true,
      warnings: [],
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await store1.addApproval(approval);

    await store1.addAuditLog({
      id: 'aud_persist_001',
      timestamp: new Date().toISOString(),
      agentName: 'claude-desktop',
      action: 'queue_message',
      summary: 'Queued reminder to Sarah Jenkins',
      status: 'ok',
    });

    const now = Date.now();
    await store1.recordSentTimestamp(now);
    await store1.flush();

    // No stray .tmp files left behind
    const filesInDir = fs.readdirSync(dir);
    expect(filesInDir).toEqual(['whatsagent-store.json']);

    // Re-read in a fresh AppStore instance
    const store2 = new AppStore(dir);
    expect(store2.getApiKey()).toBe(originalApiKey);
    expect(store2.getSettings().requireApprovalForSingleMessages).toBe(false);
    expect(store2.getSettings().maxMessagesPerHour).toBe(12);
    expect(store2.getSettings().defaultMinDelayMs).toBe(4000);
    expect(store2.getSettings().defaultMaxDelayMs).toBe(4000);
    expect(store2.getApproval('apr_persist_001')?.message).toBe(
      'Remember thick socks for Friday!',
    );
    expect(store2.getAuditLogs(10)).toHaveLength(1);
    expect(store2.getRateLimitCounts(now).sentLastHour).toBe(1);

    // Regenerate API key and verify persistence
    const rotatedKey = await store2.regenerateApiKey();
    expect(rotatedKey).not.toBe(originalApiKey);
    await store2.flush();

    const store3 = new AppStore(dir);
    expect(store3.getApiKey()).toBe(rotatedKey);
  });

  it('safely migrates a legacy Phase 1 store file without Phase 2 fields and preserves existing data', () => {
    const dir = createTempDir();
    const storePath = path.join(dir, 'whatsagent-store.json');
    const legacyApiKey = 'a'.repeat(64);
    const legacyPayload = {
      apiKey: legacyApiKey,
      settings: {
        requireApprovalForSingleMessages: true,
        requireApprovalForCampaigns: true,
        warnOnUnknownContacts: true,
        blockUnknownContacts: false,
        maxMessagesPerHour: 25,
        maxMessagesPerDay: 120,
        defaultMinDelayMs: 5000,
        defaultMaxDelayMs: 12000,
      },
      approvals: [
        {
          id: 'apr_legacy_001',
          type: 'single_message',
          agentName: 'legacy-agent',
          recipientId: '447700900111@c.us',
          recipientName: 'Sarah Jenkins',
          message: 'Legacy draft preserved',
          isKnownContact: true,
          warnings: [],
          status: 'pending',
          createdAt: '2026-01-01T10:00:00.000Z',
          updatedAt: '2026-01-01T10:00:00.000Z',
        },
      ],
      campaigns: [
        {
          id: 'cmp_legacy_001',
          name: 'Legacy Campaign',
          agentName: 'legacy-agent',
          template: 'Hi {name}',
          status: 'completed',
          recipients: [],
          minDelayMs: 5000,
          maxDelayMs: 10000,
          createdAt: '2026-01-01T10:00:00.000Z',
          updatedAt: '2026-01-01T10:00:00.000Z',
          stats: {
            total: 2,
            pending: 0,
            approved: 0,
            sent: 2,
            failed: 0,
            rejected: 0,
          },
        },
      ],
      auditLogs: [],
      sentTimestamps: [],
    };
    fs.writeFileSync(storePath, JSON.stringify(legacyPayload, null, 2), 'utf8');

    const upgraded = new AppStore(dir);
    expect(upgraded.getApiKey()).toBe(legacyApiKey);
    expect(upgraded.getSettings().maxMessagesPerHour).toBe(25);
    expect(upgraded.getSettings().maxAttachmentSizeMb).toBe(
      DEFAULT_SAFETY_SETTINGS.maxAttachmentSizeMb,
    );
    expect(upgraded.getSettings().trustedContacts).toEqual([]);
    expect(upgraded.getSettings().desktopNotifications).toBe(true);
    expect(upgraded.getSettings().minimizeToTrayOnClose).toBe(true);
    expect(upgraded.getApproval('apr_legacy_001')?.message).toBe('Legacy draft preserved');
    expect(upgraded.getCampaign('cmp_legacy_001')?.stats.scheduled).toBe(0);
    expect(upgraded.getTemplates()).toHaveLength(3);
    expect(upgraded.getAgentProfiles()).toEqual([]);
    expect(upgraded.getWebhooks()).toEqual([]);
    expect(upgraded.getIncomingMessages()).toEqual([]);

    // Confirm upgraded schema was persisted back to disk
    const persisted = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Record<string, unknown>;
    expect(Array.isArray(persisted.templates)).toBe(true);
    expect(Array.isArray(persisted.agentProfiles)).toBe(true);
    expect(Array.isArray(persisted.webhooks)).toBe(true);
    expect(Array.isArray(persisted.incomingMessages)).toBe(true);
  });

  it('recovers cleanly from a corrupted store file by backing it up', () => {
    const dir = createTempDir();
    const storePath = path.join(dir, 'whatsagent-store.json');
    fs.writeFileSync(storePath, '{ invalid json !!!', 'utf8');

    const store = new AppStore(dir);
    expect(store.getSettings()).toEqual(DEFAULT_SAFETY_SETTINGS);
    expect(store.getApiKey()).toMatch(/^[a-f0-9]{64}$/);

    const files = fs.readdirSync(dir);
    expect(files.some((name) => name.startsWith('whatsagent-store.json.corrupt.'))).toBe(true);
  });

  it('supports :memory: mode without touching disk and tracks hourly/daily rate windows', async () => {
    const store = new AppStore(':memory:');
    expect(store.getFilePath()).toBeNull();
    expect(store.getSettings()).toEqual(DEFAULT_SAFETY_SETTINGS);

    const now = Date.now();
    const twoHoursAgo = now - 2 * 60 * 60 * 1000;
    const thirtyHoursAgo = now - 30 * 60 * 60 * 1000;

    await store.recordSentTimestamp(thirtyHoursAgo);
    await store.recordSentTimestamp(twoHoursAgo);
    await store.recordSentTimestamp(now - 5_000);
    await store.recordSentTimestamp(now);

    const counts = store.getRateLimitCounts(now);
    expect(counts.sentLastHour).toBe(2);
    expect(counts.sentLastDay).toBe(3);
  });
});

describe('DemoWhatsAppBridge', () => {
  it('returns demo_ready status, seeded chats, messages, contacts, and supports sending', async () => {
    const bridge = new DemoWhatsAppBridge();

    const status = await bridge.getStatus();
    expect(status.mode).toBe('demo');
    expect(status.state).toBe('demo_ready');
    expect(status.waJsLoaded).toBe(true);
    expect(status.accountName).toBeTruthy();

    const chats = await bridge.listChats(10);
    expect(chats.length).toBeGreaterThanOrEqual(6);
    const tripGroup = chats.find((c) => c.name.includes('Ice Skating Trip'));
    expect(tripGroup).toBeDefined();
    expect(tripGroup?.isGroup).toBe(true);

    const limitedChats = await bridge.listChats(2);
    expect(limitedChats).toHaveLength(2);

    const groupMsgs = await bridge.getMessages(tripGroup!.id, 5);
    expect(groupMsgs).toHaveLength(5);
    expect(groupMsgs[0].chatId).toBe(tripGroup!.id);

    const contactsByName = await bridge.searchContacts('Sarah');
    expect(contactsByName).toHaveLength(1);
    expect(contactsByName[0].id).toBe('447700900111@c.us');
    expect(contactsByName[0].phoneNumber).toBe('+447700900111');

    const contactsByPhone = await bridge.searchContacts('900333');
    expect(contactsByPhone).toHaveLength(1);
    expect(contactsByPhone[0].name).toBe('Priya Patel');

    // Resolve known contact by name vs unknown contact by phone
    const known = await bridge.resolveRecipient('David Chen');
    expect(known.recipientId).toBe('447700900222@c.us');
    expect(known.isKnownContact).toBe(true);

    const unknown = await bridge.resolveRecipient('+44 7700 999888');
    expect(unknown.recipientId).toBe('447700999888@c.us');
    expect(unknown.isKnownContact).toBe(false);

    await expect(bridge.resolveRecipient('Nonexistent Person')).rejects.toThrow();

    // Send message and verify it appends to chat history and updates preview
    const sendRes = await bridge.sendMessage('447700900111@c.us', 'See you at 8:30 AM!');
    expect(sendRes.whatsappMessageId).toMatch(/^demo_msg_/);

    const sarahMsgs = await bridge.getMessages('447700900111@c.us', 10);
    expect(sarahMsgs[sarahMsgs.length - 1].body).toBe('See you at 8:30 AM!');
    expect(sarahMsgs[sarahMsgs.length - 1].fromMe).toBe(true);

    // openChat resets unreadCount
    await bridge.openChat('447700900111@c.us');
    expect(bridge.getLastOpenedChatId()).toBe('447700900111@c.us');
    const updatedChats = await bridge.listChats(20);
    const sarahChat = updatedChats.find((c) => c.id === '447700900111@c.us');
    expect(sarahChat?.unreadCount).toBe(0);
    expect(sarahChat?.lastMessagePreview).toBe('See you at 8:30 AM!');
  });
});

describe('WhatsAgentService — Single-Message HITL Queue & Safety Rules', () => {
  it('runs full single-message HITL flow: queue -> edit -> approve -> sent', async () => {
    const { service, demoBridge } = createService();
    const snapshots: AppSnapshot[] = [];
    const unsubscribe = service.onChange((snap) => snapshots.push(snap));

    try {
      const queued = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Original draft message',
        agentName: 'claude-desktop',
      });

      expect(queued.status).toBe('pending');
      expect(queued.recipientId).toBe('447700900111@c.us');
      expect(queued.isKnownContact).toBe(true);
      expect(queued.warnings).toEqual([]);

      const edited = await service.editApproval(
        queued.id,
        'Edited draft: please bring warm gloves!',
      );
      expect(edited.message).toBe('Edited draft: please bring warm gloves!');
      expect(edited.status).toBe('pending');

      const sent = await service.approveItem(queued.id);
      expect(sent.status).toBe('sent');
      expect(sent.whatsappMessageId).toBeTruthy();
      expect(sent.sentAt).toBeTruthy();

      const messages = await demoBridge.getMessages('447700900111@c.us', 20);
      expect(messages[messages.length - 1].body).toBe(
        'Edited draft: please bring warm gloves!',
      );

      const logs = service.listAuditLogs(20);
      expect(logs.some((l) => l.action === 'queue_message' && l.agentName === 'claude-desktop')).toBe(
        true,
      );
      expect(logs.some((l) => l.action === 'approve_item' && l.agentName === 'user')).toBe(true);
      expect(logs.some((l) => l.action === 'send_message')).toBe(true);
      expect(snapshots.length).toBeGreaterThan(0);
    } finally {
      unsubscribe();
      service.dispose();
    }
  });

  it('supports rejecting a pending approval item and blocks subsequent approval or edit', async () => {
    const { service } = createService();
    try {
      const queued = await service.queueMessage({
        recipient: 'David Chen',
        message: 'Wrong timing reminder',
        agentName: 'cursor',
      });

      const rejected = await service.rejectItem(queued.id, 'Already confirmed in person');
      expect(rejected.status).toBe('rejected');
      expect(rejected.error).toBe('Already confirmed in person');

      await expect(service.approveItem(queued.id)).rejects.toThrow(/rejected/);
      await expect(service.editApproval(queued.id, 'Too late')).rejects.toThrow(/rejected/);

      const logs = service.listAuditLogs(10);
      expect(logs.some((l) => l.action === 'reject_item')).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('warns on unknown contacts by default and blocks them when blockUnknownContacts is enabled', async () => {
    const { service } = createService();
    try {
      const queuedUnknown = await service.queueMessage({
        recipient: '+44 7700 900999',
        recipientName: 'New Parent',
        message: 'Welcome to Year 5!',
        agentName: 'gemini-cli',
      });

      expect(queuedUnknown.isKnownContact).toBe(false);
      expect(queuedUnknown.warnings.length).toBeGreaterThan(0);
      expect(queuedUnknown.warnings[0]).toMatch(/not a known contact/i);

      await service.updateSettings({ blockUnknownContacts: true });

      await expect(
        service.queueMessage({
          recipient: '+44 7700 900888',
          recipientName: 'Blocked Stranger',
          message: 'Hello stranger',
          agentName: 'gemini-cli',
        }),
      ).rejects.toThrow(/blockUnknownContacts/i);
    } finally {
      service.dispose();
    }
  });

  it('dispatches immediately in auto-approve mode when requireApprovalForSingleMessages is false', async () => {
    const { service, demoBridge } = createService();
    try {
      await service.updateSettings({ requireApprovalForSingleMessages: false });

      const result = await service.queueMessage({
        recipient: 'Priya Patel',
        message: 'Auto-approved confirmation!',
        agentName: 'codex',
      });

      expect(result.status).toBe('sent');
      expect(result.whatsappMessageId).toBeTruthy();

      const msgs = await demoBridge.getMessages('447700900333@c.us', 10);
      expect(msgs[msgs.length - 1].body).toBe('Auto-approved confirmation!');
    } finally {
      service.dispose();
    }
  });

  it('enforces hourly and daily rate caps accurately', async () => {
    const { service } = createService();
    try {
      await service.updateSettings({
        requireApprovalForSingleMessages: false,
        maxMessagesPerHour: 2,
        maxMessagesPerDay: 10,
      });

      const first = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Message 1',
        agentName: 'rate-tester',
      });
      const second = await service.queueMessage({
        recipient: 'David Chen',
        message: 'Message 2',
        agentName: 'rate-tester',
      });
      const third = await service.queueMessage({
        recipient: 'Priya Patel',
        message: 'Message 3 (should hit hourly cap)',
        agentName: 'rate-tester',
      });

      expect(first.status).toBe('sent');
      expect(second.status).toBe('sent');
      expect(third.status).toBe('failed');
      expect(third.error).toMatch(/Hourly rate limit reached/i);

      await service.updateSettings({
        maxMessagesPerHour: 10,
        maxMessagesPerDay: 2,
      });

      const fourth = await service.queueMessage({
        recipient: 'Marcus Okonkwo',
        message: 'Message 4 (should hit daily cap)',
        agentName: 'rate-tester',
      });
      expect(fourth.status).toBe('failed');
      expect(fourth.error).toMatch(/Daily rate limit reached/i);
    } finally {
      service.dispose();
    }
  });

  it('approves all pending items in FIFO order via approveAllPending()', async () => {
    const { service, demoBridge } = createService();
    try {
      const m1 = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'First queued message',
        agentName: 'batch-agent',
      });
      const m2 = await service.queueMessage({
        recipient: 'David Chen',
        message: 'Second queued message',
        agentName: 'batch-agent',
      });

      const processed = await service.approveAllPending();
      expect(processed).toHaveLength(2);
      expect(processed[0].id).toBe(m1.id);
      expect(processed[1].id).toBe(m2.id);
      expect(processed.every((item) => item.status === 'sent')).toBe(true);

      const sarahMsgs = await demoBridge.getMessages('447700900111@c.us', 5);
      expect(sarahMsgs[sarahMsgs.length - 1].body).toBe('First queued message');
    } finally {
      service.dispose();
    }
  });
});

describe('WhatsAgentService — Media Attachments', () => {
  it('validates PDF/PNG attachments, infers MIME & filename, delivers on DemoWhatsAppBridge, and rejects missing/oversized files', async () => {
    const { service, demoBridge } = createService();
    const dir = createTempDir();

    try {
      const pdfPath = path.join(dir, 'skating-consent-form.pdf');
      const pngPath = path.join(dir, 'rink-map.png');
      fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%Demo consent form\n'));
      fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      const queued = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Please see the attached consent form and rink map.',
        attachments: [{ filePath: pdfPath }, { filePath: pngPath, caption: 'Rink map' }],
        agentName: 'claude-desktop',
      });

      expect(queued.attachments).toHaveLength(2);
      expect(queued.attachments?.[0].filename).toBe('skating-consent-form.pdf');
      expect(queued.attachments?.[0].mimeType).toBe('application/pdf');
      expect(queued.attachments?.[0].sizeBytes).toBeGreaterThan(0);
      expect(queued.attachments?.[1].filename).toBe('rink-map.png');
      expect(queued.attachments?.[1].mimeType).toBe('image/png');

      const sent = await service.approveItem(queued.id);
      expect(sent.status).toBe('sent');

      const msgs = await demoBridge.getMessages('447700900111@c.us', 10);
      const pdfMsg = msgs.find((m) => m.attachmentFilename === 'skating-consent-form.pdf');
      const pngMsg = msgs.find((m) => m.attachmentFilename === 'rink-map.png');
      expect(pdfMsg?.type).toBe('document');
      expect(pngMsg?.type).toBe('image');

      // Missing file must be rejected cleanly
      await expect(
        service.queueMessage({
          recipient: 'Sarah Jenkins',
          message: 'Missing file',
          attachments: [{ filePath: path.join(dir, 'does-not-exist.pdf') }],
          agentName: 'claude-desktop',
        }),
      ).rejects.toThrow(/Attachment file not found/i);

      // Oversized file (> maxAttachmentSizeMb) must be rejected cleanly
      await service.updateSettings({ maxAttachmentSizeMb: 1 });
      const bigFilePath = path.join(dir, 'oversized-video.mp4');
      fs.writeFileSync(bigFilePath, Buffer.alloc(1024 * 1024 + 512, 0x41));

      await expect(
        service.queueMessage({
          recipient: 'Sarah Jenkins',
          message: 'Too large',
          attachments: [{ filePath: bigFilePath }],
          agentName: 'claude-desktop',
        }),
      ).rejects.toThrow(/exceeds maximum allowed size/i);
    } finally {
      service.dispose();
    }
  });
});

describe('WhatsAgentService — Scheduler Engine', () => {
  it('handles future-scheduled single messages, future-scheduled campaigns, and clearing a schedule via editApproval', async () => {
    const { service, demoBridge } = createService(150);
    try {
      // 1. Future-scheduled single message: pending -> approve -> scheduled -> auto-dispatches when due
      const dueIn1200Ms = new Date(Date.now() + 1200).toISOString();
      const queuedMsg = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Scheduled morning reminder!',
        scheduledFor: dueIn1200Ms,
        agentName: 'scheduler-agent',
      });
      expect(queuedMsg.status).toBe('pending');
      expect(queuedMsg.scheduledFor).toBe(dueIn1200Ms);

      const scheduledMsg = await service.approveItem(queuedMsg.id);
      expect(scheduledMsg.status).toBe('scheduled');

      await waitForCondition(() => {
        const current = service.listApprovals().find((a) => a.id === queuedMsg.id);
        return current?.status === 'sent';
      }, 6_000);

      const sarahMsgs = await demoBridge.getMessages('447700900111@c.us', 10);
      expect(sarahMsgs[sarahMsgs.length - 1].body).toBe('Scheduled morning reminder!');

      // 2. Clearing a schedule via editApproval(id, text, null) reverts scheduled -> pending
      const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const toClear = await service.queueMessage({
        recipient: 'David Chen',
        message: 'Will clear schedule',
        scheduledFor: farFuture,
        agentName: 'scheduler-agent',
      });
      const scheduledToClear = await service.approveItem(toClear.id);
      expect(scheduledToClear.status).toBe('scheduled');

      const cleared = await service.editApproval(toClear.id, 'Send manually instead', null);
      expect(cleared.scheduledFor).toBeUndefined();
      expect(cleared.status).toBe('pending');
      expect(cleared.message).toBe('Send manually instead');

      // 3. Future-scheduled campaign: pending_approval -> approve -> scheduled -> auto-starts when due -> completed
      const campaignDue = new Date(Date.now() + 1200).toISOString();
      const campaign = await service.createCampaign({
        name: 'Scheduled Trip Reminder',
        agentName: 'scheduler-agent',
        template: 'Hi {name}, scheduled alert for {{student}}!',
        scheduledFor: campaignDue,
        minDelayMs: 200,
        maxDelayMs: 250,
        recipients: [
          { recipientId: '447700900222@c.us', name: 'David Chen', variables: { student: 'Maya' } },
          { recipientId: '447700900333@c.us', name: 'Priya Patel', variables: { student: 'Aarav' } },
        ],
      });
      expect(campaign.status).toBe('pending_approval');

      const scheduledCampaign = await service.approveCampaign(campaign.id);
      expect(scheduledCampaign.status).toBe('scheduled');
      expect(scheduledCampaign.stats.scheduled).toBe(2);

      await waitForCondition(() => {
        const current = service.listCampaigns().find((c) => c.id === campaign.id);
        return current?.status === 'completed';
      }, 6_000);

      const finished = service.listCampaigns().find((c) => c.id === campaign.id)!;
      expect(finished.stats.sent).toBe(2);
      expect(finished.stats.scheduled).toBe(0);
    } finally {
      service.dispose();
    }
  });
});

describe('WhatsAgentService — Per-Agent Profiles, Scopes, Trusted Contacts & Master Key Rotation', () => {
  it('enforces read_only, draft_only, trusted_auto_send scopes, trustedContacts, and master key rotation', async () => {
    const { service } = createService();
    try {
      const readOnlyProfile = await service.createAgentProfile({
        name: 'Observer Bot',
        scope: 'read_only',
      });
      const draftOnlyProfile = await service.createAgentProfile({
        name: 'Draft Bot',
        scope: 'draft_only',
      });
      const trustedAutoProfile = await service.createAgentProfile({
        name: 'Trusted Auto Bot',
        scope: 'trusted_auto_send',
      });

      expect(service.authenticateApiKey(readOnlyProfile.apiKey)?.scope).toBe('read_only');
      expect(service.authenticateApiKey(draftOnlyProfile.apiKey)?.scope).toBe('draft_only');
      expect(service.authenticateApiKey(trustedAutoProfile.apiKey)?.scope).toBe(
        'trusted_auto_send',
      );

      // 1. read_only agent is blocked from queueMessage and createCampaign
      await expect(
        service.queueMessage({
          recipient: 'Sarah Jenkins',
          message: 'Blocked write',
          agentName: readOnlyProfile.name,
          agentScope: 'read_only',
        }),
      ).rejects.toThrow(/read_only/i);

      await expect(
        service.createCampaign({
          name: 'Blocked campaign',
          template: 'Hi {name}',
          recipients: [{ recipientId: '447700900111@c.us', name: 'Sarah Jenkins' }],
          agentName: readOnlyProfile.name,
          agentScope: 'read_only',
        }),
      ).rejects.toThrow(/read_only/i);

      // 2. draft_only agent ALWAYS stays pending even when requireApprovalForSingleMessages is false AND contact is trusted
      await service.updateSettings({
        requireApprovalForSingleMessages: false,
        trustedContacts: ['+447700900111'],
      });
      const draftItem = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Must stay pending for draft_only',
        agentName: draftOnlyProfile.name,
        agentScope: 'draft_only',
      });
      expect(draftItem.status).toBe('pending');

      // 3. trusted_auto_send auto-sends to trustedContacts even while requireApprovalForSingleMessages is true,
      //    while non-trusted contacts still wait in pending
      await service.updateSettings({
        requireApprovalForSingleMessages: true,
        trustedContacts: ['447700900111@c.us'],
      });

      const autoSentTrusted = await service.queueMessage({
        recipient: 'Sarah Jenkins',
        message: 'Auto-sent to trusted contact!',
        agentName: trustedAutoProfile.name,
        agentScope: 'trusted_auto_send',
      });
      expect(autoSentTrusted.status).toBe('sent');

      const pendingNonTrusted = await service.queueMessage({
        recipient: 'David Chen',
        message: 'Non-trusted contact still requires approval',
        agentName: trustedAutoProfile.name,
        agentScope: 'trusted_auto_send',
      });
      expect(pendingNonTrusted.status).toBe('pending');

      // 4. Master API key rotation invalidates old key and activates new key immediately
      const oldMasterKey = service.getGatewayConfig().apiKey;
      expect(service.authenticateApiKey(oldMasterKey)?.type).toBe('master');

      const newMasterKey = await service.rotateMasterApiKey('qa-admin');
      expect(newMasterKey).not.toBe(oldMasterKey);
      expect(service.authenticateApiKey(oldMasterKey)).toBeNull();
      expect(service.authenticateApiKey(newMasterKey)?.type).toBe('master');
      expect(service.getGatewayConfig().apiKey).toBe(newMasterKey);
    } finally {
      service.dispose();
    }
  });
});

describe('WhatsAgentService — Templates CRUD', () => {
  it('ships 3 default templates, auto-extracts {var}/{{var}} on create, and deletes cleanly', async () => {
    const { service } = createService();
    try {
      const defaults = service.listTemplates();
      expect(defaults).toHaveLength(3);
      expect(defaults.map((t) => t.id)).toEqual(
        expect.arrayContaining([
          'tpl_trip_reminder',
          'tpl_permission_slip',
          'tpl_schedule_change',
        ]),
      );

      const created = await service.createTemplate({
        name: 'Skate Size Check',
        description: 'Confirm skate sizes before booking',
        body: 'Hi {name}, please confirm {{student}} shoe size ({{size}}) before {deadline}!',
      });

      expect(created.id).toMatch(/^tpl_/);
      expect(created.variables).toEqual(['name', 'student', 'size', 'deadline']);
      expect(service.listTemplates()).toHaveLength(4);

      await service.deleteTemplate(created.id);
      expect(service.listTemplates()).toHaveLength(3);
      expect(service.listTemplates().some((t) => t.id === created.id)).toBe(false);
    } finally {
      service.dispose();
    }
  });
});

describe('WhatsAgentService — Incoming Messages & HMAC-Signed Webhooks', () => {
  it('computes valid X-WhatsAgent-Signature HMAC-SHA256 headers in WebhookDispatcher', async () => {
    const secret = 'super-secret-webhook-key';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';
    let outcomeStatus: number | undefined;

    const dispatcher = new WebhookDispatcher({
      getWebhooks: () => [
        {
          id: 'whk_unit_1',
          name: 'Unit HMAC Receiver',
          url: 'http://127.0.0.1:9999/hook',
          events: ['message.received'],
          secret,
          enabled: true,
          createdAt: new Date().toISOString(),
          deliveryCount: 0,
        },
      ],
      fetchImpl: (async (_url, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = String(init?.body ?? '');
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
      onDeliveryResult: (outcome) => {
        outcomeStatus = outcome.lastStatus;
      },
    });

    const evt: RealtimeEvent = {
      id: 'evt_unit_1',
      type: 'message.received',
      timestamp: new Date().toISOString(),
      payload: { senderName: 'Sarah Jenkins', body: 'On my way!' },
    };

    await dispatcher.dispatchAndWait(evt);
    dispatcher.dispose();

    const expectedSig =
      'sha256=' + crypto.createHmac('sha256', secret).update(capturedBody, 'utf8').digest('hex');
    expect(capturedHeaders['X-WhatsAgent-Event']).toBe('message.received');
    expect(capturedHeaders['X-WhatsAgent-Delivery']).toMatch(/^dlv_/);
    expect(capturedHeaders['X-WhatsAgent-Signature']).toBe(expectedSig);
    expect(outcomeStatus).toBe(200);
  });

  it('delivers incoming message events to a live localhost HTTP webhook with valid HMAC signature and increments deliveryCount', async () => {
    const { service } = createService();
    const webhookSecret = 'ice-skating-webhook-secret';
    let receivedBody = '';
    let receivedSignature = '';
    let receivedEventHeader = '';

    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString('utf8');
        receivedSignature = String(req.headers['x-whatsagent-signature'] ?? '');
        receivedEventHeader = String(req.headers['x-whatsagent-event'] ?? '');
        res.statusCode = 200;
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const hook = await service.createWebhook({
        name: 'Local Test Webhook',
        url: `http://127.0.0.1:${port}/webhook`,
        events: ['message.received'],
        secret: webhookSecret,
        enabled: true,
      });

      const incoming = await service.simulateIncomingMessage({
        sender: 'Sarah Jenkins',
        body: 'Hi! Leo is ready with thick socks and gloves!',
      });

      expect(incoming.senderName).toBe('Sarah Jenkins');
      expect(service.listIncomingMessages(10)[0]?.id).toBe(incoming.id);

      await waitForCondition(() => {
        const updated = service.listWebhooks().find((w) => w.id === hook.id);
        return (updated?.deliveryCount ?? 0) >= 1;
      }, 5_000);

      const updatedHook = service.listWebhooks().find((w) => w.id === hook.id)!;
      expect(updatedHook.deliveryCount).toBe(1);
      expect(updatedHook.lastStatus).toBe(200);
      expect(updatedHook.lastError).toBeUndefined();

      const expectedSig =
        'sha256=' +
        crypto.createHmac('sha256', webhookSecret).update(receivedBody, 'utf8').digest('hex');
      expect(receivedEventHeader).toBe('message.received');
      expect(receivedSignature).toBe(expectedSig);

      const parsedPayload = JSON.parse(receivedBody) as RealtimeEvent;
      expect(parsedPayload.type).toBe('message.received');
      expect(parsedPayload.payload.body).toBe('Hi! Leo is ready with thick socks and gloves!');
    } finally {
      service.dispose();
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});

describe('WhatsAgentService — Bulk Campaign Pacing Engine', () => {
  it('creates Ice Skating Trip Parents campaign with {name}/{{student}} rendering, deduplication, HITL approval, paced dispatch, and audit logs', async () => {
    const { service, demoBridge } = createService();
    try {
      const campaign = await service.createCampaign({
        name: 'Ice Skating Trip Parents',
        agentName: 'claude-desktop',
        template:
          'Hi {name}! Reminder: {{student}} needs warm gloves and skate size {{skateSize}} for Friday.',
        minDelayMs: 500,
        maxDelayMs: 500,
        recipients: [
          {
            recipientId: '447700900111@c.us',
            name: 'Sarah Jenkins',
            variables: { student: 'Leo', skateSize: 'UK 2' },
          },
          {
            // Duplicate of Sarah Jenkins by phone number — should be deduplicated
            phoneNumber: '+447700900111',
            name: 'Sarah Jenkins Duplicate',
            variables: { student: 'Leo', skateSize: 'UK 2' },
          },
          {
            recipientId: '447700900222@c.us',
            name: 'David Chen',
            variables: { student: 'Maya', skateSize: 'UK 3' },
          },
          {
            phoneNumber: '+447700900333',
            name: 'Priya Patel',
            variables: { student: 'Aarav', skateSize: 'UK 4' },
          },
        ],
      });

      expect(campaign.status).toBe('pending_approval');
      expect(campaign.recipients).toHaveLength(3);
      expect(campaign.stats).toEqual({
        total: 3,
        pending: 3,
        scheduled: 0,
        approved: 0,
        sent: 0,
        failed: 0,
        rejected: 0,
      });

      expect(campaign.recipients[0].renderedMessage).toBe(
        'Hi Sarah Jenkins! Reminder: Leo needs warm gloves and skate size UK 2 for Friday.',
      );
      expect(campaign.recipients[1].renderedMessage).toBe(
        'Hi David Chen! Reminder: Maya needs warm gloves and skate size UK 3 for Friday.',
      );
      expect(campaign.recipients[2].renderedMessage).toBe(
        'Hi Priya Patel! Reminder: Aarav needs warm gloves and skate size UK 4 for Friday.',
      );

      const createLog = service
        .listAuditLogs(20)
        .find((entry) => entry.action === 'create_campaign');
      expect(createLog?.details?.duplicateCount).toBe(1);

      const startedAt = Date.now();
      const running = await service.approveCampaign(campaign.id);
      expect(running.status).toBe('running');

      await waitForCondition(() => {
        const current = service.listCampaigns().find((c) => c.id === campaign.id);
        return current?.status === 'completed';
      }, 8_000);

      const elapsedMs = Date.now() - startedAt;
      expect(elapsedMs).toBeGreaterThanOrEqual(850);

      const completed = service.listCampaigns().find((c) => c.id === campaign.id)!;
      expect(completed.stats.sent).toBe(3);
      expect(completed.stats.failed).toBe(0);
      expect(completed.completedAt).toBeTruthy();

      const davidMsgs = await demoBridge.getMessages('447700900222@c.us', 10);
      expect(davidMsgs[davidMsgs.length - 1].body).toContain('Maya');
      expect(davidMsgs[davidMsgs.length - 1].body).toContain('UK 3');

      const priyaMsgs = await demoBridge.getMessages('447700900333@c.us', 10);
      expect(priyaMsgs[priyaMsgs.length - 1].body).toContain('Aarav');

      const auditActions = service.listAuditLogs(50).map((e) => e.action);
      expect(auditActions).toContain('create_campaign');
      expect(auditActions).toContain('campaign_started');
      expect(auditActions).toContain('send_message');
      expect(auditActions).toContain('campaign_completed');
    } finally {
      service.dispose();
    }
  });

  it('supports pausing and resuming a running campaign cleanly', async () => {
    const { service } = createService();
    try {
      const campaign = await service.createCampaign({
        name: 'Ice Skating Trip — Pause/Resume Test',
        agentName: 'claude-code',
        template: 'Hi {name}, quick update for {{student}}.',
        minDelayMs: 600,
        maxDelayMs: 600,
        recipients: [
          { recipientId: '447700900111@c.us', name: 'Sarah Jenkins', variables: { student: 'Leo' } },
          { recipientId: '447700900222@c.us', name: 'David Chen', variables: { student: 'Maya' } },
          { recipientId: '447700900333@c.us', name: 'Priya Patel', variables: { student: 'Aarav' } },
        ],
      });

      await service.approveCampaign(campaign.id);

      await waitForCondition(() => {
        const current = service.listCampaigns().find((c) => c.id === campaign.id);
        return (current?.stats.sent ?? 0) >= 1;
      }, 4_000);

      const paused = await service.pauseCampaign(campaign.id);
      expect(paused.status).toBe('paused');
      const sentAtPause = paused.stats.sent;
      expect(sentAtPause).toBeGreaterThanOrEqual(1);
      expect(sentAtPause).toBeLessThan(3);

      await new Promise((resolve) => setTimeout(resolve, 750));
      const stillPaused = service.listCampaigns().find((c) => c.id === campaign.id)!;
      expect(stillPaused.status).toBe('paused');
      expect(stillPaused.stats.sent).toBe(sentAtPause);

      const resumed = await service.resumeCampaign(campaign.id);
      expect(resumed.status).toBe('running');

      await waitForCondition(() => {
        const current = service.listCampaigns().find((c) => c.id === campaign.id);
        return current?.status === 'completed';
      }, 8_000);

      const finished = service.listCampaigns().find((c) => c.id === campaign.id)!;
      expect(finished.stats.sent).toBe(3);

      const actions = service.listAuditLogs(50).map((a) => a.action);
      expect(actions).toContain('campaign_paused');
      expect(actions).toContain('campaign_completed');
    } finally {
      service.dispose();
    }
  });

  it('cancels an active campaign and marks remaining recipients & approvals as rejected', async () => {
    const { service } = createService();
    try {
      const campaign: Campaign = await service.createCampaign({
        name: 'Ice Skating Trip — Cancel Test',
        agentName: 'cursor',
        template: 'Hi {name}, check-in for {{student}}.',
        minDelayMs: 800,
        maxDelayMs: 800,
        recipients: [
          { recipientId: '447700900111@c.us', name: 'Sarah Jenkins', variables: { student: 'Leo' } },
          { recipientId: '447700900222@c.us', name: 'David Chen', variables: { student: 'Maya' } },
          { recipientId: '447700900333@c.us', name: 'Priya Patel', variables: { student: 'Aarav' } },
        ],
      });

      await service.approveCampaign(campaign.id);

      await waitForCondition(() => {
        const current = service.listCampaigns().find((c) => c.id === campaign.id);
        return (current?.stats.sent ?? 0) >= 1;
      }, 4_000);

      const cancelled = await service.cancelCampaign(campaign.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.stats.sent).toBe(1);
      expect(cancelled.stats.rejected).toBe(2);
      expect(cancelled.stats.approved).toBe(0);
      expect(cancelled.stats.pending).toBe(0);

      const campaignApprovals = service
        .listApprovals()
        .filter((a) => a.campaignId === campaign.id);
      expect(campaignApprovals.filter((a) => a.status === 'sent')).toHaveLength(1);
      expect(campaignApprovals.filter((a) => a.status === 'rejected')).toHaveLength(2);

      const auditActions = service.listAuditLogs(30).map((e) => e.action);
      expect(auditActions).toContain('campaign_cancelled');
    } finally {
      service.dispose();
    }
  });
});

describe('WA-JS Dependency Bundle Resolution', () => {
  it('resolves @wppconnect/wa-js to its compiled browser bundle on disk', () => {
    const resolvedPath = require.resolve('@wppconnect/wa-js');
    expect(resolvedPath.replace(/\\/g, '/')).toMatch(/\/@wppconnect\/wa-js\/dist\/wppconnect-wa\.js$/);
    expect(fs.existsSync(resolvedPath)).toBe(true);
    expect(fs.statSync(resolvedPath).size).toBeGreaterThan(100_000);
  });
});
