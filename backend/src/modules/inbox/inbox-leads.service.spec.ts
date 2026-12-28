import { extractContact } from './inbox-leads.service';

describe('extractContact', () => {
  it('finds an email address and a phone number in a message', () => {
    expect(extractContact('Hi! Mail me at Ram.Shrestha@Example.com or call +977 980-1234567')).toEqual({
      email: 'ram.shrestha@example.com',
      phone: '+9779801234567',
    });
  });

  it('takes a local mobile number without a country code', () => {
    expect(extractContact('my number is 9801234567').phone).toBe('9801234567');
  });

  it('does not mistake prices, dates or order numbers for a phone number', () => {
    expect(extractContact('Price Rs 12,500 for 2026-12-27, order #4521').phone).toBeNull();
    expect(extractContact('Booked for 27.12.2026').phone).toBeNull();
  });

  it('returns nothing when there is nothing to find', () => {
    expect(extractContact('Do you have a hall for 300 guests?')).toEqual({ email: null, phone: null });
  });
});

describe('ignore list', () => {
  const { ignoreMatcher, normalizeIgnored, extractContacts } = require('./inbox-leads.service');

  it('matches a phone in any format, and emails and whole domains', () => {
    const ignore = ignoreMatcher(['+9779801234567', 'staff@shop.com', '@supplier.com']);
    expect(ignore.phone('9801234567')).toBe(true);
    expect(ignore.phone('009779801234567')).toBe(true);
    expect(ignore.phone('9779801234567')).toBe(true); // a WhatsApp sender id
    expect(ignore.phone('9801234568')).toBe(false);
    expect(ignore.phone('4567')).toBe(false);
    expect(ignore.email('Staff@Shop.com')).toBe(true);
    expect(ignore.email('anyone@supplier.com')).toBe(true);
    expect(ignore.email('guest@gmail.com')).toBe(false);
  });

  it('cleans entries and refuses junk', () => {
    expect(normalizeIgnored([' +977 980-1234567 ', 'A@B.com', '@X.org', '', 'a@b.com'])).toEqual(['+9779801234567', 'a@b.com', '@x.org']);
    expect(() => normalizeIgnored(['hello'])).toThrow(/hello/);
    expect(() => normalizeIgnored(['1234'])).toThrow();
  });

  it('finds every contact in a message, so an ignored one can be skipped', () => {
    expect(extractContacts('Our shop 9801111111, my number 9802222222, me@x.com')).toEqual({
      emails: ['me@x.com'],
      phones: ['9801111111', '9802222222'],
    });
  });
});
