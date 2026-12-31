import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

// Storage contract shared by Vercel Blob and the local stand-in:
//   create(path, body, type)   write once; false when the path already exists
//   replace(path, body)        overwrite (only the change marker uses this)
//   read(path, {fresh})        text or null; fresh skips the CDN copy
//   open(path, {start, end})   web stream of exactly those bytes, or null
//   size(path) / list(prefix) / remove(paths)
//   uploadUrl(path, {type, maxBytes, origin})  short-lived PUT URL
export const UPLOAD_MINUTES = 60;

export class BlobStorage {
  // The SDK is injected so its behaviour can be simulated in tests.
  constructor(sdk) { this.sdk = sdk; }
  async create(path, body, contentType = 'application/json') {
    try {
      await this.sdk.put(path, body, { access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType });
      return true;
    } catch (error) {
      // The SDK has no dedicated "already exists" error, so ask the store.
      if (await this.read(path, { fresh: true }) !== null) return false;
      throw error;
    }
  }
  async replace(path, body) {
    await this.sdk.put(path, body, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60 });
  }
  async read(path, { fresh = false } = {}) {
    const result = await this.sdk.get(path, { access: 'private', useCache: !fresh });
    return result ? new Response(result.stream).text() : null;
  }
  async open(path, { start, end, signal } = {}) {
    const headers = start === undefined ? undefined : { Range: `bytes=${start}-${end}` };
    const result = await this.sdk.get(path, { access: 'private', headers, abortSignal: signal });
    if (!result) return null;
    // Blob's docs do not promise ranges. Without a matching Content-Range the
    // body is the whole file, so cut the requested bytes out of it here.
    if (start === undefined || result.headers.get('content-range')?.startsWith(`bytes ${start}-${end}/`)) return result.stream;
    if (result.headers.get('content-range')) throw new Error('Storage returned a different range.');
    return result.stream.pipeThrough(slice(start, end));
  }
  async size(path) {
    try { return (await this.sdk.head(path)).size; }
    catch (error) { if (error instanceof this.sdk.BlobNotFoundError) return null; throw error; }
  }
  async list(prefix) {
    const paths = []; let cursor;
    do {
      const page = await this.sdk.list({ prefix, cursor, limit: 1000 });
      paths.push(...page.blobs.map(blob => blob.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return paths;
  }
  async remove(paths) { if (paths.length) await this.sdk.del(paths); }
  async uploadUrl(path, { type, maxBytes }) {
    const limits = { pathname: path, validUntil: Date.now() + UPLOAD_MINUTES * 60_000, allowedContentTypes: [type], maximumSizeInBytes: maxBytes };
    const token = await this.sdk.issueSignedToken({ ...limits, operations: ['put'] });
    return (await this.sdk.presignUrl(token, { ...limits, operation: 'put', access: 'private', addRandomSuffix: false, allowOverwrite: false })).presignedUrl;
  }
}

function slice(start, end) {
  let position = 0;
  return new TransformStream({
    transform(chunk, controller) {
      const from = Math.max(0, start - position), to = Math.min(chunk.byteLength, end + 1 - position);
      position += chunk.byteLength;
      if (to > from) controller.enqueue(chunk.subarray(from, to));
      if (position > end) controller.terminate();
    },
  });
}

// Development and tests only.
export class LocalStorage {
  constructor(directory) { this.directory = resolve(directory); }
  file(path) {
    const file = resolve(this.directory, path);
    if (!file.startsWith(this.directory + sep)) throw new Error('Invalid storage path.');
    return file;
  }
  async temporary(path, body) {
    const file = this.file(path), temporary = join(this.directory, `.tmp-${randomUUID()}`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temporary, body);
    return { file, temporary };
  }
  async create(path, body) {
    const { file, temporary } = await this.temporary(path, body);
    // A hard link appears whole or not at all, and fails when the name is taken.
    try { await link(temporary, file); return true; }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    finally { await rm(temporary, { force: true }); }
  }
  async replace(path, body) {
    const { file, temporary } = await this.temporary(path, body);
    for (let attempt = 0; ; attempt++) {
      try { return await rename(temporary, file); }
      catch (error) {
        // Windows refuses to replace a file another request is reading.
        if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        await new Promise(done => setTimeout(done, 5 + attempt * 5));
      }
    }
  }
  async read(path) { try { return await readFile(this.file(path), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
  async open(path, { start, end } = {}) {
    if (await this.size(path) === null) return null;
    return Readable.toWeb(createReadStream(this.file(path), { start, end }));
  }
  async size(path) { try { return (await stat(this.file(path))).size; } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
  async list(prefix) {
    let entries;
    try { entries = await readdir(this.file(prefix), { recursive: true, withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return entries.filter(entry => entry.isFile())
      .map(entry => relative(this.directory, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
  }
  async remove(paths) { await Promise.all(paths.map(path => rm(this.file(path), { force: true }))); }
  async key() {
    const path = '.upload-key';
    await this.create(path, randomBytes(32).toString('hex'));
    return this.read(path);
  }
  async signature(path, type, maxBytes, until) {
    return createHmac('sha256', await this.key()).update([path, type, maxBytes, until].join('\n')).digest('hex');
  }
  async uploadUrl(path, { type, maxBytes, origin }) {
    const until = Date.now() + UPLOAD_MINUTES * 60_000;
    const query = new URLSearchParams({ path, type, max: String(maxBytes), until: String(until), sig: await this.signature(path, type, maxBytes, until) });
    return `${origin}/api/listen/local-upload?${query}`;
  }
  // Mimics the signed PUT of a real store. Returns an HTTP status.
  async acceptUpload(request) {
    const query = new URL(request.url).searchParams;
    const [path, type, max, until, sig] = ['path', 'type', 'max', 'until', 'sig'].map(name => query.get(name) ?? '');
    const expected = Buffer.from(await this.signature(path, type, max, until)), given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given) || Number(until) < Date.now()) return 403;
    if (request.headers.get('content-type') !== type) return 400;
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > Number(max)) return 413;
    return await this.create(path, body) ? 200 : 409;
  }
}

let configured;
export async function configuredStorage(env = process.env) {
  if (configured) return configured;
  if (env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) return configured = new BlobStorage(await import('@vercel/blob'));
  if (env.NODE_ENV !== 'production' && env.LISTEN_LOCAL_STORE) return configured = new LocalStorage(env.LISTEN_LOCAL_STORE);
  throw new Error('Listen storage is not configured.');
}
