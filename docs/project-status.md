# Project status — مكتبة البيان

Last updated: **6 December 2026**. Read this first when picking the work up again: what is live, what the owner still has to do, and what could come next.

## Live today

| Area | What works | Where |
|---|---|---|
| Storefront | Cart, one-book «اطلب الآن», delivery **or** pickup at the shop, order number `BY-######` + timeline, `/track`, optional accounts («حسابي» / «طلباتي»), push for order updates, `/links` page (business-card QR), Instagram link in the footer | maktabat-albayan.com (Cloudflare Pages) |
| Admin | Orders (pending badge, carrier/tracking, WhatsApp message per status), bell + Web Push, «الزبائن», counter sales, purchases/expenses, reports, storefront shelves, import wizard, social content, «النشر التلقائي» | admin.maktabat-albayan.com |
| API | NestJS on Render (`elbayan-api`), auto-deploys on push to `master`, migrations run on boot | bookstore-api-uzrj.onrender.com |
| Owner alerts | Telegram bot **@elbayanstoreBot**: every new web order (with a link to the order), orders waiting > 12 h, pickups waiting > 3 days, auto-post problems, daily 19:30 digest | env `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` on Render |
| Auto-posting | Facebook Page + Instagram **@maktabat.elbayan** connected through a Meta business portfolio, app «Elbayan Autopost» (Live) and a system user with a never-expiring token. Posts Sun–Fri, FB 20:30 / IG 21:15 Algeria time | details: [social-autopost.md](social-autopost.md) |
| Mobile | `store_app` + `admin_app` v1.1.0+2 code pushed to `BookStoreMobile` (in step with the web) | APKs still to build on Windows (see below) |

### Auto-posting rules agreed on 6 Dec 2026
- Books **with a cover, in stock**, not posted in the last 120 days. Since 15 Dec 2026 (prices hidden) **any such book** is posted — no price needed, captions say «السعر عند الطلب — راسلونا» (owner confirmed). If prices are shown again, only priced books are posted.
- «تخطٍّ» frees the day for another book; the skipped book rests 14 days.
- Queued captions follow the book's **current** price/stock until they go out (unless the caption was edited by hand).
- Hashtags: store + category (+ author on IG) + the owner's own tags («وسومك الخاصة», up to 5). IG ≤ 5 tags, FB ≤ 3.
- If there are not enough eligible books, the digest says so — adding covers/stock (or prices, when prices are shown) fixes it; planning resumes by itself.

## ⏳ Owner to-do (reminders)

- [ ] **Add prices** to books (admin → الكتب → filter «بلا سعر»). Since 15 Dec prices are hidden on the site («السعر عند الطلب»), so posts no longer need them, but each quote starts from the book's saved price — fewer to type per request.
- [ ] **Try a request on the live site** from a phone: add a book → «إرسال الطلب» → in admin open it → «إرسال السعر على واتساب» → check /track shows the total → cancel the test order.
- [ ] **Hashtags**: admin → النشر التلقائي → «وسومك الخاصة», e.g. `#قسنطينة #كتب_شرعية`, then حفظ.
- [ ] **Build the new APKs on Windows** and install them on the phones:
  ```
  git pull
  cd store_app && flutter build apk --release
  cd ../admin_app && flutter build apk --release
  ```
  (Release signing needs `android/key.properties`, which exists only on the Windows PC.)
- [ ] **Cancel test order BY-945806** in admin → الطلبات.
- [ ] **After the first real post**: open the Facebook Page and Instagram from a logged-out phone and check the posts are public.
- [ ] **Back up the release keystores** (`upload-keystore.jks` + `key.properties` of both apps) from the Windows PC to cloud storage / USB. Losing them = the installed apps can never be updated.

## Optional next steps (when wanted)

- **Facebook link on the website** — needs the Page URL from the owner (`VITE_FACEBOOK_URL`, ~5 min).
- **healthchecks.io** — free; emails if the server itself stops.
- **R2 custom domain** (`img.maktabat-albayan.com`) instead of the `r2.dev` test address — faster, no rate limit.
- **Phone push while the apps are closed** — needs a free Firebase project (FCM). Telegram covers the owner meanwhile.
- **Auto-posting phase 2/3** — mobile admin port, smarter posting hours learned from reach (after a few weeks of data). See [social-autopost.md](social-autopost.md) "Status — handoff".
- Mobile ports still pending: `store_app` home shelves, `admin_app` Quick-Add `homeSectionId`.
- **Price-on-request mobile ports** (the apps keep working — hidden prices arrive as null/0 — but wording and tools lag): `store_app` «السعر عند الطلب» badge, «قائمة الطلب» wording, «بانتظار السعر» when `priceOnRequest && !quoted`; `admin_app` «بانتظار التسعير» / «أُرسل السعر» labels, «إرسال السعر» button (`PATCH /admin/orders/:id/quote`), the per-book «عرض السعر في المتجر» select and the settings switch.

## Recent history (Nov–Dec 2026)

- 15 Dec 2026 — **Price on request** (branch `feat/price-on-request`, PR into master): prices hidden by default, «قائمة الطلب», quote sent from the order page on WhatsApp. Deploying it hides prices on the live site at once; turn them back on in «الإعدادات» if wanted.

- PR #2 merged: clear order journey, cart, optional accounts, order alerts.
- Delivery or pickup at the shop; store map points at the shop's Google Maps listing.
- Notifications for the owner (bell, Telegram, Web Push) and for customers' orders.
- Mobile apps brought in step with the web (v1.1.0+2).
- Fix: Telegram/links survive a trailing dot in `ADMIN_URL` / `STOREFRONT_URL` (`common/utils/site-url.ts`).
- Instagram link on `/links` and in the footer.
- Meta setup finished (6 Dec); auto-posting: priced books only, skip frees the slot, live captions, specific hashtags (migration `20261207100000_social_skips_hashtags`).
