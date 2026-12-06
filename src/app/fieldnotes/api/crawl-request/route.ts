import { cookieValue, validSession, validWrite } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, json } from '@/lib/fieldnotes/http.mjs';
import { configuredStore } from '@/lib/fieldnotes/storage.mjs';
import { ClothingRequestError, addClothingRequest, validateClothingRequest } from '@/lib/fieldnotes/requests.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    const { key } = await authentication();
    if (!validSession(key, cookieValue(request))) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    if (!validWrite(request, key)) return json({ error: 'Reload Fieldnotes before saving.' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'JSON required' }, 415);
    let input;
    try { input = validateClothingRequest(JSON.parse(await boundedBody(request, 4096))); } catch { return json({ error: 'Invalid or oversized request' }, 400); }
    if (!input) return json({ error: 'Describe what to look for or name a brand.' }, 400);
    const saved = await addClothingRequest(configuredStore(), input);
    if (!saved) return json({ error: 'Another device updated the queue. Try again.' }, 409);
    return json({ ok: true, request: saved });
  } catch (error) {
    if (error instanceof ClothingRequestError) return json({ error: 'Too many search requests are queued.' }, 409);
    return json({ error: 'Your search request could not be saved. Try again.' }, 503);
  }
}
