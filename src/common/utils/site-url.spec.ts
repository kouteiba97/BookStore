import { siteBase } from './site-url';

describe('siteBase', () => {
  it('drops trailing slashes and dots', () => {
    expect(siteBase('https://admin.maktabat-albayan.com.')).toBe('https://admin.maktabat-albayan.com');
    expect(siteBase(' https://maktabat-albayan.com/ ')).toBe('https://maktabat-albayan.com');
    expect(siteBase('https://x.com./')).toBe('https://x.com');
  });
  it('is undefined when unset or blank', () => {
    expect(siteBase(undefined)).toBeUndefined();
    expect(siteBase('  ')).toBeUndefined();
  });
});
