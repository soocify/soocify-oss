import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import axios from 'axios';
import { ApiKey } from './entities/api-key.entity';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';

/** Events an endpoint can subscribe to. `*` subscribes to all of them. */
export const WEBHOOK_EVENTS = [
  'post.published',
  'post.failed',
  'post.scheduled',
  'inbox.message',
  'feed.imported',
  'link.clicked',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

@Injectable()
export class DeveloperService {
  private readonly logger = new Logger(DeveloperService.name);

  /** Consecutive failures before an endpoint is switched off. */
  private static readonly MAX_FAILURES = 10;

  constructor(
    @InjectRepository(ApiKey)
    private readonly keyRepository: Repository<ApiKey>,
    @InjectRepository(WebhookEndpoint)
    private readonly endpointRepository: Repository<WebhookEndpoint>,
  ) {}

  // ---------------------------------------------------------------------------
  // API keys
  // ---------------------------------------------------------------------------

  async listKeys(organizationId: string) {
    const keys = await this.keyRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
    });

    // The hash never leaves the server, not even to an administrator.
    return keys.map(({ keyHash, ...key }) => key);
  }

  /**
   * Mint a key. The plaintext is returned exactly once — this response is the
   * only place it will ever exist outside the caller's own storage.
   */
  async createKey(
    organizationId: string,
    input: { name: string; scopes?: string[]; expiresAt?: string | null },
    userId?: string,
  ) {
    if (!input.name?.trim()) {
      throw new BadRequestException('Give the key a name, so you know what to revoke later');
    }

    let expiresAt: Date | null = null;
    if (input.expiresAt) {
      expiresAt = new Date(input.expiresAt);
      if (Number.isNaN(expiresAt.getTime())) {
        throw new BadRequestException('expiresAt must be a valid ISO date');
      }
    }

    const secret = randomBytes(24).toString('base64url');
    const key = `sk_${secret}`;

    const saved = await this.keyRepository.save(
      this.keyRepository.create({
        organizationId,
        name: input.name.trim(),
        keyHash: this.hashKey(key),
        keyPrefix: key.slice(0, 11),
        scopes: input.scopes?.length ? input.scopes : ['posts:read'],
        expiresAt,
        createdById: userId || null,
      }),
    );

    const { keyHash, ...rest } = saved;

    return {
      ...rest,
      key,
      warning: 'Copy this key now. It is stored hashed and cannot be shown again.',
    };
  }

  async revokeKey(organizationId: string, id: string) {
    const key = await this.keyRepository.findOne({ where: { id, organizationId } });
    if (!key) {
      throw new NotFoundException('API key not found');
    }

    await this.keyRepository.remove(key);
    return { message: 'Key revoked. Anything using it stops working immediately.' };
  }

  /**
   * Resolve a presented key, or null.
   *
   * Looked up by hash, so a key is never compared in the clear, and the last-used
   * stamp is written on the way through — a key nobody has used in months is the
   * one to question.
   */
  async resolveKey(presented: string): Promise<ApiKey | null> {
    if (!presented?.startsWith('sk_')) return null;

    const key = await this.keyRepository.findOne({
      where: { keyHash: this.hashKey(presented), isActive: true },
      relations: ['organization'],
    });

    if (!key) return null;

    if (key.expiresAt && key.expiresAt < new Date()) return null;

    // Fire and forget: a timestamp is not worth delaying the request for.
    this.keyRepository.update({ id: key.id }, { lastUsedAt: new Date() }).catch(() => undefined);

    return key;
  }

  private hashKey(key: string): string {
    return createHash('sha256').update(key).digest('hex');
  }

  // ---------------------------------------------------------------------------
  // Webhook endpoints
  // ---------------------------------------------------------------------------

  async listEndpoints(organizationId: string) {
    return this.endpointRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
    });
  }

  async createEndpoint(
    organizationId: string,
    input: { url: string; events?: string[]; description?: string },
  ) {
    if (!/^https:\/\//i.test(input.url || '')) {
      throw new BadRequestException(
        'A webhook URL has to be https — events carry your data, and plain http exposes it in transit.',
      );
    }
    try {
      publicFetchOptions(input.url.trim());
    } catch {
      throw new BadRequestException('Webhook URL must point to a public HTTPS host.');
    }

    const unknown = (input.events || []).filter(
      (event) => event !== '*' && !WEBHOOK_EVENTS.includes(event as WebhookEvent),
    );

    if (unknown.length) {
      throw new BadRequestException(
        `Unknown event${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Known events are ${WEBHOOK_EVENTS.join(', ')}.`,
      );
    }

    return this.endpointRepository.save(
      this.endpointRepository.create({
        organizationId,
        url: input.url.trim(),
        description: input.description || null,
        events: input.events?.length ? input.events : ['*'],
        secret: randomBytes(24).toString('hex'),
      }),
    );
  }

  async removeEndpoint(organizationId: string, id: string) {
    const endpoint = await this.endpointRepository.findOne({ where: { id, organizationId } });
    if (!endpoint) {
      throw new NotFoundException('Endpoint not found');
    }

    await this.endpointRepository.remove(endpoint);
    return { message: 'Endpoint removed' };
  }

  /** Send a sample event, so an integration can be checked before it matters. */
  async testEndpoint(organizationId: string, id: string) {
    const endpoint = await this.endpointRepository.findOne({ where: { id, organizationId } });
    if (!endpoint) {
      throw new NotFoundException('Endpoint not found');
    }

    const delivered = await this.deliver(endpoint, 'post.published', {
      test: true,
      message: 'This is a test delivery from Soocify.',
    });

    return delivered
      ? { success: true, message: 'Delivered' }
      : { success: false, message: 'The endpoint did not accept the delivery' };
  }

  // ---------------------------------------------------------------------------
  // Dispatch
  // ---------------------------------------------------------------------------

  /**
   * Send an event to every endpoint of an organization that wants it.
   *
   * Never throws: a webhook is a courtesy to another system, and a receiver being
   * down must not fail the publish that triggered it.
   */
  async dispatch(organizationId: string, event: WebhookEvent, payload: Record<string, any>) {
    try {
      const endpoints = await this.endpointRepository.find({
        where: { organizationId, isActive: true },
      });

      const interested = endpoints.filter(
        (endpoint) => endpoint.events.includes('*') || endpoint.events.includes(event),
      );

      await Promise.all(interested.map((endpoint) => this.deliver(endpoint, event, payload)));
    } catch (error: any) {
      this.logger.warn(`Dispatching ${event} for org ${organizationId} failed: ${error.message}`);
    }
  }

  /**
   * One delivery, signed like Meta and Stripe sign theirs: an HMAC of the exact
   * body, so the receiver can verify it without a shared transport secret.
   */
  private async deliver(
    endpoint: WebhookEndpoint,
    event: WebhookEvent,
    data: Record<string, any>,
  ): Promise<boolean> {
    const body = JSON.stringify({
      event,
      organizationId: endpoint.organizationId,
      sentAt: new Date().toISOString(),
      data,
    });

    const signature = createHmac('sha256', endpoint.secret).update(body).digest('hex');

    try {
      await axios.post(endpoint.url, body, {
        ...publicFetchOptions(endpoint.url),
        maxRedirects: 0,
        timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'X-Soocify-Event': event,
          'X-Soocify-Signature': `sha256=${signature}`,
        },
        // Any 2xx is success; the receiver decides what to do with the body.
        validateStatus: (status) => status >= 200 && status < 300,
      });

      endpoint.lastDeliveryAt = new Date();
      endpoint.lastError = null;
      endpoint.failureCount = 0;
      endpoint.deliveryCount++;
      await this.endpointRepository.save(endpoint);

      return true;
    } catch (error: any) {
      endpoint.lastDeliveryAt = new Date();
      endpoint.lastError = (error.response?.status ? `HTTP ${error.response.status}: ` : '') + error.message;
      endpoint.failureCount++;

      // Long-dead endpoints are switched off rather than retried forever. The row
      // stays, with its error, so it is obvious why it stopped.
      if (endpoint.failureCount >= DeveloperService.MAX_FAILURES) {
        endpoint.isActive = false;
        this.logger.warn(`Disabled webhook ${endpoint.url} after ${endpoint.failureCount} failures`);
      }

      await this.endpointRepository.save(endpoint);
      return false;
    }
  }

  /** Verify a signature, for anyone implementing a receiver against these docs. */
  static verifySignature(body: string, signature: string, secret: string): boolean {
    const expected = createHmac('sha256', secret).update(body).digest('hex');
    const received = signature.replace(/^sha256=/, '');

    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(received, 'hex');

    return a.length === b.length && timingSafeEqual(a, b);
  }
}
