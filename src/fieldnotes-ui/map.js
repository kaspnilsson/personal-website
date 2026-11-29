// Map layout for collections whose records carry coordinates. Leaflet is vendored and
// loaded on first use from the same-origin assets route; tiles are CARTO's dark basemap.
import { $, esc } from './util.js';

export function initMap(core) {
  const { adapter, state, byId } = core;
  let map = null;
  let layer = null;
  let fitted = false;
  let previewId = null;
  let loading = null;
  let lastRows = [];

  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    loading ??= new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = '/fieldnotes/assets/leaflet.css';
      document.head.append(css);
      const s = document.createElement('script');
      s.src = '/fieldnotes/assets/leaflet.js';
      s.onload = resolve;
      s.onerror = () => { loading = null; reject(new Error('The map could not load.')); };
      document.head.append(s);
    });
    return loading;
  }

  const labels = adapter.pinLabels ?? [['price', 'Price', (m) => m.shortPrice ?? '']];
  const labelKey = () => { const k = state.pinLabel ?? labels[0][0]; return labels.some(([id]) => id === k) ? k : labels[0][0]; };

  async function render(rows) {
    lastRows = rows;
    const el = $('#map');
    if (!$('#map-canvas')) {
      el.innerHTML = `<div id="map-canvas" class="map-canvas"></div>
        <div class="map-controls" role="group" aria-label="Pin labels">${labels.map(([k, t]) => `<button data-pinlabel="${esc(k)}">${esc(t)}</button>`).join('')}</div>
        <div id="map-preview" class="map-preview" hidden></div>`;
    }
    el.querySelectorAll('[data-pinlabel]').forEach((b) => b.setAttribute('aria-pressed', String(labelKey() === b.dataset.pinlabel)));
    await loadLeaflet();
    const L = window.L;
    if (!map) {
      map = L.map('map-canvas', { zoomControl: innerWidth > 750 });
      L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
        subdomains: 'abcd', maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
      }).addTo(map);
      for (const p of adapter.landmarks?.(state.data) ?? []) {
        L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin-wrap', html: `<div class="pin landmark">${esc(p.name)}</div>`, iconSize: null }), interactive: false, keyboard: false }).addTo(map);
      }
      layer = L.layerGroup().addTo(map);
      map.on('click', () => { previewId = null; $('#map-preview').hidden = true; render(lastRows).catch(() => {}); });
    }
    map.invalidateSize();
    layer.clearLayers();
    const pins = rows.filter((m) => m.coords && Number.isFinite(m.coords.lat) && Number.isFinite(m.coords.lng));
    if (previewId && !pins.some((m) => m.id === previewId)) previewId = null;
    const get = labels.find(([k]) => k === labelKey())[2];
    for (const m of pins) {
      const cls = ['pin', m.score?.qualified ? 'qualified' : '', m.status ? `d-${m.status}` : '', m.dim ? 'out' : '', previewId === m.id ? 'sel' : ''].filter(Boolean).join(' ');
      const mark = m.status === 'save' ? '♥ ' : m.status === 'watch' ? '★ ' : '';
      const marker = L.marker([m.coords.lat, m.coords.lng], {
        icon: L.divIcon({ className: 'pin-wrap', html: `<div class="${cls}">${mark}${esc(String(get(m) ?? ''))}</div>`, iconSize: null }),
        title: m.title, riseOnHover: true, zIndexOffset: (m.score?.value ?? 0) * 10,
      });
      marker.on('click', (e) => { L.DomEvent.stopPropagation(e); previewId = m.id; render(lastRows).catch(() => {}); });
      layer.addLayer(marker);
    }
    if (!fitted && pins.length) {
      map.fitBounds(L.latLngBounds([...pins.map((m) => [m.coords.lat, m.coords.lng]), ...(adapter.landmarks?.(state.data) ?? []).map((p) => [p.lat, p.lng])]), { padding: [30, 30] });
      fitted = true;
    }
    const m = previewId && byId(previewId);
    $('#map-preview').hidden = !m;
    if (m) { $('#map-preview').innerHTML = core.card(m); adapter.hydrate?.($('#map-preview')); }
  }

  function handleClick(el) {
    if (!el.dataset.pinlabel) return false;
    state.pinLabel = el.dataset.pinlabel;
    core.render();
    return true;
  }

  return { render, handleClick };
}
