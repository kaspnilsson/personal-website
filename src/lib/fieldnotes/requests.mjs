export const CLOTHING_REQUESTS_KEY = 'fieldnotes:v1:requests';
export const MAX_PENDING_REQUESTS = 50;

export class ClothingRequestError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function validateClothingRequest(value) {
  const note = typeof value?.note === 'string' ? value.note.trim() : '';
  const brands = (Array.isArray(value?.brands) ? value.brands : [])
    .map((b) => String(b ?? '').trim())
    .filter((b) => b.length > 0 && b.length <= 60)
    .slice(0, 10);
  const rawMax = value?.maxUsd;
  const maxUsd = rawMax === undefined || rawMax === null || rawMax === ''
    ? null
    : Number.isFinite(Number(rawMax)) && Number(rawMax) > 0 && Number(rawMax) <= 50000
      ? Math.round(Number(rawMax))
      : NaN;
  if (Number.isNaN(maxUsd)) return null;
  if (!note && !brands.length) return null;
  if (note.length > 1000) return null;
  return { note, brands: [...new Set(brands)], ...(maxUsd ? { maxUsd } : {}) };
}

export async function listClothingRequests(store) {
  const raw = await store.get(CLOTHING_REQUESTS_KEY);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed?.requests) ? parsed.requests : [];
}

export async function addClothingRequest(store, input, doneIds = []) {
  const done = new Set(doneIds);
  const entry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'pending',
    note: input.note,
    brands: input.brands,
    ...(input.maxUsd ? { maxUsd: input.maxUsd } : {}),
    via: 'hosted',
  };
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = await store.get(CLOTHING_REQUESTS_KEY);
    const prev = raw ? JSON.parse(raw) : { revision: 0, requests: [] };
    const open = (prev.requests ?? []).filter((r) => !done.has(r.id));
    if (open.length >= MAX_PENDING_REQUESTS) throw new ClothingRequestError('queue-full');
    const next = { revision: (prev.revision ?? 0) + 1, requests: [...open, entry] };
    if (await store.compareAndSwap(CLOTHING_REQUESTS_KEY, raw, JSON.stringify(next))) return entry;
  }
  return null;
}
