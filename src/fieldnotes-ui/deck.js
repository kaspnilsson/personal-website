// Swipe deck shared by every collection: right = save, left = pass, up = watch, with
// undo and optional "why" chips. Collections with a pairwise learner also get
// "this or that" cards: two similar-scoring records with different strengths.
import { $, esc, toast, newId } from './util.js';

export function initDeck(core) {
  const { adapter, byId } = core;
  // This-or-that is switched off: two half-cards did not give enough context to choose.
  // Past votes stay stored and keep informing the ranking.
  const pairwise = null;
  let queue = null;
  const undoStack = [];
  const sessionPairs = new Set();
  let opSeq = 0;
  let why = null;
  const MAX_WHY = 4;
  const eligible = (m) => adapter.deckEligible ? adapter.deckEligible(m) : !m.dim;
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  /** A pair that is informative: similar overall score, different strengths, not asked before. */
  function pickPair() {
    if (!pairwise) return null;
    const queued = (queue ?? []).filter((it) => it.type === 'ab').map((it) => pairKey(it.a, it.b));
    const done = new Set([...pairwise.donePairs().map(([a, b]) => pairKey(a, b)), ...sessionPairs, ...queued]);
    // Pairs come from the view you are in (and its search), like the rest of the deck.
    const pool = core.rows().filter((m) => eligible(m) && m.status !== 'pass' && Number.isFinite(m.score?.value))
      .sort((a, b) => b.score.value - a.score.value).slice(0, 30);
    const cands = [];
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const a = pool[i];
        const b = pool[j];
        if (done.has(pairKey(a.id, b.id))) continue;
        const eb = Object.fromEntries(pairwise.components(b).map((e) => [e.key, e.value]));
        let diff = 0;
        let W = 0;
        for (const e of pairwise.components(a)) {
          if (e.value === null || eb[e.key] === null || eb[e.key] === undefined) continue;
          diff += e.weight * Math.abs(e.value - eb[e.key]);
          W += e.weight;
        }
        if (W) cands.push([diff / W / 100 - Math.abs(a.score.value - b.score.value) / 50, a.id, b.id]);
      }
    }
    cands.sort((x, y) => y[0] - x[0]);
    const top = cands.slice(0, 12);
    if (!top.length) return null;
    const [, a, b] = top[Math.floor(Math.random() * top.length)];
    return Math.random() < 0.5 ? { type: 'ab', a, b } : { type: 'ab', a: b, b: a };
  }

  // The deck follows the view you are in (and its filters): unrated records, best first.
  function build() {
    // Swiping is visual: records without a photo stay in List and Grid instead.
    const eligibleRows = core.rows().filter((m) => eligible(m) && !m.status && m.photoCount > 0);
    const fresh = adapter.deckSort
      ? adapter.deckSort(eligibleRows)
      : eligibleRows.sort((a, b) => (b.score?.value ?? 0) - (a.score?.value ?? 0));
    const q = [];
    fresh.forEach((m, i) => {
      q.push({ type: 'one', id: m.id });
      if (i % 5 === 4) { const p = pickPair(); if (p) q.push(p); }
    });
    return q;
  }

  const remaining = () => (queue ?? (queue = build())).filter((it) => it.type === 'one' && byId(it.id) && !byId(it.id).status).length;

  function item(it, cls) {
    if (it.type === 'ab') {
      const opt = (id, side) => {
        const m = byId(id);
        return `<button class="ab-opt" data-pick="${side}">${adapter.photo(m, { eager: true, className: 'ab-photo' })}
          <span class="ab-body"><span class="ab-head"><span class="card-price">${esc(m.shortPrice ?? '')}</span><span class="score-number">${m.score?.value ?? '—'}<small>/100</small></span></span>
          <span class="ab-title">${esc(m.title)}</span><span class="facts">${esc(m.facts ?? '')}</span>${core.pointsList(m, 2)}</span></button>`;
      };
      return `<article class="ab-card ${cls}"><h2>This or that?</h2><div class="ab-opts">${opt(it.a, 'a')}${opt(it.b, 'b')}</div></article>`;
    }
    const m = byId(it.id);
    const dots = m.photoCount > 1 ? `<div class="photo-dots">${Array.from({ length: Math.min(m.photoCount, 30) }, (_, i) => `<span class="${i === 0 ? 'on' : ''}"></span>`).join('')}</div>` : '';
    const kicker = m.swipeKicker || m.swipeTag
      ? `<div class="swipe-kicker">${m.swipeKicker ? `<span>${esc(m.swipeKicker)}</span>` : ''}${m.swipeTag ? `<span class="size-tag">${esc(m.swipeTag)}</span>` : ''}</div>`
      : '';
    if (adapter.splitSwipeCard) {
      // Optional adapter hooks: a price note beside the price, a ruled metric strip and
      // card-specific facts (null hides the facts line entirely).
      const facts = m.swipeFacts === undefined ? m.facts : m.swipeFacts;
      return `<article class="swipe-card split ${cls}" data-id="${esc(m.id)}" data-photo-index="0">
        <div class="swipe-media">${adapter.photo(m, { eager: true, className: 'swipe-photo' })}${dots}</div>
        <div class="stamp s-save">Save</div><div class="stamp s-pass">Pass</div><div class="stamp s-watch">Watch</div>
        <div class="swipe-info">
          <div class="swipe-head"><span class="card-price">${esc(m.shortPrice ?? '')}</span>${m.swipePriceNote ? `<span class="swipe-price-note">${esc(m.swipePriceNote)}</span>` : ''}${m.badge && !m.swipeHideBadge ? `<span class="deal">${esc(m.badge)}</span>` : ''}<span class="score-number">${m.score?.value ?? '—'}<small>/100</small></span></div>
          ${kicker}
          <div class="swipe-title">${esc(m.title)}</div>
          ${core.metricStrip(m)}
          ${facts ? `<div class="facts">${esc(facts)}</div>` : ''}
          ${m.swipeSub ? `<div class="swipe-sub">${esc(m.swipeSub)}</div>` : ''}
          ${m.swipeCaution ? `<div class="swipe-caution">${esc(m.swipeCaution)}</div>` : ''}
          ${core.pointsList(m, adapter.swipeMaxPoints ?? 2)}
        </div>
      </article>`;
    }
    return `<article class="swipe-card ${cls}" data-id="${esc(m.id)}" data-photo-index="0">
      ${adapter.photo(m, { eager: true, className: 'swipe-photo' })}${dots}
      <div class="stamp s-save">Save</div><div class="stamp s-pass">Pass</div><div class="stamp s-watch">Watch</div>
      <div class="swipe-info">
        <div class="swipe-head"><span class="card-price">${esc(m.shortPrice ?? '')}</span><span class="score-number">${m.score?.value ?? '—'}<small>/100</small></span></div>
        ${kicker}
        <div class="swipe-title">${esc(m.title)}</div>
        <div class="facts">${esc(m.facts ?? '')}</div>
        ${core.pointsList(m, adapter.swipeMaxPoints ?? 3)}
        ${m.badge ? `<span class="deal">${esc(m.badge)}</span>` : ''}
      </div>
    </article>`;
  }

  function render() {
    queue ??= build();
    queue = queue.filter((it) => (it.type === 'ab'
      ? byId(it.a) && byId(it.b) && !sessionPairs.has(pairKey(it.a, it.b)) || it === queue[0]
      : byId(it.id) && !byId(it.id).status));
    const [top, next] = queue;
    if (top?.type === 'ab') sessionPairs.add(pairKey(top.a, top.b)); // reserved once shown
    const undoBtn = `<button data-swipe="undo" class="round small" aria-label="Undo" ${undoStack.length ? '' : 'disabled'}>↶</button>`;
    const noPhoto = core.rows().filter((m) => eligible(m) && !m.status && !(m.photoCount > 0)).length;
    const meta = `<div class="deck-meta"><span>${remaining()} to rate${noPhoto ? ` · ${noPhoto} no photo` : ''}${pairwise ? ` · ${pairwise.count()} picks` : ''}</span>${pairwise ? '<button data-more-ab class="text-button">More pairs</button>' : ''}</div>`;
    const el = $('#deck');
    if (!top) {
      el.innerHTML = `<div class="deck-empty"><h2>You're caught up</h2><p>Every ${esc(adapter.noun[0])} in reach has a call.${pairwise ? ' This-or-that picks still sharpen the ranking.' : ''}</p>
        <div class="row">${undoBtn}${pairwise ? '<button data-more-ab class="primary">Play this-or-that</button>' : ''}<button data-layout="list" class="subtle">Browse this view</button></div></div>`;
      return;
    }
    const topModel = top.type === 'one' ? byId(top.id) : null;
    const openBtn = adapter.quickOpen && topModel?.link?.url
      ? `<a class="round small" href="${esc(topModel.link.url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(topModel.link.label ?? 'Open listing')}">↗</a>`
      : '';
    el.innerHTML = `${meta}<div class="deck-stack">${next ? item(next, 'behind') : ''}${item(top, 'top')}</div>
      ${top.type === 'one'
    ? `<div class="deck-actions">${undoBtn}<button data-swipe="pass" class="round" aria-label="Pass">✕</button><button data-swipe="watch" class="round" aria-label="Watch">★</button><button data-swipe="save" class="round save" aria-label="Save">♥</button><button data-swipe="info" class="round small" aria-label="Details">i</button>${openBtn}</div>`
    : `<div class="deck-actions ab">${undoBtn}<button data-pick="tie" class="subtle">Both good</button><button data-pick="neither" class="subtle">Neither</button><button data-pick="skip" class="text-button">Skip</button></div>`}`;
    adapter.hydrate?.(el);
    if (top.type === 'one') attach($('#deck .swipe-card.top'));
    const total = $('#listing-total');
    if (total && document.body.dataset.mode === 'swipe') total.textContent = `${remaining()} to rate`;
  }

  function dirFor(dx, dy, scale = 1) {
    const t = 100 * scale;
    if (dy < -t && Math.abs(dy) > Math.abs(dx)) return 'watch';
    if (dx > t) return 'save';
    if (dx < -t) return 'pass';
    return null;
  }

  function attach(card) {
    if (!card) return;
    let sx = 0; let sy = 0; let dx = 0; let dy = 0; let dragging = false; let moved = false; let startedInInfo = false; let pid = null;
    const stamps = { save: $('.s-save', card), pass: $('.s-pass', card), watch: $('.s-watch', card) };
    const reset = () => { card.style.transform = ''; for (const s of Object.values(stamps)) s.style.opacity = 0; };
    // One pointer per gesture: a second finger neither restarts nor ends the drag.
    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || dragging || !e.isPrimary) return;
      dragging = true; moved = false; startedInInfo = !!e.target.closest('.swipe-info'); pid = e.pointerId; sx = e.clientX; sy = e.clientY; dx = 0; dy = 0;
      try { card.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      card.classList.add('dragging');
    });
    card.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== pid) return;
      dx = e.clientX - sx; dy = e.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      card.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 18}deg)`;
      const d = dirFor(dx, dy, 0.3);
      for (const [k, s] of Object.entries(stamps)) s.style.opacity = k === d ? Math.min(1, Math.max(Math.abs(dx), -dy) / 110) : 0;
    });
    card.addEventListener('pointerup', (e) => {
      if (!dragging || e.pointerId !== pid) return;
      dragging = false;
      card.classList.remove('dragging');
      const d = dirFor(dx, dy);
      if (d) return fly(card, d, dx, dy);
      reset();
      if (moved) return;
      // Split cards: tapping anywhere on the info strip (even left/right thirds) opens details;
      // tapping the left or right third of the photo flips slides.
      const m = byId(card.dataset.id);
      if (card.classList.contains('split') && startedInInfo) return core.detail(card.dataset.id);
      const box = card.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      if (m?.photoCount > 1 && (x < 0.3 || x > 0.7)) return flipPhoto(card, m, x < 0.3 ? -1 : 1);
      core.detail(card.dataset.id);
    });
    card.addEventListener('pointercancel', (e) => { if (e.pointerId !== pid) return; dragging = false; card.classList.remove('dragging'); reset(); });
  }

  function flipPhoto(card, m, step) {
    const max = Math.min(m.photoCount, 30);
    const index = Math.max(0, Math.min(max - 1, Number(card.dataset.photoIndex || 0) + step));
    if (index === Number(card.dataset.photoIndex || 0)) return;
    card.dataset.photoIndex = String(index);
    const holder = document.createElement('div');
    holder.innerHTML = adapter.photo(m, { eager: true, className: 'swipe-photo', index, fallbacks: false });
    card.querySelector('.photo').replaceWith(holder.firstElementChild);
    card.classList.toggle('on-map', !!card.querySelector('.map-slide')); // the map gets the whole card
    adapter.hydrate?.(card);
    card.querySelectorAll('.photo-dots span').forEach((s, i) => s.classList.toggle('on', i === index));
  }

  function fly(card, d, dx = 0, dy = 0) {
    if (card.classList.contains('fly')) return;
    card.classList.add('fly');
    const s = $(`.s-${d}`, card);
    if (s) s.style.opacity = 1;
    const w = innerWidth * 1.4;
    card.style.transform = d === 'watch' ? `translate(${dx}px, ${-innerHeight}px)` : `translate(${d === 'save' ? w : -w}px, ${dy}px) rotate(${d === 'save' ? 24 : -24}deg)`;
    setTimeout(() => commit(card.dataset.id, d), 200);
  }

  // Each swipe is an operation with its own id, write promise and the listing revision it
  // produced. Every review path (swipe, details, heart) bumps the revision, so Undo only
  // reverses a swipe that is still the latest action on that listing. A failed write rolls
  // back only its own operation.
  function commit(id, decision) {
    const m = byId(id);
    const prev = { status: m.status ?? null, reasons: m.reasons ?? [], note: m.note ?? '' };
    m.rev = (m.rev ?? 0) + 1;
    const op = { opId: ++opSeq, id, prev, decision, rev: m.rev, settled: false };
    undoStack.push(op);
    if (undoStack.length > 30) undoStack.shift();
    queue = queue.filter((it) => !(it.type === 'one' && it.id === id));
    m.status = decision;
    m.reasons = [];
    m.opId = op.opId;
    render();
    core.refreshChrome();
    showWhy({ kind: 'decision', id, decision, opId: op.opId, op });
    op.write = adapter.decide(m, decision, { note: '', reasons: [], keepNote: prev.note }).then(() => { op.settled = true; }, (err) => {
      op.settled = true;
      toast(err.message);
      const k = undoStack.indexOf(op);
      if (k >= 0) undoStack.splice(k, 1);
      if (why?.opId === op.opId) { clearTimeout(why.timer); why = null; $('#why').hidden = true; }
      const cur = byId(id);
      if (cur?.opId === op.opId && cur.rev === op.rev) { // roll back only if nothing newer touched it
        Object.assign(cur, { status: prev.status, reasons: prev.reasons, rev: cur.rev + 1, opId: null });
        if (core.rows().some((r) => r.id === id)) queue.unshift({ type: 'one', id });
      }
      render();
      core.refreshChrome();
      throw err;
    });
    op.write.catch(() => {});
  }

  /** Called by the core when a listing is reviewed outside the deck. */
  function invalidate(id) {
    for (let k = undoStack.length - 1; k >= 0; k--) if (undoStack[k].id === id) undoStack.splice(k, 1);
    if (why?.id === id) { clearTimeout(why.timer); why = null; $('#why').hidden = true; }
  }

  let undoing = false;
  async function undo() {
    if (undoing) return; // one undo at a time
    undoing = true;
    try {
      await flushWhy();
      const op = undoStack.at(-1);
      if (!op) return;
      try { await op.write; } catch { return; }
      const m = byId(op.id);
      if (undoStack.at(-1) !== op || !m || m.rev !== op.rev) { // superseded: drop, never overwrite newer
        const k = undoStack.indexOf(op);
        if (k >= 0) undoStack.splice(k, 1);
        toast('That card changed since; nothing to undo.');
        return;
      }
      await adapter.decide(m, op.prev.status, { note: '', reasons: op.prev.reasons, keepNote: op.prev.note });
      undoStack.pop();
      Object.assign(m, { status: op.prev.status, reasons: op.prev.reasons, opId: null, rev: m.rev + 1 });
      queue = queue.filter((it) => !(it.type === 'one' && it.id === op.id));
      if (!op.prev.status && eligible(m) && core.rows().some((r) => r.id === op.id)) queue.unshift({ type: 'one', id: op.id });
    } finally {
      undoing = false;
      render();
      core.refreshChrome();
    }
  }

  // This-or-that votes are saved the moment you pick, with a client id; optional tags update
  // the same vote, so retries and tags never create a second one.
  function pick(choice) {
    const top = queue?.[0];
    if (!top || top.type !== 'ab') return;
    queue.shift();
    if (choice === 'skip') return render();
    flushWhy();
    const vote = { id: newId(), a: top.a, b: top.b, winner: choice, why: [] };
    pairwise.save(vote, true).catch((err) => toast(err.message));
    render();
    if (choice === 'a' || choice === 'b') showWhy({ kind: 'ab', vote });
  }

  function showWhy(ctx) {
    flushWhy();
    const reasons = adapter.reasons; // labels can arrive with the data, so read them now
    const opts = ctx.kind === 'decision'
      ? (reasons ? (reasons[ctx.decision === 'pass' ? 'pass' : 'keep'] ?? []).filter((k) => reasons.labels[k]).map((k) => [k, reasons.labels[k]]) : [])
      : Object.entries(pairwise?.tags ?? {});
    if (!opts.length) return;
    why = { ...ctx, chosen: new Set() };
    const q = ctx.kind === 'decision' ? (ctx.decision === 'pass' ? 'Why not?' : 'What do you like?') : 'What decided it?';
    const m = ctx.kind === 'decision' ? byId(ctx.id) : null;
    const openLink = ctx.kind === 'decision' && ctx.decision !== 'pass' && adapter.quickOpen && m?.link?.url
      ? `<a class="why-open" href="${esc(m.link.url)}" target="_blank" rel="noopener noreferrer">${esc(m.link.label ?? 'Open listing')} ↗</a>`
      : '';
    const note = ctx.kind === 'decision' ? '<input class="why-note" type="text" maxlength="500" enterkeyhint="done" placeholder="Anything else? Type it here (optional)" aria-label="Note">' : '';
    $('#why').innerHTML = `<div class="why-head"><span class="why-q">${q}</span><span class="why-head-actions">${openLink}<button class="text-button" data-why-done>Done</button></span></div><div class="why-chips">${opts.map(([k, v]) => `<button data-why="${esc(k)}">${esc(v)}</button>`).join('')}</div>${note}`;
    const input = $('#why .why-note');
    if (input) {
      // Typing holds the sheet open; Enter or Done sends it.
      input.addEventListener('focus', () => clearTimeout(why?.timer));
      input.addEventListener('blur', () => { if (why) arm(); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); flushWhy(); } });
    }
    $('#why').classList.toggle('is-pass', ctx.kind === 'decision' && ctx.decision === 'pass');
    $('#why').hidden = false;
    arm();
  }
  // Stays up while you tap; closes 8 s after the last tap, on Done, or on the next swipe.
  function arm() { clearTimeout(why.timer); why.timer = setTimeout(() => flushWhy(), 8000); }
  function hideWhy() { flushWhy(); }

  // direct: on page hide, send now (keepalive) rather than behind queued writes.
  async function flushWhy(direct = false) {
    if (!why) return;
    const w = why;
    why = null;
    clearTimeout(w.timer);
    $('#why').hidden = true;
    const typed = ($('#why .why-note')?.value ?? '').trim();
    if (!w.chosen.size && !typed) return;
    try {
      // The server keeps a vote's existing tags if an empty-tag copy arrives late.
      if (w.kind === 'ab') return await pairwise.save({ ...w.vote, why: [...w.chosen] }, false, direct);
      const m = byId(w.id);
      if (m?.opId !== w.opId) return; // a newer action replaced this decision
      const chosen = [...w.chosen];
      // Sending directly (page hide) must not overtake the decision write it annotates.
      const send = (d) => adapter.decide(m, w.decision, { note: typed, reasons: chosen, keepNote: m.note ?? '', direct: d });
      if (direct && w.op && !w.op.settled) await w.op.write.then(() => send(true), () => {});
      else await send(direct);
      m.reasons = chosen;
      if (typed) m.note = typed;
    } catch (err) { toast(err.message); }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushWhy(true); });

  // Keyboard on desktop: arrows swipe, Backspace undoes; 1/2 or arrows pick in this-or-that.
  document.addEventListener('keydown', (e) => {
    if (document.body.dataset.mode !== 'swipe' || document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'Backspace') { e.preventDefault(); undo().catch((err) => toast(err.message)); return; }
    const top = queue?.[0];
    if (!top) return;
    if (top.type === 'ab') {
      const k = { ArrowLeft: 'a', 1: 'a', ArrowRight: 'b', 2: 'b' }[e.key];
      if (k) { e.preventDefault(); pick(k); }
      return;
    }
    const d = { ArrowRight: 'save', ArrowLeft: 'pass', ArrowUp: 'watch' }[e.key];
    if (d) { e.preventDefault(); const c = $('#deck .swipe-card.top'); if (c) fly(c, d); }
  });

  function handleClick(el) {
    if (el.dataset.swipe) {
      if (el.dataset.swipe === 'undo') { undo().catch((err) => toast(err.message)); return true; }
      const c = $('#deck .swipe-card.top');
      if (c) { if (el.dataset.swipe === 'info') core.detail(c.dataset.id); else fly(c, el.dataset.swipe); }
      return true;
    }
    if (el.dataset.pick) { pick(el.dataset.pick); return true; }
    if (el.hasAttribute('data-why-done')) { flushWhy(); return true; }
    if (el.dataset.why && why) {
      const k = el.dataset.why;
      if (why.chosen.has(k)) why.chosen.delete(k);
      else if (why.chosen.size >= MAX_WHY) { arm(); toast(`Up to ${MAX_WHY} reasons`); return true; }
      // (a pass with reasons is the most useful signal the deck collects)
      else why.chosen.add(k);
      el.classList.toggle('on', why.chosen.has(k));
      arm();
      return true;
    }
    if (el.hasAttribute('data-more-ab')) {
      const more = [];
      for (let i = 0; i < 8; i++) { const p = pickPair(); if (!p) break; more.push(p); }
      if (!more.length) { toast('No new pairs to compare right now'); return true; }
      queue = [...more, ...(queue ?? [])];
      render();
      return true;
    }
    return false;
  }

  const reset = () => { queue = null; };
  return { render, remaining, hideWhy, handleClick, reset, invalidate };
}
