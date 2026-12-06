// Ski-house adapter: loads the encrypted house snapshot plus live decisions from Redis and
// maps each listing to a card model. Preferences, crawl requests and this-or-that learning
// are house-specific; the layout and review workflow come from the shared core.
import { $, $$, esc, write, request, toast, loadLeaflet, addBasemap } from './util.js';

const API = '/fieldnotes/houses/api';
const img = (u) => `/fieldnotes/houses/img?u=${encodeURIComponent(u)}`;
const money = (n) => (Number.isFinite(n) ? `$${Math.round(n).toLocaleString()}` : '—');
const short = (n) => (Number.isFinite(n) ? `$${Math.round(n / 1000)}k` : '—');
// County CAMA codes are terse ("ALUMNM-VINYL", "ASPHALT-SHNG"); spell the known ones out.
const COUNTY_WORDS = { 'ALUMNM-VINYL': 'Aluminum/vinyl', 'ASPHALT-SHNG': 'Asphalt shingle', 'TAR-GRAVEL': 'Tar & gravel', 'WOOD-SHINGLE': 'Wood shingle', 'CUL-DE-SAC': 'Cul-de-sac' };
const titleWord = (s) => COUNTY_WORDS[String(s ?? '').toUpperCase()] ?? String(s ?? '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/-/g, ' ');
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

// Redfin abbreviates some city names ("Cottonwd Hts"). The county parcel city is the clean,
// correct name (and the right one when the mailing city differs); fall back to a fix-up table.
const CITY_FIX = { 'Cottonwd Hts': 'Cottonwood Heights', 'Cottonwood Hts': 'Cottonwood Heights', Slc: 'Salt Lake City', 'S Salt Lake': 'South Salt Lake', 'So Salt Lake': 'South Salt Lake', 'W Jordan': 'West Jordan', 'S Jordan': 'South Jordan', 'W Valley City': 'West Valley City' };
function cityName(l) {
  const parcel = validCounty(l)?.parcelCity;
  if (parcel && !/^unincorporated/i.test(parcel)) return parcel;
  const raw = String(l.city ?? String(l.address ?? '').split(',')[1] ?? '').trim();
  return (CITY_FIX[raw] ?? titleWord(raw)) || 'Salt Lake';
}

/** The walk that counts: the best arterial-free store, else the nearest one. */
function groceryWalk(l) {
  const g = l.enrichment?.grocery;
  if (!g) return null;
  const clean = !!(g.walkableNoArterial && g.bestClean);
  const s = clean ? g.bestClean : g.nearest;
  if (!s || !Number.isFinite(s.walkMin)) return null;
  return { clean, name: s.name, min: s.walkMin, miles: s.miles, address: s.address, crosses: s.crossesArterial, roads: s.crossedRoads ?? [], nearest: g.nearest };
}
function shortStore(name) {
  const s = String(name ?? '').trim();
  if (/^dan'?s\b/i.test(s)) return "Dan's";
  if (/^smith'?s\b/i.test(s)) return "Smith's";
  if (/^whole\s+foods/i.test(s)) return 'Whole Foods';
  if (/^trader\s+joe/i.test(s)) return "Trader Joe's";
  if (/^macey'?s\b/i.test(s)) return "Macey's";
  if (/^harmons\b/i.test(s)) return 'Harmons';
  if (/^sprouts\b/i.test(s)) return 'Sprouts';
  if (/^fresh\s+market/i.test(s)) return 'Fresh Mkt';
  return s.split(/\s+/)[0] || 'Grocery';
}
const groceryLabel = (g) => (g.clean ? 'no arterials' : g.crosses === true ? 'via arterial' : 'grocery');

const GATE_LABELS = {
  maxPrice: 'Budget',
  minBeds: 'Bedrooms',
  minSqft: 'Size floor',
  garage: 'Garage',
  minElevationFt: 'Elevation floor',
  minFaultDistanceM: 'Fault distance',
  traffic: 'Busy road',
  liquefaction: 'Liquefaction',
  rupture: 'Rupture zone',
  landslide: 'Landslide',
  debrisFlow: 'Debris flow',
  flood: 'Flood zone',
  wildfire: 'Wildfire',
  refurb: 'Sold as-is',
};

/** Short flags worth seeing on a card: hard fails, mapped hazards, busy roads, soft deductions. */
function flagList(l, county) {
  const flags = [];
  const checks = l.checks ?? [];
  const has = (k) => checks.find((c) => c.key === k && !c.done && c.level === 'look');
  for (const g of l.score.gates ?? []) if (g.mode === 'hard' && g.status === 'fail') flags.push(`Fails ${GATE_LABELS[g.key] ?? g.key}`);
  if (l.missingSince) flags.push('Not in the last sweep');
  if (has('landslide')) flags.push('Mapped landslide');
  if (has('debrisFlow')) flags.push('Debris-flow path');
  if (has('rupture')) flags.push('Fault-rupture zone');
  if (has('flood')) flags.push('FEMA flood zone');
  if (has('liquefaction')) flags.push('High liquefaction');
  if (has('wildfire')) flags.push('Wildfire zone');
  if (has('traffic')) {
    const road = l.enrichment?.traffic?.roads?.[0];
    flags.push(road ? `${road.withinM <= 45 ? 'Fronts' : 'Near'} ${road.name}` : 'Busy road nearby');
  }
  const soft = (k) => (l.score.gates ?? []).some((g) => g.key === k && g.status === 'fail');
  if (soft('garage')) flags.push('No garage');
  if (soft('refurb')) flags.push('Sold as-is');
  if (has('sewerSystem')) flags.push('Non-public sewer');
  if (has('secondHomeTax')) flags.push(`Uninc. SLCo ${l.carry?.ratePct ? `${l.carry.ratePct.toFixed(2)}%` : 'tax'}`);
  if (Number.isFinite(l.sqft) && Number.isFinite(county?.totalAssessorSqft) && (l.sqft - county.totalAssessorSqft) >= 500) {
    flags.push(`+${(l.sqft - county.totalAssessorSqft).toLocaleString()} sq ft vs county`);
  }
  // Surface priority inspection items (polybutylene pipes, aluminum wiring, pre-1976 brick, sewer scope)
  // when space remains so cards don't hide actionable checks behind click-in.
  if (has('polybutylene')) flags.push('Check polybutylene pipes');
  if (has('aluminum')) flags.push('Check aluminum wiring');
  if (has('masonry')) flags.push('Check pre-1976 brick');
  if (has('knob')) flags.push('Check knob-and-tube wiring');
  if (has('kitec')) flags.push('Check Kitec pipes');
  if (!flags.length && has('sewer')) flags.push('Scope older sewer line');
  return [...new Set(flags)];
}

function toModel(l) {
  const street = String(l.address ?? l.id).split(',')[0].trim();
  const zip = l.zip ?? String(l.address ?? '').split(' ').pop();
  const p = l.points ?? { pros: [], cons: [], deal: null };
  const d = l.decision;
  const cut = priceCut(l);
  const county = validCounty(l);
  const unfin = unfinishedSqft(county);
  const el = l.enrichment?.elevation?.value;
  const f = l.financing;
  const gro = groceryWalk(l);
  const city = cityName(l);
  const uninc = !!l.carry?.unincorporated;
  const acres = l.lotSqft ? `${(l.lotSqft / 43560).toFixed(2)} ac` : null;
  const built = [l.yearBuilt, county?.exteriorWall ? titleWord(county.exteriorWall).toLowerCase() : null].filter(Boolean).join(' ');
  const facts = [`${l.beds ?? '?'} bd`, `${l.baths ?? '?'} ba`, built || null, acres].filter(Boolean).join(' · ');
  const flags = flagList(l, county);
  const caution = flags.length ? flags.slice(0, 3).join(' · ') : null;
  const usableSf = Number.isFinite(l.effectiveSqft) ? l.effectiveSqft : l.sqft;
  const metrics = [
    { v: l.avgDrive ? `${Math.round(l.avgDrive)} min` : '—', k: 'ski avg' },
    { v: el ? `${el.toLocaleString()} ft` : '—', k: 'elevation' },
    { v: usableSf ? `${usableSf.toLocaleString()} eff` : '—', k: !county ? 'listed sf' : unfin >= 200 ? `${unfin.toLocaleString()} unfin` : 'usable sf' },
    gro ? { v: `${gro.min}m ${shortStore(gro.name)}`, k: groceryLabel(gro), on: gro.clean, off: gro.crosses === true } : { v: '—', k: 'grocery' },
  ];
  return {
    id: l.id,
    title: street,
    eyebrow: [city, zip, uninc ? 'Unincorporated SLCo' : null].filter(Boolean).join(' · '),
    kicker: city,
    tag: null,
    swipeKicker: city,
    swipeTag: null,
    priceHtml: `<span class="usd-price">${money(l.price)}</span>${cut ? `<small class="native-price">↓ ${short(cut)} since first seen</small>` : ''}`,
    priceAside: f ? `<span><b>${esc(money(f.financedMonthly))}</b>/mo financed</span><span>${esc(money(f.cashAllInMonthly))}/mo cash</span>` : '',
    shortPrice: short(l.price),
    swipePriceNote: f ? `${money(f.financedMonthly)}/mo financed` : null,
    swipeHideBadge: true,
    facts,
    detailSub: [`${l.beds ?? '?'} bd`, `${l.baths ?? '?'} ba`, l.sqft ? `${l.sqft.toLocaleString()} sq ft` : null, l.yearBuilt ? `built ${l.yearBuilt}` : null, acres ? `${acres} lot` : null].filter(Boolean)
      .map((x) => x.replace(/ /g, ' ')).join(' · '), // wrap between facts, never inside one
    detailPriceNote: [l.ppsf ? `$${l.ppsf}/sf` : null, f ? `${money(f.financedMonthly)}/mo fin · ${money(f.cashAllInMonthly)}/mo cash` : null].filter(Boolean).join(' · '),
    metrics,
    editorial: null,
    pros: p.pros ?? [],
    cons: p.cons ?? [],
    caution,
    swipeCaution: flags.length ? flags.slice(0, 2).join(' · ') : null,
    badge: p.deal,
    score: { value: l.score.fit, qualified: (l.score.fit ?? 0) >= 70 && !l.score.hardFail, caption: 'Fit' },
    status: d?.decision ?? null,
    note: d?.note ?? '',
    reasons: d?.reasons ?? [],
    link: safeUrl(l.url) ? { url: safeUrl(l.url), label: 'Open on Redfin' } : null,
    source: 'Redfin',
    photoCount: (l.photos ?? []).length + (hasRoutes(l) ? 1 : 0), // + the location slide
    coords: Number.isFinite(l.lat) && Number.isFinite(l.lng) ? { lat: l.lat, lng: l.lng } : null,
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

// ---------- the decision dossier ----------
// Right column: identity, fit, price, the weighted score table, things to check, the listing.
// Left column (under the photos): monthly cost (cash vs financed), location & hazards, county record.

const ext = (href, label) => (href ? `<a class="source-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>` : '');
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;

function checksSection(l) {
  const all = l.checks ?? [];
  const every = snap?.everyHouse ?? [];
  if (!all.length && !every.length) return '';
  const look = all.filter((c) => c.level === 'look' && !c.done);
  const rest = all.filter((c) => !(c.level === 'look' && !c.done));
  const item = (c) => `<li class="check ${c.done ? 'done' : c.level === 'look' ? 'look' : 'note'}"><b>${c.done ? '✓ ' : ''}${esc(c.title)}</b><span>${esc(c.detail)}</span></li>`;
  const count = rest.length + every.length;
  return `<section class="checks late"><h3>Worth checking${look.length ? ` · ${look.length}` : ''}</h3>
    ${look.length ? `<ul class="check-list">${look.map(item).join('')}</ul>` : '<p class="check-none">No priority checks flagged.</p>'}
    ${count ? `<details class="check-more"><summary>${count} more to know</summary>
      ${rest.length ? `<ul class="check-list">${rest.map(item).join('')}</ul>` : ''}
      ${every.length ? `<h4>Every Salt Lake house</h4><ul class="check-list">${every.map((c) => item({ ...c, level: 'note' })).join('')}</ul>` : ''}
    </details>` : ''}
    <p class="check-src">From county records, build year, listing text and public maps. Things to know, not a verdict; none of it changes the fit score.</p></section>`;
}

const COMPONENT_SHORT = { drive: 'Ski drive', size: 'Usable space', elevation: 'Elevation', financing: 'Monthly cost', readiness: 'Build readiness', grocery: 'Grocery walk' };

/** The number a person decides on for each score component, plus one line of context. */
function headline(key, l, county) {
  const e = l.enrichment ?? {};
  const f = l.financing;
  if (key === 'drive') {
    return { v: l.avgDrive ? `${Math.round(l.avgDrive)} min avg` : null, sub: Object.entries(e.drive ?? {}).map(([k, v]) => `${v.minutes} ${k}`).join(' · ') };
  }
  if (key === 'size') {
    const unfin = unfinishedSqft(county);
    const fin = county?.finishedAssessorSqft;
    return {
      v: l.effectiveSqft ? `${l.effectiveSqft.toLocaleString()} usable` : l.sqft ? `${l.sqft.toLocaleString()} sq ft` : null,
      sub: fin && unfin >= 50 ? `${fin.toLocaleString()} fin + ${unfin.toLocaleString()} unfin × 0.6` : l.sqft ? `${l.sqft.toLocaleString()} sq ft finished` : '',
    };
  }
  if (key === 'elevation') {
    const el = e.elevation?.value;
    const floor = snap?.profile?.gates?.minElevationFt?.value;
    return { v: el ? `${el.toLocaleString()} ft` : null, sub: el && floor ? (el >= floor ? `${(el - floor).toLocaleString()} ft over the ${floor.toLocaleString()} floor` : `${(floor - el).toLocaleString()} ft under the floor`) : '' };
  }
  if (key === 'financing') {
    return { v: f ? `${money(f.financedMonthly)}/mo` : null, sub: f ? `financed · ${money(f.cashAllInMonthly)}/mo cash` : '' };
  }
  if (key === 'readiness') {
    return {
      v: county?.overallCondition ? `${titleWord(county.overallCondition)}${county.effectiveYearBuilt ? ` · eff. ${county.effectiveYearBuilt}` : ''}` : null,
      sub: [county?.overallGrade ? `${titleWord(county.overallGrade).toLowerCase()} grade` : null, l.yearBuilt ? `built ${l.yearBuilt}` : null].filter(Boolean).join(' · '),
    };
  }
  if (key === 'grocery') {
    const g = groceryWalk(l);
    return {
      v: g ? `${g.min} min walk` : null,
      sub: g ? (g.clean ? `${g.name} · no arterials` : g.crosses === true ? `${g.name} · crosses ${g.roads[0] ?? 'an arterial'}` : g.name) : '',
    };
  }
  return { v: null, sub: '' };
}

function scoreBreakdownSection(l) {
  const s = l.score ?? {};
  const county = validCounty(l);
  const ev = [...(s.evidence ?? [])].sort((a, b) => (b.maxPoints ?? b.weight ?? 0) - (a.maxPoints ?? a.weight ?? 0));
  const top = Math.max(...ev.map((c) => c.maxPoints ?? c.weight ?? 0), 1);
  const penalty = Number.isFinite(s.softPenalty) ? s.softPenalty : (s.softFails ?? 0) * 8;
  const rows = ev.map((c) => {
    const missing = c.value === null || c.value === undefined;
    const max = c.maxPoints ?? c.weight ?? 0;
    const h = headline(c.key, l, county);
    const label = COMPONENT_SHORT[c.key] ?? String(c.label ?? c.key).replace(/\s*\(.*\)$/, '');
    const pts = Number.isFinite(c.points) ? c.points.toFixed(1) : '—';
    return `<div class="score-row${missing ? ' missing' : ''}">
      <div class="sr-what"><span class="sr-k">${esc(label)}</span><span class="sr-line"><b class="sr-v">${esc(missing ? 'No data' : h.v ?? `${c.value}/100`)}</b>${missing ? '<small class="sr-sub">scored neutral</small>' : h.sub ? `<small class="sr-sub">${esc(h.sub)}</small>` : ''}</span></div>
      <div class="sr-bar" aria-hidden="true"><span class="track" data-w="${esc((max / top * 100).toFixed(1))}"><span class="fill" data-w="${esc(missing ? 50 : c.value)}"></span></span></div>
      <b class="sr-pts">${esc(pts)}<small>/${esc(Math.round(max))}</small></b>
    </div>`;
  }).join('');
  const gates = s.gates ?? [];
  const gateItem = (g) => {
    const label = GATE_LABELS[g.key] ?? g.key;
    if (g.status === 'pass') return `<li class="pass"><i>✓</i>${esc(label)}</li>`;
    if (g.status === 'unknown') return `<li class="unknown"><i>?</i>${esc(label)} unchecked</li>`;
    const mark = g.mode === 'hard' ? '✕' : `−${g.penalty ?? 8}`;
    return `<li class="fail ${esc(g.mode)}" title="${esc(g.detail ?? '')}"><i>${esc(mark)}</i>${esc(label)}${g.mode === 'hard' ? ' · ruled out' : ''}</li>`;
  };
  const sortedGates = [...gates].sort((a, b) => (a.status === 'pass') - (b.status === 'pass'));
  const math = (s.evidence ?? []).filter((c) => c.fact);
  return `<section class="assessment" tabindex="-1">
    <div class="score-head"><h3>Why it scores ${esc(s.fit ?? '—')}</h3><p class="score-eq">${Number.isFinite(s.base) ? `<b>${esc(s.base.toFixed(1))}</b> of 100 pts${penalty ? ` − ${esc(penalty)} deductions` : ''}` : `${esc(s.coverage ?? 0)}% evidence`}</p></div>
    <div class="score-cols" aria-hidden="true"><span>Factor</span><span>Weight → earned</span><span>Pts</span></div>
    <div class="score-list">${rows}</div>
    ${gates.length ? `<ul class="gate-line" aria-label="Checks">${sortedGates.map(gateItem).join('')}</ul>` : ''}
    ${math.length || s.formulaSummary ? `<details class="score-math"><summary>Show the math</summary><ol>${math.map((c) => `<li><b>${esc(COMPONENT_SHORT[c.key] ?? c.label)}</b> ${esc(c.fact)}</li>`).join('')}</ol>${s.formulaSummary ? `<p>${esc(s.formulaSummary)}</p>` : ''}</details>` : ''}
  </section>`;
}

let carryMode = 'financed';

function taxRows(l) {
  const c = l.carry;
  if (!c) return '';
  const rate = Number.isFinite(c.ratePct) ? `${c.ratePct.toFixed(2)}%` : null;
  const where = c.unincorporated ? 'Unincorporated SLCo' : c.jurisdiction ?? '';
  return `<h4>Second-home property tax</h4><dl class="mini-rows">
    ${c.taxDistrict ? `<div><dt>District ${esc(c.taxDistrict)}${where ? ` <small>${esc(where)}</small>` : ''}</dt><dd>${esc(rate ?? '?')}</dd></div>` : ''}
    ${c.secondHomeTaxAtAsk != null ? `<div><dt>At asking price</dt><dd>${esc(money(c.secondHomeTaxAtAsk))}/yr</dd></div>` : ''}
    ${c.secondHomeTaxAtAssessed != null ? `<div><dt>At ${esc(c.year ?? 2026)} county value <small>${esc(money(c.assessedMarketValue))}</small></dt><dd>${esc(money(c.secondHomeTaxAtAssessed))}/yr</dd></div>` : ''}
    ${c.primaryTaxAtAssessed != null ? `<div><dt>Seller's primary-home bill</dt><dd>~${esc(money(c.primaryTaxAtAssessed))}/yr</dd></div>` : ''}
  </dl>
  <p class="panel-note">2nd homes pay 100% taxable (no 45% primary exemption) · ${esc(c.year ?? 2026)} certified SLCo rate.</p>`;
}

function carryPanel(l) {
  const f = l.financing;
  if (!f) return l.carry ? `<section class="panel carry-panel"><div class="panel-head"><h3>Monthly cost</h3></div>${taxRows(l)}</section>` : '';
  const hoa = f.hoaMonthly ?? 0;
  const hoaLabel = `HOA${!f.hoaReported ? ' <small>none reported</small>' : ''}`;
  const parts = {
    financed: [['Principal & interest', f.piMonthly, 'c1'], ['Property tax', f.taxMonthly, 'c2'], ['Insurance', f.insMonthly, 'c3'], [hoaLabel, hoa, 'c4']],
    cash: [['Property tax', f.taxMonthly, 'c2'], ['Insurance', f.insMonthly, 'c3'], [hoaLabel, hoa, 'c4']],
  };
  const total = { financed: f.financedMonthly, cash: f.cashAllInMonthly };
  const view = (mode) => {
    const rows = parts[mode];
    const sum = rows.reduce((a, [, v]) => a + (v || 0), 0) || 1;
    const bar = rows.filter(([, v]) => v > 0).map(([, v, cls]) => `<span class="carry-seg ${cls}" data-w="${(v / sum * 100).toFixed(2)}"></span>`).join('');
    const list = rows.map(([k, v, cls]) => `<div><dt><i class="sw ${cls}"></i>${k}</dt><dd>${esc(money(v))}</dd></div>`).join('');
    const cap = mode === 'financed'
      ? `${pct(f.downPct)} down · ${pct(f.rateAnnual, 1)} fixed · ${f.years} yr`
      : 'Paid in full · tax, insurance, HOA';
    const foot = mode === 'financed'
      ? `<div><dt>Down payment</dt><dd>${esc(money(f.downPayment))}</dd></div><div><dt>Loan</dt><dd>${esc(money(f.loan))}</dd></div>`
      : `<div><dt>Cash at close</dt><dd>${esc(money(l.price))}</dd></div><div><dt>Fixed (tax + HOA)</dt><dd>${esc(money(f.cashFixedMonthly))}/mo</dd></div>`;
    return `<div class="carry-view" data-carry-view="${mode}"${mode === carryMode ? '' : ' hidden'}>
      <p class="carry-big"><b>${esc(money(total[mode]))}</b><span>/mo</span><small>${esc(cap)}</small></p>
      <div class="carry-stack" aria-hidden="true">${bar}</div>
      <dl class="carry-rows">${list}</dl>
      <dl class="carry-foot">${foot}</dl></div>`;
  };
  return `<section class="panel carry-panel"><div class="panel-head"><h3>Monthly cost</h3>
    <div class="seg-toggle" role="group" aria-label="Ownership">${['financed', 'cash'].map((k) => `<button type="button" data-carry-mode="${k}" aria-pressed="${k === carryMode}">${k === 'financed' ? 'Financed' : 'Cash'}</button>`).join('')}</div></div>
    ${view('financed')}${view('cash')}
    <p class="carry-delta">Cash saves <b>${esc(money(f.financedMonthly - f.cashAllInMonthly))}/mo</b> and ties up <b>${esc(money(f.loan))}</b> more at close.${f.taxRateKnown === false ? ' Tax rate estimated.' : ''}</p>
    ${taxRows(l)}
  </section>`;
}

function riskCells(l, county) {
  const e = l.enrichment ?? {};
  const h = e.hazards && !e.hazards.error ? e.hazards : null;
  const failed = (k) => (l.score.gates ?? []).some((g) => g.key === k && g.status === 'fail');
  const cells = [];
  const cell = (k, v, sub = '', flag = false) => cells.push(`<div class="risk${flag ? ' flag' : ''}"><span>${esc(k)}</span><b>${esc(v)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`);
  const f = e.fault;
  cell('Nearest fault', f?.error ? 'Lookup failed' : f?.withinM ? `${f.withinM.toLocaleString()} m` : f ? `> ${(f.beyondM ?? 0).toLocaleString()} m` : '?', f?.zone ? f.zone.replace(/ fault zone$/i, '') : '', failed('minFaultDistanceM'));
  if (h) {
    cell('Rupture zone', h.ruptureZone === true ? 'Inside' : h.ruptureZone === false ? 'Outside' : '?', '', h.ruptureZone === true);
    const fl = h.flood;
    const level = fl?.sfha ? 'high risk' : /0\.2/.test(fl?.subtype ?? '') ? 'moderate' : /minimal/i.test(fl?.subtype ?? '') ? 'minimal' : '';
    cell('FEMA flood', fl?.zone ? `Zone ${fl.zone}` : fl ? 'Not mapped' : '?', level, !!fl?.sfha);
    const liq = { 'very-low': 'Very low', low: 'Low', moderate: 'Moderate', high: 'High', none: 'Not mapped' }[h.liquefaction?.level] ?? h.liquefaction?.raw ?? '?';
    cell('Liquefaction', liq, h.liquefaction?.studyRequired ? 'study required' : '', h.liquefaction?.level === 'high');
    const slide = h.landslide?.inside ? 'Inside slide' : h.debrisFlow?.near ? `Debris ≤${h.debrisFlow.withinM ?? 50} m` : h.landslide || h.debrisFlow ? 'None mapped' : '?';
    cell('Landslide / debris', slide, '', !!(h.landslide?.inside || h.debrisFlow?.near));
    cell('Wildfire zone', { inside: 'Inside', near: 'Within 250 m', outside: 'Outside' }[h.wildfire] ?? '?', '', h.wildfire === 'inside');
    if (Number.isFinite(h.shakingG)) cell('Quake shaking', `${h.shakingG} g`, 'peak ground accel.');
  }
  const top = e.traffic && !e.traffic.error && Array.isArray(e.traffic.roads) ? e.traffic.roads[0] : null;
  const busy = (l.checks ?? []).some((c) => c.key === 'traffic' && c.level === 'look' && !c.done);
  cell('Street traffic', top ? top.name : county?.traffic ? titleWord(county.traffic) : 'Quiet', top ? [top.aadt ? `${top.aadt.toLocaleString()}/day` : null, `≤${top.withinM} m`].filter(Boolean).join(' · ') : 'no major road ≤85 m', busy);
  if (county?.sewer) cell('Sewer', titleWord(county.sewer), '', !/public/i.test(county.sewer));
  return cells.join('');
}

function locationPanel(l, county) {
  const e = l.enrichment ?? {};
  const routes = e.routes ?? {};
  const far = ['SLC airport', 'Downtown'].filter((k) => routes[k]?.minutes)
    .map((k) => `<div class="place"><span>${esc(k)}</span><b>${esc(routes[k].minutes)} min</b>${routes[k].miles ? `<small>${esc(routes[k].miles)} mi</small>` : ''}</div>`).join('');
  const maps = l.lat ? `https://www.google.com/maps?q=${l.lat},${l.lng}` : null;
  const assessor = safeUrl(county?.assessorUrl);
  return `<section class="panel place-panel"><div class="panel-head"><h3>Hazards &amp; access</h3><p class="panel-links">${ext(maps, 'Maps')}${ext(assessor, 'Assessor')}${ext(snap?.hazardPortal, 'UGS hazards')}</p></div>
    ${far ? `<div class="place-row">${far}</div>` : ''}
    <div class="risk-grid">${riskCells(l, county)}</div></section>`;
}

function recordPanel(l, county) {
  if (!county) return '';
  const row = (k, v, sub = '') => (v || v === 0 ? `<div><dt>${esc(k)}</dt><dd>${esc(v)}${sub ? ` <small>${esc(sub)}</small>` : ''}</dd></div>` : '');
  const sf = (n) => (Number.isFinite(n) ? `${n.toLocaleString()} sf` : null);
  return `<section class="panel record-panel"><div class="panel-head"><h3>County record</h3><p class="panel-links">${ext(safeUrl(county.assessorUrl), 'SLCo Assessor')}</p></div>
    <dl class="mini-rows two">
      ${row('Exterior', county.exteriorWall ? titleWord(county.exteriorWall) : null, county.roofing ? `roof ${titleWord(county.roofing).toLowerCase()}` : '')}
      ${row('Condition', county.overallCondition ? titleWord(county.overallCondition) : null, county.overallGrade ? `${titleWord(county.overallGrade).toLowerCase()} grade` : '')}
      ${row('Above grade', sf(county.aboveGradeSqft), county.stories ? `${county.stories} story` : '')}
      ${row('Basement', sf(county.basementSqft), Number.isFinite(county.finishedBasementSqft) ? `${county.finishedBasementSqft.toLocaleString()} fin` : '')}
      ${row('Garage', sf(county.garageSqft), l.garageSpaces ? `${l.garageSpaces} spaces` : '')}
      ${row('Lot', county.acres ? `${county.acres} ac` : l.lotSqft ? `${(l.lotSqft / 43560).toFixed(2)} ac` : null, [county.lotLocation, county.topography].filter(Boolean).map((x) => titleWord(x).toLowerCase()).join(', '))}
      ${row('Built', county.yearBuilt ?? l.yearBuilt, county.effectiveYearBuilt ? `eff. ${county.effectiveYearBuilt}` : '')}
      ${row('County value', county.marketValue ? money(county.marketValue) : null, county.taxYear ? String(county.taxYear) : '')}
    </dl></section>`;
}

function detailMeta(m) {
  const l = m.raw;
  return [
    Number.isFinite(l.daysOnMarket) ? `${l.daysOnMarket} days listed` : null,
    priceCut(l) ? `cut ${short(priceCut(l))}` : null,
    l.leverage?.score ? `leverage ${l.leverage.score}` : null,
    `${l.score.coverage ?? 0}% evidence`,
  ].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join('');
}

function detailAside(m) {
  const l = m.raw;
  const county = validCounty(l);
  return `${carryPanel(l)}${locationPanel(l, county)}${recordPanel(l, county)}`;
}

function detailSections(m) {
  const l = m.raw;
  return `${scoreBreakdownSection(l)}
    ${checksSection(l)}
    ${l.leverage?.reasons?.length ? `<section class="late"><h3>Negotiating leverage · ${esc(l.leverage.score)}</h3><ul>${l.leverage.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></section>` : ''}
    ${(l.priceHistory?.length ?? 0) > 1 ? `<section class="late"><h3>Price history · our observations</h3><p>${l.priceHistory.map((p) => `${new Date(p.at).toLocaleDateString()}: ${money(p.price)}`).map(esc).join(' → ')}</p></section>` : ''}
    ${l.remarks ? `<details class="spec-drawer late"><summary>Listing remarks</summary><p class="remarks">${esc(l.remarks)}</p></details>` : ''}`;
}

// Cash vs financed toggle inside the details dialog; the choice sticks for the session.
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-carry-mode]');
  if (!b) return;
  carryMode = b.dataset.carryMode;
  const panel = b.closest('.carry-panel');
  panel.querySelectorAll('[data-carry-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  panel.querySelectorAll('[data-carry-view]').forEach((v) => { v.hidden = v.dataset.carryView !== carryMode; });
});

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
  swipeMaxPoints: 0, // the metric strip carries what the pros used to repeat
  cardMaxPoints: 0,
  cardScoreTop: true,
  detailGlance: false,
  detailMeta,
  detailAside,
  defaultLayout: (phone) => (phone ? 'swipe' : 'list'),
  defaultView: 'shortlist',
  views: [
    { id: 'shortlist', title: 'Shortlist', short: 'Shortlist', description: 'Active listings that pass your hard checks, best fit first. Tap a house for the full picture.' },
    { id: 'saved', title: 'Saved', description: 'Houses you saved.' },
    { id: 'watch', title: 'Watching', short: 'Watching', description: 'Houses to keep an eye on for price cuts.' },
    { id: 'new', title: 'New this week', short: 'New', description: 'First seen in the last seven days.' },
    { id: 'all', title: 'All listings', description: 'Everything tracked, including ruled out and passed.', group: 'more' },
    { id: 'passed', title: 'Passed', description: 'Houses you passed on. You can reset any decision.', group: 'more' },
    { id: 'excluded', title: 'Ruled out', description: 'Fails a hard check, or no longer listed.', group: 'more' },
  ],
  defaultSort: 'fit',
  sorts: [
    { id: 'fit', label: 'Best fit', explanation: 'Pool-invariant 6-factor ski-house fit: drive, usable space, elevation, monthly carry, county readiness, arterial-free grocery.' },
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
      check('maxPrice', `≤${short(g.maxPrice?.value)}`), check('minBeds', `${g.minBeds?.value}+ beds`), check('minFaultDistanceM', `fault >${g.minFaultDistanceM?.value}m`),
      check('garage', 'garage'),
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
  imageCredit: () => '',
  detailSections,
  afterDecisionNote: 'Scores catch up at the next daily sync.',
  reasons: null, // set after load (labels come from the snapshot)
  compareRows: [
    ['Price', (m) => money(m.raw.price)],
    ['Financed / mo', (m) => (m.raw.financing ? `${money(m.raw.financing.financedMonthly)}/mo` : '?')],
    ['Cash all-in / mo', (m) => (m.raw.financing ? `${money(m.raw.financing.cashAllInMonthly)}/mo` : '?')],
    ['Grocery walk', (m) => { const g = groceryWalk(m.raw); return g ? `${g.min} min · ${g.name}${g.clean ? ' · arterial-free' : ''}` : '?'; }],
    ['Usable sq ft', (m) => (m.raw.effectiveSqft ? m.raw.effectiveSqft.toLocaleString() : '?')],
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
    ['Flags', (m) => m.caution ?? '—'],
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
