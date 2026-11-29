import { cookieValue, validSession, validWrite } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, json } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';
import { houseSnapshot } from '@/lib/fieldnotes/houses/server';
import { HouseWriteError, addCrawlRequest } from '@/lib/fieldnotes/houses/runtime.mjs';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    const { key, store } = await authentication();
    if (!validSession(key, cookieValue(request))) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    if (!validWrite(request, key)) return json({ error: 'Reload the page before saving.' }, 403);
    let body;
    try { body = JSON.parse(await boundedBody(request, 4096)); } catch { return json({ error: 'Invalid request' }, 400); }
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 1000) : '';
    const zips = (Array.isArray(body?.zips) ? body.zips : []).map(String).filter((z: string) => /^84\d{3}$/.test(z)).slice(0, 10);
    const saved = await addCrawlRequest(store, { note, zips }, (houseSnapshot().meta?.doneRequestIds ?? []) as string[]);
    if (!saved) return json({ error: 'Could not queue the crawl. Try again.' }, 409);
    return json({ ok: true, request: saved });
  } catch (error) {
    if (error instanceof HouseWriteError) return json({ error: 'Too many crawl requests are waiting. Wait for the daily sync.' }, 409);
    return json({ error: 'Could not queue the crawl. Try again.' }, 503);
  }
}
