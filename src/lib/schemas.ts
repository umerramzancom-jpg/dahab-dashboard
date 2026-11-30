import { z } from 'zod';
import { CURRENCY_CODES } from './currencies.ts';
import { isValidTimeZone } from './dates.ts';
const password = z.string().min(8, 'At least 8 characters').max(72, 'At most 72 characters');
export const loginSchema = z.object({ email: z.string().email('Enter a valid email'), password: z.string().min(1, 'Enter your password') });
export const signupSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name').max(100),
  email: z.string().email('Enter a valid email'), password,
});
export const forgotSchema = z.object({ email: z.string().email('Enter a valid email') });
export const resetSchema = z.object({ password, confirm: z.string() }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });
export const profileSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name').max(100),
  businessName: z.string().trim().max(120).optional(),
  currency: z.string().refine((v) => CURRENCY_CODES.includes(v), 'Choose a currency'),
});

const money = (msg: string) => z.string().refine((v) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0, msg);
export const productSchema = z.object({
  name: z.string().trim().min(1, 'Enter a product name').max(150),
  sku: z.string().trim().max(60),
  category: z.string().trim().max(80),
  sellingPrice: money('Enter a selling price of 0 or more'),
  imageUrl: z.string().trim().refine((v) => v === '' || /^https?:\/\//.test(v), 'Must start with http:// or https://'),
  status: z.enum(['active', 'inactive']),
});

const dateStr = z.string().refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Use a valid date');
const nonNeg = (msg: string) => z.string().refine((v) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0, msg);
const nonNegInt = (msg: string) => z.string().refine((v) => v.trim() !== '' && /^\d+$/.test(v.trim()), msg);
export const campaignSchema = z.object({
  name: z.string().trim().min(1, 'Enter a campaign name').max(150),
  productId: z.string(), objective: z.string().trim().max(200),
  budgetType: z.enum(['ABO', 'CBO']), status: z.enum(['draft', 'active', 'paused', 'completed']),
  startDate: dateStr, endDate: dateStr,
  winningMultiplier: z.string().refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, 'Must be greater than 0'),
  minPurchases: nonNegInt('Whole number, 0 or more'), minSpend: nonNeg('0 or more'), minDays: nonNegInt('Whole number, 0 or more'),
}).refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { path: ['endDate'], message: 'End date is before start date' });

const cnt = nonNegInt('Whole number, 0 or more');
export const metricSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
  campaignId: z.string().min(1, 'Choose a campaign'), adSetId: z.string(), adId: z.string(), productId: z.string(),
  spend: nonNeg('0 or more'), impressions: cnt, reach: cnt, clicks: cnt, lpv: cnt, atc: cnt, ic: cnt, purchases: cnt,
  value: nonNeg('0 or more'), refunds: nonNeg('0 or more'), cancelled: cnt, rto: cnt,
});

export const projectSchema = z.object({
  name: z.string().trim().min(1, 'Enter a project name').max(120, 'At most 120 characters'),
  websiteUrl: z.string().trim().max(300, 'At most 300 characters').refine((v) => v === '' || /^https?:\/\/[^\s]+$/.test(v), 'Must start with http:// or https://'),
  businessName: z.string().trim().max(120, 'At most 120 characters'),
  industry: z.string().trim().max(80, 'At most 80 characters'),
  description: z.string().trim().max(1000, 'At most 1000 characters'),
  currency: z.string().refine((v) => CURRENCY_CODES.includes(v), 'Choose a currency'),
  timezone: z.string().min(1, 'Choose a time zone').refine(isValidTimeZone, 'Unknown time zone'),
});
