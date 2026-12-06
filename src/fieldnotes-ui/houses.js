// Ski-house adapter: loads the encrypted house snapshot plus live decisions from Redis and
// maps each listing to a card model. Preferences, crawl requests and this-or-that learning
// are house-specific; the layout and review workflow come from the shared core.
import { $, $$, esc, write, request, toast, loadLeaflet, addBasemap } from './util.js';

const API = '/fieldnotes/houses/api';
const img = (u) => `/fieldnotes/houses/img?u=${encodeURIComponent(u)}`;
const money = (n) => (Number.isFinite(n) ? `$${Math.round(n).toLocaleString()}` : '—');
const short = (n) => (Number.isFinite(n) ? `$${Math.round(n / 1000)}k` : '—');
const titleWord = (s) => String(s ?? '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/-/g, ' ');
const DAY = 864e5;
const safeUrl = (v) => { try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; } };
let snap = null; // the normalized response, for preferences and status

/** Snapshot plus live state: decisions, preference edits, crawl requests and picks. */
function normalize(raw) {
  const done = new Set(raw.meta?.doneRequestIds ?? []);
  // Newer of the live hosted record or the local decision in the snapshot; ties go to hosted.
  const listings = raw.listings.map((l) => {
    const rec = raw.live.decisions?.[l.id];
    const decision = rec?.lastAt && (!l.decisionAt || rec.lastAt >= l.decisionAt) ? rec.state ?? null : l.decision ?? null;
    return { ...l, decision };
  });
  const profile = { ...raw.profile, weights: { ...raw.profile.weights }, gates: { ...raw.profile.gates } };
  const edits = raw.live.profileEdits;
  const fe = raw.profile.fieldEditedAt ?? {};
  for (const [k, e] of Object.entries(edits?.weights ?? {})) if (k in profile.weights && e?.at && e.at > (fe.weights?.[k] ?? '')) profile.weights[k] = e.value;
  for (const [k, e] of Object.entries(edits?.gates ?? {})) if (profile.gates[k] && e?.at && e.at > (fe.gates?.[k] ?? '')) profile.gates[k] = { ...profile.gates[k], value: e.value, mode: e.mode };
  const unsynced = Object.values(raw.live.decisions ?? {}).reduce((n, d) => n + (d.unsyncedNotes ?? 0), 0);
  const mc = raw.meta.comparisons ?? { count: 0, pairs: [], syncedThrough: null };
  const liveC = (raw.live.comparisons ?? []).filter((c) => !mc.syncedThrough || c.at > mc.syncedThrough);
  return {
    listings, profile, exportedAt: raw.exportedAt, token: raw.token,
    components: raw.meta.components, reasons: raw.meta.reasons, hazardPortal: raw.meta.hazardPortal, everyHouse: raw.meta.everyHouse ?? [],
    status: { ...raw.meta.status, pendingRequests: (raw.live.requests ?? []).filter((r) => r.status === 'pending' && !done.has(r.id)), unprocessedNotes: (raw.meta.status?.unprocessedNotes ?? 0) + unsynced },
    comparisons: { count: mc.count + liveC.length, pairs: [...mc.pairs, ...liveC.map((c) => [c.a, c.b])] },
  };
}

function priceCut(l) {
  const hist = l.priceHistory ?? [];
  if (hist.length < 2) return null;
  const peak = Math.max(...hist.map((p) => p.price));
  return l.price < peak ? peak - l.price : null;
}

const validCounty = (l) => {
  const c = l.enrichment?.county;
  return c && !c.error && c.matched !== false ? c : null;
};

const unfinishedSqft = (county) => (county && Number.isFinite(county.basementSqft)
  ? Math.max(0, county.basementSqft - (Number.isFinite(county.finishedBasementSqft) ? county.finishedBasementSqft : 0))
  : 0);

function cardFlags(l, county) {
  const flags = [];
  const checks = l.checks ?? [];
  const has = (k, level = 'look') => checks.find((c) => c.key === k && !c.done && (!level || c.level === level));
  if (has('landslide')) flags.push('Mapped landslide');
  if (has('debrisFlow')) flags.push('Debris-flow path');
  if (has('rupture')) flags.push('Fault-rupture zone');
  if (has('flood')) flags.push('FEMA flood zone');
  if (has('liquefaction')) flags.push('High liquefaction');
  if (has('wildfire')) flags.push('High-risk wildfire');
  if (has('traffic')) {
    const road = l.enrichment?.traffic?.roads?.[0];
    flags.push(road ? `${road.withinM <= 45 ? 'Fronts' : 'Near'} ${road.name}` : 'Heavy traffic');
  }
  if (has('sewerSystem')) flags.push('Non-public sewer');
  if (has('secondHomeTax')) flags.push(`Uninc. SLCo ${l.carry?.ratePct ? `${l.carry.ratePct.toFixed(2)}%` : 'tax'}`);
  if (Number.isFinite(l.sqft) && Number.isFinite(county?.totalAssessorSqft) && (l.sqft - county.totalAssessorSqft) >= 500) {
    flags.push(`+${(l.sqft - county.totalAssessorSqft).toLocaleString()} sq ft vs county`);
  }
  return flags.length ? flags.slice(0, 3).join(' · ') : null;
}

