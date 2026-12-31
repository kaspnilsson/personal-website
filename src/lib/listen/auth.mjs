import { createHash, timingSafeEqual } from 'node:crypto';
import { makeSession, sameOrigin, validSession } from '../fieldnotes/auth.mjs';
import { parsePasswordRecord, passwordSessionKey } from '../fieldnotes/password.mjs';
import { OWNER } from './data.mjs';

export const cookieName = 'listen_session';
const SESSION_SECONDS = 90 * 24 * 3600, RENEW_SECONDS = 60 * 24 * 3600;
export const hashToken = token => createHash('sha256').update(token).digest('hex');

// Throws when anything is missing or malformed, so a bad setup locks everyone
// out instead of letting anyone in.
export function listenConfig(env = process.env) {
  const master = Buffer.from(env.LISTEN_SESSION_SECRET ?? '', 'base64url');
  if (master.length !== 32) throw new Error('LISTEN_SESSION_SECRET is not configured.');
  const record = parsePasswordRecord(Buffer.from(env.LISTEN_PASSPHRASE_HASH ?? '', 'base64url').toString('utf8') || null);
  if (!record) throw new Error('LISTEN_PASSPHRASE_HASH is not configured.');
  const agents = JSON.parse(env.LISTEN_AGENTS || '[]');
  if (!Array.isArray(agents) || !agents.every(agent => /^[a-z0-9][a-z0-9-]{0,31}$/.test(agent?.name) && /^[0-9a-f]{64}$/.test(agent?.hash) && ![OWNER, 'me'].includes(agent.name))) {
    throw new Error('LISTEN_AGENTS is malformed.');
  }
  // The key depends on the passphrase record: a new passphrase ends old sessions.
  return { master, record, agents, sessionKey: passwordSessionKey(master, record) };
}
export function sessionCookie(request) {
  return request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? '';
}
export const signedIn = (config, session) => validSession(config.sessionKey, session);

// Who is asking: { name, owner, import } or null. An invalid bearer token is
// refused even when a valid cookie is also present.
export function identify(request, config) {
  const header = request.headers.get('authorization');
  if (header !== null) {
    const token = /^Bearer (\S{20,200})$/i.exec(header)?.[1];
    if (!token) return null;
    const hash = Buffer.from(hashToken(token));
    const agent = config.agents.find(entry => timingSafeEqual(Buffer.from(entry.hash), hash));
    return agent ? { name: agent.name, owner: false, import: agent.import === true } : null;
  }
  return signedIn(config, sessionCookie(request)) ? { name: OWNER, owner: true, import: true } : null;
}
export const trustedOrigin = (request, env = process.env) => sameOrigin(request, env);

function cookie(value, maxAge, env) {
  // Browsers drop Secure cookies on plain-http localhost in some cases, so
  // only development omits it.
  return `${cookieName}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${env.NODE_ENV === 'development' ? '' : '; Secure'}`;
}
export const loginCookie = (config, env = process.env) => cookie(makeSession(config.sessionKey), SESSION_SECONDS, env);
export const logoutCookie = (env = process.env) => cookie('', 0, env);
// Regular use keeps the login alive.
export function shouldRenew(request, now = Date.now()) {
  const expires = Number(sessionCookie(request).split('.')[1]);
  return expires - now / 1000 < RENEW_SECONDS;
}
