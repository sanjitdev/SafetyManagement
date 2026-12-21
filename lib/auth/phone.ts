/**
 * Normalize Bangladeshi mobile phone numbers to canonical E.164 (`+8801XXXXXXXXX`).
 * Accepts `+8801XXXXXXXXX`, `8801XXXXXXXXX`, or `01XXXXXXXXX`.
 */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('8801') && digits.length === 13) return `+${digits}`;
  if (digits.startsWith('01') && digits.length === 11) return `+880${digits.slice(1)}`;
  return raw;
}
