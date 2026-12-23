"use client";

import { MouseEvent, RefObject, useEffect, useRef, useState } from "react";

import { barAt, barMarks, clamp, clock, type Note } from "@/lib/listen/state";

type Props = {
  // The player moves the playhead by setting --played on this element.
  frame: RefObject<HTMLDivElement | null>;
  peaks: number[] | null;
  duration: number;
  bpm: number;
  bars: number;
  notes: Note[];
  version: string;
  position: number;
  onSeek: (t: number) => void;
};

function draw(canvas: HTMLCanvasElement, peaks: number[], width: number, color: string) {
  const height = canvas.clientHeight, scale = window.devicePixelRatio || 1, context = canvas.getContext("2d");
  if (!context || !width) return;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  context.fillStyle = color;
  const columns = Math.floor(width / 3);
  for (let column = 0; column < columns; column++) {
    const from = Math.floor((column * peaks.length) / columns);
    const to = Math.max(from + 1, Math.floor(((column + 1) * peaks.length) / columns));
    let peak = 0;
    for (let index = from; index < to; index++) peak = Math.max(peak, peaks[index] ?? 0);
    const tall = Math.max(2, peak * (height - 4));
    context.fillRect(column * 3, (height - tall) / 2, 2, tall);
  }
}

export function Waveform({ frame, peaks, duration, bpm, bars, notes, version, position, onSeek }: Props) {
  const rest = useRef<HTMLCanvasElement>(null), played = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame]);

  useEffect(() => {
    if (!rest.current || !played.current) return;
    draw(rest.current, peaks ?? [0], width, "#6b6b6b");
    draw(played.current, peaks ?? [0], width, "#e5e5e5");
  }, [peaks, width]);

  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(clamp((event.clientX - box.left) / box.width, 0, 1) * duration);
  };
  const left = (t: number) => `${clamp((t / duration) * 100, 0, 100)}%`;

  return (
    <div className="listen-wave">
      <div
        ref={frame}
        className="listen-wave-frame"
        role="slider"
        tabIndex={0}
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.floor(position)}
        aria-valuetext={`${clock(position)}, bar ${barAt(position, bpm)}`}
        onClick={seek}
      >
        <canvas ref={rest} aria-hidden="true" />
        <canvas ref={played} className="listen-wave-played" aria-hidden="true" />
        {notes.map((note) => (
          <span
            key={note.id}
            aria-hidden="true"
            className={`listen-pin${note.status === "done" ? " is-done" : ""}${note.version === version ? "" : " is-other"}`}
            style={{ left: left(note.t) }}
          />
        ))}
        <span className="listen-playhead" aria-hidden="true" />
      </div>
      <div className="listen-bars" aria-hidden="true">
        {width > 0 && barMarks(bars, width).map((bar) => (
          <span key={bar} style={{ left: left(((bar - 1) * 240) / bpm) }}>{bar}</span>
        ))}
      </div>
    </div>
  );
}
