// Clothing archive adapter: purpose-built for secondhand technical/avant-garde clothing.
// Split swipe card (unobstructed garment photo), 1-tap listing jump, finishable To review
// queue, fit-range gauges against your measurements, Worth checking, and search requests.
import { $, esc, formatDate, list, write, request, toast } from './util.js';
import { evidenceKind, filterCollection, isUnavailable, matchesCollectionView, sortCollection } from './collection.js';
import { capturedImageUrls, createImageLoader } from './images.js';
import { originalListingUrl, publicUrl, sourceName } from './listing.js';
import { usdPrice, formatMoney } from './money.js';

const imageLoader = createImageLoader();
const dollars = (amount) => formatMoney(amount, 'USD', { currencyDisplay: 'symbol' });
const TO_CORE = { new: null, liked: 'save', watching: 'watch', rejected: 'pass' };
const FROM_CORE = { save: 'liked', watch: 'watching', pass: 'rejected' };
const VERDICT_LABEL = { recommend: 'Worth a look', research: 'Research only', pass: 'Not recommended' };
const DAY = 864e5;
const HOUR = 36e5;
let rates = null;
let byCandidate = new Map();
let lastCatalog = null;
let coreRef = null;

const isAuction = (c) => !!c.auction || c.dealEvidence?.saleType === 'auction';
const deadline = (c) => (c.auction?.endsAt ? new Date(c.auction.endsAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : 'Deadline not confirmed');

function auctionCountdown(c) {
  const ms = Date.parse(c.auction?.endsAt);
  if (!Number.isFinite(ms)) return null;
  const rem = ms - Date.now();
  if (rem <= 0 || rem > 72 * HOUR) return null;
  if (rem < HOUR) return `${Math.max(1, Math.round(rem / 6e4))}m left`;
  if (rem < 24 * HOUR) return `${Math.round(rem / HOUR)}h left`;
  return `${Math.round(rem / DAY)}d left`;
}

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
  return Number.isFinite(p.usd) ? `${p.estimated ? '≈' : ''}$${Math.round(p.usd).toLocaleString('en-US')}` : '—';
}
function plainPrice(c) {
  const p = usdPrice(c, rates);
  const formatted = Number.isFinite(p.amount) && p.currency ? formatMoney(p.amount, p.currency) : p.originalText;
  const original = p.reason && Number.isFinite(p.usd) && p.originalText ? `${p.originalText} · captured ${formatted}` : formatted;
  const converted = Number.isFinite(p.usd) ? `${p.estimated ? '≈' : ''}${dollars(p.usd)} USD` : 'USD unavailable';
  const kind = p.kind === 'auction-bid' ? 'Reported bid; ' : p.kind === 'auction-buy-now' ? 'Buy now; ' : p.kind === 'reference' ? 'Retail reference; asking price unknown; ' : '';
  return `${kind}${converted}${original && p.currency !== 'USD' ? ` / ${original}` : ''}`;
}
const priceAmount = (amount, currency = 'JPY') => price({ priceOriginal: { amount, currency } });
const currencyNote = () => (rates?.date ? `USD estimates use ECB reference rates from ${formatDate(`${rates.date}T12:00:00Z`)}. Fees, shipping, tax and card conversion charges are extra.` : 'USD conversions use the saved exchange-rate estimate. Fees, shipping and tax are extra.');

function stockAgeLabel(ts) {
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  const hours = Math.max(0, (Date.now() - ms) / HOUR);
  if (hours < 2) return 'checked just now';
  if (hours < 24) return `checked ${Math.round(hours)}h ago`;
  return `checked ${Math.round(hours / 24)}d ago`;
}

function evidenceText(r) {
  const kind = evidenceKind(r);
  if (isAuction(r.candidate)) return 'Auction · confirm live status';
  if (kind === 'search-index') return 'Search lead';
  if (kind === 'stock-unconfirmed') return 'Stock unconfirmed';
  const age = stockAgeLabel(r.candidate.availabilityCheckedAt);
  return age ? `Stock ${age}` : 'Item stock checked';
}

const measurementLabels = { chestInches: 'Chest · pit to pit', waistInches: 'Waist · circumference', inseamInches: 'Inseam', riseInches: 'Rise', hemInches: 'Hem · flat width', thighInches: 'Thigh · flat width', kneeInches: 'Knee · flat width', lengthInches: 'Length', outseamInches: 'Outseam', shoulderInches: 'Shoulder width', sleeveInches: 'Sleeve length' };

