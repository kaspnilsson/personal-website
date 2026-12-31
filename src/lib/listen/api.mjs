import { createHash, randomUUID } from 'node:crypto';
import { allowLoginAttempt, verifyPassword } from '../fieldnotes/password.mjs';
import { boundedBody } from '../fieldnotes/http.mjs';
import { identify, loginCookie, logoutCookie, shouldRenew, signedIn, sessionCookie, trustedOrigin } from './auth.mjs';
import { OWNER, paths } from './data.mjs';

const MAX_AUDIO = 100 * 1024 * 1024, MAX_TEXT = 5000;
const audioTypes = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/flac': 'flac' };
const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  Vary: 'Cookie, Authorization',
};
const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });

class Problem extends Error { constructor(status, message) { super(message); this.status = status; } }
const refuse = (status, message) => { throw new Problem(status, message); };

export const barAt = (t, bpm) => 1 + Math.floor(t * bpm / 240 + 0.001);
export function slug(label) {
  const plain = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return plain || `v-${createHash('sha256').update(label).digest('hex').slice(0, 12)}`;
}

// ---- input checks ----
async function body(request, max = 64 * 1024) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) refuse(415, 'Send JSON with Content-Type: application/json.');
  let text;
  try { text = await boundedBody(request, max); } catch (error) { refuse(/too long/.test(error.message) ? 413 : 400, error.message); }
  let value;
  try { value = JSON.parse(text); } catch { refuse(400, 'The body is not valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(400, 'The body must be a JSON object.');
  return value;
}
function id(value, name = 'id') {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/.test(text)) refuse(400, `${name} must be 1-100 letters, digits, dots, dashes or underscores.`);
  return text;
}
function text(value, name, { max = MAX_TEXT, required = true } = {}) {
  const result = value === undefined || value === null ? '' : value;
  if (typeof result !== 'string' || result.length > max) refuse(400, `${name} must be text of at most ${max} characters.`);
  if (required && !result.trim()) refuse(400, `${name} is required.`);
  return result.trim();
}
function number(value, name, min, max, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) refuse(400, `${name} must be a${integer ? ' whole' : ''} number from ${min} to ${max}.`);
  return value;
}
function when(value, name) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) refuse(400, `${name} must be an ISO date.`);
  return new Date(time).toISOString();
}
function tag(value) {
  if (!['', 'Good', 'Bad', undefined, null].includes(value)) refuse(400, 'tag must be "", "Good" or "Bad".');
  return value ?? '';
}
function status(value) {
  if (!['open', 'done'].includes(value)) refuse(400, 'status must be "open" or "done".');
  return value;
}

// ---- entry point ----
// deps: { config, data, limiter, env, now }
export async function handleListen(request, segments, deps) {
  try {
    return await route(request, segments, deps);
  } catch (error) {
    if (error instanceof Problem) return json({ error: error.message }, error.status);
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    console.error('listen api', error);
    return json({ error: 'Listen storage is unavailable. Try again.' }, 503);
  }
}

async function route(request, segments, deps) {
  const { config, data } = deps, method = request.method, [root, first, second, third, fourth] = segments;
  const at = (verb, length, name) => method === verb && segments.length === length && root === name;
  if (at('POST', 1, 'login')) return login(request, deps);
  if (at('PUT', 1, 'local-upload') && data.storage.acceptUpload) return new Response(null, { status: await data.storage.acceptUpload(request) });

  const who = identify(request, config);
  if (!who) return json({ error: 'Sign in, or send a valid bearer token.' }, 401, { 'WWW-Authenticate': 'Bearer' });
  if (who.owner && !['GET', 'HEAD'].includes(method) && !trustedOrigin(request, deps.env)) refuse(403, 'This request did not come from the site.');

  if (at('POST', 1, 'logout')) return json({ ok: true }, 200, { 'Set-Cookie': logoutCookie(deps.env) });
  if (at('GET', 1, 'sync')) return sync(request, deps, who);
  if (at('GET', 1, 'tunes')) return json({ tunes: (await data.snapshot()).tunes });
  if (root === 'tunes' && second === 'versions') {
    const tune = id(first, 'tune');
    if (method === 'POST' && segments.length === 3) return startVersion(request, deps, who, tune);
    if (method === 'POST' && segments.length === 5 && fourth === 'complete') return finishVersion(request, deps, tune, id(third, 'version'));
    if (['GET', 'HEAD'].includes(method) && segments.length === 5 && ['audio', 'peaks'].includes(fourth)) return file(request, deps, tune, id(third, 'version'), fourth);
  }
  if (at('GET', 1, 'notes')) return listNotes(request, deps);
  if (at('POST', 1, 'notes')) return addNote(request, deps, who);
  if (root === 'notes' && first) {
    const note = id(first, 'note');
    if (method === 'PATCH' && segments.length === 2) return setStatus(request, deps, who, note);
    if (method === 'DELETE' && segments.length === 2) return removeNote(deps, who, note);
    if (method === 'POST' && segments.length === 3 && second === 'messages') return addMessage(request, deps, who, note);
  }
  if (at('POST', 1, 'import')) return importNotes(request, deps, who);
  return refuse(404, 'No such endpoint.');
}

