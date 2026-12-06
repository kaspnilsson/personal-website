// Fieldnotes: one private app for every collection (clothing, ski houses, ...).
// The core owns the layout and the review workflow: views, cards, details, compare,
// save / watch / pass with notes and reasons, the swipe deck, this-or-that and the map.
// A collection adapter (clothing.js, houses.js) loads its data and maps each record to
// a card model; it never renders its own app.
import { $, $$, esc, toast, setToken, store } from './util.js';
import { initDeck } from './deck.js';
import { initMap } from './map.js';
import clothing from './clothing.js';
import houses from './houses.js';

const ADAPTERS = { clothing, houses };
const COLLECTIONS = [
  { id: 'clothing', label: 'Clothing', href: '/fieldnotes' },
  { id: 'houses', label: 'Houses', href: '/fieldnotes/houses' },
];
const adapter = ADAPTERS[document.body.dataset.collection] ?? clothing;
const LABELS = { save: 'Saved', watch: 'Watching', pass: 'Passed' };
const PAGE = 48;
const KEY = (k) => `fieldnotes.${adapter.id}.${k}`;
const isPhone = () => matchMedia('(max-width: 750px)').matches;

const savedSort = store.get(KEY('sort')) ?? (() => { try { return adapter.legacySortKey ? localStorage.getItem(adapter.legacySortKey) : null; } catch { return null; } })();
const state = {
  data: null,
  items: [],
  view: adapter.defaultView,
  sort: adapter.sorts.some((s) => s.id === savedSort) ? savedSort : adapter.defaultSort,
  selected: new Set(),
  activeId: null,
  visible: PAGE,
  saving: false,
};
let deepLinkChecked = false;
function readItemParam() {
  const q = new URLSearchParams(location.search).get('item');
  if (q) return q;
  if (location.hash.startsWith('#item=')) {
    try { return decodeURIComponent(location.hash.slice(6)); } catch { return location.hash.slice(6); }
  }
  return null;
}
function syncItemUrl(id) {
  try {
    const u = new URL(location.href);
    if (id) u.searchParams.set('item', id);
    else u.searchParams.delete('item');
    if (u.hash.startsWith('#item=')) u.hash = state.view ? `#${state.view}` : '';
    const next = `${u.pathname}${u.search}${u.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, '', next);
  } catch {}
}
if (adapter.views.some((v) => v.id === location.hash.slice(1))) state.view = location.hash.slice(1);

const byId = (id) => state.items.find((m) => m.id === id);
const LAYOUTS = [['swipe', '⇆', 'Swipe'], ['grid', '▦', 'Grid'], ['list', '☰', 'List'], ['map', '⌖', 'Map']];
const layouts = () => LAYOUTS.filter(([id]) => id !== 'map' || state.items.some((m) => m.coords));
function layout() {
  const saved = store.get(KEY('layout'));
  const ids = layouts().map(([id]) => id);
  if (ids.includes(saved)) return saved;
  const d = adapter.defaultLayout?.(isPhone()) ?? (isPhone() ? 'swipe' : 'list');
  return ids.includes(d) ? d : 'list';
}

// ---------- shared card pieces ----------
function scoreButton(m) {
  const s = m.score ?? {};
  return `<button class="match-score ${s.qualified ? 'qualified' : ''}" data-score="${esc(m.id)}" aria-label="Explain ${esc(s.caption ?? 'match')} score ${esc(s.value ?? 'unknown')} out of 100 for ${esc(m.title)}"><span class="score-caption">${esc(s.caption ?? 'Match')}</span> <span class="score-number">${esc(s.value ?? '—')}<small>/100</small></span></button>`;
}
function linkAnchor(m, className = 'original-listing') {
  return m.link?.url
    ? `<a class="${className}" href="${esc(m.link.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open original listing for ${esc(m.title)}"><span>${esc(m.link.label ?? 'Open listing')}</span><span aria-hidden="true">↗</span></a>`
    : '<span class="source-missing">Source link unavailable</span>';
}
function pointsList(m, max = 3) {
  const items = [
    ...(m.pros ?? []).slice(0, max).map((x) => `<li class="pro">${esc(x.text)}</li>`),
    ...(m.cons ?? []).slice(0, max).map((x) => `<li class="con${x.hard ? ' hard' : ''}">${esc(x.text)}</li>`),
  ];
  return items.length ? `<ul class="pc">${items.join('')}</ul>` : '';
}

// A ruled row of key numbers (value over a short label). Adapters opt in with `m.metrics`.
function metricStrip(m) {
  if (!m.metrics?.length) return '';
  return `<div class="metric-strip">${m.metrics.map((x) => `<div class="metric${x.on ? ' on' : ''}${x.off ? ' off' : ''}"><b>${esc(x.v)}</b><span>${esc(x.k)}</span></div>`).join('')}</div>`;
}

function card(m, i = 0) {
  const s = m.status;
  const scoreTop = !!adapter.cardScoreTop;
  // One tap target (photo or title) opens details; the card keeps the heart and one listing link.
  return `<article class="card ${m.dim ? 'dim' : ''}" data-id="${esc(m.id)}">
    <div class="card-visual"><button class="image-link" data-detail="${esc(m.id)}" aria-label="View details for ${esc(m.title)}">${adapter.photo(m, { eager: i < 6 })}</button>${m.badge ? `<span class="evidence-badge ${esc(m.badgeClass ?? '')}">${esc(m.badge)}</span>` : ''}
      <button class="save-icon ${s === 'save' ? 'is-saved' : ''}" data-save="${esc(m.id)}" aria-label="${s === 'save' ? 'Unsave' : 'Save'} ${esc(m.title)}" aria-pressed="${s === 'save'}">${s === 'save' ? '♥' : '♡'}</button>
      ${m.photoCount > 1 ? `<span class="photo-count">${m.photoCount} photos</span>` : ''}</div>
    <div class="card-body"><div class="card-kicker"><span>${esc(m.kicker ?? '')}</span>${scoreTop ? scoreButton(m) : m.tag ? `<span class="size-tag">${esc(m.tag)}</span>` : ''}</div>
      <h2 class="card-title"><button class="title-link" data-detail="${esc(m.id)}">${esc(m.title)}</button></h2>
      <div class="card-price-row"><div class="card-price">${m.priceHtml ?? ''}</div>${m.priceAside ? `<div class="price-aside">${m.priceAside}</div>` : ''}</div>
      ${metricStrip(m)}
      ${m.facts ? `<p class="condition" title="${esc(m.facts)}">${esc(m.facts)}</p>` : ''}
      ${m.editorial ? `<p class="editorial-preview" title="${esc(m.editorial)}">${esc(m.editorial)}</p>` : ''}
      ${pointsList(m, adapter.cardMaxPoints ?? 3)}
      ${m.caution ? `<p class="card-caution" title="${esc(m.caution)}">${esc(m.caution)}</p>` : ''}
      <div class="card-foot">${scoreTop ? '' : scoreButton(m)}${s ? `<span class="review-status">${LABELS[s]}</span>` : ''}${m.link?.url ? `<a class="listing-link" href="${esc(m.link.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open original listing for ${esc(m.title)}">${esc(m.link.label ?? 'Open listing')} <span aria-hidden="true">↗</span></a>` : ''}</div></div>
  </article>`;
}

// Dense photo grid: photo, price, score and one line of context.
function tile(m, i = 0) {
  const s = m.status;
  return `<article class="card tile ${m.dim ? 'dim' : ''}" data-id="${esc(m.id)}">
    <button class="image-link" data-detail="${esc(m.id)}" aria-label="View details for ${esc(m.title)}">${adapter.photo(m, { eager: i < 12 })}</button>
    <span class="t-score ${m.score?.qualified ? 'qualified' : ''}">${esc(m.score?.value ?? '—')}</span>
    ${s ? `<span class="t-dec" aria-label="${LABELS[s]}">${{ save: '♥', watch: '★', pass: '✕' }[s]}</span>` : ''}
    <div class="t-info"><b>${esc(m.shortPrice ?? '')}</b><span>${esc(m.tileMeta ?? '')}</span></div>
  </article>`;
}

// ---------- rendering ----------
const currentRows = () => adapter.sort(adapter.filter(state.items, state.view), state.sort);

function renderNav() {
  // Phones show the short label so every main view fits on one row beside "More".
  const btn = (v) => `<button data-view="${v.id}"><span class="v-name"><span class="v-long">${esc(v.title)}</span>${v.short ? `<span class="v-short">${esc(v.short)}</span>` : ''}</span><span class="count"></span></button>`;
  $('#nav-main').innerHTML = adapter.views.filter((v) => v.group !== 'more').map(btn).join('');
  $('#nav-more').innerHTML = adapter.views.filter((v) => v.group === 'more').map(btn).join('');
  $('.more-views').hidden = !adapter.views.some((v) => v.group === 'more');
}

function render() {
  if (!state.data) return;
  const lay = layout();
  document.body.dataset.mode = lay;
  for (const v of adapter.views) {
    const b = $(`[data-view="${v.id}"]`);
    b.classList.toggle('active', v.id === state.view);
    b.setAttribute('aria-current', v.id === state.view ? 'page' : 'false');
    b.querySelector('.count').textContent = adapter.count(state.items, v.id);
  }
  $('#layouts').innerHTML = layouts().map(([id, icon, label]) => `<button data-layout="${id}" aria-pressed="${id === lay}"><span class="vi" aria-hidden="true">${icon}</span><span>${label}</span></button>`).join('');
  const v = adapter.views.find((x) => x.id === state.view) ?? adapter.views[0];
  const rows = currentRows();
  if (lay === 'swipe') {
    $('#view-title').innerHTML = `${esc(v.title)} <span id="listing-total">${deck.remaining()} to rate</span>`;
    $('#view-description').textContent = 'Best match first. Swipe right to save, left to pass, up to watch. Tap edges for photos, middle for details.';
  } else {
    $('#view-title').innerHTML = `${esc(v.title)} <span id="listing-total">${rows.length}</span>`;
    $('#view-description').textContent = v.description;
  }
  const notice = adapter.notice?.(state, rows) ?? '';
  $('#notice').hidden = !notice;
  $('#notice').textContent = notice;
  $('#result-count').textContent = adapter.resultText?.(rows, state.view) ?? `${rows.length} ${rows.length === 1 ? adapter.noun[0] : adapter.noun[1]} in this view`;
  $('#sort').value = state.sort;
  $('#sort-explanation').textContent = adapter.sorts.find((s) => s.id === state.sort)?.explanation ?? '';
  $('#grid').hidden = !(lay === 'list' || lay === 'grid');
  $('#load-more').hidden = true;
  $('#deck').hidden = lay !== 'swipe';
  $('#map').hidden = lay !== 'map';
  if (lay !== 'swipe') deck.hideWhy();
  updateTray();
  if (lay === 'swipe') return deck.render();
  if (lay === 'map') return map.render(rows).catch((e) => toast(e.message));
  const page = rows.slice(0, state.visible);
  $('#grid').classList.toggle('tiles', lay === 'grid');
  $('#grid').innerHTML = page.length ? page.map((m, i) => (lay === 'grid' ? tile(m, i) : card(m, i))).join('')
    : `<div class="empty"><h2>${state.items.length ? `No ${esc(adapter.noun[1])} in this view` : `No ${esc(adapter.noun[1])} captured yet`}</h2><p>${state.items.length ? 'Change your filters or show everything.' : 'Refresh after the next crawl.'}</p><button id="empty-reset">Show everything</button></div>`;
  $('#load-more').hidden = rows.length <= state.visible;
  $('#load-more').textContent = `Load ${Math.min(PAGE, rows.length - state.visible)} more`;
  adapter.hydrate?.($('#grid'));
}

function updateTray() {
  $('#compare-tray').hidden = !state.selected.size;
  $('#compare-count').textContent = `${state.selected.size} of 3 ${adapter.noun[1]} selected`;
  $('#compare-open').disabled = state.selected.size < 2;
}

// ---------- details ----------
function detail(id) {
  const m = byId(id);
  if (!m) return;
  state.activeId = id;
  const thumbs = m.photoCount > 1
    ? `<div class="thumbnails">${Array.from({ length: m.photoCount }, (_, i) => `<button data-photo="${i}" class="${i === 0 ? 'active' : ''}" aria-label="View photo ${i + 1}">${adapter.photo(m, { className: 'thumbnail-photo', index: i, fallbacks: false })}</button>`).join('')}</div>` : '';
  const reasons = adapter.reasons
    ? `<div class="reason-chips">${Object.entries(adapter.reasons.labels).map(([k, label]) => `<button data-reason="${esc(k)}" class="${m.reasons?.includes(k) ? 'on' : ''}" aria-pressed="${!!m.reasons?.includes(k)}">${esc(label)}</button>`).join('')}</div>` : '';
  state.heroIndex = 0;
  const nav = m.photoCount > 1 ? `<button class="hero-nav prev" data-hero-step="-1" aria-label="Previous photo">‹</button><button class="hero-nav next" data-hero-step="1" aria-label="Next photo">›</button><span class="hero-count">1 / ${m.photoCount}</span>` : '';
  // Adapters may replace the pill row with one quiet meta line, drop the pros list when their
  // own sections already carry those numbers, and fill the gallery column with an aside.
  const status = `<span id="detail-status">${esc(LABELS[m.status] ?? 'Unreviewed')}</span>`;
  const meta = adapter.detailMeta
    ? `<p class="detail-meta">${adapter.detailMeta(m)}${status}</p>`
    : `<div class="pills">${(m.pills ?? []).map((p) => `<span>${esc(p)}</span>`).join('')}${status}</div>`;
  const glance = adapter.detailGlance !== false && (m.pros?.length || m.cons?.length) ? `<section><h3>At a glance</h3>${pointsList(m, 6)}</section>` : '';
  const aside = adapter.detailAside?.(m) ?? '';
  $('#detail').classList.toggle('has-aside', !!aside);
  $('#detail-content').innerHTML = `<div class="detail-gallery"><div id="hero-photo"><div id="hero-slot">${adapter.photo(m, { eager: true })}</div>${nav}</div>${thumbs}${adapter.imageCredit?.(m) ?? ''}</div>
    ${aside ? `<div class="detail-aside">${aside}</div>` : ''}
    <div class="detail-copy"><p class="eyebrow">${esc(m.eyebrow ?? '')}</p><h2>${esc(m.fullTitle ?? m.title)}</h2>
    ${m.detailSub ? `<p class="detail-sub">${esc(m.detailSub)}</p>` : ''}
    <div class="detail-metrics">${scoreButton(m)}<div class="detail-price">${m.priceHtml ?? ''}${m.detailPriceNote ? `<small class="detail-price-note">${esc(m.detailPriceNote)}</small>` : ''}</div></div>
    ${meta}
    <div class="detail-actions">${linkAnchor(m, 'original-listing detail-original')}<button class="subtle" data-compare-toggle="${esc(m.id)}">${state.selected.has(m.id) ? 'Remove from compare' : 'Add to compare'}</button></div>
    ${glance}
    ${adapter.detailSections(m)}
    <section class="review-box">${reasons ? `<label>What drives your call</label>${reasons}` : ''}<label for="review-note">Your notes</label><textarea id="review-note" maxlength="2000" placeholder="Add a note with your decision"></textarea>
      <div class="review-actions"><button data-review="save">♡ Save</button><button data-review="watch">Watch</button><button data-review="pass">Pass</button></div>
      <button class="text-button" data-review="clear">Reset to unreviewed</button><p class="fine-print">Decisions and notes sync to your private account.${adapter.afterDecisionNote ? ` ${esc(adapter.afterDecisionNote)}` : ''}</p></section></div>`;
  $('#review-note').value = m.note ?? '';
  $$('#detail-content [data-w]').forEach((el) => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.w) || 0))}%`; });
  $$('#detail-content [data-start]').forEach((el) => {
    const s = Math.max(0, Math.min(100, Number(el.dataset.start) || 0));
    const e = Math.max(s, Math.min(100, Number(el.dataset.end) || 0));
    el.style.left = `${s}%`;
    el.style.width = `${Math.max(2, e - s)}%`;
  });
  $$('#detail-content [data-pos]').forEach((el) => { el.style.left = `${Math.max(0, Math.min(100, Number(el.dataset.pos) || 0))}%`; });
  adapter.hydrate?.($('#detail-content'));
  if (!$('#detail').open) $('#detail').showModal();
  $('#detail').scrollTop = 0; // a reopened dialog keeps its old scroll; every record starts at the top
  attachHeroSwipe();
  syncItemUrl(id);
}

