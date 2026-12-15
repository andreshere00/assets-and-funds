"use client";

import { Pause, Play, RotateCcw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Amount } from "@/components/finance/amount";
import { Delta } from "@/components/finance/delta";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  formatDate,
  formatMoney,
  formatPercent,
  formatShortDate,
  type Locale,
} from "@/lib/format";
import {
  addDays,
  change,
  dayIndex,
  dayOffsets,
  domainsClose,
  easeInOutCubic,
  interpolate,
  nearestIndex,
  niceTicks,
  RANGES,
  revealedDomain,
  sliceRange,
  smoothDomain,
  smoothPath,
  type Domain,
  type PerformancePoint,
  type PerformanceRange,
} from "@/lib/performance";

/** Texts of the chart, already translated by the server. `{start}`, `{end}`, `{change}` are placeholders. */
export type PerformanceLabels = {
  title: string;
  rangeGroup: string;
  ranges: Record<PerformanceRange, string>;
  series: string;
  pause: string;
  play: string;
  replay: string;
  summary: string;
  summaryHidden: string;
  hiddenAmount: string;
};

const DEFAULT_DURATION_MS = 5000;
const UI_STEP_MS = 33; // text and ticks refresh at ~30 fps; the line itself moves every frame
const MARGIN = { top: 16, right: 64, bottom: 26 } as const;
const TICK_PX = 4; // length of the axis tick marks
const REDUCED = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void): () => void {
  const m = window.matchMedia(REDUCED);
  m.addEventListener("change", onChange);
  return () => m.removeEventListener("change", onChange);
}

/** True when the visitor asked the system for less motion. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
}

type Phase = "playing" | "paused" | "done";

/**
 * Portfolio performance chart: a still line, explorable with the pointer and arrow keys.
 * Amounts follow privacy mode.
 *
 * @param points - Daily values, oldest first, as decimal strings.
 * @param hidden - Privacy mode: masks every amount and the Y axis, keeps the curve.
 */