function toModel(l) {
  const [street, city, stateZip] = String(l.address ?? l.id).split(',').map((s) => s.trim());
  const zip = (stateZip ?? '').split(' ').pop();
  const p = l.points ?? { pros: [], cons: [], deal: null };
  const d = l.decision;
  const cut = priceCut(l);
  const hard = l.score.gates?.find((g) => g.mode === 'hard' && g.status === 'fail');
  const county = validCounty(l);
  const unfin = unfinishedSqft(county);
  const el = l.enrichment?.elevation?.value;
  const sqftText = l.sqft ? `${l.sqft.toLocaleString()} sq ft${unfin >= 200 ? ` (${unfin.toLocaleString()} unfin)` : ''}` : null;
  const structuralStrip = [
    l.avgDrive ? `${Math.round(l.avgDrive)}m resorts` : null,
    el ? `${el.toLocaleString()} ft` : null,
    l.carry?.monthlyCarryAtAsk ? `~${money(l.carry.monthlyCarryAtAsk)}/mo ${l.carry.hoaMonthly ? 'tax+HOA' : '2nd-home tax'}` : null,
    county?.exteriorWall ? titleWord(county.exteriorWall) : null,
  ].filter(Boolean).join(' · ') || null;
  const caution = l.missingSince
    ? 'Not showing in the last sweep'
    : hard ? `Fails a hard check: ${hard.key}` : cardFlags(l, county);
  return {
    id: l.id,
    title: street,
    eyebrow: [city, zip].filter(Boolean).join(' · '),
    kicker: `${city ?? 'Salt Lake'}${l.carry?.unincorporated ? ' · Uninc. SLCo' : ''}`,
    tag: `${l.beds ?? '?'} bd`,
    swipeKicker: `${city ?? 'Salt Lake'}${l.carry?.unincorporated ? ' · Uninc. SLCo' : ''}`,
    swipeTag: l.avgDrive ? `${Math.round(l.avgDrive)} min avg` : `${l.beds ?? '?'} bd`,
    priceHtml: `<span class="usd-price">${money(l.price)}</span>${cut ? `<small class="native-price">↓ ${short(cut)} since first seen</small>` : ''}`,
    shortPrice: short(l.price),
    facts: [`${l.beds ?? '?'} bd`, `${l.baths ?? '?'} ba`, sqftText, l.yearBuilt ? `built ${l.yearBuilt}` : null].filter(Boolean).join(' · '),
    editorial: structuralStrip,
    swipeSub: structuralStrip,
    pros: p.pros ?? [],
    cons: p.cons ?? [],
    caution,
    swipeCaution: caution,
    badge: p.deal,
    score: { value: l.score.fit, qualified: (l.score.fit ?? 0) >= 70 && !l.score.hardFail, caption: 'Fit' },
    status: d?.decision ?? null,
    note: d?.note ?? '',
    reasons: d?.reasons ?? [],
    link: safeUrl(l.url) ? { url: safeUrl(l.url), label: 'Open on Redfin' } : null,
    source: 'Redfin',
    photoCount: (l.photos ?? []).length + (hasRoutes(l) ? 1 : 0), // + the location slide
    coords: Number.isFinite(l.lat) && Number.isFinite(l.lng) ? { lat: l.lat, lng: l.lng } : null,
    pills: [
      `${l.score.coverage}% evidence`,
      Number.isFinite(l.daysOnMarket) ? `${l.daysOnMarket} days listed` : null,
      l.carry?.monthlyCarryAtAsk ? `est. ${money(l.carry.monthlyCarryAtAsk)}/mo 2nd-home tax${l.carry.hoaMonthly ? ' + HOA' : ''}` : null,
    ].filter(Boolean),
    tileMeta: l.avgDrive ? `${Math.round(l.avgDrive)} min` : '',
    dim: d?.decision === 'pass' || l.score.hardFail || !!l.missingSince,
    raw: l,
  };
}

const weekAgo = () => Date.now() - 7 * DAY;
function inView(m, view) {
  const l = m.raw;
  switch (view) {
    case 'shortlist': return !l.missingSince && !l.score.hardFail && m.status !== 'pass';
    case 'saved': return m.status === 'save';
    case 'watch': return m.status === 'watch';
    case 'new': return new Date(l.firstSeenAt).getTime() > weekAgo();
    case 'passed': return m.status === 'pass';
    case 'excluded': return l.score.hardFail || !!l.missingSince;
    default: return true;
  }
}

const SORTS = {
  fit: (m) => -(m.score.value ?? -1),
  leverage: (m) => -(m.raw.leverage?.score ?? 0),
  'price-asc': (m) => m.raw.price ?? 9e9,
  'price-desc': (m) => -(m.raw.price ?? 0),
  ppsf: (m) => m.raw.ppsf ?? 9e9,
  drive: (m) => m.raw.avgDrive ?? 999,
  new: (m) => -new Date(m.raw.firstSeenAt).getTime(),
};

// Slide 2 of every house with routes is a location map: the house, both resorts, the airport,
// the drive routes (solid Big Cottonwood, dashed Little Cottonwood, dotted airport) and times.
const hasRoutes = (l) => !!(l.enrichment?.routes && Object.values(l.enrichment.routes).some((r) => r?.coords?.length));
const ROUTE_STYLE = { Solitude: {}, Snowbird: { dashArray: '6 6' }, 'SLC airport': { dashArray: '1 6', lineCap: 'round' } };
const ROUTE_ORDER = ['Snowbird', 'Solitude', 'SLC airport', 'Downtown'];

function mapSlide(m, className) {
  const routes = m.raw.enrichment.routes;
  const times = ROUTE_ORDER.filter((k) => routes[k]?.minutes)
    .map((k) => `<div><span class="k">${esc(k)}</span><b>${esc(routes[k].minutes)} min</b>${routes[k].miles ? ` · ${esc(routes[k].miles)} mi` : ''}</div>`).join('');
  return `<div class="photo map-slide ${className}" data-map-slide="${esc(m.id)}"><div class="map-slide-canvas"></div>
    <span class="map-slide-eyebrow">Location</span>
    <div class="map-slide-stats"><div class="map-slide-times">${times}</div><p>No traffic or canyon closures. Solid: Big Cottonwood. Dashed: Little Cottonwood. Dotted: airport.</p></div></div>`;
}

function photo(m, { className = '', index = 0, eager = false } = {}) {
  const withMap = hasRoutes(m.raw);
  if (withMap && index === 1) {
    // Thumbnails stay light: a label instead of another live map.
    return className.includes('thumbnail') ? `<div class="photo map-thumb ${className}"><span>Map</span></div>` : mapSlide(m, className);
  }
  const url = m.raw.photos?.[withMap && index > 1 ? index - 1 : index];
  return url
    ? `<div class="photo ${className}" data-photo-state="ready"><img src="${esc(img(url))}" alt="${esc(m.title)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"></div>`
    : `<div class="photo ${className}" data-photo-state="unavailable"><span class="photo-fallback"><strong>${esc(m.kicker)}</strong><span class="photo-reason">No photo captured</span></span></div>`;
}

