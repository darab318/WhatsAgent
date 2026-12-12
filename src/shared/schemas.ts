import { z } from 'zod';

export const AttachmentInputSchema = z
  .object({
    filePath: z.string().min(1).optional(),
    contentBase64: z.string().min(1).optional(),
    filename: z.string().min(1).max(255).optional(),
    mimeType: z.string().min(3).max(120).optional(),
    caption: z.string().max(1024).optional(),
  })
  .refine((a) => Boolean(a.filePath || (a.contentBase64 && a.filename)), {
    message: 'Attachment must include either filePath, or both contentBase64 and filename',
  });

export const IsoDateTimeStringSchema = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), {
    message: 'Must be a valid ISO-8601 date-time string',
  });

export const ListChatsInputSchema = z.object({
  limit: z.number().int().min(1).max(200).optional().default(30),
  agentName: z.string().min(1).max(80).optional().default('unknown-agent'),
});

export const GetMessagesInputSchema = z.object({
  chatId: z.string().min(1, 'chatId is required'),
  limit: z.number().int().min(1).max(200).optional().default(25),
  agentName: z.string().min(1).max(80).optional().default('unknown-agent'),
});

export const SearchContactsInputSchema = z.object({
  query: z.string().min(1, 'query is required'),
  limit: z.number().int().min(1).max(100).optional().default(20),
  agentName: z.string().min(1).max(80).optional().default('unknown-agent'),
});

export const QueueMessageInputSchema = z.object({
  recipient: z
    .string()
    .min(1, 'recipient (phone number, contact name, or WhatsApp chatId) is required'),
  recipientName: z.string().min(1).max(120).optional(),
  message: z.string().min(1, 'message cannot be empty').max(4096),
  attachments: z.array(AttachmentInputSchema).max(5).optional(),
  attachmentPath: z.string().min(1).optional(),
  scheduledFor: IsoDateTimeStringSchema.optional(),
  agentName: z.string().min(1).max(80).optional().default('unknown-agent'),
  agentScope: z.enum(['read_only', 'draft_only', 'trusted_auto_send']).optional(),
});

export const CampaignRecipientInputSchema = z
  .object({
    recipientId: z.string().min(1).optional(),
    phoneNumber: z.string().min(3).optional(),
    name: z.string().min(1).max(120),
    variables: z.record(z.string(), z.string()).optional().default({}),
  })
  .refine((r) => Boolean(r.recipientId || r.phoneNumber), {
    message: 'Each recipient must include either recipientId or phoneNumber',
  });

export const CreateCampaignInputSchema = z.object({
  name: z.string().min(1, 'campaign name is required').max(140),
  template: z.string().min(1, 'message template is required').max(4096),
  recipients: z.array(CampaignRecipientInputSchema).min(1).max(250),
  attachments: z.array(AttachmentInputSchema).max(5).optional(),
  attachmentPath: z.string().min(1).optional(),
  scheduledFor: IsoDateTimeStringSchema.optional(),
  minDelayMs: z.number().int().min(200).max(120000).optional(),
  maxDelayMs: z.number().int().min(200).max(300000).optional(),
  agentName: z.string().min(1).max(80).optional().default('unknown-agent'),
  agentScope: z.enum(['read_only', 'draft_only', 'trusted_auto_send']).optional(),
});

export const CreateTemplateInputSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  body: z.string().min(1).max(4096),
});

export const CreateAgentProfileInputSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
  scope: z.enum(['read_only', 'draft_only', 'trusted_auto_send']).default('draft_only'),
});

export const UpdateAgentProfileInputSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(240).optional(),
  scope: z.enum(['read_only', 'draft_only', 'trusted_auto_send']).optional(),
  enabled: z.boolean().optional(),
});

export const WebhookEventTypeSchema = z.enum([
  'message.received',
  'approval.created',
  'approval.updated',
  'campaign.updated',
  'connection.changed',
]);

export const CreateWebhookInputSchema = z.object({
  name: z.string().min(1).max(100),
  url: z
    .string()
    .url('url must be a valid http(s) URL')
    .refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
      message: 'Webhook URL must start with http:// or https://',
    }),
  events: z.array(WebhookEventTypeSchema).min(1),
  secret: z.string().min(8).max(256).optional(),
  enabled: z.boolean().optional().default(true),
});

export const SimulateIncomingInputSchema = z.object({
  sender: z.string().min(1),
  body: z.string().min(1).max(4096),
});

export const UpdateSafetySettingsSchema = z.object({
  requireApprovalForSingleMessages: z.boolean().optional(),
  requireApprovalForCampaigns: z.boolean().optional(),
  warnOnUnknownContacts: z.boolean().optional(),
  blockUnknownContacts: z.boolean().optional(),
  maxMessagesPerHour: z.number().int().min(1).max(500).optional(),
  maxMessagesPerDay: z.number().int().min(1).max(2000).optional(),
  defaultMinDelayMs: z.number().int().min(200).max(120000).optional(),
  defaultMaxDelayMs: z.number().int().min(200).max(300000).optional(),
  maxAttachmentSizeMb: z.number().int().min(1).max(64).optional(),
  trustedContacts: z.array(z.string().min(1)).max(500).optional(),
  desktopNotifications: z.boolean().optional(),
  minimizeToTrayOnClose: z.boolean().optional(),
  theme: z.enum(['emerald', 'violet', 'ocean', 'coral', 'amber', 'light']).optional(),
});

export const EditApprovalInputSchema = z.object({
  message: z.string().min(1).max(4096),
  scheduledFor: IsoDateTimeStringSchema.nullable().optional(),
});

export type AttachmentInput = z.infer<typeof AttachmentInputSchema>;
export type ListChatsInput = z.infer<typeof ListChatsInputSchema>;
export type GetMessagesInput = z.infer<typeof GetMessagesInputSchema>;
export type SearchContactsInput = z.infer<typeof SearchContactsInputSchema>;
export type QueueMessageInput = z.infer<typeof QueueMessageInputSchema>;
export type CreateCampaignInput = z.infer<typeof CreateCampaignInputSchema>;
export type CreateTemplateInput = z.infer<typeof CreateTemplateInputSchema>;
export type CreateAgentProfileInput = z.infer<typeof CreateAgentProfileInputSchema>;
export type UpdateAgentProfileInput = z.infer<typeof UpdateAgentProfileInputSchema>;
export type CreateWebhookInput = z.infer<typeof CreateWebhookInputSchema>;
export type SimulateIncomingInput = z.infer<typeof SimulateIncomingInputSchema>;
export type UpdateSafetySettingsInput = z.infer<typeof UpdateSafetySettingsSchema>;