/** Show photo `index` in the details gallery (wraps around), sync the counter and thumbnails. */
function showHero(index) {
  const m = byId(state.activeId);
  if (!m || !(m.photoCount > 1)) return;
  const i = (index + m.photoCount) % m.photoCount;
  state.heroIndex = i;
  $('#hero-slot').innerHTML = adapter.photo(m, { index: i, eager: true, fallbacks: false });
  adapter.hydrate?.($('#hero-slot'));
  const count = $('#hero-photo .hero-count');
  if (count) count.textContent = `${i + 1} / ${m.photoCount}`;
  $$('#detail [data-photo]').forEach((b) => b.classList.toggle('active', Number(b.dataset.photo) === i));
  // Scroll only the thumbnail strip (scrollIntoView would also move the dialog).
  const strip = $('#detail .thumbnails');
  const thumb = $(`#detail [data-photo="${i}"]`);
  if (strip && thumb) strip.scrollTo({ left: thumb.offsetLeft - strip.offsetLeft - (strip.clientWidth - thumb.clientWidth) / 2 });
}

// Swipe the big photo left or right; a tap on its left or right third also steps.
function attachHeroSwipe() {
  const hero = $('#hero-photo');
  if (!hero) return;
  let sx = null;
  let sy = 0;
  hero.addEventListener('pointerdown', (e) => { if (e.isPrimary && !e.target.closest('button')) { sx = e.clientX; sy = e.clientY; } });
  hero.addEventListener('pointerup', (e) => {
    if (sx === null || e.target.closest('button')) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    sx = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) return showHero(state.heroIndex + (dx < 0 ? 1 : -1));
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      const box = hero.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      if (x < 0.33) showHero(state.heroIndex - 1);
      else if (x > 0.67) showHero(state.heroIndex + 1);
    }
  });
}
document.addEventListener('keydown', (e) => {
  if (!$('#detail').open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); showHero(state.heroIndex + 1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); showHero(state.heroIndex - 1); }
});

