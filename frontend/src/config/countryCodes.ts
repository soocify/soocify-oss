/** Country calling codes for phone fields. Nepal and its neighbours first, then A–Z. */
export interface CountryCode {
  iso: string;
  name: string;
  dial: string;
}

const PINNED: CountryCode[] = [
  { iso: 'NP', name: 'Nepal', dial: '977' },
  { iso: 'IN', name: 'India', dial: '91' },
  { iso: 'US', name: 'United States', dial: '1' },
  { iso: 'GB', name: 'United Kingdom', dial: '44' },
  { iso: 'AU', name: 'Australia', dial: '61' },
  { iso: 'AE', name: 'United Arab Emirates', dial: '971' },
];

const REST: CountryCode[] = [
  { iso: 'AF', name: 'Afghanistan', dial: '93' },
  { iso: 'AR', name: 'Argentina', dial: '54' },
  { iso: 'AT', name: 'Austria', dial: '43' },
  { iso: 'BH', name: 'Bahrain', dial: '973' },
  { iso: 'BD', name: 'Bangladesh', dial: '880' },
  { iso: 'BE', name: 'Belgium', dial: '32' },
  { iso: 'BT', name: 'Bhutan', dial: '975' },
  { iso: 'BR', name: 'Brazil', dial: '55' },
  { iso: 'KH', name: 'Cambodia', dial: '855' },
  { iso: 'CA', name: 'Canada', dial: '1' },
  { iso: 'CL', name: 'Chile', dial: '56' },
  { iso: 'CN', name: 'China', dial: '86' },
  { iso: 'CO', name: 'Colombia', dial: '57' },
  { iso: 'CY', name: 'Cyprus', dial: '357' },
  { iso: 'CZ', name: 'Czechia', dial: '420' },
  { iso: 'DK', name: 'Denmark', dial: '45' },
  { iso: 'EG', name: 'Egypt', dial: '20' },
  { iso: 'FI', name: 'Finland', dial: '358' },
  { iso: 'FR', name: 'France', dial: '33' },
  { iso: 'DE', name: 'Germany', dial: '49' },
  { iso: 'GH', name: 'Ghana', dial: '233' },
  { iso: 'GR', name: 'Greece', dial: '30' },
  { iso: 'HK', name: 'Hong Kong', dial: '852' },
  { iso: 'HU', name: 'Hungary', dial: '36' },
  { iso: 'ID', name: 'Indonesia', dial: '62' },
  { iso: 'IR', name: 'Iran', dial: '98' },
  { iso: 'IQ', name: 'Iraq', dial: '964' },
  { iso: 'IE', name: 'Ireland', dial: '353' },
  { iso: 'IL', name: 'Israel', dial: '972' },
  { iso: 'IT', name: 'Italy', dial: '39' },
  { iso: 'JP', name: 'Japan', dial: '81' },
  { iso: 'JO', name: 'Jordan', dial: '962' },
  { iso: 'KZ', name: 'Kazakhstan', dial: '7' },
  { iso: 'KE', name: 'Kenya', dial: '254' },
  { iso: 'KW', name: 'Kuwait', dial: '965' },
  { iso: 'LB', name: 'Lebanon', dial: '961' },
  { iso: 'MY', name: 'Malaysia', dial: '60' },
  { iso: 'MV', name: 'Maldives', dial: '960' },
  { iso: 'MT', name: 'Malta', dial: '356' },
  { iso: 'MU', name: 'Mauritius', dial: '230' },
  { iso: 'MX', name: 'Mexico', dial: '52' },
  { iso: 'MA', name: 'Morocco', dial: '212' },
  { iso: 'MM', name: 'Myanmar', dial: '95' },
  { iso: 'NL', name: 'Netherlands', dial: '31' },
  { iso: 'NZ', name: 'New Zealand', dial: '64' },
  { iso: 'NG', name: 'Nigeria', dial: '234' },
  { iso: 'NO', name: 'Norway', dial: '47' },
  { iso: 'OM', name: 'Oman', dial: '968' },
  { iso: 'PK', name: 'Pakistan', dial: '92' },
  { iso: 'PE', name: 'Peru', dial: '51' },
  { iso: 'PH', name: 'Philippines', dial: '63' },
  { iso: 'PL', name: 'Poland', dial: '48' },
  { iso: 'PT', name: 'Portugal', dial: '351' },
  { iso: 'QA', name: 'Qatar', dial: '974' },
  { iso: 'RO', name: 'Romania', dial: '40' },
  { iso: 'RU', name: 'Russia', dial: '7' },
  { iso: 'SA', name: 'Saudi Arabia', dial: '966' },
  { iso: 'SG', name: 'Singapore', dial: '65' },
  { iso: 'ZA', name: 'South Africa', dial: '27' },
  { iso: 'KR', name: 'South Korea', dial: '82' },
  { iso: 'ES', name: 'Spain', dial: '34' },
  { iso: 'LK', name: 'Sri Lanka', dial: '94' },
  { iso: 'SE', name: 'Sweden', dial: '46' },
  { iso: 'CH', name: 'Switzerland', dial: '41' },
  { iso: 'TW', name: 'Taiwan', dial: '886' },
  { iso: 'TZ', name: 'Tanzania', dial: '255' },
  { iso: 'TH', name: 'Thailand', dial: '66' },
  { iso: 'TR', name: 'Türkiye', dial: '90' },
  { iso: 'UG', name: 'Uganda', dial: '256' },
  { iso: 'UA', name: 'Ukraine', dial: '380' },
  { iso: 'UZ', name: 'Uzbekistan', dial: '998' },
  { iso: 'VN', name: 'Vietnam', dial: '84' },
];

export const COUNTRY_CODES: CountryCode[] = [...PINNED, ...REST];
export const DEFAULT_COUNTRY = 'NP';

/** The browser's country, when it is one we list, otherwise Nepal. */
export function guessCountry(): string {
  if (typeof navigator === 'undefined') return DEFAULT_COUNTRY;
  const region = (navigator.language || '').split('-')[1]?.toUpperCase();
  return COUNTRY_CODES.some((c) => c.iso === region) ? region! : DEFAULT_COUNTRY;
}

/**
 * Split a stored number like "+9779801234567" into country and local part. Longest
 * code wins, so +971 is the UAE and not +97 then 1. A number without a + keeps the
 * fallback country and all its digits.
 */
export function splitPhone(phone: string | null | undefined, fallback = DEFAULT_COUNTRY): { iso: string; local: string } {
  const value = (phone || '').trim();
  if (!value.startsWith('+')) return { iso: fallback, local: value };
  const digits = value.replace(/\D/g, '');
  const match = [...COUNTRY_CODES]
    .sort((a, b) => b.dial.length - a.dial.length)
    .find((c) => digits.startsWith(c.dial));
  if (!match) return { iso: fallback, local: value };
  // Shared codes (+1, +7): keep the fallback if it uses the same code.
  const fb = COUNTRY_CODES.find((c) => c.iso === fallback);
  const iso = fb && fb.dial === match.dial ? fb.iso : match.iso;
  return { iso, local: digits.slice(match.dial.length) };
}

/** "+977" and "9801234567" → "+9779801234567"; empty when there is no number. */
export function joinPhone(iso: string, local: string): string {
  const digits = local.replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return '';
  const dial = COUNTRY_CODES.find((c) => c.iso === iso)?.dial ?? '';
  return `+${dial}${digits}`;
}
