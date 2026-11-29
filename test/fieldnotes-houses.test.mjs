import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/lib/fieldnotes/storage.mjs';
import { decryptHouses, validSyncSignature, validateDecision, saveDecision, addCrawlRequest, saveProfileEdits, liveState } from '../src/lib/fieldnotes/houses/runtime.mjs';

const master = randomBytes(32);
const reasons = ['too-far', 'views'];

function encrypt(value, info = 'houses-catalog-v1') {
  const key = Buffer.from(hkdfSync('sha256', master, Buffer.from('fieldnotes'), Buffer.from(info), 32));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return { version: 1, iv: iv.toString('base64url'), tag: c.getAuthTag().toString('base64url'), ciphertext: ciphertext.toString('base64url') };
}
const signed = (ts) => {
  const key = createHmac('sha256', master).update('fieldnotes/houses/sync-key/v1').digest();
  return new Request('https://x/fieldnotes/houses/api/listings', { headers: { 'x-house-sync': `v1.${ts}.${createHmac('sha256', key).update(`houses/sync/v1:${ts}`).digest('base64url')}` } });
};

test('houses catalog uses its own encryption context', () => {
  assert.deepEqual(decryptHouses(encrypt({ a: 1 }), master), { a: 1 });
  assert.throws(() => decryptHouses(encrypt({ a: 1 }, 'catalog-v1'), master));
});

test('sync signature must be fresh and keyed to the master secret', () => {
  const now = Date.now();
  assert.equal(validSyncSignature(signed(Math.floor(now / 1000)), master, now), true);
  assert.equal(validSyncSignature(signed(Math.floor(now / 1000) - 900), master, now), false);
  assert.equal(validSyncSignature(signed(Math.floor(now / 1000)), randomBytes(32), now), false);
  assert.equal(validSyncSignature(new Request('https://x'), master, now), false);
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
  assert.equal(live.profileEdits.weights.drive, 30);
  assert.equal(live.decisions['redfin:2'], undefined);
});
