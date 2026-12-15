import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Single-store helper. The admin UI doesn't pass a storeSlug — we resolve the
 * one configured store (env override → first store row).
 */
@Injectable()
export class StoreResolver {
  constructor(private readonly prisma: PrismaService) {}

  private cached: { id: string; slug: string } | null = null;

  async getStore() {
    if (this.cached) return this.cached;

    const slug = process.env.STORE_SLUG;
    const store = slug
      ? await this.prisma.store.findUnique({ where: { slug } })
      : await this.prisma.store.findFirst({ orderBy: { createdAt: 'asc' } });

    if (!store) throw new NotFoundException('No store configured');

    this.cached = { id: store.id, slug: store.slug };
    return this.cached;
  }

  async getStoreId() {
    return (await this.getStore()).id;
  }

  private planCache: { plan: string; at: number } | null = null;

  /** The store's pack, re-read at most once a minute (packs change rarely). */
  async getPlan(): Promise<string> {
    if (this.planCache && Date.now() - this.planCache.at < 60_000) return this.planCache.plan;
    const { id } = await this.getStore();
    const row = await this.prisma.store.findUnique({ where: { id }, select: { plan: true } });
    this.planCache = { plan: row?.plan ?? 'starter', at: Date.now() };
    return this.planCache.plan;
  }

  /** Forget the cached pack (after the owner changes it). */
  invalidatePlan() {
    this.planCache = null;
  }

  /** slug → store, remembered briefly; unknown slugs are remembered too. */
  private readonly bySlugCache = new Map<string, { store: PublicStore | null; at: number }>();

  /**
   * The store a public URL names. Every storefront request starts with this
   * lookup; stores change almost never, so a one-minute cache saves a database
   * round trip (~50 ms in production) on each of them.
   */
  async bySlug(slug: string): Promise<PublicStore> {
    const hit = this.bySlugCache.get(slug);
    if (hit && Date.now() - hit.at < SLUG_TTL_MS) {
      if (!hit.store) throw new NotFoundException('Store not found');
      return hit.store;
    }
    const store = await this.prisma.store.findUnique({
      where: { slug },
      select: { id: true, slug: true, name: true, showPrices: true, whatsappNumber: true },
    });
    // Bounded: random slugs from crawlers must not grow the map forever.
    if (this.bySlugCache.size >= 100) this.bySlugCache.clear();
    this.bySlugCache.set(slug, { store, at: Date.now() });
    if (!store) throw new NotFoundException('Store not found');
    return store;
  }

  /** Drop the slug cache so a settings change shows on the next request. */
  forgetSlugs() {
    this.bySlugCache.clear();
  }
}

const SLUG_TTL_MS = 60_000;

/** What public routes know about a store (cached a minute). */
export interface PublicStore {
  id: string;
  slug: string;
  name: string;
  /** Book prices visible to the public — see common/pricing/price-visibility. */
  showPrices: boolean;
  /** Digits (213…), or null to use the WHATSAPP_NUMBER env value. */
  whatsappNumber: string | null;
}