const pinHtml = (cls, text) => `<div class="pin ${cls}">${esc(text)}</div>`;
function hydrate(scope) {
  const slides = [...scope.querySelectorAll('[data-map-slide]')].filter((el) => !el.dataset.ready);
  if (!slides.length) return;
  loadLeaflet().then((L) => {
    for (const el of slides) {
      if (el.dataset.ready || !el.isConnected) continue;
      el.dataset.ready = '1';
      const l = snap.listings.find((x) => x.id === el.dataset.mapSlide);
      if (!l) continue;
      const routes = l.enrichment.routes;
      const map = L.map(el.querySelector('.map-slide-canvas'), { zoomSnap: 1, maxZoom: 14, zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false });
      addBasemap(L, map);
      const points = [[l.lat, l.lng]];
      for (const [name, r] of Object.entries(routes)) {
        if (!r?.coords?.length) continue;
        L.polyline(r.coords, { color: '#0a0a0a', weight: 6, opacity: 0.8, interactive: false }).addTo(map);
        L.polyline(r.coords, { color: '#e5e5e5', weight: 2.5, interactive: false, ...(ROUTE_STYLE[name] ?? {}) }).addTo(map);
        const end = r.coords.at(-1);
        points.push(end);
        L.marker(end, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'pin-wrap', html: pinHtml('landmark', name), iconSize: null }) }).addTo(map);
      }
      L.marker([l.lat, l.lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'pin-wrap', html: pinHtml('house-pin', 'This house'), iconSize: null }) }).addTo(map);
      // Fit the routes between the eyebrow on top and the stats panel along the bottom.
      const stats = el.querySelector('.map-slide-stats')?.offsetHeight ?? 120;
      map.fitBounds(L.latLngBounds(points), { paddingTopLeft: [22, 60], paddingBottomRight: [22, stats + 16] });
      // Labels near an edge point inward instead of being cut off.
      map.eachLayer((layer) => {
        const pinEl = layer.getElement?.()?.querySelector('.pin');
        if (!pinEl || !layer.getLatLng) return;
        const x = map.latLngToContainerPoint(layer.getLatLng()).x;
        pinEl.classList.toggle('anchor-left', x < 70);
        pinEl.classList.toggle('anchor-right', x > el.clientWidth - 70);
      });
    }
  }).catch(() => {});
}

// Awareness list from the pipeline: build-year issues, location hazards and what the listing
// says was fixed. Only "look" items show up front; the rest folds away.
function hazardRows(h) {
  if (!h) return '';
  if (h.error) return '<div><dt>Hazard maps</dt><dd>Lookup failed</dd></div>';
  const unknown = 'Lookup failed';
  const sub = h.flood?.subtype ?? '';
  const level = h.flood?.sfha ? ' (high risk)' : /0\.2/.test(sub) ? ' (moderate)' : /minimal/i.test(sub) ? ' (minimal)' : '';
  const flood = !h.flood ? unknown : h.flood.zone ? `Zone ${h.flood.zone}${level}` : 'Not mapped';
  const fire = { inside: 'Inside high-risk zone', near: 'Within 250 m', outside: 'Outside' }[h.wildfire] ?? unknown;
  const rupture = h.ruptureZone === true ? 'Inside' : h.ruptureZone === false ? 'Outside' : unknown;
  const liqMap = { 'very-low': 'Very low', low: 'Low', moderate: 'Moderate', high: 'High', none: 'Not mapped' };
  const liqRow = h.liquefaction !== undefined
    ? `<div><dt>Liquefaction</dt><dd>${esc(!h.liquefaction ? unknown : `${liqMap[h.liquefaction.level] ?? h.liquefaction.raw ?? unknown}${h.liquefaction.studyRequired && (h.liquefaction.level === 'high' || h.liquefaction.level === 'moderate') ? ' (study req.)' : ''}`)}</dd></div>`
    : '';
  let slopeRow = '';
  if (h.landslide !== undefined || h.debrisFlow !== undefined) {
    let slopeText;
    if (!h.landslide && !h.debrisFlow) slopeText = unknown;
    else {
      const hits = [];
      if (h.landslide?.inside) hits.push('Inside landslide polygon');
      if (h.debrisFlow?.near) hits.push(`Debris-flow path ≤${h.debrisFlow.withinM ?? 50} m`);
      slopeText = hits.length ? hits.join(' · ') : (!h.landslide || !h.debrisFlow ? 'Partial lookup' : 'None mapped');
    }
    slopeRow = `<div><dt>Landslide / debris</dt><dd>${esc(slopeText)}</dd></div>`;
  }
  return `<div><dt>Fault-rupture zone</dt><dd>${esc(rupture)}</dd></div>
      ${liqRow}
      ${slopeRow}
      <div><dt>FEMA flood zone</dt><dd>${esc(flood)}</dd></div>
      <div><dt>State wildfire zone</dt><dd>${esc(fire)}</dd></div>`;
}

function trafficRow(e, county) {
  const t = e.traffic;
  if (!t && !county?.traffic) return '';
  if (t?.error && !county?.traffic) return '<div><dt>Nearby traffic</dt><dd>Lookup failed</dd></div>';
  const top = t && !t.error && Array.isArray(t.roads) ? t.roads[0] : null;
  const countyNote = county?.traffic
    ? `${titleWord(county.traffic)}${county.trafficInfluence && !/typical/i.test(county.trafficInfluence) ? ` · ${county.trafficInfluence.toLowerCase()}` : ''}`
    : '';
  if (top) {
    const stat = top.aadt ? `${top.aadt.toLocaleString()}/day` : top.speed ? `${top.speed} mph` : top.fclass ?? 'busy road';
    return `<div><dt>Nearby traffic</dt><dd>${esc(top.name)} <small>${esc(stat)} · ≤${esc(top.withinM)} m${countyNote ? ` · County: ${esc(countyNote)}` : ''}</small></dd></div>`;
  }
  if (countyNote) return `<div><dt>Street traffic</dt><dd>${esc(countyNote)} <small>County Assessor</small></dd></div>`;
  return '<div><dt>Nearby traffic</dt><dd>Quiet <small>No major roads within 85 m</small></dd></div>';
}

