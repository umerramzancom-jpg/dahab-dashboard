// Who is this customer? Normalisation of the identifiers used to recognise the same person across orders. Pure functions, no I/O.
// The matching RULES live in the database function crm_link_orders (atomic, tested in tests/crm.test.sql); these functions only make the inputs comparable.
type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** Lower-cased, trimmed email, or null when it is not a plausible address. Plus-addressing is NOT stripped (a+1@x and a@x may be different people). */
export function normalizeEmail(v: unknown): string | null {
  const e = str(v).trim().toLowerCase();
  if (e.length < 5 || e.length > 320 || /\s/.test(e)) return null;
  return /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e) ? e : null;
}

/** E.164 phone number (+923001234567) or null. Numbers without a country code are read as Pakistani (the default market). */
export function normalizePhone(v: unknown, defaultCountryCode = '92'): string | null {
  let d = str(v).trim();
  if (!d) return null;
  const plus = d.startsWith('+');
  d = d.replace(/[^\d]/g, '');
  if (!d) return null;
  if (!plus && d.startsWith('00')) d = d.slice(2);
  else if (!plus && d.startsWith('0')) d = defaultCountryCode + d.slice(1);
  else if (!plus && !d.startsWith(defaultCountryCode) && d.length <= 10) d = defaultCountryCode + d;
  if (d.length < 8 || d.length > 15 || d.startsWith('0')) return null;
  // Pakistani mobile numbers are +92 3XX XXXXXXX (12 digits) and landlines are shorter: reject obvious junk like 0000000000 or 1111111
  if (d.startsWith('92') && (d.length < 11 || d.length > 12)) return null;
  if (/^(\d)\1+$/.test(d.replace(/^92/, ''))) return null;
  return '+' + d;
}

export interface CustomerBlock {
  woo_customer_id: string; name: string; email: string; email_normalized: string; phone: string; phone_normalized: string;
  billing: Obj; shipping: Obj; city: string; country: string;
}
const addr = (a: Obj) => {
  const o: Obj = {};
  for (const k of ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'phone']) { const s = str(a[k]).trim().slice(0, 200); if (s) o[k] = s; }
  return o;
};
const person = (a: Obj) => [str(a.first_name).trim(), str(a.last_name).trim()].filter(Boolean).join(' ').slice(0, 200);

/** Customer details of one WooCommerce order. Guests have no account id; the billing email/phone identify them. */
export function customerFromOrder(o: Obj): CustomerBlock {
  const b = (o.billing && typeof o.billing === 'object' ? o.billing : {}) as Obj, s = (o.shipping && typeof o.shipping === 'object' ? o.shipping : {}) as Obj;
  const id = Number(o.customer_id);
  const phone = str(b.phone).trim() || str(s.phone).trim();
  const email = str(b.email).trim();
  return {
    woo_customer_id: Number.isFinite(id) && id > 0 ? String(Math.trunc(id)) : '',
    name: person(b) || person(s), email: email.slice(0, 320), email_normalized: normalizeEmail(email) ?? '',
    phone: phone.slice(0, 40), phone_normalized: normalizePhone(phone) ?? '',
    billing: addr(b), shipping: addr(s), city: str(b.city).trim() || str(s.city).trim(), country: (str(b.country).trim() || str(s.country).trim()).slice(0, 2).toUpperCase(),
  };
}
