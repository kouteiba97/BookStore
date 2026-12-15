import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Prisma } from '@prisma/client';
import { CreateShopOrderDto } from './dto/shop-order.dto';
import { orderPricesShown, toPublicOrder } from './shop-orders.service';

const base = {
  firstName: 'أحمد',
  lastName: 'بن علي',
  phone: '0555123456',
  wilaya: 'قسنطينة',
  address: 'حي 500 مسكن، عمارة 12',
  items: [{ bookId: 'b1', quantity: 2 }],
};

function errors(body: Record<string, unknown>): string[] {
  const dto = plainToInstance(CreateShopOrderDto, body);
  return validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).map((e) => e.property);
}

describe('request validation (CreateShopOrderDto)', () => {
  it('accepts a complete delivery request', () => {
    expect(errors(base)).toEqual([]);
  });

  it.each(['0555123456', '0655 12 34 56', '07-55-12-34-56', '+213555123456', '00213655123456', '213755123456'.replace(/^/, '+')])(
    'accepts the mobile number %s',
    (phone) => expect(errors({ ...base, phone })).toEqual([]),
  );

  it.each(['031123456', '0455123456', '055512345', '05551234567', '+33612345678', 'abc'])(
    'rejects %s (landline, wrong length or foreign)',
    (phone) => expect(errors({ ...base, phone })).toContain('phone'),
  );

  it('needs wilaya and address for delivery only', () => {
    expect(errors({ ...base, wilaya: '', address: '' })).toEqual(expect.arrayContaining(['wilaya', 'address']));
    expect(errors({ ...base, fulfillment: 'pickup', wilaya: undefined, address: undefined })).toEqual([]);
  });

  it('rejects a short address', () => {
    expect(errors({ ...base, address: 'قسنطينة' })).toContain('address');
  });

  it('rejects an empty list, too many lines or too many copies', () => {
    expect(errors({ ...base, items: [] })).toContain('items');
    expect(errors({ ...base, items: Array.from({ length: 21 }, (_, i) => ({ bookId: `b${i}`, quantity: 1 })) })).toContain('items');
    expect(errors({ ...base, items: [{ bookId: 'b1', quantity: 11 }] })).toContain('items');
    expect(errors({ ...base, items: [{ bookId: 'b1', quantity: 0 }] })).toContain('items');
  });

  it('rejects a filled honeypot', () => {
    expect(errors({ ...base, website: 'http://spam' })).toContain('website');
  });

  it('accepts a note but not a novel', () => {
    expect(errors({ ...base, note: 'الطبعة الزرقاء من فضلكم' })).toEqual([]);
    expect(errors({ ...base, note: 'x'.repeat(501) })).toContain('note');
  });
});

describe('order amounts seen by the customer', () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({
      id: 'o1',
      reference: 'BY-123456',
      status: 'pending',
      fulfillment: 'delivery',
      firstName: 'أحمد',
      wilaya: 'قسنطينة',
      subtotal: new Prisma.Decimal(3000),
      discount: new Prisma.Decimal(0),
      shippingCost: new Prisma.Decimal(400),
      total: new Prisma.Decimal(3400),
      carrier: null,
      trackingNumber: null,
      priceOnRequest: true,
      quotedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      items: [{ bookId: 'b1', bookTitle: 'كتاب', unitPrice: new Prisma.Decimal(1500), quantity: 2, book: { imageUrl: null } }],
      ...over,
    }) as any;

  it('hides every amount until the quote', () => {
    const v = toPublicOrder(row());
    expect([v.subtotal, v.total, v.shippingCost, v.items[0].unitPrice]).toEqual([0, 0, 0, 0]);
    expect(v.priceOnRequest).toBe(true);
    expect(v.quoted).toBe(false);
    expect(JSON.stringify(v)).not.toMatch(/1500|3000|3400/);
  });

  it('shows them once quoted, or once confirmed', () => {
    expect(toPublicOrder(row({ quotedAt: new Date() })).total).toBe(3400);
    expect(toPublicOrder(row({ status: 'confirmed' })).items[0].unitPrice).toBe(1500);
  });

  it('keeps a cancelled, never-quoted request hidden', () => {
    expect(orderPricesShown({ priceOnRequest: true, quotedAt: null, status: 'cancelled' })).toBe(false);
  });

  it('leaves orders placed with visible prices as before', () => {
    expect(toPublicOrder(row({ priceOnRequest: false })).subtotal).toBe(3000);
  });
});
