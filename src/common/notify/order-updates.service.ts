import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { publicStatus } from '../orders/order-public';
import { PushService } from './push.service';

/**
 * Tells the customer when their order moves (confirmed, shipped / ready at
 * the shop, delivered, cancelled) on every device that tapped «نبّهني».
 * Works for guests too: their browser follows the order itself. Never throws.
 */
@Injectable()
export class OrderUpdates {
  private readonly logger = new Logger('OrderUpdates');

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  statusChanged(orderId: string) {
    void this.send(orderId).catch((err) => this.logger.warn(`status push failed: ${err instanceof Error ? err.message : err}`));
  }

  /** The shop sent its price: the customer can now see the total. */
  quoted(orderId: string) {
    void this.sendQuote(orderId).catch((err) => this.logger.warn(`quote push failed: ${err instanceof Error ? err.message : err}`));
  }

  private async sendQuote(orderId: string) {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, reference: true, customerId: true, total: true, fulfillment: true },
    });
    if (!o?.reference) return;
    const total = `${Math.round(Number(o.total)).toLocaleString('fr-DZ').replace(/[\u202f\u00a0]/g, ' ')} دج`;
    await this.push.toOrder(o, {
      title: `وصل سعر طلبك ${o.reference}`,
      body: `المبلغ ${total}${o.fulfillment === 'pickup' ? '' : ' مع التوصيل'}. افتح الطلب لمراجعته، وأكّده بالرد علينا.`,
      url: `/track?ref=${encodeURIComponent(o.reference)}`,
      tag: `order-${o.reference}`,
    });
  }

  private async send(orderId: string) {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, reference: true, status: true, fulfillment: true, customerId: true, carrier: true, trackingNumber: true },
    });
    if (!o?.reference || o.status === 'pending') return;
    const s = publicStatus(o.status, o.fulfillment);
    const extra = o.status === 'shipped' && o.fulfillment === 'delivery' && o.trackingNumber
      ? ` رقم التتبّع: ${o.trackingNumber}${o.carrier ? ` (${o.carrier})` : ''}.`
      : '';
    await this.push.toOrder(o, {
      title: `طلبك ${o.reference}: ${s.label}`,
      body: s.hint + extra,
      url: `/track?ref=${encodeURIComponent(o.reference)}`,
      tag: `order-${o.reference}`,
    });
  }
}
