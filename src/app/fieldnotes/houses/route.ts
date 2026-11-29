import assets from '@/lib/fieldnotes/assets.json';
import { cookieValue, validSession } from '@/lib/fieldnotes/auth.mjs';
import { html, landing, notice } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const { key } = await authentication();
    if (!validSession(key, cookieValue(request))) return html(landing('', false, '/fieldnotes/houses'));
    // The one Fieldnotes app, opened on the houses collection.
    return html((assets as Record<string, string>)['index.html'].replace('<body data-collection="clothing">', '<body data-collection="houses">'));
  } catch {
    return html(notice('Houses are unavailable', 'Private access is being configured. Try again later.', 'Try again'), 503);
  }
}
