// Private house-hunt shortlist mounted under /fieldnotes/houses. It shares the
// Fieldnotes password session (cookie path /fieldnotes) and the same server-held
// master key, but uses its own encryption context and Redis keys.
import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { sameSecret } from '../auth.mjs';

export const PREFIX = 'househunt:v1';
export const decisionKey = (id) => `${PREFIX}:decision:${id}`;
export const requestsKey = `${PREFIX}:requests`;
export const profileKey = `${PREFIX}:profile`;
const DECISIONS = new Set(['save', 'watch', 'pass', 'clear']);

export function decryptHouses(envelope, master) {
  if (envelope?.version !== 1) throw new Error('Unsupported private catalog.');
  const key = Buffer.from(hkdfSync('sha256', master, Buffer.from('fieldnotes'), Buffer.from('houses-catalog-v1'), 32));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]).toString('utf8'));
}

/**
 * Machine sync from Kasper's PC. The header signs the method, host, path, a fresh
 * timestamp and a random nonce with a key derived from the master secret. Returns the
 * nonce when the signature is valid; the caller must consume it once (consumeSyncNonce).
 */
export function syncSignatureNonce(request, master, now = Date.now()) {
  const header = request.headers.get('x-house-sync') ?? '';
  const match = /^v2\.(\d{10})\.([A-Za-z0-9_-]{22,64})\.([A-Za-z0-9_-]{43})$/.exec(header);
  if (!match || Math.abs(now / 1000 - Number(match[1])) > 300) return null;
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? url.host;
  const key = createHmac('sha256', master).update('fieldnotes/houses/sync-key/v1').digest();
  const expected = createHmac('sha256', key).update(`houses/sync/v2:${request.method}:${host}:${url.pathname}:${match[1]}:${match[2]}`).digest('base64url');
  return sameSecret(match[3], expected) ? match[2] : null;
}

/** One use per nonce: set-if-absent with an expiry longer than the timestamp window. */
export function consumeSyncNonce(store, nonce) {
  return store.compareAndSwap(`${PREFIX}:sync-nonce:${nonce}`, null, '1', 900);
}

export function validateDecision(value, reasonIds) {
  const { id, decision, reasons = [], note = '' } = value ?? {};
  if (typeof id !== 'string' || !/^redfin:\d{1,12}$/.test(id)) return null;
  if (!DECISIONS.has(decision)) return null;
  if (!Array.isArray(reasons) || reasons.length > 16 || !reasons.every((r) => typeof r === 'string' && reasonIds.includes(r))) return null;
  if (typeof note !== 'string' || note.length > 2000) return null;
  return { id, decision, reasons, note: note.trim() };
}

async function update(store, key, fallback, mutate) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = await store.get(key);
    const previous = raw ? JSON.parse(raw) : fallback;
    const next = mutate(structuredClone(previous));
    next.revision = (previous.revision ?? 0) + 1;
    if (await store.compareAndSwap(key, raw, JSON.stringify(next))) return next;
  }
  return null;
}

export const MAX_EVENTS_PER_HOUSE = 500;
export const MAX_PENDING_REQUESTS = 100;
export class HouseWriteError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Timestamps are taken inside the compare-and-swap, so a retried write gets a time later
// than any event already committed. Event order in the array is the commit order.
export function saveDecision(store, input) {
  return update(store, decisionKey(input.id), { revision: 0, state: null, events: [] }, (rec) => {
    const at = new Date().toISOString();
    const events = rec.events ?? [];
    // Never drop history: the PC may not have synced it yet.
    if (events.length >= MAX_EVENTS_PER_HOUSE) throw new HouseWriteError('history-full');
    const event = { eventId: crypto.randomUUID(), id: input.id, decision: input.decision, reasons: input.reasons, note: input.note, at, rev: (rec.revision ?? 0) + 1, via: 'hosted' };
    rec.events = [...events, event];
    rec.state = input.decision === 'clear' ? null : { decision: input.decision, reasons: input.reasons, note: input.note || rec.state?.note || '', at };
    return rec;
  });
}

/** Requests the PC has already processed (listed in the snapshot) are pruned; pending ones never are. */
export function addCrawlRequest(store, { note, zips }, doneIds = []) {
  const done = new Set(doneIds);
  const request = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), status: 'pending', note, zips, listingIds: [], via: 'hosted' };
  return update(store, requestsKey, { revision: 0, requests: [] }, (rec) => {
    const open = (rec.requests ?? []).filter((r) => !done.has(r.id));
    if (open.length >= MAX_PENDING_REQUESTS) throw new HouseWriteError('queue-full');
    rec.requests = [...open, request];
    return rec;
  }).then((r) => (r ? request : null));
}

/**
 * Field-level preference edits. Each changed field carries the value the page loaded
 * (`base`); if another tab has since stored a different value for that field, reject.
 */
export function saveProfileEdits(store, { weights = {}, gates = {}, base = {} }) {
  return update(store, profileKey, { revision: 0, weights: {}, gates: {} }, (rec) => {
    const stale = (stored, loaded) => stored !== undefined && JSON.stringify(stored) !== JSON.stringify(loaded);
    for (const [k, v] of Object.entries(weights)) {
      if (stale(rec.weights?.[k], base.weights?.[k])) throw new HouseWriteError('stale');
      rec.weights = { ...rec.weights, [k]: v };
    }
    for (const [k, v] of Object.entries(gates)) {
      if (stale(rec.gates?.[k], base.gates?.[k])) throw new HouseWriteError('stale');
      rec.gates = { ...rec.gates, [k]: v };
    }
    rec.at = new Date().toISOString();
    return rec;
  });
}

export async function liveState(store, ids) {
  const [rawDecisions, rawRequests, rawProfile] = await Promise.all([
    store.getMany(ids.map(decisionKey)),
    store.get(requestsKey),
    store.get(profileKey),
  ]);
  const decisions = {};
  rawDecisions.forEach((raw, i) => { if (raw) decisions[ids[i]] = JSON.parse(raw); });
  return { decisions, requests: rawRequests ? JSON.parse(rawRequests).requests ?? [] : [], profileEdits: rawProfile ? JSON.parse(rawProfile) : null };
}
