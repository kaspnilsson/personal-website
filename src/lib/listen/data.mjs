import { createHash, randomUUID } from 'node:crypto';

// Every fact is its own write-once object, so no two writers touch the same
// one: a note, each message, and each status change. The visible state is
// computed from the set of objects. Only rev.json is overwritten; it just says
// "something changed", so it does not matter which writer wins.
const paths = {
  rev: 'rev.json',
  tune: id => `data/tunes/${id}/tune.json`,
  version: (tune, id) => `data/tunes/${tune}/versions/${id}.json`,
  note: id => `data/notes/${id}/note.json`,
  message: (note, id) => `data/notes/${note}/messages/${id}.json`,
  status: (note, id) => `data/notes/${note}/status/${id}.json`,
  deleted: id => `data/deleted/${id}.json`,
  upload: id => `uploads/${id}.json`,
};
export { paths };
export const OWNER = 'kasper';
// Listing consistency is not documented, so list once more after this delay.
const SETTLE_MS = 30_000;

async function mapLimit(items, limit, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

export class ListenData {
  constructor(storage, now = Date.now) {
    this.storage = storage; this.now = now;
    this.objects = new Map(); this.current = null; this.loading = new Map();
  }
  time() { return new Date(this.now()).toISOString(); }

  // Returns the stored object, and whether this call created it.
  async create(path, value) {
    const created = await this.storage.create(path, JSON.stringify(value));
    const object = created ? value : JSON.parse(await this.storage.read(path, { fresh: true }));
    this.objects.set(path, object);
    return { object, created };
  }
  async read(path) {
    if (this.objects.has(path)) return this.objects.get(path);
    const text = await this.storage.read(path, { fresh: true });
    if (text === null) return null;
    const object = JSON.parse(text);
    this.objects.set(path, object);
    return object;
  }
  async isDeleted(note) { return await this.read(paths.deleted(note)) !== null; }
  // Call after the objects are stored, so a reader that sees the new marker
  // also finds them.
  async touch() { await this.storage.replace(paths.rev, JSON.stringify({ id: randomUUID(), at: this.now() })); }

  // `ensure` lists paths just written here, in case the listing lags.
  async snapshot(ensure = []) {
    const text = await this.storage.read(paths.rev, { fresh: true });
    const rev = text ? JSON.parse(text) : { id: 'empty', at: 0 };
    const seen = this.current;
    const settled = seen && (seen.listedAt - rev.at >= SETTLE_MS || this.now() - rev.at < SETTLE_MS);
    if (seen?.rev === rev.id && settled && ensure.every(path => seen.paths.has(path))) return seen;
    const key = [rev.id, ...ensure].join('|');
    if (!this.loading.has(key)) {
      this.loading.set(key, this.load(rev.id, ensure).finally(() => this.loading.delete(key)));
    }
    return this.loading.get(key);
  }
  async load(rev, ensure) {
    const listedAt = this.now();
    const found = new Set([...await this.storage.list('data/'), ...ensure]);
    await mapLimit([...found].filter(path => !this.objects.has(path)), 32, async path => {
      const text = await this.storage.read(path) ?? await this.storage.read(path, { fresh: true });
      if (text === null) found.delete(path); // removed since the listing
      else this.objects.set(path, JSON.parse(text));
    });
    const sorted = [...found].sort();
    const snapshot = {
      rev, listedAt, paths: found,
      etag: createHash('sha256').update(sorted.join('\n')).digest('base64url').slice(0, 22),
      ...build(sorted.map(path => [path, this.objects.get(path)]).filter(([, value]) => value)),
    };
    if (!this.current || this.current.listedAt <= listedAt) this.current = snapshot;
    return snapshot;
  }
}

export function build(entries) {
  const tunes = new Map(), notes = new Map(), parts = [], deleted = [];
  for (const [path, value] of entries) {
    const [, kind, id, child] = path.split('/');
    if (kind === 'deleted') deleted.push({ id: value.id, at: value.at });
    else if (kind === 'tunes') {
      const tune = tunes.get(id) ?? { versions: [] };
      if (child === 'versions') tune.versions.push(value); else Object.assign(tune, value);
      tunes.set(id, tune);
    } else if (child === 'note.json') notes.set(id, { ...value, status: 'open', thread: [], events: [] });
    else parts.push([id, child, value]);
  }
  for (const { id } of deleted) notes.delete(id);
  for (const [id, kind, value] of parts) {
    const note = notes.get(id);
    if (!note) continue; // deleted, or the note itself has not been listed yet
    if (kind === 'messages') note.thread.push(value);
    else note.events.push(value);
  }
  const list = [...notes.values()].map(finishNote)
    .sort((a, b) => a.t - b.t || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const tuneList = [...tunes.values()].filter(tune => tune.id && tune.versions.length).map(tune => {
    const versions = tune.versions.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(publicVersion);
    return { ...tune, versions, currentVersion: versions.at(-1).id, openNotes: list.filter(note => note.tune === tune.id && note.status === 'open').length };
  }).sort((a, b) => a.num - b.num || a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { tunes: tuneList, notes: list, deleted };
}

function finishNote({ events, ...note }) {
  const byTime = (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
  note.thread.sort(byTime);
  const replies = note.thread.filter(message => message.by === OWNER);
  // The latest event wins. A reply from Kasper reopens the note, and a "done"
  // from someone who had not seen that reply yet does not close it again.
  let status = 'open', last = '';
  for (const event of events.sort(byTime)) {
    const unseen = event.status === 'done' && event.seenAt && replies.some(message => message.at > event.seenAt);
    if (!unseen) { status = event.status; last = event.at; }
  }
  if (replies.some(message => message.at > last)) status = 'open';
  const updatedAt = [note.at, ...note.thread.map(message => message.at), ...events.map(event => event.at)].sort().at(-1);
  return { ...note, status, updatedAt };
}

function publicVersion({ audioPath, peaksPath, ...version }) {
  const base = `/api/listen/tunes/${version.tune}/versions/${version.id}`;
  return { ...version, audio: audioPath ? `${base}/audio` : null, peaks: peaksPath ? `${base}/peaks` : null };
}