function carrySection(l, county) {
  const c = l.carry;
  if (!c) return '';
  const taxYear = county?.taxYear ?? c.year ?? 2026;
  const distMeta = c.unincorporated ? 'Unincorporated SLCo' : c.jurisdiction ?? '';
  return `<section><h3>Estimated carry · second home</h3><dl class="measurements">
      ${c.taxDistrict ? `<div><dt>Tax district</dt><dd>${esc(c.taxDistrict)}${Number.isFinite(c.ratePct) ? ` · ${esc(c.ratePct.toFixed(2))}%` : ''}${distMeta ? ` <small>${esc(distMeta)}</small>` : ''}</dd></div>` : ''}
      ${c.secondHomeTaxAtAsk !== null ? `<div><dt>2nd-home tax (ask)</dt><dd>${esc(money(c.secondHomeTaxAtAsk))}/yr <small>${esc(money(c.monthlyTaxAtAsk))}/mo · 100% taxable</small></dd></div>` : ''}
      ${c.assessedMarketValue !== null ? `<div><dt>${esc(taxYear)} county value</dt><dd>${esc(money(c.assessedMarketValue))}${c.secondHomeTaxAtAssessed !== null ? ` <small>2nd-home ${esc(money(c.secondHomeTaxAtAssessed))}/yr${c.primaryTaxAtAssessed !== null ? ` vs seller primary ~${esc(money(c.primaryTaxAtAssessed))}/yr` : ''}</small>` : ''}</dd></div>` : ''}
      <div><dt>HOA</dt><dd>${c.hoaMonthly ? `${esc(money(c.hoaMonthly))}/mo <small>${esc(money(c.hoaAnnual))}/yr</small>` : 'None listed'}</dd></div>
      ${c.monthlyCarryAtAsk !== null ? `<div><dt>Known fixed carry</dt><dd>${esc(money(c.monthlyCarryAtAsk))}/mo <small>${esc(money(c.annualCarryAtAsk))}/yr · tax + HOA only</small></dd></div>` : ''}
    </dl>
    <p class="check-src">Utah limits its 45% residential exemption to primary residences. Certified ${esc(c.year ?? 2026)} Salt Lake County rates; excludes insurance, earthquake coverage, utilities and maintenance.</p></section>`;
}

function checksSection(l) {
  const all = l.checks ?? [];
  const every = snap?.everyHouse ?? [];
  if (!all.length && !every.length) return '';
  const look = all.filter((c) => c.level === 'look' && !c.done);
  const rest = all.filter((c) => !(c.level === 'look' && !c.done));
  const item = (c) => `<li class="check ${c.done ? 'done' : c.level === 'look' ? 'look' : 'note'}"><b>${c.done ? '✓ ' : ''}${esc(c.title)}</b><span>${esc(c.detail)}</span></li>`;
  const count = rest.length + every.length;
  return `<section class="checks"><h3>Worth checking${look.length ? ` · ${look.length}` : ''}</h3>
    ${look.length ? `<ul class="check-list">${look.map(item).join('')}</ul>` : '<p class="check-none">No priority checks flagged.</p>'}
    ${count ? `<details class="check-more"><summary>${count} more to know</summary>
      ${rest.length ? `<ul class="check-list">${rest.map(item).join('')}</ul>` : ''}
      ${every.length ? `<h4>Every Salt Lake house</h4><ul class="check-list">${every.map((c) => item({ ...c, level: 'note' })).join('')}</ul>` : ''}
    </details>` : ''}
    <p class="check-src">From Salt Lake County Assessor &amp; Auditor records, build year, listing text and public maps (UGS, UGRC, FEMA, state wildfire, EPA). Things to know, not a verdict; none of it changes the fit score.</p></section>`;
}

const GATE_LABELS = {
  maxPrice: 'Budget cap',
  minBeds: 'Min bedrooms',
  minSqft: 'Size floor',
  garage: 'Garage',
  minElevationFt: 'Elevation floor',
  minFaultDistanceM: 'Fault distance',
};

