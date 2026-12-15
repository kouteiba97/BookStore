import {
  customerWhatsappMessage,
  newReference,
  normalizePhone,
  parseReference,
  publicStatus,
  samePhone,
  whatsappLink,
  newOrderAlert,
} from './order-public';

describe('normalizePhone', () => {
  it.each([
    ['0555123456', '0555123456'],
    ['05 55 12 34 56', '0555123456'],
    ['+213555123456', '0555123456'],
    ['00213 555-12-34-56', '0555123456'],
    ['(0)31.92.12.34', '031921234'],
    ['+33 6 12 34 56 78', null],
    ['031921234', '031921234'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it('rejects text that is not an Algerian number', () => {
    expect(normalizePhone('hello')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });

  it('matches the same line however it is typed', () => {
    expect(samePhone('+213 555 12 34 56', '0555123456')).toBe(true);
    expect(samePhone('0555123456', '0555123457')).toBe(false);
    expect(samePhone('nonsense', 'nonsense')).toBe(false);
  });
});

describe('order reference', () => {
  it('is the prefix and six digits, never a leading zero', () => {
    for (let i = 0; i < 500; i++) {
      expect(newReference('BY')).toMatch(/^BY-[1-9]\d{5}$/);
    }
  });

  it('reads back what customers type', () => {
    expect(parseReference('BY-482193', 'BY')).toBe('BY-482193');
    expect(parseReference('by 482193', 'BY')).toBe('BY-482193');
    expect(parseReference(' 482193 ', 'BY')).toBe('BY-482193');
    expect(parseReference('XX-482193', 'BY')).toBeNull();
    expect(parseReference('BY-4821', 'BY')).toBeNull();
    expect(parseReference('', 'BY')).toBeNull();
  });
});

describe('publicStatus', () => {
  it('walks the four timeline steps', () => {
    expect(publicStatus('pending')).toMatchObject({ step: 0, label: 'في انتظار التأكيد', cancelled: false });
    expect(publicStatus('confirmed')).toMatchObject({ step: 1, cancelled: false });
    expect(publicStatus('shipped')).toMatchObject({ step: 2, label: 'تم الشحن' });
    expect(publicStatus('delivered')).toMatchObject({ step: 3, label: 'تم التسليم' });
  });

  it('tells a pickup order as «جاهز للاستلام» / «تم الاستلام»', () => {
    expect(publicStatus('shipped', 'pickup')).toMatchObject({ step: 2, label: 'جاهز للاستلام' });
    expect(publicStatus('delivered', 'pickup')).toMatchObject({ step: 3, label: 'تم الاستلام' });
    expect(publicStatus('pending', 'pickup').hint).not.toContain('التوصيل');
    expect(publicStatus('cancelled', 'pickup').label).toBe('أُلغي الطلب');
  });

  it('marks cancelled orders and never throws on an unknown status', () => {
    expect(publicStatus('cancelled')).toMatchObject({ cancelled: true, label: 'أُلغي الطلب' });
    expect(publicStatus('weird').status).toBe('pending');
  });
});

describe('whatsapp', () => {
  it('builds a wa.me link with an encoded message and digits-only number', () => {
    expect(whatsappLink('+213 777 88', 'سلام')).toBe(`https://wa.me/21377788?text=${encodeURIComponent('سلام')}`);
  });

  it('puts the order number and the books in the message', () => {
    const msg = customerWhatsappMessage({
      reference: 'BY-482193',
      firstName: 'محمد',
      lastName: 'بن علي',
      items: [{ title: 'رياض الصالحين', quantity: 2 }],
    });
    expect(msg).toContain('BY-482193');
    expect(msg).toContain('رياض الصالحين × 2');
  });

  it('asks for the total and links each book when prices are on request', () => {
    const msg = customerWhatsappMessage({
      reference: 'BY-482193',
      firstName: 'محمد',
      lastName: 'بن علي',
      items: [{ bookId: 'b-1', title: 'رياض الصالحين', quantity: 1 }],
      priceOnRequest: true,
      siteUrl: 'https://maktabat-albayan.com',
    });
    expect(msg).toContain('رياض الصالحين × 1');
    expect(msg).toContain('https://maktabat-albayan.com/books/b-1');
    expect(msg).toContain('السعر الإجمالي وتكلفة التوصيل');
    expect(msg).not.toMatch(/دج/);
  });
});

describe('newOrderAlert', () => {
  const base = {
    id: 'ord-1',
    reference: 'BY-482193',
    firstName: 'محمد',
    lastName: 'بن علي',
    phone: '0555123456',
    wilaya: 'قسنطينة',
    items: [
      { title: 'رياض الصالحين', quantity: 2, unitPrice: 1500 },
      { title: 'كتاب بلا سعر', quantity: 1, unitPrice: 0 },
    ],
    subtotal: 3000,
  };

  it('names the order, the customer and every book', () => {
    const msg = newOrderAlert(base);
    expect(msg).toContain('BY-482193');
    expect(msg).toContain('0555123456');
    expect(msg).toContain('🚚 توصيل — قسنطينة');
    expect(msg).toContain('رياض الصالحين × 2');
    expect(msg).toContain('بلا سعر');
    expect(msg).toContain('+ كتب يُحدَّد سعرها');
  });

  it('links to the order in the dashboard when the admin address is known', () => {
    expect(newOrderAlert({ ...base, adminUrl: 'https://admin.example.com/' })).toContain('https://admin.example.com/admin/orders/ord-1');
    expect(newOrderAlert(base)).not.toContain('/admin/orders/');
  });

  it('says when the customer collects at the shop', () => {
    const msg = newOrderAlert({ ...base, fulfillment: 'pickup' });
    expect(msg).toContain('🏬 استلام من المكتبة');
    expect(msg).not.toContain('دون التوصيل');
  });

  it('shows the note and the account marker', () => {
    const msg = newOrderAlert({ ...base, note: 'الطبعة الحديثة', fromAccount: true });
    expect(msg).toContain('📝 الطبعة الحديثة');
    expect(msg).toContain('(لديه حساب)');
  });
});
