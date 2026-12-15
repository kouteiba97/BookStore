import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminNotifier } from './admin-notifier.service';

const EVERY_MS = 10 * 60_000;
const FIRST_RUN_MS = 90_000;
/** The customer is promised a call within 24 h: remind the owner at 12 h. */
export const WAITING_HOURS = 12;
/** A pickup order ready this long and still not collected. */
export const UNCOLLECTED_DAYS = 3;

/**
 * Every 10 minutes, looks for what has been waiting too long for the owner:
 *  - a web order still not confirmed after 12 hours;
 *  - a pickup order ready for 3 days and not collected.
 * Each is reported once (AdminNotification key). Runs inside the API, which
 * keeps itself awake; ATTENTION_TICK_IN_PROCESS=false turns it off.
 */
@Injectable()
export class AttentionTicker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Attention');
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: AdminNotifier,
  ) {}

  onApplicationBootstrap() {
    if (process.env.ATTENTION_TICK_IN_PROCESS === 'false' || process.env.NODE_ENV === 'test') return;
    this.timers.push(setTimeout(() => this.run(), FIRST_RUN_MS), setInterval(() => this.run(), EVERY_MS));
  }

  onApplicationShutdown() {
    for (const t of this.timers) clearTimeout(t);
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      await this.sweep();
    } catch (err) {
      this.logger.error('sweep failed', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }

  /** Public for tests and a manual "check now". */
  async sweep(now = new Date()) {
    let raised = 0;

    const waiting = await this.prisma.order.findMany({
      where: {
        channel: 'online',
        status: 'pending',
        // Price sent: the request now waits for the customer, not the shop.
        quotedAt: null,
        createdAt: { lt: new Date(now.getTime() - WAITING_HOURS * 3600_000) },
        // Older than a week is history, not a reminder.
        AND: [{ createdAt: { gt: new Date(now.getTime() - 7 * 24 * 3600_000) } }],
      },
      select: { id: true, storeId: true, reference: true, firstName: true, lastName: true, phone: true, createdAt: true },
      take: 50,
    });
    for (const o of waiting) {
      const hours = Math.floor((now.getTime() - o.createdAt.getTime()) / 3600_000);
      const r = await this.notifier.notify({
        storeId: o.storeId,
        kind: 'order_waiting',
        title: `⏰ طلب ${o.reference ?? ''} ينتظر منذ ${hours} ساعة`,
        body: `${o.firstName} ${o.lastName} (${o.phone}) لم يُتصل به بعد. وعدناه بمكالمة خلال 24 ساعة.`,
        link: `/admin/orders/${o.id}`,
        urgent: true,
        key: `order_waiting:${o.id}`,
      });
      if (r.created) raised++;
    }

    const uncollected = await this.prisma.order.findMany({
      where: {
        fulfillment: 'pickup',
        status: 'shipped',
        updatedAt: { lt: new Date(now.getTime() - UNCOLLECTED_DAYS * 24 * 3600_000) },
      },
      select: { id: true, storeId: true, reference: true, firstName: true, lastName: true, phone: true },
      take: 50,
    });
    for (const o of uncollected) {
      const r = await this.notifier.notify({
        storeId: o.storeId,
        kind: 'pickup_waiting',
        title: `📦 طلب ${o.reference ?? ''} جاهز ولم يُستلم`,
        body: `${o.firstName} ${o.lastName} (${o.phone}) لم يأتِ لاستلام طلبه منذ ${UNCOLLECTED_DAYS} أيام. ذكّره أو ألغِ الطلب.`,
        link: `/admin/orders/${o.id}`,
        key: `pickup_waiting:${o.id}`,
      });
      if (r.created) raised++;
    }
    return { raised };
  }
}
