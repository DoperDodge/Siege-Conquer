// The post-match graph (§3.3) with its tabs. It is a slider over the match: point at it, drag it or use the arrow keys,
// and the scoreboard's last column and the conquest map show that moment too. Pressing on a line picks its player.
import { measureLine } from '@fallpoint/shared/art/index';
import { useMemo } from 'react';
import { METRICS, METRIC_TEXT, metricValue, valueAt, type Metric } from '../../game/postmatch';
import { fmtClock } from '../../hud/model';
import { C, PixelImage, PixelText, Swatch, useScale } from '../pixel';
import type { MatchClock } from './clock';
import { drawGraph, graphBox, stopAt, yOf, type GraphInput } from './graph';
import { fitName, fitTabs } from './layout';
import type { ResultsModel } from './model';
import { Tabs, useClock, useTimeSlider } from './parts';
import { metricCells, metricHead } from './Scoreboard';

/** A press this close to a line (art px) picks it. */
const LINE_REACH = 6;

/** What the graph shows. `w`: room in art px; `fill`: use all of it. */
export function MetricTabs({ metric, onMetric, w, fill }: { metric: Metric; onMetric: (m: Metric) => void; w: number; fill?: boolean }) {
  const name = (id: Metric) => METRIC_TEXT[id].tab;
  const short = (id: Metric) => METRIC_TEXT[id].short ?? name(id);
  // Tabs that share their box evenly do without the padding, so the names always fit.
  const fit = fill ? 'names' : fitTabs(w, METRICS.map(name), METRICS.map(short));
  const items = METRICS.map((id) => ({ id, text: fit === 'short' ? short(id) : name(id), title: METRIC_TEXT[id].title }));
  return <Tabs items={items} value={metric} onChange={onMetric} label="Graph" fill={fill} two={fit === 'rows'} />;
}

export interface GraphProps {
  m: ResultsModel;
  clock: MatchClock;
  metric: Metric;
  /** Size in art px. */
  w: number;
  h: number;
  focus: number;
  onPick: (id: number) => void;
}

export function Graph({ m, clock, metric, w, h, focus, onPick }: GraphProps) {
  const s = useScale();
  const stop = useClock(clock, (c) => c.stop);
  const input = useMemo<GraphInput>(() => ({ metric, series: m.series[metric], colors: m.colors, sec: m.sec, grace: m.info.settings.graceSec }), [m, metric]);
  const box = useMemo(() => graphBox(w, h, input), [w, h, input]);
  const img = useMemo(() => drawGraph(input, box, focus, stop), [input, box, focus, stop]);
  const mine = input.series.find((q) => q.id === focus);
  const name = m.info.players[focus]?.name ?? '';
  const at = stop < 0 ? null : box.stops[stop];
  const v = mine && at !== null ? valueAt(mine, at) : null;
  const slider = useTimeSlider(clock, {
    toSec: (x) => box.stops[stopAt(box, x)] ?? 0,
    hover: true,
    label: `${METRIC_TEXT[metric].title} over the match`,
    text: at === null ? 'Whole match' : `${fmtClock(at)}, ${name} ${v === null ? 'out' : metricValue(metric, v)}`,
    onPress: (x, y) => {
      const t = box.stops[stopAt(box, x)];
      let best = -1;
      let d = LINE_REACH + 1;
      for (const q of input.series) {
        const u = t === undefined ? null : valueAt(q, t);
        if (u === null) continue;
        const e = Math.abs(yOf(box, u) - y);
        if (e < d) {
          d = e;
          best = q.id;
        }
      }
      if (best >= 0) onPick(best);
    },
  });
  return (
    <div className="fp-rgraph" {...slider} style={{ width: w * s, height: h * s }}>
      <PixelImage img={img} />
    </div>
  );
}

/** The graph's legend and values where the scoreboard isn't beside it (phones); a press picks the line. `w` in art px. */
export function ValueList({ m, clock, metric, w, rowH, focus, onPick }: { m: ResultsModel; clock: MatchClock; metric: Metric; w: number; rowH: number; focus: number; onPick: (id: number) => void }) {
  const s = useScale();
  const stop = useClock(clock, (c) => c.stop);
  const cells = metricCells(m, metric, clock, stop);
  const { title, tab, short } = METRIC_TEXT[metric];
  const at = metricHead(metric, clock, stop);
  const room = w - measureLine(at.toUpperCase()) - 6;
  const what = [title, tab, short ?? tab].find((t) => measureLine(t.toUpperCase()) <= room) ?? '';
  return (
    <div className="fp-rlist" style={{ width: w * s }}>
      <div className="fp-rlisthead">
        <PixelText text={what} color={C.steel} nowrap />
        <PixelText text={at} color={C.accent} nowrap />
      </div>
      {m.rows.map((r, i) => {
        const on = r.id === focus;
        const v = cells[i];
        const text = v === null ? '-' : metricValue(metric, v);
        return (
          <button key={r.id} type="button" className={on ? 'fp-rrow fp-rrow-on' : 'fp-rrow'} aria-pressed={on} style={{ height: rowH * s }} onClick={() => onPick(r.id)}>
            <Swatch color={m.hex[i]} />
            <PixelText text={fitName(r.name, w - 10 - 6 * text.length - 8)} color={r.you ? C.accent : on ? C.white : C.text} nowrap />
            <PixelText text={text} color={v === null ? C.dim : on ? C.white : C.text} className="fp-rend" nowrap />
          </button>
        );
      })}
    </div>
  );
}
