import { cookieValue, csrfToken, validSession } from '@/lib/fieldnotes/auth.mjs';
import { json } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';
import { houseSnapshot } from '@/lib/fieldnotes/houses/server';
import { consumeSyncNonce, decisionSummary, liveState, syncSignatureNonce } from '@/lib/fieldnotes/houses/runtime.mjs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Browser: the snapshot plus live decisions, crawl requests and preference edits.
// Kasper's PC: the same live state when signed with the sync key (x-house-sync).
export async function GET(request: Request) {
  try {
    const { key, master, store } = await authentication();
    const session = cookieValue(request);
    const browser = validSession(key, session);
    if (!browser) {
      const nonce = syncSignatureNonce(request, master);
      if (!nonce || !await consumeSyncNonce(store, nonce)) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    }
    const snap = houseSnapshot();
    const live = await liveState(store, snap.listings.map((l) => l.id));
    if (!browser) return json({ exportedAt: snap.exportedAt, ...live });
    const decisions = Object.fromEntries(Object.entries(live.decisions).map(([id, rec]) => [id, decisionSummary(rec, snap.exportedAt)]));
    return json({ ...snap, live: { ...live, decisions }, token: csrfToken(key, session) });
  } catch {
    return json({ error: 'The house shortlist is temporarily unavailable.' }, 503);
  }
}
