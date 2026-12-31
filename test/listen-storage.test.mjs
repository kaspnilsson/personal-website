import test from 'node:test';
import assert from 'node:assert/strict';
import { BlobStorage, configuredStorage } from '../src/lib/listen/storage.mjs';
import { ListenData, paths } from '../src/lib/listen/data.mjs';
import { setup } from './listen-helpers.mjs';

// Imitates the documented behaviour of @vercel/blob. It is not the real store.
function fakeSdk({ ranges = true } = {}) {
  const files = new Map(), calls = [];
  class BlobNotFoundError extends Error {}
  const bytes = body => (typeof body === 'string' ? new TextEncoder().encode(body) : body);
  return {
    files, calls, BlobNotFoundError,
    async put(path, body, options) {
      calls.push(['put', path, options]);
      if (files.has(path) && !options.allowOverwrite) throw new Error('This blob already exists');
      files.set(path, bytes(body));
    },
    async get(path, options) {
      calls.push(['get', path, options]);
      if (!files.has(path)) return null;
      const range = ranges && /bytes=(\d+)-(\d+)/.exec(options.headers?.Range ?? ''), all = files.get(path);
      const body = range ? all.slice(Number(range[1]), Number(range[2]) + 1) : all;
      return { stream: new Blob([body]).stream(), headers: new Headers(range ? { 'content-range': `bytes ${range[1]}-${range[2]}/${all.length}` } : {}) };
    },
    async head(path) { if (!files.has(path)) throw new BlobNotFoundError(); return { size: files.get(path).length }; },
    async list({ prefix, cursor, limit }) {
      calls.push(['list', prefix]);
      const names = [...files.keys()].filter(name => name.startsWith(prefix)).sort(), from = Number(cursor ?? 0), size = Math.min(limit, 2);
      return { blobs: names.slice(from, from + size).map(pathname => ({ pathname })), hasMore: from + size < names.length, cursor: String(from + size) };
    },
    async del(list) { for (const path of list) files.delete(path); },
    async issueSignedToken(options) { calls.push(['issue', options]); return { options }; },
    async presignUrl(token, options) { calls.push(['presign', options]); return { presignedUrl: `https://store.test/${options.pathname}` }; },
  };
}

test('Blob adapter writes privately, creates once, and pages through listings', async () => {
  const sdk = fakeSdk(), storage = new BlobStorage(sdk);
  assert.equal(await storage.create('data/a', 'one'), true);
  assert.equal(await storage.create('data/a', 'two'), false);
  assert.equal(await storage.read('data/a'), 'one');
  for (const name of ['b', 'c', 'd', 'e']) await storage.create(`data/${name}`, name);
  assert.equal((await storage.list('data/')).length, 5);
  await storage.replace('rev.json', '1'); await storage.replace('rev.json', '2');
  assert.equal(await storage.read('rev.json', { fresh: true }), '2');
  assert.equal(sdk.calls.at(-1)[2].useCache, false);
  assert(sdk.calls.filter(([name]) => ['put', 'get'].includes(name)).every(([, , options]) => options.access === 'private'));
  assert.equal(await storage.size('nothing'), null);
  sdk.put = async () => { throw new Error('store down'); };
  await assert.rejects(storage.create('data/new', 'x'), /store down/);
});

test('Blob adapter returns exact ranges whether or not the store honours them', async () => {
  for (const ranges of [true, false]) {
    const storage = new BlobStorage(fakeSdk({ ranges }));
    await storage.create('audio/x', new Uint8Array(300_000).map((_, index) => index % 251));
    for (const [start, end] of [[0, 1], [100, 299_999], [70_000, 200_123]]) {
      const got = new Uint8Array(await new Response(await storage.open('audio/x', { start, end })).arrayBuffer());
      assert.equal(got.length, end - start + 1);
      assert.equal(got[0], start % 251); assert.equal(got.at(-1), end % 251);
    }
  }
});

test('Blob upload URLs are narrow and short-lived', async () => {
  const sdk = fakeSdk();
  await new BlobStorage(sdk).uploadUrl('audio/x.mp3', { type: 'audio/mpeg', maxBytes: 5 });
  const [, issued] = sdk.calls[0], [, signed] = sdk.calls[1];
  assert.deepEqual(issued.operations, ['put']);
  for (const options of [issued, signed]) {
    assert.equal(options.pathname, 'audio/x.mp3');
    assert.deepEqual(options.allowedContentTypes, ['audio/mpeg']);
    assert.equal(options.maximumSizeInBytes, 5);
    assert(options.validUntil <= Date.now() + 3_600_000);
  }
  assert.deepEqual([signed.access, signed.allowOverwrite], ['private', false]);
});

test('production never falls back to local files', async () => {
  await assert.rejects(configuredStorage({ NODE_ENV: 'production', LISTEN_LOCAL_STORE: 'x' }), /not configured/);
});

test('polling an unchanged store lists it once, and once more after a change settles', async t => {
  let now = 1_000_000;
  const sdk = fakeSdk(), storage = new BlobStorage(sdk), writer = new ListenData(storage, () => now), reader = new ListenData(storage, () => now);
  const lists = () => sdk.calls.filter(([name]) => name === 'list').length;
  await reader.snapshot(); await reader.snapshot();
  assert.equal(lists(), 1);
  await writer.create(paths.note('n'), { id: 'n', tune: '1', t: 1, at: '2026-01-01T00:00:00.000Z' });
  await writer.touch();
  await Promise.all([reader.snapshot(), reader.snapshot(), reader.snapshot()]);
  assert.equal(lists(), 2);
  now += 31_000;
  await reader.snapshot(); await reader.snapshot();
  assert.equal(lists(), 3);
  void t;
});

test('a write is visible to its own server even when the listing lags', async t => {
  const { deps, read, addVersion } = setup(t);
  await addVersion('1', 'Live 1');
  const list = deps.data.storage.list.bind(deps.data.storage);
  deps.data.storage.list = async prefix => (await list(prefix)).filter(path => !path.includes('/notes/'));
  const { status, note } = await read('POST', 'notes', { body: { tune: '1', version: 'live-1', t: 1, text: 'x' } });
  assert.deepEqual([status, note.text], [201, 'x']);
});
