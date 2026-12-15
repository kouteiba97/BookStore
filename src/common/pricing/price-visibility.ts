// Who may see a book's price. Pure — no Prisma, no Nest — and unit-tested.
//
// The store has one switch (`Store.showPrices`); each book can override it
// (`Book.priceVisibility`). The book wins. Off means "price on request": the
// customer sends a list and the shop replies with the total and delivery.
// Prices are never deleted — the admin always sees and edits them.

export const PRICE_VISIBILITIES = ['inherit', 'show', 'hide'] as const;
export type PriceVisibility = (typeof PRICE_VISIBILITIES)[number];

/** What a public route needs to know about the store to show prices. */
export interface PublicPricing {
  showPrices: boolean;
}

export function priceVisible(store: PublicPricing, visibility: string | null | undefined): boolean {
  if (visibility === 'show') return true;
  if (visibility === 'hide') return false;
  return store.showPrices;
}

/**
 * Money fields a book row may carry. Only `price` exists today; anything
 * added later (an old price, a discount) goes in this list so the public
 * serializer strips it too.
 */
export const BOOK_PRICE_FIELDS = ['price'] as const;
