import test from 'node:test';
import assert from 'node:assert/strict';
import { byteRange } from '../src/lib/listen/api.mjs';
import { listenConfig } from '../src/lib/listen/auth.mjs';
import { secrets, setup, site, tokens } from './listen-helpers.mjs';

test('nothing is readable or writable without a login or token', async t => {
  const { call, addVersion } = setup(t);
  await addVersion('1', 'Live 1');
  const base = 'tunes/1/versions/live-1';
  for (const [method, path] of [['GET', 'sync'], ['GET', 'tunes'], ['GET', 'notes'], ['GET', `${base}/audio`], ['HEAD', `${base}/audio`], ['GET', `${base}/peaks`],
    ['POST', 'notes'], ['POST', 'notes/x/messages'], ['PATCH', 'notes/x'], ['DELETE', 'notes/x'], ['POST', 'tunes/1/versions'], ['POST', `${base}/complete`], ['POST', 'import'], ['POST', 'logout'], ['GET', 'nonsense']]) {
    for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer listen_${'c'.repeat(40)}` }, { cookie: 'listen_session=v1.9999999999.AAAA' }]) {
      const response = await call(method, path, { as: null, headers });
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.match(response.headers.get('x-robots-tag'), /noindex/);
    }
  }
});

test('login sets a long-lived protected cookie, and other sites cannot use it', async t => {
  const { call, login, addVersion, instance } = setup(t);
  await addVersion('1', 'Live 1');
  const wrong = await call('POST', 'login', { as: null, body: { passphrase: 'not the passphrase' }, headers: { origin: site } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const right = await call('POST', 'login', { as: null, body: { passphrase: 'fixture passphrase only' }, headers: { origin: site } });
  const cookie = right.headers.get('set-cookie');
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=7776000']) assert(cookie.includes(part), part);
  const session = await login();
  assert.equal((await call('GET', 'sync', { as: session })).status, 200);
  const note = { tune: '1', version: 'live-1', t: 1, tag: 'Good' };
  assert.equal((await call('POST', 'notes', { as: session, body: note, headers: { origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await call('POST', 'notes', { as: session, body: note, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  // A changed passphrase or session secret ends existing logins.
  const changed = instance({ ...secrets, LISTEN_SESSION_SECRET: Buffer.alloc(32, 7).toString('base64url') });
  assert.equal((await call('GET', 'sync', { as: session, on: changed })).status, 401);
});

test('login attempts are limited even when they arrive together', async t => {
  const { call } = setup(t);
  const attempt = (address, passphrase = 'wrong wrong wrong') => call('POST', 'login', { as: null, body: { passphrase }, headers: { origin: site, 'x-vercel-forwarded-for': address } });
  const statuses = [];
  for (let round = 0; round < 7; round++) statuses.push(...(await Promise.all([attempt('192.0.2.1'), attempt('192.0.2.1')])).map(response => response.status));
  assert.equal(statuses.filter(status => status === 401).length, 10);
  assert.equal((await attempt('192.0.2.1', 'fixture passphrase only')).status, 429);
  assert.equal((await attempt('192.0.2.2', 'fixture passphrase only')).status, 200);
});

test('agent tokens carry the right name and can be revoked', async t => {
  const { read, call, addVersion, instance } = setup(t);
  await addVersion('1', 'Live 1');
  const { note } = await read('POST', 'notes', { as: 'codex', body: { tune: '1', version: 'Live 1', t: 2, text: 'From codex', by: 'kasper' } });
  assert.equal(note.by, 'codex');
  const revoked = instance({ ...secrets, LISTEN_AGENTS: '[]' });
  assert.equal((await call('GET', 'notes', { as: 'codex', on: revoked })).status, 401);
  for (const bad of ['{', '{}', '[{"name":"kasper","hash":"x"}]', JSON.stringify([{ name: 'claude', hash: tokens.claude }])]) assert.throws(() => listenConfig({ ...secrets, LISTEN_AGENTS: bad }));
  for (const missing of ['LISTEN_SESSION_SECRET', 'LISTEN_PASSPHRASE_HASH']) assert.throws(() => listenConfig({ ...secrets, [missing]: undefined }));
});

test('a version appears only once its audio is stored, and labels are not reused', async t => {
  const { read, call, addVersion } = setup(t);
  const upload = await read('POST', 'tunes/7/versions', { body: { name: 'Fixture', label: 'Live 1', bpm: 128, bars: 178, info: 'First pass' } });
  assert.equal(upload.status, 201);
  assert.equal((await read('POST', upload.completeUrl, { body: { uploadId: upload.uploadId } })).status, 409);
  assert.deepEqual((await read('GET', 'tunes')).tunes, []);
  assert.equal((await call('PUT', upload.uploadUrl.replace('sig=', 'sig=0'), { as: null, body: new Uint8Array(3), headers: upload.uploadHeaders })).status, 403);
  assert.equal((await call('PUT', upload.uploadUrl, { as: null, body: new Uint8Array(3), headers: upload.uploadHeaders })).status, 200);
  assert.equal((await call('PUT', upload.uploadUrl, { as: null, body: new Uint8Array(3), headers: upload.uploadHeaders })).status, 409);
  const done = await read('POST', upload.completeUrl, { body: { uploadId: upload.uploadId } });
  assert.equal(done.tune.num, 7);
  assert.equal(done.tune.currentVersion, 'live-1');
  assert.equal(done.tune.versions[0].by, 'claude');
  assert.equal((await read('POST', upload.completeUrl, { body: { uploadId: upload.uploadId } })).status, 200);
  assert.equal((await read('POST', 'tunes/7/versions', { body: { label: 'Live 1', bpm: 128, bars: 178 } })).status, 409);
  await addVersion('7', 'Live 2');
  const [tune] = (await read('GET', 'tunes')).tunes;
  assert.deepEqual([tune.currentVersion, tune.versions.length], ['live-2', 2]);
  assert.equal((await read('POST', 'tunes/..%2Fx/versions', { body: { label: 'x', bpm: 1, bars: 1 } })).status, 400);
});

test('audio supports the byte ranges iPhones ask for', async t => {
  const { call, addVersion } = setup(t);
  const audio = new Uint8Array(1000).map((_, index) => index % 251);
  await addVersion('1', 'Live 1', audio);
  const get = (range, method = 'GET', extra = {}) => call(method, 'tunes/1/versions/live-1/audio', { headers: { ...(range && { range }), ...extra } });
  const cases = [['bytes=0-1', 0, 1], ['bytes=0-', 0, 999], ['bytes=500-', 500, 999], ['bytes=990-5000', 990, 999], ['bytes=-10', 990, 999]];
  for (const [range, start, end] of cases) {
    const response = await get(range);
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/1000`);
    assert.equal(response.headers.get('content-length'), String(end - start + 1));
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), audio.slice(start, end + 1));
  }
  const whole = await get();
  assert.deepEqual([whole.status, whole.headers.get('accept-ranges'), whole.headers.get('content-type')], [200, 'bytes', 'audio/mpeg']);
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), audio);
  const past = await get('bytes=1000-');
  assert.deepEqual([past.status, past.headers.get('content-range')], [416, 'bytes */1000']);
  const head = await get('bytes=0-1', 'HEAD');
  assert.deepEqual([head.status, head.headers.get('content-length'), await head.text()], [206, '2', '']);
  const etag = whole.headers.get('etag');
  assert.equal((await get('bytes=0-1', 'GET', { 'if-range': etag })).status, 206);
  assert.equal((await get('bytes=0-1', 'GET', { 'if-range': '"old"' })).status, 200);
  assert.equal((await get(null, 'GET', { 'if-none-match': etag })).status, 304);
  for (const odd of ['bytes=5-2', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6', null]) assert.equal(byteRange(odd, 10), null);
});

