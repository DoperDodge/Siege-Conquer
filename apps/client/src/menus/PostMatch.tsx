// The post-match screen (§3.3, D-CLIENT-36): how the match ended, the scoreboard, the graphs, the maps and one player's
// card. PCs and tablets show everything at once, phones a tab at a time (results/layout.ts). One player is picked (you,
// at first) and one moment of the match is shown (results/clock.ts); every part follows both.
import type { MatchInfo, MatchSummary } from '@fallpoint/shared/net/index';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { METRICS, playSeconds, sampleTimes, type Metric } from '../game/postmatch';
import { fmtClock } from '../hud/model';
import { modeName } from './lobbyText';
import { C, PixelImage, PixelText, useArtView, useScale } from './pixel';
import { MatchClock } from './results/clock';
import { Graph, MetricTabs, ValueList } from './results/GraphPanel';
import { CROWN } from './results/icons';
import { INNER_GAP, MAP_FOOT, TABLE_HEAD, TAB_ROW, fitTitle, resultsLayout, resultsMode, shareListH, type ResultsLayout } from './results/layout';
import { ConquestMap, DropsMap, DropsText, MapTabs, SharesBar, SharesList, TimeControls, usePlayback, type MapTab } from './results/MapPanel';
import { buildResults, type ResultsModel } from './results/model';
import { BarButton, Box, Tabs } from './results/parts';
import { PlayerCard } from './results/PlayerCard';
import { Scoreboard } from './results/Scoreboard';

export interface ResultAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

export interface PostMatchProps {
  info: MatchInfo;
  /** Null until it has arrived. */
  sum: MatchSummary | null;
  /** The finale's two lines (game/finale.ts finaleTitle). */
  title: string;
  sub: string;
  won: boolean;
  /** Your place (0 = unknown). */
  placement: number;
  /** The screen is up; else it waits, kept as it was, while the player looks around the map. */
  shown: boolean;
  /** Land may flash as it changes hands (Settings.reduceFlashing is off). */
  flash: boolean;
  /** What to do next, most wanted first. */
  actions: readonly ResultAction[];
}

/** Presses this soon after the screen opens (ms) were meant to skip the explosion, not to leave. */
const GUARD_MS = 600;

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function PostMatch({ info, sum, title, sub, won, placement, shown, flash, actions }: PostMatchProps) {
  const s = useScale();
  const view = useArtView();
  const root = useRef<HTMLDivElement>(null);
  const openedAt = useRef(0);
  useEffect(() => {
    if (!shown) return;
    openedAt.current = performance.now();
    root.current?.focus({ preventScroll: true });
  }, [shown]);
  const guarded = actions.map((a) => ({
    ...a,
    onClick: () => {
      if (performance.now() - openedAt.current >= GUARD_MS) a.onClick();
    },
  }));
  const m = useMemo(() => (sum ? buildResults(sum, info) : null), [sum, info]);
  const mode = resultsMode(view);
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const layout = resultsLayout({ view, players: info.players.length, cols: m?.ground.w || 1, rows: m?.ground.h || 1, dpx: s * dpr });
  const head = { title, sub, won, placement, info, sec: m?.sec ?? null, L: layout };
  return (
    <div ref={root} className={`fp-results fp-r-${mode}`} tabIndex={-1} hidden={!shown} role="region" aria-label="Match results" style={{ ['--pad' as string]: `${layout.margin * s}px`, gap: layout.gap * s }}>
      {m ? (
        <Results m={m} L={layout} shown={shown} flash={flash} head={head} actions={guarded} />
      ) : (
        <Shell L={layout} head={<Title {...head} />} actions={guarded}>
          <Box w={layout.main.w} h={layout.main.h} pad={layout.pad} className="fp-rwait">
            <PixelText text="Collecting the results..." color={C.text} />
          </Box>
        </Shell>
      )}
    </div>
  );
}

type PhoneTab = 'scores' | 'graphs' | 'map';
const PHONE_TABS: readonly { id: PhoneTab; text: string }[] = [
  { id: 'scores', text: 'Scores' },
  { id: 'graphs', text: 'Graphs' },
  { id: 'map', text: 'Map' },
];

