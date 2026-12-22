// The two maps of the post-match screen (§3.3): the conquest timelapse (§13.1) with its play button, slider and shares,
// and everyone's drops against how long they lasted. Both are two pictures on top of each other: the land at whole
// screen pixels per cell, and pins, glows and text in menu pixels. The moving parts are painted straight from the clock,
// without rendering the page again every frame.
import { DROP_ENEMY_SPACING, mapDef } from '@fallpoint/shared';
import { createImage, fillRect, type IndexedImage } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import { fmtDistance, momentAt, pct, sharesAt } from '../../game/postmatch';
import { fmtClock } from '../../hud/model';
import { stringImage } from '../../render/shapes';
import { C, PixelImage, PixelText, Swatch, putImage, useScale } from '../pixel';
import type { MatchClock } from './clock';
import { SHARE_GAP, fitName, shareColumns, type MapFit } from './layout';
import { HEAT, TIMEBAR_H, barSec, drawBases, drawDrops, paintConquest, shareBar, timeBar } from './maps';
import type { ResultsModel } from './model';
import { Tabs, useClock, useTimeSlider } from './parts';

export type MapTab = 'conquest' | 'drops';

export function MapTabs({ tab, onTab, fill }: { tab: MapTab; onTab: (t: MapTab) => void; fill?: boolean }) {
  return (
    <Tabs
      items={[
        { id: 'conquest', text: 'Conquest', title: 'Who held what, over time' },
        { id: 'drops', text: 'Drops', title: 'Where everyone landed' },
      ]}
      value={tab}
      onChange={onTab}
      label="Map"
      fill={fill}
    />
  );
}

interface MapProps {
  m: ResultsModel;
  fit: MapFit;
  focus: number;
  onPick: (id: number) => void;
}

/** The land's canvas under the menu-pixel one. `room`: art px across to centre them in. */
function Frame({ fit, room, label, children, onPress }: { fit: MapFit; room: number; label: string; children: ReactNode; onPress: (x: number, y: number) => void }) {
  const s = useScale();
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  // On a whole screen pixel, or the browser would smear the cells.
  const left = Math.max(0, Math.floor(((room - fit.w) * s * dpr) / 2) / dpr);
  const press = (e: MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onPress((e.clientX - r.left) / s, (e.clientY - r.top) / s);
  };
  return (
    <div className="fp-rmapview" role="img" aria-label={label} style={{ width: fit.w * s, height: fit.h * s, marginLeft: left }} onClick={press}>
      {children}
    </div>
  );
}

/** Menu pixels per cell. */
const cellPx = (m: ResultsModel, fit: MapFit) => fit.w / Math.max(1, m.ground.w);
const over = (fit: MapFit) => ({ w: Math.ceil(fit.w), h: Math.ceil(fit.h) });

export function ConquestMap({ m, fit, room, clock, focus, onPick, flash }: MapProps & { room: number; clock: MatchClock; flash: boolean }) {
  const s = useScale();
  const land = useRef<HTMLCanvasElement>(null);
  const pins = useRef<HTMLCanvasElement>(null);
  const stop = useClock(clock, (c) => c.stop);
  useLayoutEffect(() => {
    const img = createImage(m.ground.w, m.ground.h);
    const o = over(fit);
    let frame = -1;
    const paint = () => {
      if (!land.current || !pins.current) return;
      paintConquest(img, m.ground, m.conquest, clock.now, m.ramps, flash);
      putImage(land.current, img);
      const { k } = momentAt(m.conquest, clock.now);
      if (k === frame) return;
      frame = k;
      putImage(pins.current, drawBases(o.w, o.h, cellPx(m, fit), m.bases[k] ?? [], m.places, m.ramps, focus));
    };
    paint();
    return clock.on(paint);
  }, [m, fit, clock, focus, flash]);
  const at = stop < 0 ? clock.to : clock.stops[stop];
  return (
    <Frame
      fit={fit}
      room={room}
      label={`Who held what at ${fmtClock(at)}`}
      onPress={(x, y) => {
        // Pressing on someone's land picks them.
        const { k } = momentAt(m.conquest, clock.now);
        const c = cellPx(m, fit);
        const o = m.conquest.frames[k]?.[Math.floor(y / c) * m.ground.w + Math.floor(x / c)] ?? 0;
        if (o > 0) onPick(o - 1);
      }}
    >
      <canvas ref={land} aria-hidden="true" style={{ width: fit.w * s, height: fit.h * s }} />
      <canvas ref={pins} aria-hidden="true" className="fp-rover" style={{ width: over(fit).w * s, height: over(fit).h * s }} />
    </Frame>
  );
}

