// Spin reminder wording helpers: the exact end time, sensible variable defaults, and the preview.
import assert from 'node:assert/strict';
import { fmtDate, guessParams, previewBody } from '../src/lib/spin/preview.ts';

// exact time in the shop's time zone (Karachi is UTC+5), 12-hour clock with AM/PM
assert.equal(fmtDate('2026-12-09T13:40:00Z', 'Asia/Karachi'), '9 Dec, 6:40 PM');
assert.equal(fmtDate('2026-12-09T04:05:00Z', 'Asia/Karachi'), '9 Dec, 9:05 AM');
assert.equal(fmtDate(null, 'Asia/Karachi'), ''); assert.equal(fmtDate('nonsense', 'Asia/Karachi'), ''); assert.equal(fmtDate('2026-12-09T13:40:00Z', 'Not/AZone'), '');

// the user's real template: name, prize, then the END TIME after "Yeh offer"
const gift = 'Aslamualukum {{1}},\n\nAap ne DAHAB ke wheel par "{{2}}" jeeta tha. Koi bhi 2 item cart mein dalein aur doosra bilkul free lein.\n\nYeh offer {{3}} tak hai.\n\nShukriya, DAHAB';
assert.deepEqual(guessParams(gift, 3), ['{{customer_name}}', '{{prize}}', '{{expires}}'], 'a variable followed by "tak" is the end time, not the code');
const withCode = 'Salam {{1}}, aap ka "{{2}}" ready hai. Code: {{3}}. Valid until {{4}}.';
assert.deepEqual(guessParams(withCode, 4), ['{{customer_name}}', '{{prize}}', '{{coupon_code}}', '{{expires}}']);
assert.deepEqual(guessParams('Hi {{1}}', 1), ['{{customer_name}}']);
assert.deepEqual(guessParams('{{1}} {{2}} {{3}} {{4}}', 4).sort(), ['{{coupon_code}}', '{{customer_name}}', '{{expires}}', '{{prize}}'], 'with no clues every value is still used once');
assert.equal(guessParams('x', 0).length, 0);

// preview with sample values; empty slots show an ellipsis
const sample = { customer_name: 'Ayesha', prize: 'BUY 2 GET 1 FREE', coupon_code: 'DAHAB-AB12CD', expires: '9 Dec, 6:40 PM' };
const out = previewBody(gift, ['{{customer_name}}', '{{prize}}', '{{expires}}'], sample);
assert.ok(out.includes('Aslamualukum Ayesha,') && out.includes('"BUY 2 GET 1 FREE"') && out.includes('Yeh offer 9 Dec, 6:40 PM tak hai.'));
assert.ok(previewBody('A {{1}} B', [''], sample).includes('A … B'));
console.log('spin preview tests passed');

import { explainWaFailure } from '../src/lib/spin/preview.ts';
assert.match(explainWaFailure('(#131049) In order to maintain a healthy ecosystem engagement, the message failed to be delivered.', '131049'), /protect people from too many offers/);
assert.match(explainWaFailure(null, '131026'), /not be on WhatsApp/);
assert.equal(explainWaFailure('Something odd', null), 'Something odd');