/** Normalize verbose Japanese/English shop condition notes into one crisp label for cards. */
function shortCondition(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /unknown|not shown in search/i.test(text)) return null;
  if (/new with tags|\bnwt\b|never worn|\bunworn\b|新品|未使用(?!に近い)|rank\s*s\b|ランク\s*s\b|^new(?:\/retail)?$/i.test(text)) return 'New / unused';
  if (/like new|nearly new|neatly new|mint|excellent|未使用に近い|9(?:\.5)?\/10|rank\s*a\b|ランク\s*a\b|中古\s*a\b/i.test(text)) return 'Like new';
  if (/目立った傷や汚れなし|no noticeable damage|pre-owned - good|\bgood\b|良い|8\/10|7\/10|rank\s*b\b|ランク\s*b\b|中古\s*b\b|^b$/i.test(text)) return 'Good used';
  if (/やや傷や汚れあり|some damage|fair|使用感|rank\s*c\b|ランク\s*c\b|中古\s*c\b|^c$/i.test(text)) return 'Shows wear';
  if (/傷や汚れあり|damage or stains|poor|難あり|ジャンク/i.test(text)) return 'Damage noted';
  if (/^used\b|pre-owned|中古/i.test(text)) return 'Used';
  return /^[\x20-\x7e]{1,22}$/.test(text) ? text : null;
}

const fmtIn = (v) => (Number.isFinite(v) ? `${Number(v.toFixed(1))}″` : null);
function hasMeasurements(c) {
  return Object.values(c.measurements ?? {}).some(Number.isFinite);
}

/** One compact spec line for swipe & list cards (primary measurement, condition, source). */
function garmentFacts(c) {
  const m = c.measurements ?? {};
  const specs = [];
  if (Number.isFinite(m.chestInches)) specs.push(`${fmtIn(m.chestInches)} chest`);
  else if (Number.isFinite(m.waistInches)) specs.push(`${fmtIn(m.waistInches)} waist`);
  else if (Number.isFinite(m.lengthInches)) specs.push(`${fmtIn(m.lengthInches)} len`);
  else if (Number.isFinite(m.inseamInches)) specs.push(`${fmtIn(m.inseamInches)} inseam`);
  const cond = shortCondition(c.condition);
  if (cond) specs.push(cond);
  specs.push(sourceName(c));
  return specs.filter(Boolean).join(' · ');
}

const afterColon = (s) => {
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1).trim() : s.trim();
};
const cleanListTerms = (s) => afterColon(s)
  .split(',')
  .map((t) => t.trim())
  .filter((t) => t && /^[\x20-\x7e]+$/.test(t) && t.toLowerCase() !== 'blk');

/** Signal-only badge for cards and swipe deck (never stamps routine stock text). */
function cardBadge(r) {
  const c = r.candidate;
  const e = r.normalizedEditorialSummary;
  if (isAuction(c)) {
    const cd = auctionCountdown(c);
    return { text: cd ? `Auction · ${cd}` : 'Auction', cls: '' };
  }
  if (c.collection?.change === 'price-drop') return { text: 'Price drop', cls: '' };
  if (e?.verdict === 'recommend') return { text: 'Worth a look', cls: '' };
  if (r.deal?.label && r.deal.label !== 'unknown' && r.deal.adjustment > 0) return { text: r.deal.label, cls: '' };
  if (c.provenance?.stretchBudgetCandidate) return { text: 'Stretch pick', cls: '' };
  if (evidenceKind(r) === 'search-index') return { text: 'Search lead', cls: 'search-lead' };
  return { text: null, cls: '' };
}

/**
 * Human-scannable pros and cons with real numbers, matching Fieldnotes' card voice.
 * Raw scoring strings stay available in Details under "All scoring signals".
 */