/** A press this close to a drop (art px) picks its player. */
const PIN_REACH = 16;

/** How far apart two drops had to be, in tiles (§4.2): half of it is the glow around each. */
function dropSpacing(mapId: string): number {
  try {
    return DROP_ENEMY_SPACING[mapDef(mapId).sizeClass];
  } catch {
    return DROP_ENEMY_SPACING.S;
  }
}

export function DropsMap({ m, fit, room, focus, onPick }: MapProps & { room: number }) {
  const s = useScale();
  const ground = useMemo<IndexedImage>(() => ({ w: m.ground.w, h: m.ground.h, px: m.ground.dim }), [m]);
  // The grid may reach past the map's edge by part of a cell: drops are placed by tile.
  const scale = cellPx(m, fit) / Math.max(1, m.conquest.cell);
  const top = useMemo(() => {
    const o = over(fit);
    return drawDrops({ ...o, scale, spots: m.spots, radius: dropSpacing(m.info.mapId) / 2, matchSec: m.sec, focus, ramps: m.ramps });
  }, [m, fit, scale, focus]);
  const land = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (land.current) putImage(land.current, ground);
  }, [ground]);
  return (
    <Frame
      fit={fit}
      room={room}
      label="Where everyone landed"
      onPress={(x, y) => {
        let best = -1;
        let d = PIN_REACH;
        for (const q of m.spots) {
          // The pin stands above its spot.
          const e = Math.hypot(q.x * scale - x, q.y * scale - 8 - y);
          if (e < d) {
            d = e;
            best = q.id;
          }
        }
        if (best >= 0) onPick(best);
      }}
    >
      <canvas ref={land} aria-hidden="true" style={{ width: fit.w * s, height: fit.h * s }} />
      <span className="fp-rover">
        <PixelImage img={top} />
      </span>
    </Frame>
  );
}

const PLAY = stringImage(['aa.....', 'aaaa...', 'aaaaaa.', 'aaaaaaa', 'aaaaaa.', 'aaaa...', 'aa.....'], { a: P.white });
const PAUSE = stringImage(['aa...aa', 'aa...aa', 'aa...aa', 'aa...aa', 'aa...aa', 'aa...aa', 'aa...aa'], { a: P.white });
/** Room for the button, the gaps and the clock beside the slider. */
const PLAY_W = 17;
const CLOCK_W = 35;

/** Play button, slider and clock. `w` in art px. */
export function TimeControls({ m, clock, w }: { m: ResultsModel; clock: MatchClock; w: number }) {
  const s = useScale();
  const playing = useClock(clock, (c) => c.playing);
  const stop = useClock(clock, (c) => c.stop);
  const bar = useRef<HTMLCanvasElement>(null);
  const bw = w - PLAY_W - CLOCK_W;
  const falls = useMemo(() => m.rows.flatMap((r, i) => (m.series.cash[i].fell ? [{ sec: r.s.survivedSec, color: m.colors[i] }] : [])), [m]);
  useLayoutEffect(() => {
    const paint = () => {
      if (bar.current) putImage(bar.current, timeBar(bw, clock.first, clock.to, clock.now, falls));
    };
    paint();
    return clock.on(paint);
  }, [clock, bw, falls]);
  const at = stop < 0 ? clock.to : clock.stops[stop];
  const slider = useTimeSlider(clock, { toSec: (x) => barSec(bw, clock.first, clock.to, x), label: 'Moment of the match', text: fmtClock(at) });
  return (
    <div className="fp-rplay">
      <button type="button" className="fp-rplaybtn" aria-label={playing ? 'Pause' : 'Play the conquest'} onClick={() => clock.toggle()}>
        <PixelImage img={playing ? PAUSE : PLAY} />
      </button>
      <div className="fp-rbar" {...slider} style={{ width: bw * s }}>
        <canvas ref={bar} aria-hidden="true" style={{ width: bw * s, height: TIMEBAR_H * s }} />
      </div>
      <PixelText text={fmtClock(at)} color={C.white} className="fp-rend" nowrap />
    </div>
  );
}

