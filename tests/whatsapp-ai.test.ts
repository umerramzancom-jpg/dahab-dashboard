import assert from 'node:assert/strict';
import { buildReplyPrompt, parseReplies, parseReplyRequest, trimThread, REPLY_SYSTEM } from '../src/lib/whatsapp/ai.ts';

const facts = { storeName: 'Dahab', currency: 'PKR', customerName: 'Ayesha', messages: [{ direction: 'in' as const, body: 'Mera order kab ayega?', at: '2026-12-05T08:00:00Z' }], orders: [{ ref: '714', date: '2026-12-05', status: 'confirmed', payment: 'unpaid', total: 1948, items: ['1 x Ring'] }] };

// request parsing: unknown values fall back, free text is cut and cleaned
const r = parseReplyRequest({ mode: 'x', intent: 'status', instruction: '  ek  din\nlagega  ', tone: 'loud', draft: 'hi' });
assert.equal(r.mode, 'suggest'); assert.equal(r.tone, 'friendly'); assert.ok(r.intent.includes('ek din lagega'));
assert.equal(parseReplyRequest({ mode: 'improve', draft: 'abc' }).mode, 'improve');

// prompt: facts and thread are present, customer text is labelled data, roman urdu rules are in the system text
const p = buildReplyPrompt(facts, r);
assert.ok(p.includes('CUSTOMER: Mera order kab ayega?') && p.includes('"order":"714"') && p.includes('untrusted'));
assert.ok(REPLY_SYSTEM.includes('ROMAN URDU') && REPLY_SYSTEM.includes('Never promise'));

// thread trimming keeps the newest messages in order and drops empty ones
const many = Array.from({ length: 30 }, (_, i) => ({ direction: 'in' as const, body: i === 5 ? '   ' : `m${i}`, at: String(i) }));
const t = trimThread(many); assert.equal(t.length, 14); assert.equal(t[13].body, 'm29'); assert.equal(t[0].body, 'm16');

// reply validation
const ok = parseReplies('{"replies":[{"label":"Direct","text":"Ji, aap ka order 714 confirmed hai."},{"label":"Warm","text":"Shukriya! Order confirmed hai."},{"label":"Short","text":"Ji confirmed hai."},{"label":"Extra","text":"x"}]}', 'suggest');
assert.ok(ok.ok && ok.replies.length === 3);
const one = parseReplies('{"replies":[{"text":"a"},{"text":"b"}]}', 'improve'); assert.ok(one.ok && one.replies.length === 1 && one.replies[0].label === 'Reply');
for (const bad of ['no json', '{"replies":[]}', '{"replies":[{"text":""}]}', '{"replies":[{"text":"visit https://evil.example now"}]}', '{"replies":[{"text":"apna OTP bhej dein"}]}', `{"replies":[{"text":"${'a'.repeat(700)}"}]}`]) assert.equal(parseReplies(bad, 'suggest').ok, false, bad.slice(0, 30));
console.log('whatsapp ai tests passed');