function scannablePoints(r) {
  const c = r.candidate;
  const m = c.measurements ?? {};
  const reasons = r.reasons ?? [];
  const cautions = r.cautions ?? [];
  const findR = (prefix) => reasons.find((s) => s.toLowerCase().startsWith(prefix));
  const findC = (prefix) => cautions.find((s) => s.toLowerCase().startsWith(prefix));
  const pros = [];
  const cons = [];
  const addPro = (text, rank) => { if (text && !pros.some((x) => x.text === text)) pros.push({ text, rank }); };
  const addCon = (text, rank, hard = false) => { if (text && !cons.some((x) => x.text === text)) cons.push(hard ? { text, rank, hard: true } : { text, rank }); };

  const target = findR('top-priority target:');
  if (target) addPro(`Wanted: ${afterColon(target)}`, 95);

  if (findR('chest ease looks wearable') && Number.isFinite(m.chestInches)) addPro(`${fmtIn(m.chestInches)} chest fits target`, 90);
  else if (findR('waist measurement likely fits') && Number.isFinite(m.waistInches)) addPro(`${fmtIn(m.waistInches)} waist fits target`, 90);
  else if (findR('tagged size looks plausible') && c.size) addPro(`Size ${c.size} fits target`, 55);

  const terms = [...new Set([
    ...reasons.filter((s) => /^(quality terms|visual materials|style terms|visual style):/i.test(s)).flatMap(cleanListTerms),
  ])].slice(0, 3);
  const isBlack = reasons.some((s) => /^(preferred color|visual color):/i.test(s) && /black|blk|黒|ブラック/i.test(s));
  if (isBlack && terms.length) addPro(`Black · ${terms.join(', ')}`, 82);
  else if (terms.length) addPro(terms.join(', '), 74);
  else if (isBlack) addPro('All black', 60);

  const alternates = (c.alternateListings ?? []).filter((a) => publicUrl(a.url));
  if (alternates.length) addPro(`Also on ${alternates.map((a) => sourceName(a)).slice(0, 2).join(', ')}`, 78);

  if (findR('similar to favorite owned piece')) addPro('Similar to a favorite piece', 76);
  else if (findR('similar to saved piece')) addPro('Similar to a saved piece', 70);

  if (findR('condition looks clean') || findR('visual condition looks clean')) addPro('Clean condition', 64);
  if (c.collection?.change === 'price-drop') addPro('Recent price drop', 84);
  else if (r.deal?.adjustment > 0 && r.deal.label && r.deal.label !== 'unknown') addPro(`${r.deal.label}`, 80);
  else if (findR('under max price') && shortPrice(c) !== '—') addPro(`Under budget (${shortPrice(c)})`, 45);

  // Cons: real blockers and garment concerns first; routine stock gaps last.
  if (isUnavailable(r)) addCon('Listing unavailable', 200, true);
  if (findC('over max price') || r.filterReason === 'Above configured budget') addCon('Over budget', 180, true);
  if (findC('already own similar piece')) addCon('Already own similar piece', 175, true);
  if (r.normalizedEditorialSummary?.verdict === 'pass') addCon('Editorial pass', 170, true);
  if (findC('serious condition concern')) addCon('Serious condition concern', 165, true);

  if (findC('chest ease needs review') || r.filterReason === 'Insufficient garment chest ease') {
    addCon(Number.isFinite(m.chestInches) ? `${fmtIn(m.chestInches)} chest needs fit check` : 'Chest fit needs review', 140);
  }
  if (findC('waist may not fit')) {
    addCon(Number.isFinite(m.waistInches) ? `${fmtIn(m.waistInches)} waist may not fit` : 'Waist fit needs review', 140);
  }
  if (findC('tagged size needs review')) addCon(`Size ${c.size || '?'} needs fit check`, 125);
  if (findC('color may miss preference') || findC('visual color may miss preference')) addCon('Color may not be all-black', 120);
  if (findC('visible condition concern') || findC('condition needs review')) addCon('Condition needs a close look', 115);

  const avoid = findC('avoid terms:');
  if (avoid) addCon(`Avoid: ${cleanListTerms(avoid).slice(0, 2).join(', ') || afterColon(avoid)}`, 130);
  const caveat = findC('style caveat terms:') || findC('visual style caveat:');
  if (caveat) addCon(`Style note: ${cleanListTerms(caveat).slice(0, 2).join(', ') || afterColon(caveat)}`, 110);
  if (findC('full-price new retail')) addCon('Full-price retail', 105);

  const kind = evidenceKind(r);
  if (isAuction(c)) addCon('Auction · bid is not final', 95);
  else if (kind === 'search-index') addCon('Search lead only', 85);
  else if (kind === 'stock-unconfirmed') addCon('Stock unconfirmed', 80);
  if (!hasMeasurements(c)) addCon('No measurements captured', 70);

  const top = (xs) => xs.sort((a, b) => b.rank - a.rank).slice(0, 3).map(({ text, hard }) => (hard ? { text, hard } : { text }));
  return { pros: top(pros), cons: top(cons) };
}

/** First sentence of an editorial rationale, so list cards stay lean. */
function shortEditorial(e) {
  if (!e?.rationale || e.verdict === 'pass') return null;
  const text = String(e.rationale).trim();
  const cut = text.match(/^(.{24,180}?[.!?])(?:\s|$)/);
  return cut ? cut[1] : text;
}

/**
 * Visual fit-range gauges comparing captured garment measurements to your profile targets.
 * Uses data-start / data-end / data-pos (hydrated in app.js) so strict CSP stays clean.
 */
function fitTargets() {
  const p = lastCatalog?.profile?.person ?? {};
  const chest = Number.isFinite(p.chestInches) ? p.chestInches : 38;
  const waistMin = Number.isFinite(p.waistInches?.min) ? p.waistInches.min : 28;
  const waistMax = Number.isFinite(p.waistInches?.max) ? p.waistInches.max : 30;
  return {
    chestInches: { label: 'Chest · flat pit-to-pit', targetMin: chest / 2 + 1, targetMax: chest / 2 + 4, scaleMin: chest / 2 - 2, scaleMax: chest / 2 + 7 },
    waistInches: { label: 'Waist · circumference', targetMin: waistMin, targetMax: waistMax, scaleMin: waistMin - 3, scaleMax: waistMax + 4 },
    shoulderInches: { label: 'Shoulder width', targetMin: 16, targetMax: 19, scaleMin: 15, scaleMax: 22 },
    hemInches: { label: 'Hem · flat width', targetMin: 5.5, targetMax: 8.75, scaleMin: 5, scaleMax: 11 },
    thighInches: { label: 'Thigh · flat width', targetMin: 10, targetMax: 13.25, scaleMin: 9.5, scaleMax: 15.5 },
    kneeInches: { label: 'Knee · flat width', targetMin: 7.5, targetMax: 10.75, scaleMin: 7, scaleMax: 13 },
    riseInches: { label: 'Rise', targetMin: 9.5, targetMax: 13.25, scaleMin: 8.5, scaleMax: 16 },
  };
}