test('replies written at the same moment by different servers are all kept', async t => {
  const { read, call, addVersion, instance, login } = setup(t);
  await addVersion('1', 'Live 1');
  const session = await login();
  const { note } = await read('POST', 'notes', { as: session, body: { tune: '1', version: 'live-1', t: 30, text: 'Too loud' } });
  const servers = [instance(), instance(), instance()];
  const responses = await Promise.all(Array.from({ length: 24 }, (_, index) => call('POST', `notes/${note.id}/messages`, {
    as: ['claude', 'codex', session][index % 3], body: { text: `Reply ${index}` }, on: servers[index % 3 === 2 ? 0 : index % 2 + 1],
  })));
  assert(responses.every(response => response.status === 201));
  for (const server of servers) {
    const { notes } = await read('GET', 'notes', { on: server });
    assert.equal(new Set(notes[0].thread.map(message => message.text)).size, 24);
    assert.deepEqual(new Set(notes[0].thread.map(message => message.by)), new Set(['claude', 'codex', 'kasper']));
  }
});

test('retries with the same id do not duplicate, and ids cannot be taken over', async t => {
  const { read, addVersion } = setup(t);
  await addVersion('1', 'Live 1');
  const body = { id: 'retry-1', tune: '1', version: 'live-1', t: 71.27, text: 'Once' };
  const both = await Promise.all([read('POST', 'notes', { body }), read('POST', 'notes', { body })]);
  assert.deepEqual(both.map(answer => answer.status).sort(), [200, 201]);
  assert.equal(both[0].note.bar, 36);
  assert.equal((await read('POST', 'notes', { body: { ...body, text: 'Other' } })).status, 409);
  assert.equal((await read('POST', 'notes', { as: 'codex', body })).status, 409);
  const reply = { id: 'reply-1', text: 'Same' };
  await read('POST', 'notes/retry-1/messages', { body: reply });
  assert.equal((await read('POST', 'notes/retry-1/messages', { body: reply })).status, 200);
  assert.equal((await read('GET', 'notes')).notes[0].thread.length, 1);
});

