import { Prisma } from '@prisma/client';
import { AdminNotifier } from './admin-notifier.service';
import { AttentionTicker, WAITING_HOURS } from './attention-ticker';
import { OrderUpdates } from './order-updates.service';
import * as telegram from './telegram';

const flush = () => new Promise((r) => setImmediate(r));

describe('AdminNotifier', () => {
  const push = { toAdmins: jest.fn().mockResolvedValue({ sent: 1 }) };
  let created: unknown[];
  const prisma = {
    adminNotification: {
      create: jest.fn(async ({ data }: { data: { key?: string } }) => {
        if (data.key && created.some((c) => (c as { key?: string }).key === data.key)) {
          throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
        }
        created.push(data);
        return data;
      }),
    },
  };
  let tg: jest.SpyInstance;

  beforeEach(() => {
    created = [];
    push.toAdmins.mockClear();
    tg = jest.spyOn(telegram, 'sendTelegram').mockResolvedValue(true);
  });
  afterEach(() => tg.mockRestore());

  const notifier = () => new AdminNotifier(prisma as never, push as never);

  it('saves to the bell, sends Telegram and pushes to the owner', async () => {
    const r = await notifier().notify({ storeId: 's', kind: 'order_new', title: 'T', body: 'B', link: '/admin/orders/1', urgent: true, key: 'k1' });
    expect(r.created).toBe(true);
    expect(created).toHaveLength(1);
    expect(tg).toHaveBeenCalledWith(expect.stringContaining('T'), true);
    expect(push.toAdmins).toHaveBeenCalledWith('s', expect.objectContaining({ title: 'T', url: '/admin/orders/1' }));
  });

  it('never repeats an event with the same key', async () => {
    const n = notifier();
    await n.notify({ storeId: 's', kind: 'x', title: 'T', body: 'B', key: 'same' });
    const again = await n.notify({ storeId: 's', kind: 'x', title: 'T', body: 'B', key: 'same' });
    expect(again.created).toBe(false);
    expect(tg).toHaveBeenCalledTimes(1);
  });

  it('can skip Telegram when the caller already sent it', async () => {
    await notifier().notify({ storeId: 's', kind: 'social', title: 'T', body: 'B', telegram: false });
    expect(tg).not.toHaveBeenCalled();
    expect(push.toAdmins).toHaveBeenCalled();
  });
});

describe('AttentionTicker', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const old = new Date(now.getTime() - (WAITING_HOURS + 2) * 3600_000);
  const prisma = {
    order: {
      findMany: jest.fn(async ({ where }: { where: { status: string } }) =>
        where.status === 'pending'
          ? [{ id: 'o1', storeId: 's', reference: 'BY-111111', firstName: 'أ', lastName: 'ب', phone: '0555', createdAt: old }]
          : [{ id: 'o2', storeId: 's', reference: 'BY-222222', firstName: 'ج', lastName: 'د', phone: '0666' }],
      ),
    },
  };

  it('raises one reminder per waiting order and one per uncollected pickup', async () => {
    const notify = jest.fn().mockResolvedValue({ created: true });
    const t = new AttentionTicker(prisma as never, { notify } as never);
    const r = await t.sweep(now);
    expect(r.raised).toBe(2);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'order_waiting', key: 'order_waiting:o1', urgent: true }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pickup_waiting', key: 'pickup_waiting:o2' }));
    const waitingQuery = prisma.order.findMany.mock.calls[0][0] as unknown as { where: { createdAt: { lt: Date } } };
    expect(waitingQuery.where.createdAt.lt.getTime()).toBe(now.getTime() - WAITING_HOURS * 3600_000);
  });
});

describe('OrderUpdates', () => {
  it('pushes the customer-facing label of the new status, pickup wording included', async () => {
    const toOrder = jest.fn().mockResolvedValue({ sent: 1 });
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1', reference: 'BY-482193', status: 'shipped', fulfillment: 'pickup', customerId: null, carrier: null, trackingNumber: null,
        }),
      },
    };
    new OrderUpdates(prisma as never, { toOrder } as never).statusChanged('o1');
    await flush();
    await flush();
    expect(toOrder).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o1' }),
      expect.objectContaining({ title: 'طلبك BY-482193: جاهز للاستلام', url: '/track?ref=BY-482193' }),
    );
  });

  it('says nothing for a pending order', async () => {
    const toOrder = jest.fn();
    const prisma = { order: { findUnique: jest.fn().mockResolvedValue({ id: 'o', reference: 'BY-1', status: 'pending', fulfillment: 'delivery' }) } };
    new OrderUpdates(prisma as never, { toOrder } as never).statusChanged('o');
    await flush();
    expect(toOrder).not.toHaveBeenCalled();
  });
});

describe('PushService', () => {
  // Real keys, made on first use and kept in AppSetting.
  const settings = new Map<string, string>();
  const targets = [
    { id: 't1', endpoint: 'https://push.example/alive', p256dh: 'p', auth: 'a' },
    { id: 't2', endpoint: 'https://push.example/gone', p256dh: 'p', auth: 'a' },
    { id: 't3', endpoint: 'https://push.example/alive', p256dh: 'p', auth: 'a' }, // same device twice
  ];
  const prisma = {
    appSetting: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key)! } : null)),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { key: string } }) => ({ key: where.key, value: settings.get(where.key)! })),
      createMany: jest.fn(async ({ data }: { data: { key: string; value: string }[] }) => {
        for (const d of data) if (!settings.has(d.key)) settings.set(d.key, d.value);
        return { count: 1 };
      }),
    },
    pushTarget: {
      findMany: jest.fn(async () => targets),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
  };

  it('makes a VAPID key pair once and reuses it', async () => {
    const { PushService } = await import('./push.service');
    const a = await new PushService(prisma as never).publicKey();
    const b = await new PushService(prisma as never).publicKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b).toBe(a);
    expect(prisma.appSetting.createMany).toHaveBeenCalledTimes(1);
  });

  it('sends once per device and forgets a subscription the browser says is gone', async () => {
    // The CommonJS module object itself (an ES namespace import cannot be spied on).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const webpush = require('web-push') as typeof import('web-push');
    const send = jest.spyOn(webpush, 'sendNotification').mockImplementation(async (sub) => {
      if (sub.endpoint.endsWith('/gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      return { statusCode: 201, body: '', headers: {} };
    });
    const { PushService } = await import('./push.service');
    const r = await new PushService(prisma as never).toAdmins('s', { title: 'T', body: 'B', url: '/admin' });
    expect(r.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[0][1] as string)).toEqual({ title: 'T', body: 'B', url: '/admin' });
    expect(prisma.pushTarget.deleteMany).toHaveBeenCalledWith({ where: { endpoint: 'https://push.example/gone' } });
    send.mockRestore();
  });
});
