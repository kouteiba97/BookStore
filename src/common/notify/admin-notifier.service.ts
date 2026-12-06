import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PushService } from './push.service';
import { sendTelegram } from './telegram';
import { siteBase } from '../utils/site-url';

export interface OwnerEvent {
  storeId: string;
  /** order_new | request_new | order_waiting | social | … */
  kind: string;
  title: string;
  body: string;
  /** Dashboard path, e.g. /admin/orders/<id>. */
  link?: string | null;
  /** Rings the phone (Telegram sound, push urgency); otherwise silent. */
  urgent?: boolean;
  /** One event per key — a repeated sweep never notifies twice. */
  key?: string | null;
  /** Telegram text when it should differ from title + body; false = no Telegram (sent elsewhere). */
  telegram?: string | false;
}

/**
 * Everything the shop owner should know goes through here, once:
 *  1. the dashboard's bell (AdminNotification) — always;
 *  2. Telegram — if TELEGRAM_BOT_TOKEN/CHAT_ID are set;
 *  3. Web Push to the owner's devices that turned it on.
 * Never throws: a notification problem must not break an order.
 */
@Injectable()
export class AdminNotifier {
  private readonly logger = new Logger('AdminNotifier');

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  async notify(e: OwnerEvent): Promise<{ created: boolean }> {
    try {
      await this.prisma.adminNotification.create({
        data: {
          storeId: e.storeId,
          kind: e.kind,
          title: e.title,
          body: e.body,
          link: e.link ?? null,
          urgent: !!e.urgent,
          key: e.key ?? null,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { created: false };
      this.logger.error(`could not save notification: ${err instanceof Error ? err.message : err}`);
    }

    {
      const admin = siteBase(process.env.ADMIN_URL);
      const tg = e.telegram ?? [e.title, '', e.body, ...(admin && e.link ? ['', `${admin}${e.link}`] : [])].join('\n');
      await Promise.all([
        tg === false ? Promise.resolve(false) : sendTelegram(tg, !!e.urgent).catch(() => false),
        this.push
          .toAdmins(e.storeId, { title: e.title, body: e.body, url: e.link ?? '/admin', tag: e.key ?? undefined })
          .catch((err) => this.logger.warn(`push to owner failed: ${err instanceof Error ? err.message : err}`)),
      ]);
    }
    return { created: true };
  }

  /** Fire and forget, for request handlers that must answer at once. */
  later(e: OwnerEvent) {
    void this.notify(e).catch(() => undefined);
  }
}
