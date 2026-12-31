import test from 'node:test';
import assert from 'node:assert/strict';
import { barAt, barMarks, clock, delivered, load, loadOutbox, nextToSend, nextWithoutNotes, save, withOutbox } from '../src/lib/listen/state.ts';

const note = (id, extra = {}) => ({ id, tune: '1', version: 'a', versionLabel: 'A', t: 5, bar: 3, tag: '', text: id, by: 'kasper', at: '2026-01-01T00:00:00Z', updatedAt: '', status: 'open', thread: [], ...extra });
const queued = (id, extra = {}) => ({ kind: 'note', id, tune: '1', version: 'a', versionLabel: 'A', t: 1, bar: 1, tag: '', text: id, at: '2026-01-01T00:00:01Z', state: 'waiting', ...extra });
const reply = (id, target, extra = {}) => ({ kind: 'reply', id, note: target, text: id, at: '2026-01-01T00:00:02Z', state: 'waiting', ...extra });
const memory = () => {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key), key: index => [...map.keys()][index] ?? null, get length() { return map.size; } };
};

test('bars start exactly on their downbeat', () => {
  assert.equal(barAt(0, 128), 1);
  for (let bar = 1; bar < 400; bar++) for (const bpm of [97, 120, 128, 133.33]) assert.equal(barAt((bar - 1) * 240 / bpm, bpm), bar);
  assert.equal(clock(72.9), '1:12');
  const marks = barMarks(178, 360);
  assert(marks.length >= 4 && marks.length <= 8);
  assert.equal(marks[0], 1);
});

test('unsent notes and replies are shown, in order, without duplicates', () => {
  const shown = withOutbox([note('n1', { status: 'done' })], [queued('n2'), reply('r1', 'n1'), reply('r2', 'n2')]);
  assert.deepEqual(shown.map(entry => entry.id), ['n2', 'n1']);
  assert.equal(shown[0].delivery, 'waiting');
  assert.deepEqual([shown[1].status, shown[1].thread.length], ['open', 1]);
  assert.equal(withOutbox([note('n2', { thread: [{ id: 'r2' }] })], [queued('n2'), reply('r2', 'n2')])[0].thread.length, 1);
});

test('a reply waits for its own note, and sent items leave once listed', () => {
  assert.equal(nextToSend([reply('r', 'n'), queued('n')], new Set()).id, 'n');
  assert.equal(nextToSend([queued('n', { state: 'failed' }), reply('r', 'n')], new Set()), undefined);
  assert.equal(nextToSend([queued('n', { state: 'sent' }), reply('r', 'n')], new Set()).id, 'r');
  const items = [queued('n1', { state: 'sent', sentAt: 1000 }), queued('n2', { state: 'sent', sentAt: 1000 }), queued('n3')];
  assert.deepEqual(delivered(items, [note('n1')], 2000).map(item => item.id), ['n1']);
  assert.deepEqual(delivered(items, [], 200_000).map(item => item.id), ['n1', 'n2']);
});

test('the next tune is the next one whose current version has no notes', () => {
  const tune = (id, currentVersion) => ({ id, currentVersion }), tunes = [tune('1', 'a'), tune('2', 'a'), tune('3', 'b')];
  const notes = [note('x', { tune: '2' }), note('y', { tune: '3', version: 'a' })];
  assert.equal(nextWithoutNotes(tunes, notes, '1').id, '3');
  assert.equal(nextWithoutNotes(tunes, notes, '3').id, '1');
  assert.equal(nextWithoutNotes([tune('1', 'a')], [], '1'), undefined);
});

test('drafts and queued items survive a reload, and blocked storage is reported', () => {
  const store = memory();
  assert.equal(save(store, 'draft:1', { text: 'half' }), true);
  save(store, 'outbox:b', queued('b', { at: '2' })); save(store, 'outbox:a', queued('a', { at: '1' }));
  assert.deepEqual(load(store, 'draft:1'), { text: 'half' });
  assert.deepEqual(loadOutbox(store).map(item => item.id), ['a', 'b']);
  assert.equal(save({ setItem() { throw new Error('full'); } }, 'x', 1), false);
});