function Results({ m, L, shown, flash, head, actions }: { m: ResultsModel; L: ResultsLayout; shown: boolean; flash: boolean; head: TitleProps; actions: readonly ResultAction[] }) {
  const s = useScale();
  const [focus, setFocus] = useState(m.info.you);
  const [metric, setMetric] = useState<Metric>(METRICS[0]);
  const [mapTab, setMapTab] = useState<MapTab>('conquest');
  const [tab, setTab] = useState<PhoneTab>('scores');
  const clock = useMemo(() => {
    const { sec } = m.conquest;
    return new MatchClock(sec[0] ?? 0, Math.max(m.sec, sec[sec.length - 1] ?? 0), playSeconds(m.conquest), sampleTimes(m.series.cash));
  }, [m]);
  const phone = L.mode === 'portrait' || L.mode === 'landscape';
  // The timelapse plays once by itself, the first time the map can be seen.
  const mapUp = shown && (!phone || tab === 'map');
  useEffect(() => {
    if (mapUp && clock.fresh && !calm()) clock.play();
  }, [mapUp, clock]);
  usePlayback(clock, mapUp);

  const pick = setFocus;
  const card = (w: number) => <PlayerCard m={m} id={focus} w={w} />;
  const table = (w: number) => <Scoreboard m={m} clock={clock} w={w} rowH={L.rowH} metric={phone ? null : metric} focus={focus} onPick={pick} />;
  const graph = <Graph m={m} clock={clock} metric={metric} w={L.graph.w} h={L.graph.h} focus={focus} onPick={pick} />;
  const map = (room: number) =>
    mapTab === 'conquest' ? <ConquestMap m={m} fit={L.map} room={room} clock={clock} focus={focus} onPick={pick} flash={flash} /> : <DropsMap m={m} fit={L.map} room={room} focus={focus} onPick={pick} />;
  /** What goes under the map (or beside it): `w` art px wide, with `room` art px left for the list of shares. */
  const mapFoot = (w: number, room: number) =>
    mapTab === 'conquest' ? (
      <>
        <TimeControls m={m} clock={clock} w={w} />
        <SharesBar m={m} clock={clock} w={w} />
        {shareListH(m.rows.length, w) <= room && <SharesList m={m} clock={clock} w={w} focus={focus} onPick={pick} />}
      </>
    ) : (
      <DropsText m={m} w={w} focus={focus} />
    );
  /** The map's panel, everything stacked. */
  const mapPanel = (w: number, h: number) => {
    const inner = w - 2 * L.pad;
    return (
      <Box w={w} h={h} pad={L.pad} label="Map" className="fp-rstacked">
        <MapTabs tab={mapTab} onTab={setMapTab} fill />
        {map(inner)}
        {mapFoot(inner, h - 2 * L.pad - TAB_ROW - 2 * INNER_GAP - MAP_FOOT - L.map.h - INNER_GAP)}
      </Box>
    );
  };

  if (phone) {
    const { w, h } = L.main;
    const inner = w - 2 * L.pad;
    let body: ReactNode;
    if (tab === 'scores') {
      body = L.cardW ? (
        <>
          <Box w={L.tableW + 2 * L.pad} h={h} pad={L.pad} scroll label="Scoreboard">
            {table(L.tableW)}
          </Box>
          <Box w={L.cardW} h={h} pad={L.pad} scroll label="Player">
            {card(L.cardW - 2 * L.pad)}
          </Box>
        </>
      ) : (
        <Box w={w} h={h} pad={L.pad} scroll className="fp-rstacked" label="Scoreboard">
          {table(inner)}
          {card(inner)}
        </Box>
      );
    } else if (tab === 'graphs') {
      body = L.listW ? (
        <Box w={w} h={h} pad={L.pad} className="fp-rside" label="Graph">
          {graph}
          <div className="fp-rstacked fp-rscroll">
            <MetricTabs metric={metric} onMetric={setMetric} w={L.listW} />
            <ValueList m={m} clock={clock} metric={metric} w={L.listW} rowH={L.listRowH} focus={focus} onPick={pick} />
          </div>
        </Box>
      ) : (
        <Box w={w} h={h} pad={L.pad} scroll className="fp-rstacked" label="Graph">
          <MetricTabs metric={metric} onMetric={setMetric} w={inner} fill />
          {graph}
          <ValueList m={m} clock={clock} metric={metric} w={inner} rowH={L.listRowH} focus={focus} onPick={pick} />
        </Box>
      );
    } else if (L.mode === 'landscape') {
      const side = Math.floor(inner - L.gap - L.map.w);
      body = (
        <Box w={w} h={h} pad={L.pad} className="fp-rside" label="Map">
          {map(L.map.w)}
          <div className="fp-rstacked fp-rscroll" style={{ width: side * s }}>
            <MapTabs tab={mapTab} onTab={setMapTab} />
            {mapFoot(side, Infinity)}
          </div>
        </Box>
      );
    } else body = mapPanel(w, h);
    const tabs = <Tabs items={PHONE_TABS} value={tab} onChange={setTab} label="Results" fill={L.mode === 'portrait'} />;
    return (
      <Shell L={L} head={<Title {...head} tabs={tabs} />} actions={actions}>
        {body}
      </Shell>
    );
  }

  const tableH = 2 * L.pad + TABLE_HEAD + m.rows.length * L.rowH;
  const graphH = 2 * L.pad + TAB_ROW + INNER_GAP + L.graph.h;
  const graphBox = (
    <Box w={L.graph.w + 2 * L.pad} h={graphH} pad={L.pad} label="Graph" className="fp-rstacked">
      <MetricTabs metric={metric} onMetric={setMetric} w={L.graph.w} />
      {graph}
    </Box>
  );
  const tableBox = (
    <Box w={L.tableW + 2 * L.pad} h={tableH} pad={L.pad} label="Scoreboard">
      {table(L.tableW)}
    </Box>
  );
  const cardBox = (h: number) => (
    <Box w={L.cardW} h={h} pad={L.pad} scroll label="Player">
      {card(L.cardW - 2 * L.pad)}
    </Box>
  );
  const rest = L.main.h - tableH - graphH - 2 * L.gap;
  return (
    <Shell L={L} head={<Title {...head} />} actions={actions}>
      {L.mode === 'wide' ? (
        <>
          <Group col gap={L.gap}>
            {tableBox}
            <Group gap={L.gap}>
              {graphBox}
              {cardBox(graphH)}
            </Group>
          </Group>
          {mapPanel(L.mapW, L.main.h)}
        </>
      ) : (
        <Group col gap={L.gap}>
          {tableBox}
          {graphBox}
          <Group gap={L.gap}>
            {mapPanel(L.mapW, rest)}
            {cardBox(rest)}
          </Group>
        </Group>
      )}
    </Shell>
  );
}