test('status follows the latest event, and an unseen reply keeps a note open', async t => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const { read, addVersion, login } = setup(t, { now: () => (clock += 1000) });
  await addVersion('1', 'Live 1');
  const session = await login();
  const { note } = await read('POST', 'notes', { as: session, body: { tune: '1', version: 'live-1', t: 5, tag: 'Bad' } });
  const patch = body => read('PATCH', `notes/${note.id}`, { body });
  assert.equal((await patch({ status: 'done' })).note.status, 'done');
  const agentReply = await read('POST', `notes/${note.id}/messages`, { body: { text: 'Fixed' } });
  assert.equal(agentReply.note.status, 'done');
  const reopened = await read('POST', `notes/${note.id}/messages`, { as: session, body: { text: 'Still there' } });
  assert.equal(reopened.note.status, 'open');
  assert.equal((await patch({ status: 'done', seenAt: agentReply.note.updatedAt })).note.status, 'open');
  assert.equal((await patch({ status: 'done', seenAt: reopened.note.updatedAt })).note.status, 'done');
  assert.equal((await patch({ status: 'later' })).status, 400);
});

test('deleting removes the content for good, and agents cannot delete others\' notes', async t => {
  const { read, addVersion, login, storage } = setup(t);
  await addVersion('1', 'Live 1');
  const session = await login(), body = { id: 'gone', tune: '1', version: 'live-1', t: 5, text: 'Remove me' };
  await read('POST', 'notes', { as: session, body });
  assert.equal((await read('DELETE', 'notes/gone')).status, 403);
  assert.equal((await read('DELETE', 'notes/gone', { as: session })).status, 200);
  assert.equal((await read('DELETE', 'notes/gone', { as: session })).status, 200);
  assert.deepEqual(await storage.list('data/notes/'), []);
  assert.equal((await read('POST', 'notes/gone/messages', { body: { text: 'Late' } })).status, 410);
  assert.equal((await read('POST', 'notes', { as: session, body })).status, 410);
  assert.deepEqual((await read('GET', 'notes?since=2020-01-01')).deleted, ['gone']);
});

test('notes can be filtered, and polling reports only real changes', async t => {
  const { read, addVersion, instance } = setup(t);
  await addVersion('1', 'Live 1');
  await addVersion('2', 'Live 1');
  const first = await read('POST', 'notes', { body: { tune: '1', version: 'live-1', t: 9, text: 'Later' } });
  await read('POST', 'notes', { body: { tune: '1', version: 'live-1', t: 3, text: 'Earlier' } });
  await read('POST', 'notes', { body: { tune: '2', version: 'live-1', t: 3, tag: 'Good' } });
  await read('PATCH', `notes/${first.note.id}`, { body: { status: 'done' } });
  const texts = async query => (await read('GET', `notes?${query}`)).notes.map(note => note.text);
  assert.deepEqual(await texts('tune=1'), ['Earlier', 'Later']);
  assert.deepEqual(await texts('tune=1&status=open'), ['Earlier']);
  assert.deepEqual(await texts('version=Live 1&tune=2'), ['']);
  assert.deepEqual(await texts('since=2999-01-01'), []);
  const other = instance(), before = await read('GET', 'sync', { on: other });
  assert.equal((await read('GET', `sync?etag=${before.etag}`, { on: other })).unchanged, true);
  await read('POST', `notes/${first.note.id}/messages`, { body: { text: 'New' } });
  const after = await read('GET', `sync?etag=${before.etag}`, { on: other });
  assert.equal(after.notes.find(note => note.id === first.note.id).thread.length, 1);
});

test('bad input is refused with a reason', async t => {
  const { read, addVersion } = setup(t);
  await addVersion('1', 'Live 1');
  const good = { tune: '1', version: 'live-1', t: 1, text: 'x' };
  for (const [change, status] of [[{ text: '' }, 400], [{ t: -1 }, 400], [{ t: '1' }, 400], [{ tag: 'Meh' }, 400], [{ id: '../x' }, 400], [{ tune: '9' }, 404], [{ version: 'Live 9' }, 404], [{ text: 'x'.repeat(5001) }, 400]]) {
    const answer = await read('POST', 'notes', { body: { ...good, ...change } });
    assert.equal(answer.status, status, JSON.stringify(change).slice(0, 60));
    assert(answer.error);
  }
  assert.equal((await read('POST', 'notes', { body: good, headers: { 'content-type': 'text/plain' } })).status, 415);
});
