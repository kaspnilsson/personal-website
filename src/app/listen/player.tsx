"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  barAt, barSeconds, clamp, clock, delivered, load, loadOutbox, mergeNote, nextToSend, nextWithoutNotes, save, withOutbox,
  type Draft, type Note, type OutboxItem, type Snapshot, type Tag, type Tune, type Version,
} from "@/lib/listen/state";

import { Login } from "./login";
import { NoteForm, NoteItem, type NoteActions } from "./notes";
import { Waveform } from "./waveform";

const POLL_MS = 15_000, IDLE_POLL_MS = 60_000, IDLE_AFTER_MS = 10 * 60_000, JUMP_BARS = 8, LEAD_IN = 2;

// undefined means no usable answer: offline, timed out, or a server error.
async function api(method: string, path: string, body?: unknown) {
  try {
    const response = await fetch(`/api/listen/${path}`, {
      method,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status >= 500 || response.status === 429 || response.status === 408) return undefined;
    return { ok: response.ok, status: response.status, data: await response.json() };
  } catch {
    return undefined;
  }
}

// The element that should stay still on screen when the notes list changes.
function holdStill() {
  const focused = document.activeElement?.closest<HTMLElement>("[data-note]");
  const element = focused ?? [...document.querySelectorAll<HTMLElement>("[data-note]")].find((note) => note.getBoundingClientRect().bottom > 0);
  const top = element?.getBoundingClientRect().top ?? 0;
  return element && (focused || top < 0) ? { element, top } : null;
}

export function Player() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [tuneId, setTuneId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft | null>>({});
  const [now, setNow] = useState({ t: 0, bar: 1 });
  const [playing, setPlaying] = useState(false);
  const [length, setLength] = useState(0);
  const [peaks, setPeaks] = useState<{ url: string; values: number[] } | null>(null);
  const [offline, setOffline] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [audioFailed, setAudioFailed] = useState(false);
  const [unsaved, setUnsaved] = useState(false);

  const audio = useRef<HTMLAudioElement>(null), wave = useRef<HTMLDivElement>(null), tuneRow = useRef<HTMLElement>(null);
  const time = useRef(0), pendingSeek = useRef<number | null>(null);
  const etag = useRef(""), localChanges = useRef(0), outboxRef = useRef<OutboxItem[]>([]), lastActive = useRef(0);
  const syncing = useRef(false), flushing = useRef(false), held = useRef<ReturnType<typeof holdStill>>(null);

  const tunes = useMemo(() => snapshot?.tunes ?? [], [snapshot]);
  const notes = useMemo(() => withOutbox(snapshot?.notes ?? [], outbox), [snapshot, outbox]);
  const tune = tunes.find((entry) => entry.id === tuneId);
  const version = tune?.versions.find((entry) => entry.id === versionId);
  const duration = length || version?.seconds || 1;
  const bpm = version?.bpm ?? 120;
  // Refs for handlers that must not be recreated on every render.
  const live = useRef({ tune, version, duration, bpm });
  useLayoutEffect(() => { live.current = { tune, version, duration, bpm }; });

  // ---- server ----
  const store = useCallback((change: (items: OutboxItem[]) => OutboxItem[]) => {
    const before = outboxRef.current, after = change(before);
    if (after === before) return;
    let kept = true;
    for (const item of after) if (!before.includes(item)) kept = save(window.localStorage, `outbox:${item.id}`, item) && kept;
    for (const item of before) if (!after.some((entry) => entry.id === item.id)) save(window.localStorage, `outbox:${item.id}`, null);
    outboxRef.current = after;
    setOutbox(after);
    setUnsaved(!kept);
  }, []);
  const update = useCallback((id: string, change: Partial<OutboxItem>) => {
    store((items) => items.map((item) => (item.id === id ? ({ ...item, ...change } as OutboxItem) : item)));
  }, [store]);
  const applyNotes = useCallback((change: (notes: Note[]) => Note[]) => {
    held.current = holdStill();
    setSnapshot((current) => current && { ...current, notes: change(current.notes) });
    localChanges.current++;
    etag.current = ""; // ask for the full list next time
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    const skipped = new Set<string>();
    for (let item; (item = nextToSend(outboxRef.current, skipped)); ) {
      const answer = item.kind === "note"
        ? await api("POST", "notes", { id: item.id, tune: item.tune, version: item.version, t: item.t, tag: item.tag, text: item.text })
        : await api("POST", `notes/${item.note}/messages`, { id: item.id, text: item.text });
      if (!answer) { setOffline(true); break; }
      if (answer.status === 401) { setSignedOut(true); break; }
      if (answer.ok) {
        update(item.id, { state: "sent", sentAt: Date.now() });
        const { note } = answer.data;
        applyNotes((current) => mergeNote(current, note));
      } else if (item.kind === "reply" && answer.status === 410) {
        store((items) => items.filter((entry) => entry.id !== item.id)); // its note was deleted
      } else {
        update(item.id, { state: "failed", error: answer.data.error });
        skipped.add(item.id);
      }
    }
    flushing.current = false;
  }, [applyNotes, store, update]);

  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    const asked = etag.current, changes = localChanges.current;
    const answer = await api("GET", `sync?etag=${encodeURIComponent(asked)}`);
    syncing.current = false;
    setOffline(!answer);
    if (answer?.status === 401) setSignedOut(true);
    if (!answer?.ok) return;
    setSignedOut(false);
    // Skip an answer that a local change overtook; the next poll gets it.
    if (!answer.data.unchanged && localChanges.current === changes) {
      held.current = holdStill();
      if (asked) lastActive.current = Date.now();
      etag.current = answer.data.etag;
      setSnapshot(answer.data);
      const done = delivered(outboxRef.current, answer.data.notes, Date.now());
      if (done.length) store((items) => items.filter((item) => !done.includes(item)));
    }
    void flush();
  }, [flush, store]);

  // Lists can grow above what is being read or typed. Undo the shift.
  useLayoutEffect(() => {
    const hold = held.current;
    held.current = null;
    if (!hold?.element.isConnected) return;
    const moved = hold.element.getBoundingClientRect().top - hold.top;
    if (moved) window.scrollBy({ top: moved, behavior: "instant" });
  }, [snapshot]);

  useEffect(() => {
    outboxRef.current = loadOutbox(window.localStorage);
    setOutbox(outboxRef.current);
    lastActive.current = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    // Poll only while the page is on screen, and less often when left alone.
    const loop = async () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") await sync();
      clearTimeout(timer);
      const waiting = outboxRef.current.some((item) => item.state === "waiting");
      timer = setTimeout(loop, waiting || Date.now() - lastActive.current < IDLE_AFTER_MS ? POLL_MS : IDLE_POLL_MS);
    };
    const wake = () => { lastActive.current = Date.now(); if (document.visibilityState === "visible") void loop(); };
    const active = () => { lastActive.current = Date.now(); };
    void loop();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pointerdown", active);
    window.addEventListener("keydown", active);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pointerdown", active);
      window.removeEventListener("keydown", active);
    };
  }, [sync]);

  // ---- playback ----
  const show = useCallback((t: number) => {
    const { bpm, duration } = live.current;
    time.current = t;
    wave.current?.style.setProperty("--played", `${clamp((t / duration) * 100, 0, 100)}%`);
    const bar = barAt(t, bpm);
    setNow((current) => (Math.floor(current.t) === Math.floor(t) && current.bar === bar ? current : { t, bar }));
  }, []);
  const remember = useCallback(() => {
    const { tune } = live.current;
    if (tune) save(window.localStorage, `position:${tune.id}`, time.current);
  }, []);
  const seek = useCallback((t: number) => {
    const element = audio.current, target = clamp(t, 0, Math.max(0, live.current.duration - 0.05));
    if (element && element.readyState >= 1) element.currentTime = target;
    else pendingSeek.current = target;
    show(target);
    remember();
  }, [remember, show]);
  const play = useCallback(() => {
    const element = audio.current;
    if (!element) return;
    if (element.error) {
      pendingSeek.current = time.current;
      element.load();
    }
    setAudioFailed(false);
    // A rejection is either a newer play/pause request or an "error" event.
    element.play().catch(() => {});
  }, []);
  const pause = useCallback(() => audio.current?.pause(), []);
  const jump = useCallback((bars: number) => seek(time.current + bars * barSeconds(live.current.bpm)), [seek]);

  // Called straight from taps, because iPhones only allow play() there.
  const open = useCallback((nextTune: Tune, nextVersion: Version, t: number, start: boolean) => {
    const element = audio.current;
    if (!element) return;
    remember();
    live.current = { tune: nextTune, version: nextVersion, duration: nextVersion.seconds, bpm: nextVersion.bpm };
    setTuneId(nextTune.id);
    setVersionId(nextVersion.id);
    setLength(0);
    setAudioFailed(false);
    save(window.localStorage, "tune", nextTune.id);
    pendingSeek.current = t;
    element.src = nextVersion.audio ?? "";
    show(t);
    if (start) element.play().catch(() => {});
  }, [remember, show]);
  const openTune = useCallback((next: Tune) => {
    const current = next.versions.find((entry) => entry.id === next.currentVersion);
    if (!current) return;
    const saved = load<number>(window.localStorage, `position:${next.id}`) ?? 0;
    open(next, current, saved < current.seconds - 1 ? saved : 0, !!audio.current && !audio.current.paused);
  }, [open]);

  useEffect(() => {
    if (tuneId || !tunes.length) return;
    const last = load<string>(window.localStorage, "tune");
    openTune(tunes.find((entry) => entry.id === last) ?? tunes[0]);
  }, [openTune, tuneId, tunes]);

  useEffect(() => {
    if (!tuneId) return;
    setDrafts((current) => (tuneId in current ? current : { ...current, [tuneId]: load<Draft>(window.localStorage, `draft:${tuneId}`) }));
    const button = tuneRow.current?.querySelector<HTMLElement>("[aria-current]");
    if (button && tuneRow.current) tuneRow.current.scrollLeft = button.offsetLeft - tuneRow.current.clientWidth / 2 + button.clientWidth / 2;
  }, [tuneId]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0, saved = 0;
    const tick = () => {
      const element = audio.current;
      if (element && pendingSeek.current === null) show(element.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Frames stop while the phone is locked; this keeps the position saved.
    const timer = setInterval(() => {
      if (audio.current && pendingSeek.current === null) time.current = audio.current.currentTime;
      if (Math.abs(time.current - saved) > 1) { saved = time.current; remember(); }
    }, 2000);
    return () => { cancelAnimationFrame(frame); clearInterval(timer); };
  }, [playing, remember, show]);

  useEffect(() => {
    window.addEventListener("pagehide", remember);
    return () => window.removeEventListener("pagehide", remember);
  }, [remember]);

  // The real length arrives late; redraw the playhead against it.
  useEffect(() => { show(time.current); }, [duration, show]);

  const peaksUrl = version?.peaks;
  useEffect(() => {
    if (!peaksUrl) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const get = async () => {
      try {
        const response = await fetch(peaksUrl);
        if (!response.ok) throw new Error();
        const values = await response.json();
        if (!stopped) setPeaks({ url: peaksUrl, values });
      } catch {
        if (!stopped) timer = setTimeout(get, 10_000);
      }
    };
    void get();
    return () => { stopped = true; clearTimeout(timer); };
  }, [peaksUrl]);

  const tuneName = tune?.name, tuneNum = tune?.num, versionLabel = version?.label;
  useEffect(() => {
    if (!("mediaSession" in navigator) || !tuneName) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: `${tuneNum} ${tuneName}`, artist: "Kasp", album: versionLabel });
  }, [tuneName, tuneNum, versionLabel]);
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", play], ["pause", pause],
      ["seekbackward", () => jump(-JUMP_BARS)], ["seekforward", () => jump(JUMP_BARS)],
      ["seekto", (details) => { if (details.seekTime !== undefined) seek(details.seekTime); }],
    ];
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* not supported here */ }
    };
    for (const [action, handler] of handlers) set(action, handler);
    return () => { for (const [action] of handlers) set(action, null); };
  }, [jump, pause, play, seek]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest("input, textarea, select")) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        jump(event.key === "ArrowLeft" ? -1 : 1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [jump]);

  // ---- writing ----
  const draft = drafts[tuneId] ?? null;
  const setDraft = useCallback((next: Draft | null) => {
    const id = live.current.tune?.id;
    if (!id) return;
    setDrafts((current) => ({ ...current, [id]: next }));
    save(window.localStorage, `draft:${id}`, next);
  }, []);
  const here = () => {
    const { version, bpm } = live.current;
    const t = Math.round(time.current * 100) / 100;
    return { t, bar: barAt(t, bpm), version: version?.id ?? "", versionLabel: version?.label ?? "" };
  };
  const changeDraft = (change: { text?: string; tag?: Tag }) => {
    const next = { ...(draft ?? { ...here(), text: "", tag: "" as Tag }), ...change };
    setDraft(next.text || next.tag ? next : null);
  };
  const saveNote = () => {
    if (!draft || !tune) return;
    store((items) => [...items, { ...draft, text: draft.text.trim(), kind: "note", id: crypto.randomUUID(), tune: tune.id, at: new Date().toISOString(), state: "waiting" }]);
    setDraft(null);
    void flush();
  };

  const actions = useMemo<NoteActions>(() => {
    const change = async (method: string, note: Note, body: unknown, apply: (answer: { note: Note }) => void) => {
      const answer = await api(method, `notes/${note.id}`, body);
      if (!answer) return "No connection. Try again.";
      if (answer.status === 401) { setSignedOut(true); return "Sign in first."; }
      // Already deleted elsewhere counts as deleted.
      if (!answer.ok && !(method === "DELETE" && [404, 410].includes(answer.status))) return answer.data.error as string;
      apply(answer.data);
      return "";
    };
    return {
      play: (note) => { seek(note.t - LEAD_IN); play(); },
      reply: (note, text) => {
        store((items) => [...items, { kind: "reply", id: crypto.randomUUID(), note: note.id, text, at: new Date().toISOString(), state: "waiting" }]);
        void flush();
      },
      setStatus: (note, status) => change("PATCH", note, { status, seenAt: note.updatedAt }, (answer) => applyNotes((current) => mergeNote(current, answer.note))),
      remove: (note) => change("DELETE", note, undefined, () => {
        store((items) => items.filter((item) => item.id !== note.id && !(item.kind === "reply" && item.note === note.id)));
        save(window.localStorage, `reply:${note.id}`, null);
        applyNotes((current) => current.filter((entry) => entry.id !== note.id));
      }),
      retry: (id) => { update(id, { state: "waiting", error: undefined }); void flush(); },
      discard: (id) => store((items) => items.filter((item) => item.id !== id && !(item.kind === "reply" && item.note === id))),
    };
  }, [applyNotes, flush, play, seek, store, update]);

  // ---- page ----
  const tuneNotes = notes.filter((note) => note.tune === tuneId);
  const next = nextWithoutNotes(tunes, notes, tuneId);
  const newest = tune?.versions.find((entry) => entry.id === tune.currentVersion);
  const isPlaying = playing && !audioFailed;

  return (
    <main className="listen">
      <audio
        ref={audio}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => { setPlaying(false); remember(); }}
        onEnded={() => { setPlaying(false); seek(0); }}
        onDurationChange={(event) => { if (Number.isFinite(event.currentTarget.duration)) setLength(event.currentTarget.duration); }}
        onLoadedMetadata={(event) => { if (pendingSeek.current !== null) event.currentTarget.currentTime = pendingSeek.current; }}
        onCanPlay={(event) => {
          // iPhones can ignore a seek made before this point, so check it.
          const target = pendingSeek.current;
          pendingSeek.current = null;
          if (target !== null && Math.abs(event.currentTarget.currentTime - target) > 1) event.currentTarget.currentTime = target;
        }}
        onError={() => { if (live.current.version) { setAudioFailed(true); setPlaying(false); pendingSeek.current = time.current; } }}
      />

      {signedOut && <div className="listen-banner"><Login onDone={() => { setSignedOut(false); void sync(); }} /></div>}
      {!signedOut && offline && <p className="listen-banner" role="status">No connection. Notes are kept here and sent when it is back.</p>}
      {unsaved && <p className="listen-banner" role="alert">This browser is not saving drafts. Keep the page open until your notes are sent.</p>}

      {!snapshot && !signedOut && <p className="listen-empty" role="status">Loading tunes</p>}
      {snapshot && !tunes.length && <p className="listen-empty">No tunes yet. They appear here once an agent uploads one.</p>}

      <nav ref={tuneRow} className="listen-tunes" aria-label="Tunes" hidden={!tunes.length}>
        {tunes.map((entry) => {
          const open = notes.filter((note) => note.tune === entry.id && note.status === "open").length;
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={entry.id === tuneId ? "true" : undefined}
              aria-label={`${entry.num}, ${entry.name}, ${open} open ${open === 1 ? "note" : "notes"}`}
              onClick={() => { if (entry.id !== tuneId) openTune(entry); }}
            >
              <strong>{entry.num}</strong>
              <span>{open || ""}</span>
            </button>
          );
        })}
      </nav>

      {tune && version && (
        <>
          <header className="listen-head">
            <h1>{tune.name}</h1>
            <div className="listen-version">
              {tune.versions.length > 1 ? (
                <select
                  className="field-input listen-input"
                  aria-label="Version"
                  value={version.id}
                  onChange={(event) => {
                    const chosen = tune.versions.find((entry) => entry.id === event.target.value);
                    if (chosen) open(tune, chosen, Math.min(time.current, chosen.seconds - 1), playing);
                  }}
                >
                  {[...tune.versions].reverse().map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </select>
              ) : <span>{version.label}</span>}
              <span>{version.bpm} BPM</span>
              <span>{clock(duration)}</span>
            </div>
            {version.info && <p className="listen-info">{version.info}</p>}
            {newest && newest.id !== version.id && (
              <button type="button" className="quiet-link listen-link" onClick={() => open(tune, newest, Math.min(time.current, newest.seconds - 1), playing)}>
                Switch to the newest version, {newest.label}
              </button>
            )}
          </header>

          <Waveform
            frame={wave}
            peaks={peaks?.url === version.peaks ? peaks?.values ?? null : null}
            duration={duration}
            bpm={version.bpm}
            bars={version.bars}
            notes={tuneNotes}
            version={version.id}
            position={now.t}
            onSeek={seek}
          />

          <div className="listen-now">
            <span className="listen-clock">{clock(now.t)}</span>
            <span>Bar {Math.min(now.bar, version.bars)} of {version.bars}</span>
          </div>
          <div className="listen-transport">
            <button type="button" className="listen-button" onClick={() => jump(-JUMP_BARS)}>Back 8 bars</button>
            <button type="button" className="listen-button listen-button--solid listen-play" onClick={isPlaying ? pause : play}>{isPlaying ? "Pause" : "Play"}</button>
            <button type="button" className="listen-button" onClick={() => jump(JUMP_BARS)}>On 8 bars</button>
          </div>
          {audioFailed && <p className="signup-status signup-status--error" role="alert">The audio did not load. Check your signal, then press Play.</p>}

          <NoteForm
            draft={draft}
            now={now}
            version={version.id}
            onChange={changeDraft}
            onUseCurrentTime={() => { if (draft) setDraft({ ...draft, ...here() }); }}
            onSave={saveNote}
          />

          {next && (
            <button type="button" className="editorial-link listen-next" onClick={() => { openTune(next); window.scrollTo({ top: 0 }); }}>
              <span>Next without notes: {next.name}</span>
              <span aria-hidden="true">⟶</span>
            </button>
          )}

          <section className="listen-notes" aria-label="Notes">
            <h2>Notes</h2>
            {tuneNotes.length === 0 && <p className="listen-quiet">None on this tune yet.</p>}
            <ul>
              {tuneNotes.map((note) => <NoteItem key={note.id} note={note} current={note.version === version.id} actions={actions} />)}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
