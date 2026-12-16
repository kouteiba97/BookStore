import { priceVisible } from '../../../common/pricing/price-visibility';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type SocialChannel, type SocialPost, type SocialSettings } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { StoreResolver } from '../../../common/tenant/store-resolver.service';
import { StorageService } from '../../storage/storage.service';
import { loadImage } from '../../../common/utils/image-source';
import { buildSocialMetadata } from '../social-content/social-post';
import { pickBooks, type Candidate } from './book-picker';
import { buildCaption } from './captions';
import { frameForInstagram, instagramImageKey } from './instagram-image';
import { GraphApiError, ownerFix, type ErrorClass } from './meta-errors';
import { DryRunMetaApi, MetaGraphClient, type MetaApi } from './meta-graph.client';
import { SocialNotifier } from './notifier.service';
import { algeriaDate, algeriaToUtc, calendarOrDefault, pairsBetween, slotsBetween, weekday, type Platform } from './schedule';
import { decryptToken, encryptToken } from './token-crypto';
import { siteBase } from '../../../common/utils/site-url';

/**
 * The auto-poster. One call to `tick()` does everything that is due, and is
 * safe to run as often as wanted — every 10 minutes from a Render Cron Job
 * (`node dist/social-tick.js`). A run that is missed is simply caught up by
 * the next one.
 *
 * Each run:
 *  1. plans the next 14 days (one post per free slot, books picked by rules),
 *  2. approves drafts nobody rejected in time,
 *  3. checks the Meta token once a day (renewing it when it can),
 *  4. Facebook: hands posts to Meta's own scheduler up to 7 days ahead — so
 *     they go out even if this server is down — and confirms they went out,
 *  5. Instagram (no scheduler at Meta): prepares the 4:5 picture and the
 *     container 30 minutes ahead, then publishes at the slot,
 *  6. gives up on posts whose time passed long ago (never posts at 3 am),
 *  7. alerts the owner on Telegram when a person must act.
 *
 * Nothing is ever published twice: each post is claimed atomically before any
 * call to Meta, and after an uncertain failure the next attempt first asks
 * Meta whether the first one went through.
 */

export const PLATFORMS: Platform[] = ['facebook', 'instagram'];
export const PLATFORM_NAMES: Record<Platform, string> = { facebook: 'فيسبوك', instagram: 'إنستغرام' };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** How far ahead posts are planned — the buffer that keeps the Page going while the owner is busy. */
export const PLAN_DAYS = 14;
/** A slot this close is not planned any more (no time left to review it). */
const PLAN_MIN_LEAD_MS = 45 * MIN;
/** Facebook posts are handed to Meta's scheduler this far ahead (Meta allows up to 30 days). */
const FB_AHEAD_MS = 7 * DAY;
/** Meta refuses scheduled times closer than 10 minutes. */
const FB_MIN_LEAD_MS = 15 * MIN;
const IG_PREPARE_LEAD_MS = 30 * MIN;
/** A post this late is dropped rather than published at a dead hour. */
const LATE_LIMIT_MS = 3 * HOUR;
/** The same book is not posted again on a platform within this time… */
const REPOST_AFTER_MS = 120 * DAY;
/**
 * …unless every book has had its turn (a small catalogue at three posts a
 * day runs through in about two months): then a book posted at least this
 * long ago may come back, after all the fresh ones.
 */
const MIN_REPOST_MS = 30 * DAY;
/** A book the owner skipped from the queue is not picked again for this long. */
export const SKIP_COOLDOWN_MS = 14 * DAY;
/** Marks a post the owner deleted on Facebook (its book is not posted again soon). */
const DELETED_ON_FACEBOOK = 'حُذف من فيسبوك';
const RETRY_DELAYS_MS = [5 * MIN, 15 * MIN, HOUR, 3 * HOUR];
const PAUSE_AFTER_FAILURES = 5;
const THROTTLE_PAUSE_MS = HOUR;
const LEASE_MS = 9 * MIN;
const TOKEN_CHECK_MS = 20 * HOUR;
const ALERT_REPEAT_MS = 20 * HOUR;
/** An in-flight post untouched this long was interrupted (server restart). */
const STUCK_MS = 15 * MIN;
const IMAGE_MAX_BYTES = 15 * 1024 * 1024;
/** A book added this recently is announced as a new arrival in the next free-able slot. */
const NEW_ARRIVAL_MS = 3 * DAY;
const MAX_PROMOTIONS_PER_RUN = 3;
/** A slot closer than this keeps its book (Instagram may already be preparing it). */
const PROMOTE_MIN_LEAD_MS = HOUR;
/** A book published on one platform this recently, but not on the other, is sent there too. */
const ORPHAN_WINDOW_MS = 30 * DAY;
/** Evening digest of non-urgent messages, Algeria time (the owner works 7:00–19:00). */
const DIGEST_TIME = '19:30';
const MAX_DIGEST_ITEMS = 30;

export const REQUIRED_SCOPES: Record<Platform, string[]> = {
  facebook: ['pages_manage_posts'],
  instagram: ['instagram_content_publish'],
};

export interface TickReport {
  ran: boolean;
  dryRun: boolean;
  planned: number;
  /** New arrivals moved to the front of the queue. */
  promoted: number;
  approved: number;
  scheduled: number;
  published: number;
  failed: number;
  skipped: number;
  paused: Platform[];
  notes: string[];
}

/** A problem with this one book (no picture, unreadable picture…). */
export class ItemError extends Error {}
/** A setup problem a person must fix (R2 missing…). */
export class SetupError extends Error {}

interface Ctx {
  now: Date;
  storeId: string;
  storeName: string;
  settings: SocialSettings;
  channels: Map<Platform, SocialChannel>;
  token: string | null;
  pageToken?: string | null;
  shortfall: Set<Platform>;
  report: TickReport;
}

const postBookSelect = {
  id: true,
  title: true,
  description: true,
  notes: true,
  year: true,
  price: true,
  // Whether the price may be shown — the same rule as the storefront.
  priceVisibility: true,
  store: { select: { showPrices: true, whatsappNumber: true } },
  imageUrl: true,
  categoryId: true,
  category: { select: { name: true } },
  inventory: { select: { status: true } },
  authors: { select: { author: { select: { name: true } } }, orderBy: { position: 'asc' } },
  publishers: { select: { publisher: { select: { name: true } } }, orderBy: { position: 'asc' } },
} satisfies Prisma.BookSelect;

export type PostBook = Prisma.BookGetPayload<{ select: typeof postBookSelect }>;

type PostWithBook = SocialPost & { book: { title: string; imageUrl: string | null } };

