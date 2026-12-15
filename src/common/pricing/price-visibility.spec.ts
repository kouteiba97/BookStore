import { priceVisible } from './price-visibility';
import { serializePublicBook, serializePublicBooks } from '../utils/book-serializer';

const book = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  title: 'رياض الصالحين',
  price: '1500.00',
  costPrice: '900.00',
  importJobId: 'job-1',
  priceVisibility: 'inherit',
  imageUrl: null,
  authors: [],
  publishers: [],
  ...over,
});

describe('priceVisible', () => {
  const cases: [boolean, string, boolean][] = [
    [true, 'inherit', true],
    [false, 'inherit', false],
    [true, 'hide', false],
    [false, 'hide', false],
    [true, 'show', true],
    [false, 'show', true],
  ];
  it.each(cases)('store showPrices=%s, book %s → %s', (showPrices, v, expected) => {
    expect(priceVisible({ showPrices }, v)).toBe(expected);
  });

  it('treats a missing or unknown override as inherit', () => {
    expect(priceVisible({ showPrices: false }, undefined)).toBe(false);
    expect(priceVisible({ showPrices: true }, null)).toBe(true);
    expect(priceVisible({ showPrices: false }, 'weird')).toBe(false);
  });
});

describe('serializePublicBook — price stripping', () => {
  it('removes the price key entirely when hidden, and says so', () => {
    const out = serializePublicBook(book(), { showPrices: false });
    expect('price' in out).toBe(false);
    expect(out.priceOnRequest).toBe(true);
    // Nothing that could carry the amount survives, anywhere in the JSON.
    expect(JSON.stringify(out)).not.toMatch(/1500|900|"price"/);
  });

  it('keeps the price when shown', () => {
    const out = serializePublicBook(book(), { showPrices: true });
    expect(out.price).toBe('1500.00');
    expect(out.priceOnRequest).toBe(false);
  });

  it('lets the book override the store either way', () => {
    expect('price' in serializePublicBook(book({ priceVisibility: 'show' }), { showPrices: false })).toBe(true);
    expect('price' in serializePublicBook(book({ priceVisibility: 'hide' }), { showPrices: true })).toBe(false);
  });

  it('always strips back-office fields and the override itself', () => {
    for (const showPrices of [true, false]) {
      const out = serializePublicBook(book(), { showPrices });
      expect(out).not.toHaveProperty('costPrice');
      expect(out).not.toHaveProperty('importJobId');
      expect(out).not.toHaveProperty('priceVisibility');
    }
  });

  it('applies to every book of a list', () => {
    const out = serializePublicBooks([book(), book({ id: 'b2', priceVisibility: 'show' })], { showPrices: false });
    expect(out.map((b) => 'price' in b)).toEqual([false, true]);
  });

  it('passes null through', () => {
    expect(serializePublicBook(null, { showPrices: false })).toBeNull();
  });
});