async function review(id, decision, extra = {}) {
  const m = byId(id);
  if (!m || state.saving) return;
  state.saving = true;
  $$('[data-review], [data-save]').forEach((b) => { b.disabled = true; });
  try {
    const next = decision === 'clear' ? null : decision;
    const reasons = extra.reasons ?? m.reasons ?? [];
    await adapter.decide(m, next, { note: extra.note ?? '', reasons, keepNote: m.note ?? '' });
    m.rev = (m.rev ?? 0) + 1;
    m.opId = null;
    deck.invalidate(id);
    deck.reset();
    m.status = next;
    m.reasons = next ? reasons : [];
    if (extra.note) m.note = extra.note;
    render();
    if (state.activeId === id && $('#detail').open) $('#detail-status').textContent = LABELS[m.status] ?? 'Unreviewed';
    toast(next ? `${LABELS[next]} · synced to your account.` : 'Moved back to unreviewed.');
  } catch (e) {
    toast(`Could not save: ${e.message}`);
  } finally {
    state.saving = false;
    $$('[data-review], [data-save]').forEach((b) => { b.disabled = false; });
  }
}

function compare() {
  const rows = [...state.selected].map(byId).filter(Boolean);
  if (rows.length < 2) return;
  $('#comparison-content').innerHTML = `<table><thead><tr><th scope="col">The ${esc(adapter.noun[1])}</th>${rows.map((m) => `<th scope="col">${adapter.photo(m, { eager: true })}<p class="eyebrow">${esc(m.eyebrow ?? '')}</p><h3>${esc(m.fullTitle ?? m.title)}</h3>${linkAnchor(m)}</th>`).join('')}</tr></thead>
    <tbody>${(typeof adapter.compareRows === 'function' ? adapter.compareRows(rows) : adapter.compareRows).map(([label, get]) => `<tr><th scope="row">${esc(label)}</th>${rows.map((m) => `<td>${esc(get(m))}</td>`).join('')}</tr>`).join('')}
    <tr><th scope="row">Review</th>${rows.map((m) => `<td>${esc(LABELS[m.status] ?? 'Unreviewed')}</td>`).join('')}</tr></tbody></table>`;
  adapter.hydrate?.($('#comparison-content'));
  $('#comparison').showModal();
}

