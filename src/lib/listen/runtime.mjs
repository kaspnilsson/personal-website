import { configuredStore, LocalStore } from '../fieldnotes/storage.mjs';
import { listenConfig, sessionCookie, signedIn } from './auth.mjs';
import { ListenData } from './data.mjs';
import { configuredStorage } from './storage.mjs';

let data;
// Login attempts are counted in the site's existing Redis: counting them in
// Blob would let strangers use up its operation quota.
function loginLimiter(env = process.env) {
  if (env.NODE_ENV !== 'production' && env.LISTEN_LOCAL_STORE) return new LocalStore(`${env.LISTEN_LOCAL_STORE}/login-attempts`);
  return configuredStore(env);
}
export async function listenDeps() {
  data ??= new ListenData(await configuredStorage());
  return { config: listenConfig(), data, limiter: loginLimiter(), env: process.env };
}
export function pageAccess(cookieHeader) {
  let config;
  try { config = listenConfig(); } catch { return 'unconfigured'; }
  return signedIn(config, sessionCookie(new Request('http://localhost', { headers: { cookie: cookieHeader ?? '' } }))) ? 'in' : 'out';
}
