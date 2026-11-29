import { cookieValue, validSession, validWrite } from '@/lib/fieldnotes/auth.mjs';
import { boundedBody, json } from '@/lib/fieldnotes/http.mjs';
import { sharedAuthentication as authentication } from '@/lib/fieldnotes/shared-auth.mjs';
import { houseSnapshot } from '@/lib/fieldnotes/houses/server';
import { HouseWriteError, saveProfileEdits } from '@/lib/fieldnotes/houses/runtime.mjs';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    const { key, store } = await authentication();
    if (!validSession(key, cookieValue(request))) return json({ error: 'Log in to Fieldnotes to continue.' }, 401);
    if (!validWrite(request, key)) return json({ error: 'Reload the page before saving.' }, 403);
    let body;
    try { body = JSON.parse(await boundedBody(request, 8192)); } catch { return json({ error: 'Invalid request' }, 400); }
    const profile = houseSnapshot().profile as { weights?: Record<string, number>; gates?: Record<string, unknown> };
    const weights: Record<string, number> = {};
    for (const [k, v] of Object.entries(body?.weights ?? {})) {
      if (k in (profile.weights ?? {}) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 50) weights[k] = v;
    }
    const gates: Record<string, { value: number; mode: string }> = {};
    for (const [k, v] of Object.entries(body?.gates ?? {}) as Array<[string, { value?: unknown; mode?: unknown }]>) {
      if (k in (profile.gates ?? {}) && typeof v?.value === 'number' && Number.isFinite(v.value) && (v.mode === 'hard' || v.mode === 'soft')) gates[k] = { value: v.value, mode: v.mode };
    }
    // The values the page loaded for each changed field, used to reject stale tabs.
    const base = { weights: {} as Record<string, unknown>, gates: {} as Record<string, unknown> };
    for (const k of Object.keys(weights)) base.weights[k] = body?.base?.weights?.[k];
    for (const k of Object.keys(gates)) base.gates[k] = body?.base?.gates?.[k];
    if (!Object.keys(weights).length && !Object.keys(gates).length) return json({ ok: true });
    const saved = await saveProfileEdits(store, { weights, gates, base });
    if (!saved) return json({ error: 'Could not save preferences. Try again.' }, 409);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof HouseWriteError) return json({ error: 'Preferences changed on another device. Reload and try again.' }, 409);
    return json({ error: 'Could not save preferences. Try again.' }, 503);
  }
}
