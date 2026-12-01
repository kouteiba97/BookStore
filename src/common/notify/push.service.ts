import { Injectable, Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../../prisma/prisma.service';

/** What a browser shows: title, body, and the page a tap opens. */
export interface PushMessage {
  title: string;
  body: string;
  /** Path or absolute URL opened when the notification is tapped. */
  url: string;
  /** Same tag = the newer notification replaces the older one. */
  tag?: string;
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

const VAPID_SETTING = 'webpush.vapid';

/**
 * Web Push: notifications on the customer's or the owner's phone/computer,
 * straight from the browser — free, no app, no SMS provider.
 *
 * Keys: VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY from the env if set; otherwise
 * the API makes a pair once and keeps it in AppSetting, so it works without
 * any setup. (Changing the keys later only means people tap «نبّهني» again.)
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** The public key browsers need to subscribe. */
  async publicKey(): Promise<string> {
    return (await this.vapid()).publicKey;
  }

  private vapid() {
    this.keys ??= this.loadKeys().catch((err) => {
      this.keys = null; // retry next time
      throw err;
    });
    return this.keys;
  }

  private async loadKeys() {
    const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
    const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
    if (envPublic && envPrivate) return { publicKey: envPublic, privateKey: envPrivate };

    const row = await this.prisma.appSetting.findUnique({ where: { key: VAPID_SETTING } });
    if (row) return JSON.parse(row.value) as { publicKey: string; privateKey: string };

    const pair = webpush.generateVAPIDKeys();
    // createMany + skipDuplicates: two first requests at once keep one pair.
    await this.prisma.appSetting.createMany({ data: [{ key: VAPID_SETTING, value: JSON.stringify(pair) }], skipDuplicates: true });
    const saved = await this.prisma.appSetting.findUniqueOrThrow({ where: { key: VAPID_SETTING } });
    return JSON.parse(saved.value) as { publicKey: string; privateKey: string };
  }

  /** Remember a browser; the same device asking twice is stored once. */
  async subscribe(target: {
    storeId: string;
    audience: 'admin' | 'order' | 'customer';
    subscription: BrowserSubscription;
    orderId?: string | null;
    customerId?: string | null;
  }) {
    const { endpoint, keys } = target.subscription;
    const existing = await this.prisma.pushTarget.findFirst({
      where: {
        endpoint,
        storeId: target.storeId,
        audience: target.audience,
        orderId: target.orderId ?? null,
        customerId: target.customerId ?? null,
      },
      select: { id: true },
    });
    if (existing) {
      await this.prisma.pushTarget.update({ where: { id: existing.id }, data: { p256dh: keys.p256dh, auth: keys.auth, failures: 0 } });
      return { ok: true };
    }
    await this.prisma.pushTarget.create({
      data: {
        storeId: target.storeId,
        audience: target.audience,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        orderId: target.orderId ?? null,
        customerId: target.customerId ?? null,
      },
    });
    return { ok: true };
  }

  async unsubscribe(storeId: string, endpoint: string, audience?: string) {
    await this.prisma.pushTarget.deleteMany({ where: { storeId, endpoint, ...(audience ? { audience } : {}) } });
    return { ok: true };
  }

  /** The owner's devices. */
  async toAdmins(storeId: string, msg: PushMessage) {
    const targets = await this.prisma.pushTarget.findMany({ where: { storeId, audience: 'admin' } });
    return this.deliver(targets, msg);
  }

  /** Everyone following this order: its guest followers and, if it came from an account, that account's devices. */
  async toOrder(order: { id: string; customerId: string | null }, msg: PushMessage) {
    const targets = await this.prisma.pushTarget.findMany({
      where: {
        OR: [{ orderId: order.id }, ...(order.customerId ? [{ customerId: order.customerId, audience: 'customer' }] : [])],
      },
    });
    return this.deliver(targets, msg);
  }

  /**
   * Send to each device once. A browser that says the subscription is gone
   * (404/410) is forgotten; other failures are counted and the target is
   * dropped after 5 in a row.
   */
  private async deliver(targets: { id: string; endpoint: string; p256dh: string; auth: string }[], msg: PushMessage) {
    if (!targets.length) return { sent: 0 };
    let keys: { publicKey: string; privateKey: string };
    try {
      keys = await this.vapid();
    } catch (err) {
      this.logger.error(`no push keys: ${err instanceof Error ? err.message : err}`);
      return { sent: 0 };
    }
    const subject = process.env.VAPID_SUBJECT?.trim() || process.env.STOREFRONT_URL?.trim() || 'https://example.com';
    const payload = JSON.stringify(msg);
    const seen = new Set<string>();
    let sent = 0;

    await Promise.all(
      targets.map(async (t) => {
        if (seen.has(t.endpoint)) return;
        seen.add(t.endpoint);
        try {
          await webpush.sendNotification(
            { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
            payload,
            { vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 24 * 3600, urgency: 'high', timeout: 10_000 },
          );
          sent++;
          await this.prisma.pushTarget.updateMany({ where: { endpoint: t.endpoint }, data: { failures: 0 } });
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await this.prisma.pushTarget.deleteMany({ where: { endpoint: t.endpoint } });
          } else {
            this.logger.warn(`push failed (${status ?? 'network'}): ${err instanceof Error ? err.message : err}`);
            await this.prisma.pushTarget.updateMany({ where: { endpoint: t.endpoint }, data: { failures: { increment: 1 } } });
            await this.prisma.pushTarget.deleteMany({ where: { endpoint: t.endpoint, failures: { gte: 5 } } });
          }
        }
      }),
    );
    return { sent };
  }
}