function summaryGrid(l, e, county) {
  const unfin = unfinishedSqft(county);
  const fin = county?.finishedAssessorSqft;
  const el = e.elevation?.value;
  const elFloor = snap?.profile?.gates?.minElevationFt?.value;
  const drivePairs = Object.entries(e.drive ?? {}).map(([k, v]) => `${v.minutes}m ${k}`).join(' · ');
  const c = l.carry;
  const spaceSub = fin && unfin >= 50
    ? `${fin.toLocaleString()} fin + ${unfin.toLocaleString()} unfin${l.effectiveSqft ? ` · ${l.effectiveSqft.toLocaleString()} eff` : ''}`
    : `${l.beds ?? '?'} bd · ${l.baths ?? '?'} ba`;
  const carryMain = c?.monthlyCarryAtAsk !== null && c?.monthlyCarryAtAsk !== undefined
    ? `${money(c.monthlyCarryAtAsk)}/mo`
    : l.hoaMonthly ? `${money(l.hoaMonthly)}/mo` : '—';
  const carrySub = c?.secondHomeTaxAtAsk !== null && c?.secondHomeTaxAtAsk !== undefined
    ? `${money(c.secondHomeTaxAtAsk)}/yr (${c.ratePct.toFixed(2)}% ${c.taxDistrict})${c.hoaMonthly ? ` + ${money(c.hoaMonthly)} HOA` : ' · $0 HOA'}`
    : l.hoaMonthly ? 'Listed HOA (tax unverified)' : 'No tax or HOA data';
  const bonesMain = [l.yearBuilt ?? '?', county?.exteriorWall ? titleWord(county.exteriorWall) : null].filter(Boolean).join(' · ');
  const bonesSub = [
    county?.overallCondition ? `${titleWord(county.overallCondition)} cond` : null,
    county?.effectiveYearBuilt && county.effectiveYearBuilt !== l.yearBuilt ? `eff. ${county.effectiveYearBuilt}` : null,
    county?.sewer ? `${titleWord(county.sewer)} sewer` : null,
  ].filter(Boolean).join(' · ') || `${l.beds ?? '?'} bd · ${l.baths ?? '?'} ba`;
  return `<div class="house-summary">
    <div class="house-stat"><span>Space</span><b>${l.sqft ? `${esc(l.sqft.toLocaleString())} sq ft` : '?'}</b><small>${esc(spaceSub)}</small></div>
    <div class="house-stat"><span>Resort drive</span><b>${l.avgDrive ? `${esc(Math.round(l.avgDrive))} min avg` : '?'}</b><small>${esc(drivePairs || 'Free-flow, no traffic')}</small></div>
    <div class="house-stat"><span>Elevation</span><b>${el ? `${esc(el.toLocaleString())} ft` : '?'}</b><small>${el && elFloor ? esc(el >= elFloor ? `Above ${elFloor.toLocaleString()} ft floor` : `Under ${elFloor.toLocaleString()} ft floor`) : 'USGS elevation'}</small></div>
    <div class="house-stat"><span>2nd-home carry</span><b>${esc(carryMain)}</b><small>${esc(carrySub)}</small></div>
    <div class="house-stat"><span>Bones &amp; build</span><b>${esc(bonesMain)}</b><small>${esc(bonesSub)}</small></div>
    <div class="house-stat"><span>Price &amp; lot</span><b>${l.ppsf ? `$${esc(l.ppsf)}/sf` : '?'}${l.lotSqft ? ` · ${esc((l.lotSqft / 43560).toFixed(2))} ac` : ''}</b><small>${esc([Number.isFinite(l.daysOnMarket) ? `${l.daysOnMarket} days listed` : null, `${l.beds ?? '?'} bd / ${l.baths ?? '?'} ba`].filter(Boolean).join(' · '))}</small></div>
  </div>`;
}

function scoreBreakdownSection(l) {
  const s = l.score ?? {};
  const sorted = [...(s.evidence ?? [])].sort((a, b) => (b.maxPoints ?? b.weight ?? 0) - (a.maxPoints ?? a.weight ?? 0));
  const penalty = Number.isFinite(s.softPenalty) ? s.softPenalty : (s.softFails ?? 0) * 8;
  const eq = Number.isFinite(s.base)
    ? `Base ${s.base.toFixed(1)} pts${penalty ? ` − ${penalty} soft-check penalty` : ''} = ${s.fit ?? '—'} / 100 · ${s.coverage ?? 0}% evidence. Sorted by factor weight.`
    : `${s.coverage ?? 0}% of the score has evidence. Weighted by your preferences and past decisions.`;
  const rows = sorted.map((c) => {
    const missing = c.value === null || c.value === undefined;
    const pts = Number.isFinite(c.points) && Number.isFinite(c.maxPoints)
      ? `${c.points.toFixed(1)} <small>/ ${c.maxPoints.toFixed(1)} pts</small>`
      : `${esc(c.value ?? '?')} <small>/ 100</small>`;
    const fact = missing
      ? 'Missing · scored neutral (50/100)'
      : `${c.value}/100${c.fact ? ` · ${c.fact}` : ''}`;
    return `<div class="score-row${missing ? ' missing' : ''}">
      <div class="score-row-head"><span>${esc(c.label)}</span><b>${pts}</b></div>
      <span class="track"><span class="fill" data-w="${esc(missing ? 50 : c.value)}"></span></span>
      <span class="score-fact">${esc(fact)}</span>
    </div>`;
  }).join('');
  const gates = s.gates ?? [];
  const failed = gates.filter((g) => g.status === 'fail');
  const unknown = gates.filter((g) => g.status === 'unknown');
  const passed = gates.filter((g) => g.status === 'pass');
  const deductions = [...failed, ...unknown].map((g) => {
    const label = GATE_LABELS[g.key] ?? g.key;
    const prefix = g.status === 'unknown' ? 'Unchecked' : g.mode === 'hard' ? 'Ruled out' : '−8 pts';
    return `<p class="score-deduction"><b>${esc(prefix)}</b> · ${esc(label)}${g.detail ? ` (${esc(g.detail)})` : ''} <small>${esc(g.mode)} check</small></p>`;
  }).join('');
  const passedText = passed.length ? `<p class="gate-summary">Passed checks: ${passed.map((g) => esc(GATE_LABELS[g.key] ?? g.key)).join(', ')}.</p>` : '';
  return `<section class="assessment" tabindex="-1"><h3>Why it scores ${esc(s.fit ?? '—')} / 100</h3>
    <p class="score-eq">${esc(eq)}</p>
    <div class="score-list">${rows}</div>
    ${deductions ? `<div class="score-deductions">${deductions}</div>` : ''}
    ${passedText}</section>`;
}

