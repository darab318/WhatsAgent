import fs from 'node:fs';
import type {
  BridgeStatus,
  ChatMessage,
  ChatSummary,
  ContactInfo,
  IncomingMessageEvent,
  MessageAttachment,
  SendMessageResult,
  WhatsAppBridge,
} from '../shared/types';

export interface WebContentsExecutor {
  executeJavaScript<T = unknown>(code: string): Promise<T>;
  isDestroyed(): boolean;
  getURL(): string;
}

const INCOMING_POLL_INTERVAL_MS = 2500;
const MAX_SEEN_INCOMING_IDS = 500;

function stripNonDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function inferWppFileType(mimeType: string): 'image' | 'video' | 'audio' | 'document' {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('video/')) return 'video';
  if (lower.startsWith('audio/')) return 'audio';
  return 'document';
}

function normalizePhoneOrJid(identifier: string): {
  jid: string;
  phoneNumber?: string;
} | null {
  const trimmed = identifier.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.endsWith('@g.us') || trimmed.endsWith('@lid')) {
    return { jid: trimmed };
  }

  if (trimmed.endsWith('@c.us') || trimmed.endsWith('@s.whatsapp.net')) {
    const user = trimmed.split('@')[0] ?? '';
    const digits = stripNonDigits(user);
    if (!digits) {
      return null;
    }
    return {
      jid: `${digits}@c.us`,
      phoneNumber: `+${digits}`,
    };
  }

  const digits = stripNonDigits(trimmed);
  if (digits.length >= 6) {
    return {
      jid: `${digits}@c.us`,
      phoneNumber: `+${digits}`,
    };
  }

  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

interface RawBridgeStatusProbe {
  wppPresent: boolean;
  webpackReady: boolean;
  authenticated: boolean;
  mainReady: boolean;
  accountName?: string;
  phoneNumber?: string;
}

interface RawResolvedRecipient {
  found: boolean;
  recipientId?: string;
  name?: string;
  phoneNumber?: string;
  isKnownContact?: boolean;
}

export class WhatsAppWebBridge implements WhatsAppBridge {
  readonly mode = 'whatsapp-web' as const;

  private executor: WebContentsExecutor | null = null;
  private waJsLoaded = false;
  private lastError: string | undefined;

  private readonly incomingListeners = new Set<(event: IncomingMessageEvent) => void>();
  private incomingPollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingIncoming = false;
  private readonly seenIncomingIds = new Set<string>();
  private disposed = false;

  constructor(executor: WebContentsExecutor | null = null) {
    this.executor = executor;
  }

