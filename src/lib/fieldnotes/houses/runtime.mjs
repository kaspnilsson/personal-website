// Private house-hunt shortlist mounted under /fieldnotes/houses. It shares the
// Fieldnotes password session (cookie path /fieldnotes) and the same server-held
// master key, but uses its own encryption context and Redis keys.
import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { sameSecret } from '../auth.mjs';

export const PREFIX = 'househunt:v1';
export const decisionKey = (id) => `${PREFIX}:decision:${id}`;
export const requestsKey = `${PREFIX}:requests`;
export const profileKey = `${PREFIX}:profile`;
export const comparisonsKey = `${PREFIX}:comparisons`;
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
  const { id, decision, reasons = [], note = '', keepNote = '' } = value ?? {};
  if (typeof id !== 'string' || !/^redfin:\d{1,12}$/.test(id)) return null;
  if (!DECISIONS.has(decision)) return null;
  if (!Array.isArray(reasons) || reasons.length > 16 || !reasons.every((r) => typeof r === 'string' && reasonIds.includes(r))) return null;
  if (typeof note !== 'string' || note.length > 2000) return null;
  if (typeof keepNote !== 'string' || keepNote.length > 2000) return null;
  return { id, decision, reasons, note: note.trim(), keepNote: keepNote.trim() };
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
export const MAX_UNSYNCED_COMPARISONS = 2000;
const WINNERS = new Set(['a', 'b', 'tie', 'neither']);
export class HouseWriteError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Timestamps are taken inside the compare-and-swap and never go backwards within a
// record, even on a worker with a slower clock. Event order is the commit order (`rev`).
const later = (a, b) => (a && a >= b ? new Date(Date.parse(a) + 1).toISOString() : b);
export function saveDecision(store, input) {
  return update(store, decisionKey(input.id), { revision: 0, state: null, events: [] }, (rec) => {
    const events = rec.events ?? [];
    const at = later(events.at(-1)?.at, new Date().toISOString());
    // Never drop history: the PC may not have synced it yet.
    if (events.length >= MAX_EVENTS_PER_HOUSE) throw new HouseWriteError('history-full');
    const event = { eventId: crypto.randomUUID(), id: input.id, decision: input.decision, reasons: input.reasons, note: input.note, at, rev: (rec.revision ?? 0) + 1, via: 'hosted' };
    rec.events = [...events, event];
    // keepNote: the note the page showed for this house (it may come from the snapshot,
    // newer than this record). The event itself carries only newly typed text.
    rec.state = input.decision === 'clear' ? null : { decision: input.decision, reasons: input.reasons, note: input.note || input.keepNote || rec.state?.note || '', at };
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
 * Field-level preference edits, last write wins per field. Each stored field keeps its own
 * timestamp so the page and the PC can compare it with the snapshot's field timestamp.
 */
export function saveProfileEdits(store, { weights = {}, gates = {} }) {
  return update(store, profileKey, { revision: 0, weights: {}, gates: {} }, (rec) => {
    const at = new Date().toISOString();
    for (const [k, value] of Object.entries(weights)) rec.weights = { ...rec.weights, [k]: { value, at } };
    for (const [k, g] of Object.entries(gates)) rec.gates = { ...rec.gates, [k]: { value: g.value, mode: g.mode, at } };
    rec.at = at;
    return rec;
  });
}

/** Browser view of a decision record: current state and ordering facts, not the full history. */
export function decisionSummary(rec, since) {
  const events = rec.events ?? [];
  return { state: rec.state ?? null, lastAt: events.at(-1)?.at ?? null, rev: rec.revision ?? 0, unsyncedNotes: events.filter((e) => e.note && e.at > since).length };
}

/** A/B pick: two distinct known listings, a winner, and up to four component tags. */
export function validateComparison(value, listingIds, componentKeys) {
  const { id, a, b, winner, why = [] } = value ?? {};
  const ok = (x) => typeof x === 'string' && /^redfin:\d{1,12}$/.test(x) && listingIds.has(x);
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (!ok(a) || !ok(b) || a === b || !WINNERS.has(winner)) return null;
  if (!Array.isArray(why) || why.length > 4 || new Set(why).size !== why.length || !why.every((k) => typeof k === 'string' && componentKeys.includes(k))) return null;
  return { id, a, b, winner, why };
}

/**
 * Append-only A/B picks. Times never go backwards within the list, so everything at or
 * before the snapshot's `syncedThrough` is already on the PC and can be dropped.
 * @param {{ get: Function, compareAndSwap: Function }} store
 * @param {{ a: string, b: string, winner: string, why: string[] }} input
 * @param {string | null} [syncedThrough]
 */
export function addComparison(store, input, syncedThrough = null) {
  let saved = null;
  return update(store, comparisonsKey, { revision: 0, comparisons: [] }, (rec) => {
    const open = (rec.comparisons ?? []).filter((c) => !syncedThrough || c.at > syncedThrough);
    const now = later(open.at(-1)?.updatedAt ?? open.at(-1)?.at ?? syncedThrough, new Date().toISOString());
    const existing = open.find((c) => c.id === input.id);
    if (existing) {
      // Same vote again: a retry, or tags added after the pick. The winner never changes, and
      // a late copy without tags never erases tags that already arrived.
      if (input.why.length) existing.why = input.why;
      existing.updatedAt = now;
      saved = existing;
    } else {
      if (open.length >= MAX_UNSYNCED_COMPARISONS) throw new HouseWriteError('picks-full');
      saved = { id: input.id, a: input.a, b: input.b, winner: input.winner, why: input.why, at: later(open.at(-1)?.at ?? syncedThrough, new Date().toISOString()), updatedAt: now, via: 'hosted' };
      open.push(saved);
    }
    rec.comparisons = open;
    return rec;
  }).then((r) => (r ? saved : null));
}

export async function liveState(store, ids) {
  const [rawDecisions, rawRequests, rawProfile, rawComparisons] = await Promise.all([
    store.getMany(ids.map(decisionKey)),
    store.get(requestsKey),
    store.get(profileKey),
    store.get(comparisonsKey),
  ]);
  const decisions = {};
  rawDecisions.forEach((raw, i) => { if (raw) decisions[ids[i]] = JSON.parse(raw); });
  return {
    decisions,
    requests: rawRequests ? JSON.parse(rawRequests).requests ?? [] : [],
    profileEdits: rawProfile ? JSON.parse(rawProfile) : null,
    comparisons: rawComparisons ? JSON.parse(rawComparisons).comparisons ?? [] : [],
  };
}
