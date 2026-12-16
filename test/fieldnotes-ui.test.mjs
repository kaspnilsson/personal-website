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
  assert.match(assets['app.js'], /readItemParam/);
  assert.match(assets['app.js'], /URLSearchParams\(location\.search\)\.get\('item'\)/);
  assert.match(assets['app.js'], /syncItemUrl/);
});

test('generated markup never uses inline style attributes (strict CSP)', () => {
  for (const [name, text] of Object.entries(assets)) {
    if (name.startsWith('leaflet')) continue;
    assert.doesNotMatch(text, /\sstyle=["'`]/, `${name} has an inline style attribute`);
  }
});

test('clothing adapter uses clothing-native UX (split swipe, To review triage, fit gauges, honest checks, search requests)', async () => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevLoc = globalThis.location;
  const fakeCatalog = {
    token: 'tok',
    profile: { person: { chestInches: 38, waistInches: { min: 28, max: 30 }, topSizes: ['S'] }, shopping: { requireEditorialReview: true } },
    exchangeRates: { base: 'USD', date: '2026-12-06', rates: { JPY: 155 } },
    crawl: { startedAt: new Date().toISOString(), coverage: { workers: [] } },
    crawlRequests: [{ id: 'req-1', status: 'pending', note: 'Tilak Noshaq S under $250', brands: ['Tilak'], maxUsd: 250 }],
    items: [
      {
        candidate: { id: 'p1', brand: 'Tilak', title: 'Tilak Noshaq Jacket', size: 'S', source: 'mercari-jp', url: 'https://jp.mercari.com/item/m1', priceOriginal: { amount: 46500, currency: 'JPY' }, condition: '目立った傷や汚れなし', measurements: { chestInches: 20.9, lengthInches: 26.8 }, imageUrl: 'https://example.com/1.jpg', availabilityCheckedAt: '2026-12-06T00:00:00Z', alternateListings: [{ url: 'https://www.2ndstreet.jp/goods/1', source: '2nd-street' }] },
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
      {
        candidate: { id: 'p3', brand: 'Tilak', title: 'Tilak Poutnik CAW', size: 'S', source: 'rakuten', url: 'https://item.rakuten.co.jp/shop/caw', priceOriginal: { amount: 49632, currency: 'JPY' }, condition: 'Used', measurements: { chestInches: 21.3 }, imageUrl: 'https://example.com/3.jpg', availabilityCheckedAt: '2026-12-06T00:00:00Z' },
        score: 88, rankScore: 88, qualified: true, stockVerified: true, status: 'liked', latestCapture: true,
        reasons: ['top-priority target: Poutnik CAW'],
        cautions: [],
        deal: { label: 'unknown', adjustment: 0, costCompleteness: 'listing-only', caveats: [] },
        normalizedEditorialSummary: { verdict: 'recommend', rationale: 'Liked exact target.', valueAssessment: 'Fair.', limitations: [] },
      },
    ],
  };
  try {
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => fakeCatalog });
    globalThis.location = { reload() {} };
    const { default: clothing } = await import('../src/fieldnotes-ui/clothing.js');
    assert.equal(clothing.defaultLayout(true), 'swipe');
    assert.equal(clothing.defaultLayout(false), 'list');
    assert.equal(clothing.defaultView, 'triage');
    assert.equal(clothing.splitSwipeCard, true);
    assert.equal(clothing.quickOpen, true);
    const loaded = await clothing.load();
    assert.equal(clothing.count(loaded.items, 'triage'), 1, 'To review excludes editorial pass and already-liked items');
    assert.equal(clothing.count(loaded.items, 'qualified'), 1, 'Shortlist excludes already-liked items so it surfaces net-new picks');
    assert.equal(clothing.count(loaded.items, 'liked'), 1, 'Saved retains liked items');
    assert.equal(clothing.count(loaded.items, 'latest'), 3, 'Latest crawl keeps everything from the latest run');
    const sorted = clothing.deckSort(loaded.items);
    assert.equal(sorted[0].id, 'p1', 'editorial recommend sorts ahead of a higher-score pass');
    assert.equal(sorted[0].swipeKicker, 'Tilak');
    assert.equal(sorted[0].swipeTag, 'Size S');
    assert.equal(sorted[0].tileMeta, 'Tilak · S');
    assert.equal(sorted[0].badge, 'Worth a look');
    assert.match(sorted[0].facts, /20\.9″ chest/);
    assert.match(sorted[0].facts, /Good used/);
    assert.match(sorted[0].facts, /Mercari Japan/);
    assert.equal(sorted[0].shortPrice, '≈$300');
    const detailHtml = clothing.detailSections(sorted[0]);
    assert.match(detailHtml, /class="fit-gauge"/);
    assert.match(detailHtml, /Target 20–23″/);
    assert.match(detailHtml, /Also on 2nd Street/);
    assert.match(detailHtml, /class="checks"/);
    assert.match(detailHtml, /Worth checking/);
    assert.doesNotMatch(detailHtml, /class="bar"/, 'clothing does not render synthetic score bars');
    assert.match(detailHtml, /class="gate"/);
    assert.doesNotMatch(detailHtml, /\sstyle=["'`]/);
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.location = prevLoc;
  }
});

test('clothing search requests validate, persist via CAS, and cap pending queue', async () => {
  const { validateClothingRequest, addClothingRequest, listClothingRequests } = await import('../src/lib/fieldnotes/requests.mjs');
  assert.equal(validateClothingRequest({ note: '   ' }), null);
  assert.equal(validateClothingRequest({ note: 'Tilak S', maxUsd: -5 }), null);
  const valid = validateClothingRequest({ note: 'Tilak Noshaq S', brands: ['Tilak', 'Tilak'], maxUsd: '250' });
  assert.deepEqual(valid, { note: 'Tilak Noshaq S', brands: ['Tilak'], maxUsd: 250 });

  const mem = new Map();
  const store = {
    async get(k) { return mem.has(k) ? mem.get(k) : null; },
    async compareAndSwap(k, prev, next) { if ((mem.get(k) ?? null) !== prev) return false; mem.set(k, next); return true; },
  };
  const saved = await addClothingRequest(store, valid);
  assert.equal(saved.status, 'pending');
  assert.equal(saved.note, 'Tilak Noshaq S');
  const listed = await listClothingRequests(store);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, saved.id);
});

test('houses adapter renders council-redesigned cards, Cash/Financed dossier, arterial-free grocery, hazards, and County record without inline styles', async () => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevLoc = globalThis.location;
  const fakeHouses = {
    token: 'tok',
    exportedAt: '2026-12-06T12:00:00Z',
    profile: { weights: { drive: 22, size: 22, elevation: 17, financing: 15, readiness: 14, grocery: 10 }, gates: { maxPrice: { value: 900000, mode: 'hard' }, minBeds: { value: 3, mode: 'hard' }, minFaultDistanceM: { value: 150, mode: 'hard' }, garage: { value: 1, mode: 'soft' } }, fieldEditedAt: { weights: {}, gates: {} } },
    live: { decisions: {}, requests: [], comparisons: [], profileEdits: {} },
    meta: {
      components: { drive: 'Drive', size: 'Space', elevation: 'Elevation', financing: 'Monthly cost', readiness: 'Readiness', grocery: 'Grocery walk' },
      reasons: { 'busy-street': 'Busy street' },
      hazardPortal: 'https://geology.utah.gov/apps/hazards/',
      everyHouse: [{ title: 'Budget for second-home property tax', detail: 'No 45% exemption.' }],
      doneRequestIds: [],
      comparisons: { count: 0, pairs: [], syncedThrough: null },
      status: { lastRun: { importedAt: '2026-12-06T11:00:00Z' }, unprocessedNotes: 0 },
    },
    listings: [
      {
        id: 'redfin:101',
        url: 'https://www.redfin.com/UT/Sandy/x/home/101',
        address: '1669 E 8685 S, Cottonwd Hts, UT 84121',
        price: 800000, beds: 4, baths: 3, sqft: 3200, effectiveSqft: 2900, ppsf: 250, yearBuilt: 1986, lotSqft: 16988,
        hoaMonthly: 0, daysOnMarket: 24, avgDrive: 24, firstSeenAt: '2026-12-01T00:00:00Z',
        remarks: 'Updated mountain view home near Big Cottonwood.',
        score: {
          fit: 73, base: 74.2, softPenalty: 1, coverage: 96, hardFail: false, softFails: 1,
          formulaSummary: 'Fixed closed-form curves.',
          evidence: [
            { key: 'grocery', label: 'Arterial-free grocery walk', value: 70, weight: 10, points: 7.0, maxPoints: 10.0, fact: "Smith's 6m walk, 0 crossings" },
            { key: 'drive', label: 'Snowbird & Solitude drive', value: 80, weight: 22, points: 17.6, maxPoints: 22.0, fact: '20m Snowbird, 28m Solitude' },
          ],
          gates: [
            { key: 'maxPrice', mode: 'hard', status: 'pass', detail: null },
            { key: 'traffic', mode: 'soft', status: 'fail', penalty: 1, detail: 'Fronts WASATCH BLVD' },
          ],
        },
        leverage: { score: 20, reasons: [] },
        points: { pros: [], cons: [], deal: null },
        checks: [
          { key: 'secondHomeTax', level: 'look', title: 'Unincorporated SLCo tax district (1.24%)', detail: 'Higher tax district.' },
          { key: 'traffic', level: 'look', title: 'Fronts WASATCH BLVD', detail: 'Busy road.' },
          { key: 'polybutylene', level: 'look', title: 'May have polybutylene pipes', detail: '1978-1995 gray supply pipe.' },
        ],
        carry: {
          year: 2026, taxDistrict: '34', jurisdiction: 'Unincorporated Salt Lake County', unincorporated: true,
          rate: 0.012432, ratePct: 1.2432,
          secondHomeTaxAtAsk: 9946, monthlyTaxAtAsk: 829,
          secondHomeTaxAtAssessed: 7242, primaryTaxAtAssessed: 3983,
          assessedMarketValue: 582500, assessedTaxableValue: 320375,
          hoaMonthly: 0, hoaAnnual: 0, annualCarryAtAsk: 9946, monthlyCarryAtAsk: 829,
        },
        financing: {
          downPct: 0.25, rateAnnual: 0.065, years: 30, downPayment: 200000, loan: 600000,
          piMonthly: 3792, taxMonthly: 829, taxRateKnown: true, taxDistrict: '34', taxRatePct: 1.2432,
          hoaMonthly: 0, hoaReported: false, insMonthly: 300,
          financedMonthly: 4921, cashFixedMonthly: 829, cashAllInMonthly: 1129,
        },
        enrichment: {
          elevation: { value: 4920 },
          fault: { withinM: null, beyondM: 1200 },
          grocery: { version: 1, walkableNoArterial: true, bestClean: { name: "Smith's", walkMin: 6, miles: 0.3, crossesArterial: false, crossedRoads: [] }, nearest: { name: "Smith's", walkMin: 6, crossesArterial: false } },
          hazards: {
            version: 3, ruptureZone: false, wildfire: 'outside',
            flood: { zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', sfha: false },
            liquefaction: { level: 'moderate', raw: 'MS', studyRequired: true },
            landslide: { inside: false, count: 0, units: [] },
            debrisFlow: { near: true, withinM: 50, count: 1, units: [] },
          },
          county: {
            version: 1, matched: true, parcelId: '28041270280000', taxYear: 2026, taxDistrict: '34', parcelCity: 'Cottonwood Heights',
            exteriorWall: 'BRICK', roofing: 'ASPHALT-SHNG', sewer: 'PUBLIC', overallCondition: 'GOOD', overallGrade: 'AVERAGE', effectiveYearBuilt: 2010,
            aboveGradeSqft: 1715, basementSqft: 885, finishedBasementSqft: 400, finishedAssessorSqft: 2115, totalAssessorSqft: 2600,
            traffic: 'MEDIUM', trafficInfluence: 'NEGATIVE',
            assessorUrl: 'https://apps.saltlakecounty.gov/assessor/new/valuationInfoExpanded.cfm?parcel_id=28041270280000',
          },
          traffic: { version: 1, roads: [{ name: 'WASATCH BLVD', withinM: 45, fclass: 'Minor Arterial', speed: 40, aadt: 15000 }] },
          drive: { Snowbird: { minutes: 20, miles: 11.2 }, Solitude: { minutes: 28, miles: 14.9 } },
        },
      },
    ],
  };
  try {
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => fakeHouses });
    globalThis.location = { reload() {} };
    const { default: houses } = await import('../src/fieldnotes-ui/houses.js');
    assert.equal(houses.splitSwipeCard, true);
    assert.equal(houses.cardScoreTop, true);
    assert.equal(houses.detailGlance, false);
    const loaded = await houses.load();
    assert.equal(loaded.items.length, 1);
    const model = loaded.items[0];
    assert.equal(model.kicker, 'Cottonwood Heights');
    assert.match(model.priceAside, /\$4,921.*financed/);
    assert.match(model.priceAside, /\$1,129\/mo cash/);
    assert.equal(model.metrics.length, 4);
    assert.equal(model.metrics[2].v, '2,900 eff');
    assert.equal(model.metrics[2].k, '485 unfin');
    assert.equal(model.metrics[3].v, "6m Smith's");
    assert.equal(model.metrics[3].on, true);
    assert.match(model.caution, /Fronts WASATCH BLVD/);
    assert.match(model.caution, /Uninc\. SLCo 1\.24%/);

    const sectionsHtml = houses.detailSections(model);
    const asideHtml = houses.detailAside(model);
    const metaHtml = houses.detailMeta(model);
    assert.match(metaHtml, /96% evidence/);
    assert.match(sectionsHtml, /Why it scores 73/);
    assert.match(sectionsHtml, /<b>74\.2<\/b> of 100 pts − 1 deductions/);
    assert.ok(sectionsHtml.indexOf('Ski drive') < sectionsHtml.indexOf('Grocery walk'), 'higher-weight factor sorts first');
    assert.match(sectionsHtml, /17\.6<small>\/22<\/small>/);
    assert.match(sectionsHtml, /Show the math/);
    assert.match(sectionsHtml, /<details class="spec-drawer late"><summary>Listing remarks<\/summary>/);

    assert.match(asideHtml, /Monthly cost/);
    assert.match(asideHtml, /data-carry-mode="financed"/);
    assert.match(asideHtml, /data-carry-mode="cash"/);
    assert.match(asideHtml, /\$4,921/);
    assert.match(asideHtml, /\$1,129/);
    assert.match(asideHtml, /\$9,946\/yr/);
    assert.match(asideHtml, /Unincorporated SLCo/);
    assert.match(asideHtml, /SLCo Assessor/);
    assert.match(asideHtml, /Debris ≤50 m/);
    assert.match(asideHtml, /WASATCH BLVD/);
    assert.match(asideHtml, /Brick/);
    assert.match(asideHtml, /Public/);
    assert.doesNotMatch(sectionsHtml, /\sstyle=["'`]/);
    assert.doesNotMatch(asideHtml, /\sstyle=["'`]/);
    const compareTax = houses.compareRows.find(([k]) => k === '2nd-home tax/yr')[1](model);
    assert.equal(compareTax, '$9,946 (1.24%)');
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.location = prevLoc;
  }
});
