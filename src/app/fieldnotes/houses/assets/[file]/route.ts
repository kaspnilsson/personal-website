import assets from '@/lib/fieldnotes/houses/assets.json';
import { cookieValue, validSession } from '@/lib/fieldnotes/auth.mjs';
import { privateHeaders } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';

export const runtime = 'nodejs';
export async function GET(request: Request, context: { params: Promise<{ file: string }> }) {
  const { file } = await context.params;
  const content = (assets as Record<string, string>)[file];
  if (!Object.hasOwn(assets, file) || typeof content !== 'string' || file === 'index.html') return new Response('Not found', { status: 404 });
  try {
    const { key } = await authentication();
    if (!validSession(key, cookieValue(request))) return new Response('Not found', { status: 404 });
  } catch { return new Response('Unavailable', { status: 503 }); }
  return new Response(content, { headers: { ...privateHeaders, 'Content-Type': `${file.endsWith('.css') ? 'text/css' : 'text/javascript'}; charset=utf-8` } });
}
