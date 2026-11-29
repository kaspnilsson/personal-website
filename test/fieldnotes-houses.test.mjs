import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/lib/fieldnotes/storage.mjs';
import { decryptHouses, syncSignatureNonce, consumeSyncNonce, validateDecision, saveDecision, addCrawlRequest, saveProfileEdits, liveState, decisionSummary, HouseWriteError, MAX_PENDING_REQUESTS, validateComparison, addComparison } from '../src/lib/fieldnotes/houses/runtime.mjs';

const master = randomBytes(32);
const reasons = ['too-far', 'views'];

function encrypt(value, info = 'houses-catalog-v1') {
  const key = Buffer.from(hkdfSync('sha256', master, Buffer.from('fieldnotes'), Buffer.from(info), 32));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return { version: 1, iv: iv.toString('base64url'), tag: c.getAuthTag().toString('base64url'), ciphertext: ciphertext.toString('base64url') };
}
const URL_ = 'https://www.kasptrax.com/fieldnotes/houses/api/listings';
const signed = (ts, { nonce = 'n'.repeat(24), url = URL_, method = 'GET', key = master } = {}) => {
  const k = createHmac('sha256', key).update('fieldnotes/houses/sync-key/v1').digest();
  const u = new URL(url);
  const mac = createHmac('sha256', k).update(`houses/sync/v2:${method}:${u.host}:${u.pathname}:${ts}:${nonce}`).digest('base64url');
  return new Request(URL_, { method: 'GET', headers: { 'x-house-sync': `v2.${ts}.${nonce}.${mac}` } });
};

test('houses catalog uses its own encryption context', () => {
  assert.deepEqual(decryptHouses(encrypt({ a: 1 }), master), { a: 1 });
  assert.throws(() => decryptHouses(encrypt({ a: 1 }, 'catalog-v1'), master));
});

test('sync signature must be fresh, bound to host and path, keyed to the master secret, and single-use', async () => {
  const now = Date.now();
  const ts = Math.floor(now / 1000);
  assert.equal(syncSignatureNonce(signed(ts), master, now), 'n'.repeat(24));
  assert.equal(syncSignatureNonce(signed(ts - 900), master, now), null);
  assert.equal(syncSignatureNonce(signed(ts, { key: randomBytes(32) }), master, now), null);
  assert.equal(syncSignatureNonce(signed(ts, { url: 'https://evil.example/fieldnotes/houses/api/listings' }), master, now), null);
  assert.equal(syncSignatureNonce(signed(ts, { url: 'https://www.kasptrax.com/fieldnotes/houses/api/decision' }), master, now), null);
  assert.equal(syncSignatureNonce(signed(ts, { method: 'POST' }), master, now), null);
  assert.equal(syncSignatureNonce(new Request('https://x'), master, now), null);
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-nonce-')));
  assert.equal(await consumeSyncNonce(store, 'n'.repeat(24)), true);
  assert.equal(await consumeSyncNonce(store, 'n'.repeat(24)), false);
});

test('decision validation rejects unknown ids, decisions and reasons', () => {
  assert.ok(validateDecision({ id: 'redfin:123', decision: 'save', reasons: ['views'], note: ' nice ' }, reasons));
  assert.equal(validateDecision({ id: 'evil', decision: 'save' }, reasons), null);
  assert.equal(validateDecision({ id: 'redfin:1', decision: 'buy' }, reasons), null);
  assert.equal(validateDecision({ id: 'redfin:1', decision: 'save', reasons: ['made-up'] }, reasons), null);
  assert.equal(validateDecision({ id: 'redfin:1', decision: 'save', note: 'x'.repeat(2001) }, reasons), null);
});

test('decisions, crawl requests and preference edits persist with history', async () => {
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-')));
  await saveDecision(store, { id: 'redfin:1', decision: 'save', reasons: ['views'], note: 'great light' });
  await saveDecision(store, { id: 'redfin:1', decision: 'clear', reasons: [], note: '' });
  await addCrawlRequest(store, { note: 'add Holladay', zips: ['84117'] });
  await saveProfileEdits(store, { weights: { drive: 30 }, gates: {} });
  const live = await liveState(store, ['redfin:1', 'redfin:2']);
  assert.equal(live.decisions['redfin:1'].state, null);
  assert.equal(live.decisions['redfin:1'].events.length, 2);
  assert.equal(live.decisions['redfin:1'].events[0].note, 'great light');
  assert.equal(live.requests[0].zips[0], '84117');
  assert.equal(live.profileEdits.weights.drive.value, 30);
  assert.equal(live.decisions['redfin:2'], undefined);
});

