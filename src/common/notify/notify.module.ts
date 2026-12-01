import { Global, Module } from '@nestjs/common';
import { PushService } from './push.service';
import { AdminNotifier } from './admin-notifier.service';
import { OrderUpdates } from './order-updates.service';
import { AttentionTicker } from './attention-ticker';
import { AdminNotificationsController, PublicPushController } from './notify.controllers';

/**
 * The senders only — no HTTP routes, no timers — so the standalone social
 * job (src/social-tick.ts) can raise owner notifications too. Global so
 * orders, requests and the social poster use it without re-importing.
 */
@Global()
@Module({
  providers: [PushService, AdminNotifier, OrderUpdates],
  exports: [PushService, AdminNotifier, OrderUpdates],
})
export class NotifyCoreModule {}

/**
 * Notifications in the API: the owner's bell and devices
 * (/admin/notifications, /admin/push), customers following an order
 * (/:storeSlug/orders/:ref/push), and the 10-minute "waiting too long" sweep.
 */
@Module({
  imports: [NotifyCoreModule],
  controllers: [AdminNotificationsController, PublicPushController],
  providers: [AttentionTicker],
})
export class NotifyModule {}