async function load() {
  const d = await adapter.load();
  state.data = d;
  state.items = d.items;
  if (d.preferredSort && !adapter.sorts.some((s) => s.id === savedSort) && adapter.sorts.some((s) => s.id === d.preferredSort)) state.sort = d.preferredSort;
  setToken(d.token);
  state.selected = new Set([...state.selected].filter((id) => byId(id)));
  $('#sidebar-cards').innerHTML = (d.sidebar ?? []).map((c) => `<section class="fit-card"><h3>${esc(c.title)}</h3><p>${esc(c.text)}</p></section>`).join('');
  $('#footer-note').innerHTML = d.footerHtml ?? '';
  $('#below').innerHTML = d.belowHtml ?? '';
  $('#below').hidden = !d.belowHtml;
  adapter.filterBar?.refresh?.(d);
  deck.reset(); // new data: rebuild the deck from the current view
  render();
  if (!deepLinkChecked) {
    deepLinkChecked = true;
    const target = readItemParam();
    if (target && byId(target)) detail(target);
  }
}

/** Sidebar counts and the title, without redrawing the deck or grid. */
function refreshChrome() {
  for (const v of adapter.views) {
    const b = $(`[data-view="${v.id}"] .count`);
    if (b) b.textContent = adapter.count(state.items, v.id);
  }
}

