// Clothing archive adapter: loads the clothing catalog and maps each piece to a card model.
// Prices, evidence, editorial notes, measurements and filters stay clothing-specific here;
// layout and the review workflow come from the shared core.
import { $, esc, formatDate, list, write, request } from './util.js';
import { evidenceKind, filterCollection, isUnavailable, matchesCollectionView, sortCollection } from './collection.js';
import { capturedImageUrls, createImageLoader } from './images.js';
import { originalListingUrl, publicUrl, sourceName } from './listing.js';
import { usdPrice, formatMoney } from './money.js';

const imageLoader = createImageLoader();
const dollars = (amount) => formatMoney(amount, 'USD', { currencyDisplay: 'symbol' });
const TO_CORE = { new: null, liked: 'save', watching: 'watch', rejected: 'pass' };
const FROM_CORE = { save: 'liked', watch: 'watching', pass: 'rejected' };
let rates = null;
let byCandidate = new Map();

const isAuction = (c) => !!c.auction || c.dealEvidence?.saleType === 'auction';
const deadline = (c) => (c.auction?.endsAt ? new Date(c.auction.endsAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : 'Deadline not confirmed');

function price(c) {
  const p = usdPrice(c, rates);
  const reference = p.kind === 'reference';
  const knownUsd = Number.isFinite(p.usd);
  const primary = reference ? 'Asking price unknown' : knownUsd ? `${p.estimated ? '≈ ' : ''}${dollars(p.usd)}` : p.amount ? 'USD unavailable' : 'Price unknown';
  const formatted = Number.isFinite(p.amount) && p.currency ? formatMoney(p.amount, p.currency) : p.originalText;
  const native = p.reason && knownUsd && p.originalText ? `${p.originalText} · captured ${formatted}` : formatted;
  const secondary = reference ? `Retail reference: ${knownUsd ? `≈ ${dollars(p.usd)} / ` : ''}${native || ''}` : p.currency === 'USD' && knownUsd ? 'USD' : native;
  const auctionKind = p.kind === 'auction-bid' ? 'Reported bid' : p.kind === 'auction-buy-now' ? 'Buy now' : isAuction(c) ? 'Auction price unconfirmed' : null;
  return `<span class="usd-price">${esc(primary)}</span>${secondary ? `<small class="native-price">${esc(secondary)}</small>` : ''}${!knownUsd && p.conversionReason ? `<small class="conversion-note">${esc(p.conversionReason)}</small>` : ''}${auctionKind ? `<small class="auction-price-kind">${auctionKind} · Ends: ${esc(deadline(c))}</small>` : ''}`;
}
function shortPrice(c) {
  const p = usdPrice(c, rates);
  if (p.kind === 'reference') return 'Ask';
  return Number.isFinite(p.usd) ? `${p.estimated ? '≈' : ''}${dollars(p.usd)}` : '—';
}
function plainPrice(c) {
  const p = usdPrice(c, rates);
  const formatted = Number.isFinite(p.amount) && p.currency ? formatMoney(p.amount, p.currency) : p.originalText;
  const original = p.reason && Number.isFinite(p.usd) && p.originalText ? `${p.originalText} · captured ${formatted}` : formatted;
  const converted = Number.isFinite(p.usd) ? `${p.estimated ? '≈ ' : ''}${dollars(p.usd)} USD` : 'USD unavailable';
  const kind = p.kind === 'auction-bid' ? 'Reported bid; ' : p.kind === 'auction-buy-now' ? 'Buy now; ' : p.kind === 'reference' ? 'Retail reference; asking price unknown; ' : '';
  return `${kind}${converted}${original && p.currency !== 'USD' ? ` / ${original}` : ''}`;
}
const priceAmount = (amount, currency = 'JPY') => price({ priceOriginal: { amount, currency } });
const currencyNote = () => (rates?.date ? `USD estimates use ECB reference rates from ${formatDate(`${rates.date}T12:00:00Z`)}. Fees, shipping, tax and card conversion charges are extra.` : 'USD conversions use the saved exchange-rate estimate. Fees, shipping and tax are extra.');

function evidenceText(r) {
  const kind = evidenceKind(r);
  if (isAuction(r.candidate)) return 'Auction · confirm live status';
  if (kind === 'search-index') return 'Search lead';
  if (kind === 'stock-unconfirmed') return 'Stock unconfirmed';
  return 'Item stock checked';
}

const measurementLabels = { chestInches: 'Chest · pit to pit', waistInches: 'Waist · circumference', inseamInches: 'Inseam', riseInches: 'Rise', hemInches: 'Hem · flat width', thighInches: 'Thigh · flat width', kneeInches: 'Knee · flat width', lengthInches: 'Length', outseamInches: 'Outseam', shoulderInches: 'Shoulder width', sleeveInches: 'Sleeve length' };

function toModel(r) {
  const c = r.candidate;
  const title = c.title.toLowerCase().startsWith(`${c.brand.toLowerCase()} `) ? c.title.slice(c.brand.length).trim() : c.title;
  const link = originalListingUrl(c);
  const e = r.normalizedEditorialSummary;
  return {
    id: c.id,
    title,
    fullTitle: c.title,
    eyebrow: `${c.brand} / ${c.source}`,
    kicker: c.brand,
    tag: c.size,
    priceHtml: price(c),
    shortPrice: shortPrice(c),
    facts: c.condition,
    editorial: e?.rationale ?? null,
    pros: (r.reasons ?? []).slice(0, 3).map((text) => ({ text })),
    cons: (r.cautions ?? []).slice(0, 3).map((text) => ({ text })),
    caution: !r.qualified ? r.filterReason : null,
    badge: evidenceText(r),
    badgeClass: evidenceKind(r) === 'search-index' && !isAuction(c) ? 'search-lead' : '',
    score: { value: r.score, qualified: !!r.qualified, caption: 'Match' },
    status: TO_CORE[r.status] ?? null,
    note: r.reviewNote ?? '',
    reasons: r.reviewReasons ?? [],
    link: link ? { url: link, label: 'Open listing' } : null,
    source: sourceName(c),
    photoCount: capturedImageUrls(c).length,
    coords: null,
    pills: [`Size ${c.size}`],
    tileMeta: c.brand,
    dim: isUnavailable(r),
    raw: r,
  };
}

function photo(m, { className = '', index = 0, eager = false, fallbacks = true } = {}) {
  const c = m.raw.candidate;
  const has = capturedImageUrls(c).length > 0;
  return `<div class="photo ${className}" data-photo-state="${has ? 'loading' : 'unavailable'}"><img data-candidate-image="${esc(c.id)}" data-photo-index="${index}" data-allow-fallbacks="${fallbacks}" alt="${esc(`${c.brand} ${c.title}`)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"><span class="photo-fallback" ${has ? 'hidden' : ''}><strong>${esc(c.brand)}</strong><span class="photo-reason">No photo captured</span><small>Open the listing to see source photos</small></span></div>`;
}
function hydrate(scope) {
  scope.querySelectorAll('[data-candidate-image]').forEach((img) => {
    const c = byCandidate.get(img.dataset.candidateImage);
    if (!c || img.dataset.hydrated) return;
    img.dataset.hydrated = '1';
    imageLoader.attach(img, c, {
      index: Number(img.dataset.photoIndex),
      allowFallbacks: img.dataset.allowFallbacks !== 'false',
      onState: ({ status, reason }) => {
        const frame = img.closest('.photo');
        frame.dataset.photoState = status;
        frame.querySelector('.photo-fallback').hidden = status !== 'unavailable';
        frame.querySelector('.photo-reason').textContent = reason === 'failed' ? 'Source photo could not load' : 'No photo captured';
      },
    });
  });
}

function detailSections(m) {
  const r = m.raw;
  const c = r.candidate;
  const link = originalListingUrl(c);
  const proxy = publicUrl(c.proxyUrl);
  const alternates = (c.alternateListings ?? []).filter((a) => publicUrl(a.url));
  const e = r.normalizedEditorialSummary;
  const verdict = e ? { recommend: 'Worth a look', research: 'Research only', pass: 'Not recommended' }[e.verdict] : null;
  return `${proxy && proxy !== publicUrl(c.url) ? `<a class="source-link" href="${esc(proxy)}" target="_blank" rel="noopener noreferrer">View via FromJapan ↗</a>` : ''}
    ${alternates.length ? `<section><h3>Same seller inventory, other listing routes</h3>${alternates.map((a) => `<p><a class="source-link" href="${esc(publicUrl(a.url))}" target="_blank" rel="noopener noreferrer">${esc(a.source)} ↗</a></p>`).join('')}<p class="fine-print">Grouped only when the exact seller inventory code matches.</p></section>` : ''}
    ${isAuction(c) ? `<section><h3>Auction details</h3><div class="auction-cost">Reported bid: ${priceAmount(c.auction?.currentBidJpy)}</div><p>This is not a purchase price. Ends: ${esc(deadline(c))}. ${Number.isInteger(c.auction?.bidCount) ? `${c.auction.bidCount} bids reported.` : 'Bid count unknown.'}</p><div class="auction-cost">Buy now: ${priceAmount(c.auction?.buyNowPriceJpy)}</div><p>Confirm live availability at the source. Proxy fees, shipping and taxes are not included.</p></section>` : ''}
    <p class="gate-note">${r.qualified ? 'Meets current scoring requirements.' : esc(r.filterReason)}</p>
    ${e ? `<section class="editorial-note"><h3>${esc(verdict)}</h3><p>${esc(e.rationale)}</p><p>${esc(e.valueAssessment)}</p>${e.limitations?.length ? list(e.limitations) : ''}</section>` : ''}
    <section><h3>The condition</h3><p>${esc(c.condition)}</p></section>
    <section><h3>The fit</h3><dl class="measurements">${Object.entries(c.measurements ?? {}).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => `<div><dt>${esc(measurementLabels[k] ?? k)}</dt><dd>${v}″ <small>${(v * 2.54).toFixed(1)} cm</small></dd></div>`).join('') || '<p>No measurements captured.</p>'}</dl></section>
    <section class="assessment" tabindex="-1"><h3>Match score: ${r.score} / 100</h3><p>Heuristic evidence score, not an editorial recommendation or fit probability. Brand and keyword matches can produce a high score for a piece we would still pass on.</p><h3>Positive signals</h3>${list(r.reasons ?? [])}<h3>Concerns</h3>${list([...(r.cautions ?? []), ...(!r.qualified ? [r.filterReason] : [])])}<p>Deal adjustment: ${r.deal.adjustment > 0 ? '+' : ''}${r.deal.adjustment}. Adjusted ranking score: ${r.rankScore}.</p></section>
    <section><h3>Price & costs</h3><p>Deal quality: <strong>${esc(r.deal.label)}</strong></p><div class="cost-summary"><span>${r.deal.costCompleteness === 'listing-only' ? 'Listing price' : 'Captured cost estimate'}</span>${r.deal.costCompleteness === 'listing-only' ? price(c) : priceAmount(r.deal.estimatedTotalCostJpy)}</div>${list(r.deal.caveats ?? [])}<p class="fine-print">${esc(currencyNote())}</p></section>
    <section><h3>Source notes</h3><p>${esc(c.notes || 'No additional notes.')}</p><p><span class="evidence-badge">${esc(evidenceText(r))}</span></p><p class="fine-print">Capture’s availability timestamp: ${formatDate(c.availabilityCheckedAt)}. Stock is not independently verified by this browser.</p>${link ? `<a class="source-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">View original listing ↗</a>` : '<p>Source URL unavailable.</p>'}</section>`;
}

function coverageText(crawl) {
  const workers = Array.isArray(crawl?.coverage?.workers) ? crawl.coverage.workers : [];
  if (!workers.length) return '';
  return workers.map((w) => `<p>${esc(w.taskId ?? 'task')} · ${Number(w.listings ?? 0)} records · ${Number(Array.isArray(w.pagesRead) ? w.pagesRead.length : w.pagesRead ?? 0)} page observations${w.blocked?.length ? `<br><small>${w.blocked.map((b) => esc(typeof b === 'string' ? b : [b.title, b.reason].filter(Boolean).join(': '))).join(' · ')}</small>` : ''}</p>`).join('');
}

// Filter bar (clothing only): brand, size, source, price ceiling, score, stock, evidence.
const BAR_IDS = ['search', 'brand', 'size', 'source', 'budget', 'min-score', 'stock', 'evidence'];
const filterBar = {
  html: `<div class="filter-bar">
      <label class="search"><span class="sr-only">Search</span><input id="search" type="search" placeholder="Search brand, model, detail…" aria-label="Search discoveries"></label>
      <label class="brand-filter"><span class="sr-only">Brand</span><select id="brand" aria-label="Brand"><option value="">All brands</option></select></label>
      <label class="size-filter"><span class="sr-only">Tagged size</span><select id="size" aria-label="Tagged size"><option value="">All sizes</option></select></label>
      <button id="toggle-filters" class="filter-toggle" aria-expanded="false" aria-controls="advanced-filters">Filters <span id="filter-count" hidden></span><span class="filter-chevron" aria-hidden="true">⌄</span></button>
      <button id="clear" class="text-button">Clear filters</button>
    </div>
    <div id="advanced-filters" class="advanced-filters" hidden>
      <label><span>Source</span><select id="source"><option value="">All sources</option></select></label>
      <label><span>Max price · USD</span><input id="budget" type="number" min="0" step="1" placeholder="Any" aria-label="Maximum fixed listing price in US dollars; excludes auctions"></label>
      <label><span>Min score</span><input id="min-score" type="number" min="0" max="100" placeholder="0" aria-label="Minimum match score"></label>
      <label><span>Stock</span><select id="stock"><option value="active">Hide unavailable</option><option value="all">Include unavailable</option><option value="unavailable">Unavailable only</option></select></label>
      <label><span>Evidence</span><select id="evidence"><option value="">All evidence</option><option value="search-index">Search-index lead</option><option value="stock-unconfirmed">Direct page · stock unconfirmed</option><option value="stock-reported">Direct page · stock reported</option></select></label>
      <label class="check-filter"><span>Photos</span><span><input id="photos-only" type="checkbox"> Photos only</span></label>
    </div>`,
  bind(onChange) {
    for (const id of ['search', 'budget', 'min-score']) $(`#${id}`).addEventListener('input', onChange);
    for (const id of ['brand', 'source', 'size', 'stock', 'evidence', 'photos-only']) $(`#${id}`).addEventListener('change', onChange);
    $('#toggle-filters').addEventListener('click', (e) => {
      e.stopPropagation();
      const panel = $('#advanced-filters');
      panel.hidden = !panel.hidden;
      $('#toggle-filters').setAttribute('aria-expanded', String(!panel.hidden));
    });
    $('#clear').addEventListener('click', (e) => { e.stopPropagation(); filterBar.reset(); onChange(); });
  },
  refresh() {
    const items = [...byCandidate.values()];
    for (const key of ['brand', 'source', 'size']) {
      const el = $(`#${key}`);
      const value = el.value;
      const values = [...new Set(items.map((c) => c[key]))].sort();
      el.innerHTML = `<option value="">All ${key === 'brand' ? 'brands' : key === 'size' ? 'sizes' : 'sources'}</option>${values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;
      el.value = values.includes(value) ? value : '';
    }
  },
  reset() {
    for (const id of BAR_IDS) $(`#${id}`).value = id === 'stock' ? 'active' : '';
    $('#photos-only').checked = false;
  },
  values() {
    return { query: $('#search').value, brand: $('#brand').value, size: $('#size').value, source: $('#source').value, stock: $('#stock').value, evidence: $('#evidence').value, photosOnly: $('#photos-only').checked, maxPriceUsd: $('#budget').value, exchangeRates: rates, minScore: $('#min-score').value };
  },
  count() {
    const n = ['source', 'budget', 'min-score', 'evidence'].filter((id) => $(`#${id}`).value && $(`#${id}`).value !== '0').length + ($('#stock').value !== 'active' ? 1 : 0) + ($('#photos-only').checked ? 1 : 0);
    $('#filter-count').textContent = n;
    $('#filter-count').hidden = !n;
    $('#clear').hidden = !(n || $('#search').value || $('#brand').value || $('#size').value);
  },
};

const adapter = {
  id: 'clothing',
  title: 'Clothing archive',
  caption: 'Your clothing archive',
  noun: ['piece', 'pieces'],
  photoOpensListing: false, // photo and title open details; the listing link stays on the card
  defaultLayout: () => 'list', // the full cards stay the default; Swipe is one tap away
  legacySortKey: 'fieldnotes.sort.v2',
  defaultView: 'latest',
  views: [
    { id: 'latest', title: 'Latest crawl', description: 'New and revisited pieces from the last search. Check each stock label before buying.' },
    { id: 'all', title: 'All discoveries', description: 'Captured listings, including those below your match threshold.' },
    { id: 'qualified', title: 'Shopping shortlist', description: 'Reviewed pieces that meet your fit, style and current stock requirements.' },
    { id: 'liked', title: 'Saved pieces', description: 'Listings you saved for later.' },
    { id: 'watching', title: 'Watchlist', description: 'Listings to revisit. Price and stock updates are manual.' },
    { id: 'stretch', title: 'Exceptional Acronym', description: 'Selected secondhand Acronym above your ¥90,000 routine ceiling. These are stretch-budget research, not purchase recommendations; confirm fit, condition and total cost.', group: 'more' },
    { id: 'auctions', title: 'Auction watch', description: 'Auction leads, with current bids kept separate from fixed prices. Ended auctions are hidden automatically; confirm the live bid and deadline at the source.', group: 'more' },
    { id: 'added', title: 'Added this week', description: 'Listings first seen in the last seven days.', group: 'more' },
    { id: 'drops', title: 'Price drops', description: 'Listings whose captured collection change is a price drop.', group: 'more' },
    { id: 'review', title: 'Needs checking', description: 'Listings marked for review.', group: 'more' },
    { id: 'rejected', title: 'Passed', description: 'Listings you passed on. You can reset any decision.', group: 'more' },
    { id: 'unavailable', title: 'Unavailable', description: 'Listings reported unavailable or unavailable by the search index.', group: 'more' },
  ],
  defaultSort: 'rank',
  sorts: [
    { id: 'editorial', label: 'Editorial picks first', explanation: 'Editorial picks first, then research, unreviewed and passes. Within each group, use the existing adjusted ranking score. This does not verify stock or fit.' },
    { id: 'score', label: 'Match score: high to low', explanation: 'Highest match scores first. Score reflects captured evidence, not a guarantee of fit.' },
    { id: 'score-asc', label: 'Match score: low to high', explanation: 'Lowest match scores first.' },
    { id: 'price', label: 'Price: low to high', explanation: 'Lowest fixed listing prices first. Auctions and unknown prices last. Fees and shipping may be extra.' },
    { id: 'price-desc', label: 'Price: high to low', explanation: 'Highest fixed listing prices first. Auctions and unknown prices last. Fees and shipping may be extra.' },
    { id: 'rank', label: 'Priority + deal adjustment', explanation: 'Wanted models first, then match score with the existing deal adjustment.' },
    { id: 'recent', label: 'Latest captured check', explanation: 'Most recent captured availability timestamps first. These are not listing dates.' },
    { id: 'ending', label: 'Auction: ending soonest', explanation: 'Earliest reported auction deadlines first. Unknown deadlines last. Confirm the deadline at the source.' },
  ],
  filterBar,

  async load() {
    const data = await request('/fieldnotes/api/catalog');
    rates = data.exchangeRates ?? null;
    byCandidate = new Map(data.items.map((r) => [r.candidate.id, r.candidate]));
    const p = data.profile?.person ?? {};
    const sidebar = [{ title: 'Your measurements', text: `${p.chestInches ?? '—'}″ chest · ${p.waistInches?.min ?? '—'}–${p.waistInches?.max ?? '—'}″ waist. Tops ${(p.topSizes ?? []).join(' / ') || 'unspecified'}.` }];
    if (data.crawl) {
      const latest = data.items.filter((r) => r.latestCapture && !isUnavailable(r));
      sidebar.push({ title: 'Latest crawl', text: `${formatDate(data.crawl.startedAt)} · ${latest.length} visible pieces · ${latest.filter((r) => r.qualified).length} shortlist · ${latest.filter((r) => isAuction(r.candidate)).length} auction leads.` });
    }
    const rateSource = publicUrl(data.exchangeRates?.source);
    const coverage = coverageText(data.crawl);
    return {
      items: data.items.map(toModel),
      token: data.token,
      sidebar,
      preferredSort: data.profile?.shopping?.requireEditorialReview ? 'editorial' : null,
      footerHtml: `${esc(currencyNote())}${rateSource ? ` <a href="${esc(rateSource)}" target="_blank" rel="noopener noreferrer">Rate source ↗</a>` : ''}`,
      belowHtml: coverage ? `<details id="coverage"><summary>Source coverage and gaps</summary><div id="coverage-content">${coverage}</div></details>` : '',
    };
  },

  filter(models, view) {
    filterBar.count();
    const keep = new Set(filterCollection(models.map((m) => m.raw), { view, ...filterBar.values() }).map((r) => r.candidate.id));
    return models.filter((m) => keep.has(m.id));
  },
  count: (models, view) => models.filter((m) => matchesCollectionView(m.raw, view) && (view === 'unavailable' || !isUnavailable(m.raw))).length,
  sort(models, sort) {
    const byId = new Map(models.map((m) => [m.id, m]));
    return sortCollection(models.map((m) => m.raw), sort, rates).map((r) => byId.get(r.candidate.id));
  },
  notice: (state) => (state.view === 'all' && !state.items.some((m) => m.score.qualified) ? '0 strong matches. Each listing below shows its score and the evidence that needs review.' : ''),
  resultText(rows, view) {
    const sources = new Set(rows.map((m) => m.raw.candidate.source)).size;
    return `${rows.length} ${rows.length === 1 ? 'piece' : 'pieces'} · ${sources} ${sources === 1 ? 'source' : 'sources'}`;
  },
  deckEligible: (m) => !isUnavailable(m.raw),
  photo,
  hydrate,
  beforeRefresh: () => imageLoader.clearFailures(),
  imageCredit(m) {
    const link = originalListingUrl(m.raw.candidate);
    return `<p class="image-credit">Captured source photography. ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">See all photos at ${esc(sourceName(m.raw.candidate))}</a>` : ''}</p>`;
  },
  detailSections,
  // Only the measurements at least one selected piece has.
  compareRows: (rows) => [
    ['Price · USD', (m) => plainPrice(m.raw.candidate)],
    ['Tagged size', (m) => m.raw.candidate.size],
    ['Match', (m) => `${m.raw.score}/100 · ${m.raw.filterReason ?? 'Passes gates'}`],
    ['Condition', (m) => m.raw.candidate.condition],
    ...Object.entries(measurementLabels).filter(([k]) => rows.some((m) => Number.isFinite(m.raw.candidate.measurements?.[k])))
      .map(([k, label]) => [label, (m) => (Number.isFinite(m.raw.candidate.measurements?.[k]) ? `${m.raw.candidate.measurements[k]}″` : 'Not captured')]),
    ['Fit cautions', (m) => m.raw.cautions.join('; ') || 'None recorded'],
    ['Deal quality', (m) => m.raw.deal.label],
  ],
  // Quick "why" reasons after a swipe and in details; they feed the clothing feedback text.
  reasons: {
    labels: { fit: 'Wrong fit or size', price: 'Too expensive', style: 'Not my style', condition: 'Condition', color: 'Color', similar: 'Have something similar', fees: 'Fees or shipping', photos: 'Not enough to judge', brand: 'Not this brand', 'love-style': 'Love the style', 'good-price': 'Good price', 'should-fit': 'Should fit well', rare: 'Hard to find' },
    pass: ['fit', 'price', 'style', 'condition', 'color', 'similar', 'fees', 'brand', 'photos'],
    keep: ['love-style', 'good-price', 'should-fit', 'rare'],
  },
  async decide(m, decision, { note = '', reasons = [], direct = false } = {}) {
    const status = FROM_CORE[decision] ?? 'new';
    const body = { id: m.id, status, note, ...(reasons.length && status !== 'new' ? { reasons } : {}) };
    await (direct ? request('/fieldnotes/api/review', body) : write('/fieldnotes/api/review', body));
    m.raw.status = status;
    if (note) m.raw.reviewNote = note;
  },
};

export default adapter;
