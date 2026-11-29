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

/** Machine sync from Kasper's PC: HMAC over a fresh timestamp with a key derived from the master secret. */
export function validSyncSignature(request, master, now = Date.now()) {
  const header = request.headers.get('x-house-sync') ?? '';
  const match = /^v1\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(header);
  if (!match || Math.abs(now / 1000 - Number(match[1])) > 300) return false;
  const key = createHmac('sha256', master).update('fieldnotes/houses/sync-key/v1').digest();
  return sameSecret(match[2], createHmac('sha256', key).update(`houses/sync/v1:${match[1]}`).digest('base64url'));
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

export function saveDecision(store, input) {
  const at = new Date().toISOString();
  return update(store, decisionKey(input.id), { revision: 0, state: null, events: [] }, (rec) => {
    const event = { eventId: crypto.randomUUID(), id: input.id, decision: input.decision, reasons: input.reasons, note: input.note, at, via: 'hosted' };
    rec.events = [...(rec.events ?? []), event].slice(-50);
    rec.state = input.decision === 'clear' ? null : { decision: input.decision, reasons: input.reasons, note: input.note || rec.state?.note || '', at };
    return rec;
  });
}

export function addCrawlRequest(store, { note, zips }) {
  const request = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), status: 'pending', note, zips, listingIds: [], via: 'hosted' };
  return update(store, requestsKey, { revision: 0, requests: [] }, (rec) => {
    rec.requests = [...(rec.requests ?? []), request].slice(-50);
    return rec;
  }).then((r) => (r ? request : null));
}

export function saveProfileEdits(store, edits) {
  return update(store, profileKey, { revision: 0 }, (rec) => ({ ...rec, ...edits, at: new Date().toISOString() }));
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
