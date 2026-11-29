import { cookieValue, validSession } from '@/lib/fieldnotes/auth.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';

export const runtime = 'nodejs';

// Redfin's photo CDN refuses cross-site embedding; fetch listing photos server-side.
export async function GET(request: Request) {
  try {
    const { key } = await authentication();
    if (!validSession(key, cookieValue(request))) return new Response('Not found', { status: 404 });
  } catch { return new Response('Unavailable', { status: 503 }); }
  let target: URL;
  try { target = new URL(new URL(request.url).searchParams.get('u') ?? ''); } catch { return new Response('Bad request', { status: 400 }); }
  if (target.protocol !== 'https:' || target.port !== '' || target.username || target.password || !/(^|\.)cdn-redfin\.com$/.test(target.hostname)) return new Response('Forbidden', { status: 403 });
  // Never follow redirects: the allowlist applies to the host actually contacted.
  const upstream = await fetch(target.href, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 kasptrax-fieldnotes' }, signal: AbortSignal.timeout(10000) });
  if (upstream.status !== 200 || !upstream.body) return new Response('Image unavailable', { status: 502 });
  const type = upstream.headers.get('content-type') ?? '';
  if (!/^image\/(jpeg|png|webp)$/.test(type)) return new Response('Image unavailable', { status: 502 });
  return new Response(upstream.body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' } });
}
