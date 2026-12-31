// Shared by the listen tests. Everything here is made up.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePasswordRecord } from '../src/lib/fieldnotes/password.mjs';
import { LocalStore } from '../src/lib/fieldnotes/storage.mjs';
import { handleListen } from '../src/lib/listen/api.mjs';
import { hashToken, listenConfig } from '../src/lib/listen/auth.mjs';
import { ListenData } from '../src/lib/listen/data.mjs';
import { LocalStorage } from '../src/lib/listen/storage.mjs';

export const site = 'https://listen.test', passphrase = 'fixture passphrase only';
export const tokens = { claude: `listen_${'a'.repeat(40)}`, codex: `listen_${'b'.repeat(40)}` };
const record = Buffer.from(JSON.stringify(await makePasswordRecord(passphrase))).toString('base64url');
export const secrets = {
  NODE_ENV: 'production', SITE_ORIGIN: site,
  LISTEN_SESSION_SECRET: randomBytes(32).toString('base64url'), LISTEN_PASSPHRASE_HASH: record,
  LISTEN_AGENTS: JSON.stringify([{ name: 'claude', hash: hashToken(tokens.claude), import: true }, { name: 'codex', hash: hashToken(tokens.codex) }]),
};

export function setup(t, { storage, now } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'listen-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  storage ??= new LocalStorage(directory);
  const limiter = new LocalStore(join(directory, 'limits'));
  const instance = (env = secrets) => ({ config: listenConfig(env), data: new ListenData(storage, now), limiter, env });
  const deps = instance();
  // `as` is an agent name, a cookie string, or null for a stranger.
  const call = async (method, path, { as = 'claude', body, headers = {}, on = deps } = {}) => {
    const request = new Request(new URL(path.startsWith('/') || path.startsWith('http') ? path : `/api/listen/${path}`, site), {
      method, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
      headers: {
        ...(body !== undefined && !headers['Content-Type'] && { 'content-type': 'application/json' }),
        ...(tokens[as] ? { authorization: `Bearer ${tokens[as]}` } : as ? { cookie: as, origin: site, 'sec-fetch-site': 'same-origin' } : {}),
        ...headers,
      },
    });
    const segments = new URL(request.url).pathname.replace('/api/listen/', '').split('/');
    return handleListen(request, segments, on);
  };
  const read = async (...args) => { const response = await call(...args); return { status: response.status, ...(await response.json()) }; };
  const login = async () => (await call('POST', 'login', { as: null, body: { passphrase }, headers: { origin: site } })).headers.get('set-cookie').split(';')[0];
  const addVersion = async (tune, label, audio = new Uint8Array(1000).map((_, index) => index % 251), extra = {}) => {
    const upload = await read('POST', `tunes/${tune}/versions`, { body: { name: `Fixture ${tune}`, label, bpm: 120, bars: 64, peaks: [0, 0.5, 1], ...extra } });
    const put = await call('PUT', upload.uploadUrl, { as: null, body: audio, headers: upload.uploadHeaders });
    const done = await read('POST', upload.completeUrl, { body: { uploadId: upload.uploadId } });
    return { upload, put, done };
  };
  return { directory, storage, instance, deps, call, read, login, addVersion };
}
