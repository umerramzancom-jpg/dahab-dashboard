// Common ISO 4217 currencies. Display names are for the picker only; amounts are NEVER converted between currencies.
export const CURRENCY_LIST: [string, string][] = [
  ['PKR', 'Pakistani Rupee'], ['USD', 'US Dollar'], ['EUR', 'Euro'], ['GBP', 'British Pound'], ['AED', 'UAE Dirham'], ['SAR', 'Saudi Riyal'],
  ['INR', 'Indian Rupee'], ['BDT', 'Bangladeshi Taka'], ['LKR', 'Sri Lankan Rupee'], ['NPR', 'Nepalese Rupee'], ['AFN', 'Afghan Afghani'],
  ['CAD', 'Canadian Dollar'], ['AUD', 'Australian Dollar'], ['NZD', 'New Zealand Dollar'], ['SGD', 'Singapore Dollar'], ['MYR', 'Malaysian Ringgit'],
  ['IDR', 'Indonesian Rupiah'], ['PHP', 'Philippine Peso'], ['THB', 'Thai Baht'], ['VND', 'Vietnamese Dong'], ['CNY', 'Chinese Yuan'], ['JPY', 'Japanese Yen'],
  ['KRW', 'South Korean Won'], ['HKD', 'Hong Kong Dollar'], ['TRY', 'Turkish Lira'], ['EGP', 'Egyptian Pound'], ['QAR', 'Qatari Riyal'], ['KWD', 'Kuwaiti Dinar'],
  ['BHD', 'Bahraini Dinar'], ['OMR', 'Omani Rial'], ['JOD', 'Jordanian Dinar'], ['ZAR', 'South African Rand'], ['NGN', 'Nigerian Naira'], ['KES', 'Kenyan Shilling'],
  ['CHF', 'Swiss Franc'], ['SEK', 'Swedish Krona'], ['NOK', 'Norwegian Krone'], ['DKK', 'Danish Krone'], ['PLN', 'Polish Zloty'], ['RUB', 'Russian Ruble'],
  ['BRL', 'Brazilian Real'], ['MXN', 'Mexican Peso'], ['ARS', 'Argentine Peso'], ['CLP', 'Chilean Peso'], ['COP', 'Colombian Peso'],
];
export const CURRENCY_CODES = CURRENCY_LIST.map(([c]) => c);
export const INDUSTRY_SUGGESTIONS = ['Jewelry & accessories', 'Fashion & apparel', 'Beauty & personal care', 'Home & decor', 'Electronics & gadgets', 'Health & wellness', 'Food & beverage', 'Toys & kids', 'Sports & outdoors', 'Pets', 'Digital products', 'Services', 'Other'];
export const FALLBACK_TIMEZONES = ['Asia/Karachi', 'UTC', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'Europe/Istanbul', 'Africa/Cairo', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto', 'Australia/Sydney'];