// ---------- the core object handed to the deck, the map and adapter actions ----------
const core = { adapter, state, byId, render, detail, load, card, pointsList, metricStrip, LABELS, KEY, refreshChrome, rows: () => adapter.filter(state.items, state.view) };
const deck = initDeck(core);
const map = initMap(core);

// ---------- shell ----------
document.title = `Fieldnotes / ${adapter.title}`;
$('#collections').innerHTML = COLLECTIONS.map((c) => `<a href="${c.href}" class="${c.id === adapter.id ? 'active' : ''}" ${c.id === adapter.id ? 'aria-current="page"' : ''}>${esc(c.label)}</a>`).join('');
$('#caption').textContent = adapter.caption;
$('#sort').innerHTML = adapter.sorts.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('');
// Secondary actions live in one menu, so the title row stays quiet.
$('#intro-actions').innerHTML = `<details class="actions-menu"><summary aria-label="More actions">⋯</summary><div class="menu">${[...(adapter.actions ?? []).map((a) => `<button data-action="${esc(a.id)}">${esc(a.label)}</button>`), '<button id="refresh">Refresh</button>'].join('')}</div></details>`;
if (adapter.filterBar) { $('#filters').innerHTML = adapter.filterBar.html; adapter.filterBar.bind(() => { state.visible = PAGE; deck.reset(); render(); }); }
renderNav();