function fitSection(c) {
  const m = c.measurements ?? {};
  const entries = Object.entries(m).filter(([, v]) => Number.isFinite(v));
  if (!entries.length) return '<section><h3>The fit</h3><p class="check-none">No measurements captured. Confirm flat chest/waist and length with the seller.</p></section>';
  const targets = fitTargets();
  const gauges = [];
  const other = [];
  for (const [k, v] of entries) {
    const t = targets[k];
    if (!t) { other.push([k, v]); continue; }
    const pct = (x) => Math.max(0, Math.min(100, Math.round(((x - t.scaleMin) / (t.scaleMax - t.scaleMin)) * 100)));
    const inside = v >= t.targetMin && v <= t.targetMax;
    const status = inside ? 'In target' : v < t.targetMin ? 'Snug' : 'Roomy';
    gauges.push(`<div class="fit-gauge">
      <div class="fit-gauge-head"><span>${esc(t.label)}</span><b>${v}″ <small>${(v * 2.54).toFixed(1)} cm</small> · <em class="${inside ? 'ok' : 'warn'}">${status}</em></b></div>
      <div class="fit-scale"><span class="fit-band" data-start="${pct(t.targetMin)}" data-end="${pct(t.targetMax)}"></span><span class="fit-dot ${inside ? 'ok' : 'warn'}" data-pos="${pct(v)}"></span></div>
      <div class="fit-range-note">Target ${Number(t.targetMin.toFixed(1))}–${Number(t.targetMax.toFixed(1))}″</div>
    </div>`);
  }
  const rows = other.map(([k, v]) => `<div><dt>${esc(measurementLabels[k] ?? k)}</dt><dd>${v}″ <small>${(v * 2.54).toFixed(1)} cm</small></dd></div>`).join('');
  return `<section><h3>The fit</h3>${gauges.length ? `<div class="fit-gauges">${gauges.join('')}</div>` : ''}${rows ? `<dl class="measurements">${rows}</dl>` : ''}</section>`;
}

function gateChecks(r) {
  const c = r.candidate;
  const e = r.normalizedEditorialSummary;
  const kind = evidenceKind(r);
  const stock = isUnavailable(r)
    ? { status: 'fail', mode: 'hard', key: 'Availability', detail: 'Reported unavailable' }
    : kind === 'stock-reported'
      ? { status: 'pass', mode: 'hard', key: 'Availability', detail: stockAgeLabel(c.availabilityCheckedAt) ? `Item page ${stockAgeLabel(c.availabilityCheckedAt)}` : 'Stock checked on item page' }
      : { status: 'unknown', mode: 'hard', key: 'Availability', detail: kind === 'search-index' ? 'Search lead only' : 'Stock unconfirmed' };
  const overBudget = (r.cautions ?? []).some((s) => /^over max price/i.test(s)) || r.filterReason === 'Above configured budget';
  const budget = overBudget
    ? { status: 'fail', mode: c.provenance?.stretchBudgetCandidate ? 'soft' : 'hard', key: 'Budget', detail: c.provenance?.stretchBudgetCandidate ? 'Stretch-budget piece' : 'Above routine ceiling' }
    : { status: 'pass', mode: 'hard', key: 'Budget', detail: shortPrice(c) !== '—' ? shortPrice(c) : 'Within ceiling' };
  const fit = (r.cautions ?? []).some((s) => /^(chest ease needs review|waist may not fit|tagged size needs review)/i.test(s)) || r.filterReason === 'Insufficient garment chest ease'
    ? { status: 'fail', mode: 'soft', key: 'Fit & measurements', detail: hasMeasurements(c) ? 'Captured measurements need review' : 'Tagged size needs review' }
    : hasMeasurements(c)
      ? { status: 'pass', mode: 'soft', key: 'Fit & measurements', detail: 'Measurements captured' }
      : { status: 'unknown', mode: 'soft', key: 'Fit & measurements', detail: 'No garment measurements' };
  const editorial = e?.verdict === 'recommend'
    ? { status: 'pass', mode: 'soft', key: 'Editorial review', detail: 'Worth a look' }
    : e?.verdict === 'research'
      ? { status: 'fail', mode: 'soft', key: 'Editorial review', detail: 'Research only' }
      : e?.verdict === 'pass'
        ? { status: 'fail', mode: 'hard', key: 'Editorial review', detail: 'Not recommended' }
        : { status: 'unknown', mode: 'soft', key: 'Editorial review', detail: 'Not reviewed yet' };
  return [stock, budget, fit, editorial];
}