export function PerformanceChart({
  points,
  locale,
  hidden = false,
  currency = "EUR",
  labels,
}: {
  points: readonly PerformancePoint[];
  locale: Locale;
  hidden?: boolean;
  currency?: string;
  labels: PerformanceLabels;
}): React.JSX.Element {
  const [range, setRange] = useState<PerformanceRange>("1y");

  const series = useMemo(() => sliceRange(points, range), [points, range]);

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle className="font-serif text-2xl">{labels.title}</CardTitle>
        <div
          role="group"
          aria-label={labels.rangeGroup}
          className="flex items-center gap-1"
        >
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={r === range}
              onClick={() => {
                setRange(r);
              }}
              className={`focus-visible:outline-ring h-7 border-b-2 px-2 text-xs outline-offset-2 transition-colors focus-visible:outline-2 ${
                r === range
                  ? "border-primary text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground border-transparent"
              }`}
            >
              {labels.ranges[r]}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {series.length > 1 && (
          <PerformancePlot
            key={range}
            series={series}
            locale={locale}
            hidden={hidden}
            currency={currency}
            labels={labels}
            play={false}
            animate={false}
            controls={false}
            onReplay={() => undefined}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The animated plot on its own: figure, line, legend. `PerformanceChart` wraps it with a card and
 * ranges; the sign-in page uses it bare with made-up values.
 *
 * @param play - Starts the animation when true.
 * @param animate - When false the line is drawn complete from the first paint.
 * @param controls - Shows the pause and replay buttons.
 * @param duration - Milliseconds the line takes to draw.
 */
export function PerformancePlot({
  series,
  locale,
  hidden,
  currency,
  labels,
  play,
  onReplay,
  controls = true,
  animate = true,
  duration = DEFAULT_DURATION_MS,
}: {
  series: readonly PerformancePoint[];
  locale: Locale;
  hidden: boolean;
  currency: string;
  labels: PerformanceLabels;
  play: boolean;
  onReplay: () => void;
  controls?: boolean;
  animate?: boolean;
  duration?: number;
}): React.JSX.Element {
  const n = series.length;
  const reduced = useReducedMotion();
  // values only place the line; every figure shown comes from the decimal strings
  const values = useMemo(() => series.map((p) => Number(p.value)), [series]);
  // X follows the calendar: days without data (weekends, gaps) keep their width
  const days = useMemo(() => dayOffsets(series), [series]);
  const span = days[n - 1] || 1;
  const fullDomain = useMemo(() => revealedDomain(values, n - 1), [values, n]);

  const [phase, setPhase] = useState<Phase>(animate ? "playing" : "done");
  const [view, setView] = useState(() => ({
    pos: 0,
    domain: revealedDomain(values, 0),
  }));
  const [cursor, setCursor] = useState<number | null>(null);
  const [width, setWidth] = useState(640);
  const raw = useRef(0); // linear progress, 0 to 1
  const domain = useRef(view.domain);
  const wrap = useRef<HTMLDivElement>(null);
  const lineEl = useRef<SVGPathElement>(null);
  const areaEl = useRef<SVGPathElement>(null);
  const dotEl = useRef<SVGCircleElement>(null);
  const guideEl = useRef<SVGLineElement>(null);
  const labelEl = useRef<SVGTextElement>(null);

  const done = reduced || phase === "done";
  const height = width < 480 ? 200 : 280;
  const plotW = width - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const shown = done ? fullDomain : view.domain;
  const yOf = (v: number, d: Domain): number =>
    plotH - ((v - d.min) / (d.max - d.min)) * plotH;
  /** X of a fractional index, placed by its date. */
  const xOf = (pos: number): number => (interpolate(days, pos) / span) * plotW;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.max(240, Math.round(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Moves the DOM of the line, area, marker and guide without going through React. */
  const draw = useCallback(
    (
      linePos: number,
      markPos: number,
      d: Domain,
      guide: boolean,
      label: boolean,
    ) => {
      const x = (pos: number): number =>
        (interpolate(days, pos) / span) * plotW;
      const y = (v: number): number =>
        plotH - ((v - d.min) / (d.max - d.min)) * plotH;
      const last = Math.floor(linePos);
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= last; i++) {
        xs.push(x(i));
        ys.push(y(values[i] ?? 0));
      }
      if (linePos > last) {
        xs.push(x(linePos));
        ys.push(y(interpolate(values, linePos)));
      }
      const path = smoothPath(xs, ys);
      lineEl.current?.setAttribute("d", path);
      areaEl.current?.setAttribute(
        "d",
        `${path}L${x(linePos).toFixed(1)} ${plotH}L0 ${plotH}Z`,
      );
      const mx = x(markPos);
      const my = y(interpolate(values, markPos));
      dotEl.current?.setAttribute("cx", mx.toFixed(1));
      dotEl.current?.setAttribute("cy", my.toFixed(1));
      const g = guideEl.current;
      if (g) {
        g.setAttribute("x1", mx.toFixed(1));
        g.setAttribute("x2", mx.toFixed(1));
        g.style.display = guide ? "" : "none";
      }
      const t = labelEl.current;
      if (t) {
        t.style.display = label ? "" : "none";
        if (label) {
          const point = series[dayIndex(markPos, n)];
          t.textContent = point ? formatShortDate(point.date, locale) : "";
          const flip = mx > plotW * 0.85;
          t.setAttribute("x", (flip ? mx - 6 : mx + 6).toFixed(1));
          t.setAttribute("text-anchor", flip ? "end" : "start");
        }
      }
    },
    [n, plotW, plotH, values, days, span, series, locale],
  );

  // the animation: one rAF loop drives a single progress value
  useEffect(() => {
    if (phase !== "playing" || !play || reduced) return;
    let frame = 0;
    let last = performance.now();
    let lastUi = 0;
    const tick = (now: number): void => {
      const dt = Math.min(now - last, 64);
      last = now;
      raw.current = Math.min(1, raw.current + dt / duration);
      const pos = easeInOutCubic(raw.current) * (n - 1);
      const target =
        raw.current >= 1 ? fullDomain : revealedDomain(values, pos);
      domain.current = smoothDomain(domain.current, target, dt);
      draw(pos, pos, domain.current, true, true);
      const settled =
        raw.current >= 1 && domainsClose(domain.current, fullDomain);
      if (now - lastUi >= UI_STEP_MS || settled) {
        lastUi = now;
        setView({ pos, domain: domain.current });
      }
      if (settled) setPhase("done");
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [phase, play, reduced, n, values, fullDomain, draw, duration]);

  // everything that is not the loop (idle, paused, finished, hover, resize) paints here
  useLayoutEffect(() => {
    if (phase === "playing" && play && !reduced) return;
    if (done) draw(n - 1, cursor ?? n - 1, fullDomain, cursor !== null, false);
    else {
      const pos = easeInOutCubic(raw.current) * (n - 1);
      draw(pos, pos, domain.current, true, pos > 0);
    }
  }, [phase, play, reduced, done, cursor, n, fullDomain, draw]);

  const idx = done ? (cursor ?? n - 1) : dayIndex(view.pos, n);
  const first = series[0];
  const point = series[idx] ?? first;
  if (!first || !point) return <></>;
  const diff = change(first.value, point.value);
  const gain = {
    amount: { amount: diff.amount, currency },
    percent: diff.percent,
  };
  const withYear = span > 180; // a half-year axis repeats months, so it needs the year
  const compact = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 2,
  });
  const yTicks = niceTicks(shown);
  const xSlots =
    width < 480 ? ([0, 2, 4] as const) : ([0, 1, 2, 3, 4] as const);
  // evenly spaced in time, so the labels read as a calendar scale
  const xTicks = xSlots.map((k) => {
    const day = Math.round((k * span) / 4);
    return { k, x: (day / span) * plotW, date: addDays(first.date, day) };
  });
  const lastPoint = series[n - 1] ?? point;
  const summary = (hidden ? labels.summaryHidden : labels.summary)
    .replace("{start}", formatMoney(first.value, currency, locale))
    .replace("{end}", formatMoney(lastPoint.value, currency, locale))
    .replace(
      "{change}",
      formatPercent(
        change(first.value, lastPoint.value).percent ?? "0",
        locale,
      ),
    );
  const prev = idx > 0 ? series[idx - 1] : undefined;
  const daily = prev ? change(prev.value, point.value) : null;

  const moveTo = (clientX: number, left: number): void => {
    if (!done) return;
    setCursor(nearestIndex(days, ((clientX - left) / plotW) * span));
  };
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!done) return;
    const step =
      e.key === "ArrowLeft"
        ? -1
        : e.key === "ArrowRight"
          ? 1
          : e.key === "Home"
            ? -n
            : e.key === "End"
              ? n
              : 0;
    if (e.key === "Escape") setCursor(null);
    if (!step) return;
    e.preventDefault();
    setCursor(Math.min(n - 1, Math.max(0, (cursor ?? n - 1) + step)));
  };
  const togglePause = (): void => {
    if (phase === "playing")
      setView({
        pos: easeInOutCubic(raw.current) * (n - 1),
        domain: domain.current,
      });
    setPhase(phase === "playing" ? "paused" : "playing");
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span className="font-sans text-4xl font-bold tabular-nums">
          <Amount
            value={{ amount: point.value, currency }}
            locale={locale}
            hidden={hidden}
            hiddenLabel={labels.hiddenAmount}
          />
        </span>
        <span className="text-sm">
          <Delta
            gain={gain}
            locale={locale}
            hidden={hidden}
            hiddenLabel={labels.hiddenAmount}
          />
        </span>
      </div>

      <div ref={wrap} className="relative">
        <svg
          role="img"
          aria-label={summary}
          tabIndex={done ? 0 : -1}
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height={height}
          className="focus-visible:outline-ring block touch-pan-y overflow-visible outline-offset-4 focus-visible:outline-2"
          onPointerMove={(e) =>
            moveTo(e.clientX, e.currentTarget.getBoundingClientRect().left)
          }
          onPointerLeave={() => setCursor(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setCursor(null)}
        >
          <g transform={`translate(0 ${MARGIN.top})`}>
            {yTicks.map((v) => (
              <g key={v}>
                <line
                  x1={0}
                  x2={plotW}
                  y1={yOf(v, shown)}
                  y2={yOf(v, shown)}
                  stroke="var(--border)"
                  strokeOpacity={0.7}
                />
                {!hidden && (
                  <text
                    x={plotW + 10}
                    y={yOf(v, shown)}
                    dominantBaseline="middle"
                    className="fill-muted-foreground text-xs tabular-nums"
                  >
                    {compact.format(v)}
                  </text>
                )}
              </g>
            ))}
            {/* axes: X along the bottom, Y on the right next to its labels */}
            <g stroke="var(--muted-foreground)" strokeOpacity={0.6}>
              <line x1={0} x2={plotW} y1={plotH} y2={plotH} />
              <line x1={plotW} x2={plotW} y1={0} y2={plotH} />
              {xTicks.map(({ k, x }) => (
                <line key={k} x1={x} x2={x} y1={plotH} y2={plotH + TICK_PX} />
              ))}
              {yTicks.map((v) => (
                <line
                  key={v}
                  x1={plotW}
                  x2={plotW + TICK_PX}
                  y1={yOf(v, shown)}
                  y2={yOf(v, shown)}
                />
              ))}
            </g>
            {xTicks.map(({ k, x, date }) => (
              <text
                key={k}
                x={x}
                y={plotH + 18}
                textAnchor={k === 0 ? "start" : k === 4 ? "end" : "middle"}
                className="fill-muted-foreground text-xs"
              >
                {formatShortDate(date, locale, withYear)}
              </text>
            ))}
            <path ref={areaEl} fill="var(--primary)" fillOpacity={0.08} />
            <path
              ref={lineEl}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <line
              ref={guideEl}
              y1={0}
              y2={plotH}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.7}
              strokeWidth={1}
            />
            <text
              ref={labelEl}
              y={10}
              className="fill-foreground text-xs"
              style={{ display: "none" }}
            />
            <circle
              ref={dotEl}
              r={3}
              fill="var(--primary)"
              stroke="var(--card)"
              strokeWidth={4}
              paintOrder="stroke"
            />
          </g>
        </svg>

        {done && cursor !== null && (
          <div
            aria-hidden
            className="bg-card pointer-events-none absolute top-2 z-10 flex min-w-36 flex-col gap-0.5 border p-2 text-xs"
            style={{
              left: xOf(cursor),
              transform: `translateX(${xOf(cursor) > plotW * 0.6 ? "calc(-100% - 12px)" : "12px"})`,
            }}
          >
            <span className="text-muted-foreground">
              {formatDate(point.date, locale)}
            </span>
            <span className="text-sm font-medium">
              <Amount
                value={{ amount: point.value, currency }}
                locale={locale}
                hidden={hidden}
                hiddenLabel={labels.hiddenAmount}
              />
            </span>
            {daily && (
              <Delta
                gain={{
                  amount: { amount: daily.amount, currency },
                  percent: daily.percent,
                }}
                locale={locale}
                hidden={hidden}
                hiddenLabel={labels.hiddenAmount}
              />
            )}
          </div>
        )}
        <span className="sr-only" aria-live="polite">
          {done && cursor !== null
            ? `${formatDate(point.date, locale)}${hidden ? "" : `: ${formatMoney(point.value, currency, locale)}`}`
            : ""}
        </span>
      </div>

      <div className="text-muted-foreground flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-2">
          <span aria-hidden className="bg-primary inline-block h-0.5 w-4" />
          {labels.series}
          <span aria-hidden>·</span>
          <time dateTime={point.date} className="tabular-nums">
            {formatDate(point.date, locale)}
          </time>
        </span>
        {controls && (
          <span className="flex items-center gap-1">
            {!done && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={phase === "playing" ? labels.pause : labels.play}
                onClick={togglePause}
              >
                {phase === "playing" ? <Pause /> : <Play />}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={labels.replay}
              onClick={onReplay}
            >
              <RotateCcw />
            </Button>
          </span>
        )}
      </div>
    </div>
  );
}