function Group({ col, gap, children }: { col?: boolean; gap: number; children: ReactNode }) {
  const s = useScale();
  return (
    <div className={col ? 'fp-rcols' : 'fp-rrows'} style={{ gap: gap * s }}>
      {children}
    </div>
  );
}

/** Heading, content and buttons, in the places the layout gives them. */
function Shell({ L, head, actions, children }: { L: ResultsLayout; head: ReactNode; actions: readonly ResultAction[]; children: ReactNode }) {
  const s = useScale();
  const rail = L.railW > 0;
  const body = (
    <div className="fp-rrows" style={{ width: L.main.w * s, height: L.main.h * s, gap: L.gap * s }}>
      {children}
    </div>
  );
  const bar = (
    <nav className={rail ? 'fp-rrail' : 'fp-rfoot'} style={rail ? { width: L.railW * s } : { height: L.footH * s }} aria-label="What next">
      {actions.map((a) => (
        <BarButton key={a.label} label={a.label} onClick={a.onClick} primary={a.primary} stack={L.mode === 'portrait' || rail} />
      ))}
    </nav>
  );
  if (rail) {
    return (
      <div className="fp-rrows" style={{ gap: L.gap * s }}>
        <div className="fp-rcols" style={{ gap: L.gap * s }}>
          {head}
          {body}
        </div>
        {bar}
      </div>
    );
  }
  return (
    <>
      {head}
      {body}
      {bar}
    </>
  );
}

interface TitleProps {
  title: string;
  sub: string;
  won: boolean;
  placement: number;
  info: MatchInfo;
  /** Length of the match, once known. */
  sec: number | null;
  L: ResultsLayout;
  tabs?: ReactNode;
}

/** Who won and where you came; what was played, where there is room for it; the tabs on phones. */
function Title({ title, sub, won, placement, info, sec, L, tabs }: TitleProps) {
  const s = useScale();
  const time = sec === null ? '' : fmtClock(sec);
  const heading = (w: number) => {
    const f = fitTitle(title.toUpperCase(), w, L.titleH);
    return { h: f.h, el: <PixelText text={f.text} font={f.font} mul={f.mul} color={won ? C.accent : C.white} nowrap /> };
  };
  const lines = (a: string, b: string) => (
    <div className="fp-rmeta">
      {a && <PixelText text={a} color={C.white} nowrap />}
      {b && <PixelText text={b} color={C.dim} nowrap />}
    </div>
  );
  const place = placement > 0 ? `#${placement} of ${info.players.length}` : '';
  if (L.mode === 'landscape') {
    // Beside the tabs; what you came to know goes under it when it takes one line.
    const { h, el } = heading(L.main.w - 136);
    return (
      <header className="fp-rhead" style={{ width: L.main.w * s, height: L.titleH * s }}>
        <div className="fp-rstack">
          {el}
          {h + 9 <= L.titleH && <PixelText text={[place, time].filter(Boolean).join(', ')} color={C.dim} nowrap />}
        </div>
        {tabs}
      </header>
    );
  }
  if (L.mode === 'portrait') {
    return (
      <>
        <header className="fp-rhead" style={{ height: L.titleH * s }}>
          {heading(L.main.w - 6 * Math.max(place.length, time.length) - 8).el}
          {lines(place, time)}
        </header>
        <div className="fp-rtabrow" style={{ height: L.tabsH * s }}>
          {tabs}
        </div>
      </>
    );
  }
  const meta = [info.mapName, modeName(info.settings.mode), time].filter(Boolean).join(', ');
  return (
    <header className="fp-rhead" style={{ height: L.titleH * s }}>
      {won && <PixelImage img={CROWN} mul={2} />}
      {heading(L.main.w - (won ? 24 : 0) - 6 * Math.max(sub.length, meta.length) - 10).el}
      {lines(sub, meta)}
    </header>
  );
}