test('history is never trimmed, processed crawl requests are pruned and the pending queue is bounded', async () => {
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-')));
  for (let i = 0; i < 60; i++) await saveDecision(store, { id: 'redfin:9', decision: i % 2 ? 'save' : 'pass', reasons: [], note: `n${i}` });
  const live = await liveState(store, ['redfin:9']);
  assert.equal(live.decisions['redfin:9'].events.length, 60);
  assert.equal(live.decisions['redfin:9'].events[0].note, 'n0');
  assert.deepEqual(live.decisions['redfin:9'].events.map((e) => e.rev), Array.from({ length: 60 }, (_, i) => i + 1));
  const first = await addCrawlRequest(store, { note: 'a', zips: [] });
  for (let i = 1; i < MAX_PENDING_REQUESTS; i++) await addCrawlRequest(store, { note: `r${i}`, zips: [] });
  await assert.rejects(addCrawlRequest(store, { note: 'over', zips: [] }), HouseWriteError);
  await addCrawlRequest(store, { note: 'after-sync', zips: [] }, [first.id]);
  const { requests } = await liveState(store, []);
  assert.equal(requests.length, MAX_PENDING_REQUESTS);
  assert.ok(!requests.some((r) => r.id === first.id));
});

test('preference edits are per field with their own timestamps', async () => {
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-')));
  await saveProfileEdits(store, { weights: { drive: 30 } });
  await saveProfileEdits(store, { gates: { minBeds: { value: 4, mode: 'hard' } } });
  const { profileEdits } = await liveState(store, []);
  assert.equal(profileEdits.weights.drive.value, 30);
  assert.equal(profileEdits.gates.minBeds.value, 4);
  // Editing the gate did not touch the weight's own timestamp.
  assert.ok(profileEdits.weights.drive.at <= profileEdits.gates.minBeds.at);
});

test('decision times never go backwards, quick actions keep the shown note, browser gets summaries', async () => {
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-')));
  await saveDecision(store, { id: 'redfin:5', decision: 'save', reasons: [], note: 'first', keepNote: '' });
  // Simulate a prior commit stamped in the future (a faster worker clock).
  const raw = JSON.parse(await store.get('househunt:v1:decision:redfin:5'));
  raw.events[0].at = '2999-01-01T00:00:00.000Z';
  await store.compareAndSwap('househunt:v1:decision:redfin:5', await store.get('househunt:v1:decision:redfin:5'), JSON.stringify(raw));
  await saveDecision(store, { id: 'redfin:5', decision: 'watch', reasons: [], note: '', keepNote: 'newer note from snapshot' });
  const rec = (await liveState(store, ['redfin:5'])).decisions['redfin:5'];
  assert.ok(rec.events[1].at > rec.events[0].at);
  assert.equal(rec.events[1].note, '');
  assert.equal(rec.state.note, 'newer note from snapshot');
  const sum = decisionSummary(rec, '2000-01-01T00:00:00Z');
  assert.deepEqual(Object.keys(sum).sort(), ['lastAt', 'rev', 'state', 'unsyncedNotes']);
  assert.equal(sum.unsyncedNotes, 1);
  assert.equal(sum.lastAt, rec.events[1].at);
});

test('A/B picks validate, upsert by client id, and drop entries the PC has synced', async () => {
  const ids = new Set(['redfin:1', 'redfin:2', 'redfin:3']);
  const comps = ['drive', 'size'];
  const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  assert.ok(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: ['drive'] }, ids, comps));
  assert.equal(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: ['drive', 'drive'] }, ids, comps), null);
  assert.equal(validateComparison({ a: 'redfin:1', b: 'redfin:2', winner: 'a' }, ids, comps), null);
  assert.equal(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:1', winner: 'a' }, ids, comps), null);
  assert.equal(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:9', winner: 'a' }, ids, comps), null);
  assert.equal(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'both' }, ids, comps), null);
  assert.equal(validateComparison({ id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: ['made-up'] }, ids, comps), null);
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'houses-')));
  const first = await addComparison(store, { id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: [] });
  const retry = await addComparison(store, { id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: ['size'] });
  assert.equal(retry.id, first.id);
  // A late, tag-less copy of the same vote keeps the tags.
  await addComparison(store, { id: uid(1), a: 'redfin:1', b: 'redfin:2', winner: 'a', why: [] });
  const second = await addComparison(store, { id: uid(2), a: 'redfin:2', b: 'redfin:3', winner: 'tie', why: [] });
  assert.ok(second.at > first.at);
  let { comparisons } = await liveState(store, []);
  assert.deepEqual(comparisons.map((c) => [c.winner, c.why]), [['a', ['size']], ['tie', []]]);
  await addComparison(store, { id: uid(3), a: 'redfin:1', b: 'redfin:3', winner: 'b', why: [] }, first.at);
  ({ comparisons } = await liveState(store, []));
  assert.deepEqual(comparisons.map((c) => c.winner), ['tie', 'b']);
});