function setView(id) {
  state.view = id;
  state.visible = PAGE;
  deck.reset();
  if (location.hash !== `#${id}`) history.pushState(null, '', `#${id}`);
  render();
  window.scrollTo({ top: 0 });
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  const menu = el.closest('.actions-menu');
  if (menu) menu.open = false;
  try {
    if (el.dataset.view) { setView(el.dataset.view); if (el.closest('.more-views') && innerWidth <= 750) el.closest('.more-views').open = false; return; }
    if (el.dataset.layout) { store.set(KEY('layout'), el.dataset.layout); return render(); }
    if (el.dataset.detail) return detail(el.dataset.detail);
    if (el.dataset.score) {
      if (!$('#detail').open || state.activeId !== el.dataset.score) detail(el.dataset.score);
      const a = $('#detail .assessment');
      if (a) { a.scrollIntoView({ block: 'start' }); a.focus({ preventScroll: true }); }
      return;
    }
    if (el.dataset.compareToggle) {
      const id = el.dataset.compareToggle;
      if (state.selected.has(id)) state.selected.delete(id);
      else if (state.selected.size >= 3) return toast(`Compare up to three ${adapter.noun[1]} at a time.`);
      else state.selected.add(id);
      el.textContent = state.selected.has(id) ? 'Remove from compare' : 'Add to compare';
      return updateTray();
    }
    if (el.dataset.save) { const m = byId(el.dataset.save); return review(m.id, m.status === 'save' ? 'clear' : 'save'); }
    if (el.dataset.reason) { el.classList.toggle('on'); el.setAttribute('aria-pressed', String(el.classList.contains('on'))); return; }
    if (el.dataset.review) {
      const reasons = $$('#detail [data-reason].on').map((b) => b.dataset.reason);
      return review(state.activeId, el.dataset.review, { note: $('#review-note').value.trim(), reasons: adapter.reasons ? reasons : undefined });
    }
    if (el.dataset.heroStep) return showHero(state.heroIndex + Number(el.dataset.heroStep));
    if (el.dataset.photo) return showHero(Number(el.dataset.photo));
    if (el.classList.contains('close')) return el.closest('dialog').close();
    if (el.dataset.action) return adapter.actions.find((a) => a.id === el.dataset.action)?.run(core);
    if (el.id === 'compare-clear') { state.selected.clear(); return render(); }
    if (el.id === 'compare-open') return compare();
    if (el.id === 'load-more') { state.visible += PAGE; return render(); }
    if (el.id === 'empty-reset') { adapter.filterBar?.reset?.(); return setView(adapter.views.find((v) => v.id === 'all')?.id ?? adapter.defaultView); }
    if (el.id === 'refresh') {
      el.disabled = true;
      adapter.beforeRefresh?.();
      try { await load(); toast(`${adapter.title} refreshed.`); } finally { el.disabled = false; }
      return;
    }
    if (deck.handleClick(el)) return;
    map.handleClick(el);
  } catch (err) { toast(err.message); }
});
document.addEventListener('change', (e) => {
  if (!e.target.dataset.compare) return;
  const id = e.target.dataset.compare;
  if (e.target.checked && state.selected.size === 3) { e.target.checked = false; toast(`Compare up to three ${adapter.noun[1]} at a time.`); return; }
  if (e.target.checked) state.selected.add(id); else state.selected.delete(id);
  updateTray();
});
$('#detail').addEventListener('close', () => { state.activeId = null; syncItemUrl(null); });
$('#sort').addEventListener('change', () => { state.sort = $('#sort').value; store.set(KEY('sort'), state.sort); state.visible = PAGE; render(); });
window.addEventListener('hashchange', () => {
  const item = readItemParam();
  if (item && byId(item) && (state.activeId !== item || !$('#detail').open)) return detail(item);
  const next = location.hash.slice(1) || adapter.defaultView;
  if (adapter.views.some((v) => v.id === next) && next !== state.view) { state.view = next; state.visible = PAGE; deck.reset(); render(); window.scrollTo({ top: 0 }); }
});

load().catch((e) => { $('#result-count').textContent = `${adapter.title} unavailable`; $('#notice').hidden = false; $('#notice').textContent = e.message; });
