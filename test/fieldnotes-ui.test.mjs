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

test('clothing adapter matches houses UX parity (phone swipe, kicker/tag, editorial deck sort, checks & score bars)', async () => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevLoc = globalThis.location;
  const fakeCatalog = {
    token: 'tok',
    profile: { person: { chestInches: 39, waistInches: { min: 29, max: 30 }, topSizes: ['S'] }, shopping: { requireEditorialReview: true } },
    exchangeRates: { base: 'USD', date: '2026-12-06', rates: { JPY: 155 } },
    crawl: { startedAt: new Date().toISOString(), coverage: { workers: [] } },
    items: [
      {
        candidate: { id: 'p1', brand: 'Tilak', title: 'Tilak Noshaq Jacket', size: 'S', source: 'mercari-jp', url: 'https://jp.mercari.com/item/m1', priceOriginal: { amount: 46500, currency: 'JPY' }, condition: '目立った傷や汚れなし', measurements: { chestInches: 20.9, lengthInches: 26.8 }, imageUrl: 'https://example.com/1.jpg', availabilityCheckedAt: '2026-12-06T00:00:00Z' },
        score: 92, rankScore: 92, qualified: true, stockVerified: true, status: 'new', latestCapture: true,
        reasons: ['top-priority target: Tilak MiG black', 'chest ease looks wearable: 41.8 in garment chest', 'preferred color: black, ブラック, 黒', 'style terms: shell, stretch'],
        cautions: [],
        deal: { label: 'unknown', adjustment: 0, costCompleteness: 'listing-only', caveats: ['excludes shipping'] },
        normalizedEditorialSummary: { verdict: 'recommend', rationale: 'Clean black softshell with good chest width.', valueAssessment: 'Fair price.', limitations: ['No cuff close-up'] },
      },
      {
        candidate: { id: 'p2', brand: 'Acronym', title: 'Acronym J58', size: 'S', source: 'grailed', url: 'https://www.grailed.com/listings/2', priceOriginal: { amount: 900, currency: 'USD' }, condition: 'Used', measurements: {}, imageUrl: 'https://example.com/2.jpg', availabilityCheckedAt: '2026-12-06T00:00:00Z' },
        score: 100, rankScore: 100, qualified: false, stockVerified: false, status: 'new', latestCapture: true,
        reasons: ['brand match: Acronym'],
        cautions: ['over max price: $900'],
        deal: { label: 'unknown', adjustment: 0, costCompleteness: 'listing-only', caveats: [] },
        normalizedEditorialSummary: { verdict: 'pass', rationale: 'Too expensive.', valueAssessment: 'High.', limitations: [] },
      },
    ],
  };
  try {
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => fakeCatalog });
    globalThis.location = { reload() {} };
    const { default: clothing } = await import('../src/fieldnotes-ui/clothing.js');
    assert.equal(clothing.defaultLayout(true), 'swipe');
    assert.equal(clothing.defaultLayout(false), 'list');
    const loaded = await clothing.load();
    const sorted = clothing.deckSort(loaded.items);
    assert.equal(sorted[0].id, 'p1', 'editorial recommend should sort ahead of a higher-score pass');
    assert.equal(sorted[0].swipeKicker, 'Tilak');
    assert.equal(sorted[0].swipeTag, 'Size S');
    assert.equal(sorted[0].tileMeta, 'Tilak · S');
    assert.equal(sorted[0].badge, 'Worth a look');
    assert.match(sorted[0].facts, /20\.9″ chest/);
    assert.match(sorted[0].facts, /Good used/);
    assert.match(sorted[0].facts, /Mercari Japan/);
    assert.equal(sorted[0].shortPrice, '≈$300');
    const detailHtml = clothing.detailSections(sorted[0]);
    assert.match(detailHtml, /class="checks"/);
    assert.match(detailHtml, /Worth checking/);
    assert.match(detailHtml, /class="bar"/);
    assert.match(detailHtml, /class="gate"/);
    assert.doesNotMatch(detailHtml, /\sstyle=["'`]/);
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.location = prevLoc;
  }
});