/** Everyone's part of the map as one bar. `w` in art px. */
export function SharesBar({ m, clock, w }: { m: ResultsModel; clock: MatchClock; w: number }) {
  const s = useScale();
  const cv = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const paint = () => {
      if (!cv.current) return;
      const all = sharesAt(m.conquest, clock.now);
      putImage(
        cv.current,
        shareBar(
          w,
          m.rows.map((r) => all[r.id + 1] ?? 0),
          m.colors,
        ),
      );
    };
    paint();
    return clock.on(paint);
  }, [m, clock, w]);
  return <canvas ref={cv} role="img" aria-label="Shares of the map" style={{ width: w * s }} className="fp-rshares" />;
}

/** The same in numbers, in as many columns as fit (`w` in art px). */
export function SharesList({ m, clock, w, focus, onPick }: { m: ResultsModel; clock: MatchClock; w: number; focus: number; onPick: (id: number) => void }) {
  const s = useScale();
  const stop = useClock(clock, (c) => c.stop);
  const all = sharesAt(m.conquest, stop < 0 ? clock.to : clock.stops[stop]);
  const cols = shareColumns(w);
  const cw = Math.floor((w - (cols - 1) * SHARE_GAP) / cols);
  return (
    <div className="fp-rsharelist" style={{ gridTemplateColumns: `repeat(${cols}, ${cw * s}px)` }}>
      {m.rows.map((r, i) => {
        const v = pct(all[r.id + 1] ?? 0);
        return (
          <button key={r.id} type="button" className="fp-rshare" aria-pressed={r.id === focus} onClick={() => onPick(r.id)}>
            <Swatch color={m.hex[i]} size={5} />
            <PixelText text={fitName(r.name, cw - 8 - 6 * v.length - 4)} color={r.you ? C.accent : r.id === focus ? C.white : C.text} nowrap />
            <PixelText text={v} color={r.id === focus ? C.white : C.text} className="fp-rend" nowrap />
          </button>
        );
      })}
    </div>
  );
}

/** The heat scale and what it says about the picked player's drop. `w` in art px. */
export function DropsText({ m, w, focus }: { m: ResultsModel; w: number; focus: number }) {
  const scale = useMemo(() => {
    const img = createImage(HEAT.length * 8 + 1, 7, P.ink);
    HEAT.forEach((c, i) => fillRect(img, i * 8 + 1, 1, 7, 5, c));
    return img;
  }, []);
  const d = m.spots.find((q) => q.id === focus);
  const name = m.info.players[focus]?.name ?? '';
  return (
    <div className="fp-rdrops">
      <div className="fp-rheat">
        <PixelText text="Fell early" color={C.steel} nowrap />
        <PixelImage img={scale} label="From dark red to pale yellow" />
        <PixelText text="Stood" color={C.steel} nowrap />
      </div>
      {d && <PixelText text={d.stood ? `${name} stood to the end` : `${name} lasted ${fmtClock(d.survivedSec)}`} color={C.text} maxW={w} />}
      {d?.rival && <PixelText text={`${fmtDistance(d.rival.dist)} from ${m.info.players[d.rival.id]?.name ?? '?'}`} color={C.text} maxW={w} />}
    </div>
  );
}

/** Play the clock while something that shows it is on screen. */
export function usePlayback(clock: MatchClock, on: boolean): void {
  const playing = useClock(clock, (c) => c.playing);
  const run = on && playing;
  useEffect(() => {
    if (!run) return;
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(now) {
      clock.advance(now - last);
      last = now;
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [clock, run]);
}