async function login(request, { config, limiter, env }) {
  if (!trustedOrigin(request, env)) refuse(403, 'This request did not come from the site.');
  const { passphrase } = await body(request, 4096);
  // Count before checking, so parallel guesses cannot slip past the limit.
  if (!await allowLoginAttempt(limiter, config.master, request)) return json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429, { 'Retry-After': '900' });
  if (!await verifyPassword(passphrase, config.record)) refuse(401, 'That passphrase did not match.');
  return json({ ok: true }, 200, { 'Set-Cookie': loginCookie(config, env) });
}

// One request the page can poll: everything, or just "nothing changed".
async function sync(request, { config, data, env }, who) {
  const snapshot = await data.snapshot(), known = new URL(request.url).searchParams.get('etag');
  const extra = who.owner && signedIn(config, sessionCookie(request)) && shouldRenew(request) ? { 'Set-Cookie': loginCookie(config, env) } : {};
  if (known === snapshot.etag) return json({ etag: snapshot.etag, unchanged: true }, 200, extra);
  return json({ etag: snapshot.etag, tunes: snapshot.tunes, notes: snapshot.notes }, 200, extra);
}

// ---- versions ----
async function startVersion(request, { data }, who, tune) {
  const input = await body(request, 512 * 1024);
  const label = text(input.label, 'label', { max: 80 }), version = slug(label);
  const bpm = number(input.bpm, 'bpm', 20, 400), bars = number(input.bars, 'bars', 1, 5000, true);
  const contentType = input.contentType ?? 'audio/mpeg';
  if (!Object.hasOwn(audioTypes, contentType)) refuse(400, `contentType must be one of ${Object.keys(audioTypes).join(', ')}.`);
  const known = await data.read(paths.tune(tune));
  const details = known ?? {
    id: tune,
    name: text(input.name, 'name (needed for a new tune)', { max: 120 }),
    num: number(input.num ?? Number(tune), 'num (needed for a new tune)', 0, 100000),
  };
  if (await data.read(paths.version(tune, version))) refuse(409, `Version "${label}" already exists on this tune. Use a new label.`);
  const uploadId = randomUUID(), audioPath = `audio/${tune}/${version}-${uploadId}.${audioTypes[contentType]}`;
  let peaksPath = null;
  if (input.peaks !== undefined) {
    if (!Array.isArray(input.peaks) || !input.peaks.length || input.peaks.length > 20000 || !input.peaks.every(peak => typeof peak === 'number' && peak >= 0 && peak <= 1)) refuse(400, 'peaks must be 1-20000 numbers from 0 to 1.');
    peaksPath = `peaks/${tune}/${version}-${uploadId}.json`;
  }
  const record = {
    id: version, tune, label, bpm, bars,
    seconds: input.seconds === undefined ? bars * 240 / bpm : number(input.seconds, 'seconds', 0.1, 36000),
    info: text(input.info, 'info', { required: false }), by: who.name, contentType, audioPath, peaksPath,
  };
  const uploadUrl = await data.storage.uploadUrl(audioPath, { type: contentType, maxBytes: MAX_AUDIO, origin: new URL(request.url).origin });
  if (peaksPath) await data.storage.create(peaksPath, JSON.stringify(input.peaks));
  await data.storage.create(paths.upload(uploadId), JSON.stringify({ tune: details, version: record }));
  return json({
    uploadId, version, uploadUrl, uploadMethod: 'PUT', uploadHeaders: { 'Content-Type': contentType },
    completeUrl: `/api/listen/tunes/${tune}/versions/${version}/complete`,
  }, 201);
}

// The version only becomes visible here, once its audio is really stored.
async function finishVersion(request, { data }, tune, version) {
  const uploadId = id((await body(request)).uploadId, 'uploadId');
  const pending = JSON.parse(await data.storage.read(paths.upload(uploadId), { fresh: true }) ?? 'null');
  if (!pending || pending.version.tune !== tune || pending.version.id !== version) refuse(404, 'No such upload for this version.');
  const size = await data.storage.size(pending.version.audioPath);
  if (!size) refuse(409, 'The audio has not been uploaded yet. PUT it to uploadUrl first.');
  await data.create(paths.tune(tune), pending.tune);
  const path = paths.version(tune, version);
  const { object, created } = await data.create(path, { ...pending.version, size, at: data.time() });
  if (!created && object.audioPath !== pending.version.audioPath) refuse(409, 'Another upload already used this version label. Use a new label.');
  await data.touch();
  const snapshot = await data.snapshot([path, paths.tune(tune)]);
  return json({ tune: snapshot.tunes.find(entry => entry.id === tune) }, created ? 201 : 200);
}

