import { useEffect, useState } from "react";

const paths = {
  focus: "M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5M9 11v2M12 9v6M15 11v2",
  close: "M5 5l14 14M5 19 19 5",
  today: "M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  generate: "M10 3Q10 11 2 12Q10 13 10 21Q11 13 18 12Q11 11 10 3ZM19 2v6m-3-3h6m-3 12v4m-2-2h4",
  library: "M4 4v16M9 4v16M14 5l5-1 3 15-5 1z",
  settings: "M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4v4m10 2v4M6 16v4",
  play: "M6 4Q6 2 8 3L21 11Q22 12 21 13L8 21Q6 22 6 20Z",
  pause: "M5 4h5v16H5zM14 4h5v16h-5z",
  prev: "M5 5v14M19 5 8 12l11 7z",
  next: "M19 5v14M5 5l11 7-11 7z",
  volume: "M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12",
  mute: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  up: "m6 15 6-6 6 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2"
};

export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  const solid = name === "play" || name === "pause";
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill={solid ? "currentColor" : "none"} stroke="currentColor" strokeWidth={solid ? 0 : 1.8}
    strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function Signal({ active }: { active: boolean }) {
  return <span className="signal" data-active={active} aria-hidden="true">
    {[10, 21, 32, 16, 25, 12].map((height, i) =>
      <i key={i} style={{height, animationDelay: `-${i * 0.23}s`}} />)}
  </span>;
}

export function StationClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 10000);
    return () => clearInterval(id);
  }, []);
  return <time className="station-clock">
    <span>{now.toLocaleDateString("zh-CN", {month: "long", day: "numeric", weekday: "short"})}</span>
    <b>{now.toTimeString().slice(0, 5)}</b>
  </time>;
}

export function Cover({ title }: { title: string }) {
  const tone = Array.from(title).reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4;
  return <span className="cover" aria-hidden="true" data-tone={tone} />;
}
