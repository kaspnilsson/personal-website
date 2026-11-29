import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bundle } from '../scripts/build-fieldnotes-ui.mjs';

const assets = JSON.parse(readFileSync(new URL('../src/lib/fieldnotes/assets.json', import.meta.url), 'utf8'));

test('the served Fieldnotes bundle matches src/fieldnotes-ui', () => {
  assert.equal(readFileSync(new URL('../src/lib/fieldnotes/assets.json', import.meta.url), 'utf8'), bundle(), 'run node scripts/build-fieldnotes-ui.mjs');
});

test('one shell serves every collection, and both adapters ship', () => {
  assert.match(assets['index.html'], /<body data-collection="clothing">/);
  for (const f of ['app.js', 'util.js', 'deck.js', 'map.js', 'clothing.js', 'houses.js', 'style.css', 'leaflet.js', 'leaflet.css']) assert.ok(assets[f], f);
});

test('generated markup never uses inline style attributes (strict CSP)', () => {
  for (const [name, text] of Object.entries(assets)) {
    if (name.startsWith('leaflet')) continue;
    assert.doesNotMatch(text, /\sstyle=["'`]/, `${name} has an inline style attribute`);
  }
});
