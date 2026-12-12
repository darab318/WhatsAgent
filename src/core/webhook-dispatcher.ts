import crypto from 'node:crypto';
import type { RealtimeEvent, WebhookSubscription } from '../shared/types';

export interface WebhookDeliveryOutcome {
  webhookId: string;
  lastTriggeredAt: string;
  lastStatus?: number;
  lastError?: string;
}

export interface WebhookDispatcherOptions {
  getWebhooks: () => WebhookSubscription[];
  onDeliveryResult?: (outcome: WebhookDeliveryOutcome) => void | Promise<void>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 8000;

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export class WebhookDispatcher {
  private readonly getWebhooks: () => WebhookSubscription[];
  private readonly onDeliveryResult?: (
    outcome: WebhookDeliveryOutcome
  ) => void | Promise<void>;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private disposed = false;

  constructor(options: WebhookDispatcherOptions) {
    this.getWebhooks = options.getWebhooks;
    this.onDeliveryResult = options.onDeliveryResult;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  dispatch(event: RealtimeEvent): void {
    if (this.disposed) {
      return;
    }
    void this.dispatchAndWait(event).catch(() => {
      // Never allow webhook delivery errors to surface as unhandled rejections.
    });
  }

  async dispatchAndWait(event: RealtimeEvent): Promise<void> {
    if (this.disposed) {
      return;
    }

    const targets = this.getWebhooks().filter(
      (webhook) => webhook.enabled && webhook.events.includes(event.type)
    );
    if (targets.length === 0) {
      return;
    }

    const body = JSON.stringify(event);
    await Promise.allSettled(
      targets.map((webhook) => this.deliverSingle(webhook, event, body))
    );
  }

  private async deliverSingle(
    webhook: WebhookSubscription,
    event: RealtimeEvent,
    body: string
  ): Promise<void> {
    const triggeredAt = new Date().toISOString();
    const deliveryId = `dlv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-WhatsAgent-Event': event.type,
      'X-WhatsAgent-Delivery': deliveryId,
    };

    if (webhook.secret) {
      const signature = crypto
        .createHmac('sha256', webhook.secret)
        .update(body, 'utf8')
        .digest('hex');
      headers['X-WhatsAgent-Signature'] = `sha256=${signature}`;
    }

    let outcome: WebhookDeliveryOutcome;

    try {
      const response = await this.fetchImpl(webhook.url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      outcome = {
        webhookId: webhook.id,
        lastTriggeredAt: triggeredAt,
        lastStatus: response.status,
        lastError: response.ok
          ? undefined
          : `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
      };
    } catch (err) {
      outcome = {
        webhookId: webhook.id,
        lastTriggeredAt: triggeredAt,
        lastStatus: undefined,
        lastError: getErrorMessage(err),
      };
    }

    if (this.disposed || !this.onDeliveryResult) {
      return;
    }

    try {
      await this.onDeliveryResult(outcome);
    } catch {
      // Ignore callback persistence errors so other webhooks still complete cleanly.
    }
  }

  dispose(): void {
    this.disposed = true;
  }
}