// "bytes=a-b", "bytes=a-" or "bytes=-n". Anything else is served whole.
export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[1] && match[2] && Number(match[2]) < start) return null;
  return start >= size || (!match[1] && Number(match[2]) === 0) ? 'unsatisfiable' : { start, end };
}

async function file(request, { data }, tune, versionId, kind) {
  const version = await data.read(paths.version(tune, versionId));
  const path = version?.[`${kind}Path`];
  if (!path) refuse(404, `No ${kind} for this version.`);
  // Stored files never change, so the browser may keep its private copy.
  const etag = `"${createHash('sha256').update(path).digest('hex').slice(0, 24)}"`;
  const common = { ...headers, 'Cache-Control': 'private, max-age=604800, immutable', ETag: etag };
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: common });
  if (kind === 'peaks') {
    const peaks = await data.storage.read(path);
    if (peaks === null) refuse(404, 'No peaks for this version.');
    return new Response(request.method === 'HEAD' ? null : peaks, { headers: { ...common, 'Content-Type': 'application/json' } });
  }
  const { size, contentType } = version, condition = request.headers.get('if-range');
  const range = condition && condition !== etag ? null : byteRange(request.headers.get('range'), size);
  const media = { ...common, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' };
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...media, 'Cache-Control': 'no-store', 'Content-Range': `bytes */${size}` } });
  const length = range ? range.end - range.start + 1 : size;
  const answer = { status: range ? 206 : 200, headers: { ...media, 'Content-Length': String(length), ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` }) } };
  if (request.method === 'HEAD') return new Response(null, answer);
  const stream = await data.storage.open(path, { ...range, signal: request.signal });
  if (!stream) refuse(404, 'The audio file is missing.');
  return new Response(stream, answer);
}

// ---- notes ----
async function listNotes(request, { data }) {
  const query = new URL(request.url).searchParams, snapshot = await data.snapshot();
  const [tune, version, state, since] = ['tune', 'version', 'status', 'since'].map(name => query.get(name));
  if (state) status(state);
  const from = since ? when(since, 'since') : '';
  const notes = snapshot.notes.filter(note => (!tune || note.tune === tune) && (!version || note.version === version || note.versionLabel === version) &&
    (!state || note.status === state) && (!from || note.updatedAt >= from));
  // Overlap by a minute: a write stamped just before this listing may land just after it.
  return json({ notes, deleted: from ? snapshot.deleted.filter(entry => entry.at >= from).map(entry => entry.id) : [], next: new Date(snapshot.listedAt - 60_000).toISOString() });
}

async function requireNote(data, note) {
  if (await data.isDeleted(note)) refuse(410, 'This note was deleted.');
  return await data.read(paths.note(note)) ?? refuse(404, 'No such note.');
}
async function answer(data, note, path, status) {
  await data.touch();
  const snapshot = await data.snapshot([path]);
  const result = snapshot.notes.find(entry => entry.id === note);
  if (!result) refuse(410, 'This note was deleted.');
  return json({ note: result }, status);
}

async function addNote(request, { data }, who) {
  const input = await body(request), note = id(input.id ?? randomUUID());
  const tuneId = id(input.tune, 'tune'), wanted = text(String(input.version ?? ''), 'version', { max: 80 });
  const version = await data.read(paths.version(tuneId, slug(wanted)));
  if (!version) refuse(404, 'No such tune or version.');
  const t = number(input.t, 't', 0, 36000), kind = tag(input.tag), words = text(input.text, 'text', { required: false });
  if (!kind && !words) refuse(400, 'Write some text, or set tag to Good or Bad.');
  if (await data.isDeleted(note)) refuse(410, 'This note was deleted.');
  const { object, created } = await data.create(paths.note(note), {
    id: note, tune: tuneId, version: version.id, versionLabel: version.label, t, bar: barAt(t, version.bpm), tag: kind, text: words, by: who.name, at: data.time(),
  });
  // The same id again is a retry after a lost answer.
  if (!created && (object.by !== who.name || object.tune !== tuneId || object.t !== t || object.text !== words)) refuse(409, 'A different note already has this id.');
  return answer(data, note, paths.note(note), created ? 201 : 200);
}

async function addMessage(request, { data }, who, note) {
  const input = await body(request), message = id(input.id ?? randomUUID()), words = text(input.text, 'text');
  await requireNote(data, note);
  const path = paths.message(note, message);
  const { object, created } = await data.create(path, { id: message, by: who.name, text: words, at: data.time() });
  if (!created && (object.by !== who.name || object.text !== words)) refuse(409, 'A different message already has this id.');
  return answer(data, note, path, created ? 201 : 200);
}

async function setStatus(request, { data }, who, note) {
  const input = await body(request), next = status(input.status), event = randomUUID();
  const seenAt = input.seenAt === undefined ? undefined : when(input.seenAt, 'seenAt');
  await requireNote(data, note);
  const path = paths.status(note, event);
  await data.create(path, { id: event, by: who.name, status: next, seenAt, at: data.time() });
  return answer(data, note, path, 200);
}

async function removeNote({ data }, who, note) {
  if (!await data.isDeleted(note)) {
    const existing = await requireNote(data, note);
    if (!who.owner && existing.by !== who.name) refuse(403, 'Agents can only delete their own notes. Set the status to done instead.');
    // The marker goes first, so a reply arriving now cannot bring the note back.
    await data.create(paths.deleted(note), { id: note, by: who.name, at: data.time() });
  }
  await data.storage.remove(await data.storage.list(`data/notes/${note}/`));
  await data.touch();
  return json({ deleted: note });
}

// ---- import ----
// Everything gets an id derived from the source, so repeating an import only
// adds what is missing.
async function importNotes(request, { data }, who) {
  if (!who.import) refuse(403, 'This token may not import.');
  const input = await body(request, 2 * 1024 * 1024);
  if (!Array.isArray(input.notes) || input.notes.length > 200) refuse(400, 'notes must be a list of at most 200 notes.');
  const planned = input.notes.map((note, index) => {
    try { return planImport(note); } catch (error) { return refuse(error.status ?? 400, `Note ${index + 1}: ${error.message}`); }
  });
  const snapshot = await data.snapshot(), removed = new Set(snapshot.deleted.map(entry => entry.id));
  const result = { added: 0, existing: 0, deleted: 0, messagesAdded: 0 };
  for (const { id: note, objects } of planned) {
    if (removed.has(note)) { result.deleted++; continue; }
    for (const [path, value] of objects) {
      const isNote = path === paths.note(note);
      const created = !snapshot.paths.has(path) && (await data.create(path, value)).created;
      if (isNote) result[created ? 'added' : 'existing']++;
      else if (created && path.includes('/messages/')) result.messagesAdded++;
    }
  }
  await data.touch();
  return json(result);
}

function planImport(source) {
  if (!source || typeof source !== 'object') refuse(400, 'not an object.');
  const note = id(source.id), at = when(source.at, 'at'), label = text(String(source.version ?? ''), 'version', { max: 80 });
  const author = by => by === 'me' ? OWNER : /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(by ?? '') ? by.toLowerCase().replace(/[ ._]+/g, '-') : 'agent';
  const record = {
    id: note, tune: id(source.tune, 'tune'), version: slug(label), versionLabel: label, t: number(source.t, 't', 0, 36000),
    bar: number(source.bar, 'bar', 1, 100000, true), tag: tag(source.tag), text: text(source.text, 'text', { required: false }), by: OWNER, at,
  };
  const objects = [[paths.note(note), record]], seen = new Map(), times = [at];
  const thread = Array.isArray(source.thread) ? source.thread : [];
  // The older single reply has no time of its own; it sits right after the note.
  const reply = text(source.reply, 'reply', { required: false });
  if (reply && !thread.some(message => message.by !== 'me' && String(message.text).trim() === reply)) {
    const time = new Date(Date.parse(at) + 1).toISOString();
    objects.push([paths.message(note, 'imported-reply'), { id: 'imported-reply', by: 'agent', text: reply, at: time }]);
    times.push(time);
  }
  for (const message of thread) {
    const time = when(message.at, 'thread time'), key = `${message.by}|${time}`, copy = seen.get(key) ?? 0;
    seen.set(key, copy + 1);
    const messageId = `imported-${createHash('sha256').update(`${key}|${copy}`).digest('hex').slice(0, 20)}`;
    objects.push([paths.message(note, messageId), { id: messageId, by: author(message.by), text: text(message.text, 'thread text'), at: time }]);
    times.push(time);
  }
  if (status(source.status ?? 'open') === 'done') {
    // Just after the last imported message, so later replies here still reopen it.
    const time = new Date(Math.max(...times.map(Date.parse)) + 1).toISOString();
    objects.push([paths.status(note, 'imported-done'), { id: 'imported-done', by: 'import', status: 'done', at: time }]);
  }
  return { id: note, objects };
}