  attachExecutor(executor: WebContentsExecutor | null): void {
    this.executor = executor;
    if (!executor) {
      this.waJsLoaded = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopIncomingPoller();
    this.incomingListeners.clear();
  }

  private startIncomingPoller(): void {
    if (this.disposed || this.incomingPollTimer) {
      return;
    }
    this.incomingPollTimer = setInterval(() => {
      void this.pollIncomingMessages();
    }, INCOMING_POLL_INTERVAL_MS);
    this.incomingPollTimer.unref?.();
    void this.pollIncomingMessages();
  }

  private stopIncomingPoller(): void {
    if (this.incomingPollTimer) {
      clearInterval(this.incomingPollTimer);
      this.incomingPollTimer = null;
    }
  }

  private async pollIncomingMessages(): Promise<void> {
    if (
      this.disposed ||
      this.pollingIncoming ||
      this.incomingListeners.size === 0 ||
      !this.executor ||
      this.executor.isDestroyed() ||
      !this.waJsLoaded
    ) {
      return;
    }

    const url = this.executor.getURL();
    if (url && !url.toLowerCase().includes('whatsapp.com')) {
      return;
    }

    this.pollingIncoming = true;
    try {
      const drained = await this.executor.executeJavaScript<IncomingMessageEvent[]>(`(async () => {
        const wpp = window.WPP;
        if (!wpp || !(wpp.isReady || wpp.loader?.isReady || wpp.webpack?.isReady)) {
          return [];
        }

        let authenticated = false;
        try {
          authenticated = Boolean(await Promise.resolve(wpp.conn?.isAuthenticated?.()));
        } catch {
          authenticated = false;
        }
        if (!authenticated) {
          return [];
        }

        if (!Array.isArray(window.__whatsagentIncomingQueue)) {
          window.__whatsagentIncomingQueue = [];
        }

        if (!window.__whatsagentIncomingHooked && typeof wpp.on === 'function') {
          window.__whatsagentIncomingHooked = true;

          const toId = (val) => {
            if (!val) return '';
            if (typeof val === 'string') return val;
            if (typeof val._serialized === 'string') return val._serialized;
            if (val.user && val.server) return val.user + '@' + val.server;
            return String(val);
          };

          const mapType = (t) => {
            switch (t) {
              case 'chat':
                return 'text';
              case 'image':
                return 'image';
              case 'document':
                return 'document';
              case 'audio':
              case 'ptt':
                return 'audio';
              case 'video':
                return 'video';
              default:
                return 'other';
            }
          };

          wpp.on('chat.new_message', (msg) => {
            try {
              if (!msg || msg.fromMe || msg.id?.fromMe) {
                return;
              }
              const chatId = toId(msg.chatId || msg.from || msg.id?.remote);
              if (!chatId || chatId === 'status@broadcast') {
                return;
              }
              const isGroup = chatId.endsWith('@g.us');
              const senderId = toId(msg.author || msg.sender || msg.from || chatId) || chatId;
              let phoneNumber;
              if (senderId.endsWith('@c.us') || senderId.endsWith('@s.whatsapp.net')) {
                const digits = String(
                  msg.author?.user || msg.from?.user || senderId.split('@')[0] || ''
                ).replace(/\\D/g, '');
                if (digits) phoneNumber = '+' + digits;
              } else if (senderId.endsWith('@lid')) {
                const directPn =
                  msg.senderObj?.phoneNumber?.user ||
                  msg.senderObj?.phoneNumber?.id ||
                  '';
                const digits = String(directPn).replace(/\\D/g, '');
                if (digits) phoneNumber = '+' + digits;
              }
              const senderName = String(
                msg.notifyName ||
                  msg.senderObj?.name ||
                  msg.senderObj?.pushname ||
                  phoneNumber ||
                  senderId
              );
              const type = mapType(msg.type);
              const body =
                typeof msg.body === 'string' && msg.body.length > 0
                  ? msg.body
                  : typeof msg.caption === 'string' && msg.caption.length > 0
                    ? msg.caption
                    : type !== 'text'
                      ? '[' + type + ']'
                      : '';
              const tsSec = Number(msg.t || 0);
              const timestamp =
                Number.isFinite(tsSec) && tsSec > 0
                  ? new Date(tsSec * 1000).toISOString()
                  : new Date().toISOString();
              const id = toId(msg.id) || ('wpp_in_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));

              const queue = window.__whatsagentIncomingQueue;
              queue.push({
                id,
                chatId,
                senderId,
                senderName,
                phoneNumber,
                body: String(body),
                timestamp,
                isGroup,
                type
              });
              if (queue.length > 100) {
                queue.splice(0, queue.length - 100);
              }
            } catch {
              // Never break WhatsApp Web event loop on malformed message models.
            }
          });
        }

        if (window.__whatsagentIncomingQueue.length === 0) {
          return [];
        }
        return window.__whatsagentIncomingQueue.splice(0, 50);
      })()`);

      if (!Array.isArray(drained) || drained.length === 0) {
        return;
      }

      for (const event of drained) {
        if (!event || !event.id || this.seenIncomingIds.has(event.id)) {
          continue;
        }
        this.seenIncomingIds.add(event.id);
        if (this.seenIncomingIds.size > MAX_SEEN_INCOMING_IDS) {
          const oldest = this.seenIncomingIds.values().next().value;
          if (oldest !== undefined) {
            this.seenIncomingIds.delete(oldest);
          }
        }
        for (const listener of Array.from(this.incomingListeners)) {
          try {
            listener(event);
          } catch {
            // Isolate listener errors.
          }
        }
      }
    } catch {
      // Transient navigation/reload errors during polling are safely ignored.
    } finally {
      this.pollingIncoming = false;
    }
  }

  onIncomingMessage(listener: (event: IncomingMessageEvent) => void): () => void {
    this.incomingListeners.add(listener);
    if (this.incomingListeners.size === 1) {
      this.startIncomingPoller();
    }
    return () => {
      this.incomingListeners.delete(listener);
      if (this.incomingListeners.size === 0) {
        this.stopIncomingPoller();
      }
    };
  }

  private requireActiveExecutor(): WebContentsExecutor {
    if (!this.executor || this.executor.isDestroyed()) {
      this.waJsLoaded = false;
      throw new Error('WhatsApp Web view is not attached or has been closed.');
    }
    return this.executor;
  }

  private async runInPage<T>(code: string): Promise<T> {
    const exec = this.requireActiveExecutor();
    try {
      return await exec.executeJavaScript<T>(code);
    } catch (err) {
      const msg = getErrorMessage(err);
      this.lastError = msg;
      throw new Error(`WhatsApp Web execution failed: ${msg}`);
    }
  }

  async injectWaJs(waJsSource: string, timeoutMs = 15_000): Promise<boolean> {
    if (!this.executor || this.executor.isDestroyed()) {
      this.waJsLoaded = false;
      this.lastError = 'WhatsApp Web view is not available for WA-JS injection.';
      return false;
    }

    const url = this.executor.getURL();
    if (url && !url.toLowerCase().includes('whatsapp.com')) {
      this.waJsLoaded = false;
      this.lastError = `Expected web.whatsapp.com before injecting WA-JS, got "${url}".`;
      return false;
    }

    try {
      const probe = await this.executor.executeJavaScript<{
        present: boolean;
        ready: boolean;
      }>(`(() => {
        const wpp = window.WPP;
        return {
          present: Boolean(wpp),
          ready: Boolean(wpp && (wpp.isReady || wpp.loader?.isReady || wpp.webpack?.isReady))
        };
      })()`);

      if (probe.ready) {
        this.waJsLoaded = true;
        this.lastError = undefined;
        return true;
      }

      if (!probe.present) {
        await this.executor.executeJavaScript(waJsSource);
      }

      const deadline = Date.now() + Math.max(500, timeoutMs);
      while (Date.now() < deadline) {
        if (!this.executor || this.executor.isDestroyed()) {
          this.waJsLoaded = false;
          this.lastError = 'WhatsApp Web view closed while waiting for WA-JS to initialize.';
          return false;
        }

        const isReady = await this.executor.executeJavaScript<boolean>(
          `Boolean(window.WPP && (window.WPP.isReady || window.WPP.loader?.isReady || window.WPP.webpack?.isReady))`
        );
        if (isReady) {
          this.waJsLoaded = true;
          this.lastError = undefined;
          return true;
        }

        await sleep(250);
      }

      this.waJsLoaded = false;
      this.lastError = `Timed out after ${timeoutMs}ms waiting for window.WPP.webpack.isReady.`;
      return false;
    } catch (err) {
      this.waJsLoaded = false;
      this.lastError = getErrorMessage(err);
      return false;
    }
  }

  private async ensureAuthenticated(): Promise<void> {
    const check = await this.runInPage<{
      ready: boolean;
      authenticated: boolean;
    }>(`(async () => {
      const wpp = window.WPP;
      const ready = Boolean(wpp && (wpp.isReady || wpp.loader?.isReady || wpp.webpack?.isReady));
      if (!ready) {
        return { ready: false, authenticated: false };
      }
      let authenticated = false;
      try {
        authenticated = Boolean(await Promise.resolve(wpp.conn?.isAuthenticated?.()));
      } catch {
        authenticated = false;
      }
      return { ready, authenticated };
    })()`);

    this.waJsLoaded = check.ready;
    if (!check.ready) {
      throw new Error('WhatsApp Web bridge (WA-JS) is not loaded yet.');
    }
    if (!check.authenticated) {
      throw new Error('WhatsApp Web is not authenticated. Please scan the QR code to sign in.');
    }
  }

  async getStatus(): Promise<BridgeStatus> {
    const updatedAt = new Date().toISOString();

    if (!this.executor || this.executor.isDestroyed()) {
      this.waJsLoaded = false;
      return {
        mode: this.mode,
        state: 'disconnected',
        waJsLoaded: false,
        lastError: this.lastError,
        updatedAt,
      };
    }

    const url = this.executor.getURL();
    if (url && !url.toLowerCase().includes('whatsapp.com')) {
      this.waJsLoaded = false;
      return {
        mode: this.mode,
        state: 'initializing',
        waJsLoaded: false,
        lastError: this.lastError,
        updatedAt,
      };
    }

    try {
      const probe = await this.executor.executeJavaScript<RawBridgeStatusProbe>(`(async () => {
        const wpp = window.WPP;
        const wppPresent = Boolean(wpp);
        const webpackReady = Boolean(wpp && (wpp.isReady || wpp.loader?.isReady || wpp.webpack?.isReady));
        if (!webpackReady) {
          return {
            wppPresent,
            webpackReady: false,
            authenticated: false,
            mainReady: false
          };
        }

        let authenticated = false;
        let mainReady = false;
        try {
          authenticated = Boolean(await Promise.resolve(wpp.conn?.isAuthenticated?.()));
        } catch {}
        try {
          mainReady = Boolean(await Promise.resolve(wpp.conn?.isMainReady?.()));
        } catch {
          mainReady = authenticated;
        }

        let accountName;
        let phoneNumber;
        if (authenticated) {
          try {
            const myWid = await Promise.resolve(wpp.conn?.getMyUserId?.());
            const user = myWid?.user || (typeof myWid === 'string' ? myWid.split('@')[0] : undefined);
            if (user) {
              phoneNumber = '+' + String(user).replace(/\\D/g, '');
            }
          } catch {}
          try {
            const profileName =
              (await Promise.resolve(wpp.profile?.getMyProfileName?.())) ||
              (await Promise.resolve(wpp.contact?.getMyProfileName?.()));
            if (typeof profileName === 'string' && profileName.trim()) {
              accountName = profileName.trim();
            }
          } catch {}
        }

        return {
          wppPresent,
          webpackReady,
          authenticated,
          mainReady,
          accountName,
          phoneNumber
        };
      })()`);

      this.waJsLoaded = probe.webpackReady;
      this.lastError = undefined;

      if (!probe.webpackReady) {
        return {
          mode: this.mode,
          state: 'initializing',
          waJsLoaded: false,
          updatedAt,
        };
      }

      if (!probe.authenticated) {
        return {
          mode: this.mode,
          state: 'waiting_for_qr',
          waJsLoaded: true,
          updatedAt,
        };
      }

      return {
        mode: this.mode,
        state: 'connected',
        accountName: probe.accountName,
        phoneNumber: probe.phoneNumber,
        waJsLoaded: true,
        updatedAt,
      };
    } catch (err) {
      const msg = getErrorMessage(err);
      this.lastError = msg;
      return {
        mode: this.mode,
        state: 'error',
        waJsLoaded: this.waJsLoaded,
        lastError: msg,
        updatedAt,
      };
    }
  }

  async listChats(limit = 30): Promise<ChatSummary[]> {
    await this.ensureAuthenticated();
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));