function detailSections(m) {
  const l = m.raw;
  const e = l.enrichment ?? {};
  const county = validCounty(l);
  const drives = Object.entries(e.drive ?? {}).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v.minutes)} min · ${esc(v.miles)} mi <small>no traffic</small></dd></div>`).join('');
  const maps = l.lat ? `https://www.google.com/maps?q=${l.lat},${l.lng}` : null;
  const assessor = safeUrl(county?.assessorUrl);
  const countySqftRow = county?.totalAssessorSqft
    ? `<div><dt>County sq ft</dt><dd>${esc(county.totalAssessorSqft.toLocaleString())} sq ft <small>${esc(county.aboveGradeSqft.toLocaleString())} above${county.basementSqft ? ` + ${esc(county.basementSqft.toLocaleString())} bsmt${county.finishedBasementSqft ? ` (${esc(county.finishedBasementSqft.toLocaleString())} fin)` : ''}` : ''}</small></dd></div>`
    : '';
  const extRow = county?.exteriorWall
    ? `<div><dt>Exterior</dt><dd>${esc(titleWord(county.exteriorWall))}${county.roofing ? ` <small>Roof: ${esc(titleWord(county.roofing))}</small>` : ''}</dd></div>`
    : '';
  const sewerRow = county?.sewer ? `<div><dt>Sewer</dt><dd>${esc(titleWord(county.sewer))}</dd></div>` : '';
  const condRow = county?.overallCondition
    ? `<div><dt>County condition</dt><dd>${esc(titleWord(county.overallCondition))}${county.effectiveYearBuilt ? ` <small>eff. yr ${esc(county.effectiveYearBuilt)}</small>` : ''}</dd></div>`
    : '';
  return `<p class="detail-links">${maps ? `<a class="source-link" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>` : ''}${assessor ? ` <a class="source-link" href="${esc(assessor)}" target="_blank" rel="noopener noreferrer">SLCo Assessor ↗</a>` : ''}${snap?.hazardPortal ? ` <a class="source-link" href="${esc(snap.hazardPortal)}" target="_blank" rel="noopener noreferrer">UGS hazards portal ↗</a>` : ''}</p>
    ${summaryGrid(l, e, county)}
    ${scoreBreakdownSection(l)}
    ${checksSection(l)}
    ${carrySection(l, county)}
    ${l.leverage?.reasons?.length ? `<section><h3>Negotiating leverage · ${esc(l.leverage.score)}</h3><ul>${l.leverage.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></section>` : ''}
    ${(l.priceHistory?.length ?? 0) > 1 ? `<section><h3>Price history · our observations</h3><p>${l.priceHistory.map((p) => `${new Date(p.at).toLocaleDateString()}: ${money(p.price)}`).map(esc).join(' → ')}</p></section>` : ''}
    ${l.remarks ? `<section><h3>The listing</h3><p class="remarks">${esc(l.remarks)}</p></section>` : ''}
    <details class="spec-drawer"><summary>Full county &amp; hazard record</summary>
      <dl class="measurements">
        <div><dt>Beds / baths</dt><dd>${esc(l.beds ?? '?')} / ${esc(l.baths ?? '?')}</dd></div>
        <div><dt>Listed size</dt><dd>${l.sqft ? `${l.sqft.toLocaleString()} sq ft` : '?'}</dd></div>
        ${countySqftRow}
        <div><dt>Price per sq ft</dt><dd>${l.ppsf ? `$${l.ppsf}` : '?'}</dd></div>
        <div><dt>Year built</dt><dd>${esc(l.yearBuilt ?? '?')}</dd></div>
        <div><dt>Lot</dt><dd>${l.lotSqft ? `${(l.lotSqft / 43560).toFixed(2)} acres` : '?'}</dd></div>
        <div><dt>Parking</dt><dd>${esc(l.parkingText ?? '?')}</dd></div>
        ${extRow}
        ${sewerRow}
        ${condRow}
        <div><dt>HOA</dt><dd>${l.hoaMonthly ? `${money(l.hoaMonthly)}/mo` : 'None listed'}</dd></div>
        <div><dt>Days listed</dt><dd>${esc(l.daysOnMarket ?? '?')}</dd></div>
        <div><dt>Elevation</dt><dd>${e.elevation?.value ? `${e.elevation.value.toLocaleString()} ft` : '?'}</dd></div>
        <div><dt>Nearest mapped fault</dt><dd>${e.fault?.error ? 'Lookup failed' : e.fault?.withinM ? `Within ${esc(e.fault.withinM)} m` : e.fault ? `None within ${esc(e.fault.beyondM)} m` : '?'}</dd></div>
        ${hazardRows(e.hazards)}
        ${trafficRow(e, county)}
        ${drives}
      </dl>
    </details>`;
}

// ---------- preferences and crawl requests (house-specific actions) ----------
function openSheet(html) {
  $('#sheet-content').innerHTML = html;
  $('#sheet').showModal();
}

let prefsBase = null;
function openPrefs() {
  const p = snap.profile;
  prefsBase = structuredClone({ weights: p.weights, gates: p.gates });
  const factors = p.learned?.factors ?? {};
  openSheet(`<div class="sheet-body"><p class="eyebrow">Ski houses</p><h2>Preferences</h2>
    <p class="fine-print">Weights are yours. The learned multiplier comes from your saves, passes, reason tags and this-or-that picks (${p.learned?.sample?.liked ?? 0} liked, ${p.learned?.sample?.passed ?? 0} passed, ${p.learned?.sample?.comparisons ?? 0} picks).</p>
    <h3>What matters</h3>
    ${Object.entries(p.weights).map(([k, w]) => `<div class="slider"><span>${esc(snap.components[k] ?? k)}</span><input type="range" min="0" max="40" value="${esc(w)}" data-weight="${esc(k)}"><span>${esc(w)} × ${esc(factors[k] ?? 1)}</span></div>`).join('')}
    <h3>Checks</h3>
    ${Object.entries(p.gates).map(([k, g]) => `<div class="slider"><span title="${esc(g.why)}">${esc(k)}</span><input type="number" value="${esc(g.value)}" data-gate="${esc(k)}"><select data-gate-mode="${esc(k)}"><option ${g.mode === 'hard' ? 'selected' : ''}>hard</option><option ${g.mode === 'soft' ? 'selected' : ''}>soft</option></select></div>`).join('')}
    ${(p.learned?.explain ?? []).length ? `<h3>What it has learned</h3><ul>${p.learned.explain.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${(p.lessons ?? []).length ? `<h3>Lessons from your notes</h3><ul>${p.lessons.map((x) => `<li>${esc(x.text ?? x)}</li>`).join('')}</ul>` : ''}
    <p class="fine-print">${esc(snap.status.unprocessedNotes)} feedback notes waiting for the agent. Scores update at the next daily sync.</p>
    <div class="row end"><button class="primary" id="prefs-save">Save preferences</button></div></div>`);
}

async function savePrefs(core) {
  const p = prefsBase;
  const weights = {};
  $$('#sheet [data-weight]').forEach((i) => { if (Number(i.value) !== p.weights[i.dataset.weight]) weights[i.dataset.weight] = Number(i.value); });
  const gates = {};
  $$('#sheet [data-gate]').forEach((i) => {
    const k = i.dataset.gate;
    const g = { value: Number(i.value), mode: $(`#sheet [data-gate-mode="${k}"]`).value };
    if (g.value !== p.gates[k].value || g.mode !== p.gates[k].mode) gates[k] = g;
  });
  if (!Object.keys(weights).length && !Object.keys(gates).length) { $('#sheet').close(); toast('No changes'); return; }
  await write(`${API}/profile`, { weights, gates });
  $('#sheet').close();
  toast('Preferences saved. Scores update at the next daily sync.');
  await core.load();
}

