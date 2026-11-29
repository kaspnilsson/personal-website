import { cookieValue, validSession, validWrite } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, json } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';
import { houseSnapshot } from '@/lib/fieldnotes/houses/server';
import { HouseWriteError, addComparison, validateComparison } from '@/lib/fieldnotes/houses/runtime.mjs';

export const runtime = 'nodejs';

// A/B pick from the swipe deck ("this or that").
export async function POST(request: Request) {
  try {
    const { key, store } = await authentication();
    if (!validSession(key, cookieValue(request))) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    if (!validWrite(request, key)) return json({ error: 'Reload the page before saving.' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'JSON required' }, 415);
    const snap = houseSnapshot();
    let input;
    try {
      input = validateComparison(JSON.parse(await boundedBody(request, 2048)), new Set(snap.listings.map((l) => l.id)), Object.keys((snap.meta?.components ?? {}) as Record<string, string>));
    } catch { return json({ error: 'Invalid pick' }, 400); }
    if (!input) return json({ error: 'Invalid pick' }, 400);
    const syncedThrough = ((snap.meta?.comparisons as { syncedThrough?: string } | undefined)?.syncedThrough) ?? null;
    const saved = await addComparison(store, input, syncedThrough);
    if (!saved) return json({ error: 'Could not save the pick. Try again.' }, 409);
    return json({ ok: true, comparison: saved });
  } catch (error) {
    if (error instanceof HouseWriteError) return json({ error: 'Too many picks are waiting for the daily sync.' }, 409);
    return json({ error: 'Could not save the pick. Try again.' }, 503);
  }
}