    return this.runInPage<ChatSummary[]>(`(async () => {
      const wpp = window.WPP;
      let rawChats = [];
      try {
        rawChats = await wpp.chat.list({ count: ${clamped} });
      } catch {
        rawChats = await wpp.chat.list();
      }
      if (!Array.isArray(rawChats)) {
        return [];
      }

      const toId = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val;
        if (typeof val._serialized === 'string') return val._serialized;
        if (val.user && val.server) return val.user + '@' + val.server;
        return String(val);
      };

      const resolvePhone = async (id, chat) => {
        if (!id || id.endsWith('@g.us') || id === 'status@broadcast') return undefined;
        if (id.endsWith('@c.us') || id.endsWith('@s.whatsapp.net')) {
          const digits = String(chat?.id?.user || id.split('@')[0] || '').replace(/\\D/g, '');
          return digits ? '+' + digits : undefined;
        }
        if (id.endsWith('@lid')) {
          const direct =
            chat?.contact?.phoneNumber?.user ||
            chat?.contact?.phoneNumber?.id ||
            chat?.phoneNumber?.user;
          if (direct) {
            const d = String(direct).replace(/\\D/g, '');
            if (d) return '+' + d;
          }
          if (typeof wpp?.contact?.getPnLidEntry === 'function') {
            try {
              const entry = await wpp.contact.getPnLidEntry(id);
              const pnDigits = String(
                entry?.phoneNumber?.id || entry?.phoneNumber?.user || ''
              ).replace(/\\D/g, '');
              if (pnDigits) return '+' + pnDigits;
            } catch {}
          }
          return undefined;
        }
        return undefined;
      };

      const rawMapped = rawChats
        .map((chat) => {
          const id = toId(chat?.id);
          if (!id) return null;
          const isGroup = Boolean(chat?.isGroup || id.endsWith('@g.us'));
          let lastMsg = null;
          try {
            if (chat?.msgs && typeof chat.msgs.last === 'function') {
              lastMsg = chat.msgs.last();
            } else if (Array.isArray(chat?.msgs) && chat.msgs.length > 0) {
              lastMsg = chat.msgs[chat.msgs.length - 1];
            }
          } catch {}
          const rawBody = lastMsg?.body || lastMsg?.caption || undefined;
          const tsSec = Number(chat?.t || lastMsg?.t || 0);
          const lastMessageTimestamp =
            Number.isFinite(tsSec) && tsSec > 0
              ? new Date(tsSec * 1000).toISOString()
              : undefined;
          return { chat, id, isGroup, rawBody, lastMessageTimestamp };
        })
        .filter(Boolean);

      rawMapped.sort((a, b) => {
        const ta = a.lastMessageTimestamp ? Date.parse(a.lastMessageTimestamp) : 0;
        const tb = b.lastMessageTimestamp ? Date.parse(b.lastMessageTimestamp) : 0;
        return tb - ta;
      });

      const topSlice = rawMapped.slice(0, ${clamped});
      const mapped = [];
      for (const item of topSlice) {
        const { chat, id, isGroup, rawBody, lastMessageTimestamp } = item;
        const phoneNumber = await resolvePhone(id, chat);
        const name =
          chat?.name ||
          chat?.formattedTitle ||
          chat?.contact?.name ||
          chat?.contact?.pushname ||
          chat?.contact?.shortName ||
          phoneNumber ||
          id;

        mapped.push({
          id,
          name: String(name),
          phoneNumber,
          isGroup,
          unreadCount: Number(chat?.unreadCount || 0),
          lastMessagePreview: typeof rawBody === 'string' ? rawBody : undefined,
          lastMessageTimestamp,
          isKnownContact: Boolean(isGroup || chat?.contact?.isMyContact || true)
        });
      }

      return mapped;
    })()`);
  }

  async getMessages(chatId: string, limit = 25): Promise<ChatMessage[]> {
    await this.ensureAuthenticated();
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
    const normalized = normalizePhoneOrJid(chatId);
    const targetId = normalized?.jid ?? chatId.trim();

    return this.runInPage<ChatMessage[]>(`(async () => {
      const wpp = window.WPP;
      const targetChatId = ${JSON.stringify(targetId)};
      const requestedCount = ${clamped};

      const extractFromChatModel = async (cid) => {
        try {
          const chat =
            (typeof wpp?.chat?.get === 'function' ? await wpp.chat.get(cid) : null) ||
            wpp?.whatsapp?.ChatStore?.get?.(cid);
          if (!chat || !chat.msgs) return [];
          if (typeof chat.msgs.getModelsArray === 'function') {
            return chat.msgs.getModelsArray();
          }
          if (Array.isArray(chat.msgs.models)) {
            return chat.msgs.models;
          }
          if (Array.isArray(chat.msgs)) {
            return chat.msgs;
          }
        } catch {}
        return [];
      };

      const tryGetMessages = async (cid) => {
        try {
          const res = await wpp.chat.getMessages(cid, { count: requestedCount });
          if (Array.isArray(res) && res.length > 0) return res;
        } catch {}
        try {
          const res = await wpp.chat.getMessages(cid);
          if (Array.isArray(res) && res.length > 0) return res;
        } catch {}
        const fromModel = await extractFromChatModel(cid);
        if (Array.isArray(fromModel) && fromModel.length > 0) return fromModel;
        return [];
      };

      let rawMessages = await tryGetMessages(targetChatId);

      // If empty or failed, try mapped @lid <-> @c.us peer ID via getPnLidEntry
      if (rawMessages.length === 0 && typeof wpp?.contact?.getPnLidEntry === 'function') {
        try {
          const entry = await wpp.contact.getPnLidEntry(targetChatId);
          const altIds = [entry?.lid?._serialized, entry?.phoneNumber?._serialized].filter(
            (id) => typeof id === 'string' && id && id !== targetChatId
          );
          for (const altId of altIds) {
            rawMessages = await tryGetMessages(altId);
            if (rawMessages.length > 0) break;
          }
        } catch {}
      }

      if (!Array.isArray(rawMessages)) {
        return [];
      }

      const toId = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val;
        if (typeof val._serialized === 'string') return val._serialized;
        return String(val);
      };

      const mapType = (t) => {
        switch (t) {
          case 'chat':
            return 'text';
          case 'image':
            return 'image';
          case 'document':
            return 'document';
          case 'audio':
          case 'ptt':
            return 'audio';
          case 'video':
            return 'video';
          default:
            return 'other';
        }
      };

      return rawMessages.slice(-${clamped}).map((m) => {
        const id = toId(m?.id) || ('msg_' + Math.random().toString(36).slice(2));
        const fromMe = Boolean(m?.fromMe || m?.id?.fromMe);
        const type = mapType(m?.type);
        const body =
          typeof m?.body === 'string' && m.body.length > 0
            ? m.body
            : typeof m?.caption === 'string' && m.caption.length > 0
              ? m.caption
              : type !== 'text'
                ? '[' + type + ']'
                : '';
        const tsSec = Number(m?.t || 0);
        const timestamp =
          Number.isFinite(tsSec) && tsSec > 0
            ? new Date(tsSec * 1000).toISOString()
            : new Date().toISOString();
        const senderName = fromMe
          ? 'You'
          : m?.notifyName ||
            m?.senderObj?.name ||
            m?.senderObj?.pushname ||
            m?.author?.user ||
            undefined;
        const attachmentFilename =
          typeof m?.filename === 'string' && m.filename.length > 0 ? m.filename : undefined;

        return {
          id,
          chatId: targetChatId,
          fromMe,
          senderName: senderName ? String(senderName) : undefined,
          body: String(body),
          timestamp,
          type,
          attachmentFilename
        };
      });
    })()`);
  }

  async searchContacts(query: string, limit = 20): Promise<ContactInfo[]> {
    await this.ensureAuthenticated();
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    const clamped = Math.max(1, Math.min(100, Math.floor(limit)));

    return this.runInPage<ContactInfo[]>(`(async () => {
      const wpp = window.WPP;
      const q = ${JSON.stringify(trimmed.toLowerCase())};
      const qDigits = ${JSON.stringify(stripNonDigits(trimmed))};

      const toId = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val;
        if (typeof val._serialized === 'string') return val._serialized;
        if (val.user && val.server) return val.user + '@' + val.server;
        return String(val);
      };

      let existingChatIds = new Set();
      try {
        const chats = await wpp.chat.list();
        if (Array.isArray(chats)) {
          for (const ch of chats) {
            const cid = toId(ch?.id);
            if (cid) existingChatIds.add(cid);
          }
        }
      } catch {}

      let contacts = [];
      try {
        contacts = await wpp.contact.list();
      } catch {
        contacts = [];
      }
      if (!Array.isArray(contacts)) {
        return [];
      }

      const resolveContactPhone = async (id, c) => {
        if (id.endsWith('@c.us') || id.endsWith('@s.whatsapp.net')) {
          const d = String(c?.id?.user || id.split('@')[0] || '').replace(/\\D/g, '');
          return d ? '+' + d : '';
        }
        if (id.endsWith('@lid')) {
          const direct = c?.phoneNumber?.user || c?.phoneNumber?.id;
          if (direct) {
            const d = String(direct).replace(/\\D/g, '');
            if (d) return '+' + d;
          }
          if (typeof wpp?.contact?.getPnLidEntry === 'function') {
            try {
              const entry = await wpp.contact.getPnLidEntry(id);
              const d = String(
                entry?.phoneNumber?.id || entry?.phoneNumber?.user || ''
              ).replace(/\\D/g, '');
              if (d) return '+' + d;
            } catch {}
          }
        }
        return '';
      };

      const rawResults = [];
      for (const c of contacts) {
        const id = toId(c?.id);
        if (!id || id.endsWith('@g.us') || id === 'status@broadcast') continue;

        const baseName = String(c?.name || c?.shortName || c?.pushname || '');
        const pushName = c?.pushname ? String(c.pushname) : undefined;
        const rawUserDigits = String(c?.id?.user || id.split('@')[0] || '').replace(/\\D/g, '');

        const hayName = baseName.toLowerCase();
        const hayPush = (pushName || '').toLowerCase();
        const hayId = id.toLowerCase();

        // Pre-filter before async LID lookup when query is non-numeric
        const quickMatch =
          hayName.includes(q) ||
          hayPush.includes(q) ||
          hayId.includes(q) ||
          (qDigits.length >= 3 && rawUserDigits.includes(qDigits));

        let phoneNumber = '';
        if (quickMatch || (qDigits.length >= 3 && id.endsWith('@lid'))) {
          phoneNumber = await resolveContactPhone(id, c);
        }

        const phoneDigits = phoneNumber.replace(/\\D/g, '');
        const matches =
          quickMatch ||
          (phoneNumber && phoneNumber.toLowerCase().includes(q)) ||
          (qDigits.length >= 3 && phoneDigits.includes(qDigits));

        if (!matches) continue;

        rawResults.push({
          id,
          name: baseName || phoneNumber || id,
          pushName,
          phoneNumber: phoneNumber || id,
          isMyContact: Boolean(c?.isMyContact),
          hasExistingChat: existingChatIds.has(id)
        });
      }

      // Deduplicate @lid and @c.us entries sharing the same real phone number,
      // preferring the entry with an existing active chat.
      const byPhone = new Map();
      const deduped = [];
      for (const item of rawResults) {
        const key = item.phoneNumber.startsWith('+') ? item.phoneNumber : null;
        if (!key) {
          deduped.push(item);
          continue;
        }
        const existing = byPhone.get(key);
        if (!existing) {
          byPhone.set(key, item);
          deduped.push(item);
        } else if (!existing.hasExistingChat && item.hasExistingChat) {
          const idx = deduped.indexOf(existing);
          if (idx >= 0) deduped[idx] = item;
          byPhone.set(key, item);
        }
      }

      // Rank saved contacts & active chats first
      deduped.sort((a, b) => {
        const scoreA = (a.isMyContact ? 2 : 0) + (a.hasExistingChat ? 2 : 0);
        const scoreB = (b.isMyContact ? 2 : 0) + (b.hasExistingChat ? 2 : 0);
        return scoreB - scoreA;
      });

      return deduped.slice(0, ${clamped});
    })()`);
  }

  async resolveRecipient(identifier: string): Promise<{
    recipientId: string;
    name: string;
    phoneNumber?: string;
    isKnownContact: boolean;
  }> {
    await this.ensureAuthenticated();
    const trimmed = identifier.trim();
    if (!trimmed) {
      throw new Error('Recipient identifier cannot be empty');
    }

    const normalized = normalizePhoneOrJid(trimmed);

    const resolved = await this.runInPage<RawResolvedRecipient>(`(async () => {
      const wpp = window.WPP;
      const rawIdentifier = ${JSON.stringify(trimmed)};
      const lowerIdentifier = rawIdentifier.toLowerCase();
      const normalizedJid = ${JSON.stringify(normalized?.jid ?? null)};

      const toId = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val;
        if (typeof val._serialized === 'string') return val._serialized;
        if (val.user && val.server) return val.user + '@' + val.server;
        return String(val);
      };

      const extractPhone = async (id, obj) => {
        if (!id || id.endsWith('@g.us') || id === 'status@broadcast') return undefined;
        if (id.endsWith('@c.us') || id.endsWith('@s.whatsapp.net')) {
          const digits = String(obj?.id?.user || id.split('@')[0] || '').replace(/\\D/g, '');
          return digits ? '+' + digits : undefined;
        }
        if (id.endsWith('@lid')) {
          const direct =
            obj?.contact?.phoneNumber?.user ||
            obj?.contact?.phoneNumber?.id ||
            obj?.phoneNumber?.user;
          if (direct) {
            const d = String(direct).replace(/\\D/g, '');
            if (d) return '+' + d;
          }
          if (typeof wpp?.contact?.getPnLidEntry === 'function') {
            try {
              const entry = await wpp.contact.getPnLidEntry(id);
              const d = String(
                entry?.phoneNumber?.id || entry?.phoneNumber?.user || ''
              ).replace(/\\D/g, '');
              if (d) return '+' + d;
            } catch {}
          }
          return undefined;
        }
        return undefined;
      };

      let chats = [];
      let contacts = [];
      try {
        const res = await wpp.chat.list();
        if (Array.isArray(res)) chats = res;
      } catch {}
      try {
        const res = await wpp.contact.list();
        if (Array.isArray(res)) contacts = res;
      } catch {}

      const chatIdSet = new Set(chats.map((ch) => toId(ch?.id)).filter(Boolean));
      const contactById = new Map();
      for (const c of contacts) {
        const cid = toId(c?.id);
        if (cid) contactById.set(cid, c);
      }

      const formatChat = async (ch) => {
        const id = toId(ch?.id);
        const contact = contactById.get(id);
        const isGroup = Boolean(ch?.isGroup || id.endsWith('@g.us'));
        const phoneNumber = await extractPhone(id, ch);
        const name =
          ch?.name ||
          ch?.formattedTitle ||
          contact?.name ||
          contact?.pushname ||
          phoneNumber ||
          id;
        return {
          found: true,
          recipientId: id,
          name: String(name),
          phoneNumber,
          isKnownContact: Boolean(isGroup || contact?.isMyContact || true)
        };
      };

      const formatContact = async (c) => {
        const id = toId(c?.id);
        let preferredId = id;
        const phoneNumber = await extractPhone(id, c);
        // If contact is @c.us without a direct chat, check if an active @lid chat exists
        if (!chatIdSet.has(id) && typeof wpp?.contact?.getPnLidEntry === 'function') {
          try {
            const entry = await wpp.contact.getPnLidEntry(id);
            const lidId = entry?.lid?._serialized;
            if (lidId && chatIdSet.has(lidId)) {
              preferredId = lidId;
            }
          } catch {}
        }
        const name = c?.name || c?.shortName || c?.pushname || phoneNumber || preferredId;
        return {
          found: true,
          recipientId: preferredId,
          name: String(name),
          phoneNumber,
          isKnownContact: Boolean(c?.isMyContact || chatIdSet.has(preferredId) || chatIdSet.has(id))
        };
      };

      const candidateIds = [rawIdentifier];
      if (normalizedJid && normalizedJid !== rawIdentifier) {
        candidateIds.push(normalizedJid);
      }

      // Also expand @c.us <-> @lid via getPnLidEntry so phone numbers find active @lid chats
      if (typeof wpp?.contact?.getPnLidEntry === 'function') {
        for (const seed of [...candidateIds]) {
          if (seed.endsWith('@c.us') || seed.endsWith('@lid')) {
            try {
              const entry = await wpp.contact.getPnLidEntry(seed);
              if (entry?.lid?._serialized && !candidateIds.includes(entry.lid._serialized)) {
                candidateIds.push(entry.lid._serialized);
              }
              if (
                entry?.phoneNumber?._serialized &&
                !candidateIds.includes(entry.phoneNumber._serialized)
              ) {
                candidateIds.push(entry.phoneNumber._serialized);
              }
            } catch {}
          }
        }
      }

      for (const cid of candidateIds) {
        const matchedChat = chats.find((ch) => toId(ch?.id) === cid);
        if (matchedChat) return await formatChat(matchedChat);
        const matchedContact = contactById.get(cid);
        if (matchedContact) return await formatContact(matchedContact);
      }

      for (const ch of chats) {
        const nm = String(ch?.name || ch?.formattedTitle || '').trim().toLowerCase();
        if (nm && nm === lowerIdentifier) return await formatChat(ch);
      }
      for (const c of contacts) {
        const nm = String(c?.name || '').trim().toLowerCase();
        const pn = String(c?.pushname || '').trim().toLowerCase();
        if ((nm && nm === lowerIdentifier) || (pn && pn === lowerIdentifier)) {
          return await formatContact(c);
        }
      }

      for (const ch of chats) {
        const nm = String(ch?.name || ch?.formattedTitle || '').trim().toLowerCase();
        if (nm && nm.includes(lowerIdentifier)) return await formatChat(ch);
      }
      for (const c of contacts) {
        const nm = String(c?.name || '').trim().toLowerCase();
        const pn = String(c?.pushname || '').trim().toLowerCase();
        if ((nm && nm.includes(lowerIdentifier)) || (pn && pn.includes(lowerIdentifier))) {
          return await formatContact(c);
        }
      }

      return { found: false };
    })()`);

    if (resolved.found && resolved.recipientId) {
      return {
        recipientId: resolved.recipientId,
        name: resolved.name ?? trimmed,
        phoneNumber: resolved.phoneNumber,
        isKnownContact: Boolean(resolved.isKnownContact),
      };
    }

    if (normalized) {
      return {
        recipientId: normalized.jid,
        name: normalized.phoneNumber ?? trimmed,
        phoneNumber: normalized.phoneNumber,
        isKnownContact: false,
      };
    }

    throw new Error(
      `Could not resolve recipient "${trimmed}" in WhatsApp Web. Provide an existing contact/group name, a WhatsApp JID, or a phone number with country code.`
    );
  }

  private async sendTextInPage(jid: string, text: string): Promise<SendMessageResult> {
    return this.runInPage<SendMessageResult>(`(async () => {
      const wpp = window.WPP;
      let target = ${JSON.stringify(jid)};
      const body = ${JSON.stringify(text)};

      // Warm up LID/PN mapping cache for WhatsApp Web 2026 LID chats before sending
      if (
        (target.endsWith('@c.us') || target.endsWith('@lid')) &&
        typeof wpp?.contact?.getPnLidEntry === 'function'
      ) {
        try {
          const entry = await wpp.contact.getPnLidEntry(target);
          if (target.endsWith('@c.us') && entry?.lid?._serialized) {
            const lidChat = typeof wpp?.chat?.get === 'function'
              ? await wpp.chat.get(entry.lid._serialized).catch(() => null)
              : null;
            if (lidChat) {
              target = entry.lid._serialized;
            }
          }
        } catch {}
      }

      const result = await wpp.chat.sendTextMessage(target, body, { createChat: true });

      const rawId = result?.id;
      const whatsappMessageId =
        typeof rawId === 'string'
          ? rawId
          : typeof rawId?._serialized === 'string'
            ? rawId._serialized
            : String(rawId || ('wpp_' + Date.now()));

      const tsSec = Number(result?.t || 0);
      const timestamp =
        Number.isFinite(tsSec) && tsSec > 0
          ? new Date(tsSec * 1000).toISOString()
          : new Date().toISOString();

      return { whatsappMessageId, timestamp };
    })()`);
  }

  async sendMessage(
    recipientId: string,
    text: string,
    attachments?: MessageAttachment[]
  ): Promise<SendMessageResult> {
    await this.ensureAuthenticated();

    const trimmedText = text.trim();
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if (!trimmedText && !hasAttachments) {
      throw new Error('Message text cannot be empty');
    }

    const normalized = normalizePhoneOrJid(recipientId);
    const jid = normalized?.jid ?? recipientId.trim();
    if (!jid) {
      throw new Error('Recipient ID cannot be empty');
    }

    if (!hasAttachments || !attachments) {
      return this.sendTextInPage(jid, text);
    }

    let lastResult: SendMessageResult | null = null;
    let textSentSeparately = false;

    for (let i = 0; i < attachments.length; i++) {
      const attachment = attachments[i];
      const fileType = inferWppFileType(attachment.mimeType);

      if (i === 0 && fileType === 'audio' && trimmedText) {
        lastResult = await this.sendTextInPage(jid, text);
        textSentSeparately = true;
      }

      const fileBuffer = await fs.promises.readFile(attachment.filePath);
      const dataUrl = `data:${attachment.mimeType};base64,${fileBuffer.toString('base64')}`;
      const caption =
        i === 0 && !textSentSeparately
          ? attachment.caption ?? (trimmedText ? text : undefined)
          : attachment.caption;

      lastResult = await this.runInPage<SendMessageResult>(`(async () => {
        const wpp = window.WPP;
        let target = ${JSON.stringify(jid)};
        const content = ${JSON.stringify(dataUrl)};
        if (
          (target.endsWith('@c.us') || target.endsWith('@lid')) &&
          typeof wpp?.contact?.getPnLidEntry === 'function'
        ) {
          try {
            const entry = await wpp.contact.getPnLidEntry(target);
            if (target.endsWith('@c.us') && entry?.lid?._serialized) {
              const lidChat = typeof wpp?.chat?.get === 'function'
                ? await wpp.chat.get(entry.lid._serialized).catch(() => null)
                : null;
              if (lidChat) {
                target = entry.lid._serialized;
              }
            }
          } catch {}
        }
        const options = {
          type: ${JSON.stringify(fileType)},
          mimetype: ${JSON.stringify(attachment.mimeType)},
          filename: ${JSON.stringify(attachment.filename)},
          createChat: true,
          ${caption !== undefined ? `caption: ${JSON.stringify(caption)}` : ''}
        };

        const result = await wpp.chat.sendFileMessage(target, content, options);
        const rawId = result?.id;
        const whatsappMessageId =
          typeof rawId === 'string'
            ? rawId
            : typeof rawId?._serialized === 'string'
              ? rawId._serialized
              : String(rawId || ('wpp_file_' + Date.now()));

        const tsSec = Number(result?.t || 0);
        const timestamp =
          Number.isFinite(tsSec) && tsSec > 0
            ? new Date(tsSec * 1000).toISOString()
            : new Date().toISOString();

        return { whatsappMessageId, timestamp };
      })()`);
    }

    return (
      lastResult ?? {
        whatsappMessageId: `wpp_${Date.now()}`,
        timestamp: new Date().toISOString(),
      }
    );
  }

  async openChat(chatId: string): Promise<void> {
    await this.ensureAuthenticated();
    const normalized = normalizePhoneOrJid(chatId);
    const target = normalized?.jid ?? chatId.trim();
    if (!target) {
      return;
    }

    await this.runInPage<void>(`(async () => {
      const wpp = window.WPP;
      const target = ${JSON.stringify(target)};
      if (typeof wpp.chat.openChatBottom === 'function') {
        await wpp.chat.openChatBottom(target);
      } else if (typeof wpp.chat.openChatAt === 'function') {
        await wpp.chat.openChatAt(target);
      }
    })()`);
  }
}