function openCrawl() {
  openSheet(`<form id="crawl-form" class="sheet-body"><p class="eyebrow">Next agent run</p><h2>Commission a crawl</h2>
    <p class="fine-print">The next run sweeps your saved searches, refreshes stale listings and handles this request first. It runs in your real Chrome on the PC.</p>
    <label for="crawl-note">What should it look for?</label><textarea id="crawl-note" rows="3" maxlength="1000" placeholder="e.g. add Holladay, or recheck the Creek Rd price"></textarea>
    <label for="crawl-zips">Extra ZIP codes · optional</label><input id="crawl-zips" placeholder="84117, 84047">
    <div class="row end"><button class="primary" id="crawl-submit" type="button">Queue it</button></div></form>`);
}

async function submitCrawl(core) {
  const zips = $('#crawl-zips').value.split(/[\s,]+/).filter(Boolean);
  await write(`${API}/crawl-request`, { note: $('#crawl-note').value, zips });
  $('#sheet').close();
  toast('Crawl queued. The next agent run picks it up.');
  await core.load();
}

let coreRef = null;
document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el || !coreRef || !el.closest('#sheet')) return;
  if (el.id === 'prefs-save') savePrefs(coreRef).catch((err) => toast(err.message));
  if (el.id === 'crawl-submit') submitCrawl(coreRef).catch((err) => toast(err.message));
});

const REASON_GROUPS = {
  pass: ['too-far', 'too-small', 'too-low', 'overpriced', 'dated', 'ugly', 'layout', 'busy-street', 'no-garage'],
  keep: ['great-location', 'love-space', 'good-value', 'views', 'lot-matters', 'age-fine'],
};

