// Copies existing tunes, MP3s and notes into /listen. Safe to run again: it
// only adds what is missing. The token needs "import": true.
//   LISTEN_TOKEN=... node scripts/listen-import.mjs --site https://www.kasptrax.com \
//     --dir <folder with audio and peaks> --tunes tunes.json --notes notes.json [--dry-run]
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const types = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac' };
const rows = (value, key) => {
  const list = Array.isArray(value) ? value : value?.[key];
  if (!Array.isArray(list)) throw new Error(`Expected a list of ${key}.`);
  return list;
};

export async function runImport({ site, token, dir, tunes, notes, dryRun = false, transport = fetch, log = console.log }) {
  const origin = new URL(site);
  // Never send the token over a readable connection.
  if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw new Error('--site must use https.');
  const call = async (method, path, body) => {
    const response = await transport(new URL(path, origin), {
      method, redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${data.error}`);
    return data;
  };
  const existing = new Map((await call('GET', '/api/listen/tunes')).tunes.map(tune => [tune.id, tune]));
  const result = { versionsAdded: 0, versionsExisting: 0, added: 0, existing: 0, deleted: 0, messagesAdded: 0 };

  for (const tune of tunes) {
    const id = String(tune.id);
    if (existing.get(id)?.versions.some(version => version.label === tune.version)) { result.versionsExisting++; continue; }
    const contentType = types[extname(tune.audio).toLowerCase()];
    if (!contentType) throw new Error(`Tune ${id}: unknown audio type.`);
    const audio = await readFile(resolve(dir, tune.audio));
    const peaks = tune.peaks ? JSON.parse(await readFile(resolve(dir, tune.peaks), 'utf8')) : undefined;
    log(`${dryRun ? 'Would add' : 'Adding'} tune ${id}, ${tune.version} (${(audio.length / 1e6).toFixed(1)} MB)`);
    if (!dryRun) {
      const upload = await call('POST', `/api/listen/tunes/${encodeURIComponent(id)}/versions`, {
        label: tune.version, bpm: tune.bpm, bars: Math.max(1, Math.ceil(tune.seconds * tune.bpm / 240 - 0.01)), seconds: tune.seconds,
        info: tune.info ?? '', name: tune.name, num: Number(tune.num), contentType, peaks,
      });
      const stored = await transport(new URL(upload.uploadUrl, origin), { method: upload.uploadMethod, headers: upload.uploadHeaders, body: audio });
      if (!stored.ok) throw new Error(`Tune ${id}: the audio upload failed with ${stored.status}.`);
      await call('POST', upload.completeUrl, { uploadId: upload.uploadId });
    }
    result.versionsAdded++;
  }
  if (dryRun) { log(`Would send ${notes.length} notes`); return result; }
  for (let start = 0; start < notes.length; start += 50) {
    const batch = await call('POST', '/api/listen/import', { notes: notes.slice(start, start + 50) });
    for (const key of Object.keys(batch)) result[key] += batch[key];
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { site: { type: 'string' }, dir: { type: 'string', default: '.' }, tunes: { type: 'string' }, notes: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  if (!values.site || !process.env.LISTEN_TOKEN || (!values.tunes && !values.notes)) throw new Error('Needs --site, --tunes and/or --notes, and LISTEN_TOKEN in the environment.');
  const read = async (path, key) => (path ? rows(JSON.parse(await readFile(path, 'utf8')), key) : []);
  const result = await runImport({
    site: values.site, token: process.env.LISTEN_TOKEN, dir: values.dir, dryRun: values['dry-run'],
    tunes: await read(values.tunes, 'tunes'), notes: await read(values.notes, 'notes'),
  });
  console.log(result);
}