const EVERY_IMPORT = [
  { title: 'Account for proxy fees, shipping and duty', detail: 'Proxy handling, domestic Japan postage, international courier and U.S. customs sit on top of the listed price.' },
  { title: 'Confirm flat vs. circumference measurements', detail: 'Resale shops mix flat pit-to-pit and waist widths with full circumference; verify before ordering.' },
  { title: 'Check membrane & seam tape on older shells', detail: 'GORE-TEX delamination and peeling seam tape rarely show in wide hanger shots; inspect interior photos or ask the seller.' },
];

/** Awareness checklist for Details — priority checks up front, routine notes folded away. */
function checksSection(r) {
  const c = r.candidate;
  const e = r.normalizedEditorialSummary;
  const kind = evidenceKind(r);
  const look = [];
  const rest = [];
  const addLook = (title, detail) => look.push({ level: 'look', title, detail });
  const addNote = (title, detail, done = false) => rest.push({ level: 'note', title, detail, done });

  if (isUnavailable(r)) addLook('Listing may be sold or ended', 'This capture is marked unavailable. Verify on the source page before spending time on it.');
  if (isAuction(c)) addLook('Auction listing — reported bid is not purchase price', `Ends: ${deadline(c)}. Confirm the live bid, auto-extend rules, proxy fees and shipping at the source.`);
  else if (kind === 'search-index') addLook('Search-index lead only', 'Captured from a search result, not a direct item page check. Confirm live stock, measurements and photos at the source.');
  else if (kind === 'stock-unconfirmed') addLook('Confirm live stock at the source', 'Item page was captured, but live stock is not independently confirmed in this browser.');
  else addNote('Item-page stock checked', `Captured ${formatDate(c.availabilityCheckedAt)}. Still confirm live availability before purchasing.`, true);

  if (!hasMeasurements(c)) addLook('No garment measurements captured', 'Ask the seller for flat chest/waist and length before buying, especially across Japanese and EU sizing.');
  else addNote('Garment measurements captured', 'Compare the fit gauges above against your best-fitting pieces.', true);

  for (const caution of r.cautions ?? []) {
    if (/^chest ease needs review/i.test(caution)) addLook('Check chest ease', afterColon(caution));
    else if (/^waist may not fit/i.test(caution)) addLook('Check waist fit', afterColon(caution));
    else if (/^tagged size needs review/i.test(caution)) addLook('Confirm tagged size', afterColon(caution));
    else if (/^(serious condition concern|visible condition concern|condition needs review)/i.test(caution)) addLook('Inspect condition closely', afterColon(caution));
    else if (/color may miss preference/i.test(caution)) addLook('Confirm color in seller photos', afterColon(caution));
    else if (/^over max price/i.test(caution)) addLook('Above routine budget', afterColon(caution));
    else if (/^already own/i.test(caution)) addLook('Potential wardrobe overlap', afterColon(caution));
    else addNote('Scoring caution', caution);
  }

  for (const lim of e?.limitations ?? []) {
    if (/blind council|redirect|view-source|only \d+ of \d+ photos/i.test(lim)) addNote('Review note', lim);
    else addLook('Editorial check', lim);
  }
  for (const cav of r.deal?.caveats ?? []) addNote('Cost & benchmark note', cav);

  const item = (x) => `<li class="check ${x.done ? 'done' : x.level === 'look' ? 'look' : 'note'}"><b>${x.done ? '✓ ' : ''}${esc(x.title)}</b><span>${esc(x.detail)}</span></li>`;
  const count = rest.length + EVERY_IMPORT.length;
  return `<section class="checks"><h3>Worth checking${look.length ? ` · ${look.length}` : ''}</h3>
    ${look.length ? `<ul class="check-list">${look.map(item).join('')}</ul>` : '<p class="check-none">No priority checks flagged.</p>'}
    ${count ? `<details class="check-more"><summary>${count} more to know</summary>
      ${rest.length ? `<ul class="check-list">${rest.map(item).join('')}</ul>` : ''}
      <h4>Every secondhand import</h4><ul class="check-list">${EVERY_IMPORT.map((x) => item({ ...x, level: 'note' })).join('')}</ul>
    </details>` : ''}
    <p class="check-src">From the listing text, captured photos and scoring rules. Things to check before buying; none of this changes the match score.</p></section>`;
}

