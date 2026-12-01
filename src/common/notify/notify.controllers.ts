import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../../prisma/prisma.service';
import { StoreResolver } from '../tenant/store-resolver.service';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { normalizePhone, parseReference, samePhone } from '../orders/order-public';
import { PushService } from './push.service';
import { AttentionTicker } from './attention-ticker';
import { FollowOrderDto, MarkReadDto, SubscribeDto, UnsubscribeDto } from './notify.dto';

/**
 * The owner's bell and devices: /api/v1/admin/notifications, /admin/push.
 * Registered before the public `v1/:storeSlug/...` routes (see app.module).
 */
@UseGuards(AdminAuthGuard)
@Controller('v1/admin')
export class AdminNotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreResolver,
    private readonly push: PushService,
    private readonly attention: AttentionTicker,
  ) {}

  @Get('notifications')
  async list(@Query('limit') limit?: string) {
    const storeId = await this.stores.getStoreId();
    const take = Math.min(100, Math.max(1, Number(limit) || 30));
    const [items, unread] = await Promise.all([
      this.prisma.adminNotification.findMany({ where: { storeId }, orderBy: { createdAt: 'desc' }, take }),
      this.prisma.adminNotification.count({ where: { storeId, readAt: null } }),
    ]);
    return { items, unread };
  }

  /** Mark some (ids) or all as read. */
  @Post('notifications/read')
  @HttpCode(200)
  async read(@Body() dto: MarkReadDto) {
    const storeId = await this.stores.getStoreId();
    const { count } = await this.prisma.adminNotification.updateMany({
      where: { storeId, readAt: null, ...(dto.ids?.length ? { id: { in: dto.ids } } : {}) },
      data: { readAt: new Date() },
    });
    return { marked: count };
  }

  /** Look for orders waiting too long right now instead of in ≤ 10 min. */
  @Post('notifications/check')
  @HttpCode(200)
  check() {
    return this.attention.sweep();
  }

  @Get('push/key')
  async key() {
    return { publicKey: await this.push.publicKey() };
  }

  /** This device gets the owner's notifications. */
  @Post('push/subscribe')
  @HttpCode(200)
  async subscribe(@Body() dto: SubscribeDto) {
    const storeId = await this.stores.getStoreId();
    return this.push.subscribe({ storeId, audience: 'admin', subscription: dto.subscription });
  }

  @Post('push/unsubscribe')
  @HttpCode(200)
  async unsubscribe(@Body() dto: UnsubscribeDto) {
    const storeId = await this.stores.getStoreId();
    return this.push.unsubscribe(storeId, dto.endpoint, 'admin');
  }

  @Post('push/test')
  @HttpCode(200)
  async test() {
    const storeId = await this.stores.getStoreId();
    return this.push.toAdmins(storeId, {
      title: '🔔 الإشعارات تعمل',
      body: 'ستصلك هنا الطلبات الجديدة وكل ما يحتاج تدخّلك.',
      url: '/admin',
      tag: 'test',
    });
  }
}

/** Public: the push key, and a guest following one order. */
@Controller('v1/:storeSlug')
export class PublicPushController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreResolver,
    private readonly push: PushService,
  ) {}

  @Get('push/key')
  async key(@Param('storeSlug') storeSlug: string) {
    await this.stores.bySlug(storeSlug);
    return { publicKey: await this.push.publicKey() };
  }

  /**
   * «نبّهني بحالة طلبي»: the order number and its phone, exactly like
   * /track, so nobody can follow somebody else's order.
   */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('orders/:reference/push')
  @HttpCode(200)
  async follow(@Param('storeSlug') storeSlug: string, @Param('reference') ref: string, @Body() dto: FollowOrderDto) {
    const store = await this.stores.bySlug(storeSlug);
    const reference = parseReference(ref);
    const order = reference && normalizePhone(dto.phone)
      ? await this.prisma.order.findFirst({ where: { storeId: store.id, reference }, select: { id: true, phone: true } })
      : null;
    if (!order || !samePhone(order.phone, dto.phone)) {
      throw new NotFoundException('لم نجد طلبًا بهذا الرقم وهذا الهاتف.');
    }
    return this.push.subscribe({ storeId: store.id, audience: 'order', orderId: order.id, subscription: dto.subscription });
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('push/unsubscribe')
  @HttpCode(200)
  async unsubscribe(@Param('storeSlug') storeSlug: string, @Body() dto: UnsubscribeDto) {
    const store = await this.stores.bySlug(storeSlug);
    // Only customer-side targets: an owner's device is never removed from here.
    await this.prisma.pushTarget.deleteMany({ where: { storeId: store.id, endpoint: dto.endpoint, audience: { in: ['order', 'customer'] } } });
    return { ok: true };
  }
}