@Injectable()
export class SocialAutopostService {
  private readonly logger = new Logger('SocialAutopost');
  readonly meta: MetaApi;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreResolver,
    private readonly storage: StorageService,
    private readonly notifier: SocialNotifier,
  ) {
    this.meta =
      process.env.SOCIAL_DRY_RUN?.trim() === 'true'
        ? new DryRunMetaApi((m) => this.logger.log(m))
        : new MetaGraphClient();
  }

  // ════════════════════════════════════════════════════════════
  // The run
  // ════════════════════════════════════════════════════════════

  async tick(now = new Date()): Promise<TickReport> {
    const store = await this.stores.getStore();
    const settings = await this.ensureSettings(store.id);

    const lease = await this.prisma.socialSettings.updateMany({
      where: { id: settings.id, OR: [{ tickLockedUntil: null }, { tickLockedUntil: { lt: now } }] },
      data: { tickLockedUntil: new Date(now.getTime() + LEASE_MS) },
    });
    if (!lease.count) {
      return { ...emptyReport(this.meta.dryRun), ran: false, notes: ['Another run is in progress'] };
    }

    try {
      const ctx = await this.context(store.id, now);
      // Queued posts follow their book first: today's price and stock; a book
      // that can no longer be posted frees its slot for the planner below.
      await this.refreshQueue(ctx);
      // New arrivals first, so the planner does not park them two weeks out.
      await this.promoteNewArrivals(ctx);
      // Facebook and Instagram carry the same book in each slot pair: posts
      // off the schedule or out of step with their partner make room here.
      await this.realignQueue(ctx);
      await this.plan(ctx);
      await this.autoApprove(ctx);
      if (ctx.settings.pageId) await this.checkToken(ctx);
      for (const platform of PLATFORMS) {
        if (!this.running(ctx, platform)) continue;
        try {
          if (platform === 'facebook') await this.runFacebook(ctx);
          else await this.runInstagram(ctx);
        } catch (err) {
          // One channel's trouble must not stop the other.
          this.logger.error(`${platform} run failed`, err instanceof Error ? err.stack : String(err));
          ctx.report.notes.push(`${platform}: ${errorText(err)}`);
        }
      }
      await this.expireMissed(ctx);
      await this.checkHealth(ctx);
      await this.sendDigest(ctx);
      await this.notifier.heartbeat('tick');
      return ctx.report;
    } catch (err) {
      await this.notifier.heartbeat('tick', true);
      throw err;
    } finally {
      await this.prisma.socialSettings.update({
        where: { id: settings.id },
        data: { tickLockedUntil: null, lastTickAt: now },
      });
    }
  }

  // ════════════════════════════════════════════════════════════
  // Setup helpers (also used by the admin service)
  // ════════════════════════════════════════════════════════════

  async ensureSettings(storeId: string): Promise<SocialSettings> {
    const settings = await this.prisma.socialSettings.upsert({
      where: { storeId },
      create: { storeId },
      update: {},
    });
    for (const platform of PLATFORMS) {
      await this.prisma.socialChannel.upsert({
        where: { storeId_platform: { storeId, platform } },
        create: { storeId, platform },
        update: {},
      });
    }
    return settings;
  }

  private async context(storeId: string, now: Date): Promise<Ctx> {
    const [settings, channels, store] = await Promise.all([
      this.prisma.socialSettings.findUniqueOrThrow({ where: { storeId } }),
      this.prisma.socialChannel.findMany({ where: { storeId } }),
      this.prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { name: true } }),
    ]);
    return {
      now,
      storeId,
      storeName: store.name,
      settings,
      channels: new Map(channels.map((c) => [c.platform as Platform, c])),
      token: decryptToken(settings.tokenEncrypted),
      shortfall: new Set(),
      report: emptyReport(this.meta.dryRun),
    };
  }

  private running(ctx: Ctx, platform: Platform): boolean {
    const ch = ctx.channels.get(platform);
    if (!ch?.enabled || ch.pausedReason) return false;
    if (ch.blockedUntil && ch.blockedUntil > ctx.now) return false;
    if (!ctx.token || !ctx.settings.pageId) return false;
    return platform === 'facebook' || Boolean(ctx.settings.igUserId);
  }

  // ════════════════════════════════════════════════════════════
  // 1. Planning
  // ════════════════════════════════════════════════════════════

  /** Both platforms on: one book per slot pair. Otherwise each platform alone. */
  private pairing(ctx: Ctx): boolean {
    return PLATFORMS.every((p) => ctx.channels.get(p)?.enabled);
  }

  private async plan(ctx: Ctx): Promise<void> {
    if (this.pairing(ctx)) return this.planPaired(ctx);
    const cal = calendarOrDefault(ctx.settings.calendar);
    const today = algeriaDate(ctx.now);

    for (const platform of PLATFORMS) {
      if (!ctx.channels.get(platform)?.enabled) continue;

      const slots = slotsBetween(today, PLAN_DAYS + 1, platform, cal).filter(
        (s) => s.at.getTime() - ctx.now.getTime() >= PLAN_MIN_LEAD_MS,
      );
      if (!slots.length) continue;

      const taken = await this.prisma.socialPost.findMany({
        where: { storeId: ctx.storeId, platform, scheduledAt: { gte: slots[0].at, lte: slots[slots.length - 1].at } },
        select: { scheduledAt: true },
      });
      const takenAt = new Set(taken.map((t) => t.scheduledAt.getTime()));
      const free = slots.filter((s) => !takenAt.has(s.at.getTime()));
      if (!free.length) continue;

      const previous = await this.prisma.socialPost.findFirst({
        where: { storeId: ctx.storeId, platform, scheduledAt: { lt: free[0].at } },
        orderBy: { scheduledAt: 'desc' },
        select: { book: { select: { categoryId: true } } },
      });
      const picks = await this.pickCandidates(ctx.storeId, platform, free.length, ctx.now, previous?.book.categoryId ?? null);
      if (picks.length < free.length) ctx.shortfall.add(platform);
      if (!picks.length) continue;

      const books = await this.loadBooks(picks.map((p) => p.id));
      for (let i = 0; i < picks.length; i++) {
        const book = books.get(picks[i].id);
        if (!book) continue;
        const created = await this.createPost(ctx.storeId, ctx.storeName, ctx.settings, platform, free[i].at, book, ctx.now);
        if (created) ctx.report.planned++;
      }
    }
  }

  /**
   * Fills every free slot pair of the next 14 days with ONE book for both
   * platforms. When one side of a pair is already taken, the free side gets
   * the same book if it may go there. Books published on one platform only
   * (the other was down, or planned before pairing) are sent to the other
   * platform first. A book that cannot go on both is used on one side only.
   */
  private async planPaired(ctx: Ctx): Promise<void> {
    const cal = calendarOrDefault(ctx.settings.calendar);
    const lead = ctx.now.getTime() + PLAN_MIN_LEAD_MS;
    const pairs = pairsBetween(algeriaDate(ctx.now), PLAN_DAYS + 1, cal).filter(
      (p) => p.facebook.at.getTime() >= lead || p.instagram.at.getTime() >= lead,
    );
    if (!pairs.length) return;

    const first = Math.min(pairs[0].facebook.at.getTime(), pairs[0].instagram.at.getTime());
    const last = pairs[pairs.length - 1];
    const taken = await this.prisma.socialPost.findMany({
      where: {
        storeId: ctx.storeId,
        scheduledAt: { gte: new Date(first), lte: new Date(Math.max(last.facebook.at.getTime(), last.instagram.at.getTime())) },
      },
      select: { platform: true, scheduledAt: true, bookId: true },
    });
    const takenBook = new Map(taken.map((t) => [`${t.platform}@${t.scheduledAt.getTime()}`, t.bookId]));
    const open = (platform: Platform, at: Date) =>
      at.getTime() >= lead && !takenBook.has(`${platform}@${at.getTime()}`);
    if (!pairs.some((p) => open('facebook', p.facebook.at) || open('instagram', p.instagram.at))) return;

    const [fbFresh, igFresh, fbAll, igAll, previous] = await Promise.all([
      this.candidatePool(ctx.storeId, 'facebook', ctx.now),
      this.candidatePool(ctx.storeId, 'instagram', ctx.now),
      this.candidatePool(ctx.storeId, 'facebook', ctx.now, [], [], MIN_REPOST_MS),
      this.candidatePool(ctx.storeId, 'instagram', ctx.now, [], [], MIN_REPOST_MS),
      this.prisma.socialPost.findFirst({
        where: { storeId: ctx.storeId, platform: 'facebook', scheduledAt: { lt: new Date(first) } },
        orderBy: { scheduledAt: 'desc' },
        select: { book: { select: { categoryId: true } } },
      }),
    ]);
    // Books that have not been posted for 120 days first, then — only when
    // those run out — books last posted over 30 days ago.
    const fbFreshIds = new Set(fbFresh.map((c) => c.id));
    const igFreshIds = new Set(igFresh.map((c) => c.id));
    const fbPool = [...fbFresh, ...fbAll.filter((c) => !fbFreshIds.has(c.id))];
    const igPool = [...igFresh, ...igAll.filter((c) => !igFreshIds.has(c.id))];
    const pool: Record<Platform, Set<string>> = {
      facebook: new Set(fbPool.map((c) => c.id)),
      instagram: new Set(igPool.map((c) => c.id)),
    };
    const used: Record<Platform, Set<string>> = { facebook: new Set(), instagram: new Set() };
    const canUse = (platform: Platform, id: string | undefined): id is string =>
      !!id && pool[platform].has(id) && !used[platform].has(id);
    const prevCategory = previous?.book.categoryId ?? null;
    const ordered = (fresh: Candidate[], again: Candidate[]) => [
      ...pickBooks(fresh, fresh.length, ctx.now, Math.random, prevCategory),
      ...pickBooks(again, again.length, ctx.now, Math.random, null),
    ];
    const bothFresh = fbFresh.filter((c) => igFreshIds.has(c.id));
    const bothFreshIds = new Set(bothFresh.map((c) => c.id));
    const order: Record<'both' | Platform, Candidate[]> = {
      both: ordered(bothFresh, fbPool.filter((c) => pool.instagram.has(c.id) && !bothFreshIds.has(c.id))),
      facebook: ordered(fbFresh, fbPool.filter((c) => !fbFreshIds.has(c.id))),
      instagram: ordered(igFresh, igPool.filter((c) => !igFreshIds.has(c.id))),
    };
    const orphans = await this.orphans(ctx, pool);
    const takeFrom = (list: Candidate[], platforms: Platform[]): string | undefined => {
      const hit = list.find((c) => platforms.every((p) => canUse(p, c.id)));
      return hit?.id;
    };
    const nextOrphan = (platform: Platform): string | undefined => {
      while (orphans[platform].length) {
        const id = orphans[platform].shift()!;
        if (canUse(platform, id)) return id;
      }
      return undefined;
    };

    const plan: { platform: Platform; at: Date; bookId: string }[] = [];
    const assign = (platform: Platform, at: Date, bookId: string | undefined) => {
      if (!bookId) {
        ctx.shortfall.add(platform);
        return;
      }
      used[platform].add(bookId);
      plan.push({ platform, at, bookId });
    };

    for (const pair of pairs) {
      const fbOpen = open('facebook', pair.facebook.at);
      const igOpen = open('instagram', pair.instagram.at);
      if (fbOpen && igOpen) {
        let fb = nextOrphan('facebook');
        let ig = nextOrphan('instagram');
        if (!fb && !ig) {
          const both = takeFrom(order.both, PLATFORMS);
          fb = both;
          ig = both;
        }
        fb ??= takeFrom(order.facebook, ['facebook']);
        ig ??= takeFrom(order.instagram, ['instagram']);
        assign('facebook', pair.facebook.at, fb);
        assign('instagram', pair.instagram.at, ig);
      } else if (fbOpen) {
        const partner = takenBook.get(`instagram@${pair.instagram.at.getTime()}`);
        assign('facebook', pair.facebook.at, canUse('facebook', partner) ? partner : nextOrphan('facebook') ?? takeFrom(order.facebook, ['facebook']));
      } else if (igOpen) {
        const partner = takenBook.get(`facebook@${pair.facebook.at.getTime()}`);
        assign('instagram', pair.instagram.at, canUse('instagram', partner) ? partner : nextOrphan('instagram') ?? takeFrom(order.instagram, ['instagram']));
      }
    }
    if (!plan.length) return;

    const books = await this.loadBooks([...new Set(plan.map((p) => p.bookId))]);
    for (const item of plan) {
      const book = books.get(item.bookId);
      if (!book) continue;
      const created = await this.createPost(ctx.storeId, ctx.storeName, ctx.settings, item.platform, item.at, book, ctx.now);
      if (created) ctx.report.planned++;
    }
  }

  /**
   * Books published on one platform in the last 30 days that never went to
   * the other one, oldest first — they are owed to that platform. Only books
   * that may be posted there now (`pool`) count.
   */
  private async orphans(ctx: Ctx, pool: Record<Platform, Set<string>>): Promise<Record<Platform, string[]>> {
    const published = await this.prisma.socialPost.findMany({
      where: {
        storeId: ctx.storeId,
        status: 'published',
        publishedAt: { gte: new Date(ctx.now.getTime() - ORPHAN_WINDOW_MS) },
      },
      orderBy: { publishedAt: 'asc' },
      select: { bookId: true, platform: true },
    });
    const out: Record<Platform, string[]> = { facebook: [], instagram: [] };
    for (const p of published) {
      const other: Platform = p.platform === 'facebook' ? 'instagram' : 'facebook';
      // The pool already leaves out books posted or queued on `other`.
      if (pool[other].has(p.bookId) && !out[other].includes(p.bookId)) out[other].push(p.bookId);
    }
    return out;
  }

  /**
   * Keeps the queue on the schedule and in pairs. Not-yet-sent posts more
   * than an hour away are removed when their time is no longer a slot (the
   * schedule changed), and an Instagram post whose Facebook partner carries
   * another book is removed when that book may go to Instagram — the
   * planner then gives the slot the partner's book. Facebook posts already
   * in Meta's scheduler are taken back first; a post being prepared,
   * retried or hand-written by the owner is never touched.
   */
  private async realignQueue(ctx: Ctx): Promise<void> {
    if (!this.pairing(ctx)) return;
    const cal = calendarOrDefault(ctx.settings.calendar);
    const key = (platform: string, at: Date) => `${platform}@${at.getTime()}`;
    const partnerOf = new Map<string, string>();
    for (const p of pairsBetween(algeriaDate(ctx.now), PLAN_DAYS + 3, cal)) {
      partnerOf.set(key('facebook', p.facebook.at), key('instagram', p.instagram.at));
      partnerOf.set(key('instagram', p.instagram.at), key('facebook', p.facebook.at));
    }

    const future = await this.prisma.socialPost.findMany({
      where: {
        storeId: ctx.storeId,
        scheduledAt: { gte: new Date(ctx.now.getTime() + PROMOTE_MIN_LEAD_MS) },
        status: { in: ['draft', 'approved', 'scheduled'] },
      },
    });
    if (!future.length) return;
    const byKey = new Map(future.map((p) => [key(p.platform, p.scheduledAt), p]));
    const movable = (p: SocialPost) => p.attempts === 0 && !p.containerId && !p.captionEdited;

    const remove: SocialPost[] = future.filter((p) => movable(p) && !partnerOf.has(key(p.platform, p.scheduledAt)));
    const outOfStep = future.filter((p) => {
      if (p.platform !== 'instagram' || !movable(p) || remove.includes(p)) return false;
      const partner = byKey.get(partnerOf.get(key(p.platform, p.scheduledAt)) ?? '');
      return !!partner && !remove.includes(partner) && partner.bookId !== p.bookId;
    });
    if (outOfStep.length) {
      const igPool = new Set(
        (await this.candidatePool(ctx.storeId, 'instagram', ctx.now, [], outOfStep.map((p) => p.id), MIN_REPOST_MS)).map((c) => c.id),
      );
      for (const p of outOfStep) {
        const partner = byKey.get(partnerOf.get(key(p.platform, p.scheduledAt))!)!;
        if (igPool.has(partner.bookId)) remove.push(p);
      }
    }
    if (!remove.length) return;

    let removed = 0;
    for (const post of remove) {
      if (post.status === 'scheduled' && post.remoteId) {
        if (!this.running(ctx, 'facebook')) continue;
        const pageToken = await this.facebookPageToken(ctx);
        if (!pageToken) continue;
        try {
          await this.meta.deletePost(pageToken, post.remoteId);
        } catch (err) {
          if (!(err instanceof GraphApiError && err.info.code === 100)) {
            ctx.report.notes.push(`facebook: could not take back a scheduled post to realign it (${errorText(err)})`);
            continue;
          }
        }
      }
      await this.prisma.socialPost.delete({ where: { id: post.id } });
      removed++;
    }
    if (removed) ctx.report.notes.push(`realigned ${removed} queued post(s) with the schedule / their pair`);
  }

  /**
   * Until a post goes out it follows its book: the caption is rebuilt from
   * today's price, stock and description (and the owner's hashtags) unless
   * the owner wrote it by hand, and a book that can no longer be posted — its
   * price removed, sold out, cover gone — leaves the queue so the planner
   * fills the slot again. Facebook posts already in Meta's scheduler are taken
   * back first. Posts mid-retry are left alone (a retry looks its post up on
   * Facebook by the caption).
   */
  private async refreshQueue(ctx: Ctx): Promise<void> {
    const posts = await this.prisma.socialPost.findMany({
      where: {
        storeId: ctx.storeId,
        scheduledAt: { gt: ctx.now },
        attempts: 0,
        OR: [{ status: { in: ['draft', 'approved'] } }, { status: 'scheduled', platform: 'facebook' }],
      },
    });
    if (!posts.length) return;
    const bookIds = [...new Set(posts.map((p) => p.bookId))];
    const [books, stillEligible] = await Promise.all([
      this.loadBooks(bookIds),
      this.prisma.book.findMany({
        where: { AND: [this.eligibleWhere(ctx.storeId), { id: { in: bookIds } }] },
        select: { id: true },
      }),
    ]);
    const eligible = new Set(stillEligible.map((b) => b.id));

    for (const post of posts) {
      const platform = post.platform as Platform;
      const book = books.get(post.bookId);
      const keep = !!book && eligible.has(post.bookId);
      const caption =
        book && keep && !post.captionEdited
          ? this.captionFor(ctx.storeName, book, platform, post.scheduledAt, {
              newArrival: post.newArrival,
              tags: ctx.settings.hashtags,
            })
          : post.caption;
      if (keep && caption === post.caption) continue;

      if (post.status === 'scheduled' && post.remoteId) {
        if (!this.running(ctx, 'facebook')) continue;
        const pageToken = await this.facebookPageToken(ctx);
        if (!pageToken) continue;
        try {
          await this.meta.deletePost(pageToken, post.remoteId);
        } catch (err) {
          if (!(err instanceof GraphApiError && err.info.code === 100)) {
            ctx.report.notes.push(`facebook: could not take back a scheduled post to update it (${errorText(err)})`);
            continue;
          }
        }
      }

      if (!keep) {
        await this.prisma.socialPost.delete({ where: { id: post.id } });
        ctx.report.notes.push(`${platform}: «${book?.title ?? post.bookId}» left the queue (no price, out of stock or no cover)`);
        continue;
      }
      await this.prisma.socialPost.update({
        where: { id: post.id },
        data: { caption, ...(post.status === 'scheduled' ? { status: 'approved', remoteId: null } : {}) },
      });
    }
  }

  /** Books eligible for a new post on this platform, best first. */
  async pickCandidates(storeId: string, platform: Platform, count: number, now: Date, previousCategory: string | null, exclude: string[] = []) {
    const pool = await this.candidatePool(storeId, platform, now, exclude);
    return pickBooks(pool, count, now, Math.random, previousCategory);
  }

  /**
   * Every book that may get a new post on this platform now (unordered).
   * `ignorePostIds`: queued posts to treat as already gone.
   */
  async candidatePool(
    storeId: string,
    platform: Platform,
    now: Date,
    exclude: string[] = [],
    ignorePostIds: string[] = [],
    minGapMs = REPOST_AFTER_MS,
  ): Promise<Candidate[]> {
    const [recent, skips] = await Promise.all([
      // A book that went out (or is queued) is not posted again for a while.
      // One that never went out — its slot was missed — may come back; one
      // the owner deleted from Facebook may not.
      this.prisma.socialPost.findMany({
        where: {
          storeId,
          platform,
          scheduledAt: { gte: new Date(now.getTime() - minGapMs) },
          OR: [{ status: { not: 'skipped' } }, { error: DELETED_ON_FACEBOOK }],
          ...(ignorePostIds.length ? { id: { notIn: ignorePostIds } } : {}),
        },
        select: { bookId: true },
        distinct: ['bookId'],
      }),
      // Books the owner skipped from the queue, for a while.
      this.prisma.socialSkip.findMany({ where: { storeId, platform, until: { gt: now } }, select: { bookId: true } }),
    ]);
    const excluded = [...new Set([...recent.map((r) => r.bookId), ...skips.map((r) => r.bookId), ...exclude])];
    const base: Prisma.BookWhereInput = {
      ...this.eligibleWhere(storeId),
      ...(excluded.length ? { id: { notIn: excluded } } : {}),
    };
    const select = { id: true, categoryId: true, createdAt: true } as const;
    const [described, plain] = await Promise.all([
      this.prisma.book.findMany({ where: { AND: [base, { description: { not: null } }, { NOT: { description: '' } }] }, select }),
      this.prisma.book.findMany({ where: { AND: [base, { OR: [{ description: null }, { description: '' }] }] }, select }),
    ]);
    return [...described.map((b) => ({ ...b, hasDescription: true })), ...plain.map((b) => ({ ...b, hasDescription: false }))];
  }

  /**
   * Books that may be posted at all: a price, a public https cover (Meta
   * fetches the picture itself) and something a customer can get — available or rare,
   * or no stock status recorded (the web Quick-Add leaves it off by default).
   * Never "on request", never a counted stock of zero.
   */
  private eligibleWhere(storeId: string): Prisma.BookWhereInput {
    return {
      storeId,
      imageUrl: this.meta.dryRun ? { not: null } : { startsWith: 'https://' },
      AND: [
        {
          OR: [
            { inventory: { is: null } },
            {
              inventory: {
                is: { status: { in: ['available', 'rare'] }, OR: [{ stock: null }, { stock: { gt: 0 } }] },
              },
            },
          ],
        },
        {
          // A shown price must exist: a post reading "no price" brings
          // questions instead of orders. A hidden price is not needed —
          // the post says «السعر عند الطلب» like the storefront.
          OR: [
            { price: { gt: 0 } },
            { priceVisibility: 'hide' },
            { priceVisibility: 'inherit', store: { showPrices: false } },
          ],
        },
      ],
    };
  }

  // ════════════════════════════════════════════════════════════
  // 1b. New arrivals jump the queue
  // ════════════════════════════════════════════════════════════

  /**
   * A book added in the last few days has not waited two weeks for a free
   * slot: it takes the next upcoming slot of a book that is not new (that
   * book goes back to the pool) and is announced as «وصل حديثاً».
   * Facebook posts already in Meta's scheduler are taken back first.
   */
  private async promoteNewArrivals(ctx: Ctx): Promise<void> {
    const since = new Date(ctx.now.getTime() - NEW_ARRIVAL_MS);
    for (const platform of PLATFORMS) {
      if (!ctx.channels.get(platform)?.enabled) continue;

      const already = await this.prisma.socialPost.findMany({
        where: { storeId: ctx.storeId, platform, book: { createdAt: { gte: since } } },
        select: { bookId: true },
        distinct: ['bookId'],
      });
      const fresh = await this.prisma.book.findMany({
        where: {
          AND: [
            this.eligibleWhere(ctx.storeId),
            { createdAt: { gte: since, lte: ctx.now } },
            ...(already.length ? [{ id: { notIn: already.map((a) => a.bookId) } }] : []),
          ],
        },
        select: postBookSelect,
        orderBy: { createdAt: 'asc' },
        take: MAX_PROMOTIONS_PER_RUN,
      });
      if (!fresh.length) continue;

      const canTakeBack = platform === 'facebook' && this.running(ctx, 'facebook');
      for (const book of fresh) {
        const target = await this.prisma.socialPost.findFirst({
          where: {
            storeId: ctx.storeId,
            platform,
            status: { in: canTakeBack ? ['draft', 'approved', 'scheduled'] : ['draft', 'approved'] },
            scheduledAt: { gte: new Date(ctx.now.getTime() + PROMOTE_MIN_LEAD_MS) },
            book: { createdAt: { lt: since } },
          },
          orderBy: { scheduledAt: 'asc' },
        });
        if (!target) break;

        if (target.status === 'scheduled' && target.remoteId) {
          const pageToken = await this.facebookPageToken(ctx);
          if (!pageToken) break;
          try {
            await this.meta.deletePost(pageToken, target.remoteId);
          } catch (err) {
            if (!(err instanceof GraphApiError && err.info.code === 100)) {
              ctx.report.notes.push(`facebook: could not take back a scheduled post for a new arrival (${errorText(err)})`);
              break;
            }
          }
        }

        await this.prisma.socialPost.update({
          where: { id: target.id },
          data: {
            bookId: book.id,
            caption: this.captionFor(ctx.storeName, book, platform, target.scheduledAt, {
              newArrival: true,
              tags: ctx.settings.hashtags,
            }),
            captionEdited: false,
            newArrival: true,
            imageUrl: platform === 'facebook' ? book.imageUrl : null,
            status: target.status === 'draft' ? 'draft' : 'approved',
            remoteId: null,
            containerId: null,
            attempts: 0,
            nextAttemptAt: null,
            error: null,
          },
        });
        ctx.report.promoted++;
      }
    }
  }

  async loadBooks(ids: string[]): Promise<Map<string, PostBook>> {
    const rows = await this.prisma.book.findMany({ where: { id: { in: ids } }, select: postBookSelect });
    return new Map(rows.map((b) => [b.id, b]));
  }

  captionFor(
    storeName: string,
    book: PostBook,
    platform: Platform,
    at: Date,
    opts: { newArrival?: boolean; tags?: string[] } = {},
  ): string {
    const link = siteBase(process.env.STOREFRONT_URL);
    const priceShown = priceVisible({ showPrices: book.store?.showPrices ?? true }, book.priceVisibility);
    const meta = buildSocialMetadata(
      {
        title: book.title,
        description: book.description,
        notes: book.notes,
        year: book.year,
        price: priceShown ? book.price : null,
        category: book.category,
        authors: book.authors.map((a) => a.author),
        publishers: book.publishers.map((p) => p.publisher),
        inventory: book.inventory,
      },
      { storeName, link: null, images: [], missingImages: 0 },
    );
    return buildCaption(meta, {
      platform,
      whatsapp: book.store?.whatsappNumber || process.env.WHATSAPP_NUMBER,
      bookLink: link && /^https?:\/\//.test(link) ? `${link}/books/${book.id}` : null,
      seed: `${book.id}:${at.toISOString()}`,
      newArrival: opts.newArrival,
      ownTags: opts.tags,
      priceOnRequest: !priceShown,
    });
  }

  /** Draft for one slot. Returns false when the slot was taken meanwhile. */
  async createPost(
    storeId: string,
    storeName: string,
    settings: SocialSettings,
    platform: Platform,
    at: Date,
    book: PostBook,
    now: Date,
  ): Promise<boolean> {
    const autoApproveAt = new Date(
      Math.min(now.getTime() + settings.autoApproveHours * HOUR, at.getTime() - 30 * MIN),
    );
    try {
      await this.prisma.socialPost.create({
        data: {
          storeId,
          platform,
          bookId: book.id,
          scheduledAt: at,
          status: autoApproveAt <= now ? 'approved' : 'draft',
          autoApproveAt,
          caption: this.captionFor(storeName, book, platform, at, { tags: settings.hashtags }),
          imageUrl: platform === 'facebook' ? book.imageUrl : null,
        },
      });
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
      throw err;
    }
  }

  // ════════════════════════════════════════════════════════════
  // 2. Approval
  // ════════════════════════════════════════════════════════════

  private async autoApprove(ctx: Ctx): Promise<void> {
    const r = await this.prisma.socialPost.updateMany({
      where: { storeId: ctx.storeId, status: 'draft', autoApproveAt: { lte: ctx.now } },
      data: { status: 'approved' },
    });
    ctx.report.approved += r.count;
  }

  // ════════════════════════════════════════════════════════════
  // 3. Token health
  // ════════════════════════════════════════════════════════════

  private async checkToken(ctx: Ctx): Promise<void> {
    const { settings, now } = ctx;
    if (settings.tokenCheckedAt && now.getTime() - settings.tokenCheckedAt.getTime() < TOKEN_CHECK_MS) return;

    if (!ctx.token) {
      await this.pauseAll(ctx, 'تعذّرت قراءة رمز الوصول المحفوظ (ربما تغيّر مفتاح التشفير SOCIAL_TOKEN_KEY). الصق رمز الوصول من جديد في لوحة التحكم.');
      return;
    }

    let expiresAt = settings.tokenExpiresAt;
    try {
      const info = await this.meta.inspectToken(ctx.token);
      if (!info.valid) {
        await this.pauseAll(ctx, ownerFix({ httpStatus: 400, code: 190, message: 'invalid token' }, 'facebook'));
        return;
      }
      expiresAt = info.expiresAt;
      for (const platform of PLATFORMS) {
        if (!ctx.channels.get(platform)?.enabled || !info.scopes.length) continue;
        const missing = REQUIRED_SCOPES[platform].filter((s) => !info.scopes.includes(s));
        if (missing.length) {
          await this.pauseChannel(
            ctx,
            platform,
            `رمز الوصول لا يملك الصلاحية ${missing.join('، ')}. أنشئ رمزاً جديداً مع هذه الصلاحية من إعدادات الأعمال والصقه في لوحة التحكم.`,
          );
        }
      }
    } catch (err) {
      if (err instanceof GraphApiError && err.cls === 'account') {
        await this.pauseAll(ctx, ownerFix(err.info, 'facebook'));
        return;
      }
      // debug_token is not always open to the token itself: prove the token
      // still works by reading the Page instead.
      try {
        await this.meta.getPage(ctx.token, settings.pageId!);
      } catch (inner) {
        if (inner instanceof GraphApiError && inner.cls === 'account') {
          await this.pauseAll(ctx, ownerFix(inner.info, 'facebook'));
        }
        return; // Meta unreachable — check again next run.
      }
    }

    // Renew an expiring token while it still works.
    if (expiresAt && expiresAt.getTime() - now.getTime() < 30 * DAY) {
      const renewed = await this.meta.exchangeToken(ctx.token).catch(() => null);
      if (renewed) {
        ctx.token = renewed.token;
        expiresAt = renewed.expiresAt;
        await this.prisma.socialSettings.update({
          where: { id: settings.id },
          data: { tokenEncrypted: encryptToken(renewed.token) },
        });
        ctx.report.notes.push('Meta token renewed');
      } else if (expiresAt.getTime() - now.getTime() < 14 * DAY) {
        await this.alert(
          ctx,
          'token-expiry',
          `⏳ رمز الوصول إلى ميتا ينتهي يوم ${algeriaDate(expiresAt)}. أنشئ رمزاً جديداً من إعدادات الأعمال (System User → Generate token) والصقه في لوحة التحكم قبل هذا التاريخ.`,
          expiresAt.getTime() - now.getTime() < 3 * DAY,
        );
      }
    }

    ctx.settings = await this.prisma.socialSettings.update({
      where: { id: settings.id },
      data: { tokenCheckedAt: now, tokenExpiresAt: expiresAt },
    });
  }

  // ════════════════════════════════════════════════════════════
  // 4. Facebook
  // ════════════════════════════════════════════════════════════

  private async facebookPageToken(ctx: Ctx): Promise<string | null> {
    if (ctx.pageToken !== undefined) return ctx.pageToken;
    try {
      const page = await this.meta.getPage(ctx.token!, ctx.settings.pageId!);
      ctx.pageToken = page.accessToken ?? null;
      if (!ctx.pageToken) {
        await this.pauseChannel(ctx, 'facebook', ownerFix({ httpStatus: 403, code: 200, message: 'no page access' }, 'facebook'));
      }
    } catch (err) {
      ctx.pageToken = null;
      if (err instanceof GraphApiError && err.cls === 'account') await this.pauseChannel(ctx, 'facebook', ownerFix(err.info, 'facebook'));
      else ctx.report.notes.push(`facebook: page unreachable (${errorText(err)})`);
    }
    return ctx.pageToken;
  }

  private async runFacebook(ctx: Ctx): Promise<void> {
    const pageToken = await this.facebookPageToken(ctx);
    if (!pageToken) return;
    const pageId = ctx.settings.pageId!;
    const { now, storeId } = ctx;

    // a) Posts interrupted mid-call by a restart: did Meta get them?
    const stuck = await this.prisma.socialPost.findMany({
      where: { storeId, platform: 'facebook', status: 'publishing', updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } },
    });
    for (const post of stuck) {
      const found = await this.meta.findPostByCaption(pageToken, pageId, post.caption).catch(() => undefined);
      if (found === undefined) continue; // Meta unreachable; look again next run.
      await this.prisma.socialPost.update({
        where: { id: post.id },
        data: found
          ? post.scheduledAt > now
            ? { status: 'scheduled', remoteId: found }
            : { status: 'published', remoteId: found, publishedAt: post.scheduledAt }
          : { status: 'approved', attempts: { increment: 1 } },
      });
    }

    // b) Hand upcoming posts to Meta's scheduler; publish any that are due now.
    const due = await this.prisma.socialPost.findMany({
      where: {
        storeId,
        platform: 'facebook',
        status: 'approved',
        scheduledAt: { gte: new Date(now.getTime() - LATE_LIMIT_MS), lte: new Date(now.getTime() + FB_AHEAD_MS) },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      include: { book: { select: { title: true, imageUrl: true } } },
      orderBy: { scheduledAt: 'asc' },
      take: 30,
    });
    for (const post of due) {
      if (!this.running(ctx, 'facebook')) break;
      if (!(await this.claim(post.id, 'approved'))) continue;
      try {
        const image = post.book.imageUrl ?? post.imageUrl;
        if (!image) throw new ItemError('الكتاب لم يعد له غلاف');
        // A previous attempt failed in an uncertain way: it may have gone through.
        let remoteId = post.attempts > 0 ? await this.meta.findPostByCaption(pageToken, pageId, post.caption) : null;
        const when = post.scheduledAt.getTime() - now.getTime() >= FB_MIN_LEAD_MS ? post.scheduledAt : null;
        if (!remoteId) remoteId = await this.meta.postPhoto(pageToken, pageId, image, post.caption, when);

        if (when) {
          await this.prisma.socialPost.update({
            where: { id: post.id },
            data: { status: 'scheduled', remoteId, imageUrl: image, error: null, nextAttemptAt: null },
          });
          ctx.report.scheduled++;
        } else {
          await this.markPublished(ctx, post, 'facebook', { remoteId, imageUrl: image });
        }
      } catch (err) {
        await this.handleFailure(ctx, post, 'facebook', err, 'approved');
      }
    }

    // c) Confirm Meta really published what it was given.
    const handed = await this.prisma.socialPost.findMany({
      where: { storeId, platform: 'facebook', status: 'scheduled', scheduledAt: { lte: new Date(now.getTime() - 10 * MIN) } },
      include: { book: { select: { title: true, imageUrl: true } } },
      take: 30,
    });
    for (const post of handed) {
      try {
        const state = await this.meta.getPostState(pageToken, post.remoteId!);
        if (state.published) {
          await this.markPublished(ctx, post, 'facebook', { permalink: state.permalink, publishedAt: post.scheduledAt });
        } else if (now.getTime() - post.scheduledAt.getTime() > 2 * HOUR) {
          await this.prisma.socialPost.update({
            where: { id: post.id },
            data: { status: 'failed', error: 'فيسبوك لم ينشر المنشور المجدول في موعده' },
          });
          ctx.report.failed++;
          await this.alert(ctx, `fb-not-published:${post.id}`, `⚠️ فيسبوك لم ينشر «${post.book.title}» في موعده رغم جدولته. تحقق من الصفحة.`, false);
        }
      } catch (err) {
        if (err instanceof GraphApiError && err.cls === 'account') {
          await this.pauseChannel(ctx, 'facebook', ownerFix(err.info, 'facebook'));
          return;
        }
        if (err instanceof GraphApiError && err.info.code === 100) {
          // Deleted on Facebook by a person — respect it.
          await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: 'skipped', error: DELETED_ON_FACEBOOK } });
          ctx.report.skipped++;
        }
      }
    }
  }

  /** Remove a post from Meta's scheduler (owner skipped or edited it). */
  async unscheduleFacebook(token: string, pageId: string, remoteId: string): Promise<void> {
    const page = await this.meta.getPage(token, pageId);
    if (!page.accessToken) throw new SetupError('No page access');
    try {
      await this.meta.deletePost(page.accessToken, remoteId);
    } catch (err) {
      // Already gone is fine.
      if (!(err instanceof GraphApiError && err.info.code === 100)) throw err;
    }
  }

  // ════════════════════════════════════════════════════════════
  // 5. Instagram
  // ════════════════════════════════════════════════════════════

  private async runInstagram(ctx: Ctx): Promise<void> {
    const token = ctx.token!;
    const igUserId = ctx.settings.igUserId!;
    const { now, storeId } = ctx;
    const notTooLate = new Date(now.getTime() - LATE_LIMIT_MS);

    // a) Interrupted before a container existed: safe to start again.
    await this.prisma.socialPost.updateMany({
      where: {
        storeId,
        platform: 'instagram',
        status: 'publishing',
        containerId: null,
        updatedAt: { lt: new Date(now.getTime() - STUCK_MS) },
      },
      data: { status: 'approved' },
    });

    // b) Prepare the picture and the container shortly before the slot.
    const upcoming = await this.prisma.socialPost.findMany({
      where: {
        storeId,
        platform: 'instagram',
        status: 'approved',
        scheduledAt: { gte: notTooLate, lte: new Date(now.getTime() + IG_PREPARE_LEAD_MS) },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      include: { book: { select: { title: true, imageUrl: true } } },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
    });
    for (const post of upcoming) {
      if (!this.running(ctx, 'instagram')) break;
      if (!(await this.claim(post.id, 'approved'))) continue;
      try {
        const imageUrl = await this.instagramImage(post);
        const containerId = await this.meta.igCreateContainer(token, igUserId, imageUrl, post.caption);
        await this.prisma.socialPost.update({
          where: { id: post.id },
          data: { containerId, imageUrl, error: null, nextAttemptAt: null },
        });
      } catch (err) {
        await this.handleFailure(ctx, post, 'instagram', err, 'approved');
      }
    }

    // c) Publish at the slot. The container's own status tells whether an
    //    earlier, uncertain attempt already published it.
    const ready = await this.prisma.socialPost.findMany({
      where: {
        storeId,
        platform: 'instagram',
        status: 'publishing',
        containerId: { not: null },
        scheduledAt: { gte: notTooLate, lte: now },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      include: { book: { select: { title: true, imageUrl: true } } },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
    });
    for (const post of ready) {
      if (!this.running(ctx, 'instagram')) break;
      try {
        const status = await this.meta.igContainerStatus(token, post.containerId!);
        if (status === 'PUBLISHED') {
          await this.markPublished(ctx, post, 'instagram', {});
        } else if (status === 'FINISHED') {
          const mediaId = await this.meta.igPublish(token, igUserId, post.containerId!);
          const permalink = await this.meta.igPermalink(token, mediaId).catch(() => null);
          await this.markPublished(ctx, post, 'instagram', { remoteId: mediaId, permalink });
        } else if (status === 'IN_PROGRESS') {
          if (now.getTime() - post.updatedAt.getTime() > HOUR) {
            await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: 'approved', containerId: null } });
          }
        } else if (status === 'EXPIRED') {
          await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: 'approved', containerId: null } });
        } else {
          throw new ItemError('إنستغرام لم يستطع معالجة الصورة');
        }
      } catch (err) {
        await this.handleFailure(ctx, post, 'instagram', err, 'publishing');
      }
    }
  }

  /** The 4:5 framed copy of the cover, stored on R2 under an ASCII key. */
  private async instagramImage(post: PostWithBook): Promise<string> {
    const cover = post.book.imageUrl;
    if (!cover) throw new ItemError('الكتاب لم يعد له غلاف');
    const key = instagramImageKey(post.bookId, cover);
    if (post.imageUrl?.endsWith(`/${key}`)) return post.imageUrl;
    if (!this.storage.enabled) {
      if (this.meta.dryRun) return cover;
      throw new SetupError('إنستغرام يحتاج تخزين R2 لرفع الصور (متغيرات R2_* غير مضبوطة).');
    }
    const img = await loadImage(cover, { maxBytes: IMAGE_MAX_BYTES, timeoutMs: 20_000 });
    if (!img) throw new ItemError('تعذّر تحميل صورة الغلاف');
    const framed = await frameForInstagram(img.data);
    return this.storage.upload(key, framed, 'image/jpeg');
  }

  // ════════════════════════════════════════════════════════════
  // Outcomes
  // ════════════════════════════════════════════════════════════

  /** Take a post for this run; false if someone else (or the owner) changed it. */
  private async claim(id: string, from: 'approved'): Promise<boolean> {
    const r = await this.prisma.socialPost.updateMany({ where: { id, status: from }, data: { status: 'publishing' } });
    return r.count === 1;
  }

  private async markPublished(
    ctx: Ctx,
    post: SocialPost,
    platform: Platform,
    data: { remoteId?: string; permalink?: string | null; imageUrl?: string; publishedAt?: Date },
  ): Promise<void> {
    await this.prisma.socialPost.update({
      where: { id: post.id },
      data: {
        status: 'published',
        publishedAt: data.publishedAt ?? ctx.now,
        error: null,
        nextAttemptAt: null,
        ...(data.remoteId ? { remoteId: data.remoteId } : {}),
        ...(data.permalink ? { permalink: data.permalink } : {}),
        ...(data.imageUrl ? { imageUrl: data.imageUrl } : {}),
      },
    });
    const channel = await this.prisma.socialChannel.update({
      where: { storeId_platform: { storeId: ctx.storeId, platform } },
      data: { lastPublishedAt: data.publishedAt ?? ctx.now, consecutiveFailures: 0, lastError: null },
    });
    ctx.channels.set(platform, channel);
    ctx.report.published++;
    await this.notifier.heartbeat('publish');
  }

  private async handleFailure(
    ctx: Ctx,
    post: PostWithBook,
    platform: Platform,
    err: unknown,
    backTo: 'approved' | 'publishing',
  ): Promise<void> {
    const message = errorText(err).slice(0, 500);
    const cls: ErrorClass | 'setup' =
      err instanceof GraphApiError ? err.cls : err instanceof ItemError ? 'bad_item' : err instanceof SetupError ? 'setup' : 'transient';
    this.logger.warn(`${platform} post ${post.id} (${post.book.title}): ${cls} — ${message}`);

    if (cls === 'bad_item') {
      await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: 'failed', error: message } });
      ctx.report.failed++;
      await this.alert(
        ctx,
        `item:${post.id}`,
        `⚠️ تعذّر نشر «${post.book.title}» على ${PLATFORM_NAMES[platform]}: ${message}\nتم تخطيه، والنشر مستمر بالكتاب التالي.`,
        false,
      );
      return;
    }

    if (cls === 'account' || cls === 'setup') {
      // Put the post back as it was; it goes out after "resume" if still in time.
      await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: backTo, error: message } });
      const fix = cls === 'setup' ? message : ownerFix((err as GraphApiError).info, platform);
      await this.pauseChannel(ctx, platform, fix);
      return;
    }

    if (cls === 'throttled') {
      await this.prisma.socialPost.update({ where: { id: post.id }, data: { status: backTo, error: message } });
      const channel = await this.prisma.socialChannel.update({
        where: { storeId_platform: { storeId: ctx.storeId, platform } },
        data: { blockedUntil: new Date(ctx.now.getTime() + THROTTLE_PAUSE_MS), lastError: message },
      });
      ctx.channels.set(platform, channel);
      ctx.report.notes.push(`${platform}: Meta asked to slow down; waiting an hour`);
      return;
    }

    // Transient: retry later, a limited number of times.
    const attempts = post.attempts + 1;
    if (attempts > RETRY_DELAYS_MS.length) {
      await this.prisma.socialPost.update({
        where: { id: post.id },
        data: { status: 'failed', attempts, error: message },
      });
      ctx.report.failed++;
    } else {
      await this.prisma.socialPost.update({
        where: { id: post.id },
        data: {
          status: backTo,
          attempts,
          error: message,
          nextAttemptAt: new Date(ctx.now.getTime() + RETRY_DELAYS_MS[attempts - 1]),
        },
      });
    }
    const channel = await this.prisma.socialChannel.update({
      where: { storeId_platform: { storeId: ctx.storeId, platform } },
      data: { consecutiveFailures: { increment: 1 }, lastError: message },
    });
    ctx.channels.set(platform, channel);
    if (channel.consecutiveFailures >= PAUSE_AFTER_FAILURES) {
      await this.pauseChannel(
        ctx,
        platform,
        `فشل النشر ${channel.consecutiveFailures} مرات متتالية (${message}). تحقق من حساب ${PLATFORM_NAMES[platform]} ثم اضغط "استئناف".`,
      );
    }
  }

  // ════════════════════════════════════════════════════════════
  // 6–7. Housekeeping and alerts
  // ════════════════════════════════════════════════════════════

  private async expireMissed(ctx: Ctx): Promise<void> {
    const cutoff = new Date(ctx.now.getTime() - LATE_LIMIT_MS);
    const skipped = await this.prisma.socialPost.updateMany({
      where: { storeId: ctx.storeId, status: { in: ['draft', 'approved'] }, scheduledAt: { lt: cutoff } },
      data: { status: 'skipped', error: 'فات موعد النشر (القناة متوقفة أو الخادم لم يعمل)' },
    });
    const stale = await this.prisma.socialPost.updateMany({
      where: { storeId: ctx.storeId, status: 'publishing', scheduledAt: { lt: cutoff } },
      data: { status: 'failed', error: 'لم يكتمل النشر في وقته' },
    });
    ctx.report.skipped += skipped.count;
    ctx.report.failed += stale.count;
  }

  private async checkHealth(ctx: Ctx): Promise<void> {
    for (const platform of PLATFORMS) {
      const ch = ctx.channels.get(platform);
      if (!ch?.enabled) continue;
      if (ch.pausedReason) {
        // A daily reminder while a channel stays stopped.
        await this.alert(ctx, `paused:${platform}`, `⛔ النشر على ${PLATFORM_NAMES[platform]} متوقف.\n${ch.pausedReason}`, true);
      }
      if (ctx.shortfall.has(platform)) {
        await this.alert(
          ctx,
          `empty:${platform}`,
          `📭 لم تعد هناك كتب كافية للنشر على ${PLATFORM_NAMES[platform]} (كتب لها سعر وغلاف، متوفرة، ولم تُنشر خلال 120 يوماً). أضف الأسعار من «الكتب» (تصفية: بلا سعر) أو كتباً جديدة بأغلفة، وسيستأنف التخطيط وحده.`,
          false,
        );
      }
    }
  }

  private async pauseChannel(ctx: Ctx, platform: Platform, reason: string): Promise<void> {
    const ch = ctx.channels.get(platform);
    if (!ch || ch.pausedReason) return;
    const channel = await this.prisma.socialChannel.update({
      where: { id: ch.id },
      data: { pausedReason: reason, pausedAt: ctx.now },
    });
    ctx.channels.set(platform, channel);
    ctx.report.paused.push(platform);
    await this.alert(ctx, `paused:${platform}`, `⛔ توقف النشر على ${PLATFORM_NAMES[platform]} تلقائياً.\n${reason}`, true, true);
  }

  private async pauseAll(ctx: Ctx, reason: string): Promise<void> {
    for (const platform of PLATFORMS) {
      if (ctx.channels.get(platform)?.enabled) await this.pauseChannel(ctx, platform, reason);
    }
  }

  /**
   * Tell the owner, unless the same alert went out in the last 20 hours.
   * Urgent alerts (a person must act) go out at once; the rest wait for the
   * evening digest so the owner's working day is not interrupted.
   */
  private async alert(ctx: Ctx, key: string, text: string, urgent: boolean, force = false): Promise<void> {
    const sent = { ...((ctx.settings.alertsSent as Record<string, string> | null) ?? {}) };
    const last = sent[key] ? Date.parse(sent[key]) : NaN;
    if (!force && Number.isFinite(last) && ctx.now.getTime() - last < ALERT_REPEAT_MS) return;

    const data: Prisma.SocialSettingsUpdateInput = {};
    if (urgent) {
      await this.notifier.send(text, true);
    } else {
      const queued = Array.isArray(ctx.settings.digest) ? (ctx.settings.digest as string[]) : [];
      data.digest = [...queued, text].slice(-MAX_DIGEST_ITEMS);
    }
    sent[key] = ctx.now.toISOString();
    // Forget alerts older than a month so the map stays small.
    for (const [k, v] of Object.entries(sent)) {
      if (ctx.now.getTime() - Date.parse(v) > 30 * DAY) delete sent[k];
    }
    data.alertsSent = sent;
    ctx.settings = await this.prisma.socialSettings.update({ where: { id: ctx.settings.id }, data });
  }

  /**
   * Once a day from 19:30 Algeria time (after the owner's working day): the
   * non-urgent messages collected since the last digest, in one silent
   * message. Thursdays (end of the Algerian work week) add a weekly summary.
   */
  private async sendDigest(ctx: Ctx): Promise<void> {
    const today = algeriaDate(ctx.now);
    if (ctx.now < algeriaToUtc(today, DIGEST_TIME)) return;
    if (ctx.settings.digestSentAt && algeriaDate(ctx.settings.digestSentAt) === today) return;

    const items = Array.isArray(ctx.settings.digest) ? (ctx.settings.digest as string[]) : [];
    const weekly = weekday(today) === 4 && Boolean(ctx.settings.pageId);
    if (!items.length && !weekly) return;

    const parts: string[] = [];
    if (weekly) parts.push(await this.weeklySummary(ctx));
    if (items.length) parts.push(`ملاحظات اليوم:\n${items.map((t) => `• ${t}`).join('\n')}`);
    const sent = await this.notifier.send(`🌙 ملخص المساء\n\n${parts.join('\n\n')}`, false);
    // Keep the items if Telegram is configured but unreachable; drop them otherwise
    // (no channel to deliver to — they are in the server log already).
    if (!sent && this.notifier.telegramConfigured) return;
    ctx.settings = await this.prisma.socialSettings.update({
      where: { id: ctx.settings.id },
      data: { digest: [], digestSentAt: ctx.now },
    });
  }

  private async weeklySummary(ctx: Ctx): Promise<string> {
    const weekAgo = new Date(ctx.now.getTime() - 7 * DAY);
    const [published, upcoming] = await Promise.all([
      this.prisma.socialPost.groupBy({
        by: ['platform'],
        where: { storeId: ctx.storeId, status: 'published', publishedAt: { gte: weekAgo } },
        _count: { _all: true },
      }),
      this.prisma.socialPost.count({
        where: { storeId: ctx.storeId, status: { in: ['draft', 'approved', 'scheduled'] }, scheduledAt: { gt: ctx.now } },
      }),
    ]);
    const count = (p: Platform) => published.find((x) => x.platform === p)?._count._all ?? 0;
    const lines = [`📊 هذا الأسبوع: نُشر ${count('facebook')} على فيسبوك و${count('instagram')} على إنستغرام.`];
    lines.push(`📅 في الانتظار: ${upcoming} منشوراً مخططاً.`);
    for (const platform of PLATFORMS) {
      const ch = ctx.channels.get(platform);
      if (ch?.enabled && ch.pausedReason) lines.push(`⛔ ${PLATFORM_NAMES[platform]} متوقف — راجع لوحة التحكم.`);
    }
    return lines.join('\n');
  }
}

function emptyReport(dryRun: boolean): TickReport {
  return { ran: true, dryRun, planned: 0, promoted: 0, approved: 0, scheduled: 0, published: 0, failed: 0, skipped: 0, paused: [], notes: [] };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
