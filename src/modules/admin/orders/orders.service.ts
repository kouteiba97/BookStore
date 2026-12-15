import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentMethod, Prisma, SaleChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { StoreResolver } from '../../../common/tenant/store-resolver.service';
import { moveStock, takesStock } from '../../../common/stock/stock';
import {
  ConvertRequestDto,
  CounterSaleDto,
  OrderItemInputDto,
  UpsertOrderDto,
} from './dto/order.dto';
import { OrderStatus, canTransition, computeOrderTotals } from './order-rules';
import { thumbUrlFor } from '../../../common/utils/cover-image';
import { withReference } from '../../../common/orders/with-reference';
import { OrderUpdates } from '../../../common/notify/order-updates.service';

const orderInclude = {
  // Today's catalogue price beside the price frozen on the line (quotes).
  items: { include: { book: { select: { id: true, title: true, imageUrl: true, price: true } } } },
  request: { select: { id: true } },
  customer: { select: { id: true, firstName: true, lastName: true } },
};

type Tx = Prisma.TransactionClient;

interface ResolvedItem {
  bookId: string;
  bookTitle: string;
  unitPrice: number;
  unitCost: number | null;
  quantity: number;
}

/**
 * The sales register: storefront/phone orders, counter sales and imported
 * sales are all orders, told apart by `channel`.
 *
 * Stock follows the order: books leave stock when an order is confirmed (or
 * sold at the counter) and come back if it is cancelled. Every move happens in
 * the same transaction as the status change, so stock and orders can never
 * disagree.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeResolver: StoreResolver,
    private readonly orderUpdates: OrderUpdates,
  ) {}

  async list(opts: {
    status?: string;
    /** Price-on-request stage of pending orders. */
    stage?: QuoteStage;
    channel?: SaleChannel;
    search?: string;
    from?: Date;
    to?: Date;
    page: number;
    pageSize: number;
  }) {
    const storeId = await this.storeResolver.getStoreId();
    const { status, channel, search, from, to, page, pageSize, stage } = opts;

    const where: Prisma.OrderWhereInput = {
      storeId,
      ...(status ? { status: status as OrderStatus } : {}),
      ...(stage ? quoteStageWhere(stage) : {}),
      ...(channel ? { channel } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(search?.trim()
        ? {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search } },
              { invoiceNumber: { contains: search } },
              { reference: { contains: search.trim().toUpperCase() } },
              { items: { some: { bookTitle: { contains: search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };

    const [orders, total, counts, revenueAgg, channels, awaitingQuote, quoted] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.order.count({ where }),
      this.prisma.order.groupBy({
        by: ['status'],
        where: { storeId, ...(channel ? { channel } : {}) },
        _count: true,
      }),
      this.prisma.order.aggregate({
        where: {
          storeId,
          ...(channel ? { channel } : {}),
          status: { in: ['confirmed', 'shipped', 'delivered'] },
        },
        _sum: { total: true },
      }),
      this.prisma.order.groupBy({ by: ['channel'], where: { storeId }, _count: true }),
      this.prisma.order.count({ where: { storeId, ...quoteStageWhere('awaiting_quote') } }),
      this.prisma.order.count({ where: { storeId, ...quoteStageWhere('quoted') } }),
    ]);

    return {
      orders,
      total,
      page,
      pageSize,
      counts,
      channels,
      /** Requests waiting for the shop's price, and those waiting for the customer. */
      stages: { awaiting_quote: awaitingQuote, quoted },
      totalRevenue: Number(revenueAgg._sum.total ?? 0),
    };
  }

  async get(id: string) {
    const storeId = await this.storeResolver.getStoreId();
    const order = await this.prisma.order.findFirst({
      where: { id, storeId },
      include: orderInclude,
    });
    if (!order) throw new NotFoundException('Order not found');
    return {
      ...order,
      items: order.items.map((it) => ({
        ...it,
        book: it.book && { ...it.book, thumbUrl: thumbUrlFor(it.book.imageUrl) },
      })),
    };
  }

  async create(dto: UpsertOrderDto) {
    const storeId = await this.storeResolver.getStoreId();
    const items = await this.resolveItems(storeId, dto.items);
    const totals = computeOrderTotals(items, dto.shippingCost ?? 0, dto.discount ?? 0);
    const status = dto.status ?? 'pending';
    const channel = dto.channel ?? 'online';

    // Online (web, phone, WhatsApp) orders get a number the customer can
    // track; counter sales and imports do not need one.
    const run = (reference: string | null) => this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          storeId,
          reference,
          channel,
          paymentMethod: dto.paymentMethod ?? null,
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone,
          fulfillment: dto.fulfillment ?? 'delivery',
          wilaya: dto.fulfillment === 'pickup' ? '' : dto.wilaya,
          address: dto.fulfillment === 'pickup' ? '' : dto.address,
          status,
          ...money(totals),
          notes: dto.notes ?? null,
          items: { create: items.map(itemRow) },
        },
      });
      if (takesStock(status)) await this.applyStock(tx, storeId, order.id, items, -1);
      return tx.order.findUnique({ where: { id: order.id }, include: orderInclude });
    });
    return channel === 'online' ? withReference(run) : run(null);
  }

  /**
   * A sale at the counter: paid and handed over on the spot, so it is
   * recorded as delivered and the books leave stock immediately.
   */
  async counterSale(dto: CounterSaleDto) {
    const storeId = await this.storeResolver.getStoreId();
    const items = await this.resolveItems(storeId, dto.items);
    const totals = computeOrderTotals(items, 0, dto.discount ?? 0);

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          storeId,
          channel: 'shop',
          paymentMethod: dto.paymentMethod ?? 'cash',
          firstName: dto.customerName?.trim() || 'زبون المحل',
          lastName: '',
          phone: dto.phone?.trim() ?? '',
          wilaya: '',
          address: '',
          status: 'delivered',
          soldAt: new Date(),
          ...money(totals),
          notes: dto.notes ?? null,
          items: { create: items.map(itemRow) },
        },
      });
      await this.applyStock(tx, storeId, order.id, items, -1);
      return tx.order.findUnique({ where: { id: order.id }, include: orderInclude });
    });
  }

  async update(id: string, dto: UpsertOrderDto) {
    const storeId = await this.storeResolver.getStoreId();
    const existing = await this.prisma.order.findFirst({
      where: { id, storeId },
      include: { items: true },
    });
    if (!existing) throw new NotFoundException('Order not found');

    if (existing.status === 'delivered' || existing.status === 'cancelled') {
      throw new BadRequestException(
        `Cannot edit a ${existing.status} order`,
      );
    }
    // An edit may move the status too, but only along the same state machine
    // as the dedicated status endpoint — never pending → delivered in one go.
    if (dto.status && !canTransition(existing.status as OrderStatus, dto.status)) {
      throw new BadRequestException(
        `Cannot transition order from ${existing.status} to ${dto.status}`,
      );
    }

    const items = await this.resolveItems(storeId, dto.items);
    // A form that doesn't send the discount keeps the one already on the order.
    const totals = computeOrderTotals(items, dto.shippingCost ?? 0, dto.discount ?? Number(existing.discount));
    const nextStatus = dto.status ?? existing.status;

    const updated = await this.prisma.$transaction(async (tx) => {
      // Put the old lines back on the shelf before replacing them.
      if (existing.stockApplied) {
        await moveStock(tx, storeId, existing.items.map((i) => ({ bookId: i.bookId, delta: i.quantity })), 'sale_cancel', id, 'تعديل الطلب');
      }
      await tx.orderItem.deleteMany({ where: { orderId: id } });

      await tx.order.update({
        where: { id },
        data: {
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone,
          // An edit that does not say keeps how the order is fulfilled.
          ...(dto.fulfillment ? { fulfillment: dto.fulfillment } : {}),
          wilaya: (dto.fulfillment ?? existing.fulfillment) === 'pickup' ? '' : dto.wilaya ?? '',
          address: (dto.fulfillment ?? existing.fulfillment) === 'pickup' ? '' : dto.address ?? '',
          status: nextStatus,
          ...(dto.paymentMethod ? { paymentMethod: dto.paymentMethod } : {}),
          ...money(totals),
          notes: dto.notes ?? null,
          stockApplied: false,
          items: { create: items.map(itemRow) },
        },
      });
      if (takesStock(nextStatus)) await this.applyStock(tx, storeId, id, items, -1);

      return tx.order.findUnique({ where: { id }, include: orderInclude });
    });
    if (nextStatus !== existing.status) this.orderUpdates.statusChanged(id);
    return updated;
  }

  async updateStatus(id: string, target: OrderStatus) {
    const storeId = await this.storeResolver.getStoreId();
    const order = await this.prisma.order.findFirst({
      where: { id, storeId },
      include: { items: true },
    });
    if (!order) throw new NotFoundException('Order not found');

    if (!canTransition(order.status as OrderStatus, target)) {
      throw new BadRequestException(
        `Cannot transition order from ${order.status} to ${target}`,
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // Conditional update: two clicks at once cannot move stock twice.
      const moved = await tx.order.updateMany({
        where: { id, status: order.status },
        data: { status: target },
      });
      if (moved.count === 0) throw new BadRequestException('تغيّرت حالة الطلب للتو. أعد تحميل الصفحة.');

      const lines = order.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity }));
      if (takesStock(target) && !order.stockApplied) {
        await this.applyStock(tx, storeId, id, lines, -1);
      } else if (target === 'cancelled' && order.stockApplied) {
        await moveStock(tx, storeId, lines.map((l) => ({ bookId: l.bookId, delta: l.quantity })), 'sale_cancel', id);
        await tx.order.update({ where: { id }, data: { stockApplied: false } });
      }
      return tx.order.findUnique({ where: { id }, include: orderInclude });
    });
    // The customer's phone hears about it (if they asked to be told).
    if (target !== order.status) this.orderUpdates.statusChanged(id);
    return result;
  }

  async remove(id: string) {
    const storeId = await this.storeResolver.getStoreId();
    const order = await this.prisma.order.findFirst({
      where: { id, storeId },
    });
    if (!order) throw new NotFoundException('Order not found');

    // Only allow hard-delete for cancelled orders — keeps history clean
    if (order.status !== 'cancelled') {
      throw new BadRequestException(
        'Only cancelled orders can be deleted. Cancel it first.',
      );
    }

    await this.prisma.order.delete({ where: { id } });
    return { ok: true };
  }

  async convertFromRequest(requestId: string, dto: ConvertRequestDto) {
    const storeId = await this.storeResolver.getStoreId();
    const request = await this.prisma.request.findFirst({
      where: { id: requestId, storeId },
    });
    if (!request) throw new NotFoundException('Request not found');

    if (request.convertedOrderId) {
      throw new BadRequestException(
        'This request has already been converted to an order',
      );
    }

    const items = await this.resolveItems(storeId, dto.items);
    const totals = computeOrderTotals(items, dto.shippingCost ?? 0);

    return withReference((reference) => this.prisma.$transaction(async (tx) => {
      // Claim the request first: two clicks on "convert" must not produce two
      // orders. The conditional update only succeeds for the first one.
      const claimed = await tx.request.updateMany({
        where: { id: requestId, storeId, convertedOrderId: null },
        data: { status: 'done' },
      });
      if (claimed.count === 0) {
        throw new BadRequestException(
          'This request has already been converted to an order',
        );
      }

      const order = await tx.order.create({
        data: {
          storeId,
          reference,
          channel: 'online',
          firstName: request.firstName,
          lastName: request.lastName,
          phone: request.phone,
          wilaya: request.wilaya,
          address: request.address,
          status: 'confirmed',
          ...money(totals),
          notes: dto.notes ?? null,
          items: { create: items.map(itemRow) },
        },
      });
      await this.applyStock(tx, storeId, order.id, items, -1);

      await tx.request.update({
        where: { id: requestId },
        data: { convertedOrderId: order.id },
      });

      return tx.order.findUnique({ where: { id: order.id }, include: orderInclude });
    }));
  }

  /** Delivery company and tracking number, shown on the customer's tracking page. */
  /**
   * The shop has sent its price (WhatsApp, a call): the request now waits for
   * the customer. Stays `pending` — stock moves only on confirmation. The
   * customer sees the amounts from now on, and their phone is told.
   */
  async markQuoted(id: string) {
    const storeId = await this.storeResolver.getStoreId();
    const { count } = await this.prisma.order.updateMany({
      where: { id, storeId, status: 'pending' },
      data: { quotedAt: new Date() },
    });
    if (count === 0) {
      const exists = await this.prisma.order.count({ where: { id, storeId } });
      if (!exists) throw new NotFoundException('Order not found');
      throw new BadRequestException('يُرسَل السعر لطلب في الانتظار فقط.');
    }
    this.orderUpdates.quoted(id);
    return this.get(id);
  }

  async updateShipping(id: string, dto: { carrier?: string | null; trackingNumber?: string | null }) {
    const storeId = await this.storeResolver.getStoreId();
    const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
    const { count } = await this.prisma.order.updateMany({
      where: { id, storeId },
      data: { carrier: clean(dto.carrier), trackingNumber: clean(dto.trackingNumber) },
    });
    if (count === 0) throw new NotFoundException('Order not found');
    return this.get(id);
  }

  // ── Invoices ────────────────────────────────────────────

  /**
   * Everything needed to print the invoice of a sale. The number is given the
   * first time ("2026-0001", sequential per store and year) and never changes.
   */
  async invoice(id: string) {
    const store = await this.storeResolver.getStore();
    let order = await this.prisma.order.findFirst({ where: { id, storeId: store.id }, include: { items: true } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'cancelled') throw new BadRequestException('لا تُصدر فاتورة لطلب ملغى.');

    if (!order.invoiceNumber) {
      const year = new Date().getFullYear();
      order = await this.prisma.$transaction(async (tx) => {
        const counter = await tx.storeCounter.upsert({
          where: { storeId_key: { storeId: store.id, key: `invoice-${year}` } },
          create: { storeId: store.id, key: `invoice-${year}`, value: 1 },
          update: { value: { increment: 1 } },
        });
        // Only the first caller numbers the invoice; a parallel one keeps it.
        await tx.order.updateMany({
          where: { id, invoiceNumber: null },
          data: { invoiceNumber: `${year}-${String(counter.value).padStart(4, '0')}`, invoicedAt: new Date() },
        });
        return tx.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
      });
    }

    const profile = await this.prisma.store.findUniqueOrThrow({
      where: { id: store.id },
      select: { name: true, phone: true, address: true, email: true, rc: true, nif: true, nis: true, art: true, invoiceFooter: true },
    });
    return { store: profile, order };
  }

  // ── Helpers ─────────────────────────────────────────────

  private async applyStock(
    tx: Tx,
    storeId: string,
    orderId: string,
    items: { bookId: string; quantity: number }[],
    sign: -1,
  ) {
    await moveStock(tx, storeId, items.map((i) => ({ bookId: i.bookId, delta: sign * i.quantity })), 'sale', orderId);
    await tx.order.update({ where: { id: orderId }, data: { stockApplied: true } });
  }

  private async resolveItems(storeId: string, input: OrderItemInputDto[]): Promise<ResolvedItem[]> {
    if (!input.length) throw new BadRequestException('At least one item required');

    const ids = input.map((i) => i.bookId);
    // Scoped to this store: an order can only ever contain its own books.
    const books = await this.prisma.book.findMany({
      where: { id: { in: ids }, storeId },
      select: { id: true, title: true, price: true, costPrice: true },
    });
    const byId = new Map(books.map((b) => [b.id, b]));

    return input.map((it) => {
      const book = byId.get(it.bookId);
      if (!book) {
        throw new BadRequestException(`Book ${it.bookId} not found`);
      }
      const unitPrice =
        it.unitPrice !== undefined ? it.unitPrice : Number(book.price ?? 0);
      if (unitPrice < 0) {
        throw new BadRequestException('unitPrice must be >= 0');
      }
      return {
        bookId: book.id,
        bookTitle: book.title,
        unitPrice,
        // Frozen now, so this sale's profit stays right if prices change later.
        unitCost: book.costPrice === null ? null : Number(book.costPrice),
        quantity: it.quantity,
      };
    });
  }
}

function itemRow(it: ResolvedItem) {
  return {
    bookId: it.bookId,
    bookTitle: it.bookTitle,
    unitPrice: it.unitPrice,
    unitCost: it.unitCost,
    quantity: it.quantity,
  };
}

function money(t: ReturnType<typeof computeOrderTotals>) {
  return { subtotal: t.subtotal, discount: t.discount, shippingCost: t.shippingCost, total: t.total };
}

export type { PaymentMethod };

/** Where a pending web order stands in the price-on-request flow. */
export const QUOTE_STAGES = ['awaiting_quote', 'quoted'] as const;
export type QuoteStage = (typeof QUOTE_STAGES)[number];

export function quoteStageWhere(stage: QuoteStage): Prisma.OrderWhereInput {
  return stage === 'awaiting_quote'
    ? { status: 'pending', priceOnRequest: true, quotedAt: null }
    : { status: 'pending', quotedAt: { not: null } };
}