const adapter = {
  id: 'houses',
  title: 'Ski houses',
  caption: 'Salt Lake ski houses',
  noun: ['house', 'houses'],
  photoOpensListing: false,
  splitSwipeCard: true,
  swipeMaxPoints: 2,
  defaultLayout: (phone) => (phone ? 'swipe' : 'list'),
  defaultView: 'shortlist',
  views: [
    { id: 'shortlist', title: 'Shortlist', description: 'Active listings that pass your hard checks, best fit first. Tap a house for the full picture.' },
    { id: 'saved', title: 'Saved', description: 'Houses you saved.' },
    { id: 'watch', title: 'Watching', description: 'Houses to keep an eye on for price cuts.' },
    { id: 'new', title: 'New this week', description: 'First seen in the last seven days.' },
    { id: 'all', title: 'All listings', description: 'Everything tracked, including ruled out and passed.', group: 'more' },
    { id: 'passed', title: 'Passed', description: 'Houses you passed on. You can reset any decision.', group: 'more' },
    { id: 'excluded', title: 'Ruled out', description: 'Fails a hard check, or no longer listed.', group: 'more' },
  ],
  defaultSort: 'fit',
  sorts: [
    { id: 'fit', label: 'Best fit', explanation: 'Highest fit first. Fit blends your weights with what you have saved, passed and picked.' },
    { id: 'leverage', label: 'Most negotiable', explanation: 'Longest on market, price cuts and incentive language first.' },
    { id: 'price-asc', label: 'Price: low to high', explanation: 'Lowest asking price first.' },
    { id: 'price-desc', label: 'Price: high to low', explanation: 'Highest asking price first.' },
    { id: 'ppsf', label: 'Price per sq ft', explanation: 'Lowest price per square foot first.' },
    { id: 'drive', label: 'Shortest drive', explanation: 'Shortest average free-flow drive to Snowbird and Solitude first.' },
    { id: 'new', label: 'Newest', explanation: 'Most recently first seen first.' },
  ],
  filterBar: {
    html: '<div class="filter-bar"><label class="search"><span class="sr-only">Search</span><input id="search" type="search" placeholder="Search address or description…" aria-label="Search houses"></label></div>',
    bind(onChange) { $('#search').addEventListener('input', onChange); },
    reset() { $('#search').value = ''; },
  },
  actions: [
    { id: 'prefs', label: 'Preferences', run: (core) => { coreRef = core; openPrefs(); } },
    { id: 'crawl', label: 'Commission crawl', run: (core) => { coreRef = core; openCrawl(); } },
  ],

  async load() {
    snap = normalize(await request(`${API}/listings`));
    const s = snap.status;
    const g = snap.profile.gates ?? {};
    const fmt = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const check = (k, text) => (g[k] ? { text, mode: g[k].mode } : null);
    const checks = [
      check('maxPrice', `under ${short(g.maxPrice?.value)}`), check('minBeds', `${g.minBeds?.value}+ beds`), check('minFaultDistanceM', `fault > ${g.minFaultDistanceM?.value} m`),
      check('minSqft', `${g.minSqft?.value?.toLocaleString()}+ sq ft`), check('garage', 'garage'), check('minElevationFt', `${g.minElevationFt?.value?.toLocaleString()}+ ft`),
    ].filter(Boolean);
    return {
      items: snap.listings.map(toModel),
      token: snap.token,
      sidebar: [
        { title: 'Your checks', text: `Must: ${checks.filter((c) => c.mode === 'hard').map((c) => c.text).join(' · ') || 'none'}. Prefer: ${checks.filter((c) => c.mode !== 'hard').map((c) => c.text).join(' · ') || 'none'}.` },
        { title: 'Latest crawl', text: [s.lastRun ? fmt(s.lastRun.importedAt) : 'No crawl yet', s.pendingRequests.length ? `${s.pendingRequests.length} crawl queued` : null, snap.exportedAt ? `scores changed ${fmt(snap.exportedAt)}` : null].filter(Boolean).join(' · ') },
      ],
      footerHtml: 'Drive times assume no traffic. Parcel, CAMA and 2026 tax rates from Salt Lake County; elevation from USGS; faults, liquefaction and landslides from UGS/UGRC; flood zones from FEMA; wildfire zone from Utah FFSL. Check everything at the source.',
    };
  },

  filter(models, view) {
    const q = ($('#search')?.value ?? '').toLowerCase().trim();
    return models.filter((m) => inView(m, view) && (!q || `${m.raw.address} ${m.raw.remarks ?? ''} ${m.raw.enrichment?.county?.taxDistrict ?? ''} ${m.raw.enrichment?.county?.exteriorWall ?? ''}`.toLowerCase().includes(q)));
  },
  count: (models, view) => models.filter((m) => inView(m, view)).length,
  sort: (models, sort) => [...models].sort((a, b) => (SORTS[sort] ?? SORTS.fit)(a) - (SORTS[sort] ?? SORTS.fit)(b)),
  notice() {
    const last = snap?.status?.lastRun?.importedAt;
    const days = last ? (Date.now() - new Date(last).getTime()) / DAY : null;
    // Crawls run Mondays and Thursdays (or on request), so more than 5 days means a missed run.
    return days !== null && days > 5 ? `Listings last crawled ${Math.floor(days)} days ago. Is the PC on?` : '';
  },
  resultText: (rows) => `${rows.length} ${rows.length === 1 ? 'house' : 'houses'}`,
  deckEligible: (m) => !m.raw.missingSince && !m.raw.score.hardFail,
  photo,
  hydrate,
  imageCredit: (m) => (hasRoutes(m.raw) ? '<p class="image-credit">Photo 2 is the map: drive times without traffic or canyon closures. Solid line: Big Cottonwood to Solitude. Dashed: Little Cottonwood to Snowbird. Dotted: the airport.</p>' : ''),
  detailSections,
  afterDecisionNote: 'Scores catch up at the next daily sync.',
  reasons: null, // set after load (labels come from the snapshot)
  compareRows: [
    ['Price', (m) => money(m.raw.price)],
    ['2nd-home tax/yr', (m) => (m.raw.carry?.secondHomeTaxAtAsk ? `${money(m.raw.carry.secondHomeTaxAtAsk)} (${m.raw.carry.ratePct.toFixed(2)}%)` : '?')],
    ['Tax + HOA / mo', (m) => (m.raw.carry?.monthlyCarryAtAsk ? `${money(m.raw.carry.monthlyCarryAtAsk)}/mo` : '?')],
    ['Fit / leverage', (m) => `${m.raw.score.fit ?? '—'} / ${m.raw.leverage?.score ?? 0}`],
    ['Beds / baths', (m) => `${m.raw.beds ?? '?'} / ${m.raw.baths ?? '?'}`],
    ['Sq ft', (m) => m.raw.sqft?.toLocaleString() ?? '?'],
    ['$/sq ft', (m) => (m.raw.ppsf ? `$${m.raw.ppsf}` : '?')],
    ['Year built', (m) => m.raw.yearBuilt ?? '?'],
    ['Lot', (m) => (m.raw.lotSqft ? `${(m.raw.lotSqft / 43560).toFixed(2)} ac` : '?')],
    ['Drive to resorts', (m) => (m.raw.avgDrive ? `${Math.round(m.raw.avgDrive)} min avg` : '?')],
    ['Elevation', (m) => (m.raw.enrichment?.elevation?.value ? `${m.raw.enrichment.elevation.value.toLocaleString()} ft` : '?')],
    ['Days listed', (m) => m.raw.daysOnMarket ?? '?'],
    ['Pros', (m) => m.pros.map((x) => x.text).join('; ') || '—'],
    ['Cons', (m) => m.cons.map((x) => x.text).join('; ') || '—'],
  ],
  landmarks: () => (snap?.profile?.destinations ?? []).map((d) => ({ name: d.name, lat: d.lat, lng: d.lng })),
  pinLabels: [['price', 'Price', (m) => m.shortPrice], ['fit', 'Fit', (m) => m.score.value ?? '—'], ['drive', 'Drive', (m) => m.tileMeta || '?']],

  async decide(m, decision, { note = '', reasons = [], keepNote = '', direct = false } = {}) {
    const body = { id: m.id, decision: decision ?? 'clear', reasons, note, keepNote };
    const res = await (direct ? request(`${API}/decision`, body) : write(`${API}/decision`, body));
    m.raw.decision = res.state ?? null;
  },

  pairwise: {
    donePairs: () => snap?.comparisons?.pairs ?? [],
    count: () => snap?.comparisons?.count ?? 0,
    components: (m) => m.raw.score.evidence.map((e) => ({ key: e.key, value: e.value, weight: e.weight })),
    tags: { drive: 'Location', size: 'Space', value: 'Price', elevation: 'Elevation', age: 'Age', lot: 'Lot', garage: 'Garage' },
    async save(vote, isNew = false, direct = false) {
      await (direct ? request(`${API}/compare`, vote) : write(`${API}/compare`, vote));
      if (isNew) { snap.comparisons.count++; snap.comparisons.pairs.push([vote.a, vote.b]); }
    },
  },
};

// Reason labels come from the snapshot; set them once it has loaded.
const load = adapter.load;
adapter.load = async () => {
  const d = await load();
  adapter.reasons = snap.reasons ? { labels: snap.reasons, ...REASON_GROUPS } : null;
  return d;
};

export default adapter;
