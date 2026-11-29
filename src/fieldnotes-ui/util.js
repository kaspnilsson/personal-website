// Small helpers shared by the Fieldnotes core and every collection adapter.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const formatDate = (v, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleDateString('en-US', opts) : 'Not recorded');
export const list = (values) => `<ul>${values.map((v) => `<li>${esc(v)}</li>`).join('')}</ul>`;

let token = '';
export const setToken = (t) => { token = t || ''; };

/** Authenticated JSON request against a Fieldnotes route. */
export async function request(path, body) {
  const headers = { Accept: 'application/json' };
  if (body) { headers['Content-Type'] = 'application/json'; if (token) headers['X-Review-Token'] = token; }
  const res = await fetch(path, body
    ? { method: 'POST', headers, body: JSON.stringify(body), credentials: 'same-origin', keepalive: true }
    : { headers, credentials: 'same-origin' });
  if (res.status === 401) { location.reload(); throw new Error('Log in again to continue.'); }
  let json = {};
  try { json = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

// Writes go out one at a time, in order. Fast swiping, a "why" tag and an undo can
// otherwise reach the server out of order (an undo landing before its swipe).
let chain = Promise.resolve();
export function write(path, body) {
  const p = chain.then(() => request(path, body));
  chain = p.catch(() => {});
  return p;
}

let toastTimer;
/** Status message. Native dialogs sit in a top layer, so inside one we show it inline. */
export function toast(message) {
  clearTimeout(toastTimer);
  const open = document.querySelector('dialog[open]');
  if (open) {
    let note = open.querySelector('.inline-notice');
    if (!note) {
      note = document.createElement('p');
      note.className = 'inline-notice';
      note.setAttribute('role', 'status');
      (open.querySelector('.review-actions') ?? open.firstElementChild ?? open).after(note);
    }
    note.textContent = message;
    return;
  }
  const t = document.getElementById('toast');
  t.textContent = message;
  t.hidden = false;
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

export const store = {
  get(key, fallback = null) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
};

export const newId = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

// Leaflet is vendored and loaded once, on first use, from the same-origin assets route.
let leafletLoading = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletLoading ??= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/fieldnotes/assets/leaflet.css';
    document.head.append(css);
    const s = document.createElement('script');
    s.src = '/fieldnotes/assets/leaflet.js';
    s.onload = () => resolve(window.L);
    s.onerror = () => { leafletLoading = null; reject(new Error('The map could not load.')); };
    document.head.append(s);
  });
  return leafletLoading;
}

/** Esri dark gray canvas with dark hillshade (mountains and canyons) and labels; no API key. */
export function addBasemap(L, map) {
  const esri = (path, opts = {}) => L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, ...opts }).addTo(map);
  esri('Canvas/World_Dark_Gray_Base', { attribution: 'Esri, HERE, Garmin, &copy; OpenStreetMap contributors' });
  esri('Elevation/World_Hillshade_Dark', { opacity: 0.55 });
  esri('Canvas/World_Dark_Gray_Reference', { pane: 'shadowPane' });
}
