/**
 * End-to-end check of the social auto-poster (src/modules/admin/social-autopost)
 * against a real database, with Meta replaced by the dry-run stand-in and
 * failures injected on purpose. Walks simulated days (Nov 2026) and prints
 * PASS/FAIL for: Facebook scheduling + confirmation, Instagram container +
 * publish, overlapping runs, 48 h auto-approval, retry without double
 * posting, auto-pause on a checkpoint, dropping late slots, skipping a bad
 * picture, throttling, and the two-week buffer.
 *
 *   npm run build
 *   DATABASE_URL=<local test DB, migrated> node scripts/social-autopost-sim.js
 *
 * It creates its own throwaway store (slug "autopost-sim") and deletes it at
 * the end, so it never touches real data — and it refuses non-local databases.
 * No local Postgres? An in-memory PGlite socket server works (npm packages
 * @electric-sql/pglite + @electric-sql/pglite-socket, installed outside the
 * repo); add ?connection_limit=1&pgbouncer=true to DATABASE_URL, then
 * `npx prisma migrate deploy` before running this.
 */
const path = require('path');
const root = path.resolve(__dirname, '..');
const dbUrl = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a local test database.');
  process.exit(2);
}
process.env.SOCIAL_DRY_RUN = 'true';
process.env.STORE_SLUG = 'autopost-sim';
process.env.SOCIAL_TICK_IN_PROCESS = 'false';
process.chdir(root);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { Module } = require('@nestjs/common');
const { ConfigModule } = require('@nestjs/config');
const dist = (p) => require(path.join(root, 'dist', p));
const { PrismaModule } = dist('prisma/prisma.module');
const { PrismaService } = dist('prisma/prisma.service');
const { TenantModule } = dist('common/tenant/tenant.module');
const { StorageModule } = dist('modules/storage/storage.module');
const { SocialAutopostEngineModule } = dist('modules/admin/social-autopost/social-autopost.module');
const { NotifyCoreModule } = dist('common/notify/notify.module');
const { SocialAutopostService } = dist('modules/admin/social-autopost/autopost.service');
const { SocialNotifier } = dist('modules/admin/social-autopost/notifier.service');
const { GraphApiError } = dist('modules/admin/social-autopost/meta-errors');

const local = (s) => new Date(s + ':00+01:00'); // Algeria time
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

class Mod {}
Module({ imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, TenantModule, StorageModule, NotifyCoreModule, SocialAutopostEngineModule] })(Mod);

