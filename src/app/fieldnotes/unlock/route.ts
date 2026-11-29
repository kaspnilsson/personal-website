import { accessCode, sameOrigin, sameSecret, sessionHeader } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, html, landing, notice, privateHeaders } from '@/lib/fieldnotes/http.mjs';
import { allowLoginAttempt, verifyPassword } from '@/lib/fieldnotes/password.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    if (!sameOrigin(request)) return html(landing('origin'), 403);
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return html(landing('invalid'), 415);
    const { key, master, record, store } = await authentication();
    const houses = new URL(request.url).searchParams.get('next') === 'houses';
    if (!await allowLoginAttempt(store, master, request)) return html(landing('limited', !record, houses ? '/fieldnotes/houses' : ''), 429, { 'Retry-After': '900' });
    let form;
    try { form = new URLSearchParams(await boundedBody(request, 4096)); } catch { return html(landing('invalid', !record), 400); }
    // Only one fixed internal destination is allowed besides the clothing archive.
    const next = houses || form.get('next') === '/fieldnotes/houses' ? '/fieldnotes/houses' : '/fieldnotes';
    const valid = record ? await verifyPassword(form.get('password'), record) : sameSecret(form.get('access'), accessCode(master));
    if (!valid) return html(landing('invalid', !record, next), 401);
    return new Response(null, { status: 303, headers: { ...privateHeaders, Location: record ? next : '/fieldnotes/password', 'Set-Cookie': sessionHeader(key, request) } });
  } catch { return html(notice('Login is unavailable', 'Fieldnotes could not check your password. Try again in a moment.', 'Try again'), 503); }
}
