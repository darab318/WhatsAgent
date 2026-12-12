import crypto from 'node:crypto';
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

function clone<T>(value: T): T {
  return structuredClone(value);
}

function stripNonDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function formatIsoOffset(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

function inferMessageTypeFromMime(mimeType: string): ChatMessage['type'] {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('video/')) return 'video';
  if (lower.startsWith('audio/')) return 'audio';
  return 'document';
}

function normalizeIdentifierToJid(identifier: string): {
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
    const rawUser = trimmed.split('@')[0] ?? '';
    const digits = stripNonDigits(rawUser);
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

export class DemoWhatsAppBridge implements WhatsAppBridge {
  readonly mode = 'demo' as const;

  private readonly accountName = 'Alex Mercer (Demo Parent Rep)';
  private readonly accountPhone = '+447700900001';

  private chats: Map<string, ChatSummary> = new Map();
  private messagesByChat: Map<string, ChatMessage[]> = new Map();
  private contacts: Map<string, ContactInfo> = new Map();
  private incomingListeners = new Set<(event: IncomingMessageEvent) => void>();
  private lastOpenedChatId: string | null = null;

  constructor() {
    this.seedDemoData();
  }

  private seedDemoData(): void {
    const groupId = '120363198472615001@g.us';

    const seededContacts: ContactInfo[] = [
      {
        id: '447700900111@c.us',
        name: 'Sarah Jenkins',
        pushName: 'Sarah J (Leo mum)',
        phoneNumber: '+447700900111',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900222@c.us',
        name: 'David Chen',
        pushName: 'David C (Maya dad)',
        phoneNumber: '+447700900222',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900333@c.us',
        name: 'Priya Patel',
        pushName: 'Priya Patel (Aarav mum)',
        phoneNumber: '+447700900333',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900444@c.us',
        name: 'Marcus Okonkwo',
        pushName: 'Marcus O (Toby dad)',
        phoneNumber: '+447700900444',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900555@c.us',
        name: 'Hannah Al-Mansoor',
        pushName: 'Hannah (Zayd mum)',
        phoneNumber: '+447700900555',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900666@c.us',
        name: 'Ms. Rebecca Thornton',
        pushName: 'Year 5 Class Teacher',
        phoneNumber: '+447700900666',
        isMyContact: true,
        hasExistingChat: true,
      },
      {
        id: '447700900777@c.us',
        name: 'Claire Gallagher',
        pushName: 'Claire G (PTA Treasurer)',
        phoneNumber: '+447700900777',
        isMyContact: true,
        hasExistingChat: false,
      },
    ];

    for (const contact of seededContacts) {
      this.contacts.set(contact.id, contact);
    }

    const seededMessages: Record<string, ChatMessage[]> = {
      [groupId]: [
        {
          id: 'demo_seed_g1',
          chatId: groupId,
          fromMe: false,
          senderName: 'Ms. Rebecca Thornton',
          body: 'Hi everyone! Reminder that the Year 5 Ice Skating Trip is this Friday. Coach leaves the school gate promptly at 8:45 AM.',
          timestamp: formatIsoOffset(210),
          type: 'text',
        },
        {
          id: 'demo_seed_g2',
          chatId: groupId,
          fromMe: false,
          senderName: 'Sarah Jenkins',
          body: 'Thanks Ms. Thornton! Do the kids need thick socks and waterproof gloves, or does the rink lend gloves?',
          timestamp: formatIsoOffset(195),
          type: 'text',
        },
        {
          id: 'demo_seed_g3',
          chatId: groupId,
          fromMe: false,
          senderName: 'Ms. Rebecca Thornton',
          body: 'Please pack warm gloves and long thick socks — the rink only provides skates and helmets. Also please make sure the £14 trip payment and consent slip are in by Thursday 4 PM.',
          timestamp: formatIsoOffset(180),
          type: 'text',
        },
        {
          id: 'demo_seed_g4',
          chatId: groupId,
          fromMe: false,
          senderName: 'David Chen',
          body: 'Maya is shoe size 3 (UK). We already sent the consent form in her book bag.',
          timestamp: formatIsoOffset(145),
          type: 'text',
        },
        {
          id: 'demo_seed_g5',
          chatId: groupId,
          fromMe: false,
          senderName: 'Priya Patel',
          body: 'Just paid on ParentPay! What time is pick-up from school?',
          timestamp: formatIsoOffset(90),
          type: 'text',
        },
        {
          id: 'demo_seed_g6',
          chatId: groupId,
          fromMe: true,
          senderName: 'You',
          body: 'Coach returns at 3:15 PM at the main playground gate. I can message anyone still missing their consent form or skate size tonight.',
          timestamp: formatIsoOffset(42),
          type: 'text',
        },
        {
          id: 'demo_seed_g7',
          chatId: groupId,
          fromMe: false,
          senderName: 'Hannah Al-Mansoor',
          body: 'That would be amazing, thank you! Zayd is so excited for Friday.',
          timestamp: formatIsoOffset(18),
          type: 'text',
        },
      ],
      '447700900111@c.us': [
        {
          id: 'demo_seed_s1',
          chatId: '447700900111@c.us',
          fromMe: false,
          senderName: 'Sarah Jenkins',
          body: 'Hey! Could you double check if Leo is on the parent volunteer helper list for Friday?',
          timestamp: formatIsoOffset(115),
          type: 'text',
        },
        {
          id: 'demo_seed_s2',
          chatId: '447700900111@c.us',
          fromMe: true,
          senderName: 'You',
          body: 'Yes! You are confirmed as one of the 4 parent volunteers. Meet by reception at 8:30 AM.',
          timestamp: formatIsoOffset(108),
          type: 'text',
        },
        {
          id: 'demo_seed_s3',
          chatId: '447700900111@c.us',
          fromMe: false,
          senderName: 'Sarah Jenkins',
          body: 'Brilliant, see you at 8:30! I will bring spare pairs of gloves just in case.',
          timestamp: formatIsoOffset(30),
          type: 'text',
        },
      ],
      '447700900222@c.us': [
        {
          id: 'demo_seed_d1',
          chatId: '447700900222@c.us',
          fromMe: false,
          senderName: 'David Chen',
          body: 'Hi Alex, Maya has a mild peanut allergy — already noted on the school form, just flagging for the packed lunch break.',
          timestamp: formatIsoOffset(160),
          type: 'text',
        },
        {
          id: 'demo_seed_d2',
          chatId: '447700900222@c.us',
          fromMe: true,
          senderName: 'You',
          body: 'Noted, thanks David! The trip is strictly nut-free and Ms. Thornton has the medical pack.',
          timestamp: formatIsoOffset(152),
          type: 'text',
        },
      ],
      '447700900333@c.us': [
        {
          id: 'demo_seed_p1',
          chatId: '447700900333@c.us',
          fromMe: false,
          senderName: 'Priya Patel',
          body: 'Hi! Aarav is UK size 4 for skates. Let me know if you need anything else for the spreadsheet.',
          timestamp: formatIsoOffset(75),
          type: 'text',
        },
      ],
      '447700900444@c.us': [
        {
          id: 'demo_seed_m1',
          chatId: '447700900444@c.us',
          fromMe: false,
          senderName: 'Marcus Okonkwo',
          body: 'Sorry for the delay — I will drop Toby’s signed ice skating permission slip at the office tomorrow morning!',
          timestamp: formatIsoOffset(55),
          type: 'text',
        },
      ],
      '447700900555@c.us': [
        {
          id: 'demo_seed_h1',
          chatId: '447700900555@c.us',
          fromMe: false,
          senderName: 'Hannah Al-Mansoor',
          body: 'Hi Alex, Zayd needs size 2 skates and prefers a penguin skating aid if they have them!',
          timestamp: formatIsoOffset(24),
          type: 'text',
        },
      ],
      '447700900666@c.us': [
        {
          id: 'demo_seed_t1',
          chatId: '447700900666@c.us',
          fromMe: false,
          senderName: 'Ms. Rebecca Thornton',
          body: 'Thanks for coordinating the parent reminders! We still need final skate sizes confirmed before Thursday midday.',
          timestamp: formatIsoOffset(65),
          type: 'text',
        },
      ],
    };

    const chatDefs: Array<{
      id: string;
      name: string;
      phoneNumber?: string;
      isGroup: boolean;
      unreadCount: number;
    }> = [
      {
        id: groupId,
        name: 'Year 5 Ice Skating Trip',
        isGroup: true,
        unreadCount: 2,
      },
      {
        id: '447700900111@c.us',
        name: 'Sarah Jenkins',
        phoneNumber: '+447700900111',
        isGroup: false,
        unreadCount: 1,
      },
      {
        id: '447700900222@c.us',
        name: 'David Chen',
        phoneNumber: '+447700900222',
        isGroup: false,
        unreadCount: 0,
      },
      {
        id: '447700900333@c.us',
        name: 'Priya Patel',
        phoneNumber: '+447700900333',
        isGroup: false,
        unreadCount: 1,
      },
      {
        id: '447700900444@c.us',
        name: 'Marcus Okonkwo',
        phoneNumber: '+447700900444',
        isGroup: false,
        unreadCount: 1,
      },
      {
        id: '447700900555@c.us',
        name: 'Hannah Al-Mansoor',
        phoneNumber: '+447700900555',
        isGroup: false,
        unreadCount: 1,
      },
      {
        id: '447700900666@c.us',
        name: 'Ms. Rebecca Thornton',
        phoneNumber: '+447700900666',
        isGroup: false,
        unreadCount: 0,
      },
    ];

    for (const def of chatDefs) {
      const msgs = seededMessages[def.id] ?? [];
      this.messagesByChat.set(def.id, msgs);
      const lastMsg = msgs[msgs.length - 1];
      this.chats.set(def.id, {
        id: def.id,
        name: def.name,
        phoneNumber: def.phoneNumber,
        isGroup: def.isGroup,
        unreadCount: def.unreadCount,
        lastMessagePreview: lastMsg?.body,
        lastMessageTimestamp: lastMsg?.timestamp,
        isKnownContact: true,
      });
    }
  }

  getLastOpenedChatId(): string | null {
    return this.lastOpenedChatId;
  }

  async getStatus(): Promise<BridgeStatus> {
    return {
      mode: this.mode,
      state: 'demo_ready',
      accountName: this.accountName,
      phoneNumber: this.accountPhone,
      waJsLoaded: true,
      updatedAt: new Date().toISOString(),
    };
  }

  async listChats(limit = 30): Promise<ChatSummary[]> {
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
    const sorted = Array.from(this.chats.values()).sort((a, b) => {
      const ta = a.lastMessageTimestamp ? Date.parse(a.lastMessageTimestamp) : 0;
      const tb = b.lastMessageTimestamp ? Date.parse(b.lastMessageTimestamp) : 0;
      return tb - ta;
    });
    return clone(sorted.slice(0, clamped));
  }

  async getMessages(chatId: string, limit = 25): Promise<ChatMessage[]> {
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
    const messages = this.messagesByChat.get(chatId);
    if (!messages) {
      return [];
    }
    return clone(messages.slice(-clamped));
  }

  async searchContacts(query: string, limit = 20): Promise<ContactInfo[]> {
    const clamped = Math.max(1, Math.min(100, Math.floor(limit)));
    const normalizedQuery = query.trim().toLowerCase();
    const queryDigits = stripNonDigits(query);

    if (!normalizedQuery) {
      return [];
    }

    const results: ContactInfo[] = [];
    for (const contact of this.contacts.values()) {
      const nameMatch = contact.name.toLowerCase().includes(normalizedQuery);
      const pushMatch = contact.pushName?.toLowerCase().includes(normalizedQuery) ?? false;
      const idMatch = contact.id.toLowerCase().includes(normalizedQuery);
      const phoneMatch =
        contact.phoneNumber.toLowerCase().includes(normalizedQuery) ||
        (queryDigits.length >= 3 && stripNonDigits(contact.phoneNumber).includes(queryDigits));

      if (nameMatch || pushMatch || idMatch || phoneMatch) {
        results.push(contact);
      }
    }

    return clone(results.slice(0, clamped));
  }

  private tryResolveKnownSync(identifier: string): {
    recipientId: string;
    name: string;
    phoneNumber?: string;
    isKnownContact: boolean;
    isGroup: boolean;
  } | null {
    const trimmed = identifier.trim();
    if (!trimmed) {
      return null;
    }

    const directChat = this.chats.get(trimmed);
    if (directChat) {
      return {
        recipientId: directChat.id,
        name: directChat.name,
        phoneNumber: directChat.phoneNumber,
        isKnownContact: directChat.isKnownContact,
        isGroup: directChat.isGroup,
      };
    }

    const directContact = this.contacts.get(trimmed);
    if (directContact) {
      return {
        recipientId: directContact.id,
        name: directContact.name,
        phoneNumber: directContact.phoneNumber,
        isKnownContact: directContact.isMyContact || directContact.hasExistingChat,
        isGroup: false,
      };
    }

    const normalized = normalizeIdentifierToJid(trimmed);
    if (normalized) {
      const matchedContact = this.contacts.get(normalized.jid);
      if (matchedContact) {
        return {
          recipientId: matchedContact.id,
          name: matchedContact.name,
          phoneNumber: matchedContact.phoneNumber,
          isKnownContact: matchedContact.isMyContact || matchedContact.hasExistingChat,
          isGroup: false,
        };
      }
      const matchedChat = this.chats.get(normalized.jid);
      if (matchedChat) {
        return {
          recipientId: matchedChat.id,
          name: matchedChat.name,
          phoneNumber: matchedChat.phoneNumber ?? normalized.phoneNumber,
          isKnownContact: matchedChat.isKnownContact,
          isGroup: matchedChat.isGroup,
        };
      }
    }

    const lower = trimmed.toLowerCase();
    for (const chat of this.chats.values()) {
      if (chat.name.toLowerCase() === lower) {
        return {
          recipientId: chat.id,
          name: chat.name,
          phoneNumber: chat.phoneNumber,
          isKnownContact: chat.isKnownContact,
          isGroup: chat.isGroup,
        };
      }
    }
    for (const contact of this.contacts.values()) {
      if (
        contact.name.toLowerCase() === lower ||
        contact.pushName?.toLowerCase() === lower
      ) {
        return {
          recipientId: contact.id,
          name: contact.name,
          phoneNumber: contact.phoneNumber,
          isKnownContact: contact.isMyContact || contact.hasExistingChat,
          isGroup: false,
        };
      }
    }
    for (const chat of this.chats.values()) {
      if (chat.name.toLowerCase().includes(lower)) {
        return {
          recipientId: chat.id,
          name: chat.name,
          phoneNumber: chat.phoneNumber,
          isKnownContact: chat.isKnownContact,
          isGroup: chat.isGroup,
        };
      }
    }
    for (const contact of this.contacts.values()) {
      if (
        contact.name.toLowerCase().includes(lower) ||
        contact.pushName?.toLowerCase().includes(lower)
      ) {
        return {
          recipientId: contact.id,
          name: contact.name,
          phoneNumber: contact.phoneNumber,
          isKnownContact: contact.isMyContact || contact.hasExistingChat,
          isGroup: false,
        };
      }
    }

    if (normalized) {
      return {
        recipientId: normalized.jid,
        name: normalized.phoneNumber ?? trimmed,
        phoneNumber: normalized.phoneNumber,
        isKnownContact: false,
        isGroup: normalized.jid.endsWith('@g.us'),
      };
    }

    return null;
  }

  async resolveRecipient(identifier: string): Promise<{
    recipientId: string;
    name: string;
    phoneNumber?: string;
    isKnownContact: boolean;
  }> {
    const trimmed = identifier.trim();
    if (!trimmed) {
      throw new Error('Recipient identifier cannot be empty');
    }

    const resolved = this.tryResolveKnownSync(trimmed);
    if (resolved) {
      return {
        recipientId: resolved.recipientId,
        name: resolved.name,
        phoneNumber: resolved.phoneNumber,
        isKnownContact: resolved.isKnownContact,
      };
    }

    throw new Error(
      `Could not resolve recipient "${trimmed}". Provide a known contact/group name, a WhatsApp JID, or a valid phone number with country code.`
    );
  }

  async sendMessage(
    recipientId: string,
    text: string,
    attachments?: MessageAttachment[]
  ): Promise<SendMessageResult> {
    const trimmedText = text.trim();
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if (!trimmedText && !hasAttachments) {
      throw new Error('Message text cannot be empty');
    }

    const normalized = normalizeIdentifierToJid(recipientId);
    const chatId = normalized?.jid ?? recipientId.trim();
    if (!chatId) {
      throw new Error('Recipient ID cannot be empty');
    }

    const now = new Date().toISOString();
    const existingMessages = this.messagesByChat.get(chatId) ?? [];

    let primaryMessageId = '';
    let previewText = text;

    if (hasAttachments && attachments) {
      attachments.forEach((att, index) => {
        const msgId = `demo_msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        if (index === 0) {
          primaryMessageId = msgId;
        }
        const msgBody = index === 0 ? att.caption ?? text : att.caption ?? '';
        const msg: ChatMessage = {
          id: msgId,
          chatId,
          fromMe: true,
          senderName: 'You',
          body: msgBody,
          timestamp: now,
          type: inferMessageTypeFromMime(att.mimeType),
          attachmentFilename: att.filename,
        };
        existingMessages.push(msg);
      });
      const firstFile = attachments[0].filename;
      previewText = trimmedText ? `[${firstFile}] ${trimmedText}` : `[${firstFile}]`;
    } else {
      primaryMessageId = `demo_msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const message: ChatMessage = {
        id: primaryMessageId,
        chatId,
        fromMe: true,
        senderName: 'You',
        body: text,
        timestamp: now,
        type: 'text',
      };
      existingMessages.push(message);
    }

    this.messagesByChat.set(chatId, existingMessages);

    const existingChat = this.chats.get(chatId);
    const contact = this.contacts.get(chatId);

    if (existingChat) {
      existingChat.lastMessagePreview = previewText;
      existingChat.lastMessageTimestamp = now;
    } else {
      const isGroup = chatId.endsWith('@g.us');
      const phone = contact?.phoneNumber ?? normalized?.phoneNumber;
      this.chats.set(chatId, {
        id: chatId,
        name: contact?.name ?? phone ?? chatId,
        phoneNumber: isGroup ? undefined : phone,
        isGroup,
        unreadCount: 0,
        lastMessagePreview: previewText,
        lastMessageTimestamp: now,
        isKnownContact: Boolean(contact?.isMyContact),
      });
    }

    if (contact) {
      contact.hasExistingChat = true;
    }

    return {
      whatsappMessageId: primaryMessageId,
      timestamp: now,
    };
  }

  onIncomingMessage(listener: (event: IncomingMessageEvent) => void): () => void {
    this.incomingListeners.add(listener);
    return () => {
      this.incomingListeners.delete(listener);
    };
  }

  simulateIncomingMessage(sender: string, body: string): IncomingMessageEvent {
    const trimmedSender = sender.trim();
    const trimmedBody = body.trim();
    if (!trimmedSender) {
      throw new Error('Sender cannot be empty');
    }
    if (!trimmedBody) {
      throw new Error('Incoming message body cannot be empty');
    }

    const resolved = this.tryResolveKnownSync(trimmedSender);
    let chatId: string;
    let senderName: string;
    let phoneNumber: string | undefined;
    let isGroup: boolean;

    if (resolved) {
      chatId = resolved.recipientId;
      senderName = resolved.name;
      phoneNumber = resolved.phoneNumber;
      isGroup = resolved.isGroup;
    } else {
      const slug =
        trimmedSender
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '')
          .slice(0, 18) || crypto.randomBytes(4).toString('hex');
      chatId = `demo_${slug}@c.us`;
      senderName = trimmedSender;
      phoneNumber = undefined;
      isGroup = false;
    }

    const now = new Date().toISOString();
    const msgId = `demo_in_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const message: ChatMessage = {
      id: msgId,
      chatId,
      fromMe: false,
      senderName,
      body,
      timestamp: now,
      type: 'text',
    };

    const messages = this.messagesByChat.get(chatId) ?? [];
    messages.push(message);
    this.messagesByChat.set(chatId, messages);

    const existingChat = this.chats.get(chatId);
    if (existingChat) {
      existingChat.lastMessagePreview = body;
      existingChat.lastMessageTimestamp = now;
      existingChat.unreadCount = (existingChat.unreadCount ?? 0) + 1;
    } else {
      const contact = this.contacts.get(chatId);
      this.chats.set(chatId, {
        id: chatId,
        name: senderName,
        phoneNumber: isGroup ? undefined : phoneNumber,
        isGroup,
        unreadCount: 1,
        lastMessagePreview: body,
        lastMessageTimestamp: now,
        isKnownContact: Boolean(contact?.isMyContact),
      });
    }

    const contact = this.contacts.get(chatId);
    if (contact) {
      contact.hasExistingChat = true;
    }

    const event: IncomingMessageEvent = {
      id: msgId,
      chatId,
      senderId: chatId,
      senderName,
      phoneNumber,
      body,
      timestamp: now,
      isGroup,
      type: 'text',
    };

    for (const listener of Array.from(this.incomingListeners)) {
      try {
        listener(clone(event));
      } catch {
        // Ignore individual listener failures.
      }
    }

    return clone(event);
  }

  async openChat(chatId: string): Promise<void> {
    this.lastOpenedChatId = chatId;
    const chat = this.chats.get(chatId);
    if (chat) {
      chat.unreadCount = 0;
    }
  }
}
