import { thumbUrlFor } from './cover-image';
import { BOOK_PRICE_FIELDS, PublicPricing, priceVisible } from '../pricing/price-visibility';

/**
 * Shared shape + serializer for book reads.
 *
 * A book now has many authors and many publishers, and can be attached to the
 * academic tree at speciality, year or subject level. To avoid breaking clients
 * written against the old single-value model (the Flutter apps, older cached
 * frontends), the serializer emits BOTH:
 *   - `authors` / `publishers` — full ordered arrays (the real model)
 *   - `author`  / `publisher`  — the primary one, or null (back-compat)
 */

/** Relation include used by every read path so responses stay consistent. */
export const bookInclude = {
  inventory: true,
  category: true,
  images: { orderBy: { position: 'asc' } },
  country: true,
  authors: { include: { author: true }, orderBy: { position: 'asc' } },
  publishers: { include: { publisher: true }, orderBy: { position: 'asc' } },
  fields: { include: { field: true } },
  years: { include: { year: { include: { field: true } } } },
  subjects: { include: { subject: { include: { year: { include: { field: true } } } } } },
} as const;

/**
 * What a book card needs — used by every public *list*. The full include
 * above pulls the academic tree three levels deep for every row; on a 5,000
 * book catalogue that made GET /books 6.5 MB. Cards (web and mobile) never
 * read those fields, and the book page fetches the full shape on its own.
 */
export const bookCardInclude = {
  inventory: { select: { id: true, status: true, stock: true } },
  category: { select: { id: true, name: true } },
  authors: { select: { author: { select: { id: true, name: true } } }, orderBy: { position: 'asc' } },
  publishers: { select: { publisher: { select: { id: true, name: true } } }, orderBy: { position: 'asc' } },
} as const;

type Named = { id: string; name: string };

export function serializeBook(book: any): any {
  if (!book) return book;

  const authors: Named[] = (book.authors ?? []).map((r: any) => r.author).filter(Boolean);
  const publishers: Named[] = (book.publishers ?? []).map((r: any) => r.publisher).filter(Boolean);

  // Ordered gallery. Books created before galleries existed, or by a client
  // that only sends `imageUrl`, fall back to the single cover.
  const rows: string[] = (book.images ?? []).map((r: any) => r.url).filter(Boolean);
  const images = rows.length ? rows : book.imageUrl ? [book.imageUrl] : [];

  return {
    ...book,
    images,
    // Small versions for cards, lists and gallery strips (null when the
    // picture has none — clients then use the full one).
    thumbUrl: thumbUrlFor(book.imageUrl),
    thumbs: images.map((u: string) => thumbUrlFor(u)),
    authors,
    publishers,
    // Back-compat singulars — the primary (first) entry.
    author: authors[0] ?? null,
    publisher: publishers[0] ?? null,
    // Academic placement, flattened for the client.
    fields: (book.fields ?? []).map((r: any) => r.field).filter(Boolean),
    years: (book.years ?? []).map((r: any) => r.year).filter(Boolean),
    subjects: (book.subjects ?? []).map((r: any) => r.subject).filter(Boolean),
  };
}

export function serializeBooks(books: any[]): any[] {
  return (books ?? []).map(serializeBook);
}

/**
 * Fields that exist for the back office only. The storefront and the mobile
 * store app must never receive them — a purchase price in a public JSON
 * response would hand every competitor the shop's margins.
 */
const INTERNAL_FIELDS = ['costPrice', 'importJobId'] as const;

/**
 * `serializeBook` for public (storefront and store app) responses — the one
 * place that decides what the public sees. Back-office fields are always
 * removed; the price is removed when the store or the book hides it, and
 * `priceOnRequest` tells the client to show «السعر عند الطلب» instead.
 */
export function serializePublicBook(book: any, pricing: PublicPricing): any {
  const out = serializeBook(book);
  if (!out) return out;
  for (const f of INTERNAL_FIELDS) delete out[f];
  const visible = priceVisible(pricing, out.priceVisibility);
  delete out.priceVisibility;
  if (!visible) for (const f of BOOK_PRICE_FIELDS) delete out[f];
  out.priceOnRequest = !visible;
  return out;
}

export function serializePublicBooks(books: any[], pricing: PublicPricing): any[] {
  return (books ?? []).map((b) => serializePublicBook(b, pricing));
}
