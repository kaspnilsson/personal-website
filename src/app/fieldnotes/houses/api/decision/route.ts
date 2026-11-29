import { cookieValue, validSession, validWrite } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, json } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';
import { houseSnapshot } from '@/lib/fieldnotes/houses/server';
import { HouseWriteError, saveDecision, validateDecision } from '@/lib/fieldnotes/houses/runtime.mjs';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    const { key, store } = await authentication();
    if (!validSession(key, cookieValue(request))) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    if (!validWrite(request, key)) return json({ error: 'Reload the page before saving.' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'JSON required' }, 415);
    const snap = houseSnapshot();
    const reasonIds = Object.keys((snap.meta?.reasons ?? {}) as Record<string, string>);
    let input;
    try { input = validateDecision(JSON.parse(await boundedBody(request)), reasonIds); } catch { return json({ error: 'Invalid or oversized decision' }, 400); }
    if (!input) return json({ error: 'Invalid decision' }, 400);
    if (!snap.listings.some((l) => l.id === input.id)) return json({ error: 'Listing no longer exists' }, 404);
    const saved = await saveDecision(store, input);
    if (!saved) return json({ error: 'Another device updated this house. Try again.' }, 409);
    return json({ ok: true, state: saved.state });
  } catch (error) {
    if (error instanceof HouseWriteError) return json({ error: 'This house has too much unsynced history. Wait for the daily sync.' }, 409);
    return json({ error: 'Your decision could not be saved. Try again.' }, 503);
  }
}
