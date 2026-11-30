import assert from 'node:assert/strict';
import { campaignSchema, forgotSchema, loginSchema, metricSchema, productSchema, profileSchema, projectSchema, resetSchema, signupSchema } from '../src/lib/schemas.ts';

const msgs = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => (r.success ? [] : r.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`));

// auth
assert.equal(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success, true);
assert.ok(msgs(loginSchema.safeParse({ email: 'nope', password: '' })).includes('email: Enter a valid email'));
assert.ok(msgs(loginSchema.safeParse({ email: 'a@b.co', password: '' })).includes('password: Enter your password'));
assert.ok(msgs(signupSchema.safeParse({ fullName: 'A', email: 'a@b.co', password: '1234567' })).length === 2);
assert.equal(signupSchema.safeParse({ fullName: 'Umer K', email: 'a@b.co', password: '12345678' }).success, true);
assert.ok(msgs(signupSchema.safeParse({ fullName: 'Umer K', email: 'a@b.co', password: 'x'.repeat(73) })).some((m) => m.startsWith('password')));
assert.equal(forgotSchema.safeParse({ email: 'a@b.co' }).success, true);
assert.deepEqual(msgs(resetSchema.safeParse({ password: '12345678', confirm: '1234567x' })), ['confirm: Passwords do not match']);
assert.equal(resetSchema.safeParse({ password: '12345678', confirm: '12345678' }).success, true);
assert.equal(profileSchema.safeParse({ fullName: 'Umer', businessName: '', currency: 'PKR' }).success, true);
assert.equal(profileSchema.safeParse({ fullName: 'Umer', businessName: '', currency: 'XYZ' }).success, false);

// product
const prod = { name: 'Ring', sku: '', category: '', sellingPrice: '700', imageUrl: '', status: 'active' as const };
assert.equal(productSchema.safeParse(prod).success, true);
assert.equal(productSchema.safeParse({ ...prod, sellingPrice: '' }).success, false);
assert.equal(productSchema.safeParse({ ...prod, sellingPrice: '-1' }).success, false);
assert.equal(productSchema.safeParse({ ...prod, sellingPrice: 'abc' }).success, false);
assert.equal(productSchema.safeParse({ ...prod, sellingPrice: '0' }).success, true);
assert.equal(productSchema.safeParse({ ...prod, imageUrl: 'javascript:alert(1)' }).success, false);
assert.equal(productSchema.safeParse({ ...prod, imageUrl: 'https://x.co/a.png' }).success, true);
assert.equal(productSchema.safeParse({ ...prod, name: '   ' }).success, false);

// campaign
const camp = { name: 'C', productId: '', objective: '', budgetType: 'ABO' as const, status: 'draft' as const, startDate: '2026-11-01', endDate: '2026-11-30', winningMultiplier: '2', minPurchases: '10', minSpend: '0', minDays: '3' };
assert.equal(campaignSchema.safeParse(camp).success, true);
assert.deepEqual(msgs(campaignSchema.safeParse({ ...camp, endDate: '2026-10-01' })), ['endDate: End date is before start date']);
assert.equal(campaignSchema.safeParse({ ...camp, winningMultiplier: '0' }).success, false);
assert.equal(campaignSchema.safeParse({ ...camp, minPurchases: '2.5' }).success, false);
assert.equal(campaignSchema.safeParse({ ...camp, startDate: '', endDate: '' }).success, true);

// ad metrics
const met = { date: '2026-11-01', campaignId: 'c', adSetId: '', adId: '', productId: '', spend: '10', impressions: '1000', reach: '800', clicks: '20', lpv: '15', atc: '2', ic: '1', purchases: '1', value: '700', refunds: '0', cancelled: '0', rto: '0' };
assert.equal(metricSchema.safeParse(met).success, true);
assert.equal(metricSchema.safeParse({ ...met, campaignId: '' }).success, false);
assert.equal(metricSchema.safeParse({ ...met, impressions: '-5' }).success, false);
assert.equal(metricSchema.safeParse({ ...met, purchases: '1.5' }).success, false);
assert.equal(metricSchema.safeParse({ ...met, spend: '' }).success, false);
// project form
const proj = { name: 'DAHAB Jewelry', websiteUrl: 'https://dahab.example', businessName: 'DAHAB', industry: 'Jewelry & accessories', description: 'Artificial jewelry', currency: 'PKR', timezone: 'Asia/Karachi' };
assert.equal(projectSchema.safeParse(proj).success, true);
assert.equal(projectSchema.safeParse({ ...proj, websiteUrl: '', businessName: '', industry: '', description: '' }).success, true);   // everything but name, currency and time zone is optional
assert.equal(projectSchema.safeParse({ ...proj, name: '   ' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, name: 'x'.repeat(121) }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, websiteUrl: 'javascript:alert(1)' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, websiteUrl: 'ftp://x.example' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, websiteUrl: 'shop.example' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, websiteUrl: 'https://has space.example' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, currency: 'XYZ' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, currency: 'pkr' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, timezone: '' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, timezone: 'Mars/Phobos' }).success, false);
assert.equal(projectSchema.safeParse({ ...proj, description: 'x'.repeat(1001) }).success, false);
console.log('all schema tests passed');