(async () => {
  const app = await NestFactory.createApplicationContext(Mod, { logger: ['error'] });
  const svc = app.get(SocialAutopostService);
  const db = app.get(PrismaService);
  const dry = svc.meta;
  // Record what would be sent to the owner on Telegram.
  const sends = [];
  app.get(SocialNotifier).send = async (text, urgent) => (sends.push({ text, urgent }), false);
  await seed(db);

  // A Meta stand-in that records calls and can be told to fail.
  const calls = [];
  const fail = {};
  const meta = new Proxy(dry, {
    get(target, prop) {
      const orig = target[prop];
      if (typeof orig !== 'function') return orig;
      return async (...args) => {
        calls.push(prop);
        if (fail[prop]) {
          const f = fail[prop].shift();
          if (!fail[prop].length) delete fail[prop];
          if (f) throw f;
        }
        return orig.apply(target, args);
      };
    },
  });
  Object.defineProperty(svc, 'meta', { value: meta });

  const status = async (platform, at) =>
    (await db.socialPost.findFirst({ where: { platform, scheduledAt: local(at) } }))?.status;
  const tick = (at) => svc.tick(local(at));

  await tick('2026-11-15T15:20'); // first planning run, mid-afternoon

  // ── Pairs: each slot pair carries the same book on Facebook and Instagram ──
  const pairedOk = async (after) => {
    const rows = await db.socialPost.findMany({
      where: { scheduledAt: { gt: after }, status: { in: ['draft', 'approved', 'scheduled'] } },
      orderBy: { scheduledAt: 'asc' },
    });
    const fb = rows.filter((r) => r.platform === 'facebook');
    const ig = rows.filter((r) => r.platform === 'instagram');
    // Instagram i follows Facebook i by 15–45 min.
    let mismatched = 0;
    for (const f of fb) {
      const i = ig.find((x) => x.scheduledAt > f.scheduledAt && x.scheduledAt - f.scheduledAt <= 45 * 60_000);
      if (!i || i.bookId !== f.bookId) mismatched++;
    }
    return { fb: fb.length, ig: ig.length, mismatched };
  };
  {
    const r = await pairedOk(local('2026-11-15T15:20'));
    check(r.fb >= 20 && r.fb === r.ig && r.mismatched === 0, `three pairs a day planned, same book on both (${r.fb} FB / ${r.ig} IG, ${r.mismatched} out of step)`);
  }
  // ── Day 1 evening: 20:30 Facebook, 21:15 Instagram ──
  await tick('2026-11-15T20:00');
  check((await status('facebook', '2026-11-15T20:30')) === 'scheduled', 'FB 20:30 handed to Meta scheduler at 20:00 (approved 30 min before)');
  check((await status('instagram', '2026-11-15T21:15')) === 'draft', 'IG 21:15 still a draft at 20:00');

  await tick('2026-11-15T20:50');
  check((await status('facebook', '2026-11-15T20:30')) === 'published', 'FB 20:30 confirmed published after its time');
  check((await status('instagram', '2026-11-15T21:15')) === 'publishing', 'IG container prepared ~25 min before the slot');

  await tick('2026-11-15T21:20');
  check((await status('instagram', '2026-11-15T21:15')) === 'published', 'IG published at its slot');

  // ── Overlapping runs never both work ──
  const [r1, r2] = await Promise.all([tick('2026-11-15T21:30'), tick('2026-11-15T21:30')]);
  check([r1.ran, r2.ran].filter(Boolean).length === 1, 'two runs at once: only one does the work');

  // ── Two days later: 48 h passed, the week ahead goes to Meta's scheduler ──
  const r = await tick('2026-11-17T16:00');
  const scheduled = await db.socialPost.count({ where: { platform: 'facebook', status: 'scheduled' } });
  check(r.approved > 0 && scheduled >= 6, `drafts auto-approved after 48 h; ${scheduled} FB posts waiting in Meta's scheduler`);

  // ── A book added now jumps the queue on both platforms ──
  const simStore = await db.store.findUnique({ where: { slug: 'autopost-sim' } });
  const anyBook = await db.book.findFirst({ where: { storeId: simStore.id } });
  const addedAt = local('2026-11-17T16:02');
  const fresh = await db.book.create({
    data: { title: 'كتاب وصل اليوم', storeId: simStore.id, categoryId: anyBook.categoryId, imageUrl: 'https://covers.example.com/covers/new.jpg', price: 1800, createdAt: addedAt },
  }); // no stock status recorded, like the web Quick-Add default
  // Same, but no price yet: never posted (a post without a price brings questions, not orders).
  const unpriced = await db.book.create({
    data: { title: 'كتاب بلا سعر', storeId: simStore.id, categoryId: anyBook.categoryId, imageUrl: 'https://covers.example.com/covers/no-price.jpg', createdAt: addedAt },
  });
  const soldOut = await db.book.create({
    data: {
      title: 'كتاب نفد',
      storeId: simStore.id,
      categoryId: anyBook.categoryId,
      imageUrl: 'https://covers.example.com/covers/sold-out.jpg',
      price: 1200,
      createdAt: addedAt,
      inventory: { create: { storeId: simStore.id, status: 'available', stock: 0 } },
    },
  });
  calls.length = 0;
  const rp = await tick('2026-11-17T16:10');
  const promotedFb = await db.socialPost.findFirst({ where: { platform: 'facebook', scheduledAt: { gte: local('2026-11-17T17:10') } }, orderBy: { scheduledAt: 'asc' } });
  const promotedIg = await db.socialPost.findFirst({ where: { platform: 'instagram', scheduledAt: { gte: local('2026-11-17T17:10') } }, orderBy: { scheduledAt: 'asc' } });
  check(
    rp.promoted === 2 && promotedFb.bookId === fresh.id && promotedIg.bookId === fresh.id && promotedFb.caption.startsWith('🆕 وصل حديثاً'),
    'new book takes the next Facebook and Instagram slots, announced as «وصل حديثاً»',
  );
  check(calls.includes('deletePost') && promotedFb.status === 'scheduled', 'the Meta-scheduled post it replaced was taken back, the new one handed over');
  check((await db.socialPost.count({ where: { bookId: soldOut.id } })) === 0, 'a sold-out book (stock 0) is never posted');
  check((await db.socialPost.count({ where: { bookId: unpriced.id } })) === 0, 'a book with no price is never posted');

  // ── Network error on a Facebook publish: retried, never duplicated ──
  // Turn one approved FB post into a "due now" post and make the first call fail.
  const due = await db.socialPost.findFirst({ where: { platform: 'facebook', status: 'scheduled' }, orderBy: { scheduledAt: 'asc' } });
  await db.socialPost.update({ where: { id: due.id }, data: { status: 'approved', remoteId: null } });
  const dueLocal = new Date(due.scheduledAt.getTime() + 3_600_000).toISOString().slice(0, 16);
  fail.postPhoto = [new GraphApiError({ httpStatus: 0, message: 'socket hang up' })];
  await tick(dueLocal);
  let row = await db.socialPost.findUnique({ where: { id: due.id } });
  check(row.status === 'approved' && row.attempts === 1 && row.nextAttemptAt, 'network error → retry scheduled, attempt counted');
  // Meta actually received it: the retry must find it instead of posting again.
  dry.findPostByCaption = async () => 'found-on-meta';
  calls.length = 0;
  await svc.tick(new Date(due.scheduledAt.getTime() + 6 * 60_000));
  row = await db.socialPost.findUnique({ where: { id: due.id } });
  check(row.status === 'published' && row.remoteId === 'found-on-meta' && !calls.includes('postPhoto'), 'retry found the post on Meta and did not publish it twice');
  dry.findPostByCaption = async () => null;

  // ── Instagram checkpoint: channel pauses itself, Facebook keeps going ──
  const nextIg = await db.socialPost.findFirst({ where: { platform: 'instagram', status: { in: ['approved', 'draft'] } }, orderBy: { scheduledAt: 'asc' } });
  await db.socialPost.update({ where: { id: nextIg.id }, data: { status: 'approved' } });
  fail.igCreateContainer = [new GraphApiError({ httpStatus: 400, code: 190, subcode: 459, message: 'checkpoint' })];
  await svc.tick(new Date(nextIg.scheduledAt.getTime() - 20 * 60_000));
  const ig = await db.socialChannel.findFirst({ where: { platform: 'instagram' } });
  const fb = await db.socialChannel.findFirst({ where: { platform: 'facebook' } });
  check(Boolean(ig.pausedReason) && !fb.pausedReason, `IG paused with instructions ("${(ig.pausedReason || '').slice(0, 45)}…"), FB still running`);
  const igRow = await db.socialPost.findUnique({ where: { id: nextIg.id } });
  check(igRow.status === 'approved', 'the IG post was put back, not lost');

  // ── While paused, a slot long past is dropped rather than posted late ──
  await svc.tick(new Date(nextIg.scheduledAt.getTime() + 4 * 3_600_000));
  check((await db.socialPost.findUnique({ where: { id: nextIg.id } })).status === 'skipped', 'missed slot (4 h late) skipped instead of posting at a dead hour');

  // ── Bad picture: that one book is skipped, the queue continues ──
  await db.socialChannel.update({ where: { id: ig.id }, data: { pausedReason: null, pausedAt: null } });
  const ig2 = await db.socialPost.findFirst({ where: { platform: 'instagram', status: { in: ['approved', 'draft'] } }, orderBy: { scheduledAt: 'asc' } });
  await db.socialPost.update({ where: { id: ig2.id }, data: { status: 'approved' } });
  fail.igCreateContainer = [new GraphApiError({ httpStatus: 400, code: 100, subcode: 2207009, message: 'aspect ratio' })];
  await svc.tick(new Date(ig2.scheduledAt.getTime() - 20 * 60_000));
  const ig2Row = await db.socialPost.findUnique({ where: { id: ig2.id } });
  const igCh = await db.socialChannel.findFirst({ where: { platform: 'instagram' } });
  check(ig2Row.status === 'failed' && !igCh.pausedReason, 'bad picture → only that post fails, channel keeps running');

  // ── Meta throttling: channel waits an hour ──
  const ig3 = await db.socialPost.findFirst({ where: { platform: 'instagram', status: { in: ['approved', 'draft'] } }, orderBy: { scheduledAt: 'asc' } });
  await db.socialPost.update({ where: { id: ig3.id }, data: { status: 'approved' } });
  fail.igCreateContainer = [new GraphApiError({ httpStatus: 400, code: 4, message: 'too many calls' })];
  const t3 = new Date(ig3.scheduledAt.getTime() - 20 * 60_000);
  await svc.tick(t3);
  const igCh3 = await db.socialChannel.findFirst({ where: { platform: 'instagram' } });
  check(igCh3.blockedUntil && igCh3.blockedUntil > t3 && (await db.socialPost.findUnique({ where: { id: ig3.id } })).status === 'approved', 'throttled → channel waits, post kept');

  // ── Queue is refilled continuously ──
  const upcoming = await db.socialPost.count({ where: { scheduledAt: { gt: t3 }, status: { in: ['draft', 'approved', 'scheduled'] } } });
  check(upcoming >= 20, `two-week buffer kept full (${upcoming} upcoming posts)`);

  // ── Realign: an Instagram post out of step with its Facebook partner gets the partner's book ──
  {
    const later = await db.socialPost.findMany({
      where: { scheduledAt: { gt: new Date(t3.getTime() + 2 * 86_400_000) }, status: 'draft' },
      orderBy: { scheduledAt: 'asc' },
      take: 12,
    });
    const f = later.find((x) => x.platform === 'facebook');
    const i = later.find((x) => x.platform === 'instagram' && x.scheduledAt > f.scheduledAt);
    const other = later.find((x) => x.platform === 'instagram' && x.id !== i.id && x.bookId !== f.bookId);
    // Old-style queue: a different book on Instagram (as before pairing).
    await db.socialPost.update({ where: { id: other.id }, data: { scheduledAt: new Date(other.scheduledAt.getTime() + 60_000) } });
    await db.socialPost.update({ where: { id: i.id }, data: { bookId: other.bookId } });
    // And a post on a time that is no longer a slot (old 12:15 midday post).
    const offDay = new Date(f.scheduledAt.getTime() + 86_400_000);
    const off = await db.socialPost.create({
      data: { storeId: f.storeId, platform: 'facebook', bookId: f.bookId, status: 'draft', caption: 'x',
        scheduledAt: new Date(`${new Date(offDay.getTime() + 3_600_000).toISOString().slice(0, 10)}T11:15:00Z`) },
    });
    await svc.tick(new Date(t3.getTime() + 10 * 60_000));
    const iNow = await db.socialPost.findFirst({ where: { platform: 'instagram', scheduledAt: i.scheduledAt } });
    check(iNow && iNow.bookId === f.bookId, 'an Instagram post out of step with Facebook is replaced by the Facebook book');
    check(!(await db.socialPost.findUnique({ where: { id: off.id } })), 'a queued post on a time that is no longer a slot is removed');
  }

  // ── Catch-up: a book published on Facebook only is sent to Instagram ──
  {
    const sample = await db.book.findFirst({ where: { store: { slug: 'autopost-sim' } } });
    const any = await db.book.create({
      data: {
        title: 'كتاب نُشر على فيسبوك فقط', createdAt: new Date('2025-01-01T00:00:00Z'), storeId: sample.storeId,
        categoryId: sample.categoryId, price: 2000, imageUrl: 'https://covers.example.com/covers/fb-only.jpg',
        inventory: { create: { storeId: sample.storeId, status: 'available' } },
      },
    });
    const pastFb = new Date(t3.getTime() - 3 * 86_400_000);
    await db.socialPost.create({
      data: { storeId: any.storeId, platform: 'facebook', bookId: any.id, status: 'published', caption: 'x',
        scheduledAt: pastFb, publishedAt: pastFb, remoteId: 'fb-only' },
    });
    // Free the next full pair so the planner has room tomorrow.
    const next = await db.socialPost.findFirst({
      where: { platform: 'facebook', status: { in: ['draft', 'approved'] }, scheduledAt: { gt: new Date(t3.getTime() + 2 * 3_600_000) } },
      orderBy: { scheduledAt: 'asc' },
    });
    const partner = await db.socialPost.findFirst({
      where: { platform: 'instagram', scheduledAt: { gt: next.scheduledAt, lte: new Date(next.scheduledAt.getTime() + 45 * 60_000) } },
    });
    await db.socialPost.deleteMany({ where: { id: { in: [next.id, partner.id] } } });
    await svc.tick(new Date(t3.getTime() + 20 * 60_000));
    const owed = await db.socialPost.findFirst({ where: { platform: 'instagram', bookId: any.id, status: { in: ['draft', 'approved'] } } });
    check(owed && owed.scheduledAt.getTime() === partner.scheduledAt.getTime(), 'a book published on Facebook only takes the next free Instagram slot');
    check(!(await db.socialPost.findFirst({ where: { platform: 'facebook', bookId: any.id, status: { not: 'published' } } })), '…and is not posted on Facebook again');
  }

  // ── Alerts: urgent at once, the rest in one evening digest ──
  // The digest goes out on the first run after 19:30.
  await svc.tick(new Date(`${new Date(t3.getTime() + 3_600_000).toISOString().slice(0, 10)}T18:40:00Z`));
  check(sends.some((m) => m.urgent && m.text.includes('توقف النشر على إنستغرام')), 'checkpoint pause alerted immediately (urgent)');
  check(!sends.some((m) => !m.text.startsWith('🌙') && m.text.includes('تعذّر نشر')), 'bad-picture notice was not sent on its own');
  const digest = sends.find((m) => m.text.startsWith('🌙 ملخص المساء') && m.text.includes('تعذّر نشر'));
  check(Boolean(digest) && !digest.urgent && digest.text.includes('تعذّر نشر'), 'it arrived in the silent evening digest (after 19:30)');
  const digests = sends.filter((m) => m.text.startsWith('🌙')).length;
  await svc.tick(new Date(`${new Date(t3.getTime() + 3_600_000).toISOString().slice(0, 10)}T19:40:00Z`));
  check(sends.filter((m) => m.text.startsWith('🌙')).length === digests, 'at most one digest a day');

  await db.store.delete({ where: { slug: 'autopost-sim' } });
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  await app.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/** A throwaway store with 40 books, connected to the dry-run Meta stand-in. */
async function seed(db) {
  const { encryptToken } = dist('modules/admin/social-autopost/token-crypto');
  await db.store.deleteMany({ where: { slug: 'autopost-sim' } });
  // Prices shown: the classic rules (no price → never posted). With prices hidden
  // («السعر عند الطلب») a book needs no price; captions.spec covers that wording.
  const store = await db.store.create({ data: { name: 'مكتبة المحاكاة', slug: 'autopost-sim', showPrices: true } });
  const cats = [];
  for (const name of ['محاكاة-حديث', 'محاكاة-فقه', 'محاكاة-تفسير', 'محاكاة-سيرة']) {
    cats.push(await db.category.upsert({ where: { name }, create: { name }, update: {} }));
  }
  const statuses = ['available', 'available', 'rare', 'on_request'];
  for (let i = 1; i <= 40; i++) {
    await db.book.create({
      data: {
        title: 'كتاب محاكاة ' + i,
        createdAt: new Date('2025-01-01T00:00:00Z'), // old stock, not new arrivals
        storeId: store.id,
        categoryId: cats[i % cats.length].id,
        price: 1500 + i * 100,
        imageUrl: i % 10 === 0 ? null : 'https://covers.example.com/covers/sim-' + i + '.jpg',
        description: i % 3 === 0 ? null : 'وصف مختصر للكتاب ' + i,
        inventory: { create: { storeId: store.id, status: statuses[i % 4] } },
      },
    });
  }
  await db.socialSettings.create({
    data: { storeId: store.id, tokenEncrypted: encryptToken('dry-token'), pageId: 'dry-page', pageName: 'sim', igUserId: 'dry-ig', igUsername: 'sim' },
  });
  for (const platform of ['facebook', 'instagram']) {
    await db.socialChannel.create({ data: { storeId: store.id, platform, enabled: true } });
  }
}
