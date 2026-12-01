import { Injectable, NotFoundException } from '@nestjs/common';
import { RequestStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StoreResolver } from '../../common/tenant/store-resolver.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { AdminNotifier } from '../../common/notify/admin-notifier.service';

const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER ?? '213XXXXXXXXX';

@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreResolver,
    private readonly notifier: AdminNotifier,
  ) {}

  // ── Create ───────────────────────────────────────────────

  async create(storeSlug: string, dto: CreateRequestDto) {
    const store = await this.resolveStore(storeSlug);

    // Only link a book of this store; a foreign or stale id keeps the name only.
    const bookId = dto.bookId
      ? (
          await this.prisma.book.findFirst({
            where: { id: dto.bookId, storeId: store.id },
            select: { id: true },
          })
        )?.id ?? null
      : null;

    const request = await this.prisma.request.create({
      data: {
        storeId:   store.id,
        firstName: dto.firstName,
        lastName:  dto.lastName,
        phone:     dto.phone,
        wilaya:    dto.wilaya,
        address:   dto.address,
        bookId,
        bookName:  dto.bookName,
        status:    'pending',
      },
    });

    this.notifier.later({
      storeId: store.id,
      kind: 'request_new',
      title: '📚 طلب كتاب جديد',
      body: `«${dto.bookName}» — ${dto.firstName} ${dto.lastName} (${dto.phone}) · ${dto.wilaya}`,
      link: '/admin/requests',
      urgent: true,
      key: `request_new:${request.id}`,
    });

    return { id: request.id, whatsappUrl: this.buildWhatsappUrl(dto) };
  }

  // ── Find all (admin) ─────────────────────────────────────

  async findAll(
    storeSlug: string,
    filters: { status?: RequestStatus; wilaya?: string; search?: string },
  ) {
    const store = await this.resolveStore(storeSlug);

    const { status, wilaya, search } = filters;

    const requests = await this.prisma.request.findMany({
      where: {
        storeId: store.id,
        ...(status ? { status } : {}),
        ...(wilaya ? { wilaya: { contains: wilaya } } : {}),
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: 'insensitive' } },
                { lastName:  { contains: search, mode: 'insensitive' } },
                { phone:     { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      // Bounded: the newest leads are the ones being worked on. The status
      // counts below still cover every request.
      take: 500,
    });

    const counts = await this.prisma.request.groupBy({
      by: ['status'],
      where: { storeId: store.id },
      _count: true,
    });

    return { requests, counts };
  }

  // ── Update status ────────────────────────────────────────

  async updateStatus(storeSlug: string, id: string, status: RequestStatus) {
    const store = await this.resolveStore(storeSlug);

    const existing = await this.prisma.request.findFirst({
      where: { id, storeId: store.id },
    });
    if (!existing) throw new NotFoundException('Request not found');

    return this.prisma.request.update({
      where: { id },
      data: { status },
    });
  }

  // ── Delete ───────────────────────────────────────────────

  /**
   * Remove a lead for good (spam, duplicates, tests). An order made from it
   * stays: the link lives on the request row, so the order just loses it.
   */
  async remove(storeSlug: string, id: string) {
    const store = await this.resolveStore(storeSlug);

    const { count } = await this.prisma.request.deleteMany({
      where: { id, storeId: store.id },
    });
    if (count === 0) throw new NotFoundException('Request not found');

    return { ok: true };
  }

  // ── Helpers ──────────────────────────────────────────────

  private resolveStore(slug: string) {
    return this.stores.bySlug(slug);
  }

  private buildWhatsappUrl(dto: CreateRequestDto): string {
    const message = [
      'السلام عليكم،',
      'أريد طلب كتاب:',
      '',
      `📚 ${dto.bookName}`,
      '',
      `👤 الاسم: ${dto.firstName} ${dto.lastName}`,
      `📞 الهاتف: ${dto.phone}`,
      `📍 الولاية: ${dto.wilaya}`,
      `🏠 العنوان: ${dto.address}`,
    ].join('\n');

    return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
  }
}
