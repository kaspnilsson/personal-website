import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runImport } from '../scripts/listen-import.mjs';
import { setup, site, tokens } from './listen-helpers.mjs';

const at = minute => `2026-01-02T10:${String(minute).padStart(2, '0')}:00.000Z`;
const fixture = () => ({
  tunes: [{ id: '10', num: 10, name: 'Fixture Ten', bpm: 128, seconds: 333.75, version: 'Live 1', audio: 'audio/10.mp3', peaks: '10-peaks.json', info: 'Made up' }],
  notes: [
    { id: 'n1', tune: '10', version: 'Live 1', t: 71.27, bar: 39, tag: '', text: 'Kick is late', status: 'open', reply: 'Moved it', thread: [{ by: 'me', text: 'Better', at: at(5) }], at: at(1) },
    { id: 'n2', tune: '10', version: 'Older', t: 5, bar: 3, tag: 'Good', text: '', status: 'done', reply: 'Kept', thread: [{ by: 'Claude', text: 'Kept', at: at(2) }, { by: 'me', text: 'Thanks', at: at(3) }], at: at(1) },
  ],
});

test('import keeps ids, times and threads, and repeating it adds only what is new', async t => {
  const { directory, call, read, login } = setup(t);
  mkdirSync(join(directory, 'in/audio'), { recursive: true });
  writeFileSync(join(directory, 'in/audio/10.mp3'), Buffer.alloc(5000, 1));
  writeFileSync(join(directory, 'in/10-peaks.json'), '[0,0.4,1]');
  const transport = (url, { method, headers, body }) => call(method, String(url), { as: null, headers, body: typeof body === 'string' ? JSON.parse(body) : body });
  const run = (data, token = tokens.claude) => runImport({ site, token, dir: join(directory, 'in'), ...data, transport, log: () => {} });

  assert.deepEqual(await run(fixture()), { versionsAdded: 1, versionsExisting: 0, added: 2, existing: 0, deleted: 0, messagesAdded: 4 });
  assert.deepEqual(await run(fixture()), { versionsAdded: 0, versionsExisting: 1, added: 0, existing: 2, deleted: 0, messagesAdded: 0 });
  const { notes } = await read('GET', 'notes');
  const n1 = notes.find(note => note.id === 'n1'), n2 = notes.find(note => note.id === 'n2');
  assert.deepEqual([n1.by, n1.at, n1.t, n1.bar, n1.status], ['kasper', at(1), 71.27, 39, 'open']);
  assert.deepEqual(n1.thread.map(message => [message.by, message.text]), [['agent', 'Moved it'], ['kasper', 'Better']]);
  assert.deepEqual([n2.status, n2.version, n2.versionLabel, n2.thread.length], ['done', 'older', 'Older', 2]);
  assert.equal(n2.thread[0].by, 'claude');
  assert.equal((await read('GET', 'tunes')).tunes[0].versions[0].bars, 178);

  // Newer activity on the site, and in the source, both survive a repeat.
  const session = await login();
  await read('POST', 'notes/n2/messages', { as: session, body: { text: 'Changed my mind' } });
  await read('DELETE', 'notes/n1', { as: session });
  const more = fixture();
  more.notes[1].thread.push({ by: 'me', text: 'One more', at: at(4) });
  assert.deepEqual(await run(more), { versionsAdded: 0, versionsExisting: 1, added: 0, existing: 1, deleted: 1, messagesAdded: 1 });
  const [only] = (await read('GET', 'notes')).notes;
  assert.deepEqual([only.id, only.status, only.thread.length], ['n2', 'open', 4]);

  await assert.rejects(run(fixture(), tokens.codex), /may not import/);
  await assert.rejects(runImport({ site: 'http://example.com', token: 'x', tunes: [], notes: [], transport }), /https/);
});
