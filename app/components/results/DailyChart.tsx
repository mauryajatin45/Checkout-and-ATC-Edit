import { useEffect, useRef, useState } from "react";

export interface Series {
  key: string;
  name: string;
  color: string;
}
export interface DayPoint {
  day: string;
  partial: boolean;
  values: Record<string, number | null>;
}

const H = 270;
const TOP = 16;
const BOTTOM = 30;

/** Round axis step: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(span: number, count: number) {
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw * 0.999) || 10 * pow;
}

export const dayLabel = (day: string, weekday = false) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(weekday ? { weekday: "short" } : {}) });

export function DailyChart({ series, points, format, label, dayText = dayLabel, by = "day" }: { series: Series[]; points: DayPoint[]; format: (n: number) => string; label: string; dayText?: (day: string, long?: boolean) => string; by?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(1040);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const all = points.flatMap((p) => series.map((s) => p.values[s.key])).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!all.length) return <div className="zr-empty">Nothing to draw for this period yet.</div>;

  const step = niceStep(Math.max(Math.max(...all, 0) - Math.min(...all, 0), 1e-6), 4);
  const lo = Math.floor(Math.min(...all, 0) / step) * step;
  const hi = Math.ceil(Math.max(...all, 0) / step) * step || step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.abs(t) < step / 1e6 ? 0 : t);
  const left = 12 + Math.max(...ticks.map((t) => format(t).length)) * 7.2;
  const right = 62;
  const x = (i: number) => (points.length === 1 ? left + (w - left - right) / 2 : left + (i / (points.length - 1)) * (w - left - right));
  const y = (v: number) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP - BOTTOM);
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((w - left - right) / 74))));

  const path = (k: string, from: number, to: number) => {
    let d = "";
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = points[i].values[k];
      if (v === null || v === undefined) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const last = points.length - 1;
  const solidTo = points[last].partial && last > 0 ? last - 1 : last;

  // Value at the end of each line, nudged apart only when they'd touch.
  const ends = series
    .map((s) => {
      let i = last;
      while (i >= 0 && (points[i].values[s.key] === null || points[i].values[s.key] === undefined)) i--;
      return i < 0 ? null : { s, i, v: points[i].values[s.key] as number, ty: y(points[i].values[s.key] as number) };
    })
    .filter((e): e is NonNullable<typeof e> => !!e)
    .sort((a, b) => a.ty - b.ty);
  for (let i = 1; i < ends.length; i++) if (ends[i].ty - ends[i - 1].ty < 16) ends[i].ty = ends[i - 1].ty + 16;

  const move = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * w;
    let best = 0;
    points.forEach((_, i) => {
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    });
    setHover(best);
  };
  const h = hover !== null && points[hover] ? hover : null;
  const flip = h !== null && x(h) > w * 0.6;

  return (
    <div
      ref={box}
      className="zr-plot"
      tabIndex={0}
      role="group"
      aria-label={`${label} by ${by}. Use the left and right arrow keys to read each day.`}
      onPointerMove={(e) => move(e.clientX)}
      onPointerDown={(e) => move(e.clientX)}
      onPointerLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        setHover((i) => Math.min(last, Math.max(0, (i ?? last + (e.key === "ArrowLeft" ? 1 : 0)) + (e.key === "ArrowLeft" ? -1 : 1))));
      }}
    >
      <svg viewBox={`0 0 ${w} ${H}`} height={H} aria-hidden="true">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={w - right} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
            <text x={left - 8} y={y(t) + 4} textAnchor="end">
              {format(t)}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          (last - i) % every === 0 ? (
            <text key={p.day} x={x(i)} y={H - 8} textAnchor="middle">
              {dayText(p.day)}
            </text>
          ) : null,
        )}
        {h !== null && <line x1={x(h)} x2={x(h)} y1={TOP} y2={H - BOTTOM} stroke="var(--ink-2)" strokeWidth={1} />}
        {series.map((s) => (
          <g key={s.key} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d={path(s.key, 0, solidTo)} />
            {solidTo < last && <path d={path(s.key, solidTo, last)} strokeDasharray="2 5" />}
          </g>
        ))}
        {ends.map((e) => (
          <g key={e.s.key}>
            <circle cx={x(e.i)} cy={y(e.v)} r={5} fill={e.s.color} stroke="var(--card)" strokeWidth={2} />
            <text className="end" x={x(e.i) + 10} y={e.ty + 4}>
              {format(e.v)}
            </text>
          </g>
        ))}
        {h !== null &&
          series.map((s) => {
            const v = points[h].values[s.key];
            return v === null || v === undefined ? null : <circle key={s.key} cx={x(h)} cy={y(v)} r={5} fill={s.color} stroke="var(--card)" strokeWidth={2} />;
          })}
      </svg>
      {h !== null && (
        <div className="zr-tip num" role="status" style={flip ? { right: `${100 - (x(h) / w) * 100 + 1.5}%` } : { left: `${(x(h) / w) * 100 + 1.5}%` }}>
          <div className="d">
            {dayText(points[h].day, true)}
            {points[h].partial ? " (so far)" : ""}
          </div>
          {series.map((s) => {
            const v = points[h].values[s.key];
            return (
              <div className="r" key={s.key}>
                <i style={{ background: s.color }} />
                <b>{v === null || v === undefined ? "–" : format(v)}</b>
                <span>{s.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