function toModel(r) {
  const c = r.candidate;
  const brandLower = c.brand.toLowerCase();
  const title = c.title.toLowerCase().startsWith(brandLower) && /^[\s/:—-]/.test(c.title.slice(c.brand.length))
    ? c.title.slice(c.brand.length).replace(/^[\s/:—-]+/, '').trim()
    : c.title;
  const link = originalListingUrl(c);
  const e = r.normalizedEditorialSummary;
  const pts = scannablePoints(r);
  const badge = cardBadge(r);
  const verdict = e ? VERDICT_LABEL[e.verdict] : null;
  return {
    id: c.id,
    title,
    fullTitle: c.title,
    eyebrow: `${c.brand} / ${sourceName(c)}`,
    kicker: c.brand,
    tag: c.size,
    swipeKicker: c.brand,
    swipeTag: c.size ? `Size ${c.size}` : null,
    priceHtml: price(c),
    shortPrice: shortPrice(c),
    facts: garmentFacts(c),
    editorial: shortEditorial(e),
    pros: pts.pros,
    cons: pts.cons,
    caution: isUnavailable(r) ? 'Listing unavailable' : null,
    badge: badge.text,
    badgeClass: badge.cls,
    score: { value: r.score, qualified: !!r.qualified, caption: 'Match' },
    status: TO_CORE[r.status] ?? null,
    note: r.reviewNote ?? '',
    reasons: r.reviewReasons ?? [],
    link: link ? { url: link, label: `Open on ${sourceName(c)}` } : null,
    source: sourceName(c),
    photoCount: capturedImageUrls(c).length,
    coords: null,
    pills: [c.size ? `Size ${c.size}` : null, verdict, evidenceText(r)].filter(Boolean),
    tileMeta: [c.brand, c.size].filter(Boolean).join(' · '),
    dim: isUnavailable(r) || r.status === 'rejected',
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
  const proxy = publicUrl(c.proxyUrl);
  const alternates = (c.alternateListings ?? []).filter((a) => publicUrl(a.url));
  const e = r.normalizedEditorialSummary;
  const verdict = e ? VERDICT_LABEL[e.verdict] : null;
  const condShort = shortCondition(c.condition);
  const gates = gateChecks(r);
  const allSignals = [...(r.reasons ?? []), ...(r.cautions ?? [])];
  const links = [
    proxy && proxy !== publicUrl(c.url) ? `<a class="source-link" href="${esc(proxy)}" target="_blank" rel="noopener noreferrer">View via FromJapan ↗</a>` : '',
    ...alternates.map((a) => `<a class="source-link" href="${esc(publicUrl(a.url))}" target="_blank" rel="noopener noreferrer">Also on ${esc(sourceName(a))} ↗</a>`),
  ].filter(Boolean);
  return `${links.length ? `<p class="detail-links">${links.join(' ')}</p>` : ''}
    ${e ? `<section class="editorial-note"><h3>${esc(verdict)}</h3><p>${esc(e.rationale)}</p>${e.valueAssessment ? `<p>${esc(e.valueAssessment)}</p>` : ''}</section>` : ''}
    ${isAuction(c) ? `<section><h3>Auction details</h3><div class="auction-cost">Reported bid: ${priceAmount(c.auction?.currentBidJpy)}</div><p>Not a purchase price. Ends: ${esc(deadline(c))}. ${Number.isInteger(c.auction?.bidCount) ? `${c.auction.bidCount} bids reported.` : 'Bid count unknown.'}</p><div class="auction-cost">Buy now: ${priceAmount(c.auction?.buyNowPriceJpy)}</div></section>` : ''}
    ${fitSection(c)}
    <section><h3>The piece</h3><dl class="measurements">
      <div><dt>Brand</dt><dd>${esc(c.brand)}</dd></div>
      <div><dt>Tagged size</dt><dd>${esc(c.size || '?')}</dd></div>
      <div><dt>Source</dt><dd>${esc(sourceName(c))}</dd></div>
      <div><dt>Condition</dt><dd>${esc(condShort ?? 'See notes')}</dd></div>
      <div><dt>Deal quality</dt><dd>${esc(r.deal.label)}</dd></div>
      <div><dt>Captured check</dt><dd>${esc(formatDate(c.availabilityCheckedAt))}</dd></div>
    </dl>${c.condition && c.condition !== condShort ? `<p class="remarks">${esc(c.condition)}</p>` : ''}</section>
    ${checksSection(r)}
    <section class="assessment" tabindex="-1"><h3>Match score: ${r.score} / 100</h3><p>Heuristic evidence score, not an editorial recommendation or fit guarantee. Deal adjustment: ${r.deal.adjustment > 0 ? '+' : ''}${r.deal.adjustment} · rank ${r.rankScore}.</p>
      <h3>Checks</h3>${gates.map((g) => `<p class="gate">${g.status === 'pass' ? '✓' : g.status === 'unknown' ? '?' : g.mode === 'hard' ? '✕' : '!'} ${esc(g.key)}${g.detail ? ` · ${esc(g.detail)}` : ''} <small>${esc(g.mode)}</small></p>`).join('')}
      ${allSignals.length ? `<details class="check-more"><summary>All scoring signals (${allSignals.length})</summary>${r.reasons?.length ? `<h4>Positive signals</h4>${list(r.reasons)}` : ''}${r.cautions?.length ? `<h4>Concerns</h4>${list(r.cautions)}` : ''}</details>` : ''}</section>
    <section><h3>Price & costs</h3><div class="cost-summary"><span>${r.deal.costCompleteness === 'listing-only' ? 'Listing price' : 'Captured cost estimate'}</span>${r.deal.costCompleteness === 'listing-only' ? price(c) : priceAmount(r.deal.estimatedTotalCostJpy)}</div><p class="fine-print">${esc(currencyNote())}</p></section>
    ${c.notes ? `<section><h3>Source notes</h3><p class="remarks">${esc(c.notes)}</p></section>` : ''}`;
}

function coverageText(crawl) {
  const workers = Array.isArray(crawl?.coverage?.workers) ? crawl.coverage.workers : [];
  if (!workers.length) return '';
  return workers.map((w) => `<p>${esc(w.taskId ?? 'task')} · ${Number(w.listings ?? 0)} records · ${Number(Array.isArray(w.pagesRead) ? w.pagesRead.length : w.pagesRead ?? 0)} page observations${w.blocked?.length ? `<br><small>${w.blocked.map((b) => esc(typeof b === 'string' ? b : [b.title, b.reason].filter(Boolean).join(': '))).join(' · ')}</small>` : ''}</p>`).join('');
}

function openProfileSheet() {
  const d = lastCatalog;
  if (!d) return;
  const p = d.profile?.person ?? {};
  const latest = d.items.filter((r) => r.latestCapture && !isUnavailable(r));
  const pending = (d.crawlRequests ?? []).filter((x) => x.status === 'pending');
  const coverage = coverageText(d.crawl);
  $('#sheet-content').innerHTML = `<div class="sheet-body"><p class="eyebrow">Clothing archive</p><h2>Fit & crawl</h2>
    <h3>Your fit targets</h3>
    <dl class="measurements">
      <div><dt>Chest (body / flat garment)</dt><dd>${esc(p.chestInches ?? '—')}″ · ${Number.isFinite(p.chestInches) ? `${p.chestInches / 2 + 1}–${p.chestInches / 2 + 4}″ flat` : '—'}</dd></div>
      <div><dt>Waist</dt><dd>${esc(p.waistInches?.min ?? '—')}–${esc(p.waistInches?.max ?? '—')}″</dd></div>
      <div><dt>Top sizes</dt><dd>${esc((p.topSizes ?? []).join(' / ') || 'Unspecified')}</dd></div>
    </dl>
    ${d.crawl ? `<h3>Latest crawl</h3><p class="remarks">${esc(formatDate(d.crawl.startedAt))} · ${latest.length} active pieces · ${latest.filter((r) => r.normalizedEditorialSummary?.verdict === 'recommend').length} worth a look · ${latest.filter((r) => r.qualified).length} shortlist · ${latest.filter((r) => isAuction(r.candidate)).length} auction leads.</p>` : ''}
    ${pending.length ? `<h3>Queued search requests (${pending.length})</h3><ul>${pending.map((x) => `<li>${esc(x.note || x.brands?.join(', '))}${x.maxUsd ? ` · under $${esc(x.maxUsd)}` : ''}</li>`).join('')}</ul>` : ''}
    ${coverage ? `<h3>Source coverage and gaps</h3><div class="sheet-coverage">${coverage}</div>` : ''}
    <p class="fine-print">${esc(currencyNote())}</p></div>`;
  $('#sheet').showModal();
}

function openSearchRequestSheet() {
  $('#sheet-content').innerHTML = `<form id="clothing-search-form" class="sheet-body"><p class="eyebrow">Next crawl</p><h2>Request a search</h2>
    <p class="fine-print">Queued for the next clothing crawl run and pulled down on sync. Tell it what model, silhouette, or price ceiling to chase.</p>
    <label for="search-req-note">What should it look for?</label><textarea id="search-req-note" rows="3" maxlength="1000" placeholder="e.g. black Tilak Noshaq S under $250, or tapered Schoeller pants in 29"></textarea>
    <label for="search-req-brands">Brands · optional</label><input id="search-req-brands" placeholder="Tilak, Devoa, Enfin Leve">
    <label for="search-req-max">Max price · USD · optional</label><input id="search-req-max" type="number" min="1" max="50000" step="1" placeholder="Any">
    <div class="row end"><button class="primary" id="clothing-search-submit" type="button">Queue search</button></div></form>`;
  $('#sheet').showModal();
}

async function submitSearchRequest() {
  const note = ($('#search-req-note')?.value ?? '').trim();
  const brands = ($('#search-req-brands')?.value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const maxUsd = ($('#search-req-max')?.value ?? '').trim();
  if (!note && !brands.length) return toast('Describe what to look for or name a brand.');
  await write('/fieldnotes/api/crawl-request', { note, brands, ...(maxUsd ? { maxUsd: Number(maxUsd) } : {}) });
  $('#sheet').close();
  toast('Search queued for the next crawl.');
  if (coreRef) await coreRef.load();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el || !el.closest('#sheet')) return;
  if (el.id === 'clothing-search-submit') submitSearchRequest().catch((err) => toast(err.message));
});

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
  photoOpensListing: false,
  splitSwipeCard: true, // unobstructed garment photo above a solid info strip
  quickOpen: true, // 1-tap open listing in swipe bar & post-save sheet
  defaultLayout: (phone) => (phone ? 'swipe' : 'list'),
  swipeMaxPoints: 2,
  cardMaxPoints: 2,
  legacySortKey: 'fieldnotes.sort.v2',
  defaultView: 'triage',
  views: [
    { id: 'triage', title: 'To review', short: 'Review', description: 'Unreviewed editorial picks, research leads, and top-scoring captures from the latest crawl — saving, watching, or passing clears the queue.' },
    { id: 'latest', title: 'Latest crawl', short: 'Latest', description: 'Everything captured in the last search, including lower-scoring leads and passes.' },
    { id: 'liked', title: 'Saved', description: 'Pieces you saved for later.' },
    { id: 'watching', title: 'Watchlist', short: 'Watch', description: 'Pieces to revisit for price drops or auction ends.' },
    { id: 'qualified', title: 'Shortlist', description: 'New pieces that pass every fit, style, editorial, and stock gate. Already-saved picks live in Saved.' },
    { id: 'all', title: 'All discoveries', description: 'Every captured listing across crawls, including older and lower-scoring pieces.', group: 'more' },
    { id: 'stretch', title: 'Exceptional Acronym', description: 'Selected secondhand Acronym above your ¥90,000 routine ceiling. Stretch-budget research, not purchase recommendations.', group: 'more' },
    { id: 'auctions', title: 'Auction watch', description: 'Auction leads, with current bids kept separate from fixed prices. Ended auctions hide automatically.', group: 'more' },
    { id: 'added', title: 'Added this week', description: 'Listings first seen in the last seven days.', group: 'more' },
    { id: 'drops', title: 'Price drops', description: 'Listings whose captured collection change is a price drop.', group: 'more' },
    { id: 'review', title: 'Needs checking', description: 'Listings marked for review.', group: 'more' },
    { id: 'rejected', title: 'Passed', description: 'Listings you passed on. You can reset any decision.', group: 'more' },
    { id: 'unavailable', title: 'Unavailable', description: 'Listings reported unavailable or sold.', group: 'more' },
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
  actions: [
    { id: 'search-request', label: 'Request a search', run: (core) => { coreRef = core; openSearchRequestSheet(); } },
    { id: 'profile', label: 'Fit & crawl', run: (core) => { coreRef = core; openProfileSheet(); } },
  ],

  async load() {
    const data = await request('/fieldnotes/api/catalog');
    lastCatalog = data;
    rates = data.exchangeRates ?? null;
    byCandidate = new Map(data.items.map((r) => [r.candidate.id, r.candidate]));
    const p = data.profile?.person ?? {};
    const pendingCount = (data.crawlRequests ?? []).filter((x) => x.status === 'pending').length;
    const sidebar = [{ title: 'Your measurements', text: `${p.chestInches ?? '—'}″ chest · ${p.waistInches?.min ?? '—'}–${p.waistInches?.max ?? '—'}″ waist. Tops ${(p.topSizes ?? []).join(' / ') || 'unspecified'}.` }];
    if (data.crawl) {
      const latest = data.items.filter((r) => r.latestCapture && !isUnavailable(r));
      sidebar.push({
        title: 'Latest crawl',
        text: [
          formatDate(data.crawl.startedAt),
          `${latest.length} active`,
          `${latest.filter((r) => r.normalizedEditorialSummary?.verdict === 'recommend').length} worth a look`,
          pendingCount ? `${pendingCount} search queued` : null,
        ].filter(Boolean).join(' · '),
      });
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
  deckSort(models) {
    // Editorial picks first, then research, unreviewed, and passes; tie-break by adjusted rank score.
    const byId = new Map(models.map((m) => [m.id, m]));
    return sortCollection(models.map((m) => m.raw), 'editorial', rates).map((r) => byId.get(r.candidate.id));
  },
  notice(state) {
    const started = lastCatalog?.crawl?.startedAt;
    const days = started ? (Date.now() - Date.parse(started)) / DAY : null;
    if (days !== null && Number.isFinite(days) && days > 8) return `Catalog last crawled ${Math.floor(days)} days ago.`;
    return state.view === 'all' && !state.items.some((m) => m.score.qualified) ? '0 strong matches. Each listing below shows its score and the evidence that needs review.' : '';
  },
  resultText(rows) {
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
    ['Match', (m) => `${m.raw.score}/100 · ${m.raw.normalizedEditorialSummary ? VERDICT_LABEL[m.raw.normalizedEditorialSummary.verdict] : m.raw.qualified ? 'Passes gates' : 'Needs review'}`],
    ['Condition', (m) => shortCondition(m.raw.candidate.condition) ?? m.raw.candidate.condition],
    ...Object.entries(measurementLabels).filter(([k]) => rows.some((m) => Number.isFinite(m.raw.candidate.measurements?.[k])))
      .map(([k, label]) => [label, (m) => (Number.isFinite(m.raw.candidate.measurements?.[k]) ? `${m.raw.candidate.measurements[k]}″` : 'Not captured')]),
    ['Pros', (m) => m.pros.map((x) => x.text).join('; ') || '—'],
    ['Cons', (m) => m.cons.map((x) => x.text).join('; ') || '—'],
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
